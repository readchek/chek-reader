import ChekReaderCore
import ChekReaderTestSupport
import ChekReaderText
import Foundation
import Testing

/// Damaged plain text and Markdown. Any bytes are text of some kind, so
/// these always open, and what they open as must be XHTML a web view
/// accepts. See ``DamagedInput`` for how the cases are made and how to
/// replay one.
@Suite struct DamagedInputTests {
    static let plain = """
        Title: The Lighthouse
        Author: Ada Writer

        CHAPTER I

        The keeper climbed
        the stairs. It was late & <dark>.

        \tIndented "quote" \u{2014} caf\u{E9} \u{1F600}

        CHAPTER II

        Morning came.\u{C}
        * * *
        The end.
        """

    static let markdown = """
        ---
        title: "Field Notes"
        author: Ada Writer
        lang: en
        ---
        Intro *text* with **bold**, `code`, ~~gone~~ and a [link](https://example.com "t") <b>raw</b>.

        # First

        See [the second](#second-part), ![an image](a.png) and a note[^1]. Auto <https://example.com>.

        > Quote
        > > nested
        continued lazily

        - one
          - nested `x`
        - [ ] task
        1. first
        2) second

        ```swift
        let x = "<&>"
        ```

            indented code

        | a | b |
        |---|:-:|
        | 1 | 2 \\| 3 |

        Setext
        ------

        ***

        ## Second part

        Line one\\
        line two &amp; &#x41; &bogus;
        [ref]: https://example.com
        [^1]: The note.
        """

    static var seeds: [DamagedInput.Seed] {
        var utf16 = Data([0xFF, 0xFE])
        for unit in plain.utf16 {
            utf16.append(contentsOf: [UInt8(unit & 0xFF), UInt8(unit >> 8)])
        }
        return [
            DamagedInput.Seed("txt", fileName: "book.txt", Data(plain.utf8)),
            DamagedInput.Seed("txt-utf16", fileName: "book.txt", utf16),
            DamagedInput.Seed("markdown", fileName: "notes.md", Data(markdown.utf8)),
        ]
    }

    private static func format(of fileName: String) -> ReaderFormat {
        fileName.hasSuffix(".md") ? .markdown : .plainText
    }

    @Test func seedsReadCleanly() async throws {
        for seed in Self.seeds {
            let item = DamagedInput.Case(name: seed.name, fileName: seed.fileName, bytes: seed.bytes, iteration: 0)
            let format = Self.format(of: seed.fileName)
            let problem = await DamagedInput.openAndRead(item, wellFormed: true) { source, limits in
                try await TextModule.open(source, format: format, limits: limits)
            }
            #expect(problem == nil, "\(seed.name)")
        }
    }

    @Test func damagedText() async {
        await DamagedInput.run("text", seeds: Self.seeds) { item in
            let format = Self.format(of: item.fileName)
            let limits = DamagedInput.limits(for: item)
            do throws(ReaderError) {
                _ = try await TextModule.open(.data(item.bytes, fileName: item.fileName), format: format, limits: limits)
            } catch .limitExceeded {
                // Doubling the file can take it past the tight limits.
            } catch {
                Issue.record("\(item.name): text that didn't open: \(error)")
            }
            let problem = await DamagedInput.openAndRead(item, wellFormed: true) { source, limits in
                try await TextModule.open(source, format: format, limits: limits)
            }
            #expect(problem == nil, "\(item.name)")
        }
    }
}
