'use strict';

// ---------------------------------------------------------------------------
// OBS-RM — the observations READ MODEL. The FIRST consumer of migration 042's
// `observations` table.
//
// ===========================================================================
// WHY THIS FILE EXISTS
// ===========================================================================
// `PUBLISHABLE_TABLES` is exactly `['observations']` (electron/v2/sync/
// never-publish.js) and the pull transport applies crossed rows into that table
// through `applyCloudObservation` — but until this file landed NO read model
// read the table at all. A pull-only device was a WRITE-ONLY SINK: evidence
// arrived from the org's evidence writer, committed correctly, and was invisible
// to every screen. This read model, its `v2:observations:load` channel and the
// Settings › Sync "Received evidence" panel are the consumer that closes that.
//
// ===========================================================================
// THE TRAP — `MAX(capture_seq)`, NEVER `superseded_by IS NULL`
// ===========================================================================
// 042 creates `UNIQUE(dedup_key) WHERE superseded_by IS NULL` and the WRITE
// model maintains exactly one such row per cell. It is very tempting to read the
// current value of a cell with `WHERE superseded_by IS NULL`. THAT IS THE WRONG
// READ, and this file never issues it.
//
// The reason is branch 6 of the write model's conflict table (v1.3 §2.6 step 5,
// the OC-1 equal-quality FAIL-SAFE): when a NEWER capture arrives at EQUAL
// quality with a DIFFERENT value, the incumbent STAYS LIVE and the newer capture
// is stored SUBORDINATE (`new.superseded_by = live.id`). Branch 5 (strictly
// lower quality) does the same. So `superseded_by IS NULL` answers "which row
// currently owns the uniqueness slot" — a WRITE-PATH question — and on any cell
// that has taken branch 5 or 6 it hands back an OLDER capture while the newest
// evidence this device holds sits one row away, unread.
//
// `capture_seq` is the write model's own monotonic chain position: `_nextCaptureSeq`
// is `MAX(capture_seq) + 1` over the WHOLE chain of a `dedup_key` (contract §8.5
// step 2), so the highest `capture_seq` in a cell IS the most recently accepted
// capture for that cell, whichever branch accepted it. That is the reading a
// "what evidence do I currently hold" surface needs, and it is the one this file
// takes. `superseded_by` appears in this file in exactly one place: a COUNT of
// how many rows in the chain are non-live, published as history depth. It is
// never a selection predicate.
//
// (The tie-break: `capture_seq` is minted MAX+1 per `dedup_key` inside the write
// model's `BEGIN IMMEDIATE`, so a cell cannot hold two rows at the same seq. The
// aggregates below still count `DISTINCT dedup_key` rather than joined rows, so
// even a hand-inserted duplicate seq could not inflate a cell count.)
//
// ===========================================================================
// IT COMPUTES NOTHING. IT COUNTS ROWS AND REPORTS TIMESTAMPS.
// ===========================================================================
// No quality ranking (that is the §2.7 kernel's, and re-implementing it here is
// exactly the drift `compareQuality` exists to prevent), no supersession
// decision, no dedup-key derivation, no clock. `captured_at` and `received_at`
// are handed on VERBATIM as stored — they are timezone-anchored instants in
// mixed spellings (`Z` and `±HH:MM` both occur), so this file never string-sorts
// them as a proxy for instant order and never re-normalizes a stored byte. Where
// a "latest" is needed it is picked by `capture_seq` / `received_at` ordering
// within a single cell, and where a set-wide latest is reported it is labelled
// as the newest ARRIVAL (`received_at`, this device's own clock, one spelling)
// rather than the newest capture.
//
// ===========================================================================
// ORIGIN — WHAT THIS TABLE CAN AND CANNOT TELL YOU
// ===========================================================================
// `observations` HAS NO ORIGIN-DEVICE COLUMN. 042 stores `collector_kind`,
// `collector_id` and an optional `import_run_id`; the device that produced a row
// is simply not on it. So this file does NOT invent one. It reports two things
// it can actually derive:
//
//   1. THE LANE. A row is `local` when THIS WORKSPACE'S OWN LEDGERS claim
//      authorship of it — either its id appears in `sync_outbox` (this workspace
//      enqueued its publication) or it is `sync_eligibility = 'local_only'`
//      (a CSV/manual capture, which by owner ruling §1.3 is stamped local-only
//      at build time and deliberately never enqueues). Everything else is
//      `received`: the ONLY other way a row reaches this table is the pull
//      transport's `applyCloudObservation` seam, and a pulled row adopts the
//      ORIGIN device's client UUID as its local id, so nothing here claims it.
//
//      HONEST CAVEAT, STATED ON THE SURFACE TOO: after a workspace IMPORT the
//      sqlite file — `sync_outbox` included — is the EXPORTER'S. The lane
//      therefore names the AUTHORING WORKSPACE, not necessarily this Mac. That
//      is why the surface pairs this panel with the imported-snapshot banner.
//
//   2. THE DEVICE, WHERE ONE WAS RECORDED. `import_runs.device_id` is the one
//      device identity anywhere in 042's reach, and `observations.import_run_id`
//      is the only join to it. The three scrape projections (Phases 1-3) do not
//      open an import run, so their rows carry NO run and NO device — reported
//      as a `deviceId: null` bucket with `basis: 'not-recorded'`, never as
//      "unknown device" and never folded into a device that did record one.
//
// ===========================================================================
// PHASES — DERIVED FROM `metric_key`, WHICH IS WHERE THE PROJECTIONS PUT IT
// ===========================================================================
//   Phase 1 · snapshots     bare metric names — the four profile counts
//                           electron/v2/ingest/scrape-observations.js mints
//                           (`followers`, `following`, `total_posts`,
//                           `monthly_listeners`), `value_kind = 'count'`.
//   Phase 2 · post metrics  `post:<externalPostId>:<metric>`
//                           (electron/v2/ingest/post-metric-observations.js).
//   Phase 3 · comments      `comment:<externalPostId>:<externalCommentId>`
//                           (electron/v2/ingest/comment-observations.js),
//                           `value_kind = 'presence'`, value always 1.
// The prefixes are the projections' own, and the classification is a prefix
// test on them — NOT a re-derivation of anything. A metric key matching neither
// prefix is Phase 1's shape and is counted there; a future fourth lane would
// show up as `snapshots` until this list is extended, which is a visible
// miscount rather than a silent drop.
//
// ===========================================================================
// HONEST EMPTIES — THREE OF THEM, AND THEY ARE NOT THE SAME
// ===========================================================================
//   read:false                    → the store could not be read (no DB handle,
//                                   no 042 table, a SQL failure). NOT "no
//                                   evidence".
//   read:true,  cells:0           → the table is readable and holds nothing for
//                                   this scope. TODAY THIS IS THE COMMON STATE:
//                                   on a device that has never pulled, and on
//                                   the writer's own Mac before its first
//                                   projection, zero is the true answer.
//   read:true,  cells:N           → N live evidence cells.
// A caller that merges the first into the second prints "no evidence received"
// over a failed read, which is the one thing this model exists to prevent.
//
// NEVER THROWS. Every failure is `{ read:false, reason }`.
// ---------------------------------------------------------------------------

const log = require('electron-log');

const { tryDb } = require('../db/helpers/db-safe');

const OBSERVATIONS_TABLE = 'observations';
const OUTBOX_TABLE = 'sync_outbox';
const IMPORT_RUNS_TABLE = 'import_runs';
const QUARANTINE_TABLE = 'sync_pull_quarantine';

// The two lanes. `local` = this workspace's ledgers claim authorship;
// `received` = they do not, and the pull seam is the only other way in.
const LANE_LOCAL = 'local';
const LANE_RECEIVED = 'received';

// The three projection phases, in the order a surface reads them.
const PHASE_SNAPSHOTS = 'snapshots';
const PHASE_POST_METRICS = 'postMetrics';
const PHASE_COMMENTS = 'comments';
const PHASE_KEYS = Object.freeze([PHASE_SNAPSHOTS, PHASE_POST_METRICS, PHASE_COMMENTS]);

// Owner ruling §1.3's stamp, restated from the write model rather than imported
// so this read never pulls the mutation path into a renderer read. The write
// model is the authority; `tests/observations-read-model.test.js` pins the two
// spellings against each other so a drift is a test failure.
const SYNC_ELIGIBILITY_LOCAL_ONLY = 'local_only';

// The default ceiling on the per-subject roster a single read returns. A
// coverage panel names subjects, it does not enumerate a device's whole history,
// and an unbounded roster on a writer's Mac is thousands of rows crossing IPC.
const DEFAULT_SUBJECT_LIMIT = 50;
const MAX_SUBJECT_LIMIT = 500;

/**
 * A FRESH object every time. Callers mutate view models, and a shared frozen
 * literal handed to two screens is one screen's edit away from being the other
 * screen's bug.
 */
function _emptyPhases() {
  const out = {};
  for (const key of PHASE_KEYS) {
    out[key] = { phase: key, cells: 0, rows: 0, latestCapturedAt: null, latestReceivedAt: null };
  }
  return out;
}

function _empty(reason, accountId) {
  return {
    accountId: accountId === undefined ? null : accountId,
    read: false,
    reason: reason || 'unreadable',
    totals: { cells: 0, rows: 0, supersededRows: 0, subjects: 0 },
    phases: _emptyPhases(),
    lanes: [],
    devices: [],
    subjects: [],
    subjectsTruncated: false,
    latestArrival: null,
    quarantine: null,
  };
}

function _readable(accountId) {
  const out = _empty(null, accountId);
  out.read = true;
  out.reason = null;
  return out;
}

function _tableExists(db, name) {
  try {
    const row = db.prepare(
      "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name = ?",
    ).get(name);
    return !!(row && row.ok);
  } catch (_) {
    return false;
  }
}

function _text(value) {
  return (typeof value === 'string' && value.trim() !== '') ? value : null;
}

function _int(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

/**
 * Classify one `metric_key` into its projection phase.
 *
 * A PREFIX TEST on the projections' OWN spellings, and nothing more. It parses
 * no id out of the key and asserts no structure beyond the prefix, because the
 * post/comment ids inside the key are platform strings this file has no business
 * interpreting.
 */
function classifyPhase(metricKey) {
  const key = typeof metricKey === 'string' ? metricKey : '';
  if (key.startsWith('post:')) return PHASE_POST_METRICS;
  if (key.startsWith('comment:')) return PHASE_COMMENTS;
  return PHASE_SNAPSHOTS;
}

/**
 * Pick the NEWER of two `received_at` strings.
 *
 * `received_at` is THIS DEVICE'S clock, written by the write model from the
 * caller-supplied receiver clock (D4) — one device, one spelling — so a string
 * comparison over it is an instant comparison in practice. `captured_at` gets NO
 * such helper: it is the COLLECTOR's clock, stored verbatim in whatever
 * offset-bearing spelling arrived, and comparing two of those as strings is the
 * exact defect `_newestTombstone` in the write model exists to avoid. Where this
 * file reports a `latestCapturedAt` it is the capture of the row already chosen
 * by `received_at`, never the winner of a captured_at sort.
 */
function _newerReceived(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return b > a ? b : a;
}

/**
 * loadObservationsEvidence(accountId, options) → the evidence this device
 * currently holds in `observations`, per phase, per lane and per subject.
 *
 * NEVER THROWS.
 *
 * @param {string|null} [accountId]  scope to ONE account (`observations.subject_id`
 *                                   is the owning account UUID for every row the
 *                                   three projections mint). `null`/omitted reads
 *                                   the WHOLE device — which is what the Settings
 *                                   › Sync surface wants, because "did anything
 *                                   cross" is a device question, not an artist one.
 * @param {object} [options]
 * @param {object} [options.db]           explicit handle; defaults to the singleton.
 * @param {number} [options.subjectLimit] cap on the per-subject roster.
 * @returns {object} the view model documented in this file's header.
 */
function loadObservationsEvidence(accountId, options = {}) {
  const scope = _text(accountId);
  const db = (options && options.db) ? options.db : tryDb();
  if (!db) return _empty('no-database', scope);
  if (!_tableExists(db, OBSERVATIONS_TABLE)) return _empty('no-observations-table', scope);

  try {
    return _load(db, scope, options);
  } catch (err) {
    const message = (err && err.message) ? String(err.message) : String(err);
    log.warn(`[observations-read-model] read failed (contained): ${message}`);
    return _empty(`read-failed: ${message}`, scope);
  }
}

/**
 * THE LIVE-CELL CTE — the one place the trap is avoided, expressed once.
 *
 * `live` names, for every `dedup_key` in scope, the HIGHEST `capture_seq` in
 * that cell's chain. Joining `observations` back onto it yields exactly the most
 * recently accepted capture per cell. `superseded_by` is NOT in the predicate
 * and must never be added to it — see this file's header.
 *
 * The scope filter is applied INSIDE the CTE as well as outside: a cell belongs
 * to one subject, so filtering the chain first keeps `MAX(capture_seq)` a
 * per-cell maximum over that cell's own rows and lets
 * `idx_observations_dedup_seq` cover it.
 */
function _liveCellSql(scoped) {
  const where = scoped ? 'WHERE subject_id = ?' : '';
  return `
    WITH live AS (
      SELECT dedup_key, MAX(capture_seq) AS capture_seq
        FROM ${OBSERVATIONS_TABLE}
        ${where}
       GROUP BY dedup_key
    )
  `;
}

function _params(scope, extra) {
  const base = scope ? [scope] : [];
  return extra ? base.concat(extra) : base;
}

function _load(db, scope, options) {
  const out = _readable(scope);
  const scoped = scope !== null;
  const cte = _liveCellSql(scoped);
  const outerWhere = scoped ? 'WHERE o.subject_id = ?' : '';

  // ── Chain depth: how much append-only history stands behind the live cells.
  // This is the ONLY place `superseded_by` is read, and it is read as a COUNT,
  // never as a selection predicate.
  const depth = db.prepare(`
    SELECT COUNT(*) AS rows,
           SUM(CASE WHEN superseded_by IS NOT NULL THEN 1 ELSE 0 END) AS superseded,
           COUNT(DISTINCT dedup_key) AS cells,
           COUNT(DISTINCT subject_ref) AS subjects
      FROM ${OBSERVATIONS_TABLE}
      ${scoped ? 'WHERE subject_id = ?' : ''}
  `).get(..._params(scope));

  out.totals = {
    cells: _int(depth && depth.cells),
    rows: _int(depth && depth.rows),
    supersededRows: _int(depth && depth.superseded),
    subjects: _int(depth && depth.subjects),
  };

  if (out.totals.rows === 0) {
    // Readable, and genuinely empty. The common state today — see the header's
    // three empties. The quarantine ledger is still reported: rows REFUSED on
    // arrival are precisely the evidence a "nothing crossed" panel must not
    // stay silent about.
    out.quarantine = _quarantine(db);
    return out;
  }

  // ── The live rows, one per cell, with their lane and their recorded device.
  //
  // `lane` is decided in SQL rather than in JS so the whole classification is
  // one pass over an index-covered EXISTS, and so the local-only stamp and the
  // outbox ledger are read in the SAME statement that reads the row.
  //
  // BIND ORDER IS TEXTUAL, and this statement has three `?` in three clauses:
  //   1. the CTE's own scope filter   (present only when scoped)
  //   2. the local-only stamp in the CASE
  //   3. the outer scope filter       (present only when scoped)
  // Built here as one array in that order rather than spliced at the call, so
  // adding a fourth placeholder later has one obvious place to go.
  const liveParams = scoped
    ? [scope, SYNC_ELIGIBILITY_LOCAL_ONLY, scope]
    : [SYNC_ELIGIBILITY_LOCAL_ONLY];
  const liveRows = db.prepare(`
    ${cte}
    SELECT o.dedup_key        AS dedupKey,
           o.subject_id       AS subjectId,
           o.subject_ref      AS subjectRef,
           o.platform_key     AS platformKey,
           o.metric_key       AS metricKey,
           o.value_kind       AS valueKind,
           o.captured_at      AS capturedAt,
           o.received_at      AS receivedAt,
           o.capture_seq      AS captureSeq,
           o.collector_kind   AS collectorKind,
           o.collector_id     AS collectorId,
           o.quality_kind     AS qualityKind,
           r.device_id        AS runDeviceId,
           CASE
             WHEN o.sync_eligibility = ?                         THEN '${LANE_LOCAL}'
             WHEN EXISTS (SELECT 1 FROM ${OUTBOX_TABLE} x
                           WHERE x.table_name = '${OBSERVATIONS_TABLE}'
                             AND x.row_id = o.id)                THEN '${LANE_LOCAL}'
             ELSE '${LANE_RECEIVED}'
           END               AS lane
      FROM ${OBSERVATIONS_TABLE} o
      JOIN live ON live.dedup_key = o.dedup_key
                AND live.capture_seq = o.capture_seq
      LEFT JOIN ${IMPORT_RUNS_TABLE} r ON r.id = o.import_run_id
      ${outerWhere}
  `).all(...liveParams);

  // ── Fold. One pass, four groupings: phase, lane, device, subject. ─────────
  const phases = _emptyPhases();
  const laneMap = new Map();
  const deviceMap = new Map();
  const subjectMap = new Map();
  // Guard against a hand-inserted duplicate `(dedup_key, capture_seq)`: a cell
  // is counted ONCE regardless of how many rows the join returns for it.
  const seenCells = new Set();

  for (const row of liveRows) {
    const phase = classifyPhase(row.metricKey);
    const lane = row.lane === LANE_LOCAL ? LANE_LOCAL : LANE_RECEIVED;
    const firstForCell = !seenCells.has(row.dedupKey);
    if (firstForCell) seenCells.add(row.dedupKey);

    const bucketPhase = phases[phase];
    bucketPhase.rows += 1;
    if (firstForCell) bucketPhase.cells += 1;
    if (_newerReceived(bucketPhase.latestReceivedAt, row.receivedAt) === row.receivedAt) {
      bucketPhase.latestReceivedAt = row.receivedAt || bucketPhase.latestReceivedAt;
      // The capture of the row we just chose BY ARRIVAL — never the winner of a
      // captured_at string sort. See `_newerReceived`.
      bucketPhase.latestCapturedAt = row.capturedAt || null;
    }

    if (!laneMap.has(lane)) {
      laneMap.set(lane, {
        lane,
        cells: 0,
        latestCapturedAt: null,
        latestReceivedAt: null,
        phases: { [PHASE_SNAPSHOTS]: 0, [PHASE_POST_METRICS]: 0, [PHASE_COMMENTS]: 0 },
        collectorIds: new Set(),
      });
    }
    const laneBucket = laneMap.get(lane);
    if (firstForCell) {
      laneBucket.cells += 1;
      laneBucket.phases[phase] += 1;
    }
    if (row.collectorId) laneBucket.collectorIds.add(row.collectorId);
    if (_newerReceived(laneBucket.latestReceivedAt, row.receivedAt) === row.receivedAt) {
      laneBucket.latestReceivedAt = row.receivedAt || laneBucket.latestReceivedAt;
      laneBucket.latestCapturedAt = row.capturedAt || null;
    }

    // The device bucket. `null` is its own bucket and says WHY, rather than
    // being folded into a device that did record an id.
    const deviceId = _text(row.runDeviceId);
    const deviceKey = deviceId === null ? '\0none' : deviceId;
    if (!deviceMap.has(deviceKey)) {
      deviceMap.set(deviceKey, {
        deviceId,
        basis: deviceId === null ? 'not-recorded' : 'import-run',
        lane,
        cells: 0,
        latestReceivedAt: null,
      });
    }
    const deviceBucket = deviceMap.get(deviceKey);
    if (firstForCell) deviceBucket.cells += 1;
    deviceBucket.latestReceivedAt = _newerReceived(deviceBucket.latestReceivedAt, row.receivedAt);
    // SYMMETRY RULE — same as the subject bucket below: a device's reported
    // lane must reflect ALL rows seen for that device, not just whichever lane
    // happened to be recorded when its bucket was FIRST created. Before this
    // fix `lane` was set once at creation and never revisited, so two devices
    // holding the exact same {local, received} row sets could report different
    // single lanes purely from row order (local-row-first kept 'local' forever,
    // received-row-first kept 'received' forever) and neither could ever reach
    // 'mixed' — an order-dependent, asymmetric label. Re-checking on every row,
    // regardless of `firstForCell`, makes the label depend only on the SET of
    // lanes a device's cells span, never on which one arrived first.
    if (deviceBucket.lane !== lane) deviceBucket.lane = 'mixed';

    const subjectKey = row.subjectRef;
    if (!subjectMap.has(subjectKey)) {
      subjectMap.set(subjectKey, {
        subjectRef: row.subjectRef,
        subjectId: row.subjectId,
        platformKey: row.platformKey,
        lane,
        cells: 0,
        phases: { [PHASE_SNAPSHOTS]: 0, [PHASE_POST_METRICS]: 0, [PHASE_COMMENTS]: 0 },
        latestCapturedAt: null,
        latestReceivedAt: null,
      });
    }
    const subjectBucket = subjectMap.get(subjectKey);
    if (firstForCell) {
      subjectBucket.cells += 1;
      subjectBucket.phases[phase] += 1;
    }
    if (_newerReceived(subjectBucket.latestReceivedAt, row.receivedAt) === row.receivedAt) {
      subjectBucket.latestReceivedAt = row.receivedAt || subjectBucket.latestReceivedAt;
      subjectBucket.latestCapturedAt = row.capturedAt || null;
    }
    // A subject whose cells span both lanes is reported as `mixed` rather than
    // as whichever row happened to be read last.
    if (subjectBucket.lane !== lane) subjectBucket.lane = 'mixed';
  }

  out.phases = phases;

  out.lanes = Array.from(laneMap.values())
    .map((bucket) => ({
      lane: bucket.lane,
      cells: bucket.cells,
      phases: bucket.phases,
      collectorIds: Array.from(bucket.collectorIds).sort(),
      latestCapturedAt: bucket.latestCapturedAt,
      latestReceivedAt: bucket.latestReceivedAt,
    }))
    // `received` first: on the device this surface exists for, it is the answer.
    .sort((a, b) => (a.lane === LANE_RECEIVED ? -1 : 1) - (b.lane === LANE_RECEIVED ? -1 : 1));

  out.devices = Array.from(deviceMap.values())
    .sort((a, b) => b.cells - a.cells || String(a.deviceId).localeCompare(String(b.deviceId)));

  // NEWEST ARRIVAL FIRST, then `subject_ref` — a total order, so a truncated
  // roster is the same roster on every read rather than whatever the Map
  // happened to hold. A subject with no arrival stamp sorts last rather than
  // first (`''` is below every instant), which is the honest placement for one.
  const subjects = Array.from(subjectMap.values()).sort((a, b) => {
    const ra = a.latestReceivedAt || '';
    const rb = b.latestReceivedAt || '';
    if (ra !== rb) return rb > ra ? 1 : -1;
    return String(a.subjectRef).localeCompare(String(b.subjectRef));
  });

  const limit = _subjectLimit(options);
  out.subjectsTruncated = subjects.length > limit;
  out.subjects = subjects.slice(0, limit);

  // The one set-wide "when did evidence last arrive here", and the lane it
  // arrived on. Picked by `received_at` — this device's own clock.
  let latest = null;
  for (const laneBucket of out.lanes) {
    if (!laneBucket.latestReceivedAt) continue;
    if (latest === null || _newerReceived(latest.receivedAt, laneBucket.latestReceivedAt) === laneBucket.latestReceivedAt) {
      latest = {
        receivedAt: laneBucket.latestReceivedAt,
        capturedAt: laneBucket.latestCapturedAt,
        lane: laneBucket.lane,
      };
    }
  }
  out.latestArrival = latest;

  out.quarantine = _quarantine(db);
  return out;
}

function _subjectLimit(options) {
  const raw = options && options.subjectLimit;
  if (!Number.isInteger(raw) || raw <= 0) return DEFAULT_SUBJECT_LIMIT;
  return Math.min(raw, MAX_SUBJECT_LIMIT);
}

/**
 * The refusal ledger (`sync_pull_quarantine`, migration 044).
 *
 * A pulled row this device could not apply is recorded there and the cursor
 * advances PAST it — by design, so one poison row can never stall the pull. That
 * makes the ledger the ONLY place a refused arrival is visible, and a "received
 * evidence" panel that reported only what landed would be silent about exactly
 * the rows a person needs to know about.
 *
 * READ-ONLY, and deliberately not joined to `observations`: a quarantined row
 * has no local observation to join to. Returns `null` when the table is absent
 * (a database that predates 044), which is not the same as "nothing quarantined".
 */
function _quarantine(db) {
  if (!_tableExists(db, QUARANTINE_TABLE)) return null;
  try {
    const totals = db.prepare(
      `SELECT COUNT(*) AS rows, MAX(quarantined_at) AS latestAt FROM ${QUARANTINE_TABLE}`,
    ).get();
    const reasons = db.prepare(
      `SELECT reason_code AS code, COUNT(*) AS count
         FROM ${QUARANTINE_TABLE}
        GROUP BY reason_code
        ORDER BY count DESC, reason_code`,
    ).all();
    return {
      rows: _int(totals && totals.rows),
      latestAt: _text(totals && totals.latestAt),
      reasons: reasons.map((r) => ({ code: _text(r.code) || 'unknown', count: _int(r.count) })),
    };
  } catch (err) {
    // Contained: a quarantine read must never take the evidence read down with
    // it. `null` reads as "not reported", which is honest.
    log.warn(`[observations-read-model] quarantine read failed (contained): ${err && err.message}`);
    return null;
  }
}

module.exports = {
  loadObservationsEvidence,
  classifyPhase,
  PHASE_KEYS,
  PHASE_SNAPSHOTS,
  PHASE_POST_METRICS,
  PHASE_COMMENTS,
  LANE_LOCAL,
  LANE_RECEIVED,
  SYNC_ELIGIBILITY_LOCAL_ONLY,
  DEFAULT_SUBJECT_LIMIT,
  MAX_SUBJECT_LIMIT,
};
