'use strict';

// Review 9 (server-first owner tools, team sync):
//   F1  a new owner tool that settled an earlier pending bundle waited on that
//       bundle's per-artist locks while holding its own; a concurrent tool
//       taking locks in sorted order (pitch move locked only `from`; merge vs
//       merge) formed a cycle -> both hung, captures blocked, the publish gate
//       stuck. Now: ONE owner-tool mutex first, then the full per-artist set
//       (the tool's artists + the pending bundle's) in one sorted, bounded,
//       all-or-nothing acquisition; pitch move locks both artists; a busy
//       lock is an honest refusal. Repros s1 / s2 + a randomized stress.
//   F2  an Undo (itself a bundle) whose answer never came is not "Undone"; the
//       pitch move-back forgets the move only once it applied.
//   LOW (a) a bundle held for disk space says the disk words (status, settle,
//       the next tool's refusal); (b) an artist a pending bundle still moves
//       rows of is not removed (nothing lost).

const test = require('node:test');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const H = require('./helpers/team-sync-owner-world');

const { assert, fs, bundleRun, ownerTools, scrapeGate, ONE, TWO, KIT } = H;
const ownerLock = require('../electron/team/owner-tool-lock');
const ROOT = path.join(__dirname, '..');

const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => {
  const t = setTimeout(() => rej(new Error(`${what}: no answer in ${ms} ms (deadlock?)`)), ms);
  t.unref();
})]);

function fresh() {
  bundleRun._resetLive();
  ownerLock._reset();
  scrapeGate._reset();
}

/** An earlier merge TWO -> ONE whose answer was lost, then landed on the server. */
async function pendingMerge(w, owner) {
  const held = w.server.holdBack('bundle_commit');
  w.server.failNext('capture_lease_release', { times: Infinity });
  const r0 = await owner.merge(TWO, ONE, { commitAttempts: 1 });
  w.server.stopFailing('capture_lease_release');
  assert.equal(r0.share, 'unknown', JSON.stringify(r0));
  assert.equal((await held.land()).ok, true);
  await H.expireLeases(w);
  assert.deepEqual([...owner.journal.read().accountIds].sort(), [ONE, TWO].sort());
  return r0;
}

function assertNothingStuck(owner) {
  for (const a of [ONE, TWO, KIT]) assert.equal(scrapeGate.isDestructivePending(a), false, `captures of ${a} are not blocked`);
  assert.equal(owner.gate.blocked(null), false, 'the publish gate is free');
  assert.equal(ownerLock.isBusy(), false, 'the owner-tool mutex is free');
}

test('F1 s1: pitch move (KIT -> ONE) vs a merge/move of ONE and KIT while an earlier merge [ONE, TWO] is pending: both finish, nothing stuck', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  H.addPitch(owner.db, KIT, 'Curator K', 'Kel Song');
  require('../electron/v2/db/repairs/pitch-uid').fillPitchUids(owner.db);
  const boss = H.teammate(w, 'boss');
  for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
  for (const acc of [ONE, TWO]) for (const sv of ['apple', 'spotify', 'pitches']) await H.capture(w, owner, acc, sv);
  await H.capture(w, owner, KIT, 'pitches');
  await H.settleAll(owner, [boss], null, 'first share');
  await pendingMerge(w, owner);
  const kitPitch = owner.db.prepare('SELECT id FROM pitch_submissions WHERE account_id = ?').get(KIT).id;
  const args = { fromAccountId: KIT, toAccountId: ONE, pitchIds: [kitPitch] };
  // As ipc-handlers wires it now: BOTH artists, through the owner-tool mutex.
  const pitchMove = owner.toolLocked('pitch_move', args, [ONE, KIT], { lockIds: [KIT, ONE] });
  let bodyRan = false;
  const other = ownerLock.runOwnerTool([KIT, ONE], async (held) => { bodyRan = true; return { ok: true, held }; }, { label: 'Merging artists', deps: owner.deps() });
  const [a, b] = await within(Promise.all([pitchMove, other]), 20000, 'pitch move + merge');
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.share, 'shared', JSON.stringify(a));
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(bodyRan, true);
  assert.equal(owner.journal.read(), null, 'the earlier merge settled first');
  assert.equal(H.roster().some((x) => x.id === TWO), false, 'the earlier merge applied here');
  assert.equal(owner.db.prepare('SELECT account_id FROM pitch_submissions WHERE id = ?').get(kitPitch).account_id, ONE, 'the pitch moved');
  assertNothingStuck(owner);
  const tick = await within(owner.settleLocked(), 5000, 'a settle tick');
  assert.equal(tick.done, true, JSON.stringify(tick));
  await w.server.close();
});

test('F1 s2: merge KIT -> TWO vs a tool on ONE/KIT while an earlier merge [ONE, TWO] is pending: no cycle, both answer', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  const boss = H.teammate(w, 'boss');
  await H.shareAll(w, owner, [boss]);
  await pendingMerge(w, owner);
  const pv = H.tools.previewMergeArtists({ fromId: KIT, toId: TWO });
  const args = { fromId: KIT, toId: TWO, planKey: pv.planKey };
  const tool1 = owner.toolLocked('merge', args, [TWO, KIT]);
  let body2 = false;
  const tool2 = ownerLock.runOwnerTool([KIT, ONE], async () => { body2 = true; return 'ok'; }, { label: 'Moving an account', deps: owner.deps() });
  const [r1, r2] = await within(Promise.all([tool1, tool2]), 20000, 'merge vs merge');
  assert.ok(r1 && typeof r1 === 'object', JSON.stringify(r1));
  assert.equal(r2, 'ok');
  assert.equal(body2, true);
  assert.equal(owner.journal.read(), null, 'the earlier merge settled');
  assertNothingStuck(owner);
  await w.server.close();
});

test('F1: the old wiring (a caller holding only some locks while the pending bundle needs others) is refused, never waits', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  await H.shareAll(w, owner, []);
  await pendingMerge(w, owner);
  const before = H.liveDump(owner.db);
  // Holding KIT only (as the old pitch move held `from`): the earlier bundle needs ONE and TWO.
  const r = await within(scrapeGate.withAccountQuiesced(KIT, () => bundleRun.runBundle({
    accountIds: [ONE, KIT], label: 'Moving pitches', tool: 'noop', quiesced: [KIT], commit: async () => ({ ok: false }),
  }, owner.deps())), 10000, 'a partial-lock caller');
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.code, 'E_BUNDLE_UNFINISHED');
  assert.deepEqual(H.liveDump(owner.db), before, 'nothing changed');
  assert.ok(owner.journal.read(), 'the earlier bundle is still pending (settled by the next locked call)');
  const tick = await within(owner.settleLocked(), 10000, 'settle');
  assert.equal(tick.done, true, JSON.stringify(tick));
  assertNothingStuck(owner);
  await w.server.close();
});

test('F1: a capture running on a pending bundle\'s artist -> the settle tick skips (does not cancel it); a tool asks it to stop and refuses honestly if it will not', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  await H.shareAll(w, owner, []);
  await pendingMerge(w, owner);
  let cancelled = 0;
  scrapeGate.setCanceller(() => { cancelled += 1; });
  scrapeGate.beginScrape(ONE);
  try {
    const tick = await within(owner.settleLocked(), 5000, 'settle while capturing');
    assert.equal(tick.done, false);
    assert.equal(tick.code, 'E_CAPTURE_BUSY');
    assert.equal(cancelled, 0, 'the settle tick never cancels a capture');
    assert.ok(owner.journal.read(), 'still pending');
    const r = await within(owner.toolLocked('noop', null, [ONE, KIT], { opts: { drainTimeoutMs: 50 } }), 5000, 'a tool while capturing');
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.code, 'E_CAPTURE_BUSY');
    assert.equal(r.nothingChanged, true);
    assert.match(r.error, /a capture for Elias is still running\. Nothing was changed/);
    assert.ok(cancelled >= 1, 'the tool asked the capture to stop');
  } finally { scrapeGate.endScrape(ONE); }
  assertNothingStuck(owner);
  const tick = await within(owner.settleLocked(), 10000, 'settle after the capture');
  assert.equal(tick.done, true, JSON.stringify(tick));
  await w.server.close();
});

test('F1: the mutex busy -> the settle tick skips at once; a tool waits a bounded time and refuses honestly', async () => {
  fresh();
  let release;
  const gate = new Promise((r) => { release = r; });
  const first = ownerLock.runOwnerTool([ONE], () => gate, { label: 'First' });
  const tick = await within(ownerLock.settleBundle({ quiesce: ownerLock.quiesceHeld }), 1000, 'settle');
  assert.equal(tick.code, 'E_BUNDLE_RUNNING');
  const second = await within(ownerLock.runOwnerTool([KIT], async () => 'ran', { label: 'Merging artists', waitMs: 30 }), 2000, 'second');
  assert.equal(second.ok, false);
  assert.equal(second.code, 'E_OWNER_TOOL_BUSY');
  assert.match(second.error, /^Merging artists did not run: another reorganisation is still running on this computer\. Nothing was changed/);
  // A single-artist data fix holding a lock: bounded too.
  release('done');
  assert.equal(await first, 'done');
  let releaseFix;
  const fix = scrapeGate.withAccountQuiesced(KIT, () => new Promise((r) => { releaseFix = r; }));
  await new Promise((r) => setImmediate(r));
  const third = await within(ownerLock.runOwnerTool([ONE, KIT], async () => 'ran', { label: 'Merging artists', lockWaitMs: 30 }), 2000, 'third');
  assert.equal(third.code, 'E_LOCK_BUSY');
  assert.equal(scrapeGate.isDestructivePending(ONE), false, 'the lock taken on ONE was given back');
  releaseFix();
  await fix;
  assert.equal(await ownerLock.runOwnerTool([ONE, KIT], async () => 'ran', { label: 'Merging artists' }), 'ran');
  assert.equal(ownerLock.isBusy(), false);
});

// A small deterministic PRNG so a failure reproduces.
function prng(seed) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}

test('F1 stress: many concurrent owner tools, Undos, settle ticks, captures and single-artist fixes on overlapping artists -> every one answers, no artist is ever held twice', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  H.addPitch(owner.db, KIT, 'Curator K', 'Kel Song');
  H.addPitch(owner.db, ONE, 'Curator O', 'One Song');
  require('../electron/v2/db/repairs/pitch-uid').fillPitchUids(owner.db);
  for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
  for (const acc of [ONE, TWO]) for (const sv of ['apple', 'spotify', 'pitches']) await H.capture(w, owner, acc, sv);
  await H.capture(w, owner, KIT, 'pitches');
  await pendingMerge(w, owner);

  const rand = prng(0x5eed9);
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const ARTISTS = [ONE, TWO, KIT];
  const inside = new Map(ARTISTS.map((a) => [a, 0]));
  const overlap = [];
  const enter = (ids) => { for (const a of ids) { inside.set(a, inside.get(a) + 1); if (inside.get(a) > 1) overlap.push(a); } };
  const leave = (ids) => { for (const a of ids) inside.set(a, inside.get(a) - 1); };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const kinds = [];
  const ops = [];
  for (let i = 0; i < 40; i += 1) {
    const kind = pick(['tool', 'tool', 'pitch', 'undo', 'settle', 'capture', 'fix']);
    const a = pick(ARTISTS);
    const b = pick(ARTISTS.filter((x) => x !== a));
    const delay = Math.floor(rand() * 40);
    kinds.push(kind);
    ops.push((async () => {
      await pause(delay);
      if (kind === 'tool') {
        return ownerLock.runOwnerTool([a, b], async (held) => {
          enter(held);
          try {
            await pause(Math.floor(rand() * 15));
            return await bundleRun.runBundle({ accountIds: [a, b], label: 'Stress tool', tool: 'noop', quiesced: held, commit: async () => ({ ok: false, code: 'nothing-to-do' }) }, owner.deps());
          } finally { leave(held); }
        }, { label: 'Stress tool', deps: owner.deps() });
      }
      if (kind === 'pitch') {
        const row = owner.db.prepare('SELECT id FROM pitch_submissions WHERE account_id = ? LIMIT 1').get(a);
        const args = { fromAccountId: a, toAccountId: b, pitchIds: row ? [row.id] : [999999] };
        return owner.toolLocked('pitch_move', args, [b, a], { lockIds: [a, b] });
      }
      if (kind === 'undo') {
        return ownerLock.runOwnerTool([a, b], async (held) => {
          enter(held);
          try {
            return await bundleRun.runBundle({ accountIds: [a, b], label: 'Undo', tool: 'undo', quiesced: held, args: { undoToken: 'ffffffffffffffffff' },
              commit: () => ownerTools.REPLAY.undo({ undoToken: 'ffffffffffffffffff' }) }, owner.deps());
          } finally { leave(held); }
        }, { label: 'Undoing a merge or move', deps: owner.deps() });
      }
      if (kind === 'settle') return owner.settleLocked();
      if (kind === 'capture') {
        scrapeGate.beginScrape(a);
        try { await pause(5 + Math.floor(rand() * 20)); } finally { scrapeGate.endScrape(a); }
        return 'captured';
      }
      // A single-artist data fix (deleteReleases / correctNumber shape): one lock, nothing else.
      return scrapeGate.withAccountQuiesced(a, async () => {
        enter([a]);
        try { await pause(Math.floor(rand() * 10)); return 'fixed'; } finally { leave([a]); }
      });
    })());
  }
  const results = await within(Promise.all(ops), 60000, 'the stress run');
  assert.equal(results.length, 40);
  assert.deepEqual(overlap, [], 'no artist was ever held by two changes at once');
  for (const [i, r] of results.entries()) {
    if (r && typeof r === 'object' && r.ok === false && r.busy) assert.match(String(r.error), /did not run: .*Nothing was changed/, `op ${i} (${kinds[i]}) refusal in words`);
  }
  assert.ok(kinds.includes('tool') && kinds.includes('settle') && kinds.includes('capture'), kinds.join(','));
  // The pending merge settled along the way, or settles now.
  const last = await within(owner.settleLocked(), 10000, 'final settle');
  assert.equal(last.done, true, JSON.stringify(last));
  assert.equal(owner.journal.read(), null);
  assertNothingStuck(owner);
  assert.deepEqual(owner.db.prepare('PRAGMA foreign_key_check').all(), []);
  await w.server.close();
});

// ---- F2 -------------------------------------------------------------------------

async function withRenderer(api, fn) {
  const toasts = [];
  const store = new Map();
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  globalThis.window = { api };
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try { return await fn(toasts); } finally {
    delete globalThis.__SA_TOAST_SPY__; delete globalThis.window; delete globalThis.localStorage;
  }
}

/** ipc-handlers _ownerToolUnderLeases' answer shape for a runBundle result (kept in step by the source check below). */
function ipcShape(r) {
  if (!r.ok) return { ok: false, error: r.error, code: r.code, ...(r.nothingChanged ? { nothingChanged: true } : {}), ...(r.share ? { share: r.share } : {}) };
  const out = { ...r.value, shared: r.share === 'shared', share: r.share };
  if (r.share === 'unknown') { out.applied = false; delete out.undoToken; out.undoable = false; if (r.applyFailed) out.applyFailed = true; if (r.code) out.shareCode = r.code; }
  return out;
}

test('F2 s4: an Undo whose answer never came -> live data unchanged and the toast says "waiting", never "Undone"', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  const boss = H.teammate(w, 'boss');
  await H.shareAll(w, owner, [boss]);
  const m = await owner.toolLocked('merge', { fromId: TWO, toId: ONE, planKey: H.tools.previewMergeArtists({ fromId: TWO, toId: ONE }).planKey }, [ONE, TWO]);
  assert.equal(m.share, 'shared', JSON.stringify(m));
  const before = H.liveDump(owner.db);
  w.server.failNext('bundle_commit', { unknown: true, times: Infinity });
  const u = await owner.toolLocked('undo', { undoToken: m.value.undoToken }, [ONE, TWO], { extra: { commitAttempts: 1 } });
  w.server.stopFailing('bundle_commit');
  assert.equal(u.share, 'unknown', JSON.stringify(u));
  assert.deepEqual(H.liveDump(owner.db), before, 'nothing changed here');
  assert.equal(H.roster().some((a) => a.id === TWO), false, 'the alias is not back yet');
  const answer = ipcShape(u);
  const { runArtistToolUndo, installArtistWindowActions } = await import(pathToFileURL(path.join(ROOT, 'renderer/social/overlays/artist-window-actions.js')).href);
  const { OWNER_TOOL_WORDS } = await import(pathToFileURL(path.join(ROOT, 'renderer/social/adapters/owner-tool-outcome.js')).href);
  await withRenderer({ v2: { tools: { previewMerge() {}, undoArtistTool: async () => answer } } }, async (toasts) => {
    installArtistWindowActions({ state: {}, render() {}, refreshWorkspace: async () => {} });
    await runArtistToolUndo('abcdef123456');
    assert.equal(toasts.length, 1, JSON.stringify(toasts));
    assert.equal(toasts[0].text, OWNER_TOOL_WORDS.unknown);
    assert.doesNotMatch(toasts[0].text, /Undone/);
    toasts.length = 0;
    // Shared -> "Undone"; refused -> the refusal words.
    window.api.v2.tools.undoArtistTool = async () => ({ ok: true, share: 'shared', shared: true });
    await runArtistToolUndo('abcdef123456');
    assert.equal(toasts[0].text, 'Undone — everything is back where it was.');
    toasts.length = 0;
    window.api.v2.tools.undoArtistTool = async () => ({ ok: false, share: 'not_shared', nothingChanged: true, error: 'Undoing a merge or move was not shared. Nothing changed on this computer. Not shared — nothing changed.' });
    await runArtistToolUndo('abcdef123456');
    assert.equal(toasts[0].kind, 'error');
    assert.match(toasts[0].text, /Not shared — nothing changed/);
  });
  // Settles later: the Undo lands.
  const tick = await owner.settleLocked();
  assert.equal(tick.done, true, JSON.stringify(tick));
  assert.equal(H.roster().some((a) => a.id === TWO), true, 'the Undo applied once confirmed');
  await w.server.close();
});

test('F2: the pitch move-back forgets the move only once it applied here; its toast follows the share outcome', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/music/pitching/handlers.js')).href + '?r9');
  const moves = await import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/music/pitching/moves.js')).href);
  const { OWNER_TOOL_WORDS } = await import(pathToFileURL(path.join(ROOT, 'renderer/social/adapters/owner-tool-outcome.js')).href);
  let answer = { ok: true, share: 'unknown', applied: false, undoable: false };
  await withRenderer({ v2: { fixes: { reassignPitchRows: async () => answer } } }, async (toasts) => {
    moves.recordMove({ ids: ['42'], from: 'acct-1', fromName: 'Elias', to: 'acct-2', toName: 'Delia' });
    const ctx = { activeArtistId: 'acct-2', _rerenderWithLoad() {} };
    await mod.undoMove(ctx, { pitchIds: [42], fromAccountId: 'acct-1', toAccountId: 'acct-2', fromArtistName: 'Elias' });
    assert.equal(toasts[0].text, OWNER_TOOL_WORDS.unknown);
    assert.equal(moves.readMoves().length, 1, 'still recorded: the move back is not on this Mac yet');
    toasts.length = 0;
    answer = { ok: false, busy: true, nothingChanged: true, code: 'E_OWNER_TOOL_BUSY', error: 'Moving pitches to another artist did not run: another reorganisation is still running on this computer. Nothing was changed — try again when it finishes.' };
    await mod.undoMove(ctx, { pitchIds: [42], fromAccountId: 'acct-1', toAccountId: 'acct-2', fromArtistName: 'Elias' });
    assert.equal(toasts[0].kind, 'warn');
    assert.match(toasts[0].text, /another reorganisation is still running/);
    assert.equal(moves.readMoves().length, 1);
    toasts.length = 0;
    answer = { ok: true, share: 'shared', shared: true };
    await mod.undoMove(ctx, { pitchIds: [42], fromAccountId: 'acct-1', toAccountId: 'acct-2', fromArtistName: 'Elias' });
    assert.equal(toasts[0].text, 'Moved back to Elias.');
    assert.equal(moves.readMoves().length, 0, 'forgotten once applied');
  });
});

test('F1/F2 wiring: every owner tool and Undo goes through the owner-tool mutex; the settle tick too; no Undo toast skips the outcome', () => {
  const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const ipc = src('electron/ipc-handlers.js');
  assert.match(ipc, /quiesce: \(ids, fn\) => require\('\.\/team\/owner-tool-lock'\)\.quiesceHeld\(ids, fn\)/);
  assert.match(ipc, /const _lockedArtistTool = \(c, label, tool, run\) => _ownerToolLocked\(\[c\.fromId, c\.toId\], label,\s*\(\) => _ownerToolUnderLeases\(\{ accountIds: \[c\.toId, c\.fromId\], label, tool, args: c \}, run\)\);/);
  assert.match(ipc, /TOOLS_MERGE_ARTISTS, _toolHandler\([\s\S]{0,120}_lockedArtistTool\(c, 'Merging artists', 'merge'/);
  assert.match(ipc, /TOOLS_MOVE_ACCOUNT, _toolHandler\([\s\S]{0,120}_lockedArtistTool\(c, 'Moving an account to another artist', 'move'/);
  assert.match(ipc, /const _quiescedPair = \(a, b, fn\) => _ownerToolLocked\(\[a, b\]/);
  assert.match(ipc, /_ownerToolLocked\(\[clean\.fromAccountId, clean\.toAccountId\], 'Moving pitches to another artist'/);
  assert.doesNotMatch(ipc, /quiesced: \[clean\.fromAccountId\]/, 'pitch move no longer holds only `from`');
  assert.match(ipc, /quiesced: Array\.isArray\(quiesced\) \? quiesced : require\('\.\/team\/owner-tool-lock'\)\.heldIds\(\)/);
  const wiring = src('electron/team/team-capture-wiring.js');
  assert.match(wiring, /require\('\.\/owner-tool-lock'\)\.settleBundle\(bDeps\(\)\)/);
  assert.doesNotMatch(wiring, /resumeBundle\(bDeps\(\)\)/);
  const aw = src('renderer/social/overlays/artist-window-actions.js');
  assert.doesNotMatch(aw, /showToast\('info', res\.alreadyUndone \? 'Already undone\.'/);
  assert.match(aw, /ownerToolOutcome\(res, \{ done, failed: 'Couldn’t undo that change\.' \}\)/);
  const ph = src('renderer/social/screens/music/pitching/handlers.js');
  assert.doesNotMatch(ph, /forgetMove\(pitchIds, toAccountId\);\n\s*showToast\('success'/);
  assert.match(ph, /if \(o\.applied\) forgetMove\(pitchIds, toAccountId\);/);
});

// ---- LOW -------------------------------------------------------------------------

test('LOW (a): held for disk space -> the status line, the settle answer and the next tool say the disk words', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  await H.shareAll(w, owner, []);
  const bdir = path.join(H.BASE, 'backups');
  fs.mkdirSync(bdir, { recursive: true });
  fs.chmodSync(bdir, 0o500);
  try {
    const r = await owner.toolLocked('merge', { fromId: TWO, toId: ONE, planKey: H.tools.previewMergeArtists({ fromId: TWO, toId: ONE }).planKey }, [ONE, TWO]);
    assert.equal(r.code, 'E_BUNDLE_DISK', JSON.stringify(r));
    assert.equal(r.words, bundleRun.WORDS.diskShort);
    const st = bundleRun.bundleStatus(owner.deps());
    assert.equal(st.words, bundleRun.WORDS.diskShort, JSON.stringify(st));
    assert.equal(st.cause, 'disk');
    assert.equal(bundleRun.pendingCause(owner.deps()), 'disk');
    const pv2 = H.tools.previewMergeArtists({ fromId: KIT, toId: ONE });
    const r2 = await owner.toolLocked('merge', { fromId: KIT, toId: ONE, planKey: pv2.planKey }, [ONE, KIT]);
    assert.equal(r2.ok, false, JSON.stringify(r2));
    assert.equal(r2.code, 'E_BUNDLE_UNFINISHED');
    assert.match(r2.error, /does not have enough free disk space to finish it here/);
    assert.doesNotMatch(r2.error, /still being confirmed|back online/);
    // Without this process's in-memory note (as after a restart) the journal still says why.
    bundleRun._resetLive();
    const st2 = bundleRun.bundleStatus(owner.deps());
    assert.equal(st2.words, bundleRun.WORDS.diskShort, JSON.stringify(st2));
    const tick = await owner.settleLocked();
    assert.equal(tick.done, false);
    assert.equal(tick.words, bundleRun.WORDS.diskShort, JSON.stringify(tick));
  } finally { fs.chmodSync(bdir, 0o700); }
  const done = await owner.settleLocked();
  assert.equal(done.done, true, JSON.stringify(done));
  assert.equal(owner.journal.read(), null);
  assert.equal(H.roster().some((a) => a.id === TWO), false, 'the merge finished here once there was room');
  // The merged artists go out again (the base publisher's rule) before the server closes.
  await owner.publishChanged();
  await w.server.close();
});

test('LOW (b): removing (or purging a platform of) an artist a pending merge still moves rows of is refused -> nothing lost', async () => {
  fresh();
  const w = await H.world();
  const owner = H.ownerMac(w, { lockWiring: true });
  await H.shareAll(w, owner, []);
  await pendingMerge(w, owner);
  require('../electron/team/bundle-journal')._setDefaultJournal(owner.journal);
  const electron = require('electron');
  electron.ipcMain = electron.ipcMain || { handle() {}, on() {}, removeAllListeners() {}, removeHandler() {} };
  electron.shell = electron.shell || { openExternal: async () => {}, openPath: async () => '' };
  electron.dialog = electron.dialog || {};
  try {
    const ipc = require('../electron/ipc-handlers');
    const two = ipc._pendingReorganisationRefusal(TWO, 'removed');
    assert.equal(two.ok, false);
    assert.equal(two.code, 'E_BUNDLE_UNFINISHED');
    assert.equal(two.nothingChanged, true);
    assert.match(two.error, /^Elias Alias can’t be removed yet: “Tool merge” still has to finish on this computer and it moves Elias Alias’s history\. Nothing was changed/);
    assert.doesNotMatch(two.error, /Nothing was lost/);
    assert.ok(ipc._pendingReorganisationRefusal(ONE, 'changed'));
    assert.equal(ipc._pendingReorganisationRefusal(KIT, 'removed'), null, 'an artist the bundle does not touch is not held');
    const src = fs.readFileSync(path.join(ROOT, 'electron/ipc-handlers.js'), 'utf8');
    assert.match(src, /runExclusive\(async \(\) => \{\s*const held = _pendingReorganisationRefusal\(id, 'removed'\);\s*if \(held\) return held;\s*return store\.removeAccount\(id\);/);
    assert.match(src, /const heldNow = _pendingReorganisationRefusal\(accountId, 'changed'\);/);
    // The alias's social rows are still here; the merge, once settled, carries them over.
    assert.equal(owner.db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?').get(TWO).n, 1);
    const tick = await owner.settleLocked();
    assert.equal(tick.done, true, JSON.stringify(tick));
    assert.equal(owner.db.prepare("SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'tiktok'").get(ONE).n, 1, 'the alias’s readings moved to the target');
    assert.equal(ipc._pendingReorganisationRefusal(TWO, 'removed'), null, 'nothing pending: removal is allowed again');
  } finally { require('../electron/team/bundle-journal')._setDefaultJournal(null); }
  await w.server.close();
});
