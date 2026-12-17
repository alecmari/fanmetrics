'use strict';

// ---------------------------------------------------------------------------
// U4 — the post-scrape findings hook. The seam between the LIVE capture history
// and the packaged engine: it reads the app's own rows through the U3 adapter
// (`./adapter.js`), replays them into an in-memory engine store, runs the R21
// convergence loop, and publishes the resulting roster through the findings
// write model (`../write-models/findings.js`).
//
// It is called from `electron/scraper-runner.js` immediately AFTER the P1a
// observations-projection block, inside a try/catch, and it is built to the same
// posture as every other post-save hook in `electron/v2/ingest/**`:
//   - NEVER THROWS. Every failure is reported in the returned envelope.
//   - a findings failure NEVER fails a scrape. The snapshot has already
//     persisted by the time this runs; nothing here may undo that.
//   - every external call is individually guarded.
//
// ===========================================================================
// DEVICE SCOPE — THIS RUNS ON EVERY DEVICE, AND IS NOT WRITER-GATED
// ===========================================================================
// Unlike `electron/v2/ingest/scrape-observations.js`, this hook has no writer
// gate: every device that scrapes also evaluates and publishes its own roster.
// R15 (docs .../CONVERGENCE-ARCHITECTURE.md:159-162) constrains how many
// PUBLISHERS a single device may run — one, in the main process — not which
// devices may publish; R29(b) (:329-331) presupposes that every device
// evaluates and persists its own roster; and R16's cross-device root comparison
// is unreachable if only one device ever computes a root, because there would
// be nothing to compare against. The writer gate exists in the observations
// path because EVIDENCE minting has exactly one author per org: two devices
// minting the same capture would be two claims about one measurement. Findings
// are not evidence. They are LOCAL RECOMPUTATION over shared evidence — a pure
// function of the upstream vector U — so two devices computing them is the
// design working, not a double-write. The `findings` table is additionally
// structurally unpublishable: `electron/v2/sync/never-publish.js` is a
// fail-closed permit list whose `PUBLISHABLE_TABLES` is exactly
// ['observations'], so no findings row can enter a sync envelope by any path.
// "Publish" in this file therefore means ONE thing: a device-local write into
// the local `findings` table. It is NOT R15 gossip and NOT the R29(b)
// roster_record sync — both of those are later units and neither is wired here.
//
// ===========================================================================
// WHAT THIS MODULE DELIBERATELY DOES NOT DO
// ===========================================================================
//   * It reads NO CLOCK. `publishedAt` is minted by the CALLER, at the call
//     site in scraper-runner.js, and threaded through unchanged. The engine
//     reads no clock and neither does the findings write model; a clock read
//     here would be the one place the chain leaked non-determinism.
//   * It computes NOTHING the engine computes. Not the identity fingerprint,
//     not the rank score, not the findings root. The FULL R14 records are taken
//     from `result.records` exactly as the engine hashed them and handed to the
//     write model unmodified.
//   * It applies NO tiering, budgeting or suppression BEFORE publishing. Engine
//     output is persisted verbatim; a filter here would persist something the
//     root does not attest. The U5 notify lane (`./notify-lane.js`) is invoked
//     STRICTLY AFTER `publishRoster`, in the same capture tick, and it decides
//     PRESENTATION only: it writes `finding_notifications` and never touches
//     `findings.tier`.
//   * It emits NO IPC, NO notification and NO renderer signal. This unit is
//     write-only, and it stayed write-only when U7 landed: the renderer READS
//     what this module wrote, through the `v2:findings:load` read model, rather
//     than being pushed at. (The line this replaces said the legacy
//     `electron/ai/auto-analysis.js` path "keeps running untouched until the
//     renderer unit (U7) lands". U7 landed on 2026-08-27 and that module is now
//     RETIRED — owner ruling, PROGRESS.md:143 — so nothing runs beside this one
//     any more.)
//   * It never opens or closes a database handle of its own. `db` may be
//     injected; absent, the process-wide singleton is used, and a null
//     singleton is a REPORTED condition, not a thrown one.
//
// ===========================================================================
// THE MANIFEST IDENTITY IS BOOKKEEPING, NOT CONVERGENCE IDENTITY
// ===========================================================================
// The sessions this module replays are DERIVED FROM THE DATASET, not recorded
// from real capture runs: `groupIntoSessions` buckets the account's whole
// history by capture DATE. Their manifests therefore need three identity fields
// the replay does not actually possess, and each is supplied as a documented
// constant rather than sampled from process state:
//
//   deviceId    resolved from the same sync wiring `scrape-observations.js`
//               uses (`resolveSyncWiring`), falling back to 'local-device' when
//               it cannot be derived. It is MANIFEST BOOKKEEPING ONLY. It is
//               not convergence identity: `admitted_root`, `findings_root` and
//               every derived value are functions of the ROWS, and the manifest
//               id it feeds is a member of the `manifests` namespace of U, which
//               this device never gossips. Two devices holding the same evidence
//               produce the same roster regardless of what this string is.
//   bootEpoch   the stable constant 0. A real boot epoch is process state, and
//               these manifests are dataset-derived: sampling the host's boot
//               would make an identical dataset replay to a different manifest
//               id on every restart, for no gain.
//   semanticFp  the stable literal 'capture-v2' — the fingerprint of the
//               adapter's mapping, which changes only when that mapping does.
//               ('capture-v1' until 2026-09-24: optimize-16 U25 re-mapped
//               monthly_listeners from 'gauge' to 'rolling'.)
//
// ===========================================================================
// EVERY RUN IS A NEW GENERATION — OF ONE ACCOUNT
// ===========================================================================
// Two identical scrapes produce two generations with identical membership. That
// is correct, not a defect: `generation` records WHEN a roster was published,
// while `first_seen_generation` (R21) is write-once and records when an identity
// first appeared. An identity present in both runs keeps its original
// `first_seen_generation`; one that left is STAMPED `superseded_at_generation`
// and kept, never deleted.
//
// Generations are PER ACCOUNT (migration 051), and so is everything else this
// module writes. This function has always evaluated exactly one account — the
// adapter loads by `accountId` and the store is rebuilt per call — but before
// 051 it PUBLISHED device-wide, so scraping account B retired account A's live
// roster, empty rosters included. The `accountId` is now threaded into
// `publishRoster`, into the generation probes below, and into the notify lane,
// so a roster can only ever supersede its own account's previous roster.
// ---------------------------------------------------------------------------

const log = require('electron-log');

const { getDbSafe } = require('../db/helpers/db-safe');
const { loadObservations, groupIntoSessions } = require('./adapter');
const { createStore } = require('../engine/store');
const { evaluateToConvergence, EVALUATION_STATUS } = require('../engine/engine');
const {
  publishRoster,
  readCurrentGeneration,
  FINDINGS_TABLE,
} = require('../write-models/findings');
const { resolveSyncWiring } = require('../sync/sync-identity');
const { decideNotifications } = require('./notify-lane');

/**
 * The engine parameters, FROZEN at the values the backtest was run under
 * (`ops/explore-engine-lab/backtest/run.mjs:141`).
 *
 *   clampSlackDays 2       tolerate a capture whose event day runs slightly
 *                          ahead of the capture instant.
 *   maxRowsPerEntityDay 50 far above this dataset's seven-platforms-per-release.
 *
 * These are not tuning knobs to be reconsidered per call site: the backtest's
 * findings were argued against these numbers, and a caller passing different
 * ones would be reporting on an engine nobody assessed.
 */
const ENGINE_PARAMS = Object.freeze({ clampSlackDays: 2, maxRowsPerEntityDay: 50 });

/** Manifest identity constants — see the header for why each is a constant. */
const DEFAULT_DEVICE_ID = 'local-device';
const BOOT_EPOCH = 0;
const SEMANTIC_FP = 'capture-v2';

/** Reasons this module reports in its own vocabulary. */
const RUN_REASONS = Object.freeze({
  ACCOUNT_REQUIRED: 'account-required',
  PUBLISHED_AT_REQUIRED: 'published-at-required',
  DB_UNAVAILABLE: 'db-unavailable',
  /** Defensive: the engine result did not carry the R14 records to publish. */
  RECORDS_UNEXPOSED: 'E_ENGINE_RECORDS_UNEXPOSED',
  ROOT_UNEXPOSED: 'E_ENGINE_ROOT_UNEXPOSED',
  PUBLISH_FAILED: 'E_FINDINGS_PUBLISH_FAILED',
  RUN_FAILED: 'E_FINDINGS_RUN_FAILED',
});

const INSTANT_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T/;

const _nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Resolve the device id the way `scrape-observations.js#_defaultResolveWiring`
 * does — replicated rather than imported because that module is an ingest hook
 * and requiring it from here would couple two independent post-scrape lanes.
 *
 * The DERIVATION is not replicated: the three gathered values go straight into
 * the one `resolveSyncWiring`. Every read is individually caught, and an
 * unresolvable wiring yields the documented fallback rather than a throw —
 * a device that is not enrolled anywhere still evaluates its own findings.
 *
 * @returns {string} the device id, or DEFAULT_DEVICE_ID
 */
function _defaultResolveDeviceId() {
  const settings = (() => {
    try { return require('../../store').loadSettings() || {}; } catch (_) { return null; }
  })();
  const session = (() => {
    try {
      const { createSecretStore } = require('../../store/secret-store');
      const { IDENTITY_NAMESPACE, IDENTITY_ENTRY } = require('../../identity/identity-store');
      const secretStore = createSecretStore();
      return (secretStore && typeof secretStore.getEntry === 'function'
        && secretStore.getEntry(IDENTITY_NAMESPACE, IDENTITY_ENTRY)) || null;
    } catch (_) { return null; }
  })();
  const identity = (() => {
    try { return require('../../store/device-key-store').getIdentity(); } catch (_) { return null; }
  })();

  try {
    const wiring = resolveSyncWiring({ settings, session, identity });
    return _nonEmpty(wiring && wiring.deviceId) ? wiring.deviceId.trim() : DEFAULT_DEVICE_ID;
  } catch (_) {
    return DEFAULT_DEVICE_ID;
  }
}

/**
 * The generation this publication takes, FOR THIS ACCOUNT.
 *
 * The primary rule is the unit's: the account's current live roster's
 * generation plus one, or 0 when nothing of that account's is live.
 *
 * EVERY PROBE IS ACCOUNT-SCOPED (051). An unscoped high-water read would make
 * account A's publication history advance account B's counter, so B's
 * generations would jump by whatever A had done since — bookkeeping that names
 * the wrong history, and the same conflation that let one account's publication
 * supersede another's roster.
 *
 * THE SECOND READ IS NOT REDUNDANT. `readCurrentGeneration` reports only rows
 * that are NOT superseded, so an account whose entire roster was superseded by a
 * previously-published EMPTY roster (which a `refused` evaluation legitimately
 * publishes) has no live row to read a generation off, while still holding rows
 * at generation N. Taking 0 there would be refused by the write model's
 * strictly-advancing check and the account would never publish again. So when
 * the live roster is empty, the stored high-water mark is read directly — a
 * read-only SELECT, over the table name the write model itself exports, so
 * there is no second spelling of it here.
 *
 * MIGRATION 053 ANSWERS THE COMMON CASE EARLIER, AND THIS FALLBACK STAYS. The
 * durable publication record means `readCurrentGeneration` now returns the
 * empty publication's own generation, so the first branch above usually
 * suffices. It does not always: a database that has not yet applied 053, and a
 * pre-053 account 053 deliberately does not backfill, both still answer with no
 * generation and still need the high-water probes below. They are cheap, they
 * are correct in both worlds, and removing them would make this function's
 * correctness depend on a migration having run.
 *
 * NOTE the engine's `result.generation` plays no part in this. That is the
 * STORE's committed generation — how many sessions have been applied to the
 * in-memory replay — and it is not the publication generation. Conflating the
 * two would make the published generation a function of the dataset's session
 * count rather than of this account's publication history.
 *
 * @param {object} db
 * @param {string} accountId
 * @returns {number}
 */
function _nextGeneration(db, accountId) {
  const current = readCurrentGeneration({ db, accountId });
  if (Number.isInteger(current.generation)) return current.generation + 1;

  // BOTH columns are read. A roster that was superseded by an EMPTY publication
  // leaves the supersession stamp as the only trace of that generation: no row
  // carries it in `generation`, because the empty publication inserted none. A
  // probe over `generation` alone would therefore hand back a number already
  // spent, and two publications would share a generation — which is exactly the
  // ambiguity `first_seen_generation <= g < superseded_at_generation` is read
  // against. Same ORDER BY / LIMIT 1 shape the write model uses: a read, never
  // an aggregation.
  const published = db
    .prepare(
      `SELECT generation FROM ${FINDINGS_TABLE}`
      + ' WHERE account_id = ? ORDER BY generation DESC LIMIT 1'
    )
    .get(accountId);
  const stamped = db
    .prepare(
      `SELECT superseded_at_generation AS g FROM ${FINDINGS_TABLE}`
      + ' WHERE account_id = ? AND superseded_at_generation IS NOT NULL'
      + ' ORDER BY superseded_at_generation DESC LIMIT 1'
    )
    .get(accountId);

  let high = null;
  if (published && Number.isInteger(published.generation)) high = published.generation;
  if (stamped && Number.isInteger(stamped.g) && (high === null || stamped.g > high)) high = stamped.g;
  return high === null ? 0 : high + 1;
}

/**
 * Evaluate the findings engine over one account's capture history and publish
 * the resulting roster into the local `findings` table.
 *
 * NEVER THROWS. Every failure is reported in the envelope.
 *
 * @param {object}  input
 * @param {string}  input.accountId    the account whose history is replayed
 * @param {string}  input.publishedAt  CALLER'S CLOCK, a timezone-anchored
 *                                     instant. Required — this module reads no
 *                                     clock (see the header).
 * @param {string}  [input.runId]      the scrape run id (informational only)
 * @param {string}  [input.deviceId]   manifest bookkeeping; resolved from the
 *                                     sync wiring when absent
 * @param {number}  [input.bootEpoch]  manifest bookkeeping; defaults to 0
 * @param {string}  [input.semanticFp] manifest bookkeeping; defaults to
 *                                     'capture-v2'
 * @param {object}  [input.db]         injected SQLite handle
 * @param {object}   [opts]                 TEST-ONLY injection seams
 * @param {Function} [opts._loadObservations]
 * @param {Function} [opts._evaluate]
 * @param {Function} [opts._publishRoster]
 * @param {Function} [opts._resolveDeviceId]
 * @param {Function} [opts._decideNotifications]
 * @returns {{ok: boolean, reason?: string, status?: string, refusalReason?: string,
 *            published?: number, generation?: number, findingsRoot?: string}}
 */
function runFindingsEvaluation(input, opts = {}) {
  try {
    return _run(input || {}, opts || {});
  } catch (err) {
    log.warn(`[findings-runner] evaluation failed (ignored): ${err && err.message}`);
    return { ok: false, reason: RUN_REASONS.RUN_FAILED };
  }
}

function _run(input, opts) {
  const accountId = input.accountId;
  if (!_nonEmpty(accountId)) return { ok: false, reason: RUN_REASONS.ACCOUNT_REQUIRED };

  const publishedAt = input.publishedAt;
  if (!_nonEmpty(publishedAt) || !INSTANT_PREFIX_RE.test(publishedAt)) {
    return { ok: false, reason: RUN_REASONS.PUBLISHED_AT_REQUIRED };
  }

  const db = input.db || getDbSafe();
  if (!db) return { ok: false, reason: RUN_REASONS.DB_UNAVAILABLE };

  // ── 1. the capture history, through the U3 adapter ────────────────────────
  const load = typeof opts._loadObservations === 'function' ? opts._loadObservations : loadObservations;
  const loaded = load({ accountId, db });
  const stats = (loaded && loaded.stats) || {};
  if (stats.ok !== true) {
    return { ok: false, reason: stats.reason || RUN_REASONS.RUN_FAILED };
  }
  const observations = Array.isArray(loaded.observations) ? loaded.observations : [];

  // ── 2. sessions ───────────────────────────────────────────────────────────
  const deviceId = _nonEmpty(input.deviceId)
    ? input.deviceId.trim()
    : (typeof opts._resolveDeviceId === 'function' ? opts._resolveDeviceId() : _defaultResolveDeviceId());
  const bootEpoch = Number.isInteger(input.bootEpoch) ? input.bootEpoch : BOOT_EPOCH;
  const semanticFp = _nonEmpty(input.semanticFp) ? input.semanticFp : SEMANTIC_FP;

  const sessions = groupIntoSessions(observations, {
    deviceId: _nonEmpty(deviceId) ? deviceId : DEFAULT_DEVICE_ID,
    bootEpoch,
    semanticFp,
  });

  // ── 3. the in-memory replay, in capture-date order ────────────────────────
  // `applySession` accepts EXACTLY {manifest, rows} and refuses any other key
  // (store.js:355-364), so the adapter's `captureDate` — which is the grouping
  // key, not part of the session — is deliberately not passed through.
  //
  // A refused session is LOGGED, never thrown: one unapplied session costs its
  // own rows, and halting the whole evaluation over it would cost every other
  // day's as well.
  const store = createStore();
  let applied = 0;
  let refusedSessions = 0;
  const ordered = sessions.slice().sort((a, b) =>
    a.captureDate < b.captureDate ? -1 : a.captureDate > b.captureDate ? 1 : 0);
  for (const session of ordered) {
    const res = store.applySession({ manifest: session.manifest, rows: session.rows });
    if (res && res.applied) {
      applied += 1;
      continue;
    }
    refusedSessions += 1;
    log.warn(
      `[findings-runner] session ${session.captureDate} not applied for ${accountId}: `
      + `${(res && res.reason) || 'unknown reason'}`,
    );
  }

  // ── 4. the R21 convergence loop ───────────────────────────────────────────
  const evaluate = typeof opts._evaluate === 'function' ? opts._evaluate : evaluateToConvergence;
  const result = evaluate(store, ENGINE_PARAMS) || {};

  // ── 5. a failed pass publishes NOTHING (R22) ──────────────────────────────
  if (result.status === EVALUATION_STATUS.FAILED) {
    log.warn(
      `[findings-runner] evaluation failed for ${accountId}: `
      + `${result.refusalReason || 'unknown reason'}; nothing published`,
    );
    return {
      ok: false,
      reason: result.refusalReason || RUN_REASONS.RUN_FAILED,
      status: result.status,
      refusalReason: result.refusalReason,
    };
  }

  // Defensive wiring check, not a state of the data. U3.5 exposes the FULL R14
  // records on every non-throwing path (including `refused`), so a non-array
  // here means the engine seam has drifted — and publishing a trimmed roster
  // item in place of a record would persist something `findings_root` does not
  // attest.
  if (!Array.isArray(result.records)) {
    log.warn(`[findings-runner] engine result carries no records array for ${accountId}; nothing published`);
    return { ok: false, reason: RUN_REASONS.RECORDS_UNEXPOSED, status: result.status };
  }

  const root = result.findingsRoot;
  if (!root || typeof root.root !== 'string' || root.root.length === 0) {
    log.warn(`[findings-runner] engine result carries no findings root for ${accountId}; nothing published`);
    return { ok: false, reason: RUN_REASONS.ROOT_UNEXPOSED, status: result.status };
  }

  // ── 6/7. publish ──────────────────────────────────────────────────────────
  // A `refused` evaluation DOES publish: its empty roster and its REAL root are
  // the honest record that this device evaluated and found nothing, and
  // withholding them would leave the previous generation's findings standing as
  // if they were still current.
  const publish = typeof opts._publishRoster === 'function' ? opts._publishRoster : publishRoster;
  let generation;
  let published;
  try {
    generation = _nextGeneration(db, accountId);
    published = publish(
      {
        accountId,
        records: result.records,
        // The engine's address tuples, index-aligned with the records and handed
        // over verbatim. `identityFp` is a digest and cannot be read backwards,
        // so this is the ONLY point at which the address — detector, entity,
        // platform, metric, window, direction, qualifier — can reach disk. 045
        // discarded it and stored a NULL window on every row; 051 keeps it, so a
        // read model can name what a finding is about without re-running the
        // engine. Nothing here is derived and nothing here is hashed.
        identityTuples: Array.isArray(result.identityTuples) ? result.identityTuples : undefined,
        findingsRoot: root.root,
        generation,
        evaluatedOver: result.evaluatedOver,
        publishedAt,
      },
      { db },
    );
  } catch (err) {
    log.warn(
      `[findings-runner] roster publication refused for ${accountId}: `
      + `${(err && err.code) || ''} ${(err && err.message) || ''}`.trim(),
    );
    return { ok: false, reason: RUN_REASONS.PUBLISH_FAILED, status: result.status };
  }

  log.info(
    `[findings-runner] roster published for ${accountId}: ${result.records.length} finding(s) `
    + `at generation ${generation} (status ${result.status}`
    + `${result.refusalReason ? `/${result.refusalReason}` : ''}; `
    + `${applied} session(s) applied${refusedSessions ? `, ${refusedSessions} refused` : ''}; `
    + `${(published && published.superseded) || 0} superseded)`,
  );

  const envelope = {
    ok: true,
    status: result.status,
    published: result.records.length,
    generation,
    findingsRoot: root.root,
  };
  if (result.refusalReason) envelope.refusalReason = result.refusalReason;

  // ── 8. the U5 notify lane, in the SAME capture tick ───────────────────────
  // Read-side and strictly AFTER publishRoster: `tier` is a member of the hashed
  // R14 record, so nothing may re-tier between the engine and the write model.
  // The lane decides only PRESENTATION and writes only `finding_notifications`.
  //
  // `decidedAt` is the SAME publishedAt instant the runner received — no clock is
  // read here, so the roster and its presentation decision carry one instant.
  // `identityTuples` are the engine's index-aligned address tuples, handed over
  // verbatim; they are what lets the lane seat per ENTITY instead of per row.
  //
  // The lane is documented never to throw, and it is STILL guarded: a decoration
  // failure must never turn a successful publication into a failed envelope. The
  // publication is already committed and stands either way; the outcome is
  // reported additively as notifyOk / notifyReason.
  //
  // This still emits NO IPC, NO notification and NO renderer signal — the
  // `finding_notifications` write IS the deliverable until the renderer unit.
  const decide = typeof opts._decideNotifications === 'function'
    ? opts._decideNotifications
    : decideNotifications;
  try {
    const notify = decide({
      accountId,
      generation,
      decidedAt: publishedAt,
      identityTuples: result.identityTuples,
      db,
    }) || {};
    envelope.notifyOk = notify.ok === true;
    if (notify.ok === true) {
      envelope.notified = notify.notified;
      envelope.demoted = notify.demoted;
      log.info(
        `[findings-runner] notify lane decided generation ${generation} for ${accountId}: `
        + `${notify.notified} notified, ${notify.demoted} demoted`,
      );
    } else {
      envelope.notifyReason = notify.reason || 'notify-lane-refused';
      log.warn(
        `[findings-runner] notify lane declined generation ${generation} for ${accountId}: `
        + `${envelope.notifyReason}`,
      );
    }
  } catch (err) {
    envelope.notifyOk = false;
    envelope.notifyReason = `notify-lane-threw: ${(err && err.message) || String(err)}`;
    log.warn(
      `[findings-runner] notify lane threw for ${accountId} (contained; publication stands): `
      + `${(err && err.message) || String(err)}`,
    );
  }

  return envelope;
}

module.exports = { runFindingsEvaluation, ENGINE_PARAMS };
