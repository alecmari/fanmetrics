// adapters/curator-identity.js — one curator identity, ranked by acceptances
// (U0-w0-8, 2026-09-24 optimize-16).
//
// WHAT THIS FIXES
//   Daily Playlists stores many curators with a tier suffix on a second line
//   ("Velvet Arcade Music\nStandard"), so the SAME curator was counted as two
//   scorecards wherever a screen grouped pitch rows by the raw curator string.
//   This module is the one place that strips the tier line and derives a
//   canonical identity key, so every consumer (curator rollups, scorecards,
//   digests) that adopts it agrees on who a curator is.
//
//   It also carries the shared ranking rule ("rank by acceptances") and a
//   pure misattribution detector ("this pitch row's song belongs to a
//   different artist in the workspace") so a later wave can render a banner
//   from its output without re-deriving the logic.
//
// SCOPE NOTE: this module does not itself decide which screens use it.
// screens/music/pitching/compute.js computeCuratorRollup (the By-curator
// table + scorecards) runs on it since w0-8; other call sites still on the raw
// curator string are listed in the unit report's "needs from others".
//
// Imports only adapters/title-key.js (itself dependency-free) so any adapter
// or compute module can import it without growing the DAG.
import { trackKey } from './title-key.js';

// ── curator identity ─────────────────────────────────────────────────────────

// A curator display string sometimes carries a tier suffix on its own line,
// e.g. Daily Playlists' "Velvet Arcade Music\nStandard". Only a SECOND LINE is
// ever a tier — the first line is always the curator's real name — so this
// keeps line 1 and drops the rest. Applied to '', null, undefined → ''.
export function canonicalCuratorName(raw) {
  if (raw == null) return '';
  const s = String(raw);
  if (!s.trim()) return '';
  return s.split(/\r?\n/)[0].trim();
}

// Normalise a canonical curator name into a case/punctuation-insensitive
// identity key for grouping. '' / '—' (the adapter's missing-value sentinel)
// both normalise to '' so "no curator recorded" rows group together, the same
// convention compute.js already uses for its composite key.
//
// w0-8 fix round (2026-09-25): SubmitHub stores some curators in SLUG form
// ("tobias-ahlers", "the-engagement-land", "dons-tunes") next to the display
// form ("Tobias Ahlers", "The Engagement Land", "Don's Tunes"). The key folds
// case, drops apostrophes, and turns every other run of non-letter/digit
// characters (hyphens, spaces, emoji, '&') into one space, so both spellings
// of one curator share a key. A name made only of symbols falls back to its
// lowercased canonical form rather than collapsing to '' (which would merge it
// with "no curator recorded").
export function curatorIdentityKey(raw) {
  const name = canonicalCuratorName(raw);
  if (!name || name === '—') return '';
  const folded = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019\u2018`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return folded || name.toLowerCase();
}

// True for SubmitHub's slug spelling of a curator ("tobias-ahlers",
// "sugarcoat-1"): lowercase letters/digits joined by hyphens, no spaces, no
// capitals. Used only to prefer the human spelling for display.
export function isSlugCuratorName(name) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(String(name || ''));
}

// Pick the display spelling for a merged curator from a Map of
// canonical name → row count. Prefers a non-slug spelling; among those, the
// most frequent; ties keep the first seen (Map insertion order).
export function pickCuratorDisplayName(counts) {
  let best = null;
  let bestScore = null;
  for (const [name, count] of counts || []) {
    if (!name) continue;
    const score = [isSlugCuratorName(name) ? 0 : 1, count];
    if (!bestScore || score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
      best = name;
      bestScore = score;
    }
  }
  return best || '';
}

// Canonical grouping key for a playlist URL: drop query/hash (Spotify share
// links carry ?si=…), trailing slash, and case. Same rule as
// adapters/playlists-adapter.js normalizePlaylistUrl (kept local so this
// module stays free of that adapter's IPC state).
export function normalizePlaylistUrlKey(url) {
  if (typeof url !== 'string') return '';
  const s = url.trim();
  if (!s) return '';
  return s.split('#')[0].split('?')[0].replace(/\/+$/, '').toLowerCase();
}

/**
 * playlistIdentityKey(row) -> the one key of a playlist, or null when the row
 * names none (1.9 Plan D Releases WB fix wave). `<platform>|<name or link>|<curator>`:
 * the name comes first, so a row with the playlist's link and a row without
 * it name the same playlist. Awaiting, Pitch next and the Playlists matrix
 * all group and pin by it, so `playlist:<key>:followers` names one playlist.
 */
export function playlistIdentityKey(row) {
  const r = row || {};
  const name = typeof r.playlist === 'string' && r.playlist.trim() !== '' && r.playlist.trim() !== '—'
    ? r.playlist.trim().toLowerCase() : '';
  const url = normalizePlaylistUrlKey(r.playlistUrl);
  if (!name && !url) return null;
  return `${r.platformKey || ''}|${name || url}|${curatorIdentityKey(r.curator)}`;
}

// ── shared date parser ───────────────────────────────────────────────────────
//
// ESM mirror of electron/v2/read-models/_pitch-date.js (renderer has no
// access to electron/ CJS modules — see adapters/title-key.js for the same
// pattern). MUST stay in sync with that file: ISO text and SubmitHub's
// "Oct 03, 2025" style both resolve to the same 'YYYY-MM-DD'; anything else
// (relative phrases like "4 months ago", '', garbage) is honestly undated —
// parsePitchDate returns null rather than guessing an order for it.

const MONTHS = Object.freeze({
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
});
const FULL_MONTHS = Object.freeze(['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december']);

function isoDate(y, m, d) {
  if (!(y >= 1900 && y <= 2999) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function monthNumber(word) {
  const w = String(word || '').toLowerCase().replace(/\.$/, '');
  if (MONTHS[w]) return MONTHS[w];
  const i = FULL_MONTHS.indexOf(w);
  return i >= 0 ? i + 1 : null;
}

// parsePitchDate(value) → 'YYYY-MM-DD' | null. Never throws.
export function parsePitchDate(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;

  let m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));

  // "Oct 03, 2025" · "October 3 2025" · "Sept. 3, 2025"
  m = /^([A-Za-z]{3,9}\.?)\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m) {
    const mo = monthNumber(m[1]);
    return mo ? isoDate(Number(m[3]), mo, Number(m[2])) : null;
  }
  // "3 Oct 2025" · "03 October, 2025"
  m = /^(\d{1,2})\s+([A-Za-z]{3,9}\.?),?\s+(\d{4})$/.exec(s);
  if (m) {
    const mo = monthNumber(m[2]);
    return mo ? isoDate(Number(m[3]), mo, Number(m[1])) : null;
  }
  return null;
}

// Latest of two possibly-mixed-format date strings, compared as PARSED ISO
// dates (never raw string compare — "Oct 06, 2025" > "2026-01-01" lexically,
// which is backwards). Either/both may be unparseable; returns null only when
// neither parses — an honest "date unknown", never a guess.
export function latestPitchDate(a, b) {
  const da = parsePitchDate(a);
  const db = parsePitchDate(b);
  if (da == null) return db;
  if (db == null) return da;
  return da >= db ? da : db;
}

// The one label for a pitch whose stored date is missing or unreadable.
// SubmitHub rows arrive with an empty date_pitched (70 of Elias's 70 on the
// clone DB); the adapter's '—' placeholder read as "no data" rather than
// "we don't know when this was sent". Never replaced by a guessed date.
export const PITCH_DATE_UNKNOWN_LABEL = 'Date unknown';

// 'YYYY-MM-DD' for a parseable pitch date, else PITCH_DATE_UNKNOWN_LABEL.
export function pitchDateLabel(value) {
  return parsePitchDate(value) || PITCH_DATE_UNKNOWN_LABEL;
}

// ── pitches dataset clock ────────────────────────────────────────────────────
//
// w0-8 repair round (2026-09-25 optimize-16, r8-curators MUST-FIX 2) — the
// pitching screen's 7d/28d/90d windows (compute.js filterRows) and "pending
// Nd" ages (compute.js pitchAgeDays) compared every pitch to the WALL CLOCK
// (`new Date()`). A window or an age must be measured from a fixed point the
// DATA actually reached, never from whatever instant the renderer happens to
// run: the same pitch read a different age depending on when the screen was
// opened, and every window on a stale dataset silently came back empty.
//
// The clock is THE NEWEST PITCH CAPTURE FOR THIS ARTIST (second repair round,
// 2026-09-25 w0r — the verifier showed the first cut used the newest
// date_pitched, which stops moving when pitching stops while captures go on):
//   1. `captureTimes` — the per-platform pitch capture timestamps the
//      playlisting read model already returns for this artist
//      (platformBreakdown[].capturedAt: the latest Groover band-stats,
//      SubmitHub artist-stats, Daily Playlists dashboard import and Amazon
//      pitch captures). Clone DB: Elias → 2026-07-16 (Daily Playlists import
//      2026-07-16T15:49:41Z, the same instant as his newest
//      pitch_status_events row), Delia → 2026-07-13 (Groover).
//   2. the rows' own dates (datePitched and dateResolved): a capture must
//      have seen a pitch or a resolution to store its date, so the newest one
//      is a floor for the capture clock. It also keeps an age from going
//      negative when a manually logged pitch is dated after the last capture.
// asOf = the newest of both. basis says which one set it:
//   'capture' — a capture timestamp (a row date equal to it is a tie → capture)
//   'records' — only row dates were available, or one was newer
//   null      — nothing readable at all: no clock, and callers say so.
// Timestamps are read as UTC calendar days (the one dataset clock is UTC —
// adapters/_shared/dataset-clock.js). Pure: no wall-clock read, no mutation.

// The newest calendar day among capture timestamps (ISO instants or dates).
export function newestPitchCapture(captureTimes) {
  let best = null;
  for (const t of Array.isArray(captureTimes) ? captureTimes : []) {
    const d = parsePitchDate(t);
    if (d != null && (best == null || d > best)) best = d;
  }
  return best;
}

// The capture timestamps inside a playlisting read-model platformBreakdown
// (raw: `capturedAt` on each entry; a mapped entry may carry it on `stats`).
// Ghost entries and entries without a timestamp contribute nothing.
export function pitchCaptureTimes(platformBreakdown) {
  const out = [];
  for (const p of Array.isArray(platformBreakdown) ? platformBreakdown : []) {
    if (!p || p.isGhost) continue;
    if (p.capturedAt) out.push(p.capturedAt);
    else if (p.stats && p.stats.capturedAt) out.push(p.stats.capturedAt);
  }
  return out;
}

// { asOf, basis, newestCapture, newestRecord } — see the section header.
export function pitchesClockInfo(rows, { captureTimes } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  let newestRecord = null;
  for (const r of list) {
    if (!r) continue;
    const d = latestPitchDate(r.datePitched, r.dateResolved);
    if (d != null && (newestRecord == null || d > newestRecord)) newestRecord = d;
  }
  const newestCapture = newestPitchCapture(captureTimes);
  let asOf = null;
  let basis = null;
  if (newestCapture != null && (newestRecord == null || newestCapture >= newestRecord)) {
    asOf = newestCapture; basis = 'capture';
  } else if (newestRecord != null) {
    asOf = newestRecord; basis = 'records';
  }
  return { asOf, basis, newestCapture, newestRecord };
}

// The clock date alone ('YYYY-MM-DD' | null). Same rule as pitchesClockInfo.
export function pitchesDatasetClock(rows, opts) {
  return pitchesClockInfo(rows, opts).asOf;
}

// How a note names the clock: "the newest pitch capture" / "the newest pitch
// date on file". '' for an unknown basis.
export function pitchesClockBasisLabel(basis) {
  if (basis === 'capture') return 'the newest pitch capture';
  if (basis === 'records') return 'the newest pitch date on file';
  return '';
}

function utcMs(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

// Whole calendar days from `fromIso` to `toIso` (either may be any string
// parsePitchDate accepts). UTC arithmetic on the two already-anchored
// calendar-date strings — no timezone conversion applies because neither
// value is an instant, just a day. `null` when either side won't parse
// (honest "cannot measure", never a guessed 0).
export function daysBetweenIso(fromIso, toIso) {
  const a = parsePitchDate(fromIso);
  const b = parsePitchDate(toIso);
  if (a == null || b == null) return null;
  return Math.round((utcMs(b) - utcMs(a)) / 86400000);
}

// `iso` shifted by `n` whole calendar days (may be negative), UTC. `null`
// when `iso` won't parse or `n` isn't finite.
export function addDaysIso(iso, n) {
  const a = parsePitchDate(iso);
  if (a == null || !Number.isFinite(Number(n))) return null;
  const ms = utcMs(a) + Math.trunc(Number(n)) * 86400000;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

// ── ranking ───────────────────────────────────────────────────────────────────
//
// One ranking rule for "who is this curator to us": most acceptances first,
// then the largest playlist/follower figure they've placed a song on, then
// most recent interaction. Operates on rollup-shaped entries (whatever the
// caller's grouping produced) as long as they carry `accepted`,
// `playlistSaves` (nullable) and `lastInteraction` (nullable 'YYYY-MM-DD' or
// parseable text — this function parses it itself so callers don't have to
// pre-normalise). Does not mutate input; returns a new sorted array.
//
// The follower figure is `largestPlacedSaves` (the largest saves figure on an
// ACCEPTED row — "largest playlist placed") when the entry carries that field,
// else `playlistSaves`. Absent figures rank below every real figure (never
// read as 0 followers — they sort after a real 0 too).
function rankSaves(e) {
  const v = Object.prototype.hasOwnProperty.call(e, 'largestPlacedSaves') ? e.largestPlacedSaves : e.playlistSaves;
  return v != null && Number.isFinite(Number(v)) ? Number(v) : -1;
}

export function rankCuratorsByAcceptance(entries) {
  const list = Array.isArray(entries) ? entries.slice() : [];
  list.sort((a, b) => {
    const acceptedA = Number(a.accepted) || 0;
    const acceptedB = Number(b.accepted) || 0;
    if (acceptedA !== acceptedB) return acceptedB - acceptedA;

    const savesA = rankSaves(a);
    const savesB = rankSaves(b);
    if (savesA !== savesB) return savesB - savesA;

    const dateA = parsePitchDate(a.lastInteraction) || '';
    const dateB = parsePitchDate(b.lastInteraction) || '';
    if (dateA !== dateB) return dateA < dateB ? 1 : -1;

    return String(a.curator || '').localeCompare(String(b.curator || ''));
  });
  return list;
}

// ── misattribution detection ────────────────────────────────────────────────
//
// A pitch row is a candidate misattribution when its canonical track key
// matches a song in ANOTHER workspace artist's catalog and does NOT match
// anything in this artist's own catalog. Rows with no recorded track
// (trackKey === '' or absent) are never flagged — there is nothing to match
// honestly, and a missing track is not evidence of misattribution.
//
// Pure — takes the caller's catalogs rather than reading storage, so it has
// no IPC/DB dependency and can be unit tested directly. The caller (an
// adapter with access to other accounts' releases) is expected to build:
//   ownTrackKeys : Set<string> | Iterable<string>  — this artist's own catalog
//   otherCatalog : Map<string, { artistId, artistName }> — trackKey → owner,
//                  for every OTHER artist's release in the workspace.
export function flagMisattributedRows(rows, { ownTrackKeys, otherCatalog } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const own = ownTrackKeys instanceof Set ? ownTrackKeys : new Set(ownTrackKeys || []);
  const other = otherCatalog instanceof Map ? otherCatalog : new Map(Object.entries(otherCatalog || {}));

  const flagged = [];
  for (const r of list) {
    const tk = r && r.trackKey;
    if (!tk) continue; // no recorded track — honestly nothing to check
    if (own.has(tk)) continue; // matches this artist's own catalog — fine
    const match = other.get(tk);
    if (!match) continue; // matches no one's catalog — not evidence either way
    flagged.push({
      row: r,
      matchedArtistId: match.artistId || null,
      matchedArtistName: match.artistName || null,
    });
  }
  return flagged;
}

// Roll flagged rows up into one line per (matched artist, track) for a
// banner: "3 pitches look like Elias Thorne's "Middle of Nowhere"". Returns []
// when nothing is flagged (caller renders no banner).
export function summarizeMisattribution(flagged) {
  const list = Array.isArray(flagged) ? flagged : [];
  const groups = new Map(); // `${artistId}||${trackKey}` → { artistName, track, count, rowIds }
  for (const f of list) {
    const artistId = f.matchedArtistId || '';
    const trackKey = (f.row && f.row.trackKey) || '';
    const key = `${artistId}||${trackKey}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        matchedArtistId: f.matchedArtistId || null,
        matchedArtistName: f.matchedArtistName || 'another artist',
        track: (f.row && f.row.track) || '',
        count: 0,
        rowIds: [],
      };
      groups.set(key, g);
    }
    g.count++;
    if (f.row && f.row.id != null) g.rowIds.push(f.row.id);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

// Build the two catalog inputs flagMisattributedRows needs from plain release
// lists (the shape window.api.v2.discography.load(artistId) returns in
// `releases`: objects with a `title`). Titles are keyed with the SAME
// trackKey() the pitching adapter puts on every row, so "Middle of Nowhere -
// Single" style variants only match when trackKey says they are one song.
//   ownReleases  : Array<{ title }>                      — this artist
//   otherArtists : Array<{ id, name, releases: Array<{ title }> }> — the rest
// A title owned by BOTH this artist and another is in ownTrackKeys, so it is
// never flagged (a shared or covered song is not evidence of a wrong desk).
// When two OTHER artists share a title, the first listed keeps it — the
// banner names one artist, and the owner confirms before anything moves.
export function buildAttributionCatalog({ ownReleases, otherArtists } = {}) {
  const ownTrackKeys = new Set();
  for (const r of Array.isArray(ownReleases) ? ownReleases : []) {
    const k = trackKey(r && r.title);
    if (k) ownTrackKeys.add(k);
  }
  const otherCatalog = new Map();
  for (const a of Array.isArray(otherArtists) ? otherArtists : []) {
    if (!a) continue;
    for (const r of Array.isArray(a.releases) ? a.releases : []) {
      const k = trackKey(r && r.title);
      if (!k || ownTrackKeys.has(k) || otherCatalog.has(k)) continue;
      otherCatalog.set(k, { artistId: a.id || null, artistName: a.name || null });
    }
  }
  return { ownTrackKeys, otherCatalog };
}

// One banner line for a summarizeMisattribution group:
//   3 pitches look like Elias Thorne's “Middle of Nowhere”
export function describeMisattribution(group) {
  if (!group) return '';
  const n = Number(group.count) || 0;
  const who = group.matchedArtistName || 'another artist';
  const noun = n === 1 ? 'pitch looks' : 'pitches look';
  const track = group.track ? ` \u201c${group.track}\u201d` : ' song';
  return `${n} ${noun} like ${who}\u2019s${track}`;
}

// ── misattribution: the view-model block ────────────────────────────────────
//
// w0-8 repair round (2026-09-25 optimize-16 w0r, r8-curators MUST-FIX 3) —
// the pitching view-model carries this block as `vm.misattribution` so Wave 2
// can render the banner and per-row flags without re-deriving anything:
//   {
//     status:     'checked' | 'unchecked'
//     reason:     string|null     // why it is unchecked ('no-catalog-reader',
//                                 // 'no-other-artists', 'catalog-read-failed')
//     checkedArtists: number|null // other workspace artists whose releases were compared
//     count:      number          // flagged rows (0 when unchecked — read status first)
//     flaggedIds: Array<id>
//     groups:     Array<{ matchedArtistId, matchedArtistName, track, count, rowIds, text }>
//     byRowId:    { [id]: { matchedArtistId, matchedArtistName, track } }
//   }
// 'unchecked' is never the same as "nothing flagged": a banner reads status
// before count (absent ≠ 0). Nothing here moves or hides a row.
export function misattributionModel(rows, catalog, { checkedArtists = null } = {}) {
  const flagged = flagMisattributedRows(rows, catalog || {});
  const groups = summarizeMisattribution(flagged).map((g) => ({ ...g, text: describeMisattribution(g) }));
  const byRowId = {};
  for (const f of flagged) {
    if (!f.row || f.row.id == null) continue;
    byRowId[f.row.id] = {
      matchedArtistId: f.matchedArtistId,
      matchedArtistName: f.matchedArtistName,
      track: f.row.track || '',
    };
  }
  return {
    status: 'checked',
    reason: null,
    checkedArtists,                 // null when the caller did not say
    count: flagged.length,
    flaggedIds: flagged.map((f) => f.row.id),
    groups,
    byRowId,
  };
}

// ── release titles for the check: read once per workspace snapshot ───────────
//
// 2026-09-25 optimize-16 w0i (r8 verifier, performance). The check used to
// await a FULL window.api.v2.discography.load for this artist and every other
// workspace artist on EVERY pitching read — ~41–52 ms each in the main
// process on the clone DB, so ~100 ms of serial main-process work per visit
// for two artists, growing with the roster. It only ever needs release TITLES.
//
// cachedReleaseReader(readDiscography, snapshotKey) wraps the reader so each
// artist's titles are read at most once per `snapshotKey` — the caller passes
// the workspace roster array it already holds (state.workspace.artists). That
// array is replaced by app.js refreshWorkspace() at every capture/scrape
// boundary and on artist add/edit/remove, so a new capture set means a fresh
// read; an artist switch or a pitch edit reuses the titles. Only titles are
// kept (never the whole discography VM). A failed or malformed read is NOT
// cached — the next pitching read retries it — and settles to null so the
// check reports 'unchecked' rather than a false 0. No key (non-object) → a
// per-call memo only. Known limit: a CSV import that adds a release is picked
// up at the next workspace refresh, not mid-snapshot.
const _releaseTitleSnapshots = new WeakMap(); // snapshotKey → Map<artistId, Promise<{releases}|null>>

// One catalog entry as the cached reader keeps it (w2b1 u25). Strings only,
// never a coerced date: an unreadable date stays null.
function _catalogEntry(r) {
  const s = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const day = (v) => { const t = s(v); const m = t ? /^(\d{4}-\d{2}-\d{2})/.exec(t) : null; return m ? m[1] : null; };
  const members = r && Array.isArray(r.members) ? r.members : [];
  return {
    title: r && typeof r.title === 'string' ? r.title : null,
    id: r ? s(r.id) : null,
    releaseDate: r ? day(r.releaseDate) : null,
    releaseType: r ? s(r.releaseType) : null,
    members: members.map((m) => ({ id: m ? s(m.id) : null, title: m ? s(m.title) : null })).filter((m) => m.title),
  };
}

export function cachedReleaseReader(readDiscography, snapshotKey) {
  if (typeof readDiscography !== 'function') return null;
  let byArtist;
  if (snapshotKey && typeof snapshotKey === 'object') {
    byArtist = _releaseTitleSnapshots.get(snapshotKey);
    if (!byArtist) { byArtist = new Map(); _releaseTitleSnapshots.set(snapshotKey, byArtist); }
  } else {
    byArtist = new Map();
  }
  // This reader's own memo: within ONE pitching read a failed read stays
  // failed (no immediate re-read); only the snapshot cache forgets it.
  const local = new Map();
  return (artistId) => {
    const k = String(artistId);
    if (local.has(k)) return local.get(k);
    let p = byArtist.get(k);
    if (!p) {
      p = Promise.resolve()
        .then(() => readDiscography(artistId))
        .then((res) => {
          if (!res || !Array.isArray(res.releases)) { byArtist.delete(k); return null; }
          // 2026-09-25 optimize-16 w2b1 (u25): the Pitching and Playlists
          // screens read the SAME cached catalog for the next release ("Pitch
          // next for Blue Skies"), release-date column order and album labels,
          // so the snapshot keeps id, date, type and album members beside the
          // title. The misattribution check still reads `title` only.
          return { releases: res.releases.map(_catalogEntry) };
        }, () => { byArtist.delete(k); return null; });
      byArtist.set(k, p);
    }
    local.set(k, p);
    return p;
  };
}

export function uncheckedMisattribution(reason) {
  return { status: 'unchecked', reason: reason || null, checkedArtists: 0, count: 0, flaggedIds: [], groups: [], byRowId: {} };
}

// Build vm.misattribution for one artist's mapped pitch rows. The caller (the
// pitching adapter) injects the release reader — `loadReleases(accountId)`
// resolving to `{ releases: [{ title }] }`, i.e. window.api.v2.discography.load,
// a local database read that adds no collection — so this module keeps no
// window/IPC dependency and is unit-testable.
//   accountId        : this artist
//   submissions      : this artist's mapped rows (id, track, trackKey)
//   workspaceArtists : [{ id, name }] — every artist in the workspace
//   loadReleases     : (accountId) => Promise<{ releases }>
// Never throws: any failure returns an 'unchecked' block with its reason.
export async function loadPitchMisattribution({ accountId, submissions, workspaceArtists, loadReleases } = {}) {
  if (typeof loadReleases !== 'function') return uncheckedMisattribution('no-catalog-reader');
  const others = (Array.isArray(workspaceArtists) ? workspaceArtists : [])
    .filter((a) => a && a.id != null && a.id !== accountId);
  if (!others.length) return uncheckedMisattribution('no-other-artists');
  try {
    const own = await loadReleases(accountId);
    if (!own || !Array.isArray(own.releases)) return uncheckedMisattribution('catalog-read-failed');
    const otherArtists = await Promise.all(others.map(async (a) => {
      const res = await Promise.resolve(loadReleases(a.id)).catch(() => null);
      return { id: a.id, name: a.name || a.displayName || null, releases: res && Array.isArray(res.releases) ? res.releases : null };
    }));
    const read = otherArtists.filter((a) => a.releases);
    if (!read.length) return uncheckedMisattribution('catalog-read-failed');
    const catalog = buildAttributionCatalog({ ownReleases: own.releases, otherArtists: read });
    return misattributionModel(submissions, catalog, { checkedArtists: read.length });
  } catch (_) {
    return uncheckedMisattribution('catalog-read-failed');
  }
}
