'use strict';

// optimize-16 fix-loop B (2026-09-24) — capture data surfaced + Ask ranking.
//   1 · Today Milestones: Apple Music for Artists cards merge with ladder
//       crossings in date order, verbatim + escaped, source-labelled, honest empty;
//   2 · Release chart: capture milestones + dated playlist rows become markers —
//       "First seen on …", never "Added to …";
//   3 · Capture walkthrough: shown-in-app notes dropped; Apple Gender/Age show a
//       per-value count once the run reports one, the amber caution otherwise;
//   4 · Ask suggestions: tier → recency → relative magnitude; a stale rise never
//       outranks a current answer; no hand-typed metric name or threshold.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const esm = (rel) => import('file://' + path.join(SOCIAL, rel));
const EVIL = '<img src=x onerror=alert(1)>';

// ── 1 · Today Milestones ────────────────────────────────────────────────────

async function milestonesWidget() {
  const mod = await esm('screens/today/widgets/milestones.js');
  const board = await esm('screens/today/board.js');
  const ws = await esm('screens/today/workspace.js');
  ws.setWorkspaces([{ id: 'acc-fixb', name: 'Test Artist' }], 'acc-fixb');
  return { mod, board, def: board.getWidget('milestones') };
}

const crossingsOf = (rows) => ({ rows, rule: 'Rule.', provenance: 'The compared captures came from Spotify' });

test('milestones: Apple cards merge with crossings newest-first, verbatim and source-labelled', async () => {
  const { mod, board, def } = await milestonesWidget();
  const platform = { available: true, unwired: false, rows: [
    { label: `10 plays in ${EVIL}`, date: '2026-08-14', dateLabel: 'Aug 14, 2026', platformKey: 'applemusic' },
    { label: 'First Shazam', date: null, dateLabel: 'Date not shown', platformKey: 'applemusic' },
  ] };
  const cross = crossingsOf([{ ttl: 'Amber Signal crossed 5,000 streams', stampLabel: 'Sep 2 2026', date: '2026-09-02' }]);
  const merged = mod.mergeMilestones(cross.rows, mod.platformRows(platform));
  assert.deepEqual(merged.map((r) => r.date), ['2026-09-02', '2026-08-14', null], 'dated newest first; undated last');
  assert.equal(merged[1].ttl, `10 plays in ${EVIL}`, 'Apple wording kept verbatim');
  assert.equal(merged[1].source, 'Apple Music for Artists');

  const html = def.render(board.defaultCfg('milestones'), { tpl: 'milestones', size: '2x1' },
    { read: true, crossings: cross, passRan: true, platform });
  assert.match(html, /Amber Signal crossed 5,000 streams/, 'the newest is the hero');
  assert.match(html, /\+2|more|milestones/i);

  // An Apple card as hero: escaped, and its source named beside its date.
  const row = mod.milestoneRowHTML(merged[1], '2x1');
  assert.ok(!row.includes('<img'), 'escaped');
  assert.ok(row.includes('&lt;img'));
  assert.match(row, /Aug 14, 2026 · Apple Music for Artists/);
});

test('milestones: Apple cards still show when the finding roster is unread; empty is honest', async () => {
  const { board, def } = await milestonesWidget();
  const platform = { available: true, unwired: false, rows: [
    { label: '1,000 Shazams', date: '2026-07-01', dateLabel: 'Jul 1, 2026', platformKey: 'applemusic' },
  ] };
  const html = def.render(board.defaultCfg('milestones'), { tpl: 'milestones', size: '2x1' },
    { read: false, crossings: null, passRan: null, platform });
  assert.match(html, /1,000 Shazams/);

  const empty = def.render(board.defaultCfg('milestones'), { tpl: 'milestones', size: '2x1' },
    { read: true, crossings: crossingsOf([]), passRan: true, platform: { available: false, unwired: false, rows: [] } });
  assert.match(empty, /No milestones for Test Artist/, 'both sources answered and both are empty');
  const unread = def.render(board.defaultCfg('milestones'), { tpl: 'milestones', size: '2x1' },
    { read: true, crossings: crossingsOf([]), passRan: true, platform: { available: false, unread: true, rows: [] } });
  assert.match(unread, /No milestone crossings/);
  assert.doesNotMatch(unread, /No milestones for/, 'an unread source never reads as "none"');
});

test('milestones: load() reads both sources and the note names the Apple state', async () => {
  const { board, def } = await milestonesWidget();
  const prev = globalThis.window;
  globalThis.window = { api: { v2: {
    findings: { load: async () => ({ findings: [], passRan: true }) },
    milestones: { list: async () => ({ milestones: [], platformMilestones: { available: false, milestones: [] } }) },
  } } };
  try {
    const data = await def.load(board.defaultCfg('milestones'), { accountId: 'acc-fixb' });
    assert.deepEqual(data.platform.rows, []);
    assert.equal(data.platform.unwired, false);
    assert.match(def.note(), /No Apple Music for Artists milestone card has been captured/);
    globalThis.window.api.v2.milestones.list = async () => ({ milestones: [], platformMilestones: { available: true, milestones: [
      { id: 'm1', date: '2026-08-14', label: '10 plays in Hong Kong', platformKey: 'applemusic' },
    ] } });
    await def.load(board.defaultCfg('milestones'), { accountId: 'acc-fixb' });
    assert.match(def.note(), /10 plays in Hong Kong \(Aug 14, 2026 · Apple Music for Artists\)/);
  } finally {
    globalThis.window = prev;
  }
});

// ── 2 · Release chart markers ───────────────────────────────────────────────

test('release chart: capture milestones and dated playlist rows become markers, "first seen", never "added"', async () => {
  const { buildReleaseEvents } = await esm('screens/music/release-detail.js');
  const { releaseEventMarkerRows } = await esm('adapters/capture-extras-adapter.js');
  const { EVENT_KINDS, eventMarkersSvg } = await esm('components/chart-events.js');
  const captureMarkers = releaseEventMarkerRows({
    discovery: { milestones: [{ date: '2026-08-14', label: `10 plays in ${EVIL}` }, { date: null, label: 'undated' }] },
    insights: { playlists: [{ name: 'Fresh & Hot', dateAdded: '2026-06-25' }] },
  });
  const { events } = buildReleaseEvents({ placements: [], captureMarkers }, {});
  assert.deepEqual(events.map((e) => [e.date, e.kind]), [['2026-06-25', 'playlist-seen'], ['2026-08-14', 'milestone']]);
  assert.equal(events[0].label, 'First seen on Fresh & Hot');
  assert.ok(events.every((e) => !/added/i.test(e.label)), 'never "added"');
  assert.equal(EVENT_KINDS.milestone.label, 'Milestone');
  assert.doesNotMatch(EVENT_KINDS['playlist-seen'].label, /add/i);

  const t0 = Date.parse('2026-06-01T00:00:00Z');
  const xOf = (iso) => 100 + (Date.parse(iso + 'T00:00:00Z') - t0) / 86400000 * 3;
  const { svg } = eventMarkersSvg({ events, xOf, baselineY: 200 });
  assert.ok(!svg.includes('<img'), 'labels escaped on the marker layer');
  assert.match(svg, /chart-evt--milestone/);
});

// ── 3 · Capture walkthrough ─────────────────────────────────────────────────

function makePanel() {
  const read = (f) => fs.readFileSync(path.join(SOCIAL, 'capture-panel', f), 'utf8');
  const win = {};
  const ctx = vm.createContext({ URL, console, window: win });
  vm.runInContext(read('guide-map.js'), ctx);
  vm.runInContext(read('walkthrough.js'), ctx);
  vm.runInContext(`${read('panel.js')}\n;globalThis.__p = { kindWord, renderStep };`, ctx);
  return { P: ctx.__p, DEFS: win.CAPTURE_WALKTHROUGH };
}

test('walkthrough: steps now shown in the app drop the note; the Apple playlist and Home notes stay honest', () => {
  const { DEFS } = makePanel();
  const sp = (id) => DEFS.spotify.find((s) => s.id === id);
  const ap = (id) => DEFS.apple.find((s) => s.id === id);
  assert.equal(sp('song-pages').note, undefined);
  assert.match(sp('song-pages').detail, /Discovery section/);
  assert.match(sp('song-pages').detail, /Geography/);
  assert.equal(ap('album-page').note, undefined);
  assert.ok(sp('home').note, 'Home is still not shown in the app');
  assert.match(ap('ranges').detail, /artist’s radio station spins only arrive under Lifetime/);
  assert.match(ap('song-page').detail, /radio station spins/);
});

test('walkthrough: Apple Gender/Age print a per-value count when the run reports one, else the amber caution', () => {
  const { P, DEFS } = makePanel();
  const k = (o) => Object.assign({ role: 'gender', label: 'Trends · gender split', required: false, state: 'satisfied', done: true }, o);
  assert.equal(P.kindWord(k({ observed: 1, expected: 3 }), true), '1 of 3 values read');
  assert.equal(P.kindWord(k({ observed: 3, expected: 3 }), true), 'All 3 values read');
  assert.equal(P.kindWord(k({ observed: null, expected: null }), true), 'Read — check every value');

  const def = DEFS.apple.find((s) => s.id === 'demographics');
  const step = (kinds) => ({ id: 'demographics', title: def.title, detail: def.detail, note: null, caution: def.caution,
    kinds, other: false, required: false, state: 'done', got: kinds.length, total: kinds.length, n: null });
  const counted = P.renderStep(step([k({ observed: 1, expected: 3 }), k({ role: 'age', observed: 7, expected: 7 })]), false, 3);
  assert.match(counted, /1 of 3 values read/);
  assert.match(counted, /All 7 values read/);
  assert.doesNotMatch(counted, /class="wscaution"/, 'the counts replace the caution');
  assert.match(counted, /some values not read yet/);
  const uncounted = P.renderStep(step([k({}), k({ role: 'age' })]), false, 3);
  assert.match(uncounted, /class="wscaution"/, 'no count reported → the amber note stays');
});

// ── 4 · Ask suggestion ranking ──────────────────────────────────────────────

const M = (n) => String(Math.round(n * 1e6));
function rise(entity, end, weekly, base, tier) {
  return {
    identityFp: 'fp-' + entity + end, detectorId: 'cusum-quiet-gainer', entity, platform: 'spotify',
    metric: 'streams:spotify', direction: 'up', qualifier: '', tier, window: { start: end, end },
    evidence: [{ k: 'weeklyDeltaMicros', vMicros: M(weekly) }, { k: 'baselineMedianMicros', vMicros: M(base) }],
  };
}
const growthRow = (id, title, gained) => ({ id, title, type: 'single', date: '2025-01-01', lifetime: 9000, gained,
  youngGuard: false, anchorDate: null, spark: [], isGroup: false, artworkUrl: null, latestAt: '2026-09-14' });
const growthRaw = (rows) => ({ unread: false, byWindow: { 30: rows, 90: rows, 180: rows, 365: rows } });

test('ask: tier outranks recency; recency outranks magnitude; magnitude breaks ties', async () => {
  const { buildSuggestions } = await esm('screens/explore/ask.js');
  const findings = { read: true, findings: [
    rise('Newer Log', '2026-09-14', 9, 1, 'log'),
    rise('Older Notify', '2026-09-01', 2, 1, 'notify'),
  ] };
  const a = buildSuggestions({ findings, families: {} }, {});
  assert.deepEqual(a.map((c) => c.focus.title), ['Older Notify', 'Newer Log'], 'notify beats a newer log-tier rise');

  const same = { read: true, findings: [rise('Small', '2026-09-14', 2, 1), rise('Big', '2026-09-14', 9, 1)] };
  assert.deepEqual(buildSuggestions({ findings: same, families: {} }, {}).map((c) => c.focus.title), ['Big', 'Small'],
    'same tier and window → the bigger move against its own baseline first');
});

test('ask: a stale rise never outranks a current answer', async () => {
  const { buildSuggestions } = await esm('screens/explore/ask.js');
  const findings = { read: true, findings: [
    rise('Stale Notify', '2026-07-01', 50, 1, 'notify'),
    rise('Fresh', '2026-09-14', 2, 1),
  ] };
  const cards = buildSuggestions({ findings, families: { growth: growthRaw([growthRow('a', 'Alpha', 500)]) } }, {});
  const ids = cards.map((c) => c.id);
  // 2026-09-25 optimize-16 w0: riserRows() now applies the 30-day rule itself
  // (the findings lane's recency, materiality and rounding rules), so a rise
  // that closed 75 days before the roster clock is no longer offered as a
  // suggestion at all. Either way it must never sit above the answer.
  const stale = ids.indexOf('rise:Stale Notify');
  assert.ok(stale === -1 || ids.indexOf('ans:growth-30') < stale, 'the stale rise sits below the answer');
  const card = cards.find((c) => c.id === 'rise:Stale Notify');
  if (card) assert.equal(card.rank.stale, true);
});

test('ask: no hand-set scores, no typed metric name, no typed threshold', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'explore', 'ask.js'), 'utf8');
  const suggest = src.slice(src.indexOf('export function buildSuggestions'), src.indexOf('// ── 3 · FREE TEXT'));
  assert.doesNotMatch(suggest, /score:/);
  assert.doesNotMatch(suggest, /Spotify monthly listeners/);
  assert.doesNotMatch(suggest, /3×|thr: '3'/);
});
