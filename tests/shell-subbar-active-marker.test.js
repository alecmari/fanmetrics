'use strict';

// The subbar's "you are here" invariant — renderer/social/layout/shell.js's
// renderSubbar()/resolveActiveSegmentIndex(). Regression pin for fix-wave D1
// (pixel-gate REGATE FAILs (A) and (C)): `route-music-dark.png` and
// `route-content-dark.png` (populated, 1280) rendered their sub-tab rows with
// NO tab marked active — Catalog/Pitching and Library/Comments all inert grey
// — while the Catalog/Library surface was what showed beneath.
//
// THE DEFECT (reproduced below, not inferred): Music and Content each own a
// CONDITIONAL segment (Release / Post) gated on a companion id
// (currentReleaseId / contentPostId), while the SELECTED segment lives in a
// separate field (musicSection / contentSection).
// router/index.js's applyRouteAndClearState clears the id on every route
// change and deliberately leaves the section field alone, so the first render
// after returning from a release/post drill-in arrives with
// section === 'release'/'post' and that segment already gone from the rail.
// Each screen's subbar(ctx) marks `active` by string equality against the
// section, so nothing matched. The BODY views already coerce that same state
// back to their first section (content/view.js's `contentSection === 'post' &&
// !contentPostId → 'library'`, music/view.js's release-branch fall-through to
// Catalog), so the topbar and the body disagreed about where the user was.
//
// THE FIX is at the ONE shared seam every subbar-hosting screen renders
// through — not per screen — so Today/Timeline/Data/Settings and any future
// adopter get the same guarantee.
//
// Coverage:
//   A) the real post-drill-return ctx shape, through the REAL registered
//      subbar(ctx) selectors of both affected screens, rendered by the REAL
//      renderShell → exactly one active segment, and it is the same section
//      the body falls back to (Catalog / Library).
//   B) a still-drilled state must NOT be repaired away — a legitimately
//      active conditional segment keeps the marker.
//   C) the resolver's own laws: none-active → first renderable; multi-active
//      → leftmost; malformed segments never win; empty rail marks nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

let renderShell;
let resolveActiveSegmentIndex;
let getScreen;
test.before(async () => {
  const shell = await import(rendererUrl('layout/shell.js'));
  renderShell = shell.renderShell;
  resolveActiveSegmentIndex = shell.resolveActiveSegmentIndex;
  ({ getScreen } = await import(rendererUrl('core/screens.js')));
  // Side-effecting registerScreen() calls — the same INDEX_PATH/getScreen
  // convention tests/music-screen.test.js and tests/content-screen.test.js
  // use to read a screen's subbar(ctx) selector back off the shared registry.
  await import(rendererUrl('screens/music/index.js'));
  await import(rendererUrl('screens/content/index.js'));
  // OSB-2/FR-12: Music's and Content's own topbar subbars are both retired
  // now (in-body switches replace them — see the transcribed tests below),
  // so the "exactly one aria-current" a11y-layer invariant this file proves
  // through a REAL registered subbar(ctx) selector needs a screen that still
  // has a live one. U4.3/U1.1b deletes screens/data/** (the non-sync parts,
  // outright — R3) so Data's subbar(ctx) no longer exists to prove this
  // through; Settings' own subbar(ctx) (screens/settings/index.js) is the
  // still-current registered selector this assertion is repointed to — it is
  // unaffected by FR-12 (no in-body equivalent switch replaces it) as long as
  // ctx.settingsView !== 'rail', same non-null posture Data's selector had.
  await import(rendererUrl('screens/settings/index.js'));
});

function baseShellArgs(overrides = {}) {
  return {
    workspace: { artists: [{ id: 'a1', name: 'Elias Thorne III' }] },
    route: 'music',
    activeArtistId: 'a1',
    bodyHtml: '<div>body</div>',
    themeMode: 'dark',
    theme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    ...overrides,
  };
}

// Every rendered segment, in DOM order, with whether it carries the active
// marker — parsed off the real shell HTML rather than trusting the VM.
function renderedSegments(html) {
  return [...html.matchAll(/<button class="tb-subbar-seg([^"]*)"[^>]*data-segment="([^"]+)"([^>]*)>/g)]
    .map((m) => ({
      id: m[2],
      active: m[1].includes('active'),
      ariaCurrent: /aria-current="true"/.test(m[3]),
    }));
}

function activeIds(html) {
  return renderedSegments(html).filter((s) => s.active).map((s) => s.id);
}

// ── A) the post-drill-return state shape, end to end ─────────────────────────

// Music: the state right after `navigate('music')` following a release
// drill-in — applyRouteAndClearState wiped currentReleaseId/releaseDetailPage,
// musicSection is still 'release'.
function musicAfterDrillReturn(overrides = {}) {
  return {
    activeArtistId: 'a1',
    musicSection: 'release',
    currentReleaseId: null,
    releaseDetailPage: null,
    discography: null,
    ...overrides,
  };
}

// Content: the state right after `navigate('content')` following a post
// drill-in — contentPostId/contentPostDetailPage wiped, contentSection is
// still 'post'.
function contentAfterDrillReturn(overrides = {}) {
  return {
    activeArtistId: 'a1',
    contentSection: 'post',
    contentPostId: null,
    contentPostDetailPage: null,
    ...overrides,
  };
}

// FR-12 (owner ruling, docs/v5-redesign/PORT-CAMPAIGN BRIEF-PREAMBLE.md):
// Music's topbar subbar retired outright in favor of the in-body
// `.mus-subnav` Streaming|Pitching xtabs (the ruling's own canonical case).
// screens/music/index.js's subbar(ctx) now always returns null (see
// tests/music-screen.test.js's own FR-12 coverage), so there is no
// stale-section-vs-missing-segment repair for the shell to perform here —
// Music no longer participates in the subbar active-marker mechanic this
// file guards AT ALL. The three Music-specific cases below are transcribed
// to the new, flatter truth: subbar(ctx) is null for every one of the
// drill-in-return / still-drilled-in / ordinary-section-switch shapes this
// file used to probe, and a null subbar renders no subbar markup and marks
// nothing (mirrors Content's own still-passing coverage directly below,
// which is unaffected — Content kept its subbar).
test('Music, first render after a release drill-in returns: subbar(ctx) is null (FR-12 retired Music\'s subbar; nothing to mark)', () => {
  const subbar = getScreen('music').subbar(musicAfterDrillReturn());
  assert.strictEqual(subbar, null, 'FR-12: Music no longer registers a live subbar VM for any ctx shape');
  const html = renderShell(baseShellArgs({ route: 'music', subbar }));
  assert.deepEqual(activeIds(html), [], 'no subbar renders for Music, so nothing is marked active');
});

// FR-12 (owner ruling, docs/v5-redesign/PORT-CAMPAIGN BRIEF-PREAMBLE.md):
// Content's topbar subbar retires too, a second time (OSB-2) — screens/
// content/index.js's subbar(ctx) now always returns null (see
// tests/content-screen.test.js's own OSB-2/FR-12 coverage), and the retired
// stale-section-vs-missing-segment repair this file's own header comment
// documents no longer has anything to repair: the in-body `.ctnt-subnav`
// switch (screens/content/view.js's `_renderSectionSwitch`) derives its own
// active tab from the SAME `contentSection === 'post' && !contentPostId ->
// 'library'` fallback the body already applied, independent of the shell.
// Transcribed to the new, flatter truth exactly as Music's own three cases
// already were above: subbar(ctx) is null for the drill-in-return shape, and
// a null subbar renders no subbar markup and marks nothing.
test('Content, first render after a post drill-in returns: subbar(ctx) is null (FR-12 retired Content\'s subbar; nothing to mark)', () => {
  const subbar = getScreen('content').subbar(contentAfterDrillReturn());
  assert.strictEqual(subbar, null, 'FR-12: Content no longer registers a live subbar VM for any ctx shape');
  const html = renderShell(baseShellArgs({ route: 'content', subbar }));
  assert.deepEqual(activeIds(html), [], 'no subbar renders for Content, so nothing is marked active');
});

// The "exactly one active segment, and the a11y layer agrees" invariant this
// file exists to pin is still real and still load-bearing — it is just no
// longer provable through Music or Content, since FR-12 retired both of
// their topbar subbars in favor of in-body switches. U4.3/U1.1b deletes
// screens/data/** (R3), so this is repointed to Settings' subbar(ctx)
// (screens/settings/index.js) — it has no in-body equivalent switch and is
// untouched by FR-12 (non-null as long as ctx.settingsView !== 'rail'), so it
// is the real, still-current registered selector this assertion is proven
// through now — equal-strength transcription: a REAL subbar(ctx) selector,
// rendered by the REAL renderShell, same as before.
test('the resolved marker is singular in the a11y layer too: exactly one aria-current="true" (proven through Settings\' still-live subbar; Content\'s own is retired under FR-12)', () => {
  const html = renderShell(baseShellArgs({
    route: 'settings', subbar: getScreen('settings').subbar({ settingsSection: 'connections' }),
  }));
  const marked = renderedSegments(html).filter((s) => s.ariaCurrent);
  assert.strictEqual(marked.length, 1, 'a segmented control has one selection — aria-current must be singular');
  assert.strictEqual(marked[0].id, 'connections');
});

// ── B) a legitimately active conditional segment keeps the marker ────────────

test('still drilled in with a release open: subbar(ctx) is still null (FR-12 — an open release does not resurrect the retired segment rail)', () => {
  const subbar = getScreen('music').subbar(musicAfterDrillReturn({
    currentReleaseId: 'rel-1',
    releaseDetailPage: { title: 'Dreamcatcher', lastSyncedAgo: '2h ago' },
  }));
  assert.strictEqual(subbar, null, 'an open release must not resurrect the retired Release segment');
  const html = renderShell(baseShellArgs({ route: 'music', subbar }));
  assert.deepEqual(activeIds(html), [], 'no subbar renders for Music even with a release open');
  // The open release's own title now lives ONLY in the in-body dossier
  // header (release/view.js), not in a topbar segment — this file has no
  // reachable release/view.js fixture to assert that positive from, so it is
  // left to that screen's own tests; the negative here is what this file can
  // honestly pin.
});

test('still drilled in with a post open: subbar(ctx) is still null (FR-12 — an open post does not resurrect the retired segment rail)', () => {
  const subbar = getScreen('content').subbar(contentAfterDrillReturn({
    contentPostId: 42,
    contentPostDetailPage: { caption: 'september is out' },
  }));
  assert.strictEqual(subbar, null, 'an open post must not resurrect the retired Post segment');
  const html = renderShell(baseShellArgs({ route: 'content', subbar }));
  assert.deepEqual(activeIds(html), [], 'no subbar renders for Content even with a post open');
  // The open post's own caption now lives ONLY in the in-body `.ctnt-subnav`
  // switch (screens/content/view.js's `_renderSectionSwitch`) and the
  // dossier header, not in a topbar segment — this file has no reachable
  // view.js fixture to assert that positive from, so it is left to
  // tests/content-screen.test.js's own coverage; the negative here is what
  // this file can honestly pin.
});

test('an ordinary section switch to Pitching: subbar(ctx) is still null (FR-12 — Pitching is switched by the in-body .mus-subnav xtabs now)', () => {
  const subbar = getScreen('music').subbar(musicAfterDrillReturn({ musicSection: 'pitching' }));
  assert.strictEqual(subbar, null, 'musicSection alone does not resurrect the retired segment rail');
  const html = renderShell(baseShellArgs({ route: 'music', subbar }));
  assert.deepEqual(activeIds(html), []);
});

// ── C) the resolver's own laws ───────────────────────────────────────────────

test('resolveActiveSegmentIndex: no segment active → the first renderable one', () => {
  assert.strictEqual(resolveActiveSegmentIndex([
    { id: 'catalog', label: 'Catalog', active: false },
    { id: 'pitching', label: 'Pitching', active: false },
  ]), 0);
});

test('resolveActiveSegmentIndex: an explicit active segment wins over the fallback', () => {
  assert.strictEqual(resolveActiveSegmentIndex([
    { id: 'catalog', active: false },
    { id: 'pitching', active: true },
  ]), 1);
});

test('resolveActiveSegmentIndex: multiple active segments collapse to the leftmost', () => {
  assert.strictEqual(resolveActiveSegmentIndex([
    { id: 'a', active: false },
    { id: 'b', active: true },
    { id: 'c', active: true },
  ]), 1);
});

test('resolveActiveSegmentIndex: a malformed segment is never the resolved marker', () => {
  // Same skip rule renderSubbar's own map applies (`!seg || seg.id == null`),
  // so the fallback can never land on a segment that renders as ''.
  assert.strictEqual(resolveActiveSegmentIndex([null, { id: null, active: true }, { id: 'real' }]), 2);
});

test('resolveActiveSegmentIndex: nothing renderable → -1 (an empty rail marks nothing)', () => {
  assert.strictEqual(resolveActiveSegmentIndex([]), -1);
  assert.strictEqual(resolveActiveSegmentIndex(null), -1);
  assert.strictEqual(resolveActiveSegmentIndex([null, { id: null }]), -1);
});

test('renderShell with an empty subbar segment list: no fabricated marker, no crash', () => {
  const html = renderShell(baseShellArgs({ subbar: { segments: [], meta: '' } }));
  assert.match(html, /tb-subbar-wrap/, 'the slot itself still renders');
  assert.deepEqual(activeIds(html), [], 'nothing to mark → nothing marked');
});

test('renderShell with no subbar prop: unchanged zero-churn absence', () => {
  const html = renderShell(baseShellArgs());
  assert.doesNotMatch(html, /tb-subbar-wrap/);
});
