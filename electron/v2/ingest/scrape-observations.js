'use strict';

// ---------------------------------------------------------------------------
// scrape → observations projection (P1a). THE FIRST PRODUCTION PRODUCER of
// rows in migration 042's `observations` table.
//
// Called from scraper-runner.js immediately AFTER the identity write-back block
// has closed, inside a try/catch, so a projection failure can never fail a run
// whose snapshot has already persisted. Same shape as the other post-save
// hooks in this directory (instagram-demographics.js, youtubemusic-discography.js):
//   - never throws to the caller;
//   - idempotent — an identical re-scrape takes the write model's duplicate
//     branch, which writes NOTHING and enqueues NOTHING;
//   - every external call is individually guarded.
//
// WHY THE HOOK SITS AFTER THE IDENTITY WRITE-BACK, NOT AFTER saveAnalyticsData
// ---------------------------------------------------------------------------
// A first-ever scrape only gains `username` / `externalId` on the slot in the
// write-back block (scraper-runner.js). `deriveIdentity` reads exactly those
// fields, so projecting before the write-back would derive `local:<accountId>`
// and `sync_eligibility: 'local_only'` — and under the no-backfill ruling that
// row would be dropped forever. The runner therefore re-reads accounts before
// calling in, so the config this module sees is the one just written.
//
// WHAT THIS MODULE DELIBERATELY DOES NOT DO
//   * It does not derive `dedup_key`, `period_bucket` or `subject_ref` itself.
//     All three come from the single shared derivations
//     (src/shared/dedup-key.js, src/shared/identity-census.js). A second
//     implementation here is exactly the drift those modules exist to prevent.
//   * It does not rank quality. `mapLegacySource` (the §2.7 kernel) owns the
//     legacy `followers_source` → (collector_kind, quality_kind) mapping, and
//     it is called WITHOUT a `collectorKind` hint — supplying one can throw
//     E_COLLECTOR_KIND_PINNED, and a caller may not restate provenance the
//     mapping table already owns.
//   * It does not enqueue anything on the outbox. The enqueue is automatic and
//     in-transaction inside `acceptObservation`.
//   * It does not mint zeros, non-integers, or `absent_reason` rows. Phase 1
//     mints strictly-positive integers only; an absent metric is simply not
//     projected (a "0 followers" row is a claim this path cannot support).
//   * It does not project post metrics or comments (Phases 2/3), and it never
//     mints `listeners` — the scrape path never emits it.
//
// WHY `source_row_ref` NAMES A UTC DAY AND NOT A `snapshot_date`
// ---------------------------------------------------------------------------
// `source_row_ref` is a member of the write model's REPLAY_TUPLE
// (electron/v2/write-models/observations.js) — the tuple whose byte-equality
// decides whether a re-projection takes the duplicate branch. It must therefore
// be a pure function of the same evidence cell the `dedup_key` names, or two
// identical captures land in one cell with different provenance and the
// duplicate branch is missed (a redundant row AND a redundant outbox op).
//
// It is composed as `daily_snapshots:<accountId>:<platform>:utcday:<periodBucket>`
// from the SAME `periodBucket` string that goes into `deriveDedupKey`: the
// source table, the subject, and the UTC evidence day. It is DELIBERATELY NOT a
// `snapshot_date` — the underlying `daily_snapshots` rows are keyed by the
// host's LOCAL date (snapshots-mirror.js), and a local date key would make the
// REPLAY_TUPLE host-timezone-dependent: two captures on the same UTC day that
// straddle local midnight would disagree. The `utcday:` segment is written into
// the ref so the locator is self-describing and can never be mistaken for the
// local `snapshot_date` it is not.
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
// the dedup key, so it must never vary per platform, per run or per device —
// a varying value would put each re-scrape in a DIFFERENT cell and defeat the
// duplicate branch entirely.
const COLLECTOR_ID = 'scrape';

// Upper bound on accept attempts in a single projection call. Phase 1 offers
// four metrics for one subject, so this is a fence against a future caller
// widening the input, not a limit the current shape can reach.
const MINT_CAP_PER_RUN = 200;

// Rider 2's spelling split: the dedup-key COMPONENT is `subject_kind`, the
// draft/column is `subject_type`. Both carry the same value.
const SUBJECT_KIND = 'platform_account';
const PERIOD_KIND = 'day';
const VALUE_KIND = 'count';

// The profile-count metrics the scrape path actually persists on a snapshot.
// `listeners` is deliberately absent — no scraper emits it.
const PROFILE_METRICS = Object.freeze([
  'followers',
  'following',
  'total_posts',
  'monthly_listeners',
]);

// The refusal is logged ONCE PER PROCESS. A pull-only device scrapes all day;
// repeating the same refusal on every run would bury the log without adding a
// single fact.
let _refusalLogged = false;

function _counters(extra) {
  return Object.assign({ minted: 0, duplicate: 0, skippedSubjects: 0, capped: 0, failed: 0 }, extra);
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
 * capture gate does. Fail-closed: an underivable wiring, an empty org, or an
 * unresolved role all refuse.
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
    `[scrape-observations] E_PROJ_NOT_WRITER: ${gate.reason}${detail}; ` +
    'no observations are minted on this Mac. Collection itself is unaffected.',
  );
}

/**
 * Project one persisted snapshot's profile counts into `observations`.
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
 *                                      persisted (may be the pre-existing entry)
 * @param {string} [input.runId]        the scrape run id (informational)
 * @param {object} [opts]
 * @param {object}   [opts.db]                 injected SQLite handle
 * @param {Function} [opts._resolveWiring]     injected wiring gatherer
 * @param {Function} [opts._acceptObservation] injected write-model entry point
 * @param {Function} [opts._now]               injected receiver clock
 * @param {number}   [opts._cap]               TEST-ONLY cap override; production
 *                                             always uses MINT_CAP_PER_RUN
 * `failed` is the number of metrics whose `acceptObservation` (or dedup-key
 * derivation) threw — the envelope's honesty about work that was attempted and
 * did not land, which `minted`/`duplicate`/`capped` alone cannot express.
 *
 * @returns {{ok: boolean, skipped?: boolean, reason?: string, minted: number,
 *            duplicate: number, skippedSubjects: number, capped: number,
 *            failed: number}}
 */
function projectScrapeObservations(input, opts = {}) {
  try {
    return _project(input || {}, opts || {});
  } catch (err) {
    log.warn(`[scrape-observations] projection failed (ignored): ${err && err.message}`);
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
    // unresolved subject's counts for this capture day are simply never minted.
    log.warn('[scrape-observations] unresolved subject — no observations minted', {
      accountId,
      platformKey: platform,
      unresolved_reason: (identity && identity.unresolved_reason) || 'identity_underivable',
      candidate_fields: (identity && identity.candidate_fields) || [],
    });
    return _counters({ ok: true, skippedSubjects: 1 });
  }
  const subjectRef = identity.subject_ref;

  // ── The capture-day bucket and the row locator ─────────────────────────────
  // `period_bucket` is the UTC calendar day of `captured_at` (dedup-key Rider 4).
  let periodBucket;
  try {
    periodBucket = derivePeriodBucket(capturedAt);
  } catch (err) {
    log.warn(`[scrape-observations] captured_at is not a usable instant (${capturedAt}): ${err && err.message}`);
    return _skip('captured_at_invalid');
  }
  // The locator names the SOURCE TABLE, the SUBJECT, and the UTC EVIDENCE DAY —
  // derived from the very `periodBucket` string that is hashed into the
  // dedup_key. It is a REPLAY_TUPLE member, so it must be byte-stable per dedup
  // cell in EVERY host timezone; a LOCAL date key (which is what `daily_snapshots`
  // rows are actually stored under) would break exactly that, so this is
  // deliberately NOT a `snapshot_date` and says so in the `utcday:` segment.
  const sourceRowRef = `daily_snapshots:${accountId}:${platform}:utcday:${periodBucket}`;

  const accept = typeof opts._acceptObservation === 'function' ? opts._acceptObservation : acceptObservation;
  const now = typeof opts._now === 'function' ? opts._now : () => new Date().toISOString();
  const cap = Number.isInteger(opts._cap) && opts._cap >= 0 ? opts._cap : MINT_CAP_PER_RUN;

  let minted = 0;
  let duplicate = 0;
  let capped = 0;
  let attempted = 0;
  let nonPositive = 0;
  let failed = 0;

  for (const metric of PROFILE_METRICS) {
    const value = persistedEntry[metric];
    // Phase 1 mints strictly-positive integers ONLY. A zero, a null, a missing
    // key or a float is not evidence this path can honestly assert.
    if (!Number.isInteger(value) || value <= 0) {
      nonPositive += 1;
      continue;
    }
    if (attempted >= cap) {
      capped += 1;
      continue;
    }
    attempted += 1;

    // `followers` is the ONE metric with a legacy provenance label. Every other
    // profile count is an unlabeled DOM reading, so it takes the sanctioned
    // legacy fallback — mapLegacySource(null) ⇒ quality 'rounded' with the
    // collector kind left open, which we close to 'dom_scrape' because that is
    // what this path is. No `collectorKind` hint is ever passed (the hint can
    // throw E_COLLECTOR_KIND_PINNED against a pinned row).
    const legacySource = metric === 'followers' ? persistedEntry.followers_source : null;
    let quality;
    try {
      quality = mapLegacySource(legacySource);
    } catch (_) {
      quality = mapLegacySource(null);
    }

    let dedupKey;
    try {
      dedupKey = deriveDedupKey({
        subject_kind: SUBJECT_KIND,
        subject_ref: subjectRef,
        metric,
        period_kind: PERIOD_KIND,
        period_bucket: periodBucket,
        collector_id: COLLECTOR_ID,
      });
    } catch (err) {
      failed += 1;
      log.warn(`[scrape-observations] dedup_key underivable for ${metric} on ${platform}: ${err && err.message}`);
      continue;
    }

    const draft = {
      dedup_key: dedupKey,
      subject_type: SUBJECT_KIND,
      subject_id: accountId,
      subject_ref: subjectRef,
      platform_key: platform,
      metric_key: metric,
      org_id: gate.orgId,
      period_kind: PERIOD_KIND,
      period_bucket: periodBucket,
      value,
      value_kind: VALUE_KIND,
      captured_at: capturedAt,
      collector_kind: quality.collector_kind || 'dom_scrape',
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
      log.warn(`[scrape-observations] ${metric} refused for ${platform} on ${accountId}: ${err && err.message}`);
    }
  }

  if (nonPositive > 0) {
    log.debug(`[scrape-observations] ${nonPositive} metric(s) skipped for ${platform} on ${accountId} (not a positive integer)`);
  }
  if (capped > 0) {
    log.warn(`[scrape-observations] mint cap reached (${cap}) for ${platform} on ${accountId}; ${capped} metric(s) not projected`);
  }

  if (failed > 0) {
    return { ok: false, reason: 'E_PROJ_ACCEPT_FAILED', minted, duplicate, skippedSubjects: 0, capped, failed };
  }
  return { ok: true, minted, duplicate, skippedSubjects: 0, capped, failed: 0 };
}

module.exports = { projectScrapeObservations, MINT_CAP_PER_RUN, COLLECTOR_ID };
