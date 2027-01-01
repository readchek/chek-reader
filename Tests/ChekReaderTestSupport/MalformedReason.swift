import ChekReaderCore

extension ReaderError {
    /// The reason of a ``malformed(reason:)`` error, or `nil` for any other.
    package var malformedReason: String? {
        if case .malformed(let reason) = self { reason } else { nil }
    }
}

/// The reason of the ``ReaderError/malformed(reason:)`` error `body` throws,
/// or `nil` when it throws something else or nothing.
package func malformedReason(_ body: () throws -> Void) -> String? {
    do {
        try body()
        return nil
    } catch {
        return (error as? ReaderError)?.malformedReason
    }
}
