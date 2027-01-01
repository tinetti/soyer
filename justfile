default:
    @just --list

# Types, lint, formatting and tests
check:
    bun run check

# Cut a release: open its PR, merge it, then tag and publish it. Stops at the first step that fails
release bump="": (release-create-pr bump) release-merge-pr release-tag

# Open the release PR from origin/main. The version follows from the commits since the last release, unless bump is major, minor, patch or X.Y.Z
release-create-pr bump="":
    #!/usr/bin/env bash
    set -euo pipefail
    git fetch -q --tags origin
    # The first release has no earlier tag.
    last=$(git describe --tags --abbrev=0 --match 'v[0-9]*' origin/main 2>/dev/null || true)
    subjects=$(git log --format=%s "${last:+$last..}origin/main")
    current=$(git show origin/main:package.json | bun -p 'JSON.parse(await Bun.stdin.text()).version')
    next=$(bun scripts/version.ts "$current" "{{bump}}" <<<"$subjects")

    branch="chore/release-$next"
    if git rev-parse -q --verify "refs/tags/v$next" >/dev/null; then echo "release: v$next already exists" >&2; exit 1; fi
    if git ls-remote --exit-code -q --heads origin "$branch" >/dev/null; then echo "release: origin already has $branch" >&2; exit 1; fi

    root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
    wt="$root/.worktrees/${branch//\//-}"
    log=$(mktemp)
    git worktree add -q -b "$branch" "$wt" origin/main
    cleanup() { cd "$root"; git worktree remove --force "$wt"; git branch -q -D "$branch"; rm -f "$log"; }
    trap cleanup EXIT
    cd "$wt"
    bun install --frozen-lockfile >/dev/null 2>&1
    bun scripts/version.ts --set "$current" "$next"

    echo "release: $current -> $next, running every check" >&2
    if ! { bun run check && claude plugin validate .; } >"$log" 2>&1; then
      tail -40 "$log" >&2; echo "release: a check failed; nothing was pushed" >&2; exit 1
    fi
    summary=$(grep -E '^ *[0-9]+ (pass|fail)$' "$log" | xargs)

    git commit -q -am "chore: release $next"
    git push -q origin "$branch"
    printf 'Merged since %s:\n\n%s\n\nClaude Code installs the version in plugin.json, so installs stay on %s until this merges.\n\n`bun run check`: %s\n' \
      "${last:-the start}" "$(sed 's/^/- /' <<<"$subjects")" "$current" "$summary" \
      | gh pr create --base main --head "$branch" --title "chore: release $next" --body-file -

# Squash-merge the one open release PR, confirm it merged, and delete its branch from origin
release-merge-pr:
    #!/usr/bin/env bash
    set -euo pipefail
    found=$(gh pr list --state open --base main --json number,headRefName \
      -q '.[] | select(.headRefName | startswith("chore/release-")) | "\(.number) \(.headRefName)"')
    if [ -z "$found" ]; then echo "release-merge-pr: no open release PR" >&2; exit 1; fi
    if [ "$(wc -l <<<"$found")" -ne 1 ]; then echo "release-merge-pr: more than one open release PR" >&2; exit 1; fi
    read -r pr branch <<<"$found"
    gh pr merge "$pr" --squash
    state=$(gh pr view "$pr" --json state -q .state)
    if [ "$state" != MERGED ]; then echo "release-merge-pr: #$pr is $state, not merged" >&2; exit 1; fi
    if git ls-remote --exit-code -q --heads origin "$branch" >/dev/null; then git push -q origin --delete "$branch"; fi
    echo "release-merge-pr: merged #$pr"

# Tag the commit on origin/main that set the version, and publish a GitHub release for it
release-tag:
    #!/usr/bin/env bash
    set -euo pipefail
    git fetch -q --tags origin
    version=$(git show origin/main:package.json | bun -p 'JSON.parse(await Bun.stdin.text()).version')
    tag="v$version"
    if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then echo "release-tag: $tag already exists" >&2; exit 1; fi
    sha=$(git log -1 --format=%H -S"\"version\": \"$version\"" origin/main -- package.json)
    git tag -a "$tag" -m "soyer $version" "$sha"
    git push -q origin "$tag"
    gh release create "$tag" --verify-tag --title "$tag" --generate-notes
