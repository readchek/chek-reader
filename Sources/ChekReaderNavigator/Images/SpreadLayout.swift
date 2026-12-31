/// Which pages of a comic share the screen.
///
/// As an open book does, the cover stands alone and the pages after it
/// pair up, so the pairs are the ones the artist drew to face each other.
/// Pages count from 0.
struct SpreadLayout: Equatable, Sendable {
    var pageCount: Int
    /// Whether two pages show side by side, rather than one at a time.
    var isSpread = false

    /// The first page of the screen `page` is on.
    func start(of page: Int) -> Int {
        guard isSpread, page > 0 else { return page }
        return page.isMultiple(of: 2) ? page - 1 : page
    }

    /// The page shown beside `start`, if any.
    func partner(of start: Int) -> Int? {
        guard isSpread, start > 0, start + 1 < pageCount else { return nil }
        return start + 1
    }

    /// The first page of the screen after the one that starts at `start`.
    func startAfter(_ start: Int) -> Int? {
        let next = isSpread && start > 0 ? start + 2 : start + 1
        return next < pageCount ? next : nil
    }

    /// The first page of the screen before the one that starts at `start`.
    func startBefore(_ start: Int) -> Int? {
        guard start > 0 else { return nil }
        return isSpread ? max(start - 2, 0) : start - 1
    }
}
