import ChekReaderCore
import Foundation

/// Turns a KF8 book's text and tables into XHTML files, stylesheets and a
/// table of contents.
///
/// The text holds flows: flow 0 is every XHTML file cut into skeletons and
/// fragments, and the others are stylesheets and SVG images. Files are
/// rebuilt from the skeleton and fragment tables, then `kindle:` URLs are
/// rewritten into relative hrefs. Links name a fragment and an offset into
/// it, so their targets are found in the rebuilt files before anything is
/// changed, and get an `id` if they have none.
struct KF8Content {
    /// A generated resource: a file, stylesheet or SVG image.
    struct Resource: Sendable {
        let href: String
        let mediaType: String
        let data: Data
    }

    /// A table of contents entry from the NCX index: a fragment and offset.
    struct NCXEntry: Sendable {
        let fragment: Int
        let offset: Int
        let title: String
        let depth: Int
    }

    private(set) var parts: [Resource] = []
    private(set) var flowResources: [Resource] = []
    private(set) var tableOfContents: [Link] = []
    private(set) var warnings: [PublicationWarning] = []

    private var builtParts: [KF8Tables.Part] = []
    private let fragments: [KF8Tables.Fragment]
    /// The ids given to link targets, by file and tag start.
    private var anchorIDs: [Int: [Int: String]] = [:]
    /// Ids to add to tags that had none, by file and tag start.
    private var insertedIDs: [Int: [Int: String]] = [:]
    /// The tags of each file that something links into.
    private var tagIndexes: [Int: TagIndex] = [:]

    static let mediaType = XHTML.mediaType
    private static let svgMediaType = "image/svg+xml"
    /// The most bytes of images the SVG images may hold between them, since
    /// one can be used any number of times.
    private static let maxEmbeddedBytes = 64 << 20

    init(
        text: [UInt8],
        fdst: [UInt8]?,
        skeletons: [KF8Tables.Skeleton],
        fragments: [KF8Tables.Fragment],
        ncx: [NCXEntry],
        resources: MOBIResources,
        limit: Int
    ) throws(ReaderError) {
        self.fragments = fragments
        var messages: [String] = []
        let flows = KF8Tables.flows(text: text, fdst: fdst, warnings: &messages)
        builtParts = try KF8Tables.parts(text: flows[0], skeletons: skeletons, fragments: fragments, limit: limit, warnings: &messages)
        warnings += messages.map { PublicationWarning($0) }
        guard !builtParts.isEmpty else {
            throw .malformed(reason: "The KF8 skeleton table lists no files.")
        }
        try ReaderError.checkCancellation()

        // Flows after the first are served as files of their own.
        var flowPaths: [Int: String] = [:]
        var flowTypes: [Int: String] = [:]
        for (number, flow) in flows.enumerated().dropFirst() {
            let isSVG = Self.isSVG(flow)
            flowPaths[number] = (isSVG ? "images/flow" : "styles/flow") + MOBIResources.name(number) + (isSVG ? ".svg" : ".css")
            flowTypes[number] = isSVG ? Self.svgMediaType : "text/css"
        }

        // Find every link target before any file changes, since targets
        // are offsets into the files as rebuilt.
        var links: [KindleURL] = []
        for part in builtParts {
            _ = KindleURL.rewrite(part.bytes, resolve: { url in
                links.append(url)
                return nil
            }, unresolved: { _ in })
        }
        var positionHrefs: [KindleURL: String] = [:]
        for url in links {
            if case .position(let fragment, let offset) = url, positionHrefs[url] == nil {
                positionHrefs[url] = href(fragment: fragment, offset: offset)
            }
        }
        var entries: [TableOfContentsBuilder.Entry] = []
        for entry in ncx {
            if let target = href(fragment: entry.fragment, offset: entry.offset) {
                entries.append(TableOfContentsBuilder.Entry(title: entry.title, href: "text/" + target, depth: entry.depth))
            } else {
                warnings.append(PublicationWarning("The table of contents entry \"\(entry.title)\" points outside the text; it was left out."))
            }
        }
        tableOfContents = TableOfContentsBuilder.links(entries, mediaType: Self.mediaType)
        if tableOfContents.isEmpty {
            warnings.append(PublicationWarning("The book has no table of contents."))
        }
        try ReaderError.checkCancellation()

        var unresolved: Set<String> = []
        func resolve(_ url: KindleURL) -> String? {
            switch url {
            case .embed(let number):
                return resources.path(number).map { "../" + $0 }
            case .flow(let number):
                return flowPaths[number].map { "../" + $0 }
            case .position:
                return positionHrefs[url]
            }
        }

        for (number, part) in builtParts.enumerated() {
            var bytes: [UInt8] = []
            // Copied across in one pass, with each id put after its tag's
            // name. Inserting into the file once per id would move the rest
            // of the file every time.
            var copied = 0
            for (start, id) in (insertedIDs[number] ?? [:]).sorted(by: { $0.key < $1.key }) {
                guard let tag = Markup.tag(at: start, in: part.bytes) else { continue }
                let nameEnd = start + 1 + tag.name.utf8.count
                bytes += part.bytes[copied..<nameEnd]
                bytes += Array(" id=\"\(id)\"".utf8)
                copied = nameEnd
            }
            bytes += part.bytes[copied...]
            bytes = KindleURL.rewrite(bytes, resolve: resolve, unresolved: { _ = unresolved.insert($0) })
            parts.append(Resource(href: "text/" + Self.fileName(number), mediaType: Self.mediaType, data: Data(bytes)))
        }
        var embeddable = Self.maxEmbeddedBytes
        for (number, flow) in flows.enumerated().dropFirst() {
            guard let path = flowPaths[number], let type = flowTypes[number] else { continue }
            // Stylesheets sit one folder down, as files do, so the same
            // relative paths work for fonts and images. An SVG image, as
            // covers are, can't load other files when a page shows it with
            // `<img>`, so it holds the images in it itself.
            let isSVG = type == Self.svgMediaType
            let bytes = KindleURL.rewrite(flow, resolve: { url in
                if isSVG, case .embed(let number) = url, let resource = resources.byNumber[number], resource.data.count <= embeddable {
                    embeddable -= resource.data.count
                    return "data:\(resource.mediaType);base64,\(resource.data.base64EncodedString())"
                }
                return resolve(url)
            }, unresolved: { _ = unresolved.insert($0) })
            flowResources.append(Resource(href: path, mediaType: type, data: Data(bytes)))
        }
        for url in unresolved.sorted() {
            warnings.append(PublicationWarning("The book refers to \(url), which it doesn't have; the reference was left as it is."))
        }
    }

    /// `part0000.xhtml` for file 0.
    static func fileName(_ number: Int) -> String {
        "part\(MOBIResources.name(number)).xhtml"
    }

    /// Whether a flow is an SVG image rather than a stylesheet.
    static func isSVG(_ flow: [UInt8]) -> Bool {
        let start = flow.firstIndex { !Markup.isSpace($0) } ?? flow.count
        let prefix = Array(flow[start..<min(flow.count, start + 5)])
        return prefix.hasSignature("<svg") || prefix.hasSignature("<?xml")
    }

    /// The href, relative to the text folder, of the place `offset` bytes
    /// into fragment `fragment`, giving the tag there an id if it needs one.
    private mutating func href(fragment: Int, offset: Int) -> String? {
        guard fragment >= 0, fragment < fragments.count, offset >= 0 else { return nil }
        // The fragment's position is a number written in the file, and one
        // no skeleton uses has never been checked against the text.
        let (position, overflowed) = fragments[fragment].insertPosition.addingReportingOverflow(offset)
        guard !overflowed else { return nil }
        guard let number = builtParts.firstIndex(where: { $0.start <= position && position < $0.end }) else {
            return nil
        }
        let fileName = Self.fileName(number)
        let bytes = builtParts[number].bytes
        let tags: TagIndex
        if let known = tagIndexes[number] {
            tags = known
        } else {
            tags = TagIndex(bytes)
            tagIndexes[number] = tags
        }
        guard let tag = tags.target(at: position - builtParts[number].start),
              !["html", "head", "body"].contains(tag.name)
        else {
            return fileName
        }
        let start = tag.range.lowerBound
        if let id = anchorIDs[number]?[start] {
            return fileName + "#" + id
        }
        let id: String
        if let existing = Markup.attributes(of: tag, in: bytes).first(where: { $0.name == "id" })?.value, !existing.isEmpty {
            id = existing
        } else {
            id = "kf8pos-\(start)"
            insertedIDs[number, default: [:]][start] = id
        }
        anchorIDs[number, default: [:]][start] = id
        return fileName + "#" + id
    }

    /// The start tag a link to `offset` should go to: the tag `offset` is
    /// in, or the first start tag after it.
    static func targetTag(in bytes: [UInt8], at offset: Int) -> Markup.Tag? {
        TagIndex(bytes).target(at: offset)
    }

    /// A file's tags, read once, for finding the targets of its links. A
    /// file can hold thousands of links, and reading the file from each
    /// one's offset would take the square of its length.
    struct TagIndex: Sendable {
        private let count: Int
        private let tags: [Markup.Tag]
        /// For each tag, the index of the first start tag at or after it.
        /// One longer than `tags`, for looking past the last tag.
        private let nextStart: [Int?]

        init(_ bytes: [UInt8]) {
            count = bytes.count
            tags = Markup.tags(in: bytes)
            var nextStart = [Int?](repeating: nil, count: tags.count + 1)
            for index in tags.indices.reversed() {
                nextStart[index] = tags[index].kind == .start ? index : nextStart[index + 1]
            }
            self.nextStart = nextStart
        }

        func target(at offset: Int) -> Markup.Tag? {
            guard offset >= 0, offset < count else { return nil }
            // The first tag that starts after `offset`.
            var low = 0
            var high = tags.count
            while low < high {
                let middle = (low + high) / 2
                if tags[middle].range.lowerBound <= offset {
                    low = middle + 1
                } else {
                    high = middle
                }
            }
            if low > 0, tags[low - 1].range.contains(offset), tags[low - 1].kind == .start {
                return tags[low - 1]
            }
            return nextStart[low].map { tags[$0] }
        }
    }
}
