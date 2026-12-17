'use strict';

// fix16 status-ux: the freshness strip and the Status "Team sync" row tell the
// truth. roles-welcome-r1-1 (stalest, not freshest), r2-7 (future / date-only /
// unparseable as_of), r1-3 ("not set up" vs asleep / offline / signed out).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const NOW = Date.parse('2026-09-30T12:00:00Z');
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();

let A; let S; let ST;
test.before(async () => {
  A = await import(R('adapters/edition-sync-adapter.js'));
  S = await import(R('components/freshness-strip.js'));
  ST = await import(R('adapters/status-adapter.js'));
});

function status({ role = 'reader', hb = 'ok', parts = {}, lastCheckAt = ago(5 * MIN) } = {}) {
  return A.normalizeEditionStatus({
    role,
    publisher: {},
    receiver: { lastCheckAt, partitions: parts },
    heartbeat: { state: hb, at: ago(MIN), beats: 1 },
  });
}
const part = (asOf, extra = {}) => ({ localPartition: 'artist:a', appliedSeq: 1, asOf, appliedAt: ago(10 * MIN), ...extra });

test('r1-1: a dead source in one artist partition is flagged even when another artist is fresh', () => {
  const st = status({ parts: {
    'artist:1': part({ spotify: ago(DAY), tiktok: ago(DAY) }),
    'artist:2': part({ spotify: ago(40 * DAY), tiktok: ago(DAY) }),
  } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'lagging');
  assert.equal(f.tone, 'warn');
  assert.match(f.lead, /Spotify/);
  // the per-source tooltip lists the OLDEST time (the stalest artist), not the freshest
  const sp = A.perSourceAsOf(st, { now: NOW }).find((s) => s.key === 'spotify');
  assert.equal(sp.at, ago(40 * DAY));
  // the writer-liveness figure stays the newest capture
  assert.equal(A.newestCaptureAt(st, { now: NOW }), ago(DAY));
  assert.match(S.renderFreshnessStrip(f), /data-tone="warn"/);
});

test('r1-1: all sources fresh stays ok', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: ago(DAY), tiktok: ago(2 * DAY) }) } });
  assert.equal(A.deriveFreshness(st, { now: NOW }).state, 'ok');
});

test('r2-7: a future as_of is clamped to when this Mac applied it, and flagged', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: new Date(NOW + 400 * DAY).toISOString() }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.clamped, true);
  assert.equal(A.newestCaptureAt(st, { now: NOW }), ago(10 * MIN));
  assert.match(f.tail, /ahead of this Mac’s clock/);
});

test('r2-7: a date-only as_of prints a calendar day with no invented time or timezone shift', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: '2026-09-29' }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.figure, 'Tue 29 Sep');
  assert.equal(A.fmtDay('2026-09-29'), '29 Sep');
});

test('r2-7: applied data with no readable as_of is "received", never "waiting for the first data"', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: 'not a date' }), org: part({}) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'received');
  assert.doesNotMatch(f.lead, /Waiting/);
  const none = A.deriveFreshness(status({ parts: {} }), { now: NOW });
  assert.equal(none.state, 'waiting');
});

test('r1-3: role unknown + relay asleep / offline / refused / signed out is NOT "not set up"', () => {
  const cases = { paused: /asleep/, offline: /reach/, not_member: /no longer on the team/, signed_out: /Signed out/ };
  for (const [hb, re] of Object.entries(cases)) {
    const st = status({ role: 'off', hb });
    const f = A.deriveFreshness(st, { now: NOW });
    assert.equal(f.show, true, hb);
    assert.match(f.lead, re, hb);
    const row = A.statusSyncFrom(st, { now: NOW });
    assert.notEqual(row.state, 'not_set_up', hb);
  }
});

test('r1-3: genuinely idle role-off (sync never started) is still "not set up", strip hidden', () => {
  const st = status({ role: 'off', hb: 'idle' });
  assert.equal(A.deriveFreshness(st, { now: NOW }).show, false);
  assert.equal(A.statusSyncFrom(st, { now: NOW }).state, 'not_set_up');
});

test('r1-3: a writer Mac never shows the strip', () => {
  assert.equal(A.deriveFreshness(status({ role: 'writer', hb: 'paused' }), { now: NOW }).show, false);
});
