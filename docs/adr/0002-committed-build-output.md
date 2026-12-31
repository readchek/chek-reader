# 0002: Built JavaScript is committed

Accepted 2026-10.

**Context.** Swift Package Manager can't run a TypeScript build, and apps install
the web package straight from GitHub.

**Decision.** `reader.js` and `Web/dist` are committed. CI rebuilds them and
fails if they differ from their sources.

**Consequences.** Every change to the TypeScript includes its build output in the
diff, and merge conflicts there are resolved by rebuilding.
