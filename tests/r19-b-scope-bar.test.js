'use strict';

// tests/r19-b-scope-bar.test.js — the top bar's scope bar (1.9 Plan B,
// Task 20, F5; layout/scope-bar.js, core/scope-state.js; rulings R87 to R92).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const load = (rel) => import(pathToFileURL(path.join(SOCIAL, rel)).href);
const read = (rel) => fs.readFileSync(path.join(SOCIAL, rel), 'utf8');

const DAY = 86400000;

// ── the presets (brief assertions, verbatim) ────────────────────────────────

test('each preset gives the right window', async () => {
  const { scopeFor } = await load('core/scope-state.js');
  const now = Date.UTC(2026, 10, 12);
  assert.equal(scopeFor('28d', now).endMs - scopeFor('28d', now).startMs, 28 * 86400000);
  assert.equal(scopeFor('all', now).startMs, null);
});

test('SCOPE_PRESETS is the frozen five; 7d and 90d span their days; custom has no window; unknown throws', async () => {
  const { SCOPE_PRESETS, scopeFor } = await load('core/scope-state.js');
  assert.deepEqual([...SCOPE_PRESETS], ['7d', '28d', '90d', 'all', 'custom']);
  assert.ok(Object.isFrozen(SCOPE_PRESETS));
  const now = Date.UTC(2026, 10, 12, 15, 30);
  const today = Date.UTC(2026, 10, 12);
  for (const [p, n] of [['7d', 7], ['90d', 90]]) {
    const s = scopeFor(p, now);
    assert.equal(s.endMs, today, 'ends at the start of today, like windowForZoom');
    assert.equal(s.endMs - s.startMs, n * DAY);
    assert.equal(s.preset, p);
  }
  assert.equal(scopeFor('custom', now), null);
  assert.throws(() => scopeFor('2W', now), /unknown preset/);
});

test('setScopeFromPreset: presets give a scope; custom and junk give null', async () => {
  const { setScopeFromPreset } = await load('core/scope-state.js');
  // SHARED-F I5: today is the Central day. This clock used to be 00:00Z on
  // Nov 12 (18:00 Central on Nov 11); it is now noon Central on Nov 12, so
  // the test still pins what it did: N days back from the start of today.
  const now = Date.UTC(2026, 10, 12, 18);
  const today = Date.UTC(2026, 10, 12);
  assert.deepEqual(setScopeFromPreset('7d', now), { startMs: today - 7 * DAY, endMs: today, preset: '7d' });
  assert.equal(setScopeFromPreset('custom', now), null);
  assert.equal(setScopeFromPreset('nope', now), null);
  assert.equal(setScopeFromPreset(undefined, now), null);
});

test('scopeRangeDays of a 28d scope (reported) and the words a preset scope is printed in', async () => {
  const { scopeFor, scopeRangeDays, scopeWords, scopePresetOf } = await load('core/scope-state.js');
  const now = Date.UTC(2026, 10, 12);
  assert.equal(scopeRangeDays(scopeFor('28d', now)), 29, 'counts both end days: why a preset is named in words');
  assert.equal(scopeWords(scopeFor('28d', now)), 'Last 28 days');
  assert.equal(scopeWords(scopeFor('all', now)), 'All time');
  assert.equal(scopeWords({ startMs: 1, endMs: 2, preset: null }), null);
  assert.equal(scopePresetOf(null), null);
  assert.equal(scopePresetOf({ startMs: 1, endMs: 2, preset: 'M' }), 'custom', 'a zoom scope is custom here');
});

// ── the bar ─────────────────────────────────────────────────────────────────

const selectedOf = (html) => {
  const m = html.match(/<button[^>]*aria-selected="true"[^>]*>/);
  return m ? (m[0].match(/data-preset="([^"]+)"/) || [])[1] : null;
};

test('the bar marks the current preset and shows no preset as current when scope is null', async () => {
  const { renderScopeBar } = await load('layout/scope-bar.js');
  const { scopeFor } = await load('core/scope-state.js');
  const now = Date.UTC(2026, 10, 12);
  const on = renderScopeBar({ scope: scopeFor('28d', now), compareOpen: false, compareCount: 0 });
  assert.equal(selectedOf(on), '28d');
  assert.equal((on.match(/aria-selected="true"/g) || []).length, 1);
  assert.match(on, /style="--seg-i: 1; --seg-n: 5;"/);
  const off = renderScopeBar({ scope: null, compareOpen: false, compareCount: 0 });
  assert.equal(selectedOf(off), null);
  assert.doesNotMatch(off, /aria-selected="true"/);
  assert.doesNotMatch(off, /kit-seg-pill/, 'no pill when nothing is current');
});

test('custom is current for a brushed scope', async () => {
  const { renderScopeBar } = await load('layout/scope-bar.js');
  const { setScopeFromBrush } = await load('core/scope-state.js');
  const html = renderScopeBar({ scope: setScopeFromBrush('2026-09-01', '2026-10-15') });
  assert.equal(selectedOf(html), 'custom');
});

test('the bar is the kit segmented control: five tabs, scope-set + data-preset, Time range, sm; Custom is a press-only popover trigger', async () => {
  const { renderScopeBar, SCOPE_CUSTOM_POP } = await load('layout/scope-bar.js');
  const html = renderScopeBar({ scope: null });
  assert.match(html, /<div class="kit-seg kit-seg--sm" role="tablist" aria-label="Time range"/);
  const tabs = html.match(/<button[^>]*role="tab"[^>]*>/g);
  assert.equal(tabs.length, 5);
  assert.deepEqual(tabs.map((t) => t.match(/data-preset="([^"]+)"/)[1]), ['7d', '28d', '90d', 'all', 'custom']);
  for (const t of tabs) assert.match(t, /data-action="scope-set"/);
  assert.deepEqual([...html.matchAll(/<span class="kit-seg-label">([^<]+)</g)].map((m) => m[1]), ['7d', '28d', '90d', 'All', 'Custom']);
  const custom = tabs[4];
  assert.match(custom, new RegExp(`data-pop="${SCOPE_CUSTOM_POP}"`));
  assert.match(custom, /data-pop-press/);
  assert.match(custom, /aria-haspopup="dialog"/);
  for (const t of tabs.slice(0, 4)) assert.doesNotMatch(t, /data-pop/);
  // Each spoken name starts with the visible label.
  assert.match(tabs[1], /aria-label="28d, last 28 days"/);
  assert.doesNotMatch(html, /class="who"|All artists/, 'no artist in the bar (R92)');
});

test('Compare off (R124): aria-disabled, focusable, no data-action, its name and a tip; with pins compare-toggle, aria-pressed and the count', async () => {
  const { renderScopeBar, COMPARE_OFF_NAME, COMPARE_OFF_TIP } = await load('layout/scope-bar.js');
  const off = renderScopeBar({ scope: null, compareOpen: false, compareCount: 0 });
  const offBtn = off.match(/<span class="scope-bar__compare">(<button[^>]*>)/)[1];
  assert.match(offBtn, /aria-disabled="true"/);
  assert.doesNotMatch(offBtn, /\sdisabled[\s>]/, 'not the disabled attribute: it stays in the Tab order');
  assert.doesNotMatch(offBtn, /tabindex="-1"/);
  assert.doesNotMatch(offBtn, /data-action/, 'a press, Enter or Space does nothing');
  assert.match(offBtn, new RegExp(`aria-label="${COMPARE_OFF_NAME}"`));
  assert.match(offBtn, new RegExp(`data-tip="${COMPARE_OFF_TIP}"`));
  assert.ok(COMPARE_OFF_TIP.length <= 60);
  assert.match(COMPARE_OFF_NAME, /^Compare\b.*pin something to compare/);
  assert.match(COMPARE_OFF_TIP, /^Compare\b.*pin something to compare/);
  const on = renderScopeBar({ scope: null, compareOpen: true, compareCount: 3 });
  const onBtn = on.match(/<span class="scope-bar__compare">(<button[^>]*>)/)[1];
  assert.match(onBtn, /data-action="compare-toggle"/);
  assert.match(onBtn, /aria-pressed="true"/);
  assert.match(onBtn, /aria-label="Compare, 3 pinned"/);
  assert.match(onBtn, /data-tip="Compare"/);
  assert.match(on, /<span class="scope-bar__count" aria-hidden="true">3<\/span>/);
  assert.match(renderScopeBar({ compareCount: 1 }), /aria-pressed="false"/);
});

// ── the Custom range ────────────────────────────────────────────────────────

test('checkCustomRange: good range, unreadable date, end before start', async () => {
  const { checkCustomRange, DATE_UNREADABLE, DATE_ORDER } = await load('layout/scope-bar.js');
  assert.deepEqual(checkCustomRange('2026-09-01', '2026-10-15'), { ok: true, startIso: '2026-09-01', endIso: '2026-10-15' });
  assert.deepEqual(checkCustomRange('2026-02-30', '2026-10-15'), { ok: false, fromError: DATE_UNREADABLE, toError: null });
  assert.deepEqual(checkCustomRange('2026-10-15', '2026-09-01'), { ok: false, fromError: null, toError: DATE_ORDER });
  assert.equal(checkCustomRange('', 'x').ok, false);
});

test('the Custom panel: two kit fields and Apply on the source card plane, a panel the engine knows', async () => {
  const { renderScopeCustomPanel } = await load('layout/scope-bar.js');
  const html = renderScopeCustomPanel({ scope: { startMs: Date.UTC(2026, 8, 1), endMs: Date.UTC(2026, 9, 15), preset: null } });
  assert.match(html, /^<div class="kit-source-card scope-pop" data-pop-panel/);
  assert.match(html, /<label class="kit-field__label" for="scope-from">From<\/label>/);
  assert.match(html, /<label class="kit-field__label" for="scope-to">To<\/label>/);
  assert.match(html, /id="scope-from" value="2026-09-01"/);
  assert.match(html, /id="scope-to" value="2026-10-15"/);
  assert.match(html, /data-action="scope-custom-apply"[^>]*><span class="kit-btn__label">Apply</);
  const bad = renderScopeCustomPanel({ from: 'x', to: '', fromError: 'Use a date like 2026-11-01.' });
  assert.match(bad, /kit-field--error/);
  assert.match(bad, /Use a date like 2026-11-01\./);
});

const EVIL = '"><img src=x onerror=1><script>x</script>';
const noRaw = (html) => {
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;(img|script)/);
};

test('every value that reaches HTML is escaped: the Custom panel and the bar', async () => {
  const { renderScopeBar, renderScopeCustomPanel, renderScopeCustomFields } = await load('layout/scope-bar.js');
  noRaw(renderScopeCustomPanel({ from: EVIL, to: EVIL, fromError: EVIL, toError: EVIL }));
  noRaw(renderScopeCustomFields({ from: EVIL, to: EVIL, fromError: EVIL, toError: EVIL }));
  // The bar's values: the scope's words (a preset name the scope carries) and the count.
  const bar = renderScopeBar({ scope: { startMs: 0, endMs: DAY, preset: EVIL }, compareCount: 2, compareOpen: EVIL });
  assert.doesNotMatch(bar, /<img|<script/);
  const barWords = renderScopeBar({ scope: { startMs: 0, endMs: DAY, preset: '28d' } });
  assert.match(barWords, /data-scope-words="Last 28 days"/);
});

test('customPrefill: a preset scope prefills its own window; none is blank; All time leaves From open', async () => {
  const { customPrefill, renderScopeCustomPanel } = await load('layout/scope-bar.js');
  const { scopeFor } = await load('core/scope-state.js');
  // SHARED-F I5: today is the Central day. This clock used to be 00:00Z on
  // Nov 12 (18:00 Central on Nov 11); it is now noon Central on Nov 12, so
  // the test still pins what it did: N days back from the start of today.
  const now = Date.UTC(2026, 10, 12, 18);
  assert.deepEqual(customPrefill(scopeFor('28d', now)), { from: '2026-10-15', to: '2026-11-12' });
  assert.deepEqual(customPrefill(null), { from: '', to: '' });
  assert.deepEqual(customPrefill(scopeFor('all', now)), { from: '', to: '2026-11-12' });
  assert.match(renderScopeCustomPanel({ scope: scopeFor('7d', now) }), /id="scope-from" value="2026-11-05"/);
});

test('R134: the Compare count shows 9+ above nine; the name keeps the true number', async () => {
  const { renderScopeBar } = await load('layout/scope-bar.js');
  const count = (n) => renderScopeBar({ compareCount: n }).match(/<span class="scope-bar__count" aria-hidden="true">([^<]*)<\/span>/)[1];
  assert.equal(count(9), '9');
  assert.equal(count(10), '9+');
  assert.equal(count(123), '9+');
  assert.match(renderScopeBar({ compareCount: 9 }), /aria-label="Compare, 9 pinned"/);
  assert.match(renderScopeBar({ compareCount: 10 }), /aria-label="Compare, 10 pinned"/);
  assert.match(renderScopeBar({ compareCount: 123 }), /aria-label="Compare, 123 pinned"/);
});

test('customUnchanged: only a prefilled scope with its fields as drawn is unchanged; no scope with blank fields is not', async () => {
  const { customUnchanged } = await load('layout/scope-bar.js');
  const { scopeFor } = await load('core/scope-state.js');
  // SHARED-F I5: today is the Central day. This clock used to be 00:00Z on
  // Nov 12 (18:00 Central on Nov 11); it is now noon Central on Nov 12, so
  // the test still pins what it did: N days back from the start of today.
  const now = Date.UTC(2026, 10, 12, 18);
  const s28 = scopeFor('28d', now);
  assert.equal(customUnchanged(s28, '2026-10-15', '2026-11-12'), true);
  assert.equal(customUnchanged(s28, ' 2026-10-15 ', '2026-11-12'), true, 'spaces round the words do not count');
  assert.equal(customUnchanged(s28, '2026-10-16', '2026-11-12'), false);
  assert.equal(customUnchanged(null, '', ''), false, 'no scope and blank fields: Apply shows the errors');
  assert.equal(customUnchanged(undefined, '  ', ''), false);
  assert.equal(customUnchanged(scopeFor('all', now), '', '2026-11-12'), true, 'All time keeps its open start');
});

test('focusStaysHome: focus moves to the Custom tab only from <body>, a removed node or the bar itself', async () => {
  const { focusStaysHome } = await load('layout/scope-bar.js');
  const body = { nodeName: 'BODY' };
  const el = (inBar, extra = {}) => ({ nodeName: 'BUTTON', isConnected: true, closest: (sel) => (sel === inBar ? {} : null), ...extra });
  assert.equal(focusStaysHome(null, { body }), true);
  assert.equal(focusStaysHome(body, { body }), true);
  assert.equal(focusStaysHome({ nodeName: 'HTML' }, { body }), true);
  assert.equal(focusStaysHome(el(false, { isConnected: false }), { body }), true, 'the old bar was replaced');
  assert.equal(focusStaysHome(el('#scopecap'), { body }), true, 'still inside the bar');
  assert.equal(focusStaysHome(el('.scope-pop'), { body }), true, 'still on Apply in the closed Custom popover');
  assert.equal(focusStaysHome(el('.scope-pop'), { body, popOpen: false }), true, 'closed or hidden: still home');
  assert.equal(focusStaysHome(el('.scope-pop'), { body, popOpen: true }), false, 'the reader reopened it: focus stays in the popover');
  assert.equal(focusStaysHome(el('#scopecap'), { body, popOpen: true }), true, 'the bar is home either way');
  assert.equal(focusStaysHome(el(false), { body }), false, 'the reader moved on: focus stays where they put it');
});

// ── wiring (source inspection, in the style of tests/scope-app-wiring.test.js) ─

test('app.js: scope-set with data-preset reaches setScopeFromPreset; custom opens the popover and sets nothing', () => {
  const APP = read('app.js');
  assert.match(APP, /import\s*\{[^}]*\bsetScopeFromPreset\b[^}]*\}\s*from\s*'\.\/core\/scope-state\.js'/);
  const start = APP.indexOf("'scope-set':");
  const body = APP.slice(start, APP.indexOf("'scope-clear':"));
  assert.match(body, /const preset = target\?\.dataset\?\.preset;/);
  assert.match(body, /if \(preset === 'custom'\) return _openScopeCustom\(target\);/);
  assert.match(body, /if \(preset\) \{\s*next = setScopeFromPreset\(preset\);/);
  assert.match(body, /setScopeFromZoom\(zoom\)/, 'the zoom path stays');
  assert.match(body, /setScopeFromBrush\(startIso, endIso\)/, 'the brush path stays');
});

test('app.js: scope-reset, scope-custom, scope-custom-apply and freshness-open are registered; scope-clear stays', () => {
  const APP = read('app.js');
  assert.match(APP, /'scope-clear':\s*\(\)\s*=>\s*\{/);
  assert.match(APP, /'scope-reset':\s*\(\)\s*=>\s*\{\s*state\.globalScope = clearScope\(\);/);
  assert.match(APP, /'scope-custom':\s*\(target\)\s*=>\s*_openScopeCustom\(target\)/);
  const apply = APP.slice(APP.indexOf("'scope-custom-apply':"), APP.indexOf("'freshness-open':"));
  assert.match(apply, /checkCustomRange\(from, to\)/);
  assert.match(apply, /setScopeFromBrush\(check\.startIso, check\.endIso\)/);
  assert.ok(apply.indexOf('if (!check.ok)') < apply.indexOf('state.globalScope = next'), 'a bad range applies nothing');
  assert.match(APP, /'freshness-open':/);
});

test('app.js: Apply with the fields as drawn changes nothing (a preset stays a preset) and returns focus', () => {
  const APP = read('app.js');
  const apply = APP.slice(APP.indexOf("'scope-custom-apply':"), APP.indexOf("'freshness-open':"));
  const same = apply.indexOf('if (customUnchanged(state.globalScope, from, to)) {');
  assert.ok(same !== -1 && same < apply.indexOf('checkCustomRange(from, to)'), 'checked before any range is made');
  assert.match(apply, /if \(customUnchanged\(state\.globalScope, from, to\)\) \{\s*closePopover\(\);\s*_focusScopeCustomTab\(\);\s*return;/);
});

test('app.js: after Apply the rebuilt bar\'s Custom tab takes focus, once the render has settled', () => {
  const APP = read('app.js');
  const apply = APP.slice(APP.indexOf("'scope-custom-apply':"), APP.indexOf("'freshness-open':"));
  assert.match(apply, /return Promise\.resolve\(preserveScrollAround\(\(\) => rerenderWithLoad\(\)\)\)\.then\(\(\) => _focusScopeCustomTab\(\)\);/);
  // Fix wave S7-F: the frames and the focusStaysHome guard moved into the
  // one helper, layout/scope-bar.js focusScopeTab (kit-dom tested in
  // tests/r19-d-shared-scope.test.js); app.js reads the popover state at
  // that frame and points it at the Custom tab.
  const fn = APP.slice(APP.indexOf('function _focusScopeTab('), APP.indexOf('function _scopeFieldEnter('));
  assert.match(fn, /focusScopeTab\(document, selector, \{ popOpen: \(\) => isPopoverOpen\(\), raf \}\)/);
  assert.match(fn, /function _focusScopeCustomTab\(\) \{\s*return _focusScopeTab\('\[data-preset="custom"\]'\);/);
  const SB = read('layout/scope-bar.js');
  const helper = SB.slice(SB.indexOf('export function focusScopeTab('), SB.indexOf('/** The two fields and their errors'));
  assert.match(helper, /frame\(\(\) => frame\(\(\) => frame\(/, 'one frame after render\'s double-rAF focus restore');
  assert.match(helper, /focusStaysHome\(doc\.activeElement, \{ body: doc\.body, barId, popOpen: open \}\)/, 'only while focus is still home');
  assert.match(APP, /document\.querySelector\(`#\$\{SCOPE_BAR_ID\} \[data-preset="custom"\]`\)/, 'a stable selector');
});

test('app.js: Enter in From or To applies, through the one keydown ladder (no new listener)', () => {
  const APP = read('app.js');
  const fn = APP.slice(APP.indexOf('function _scopeFieldEnter('), APP.indexOf('// The two top-bar popovers'));
  assert.match(fn, /event\.key !== 'Enter'/);
  assert.match(fn, /t\.id !== SCOPE_FROM_ID && t\.id !== SCOPE_TO_ID/);
  assert.match(fn, /_dispatchSynthetic\('scope-custom-apply'\)/);
  const ladder = APP.slice(APP.indexOf('function _globalKeydown(event) {'));
  assert.match(ladder.slice(0, 6000), /if \(_scopeFieldEnter\(event\)\) return;/);
  assert.equal((APP.match(/_scopeFieldEnter\(/g) || []).length, 2, 'defined once, called once');
});

test('ctx.scope is the same value as ctx.globalScope, declared in GLOBAL_CTX_KEYS', async () => {
  const CTX = read('ctx/build-ctx.js');
  const keys = CTX.slice(CTX.indexOf('GLOBAL_CTX_KEYS = ['), CTX.indexOf('];', CTX.indexOf('GLOBAL_CTX_KEYS = [')));
  assert.match(keys, /'scope'/);
  assert.match(keys, /'globalScope'/);
  assert.match(CTX, /scope:\s*state\.globalScope\s*\|\|\s*null/);
});

test('passport scopeChip emits scope-reset, which has a handler', async () => {
  const P = await load('components/passport.js');
  const html = P.scopeChip({ text: 'Spotify only' });
  assert.match(html, /data-action="scope-reset"/);
  assert.doesNotMatch(html, /scope:clear/);
});

test('the shell draws the bar in the left group, after history, and names a preset scope in words', async () => {
  const { renderShell } = await load('layout/shell.js');
  const { scopeFor } = await load('core/scope-state.js');
  const html = renderShell({
    workspace: { artists: [] }, route: 'today', activeArtistId: null, bodyHtml: '<div>body</div>',
    themeMode: 'light', theme: { mode: 'light' }, notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    globalScope: scopeFor('28d', Date.UTC(2026, 10, 12)), compareCount: 2,
  });
  const left = html.slice(html.indexOf('<div class="cx cx-l">'), html.indexOf('<div class="cx cx-r">'));
  assert.ok(left.indexOf('id="histcap"') !== -1 && left.indexOf('id="histcap"') < left.indexOf('id="scopecap"'));
  assert.match(left, /<div id="scopecap" class="cpill lg tb-nodrag" data-glass data-island="chrome-pop" data-island-id="scopecap" data-island-hash="scope-[0-9a-f]{8}">/);
  // Plan D Task 8a: the scope is named in words in the bar itself (no chip in
  // <main> any more), and its Clear says what it clears.
  assert.match(left, /data-scope-words="Last 28 days"/);
  assert.match(left, /aria-label="Clear the time range, Last 28 days"/);
  assert.doesNotMatch(html, /Scoped to/);
  assert.doesNotMatch(left, /id="freshcap"/, 'no pill without a model');
});

// ── final fix wave, item 3 (final review A2 I-1): a top-bar repaint keeps the
// Custom range popover open ─────────────────────────────────────────────────

const SHELL_BASE = Object.freeze({
  workspace: { artists: [] }, route: 'today', activeArtistId: null, bodyHtml: '<div>body</div>',
  themeMode: 'light', theme: { mode: 'light' }, notice: null,
  activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
});
const scopeTag = (html) => html.match(/<div id="scopecap"[^>]*>/)[0];
const hashOf = (html) => scopeTag(html).match(/data-island-hash="([^"]*)"/)[1];

test('A2 I-1: the scope capsule is a chrome island whose hash is its own markup\'s; a change outside the bar keeps the hash', async () => {
  const { renderShell } = await load('layout/shell.js');
  const { scopeFor } = await load('core/scope-state.js');
  const { freshnessPillModel } = await load('layout/freshness-pill.js');
  const { renderScopeBar, scopeBarHash } = await load('layout/scope-bar.js');
  const scope = scopeFor('28d', Date.UTC(2026, 10, 12));
  const a = renderShell({ ...SHELL_BASE, globalScope: scope, compareCount: 2 });
  const pill = freshnessPillModel({ datasetDate: '2026-11-10', today: '2026-11-12' });
  const b = renderShell({ ...SHELL_BASE, globalScope: scope, compareCount: 2, freshnessPill: pill });
  assert.notEqual(a, b, 'the top bar markup changed (the pill arrived)');
  assert.match(b, /id="freshcap"/);
  assert.equal(hashOf(a), hashOf(b), 'the bar\'s own markup did not change, so its hash did not');
  assert.equal(hashOf(a), scopeBarHash(renderScopeBar({ scope, compareOpen: false, compareCount: 2 })));
  // A change to the bar itself is a new hash: the fresh markup wins.
  assert.notEqual(hashOf(renderShell({ ...SHELL_BASE, globalScope: scopeFor('7d', Date.UTC(2026, 10, 12)), compareCount: 2 })), hashOf(a));
  assert.notEqual(hashOf(renderShell({ ...SHELL_BASE, globalScope: scope, compareCount: 3 })), hashOf(a));
  assert.equal(scopeBarHash('x'), scopeBarHash('x'), 'deterministic');
  // The kind is registered (the shell imports layout/chrome-actions.js).
  const islands = await load('core/islands.js');
  assert.equal(islands.hasIslandType('chrome-pop'), true);
});

// A minimal DOM: just what core/islands.js and the popover's detach check
// read (children, parentNode, attributes, querySelectorAll('[data-island]'),
// isConnected).
class Node0 {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentNode = null;
  }
  get dataset() { return undefined; }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  replaceChild(n, o) { const i = this.children.indexOf(o); if (i < 0) throw new Error('not a child'); if (n.parentNode) n.parentNode.removeChild(n); this.children[i] = n; n.parentNode = this; o.parentNode = null; return o; }
  replaceWith(n) { if (this.parentNode) this.parentNode.replaceChild(n, this); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n.tagName === 'BODY'; }
  querySelectorAll(sel) {
    if (sel !== '[data-island]') return [];
    const out = [];
    const walk = (el) => { for (const c of el.children) { if (c.attrs.has('data-island')) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}
// The top bar's left group as the shell writes it: the history capsule, the
// scope capsule (its island attributes read from a real renderShell string),
// the pill capsule; the Custom tab is the popover's trigger.
function leftGroup(shellHtml) {
  const tag = scopeTag(shellHtml);
  const attr = (n) => tag.match(new RegExp(`${n}="([^"]*)"`))[1];
  const group = new Node0('div', { class: 'cx cx-l' });
  group.appendChild(new Node0('div', { id: 'histcap' }));
  const cap = group.appendChild(new Node0('div', { id: 'scopecap', 'data-island': attr('data-island'), 'data-island-id': attr('data-island-id'), 'data-island-hash': attr('data-island-hash') }));
  const custom = cap.appendChild(new Node0('button', { 'data-preset': 'custom', 'aria-expanded': 'false' }));
  if (/id="freshcap"/.test(shellHtml)) group.appendChild(new Node0('div', { id: 'freshcap' }));
  return { group, custom };
}

test('A2 I-1: a top-bar repaint with the Custom popover open keeps its trigger connected, so the popover stays open', async () => {
  const islands = await load('core/islands.js');
  const { renderShell } = await load('layout/shell.js');
  const { scopeFor } = await load('core/scope-state.js');
  const { freshnessPillModel } = await load('layout/freshness-pill.js');
  const scope = scopeFor('28d', Date.UTC(2026, 10, 12));
  const before = renderShell({ ...SHELL_BASE, globalScope: scope });
  const after = renderShell({ ...SHELL_BASE, globalScope: scope, freshnessPill: freshnessPillModel({ datasetDate: '2026-11-10', today: '2026-11-12' }) });

  const body = new Node0('body');
  const host = body.appendChild(new Node0('div', { id: 'sa-chrome' }));
  const live = leftGroup(before);
  host.appendChild(live.group);
  // The popover is open on the Custom tab (components/popover.js keeps it as
  // _for and closes when _for.isConnected is false).
  live.custom.setAttribute('aria-expanded', 'true');
  const popoverFor = live.custom;

  // The commit pass: harvest, write the fresh string, adopt.
  const token = islands.harvestIslands(host);
  host.removeChild(live.group);
  const fresh = leftGroup(after);
  host.appendChild(fresh.group);
  islands.adoptIslands(host, token);

  assert.equal(popoverFor.isConnected, true, 'the trigger is back in the document: watchDetach does not close the popover');
  assert.equal(fresh.group.children[1], popoverFor.parentNode, 'the live scope capsule sits in the fresh left group');
  assert.equal(popoverFor.getAttribute('aria-expanded'), 'true', 'the open state is kept');
  assert.equal(fresh.custom.isConnected, false, 'the fresh copy of the bar was dropped');
  assert.ok(fresh.group.children.some((c) => c.getAttribute('id') === 'freshcap'), 'the rest of the group is the fresh markup');

  // A repaint that changes the bar itself (a new scope) is a fresh bar: R1.
  const changed = renderShell({ ...SHELL_BASE, globalScope: scopeFor('7d', Date.UTC(2026, 10, 12)) });
  const token2 = islands.harvestIslands(host);
  host.removeChild(fresh.group);
  const next = leftGroup(changed);
  host.appendChild(next.group);
  islands.adoptIslands(host, token2);
  assert.equal(popoverFor.isConnected, false, 'a changed bar is drawn fresh (and the popover closes, as before)');
  assert.equal(next.custom.isConnected, true);
});

// ── the narrow top bar (final fix wave, ruling R140) ────────────────────────

test('R140: the range tabs sit in their own box, Compare beside it', async () => {
  const { renderScopeBar } = await load('layout/scope-bar.js');
  const html = renderScopeBar({ scope: null, compareCount: 2 });
  assert.match(html, /^<div class="scope-bar" role="group" aria-label="Scope"><div class="scope-bar__tabs"><div class="kit-seg kit-seg--sm" role="tablist"/);
  assert.match(html, /<\/div><\/div><span class="scope-bar__compare">/, 'the tab box closes right after the segmented control');
  assert.equal((html.match(/class="scope-bar__tabs"/g) || []).length, 1);
});

test('R140: scopeRevealLeft moves the tab box as little as it can', async () => {
  const { scopeRevealLeft } = await load('layout/scope-bar.js');
  assert.equal(scopeRevealLeft({ scrollLeft: 0, clientWidth: 90, start: 10, end: 60 }), 0, 'already in view: unchanged');
  assert.equal(scopeRevealLeft({ scrollLeft: 0, clientWidth: 90, start: 116, end: 174 }), 84, 'to the right: its end lines up');
  assert.equal(scopeRevealLeft({ scrollLeft: 120, clientWidth: 90, start: 58, end: 116 }), 58, 'to the left: its start lines up');
  assert.equal(scopeRevealLeft({ scrollLeft: 0, clientWidth: 7, start: 116, end: 174 }), 116, 'wider than the box: its start lines up');
  assert.equal(scopeRevealLeft({}), 0);
});

test('R140: the tab box is display: contents at wide widths and scrolls sideways below 1100 px', () => {
  const css = read('styles/13-shell-scope.css');
  assert.match(css, /\n\.scope-bar__tabs \{\n  display: contents;\n\}/, 'wide widths: the box draws nothing');
  const at = css.indexOf('@media (max-width: 1099px) {');
  assert.ok(at > 0, 'the narrow rung');
  const rung = css.slice(at);
  assert.match(rung, /#scopecap \{\n    flex: 0 1 auto;\n    min-width: 0;\n  \}/);
  assert.match(rung, /#scopecap \.scope-bar__tabs \{\n    display: flex;\n    flex: 0 1 auto;\n    min-width: 0;\n    overflow-x: auto;\n    overflow-y: hidden;\n    overscroll-behavior-x: contain;\n    scrollbar-width: none;/);
  assert.match(rung, /#scopecap \.scope-bar__tabs::-webkit-scrollbar \{ display: none; \}/);
  assert.match(rung, /#scopecap \.scope-bar__tabs > \.kit-seg \{\n    flex: none;\n    max-width: none;\n  \}/);
  assert.doesNotMatch(css, /@media \(min-width[^{]*\{[^}]*scope-bar__tabs/, 'nothing new at 1100 px and up');
});

test('R140: at 780 px and under the search and Journal take their glyph forms', () => {
  const css = read('styles/02-shell-topbar.css');
  const at = css.indexOf('@media (max-width: 780px) {');
  const end = css.indexOf('@media (max-width: 620px)', at);
  const rung = css.slice(at, end);
  assert.match(rung, /#searchcap \{ min-width: 0; width: var\(--pill-h\); \}/);
  assert.match(rung, /#searchcap :is\(\.srch-ph, \.kbd\) \{ display: none; \}/);
  assert.match(rung, /#journalcap \{ width: var\(--pill-h\); \}/);
  assert.match(rung, /#utilcap \.tb-textbtn-label \{ display: none; \}/);
});

test('R140: app.js shows the selected tab after a chrome write, on focus and after a resize', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(src, /for \(const \[regionEl, token\] of _islandTokens\) adoptIslands\(regionEl, token\);\n  \/\/ A narrow top bar shows the selected range tab \(ruling R140\)\.\n  if \(wantChrome\) \{ try \{ _revealScopeTab\(null\); \}/);
  // SHARED-F4: the focus path is the one guarded helper (a tab focused under
  // a held pointer press is not moved; tests/r19-d-shared-scope-fit.test.js).
  assert.match(src, /bindScopeTabReveal\(document, _revealScopeTab\);/);
  assert.match(src, /window\.addEventListener\('resize', \(\) => \{\n    if \(queued\) return;/);
  assert.match(src, /_initScopeReveal\(\); \/\/ R140/);
  assert.match(src, /if \(!box \|\| box\.scrollWidth <= box\.clientWidth\) return;/, 'wide widths: nothing scrolls');
});
