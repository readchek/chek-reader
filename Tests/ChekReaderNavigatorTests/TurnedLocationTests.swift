import ChekReaderCore
import ChekReaderEPUB
@testable import ChekReaderNavigator
import ChekReaderTestSupport
import Foundation
import Testing
#if os(macOS)
import AppKit
import SwiftUI
#endif

/// Which places are the reader's own, rather than a page that was only laid out.
@MainActor
@Suite struct TurnedLocationTests {
    private let chapter = "OEBPS/Text/chapter2.xhtml"

    private func place(_ progression: Double) -> Locator {
        var locator = Locator(href: chapter, mediaType: "application/xhtml+xml")
        locator.locations.progression = progression
        return locator
    }

    @Test func onlyATurnIsATurnedLocation() async throws {
        ReaderFormats.register(EPUBModule.self)
        let controller = ReaderController()
        let book = PublicationSource.data(EPUBFixture.book(EPUBFixture.epub3))
        try await controller.open(book, at: place(0.62))
        #expect(controller.turnedLocation == nil)

        // The page that holds the place starts before it.
        controller.navigator(session: controller.session, didMoveTo: place(0.5), isTurn: false)
        #expect(controller.location?.locations.progression == 0.5)
        #expect(controller.turnedLocation == nil)

        controller.navigator(session: controller.session, didMoveTo: place(0.75), isTurn: true)
        #expect(controller.turnedLocation?.locations.progression == 0.75)
        controller.navigator(session: controller.session, didMoveTo: place(0.7), isTurn: false)
        #expect(controller.location?.locations.progression == 0.7)
        #expect(controller.turnedLocation?.locations.progression == 0.75)

        // A turn that lands where a new layout already was is still a turn.
        controller.navigator(session: controller.session, didMoveTo: place(0.7), isTurn: true)
        #expect(controller.turnedLocation?.locations.progression == 0.7)

        try await controller.open(book, at: place(0.62))
        #expect(controller.turnedLocation == nil)
    }

    @Test func aTurnGetsItsPositionOnceTheyAreKnown() async throws {
        ReaderFormats.register(EPUBModule.self)
        let controller = ReaderController()
        try await controller.open(.data(EPUBFixture.book(EPUBFixture.epub3)))
        controller.navigator(session: controller.session, didMoveTo: place(0.5), isTurn: true)
        for _ in 0..<1000 where controller.positions == nil {
            await Task.yield()
        }
        #expect(controller.turnedLocation?.locations.totalProgression != nil)
        #expect(controller.turnedLocation == controller.location)
    }

    #if os(macOS)
    /// The whole reader with a real web page, since the page decides where a place lands.
    @Test func openingAndLayingOutABookAreNotTurns() async throws {
        ReaderFormats.register(EPUBModule.self)
        let text = (1...300).map { "<p>Paragraph \($0) of a chapter long enough to fill many pages at any size.</p>" }.joined()
        let files = EPUBFixture.epub3.map { name, content in
            name == chapter ? (name, content.replacingOccurrences(of: "</body>", with: text + "</body>")) : (name, content)
        }
        let controller = ReaderController()
        let saved = place(0.6283)
        try await controller.open(.data(EPUBFixture.book(files)), at: saved)

        _ = NSApplication.shared
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 420, height: 700), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: NavigatorView(controller: controller))
        window.orderFront(nil)
        defer { window.close() }

        func progression() -> Double { controller.location?.locations.progression ?? -1 }
        try await waits { progression() != 0.6283 }
        #expect(progression() < 0.6283)
        #expect(progression() > 0.4)
        #expect(controller.turnedLocation == nil)

        let opened = progression()
        await controller.setPreferences(ReaderPreferences(fontScale: 1.7))
        try await waits { progression() != opened }
        #expect(controller.turnedLocation == nil)

        #expect(await controller.goForward())
        #expect(controller.turnedLocation != nil)
        #expect(controller.turnedLocation == controller.location)
    }

    private func waits(until condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(30)
        while !condition() {
            try #require(ContinuousClock.now < deadline, "The page never settled.")
            try await Task.sleep(for: .milliseconds(50))
        }
    }
    #endif
}
