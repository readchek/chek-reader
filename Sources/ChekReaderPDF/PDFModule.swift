public import ChekReaderCore
#if canImport(PDFKit)
import Foundation
import PDFKit
#endif

/// PDF through PDFKit.
///
/// Register it once at launch: `ReaderFormats.register(PDFModule.self)`.
///
/// A PDF opens as one resource, ``href``, with a position per page.
/// Locators point at a page with a `page=N` fragment, 1-based, as Readium's
/// do. Files are memory-mapped, so a large PDF isn't read into memory to
/// open it. Local files, in-memory data, HTTP URLs and resource providers
/// open; a provider returns the whole file for
/// ``PublicationSource/wholePublicationHref``.
///
/// PDFKit is only on Apple platforms. Elsewhere, opening a PDF fails with
/// ``ReaderError/notYetImplemented(_:)``.
public enum PDFModule: ReaderFormatModule {
    public static let formats: [ReaderFormat] = [.pdf]

    /// The href of a PDF publication's one resource.
    public static let href = "publication.pdf"

    public static func open(_ source: PublicationSource, format: ReaderFormat, limits: ReaderLimits) async throws(ReaderError) -> Publication {
        #if canImport(PDFKit)
        let data = try await source.wholeFile(limits: limits)
        try ReaderError.checkCancellation()
        return try PDFParser.parse(data)
        #else
        throw .notYetImplemented(format)
        #endif
    }

    /// Finds `query` in the text PDFKit reads from each page. Each result
    /// names its page with a `page=N` fragment and carries the matched text
    /// with some text around it from that page.
    public static func search(_ publication: Publication, for query: String, options: SearchOptions) async throws(ReaderError) -> [Locator]? {
        #if canImport(PDFKit)
        guard publication.format == .pdf else { return nil }
        let data = try await publication.data(at: href)
        try ReaderError.checkCancellation()
        guard let document = PDFDocument(data: data), !document.isLocked else { return [] }
        let titles = PDFPageLocation.titles(in: publication.tableOfContents)
        var found: [Locator] = []
        // Each page's text is searched the way reflowable text is, so
        // matches and their context come out the same across formats.
        for index in 0..<document.pageCount where found.count < options.limit {
            try ReaderError.checkCancellation()
            guard let text = document.page(at: index)?.string, !text.isEmpty else { continue }
            let page = Locator(
                href: href,
                mediaType: "application/pdf",
                title: titles.last { $0.page <= index }?.title,
                locations: Locator.Locations(
                    fragments: ["page=\(index + 1)"],
                    progression: Double(index) / Double(document.pageCount)
                ),
                text: nil
            )
            let first = found.count
            Publication.find(query, in: text, options: options, resource: page, into: &found)
            // A match's place within a resource is its page here, not an
            // offset into the whole file.
            for match in first..<found.count {
                found[match].locations = page.locations
            }
        }
        return found
        #else
        return nil
        #endif
    }
}
