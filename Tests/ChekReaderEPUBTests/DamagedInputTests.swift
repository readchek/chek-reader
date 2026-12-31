import ChekReaderCore
import ChekReaderEPUB
import ChekReaderTestSupport
import Foundation
import Testing

/// Damaged EPUBs. See ``DamagedInput`` for how the cases are made and how
/// to replay one.
@Suite struct DamagedInputTests {
    /// An EPUB with obfuscated fonts listed in `encryption.xml`.
    static var obfuscated: Data {
        let encryption = """
            <?xml version="1.0"?>
            <encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
              <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
                <enc:CipherData><enc:CipherReference URI="OEBPS/fonts/a.otf"/></enc:CipherData></enc:EncryptedData>
              <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://ns.adobe.com/pdf/enc#RC"/>
                <enc:CipherData><enc:CipherReference URI="OEBPS/fonts/b.otf"/></enc:CipherData></enc:EncryptedData>
            </encryption>
            """
        let manifest = """
            <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
            <item id="a" href="fonts/a.otf" media-type="font/otf"/><item id="b" href="fonts/b.otf" media-type="font/otf"/>
            """
        let package = EPUBFixture.minimalOPF(manifest: manifest, spine: #"<itemref idref="c1"/>"#)
            .replacingOccurrences(of: "<dc:title>", with: "<dc:identifier>urn:uuid:12345678-1234-1234-1234-123456789abc</dc:identifier><dc:title>")
        return EPUBFixture.book(
            [
                ("META-INF/container.xml", EPUBFixture.container()),
                ("META-INF/encryption.xml", encryption),
                ("OEBPS/content.opf", package),
                ("OEBPS/c1.xhtml", EPUBFixture.chapter("One")),
            ],
            binary: [
                ("OEBPS/fonts/a.otf", Data((0..<1100).map { UInt8(truncatingIfNeeded: $0) })),
                ("OEBPS/fonts/b.otf", Data((0..<1100).map { UInt8(truncatingIfNeeded: $0 &* 7) })),
            ]
        )
    }

    static var seeds: [DamagedInput.Seed] {
        [
            DamagedInput.Seed("epub3", fileName: "book.epub", EPUBFixture.book(EPUBFixture.epub3)),
            DamagedInput.Seed("epub2", fileName: "book.epub", EPUBFixture.book(EPUBFixture.epub2)),
            DamagedInput.Seed("obfuscated", fileName: "book.epub", obfuscated),
        ]
    }

    @Test func seedsReadCleanly() async throws {
        for seed in Self.seeds {
            let publication = try await EPUBModule.open(.data(seed.bytes, fileName: seed.fileName), format: .epub, limits: .default)
            #expect(publication.metadata.title != nil, "\(seed.name)")
            for link in publication.allLinks {
                _ = try await publication.data(at: link.href)
            }
            #expect(await DamagedInput.read(publication, limits: .default) == nil, "\(seed.name)")
        }
    }

    @Test func damagedEPUBs() async {
        await DamagedInput.run("epub", seeds: Self.seeds) { item in
            let problem = await DamagedInput.openAndRead(item) { source, limits in
                try await EPUBModule.open(source, format: .epub, limits: limits)
            }
            #expect(problem == nil, "\(item.name)")
        }
    }

    /// The same damaged book served over range requests, as a library
    /// server serves it.
    @Test func damagedRemoteEPUBs() async {
        await DamagedInput.run("remote-epub", seeds: Self.seeds) { item in
            let limits = DamagedInput.limits(for: item)
            let server = RangeServer(item.bytes)
            guard let publication = try? await EPUBModule.open(.remote(server.url, server.options()), format: .epub, limits: limits) else { return }
            let problem = await DamagedInput.read(publication, limits: limits)
            #expect(problem == nil, "\(item.name)")
        }
    }
}
