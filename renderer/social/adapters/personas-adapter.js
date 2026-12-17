import { getPlatformMeta, platformAccountLabel, formatFullNumber } from '../lib.js';
import { APPROX, THIN } from '../lib/passport-format.js';

// Personas adapter — thin wrapper over window.api.v2.personas.*.
//
// Personas are a SOCIAL-ONLY layer over compound platform accounts. The persona
// filter ("All personas" = artist total = personaId null) is threaded into the
// social adapters (dashboard/trends/calendar/posts) only — never discography.
//
// Read model returns:
//   { personas: [{ id, name, isPrimary, platformCount, followers,
//                  platforms:[{ platformKey, basePlatform, username,
//                               followers, followersSource }] }] }

// Follower count → display string. Honest em-dash when the read model reports
// null (no snapshot yet); a genuine 0 renders as "0", never an em-dash. D-50:
// the numeric formatting delegates to lib.js's formatFullNumber so persona
// follower figures use the exact same locale/grouping as the dashboard platform
// cards (no divergent local toLocaleString copy).
// FU-IMPORT import2: `approx` (read model) = a rounded K/M imported figure, or a
// total with one in it → marked `≈ 12,700`, never printed as exact.
function _followersDisplay(followers, approx = false) {
  if (followers == null) return '—';
  return (approx ? APPROX + THIN : '') + formatFullNumber(followers);
}

function mapPlatform(p) {
  const meta = getPlatformMeta(p.basePlatform || p.platformKey);
  const followers = p.followers != null ? Number(p.followers) : null;
  return {
    platformKey: p.platformKey,
    basePlatform: p.basePlatform || String(p.platformKey || '').replace(/_\d+$/, ''),
    username: p.username || '',
    hue: meta.hue,
    label: platformAccountLabel({
      platformKey: p.platformKey,
      basePlatform: p.basePlatform,
      username: p.username,
    }),
    // Latest-snapshot follower count + provenance ('manual'|graph|dom…). null
    // followers → em-dash; followersSource null = legacy/unknown (no badge).
    followers,
    followersDisplay: _followersDisplay(followers, p.approx === true),
    approx: p.approx === true,
    followersSource: p.followersSource || null,
  };
}

// PX-agency-29 / PX-edge-20 / PX-mid-8 — a persona's roll-up was printed bare as
// "N followers", and on any persona containing Spotify that is FALSE: Spotify's
// figure is MONTHLY LISTENERS, a different quantity, and the sum is neither one
// nor the other. Measured on agency: "6 accounts · 33,599,072 followers", where
// the same 33,599,072 is "reach" on Roster and "TOTAL REACH" on Export — three
// names for one number — while a DIFFERENT number, 27,461,208, is the actual
// follower-only total on Timeline and Today. The 6,137,864 gap between them is
// exactly Spotify's monthly listeners.
//
// The composition is derivable right here, from the same `platforms` array the
// sum is built from, so the view never has to guess: `reachMembers` are the
// platforms that actually CONTRIBUTED a figure (a platform with no snapshot
// contributed nothing and is not listed, so the note can never drift from the
// number), and `poolsListeners` says whether any contributor reports monthly
// listeners rather than followers.
//
// STREAMING_BASES mirrors adapters/data-adapter.js:54 and compare-ref.js:37 by
// hand, per the house rule that adapters import only lib.js. compare-ref.js's own
// header records the same duplication and asks for one backend source; this is a
// third leg of that set, not a new convention.
const STREAMING_BASES = new Set(['spotify', 'apple', 'applemusic', 'amazon', 'pandora', 'youtube', 'youtubemusic', 'soundcloud']);

function mapPersona(p) {
  const followers = p.followers != null ? Number(p.followers) : null;
  const platforms = Array.isArray(p.platforms) ? p.platforms.map(mapPlatform) : [];
  const contributors = platforms.filter((pl) => pl.followers != null && Number.isFinite(pl.followers));
  const reachMembers = contributors
    .map((pl) => getPlatformMeta(pl.basePlatform || pl.platformKey).name)
    .filter((n, i, arr) => n && arr.indexOf(n) === i)
    .sort();
  const poolsListeners = contributors.some((pl) => STREAMING_BASES.has(pl.basePlatform));
  // 2026-10-01 personas redesign (critic P1): streaming counts for the WHOLE
  // artist, never one persona — even when an older assignment stored it
  // inside one. The Settings view draws a persona from its SOCIAL accounts
  // only (`socialPlatforms` + the social figure below) and lists the
  // streaming ones (`wholePlatforms`) on the artist's whole-artist line. The
  // stored assignment and every field above are unchanged.
  const socialPlatforms = platforms.filter((pl) => !isArtistLevelPlatform(pl.basePlatform || pl.platformKey));
  const wholePlatforms = platforms.filter((pl) => isArtistLevelPlatform(pl.basePlatform || pl.platformKey));
  const socialContrib = socialPlatforms.filter((pl) => pl.followers != null && Number.isFinite(pl.followers));
  const socialFollowers = socialContrib.length
    ? socialContrib.reduce((s, pl) => s + pl.followers, 0)
    : null;
  const socialApprox = socialContrib.some((pl) => pl.approx === true);
  return {
    id: p.id,
    name: p.name || 'Untitled persona',
    isPrimary: p.isPrimary === true,
    platformCount: Number(p.platformCount || 0),
    // Persona-level follower total (sum across its platforms' latest snapshots).
    // Em-dash when no platform has a snapshot.
    followers,
    followersDisplay: _followersDisplay(followers, p.approx === true),
    approx: p.approx === true,
    // Which platforms the total is pooled FROM, and whether that pool mixes
    // followers with monthly listeners. Consumed by settings/personas.js to pick
    // the label and print the disclosure.
    reachMembers,
    poolsListeners,
    platforms,
    socialPlatforms,
    wholePlatforms,
    socialFollowers,
    socialFollowersDisplay: _followersDisplay(socialFollowers, socialApprox),
    socialReachMembers: socialContrib
      .map((pl) => getPlatformMeta(pl.basePlatform || pl.platformKey).name)
      .filter((n, i, arr) => n && arr.indexOf(n) === i)
      .sort(),
    socialPoolsListeners: socialContrib.some((pl) => STREAMING_BASES.has(pl.basePlatform)),
  };
}

// Returns { personas: [...] } shaped for views, or { personas: [] } on failure.
export async function loadPersonasVM(accountId) {
  if (!accountId) return { personas: [] };
  if (!window.api?.v2?.personas?.list) return { personas: [] };
  try {
    const raw = await window.api.v2.personas.list(accountId);
    const list = Array.isArray(raw?.personas) ? raw.personas : [];
    // 2026-10-01 personas redesign: enabled accounts in NO persona. `null` (not
    // []) when the read model did not say — an older main process, or the
    // no-DB EMPTY — so the view never claims "every account is grouped" on
    // an absent answer.
    const unassigned = Array.isArray(raw?.unassigned) ? raw.unassigned.map(mapPlatform) : null;
    return { personas: list.map(mapPersona), unassigned };
  } catch (_) {
    return { personas: [] };
  }
}

// Streaming services count for the WHOLE artist, never one persona (the
// persona filter is social-only). An unassigned streaming account is therefore
// not a gap to fix; the view shows it as artist-level instead.
const ARTIST_LEVEL_BASES = new Set(['spotify', 'apple', 'applemusic', 'amazon', 'pandora', 'youtubemusic', 'deezer', 'tidal']);
export function isArtistLevelPlatform(basePlatform) {
  return ARTIST_LEVEL_BASES.has(String(basePlatform || '').replace(/_\d+$/, ''));
}

// Every artist's personas VM, keyed by artist id, for Settings › Artists'
// one-card-per-artist Personas panel. One personas.list read per artist (the
// same read the single-artist path makes); a failed read leaves that artist
// out rather than drawing an empty roster for it.
export async function loadPersonasByArtist(artistIds) {
  const ids = Array.isArray(artistIds) ? artistIds.filter(Boolean) : [];
  const pairs = await Promise.all(ids.map(async (id) => {
    if (!window.api?.v2?.personas?.list) return [id, null];
    try {
      const raw = await window.api.v2.personas.list(id);
      if (!raw || !Array.isArray(raw.personas)) return [id, null];
      return [id, {
        personas: raw.personas.map(mapPersona),
        unassigned: Array.isArray(raw.unassigned) ? raw.unassigned.map(mapPlatform) : null,
      }];
    } catch (_) {
      return [id, null];
    }
  }));
  const out = {};
  for (const [id, vm] of pairs) if (vm) out[id] = vm;
  return out;
}

// Persona OPTIONS for the cross-view selector. Always prepends "All personas"
// (value null) as the artist-total default. Zero-platform personas are HIDDEN
// from the selector — selecting one can only scope to an empty set (no data), so
// it is a dead row. The "no platforms assigned" state is explained by the scope
// banner instead. (Supersedes the NAV-2 "Name · no platforms" selector entry.)
export async function loadPersonaOptions(accountId) {
  const { personas } = await loadPersonasVM(accountId);
  return [
    { value: null, label: 'All personas', platformCount: null, empty: false },
    ...personas
      .filter((p) => Number(p.platformCount || 0) > 0)
      .map((p) => ({
        value: p.id,
        label: p.name,
        platformCount: Number(p.platformCount || 0),
        empty: false,
      })),
  ];
}

export async function createPersona(accountId, name, isPrimary = false) {
  return window.api.v2.personas.create(accountId, { name, isPrimary });
}

export async function updatePersona(accountId, personaId, patch) {
  return window.api.v2.personas.update(accountId, personaId, patch);
}

export async function deletePersona(accountId, personaId) {
  return window.api.v2.personas.delete(accountId, personaId);
}

export async function assignPlatformToPersona(accountId, payload) {
  return window.api.v2.personas.assignPlatform(accountId, payload);
}
