'use strict';

// SoundCloud → Discography bridge.
//
// The soundcloud scraper (src/scrapers/soundcloud.js) returns the artist's
// recent tracks with per-track PLAY counts (api-v2 playback_count). Those plays
// belong in the Discography (release_metric_points) the same way the
// Spotify/Apple/YouTube CSV imports land there — so the releases page shows a
// "SoundCloud" per-platform Total with weekly deltas. This module mirrors
// youtubemusic-discography.js: it is the soundcloud scraper→releases write path.
//
// Title MATCHING uses the SHARED canonical normalizer
// (electron/v2/db/helpers/release-title.js) — the same rule the write model keys
// releases by — so a scraped track resolves to the existing release byte-for-
// byte. That normalizer is a KEY, never a display value: the emitted `title` is
// the RAW scraped title, exactly as electron/csv-import/parsers/apple.js splits
// key-vs-display. A track whose playback_count is null (private/withheld) is SKIPPED: we
// never fabricate a 0-stream point (the streaming-zero-is-missing rule).
//
// B3 (kickoff §4e): per-track likes (likes_count) and reposts (reposts_count)
// ride along under payload.signals — same mechanism as Apple's avgDailyListeners/
// radioSpins (electron/csv-import/parsers/apple.js, HARD-011). release_metric_points
// has no dedicated likes/reposts columns and this ingest must stay additive (no
// schema change), so signals is the only place they can surface without a
// migration. discography-read-model's _buildSignals/SIGNAL_META picks them up for
// free once the keys are allowlisted there. Both fields are null-honest: a track
// whose likes_count/reposts_count SoundCloud omits (null) is left OUT of the
// signals object entirely — never coerced to 0 (see mapTrackToPost /
// _mapTrackToPost, which already carry `likes`/`shares` on the mapped post from
// both the official-API and legacy-hydration paths).
//
// Idempotency: captured_at is the UTC day and mirrorReleases writes points with
// the immutable-default ON CONFLICT DO NOTHING, so re-scraping the same artist
// twice in one day is a safe no-op. Like releases-mirror, this never throws to
// the caller: scraper-runner calls it after the snapshot is already persisted,
// so a discography hiccup must not fail the run.

const { withLock, LOCK_RELEASES } = require('../../shared/locks');
const { mirrorReleases } = require('./releases-mirror');
// TRAP: two DIFFERENT functions in this repo are both named
// `normalizeReleaseTitle`. This one (electron/v2/db/helpers/release-title.js) is
// the CANONICAL-KEY lowercaser — it lowercases, NFKD-folds, strips "(feat …)"
// credits and collapses punctuation. It exists to build/match canonical_key and
// captions. It is NEVER a display title. (The other one,
// electron/csv-import/parsers/youtube.js, preserves case and IS display-safe —
// which is why youtubemusic-discography.js can emit its output directly.)
// Binding it under a distinct local name so the two can never be confused again.
const { normalizeReleaseTitle: canonicalTitleKey } = require('../db/helpers/release-title');

const PLATFORM_KEY = 'soundcloud';

// UTC day, matching the CSV importer's todayDate() so captured_at semantics are
// identical across sources.
function _capturedDay() {
  return new Date().toISOString().slice(0, 10);
}

// Map a scraped soundcloud result onto release rows for mirrorReleases.
// Returns the release list (array) — exported for tests.
function buildReleasesFromResult(rawResult, capturedAt) {
  const posts = rawResult && Array.isArray(rawResult.recent_posts) ? rawResult.recent_posts : [];

  // Aggregate by the CANONICAL KEY of the release title. A track title can
  // appear more than once (an original + a re-upload); both fold to the same key
  // and therefore the same release, so keep the MAX plays rather than summing
  // (playback_count is a cumulative lifetime total — summing would inflate it).
  //
  // The key is grouping-only. The emitted display `title` is the RAW scraped
  // title (proper case, punctuation and feat-credits intact) — the same split
  // the CSV parsers use (electron/csv-import/parsers/apple.js: key =
  // normalizeReleaseTitle(title) for de-dup, agg.title = the raw title for
  // display). Emitting the key as the title made every SoundCloud scrape rewrite
  // releases.title to the lowercased key form ('Marlow' → 'marlow').
  const byTitle = new Map();
  for (const p of posts) {
    const rawTitle = String((p && (p.title || p.caption)) || '').trim();
    const key = canonicalTitleKey(rawTitle);
    if (!key) continue;
    // The RAW post carries `plays` (= playback_count); `views` is the same value
    // on the mapped post. Prefer `plays`, fall back to `views`.
    const raw = p && (Number.isFinite(p.plays) ? p.plays : Number.isFinite(p.views) ? p.views : null);
    if (raw == null) continue; // never fabricate a zero-stream point

    // Per-track likes/reposts (mapTrackToPost/_mapTrackToPost already carry these
    // as `likes`/`shares` on the mapped post from both scrape paths). Null when
    // SoundCloud omits the field — never coerced to 0 (streaming-zero-is-missing
    // rule applies to these the same as to plays).
    const likes = p && Number.isFinite(p.likes) ? p.likes : null;
    const reposts = p && Number.isFinite(p.shares) ? p.shares : null;

    const existing = byTitle.get(key);
    if (existing) {
      if (raw > existing.plays) {
        existing.plays = raw;
        // The display title travels with the MAX-plays row too, so the surfaced
        // title always describes the same physical track as the streams total.
        existing.title = rawTitle;
        existing.trackId = (p && p.id) || existing.trackId;
        existing.url = (p && p.url) || existing.url;
        // likes/reposts travel with whichever row wins the MAX-plays pick, so
        // the surfaced signal always describes the same physical track as the
        // streams total (avoids stitching plays from one re-upload to likes
        // from another).
        existing.likes = likes;
        existing.reposts = reposts;
      }
    } else {
      byTitle.set(key, {
        title: rawTitle,
        plays: raw,
        trackId: (p && p.id) || '',
        url: (p && p.url) || '',
        likes,
        reposts,
      });
    }
  }

  const releases = [];
  for (const r of byTitle.values()) {
    const signals = {};
    if (r.likes != null) signals.likes = r.likes;
    if (r.reposts != null) signals.reposts = r.reposts;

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
            ...(r.trackId ? { track_id: String(r.trackId) } : {}),
            ...(r.url ? { url: r.url } : {}),
            ...(Object.keys(signals).length > 0 ? { signals } : {}),
          },
        },
      ],
    });
  }
  return releases;
}

// Persist a soundcloud scrape's tracks into the discography. Never throws.
//   accountId : owning artist account id
//   rawResult : the RAW scraper result (carries .plays that normalizeResult
//               strips)
//   opts.capturedAt : override the capture day (tests); defaults to UTC today.
async function ingestSoundcloudDiscography(accountId, rawResult, opts = {}) {
  if (!accountId || !rawResult) return { ok: false, count: 0 };
  const capturedAt = opts.capturedAt || _capturedDay();
  const releases = buildReleasesFromResult(rawResult, capturedAt);
  if (!releases.length) return { ok: true, count: 0 };

  // mirrorReleases requires the caller to hold LOCK_RELEASES(accountId).
  await withLock(LOCK_RELEASES(accountId), async () =>
    mirrorReleases(accountId, releases, {
      context: { source: PLATFORM_KEY },
    })
  );
  return { ok: true, count: releases.length };
}

module.exports = {
  ingestSoundcloudDiscography,
  buildReleasesFromResult,
  PLATFORM_KEY,
};
