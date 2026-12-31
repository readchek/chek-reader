@testable import ChekReaderCore
import ChekReaderTestSupport
import Foundation
import Testing

/// Damaged archives, XML, DEFLATE streams, markup and locators. See
/// ``DamagedInput`` for how the cases are made and how to replay one.
@Suite struct DamagedInputTests {
    static let xml = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE package>
        <package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
          <metadata><dc:title id="t">Caf&#233; &amp; <![CDATA[<Tea>]]></dc:title><!-- note --></metadata>
          <manifest><item id="a" href="a%20b.xhtml" media-type="application/xhtml+xml"/></manifest>
          <?instruction data?>
        </package>
        """

    static let html = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE html>
        <html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title><style>p { color: red }</style></head>
        <body><h1 title="a > b">One</h1><!-- <p>no</p> --><p>Tom &amp; Jerry &lt;3 caf&eacute; &#8212; &#x201C;yes&#x201D;.
        <script>var x = "<p>";</script><![CDATA[a < b]]>&nbsp;c</p><br/><img alt="x" src='y'/></body></html>
        """

    static let locator = """
        {"href":"chapter1.xhtml","type":"application/xhtml+xml","title":"Chapter 1",
         "locations":{"fragments":["p12"],"progression":0.4318,"totalProgression":0.07,"position":14},
         "text":{"before":"It was ","highlight":"a dark","after":" and stormy night"}}
        """

    static var archive: Data {
        var zip = ZIPFixture()
        zip.add("mimetype", "application/epub+zip")
        zip.add(ZIPFixture.Entry(name: "text/lines.txt", content: DeflateVectors.dynamicText, deflated: DeflateVectors.dynamic))
        zip.add(ZIPFixture.Entry(name: "text/fixed.txt", content: DeflateVectors.fixedText, deflated: DeflateVectors.fixed))
        zip.add("folder/", "")
        zip.add("images\\b.png", "b")
        zip.add(ZIPFixture.Entry(name: "caf\u{E9}.txt", content: Data("latin".utf8), flags: 0))
        return zip.data()
    }

    @Test func seedsReadCleanly() async throws {
        let archive = try ZIPArchive(data: Self.archive, limits: .default)
        #expect(archive.entries.count == 5)
        for entry in archive.entries.values {
            #expect(try archive.read(entry).count == Int(entry.uncompressedSize))
        }
        #expect(try XMLTree.parse(Data(Self.xml.utf8), limits: .default).name == "package")
        _ = try JSONDecoder().decode(Locator.self, from: Data(Self.locator.utf8))
    }

    @Test func damagedZIPArchives() async {
        await DamagedInput.run("zip", seeds: [DamagedInput.Seed("zip", fileName: "book.zip", Self.archive)]) { item in
            let limits = DamagedInput.limits(for: item)
            guard let archive = try? ZIPArchive(data: item.bytes, limits: limits) else { return }
            #expect(archive.entries.count <= limits.maxArchiveEntries, "\(item.name)")
            for entry in archive.entries.values {
                guard let data = try? archive.read(entry) else { continue }
                #expect(Int64(data.count) == entry.uncompressedSize, "\(item.name): \(entry.path)")
                #expect(Int64(data.count) <= limits.maxResourceBytes, "\(item.name): \(entry.path)")
            }
        }
    }

    /// The same damaged archive read over range requests must agree with
    /// reading it from memory, entry for entry.
    @Test func damagedRemoteZIPArchives() async {
        await DamagedInput.run("remote-zip", seeds: [DamagedInput.Seed("zip", fileName: "book.zip", Self.archive)]) { item in
            let limits = DamagedInput.limits(for: item)
            let server = RangeServer(item.bytes)
            let local = try? ZIPArchive(data: item.bytes, limits: limits)
            guard let remote = try? await RemoteZIPArchive.open(server.url, options: server.options(), limits: limits) else { return }
            guard let local else {
                Issue.record("\(item.name): opened over range requests but not from memory")
                return
            }
            #expect(remote.paths == local.paths, "\(item.name)")
            for path in (local.paths ?? []).sorted() {
                let fromMemory = try? local.read(path)
                let fromServer = try? await remote.data(at: path)
                #expect(fromMemory == fromServer, "\(item.name): \(path)")
            }
        }
    }

    @Test func damagedDeflateStreams() async {
        let seeds = [
            DamagedInput.Seed("fixed", fileName: "fixed.deflate", DeflateVectors.fixed),
            DamagedInput.Seed("dynamic", fileName: "dynamic.deflate", DeflateVectors.dynamic),
            DamagedInput.Seed("stored", fileName: "stored.deflate", DeflateVectors.stored),
        ]
        await DamagedInput.run("deflate", seeds: seeds) { item in
            for expected in [0, 5, DeflateVectors.fixedText.count, DeflateVectors.dynamicText.count, 1 << 16] {
                if let output = try? Inflate.swiftDecompress(item.bytes, expectedSize: expected) {
                    #expect(output.count == expected, "\(item.name)")
                }
                if let output = try? Inflate.decompress(item.bytes, expectedSize: expected) {
                    #expect(output.count == expected, "\(item.name)")
                }
            }
        }
    }

    @Test func damagedXML() async {
        var utf16 = Data([0xFF, 0xFE])
        for unit in Self.xml.replacingOccurrences(of: "UTF-8", with: "UTF-16").utf16 {
            utf16.append(contentsOf: [UInt8(unit & 0xFF), UInt8(unit >> 8)])
        }
        let seeds = [
            DamagedInput.Seed("utf8", fileName: "package.opf", Data(Self.xml.utf8)),
            DamagedInput.Seed("utf16", fileName: "package.opf", utf16),
            // Encodings the reader converts itself, and one only the
            // parser knows, with text that looks like markup.
            DamagedInput.Seed("windows-1251", fileName: "package.opf", Self.legacy(encoding: "windows-1251", [0xCA, 0xED, 0xE8, 0xE3, 0xE0])),
            DamagedInput.Seed("shift_jis", fileName: "package.opf", Self.legacy(encoding: "shift_jis", [0x93, 0xFA, 0x96, 0x7B, 0x8C, 0xEA])),
            DamagedInput.Seed("x-sjis", fileName: "package.opf", Self.legacy(encoding: "x-sjis", [0x93, 0xFA, 0x96, 0x7B, 0x8C, 0xEA])),
            DamagedInput.Seed("markup-as-text", fileName: "package.opf", Self.legacy(encoding: "UTF-8", [0xC3, 0xA9])),
        ]
        await DamagedInput.run("xml", seeds: seeds) { item in
            let limits = DamagedInput.limits(for: item)
            guard let root = try? XMLTree.parse(item.bytes, limits: limits) else { return }
            #expect(Self.depth(of: root) <= limits.maxXMLDepth, "\(item.name)")
            _ = root.text
            _ = root.descendants(named: "item").map { $0.attribute("href") }
        }
    }

    /// A document that declares `encoding` and has `bytes` as a name's
    /// attribute, as text, in a comment and in a CDATA section, among
    /// processing instructions with and without data.
    private static func legacy(encoding: String, _ bytes: [UInt8]) -> Data {
        var data = Data("<?xml version=\"1.0\" encoding=\"\(encoding)\"?>\n<?break?><package a=\"".utf8)
        for part in ["\"><!-- ", " <?x?> --><?a b?><title>", "</title><![CDATA[<?php?> ", " ]]>?><?break?><item id='", "'/></package>"] {
            data.append(contentsOf: bytes)
            data.append(contentsOf: Array(part.utf8))
        }
        return data
    }

    private static func depth(of node: MarkupNode) -> Int {
        1 + (node.elements.map(depth(of:)).max() ?? 0)
    }

    @Test func damagedMarkup() async {
        await DamagedInput.run("html", seeds: [DamagedInput.Seed("html", fileName: "chapter.xhtml", Data(Self.html.utf8))]) { item in
            let text = HTMLText.flatten(String(decoding: item.bytes, as: UTF8.self))
            // Flattening only drops markup and decodes entities, the
            // longest of which stand for two characters.
            #expect(text.unicodeScalars.count <= item.bytes.count * 2, "\(item.name)")
            var found: [Locator] = []
            let resource = Locator(href: "chapter.xhtml", mediaType: "application/xhtml+xml")
            Publication.find("a", in: text, options: SearchOptions(limit: 50), resource: resource, into: &found)
            #expect(found.count <= 50, "\(item.name)")
            #expect(found.allSatisfy { (0...1).contains($0.locations.progression ?? -1) }, "\(item.name)")
        }
    }

    @Test func damagedLocators() async {
        await DamagedInput.run("locator", seeds: [DamagedInput.Seed("locator", fileName: "locator.json", Data(Self.locator.utf8))]) { item in
            guard let locator = try? JSONDecoder().decode(Locator.self, from: item.bytes) else { return }
            // Whatever decodes must encode and decode to itself again.
            guard let encoded = try? JSONEncoder().encode(locator) else {
                // JSON has no way to write infinity or NaN, which only a
                // number such as 1e999 decodes to.
                let numbers = [locator.locations.progression, locator.locations.totalProgression].compactMap { $0 }
                #expect(numbers.contains { !$0.isFinite }, "\(item.name): decoded but can't be encoded")
                return
            }
            #expect((try? JSONDecoder().decode(Locator.self, from: encoded)) == locator, "\(item.name)")
        }
    }

    @Test func damagedPrefixes() async {
        var tar = Data(count: 512)
        tar.replaceSubrange(257..<262, with: Data("ustar".utf8))
        var mobi = Data(count: 78)
        mobi.replaceSubrange(60..<68, with: Data("BOOKMOBI".utf8))
        let seeds = [
            DamagedInput.Seed("zip", fileName: "book", Self.archive),
            DamagedInput.Seed("epub", fileName: "book.bin", EPUBFixture.book(EPUBFixture.epub2)),
            DamagedInput.Seed("tar", fileName: "book.cbt", tar),
            DamagedInput.Seed("mobi", fileName: "book.azw3", mobi),
            DamagedInput.Seed("fb2", fileName: "book.fb2.zip", Data("<?xml version=\"1.0\"?><FictionBook>".utf8)),
            DamagedInput.Seed("pdf", fileName: "book.PDF", Data("%PDF-1.7\n".utf8)),
        ]
        await DamagedInput.run("sniffer", seeds: seeds) { item in
            let byContent = FormatSniffer.format(of: item.bytes)
            let byBoth = FormatSniffer.format(of: item.bytes, fileName: item.fileName)
            // A name can add a format or pick between two that share
            // their first bytes, but never hides one the bytes show.
            if byContent != nil {
                #expect(byBoth != nil, "\(item.name)")
            }
            let viaSource = try? await FormatSniffer.format(of: .data(item.bytes, fileName: item.fileName))
            #expect(viaSource == byBoth, "\(item.name)")
        }
    }

    // MARK: - Inputs that broke something

    /// An entry that records a size of 512 MiB got that much room set
    /// aside before a byte of it was decoded, whatever it really held.
    @Test func setsAsideRoomForTheDataThatIsThere() {
        #expect(Inflate.initialCapacity(inputCount: 3 << 20, limit: 512 << 20) == 12 << 20)
        #expect(Inflate.initialCapacity(inputCount: 10, limit: 512 << 20) == 1 << 16)
        #expect(Inflate.initialCapacity(inputCount: 10, limit: 100) == 100)
        #expect(Inflate.initialCapacity(inputCount: .max, limit: 100) == 100)
    }
}
