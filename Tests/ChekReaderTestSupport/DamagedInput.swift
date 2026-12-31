import ChekReaderCore
import Foundation
import Synchronization

/// Damaged-file tests: seeded, repeatable damage to small valid files, for
/// checking that every parser fails with an error instead of trapping,
/// hanging or allocating what a damaged header asks for.
///
/// A suite hands ``run(_:seeds:_:)`` its valid files. Each is damaged
/// ``iterations`` times and passed to the suite's closure, which reads the
/// result the way an app does. Reading may fail, since most damaged files
/// are unreadable, but it must return.
///
/// The runs are deterministic. Three environment variables change them:
///
/// - `CHEK_READER_FUZZ_ITERATIONS`: how many damaged files each seed
///   produces. The default keeps the suites to a few seconds.
/// - `CHEK_READER_FUZZ_SEED`: another sequence, as a decimal or `0x` number.
/// - `CHEK_READER_FUZZ_REPLAY`: the path of one saved case, to read only it.
///
/// A trap ends the test process before a test can report anything, so each
/// case is saved to ``directory`` before it's read and removed once it
/// returns. When the process dies, the file that's left is the input that
/// killed it, and the crash handler prints its path. A case that runs past
/// ``caseTimeout`` is reported the same way and the process is stopped.
/// Fix the parser, then add the input to the suite's regression tests.
package enum DamagedInput {
    /// One valid file to damage.
    package struct Seed: Sendable {
        /// A short name, unique within its suite, such as `epub3`.
        package var name: String
        /// The file name the damaged copies are opened under.
        package var fileName: String
        package var bytes: Data

        package init(_ name: String, fileName: String, _ bytes: Data) {
            self.name = name
            self.fileName = fileName
            self.bytes = bytes
        }
    }

    /// One damaged file.
    package struct Case: Sendable {
        /// The seed's name and the iteration, such as `epub3-17`.
        package var name: String
        package var fileName: String
        package var bytes: Data
        /// Counts up from 0 for each seed, so suites can vary how they read.
        package var iteration: Int

        package init(name: String, fileName: String, bytes: Data, iteration: Int) {
            self.name = name
            self.fileName = fileName
            self.bytes = bytes
            self.iteration = iteration
        }
    }

    /// How many damaged files each seed produces.
    package static let iterations: Int = {
        ProcessInfo.processInfo.environment["CHEK_READER_FUZZ_ITERATIONS"].flatMap { Int($0) }.map { max(0, $0) } ?? 150
    }()

    /// Where the sequence of damage starts.
    package static let baseSeed: UInt64 = {
        guard let text = ProcessInfo.processInfo.environment["CHEK_READER_FUZZ_SEED"] else {
            return 0x00C4_E6B0_0C5E_ED01
        }
        if text.hasPrefix("0x"), let value = UInt64(text.dropFirst(2), radix: 16) {
            return value
        }
        return UInt64(text) ?? 0x00C4_E6B0_0C5E_ED01
    }()

    /// The seconds one case may take before the run is stopped as hung.
    package static let caseTimeout: TimeInterval = {
        ProcessInfo.processInfo.environment["CHEK_READER_FUZZ_TIMEOUT"].flatMap { TimeInterval($0) } ?? 60
    }()

    /// Where cases are saved while they're read.
    package static let directory: URL = {
        if let path = ProcessInfo.processInfo.environment["CHEK_READER_FUZZ_DIR"] {
            return URL(fileURLWithPath: path, isDirectory: true)
        }
        return FileManager.default.temporaryDirectory.appendingPathComponent("chek-reader-damaged-input", isDirectory: true)
    }()

    /// Damages every seed ``iterations`` times and reads each result with
    /// `body`, or reads only the case `CHEK_READER_FUZZ_REPLAY` names when
    /// it belongs to `suite`.
    ///
    /// - Returns: How many cases were read.
    @discardableResult
    package static func run(
        _ suite: String,
        seeds: [Seed],
        _ body: (Case) async -> Void
    ) async -> Int {
        if let replay = ProcessInfo.processInfo.environment["CHEK_READER_FUZZ_REPLAY"] {
            let url = URL(fileURLWithPath: replay)
            // Saved cases are named "<suite>.<seed>-<iteration>.<seed file name>".
            let parts = url.lastPathComponent.split(separator: ".", maxSplits: 2).map(String.init)
            guard parts.count == 3, parts[0] == suite, let bytes = try? Data(contentsOf: url) else { return 0 }
            // The iteration decides which limits a case is read under.
            let iteration = parts[1].split(separator: "-").last.flatMap { Int($0) } ?? 0
            await body(Case(name: parts[1], fileName: parts[2], bytes: bytes, iteration: iteration))
            return 1
        }

        let others = seeds.map(\.bytes)
        var count = 0
        for seed in seeds {
            // Each seed gets its own sequence, so adding a seed leaves the
            // others' cases as they were.
            var random = SeededRandom(seed: baseSeed ^ hash(seed.name))
            for iteration in 0..<iterations {
                let bytes = mutate(seed.bytes, others: others, random: &random)
                let item = Case(name: "\(seed.name)-\(iteration)", fileName: seed.fileName, bytes: bytes, iteration: iteration)
                let running = CaseBoard.shared.begin(suite: suite, item)
                await body(item)
                CaseBoard.shared.end(running)
                count += 1
            }
        }
        return count
    }

    /// FNV-1a, so a seed's sequence depends on its name alone.
    static func hash(_ name: String) -> UInt64 {
        var hash: UInt64 = 0xCBF2_9CE4_8422_2325
        for byte in name.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x0000_0100_0000_01B3
        }
        return hash
    }

    // MARK: - Damage

    /// Values that sit at the edges of the checks parsers make on sizes,
    /// counts and offsets.
    private static let edges: [UInt64] = [
        0, 1, 2, 0x7F, 0x80, 0xFF, 0x100, 0x7FFF, 0x8000, 0xFFFF, 0x1_0000,
        0x7FFF_FFFF, 0x8000_0000, 0xFFFF_FFFE, 0xFFFF_FFFF, 0x1_0000_0000,
        0x7FFF_FFFF_FFFF_FFFF, 0x8000_0000_0000_0000, 0xFFFF_FFFF_FFFF_FFFF,
    ]

    /// Markers and markup that steer parsers into their less-used paths.
    private static let tokens: [[UInt8]] = [
        [0x50, 0x4B, 0x03, 0x04], [0x50, 0x4B, 0x01, 0x02], [0x50, 0x4B, 0x05, 0x06],
        [0x50, 0x4B, 0x06, 0x06], [0x50, 0x4B, 0x06, 0x07],
        [0xEF, 0xBB, 0xBF], [0xFF, 0xFE], [0xFE, 0xFF], [0x00], [0x0D], [0x0A], [0xC3], [0xED, 0xA0, 0x80],
        Array("<!ENTITY a \"b\">".utf8), Array("<!DOCTYPE x [".utf8), Array("<![CDATA[".utf8), Array("]]>".utf8),
        Array("<!NOTATION n SYSTEM \"x\">".utf8), Array("<!ELEMENT a ANY>".utf8), Array("<!ATTLIST a b CDATA #IMPLIED>".utf8),
        Array("<?".utf8), Array("?>".utf8), Array("<?a?>".utf8), Array("<!DOCTYPE a SYSTEM \"b\" [<!ELEMENT a (b)>]>".utf8),
        Array("<!--".utf8), Array("-->".utf8), Array("<?xml version=\"1.0\" encoding=\"windows-1251\"?>".utf8),
        Array("encoding=\"utf-16\"".utf8), Array("&#x110000;".utf8), Array("&#0;".utf8), Array("&amp".utf8),
        Array("<a href=\"".utf8), Array("</".utf8), Array("/>".utf8), Array("<section>".utf8), Array("<binary id=\"".utf8),
        Array("<mbp:pagebreak/>".utf8), Array("filepos=4294967295".utf8), Array("recindex=\"99999\"".utf8),
        Array("kindle:pos:fid:ZZZZ:off:ZZZZZZZZZZ".utf8), Array("kindle:embed:ZZZZ".utf8), Array("kindle:flow:ZZZZ".utf8),
        Array("../".utf8), Array("%2e%2e%2f".utf8), Array("%".utf8), Array("#".utf8),
        Array("MOBI".utf8), Array("EXTH".utf8), Array("INDX".utf8), Array("TAGX".utf8), Array("IDXT".utf8),
        Array("FDST".utf8), Array("HUFF".utf8), Array("CDIC".utf8), Array("FONT".utf8), Array("BOUNDARY".utf8),
        Array("ustar".utf8), Array("././@LongLink".utf8), Array("path=".utf8),
        Array("\n\n# ".utf8), Array("```".utf8), Array("\n> ".utf8), Array("\n- ".utf8), Array("\n1. ".utf8),
        Array("![".utf8), Array("](".utf8), Array("|---|".utf8), Array("***".utf8), Array("[^".utf8), Array("\t".utf8),
    ]

    /// Octal fields, as tar writes sizes.
    private static let octals: [[UInt8]] = [
        Array("77777777777\0".utf8), Array("00000000000\0".utf8), Array("37777777777\0".utf8), [0, 0, 0], Array("9".utf8),
    ]

    /// `seed` with one to four kinds of damage.
    package static func mutate(_ seed: Data, others: [Data], random: inout SeededRandom) -> Data {
        var bytes = [UInt8](seed)
        for _ in 0...random.below(4) {
            let count = bytes.count
            let at = random.below(count)
            switch random.below(13) {
            case 0 where count > 0:
                // One bit.
                bytes[at] ^= 1 << UInt8(random.below(8))
            case 1 where count > 0:
                // One byte.
                bytes[at] = UInt8(truncatingIfNeeded: random.next())
            case 2 where count > 0, 3 where count > 0:
                // A field set to an edge value, in either byte order.
                let width = [1, 2, 4, 8][random.below(4)]
                let value = edges[random.below(edges.count)]
                let bigEndian = random.below(2) == 0
                for index in 0..<width where at + index < bytes.count {
                    let shift = UInt64(8 * (bigEndian ? width - 1 - index : index))
                    bytes[at + index] = UInt8(truncatingIfNeeded: value >> shift)
                }
            case 4 where count > 0:
                // A value a little above or below what was there, which is
                // how a count or offset ends up one past the end.
                let delta = UInt8(1 + random.below(4))
                bytes[at] = random.below(2) == 0 ? bytes[at] &+ delta : bytes[at] &- delta
            case 5 where count > 0:
                let text = octals[random.below(octals.count)]
                for (index, byte) in text.enumerated() where at + index < bytes.count {
                    bytes[at + index] = byte
                }
            case 6:
                // Cut short, as an interrupted copy or download leaves a file.
                bytes.removeSubrange(at...)
            case 7 where count > 0:
                // A run removed.
                bytes.removeSubrange(at..<min(at + 1 + random.below(64), bytes.count))
            case 8 where count > 0:
                // A run repeated.
                let run = Array(bytes[at..<min(at + 1 + random.below(64), bytes.count)])
                let times = 1 + random.below(4)
                bytes.insert(contentsOf: Array(repeating: run, count: times).joined(), at: at)
            case 9:
                bytes.insert(contentsOf: tokens[random.below(tokens.count)], at: at)
            case 10 where count > 0:
                // A run overwritten with one byte.
                let fill: UInt8 = [0, 0xFF, 0x20, 0x41][random.below(4)]
                for index in at..<min(at + 1 + random.below(32), bytes.count) {
                    bytes[index] = fill
                }
            case 11 where !others.isEmpty:
                // Part of another file put in, as a bad sector or a
                // mixed-up copy does.
                let other = others[random.below(others.count)]
                let from = random.below(other.count)
                let to = min(from + 1 + random.below(256), other.count)
                if from < to {
                    bytes.insert(contentsOf: other[(other.startIndex + from)..<(other.startIndex + to)], at: at)
                }
            default:
                // Zeros appended, or the file doubled.
                if random.below(2) == 0 {
                    bytes.append(contentsOf: [UInt8](repeating: 0, count: random.below(2048)))
                } else if bytes.count <= 1 << 20 {
                    bytes += bytes
                }
            }
        }
        return Data(bytes)
    }

    // MARK: - Reading

    /// Limits small enough that damage to a size or count field reaches
    /// them, where the defaults are far above anything a small file holds.
    package static let tightLimits = ReaderLimits(
        maxArchiveEntries: 64,
        maxUncompressedBytes: 4 << 20,
        maxResourceBytes: 1 << 20,
        maxCompressionRatio: 50,
        maxXMLDepth: 24
    )

    /// The default limits for even iterations and ``tightLimits`` for odd
    /// ones, so both sides of every limit check are reached.
    package static func limits(for item: Case) -> ReaderLimits {
        item.iteration % 2 == 0 ? .default : tightLimits
    }

    /// Opens one case with `open` under ``limits(for:)`` and reads all of
    /// it with ``read(_:limits:)``.
    ///
    /// - Returns: The rule the publication broke, if it opened and broke one.
    package static func openAndRead(
        _ item: Case,
        wellFormed: Bool = false,
        _ open: (PublicationSource, ReaderLimits) async throws -> Publication
    ) async -> String? {
        let limits = limits(for: item)
        guard let publication = try? await open(.data(item.bytes, fileName: item.fileName), limits) else {
            return nil
        }
        if let problem = await read(publication, limits: limits) {
            return problem
        }
        guard wellFormed else { return nil }
        // Documents the package writes itself must be XML a web view
        // accepts, whatever went into them.
        for link in publication.readingOrder {
            guard let data = try? await publication.data(at: link.href) else { continue }
            do {
                _ = try XMLTree.parse(data, limits: ReaderLimits(maxXMLDepth: 100_000))
            } catch {
                return "\(link.href) isn't well-formed: \(error.localizedDescription)"
            }
        }
        return nil
    }

    /// Reads everything an app reads from an opened publication: every
    /// resource, the cover, the positions and a search.
    ///
    /// - Returns: A description of the first rule the publication broke,
    ///   or `nil`. Errors thrown while reading are expected and ignored.
    package static func read(_ publication: Publication, limits: ReaderLimits) async -> String? {
        var seen: Set<String> = []
        for link in publication.allLinks {
            guard seen.insert(link.path).inserted else { continue }
            guard let data = try? await publication.data(at: link.href) else { continue }
            if Int64(data.count) > limits.maxResourceBytes {
                return "\(link.href) is \(data.count) bytes, over the resource limit of \(limits.maxResourceBytes)"
            }
        }
        if publication.readingOrder.isEmpty {
            return "the publication opened with an empty reading order"
        }
        if let cover = publication.cover {
            _ = try? await publication.data(at: cover.href)
        }
        func walk(_ links: [Link], depth: Int) -> String? {
            if depth > 1024 {
                return "the table of contents nests more than 1024 levels"
            }
            for link in links {
                _ = publication.locator(for: link)
                if let problem = walk(link.children, depth: depth + 1) {
                    return problem
                }
            }
            return nil
        }
        if let problem = walk(publication.tableOfContents + publication.pageList + publication.landmarks, depth: 0) {
            return problem
        }
        if let positions = try? await publication.positions() {
            if positions.count < publication.readingOrder.count {
                return "the publication has \(positions.count) positions for \(publication.readingOrder.count) resources"
            }
            _ = positions.locator(at: positions.count)
            _ = positions.locator(atTotalProgression: 0.5)
        }
        _ = try? await publication.search(for: "e", options: SearchOptions(limit: 8))
        return nil
    }
}

/// xorshift64*, so the same seed gives the same damage on every platform.
package struct SeededRandom: Sendable {
    private var state: UInt64

    package init(seed: UInt64) {
        // Zero is the one state xorshift never leaves.
        state = seed == 0 ? 0x9E37_79B9_7F4A_7C15 : seed
    }

    package mutating func next() -> UInt64 {
        state ^= state >> 12
        state ^= state << 25
        state ^= state >> 27
        return state &* 0x2545_F491_4F6C_DD1D
    }

    /// A value in `0..<bound`, or 0 when `bound` is 0 or less.
    package mutating func below(_ bound: Int) -> Int {
        bound > 0 ? Int(next() >> 33) % bound : 0
    }
}

/// The cases being read right now, kept where a crash handler and a
/// watchdog can name them.
private final class CaseBoard: Sendable {
    static let shared = CaseBoard()

    struct Running: Sendable {
        var slot: Int?
        var file: URL?
    }

    private struct Entry {
        var description: String
        var started: Date
    }

    private static let slotCount = 64
    private static let slotLength = 1024
    private let entries = Mutex<[Entry?]>(Array(repeating: nil, count: CaseBoard.slotCount))

    private init() {
        try? FileManager.default.createDirectory(at: DamagedInput.directory, withIntermediateDirectories: true)
        // Never freed: the crash handler reads it for as long as the
        // process runs.
        let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: Self.slotCount * Self.slotLength)
        unsafe buffer.initialize(repeating: 0, count: Self.slotCount * Self.slotLength)
        unsafe crashBuffer = buffer
        for signalNumber in [SIGILL, SIGTRAP, SIGSEGV, SIGBUS, SIGABRT, SIGFPE] {
            signal(signalNumber, reportRunningCases)
        }
        let watchdog = Thread { [self] in
            while true {
                Thread.sleep(forTimeInterval: 1)
                let now = Date()
                let hung = entries.withLock { entries in
                    entries.compactMap { $0 }.first { now.timeIntervalSince($0.started) > DamagedInput.caseTimeout }
                }
                if let hung {
                    FileHandle.standardError.write(Data("\nA damaged-input case ran past \(Int(DamagedInput.caseTimeout)) seconds, so a parser is hung or far too slow: \(hung.description)".utf8))
                    abort()
                }
            }
        }
        watchdog.start()
    }

    func begin(suite: String, _ item: DamagedInput.Case) -> Running {
        let file = DamagedInput.directory.appendingPathComponent("\(suite).\(item.name).\(item.fileName)")
        let saved = (try? item.bytes.write(to: file)) != nil
        let description = "damaged-input case still running: \(suite) \(item.name), seed \(DamagedInput.baseSeed)"
            + (saved ? ", saved at \(file.path)" : "") + "\n"
        let slot = entries.withLock { entries -> Int? in
            guard let free = entries.firstIndex(where: { $0 == nil }) else { return nil }
            entries[free] = Entry(description: description, started: Date())
            return free
        }
        if let slot, let buffer = unsafe crashBuffer {
            // Safe: the slot is this case's alone until `end` frees it, and
            // the text is cut to fit with its terminating zero.
            let start = unsafe buffer + slot * Self.slotLength
            var index = 0
            for byte in description.utf8.prefix(Self.slotLength - 1) {
                unsafe start[index] = byte
                index += 1
            }
            unsafe start[index] = 0
        }
        return Running(slot: slot, file: saved ? file : nil)
    }

    func end(_ running: Running) {
        if let slot = running.slot {
            if let buffer = unsafe crashBuffer {
                unsafe buffer[slot * Self.slotLength] = 0
            }
            entries.withLock { $0[slot] = nil }
        }
        if let file = running.file {
            try? FileManager.default.removeItem(at: file)
        }
    }

    fileprivate static func writeRunningCases() {
        guard let buffer = unsafe crashBuffer else { return }
        for slot in 0..<slotCount {
            let start = unsafe buffer + slot * slotLength
            var length = 0
            while length < slotLength, unsafe start[length] != 0 {
                length += 1
            }
            if length > 0 {
                _ = unsafe write(2, start, length)
            }
        }
    }
}

/// Written once, before the handlers that read it are installed. Each slot
/// has a single writer, and the handler only reads.
nonisolated(unsafe) private var crashBuffer: UnsafeMutablePointer<UInt8>?

/// Names the cases that were being read when the process trapped, then
/// lets the signal end the process as it would have.
private func reportRunningCases(_ signalNumber: Int32) {
    CaseBoard.writeRunningCases()
    signal(signalNumber, SIG_DFL)
    raise(signalNumber)
}
