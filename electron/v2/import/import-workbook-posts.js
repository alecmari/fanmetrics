// electron/v2/import/import-workbook-posts.js
//
// One-time (idempotent) migration of the legacy "Social Media Report" workbook's
// hand-maintained POST history into the V2 SQLite `posts` table, so the app — and
// therefore the Sheets mirror — holds the full history, not just what the scraper
// can still reach.
//
// The workbook posts have NO post URL or platform id (just date + metrics + a
// description), so we mint a STABLE SYNTHETIC key per (account, platform, posted
// date, description-hash). Re-running is therefore idempotent (upsertPost ON
// CONFLICT updates in place). Going forward the scraper owns the recent window
// (real external_post_id) and these fill the older history — to avoid a real
// scraped post and its workbook twin both showing, we import ONLY workbook posts
// strictly OLDER than the account's earliest scraped post (`earliestScrapedByPlatform`).
//
// Parsing is header-driven + block-range-scoped: each platform's columns are found
// by matching the (inconsistent) workbook headers within that platform's column
// span, so it tolerates the per-tab layout differences (Pre-Voice FB has no Views,
// FB PAGE only exists in some tabs, etc.). Pure given the raw cell `values`.

'use strict';

const crypto = require('crypto');

// ── value coercion ───────────────────────────────────────────────────────────
function _num(s) {
  if (s == null) return null;
  let t = String(s).replace(/,/g, '').trim();
  if (t === '' || /^n\/?a$/i.test(t)) return null;
  const k = /^([\d.]+)\s*[kK]$/.exec(t);
  if (k) return Math.round(parseFloat(k[1]) * 1000);
  const m = /^([\d.]+)\s*[mM]$/.exec(t);
  if (m) return Math.round(parseFloat(m[1]) * 1e6);
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
// US M/D/YYYY (workbook) → ISO YYYY-MM-DD. Returns '' if unparseable.
function _iso(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(String(s || '').trim());
  if (!m) return '';
  let y = +m[3]; if (y < 100) y += 2000;
  return `${y}-${String(+m[1]).padStart(2, '0')}-${String(+m[2]).padStart(2, '0')}`;
}
function _h(s) { return String(s == null ? '' : s).trim(); }

// ── header-driven block detection ─────────────────────────────────────────────
// Each Elias post tab lays platforms out in column blocks. We anchor each block on
// its "posted" header, sort the anchors to get block spans, then find each metric
// column by regex WITHIN that span (so bare "Views"/"Likes"/"Comments" headers
// resolve to the right platform). comments is consistently likes+1 in the workbook.
const _MAX_BLOCKS = [
  { platform_key: 'tiktok', base: 'tiktok', defaultType: 'short',
    anchor: /^tiktok posted$/i, updated: /^tiktok update$/i, views: /^tt views$/i, likes: /^tt likes$/i, desc: /^tt desc/i },
  { platform_key: 'instagram', base: 'instagram',
    anchor: /^instagram pos/i, updated: /^instagram update$/i, type: /^type of post$/i, views: /^reel views$/i, likes: /^likes \(insta\)$/i, desc: /^insta desc/i },
  { platform_key: 'facebook', base: 'facebook',
    anchor: /^facebook posted$/i, updated: /^facebook date$/i, type: /^elias thorne fb$/i, views: /^views$/i, likes: /^likes \(fb\)$/i, desc: /^fb desc/i },
  { platform_key: 'facebook_2', base: 'facebook',
    anchor: /^facebook$/i, anchorAfter: /^fb page/i, likes: /^likes$/i, views: /^views$/i, shares: /^shares$/i },
  { platform_key: 'youtube', base: 'youtube',
    anchor: /^yt pos/i, updated: /^yt update$/i, type: /^type$/i, views: /^views yt$/i, likes: /^likes \(yt\)$/i, desc: /^yt desc/i },
];

function _findCol(header, re, lo, hi) {
  for (let i = lo; i < hi; i += 1) if (re.test(_h(header[i]))) return i;
  return -1;
}

/**
 * Parse one Elias post tab into posts grouped by platform_key.
 * @param {Array<Array<*>>} values  full sheet values (row 0 = header)
 * @returns {object} { [platform_key]: [{posted_at, updated_at, type, views, likes, comments, shares, desc}] }
 */
function parseMaxPostTab(values) {
  if (!values || !values.length) return {};
  const header = values[0] || [];
  // Resolve each block's anchor column (facebook_2's "FaceBook" anchor must follow a "FB PAGE" header).
  const anchors = [];
  for (const b of _MAX_BLOCKS) {
    let col = -1;
    if (b.anchorAfter) {
      const fbPage = _findCol(header, b.anchorAfter, 0, header.length);
      if (fbPage >= 0) col = _findCol(header, b.anchor, fbPage, header.length);
    } else {
      col = _findCol(header, b.anchor, 0, header.length);
    }
    if (col >= 0) anchors.push({ b, col });
  }
  anchors.sort((x, y) => x.col - y.col);

  const out = {};
  anchors.forEach((entry, idx) => {
    const { b, col } = entry;
    const spanEnd = idx + 1 < anchors.length ? anchors[idx + 1].col : header.length;
    const find = (re) => (re ? _findCol(header, re, col, spanEnd) : -1);
    const cPosted = col;
    const cUpdated = find(b.updated);
    const cType = find(b.type);
    const cViews = find(b.views);
    const cLikes = find(b.likes);
    const cShares = find(b.shares);
    const cDesc = find(b.desc);
    const cComments = cLikes >= 0 ? cLikes + 1 : -1; // workbook puts Comments right after Likes
    const rows = [];
    for (let r = 1; r < values.length; r += 1) {
      const row = values[r] || [];
      const posted = _iso(row[cPosted]);
      if (!posted) continue; // no date → not a real post row
      rows.push({
        posted_at: posted,
        updated_at: cUpdated >= 0 ? _iso(row[cUpdated]) : '',
        type: cType >= 0 ? _h(row[cType]) : (b.defaultType || ''),
        views: cViews >= 0 ? _num(row[cViews]) : null,
        likes: cLikes >= 0 ? _num(row[cLikes]) : null,
        comments: cComments >= 0 ? _num(row[cComments]) : null,
        shares: cShares >= 0 ? _num(row[cShares]) : null,
        desc: cDesc >= 0 ? _h(row[cDesc]) : '',
      });
    }
    if (rows.length) out[b.platform_key] = (out[b.platform_key] || []).concat(rows);
  });
  return out;
}

// Stable synthetic id for a workbook post (no real URL/id exists). Same row across
// re-runs (and across the 3 eras, if the same post recurs) → same key → idempotent.
function _syntheticId(platformKey, postedAt, desc) {
  const h = crypto.createHash('sha1').update(`${platformKey}|${postedAt}|${String(desc || '').toLowerCase().replace(/\s+/g, ' ').trim()}`).digest('hex').slice(0, 16);
  return `wb-${platformKey}-${postedAt}-${h}`;
}

/**
 * Turn parsed-by-platform posts into upsertPost-ready records for one account.
 *
 * The workbook posts carry no real id/url, the descriptions don't match the scraped
 * captions, and there can be several posts per day — so exact dedup against scraped
 * posts is impossible. We reconcile BY COUNT per (platform, posted_date): the app
 * keeps max(scraped, workbook) posts that day, so we import only the workbook rows
 * BEYOND what was already scraped on that date (the ones the sparse scraper missed).
 * Identical rows across the three eras are first collapsed by synthetic id (keeping
 * the freshest `updated_at`). Returns { records, skippedAsScraped, dedupedEras }.
 *
 * @param {object} parsedByPlatform  { platform_key: [parsedPost] }
 * @param {object} opts
 *   @prop {object} existingCountByPlatformDate  { 'platform|YYYY-MM-DD': scrapedCount }
 */
function buildImportRecords(parsedByPlatform, { existingCountByPlatformDate = {} } = {}) {
  // 1) Collapse the same post recurring across eras (same platform+date+desc → same id).
  const byId = new Map();
  let dedupedEras = 0;
  for (const [platformKey, posts] of Object.entries(parsedByPlatform || {})) {
    for (const p of posts) {
      const id = _syntheticId(platformKey, p.posted_at, p.desc);
      const rec = {
        platformKey,
        externalPostId: id,
        canonicalKey: id,
        postedAt: p.posted_at,
        updatedAt: p.updated_at || p.posted_at,
        type: p.type || '',
        caption: p.desc || '',
        views: p.views, likes: p.likes, comments: p.comments, shares: p.shares,
      };
      const prev = byId.get(id);
      if (prev) { dedupedEras += 1; if ((rec.updatedAt || '') > (prev.updatedAt || '')) byId.set(id, rec); }
      else byId.set(id, rec);
    }
  }
  // 2) Count-reconcile per (platform, date): skip the first `scrapedCount` rows that
  //    day (assumed already captured), import the rest.
  const groups = new Map();
  for (const rec of byId.values()) {
    const k = `${rec.platformKey}|${rec.postedAt}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(rec);
  }
  const records = [];
  let skippedAsScraped = 0;
  for (const [k, recs] of groups) {
    const scraped = existingCountByPlatformDate[k] || 0;
    recs.sort((a, b) => (b.views || 0) - (a.views || 0)); // stable, deterministic
    const skip = Math.min(scraped, recs.length);
    skippedAsScraped += skip;
    for (let i = skip; i < recs.length; i += 1) records.push(recs[i]);
  }
  return { records, skippedAsScraped, dedupedEras };
}

/**
 * Commit import records into the SQLite posts table via the canonical upsertPost
 * (idempotent: same synthetic id → ON CONFLICT update). The DB must be initialised
 * by the caller. Each workbook post is stored with its metrics in payload_json so
 * the Posts mirror renders views/likes/comments/shares the same as scraped posts.
 * @returns {{ imported: number }}
 */
function importParsedPosts(records, accountId, { commit = false } = {}) {
  if (!commit || !Array.isArray(records) || !records.length) return { imported: 0 };
  const { upsertPost, upsertMetricPoint } = require('../write-models/posts');
  let imported = 0;
  for (const rec of records) {
    const base = String(rec.platformKey).replace(/_\d+$/, '');
    const res = upsertPost({
      accountId,
      platformKey: rec.platformKey,
      basePlatform: base,
      indexedAt: rec.updatedAt,
      post: {
        id: rec.externalPostId,
        date: rec.postedAt,
        type: rec.type || '',
        caption: rec.caption || '',
        url: '',
        views: rec.views, likes: rec.likes, comments: rec.comments, shares: rec.shares,
        source: 'workbook-migration',
        indexedAt: rec.updatedAt,
        // The workbook's "Update" date IS this post's real last-refresh — store it as
        // lastEnrichedAt so the mirror's "Updated" column shows it (the sheet reads
        // lastEnrichedAt only, never indexed_at).
        lastEnrichedAt: rec.updatedAt,
      },
    });
    // HARD-001: workbook posts carry real metrics but were never written to
    // post_metric_points, so they surfaced as confident '0 views/likes/comments'
    // (TikTok is not in PLATFORMS_NO_VIEWS, so the read-model COALESCE(...,0) lied).
    // Mirror import-post-index.js: after each upsertPost, write a metric point keyed
    // by a STABLE capturedAt (the workbook's "Update" date) so re-imports are no-ops.
    if (res && res.id) {
      const capturedAt = rec.updatedAt || rec.postedAt || null;
      if (capturedAt) {
        upsertMetricPoint({
          postId: res.id,
          capturedAt,
          views: rec.views ?? null,
          likes: rec.likes ?? null,
          comments: rec.comments ?? null,
          shares: rec.shares ?? null,
        });
      }
    }
    if (res && res.ok) imported += 1;
  }
  return { imported };
}

module.exports = { parseMaxPostTab, buildImportRecords, importParsedPosts, _syntheticId, __test: { _num, _iso } };
