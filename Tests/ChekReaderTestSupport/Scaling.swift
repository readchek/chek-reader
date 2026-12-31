import Foundation

/// Measures how the work something does grows with its size, for tests
/// that guard against work being done once for each part of the input.
///
/// A test that allows so many seconds fails on a busy machine, where
/// everything takes longer. This compares two sizes instead, and measures
/// each by the processor time its thread used, which waiting for a turn
/// on a busy machine doesn't add to.
package enum Scaling {
    /// What `growth` measured.
    package struct Growth: Sendable, CustomStringConvertible {
        /// The processor time the smaller size took, in seconds.
        package let small: Double
        /// The processor time four times that size took.
        package let large: Double

        /// How many times longer the larger size took than the smaller.
        package var ratio: Double {
            large / max(small, 1e-9)
        }

        /// Whether the work grew no faster than its size, give or take.
        ///
        /// The larger size is four times the smaller. Work in step with
        /// the size takes four times as long, and work done once for each
        /// part takes sixteen. Ten is between the two, with room either
        /// way. Times too short to measure pass.
        package var isLinear: Bool {
            ratio < 10 || large < 0.02
        }

        package var description: String {
            "\(small) s of processor time at the smaller size, \(large) s at four times it: \(ratio) times as long"
        }
    }

    /// Runs `body` with `size` and with four times `size`, three times
    /// each in turn, and compares the fastest run of each.
    ///
    /// `body` must do its work on the thread that calls it.
    package static func growth(from size: Int, _ body: (Int) throws -> Void) rethrows -> Growth {
        var small = Double.infinity
        var large = Double.infinity
        for _ in 0..<3 {
            var start = processorTime()
            try body(size)
            small = min(small, processorTime() - start)
            start = processorTime()
            try body(size * 4)
            large = min(large, processorTime() - start)
        }
        return Growth(small: small, large: large)
    }

    /// The processor time this thread has used, in seconds.
    private static func processorTime() -> Double {
        var time = timespec()
        // Safe: `clock_gettime` writes one `timespec` through the pointer,
        // which is to a local that outlives the call.
        guard unsafe clock_gettime(CLOCK_THREAD_CPUTIME_ID, &time) == 0 else { return 0 }
        return Double(time.tv_sec) + Double(time.tv_nsec) / 1e9
    }
}
