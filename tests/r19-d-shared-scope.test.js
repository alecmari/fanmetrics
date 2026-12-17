'use strict';

// tests/r19-d-shared-scope.test.js — 1.9 Plan D (shared), Tasks 8a and 8b.
//
// 8a: one scope in the shell. A set scope shows in the top bar's scope bar
// only, with a Clear that says what it clears; <main> draws no scope chip and
// no reader as-of strip (the freshness pill is the one place for as-of). The
// sidebar's work count and the freshness pill's urgent list follow the chosen
// artist (workArtistId), and with All artists they count the whole workspace.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Copied from tests/r19-b-work-count.test.js (the queue's real shape).
const A = { accountId: 'acc-a', name: 'Mara Vale' };
const B = { accountId: 'acc-b', name: 'Ivy Calder' };
const item = (key, tier, artists, extra = {}) => ({
  key, tier, service: key.split(':')[1] || key, gesture: key, artists, reason: 'Due.', ...extra,
});

let SS;
let BM;
let shell;
test.before(async () => {
  SS = await import(url('core', 'scope-state.js'));
  BM = await import(url('layout', 'bell-model.js'));
  shell = await import(url('layout', 'shell.js'));
});

const WS = { artists: [{ id: A.accountId, name: A.name }, { id: B.accountId, name: B.name }] };
function shellWith(overrides = {}) {
  return shell.renderShell({
    workspace: WS, route: 'today', activeArtistId: null, bodyHtml: '<div>body</div>',
    themeMode: 'light', theme: {}, notice: null, ...overrides,
  });
}
// The number Today Task 5 prints for one artist.
const captureTileLeft = (q, id) => BM.capturesLeft(q, { artistId: id }).total;

// ── Task 8a ────────────────────────────────────────────────────────────────

test('a set scope shows in the top bar only, with a Clear that names it', () => {
  const html = shellWith({ globalScope: SS.scopeFor('28d', Date.parse('2026-11-16T15:00:00Z')) });
  assert.doesNotMatch(html, /gscope-chip/);
  assert.match(html, /data-action="scope-clear"[^>]*aria-label="Clear the time range, Last 28 days"|aria-label="Clear the time range, Last 28 days"[^>]*data-action="scope-clear"/);
});

test('a custom scope: the Clear names its dates in words', () => {
  // SHARED-F I-3: the current Central year, so the short (no-year) words stay what is pinned.
  const Y = Number(SS.scopeToday(Date.now()).slice(0, 4));
  const html = shellWith({ globalScope: { startMs: Date.UTC(Y, 9, 1), endMs: Date.UTC(Y, 10, 9), preset: null } });
  assert.match(html, /aria-label="Clear the time range, Oct 1 to Nov 9"/);
  assert.doesNotMatch(html, /gscope-chip/);
});

test('no scope, no Clear', () => assert.doesNotMatch(shellWith({ globalScope: null }), /data-action="scope-clear"/));

test('a reader Mac says as-of once, in the pill, not in <main>', () => {
  const html = shellWith({ collectRole: 'reader', freshness: { show: true, state: 'ok', figure: 'Mon 9 Nov, 10:40', lead: 'As of Al’s capture' } });
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  assert.ok(main.length > 0, 'the shell drew <main>');
  assert.doesNotMatch(main, /class="fstrip"/);
});

// Queue: key k1 owed by A and B (overdue), k2 owed by A only (closing_window), k3 owed by B only (pitching).
const Q = { items: [item('k1', 'overdue', [A, B]), item('k2', 'closing_window', [A]), item('k3', 'pitching', [B])] };

test('the sidebar counts the chosen artist, like Today; All artists counts the workspace', () => {
  assert.equal(BM.workArtistId({ activeArtistId: A.accountId }), A.accountId);
  assert.equal(BM.workArtistId({ activeArtistId: null }), null);
  assert.equal(BM.workArtistId({ activeArtistId: '' }), null);
  const sideA = BM.capturesLeft(Q, { artistId: BM.workArtistId({ activeArtistId: A.accountId }) });
  assert.deepEqual(sideA, { total: 2, urgent: 2 });
  assert.equal(sideA.total, captureTileLeft(Q, A.accountId), 'the number Today Task 5 prints for A');
  assert.deepEqual(BM.capturesLeft(Q, { artistId: BM.workArtistId({ activeArtistId: null }) }), { total: 3, urgent: 2 });
  assert.equal(BM.urgentCaptures(Q, { artistId: A.accountId }).length, sideA.urgent, 'the pill lists what the sidebar counts');
});

test('workArtistId: anything but a non-empty string is All artists', () => {
  assert.equal(BM.workArtistId(null), null);
  assert.equal(BM.workArtistId({}), null);
  assert.equal(BM.workArtistId({ activeArtistId: 42 }), null);
});

test('the shell row prints the chosen artist’s count', () => {
  const html = shellWith({ activeArtistId: B.accountId, connectionsCount: BM.capturesLeft(Q, { artistId: B.accountId }) });
  assert.match(html, /aria-label="2 captures to do, 1 needs you"/);
});

test('app.js passes the chosen artist to both work counts, behind the same gates', () => {
  const src = read('renderer/social/app.js');
  assert.match(src, /connectionsCount: state\.captureScope === 'full' \? capturesLeft\(_bellQueue, \{ artistId: workArtistId\(state\) \}\) : null/);
  assert.match(src, /staleItems: !isReader && state\.captureScope === 'full' \? urgentCaptures\(_bellQueue, \{ artistId: workArtistId\(state\) \}\) : null/);
});

// ── Task 8b: a chart on another window ─────────────────────────────────────
//
// A chart may show a window other than the scope; it says so in its head and
// one press brings it back to the scope. The window keeps the chart's own
// source and freshness (the chip only names days; it never draws a value).

let WC;
let PF;
test.before(async () => {
  WC = await import(url('components', 'window-chip.js'));
  PF = await import(url('lib', 'passport-format.js'));
});

const NOW = Date.parse('2026-11-16T15:00:00Z');
const S28 = () => SS.scopeFor('28d', NOW);

test('scope days are the UTC days of the scope', () => {
  assert.deepEqual(SS.scopeDays(S28()), { from: '2026-10-19', to: '2026-11-16' });
  assert.deepEqual(SS.scopeDays(SS.scopeFor('all', NOW)), { from: null, to: '2026-11-16' });
  assert.equal(SS.scopeDays(null), null);
  assert.equal(SS.scopeDays({ startMs: NaN, endMs: NaN, preset: null }), null, 'an unreadable scope is no scope');
});

test('a chart takes its own window, else the scope, else the screen default', () => {
  const fallback = { from: '2026-08-01', to: '2026-11-16' };
  const none = SS.chartWindowFor({ scope: null, chartWindows: {} }, 'aud-weekly', fallback);
  assert.deepEqual(none, { from: '2026-08-01', to: '2026-11-16', source: 'screen' });
  assert.deepEqual(SS.chartWindowFor({ scope: S28(), chartWindows: {} }, 'aud-weekly', fallback), { from: '2026-10-19', to: '2026-11-16', source: 'scope' });
  const own = SS.chartWindowFor({ scope: S28(), chartWindows: { 'aud-weekly': { from: '2026-09-01', to: '2026-11-16' } } }, 'aud-weekly', fallback);
  assert.deepEqual(own, { from: '2026-09-01', to: '2026-11-16', source: 'chart' });
  assert.equal(SS.chartWindowFor({ scope: S28() }, 'aud-weekly', fallback).source, 'scope', 'no chartWindows map: the scope');
});

test('setChartWindow and clearChartWindow write only the state they are given', () => {
  const state = { chartWindows: {} };
  SS.setChartWindow(state, 'aud-weekly', { from: '2026-09-01', to: '2026-11-16' });
  assert.deepEqual(state.chartWindows, { 'aud-weekly': { from: '2026-09-01', to: '2026-11-16' } });
  SS.setChartWindow(state, 'rel-streams', { from: '2026-10-01', to: '2026-11-01' });
  SS.clearChartWindow(state, 'aud-weekly');
  assert.deepEqual(state.chartWindows, { 'rel-streams': { from: '2026-10-01', to: '2026-11-01' } });
  const bare = {};
  SS.clearChartWindow(bare, 'x');
  assert.deepEqual(bare.chartWindows, {});
});

test('the chip shows only when the chart differs from the scope, and resets in one press', () => {
  assert.equal(WC.windowChip({ chartId: 'aud-weekly', window: { from: '2026-10-19', to: '2026-11-16' }, scope: S28() }), '');
  assert.equal(WC.windowChip({ chartId: 'aud-weekly', window: { from: '2026-09-01', to: '2026-11-16' }, scope: null }), '');
  const chip = WC.windowChip({ chartId: 'aud-weekly', window: { from: '2026-09-01', to: '2026-11-16' }, scope: S28() });
  assert.match(chip, new RegExp(`This chart shows ${PF.fmtDay('2026-09-01')} to ${PF.fmtDay('2026-11-16')}`));
  assert.match(chip, /data-action="chart-window-reset"[^>]*data-chart-id="aud-weekly"/);
  assert.match(chip, />Use last 28 days</);
  assert.match(chip, /^<div class="win-chip" data-chart-id="aud-weekly">/);
});

test('a custom scope: the reset names its dates; All time says so', () => {
  const custom = { startMs: Date.UTC(2026, 9, 1), endMs: Date.UTC(2026, 10, 9), preset: null };
  const chip = WC.windowChip({ chartId: 'rel-streams', window: { from: '2026-09-01', to: '2026-11-16' }, scope: custom });
  assert.match(chip, new RegExp(`>Use ${PF.fmtDay('2026-10-01')} to ${PF.fmtDay('2026-11-09')}<`));
  const all = WC.windowChip({ chartId: 'rel-streams', window: { from: '2026-09-01', to: '2026-11-16' }, scope: SS.scopeFor('all', NOW) });
  assert.match(all, />Use all time</);
});

test('the chip escapes the chart id and draws no number', () => {
  const chip = WC.windowChip({ chartId: '"><img src=x>', window: { from: '2026-09-01', to: '2026-11-16' }, scope: S28() });
  assert.doesNotMatch(chip, /<img/);
  assert.equal(WC.windowChip({ chartId: 'aud-weekly', window: null, scope: S28() }), '', 'no window, no chip');
});

test('app.js registers chart-window-reset beside scope-clear; state and ctx carry chartWindows', () => {
  const app = read('renderer/social/app.js');
  assert.match(app, /'chart-window-reset': \(target\) => \{\s*clearChartWindow\(state, target\.dataset\.chartId\);[\s\S]*?return Promise\.resolve\(preserveScrollAround\(\(\) => rerenderWithLoad\(\)\)\)/);
  assert.match(read('renderer/social/state/index.js'), /chartWindows: \{\},/);
  const ctx = read('renderer/social/ctx/build-ctx.js');
  const keys = ctx.slice(ctx.indexOf('GLOBAL_CTX_KEYS = ['), ctx.indexOf('];', ctx.indexOf('GLOBAL_CTX_KEYS = [')));
  assert.match(keys, /'chartWindows'/);
  assert.match(ctx, /chartWindows: state\.chartWindows && typeof state\.chartWindows === 'object' \? state\.chartWindows : \{\}/);
});

// ── Fix wave S7-F (review I2, I3, I5) ──────────────────────────────────────
//
// I2: a custom scope says its days in the bar itself (the Custom tab's
// visible label is the dates, with the full dates in its tip and the dates
// in its name). I3 and I5: after Clear or a chart's reset, focus lands on a
// tab in the bar, never on <body>.

const { KitDocument, mount } = require('./helpers/kit-dom.js');

let SB;
test.before(async () => { SB = await import(url('layout', 'scope-bar.js')); });

const customTab = (html) => {
  const at = html.indexOf('data-value="custom"');
  const open = html.lastIndexOf('<button', at);
  return html.slice(open, html.indexOf('</button>', at) + '</button>'.length);
};
const visible = (tabHtml) => tabHtml.replace(/<[^>]*>/g, '');
const CUSTOM = { startMs: Date.UTC(2026, 9, 1), endMs: Date.UTC(2026, 10, 9), preset: null };

test('I2: with a custom scope the Custom tab shows its dates, names them and tips the full dates', () => {
  const tab = customTab(SB.renderScopeBar({ scope: CUSTOM, now: NOW }));
  assert.equal(visible(tab), 'Oct 1 to Nov 9');
  assert.match(tab, /aria-label="Custom range, Oct 1 to Nov 9"/);
  assert.match(tab, /data-tip="Custom range, Oct 1, 2026 to Nov 9, 2026"/);
  assert.match(tab, /aria-selected="true"/);
  assert.match(tab, /data-scope-dates=""/, 'the CSS hook for the dates form');
  assert.doesNotMatch(tab, /—/, 'no em dash');
});

test('I2: with no scope, or a preset, the tab says Custom and carries no dates', () => {
  for (const scope of [null, SS.scopeFor('28d', NOW), SS.scopeFor('all', NOW)]) {
    const tab = customTab(SB.renderScopeBar({ scope }));
    assert.equal(visible(tab), 'Custom');
    assert.match(tab, /aria-label="Custom range"/);
    assert.doesNotMatch(tab, /data-tip=|data-scope-dates/);
  }
});

// SHARED-F (controller's year ruling) rewrote this test: the visible label
// used to drop the years. It still protects: the tip says both years, and
// the name contains the visible label; now the label itself says the years.
test('I2: a long range across years shows both years in its label, its name and its tip', () => {
  const long = { startMs: Date.UTC(2019, 8, 30), endMs: Date.UTC(2026, 11, 31), preset: null };
  const tab = customTab(SB.renderScopeBar({ scope: long, now: NOW }));
  assert.equal(visible(tab), 'Sep 30, 2019 to Dec 31, 2026');
  assert.match(tab, /data-tip="Custom range, Sep 30, 2019 to Dec 31, 2026"/);
  assert.match(tab, /aria-label="Custom range, Sep 30, 2019 to Dec 31, 2026"/);
});

test('I2: an unreadable custom scope says Custom and injects nothing', () => {
  const bad = { startMs: '<img src=x onerror=1>', endMs: '"><script>', preset: null };
  const html = SB.renderScopeBar({ scope: bad });
  assert.doesNotMatch(html, /<img|<script|onerror/);
  assert.equal(visible(customTab(html)), 'Custom');
});

const SYNC = (fn) => fn();
async function barDoc(scope, extra = '') {
  const doc = new KitDocument();
  const nodes = await mount(doc, `<div id="scopecap">${SB.renderScopeBar({ scope })}</div>${extra}`);
  return { doc, nodes };
}
async function rebuild(doc, nodes, scope, extra = '') {
  for (const n of nodes) n.parentNode.removeChild(n);
  return mount(doc, `<div id="scopecap">${SB.renderScopeBar({ scope })}</div>${extra}`);
}

test('I3: after Clear rebuilds the bar, focus is on a tab inside #scopecap', async () => {
  const { doc, nodes } = await barDoc(S28());
  const clear = doc.querySelector('#scopecap [data-action="scope-clear"]');
  clear.focus();
  await rebuild(doc, nodes, null);
  const got = await SB.focusScopeTab(doc, undefined, { raf: SYNC });
  assert.ok(got, 'a tab took focus');
  assert.equal(doc.activeElement, got);
  assert.equal(got.getAttribute('role'), 'tab');
  assert.ok(got.closest('#scopecap'));
  assert.equal(got.getAttribute('tabindex'), '0', 'the bar\'s roving stop');
});

test('I3: a reader who moved on keeps their place', async () => {
  const { doc, nodes } = await barDoc(S28(), '<button id="elsewhere" type="button">x</button>');
  await rebuild(doc, nodes, null, '<button id="elsewhere2" type="button">x</button>');
  const other = doc.querySelector('#elsewhere2');
  other.focus();
  assert.equal(await SB.focusScopeTab(doc, undefined, { raf: SYNC }), null);
  assert.equal(doc.activeElement, other);
});

test('I5: after a chart\'s reset removes its chip, focus is on the scope tab the chart now follows', async () => {
  const chip = (on) => `<main>${on ? WC.windowChip({ chartId: 'aud-weekly', window: { from: '2026-09-01', to: '2026-11-16' }, scope: S28() }) : ''}</main>`;
  const { doc, nodes } = await barDoc(S28(), chip(true));
  const btn = doc.querySelector('[data-action="chart-window-reset"]');
  btn.focus();
  await rebuild(doc, nodes, S28(), chip(false));
  const got = await SB.focusScopeTab(doc, SB.SCOPE_SELECTED_TAB, { raf: SYNC });
  assert.ok(got);
  assert.equal(doc.activeElement, got);
  assert.equal(got.getAttribute('data-preset'), '28d');
});

test('I5: with no selected tab the helper falls back to the roving stop', async () => {
  const { doc } = await barDoc(null);
  const got = await SB.focusScopeTab(doc, SB.SCOPE_SELECTED_TAB, { raf: SYNC });
  assert.equal(got && got.getAttribute('tabindex'), '0');
});

test('I3 and I5: app.js chains the one helper after Clear and after a chart reset', () => {
  const app = read('renderer/social/app.js');
  const clear = app.slice(app.indexOf("'scope-clear':"), app.indexOf("'chart-window-reset':"));
  assert.match(clear, /return Promise\.resolve\(preserveScrollAround\(\(\) => rerenderWithLoad\(\)\)\)\.then\(\(\) => _focusScopeTab\(\)\);/);
  const reset = app.slice(app.indexOf("'chart-window-reset':"), app.indexOf("'scope-reset':"));
  assert.match(reset, /clearChartWindow\(state, target\.dataset\.chartId\);/);
  assert.match(reset, /\.then\(\(\) => _focusScopeTab\(SCOPE_SELECTED_TAB\)\);/);
  const fn = app.slice(app.indexOf('function _focusScopeTab('), app.indexOf('function _scopeFieldEnter('));
  assert.match(fn, /focusScopeTab\(document, selector, \{ popOpen: \(\) => isPopoverOpen\(\), raf \}\)/);
});

// ── SHARED-F commit 3: the scope's today is the Central day (I5) ──────────────
//
// Every data day in the app is a Central day (America/Chicago). A preset
// window ends at the start of the Central today, never on a future day.
// Scope milliseconds stay the UTC midnight of that calendar day, so
// windowLabel and every stored scope read as before.

const at = (iso) => Date.parse(iso);
test('I5: 17:30 Central (23:30Z) is the same day both ways', () => {
  const s = SS.scopeFor('28d', at('2026-11-16T23:30:00Z'));
  assert.deepEqual(SS.scopeDays(s), { from: '2026-10-19', to: '2026-11-16' });
  assert.equal(s.endMs, Date.UTC(2026, 10, 16));
});
test('I5: 19:00 Central on the 16th (01:00Z on the 17th): the window ends on the 16th', () => {
  const s = SS.scopeFor('28d', at('2026-11-17T01:00:00Z'));
  assert.equal(SS.scopeDays(s).to, '2026-11-16');
  assert.equal(SS.scopeToday(at('2026-11-17T01:00:00Z')), '2026-11-16');
  assert.equal(SS.scopeDays(SS.scopeFor('all', at('2026-11-17T05:30:00Z'))).to, '2026-11-16', '23:30 Central');
  assert.equal(SS.scopeDays(SS.scopeFor('7d', at('2026-11-17T06:00:00Z'))).to, '2026-11-17', 'Central midnight');
});
test('I5: across both clock-change days', () => {
  // Spring forward, Sunday Mar 8 2026 at 2:00 CST (08:00Z).
  assert.equal(SS.scopeToday(at('2026-03-08T05:59:00Z')), '2026-03-07', '23:59 CST on the 7th');
  assert.equal(SS.scopeToday(at('2026-03-08T06:00:00Z')), '2026-03-08', '00:00 CST on the 8th');
  assert.equal(SS.scopeToday(at('2026-03-09T04:59:00Z')), '2026-03-08', '23:59 CDT on the 8th');
  assert.equal(SS.scopeToday(at('2026-03-09T05:00:00Z')), '2026-03-09', '00:00 CDT on the 9th');
  // Fall back, Sunday Nov 1 2026 at 2:00 CDT (07:00Z).
  assert.equal(SS.scopeToday(at('2026-11-01T04:59:00Z')), '2026-10-31', '23:59 CDT on Oct 31');
  assert.equal(SS.scopeToday(at('2026-11-01T05:00:00Z')), '2026-11-01', '00:00 CDT on Nov 1');
  assert.equal(SS.scopeToday(at('2026-11-02T05:59:00Z')), '2026-11-01', '23:59 CST on Nov 1');
  assert.equal(SS.scopeToday(at('2026-11-02T06:00:00Z')), '2026-11-02', '00:00 CST on Nov 2');
  const s = SS.scopeFor('7d', at('2026-11-02T05:59:00Z'));
  assert.deepEqual(SS.scopeDays(s), { from: '2026-10-25', to: '2026-11-01' });
  assert.equal(s.endMs - s.startMs, 7 * 86400000, 'a preset is whole days of UTC midnights, clock change or not');
});
test('F: at 23:30 Central the Custom popover’s To starts on the Central day, not tomorrow', () => {
  assert.equal(SB.customPrefill(SS.scopeFor('28d', at('2026-11-17T05:30:00Z'))).to, '2026-11-16');
});
test('F: the freshness pill counts Central days: data from the 16th at 23:30 Central is from today', async () => {
  const FP = await import(url('layout', 'freshness-pill.js'));
  const today = SS.scopeToday(at('2026-11-17T05:30:00Z'));
  assert.equal(FP.freshnessPillModel({ datasetDate: '2026-11-16', today }).ageDays, 0);
  // A reader row's time is placed on the Central calendar too.
  const m = FP.freshnessPillModel({ datasetDate: '2026-11-16', today, reader: { show: true, sources: [{ label: 'Spotify', at: '2026-11-17T04:00:00.000Z' }] } });
  assert.equal(m.rows[0].age, 'Today');
  // app.js hands the pill the Central today, never the UTC date.
  const app = read('renderer/social/app.js');
  const body = app.slice(app.indexOf('function _freshnessPillNow'), app.indexOf('function _freshnessPillNow') + 1500);
  assert.match(body, /today: scopeToday\(Date\.now\(\)\)/);
  assert.doesNotMatch(body, /toISOString\(\)\.slice\(0, 10\)/);
});

// ── SHARED-F: a dated range shows its years (controller's year ruling) ────────

test('years: a range inside the current Central year stays short; otherwise both ends say their years', () => {
  const D = (y, m, d) => Date.UTC(y, m - 1, d);
  const words = (a, b, now = NOW) => SB.scopeDatesWords({ startMs: a, endMs: b, preset: null }, now);
  assert.equal(words(D(2026, 10, 1), D(2026, 11, 9)), 'Oct 1 to Nov 9');
  assert.equal(words(D(2025, 12, 20), D(2026, 1, 10)), 'Dec 20, 2025 to Jan 10, 2026');
  assert.equal(words(D(2025, 3, 1), D(2025, 4, 9)), 'Mar 1, 2025 to Apr 9, 2025', 'both ends in another year');
  // The current year is the Central year: at 23:30 Central on Dec 31 it is still that year.
  assert.equal(words(D(2026, 10, 1), D(2026, 11, 9), at('2027-01-01T05:30:00Z')), 'Oct 1 to Nov 9');
  assert.equal(words(D(2026, 10, 1), D(2026, 11, 9), at('2027-01-01T06:30:00Z')), 'Oct 1, 2026 to Nov 9, 2026');
  // The tab's visible label, its name and the Clear's name use the same words.
  const scope = { startMs: D(2025, 12, 20), endMs: D(2026, 1, 10), preset: null };
  const html = SB.renderScopeBar({ scope, now: NOW });
  const tab = customTab(html);
  assert.equal(visible(tab), 'Dec 20, 2025 to Jan 10, 2026');
  assert.match(tab, /aria-label="Custom range, Dec 20, 2025 to Jan 10, 2026"/);
  assert.match(tab, /data-tip="Custom range, Dec 20, 2025 to Jan 10, 2026"/);
  assert.equal(SB.scopeClearName(scope, NOW), 'Clear the time range, Dec 20, 2025 to Jan 10, 2026');
  assert.match(html, /aria-label="Clear the time range, Dec 20, 2025 to Jan 10, 2026"/);
  assert.doesNotMatch(html, /—/);
});

test('years: the yeared tab carries its own CSS hook, and the rungs make room for it (measured 65 px wider)', () => {
  const D = (y, m, d) => Date.UTC(y, m - 1, d);
  const yeared = customTab(SB.renderScopeBar({ scope: { startMs: D(2025, 5, 31), endMs: D(2026, 5, 31), preset: null }, now: NOW }));
  assert.match(yeared, /data-scope-years=""/);
  assert.doesNotMatch(customTab(SB.renderScopeBar({ scope: CUSTOM, now: NOW })), /data-scope-years/);
  const top = read('renderer/social/styles/02-shell-topbar.css');
  const scope = read('renderer/social/styles/13-shell-scope.css');
  for (const [css, px] of [[top, 1505], [top, 1310], [top, 1256], [top, 1130], [scope, 1755], [scope, 1675], [scope, 1585]]) {
    assert.match(css, new RegExp(`max-width: ${px}px\\) \\{[^}]*data-scope-years`), `the ${px} twin`);
  }
});
