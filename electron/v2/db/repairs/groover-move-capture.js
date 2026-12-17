'use strict';

// groover-move-capture.js — D11, option B, as a guarded one-shot data repair.
// Owner-approved 2026-09-27 (optimize-16 held writes, second batch): "move the
// Groover records filed under Delia to Elias — all 8 records together, recorded
// in D18". MORNING-DECISIONS §7.
//
// THE 8 RECORDS (owner's clone): every Groover record filed under Delia Marsh —
//   3 pitch_submissions  "Middle of Nowhere", pitched 2026-06-22 (1 accepted, 2 rejected)
//   1 pitch_band_stats   the 2026-07-13 dashboard row (38 feedbacks, ...)
//   3 pitch_status_events 2 on 2026-07-13 for Middle of Nowhere + 1 on 2026-06-12 (no song)
//   1 stream_imports     the 2026-07-13 Groover capture record
// "Middle of Nowhere" exists only in Elias Thorne's catalog, and Groover has no
// per-artist login scope, so the Jul 13 capture went through the shared login
// while Delia was the active artist.
//
// HOW (inside repairs/index.js's ONE transaction, after migration 063 made the
// ledger): for each record, log the old owner to data_change_log (062) BEFORE
// the UPDATE of account_id; pitch rows also get payload_json.movedFrom (the
// same marker reassignPitchRows writes, so the existing "Move back" action
// treats them as moved); then ONE corrections row (kind 'reassign', D18) lists
// every moved id. Nothing is deleted; no other column changes.
//
// REFUSES (canRun false → skipped before the backup, stays pending) unless ALL
// hold: both artists exist and are live; Elias owns a release titled "End of
// Beginning…" and Delia owns none; every Delia Groover row that names a song
// names "Middle of Nowhere"; Elias has no Groover row the move would collide
// with (band-stats day, capture file hash); no Delia Groover pitch/event row
// originated on another peer. A teammate's or a test database has neither id,
// so it is a no-op there.
//
// UNDO: reverseGrooverMove(db) — inside a transaction — sets every logged row's
// account_id back to its old value, strips the movedFrom marker from the pitch
// rows, and stamps the corrections row reverted.

const REPAIR_NAME = '063_groover_move_to_max';
const ELIAS_ID = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA_ID = '5e92973e-6893-41d2-92bf-581659f7343e';
const SONG = 'middle of nowhere';

const FAMILIES = Object.freeze([
  { table: 'pitch_submissions',   where: "account_id = ? AND platform_key = 'groover'", song: 'track_title' },
  { table: 'pitch_band_stats',    where: "account_id = ? AND platform_key = 'groover'", song: null },
  { table: 'pitch_status_events', where: "account_id = ? AND platform_key = 'groover'", song: 'track_title' },
  { table: 'stream_imports',      where: "account_id = ? AND service = 'groover'",      song: null },
]);

function _has(db, table) {
  try { return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)); }
  catch (_) { return false; }
}

function _selfPeerId(db) {
  try {
    const row = db.prepare("SELECT peer_id FROM sync_local_identity WHERE id = 'self'").get();
    return row && typeof row.peer_id === 'string' ? row.peer_id : null;
  } catch (_) { return null; }
}

/** planGrooverMove(db) → { ok, reason?, records: { table: [ids] }, total }. Pure read. */
function planGrooverMove(db) {
  const out = { ok: false, reason: null, records: {}, total: 0 };
  for (const t of ['accounts', 'releases', 'corrections', 'data_change_log', ...FAMILIES.map((f) => f.table)]) {
    if (!_has(db, t)) { out.reason = `missing-table:${t}`; return out; }
  }
  const acct = db.prepare('SELECT id, archived_at FROM accounts WHERE id = ?');
  const max = acct.get(ELIAS_ID);
  const delia = acct.get(DELIA_ID);
  if (!max || !delia || max.archived_at || delia.archived_at) { out.reason = 'accounts-absent'; return out; }
  const rel = db.prepare("SELECT COUNT(*) AS n FROM releases WHERE account_id = ? AND lower(title) LIKE 'middle of nowhere%'");
  if (!rel.get(ELIAS_ID).n || rel.get(DELIA_ID).n) { out.reason = 'catalog-mismatch'; return out; }

  for (const f of FAMILIES) {
    const rows = db.prepare(`SELECT * FROM ${f.table} WHERE ${f.where} ORDER BY id`).all(DELIA_ID);
    if (f.song && rows.some((r) => r[f.song] != null && String(r[f.song]).trim() !== ''
      && String(r[f.song]).trim().toLowerCase() !== SONG)) {
      out.reason = `other-song:${f.table}`; return out;
    }
    out.records[f.table] = rows.map((r) => r.id);
    out.total += rows.length;
  }
  if (!out.records.pitch_submissions.length) { out.reason = 'nothing-to-move'; return out; }

  const self = _selfPeerId(db);
  for (const t of ['pitch_submissions', 'pitch_status_events']) {
    try {
      const n = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE account_id = ? AND platform_key = 'groover'
        AND origin_peer_id IS NOT NULL AND (? IS NULL OR origin_peer_id <> ?)`).get(DELIA_ID, self, self).n;
      if (n) { out.reason = `foreign-origin:${t}`; return out; }
    } catch (_) { /* column absent: no foreign rows possible */ }
  }
  // Collisions under Elias's UNIQUE keys.
  const band = db.prepare(`SELECT COUNT(*) AS n FROM pitch_band_stats a JOIN pitch_band_stats b
    ON b.account_id = ? AND b.platform_key = a.platform_key AND b.captured_at = a.captured_at
    WHERE a.account_id = ? AND a.platform_key = 'groover'`).get(ELIAS_ID, DELIA_ID).n;
  const imp = db.prepare(`SELECT COUNT(*) AS n FROM stream_imports a JOIN stream_imports b
    ON b.account_id = ? AND b.file_hash = a.file_hash
    WHERE a.account_id = ? AND a.service = 'groover' AND a.file_hash IS NOT NULL`).get(ELIAS_ID, DELIA_ID).n;
  if (band || imp) { out.reason = 'collision'; return out; }
  out.ok = true;
  return out;
}

function canRunGrooverMove(db) {
  return planGrooverMove(db).ok;
}

/** applyGrooverMove(db) — runs INSIDE the caller's transaction (repairs/index.js). */
function applyGrooverMove(db) {
  const plan = planGrooverMove(db);
  if (!plan.ok) throw new Error(`groover move refused: ${plan.reason}`);
  const { insertCorrectionRow } = require('../../write-models/corrections');
  const at = new Date().toISOString();
  const log = db.prepare(`INSERT OR IGNORE INTO data_change_log
    (change, table_name, row_id, column_name, old_value, new_value, changed_at) VALUES (?, ?, ?, 'account_id', ?, ?, ?)`);
  const moved = {};
  for (const f of FAMILIES) {
    const ids = plan.records[f.table];
    moved[f.table] = 0;
    for (const id of ids) {
      log.run(REPAIR_NAME, f.table, String(id), DELIA_ID, ELIAS_ID, at);
      const setPayload = f.table === 'pitch_submissions'
        ? `, payload_json = CASE WHEN payload_json IS NOT NULL AND payload_json <> '' AND NOT json_valid(payload_json) THEN payload_json
             ELSE json_set(COALESCE(NULLIF(payload_json, ''), '{}'), '$.movedFrom', json_object('accountId', ?, 'at', ?)) END`
        : '';
      const args = f.table === 'pitch_submissions' ? [ELIAS_ID, DELIA_ID, at, id, DELIA_ID] : [ELIAS_ID, id, DELIA_ID];
      moved[f.table] += db.prepare(`UPDATE ${f.table} SET account_id = ?${setPayload} WHERE id = ? AND account_id = ?`).run(...args).changes;
    }
  }
  const correctionId = insertCorrectionRow(db, {
    kind: 'reassign', accountId: ELIAS_ID, fromAccountId: DELIA_ID, platformKey: 'groover',
    metric: 'groover_records', actor: REPAIR_NAME, createdAt: at,
    reason: 'Middle of Nowhere is Elias Thorne\'s song; the Jul 13 Groover capture ran on the shared login (owner-approved D11 option B, 2026-09-27).',
    payload: { records: plan.records },
  });
  return { moved, total: plan.total, correctionId };
}

/** reverseGrooverMove(db) — undo; run inside a transaction. */
function reverseGrooverMove(db) {
  const rows = db.prepare("SELECT table_name, row_id, old_value FROM data_change_log WHERE change = ? AND column_name = 'account_id'").all(REPAIR_NAME);
  let restored = 0;
  for (const r of rows) {
    if (!FAMILIES.some((f) => f.table === r.table_name)) continue;
    const strip = r.table_name === 'pitch_submissions'
      ? ", payload_json = CASE WHEN json_valid(payload_json) THEN json_remove(payload_json, '$.movedFrom') ELSE payload_json END"
      : '';
    const id = r.table_name === 'pitch_submissions' || r.table_name === 'pitch_band_stats' ? Number(r.row_id) : r.row_id;
    restored += db.prepare(`UPDATE ${r.table_name} SET account_id = ?${strip} WHERE id = ? AND account_id = ?`)
      .run(r.old_value, id, ELIAS_ID).changes;
  }
  db.prepare("UPDATE corrections SET reverted_at = ?, reverted_by = 'undo' WHERE actor = ? AND reverted_at IS NULL")
    .run(new Date().toISOString(), REPAIR_NAME);
  return { restored };
}

module.exports = {
  REPAIR_NAME, ELIAS_ID, DELIA_ID,
  planGrooverMove, canRunGrooverMove, applyGrooverMove, reverseGrooverMove,
};
