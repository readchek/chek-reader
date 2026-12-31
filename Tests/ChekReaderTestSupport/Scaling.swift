import Foundation

/// Measures how the time some work takes grows with its size, for tests
/// that guard against work being done once for each part of the input.
///
/// A test that allows so many seconds fails on a busy machine, where
/// everything takes longer. This compares two sizes measured one after the
/// other instead, and load slows both.
package enum Scaling {
    /// What `growth` measured.
    package struct Growth: Sendable, CustomStringConvertible {
        /// How many times longer the larger size took than the smaller.
        package let ratio: Double
        package let small: Duration
        package let large: Duration

        /// Whether the work grew no faster than its size, give or take.
        ///
        /// The larger size is four times the smaller. Work in step with
        /// the size takes four times as long, and work done once for each
        /// part takes sixteen. Ten is between the two, with room either
        /// way for a noisy machine. Times too short to measure pass.
        package var isLinear: Bool {
            ratio < 10 || large < .milliseconds(20)
        }

        package var description: String {
            "\(small) at the smaller size, \(large) at four times it: \(ratio) times as long"
        }
    }

    /// Runs `body` with `size` and with four times `size`, three times
    /// each in turn, and compares the fastest run of each.
    package static func growth(from size: Int, _ body: (Int) throws -> Void) rethrows -> Growth {
        let clock = ContinuousClock()
        var small = Duration.seconds(1_000_000)
        var large = small
        for _ in 0..<3 {
            small = min(small, try clock.measure { try body(size) })
            large = min(large, try clock.measure { try body(size * 4) })
        }
        let ratio = Double(large.components.seconds) + Double(large.components.attoseconds) / 1e18
        let base = Double(small.components.seconds) + Double(small.components.attoseconds) / 1e18
        return Growth(ratio: ratio / max(base, 1e-9), small: small, large: large)
    }
}
