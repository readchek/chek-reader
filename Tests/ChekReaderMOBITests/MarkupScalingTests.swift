import ChekReaderCore
@testable import ChekReaderMOBI
import ChekReaderTestSupport
import Foundation
import Testing

/// Markup that used to be read once for every tag in it, so that a book of
/// a few hundred kilobytes took minutes or hours to open.
///
/// Each case is a short pattern repeated 16,000 times. Read once, any of
/// them takes well under a second in a debug build; before the fixes the
/// fastest took about ten seconds and the slowest several minutes.
@Suite struct MarkupScalingTests {
    static let repeats = 16_000
    static let allowed: TimeInterval = 5

    private func seconds(_ body: () throws -> Void) rethrows -> TimeInterval {
        let start = Date()
        try body()
        return Date().timeIntervalSince(start)
    }

    /// Constructs that are opened and never closed, and elements that are
    /// skipped whole but have no end tag.
    @Test(.timeLimit(.minutes(2)), arguments: ["<!--", "<?", "<![CDATA[", "<!x", "<head>", "<guide>"])
    func readsUnclosedMarkupOnce(pattern: String) throws {
        let text = Array(String(repeating: pattern, count: Self.repeats).utf8)
        let elapsed = try seconds {
            _ = try MOBI6Content(text: text, encoding: .utf8, resources: MOBIResources(), ncx: [], title: nil, language: nil)
        }
        #expect(elapsed < Self.allowed, "\(pattern) took \(elapsed) seconds")
    }

    /// A contents page whose links are never closed.
    @Test(.timeLimit(.minutes(2))) func readsAGuideContentsPageOnce() throws {
        let guide = #"<guide><reference type="toc" filepos=0000000060></guide>"# + String(repeating: " ", count: 10)
        let text = Array((guide + String(repeating: "<a filepos=0000000060>t", count: Self.repeats) + "</a>").utf8)
        var content: MOBI6Content?
        let elapsed = try seconds {
            content = try MOBI6Content(text: text, encoding: .utf8, resources: MOBIResources(), ncx: [], title: nil, language: nil)
        }
        #expect(elapsed < Self.allowed, "took \(elapsed) seconds")
        #expect(content?.tableOfContents.count == Self.repeats)
        #expect(content?.tableOfContents.first?.title == "t")
    }

    /// KF8 files with thousands of links, each into different markup.
    @Test(.timeLimit(.minutes(2)), arguments: ["xxxx", "</b>", "<!--", "<p>"])
    func findsKF8LinkTargetsOnce(filler: String) throws {
        var text = String(repeating: filler, count: Self.repeats)
        for index in 0..<Self.repeats {
            let offset = String(index * filler.utf8.count, radix: 32, uppercase: true)
            text += "<a href=\"kindle:pos:fid:0000:off:\(String(repeating: "0", count: 10 - offset.count) + offset)\">"
        }
        let bytes = Array(text.utf8)
        let entries = (0..<Self.repeats).map {
            KF8Content.NCXEntry(fragment: 0, offset: $0 * filler.utf8.count, title: "t", depth: 0)
        }
        var content: KF8Content?
        let elapsed = try seconds {
            content = try KF8Content(
                text: bytes,
                fdst: nil,
                skeletons: [KF8Tables.Skeleton(fragmentCount: 1, start: 0, length: bytes.count)],
                fragments: [KF8Tables.Fragment(insertPosition: 0, fileNumber: 0, length: 0)],
                ncx: entries,
                resources: MOBIResources(),
                limit: 1 << 30
            )
        }
        #expect(elapsed < Self.allowed, "\(filler) took \(elapsed) seconds")
        let file = String(decoding: try #require(content?.parts.first?.data), as: UTF8.self)
        #expect(!file.contains("kindle:pos"), "every link was rewritten")
        if filler == "<p>" {
            // Each link goes to its own paragraph, which gets an id.
            #expect(file.hasPrefix(#"<p id="kf8pos-0"><p id="kf8pos-3">"#))
        }
    }
}
