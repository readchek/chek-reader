import ChekReaderCore
import Testing

private enum StubModule: ReaderFormatModule {
    // A format of its own, since the registry is shared with other tests.
    static let format = ReaderFormat(id: "stub", name: "Stub", mediaTypes: [], fileExtensions: [], product: "Stub")
    static let formats: [ReaderFormat] = [format]
}

@Suite struct ReaderFormatsTests {
    @Test func unregisteredFormatNamesItsProduct() {
        #expect(throws: ReaderError.formatNotIncluded(.cb7)) {
            try ReaderFormats.module(for: .cb7)
        }
        #expect(ReaderError.formatNotIncluded(.cb7).recoverySuggestion?.contains("ChekReaderArchives") == true)
    }

    @Test func registeredFormatResolves() throws {
        ReaderFormats.register(StubModule.self)
        #expect(ReaderFormats.isRegistered(StubModule.format))
        #expect(try ObjectIdentifier(ReaderFormats.module(for: StubModule.format)) == ObjectIdentifier(StubModule.self))
    }

    @Test func everyFormatHasAnExtensionAndMediaType() {
        for format in ReaderFormat.all {
            #expect(!format.fileExtensions.isEmpty, "\(format)")
            #expect(!format.mediaTypes.isEmpty, "\(format)")
        }
        #expect(Set(ReaderFormat.all.map(\.id)).count == ReaderFormat.all.count)
    }
}
