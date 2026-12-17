'use strict';

// ---------------------------------------------------------------------------
// COVER FRESHNESS (numbers-17, owner report 2026-10-12 "a lot of the covers
// also don't show").
//
// Measured on the live DB: Instagram/Facebook cover URLs are signed scontent
// links that expire ~5 days after the sweep that captured them (`oe=` hex
// unix seconds); TikTok `*-sign.tiktokcdn*` links expire ~1 day after
// (`x-expires=` unix seconds). Sweeps are roughly weekly, so for most of the
// week the stored URL of every post is already dead. Each sweep re-signs the
// SAME image path (only the host shard and query change), so the image itself
// is stable — only the signature rots.
//
// Pure helpers, no I/O. Used by:
//   • the posts write-model (ingest keeps the freshest cover, never loses one),
//   • the post-history read model (read-side fallback to a fresher sweep copy),
//   • the media:cover proxy (stable-path cache reuse, no doomed fetches,
//     YouTube maxres → hq fallback).
// ---------------------------------------------------------------------------

// Hosts whose cover URLs carry an expiring signature and a stable image path.
const SIGNED_FAMILIES = [
  { family: 'fbcdn', re: /(^|\.)fbcdn\.net$/i },
  { family: 'cdninstagram', re: /(^|\.)cdninstagram\.com$/i },
  { family: 'tiktokcdn', re: /(^|\.)tiktokcdn(-us|-eu)?\.com$/i },
];

function _parse(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  try { return new URL(url); } catch (_) { return null; }
}

/**
 * coverExpiryMs(url) → epoch ms the URL's own signature says it dies, or null
 * when it carries no recognisable expiry (YouTube, Apple, unsigned hosts).
 */
function coverExpiryMs(url) {
  const u = _parse(url);
  if (!u) return null;
  const oe = u.searchParams.get('oe');
  if (oe && /^[0-9a-f]{6,10}$/i.test(oe)) {
    const s = parseInt(oe, 16);
    if (Number.isFinite(s) && s > 0) return s * 1000;
  }
  const xe = u.searchParams.get('x-expires');
  if (xe && /^\d{9,11}$/.test(xe)) {
    const s = Number(xe);
    if (Number.isFinite(s) && s > 0) return s * 1000;
  }
  return null;
}

/** True only when the URL carries an expiry and it has passed. */
function isCoverExpired(url, nowMs = Date.now()) {
  const e = coverExpiryMs(url);
  return e != null && e <= nowMs;
}

/**
 * pickFresherCover(incoming, existing) → the cover to keep.
 *   • a missing incoming cover never erases a stored one;
 *   • when both carry an expiry, the later expiry wins (a re-ingest of an old
 *     file cannot roll a fresh link back to a dead one);
 *   • otherwise the incoming (newest sweep) wins, as before.
 */
function pickFresherCover(incoming, existing) {
  const inc = typeof incoming === 'string' && incoming ? incoming : null;
  const ex = typeof existing === 'string' && existing ? existing : null;
  if (!inc) return ex;
  if (!ex || inc === ex) return inc;
  const ei = coverExpiryMs(inc);
  const ee = coverExpiryMs(ex);
  if (ei != null && ee != null && ee > ei) return ex;
  return inc;
}

/**
 * stableCoverId(url) → a host-shard- and signature-independent identity for
 * a signed CDN cover (`fbcdn:/v/t15.../123_n.jpg`), or null for anything else.
 * Two sweeps' URLs for the same post share it, so an image cached while one
 * link was valid can be shown for the next (or an expired) link without a
 * second fetch.
 */
function stableCoverId(url) {
  const u = _parse(url);
  if (!u) return null;
  const fam = SIGNED_FAMILIES.find((f) => f.re.test(u.hostname));
  if (!fam) return null;
  if (!u.pathname || u.pathname === '/') return null;
  return `${fam.family}:${u.pathname}`;
}

/**
 * youtubeHqFallback(url) → the hqdefault.jpg URL for an i.ytimg.com
 * maxresdefault.jpg cover (maxres is not generated for every upload; hq is),
 * or null when the URL is not a YouTube maxres thumbnail.
 */
function youtubeHqFallback(url) {
  const u = _parse(url);
  if (!u || !/^i\d?\.ytimg\.com$/i.test(u.hostname)) return null;
  const m = /^\/(vi|vi_webp)\/([A-Za-z0-9_-]{6,20})\/maxresdefault\.(jpg|webp)$/.exec(u.pathname);
  if (!m) return null;
  return `https://i.ytimg.com/vi/${m[2]}/hqdefault.jpg`;
}

module.exports = {
  coverExpiryMs,
  isCoverExpired,
  pickFresherCover,
  stableCoverId,
  youtubeHqFallback,
};
