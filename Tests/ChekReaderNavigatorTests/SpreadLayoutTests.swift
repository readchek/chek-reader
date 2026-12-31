@testable import ChekReaderNavigator
import Testing

@Suite struct SpreadLayoutTests {
    private let spreads = SpreadLayout(pageCount: 10, isSpread: true)

    @Test func theCoverStandsAloneAndTheRestPairUp() {
        #expect(spreads.partner(of: 0) == nil)
        #expect(spreads.partner(of: 1) == 2)
        #expect(spreads.partner(of: 9) == nil)
        #expect(spreads.start(of: 2) == 1)
        #expect(spreads.start(of: 3) == 3)
    }

    @Test func turnsWalkTheSpreadsBothWays() {
        #expect(spreads.startAfter(0) == 1)
        #expect(spreads.startAfter(1) == 3)
        #expect(spreads.startAfter(9) == nil)
        #expect(spreads.startBefore(3) == 1)
        #expect(spreads.startBefore(1) == 0)
        #expect(spreads.startBefore(0) == nil)
    }

    @Test func singlePagesTurnOneAtATime() {
        let single = SpreadLayout(pageCount: 10)
        #expect(single.partner(of: 1) == nil)
        #expect(single.start(of: 2) == 2)
        #expect(single.startAfter(1) == 2)
        #expect(single.startBefore(2) == 1)
    }
}
