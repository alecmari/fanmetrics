'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');
const { getBasePlatform } = require('../db/helpers/platform');
const { buildCanonicalKey } = require('../db/helpers/canonical-key');
const {
  buildFbDedupSignature, isRealFbId, captionCore, captionCoreStrength, STRONG_CORE_LEN, DUP_WINDOW_DAYS,
  saltFbFallbackId, withinFbDupWindowSlack, dateSlackDays, MAX_LABEL_SLACK_DAYS,
} = require('../db/helpers/fb-post-dedup');
const { parseDateToISO } = require('../../../src/shared/date-parse');
const { pickFresherCover } = require('../db/helpers/cover-freshness');

// Pull the first non-empty cover-ish field off a post (DOM scrapes and Graph
// overlays use slightly different keys).
function _postCover(post) {
  return post.cover || post.cover_url || post.coverUrl || post.thumbnail_url
    || post.thumbnailUrl || post.image || null;
}

// The stored payload of the row an upsert would conflict with, or null.
function _storedPayloadFor(db, accountId, platformKey, externalId) {
  try {
    const row = db.prepare(`
      SELECT payload_json FROM posts
       WHERE account_id = ? AND platform_key = ? AND external_post_id = ?
       LIMIT 1
    `).get(accountId, platformKey, String(externalId));
    if (!row || !row.payload_json) return null;
    const p = JSON.parse(row.payload_json);
    return p && typeof p === 'object' ? p : null;
  } catch (_) {
    return null;
  }
}

/**
 * Facebook-only: find an existing (non-deleted) post row whose stable content
 * signature matches the incoming post, even though its external_post_id flipped
 * between a real pfbid and an fb_<hash> fallback across scrapes. Returns the row
 * (id, external_post_id, canonical_key, url, payload_json) or null.
 *
 * Going forward, signature-matched Facebook posts store their content signature
 * in canonical_key, so the fast path is an exact canonical_key match. But rows
 * written before this fix (e.g. the kept pfbid copy after a dedup cleanup) still
 * carry the old id-based canonical_key, so we ALSO scan same-day candidates and
 * recompute their signature in JS. The published_at day-prefix filter keeps the
 * candidate set tiny.
 */
// A same-signature match is only a SAFE merge when at least one of the two ids
// involved is SYNTHETIC (fb_ / wb-). The duplication root cause was always a
// real⇄synthetic flip (a post that sometimes gets a pfbid, sometimes an
// fb_<hash>) or a wb- migration twin of a scraped post — never real⇄real. Two
// posts that BOTH carry real, distinct pfbids are genuinely different posts that
// happen to share a same-day caption prefix (e.g. a daily templated caption, or
// the same content cross-posted to two pages). Merging those would silently
// discard a real post + its metric points, so we trust the real ids and keep
// them separate.
function _isSafeFbMerge(incomingId, existingId) {
  return !isRealFbId(incomingId) || !isRealFbId(existingId);
}

// ── Drift tolerance ─────────────────────────────────────────────────────────
// buildFbDedupSignature embeds the resolved calendar DAY of published_at. That
// day comes from relative-date resolution ("3 days ago") anchored to whatever
// moment the scrape ran — see date-parse.js / upsertPost's contextScrapedAt.
// Two scrapes of the SAME post on two different real-world days (or straddling
// local midnight within one run) can legitimately resolve to a published_at
// that differs by exactly one calendar day. Without tolerance, that ±1-day
// drift changes the signature and defeats both the fast-path canonical_key
// lookup and the legacy same-day scan, producing a silent duplicate row.
//
// The fix is intentionally NOT to drop the day component from the signature
// (that would need a migration of every already-stored fbsig_ canonical_key,
// and would widen false-merge risk for genuinely different same-caption posts
// on adjacent days). Instead we widen the SEARCH to a ±1 day window on both
// sides: try the incoming post's signature at day-1/day/day+1 against the
// fast path, and independently widen the legacy scan's date filter to ±1 day
// (candidates' own stored signatures are still recomputed from THEIR OWN
// published_at — unchanged — so no stored signature is invalidated).
const DAY_MS = 86_400_000;
// U9 (numbers-17, 2026-10-12): the window was ±1 day. Real data showed the same
// fallback-id post resolving up to several days apart across sweeps, so the
// search now spans ±DUP_WINDOW_DAYS (3) for posts whose caption core is
// strong (≥ STRONG_CORE_LEN letters/digits); weak captions keep ±1 day so a
// repeated short line ("Elias Thorne III") on posts days apart never merges.
// Real⇄real pairs still never merge.
// The prefilter reaches MAX_LABEL_SLACK_DAYS so a STORED week-labelled row
// (late by up to 6 days) is still a candidate for an exact incoming post; the
// precise one-sided check (_sameFbPostWindow) then decides.
function _driftDaysFor(caption) {
  return captionCoreStrength(caption) >= STRONG_CORE_LEN ? Math.max(DUP_WINDOW_DAYS, MAX_LABEL_SLACK_DAYS) : 1;
}

function _payloadSlack(payloadJson) {
  try { return dateSlackDays(JSON.parse(payloadJson || '{}')); } catch (_) { return 0; }
}

// One boundary rule for "same post" on the write path: strict 3-day symmetric
// window, plus the one-sided label slack of either side (see
// withinFbDupWindowSlack). incoming = {publishedAt, slack}; row = stored row.
function _sameFbPostWindow(row, publishedAt, slack) {
  return withinFbDupWindowSlack(publishedAt, slack, row.published_at, _payloadSlack(row.payload_json), DUP_WINDOW_DAYS);
}

function _shiftIsoDay(publishedAt, deltaDays) {
  if (!publishedAt) return null;
  const d = new Date(publishedAt);
  if (isNaN(d.getTime())) return null;
  return new Date(d.getTime() + deltaDays * DAY_MS).toISOString();
}

// Build the set of signatures the incoming post could plausibly have landed
// on: its own resolved day, plus one day either side (drift tolerance).
// Order matters only for de-duplication; all three are checked.
function _buildDriftToleredSignatures({ accountId, basePlatform, publishedAt, caption }) {
  const sigs = new Set();
  const deltas = [0];
  const driftDays = _driftDaysFor(caption);
  for (let d = 1; d <= driftDays; d++) deltas.push(-d, d);
  for (const delta of deltas) {
    const shifted = delta === 0 ? publishedAt : _shiftIsoDay(publishedAt, delta);
    const sig = buildFbDedupSignature({ accountId, basePlatform, publishedAt: shifted, caption });
    if (sig) sigs.add(sig);
  }
  return sigs;
}

function _findFbDuplicate(db, { accountId, basePlatform, signature, publishedAt, caption, incomingId, slackDays = 0 }) {
  if (!signature) return null;

  // Drift-tolerant candidate signatures for the incoming post (day, day-1, day+1).
  const incomingSigs = _buildDriftToleredSignatures({ accountId, basePlatform, publishedAt, caption });
  incomingSigs.add(signature); // belt-and-suspenders: always include the exact signature passed in.

  // Fast path: a prior scrape already migrated this post to a signature key —
  // try the exact signature first (common case), then the ±driftDays variants.
  for (const sig of incomingSigs) {
    const direct = db.prepare(`
      SELECT id, external_post_id, canonical_key, url, payload_json, published_at
      FROM posts
      WHERE account_id = ? AND base_platform = ? AND canonical_key = ?
        AND deleted_at IS NULL
      LIMIT 1
    `).get(accountId, basePlatform, sig);
    if (direct) {
      // U9 r3: one boundary rule. A signature built from a day shifted ±3 can
      // reach a row whose exact timestamp is >3 days away (3.2 d) — the id
      // guard already called that a DIFFERENT post, so never merge it here.
      if (!_sameFbPostWindow(direct, publishedAt, slackDays)) continue;
      return _isSafeFbMerge(incomingId, direct.external_post_id) ? direct : null;
    }
  }

  // Legacy path: rows written before signature keys existed. Scan a ±driftDays
  // window around the incoming post's resolved day (cheap — usually 0-3 posts
  // per day) and match by recomputed sig, tolerating drift on EITHER side:
  // the row's own stored published_at may itself be the drifted one (written
  // by an earlier scrape whose reference date landed on the adjacent day).
  const day = (publishedAt ? String(publishedAt) : '').slice(0, 10);
  if (!day) return null;
  const windowDays = [day];
  const driftDays = _driftDaysFor(caption);
  for (let d = 1; d <= driftDays; d++) {
    windowDays.push((_shiftIsoDay(publishedAt, -d) || '').slice(0, 10));
    windowDays.push((_shiftIsoDay(publishedAt, d) || '').slice(0, 10));
  }
  const windowList = [...new Set(windowDays.filter(Boolean))];
  const incomingCore = captionCore(caption);
  const coreStrong = captionCoreStrength(caption) >= STRONG_CORE_LEN;
  const placeholders = windowList.map(() => '?').join(',');
  const candidates = db.prepare(`
    SELECT id, external_post_id, canonical_key, url, payload_json, caption, published_at
    FROM posts
    WHERE account_id = ? AND base_platform = ?
      AND deleted_at IS NULL
      AND substr(published_at, 1, 10) IN (${placeholders})
  `).all(accountId, basePlatform, ...windowList);
  for (const row of candidates) {
    // Skip the exact same id-keyed row (it will be handled by the id-based
    // ON CONFLICT upsert) and only merge real⇄synthetic / synthetic⇄synthetic.
    if (!_isSafeFbMerge(incomingId, row.external_post_id)) continue;
    // U9 r3: same |Δt| ≤ DUP_WINDOW_DAYS timestamp rule as the id guard and
    // groupFbDuplicateRows (the calendar-day prefilter above is only a cheap
    // index; it admits gaps up to ~4 days).
    if (!_sameFbPostWindow(row, publishedAt, slackDays)) continue;
    // The row's own signature is computed from ITS OWN stored published_at —
    // unchanged, so existing rows' signatures never need a migration. We just
    // compare it against the incoming post's drift-tolerant signature set.
    const rowSig = buildFbDedupSignature({
      accountId, basePlatform, publishedAt: row.published_at, caption: row.caption,
    });
    if (rowSig && incomingSigs.has(rowSig)) return row;
    // U9: FB truncates long captions ("… See more") at a layout-dependent
    // point, so the 120-char signature prefix can differ for the same post.
    // The caption CORE (first 80 normalized chars, "see more" dropped) is the
    // same identity the stable fallback id uses.
    if (coreStrong && captionCore(row.caption) === incomingCore) return row;
  }
  return null;
}

function _mergeAliasIds(a, b) {
  const out = [];
  for (const v of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (v != null && v !== '' && !out.includes(String(v))) out.push(String(v));
  }
  return out;
}

function _absDays(a, b) {
  const ta = Date.parse(a || '');
  const tb = Date.parse(b || '');
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.abs(ta - tb) / DAY_MS;
}

/**
 * U9 (numbers-17, 2026-10-12) — guard the id path for SYNTHETIC Facebook ids.
 *
 * The stable fallback id (fb-post-dedup.stableFbFallbackId) has no time part,
 * so a strong caption that genuinely recurs ("watch for free or support via
 * venmo…") maps two different posts to one id. Left alone, the id-keyed
 * ON CONFLICT upsert would overwrite the OLDER post's row (published_at moves,
 * both posts' metric points land on one row). Two cases are resolved here,
 * before any merge or insert:
 *   1. the id belongs to a soft-deleted row that the duplicate repair folded
 *      into a live survivor (survivor.payload_json.aliasIds holds the id) →
 *      returns { survivor } so the caller merges into it; the loser stays
 *      deleted and never gets new points.
 *   2. the id belongs to a row published more than DUP_WINDOW_DAYS away →
 *      a different post. Reuse a sibling already salted from the same base id
 *      within the window, else salt the id with the incoming day. The base id
 *      is recorded as payload.fallbackIdBase so the next sweep finds the
 *      sibling even if the resolved day drifts.
 * Real ids, wb- ids and non-Facebook posts are untouched.
 */
function _guardSyntheticIdCollision(db, { accountId, platformKey, post, publishedAt }) {
  const slack = dateSlackDays(post);
  const baseId = String(post.id);
  if (!baseId.startsWith('fb_')) return { post };
  const same = db.prepare(`
    SELECT id, external_post_id, canonical_key, url, payload_json, published_at, deleted_at
      FROM posts WHERE account_id = ? AND platform_key = ? AND external_post_id = ?
     LIMIT 1
  `).get(accountId, platformKey, baseId);
  if (!same) return { post };

  if (same.deleted_at) {
    const survivor = db.prepare(`
      SELECT p.id, p.external_post_id, p.canonical_key, p.url, p.payload_json, p.published_at
        FROM posts p
       WHERE p.account_id = ? AND p.base_platform = 'facebook' AND p.deleted_at IS NULL
         AND json_valid(p.payload_json)
         AND EXISTS (SELECT 1 FROM json_each(p.payload_json, '$.aliasIds') j WHERE j.value = ?)
       LIMIT 1
    `).get(accountId, baseId);
    if (survivor) return { post, survivor };
  }

  // Unparseable date on either side → cannot tell; keep the plain id (old behaviour).
  if (_absDays(same.published_at, publishedAt) == null) return { post };
  if (_sameFbPostWindow(same, publishedAt, slack)) return { post };

  const siblings = db.prepare(`
    SELECT external_post_id, published_at, payload_json FROM posts
     WHERE account_id = ? AND platform_key = ? AND deleted_at IS NULL
       AND json_valid(payload_json)
       AND json_extract(payload_json, '$.fallbackIdBase') = ?
  `).all(accountId, platformKey, baseId);
  let nextId = null;
  let best = Infinity;
  for (const r of siblings) {
    if (!_sameFbPostWindow(r, publishedAt, slack)) continue;
    const g = _absDays(r.published_at, publishedAt);
    if (g < best) { best = g; nextId = r.external_post_id; }
  }
  if (!nextId) nextId = saltFbFallbackId(baseId, publishedAt);
  return { post: { ...post, id: nextId, fallbackIdBase: baseId } };
}

/**
 * Merge an incoming Facebook post into an existing duplicate row. Updates in
 * place rather than inserting. Prefers the real pfbid id/url as the survivor so
 * post links stay valid, and keeps a non-empty cover if either copy has one.
 */
function _mergeFbDuplicate(db, { existing, post, accountId, platformKey, base, publishedAt, fbSignature }) {
  const incomingId = String(post.id);
  const existingId = existing.external_post_id;

  // Upgrade the surviving id/url to the real pfbid when the incoming one is real
  // and the existing one is a synthetic fallback. Otherwise keep the existing id.
  const incomingReal = isRealFbId(incomingId);
  const existingReal = isRealFbId(existingId);
  const survivorId = (incomingReal && !existingReal) ? incomingId : existingId;

  // URL: prefer a real pfbid permalink. Keep the existing one unless the incoming
  // post carries a better (real-id) url and the existing one is missing/synthetic.
  let survivorUrl = existing.url || null;
  if (post.url && (incomingReal && !existingReal || !survivorUrl)) {
    survivorUrl = post.url;
  }

  // Cover: keep whichever copy has one.
  let existingPayload = {};
  try { existingPayload = JSON.parse(existing.payload_json || '{}'); } catch (_) {}
  const incomingCover = _postCover(post);
  const existingCover = _postCover(existingPayload);
  // numbers-17: freshest signature wins; a sweep without a cover never erases one.
  const mergedCover = pickFresherCover(incomingCover, existingCover) || null;

  // The persisted payload should carry the survivor id/url + best cover so future
  // reads (and re-scrapes) stay consistent.
  // U9: aliasIds (ids this post was also stored under — written by the
  // owner-gated repair in scripts/fb-duplicate-posts-report.mjs) survive the
  // merge; an upgraded synthetic id joins them.
  const aliasIds = _mergeAliasIds(existingPayload.aliasIds, survivorId !== existingId ? [existingId] : []);
  const mergedPayload = {
    ...post,
    id: survivorId,
    ...(survivorUrl ? { url: survivorUrl } : {}),
    ...(mergedCover ? { cover: mergedCover } : {}),
    ...(aliasIds.length ? { aliasIds } : {}),
    // Keep the salted-id provenance so the next sweep finds this sibling.
    ...(existingPayload.fallbackIdBase && !post.fallbackIdBase ? { fallbackIdBase: existingPayload.fallbackIdBase } : {}),
  };

  // U9 r3: a drift merge never moves a post's date. Both dates are the same
  // post's relative label resolved on different days; keep the EARLIER one
  // (stable across re-sweeps — no flip-flop) and rebuild the signature key
  // from it so the stored key matches the stored date.
  let keptPublishedAt = publishedAt;
  const tExisting = Date.parse(existing.published_at || '');
  const tIncoming = Date.parse(publishedAt || '');
  if (Number.isFinite(tExisting) && (!Number.isFinite(tIncoming) || tExisting < tIncoming)) {
    keptPublishedAt = existing.published_at;
    const keptSig = buildFbDedupSignature({ accountId, basePlatform: base, publishedAt: keptPublishedAt, caption: post.caption });
    if (keptSig) fbSignature = keptSig;
  }
  if (keptPublishedAt && mergedPayload.date) mergedPayload.date = keptPublishedAt;
  // The label slack describes the KEPT date, so it follows it (a wholesale
  // payload overwrite must not drop it, and an exact kept date carries none).
  const keptSlack = !keptPublishedAt ? 0
    : keptPublishedAt === existing.published_at ? dateSlackDays(existingPayload) : dateSlackDays(post);
  if (keptSlack > 0) mergedPayload.dateUncertaintyDays = keptSlack;
  else delete mergedPayload.dateUncertaintyDays;

  // U9: UNIQUE(canonical_key) is global and ignores deleted_at. When another
  // row (e.g. a soft-deleted twin, or a stored duplicate the wider window now
  // reaches) already holds this signature, keep the survivor's own key rather
  // than throw — a throw here rolls back the WHOLE sweep's mirror transaction.
  let survivorKey = fbSignature;
  const holder = db.prepare('SELECT id FROM posts WHERE canonical_key = ? LIMIT 1').get(fbSignature);
  if (holder && holder.id !== existing.id) survivorKey = existing.canonical_key;

  db.prepare(`
    UPDATE posts SET
      external_post_id = ?,
      canonical_key    = ?,
      platform_key     = ?,
      post_type        = ?,
      caption          = ?,
      title            = ?,
      description      = ?,
      url              = ?,
      published_at     = ?,
      payload_json     = ?,
      deleted_at       = NULL
    WHERE id = ?
  `).run(
    survivorId,
    survivorKey,
    platformKey,
    post.type || null,
    post.caption ? String(post.caption).slice(0, 500) : null,
    post.title ? String(post.title).slice(0, 200) : null,
    post.description ? String(post.description) : null,
    survivorUrl,
    keptPublishedAt,
    jsonStringify(mergedPayload),
    existing.id,
  );

  return { ok: true, id: existing.id, canonicalKey: survivorKey, merged: true };
}

/**
 * Upsert a post row. Returns { id, canonicalKey } on success.
 * post must have at minimum: id (external post id).
 * indexedAt is used for posts.indexed_at; prefer post.indexedAt if available.
 * contextScrapedAt (optional, ISO string or Date) anchors relative-date
 * resolution ("3 days ago") to the scrape's own moment rather than
 * `new Date()` at whatever instant this write happens to run. Without this,
 * the SAME post scraped on two different days can resolve "3 days ago" to two
 * different calendar days, which defeats both the FB content-dedup signature
 * (fb-post-dedup.js, which embeds the resolved day) and the legacy same-day
 * duplicate scan below — producing a silent duplicate row. Absent/invalid
 * falls back to `new Date()` (parseDateToISO's own default), which preserves
 * existing behavior for every caller that has no scrape context to offer
 * (imports/migrations already pass ISO dates, which round-trip unaffected by
 * referenceDate).
 */
//
// D21 (2026-09-27 optimize-16 held-writes, owner-approved): `insertOnly` is an
// OPT-IN flag used ONLY by the boot importer (import/import-post-index.js). The
// live capture mirror never passes it, so live collection is byte-identical.
// With insertOnly:
//   - a row that already exists for (account, platform_key, external_post_id)
//     is NEVER rewritten (caption/type/date/payload stay as stored) — the JSON
//     index is a legacy copy and must not undo a repair or overwrite fresher
//     SQLite data. The result carries { skipped: true, deleted: <bool> } so the
//     caller can refuse metric points for a removed post.
//   - a Facebook content-signature twin (live or soft-deleted) is NEVER merged
//     into or revived; a live twin returns its id (skipped), a removed one
//     returns { skipped: true, deleted: true }.
//   - only a genuinely new post is inserted, via ON CONFLICT DO NOTHING.
function upsertPost({ accountId, platformKey, basePlatform, post, indexedAt, contextScrapedAt, insertOnly = false }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!post || !post.id) return null;
  const base = basePlatform || getBasePlatform(platformKey);
  if (insertOnly) return _insertPostOnly(db, { accountId, platformKey, base, post, indexedAt, contextScrapedAt });
  const now = nowIso();
  const idxAt = indexedAt || post.indexedAt || now;

  const referenceDate = contextScrapedAt ? new Date(contextScrapedAt) : null;
  const dateOpts = (referenceDate && !isNaN(referenceDate.getTime()))
    ? { referenceDate }
    : undefined;

  // Parse published_at from post.date using the canonical date parser
  // so legacy Facebook strings ("3 days ago, Public") become proper ISO timestamps.
  let publishedAt = null;
  if (post.date) {
    try {
      publishedAt = parseDateToISO(post.date, dateOpts) || post.date || null;
    } catch (_) {
      publishedAt = post.date || null;
    }
  }

  // ── Facebook flip-proof dedup ───────────────────────────────────────────────
  // For Facebook the same post can arrive with a real pfbid id on one scrape and
  // an fb_<hash> fallback id on the next. To collapse those to one row we key the
  // canonical_key by a stable CONTENT signature (date + caption prefix) rather
  // than the volatile id — but only when the post is specific enough to dedup on
  // safely (buildFbDedupSignature returns null for short/garbage captions, which
  // then fall back to the plain id-based canonical key below). Other platforms
  // (TikTok/IG/YouTube) have stable ids and zero duplicates, so they are
  // untouched: they always use the id-based canonical key.
  let fbSignature = null;
  if (base === 'facebook') {
    fbSignature = buildFbDedupSignature({ accountId, basePlatform: base, publishedAt, caption: post.caption });
    const guarded = _guardSyntheticIdCollision(db, { accountId, platformKey, post, publishedAt });
    if (guarded.survivor) {
      return _mergeFbDuplicate(db, {
        existing: guarded.survivor, post, accountId, platformKey, base, publishedAt,
        fbSignature: fbSignature || guarded.survivor.canonical_key,
      });
    }
    post = guarded.post;
  }

  if (fbSignature) {
    const existing = _findFbDuplicate(db, {
      accountId, basePlatform: base, signature: fbSignature, publishedAt,
      caption: post.caption, incomingId: String(post.id), slackDays: dateSlackDays(post),
    });
    if (existing) {
      return _mergeFbDuplicate(db, { existing, post, accountId, platformKey, base, publishedAt, fbSignature });
    }
  }

  let canonicalKey = fbSignature || buildCanonicalKey(platformKey, post.id);

  // UNIQUE(canonical_key) is GLOBAL. When _findFbDuplicate declined to merge
  // (two real, distinct pfbids that share a same-day caption prefix), the
  // incoming real post must NOT reuse the shared fbSignature as its key — that
  // would collide with the live twin's key. And the same global uniqueness, which
  // ignores deleted_at, means a signature key can also collide with a
  // SOFT-DELETED row that _findFbDuplicate (live-only) never saw. Resolve both:
  //   - soft-deleted twin holding this fbSignature → revive + merge into it.
  //   - live row already holding this fbSignature (real⇄real, merge declined) →
  //     give the new row an id-based canonical key so both real posts coexist.
  if (fbSignature && canonicalKey === fbSignature) {
    const twin = db.prepare(`
      SELECT id, external_post_id, canonical_key, url, payload_json, published_at, deleted_at
      FROM posts
      WHERE canonical_key = ?
      LIMIT 1
    `).get(fbSignature);
    if (twin && twin.deleted_at) {
      return _mergeFbDuplicate(db, {
        existing: twin, post, accountId, platformKey, base, publishedAt, fbSignature,
      });
    }
    if (twin) {
      // Live real⇄real twin: keep them distinct by id-keying the new row.
      canonicalKey = buildCanonicalKey(platformKey, post.id);
    }
  }

  // numbers-17 (covers): the stored payload is replaced wholesale on conflict,
  // so carry the cover across explicitly — the freshest signed link wins, and
  // a sweep that saw the post without a cover keeps the stored one. Always
  // written under `cover`, the one key every read model reads.
  const storedPayload = _storedPayloadFor(db, accountId, platformKey, post.id);
  const keptCover = pickFresherCover(_postCover(post), storedPayload ? _postCover(storedPayload) : null);
  const payloadPost = keptCover && keptCover !== post.cover ? { ...post, cover: keptCover } : post;

  db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, title, description, url, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, external_post_id) DO UPDATE SET
      canonical_key = excluded.canonical_key,
      post_type     = excluded.post_type,
      caption       = excluded.caption,
      title         = excluded.title,
      description   = excluded.description,
      url           = excluded.url,
      published_at  = excluded.published_at,
      -- U9: keep aliasIds recorded by the duplicate repair across re-scrapes.
      payload_json  = CASE
        WHEN json_valid(posts.payload_json) AND json_valid(excluded.payload_json)
         AND json_type(posts.payload_json, '$.aliasIds') = 'array'
        THEN json_set(excluded.payload_json, '$.aliasIds', json(json_extract(posts.payload_json, '$.aliasIds')))
        ELSE excluded.payload_json
      END
  `).run(
    accountId, platformKey, base, String(post.id), canonicalKey,
    post.type || null,
    post.caption ? String(post.caption).slice(0, 500) : null,
    post.title ? String(post.title).slice(0, 200) : null,
    post.description ? String(post.description) : null,
    post.url || null,
    publishedAt,
    idxAt,
    jsonStringify(payloadPost),
  );

  const row = db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey);
  return { ok: true, id: row ? row.id : null, canonicalKey };
}

// D21 boot-path insert (see upsertPost). Never UPDATEs an existing row, never
// merges or revives a Facebook twin. Returns
//   { ok, id, canonicalKey, inserted: true }              a new row
//   { ok, id, canonicalKey, skipped: true, deleted: bool } an existing row
//   { ok, id: null, skipped: true, deleted: true }         a removed FB twin
function _insertPostOnly(db, { accountId, platformKey, base, post, indexedAt, contextScrapedAt }) {
  const extId = String(post.id);
  const existing = db.prepare(`
    SELECT id, canonical_key, deleted_at FROM posts
     WHERE account_id = ? AND platform_key = ? AND external_post_id = ?
     LIMIT 1
  `).get(accountId, platformKey, extId);
  if (existing) {
    return { ok: true, id: existing.id, canonicalKey: existing.canonical_key, skipped: true, deleted: existing.deleted_at != null };
  }

  const idxAt = indexedAt || post.indexedAt || nowIso();
  const referenceDate = contextScrapedAt ? new Date(contextScrapedAt) : null;
  const dateOpts = (referenceDate && !isNaN(referenceDate.getTime())) ? { referenceDate } : undefined;
  let publishedAt = null;
  if (post.date) {
    try { publishedAt = parseDateToISO(post.date, dateOpts) || post.date || null; } catch (_) { publishedAt = post.date || null; }
  }

  let fbSignature = null;
  if (base === 'facebook') {
    fbSignature = buildFbDedupSignature({ accountId, basePlatform: base, publishedAt, caption: post.caption });
  }
  let canonicalKey = buildCanonicalKey(platformKey, post.id);
  if (fbSignature) {
    const twin = _findFbDuplicate(db, {
      accountId, basePlatform: base, signature: fbSignature, publishedAt,
      caption: post.caption, incomingId: extId,
    });
    if (twin) return { ok: true, id: twin.id, canonicalKey: twin.canonical_key, skipped: true, deleted: false };
    const holder = db.prepare('SELECT id, deleted_at FROM posts WHERE canonical_key = ? LIMIT 1').get(fbSignature);
    if (holder && holder.deleted_at) return { ok: true, id: null, canonicalKey: null, skipped: true, deleted: true };
    if (!holder) canonicalKey = fbSignature;
  }

  const res = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, title, description, url, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING
  `).run(
    accountId, platformKey, base, extId, canonicalKey,
    post.type || null,
    post.caption ? String(post.caption).slice(0, 500) : null,
    post.title ? String(post.title).slice(0, 200) : null,
    post.description ? String(post.description) : null,
    post.url || null,
    publishedAt,
    idxAt,
    jsonStringify(post),
  );
  if (!res || Number(res.changes) === 0) {
    // Lost a race / key held elsewhere: report whatever row now owns the key,
    // without writing to it.
    // 2026-09-27 store audit L3: never hand back another account's post.
    const row = db.prepare('SELECT id, deleted_at, account_id FROM posts WHERE canonical_key = ?').get(canonicalKey);
    if (row && String(row.account_id) !== String(accountId)) return { ok: true, id: null, canonicalKey, skipped: true, deleted: false, foreign: true };
    return { ok: true, id: row ? row.id : null, canonicalKey, skipped: true, deleted: !!(row && row.deleted_at) };
  }
  const row = db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey);
  return { ok: true, id: row ? row.id : null, canonicalKey, inserted: true };
}

/**
 * Insert a post_metric_points row. capturedAt must be stable (not nowIso()) so
 * reruns of the same source data produce an ON CONFLICT no-op.
 *
 * account_id (migration 036, DEEP-010) is denormalized onto each metric point so
 * the read-model "latest metric per post for this account" subqueries can filter
 * to one tenant before scanning. Callers that already know the account should
 * pass accountId (fast path); when omitted we derive it from the parent post via
 * a rowid point-read so every write — including callers in other sessions' files
 * (e.g. import-post-index.js) — keeps the column populated without a signature
 * change that would break them.
 *
 * DB-AUDIT F8a (migration 038 wave): 036's backfill deliberately left orphaned
 * rows' account_id at NULL as the "honest unknown" for PRE-EXISTING data, but
 * the write path itself should never MINT a new NULL — 0/13,488 rows are NULL
 * on the live DB today because upsertPost always runs first and the row it
 * returns always resolves. If the post lookup here fails to resolve an
 * account (a caller passes a postId with no matching row, or accountId is
 * explicitly passed as null/blank), that is a caller bug, not a legitimate
 * "unknown" case, so we throw instead of silently writing account_id = NULL.
 * Every caller either runs inside mirror() (which catches, logs at warn, and
 * returns null — the JSON write is already committed and is never affected)
 * or inside withTransaction() (which rolls back just this transaction on
 * throw) — see ingest/posts-mirror.js, import/import-post-index.js,
 * import/import-workbook-posts.js. Throwing here is therefore safe: it can
 * never propagate into and corrupt the JSON-first write path.
 */
function upsertMetricPoint({ postId, capturedAt, accountId = null, likes = null, comments = null,
  views = null, shares = null, saves = null, engagementRate = null, payload = null }) {
  const db = getDbSafe();
  if (!db || !postId || !capturedAt) return null;
  let acctId = accountId;
  if (acctId == null) {
    const owner = db.prepare('SELECT account_id FROM posts WHERE id = ?').get(postId);
    acctId = owner ? owner.account_id : null;
  }
  if (!acctId) {
    throw new Error(
      `upsertMetricPoint: could not resolve account_id for postId=${postId} — refusing to write a NULL account_id`
    );
  }
  // HARD-019 (I3) — NEVER MINT A VIEW-COUNT REGRESSION.
  //
  // `views` is a monotonic LIFETIME counter on every platform that reports one:
  // it can stall, it cannot decrease. A 0 arriving for a post that has already
  // measured a positive value is therefore provably a FAILED READ, not a
  // measurement — and because this table is insert-only per (post_id,
  // captured_at), that 0 lands as a NEW latest point and becomes the number
  // every read model shows. On the owner's workspace this had already happened
  // to 9 live posts: post 82 measured 9,274 views on 2026-07-28 and has read a
  // confident "0" on every screen since 2026-07-30, while the very same rows
  // still carry likes=435 and shares=9.
  //
  // Storing NULL instead is the honest record: the capture happened, this metric
  // was not read. It is also what keeps migration 054's repair of this exact
  // class from being undone by the next scrape.
  //
  // Deliberately NARROW: only 0-over-positive, only for `views`. A genuine
  // decrease between two positive numbers is left alone (that is a real signal —
  // a deleted repost, a platform recount — and belongs to whoever investigates
  // it, not to this guard). The scraper-side fix for the ORIGIN of these zeros
  // (the FB in-page accumulator seeding metrics at 0) is HARD-001's; this is the
  // last line of defense that holds regardless of which collector regresses next.
  let viewsToWrite = views;
  if (views != null && Number(views) === 0) {
    const measured = db.prepare(
      'SELECT 1 AS ok FROM post_metric_points WHERE post_id = ? AND views > 0 LIMIT 1'
    ).get(postId);
    if (measured) viewsToWrite = null;
  }

  db.prepare(`
    INSERT INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views, shares, saves, engagement_rate, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(post_id, captured_at) DO NOTHING
  `).run(postId, acctId, capturedAt, likes, comments, viewsToWrite, shares, saves, engagementRate,
    payload ? jsonStringify(payload) : '{}');
  return { ok: true };
}

module.exports = { upsertPost, upsertMetricPoint };
