'use strict';

// ---------------------------------------------------------------------------
// PHASE 3 — comments → observations projection.
//
// The third production producer of rows in migration 042's `observations`
// table, and the exact sibling of the Phase 1 profile-count projection
// (electron/v2/ingest/scrape-observations.js) and the Phase 2 post-metric
// projection (electron/v2/ingest/post-metric-observations.js). Everything
// structural is those modules' shape, deliberately: the writer gate, the
// once-per-process refusal, the never-throws envelope, the injected
// wiring/clock/write-model seams, and the per-run cap. What differs is the
// EVIDENCE it reads (this comment capture's `comments` rows), the VALUE it
// mints (a presence marker, not a counter) and the PAYLOAD it carries.
//
// Called from scraper-runner.js immediately AFTER the comments-chase block's
// own try/catch has closed and BEFORE `mirrorFinishRun`, inside a try/catch, so
// a projection failure can never fail a run whose snapshot has already
// persisted and can never change `meta.commentsFailed`.
//
// ---------------------------------------------------------------------------
// WHAT A ROW ASSERTS: PRESENCE, NOT A COUNT
// ---------------------------------------------------------------------------
// One observation per comment. `value` is 1 and `value_kind` is `presence` — a
// NEW vocabulary term for this lane, ratified for it. The row asserts "this
// comment existed on this post on this capture day", nothing more. It is
// deliberately NOT a per-comment like/reply counter: the OWNER RULING pins the
// payload to exactly four fields plus its kind tag, and likes/replies are not
// among them. Both columns exist on `comments` (migration 038) and are
// deliberately left unread here.
//
// The subject is the ACCOUNT's `acct:` ref from the single shared
// `deriveIdentity` (src/shared/identity-census.js) — the same subject Phases 1
// and 2 mint against, and the same one `subject_tombstones` is keyed on, so an
// account deletion suppresses this lane exactly as it suppresses those. Comment
// identity is carried in `metric_key` as
// `comment:<external_post_id>:<external_comment_id>` and NEVER by a second
// subject vocabulary.
//
// ---------------------------------------------------------------------------
// (1) WHY `syn:`-PREFIXED COMMENT IDS ARE REFUSED
// ---------------------------------------------------------------------------
// `electron/v2/db/helpers/synthesize-comment-id.js` mints
// `syn:<postId>:<index>:<capturedAt>` for every comment whose scraper gave it no
// id of its own. That id CONTAINS THE CAPTURE CLOCK. A dedup key built from it
// is therefore different on every single capture of the same comment, so:
//   * the write model's duplicate branch can never fire for it,
//   * every re-capture mints a NEW row AND a NEW outbox operation,
//   * and the egress is unbounded in the number of captures, not in the number
//     of comments.
// That is volume without evidence — the same comment asserted N times under N
// identities. This lane refuses them outright and counts them in
// `skippedUnstableIds`. There is no backfill and no synthesized substitute: an
// id we cannot dedup on is an id this lane cannot honestly publish.
//
// ---------------------------------------------------------------------------
// (1b) THE POST REFERENCE IS THE PLATFORM'S POST ID, RESOLVED THROUGH `posts`
// ---------------------------------------------------------------------------
// `comments.external_post_id` is NOT read for identity here, and must not be:
// `write-models/comments.js` binds that column to the DEDUP reference —
// `String(resolved posts.id rowid)` when the post resolved, else the scraper's
// wrapper id, else `''`. A rowid is DEVICE-LOCAL: two Macs that indexed the
// same post in a different order hold different rowids for it, so publishing
// one into a synced identity would make the same comment arrive under two
// different `metric_key`s and be uninterpretable on the receiving device.
//
// The post reference therefore comes from a JOIN to `posts` on
// `comments.post_id`, and is `posts.external_post_id` — the PLATFORM's own id,
// stable across re-scrapes and shared between devices. That one resolved value
// is used in ALL THREE places: the payload's `p`, the `metric_key`, and the
// `source_row_ref` post component. They can never disagree.
//
// When the join cannot produce one — `comments.post_id` is NULL (the mirror's
// resolver found no post row), or the joined `external_post_id` is blank — the
// comment is SKIPPED and counted in `skippedUnresolvedPosts`. This is the same
// doctrine as the `syn:` refusal above: an observation whose post the receiving
// device can never interpret is not evidence, and with no backfill in this lane
// we prefer skipping to minting garbage that would have to be lived with.
//
// ---------------------------------------------------------------------------
// (2) FACEBOOK POSITIONAL IDS: ACCEPTED, KNOWN BOUNDED CHURN
// ---------------------------------------------------------------------------
// Facebook's comment ids as captured are positional rather than globally
// stable: the same comment can be re-observed under a different id when the
// surrounding thread reorders. Unlike the `syn:` case above, the churn is
// BOUNDED by the number of comments on the post — it does not grow with the
// number of captures — so the worst case is a bounded set of near-duplicate
// presence rows for one post, not an unbounded egress. These ids are therefore
// ACCEPTED, with the churn recorded here as a known property of the lane rather
// than hidden behind a silent filter.
//
// ---------------------------------------------------------------------------
// (3) THE CAP IS A BUDGET, NOT A SIZE RESCUE
// ---------------------------------------------------------------------------
// `comments-runner` chases up to 20 posts per run and Instagram/TikTok posts
// can carry ~200 comments each, so one legitimate run can offer ~4000 rows.
// `MINT_CAP_PER_RUN` is 300: an ordinary capture stays well under it, and a
// bulk one is trimmed to a per-run budget with a loud warn and a `capped`
// count. It is NOT a size rescue — the sync envelope's `MAX_PAYLOAD_BYTES`
// (262144) is a PER-OPERATION limit and a single row carrying at most 500
// characters of comment text is orders of magnitude under it. The cap exists to
// bound how much this lane can push into the outbox in one run, nothing else.
//
// The cut is deterministic: `COMMENT_ROWS_SQL` orders by
// `external_post_id, external_comment_id`, so the same capture replayed (after
// a crash, say) selects the exact same surviving row set instead of minting a
// different partial projection that would look like corruption.
//
// ---------------------------------------------------------------------------
// (4) COMMENT TEXT AND THE RECEIVING SIDE
// ---------------------------------------------------------------------------
// NOTE FOR THE READ-MODEL/UI UNIT: comment text is untrusted third-party content — escapeHtml() at render on the receiving side; stored verbatim here because escaping at write would corrupt the REPLAY_TUPLE and double-escape on re-render.
//
// ---------------------------------------------------------------------------
// WHY THE PAYLOAD LIVES IN `quality_detail`, AND WHY ITS BYTES MUST BE STABLE
// ---------------------------------------------------------------------------
// There is NO migration for this lane. `quality_detail` is an existing TEXT
// column and an existing member of the write model's REPLAY_TUPLE
// (electron/v2/write-models/observations.js), and it round-trips push → cloud →
// pull verbatim, so it carries the ruled payload as-is.
//
// Being a REPLAY_TUPLE member is exactly why the serialization must be
// byte-deterministic: the tuple's equality is what decides whether a
// re-projection takes the duplicate branch. The payload is therefore built from
// a SINGLE OBJECT LITERAL with a fixed key order (never key-by-key assembly,
// never a sort over dynamic keys), and the truncation is a pure function of the
// text, so the same comment always serializes to the same bytes.
//
// The ruled shape is exactly:
//   {"k":"comment","a":<author|null>,"t":<text|null>,"p":<externalPostId>,"ts":<postedAt|null>}
// with `"tr":true` appended LAST, and only when the text was actually cut.
// No likes. No replies. No further identity of any kind.
//
// ---------------------------------------------------------------------------
// WHY `source_row_ref` NAMES A UTC DAY
// ---------------------------------------------------------------------------
// Same reason as Phases 1 and 2: `source_row_ref` is a REPLAY_TUPLE member, so
// it must be a pure function of the same evidence cell the `dedup_key` names or
// a replay is missed (a redundant row AND a redundant outbox op). It is
// composed as
// `comments:<accountId>:<platform>:<externalPostId>:<externalCommentId>:utcday:<periodBucket>`
// from the SAME `periodBucket` string that goes into `deriveDedupKey` — no
// local date function is involved, so it is byte-stable in every host timezone.
//
// ---------------------------------------------------------------------------
// TWO TIMESTAMPS PER RUN — DO NOT CONFLATE THEM
// ---------------------------------------------------------------------------
// A post scrape that chases comments produces TWO distinct capture instants:
//   * the snapshot's `scraped_at`, which Phases 1 and 2 use, and
//   * the comment snapshot's `saved_at`, minted inside
//     `electron/store/comments-store.js` and threaded verbatim into every
//     `comments.captured_at` row by `ingest/comments-mirror.js`.
// This lane's `captured_at` is the LATTER, and the row filter below is pinned
// to it. Using `scraped_at` would select zero rows (or, worse, some other
// capture's) — the two clocks are read at different moments and are never
// equal. The `saved_at` receipt is what `saveCommentData` now returns and what
// `comments-runner` hands back to the runner for exactly this purpose.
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
// varying value would put each re-capture in a DIFFERENT cell and defeat the
// duplicate branch entirely. It is the SAME `scrape` identity Phases 1 and 2
// use: all three lanes are the same collector, and the metric key separates them.
const COLLECTOR_ID = 'scrape';

// Upper bound on accept attempts in a single projection call — see "THE CAP IS
// A BUDGET" above. Its own constant, NOT Phase 1's or Phase 2's: the three
// lanes have different row shapes and tuning one must never move another.
const MINT_CAP_PER_RUN = 300;

// The hard ceiling on the `t` field of the payload. 500 characters is the
// scraper-side precedent (src/scrapers' own TikTok comment slice), reused here
// so the stored text can never be LONGER than what collection itself admits.
const MAX_TEXT_CHARS = 500;

// The prefix `synthesizeCommentId` stamps on every id it had to invent. See
// header note (1): the capture clock is inside it, so it can never dedup.
const UNSTABLE_ID_PREFIX = 'syn:';

// Rider 2's spelling split: the dedup-key COMPONENT is `subject_kind`, the
// draft/column is `subject_type`. Both carry the same value.
const SUBJECT_KIND = 'platform_account';
const PERIOD_KIND = 'day';
// NEW vocabulary term, ratified for this lane: the row asserts existence, not a
// magnitude. `value` is always 1.
const VALUE_KIND = 'presence';
const PRESENCE_VALUE = 1;

// This comment capture's rows, and no other. `captured_at = ?` is bound to the
// comment snapshot's `saved_at` (see "TWO TIMESTAMPS PER RUN"), which is what
// `comments-mirror.js:60` wrote into every row of this capture — so the
// equality is an exact capture isolator and an earlier capture's comments are
// never re-projected.
//
// The post reference is `posts.external_post_id`, resolved through the JOIN on
// `comments.post_id` — the PLATFORM's own id. `comments.external_post_id` is
// the write model's DEDUP reference and may carry a device-local rowid, so it
// is deliberately NOT selected here; see header note (1b).
//
// The join is a LEFT JOIN on purpose. An INNER JOIN would make an unresolved
// comment vanish from the result set entirely and the envelope could not
// report it; the LEFT JOIN keeps the row visible so it can be counted in
// `skippedUnresolvedPosts` rather than silently disappearing.
//
// ORDER BY the JOINED post id, then external_comment_id, makes the cap cut
// deterministic; see "THE CAP IS A BUDGET".
const COMMENT_ROWS_SQL = `
  SELECT c.external_comment_id,
         p.external_post_id AS post_external_id,
         c.author_name,
         c.text,
         c.posted_at
    FROM comments c
    LEFT JOIN posts p ON p.id = c.post_id
   WHERE c.account_id = ?
     AND c.platform_key = ?
     AND c.captured_at = ?
   ORDER BY p.external_post_id, c.external_comment_id
`;

// The refusal is logged ONCE PER PROCESS. A pull-only device scrapes all day;
// repeating the same refusal on every run would bury the log without adding a
// single fact.
let _refusalLogged = false;

function _counters(extra) {
  return Object.assign(
    {
      minted: 0,
      duplicate: 0,
      skippedSubjects: 0,
      skippedUnstableIds: 0,
      skippedUnresolvedPosts: 0,
      truncated: 0,
      capped: 0,
      failed: 0,
    },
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
 * capture gate and the Phase 1/2 projections do. Fail-closed: an underivable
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
    `[comment-observations] E_PROJ_NOT_WRITER: ${gate.reason}${detail}; ` +
    'no comment observations are minted on this Mac. Collection itself is unaffected.',
  );
}

/**
 * Serialize the OWNER-RULED comment payload for `quality_detail`.
 *
 * Exactly four fields plus the `k` kind tag, in ONE fixed-order object literal:
 * `k`, `a` (author display name), `t` (text, capped at MAX_TEXT_CHARS), `p`
 * (external post id), `ts` (posted-at, or null). `tr: true` is appended LAST
 * and ONLY when the text was actually cut, so an untruncated payload carries no
 * truncation claim at all.
 *
 * Two literals rather than one mutated object: the key order of each is fixed
 * at authoring time, which is what makes the bytes a pure function of the row.
 * `quality_detail` is a REPLAY_TUPLE member, so those bytes decide whether a
 * re-projection is recognized as a duplicate.
 *
 * NOTE: the cut is a plain `String.prototype.slice` — the same operation the
 * scraper already applies — so it can split a surrogate pair at the boundary.
 * That is harmless here: `JSON.stringify` emits well-formed JSON for a lone
 * surrogate (escaped as `\udXXX`), the result parses back identically, and the
 * cut stays deterministic, which is the property this column requires.
 *
 * @returns {{detail: string, truncated: boolean}}
 */
function _buildQualityDetail(authorName, text, externalPostId, postedAt) {
  const a = _nonEmpty(authorName) ? authorName : null;
  const ts = _nonEmpty(postedAt) ? postedAt : null;
  const full = typeof text === 'string' ? text : null;

  if (full !== null && full.length > MAX_TEXT_CHARS) {
    const t = full.slice(0, MAX_TEXT_CHARS);
    return {
      detail: JSON.stringify({ k: 'comment', a, t, p: externalPostId, ts, tr: true }),
      truncated: true,
    };
  }
  return {
    detail: JSON.stringify({ k: 'comment', a, t: full, p: externalPostId, ts }),
    truncated: false,
  };
}

/**
 * Project this comment capture's `comments` rows into `observations`.
 *
 * NEVER THROWS. Every failure is reported in the envelope.
 *
 * @param {object} input
 * @param {string} input.accountId        owning account UUID
 * @param {string} input.platform         the SLOT key (e.g. `instagram_2`)
 * @param {string} [input.basePlatform]   the base platform (informational)
 * @param {object} input.account          the account as stored RIGHT NOW
 * @param {object} input.commentsSnapshot the comment-capture receipt, whose
 *                                        `saved_at` is the SAME instant
 *                                        `comments-mirror.js` wrote into every
 *                                        `comments.captured_at` row of this
 *                                        capture — the capture isolator, and
 *                                        NOT the post snapshot's `scraped_at`
 * @param {string} [input.runId]          the parent scrape run id (informational)
 * @param {object} [opts]
 * @param {object}   [opts.db]                 injected SQLite handle
 * @param {Function} [opts._resolveWiring]     injected wiring gatherer
 * @param {Function} [opts._acceptObservation] injected write-model entry point
 * @param {Function} [opts._now]               injected receiver clock
 * @param {number}   [opts._cap]               TEST-ONLY cap override; production
 *                                             always uses MINT_CAP_PER_RUN
 *
 * `skippedUnstableIds` counts comments refused for carrying a `syn:` id (header
 * note 1); `skippedUnresolvedPosts` counts comments whose post could not be
 * resolved to a PLATFORM post id through `posts` (header note 1b);
 * `truncated` counts payloads whose text was cut at MAX_TEXT_CHARS; `failed`
 * counts comments whose `acceptObservation` (or dedup-key derivation) threw —
 * the envelope's honesty about work that was attempted and did not land, which
 * `minted`/`duplicate`/`capped` alone cannot express.
 *
 * @returns {{ok: boolean, skipped?: boolean, reason?: string, minted: number,
 *            duplicate: number, skippedSubjects: number,
 *            skippedUnstableIds: number, skippedUnresolvedPosts: number,
 *            truncated: number, capped: number, failed: number}}
 */
function projectCommentObservations(input, opts = {}) {
  try {
    return _project(input || {}, opts || {});
  } catch (err) {
    log.warn(`[comment-observations] projection failed (ignored): ${err && err.message}`);
    return _counters({ ok: false, reason: 'E_PROJ_FAILED' });
  }
}

function _project(input, opts) {
  const accountId = input.accountId;
  const platform = input.platform;
  const account = input.account;
  const commentsSnapshot = input.commentsSnapshot;

  if (!_nonEmpty(accountId) || !_nonEmpty(platform)) return _skip('no_subject');
  // A cancelled chase, a tombstoned account (`saveCommentData` returns null) and
  // the many test doubles that stub the store all hand us nothing to project.
  if (!commentsSnapshot || typeof commentsSnapshot !== 'object') return _skip('no_comments_snapshot');

  // THE COMMENT CAPTURE'S OWN CLOCK — never the post snapshot's `scraped_at`.
  const capturedAt = commentsSnapshot.saved_at;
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
  // The ACCOUNT is the subject; the comment is named in `metric_key`. Same
  // derivation, same single authority, same tombstone join key as Phases 1/2.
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
    // unresolved subject's comments for this capture day are never minted.
    log.warn('[comment-observations] unresolved subject — no observations minted', {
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
    log.warn(`[comment-observations] captured_at is not a usable instant (${capturedAt}): ${err && err.message}`);
    return _skip('captured_at_invalid');
  }

  // ── THIS comment capture's rows, and no other ──────────────────────────────
  let rows;
  try {
    rows = db.prepare(COMMENT_ROWS_SQL).all(accountId, platform, capturedAt) || [];
  } catch (err) {
    log.warn(`[comment-observations] comment rows unreadable for ${platform} on ${accountId}: ${err && err.message}`);
    return _skip('comment_rows_unreadable');
  }
  if (rows.length === 0) return _skip('no_comments');

  const accept = typeof opts._acceptObservation === 'function' ? opts._acceptObservation : acceptObservation;
  const now = typeof opts._now === 'function' ? opts._now : () => new Date().toISOString();
  const cap = Number.isInteger(opts._cap) && opts._cap >= 0 ? opts._cap : MINT_CAP_PER_RUN;

  // Uniform for every comment on this path: a comment carries no legacy
  // provenance label, so it takes the sanctioned legacy fallback. Computed ONCE
  // — it depends on nothing per-row. No `collectorKind` HINT is ever passed;
  // the hint can throw `E_COLLECTOR_KIND_PINNED`, and a caller may not restate
  // provenance the mapping table already owns.
  const quality = mapLegacySource(null);
  const collectorKind = quality.collector_kind || 'dom_scrape';

  let minted = 0;
  let duplicate = 0;
  let capped = 0;
  let attempted = 0;
  let skippedUnstableIds = 0;
  let skippedUnresolvedPosts = 0;
  let skippedComments = 0;
  let truncated = 0;
  let failed = 0;

  for (const row of rows) {
    const externalCommentId = row && row.external_comment_id;
    // The PLATFORM's post id, resolved through the JOIN — never the comments
    // table's own `external_post_id`, which may hold a device-local rowid.
    const externalPostId = row && row.post_external_id;

    // The comment component of `metric_key` must be a usable string. A blank
    // one would produce a key that names no comment — and, via the dedup key,
    // would collapse every such comment into ONE cell.
    if (!_nonEmpty(externalCommentId)) {
      skippedComments += 1;
      continue;
    }
    // Header note (1b): `comments.post_id` was NULL, or the joined post carries
    // no usable platform id. A row whose post the receiving device cannot
    // interpret is not evidence, and there is no backfill — so it is skipped
    // and counted rather than minted under a local or empty post reference.
    if (!_nonEmpty(externalPostId)) {
      skippedUnresolvedPosts += 1;
      continue;
    }
    // Header note (1): an id containing the capture clock cannot dedup, so
    // minting it would be unbounded egress rather than evidence.
    if (externalCommentId.startsWith(UNSTABLE_ID_PREFIX)) {
      skippedUnstableIds += 1;
      continue;
    }
    if (attempted >= cap) {
      capped += 1;
      continue;
    }
    attempted += 1;

    const metricKey = `comment:${externalPostId}:${externalCommentId}`;
    const sourceRowRef =
      `comments:${accountId}:${platform}:${externalPostId}:${externalCommentId}:utcday:${periodBucket}`;

    const payload = _buildQualityDetail(row.author_name, row.text, externalPostId, row.posted_at);
    if (payload.truncated) truncated += 1;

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
      log.warn(`[comment-observations] dedup_key underivable for ${metricKey} on ${platform}: ${err && err.message}`);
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
      value: PRESENCE_VALUE,
      value_kind: VALUE_KIND,
      captured_at: capturedAt,
      collector_kind: collectorKind,
      collector_id: COLLECTOR_ID,
      quality_kind: quality.quality_kind,
      quality_detail: payload.detail,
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
      log.warn(`[comment-observations] ${metricKey} refused for ${platform} on ${accountId}: ${err && err.message}`);
    }
  }

  if (skippedUnstableIds > 0) {
    log.debug(
      `[comment-observations] ${skippedUnstableIds} comment(s) skipped for ${platform} on ${accountId} ` +
      '(synthesized id contains the capture clock and cannot dedup)',
    );
  }
  if (skippedUnresolvedPosts > 0) {
    log.warn(
      `[comment-observations] ${skippedUnresolvedPosts} comment(s) skipped for ${platform} on ${accountId} ` +
      '(no resolvable platform post id — the receiving device could not interpret them)',
    );
  }
  if (skippedComments > 0) {
    log.warn(`[comment-observations] ${skippedComments} comment(s) skipped for ${platform} on ${accountId} (unusable comment id)`);
  }
  if (truncated > 0) {
    log.debug(`[comment-observations] ${truncated} comment text(s) truncated to ${MAX_TEXT_CHARS} characters for ${platform} on ${accountId}`);
  }
  if (capped > 0) {
    log.warn(`[comment-observations] mint cap reached (${cap}) for ${platform} on ${accountId}; ${capped} comment(s) not projected`);
  }

  if (failed > 0) {
    return {
      ok: false,
      reason: 'E_PROJ_ACCEPT_FAILED',
      minted,
      duplicate,
      skippedSubjects: 0,
      skippedUnstableIds,
      skippedUnresolvedPosts,
      truncated,
      capped,
      failed,
    };
  }
  return {
    ok: true,
    minted,
    duplicate,
    skippedSubjects: 0,
    skippedUnstableIds,
    skippedUnresolvedPosts,
    truncated,
    capped,
    failed: 0,
  };
}

module.exports = {
  projectCommentObservations,
  MINT_CAP_PER_RUN,
  MAX_TEXT_CHARS,
  COLLECTOR_ID,
};
