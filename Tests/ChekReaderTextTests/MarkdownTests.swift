import ChekReaderCore
import ChekReaderTestSupport
@testable import ChekReaderText
import Foundation
#if canImport(FoundationXML)
import FoundationXML
#endif
import Testing

@Suite struct MarkdownTests {
    private func open(_ text: String) async throws -> Publication {
        try await TextModule.open(.data(Data(text.utf8), fileName: "notes.md"), format: .markdown, limits: .default)
    }

    private func html(_ markdown: String) -> String {
        MarkdownRenderer(inline: MarkdownInline()).render(MarkdownBlockParser.parse(markdown))
    }

    @Test func splitsAtHeadingsWithFrontMatter() async throws {
        let text = """
            ---
            title: "Field Notes"
            author: Ada Writer
            lang: en
            ---
            Intro text.

            # First

            See [the second](#second-part).

            ## Detail

            # Second Part

            Back to [first](#first).
            """
        let publication = try await open(text)
        #expect(publication.format == .markdown)
        #expect(publication.metadata.title == "Field Notes")
        #expect(publication.metadata.authors.map(\.name) == ["Ada Writer"])
        #expect(publication.metadata.languages == ["en"])
        #expect(publication.readingOrder.map(\.href) == ["text/chapter-0001.xhtml", "text/chapter-0002.xhtml", "text/chapter-0003.xhtml"])

        let toc = publication.tableOfContents
        #expect(toc.map(\.title) == ["First", "Second Part"])
        #expect(toc.map(\.href) == ["text/chapter-0002.xhtml#first", "text/chapter-0003.xhtml#second-part"])
        #expect(toc.first?.children.map(\.href) == ["text/chapter-0002.xhtml#detail"])

        let first = String(decoding: try await publication.data(at: "text/chapter-0002.xhtml"), as: UTF8.self)
        #expect(first.contains("<a href=\"chapter-0003.xhtml#second-part\">the second</a>"))
        #expect(first.contains("<h1 id=\"first\">First</h1>"))

        for link in publication.readingOrder {
            #expect(XMLParser(data: try await publication.data(at: link.href)).parse(), "\(link.href)")
        }
    }

    @Test func titleFallsBackToTheFirstHeading() async throws {
        #expect(try await open("# The **Title**\n\nText").metadata.title == "The Title")
    }

    @Test func rendersInlineSyntax() {
        #expect(html("Some *em*, **strong**, `a < b`, ~~gone~~ and snake_case_name.")
            == "<p>Some <em>em</em>, <strong>strong</strong>, <code>a &lt; b</code>, <del>gone</del> and snake_case_name.</p>")
        #expect(html("A [link](https://example.com \"Title\") and <https://chek.app>.")
            == "<p>A <a href=\"https://example.com\" title=\"Title\">link</a> and <a href=\"https://chek.app\">https://chek.app</a>.</p>")
        #expect(html("![A lighthouse](light.png)") == "<p><span class=\"image\">A lighthouse</span></p>")
        #expect(html("Fish &amp; chips&nbsp;&copy; &#169; &bogus; \\*not em\\*")
            == "<p>Fish &amp; chips\u{A0}© © &amp;bogus; *not em*</p>")
        // The Web port must match, so names an object inherits are not entities.
        #expect(html("a &constructor; b &toString;")
            == "<p>a &amp;constructor; b &amp;toString;</p>")
        #expect(html("line one  \nline two") == "<p>line one<br/>\nline two</p>")
        #expect(html("**unclosed") == "<p>**unclosed</p>")
    }

    @Test func rendersBlocks() {
        #expect(html("Title\n=====\n\nSub\n---") == "<h1>Title</h1>\n<h2>Sub</h2>")
        #expect(html("```swift\nlet a = 1 < 2\n```") == "<pre><code class=\"language-swift\">let a = 1 &lt; 2</code></pre>")
        #expect(html("    indented\n    code") == "<pre><code>indented\ncode</code></pre>")
        #expect(html("> quoted\nlazy") == "<blockquote>\n<p>quoted\nlazy</p>\n</blockquote>")
        #expect(html("- one\n- two\n  - nested") == "<ul>\n<li>one</li>\n<li>two\n<ul>\n<li>nested</li>\n</ul></li>\n</ul>")
        #expect(html("3. three\n4. four") == "<ol start=\"3\">\n<li>three</li>\n<li>four</li>\n</ol>")
        #expect(html("- a\n\n- b") == "<ul>\n<li><p>a</p></li>\n<li><p>b</p></li>\n</ul>")
        #expect(html("***") == "<hr/>")
        #expect(html("| a | b |\n|:--|--:|\n| 1 | 2 |")
            == "<table>\n<thead><tr><th style=\"text-align: left\">a</th><th style=\"text-align: right\">b</th></tr></thead>\n<tbody>\n<tr><td style=\"text-align: left\">1</td><td style=\"text-align: right\">2</td></tr>\n</tbody>\n</table>")
    }

    @Test func rawHTMLKeepsOnlyItsText() {
        #expect(html("<div align=\"center\">\n<script>alert(1)</script> Hello <!-- note -->\n</div>") == "<p>alert(1) Hello</p>")
    }

    @Test func deepNestingStaysBounded() {
        let deep = String(repeating: "> ", count: 200) + "deep"
        let rendered = html(deep)
        #expect(rendered.components(separatedBy: "<blockquote>").count - 1 == MarkdownBlockParser.maxDepth)
    }

    /// Each link's text is rendered inside the link around it. Five
    /// thousand of them, one inside the other, used to run out of stack.
    @Test func deeplyNestedLinksStayBounded() {
        func nested(_ count: Int) -> String {
            String(repeating: "[", count: count) + "a" + String(repeating: "](b)", count: count)
        }
        let rendered = html(nested(18))
        let expected = "<p>" + String(repeating: "<a href=\"b\">", count: 16) + "[[a](b)](b)"
            + String(repeating: "</a>", count: 16) + "</p>"
        #expect(rendered == expected)
        #expect(html(nested(5000)).components(separatedBy: "<a ").count - 1 == 16)
    }

    /// Openers that nothing closes used to be searched for to the end of
    /// the text once each, so four times the text took sixteen times as
    /// long: the slowest of these took 158 seconds at 16,000 repeats in a
    /// debug build. The time at 500 repeats is compared with the time
    /// at 2,000, not held to a number of seconds, so a busy machine
    /// doesn't fail the test. The lengths are the web package's too.
    @Test(.serialized, .timeLimit(.minutes(5)), arguments: [
        ("[", 2_007), ("![", 4_007), ("[a](", 8_007), ("[^", 4_007), ("<", 8_007), ("***a ", 10_007),
        ("*a **b ", 14_007), ("`a ``b ", 27_338), ("_a ~~b ", 14_007),
    ])
    func readsUnclosedInlineSyntaxOnce(pattern: String, length: Int) {
        let growth = Scaling.growth(from: 500) { count in
            let rendered = html(String(repeating: pattern, count: count))
            if count == 2_000 {
                #expect(rendered.utf8.count == length, "\(pattern)")
            }
        }
        #expect(growth.isLinear, "\(pattern): \(growth)")
    }

    /// What the searches may read is counted in Unicode scalars, as the
    /// web package counts it, so the two stop reading inline syntax at the
    /// same place whatever the text is made of. Counted in characters
    /// here, a family emoji was one step and seven on the web. The web
    /// package's tests expect these same strings.
    @Test func runsOutOfSearchesWhereTheWebPackageDoes() {
        let family = "\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466} "
        let marks = "a\u{301}\u{327} "
        let tail = " end *em* `c` [l](u) <http://x.y>"
        let link = "<a href=\"http://x.y\">http://x.y</a>"
        let read = " end <em>em</em> <code>c</code> <a href=\"u\">l</a> \(link)"
        let unread = " end *em* `c` [l](u) \(link)"
        func brackets(_ count: Int) -> String { String(repeating: "[", count: count) }
        func times(_ text: String, _ count: Int) -> String { String(repeating: text, count: count) }
        #expect(html(brackets(200) + times(family, 100) + tail) == "<p>" + brackets(200) + times(family, 100) + read + "</p>")
        #expect(html(brackets(300) + times(family, 100) + tail) == "<p>" + brackets(300) + times(family, 100) + unread + "</p>")
        #expect(html(brackets(200) + times(marks, 250) + tail) == "<p>" + brackets(200) + times(marks, 250) + read + "</p>")
        #expect(html(brackets(300) + times(marks, 250) + tail) == "<p>" + brackets(300) + times(marks, 250) + unread + "</p>")
    }

    /// The web package took 29 seconds over this paragraph's line breaks.
    /// The two must agree on what a hard break is, whatever the spaces
    /// before it came from.
    @Test func readsALongParagraphsLineBreaks() {
        let rendered = html(String(repeating: "a  \n", count: 100_000))
        #expect(rendered.utf8.count == 700_003)
        #expect(rendered.hasPrefix("<p>a<br/>\na<br/>\n"))
        #expect(html("a &#32;&#32;\nb \nc`x`  \nd") == "<p>a<br/>\nb \nc<code>x</code><br/>\nd</p>")
    }

    /// Every chapter used to look through every heading for its title, so
    /// four times the headings took sixteen times as long: 75 seconds for
    /// 30,000 of them.
    @Test(.timeLimit(.minutes(5))) func readsManyHeadingsOnce() async throws {
        var opened: [Int: Publication] = [:]
        let growth = try Scaling.growth(from: 1_000) { count in
            // `open` is async only in name for data in memory, and the
            // measurement needs a synchronous body.
            opened[count] = try MarkdownParser(text: String(repeating: "## a\n\n", count: count) + "# b\n", fileName: "notes.md").parse()
        }
        #expect(growth.isLinear, "\(growth)")
        #expect(opened[4_000]?.readingOrder.count == 4_001)
        #expect(opened[4_000]?.metadata.title == "b")
    }

    @Test func slugsAreUnique() {
        var slugs = Slugs()
        #expect(slugs.make(from: "Hello, World!") == "hello-world")
        #expect(slugs.make(from: "Hello World") == "hello-world-1")
        #expect(slugs.make(from: "2024") == "section-2024")
        // A numbered id is taken by whichever heading gets it first.
        #expect(["A", "A", "A 1", "A"].map { slugs.make(from: $0) } == ["a", "a-1", "a-1-1", "a-2"])
        #expect(["B 1", "B", "B"].map { slugs.make(from: $0) } == ["b-1", "b", "b-2"])
        #expect(["हिन्दी", "ΟΔΟΣ", "Cafe\u{301}"].map { slugs.make(from: $0) } == ["हिन्दी", "οδοσ", "café"])
    }

    @Test(arguments: [
        ("Chapter [1] begins", "Chapter [1] begins"),
        ("See [the *map*](a.md) now", "See the map now"),
        ("![Logo](a(b).png) Name", "Logo Name"),
        ("“_Moby Dick_” reread", "“Moby Dick” reread"),
        ("_Emma_’s World", "Emma’s World"),
        ("a[i][j] indexing", "a[i][j] indexing"),
        ("The snake_case _name_", "The snake_case name"),
        ("Open [bracket", "Open [bracket"),
        ("é_é (aside) ok", "é_é (aside) ok"),
        ("[a [b](c) d](e) f", "a b d f"),
    ])
    func headingTextKeepsWhatIsNotMarkdown(_ heading: String, _ expected: String) {
        #expect(MarkdownParser.plain(heading) == expected)
    }

    @Test func headingTextIsReadInOnePass() {
        for unit in ["[", "[a](", "[[a](b)", "_"] {
            let growth = Scaling.growth(from: 2_000) { count in
                _ = MarkdownParser.plain(String(repeating: unit, count: count))
            }
            #expect(growth.isLinear, "\(unit) \(growth)")
        }
    }
}
