'use strict';

// 1.9 Plan A Task 5 (R3, R4, R5): the topbar sync dot and the Status screen say
// the same thing, and the Welcome landing lights the Today row.
//
// Both sides take their tone from ONE function, syncTone (sync-safety-adapter.js),
// so tone equality alone would be a tautology. The drawn-severity test checks what
// each side really draws: the dot is red exactly when the Team sync row is red,
// and "needs a look" exactly when the row is amber. Fixtures are built from the
// inline fixtures of tests/r183-screens-safety.test.js (ed(), rawStatus()).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const rm = require('../electron/v2/read-models/status-read-model');

let SA; let ST; let V; let SH;
test.before(async () => {
  SA = await import(url('adapters/sync-safety-adapter.js'));
  ST = await import(url('adapters/status-adapter.js'));
  V = await import(url('screens/status/view.js'));
  SH = await import(url('layout/shell.js'));
});

// ── fixtures (from r183-screens-safety.test.js) ──────────────────────────────
const P = 'artist:a1';
const ARTISTS = [{ id: 'a1', name: 'Elias' }];
const ed = (safety) => ({ safety: { shrinkBlocks: [], shrinkWarnings: [], verifyFailures: [], localShrink: [], declined: [], ...safety } });
const GB = 1024 * 1024 * 1024;
function rawStatus() {
  return rm.buildStatus({
    nowMs: Date.parse('2026-09-30T18:00:00Z'), collector: { artists: [] },
    settings: { autoScrapeEnabled: true, autoScrapeHour: 6, workspaceTimezone: 'UTC' }, schedulerState: {}, scheduledRuns: [],
    backups: { newest: { at: '2026-09-30T17:00:00Z', bytes: GB, tag: 'manual' }, count: 2 },
    disk: { freeBytes: 500 * GB, totalBytes: 1000 * GB, appDataBytes: GB }, updater: { state: 'idle', currentVersion: '1.8.3' }, version: '1.8.3',
  });
}
const SENT = new Date().toISOString();

// What screens/status/index.js does: the safety cards and the tone come in already built.
function fixture(name, input) {
  const state = { sync: null, edition: null, flags: null, crosscheck: null, ...input };
  return {
    name,
    state,
    view: () => ST.buildStatusVM({
      raw: rawStatus(), sync: state.sync, role: state.sync && state.sync.direction === 'send' ? 'writer' : 'reader',
      nowMs: Date.now(), edition: state.edition, artists: ARTISTS,
      extraNotices: SA.safetyNoticesFrom({ edition: state.edition, flags: state.flags, crosscheck: state.crosscheck, artists: ARTISTS }),
      syncTone: SA.syncTone(state),
    }),
  };
}
const SYNC_OK = fixture('ok', { sync: { state: 'ok', direction: 'receive', lastReceivedAt: SENT } });
const SYNC_SENDING = fixture('sending', { sync: { state: 'ok', direction: 'send', lastSentAt: SENT, pendingCount: 3 } });
const SYNC_HELD = fixture('held', { sync: { state: 'ok', direction: 'receive', lastReceivedAt: SENT }, edition: ed({ shrinkWarnings: [{ partition: 'artist:a2' }] }) });
const SYNC_OFFLINE = fixture('offline', { sync: { state: 'warn', direction: 'receive', reason: 'relay_offline' } });
const SYNC_BAD = fixture('bad', {
  sync: { state: 'bad', direction: 'send', reason: 'publish_error', lastSentAt: SENT },
  edition: ed({ verifyFailures: [{ serverKey: 'k1', kind: 'bundle' }] }),
});
// The R3 case: the link itself is fine, but an update is waiting for a choice.
const OLD_DISAGREEMENT = fixture('old disagreement', {
  sync: { state: 'ok', direction: 'receive', lastReceivedAt: SENT },
  edition: ed({ shrinkBlocks: [{ partition: P, kept: null }], verifyFailures: [{ serverKey: 'k1', kind: 'bundle' }] }),
});
const FIVE = [SYNC_OK, SYNC_SENDING, SYNC_HELD, SYNC_OFFLINE, SYNC_BAD];

test('the five fixtures cover the five tones', () => {
  assert.deepEqual(FIVE.map((f) => SA.syncTone(f.state)), ['ok', 'sending', 'held', 'offline', 'bad']);
});

for (const fx of FIVE) {
  test(`dot and Status headline agree for ${fx.name}`, () => {
    assert.equal(SA.syncDotFrom(fx.state).tone, V.statusHeadlineTone(fx.view()));
  });
}

for (const fx of [...FIVE, OLD_DISAGREEMENT]) {
  test(`drawn severity agrees for ${fx.name}: red with red, "needs a look" with amber`, () => {
    const dot = SA.syncDotFrom(fx.state);
    const row = fx.view().rows.find((r) => r.key === 'sync');
    assert.equal(dot.state === 'bad', row.state === 'bad', `dot ${dot.state} / row ${row.state}`);
    assert.equal(dot.state === 'warn', row.state === 'warn', `dot ${dot.state} / row ${row.state}`);
    assert.equal(dot.label === 'Team sync: needs a look', row.state === 'warn');
  });
}

test('the old disagreement: an update waiting for a choice is held, not "not working"', () => {
  const dot = SA.syncDotFrom(OLD_DISAGREEMENT.state);
  assert.equal(dot.tone, 'held');
  assert.equal(dot.state, 'warn');
  assert.equal(dot.label, 'Team sync: needs a look');
  assert.equal(V.statusHeadlineTone(OLD_DISAGREEMENT.view()), 'held');
});

test('the dot count equals the number of cards Status draws', () => {
  const vm = SYNC_BAD.view();
  const dot = SA.syncDotFrom(SYNC_BAD.state);
  assert.ok(dot.count > 0);
  assert.equal(dot.count, V.statusCards(vm).length);
  // …and those are the cards really drawn with a warn/bad dot.
  const html = V.renderStatus(vm);
  const drawn = [...html.matchAll(/<section class="sta-card sta-notice sta-notice--(bad|warn)"[^>]*data-safety="1"/g)];
  assert.equal(drawn.length, dot.count);
});

// ── fix round 1: edition holds and problems are held too ─────────────────────
// The edition shape the dot and Status both receive (normalizeEditionStatus, as in
// tests/fix16-wire-ui-status.test.js readerRaw()).
const UUID_A = '11111111-2222-4333-8444-555555555555';
function readerEdition({ hold = null, partitions = {}, org = null } = {}) {
  return E.normalizeEditionStatus({
    role: 'reader',
    publisher: { state: 'idle', partitions: {}, pending: [] },
    receiver: { cursor: null, lastCheckAt: SENT, lastError: null, partitions: { ...partitions, ...(org ? { org } : {}) } },
    heartbeat: { state: 'ok', beats: 3 },
    writerLabel: 'Alec',
    demotionHold: hold,
  });
}
let E;
test.before(async () => { E = await import(url('adapters/edition-sync-adapter.js')); });
const RECV_OK = { state: 'ok', direction: 'receive', lastReceivedAt: SENT };
const lazy = (name, mk) => ({ name, get state() { return { sync: RECV_OK, edition: mk(), flags: null, crosscheck: null }; } });
const EDITION_HOLD = lazy('edition hold', () => readerEdition({ hold: { kind: 'demotion', partitions: ['artist:a1'], unknown: false } }));
const EDITION_PROBLEM = lazy('edition problem', () => readerEdition({ partitions: { [`artist:${UUID_A}`]: { localPartition: 'artist:a1', lastError: { code: 'E_EDITION_COLLISION' } } } }));
const EDITION_INFO = lazy('info-only edition notice', () => readerEdition({ org: { localPartition: 'org', localOnlyArtists: 2 } }));
const viewOf = (st) => ST.buildStatusVM({
  raw: rawStatus(), sync: st.sync, role: 'reader', nowMs: Date.now(), edition: st.edition, artists: ARTISTS,
  extraNotices: SA.safetyNoticesFrom({ edition: st.edition, flags: st.flags, crosscheck: st.crosscheck, artists: ARTISTS }),
  syncTone: SA.syncTone(st),
});
const drawnNeedsYou = (html) => [...html.matchAll(/<section class="sta-card sta-notice sta-notice--(bad|warn)"/g)].length;

for (const fx of [EDITION_HOLD, EDITION_PROBLEM]) {
  test(`${fx.name}: held on both sides, amber with amber, the count is the cards drawn`, () => {
    const st = fx.state;
    const vm = viewOf(st);
    const dot = SA.syncDotFrom(st);
    assert.equal(SA.syncTone(st), 'held');
    assert.equal(dot.tone, 'held');
    assert.equal(V.statusHeadlineTone(vm), 'held');
    assert.equal(dot.state, 'warn');
    assert.equal(dot.label, 'Team sync: needs a look');
    assert.equal(vm.rows.find((r) => r.key === 'sync').state, 'warn');
    assert.ok(dot.count > 0);
    assert.equal(dot.count, V.statusCards(vm).length);
    assert.equal(dot.count, drawnNeedsYou(V.renderStatus(vm)));
  });
}

test('an info-only edition notice leaves the dot and the row working', () => {
  const st = EDITION_INFO.state;
  const vm = viewOf(st);
  assert.ok(vm.notices.some((n) => n.key === 'local-only' && n.tone === 'info'), 'the info card is drawn');
  const dot = SA.syncDotFrom(st);
  assert.equal(dot.tone, 'ok');
  assert.equal(dot.state, 'ok');
  assert.equal(vm.rows.find((r) => r.key === 'sync').state, 'ok');
  assert.equal(V.statusCards(vm).length, 0);
});

// WELCOME_ROUTE: app.js boot sets `state.route = 'onboarding'` when
// loadWelcomeGate(state.workspace) answers true (beside state.welcomeFlow = newWelcomeFlow()).
const WELCOME_ROUTE = 'onboarding';
const renderSidebar = ({ route }) => {
  const html = SH.renderShell({
    workspace: { artists: [{ id: 'a1', name: 'Elias', postCount: 1 }], user: { name: 'You' } },
    route, activeArtistId: 'a1', bodyHtml: '<p>b</p>', themeMode: 'light', theme: {}, notice: null, activity: null,
  });
  return html.slice(html.indexOf('<aside id="sidebar"'), html.indexOf('</aside>') + 8);
};

test('the welcome landing marks Today as the current sidebar row', () => {
  assert.match(renderSidebar({ route: WELCOME_ROUTE }), /aria-current="page"[^>]*>\s*(<[^>]+>\s*)*Today/);
});
