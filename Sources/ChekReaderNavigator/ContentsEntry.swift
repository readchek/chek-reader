import ChekReaderCore

/// Finds the table of contents entry a reader is in.
package enum ContentsEntry {
    /// The index path, through `links` and their children, of the entry
    /// that contains `locator`: the one starting furthest along at or
    /// before it, so only one entry is current.
    ///
    /// Entries are ordered by resource in `readingOrder`, then by a
    /// `page=N` fragment, as PDF entries have. Other fragments, such as an
    /// EPUB section's id, can't be placed within their resource, so they
    /// count as its start. Among entries at the same place the first in
    /// outline order wins, which is a chapter rather than its sections.
    /// `nil` when no entry starts at or before `locator`.
    package static func current(in links: [Link], at locator: Locator, readingOrder: [Link]) -> [Int]? {
        let path = Link(href: locator.href).path
        guard let resource = readingOrder.firstIndex(where: { $0.path == path }) else { return nil }
        // A locator with no page is at its resource's start.
        let page = locator.locations.fragments.lazy.compactMap { PDFPageLocation.page(inFragment: $0) }.first ?? 1
        let here = (resource, page)

        var best: (indexPath: [Int], start: (Int, Int))?
        func visit(_ links: [Link], at parent: [Int]) {
            for (offset, link) in links.enumerated() {
                let indexPath = parent + [offset]
                if let entry = Self.start(of: link, in: readingOrder), entry <= here,
                   best.map({ $0.start < entry }) ?? true {
                    best = (indexPath, entry)
                }
                visit(link.children, at: indexPath)
            }
        }
        visit(links, at: [])
        return best?.indexPath
    }

    /// Where an entry starts: its resource's index and its page, or 0 for
    /// the resource's start when it has none.
    private static func start(of link: Link, in readingOrder: [Link]) -> (Int, Int)? {
        let path = link.path
        guard let resource = readingOrder.firstIndex(where: { $0.path == path }) else { return nil }
        guard let hash = link.href.firstIndex(of: "#") else { return (resource, 0) }
        return (resource, PDFPageLocation.page(inFragment: link.href[link.href.index(after: hash)...]) ?? 0)
    }
}
