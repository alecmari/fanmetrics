'use strict';

// Review 10 (team sync, receivers that skipped bundles):
//   HIGH  the owner moves Delia's Instagram -> Elias (it lands as instagram_2),
//         then Elias's own Instagram -> Delia, with teammates not syncing in
//         between. The receiver's closure {Elias, Delia} was refused
//         E_EDITION_COLLISION forever: each side "waited for the team's next"
//         update of the other, though both latest heads were in the same
//         bundle (and an equal build clock made neither copy "older"). Then
//         every capture of those artists was held (E_SERVICE_BUNDLE_HELD).
//         Now: inside one bundle transaction a peer partition's exact copy
//         gives up the rows the incoming head owns (bundle-apply bundlePeers),
//         and a collision wait outside the closure is only reported as a wait
//         when a newer head of the awaited artist is on the server.
//   Fuzz  swap / chain / cycle sequences (A->B, B->C, C->A, merge, Undo) with
//         receivers offline across random steps: all three Macs converge and
//         a teammate capture afterwards commits. The three-Mac mixed day of
//         the reviewer (concurrent tools + captures) over several seeds.
//   LOW   a bundle_commit that never answers resolves `unknown` within the
//         app-level timeout and releases the mutex, locks and publish gate; a
//         relay call that hangs is aborted (E_RELAY_TIMEOUT); a capture
//         stopped by a refused owner tool is named, never "Nothing was
//         changed"; the PGlite test relay closes after its queued work.

const test = require('node:test');
const path = require('node:path');
const H = require('./helpers/team-sync-owner-world');

const { assert, bundleRun, scrapeGate, ONE, TWO, KIT } = H;
const ownerLock = require('../electron/team/owner-tool-lock');

function fresh() {
  bundleRun._resetLive();
  ownerLock._reset();
  scrapeGate._reset();
}
function prng(seed) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => {
  const t = setTimeout(() => rej(new Error(`${what}: no answer in ${ms} ms`)), ms);
  t.unref();
})]);

async function threeMacs() {
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  H.addPitch(owner.db, KIT, 'Curator K', 'Kel Song');
  require('../electron/v2/db/repairs/pitch-uid').fillPitchUids(owner.db);
  const boss = H.teammate(w, 'boss');
  const lilly = H.teammate(w, 'lilly');
  for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
  for (const acc of [ONE, TWO, KIT]) for (const sv of ['apple', 'spotify', 'pitches']) await H.capture(w, owner, acc, sv);
  await H.settleAll(owner, [boss, lilly], null, 'first share');
  return { w, owner, boss, lilly };
}

async function move(owner, from, to, pk) {
  const acc = H.roster().find((a) => a.id === from);
  const key = pk || Object.keys((acc && acc.platforms) || {})[0];
  if (!key) return 'skip';
  const pv = H.tools.previewMoveAccount({ fromId: from, toId: to, platformKey: key });
  if (!pv.ok) return 'skip-preview';
  const r = await owner.toolLocked('move', { fromId: from, toId: to, platformKey: key, planKey: pv.planKey }, [to, from]);
  return `${key} ${r.share} ${r.value && r.value.ok}`;
}

async function syncMates(owner, mates, rounds = 8) {
  let last = null;
  for (let i = 0; i < rounds; i += 1) {
    await owner.svc.checkNow();
    for (const m of mates) { await m.base.checkNow(); last = await m.svc.checkNow(); }
  }
  return last;
}

function assertConverged(owner, mates, label) {
  const fo = H.fingerprint(owner.db);
  for (const m of mates) {
    const fm = H.fingerprint(m.db);
    const diff = Object.keys(fo).filter((k) => fo[k] !== fm[k]);
    assert.deepEqual(diff, [], `${label}: ${m.name} diverged on ${diff.join(',')} (${fm.totals} vs owner ${fo.totals})`);
  }
}

function refusedOf(r) {
  return ((r && r.results) || []).filter((x) => x.status === 'refused');
}

test('HIGH: Delia IG -> Elias, then Elias IG -> Delia, teammates offline in between: both converge, no permanent wait, captures run', async () => {
  fresh();
  const { w, owner, boss, lilly } = await threeMacs();
  assert.match(await move(owner, KIT, ONE), /^instagram shared true$/);
  await H.expireLeases(w);
  assert.match(await move(owner, ONE, KIT, 'instagram'), /^instagram shared true$/);
  await H.expireLeases(w);
  await owner.publishChanged();
  const last = await syncMates(owner, [boss, lilly]);
  assert.deepEqual(refusedOf(last), [], JSON.stringify(last && last.results));
  assertConverged(owner, [boss, lilly], 'swap');
  const ap = (db) => db.prepare('SELECT account_id, platform_key, username FROM account_platforms ORDER BY 1, 2').all().map((r) => `${r.account_id.slice(0, 1)}:${r.platform_key}:${r.username}`);
  assert.deepEqual(ap(boss.db), ap(owner.db));
  const cap = await H.capture(w, boss, ONE, 'spotify', (db) => H.addPoint(db, 'rel-one', 'spotify', '27', 4242));
  assert.equal(cap && cap.status, 'committed', JSON.stringify(cap));
  await pause(100);
  await w.server.close();
});

test('HIGH: the reviewer\'s full move/merge/pitch/undo day with teammates capturing in between converges', async () => {
  fresh();
  const { w, owner, boss, lilly } = await threeMacs();
  let undoToken = null;
  const cap = async (m, acc, d) => {
    try {
      if (acc === ONE) return (await H.capture(w, m, ONE, 'spotify', (db) => H.addPoint(db, 'rel-one', 'spotify', d, 1000 + Number(d)))).status;
      return (await H.capture(w, m, KIT, 'pitches', (db) => H.addPitch(db, KIT, `Cur ${m.name} ${d}`, 'T'))).status;
    } catch (e) { return `ERR ${e.message.slice(0, 200)}`; }
  };
  const pitch = async (from, to) => {
    const row = owner.db.prepare('SELECT id FROM pitch_submissions WHERE account_id = ? LIMIT 1').get(from);
    if (!row) return 'no pitch';
    const r = await owner.toolLocked('pitch_move', { fromAccountId: from, toAccountId: to, pitchIds: [row.id] }, [to, from], { lockIds: [from, to] });
    return `${r.share}`;
  };
  const steps = [
    () => cap(boss, ONE, '10'),
    () => move(owner, KIT, ONE),
    async () => { const pv = H.tools.previewMergeArtists({ fromId: TWO, toId: ONE }); const r = await owner.toolLocked('merge', { fromId: TWO, toId: ONE, planKey: pv.planKey }, [ONE, TWO]); undoToken = r.value && r.value.undoToken; return r.share; },
    () => cap(boss, KIT, '11'),
    () => pitch(KIT, ONE),
    async () => (undoToken ? (await owner.toolLocked('undo', { undoToken }, [ONE, TWO])).share : 'no token'),
    () => pitch(KIT, ONE),
    () => cap(boss, ONE, '12'),
    () => move(owner, ONE, KIT, 'instagram'),
    () => cap(lilly, KIT, '13'),
    () => cap(boss, KIT, '14'),
    () => cap(lilly, ONE, '15'),
    () => move(owner, ONE, KIT),
    () => cap(lilly, ONE, '16'),
    () => move(owner, KIT, ONE, 'instagram'),
    () => pitch(KIT, ONE),
  ];
  for (const fn of steps) { await fn(); await H.expireLeases(w); }
  await owner.publishChanged();
  const last = await syncMates(owner, [boss, lilly]);
  assert.deepEqual(refusedOf(last), [], JSON.stringify(last && last.results));
  assertConverged(owner, [boss, lilly], 'day');
  assert.equal(await cap(boss, ONE, '27'), 'committed');
  await pause(100);
  await w.server.close();
});

// Swap / chain / cycle fuzz: moves between all three artists (A->B, B->C,
// C->A), a merge and its Undo, teammate captures, and teammates that sync only
// at random points (offline across several steps).
const FUZZ_SEEDS = Number(process.env.R10_FUZZ_SEEDS) || 6;
for (let seed = 1; seed <= FUZZ_SEEDS; seed += 1) {
  test(`fuzz seed ${seed}: swap/chain/cycle moves + merge/Undo with receivers offline across steps converge`, async () => {
    fresh();
    const rand = prng(seed * 7919);
    const pick = (xs) => xs[Math.floor(rand() * xs.length)];
    const { w, owner, boss, lilly } = await threeMacs();
    let undoToken = null;
    let day = 10;
    const trace = [];
    for (let step = 0; step < 10; step += 1) {
      const k = pick(['move', 'move', 'move', 'cycle', 'merge', 'undo', 'cap', 'cap']);
      const live = H.roster().map((a) => a.id).filter((id) => [ONE, TWO, KIT].includes(id));
      if (k === 'move' && live.length >= 2) {
        const from = pick(live); const to = pick(live.filter((x) => x !== from));
        trace.push(`move ${from.slice(0, 1)}>${to.slice(0, 1)} ${await move(owner, from, to)}`);
      } else if (k === 'cycle' && live.length === 3) {
        // A -> B, B -> C, C -> A in a row (every artist gives one account away).
        for (const [from, to] of [[ONE, TWO], [TWO, KIT], [KIT, ONE]]) trace.push(`cyc ${from.slice(0, 1)}>${to.slice(0, 1)} ${await move(owner, from, to)}`);
      } else if (k === 'merge' && live.includes(TWO)) {
        const pv = H.tools.previewMergeArtists({ fromId: TWO, toId: ONE });
        if (pv.ok) {
          const r = await owner.toolLocked('merge', { fromId: TWO, toId: ONE, planKey: pv.planKey }, [ONE, TWO]);
          if (r && r.share === 'shared' && r.value && r.value.undoToken) undoToken = r.value.undoToken;
          trace.push(`merge ${r && r.share}`);
        }
      } else if (k === 'undo' && undoToken) {
        const r = await owner.toolLocked('undo', { undoToken }, [ONE, TWO]);
        if (r && r.share === 'shared') undoToken = null;
        trace.push(`undo ${r && r.share}`);
      } else if (k === 'cap') {
        const m = pick([boss, lilly]);
        const d = String(day++).padStart(2, '0');
        try { await H.capture(w, m, ONE, 'spotify', (db) => H.addPoint(db, 'rel-one', 'spotify', d, 1000 + Number(d))); trace.push(`cap ${m.name}`); } catch (e) { trace.push(`cap ${m.name} refused`); }
      }
      await H.expireLeases(w);
      // Receivers come online only now and then.
      for (const m of [boss, lilly]) if (rand() < 0.3) { await m.base.checkNow(); await m.svc.checkNow(); }
    }
    const t = trace.join(' | ');
    for (let i = 0; i < 3 && owner.journal.read(); i += 1) await owner.settleLocked();
    await owner.publishChanged();
    const last = await syncMates(owner, [boss, lilly]);
    assert.deepEqual(refusedOf(last), [], `${t}\n${JSON.stringify(last && last.results)}`);
    assertConverged(owner, [boss, lilly], t);
    const c = await H.capture(w, boss, ONE, 'spotify', (db) => H.addPoint(db, 'rel-one', 'spotify', '28', 4242));
    assert.equal(c && c.status, 'committed', `${t}\n${JSON.stringify(c)}`);
    assert.equal(ownerLock.isBusy(), false);
    assert.equal(owner.gate.blocked(null), false);
    await pause(100);
    await w.server.close();
  });
}

// The reviewer's three-Mac mixed day (concurrent owner tools under the mutex,
// teammate captures, settle ticks and scrapes interleaved).
const MIXED_SEEDS = (process.env.R10_MIXED_SEEDS || '3,7,11').split(',').map(Number).filter(Boolean);
for (const SEED of MIXED_SEEDS) {
  test(`mixed day seed ${SEED}: every call answers, nothing stuck, nothing lost, all three converge`, async () => {
    fresh();
    const rand = prng(SEED);
    const pick = (xs) => xs[Math.floor(rand() * xs.length)];
    const { w, owner, boss, lilly } = await threeMacs();
    let day = 10;
    const committed = [];
    let undoToken = null;
    const ownerOps = {
      merge: async () => {
        if (!H.roster().some((a) => a.id === TWO)) return 'skip';
        const pv = H.tools.previewMergeArtists({ fromId: TWO, toId: ONE });
        if (!pv.ok) return 'skip';
        const r = await owner.toolLocked('merge', { fromId: TWO, toId: ONE, planKey: pv.planKey }, [ONE, TWO]);
        if (r && r.ok && r.share === 'shared' && r.value && r.value.undoToken) undoToken = r.value.undoToken;
        return r;
      },
      undo: async () => {
        if (!undoToken) return 'skip';
        const r = await owner.toolLocked('undo', { undoToken }, [ONE, TWO]);
        if (r && r.ok && r.share === 'shared') undoToken = null;
        return r;
      },
      move: async () => { const from = pick([ONE, KIT]); return move(owner, from, from === ONE ? KIT : ONE); },
      pitch: async () => {
        const from = pick([ONE, KIT]); const to = from === ONE ? KIT : ONE;
        const row = owner.db.prepare('SELECT id FROM pitch_submissions WHERE account_id = ? LIMIT 1').get(from);
        if (!row) return 'skip';
        return owner.toolLocked('pitch_move', { fromAccountId: from, toAccountId: to, pitchIds: [row.id] }, [to, from], { lockIds: [from, to] });
      },
      settle: () => owner.settleLocked(),
      scrape: async () => { const a = pick([ONE, TWO, KIT]); scrapeGate.beginScrape(a); try { await pause(5 + Math.floor(rand() * 30)); } finally { scrapeGate.endScrape(a); } return 'scraped'; },
    };
    const mateCapture = async (m) => {
      const acc = pick([ONE, KIT]);
      const streams = 1000 + Math.floor(rand() * 1000);
      const d = String(day++).padStart(2, '0');
      try {
        if (acc === KIT) { await H.capture(w, m, acc, 'pitches', (db) => H.addPitch(db, acc, `Cur ${m.name} ${d}`, 'T')); return 'cap'; }
        const r = await H.capture(w, m, acc, 'spotify', (db) => H.addPoint(db, 'rel-one', 'spotify', d, streams));
        if (r && r.ok && r.status === 'committed') committed.push({ streams, day: d });
        return 'cap';
      } catch (e) { return 'capErr'; }
    };
    for (let round = 0; round < 6; round += 1) {
      const batch = [];
      const names = [];
      for (let i = 0; i < 5; i += 1) {
        const k = pick(['merge', 'undo', 'move', 'pitch', 'settle', 'scrape', 'boss', 'lilly', 'boss', 'lilly']);
        names.push(k);
        const delay = Math.floor(rand() * 30);
        batch.push((async () => { await pause(delay); return k === 'boss' ? mateCapture(boss) : k === 'lilly' ? mateCapture(lilly) : ownerOps[k](); })());
      }
      const res = await within(Promise.all(batch), 120000, `round ${round}`);
      for (const [i, r] of res.entries()) if (r && r.ok === false && r.busy) assert.match(String(r.error), /Nothing was changed|No data was changed/, `${names[i]} busy words`);
      await H.expireLeases(w);
    }
    for (let i = 0; i < 3 && owner.journal.read(); i += 1) await owner.settleLocked();
    await owner.publishChanged();
    const last = await syncMates(owner, [boss, lilly], 9);
    assert.deepEqual(refusedOf(last), [], JSON.stringify(last && last.results));
    for (const a of [ONE, TWO, KIT]) assert.equal(scrapeGate.isDestructivePending(a), false, `stuck lock ${a}`);
    assert.equal(ownerLock.isBusy(), false, 'mutex stuck');
    assert.equal(owner.gate.blocked(null), false, 'publish gate stuck');
    const missing = committed.filter((c) => !owner.db.prepare("SELECT 1 FROM release_metric_points WHERE platform_key = 'spotify' AND streams = ? AND captured_at LIKE ?").get(c.streams, `2026-10-${c.day}%`));
    assert.deepEqual(missing, [], 'committed captures lost');
    assertConverged(owner, [boss, lilly], `seed ${SEED}`);
    await pause(100);
    await w.server.close();
  });
}

test('LOW (a): a bundle_commit that never answers resolves unknown within the timeout and frees the mutex, the locks and the publish gate', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  await H.shareAll(w, owner, []);
  let calls = 0;
  const hung = Object.assign(Object.create(Object.getPrototypeOf(owner.bundle)), owner.bundle, { commit: () => { calls += 1; return new Promise(() => {}); } });
  const pv = H.tools.previewMergeArtists({ fromId: TWO, toId: ONE });
  const t0 = Date.now();
  const r = await within(owner.toolLocked('merge', { fromId: TWO, toId: ONE, planKey: pv.planKey }, [ONE, TWO], { extra: { bundle: hung, relayCallTimeoutMs: 300 } }), 10000, 'hung commit');
  assert.ok(Date.now() - t0 < 10000);
  assert.equal(calls, 1, 'a call that never answered is not retried on the stalled line');
  assert.equal(r.share, 'unknown', JSON.stringify(r));
  assert.equal(ownerLock.isBusy(), false, 'mutex free');
  assert.equal(scrapeGate.isDestructivePending(ONE), false, 'ONE captures free');
  assert.equal(owner.gate.blocked(null), false, 'publish gate free');
  // The real commit settles it on the next tick.
  const tick = await owner.settleLocked();
  assert.equal(tick.done, true, JSON.stringify(tick));
  await pause(100);
  await w.server.close();
});

test('LOW (a): a relay call whose answer never comes is aborted E_RELAY_TIMEOUT', async () => {
  const { makeEditionRelay } = require('../electron/v2/sync/edition-relay');
  let aborted = false;
  const fetchImpl = (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => { aborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
  });
  const relay = makeEditionRelay({
    config: { ok: true, url: 'https://relay.example.invalid', anonKey: 'anon-key-123456' },
    getAccessToken: async () => 'token-abcdef123456',
    fetchImpl,
    timeoutMs: 50,
  });
  await assert.rejects(relay.rpc('bundle_commit', {}), (e) => e.code === 'E_RELAY_TIMEOUT');
  assert.equal(aborted, true);
  // A body that never finishes counts too.
  const slowBody = makeEditionRelay({
    config: { ok: true, url: 'https://relay.example.invalid', anonKey: 'anon-key-123456' },
    getAccessToken: async () => 'token-abcdef123456',
    fetchImpl: async () => ({ status: 200, text: () => new Promise(() => {}) }),
    timeoutMs: 50,
  });
  await assert.rejects(slowBody.rpc('edition_heads_since_v2', {}), (e) => e.code === 'E_RELAY_TIMEOUT');
});

test('LOW (b): an owner tool refused after it asked captures to stop names the stopped capture', async () => {
  fresh();
  const cancelled = [];
  scrapeGate.setCanceller((id) => { cancelled.push(id); });
  scrapeGate.beginScrape(ONE); // will stop
  scrapeGate.beginScrape(KIT); // never drains
  const stop = setTimeout(() => scrapeGate.endScrape(ONE), 10);
  const r = await ownerLock.runOwnerTool([ONE, KIT], async () => 'ran', { label: 'Moving an account', lockWaitMs: 200, drainTimeoutMs: 120, nameOf: (id) => (id === ONE ? 'Elias' : 'Delia') });
  clearTimeout(stop);
  scrapeGate.endScrape(KIT);
  assert.equal(r.code, 'E_CAPTURE_BUSY', JSON.stringify(r));
  assert.deepEqual(cancelled.sort(), [ONE, KIT].sort());
  assert.doesNotMatch(r.error, /Nothing was changed/);
  assert.match(r.error, /The capture for .*Elias.* was stopped/);
  assert.match(r.error, /No data was changed/);
  // Without cancelScrapes nothing is asked to stop and the words stay "Nothing was changed".
  fresh();
  const asked = [];
  scrapeGate.setCanceller((id) => asked.push(id));
  scrapeGate.beginScrape(KIT);
  const q = await scrapeGate.withAccountsQuiesced([ONE, KIT], async () => 'ran', { cancelScrapes: false, lockWaitMs: 100 });
  scrapeGate.endScrape(KIT);
  assert.equal(q.code, 'E_CAPTURE_BUSY');
  assert.deepEqual(asked, []);
  assert.deepEqual(q.stopped, []);
  assert.match(ownerLock.busyWords('Moving', q, () => 'Delia'), /Nothing was changed/);
  fresh();
});

test('harness: the PGlite relay closes after work still queued (no spinning wasm loop)', async () => {
  const { createPgliteServer } = require('./helpers/pglite-relay');
  const server = await createPgliteServer({ users: [] });
  const inflight = [server.sql('SELECT pg_sleep(0.05)'), server.sql('SELECT 1 AS one')];
  const closing = server.close();
  const rows = await Promise.all(inflight);
  assert.equal(rows[1][0].one, 1, 'queued work finished before the close');
  await within(closing, 10000, 'close');
  const cpu0 = process.cpuUsage();
  await pause(300);
  const c = process.cpuUsage(cpu0);
  assert.ok((c.user + c.system) / 1000 < 200, `idle after close (${Math.round((c.user + c.system) / 1000)} ms CPU in 300 ms)`);
});
