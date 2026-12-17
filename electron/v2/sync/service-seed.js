'use strict';

// PLAN-TEAM-SYNC U9 (§1.8 cutover, owner gates G3/G4): publish the history this
// Mac already holds as the FIRST shared copy (seq 1) of every
// 'artist:<id>:<service>' partition the team server has no head for yet.
//
// Why: a format-2 base edition carries no service-owned rows (§1.3). A Mac that
// joins after the cutover (the boss's Mac mini) therefore gets streaming and
// pitch history ONLY from service editions. Captures publish seq 1 on their
// own, but an artist x service nobody has captured since the switch has no head
// at all, so its months of history would never reach the team. The seed fills
// exactly those gaps, once.
//
// Owner-only and explicit (Settings > Team, behind a confirmation). Never runs
// on its own. Rules:
//   * refused unless BOTH team-sync flags are on (format 2 on this Mac: G3 needs
//     every install on format 2, and this Mac is the one that publishes),
//     E_SEED_FLAGS_OFF; the capture lock and the service publisher must be
//     connected, E_SEED_NOT_CONNECTED;
//   * refused unless this Mac is the server-confirmed evidence writer,
//     E_SEED_NOT_WRITER (the server refuses a seed lease to anyone else too:
//     E_LEASE_SEED_REFUSED);
//   * refused when the team server lacks migration 0012 (capture_leases_status)
//     or 0013 (edition_heads_since_v2), E_SEED_SERVER_NOT_READY;
//   * refused offline / signed out, E_SEED_OFFLINE / E_SEED_SIGNED_OUT;
//   * idempotent: a partition that already has a server head is left alone and
//     counted as "already there"; one with no rows on this Mac is skipped; a
//     second run is a no-op;
//   * fix round 2: "already there" is checked against this Mac's rows. When the
//     head is this Mac's own copy (its self record names the head's seq) but
//     the rows here changed since (the main computer captures unleased before
//     the cutover), the partition is 'changed' and the run sends the newer
//     rows as the next seq, under a capture lease the seed itself asks for
//     (seedUpdate: the pre-cutover gate lets the seed through). A run that
//     sent everything checks again (a fresh plan) before it reports success,
//     so a write that landed while it ran is never left behind by the
//     (irreversible) cutover;
//   * each partition is published under its own SEED lease (0012 kind 'seed':
//     the evidence writer only, and only while the partition has no head; the
//     check and the lease are one server transaction, so a teammate who shared
//     first turns the seed into "already there", never into an overwrite).
//     acquire -> catch-up (no head: nothing applied) -> runCommit(publish seq 1,
//     F1 retries + landed check) -> release, on EVERY path;
//   * nothing local is written except the publisher's own self record of the
//     head it committed (edition_reader_state), exactly as after a capture.
//
// plan()  is the dry run (default for the UI): the partitions, their row
//         counts and whether the team already has them. Reads only (its one
//         server call that can create anything is edition_artist_ensure, the
//         idempotent artist mapping every base publish already makes).
// run()   publishes the missing ones, with progress().
//
// Pure: relay, context, database, lease manager and publisher seams are
// injected (edition-sync-service wires the real ones; tests pass PGlite).

const reg = require('./edition-tables');
const svcBuild = require('./service-edition-build');

const SERVICE_LABEL = Object.freeze({
  spotify: 'Spotify', apple: 'Apple Music', amazon: 'Amazon Music', pandora: 'Pandora', pitches: 'Pitches',
});
// Relay / lease codes that mean "the team server could not be reached".
const OFFLINE_CODES = new Set([
  'E_RELAY_OFFLINE', 'E_RELAY_PAUSED', 'E_RELAY_TIMEOUT', 'E_RELAY_CONFIG', 'E_LEASE_OFFLINE', 'E_LEASE_TIMEOUT',
  'E_IDENTITY_NO_SESSION',
]);
const SEED_PUBLISH_RETRY_MS = 30 * 1000;

function codeOf(err) {
  if (!err) return null;
  const code = typeof err.code === 'string' ? err.code : null;
  if (code && /^E_(LEASE|SERVICE|SEED)_/.test(code)) return code;
  const m = /\b(E_(?:LEASE|SERVICE|EDITION|IDENTITY|DEVICE)_[A-Z_]+)\b/.exec(String(err.message || ''));
  if (m && (!code || code === 'E_RELAY_HTTP' || code === 'E_RELAY_UNREADABLE')) return m[1];
  return code || (m ? m[1] : null);
}

// A server without the RPC (PostgREST 404 / PGRST202): the migration is absent.
function isMissingRpc(err) {
  if (!err) return false;
  if (Number(err.status) === 404) return true;
  return /PGRST202|could not find the function|no such rpc/i.test(String(err.message || ''));
}

function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }
function serviceLabel(service) { return SERVICE_LABEL[service] || String(service || 'this service'); }

/** The words for a refusal of the whole run (never a raw code). */
function refusalWords(code) {
  switch (code) {
    case 'E_SEED_SYNC_OFF':
      return 'Sharing with the team is off on this Mac, or it is not signed in, so nothing can be published. Turn on “Share numbers with the team” first.';
    case 'E_SEED_FLAGS_OFF':
      return 'Streaming captures are switched off on this Mac, so there is nothing to publish to. Turn on “Streaming captures on this Mac” in Settings › Team, then restart Fanmetrics and run this again. Every computer on the team needs the same version before this runs.';
    case 'E_SEED_NOT_CONNECTED':
      return 'Team streaming sync is not connected on this Mac yet. Sign in to your team and wait for the first sync, then try again.';
    case 'E_SEED_SIGNED_OUT':
      return 'Sign in to your team first. History is published to the team server, so this Mac has to be signed in.';
    case 'E_SEED_NOT_WRITER':
      return 'Only the team’s main computer (the one that runs the social sweeps) can publish its streaming history. Nothing was sent from this Mac.';
    case 'E_SEED_SERVER_NOT_READY':
      return 'The team server is not ready for shared streaming history yet (its update for capture locks and per-service sharing is missing). Nothing was sent.';
    case 'E_SEED_OFFLINE':
      return 'Needs a connection. This Mac can’t reach the team server right now, so nothing was sent.';
    case 'E_SEED_BUSY':
      return 'Already publishing. Wait for the current run to finish.';
    case 'E_SEED_CAPTURE_RUNNING':
      return 'A capture is running on this computer. Finish or close it, then run this again.';
    case 'E_SEED_WRITE_ACTIVE':
      return 'A sweep or a capture window on this Mac is still saving streaming or pitch numbers. Let it finish (close the capture window), then run this again. Nothing was sent.';
    default:
      return 'The team server did not answer as expected, so nothing was sent. Try again in a moment.';
  }
}

/** Why one partition was not published, in words. */
function itemWords(code, holder) {
  if (code === 'E_LEASE_HELD') {
    const who = holder && holder.user ? holder.user : 'someone on your team';
    return `${who} is using that login right now`;
  }
  if (code === 'E_SERVICE_SERVER_RESET') return 'this Mac remembers shared numbers the team server no longer has; reset team streaming sync first';
  if (code === 'E_SERVICE_BUNDLE_HELD') return 'an earlier reorganisation of this artist has not finished arriving';
  if (code === 'E_SERVICE_NO_ARTIST') return 'this artist is not on the team yet';
  if (code === 'E_SEED_UNREADABLE') return 'this Mac could not read its own history for it';
  if (code === 'E_SEED_CHANGED') return 'this Mac collected more while it was being published';
  if (OFFLINE_CODES.has(code)) return 'the team server could not be reached';
  return 'the team server refused it';
}

/**
 * The one honest sentence a run ends with.
 *   counts { published, already, empty, failed: [{ artist, service, reason }], stopped }
 */
function resultText({ published = 0, updated = 0, already = 0, failed = [], stopped = false, remaining = 0, unverified = false } = {}) {
  const parts = [];
  const fresh = Math.max(0, published - updated);
  if (fresh > 0) parts.push(`Published ${plural(fresh, 'history', 'histories')} to the team (one per artist and service).`);
  if (updated > 0) parts.push(`Updated ${plural(updated, 'history', 'histories')} the team already had with what this Mac collected after its first copy.`);
  if (already > 0) parts.push(`${already} already had history on the team and ${already === 1 ? 'was' : 'were'} left alone.`);
  if (failed.length) {
    const list = failed.slice(0, 4).map((f) => `${f.artist} · ${serviceLabel(f.service)} (${f.reason})`).join('; ');
    const more = failed.length > 4 ? `; and ${failed.length - 4} more` : '';
    parts.push(`${failed.length} ${failed.length === 1 ? 'wasn’t' : 'weren’t'} published: ${list}${more}.`);
  }
  if (stopped) parts.push(`Stopped early: the team server could not be reached, so ${plural(remaining, 'history was', 'histories were')} not tried.`);
  if (unverified) parts.push('This Mac could not check afterwards that the team has everything.');
  if (failed.length || stopped || unverified) parts.push('Run this again later; it only sends what is still missing.');
  if (!parts.length) return 'Nothing to publish: this Mac holds no streaming or pitch history that the team is missing.';
  if (published === 0 && !failed.length && !stopped) return `Nothing to publish: ${parts.join(' ')}`;
  return parts.join(' ');
}

// Release 18 sync-wire: the switch-over words that follow a run's result
// (edition-sync-service records the cutover only after a run with zero
// failed partitions). Exact strings are pinned by tests.
const CUTOVER_DONE_WORDS = 'Team switched to shared streaming history. Teammates can start streaming captures once their Macs receive the next team update.';
const CUTOVER_ALREADY_WORDS = 'The team already uses shared streaming history.';
const CUTOVER_INCOMPLETE_WORDS = 'The team has not switched to shared streaming history yet. That happens once every artist and service above is published; until then streaming captures wait on every Mac, and teammates keep receiving this Mac’s numbers as before.';
const CUTOVER_WRITE_ACTIVE_WORDS = 'Everything was published, but a sweep or a capture window on this Mac was still saving, so the team has not switched to shared streaming history yet. Run this again when it finishes; nothing is sent twice.';
const CUTOVER_CHANGED_WORDS = 'This Mac collected more while it was being published, so the team has not switched to shared streaming history yet. Run this again; it only sends what is still missing.';
const CUTOVER_UNVERIFIED_WORDS = 'This Mac could not check afterwards that the team has everything, so the team has not switched to shared streaming history yet. Run this again later; nothing is sent twice.';
const CUTOVER_NOT_SAVED_WORDS = 'Everything was published, but this Mac could not record the switch to shared streaming history. Run this again; nothing is sent twice.';

/** cutover ({ done, already?, reason? }) -> the sentence to add, or null. */
function cutoverText(cutover) {
  if (!cutover || typeof cutover !== 'object') return null;
  if (cutover.done === true) return cutover.already === true ? CUTOVER_ALREADY_WORDS : CUTOVER_DONE_WORDS;
  if (cutover.reason === 'incomplete') return CUTOVER_INCOMPLETE_WORDS;
  if (cutover.reason === 'not_saved') return CUTOVER_NOT_SAVED_WORDS;
  if (cutover.reason === 'write_active') return CUTOVER_WRITE_ACTIVE_WORDS;
  if (cutover.reason === 'changed') return CUTOVER_CHANGED_WORDS;
  if (cutover.reason === 'unverified') return CUTOVER_UNVERIFIED_WORDS;
  return null; // a refused run already says why
}

/**
 * deps:
 *   relay            edition-relay interface (rpc)
 *   getContext       async () => { signedIn, orgId, installId, deviceId, isWriter }
 *   getDb            () => this Mac's database handle (read for the plan)
 *   flagsOn          () => true when both team-sync flags are on (format 2)
 *   lease            () => the capture lease manager (acquire / runCommit / release / current)
 *   catchUp          async (partition, lease, { artistId }) => throws { code } on refusal
 *   publishNow       async (partition, commitCtx) => publisher result ({ ok:false, code } on failure)
 *   landed           optional async (partition) => { landed: true|false|null, result? }
 *   resolveArtistId  async (accountId) => server artist uuid | null
 *   listAccounts     optional () => [{ id, name }] (default: unarchived accounts)
 *   services         optional list (default: every service partition kind)
 *   publishRetryMs, sleep, now, log, teamCapture (test seams)
 */
function createServiceSeed(deps = {}) {
  const log = deps.log || { info() {}, warn() {}, error() {} };
  const services = Array.isArray(deps.services) && deps.services.length ? deps.services.filter((s) => reg.SERVICES.includes(s)) : [...reg.SERVICES];
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  let running = null;
  let progress = { state: 'idle', done: 0, total: 0, current: null, startedAt: null, finishedAt: null, result: null };

  function setProgress(patch, onProgress) {
    progress = { ...progress, ...patch };
    if (typeof onProgress === 'function') { try { onProgress(snapshot()); } catch (_) { /* never breaks the run */ } }
  }
  function snapshot() { return JSON.parse(JSON.stringify(progress)); }

  function refuse(code, extra = {}) { return { ok: false, code, message: refusalWords(code), ...extra }; }

  function listAccounts() {
    if (typeof deps.listAccounts === 'function') return (deps.listAccounts() || []).filter((a) => a && typeof a.id === 'string' && a.id);
    const db = deps.getDb();
    let rows;
    try {
      rows = db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE, id').all();
    } catch (_) {
      rows = db.prepare('SELECT id, name FROM accounts ORDER BY name COLLATE NOCASE, id').all();
    }
    return rows.map((r) => ({ id: String(r.id), name: r.name ? String(r.name) : '' }));
  }

  // The checks every plan and run starts with -> { ok, ctx, heads } | refusal.
  async function preflight() {
    let flags = false;
    try { flags = typeof deps.flagsOn === 'function' ? deps.flagsOn() === true : false; } catch (_) { flags = false; }
    if (!flags) return refuse('E_SEED_FLAGS_OFF');
    const mgr = typeof deps.lease === 'function' ? deps.lease() : null;
    if (!mgr || typeof mgr.acquire !== 'function' || typeof mgr.runCommit !== 'function'
      || typeof deps.publishNow !== 'function' || typeof deps.catchUp !== 'function' || !deps.relay) {
      return refuse('E_SEED_NOT_CONNECTED');
    }
    let ctx = null;
    try { ctx = await deps.getContext(); } catch (_) { ctx = null; }
    if (!ctx || ctx.signedIn !== true || !ctx.orgId || !ctx.installId) return refuse('E_SEED_SIGNED_OUT');
    if (ctx.isWriter !== true) return refuse('E_SEED_NOT_WRITER');
    // 0012 and 0013 on the server: both RPCs answer (read-only, STABLE).
    let heads;
    try {
      await deps.relay.rpc('capture_leases_status', { p_org_id: ctx.orgId });
      heads = await deps.relay.rpc('edition_heads_since_v2', { p_org_id: ctx.orgId, p_since: null });
    } catch (err) {
      if (isMissingRpc(err)) return refuse('E_SEED_SERVER_NOT_READY');
      const code = codeOf(err);
      if (!code || OFFLINE_CODES.has(code)) return refuse('E_SEED_OFFLINE', { cause: code || null });
      return refuse('E_SEED_SERVER_ERROR', { cause: code });
    }
    if (!Array.isArray(heads)) return refuse('E_SEED_SERVER_ERROR', { cause: 'E_EDITION_CHECK' });
    return { ok: true, ctx, heads };
  }

  /**
   * The dry run. -> { ok: true, items: [{ accountId, artist, service, partition, rows,
   *   state: 'missing' | 'shared' | 'no_artist' }], missing, shared, rows } | refusal.
   * Partitions with no rows on this Mac are not listed (there is nothing to send).
   */
  async function plan() {
    const pre = await preflight();
    if (!pre.ok) return pre;
    const headSeq = new Map(pre.heads.filter((h) => h && typeof h.partition_key === 'string').map((h) => [h.partition_key, Number(h.seq)]));
    const db = deps.getDb();
    const items = [];
    for (const acc of listAccounts()) {
      let artistId;
      let resolved = false;
      for (const service of services) {
        let rows = 0;
        let localHash = null;
        try {
          const h = svcBuild.servicePartitionHash(db, acc.id, service);
          rows = Object.values(h.tables).reduce((n, t) => n + Number(t.rows || 0), 0);
          localHash = h.content_hash || null;
        } catch (err) {
          // Fix round 1: an unreadable partition is NOT "no rows". It may hold
          // history the team never got, and a run that skipped it could record
          // the (irreversible) cutover. It is listed and counted as a failure.
          log.warn(`[service-seed] could not read ${acc.id}:${service}: ${err && err.message}`);
          items.push({ accountId: acc.id, artist: acc.name || 'This artist', service, partition: reg.servicePartition(acc.id, service), rows: null, state: 'unreadable' });
          continue;
        }
        if (rows === 0) continue;
        if (!resolved) {
          resolved = true;
          try { artistId = await deps.resolveArtistId(acc.id); } catch (err) {
            const code = codeOf(err);
            if (!code || OFFLINE_CODES.has(code)) return refuse('E_SEED_OFFLINE', { cause: code || null });
            artistId = null;
          }
        }
        const base = { accountId: acc.id, artist: acc.name || 'This artist', service, partition: reg.servicePartition(acc.id, service), rows };
        if (!artistId) { items.push({ ...base, state: 'no_artist' }); continue; }
        const key = `artist:${artistId}:${service}`;
        let state = 'missing';
        if (headSeq.has(key)) state = changedSinceOwnCopy(db, base.partition, headSeq.get(key), localHash, pre.ctx.deviceId) ? 'changed' : 'shared';
        items.push({ ...base, artistId: String(artistId), state });
      }
    }
    const missing = items.filter((i) => i.state === 'missing');
    return {
      ok: true, items, missing: missing.length, changed: items.filter((i) => i.state === 'changed').length,
      shared: items.filter((i) => i.state === 'shared').length,
      noArtist: items.filter((i) => i.state === 'no_artist').length,
      unreadable: items.filter((i) => i.state === 'unreadable').length,
      rows: missing.reduce((n, i) => n + i.rows, 0),
    };
  }

  // Fix round 2: the server head is this Mac's own copy (its self record names
  // the head's seq) and the rows here no longer hash to it. A head a teammate
  // moved past this Mac (self record older) or one this Mac holds no record of
  // is left alone: the receiver brings it here, nothing is sent over it.
  function changedSinceOwnCopy(db, partition, seq, localHash, deviceId) {
    if (!localHash || !Number.isFinite(seq) || !deviceId) return false;
    let row = null;
    try { row = db.prepare('SELECT applied_seq, content_hash, as_of_json FROM main.edition_reader_state WHERE partition = ?').get(partition) || null; } catch (_) { row = null; }
    if (!row || Number(row.applied_seq) !== seq || typeof row.content_hash !== 'string' || !row.content_hash) return false;
    let asOf = null;
    try { asOf = JSON.parse(row.as_of_json || '{}'); } catch (_) { asOf = null; }
    if (!asOf || String(asOf.__sender || '') !== String(deviceId)) return false;
    return row.content_hash !== localHash;
  }

  // One partition under its own seed lease (a 'changed' one under a capture
  // lease: the server grants a seed lease only while there is no head).
  //   -> { outcome: 'published' | 'already' | 'empty' | 'failed' | 'offline' | 'busy', code?, reason? }
  async function seedOne(item, mgr) {
    let res;
    try {
      res = item.state === 'changed'
        ? await mgr.acquire({ service: item.service, accountId: item.accountId, artistId: item.artistId, kind: 'capture', seedUpdate: true })
        : await mgr.acquire({ service: item.service, accountId: item.accountId, artistId: item.artistId, kind: 'seed' });
    } catch (err) {
      res = { ok: false, code: codeOf(err) || 'E_LEASE_OFFLINE' };
    }
    if (!res || !res.ok || !res.lease) {
      const code = (res && res.code) || 'E_LEASE_OFFLINE';
      // The server checks "no head yet" inside the acquire: a teammate shared first.
      if (code === 'E_LEASE_SEED_REFUSED') return { outcome: 'already', code };
      if (code === 'E_LEASE_BUSY') return { outcome: 'busy', code };
      if (OFFLINE_CODES.has(code)) return { outcome: 'offline', code };
      return { outcome: 'failed', code, reason: itemWords(code, res && res.holder) };
    }
    try {
      try {
        // A 'changed' partition keeps this Mac's newer rows (the head is its own copy).
        await deps.catchUp(item.partition, res.lease, { artistId: item.artistId, ...(item.state === 'changed' ? { keepOwnNewer: true } : {}) });
      } catch (err) {
        const code = codeOf(err) || 'E_SERVICE_CATCHUP';
        if (OFFLINE_CODES.has(code)) return { outcome: 'offline', code };
        return { outcome: 'failed', code, reason: itemWords(code) };
      }
      let shared = null;
      const r = await mgr.runCommit(async (cctx) => {
        const { publishWithRetry } = require('../../team/service-lease-run');
        shared = await publishWithRetry({ partition: item.partition, ctx: cctx, accountId: item.accountId, lease: mgr }, {
          teamCapture: {
            teamConfig: () => ({
              servicePublisher: {
                publishNow: (partition, c) => deps.publishNow(partition, c),
                ...(typeof deps.landed === 'function' ? { landed: (partition) => deps.landed(partition) } : {}),
              },
            }),
          },
          publishRetryMs: Number.isFinite(deps.publishRetryMs) ? deps.publishRetryMs : SEED_PUBLISH_RETRY_MS,
          ...(typeof deps.sleep === 'function' ? { sleep: deps.sleep } : {}),
          now,
          log,
        });
        return shared;
      });
      if (!r || !r.ok) {
        const code = (r && r.code) || 'E_LEASE_COMMIT_FAILED';
        if (OFFLINE_CODES.has(code)) return { outcome: 'offline', code };
        return { outcome: 'failed', code, reason: itemWords(code) };
      }
      if (shared && shared.shared) {
        const st = shared.result && shared.result.status;
        if (st === 'unchanged') return { outcome: item.state === 'changed' ? 'already' : 'empty' };
        return { outcome: 'published', seq: shared.result ? shared.result.seq : null, ...(item.state === 'changed' ? { updated: true } : {}) };
      }
      const code = (shared && shared.code) || 'E_SERVICE_NOT_SHARED';
      if (shared && shared.landedUnknown) return { outcome: 'failed', code, reason: 'the team server did not confirm it; the next run checks again' };
      if (OFFLINE_CODES.has(code)) return { outcome: 'offline', code };
      // A teammate's head landed between the acquire and the commit (only an
      // expired seed lease allows that): the team has history, nothing is lost.
      if (code === 'E_SERVICE_BASE_STALE') return { outcome: 'already', code };
      return { outcome: 'failed', code, reason: itemWords(code) };
    } finally {
      try { await mgr.release('released'); } catch (_) { /* best effort: the server expires it */ }
    }
  }

  /**
   * Publish every missing partition. Never concurrent with itself.
   * -> { ok: true, published, already, empty, failed: [...], stopped, text, items }
   *  | refusal ({ ok: false, code, message })
   */
  async function run({ onProgress = null } = {}) {
    if (running) return refuse('E_SEED_BUSY');
    running = (async () => {
      setProgress({ state: 'planning', done: 0, total: 0, current: null, startedAt: new Date(now()).toISOString(), finishedAt: null, result: null }, onProgress);
      const p = await plan();
      if (!p.ok) {
        setProgress({ state: 'idle', result: p, finishedAt: new Date(now()).toISOString() }, onProgress);
        return p;
      }
      const todo = p.items.filter((i) => i.state === 'missing' || i.state === 'changed');
      const tally = {
        published: 0, updated: 0, already: p.shared, empty: 0, failed: [], stopped: false, remaining: 0, unverified: false,
      };
      for (const i of p.items.filter((x) => x.state === 'no_artist')) {
        tally.failed.push({ artist: i.artist, service: i.service, code: 'E_SERVICE_NO_ARTIST', reason: itemWords('E_SERVICE_NO_ARTIST') });
      }
      for (const i of p.items.filter((x) => x.state === 'unreadable')) {
        tally.failed.push({ artist: i.artist, service: i.service, code: 'E_SEED_UNREADABLE', reason: itemWords('E_SEED_UNREADABLE') });
      }
      const outcomes = [];
      setProgress({ state: 'running', total: todo.length, done: 0 }, onProgress);
      for (let k = 0; k < todo.length; k += 1) {
        const item = todo[k];
        setProgress({ current: { artist: item.artist, service: item.service, label: serviceLabel(item.service) } }, onProgress);
        const out = await seedOne(item, deps.lease());
        outcomes.push({ accountId: item.accountId, service: item.service, rows: item.rows, ...out });
        if (out.outcome === 'published') { tally.published += 1; if (out.updated) tally.updated += 1; }
        else if (out.outcome === 'already') tally.already += 1;
        else if (out.outcome === 'empty') tally.empty += 1;
        else if (out.outcome === 'offline' || out.outcome === 'busy') {
          // Every later partition would fail the same way: stop, say so.
          tally.stopped = out.outcome === 'offline';
          tally.remaining = todo.length - k;
          if (out.outcome === 'busy') {
            const r = refuse('E_SEED_CAPTURE_RUNNING', { published: tally.published });
            setProgress({ state: 'done', done: k, current: null, result: r, finishedAt: new Date(now()).toISOString() }, onProgress);
            return { ...r, ...tally, items: outcomes, text: `${tally.published ? `${resultText(tally)} ` : ''}${r.message}` };
          }
          break;
        } else tally.failed.push({ artist: item.artist, service: item.service, code: out.code, reason: out.reason });
        setProgress({ done: k + 1 }, onProgress);
      }
      // Fix round 2: a run that sent everything checks again before it says
      // so (the cutover follows a run with zero failures and is permanent).
      // Anything still missing or changed now was written while the run went;
      // a check that cannot be made leaves the run unverified.
      if (!tally.failed.length && !tally.stopped) {
        let again = null;
        try { again = await plan(); } catch (_) { again = null; }
        if (!again || again.ok !== true) tally.unverified = true;
        else {
          for (const i of again.items) {
            if (i.state === 'missing' || i.state === 'changed') tally.failed.push({ artist: i.artist, service: i.service, code: 'E_SEED_CHANGED', reason: itemWords('E_SEED_CHANGED') });
            else if (i.state === 'unreadable') tally.failed.push({ artist: i.artist, service: i.service, code: 'E_SEED_UNREADABLE', reason: itemWords('E_SEED_UNREADABLE') });
            else if (i.state === 'no_artist') tally.failed.push({ artist: i.artist, service: i.service, code: 'E_SERVICE_NO_ARTIST', reason: itemWords('E_SERVICE_NO_ARTIST') });
          }
        }
      }
      const out = {
        ok: true, published: tally.published, updated: tally.updated, already: tally.already, empty: tally.empty, failed: tally.failed,
        stopped: tally.stopped, remaining: tally.remaining, items: outcomes, text: resultText(tally),
        ...(tally.unverified ? { unverified: true } : {}),
      };
      log.info(`[service-seed] published ${out.published}, already ${out.already}, failed ${out.failed.length}${out.stopped ? ', stopped offline' : ''}`);
      setProgress({ state: 'done', current: null, result: { ok: true, text: out.text }, finishedAt: new Date(now()).toISOString() }, onProgress);
      return out;
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  }

  return { plan, run, progress: snapshot, isRunning: () => !!running };
}

module.exports = {
  createServiceSeed, resultText, refusalWords, cutoverText, SERVICE_LABEL,
  CUTOVER_DONE_WORDS, CUTOVER_ALREADY_WORDS, CUTOVER_INCOMPLETE_WORDS, CUTOVER_NOT_SAVED_WORDS,
};
