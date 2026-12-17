'use strict';

// Release 18 lane H1: electron/v2/sync/health-reporter.js — this Mac's sharing
// health on the fake relay (0015 device_health_report / client_errors_report):
//   - the report carries the allow-listed keys only: counters, codes, times,
//     version, role (never a metric value, never free text);
//   - error_counts aggregates the sync journal over 24 h;
//   - posted on an ok heartbeat; a rising shrink / verify / hold counter posts
//     at most every 30 minutes; E_HEALTH_THROTTLED backs off;
//   - client_errors_report: new codes only, aggregated, <= 50 entries, no text;
//   - signed out or standing 'off': nothing is posted; never throws.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createSyncJournal } = require('../electron/v2/sync/sync-journal');
const hr = require('../electron/v2/sync/health-reporter');
const wiring = require('../electron/v2/sync/safety-wiring');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'health-reporter-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* ignore */ } });
let n = 0;
const dirOf = () => { n += 1; const d = path.join(BASE, `u${n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const MIN = 60 * 1000;

function world({ role = 'reader', signedIn = true } = {}) {
  const orgId = crypto.randomUUID();
  const install = crypto.randomUUID();
  const deviceId = crypto.randomUUID();
  const artist = crypto.randomUUID();
  const relay = createFakeEditionRelay({ orgId, devices: { [install]: { id: deviceId, publicKey: 'k', writer: role === 'writer', label: 'Mac mini' } } });
  const ud = dirOf();
  let t = Date.parse('2026-10-27T12:00:00.000Z');
  relay.clock = t;
  const clock = { now: () => t, advance: (ms) => { t += ms; relay.clock = t; } };
  const journal = createSyncJournal({ userDataDir: ud, now: () => new Date(t) });
  const st = {
    role,
    publisher: { partitions: {}, shrinkWarnings: {} },
    receiver: { lastCheckAt: new Date(t).toISOString(), lastError: null, partitions: { [`artist:${artist}`]: { localPartition: 'artist:acct-1', appliedSeq: 3 } } },
    shrinkBlocks: [], shrinkWarnings: [], verifyFailures: [], demotionHold: null,
  };
  const service = { status: () => JSON.parse(JSON.stringify(st)) };
  const id = { signedIn, orgId, installId: install };
  const rep = hr.createHealthReporter({
    relay, getIdentity: async () => id, service, journal, userDataDir: ud, appVersion: '1.8.5', now: clock.now,
    flagsSeenAt: () => new Date(t).toISOString(), timers: { setInterval: () => ({ unref() {} }), clearInterval() {} },
  });
  return { relay, rep, st, journal, clock, id, deviceId, artist, ud };
}
const healthCalls = (relay) => relay.calls.filter((c) => c === 'rpc:device_health_report').length;

test('the report holds the allow-listed keys only; error_counts is the journal over 24 h', async () => {
  const w = world();
  w.journal.record({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: 'artist:acct-1', seq: 3, message: 'secret detail about streams 12345' });
  w.journal.record({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: 'artist:acct-1', seq: 4 });
  w.journal.record({ kind: 'pre-apply', code: 'E_SNAPSHOT_SKIPPED' });
  w.journal.record({ kind: 'apply', code: null });
  w.st.verifyFailures = [{ serverKey: 'k', seq: 3 }];
  w.st.shrinkWarnings = [{ partition: 'artist:acct-1' }];
  w.st.shrinkBlocks = [{ partition: 'artist:acct-1' }, { partition: 'org', kept: '2026' }];
  w.st.demotionHold = { kind: 'rejoin' };
  w.st.publisher.partitions = { org: { committedAt: '2026-10-27T11:00:00.000Z' } };
  const report = w.rep.buildReport();
  assert.deepEqual(Object.keys(report).sort(), [...hr.REPORT_KEYS].sort());
  assert.deepEqual(report.error_counts, { E_EDITION_VERIFY: 2, E_SNAPSHOT_SKIPPED: 1 });
  assert.equal(report.verify_failures, 1);
  assert.equal(report.shrink_warnings, 1);
  assert.equal(report.shrink_blocks, 1, 'a block the person chose to keep is not counted');
  assert.equal(report.hold_kind, 'rejoin');
  assert.equal(report.role, 'reader');
  assert.equal(report.app_version, '1.8.5');
  assert.equal(report.last_publish_ok_at, '2026-10-27T11:00:00.000Z');
  assert.equal(JSON.stringify(report).includes('secret'), false, 'no journal text');
  // A day later the old codes are gone.
  w.clock.advance(25 * 60 * MIN);
  assert.deepEqual(w.rep.buildReport().error_counts, {});
  // The server accepts it as is (allow-listed keys and shapes).
  w.clock.advance(-25 * 60 * MIN);
  const r = await w.rep.postReport('heartbeat');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(w.relay.safety.health.get(w.deviceId).verify_failures, 1);
});

test('heartbeat posts; throttled by the server -> backs off; a rising counter posts at most every 30 min', async () => {
  const w = world();
  assert.equal((await w.rep.onHeartbeat({ state: 'offline' })).skipped, 'beat');
  assert.equal(healthCalls(w.relay), 0);
  const a = await w.rep.onHeartbeat({ state: 'ok' });
  assert.equal(a.report.ok, true);
  assert.equal(healthCalls(w.relay), 1);
  // A second beat 2 minutes later: the server's 10 minute window refuses; the reporter backs off.
  w.clock.advance(2 * MIN);
  const b = await w.rep.onHeartbeat({ state: 'ok' });
  assert.equal(b.report.code, 'E_HEALTH_THROTTLED');
  w.clock.advance(1 * MIN);
  const c = await w.rep.onHeartbeat({ state: 'ok' });
  assert.equal(c.report.skipped, 'backoff');
  assert.equal(healthCalls(w.relay), 2, 'the backoff sends nothing');
  // Nothing new: the event check stays quiet.
  assert.equal((await w.rep.checkEvents()).skipped, 'no_event');
  // A verify failure: posted at once (the server takes an event inside its window).
  w.st.verifyFailures = [{ serverKey: 'k', seq: 9 }];
  w.clock.advance(1 * MIN);
  assert.ok(w.rep.state().backoffUntil > w.clock.now(), 'still inside the throttle backoff');
  const ev = await w.rep.checkEvents(); // the server takes an event inside its window
  assert.equal(ev.ok, true, JSON.stringify(ev));
  assert.equal(w.relay.safety.health.get(w.deviceId).verify_failures, 1);
  // Another rise 5 minutes later waits for the 30 minute spacing.
  w.st.verifyFailures.push({ serverKey: 'k2', seq: 1 });
  w.clock.advance(5 * MIN);
  assert.equal((await w.rep.checkEvents()).skipped, 'recent');
  w.clock.advance(26 * MIN);
  assert.equal((await w.rep.checkEvents()).ok, true);
  assert.equal(w.relay.safety.health.get(w.deviceId).verify_failures, 2);
});

test('client_errors_report: new codes only, aggregated by code and server partition, no text', async () => {
  const w = world();
  for (let i = 0; i < 3; i += 1) w.journal.record({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: 'artist:acct-1', seq: 3 + i, message: 'never sent' });
  w.journal.record({ kind: 'shrink', code: 'E_EDITION_SHRINK', partition: 'artist:unknown-local' });
  w.journal.record({ kind: 'apply', code: null });
  const r = await w.rep.postErrors();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sent, 2);
  const rows = [...w.relay.safety.errors.values()];
  const v = rows.find((x) => x.code === 'E_EDITION_VERIFY');
  assert.equal(v.partition_key, `artist:${w.artist}`, 'the local partition is named by its server key');
  assert.equal(v.count, 3);
  assert.equal(v.seq, 5);
  assert.equal(rows.find((x) => x.code === 'E_EDITION_SHRINK').partition_key, '', 'an unmappable partition is left out');
  // Nothing new since: nothing sent.
  w.clock.advance(MIN);
  assert.equal((await w.rep.postErrors()).sent, 0);
  // At most 50 entries.
  const many = [];
  for (let i = 0; i < 80; i += 1) many.push({ code: `E_X_${i}`, at: new Date(w.clock.now() + 1000).toISOString(), partition: null, seq: null });
  assert.equal(hr.errorEntriesOf(many, new Date(w.clock.now()).toISOString(), new Map()).entries.length, 50);
});

test('signed out or standing off: nothing is posted', async () => {
  const out = world({ signedIn: false });
  assert.equal((await out.rep.postReport('heartbeat')).skipped, 'signed_out');
  assert.equal((await out.rep.postErrors()).skipped, 'signed_out');
  const off = world({ role: 'off' });
  assert.equal((await off.rep.onHeartbeat({ state: 'ok' })).report.skipped, 'off');
  assert.equal(healthCalls(out.relay) + healthCalls(off.relay), 0);
  assert.equal(off.relay.calls.filter((c) => c.startsWith('rpc:client_errors')).length, 0);
});

test('never throws: a status or relay that throws answers a typed result', async () => {
  const rep = hr.createHealthReporter({
    relay: { rpc: async () => { throw new Error('boom'); } },
    getIdentity: async () => ({ signedIn: true, orgId: crypto.randomUUID(), installId: crypto.randomUUID() }),
    service: { status: () => ({ role: 'reader' }) },
    timers: { setInterval: () => ({ unref() {} }), clearInterval() {} },
  });
  const r = await rep.postReport('heartbeat');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_HEALTH_POST');
  const bad = hr.createHealthReporter({ service: { status: () => { throw new Error('x'); } }, getIdentity: async () => { throw new Error('y'); } });
  assert.equal((await bad.onHeartbeat({ state: 'ok' })).ok, true);
  assert.equal((await bad.checkEvents()).ok, true);
});

test('safety-wiring: a beat reaches the reporter (and the daily cross-check) through the late-bound seam', async () => {
  const w = world();
  const h = wiring.attach({ relay: w.relay, getIdentity: async () => w.id, service: { status: () => JSON.parse(JSON.stringify(w.st)) }, userDataDir: w.ud, appVersion: '1.8.5', autoStart: false,
    now: w.clock.now, runCrosscheckWorker: async () => ({ ok: true, threadId: 1, rows: [] }), dbPath: path.join(w.ud, 'none.db') });
  try {
    wiring.onHeartbeat({ state: 'ok' });
    for (let i = 0; i < 50 && healthCalls(w.relay) === 0; i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.equal(healthCalls(w.relay), 1);
    for (let i = 0; i < 50 && !w.relay.calls.includes('rpc:sync_crosscheck'); i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.ok(w.relay.calls.includes('rpc:sync_counts_report'));
    assert.ok(w.relay.calls.includes('rpc:sync_crosscheck'));
  } finally { h.detach(); }
  wiring.onHeartbeat({ state: 'ok' }); // nothing attached: harmless
});
