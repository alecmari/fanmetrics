'use strict';

// tests/r19-b-freshness-pill.test.js — the top bar's freshness pill (1.9
// Plan B, Task 20, F5; layout/freshness-pill.js; rulings R93, R94).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const load = () => import(pathToFileURL(path.join(SOCIAL, 'layout', 'freshness-pill.js')).href);
const read = (rel) => fs.readFileSync(path.join(SOCIAL, rel), 'utf8');

const ITEM = (over = {}) => ({
  key: 'spotify:daily', tier: 'overdue', service: 'Spotify for Artists', reason: 'Last captured 9 days ago',
  step: { platform: 'spotify' }, artists: [{ name: 'Elias Thorne', accountId: 'acct-1', ageDays: 9 }], ...over,
});
const WRITER = { collectRole: 'writer', editionRole: 'off' };

// ── brief assertions ────────────────────────────────────────────────────────

test('the pill never says 0 days old when nothing was captured', async () => {
  const { renderFreshnessPill } = await load();
  assert.match(renderFreshnessPill({ dataThrough: null, ageDays: null, state: 'never', staleCount: 0 }), /Never captured/);
  assert.doesNotMatch(renderFreshnessPill({ dataThrough: null, ageDays: null, state: 'never', staleCount: 0 }), /0 days old/);
});

test('R125: with nothing captured the VISIBLE words are "Never captured" (not "No data yet")', async () => {
  const { renderFreshnessPill } = await load();
  const html = renderFreshnessPill({ dataThrough: null, ageDays: null, state: 'never', staleCount: 0 });
  assert.match(html, /<span class="kit-through__text">Never captured<\/span>/);
  assert.doesNotMatch(html, /No data yet/);
});

test('the pill names its basis in its popover', async () => {
  const { freshnessPillModel, renderFreshnessPanel } = await load();
  const m = freshnessPillModel({ datasetDate: '2026-11-09', today: '2026-11-12', staleItems: [], scopeName: 'Elias Thorne' });
  const html = renderFreshnessPanel(m, WRITER);
  assert.match(html, /newest day of data on this Mac for Elias Thorne/);
  assert.match(html, /counted in calendar days from that day to today/);
  const never = renderFreshnessPanel(freshnessPillModel({ datasetDate: null, today: '2026-11-12', scopeName: 'all artists' }), WRITER);
  assert.match(never, /Nothing has been captured for all artists yet/);
});

// ── the pill ────────────────────────────────────────────────────────────────

test('the pill is the kit chip as a press-only popover button: a lead, the date, a quiet age half; whole words in its name and tip', async () => {
  const { renderFreshnessPill, FRESHNESS_POP } = await load();
  const html = renderFreshnessPill({ dataThrough: '2026-11-09', ageDays: 3, state: 'current', staleCount: 2, today: '2026-11-12' });
  assert.match(html, /^<button id="freshpill" aria-label="Data through Nov 9, 3 days old, Current, 2 sources need a capture" data-tip="Data through Nov 9 · 3 days old" data-pop="fresh:pill" data-pop-press aria-haspopup="dialog" aria-expanded="false" aria-controls="pop" type="button" class="kit-through kit-through--current kit-through--btn" data-action="freshness-open">/);
  assert.equal(FRESHNESS_POP, 'fresh:pill');
  // The short form keeps the date: only the lead and the age can be hidden (R123).
  assert.match(html, /<span class="kit-through__text"><span class="kit-through__lead">Data through <\/span>Nov 9<span class="kit-through__age"> · 3 days old<\/span><\/span>/);
  assert.doesNotMatch(renderFreshnessPill({ dataThrough: '2026-11-09', ageDays: 3, state: 'current', staleCount: 0 }), /need a capture/);
  const never = renderFreshnessPill({ dataThrough: null, state: 'never' });
  assert.match(never, /aria-label="Never captured"/);
  assert.match(never, /data-tip="Never captured"/);
});

test('R123/R130: the top bar never ellipsises the pill and hides it only beside a running job; the short form keeps the date', () => {
  const css = fs.readFileSync(path.join(SOCIAL, 'styles', '13-shell-scope.css'), 'utf8');
  assert.doesNotMatch(css, /text-overflow/, 'no ellipsis');
  assert.doesNotMatch(css, /#searchcap/, 'the search box is not styled from the scope partial');
  assert.match(css, /#freshcap \{\s*flex-shrink: 0;\s*\}/);
  // The steps, in order: the age, then Compare's label, then the lead.
  const rung = (sel) => { const i = css.indexOf(sel); const m = css.slice(0, i).match(/max-width: (\d+)px\) \{\s*$/); return m ? Number(m[1]) : null; };
  const age = rung('#freshcap .kit-through__age { display: none; }');
  const label = rung('#scopecap .scope-bar__compare .kit-btn__label { display: none; }');
  const lead = rung('#freshcap :is(.kit-through__lead, .kit-through--never .kit-through__text) { display: none; }');
  assert.ok(age > label && label > lead, `age ${age} > label ${label} > lead ${lead}`);
  // R130: without a capsule the pill is never hidden; R129: beside a running
  // job's capsule it may step out below 1349.
  // Plan D fix wave S7-F: the second hide is the same rule's twin, 50 px
  // higher while a scope is set (the bar's Clear); it too is beside a job.
  const hides = [...css.matchAll(/@media \(([^)]*)\)[^{]*\{\s*([^{}]*#freshcap \{ display: none; \})/g)].map((m) => m[0]);
  assert.equal(hides.length, 2);
  assert.match(hides[0], /max-width: 1348px\) \{\s*#chrome:has\(#capslot \.kit-capsule\) #freshcap \{ display: none; \}/);
  assert.match(hides[1], /max-width: 1398px\) \{\s*#chrome:has\(#capslot \.kit-capsule\):has\(#scopecap \.scope-bar__clear\) #freshcap \{ display: none; \}/);
  for (const h of hides) assert.match(h, /#chrome:has\(#capslot \.kit-capsule\)/, 'only ever beside a running job');
});

// ── the model ───────────────────────────────────────────────────────────────

test('model, one artist: the date, whole days to today, the kit state, the queue as rows with the platform', async () => {
  const { freshnessPillModel } = await load();
  const m = freshnessPillModel({ datasetDate: '2026-11-03', today: '2026-11-12', staleItems: [ITEM()], scopeName: 'Elias Thorne' });
  assert.equal(m.dataThrough, '2026-11-03');
  assert.equal(m.ageDays, 9);
  assert.equal(m.state, 'due', 'the kit boundaries: 7 current, 14 due');
  assert.equal(m.staleCount, 1);
  assert.equal(m.mode, 'capture');
  assert.deepEqual(m.rows, [{ source: 'Spotify for Artists', age: '9 days old', platform: 'spotify', accountId: 'acct-1', capture: true, artists: 'Elias Thorne' }]);
});

test('model, writer rows: one artist keeps only that artist\'s items and its own age; the workspace names each row\'s artists', async () => {
  const { freshnessPillModel } = await load();
  const two = ITEM({ artists: [{ name: 'Elias Thorne', accountId: 'acct-1', ageDays: 9 }, { name: 'Delia Marsh', accountId: 'acct-2', ageDays: 20 }] });
  const other = ITEM({ key: 'ig:daily', service: 'Instagram', step: { platform: 'instagram' }, artists: [{ name: 'Delia Marsh', accountId: 'acct-2', ageDays: 4 }] });
  const one = freshnessPillModel({ datasetDate: '2026-11-03', today: '2026-11-12', staleItems: [two, other], artistId: 'acct-1' });
  assert.deepEqual(one.rows.map((r) => [r.source, r.age, r.accountId, r.artists]), [['Spotify for Artists', '9 days old', 'acct-1', undefined]]);
  assert.equal(one.staleCount, 1);
  const ws = freshnessPillModel({ datasetDate: '2026-11-03', today: '2026-11-12', staleItems: [two, other], artistId: null });
  assert.deepEqual(ws.rows.map((r) => [r.source, r.age, r.artists]), [['Spotify for Artists', '20 days old', 'Elias Thorne, Delia Marsh'], ['Instagram', '4 days old', 'Delia Marsh']]);
});

test('Task 21 round 2: a capture two artists owe, spelled once per artist in the queue, shows once for either selected artist', async () => {
  const { freshnessPillModel } = await load();
  const bell = await import(pathToFileURL(path.join(SOCIAL, 'layout', 'bell-model.js')).href);
  const queue = { items: [
    ITEM({ artists: [{ name: 'Elias Thorne', accountId: 'acct-1', ageDays: 9 }] }),
    ITEM({ artists: [{ name: 'Delia Marsh', accountId: 'acct-2', ageDays: 20 }] }),
  ] };
  const staleItems = bell.urgentCaptures(queue, { artistId: null }); // what app.js hands the pill
  assert.equal(staleItems.length, 1, 'one merged item naming both artists');
  for (const [artistId, age] of [['acct-1', '9 days old'], ['acct-2', '20 days old']]) {
    const m = freshnessPillModel({ datasetDate: '2026-11-03', today: '2026-11-12', staleItems, artistId });
    assert.deepEqual(m.rows.map((r) => [r.source, r.age, r.accountId]), [['Spotify for Artists', age, artistId]], artistId);
    assert.equal(m.staleCount, 1, artistId);
  }
  const ws = freshnessPillModel({ datasetDate: '2026-11-03', today: '2026-11-12', staleItems, artistId: null });
  assert.deepEqual(ws.rows.map((r) => r.artists), ['Elias Thorne, Delia Marsh'], 'the workspace: once, naming both');
});

test('model, the workspace: the same rules, its own name in the basis; fresh is current', async () => {
  const { freshnessPillModel } = await load();
  const m = freshnessPillModel({ datasetDate: '2026-11-12', today: '2026-11-12', staleItems: [], scopeName: 'all artists' });
  assert.equal(m.ageDays, 0);
  assert.equal(m.state, 'current');
  assert.equal(m.staleCount, 0);
  assert.deepEqual(m.rows, []);
  assert.match(m.basis, /for all artists/);
  assert.equal(freshnessPillModel({ datasetDate: '2026-10-01', today: '2026-11-12' }).state, 'late');
});

test('model, no data: never, no age, no list when the queue is unreadable', async () => {
  const { freshnessPillModel } = await load();
  const m = freshnessPillModel({ datasetDate: null, today: '2026-11-12', staleItems: null });
  assert.equal(m.dataThrough, null);
  assert.equal(m.ageDays, null);
  assert.equal(m.state, 'never');
  assert.equal(m.rows, null);
  assert.equal(m.mode, null);
  assert.equal(m.staleCount, 0);
  const junk = freshnessPillModel({ datasetDate: 'soon', today: '2026-11-12' });
  assert.equal(junk.state, 'never');
});

test('model, reader Mac: each source\'s age in the writer rows\' words, the exact time quietly after; no capture', async () => {
  const { freshnessPillModel } = await load();
  const reader = { show: true, state: 'lagging', laggingSources: ['Instagram'], sources: [{ label: 'Spotify', when: 'Nov 11, 9:02 AM', at: '2026-11-11T15:02:00Z' }, { label: 'Instagram', when: 'Nov 2, 8:00 AM', at: '2026-11-02T14:00:00Z' }, { label: 'TikTok', when: 'today', at: '2026-11-12T15:00:00Z' }] };
  // SHARED-F: a time is placed on the Central calendar. TikTok's time used to
  // be 01:00Z on Nov 12, which is 19:00 Central on Nov 11 (now "1 day old",
  // below); 15:00Z is 09:00 Central on Nov 12, so the row still pins "a
  // source read today says Today".
  const m = freshnessPillModel({ datasetDate: '2026-11-11', today: '2026-11-12', staleItems: [ITEM()], reader });
  assert.equal(m.mode, 'reader', 'the reader list wins over any queue');
  assert.equal(m.staleCount, 1);
  assert.deepEqual(m.rows.map((r) => [r.source, r.age, r.when, r.capture]), [['Spotify', '1 day old', 'Nov 11, 9:02 AM', false], ['Instagram', '10 days old', 'Nov 2, 8:00 AM', false], ['TikTok', 'Today', 'today', false]]);
  assert.equal(freshnessPillModel({ today: '2026-11-12', reader: { sources: [{ label: 'T', when: 'x', at: '2026-11-12T01:00:00Z' }] } }).rows[0].age, '1 day old', '19:00 Central on Nov 11');
  // No time on record: the words deriveFreshness gave stand alone.
  assert.equal(freshnessPillModel({ today: '2026-11-12', reader: { sources: [{ label: 'A', when: 'x' }] } }).rows[0].age, 'x');
  assert.equal(freshnessPillModel({ datasetDate: '2026-11-01', today: '2026-11-12', reader: { state: 'stale', sources: [{ label: 'A', when: 'x' }] } }).staleCount, 1);
});

test('model, reader Mac: a time it cannot read draws the row without a time (no RangeError)', async () => {
  const { freshnessPillModel } = await load();
  for (const at of [8.64e15 + 1, -8.64e15 - 1, Number.MAX_VALUE, 'not a time', null]) {
    let rows;
    assert.doesNotThrow(() => { rows = freshnessPillModel({ today: '2026-11-12', reader: { sources: [{ label: 'A', when: 'Nov 2', at }] } }).rows; }, String(at));
    assert.equal(rows[0].source, 'A');
    assert.equal(rows[0].age, 'Nov 2', 'the words deriveFreshness gave stand alone');
    assert.equal(rows[0].when, '');
  }
  // A good number still reads.
  const ok = freshnessPillModel({ today: '2026-11-12', reader: { sources: [{ label: 'A', when: 'Nov 11', at: Date.UTC(2026, 10, 11, 12) }] } }).rows[0];
  assert.deepEqual([ok.age, ok.when], ['1 day old', 'Nov 11']);
});

// ── the popover ─────────────────────────────────────────────────────────────

test('the popover lists what is stale, each with a Capture button carrying a platform (to Connections, ruling R94)', async () => {
  const { freshnessPillModel, renderFreshnessPanel } = await load();
  const m = freshnessPillModel({ datasetDate: '2026-11-03', today: '2026-11-12', staleItems: [ITEM(), ITEM({ service: 'Instagram', step: { platform: 'instagram' }, artists: [{ name: 'Elias Thorne', accountId: 'acct-1', ageDays: 12 }] })] });
  const html = renderFreshnessPanel(m, WRITER);
  assert.match(html, /^<div class="kit-source-card fresh-pop" data-pop-panel/);
  const rows = html.match(/<li class="fresh-pop__row">.*?<\/li>/g);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /<span class="fresh-pop__src">Spotify for Artists<span class="fresh-pop__who">Elias Thorne<\/span><\/span><span class="fresh-pop__age">9 days old<\/span>/);
  assert.match(rows[0], /<span class="kit-btn__label">Open Connections<\/span>/, 'its words say what it does');
  const btn = rows[0].match(/<button[^>]*>/)[0];
  assert.match(btn, /data-action="open-artist-at"/);
  assert.match(btn, /data-route="connections"/);
  assert.match(btn, /data-platform="spotify"/);
  assert.match(btn, /data-artist-id="acct-1"/);
  assert.match(btn, /data-pop-close=""/);
  assert.match(btn, /aria-label="Open Connections to capture Spotify for Artists"/);
  assert.match(rows[1], /data-platform="instagram"/);
  // R94: the capture action is Connections-only (route-scoped), so the pill does not emit it.
  assert.match(read('screens/connections/index.js'), /registerRouteActions\('connections', cxActions\)/);
  assert.doesNotMatch(html, /data-action="capture"/);
});

test('no Capture button on a reader Mac, where owner data is read-only, or without the manual window', async () => {
  const { freshnessPillModel, renderFreshnessPanel } = await load();
  const reader = { state: 'ok', sources: [{ label: 'Spotify', when: 'Nov 11' }] };
  const asReader = renderFreshnessPanel(freshnessPillModel({ datasetDate: '2026-11-11', today: '2026-11-12', reader }), { collectRole: 'reader' });
  assert.match(asReader, /Spotify/);
  assert.doesNotMatch(asReader, /<button/);
  const m = freshnessPillModel({ datasetDate: '2026-11-03', today: '2026-11-12', staleItems: [ITEM()] });
  assert.match(renderFreshnessPanel(m, WRITER), /<button/);
  assert.doesNotMatch(renderFreshnessPanel(m, { collectRole: 'reader' }), /<button/);
  assert.doesNotMatch(renderFreshnessPanel(m, { collectRole: 'writer', editionRole: 'reader' }), /<button/);
  assert.doesNotMatch(renderFreshnessPanel(m, { ...WRITER, manualCaptureWindowAvailable: false }), /<button/);
});

test('an empty queue says so; no list says nothing about captures', async () => {
  const { freshnessPillModel, renderFreshnessPanel } = await load();
  assert.match(renderFreshnessPanel(freshnessPillModel({ datasetDate: '2026-11-12', today: '2026-11-12', staleItems: [] }), WRITER), /Nothing is waiting for a capture\./);
  const none = renderFreshnessPanel(freshnessPillModel({ datasetDate: '2026-11-12', today: '2026-11-12' }), WRITER);
  assert.doesNotMatch(none, /fresh-pop__rows|fresh-pop__none/);
});

test('every value is escaped: the pill, both row kinds, the basis and the reason', async () => {
  const { freshnessPillModel, renderFreshnessPanel, renderFreshnessPill } = await load();
  const evil = '"><img src=x onerror=1><script>x</script>';
  const m = freshnessPillModel({
    datasetDate: '2026-11-03', today: '2026-11-12', scopeName: evil,
    staleItems: [ITEM({ service: evil, reason: evil, step: { platform: evil }, artists: [{ name: evil, accountId: evil }] })],
  });
  const r = freshnessPillModel({ datasetDate: '2026-11-03', today: '2026-11-12', scopeName: evil, reader: { sources: [{ label: evil, when: evil, at: evil }] } });
  const html = renderFreshnessPanel(m, WRITER) + renderFreshnessPill(m) + renderFreshnessPanel(r, { collectRole: 'reader' }) + renderFreshnessPill({ ...m, staleCount: 3 });
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;img/);
});

test('app.js feeds the pill from the dataset clock and the urgent queue, and registers both popover keys', () => {
  const APP = read('app.js');
  const fn = APP.slice(APP.indexOf('function _freshnessPillNow()'), APP.indexOf('function _scopeCustomTab()'));
  assert.match(fn, /id \? datasetDateForArtist\(id\) : workspaceDatasetDate\(\)/);
  // 1.9 Task 21: the urgent captures left, the one source the sidebar's count
  // reads too; Plan D Task 8a: for the chosen artist (workArtistId), as the
  // sidebar counts.
  assert.match(fn, /state\.captureScope === 'full' \? urgentCaptures\(_bellQueue, \{ artistId: workArtistId\(state\) \}\) : null/);
  assert.match(fn, /deriveFreshness\(/);
  assert.match(APP, /freshnessPill: _freshnessPillNow\(\)/);
  assert.match(APP, /\[FRESHNESS_POP\]: \(\) => renderFreshnessPanel\(_freshnessPillNow\(\), state\)/);
  assert.match(APP, /\[SCOPE_CUSTOM_POP\]: \(\) => renderScopeCustomPanel\(/);
});
