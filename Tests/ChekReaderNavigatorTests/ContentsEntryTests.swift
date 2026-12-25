import ChekReaderCore
import ChekReaderNavigator
import Testing

@Suite struct ContentsEntryTests {
    private func locator(_ href: String, fragments: [String] = []) -> Locator {
        Locator(href: href, mediaType: "application/xhtml+xml", locations: .init(fragments: fragments))
    }

    /// Every PDF entry shares the document's href, so the page decides.
    @Test func picksThePDFEntryForThePage() {
        let readingOrder = [Link(href: "publication.pdf")]
        let toc = [
            Link(href: "publication.pdf#page=1", title: "One"),
            Link(href: "publication.pdf#page=5", title: "Two", children: [Link(href: "publication.pdf#page=7", title: "Two A")]),
            Link(href: "publication.pdf#page=9", title: "Three"),
        ]
        func current(_ page: Int) -> [Int]? {
            ContentsEntry.current(in: toc, at: locator("publication.pdf", fragments: ["page=\(page)"]), readingOrder: readingOrder)
        }
        #expect(current(1) == [0])
        #expect(current(6) == [1])
        #expect(current(7) == [1, 0])
        #expect(current(8) == [1, 0])
        #expect(current(12) == [2])
        #expect(ContentsEntry.current(in: toc, at: locator("publication.pdf"), readingOrder: readingOrder) == [0])
    }

    /// Sections inside the current chapter can't be placed, so the chapter is current.
    @Test func picksOneEPUBEntryPerChapter() {
        let readingOrder = [Link(href: "a.xhtml"), Link(href: "b.xhtml"), Link(href: "c.xhtml")]
        let toc = [
            Link(href: "a.xhtml", title: "One", children: [Link(href: "a.xhtml#s1", title: "One A"), Link(href: "a.xhtml#s2", title: "One B")]),
            Link(href: "c.xhtml", title: "Two"),
        ]
        #expect(ContentsEntry.current(in: toc, at: locator("a.xhtml"), readingOrder: readingOrder) == [0])
        #expect(ContentsEntry.current(in: toc, at: locator("b.xhtml"), readingOrder: readingOrder) == [0])
        #expect(ContentsEntry.current(in: toc, at: locator("c.xhtml"), readingOrder: readingOrder) == [1])
        #expect(ContentsEntry.current(in: [Link(href: "b.xhtml")], at: locator("a.xhtml"), readingOrder: readingOrder) == nil)
        #expect(ContentsEntry.current(in: toc, at: locator("missing.xhtml"), readingOrder: readingOrder) == nil)
    }
}
