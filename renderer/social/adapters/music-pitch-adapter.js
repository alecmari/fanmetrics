// adapters/music-pitch-adapter.js — the Music ▸ PITCHING MODE view-model
// (port unit U-42).
//
// Contract: MUSIC-CATALOG-REFINED.html:502-582 (`renderPitching`) and
// :584-615 (`renderPitchRight`).
//
// WHAT THIS MODULE IS. A PURE transform — no IPC of its own — over two things
// screens/music/handlers.js has already loaded:
//   1. the playlisting VM (screens/music/pitching/adapter.js's
//      loadPlaylistingVM → window.api.v2.playlisting.load(accountId)), whose
//      `submissions` rows carry curator / playlist / playlistUrl /
//      playlistSaves / platformKey / status / pitchType / track / trackKey /
//      datePitched / dateResolved / feedback / creditsNum / listenRaw;
//   2. the RELEASE the pitching mode is scoped to — the artifact's `r`.
// A second `playlisting.load` round trip on every mode switch would be a real
// cost for zero new information, which is why this file has no `await` at all.
//
// ── RELEASE SCOPING — the one join, stated plainly (recorded deviation D-U42-1)
// The artifact keys its demo `PITCH` map BY RELEASE ID and flatMaps an album's
// member ids (`subsFor`). The real read model has NO release id on a pitch
// submission — `pitch_submissions` carries a free-text `track_title` and
// nothing else that points at a release. The join therefore runs on the
// product's OWN canonical song key (adapters/title-key.js's `trackKey`), which
// is the same key screens/music/pitching/adapter.js already uses to bucket
// submissions by song (`buildTrackOptions`) and the same key compute.js groups
// on. It is a REUSE of an existing product mechanism, not the artifact's banned
// client-side ISRC `buildAlbums()` trick.
// Its limit is honest and named: a submission whose captured track title does
// not canonicalise to this release's title (or, for a group, to one of its
// member titles) does not appear under this release. The real fix is a
// release_id on the submission row — logged as a contract question, not
// papered over here.
//
// ── L2, restated for the two places this file could have lied ───────────────
//  * CREDITS. The artifact hardcodes `creditsOf = svc==='dailyplaylists' ? 1
//    : (credits ?? 0)` — one credit per DailyPlaylists submission whether or
//    not the row says so, and a silent 0 for an uncaptured cost. This port
//    reads each row's OWN captured `creditsNum` on EVERY lane and treats null
//    as UNKNOWN everywhere: the slot prints `?` when nothing is known and a
//    trailing `+` when some of it is. Never a 0 standing in for unknown.
//    RECORDED DEVIATION D-U42-2 (same class of correctness fix U-40 made for
//    the artifact's hardcoded stale list).
//  * ACCEPT RATE. Absent — not `0%` — whenever the denominator
//    (accepted + rejected) is zero. That is the artifact's own rule and it is
//    kept verbatim.
//
// ── RUL-05 ──────────────────────────────────────────────────────────────────
// `curatorEmail` exists on the mapped row (pitching/adapter.js maps it) and is
// DELIBERATELY NOT CARRIED into this VM at all, so the pitching views cannot
// render it even by accident. See pitch-right.js's own note.

import { trackKey } from './title-key.js';
import { getPlatformMeta } from '../lib.js';
import { finiteNum } from '../lib/typed-null.js';
import { daysBetween } from './_shared/dataset-clock.js';

/** Rows per page in the submissions table (contract: PITCH_PAGE = 10). */
export const PITCH_PAGE = 10;

/** The three lanes the contract draws, in its own order, plus ALL. */
export const PITCH_LANES = Object.freeze(['dailyplaylists', 'submithub', 'groover']);

/** The credit UNIT each lane is denominated in (contract :512-514). */
const LANE_UNIT = Object.freeze({
  dailyplaylists: 'credits',
  submithub: 'credits',
  groover: 'Grooviz',
});

// The pitch services' display names. The contract carries its own PITCH_NAMES
// map (:490); this product already has one (screens/music/pitching/compute.js's
// playlistPlatformName) and its wording wins where the two differ ("Daily
// Playlists", not "DailyPlaylists") — one name per platform per screen, or the
// lane chip and the empty state below it would disagree about what the same
// service is called. RECORDED DEVIATION D-U42-4.
// The three strings are restated here rather than imported from that module: an
// adapter importing a screen would invert the layering the house rules set.
const PITCH_NAMES = Object.freeze({
  submithub: 'SubmitHub',
  groover: 'Groover',
  dailyplaylists: 'Daily Playlists',
});

/** pitchPlatformName(key) — never a raw platform key in user-facing copy. */
export function pitchPlatformName(key) {
  const base = String(key || '').replace(/_\d+$/, '');
  if (!base) return '';
  return PITCH_NAMES[base] || getPlatformMeta(base).name;
}

/** The four status chip classes the contract styles (`.st-*`, :211-214). */
export const PITCH_STATUS_CLASSES = Object.freeze(['accepted', 'pending', 'rejected', 'refunded']);

const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);

// The mapped playlisting row uses the literal '—' for an absent date/name (its
// own display convention). Absence must not be mistaken for a value here, so
// every read of those fields goes through one of these two guards.
function _text(value) {
  const s = value == null ? '' : String(value).trim();
  return (!s || s === '—') ? null : s;
}

function _iso(value) {
  const s = _text(value);
  return (s && /^\d{4}-\d{2}-\d{2}/.test(s)) ? s.slice(0, 10) : null;
}

/**
 * pitchShortDate(iso) → 'MM/DD', the submissions table's own date form
 * (contract :558 `s.pitched.slice(5).replace('-','/')`). null in → null out.
 */
export function pitchShortDate(iso) {
  const d = _iso(iso);
  return d ? d.slice(5).replace('-', '/') : null;
}

/**
 * pitchLongDate(iso) → 'Jul 10, 25' (contract `fmtDate`, :500). Built from the
 * ISO parts rather than `new Date(iso).toLocaleDateString()` so a date never
 * shifts by a day in a west-of-UTC timezone — the artifact's own
 * `new Date(d+'T00:00:00')` workaround exists for exactly that reason.
 */
export function pitchLongDate(iso) {
  const d = _iso(iso);
  if (!d) return null;
  const m = Number(d.slice(5, 7));
  const day = Number(d.slice(8, 10));
  if (!(m >= 1 && m <= 12) || !(day >= 1 && day <= 31)) return null;
  return `${MONTHS[m - 1]} ${day}, ${d.slice(2, 4)}`;
}

/**
 * pitchAcceptRate(accepted, rejected) → integer percent, or NULL when the
 * denominator is zero.
 *
 * ACCEPTANCE (a): null is the whole point. A release with only pending
 * submissions has an UNKNOWN accept rate, and `0%` would state that every
 * decided pitch was refused — a claim the data does not make.
 */
export function pitchAcceptRate(accepted, rejected) {
  const a = finiteNum(accepted);
  const r = finiteNum(rejected);
  if (a === null || r === null) return null;
  const denom = a + r;
  if (denom <= 0) return null;
  return Math.round((100 * a) / denom);
}

/**
 * creditSlot(rows, platformKey) → { platformKey, unit, sum, unknown, display }.
 *
 * `sum` is the total of the CAPTURED costs; `unknown` is true when at least one
 * row on this lane has no captured cost. The display form is the contract's
 * own (:517): `?` when nothing at all is known, otherwise the sum with a
 * trailing `+` while anything is still uncaptured.
 */
export function creditSlot(rows, platformKey) {
  let sum = 0;
  let known = 0;
  let unknown = false;
  for (const row of rows) {
    const c = finiteNum(row.creditsNum);
    if (c === null) { unknown = true; continue; }
    sum += c;
    known += 1;
  }
  const display = (known === 0) ? '?' : `${sum}${unknown ? '+' : ''}`;
  return {
    platformKey,
    unit: LANE_UNIT[platformKey] || 'credits',
    sum: known === 0 ? null : sum,
    unknown,
    display,
  };
}

// The set of canonical song keys that belong to this release: its own title,
// plus every member title when it is a group (the artifact's `memberSet`
// flatMap, expressed over the key the product already groups songs on).
function _releaseKeys(release) {
  const keys = new Set();
  const add = (title) => {
    const k = trackKey(title || '');
    if (k) keys.add(k);
  };
  add(release && release.title);
  const members = (release && Array.isArray(release.members)) ? release.members : [];
  for (const m of members) add(m && m.title);
  return keys;
}

// A submission is a COLLECTOR GAP when it exists but its details were never
// captured: pending, with neither a playlist nor a curator on file. That is
// exactly the shape the artifact flags (`"pl":null,"cur":null,"st":"pending",
// "gap":true`), and the count is real data — never a placeholder.
function _isGap(row) {
  return row.statusKey === 'pending' && !_text(row.playlist) && !_text(row.curator);
}

function _statusClass(statusKey) {
  return PITCH_STATUS_CLASSES.includes(statusKey) ? statusKey : 'other';
}

// The table row. `index` is the artifact's own `data-pi` — an index into the
// CURRENT (lane-filtered) list, which is what its selection model addresses.
function _tableRow(row, index, selectedIndex) {
  return {
    index,
    id: row.id,
    platformKey: row.platformKey || '',
    platformName: row.platformName || pitchPlatformName(row.platformKey),
    // Contract :556 — `s.pl || s.cur || '—'`: the playlist, else the curator,
    // else the em dash. Absence is a dash here because the row itself is the
    // record that the submission exists; it is not a missing measurement.
    playlist: _text(row.playlist) || _text(row.curator) || '—',
    curator: _text(row.curator) || '—',
    statusKey: row.statusKey,
    statusLabel: row.statusKey,
    statusClass: _statusClass(row.statusKey),
    date: pitchShortDate(row.datePitched) || '—',
    selected: index === selectedIndex,
  };
}

// The right pane's own view of the selected submission. Everything the pane
// prints is derived HERE; pitch-right.js only escapes and lays out.
//
// RUL-05: `curatorEmail` is not read, not copied and not returned.
function _selection(row, release) {
  if (!row) return null;
  const pitched = _iso(row.datePitched);
  const resolved = _iso(row.dateResolved);
  const days = (pitched && resolved) ? daysBetween(pitched, resolved) : null;
  const credits = finiteNum(row.creditsNum);
  const unit = (row.platformKey === 'groover')
    ? 'Grooviz'
    : `credit${credits === 1 ? '' : 's'}`;
  return {
    platformKey: row.platformKey || '',
    platformName: row.platformName || pitchPlatformName(row.platformKey),
    playlist: _text(row.playlist),
    curator: _text(row.curator),
    playlistUrl: _text(row.playlistUrl),
    saves: finiteNum(row.playlistSaves),
    track: _text(row.track) || _text(release && release.title),
    pitchType: _text(row.pitchType),
    // The contract prints ONE date row for DailyPlaylists ("Date") and TWO
    // ("Submitted"/"Resolved" + the turnaround) everywhere else (:592-595).
    singleDate: row.platformKey === 'dailyplaylists',
    pitchedLabel: pitchLongDate(pitched),
    resolvedLabel: pitchLongDate(resolved),
    turnaround: days === null ? null : (days === 0 ? 'same day' : `${days}d`),
    statusKey: row.statusKey,
    statusLabel: row.statusKey,
    statusClass: _statusClass(row.statusKey),
    credits,
    creditsUnit: unit,
    listen: _text(row.listenRaw),
    feedback: _text(row.feedback),
    // The artifact's "Your pitch" and "Shared" sections read `s.pitch` /
    // `s.sharedTo`, neither of which exists on any captured row in this
    // product (checked against playlisting-read-model.js). They render ONLY
    // when present — which is the artifact's own rule — so they stay absent
    // rather than printing an invented placeholder. D-U42-3.
    pitchText: null,
    sharedTo: null,
  };
}

/**
 * buildMusicPitchVM(playlistingVm, release, ui) → the pitching-mode VM, or null.
 *
 * PURE. `ui` is `{ lane, page, sel }` — the screen's own render-only state.
 * Returns null when there is no playlisting VM at all (the host renders the
 * lazy-load skeleton) or no release to scope to.
 *
 * {
 *   release:    { id, title }
 *   counts:     { submissions, detailed, gaps, accepted, pending, rejected }
 *   platforms:  number                      distinct lanes actually used
 *   acceptRate: number|null                 NULL when the denominator is 0
 *   rateBand:   'rise'|'flat'|null
 *   tiles:      [{ id, label, value, tone }]        exactly 4
 *   credits:    [{ platformKey, unit, sum, unknown, display }]
 *   statusBar:  [{ statusKey, count, pct, decidedPct }] [] when nothing detailed
 *   lanes:      [{ key, label, count, active }]     >= 4 (ALL + the 3 drawn)
 *   lane, page, pages, rangeLabel
 *   rows:       [tableRow]                  the current page only
 *   total:      number                      rows matching the active lane
 *   sel:        number                      index into the lane-filtered list
 *   selection:  selectionVM|null
 * }
 */
export function buildMusicPitchVM(playlistingVm, release, ui = {}) {
  if (!playlistingVm || !Array.isArray(playlistingVm.submissions)) return null;
  if (!release || !release.id) return null;

  const keys = _releaseKeys(release);
  // Newest first, the artifact's own comparator (`subsFor`, :496-497): an
  // undated row sorts to the bottom because '' is the lowest string. The read
  // model already returns this order, but the panel's header STATES the order
  // ("Submissions — newest first"), so the sort is asserted here rather than
  // inherited from a query three layers away.
  const raw = playlistingVm.submissions
    .filter((s) => s && s.trackKey && keys.has(s.trackKey))
    .slice()
    .sort((a, b) => String(b.datePitched === '—' ? '' : b.datePitched || '')
      .localeCompare(String(a.datePitched === '—' ? '' : a.datePitched || '')));
  const detailed = raw.filter((s) => !_isGap(s));
  const gaps = raw.length - detailed.length;

  const lane = (ui.lane && ui.lane !== 'all') ? String(ui.lane) : 'all';
  const filtered = lane === 'all' ? detailed : detailed.filter((s) => s.platformKey === lane);

  const countOf = (st) => detailed.filter((s) => s.statusKey === st).length;
  const accepted = countOf('accepted');
  const pending = countOf('pending');
  const rejected = countOf('rejected');
  const acceptRate = pitchAcceptRate(accepted, rejected);

  const usedKeys = [...new Set(detailed.map((s) => s.platformKey).filter(Boolean))];

  // Pages / clamping — the artifact's own reset rules (:506-509), so a lane
  // switch or a shrinking list can never leave the pager or the selection
  // pointing past the end of the list.
  const pages = Math.max(1, Math.ceil(filtered.length / PITCH_PAGE));
  let page = finiteNum(ui.page) || 0;
  if (page >= pages || page < 0) page = 0;
  let sel = finiteNum(ui.sel) || 0;
  if (sel >= filtered.length || sel < 0) sel = 0;
  if (sel < page * PITCH_PAGE || sel >= (page + 1) * PITCH_PAGE) sel = page * PITCH_PAGE;

  const start = page * PITCH_PAGE;
  const pageRows = filtered.slice(start, start + PITCH_PAGE);

  // The three lanes the contract draws are ALWAYS present (density floor);
  // a lane a submission actually used but the artifact never drew is appended
  // rather than dropped, so no captured row is unreachable by filter.
  const laneKeys = [...PITCH_LANES, ...usedKeys.filter((k) => !PITCH_LANES.includes(k))];
  const lanes = [
    { key: 'all', label: 'All', count: detailed.length, active: lane === 'all' },
    ...laneKeys.map((k) => ({
      key: k,
      label: pitchPlatformName(k),
      count: detailed.filter((s) => s.platformKey === k).length,
      active: lane === k,
    })),
  ];

  const credits = laneKeys
    .map((k) => ({ k, rows: detailed.filter((s) => s.platformKey === k) }))
    .filter((p) => p.rows.length)
    .map((p) => creditSlot(p.rows, p.k));

  const statusBar = detailed.length
    ? [
        { statusKey: 'accepted', count: accepted },
        { statusKey: 'pending', count: pending },
        { statusKey: 'rejected', count: rejected },
      ].filter((s) => s.count > 0).map((s) => ({
        ...s,
        // Geometry only: the segment's flex weight over every detailed row.
        pct: (100 * s.count) / detailed.length,
        // 2026-09-24 optimize-16 (#30): the ONLY percentage printed in ink.
        // Over the DECIDED rows (accepted + rejected) — the header rate's own
        // denominator — so "accepted" carries one % on the screen, never two.
        // Rejected is the complement so the pair always sums to 100; pending
        // is not decided, so it has no share of the decided set (null).
        decidedPct: s.statusKey === 'accepted' ? acceptRate
          : (s.statusKey === 'rejected' && acceptRate !== null ? 100 - acceptRate : null),
      }))
    : [];

  return {
    release: {
      id: release.id,
      title: release.title || 'Untitled release',
      artworkUrl: release.artworkUrl || null,
    },
    counts: { submissions: raw.length, detailed: detailed.length, gaps, accepted, pending, rejected },
    platforms: usedKeys.length,
    acceptRate,
    rateBand: acceptRate === null ? null : (acceptRate >= 30 ? 'rise' : 'flat'),
    tiles: [
      { id: 'submissions', label: 'Submissions', value: raw.length, tone: 'plain' },
      { id: 'accepted', label: 'Accepted', value: accepted, tone: 'up' },
      { id: 'pending', label: 'Pending', value: pending, tone: 'warn' },
      { id: 'rejected', label: 'Rejected', value: rejected, tone: 'quiet' },
    ],
    credits,
    statusBar,
    lanes,
    lane,
    page,
    pages,
    rangeLabel: filtered.length ? `${start + 1}–${Math.min(start + PITCH_PAGE, filtered.length)} of ${filtered.length}` : '',
    rows: pageRows.map((row, i) => _tableRow(row, start + i, sel)),
    total: filtered.length,
    sel,
    selection: _selection(filtered[sel] || null, release),
  };
}

/**
 * pickPitchRelease(ctx) → the release the pitching mode is scoped to.
 *
 * The artifact's own default (`DATA.find(x=>x.id===selId) || byMomentum[0]`):
 * the open release when there is one, otherwise the catalog rail's top row by
 * momentum. Returns null when there is no catalog at all — the host then shows
 * the pitching surface's typed absent state rather than an empty header.
 */
export function pickPitchRelease(ctx = {}) {
  const detail = ctx.releaseDetailPage;
  if (ctx.currentReleaseId && detail && detail.id) {
    return {
      id: detail.id,
      title: detail.title || 'Untitled release',
      artworkUrl: detail.artworkUrl || null,
      members: (detail.isGroup && Array.isArray(detail.members)) ? detail.members : [],
    };
  }
  const rail = ctx.musicRail;
  const rows = (rail && Array.isArray(rail.rows)) ? rail.rows : [];
  const top = rows[0] || null;
  if (!top) return null;
  return {
    id: top.id,
    title: top.title,
    artworkUrl: top.artworkUrl || null,
    members: Array.isArray(top.members) ? top.members : [],
  };
}
