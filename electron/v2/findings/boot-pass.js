'use strict';

// ---------------------------------------------------------------------------
// THE BOOT-TIME FINDINGS PASS — seating a roster WITHOUT requiring a capture.
//
// ===========================================================================
// THE DEFECT THIS CLOSES
// ===========================================================================
// `runFindingsEvaluation` had exactly ONE call site: the post-scrape hook in
// `electron/scraper-runner.js`. Migration 051 additionally parks every
// pre-051 finding under the `unattributed:pre-051` sentinel, which the read
// model refuses, and 053 deliberately backfills no publication row.
//
// Net effect on a real workspace: an account that has not captured since the
// 051/053 merge has NO live findings and NO publication on record, so
// `v2:findings:load` answers `read:true, generation:null, passRan:false` and
// every findings widget on Today renders an absence — on a dataset that, when
// actually evaluated, yields hundreds of findings. The data was always there;
// nothing had ever been asked to look at it outside a scrape.
//
// This module is that ask. It is LOCAL RECOMPUTATION over evidence the owner
// already captured — the same pure function of the same rows the capture hook
// runs — so it collects nothing, reaches no network, and does not touch the
// capture contract. Capture stays manual-by-design and read-only.
//
// ===========================================================================
// WHAT THIS MODULE IS NOT
// ===========================================================================
//   * It is NOT a replacement for the scraper-runner call site. That call is
//     the CAPTURE-TIME refresh and it stays exactly where it is: a scrape must
//     re-evaluate immediately, not at the next boot. This pass COMPLEMENTS it
//     and is written to be a no-op whenever that hook has already run.
//   * It changes NOTHING about the engine, the adapter, the write model or the
//     notify lane. `runFindingsEvaluation` is reused verbatim, with the same
//     arguments the scrape hook passes, so a roster seated here is
//     byte-identical to one seated by a capture over the same rows.
//   * It reads NO CLOCK of its own beyond the one `publishedAt` instant the
//     runner requires from its caller — minted HERE for the same reason the
//     scrape hook mints it there: the runner, the engine and the write model
//     all read no clock, and this is the single clock read in the chain.
//
// ===========================================================================
// THE STALENESS RULE — THREE CLAUSES, ALL CHEAP
// ===========================================================================
// An account is evaluated when ANY of these holds:
//
//   (a) NO PUBLICATION IS ON RECORD (053's `findings_publications`). This is
//       the whole population the defect above describes: never evaluated,
//       evaluated before 053, or evaluated into the pre-051 sentinel. There is
//       no roster this device can vouch for, so it computes one.
//
//   (b) THE EVIDENCE IS NEWER THAN THE PUBLICATION. The watermark is the
//       LATEST instant across exactly the two row sources the engine consumes
//       through `./adapter.js`, under exactly the same admissibility
//       predicates:
//         release_metric_points.captured_at   streams IS NOT NULL and no
//                                             `$.period` key (rolling-window
//                                             rows are not counters and the
//                                             adapter drops them)
//         daily_snapshots.scraped_at          monthly_listeners IS NOT NULL
//       Matching the predicates matters: a watermark taken over rows the
//       adapter would discard would re-evaluate forever on evidence the engine
//       never sees.
//
//   (c) THE RULES ARE NEWER THAN THE PUBLICATION (2026-09-24 optimize-16
//       U25). A roster is a function of the evidence AND of the detector
//       rules. When the rules change (`DETECTOR_RULES_VERSION`), a roster
//       published under the old ones is stale even though no evidence moved,
//       and without this clause it would stand -- old thresholds, old
//       identities, 'active' -- until the account's next capture. The rules
//       carry the instant they took effect (`DETECTOR_RULES_EFFECTIVE_AT`, a
//       build constant, not a clock read); a publication stamped before it is
//       re-evaluated ONCE, after which its own published_at is past the
//       instant and the account is current again. The re-evaluation goes
//       through the ordinary runner, so every identity the new rules no longer
//       produce is SUPERSEDED by `publishRoster` exactly as on any other pass
//       -- stamped and kept, never deleted.
//
// COMPARISON IS PLAIN LEXICOGRAPHIC ORDER over ISO-8601 strings, which is
// chronological order for every shape this store holds (`2026-08-26`,
// `2026-08-26T11:02:03.000Z`, `2026-08-26T11:02:03.123456+00:00`). One
// consequence is deliberate and worth stating: a BARE DATE sorts BEFORE any
// instant on the same day (it is a prefix of it), so evidence stamped with
// today's date does not look newer than a publication made today. That is the
// behaviour we want — it makes the rule DAY-GRANULAR without a date parse, and
// day granularity is what stops the pass re-evaluating the same dataset on
// every boot. The cost is bounded and named: evidence that lands on the same
// day as the last publication, WITHOUT a capture (a CSV import is the only way
// that happens), waits for the next day's boot or the next capture. A capture
// re-evaluates through the scrape hook regardless, which is the case that
// actually matters.
//
// ===========================================================================
// SCOPE, ORDER, RE-ENTRANCY
// ===========================================================================
//   * NON-ARCHIVED ACCOUNTS ONLY. An archived account is not reported on by any
//     surface, and publishing a roster for one would spend the engine on rows
//     nothing reads. The `unattributed:pre-051` sentinel is not an `accounts`
//     row at all and is therefore never selected.
//   * SEQUENTIAL, one account at a time, YIELDING BETWEEN ACCOUNTS. The runner
//     is synchronous and CPU-bound (measured: ~430ms for a 631-finding account,
//     ~1ms for an empty one), so the pass hands the loop back between accounts
//     rather than holding the main process for the whole roster.
//   * RE-ENTRANT CALLS ARE REFUSED, not queued. Two overlapping passes would
//     race on the same account's generation counter, and the second one has
//     nothing to add: the first is already computing over the same rows.
//   * IT NEVER THROWS. Every failure is contained and reported in the summary,
//     per account. One account that cannot be evaluated must not cost the rest
//     of the workspace its roster.
//
// ===========================================================================
// THE MIGRATION GATE
// ===========================================================================
// The pass REFUSES TO RUN AT ALL when `findings_publications` (053) is absent.
// Without that table nothing can record that a pass ran, so every boot would
// re-evaluate every account forever — the exact runaway the staleness rule
// exists to prevent — and clause (a) could never become false. A database that
// old is a migration state, not a data state, and the honest response is to say
// so in one log line and do nothing.
// ---------------------------------------------------------------------------

const log = require('electron-log');

const { getDbSafe } = require('../db/helpers/db-safe');
const { runFindingsEvaluation } = require('./runner');
const { DETECTOR_RULES_EFFECTIVE_AT } = require('../engine/detectors');
const { IMPORT_PROVENANCE } = require('../import/history/preview');

/** Reasons this module reports in its own vocabulary. */
const BOOT_REASONS = Object.freeze({
  ALREADY_RUNNING: 'already-running',
  DB_UNAVAILABLE: 'db-unavailable',
  PUBLICATIONS_TABLE_ABSENT: 'publications-table-absent',
  ACCOUNTS_UNREADABLE: 'accounts-unreadable',
});

/** Per-account decisions, so a caller (and a test) can name them. */
const DECISIONS = Object.freeze({
  NO_PUBLICATION: 'no-publication',
  EVIDENCE_NEWER: 'evidence-newer',
  RULES_NEWER: 'rules-newer',
  CURRENT: 'current',
});

/**
 * Accounts this pass considers. Archived accounts are excluded — see the
 * header. ORDER BY id only so the pass is deterministic across boots.
 */
const ACCOUNTS_SQL = `
  SELECT id FROM accounts
   WHERE archived_at IS NULL
   ORDER BY id
`;

const PUBLICATION_SQL = `
  SELECT published_at FROM findings_publications WHERE account_id = ?
`;

/**
 * The two watermark probes. Each mirrors its counterpart in `./adapter.js`
 * (RELEASE_POINTS_SQL / SNAPSHOTS_SQL) predicate for predicate, and reads the
 * SAME column the adapter maps to `capturedAt` — `p.captured_at` for release
 * points, `scraped_at` (not `snapshot_date`) for daily snapshots.
 *
 * Both are single-row MAX reads over indexed, account-scoped sets.
 */
const WATERMARK_SQL = Object.freeze([
  `SELECT MAX(p.captured_at) AS mx
     FROM release_metric_points p
     JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ?
      AND p.streams IS NOT NULL
      AND json_extract(p.payload_json, '$.period') IS NULL`,
  // FU-IMPORT F2: a row the history import wrote is left out. Its scraped_at is
  // the noon of the day it describes, not a capture instant, so it must never
  // stand in as "evidence newer than the publication".
  `SELECT MAX(scraped_at) AS mx
     FROM daily_snapshots
    WHERE account_id = ?
      AND monthly_listeners IS NOT NULL
      AND NOT ${IMPORT_PROVENANCE.importedSql('daily_snapshots')}`,
]);

/** Module-scoped re-entrancy latch. See the header. */
let _running = false;

const _nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Is 053 applied on this handle? A `SELECT` against `sqlite_master` rather than
 * a probe-and-catch, so a real error in a real statement is never mistaken for
 * a migration gap.
 *
 * @param {object} db
 * @returns {boolean}
 */
function _publicationsTableExists(db) {
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'findings_publications'")
      .get();
    return !!row;
  } catch (_) {
    return false;
  }
}

/**
 * The latest instant across the evidence the engine actually consumes, or null
 * when this account contributes no admissible row.
 *
 * Each probe is guarded individually: a workspace whose `releases` table is
 * missing (a database that has not applied 005) still has snapshots, and the
 * absence of one source is not the absence of the other.
 *
 * @param {object} db
 * @param {string} accountId
 * @returns {string|null}
 */
function evidenceWatermark(db, accountId) {
  let max = null;
  for (const sql of WATERMARK_SQL) {
    let row = null;
    try {
      row = db.prepare(sql).get(accountId);
    } catch (err) {
      log.warn(
        `[findings-boot] watermark probe failed for ${accountId} (treated as no evidence): `
        + `${(err && err.message) || String(err)}`,
      );
      continue;
    }
    const mx = row && row.mx;
    if (_nonEmpty(mx) && (max === null || mx > max)) max = mx;
  }
  return max;
}

/**
 * Should this account be evaluated, and why?
 *
 * NEVER THROWS. An unreadable publication row is reported as `no-publication`,
 * which is the conservative answer: computing a roster we already hold costs
 * one evaluation, while skipping one we do not hold costs the board its
 * findings until the next capture.
 *
 * @param {object} db
 * @param {string} accountId
 * @param {string} [rulesEffectiveAt] TEST-ONLY override of
 *   DETECTOR_RULES_EFFECTIVE_AT (clause (c))
 * @returns {{evaluate: boolean, decision: string, publishedAt: (string|null),
 *            watermark: (string|null)}}
 */
function decideAccount(db, accountId, rulesEffectiveAt) {
  let publication = null;
  try {
    publication = db.prepare(PUBLICATION_SQL).get(accountId) || null;
  } catch (err) {
    log.warn(
      `[findings-boot] publication read failed for ${accountId} (treated as none on record): `
      + `${(err && err.message) || String(err)}`,
    );
    publication = null;
  }

  const publishedAt = (publication && _nonEmpty(publication.published_at))
    ? publication.published_at
    : null;
  if (publishedAt === null) {
    return { evaluate: true, decision: DECISIONS.NO_PUBLICATION, publishedAt: null, watermark: null };
  }

  const watermark = evidenceWatermark(db, accountId);
  if (watermark !== null && watermark > publishedAt) {
    return { evaluate: true, decision: DECISIONS.EVIDENCE_NEWER, publishedAt, watermark };
  }
  // Clause (c): a roster computed under older detector rules.
  const rulesAt = _nonEmpty(rulesEffectiveAt) ? rulesEffectiveAt : DETECTOR_RULES_EFFECTIVE_AT;
  if (publishedAt < rulesAt) {
    return { evaluate: true, decision: DECISIONS.RULES_NEWER, publishedAt, watermark };
  }
  return { evaluate: false, decision: DECISIONS.CURRENT, publishedAt, watermark };
}

/**
 * Run the boot-time findings pass over every non-archived account.
 *
 * NEVER THROWS. NEVER REJECTS. Every outcome is in the resolved summary.
 *
 * @param {object}   [input]
 * @param {object}   [input.db]     injected handle; absent, the singleton
 * @param {object}   [opts]                    TEST-ONLY injection seams
 * @param {Function} [opts._runFindingsEvaluation]
 * @param {Function} [opts._now]               () => ISO instant
 * @param {Function} [opts._yield]             () => Promise, between accounts
 * @param {string}   [opts._rulesEffectiveAt]  overrides clause (c)'s instant
 * @returns {Promise<{ok: boolean, reason?: string, evaluated: number,
 *                    skipped: number, failed: number, accounts: object[]}>}
 */
async function runFindingsBootPass(input = {}, opts = {}) {
  const empty = (reason) => ({ ok: false, reason, evaluated: 0, skipped: 0, failed: 0, accounts: [] });

  if (_running) {
    log.info('[findings-boot] a pass is already in flight; this call is refused rather than queued');
    return empty(BOOT_REASONS.ALREADY_RUNNING);
  }

  const db = (input && input.db) || getDbSafe();
  if (!db) {
    log.warn('[findings-boot] no database handle; nothing evaluated');
    return empty(BOOT_REASONS.DB_UNAVAILABLE);
  }

  // THE MIGRATION GATE. See the header: without 053 nothing can record that a
  // pass ran, so a pass would repeat on every boot forever.
  if (!_publicationsTableExists(db)) {
    log.warn(
      '[findings-boot] findings_publications (migration 053) is not present on this database; '
      + 'the boot pass is skipped so it cannot re-evaluate on every boot',
    );
    return empty(BOOT_REASONS.PUBLICATIONS_TABLE_ABSENT);
  }

  let accountRows;
  try {
    accountRows = db.prepare(ACCOUNTS_SQL).all();
  } catch (err) {
    log.warn(`[findings-boot] could not list accounts: ${(err && err.message) || String(err)}`);
    return empty(BOOT_REASONS.ACCOUNTS_UNREADABLE);
  }

  const run = typeof opts._runFindingsEvaluation === 'function'
    ? opts._runFindingsEvaluation
    : runFindingsEvaluation;
  const now = typeof opts._now === 'function' ? opts._now : () => new Date().toISOString();
  const yieldToLoop = typeof opts._yield === 'function'
    ? opts._yield
    : () => new Promise((resolve) => setImmediate(resolve));

  _running = true;
  const summary = { ok: true, evaluated: 0, skipped: 0, failed: 0, accounts: [] };
  try {
    for (const row of accountRows) {
      const accountId = row && row.id;
      if (!_nonEmpty(accountId)) continue;

      const decision = decideAccount(db, accountId, opts._rulesEffectiveAt);
      if (!decision.evaluate) {
        summary.skipped += 1;
        summary.accounts.push({ accountId, decision: decision.decision, evaluated: false });
        continue;
      }

      // The runner never throws; the guard is for the seam, not for it.
      let envelope;
      try {
        envelope = run({ accountId, publishedAt: now(), db });
      } catch (err) {
        envelope = { ok: false, reason: `boot-pass-threw: ${(err && err.message) || String(err)}` };
      }

      if (envelope && envelope.ok === true) {
        summary.evaluated += 1;
        summary.accounts.push({
          accountId,
          decision: decision.decision,
          evaluated: true,
          published: envelope.published,
          generation: envelope.generation,
          status: envelope.status,
        });
        // ONE LINE PER ACCOUNT, with the seated count — the reconcile's idiom.
        log.info(
          `[findings-boot] ${accountId}: seated ${envelope.published} finding(s) at generation `
          + `${envelope.generation} (${decision.decision}; status ${envelope.status}`
          + `${envelope.refusalReason ? `/${envelope.refusalReason}` : ''})`,
        );
      } else {
        summary.failed += 1;
        const reason = (envelope && envelope.reason) || 'unknown reason';
        summary.accounts.push({ accountId, decision: decision.decision, evaluated: false, reason });
        log.warn(`[findings-boot] ${accountId}: evaluation did not publish — ${reason}`);
      }

      // Hand the loop back before the next account so a large workspace never
      // holds the main process for the whole roster.
      await yieldToLoop();
    }
  } finally {
    _running = false;
  }

  log.info(
    `[findings-boot] pass complete: ${summary.evaluated} account(s) evaluated, `
    + `${summary.skipped} already current, ${summary.failed} failed`,
  );
  return summary;
}

/** TEST-ONLY: clear the re-entrancy latch a thrown-through test may have left. */
function _resetForTest() { _running = false; }

module.exports = {
  runFindingsBootPass,
  decideAccount,
  evidenceWatermark,
  BOOT_REASONS,
  DECISIONS,
  _resetForTest,
};
