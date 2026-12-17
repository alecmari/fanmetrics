'use strict';

// electron/v2/db/helpers/post-type-category.js — shared post type → category mapping.
//
// This is the ONE canonical taxonomy for mapping concrete scraper post_type tokens
// and base-platform context to broad display categories (reel / video / post).
//
// It is consumed by BOTH:
//   - electron/v2/read-models/post-history-read-model.js   (SQL clause builder)
//   - electron/v2/read-models/calendar-read-model.js       (JS bucket classifier)
//
// Having a single module prevents the two read models from drifting apart (which
// previously caused the calendar's type dropdown counts to not match the Posts
// filter selection results — the root bug item 5 fixes).
//
// Design rules:
//   - reel  → ALL short-form video: reel/clip/clips/short/shorts.
//             Platforms whose NULL/empty post_type defaults to "reel" are listed
//             in REEL_DEFAULT_BASE_PLATFORMS. TikTok is the only current member:
//             an untyped TikTok post is always short-form video.
//   - video → every video that is not short-form: post_type 'video' (YouTube,
//             Instagram, Facebook and Twitch all store it) and YouTube's 'long'.
//             It is NOT "long-form YouTube only" — the data does not support
//             that reading (2026-09-24 optimize-16: 210 Instagram, 34 Facebook
//             and 3 Twitch rows carry 'video').
//   - post  → static: post/image/photo/carousel/album/text, plus 'repost'.
//             NULL/empty post_type on non-reel-default platforms defaults to post.
//   - track → an audio track: 'song' (YouTube Music) / 'track'. Streaming-catalog
//             rows are excluded from post-history at read time, so this bucket
//             mostly exists so those tokens stop falling through to 'post'.
//
// Unknown categories receive no filter (caller applies no SQL clause / JS skip).
//
// `STREAMING_CATALOG_BASE_PLATFORMS` is not exported from here — it lives in the
// read model where it belongs. This module is taxonomy-only.

// Concrete post_type token lists per broad category.
const TYPE_CATEGORY_TOKENS = {
  reel: ['reel', 'clip', 'clips', 'short', 'shorts'],
  video: ['video', 'long'],
  post: ['post', 'image', 'photo', 'carousel', 'album', 'text', 'repost'],
  track: ['song', 'track'],
  // NOTE: '' (empty/untyped) is handled via per-platform NULL routing, NOT via
  // this list. See _buildTypeClause in post-history-read-model.js and
  // classifyPostType below.
};

// Platforms whose NULL/empty post_type defaults to "reel" (not "post").
const REEL_DEFAULT_BASE_PLATFORMS = new Set(['tiktok']);

// Resolve a user-facing category chip token to its concrete post_type token list.
// Returns null when the token isn't a known category (= no filter). An exact
// concrete token (e.g. 'image') that isn't a category key still works as a
// single-token match so legacy/direct callers keep functioning.
function resolveTypeTokens(type) {
  if (!type) return null;
  const key = String(type).trim().toLowerCase();
  if (!key || key === 'all') return null;
  if (TYPE_CATEGORY_TOKENS[key]) return TYPE_CATEGORY_TOKENS[key];
  return [key]; // concrete token passthrough
}

// Resolve a category key to the Set of concrete tokens it covers.
// Returns null for unknown/all.
function resolveTypeTokenSet(type) {
  const tokens = resolveTypeTokens(type);
  if (!tokens) return null;
  return new Set(tokens);
}

// Classify a single post's (basePlatform, postType) into a broad category
// ('reel' | 'video' | 'post' | 'track'). This is the JS-side mirror of the SQL clause
// builder, used in the calendar read model for in-memory bucketing.
//
// NULL/empty post_type rules:
//   - On REEL_DEFAULT_BASE_PLATFORMS (tiktok): → 'reel'
//   - On all other platforms:                 → 'post'
// This matches _buildTypeClause's OR-arm logic exactly.
function classifyPostType(basePlatform, postType) {
  const base = String(basePlatform || '').toLowerCase();
  const t = postType != null ? String(postType).trim().toLowerCase() : '';
  // Check explicit token lists first.
  if (TYPE_CATEGORY_TOKENS.reel.includes(t)) return 'reel';
  if (TYPE_CATEGORY_TOKENS.video.includes(t)) return 'video';
  if (TYPE_CATEGORY_TOKENS.post.includes(t)) return 'post';
  if (TYPE_CATEGORY_TOKENS.track.includes(t)) return 'track';
  // Untyped fallback: reel-default platforms → reel, others → post.
  if (!t) return REEL_DEFAULT_BASE_PLATFORMS.has(base) ? 'reel' : 'post';
  // Unknown token → treat as post (static fallback).
  return 'post';
}

// Whether a base_platform defaults untyped posts to 'reel'.
function isReelDefaultPlatform(basePlatform) {
  return REEL_DEFAULT_BASE_PLATFORMS.has(String(basePlatform || '').toLowerCase());
}

module.exports = {
  TYPE_CATEGORY_TOKENS,
  REEL_DEFAULT_BASE_PLATFORMS,
  resolveTypeTokens,
  resolveTypeTokenSet,
  classifyPostType,
  isReelDefaultPlatform,
};
