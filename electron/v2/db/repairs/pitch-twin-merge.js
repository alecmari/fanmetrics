'use strict';

// pitch-twin-merge.js — the D5 merge, as a guarded one-shot data repair.
// Owner-approved 2026-09-27 (optimize-16 held-writes): "approve D5" and "remove
// SubmitHub duplicates" (MORNING-DECISIONS §2 + the SubmitHub no-song rule).
//
// WHAT IT MERGES — exactly what the read-time identity already folds
// (electron/v2/read-models/_pitch-dedupe.js dedupePitchRows), so the stored
// rows end up equal to what every screen already shows:
//   - 'identity'           the D5 key: account | platform | curator first line
//                          (tier line dropped, slug≡title folded) | playlist |
//                          track | pitch day. Daily Playlists twins (table path
//                          "Curator\nStandard" vs API path "Curator") and
//                          SubmitHub slug-vs-title twins ("jon-g" vs "Jon G.").
//   - 'song_level'         SubmitHub per-song summary copies with no curator and
//                          no playlist (same release, track, day and status).
//   - 'submithub_no_song'  a SubmitHub row with NO song folded into its ONE
//                          matching row that names the song (same curator,
//                          playlist, pitch day, decision day, decision and
//                          feedback; unique both ways — see planNoSongFolds).
// Delia's 3 Groover rows (no curator, no release) are NOT folded, exactly as
// read time leaves them.
//
// HOW (per group, inside ONE transaction for the whole repair):
//   1. log the verbatim base row and every twin row to pitch_twin_merge_log
//      (migration 060) — the undo record;
//   2. DELETE the twins;
//   3. UPDATE the base row to the merged values read time already shows:
//      date_pitched = earliest across the group, date_resolved = earliest among
//      the rows carrying the winning status, release_id = the base's own link
//      or, when it has none, the first twin link. The base is the
//      latest-inserted row carrying the winning status (accepted > rejected >
//      pending) — or, after a no-song fold, the latest song-named winner — so
//      "the later-inserted value wins" for playlist size, feedback, etc.
// pitch_status_events are left alone (read time folds them; MORNING-DECISIONS
// §2 "leave the events alone"). Nothing references pitch_submissions.id.
// Migration 091: the log also records each row's global pitch_uid.
//
// SAFETY: planPitchTwinMerge() is a pure read (the dry run). applyPitchTwinMerge
// must run inside the caller's transaction (repairs/index.js). The repair
// refuses — and stays pending — when any pitch row originated on ANOTHER peer
// (team sync would resurrect or contradict a deletion it did not make).

const { dedupePitchRows, pitchIdentityKey } = require('../../read-models/_pitch-dedupe');

const REPAIR_NAME = '060_pitch_twin_merge';

function _trackBlank(v) {
  return v == null || String(v).trim() === '';
}

function _selfPeerId(db) {
  try {
    const row = db.prepare("SELECT peer_id FROM sync_local_identity WHERE id = 'self'").get();
    return row && typeof row.peer_id === 'string' ? row.peer_id : null;
  } catch (_) { return null; }
}

function _foreignOriginCount(db) {
  const self = _selfPeerId(db);
  try {
    const row = db.prepare(
      'SELECT COUNT(*) AS n FROM pitch_submissions WHERE origin_peer_id IS NOT NULL AND (? IS NULL OR origin_peer_id <> ?)'
    ).get(self, self);
    return Number(row && row.n) || 0;
  } catch (_) { return 0; } // column absent (pre-031 DB): no foreign rows possible
}

/**
 * planPitchTwinMerge(db) → dry run.
 * { groups: [{ accountId, platformKey, baseId, twinIds, rules, updates }],
 *   rowsBefore, rowsAfter, twinsRemoved, byAccountPlatform: { [acct|plat]: {...} } }
 */
function planPitchTwinMerge(db) {
  const all = db.prepare('SELECT * FROM pitch_submissions ORDER BY id').all();
  const byId = new Map(all.map((r) => [r.id, r]));
  const byAccount = new Map();
  for (const r of all) {
    if (!byAccount.has(r.account_id)) byAccount.set(r.account_id, []);
    byAccount.get(r.account_id).push(r);
  }

  const groups = [];
  const tally = {};
  const bump = (acct, plat, k, n) => {
    const key = `${acct}|${plat}`;
    if (!tally[key]) tally[key] = { accountId: acct, platformKey: plat, rowsBefore: 0, rowsAfter: 0, twinsRemoved: 0, noSongFolded: 0 };
    tally[key][k] += n;
  };

  for (const [acct, rows] of byAccount) {
    for (const r of rows) bump(acct, r.platform_key, 'rowsBefore', 1);
    const { rows: merged } = dedupePitchRows(rows);
    for (const m of merged) {
      bump(acct, m.platform_key, 'rowsAfter', 1);
      if (!Array.isArray(m.twinIds) || m.twinIds.length < 2) continue;
      const base = byId.get(m.id);
      const twins = m.twinIds.filter((id) => id !== m.id).map((id) => byId.get(id)).filter(Boolean);
      const groupRule = pitchIdentityKey(base) == null ? 'song_level' : 'identity';
      const rules = {};
      rules[base.id] = groupRule;
      for (const t of twins) {
        rules[t.id] = (m.noSongFolded && _trackBlank(t.track_title)) ? 'submithub_no_song' : groupRule;
      }
      let releaseId = base.release_id;
      if (releaseId == null) {
        const withLink = twins.find((t) => t.release_id != null);
        if (withLink) releaseId = withLink.release_id;
      }
      // Only a REAL merged date replaces the base's value: when every row is
      // blank the merged value is null, and the base keeps its own blank ('' is
      // the write model's UNIQUE-key sentinel and must not become NULL).
      const updates = {};
      if (m.date_pitched != null && m.date_pitched !== base.date_pitched) updates.date_pitched = m.date_pitched;
      if (m.date_resolved != null && m.date_resolved !== base.date_resolved) updates.date_resolved = m.date_resolved;
      if ((releaseId ?? null) !== (base.release_id ?? null)) updates.release_id = releaseId;
      groups.push({ accountId: acct, platformKey: base.platform_key, baseId: base.id, twinIds: twins.map((t) => t.id), rules, updates, base, twins });
      bump(acct, base.platform_key, 'twinsRemoved', twins.length);
      if (m.noSongFolded) bump(acct, base.platform_key, 'noSongFolded', m.noSongFolded);
    }
  }

  const twinsRemoved = groups.reduce((n, g) => n + g.twinIds.length, 0);
  return {
    groups,
    rowsBefore: all.length,
    rowsAfter: all.length - twinsRemoved,
    twinsRemoved,
    byAccountPlatform: tally,
  };
}

/**
 * applyPitchTwinMerge(db, { now }) — call INSIDE a transaction.
 * Returns the plan summary (no row objects) plus { refused } when skipped.
 */
function applyPitchTwinMerge(db, { now = new Date().toISOString() } = {}) {
  const foreign = _foreignOriginCount(db);
  if (foreign > 0) {
    const err = new Error(`pitch twin merge refused: ${foreign} pitch row(s) originated on another peer`);
    err.code = 'E_REPAIR_FOREIGN_ORIGIN';
    throw err;
  }
  const plan = planPitchTwinMerge(db);
  // Migration 091: the log names pitches by their global uid too (the integer
  // ids are this Mac's own). A pre-091 DB logs without the uid columns.
  const withUid = _logHasUid(db);
  const log = db.prepare(withUid ? `
    INSERT INTO pitch_twin_merge_log
      (repair, account_id, platform_key, group_base_id, role, original_id, rule, row_json, logged_at, group_base_uid, original_uid)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ` : `
    INSERT INTO pitch_twin_merge_log
      (repair, account_id, platform_key, group_base_id, role, original_id, rule, row_json, logged_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const uidArgs = (baseUid, ownUid) => (withUid ? [baseUid ?? null, ownUid ?? null] : []);
  const del = db.prepare('DELETE FROM pitch_submissions WHERE id = ?');
  for (const g of plan.groups) {
    log.run(REPAIR_NAME, g.accountId, g.platformKey, g.baseId, 'base', g.baseId, g.rules[g.baseId], JSON.stringify(g.base), now, ...uidArgs(g.base.pitch_uid, g.base.pitch_uid));
    for (const t of g.twins) {
      log.run(REPAIR_NAME, t.account_id, t.platform_key, g.baseId, 'twin', t.id, g.rules[t.id], JSON.stringify(t), now, ...uidArgs(g.base.pitch_uid, t.pitch_uid));
    }
    for (const t of g.twins) del.run(t.id);
    const cols = Object.keys(g.updates);
    if (cols.length) {
      db.prepare(`UPDATE pitch_submissions SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
        .run(...cols.map((c) => g.updates[c]), g.baseId);
    }
  }
  return summarizePlan(plan);
}

function summarizePlan(plan) {
  return {
    rowsBefore: plan.rowsBefore,
    rowsAfter: plan.rowsAfter,
    twinsRemoved: plan.twinsRemoved,
    groups: plan.groups.length,
    byAccountPlatform: Object.values(plan.byAccountPlatform),
  };
}

// Columns restored on reversal (the ones the merge can change on a base row).
const BASE_RESTORE_COLS = ['date_pitched', 'date_resolved', 'release_id'];

/**
 * reversePitchTwinMerge(db) — exact undo; call INSIDE a transaction.
 * Re-inserts every logged twin with every original column, restores each base
 * row's merged columns, then clears the log and the data_repairs ledger row
 * (so the repair would run again on the next boot — pair a reversal with the
 * code revert, or it will re-merge).
 *
 * Migration 091: pitches are found by their global uid (the log travels in the
 * base edition, so on a teammate Mac its integer ids are the owner's). A twin
 * comes back with its logged uid, and with its logged id only when that id is
 * free here (ids are local). A base row is updated by (account, uid); a log row
 * with no uid (pre-091 log not yet backfilled) falls back to the local id. A
 * logged release_id this Mac does not hold (a remapped release) leaves the
 * base's value alone, and a twin takes the live base's link instead.
 */
function reversePitchTwinMerge(db) {
  const withUid = _logHasUid(db);
  const rows = db.prepare(`SELECT role, account_id, original_id, row_json${withUid ? ', group_base_uid, original_uid' : ''} FROM pitch_twin_merge_log WHERE repair = ? ORDER BY id`).all(REPAIR_NAME);
  const pitchCols = new Set(db.prepare('PRAGMA table_info(pitch_submissions)').all().map((c) => c.name));
  const releaseHere = db.prepare('SELECT 1 FROM releases WHERE id = ?');
  const idFree = (id) => id != null && !db.prepare('SELECT 1 FROM pitch_submissions WHERE id = ?').get(id);
  const baseOf = (r) => (withUid && r.group_base_uid != null
    ? db.prepare('SELECT * FROM pitch_submissions WHERE account_id = ? AND pitch_uid = ?').get(r.account_id, r.group_base_uid)
    : null);
  let restored = 0; let basesReset = 0;
  for (const r of rows) {
    if (r.role !== 'twin') continue;
    const orig = JSON.parse(r.row_json);
    const vals = {};
    for (const c of Object.keys(orig)) if (pitchCols.has(c)) vals[c] = orig[c];
    vals.account_id = r.account_id; // follows an owner move of the group (artist-merge rewrites the log's account)
    if (withUid && pitchCols.has('pitch_uid') && r.original_uid != null) vals.pitch_uid = r.original_uid;
    if (!idFree(vals.id)) delete vals.id;
    if (vals.release_id != null && !releaseHere.get(vals.release_id)) {
      const base = baseOf(r);
      vals.release_id = base ? base.release_id : null;
    }
    const cols = Object.keys(vals);
    db.prepare(`INSERT INTO pitch_submissions (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map((c) => vals[c]));
    restored++;
  }
  for (const r of rows) {
    if (r.role !== 'base') continue;
    const orig = JSON.parse(r.row_json);
    const cols = BASE_RESTORE_COLS.filter((c) => !(c === 'release_id' && orig[c] != null && !releaseHere.get(orig[c])));
    const vals = cols.map((c) => (orig[c] === undefined ? null : orig[c]));
    const res = withUid && r.original_uid != null
      ? db.prepare(`UPDATE pitch_submissions SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE account_id = ? AND pitch_uid = ?`).run(...vals, r.account_id, r.original_uid)
      : db.prepare(`UPDATE pitch_submissions SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...vals, r.original_id);
    basesReset += Number(res.changes) > 0 ? 1 : 0;
  }
  db.prepare('DELETE FROM pitch_twin_merge_log WHERE repair = ?').run(REPAIR_NAME);
  db.prepare('DELETE FROM data_repairs WHERE name = ?').run(REPAIR_NAME);
  return { restored, basesReset };
}

function _logHasUid(db) {
  try { return db.prepare('PRAGMA table_info(pitch_twin_merge_log)').all().some((c) => c.name === 'original_uid'); } catch (_) { return false; }
}

/** canRun(db) → false while the merge would refuse (rows from another peer). */
function canRunPitchTwinMerge(db) { return _foreignOriginCount(db) === 0; }

module.exports = {
  REPAIR_NAME,
  canRunPitchTwinMerge,
  planPitchTwinMerge,
  applyPitchTwinMerge,
  reversePitchTwinMerge,
  summarizePlan,
};
