'use strict';

// Auto-detection of CSV service and format from headers + optionally filename.
// Called before parsing so the right parser is chosen.

const HEADER_FINGERPRINTS = [
  // Spotify audience-timeline: must have date + monthly listeners + streams
  {
    service: 'spotify',
    format: 'audience-timeline',
    test(headers) {
      const h = new Set(headers.map(normalizeHeader));
      return h.has('date') && h.has('monthly listeners') && h.has('streams');
    },
  },
  // Spotify songs (both variants share the same headers; format refined by data)
  {
    service: 'spotify',
    format: 'songs',
    test(headers) {
      const h = new Set(headers.map(normalizeHeader));
      return h.has('song') && h.has('release_date') && h.has('streams');
    },
  },
  // Apple Music for Artists catalog ("songs") export:
  //   Song, Plays, Avg. Daily Listeners, Shazam Count, Radio Spins, Purchases
  // Real exports key on Song + Plays. (The older Title + Apple Identifier /
  // Storefront Name shape is kept as a fallback so either layout is recognised.)
  // Spotify songs also has `song` but is disambiguated by requiring
  // release_date + streams (which Apple exports lack), and it is matched first.
  {
    service: 'apple',
    format: 'songs',
    test(headers) {
      const h = new Set(headers.map(normalizeHeader));
      return (h.has('song') && h.has('plays')) ||
        (h.has('title') && (h.has('apple identifier') || h.has('storefront name')));
    },
  },
  // Amazon Music "Top Songs" export (VERIFIED header: `Song Name,Streams`).
  // Anchor on `song name` + `streams`, and EXCLUDE the Spotify-songs columns
  // (`release_date`, `monthly listeners`) so this can never collide with the
  // Spotify checks above (which are matched first regardless). All-time vs
  // short-window is decided later from the filename, not the header.
  {
    service: 'amazon',
    format: 'songs',
    test(headers) {
      const h = new Set(headers.map(normalizeHeader));
      return h.has('song name') && h.has('streams') &&
        !h.has('release_date') && !h.has('monthly listeners');
    },
  },
  // Pandora artist-metrics — ARTIST-LEVEL DAILY timeline → daily_snapshots.
  // VERIFIED header: `Date,Streams,Thumbs,Listeners,Station Adds`. Anchor on the
  // Pandora-unique pair `thumbs` + `station adds` (plus `date`) so it cannot
  // collide with the Spotify audience-timeline check (no `thumbs`/`station adds`).
  {
    service: 'pandora',
    format: 'artist-metrics',
    test(headers) {
      const h = new Set(headers.map(normalizeHeader));
      return h.has('date') && h.has('thumbs') && h.has('station adds');
    },
  },
  // Pandora Year — PER-TRACK / PER-RELEASE cumulative → release_metric_points.
  // VERIFIED header: `Track Title,Release Title,Run Time,Lifetime,This year,
  // Last year,Release Date`. Anchor on `track title` + `release title` +
  // `lifetime` (all three unique to this export).
  {
    service: 'pandora',
    format: 'year',
    test(headers) {
      const h = new Set(headers.map(normalizeHeader));
      return h.has('track title') && h.has('release title') && h.has('lifetime');
    },
  },
  // YouTube Studio "Table data.csv" (per-video table) export:
  //   content, video title, video publish time, views, watch time[, subscribers, ...]
  // Anchor on the stable, verified columns `content` (video id) + `video title`.
  // (Metric columns vary by the user's selected view, so they are NOT part of
  // the fingerprint — the parser maps them by header-keyed lookup.)
  {
    service: 'youtube',
    format: 'songs',
    test(headers) {
      const h = new Set(headers.map(normalizeHeader));
      return h.has('content') && h.has('video title');
    },
  },
];

// Hardened shared integer parser — expands 13K/1.2M, EU dot/NBSP grouping,
// etc. (MUS-22 / hardening fix #5): raw Number() truncates or NaNs on exactly
// the grouped-digit shape a real export uses.
const { parseIntField } = require('./parse-number');

function normalizeHeader(h) {
  return String(h).toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * Detect service and format from parsed CSV headers (first row).
 * Returns { service: string|null, format: string|null }.
 */
function detectFromHeaders(headers) {
  for (const fp of HEADER_FINGERPRINTS) {
    if (fp.test(headers)) {
      return { service: fp.service, format: fp.format };
    }
  }
  return { service: null, format: null };
}

/**
 * Refine the format for Spotify songs rows.
 * all-time = listeners === 0 AND saves === 0 in majority of sampled rows.
 * windowed/28-day = listeners and saves populated.
 * Returns 'songs-alltime' or 'songs-28day'.
 */
function refineSpotifySongsFormat(rows) {
  if (!rows || rows.length === 0) return 'songs-alltime';
  const sample = rows.slice(0, Math.min(rows.length, 20));
  // MUS-22: raw `Number(r.listeners)` treats a grouped digit string ('1,234'),
  // an absent column, or any other unparseable cell as NaN — which is never
  // `=== 0`, so such a row can NEVER count toward the all-time sentinel-zero
  // signal, even when the row genuinely carries no real listeners/saves
  // figure. That silently forced the 'songs-28day' classification on files
  // that were actually all-time exports. parseIntField reads grouped digits
  // correctly, and BOTH null (absent/unparseable) and 0 are treated as the
  // all-time signal — an absent column behaves like the sentinel zero it
  // already documents above, not like "clearly a real windowed number".
  const zeroCount = sample.filter(r => {
    const listeners = parseIntField(r.listeners);
    const saves = parseIntField(r.saves);
    return (listeners == null || listeners === 0) && (saves == null || saves === 0);
  }).length;
  return zeroCount / sample.length >= 0.6 ? 'songs-alltime' : 'songs-28day';
}

module.exports = { detectFromHeaders, refineSpotifySongsFormat, normalizeHeader };
