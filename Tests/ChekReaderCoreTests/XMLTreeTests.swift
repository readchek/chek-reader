import ChekReaderCore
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
}
