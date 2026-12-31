@testable import ChekReaderArchives
import ChekReaderCore
import ChekReaderTestSupport
import Foundation
import Testing

/// Damaged CBR and CB7 comics, which libarchive reads. See
/// ``DamagedInput`` for how the cases are made and how to replay one.
@Suite struct DamagedInputTests {
    static let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3])
    static let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0]) + Data("fake jpeg".utf8)
    static let comicInfo = Data("""
        <?xml version="1.0"?>
        <ComicInfo><Title>Seed &amp; Co</Title><Manga>YesAndRightToLeft</Manga><Pages><Page Image="1" Type="FrontCover"/></Pages></ComicInfo>
        """.utf8)

    static let entries: [(name: String, content: Data)] = [
        ("ComicInfo.xml", comicInfo), ("pages/001.png", png), ("pages/002.jpg", jpeg), ("notes.txt", Data("x".utf8)),
    ]

    static var seeds: [DamagedInput.Seed] {
        [
            DamagedInput.Seed("cbr", fileName: "comic.cbr", RARFixture.archive(entries)),
            DamagedInput.Seed("cb7", fileName: "comic.cb7", SevenZipFixture.archive(entries)),
        ]
    }

    private static func format(of fileName: String) -> ReaderFormat {
        fileName.hasSuffix(".cb7") ? .cb7 : .cbr
    }

    @Test func seedsReadCleanly() async throws {
        for seed in Self.seeds {
            let publication = try await ArchivesModule.open(.data(seed.bytes, fileName: seed.fileName), format: Self.format(of: seed.fileName), limits: .default)
            #expect(publication.metadata.title == "Seed & Co", "\(seed.name)")
            #expect(publication.readingOrder.count == 2, "\(seed.name)")
            #expect(await DamagedInput.read(publication, limits: .default) == nil, "\(seed.name)")
        }
    }

    @Test func damagedArchives() async {
        await DamagedInput.run("archives", seeds: Self.seeds) { item in
            let format = Self.format(of: item.fileName)
            let problem = await DamagedInput.openAndRead(item) { source, limits in
                try await ArchivesModule.open(source, format: format, limits: limits)
            }
            #expect(problem == nil, "\(item.name)")
        }
    }

    // MARK: - Inputs that broke something

    /// A header can promise any size for an entry. The whole resource
    /// limit, 512 MiB by default, was set aside on its word.
    @Test func setsAsideLittleForAPromisedSize() {
        let cap = 512 << 20
        #expect(LibArchiveContainer.initialCapacity(promised: Int64(cap), cap: cap) == 1 << 20)
        #expect(LibArchiveContainer.initialCapacity(promised: .max, cap: cap) == 1 << 20)
        #expect(LibArchiveContainer.initialCapacity(promised: 4096, cap: cap) == 4096)
        #expect(LibArchiveContainer.initialCapacity(promised: 4096, cap: 100) == 100)
        #expect(LibArchiveContainer.initialCapacity(promised: nil, cap: cap) == 0)
        #expect(LibArchiveContainer.initialCapacity(promised: -1, cap: cap) == 0)
    }
}
