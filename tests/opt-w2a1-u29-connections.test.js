'use strict';

// tests/opt-w2a1-u29-connections.test.js — optimize-16 w2a1, unit 2.9
// (Connections 1.6), 2026-09-25. DESIGN-1.6 §5.8, §1.7, §6, §7.
//
// Hermetic: the five read models' real outputs on the owner clone (trimmed,
// tests/fixtures/opt-w2a1-u29-collection.json) fed through the real adapter
// (adapters/collection-adapter.js) and the real view (screens/connections/
// cx-view.js). Pinned:
//   · the typed plate states (unavailable / error with Retry) and their
//     independence;
//   · the queue: an <ol>, gesture first, "Unlocks Screen › Section", ONE
//     tinted Capture (item 1, first artist), no never-captured chores, the
//     Groover flag said once, the fold's names matching its glyphs, the
//     artist segment;
//   · the map: role=grid with row/column headers, one gridcell per row×week,
//     every square's words in its accessible name, week hiding by
//     container query per the §5.8 formula, the popover and its fix door;
//   · When collection runs: the outcome lines and the setting-vs-behaviour
//     warning, straight from the model;
//   · Sources: exceptions only, "Show all N", no display name as a handle;
//   · Run history on the map's weeks;
//   · writer-only controls absent for a reader; no Run-all; escaping; no ISO
//     dates in copy; no glass on content; the artist switch clears state;
//   · capture completion re-reads and names the next capture.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'opt-w2a1-u29-collection.json'), 'utf8'));
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const CHANNELS = ['status', 'queue', 'coverage', 'ledger', 'schedule'];

// walkthrough.js publishes onto window; give it one before the view loads.
globalThis.window = globalThis.window || {};

let A; let V; let H; let W;
test.before(async () => {
  A = await import(url('adapters/collection-adapter.js'));
  V = await import(url('screens/connections/cx-view.js'));
  H = await import(url('screens/connections/cx-handlers.js'));
  W = await import(url('screens/connections/cx-walkthrough.js'));
});

function api({ missing = [], failing = [], throwing = [], data = FX } = {}) {
  const collection = {};
  for (const n of CHANNELS) {
    if (missing.includes(n)) continue;
    collection[n] = async () => {
      if (throwing.includes(n)) throw new Error('bridge down');
      if (failing.includes(n)) return { error: 'boom', code: 'E_READ' };
      return JSON.parse(JSON.stringify(data[n]));
    };
  }
  return { api: { collection } };
}
const load = (o) => A.loadCollectionVM({ win: api(o) });
const ctxFor = (extra = {}) => ({ activeArtistId: MAX, collectRole: 'writer', connSeg: 'all', connHistSeg: 'all', ...extra });
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

// ── the adapter ─────────────────────────────────────────────────────────────

test('weeks = floor((w − 250 − 130) / 44), at least 4, capped at 26', () => {
  assert.equal(A.weeksForWidth(1347), 21);
  assert.equal(A.weeksForWidth(1250), 19);
  assert.equal(A.weeksForWidth(424 + 44 * 25), 26);
  assert.equal(A.weeksForWidth(5000), 26);
  assert.equal(A.weeksForWidth(300), 4);
});

test('the CSS hides the oldest week first by the same formula (container query on the map)', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-connections.css'), 'utf8');
  for (let k = 4; k < 26; k += 1) {
    const w = 424 + 44 * k;
    assert.ok(css.includes(`@container cxmap (width < ${w}px) { .cx-mapbox [data-back="${k}"] { display: none; } }`), `week ${k} back hides below ${w}px`);
    // the formula: at width w exactly, k+1 weeks fit (0..k), so week k shows
    assert.equal(A.weeksForWidth(w), Math.min(26, k + 1));
  }
});

test('a missing channel is a typed unavailable plate; an error answer or a throw is an error plate; the rest still load', async () => {
  const vm = await load({ missing: ['coverage'], failing: ['schedule'], throwing: ['status'] });
  assert.equal(vm.plates.coverage.kind, 'unavailable');
  assert.equal(vm.plates.schedule.kind, 'error');
  assert.equal(vm.plates.status.kind, 'error');
  assert.equal(vm.plates.queue.ok, true);
  assert.equal(vm.plates.ledger.ok, true);
  // 2026-09-27 owner-approved redesign: the map sits behind Coverage by week.
  const html = V.renderConnections16(vm, ctxFor()) + V.renderConnections16(vm, ctxFor({ connPane: 'history' })) + V.renderConnections16(vm, ctxFor({ connPane: 'coverage' }));
  assert.match(html, /The coverage map is not available in this build\./);
  assert.doesNotMatch(html, /data-action="cx:retry" data-plate="coverage"/, 'unavailable offers no Retry');
  assert.match(html, /Couldn’t read when collection runs\. <button type="button" class="cx-link" data-action="cx:retry" data-plate="schedule">Retry<\/button>/);
  assert.match(html, /Couldn’t read the sources\./);
  assert.match(html, /<ol class="cx-items">/, 'the queue still draws');
});

test('no bridge at all: every plate says unavailable, nothing throws', async () => {
  const vm = await A.loadCollectionVM({ win: {} });
  for (const n of CHANNELS) assert.equal(vm.plates[n].kind, 'unavailable', n);
  assert.doesNotThrow(() => V.renderConnections16(vm, ctxFor()));
});

// ── the queue ───────────────────────────────────────────────────────────────

test('the queue: an <ol>, gesture first, Unlocks, and ONE tinted Capture on item 1, first artist', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor());
  const q = html.slice(html.indexOf('cx-card cx-q"'), html.indexOf('cx-fold'));
  assert.match(q, /<ol class="cx-items">/);
  const items = q.split('<li class="cx-item').slice(1);
  assert.equal(items.length, FX.queue.items.length, 'one item per gesture, in the model\'s rank');
  // 2026-09-27 owner-approved redesign: the gesture and "Unlocks" are behind the row's ⓘ.
  const pop = (h) => ((h.match(/class="fk-tip" data-pop="fk:([^"]*)"/) || [])[1] || '').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  FX.queue.items.forEach((it, i) => {
    assert.ok(items[i].includes(`data-key="${it.key}"`), `rank ${i + 1} is ${it.key}`);
    assert.ok(pop(items[i]).includes(it.gesture), 'the gesture is in the ⓘ');
    for (const u of it.unlocks) assert.ok(pop(items[i]).includes(`Unlocks ${u.screen} › ${u.section}`), `${it.key} unlocks ${u.screen} › ${u.section}`);
  });
  const tinted = q.match(/class="cx-cap cx-cap--tint"[^>]*>/g) || [];
  assert.equal(tinted.length, 1, 'exactly one tinted Capture');
  assert.ok(tinted[0].includes(`data-account-id="${FX.queue.items[0].artists[0].accountId}"`), 'item 1, first artist');
  assert.ok(tinted[0].includes(`data-platform="${FX.queue.items[0].step.platform}"`));
  // every capture control uses the existing handler's dataset contract
  const caps = q.match(/data-action="capture"[^>]*>/g) || [];
  assert.ok(caps.length >= FX.queue.items.reduce((n, it) => n + it.artists.length, 0));
  for (const c of caps) assert.match(c, /data-platform="(spotify|apple|amazon|pandora|groover|submithub|dailyplaylists)" data-account-id="[0-9a-f-]{36}"/);
});

test('no "never captured" chores: every queued artist row has history', async () => {
  const vm = await load();
  for (const seg of ['all', MAX, DELIA]) {
    const q = A.queueView(vm.plates.queue.data, seg);
    for (const it of q.items) for (const a of it.artists) {
      assert.ok(a.lastSaved, `${it.key} × ${a.name} has a saved day`);
      assert.doesNotMatch(String(a.status), /never/i);
    }
  }
  assert.doesNotMatch(V.renderConnections16(vm, ctxFor()), /[Nn]ever captured|[Nn]ever saved/);
});

test('the artist segment narrows sub-rows; a single artist folds into the item', async () => {
  const vm = await load();
  const k = A.queueView(vm.plates.queue.data, DELIA);
  assert.ok(k.items.every((it) => it.artists.every((a) => a.accountId === DELIA) && it.single));
  assert.ok(k.items.length < FX.queue.items.length, 'Elias-only items drop out');
  const html = V.renderConnections16(vm, ctxFor({ connSeg: DELIA }));
  assert.match(html, /class="cx-sub cx-sub--one"/);
  assert.doesNotMatch(html.slice(html.indexOf('cx-items'), html.indexOf('cx-fold')), /Elias Thorne<\/span><span class="cx-sub__s">/);
  assert.match(html, /data-action="cx:seg" data-plate="q" data-id="5e92973e-6893-41d2-92bf-581659f7343e" aria-pressed="true">Delia</);
});

test('Delia’s Groover: an info flag, said once (queue only), with a writer-only Reassign door', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor({ activeArtistId: DELIA }));
  assert.equal((html.match(/The Jul 13 Groover capture was of Elias Thorne/g) || []).length, 1);
  assert.match(html, /Reassign in Pitching…/);
  assert.doesNotMatch(html, /filed under Delia Marsh · Reassign…/, 'the model\'s trailing verb becomes the door, not text');
});

test('the fold names the services its glyphs show, with the next due day', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor());
  assert.match(text(html), /Account figures up to date for Spotify, Apple Music, Amazon Music and Pandora · next due Mon Sep 28/);
  const fold = html.slice(html.indexOf('class="cx-fold"'));
  assert.equal((fold.slice(0, fold.indexOf('</span><span>')).match(/<svg class="pp-src/g) || []).length, 4, 'four glyphs for four names');
});

test('the walkthrough preview: Step N of M, Unlocks, skip steps, Last time you skipped, G-APPLE', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor({ connWalk: 'apple:demographics' }));
  const walk = text(html.slice(html.indexOf('class="cx-walk"'), html.indexOf('cx-walk__foot')));
  assert.match(walk, /Last time you skipped \(Delia Marsh\): .*Gender, Age \(Sep 21\)/);
  assert.match(walk, /Last time you skipped \(Elias Thorne\): .*Gender, Age \(Sep 21\)/);
  // 2026-09-25 optimize-16 w2a1i: ONE progress model with the capture window
  // (walkthrough.js CAPTURE_NUMBER_STEPS): Apple's main sequence is the three
  // required steps plus Demographics; the rest are unnumbered extras.
  assert.match(walk, /Step 4 of 4 · needed, older than 14 days On Trends, pick every value in Gender/);
  assert.match(walk, /Unlocks: Audience › Who/);
  assert.match(walk, /Extra Open an album in Your Music.* Not shown in this version, skip/);
  assert.match(walk, /never stops Finish & import/, 'G-APPLE never blocks');
  assert.doesNotMatch(walk, /Not saved by this version/);
});

// ── When collection runs / Windows ──────────────────────────────────────────

test('When collection runs: each artist leads with the outcome; the switch-vs-behaviour warning; a writer-only Change…', async () => {
  const vm = await load();
  // 2026-09-27 owner-approved redesign: the per-artist outcome lines sit in the Run history pane; the main
  // page's run strip carries the warning as a chip with the model's line behind ⓘ.
  const main = V.renderConnections16(vm, ctxFor());
  assert.match(main, /Main switch is off, runs still ran/);
  assert.ok(main.includes('data-pop="fk:The main switch reads off, but scheduled runs happened on Sep 21, 22, 23 and 24. Check Settings › Schedule."'));
  assert.match(main, /data-route="settings" data-section="connections-keys">Change…</);
  const html = V.renderConnections16(vm, ctxFor({ connPane: 'history' }));
  const t = text(html);
  assert.match(t, /Delia Marsh : collected automatically starting between 11:00 AM and 1:03 PM CT \(Sep 21, 22, 23, 24\)\./);
  assert.match(t, /Elias Thorne : not in scheduled collection; collected when the team runs it, about weekly/);
  assert.match(t, /The main switch reads off, but scheduled runs happened on Sep 21, 22, 23 and 24\. Check Settings › Schedule\./);
  assert.match(html, /data-route="settings" data-section="connections-keys">Change…</);
  assert.doesNotMatch(t, /catch-up/i, 'no catch-up label without run metadata');
});

test('Windows & sign-ins: the Spotify 28-day window with its deadline, the sign-in state, the last session', async () => {
  const vm = await load();
  // 2026-09-27 owner-approved redesign: the window is a countdown card; sign-ins a one-line card.
  const html = V.renderConnections16(vm, ctxFor());
  const t = text(html);
  assert.match(t, /Spotify 28-day window Delia Marsh and Elias Thorne 24 of 28 days left capture by Mon Oct 19/);
  assert.ok(html.includes('data-pop="fk:Capture by Mon Oct 19 to keep daily figures continuous (data through Sep 20)"'));
  assert.equal((html.match(/<div class="cx-cd"[^>]*>/g) || []).length, 1);
  assert.equal(((html.split('<div class="cx-cd"')[1] || '').split('</div>')[0].match(/<i class="is-used/g) || []).length, 4, '4 of 28 cells used');
  assert.match(t, /No sign-in problems/);
  assert.match(t, /Last capture session · Mon Sep 21/);
});

// ── the coverage map ────────────────────────────────────────────────────────

test('the map is a role=grid with row and column headers and one gridcell per row × week', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor({ connPane: 'coverage' })); // 2026-09-27: behind Coverage by week;
  const view = A.coverageView(vm.plates.coverage.data, MAX);
  const rows = view.lanes.reduce((n, l) => n + l.rows.length, 0);
  assert.match(html, /<div class="cx-map" role="grid"/);
  const map = html.slice(html.indexOf('class="cx-map"'), html.indexOf('class="cx-mapcap"'));
  assert.equal((map.match(/role="rowheader"/g) || []).length, rows + view.lanes.length, 'a header per row (and per lane)');
  assert.equal((map.match(/class="cx-gc" role="gridcell"/g) || []).length, rows * view.weeks.length);
  assert.equal((map.match(/role="columnheader"/g) || []).length, view.weeks.length + 2);
  // roving tabindex: exactly one square is in the tab order
  assert.equal((map.match(/class="cx-c [^"]*" tabindex="0"/g) || []).length, 1);
  // every square names its row, its week and its state in words
  for (const m of map.matchAll(/<button type="button" class="cx-c [^"]*"[^>]*aria-label="([^"]+)"/g)) {
    assert.match(m[1], /, week of [A-Z][a-z]{2} \d{1,2}(, \d{4})?: [A-Z]/);
  }
});

test('every state has a fill family and a glyph or pattern (colour is never the only signal)', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-connections.css'), 'utf8');
  for (const s of ['measured', 'no_new_posts', 'imported', 'partial', 'zero_read', 'skipped', 'carried', 'failed', 'gap', 'cancelled', 'never']) {
    assert.match(css, new RegExp(`\\.cx-s--${s}\\b`), `${s} is styled`);
  }
  assert.match(css, /\.cx-s--failed \{\s*background: repeating-linear-gradient\(45deg/, 'failed is a cross-hatch');
  assert.match(css, /\.cx-s--gap \{\s*background: repeating-linear-gradient\(135deg/, 'gap is a different hatch');
  assert.match(css, /\.cx-s--carried \{[^}]*dotted/, 'carried is dotted');
});

test('the cell popover: the week\'s days, and "Open the step that fixes this" pointing at the queue item', async () => {
  const vm = await load();
  const view = A.coverageView(vm.plates.coverage.data, MAX);
  const row = view.lanes[0].rows.find((r) => r.key === 'team:apple:who');
  const cell = row.cells.find((c) => c.state === 'skipped');
  const html = V.renderConnections16(vm, ctxFor({ connCell: { row: row.key, week: cell.week }, connPane: 'coverage' })); // 2026-09-27: behind Coverage by week
  const pop = html.slice(html.indexOf('class="cx-pop'), html.indexOf('</div></div>', html.indexOf('class="cx-pop')));
  assert.match(pop, /role="dialog"/);
  assert.match(text(pop), /Step skipped/);
  // 2026-09-25 optimize-16 w2a1i: the count is of data kinds (roles), so the
  // noun says so (it said "steps" while counting kinds).
  assert.match(text(pop), /Capture · \d+ data kinds? skipped/);
  assert.doesNotMatch(text(pop), /skipped \d+ steps?/);
  assert.match(pop, /data-action="cx:fix" data-key="apple:demographics"/);
  assert.match(html, new RegExp(`data-row="team:apple:who" data-week="${cell.week}"[^>]*aria-expanded="true"`));
});

test('↻ and ⇄ marks and the canary dot come from the model; the legend lists only in-view states', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor({ connPane: 'coverage' })); // 2026-09-27: behind Coverage by week;
  const view = A.coverageView(vm.plates.coverage.data, MAX);
  const marks = view.lanes.flatMap((l) => l.rows.flatMap((r) => r.cells.flatMap((c) => c.marks.map((m) => m.type))));
  assert.equal((html.match(/<span class="cx-mk" aria-hidden="true">↻<\/span>/g) || []).length, marks.filter((t) => t === 'switch').length);
  assert.equal((html.match(/<span class="cx-mk" aria-hidden="true">⇄<\/span>/g) || []).length, marks.filter((t) => t === 'seam').length);
  // 2026-09-25 optimize-16 w2a1 (fix round): Run history left the map plate,
  // and the legend is legendView()'s (the family prints once, so the plain
  // collected state reads "Measured", not "Collected: Collected").
  const legend = html.slice(html.indexOf('class="cx-lg"'), html.indexOf('class="cx-mapbox cx-histbox"'));
  for (const f of A.legendView(view).families) for (const s of f.states) assert.ok(legend.includes(s.words), `legend shows ${s.words}`);
  assert.match(legend, /data-action="cx:more"/, 'the rest behind More states');
});

test('a map for an artist the model does not carry is "no coverage yet", never another artist\'s rows', async () => {
  const vm = await load();
  assert.equal(A.coverageView(vm.plates.coverage.data, 'not-a-live-artist'), null);
});

// ── run history ─────────────────────────────────────────────────────────────

test('run history sits on the map\'s week columns, outcome-first titles from the ledger', async () => {
  const vm = await load();
  const weeks = vm.plates.coverage.data.weeks;
  const h = A.historyView(vm.plates.ledger.data, 'all', weeks);
  const quiet = h.rows.find((r) => r.kind === 'quiet' && r.title === 'No runs recorded Sep 15–20');
  assert.ok(quiet, 'the Sep 15–20 quiet span');
  const i = weeks.indexOf('2026-09-14');
  assert.ok(quiet.span[i] && quiet.span[i].from > 0, 'drawn inside the week of Sep 14');
  assert.equal(quiet.dates, 'Sep 15–20');
  const out = h.rows.find((r) => /Facebook and Instagram down 4 days \(Sep 10–14\)/.test(r.title));
  assert.ok(out && out.daysWords === '4 days');
  assert.deepEqual(A.spanOnWeeks('2026-09-10', '2026-09-14', ['2026-09-07', '2026-09-14']), [{ from: 3 / 7, to: 1 }, null]);
});

// ── sources ─────────────────────────────────────────────────────────────────

test('Sources: exceptions only, grouped by how each is read; "Show all N"; a display name is never a handle', async () => {
  const vm = await load();
  const s = A.sourcesView(vm.plates.status.data, 'all');
  assert.deepEqual(s.groups.map((g) => g.id), ['browser', 'api', 'public', 'import', 'stopped']);
  const fb = s.groups[0].rows.find((r) => r.base === 'facebook');
  assert.ok(fb.exception);
  assert.ok(fb.exceptions.some((x) => /18 of the 20 newest posts read \(Sep 24\); 3 of 20 on Sep 21/.test(x)));
  const ig = s.groups[0].rows.find((r) => r.base === 'instagram');
  assert.equal(ig.exception, false, 'a current source with nothing to say is not an exception');
  // 2026-09-27 owner-approved redesign: the Sources plate became the tile map: every source is a
  // tile (named by @handle, never a display name), and a source's exception
  // lines are in its detail sheet.
  const html = V.renderConnections16(vm, ctxFor());
  const tv = A.tilesView(vm.plates.status.data, { ledger: vm.plates.ledger.data });
  assert.equal((html.match(/<li class="cx-tile /g) || []).length, tv.total);
  assert.doesNotMatch(html, /@Delia Marsh|@Elias Thorne III/);
  const sheet = V.renderConnections16(vm, ctxFor({ connTile: { accountId: DELIA, key: 'auto:facebook' } }));
  assert.match(text(sheet.slice(sheet.indexOf('cx-sheet'))), /18 of the 20 newest posts read \(Sep 24\); 3 of 20 on Sep 21/);
  assert.doesNotMatch(sheet, /YouTube Music[^<]*posts/, 'track counts are never called posts');
});

// ── laws ────────────────────────────────────────────────────────────────────

test('a reader gets the one line and no controls', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor({ collectRole: 'reader' }));
  assert.match(html, /Connections lives on the Mac that captures\./);
  assert.doesNotMatch(html, /data-action="capture"|cx:fix|cx:scope|Reassign|Change…|Sign in/);
});

test('no Run-all, no glass, no uppercase, no ISO dates in the copy', async () => {
  const vm = await load();
  const opts = { connWalk: 'apple:demographics', connRunsAll: true, connSrcAll: true, connFoldOpen: true, connMoreStates: true, connSignHist: true };
  // 2026-09-27: the main page, the detail sheet and both panes.
  const html = V.renderConnections16(vm, ctxFor({ ...opts, connTile: { accountId: MAX, key: 'team:apple' } }))
    + V.renderConnections16(vm, ctxFor({ ...opts, connPane: 'coverage' })) + V.renderConnections16(vm, ctxFor({ ...opts, connPane: 'history' }));
  assert.doesNotMatch(text(html), /run all|run everything|refresh all/i);
  assert.doesNotMatch(text(html), /\b\d{4}-\d{2}-\d{2}\b/, 'no ISO date in visible text');
  assert.doesNotMatch(html, /backdrop-filter|class="lg\b|lg--/);
  assert.match(html, /data-scroll-edge="hard"/);
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/connections/cx-view.js'), 'utf8');
  assert.doesNotMatch(src, /toUpperCase\(\)/);
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-connections.css'), 'utf8');
  const block = css.slice(css.lastIndexOf('/*', css.indexOf('CONNECTIONS 1.6'))).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(block, /backdrop-filter|text-transform:\s*uppercase/);
});

test('every interpolated string is escaped', async () => {
  const evil = JSON.parse(JSON.stringify(FX));
  evil.queue.items[0].gesture = '<img src=x onerror=alert(1)>';
  evil.queue.items[0].artists[0].name = '<b>x</b>';
  evil.schedule.artists[0].line = '<script>alert(1)</script>';
  const vm = await A.loadCollectionVM({ win: api({ data: evil }) });
  const html = V.renderConnections16(vm, ctxFor({ connWalk: evil.queue.items[0].key }));
  assert.doesNotMatch(html, /<img src=x|<script>|<b>x<\/b>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('the loading state is a skeleton at the final geometry', () => {
  const html = V.renderConnections16(null, ctxFor());
  assert.match(html, /data-cx-state="loading"/);
  // 2026-09-27 redesign: Platforms, then This week, runs and sign-ins.
  for (const t of ['Platforms', 'This week', 'When collection runs', 'Sign-ins']) assert.ok(html.includes(t), t);
  assert.match(html, /class="cx-grid2"/);
});

test('the empty queue says so with the next due day', async () => {
  const data = JSON.parse(JSON.stringify(FX));
  data.queue.items = [];
  data.queue.emptyLine = null;
  const vm = await A.loadCollectionVM({ win: api({ data }) });
  assert.match(V.renderConnections16(vm, ctxFor()), /Nothing to capture this week\. Next due Mon Sep 28\./);
});

// ── the route and its handlers ──────────────────────────────────────────────

test('the artist switch clears the open popover and steps at once (index.js render)', async () => {
  const { getScreen } = await import(url('core/screens.js'));
  await import(url('screens/connections/index.js'));
  const screen = getScreen('connections');
  const vm = await load();
  const state = { ...screen.stateInit, route: 'connections', activeArtistId: MAX, collectRole: 'writer', connVM: vm };
  screen.render(state, { activeArtistId: MAX, collectRole: 'writer' });
  state.connCell = { row: 'team:apple:who', week: '2026-09-14' };
  state.connWalk = 'apple:demographics';
  state.connMapArtist = MAX;
  state.connTile = { accountId: MAX, key: 'team:apple' };
  state.connPane = 'coverage'; // 2026-09-27: the map sits behind Coverage by week
  screen.render(state, { activeArtistId: MAX, collectRole: 'writer' });
  assert.ok(state.connCell && state.connWalk, 'no switch, nothing cleared');
  state.activeArtistId = DELIA;
  const html = screen.render(state, { activeArtistId: DELIA, collectRole: 'writer' });
  assert.equal(state.connCell, null);
  assert.equal(state.connWalk, null);
  assert.equal(state.connMapArtist, null);
  assert.equal(state.connTile, null, 'the open detail sheet closes');
  assert.match(html, /data-map-artist="5e92973e-6893-41d2-92bf-581659f7343e"/, 'the map follows the new artist');
});

test('handlers: segments, cells, the fix door and the folds only change view state', async () => {
  let renders = 0;
  const st = { route: 'connections', connSeg: 'all', _render: () => { renders += 1; } };
  const t = (ds) => ({ dataset: ds });
  H.cxActions['cx:seg'](t({ plate: 'q', id: DELIA }), st);
  assert.equal(st.connSeg, DELIA);
  H.cxActions['cx:seg'](t({ plate: 'map', id: MAX }), st);
  assert.equal(st.connMapArtist, MAX);
  H.cxActions['cx:cell'](t({ row: 'r', week: 'w' }), st);
  assert.deepEqual(st.connCell, { row: 'r', week: 'w' });
  H.cxActions['cx:cell'](t({ row: 'r', week: 'w' }), st);
  assert.equal(st.connCell, null, 'a second click closes it');
  st.connCell = { row: 'r', week: 'w' };
  H.cxActions['cx:fix'](t({ key: 'apple:demographics' }), st);
  assert.equal(st.connCell, null);
  assert.equal(st.connWalk, 'apple:demographics');
  assert.equal(st.connSeg, 'all', 'the fixed item is in view');
  H.cxActions['cx:fold'](t({}), st); H.cxActions['cx:runs'](t({}), st); H.cxActions['cx:more'](t({}), st);
  assert.ok(st.connFoldOpen && st.connRunsAll && st.connMoreStates);
  assert.ok(renders >= 8);
  const hsrc = await import(url('screens/connections/handlers.js'));
  assert.equal(H.cxActions.capture, hsrc.boardActions.capture, 'the capture handler is the existing one, unchanged');
});

test('Retry re-reads only its plate and keeps the others', async () => {
  const good = await load({ failing: ['schedule'] });
  const st = { route: 'connections', connVM: good, _render() {} };
  globalThis.window.api = api().api;
  await H.cxActions['cx:retry']({ dataset: { plate: 'schedule' } }, st);
  assert.equal(st.connVM.plates.schedule.ok, true);
  assert.equal(st.connVM.plates.queue, good.plates.queue, 'the queue plate is carried, not re-read');
  delete globalThis.window.api;
});

test('capture completed: the row leaves, the queue is re-read, the Next capture card names what is next', async () => {
  H._resetConnections16();
  globalThis.window.api = api().api;
  const vm = await load();
  let renders = 0;
  const st = { route: 'connections', connVM: vm, activeArtistId: MAX, _render() { renders += 1; } };
  // not imported yet: nothing happens
  assert.equal(H.onCaptureStatus({ state: 'capturing', platform: 'apple' }, st), false);
  const status = { state: 'imported', platform: 'apple', platformLabel: 'Apple Music for Artists', targetArtist: 'Delia Marsh', startedAt: 'x', importResult: { ok: true, imported: 3 } };
  assert.equal(H.onCaptureStatus(status, st), true);
  assert.equal(st.connLeaving, 'apple:demographics');
  assert.equal(H.onCaptureStatus(status, st), false, 'the same import is handled once');
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(st.connLeaving, null);
  assert.equal(st.connFresh, true);
  assert.equal(st.connDone.label, 'Apple Music for Artists');
  const html = V.renderConnections16(st.connVM, ctxFor({ connDone: st.connDone }));
  assert.match(text(html), /Saved: Apple Music for Artists for Delia Marsh · [A-Z][a-z]{2} \d{1,2} Next capture: Pick every Gender value/);
  // 2026-09-30: the saved-on date is today's wall-clock day (was pinned "Sep 2\d", a month-day time bomb); assert the format, not the day.
  delete globalThis.window.api;
});

test('walkthrough helpers read the one runbook', () => {
  const m = W.walkModel('spotify', { focus: 'song-pages' });
  assert.ok(m.steps.find((s) => s.id === 'home').skip, 'Spotify Home is a skip step');
  // 2026-09-25 optimize-16 w2a1i: numbered = required + recommended (the
  // capture window's rule), not every step a screen reads.
  assert.equal(m.steps.filter((s) => s.n != null).length, m.total);
  assert.equal(m.steps.find((s) => s.id === 'song-pages').n, m.total, 'Spotify song pages: the last numbered (recommended) step');
  assert.deepEqual(W.skippedWords('apple', ['gender', 'age', 'nope']), ['Gender', 'Age']);
});

// ── 2026-09-27 owner-approved redesign: tiles, sheet, scope ────────────────

test('tile status: overdue is due never broken; unscheduled pitching and stopped are the hollow dot; sign-in from the ledger', () => {
  assert.equal(A.tileStatus({ grade: 'missing', gradeReason: 'overdue', lane: 'auto' }), 'due');
  assert.equal(A.tileStatus({ grade: 'incomplete', gradeReason: 'overdue', lane: 'team' }), 'due');
  assert.equal(A.tileStatus({ grade: 'missing', gradeReason: 'failing', lane: 'auto' }), 'broken');
  assert.equal(A.tileStatus({ grade: 'missing', gradeReason: 'overdue', lane: 'team', pitching: true }), 'unscheduled');
  assert.equal(A.tileStatus({ grade: 'stopped', lane: 'auto' }), 'unscheduled');
  assert.equal(A.tileStatus({ grade: 'missing', gradeReason: 'failing', lane: 'auto' }, true), 'signin');
  assert.equal(A.tileFill({ ageDays: 4, expectedDays: null }), null, 'no interval → no bar, never 0');
  const data = JSON.parse(JSON.stringify(FX));
  data.ledger.signIns = [{ accountId: MAX, connectionKey: 'auto:instagram_2', label: 'Instagram', line: 'Sign-in needed' }];
  const tv = A.tilesView(data.status, { ledger: data.ledger });
  const ig = tv.artists.find((a) => a.accountId === MAX).lanes.flatMap((l) => l.tiles).find((t) => t.key === 'auto:instagram_2');
  assert.equal(ig.status, 'signin');
  assert.equal(ig.handle, 'themrsynthman');
  assert.equal(ig.persona, 'MrSynthman');
  assert.equal(Object.values(tv.counts).reduce((n, v) => n + v, 0), tv.total);
});

test('the tile map: hollow pitching dots, one action per tile, writer-only doors; the sheet and the scope row', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor({ connScopes: { [`${DELIA}:apple`]: 'artist' } }));
  assert.match(html, /class="cx-tile cx-tile--unscheduled"[^>]*data-tile="team:submithub"/);
  assert.doesNotMatch(html, /cx-tile--broken/, 'nothing on the clone is broken');
  assert.equal((html.match(/separate sign-in<\/span>/g) || []).length, 1, 'the scope chip on Delia’s Apple tile only');
  const sheet = V.renderConnections16(vm, ctxFor({ connTile: { accountId: DELIA, key: 'team:apple' }, connScopes: { [`${DELIA}:apple`]: 'artist' } }));
  const s = sheet.slice(sheet.indexOf('class="cx-sheet"'));
  assert.match(s, /role="dialog" aria-modal="true"/);
  assert.match(s, /data-action="cx:scope" data-scope="artist" data-platform="apple" data-account-id="5e92973e-6893-41d2-92bf-581659f7343e" aria-pressed="true"/);
  assert.match(s, /Shared with the other artists \(default\)/);
  assert.match(s, /Shared keeps one trusted Apple session and one saved sign-in, so fewer 2FA codes\./);
  assert.match(text(s), /Unlocks Audience › Who/);
  const reader = V.renderConnections16(vm, ctxFor({ collectRole: 'reader', connTile: { accountId: DELIA, key: 'team:apple' } }));
  assert.doesNotMatch(reader, /cx:scope/);
});

test('cx:scope patches captureSessionScopes with the current revision; shared deletes the key', async () => {
  const calls = [];
  globalThis.window.api = { settings: {
    load: async () => ({ _revision: 7, captureSessionScopes: { [`${DELIA}:apple`]: 'artist', 'x:spotify': 'artist' } }),
    patch: async (p, rev) => { calls.push([p, rev]); return { success: true }; },
  } };
  const st = { route: 'connections', _render() {} };
  await H.cxActions['cx:scope']({ dataset: { platform: 'apple', scope: 'shared', accountId: DELIA } }, st);
  assert.deepEqual(calls[0], [{ captureSessionScopes: { 'x:spotify': 'artist' } }, 7]);
  assert.deepEqual(st.connScopes, { 'x:spotify': 'artist' });
  await H.cxActions['cx:scope']({ dataset: { platform: 'apple', scope: 'bogus', accountId: DELIA } }, st);
  assert.equal(calls.length, 1, 'only shared | artist');
  delete globalThis.window.api;
});
