'use strict';

// tests/r19-b-work-count.test.js — 1.9 Plan B, Task 21 (F7, decision D6):
// ONE count of captures to do. layout/bell-model.js capturesLeft(queue,
// { artistId }) -> { total, urgent } | null is the only counting rule; the
// sidebar, Today and the Connections header all print its `total` with the
// noun "captures to do", for the whole workspace (ruling R96), or for the
// chosen artist, when one is chosen (Plan D Task 8a: workArtistId(state)).
//
// The three surface helpers below RENDER each surface from the queue and read
// the printed number back out of its HTML. None of them calls capturesLeft.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const A = { accountId: 'acc-a', name: 'Mara Vale' };
const B = { accountId: 'acc-b', name: 'Ivy Calder' };

// The capture queue's real shape (capture-queue.js loadCaptureQueue: one item
// per gesture key, `artists` lists every artist the gesture covers).
const item = (key, tier, artists, extra = {}) => ({
  key, tier, service: key.split(':')[1] || key, gesture: key, artists, reason: 'Due.', ...extra,
});
const QUEUE_EMPTY = Object.freeze({ items: [] });
const QUEUE_MIXED = Object.freeze({
  items: [
    item('window:apple', 'closing_window', [A]),
    item('account:pandora', 'overdue', [A]),
    item('apple:demographics', 'required_missing', [A, B]),
    item('pitching:submithub', 'optional', [B]),
    item('account:spotify', 'pitching', [A]),
  ],
});
// One gesture owed by two artists. The shell's queue says it once with both
// artists; a per-artist list (Today's briefs) carries it once per artist. The
// fixture holds both spellings at once: the same key twice, one per artist.
const QUEUE_TWO_ARTISTS_SHARED_GESTURE = Object.freeze({
  items: [
    item('apple:demographics', 'required_missing', [A]),
    item('apple:demographics', 'required_missing', [B]),
    item('account:pandora', 'optional', [A, B]),
  ],
});
const QUEUE_3_ONE_SKIPPED = Object.freeze({
  items: [
    item('window:apple', 'closing_window', [A]),
    item('account:pandora', 'overdue', [A], { skipped: true }),
    item('pitching:submithub', 'optional', [B]),
  ],
});

let bell;
let shell;
let cx;
let todayAdapter;
let captureTile;
test.before(async () => {
  bell = await import(url('layout', 'bell-model.js'));
  shell = await import(url('layout', 'shell.js'));
  cx = await import(url('screens', 'connections', 'cx-view.js'));
  todayAdapter = await import(url('adapters', 'today-brief-adapter.js'));
  captureTile = await import(url('screens', 'today', 'widgets', 'desk-capture.js'));
});

// ── the three surfaces, rendered and read back ─────────────────────────────

const NUM = /(\d+) captures? to do/;

// The sidebar: the props are what app.js itself computes — its own
// `connectionsCount: …` expression, read from app.js and run on the queue (so
// this helper never counts) — and the real shell draws the row.
function appExpr(name) {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  const m = new RegExp('\\b' + name + ': (state\\.captureScope === \'full\' \\? capturesLeft\\(_bellQueue[^\\n]*?) : null,').exec(src);
  assert.ok(m, 'app.js computes ' + name);
  // eslint-disable-next-line no-new-func
  return new Function('state', '_bellQueue', 'capturesLeft', 'workArtistId', 'return ' + m[1] + ' : null;');
}
function sidebarProps(q, state = { captureScope: 'full', activeArtistId: null }) {
  return { connectionsCount: appExpr('connectionsCount')(state, q, bell.capturesLeft, bell.workArtistId) };
}
const WS = { artists: [{ id: A.accountId, name: A.name }, { id: B.accountId, name: B.name }] };
function sidebarHtml(q, extra = {}) {
  return shell.renderShell({
    workspace: WS, route: 'today', bodyHtml: '', themeMode: 'light', theme: {}, ...sidebarProps(q), ...extra,
  });
}
function footOf(html) {
  const m = /<nav class="sb-foot"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
  return m ? m[1] : '';
}
function sidebarCount(q) {
  const m = /<span class="sb-count" aria-hidden="true">(\d+)<\/span>/.exec(footOf(sidebarHtml(q)));
  return m ? Number(m[1]) : 0;
}

// Today: the per-artist weekly briefs the read model hands back (each artist's
// captureAll is that artist's queue, in weekly-brief-read-model.js's shape),
// composed by loadTodayBriefVM and drawn by the capture tile (desk-capture.js;
// Task 13 retired the masthead's captures card and lead sentence).
function briefFor(q, accountId) {
  const mine = q.items.filter((it) => (it.artists || []).some((a) => a.accountId === accountId));
  return {
    ok: true,
    masthead: { endDate: '2026-11-09', endLabel: 'Week ending Nov 9', line: 'Week ending Nov 9', lead: {} },
    coverage: { summary: { text: '' }, chips: [], all: [] },
    missing: [],
    cards: [],
    alsoUnusual: [],
    whatChanged: { total: 0 },
    needsYou: {
      captureNext: [],
      captureAll: mine.map((it) => ({ key: it.key, tier: it.tier, service: it.service, reason: it.reason, status: null })),
      captureTotal: mine.length,
    },
  };
}
async function todayHtml(q) {
  const prev = globalThis.window;
  globalThis.window = {
    api: {
      v2: { workspace: { load: async () => ({ roster: { now: '2026-11-12T12:00:00Z', artists: [{ id: A.accountId, name: A.name }, { id: B.accountId, name: B.name }] } }) } },
      briefing: { weekly: async (accountId) => briefFor(q, accountId) },
    },
  };
  try {
    const vm = await todayAdapter.loadTodayBriefVM({ role: 'writer' });
    return tileOf(vm);
  } finally {
    if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
  }
}
// The capture tile, from the brief VM, the way the desk draws it (all artists).
function tileOf(vm) {
  return captureTile.deskCaptureBody(vm.needsYou.captureQueue, { artistId: null, role: 'writer', errors: vm.errors || null, coverage: vm.coverageByArtist });
}
async function todayCount(q) {
  const html = await todayHtml(q);
  const m = /data-num-value="(\d+)"/.exec(html);
  if (!m) { assert.match(html, /up to date/, 'nothing to do: the tile says so'); return 0; }
  // Live look 2: the queue's count is said as "N captures to do" (the
  // headline is Coverage's count of sources that need a capture).
  assert.match(html, /class="dk-cap__left"[^>]*>\d+ captures? to do/, 'Today draws its captures tile');
  return Number(m[1]);
}

// Connections: the page header of the screen the route draws (cx-view.js).
function cxHtml(q) {
  const vm = { plates: { queue: q === null ? { ok: false, error: 'unreadable' } : { ok: true, data: q } } };
  return cx.renderConnections16(vm, { collectRole: 'writer' });
}
function cxHeadOf(html) {
  const m = /<header class="cx-head">([\s\S]*?)<\/header>/.exec(html);
  return m ? m[1] : '';
}
function connectionsHeaderCount(q) {
  const m = NUM.exec(cxHeadOf(cxHtml(q)));
  return m ? Number(m[1]) : 0;
}

// ── the brief's assertions ─────────────────────────────────────────────────

// Counted by hand from the fixtures above (distinct keys, every tier, no skipped).
const BY_HAND = new Map([[QUEUE_EMPTY, 0], [QUEUE_MIXED, 5], [QUEUE_TWO_ARTISTS_SHARED_GESTURE, 2], [QUEUE_3_ONE_SKIPPED, 2]]);

test('sidebar, Today and Connections print the same number for the same queue', async () => {
  for (const q of [QUEUE_EMPTY, QUEUE_MIXED, QUEUE_TWO_ARTISTS_SHARED_GESTURE]) {
    const n = BY_HAND.get(q);
    assert.equal(sidebarCount(q), n, 'sidebar');
    assert.equal(await todayCount(q), n, 'Today');
    assert.equal(connectionsHeaderCount(q), n, 'Connections');
  }
  assert.equal(bell.capturesLeft(QUEUE_MIXED, { artistId: null }).total, 5, 'every tier counts, not only the urgent ones');
});

test('the skipped fixture: sidebar and Connections leave the skipped source out', () => {
  assert.equal(sidebarCount(QUEUE_3_ONE_SKIPPED), 2, 'sidebar');
  assert.equal(connectionsHeaderCount(QUEUE_3_ONE_SKIPPED), 2, 'Connections');
});

test.todo('the skipped fixture on Today: waits for the weekly brief read model to carry `skipped` in captureAll (Plan C Task 11; ruling R126)');

test('R126: Today with no brief read prints no captures number (unreadable is null, never 0)', async () => {
  const prev = globalThis.window;
  globalThis.window = {
    api: {
      v2: { workspace: { load: async () => ({ roster: { now: '2026-11-12T12:00:00Z', artists: [{ id: A.accountId, name: A.name }, { id: B.accountId, name: B.name }] } }) } },
      briefing: { weekly: async () => ({ ok: false, reason: 'read_failed' }) },
    },
  };
  try {
    const vm = await todayAdapter.loadTodayBriefVM({ role: 'writer' });
    assert.equal(vm.needsYou.captureTotal, null, 'the count is unreadable, not 0');
    const html = tileOf(vm);
    assert.doesNotMatch(html, /data-num-value/, 'no number');
    assert.doesNotMatch(html, /up to date/, 'never "up to date" for a count it could not read');
    assert.match(html, /Captures to do could not be read\./, 'Today says it could not read them');
    assert.doesNotMatch(html, /No captures yet/, 'never "none yet" for a count it could not read');
  } finally {
    if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
  }
  const src = require('node:fs').readFileSync(path.join(SOCIAL, 'adapters', 'today-brief-adapter.js'), 'utf8');
  assert.match(src, /Plan C Task 11/, 'the count says what it waits for');
});

test('round 2: briefs read with no captured week yet still say "No captures yet", not "could not be read"', async () => {
  const prev = globalThis.window;
  const empty = {
    ok: true, masthead: {}, coverage: { summary: { text: '' }, chips: [], all: [] }, missing: [], cards: [], alsoUnusual: [], whatChanged: { total: 0 },
    needsYou: { captureNext: [], captureAll: [], captureTotal: 0 },
  };
  globalThis.window = {
    api: {
      v2: { workspace: { load: async () => ({ roster: { now: '2026-11-12T12:00:00Z', artists: [{ id: A.accountId, name: A.name }] } }) } },
      briefing: { weekly: async () => empty },
    },
  };
  try {
    const vm = await todayAdapter.loadTodayBriefVM({ role: 'writer' });
    assert.equal(vm.needsYou.captureTotal, 0, 'read, and none: a real 0');
    const html = tileOf(vm);
    assert.match(html, /Every source is up to date\./);
    assert.doesNotMatch(html, /could not be read|data-num-value/);
  } finally {
    if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
  }
});

// Round 3: the roster read failing, an empty roster, and a partial failure.
async function todayWith(api) {
  const prev = globalThis.window;
  globalThis.window = { api };
  try {
    const vm = await todayAdapter.loadTodayBriefVM({ role: 'writer' });
    return { vm, html: tileOf(vm) };
  } finally {
    if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
  }
}

test('round 3: a roster it could not read says "could not be read" and no 0; an empty roster keeps "No captures yet"', async () => {
  const failed = await todayWith({ v2: { workspace: { load: async () => { throw new Error('read failed'); } } }, briefing: { weekly: async () => ({ ok: false }) } });
  assert.equal(failed.vm.roster.state, 'error', 'the roster read failed');
  assert.match(failed.html, /Captures to do could not be read\./);
  assert.doesNotMatch(failed.html, /No captures yet|data-num-value|up to date/);
  const empty = await todayWith({ v2: { workspace: { load: async () => ({ roster: { now: '2026-11-12T12:00:00Z', artists: [] } }) } }, briefing: { weekly: async () => ({ ok: false }) } });
  assert.notEqual(empty.vm.roster.state, 'error');
  assert.doesNotMatch(empty.html, /could not be read|data-num-value/);
});

test('round 3: some briefs unread and the readable one gives no week line: "could not be read", never "No captures yet"', async () => {
  const lineless = {
    ok: true, masthead: {}, coverage: { summary: { text: '' }, chips: [], all: [] }, missing: [], cards: [], alsoUnusual: [], whatChanged: { total: 0 },
    needsYou: { captureNext: [], captureAll: [], captureTotal: 0 },
  };
  const { html } = await todayWith({
    v2: { workspace: { load: async () => ({ roster: { now: '2026-11-12T12:00:00Z', artists: [{ id: A.accountId, name: A.name }, { id: B.accountId, name: B.name }] } }) } },
    briefing: { weekly: async (id) => (id === A.accountId ? lineless : { ok: false, reason: 'read_failed' }) },
  });
  assert.match(html, /Captures to do could not be read/);
  assert.doesNotMatch(html, /No captures yet|up to date/);
});

// R127: the "This week" chip on the same rendered Connections view.
function cxChipCount(html) {
  const m = /<span class="cx-chip">(\d+) to do/.exec(html);
  return m ? Number(m[1]) : 0;
}

test('R127: the Connections "This week" chip and the header print the same number', () => {
  for (const q of [QUEUE_MIXED, QUEUE_TWO_ARTISTS_SHARED_GESTURE, QUEUE_3_ONE_SKIPPED]) {
    const html = cxHtml(q);
    assert.equal(cxChipCount(html), connectionsHeaderCount(q), 'chip = header');
    assert.equal(cxChipCount(html), BY_HAND.get(q));
  }
});

test('R127: on one artist\'s segment the chip counts what that artist owes, by the same rule', () => {
  const vm = { plates: { queue: { ok: true, data: QUEUE_TWO_ARTISTS_SHARED_GESTURE } } };
  for (const [seg, n] of [[A.accountId, 2], [B.accountId, 2]]) {
    assert.equal(cxChipCount(cx.renderConnections16(vm, { collectRole: 'writer', connSeg: seg })), n, seg);
  }
  const mixed = { plates: { queue: { ok: true, data: QUEUE_MIXED } } };
  assert.equal(cxChipCount(cx.renderConnections16(mixed, { collectRole: 'writer', connSeg: B.accountId })), 2);
  const skipped = { plates: { queue: { ok: true, data: QUEUE_3_ONE_SKIPPED } } };
  assert.equal(cxChipCount(cx.renderConnections16(skipped, { collectRole: 'writer', connSeg: A.accountId })), 1, 'A\'s skipped source is not counted');
});

// R128: the sidebar's "M need you" and the bell's "K need you" in one shell.
function needYouPair(q) {
  const m = bell.buildBellModel({ artists: WS.artists, lanes: {}, queue: q, collectRole: 'writer' });
  const html = sidebarHtml(q, { bell: m, notifMenuOpen: true });
  const side = /aria-label="\d+ captures? to do(?:, (\d+) needs? you)?"/.exec(footOf(html));
  const bellLbl = /aria-label="Alerts(?:, (\d+) needs? you)?[^"]*"/.exec(html);
  assert.ok(bellLbl, 'the bell is drawn');
  return { sidebar: side && side[1] ? Number(side[1]) : 0, bell: bellLbl[1] ? Number(bellLbl[1]) : 0, model: m };
}

test('R128: the bell\'s "need you" equals the sidebar\'s on every fixture', () => {
  const want = new Map([[QUEUE_EMPTY, 0], [QUEUE_MIXED, 3], [QUEUE_TWO_ARTISTS_SHARED_GESTURE, 1], [QUEUE_3_ONE_SKIPPED, 1]]);
  for (const [q, n] of want) {
    const { sidebar, bell: k } = needYouPair(q);
    assert.equal(sidebar, n, 'sidebar');
    assert.equal(k, n, 'bell');
  }
});

test('R128: a capture two artists owe is one bell row naming both', () => {
  const { model } = needYouPair(QUEUE_TWO_ARTISTS_SHARED_GESTURE);
  const needs = model.groups.find((g) => g.id === 'needs');
  assert.equal(needs.rows.length, 1);
  assert.match(needs.rows[0].text, /Mara Vale and Ivy Calder/);
  assert.deepEqual(needs.rows[0].glance.artists, ['Mara Vale', 'Ivy Calder']);
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(SOCIAL, 'layout', 'bell-model.js'), 'utf8');
  assert.match(src, /const needs = writer \? urgentCaptures\(queue, \{ artistId: null \}\) : null;/);
  assert.equal(QUEUE_TWO_ARTISTS_SHARED_GESTURE.items[0].artists.length, 1, 'the queue itself is not written');
});

test('an unreadable queue gives null and no badge, never 0', () => {
  assert.equal(bell.capturesLeft(null, {}), null);
  assert.equal(bell.capturesLeft(undefined, {}), null);
  assert.equal(bell.capturesLeft({ items: 'nope' }, {}), null);
  assert.equal(bell.capturesLeft({}, {}), null);
  assert.doesNotMatch(footOf(sidebarHtml(null)), /sb-count|captures? to do/, 'the sidebar draws no badge');
  assert.doesNotMatch(cxHeadOf(cxHtml(null)), /captures? to do|\b0\b/, 'the Connections header prints no number');
});

test('a source skipped on purpose is not counted', () => {
  assert.equal(bell.capturesLeft(QUEUE_3_ONE_SKIPPED, { artistId: null }).total, 2);
  assert.equal(bell.capturesLeft(QUEUE_3_ONE_SKIPPED, { artistId: null }).urgent, 1, 'nor counted as urgent');
});

test('one gesture shared by two artists counts once', () => {
  assert.deepEqual(bell.capturesLeft(QUEUE_TWO_ARTISTS_SHARED_GESTURE, { artistId: null }), { total: 2, urgent: 1 });
  assert.deepEqual(bell.capturesLeft(QUEUE_MIXED, { artistId: null }), { total: 5, urgent: 3 });
});

// ── more of the rule ───────────────────────────────────────────────────────

test('Today\'s rule pinned: distinct keys over every tier; an unkeyed entry counts once each', () => {
  const q = { items: [item('a:x', 'optional', [A]), item('a:x', 'pitching', [B]), { tier: 'overdue', artists: [A] }, { tier: 'optional', artists: [B] }] };
  assert.deepEqual(bell.capturesLeft(q, { artistId: null }), { total: 3, urgent: 1 });
  assert.deepEqual(bell.capturesLeft([item('a:x', 'overdue', [A])], { artistId: null }), { total: 1, urgent: 1 }, 'a bare list of items is read too');
  assert.deepEqual(bell.capturesLeft(QUEUE_EMPTY, { artistId: null }), { total: 0, urgent: 0 });
});

test('a key is urgent when any of its entries is in an urgent tier', () => {
  const q = { items: [item('a:x', 'optional', [A]), item('a:x', 'overdue', [B])] };
  assert.deepEqual(bell.capturesLeft(q, { artistId: null }), { total: 1, urgent: 1 });
});

test('the artist filter counts only what that artist owes (built for Plan D; no caller yet)', () => {
  assert.deepEqual(bell.capturesLeft(QUEUE_MIXED, { artistId: B.accountId }), { total: 2, urgent: 1 });
  assert.deepEqual(bell.capturesLeft(QUEUE_MIXED, { artistId: 'acc-none' }), { total: 0, urgent: 0 });
  assert.deepEqual(bell.capturesLeft(QUEUE_MIXED, {}), bell.capturesLeft(QUEUE_MIXED, { artistId: null }), 'no artist: the whole workspace');
});

test('needsYouCount and needsYouItems are unchanged', () => {
  assert.equal(bell.needsYouCount(QUEUE_MIXED), 3);
  assert.equal(bell.needsYouCount(null), null);
  assert.equal(bell.needsYouItems(QUEUE_MIXED).length, 3);
});

test('the freshness pill and the sidebar read one source: urgentCaptures has capturesLeft\'s urgent length', () => {
  for (const q of [QUEUE_EMPTY, QUEUE_MIXED, QUEUE_TWO_ARTISTS_SHARED_GESTURE, QUEUE_3_ONE_SKIPPED]) {
    assert.equal(bell.urgentCaptures(q, { artistId: null }).length, bell.capturesLeft(q, { artistId: null }).urgent);
  }
  assert.equal(bell.urgentCaptures(null, {}), null);
});

// ── the words on each surface ──────────────────────────────────────────────

test('sidebar: the row shows for any capture to do, in the needs-you tone only when one is urgent, with words', () => {
  const calm = footOf(sidebarHtml({ items: [item('pitching:submithub', 'optional', [A])] }));
  assert.match(calm, /class="tab sb-capturebadge"/);
  assert.doesNotMatch(calm, /sb-capturebadge--needs/);
  assert.match(calm, /aria-label="1 capture to do"/);
  const urgent = footOf(sidebarHtml(QUEUE_MIXED));
  assert.match(urgent, /class="tab sb-capturebadge sb-capturebadge--needs"/);
  assert.match(urgent, /aria-label="5 captures to do, 3 need you"/, 'the tone is not the only signal');
  assert.match(urgent, />5 captures to do ›</);
  assert.doesNotMatch(footOf(sidebarHtml(QUEUE_EMPTY)), /sb-capturebadge/, 'nothing to do: the plain Connections row, as today');
});

test('sidebar: a streaming-only Mac still gets no count (the captureScope gate stays in app.js)', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(src, /connectionsCount: state\.captureScope === 'full' \? capturesLeft\(_bellQueue, \{ artistId: workArtistId\(state\) \}\) : null/);
  assert.match(src, /staleItems: !isReader && state\.captureScope === 'full' \? urgentCaptures\(_bellQueue, \{ artistId: workArtistId\(state\) \}\) : null/);
  // The gate, run: a streaming-only Mac gets no count whatever artist is chosen.
  const run = appExpr('connectionsCount');
  assert.equal(run({ captureScope: 'streaming', activeArtistId: A.accountId }, QUEUE_MIXED, bell.capturesLeft, bell.workArtistId), null);
  assert.equal(run({ captureScope: 'streaming', activeArtistId: null }, QUEUE_MIXED, bell.capturesLeft, bell.workArtistId), null);
});

test('Plan D Task 8a: with one artist chosen the sidebar counts that artist; the pill lists the same captures', () => {
  const run = appExpr('connectionsCount');
  const forB = run({ captureScope: 'full', activeArtistId: B.accountId }, QUEUE_MIXED, bell.capturesLeft, bell.workArtistId);
  assert.deepEqual(forB, bell.capturesLeft(QUEUE_MIXED, { artistId: B.accountId }));
  assert.deepEqual(forB, { total: 2, urgent: 1 });
  assert.equal(bell.urgentCaptures(QUEUE_MIXED, { artistId: B.accountId }).length, forB.urgent, 'one source for the pill and the sidebar');
  assert.deepEqual(run({ captureScope: 'full', activeArtistId: null }, QUEUE_MIXED, bell.capturesLeft, bell.workArtistId), { total: 5, urgent: 3 }, 'All artists: the whole workspace');
});

test('Today prints "captures to do" from the one rule', async () => {
  const html = await todayHtml(QUEUE_TWO_ARTISTS_SHARED_GESTURE);
  assert.match(html, /data-num-value="2"[^>]*>2 captures to do/);
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(SOCIAL, 'adapters', 'today-brief-adapter.js'), 'utf8');
  assert.match(src, /capturesLeft\(/, 'Today counts with capturesLeft');
  assert.doesNotMatch(src, /captureKeys\.add/, 'no second dedupe loop is left behind');
});

test('Connections: the header prints the total; the per-artist chip names what it counts', () => {
  const head = cxHeadOf(cxHtml(QUEUE_MIXED));
  assert.match(head, /5 captures to do/);
  assert.doesNotMatch(cxHeadOf(cxHtml(QUEUE_EMPTY)), /captures? to do/, 'nothing to do: the header says nothing, as today');
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'connections', 'cx-view.js'), 'utf8');
  assert.doesNotMatch(src, /a\.due \+ ' due'/, 'the bare "<n> due" chip is relabelled');
  assert.match(src, /sources need attention/);
});

test('Settings › connections: the lane filter keeps its number and its noun is connections, never captures', async () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'connections', 'view.js'), 'utf8');
  assert.doesNotMatch(src, /'Failing or overdue<b>'/);
  assert.match(src, /Connections failing or overdue<b>/);
  const at = src.indexOf('function _u60Bar');
  const filter = src.slice(at, src.indexOf('const tally', at));
  assert.match(filter, /attN/, 'the filter part of the bar');
  assert.doesNotMatch(filter, /captures?/i);
});
