#!/bin/bash
# Says which of CI's jobs a pull request needs, as `job=true` or `job=false`
# lines for $GITHUB_OUTPUT. Outside pull requests every job runs, and so it
# does when a pull request changes a file this doesn't know, such as anything
# that runs CI. It needs a checkout with fetch-depth 2, where HEAD is the pull
# request merged into its base and HEAD^1 is that base.
set -euo pipefail

linux=false apple=false script=false web=false
# A pull request into another branch runs everything too: pointing it at main
# later starts no new run, and what it was built on would go unchecked.
if [ "$GITHUB_EVENT_NAME" = pull_request ] && [ "$GITHUB_BASE_REF" = main ]; then
  # Both names of a renamed file count, since either side may have mattered.
  files=$(git diff --name-only --no-renames HEAD^1 HEAD)
else
  files=everything
fi
while IFS= read -r file; do
  case "$file" in
    Examples/*) apple=true ;;
    # The reader's own script goes into the Swift package and the web one.
    Sources/ChekReaderNavigator/Resources/*) linux=true apple=true script=true web=true ;;
    Sources/* | Tests/* | Package.swift) linux=true apple=true ;;
    Scripts/Reader/*) script=true ;;
    # The script job's browser tests open books with Web/dist.
    Web/* | package.json | package-lock.json) script=true web=true ;;
    # The benchmarks have a workflow of their own, started by hand.
    Benchmarks/* | docs/* | .claude/* | *.md | LICENSE | .github/assets/* | .github/CODEOWNERS | .github/ISSUE_TEMPLATE/*) ;;
    *) linux=true apple=true script=true web=true ;;
  esac
done <<< "$files"

printf '%s\n' "linux=$linux" "apple=$apple" "script=$script" "web=$web"
