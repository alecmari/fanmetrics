'use strict';

// ---------------------------------------------------------------------------
// The LIVE capture-history adapter: rows out of the app's own SQLite store,
// into the engine's seven-field observation contract.
//
// This is the packaged counterpart of `ops/explore-engine-lab/backtest/adapter.js`.
// That file is the SPEC and it is frozen: its three modelling decisions were
// argued once, in `ops/explore-engine-lab/backtest/report.md:26-32`, against the
// owner's real capture history. Nothing here re-derives or improves them. Where
// the two files differ, they differ only in the four ways the unit brief names,
// and each difference is marked `DIFFERENCE (x)` below so a reader can check
// the list is closed:
//
//   (a) `loadObservations` takes `{accountId, db?}` — the account is a required
//       parameter, not a constant. There is no MAX_COOPER_ACCOUNT_ID here; a
//       hardcoded account in shipped code is a one-user product.
//   (b) It NEVER constructs a database handle and NEVER closes one. The store
//       is a process-wide singleton owned by `electron/v2/db`; opening a second
//       handle to a WAL database from the same process, or closing the shared
//       one, is a defect in every caller at once. `db` may be injected (tests,
//       future callers with their own handle); absent, `getDbSafe()` supplies
//       the singleton, and a null singleton is a REPORTED condition, not a
//       thrown one — same never-throws posture as
//       `electron/v2/ingest/scrape-observations.js`.
//   (c) `groupIntoSessions` takes its manifest identity from the caller. The lab
//       could hardcode `deviceId: 'backtest'` because the replay had no device;
//       a real session's manifest names the real device, boot epoch and semantic
//       fingerprint, and this module has no business inventing any of the three.
//   (d) The lab's three comparatorless `.sort()` calls are written here with an
//       explicit bytewise comparator. The default comparator on strings already
//       IS that order, so the behaviour is identical — but the determinism
//       contract wants the order stated in the file that depends on it rather
//       than inherited from a language default.
//
// READ-ONLY, ALWAYS
// -----------------
// Every statement in this file is a SELECT. There is no INSERT, UPDATE, DELETE,
// PRAGMA or ATTACH anywhere in it, and it holds no transaction. It is a pure
// projection of what the store already contains.
//
// WHAT IS MAPPED, AND WHAT IS DELIBERATELY NOT
// --------------------------------------------
//   release_metric_points.streams     -> windowType 'counter'
//   daily_snapshots.monthly_listeners -> windowType 'rolling'
//
// Monthly listeners is a 28-DAY ROLLING figure, not a point-in-time level: one
// strong day lifts every reading for four weeks and then leaves the window. It
// was mapped 'gauge' until 2026-09-24 (optimize-16 U25), which made
// mad-rate-outlier treat 28 overlapping readings as independent days and raise
// a run of notifies per real event (463 findings on one account's series). The
// engine vocabulary has always carried 'rolling'; mad-rate-outlier now samples
// rolling series weekly. The runner's SEMANTIC_FP moved to 'capture-v2' with
// this mapping change.
//
// Rows whose `payload_json` carries a `$.period` key are SKIPPED. Those rows are
// rolling-window figures ("last 28 days", "l28", "last 7 days"), not cumulative
// counters: replaying them as a counter would hand the milestone ladder a series
// that legitimately goes down and hand CUSUM a mean shift every time the window
// rolls off a spike. The engine has no window-scoped counter semantics, so the
// honest move is to leave them out rather than to launder them into the wrong
// windowType. The count of what the rule removed is reported in `stats`, so the
// exclusion is stated rather than assumed.
//
// THE ONE MODELLING DECISION WORTH ARGUING ABOUT: PLATFORM LIVES IN `metric`
// -------------------------------------------------------------------------
// Admission stage K1 keeps at most ONE row per (entity, metric, eventDay) and it
// does NOT consider `source`. So if every platform's streams for one release
// shared entity="Marlow", metric="streams", then on a capture day that collected
// Spotify, Apple Music, SoundCloud and YouTube, six of the seven rows would be
// quarantined `cap:superseded` and the surviving "streams" series would be a
// jump-cut between whichever platform happened to be captured last. That is not
// a subtle loss: it is most of the dataset, and the counter series it leaves
// behind is not a counter at all.
//
// So the platform is folded into the metric name — `streams:spotify` — while
// `entity` stays the release title and `source` still carries the bare platform
// key, which is what the detectors publish as `candidate.platform`. Account-level
// rows need no such trick: the platform is already in the entity
// (`account:<platform>`), and for the same reason — several platforms report
// monthly listeners for one account, and pouring them into one entity/metric
// cell would put them in a K1 fight per day.
//
// PLATFORM FOLDING
// ----------------
// `apple` and `applemusic` are the same platform under two keys in this store,
// so they are folded to `applemusic` and a series cannot split on a key rename.
//
// DUPLICATE RELEASE TITLES
// ------------------------
// `entity` is the release title, so two releases sharing a title would share a
// series. Where that happens among releases that actually emit rows, the title
// is suffixed with the release id's first 8 characters. See `buildEntityNames`
// for why the rule is scoped to emitting releases.
//
// DETERMINISM
// -----------
// No clock, no locale, no floats. Values become micros through BigInt. Rows come
// back in a fixed SQL order and are re-sorted by content id before they are
// handed to a session manifest, so the result does not depend on SQLite's plan.
// ---------------------------------------------------------------------------

const { getDbSafe } = require('../db/helpers/db-safe');
const { snapshotsFrom } = require('../read-models/_effective-snapshots'); // fix16 corrections seam
const { dayKey } = require('../engine/calendar');
const { rowId: canonicalRowId } = require('../engine/canonical');

/** Micros scale: the contract's canonical fixed-point unit. */
const MICROS_PER_UNIT = 1000000n;

/** Platform keys that name one platform. */
const PLATFORM_FOLD = Object.freeze({ apple: 'applemusic', applemusic: 'applemusic' });

/**
 * Total bytewise comparator over strings.
 *
 * DIFFERENCE (d). The relational operators on JS strings compare UTF-16 code
 * units, which is byte order for every value sorted here (hex ids, ISO dates,
 * titles). Locale-aware comparison is banned outright: collation data ships with
 * the ICU build and differs between Node distributions, so a locale sort would
 * make the output a function of the machine.
 *
 * @param {string} a
 * @param {string} b
 * @returns {-1|0|1}
 */
function cmpBytewise(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Fold a stored platform key to its canonical form.
 * @param {string} key
 * @returns {string}
 */
function foldPlatform(key) {
  const lower = String(key).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(PLATFORM_FOLD, lower) ? PLATFORM_FOLD[lower] : lower;
}

const STRICT_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/**
 * Normalise a stored timestamp to the admission-legal `capturedAt` form.
 *
 * The store holds three shapes: a bare date, an ISO instant with milliseconds
 * and a `Z`, and an ISO instant with microseconds and a `+00:00` offset. Only
 * the middle one passes admission as written, so the other two are rewritten
 * into it rather than left to be quarantined `parse:captured-at` — a quarantined
 * row is a row the replay silently loses, and the loss would be concentrated in
 * whichever capture path happened to use the other format.
 *
 * A bare date becomes midnight UTC. That is a widening, and it is recorded as
 * such: it can only reorder two captures that already agree to the day, and K1's
 * tie-break (row id, bytewise) is total, so the outcome stays deterministic.
 *
 * @param {string} raw
 * @returns {string|null} a `YYYY-MM-DDTHH:MM:SS.mmmZ` string, or null
 */
function normalizeCapturedAt(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (STRICT_UTC_TIMESTAMP.test(raw)) {
    return raw.length === 20 ? `${raw.slice(0, 19)}.000Z` : raw;
  }
  const day = dayKey(raw.slice(0, 10));
  if (day === null) return null;
  if (raw.length === 10) return `${day}T00:00:00.000Z`;
  // '2026-05-25T20:14:07.787772+00:00' and friends: keep the civil time, drop
  // sub-millisecond precision and any offset. Every producer in this store
  // writes UTC, so no shifting is performed — and shifting on a guess would be
  // worse than truncating on a documented one.
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/.exec(raw);
  if (m === null) return `${day}T00:00:00.000Z`;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  const ss = Number(m[4]);
  if (hh > 23 || mm > 59 || ss > 59) return `${day}T00:00:00.000Z`;
  const millis = (m[5] === undefined ? '000' : `${m[5]}000`).slice(0, 3);
  return `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${millis}Z`;
}

/**
 * @param {number|bigint} value whole units
 * @returns {string} canonical decimal micros
 */
function toMicros(value) {
  return (BigInt(value) * MICROS_PER_UNIT).toString(10);
}

const RELEASE_POINTS_SQL = `
  SELECT r.id          AS release_id,
         r.title       AS title,
         p.platform_key AS platform_key,
         p.captured_at  AS captured_at,
         p.streams      AS streams
    FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
   WHERE r.account_id = ?
     AND p.streams IS NOT NULL
     AND json_extract(p.payload_json, '$.period') IS NULL
   ORDER BY p.captured_at, r.title, r.id, p.platform_key
`;

const PERIOD_ROWS_SQL = `
  SELECT COUNT(*) AS c
    FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
   WHERE r.account_id = ?
     AND p.streams IS NOT NULL
     AND json_extract(p.payload_json, '$.period') IS NOT NULL
`;

/**
 * Releases that actually contribute at least one admissible stream row, with
 * their titles — the input to the duplicate-title disambiguation below.
 */
const CONTRIBUTING_RELEASES_SQL = `
  SELECT r.id    AS release_id,
         r.title AS title,
         COUNT(*) AS n
    FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
   WHERE r.account_id = ?
     AND p.streams IS NOT NULL
     AND json_extract(p.payload_json, '$.period') IS NULL
   GROUP BY r.id, r.title
   ORDER BY r.title, r.id
`;

/** Every release row for the account, contributing or not. */
const ALL_RELEASES_SQL = `
  SELECT id AS release_id, title AS title
    FROM releases
   WHERE account_id = ?
   ORDER BY title, id
`;

// fix16 corrections: monthly_listeners is a correctable cell, so the series
// reads through the corrections seam (an active correction overrides the
// stored reading here exactly as it does on every screen).
const SNAPSHOTS_SQL = (db) => `
  SELECT platform_key      AS platform_key,
         snapshot_date     AS snapshot_date,
         scraped_at        AS scraped_at,
         monthly_listeners AS monthly_listeners
    FROM ${snapshotsFrom(db)}
   WHERE account_id = ?
     AND monthly_listeners IS NOT NULL
   ORDER BY snapshot_date, platform_key
`;

/**
 * Build the release-id -> entity-name map, suffixing only where a title is
 * genuinely ambiguous.
 *
 * Distinctness is only ever at risk between two releases that both EMIT rows: a
 * title shared with a release that contributes nothing cannot collide with
 * anything, and suffixing it would rename a track in the report for no gain. So
 * the rule is applied to the contributing set, and both the contributing and the
 * raw duplicate counts are returned so a caller can state what was actually
 * found rather than assert what was expected.
 *
 * @param {object[]} contributing rows of {release_id, title, n}
 * @param {object[]} allReleases rows of {release_id, title}
 * @returns {{names: Map<string,string>, suffixed: string[], rawDuplicateTitles: object[]}}
 */
function buildEntityNames(contributing, allReleases) {
  const contributingByTitle = new Map();
  for (const row of contributing) {
    const title = String(row.title).normalize('NFC');
    const bucket = contributingByTitle.get(title);
    if (bucket === undefined) contributingByTitle.set(title, [row]);
    else bucket.push(row);
  }

  const names = new Map();
  const suffixed = [];
  for (const [title, bucket] of contributingByTitle) {
    const ambiguous = bucket.length > 1;
    for (const row of bucket) {
      const id = String(row.release_id);
      const name = ambiguous ? `${title} (${id.slice(0, 8)})` : title;
      names.set(id, name);
      if (ambiguous) suffixed.push(name);
    }
  }

  // Reported, not acted on: duplicate titles as they stand in `releases`.
  const allByTitle = new Map();
  for (const row of allReleases) {
    const title = String(row.title).normalize('NFC');
    const bucket = allByTitle.get(title);
    if (bucket === undefined) allByTitle.set(title, [String(row.release_id)]);
    else bucket.push(String(row.release_id));
  }
  const rawDuplicateTitles = [];
  for (const [title, ids] of allByTitle) {
    if (ids.length < 2) continue;
    rawDuplicateTitles.push({
      title,
      releaseIds: ids.slice().sort(cmpBytewise),
      contributing: ids.filter((id) => names.has(id)).length,
    });
  }
  rawDuplicateTitles.sort((a, b) => cmpBytewise(a.title, b.title));

  return { names, suffixed: suffixed.sort(cmpBytewise), rawDuplicateTitles };
}

/**
 * The stats block, zeroed. Shape is fixed so an unavailable-store return is the
 * same object shape as a successful one — a caller must not have to branch on
 * field presence to read a counter.
 *
 * @returns {object}
 */
function emptyStats() {
  return {
    releasePointsRead: 0,
    releasePointsSkippedPeriod: 0,
    releasePointsSkippedUnparseable: 0,
    snapshotsRead: 0,
    snapshotsSkippedUnparseable: 0,
    counterObservations: 0,
    gaugeObservations: 0,
    duplicateObservations: 0,
    /** Largest single stream count seen, in whole units. */
    peakStreams: 0,
    /** Entity names that carry a release-id suffix because the title repeats. */
    suffixedEntities: [],
    /** Duplicate titles as they stand in `releases`, acted on or not. */
    rawDuplicateTitles: [],
    /** capturedAt strings that failed strict-UTC parse and were rewritten. */
    capturedAtRewritten: 0,
    ok: true,
    reason: null,
  };
}

/**
 * @param {string} reason
 * @returns {{observations: object[], stats: object}}
 */
function unavailable(reason) {
  const stats = emptyStats();
  stats.ok = false;
  stats.reason = reason;
  return { observations: [], stats };
}

/**
 * Read one account's capture history out of the live store and map it into
 * engine-contract observations.
 *
 * DIFFERENCE (a) and (b): the account is a required parameter and the handle is
 * never opened here. A missing account or an unavailable store is REPORTED
 * (`stats.ok === false`) rather than thrown, so a caller on a hook path cannot
 * be broken by a store that failed to bootstrap.
 *
 * @param {{accountId: string, db?: object}} options
 * @returns {{observations: object[], stats: object}}
 */
function loadObservations(options) {
  const accountId =
    options !== null && typeof options === 'object' ? options.accountId : undefined;
  if (typeof accountId !== 'string' || accountId.length === 0) {
    return unavailable('account-required');
  }
  const db = options.db === undefined || options.db === null ? getDbSafe() : options.db;
  if (db === null || db === undefined) return unavailable('db-unavailable');

  const stats = emptyStats();

  // Counted separately so a caller can state exactly how many rolling-window
  // rows the `$.period` rule removed rather than asserting that it did.
  const periodRow = db.prepare(PERIOD_ROWS_SQL).get(accountId);
  stats.releasePointsSkippedPeriod = periodRow === undefined ? 0 : periodRow.c;

  const { names, suffixed, rawDuplicateTitles } = buildEntityNames(
    db.prepare(CONTRIBUTING_RELEASES_SQL).all(accountId),
    db.prepare(ALL_RELEASES_SQL).all(accountId)
  );
  stats.suffixedEntities = suffixed;
  stats.rawDuplicateTitles = rawDuplicateTitles;

  /** @type {Map<string, object>} rowId -> observation (the raw set is a set) */
  const byId = new Map();

  function add(observation) {
    const id = canonicalRowId(observation);
    if (byId.has(id)) {
      stats.duplicateObservations += 1;
      return;
    }
    byId.set(id, observation);
  }

  for (const row of db.prepare(RELEASE_POINTS_SQL).all(accountId)) {
    stats.releasePointsRead += 1;
    const platform = foldPlatform(row.platform_key);
    const rawCapturedAt = String(row.captured_at);
    const eventTime = dayKey(rawCapturedAt.slice(0, 10));
    const capturedAt = normalizeCapturedAt(rawCapturedAt);
    const entity = names.get(String(row.release_id)) ?? String(row.title).normalize('NFC');
    // A row that will not normalise is EMITTED ANYWAY, carrying its raw
    // timestamp, so that admission quarantines it in the open. Dropping it here
    // would make the loss invisible; the quarantine is the design working.
    // `releasePointsSkippedUnparseable` therefore counts rows handed to
    // admission unnormalised, not rows discarded.
    if (eventTime === null || capturedAt === null) {
      stats.releasePointsSkippedUnparseable += 1;
    } else if (!STRICT_UTC_TIMESTAMP.test(rawCapturedAt)) {
      stats.capturedAtRewritten += 1;
    }
    if (Number(row.streams) > stats.peakStreams) stats.peakStreams = Number(row.streams);
    add({
      entity,
      metric: `streams:${platform}`,
      valueMicros: toMicros(row.streams),
      eventTime: eventTime ?? rawCapturedAt,
      capturedAt: capturedAt ?? rawCapturedAt,
      windowType: 'counter',
      source: platform,
    });
    stats.counterObservations += 1;
  }

  for (const row of db.prepare(SNAPSHOTS_SQL(db)).all(accountId)) {
    stats.snapshotsRead += 1;
    const platform = foldPlatform(row.platform_key);
    const rawScrapedAt = String(row.scraped_at);
    const rawSnapshotDate = String(row.snapshot_date);
    const eventTime = dayKey(rawSnapshotDate.slice(0, 10));
    const capturedAt = normalizeCapturedAt(rawScrapedAt);
    // Emitted rather than dropped, for the reason given in the counter loop.
    if (eventTime === null || capturedAt === null) {
      stats.snapshotsSkippedUnparseable += 1;
    } else if (!STRICT_UTC_TIMESTAMP.test(rawScrapedAt)) {
      stats.capturedAtRewritten += 1;
    }
    add({
      entity: `account:${platform}`,
      metric: 'monthly_listeners',
      valueMicros: toMicros(row.monthly_listeners),
      eventTime: eventTime ?? rawSnapshotDate,
      capturedAt: capturedAt ?? rawScrapedAt,
      windowType: 'rolling',
      source: platform,
    });
    // The stat keeps its historical name: it counts account-level listener
    // rows, whose windowType is now 'rolling' (see the header).
    stats.gaugeObservations += 1;
  }

  return { observations: [...byId.values()], stats };
}

/**
 * Group observations into capture sessions, one per capture DATE, in
 * chronological order.
 *
 * The session is the unit the device actually applies, and in this store a
 * capture run is a day: the scrapers write everything they collected under one
 * `captured_at` / `scraped_at` date. Grouping any finer would invent sessions
 * the device never had; any coarser would hide the ordering the sequence is
 * about.
 *
 * Each session carries a manifest whose `rowIds` are the session's content ids,
 * strictly ascending — the store's torn-transfer gate requires exactly that.
 *
 * DIFFERENCE (c): the device identity comes from the caller. `deviceSeq` is
 * still assigned here, 1-based and dense over the emitted sessions, because it
 * is a property of THIS sequence and not of the device.
 *
 * @param {object[]} observations
 * @param {{deviceId: string, bootEpoch: number, semanticFp: string}} identity
 * @returns {{captureDate: string, rows: object[], manifest: object}[]}
 */
function groupIntoSessions(observations, identity) {
  const { deviceId, bootEpoch, semanticFp } =
    identity !== null && typeof identity === 'object' ? identity : {};

  /** @type {Map<string, object[]>} */
  const byDate = new Map();
  for (const observation of observations) {
    const date = observation.capturedAt.slice(0, 10);
    const bucket = byDate.get(date);
    if (bucket === undefined) byDate.set(date, [observation]);
    else bucket.push(observation);
  }

  const dates = [...byDate.keys()].sort(cmpBytewise);
  return dates.map((captureDate, index) => {
    const rows = byDate.get(captureDate);
    const rowIds = rows.map((r) => canonicalRowId(r)).sort(cmpBytewise);
    return {
      captureDate,
      rows,
      manifest: {
        deviceId,
        bootEpoch,
        deviceSeq: index + 1,
        rowIds,
        semanticFp,
      },
    };
  });
}

module.exports = {
  MICROS_PER_UNIT,
  foldPlatform,
  normalizeCapturedAt,
  toMicros,
  buildEntityNames,
  loadObservations,
  groupIntoSessions,
};
