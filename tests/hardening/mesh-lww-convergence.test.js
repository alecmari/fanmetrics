'use strict';

// Track B2 — mesh LWW convergence and idempotency laws.
// Pinned DEEP-001: locally-authored row with NULL clock must NOT be clobbered by echo.
//
// RETIRED 2026-08-28. The module this file tested, electron/mesh/merge.js,
// was deleted by commit 19162217 "fix(sync-rebuild): excise the legacy mesh
// engine (FU-SY-4)" (2026-08-09) along with the rest of electron/mesh/** —
// the zero-knowledge mesh relay was retired outright (project deleted
// 2026-07-09, see supabase/legacy-mesh-migrations/LEGACY-FROZEN.md) in favor
// of the team-platform sync path. That commit's message explicitly retires
// the sibling top-level test (tests/mesh-merge.test.js) and the LWW
// existence-wins arbitration it pinned (SYNC-4), but this hardening-suite
// copy lived in a different directory and was not swept at the time — this
// stub closes that gap rather than leaving a broken require in the suite.
//
// The convergence/idempotency guarantee is NOT lost: the live team-platform
// sync path is now covered by:
//   - tests/two-instance-dual-writer.test.js — full push/pull dual-writer
//     matrix against the real platform-migration RPCs, including redelivery
//     (same op_id) answered from the cloud's receipt rather than re-applied.
//   - tests/sync-envelope-dedup-key.test.js — dedup_key derivation (Option A)
//     that gives every observation its natural idempotency key.
//   - tests/comment-observations-projection.test.js,
//     tests/post-metric-observations-projection.test.js,
//     tests/scrape-observations-projection.test.js — append-only observation
//     projection/dedup on the write side.
// The new model sidesteps mutable per-row LWW merge entirely: observations
// are append-only and keyed by dedup_key, so there is no clock-comparison
// arbitration left to pin here.
//
// No successor test is required to restate DEEP-001 specifically: the NULL-
// clock-clobber failure mode was a property of mutable LWW merge state, which
// no longer exists in the live sync path.

const test = require('node:test');

test('RETIRED: mesh LWW convergence (electron/mesh/merge.js deleted by FU-SY-4, commit 19162217)', { skip: true }, () => {});
