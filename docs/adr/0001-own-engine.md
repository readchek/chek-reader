# 0001: Chek Reader has its own engine

Accepted 2026-10.

**Context.** The goal for 1.0 is to match or beat existing reader packages,
including Readium's Swift toolkit.

**Decision.** Don't adopt or wrap another reader. Keep `Locator` JSON compatible
with Readium, so positions move between readers.

**Consequences.** Every format is ours to parse, limit and test. Benchmarks link
Readium only to measure it.
