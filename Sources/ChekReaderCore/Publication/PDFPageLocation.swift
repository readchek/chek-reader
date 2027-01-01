/// Converts between locators and PDF pages.
package enum PDFPageLocation {
    /// The 0-based page a locator points at: its `page=N` fragment, or else
    /// its progression through the document. `nil` for an empty document.
    package static func pageIndex(of locator: Locator, pageCount: Int) -> Int? {
        guard pageCount > 0 else { return nil }
        if let page = page(in: locator.locations.fragments) {
            return min(page - 1, pageCount - 1)
        }
        let progression = locator.locations.progression ?? 0
        guard progression.isFinite else { return 0 }
        return min(max(Int((progression * Double(pageCount)).rounded()), 0), pageCount - 1)
    }

    /// The 1-based page the first of a locator's fragments to name one names.
    package static func page(in fragments: [String]) -> Int? {
        fragments.lazy.compactMap { page(inFragment: $0) }.first
    }

    /// The 1-based page in a fragment such as `page=12`, which may carry
    /// other parameters after an `&`.
    package static func page(inFragment fragment: some StringProtocol) -> Int? {
        for parameter in fragment.split(separator: "&") where parameter.hasPrefix("page=") {
            if let page = Int(parameter.dropFirst(5)), page > 0 {
                return page
            }
        }
        return nil
    }

    /// The first titled table of contents entry on each 0-based page, in
    /// page order, so the title for a page is the last entry at or before
    /// it. A chapter that starts on the same page as its first section names
    /// the page, as it does in search results.
    package static func titles(in links: [Link]) -> [(page: Int, title: String)] {
        var found: [(page: Int, title: String)] = []
        var pages: Set<Int> = []
        func visit(_ links: [Link]) {
            for link in links {
                if let title = link.title, let hash = link.href.firstIndex(of: "#"),
                   let page = Self.page(inFragment: link.href[link.href.index(after: hash)...]),
                   pages.insert(page).inserted {
                    found.append((page - 1, title))
                }
                visit(link.children)
            }
        }
        visit(links)
        return found.sorted { $0.page < $1.page }
    }
}
