#!/bin/sh
# Runs `node --test` with a private TMPDIR that is removed afterwards.
#
# Many tests create scratch databases and profiles under os.tmpdir() and never
# clean them up. On 2026-10-01 a day of agent test runs left 265 GB in the
# system temp folder and filled the disk to 99%, which also threatens the live
# app's own writes and backups. Every test run goes through here instead.
#
#   sh scripts/test-isolated.sh tests/foo.test.js tests/bar.test.js
set -u

# The suite is pinned to the Node in .nvmrc (package.json engines: >=24.18.1 <25).
# On 2026-10-26 a baseline run under Node 25.8.0 reported 7 false failures:
# Node 25's node:sqlite returns TEXT cut at the first NUL byte (posts.canonical_key
# is "<slot>\0<id>", so merge/move tests saw "instagram"), and Node 25 defines a
# global localStorage, so test files that install their own stub only when none
# exists ran against an empty one. Refuse a different major instead of reporting
# failures that are not in the code. SA_ANY_NODE=1 overrides on purpose.
want=$(sed -n '1s/^v\{0,1\}\([0-9][0-9]*\).*/\1/p' "$(dirname "$0")/../.nvmrc" 2>/dev/null)
have=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)
if [ -n "$want" ] && [ "$have" != "$want" ] && [ "${SA_ANY_NODE:-}" != "1" ]; then
  echo "test-isolated: Node $(node -v 2>/dev/null) is not the pinned major $want (.nvmrc)." >&2
  echo "  export PATH=\"\$HOME/.nvm/versions/node/v$(cat "$(dirname "$0")/../.nvmrc")/bin:\$PATH\"  (or SA_ANY_NODE=1 to run anyway)" >&2
  exit 2
fi

base="${TMPDIR:-/tmp}"
run_dir=$(mktemp -d "${base%/}/sa-test-run.XXXXXX") || exit 1
trap 'rm -rf "$run_dir"' EXIT INT TERM HUP
TMPDIR="$run_dir" ALLOW_LEGACY_COLLECTION=1 SA_ENABLE_COLLECTION=1 node --test "$@"
status=$?
exit "$status"
