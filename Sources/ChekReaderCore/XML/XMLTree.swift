import Foundation
#if canImport(FoundationXML)
import FoundationXML
#endif

/// Parses XML into ``MarkupNode`` trees, safely.
///
/// External entities and DTDs are never loaded, entity declarations are
/// rejected so entity expansion can't be used to exhaust memory, and nesting
/// deeper than ``ReaderLimits/maxXMLDepth`` fails with
/// ``ReaderError/limitExceeded(_:)``.
package enum XMLTree {
    /// Parses `data` and returns its root element.
    package static func parse(_ data: Data, limits: ReaderLimits) throws(ReaderError) -> MarkupNode {
        let prepared = try prepare(data)
        let data = prepared.data
        // Publications have no use for their own entities, and declaring
        // them is how "billion laughs" documents expand without bound.
        if data.range(of: Data("<!ENTITY".utf8)) != nil {
            throw .malformed(reason: "An XML document declares entities, which aren't allowed in publications.")
        }

        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = true
        parser.shouldReportNamespacePrefixes = false
        parser.shouldResolveExternalEntities = false
        #if canImport(Darwin)
        parser.externalEntityResolvingPolicy = .never
        #endif
        let builder = TreeBuilder(maxDepth: limits.maxXMLDepth, marker: prepared.marker)
        // `delegate` is unowned(unsafe) on Apple platforms. `builder` is a
        // local that outlives `parse()`, the only call that uses it.
        unsafe parser.delegate = builder
        let succeeded = parser.parse()

        if builder.exceededDepth {
            throw .limitExceeded(.xmlDepth)
        }
        guard succeeded, let root = builder.root else {
            let detail = parser.parserError.map { " (\($0.localizedDescription))" } ?? ""
            throw .malformed(reason: "An XML document isn't well-formed\(detail), line \(parser.lineNumber).")
        }
        return root
    }

    // MARK: - Preparing the bytes

    /// A document's bytes, ready for Foundation's parser.
    struct Prepared {
        var data: Data
        /// Text that `prepare` put into the document and that isn't part
        /// of it. Whatever of it comes back as text or in an attribute is
        /// taken out again.
        var marker: String?
    }

    /// The document's bytes, made safe to hand to Foundation's parser.
    ///
    /// - UTF-16 and UTF-32 documents are converted to UTF-8, so the check
    ///   for entity declarations sees them too.
    /// - In a UTF-8 document, bytes that aren't UTF-8 become U+FFFD. A
    ///   book with one bad byte, as a damaged or carelessly converted one
    ///   has, then reads with a replacement character instead of not at
    ///   all.
    ///
    /// Documents in other encodings, such as `windows-1251`, are left for
    /// the parser to decode on Apple platforms.
    ///
    /// Foundation's parser on Linux traps on a byte that isn't UTF-8 in a
    /// comment, an element name or a processing instruction, and reads a
    /// null pointer for a processing instruction with no data, such as
    /// `<?break?>`. So on Linux:
    ///
    /// - A document in an encoding iconv knows is converted here, with
    ///   iconv, which is what the parser itself would use. One in an
    ///   encoding only the parser knows is left to it. One in an encoding
    ///   neither knows is refused, as the parser would refuse it.
    /// - A processing instruction that is only a name is given data. See
    ///   `givingDataToProcessingInstructions`.
    static func prepare(_ data: Data) throws(ReaderError) -> Prepared {
        let start = [UInt8](data.prefix(4))
        var prepared = data
        // Whether `prepared` is UTF-8, or else bytes in some other
        // encoding that are left for the parser to decode.
        var isUTF8 = true
        if let wide = wideEncoding(of: start) {
            guard let text = String(data: data.dropFirst(wide.markLength), encoding: wide.encoding) else {
                throw .malformed(reason: "An XML document starts as UTF-16 or UTF-32 text but isn't valid in that encoding.")
            }
            prepared = removingDeclaredEncoding(Data(text.utf8))
        } else if start.starts(with: [0x4C, 0x6F, 0xA7, 0x94]) {
            // `<?xm` in EBCDIC. Nothing here can read the rest, so on
            // Linux nothing could keep the parser's crashes away from it.
            #if !canImport(Darwin)
            throw .malformed(reason: "An XML document is in EBCDIC, which can't be read here. Convert the document to UTF-8.")
            #else
            isUTF8 = false
            #endif
        } else if let encoding = legacyEncoding(of: data) {
            isUTF8 = false
            #if canImport(Glibc) || canImport(Musl)
            if let converted = convertToUTF8(data, from: encoding.lowercased()) {
                prepared = removingDeclaredEncoding(Data(String(decoding: converted, as: UTF8.self).utf8))
                isUTF8 = true
            } else if parserKnows(encoding: encoding), let end = declaredEncoding(in: data)?.declarationEnd {
                // The declaration is written again the one way the parser
                // is known to take the encoding from. Had it found fault
                // with the document's own and read on without converting,
                // it would have met bytes it traps on.
                prepared = Data("<?xml version=\"1.0\" encoding=\"\(encoding)\"?>".utf8) + data.dropFirst(end)
            } else {
                throw .malformed(reason: "An XML document declares the encoding \(encoding), which can't be decoded. Convert the document to UTF-8.")
            }
            #endif
        } else if String(data: data, encoding: .utf8) == nil {
            prepared = repairingUTF8(data)
        }
        #if canImport(Darwin)
        _ = isUTF8
        return Prepared(data: prepared, marker: nil)
        #else
        return givingDataToProcessingInstructions(prepared, isUTF8: isUTF8)
        #endif
    }

    /// `data` with U+FFFD in place of whatever isn't UTF-8, one for each
    /// byte or cut-short character, as `String(decoding:as:)` puts them.
    /// That initializer takes three seconds over a megabyte of bad bytes,
    /// so a file of them held the reader up for minutes.
    package static func repairingUTF8(_ data: Data) -> Data {
        let bytes = [UInt8](data)
        var result: [UInt8] = []
        result.reserveCapacity(bytes.count)
        var index = 0
        while index < bytes.count {
            let lead = bytes[index]
            if lead < 0x80 {
                result.append(lead)
                index += 1
                continue
            }
            // How many bytes follow the first, and what the second may be.
            // The second is where overlong forms, surrogates and values
            // past U+10FFFF show.
            let following: Int
            let second: ClosedRange<UInt8>
            switch lead {
            case 0xC2...0xDF: (following, second) = (1, 0x80...0xBF)
            case 0xE0: (following, second) = (2, 0xA0...0xBF)
            case 0xED: (following, second) = (2, 0x80...0x9F)
            case 0xE1...0xEF: (following, second) = (2, 0x80...0xBF)
            case 0xF0: (following, second) = (3, 0x90...0xBF)
            case 0xF1...0xF3: (following, second) = (3, 0x80...0xBF)
            case 0xF4: (following, second) = (3, 0x80...0x8F)
            default: (following, second) = (0, 0x80...0xBF)
            }
            var end = index + 1
            if following > 0 {
                while end < bytes.count, end - index <= following,
                      (end == index + 1 ? second : 0x80...0xBF).contains(bytes[end]) {
                    end += 1
                }
            }
            if following > 0, end - index == following + 1 {
                result.append(contentsOf: bytes[index..<end])
            } else {
                result.append(contentsOf: [0xEF, 0xBF, 0xBD])
            }
            index = end
        }
        return Data(result)
    }

    #if !canImport(Darwin)
    /// Whether Foundation's parser can decode `encoding`, found out by
    /// giving it a document of one empty element that declares it. On
    /// Linux it knows more names than iconv does, such as `x-sjis`.
    private static func parserKnows(encoding: String) -> Bool {
        // An encoding's name is ASCII letters, digits, ".", "_" and "-".
        guard !encoding.isEmpty, encoding.utf8.allSatisfy({ byte in
            (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte | 0x20) || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
                || byte == UInt8(ascii: ".") || byte == UInt8(ascii: "_") || byte == UInt8(ascii: "-")
        }) else { return false }
        let parser = XMLParser(data: Data("<?xml version=\"1.0\" encoding=\"\(encoding)\"?><r/>".utf8))
        return parser.parse() && parser.parserError == nil
    }
    #endif

    #if canImport(Glibc) || canImport(Musl)
    /// `data` converted from `encoding` to UTF-8 with iconv, with U+FFFD
    /// for anything the encoding has no character for, or `nil` when iconv
    /// doesn't know the encoding.
    private static func convertToUTF8(_ data: Data, from encoding: String) -> Data? {
        // An XML encoding name is ASCII letters, digits, ".", "_" and "-".
        // Anything else can't name an encoding, and "/" would reach iconv's
        // own options.
        guard encoding.utf8.allSatisfy({ byte in
            (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte) || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
                || byte == UInt8(ascii: ".") || byte == UInt8(ascii: "_") || byte == UInt8(ascii: "-")
        }) else { return nil }
        guard let converter = unsafe iconv_open("UTF-8", encoding),
              unsafe converter != UnsafeMutableRawPointer(bitPattern: -1)
        else { return nil }
        defer { _ = unsafe iconv_close(converter) }

        var input = data.map { CChar(bitPattern: $0) }
        var chunk = [CChar](repeating: 0, count: 1 << 16)
        var result = Data()
        var succeeded = true
        // Safe: iconv reads at most `inputLeft` bytes from `input` and
        // writes at most `outputLeft` bytes to `chunk`, moving each pointer
        // by what it used. Both arrays outlive the closures.
        input.withUnsafeMutableBufferPointer { source in
            var inputPointer = source.baseAddress
            var inputLeft = source.count
            while inputLeft > 0 {
                let inputBefore = inputLeft
                var failure: Int32 = 0
                let written = chunk.withUnsafeMutableBufferPointer { target -> Int in
                    var outputPointer = target.baseAddress
                    var outputLeft = target.count
                    if unsafe iconv(converter, &inputPointer, &inputLeft, &outputPointer, &outputLeft) == -1 {
                        failure = errno
                    }
                    return target.count - outputLeft
                }
                result.append(contentsOf: chunk[..<written].map { UInt8(bitPattern: $0) })
                if failure == EILSEQ || failure == EINVAL {
                    // A byte the encoding doesn't define, or a character cut
                    // short by the end of the file.
                    result.append(contentsOf: [0xEF, 0xBF, 0xBD])
                    unsafe inputPointer = inputPointer?.advanced(by: 1)
                    inputLeft -= 1
                } else if failure != 0 && failure != E2BIG || (written == 0 && inputLeft == inputBefore) {
                    succeeded = false
                    return
                }
            }
        }
        return succeeded ? result : nil
    }
    #endif

    /// The UTF-16 or UTF-32 encoding a document's first bytes show, from
    /// its byte order mark or from how `<` is stored, and how long the
    /// mark is.
    private static func wideEncoding(of start: [UInt8]) -> (encoding: String.Encoding, markLength: Int)? {
        if start.starts(with: [0xFF, 0xFE, 0x00, 0x00]) { return (.utf32LittleEndian, 4) }
        if start.starts(with: [0x00, 0x00, 0xFE, 0xFF]) { return (.utf32BigEndian, 4) }
        if start.starts(with: [0xFF, 0xFE]) { return (.utf16LittleEndian, 2) }
        if start.starts(with: [0xFE, 0xFF]) { return (.utf16BigEndian, 2) }
        if start.starts(with: [0x3C, 0x00, 0x00, 0x00]) { return (.utf32LittleEndian, 0) }
        if start.starts(with: [0x00, 0x00, 0x00, 0x3C]) { return (.utf32BigEndian, 0) }
        if start.starts(with: [0x3C, 0x00]) { return (.utf16LittleEndian, 0) }
        if start.starts(with: [0x00, 0x3C]) { return (.utf16BigEndian, 0) }
        return nil
    }

    /// Where a document's XML declaration names its encoding: the bytes
    /// of the whole `encoding="..."` and the name inside it.
    ///
    /// Only the declaration itself counts: `<?xml` and whitespace at the
    /// very start, after a UTF-8 byte order mark if there is one, up to
    /// its `?>`. `<?xml-stylesheet encoding="..."?>` is something else.
    static func declaredEncoding(in data: Data) -> (whole: Range<Int>, name: String, declarationEnd: Int)? {
        let bytes = [UInt8](data.prefix(5 + 3 + 1))
        let mark = bytes.starts(with: [0xEF, 0xBB, 0xBF]) ? 3 : 0
        let isSpace = { (byte: UInt8) in byte == 0x20 || byte == 0x09 || byte == 0x0A || byte == 0x0D }
        guard bytes.dropFirst(mark).starts(with: Array("<?xml".utf8)), bytes.count > mark + 5, isSpace(bytes[mark + 5]) else {
            return nil
        }
        let first = data.startIndex + mark + 5
        guard let close = data.range(of: Data("?>".utf8), in: first..<data.endIndex) else { return nil }
        let declaration = [UInt8](data[first..<close.lowerBound])
        // Its contents are `name="value"` or `name='value'`, one after the other.
        var index = 0
        while true {
            while index < declaration.count, isSpace(declaration[index]) { index += 1 }
            let nameStart = index
            while index < declaration.count, declaration[index] != UInt8(ascii: "="), !isSpace(declaration[index]) { index += 1 }
            let name = declaration[nameStart..<index]
            while index < declaration.count, isSpace(declaration[index]) { index += 1 }
            guard !name.isEmpty, index < declaration.count, declaration[index] == UInt8(ascii: "=") else { return nil }
            index += 1
            while index < declaration.count, isSpace(declaration[index]) { index += 1 }
            guard index < declaration.count, declaration[index] == UInt8(ascii: "\"") || declaration[index] == UInt8(ascii: "'") else {
                return nil
            }
            let quote = declaration[index]
            let valueStart = index + 1
            guard let valueEnd = declaration[valueStart...].firstIndex(of: quote) else { return nil }
            index = valueEnd + 1
            if name.elementsEqual("encoding".utf8) {
                let offset = mark + 5
                return (
                    (offset + nameStart)..<(offset + index),
                    String(decoding: declaration[valueStart..<valueEnd], as: UTF8.self),
                    close.upperBound - data.startIndex
                )
            }
        }
    }

    /// `data` without the encoding its XML declaration names, which no
    /// longer holds once the text has been converted.
    private static func removingDeclaredEncoding(_ data: Data) -> Data {
        guard let encoding = declaredEncoding(in: data) else { return data }
        var data = data
        data.removeSubrange((data.startIndex + encoding.whole.lowerBound)..<(data.startIndex + encoding.whole.upperBound))
        return data
    }

    /// The encoding an 8-bit document declares, when it isn't UTF-8.
    ///
    /// A document with a UTF-8 byte order mark or no declared encoding is
    /// UTF-8. So is one whose declaration could be read as ASCII but names
    /// UTF-16 or UTF-32: the name is wrong, since those encodings don't
    /// store ASCII in single bytes.
    private static func legacyEncoding(of data: Data) -> String? {
        if data.starts(with: [0xEF, 0xBB, 0xBF]) {
            return nil
        }
        guard let name = declaredEncoding(in: data)?.name else { return nil }
        let unicode = ["utf-8", "utf8", "utf-16", "utf16", "utf-16le", "utf-16be", "utf-32", "utf32", "utf-32le", "utf-32be", "ucs-2", "ucs-4", "iso-10646-ucs-2", "iso-10646-ucs-4"]
        return name.isEmpty || unicode.contains(name.lowercased()) ? nil : name
    }

    #if !canImport(Darwin)
    /// `data` with something put before every `?>` that follows its `<?`
    /// with no whitespace between them, so no processing instruction is
    /// only a name.
    ///
    /// Every such `?>` is treated this way, wherever it is, because the
    /// parser keeps reading after an error and may then take one inside a
    /// comment or a CDATA section for the end of a processing instruction.
    /// So the same characters written as text, as in
    /// `<![CDATA[<?php?>]]>`, get it too. What's put there is a space and
    /// a marker the document doesn't contain, and `TreeBuilder` takes the
    /// two out of any text or attribute they come back in, which leaves
    /// the text as it was written. In an instruction they are its data,
    /// which nothing reads.
    ///
    /// A document that isn't UTF-8 here is in an encoding only the parser
    /// knows. A marker can't be written in it, so it gets the space alone,
    /// and `<?php?>` written as text in such a document reads `<?php ?>`.
    private static func givingDataToProcessingInstructions(_ data: Data, isUTF8: Bool) -> Prepared {
        let bytes = [UInt8](data)
        let question = UInt8(ascii: "?")
        var insertions: [Int] = []
        // Whether a `<?` has been seen with no whitespace since.
        var isOpenWithoutSpace = false
        var index = 0
        while index < bytes.count {
            let byte = bytes[index]
            if byte == UInt8(ascii: "<"), index + 1 < bytes.count, bytes[index + 1] == question {
                isOpenWithoutSpace = true
                index += 2
            } else if byte == question, index + 1 < bytes.count, bytes[index + 1] == UInt8(ascii: ">") {
                if isOpenWithoutSpace {
                    insertions.append(index)
                }
                isOpenWithoutSpace = false
                index += 2
            } else {
                if byte == 0x20 || byte == 0x09 || byte == 0x0A || byte == 0x0D {
                    isOpenWithoutSpace = false
                }
                index += 1
            }
        }
        guard !insertions.isEmpty else { return Prepared(data: data, marker: nil) }

        var inserted: [UInt8] = [0x20]
        var marker: String?
        if isUTF8 {
            // Two private-use characters the document doesn't have next
            // to each other. Among 3,000 pairs one is always free in
            // practice; if none is, the space goes in alone.
            for offset in stride(from: 0, to: 6000, by: 2) {
                let candidate = String(String.UnicodeScalarView([0xE000 + offset, 0xE001 + offset].compactMap { Unicode.Scalar($0 as Int) }))
                if data.range(of: Data(candidate.utf8)) == nil {
                    marker = " " + candidate
                    inserted += Array(candidate.utf8)
                    break
                }
            }
        }

        var result = Data(capacity: bytes.count + insertions.count * inserted.count)
        var copied = 0
        for insertion in insertions {
            result.append(contentsOf: bytes[copied..<insertion])
            result.append(contentsOf: inserted)
            copied = insertion
        }
        result.append(contentsOf: bytes[copied...])
        return Prepared(data: result, marker: marker)
    }
    #endif
}

/// Builds the tree from parser callbacks. Used by one parser on one thread.
private final class TreeBuilder: NSObject, XMLParserDelegate {
    private let maxDepth: Int
    /// Text `XMLTree.prepare` put into the document, to take out again.
    private let marker: String?
    private var stack: [MarkupNode] = []
    /// The text read for the element on top of the stack since its last
    /// child element. The parser hands over one run of text in many
    /// pieces, and adding each to the last child copied the whole run
    /// every time: 12 MB of text took 18 seconds.
    private var text: String?
    private(set) var root: MarkupNode?
    private(set) var exceededDepth = false

    init(maxDepth: Int, marker: String?) {
        self.maxDepth = maxDepth
        self.marker = marker
    }

    func parser(
        _ parser: XMLParser,
        didStartElement elementName: String,
        namespaceURI: String?,
        qualifiedName qName: String?,
        attributes attributeDict: [String: String] = [:]
    ) {
        guard stack.count < maxDepth else {
            exceededDepth = true
            parser.abortParsing()
            return
        }
        endText()
        let name = elementName.split(separator: ":").last.map(String.init) ?? elementName
        let namespace = namespaceURI.flatMap { $0.isEmpty ? nil : $0 }
        var attributes = attributeDict
        if let marker {
            for (key, value) in attributeDict where value.contains(marker) {
                attributes[key] = value.replacingOccurrences(of: marker, with: "")
            }
        }
        stack.append(MarkupNode(name: name, namespace: namespace, attributes: attributes))
    }

    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName qName: String?) {
        endText()
        guard let element = stack.popLast() else { return }
        if stack.isEmpty {
            root = element
        } else {
            stack[stack.count - 1].children.append(.element(element))
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        appendText(string)
    }

    func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
        appendText(String(decoding: CDATABlock, as: UTF8.self))
    }

    private func appendText(_ piece: String) {
        guard !stack.isEmpty else { return }
        if text == nil {
            text = piece
        } else {
            text?.append(piece)
        }
    }

    /// Makes the text read so far a child of the element on top of the
    /// stack, or joins it to the text before it when only a comment or a
    /// processing instruction came between.
    private func endText() {
        guard var run = text, !stack.isEmpty else { return }
        text = nil
        if let marker, run.contains(marker) {
            run = run.replacingOccurrences(of: marker, with: "")
        }
        stack[stack.count - 1].children.append(.text(run))
    }
}
