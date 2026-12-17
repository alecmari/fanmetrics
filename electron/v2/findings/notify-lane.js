'use strict';

// ---------------------------------------------------------------------------
// U5 — the notification lane. A DETERMINISTIC READ-SIDE decision over the
// already-published finding roster: which findings are allowed to interrupt the
// user (notify), which are merely badged, and which only land in the log.
//
// ===========================================================================
// PLACEMENT: READ-SIDE, AFTER publishRoster. NEVER BETWEEN ENGINE AND WRITE MODEL.
// ===========================================================================
// `tier` is a MEMBER OF THE HASHED R14 RECORD: the record literal in
// `electron/v2/engine/findings.js` is what each leaf digest is taken over, and
// `findings_root` is the merkle root of those leaves. A pre-publish tier
// rewrite would therefore store rows that DISAGREE with the stored
// `findings_root` — two devices with identical evidence would report identical
// roots while holding different rosters. That is a MANUFACTURED R16
// false-integrity signal, and it is the single failure this module is shaped to
// make impossible.
//
// R-P1 (`docs/alpha/CONVERGENCE-ARCHITECTURE.md:311-312): local timers and seen
// state affect NOTIFICATION, BADGING and DECORATION ONLY. This module writes to
// exactly one table — `finding_notifications` (migration 046, account-scoped by
// 051, whose header carries the reasoning) — and issues NO UPDATE against
// `findings` of any kind: not `tier`, not `status`, not
// `seen_at`, not `suppressed_until`. `findings.tier` stays exactly as the engine
// emitted it, forever. The only statements this file runs against `findings` are
// the SELECTs inside the 045 write model's `readCurrentGeneration`.
//
// ===========================================================================
// THE ORDER IS CONSUMED, NEVER RECOMPUTED
// ===========================================================================
// `readCurrentGeneration` returns rows in published roster order
// (`ORDER BY order_key COLLATE BINARY, identity_fp COLLATE BINARY`). That order
// IS the engine's explainable-score ranking, already stored. This module walks
// it and never re-sorts: re-deriving a ranking here would be a second
// implementation of the scoring function and therefore a divergence source. No
// score arithmetic happens in this file at all — `rank_score_micros` is never
// read, never parsed, never compared. (Where a caller or test must compare
// scores, they exceed 2^53 and are BigInt-only decimal STRINGS; that is why this
// module refuses to touch them.)
//
// ===========================================================================
// AN EMPTY ROSTER IS A SUCCESSFUL ZERO-DECISION PASS
// ===========================================================================
// `readCurrentGeneration` reports the generation of the LIVE rows, so an account
// with no live findings — a first evaluation that found nothing, or one whose
// previous roster was just superseded by this tick's own empty publication —
// reports `generation: null`. Comparing that against the caller's number
// DECLINED a publication that had happened exactly as it should. The generation
// check exists to stop this lane pairing ROWS from one generation with a NUMBER
// from another; with zero rows there is nothing to pair, nothing to decide and
// nothing to write, so an empty roster returns ok with zero notified and zero
// demoted rather than a refusal.
//
// ===========================================================================
// THE ALGORITHM, IN THE ORDER IT RUNS
// ===========================================================================
// For each roster row of THE ACCOUNT BEING DECIDED, in published order
// (optimize-16 w0-5, 2026-09-25 — the plan itself lives in
// electron/v2/read-models/presentation/findings.js `planLane`, which the
// findings read model recomputes so every surface reads the same result):
//   0. ELIGIBILITY, BEFORE ANY SEAT: suppressed → 'log'; hollow rise → 'log';
//      capture gap whose song × platform has a newer capture from another
//      source (a stopped LANE, not a song gap) → 'log'; window closed more
//      than 30 days before the artist's newest capture → 'badge'; inside one
//      YouTube Music rounding step → 'badge' (crossing) / 'log' (rise); a rise
//      below the materiality floor → 'badge'. Only 046's CHECK-listed reasons
//      are persisted in `demotion_reason`; these are recomputed on read.
//   1. engine tier 'log'            → presented 'log'   (reason NULL)
//   2. engine tier 'badge'          → presented 'badge' (reason NULL)
//   3. engine tier 'notify':
//        a. ALREADY NOTIFIED AT AN EARLIER GENERATION → presented 'badge',
//           reason 'already-notified'. Checked before seating, and deliberately
//           so: a finding that has already interrupted is not in seat
//           contention, so it must not consume budget or a seat on its way to
//           being demoted. (Re-deciding the SAME generation is the exception:
//           a row whose first_notified_generation EQUALS the generation being
//           decided keeps its notify and re-consumes its own seat — that is what
//           makes a re-decide byte-identical instead of self-demoting.)
//        b. ENTITY UNRESOLVED (no tuple, no stored entity) → presented 'badge',
//           reason 'entity-unresolved', plus a warn log.
//        c. SUBJECT ALREADY SEATED this decide → presented 'badge', 'entity-seat'.
//           The subject is the entity, except a capture gap, whose subject is
//           its LANE (`lane:<platform>`): ten songs on one stopped import lane
//           are one fact, not ten.
//        d. BUDGET SPENT (3 presentations granted) → presented 'badge', 'budget'.
//        e. otherwise GRANT: presented 'notify', reason NULL, seat taken,
//           first_notified_generation stamped (write-once).
//   Contention order is the published order, except that the sustained rises
//   still in contention are re-ranked by MATERIALITY (share of the artist's
//   weekly streams on that platform) among the positions they already hold.
//   That re-rank is owner-adopted (optimize-16 decision 9) and happens in the
//   pure plan; this file itself still sorts nothing.
//
// ===========================================================================
// WHAT THIS MODULE DELIBERATELY DOES NOT DO
// ===========================================================================
//   * It reads NO CLOCK. `decidedAt` is caller-supplied, matching the engine and
//     the 045 write model. There is no wall-clock read, no Date.now, no
//     randomness, and no locale-sensitive comparison anywhere in this file.
//   * It NEVER THROWS. Every failure — bad input, missing db, SQL error — is
//     reported as `{ok: false, reason}` in the returned envelope.
//   * It does NOT re-score or re-tier the ENGINE record. See above.
//   * It does NOT emit IPC, notifications or any renderer signal. This unit is
//     delivered UNWIRED on purpose; the call site (the findings runner calling
//     it in the same capture tick, handing over the engine's `identityTuples`)
//     lands as a separate wiring unit.
//
// ===========================================================================
// DEFERRED — NOT IMPLEMENTED HERE, ON PURPOSE
// ===========================================================================
//   * detector hysteresis / resolve-z: engine-side, and it changes the record
//     and therefore `findings_root`. It cannot live on the read side.
//   * per-detector `evaluated_through` watermark: needs event-time exposure the
//     engine does not currently publish.
//   * a 14-day expiry lifecycle for presentation state. Any lifecycle window
//     must be DATASET-DAY arithmetic; a "now" is not available to this module
//     and would be the one place the chain leaked a clock.
// ---------------------------------------------------------------------------

const log = require('electron-log');

const { getDbSafe } = require('../db/helpers/db-safe');
const { readCurrentGeneration } = require('../write-models/findings');
const { buildEntityNames } = require('./adapter');
const { IMPORT_PROVENANCE } = require('../import/history/preview'); // FU-IMPORT import2 (contextSnapshotClockSql)
const {
  NOTIFY_BUDGET,
  PER_SUBJECT_NOTIFY_SEATS,
  buildContext,
  planLane,
} = require('../read-models/presentation/findings');

const TABLE = 'finding_notifications';

/** At most one notify seat per SUBJECT (entity, or capture lane for gaps) per decide. */
const PER_ENTITY_NOTIFY_SEATS = PER_SUBJECT_NOTIFY_SEATS;

// ── the lane's read-only context (optimize-16 w0-5) ─────────────────────────
// Everything the presentation rules need, read from the capture tables with
// SELECTs only: the artist's newest capture day (the clock — a date from the
// data, never the wall clock) and every stream reading with its source and
// `$.period`, keyed by the SAME entity names the findings adapter gives the
// engine (its duplicate-title rule, reused rather than restated).
const CONTEXT_POINTS_SQL = `
  SELECT r.id AS release_id, r.title AS title, p.platform_key AS platform_key,
         substr(p.captured_at, 1, 10) AS day, p.streams AS streams, p.source AS source,
         json_extract(p.payload_json, '$.period') AS period
    FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
   WHERE r.account_id = ?
     AND p.streams IS NOT NULL
   ORDER BY p.captured_at, r.id, p.platform_key
`;
const CONTEXT_CONTRIBUTING_SQL = `
  SELECT r.id AS release_id, r.title AS title, COUNT(*) AS n
    FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
   WHERE r.account_id = ?
     AND p.streams IS NOT NULL
     AND json_extract(p.payload_json, '$.period') IS NULL
   GROUP BY r.id, r.title
   ORDER BY r.title, r.id
`;
const CONTEXT_RELEASES_SQL = 'SELECT id AS release_id, title AS title FROM releases WHERE account_id = ? ORDER BY title, id';
// FU-IMPORT import2: a row the history import wrote is a reading from a file, not
// a capture, so it never moves the clock (IMPORT_PROVENANCE.importedSql; a schema
// without payload_json cannot tell an import apart and reads every row).
const contextSnapshotClockSql = (db) => `SELECT MAX(snapshot_date) AS d FROM daily_snapshots WHERE account_id = ?${
  IMPORT_PROVENANCE.available(db) ? ` AND NOT ${IMPORT_PROVENANCE.importedSql('daily_snapshots')}` : ''}`;

/**
 * readLaneContext(db, accountId) → the presentation context, or null when the
 * capture tables cannot be read (a findings-only test database, a migration
 * state). Null disables the data-dependent rules — it never fabricates a clock.
 */
function readLaneContext(db, accountId) {
  let points;
  let names;
  let snapDay = null;
  try {
    points = db.prepare(CONTEXT_POINTS_SQL).all(accountId);
    names = buildEntityNames(
      db.prepare(CONTEXT_CONTRIBUTING_SQL).all(accountId),
      db.prepare(CONTEXT_RELEASES_SQL).all(accountId),
    ).names;
  } catch (_) {
    return null;
  }
  try {
    const row = db.prepare(contextSnapshotClockSql(db)).get(accountId);
    snapDay = row && typeof row.d === 'string' ? row.d.slice(0, 10) : null;
  } catch (_) { snapDay = null; }
  let clock = snapDay;
  for (const p of points) {
    const d = typeof p.day === 'string' ? p.day : null;
    if (d && (clock === null || d > clock)) clock = d;
  }
  return buildContext({ clock, points, names });
}

const DEMOTION_REASONS = Object.freeze({
  BUDGET: 'budget',
  ENTITY_SEAT: 'entity-seat',
  ALREADY_NOTIFIED: 'already-notified',
  ENTITY_UNRESOLVED: 'entity-unresolved',
});
const INSTANT_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSafeIndex = (v) => Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
const nonEmptyString = (v) => typeof v === 'string' && v.length > 0;

const UPSERT_SQL = `
  INSERT INTO ${TABLE} (
    account_id, identity_fp, entity, detector_id,
    presented_tier, engine_tier, demotion_reason,
    first_notified_generation, decided_at_generation, decided_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(account_id, identity_fp) DO UPDATE SET
    entity          = COALESCE(${TABLE}.entity, excluded.entity),
    detector_id     = COALESCE(${TABLE}.detector_id, excluded.detector_id),
    presented_tier  = excluded.presented_tier,
    engine_tier     = excluded.engine_tier,
    demotion_reason = excluded.demotion_reason,
    first_notified_generation =
      COALESCE(${TABLE}.first_notified_generation, excluded.first_notified_generation),
    decided_at_generation = excluded.decided_at_generation,
    decided_at            = excluded.decided_at
`;
// entity / detector_id are COALESCEd onto the STORED value: they are written at
// first sight and never overwritten, so a later decide that arrives without
// tuples cannot erase an address the lane already knows. first_notified_generation
// is COALESCEd for the same reason as 045's first_seen_generation — write-once,
// the first interruption is a fact and a re-decide is not allowed to restate it.

/**
 * Decide the presentation tier for every finding on ONE ACCOUNT's CURRENT roster.
 *
 * NEVER THROWS. Every failure path returns `{ok: false, reason}`.
 *
 * SEATING IS PER ACCOUNT. The notify budget and the per-entity seat are limits on
 * how much ONE account's evaluation may interrupt with; sharing them across
 * accounts would let the first account scraped in a tick spend every other
 * account's budget, and `entity` values genuinely collide across accounts
 * (`account:spotify` is the adapter's address for every Spotify account).
 *
 * @param {object}   input
 * @param {string}   input.accountId         the account whose roster is being decided.
 * @param {number}   input.generation        the roster generation being decided; must
 *                                           equal this account's stored current generation.
 * @param {string}   input.decidedAt         caller's instant, 'YYYY-MM-DDT…'. No clock is read here.
 * @param {object[]} [input.identityTuples]  the engine's index-aligned tuples
 *                                           ({identityFp, detectorId, entity, …}). Optional:
 *                                           absent entries fall back to what 046 already stored.
 * @param {object}   [input.db]              explicit handle; defaults to the singleton.
 * @returns {{ok: boolean, reason?: string, decisions?: object[], notified?: number, demoted?: number}}
 */
function decideNotifications(input = {}) {
  try {
    return _decide(input);
  } catch (err) {
    // The lane is decoration. A failure here must never propagate into a
    // capture tick, and must never be silent either.
    const message = err && err.message ? String(err.message) : String(err);
    log.warn(`[notify-lane] decide failed (contained): ${message}`);
    return { ok: false, reason: `decide-failed: ${message}` };
  }
}

function _decide(input) {
  if (!isPlainObject(input)) return { ok: false, reason: 'input must be a plain object' };
  if (!nonEmptyString(input.accountId) || input.accountId.trim() === '') {
    return {
      ok: false,
      reason: 'input.accountId is required — a roster, its budget and its entity seats all belong '
        + 'to exactly one account',
    };
  }
  if (!isSafeIndex(input.generation)) {
    return { ok: false, reason: 'input.generation must be a non-negative plain integer' };
  }
  if (!nonEmptyString(input.decidedAt) || !INSTANT_PREFIX_RE.test(input.decidedAt)) {
    return {
      ok: false,
      reason: 'input.decidedAt must be a caller-supplied instant (YYYY-MM-DDT…) — this lane reads no clock',
    };
  }
  if (input.identityTuples !== undefined
      && input.identityTuples !== null
      && !Array.isArray(input.identityTuples)) {
    return { ok: false, reason: 'input.identityTuples, when present, must be an array' };
  }

  const db = input.db ? input.db : getDbSafe();
  if (!db) return { ok: false, reason: 'no database handle available' };

  const accountId = input.accountId.trim();
  const generation = input.generation;
  const decidedAt = input.decidedAt;

  // 1. This account's published roster, in the STORED order. Consumed, never
  //    re-sorted.
  const current = readCurrentGeneration({ db, accountId });
  const roster = current.rows;

  // AN EMPTY ROSTER IS A SUCCESSFUL ZERO-DECISION PASS, NOT A REFUSAL.
  //
  // `readCurrentGeneration` reports the generation of the LIVE rows, so an
  // account whose roster is legitimately empty — a first evaluation that found
  // nothing, or one whose previous roster was just superseded by this tick's
  // empty publication — has no row to read one from. Comparing that to the
  // caller's number declined a publication that had in fact happened exactly as
  // it should, and reported `notifyOk: false` for it.
  //
  // (Since migration 053 that read falls back to the durable PUBLICATION record
  // and so reports a real generation rather than `null` — but this early return
  // stands on its own reasoning and deliberately does not depend on which of the
  // two the read answered with. There are no rows; there is nothing to pair.)
  //
  // The generation check exists to stop the lane pairing ROWS from one
  // generation with a NUMBER from another. With no rows there is nothing to
  // pair, so there is nothing for the check to protect and nothing to write:
  // zero decisions, zero seats, zero demotions, and a truthful `ok`.
  if (roster.length === 0) {
    return { ok: true, decisions: [], notified: 0, demoted: 0 };
  }

  if (current.generation !== generation) {
    return {
      ok: false,
      reason: `generation mismatch for account ${accountId}: caller decided ${generation}, stored `
        + `current generation is ${current.generation === null ? 'none' : current.generation}`,
    };
  }

  // 2. Address resolution. Caller-supplied tuples win; otherwise whatever a
  //    previous decide already persisted; otherwise unresolved (never invented).
  const tupleByFp = new Map();
  const tuples = Array.isArray(input.identityTuples) ? input.identityTuples : [];
  for (const t of tuples) {
    if (!isPlainObject(t) || !nonEmptyString(t.identityFp)) continue;
    tupleByFp.set(t.identityFp, t);
  }

  const priorByFp = new Map();
  const priorRows = db.prepare(
    `SELECT identity_fp, entity, detector_id, first_notified_generation FROM ${TABLE}`
    + ' WHERE account_id = ?'
  ).all(accountId);
  for (const row of priorRows) priorByFp.set(row.identity_fp, row);

  // 3-5. Decide. optimize-16 w0-5 (2026-09-25): the eligibility rules (the
  //      30-day rule, suppressed, hollow rises, capture gaps per LANE,
  //      YouTube Music precision, materiality) and the rank-by-share now run
  //      BEFORE any seat is handed out, in the one pure plan the read model
  //      also recomputes (electron/v2/read-models/presentation/findings.js).
  //      Before this, Elias Thorne's 3 seats went to Spotify crossings from
  //      Mar 2025 / Apr 2025 / May 2026 and two renderer-side aging copies then
  //      threw all three away: zero Alerts, zero Mac notifications.
  const ctx = readLaneContext(db, accountId);
  const plan = planLane(roster, {
    ctx,
    generation,
    entityOf: (fp) => {
      const tuple = tupleByFp.get(fp) || null;
      return nonEmptyString(tuple && tuple.entity) ? tuple.entity : null;
    },
    priorOf: (fp) => {
      const prior = priorByFp.get(fp) || null;
      if (!prior) return null;
      return {
        entity: nonEmptyString(prior.entity) ? prior.entity : null,
        firstNotifiedGeneration: prior.first_notified_generation,
      };
    },
  });

  const decisions = [];
  let notified = 0;
  let demoted = 0;
  for (let i = 0; i < roster.length; i += 1) {
    const row = roster[i];
    const p = plan[i];
    const fp = row.identityFp;
    const prior = priorByFp.get(fp) || null;
    const tuple = tupleByFp.get(fp) || null;
    const detectorId = nonEmptyString(tuple && tuple.detectorId)
      ? tuple.detectorId
      : (prior && nonEmptyString(prior.detector_id) ? prior.detector_id : null);

    if (p.laneReason === DEMOTION_REASONS.ENTITY_UNRESOLVED) {
      log.warn(
        `[notify-lane] notify-tier finding ${fp} has no resolvable entity (no tuple supplied and `
        + 'none stored); presenting as badge rather than seating it unaddressably',
      );
    }
    if (p.presentedTier === 'notify') notified += 1;
    if (p.laneReason !== null && p.engineTier === 'notify' && p.presentedTier !== 'notify') demoted += 1;

    decisions.push({
      identityFp: fp,
      entity: p.entity,
      detectorId,
      engineTier: p.engineTier,
      presentedTier: p.presentedTier,
      // Persisted: only 046's CHECK-listed reasons (see presentation/findings.js).
      demotionReason: p.demotionReason,
      // In memory: the full reason, including the presentation rules.
      laneReason: p.laneReason,
      firstNotifiedGeneration: p.firstNotifiedGeneration,
    });
  }

  // 6. One transaction, one row per roster identity.
  db.exec('BEGIN IMMEDIATE');
  try {
    const upsert = db.prepare(UPSERT_SQL);
    for (const d of decisions) {
      upsert.run(
        accountId, d.identityFp, d.entity, d.detectorId,
        d.presentedTier, d.engineTier, d.demotionReason,
        d.firstNotifiedGeneration, generation, decidedAt,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* the transaction is already gone */ }
    throw err;
  }

  return { ok: true, decisions, notified, demoted };
}

module.exports = {
  decideNotifications,
  readLaneContext,
  NOTIFY_BUDGET,
  PER_ENTITY_NOTIFY_SEATS,
  DEMOTION_REASONS,
  FINDING_NOTIFICATIONS_TABLE: TABLE,
};
