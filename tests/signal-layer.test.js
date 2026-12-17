'use strict';

// signal-layer.test.js — Guards for the v5 Signal global layer (05-signal.css)
// and the §2 eyebrow map. Four coverage areas:
//   (a) 05-signal.css exists in the partials directory and sorts after 00-* /
//       before 10-* (lex order = bundle order via build-css.mjs).
//   (b) 05-signal.css contains no hardcoded hex (#xxxxxx) or rgb() colors —
//       only var(), color-mix(), transparent, or the white keyword (same rule
//       as 20-team.css, enforced here for parity).
//   (c) Every screen in the §2 eyebrow map renders its eyebrow text when given
//       a minimal VM.
//   (d) Dashboard empty state renders .sig-rings + .sig-empty-headline.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const STYLES_DIR = path.join(__dirname, '..', 'renderer', 'social', 'styles');
const SIGNAL_CSS = path.join(STYLES_DIR, '05-signal.css');

// ── (a) Bundle order ─────────────────────────────────────────────────────────

test('signal layer: 05-signal.css exists', () => {
  assert.ok(fs.existsSync(SIGNAL_CSS), '05-signal.css must exist in styles/');
});

test('signal layer: 05-signal.css sorts after 00-* and before 10-* (lex order = bundle order)', () => {
  const files = fs.readdirSync(STYLES_DIR).filter((f) => f.endsWith('.css')).sort();
  const idx = files.indexOf('05-signal.css');
  assert.notEqual(idx, -1, '05-signal.css not found');
  const last00 = Math.max(...files.filter((f) => f.startsWith('00-')).map((f) => files.indexOf(f)));
  const first10 = Math.min(...files.filter((f) => f.startsWith('10-') || f.startsWith('12-')).map((f) => files.indexOf(f)));
  assert.ok(idx > last00, `05-signal.css (idx ${idx}) must come after last 00-* (idx ${last00})`);
  assert.ok(idx < first10, `05-signal.css (idx ${idx}) must come before first 10-* (idx ${first10})`);
});

// ── (b) No hardcoded colors ──────────────────────────────────────────────────

test('signal layer: 05-signal.css contains no hardcoded hex or rgb() colors', () => {
  const css = fs.readFileSync(SIGNAL_CSS, 'utf8');
  // Strip block comments before checking — allowlist applies to declaration values only.
  let stripped = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 2;
    } else {
      stripped += css[i++];
    }
  }
  const hexMatch = stripped.match(/#[0-9a-fA-F]{3,8}\b/);
  assert.strictEqual(hexMatch, null, `hardcoded hex found: ${hexMatch && hexMatch[0]}`);
  const rgbMatch = stripped.match(/\brgb\s*\(/);
  assert.strictEqual(rgbMatch, null, `rgb() literal found — use color-mix or var() tokens instead`);
});

// ── (c) Eyebrow map — every §2 screen renders its eyebrow ───────────────────

async function loadModule(relPath) {
  return import('file://' + path.resolve(__dirname, '..', relPath));
}

// V5 Today (docs/v5-redesign) then U-90/U-91 (W4, U20-SWAP-RECIPE.md — THE
// TODAY SWAP): the briefing masthead's own themed eyebrow ("The Briefing" →
// later "Today") is gone twice over — the briefing page it lived on is
// deleted, and the customizable widget board that replaced it (view.js's
// renderTodayBoardPage) has no masthead/eyebrow concept at all.
//
// 2026-09-27 optimize-16 today (owner-approved Today-brief mock, part A):
// THE KICKER PILLS ROW IS ALSO CUT (`#pkick` no longer renders at all — see
// tests/u64-content-grounding.test.js's "ONE masthead emitter" pin). The
// week's own masthead (`todayHeadHTML`, brief-view.js) is the page header now
// (Task 13: one pageHead, always); with no vm and no board resolved
// there is nothing to name the route at all — the switcher's honest empty
// form renders alone, which is the true absence of an eyebrow, not a
// substitute for one.
test('signal layer eyebrow: today with no vm and no board renders no kicker/eyebrow, only the honest empty form', async () => {
  const { renderTodayBoardPage } = await loadModule('renderer/social/screens/today/view.js');
  const html = renderTodayBoardPage(null, {}, { ready: false, items: [] });
  assert.ok(!/id="pkick"|id="kickrow"/.test(html), 'no kicker/eyebrow survives — the surface has nothing to name the route with');
  assert.match(html, /class="board-empty absence-plate"/);
  assert.match(html, /class="kit-empty"/);
});

// The masthead itself — the surviving "identity line" — names the week
// (H1 "Today"/date range), not the route, and only renders when a brief vm
// is present.
test('signal layer eyebrow: today\'s pageHead is the one header once a brief vm resolves, never a themed eyebrow', async () => {
  const { renderTodayBoardPage } = await loadModule('renderer/social/screens/today/view.js');
  const html = renderTodayBoardPage({ brief: { masthead: { line: null, firstRun: 'No captures yet for Elias Thorne III.' } } }, {}, { ready: true, items: [] });
  assert.match(html, /<header class="pa-head">/);
  assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
  assert.match(html, /<h1 class="pa-title">Today<\/h1>/);
  assert.ok(!/tb-masthead|tb-brief/.test(html), 'the brief band is gone');
  assert.ok(!/class="[^"]*\beyebrow\b/.test(html), 'no themed eyebrow class — B151/eyebrow-map convention does not apply to this screen');
});

// S2-X4: the standalone Trends screen ("Momentum" eyebrow) retired — Explore
// (screens/explore/view.js) originally replaced it with its own eyebrow
// copy, "Analyst workspace · Preview". That copy lived in the RETAINED
// series-builder region (`renderBuilderBody`'s own header), which FR-14-CODE
// (2026-08-18, SD-U50-1 CLOSED) deleted outright — the ported chassis that
// now owns the whole page has no pageHeader/eyebrow concept at all (mirrors
// the "compare renders no nested page-head chrome (eyebrow retired)" sibling
// test below and the "today" kicker test above it: the topbar owns the
// route title, per this same file's V5 REDESIGN note). FR-14-TESTS
// (2026-08-18) transcribes this the same way those two were already
// transcribed — assert the eyebrow copy is GONE, and assert the chassis's
// own real, surviving markup (the segments nav) in its place.
// 2026-09-27 optimize-16 nav: the chassis's own segments nav (`.xseg-wrap`,
// question-bar.js's renderSegments()) is ITSELF retired from this render —
// Audience/Reports are sidebar-only doors now and Investigations/Compare are
// ⌘K-only (layout/shell.js SIDEBAR_TREE, core/nav-index.js's cmd-ask-open /
// cmd-compare-open) — so there is no in-page nav left to assert in the
// eyebrow's place, only its absence alongside the eyebrow's.
test('signal layer eyebrow: explore renders no legacy "Analyst workspace" eyebrow, and no in-page segments nav either (both are sidebar/⌘K doors now)', async () => {
  const { renderExploreView } = await loadModule('renderer/social/screens/explore/view.js');
  const html = renderExploreView(null, {});
  assert.doesNotMatch(html, /Analyst workspace/, 'the retained-builder eyebrow is deleted, not merely hidden');
  assert.doesNotMatch(html, /class="xseg-wrap" aria-label="Explore segments"/, 'the in-page segments nav no longer renders — it duplicated the sidebar');
  assert.match(html, /class="page expl-screen expl-chassis"/, 'the chassis itself still renders');
});

// TASK 6-COMPARE (docs/v5-redesign/OVERNIGHT-SHELL-REDESIGN): the internal
// pageHeader('Compare', …, { eyebrow: 'Head to Head' }) mini-header (the
// source of the old "Head to Head" eyebrow this test used to pin) is
// dropped. compare-view.js renders INSIDE Explore's own canvas
// (screens/explore/view.js's renderCompareCanvas), already under Explore's
// OWN top-level eyebrow ("Analyst workspace", pinned above) — a second
// nested eyebrow/page-head doubled page chrome and was this file's only
// Fraunces source. Compare mode now renders zero `.page-head`/`.ph-title`
// markup of its own; the eyebrow-map convention no longer applies to it.
// 'signal layer eyebrow: compare renders no nested page-head chrome' — RETIRED
// WITH THE VIEW (S9 · U1). compare-view.js is deleted
// (docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3), so there is no module left
// that could render a nested page-head. The no-double-chrome rule this case
// guarded still binds on every surviving screen — see the sweep above, which
// includes Explore's own view — and the "Head to Head" copy it forbade is now
// absent from the tree entirely rather than merely absent from one render.

// S3-T4: screens/calendar/view.js (eyebrow "Release Rhythm") retired for
// Timeline's own "Cross-domain" eyebrow. RUL-07 (U-90, W4) then KILLS
// Timeline itself — removed from the IA, not hidden; screens/timeline/**
// and styles/20-timeline.css no longer exist. There is no third screen to
// repoint an eyebrow test to: Timeline's calendar surface was already
// legitimately rehomed into Content (whose own "Post library" eyebrow is
// pinned two tests below), and Content's calendar view renders no eyebrow
// of its own — it is a Library sub-view under Content's ONE eyebrow, not a
// second screen with a competing one. No surviving subject; test removed
// rather than left red against a deleted module.


// U4.3/U1.1b: the scrapers eyebrow pin retired with the tree —
// screens/data/scrapers/view.js is deleted outright (R3), not KEEP-DORMANT.

// S5-M4 (THE MUSIC SWAP): relocated under screens/music/catalog/view.js — no
// standalone Discography route anymore (Catalog pill).
// V5 TASK 3-CATALOG (overnight-shell unit 3): Catalog dropped its own
// pageHeader (the topbar now owns the "Music" route title + the Catalog
// pill) — the themed "The Catalog" eyebrow retired along with it. The new
// masthead's own eyebrow text is "Momentum-ranked catalog" (renderMasthead,
// catalog/view.js) — a genuinely different copy, not a renamed/relocated one.
// 2026-09-25 optimize-16 w2a1 (u24): the eyebrow is retired with the Catalog
// report (DESIGN-1.6 §5.4, §1.1 "Uppercase and kickers": no kicker rows); the
// report's title is plain sans 26/650 "Catalog" (· week to {date} when known).
test('signal layer eyebrow: discography renders the plain "Releases" title and no eyebrow', async () => {
  const { renderDiscographyView } = await loadModule('renderer/social/screens/music/catalog/view.js');
  const html = renderDiscographyView(null, {});
  assert.match(html, /<h1 class="pa-title">Releases<\/h1>/);
  assert.doesNotMatch(html, /Momentum-ranked catalog/);
});

// S5-M4: relocated under screens/music/pitching/view.js — no standalone
// Playlisting route anymore (Pitching pill).
test('signal layer title: Pitching renders its sentence-case screen title, no eyebrow', async () => {
  // 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk is retired; the screen title is "Pitching",
  // matching the sidebar name (DESIGN-1.6 §4.8), with no authored eyebrow.
  const { renderPlaylistingView } = await loadModule('renderer/social/screens/music/pitching/view.js');
  const html = renderPlaylistingView(null, { playlistingFilter: { status: '', platform: '' } });
  assert.match(html, /<h1 class="pa-title">Pitching<\/h1>/);
  assert.doesNotMatch(html, /eyebrow/);
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// V5 TASK 7-EXPORT eyebrow coverage RETIRED (S9-EXPLORE-REDESIGN.md §2.5b,
// U10): it pinned the export workbench view's own nested page-head chrome
// (or rather, the deliberate absence of it) — screens/data/export/view.js and
// the 'export' route it rendered for are deleted. Explore › Report
// (screens/explore/report/**) owns this capability's masthead posture now,
// out of this file's scope.

// OVERNIGHT-SHELL-REDESIGN unit 9 (bucket R, ruling U9-R7): Roster dropped its
// `pageHeader(..., { eyebrow: 'The Roster' })` masthead for exactly the reason
// Catalog/Settings/Export dropped theirs — the topbar owns the route title, and
// a title-cased authored eyebrow over a routine surface is the chrome the theme
// retired ("no uppercase mono eyebrows on routine sections"). The new masthead's
// eyebrow is a dry mono description of what the screen IS, not a themed name for
// it, and the screen is deliberately Fraunces-free.
test('signal layer eyebrow: roster renders no themed "The Roster" eyebrow, only a dry mono description', async () => {
  const { renderRoster } = await loadModule('renderer/social/screens/roster/view.js');
  const html = renderRoster({ state: 'empty', artists: [], count: 0 }, { collectRole: 'writer' });
  assert.ok(!html.includes('The Roster'), 'the themed "The Roster" eyebrow copy must be gone');
  assert.ok(!html.includes('ph-eyebrow'), 'roster must not render its own .ph-eyebrow chrome');
  // 2026-09-25 optimize-16 w2b1 (u210): DESIGN-1.6 §5.10 gives Roster its own
  // sans screen title and a question lede (§4.8), not the mono descriptor.
  assert.match(html, /<h1 class="rst-title">Roster<\/h1>/);
  assert.match(html, /Is each artist growing\?/);
});

// OVERNIGHT-SHELL-REDESIGN unit 8 (TASK 8-SETTINGS): Settings dropped its own
// pageHeader (the "Mission Control" `.ph-eyebrow` + "Settings" `<h1>`) — it's
// account-menu-homed, not a primary topbar route (KICKOFF §4.1), so there is
// no route title to echo (mirrors the Data screen's own unit-7 precedent,
// and the Sync/Export "eyebrow retired" tests directly above). settingsShell
// also dropped its 2nd `subtitle` parameter, since nothing renders it anymore.
//
// UNIT-8 REDO (owner pixel-reject, 2026-07-24): settingsShell lost its FIRST
// parameter too. It used to take (activeSection, content) so it could render a
// local nav rail and mark the active item; the rail is gone (the section
// switch is a topbar subbar now), so the shell no longer knows or needs to
// know which section is active — it is a bare `.page` wrapper taking only
// content. Passing the old 2-arg form here silently made 'scraping' the
// content and dropped the real content on the floor, which is exactly what
// this test caught.
test('signal layer eyebrow: settings renders no nested page-head chrome (eyebrow retired)', async () => {
  const { settingsShell } = await loadModule('renderer/social/views/settings-shell.js');
  const html = settingsShell('<div>content</div>');
  assert.ok(!html.includes('ph-eyebrow'), 'settings shell must not render its own .ph-eyebrow chrome');
  assert.ok(!html.includes('Mission Control'), 'the old "Mission Control" eyebrow copy must be gone');
  assert.ok(!html.includes('<h1'), 'no page-level H1 — the topbar owns route identity, Settings has none');
  assert.match(html, /<div>content<\/div>/, 'the real content still renders (1-arg signature: content only)');
});

// ── (d) Today no-artist/no-board state (U-90/U-91, THE TODAY SWAP) ──────────
// The V5 briefing Today's no-artist state was a guided-empty that taught its
// own setup with an inline "Add artist" CTA. The customizable widget board
// that replaced it states the SAME underlying fact — no workspace to belong
// to — through its own (unconditional; there is no separate "board exists
// but is empty" branch) honest-empty message, but offers no `open-add-
// artist` CTA of its own: SD-U03-7 retires the board's in-body artist
// switcher because the island chrome's workspace capsule (`#wsbtn`/
// `#wsmenu`, layout/shell.js) already owns that control globally, so the
// "next action" for a genuinely artist-less workspace now lives one level up
// in chrome the board itself never renders, not inline on this page the way
// Music/Content/Roster's own no-artist empties still do.
test('signal layer: today\'s no-board state names the absence honestly (the board renders no inline "Add artist" CTA — that control now lives in the chrome switcher, not on the page)', async () => {
  const { renderTodayBoardPage } = await loadModule('renderer/social/screens/today/view.js');
  const html = renderTodayBoardPage(null, {}, { ready: false, items: [] });
  // 1.9 Plan D Today Task 1 — the honest-empty block is the kit's empty state
  // (one line, one action) inside the board-empty envelope.
  assert.match(html, /class="board-empty absence-plate"/, 'the board\'s own honest-empty block is present');
  assert.match(html, /class="kit-empty"/, 'drawn by the kit');
  assert.match(html, /There is no artist workspace to draw a board for\./, 'names what is missing');
  assert.ok(!html.includes('data-action="open-add-artist"'), 'no inline CTA — SD-U03-7 moved that control to the chrome capsule');
});

// ── (e) §12 Light-mode card presence block ────────────────────────────────────

// 2026-09-24 optimize-16 (C1): the §12 light-mode card wash is RETIRED with
// the Signal-era `.card` wash — `.card` now renders on the 1.5 surface
// (--sf-raised + one --rule hairline, 00-base.css). This pin now guards that
// no accent wash comes back on `.card` in either partial.
test('signal layer §12 (retired): .card carries no accent wash, on the 1.5 surface', () => {
  const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
  const signal = strip(fs.readFileSync(SIGNAL_CSS, 'utf8'));
  assert.ok(!/(^|[\s,}])(?:html\[data-mode="light"\]\s+)?\.card\s*\{/.test(signal),
    '05-signal.css no longer restyles .card');
  const base = strip(fs.readFileSync(path.join(STYLES_DIR, '00-base.css'), 'utf8'));
  const card = /(?:^|\n)\.card\s*\{([^}]*)\}/.exec(base);
  assert.ok(card, 'the base .card rule exists');
  assert.match(card[1], /background:\s*var\(--sf-raised\)/);
  assert.match(card[1], /border:\s*1px solid var\(--rule\)/);
  assert.ok(!/accent/.test(card[1]), 'no accent wash on .card');
});
