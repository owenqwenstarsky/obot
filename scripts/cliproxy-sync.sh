#!/usr/bin/env bash
# Merges a newer upstream CLIProxyAPI release into the vendored fork at cliproxy/.
#
#   scripts/cliproxy-sync.sh v8.2.0
#
# How it works: cliproxy/ was imported as a pristine commit, and obot's changes are ordinary
# commits on top. This script diffs upstream <current tag>..<new tag> and applies that diff to
# cliproxy/ with a 3-way merge, using the pristine blobs already in this repo's history as the
# merge base. Files obot never touched apply cleanly; files obot changed either merge or are left
# with conflict markers for you to resolve. Nothing is committed.
#
# Afterwards: resolve conflicts, update UpstreamBase in cliproxy/internal/obot/allowlist.go,
# run the fork's tests (see cliproxy/OBOT_FORK.md), and commit.
set -euo pipefail

NEW_TAG="${1:?usage: scripts/cliproxy-sync.sh <upstream tag, e.g. v8.2.0>}"
UPSTREAM_URL="${CLIPROXY_UPSTREAM_URL:-https://github.com/router-for-me/CLIProxyAPI}"
ROOT="$(git rev-parse --show-toplevel)"
MARKER="$ROOT/cliproxy/.obot-upstream"

cd "$ROOT"
if [ -n "$(git status --porcelain -- cliproxy)" ]; then
  echo "cliproxy/ has uncommitted changes; commit or discard them first." >&2
  exit 1
fi

OLD_TAG="$(sed -n 's/^tag=//p' "$MARKER")"
[ -n "$OLD_TAG" ] || { echo "No tag= line in $MARKER" >&2; exit 1; }
if [ "$OLD_TAG" = "$NEW_TAG" ]; then
  echo "Already at $NEW_TAG."
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Fetching upstream $OLD_TAG and $NEW_TAG…"
git init -q --bare "$TMP/upstream.git"
git -C "$TMP/upstream.git" fetch -q --no-tags "$UPSTREAM_URL" "refs/tags/$OLD_TAG:refs/tags/$OLD_TAG" "refs/tags/$NEW_TAG:refs/tags/$NEW_TAG"
NEW_COMMIT="$(git -C "$TMP/upstream.git" rev-parse "refs/tags/$NEW_TAG^{commit}")"

echo "Diffing $OLD_TAG..$NEW_TAG…"
git -C "$TMP/upstream.git" diff --binary --full-index "refs/tags/$OLD_TAG" "refs/tags/$NEW_TAG" > "$TMP/upstream.patch"
if [ ! -s "$TMP/upstream.patch" ]; then
  echo "No changes between $OLD_TAG and $NEW_TAG."
  exit 0
fi

echo "Applying to cliproxy/ with a 3-way merge…"
if git apply --3way --directory=cliproxy "$TMP/upstream.patch"; then
  echo "Applied cleanly."
else
  echo
  echo "Applied with conflicts. Resolve the files git lists as 'both modified' (git status), then continue."
fi

printf 'tag=%s\ncommit=%s\n' "$NEW_TAG" "$NEW_COMMIT" > "$MARKER"
echo
echo "Next: update UpstreamBase in cliproxy/internal/obot/allowlist.go to $NEW_TAG, run the fork tests"
echo "(cd cliproxy && go test ./... && go test -tags obot ./internal/obot/... ./internal/api/...), then commit."
