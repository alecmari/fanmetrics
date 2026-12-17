'use strict';

// tests/_clone-fixture.cjs — the ONE place every CLONE-reading test resolves
// its paths from. Do not hardcode /private/tmp/... (or any other scratchpad
// path) in a test file — import from here instead.
//
// Why: paths under /private/tmp/claude-501/... are per-session scratchpad
// directories. They vanish on every reboot (macOS clears /private/tmp), so a
// test that hardcodes one goes from "skips cleanly on a fresh machine" to
// "silently references a directory that used to exist." This file resolves
// everything relative to a durable base dir instead:
//
//   SA_TEST_DATA_DIR (env override) || <repo>/.sa-work
//
// .sa-work/ lives inside the repo working tree (this worktree, or whichever
// checkout npm test runs from) and is git-excluded (see .gitignore). It
// survives reboots because it isn't under /tmp. See .sa-work/README.md for
// what goes in it and how to create it — nothing in this file creates or
// copies any data; it only resolves paths and reports whether they exist.
//
// Layout under the base dir:
//   profile/                        — a live-ish clone of the owner's real
//                                     profile dir (fanmetrics.sqlite
//                                     + settings.json + scheduler-state.json
//                                     etc.), for tests that read more than
//                                     just the DB file.
//   profile/fanmetrics.sqlite — CLONE_DB, the DB file inside it.
//   fixtures/test-fixture-clone.sqlite         — CLONE_FIXTURE, a frozen
//                                     read-only snapshot so CLONE tests pin
//                                     exact bytes regardless of what the
//                                     live profile/ clone does afterward.
//   fixtures/test-fixture-clone-pre058.sqlite  — CLONE_FIXTURE_PRE_058, a
//                                     second frozen snapshot from before
//                                     migration 058 ever ran, for the one
//                                     test that needs a pre-058 DB.
//
// 2026-09-27 optimize-16 held-writes note (kept for history): the
// CLONE-reading tests originally pointed straight at
// scratchpad/profile/fanmetrics.sqlite, the live clone the dev app
// boots against. By the time this wave's gate ran, that file had already
// picked up owner-approved data changes 060-063 (Groover rows moved
// Delia -> Elias, the pitch-twin merge, etc.), so the tests' pinned facts
// drifted out from under them. The fix is the frozen CLONE_FIXTURE, copied
// (never re-copied over, never modified in place) from a pre-held-writes
// backup, so every CLONE test in that wave reads the exact same bytes.
// Tests that need read-write access must copy a fixture to a temp path
// first — nothing may open a fixture file itself for writing.

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..');

const BASE_DIR = process.env.SA_TEST_DATA_DIR
  || path.join(REPO_ROOT, '.sa-work');

const README_HINT = 'see .sa-work/README.md';

function skipReason(label, resolvedPath, envVar) {
  return `SKIPPED — ${label} not found at ${resolvedPath} `
    + `(set ${envVar} to override, or ${README_HINT})`;
}

// --- Live-ish profile clone (mutable; DB + settings.json + scheduler-state.json) ---

const CLONE_PROFILE_DIR = process.env.SA_CLONE_PROFILE_DIR
  || path.join(BASE_DIR, 'profile');

const CLONE_DB = process.env.SA_CLONE_DB
  || path.join(CLONE_PROFILE_DIR, 'fanmetrics.sqlite');

const HAVE_CLONE_PROFILE_DIR = fs.existsSync(CLONE_PROFILE_DIR);
const CLONE_PROFILE_DIR_SKIP = HAVE_CLONE_PROFILE_DIR
  ? false
  : skipReason('clone profile dir', CLONE_PROFILE_DIR, 'SA_CLONE_PROFILE_DIR');

const HAVE_CLONE_DB = fs.existsSync(CLONE_DB);
const CLONE_DB_SKIP = HAVE_CLONE_DB
  ? false
  : skipReason('clone DB', CLONE_DB, 'SA_CLONE_DB');

// --- Frozen, read-only fixtures (never opened for writing; copy first) ---

const FIXTURES_DIR = path.join(BASE_DIR, 'fixtures');

const CLONE_FIXTURE = process.env.SA_CLONE_FIXTURE
  || path.join(FIXTURES_DIR, 'test-fixture-clone.sqlite');

// A second, narrower fixture for the one test that needs a DB that predates
// migration 058 (opt-w1ai-a-journal-058-rerun's "fresh apply" case). The live
// clone's own backup retention rotates old pre-migration copies out, so this
// is frozen separately from an older backup captured before 058 ever ran.
const CLONE_FIXTURE_PRE_058 = process.env.SA_CLONE_FIXTURE_PRE058
  || path.join(FIXTURES_DIR, 'test-fixture-clone-pre058.sqlite');

const HAVE_CLONE_FIXTURE = fs.existsSync(CLONE_FIXTURE);
const CLONE_FIXTURE_SKIP = HAVE_CLONE_FIXTURE
  ? false
  : skipReason('frozen clone fixture', CLONE_FIXTURE, 'SA_CLONE_FIXTURE');

const HAVE_CLONE_FIXTURE_PRE_058 = fs.existsSync(CLONE_FIXTURE_PRE_058);
const CLONE_FIXTURE_PRE_058_SKIP = HAVE_CLONE_FIXTURE_PRE_058
  ? false
  : skipReason('pre-058 clone fixture', CLONE_FIXTURE_PRE_058, 'SA_CLONE_FIXTURE_PRE058');

module.exports = {
  BASE_DIR,
  CLONE_PROFILE_DIR,
  HAVE_CLONE_PROFILE_DIR,
  CLONE_PROFILE_DIR_SKIP,
  CLONE_DB,
  HAVE_CLONE_DB,
  CLONE_DB_SKIP,
  CLONE_FIXTURE,
  HAVE_CLONE_FIXTURE,
  CLONE_FIXTURE_SKIP,
  CLONE_FIXTURE_PRE_058,
  HAVE_CLONE_FIXTURE_PRE_058,
  CLONE_FIXTURE_PRE_058_SKIP,
};
