'use strict';

// ---------------------------------------------------------------------------
// PHASE 2 — post metrics → observations projection.
//
// The second production producer of rows in migration 042's `observations`
// table, and the exact sibling of the Phase 1 profile-count projection in
// electron/v2/ingest/scrape-observations.js. Everything structural is that
// module's shape, deliberately: the writer gate, the once-per-process refusal,
// the never-throws envelope, the injected wiring/clock/write-model seams, and
// the cap. What differs is the EVIDENCE it reads (this run's
// `post_metric_points` rows rather than the persisted snapshot's profile
// counts) and one honesty rule (below) that Phase 1 does not have.
//
// Called from scraper-runner.js immediately AFTER the P1a projection block and
// BEFORE the U4 findings block, inside a try/catch, so a projection failure can
// never fail a run whose snapshot has already persisted.
//
// ---------------------------------------------------------------------------
// THE SUBJECT IS THE ACCOUNT; THE POST LIVES IN `metric_key`
// ---------------------------------------------------------------------------
// `subject_ref` is the ACCOUNT's `acct:` ref from the single shared
// `deriveIdentity` (src/shared/identity-census.js) — the same subject Phase 1
// mints against, and the same one `subject_tombstones` is keyed on, so an
// account deletion suppresses this lane exactly as it suppresses that one.
// Post identity is carried in `metric_key` as `post:<external_post_id>:<metric>`
// and NEVER by a second subject vocabulary.
//
// The post component is `posts.external_post_id` — the PLATFORM's own id, which
// is stable across re-scrapes and shared between devices — and never
// `canonical_key`, which is a device-local composite this lane must not publish
// into an identity that syncs.
//
// ---------------------------------------------------------------------------
// ZERO IS EVIDENCE; NULL IS NOT. THE DISTINCTION IS PRESERVED AT SOURCE.
// ---------------------------------------------------------------------------
// Phase 1 mints strictly-positive integers only, because a profile counter that
// reads 0 is far more likely to be a failed DOM read than a real "0 followers".
// Post metrics are the opposite case: a post with zero likes is an ordinary,
// true fact, and refusing to mint it would make the lane silently unable to
// describe the most common state of a small account's posts.
//
// That is only safe because the null/0 distinction survives all the way from
// the scraper to the row this module reads. `ingest/posts-mirror.js:41` binds
// `likes: post.likes ?? null` (and the same for comments/views/shares/saves) —
// `??`, not `||`, so a genuine 0 is NOT coerced to null and a missing metric is
// NOT coerced to 0 — and `write-models/posts.js:377` binds those five values
// into the INSERT verbatim, with no defaulting of its own. A NULL column here
// therefore means "this platform/scraper did not report this metric", and a 0
// means "it reported zero".
//
// So: 0 MINTS. NULL MINTS NOTHING (no row, and no `absent_reason` row either —
// Phase 2 asserts no absence vocabulary). A non-integer (a float that somehow
// reached the column) mints nothing, because `observations.value` is INTEGER
// and contract §7.1 admits only integer-or-null.
//
// ---------------------------------------------------------------------------
// WHY THE QUALITY IS UNIFORM
// ---------------------------------------------------------------------------
// Every post metric on this path is an unlabeled DOM reading: unlike
// `followers`, none of them carries a legacy provenance label, so all five take
// the sanctioned legacy fallback `mapLegacySource(null)` ⇒ quality `rounded`
// with the collector kind left open, which we close to `dom_scrape` because
// that is what this path is. No `collectorKind` HINT is ever passed — the hint
// can throw `E_COLLECTOR_KIND_PINNED` against a pinned row, and a caller may
// not restate provenance the mapping table already owns.
//
// No metric is special-cased. (Whether a platform's "views" is a proxy rather
// than an exact count is a real question and a DEFERRED one; answering it here
// by hand would put a second, unruled quality table in this file.)
//
// ---------------------------------------------------------------------------
// WHY `source_row_ref` NAMES A UTC DAY
// ---------------------------------------------------------------------------
// Same reason as Phase 1: `source_row_ref` is a member of the write model's
// REPLAY_TUPLE (electron/v2/write-models/observations.js), so it must be a pure
// function of the same evidence cell the `dedup_key` names or a replay is
// missed (a redundant row AND a redundant outbox op). It is composed as
// `post_metric_points:<accountId>:<platform>:<externalPostId>:utcday:<periodBucket>`
// from the SAME `periodBucket` string that goes into `deriveDedupKey` — no
// local date function is involved, so it is byte-stable in every host timezone.
//
// ---------------------------------------------------------------------------
// THE CAP IS A BUDGET, NOT A FILTER
// ---------------------------------------------------------------------------
// Phase 1 offers at most four metrics for one subject, so its cap can never be
// reached. Phase 2's row count is `posts in this capture × 5`, which a bulk
// scrape CAN push into the hundreds — so `MINT_CAP_PER_RUN` here is a real
// per-run budget on accept attempts, deliberately kept as its OWN constant
// rather than shared with Phase 1's. Reaching it is not a filter and not a
// silent truncation: the metrics beyond it are counted in `capped`, warned
// about once, and simply not projected on this run. There is no backfill.
//
// The cap must sit ABOVE the runner's own clamp ceiling, not inside normal
// volume: `scraper-runner.js`'s `_clampMaxPosts` admits up to 200 posts per
// capture, and 200 posts × 5 metrics = 1000 accept attempts is the largest
// row count one legitimate run can ever produce. `MINT_CAP_PER_RUN` is set to
// 1000 so ordinary captures NEVER touch the cap — it exists purely as a
// defensive bound against a runaway or malformed capture, not as a lever that
// trims real volume.
// ---------------------------------------------------------------------------
//
// ---------------------------------------------------------------------------
// A KNOWN COVERAGE BOUNDARY: SINGLE-POST REFRESHES DO NOT REACH THIS LANE
// ---------------------------------------------------------------------------
// Metric points written via `mirrorPostUpdate` (`ingest/posts-mirror.js:78`,
// whose `captured_at` is the write's `lastRefreshed`, not a capture's shared
// `scraped_at`) never match `METRIC_ROWS_SQL`'s `captured_at = ?` filter,
// which is pinned to `persistedEntry.scraped_at` (the capture isolator, see
// above). A single-post refresh therefore contributes NO observations to this
// projection. This is a known coverage boundary of the lane, not a bug: only
// full-capture rows (whose `captured_at` equals the snapshot's `scraped_at`)
// are ever visible here.
// ---------------------------------------------------------------------------

const log = require('electron-log');

const { getDbSafe } = require('../db/helpers/db-safe');
const { acceptObservation } = require('../write-models/observations');
const { resolveDeviceRole, ROLE_ADMIN_WRITER } = require('../sync/outbox-preflight');
const { resolveSyncWiring } = require('../sync/sync-identity');
const { deriveDedupKey, derivePeriodBucket } = require('../../../src/shared/dedup-key');
const { deriveIdentity } = require('../../../src/shared/identity-census');
const { mapLegacySource } = require('../../../src/shared/observation-quality');

// The stable collector identity for every row this path mints. It is part of
// the dedup key, so it must never vary per platform, per run or per device — a
// varying value would put each re-scrape in a DIFFERENT cell and defeat the
// duplicate branch entirely. It is the SAME `scrape` identity Phase 1 uses:
// both lanes are the same collector, and the metric key already separates them.
const COLLECTOR_ID = 'scrape';

// Upper bound on accept attempts in a single projection call — see "THE CAP IS
// A BUDGET" above. Its own constant, NOT Phase 1's: the two lanes have
// different row shapes and tuning one must never move the other.
const MINT_CAP_PER_RUN = 1000;

// Rider 2's spelling split: the dedup-key COMPONENT is `subject_kind`, the
// draft/column is `subject_type`. Both carry the same value.
const SUBJECT_KIND = 'platform_account';
const PERIOD_KIND = 'day';
const VALUE_KIND = 'count';

// The five per-post counters `post_metric_points` stores as INTEGER columns.
// `engagement_rate` is deliberately absent: it is a REAL, it is derived rather
// than collected, and `observations.value` is an INTEGER column.
const POST_METRICS = Object.freeze(['likes', 'comments', 'views', 'shares', 'saves']);

// The rows this run actually wrote. The join filters on the POSTS side because
// `post_metric_points.account_id` is nullable for rows predating migration 036
// (its backfill deliberately left orphans NULL as the honest unknown), so a
// predicate on that column would silently drop them.
//
// ORDER BY published_at DESC, external_post_id: if MINT_CAP_PER_RUN is ever
// actually reached, the survivors of the cut must be the MOST RECENT posts,
// and the cut itself must be deterministic — the same capture replayed twice
// (e.g. after a crash) must select the exact same surviving row set, or a
// retry would mint a DIFFERENT partial projection than the first attempt and
// look like data corruption rather than a replay. `published_at DESC` picks
// the survivors; the `external_post_id` tie-break is what keeps the ordering
// (and therefore the survivor set) byte-stable when posts share a timestamp,
// which is what makes replays duplicate-only instead of divergent.
const METRIC_ROWS_SQL = `
  SELECT p.id AS post_id,
         p.external_post_id,
         p.canonical_key,
         m.likes, m.comments, m.views, m.shares, m.saves
    FROM post_metric_points m
    JOIN posts p ON p.id = m.post_id
   WHERE m.captured_at = ?
     AND p.account_id = ?
     AND p.platform_key = ?
   ORDER BY p.published_at DESC, p.external_post_id
`;

// The refusal is logged ONCE PER PROCESS. A pull-only device scrapes all day;
// repeating the same refusal on every run would bury the log without adding a
// single fact.
let _refusalLogged = false;

function _counters(extra) {
  return Object.assign(
    { minted: 0, duplicate: 0, skippedSubjects: 0, skippedPosts: 0, capped: 0, failed: 0 },
    extra,
  );
}

function _skip(reason) {
  return _counters({ ok: true, skipped: true, reason });
}

function _nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Gather the sync wiring the way ipc-handlers.js#_resolveSyncIdentity does —
 * replicated here rather than imported because requiring `electron/ipc-handlers`
 * from this module would close a require cycle through `./scraper-runner`.
 *
 * The DERIVATION is not replicated: the three gathered values go straight into
 * the one `resolveSyncWiring`. Each read is individually caught and a failed
 * read hands `null` down rather than throwing — an unreadable store must
 * produce a refusal, not a crashed scrape.
 *
 * @returns {object|null} the wiring, or null when it cannot be derived at all
 */
function _defaultResolveWiring() {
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
    return resolveSyncWiring({ settings, session, identity });
  } catch (_) {
    return null;
  }
}

/**
 * The writer gate. Only the org's designated evidence writer mints evidence —
 * every other device stays read-only for this lane, exactly as the scheduled
 * capture gate and the Phase 1 projection do. Fail-closed: an underivable
 * wiring, an empty org, or an unresolved role all refuse.
 *
 * The comparison itself is NEVER restated here; `resolveDeviceRole` owns it.
 */
function _resolveGate(resolveWiring) {
  let wiring = null;
  try { wiring = resolveWiring(); } catch (_) { wiring = null; }
  if (!wiring || typeof wiring !== 'object') {
    return { allow: false, reason: 'the sync identity could not be derived', roleReason: null, orgId: null };
  }

  const orgId = _nonEmpty(wiring.orgId) ? wiring.orgId.trim() : '';
  if (!orgId) {
    return { allow: false, reason: 'this device is not enrolled in an organization', roleReason: null, orgId: null };
  }

  let role;
  try {
    role = resolveDeviceRole({ deviceId: wiring.deviceId, adminWriterDeviceId: wiring.adminWriterDeviceId });
  } catch (_) {
    return { allow: false, reason: 'the device role could not be resolved', roleReason: null, orgId };
  }
  if (!role || role.role !== ROLE_ADMIN_WRITER) {
    return {
      allow: false,
      reason: 'this device is not the organization\'s designated evidence writer',
      roleReason: (role && role.reason) || null,
      orgId,
    };
  }
  return { allow: true, reason: role.reason, roleReason: role.reason, orgId };
}

function _logRefusalOnce(gate) {
  if (_refusalLogged) return;
  _refusalLogged = true;
  const detail = gate.roleReason ? ` (${gate.roleReason})` : '';
  log.info(
    `[post-metric-observations] E_PROJ_NOT_WRITER: ${gate.reason}${detail}; ` +
    'no post-metric observations are minted on this Mac. Collection itself is unaffected.',
  );
}

/**
 * Project this scrape's persisted post metrics into `observations`.
 *
 * NEVER THROWS. Every failure is reported in the envelope.
 *
 * @param {object} input
 * @param {string} input.accountId      owning account UUID
 * @param {string} input.platform       the SLOT key (e.g. `instagram_2`)
 * @param {string} [input.basePlatform] the base platform (informational)
 * @param {object} input.account        the account as stored RIGHT NOW (re-read
 *                                      by the caller after the identity write-back)
 * @param {object} input.persistedEntry the snapshot `saveAnalyticsData` actually
 *                                      persisted; its `scraped_at` is the SAME
 *                                      instant `posts-mirror.js` threaded into
 *                                      every `post_metric_points.captured_at`
 *                                      row of this capture (`contextScrapedAt`),
 *                                      which is what makes the equality below a
 *                                      scrape isolator rather than a guess.
 * @param {string} [input.runId]        the scrape run id (informational)
 * @param {object} [opts]
 * @param {object}   [opts.db]                 injected SQLite handle
 * @param {Function} [opts._resolveWiring]     injected wiring gatherer
 * @param {Function} [opts._acceptObservation] injected write-model entry point
 * @param {Function} [opts._now]               injected receiver clock
 * @param {number}   [opts._cap]               TEST-ONLY cap override; production
 *                                             always uses MINT_CAP_PER_RUN
 *
 * `skippedPosts` counts posts whose `external_post_id` is unusable as a metric
 * key component; `failed` counts metrics whose `acceptObservation` (or dedup-key
 * derivation) threw — the envelope's honesty about work that was attempted and
 * did not land, which `minted`/`duplicate`/`capped` alone cannot express.
 *
 * @returns {{ok: boolean, skipped?: boolean, reason?: string, minted: number,
 *            duplicate: number, skippedSubjects: number, skippedPosts: number,
 *            capped: number, failed: number}}
 */
function projectPostMetricObservations(input, opts = {}) {
  try {
    return _project(input || {}, opts || {});
  } catch (err) {
    log.warn(`[post-metric-observations] projection failed (ignored): ${err && err.message}`);
    return _counters({ ok: false, reason: 'E_PROJ_FAILED' });
  }
}

function _project(input, opts) {
  const accountId = input.accountId;
  const platform = input.platform;
  const account = input.account;
  const persistedEntry = input.persistedEntry;

  if (!_nonEmpty(accountId) || !_nonEmpty(platform)) return _skip('no_subject');
  // The store returns `null` for a tombstoned account, and ~15 test doubles stub
  // `saveAnalyticsData: async () => {}`. Both hand us nothing to project.
  if (!persistedEntry || typeof persistedEntry !== 'object') return _skip('no_persisted_entry');

  const capturedAt = persistedEntry.scraped_at;
  if (!_nonEmpty(capturedAt)) return _skip('no_captured_at');

  // ── The writer gate ────────────────────────────────────────────────────────
  const resolveWiring = typeof opts._resolveWiring === 'function' ? opts._resolveWiring : _defaultResolveWiring;
  const gate = _resolveGate(resolveWiring);
  if (!gate.allow) {
    _logRefusalOnce(gate);
    return _skip('E_PROJ_NOT_WRITER');
  }

  const db = opts.db || getDbSafe();
  if (!db) return _skip('db_unavailable');

  // ── The subject ────────────────────────────────────────────────────────────
  // The ACCOUNT is the subject; the post is named in `metric_key`. Same
  // derivation, same single authority, same tombstone join key as Phase 1.
  const platformConfig = (account && account.platforms && account.platforms[platform]) || null;
  let identity = null;
  try {
    identity = deriveIdentity(accountId, (account && account.name) || null, platform, platformConfig);
  } catch (_) {
    identity = null;
  }
  if (!identity || identity.resolved !== true || identity.sync_eligibility !== 'eligible'
    || !_nonEmpty(identity.subject_ref)) {
    // ONE structured warn per call. There is no retry and no backfill: an
    // unresolved subject's post metrics for this capture day are never minted.
    log.warn('[post-metric-observations] unresolved subject — no observations minted', {
      accountId,
      platformKey: platform,
      unresolved_reason: (identity && identity.unresolved_reason) || 'identity_underivable',
      candidate_fields: (identity && identity.candidate_fields) || [],
    });
    return _counters({ ok: true, skippedSubjects: 1 });
  }
  const subjectRef = identity.subject_ref;

  // ── The capture-day bucket ─────────────────────────────────────────────────
  // `period_bucket` is the UTC calendar day of `captured_at` (dedup-key Rider 4).
  let periodBucket;
  try {
    periodBucket = derivePeriodBucket(capturedAt);
  } catch (err) {
    log.warn(`[post-metric-observations] captured_at is not a usable instant (${capturedAt}): ${err && err.message}`);
    return _skip('captured_at_invalid');
  }

  // ── THIS scrape's metric rows, and no other ────────────────────────────────
  // `post_metric_points.captured_at` for this capture IS `persistedEntry.scraped_at`:
  // the mirror threads the snapshot's `scraped_at` in as `contextScrapedAt` and
  // writes it verbatim (ingest/posts-mirror.js). The equality is therefore an
  // exact scrape isolator — an earlier capture's rows for the same posts are
  // NOT re-projected, so a re-run never re-mints history it did not collect.
  let rows;
  try {
    rows = db.prepare(METRIC_ROWS_SQL).all(capturedAt, accountId, platform) || [];
  } catch (err) {
    log.warn(`[post-metric-observations] metric rows unreadable for ${platform} on ${accountId}: ${err && err.message}`);
    return _skip('metric_rows_unreadable');
  }
  if (rows.length === 0) return _skip('no_post_metrics');

  const accept = typeof opts._acceptObservation === 'function' ? opts._acceptObservation : acceptObservation;
  const now = typeof opts._now === 'function' ? opts._now : () => new Date().toISOString();
  const cap = Number.isInteger(opts._cap) && opts._cap >= 0 ? opts._cap : MINT_CAP_PER_RUN;

  // Uniform for every metric of every post on this path: no post metric carries
  // a legacy provenance label, so all of them take the sanctioned legacy
  // fallback. Computed ONCE — it depends on nothing per-row. No hint is passed.
  const quality = mapLegacySource(null);
  const collectorKind = quality.collector_kind || 'dom_scrape';

  let minted = 0;
  let duplicate = 0;
  let capped = 0;
  let attempted = 0;
  let skippedPosts = 0;
  let unusableValues = 0;
  let failed = 0;

  for (const row of rows) {
    const externalPostId = row && row.external_post_id;
    // The post component of `metric_key` must be a usable string. A blank or
    // non-string id would produce a metric key that names no post — and, via
    // the dedup key, would collapse every such post into ONE cell.
    if (!_nonEmpty(externalPostId)) {
      skippedPosts += 1;
      continue;
    }
    const sourceRowRef =
      `post_metric_points:${accountId}:${platform}:${externalPostId}:utcday:${periodBucket}`;

    for (const metric of POST_METRICS) {
      const value = row[metric];
      // ZERO IS EVIDENCE; NULL IS NOT (see the header). `Number.isInteger`
      // rejects null, undefined and floats in one predicate, and admits 0.
      if (!Number.isInteger(value)) {
        unusableValues += 1;
        continue;
      }
      if (attempted >= cap) {
        capped += 1;
        continue;
      }
      attempted += 1;

      const metricKey = `post:${externalPostId}:${metric}`;

      let dedupKey;
      try {
        dedupKey = deriveDedupKey({
          subject_kind: SUBJECT_KIND,
          subject_ref: subjectRef,
          metric: metricKey,
          period_kind: PERIOD_KIND,
          period_bucket: periodBucket,
          collector_id: COLLECTOR_ID,
        });
      } catch (err) {
        failed += 1;
        log.warn(`[post-metric-observations] dedup_key underivable for ${metricKey} on ${platform}: ${err && err.message}`);
        continue;
      }

      const draft = {
        dedup_key: dedupKey,
        subject_type: SUBJECT_KIND,
        subject_id: accountId,
        subject_ref: subjectRef,
        platform_key: platform,
        metric_key: metricKey,
        org_id: gate.orgId,
        period_kind: PERIOD_KIND,
        period_bucket: periodBucket,
        value,
        value_kind: VALUE_KIND,
        captured_at: capturedAt,
        collector_kind: collectorKind,
        collector_id: COLLECTOR_ID,
        quality_kind: quality.quality_kind,
        source_row_ref: sourceRowRef,
        sync_eligibility: identity.sync_eligibility,
      };

      try {
        // `receivedAt` is the RECEIVER clock (D4) and is required. It is
        // deliberately NOT `captured_at`: the payload's own clock never sets it.
        const res = accept(draft, { db, receivedAt: now() });
        if (!res) continue;                       // SQLite unavailable — nothing written
        if (res.disposition === 'duplicate') duplicate += 1;
        else if (res.ok) minted += 1;
      } catch (err) {
        failed += 1;
        log.warn(`[post-metric-observations] ${metricKey} refused for ${platform} on ${accountId}: ${err && err.message}`);
      }
    }
  }

  if (unusableValues > 0) {
    log.debug(`[post-metric-observations] ${unusableValues} metric(s) skipped for ${platform} on ${accountId} (null or not an integer)`);
  }
  if (skippedPosts > 0) {
    log.warn(`[post-metric-observations] ${skippedPosts} post(s) skipped for ${platform} on ${accountId} (unusable external_post_id)`);
  }
  if (capped > 0) {
    log.warn(`[post-metric-observations] mint cap reached (${cap}) for ${platform} on ${accountId}; ${capped} metric(s) not projected`);
  }

  if (failed > 0) {
    return {
      ok: false, reason: 'E_PROJ_ACCEPT_FAILED', minted, duplicate, skippedSubjects: 0, skippedPosts, capped, failed,
    };
  }
  return { ok: true, minted, duplicate, skippedSubjects: 0, skippedPosts, capped, failed: 0 };
}

module.exports = { projectPostMetricObservations, MINT_CAP_PER_RUN, COLLECTOR_ID };
