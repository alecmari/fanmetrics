'use strict';

// PLAN-TEAM-SYNC U5: electron/team/capture-lease.js (main-process lease manager).
// Pins 4 (client part), 8 and 9 of §6, plus the owner rulings in R5: 60 s beat
// on its own timer, transient errors never stop the loop, powerSaveBlocker on
// every end path, idle 4:00/5:00, cap 39:00/40:00, commit-in-flight deferral,
// per-SERVICE-per-org lock, offline = no lease, release on finish and on quit.
//
// Fake timers + a fake relay that runs 0012's lease rules on the SERVER clock
// (the fake wall clock). No Electron, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createCaptureLeaseManager, attachQuitRelease, leaseCodeOf, LEASE_CODES,
} = require('../electron/team/capture-lease');

const SEC = 1000;
const MIN = 60 * SEC;

// ------------------------------------------------------------------ fake time
function makeTime() {
  let wall = Date.UTC(2026, 9, 19, 10, 0, 0);
  let mono = 1000;
  let seq = 0;
  const queue = new Map();
  const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); };
  const add = (fn, ms, interval) => {
    seq += 1;
    queue.set(seq, { id: seq, at: mono + Math.max(0, ms), fn, interval: interval ? Math.max(1, ms) : 0 });
    return seq;
  };
  const timers = {
    setTimeout: (fn, ms) => add(fn, ms, false),
    clearTimeout: (id) => { queue.delete(id); },
    setInterval: (fn, ms) => add(fn, ms, true),
    clearInterval: (id) => { queue.delete(id); },
  };
  const t = {
    timers,
    clock: { now: () => wall, monotonic: () => mono },
    get wall() { return wall; },
    get mono() { return mono; },
    flush,
    pending: () => queue.size,
    async advance(ms) {
      const target = mono + ms;
      await flush();
      for (;;) {
        let next = null;
        for (const e of queue.values()) if (e.at <= target && (!next || e.at < next.at || (e.at === next.at && e.id < next.id))) next = e;
        if (!next) break;
        wall += next.at - mono;
        mono = next.at;
        if (next.interval) next.at += next.interval; else queue.delete(next.id);
        next.fn();
        await flush();
      }
      wall += target - mono;
      mono = target;
      await flush();
    },
    // macOS sleep: the wall clock moves, the monotonic clock and timers do not.
    sleep(ms) { wall += ms; },
  };
  return t;
}

// ------------------------------------------------------------------ fake relay
function refusal(token, detail) {
  // What edition-relay hands back for a 0012 refusal: E_RELAY_HTTP with the
  // server token in the message (classifyHttpFailure only lifts E_EDITION_*).
  const err = new Error(`relay answered HTTP 400: {"message":"capture lease refused: ${token} -- ${detail || ''}"}`);
  err.code = 'E_RELAY_HTTP';
  err.status = 400;
  return err;
}
function offlineError() { const e = new Error('relay unreachable: fetch failed'); e.code = 'E_RELAY_OFFLINE'; return e; }

function makeRelay(time) {
  const rows = new Map();
  const log = [];
  const heads = new Map();
  const calls = [];
  const users = { 'install-A': 'Alec', 'install-B': 'Zoe', 'install-C': 'Kim' };
  const artists = { 'artist-mel': 'Elias', 'artist-delia': 'Delia' };
  let ids = 0;
  const relay = {
    offline: false,
    stalled: false,
    stallQueue: [],
    failHeartbeat: null,
    calls,
    log,
    heads,
    rows,
    serverNow: () => time.wall,
    live(row) {
      const now = time.wall;
      return !!row && row.state === 'live' && now - row.lastBeatAt < 5 * MIN && now < row.hardExpiresAt;
    },
    expireLazily(row) {
      if (row && row.state === 'live' && !relay.live(row)) {
        row.state = 'expired';
        log.push({ leaseId: row.leaseId, service: row.service, end: time.wall - row.lastBeatAt >= 5 * MIN ? 'no_heartbeat' : 'hard_cap', committed: row.committed.slice() });
      }
    },
    forceExpire(org, service) {
      const row = rows.get(`${org}:${service}`);
      if (row && row.state === 'live') { row.state = 'expired'; log.push({ leaseId: row.leaseId, service, end: 'force_expired', committed: row.committed.slice() }); }
    },
    unstall() {
      relay.stalled = false;
      const q = relay.stallQueue.splice(0);
      for (const { name, params, resolve, reject } of q) {
        try { resolve(relay._handle(name, params)); } catch (e) { reject(e); }
      }
    },
    async rpc(name, params) {
      calls.push({ name, params, at: time.wall });
      if (relay.offline) throw offlineError();
      if (relay.stalled) return new Promise((resolve, reject) => relay.stallQueue.push({ name, params, resolve, reject }));
      if (name === 'capture_lease_heartbeat' && relay.failHeartbeat) throw relay.failHeartbeat();
      return relay._handle(name, params);
    },
    _handle(name, p) {
      const now = time.wall;
      if (name === 'capture_lease_acquire') {
        const key = `${p.p_org_id}:${p.p_service}`;
        let row = rows.get(key);
        if (!row) { row = { org: p.p_org_id, service: p.p_service, fence: 0, state: 'idle', committed: [] }; rows.set(key, row); }
        relay.expireLazily(row);
        if (relay.live(row)) throw refusal('E_LEASE_HELD', `${users[row.install]} holds ${p.p_service}`);
        ids += 1;
        Object.assign(row, {
          fence: row.fence + 1, leaseId: `lease-${ids}`, state: 'live', install: p.p_install_id,
          artist: p.p_artist_id, acquiredAt: now, lastBeatAt: now, hardExpiresAt: now + 45 * MIN, committed: [],
        });
        return { lease_id: row.leaseId, fence: row.fence, hard_expires_at: new Date(row.hardExpiresAt).toISOString(), server_now: new Date(now).toISOString(), head_seq: 0, head_sha256: null };
      }
      if (name === 'capture_lease_heartbeat') {
        const row = [...rows.values()].find((r) => r.leaseId === p.p_lease_id && r.org === p.p_org_id);
        if (row) relay.expireLazily(row);
        if (!row || (p.p_fence != null && row.fence !== p.p_fence)) throw refusal('E_LEASE_LOST', 'superseded: lease is not the current lease');
        if (row.install !== p.p_install_id) throw refusal('E_LEASE_NOT_HOLDER', 'not held by this install');
        if (relay.revoked && relay.revoked.has(p.p_install_id)) throw refusal('E_LEASE_NOT_PERMITTED', 'may not capture');
        if (!relay.live(row)) throw refusal('E_LEASE_LOST', 'no_heartbeat: lease is no longer live');
        if (now >= row.acquiredAt + 40 * MIN) throw refusal('E_LEASE_CAP', 'reached the 40 minute cap');
        row.lastBeatAt = Math.min(now, row.hardExpiresAt);
        return { ok: true, lease_id: row.leaseId, fence: row.fence, server_now: new Date(now).toISOString() };
      }
      if (name === 'capture_lease_release') {
        const row = [...rows.values()].find((r) => r.leaseId === p.p_lease_id && r.org === p.p_org_id);
        if (row) relay.expireLazily(row);
        if (!row || row.state !== 'live') return { already: true };
        if (row.install !== p.p_install_id) throw refusal('E_LEASE_LOST', 'not the holder');
        row.state = 'released';
        log.push({ leaseId: row.leaseId, service: row.service, end: p.p_reason, committed: row.committed.slice(), user: users[row.install], artist: artists[row.artist], endedAt: now });
        return { ok: true };
      }
      if (name === 'capture_leases_status') {
        return [...rows.values()].filter((r) => r.org === p.p_org_id).map((r) => {
          const live = relay.live(r); // STABLE: no write
          const last = [...log].reverse().find((l) => l.service === r.service && l.committed.length > 0);
          return {
            service: r.service,
            held: live,
            holder_name: live ? users[r.install] : null,
            holder_device_label: live ? `${users[r.install]}'s Mac` : null,
            artist_name: live ? artists[r.artist] : null,
            acquired_at: live ? new Date(r.acquiredAt).toISOString() : null,
            last_beat_at: live ? new Date(r.lastBeatAt).toISOString() : null,
            last_run_name: last ? last.user : null,
            last_run_artist_name: last ? last.artist : null,
            last_run_ended_at: last ? new Date(last.endedAt).toISOString() : null,
          };
        });
      }
      if (name === 'service_edition_commit') {
        const key = `${p.p_org_id}:${p.p_service}`;
        const row = rows.get(key);
        if (row) relay.expireLazily(row);
        if (!row || !relay.live(row) && now >= row.hardExpiresAt) throw refusal('E_LEASE_LOST', 'hard_cap');
        if (!relay.live(row) || row.leaseId !== p.p_lease_id || row.fence !== p.p_fence || row.install !== p.p_install_id || row.artist !== p.p_artist_id) {
          throw refusal('E_LEASE_LOST', 'fence');
        }
        const pk = `${p.p_artist_id}:${p.p_service}`;
        const head = heads.get(pk) || 0;
        if (p.p_base_seq !== head) throw refusal('E_SERVICE_BASE_STALE', `head ${head}`);
        heads.set(pk, head + 1);
        row.committed.push(head + 1);
        return { ok: true, seq: head + 1 };
      }
      throw new Error(`fake relay: unknown rpc ${name}`);
    },
  };
  return relay;
}

function makeBlocker() {
  let next = 100;
  const live = new Set();
  return {
    started: [],
    stopped: [],
    live,
    start(type) { next += 1; this.started.push({ id: next, type }); live.add(next); return next; },
    stop(id) { this.stopped.push(id); live.delete(id); },
  };
}

function makeManager(time, relay, { installId = 'install-A', orgId = 'org-1', signedIn = true, config } = {}) {
  const blocker = makeBlocker();
  const events = [];
  const mgr = createCaptureLeaseManager({
    relay,
    getContext: async () => ({ signedIn, orgId, installId }),
    clock: time.clock,
    timers: time.timers,
    powerSaveBlocker: blocker,
    log: { info: () => {}, warn: () => {} },
    config,
  });
  for (const ev of ['lost', 'idle_warning', 'idle_cleared', 'cap_warning', 'ending', 'released', 'connection_warning', 'connection_restored']) {
    mgr.on(ev, (p) => events.push({ ev, ...(p || {}), at: time.mono }));
  }
  return { mgr, blocker, events, installId, orgId };
}

// A commit body the capture flow would run: service_edition_commit with the
// lease's id + fence.
function commitVia(relay, installId, orgId, baseSeq, gate) {
  return async ({ service, artistId, leaseId, fence }) => {
    if (gate) await gate;
    return relay.rpc('service_edition_commit', {
      p_org_id: orgId, p_install_id: installId, p_service: service, p_artist_id: artistId,
      p_lease_id: leaseId, p_fence: fence, p_base_seq: baseSeq, p_seq: baseSeq + 1,
    });
  };
}

function deferred() { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; }
const beats = (relay) => relay.calls.filter((c) => c.name === 'capture_lease_heartbeat');
const releases = (relay) => relay.calls.filter((c) => c.name === 'capture_lease_release');

// ------------------------------------------------------------------ tests

test('acquire holds the blocker and beats every 60 s on its own timer (first beat at 60 s)', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker } = makeManager(time, relay);
  const r = await mgr.acquire({ service: 'spotify', artistId: 'artist-mel', accountId: 7 });
  assert.equal(r.ok, true);
  assert.equal(r.lease.fence, 1);
  assert.deepEqual(blocker.started.map((s) => s.type), ['prevent-app-suspension']);
  assert.equal(blocker.live.size, 1);
  await time.advance(59 * SEC);
  assert.equal(beats(relay).length, 0);
  await time.advance(1 * SEC);
  assert.equal(beats(relay).length, 1);
  for (let i = 0; i < 4; i += 1) { mgr.activity(); await time.advance(MIN); }
  assert.equal(beats(relay).length, 5);
  const cur = mgr.current();
  assert.equal(cur.service, 'spotify');
  assert.equal(cur.accountId, 7);
  assert.equal(cur.lastOkBeatAt, time.wall); // the 5:00 beat was just sent
  await mgr.release();
});

test('pings continue through a 3-min relay stall; the lease survives and recovers', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker, events } = makeManager(time, relay);
  await mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  await time.advance(MIN); // OK beat at 1:00
  assert.equal(beats(relay).length, 1);
  relay.stalled = true;
  for (let i = 0; i < 6; i += 1) { await time.advance(30 * SEC); mgr.activity(); } // 3 min of stall
  const during = beats(relay).length - 1;
  assert.ok(during >= 3, `expected the loop to keep pinging during the stall, got ${during}`);
  assert.ok(mgr.current(), 'lease must still be live after a 3-min stall');
  assert.equal(events.filter((e) => e.ev === 'lost').length, 0);
  assert.equal(blocker.live.size, 1);
  relay.unstall();
  await time.flush();
  mgr.activity();
  await time.advance(MIN);
  assert.ok(mgr.current());
  assert.ok(time.wall - mgr.current().lastOkBeatAt <= MIN, 'an OK beat landed after the stall');
  await mgr.release();
});

test('transient errors retry with backoff, never stop the loop; 5 min without an OK beat = lost (no_heartbeat), blocker stopped', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker, events } = makeManager(time, relay);
  await mgr.acquire({ service: 'apple', artistId: 'artist-mel' });
  relay.failHeartbeat = () => offlineError();
  await time.advance(MIN); // beat 1 fails
  assert.equal(beats(relay).length, 1);
  await time.advance(5 * SEC); // retry after 5 s
  assert.equal(beats(relay).length, 2);
  await time.advance(10 * SEC); // retry after 10 s
  assert.equal(beats(relay).length, 3);
  mgr.activity();
  await time.advance(3 * MIN - 15 * SEC);
  mgr.activity();
  assert.ok(events.some((e) => e.ev === 'connection_warning'), '4 min without an OK beat warns');
  assert.ok(beats(relay).length >= 7, 'the 60 s loop kept running alongside the retries');
  assert.equal(events.filter((e) => e.ev === 'lost').length, 0);
  await time.advance(MIN);
  const lost = events.filter((e) => e.ev === 'lost');
  assert.equal(lost.length, 1);
  assert.equal(lost[0].reason, 'no_heartbeat');
  assert.equal(lost[0].discardPartials, true);
  assert.equal(blocker.live.size, 0);
  assert.equal(mgr.current(), null);
  const n = beats(relay).length;
  await time.advance(5 * MIN);
  assert.equal(beats(relay).length, n, 'no beats after the run ended');
  assert.equal(time.pending(), 0, 'no timers left behind');
});

test('a connection blip clears its warning once a beat succeeds', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, events } = makeManager(time, relay);
  await mgr.acquire({ service: 'apple', artistId: 'artist-mel' });
  relay.failHeartbeat = () => offlineError();
  for (let i = 0; i < 4; i += 1) { await time.advance(MIN); mgr.activity(); }
  assert.ok(events.some((e) => e.ev === 'connection_warning'));
  relay.failHeartbeat = null;
  await time.advance(30 * SEC);
  assert.ok(events.some((e) => e.ev === 'connection_restored'));
  assert.ok(mgr.current());
  await mgr.release();
});

test('idle: warn at 4:00, activity resets, end at 5:00 releases with reason idle and stops the blocker', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker, events } = makeManager(time, relay);
  await mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  await time.advance(4 * MIN - SEC);
  assert.equal(events.filter((e) => e.ev === 'idle_warning').length, 0);
  await time.advance(SEC);
  assert.equal(events.filter((e) => e.ev === 'idle_warning').length, 1);
  assert.equal(mgr.current().idleWarning, true);
  mgr.activity(); // "Keep going"
  assert.equal(events.filter((e) => e.ev === 'idle_cleared').length, 1);
  await time.advance(4 * MIN + 59 * SEC);
  assert.ok(mgr.current(), 'activity reset the idle clock');
  assert.equal(events.filter((e) => e.ev === 'idle_warning').length, 2);
  await time.advance(SEC);
  await time.flush();
  const ending = events.filter((e) => e.ev === 'ending');
  assert.equal(ending.length, 1);
  assert.equal(ending[0].reason, 'idle');
  assert.equal(ending[0].discardPartials, true);
  assert.equal(releases(relay).at(-1).params.p_reason, 'idle');
  assert.equal(blocker.live.size, 0);
  assert.equal(mgr.current(), null);
  assert.equal(relay.log.at(-1).end, 'idle');
});

test('cap: warn at 39:00, end at 40:00 with reason cap', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker, events } = makeManager(time, relay);
  await mgr.acquire({ service: 'pandora', artistId: 'artist-delia' });
  for (let i = 0; i < 39; i += 1) { await time.advance(MIN); mgr.activity(); }
  assert.equal(events.filter((e) => e.ev === 'cap_warning').length, 1);
  assert.ok(mgr.current());
  await time.advance(MIN);
  assert.equal(events.find((e) => e.ev === 'ending').reason, 'cap');
  assert.equal(releases(relay).at(-1).params.p_reason, 'cap');
  assert.equal(blocker.live.size, 0);
});

test('cap defers during an in-flight commit: the commit lands, then the run ends; a new import after 40:00 is refused', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker, events, installId, orgId } = makeManager(time, relay);
  await mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  for (let i = 0; i < 39; i += 1) { await time.advance(MIN); mgr.activity(); }
  await time.advance(30 * SEC);
  const gate = deferred();
  const commit = mgr.runCommit(commitVia(relay, installId, orgId, 0, gate.p));
  await time.advance(2 * MIN); // 41:30, past the 40:00 cap
  assert.equal(events.filter((e) => e.ev === 'ending').length, 0, 'cap never fires mid-commit');
  assert.equal(releases(relay).length, 0);
  assert.equal(blocker.live.size, 1);
  assert.ok(mgr.current().committing);
  gate.resolve();
  const res = await commit;
  assert.equal(res.ok, true, 'commit inside the 45 min server grace lands');
  assert.equal(relay.heads.get('artist-mel:spotify'), 1);
  await time.advance(0);
  await time.flush();
  assert.equal(events.find((e) => e.ev === 'ending').reason, 'cap');
  assert.equal(releases(relay).at(-1).params.p_reason, 'cap');
  assert.deepEqual(relay.log.at(-1).committed, [1], 'the log has the seq');
  assert.equal(blocker.live.size, 0);
  const after = await mgr.runCommit(commitVia(relay, installId, orgId, 1));
  assert.equal(after.ok, false);
  assert.equal(relay.heads.get('artist-mel:spotify'), 1);
});

test('a new import attempted after 40:00 (timer not yet run) is refused with E_LEASE_CAP', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, installId, orgId } = makeManager(time, relay);
  await mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  for (let i = 0; i < 39; i += 1) { await time.advance(MIN); mgr.activity(); }
  time.sleep(61 * SEC); // wall moved, cap timer has not fired yet
  const res = await mgr.runCommit(commitVia(relay, installId, orgId, 0));
  assert.equal(res.ok, false);
  assert.equal(res.code, LEASE_CODES.CAP);
  assert.equal(relay.heads.get('artist-mel:spotify'), undefined);
});

test('idle defers during an in-flight commit, then ends the run', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, events, installId, orgId } = makeManager(time, relay);
  await mgr.acquire({ service: 'amazon', artistId: 'artist-mel' });
  await time.advance(3 * MIN);
  const gate = deferred();
  const commit = mgr.runCommit(commitVia(relay, installId, orgId, 0, gate.p));
  await time.advance(6 * MIN);
  assert.equal(events.filter((e) => e.ev === 'idle_warning' || e.ev === 'ending').length, 0, 'no idle events mid-commit');
  gate.resolve();
  assert.equal((await commit).ok, true);
  assert.ok(mgr.current(), 'Submit counted as activity');
  await time.advance(5 * MIN);
  assert.equal(events.find((e) => e.ev === 'ending').reason, 'idle');
  assert.deepEqual(relay.log.at(-1).committed, [1]);
});

test('pin 4 (client): a stale-resumed device with the old fence cannot commit and is told it lost the lease', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const A = makeManager(time, relay, { installId: 'install-A' });
  const B = makeManager(time, relay, { installId: 'install-B' });
  assert.equal((await A.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' })).lease.fence, 1);
  await time.advance(MIN);
  time.sleep(7 * MIN); // A's lid is closed; the server lease dies
  const b = await B.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  assert.equal(b.ok, true);
  assert.equal(b.lease.fence, 2);
  assert.equal((await B.mgr.runCommit(commitVia(relay, 'install-B', 'org-1', 0))).ok, true);
  // A wakes and tries to commit what it imported before sleeping.
  const a = await A.mgr.runCommit(commitVia(relay, 'install-A', 'org-1', 0));
  assert.equal(a.ok, false);
  assert.equal(a.code, LEASE_CODES.LOST);
  const lost = A.events.filter((e) => e.ev === 'lost');
  assert.equal(lost.length, 1);
  assert.equal(lost[0].discardPartials, true);
  assert.equal(A.blocker.live.size, 0);
  assert.equal(relay.heads.get('artist-mel:spotify'), 1, 'single N+1, nothing recorded twice');
  assert.deepEqual(relay.calls.filter((c) => c.name === 'service_edition_commit').map((c) => c.params.p_install_id), ['install-B']);
  assert.ok(B.mgr.current(), 'B keeps its lease');
  await B.mgr.release();
});

test('pin 4 (server fence): a device whose lease was replaced is refused by the server and its beat reports lost', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const A = makeManager(time, relay, { installId: 'install-A' });
  const B = makeManager(time, relay, { installId: 'install-B' });
  await A.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  relay.forceExpire('org-1', 'spotify');
  await B.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  // A's local clock still trusts the lease; the server's fence says no.
  const a = await A.mgr.runCommit(commitVia(relay, 'install-A', 'org-1', 0));
  assert.equal(a.ok, false);
  assert.equal(a.code, LEASE_CODES.LOST);
  assert.equal(A.events.filter((e) => e.ev === 'lost').length, 1);
  assert.equal(A.events.find((e) => e.ev === 'lost').reason, 'fence');
  assert.equal(relay.heads.get('artist-mel:spotify'), undefined);
  assert.equal(A.blocker.live.size, 0);
  // Beat path: a third device whose lease is replaced learns it on its next beat.
  await B.mgr.release();
  const C = makeManager(time, relay, { installId: 'install-C' });
  await C.mgr.acquire({ service: 'apple', artistId: 'artist-mel' });
  relay.forceExpire('org-1', 'apple');
  await time.advance(MIN);
  const lost = C.events.filter((e) => e.ev === 'lost');
  assert.equal(lost.length, 1);
  assert.equal(C.blocker.live.size, 0);
  assert.equal(C.mgr.current(), null);
});

test('pin 8: offline / paused / signed-out acquire is refused with E_LEASE_OFFLINE and starts nothing', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  relay.offline = true;
  const off = makeManager(time, relay);
  const r1 = await off.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'E_LEASE_OFFLINE');
  assert.equal(off.blocker.started.length, 0);
  assert.equal(off.mgr.current(), null);
  assert.equal(time.pending(), 0, 'no beat timer without a lease');

  relay.offline = false;
  const before = relay.calls.length;
  const out = makeManager(time, relay, { signedIn: false });
  const r2 = await out.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  assert.equal(r2.code, 'E_LEASE_OFFLINE');
  assert.equal(r2.reason, 'signed_out');
  assert.equal(relay.calls.length, before, 'no relay call when signed out');

  const noOrg = makeManager(time, relay, { orgId: null });
  assert.equal((await noOrg.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' })).code, 'E_LEASE_OFFLINE');

  const paused = createCaptureLeaseManager({
    relay: { rpc: async () => { const e = new Error('paused'); e.code = 'E_RELAY_PAUSED'; throw e; } },
    getContext: async () => ({ signedIn: true, orgId: 'org-1', installId: 'install-A' }),
    clock: time.clock, timers: time.timers, powerSaveBlocker: makeBlocker(),
  });
  const r3 = await paused.acquire({ service: 'spotify', artistId: 'artist-mel' });
  assert.equal(r3.code, 'E_LEASE_OFFLINE');
  assert.equal(r3.reason, 'paused');

  // A stalled relay on acquire is offline too, never a hang.
  relay.stalled = true;
  const slow = makeManager(time, relay);
  const p = slow.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  await time.advance(21 * SEC);
  assert.equal((await p).code, 'E_LEASE_OFFLINE');
  assert.equal(slow.blocker.started.length, 0);
});

test('lock key is per SERVICE per org: Spotify held for Elias blocks Spotify for Delia, not Apple or another org', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const A = makeManager(time, relay, { installId: 'install-A' });
  const B = makeManager(time, relay, { installId: 'install-B' });
  await A.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  const held = await B.mgr.acquire({ service: 'spotify', artistId: 'artist-delia' });
  assert.equal(held.ok, false);
  assert.equal(held.code, LEASE_CODES.HELD);
  assert.equal(held.holder.user, 'Alec');
  assert.equal(held.holder.artist, 'Elias');
  assert.ok(Number.isFinite(held.holder.startedAt));
  assert.equal((await B.mgr.acquire({ service: 'apple', artistId: 'artist-delia' })).ok, true);
  const other = makeManager(time, relay, { installId: 'install-C', orgId: 'org-2' });
  assert.equal((await other.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' })).ok, true);
  // one capture at a time on a device
  assert.equal((await A.mgr.acquire({ service: 'amazon', artistId: 'artist-mel' })).code, LEASE_CODES.BUSY);
  assert.equal((await A.mgr.acquire({ service: 'deezer', artistId: 'artist-mel' })).code, LEASE_CODES.INVALID);
});

test('release on normal finish: idempotent, waits for an in-flight commit, stops blocker, status shows the last run by anyone', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const A = makeManager(time, relay, { installId: 'install-A' });
  const B = makeManager(time, relay, { installId: 'install-B' });
  await A.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  let st = await B.mgr.refreshStatus();
  assert.equal(st.services.spotify.holder.user, 'Alec');
  assert.equal(st.services.spotify.holder.device, "Alec's Mac");
  assert.equal(st.services.spotify.holder.artist, 'Elias');
  assert.equal(st.services.apple.holder, null);
  const gate = deferred();
  const commit = A.mgr.runCommit(commitVia(relay, 'install-A', 'org-1', 0, gate.p));
  const rel1 = A.mgr.release();
  const rel2 = A.mgr.release();
  assert.equal(rel1, rel2, 'second release returns the same promise');
  await time.flush();
  assert.equal(releases(relay).length, 0, 'release waits for the commit');
  gate.resolve();
  assert.equal((await commit).ok, true);
  const res = await rel1;
  assert.equal(res.reason, 'released');
  assert.equal(releases(relay).length, 1);
  assert.equal(A.blocker.live.size, 0);
  assert.equal(A.mgr.current(), null);
  assert.equal(time.pending(), 0);
  assert.deepEqual(await A.mgr.release(), { ok: true, already: true });
  st = await B.mgr.refreshStatus();
  assert.equal(st.services.spotify.holder, null);
  assert.equal(st.services.spotify.lastRun.user, 'Alec');
  assert.equal(st.services.spotify.lastRun.artist, 'Elias');
  assert.ok(Number.isFinite(st.services.spotify.lastRun.endedAt));
});

test('release when the relay is unreachable still stops everything locally within 3 s', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker } = makeManager(time, relay);
  await mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  relay.stalled = true;
  const p = mgr.release();
  assert.equal(blocker.live.size, 0, 'blocker stops before the relay answers');
  await time.advance(3 * SEC);
  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(mgr.current(), null);
  await time.advance(20 * SEC); // the post-release status refresh times out too
  assert.equal(time.pending(), 0);
});

test('release on app quit: before-quit is held once, the lease is released, then quit continues; bounded at 3 s', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker } = makeManager(time, relay);
  const handlers = {};
  const app = {
    quits: 0,
    on(ev, fn) { handlers[ev] = fn; },
    removeListener(ev) { delete handlers[ev]; },
    quit() { this.quits += 1; },
  };
  attachQuitRelease(app, mgr, { setTimeout: time.timers.setTimeout });
  // No run: quit is not held.
  let prevented = 0;
  handlers['before-quit']({ preventDefault: () => { prevented += 1; } });
  assert.equal(prevented, 0);
  await mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  handlers['before-quit']({ preventDefault: () => { prevented += 1; } });
  assert.equal(prevented, 1);
  assert.equal(blocker.live.size, 0, 'blocker stopped on quit');
  await time.flush();
  assert.equal(releases(relay).length, 1);
  assert.equal(releases(relay)[0].params.p_reason, 'released');
  assert.equal(app.quits, 1);

  // Stalled relay: quit still proceeds after 3 s.
  const t2 = makeTime(); const r2 = makeRelay(t2);
  const m2 = makeManager(t2, r2);
  const h2 = {};
  const app2 = { quits: 0, on(ev, fn) { h2[ev] = fn; }, quit() { this.quits += 1; } };
  attachQuitRelease(app2, m2.mgr, { setTimeout: t2.timers.setTimeout });
  await m2.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  r2.stalled = true;
  h2['before-quit']({ preventDefault: () => {} });
  await t2.advance(2 * SEC);
  assert.equal(app2.quits, 0);
  await t2.advance(SEC);
  assert.equal(app2.quits, 1);
  assert.equal(m2.blocker.live.size, 0);
});

test('pin 9: the blocker id is stopped on every end path', async () => {
  const paths = {
    released: async (m) => { await m.mgr.release(); },
    idle: async (m, time) => { await time.advance(5 * MIN); },
    cap: async (m, time) => { for (let i = 0; i < 40; i += 1) { await time.advance(MIN); m.mgr.activity(); } },
    lost: async (m, time, relay) => { relay.failHeartbeat = () => offlineError(); for (let i = 0; i < 6; i += 1) { await time.advance(MIN); m.mgr.activity(); } },
    force_expired: async (m, time, relay) => { relay.forceExpire('org-1', 'spotify'); await time.advance(MIN); },
    quit: async (m, time) => { await m.mgr.releaseOnQuit(); await time.flush(); },
  };
  for (const [name, run] of Object.entries(paths)) {
    const time = makeTime(); const relay = makeRelay(time);
    const m = makeManager(time, relay);
    await m.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
    const id = m.blocker.started[0].id;
    await run(m, time, relay);
    await time.flush();
    assert.ok(m.blocker.stopped.includes(id), `${name}: blocker ${id} stopped`);
    assert.equal(m.blocker.live.size, 0, `${name}: nothing held`);
    assert.equal(m.mgr.current(), null, `${name}: no live run`);
  }
});

test('status: watchStatus refreshes every 30 s while watched and stops when unwatched', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr } = makeManager(time, relay);
  const statusCalls = () => relay.calls.filter((c) => c.name === 'capture_leases_status').length;
  const stop = mgr.watchStatus();
  await time.flush();
  assert.equal(statusCalls(), 1);
  await time.advance(30 * SEC);
  assert.equal(statusCalls(), 2);
  stop();
  await time.advance(2 * MIN);
  assert.equal(statusCalls(), 2);
  relay.offline = true;
  const st = await mgr.refreshStatus();
  assert.equal(st.error, 'E_RELAY_OFFLINE', 'stale answer is labelled, not dropped');
  assert.deepEqual(Object.keys(st.services), ['spotify', 'apple', 'amazon', 'pandora', 'pitches']);
});

test('leaseCodeOf lifts 0012 tokens out of an E_RELAY_HTTP refusal', () => {
  assert.equal(leaseCodeOf(refusal('E_LEASE_HELD', 'x')), 'E_LEASE_HELD');
  assert.equal(leaseCodeOf(refusal('E_SERVICE_BASE_STALE', 'x')), 'E_SERVICE_BASE_STALE');
  assert.equal(leaseCodeOf(offlineError()), 'E_RELAY_OFFLINE');
  assert.equal(leaseCodeOf(null), null);
});

test('0012 beat refusals: NOT_PERMITTED ends the run as revoked; E_LEASE_CAP ends it as cap without a retry storm', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const A = makeManager(time, relay);
  await A.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  relay.revoked = new Set(['install-A']);
  await time.advance(MIN);
  assert.equal(A.events.find((e) => e.ev === 'lost').reason, 'revoked');
  assert.equal(A.blocker.live.size, 0);

  // Server cap reached before the client cap timer (client started late): the
  // beat refusal ends the run as cap and no retry is scheduled.
  const t2 = makeTime(); const r2 = makeRelay(t2);
  const B = makeManager(t2, r2, { config: { capWarnMs: 99 * MIN, capEndMs: 100 * MIN } });
  await B.mgr.acquire({ service: 'apple', artistId: 'artist-mel' });
  for (let i = 0; i < 40; i += 1) { await t2.advance(MIN); B.mgr.activity(); }
  assert.equal(B.events.find((e) => e.ev === 'ending').reason, 'cap');
  assert.equal(releases(r2).at(-1).params.p_reason, 'cap');
  assert.equal(B.blocker.live.size, 0);
  const n = beats(r2).length;
  await t2.advance(MIN);
  assert.equal(beats(r2).length, n);
});

// ------------------------------------------------------------------ real 0012 (PGlite)
// Review repros (2026-10-19), kept as permanent tests: the real client against
// migration 0012 executed on an in-memory PGlite, RPCs called as the
// authenticated role. world() is the platform-migration-0012 test's harness.
const fs = require('node:fs');
const path = require('node:path');
let PGlite = null; let pgcrypto = null;
try { ({ PGlite } = require('@electric-sql/pglite')); ({ pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto')); } catch (_) { PGlite = null; }
const HP = require('./helpers/pglite-replay.js');
const H = HP; // harness name used below
const pgSkip = !PGlite || !fs.existsSync(path.join(HP.REPO_ROOT, 'supabase', 'platform-migrations', '0012_capture_leases.sql'));

const OWNER = '00000000-0000-4000-8000-00000000a11c'; // staging allowlist seed
const ADMIN2 = '11111111-1111-4111-8111-111111111111';
const VIEWER = '22222222-2222-4222-8222-222222222222';
const MANAGER = '33333333-3333-4333-8333-333333333333';
const ARTISTU = '44444444-4444-4444-8444-444444444444';
const OUTSIDER = '55555555-5555-4555-8555-555555555555';
const INSTALL_OWNER = '27f58af6-a944-4e15-9894-2ab29c68ee43';
const INSTALL_OWNER2 = '27f58af6-a944-4e15-9894-2ab29c68ee44';
const INSTALL_A2 = 'aaaa0001-2ad3-45f9-b50b-a15eaa100001';
const INSTALL_V = 'bbbb0001-2ad3-45f9-b50b-a15ebb100001';
const INSTALL_M = 'cccc0001-2ad3-45f9-b50b-a15ecc100001';
const INSTALL_AR = 'dddd0001-2ad3-45f9-b50b-a15edd100001';
const ART_MAX = '66666666-6666-4666-8666-666666666661';
const ART_DELIA = '66666666-6666-4666-8666-666666666662';
const PK = 'pk-' + 'k'.repeat(40);

const MIG_DIR = path.join(H.REPO_ROOT, 'supabase', 'platform-migrations');
const STREAM_0011 = [
  '0001_team_platform_foundation.sql', '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql', '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql', '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql', '0008_team_invitation_lifecycle.sql',
  '0009_member_revoke_row_count_fix.sql', '0010_editions.sql', '0011_editions_fixes.sql',
];
const STREAM_0012 = [...STREAM_0011, '0012_capture_leases.sql', '0012_capture_leases.sql'];

const STORAGE_STUB = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, UNIQUE(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
`;

const USERS = [
  [OWNER, 'owner@example.invalid'], [ADMIN2, 'a2@example.invalid'], [VIEWER, 'v@example.invalid'],
  [MANAGER, 'm@example.invalid'], [ARTISTU, 'ar@example.invalid'], [OUTSIDER, 'out@example.invalid'],
];

async function boot(stream) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);');
  await db.exec(H.SUPABASE_ROLE_STUB);
  await db.exec('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;');
  for (const [id, e] of USERS) {
    await db.query('INSERT INTO auth.users (id,email,email_confirmed_at) VALUES ($1,$2,now())', [id, e]);
  }
  await db.exec(STORAGE_STUB);
  for (const f of stream) {
    await db.exec(H.readPlatformMigration(f));
    if (f === '0002_tenant_integrity_invitations.sql') await db.exec(H.SUPABASE_DEFAULT_GRANTS);
    if (f === '0006_inapp_identity.sql') {
      await db.exec(fs.readFileSync(path.join(H.REPO_ROOT, 'supabase/provisioning/staging-owner-allowlist-seed.sql'), 'utf8'));
    }
  }
  return db;
}

async function as(db, userId, sql, params = []) {
  await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId })]);
  await db.exec('SET ROLE authenticated');
  try {
    const r = await db.query(sql, params);
    return { ok: true, rows: r.rows };
  } catch (e) {
    return { ok: false, error: String(e.message), detail: e.detail };
  } finally {
    await db.exec('RESET ROLE');
    await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', '']);
    await db.query("SELECT set_config('app.install_id','',false)");
  }
}
const one = (r) => { if (!r.ok) throw new Error(r.error); return r.rows[0] && r.rows[0].r; };

// World: OWNER bootstraps; ADMIN2 admin, VIEWER viewer, MANAGER manager,
// ARTISTU artist; OUTSIDER is not a member. Every member enrols a keyed device.
async function world() {
  const db = await boot(STREAM_0012);
  const org = one(await as(db, OWNER, 'SELECT public.org_bootstrap($1,$2) AS r', ['Org', null])).org_id;
  const enroll = (user, install, key = PK) => as(db, user,
    'SELECT public.device_enroll($1,$2,$3,NULL,NULL,$4) AS r', [org, install, 'Mac of ' + user.slice(0, 4), key]);
  one(await enroll(OWNER, INSTALL_OWNER));
  const admit = async (userId, email, role, installId) => {
    const inv = one(await as(db, OWNER, 'SELECT public.invitation_issue($1,$2,$3::public.org_role,$4::interval) AS r', [org, email, role, '7 days']));
    one(await as(db, userId, 'SELECT public.invitation_accept($1) AS r', [inv.token]));
    one(await enroll(userId, installId));
  };
  await admit(ADMIN2, 'a2@example.invalid', 'admin', INSTALL_A2);
  // 0012 (owner ruling 2026-09-01): only owner/admin/manager may capture, so the
  // capturing teammate is a manager.
  await admit(VIEWER, 'v@example.invalid', 'manager', INSTALL_V);
  await admit(MANAGER, 'm@example.invalid', 'manager', INSTALL_M);
  await admit(ARTISTU, 'ar@example.invalid', 'artist', INSTALL_AR);
  await db.query('INSERT INTO public.artists (id, org_id, display_name) VALUES ($1,$2,$3),($4,$2,$5)',
    [ART_MAX, org, 'Elias', ART_DELIA, 'Delia']);
  await db.query("INSERT INTO public.profiles (user_id, display_name) VALUES ($1,'Alec'),($2,'Zoe'),($3,'Boss')",
    [OWNER, VIEWER, MANAGER]);

  const acquire = (user, install, service, artist = ART_MAX, kind = 'capture') => as(db, user,
    'SELECT public.capture_lease_acquire($1,$2,$3,$4,$5) AS r', [org, install, service, artist, kind]);
  const beat = (user, install, leaseId, fence = null) => as(db, user,
    'SELECT public.capture_lease_heartbeat($1,$2,$3,$4) AS r', [org, install, leaseId, fence]);
  const release = (user, install, leaseId, reason = 'released') => as(db, user,
    'SELECT public.capture_lease_release($1,$2,$3,$4) AS r', [org, install, leaseId, reason]);
  const force = (user, service, leaseId) => as(db, user,
    'SELECT public.capture_lease_force_expire($1,$2,$3) AS r', [org, service, leaseId]);
  const status = (user) => as(db, user, 'SELECT * FROM public.capture_leases_status($1)', [org]);
  const row = async (service) => (await db.query(
    'SELECT * FROM public.capture_leases WHERE org_id = $1 AND service = $2', [org, service])).rows[0];
  const log = async () => (await db.query(
    'SELECT * FROM public.capture_lease_log WHERE org_id = $1 ORDER BY id', [org])).rows;
  // Superuser time travel on the lease row: shift every timestamp back.
  const ago = (service, acquiredAgo, beatAgo) => db.query(
    `UPDATE public.capture_leases SET acquired_at = now() - $3::interval,
       hard_expires_at = now() - $3::interval + interval '45 minutes',
       last_beat_at = now() - $4::interval
     WHERE org_id = $1 AND service = $2`, [org, service, acquiredAgo, beatAgo]);
  const deviceId = async (install) => (await db.query('SELECT id FROM public.devices WHERE install_id = $1', [install])).rows[0].id;
  return { db, org, acquire, beat, release, force, status, row, log, ago, deviceId, enroll };
}

function pgTransport(w, user, install) {
  const call = async (fn) => { const r = await fn(); if (!r.ok) { const e = new Error(r.error); e.code = 'E_RELAY_HTTP'; throw e; } return r.rows[0].r; };
  return {
    acquire: (a) => call(() => w.acquire(user, install, a.service, a.artistId)),
    heartbeat: (a) => call(() => w.beat(user, install, a.leaseId, a.fence)),
    release: (a) => call(() => w.release(user, install, a.leaseId, a.reason)),
    status: async () => [],
  };
}

test('review r1 (0012): an owner force-expire reaches onLost as force_expired, not no_heartbeat', { skip: pgSkip }, async () => {
  const w = await world();
  let fire = null;
  const timers = { setTimeout, clearTimeout, setInterval: (f) => { fire = f; return 1; }, clearInterval: () => {} };
  const m = createCaptureLeaseManager({ transport: pgTransport(w, VIEWER, INSTALL_V), timers,
    getContext: async () => ({ signedIn: true, orgId: w.org, installId: INSTALL_V }) });
  const a = await m.acquire({ service: 'spotify', artistId: ART_MAX });
  assert.equal(a.ok, true);
  const f = await w.force(OWNER, 'spotify', a.lease.leaseId);
  assert.equal(f.rows[0].r.end_reason, 'force_expired');
  const raw = await w.beat(VIEWER, INSTALL_V, a.lease.leaseId, a.lease.fence);
  assert.match(raw.error, /E_LEASE_LOST -- expired:/, 'the server message alone cannot tell the reason');
  const lost = new Promise((res) => m.onLost(res));
  fire();
  const payload = await lost;
  assert.equal(payload.reason, 'force_expired');
  assert.deepEqual((await w.log()).map((l) => l.end_reason), ['force_expired']);
  await m.dispose();
});

test('review r1b (0012): a lazily expired lease (no beat for 5 min) still reports no_heartbeat', { skip: pgSkip }, async () => {
  const w = await world();
  let fire = null;
  const timers = { setTimeout, clearTimeout, setInterval: (f) => { fire = f; return 1; }, clearInterval: () => {} };
  const m = createCaptureLeaseManager({ transport: pgTransport(w, VIEWER, INSTALL_V), timers,
    getContext: async () => ({ signedIn: true, orgId: w.org, installId: INSTALL_V }) });
  const a = await m.acquire({ service: 'apple', artistId: ART_MAX });
  await w.ago('apple', '6 minutes', '5 minutes 1 second');
  const lost = new Promise((res) => m.onLost(res));
  fire();
  assert.equal((await lost).reason, 'no_heartbeat');
  assert.equal(a.ok, true);
  await m.dispose();
});

test('review r2 (0012): an acquire answered after its timeout is released, not orphaned', { skip: pgSkip }, async () => {
  const w = await world();
  const base = pgTransport(w, VIEWER, INSTALL_V);
  let slow = true; let releaseCalls = 0;
  const transport = {
    ...base,
    acquire: async (a) => { const r = await base.acquire(a); if (slow) await new Promise((s) => setTimeout(s, 100)); return r; },
    release: (a) => { releaseCalls += 1; return base.release(a); },
  };
  const m = createCaptureLeaseManager({ transport, config: { beatTimeoutMs: 20 },
    getContext: async () => ({ signedIn: true, orgId: w.org, installId: INSTALL_V }) });
  const a = await m.acquire({ service: 'spotify', artistId: ART_MAX });
  assert.equal(a.ok, false);
  assert.equal(a.code, 'E_LEASE_OFFLINE');
  await new Promise((s) => setTimeout(s, 300));
  const row = await w.row('spotify');
  assert.notEqual(row.state, 'live', 'the late lease was released on the server');
  assert.equal(releaseCalls, 1);
  assert.equal(m.current(), null);
  slow = false;
  const b = await m.acquire({ service: 'spotify', artistId: ART_MAX });
  assert.equal(b.ok, true, 'a retry is not blocked by an orphan');
  await m.dispose();
});

test('review r3: app quit mid-commit waits for the commit, then releases (bounded 3 s after it)', async () => {
  const time = makeTime(); const relay = makeRelay(time);
  const { mgr, blocker, installId, orgId } = makeManager(time, relay);
  await mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  const gate = deferred();
  const commit = mgr.runCommit(commitVia(relay, installId, orgId, 0, gate.p));
  const handlers = {};
  const app = { quits: 0, on(ev, fn) { handlers[ev] = fn; }, quit() { this.quits += 1; } };
  attachQuitRelease(app, mgr, { setTimeout: time.timers.setTimeout });
  handlers['before-quit']({ preventDefault: () => {} });
  await time.advance(6 * SEC);
  assert.equal(app.quits, 0, 'quit is held while the commit runs');
  assert.equal(releases(relay).length, 0);
  assert.equal(blocker.live.size, 1, 'blocker held until the commit lands');
  const beatsDuring = beats(relay).length;
  await time.advance(2 * MIN);
  assert.ok(beats(relay).length > beatsDuring, 'the lease keeps beating while the commit lands');
  assert.equal(app.quits, 1, 'the 2 min ceiling lets a hung commit not block quit forever');

  // A commit that lands inside the ceiling is kept, then the lease is released.
  const t2 = makeTime(); const r2 = makeRelay(t2);
  const m2 = makeManager(t2, r2);
  await m2.mgr.acquire({ service: 'spotify', artistId: 'artist-mel' });
  const g2 = deferred();
  const c2 = m2.mgr.runCommit(commitVia(r2, m2.installId, m2.orgId, 0, g2.p));
  const h2 = {};
  const app2 = { quits: 0, on(ev, fn) { h2[ev] = fn; }, quit() { this.quits += 1; } };
  attachQuitRelease(app2, m2.mgr, { setTimeout: t2.timers.setTimeout });
  h2['before-quit']({ preventDefault: () => {} });
  await t2.advance(6 * SEC);
  assert.equal(app2.quits, 0);
  g2.resolve();
  assert.equal((await c2).ok, true);
  await t2.flush();
  assert.equal(r2.heads.get('artist-mel:spotify'), 1, 'the commit landed');
  assert.equal(releases(r2).length, 1);
  assert.equal(app2.quits, 1);
  assert.equal(m2.blocker.live.size, 0);
  void commit; gate.resolve();
});
