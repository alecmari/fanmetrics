'use strict';

// fix16 status-ux revision 3: the second critic's findings as permanent tests.
// C1b date-only data days are never "captured" and never lag, per-platform grouping,
// C3b only edition evidence marks a sender, C2b publish on a role-off Mac, U1 the
// update note follows the updater snapshot (+ 404 wording), roster lag names the artist.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const NOW = Date.parse('2026-09-28T09:00:00Z');
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();

let A; let ST; let WS; let UC;
test.before(async () => {
  A = await import(R('adapters/edition-sync-adapter.js'));
  ST = await import(R('adapters/status-adapter.js'));
  WS = await import(R('screens/settings/workspace.js'));
  UC = await import(R('adapters/update-check-result.js'));
});
test.after(() => { delete globalThis.window; });

function status({ role = 'reader', hb = 'ok', parts = {}, publisher = {} } = {}) {
  return A.normalizeEditionStatus({
    role, publisher,
    receiver: { lastCheckAt: ago(5 * MIN), partitions: parts },
    heartbeat: { state: hb, at: ago(MIN), beats: 1 },
  });
}
const part = (asOf, extra = {}) => ({ localPartition: 'artist:a', appliedSeq: 1, asOf, appliedAt: ago(10 * MIN), ...extra });

// The real fixture's key mix: apple = capture time, applemusic = date of Apple's data, 2 days older.
const FIXTURE_ASOF = {
  apple: '2026-09-21T18:25:00Z', applemusic: '2026-09-19',
  instagram: '2026-09-27T10:00:00Z', instagram_2: '2026-09-27T10:05:00Z',
  tiktok: '2026-09-27T11:00:00Z', youtube: '2026-09-27T12:00:00Z', youtube_2: '2026-09-27T12:05:00Z',
  facebook: '2026-09-27T13:00:00Z', facebook_2: '2026-09-27T13:05:00Z', spotify: '2026-09-27T09:00:00Z',
};

test('C1b: a date-only data day trailing the capture never raises "lagging" and is never called captured', () => {
  const st = status({ parts: { 'artist:1': part(FIXTURE_ASOF), 'artist:2': part(FIXTURE_ASOF) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'ok');
  assert.equal(A.statusSyncFrom(st, { now: NOW }).state, 'ok');
  assert.doesNotMatch(f.lead + f.tail, /last captured/);
});

test('C1b: one row per platform; apple + applemusic merge, second accounts stay distinct', () => {
  const st = status({ parts: { 'artist:1': part(FIXTURE_ASOF) } });
  const labels = A.perSourceAsOf(st, { now: NOW }).map((s) => s.label);
  assert.equal(labels.filter((l) => l === 'Apple Music').length, 1);
  assert.equal(new Set(labels).size, labels.length, 'no repeated tooltip label');
  assert.ok(labels.includes('Instagram') && labels.includes('Instagram (account 2)'));
  const apple = A.perSourceAsOf(st, { now: NOW }).find((s) => s.label === 'Apple Music');
  assert.equal(apple.at, '2026-09-21T18:25:00Z', 'the real capture time beats the older data day');
});

test('C1b: a platform with ONLY a date-only key reads "data through", not a capture', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: ago(DAY), applemusic: '2026-09-10' }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'ok');
  const apple = f.sources.find((s) => s.label === 'Apple Music');
  assert.match(apple.when, /^data through /);
});

test('C1b: a truly stalled timestamp source still lags', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: ago(DAY), apple: ago(20 * DAY), applemusic: '2026-09-27' }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'lagging');
  assert.deepEqual(f.laggingSources, ['Apple Music']);
});

test('C1b excellence: a roster-wide lag names the stale artist', () => {
  const st = status({ parts: {
    'artist:1': part({ spotify: ago(DAY) }),
    'artist:2': part({ spotify: ago(20 * DAY) }, { localPartition: 'artist:2' }),
  } });
  const f = A.deriveFreshness(st, { now: NOW, artistNames: { 1: 'Elias Thorne', 2: 'Delia Marsh' } });
  assert.equal(f.state, 'lagging');
  assert.match(f.lead, /^Spotify for Delia Marsh last captured/);
});

test('C3b: collect-role evidence no longer hides the strip; a remembered edition writer does', () => {
  const st = status({ role: 'off', hb: 'paused', parts: { 'artist:1': part({ spotify: ago(DAY) }) } });
  assert.equal(A.deriveFreshness(st, { now: NOW }).show, true);
  assert.equal(A.deriveFreshness(st, { now: NOW, lastConfirmedRole: 'writer' }).show, false);
  // app.js must feed only edition-service evidence
  const src = require('fs').readFileSync(path.resolve(__dirname, '..', 'renderer/social/app.js'), 'utf8');
  assert.doesNotMatch(src, /lastConfirmedRole:\s*remembered/);
  assert.match(src, /_editionLastSeenRole = state\.editionRole/);
});

test('C2b: publish on a role-off Mac does not claim it is not the capture Mac', async () => {
  const offStatus = { role: 'off', publisher: { lastPublishAt: ago(2 * 60 * MIN) }, heartbeat: { state: 'paused' } };
  globalThis.window = { api: { sync: {
    publishNow: async () => ({ status: 'skipped', reason: 'not_writer' }),
    editionStatus: async () => offStatus,
  } } };
  const r = await ST.runStatusFix('edition-publish');
  assert.equal(r.ok, false);
  assert.match(r.message, /hasn’t confirmed this Mac yet/);
  assert.doesNotMatch(r.message, /Only the owner’s Mac publishes/);
  // a confirmed reader still gets the real answer
  globalThis.window.api.sync.editionStatus = async () => ({ role: 'reader' });
  const r2 = await ST.runStatusFix('edition-publish');
  assert.match(r2.message, /Only the owner’s Mac publishes/);
});

test('U1: the Updates note follows the updater snapshot; a later good check clears it', () => {
  const stale = { updateCheckOutcome: { ok: false, tone: 'error', message: 'The update token was refused. Paste a new one in Settings.' } };
  assert.match(WS.renderSettingsWorkspace({}, stale), /data-update-check-note/);
  const healed = { ...stale, updaterStatus: { state: 'checked', mode: 'private-auto-manual' } };
  assert.doesNotMatch(WS.renderSettingsWorkspace({}, healed), /data-update-check-note/);
  const broke = { updaterStatus: { state: 'error', mode: 'private-auto-manual', message: '401 Unauthorized' } };
  assert.match(WS.renderSettingsWorkspace({}, broke), /update token was refused/);
});

test('U1: a 404 from the private feed says the token may not see the repo', () => {
  const d = UC.describeUpdateCheck({ ok: false, checked: true, state: 'error', code: 'UPDATE_CHECK_FAILED', message: 'HTTP 404 Not Found' });
  assert.equal(d.ok, false);
  assert.match(d.message, /may not be able to see the release repo/);
  assert.match(UC.describeUpdateCheck({ ok: false, state: 'error', message: '401' }).message, /refused/);
});
