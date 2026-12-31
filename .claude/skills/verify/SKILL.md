---
name: verify
description: Run the checks for the part of Chek Reader you changed before pushing.
---

- `Sources/` or `Tests/`: `swift build --build-tests && swift test --skip-build`.
  On a Mac also run `xcodebuild test -scheme ChekReader-Package -destination 'platform=macOS'`
  and `xcodebuild build -scheme ChekReader-Package -destination 'generic/platform=iOS Simulator'`.
- `Scripts/Reader/`: there, `npm ci && npm test`, then commit the rebuilt `reader.js`.
- `Web/` or `reader.js`: at the root, `npm ci && npm test`, then commit `Web/dist`.
  `git status` must be clean after a second `npm test`.
- `Sources/ChekReaderText` or its port in `Web`: check both produce the same bytes.

After a failure, re-run only what failed. Report a check you couldn't run as not
run, and say so in the pull request.
