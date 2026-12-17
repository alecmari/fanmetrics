'use strict';

// PLAN-SYNC-1.7 U7b: the edition RECEIVER (reader Mac).
//
// checkNow() — at launch and every 30 min (start()) — asks
// edition_heads_since(org, cursor) what changed, then for each changed head
// (the org partition first, so the roster lands before artist rows):
//   1. writer_active must be true (device live AND still the designated writer),
//   2. download editions/<object_path>,
//   3. sha256 of the bytes must equal the head's sha256,
//   4. the ed25519 signature must verify against writer_public_key,
//   5. edition-apply.applyEdition (itself transactional and integrity-checked).
// Any refusal is TYPED (E_EDITION_WRITER_INACTIVE / E_EDITION_HASH /
// E_EDITION_SIGNATURE / applyEdition's codes / relay codes), recorded per
// partition, and changes nothing: the last good data stays on screen.
//
// The cursor only advances past heads that were applied or already current,
// so a refused or failed head is offered again on the next poll.
// Per-partition status (for the U9 reader UI): applied seq, as_of, sha,
// applied at, last check, last error. Persisted as JSON in `statePath`.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { applyEdition, dropArtistPartitions, readOrgTeam, keptLocalRows, recordedOrgs, recordOrgWhereMissing } = require('./edition-apply');
const { verifyEdition } = require('./edition-signature');
const covers = require('./edition-covers');
const build = require('./edition-build');

const POLL_MS = 30 * 60 * 1000;
const BUCKET = 'editions';
// Release 18 safety net: refusals that are skipped for the SAME head (seq and
// file sha256) until the server offers a newer one, so a head that failed the
// post-apply verify (or a shrink check in enforce mode) is never downloaded
// again and again. Cleared by a newer head, a reset, or clearSkip().
const SKIP_CODES = new Set(['E_EDITION_VERIFY', 'E_EDITION_SHRINK']);

function recvError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function loadState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (s && typeof s === 'object' && s.partitions && typeof s.partitions === 'object') return s;
  } catch (_) { /* fresh */ }
  return { cursor: null, lastCheckAt: null, lastError: null, partitions: {} };
}

function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * deps:
 *   relay        edition-relay interface
 *   getContext   async () => { signedIn, orgId }
 *   getDb        () => the reader's node:sqlite handle
 *   statePath    JSON status file (userData/edition-reader-state.json)
 *   userDataDir  optional: covers land in userData/cover-cache-small
 *   applyOptions optional extra applyEdition options (applyRoster/applySettings seams)
 *   onApplied    optional (results) => void, after any partition applied (refresh screens)
 *   clock        { now, setInterval, clearInterval }
 *   pollMs, log
 *   journal      optional (entry) => void: sync-journal record (never throws)
 *   isDeclined   optional (serverKey, seq, sha256) => boolean: a head the user
 *                set aside is skipped (E_EDITION_DECLINED), never downloaded
 *   beforeApply  optional async ({ heads }) => void: once per cycle, before the
 *                first download, when at least one head is new (a pre-apply
 *                snapshot); a throw never stops the cycle
 */
function createEditionReceiver(deps = {}) {
  const relay = deps.relay;
  const clock = deps.clock || {};
  const now = typeof clock.now === 'function' ? clock.now : () => Date.now();
  const setI = clock.setInterval || globalThis.setInterval;
  const clearI = clock.clearInterval || globalThis.clearInterval;
  const pollMs = Number.isFinite(deps.pollMs) ? deps.pollMs : POLL_MS;
  const iso = () => new Date(now()).toISOString();
  let state = loadState(deps.statePath);
  let timer = null;
  let inFlight = null;
  const journal = (entry) => { if (typeof deps.journal === 'function') { try { deps.journal(entry); } catch (_) { /* never fails a check */ } } };
  const declined = (pk, seq, sha) => { try { return typeof deps.isDeclined === 'function' && deps.isDeclined(pk, seq, sha) === true; } catch (_) { return false; } };
  const skipFor = (p, seq, sha) => !!(p && p.skipHead && p.skipHead.seq === seq && p.skipHead.sha256 === sha);
  // 1.8.3 review D3: a head this Mac already tried (and that was refused with a
  // retryable code) is retried every cycle, but its "Before team update" copy
  // was taken before the first attempt: no new copy for the same seq + sha.
  const attemptedFor = (p, seq, sha) => !!(p && p.lastError && p.lastError.seq === seq && sha && p.lastError.sha256 === sha);

  function record(pk, patch) {
    state.partitions[pk] = { ...(state.partitions[pk] || {}), ...patch };
  }

  // R2: the DATABASE is the source of truth for what was applied
  // (edition_reader_state travels with the DB through a backup restore; the
  // JSON file does not). Any partition whose JSON seq/hash the DB does not
  // confirm is forgotten and the cursor resets, so its head is offered again
  // and edition-apply decides against the DB's own applied_seq.
  function syncFromDb() {
    let rows = null;
    try {
      const db = deps.getDb();
      rows = db ? db.prepare('SELECT partition, applied_seq, content_hash FROM edition_reader_state').all() : null;
    } catch (_) { rows = null; }
    if (!rows) return; // no DB / no table: nothing to reconcile against
    const applied = new Map(rows.map((r) => [r.partition, r]));
    let reset = false;
    // fix16 critic N1: an org edition applied without its artist list stored in the
    // DB (an older app version) is offered again; the 'unchanged' apply stores the
    // list and removes any artist partition it does not name.
    if (applied.has('org') && !dbTeam()) {
      for (const pk of Object.keys(state.partitions)) {
        const p = state.partitions[pk];
        if (p && p.localPartition === build.ORG_PARTITION) state.partitions[pk] = { ...p, appliedSeq: null, sha256: null };
      }
      reset = true;
    }
    for (const pk of Object.keys(state.partitions)) {
      const p = state.partitions[pk];
      if (!p || p.appliedSeq == null || p.retired) continue; // retired heads are never in the DB
      const row = p.localPartition ? applied.get(p.localPartition) : null;
      if (!row || Number(row.applied_seq) !== Number(p.appliedSeq)) {
        state.partitions[pk] = { ...p, appliedSeq: row ? Number(row.applied_seq) : null, sha256: null };
        reset = true;
      }
    }
    if (reset) state.cursor = null;
  }

  // The applied org edition's artist list as the DATABASE records it (critic N1),
  // or null. Only a list from this org (or one stored without an org id) counts.
  function dbTeam(orgId) {
    let team = null;
    try { const db = deps.getDb(); team = db ? readOrgTeam(db) : null; } catch (_) { team = null; }
    if (team && orgId && team.orgId && String(team.orgId) !== String(orgId)) return null;
    return team;
  }

  // The artist list that gates artist heads: the DB's first, the JSON cache second.
  function knownArtists(orgId) {
    const team = dbTeam(orgId);
    if (team) return team.artists;
    return Array.isArray(state.orgArtists) ? state.orgArtists : null;
  }

  // True when this Mac last applied `localPartition` from a DIFFERENT writer device.
  function otherLineage(localPartition, writerDeviceId) {
    if (!writerDeviceId) return false;
    return Object.values(state.partitions).some((p) => p && p.localPartition === localPartition
      && p.writerDeviceId && String(p.writerDeviceId) !== String(writerDeviceId));
  }

  // fix16 edition-read-r2-4: a different writer device (a new project, or the
  // writer rebuilt on a fresh profile) restarts seqs at 1. The seq floor only
  // guards against replays WITHIN one writer's lineage, so it is reset for that
  // partition in the DB (applied_seq 0) and the new writer's edition applies.
  // Only after applyEdition refused E_EDITION_STALE and the JSON status shows the
  // partition came from another writer device (otherLineage).
  function resetSeqFloor(partitions) {
    try {
      const db = deps.getDb();
      const upd = db.prepare("UPDATE edition_reader_state SET applied_seq = 0, content_hash = 'reset' WHERE partition = ?");
      for (const p of partitions) upd.run(p);
    } catch (_) { /* no DB: nothing to reset */ }
  }

  // fix16 edition-read-r1-1: the applied org edition's artist list decides which
  // artist heads may apply. Partitions that left it are marked retired (never
  // applied, not re-offered); partitions that came back are offered again.
  let reofferAll = false;
  function noteOrgArtists(artists) {
    if (!Array.isArray(artists)) return;
    state.orgArtists = artists.slice();
    const keep = new Set(artists);
    for (const pk of Object.keys(state.partitions)) {
      const p = state.partitions[pk];
      if (!p || pk === 'org' || !p.localPartition || !/^artist:/.test(p.localPartition)) continue;
      if (!keep.has(p.localPartition) && !p.retired) {
        // The org apply removed its rows: never shown as applied again (critic C3).
        // FU-BOOT rev1: retiredAt dates the removal, so Status says it for a week, not for good.
        state.partitions[pk] = { ...p, retired: true, retiredAt: iso(), appliedSeq: null, retiredSeq: p.appliedSeq ?? null, retiredSha: p.sha256 ?? null, sha256: null };
      } else if (keep.has(p.localPartition) && p.retired) {
        state.partitions[pk] = { ...p, retired: false, retiredAt: null, appliedSeq: null, sha256: null, retiredSeq: null, retiredSha: null };
        reofferAll = true;
      }
    }
  }

  // fix16 server-0010-r2-2 (reader side): the signed manifest must name the seq
  // the head claims and the partition the head maps to: 'org' for the org head,
  // an artist partition for an artist head, and the SAME artist this server key
  // was applied as before (artist A's object replayed under artist B's head).
  // Checked inside the apply transaction (onBeforeCommit), so a mismatch records
  // nothing; null = fine, else the reason.
  function headMismatch(head, manifest) {
    const pk = head.partition_key;
    const seq = Number(head.seq);
    if (!manifest || manifest.seq !== seq) return `the edition says seq ${manifest && manifest.seq}, the server head says ${seq}`;
    const isOrgHead = pk === 'org';
    if (isOrgHead !== (manifest.partition === build.ORG_PARTITION)) return `the server head ${pk} carries the ${manifest.partition} edition`;
    const prev = state.partitions[pk];
    if (!isOrgHead && prev && prev.localPartition && prev.localPartition !== manifest.partition) {
      return `the server head ${pk} was ${prev.localPartition} and now carries ${manifest.partition}`;
    }
    return null;
  }

  function asOfOf(r) {
    try { const a = JSON.parse((r && r.as_of_json) || '{}'); return a && typeof a === 'object' && !Array.isArray(a) ? a : {}; } catch (_) { return {}; }
  }
  // The base (artist) partitions this Mac has applied from a FORMAT-2 edition,
  // read before an apply (formatDowngrade). null = unreadable (fail closed).
  function format2Bases() {
    try {
      const db = deps.getDb();
      const rows = db.prepare("SELECT partition, as_of_json FROM main.edition_reader_state WHERE partition GLOB 'artist:*' AND partition NOT GLOB 'artist:*:*'").all();
      return new Set(rows.filter((r) => asOfOf(r).__format === build.EDITION_FORMAT_SERVICE).map((r) => r.partition));
    } catch (_) { return null; }
  }

  // PLAN-TEAM-SYNC U6 (open item from U4): after cutover a FORMAT-1 base edition
  // must never apply. It carries the artist's streaming rows and its apply
  // deletes every row of the artist, so it would wipe (or roll back) the service
  // partitions this Mac received from teammates. Runs whenever this install
  // receives service editions (build.serviceEditionsEnabled: every install,
  // unless the environment pair turns it off). Checked inside the apply
  // transaction (onBeforeCommit), so a refusal rolls back and changes nothing.
  //
  // Release 18 sync-wire fix 1: "after cutover" for an artist = this Mac holds
  // one of its service partitions AND either (a) it already applied a FORMAT-2
  // base of that artist, or (b) one of those service partitions came from a
  // device other than this base's writer (a teammate's capture). Before the team
  // cutover the only service partitions anywhere are the writer's own seed
  // copies (capture-gate.js holds every other lease), so a format-1 base from
  // that same writer carries the same rows and replaces nothing that matters:
  // it applies, and a partial seed run no longer freezes the seeded artists'
  // social numbers on every reader until the re-run. Unknown sender or writer
  // counts as "another device" (fail closed). null = fine, else the reason.
  function formatDowngrade(db, manifest, head, format2Before) {
    if (!build.serviceEditionsEnabled()) return null;
    if (!manifest || manifest.format !== build.EDITION_FORMAT || manifest.partition === build.ORG_PARTITION) return null;
    const accountId = build.partitionAccountId(manifest.partition);
    if (!accountId) return null;
    const prefix = `${manifest.partition}:`;
    let rows = [];
    try {
      rows = db.prepare('SELECT partition, as_of_json FROM main.edition_reader_state WHERE substr(partition, 1, ?) = ?').all(prefix.length, prefix);
    } catch (_) { rows = []; }
    if (!rows.length) return null;
    // This apply already rewrote the partition's own reader row (onBeforeCommit
    // runs after it), so "applied format 2 before" is read before the apply.
    const hadFormat2 = !(format2Before instanceof Set) || format2Before.has(manifest.partition);
    const writer = head && head.writer_device_id ? String(head.writer_device_id) : null;
    const teammate = rows.some((r) => { const s = asOfOf(r).__sender; return !writer || !s || String(s) !== writer; });
    if (!hadFormat2 && !teammate) return null;
    return `${manifest.partition} already receives per-service streaming editions; this base edition was built as if the team had not switched to shared streaming history, so it would replace them. `
      + 'On the main computer, update Fanmetrics and run Settings › Team › Streaming history › Publish again (nothing is sent twice).';
  }

  function applyOptionsFor(head, ctx, { reset = false, format2Before = null } = {}) {
    const pk = head.partition_key;
    const isOrgHead = pk === 'org';
    const known = isOrgHead ? null : knownArtists(ctx.orgId);
    const allowed = known ? { allowedArtists: known } : {};
    const extraHook = deps.applyOptions && typeof deps.applyOptions.onBeforeCommit === 'function' ? deps.applyOptions.onBeforeCommit : null;
    const extraGuard = deps.applyOptions && typeof deps.applyOptions.guard === 'function' ? deps.applyOptions.guard : null;
    return {
      // fix16 FU-APPLY (merge-move-r2-5): writer_active was checked above, so rows
      // this edition's writer moved from another artist may move here.
      expectedSha256: head.sha256, claimMovedRows: true, ...(deps.applyOptions || {}), ...allowed, orgId: String(ctx.orgId),
      ...(reset ? { force: true, clearCollisions: true } : {}),
      // Safety net U4: the shrink check learns which head it judges (and a reset).
      ...(extraGuard ? { guard: (db, manifest, present, info) => extraGuard(db, manifest, present, { ...(info || {}), reset, head: { partition_key: pk, seq: Number(head.seq), sha256: head.sha256 } }) } : {}),
      onBeforeCommit: (db, manifest, info) => {
        const why = headMismatch(head, manifest);
        if (why) throw recvError('E_EDITION_PARTITION_MISMATCH', why);
        const down = formatDowngrade(db, manifest, head, format2Before);
        if (down) throw recvError('E_EDITION_FORMAT_DOWNGRADE', down);
        if (extraHook) extraHook(db, manifest, info);
      },
    };
  }

  async function processHead(head, ctx, { reset = false } = {}) {
    const pk = head.partition_key;
    const prev = state.partitions[pk] || null;
    const seq = Number(head.seq);
    if (!reset && prev && prev.retired && prev.retiredSeq === seq && prev.retiredSha === head.sha256) {
      record(pk, { lastCheckAt: iso(), lastError: null });
      return { partition: pk, status: 'unchanged' };
    }
    if (!reset && prev && prev.appliedSeq === seq && prev.sha256 === head.sha256) {
      record(pk, { lastCheckAt: iso(), lastError: null });
      return { partition: pk, status: 'unchanged' };
    }
    // D1d: never apply this device's own edition over its live data.
    if (ctx.deviceId && head.writer_device_id && String(head.writer_device_id) === String(ctx.deviceId)) {
      throw recvError('E_EDITION_SELF_HEAD', 'this edition was published by this Mac; it is never applied here');
    }
    // fix16 critic N1 (c): with no known artist list and the org head refused this
    // cycle, artist heads wait: a removed artist must not slip in before the list.
    if (pk !== 'org' && ctx.orgRefused && !knownArtists(ctx.orgId)) {
      throw recvError('E_EDITION_ORG_PENDING', 'waiting for the team\'s artist list before applying artist data');
    }
    if (head.writer_active !== true) throw recvError('E_EDITION_WRITER_INACTIVE', 'the publishing device is no longer the team\'s writer');
    // Safety net: the same head that failed verify / was blocked is not fetched again.
    if (!reset && skipFor(prev, seq, head.sha256)) {
      const e = recvError(prev.skipHead.code, `${pk} update ${seq} was set aside (${prev.skipHead.code}); waiting for a newer one`);
      e.skipped = true;
      throw e;
    }
    if (!reset && declined(pk, seq, head.sha256)) {
      journal({ kind: 'declined', code: 'E_EDITION_DECLINED', partition: (prev && prev.localPartition) || pk, seq, detail: { serverKey: pk } });
      throw recvError('E_EDITION_DECLINED', `${pk} update ${seq} was set aside on this Mac`);
    }
    const bytes = await relay.storage.download(BUCKET, head.object_path);
    if (!Buffer.isBuffer(bytes)) throw recvError('E_EDITION_FILE', 'edition download returned no bytes');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha !== head.sha256) throw recvError('E_EDITION_HASH', 'edition bytes do not match the published hash');
    if (!verifyEdition(bytes, head.signature, head.writer_public_key)) {
      throw recvError('E_EDITION_SIGNATURE', 'edition is not signed by the team\'s writer device');
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-recv-'));
    try {
      const file = path.join(tmpDir, 'edition.sqlite.gz');
      fs.writeFileSync(file, bytes);
      const applyOpts = applyOptionsFor(head, ctx, { reset, format2Before: format2Bases() });
      let r = await applyEdition(deps.getDb(), file, applyOpts);
      if (!r.ok && r.code === 'E_EDITION_STALE' && r.partition && otherLineage(r.partition, head.writer_device_id)) {
        resetSeqFloor([r.partition]);
        r = await applyEdition(deps.getDb(), file, applyOpts);
      }
      // Paths that commit nothing ('unchanged', 'retired') are checked here too.
      if (r.ok && r.status !== 'applied') {
        const why = headMismatch(head, { seq: r.seq, partition: r.partition });
        if (why) throw recvError('E_EDITION_PARTITION_MISMATCH', why);
      }
      if (!r.ok) {
        // The org rows committed but a sidecar failed: its artist list still holds.
        if (r.applied && r.partition === build.ORG_PARTITION) noteOrgArtists(r.artists);
        if (SKIP_CODES.has(r.code)) {
          record(pk, { skipHead: { seq, sha256: head.sha256, code: r.code, partition: r.partition || null, at: iso(), message: r.message || null, ...(r.verify ? { verify: r.verify } : {}), ...(r.shrink ? { shrink: r.shrink } : {}) } });
          if (r.code === 'E_EDITION_VERIFY') {
            const v = r.verify || {};
            journal({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: r.partition || pk, seq, message: r.message, detail: { serverKey: pk, check: v.check || null, table: v.table || null, mode: v.mode || 'enforce' } });
          }
        }
        const err = recvError(r.code || 'E_EDITION_APPLY', r.message || 'edition refused');
        // FU-APPLY: which partition clashes, how many rows, in which tables.
        if (r.collision) err.collision = r.collision;
        throw err;
      }
      noteVerifyWarnings(head, r);
      return await recordResult(head, r, ctx, prev);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Warn-mode verify findings of an applied edition go to the journal.
  function noteVerifyWarnings(head, r) {
    const list = r && r.verify && Array.isArray(r.verify.warnings) ? r.verify.warnings : [];
    for (const w of list.slice(0, 5)) {
      journal({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: r.partition || head.partition_key, seq: Number(head.seq), message: w.message, detail: { serverKey: head.partition_key, check: w.check || null, table: w.table || null, mode: 'warn' } });
    }
  }

  // The status bookkeeping of one applied (or retired / unchanged) base head.
  async function recordResult(head, r, ctx, prev) {
    const pk = head.partition_key;
    const seq = Number(head.seq);
    const isOrgHead = pk === 'org';
    {
      if (r.status === 'retired') {
        record(pk, {
          // critic C3: a retired head is remembered by retiredSeq/retiredSha, never as
          // applied, so no reader screen counts an artist the team removed.
          localPartition: r.partition, artistId: head.artist_id || null, appliedSeq: null, sha256: null,
          retiredSeq: seq, retiredSha: head.sha256,
          writerDeviceId: head.writer_device_id || null, retired: true, retiredAt: (prev && prev.retired && prev.retiredAt) || iso(), lastCheckAt: iso(), lastError: null,
        });
        return { partition: pk, status: 'retired', localPartition: r.partition, seq };
      }
      if (r.partition === build.ORG_PARTITION) noteOrgArtists(r.artists);
      if (r.partition === build.ORG_PARTITION && Array.isArray(r.dropped) && r.dropped.length) {
        // Critic N2 / excellence: the reader's own rows left naming a removed artist.
        state.keptLocalRows = { partitions: r.dropped.slice(), tables: r.keptLocalRows || {}, at: iso() };
      }
      // One status entry per local partition: an older server key for it (a former
      // writer's lineage) is forgotten, so it can never vouch for a later seq reset.
      for (const k of Object.keys(state.partitions)) {
        if (k !== pk && state.partitions[k] && state.partitions[k].localPartition === r.partition) delete state.partitions[k];
      }
      // FU-APPLY: partitions that gave rows to this one wait for their own next edition.
      if (r.movedRows) {
        for (const [lp, tables] of Object.entries(r.movedRows)) {
          for (const k of Object.keys(state.partitions)) {
            if (state.partitions[k] && state.partitions[k].localPartition === lp) record(k, { movedOut: tables, movedOutAt: iso() });
          }
        }
      }
      record(pk, {
        localPartition: r.partition,
        artistId: head.artist_id || null,
        // server-0010-r2-2: seq and as_of from the SIGNED manifest; manifest_meta
        // (unsigned) only feeds display hints below.
        appliedSeq: r.seq,
        sha256: head.sha256,
        sizeBytes: Number(head.size_bytes) || null,
        asOf: r.asOf || {},
        writerHead: head.manifest_meta ? head.manifest_meta.writer_head || null : null,
        builtAt: head.manifest_meta ? head.manifest_meta.built_at || null : null,
        committedAt: head.committed_at || null,
        writerDeviceId: head.writer_device_id || null,
        appliedAt: iso(),
        lastCheckAt: iso(),
        lastError: null,
        skipHead: null,
        movedOut: null,
        movedOutAt: null,
        coversError: null,
        coversMismatched: null,
        retired: false,
        retiredAt: null,
        retiredSeq: null,
        retiredSha: null,
        hidden: false,
        hiddenAt: null,
        // fix16 edition-read-r1-5: reader-held rows the swap replaced, per table (never silent).
        // fix16 mop-up: sticky with its time, so the next (clean) apply half an hour
        // later does not erase the only record of the loss before anyone saw it.
        ...(r.readerOnly && Object.keys(r.readerOnly).length
          ? { readerRowsReplaced: r.readerOnly, readerRowsReplacedAt: iso() }
          : {}),
        // roles-welcome-r2-6: artists this Mac holds that the team's list does not name.
        ...(isOrgHead ? { localOnlyArtists: Number.isInteger(r.localOnlyArtists) ? r.localOnlyArtists : null } : {}),
      });
      let coverResult = null;
      if (deps.userDataDir && !isOrgHead && head.artist_id && /^artist:/.test(r.partition)) {
        try {
          coverResult = await covers.receiveCovers({
            relay, db: deps.getDb(), userDataDir: deps.userDataDir, orgId: ctx.orgId,
            scopeId: head.artist_id, accountId: build.partitionAccountId(r.partition),
            expected: r.covers || {}, // R3: sha256s from the signed manifest
          });
          if (coverResult && coverResult.mismatched && coverResult.mismatched.length) {
            record(pk, { coversError: 'E_EDITION_COVER_HASH', coversMismatched: coverResult.mismatched.slice(0, 20) });
          }
        } catch (e) {
          record(pk, { coversError: e.code || 'E_EDITION_COVERS' });
        }
      }
      return { partition: pk, status: r.status, localPartition: r.partition, seq, covers: coverResult, dropped: r.dropped || [], clearedCollisions: r.clearedCollisions || null, movedRows: r.movedRows || null };
    }
  }

  // ---- r11: an artist the server stopped showing this user -------------------
  // The server's visibility decision (artist_access, can_see_artist) is
  // authoritative. An artist this Mac received whose heads the server no longer
  // lists for this user (a restriction added after it arrived) is removed here,
  // exactly like an artist the team removed: its rows (and its service
  // partitions) leave, reader-local rows are parked. A stale invisible copy
  // never blocks an owner's reorganisation into an artist the user CAN see, and
  // never keeps numbers the user may no longer read. Only from a successful,
  // non-empty answer, so a failed read or an emptied server never empties the Mac. When the restriction lifts, the artist's
  // current head is offered again (Review 6 F2 `fresh`) and applies from scratch.
  //   heads  every CURRENT head the server lists for this user (since null)
  // -> [{ artistId, localPartition }] removed now.
  function hideArtists(heads) {
    const list = Array.isArray(heads) ? heads : [];
    if (!list.some((h) => h && typeof h.partition_key === 'string')) return []; // an empty answer (a rebuilt server) never empties this Mac
    const visible = new Set(list.filter((h) => h && h.partition_key !== 'org' && h.artist_id).map((h) => String(h.artist_id)));
    const gone = [];
    for (const [pk, p] of Object.entries(state.partitions)) {
      if (!p || pk === 'org' || !/^artist:[^:]+$/.test(pk) || typeof p.localPartition !== 'string' || !/^artist:[^:]+$/.test(p.localPartition)) continue;
      const artistId = p.artistId ? String(p.artistId) : pk.slice('artist:'.length);
      if (visible.has(artistId)) {
        if (p.hidden) record(pk, { hidden: false, hiddenAt: null });
        continue;
      }
      if (p.retired || p.hidden) continue;
      gone.push({ pk, artistId, localPartition: p.localPartition });
    }
    // Task 7 fix round 1 (F2): an artist partition this Mac holds that no status
    // entry names (the status file was lost: nothing maps it to a server artist).
    // Once every artist the server lists maps to its local partition, a held
    // partition none of them is was not listed, and leaves the same way.
    const unnamed = [];
    const named = new Set(Object.values(state.partitions).map((p) => p && p.localPartition).filter((lp) => typeof lp === 'string'));
    const mapped = list.filter((h) => h && h.partition_key !== 'org' && h.artist_id)
      .every((h) => state.partitions[h.partition_key] && typeof state.partitions[h.partition_key].localPartition === 'string');
    if (mapped) {
      let held = [];
      try {
        held = deps.getDb().prepare("SELECT partition FROM edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%'").all().map((r) => r.partition);
      } catch (_) { held = []; }
      for (const lp of held) if (/^artist:[^:]+$/.test(lp) && !named.has(lp)) unnamed.push(lp);
    }
    if (!gone.length && !unnamed.length) return [];
    try {
      const db = deps.getDb();
      // r12 F1: the artists this Mac still holds and the server still shows
      // can hold the hidden artists' parked rows (an artist-role reader has
      // no 'org' row); with none, they wait on a reserved row, never discarded.
      const goneParts = new Set([...gone.map((g) => g.localPartition), ...unnamed]);
      const keep = [...new Set(Object.values(state.partitions)
        .filter((p) => p && !p.retired && !p.hidden && typeof p.localPartition === 'string' && /^artist:[^:]+$/.test(p.localPartition) && !goneParts.has(p.localPartition))
        .map((p) => p.localPartition))];
      // Task 7 fix round 2: a record parked from a row with no org record takes the org this Mac is on.
      if (db) dropArtistPartitions(db, { only: [...goneParts], keep, org: state.orgId ? String(state.orgId) : null });
    } catch (e) {
      // Busy: nothing changed; the next check tries again.
      state.lastError = { code: /locked|busy/i.test(String(e && e.message)) ? 'E_EDITION_BUSY' : 'E_EDITION_APPLY', message: (e && e.message) || String(e), at: iso() };
      try { saveState(deps.statePath, state); } catch (_) { /* status only */ }
      return [];
    }
    const at = iso();
    for (const g of gone) {
      record(g.pk, { hidden: true, hiddenAt: at, appliedSeq: null, sha256: null, lastError: null, movedOut: null, movedOutAt: null });
    }
    if (Array.isArray(state.visibleArtists)) {
      const ids = new Set(gone.map((g) => g.artistId));
      state.visibleArtists = state.visibleArtists.filter((a) => !ids.has(String(a)));
    }
    try { saveState(deps.statePath, state); } catch (_) { /* status only */ }
    if (typeof deps.onApplied === 'function') {
      try {
        deps.onApplied([...gone.map((g) => ({ partition: g.pk, status: 'hidden', localPartition: g.localPartition, dropped: [g.localPartition] })),
          ...unnamed.map((lp) => ({ partition: lp, status: 'hidden', localPartition: lp, dropped: [lp] }))]);
      } catch (_) { /* ignore */ }
    }
    return [...gone.map((g) => ({ artistId: g.artistId, localPartition: g.localPartition })), ...unnamed.map((lp) => ({ artistId: null, localPartition: lp }))];
  }

  // ---- PLAN-TEAM-SYNC §5.3b: bundle heads (the service receiver applies them) ----
  // deps.bundleClaims (optional) async () => Set of server partition keys whose
  // CURRENT head belongs to a bundle closure this Mac has not applied yet, or
  // null (no bundle receiver: every base head is applied here as before). A
  // claimed head is never applied alone: the bundle receiver applies it with
  // the rest of its closure in one transaction and records it here
  // (recordBundleBase), so this receiver only steps past it.

  /** The apply options for a base head the bundle receiver applies; throws a typed refusal. */
  function prepareBundleBase(head, ctx) {
    if (!ctx || !ctx.signedIn || !ctx.orgId) throw recvError('E_EDITION_BUSY', 'this computer is not receiving team updates right now');
    if (ctx.deviceId && head.writer_device_id && String(head.writer_device_id) === String(ctx.deviceId)) {
      throw recvError('E_EDITION_SELF_HEAD', 'this edition was published by this Mac; it is never applied here');
    }
    if (head.writer_active !== true) throw recvError('E_EDITION_WRITER_INACTIVE', 'the publishing device is no longer the team\'s writer');
    const { expectedSha256: _sha, ...opts } = applyOptionsFor(head, ctx, { format2Before: format2Bases() });
    return opts;
  }

  /** True when this Mac already holds exactly this base head (applied or retired). */
  function bundleBaseApplied(head) {
    const p = state.partitions[head.partition_key];
    if (!p) return false;
    const seq = Number(head.seq);
    if (p.retired) return p.retiredSeq === seq && p.retiredSha === head.sha256;
    return p.appliedSeq === seq && p.sha256 === head.sha256;
  }

  /** After the bundle committed: record a base head it applied. Never throws. */
  async function recordBundleBase(head, r, ctx) {
    try {
      const out = await recordResult(head, r, ctx || {}, state.partitions[head.partition_key] || null);
      saveState(deps.statePath, state);
      return out;
    } catch (_) { return null; }
  }

  async function cycle() {
    const ctx = await deps.getContext();
    if (!ctx || !ctx.signedIn || !ctx.orgId) return { status: 'skipped', reason: 'signed_out' };
    // D1e: the designated writer never applies editions, whoever asks.
    if (ctx.isWriter === true) return { status: 'skipped', reason: 'is_writer' };
    if (Object.hasOwn(ctx, 'role') && ctx.role !== 'reader') return { status: 'skipped', reason: 'not_reader' };
    // fix16 edition-read-r2-2: the JSON status and the DB seq floors belong to ONE
    // org. On a switch the cursor and partitions start over, and every applied
    // seq floor is reset, so the new org's heads are all offered and its org
    // edition applies (and drops the old org's artists) instead of reading stale.
    // Critic excellence: the org the DB's team list came from also counts, so a
    // lost status file does not hide a switch.
    // Task 7 fix round 2 (O4): the status file and the server agree on the org.
    const agreed = !!state.orgId && String(state.orgId) === String(ctx.orgId);
    let prevOrg = state.orgId || null;
    if (!prevOrg) {
      let t = null;
      try { const db = deps.getDb(); t = db ? readOrgTeam(db) : null; } catch (_) { t = null; }
      prevOrg = t && t.orgId ? t.orgId : null;
    }
    // Task 7 fix round 1 (caveat 2b): an artist-role reader has no team list; the
    // org each received base artist row records (edition-apply ORG_KEY) also
    // counts. Fix round 2 (O2, O3): a switch only when no such row records the
    // signed-in org and every one that records an org names the same other org.
    if (!prevOrg) {
      let orgs = [];
      try { const db = deps.getDb(); orgs = db ? [...recordedOrgs(db)].map(String) : []; } catch (_) { orgs = []; }
      prevOrg = orgs.length === 1 && orgs[0] !== String(ctx.orgId) ? orgs[0] : null;
    }
    if (prevOrg && String(prevOrg) !== String(ctx.orgId)) {
      // critic C6: the previous org's artists leave with the switch (they are not
      // the new org's), even before the new org publishes its first org edition.
      // 1.9 task 7: and no parked record of the previous org stays, in the same
      // transaction (orgSwitch), so none is re-linked into the new org's rows.
      let dropped = [];
      try {
        const db = deps.getDb();
        dropped = db ? dropArtistPartitions(db, { setTeam: null, orgSwitch: String(ctx.orgId) }) : [];
      } catch (e) {
        const code = /locked|busy/i.test(String(e && e.message)) ? 'E_EDITION_BUSY' : 'E_EDITION_APPLY';
        state.lastError = { code, message: (e && e.message) || String(e), at: iso() };
        saveState(deps.statePath, state);
        return { status: 'error', code }; // state.orgId is unchanged: the switch is retried next check
      }
      let rows = [];
      try { rows = deps.getDb().prepare('SELECT partition FROM edition_reader_state').all().map((r) => r.partition); } catch (_) { rows = []; }
      resetSeqFloor(rows);
      let kept = {};
      try { kept = keptLocalRows(deps.getDb(), dropped); } catch (_) { kept = {}; }
      state = { cursor: null, lastCheckAt: null, lastError: null, partitions: {}, previousOrg: { orgId: prevOrg, dropped, keptLocalRows: kept, at: iso() } };
    }
    state.orgId = String(ctx.orgId);
    reofferAll = false;
    syncFromDb();
    // Task 7 fix round 2 (O4): on a cycle where the status file and the server
    // agree, every row the status names as applied (after syncFromDb: an entry
    // whose DB row is gone is no longer applied, and an entry's appliedSeq is
    // set to the seq the DB row holds, so the seqs are not checked against the
    // status file's) records this org if it does not yet (a Mac upgraded from
    // 1.8 or 476865eb), and (fix round 3, R3-2) every parked record with no org
    // gets this org, so a later real switch can tell them apart. Busy: nothing
    // written, the next cycle tries again.
    if (agreed) {
      const held = Object.values(state.partitions)
        .filter((p) => p && p.appliedSeq != null && !p.retired && typeof p.localPartition === 'string')
        .map((p) => p.localPartition);
      try { const db = deps.getDb(); if (db) recordOrgWhereMissing(db, String(ctx.orgId), held); } catch (_) { /* next cycle */ }
    }
    const checkedAt = iso();
    let heads;
    try {
      heads = await relay.rpc('edition_heads_since', { p_org_id: ctx.orgId, p_since: state.cursor });
    } catch (e) {
      state.lastCheckAt = checkedAt;
      state.lastError = { code: e.code || 'E_EDITION_CHECK', message: e.message, at: checkedAt };
      saveState(deps.statePath, state);
      return { status: 'error', code: state.lastError.code };
    }
    const list = (Array.isArray(heads) ? heads : []).slice()
      .sort((a, b) => (a.partition_key === 'org' ? -1 : b.partition_key === 'org' ? 1 : 0)
        || String(a.committed_at).localeCompare(String(b.committed_at)) || String(a.partition_key).localeCompare(String(b.partition_key)));
    // Review 6 F2: the artists this Mac may see come from the server each
    // cycle. An artist that became visible (a restriction lifted) has heads
    // older than the cursor: its CURRENT head is offered now, outside the
    // cursor run, and it counts as seen only once that head was handled.
    let fresh = [];
    let visibleNow = null;
    let fullListSeen = null;
    const artistOfHead = (h) => (h && h.partition_key !== 'org' && h.artist_id ? String(h.artist_id) : null);
    if (state.cursor == null) {
      visibleNow = new Set(list.map(artistOfHead).filter(Boolean));
    } else {
      try {
        const full = await relay.rpc('edition_heads_since', { p_org_id: ctx.orgId, p_since: null });
        const fullList = Array.isArray(full) ? full : [];
        fullListSeen = fullList;
        visibleNow = new Set(fullList.map(artistOfHead).filter(Boolean));
        const seen = new Set(Array.isArray(state.visibleArtists) ? state.visibleArtists : []);
        const inList = new Set(list.map((h) => h.partition_key));
        fresh = fullList.filter((h) => artistOfHead(h) && !seen.has(artistOfHead(h)) && !inList.has(h.partition_key))
          .sort((a, b) => String(a.committed_at).localeCompare(String(b.committed_at)) || String(a.partition_key).localeCompare(String(b.partition_key)));
      } catch (e) {
        state.lastCheckAt = checkedAt;
        state.lastError = { code: e.code || 'E_EDITION_CHECK', message: e.message, at: checkedAt };
        saveState(deps.statePath, state);
        return { status: 'error', code: state.lastError.code };
      }
    }
    // r11: artists the server no longer shows this user leave this Mac first,
    // so their stale copy never blocks a head of an artist the user can see.
    hideArtists(state.cursor == null ? list : fullListSeen);
    const results = [];
    const failed = new Set();
    const headCtx = { ...ctx, orgRefused: false };
    // §5.3b: heads of an unapplied bundle closure are the bundle receiver's.
    let claimed = null;
    if (typeof deps.bundleClaims === 'function' && [...list, ...fresh].some((h) => h && h.partition_key !== 'org')) {
      try {
        claimed = await deps.bundleClaims();
      } catch (e) {
        state.lastCheckAt = checkedAt;
        state.lastError = { code: e.code || 'E_EDITION_CHECK', message: e.message, at: checkedAt };
        saveState(deps.statePath, state);
        return { status: 'error', code: state.lastError.code };
      }
    }
    // Safety net: one pre-apply hook per cycle, before the first download.
    if (typeof deps.beforeApply === 'function') {
      const pending = [...list, ...fresh].filter((h) => h && !(claimed && claimed.has(h.partition_key)) && isNewHead(h));
      if (pending.length) {
        try { await deps.beforeApply({ heads: pending.map((h) => ({ partition_key: h.partition_key, seq: Number(h.seq), sha256: h.sha256 })) }); } catch (_) { /* never stops the cycle */ }
      }
    }
    for (const head of list) {
      if (claimed && claimed.has(head.partition_key)) {
        results.push({ partition: head.partition_key, status: 'bundle' });
        continue;
      }
      try {
        results.push(await processHead(head, headCtx));
      } catch (e) {
        const code = e.code || 'E_EDITION_APPLY';
        if (head.partition_key === 'org') headCtx.orgRefused = true;
        record(head.partition_key, { lastCheckAt: checkedAt, lastError: { code, message: e.message, seq: Number(head.seq), sha256: head.sha256 || null, at: checkedAt, ...(e.collision ? { collision: e.collision } : {}) } });
        results.push({ partition: head.partition_key, status: 'refused', code });
        failed.add(head);
      }
    }
    // fix16 mop-up (merge-move-r2-5): when the writer moved rows between two
    // artists (a merge, a move, an Undo), the new owner's head can be offered
    // before the old owner's, and it clashes with the ids that stale partition
    // still holds. Once a later head of this cycle applied (and released those
    // ids), each artist head that clashed is tried once more, in this cycle,
    // instead of waiting for the next poll.
    const progressed = (r) => r && (r.status === 'applied' || (Array.isArray(r.dropped) && r.dropped.length));
    for (let i = 0; i < list.length; i += 1) {
      const head = list[i];
      if (!failed.has(head) || head.partition_key === 'org' || results[i].code !== 'E_EDITION_COLLISION') continue;
      // Only a head tried AFTER this one can have released the ids it clashed
      // with; an earlier one (the org head always sorts first) applied before
      // this attempt, so retrying for it re-downloads an inherent clash for
      // nothing (fix16 mop-up C5).
      if (!results.some((r, j) => j > i && progressed(r))) continue;
      try {
        results[i] = await processHead(head, headCtx);
        failed.delete(head);
        record(head.partition_key, { lastError: null });
      } catch (e) {
        const code = e.code || 'E_EDITION_APPLY';
        record(head.partition_key, { lastCheckAt: checkedAt, lastError: { code, message: e.message, seq: Number(head.seq), sha256: head.sha256 || null, at: checkedAt, ...(e.collision ? { collision: e.collision } : {}) } });
        results[i] = { partition: head.partition_key, status: 'refused', code };
      }
    }
    // Review 6 F2: newly visible artists' current heads (never move the cursor).
    const notYet = new Set();
    for (const head of fresh) {
      if (claimed && claimed.has(head.partition_key)) { results.push({ partition: head.partition_key, status: 'bundle' }); continue; }
      try {
        results.push(await processHead(head, headCtx));
      } catch (e) {
        const code = e.code || 'E_EDITION_APPLY';
        record(head.partition_key, { lastCheckAt: checkedAt, lastError: { code, message: e.message, seq: Number(head.seq), sha256: head.sha256 || null, at: checkedAt, ...(e.collision ? { collision: e.collision } : {}) } });
        results.push({ partition: head.partition_key, status: 'refused', code });
        notYet.add(artistOfHead(head));
      }
    }
    for (const head of list) if (failed.has(head) && artistOfHead(head)) notYet.add(artistOfHead(head));
    if (visibleNow) state.visibleArtists = [...visibleNow].filter((a) => !notYet.has(a)).sort();
    // The cursor advances through the contiguous run of good heads (commit
    // order) and stops before the first refused one, so it is offered again.
    for (const head of list.slice().sort((x, y) => String(x.committed_at).localeCompare(String(y.committed_at)))) {
      if (failed.has(head)) break;
      if (head.committed_at) state.cursor = String(head.committed_at);
    }
    if (reofferAll) state.cursor = null; // an artist came back to the org list: offer its head again
    for (const pk of Object.keys(state.partitions)) state.partitions[pk].lastCheckAt = checkedAt;
    state.lastCheckAt = checkedAt;
    const refused = results.filter((r) => r.status === 'refused');
    state.lastError = refused.length ? { code: refused[0].code, at: checkedAt } : null;
    saveState(deps.statePath, state);
    // An unchanged org edition that removed artists (critic N1) changes screens too.
    const applied = results.filter((r) => r.status === 'applied' || (Array.isArray(r.dropped) && r.dropped.length));
    if (applied.length && typeof deps.onApplied === 'function') {
      try { deps.onApplied(applied); } catch (_) { /* a UI refresh never fails a check */ }
    }
    return { status: refused.length ? 'partial' : 'ok', results };
  }

  /**
   * edition-read-r1-3: "Replace this Mac's data with the team's" for one
   * partition (the server key from status().partitions, or a local partition
   * such as 'artist:<account id>'). Re-downloads that partition's current head
   * and applies it with clearCollisions (the caller took the backup first).
   * Refuses while a check runs. -> { ok, error, partition, status }
   */
  function resetPartition(partition) {
    if (inFlight) return Promise.resolve({ ok: false, error: 'E_EDITION_BUSY' });
    inFlight = (async () => {
      const ctx = await deps.getContext();
      if (!ctx || !ctx.signedIn || !ctx.orgId || ctx.isWriter === true || (Object.hasOwn(ctx, 'role') && ctx.role !== 'reader')) {
        return { ok: false, error: 'E_NOT_READER' };
      }
      let heads;
      try { heads = await relay.rpc('edition_heads_since', { p_org_id: ctx.orgId, p_since: null }); } catch (e) { return { ok: false, error: e.code || 'E_EDITION_CHECK' }; }
      const list = Array.isArray(heads) ? heads : [];
      // FU-APPLY (critic L2): a partition that never applied has no localPartition
      // yet; its clash names it (lastError.collision.partition, from the verified edition).
      const byLocal = Object.keys(state.partitions).filter((k) => {
        const p = state.partitions[k];
        return p && (p.localPartition === partition || (p.lastError && p.lastError.collision && p.lastError.collision.partition === partition));
      });
      const head = list.find((h) => h.partition_key === partition) || list.find((h) => byLocal.includes(h.partition_key)) || null;
      if (!head) return { ok: false, error: 'E_EDITION_NO_HEAD' };
      // §5.3b: a head of an owner's bundle this Mac has not applied yet is
      // never applied alone, not even by a reset: it arrives with its closure.
      let claimed = null;
      if (typeof deps.bundleClaims === 'function') {
        try { claimed = await deps.bundleClaims(); } catch (e) { return { ok: false, error: e.code || 'E_EDITION_CHECK' }; }
      }
      if (claimed && claimed.has(head.partition_key)) return { ok: false, error: 'E_SERVICE_BUNDLE_HELD', partition: head.partition_key };
      const at = iso();
      try {
        const res = await processHead(head, { ...ctx, orgRefused: false }, { reset: true });
        // FU-APPLY: the heads that were waiting on this Mac's own rows (a clash, or
        // artist heads held back while the org head clashed) are tried again now,
        // without waiting for the next poll. Never with clearCollisions: only the
        // partition the reader chose is reset.
        const retried = [];
        const waiting = new Set(['E_EDITION_COLLISION', 'E_EDITION_ORG_PENDING']);
        const others = list.filter((h) => h !== head && !(claimed && claimed.has(h.partition_key)) && state.partitions[h.partition_key]
          && state.partitions[h.partition_key].lastError && waiting.has(state.partitions[h.partition_key].lastError.code))
          .sort((a, b) => (a.partition_key === 'org' ? -1 : b.partition_key === 'org' ? 1 : 0) || String(a.partition_key).localeCompare(String(b.partition_key)));
        const rctx = { ...ctx, orgRefused: false };
        const applied = res.status === 'applied' ? [res] : [];
        for (const h of others) {
          try {
            const rr = await processHead(h, rctx);
            if (rr.status === 'applied') applied.push(rr);
            retried.push({ partition: h.partition_key, status: rr.status });
          } catch (e) {
            const c = e.code || 'E_EDITION_APPLY';
            if (h.partition_key === 'org') rctx.orgRefused = true;
            record(h.partition_key, { lastCheckAt: at, lastError: { code: c, message: e.message, seq: Number(h.seq), sha256: h.sha256 || null, at, ...(e.collision ? { collision: e.collision } : {}) } });
            retried.push({ partition: h.partition_key, status: 'refused', code: c });
          }
        }
        // critic L2: the top-level error is recomputed from the partitions still
        // refused (retired ones never count), never kept from an earlier failure.
        const still = Object.values(state.partitions).find((p) => p && !p.retired && p.lastError);
        state.lastError = still ? { code: still.lastError.code, at: still.lastError.at || at } : null;
        saveState(deps.statePath, state);
        if (applied.length && typeof deps.onApplied === 'function') { try { deps.onApplied(applied); } catch (_) { /* ignore */ } }
        return { ok: true, error: null, partition: head.partition_key, status: res.status, localPartition: res.localPartition || null, clearedCollisions: res.clearedCollisions || null, retried };
      } catch (e) {
        const code = e.code || 'E_EDITION_APPLY';
        record(head.partition_key, { lastCheckAt: at, lastError: { code, message: e.message, seq: Number(head.seq), sha256: head.sha256 || null, at, ...(e.collision ? { collision: e.collision } : {}) } });
        saveState(deps.statePath, state);
        return { ok: false, error: code, partition: head.partition_key };
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  // A head this cycle would download and may apply for the first time (not
  // applied, retired, skipped, declined, or already tried and refused at this
  // seq + sha: review D3).
  function isNewHead(h) {
    const p = state.partitions[h.partition_key] || null;
    const seq = Number(h.seq);
    if (p && p.retired && p.retiredSeq === seq && p.retiredSha === h.sha256) return false;
    if (p && p.appliedSeq === seq && p.sha256 === h.sha256) return false;
    if (skipFor(p, seq, h.sha256) || declined(h.partition_key, seq, h.sha256)) return false;
    if (attemptedFor(p, seq, h.sha256)) return false;
    return true;
  }

  /**
   * Safety net: forget the set-aside head of `partition` (a server key or a
   * local partition), so its current head is fetched again on the next check
   * (the user accepted a shrink, or chose to retry). -> number of entries cleared.
   */
  function clearSkip(partition) {
    let n = 0;
    for (const [pk, p] of Object.entries(state.partitions)) {
      if (!p || !p.skipHead) continue;
      if (pk !== partition && p.localPartition !== partition && p.skipHead.partition !== partition) continue;
      state.partitions[pk] = { ...p, skipHead: null };
      n += 1;
    }
    if (n) {
      state.cursor = null;
      try { saveState(deps.statePath, state); } catch (_) { /* status only */ }
    }
    return n;
  }

  function checkNow() {
    if (inFlight) return inFlight;
    inFlight = cycle().finally(() => { inFlight = null; });
    return inFlight;
  }

  function start() {
    if (timer) return;
    checkNow().catch(() => {});
    timer = setI(() => { checkNow().catch(() => {}); }, pollMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) { clearI(timer); timer = null; }
  }

  // `retired` lists the artist partitions the team removed (archived or deleted),
  // so a reader screen can say so instead of counting them (critic C3).
  function getStatus() {
    const out = JSON.parse(JSON.stringify(state));
    out.retired = Object.values(out.partitions || {}).filter((p) => p && p.retired && p.localPartition).map((p) => p.localPartition).sort();
    return out;
  }

  return { start, stop, checkNow, resetPartition, isBusy: () => inFlight !== null, status: getStatus, prepareBundleBase, bundleBaseApplied, recordBundleBase, hideArtists, clearSkip };
}

module.exports = { POLL_MS, createEditionReceiver };
