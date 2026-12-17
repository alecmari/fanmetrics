'use strict';

// ---------------------------------------------------------------------------
// U7 — the findings READ MODEL. The one place the renderer's Today feed reads
// the published finding roster from (migrations 045/046, account-scoped by 051).
//
// ===========================================================================
// IT COMPUTES NOTHING. IT READS TWO TABLES AND JOINS THEM.
// ===========================================================================
// `findings` is owned by `../write-models/findings.js` and `finding_notifications`
// by `../findings/notify-lane.js`. Both of those modules refuse to re-derive an
// engine value, and so does this one: no ranking, no re-tiering, no score
// arithmetic, no clock. The roster arrives in its PUBLISHED ORDER
// (`order_key COLLATE BINARY, identity_fp COLLATE BINARY`) and is handed on in
// that order — re-sorting here would be a second implementation of the engine's
// scoring function and therefore a divergence source (§9).
//
// `rank_score_micros`, `order_key` and every evidence value stay DECIMAL STRINGS
// end to end. They routinely exceed what an IEEE double holds exactly, so this
// file never calls Number() on one and never compares two numerically. The
// renderer adapter converts to display units with BigInt, where the conversion
// is a display decision and can be audited as one.
//
// ===========================================================================
// ONE READ TRANSACTION, ROWS AND GENERATION AND DECISIONS TOGETHER
// ===========================================================================
// §9: a UI read returns the view model AND the generation from a single read
// transaction, so a caller can never pair rows from one generation with a
// generation number from another. The presentation decisions are read inside
// THAT SAME transaction for the same reason: a decision row that arrived between
// two separate reads would present a tier for a roster the caller is not holding.
// `readCurrentGeneration` is therefore called with `manageTransaction:false`
// inside a transaction this function owns.
//
// ===========================================================================
// THE PRESENTED TIER IS THE NOTIFY LANE'S, NOT THE ENGINE'S
// ===========================================================================
// `findings.tier` is a member of the hashed R14 record and never moves. What the
// user is SHOWN is `finding_notifications.presented_tier` — the read-side
// decision (U5) that spends the 3-seat notify budget and the one-seat-per-entity
// rule. Both are published on every row, plus the `demotion_reason` that names
// WHY a notify-tier finding was badged, because a badge with no reason is a
// silent demotion.
//
// optimize-16 w0-5 fix round (2026-09-25): for a DECIDED row, `presentedTier`
// is the lane's pure plan (presentation/findings.js `planLane`) recomputed on
// read over the stored first-notified stamps and the current capture context —
// the same function the lane persists with, so it equals the stored value
// whenever the lane has run over the same data, and it cannot contradict
// `presentation.tier` / `presentation.bell` / `counts` / `bellCount` when it
// has not. The stored value rides along as `storedPresentedTier`.
//
// A roster row with NO decision row is reported as `presentedTier: null`, never
// coerced to its engine tier: "the lane has not decided this yet" and "the lane
// decided badge" are different facts, and only one of them is a presentation.
//
// ===========================================================================
// THE 051 SENTINEL IS INVISIBLE TO EVERY REAL ACCOUNT
// ===========================================================================
// `unattributed:pre-051` names rows migration 051 could not attribute to any
// account. They are readable by a diagnostic and are NEVER a real account's
// findings, so this read refuses that id outright rather than letting a caller
// pass it in and render an unattributable history as somebody's roster.
//
// ===========================================================================
// HONEST EMPTIES — THREE OF THEM, AND THEY ARE NOT THE SAME
// ===========================================================================
//   read:false                → the store could not be read (no DB handle, no
//                               table, a SQL failure). NOT an empty roster.
//   read:true, generation:null→ nothing is recorded for this account. Either no
//                               pass has ever run, or one ran before migration
//                               053 and left no note (053 deliberately does not
//                               backfill an instant it does not know).
//   read:true, generation:N   → a publication is on record at generation N.
//                               `findings: []` alongside it is a pass that RAN
//                               and published nothing — a real answer, and
//                               `passRan:true` is how it says so.
// A caller that merges the first into either of the others prints "no findings"
// over a failed read, which is the one thing this model exists to prevent.
//
// `passRan` (053) is the fact two Today surfaces used to disagree over: the
// grading pill derived it from `generation !== null` and printed "no findings
// pass has run", while the digest read the same read:true payload's empty family
// list and printed "the pass ran and published no finding". Both now read this
// one stored fact. It is THREE-VALUED: true (a publication is on record), false
// (none is), null (the roster was not read at all, so nothing may be claimed).
// ---------------------------------------------------------------------------

const log = require('electron-log');

const { tryDb } = require('../db/helpers/db-safe');
const {
  readCurrentGeneration,
  FINDINGS_UNATTRIBUTED_ACCOUNT_ID,
} = require('../write-models/findings');

const { readLaneContext } = require('../findings/notify-lane');
const presentation = require('./presentation/findings');

const NOTIFICATIONS_TABLE = 'finding_notifications';

/**
 * A FRESH object every time. Callers mutate view models, and a shared frozen
 * literal handed to two screens is one screen's edit away from being the other
 * screen's bug.
 */
function _empty(reason) {
  return {
    accountId: null,
    read: false,
    reason: reason || 'unreadable',
    generation: null,
    findingsRoot: null,
    // An UNREAD roster knows nothing about whether a pass ran. `false` would be
    // a claim; `null` is the absence of one. (053 — see _load.)
    passRan: null,
    publishedAt: null,
    publishedCount: null,
    findings: [],
    counts: { notify: 0, badge: 0, log: 0, undecided: 0 },
    clock: null,
    bellCount: 0,
  };
}

/**
 * loadFindings(accountId) → the account's CURRENT finding roster, joined to the
 * notify lane's presentation decisions.
 *
 * NEVER THROWS. Every failure is `{ read: false, reason }`.
 *
 * @param {string} accountId  the account whose roster to read. Required; there is
 *                            no device-wide roster (051).
 * @param {object} [options]
 * @param {object} [options.db]  explicit handle; defaults to the singleton.
 * @returns {{
 *   accountId: string|null,
 *   read: boolean,
 *   reason: string|null,
 *   generation: number|null,
 *   findingsRoot: string|null,
 *   passRan: boolean|null,
 *   publishedAt: string|null,
 *   publishedCount: number|null,
 *   findings: object[],
 *   counts: { notify: number, badge: number, log: number, undecided: number },
 * }}
 */
function loadFindings(accountId, options = {}) {
  if (typeof accountId !== 'string' || accountId.trim() === '') {
    return _empty('account-required');
  }
  const id = accountId.trim();
  if (id === FINDINGS_UNATTRIBUTED_ACCOUNT_ID) {
    // Readable by a diagnostic through the write model directly; never through
    // the renderer's lane. See the header.
    //
    // `id` IS a well-formed account identifier here — just one this read
    // refuses on policy grounds, not a malformed input. It is echoed on
    // `accountId` the same way the read-failed path below echoes its `id`,
    // so every response that names a *known* account keeps naming it: a
    // refusal must never be indistinguishable from "no account was given."
    const out = _empty('unattributed-sentinel');
    out.accountId = id;
    return out;
  }

  const db = (options && options.db) ? options.db : tryDb();
  if (!db) return _empty('no-database');

  try {
    return _load(db, id);
  } catch (err) {
    const message = (err && err.message) ? String(err.message) : String(err);
    log.warn(`[findings-read-model] read failed (contained) for ${id}: ${message}`);
    const out = _empty(`read-failed: ${message}`);
    out.accountId = id;
    return out;
  }
}

function _load(db, accountId) {
  db.exec('BEGIN');
  let roster;
  let decisionRows;
  let ctx = null;
  try {
    // manageTransaction:false — the transaction is THIS function's, so the
    // roster, its generation and the decisions below are one consistent read.
    roster = readCurrentGeneration({ db, accountId, manageTransaction: false });
    decisionRows = db.prepare(
      `SELECT identity_fp, entity, detector_id, presented_tier, engine_tier,
              demotion_reason, first_notified_generation, decided_at_generation, decided_at
         FROM ${NOTIFICATIONS_TABLE}
        WHERE account_id = ?`
    ).all(accountId);
    // optimize-16 w0-5: the presentation context (the artist's newest capture
    // day and the stream readings the rules need), read in THIS transaction so
    // the plan is computed over the same data as the roster it describes.
    ctx = readLaneContext(db, accountId);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* already gone */ }
    throw err;
  }

  const decisionByFp = new Map();
  for (const d of decisionRows) decisionByFp.set(d.identity_fp, d);

  // ── THE PRESENTATION BLOCK (optimize-16 w0-5, 2026-09-25) ──────────────────
  // The notify lane's own pure plan, recomputed over the same roster, the same
  // stored first-notified stamps and the same capture context. It is what the
  // bell, Today's Alerts and the Mac notifications read (`presentation.bell`),
  // with the one composed sentence, so none of them re-derives aging, dedupe,
  // precision or materiality. Recomputed rather than read from the stored
  // decision so a rule the lane has not re-run under yet (the lane runs only on
  // a findings pass) is still applied, and so its full reason — which 046's
  // CHECK cannot store — is still stated.
  const plan = presentation.planLane(roster.rows, {
    ctx,
    generation: roster.generation,
    entityOf: (fp) => {
      const d = decisionByFp.get(fp);
      return d && typeof d.entity === 'string' && d.entity ? d.entity : null;
    },
    priorOf: (fp) => {
      const d = decisionByFp.get(fp);
      return d ? { entity: d.entity, firstNotifiedGeneration: d.first_notified_generation } : null;
    },
  });
  let bellCount = 0;

  const counts = { notify: 0, badge: 0, log: 0, undecided: 0 };
  const findings = roster.rows.map((row, i) => {
    const d = decisionByFp.get(row.identityFp) || null;
    // NEVER coerced to the engine tier — see the header. For a row the lane
    // HAS decided, the tier reported is the lane's plan recomputed now (the
    // same `planLane` the lane persists, over the stored first-notified stamps
    // and today's capture context), so `presentedTier`, `counts`,
    // `presentation.tier`, `presentation.bell` and `bellCount` are one answer.
    // Before the fix round (2026-09-25) the stored value was reported here while
    // `presentation` said otherwise: Elias's three aged Spotify crossings read
    // `presentedTier: 'notify'` / `counts.notify: 3` beside `bellCount: 0`, and
    // 40 clone rows disagreed. The value as last STORED stays readable as
    // `storedPresentedTier` (it moves on the lane's next decide).
    const storedPresentedTier = d ? d.presented_tier : null;
    const planned = plan[i] || null;
    const presentedTier = d ? ((planned && planned.presentedTier) || storedPresentedTier) : null;
    if (presentedTier === 'notify') counts.notify += 1;
    else if (presentedTier === 'badge') counts.badge += 1;
    else if (presentedTier === 'log') counts.log += 1;
    else counts.undecided += 1;

    const address = row.address;
    return {
      identityFp: row.identityFp,
      // The ENGINE's tier, verbatim from the hashed record.
      tier: row.tier,
      status: row.status,
      // The NOTIFY LANE's decision (its plan, as above), or null when it has
      // not decided this row.
      presentedTier,
      storedPresentedTier,
      demotionReason: d ? (planned ? planned.demotionReason : d.demotion_reason) : null,
      firstNotifiedGeneration: d ? d.first_notified_generation : null,

      // The address 051 persists. `null` means "not recorded" (a pre-051 row or
      // one published without the engine's tuple), never "no address".
      detectorId: address ? address.detectorId : (d ? d.detector_id : null),
      entity: address ? address.entity : (d ? d.entity : null),
      platform: address ? address.platform : null,
      metric: address ? address.metric : null,
      direction: address ? address.direction : null,
      qualifier: address ? address.qualifier : null,
      window: row.window,

      // Decimal STRINGS, straight through. See the header.
      evidence: row.evidence,
      rankScoreMicros: row.rankScoreMicros,
      orderKey: row.orderKey,
      evidenceUnit: row.evidenceUnit,

      firstSeenGeneration: row.firstSeenGeneration,
      generation: row.generation,
      findingsRoot: row.findingsRoot,
      seenAt: row.seenAt,
      suppressedUntil: row.suppressedUntil,

      // The one presentation result every surface reads (see above).
      presentation: (() => {
        const block = presentation.presentationOf(row, plan[i], ctx);
        // An undecided row is never on the bell: "the lane has not decided"
        // cannot interrupt (and keeps bellCount === counts.notify).
        if (!d) block.bell = false;
        if (block.bell) bellCount += 1;
        return block;
      })(),
    };
  });

  // ── 053 · "RAN AND FOUND NOTHING" vs "NEVER RAN" ────────────────────────
  // `passRan` is the fact the Today grading pill and the digest were disagreeing
  // over: the pill derived it from `generation !== null`, which an empty
  // publication could not distinguish from an account nobody had evaluated, so
  // the pill printed "no findings pass has run" beside a digest saying the pass
  // "ran and published no finding". Both sentences are now read off the same
  // stored fact, and there are THREE values because there are three states:
  //   true   a publication is on record (rows or no rows)
  //   false  nothing is on record for this account
  // `publishedAt` and `findingCount` ride along so a surface can SAY when, and
  // say that the zero was measured.
  const publication = roster.publication || null;
  return {
    accountId,
    read: true,
    reason: null,
    generation: roster.generation,
    // Every live row of one generation carries the same root; reading it off the
    // first row rather than recomputing keeps this file free of engine math.
    // An EMPTY publication has no row to read it from, and its root — which is
    // real, taken over an empty roster — comes off the 053 record instead.
    findingsRoot: findings.length
      ? findings[0].findingsRoot
      : (publication ? publication.findingsRoot : null),
    passRan: publication !== null,
    publishedAt: publication ? publication.publishedAt : null,
    publishedCount: publication ? publication.findingCount : null,
    findings,
    counts,
    // The artist's newest capture day — the clock the 30-day rule measured
    // against. A date from the data, never the wall clock; null when unknown.
    clock: ctx ? ctx.clock : null,
    // How many rows the bell / notifications show under the presentation plan.
    bellCount,
  };
}

module.exports = { loadFindings };
