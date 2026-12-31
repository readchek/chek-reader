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
        let data = try prepare(data)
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
        let builder = TreeBuilder(maxDepth: limits.maxXMLDepth)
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
    /// `<?break?>`. So on Linux it is only ever given valid UTF-8: other
    /// encodings are converted here with iconv, the converter the parser
    /// itself uses there, and such an instruction gets a space before its
    /// end, which changes nothing about it.
    static func prepare(_ data: Data) throws(ReaderError) -> Data {
        let start = [UInt8](data.prefix(4))
        var prepared = data
        if let wide = wideEncoding(of: start) {
            guard let text = String(data: data.dropFirst(wide.markLength), encoding: wide.encoding) else {
                throw .malformed(reason: "An XML document starts as UTF-16 or UTF-32 text but isn't valid in that encoding.")
            }
            prepared = Data(removingDeclaredEncoding(text).utf8)
        } else if let encoding = legacyEncoding(of: data) {
            #if canImport(Glibc) || canImport(Musl)
            guard let converted = convertToUTF8(data, from: encoding) else {
                throw .malformed(reason: "An XML document declares the encoding \(encoding), which can't be decoded. Convert the document to UTF-8.")
            }
            prepared = Data(removingDeclaredEncoding(String(decoding: converted, as: UTF8.self)).utf8)
            #else
            _ = encoding
            #endif
        } else if String(data: data, encoding: .utf8) == nil {
            prepared = Data(String(decoding: data, as: UTF8.self).utf8)
        }
        #if canImport(Darwin)
        return prepared
        #else
        return spacingEmptyProcessingInstructions(prepared)
        #endif
    }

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

    /// Where the XML declaration names its encoding: the whole
    /// `encoding="..."` and the name inside it.
    private static func declaredEncoding(in declaration: Substring) -> (whole: Range<String.Index>, name: Substring)? {
        guard let keyword = declaration.range(of: "encoding") else { return nil }
        let afterKeyword = declaration[keyword.upperBound...].drop { $0.isWhitespace || $0 == "=" }
        guard let quote = afterKeyword.first, quote == "\"" || quote == "'" else { return nil }
        let name = afterKeyword.dropFirst().prefix { $0 != quote }
        guard name.endIndex < declaration.endIndex else { return nil }
        return (keyword.lowerBound..<declaration.index(after: name.endIndex), name)
    }

    /// The XML declaration at the start of `text`, when it has one.
    private static func declaration(of text: Substring) -> Substring? {
        guard text.hasPrefix("<?xml"), let end = text.firstIndex(of: ">") else { return nil }
        return text[..<end]
    }

    /// `text` without the encoding its XML declaration names, which no
    /// longer holds once the text has been converted.
    private static func removingDeclaredEncoding(_ text: String) -> String {
        guard let declaration = declaration(of: text.prefix(256)),
              let encoding = declaredEncoding(in: declaration)
        else { return text }
        var text = text
        text.removeSubrange(encoding.whole)
        return text
    }

    /// The encoding an 8-bit document declares, in lowercase, when it
    /// isn't UTF-8.
    ///
    /// A document with a UTF-8 byte order mark or no declared encoding is
    /// UTF-8. So is one whose declaration could be read as ASCII but names
    /// UTF-16 or UTF-32: the name is wrong, since those encodings don't
    /// store ASCII in single bytes.
    private static func legacyEncoding(of data: Data) -> String? {
        if data.starts(with: [0xEF, 0xBB, 0xBF]) {
            return nil
        }
        let start = String(decoding: data.prefix(256), as: UTF8.self)
        guard let declaration = declaration(of: start[...]),
              let encoding = declaredEncoding(in: declaration)
        else { return nil }
        let name = encoding.name.lowercased()
        let unicode = ["utf-8", "utf8", "utf-16", "utf16", "utf-16le", "utf-16be", "utf-32", "utf32", "utf-32le", "utf-32be", "ucs-2", "ucs-4", "iso-10646-ucs-2", "iso-10646-ucs-4"]
        return name.isEmpty || unicode.contains(name) ? nil : name
    }

    #if !canImport(Darwin)
    /// `data` with a space put before every `?>` that follows its `<?`
    /// with no whitespace between them, so no processing instruction is
    /// only a name.
    ///
    /// Every `?>` is treated this way, wherever it is, because the parser
    /// keeps reading after an error and may then take one inside a comment
    /// or a CDATA section for the end of a processing instruction. The
    /// cost is that `<?name?>` written as text in a CDATA section reads as
    /// `<?name ?>` on Linux.
    private static func spacingEmptyProcessingInstructions(_ data: Data) -> Data {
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
        guard !insertions.isEmpty else { return data }

        var result = Data(capacity: bytes.count + insertions.count)
        var copied = 0
        for insertion in insertions {
            result.append(contentsOf: bytes[copied..<insertion])
            result.append(0x20)
            copied = insertion
        }
        result.append(contentsOf: bytes[copied...])
        return result
    }
    #endif
}

/// Builds the tree from parser callbacks. Used by one parser on one thread.
private final class TreeBuilder: NSObject, XMLParserDelegate {
    private let maxDepth: Int
    private var stack: [MarkupNode] = []
    private(set) var root: MarkupNode?
    private(set) var exceededDepth = false

    init(maxDepth: Int) {
        self.maxDepth = maxDepth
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
        let name = elementName.split(separator: ":").last.map(String.init) ?? elementName
        let namespace = namespaceURI.flatMap { $0.isEmpty ? nil : $0 }
        stack.append(MarkupNode(name: name, namespace: namespace, attributes: attributeDict))
    }

    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName qName: String?) {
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

    private func appendText(_ text: String) {
        guard !stack.isEmpty else { return }
        let last = stack.count - 1
        if case .text(let previous) = stack[last].children.last {
            // The parser can split one run of text into several callbacks.
            stack[last].children[stack[last].children.count - 1] = .text(previous + text)
        } else {
            stack[last].children.append(.text(text))
        }
    }
}
