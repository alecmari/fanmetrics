'use strict';

// tests/v5-design-gate.test.js — TASK D (OVERNIGHT-SHELL-REDESIGN, unit 0).
//
// The overnight V5 redesign run (docs/v5-redesign/OVERNIGHT-SHELL-REDESIGN/
// KICKOFF.md §2 "hard laws") needs its banned-pattern rules enforced
// MECHANICALLY, not by prose adherence, because `npm test` is the gate every
// unit must pass before it's allowed to commit. This file is that gate.
//
// House style: node:test + node:assert/strict + fs/path, CJS — matches
// tests/screen-ctx-contract.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// SCOPE MANIFEST
//
// The repo is ~108k lines of renderer, almost all of it pre-V5 code the
// overnight campaign has NOT touched yet. If the checks below ran against the
// whole tree they would fire thousands of times on code nobody asked this
// campaign to fix, and the gate would be useless noise from minute one.
// Instead every check runs ONLY against the path prefixes listed here — the
// files/directories the campaign has already migrated to the V5 system.
//
// Units 1..10 of the overnight run (see KICKOFF.md §5) each APPEND their own
// newly-migrated paths to this array as they land. Entries are NEVER
// removed — once a path is in scope it must stay green forever; the gate
// only ever grows stricter as the campaign proceeds, never looser. A prefix
// may name either a directory (trailing slash — every file anywhere under it
// is in scope) or a single file (no trailing slash).
//
// Seeded (unit 0) with exactly the golden Today screen + the unit-0
// promotions named in KICKOFF.md §4.2/§4.5:
const SCOPE_MANIFEST = [
  'renderer/social/screens/today/',
  'renderer/social/components/section-grammar.js',
  'renderer/social/styles/07-section-grammar.css',
  'renderer/social/styles/06-platform-hues.css',
  // unit 1 (shell/topbar, TASK 1B): the new topbar shell CSS. Manually
  // verified clean against every check below before adding.
  'renderer/social/styles/02-shell-topbar.css',
  // 2026-09-24 optimize-16 U16: the sidebar partial (primary navigation),
  // authored against every check below from its first line.
  'renderer/social/styles/03-sidebar.css',
  // unit 1 (shell/topbar, TASK 1D): the topbar markup module itself
  // (renderShell/NAV_ITEMS/renderRouteButton/renderArtistSwitch/etc.).
  // Verified clean by hand before adding: no inline on<word>= attributes
  // (check 4), no "Green Door" string (check 8), and it imports escapeHtml at
  // its own top (check 9) — the CSS-only checks (1/2/3/5/6/7) don't apply to
  // a .js file at all.
  'renderer/social/layout/shell.js',
  // unit 2 (Timeline, TASK 2A/2B — the flagship screen) USED TO list its
  // migrated screen directory (view.js/handlers.js/index.js/month-view.js)
  // plus `renderer/social/styles/20-timeline.css` here.
  //
  // RESTORED (B4) — and the law it was the "ONE documented exception" to is
  // whole again. These two entries were physically removed from this array
  // because the alternative at the time was leaving them to be skipped in
  // silence by collectScopedFiles, which is worse. That is no longer the
  // alternative: SCOPE_TOMBSTONES (below) is the honest mechanism the removal
  // was reaching for, so the prefixes come back and the ruling that killed
  // them is recorded there instead of as an absence. The original note is kept
  // verbatim below because it is the ruling.
  'renderer/social/screens/timeline/',
  'renderer/social/styles/20-timeline.css',
  //
  // U-91 (W4, ruling C-1 + RUL-07) — was the ONE documented exception to
  // this manifest's own "entries are never removed" law above. That law
  // guards against silently SHRINKING the enforcement surface while a path
  // still exists on disk; it was never written to cover a path whose surface
  // has been deliberately KILLED. RUL-07 kills Timeline from the IA outright
  // (not hidden, not deferred — "does not return without a new ruling"), and
  // the same commit deletes `renderer/social/screens/timeline/` and
  // `renderer/social/styles/20-timeline.css` from disk entirely (its calendar
  // surface is legitimately rehomed into Content via `CONTENT-CALENDAR.html`,
  // which is a Content path, not a Timeline one). `collectScopedFiles()`
  // below already tolerates a missing prefix by skipping it silently, so
  // leaving the two dead entries in place would not turn this gate red — it
  // would just leave the manifest asserting scope over files that cannot
  // exist again without a fresh ruling. Removing them is the honest record:
  // the U03-PIN-TABLE gate-6 edit this unit's brief names explicitly. (The
  // route Connections was promoted into is already in scope in its own
  // right — see the unit 8 TASK 8-CONNECTIONS entry further down — so this
  // is a straight removal, not a like-for-like swap.)
  // unit 3 (Music, TASK 3-SHELL/CATALOG/PITCHDESK/RELEASE): the whole Music
  // screen directory (shell/subbar + catalog/pitching/release sub-views +
  // catalog-cards.js/war-room-view.js/comparable-overlay-view.js) plus its
  // four style partials. Music's own builders each hand-verified their owned
  // files clean against every check below before this addition (see the
  // per-task reports in docs/v5-redesign/OVERNIGHT-SHELL-REDESIGN/PROGRESS.md);
  // the CSS partials are listed explicitly (not implied by the directory
  // entry above) because they live under styles/, not under screens/music/.
  'renderer/social/screens/music/',
  'renderer/social/styles/20-music.css',
  'renderer/social/styles/20-discography.css',
  'renderer/social/styles/20-release-detail.css',
  'renderer/social/styles/20-playlisting.css',
  // unit 4 (Content, TASK 4-JS/4-CSS): the whole Content screen directory
  // (view.js recompositor + library/comments-view.js/post/post-extras.js sub-
  // views) plus its three style partials. The 4-JS/4-CSS builders each
  // hand-verified their owned files clean against every check below before
  // this addition (see the per-task reports in docs/v5-redesign/
  // OVERNIGHT-SHELL-REDESIGN/PROGRESS.md); the CSS partials are listed
  // explicitly (not implied by the directory entry above) because they live
  // under styles/, not under screens/content/. Only `20-content.css` matches
  // check 6's `styles/20-<screenName>.css` naming derivation (screenName
  // 'content') — it carries 0 Fraunces selectors by design; the dossier's own
  // ONE authorized Fraunces anchor (`.pd-anchor`) lives in `20-post-detail.css`
  // instead, which checks 1/2/3/5/7/8/9 (added by this SAME manifest entry)
  // DO scan, just not check 6's one-anchor-per-screen derivation (that check
  // only fires off a screens/<name>/ directory entry, and there is no
  // 'post-detail'/'posts' directory entry here — Content is one screen with
  // three sub-views, not three screens).
  'renderer/social/screens/content/',
  'renderer/social/styles/20-content.css',
  'renderer/social/styles/20-posts.css',
  'renderer/social/styles/20-post-detail.css',
  // unit 5 (Audience, TASK 5-AUDIENCE): the whole Audience screen directory
  // (view.js/handlers.js/index.js) plus its own style partial. The matrix's
  // internal table/row/cell markup was left byte-for-byte unchanged (pinned
  // separately by tests/audience-a11y-matrix-structure.test.js's own ARIA
  // ancestry walk); only the outer card shells moved to the shared
  // section-grammar. Hand-verified clean against every check below before
  // this addition (no raw hex, no transition:all, no hover-lift, no inline
  // on*=, radii discipline, one Fraunces max — actually zero, Audience is a
  // data grid not a narrative surface, no banned motion tokens, no "Green
  // Door", escapeHtml imported everywhere an HTML template literal needs it).
  'renderer/social/screens/audience/',
  'renderer/social/styles/20-audience.css',
  // unit 5 (Audience, TASK 5-TESTS): 'renderer/social/adapters/
  // audience-activity-adapter.js' used to have its own explicit entry here
  // (checks 4/8/9 scanning a lone .js file outside a screens/<name>/ entry).
  // S9 U7's fossil sweep DELETED the file — grep-verified zero real
  // production importers anywhere in renderer/social (only comment
  // references remained, all stale), so its manifest entry is removed with
  // it rather than left dangling on a nonexistent path.
  // unit 6 (Explore, TASK 6-MAIN): the whole Explore screen directory. S9 · U1
  // (excision) deleted five of the files this entry used to enumerate —
  // hub.js, chart-metrics.js, series-model.js, compare-view.js and
  // compare-handlers.js — per docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3;
  // their genuinely-shared exports live on in the directory's own
  // series-catalog.js and chart-axis.js, which this same prefix covers, so the
  // scope this entry asserts did not shrink. The historical note reads:
  // (view.js/handlers.js/index.js/hub.js — the files that unit's builder
  // owned — plus chart-metrics.js/marker-link.js/series-model.js/
  // compare-view.js/compare-handlers.js, which that unit did NOT touch but
  // which were hand-verified clean against checks 4/8/9 before this addition:
  // zero inline on<word>= attributes, zero "Green Door" strings, zero
  // HTML-shaped template literals in the untouched data-only files, and
  // compare-view.js already imports escapeHtml for its own 39 uses) plus its
  // own style partial. `20-trends.css` is deliberately NOT added — TASK
  // 6-MAIN's own audit found it a mix of genuinely dead selectors (reported
  // for the unit-10 sweep) and selectors still live for OTHER, not-yet- or
  // already-migrated screens (Music/Data/filter-bar/Content/Timeline) that
  // this unit does not own; only its one Explore-exclusive live rule
  // migrated out to 20-explore.css (see that file's header comment and
  // 20-trends.css's own status note).
  'renderer/social/screens/explore/',
  'renderer/social/styles/20-explore.css',
  // S9 · U5 (Compare segment): the segment's own style partial. Hand-verified
  // clean against every check below before this addition: 0 raw hex, 0
  // `transition: all`, 0 hover-lift, 0 banned motion tokens, 0 Fraunces
  // selectors (the screen's ONE display-face anchor stays `.xf-headline` in
  // 22-explore-fam.css), every border-radius on a `--radius-*` token, and —
  // deliberately — ZERO raw-px font-size and ZERO raw-px padding/margin/gap,
  // so neither the type ratchet (14b) nor the spacing ratchet (16) moves by
  // admitting it. The segment's JS lives under `screens/explore/compare/**`
  // and is already covered by the directory entry above.
  'renderer/social/styles/22-explore-cmp.css',
  // unit 6 (Explore, TASK 6-COMPARE): the Compare canvas-mode's own style
  // partial (compare-view.js itself is already covered by the
  // 'renderer/social/screens/explore/' directory entry above). Hand-verified
  // clean per TASK 6-COMPARE's report before this addition: 0 raw hex, 0
  // `transition: all`, 0 `var(--lift-`/`var(--ease-spring`, 0 Fraunces
  // selectors, radii on the canonical 4 tokens only — re-confirmed by this
  // same gate run (checks 1/2/3/5/6/7 now scan it for the first time).
  'renderer/social/styles/20-compare.css',
  // S9 · U1 (excision): the Compare canvas partial above is DELETED — see its
  // SCOPE_TOMBSTONES entry. `21-compare-primitives.css` is its live successor
  // (the three `cmp-*` chip/card primitives Music's war room and Roster's
  // comparison still emit, lifted verbatim, plus `.btn-accent-text` rescued
  // from the deleted 20-dashboard.css) and is admitted to scope in its own
  // right so those rules keep being scanned by every check below.
  'renderer/social/styles/21-compare-primitives.css',
  // unit 7 (Data, TASKS 7-SHELL/7-COLLECT/7-SYNC/7-EXPORT/7-HEALTH/7-DEVICES):
  // the whole Data screen directory (view.js/index.js/handlers.js
  // recompositor + the sections/{collect,sync,export,health,devices}.js thin
  // wrappers + the reused scrapers/sync/export/health/team sub-view
  // directories) plus its six style partials. Each of the six TASK 7-*
  // builders hand-verified their own owned files clean against every check
  // below before this addition (0 raw hex, 0 `transition: all`, 0
  // hover-lift, 0 inline on<word>=, radii on the canonical 4 tokens, no
  // banned motion tokens, 0 "Green Door" string, escapeHtml imported/verified
  // everywhere a hostile string reaches a template literal — see the
  // per-task reports in docs/v5-redesign/OVERNIGHT-SHELL-REDESIGN/
  // PROGRESS.md) — re-confirmed by this same gate run (checks 1/2/3/5/6/7
  // now scan these files for the first time). `20-data.css` is the shell's
  // own partial (check 6 derives it from the 'data' screen-dir entry above
  // by naming convention) and carries the one sanctioned coverage-heat-strip
  // legend gradient (a continuous data scale WITH a visible legend, per the
  // hard law) plus the Honest Gap hatch — not decoration.
  'renderer/social/screens/data/',
  'renderer/social/styles/20-data.css',
  'renderer/social/styles/20-scrapers.css',
  'renderer/social/styles/20-sync.css',
  'renderer/social/styles/20-export.css',
  'renderer/social/styles/20-health.css',
  'renderer/social/styles/20-team.css',
  // unit 8 (Settings + Admin, TASK 8-ADMIN): the Admin fleet-console screen
  // directory (view.js/handlers.js/adapter.js/index.js) plus its own style
  // partial. Hand-verified clean against every check below before this
  // addition (0 raw hex, 0 `transition: all`, 0 hover-lift, 0 inline
  // on<word>=, radii on the canonical 4 tokens only, 0 banned motion tokens,
  // 0 "Green Door" string, escapeHtml imported and used on every device
  // name/version/diag string) — re-confirmed by this same gate run (checks
  // 1/2/3/5/6/7 now scan these files for the first time). Zero Fraunces by
  // design (a read-only fleet console, not a narrative surface) — check 6's
  // `styles/20-admin.css` derivation confirms 0 anchors, well under the max 1.
  'renderer/social/screens/admin/',
  'renderer/social/styles/20-admin.css',
  // unit 8 (Settings + Admin, TASK 8-SETTINGS): the whole Settings screen
  // directory (index.js/handlers.js/appearance.js/appearance-vars.js/
  // organization.js/personas.js/workspace.js — UNIT-8 REDO deleted
  // scraping.js and export-sync.js outright, their controls merged into the
  // Data screen's Collect/Export sections, already covered by the
  // 'renderer/social/screens/data/' entry above) plus
  // its own style partial. `views/settings-shell.js` is listed explicitly
  // (not implied by the directory entry above) because it lives under
  // views/, not under screens/settings/ — mirrors unit 1's identical
  // `layout/shell.js` entry for the same reason. Hand-verified clean against
  // every check below before this addition: 0 raw hex, 0 `transition: all`,
  // 0 hover-lift, 0 inline on<word>=, radii on the canonical 4 tokens only,
  // 0 banned motion tokens, 0 "Green Door" string, escapeHtml imported/
  // verified everywhere a hostile string (org/member/artist/persona name,
  // avatar path, accent, device/platform name) reaches a template literal —
  // re-confirmed by this same gate run (checks 1/2/3/5/6/7/8/9 now scan these
  // files for the first time). `20-settings.css` carries the one Fraunces
  // mention as a COMMENT only (explaining why `.card-title` was replaced by
  // `.persona-card-title`) — check 6's selector-body regex does not match a
  // stripped-comment string, so the screen's real Fraunces-anchor count is 0.
  'renderer/social/screens/settings/',
  'renderer/social/styles/20-settings.css',
  'renderer/social/views/settings-shell.js',
  // unit 8 (Settings + Admin, TASK 8-CONNECTIONS): the Connections screen
  // directory (view.js/handlers.js) plus its own style partial. Hand-verified
  // clean against every check below before this addition: 0 raw hex, 0
  // `transition: all`, 0 hover-lift, 0 inline on<word>= attributes, radii on
  // the canonical 4 tokens only (a header-comment mention of the legacy
  // `--radius-sm` alias lives inside a stripped `/* */` block, not a live
  // declaration), 0 banned motion tokens, 0 "Green Door" string (the one prior
  // occurrence, a header comment in view.js, was reworded to state the brand
  // law without the literal substring), and escapeHtml imported/used on every
  // DB-sourced string (platform/service name, tone, freshness, meta) that
  // reaches a template literal — re-confirmed by this same gate run (checks
  // 1/2/3/5/6/7/8/9 now scan these files for the first time). Zero Fraunces —
  // check 6's `styles/20-connections.css` derivation confirms 0 anchors (a
  // credential-card ledger, not a narrative surface).
  'renderer/social/screens/connections/',
  'renderer/social/styles/20-connections.css',
  // ─────────────────────────────────────────────────────────────────────────
  // W-FIXWAVE (f) GATE HARDENING — the wave's own widening.
  //
  // Every renderer file the fix wave touched that is not already reachable
  // above, PLUS the chart-kit siblings the wave's core_kit cluster owned but
  // did not need to edit (unit 6's precedent for admitting hand-verified
  // untouched neighbours). Each entry below was verified by RUNNING checks
  // 1-12 against it before it was added — the widening probe's offender list
  // is recorded in PROGRESS; every path here came back with zero offenders,
  // and the paths that did NOT are listed in the BLOCKED note that follows,
  // with the exact check and line that blocks them.
  //
  // Adapters (checks 4/8/9/11/12 apply; they emit no CSS). Originally five —
  // the wave's own edits: Today's mover/attribution/first-run work,
  // Timeline's overlay work, Explore's compare work, Audience,
  // comment-intel. 'renderer/social/adapters/timeline-adapter.js' is
  // REMOVED from this entry at S9 U7 (fossil sweep): the file was deleted —
  // a byte-for-byte re-export shim over components/time-scope.js plus
  // orphaned lane/impact/lead-lag/month logic with zero real renderer
  // importer (grep-verified; its claimed callers were stale comments).
  // 2026-09-24 optimize-16 C2: removed cases for adapters/audience-adapter.js (deleted runtime orphan)
  'renderer/social/adapters/comment-intel-adapter.js',
  'renderer/social/adapters/explore-adapter.js',
  'renderer/social/adapters/today-adapter.js',
  // The chart kit. `chart-lines.js` is deliberately ABSENT — see BLOCKED.
  // chart-core/chart-grids were not edited by the wave but are the same kit
  // and verified clean, so they go in scope with their siblings; chart-trace.js
  // is new in this wave (The Trace: Level/Movement/Evidence).
  'renderer/social/components/chart-core.js',
  'renderer/social/components/chart-grids.js',
  'renderer/social/components/chart-hover.js',
  'renderer/social/components/chart-lanes.js',
  'renderer/social/components/chart-trace.js',
  'renderer/social/components/charts.js',
  'renderer/social/components/scope-brush.js',
  // The shared formatting/util layer every screen imports (escapeHtml's own
  // home — check 9 recognises it via fileDefinesEscapeHtml).
  'renderer/social/lib.js',
  // Roster (non-route surface): the wave deleted its `stagger-list` grid
  // wrapper, which is precisely what check 11 now enforces. `20-roster.css`
  // exists and is picked up by check 6's naming derivation.
  'renderer/social/screens/roster/',
  // The chart style partial — the wave's biggest CSS deletion (the sa-shimmer
  // keyframe + the .chart-skeleton sweep + the bars/donut shimmer variants)
  // and the file check 10 exists to keep clean.
  'renderer/social/styles/10-charts.css',
  // The status rail — `sa-status-shimmer` deleted, the ring spinner (the one
  // allowlisted loop) kept.
  'renderer/social/styles/95-status-rail.css',
  // Theme tokens/runtime.
  'renderer/social/theme.js',
  // ── unit 9 (Roster · Journal panel · Meeting Mode · onboarding/login) ─────
  // `renderer/social/screens/roster/` is already in scope above (the fix
  // wave added it) — unit 9's V5 re-derivation of that screen therefore had
  // to stay green against every check as it landed, and did.
  //
  // Each entry below was hand-verified against checks 1-12 BEFORE being
  // added, per this manifest's own convention, and no check was touched to
  // admit any of them:
  //   • screens/journal/ (adapter/handlers/index/view) — .js only, so checks
  //     1/2/3/5/6/7/10 (CSS) do not apply. view.js imports escapeHtml and
  //     escapes every authored string it renders (note titles/bodies, comment
  //     authors/bodies, @mentions, anchor labels, scope keys) — check 9. No
  //     inline on*= (check 4), no "Green Door" (check 8), no stagger index
  //     (check 11), no second y-scale (check 12).
  //   • screens/meeting/ — same shape; the layer composes the SAME report
  //     body screens/data/export/ already builds rather than authoring a
  //     second one, so it introduces no new chart code for check 12 to see.
  //   • screens/onboarding/ (index/adapter/view/login) — the login form is
  //     inert markup with no credential read; checks 4/8/9/11/12 apply and
  //     pass.
  //   • core/dev-switch.js — a pure reader (query string + localStorage). It
  //     emits no HTML at all, so check 9's template-literal heuristic has
  //     nothing to flag, and it names no color, radius or animation.
  //   • the three new style partials. 30-journal.css / 30-meeting-mode.css
  //     are scanned by checks 1/2/3/5/7/8/10/11 but NOT by check 6, whose
  //     per-screen Fraunces budget is derived by naming convention from
  //     `styles/20-<screen>.css` — so Meeting Mode's one-anchor budget is
  //     enforced by tests/meeting-mode.test.js instead, and the Journal
  //     panel's by tests/journal-panel.test.js. `20-onboarding.css` DOES
  //     match check 6's derivation (screen name 'onboarding').
  'renderer/social/screens/journal/',
  'renderer/social/screens/meeting/',
  'renderer/social/screens/onboarding/',
  'renderer/social/core/dev-switch.js',
  'renderer/social/styles/30-journal.css',
  'renderer/social/styles/30-meeting-mode.css',
  'renderer/social/styles/20-onboarding.css',
  //
  // ── BLOCKED, and why (each is a real violation, none introduced by this
  //    wave — all four predate it; verified with `git show HEAD:<path>`).
  //    They are NOT in the manifest because the manifest is all-or-nothing per
  //    file and none of the checks may be weakened to admit them. Same
  //    treatment 00-base.css has had since unit 0.
  //
  //  • (RESOLVED 2026-07-25, U10 banned-audit B3 — see the admissions block at
  //    the end of this manifest) renderer/social/components/chart-lines.js used
  //    to be blocked on check 12: it built and drew a second y-scale and routed
  //    series onto it. The fix wave's plan split the deletion in two — core_kit
  //    removes the `right` primitive, content removes the only call site — and
  //    for a while only the call-site half had landed. Both halves have landed
  //    now, so the file is IN the manifest.
  //  • renderer/social/styles/05-signal.css — check 10 (line 116,
  //    `animation: sig-dot-pulse 2.4s ease-in-out infinite` on
  //    `.sig-pill.live::before`) and check 5 (line 314,
  //    `border-radius: 0 2px 2px 0` on the active nav bar). The wave's motion
  //    cluster deleted this file's `sig-breath` loop but deliberately KEPT the
  //    live-dot pulse; whether a pulsing dot gated on a genuinely-running
  //    scrape is "an indeterminate busy indicator" (digest §Loading rule) or
  //    "breathing" (digest §Motion hard limits) is an OWNER call, not a gate
  //    author's, so the allowlist stays closed and the file stays out.
  //  • renderer/social/styles/20-goals.css — check 5 (line 130,
  //    `border-radius: 1px` on the 2px goal tick, self-documented as
  //    deliberate sub-token micro-geometry). Radii law is 6/10/12/999 only.
  //  • (RESOLVED 2026-07-24, U10-09 — the file is now IN the manifest, listed
  //    below) renderer/social/styles/00-base.css used to be blocked on checks 2
  //    (9× `transition: all`), 3 (`.scard:hover` and `.kpi-card:hover` lift),
  //    5 (~200 raw px radii) and 10 (boot-slide / cmPulse /
  //    cmProgressIndeterminate / eq-bounce). Checks 2/3/5 were FIXED; check 10
  //    was closed by allowlisting the loops — three on the exemption's merits
  //    and, per the 2026-07-25 owner ruling, `cmPulse` as a still-open judgment
  //    call. No check was weakened. Full account at the manifest entry below.
  //  • renderer/social/styles/25-shell-motion.css — check 10 (line 37,
  //    the same `sig-dot-pulse` loop as 05-signal.css). Untouched by the wave;
  //    blocked for the same open owner question.
  //
  // ── unit 10 (U10-08, platform-color reconciliation) ──────────────────────
  // The new single-source platform table. `styles/06-platform-hues.css` (the
  // CSS half of the same table) has been in scope since unit 0; this is its
  // JS mirror, so it belongs in scope with it. Hand-verified against every
  // check before this addition: it is a .js file, so the CSS-only checks
  // (1/2/3/5/6/7/10) do not apply; it emits no HTML at all (no inline `on*=`
  // for check 4, and check 9's template-literal heuristic has nothing to
  // flag — its only template literals build `var(--pf-…)` / `var(--chart-N)`
  // strings), carries no "Green Door" string (check 8), no stagger index
  // (check 11) and no second y-scale (check 12). Its VALUES are additionally
  // pinned to the stylesheet by
  // tests/platform-palette-single-source.test.js.
  'renderer/social/platform-palette.js',
  //
  // ── unit 10 (U10-09, 2026-07-24): THE TOKEN SUBSTRATE ────────────────────
  // `styles/00-base.css` has been the gate's largest blind spot since unit 0:
  // it defines the tokens every scoped partial consumes, so a violation here
  // is a violation everywhere, yet it sat outside the manifest for the whole
  // campaign. It was BLOCKED on four checks; unit 10 fixed all four rather
  // than weakening any of them:
  //   check 2  — 9× `transition: all var(--dur)` on .pill/.seg button/.chip/
  //              .toggle/.cal-chip/.plat-toggle/.as-item/.transport-card/
  //              .shared-card → replaced with the explicit property list each
  //              one actually animates (background-color/border-color/color/
  //              box-shadow/opacity), plus `transform var(--dur-micro)
  //              var(--ease-spring-press)` on the four that have a sanctioned
  //              :active press-scale, so the press still settles on release.
  //   check 3  — `.scard:hover` and `.kpi-card:hover` hover-lift → the
  //              `translateY(-2px)` is gone; the hover affordance is now a
  //              pure elevation change with no displacement.
  //   check 5  — 145 raw-px `border-radius` declarations → all mapped onto the
  //              ratified 6/10/12/999 ramp (1-7px→control, 8-10px→region,
  //              11-18px→overlay, 20px+→round). The migration log is in
  //              <scratchpad>/phase2/logs/u10-radius-applied.txt; the corner
  //              radius genuinely changes on a handful of sites (14/16/18px→
  //              12px, 20px→pill) and those are called out for the pixel gate.
  //   check 10 — boot-slide / cmProgressIndeterminate / eq-bounce were
  //              admitted to the loop allowlist as real indeterminate busy
  //              indicators (see its definition below). A fourth loop,
  //              `cmPulse`, is allowlisted on a DIFFERENT basis: U10-09
  //              proposed deleting it, that deletion was never committed, and
  //              OWNER RULING 2026-07-25 (Q-FW-5) keeps it — and 05-signal.css's
  //              `sig-dot-pulse` — ALIVE as still-open judgment calls. See the
  //              allowlist definition for why the two kinds are not the same.
  // `renderer/social/theme.js` was added by the fix wave and is re-verified
  // after unit 10's token edits: it is a .js file, so the CSS-only checks
  // (1/2/3/5/6/7/10) never applied to it; it emits no HTML (nothing for
  // checks 4/9), carries no "Green Door" string (check 8), no stagger index
  // (check 11) and no second y-scale (check 12). Its handful of raw color
  // literals sit in JS string values, which check 1 scans only in .css files —
  // stated here explicitly so a future reader does not mistake the pass for an
  // oversight.
  'renderer/social/styles/00-base.css',
  // The rest of the substrate + the two partials unit 10 itself reorganised.
  // Each was run against all 12 checks before being listed here, and each was
  // already clean except where noted:
  //   00-skins.css / 01-fonts.css — clean as found; they are pure token/skin
  //     and @font-face declarations, and they belong in scope with 00-base.css
  //     for the same reason: a violation in the substrate is a violation in
  //     every screen that consumes it.
  //   21-controls-rail.css — created by unit 10 (U10-07b) as the rehome for
  //     the shared rail-control family; authored clean.
  //   10-charts.css — the chart component language, and now the owner of the
  //     small-multiples family unit 10 moved out of the 20-trends.css fossil;
  //     clean as found.
  //   12-dropdown.css — clean after one fix: a raw `border-radius: 3px` on the
  //     menu scrollbar thumb became `var(--radius-control)` (visually identical
  //     — a 6px-wide thumb clamps the radius to 3px either way).
  'renderer/social/styles/00-skins.css',
  'renderer/social/styles/01-fonts.css',
  'renderer/social/styles/21-controls-rail.css',
  'renderer/social/styles/10-charts.css',
  'renderer/social/styles/12-dropdown.css',
  //
  // ── ADMITTED 2026-07-25 (unit 10 banned-audit remediation) ────────────────
  // Two files that were BLOCKED above are now in scope, because the violation
  // that blocked each one was deleted rather than allowlisted. Neither check
  // was weakened; both files were re-run against all 12 checks before listing.
  //
  //   10-skeleton.css — was blocked on check 10, line 23: `animation: sk-pulse
  //     1.2s ease-in-out infinite alternate` on `.sk-block`, an opacity
  //     0.45↔0.85 breathe on every route-loading skeleton. It was recorded as
  //     an owner call (an indeterminate wait for real work, but a breathing
  //     loop is the shape §Motion hard limits bans, and the rule's own comment
  //     called it "shimmer"). OWNER RULING 2026-07-25 applied the ratified
  //     static-skeleton law: the animation AND the keyframe are deleted, so
  //     the file now carries zero @keyframes. Nothing else in it ever failed.
  //   chart-lines.js — was blocked on check 12: the dormant dual-axis
  //     primitive (the `right` option, its `Yr` mapper, the right-hand tick
  //     column, and the per-series routing branch). All four are deleted
  //     (banned-audit B3 / Q-FW-9), and the two tests that pinned the
  //     capability — tests/charts-linechart.test.js's dual-axis case and
  //     tests/charts-contract.test.js's C-08 — are inverted to pin its
  //     ABSENCE. It is a .js file, so the CSS-only checks (1/2/3/5/6/7/10) do
  //     not apply; it emits no inline `on*=` (check 4), escapes every
  //     interpolated leaf via escapeHtml (check 9), carries no "Green Door"
  //     string (check 8) and no animation-delay at all (check 11).
  'renderer/social/styles/10-skeleton.css',
  'renderer/social/components/chart-lines.js',
  //
  // ── ADMITTED 2026-07-26 (playfulness / interactivity pass) ────────────────
  //   26-press-family.css — new partial, authored clean and in scope from its
  //     first commit. It carries the `control.press` Compression gesture for
  //     the ~70 screen-authored controls the shared kit never reached. Every
  //     declaration is a var(--…) (checks 1/5/7 have nothing to find), it
  //     declares no `transition: all` (check 2), no :hover rule at all let
  //     alone a lifting one (check 3), no @keyframes and no `infinite`
  //     (check 10), and no animation-delay (check 11).
  'renderer/social/styles/26-press-family.css',
  //
  // ── ADMITTED (U4.1b mechanical sweep) ─────────────────────────────────────
  // Pre-registered by U4.1a's TYPE_EXCEPTIONS rows above (.sn-nodemap .sn-ns /
  // .sn-nodemap .sn-nt) as "not yet in SCOPE_MANIFEST" — this unit
  // hand-verified it against every check before adding, per this manifest's
  // own convention: 0 raw hex, 0 `transition: all`, 0 raw border-radius at
  // all, 0 banned motion tokens, 0 "Green Door", 0 @keyframes/`infinite`, 0
  // animation-delay, 0 sub-floor or sub-11 raw-px font-size (verified against
  // findRawPxFontSizes directly, not just grep). Its two node-map glyph sizes
  // (.sn-nodemap .sn-ns / .sn-nt) are the two svg-axis-caption exception rows
  // above.
  'renderer/social/styles/22-settings-b.css',
  //
  // ── ADMITTED (U4.2 · F-16 workbench grammar) ──────────────────────────────
  //   08-workbench.css — new partial, authored clean and in scope from its
  //     first commit. It is a property-declaration layer (the shared evidence-
  //     rail measure, its >=1600px clamp, the inter-pane gutter and the rail's
  //     inner gutter) plus the three declared route exceptions. Verified
  //     against every check before listing: 0 raw hex (check 1 — it declares
  //     no color at all), 0 `transition: all` (2), no :hover rule (3), no
  //     border-radius (5), it is not a `styles/20-<screen>.css` file so
  //     check 6's Fraunces derivation does not reach it and it declares no
  //     font-family regardless, 0 banned motion tokens (7), 0 "Green Door" (8),
  //     0 @keyframes / `infinite` (10), 0 animation-delay (11), 0 font-size
  //     (14), 0 transition/animation value at all (15) and 0 raw-px
  //     padding/margin/gap declarations (16 — its two px literals are the
  //     VALUES of custom properties, which is the whole point of the file:
  //     they are declared once here instead of typed six times in route
  //     partials, and a custom-property name is not a spacing property).
  'renderer/social/styles/08-workbench.css',
  //
  // ── CHECKED, NOT ADMITTED (U4.1b) ──────────────────────────────────────────
  // renderer/social/styles/05-provenance.css — check 5 (radii discipline) has
  // NO mechanism for glyph geometry: checkRadiusValue only accepts a radius
  // token, 0, 50%, or inherit, and this file's `.prov-glyph.manual` (line 123,
  // `border-radius: 1.5px`) and `.prov-glyph.imported::before` (line 136,
  // `border-radius: 1px`) are deliberate sub-token corner-softening on ~10px
  // shape glyphs (a filled square and a rotated-square diamond), not a
  // radius decision the 6/10/12/999 ramp can express — the same shape of
  // finding as the already-BLOCKED 20-goals.css 1px tick above. Per this
  // unit's brief, check 5 is not weakened to admit it; the file stays out.
  //
  // renderer/social/styles/22-explore-aud.css — its own TYPE_EXCEPTIONS row
  // above (.xa-axl) only covers ONE site; a direct findRawPxFontSizes() run
  // (not grep) surfaced four more sub-9.5px sites U4.1b did NOT pre-verify
  // before drafting this entry: `.xa-gauge` (8.5px) and `.xa-dchip`/
  // `.xa-gseg > span` (9px / 8.5px, the latter set inside a colored gauge
  // SEGMENT of unknown live width) plus `.xa-reg` (9px, uppercase — a kicker
  // candidate). U4.1b left them out rather than guessing, and deferred them to
  // a pass with the live Explore/Audience screen open.
  //
  // WAVE-4 LIVE-QA (bug 6) — THAT PASS HAPPENED. ALL FOUR ARE RESOLVED, each
  // by measured role rather than by one blanket rung:
  //   `.xa-gauge`      8.5px -> --fs-kicker (9.5px). It prints the literal
  //                    uppercase "28-DAY GAUGE" (screens/explore/audience.js
  //                    :589) — an uppercase LABEL, so the kicker rung, not the
  //                    11px fact rung U4.1b guessed at.
  //   `.xa-reg`        9px -> --fs-kicker. It declares `text-transform:
  //                    uppercase` in its own rule: a kicker by construction.
  //   `.xa-dchip`      9px -> --fs-meta (11px). This one IS a fact (the 90-day
  //                    change and its percentage), so it takes B301's value
  //                    rung. Its `.xa-frow` track widened 114px -> 132px to
  //                    hold the 22% growth (worst string "NO 90D BASELINE" =
  //                    ~122px at 11px mono), the row grid's auto-fill minimum
  //                    rose 300px -> 320px so the name track's narrowest case
  //                    is unchanged, and the chip now clips rather than
  //                    overflowing.
  //   `.xa-gseg>span`  8.5px -> --fs-kicker. The uppercased gender label + its
  //                    share, painted inside a percentage-width bar segment —
  //                    an uppercase label. The overflow risk U4.1b correctly
  //                    refused to guess at is answered at the EMIT SITE, not
  //                    in CSS: audience.js:653 raised its paint gate from
  //                    "segment holds >13% of the bar" to ">16%", the same
  //                    9.5/8.5 ratio plus margin, so the larger type is
  //                    offered strictly LESS often. The legend under the bar
  //                    states every share in full, so withholding an
  //                    in-segment label loses no datum.
  //
  // THE FILE STILL STAYS OUT, and for a different reason than before. Admitting
  // it was tried and measured: it carries 24 further raw-px font-size
  // declarations (census 106 -> 130) and 31 raw-px spacing declarations
  // (census 938 -> 969), all of them pre-existing and none of them touched by
  // this bug. Admitting would mean raising two RATCHET ceilings — instruments
  // whose entire contract is that they only ever fall — by 55 declarations
  // this pass did not audit. That is weakening a gate to swallow a file, so
  // the file is annotated here instead. Its four sites are fixed on their own
  // merits and its `.xa-axl` exception row above stays pre-registered. What
  // remains before admission is a type-and-spacing pass over the file's other
  // 55 raw-px declarations, not another look at these four.
];

module.exports = { SCOPE_MANIFEST };

// ---------------------------------------------------------------------------
// Shared scanning helpers

function relPath(absFile) {
  return path.relative(ROOT, absFile).split(path.sep).join('/');
}

function lineAt(content, index) {
  // 1-indexed line number of `index` within `content`.
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content[i] === '\n') line++;
  }
  return line;
}

function walkDir(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkDir(full, out);
    else if (entry.isFile()) out.push(full);
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   SCOPE TOMBSTONES — the manifest is allowed to SHRINK only out loud.

   `collectScopedFiles` used to skip a missing prefix silently. That is a
   defect in a gate whose entire value is "once a path is in scope it stays
   green forever": deleting a tree quietly narrowed the enforcement surface,
   and the gate went on reporting the same confident green over less and less
   ground. Seven prefixes were being skipped this way.

   The manifest's own law ("entries are NEVER removed") is kept. What is added
   is the other half it was missing: a prefix that is gone from disk must be
   DECLARED gone, with the ruling that killed it. Anything else — a rename, an
   accidental delete, a move nobody recorded — now fails the gate loudly
   instead of shrinking it quietly.

   Each row: the manifest prefix, and the ruling that deleted the tree.
   ═══════════════════════════════════════════════════════════════════════════ */
const SCOPE_TOMBSTONES = {
  'renderer/social/adapters/comment-intel-adapter.js':
    '2026-09-30 optimize-16 W3 cleanup: the comment-intel adapter was only imported by the '
    + 'unreachable Content comments view (screens/content/comments-view.js), itself deleted by '
    + 'the reachability audit; no route, handler or data-action reached it.',
  // 2026-09-30 optimize-16 cleanup: the four compatibility stubs left in
  // screens/meeting/ had no importer (app.js and screens/index.js stopped
  // importing the path; screens/index.js registers Present directly), so the
  // directory was deleted.
  'renderer/social/screens/meeting/':
    '2026-09-30 optimize-16 cleanup: the last four COMPATIBILITY STUBS of the retired Meeting '
    + 'Mode were unreachable (no import, no route, no data-action) and were deleted; Present '
    + '(screens/present/**) registers itself from screens/index.js.',
  'renderer/social/styles/30-meeting-mode.css':
    '2026-09-25 optimize-16 w2b2 (u28): deleted with screens/meeting/**; the Present stage '
    + 'is styled by styles/30-present.css (no glass, no backdrop blur).',
  'renderer/social/screens/timeline/':
    'RUL-07 / U-91 (W4, ruling C-1). Timeline is KILLED from the IA — not hidden, '
    + 'not deferred; its calendar surface is rehomed into Content. The prefix is '
    + 'retained here rather than deleted so the removal stays on the record.',
  'renderer/social/styles/20-timeline.css':
    'RUL-07 / U-91 (W4, ruling C-1) — Timeline is killed from the IA; this partial was '
    + 'deleted in the same commit as screens/timeline/ and has no surviving consumer.',
  'renderer/social/screens/audience/':
    'G3 — Audience is deleted outright; Explore (screens/explore/**) carries the '
    + 'audience surface and is in scope in its own right.',
  'renderer/social/styles/20-audience.css':
    'G3 — deleted in the same commit as screens/audience/; the audience surface it styled '
    + 'now lives in Explore, whose own partials are in scope.',
  'renderer/social/screens/admin/':
    'U4.3 / U1.1b — the admin tree was unreachable and is now retired with its route; '
    + 'Settings › Organization carries what survived.',
  'renderer/social/styles/20-admin.css':
    'U4.3 / U1.1b — deleted in the same commit as screens/admin/; what survived the admin '
    + 'tree is styled by the Settings partials, which are in scope.',
  'renderer/social/styles/20-data.css':
    "U1.1 (audit F-00) — 'data' is a RETIRED ROUTE; the choke point sends it to the "
    + 'fallback and the partial went with the screens.',
  'renderer/social/styles/20-scrapers.css':
    'Retired with the Data section — collection is driven from Settings and the run rail.',
  'renderer/social/styles/20-health.css':
    'S1-U4 — health stopped being its own surface and became a section; its partial '
    + 'went with the standalone screen.',
  'renderer/social/styles/20-compare.css':
    'S9 · U1 (docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3) — the blended Compare canvas '
    + '(screens/explore/compare-view.js + compare-handlers.js) is DELETED; the capability '
    + 'returns as a fresh §2.6 Compare segment, not as this code. The three cmp-* primitives '
    + 'that outlived it (.cmp-card/.cmp-chip/.cmp-toggle, still emitted by Music\'s war room '
    + 'and Roster\'s comparison) were lifted verbatim into styles/21-compare-primitives.css, '
    + 'which is in scope in its own right.',
  'renderer/social/components/chart-lanes.js':
    '1.9 Plan A (R12, part 2): eventLanes() had no caller outside its own tests and the '
    + 'charts.js re-export; the lanes strip and that re-export were deleted together.',
};

// Every real file currently reachable through SCOPE_MANIFEST, optionally
// filtered to an extension. A prefix that is missing from disk is a HARD ERROR
// unless it carries a SCOPE_TOMBSTONES ruling — see that table's header for
// why silent skipping was the wrong default.
function collectScopedFiles(ext) {
  const files = [];
  const undeclared = [];
  for (const prefix of SCOPE_MANIFEST) {
    const abs = path.join(ROOT, prefix);
    if (!fs.existsSync(abs)) {
      if (!Object.prototype.hasOwnProperty.call(SCOPE_TOMBSTONES, prefix)) undeclared.push(prefix);
      continue;
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) walkDir(abs, files);
    else if (stat.isFile()) files.push(abs);
  }
  if (undeclared.length) {
    throw new Error(
      'SCOPE_MANIFEST names paths that do not exist and are not tombstoned:\n  '
      + undeclared.join('\n  ')
      + '\n\nThe manifest may not shrink silently. Either restore the path, or add a '
      + 'SCOPE_TOMBSTONES entry naming the ruling that deleted it.',
    );
  }
  const unique = Array.from(new Set(files));
  return ext ? unique.filter((f) => f.endsWith(ext)) : unique;
}

/* EVERY style partial the bundle is built from — all 78, not the 35 the
   manifest happens to name. Checks that police a HARD FLOOR (type size,
   motion duration) apply to what the user actually sees, and what the user
   actually sees is the built bundle. See the ADMITTED-set ratchets at checks
   14 and 15 for how the two populations are kept apart. */
const STYLES_DIR = path.join(ROOT, 'renderer', 'social', 'styles');
function collectAllStylePartials() {
  return fs.readdirSync(STYLES_DIR)
    .filter((f) => f.endsWith('.css'))
    .sort()
    .map((f) => path.join(STYLES_DIR, f));
}

/* The partials that are NOT in SCOPE_MANIFEST. These are the "newly admitted"
   population: held to a census-ceiling (`<=`) ratchet rather than to zero, because
   driving them to zero is a sweep of its own and pretending otherwise would be
   the same dishonesty this unit is fixing. */
function collectAdmittedStylePartials() {
  const scoped = new Set(collectScopedFiles('.css'));
  return collectAllStylePartials().filter((f) => !scoped.has(f));
}

// Blanks out the contents of /* ... */ comments (keeping newlines, so line
// numbers computed against the result still line up with the source file) —
// used so checks 1/2/3/5/7 never fire on a color/token/etc mentioned inside
// documentation prose in a CSS comment.
function stripCssComments(content) {
  return content.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

test('SCOPE_MANIFEST is a non-empty array of path-prefix strings', () => {
  assert.ok(Array.isArray(SCOPE_MANIFEST));
  assert.ok(SCOPE_MANIFEST.length > 0);
  for (const entry of SCOPE_MANIFEST) assert.strictEqual(typeof entry, 'string');
});

// ---------------------------------------------------------------------------
// 1. No raw hex colors in scoped .css files (comments excluded).

test('1. no raw hex colors in scoped .css files', () => {
  const HEX_RE = /#[0-9a-fA-F]{3,8}\b/g;
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    const raw = fs.readFileSync(file, 'utf8');
    const stripped = stripCssComments(raw);
    let m;
    HEX_RE.lastIndex = 0;
    while ((m = HEX_RE.exec(stripped))) {
      offenders.push(
        `${relPath(file)}:${lineAt(stripped, m.index)} — raw hex color '${m[0]}' `
        + `(use var(--…) or color-mix()/oklch(from …) over a token instead)`,
      );
    }
  }
  assert.deepEqual(offenders, [], `raw hex colors found in scoped CSS:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 2. No `transition: all` / `transition:all` in scoped .css.

test('2. no `transition: all` in scoped .css files', () => {
  const RE = /transition\s*:\s*all\b/gi;
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    const raw = fs.readFileSync(file, 'utf8');
    const stripped = stripCssComments(raw);
    let m;
    RE.lastIndex = 0;
    while ((m = RE.exec(stripped))) {
      offenders.push(`${relPath(file)}:${lineAt(stripped, m.index)} — banned 'transition: all' (name the properties explicitly)`);
    }
  }
  assert.deepEqual(offenders, [], `'transition: all' found in scoped CSS:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 3. No hover-lift: a rule whose selector contains :hover and whose body
//    contains a negative translateY().
//
// Rule blocks are found with a flat selector{body} regex. This deliberately
// does NOT track brace nesting depth, which means an @media (...) { ... }
// wrapper's own outer braces are skipped over and only the innermost
// selector/body pairs inside it are matched — exactly the granularity this
// check needs, since it only cares about individual hover rules regardless
// of which media query wraps them. It would misbehave on genuine multi-level
// CSS nesting (a selector nested inside another selector's braces), which
// this codebase's flat, @media-wrapped-only style partials don't use.

test('3. no hover-lift (:hover rule with a negative translateY() in its body)', () => {
  const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    const raw = fs.readFileSync(file, 'utf8');
    const stripped = stripCssComments(raw);
    let m;
    RULE_RE.lastIndex = 0;
    while ((m = RULE_RE.exec(stripped))) {
      const selector = m[1];
      const body = m[2];
      if (selector.includes(':hover') && /translateY\(\s*-/.test(body)) {
        offenders.push(
          `${relPath(file)}:${lineAt(stripped, m.index)} — hover-lift banned: `
          + `selector '${selector.trim()}' has a negative translateY() in its body`,
        );
      }
    }
  }
  assert.deepEqual(offenders, [], `hover-lift rules found:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 4. No inline event handlers in scoped .js: no ` on<word>=` inside emitted
//    HTML strings (onclick=, onchange=, onerror=, …).
//
// The distinguishing signature of the banned HTML-attribute form is: a space
// immediately before the `on<word>`, then `=`, then immediately a quote
// character. A legitimate JS property assignment like `img.onerror = fn`
// never matches — the character right before `onerror` is `.`, not a space,
// and the character right after `=` is a space/identifier, not a quote.

test('4. no inline on<word>= event-handler attributes in scoped .js HTML strings', () => {
  const RE = /\son[a-zA-Z]+\s*=\s*["']/g;
  const offenders = [];
  for (const file of collectScopedFiles('.js')) {
    const raw = fs.readFileSync(file, 'utf8');
    let m;
    RE.lastIndex = 0;
    while ((m = RE.exec(raw))) {
      offenders.push(`${relPath(file)}:${lineAt(raw, m.index)} — inline event-handler attribute '${m[0].trim()}' (use delegated data-action instead)`);
    }
  }
  assert.deepEqual(offenders, [], `inline event-handler attributes found:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 5. Radii discipline: border-radius may only use the canonical tokens
//    (--radius-control/-region/-overlay/-round), 0, 50%, or inherit. A raw px
//    (or any other raw unit) fails.
//
//    UNIT 10 (U10-04, 2026-07-24): the six legacy aliases
//    (--radius-xs/-sm/--radius/-lg/-md/-pill) were listed here as
//    "allowed until unit 10". Unit 10 migrated all 201 live consumers to the
//    canonical names and deleted the alias definitions from
//    `styles/00-base.css` and `theme.js`, so the allowance is removed —
//    a legacy name is now a hard failure and cannot creep back in. This is
//    the gate growing STRICTER, which is the only direction it may move.

//    release-18 (controls unit): --r-inner joins the set. It is not a new
//    corner value but the concentric DERIVATION of the canonical ones
//    (max(outer − pad, --r-min), declared once in 00-base.css and pinned
//    container→child by tests/r18-design-tokens.test.js), so the gate admits
//    no raw value it did not already admit.
//    Fix round 1: admission is CONDITIONAL. Outside a container that declares
//    --r-outer/--pad, --r-inner falls to the 4px --r-min floor — a raw 4px
//    corner by another name. So test 5 admits var(--r-inner) only on a rule
//    whose selector is a pinned container→child pair in
//    tests/r18-design-tokens.test.js (read from that file's PAIRS table, one
//    source of truth); any other use is an offender here too.
//    1.9 F1 (Plan B, Task 3): the quad is retired and every use now reads its
//    successor, so the set is the successors' names (same 6/10/12/999 values):
//    radius-control -> r-sm, radius-region -> r-md, radius-overlay -> r-lg,
//    radius-round -> r-pill. The retired names are now a hard failure here.
const ALLOWED_RADIUS_VARS = new Set([
  'r-sm', 'r-md', 'r-lg', 'r-pill', 'r-inner',
]);
const R_INNER_PAIRS = (() => {
  const src = fs.readFileSync(path.join(__dirname, 'r18-design-tokens.test.js'), 'utf8');
  const table = src.slice(src.indexOf('const PAIRS = ['), src.indexOf('];', src.indexOf('const PAIRS = [')));
  const pairs = new Set();
  for (const m of table.matchAll(/\[\s*'([^']+)',\s*'(?:[^'\\]|\\.)*',\s*'((?:[^'\\]|\\.)*)'\s*\]/g)) pairs.add(`${m[1]}|${m[2]}`);
  return pairs;
})();
// The selector of the rule whose block contains offset `idx` (the last
// line of a grouped selector list, as r18-design-tokens reads it).
function selectorAt(css, idx) {
  const open = css.lastIndexOf('{', idx);
  const start = Math.max(css.lastIndexOf('}', open), css.lastIndexOf('{', open - 1)) + 1;
  return css.slice(start, open).trim().split('\n').pop().trim();
}

// Returns null if `rawValue` (the text between `border-radius:` and its
// terminator) is fully compliant, else a human-readable reason it isn't.
//
// TASK 4-TESTS (overnight-shell unit 4): strips a trailing `!important`
// BEFORE tokenizing — found via Content's `20-post-detail.css:157`
// (`border-radius: 0 !important`, overriding `ui.cover()`'s inline styles so
// the initials placeholder tile fills its button exactly; `0` is already an
// explicitly-allowed literal). `!important` is a CSS specificity modifier,
// not a radius VALUE, so the naive whitespace-split was misclassifying it as
// a disallowed raw token and flagging an otherwise fully-compliant `0` — an
// accuracy fix (this check's own stated scope is radius VALUES), not a
// weakening: every other raw-unit case (e.g. `12px !important`) still fails
// on the real `12px` token exactly as before.
function checkRadiusValue(rawValue) {
  const VAR_RE = /var\(\s*--([\w-]+)\s*(?:,[^()]*)?\)/g;
  let badVar = null;
  const withoutVars = rawValue.replace(VAR_RE, (whole, varName) => {
    if (!ALLOWED_RADIUS_VARS.has(varName)) badVar = varName;
    return ' ';
  });
  if (badVar) return `disallowed radius token 'var(--${badVar})'`;
  const remainder = withoutVars.trim().replace(/\s*!important\s*$/i, '');
  if (remainder === '') return null;
  for (const tok of remainder.split(/\s+/)) {
    if (tok === '0' || tok === '50%' || tok === 'inherit') continue;
    return `raw radius value '${tok}' (must be a radius token, 0, 50%, or inherit)`;
  }
  return null;
}

test('5b. --r-inner is admitted only on a pinned container/child pair (fix round 1)', () => {
  assert.ok(R_INNER_PAIRS.size >= 20, `PAIRS table parsed from r18-design-tokens (${R_INNER_PAIRS.size} entries)`);
  assert.ok(R_INNER_PAIRS.has('00-base.css|.seg button'));
  assert.ok(R_INNER_PAIRS.has('00-base.css|.segmented .seg'));
  // the repro: an uncontained element reading --r-inner
  const css = '.stray-card { padding: 8px; border-radius: var(--r-inner); }';
  const sel = selectorAt(css, css.indexOf('border-radius'));
  assert.equal(sel, '.stray-card');
  assert.equal(R_INNER_PAIRS.has(`00-base.css|${sel}`), false, 'an unpinned selector is not admitted');
});

test('5. radii discipline in scoped .css files', () => {
  const DECL_RE = /border-radius\s*:\s*([^;}]+)[;}]/g;
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    const raw = fs.readFileSync(file, 'utf8');
    const stripped = stripCssComments(raw);
    let m;
    DECL_RE.lastIndex = 0;
    while ((m = DECL_RE.exec(stripped))) {
      let reason = checkRadiusValue(m[1]);
      if (!reason && /var\(\s*--r-inner\b/.test(m[1])) {
        const sel = selectorAt(stripped, m.index);
        if (!R_INNER_PAIRS.has(`${path.basename(file)}|${sel}`)) {
          reason = `var(--r-inner) on '${sel}', which is not a pinned container/child pair (tests/r18-design-tokens.test.js PAIRS) — without a container it is a raw 4px corner`;
        }
      }
      if (reason) {
        offenders.push(`${relPath(file)}:${lineAt(stripped, m.index)} — ${reason} in 'border-radius: ${m[1].trim()}'`);
      }
    }
  }
  assert.deepEqual(offenders, [], `radii discipline violations found:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 6. At most ONE Fraunces anchor per screen.
//
// Heuristic (documented per brief): rather than cross-referencing CSS
// selectors against every class name a screen's .js emits, this asserts the
// simpler, robust proxy — within a scoped screen directory's OWN style
// partial (styles/20-<screen>.css, derived by naming convention from the
// screen directory's folder name), at most one selector may set
// `font-family: var(--font-display)`. That partial is consulted here
// specifically for this check even when it isn't itself a SCOPE_MANIFEST
// entry, since a screen directory being in scope implies its authored anchor
// styling lives in that conventionally-named partial.

test('6. at most one Fraunces anchor per screen (styles/20-<screen>.css selector count)', () => {
  const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
  const ANCHOR_RE = /font-family\s*:\s*var\(\s*--font-display\s*\)/;
  const offenders = [];
  for (const entry of SCOPE_MANIFEST) {
    const dirMatch = entry.match(/^renderer\/social\/screens\/([\w-]+)\/$/);
    if (!dirMatch) continue;
    const screenName = dirMatch[1];
    const cssRel = `renderer/social/styles/20-${screenName}.css`;
    const cssAbs = path.join(ROOT, cssRel);
    if (!fs.existsSync(cssAbs)) continue; // partial not created yet — tolerate
    const raw = fs.readFileSync(cssAbs, 'utf8');
    const stripped = stripCssComments(raw);
    const anchorSelectors = [];
    let m;
    RULE_RE.lastIndex = 0;
    while ((m = RULE_RE.exec(stripped))) {
      if (ANCHOR_RE.test(m[2])) anchorSelectors.push(m[1].trim());
    }
    if (anchorSelectors.length > 1) {
      offenders.push(
        `${cssRel} — screen '${screenName}' declares ${anchorSelectors.length} Fraunces anchors `
        + `(selectors: ${anchorSelectors.join(', ')}), max 1 allowed`,
      );
    }
  }
  assert.deepEqual(offenders, [], `multiple Fraunces anchors found:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 7. No banned motion tokens in scoped .css.

test('7. no banned motion tokens (--lift-sm/-md, --ease-spring, --ease-spring-pop) in scoped .css', () => {
  // Match BOTH `var(--token)` and `var(--token, <fallback>)`. The fallback form
  // is the dangerous one: it does not invalidate the declaration, it silently
  // renders the inline fallback — so a deleted bounce token keeps animating with
  // a hardcoded bounce curve. Unit 0 shipped exactly that in 95-toast.css /
  // 95-status-rail.css and a `var(--ease-spring)`-with-closing-paren check walked
  // right past it. The token name must be followed by `)` or `,`.
  const bannedRe = /var\(\s*--(?:lift-(?:sm|md)|ease-spring|ease-spring-pop)\s*[,)]/g;
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    const raw = fs.readFileSync(file, 'utf8');
    const stripped = stripCssComments(raw);
    let m;
    bannedRe.lastIndex = 0;
    while ((m = bannedRe.exec(stripped)) !== null) {
      offenders.push(`${relPath(file)}:${lineAt(stripped, m.index)} — banned motion token '${m[0]}'`);
    }
  }
  assert.deepEqual(offenders, [], `banned motion tokens found:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 8. No "Green Door" string in any scoped file (brand law).

test('8. no "Green Door" string in any scoped file', () => {
  const NEEDLE = 'Green Door';
  const offenders = [];
  for (const file of collectScopedFiles()) {
    const raw = fs.readFileSync(file, 'utf8');
    let from = 0;
    let idx;
    while ((idx = raw.indexOf(NEEDLE, from)) !== -1) {
      offenders.push(`${relPath(file)}:${lineAt(raw, idx)} — "Green Door" brand string found (product brand is "Fanmetrics"; org identity only, never product chrome)`);
      from = idx + NEEDLE.length;
    }
  }
  assert.deepEqual(offenders, [], `"Green Door" string found in scoped files:\n${offenders.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 9. escapeHtml discipline (WARN-style heuristic).
//
// LIMITATION (documented honestly, per brief): this cannot know whether a
// given ${…} interpolation is actually untrusted/user/scraped data — that
// requires real data-flow analysis this regex-based check doesn't attempt.
// It only fails on the narrow, high-confidence signal that a file builds an
// HTML-shaped template literal (contains both '<' and '${') anywhere AND
// never imports escapeHtml AND doesn't itself define escapeHtml (e.g.
// lib.js, the one file allowed to be the canonical implementation). A file
// that only ever interpolates already-safe literals (numbers, fixed enum
// strings) will still be flagged — that's a false positive to eyeball, not a
// hard failure of the file's actual safety. Template-literal detection is
// itself a simple backtick-pair regex, not a real JS parser, so nested
// template literals containing a backtick inside their own ${…} expression
// are not perfectly handled — acceptable for a heuristic gate.

function fileImportsEscapeHtml(content) {
  const importBlocks = content.match(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g) || [];
  return importBlocks.some((blk) => /\bescapeHtml\b/.test(blk));
}

function fileDefinesEscapeHtml(content) {
  return /\bfunction\s+escapeHtml\s*\(/.test(content) || /\bconst\s+escapeHtml\s*=/.test(content);
}

// W-FIXWAVE (f) ACCURACY FIX (same class as check 5's `!important` fix — this
// check's stated scope is HTML-SHAPED literals, and a `<` that cannot open a
// tag never made one): a bare `<` is a comparison operator far more often than
// a tag, so markup detection now requires the `<` to be followed by a letter,
// `/` or `!` — i.e. `<div`, `</span`, `<!--`. Found via
// adapters/explore-adapter.js:933, `` `${rounded < 0 ? '−' : '+'}${…}` `` — a
// pure number formatter with no markup anywhere in the file, flagged solely on
// the `<` of a less-than. This is strictly a PRECISION gain: every tag-shaped
// literal (including `${'<b>' + x}`, where the `<` is followed by `b`) is still
// detected exactly as before, so no file that failed this check can start
// passing because of it.
function templateLiteralsWithInterpolatedHtml(content) {
  const TEMPLATE_RE = /`(?:[^`\\]|\\.)*`/g;
  const TAG_OPEN_RE = /<[A-Za-z/!]/;
  const hits = [];
  let m;
  while ((m = TEMPLATE_RE.exec(content))) {
    if (TAG_OPEN_RE.test(m[0]) && m[0].includes('${')) hits.push(m.index);
  }
  return hits;
}

// A file is a PURE HTML COMPOSITOR when EVERY interpolation inside its
// HTML-bearing template literals is a bare local identifier or a function call
// — e.g. `${cardsHtml}`, `${renderSection(x)}`, `${select('a', OPTS, v)}`.
// Such a file only splices together the OUTPUT of other render functions (whose
// own escaping is checked in their own scoped file); it never interpolates raw
// data at this layer, so it needs no escapeHtml import of its own. This makes
// check 9 MORE accurate, not weaker: an interpolation that reads DATA — a member
// access (`${vm.title}`, `${p.handle}`), an index, a raw literal concat, or any
// operator expression — is NOT a bare identifier/call and STILL fails the check,
// which is exactly where an unescaped raw string would enter. (music/view.js is
// the motivating case: a recompositor that renders no text of its own.)
function isPureHtmlCompositor(content) {
  const htmlHits = templateLiteralsWithInterpolatedHtml(content);
  if (htmlHits.length === 0) return false;
  const TEMPLATE_RE = /`(?:[^`\\]|\\.)*`/g;
  // A bare identifier, optionally followed by a single call whose arg list may
  // contain object/array literals and nested calls but no backtick.
  const SAFE_INTERP = /^[A-Za-z_$][\w$]*(?:\s*\([^`]*\))?$/;
  let m;
  TEMPLATE_RE.lastIndex = 0;
  while ((m = TEMPLATE_RE.exec(content))) {
    const lit = m[0];
      if (!(/<[A-Za-z/!]/.test(lit) && lit.includes('${'))) continue;
    // Extract each ${…} body, allowing ONE level of nested braces so a call
    // with an object/array argument (e.g. `${select('x', OPTS, v, {a:1})}`) is
    // captured and EVALUATED by SAFE_INTERP rather than silently skipped — a
    // skipped interpolation could hide a raw-data read. SAFE_INTERP still only
    // passes it as a bare id or `id(...)` call; a member access anywhere at the
    // top level (`${vm.title}`) fails regardless of braces.
    const INTERP_RE = /\$\{((?:[^{}]|\{[^{}]*\})*)\}/g;
    let i;
    while ((i = INTERP_RE.exec(lit))) {
      if (!SAFE_INTERP.test(i[1].trim())) return false;
    }
  }
  return true;
}

test('9. (heuristic) escapeHtml discipline — an HTML template literal with ${…} must come from a file that imports escapeHtml', () => {
  const offenders = [];
  for (const file of collectScopedFiles('.js')) {
    const content = fs.readFileSync(file, 'utf8');
    const hits = templateLiteralsWithInterpolatedHtml(content);
    if (hits.length === 0) continue;
    if (fileImportsEscapeHtml(content)) continue;
    if (fileDefinesEscapeHtml(content)) continue;
    if (isPureHtmlCompositor(content)) continue; // splices pre-rendered HTML only — no raw data at this layer
    offenders.push(
      `${relPath(file)}:${lineAt(content, hits[0])} — builds an HTML template literal with \${…} `
      + `interpolation but never imports escapeHtml (heuristic — verify by hand before treating as a hard bug)`,
    );
  }
  assert.deepEqual(offenders, [], `possible missing escapeHtml import found:\n${offenders.join('\n')}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// W-FIXWAVE (f) GATE HARDENING — checks 10/11/12.
//
// Checks 1-9 were written for unit 0 and enforce the palette/radii/escaping
// laws. They do NOT enforce the MOTION law or the CHART law, which is how the
// fix wave's whole first cluster of findings got through nine green checks:
// `sa-shimmer` swept three surfaces, `sig-breath` sat one class name away from
// shipping a 6s breathing loop, `.stagger-list` cascaded eight card entrances
// off an index ladder, and the post dossier drew Views and Likes on two
// independent y-scales in one plot. Every one of those is banned verbatim by
// KICKOFF.md §2 / GROUND-TRUTH-DIGEST §Motion+§Charts; none of them was
// mechanically detectable.
//
// Checks 10/11/12 close that. Each ships with a SELF-TEST that runs its
// detector against the VERBATIM pre-fix source the wave deleted (inlined as a
// fixture with its `git show HEAD:<path>` provenance cited, so the proof keeps
// working after the wave commits and HEAD stops being "pre-fix"). A check that
// cannot be shown to fire is not a gate, it is decoration.

// ---------------------------------------------------------------------------
// 10. No looping / continuous animation in scoped .css.
//
// LAW (GROUND-TRUTH-DIGEST §Motion, hard limits): "no mount stagger, shimmer,
// hover-lift, confetti, breathing, parallax". A looping animation is the
// mechanical signature of shimmer and breathing both — the sweep and the
// scale/opacity pulse differ only in which property they cycle.
//
// TWO detectors, because a deleted consumer is not a deleted pattern:
//   (a) a `@keyframes` NAME containing shimmer/breath is banned outright, even
//       with zero consumers — 05-signal.css's `sig-breath` had exactly zero
//       call sites and was still one `class="sig-rings breathe"` away from
//       shipping. Matching on the KEYFRAME NAME (never on a class name) is
//       deliberate: `.tl-impact-shimmer` in 20-timeline.css is a STATIC bar
//       (20-timeline.css:255 documents it as "a STATIC bar, not an animated
//       sweep") and must not be flagged for its name alone.
//   (b) any `animation`/`animation-iteration-count` declaration that never
//       ends — `infinite`, or an iteration count ≥ 2.
//
// THE ONE EXEMPTION (digest §Loading rule, verbatim: "determinate progress
// where measurable; indeterminate only during real unbounded work"): a busy
// indicator for genuinely unbounded work is sanctioned by the same law that
// bans decoration, and MUST loop — a spinner that stops is a lie about the
// work still running. The exemption is a closed allowlist of animation NAMES,
// asserted below to stay closed, so widening it is a visible, deliberate edit
// with a reviewer on it rather than a quiet regex tweak.

const ALLOWED_LOOPING_ANIMATION_NAMES = new Set([
  // The canonical ring spinner (`.spin` / `.sa-status-spin` / the Data screen's
  // scraper+sync+health run indicators). Four already-scoped partials consume
  // it — 20-health.css:67, 20-scrapers.css:262+409, 20-sync.css:216,
  // 95-status-rail.css:89 — every one of them on a surface that is waiting on
  // a real network/scrape round trip of unknown length.
  'spin',
  // ── UNIT 10 (U10-09, 2026-07-24) ────────────────────────────────────────
  // Admitting `styles/00-base.css` to SCOPE_MANIFEST surfaced three more
  // loops in it. Each was checked against the exemption's actual test — "is
  // there real, unbounded work running behind this?" — not against whether it
  // looks tasteful. All three are indeterminate progress for work of unknown
  // length, i.e. the same class as `spin`, and each is gated on a live state
  // rather than always-on decoration. (The third, cmProgressIndeterminate,
  // left with the post drawer in 1.9 Plan A; the two below remain.)
  //
  //   boot-slide  — `.boot-progress > span` (00-base.css:452), the app-boot
  //                 sweep. Emitted by app.js:822 only while the shell is
  //                 booting; there is no measurable percentage to show.
  //   eq-bounce   — `.eq-loader > i` (00-base.css:~5962), the 5-bar syncing
  //                 motif rendered by screens/data/scrapers/view.js:86 on
  //                 per-account rows that are actively scraping.
  //
  'boot-slide',
  'eq-bounce',
  // 1.9 Plan A: `cmProgressIndeterminate` and `cmPulse` left this set with the
  // unreachable post drawer — their only rules were `.post-drawer`-scoped.
  // ── B4/A2 (2026-08-23) ──────────────────────────────────────────────────
  // Admitted when check 15's scope grew to all 78 partials and surfaced it.
  // Tested against the exemption's real question — "is there unbounded work
  // running behind this?" — not against taste:
  //
  //   sig-dot-pulse — the live-capture dot (`.sig-pill.live::before` and, on
  //                   the same rule since the F-20 dedupe, the Activity
  //                   panel's `.activity-live-dot`). It is gated on `.live`,
  //                   which the shell sets only while a scrape is actually
  //                   running, and a scrape's length is exactly the unknown
  //                   this class exists for. Its 2.4s period must stay a
  //                   literal for the same reason `eq-bounce`'s does: the
  //                   pill's inline --sig-pulse-delay resumes the pulse at
  //                   the current wall-clock phase across the ~1/sec
  //                   re-render, and a period the Motion profile could
  //                   rewrite would put the phase arithmetic and the loop on
  //                   two different clocks.
  'sig-dot-pulse',
]);

// CSS-wide keywords that may appear in an `animation` shorthand and are
// therefore never the keyframe name.
const ANIMATION_SHORTHAND_KEYWORDS = new Set([
  'infinite', 'alternate', 'alternate-reverse', 'reverse', 'normal',
  'both', 'forwards', 'backwards', 'none', 'running', 'paused',
  'linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out',
  'step-start', 'step-end', 'initial', 'inherit', 'unset', 'revert',
  '!important',
]);

// Blank out functional notation — `var(--x, cubic-bezier(…))`, `steps(4, end)`
// — so an identifier INSIDE a function is never mistaken for the keyframe
// name. Runs to a fixed point because var() fallbacks nest.
function blankFunctions(value) {
  let prev = null;
  let out = value;
  while (out !== prev) {
    prev = out;
    out = out.replace(/[a-zA-Z-]+\([^()]*\)/g, (m) => ' '.repeat(m.length));
  }
  return out;
}

// First token of an `animation` shorthand (or `animation-name` value) that is
// neither a keyword, a time, nor a number → the keyframe name. null when the
// declaration names none (e.g. a bare `animation-iteration-count`).
function animationNameOf(value) {
  for (const tok of blankFunctions(value).split(/[\s,]+/).filter(Boolean)) {
    const t = tok.trim();
    if (!t) continue;
    if (ANIMATION_SHORTHAND_KEYWORDS.has(t.toLowerCase())) continue;
    if (/^-?[\d.]+m?s$/i.test(t)) continue;  // duration / delay
    if (/^-?[\d.]+$/.test(t)) continue;      // iteration count
    return t;
  }
  return null;
}

function iterationCountLoops(value) {
  const v = value.trim().replace(/\s*!important\s*$/i, '');
  if (/\binfinite\b/i.test(v)) return true;
  const n = Number(v);
  return Number.isFinite(n) && n >= 2;
}

// → [{ line, reason }] for `content` (a .css file's text).
function findLoopingAnimations(content) {
  const stripped = stripCssComments(content);
  const offenders = [];

  const KEYFRAME_RE = /@keyframes\s+([A-Za-z_][\w-]*)/g;
  let k;
  KEYFRAME_RE.lastIndex = 0;
  while ((k = KEYFRAME_RE.exec(stripped))) {
    if (/shimmer|breath/i.test(k[1])) {
      offenders.push({
        line: lineAt(stripped, k.index),
        reason: `banned keyframe '@keyframes ${k[1]}' — the motion law bans shimmer and breathing `
          + `outright; delete the keyframe, do not merely drop its consumer`,
      });
    }
  }

  // Flat selector{body} scan — same granularity note as check 3 (an @media
  // wrapper's outer braces are skipped, individual rules inside it are matched;
  // a @keyframes block's own step bodies match too but carry no `animation:`
  // declaration, so they contribute nothing).
  const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  RULE_RE.lastIndex = 0;
  while ((m = RULE_RE.exec(stripped))) {
    const selector = m[1].trim().replace(/\s+/g, ' ');
    const body = m[2];
    const decls = [];
    const SHORTHAND_RE = /(?:^|[;{\s])animation\s*:\s*([^;}]+)/g;
    let d;
    while ((d = SHORTHAND_RE.exec(body))) {
      if (/\binfinite\b/i.test(d[1])) {
        decls.push({ text: `animation: ${d[1].trim()}`, name: animationNameOf(d[1]) });
      }
    }
    const countMatch = /animation-iteration-count\s*:\s*([^;}]+)/.exec(body);
    if (countMatch && iterationCountLoops(countMatch[1])) {
      const nameMatch = /animation-name\s*:\s*([^;}]+)/.exec(body)
        || /(?:^|[;{\s])animation\s*:\s*([^;}]+)/.exec(body);
      decls.push({
        text: `animation-iteration-count: ${countMatch[1].trim()}`,
        name: nameMatch ? animationNameOf(nameMatch[1]) : null,
      });
    }
    for (const decl of decls) {
      if (decl.name && ALLOWED_LOOPING_ANIMATION_NAMES.has(decl.name)) continue;
      offenders.push({
        line: lineAt(stripped, m.index),
        reason: `looping animation '${decl.text}' on '${selector}' — a continuous/decorative `
          + `loop (shimmer, breathing, pulsing glow) is banned; the only sanctioned loop is an `
          + `indeterminate busy indicator for real unbounded work `
          + `(allowlist: ${[...ALLOWED_LOOPING_ANIMATION_NAMES].join(', ')})`,
      });
    }
  }
  return offenders;
}

test('10. no looping/continuous animation in scoped .css files', () => {
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    for (const o of findLoopingAnimations(fs.readFileSync(file, 'utf8'))) {
      offenders.push(`${relPath(file)}:${o.line} — ${o.reason}`);
    }
  }
  assert.deepEqual(offenders, [], `looping/continuous animations found:\n${offenders.join('\n')}`);
});

test('10. SELF-TEST — the looping detector fires on the exact pre-fix sources this wave deleted', () => {
  // (a) VERBATIM `git show HEAD:renderer/social/styles/10-charts.css` lines
  //     448-470 — the chart-skeleton shimmer sweep the core_kit cluster deleted.
  const PRE_FIX_CHART_SHIMMER = `
/* sa-shimmer — 1.2s linear infinite gradient sweep (§8.10). */
@keyframes sa-shimmer {
  from { background-position: -200% 0; }
  to   { background-position:  200% 0; }
}

.chart-skeleton::after {
  content: '';
  position: absolute;
  inset: 0;
  background-size: 200% 100%;
  animation: sa-shimmer 1.2s linear infinite;
}
`;
  const shimmer = findLoopingAnimations(PRE_FIX_CHART_SHIMMER);
  assert.ok(shimmer.some((o) => /@keyframes sa-shimmer/.test(o.reason)),
    'detector must flag the sa-shimmer KEYFRAME by name (a dropped consumer is not a deleted pattern)');
  assert.ok(shimmer.some((o) => /animation: sa-shimmer 1\.2s linear infinite/.test(o.reason)),
    'detector must flag the infinite sa-shimmer declaration on .chart-skeleton::after');

  // (b) VERBATIM `git show HEAD:renderer/social/styles/05-signal.css` lines
  //     195-200 — the named "breathing" loop the motion cluster deleted.
  const PRE_FIX_BREATHE = `
@keyframes sig-breath {
  0%, 100% { transform: scale(1); }
  50%       { transform: scale(1.03); }
}
.sig-rings.breathe {
  animation: sig-breath 6s ease-in-out infinite;
}
`;
  const breathe = findLoopingAnimations(PRE_FIX_BREATHE);
  assert.ok(breathe.some((o) => /@keyframes sig-breath/.test(o.reason)),
    'detector must flag the sig-breath keyframe by name');
  assert.ok(breathe.some((o) => /\.sig-rings\.breathe/.test(o.reason)),
    'detector must flag the 6s infinite breathing declaration');

  // (c) VERBATIM `git show HEAD:renderer/social/styles/00-base.css` lines
  //     3706-3720 — the breathing GLOW (a box-shadow ring pulsing forever
  //     behind the running-activity dot). Named neither shimmer nor breath, so
  //     only the infinite-declaration detector can catch it.
  const PRE_FIX_BREATHING_GLOW = `
.activity-pill.running .activity-pill-dot {
  background: var(--accent);
  box-shadow: 0 0 0 0 oklch(from var(--accent) l c h / 0.5);
  animation: activity-pulse 1.4s ease-in-out infinite;
}
@keyframes activity-pulse {
  0%   { box-shadow: 0 0 0 0 oklch(from var(--accent) l c h / 0.55); }
  70%  { box-shadow: 0 0 0 6px oklch(from var(--accent) l c h / 0); }
  100% { box-shadow: 0 0 0 0 oklch(from var(--accent) l c h / 0); }
}
`;
  const glow = findLoopingAnimations(PRE_FIX_BREATHING_GLOW);
  assert.ok(glow.some((o) => /activity-pulse 1\.4s ease-in-out infinite/.test(o.reason)),
    'detector must flag the infinite breathing-glow declaration');

  // (d) VERBATIM `git show HEAD:renderer/social/styles/95-status-rail.css`
  //     lines 116-124 — the indeterminate-fill shimmer, in its longhand-free
  //     shorthand form, PLUS the ring spinner three lines above it that must
  //     NOT be flagged. Same file, opposite verdicts: that contrast is the
  //     whole point of the allowlist.
  const PRE_FIX_STATUS_RAIL = `
.sa-status-spin {
  animation: spin 1s linear infinite;
}
.sa-status-bar.indeterminate .sa-status-bar-fill {
  width: 32%;
  animation: sa-status-shimmer 1.3s ease-in-out infinite;
}
@keyframes sa-status-shimmer {
  0%   { transform: translateX(-40%); }
  100% { transform: translateX(-40%); }
}
`;
  const rail = findLoopingAnimations(PRE_FIX_STATUS_RAIL);
  assert.ok(rail.some((o) => /sa-status-shimmer/.test(o.reason)), 'must flag the status-rail shimmer');
  assert.ok(!rail.some((o) => /'animation: spin 1s linear infinite'/.test(o.reason)),
    'must NOT flag the ring spinner — an indeterminate busy indicator for real unbounded work');

  // (e) iteration-count longhand and a var()-heavy shorthand are both parsed
  //     for their real keyframe name (a var() fallback must not be mistaken
  //     for one, and `spin` must survive the allowlist through both forms).
  assert.equal(
    findLoopingAnimations('.a { animation-name: sa-drift; animation-iteration-count: infinite; }').length, 1,
    'longhand iteration-count: infinite must be caught');
  assert.equal(
    findLoopingAnimations('.a { animation-name: spin; animation-iteration-count: infinite; }').length, 0,
    'the allowlist must apply through the longhand form too');
  assert.equal(
    findLoopingAnimations('.a { animation: spin 1s var(--ease-standard, cubic-bezier(0.4,0,0.2,1)) infinite; }').length, 0,
    'a var() fallback containing a function must not be misread as the keyframe name');
  assert.equal(
    findLoopingAnimations('.a { animation: drift 1s var(--ease-standard, cubic-bezier(0.4,0,0.2,1)) infinite; }').length, 1,
    '…and the same shorthand with a non-allowlisted name must still fire');
  assert.equal(findLoopingAnimations('.a { animation: viewin var(--dur-slow) var(--ease-enter) both; }').length, 0,
    'a one-shot entrance animation is not a loop and must not be flagged');
});

test('10. the looping-animation allowlist stays closed (indeterminate busy indicators only)', () => {
  // Widening this set silently re-legalises decoration. Pinning it makes any
  // addition a deliberate edit to THIS assertion, with a reviewer on it.
  // Unit 10 (U10-09) added the three 00-base.css indeterminate-progress loops
  // when that file entered SCOPE_MANIFEST. `cmPulse` was added on 2026-07-25 by
  // OWNER RULING (Q-FW-5). 1.9 Plan A removed `cmPulse` and
  // `cmProgressIndeterminate` with the unreachable post drawer (their only
  // rules), so the set is now four.
  // B4/A2 (2026-08-23) added `sig-dot-pulse` — the live-capture dot — when
  // check 15's scope grew to all 78 partials and surfaced it. On the
  // exemption's merits, not by ruling: it is gated on `.live`, which is set
  // only while a scrape is actually running, and a scrape's length is the
  // unknown this class is for.
  assert.deepEqual(
    [...ALLOWED_LOOPING_ANIMATION_NAMES].sort(),
    ['boot-slide', 'eq-bounce', 'sig-dot-pulse', 'spin']
  );
});

// ---------------------------------------------------------------------------
// 11. No mount stagger in scoped .css / .js.
//
// LAW (GROUND-TRUTH-DIGEST §Motion): "no mount stagger". The pre-fix primitive
// was `[data-nav="fresh"] .stagger-list > *:nth-child(N) { animation-delay:
// calc(var(--stagger-step) * N-1) }` × 8 + a cap rule, consumed by the Music
// catalog grid and the Roster grid.
//
// THREE detectors:
//   (a) the retired `.stagger-list` class token, in a CSS selector or in a JS
//       class attribute — the primitive is deleted, so any surviving mention
//       outside a comment is either a resurrection or dead markup that will
//       resurrect the moment someone re-adds the CSS.
//   (b) an INDEX LADDER: ≥2 rules in one file whose selector is keyed on
//       :nth-child()/:nth-of-type() and whose body sets a NON-NEGATIVE
//       animation-delay. Two is the threshold because one indexed delay is a
//       one-off, a cascade needs at least a second step. The non-negative
//       requirement is an accuracy rule, not a loophole: a NEGATIVE delay
//       (`.eq-loader > i:nth-child(2) { animation-delay: -0.52s }`) seeks INTO
//       an already-running loop to de-phase it — it delays nothing and cannot
//       stagger an entrance. (Such a loop is itself caught by check 10.)
//   (c) delay arithmetic off the stagger token — `calc(var(--stagger-step) * N)`
//       — which is a ladder even when the selector is not an :nth-child().
//
// NOT flagged: a single flat `animation-delay: var(--stagger-step)` on one
// element. One element cannot stagger against itself; that is an offset, not
// a cascade, and detecting it needs a judgement this regex cannot make.
//
// The example this note used to cite — 25-shell-motion.css's first-run glyph
// pop — is GONE: unit 10's banned-audit (B6) read KICKOFF §2's unconditional
// "no mount stagger" more strictly than this detector does and the owner
// deleted the delay on 2026-07-25. The detector is deliberately NOT tightened
// to match: it is a floor, not the law, and a one-element offset is still not
// a cascade. One flat consumer remains — `[data-nav="fresh"] .empty-state
// .empty-ic-tile` (00-base.css), the empty-state icon pop — which is why the
// `--stagger-step` token itself is still declared. It is logged as an open
// item in the unit-10 audit rather than swept in silently.

// True when `index` in `text` sits on a line whose preceding text opens a JS
// comment (`//`, `/*`, or a ` * ` continuation). Used ONLY on the .js side, so
// prose EXPLAINING a deleted pattern is never mistaken for the pattern — the
// wave's own deletion comments in music/catalog-cards.js:270 and
// roster/view.js:164 are exactly that. A line-prefix test is used rather than a
// whole-file comment strip because naive stripping mangles string literals
// containing `//` (`'file://' + path`) and would cause silent FALSE NEGATIVES,
// which is the far worse failure for a gate.
function isInJsComment(text, index) {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const prefix = text.slice(lineStart, index);
  return /\/\/|\/\*/.test(prefix) || /^\s*\*/.test(prefix);
}

function findMountStagger(content, kind) {
  const offenders = [];
  const isCss = kind === 'css';
  const text = isCss ? stripCssComments(content) : content;

  const STAGGER_CLASS_RE = isCss
    ? /(^|[\s,>+~(])\.stagger-list\b/g
    : /["'\s]stagger-list[\s"'`]/g;
  let s;
  STAGGER_CLASS_RE.lastIndex = 0;
  while ((s = STAGGER_CLASS_RE.exec(text))) {
    if (!isCss && isInJsComment(text, s.index)) continue;
    offenders.push({
      line: lineAt(text, s.index),
      reason: `retired mount-stagger primitive 'stagger-list' — the entrance ladder is deleted; `
        + `${isCss ? 'no selector' : 'no emitted class attribute'} may reference it`,
    });
  }

  if (isCss) {
    const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
    const indexed = [];
    let m;
    RULE_RE.lastIndex = 0;
    while ((m = RULE_RE.exec(text))) {
      const selector = m[1].trim().replace(/\s+/g, ' ');
      const delay = /animation-delay\s*:\s*([^;}]+)/.exec(m[2]);
      if (!delay) continue;
      const value = delay[1].trim();
      if (/(?:^|[\s,])-/.test(value)) continue; // negative → phase offset, not a cascade
      if (/:nth-(?:child|of-type|last-child)\s*\(/.test(selector)) {
        indexed.push({ line: lineAt(text, m.index), selector, value });
      }
      if (/calc\([^()]*var\(\s*--stagger-step\s*\)[^()]*[*][^()]*\)/.test(value)) {
        offenders.push({
          line: lineAt(text, m.index),
          reason: `mount-stagger ladder arithmetic 'animation-delay: ${value}' on '${selector}' `
            + `— an index-scaled stagger step is a mount cascade`,
        });
      }
    }
    if (indexed.length >= 2) {
      for (const hit of indexed) {
        offenders.push({
          line: hit.line,
          reason: `mount-stagger index ladder — '${hit.selector}' sets 'animation-delay: ${hit.value}', `
            + `one of ${indexed.length} :nth-child()-keyed delay rules in this file`,
        });
      }
    }
  } else {
    // Same non-negative rule as the CSS side, for the same reason: the Data
    // screen's spinner()/equalizer() emit `animation-delay:-${Date.now() % 800}ms`
    // to resume an ALREADY-RUNNING 0.8s loop at its current phase across the
    // ~1×/sec re-render (data/scrapers/view.js:60-67 documents the jump-cut it
    // fixes). A negative delay seeks into a loop; it delays no entrance and
    // cannot cascade. A NON-negative inline delay still fails.
    const INLINE_DELAY_RE = /animation-delay\s*:\s*(-?)/g;
    let d;
    INLINE_DELAY_RE.lastIndex = 0;
    while ((d = INLINE_DELAY_RE.exec(text))) {
      if (d[1] === '-') continue;
      if (isInJsComment(text, d.index)) continue;
      offenders.push({
        line: lineAt(text, d.index),
        reason: `inline 'animation-delay' emitted from JS — per-item entrance delays are a mount stagger`,
      });
    }
    const STAGGER_INDEX_RE = /--stagger-index\s*:/g;
    let i;
    STAGGER_INDEX_RE.lastIndex = 0;
    while ((i = STAGGER_INDEX_RE.exec(text))) {
      offenders.push({
        line: lineAt(text, i.index),
        reason: `'--stagger-index' custom property emitted from JS — an index ladder by another name`,
      });
    }
  }
  // De-dupe: one line, one finding.
  const seen = new Set();
  return offenders.filter((o) => {
    const key = `${o.line}|${o.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

test('11. no mount stagger in scoped files', () => {
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    for (const o of findMountStagger(fs.readFileSync(file, 'utf8'), 'css')) {
      offenders.push(`${relPath(file)}:${o.line} — ${o.reason}`);
    }
  }
  for (const file of collectScopedFiles('.js')) {
    for (const o of findMountStagger(fs.readFileSync(file, 'utf8'), 'js')) {
      offenders.push(`${relPath(file)}:${o.line} — ${o.reason}`);
    }
  }
  assert.deepEqual(offenders, [], `mount-stagger violations found:\n${offenders.join('\n')}`);
});

test('11. SELF-TEST — the mount-stagger detector fires on the exact pre-fix ladder this wave deleted', () => {
  // VERBATIM `git show HEAD:renderer/social/styles/00-base.css` lines 5819-5828.
  const PRE_FIX_LADDER = `
[data-nav="fresh"] .stagger-list > * { animation: viewin var(--dur-slow) var(--ease-enter) both; }
[data-nav="fresh"] .stagger-list > *:nth-child(1)  { animation-delay: calc(var(--stagger-step) * 0); }
[data-nav="fresh"] .stagger-list > *:nth-child(2)  { animation-delay: calc(var(--stagger-step) * 1); }
[data-nav="fresh"] .stagger-list > *:nth-child(3)  { animation-delay: calc(var(--stagger-step) * 2); }
[data-nav="fresh"] .stagger-list > *:nth-child(n+9) { animation-delay: calc(var(--stagger-step) * 7); }
`;
  const css = findMountStagger(PRE_FIX_LADDER, 'css');
  assert.ok(css.some((o) => /retired mount-stagger primitive/.test(o.reason)),
    'detector must flag the .stagger-list selector itself');
  assert.ok(css.some((o) => /ladder arithmetic/.test(o.reason)),
    'detector must flag calc(var(--stagger-step) * N) delay arithmetic');
  assert.ok(css.some((o) => /index ladder/.test(o.reason)),
    'detector must flag the :nth-child()-keyed delay rules as a cascade');

  // VERBATIM `git show HEAD:renderer/social/screens/music/catalog-cards.js:273`
  // and `…/roster/view.js:168` — the two grids that emitted the class token.
  const PRE_FIX_MARKUP = 'return `<div class="mc-grid stagger-list">${cards}</div>`;';
  assert.equal(findMountStagger(PRE_FIX_MARKUP, 'js').length, 1,
    'detector must flag the emitted stagger-list class token');
  assert.equal(findMountStagger('<div class="roster-grid stagger-list">', 'js').length, 1,
    'detector must flag it in the roster grid too');

  // Inline per-item delay and the index-custom-property form.
  assert.equal(findMountStagger('`<li style="animation-delay:${i * 20}ms">`', 'js').length, 1,
    'detector must flag an inline per-item animation-delay');
  assert.deepEqual(
    findMountStagger('`<span class="scr-spinner" style="animation-delay:-${phaseMs}ms"></span>`', 'js'), [],
    'a NEGATIVE inline delay is wall-clock phase sync into a running loop, not an entrance cascade');
  assert.equal(findMountStagger('`<li style="--stagger-index:${i}">`', 'js').length, 1,
    'detector must flag a --stagger-index ladder property');

  // NEGATIVE CONTROLS — the two shapes that are NOT a mount cascade.
  assert.deepEqual(
    findMountStagger('.artist-switch-empty-glyph { animation-delay: var(--stagger-step); }', 'css'), [],
    'one flat delay on a single element is an offset, not a cascade');
  assert.deepEqual(
    findMountStagger(`
.eq-loader > i:nth-child(1) { animation-delay: -0.66s; }
.eq-loader > i:nth-child(2) { animation-delay: -0.52s; }
.eq-loader > i:nth-child(3) { animation-delay: -0.30s; }
`, 'css'), [],
    'negative delays seek into a running loop to de-phase it — they cannot stagger an entrance');
  assert.deepEqual(
    findMountStagger('/* .stagger-list was deleted here — see W-FIXWAVE */', 'css'), [],
    'a comment explaining the deletion must not be flagged');
  // The wave's own deletion notes, verbatim in shape (catalog-cards.js:270,
  // roster/view.js:164): prose ABOUT the retired token is not the token.
  assert.deepEqual(
    findMountStagger('  // W-FIXWAVE: the stagger-list class token is deleted here.', 'js'), [],
    'a JS line comment naming the retired token must not be flagged');
  assert.deepEqual(
    findMountStagger(' * grid, same [data-nav="fresh"] stagger-list primitive every screen used.', 'js'), [],
    'a block-comment continuation line naming it must not be flagged either');
  assert.equal(
    findMountStagger('const cls = "mc-grid stagger-list"; // was the ladder container', 'js').length, 1,
    '…but real code on the same line as a trailing comment still fails');
});

// ---------------------------------------------------------------------------
// 12. No dual-axis charts in scoped .js.
//
// LAW (GROUND-TRUTH-DIGEST §Charts, KICKOFF §2, verbatim): "no dual axes" —
// no carve-out, no licensed exception. Two independent scales sharing one x
// invite a comparison the geometry did not earn: the crossing point means
// nothing and "steeper" does not mean "larger". The sanctioned replacements
// are two stacked lanes on ONE shared x-geometry, an indexed-100 overlay, or
// small multiples.
//
// THREE detectors, aimed at the three places a second scale can enter:
//   (a) a SERIES pinned to the second scale — `axis: 'right'` in a series
//       descriptor. This is the pre-fix post-dossier's exact form.
//   (b) a chart CALL passing a right-axis DOMAIN — a `right:` option whose
//       value carries `max`/`ticks`. Written to survive the conditional form
//       the pre-fix call site actually used (`right: cond ? null : { max, ticks }`),
//       which a naive `right:\s*\{` would have walked straight past. A
//       lookbehind excludes `padding-right:` / `.right:` / `border-right:`, and
//       the whole detector only runs on a file that calls a chart builder, so a
//       CSS-ish `right:` in unrelated markup cannot trip it.
//   (c) the KIT PRIMITIVE — `<series>.axis === 'right'`, the branch that
//       resolves a point to the second y-scale. A dormant primitive is a
//       landmine (the wave's own precedent: `sig-breath` had zero consumers and
//       was deleted anyway), so any file in scope that still offers a second
//       scale fails, not just the caller that uses it.
//
// NOT flagged, deliberately: `.pd-left` / `.pd-right` in the post dossier are
// LAYOUT columns of a two-column page, nothing to do with a chart axis; and
// `padR` is a plot margin. This check reads chart CONFIGURATION, never
// geometry words.
//
// LIMITATION (honest): a screen that hand-rolls a second axis in raw SVG —
// its own <text> tick column at the right margin, no kit involvement — is not
// detected. Detecting THAT needs a real SVG-semantics pass, not a regex; the
// three signals above cover every dual-axis path this codebase actually has.

// The kit's real builder surface (components/charts.js re-export lists). Used
// only to decide whether a `right:` option in this file could plausibly be a
// chart option at all — a file that calls no chart builder cannot configure a
// second chart axis, and its `right:` is layout.
const CHART_BUILDER_RE = /\b(?:lineChart|areaChart|sparkline|barChart|hBarChart|stackedBar|donut|funnel|smallMultiplesGrid)\s*\(/;

function findDualAxis(content) {
  const offenders = [];

  const SERIES_AXIS_RE = /\baxis\s*:\s*(['"])right\1/g;
  let a;
  SERIES_AXIS_RE.lastIndex = 0;
  while ((a = SERIES_AXIS_RE.exec(content))) {
    offenders.push({
      line: lineAt(content, a.index),
      reason: `dual axis: a series is pinned to a second y-scale (\`${a[0]}\`) — use two stacked lanes `
        + `on one shared x-geometry, an indexed-100 overlay, or small multiples`,
    });
  }

  const KIT_AXIS_RE = /\.axis\s*===\s*(['"])right\1/g;
  let k;
  KIT_AXIS_RE.lastIndex = 0;
  while ((k = KIT_AXIS_RE.exec(content))) {
    offenders.push({
      line: lineAt(content, k.index),
      reason: `dual-axis PRIMITIVE: the chart kit still resolves points against a second y-scale `
        + `(\`${k[0].trim()}\`) — delete the capability, not just its call sites`,
    });
  }

  if (CHART_BUILDER_RE.test(content)) {
    const RIGHT_OPT_RE = /(?<![-.\w])right\s*:[^;]{0,240}?\{[^{}]*\b(?:ticks|max)\b/g;
    let r;
    RIGHT_OPT_RE.lastIndex = 0;
    while ((r = RIGHT_OPT_RE.exec(content))) {
      offenders.push({
        line: lineAt(content, r.index),
        reason: `dual axis: a chart call passes a right-axis domain (\`right: { … ticks/max … }\`)`,
      });
    }
  }

  const DATA_AXIS_RE = /data-axis\s*=\s*(['"])right\1/g;
  let d;
  DATA_AXIS_RE.lastIndex = 0;
  while ((d = DATA_AXIS_RE.exec(content))) {
    offenders.push({
      line: lineAt(content, d.index),
      reason: `dual-axis markup: emitted \`${d[0]}\` — a second y-axis rendered into the plot`,
    });
  }

  const seen = new Set();
  return offenders.filter((o) => {
    const key = `${o.line}|${o.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

test('12. no dual-axis charts in scoped .js files', () => {
  const offenders = [];
  for (const file of collectScopedFiles('.js')) {
    for (const o of findDualAxis(fs.readFileSync(file, 'utf8'))) {
      offenders.push(`${relPath(file)}:${o.line} — ${o.reason}`);
    }
  }
  assert.deepEqual(offenders, [], `dual-axis charts found:\n${offenders.join('\n')}`);
});

test('12. SELF-TEST — the dual-axis detector fires on the exact pre-fix chart this wave replaced', () => {
  // VERBATIM `git show HEAD:renderer/social/screens/content/post/view.js`
  // lines 283-300 — the post dossier's "Performance since posting" chart,
  // Views on the left scale and Likes on a second right-hand scale in one plot.
  // Replaced by two stacked lanes sharing one x-geometry (see that file's
  // "THE TRACE, two stacked lanes" header).
  const PRE_FIX_DUAL_AXIS = `
  const series = chart.viewsSuppressed || !viewsSeries
    ? [{ points: likesSeries.points, color: 'var(--good)', sw: 2.4, dotR: 2.6, name: 'Likes' }]
    : [
        { points: viewsSeries.points, color: 'var(--good)', sw: 2.4, dotR: 2.6, name: 'Views' },
        { points: likesSeries.points, color: 'var(--warn)', sw: 2.4, dotR: 2.6, axis: 'right', name: 'Likes' },
      ];
  const body = lineChart({
    series,
    yMax: chart.viewsMax,
    yTicks: chart.viewsTicks,
    right: (chart.viewsSuppressed || !viewsSeries) ? null : { max: chart.likesMax, ticks: chart.likesTicks, fmt: yFmt },
    padR: 50,
  });
`;
  const hits = findDualAxis(PRE_FIX_DUAL_AXIS);
  assert.ok(hits.some((o) => /a series is pinned to a second y-scale/.test(o.reason)),
    "detector must flag the series' axis: 'right'");
  assert.ok(hits.some((o) => /passes a right-axis domain/.test(o.reason)),
    'detector must flag the right:{max,ticks} option THROUGH the conditional form the call site used');

  // VERBATIM `renderer/social/components/chart-lines.js:766` — the kit branch
  // that resolves a point against the second scale.
  assert.equal(findDualAxis("    const Yf = (sr.axis === 'right' && Yr) ? Yr : Yl;").length, 1,
    'detector must flag the surviving kit primitive');

  // NEGATIVE CONTROLS — the post dossier's replacement and its layout columns
  // must both stay clean, or this check would block the very fix it enforces.
  const POST_FIX_LANES = `
  const body = lineChart({
    series: [{ points, xFracs, color, sw: 2.4, dotR: 2.6, name }],
    yMax, yTicks, yFmt: formatCompactNumber, width: PERF_W, padL: PERF_PAD_L, padR: PERF_PAD_R,
  });
  return \`<div class="pd-left">\${left}</div><div class="pd-right">\${right}</div>\`;
`;
  assert.deepEqual(findDualAxis(POST_FIX_LANES), [],
    'two single-axis lanes plus .pd-left/.pd-right LAYOUT columns are not a dual axis');
  assert.deepEqual(findDualAxis('.tile { padding-right: 4px; border-right: 0; }'), [],
    'CSS-ish `-right:` properties must not trip the right-axis option detector');
});

// ═══════════════════════════════════════════════════════════════════════════
// 13. THE ODOMETER LICENCE — no animated numerals, except the one exception.
//
// LAW. GROUND-TRUTH-DIGEST §2.8, Q29 → B + amendment: "the **odometer is the
// ONE animated-numeral exception** — a single named recipe, Lens value
// re-adoption only, **lint-allowlisted**." MOTION-SPEC §13.2 states the ban it
// carves out of ("No number count-up by default"; "Never animate through an
// Honest Gap"; "Motion never implies causality or fabricates observations")
// and §19 lists "transform/animation on data numerals" as a lint failure.
//
// The word in the ruling is *lint-allowlisted*, and until now there was no
// lint — the exception was licensed by a comment. That is backwards: an
// exception with no enforcement around it is not an exception, it is a
// precedent. Any screen could add a second animated numeral and nothing would
// object; the Q29 ruling would quietly become "numerals may animate".
//
// WHY IT SCANS EVERY PARTIAL, not just SCOPE_MANIFEST. Q29 says "the ONE
// animated-numeral exception in the PRODUCT". The licensed odometer itself
// lives in 10-lens.css, which is not a manifest entry, so a scoped-only check
// would enforce the law everywhere except the one place it is exercised — and
// would never actually prove the allowlist matches reality. Every other check
// in this file stays scoped; this one is deliberately app-wide, the same way
// check 8's brand law is.
//
// The detector is narrow on purpose: a rule whose SELECTOR ends in a
// numeral-carrying class (…-num, …-value, …-val, …-figure, …-odometer) and
// whose BODY animates or transforms. Verified against the live tree at the time
// of writing: exactly one hit, and it is the licensed one.

const NUMERAL_LEAF_RE = /\.(?:[\w-]*-)?(?:num|value|val|figure|odometer)(?:-[\w-]+)?\b/;
const MOVES_RE = /(^|[\s;{])(animation|transform)\s*:/;

// The allowlist. One entry. It is a SELECTOR, not a class name, because the
// licence is specifically "Lens value re-adoption only": `.lens-value` on its
// own must stay still, and only the one-paint `data-readopt` attribute
// components/lens.js stamps may move. Widening this to `.lens-value` would
// license every Lens render, including background ticks and first opens — the
// two cases §13.2 explicitly forbids.
const ODOMETER_ALLOWLIST = ['.lens-value[data-readopt]'];

function findAnimatedNumerals(css) {
  const stripped = stripCssComments(css);
  const RULE = /([^{}]+)\{([^{}]*)\}/g;
  const hits = [];
  let m;
  while ((m = RULE.exec(stripped))) {
    const sel = m[1].trim();
    if (!MOVES_RE.test(m[2])) continue;
    const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      const leaf = part.split(/\s+/).pop() || '';
      if (!NUMERAL_LEAF_RE.test(leaf)) continue;
      if (ODOMETER_ALLOWLIST.includes(part)) continue;
      hits.push({ selector: part, index: m.index });
    }
  }
  return hits;
}

test('13. no animated data numerals outside the licensed Q29 odometer', () => {
  const dir = path.join(ROOT, 'renderer', 'social', 'styles');
  const offenders = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.css')) continue;
    const raw = fs.readFileSync(path.join(dir, name), 'utf8');
    for (const hit of findAnimatedNumerals(raw)) {
      offenders.push(
        `renderer/social/styles/${name}:${lineAt(stripCssComments(raw), hit.index)} — `
        + `'${hit.selector}' animates or transforms a data numeral. Q29 licenses exactly one `
        + `(${ODOMETER_ALLOWLIST.join(', ')}); a second one needs an owner ruling, not a commit.`,
      );
    }
  }
  assert.deepEqual(offenders, [], `animated numerals found:\n${offenders.join('\n')}`);
});

test('13. the odometer allowlist is exercised — the licensed recipe really is in the tree', () => {
  // A closed allowlist that points at nothing is decoration. This asserts the
  // licensed rule EXISTS and would otherwise have been caught, which is what
  // makes the check above a gate rather than a no-op.
  const lens = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '10-lens.css'), 'utf8');
  const stripped = stripCssComments(lens);
  assert.ok(stripped.includes('.lens-value[data-readopt]'),
    'the licensed odometer rule must exist in 10-lens.css');
  assert.deepEqual(findAnimatedNumerals(lens), [],
    'the licensed rule must be allowlisted, not merely undetected');
  // …and the SAME rule without its attribute qualifier must fire.
  const widened = stripped.replace('.lens-value[data-readopt]', '.lens-value');
  assert.equal(findAnimatedNumerals(widened).length, 1,
    'detector must fire when the licence is widened from the re-adopt paint to every Lens render');
});

test('13. SELF-TEST — the detector fires on the count-up patterns §13.2 bans', () => {
  assert.equal(findAnimatedNumerals('.kpi-num { animation: countup 1.2s ease both; }').length, 1,
    'a count-up on a KPI numeral must be flagged');
  assert.equal(findAnimatedNumerals('.tdy-mover-value { transform: translateY(4px); }').length, 1,
    'a transform on a data value must be flagged');
  assert.equal(findAnimatedNumerals('.stat .metric-val, .other { animation: roll 200ms; }').length, 1,
    'a numeral leaf inside a selector list must be flagged');
  // NEGATIVE CONTROLS — the check must not fire on non-numerals, on numeral
  // rules that only set type/colour, or on a PARENT whose leaf is a container.
  assert.deepEqual(findAnimatedNumerals('.expl-metric-row { transform: none; }'), [],
    'a row is not a numeral');
  assert.deepEqual(findAnimatedNumerals('.lens-value { font-variant-numeric: tabular-nums; }'), [],
    'a numeral rule that does not move must not be flagged');
  assert.deepEqual(findAnimatedNumerals('.t-num-lg .badge { transform: scale(1.02); }'), [],
    'the LEAF is what carries the value — a badge inside a numeral block is not the numeral');
});

// ═══════════════════════════════════════════════════════════════════════════
// U4.1a DESIGN-GATE EXTENSION — checks 14/15/16 (TYPE · MOTION · SPACING).
//
// Checks 1-13 enforce the palette, the radii, the motion BANS and the chart
// law. They say nothing about the three axes an audit (F-06 / F-15 / F-20)
// found rotting quietly underneath them:
//
//   TYPE    — 899 raw-px `font-size` declarations across the scoped partials,
//             151 of them below 11px and 26 below the ladder's own lowest rung.
//             The type ladder (01-tokens.css:85-104) is a nine-step contract
//             pinned by tests/type-ladder-contract.test.js; nothing checked
//             that anybody CONSUMED it.
//   MOTION  — check 7 bans three named tokens and check 10 bans loops, but a
//             bare `0.12s` typed into a transition was invisible to both. A
//             literal duration does not track the Motion preference, so
//             `data-motion="instant"` left those surfaces still animating —
//             11-geo-map.css:60 shipped a MIXED declaration where `opacity`
//             obeyed the preference and `transform` in the same line did not.
//   SPACING — 1494 raw-px padding/margin/gap declarations against a --space-*
//             scale nothing forced anyone to use.
//
// THE HONEST SHAPE OF THIS GATE — RESTATED AT B4, BECAUSE THE OLD STATEMENT
// WAS TOO GENEROUS ABOUT ITS OWN REACH.
//
// FIRST, THE THING THE PREVIOUS VERSION OF THIS PARAGRAPH LEFT OUT. Every
// claim below is scoped to a FILE SET, and for years that set was
// SCOPE_MANIFEST: 35 of the 78 partials the bundle is actually built from.
// "check 14 is HARD" and "check 15 is HARD" were both true sentences about
// less than half the stylesheet, written in a voice that read as though they
// were about the product. They were not lies, but a reader had to go and
// count the manifest to find out what they covered, and nobody did.
//
// So: THIS GATE ENFORCES CAPPED RATCHETS OVER A SCOPED SET. It has never
// enforced "no raw values outside tokens" across the renderer, and any
// sentence in this repo that says it does is wrong. What B4 changed is that
// the two checks making FLOOR-shaped claims — type size and motion duration,
// the two that are about legibility and about an accessibility preference —
// now reach all 78 partials, through checks 14b and 15b, with the
// newly-admitted population behind its own census-ceiling ratchet.
//
//   • check 15 (MOTION) is HARD over the scoped set: every literal-duration
//     site that remains there is a RULED exemption, so the enforced count is
//     zero and a new literal fails immediately.
//     check 15b extends the same rule to the other 43 partials. Its ceiling is
//     ALSO zero — the eight sites the F-20 sweep named were repaired rather
//     than admitted as debt, and they were the entire residue.
//   • check 14 (TYPE) is HARD BELOW THE LADDER and a RATCHET above it over the
//     scoped set. Any raw px smaller than --fs-kicker's 9.5px is an
//     unconditional failure there.
//     check 14b extends it to the other 43, and CANNOT claim the same: 208
//     sub-11 sites live there, 75 of them below the ladder floor, concentrated
//     in the widget partials. That is the real number, asserted exactly, and
//     it may only fall. Four fact-carrying worst offenders — a capture date at
//     7px, a stand-in-art badge at 6px, a provenance line and a count at 9px —
//     were fixed in this unit rather than counted.
//   • check 16 (SPACING) is a RATCHET, by ruling, over the scoped set. 1494
//     sites is not a unit's worth of work, and a check that skipped them would
//     be decoration. An exact, loudly-documented ceiling is the honest middle.
//
// A ratchet is only worth having if its ceiling is the REAL census, not a
// round number with slack in it that silently absorbs new debt. Each ceiling
// below is set to the counted value and asserted with `<=`: ADDING an offender
// fails the day it lands, and REMOVING one passes — an improvement must never
// turn the gate red (U27, 2026-09-24 optimize-16: these were exact equalities,
// and every fix elsewhere broke them until someone edited this file). Lower a
// ceiling whenever the census drops; never raise one without an owner ruling.
//
// And the manifest itself may no longer shrink in silence: collectScopedFiles
// throws on a prefix that has vanished from disk without a SCOPE_TOMBSTONES
// ruling. Seven prefixes were being skipped that way when B4 found them.

// ---------------------------------------------------------------------------
// 14. TYPE — raw-px font-size discipline.
//
// THE LADDER IS READ-ONLY (tests/type-ladder-contract.test.js pins it, and this
// check never adds, removes or re-values a rung):
//
//   --fs-display 40 · --fs-title 22 · --fs-heading 16 · --fs-num 15
//   --fs-body 13 · --fs-label 12 · --fs-meta 11 · --fs-stamp 11 · --fs-kicker 9.5
//
// B301 sets the floor: mono that carries a FACT is >= 11px (--fs-stamp is that
// floor). --fs-kicker's 9.5px is the ONE sanctioned sub-11 step and its licence
// is narrow — uppercase non-fact labels (section kickers, axis captions) only.
//
// RECORDED DEVIATION (F-06 asked for it, the ladder does not have it): the
// audit's "12.5px preferred" maps onto NO rung. There is no 12.5px step and
// this check does not invent one. Existing 12.5px sites (e.g.
// 11-geo-map.css:123 `.wmap .wreadout .rn`) resolve to --fs-label (12px) or
// --fs-body (13px) depending on whether the text is a label or a line of prose;
// they are counted as ordinary ratchet debt, not as a missing token.
//
// THE FLOOR RULE. Anything below 9.5px is smaller than the smallest step the
// design language has, which means it was never a type DECISION — it was a
// number typed to make something fit. Those fail unconditionally. The fix is a
// rung, or a container change so a rung fits (F-06's worst offender,
// 22-settings-b.css's 5.9px node caption, was fixed by letting its SVG render
// larger, NOT by lowering the bar), or a ruled exception entry below.

// THE EXCEPTION LIST — the owner reviews this, so it is a data table with a
// stated ruling per row, not a regex someone can widen on the way past.
//
// Each entry pins { file, line_anchor, value, class, reason, ruled_by }.
// `line_anchor` is the SELECTOR that owns the declaration, never a line number,
// so an entry cannot rot into pointing at an unrelated rule when lines shift.
// An entry does two things: it lifts the floor rule for that ONE site, and it
// removes the site from the ratchet census permanently, so U4.1b's sweep does
// not "fix" a sanctioned value back into non-compliance.
//
// RULED EXCEPTION CLASSES (four; adding a fifth is an owner decision):
//
//   svg-axis-caption      SVG text sized in USER UNITS, not CSS px. The number
//                         in the stylesheet is multiplied by the viewBox render
//                         scale before it reaches a reader's eye, so the CSS
//                         ladder — whose rungs are CSS px — cannot express it.
//                         Ruled minimum: the site must land at >= 10 EFFECTIVE
//                         CSS px, and the entry must state the arithmetic.
//   uppercase-kicker      A raw value at the kicker rung that must pair with
//                         `text-transform: uppercase` in the SAME rule. (Zero
//                         entries today — every such site took var(--fs-kicker)
//                         instead, which needs no exception at all. The class
//                         exists so a future one is classified, not invented.)
//   aria-hidden-decorative  Provably decorative: the entry must cite the
//                         emitting JS line that hides it from AT. (Zero entries
//                         — every candidate this unit examined turned out to be
//                         visible text with a job. `.mrl-art--none`'s "no art"
//                         was the near miss: it is the ONLY thing that states a
//                         cover is absent rather than late, so it was raised to
//                         a rung instead of exempted.)
//   busy-spinner          Belongs to CHECK 15, not here — see MOTION_EXCEPTIONS.
//                         Named here only so the four ruled classes read as one
//                         list and nobody re-derives it under a new name.
const TYPE_EXCEPTIONS = [
  // 2026-09-30 1.6 W3 (B8): the four 10-charts.css svg-axis-caption rows
  // (.chart-milestone-label, .chart-event-label, .honest-gap-reason,
  // .chart-today-label, 10px) are retired: they now take var(--fs-label), the
  // 12px caption floor, so they are no longer raw px and need no exception.
  // 2026-09-25 optimize-16 w2a1: the `.xa-axl` row (22-explore-aud.css, the
  // U-53 follower chart's month ticks) is retired with the chart it styled —
  // DESIGN-1.6 §5.5 draws followers through the chart kernel and the 1.6
  // Audience block carries no raw-px font-size (tests/explore-audience-type-
  // rungs.test.js pins that).
];

const RULED_TYPE_EXCEPTION_CLASSES = [
  'aria-hidden-decorative', 'busy-spinner', 'svg-axis-caption', 'uppercase-kicker',
];

// The ladder's lowest rung. Below this there is no rung to have chosen.
const TYPE_LADDER_FLOOR_PX = 12; // 2026-09-30 1.6 W3 (B8): caption floor 12px everywhere (was 9.5)

// RATCHET CEILING — census value, asserted with `<=`. May ONLY decrease.
//
//   before U4.1a: 892 raw-px font-size declarations, 147 of them below 11px,
//                 26 of them below the 9.5px ladder floor.
//   after  U4.1a: 863 / 118 / 0  (the 26 sub-floor sites took a rung; three
//                 more 9.5-10px sites in 10-charts.css took var(--fs-kicker);
//                 four 10-charts SVG sites moved to TYPE_EXCEPTIONS and so
//                 leave the census entirely).
//   after  U4.1b: 110 / 0 / 0 — the mechanical sweep. All 118 sub-11 sites
//                 were resolved: uppercase-paired non-fact labels took
//                 var(--fs-kicker) (58 sites), everything else — every site
//                 without `text-transform: uppercase` in the SAME rule, on
//                 the B301 "any mono/sans site without a label pairing is a
//                 FACT" reading — was raised to 11px (var(--fs-meta) sans /
//                 var(--fs-stamp) mono, 60 sites). None needed a container
//                 fix: every raised site sits inside a pill/badge/table-cell
//                 with headroom for a 0.5-1.5px increase. The two SVG <text>
//                 sites that surfaced in this sweep (10-charts.css
//                 .ln-last-label, a mono FACT — the chart's last-value
//                 label, not a caption — and 00-base.css `.trends-axis text`,
//                 an axis tick label with no verified render-scale arithmetic
//                 to hand) were raised rather than exempted: B301's FACT rule
//                 covers the first outright, and the second gets no invented
//                 TYPE_EXCEPTIONS row without the getBBox()-style proof the
//                 ruled svg-axis-caption rows above all carry.
//                 On top of the sub-11 sweep, U4.1b also mechanically folded
//                 every remaining >= 11px raw value that sits EXACTLY on a
//                 ladder rung (11/12/13/15/16/22) into its var() token
//                 (value-identical, 456 sites), plus two named 0.5px-off
//                 recorded deviations per this unit's brief: 12.5px sites
//                 (105) split label(12)/prose(13) and 11.5px sites (75) split
//                 meta-or-stamp(11)/label(12), both keyed off the same
//                 prose-keyword heuristic (desc/body/copy/note/text/prose/
//                 caption/summary/detail/blurb/para in the selector or rule
//                 body). The 110 that remain are off-ladder by a full pixel or
//                 more (14/13.5/18/17/19/26/28/20/24/34/21/30/36/44/80/14.5)
//                 with no adjacent rung an honest reader would call the same
//                 decision — ratchet debt, not oversight; see the unit's
//                 report for the per-file breakdown.
// 104 -> 103, owner ruling 10.6a (2026-08-27): the Explore segment rail
// rewrite (20-explore.css `.xseg-tab`) tokenized its own font-size onto
// `var(--fs-meta)` while it was already being rewritten for the row->rail
// axis flip, retiring one more raw 13.5px literal.
// 103 -> 102, U27 (2026-09-24 optimize-16): re-censused when the ratchet
// became `<=`; an earlier fix had already retired one more raw literal.
const RAW_PX_FONT_SIZE_CEILING = 99; // 2026-09-30 1.6 W3 (B8): 102 -> 99 (chart captions took the 12px token)

// Normalises a selector for comparison against an exception's `line_anchor`.
function normalizeSelector(sel) {
  return sel.trim().replace(/\s+/g, ' ');
}

// → [{ line, selector, value, px, exempt }] for every raw-px font-size in
// `content`. `relFile` is used only to match exception rows.
function findRawPxFontSizes(content, relFile) {
  const stripped = stripCssComments(content);
  const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
  const DECL_RE = /(?:^|[;{\s])font-size\s*:\s*([^;}]+)/g;
  const hits = [];
  let m;
  while ((m = RULE_RE.exec(stripped))) {
    const selector = normalizeSelector(m[1]);
    const body = m[2];
    DECL_RE.lastIndex = 0;
    let d;
    while ((d = DECL_RE.exec(body))) {
      const value = d[1].trim().replace(/\s*!important\s*$/i, '');
      const px = /^(-?[\d.]+)px$/.exec(value);
      if (!px) continue; // a var(), a rem, a keyword, a calc() — not this check's business
      const exempt = TYPE_EXCEPTIONS.some((e) => (
        e.file === relFile
        && normalizeSelector(e.line_anchor) === selector
        && e.value === value
      ));
      hits.push({
        line: lineAt(stripped, m.index),
        selector,
        value,
        px: parseFloat(px[1]),
        exempt,
      });
    }
  }
  return hits;
}

test('14. TYPE — no raw-px font-size below the type ladder\'s 9.5px floor (hard, no ceiling)', () => {
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    for (const h of findRawPxFontSizes(fs.readFileSync(file, 'utf8'), relPath(file))) {
      if (h.exempt) continue;
      if (h.px >= TYPE_LADDER_FLOOR_PX) continue;
      offenders.push(
        `${relPath(file)}:${h.line} — 'font-size: ${h.value}' on '${h.selector}' is below the type `
        + `ladder's floor (--fs-kicker, ${TYPE_LADDER_FLOOR_PX}px). There is no rung this small, so this was `
        + `never a type decision. Take a rung, or change the CONTAINER so a rung fits, or add a `
        + `ruled TYPE_EXCEPTIONS entry naming one of: ${RULED_TYPE_EXCEPTION_CLASSES.join(', ')}.`,
      );
    }
  }
  assert.deepEqual(offenders, [], `sub-floor font sizes found:\n${offenders.join('\n')}`);
});

test('14. TYPE — raw-px font-size ratchet (census ceiling; may only decrease)', () => {
  let raw = 0;
  const sub11Offenders = [];
  for (const file of collectScopedFiles('.css')) {
    for (const h of findRawPxFontSizes(fs.readFileSync(file, 'utf8'), relPath(file))) {
      if (h.exempt) continue;
      raw += 1;
      if (h.px < 11) {
        sub11Offenders.push(`${relPath(file)}:${h.line} — 'font-size: ${h.value}' on '${h.selector}'`);
      }
    }
  }
  const help = (label, actual, ceiling) => (
    `${label}: ${actual} (ceiling ${ceiling}).\n`
    + (actual > ceiling
      ? 'This went UP. A new raw-px font-size landed in a scoped partial — take a ladder rung '
        + '(01-tokens.css:85-104) instead of typing a number.'
      : 'This went DOWN, which is the point — now lower the constant in tests/v5-design-gate.test.js '
        + 'to the new number so the ratchet holds at the new level.')
  );
  assert.ok(raw <= RAW_PX_FONT_SIZE_CEILING, help('raw-px font-size declarations', raw, RAW_PX_FONT_SIZE_CEILING));
  // U4.1b drove the sub-11 population to 0 and retired its ratchet ceiling —
  // this half of check 14 is now HARD, same shape as the 9.5px floor test
  // above: any regression (a new sub-11 site landing, or an existing one
  // losing its var() token back to a literal) fails immediately, no ceiling
  // to bump.
  assert.deepEqual(sub11Offenders, [], `sub-11px raw font sizes found (must be 0):\n${sub11Offenders.join('\n')}`);
});

/* ═══════════════════════════════════════════════════════════════════════════
   14b · THE OTHER FORTY-THREE PARTIALS

   Check 14 above is HARD — sub-11 must be zero — and it was true of the 35
   partials SCOPE_MANIFEST happens to name. The bundle is built from 78. The
   gate was therefore making a floor-shaped claim over less than half the type
   the user actually reads, and the sites it did not reach were not a random
   remainder: they are the widget partials, where the smallest type in the
   product lives.

   This test admits ALL of them. It cannot make them hard in the same breath —
   driving 200-odd sites to zero is a sweep with its own review — so the
   newly-admitted population is held to a census-ceiling (`<=`) ratchet: the real
   number, counted, asserted, and allowed only to fall. A new sub-11 site in
   ANY partial now fails. That is the honest version of the claim check 14 was
   already making.

   THE WORST OFFENDERS WERE FIXED RATHER THAN COUNTED. Four sites carrying
   FACTS were repaired in this unit rather than admitted as debt:
     · 22-today-w5.css  the stand-in-art badge — 8px on the tile, SIX on the
                        compact row — took --fs-kicker, and the compact thumb
                        grew 44 -> 64px to make room for it.
     · 22-today-w4.css  the donut's `<persona> · captured <date>` line — a
                        capture date at 7px — took --fs-stamp, with the hole's
                        inset opened 25% -> 14% to fit it.
     · 22-today-w3.css  the "awaiting collector" tag — 8.5px — took --fs-kicker.
     · 11-chips.css     the chip count took --fs-meta and `.srcnote`, a
                        provenance line, took --fs-stamp.
   ═══════════════════════════════════════════════════════════════════════════ */

// Census over the partials SCOPE_MANIFEST does not name. Asserted with `<=` —
// may only decrease. The per-file breakdown is printed by the failure message itself
// rather than transcribed here, so it cannot drift out of date the way a
// hand-written table would.
//
//   at admission (B4): 208 sub-11 sites, 75 of them below the 9.5px ladder
//   floor, across 23 partials. Six sites were REPAIRED in the same unit rather
//   than admitted — the four fact-carrying worst offenders named in the header
//   above — so the number admitted is the number that survived a first pass,
//   not the number nobody looked at.
//
// The concentration is the finding: 11-chips.css (25), 22-music-release.css
// (19), 20-today.css (17) and 22-today-w4.css (17) carry a third of it between
// them, and every one of the top files is a WIDGET partial. The smallest type
// in the product was living exactly where the gate could not see it.
// 207 -> 183, U27 (2026-09-24 optimize-16): re-censused when the ratchet
// became `<=`; later type passes had already raised 24 sites onto a rung.
const ADMITTED_SUB11_CEILING = 183;
// 75 -> 62, U27 (2026-09-24 optimize-16): re-censused with the `<=` switch.
const ADMITTED_SUBFLOOR_CEILING = 62;           // below the 9.5px ladder floor

test('SCOPE — the manifest cannot shrink in silence (tombstones are the only way out)', () => {
  // Every declared tombstone must name a path that is genuinely GONE. A row
  // for a file that still exists is a licence to delete it later without
  // review, which is the opposite of what the table is for.
  for (const [prefix, ruling] of Object.entries(SCOPE_TOMBSTONES)) {
    assert.equal(fs.existsSync(path.join(ROOT, prefix)), false,
      `SCOPE_TOMBSTONES names '${prefix}', which still exists on disk — remove the row, not the file`);
    assert.ok(ruling && ruling.length > 40,
      `the tombstone for '${prefix}' must name the ruling that deleted it, not just assert it is gone`);
    assert.ok(SCOPE_MANIFEST.includes(prefix),
      `'${prefix}' is tombstoned but not in SCOPE_MANIFEST — a tombstone records a removal from `
      + 'scope, so the entry it refers to has to still be there');
  }

  // …and the guard genuinely fires. Not a claim about the code: the code is
  // run, against a prefix that does not exist and is not tombstoned.
  SCOPE_MANIFEST.push('renderer/social/styles/00-this-file-does-not-exist.css');
  try {
    assert.throws(() => collectScopedFiles('.css'), /do not exist and are not tombstoned/,
      'a vanished, undeclared prefix must fail the gate rather than narrow it');
  } finally {
    SCOPE_MANIFEST.pop();
  }
  // And with the guard restored, the real manifest still resolves.
  assert.ok(collectScopedFiles('.css').length > 30, 'the real manifest still collects its files');
});

test('14b. TYPE — the partials outside SCOPE_MANIFEST are admitted behind a census ratchet', () => {
  const admitted = collectAdmittedStylePartials();
  assert.ok(admitted.length > 0, 'there is an admitted population at all');
  assert.equal(
    admitted.length + collectScopedFiles('.css').length,
    collectAllStylePartials().length,
    'scoped + admitted is every partial the bundle is built from — no third bucket',
  );

  const perFile = new Map();
  const subFloor = [];
  let sub11 = 0;
  for (const file of admitted) {
    const rel = relPath(file);
    for (const h of findRawPxFontSizes(fs.readFileSync(file, 'utf8'), rel)) {
      if (h.exempt) continue;
      if (h.px >= 11) continue;
      sub11 += 1;
      perFile.set(rel, (perFile.get(rel) || 0) + 1);
      if (h.px < TYPE_LADDER_FLOOR_PX) {
        subFloor.push(`${rel}:${h.line} — 'font-size: ${h.value}' on '${h.selector}'`);
      }
    }
  }

  const breakdown = [...perFile.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([f, n]) => `  ${n.toString().padStart(3)}  ${f}`)
    .join('\n');
  const help = (label, actual, ceiling) => (
    `${label}: ${actual} (ceiling ${ceiling}).\n`
    + (actual > ceiling
      ? 'This went UP — a new sub-11px font-size landed in an admitted partial. Take a '
        + 'ladder rung (01-tokens.css:85-104), or change the CONTAINER so a rung fits.'
      : 'This went DOWN, which is the point — now lower the constant in this file to the '
        + 'new number so the ratchet holds at the new level.')
    + `\n\nPer file:\n${breakdown}`
  );

  assert.ok(sub11 <= ADMITTED_SUB11_CEILING, help('sub-11px sites in admitted partials', sub11, ADMITTED_SUB11_CEILING));
  assert.ok(subFloor.length <= ADMITTED_SUBFLOOR_CEILING,
    help(`sites below the ${TYPE_LADDER_FLOOR_PX}px ladder floor`, subFloor.length, ADMITTED_SUBFLOOR_CEILING)
    + `\n\nBelow the floor:\n  ${subFloor.join('\n  ')}`);
});

test('14. TYPE — the exception list is coherent (every row real, classified, and load-bearing)', () => {
  const problems = [];
  for (const e of TYPE_EXCEPTIONS) {
    for (const field of ['file', 'line_anchor', 'value', 'class', 'reason', 'ruled_by']) {
      if (!e[field] || typeof e[field] !== 'string') problems.push(`${e.file}/${e.line_anchor}: missing '${field}'`);
    }
    if (!RULED_TYPE_EXCEPTION_CLASSES.includes(e.class)) {
      problems.push(`${e.file}/${e.line_anchor}: class '${e.class}' is not a ruled class`);
    }
    if (e.class === 'busy-spinner') {
      problems.push(`${e.file}/${e.line_anchor}: busy-spinner belongs to check 15, not the type list`);
    }
    // The row must point at a real declaration ON DISK — including in files not
    // yet in SCOPE_MANIFEST, so a pre-registered row cannot rot unnoticed.
    const abs = path.join(ROOT, e.file);
    if (!fs.existsSync(abs)) { problems.push(`${e.file}: file does not exist`); continue; }
    const hits = findRawPxFontSizes(fs.readFileSync(abs, 'utf8'), e.file)
      .filter((h) => h.exempt && normalizeSelector(h.selector) === normalizeSelector(e.line_anchor));
    if (hits.length === 0) {
      problems.push(`${e.file}/${e.line_anchor}: no 'font-size: ${e.value}' declaration matches this row`);
    }
    // An uppercase-kicker row must actually be uppercase in the same rule.
    if (e.class === 'uppercase-kicker') {
      const raw = stripCssComments(fs.readFileSync(abs, 'utf8'));
      const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
      let ok = false;
      let m;
      while ((m = RULE_RE.exec(raw))) {
        if (normalizeSelector(m[1]) !== normalizeSelector(e.line_anchor)) continue;
        if (/text-transform\s*:\s*uppercase/i.test(m[2])) ok = true;
      }
      if (!ok) problems.push(`${e.file}/${e.line_anchor}: uppercase-kicker without text-transform: uppercase in the same rule`);
    }
  }
  assert.deepEqual(problems, [], `TYPE_EXCEPTIONS problems:\n${problems.join('\n')}`);
});

test('14. SELF-TEST — the type detector fires on the exact pre-fix sources U4.1a fixed', () => {
  // (a) VERBATIM `git show HEAD:renderer/social/styles/22-settings-b.css`
  //     lines 134-139 — F-06's worst offender, a 5.9px SVG node caption.
  const PRE_FIX_NODEMAP = `
.sn-nodemap .sn-ns {
  fill: var(--text-3);
  font-family: var(--font-mono);
  font-size: 5.9px;
  letter-spacing: 0.12em;
}
`;
  const nodemap = findRawPxFontSizes(PRE_FIX_NODEMAP, 'some/unlisted-file.css');
  assert.equal(nodemap.length, 1);
  assert.equal(nodemap[0].px, 5.9);
  assert.equal(nodemap[0].exempt, false,
    'in a file the exception row does not name, the 5.9px caption must NOT be exempt');
  assert.ok(nodemap[0].px < TYPE_LADDER_FLOOR_PX, 'and it must land below the hard floor');

  // (b) VERBATIM `git show HEAD:renderer/social/styles/20-music.css` lines
  //     863-871 — the 7.5px "no art" fallback label.
  const PRE_FIX_ART_NONE = `
.mrl-art--none {
  display: flex;
  font-family: var(--font-mono);
  font-size: 7.5px;
  letter-spacing: 0.05em;
}
`;
  const artNone = findRawPxFontSizes(PRE_FIX_ART_NONE, 'renderer/social/styles/20-music.css');
  assert.equal(artNone.length, 1);
  assert.equal(artNone[0].px, 7.5);
  assert.equal(artNone[0].exempt, false, 'visible fallback text is not exempt — it took a rung');

  // (c) VERBATIM `git show HEAD:renderer/social/styles/22-explore-aud.css`
  //     lines 519-523 — the 9px chart axis label.
  const PRE_FIX_AXL = `
.xa-axl {
  font-family: var(--font-mono);
  font-size: 9px;
  fill: var(--text-3);
}
`;
  const axl = findRawPxFontSizes(PRE_FIX_AXL, 'renderer/social/styles/22-explore-aud.css');
  assert.equal(axl.length, 1);
  assert.equal(axl[0].exempt, false,
    'the exception row pins the FIXED value (11px) — the pre-fix 9px must still fire');

  // (d) RETIRED (1.6 W3 CSS prune): this proved the exception mechanism on the
  //     22-settings-b.css `.sn-nodemap` SVG-unit rows, whose CSS was dead (no
  //     element emits .sn-nodemap) and is deleted; TYPE_EXCEPTIONS is empty now.

  // (e) NEGATIVE CONTROLS — a token, a rem, a keyword and a calc() are not
  //     raw px and must never enter the census.
  assert.deepEqual(findRawPxFontSizes('.a { font-size: var(--fs-kicker); }', 'x.css'), []);
  assert.deepEqual(findRawPxFontSizes('.a { font-size: 0.8rem; }', 'x.css'), []);
  assert.deepEqual(findRawPxFontSizes('.a { font-size: inherit; }', 'x.css'), []);
  assert.deepEqual(findRawPxFontSizes('.a { font-size: clamp(11px, 2vw, 13px); }', 'x.css'), []);
  // …and `!important` is a specificity modifier, not a size (check 5's precedent).
  assert.equal(findRawPxFontSizes('.a { font-size: 8px !important; }', 'x.css')[0].px, 8);
  // A comment mentioning a size is prose, not a declaration.
  assert.deepEqual(findRawPxFontSizes('/* was font-size: 7px */ .a { color: red; }', 'x.css'), []);
});

// ---------------------------------------------------------------------------
// 15. MOTION — no bare time literal in a transition/animation value.
//
// LAW: every beat rides the duration ladder (00-base.css:104-170), because the
// ladder is what the Motion preference re-points. 00-skins.css:99-160 rewrites
// --dur-* per profile; a literal `0.12s` is invisible to that rewrite, so
// `data-motion="instant"` — an accessibility setting — silently fails to reach
// it, and `data-motion="lively"` never reaches it either.
//
// MIXED DECLARATIONS ARE THE POINT. The detector reads the WHOLE value, not the
// first term, because the case that motivated it is 11-geo-map.css:60:
//
//     transition: opacity var(--dur), transform .2s cubic-bezier(.3, 1.25, .4, 1);
//
// Half tokenised, half not, in one declaration — a first-term check walks
// straight past it and a human reading the line sees `var(--dur)` and moves on.
//
// var(--tok, <fallback>) IS ALLOWED, and the fallback may be a literal: that is
// a resolution ORDER, not a bypass. If the token exists the profile still wins;
// if it has been deleted the fallback is what stops the rule collapsing. (Note
// the deliberate contrast with check 7, where the fallback form is the DANGEROUS
// one — there the token is BANNED, so a fallback resurrects the banned curve.
// Here the token is REQUIRED, so a fallback is a floor under it.)
//
// THE ALLOWLIST has two halves, both closed and both asserted below:
//   (a) BY ANIMATION NAME — check 10's ALLOWED_LOOPING_ANIMATION_NAMES, reused
//       rather than re-typed. A loop check 10 has already sanctioned as an
//       indeterminate busy indicator MUST keep a literal duration: a spinner
//       whose period tracks the Motion preference stops entirely under
//       `instant`, which turns a "work is running" signal into a lie. This is
//       the `busy-spinner` ruled class, and reusing check 10's set means the two
//       gates can never disagree about which loops are sanctioned.
//   (b) BY SITE — MOTION_EXCEPTIONS, for declarations that carry a time but no
//       animation name for (a) to match on.

const MOTION_EXCEPTIONS = [
  // 2026-09-24 optimize-16 (C1): the five `.eq-loader > i:nth-child(n)`
  // busy-spinner rows are gone — their only emitter
  // (screens/data/scrapers/view.js) was deleted, so the `.eq-loader` rules were
  // removed as dead CSS and the rows would name sites that no longer exist.
  {
    file: 'renderer/social/styles/00-base.css',
    line_anchor: '*, ::before, ::after',
    property: 'animation-duration',
    class: 'reduced-motion-killswitch',
    reason: 'Inside @media (prefers-reduced-motion: reduce). 0.001ms is the standard '
      + 'near-zero that kills motion while still firing transitionend/animationend so no '
      + 'JS that waits on them deadlocks. It cannot be a --dur-* rung: its whole job is to '
      + 'OVERRIDE every rung at once.',
    ruled_by: 'U4.1a (F-20) — reduced-motion-killswitch',
  },
  {
    file: 'renderer/social/styles/00-base.css',
    line_anchor: '*, ::before, ::after',
    property: 'transition-duration',
    class: 'reduced-motion-killswitch',
    reason: 'The transition half of the same reduced-motion override.',
    ruled_by: 'U4.1a (F-20) — reduced-motion-killswitch',
  },
  {
    file: 'renderer/social/styles/11-geo-map.css',
    line_anchor: '.wmap .wpop',
    property: 'animation-delay',
    class: 'phase-offset',
    reason: 'calc(var(--i, 0) * 36ms + 130ms) — a PHASE OFFSET across the set of map '
      + 'symbols, not a duration. The 36ms term is the interval BETWEEN symbols and the '
      + '130ms is the lead-in; both are arithmetic over the same sweep. The animation '
      + "itself now rides --dur-chart (F-20), so the beat tracks the Motion profile; "
      + 'expressing the offsets in --dur-* rungs as well would re-point one term of the '
      + 'arithmetic per profile and pull the sweep apart — the same reason the .eq-loader '
      + 'bars keep their literal delays.',
    ruled_by: 'B4/A2 (F-20 residual) — phase-offset',
  },
];

const RULED_MOTION_EXCEPTION_CLASSES = ['busy-spinner', 'reduced-motion-killswitch', 'phase-offset'];

const TIMED_PROPERTIES = [
  'transition', 'transition-duration', 'transition-delay',
  'animation', 'animation-duration', 'animation-delay',
];

// Blanks var(...) to a fixed point, so a literal inside a var() FALLBACK is
// never read as a bare literal. Nested fallbacks are why this loops.
function blankVarCalls(value) {
  let prev = null;
  let out = value;
  while (out !== prev) {
    prev = out;
    out = out.replace(/var\([^()]*\)/g, (m) => ' '.repeat(m.length));
  }
  return out;
}

const BARE_TIME_RE = /(^|[\s,(])(-?(?:\d+\.?\d*|\.\d+)m?s)(?=$|[\s,)])/;

// → [{ line, selector, property, value, time }] for every literal-duration
// declaration in `content` that neither half of the allowlist covers.
function findLiteralDurations(content, relFile) {
  const stripped = stripCssComments(content);
  const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
  const offenders = [];
  let m;
  while ((m = RULE_RE.exec(stripped))) {
    const selector = normalizeSelector(m[1]);
    const body = m[2];
    const DECL_RE = new RegExp(`(?:^|[;{\\s])(${TIMED_PROPERTIES.join('|')})\\s*:\\s*([^;}]+)`, 'g');
    let d;
    while ((d = DECL_RE.exec(body))) {
      const property = d[1];
      const value = d[2].trim();
      const bare = BARE_TIME_RE.exec(blankVarCalls(value));
      if (!bare) continue;
      // (a) allowlisted by the keyframe name check 10 already sanctioned.
      const name = animationNameOf(value);
      if (name && ALLOWED_LOOPING_ANIMATION_NAMES.has(name)) continue;
      // (b) allowlisted by site.
      const exempt = MOTION_EXCEPTIONS.some((e) => (
        e.file === relFile
        && normalizeSelector(e.line_anchor) === selector
        && e.property === property
      ));
      if (exempt) continue;
      offenders.push({
        line: lineAt(stripped, m.index),
        selector,
        property,
        value: value.replace(/\s+/g, ' '),
        time: bare[2],
      });
    }
  }
  return offenders;
}

test('15. MOTION — no bare time literal in a transition/animation value in scoped .css', () => {
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    for (const o of findLiteralDurations(fs.readFileSync(file, 'utf8'), relPath(file))) {
      offenders.push(
        `${relPath(file)}:${o.line} — literal duration '${o.time}' in `
        + `'${o.property}: ${o.value}' on '${o.selector}'. A literal does not track the Motion `
        + `preference (00-skins.css:99-160 re-points --dur-* per profile), so data-motion="instant" `
        + `never reaches it. Take the nearest --dur-* rung (00-base.css:104-170); var(--tok, ${o.time}) `
        + `is fine if you need a floor.`,
      );
    }
  }
  assert.deepEqual(offenders, [], `literal durations found in scoped CSS:\n${offenders.join('\n')}`);
});

/* ═══════════════════════════════════════════════════════════════════════════
   15b · THE SAME LADDER, OVER ALL SEVENTY-EIGHT PARTIALS

   Check 15 above is HARD over the 35 partials SCOPE_MANIFEST names. The
   Motion preference is an ACCESSIBILITY setting: `data-motion="instant"`
   re-points every --dur-* rung, and a literal duration is simply invisible to
   that rewrite. A gate that enforces this over less than half the stylesheet
   is making an accessibility claim it cannot support.

   Same shape as 14b: all 78 partials, with the newly-admitted population held
   to an EXACT-EQUALITY ratchet rather than to zero.

   EIGHT SITES WERE FIXED RATHER THAN COUNTED, the ones the sweep named:
     · 05-signal.css   the GLOBAL `.card` hover triple — 160ms three times over,
                       the single biggest literal site left — took --dur-hover.
     · 05-signal.css / 25-shell-motion.css   the 2.4s live-dot pulse was
                       DECLARED TWICE, in two files with no way to stay in step.
                       Deduped to one rule with two selectors; the loop itself
                       joins the sanctioned busy-indicator allowlist, where it
                       always belonged.
     · 11-geo-map.css  the `.52s` symbol pop — half-tokenised beside a
                       var(--dur) two rules above — took --dur-chart; its
                       per-symbol phase offset carries a ruled exception row.
     · 20-today.css    the 700ms drop flash took --dur-chart.
     · 22-today-w1.css two 0.55s bar growths took --dur-chart.
     · 22-today-w4.css the 0.14s slice-hover dim took --dur-hover.
   ═══════════════════════════════════════════════════════════════════════════ */

// Asserted with `<=` — may only decrease. At admission (B4/A2) the eight sites the sweep
// named were repaired first, so this is the residue after a real pass.
const ADMITTED_LITERAL_DURATION_CEILING = 0;    // ← set from the live census

test('15b. MOTION — the partials outside SCOPE_MANIFEST are admitted behind a census ratchet', () => {
  const admitted = collectAdmittedStylePartials();
  const offenders = [];
  for (const file of admitted) {
    for (const o of findLiteralDurations(fs.readFileSync(file, 'utf8'), relPath(file))) {
      offenders.push(`${relPath(file)}:${o.line} — '${o.time}' in '${o.property}: ${o.value}' on '${o.selector}'`);
    }
  }
  assert.ok(offenders.length <= ADMITTED_LITERAL_DURATION_CEILING,
    `literal durations in admitted partials: ${offenders.length} `
    + `(ceiling ${ADMITTED_LITERAL_DURATION_CEILING}).\n`
    + (offenders.length > ADMITTED_LITERAL_DURATION_CEILING
      ? 'This went UP. A literal does not track the Motion preference, so data-motion="instant" '
        + 'never reaches it — take the nearest --dur-* rung (00-base.css:104-195), or add a ruled '
        + 'MOTION_EXCEPTIONS row.'
      : 'This went DOWN, which is the point — lower the constant to the new number.')
    + `\n\n${offenders.join('\n')}`);
});

test('15. MOTION — the exception list is coherent and both allowlist halves stay closed', () => {
  const problems = [];
  for (const e of MOTION_EXCEPTIONS) {
    if (!RULED_MOTION_EXCEPTION_CLASSES.includes(e.class)) {
      problems.push(`${e.file}/${e.line_anchor}: class '${e.class}' is not a ruled class`);
    }
    if (!TIMED_PROPERTIES.includes(e.property)) {
      problems.push(`${e.file}/${e.line_anchor}: '${e.property}' is not a timed property`);
    }
    for (const field of ['reason', 'ruled_by']) {
      if (!e[field]) problems.push(`${e.file}/${e.line_anchor}: missing '${field}'`);
    }
    const abs = path.join(ROOT, e.file);
    if (!fs.existsSync(abs)) { problems.push(`${e.file}: file does not exist`); continue; }
    // Neutering probe, per row: with the row removed, the site MUST fire.
    const withoutRow = MOTION_EXCEPTIONS.filter((x) => x !== e);
    const saved = MOTION_EXCEPTIONS.splice(0, MOTION_EXCEPTIONS.length, ...withoutRow);
    const fires = findLiteralDurations(fs.readFileSync(abs, 'utf8'), e.file)
      .some((o) => o.selector === normalizeSelector(e.line_anchor) && o.property === e.property);
    MOTION_EXCEPTIONS.splice(0, MOTION_EXCEPTIONS.length, ...saved);
    if (!fires) {
      problems.push(
        `${e.file}/${e.line_anchor} (${e.property}): removing this row changes nothing — `
        + 'the row is decoration, or the site it names is gone',
      );
    }
  }
  assert.deepEqual(problems, [], `MOTION_EXCEPTIONS problems:\n${problems.join('\n')}`);
  // B4/A2 added `phase-offset` — an animation-delay that is arithmetic ACROSS
  // a set rather than a duration of its own. Its one row (11-geo-map.css's map
  // symbols) is the same shape as the .eq-loader bars' delays, which were
  // classified `busy-spinner` only because that was the loop they belonged to;
  // naming the real reason makes the class say what it is.
  assert.deepEqual(
    MOTION_EXCEPTIONS.map((e) => e.class).filter((c, i, a) => a.indexOf(c) === i).sort(),
    // 2026-09-24 optimize-16 (C1): 'busy-spinner' left with the dead .eq-loader rows.
    ['phase-offset', 'reduced-motion-killswitch'],
  );
});

test('15. SELF-TEST — the motion detector fires on the exact pre-fix sources U4.1a fixed', () => {
  const F = 'renderer/social/styles/x.css';

  // (a) VERBATIM `git show HEAD:renderer/social/styles/11-geo-map.css` lines
  //     57-61 — THE MIXED DECLARATION. Half tokenised, half literal.
  const PRE_FIX_MIXED = `
.wmap .sym {
  transform-box: fill-box;
  transition: opacity var(--dur), transform .2s cubic-bezier(.3, 1.25, .4, 1);
}
`;
  const mixed = findLiteralDurations(PRE_FIX_MIXED, F);
  assert.equal(mixed.length, 1, 'the mixed declaration must fire exactly once');
  assert.equal(mixed[0].time, '.2s');
  assert.ok(/var\(--dur\)/.test(mixed[0].value), '…and the message must show the tokenised half beside it');

  // (b) VERBATIM `git show HEAD:renderer/social/styles/20-playlisting.css`
  //     line 372 — two literals in one comma-separated transition.
  assert.equal(
    findLiteralDurations('.pc-dismiss { transition: background 0.12s, color 0.12s; }', F).length, 1,
    'a declaration with two literals is one offending declaration');

  // (c) VERBATIM `git show HEAD:renderer/social/styles/20-music.css` line 163.
  assert.equal(findLiteralDurations('.mc-card-chev { transition: opacity 0.15s ease; }', F)[0].time, '0.15s');

  // (d) ms as well as s; and a bare `animation-duration` longhand.
  assert.equal(findLiteralDurations('.a { transition: transform 120ms ease; }', F)[0].time, '120ms');
  assert.equal(findLiteralDurations('.a { animation-duration: 3s; }', F)[0].time, '3s');

  // (e) NEGATIVE CONTROLS.
  assert.deepEqual(findLiteralDurations('.a { transition: opacity var(--dur) var(--ease); }', F), [],
    'a fully tokenised declaration must not fire');
  assert.deepEqual(findLiteralDurations('.a { transition: opacity var(--dur, 0.18s); }', F), [],
    'a literal inside a var() FALLBACK is a floor under the token, not a bypass');
  assert.deepEqual(findLiteralDurations('.a { transition: opacity var(--dur, var(--dur-fast, 0.12s)); }', F), [],
    '…including through a NESTED fallback');
  assert.deepEqual(findLiteralDurations('.a { transition: transform var(--dur) cubic-bezier(.3, 1.25, .4, 1); }', F), [],
    'a cubic-bezier() curve carries no time and must not be misread as one');
  assert.deepEqual(findLiteralDurations('.a { width: 12s; }', F), [],
    'only timed properties are scanned');
  assert.deepEqual(findLiteralDurations('/* transition: opacity 0.3s */ .a { color: red; }', F), [],
    'a comment is prose');

  // (f) THE BUSY-SPINNER ALLOWLIST, both directions — the same file, opposite
  //     verdicts, which is the whole point of the allowlist (check 10's own
  //     self-test (d) makes the identical contrast for loops).
  assert.deepEqual(findLiteralDurations('.spin { animation: spin 1s linear infinite; }', F), [],
    'a check-10-sanctioned indeterminate busy indicator keeps its literal period');
  assert.equal(findLiteralDurations('.a { animation: drift 1s linear infinite; }', F).length, 1,
    '…and an unsanctioned loop with the identical shape still fires');
  assert.deepEqual(findLiteralDurations('.b { animation: eq-bounce 0.8s var(--ease-standard) infinite; }', F), [],
    'the allowlist reads the real keyframe name past a var()');
});

// ---------------------------------------------------------------------------
// 16. SPACING — raw px in padding/margin/gap (RATCHET, by ruling).
//
// LAW: spacing comes off the --space-* scale. 0, auto and % are always fine
// (they are structural, not spatial choices), and so is anything inside a
// function — calc(100% - var(--space-4)) reads a token, and a shadow/gradient
// offset is not spacing at all.
//
// WHY THIS IS A CEILING AND NOT ZERO — stated plainly rather than skipped.
// The census at U4.1a is 1496 declarations across 28 scoped partials. That is
// not one unit's work, and there is no honest way to assert zero today. The two
// dishonest options were (i) leave spacing unchecked, which is how 1494 got
// here, and (ii) scope the check to a couple of clean files and call it green.
// This takes the third: count ALL of it, pin the exact number, and let the
// number be the finding. The ceiling can only ever be edited DOWNWARD, and any
// new raw-px spacing declaration fails this test the day it lands.
//
// This is a ratchet, not an amnesty. It is written here so the next reader sees
// the debt, not so they stop seeing it.
//
// U4.1b: 1496 -> 1030 (466 declarations folded onto the --space-* scale,
// 4/8/12/16/20/24/32/48px -> var(--space-1..8), plus bare 0px -> 0 wherever it
// rode alongside a convertible sibling in the same shorthand). The conversion
// ran ONLY where every bare px number in a declaration matched the scale
// exactly — a shorthand like `padding: 4px 6px` was left whole, because
// tokenising the 4 and leaving the 6 raw would still fail this same census
// (the 6 keeps the declaration flagged) while hiding half the debt behind a
// var(). The 1030 that remain are dominated by values one CSS pixel off a rung
// in either direction (6/10/14/18px — 496 sites between them) plus a long
// tail of one-off geometry (odd single-digit and negative values, a handful
// of decimals). Per this unit's brief, a 6px or 10px gap is not an honest
// --space-1/--space-2/--space-3 decision without a visual check this sweep
// did not do — bending it would be exactly the "3px optical nudge is not
// --space-1" mistake the brief calls out by name. Left as ratchet debt.
//
// 1030 -> 1036 when 22-settings-b.css entered SCOPE_MANIFEST below (it added
// 14 raw-px spacing declarations; 8 of them converted cleanly onto the scale
// by the same rule, netting +6).
// 919 -> 918, owner ruling 10.6a (2026-08-27): the Explore segment rail
// rewrite tokenized `.xseg-tab`'s own raw `padding: 6px 22px` onto
// `var(--space-2) var(--space-3)` while it was already being rewritten for
// the row->rail axis flip (the new `gap`/`padding` declarations the rail item
// needed were written as `--space-*` tokens from the start, so they add zero
// new raw-px hits), netting one fewer than before.
// 918 -> 906, U27 (2026-09-24 optimize-16): re-censused when the ratchet
// became `<=`; spacing passes since 10.6a had already tokenised 12 sites.
const RAW_PX_SPACING_CEILING = 906;

const SPACING_PROPERTIES = [
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'padding-block', 'padding-inline',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'margin-block', 'margin-inline',
  'gap', 'row-gap', 'column-gap',
];

// Blanks any functional notation to a fixed point: a px inside calc()/clamp()/
// min()/max()/var() is arithmetic around a token, not a raw spacing choice.
function blankAllFunctions(value) {
  let prev = null;
  let out = value;
  while (out !== prev) {
    prev = out;
    out = out.replace(/[a-zA-Z-]+\([^()]*\)/g, (m) => ' '.repeat(m.length));
  }
  return out;
}

function findRawPxSpacing(content) {
  const stripped = stripCssComments(content);
  const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
  const hits = [];
  let m;
  while ((m = RULE_RE.exec(stripped))) {
    const selector = normalizeSelector(m[1]);
    const DECL_RE = new RegExp(`(?:^|[;{\\s])(${SPACING_PROPERTIES.join('|')})\\s*:\\s*([^;}]+)`, 'g');
    let d;
    while ((d = DECL_RE.exec(m[2]))) {
      const value = d[2].trim();
      if (!/-?[\d.]+px/.test(blankAllFunctions(value))) continue;
      hits.push({ line: lineAt(stripped, m.index), selector, property: d[1], value: value.replace(/\s+/g, ' ') });
    }
  }
  return hits;
}

test('16. SPACING — raw-px padding/margin/gap ratchet (census ceiling; may only decrease)', () => {
  let total = 0;
  const byFile = [];
  for (const file of collectScopedFiles('.css')) {
    const n = findRawPxSpacing(fs.readFileSync(file, 'utf8')).length;
    if (n) byFile.push(`  ${relPath(file)}: ${n}`);
    total += n;
  }
  assert.ok(
    total <= RAW_PX_SPACING_CEILING,
    `raw-px spacing declarations: ${total} (ceiling ${RAW_PX_SPACING_CEILING}).\n`
    + (total > RAW_PX_SPACING_CEILING
      ? 'This went UP. A new raw-px padding/margin/gap landed in a scoped partial — take a '
        + '--space-* step instead of typing a number.'
      : 'This went DOWN, which is the point — now lower RAW_PX_SPACING_CEILING in '
        + 'tests/v5-design-gate.test.js to the new number so the ratchet holds at the new level.')
    + `\nper file:\n${byFile.join('\n')}`,
  );
});

test('16. SELF-TEST — the spacing detector counts what it claims to count', () => {
  assert.equal(findRawPxSpacing('.a { padding: 12px; }').length, 1);
  assert.equal(findRawPxSpacing('.a { margin: 0 auto 8px; }').length, 1);
  assert.equal(findRawPxSpacing('.a { gap: 6px 12px; }').length, 1);
  assert.equal(findRawPxSpacing('.a { padding-inline: 10px; }').length, 1);
  // NEGATIVE CONTROLS — tokens, structural values, and px living inside a
  // function or a non-spacing property are all outside the census.
  assert.deepEqual(findRawPxSpacing('.a { padding: var(--space-4) var(--space-2); }'), []);
  assert.deepEqual(findRawPxSpacing('.a { margin: 0 auto; }'), []);
  assert.deepEqual(findRawPxSpacing('.a { gap: 0; }'), []);
  assert.deepEqual(findRawPxSpacing('.a { padding: 0 8%; }'), []);
  assert.deepEqual(findRawPxSpacing('.a { padding: calc(var(--space-4) - 2px); }'), [],
    'arithmetic around a token is a token expression, not a raw spacing choice');
  assert.deepEqual(findRawPxSpacing('.a { box-shadow: 0 2px 6px black; }'), [],
    'a shadow offset is not spacing');
  assert.deepEqual(findRawPxSpacing('/* padding: 4px */ .a { color: red; }'), []);
});

// ---------------------------------------------------------------------------
// 17. WORKBENCH CONVERGENCE (F-16) — every route chassis resolves its evidence
//     rail through the shared workbench properties, not through a literal.
//
// LAW (DESIGN-SPEC.md §"The workbench grammar"): the product has ONE evidence-
// rail measure and ONE wide-width budget for it. Six route chassis rules used
// to type `340px` and four used to type the `clamp(340px, …)` themselves; a
// seventh route added tomorrow would have typed a seventh copy. They now all
// read `var(--wb-rail-w)` / `var(--wb-rail-w-wide)` from 08-workbench.css.
//
// This check is deliberately NARROW. It does not police every fixed track in
// the product — a lead rail, a nav rail and an editing dock are different
// objects with different jobs, and pretending otherwise is how a shared token
// becomes a lie. It polices exactly one thing: the 340px evidence rail must
// not be re-typed. Anything that is genuinely not that rail is listed as an
// exception below WITH ITS REASON, and the exception list is asserted to be
// exhaustive, so a new literal cannot hide behind it.

// The rail measure and its wide-width ceiling, as literals — spelled here so
// this test fails if someone re-types them in a route partial, and so the
// numbers in this test cannot silently drift from the ones in the partial.
const WB_RAIL_LITERAL = '340px';

// A fixed grid track that is NOT the evidence rail. Each row names the file,
// the selector, the measure, and why it is a different object.
const WORKBENCH_TRACK_EXCEPTIONS = [
  {
    file: 'renderer/social/styles/20-music.css',
    selector: '.mus-page--3',
    measure: '400px',
    reason:
      'LEAD rail, not an evidence rail. Music opens on a catalog list that is the '
      + 'subject of the page, not supporting evidence for it; it is wider than every '
      + 'evidence rail in the product and always has been. Naming it --wb-rail-w '
      + 'would assert a convergence that does not exist.',
  },
  // 2026-09-24 optimize-16 Rail Q: the 220px Settings nav rail is retired (one sidebar), so
  // its '.sn-page' track exception is deleted, as this list's own rule demands.
  {
    file: 'renderer/social/styles/20-today.css',
    selector: '.board-page.editing .board-wrap',
    measure: '320px',
    reason:
      'EDITING dock, not an evidence rail: it exists only in board edit mode, holds '
      + 'the widget gallery, and is absent from the read-only briefing board entirely.',
  },
];

// The chassis rules that MUST consume the shared properties, as
// (file, selector-substring) pairs — the exact six F-16 measured.
const WORKBENCH_CHASSIS = [
  ['renderer/social/styles/20-content.css', '.ctnt-page.view-posts'],
  ['renderer/social/styles/20-content.css', '.ctnt-page.view-table'],
  ['renderer/social/styles/20-content.css', '.ctnt-page.view-cal'],
  ['renderer/social/styles/20-explore.css', '.expl-chassis .xpage'],
  ['renderer/social/styles/22-connections-right.css', '.cnxb .cnx-cols'],
  ['renderer/social/styles/20-music.css', '.mus-page--3'],
];

// Every `grid-template-columns` declaration in a scoped .css file, with its
// selector, its line, and the at-rule prelude it sits inside — comments blanked
// so a measure quoted in prose is not a declaration.
//
// The at-rule context is load-bearing here and not decoration. Each of these
// chassis carries NARROWING breakpoints below the shared measure (Content at
// 1420/1080/900, Music at ~1240, Explore and Connections at 1180) whose whole
// job is to abandon the shared rail and reflow — a `max-width` rule typing
// `216px minmax(0,1fr) 264px` is not a copy of the rail measure, it is the
// route's own documented collapse. Only the BASE rule and the `min-width`
// wide-width budget are held to the shared property.
function findGridTrackDecls(content) {
  const stripped = stripCssComments(content);
  const out = [];
  const stack = []; // at-rule preludes, innermost last
  let i = 0;
  let chunkStart = 0;
  while (i < stripped.length) {
    const ch = stripped[i];
    if (ch === '{') {
      const prelude = stripped.slice(chunkStart, i).trim().replace(/\s+/g, ' ');
      if (prelude.startsWith('@')) {
        stack.push(prelude);
        out.push({ __open: 'at' });
      } else {
        // A style rule: its body runs to the matching close brace, and these
        // stylesheets do not nest style rules, so a flat scan is exact.
        let depth = 1;
        let j = i + 1;
        while (j < stripped.length && depth > 0) {
          if (stripped[j] === '{') depth++;
          else if (stripped[j] === '}') depth--;
          j++;
        }
        const body = stripped.slice(i + 1, j - 1);
        const selector = normalizeSelector(prelude);
        const DECL_RE = /(?:^|[;{\s])grid-template-columns\s*:\s*([^;}]+)/g;
        let d;
        while ((d = DECL_RE.exec(body))) {
          out.push({
            line: lineAt(stripped, i),
            selector,
            value: d[1].trim().replace(/\s+/g, ' '),
            at: stack.join(' '),
          });
        }
        i = j;
        chunkStart = i;
        continue;
      }
      i++;
      chunkStart = i;
      continue;
    }
    if (ch === '}') {
      if (stack.length) stack.pop();
      i++;
      chunkStart = i;
      continue;
    }
    i++;
  }
  return out.filter((e) => !e.__open);
}

test('17. WORKBENCH — every measured chassis resolves its rail through the shared property', () => {
  const missing = [];
  for (const [file, selector] of WORKBENCH_CHASSIS) {
    const abs = path.join(ROOT, file);
    assert.ok(fs.existsSync(abs), `${file} is missing — the F-16 chassis list is stale`);
    const decls = findGridTrackDecls(fs.readFileSync(abs, 'utf8'))
      .filter((d) => d.selector.includes(selector))
      // Narrowing breakpoints are each route's own documented collapse, not a
      // copy of the shared rail — see findGridTrackDecls above.
      .filter((d) => !/max-width/.test(d.at));
    assert.ok(decls.length > 0, `${file}: no grid-template-columns found for ${selector}`);
    for (const d of decls) {
      // Base rule AND the >=1600px wide-width budget must both name a
      // --wb-rail-w* property.
      if (!/var\(--wb-rail-w/.test(d.value)) {
        missing.push(`${file}:${d.line} ${selector}${d.at ? ' [' + d.at + ']' : ''} => ${d.value}`);
      }
    }
  }
  assert.deepEqual(
    missing, [],
    'These chassis declarations do not read the shared workbench rail property.\n'
    + 'Consume var(--wb-rail-w) / var(--wb-rail-w-wide) from '
    + 'renderer/social/styles/08-workbench.css instead of typing a measure:\n'
    + missing.join('\n'),
  );
});

test('17. WORKBENCH — the shared properties are declared exactly once, in the workbench partial', () => {
  const wb = path.join(ROOT, 'renderer/social/styles/08-workbench.css');
  assert.ok(fs.existsSync(wb), '08-workbench.css must exist — it is the property owner');
  const src = fs.readFileSync(wb, 'utf8');
  for (const prop of ['--wb-rail-w', '--wb-rail-w-wide', '--wb-gutter', '--wb-pane-pad']) {
    assert.ok(
      new RegExp(`^\\s*${prop}\\s*:`, 'm').test(stripCssComments(src)),
      `${prop} must be declared in 08-workbench.css`,
    );
  }
  // No OTHER scoped partial may declare them. A route that needs a different
  // measure declares a scoped OVERRIDE — and that override belongs in
  // 08-workbench.css beside the default, where the exception is visible.
  const strays = [];
  for (const file of collectScopedFiles('.css')) {
    if (relPath(file) === 'renderer/social/styles/08-workbench.css') continue;
    const stripped = stripCssComments(fs.readFileSync(file, 'utf8'));
    if (/^\s*--wb-[a-z-]+\s*:/m.test(stripped)) strays.push(relPath(file));
  }
  assert.deepEqual(
    strays, [],
    'Workbench properties are declared outside 08-workbench.css. The point of the '
    + 'grammar is that the measure and every exception to it live in one file:\n'
    + strays.join('\n'),
  );
});

test('17. WORKBENCH — no un-declared re-typing of the evidence-rail measure in a chassis grid', () => {
  // Any scoped `grid-template-columns` that types the rail literal is either an
  // exception row above (a different object) or a regression.
  const exceptionKeys = new Set(
    WORKBENCH_TRACK_EXCEPTIONS.map((e) => `${e.file}|${e.selector}`),
  );
  const offenders = [];
  for (const file of collectScopedFiles('.css')) {
    const rel = relPath(file);
    for (const d of findGridTrackDecls(fs.readFileSync(file, 'utf8'))) {
      if (!d.value.includes(WB_RAIL_LITERAL)) continue;
      // `minmax(340px, 1fr)` / `repeat(auto-fill, minmax(340px, 1fr))` is a CARD
      // grid floor, not a rail track — it has no fixed track at all.
      if (/repeat\(|auto-fill|auto-fit/.test(d.value)) continue;
      if (exceptionKeys.has(`${rel}|${d.selector}`)) continue;
      offenders.push(`${rel}:${d.line} ${d.selector} => ${d.value}`);
    }
  }
  assert.deepEqual(
    offenders, [],
    `A chassis grid types ${WB_RAIL_LITERAL} instead of reading var(--wb-rail-w):\n`
    + offenders.join('\n'),
  );
});

test('17. WORKBENCH — the track-exception list stays honest (every row real and reasoned)', () => {
  const problems = [];
  for (const e of WORKBENCH_TRACK_EXCEPTIONS) {
    const abs = path.join(ROOT, e.file);
    if (!fs.existsSync(abs)) { problems.push(`${e.file}: file is gone`); continue; }
    const decls = findGridTrackDecls(fs.readFileSync(abs, 'utf8'))
      .filter((d) => d.selector.includes(e.selector) && d.value.includes(e.measure));
    if (decls.length === 0) {
      problems.push(
        `${e.file} ${e.selector}: no grid-template-columns still carries ${e.measure} — `
        + 'the exception is stale and should be deleted, not kept',
      );
    }
    if (!e.reason || e.reason.length < 60) {
      problems.push(`${e.file} ${e.selector}: an exception without a real reason is an amnesty`);
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('17. SELF-TEST — the grid-track detector reads selectors and values, not prose', () => {
  assert.deepEqual(
    findGridTrackDecls('.a { grid-template-columns: minmax(0,1fr) 340px; }'),
    [{ line: 1, selector: '.a', value: 'minmax(0,1fr) 340px', at: '' }],
  );
  // The at-rule context is captured, and only for the rules inside it.
  const nested = findGridTrackDecls(
    '.a { grid-template-columns: 1fr 340px; }\n'
    + '@media (max-width: 900px) { .a { grid-template-columns: 1fr; } }',
  );
  assert.deepEqual(nested.map((d) => d.at), ['', '@media (max-width: 900px)']);
  assert.deepEqual(findGridTrackDecls('/* grid-template-columns: 340px */ .a { color: red; }'), []);
  assert.deepEqual(
    findGridTrackDecls('.a { grid-template-columns: var(--wb-rail-w); }')[0].value,
    'var(--wb-rail-w)',
  );
});

Object.assign(module.exports, {
  ALLOWED_LOOPING_ANIMATION_NAMES,
  ODOMETER_ALLOWLIST,
  TYPE_EXCEPTIONS,
  MOTION_EXCEPTIONS,
  findLoopingAnimations,
  findMountStagger,
  findDualAxis,
  findAnimatedNumerals,
  findRawPxFontSizes,
  findLiteralDurations,
  findRawPxSpacing,
});
