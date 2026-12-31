import ChekReaderCore
@testable import ChekReaderMOBI
import ChekReaderTestSupport
import Foundation
import Testing

/// Damaged MOBI and AZW3 books and the decoders inside them. See
/// ``DamagedInput`` for how the cases are made and how to replay one.
@Suite struct DamagedInputTests {
    /// A MOBI 6 book with PalmDOC text over several records, trailing
    /// entries, an NCX index, EXTH metadata and a cover.
    static var compressed: Data {
        var fixture = MOBIModuleTests.mobi6Book().fixture
        fixture.compression = .palmDOC
        fixture.recordSize = 100
        fixture.extraDataFlags = 0b11
        fixture.trailer = [0x00, 0xAA, 0xBB, 0x83]
        fixture.add(exth: 100, "Ada Writer")
        fixture.add(exth: 503, "Updated Title")
        fixture.add(exth: 524, "en")
        let labels = MOBIFixture.cncx(["One", "Two"])
        fixture.ncx = MOBIFixture.index(
            tags: [MOBIFixture.IndexTag(1), MOBIFixture.IndexTag(3), MOBIFixture.IndexTag(4)],
            entries: [
                (name: "0", values: [1: [10], 3: [labels.offsets[0]], 4: [0]]),
                (name: "1", values: [1: [200], 3: [labels.offsets[1]], 4: [1]]),
            ],
            cncx: [labels.record]
        )
        return fixture.data()
    }

    /// A Windows-1252 book whose text is HUFF/CDIC compressed, with one
    /// phrase nested in another.
    static var huffCDIC: Data {
        // With the test HUFF table, byte `b` of the text selects phrase 255 - `b`.
        var fixture = MOBIFixture(bytes: [0x00, 0x02, 0x01, 0x02, 0x03])
        fixture.encoding = 1252
        fixture.images = [
            HuffCDICTests.huff,
            HuffCDICTests.cdic([
                0x00: (Array("<html><body><p>".utf8), false),
                0x01: (Array("</p><mbp:pagebreak/><p>".utf8), false),
                0x02: ([0x04, 0x04], true),
                0x03: (Array("</p></body></html>".utf8), false),
                0x04: (Array("Hello there. ".utf8), false),
            ]),
            MOBIModuleTests.jpeg,
        ]
        var data = fixture.data()
        // The fixture writes neither HUFF/CDIC compression nor where its
        // records are, so both go straight into the header record.
        let recordCount = Int(data[76]) << 8 | Int(data[77])
        let record0 = 78 + recordCount * 8 + 2
        func put(_ value: UInt32, width: Int, at offset: Int) {
            for index in 0..<width {
                data[record0 + offset + index] = UInt8(truncatingIfNeeded: value >> UInt32(8 * (width - 1 - index)))
            }
        }
        put(17480, width: 2, at: 0)
        put(13 * 5, width: 4, at: 4)
        put(2, width: 4, at: 0x70)
        put(2, width: 4, at: 0x74)
        return data
    }

    static var seeds: [DamagedInput.Seed] {
        [
            DamagedInput.Seed("mobi6", fileName: "book.mobi", MOBIModuleTests.mobi6Book().fixture.data()),
            DamagedInput.Seed("palmdoc", fileName: "book.mobi", compressed),
            DamagedInput.Seed("huffcdic", fileName: "book.mobi", huffCDIC),
            DamagedInput.Seed("kf8", fileName: "book.azw3", KF8Tests.book().fixture.data()),
        ]
    }

    @Test func seedsReadCleanly() async throws {
        for seed in Self.seeds {
            let publication = try await MOBIModule.open(.data(seed.bytes, fileName: seed.fileName), format: .mobi, limits: .default)
            // The HUFF/CDIC book is too small to have a table of contents.
            #expect(publication.warnings.isEmpty || seed.name == "huffcdic", "\(seed.name): \(publication.warnings)")
            #expect(await DamagedInput.read(publication, limits: .default) == nil, "\(seed.name)")
            let first = String(decoding: try await publication.data(at: publication.readingOrder[0].href), as: UTF8.self)
            if seed.name == "huffcdic" {
                #expect(first.contains("Hello there. Hello there. "), "\(seed.name)")
            }
            if seed.name == "palmdoc" {
                #expect(publication.metadata.title == "Updated Title")
                #expect(publication.tableOfContents.map(\.title) == ["One"], "\(publication.tableOfContents)")
            }
        }
    }

    @Test func damagedBooks() async {
        await DamagedInput.run("mobi", seeds: Self.seeds) { item in
            let problem = await DamagedInput.openAndRead(item) { source, limits in
                try await MOBIModule.open(source, format: .mobi, limits: limits)
            }
            #expect(problem == nil, "\(item.name)")
        }
    }

    @Test func damagedPalmDOC() async {
        let text = Array((0..<40).map { "<p>Paragraph \($0) \u{2014} caf\u{E9}.</p>" }.joined().utf8)
        let seeds = [DamagedInput.Seed("palmdoc", fileName: "record.bin", Data(MOBIFixture.palmDOC(text)))]
        await DamagedInput.run("palmdoc", seeds: seeds) { item in
            for limit in [0, 64, 1 << 20] {
                if let output = try? PalmDOC.decompress([UInt8](item.bytes), limit: limit) {
                    #expect(output.count <= limit, "\(item.name)")
                }
            }
        }
    }

    @Test func damagedHuffCDIC() async {
        let cdic = HuffCDICTests.cdic([
            0x00: (Array("Hello".utf8), false), 0x01: (Array(", ".utf8), false),
            0x02: ([0x00, 0x01, 0x03], true), 0x03: ([0x00, 0x00], true),
        ])
        let seeds = [
            DamagedInput.Seed("huff", fileName: "huff.bin", Data(HuffCDICTests.huff)),
            DamagedInput.Seed("cdic", fileName: "cdic.bin", Data(cdic)),
            DamagedInput.Seed("text", fileName: "text.bin", Data([0x02, 0x00, 0x03, 0x01, 0x02])),
        ]
        await DamagedInput.run("huffcdic", seeds: seeds) { item in
            let bytes = [UInt8](item.bytes)
            let huff = item.name.hasPrefix("huff") ? bytes : HuffCDICTests.huff
            let dictionary = item.name.hasPrefix("cdic") ? bytes : cdic
            let text: [UInt8] = item.name.hasPrefix("text") ? bytes : [0x02, 0x00, 0x03, 0x01, 0x02]
            guard var decoder = try? HuffCDIC(huff: huff, cdics: [dictionary]) else { return }
            for limit in [16, 1 << 16] {
                if let output = try? decoder.decompress(text, limit: limit) {
                    #expect(output.count <= limit, "\(item.name)")
                }
            }
        }
    }
}
