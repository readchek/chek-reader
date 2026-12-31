import ChekReaderCore
import Foundation

/// Converts a Markdown file into a publication: a chapter per top-level
/// heading, a table of contents from the headings, and metadata from YAML
/// front matter.
struct MarkdownParser {
    let text: String
    let fileName: String?

    func parse() throws(ReaderError) -> Publication {
        var body = text
        var metadata = Publication.Metadata()
        if let frontMatter = Self.frontMatter(in: text) {
            body = frontMatter.body
            metadata.title = frontMatter.fields["title"]
            if let author = frontMatter.fields["author"] {
                metadata.authors = [Publication.Contributor(name: author)]
            }
            metadata.languages = (frontMatter.fields["lang"] ?? frontMatter.fields["language"]).map { [$0] } ?? []
            metadata.summary = frontMatter.fields["description"]
            metadata.published = frontMatter.fields["date"]
        }
        try ReaderError.checkCancellation()

        var blocks = MarkdownBlockParser.parse(body)
        try ReaderError.checkCancellation()

        // Chapters start at the shallowest heading level that's used more
        // than once, so a document with one title and several sections is
        // split at the sections.
        let levels = blocks.compactMap { block -> Int? in
            if case .heading(let level, _, _) = block { level } else { nil }
        }
        let splitLevel = (1...3).first { level in levels.filter { $0 == level }.count > 1 }
            ?? levels.min()
            ?? 0

        // Give headings ids and decide which chapter each block goes in.
        var slugs = Slugs()
        var chapters: [[MarkdownBlock]] = [[]]
        var headings: [(level: Int, text: String, chapter: Int, id: String)] = []
        for index in blocks.indices {
            if case .heading(let level, let text, _) = blocks[index] {
                let id = slugs.make(from: text)
                blocks[index] = .heading(level: level, text: text, id: id)
                if level <= splitLevel, !chapters[chapters.count - 1].isEmpty {
                    chapters.append([])
                }
                headings.append((level, text, chapters.count - 1, id))
            }
            chapters[chapters.count - 1].append(blocks[index])
        }

        if metadata.title == nil {
            let lowest = levels.min()
            metadata.title = headings.first { $0.level == lowest }.map { Self.plain($0.text) }
                ?? TextDecoding.title(fromFileName: fileName)
        }

        let hrefs = chapters.indices.map { String(format: "text/chapter-%04d.xhtml", $0 + 1) }
        let chapterOfID = Dictionary(headings.map { ($0.id, $0.chapter) }, uniquingKeysWith: { first, _ in first })
        // Looked up once here, since looking through every heading for each chapter takes
        // minutes when a file is thousands of headings.
        let firstHeading = Dictionary(headings.map { ($0.chapter, $0.text) }, uniquingKeysWith: { first, _ in first })
        var resources: [String: Data] = [TextStyles.path: Data(TextStyles.css.utf8)]
        var readingOrder: [Link] = []
        for (index, chapter) in chapters.enumerated() {
            let inline = MarkdownInline { destination in
                guard destination.hasPrefix("#") else { return destination }
                let id = String(destination.dropFirst())
                guard let target = chapterOfID[id] else { return nil }
                return target == index ? destination : "\(hrefs[target].dropFirst(5))#\(id)"
            }
            let title = firstHeading[index].map { Self.plain($0) } ?? metadata.title
            let html = MarkdownRenderer(inline: inline).render(chapter)
            resources[hrefs[index]] = XHTML.document(
                title: title,
                language: metadata.languages.first,
                body: html,
                stylesheets: ["../" + TextStyles.path]
            )
            readingOrder.append(Link(href: hrefs[index], mediaType: XHTML.mediaType))
        }

        let tableOfContents = Self.nest(headings.filter { $0.level <= max(splitLevel, 1) + 1 }.map {
            (level: $0.level, link: Link(href: "\(hrefs[$0.chapter])#\($0.id)", title: Self.plain($0.text)))
        })

        return Publication(
            format: .markdown,
            metadata: metadata,
            readingOrder: readingOrder,
            tableOfContents: tableOfContents,
            resources: [Link(href: TextStyles.path, mediaType: "text/css")],
            container: MemoryContainer(resources)
        )
    }

    /// Nests entries under the nearest shallower entry before them.
    static func nest(_ entries: [(level: Int, link: Link)]) -> [Link] {
        var index = 0
        func children(deeperThan level: Int) -> [Link] {
            var links: [Link] = []
            while index < entries.count, entries[index].level > level {
                var link = entries[index].link
                let own = entries[index].level
                index += 1
                link.children = children(deeperThan: own)
                links.append(link)
            }
            return links
        }
        return children(deeperThan: 0)
    }

    /// A heading's text without its Markdown, for titles. Links keep their
    /// text; brackets that aren't links, and underscores inside words, stay.
    static func plain(_ text: String) -> String {
        // By scalar, as the web reader does, so both give the same ids.
        let scalars = Array(text.unicodeScalars)
        let closing = closingBrackets(in: scalars)
        /// Where to go on from at a link's `]`, past its address.
        var skips: [Int: Int] = [:]
        func isLink(at index: Int) -> Bool {
            guard scalars[index] == "[", let end = closing[index],
                  end + 1 < scalars.count, scalars[end + 1] == "(",
                  let last = closing[end + 1]
            else { return false }
            skips[end] = last + 1
            return true
        }
        func isWord(_ index: Int) -> Bool {
            guard scalars.indices.contains(index) else { return false }
            return scalars[index].isWord
        }
        var result = String.UnicodeScalarView()
        var index = 0
        while index < scalars.count {
            let scalar = scalars[index]
            if let next = skips[index] {
                index = next
                continue
            }
            switch scalar {
            case "*", "`", "~": break
            case "_" where !(isWord(index - 1) && isWord(index + 1)): break
            case "[" where isLink(at: index): break
            case "!" where index + 1 < scalars.count && isLink(at: index + 1): break
            default: result.append(scalar)
            }
            index += 1
        }
        return String(result).trimmingCharacters(in: .whitespaces)
    }

    /// Where each `[` and `(` is closed, found in one pass.
    private static func closingBrackets(in scalars: [Unicode.Scalar]) -> [Int: Int] {
        var closing: [Int: Int] = [:]
        var square: [Int] = []
        var round: [Int] = []
        for (index, scalar) in scalars.enumerated() {
            switch scalar {
            case "[": square.append(index)
            case "(": round.append(index)
            case "]": if let start = square.popLast() { closing[start] = index }
            case ")": if let start = round.popLast() { closing[start] = index }
            default: break
            }
        }
        return closing
    }

    // MARK: - Front matter

    /// YAML front matter between `---` lines at the very start. Only simple
    /// `key: value` lines are read.
    static func frontMatter(in text: String) -> (fields: [String: String], body: String)? {
        guard text.hasPrefix("---\n") else { return nil }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        guard let end = lines.dropFirst().firstIndex(where: { $0 == "---" || $0 == "..." }) else { return nil }
        var fields: [String: String] = [:]
        for line in lines[1..<end] {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            var value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if value.count >= 2, let first = value.first, first == "\"" || first == "'", value.last == first {
                value = String(value.dropFirst().dropLast())
            }
            if !key.isEmpty, !value.isEmpty {
                fields[key] = value
            }
        }
        return (fields, lines[(end + 1)...].joined(separator: "\n"))
    }
}

/// Makes unique, URL-friendly ids from heading text, as GitHub does.
struct Slugs {
    private var used: [String: Int] = [:]

    mutating func make(from text: String) -> String {
        // By scalar and in one normal form, as the web reader does, so both
        // give the same id. Vowel signs and accents stay with their letters.
        var kept = String.UnicodeScalarView()
        for scalar in MarkdownParser.plain(text).lowercased().precomposedStringWithCanonicalMapping.unicodeScalars {
            if scalar.isWord || scalar == "-" || scalar == "_" {
                kept.append(scalar)
            } else if scalar == " " {
                kept.append("-")
            }
        }
        var slug = String(kept)
        if slug.isEmpty || kept.first?.isNumber == true {
            slug = "section-" + slug
        }
        guard var count = used[slug] else {
            used[slug] = 1
            return slug
        }
        // A heading of its own can already have the numbered id.
        while used["\(slug)-\(count)"] != nil {
            count += 1
        }
        used[slug] = count + 1
        slug += "-\(count)"
        used[slug] = 1
        return slug
    }
}

private extension Unicode.Scalar {
    var isNumber: Bool {
        switch properties.generalCategory {
        case .decimalNumber, .letterNumber, .otherNumber: true
        default: false
        }
    }

    /// Whether it's a letter, a mark on one, or a number.
    var isWord: Bool {
        switch properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .nonspacingMark, .spacingMark, .enclosingMark:
            true
        default: isNumber
        }
    }
}
