import ChekReaderCore
import ChekReaderTestSupport
import Foundation
import Testing

@Suite struct XMLTreeTests {
    @Test func matchesNamesWithoutPrefixes() throws {
        let xml = """
        <?xml version="1.0" encoding="UTF-8"?>
        <package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" version="2.0">
          <metadata>
            <dc:title>The <![CDATA[Title]]></dc:title>
            <dc:creator opf:role="aut" id="c1">Ada</dc:creator>
          </metadata>
        </package>
        """
        let root = try XMLTree.parse(Data(xml.utf8), limits: .default)
        #expect(root.name == "package")
        #expect(root.namespace == "http://www.idpf.org/2007/opf")
        #expect(root.attribute("version") == "2.0")
        let metadata = try #require(root.firstElement(named: "metadata"))
        #expect(metadata.firstElement(named: "title")?.trimmedText == "The Title")
        let creator = try #require(root.firstDescendant(named: "creator"))
        #expect(creator.attribute("role") == "aut")
        #expect(creator.attribute("id") == "c1")
    }

    @Test func collapsesWhitespaceAcrossElements() throws {
        let root = try XMLTree.parse(Data("<a>  Hello <b>big</b>\n   world  </a>".utf8), limits: .default)
        #expect(root.trimmedText == "Hello big world")
        #expect(root.elements(named: "b").count == 1)
    }

    @Test func enforcesTheDepthLimit() {
        let xml = String(repeating: "<a>", count: 5) + String(repeating: "</a>", count: 5)
        #expect(throws: ReaderError.limitExceeded(.xmlDepth)) {
            try XMLTree.parse(Data(xml.utf8), limits: ReaderLimits(maxXMLDepth: 4))
        }
        #expect(throws: Never.self) {
            try XMLTree.parse(Data(xml.utf8), limits: ReaderLimits(maxXMLDepth: 5))
        }
    }

    @Test func rejectsEntityDeclarations() {
        let xml = #"<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><x>&b;</x>"#
        #expect(malformedReason { _ = try XMLTree.parse(Data(xml.utf8), limits: .default) }?.contains("entities") == true)
    }

    @Test func rejectsMalformedDocuments() {
        #expect(malformedReason { _ = try XMLTree.parse(Data("<a><b></a>".utf8), limits: .default) } != nil)
        #expect(malformedReason { _ = try XMLTree.parse(Data("".utf8), limits: .default) } != nil)
    }

    /// Foundation's parser on Linux traps on these, so without the repair
    /// this test ends the test process.
    @Test(arguments: [
        "<a><!--\u{0}--><b>x</b></a>",
        "<a><b\u{0}/>x</a>",
        "<a><?in\u{0} data?><b>x</b></a>",
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><a><?in\u{0} data?><b>x</b></a>",
        "<a><![CDATA[\u{0}]]><b>x</b></a>",
    ])
    func survivesBytesThatAreNotUTF8(template: String) {
        // The NUL in each template marks where the bad bytes go.
        var data = Data()
        for byte in template.utf8 {
            data.append(contentsOf: byte == 0 ? [0xFF, 0xFF] : [byte])
        }
        do {
            let root = try XMLTree.parse(data, limits: .default)
            #expect(root.name == "a")
        } catch {
            guard case .malformed = error else {
                Issue.record("Unexpected error: \(error)")
                return
            }
        }
    }

    @Test func readsADocumentWithOneBadByteInItsText() throws {
        let data = Data("<a><b>caf".utf8) + Data([0xE9]) + Data("</b></a>".utf8)
        let root = try XMLTree.parse(data, limits: .default)
        #expect(root.firstElement(named: "b")?.text == "caf\u{FFFD}")
    }

    /// Foundation's parser on Linux reads a null pointer for these.
    @Test(arguments: ["<a><?break?><b>x</b></a>", "<?break?><a><b>x</b></a>", "<!DOCTYPE a [<?break?>]><a><b>x</b></a>"])
    func readsProcessingInstructionsWithoutData(xml: String) throws {
        let root = try XMLTree.parse(Data(xml.utf8), limits: .default)
        #expect(root.firstElement(named: "b")?.text == "x")
    }

    /// After an error the parser on Linux reads on, and here takes the
    /// second instruction, which has no data, for one of its own.
    @Test func survivesAProcessingInstructionInsideABrokenOne() {
        let xml = "<?xml version=\"1.0\" encodin\u{1}?\n<a><!-- <?x --><?break?><b>x</b></a>"
        _ = try? XMLTree.parse(Data(xml.utf8), limits: .default)
    }

    @Test(arguments: [String.Encoding.utf16LittleEndian, .utf16BigEndian, .utf32LittleEndian, .utf32BigEndian], [true, false])
    func readsWideEncodings(encoding: String.Encoding, hasMark: Bool) throws {
        let xml = "<?xml version=\"1.0\" encoding=\"UTF-16\"?><a><?break?><b>caf\u{E9} \u{1F600}</b></a>"
        var data = try #require(xml.data(using: encoding))
        if hasMark {
            let mark: [UInt8] = switch encoding {
            case .utf16LittleEndian: [0xFF, 0xFE]
            case .utf16BigEndian: [0xFE, 0xFF]
            case .utf32LittleEndian: [0xFF, 0xFE, 0x00, 0x00]
            default: [0x00, 0x00, 0xFE, 0xFF]
            }
            data = Data(mark) + data
        }
        let root = try XMLTree.parse(data, limits: .default)
        #expect(root.firstElement(named: "b")?.text == "caf\u{E9} \u{1F600}")
    }

    /// The check for entity declarations reads bytes, so a UTF-16
    /// document used to pass it.
    @Test func rejectsEntityDeclarationsInUTF16() throws {
        let xml = "<?xml version=\"1.0\"?><!DOCTYPE a [<!ENTITY x \"y\">]><a>&x;</a>"
        let data = Data([0xFF, 0xFE]) + (try #require(xml.data(using: .utf16LittleEndian)))
        #expect(malformedReason { _ = try XMLTree.parse(data, limits: .default) }?.contains("declares entities") == true)
    }

    @Test func leavesOtherEncodingsToTheParser() throws {
        let data = Data("<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><a><b>caf".utf8) + Data([0xE9]) + Data("</b></a>".utf8)
        let root = try XMLTree.parse(data, limits: .default)
        #expect(root.firstElement(named: "b")?.text == "caf\u{E9}")
    }

    /// A name the parser has no converter for left the bytes as they
    /// were, and Foundation's parser on Linux trapped on them.
    @Test(arguments: ["]TF-8", "UTF-16", "x-unknown", "utf-8//ignore"])
    func survivesBadBytesUnderAnEncodingThatCannotDecodeThem(encoding: String) {
        let data = Data("<?xml version=\"1.0\" encoding=\"\(encoding)\"?><a><!--".utf8) + Data([0xFF, 0xFF])
            + Data("--><b".utf8) + Data([0xFF]) + Data("/></a>".utf8)
        do {
            let root = try XMLTree.parse(data, limits: .default)
            #expect(root.name == "a")
        } catch {
            guard case .malformed = error else {
                Issue.record("Unexpected error: \(error)")
                return
            }
        }
    }

    @Test func decodesWindows1251() throws {
        // "Книга" in windows-1251, with a byte the encoding leaves undefined.
        let data = Data("<?xml version=\"1.0\" encoding=\"windows-1251\"?><a><!--".utf8) + Data([0xCA, 0x98])
            + Data("--><b>".utf8) + Data([0xCA, 0xED, 0xE8, 0xE3, 0xE0]) + Data("</b></a>".utf8)
        let root = try XMLTree.parse(data, limits: .default)
        #expect(root.firstElement(named: "b")?.text == "\u{41A}\u{43D}\u{438}\u{433}\u{430}")
    }

    /// What keeps a processing instruction with no data from crashing the
    /// parser on Linux used to leave a space in text that only looks like
    /// one. Text reads as it's written, on every platform.
    @Test(arguments: [
        ("<r><![CDATA[<?php?>]]><s>a<?b:c?>d</s></r>", ["<?php?>"], "ad"),
        ("<r><![CDATA[1<?2]]>3?>4<s/></r>", ["1<?23?>4"], ""),
        ("<r>a<!-- <?x?> -->b<![CDATA[<?y?>]]>c<?z?>d<s>?></s></r>", ["ab<?y?>cd"], "?>"),
        // Text that happens to be what's put into the document.
        ("<r><![CDATA[ <?a?> chek.pi.0. <?b?>]]> chek.pi.1.<s/></r>", [" <?a?> chek.pi.0. <?b?> chek.pi.1."], ""),
    ])
    func keepsTextThatLooksLikeAProcessingInstruction(xml: String, text: [String], inner: String) throws {
        let root = try XMLTree.parse(Data(xml.utf8), limits: .default)
        #expect(root.children.compactMap { child in
            if case .text(let text) = child { text } else { nil }
        } == text)
        #expect(root.firstElement(named: "s")?.text == inner)
    }

    /// Only `<?xml ` at the very start is the XML declaration. This one is
    /// UTF-8 and was read as windows-1251.
    @Test func takesOnlyTheXMLDeclarationForOne() throws {
        let xml = "<?xml-stylesheet encoding=\"windows-1251\" href=\"a\"?><r>\u{E9}</r>"
        #expect(try XMLTree.parse(Data(xml.utf8), limits: .default).text == "\u{E9}")
        let other = "<?xml version=\"1.0\" standalone='encoding=\"windows-1251\"'?><r>\u{E9}</r>"
        #expect((try? XMLTree.parse(Data(other.utf8), limits: .default))?.text != "\u{413}\u{A9}")
    }

    /// The declaration ends at its `?>`, however far that is. One longer
    /// than 256 bytes was missed, and its text read as UTF-8.
    @Test func readsALongXMLDeclaration() throws {
        // "Привет" in windows-1251.
        let data = Data(("<?xml version=\"1.0\"" + String(repeating: " ", count: 300) + "encoding='windows-1251' ?><r>").utf8)
            + Data([0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2]) + Data("</r>".utf8)
        #expect(try XMLTree.parse(data, limits: .default).text == "\u{41F}\u{440}\u{438}\u{432}\u{435}\u{442}")
    }

    #if canImport(FoundationXML)
    /// Names the parser on Linux knows and iconv doesn't. They were
    /// refused as encodings that can't be decoded.
    @Test(arguments: [
        ("x-sjis", [0x93, 0xFA, 0x96, 0x7B, 0x8C, 0xEA] as [UInt8], "\u{65E5}\u{672C}\u{8A9E}"),
        ("X-SJIS", [0x93, 0xFA, 0x96, 0x7B, 0x8C, 0xEA], "\u{65E5}\u{672C}\u{8A9E}"),
        ("ISO-LATIN-1", [0x63, 0x61, 0x66, 0xE9], "caf\u{E9}"),
        ("x-mac-cyrillic", [0x8F, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2], "\u{41F}\u{440}\u{438}\u{432}\u{435}\u{442}"),
        ("unicode-1-1-utf-8", [0x63, 0x61, 0x66, 0xC3, 0xA9], "caf\u{E9}"),
    ])
    func readsEncodingsOnlyTheParserKnows(encoding: String, bytes: [UInt8], text: String) throws {
        let data = Data("<?xml version=\"1.0\" encoding=\"\(encoding)\"?><r a=\"".utf8) + Data(bytes) + Data("\"><?break?><t>".utf8)
            + Data(bytes) + Data("</t></r>".utf8)
        let root = try XMLTree.parse(data, limits: .default)
        #expect(root.attribute("a") == text)
        #expect(root.firstElement(named: "t")?.text == text)
    }

    /// Text that looks like a processing instruction reads as written in
    /// such a document too.
    @Test func keepsTextInAnEncodingOnlyTheParserKnows() throws {
        let data = Data("<?xml version=\"1.0\" encoding=\"x-sjis\"?><?break?><r><![CDATA[<?php?> ".utf8)
            + Data([0x93, 0xFA]) + Data("]]>3?>4</r>".utf8)
        #expect(try XMLTree.parse(data, limits: .default).text == "<?php?> \u{65E5}3?>4")
    }
    #endif

    /// The parser finds fault with this declaration and reads on without
    /// converting from the encoding it names, which only the parser
    /// knows. On Linux it then trapped on the bytes in the comment.
    @Test func survivesADamagedDeclarationOfAnEncodingOnlyTheParserKnows() {
        let data = Data("<?xml version=\"1.0\" encorsion=\"1.0\" encoding=\"x-sjis\"?><a><!-- ".utf8)
            + Data([0x93, 0xFA, 0x96, 0x7B, 0xFF, 0x7F]) + Data(" --><b>".utf8) + Data([0x93, 0xFA]) + Data("</b></a>".utf8)
        _ = try? XMLTree.parse(data, limits: .default)
    }

    /// The parser hands a long run of text over in pieces, and each was
    /// added to a copy of all the ones before: 12 MB took 18 seconds. A
    /// document of bad bytes becomes such a run.
    @Test(.timeLimit(.minutes(5)), arguments: [[0xEF, 0xBF, 0xBD] as [UInt8], [0xFF]])
    func readsALongRunOfTextOnce(bytes: [UInt8]) {
        let growth = Scaling.growth(from: 250_000) { count in
            var data = Data("<r>".utf8)
            for _ in 0..<count { data.append(contentsOf: bytes) }
            data.append(contentsOf: Array("</r>".utf8))
            #expect((try? XMLTree.parse(data, limits: .default))?.text.unicodeScalars.count == count)
        }
        #expect(growth.isLinear, "\(growth)")
    }

    /// The repair is the reader's own, since the standard library's takes
    /// seconds over a megabyte of bad bytes. The two must agree.
    @Test func repairsBytesAsTheStandardLibraryDoes() {
        var random = SeededRandom(seed: 0x5EED_0F_BAD_B17E5)
        let pieces: [[UInt8]] = [
            [0x41], [0x7F], [0x80], [0xBF], [0xC0], [0xC1], [0xC2], [0xC2, 0xA9], [0xDF], [0xE0], [0xE0, 0x80], [0xE0, 0xA0], [0xE0, 0xA0, 0x80],
            [0xE2, 0x82], [0xE2, 0x82, 0xAC], [0xED], [0xED, 0x9F, 0xBF], [0xED, 0xA0, 0x80], [0xEF, 0xBF, 0xBD], [0xF0], [0xF0, 0x8F], [0xF0, 0x90],
            [0xF0, 0x9F, 0x98], [0xF0, 0x9F, 0x98, 0x80], [0xF4, 0x8F, 0xBF, 0xBF], [0xF4, 0x90], [0xF5], [0xF8], [0xFE], [0xFF], [0x3C], [0x00],
        ]
        for _ in 0..<5000 {
            var bytes: [UInt8] = []
            for _ in 0..<random.below(12) {
                bytes += random.below(4) == 0 ? [UInt8(random.below(256))] : pieces[random.below(pieces.count)]
            }
            #expect([UInt8](XMLTree.repairingUTF8(Data(bytes))) == Array(String(decoding: bytes, as: UTF8.self).utf8), "\(bytes)")
        }
    }
}
