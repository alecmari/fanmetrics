'use strict';

// YouTube Music → Discography bridge.
//
// The youtubemusic scraper (src/scrapers/youtubemusic.js) returns the artist's
// "Top songs" with per-track PLAY counts. Those plays belong in the Discography
// (release_metric_points) the same way the Spotify/Apple/YouTube CSV imports
// land there — so the releases page shows a "YouTube Music" per-platform Total
// with weekly deltas. This module is the only scraper→releases write path; it
// mirrors how the CSV importer maps parsed rows onto releases.
//
// Idempotency: captured_at is the UTC day (todayDate-style), and mirrorReleases
// writes metric points with the immutable default ON CONFLICT DO NOTHING. So
// re-scraping the same artist twice in one day is a safe no-op and the weekly
// snapshot-differencing never double-counts. The scraped plays are a platform
// cumulative lifetime total per track — exactly the shape the discography read
// model expects ("latest captured value = the per-platform Total").
//
// Like releases-mirror, this never throws to the caller: scraper-runner calls it
// after the snapshot is already safely persisted, so a discography hiccup must
// not fail the run.

const { withLock, LOCK_RELEASES } = require('../../shared/locks');
const { mirrorReleases } = require('./releases-mirror');
const { resolveVariantTarget } = require('./release-variant-resolver');
const { addReleaseTitleAliases } = require('../write-models/releases');
const { normalizeReleaseTitle } = require('../../csv-import/parsers/youtube');

const PLATFORM_KEY = 'youtubemusic';

// UTC day, matching the CSV importer's todayDate() so captured_at semantics are
// identical across sources.
function _capturedDay() {
  return new Date().toISOString().slice(0, 10);
}

// Map a scraped youtubemusic result onto release rows for mirrorReleases.
// Returns the release list (array) — exported for tests.
//
// Prefers rawResult.songs — the scraper's FULL-catalog list (every track on the
// artist's songs playlist, uncapped by maxPosts) — falling back to recent_posts
// for older results that predate the full-catalog fetch.
function buildReleasesFromResult(rawResult, capturedAt) {
  const fullSongs = rawResult && Array.isArray(rawResult.songs) && rawResult.songs.length
    ? rawResult.songs.map((s) => ({
        title: s.title,
        id: s.videoId || '',
        plays: s.plays,
        album: s.album || '',
      }))
    : null;
  const posts = fullSongs
    || (rawResult && Array.isArray(rawResult.recent_posts) ? rawResult.recent_posts : []);

  // Aggregate by normalized release title. A track can appear more than once on
  // the Top-songs shelf (e.g. an original + a "2022 Remaster"); both normalize
  // to the same release, so keep the MAX plays rather than summing (the figures
  // are cumulative lifetime totals — summing would inflate them).
  const byTitle = new Map();
  for (const p of posts) {
    const title = normalizeReleaseTitle(p && (p.title || p.caption) ? p.title || p.caption : '');
    if (!title) continue;
    const plays = p && Number.isFinite(p.plays) ? p.plays : null;
    if (plays == null) continue; // never fabricate a zero-stream point

    const existing = byTitle.get(title);
    if (existing) {
      if (plays > existing.plays) {
        existing.plays = plays;
        existing.videoId = p.id || existing.videoId;
        existing.album = p.album || existing.album;
      }
    } else {
      byTitle.set(title, {
        title,
        plays,
        videoId: (p && p.id) || '',
        album: (p && p.album) || '',
      });
    }
  }

  const releases = [];
  for (const r of byTitle.values()) {
    releases.push({
      title: r.title,
      // releaseType/releaseDate unknown from this surface — pass null so the
      // write-model's COALESCE never clobbers values a CSV import may have set.
      releaseType: null,
      releaseDate: null,
      payload: { source: 'scraped', service: PLATFORM_KEY },
      points: [
        {
          platformKey: PLATFORM_KEY,
          capturedAt,
          streams: r.plays,
          source: 'scrape',
          payload: {
            source: 'scraped',
            ...(r.videoId ? { video_id: r.videoId } : {}),
            ...(r.album ? { album: r.album } : {}),
          },
        },
      ],
    });
  }
  return releases;
}

// Persist a youtubemusic scrape's top songs into the discography. Never throws.
//   accountId : owning artist account id
//   rawResult : the RAW scraper result (carries .plays/.album that
//               normalizeResult strips)
//   opts.capturedAt : override the capture day (tests); defaults to UTC today.
async function ingestYoutubeMusicDiscography(accountId, rawResult, opts = {}) {
  if (!accountId || !rawResult) return { ok: false, count: 0 };
  const capturedAt = opts.capturedAt || _capturedDay();
  const releases = buildReleasesFromResult(rawResult, capturedAt);
  if (!releases.length) return { ok: true, count: 0 };

  // mirrorReleases requires the caller to hold LOCK_RELEASES(accountId).
  await withLock(LOCK_RELEASES(accountId), async () => {
    // Variant-title guard: a song whose title would mint a NEW release but is a
    // recognized suffix-variant of an existing release ON THE SAME ALBUM
    // (YT "Quill Of The 44's" vs stored "Quill Of The 44's - Live", album
    // "Inspiration") records the variant as a titleAliases entry on the
    // existing release BEFORE the mirror runs. upsertRelease's alias path then
    // routes the row onto that release — keeping its stored display title and
    // canonical key — and every later ingest path (CSV import, re-scrape)
    // takes the same fast alias path.
    for (const release of releases) {
      const album = release.points && release.points[0] && release.points[0].payload
        ? release.points[0].payload.album
        : null;
      const target = resolveVariantTarget({ accountId, title: release.title, album });
      if (target) {
        addReleaseTitleAliases({
          accountId, releaseId: target.releaseId, aliases: [target.aliasNorm],
        });
      }
    }
    return mirrorReleases(accountId, releases, {
      context: { source: PLATFORM_KEY },
    });
  });
  return { ok: true, count: releases.length };
}

module.exports = {
  ingestYoutubeMusicDiscography,
  buildReleasesFromResult,
  PLATFORM_KEY,
};
