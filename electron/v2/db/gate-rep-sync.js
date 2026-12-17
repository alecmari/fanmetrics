'use strict';

// GATE-REP-SYNC protects key-rewriting REP-* migrations from running after
// inbound mesh state becomes reachable. The legacy bootstrap SELF rows are
// expected and safe; only state that cannot be proven local is hazardous.

const PROVENANCE_TABLES = Object.freeze([
  'personas',
  'releases',
  'release_tracks',
  'pitch_submissions',
  'pitch_status_events',
  'goals',
]);

const ERROR_CODES = Object.freeze({
  NON_SELF_PEERS: 'E_REP_SYNC_NON_SELF_PEERS',
  NON_SELF_ORG_MEMBERS: 'E_REP_SYNC_NON_SELF_ORG_MEMBERS',
  APPLIED_BLOBS: 'E_REP_SYNC_APPLIED_BLOBS',
  PULL_QUARANTINE: 'E_REP_SYNC_PULL_QUARANTINE',
  PULL_CURSOR: 'E_REP_SYNC_PULL_CURSOR',
  LOCAL_RECEIPTS: 'E_REP_SYNC_LOCAL_RECEIPTS',
  FOREIGN_ORIGIN: 'E_REP_SYNC_FOREIGN_ORIGIN',
  UNVERIFIABLE: 'E_REP_SYNC_GATE_UNVERIFIABLE',
});

function _gateError(code, label, count) {
  const error = new Error(
    `GATE-REP-SYNC refused the repair: ${label} count is ${count}`
  );
  error.code = code;
  error.gate = 'GATE-REP-SYNC';
  error.count = count;
  return error;
}

function _unverifiableError(label, cause) {
  const error = new Error(
    `GATE-REP-SYNC could not verify ${label}: ${cause && cause.message ? cause.message : String(cause)}`,
    { cause }
  );
  error.code = ERROR_CODES.UNVERIFIABLE;
  error.gate = 'GATE-REP-SYNC';
  return error;
}

function _readCount(db, label, sql, params = []) {
  let row;
  try {
    row = db.prepare(sql).get(...params);
  } catch (cause) {
    throw _unverifiableError(label, cause);
  }

  const count = Number(row && row.count);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw _unverifiableError(label, new Error(`invalid COUNT(*) result: ${String(row && row.count)}`));
  }
  return count;
}

function _readSelfPeerId(db) {
  try {
    const row = db.prepare(
      "SELECT peer_id FROM sync_local_identity WHERE id = 'self'"
    ).get();
    return row && typeof row.peer_id === 'string' ? row.peer_id : null;
  } catch (cause) {
    throw _unverifiableError('the local SELF identity', cause);
  }
}

function assertRepSyncPreconditions(db, { settings } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw _unverifiableError('the migration database', new TypeError('db.prepare is required'));
  }

  const selfPeerId = _readSelfPeerId(db);
  const hazards = [
    {
      label: 'non-SELF sync_peers',
      code: ERROR_CODES.NON_SELF_PEERS,
      sql: 'SELECT COUNT(*) AS count FROM sync_peers WHERE ? IS NULL OR peer_id <> ?',
      params: [selfPeerId, selfPeerId],
    },
    {
      label: 'non-SELF org_members',
      code: ERROR_CODES.NON_SELF_ORG_MEMBERS,
      sql: 'SELECT COUNT(*) AS count FROM org_members WHERE ? IS NULL OR peer_id <> ?',
      params: [selfPeerId, selfPeerId],
    },
    {
      label: 'sync_applied_blobs',
      code: ERROR_CODES.APPLIED_BLOBS,
      sql: 'SELECT COUNT(*) AS count FROM sync_applied_blobs',
    },
    {
      label: 'sync_pull_quarantine',
      code: ERROR_CODES.PULL_QUARANTINE,
      sql: 'SELECT COUNT(*) AS count FROM sync_pull_quarantine',
    },
    {
      label: 'sync_pull_cursor',
      code: ERROR_CODES.PULL_CURSOR,
      sql: 'SELECT COUNT(*) AS count FROM sync_pull_cursor',
    },
    {
      label: 'sync_local_receipts',
      code: ERROR_CODES.LOCAL_RECEIPTS,
      sql: 'SELECT COUNT(*) AS count FROM sync_local_receipts',
    },
    {
      label: 'foreign origin_peer_id rows',
      code: ERROR_CODES.FOREIGN_ORIGIN,
      sql: `SELECT ${PROVENANCE_TABLES.map((table) => `
        (SELECT COUNT(*) FROM ${table}
          WHERE origin_peer_id IS NOT NULL
            AND (? IS NULL OR origin_peer_id <> ?))
      `).join(' + ')} AS count`,
      params: PROVENANCE_TABLES.flatMap(() => [selfPeerId, selfPeerId]),
    },
  ];

  const counts = {};
  for (const hazard of hazards) {
    const count = _readCount(db, hazard.label, hazard.sql, hazard.params);
    counts[hazard.code] = count;
    if (count > 0) throw _gateError(hazard.code, hazard.label, count);
  }

  // teamLastSyncAt is evidence only. In particular, this assertion neither
  // requires it to be null nor changes FU-SY-1's permanently pinned flags.
  const teamLastSyncAtAdvisory = Boolean(settings && settings.teamLastSyncAt != null);
  return { ok: true, counts, teamLastSyncAtAdvisory };
}

module.exports = {
  assertRepSyncPreconditions,
  assertGateRepSync: assertRepSyncPreconditions,
  ERROR_CODES,
  PROVENANCE_TABLES,
};
