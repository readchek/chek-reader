import ChekReaderComics
import ChekReaderCore
import ChekReaderTestSupport
import Foundation
import Testing

/// Damaged CBZ and CBT comics. See ``DamagedInput`` for how the cases are
/// made and how to replay one.
@Suite struct DamagedInputTests {
    static let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3])
    static let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0]) + Data("fake jpeg".utf8)
    static let comicInfo = """
        <?xml version="1.0"?>
        <ComicInfo><Title>Seed &amp; Co</Title><Series>Fuzz</Series><Number>1.5</Number><Writer>A, B</Writer>
        <Summary>Short</Summary><Year>2020</Year><Month>2</Month><Day>3</Day><LanguageISO>en</LanguageISO>
        <Manga>YesAndRightToLeft</Manga><Pages><Page Image="0"/><Page Image="1" Type="FrontCover" Bookmark="Two"/></Pages></ComicInfo>
        """

    static var cbz: Data {
        var zip = ZIPFixture()
        zip.add("ComicInfo.xml", comicInfo)
        zip.add(ZIPFixture.Entry(name: "pages/001.png", content: png))
        zip.add(ZIPFixture.Entry(name: "pages/002.jpg", content: jpeg))
        zip.add(ZIPFixture.Entry(name: "extras/10.jpg", content: jpeg))
        zip.add("__MACOSX/._001.png", "junk")
        return zip.data()
    }

    static func cbt(longNames: Bool) -> Data {
        var tar = TARFixture()
        tar.add("ComicInfo.xml", comicInfo)
        let folder = longNames ? String(repeating: "long-folder-name/", count: 8) : "pages/"
        tar.add(folder + "001.png", png)
        tar.add(folder + "002.jpg", jpeg)
        return tar.data()
    }

    static var seeds: [DamagedInput.Seed] {
        [
            DamagedInput.Seed("cbz", fileName: "comic.cbz", cbz),
            DamagedInput.Seed("cbt", fileName: "comic.cbt", cbt(longNames: false)),
            DamagedInput.Seed("cbt-long", fileName: "comic.cbt", cbt(longNames: true)),
        ]
    }

    private static func format(of seed: String) -> ReaderFormat {
        seed.hasSuffix(".cbt") ? .cbt : .cbz
    }

    @Test func seedsReadCleanly() async throws {
        for seed in Self.seeds {
            let publication = try await ComicsModule.open(.data(seed.bytes, fileName: seed.fileName), format: Self.format(of: seed.fileName), limits: .default)
            #expect(publication.metadata.title == "Seed & Co", "\(seed.name)")
            #expect(publication.readingOrder.count >= 2, "\(seed.name)")
            #expect(publication.warnings.isEmpty, "\(seed.name): \(publication.warnings)")
            #expect(await DamagedInput.read(publication, limits: .default) == nil, "\(seed.name)")
        }
    }

    @Test func damagedComics() async {
        await DamagedInput.run("comics", seeds: Self.seeds) { item in
            let limits = DamagedInput.limits(for: item)
            let format = Self.format(of: item.fileName)
            guard let publication = try? await ComicsModule.open(.data(item.bytes, fileName: item.fileName), format: format, limits: limits) else { return }
            #expect(await DamagedInput.read(publication, limits: limits) == nil, "\(item.name)")
            #expect(publication.readingOrder.count <= limits.maxArchiveEntries, "\(item.name)")
            // A page is exactly as long as the archive says it is.
            for link in publication.readingOrder {
                guard let data = try? await publication.data(at: link.href),
                      let length = try? await publication.length(of: link.path)
                else { continue }
                #expect(Int64(data.count) == length, "\(item.name): \(link.href)")
            }
        }
    }
}
