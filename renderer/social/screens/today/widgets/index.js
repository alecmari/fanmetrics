// screens/today/widgets/index.js — THE BARREL. Originally 26 templates, 25 visible + 1
// hidden migration placeholder (U-20; now 21 — see TEMPLATE_COUNT; the count is proved by
// TODAY-REFINED.html:4473's `Object.keys(WIDGETS)`).
//
// IMPORT ORDER IS THE REGISTRY ORDER, and the registry order is the artifact's
// own (TODAY-REFINED.html:2846-4465). It is what the tray's category derivation
// and the "N templates" count read, so it is not incidental.
//
// SIDE-EFFECT IMPORTS ONLY — each module calls `registerWidget()` once at
// import and exports nothing. That is what makes the seam disjoint: U-21…U-25
// each replace only their own five or six files, and no unit ever edits this
// barrel or another batch's module.
//
// A STATIC ESM IMPORT OF A MISSING FILE BREAKS BOOT, which is the whole reason
// all 26 exist from U-20 onward. Every file whose body has not landed carries
// the literal token PLACEHOLDER and renders U-09's typed-absent state — never a
// fake widget, never a blank card.
//
//   grep -l PLACEHOLDER renderer/social/screens/today/widgets/*.js
//
// is the dawn check: every file that answers is a parked template batch.

// ── U-21 · Findings (5) ─────────────────────────────────────────────────────
import './milestones.js';
import './quiet-gainers.js';

// ── U-22 · Health / Team / Actions (5) ─────────────────────────────────────
import './saved-investigations.js';
import './tasks.js';

// ── U-23 · Catalog (5) ──────────────────────────────────────────────────────
import './streaming-snapshot.js';
import './pinned-release.js';
import './top-movers.js';

// ── U-24 · Accounts / charts (5) ───────────────────────────────────────────
import './account-card.js';
import './metric-chart.js';
import './goal-tracker.js';
import './countdown.js';

// ── U-25 · Social / pins (6) ────────────────────────────────────────────────
import './latest-posts.js';
import './pinned-post.js';
import './explore-pin.js';
import './unsupported-widget.js';

// ── 2026-09-27 optimize-16 widgets · the three designed kinds (S/M/L) ──────
import './streams.js';
import './release.js';
import './posts.js';

// ── 2026-09-27 optimize-16 widgets-7 · the remaining four owner-approved
// kinds (Metric, Goal, Tasks absorbs the old id in place, Saved answer) ────
import './metric.js';
import './goal.js';
import './saved-answer.js';

// ── 1.9 Plan D · Today desk tiles (single-instance templates) ──────────────
import './desk-streams.js';
import './desk-capture.js';
import './desk-needs.js';
import './desk-coverage.js';
import './desk-changed.js';
import './desk-unusual.js';
import './desk-next.js';
import './desk-since.js';

import { hideTemplatesExcept } from '../board.js';

// The declared count, asserted at import so a dropped import line is a loud
// failure at boot rather than a silently shorter tray. 26 is the register's
// number and the `Object.keys` proof's number; CONTRADICTION-4 in the port map
// records the one survey headline that says 24 and why it is a mis-count of its
// own table.
// 2026-09-27 optimize-16 widgets: 26 → 29 (streams, release, posts) → 32
// (metric, goal, saved-answer).
// 2026-09-30 optimize-16 cleanup: 32 → 21 — the eleven owner-cut widgets
// (Alerts, Signals, Digest, Collectors, Devices, Runbooks, Movement, Follower
// mix, Head-to-head, Matchup, Geography) were deleted; migration.js strips any
// stored instance.
// 1.9 Plan D Today Task 4: 21 → 22 (desk-streams); Task 5: → 23 (desk-capture);
// Task 6: → 24 (desk-needs); Task 7: → 25 (desk-coverage); Task 8: → 26
// (desk-changed); Task 9: → 27 (desk-unusual); Task 10: → 28 (desk-next);
// Task 11: → 29 (desk-since).
export const TEMPLATE_COUNT = 29;

// ── 2026-09-27 optimize-16 widgets-7 · THE SEVEN-KIND GALLERY ──────────────
// Owner-approved system = exactly 7 kinds: Metric, Streams, Release, Posts,
// Goal, Tasks, Saved answer (.sa-work/recovered/mocks/today/NOTES.md
// "Widgets"). Every other template STAYS REGISTERED — an existing board can
// still hold one and it still fully renders; migration.js additionally
// RENAMES the four that had no v3 kind of their own (metric-chart,
// goal-tracker, explore-pin, saved-investigations) onto the kind that
// absorbs them. `hideTemplatesExcept` only narrows what the dock tray offers
// for a NEW placement (`visibleTpls()`/`canAdd()`) via its own `galleryHidden`
// flag — deliberately not the `hidden` flag `migrateLegacyBoard`'s "unknown
// template" guard reads, so a placed instance of a non-7-kind template is
// never mistaken for one that no longer exists (see board.js
// `hideTemplatesExcept`'s own header for why the two flags must stay apart).
hideTemplatesExcept([
  'metric', 'streams', 'release', 'posts', 'goal', 'tasks', 'saved-answer',
  // 1.9 Plan D: the desk tiles are addable from the dock as they land.
  'desk-streams', 'desk-capture', 'desk-needs', 'desk-coverage', 'desk-changed', 'desk-unusual', 'desk-next', 'desk-since',
]);
