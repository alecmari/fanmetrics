'use strict';

// pitch-uid.js — the stable global identity of a pitch (migration 091).
//
// A NEW pitch gets crypto.randomUUID() from the Mac that creates it
// (write-models/pitches.js newPitchUid). Every edition carries the uid
// verbatim; integer ids are local-only.
//
// fillPitchUids(db) is the upgrade backfill. bootstrap() calls it on EVERY
// boot, after the repairs. It only fills NULLs, so a second run is a no-op.
//   pitch_submissions: uuidv5(NS, ['pitch', account, platform, curator,
//     playlist, track, date_pitched]). Rows that share that natural key (NULLs
//     are distinct in SQLite's UNIQUE) are ordered by their full content (id
//     and uid left out) and the 2nd, 3rd ... get ordinal 1, 2 ... in the name.
//     Same rows, same uids on every Mac, whatever local ids they hold.
//   pitch_twin_merge_log (rows written before 091):
//     twin: original_uid = row_json.pitch_uid, else uuidv5(NS, ['twin-log',
//       repair, original_id]) (the log travels verbatim, so this is the same
//       on every Mac holding it);
//     base: original_uid = the uid of THIS Mac's live row with id =
//       group_base_id in the same account and platform with the logged
//       playlist (the merge never changes the playlist). No match (a log
//       copied from another Mac before it upgraded) stays NULL until the
//       owner's upgraded log arrives in the next base edition;
//     group_base_uid = the base row's original_uid in the same group.

const crypto = require('crypto');

// Fixed namespace for pitch uids (random, chosen once; never change it).
const PITCH_UID_NAMESPACE = '6b3f1f0e-2c55-4d8e-9a57-0d4c1f6a9e21';

function uuidv5(name, namespace = PITCH_UID_NAMESPACE) {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = crypto.createHash('sha1').update(ns).update(Buffer.from(String(name), 'utf8')).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = b.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

function newPitchUid() { return crypto.randomUUID(); }

const KEY_COLS = ['account_id', 'platform_key', 'curator_name', 'playlist_name', 'track_title', 'date_pitched'];

function _canon(v) {
  if (v instanceof Uint8Array) return { $b64: Buffer.from(v).toString('base64') };
  if (typeof v === 'bigint') return { $int: v.toString() };
  return v;
}

function naturalName(row, ordinal = 0) {
  const parts = ['pitch', ...KEY_COLS.map((c) => (row[c] === undefined ? null : row[c]))];
  if (ordinal > 0) parts.push(ordinal);
  return JSON.stringify(parts);
}

/** The deterministic backfill uid of a pitch row (ordinal 0 = unique key). */
function backfillPitchUid(row, ordinal = 0) { return uuidv5(naturalName(row, ordinal)); }

function _hasColumn(db, table, column) {
  try { return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column); } catch (_) { return false; }
}

function hasPitchUid(db) { return _hasColumn(db, 'pitch_submissions', 'pitch_uid'); }

function _fillSubmissions(db) {
  const rows = db.prepare('SELECT * FROM pitch_submissions WHERE pitch_uid IS NULL ORDER BY id').all();
  if (!rows.length) return 0;
  const groups = new Map();
  for (const r of rows) {
    const k = naturalName(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const taken = db.prepare('SELECT 1 FROM pitch_submissions WHERE account_id = ? AND pitch_uid = ?');
  const set = db.prepare('UPDATE pitch_submissions SET pitch_uid = ? WHERE id = ? AND pitch_uid IS NULL');
  const content = (r) => JSON.stringify(Object.keys(r).filter((c) => c !== 'id' && c !== 'pitch_uid').sort().map((c) => [c, _canon(r[c])]));
  let n = 0;
  for (const members of groups.values()) {
    if (members.length > 1) members.sort((a, b) => { const x = content(a); const y = content(b); return x < y ? -1 : x > y ? 1 : 0; });
    let ordinal = 0;
    for (const r of members) {
      let uid = backfillPitchUid(r, ordinal);
      while (taken.get(r.account_id, uid)) uid = backfillPitchUid(r, ++ordinal);
      ordinal += 1;
      n += Number(set.run(uid, r.id).changes);
    }
  }
  return n;
}

function _parse(json) { try { const o = JSON.parse(json); return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; } }

function _fillLog(db) {
  if (!_hasColumn(db, 'pitch_twin_merge_log', 'original_uid')) return 0;
  const rows = db.prepare('SELECT id, repair, account_id, platform_key, group_base_id, role, original_id, row_json, original_uid, group_base_uid FROM pitch_twin_merge_log WHERE original_uid IS NULL OR group_base_uid IS NULL ORDER BY id').all();
  if (!rows.length) return 0;
  const setOrig = db.prepare('UPDATE pitch_twin_merge_log SET original_uid = ? WHERE id = ? AND original_uid IS NULL');
  const live = db.prepare('SELECT pitch_uid, playlist_name FROM pitch_submissions WHERE id = ? AND account_id = ? AND platform_key = ?');
  let n = 0;
  for (const r of rows) {
    if (r.original_uid != null) continue;
    const orig = _parse(r.row_json);
    let uid = typeof orig.pitch_uid === 'string' && orig.pitch_uid ? orig.pitch_uid : null;
    if (!uid && r.role === 'twin') uid = uuidv5(JSON.stringify(['twin-log', r.repair, r.original_id]));
    if (!uid && r.role === 'base') {
      const row = live.get(r.group_base_id, r.account_id, r.platform_key);
      if (row && row.pitch_uid && (row.playlist_name ?? null) === (orig.playlist_name ?? null)) uid = row.pitch_uid;
    }
    if (uid) n += Number(setOrig.run(uid, r.id).changes);
  }
  // group_base_uid from the group's base row (same repair + group_base_id).
  n += Number(db.prepare(`
    UPDATE pitch_twin_merge_log
       SET group_base_uid = (SELECT b.original_uid FROM pitch_twin_merge_log b
                              WHERE b.repair = pitch_twin_merge_log.repair
                                AND b.group_base_id = pitch_twin_merge_log.group_base_id
                                AND b.role = 'base' AND b.original_uid IS NOT NULL
                              LIMIT 1)
     WHERE group_base_uid IS NULL
       AND EXISTS (SELECT 1 FROM pitch_twin_merge_log b
                    WHERE b.repair = pitch_twin_merge_log.repair
                      AND b.group_base_id = pitch_twin_merge_log.group_base_id
                      AND b.role = 'base' AND b.original_uid IS NOT NULL)
  `).run().changes);
  return n;
}

/**
 * fillPitchUids(db) → { pitches, log } (rows filled). Idempotent; runs in its
 * own transaction unless the caller already holds one. Never throws when the
 * column is absent (pre-091 DB): returns zeros.
 */
function fillPitchUids(db) {
  const out = { pitches: 0, log: 0 };
  if (!db || !hasPitchUid(db)) return out;
  const own = !db.isTransaction;
  if (own) db.exec('BEGIN');
  try {
    out.pitches = _fillSubmissions(db);
    out.log = _fillLog(db);
    if (own) db.exec('COMMIT');
  } catch (e) {
    if (own) { try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ } }
    throw e;
  }
  return out;
}

module.exports = { PITCH_UID_NAMESPACE, uuidv5, newPitchUid, backfillPitchUid, hasPitchUid, fillPitchUids };
