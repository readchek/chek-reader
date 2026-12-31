import ChekReaderCore
import ChekReaderFB2
import ChekReaderTestSupport
import Foundation
import Testing

/// Damaged FictionBooks. See ``DamagedInput`` for how the cases are made
/// and how to replay one.
@Suite struct DamagedInputTests {
    /// A book in windows-1251, as many FictionBooks are, titled "Маяк".
    static var cyrillic: Data {
        let title: [UInt8] = [0xCC, 0xE0, 0xFF, 0xEA]
        var data = Data("""
            <?xml version="1.0" encoding="windows-1251"?>
            <FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
            <description><title-info><book-title>
            """.utf8)
        data.append(contentsOf: title)
        data.append(Data("</book-title><lang>ru</lang></title-info></description><body><section><title><p>".utf8))
        data.append(contentsOf: title)
        data.append(Data("""
            </p></title><p>
            """.utf8))
        data.append(contentsOf: title + [0x20] + title)
        data.append(Data("""
            </p><image l:href="#i.png"/></section></body>
            <binary id="i.png" content-type="image/png">iVBORw0KGgo=</binary></FictionBook>
            """.utf8))
        return data
    }

    static var zipped: Data {
        var zip = ZIPFixture()
        zip.add("__MACOSX/._book.fb2", "junk")
        zip.add("book.fb2", FB2Fixture.book)
        return zip.data()
    }

    static var seeds: [DamagedInput.Seed] {
        [
            DamagedInput.Seed("fb2", fileName: "book.fb2", Data(FB2Fixture.book.utf8)),
            DamagedInput.Seed("fb2-1251", fileName: "book.fb2", cyrillic),
            DamagedInput.Seed("fbz", fileName: "book.fb2.zip", zipped),
        ]
    }

    private static func format(of fileName: String) -> ReaderFormat {
        fileName.hasSuffix(".zip") ? .fb2Zip : .fb2
    }

    @Test func seedsReadCleanly() async throws {
        for seed in Self.seeds {
            let publication = try await FB2Module.open(.data(seed.bytes, fileName: seed.fileName), format: Self.format(of: seed.fileName), limits: .default)
            #expect(publication.metadata.title != nil, "\(seed.name)")
            #expect(publication.cover != nil || seed.name == "fb2-1251", "\(seed.name)")
            #expect(publication.warnings.isEmpty, "\(seed.name): \(publication.warnings)")
            #expect(await DamagedInput.read(publication, limits: .default) == nil, "\(seed.name)")
        }
    }

    @Test func damagedFictionBooks() async {
        await DamagedInput.run("fb2", seeds: Self.seeds) { item in
            let format = Self.format(of: item.fileName)
            let problem = await DamagedInput.openAndRead(item, wellFormed: true) { source, limits in
                try await FB2Module.open(source, format: format, limits: limits)
            }
            #expect(problem == nil, "\(item.name)")
        }
    }
}
