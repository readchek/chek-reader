#if canImport(ImageIO) && canImport(SwiftUI)
import ChekReaderComics
import ChekReaderCore
@testable import ChekReaderNavigator
import ChekReaderTestSupport
import Foundation
import Testing

/// Turning by a key, a tap or a button while two pages show side by side.
@MainActor
@Suite final class SpreadTurnTests {
    /// Kept here, since a navigator doesn't keep its pager.
    private var pager: Pager?

    /// Stands in for the pager, which needs a screen.
    private final class Pager: ImagePaging {
        let layout: SpreadLayout
        /// The first page of the screen showing.
        private(set) var showing = 0

        init(layout: SpreadLayout) {
            self.layout = layout
        }

        func display(page: Int, animated: Bool) {
            showing = layout.start(of: page)
        }

        func turnOutside(forward: Bool) -> Bool {
            false
        }
    }

    private func reader(pageCount: Int, at page: Int = 0) async throws -> (ImageNavigator, Pager) {
        var zip = ZIPFixture()
        for number in 1...pageCount {
            zip.add(ZIPFixture.Entry(name: "p\(number).png", content: Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])))
        }
        let publication = try await ComicsModule.open(.data(zip.data(), fileName: "comic.cbz"), format: .cbz, limits: .default)
        let navigator = ImageNavigator(controller: ReaderController(), publication: publication)
        let pager = Pager(layout: SpreadLayout(pageCount: pageCount, isSpread: true))
        navigator.pager = pager
        self.pager = pager
        let locator = try #require(publication.locator(for: publication.readingOrder[page]))
        #expect(await navigator.go(to: locator))
        return (navigator, pager)
    }

    @Test func everyTurnShowsOtherPages() async throws {
        let (navigator, pager) = try await reader(pageCount: 7)
        var shown = [pager.showing]
        while await navigator.goForward() {
            shown.append(pager.showing)
        }
        #expect(shown == [0, 1, 3, 5])
        while await navigator.goBackward() {
            shown.append(pager.showing)
        }
        #expect(shown == [0, 1, 3, 5, 3, 1, 0])
    }

    @Test func theLastSpreadIsTheLastPage() async throws {
        let (navigator, _) = try await reader(pageCount: 7, at: 4)
        #expect(!navigator.isAtLastPage)
        #expect(await navigator.goForward())
        #expect(navigator.index == 6)
        #expect(navigator.isAtLastPage)
        #expect(await !navigator.goForward())
    }

    @Test func openingAtTheLastSpreadsFirstPageIsAtTheEnd() async throws {
        let (navigator, _) = try await reader(pageCount: 7, at: 5)
        #expect(navigator.index == 5)
        #expect(navigator.isAtLastPage)
        #expect(await !navigator.goForward())
    }
}
#endif
