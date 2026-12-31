import ChekReaderCore
@testable import ChekReaderMOBI
import ChekReaderTestSupport
import Foundation
import Testing

/// Markup that used to be read once for every tag in it, so that a book of
/// a few hundred kilobytes took minutes or hours to open.
///
/// Each case is a short pattern, repeated 4,000 times and 16,000 times.
/// Read once, the longer takes about four times as long as the shorter.
/// Before the fixes it took sixteen times as long or more: the fastest of
/// these took about ten seconds at 16,000 and the slowest several minutes.
/// The two times are compared instead of held to a number of seconds, so
/// a busy machine doesn't fail the tests.
@Suite(.serialized) struct MarkupScalingTests {
    static let repeats = 4_000

    /// Constructs that are opened and never closed, and elements that are
    /// skipped whole but have no end tag.
    @Test(.timeLimit(.minutes(5)), arguments: ["<!--", "<?", "<![CDATA[", "<!x", "<head>", "<guide>"])
    func readsUnclosedMarkupOnce(pattern: String) throws {
        let growth = try Scaling.growth(from: Self.repeats) { count in
            let text = Array(String(repeating: pattern, count: count).utf8)
            _ = try MOBI6Content(text: text, encoding: .utf8, resources: MOBIResources(), ncx: [], title: nil, language: nil)
        }
        #expect(growth.isLinear, "\(pattern): \(growth)")
    }

    /// A contents page whose links are never closed. Each link's text
    /// stops at the next link, so the one end tag after them all doesn't
    /// make every title as long as the page.
    @Test(.timeLimit(.minutes(5))) func readsAGuideContentsPageOnce() throws {
        let guide = #"<guide><reference type="toc" filepos=0000000060></guide>"# + String(repeating: " ", count: 10)
        let growth = try Scaling.growth(from: Self.repeats) { count in
            let text = Array((guide + String(repeating: "<a filepos=0000000060>t", count: count) + "</a>").utf8)
            let content = try MOBI6Content(text: text, encoding: .utf8, resources: MOBIResources(), ncx: [], title: nil, language: nil)
            #expect(content.tableOfContents.count == count)
            #expect(content.tableOfContents.first?.title == "t")
        }
        #expect(growth.isLinear, "\(growth)")
    }

    /// KF8 files with thousands of links, each into different markup.
    @Test(.timeLimit(.minutes(5)), arguments: ["xxxx", "</b>", "<!--", "<p>"])
    func findsKF8LinkTargetsOnce(filler: String) throws {
        let growth = try Scaling.growth(from: Self.repeats) { count in
            var text = String(repeating: filler, count: count)
            for index in 0..<count {
                let offset = String(index * filler.utf8.count, radix: 32, uppercase: true)
                text += "<a href=\"kindle:pos:fid:0000:off:\(String(repeating: "0", count: 10 - offset.count) + offset)\">"
            }
            let bytes = Array(text.utf8)
            let entries = (0..<count).map {
                KF8Content.NCXEntry(fragment: 0, offset: $0 * filler.utf8.count, title: "t", depth: 0)
            }
            let content = try KF8Content(
                text: bytes,
                fdst: nil,
                skeletons: [KF8Tables.Skeleton(fragmentCount: 1, start: 0, length: bytes.count)],
                fragments: [KF8Tables.Fragment(insertPosition: 0, fileNumber: 0, length: 0)],
                ncx: entries,
                resources: MOBIResources(),
                limit: 1 << 30
            )
            let file = String(decoding: try #require(content.parts.first?.data), as: UTF8.self)
            #expect(!file.contains("kindle:pos"), "every link was rewritten")
            if filler == "<p>" {
                // Each link goes to its own paragraph, which gets an id.
                #expect(file.hasPrefix(#"<p id="kf8pos-0"><p id="kf8pos-3">"#))
            }
        }
        #expect(growth.isLinear, "\(filler): \(growth)")
    }
}
