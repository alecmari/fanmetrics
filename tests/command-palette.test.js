'use strict';

// tests/command-palette.test.js — W-INT-5 (docs/v5-redesign/
// INTERACTION-SPEC.md §2 VERB 5 NAVIGATE, §7 W-INT-5).
// components/command-palette.js is the NAVIGATE meta-layer: the ⌘K command
// palette, the `?` keyboard cheat-sheet, and session-once coach-marks.
//
// Covers:
//   - commandPaletteHtml/shortcutSheetHtml render: closed states are '',
//     empty-query hint row, no-matches state, listbox ARIA wiring
//   - openPalette/closePalette/toggleShortcutSheet: single-open invariant
//     (opening the palette closes the sheet and vice versa)
//   - paletteResults: pure filter over the live query
//   - the registered 'palette-search'/'palette-execute'/'palette-close'/
//     'shortcut-sheet-close'/'coach-dismiss' actions
//   - execution routes through navigateTo (routes) / drillTo (release/saved
//     view) — never a second, parallel navigation mechanism
//   - loadSeenCoachMarks/markCoachSeen/coachMarkHtml: session-once
//     dismissal, tolerant of corrupt localStorage
//   - XSS: entity labels/sublabels/query strings are all escaped

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

async function loadPalette() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'command-palette.js'));
}
async function loadEvents() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'events.js'));
}

// NOTE: this is `async` and AWAITS fn()'s return value before restoring
// localStorage in the `finally` — a plain synchronous try/finally would
// restore localStorage the instant an ASYNC fn() returns its (still-pending)
// promise, not after its body actually finishes running, silently un-mocking
// localStorage out from under any `await` inside fn(). Sync callers still
// work identically (awaiting a non-promise value is a same-tick no-op); async
// callers MUST `await withLocalStorage(...)` at the call site too.
async function withLocalStorage(store, fn) {
  const prior = global.localStorage;
  global.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = v; },
    removeItem: (k) => { delete store[k]; },
  };
  try {
    return await fn();
  } finally {
    if (prior === undefined) delete global.localStorage; else global.localStorage = prior;
  }
}

// Mirrors tests/drill.test.js's baseCtx() — applyRouteAndClearState
// (router/index.js, reached via navigateTo/drillTo) unconditionally touches
// ctx.activity.open, so a bare ctx fixture needs the same minimal shape.
function baseCtx(overrides = {}) {
  let renderCalls = 0;
  let rerenderCalls = 0;
  const ctx = {
    route: 'today',
    notice: null,
    drillStack: [],
    activity: { open: false, data: null, loading: false },
    palette: null,
    shortcutSheetOpen: false,
    comparePins: [],
    _render: () => { renderCalls += 1; },
    _rerenderWithLoad: async () => { rerenderCalls += 1; },
    ...overrides,
  };
  Object.defineProperty(ctx, '_renderCalls', { get: () => renderCalls, enumerable: false });
  Object.defineProperty(ctx, '_rerenderCalls', { get: () => rerenderCalls, enumerable: false });
  return ctx;
}

// ===========================================================================
// (A) commandPaletteHtml — render
// ===========================================================================

test('commandPaletteHtml: renders "" when ctx.palette is absent/null/closed', async () => {
  const { commandPaletteHtml } = await loadPalette();
  assert.strictEqual(commandPaletteHtml({}), '');
  assert.strictEqual(commandPaletteHtml({ palette: null }), '');
  assert.strictEqual(commandPaletteHtml({ palette: { open: false, query: '' } }), '');
});

// 2026-09-27 optimize-16 cmdk: the verb-shortcut hint row is retired. An empty
// query now shows Suggested questions (from this week's unusual moves, filled
// from the catalog) + Recent — never a wall of "Go to" rows or verb hints.
const ARTIST = { activeArtistId: 'a1', workspace: { artists: [{ id: 'a1', name: 'Elias Thorne' }] } };
test('commandPaletteHtml (2026-09-27 optimize-16 cmdk): an empty query shows ≤3 Suggested questions and no verb hints', async () => {
  const { commandPaletteHtml, paletteView } = await loadPalette();
  const ctx = { ...ARTIST, palette: { open: true, query: '', activeIndex: 0 } };
  const view = paletteView(ctx);
  assert.equal(view.empty, true);
  assert.equal(view.sections[0].id, 'suggested');
  assert.ok(view.sections[0].items.length >= 1 && view.sections[0].items.length <= 3);
  // 2026-09-27 optimize-16: "Browse all questions ›" is always the last row.
  assert.equal(view.flat[view.flat.length - 1].id, 'browse-questions');
  assert.ok(view.flat.slice(0, -1).every((e) => e.kind === 'question'));
  const html = commandPaletteHtml(ctx);
  assert.ok(html.includes('>Suggested<'));
  assert.match(html, /<div class="pal-hint muted sm"><\/div>/, 'the hint row is empty');
  for (const verb of ['Inspect', 'Compare', 'Drill']) assert.ok(!html.includes(`${verb} <span class="kbd">`));
  // Questions are asked ABOUT the active artist, never in the first person.
  assert.ok(!/\bmy\b/i.test(view.flat.map((e) => e.label).join(' ')));
});

test('commandPaletteHtml (2026-09-27 optimize-16 cmdk): with no artist picked, the empty palette says how to pick one (no fabricated rows)', async () => {
  const { commandPaletteHtml, paletteView } = await loadPalette();
  const ctx = { palette: { open: true, query: '', activeIndex: 0 } };
  assert.equal(paletteView(ctx).flat.length, 0);
  assert.ok(commandPaletteHtml(ctx).includes('Pick an artist'));
});

test('commandPaletteHtml (2026-09-27 optimize-16 cmdk): a typed title renders a Top hit, no "Go to" rows, and an empty hint row', async () => {
  const { commandPaletteHtml, paletteView } = await loadPalette();
  const ctx = { ...ARTIST, discography: { releases: [{ id: 'r-au', title: 'Aurora Borealis' }] }, palette: { open: true, query: 'aurora', activeIndex: 0 } };
  const view = paletteView(ctx);
  assert.equal(view.sections[0].id, 'top');
  assert.equal(view.flat[0].kind, 'release');
  assert.equal(view.flat[0].releaseId, 'r-au');
  assert.ok(view.flat.length <= 8, 'never more than 8 rows');
  const html = commandPaletteHtml(ctx);
  assert.ok(html.includes('>Top hit<'));
  assert.ok(html.includes('Aurora Borealis'));
  assert.ok(!html.includes('Go to '), 'no route rows for a title query');
  assert.match(html, /<div class="pal-hint muted sm"><\/div>/);
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles.css'), 'utf8');
  assert.match(css, /\.pal-hint:empty \{ display: none; \}/, 'an empty hint row is genuinely off screen');
});

test('commandPaletteHtml (2026-09-27 optimize-16 cmdk): a query that clears no threshold says so and offers the nearest two questions', async () => {
  const { commandPaletteHtml, paletteView } = await loadPalette();
  const ctx = { ...ARTIST, palette: { open: true, query: 'zzzznonexistent', activeIndex: 0 } };
  const view = paletteView(ctx);
  assert.equal(view.none, true);
  assert.equal(view.flat.length, 3, 'the nearest two questions, then Browse all questions');
  assert.equal(view.flat[2].id, 'browse-questions');
  assert.ok(view.flat.slice(0, 2).every((e) => e.kind === 'question' && e.suggestion));
  const html = commandPaletteHtml(ctx);
  assert.ok(html.includes('pal-none'));
  assert.ok(html.includes('No good match for'));
  // Without an artist there is nothing to suggest — the honest line still shows, with no rows.
  const bare = commandPaletteHtml({ palette: { open: true, query: 'zzzznonexistent', activeIndex: 0 } });
  assert.ok(bare.includes('No good match for'));
  assert.ok(!bare.includes('role="option"'));
});

test('commandPaletteHtml: the search input is a proper combobox with aria-activedescendant pointing at the active row (2026-09-27 optimize-16 cmdk)', async () => {
  const { commandPaletteHtml } = await loadPalette();
  const html = commandPaletteHtml({ ...ARTIST, palette: { open: true, query: '', activeIndex: 0 } });
  assert.ok(html.includes('role="combobox"'));
  assert.ok(html.includes('aria-expanded="true"'));
  assert.ok(html.includes('aria-controls="pal-listbox"'));
  assert.ok(html.includes('aria-activedescendant="pal-opt-0"'));
  assert.ok(html.includes('id="pal-opt-0"'));
  assert.ok(html.includes('role="option"'));
  assert.ok(html.includes('role="listbox"'));
  // Group headings are presentation, never options (the index stays contiguous).
  assert.ok(html.includes('class="pal-group-h"'));
  assert.ok(!/class="pal-group-h"[^>]*role="option"/.test(html));
});

test('commandPaletteHtml: the dialog carries role="dialog" + aria-modal + data-modal-stop (backdrop-dismiss guard)', async () => {
  const { commandPaletteHtml } = await loadPalette();
  const html = commandPaletteHtml({ palette: { open: true, query: '', activeIndex: 0 } });
  assert.ok(html.includes('role="dialog"'));
  assert.ok(html.includes('aria-modal="true"'));
  assert.ok(html.includes('data-modal-stop'));
  assert.ok(html.includes('data-action="palette-close"'), 'the overlay backdrop must carry the close action');
});

test('commandPaletteHtml: activeIndex is clamped into range (never renders an out-of-bounds aria-activedescendant) (2026-09-27 optimize-16 cmdk)', async () => {
  const { commandPaletteHtml, paletteView } = await loadPalette();
  const ctx = { ...ARTIST, discography: { releases: [{ id: 'r-au', title: 'Aurora Borealis' }] }, palette: { open: true, query: 'aurora', activeIndex: 999 } };
  const last = paletteView(ctx).flat.length - 1;
  assert.ok(last >= 0);
  assert.ok(commandPaletteHtml(ctx).includes(`aria-activedescendant="pal-opt-${last}"`));
  const neg = commandPaletteHtml({ ...ctx, palette: { open: true, query: 'aurora', activeIndex: -5 } });
  assert.ok(neg.includes('aria-activedescendant="pal-opt-0"'));
});

// ===========================================================================
// (B) shortcutSheetHtml — the `?` cheat-sheet
// ===========================================================================

test('shortcutSheetHtml: renders "" when closed/absent', async () => {
  const { shortcutSheetHtml } = await loadPalette();
  assert.strictEqual(shortcutSheetHtml({}), '');
  assert.strictEqual(shortcutSheetHtml({ shortcutSheetOpen: false }), '');
});

test('shortcutSheetHtml: lists every verb\'s keyboard shortcut when open', async () => {
  const { shortcutSheetHtml } = await loadPalette();
  const html = shortcutSheetHtml({ shortcutSheetOpen: true });
  assert.ok(html.includes('INSPECT'));
  assert.ok(html.includes('DRILL'));
  assert.ok(html.includes('COMPARE'));
  assert.ok(html.includes('SCOPE'));
  assert.ok(html.includes('NAVIGATE'));
  assert.ok(html.includes('data-action="shortcut-sheet-close"'));
});

// ===========================================================================
// (C) openPalette / closePalette / toggleShortcutSheet — single-open invariant
// ===========================================================================

test('openPalette: opens with an empty query and closes the shortcut sheet (single-open invariant)', async () => {
  const { openPalette } = await loadPalette();
  const ctx = { shortcutSheetOpen: true };
  openPalette(ctx);
  assert.ok(ctx.palette && ctx.palette.open);
  assert.strictEqual(ctx.palette.query, '');
  assert.strictEqual(ctx.palette.activeIndex, 0);
  assert.strictEqual(ctx.shortcutSheetOpen, false);
});

test('closePalette: nulls ctx.palette', async () => {
  const { closePalette } = await loadPalette();
  const ctx = { palette: { open: true, query: 'x' } };
  closePalette(ctx);
  assert.strictEqual(ctx.palette, null);
});

test('toggleShortcutSheet: closes an open palette (single-open invariant) and toggles the sheet', async () => {
  const { toggleShortcutSheet } = await loadPalette();
  const ctx = { palette: { open: true, query: 'x' }, shortcutSheetOpen: false };
  toggleShortcutSheet(ctx);
  assert.strictEqual(ctx.palette, null);
  assert.strictEqual(ctx.shortcutSheetOpen, true);
  toggleShortcutSheet(ctx);
  assert.strictEqual(ctx.shortcutSheetOpen, false);
});

// ===========================================================================
// (D) paletteResults — pure filter
// ===========================================================================

test('paletteResults (2026-09-27 optimize-16 cmdk): the flat list follows the typed query — a release title, a settings page', async () => {
  const { paletteResults } = await loadPalette();
  const disco = { releases: [{ id: 'r-au', title: 'Aurora Borealis' }, { id: 'r-gl', title: 'Glass' }] };
  const rel = paletteResults({ ...ARTIST, discography: disco, palette: { open: true, query: 'aurora' } });
  assert.equal(rel[0].kind, 'release');
  assert.ok(!rel.some((r) => r.releaseId === 'r-gl'), 'an unrelated release never rides along');
  const set = paletteResults({ ...ARTIST, palette: { open: true, query: 'appearance settings' } });
  assert.equal(set[0].route, 'settings');
});

test('paletteResults (2026-09-27 optimize-16 cmdk): an empty query is Suggested questions only (no route head), and nothing without an artist', async () => {
  const { paletteResults } = await loadPalette();
  const results = paletteResults({ ...ARTIST, palette: { open: true, query: '' } });
  // 2026-09-27 optimize-16: the LAST row is always "Browse all questions ›".
  const last = results[results.length - 1];
  assert.equal(last.id, 'browse-questions');
  assert.equal(last.action, 'questions-open');
  const qs = results.slice(0, -1);
  assert.ok(qs.length > 0 && qs.length <= 3);
  assert.ok(qs.every((r) => r.kind === 'question'));
  assert.deepEqual(paletteResults({ palette: { open: true, query: '' } }), []);
});

// ===========================================================================
// (E) registered actions
// ===========================================================================

test('registered actions: palette-search/palette-execute/palette-close/shortcut-sheet-close/coach-dismiss are all registered at import time', async () => {
  await loadPalette();
  const { hasRegisteredAction } = await loadEvents();
  assert.ok(hasRegisteredAction('palette-search'));
  assert.ok(hasRegisteredAction('palette-execute'));
  assert.ok(hasRegisteredAction('palette-close'));
  assert.ok(hasRegisteredAction('shortcut-sheet-close'));
  assert.ok(hasRegisteredAction('coach-dismiss'));
});

test('actions[palette-search]: updates ctx.palette.query on "input", resets activeIndex, ignores non-input/change events', async () => {
  await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteSearch = getRegisteredAction('palette-search');
  const ctx = baseCtx({ palette: { open: true, query: '', activeIndex: 3 } });
  paletteSearch({ value: 'music' }, ctx, 'input');
  assert.strictEqual(ctx.palette.query, 'music');
  assert.strictEqual(ctx.palette.activeIndex, 0);
  assert.strictEqual(ctx._renderCalls, 1);

  const ctx2 = baseCtx({ palette: { open: true, query: 'x', activeIndex: 0 } });
  paletteSearch({ value: 'ignored' }, ctx2, 'click');
  assert.strictEqual(ctx2.palette.query, 'x', 'a non-input/change event must not mutate the query');
});

test('actions[palette-search]: a no-op when the palette is not open (no ctx.palette to mutate)', async () => {
  await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteSearch = getRegisteredAction('palette-search');
  const ctx = baseCtx({ palette: null });
  assert.doesNotThrow(() => paletteSearch({ value: 'x' }, ctx, 'input'));
  assert.strictEqual(ctx.palette, null);
});

test('actions[palette-close]: closes the palette and re-renders on click; ignores non-click', async () => {
  await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteClose = getRegisteredAction('palette-close');
  const ctx = baseCtx({ palette: { open: true, query: '' } });
  paletteClose({ dataset: {} }, ctx, 'click');
  assert.strictEqual(ctx.palette, null);
  assert.strictEqual(ctx._renderCalls, 1);
});

test('actions[shortcut-sheet-close]: closes the sheet and re-renders', async () => {
  await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const sheetClose = getRegisteredAction('shortcut-sheet-close');
  const ctx = baseCtx({ shortcutSheetOpen: true });
  sheetClose({ dataset: {} }, ctx, 'click');
  assert.strictEqual(ctx.shortcutSheetOpen, false);
  assert.strictEqual(ctx._renderCalls, 1);
});

test('actions[coach-dismiss]: persists the coach-mark id and refreshes ctx.coachMarksSeen', async () => {
  await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const coachDismiss = getRegisteredAction('coach-dismiss');
  await withLocalStorage({}, () => {
    const ctx = baseCtx({ coachMarksSeen: new Set() });
    coachDismiss({ dataset: { coachId: 'inspect' } }, ctx, 'click');
    assert.ok(ctx.coachMarksSeen.has('inspect'));
    assert.strictEqual(ctx._renderCalls, 1);
    assert.ok(JSON.parse(global.localStorage.getItem('sa_grammar_seen')).includes('inspect'));
  });
});

// ===========================================================================
// (F) actions[palette-execute] — routing through navigateTo/drillTo, never a
// second parallel navigation mechanism
// ===========================================================================

test('actions[palette-execute]: a "route" entry (a Settings page) navigates via the REAL navigateTo (route lands on ctx.route, palette closes) (2026-09-27 optimize-16 cmdk)', async () => {
  const { paletteResults } = await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteExecute = getRegisteredAction('palette-execute');
  const ctx = baseCtx({ ...ARTIST, route: 'today', palette: { open: true, query: 'appearance settings', activeIndex: 0 } });
  assert.equal(paletteResults(ctx)[0].kind, 'route');
  await paletteExecute({ dataset: { index: '0' } }, ctx, 'click');
  assert.strictEqual(ctx.route, 'settings');
  assert.strictEqual(ctx.settingsSectionId, 'general');
  assert.strictEqual(ctx.palette, null, 'executing an entry always closes the palette');
  assert.strictEqual(ctx._rerenderCalls, 1);
});

test('actions[palette-execute]: a "release" entry drills in via bypassNavigate (Music\'s conditional Release pill), never a real route redirect (2026-09-27 optimize-16 cmdk)', async () => {
  const { paletteResults } = await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteExecute = getRegisteredAction('palette-execute');
  const ctx = baseCtx({
    ...ARTIST,
    route: 'today',
    palette: { open: true, query: 'glass', activeIndex: 0 },
    discography: { releases: [{ id: 'rel-1', title: 'Glass' }] },
  });
  // Find the release entry's live index the SAME way the action does.
  const releaseIndex = paletteResults(ctx).findIndex((r) => r.kind === 'release' && r.releaseId === 'rel-1');
  assert.ok(releaseIndex >= 0, 'the release entry must be indexed');
  await paletteExecute({ dataset: { index: String(releaseIndex) } }, ctx, 'click');
  assert.strictEqual(ctx.route, 'music');
  assert.strictEqual(ctx.musicSection, 'release');
  assert.strictEqual(ctx.currentReleaseId, 'rel-1');
  assert.strictEqual(ctx.palette, null);
});

test('palette (2026-09-27 optimize-16 cmdk): verb rows are retired — typing "inspect" never lists a verb entry', async () => {
  const { paletteResults } = await loadPalette();
  const results = paletteResults(baseCtx({ ...ARTIST, palette: { open: true, query: 'inspect', activeIndex: 0 } }));
  assert.ok(!results.some((r) => r.kind === 'verb'));
});

test('actions[palette-execute] (2026-09-27 optimize-16 cmdk): a question entry opens the answer sheet over the current screen (no navigation)', async () => {
  const { paletteResults } = await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteExecute = getRegisteredAction('palette-execute');
  const ctx = baseCtx({ ...ARTIST, route: 'today', palette: { open: true, query: 'why did instagram jump', activeIndex: 0 } });
  const top = paletteResults(ctx)[0];
  assert.equal(top.kind, 'question');
  assert.equal(top.family, 'outliers');
  await paletteExecute({ dataset: { index: '0' } }, ctx, 'click');
  assert.strictEqual(ctx.route, 'today');
  assert.strictEqual(ctx.palette, null);
  assert.ok(ctx.answerSheet && ctx.answerSheet.family === 'outliers', 'the answer sheet is open on the picked question');
});

test('actions[palette-execute] (2026-09-27 optimize-16 cmdk): "compare" lists no verb row, so nothing can open an empty compare tray', async () => {
  const { paletteResults } = await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteExecute = getRegisteredAction('palette-execute');
  const ctx = baseCtx({ ...ARTIST, route: 'today', palette: { open: true, query: 'compare', activeIndex: 0 }, comparePins: [] });
  assert.equal(paletteResults(ctx).findIndex((r) => r.id === 'verb-compare'), -1);
  await paletteExecute({ dataset: { index: '0' } }, ctx, 'click');
  assert.notStrictEqual(ctx.compareOpen, true, 'no pins — must not open the tray');
});

test('actions[palette-execute]: an out-of-range index is a safe no-op (never throws, never navigates)', async () => {
  await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteExecute = getRegisteredAction('palette-execute');
  const ctx = baseCtx({ route: 'today', palette: { open: true, query: '', activeIndex: 0 } });
  await paletteExecute({ dataset: { index: '99999' } }, ctx, 'click');
  assert.strictEqual(ctx.route, 'today');
  assert.strictEqual(ctx.palette.open, true, 'the palette must stay open — nothing executed');
});

test('actions[palette-execute]: ignores a non-click eventType', async () => {
  await loadPalette();
  const { getRegisteredAction } = await loadEvents();
  const paletteExecute = getRegisteredAction('palette-execute');
  const ctx = baseCtx({ route: 'today', palette: { open: true, query: 'music', activeIndex: 0 } });
  await paletteExecute({ dataset: { index: '0' } }, ctx, 'input');
  assert.strictEqual(ctx.route, 'today', 'a non-click event must not execute');
  assert.ok(ctx.palette, 'the palette must stay open');
});

// ===========================================================================
// (G) coach-marks — session-once, dismissible
// ===========================================================================

test('loadSeenCoachMarks: tolerant of missing/corrupt localStorage (never throws, honest empty Set)', async () => {
  const { loadSeenCoachMarks } = await loadPalette();
  assert.deepEqual(Array.from(await withLocalStorage({}, () => loadSeenCoachMarks())), []);
  assert.deepEqual(Array.from(await withLocalStorage({ sa_grammar_seen: '{not json' }, () => loadSeenCoachMarks())), []);
  assert.deepEqual(Array.from(await withLocalStorage({ sa_grammar_seen: '"a string"' }, () => loadSeenCoachMarks())), []);
});

test('markCoachSeen: persists the id, additively (a second call keeps the first id)', async () => {
  const { markCoachSeen, loadSeenCoachMarks } = await loadPalette();
  await withLocalStorage({}, () => {
    markCoachSeen('inspect');
    markCoachSeen('drill');
    const seen = loadSeenCoachMarks();
    assert.ok(seen.has('inspect'));
    assert.ok(seen.has('drill'));
  });
});

test('coachMarkHtml: renders the hint text when NOT yet seen; "" when already dismissed', async () => {
  const { coachMarkHtml } = await loadPalette();
  const notSeen = coachMarkHtml({ coachMarksSeen: new Set() }, 'inspect', 'click or press i to inspect');
  assert.ok(notSeen.includes('click or press i to inspect'));
  assert.ok(notSeen.includes('data-coach-id="inspect"'));
  const seen = coachMarkHtml({ coachMarksSeen: new Set(['inspect']) }, 'inspect', 'click or press i to inspect');
  assert.strictEqual(seen, '');
});

test('coachMarkHtml: a missing id/text is a safe no-op ("")', async () => {
  const { coachMarkHtml } = await loadPalette();
  assert.strictEqual(coachMarkHtml({}, '', 'text'), '');
  assert.strictEqual(coachMarkHtml({}, 'id', ''), '');
});

// ===========================================================================
// (H) XSS — every interpolated value is escaped
// ===========================================================================

test('XSS: a hostile query string is escaped in the search input value and the "No matches" message', async () => {
  const { commandPaletteHtml } = await loadPalette();
  const evil = '<img src=x onerror=alert(1)>';
  const html = commandPaletteHtml({ palette: { open: true, query: evil, activeIndex: 0 } });
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes('&lt;img'));
});

test('XSS: a hostile release title is escaped in the palette listbox (2026-09-27 optimize-16 cmdk: typed so the title is a real row)', async () => {
  const { commandPaletteHtml, paletteView } = await loadPalette();
  const evil = '<script>alert(1)</script>';
  for (const query of ['alert', 'script']) {
    const ctx = {
      ...ARTIST,
      palette: { open: true, query, activeIndex: 0 },
      discography: { releases: [{ id: 'r1', title: evil }] },
    };
    // The payload MUST actually reach the listbox, or this proves nothing.
    assert.ok(paletteView(ctx).flat.some((e) => e.label === evil), `"${query}" must list the hostile title`);
    const html = commandPaletteHtml(ctx);
    assert.ok(!html.includes('<script>'), 'no raw tag anywhere (row label, ghost completion, data attributes)');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  }
});

test('XSS: the coach-mark text is escaped', async () => {
  const { coachMarkHtml } = await loadPalette();
  const evil = '<img src=x onerror=alert(1)>';
  const html = coachMarkHtml({ coachMarksSeen: new Set() }, 'inspect', evil);
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes('&lt;img'));
});
