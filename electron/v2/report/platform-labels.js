'use strict';

// Owner-language platform labels for the printed Report (optimize-16 item 53).
//
// The report sections used to carry two small social dicts plus a capitalise-
// the-first-letter fallback, so any key the dict missed printed as a glued
// word — `youtubemusic` became "Youtubemusic". One report-local table now
// covers every platform key the app writes (src/shared/platforms.js's list,
// the streaming services, and the pitching services), matching the renderer's
// own display names (platform-palette.js). Compound keys (`instagram_2`) fold
// to their base for the service name; `reportConnectionLabel` keeps them
// distinct where two connections of one service must not merge.

const { getBasePlatform } = require('../db/helpers/platform');

const REPORT_PLATFORM_LABELS = Object.freeze({
  instagram: 'Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  youtubemusic: 'YouTube Music',
  facebook: 'Facebook',
  twitter: 'X',
  x: 'X',
  threads: 'Threads',
  bluesky: 'Bluesky',
  twitch: 'Twitch',
  soundcloud: 'SoundCloud',
  bandcamp: 'Bandcamp',
  spotify: 'Spotify',
  apple: 'Apple Music',
  applemusic: 'Apple Music',
  amazon: 'Amazon Music',
  amazonmusic: 'Amazon Music',
  pandora: 'Pandora',
  tidal: 'TIDAL',
  deezer: 'Deezer',
  shazam: 'Shazam',
  submithub: 'SubmitHub',
  groover: 'Groover',
  dailyplaylists: 'Daily Playlists',
});

/** Unknown key → words split on `_`/`-`/space, each title-cased. Never glues. */
function _titleCase(key) {
  const words = String(key).split(/[\s_-]+/).filter(Boolean);
  if (!words.length) return 'Service';
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** Service name for a platform key; compound keys fold to their base. */
function reportPlatformLabel(key) {
  if (key == null || key === '') return 'Service';
  const raw = String(key).trim().toLowerCase();
  if (!raw) return 'Service';
  const base = getBasePlatform(raw);
  return REPORT_PLATFORM_LABELS[base] || _titleCase(base);
}

/** Connection name: the service name, plus ` · N` for a compound key so
 *  `instagram` and `instagram_2` stay two distinct lines. */
function reportConnectionLabel(key) {
  const label = reportPlatformLabel(key);
  const m = /_(\d+)$/.exec(String(key == null ? '' : key).trim());
  return m ? `${label} · ${m[1]}` : label;
}

module.exports = { REPORT_PLATFORM_LABELS, reportPlatformLabel, reportConnectionLabel };
