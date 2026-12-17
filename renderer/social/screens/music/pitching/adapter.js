// screens/playlisting/adapter.js — Playlisting page VM loader.
//
// Per-screen adapter for the 3.5 rewire (mirrors screens/discography/adapter.js).
// Playlisting is ARTIST-LEVEL: pitch submissions are not persona-scoped, so this
// loader takes only an accountId and NEVER threads a personaId
// (REWIRE-ARCHITECTURE rule 6).
//
// All formatting and reshaping lives here. The view receives pre-formatted
// strings and never calls formatters, normalises keys, or coerces types
// (house rule: compatibility logic in adapters, not views).
//
// DESIGN-V2 §5: the funnel + summary KPI band must reflect the ACTIVE FILTERS.
// In this tree the status/platform <select>s do NOT re-run the adapter — they
// filter the already-loaded VM in the view (view.js applyFilter). So the summary
// + funnel derivations live in screens/playlisting/compute.js (pure helpers); the
// adapter computes the full-set baseline, and the view re-invokes the SAME helpers
// on the filtered slice. The compute lives outside the view so the "compatibility
// logic in adapters, not views" rule holds — the view only picks which slice.
//
// TITLE CANONICALISATION: each mapped row carries BOTH `track` (the original
// display title, trimmed) and `trackKey` (the canonical grouping key from
// renderer/social/adapters/title-key.js). All grouping / filter matching is done
// on `trackKey`; `track` is used only for display. This collapses human-error
// variants like "Paper Lanterns" / "Paper Lanterns (Cover of Old Band)" / "cooler than
// me" into a single song bucket without touching the displayed title.
//
// IPC path:  window.api.v2.playlisting.load(accountId)  →  'v2:playlisting:load'
// Returns null when the api surface is missing or accountId is falsy.
import { formatFullNumber, formatRelativeTime } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { computeSummary, computeFunnel, playlistPlatformName } from './compute.js';
import { pitchesClockInfo, pitchCaptureTimes, loadPitchMisattribution, cachedReleaseReader, canonicalCuratorName } from '../../../adapters/curator-identity.js';
import { trackKey } from '../../../adapters/title-key.js';

const STALE_DAYS = 14;

// Capitalise the first character of a string (used for status labels and filter
// option labels from freeform DB strings).
function titleCase(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

// Map a raw status string to a badge tone understood by components/ui.js badge().
//   'accepted' → 'pos'   (green)
//   'rejected' → 'neg'   (red)
//   anything else / pending → 'muted'
function statusToneFor(status) {
  if (!status) return 'muted';
  const s = status.toLowerCase();
  if (s === 'accepted') return 'pos';
  if (s === 'rejected') return 'neg';
  return 'muted';
}

// Map a raw submission source tag to a human-readable badge label.
// 'extension' → 'From extension', 'csv' → 'From CSV',
// 'email' → 'From email', 'manual' → 'Manual', default → source value.
// Returns null for null/undefined source (no badge rendered).
function sourceBadgeLabel(source) {
  if (!source) return null;
  switch (source) {
    case 'extension': return 'Capture sync';  // legacy NULL sentinel → honest label
    case 'csv':       return 'From CSV';
    case 'email':     return 'From email';
    case 'manual':    return 'Manual';
    case 'api':       return 'From API';
    case 'passive':   return 'From capture';
    default:          return String(source);
  }
}

// Shape a raw submission row from the read model into a view-model row.
// All text values are mapped here; escaping happens in the view.
//
// `statusKey` (raw lowercase) and `creditsNum` (numeric, null-safe) are preserved
// so the view can re-derive the funnel + summary from a filtered slice WITHOUT
// re-normalising shapes (compute.js reads exactly these two fields).
// 2026-09-25 optimize-16 w2b1 (u25 fix round): SubmitHub's feed stores some
// pitches with only a relative age ("4 months ago", "a year ago"), counted
// from the capture that read it. The read model passes it as `relativeAge`
// (unit report); a pending row whose resolved slot still carries such an age
// is read the same way. It is never a date and is never parsed into one.
const RELATIVE_AGE_RE = /^\s*(?:about\s+)?(?:a|an|one|\d+)\s+(?:second|minute|hour|day|week|month|year)s?\s+ago\s*$/i;

export function relativeAgeOf(raw) {
  if (!raw) return null;
  if (typeof raw.relativeAge === 'string' && RELATIVE_AGE_RE.test(raw.relativeAge)) return raw.relativeAge.trim();
  const pending = String(raw.status || 'pending').toLowerCase() === 'pending';
  if (pending && typeof raw.dateResolved === 'string' && RELATIVE_AGE_RE.test(raw.dateResolved)) return raw.dateResolved.trim();
  return null;
}

// The artist a pitch was moved FROM, when the move recorded it on the row
// (unit report: data-fixes reassignPitchRows stamps payload_json.movedFrom
// and the read model passes it). Absent → null; this Mac's record is the
// fallback (moves.js).
function _movedFrom(raw) {
  const m = raw && raw.movedFrom && typeof raw.movedFrom === 'object' ? raw.movedFrom : null;
  return m && m.accountId ? { accountId: String(m.accountId), at: m.at ? String(m.at) : null } : null;
}

function mapSubmission(raw) {
  const platformKey = raw.platformKey || '';
  const creditsNum = raw.credits != null ? Number(raw.credits) : null;
  return {
    id: raw.id,
    // D5 (2026-09-25 optimize-16 w2b1, u25): every stored id this pitch stands
    // for. Delete, reassign and status changes act on ALL of them, or the
    // untouched twin brings the old row back on the next read.
    twinIds: Array.isArray(raw.twinIds) && raw.twinIds.length
      ? raw.twinIds.map((x) => String(x))
      : (raw.id != null ? [String(raw.id)] : []),
    // The curator as it may be printed: the tier line dropped, and an
    // email-like handle ("Al@GreenDoorArtists") withheld (DESIGN-1.6 §5.4).
    curatorShown: shownCuratorName(raw.curatorName),
    curatorWithheld: isEmailLikeHandle(raw.curatorName),
    curator: raw.curatorName || '—',
    playlist: raw.playlistName || '—',
    playlistUrl: raw.playlistUrl || '',
    // Item 6: expose playlist_saves, curator_email, comment_link so the
    // curator rollup and table can surface them. Previously discarded here.
    playlistSaves: raw.playlistSaves != null ? Number(raw.playlistSaves) : null,
    curatorEmail: raw.curatorEmail || '',
    commentLink: raw.commentLink || '',
    platformKey,
    platformName: playlistPlatformName(platformKey),
    statusKey: (raw.status || 'pending').toLowerCase(),
    statusLabel: titleCase(raw.status || 'pending'),
    statusTone: statusToneFor(raw.status),
    pitchType: raw.pitchType || '',
    // `track`    : trimmed original title — used ONLY for display (the Track
    //              column, song card label, filter subtitle). Never used as a
    //              grouping or equality key.
    // `trackKey` : canonical grouping key (trackKey() from adapters/title-key.js).
    //              Strips feat./cover-of/prod. parentheticals, lowercases,
    //              collapses non-alphanum runs. Used for grouping (computeBySong)
    //              and filter matching (filterRows) in place of raw track equality.
    //              '' = no recorded track (honest no-track bucket).
    track: String(raw.trackTitle || '').trim(),
    trackKey: trackKey(raw.trackTitle || ''),
    datePitched: raw.datePitched || '—',
    dateResolved: raw.dateResolved && !RELATIVE_AGE_RE.test(String(raw.dateResolved)) ? raw.dateResolved : null,
    relativeAge: relativeAgeOf(raw),
    movedFrom: _movedFrom(raw),
    // S1: true when date_pitched is empty but date_resolved is present (SubmitHub rows).
    dateIsResolved: raw.dateIsResolved === true,
    feedback: raw.feedback || '',
    creditsNum,
    credits: creditsNum != null ? formatFullNumber(creditsNum) : '—',
    // WU-B6: provenance tag from pitch_submissions.source. The read model
    // guarantees non-null (defaults legacy rows to 'extension' at line 160).
    source: raw.source,
    sourceBadge: sourceBadgeLabel(raw.source),
    // S4: listen duration from payload_json (SubmitHub activity rows only).
    listenSeconds: raw.listenSeconds != null ? raw.listenSeconds : null,
    listenRaw: raw.listenRaw || null,
  };
}

// DESIGN-1.6 §5.4: "The email-like handle (e.g. "Al@GreenDoorArtists") is never
// printed." A curator string with an @ between two word characters is a
// login or address, not a curator's public name.
export function isEmailLikeHandle(raw) {
  const first = canonicalCuratorName(raw);
  return !!first && /\S@\S/.test(first);
}

// The curator name a screen may print: line one only, '' when absent or
// withheld. Never a guessed name.
export function shownCuratorName(raw) {
  const first = canonicalCuratorName(raw);
  if (!first || first === '—' || isEmailLikeHandle(first)) return '';
  return first;
}

// Build the platform filter options from the distinct platform keys returned by
// the read model. Uses getPlatformMeta so options show readable platform names.
function buildPlatformOptions(platforms) {
  return (platforms || []).map((key) => ({
    value: key,
    label: playlistPlatformName(key),
  }));
}

// Build the status filter options from the distinct status strings returned by
// the read model.
function buildStatusOptions(statuses) {
  return (statuses || []).map((s) => ({
    value: s,
    label: titleCase(s),
  }));
}

// Build the song filter options from the CANONICAL groups on the mapped rows.
// Rows with no recorded track contribute no option (empty trackKey → no entry).
// For each canonical key, the display label is the most-common raw title among
// the variants in that group; ties broken by shortest title, then alphabetically.
// The option VALUE is the canonical key (used for filterRows matching), while
// the LABEL is the chosen display title. Sorted label asc, case-insensitive.
function buildTrackOptions(submissions) {
  // Build a map: canonicalKey → Map<displayTitle, count>
  const groups = new Map(); // key → Map<title, count>
  for (const s of submissions) {
    if (!s.trackKey) continue;
    let m = groups.get(s.trackKey);
    if (!m) { m = new Map(); groups.set(s.trackKey, m); }
    m.set(s.track, (m.get(s.track) || 0) + 1);
  }
  // For each group pick the best display title: most-common; ties → shortest; ties → asc.
  const options = [];
  for (const [key, titleCounts] of groups) {
    let best = null;
    let bestCount = -1;
    for (const [title, count] of titleCounts) {
      if (
        count > bestCount ||
        (count === bestCount && best !== null && (
          title.length < best.length ||
          (title.length === best.length && title < best)
        ))
      ) {
        best = title;
        bestCount = count;
      }
    }
    if (best) options.push({ value: key, label: best });
  }
  options.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
  return options;
}

// Shape the unified per-platform pitching breakdown (Phase D) for the view.
// All number formatting + the honest captured-vs-true reconciliation copy is
// built HERE (house rule: formatting in adapters). The view only escapes + lays
// out. Each platform's deferred stat block (Groover band stats, SubmitHub song/
// artist roll-ups, Daily Playlists header KPIs + per-song summaries) is mapped
// to pre-formatted rows; missing values stay '—' (never a fabricated 0).
function mapPlatformBreakdown(list) {
  return (Array.isArray(list) ? list : []).map((p) => {
    const cap = p.captured || {};
    const accRate = cap.acceptanceRate != null ? `${cap.acceptanceRate}%` : '—';

    // Honest reconciliation: the dashboard's own total vs how many rows we
    // captured. When fewer were captured, the chip says so (the user needs to
    // expand "See more" on that dashboard to capture the rest).
    let reconcile = null;
    if (p.trueTotal != null) {
      const capN = cap.total || 0;
      reconcile = (capN >= p.trueTotal)
        ? { tone: 'pos', text: `All ${formatFullNumber(p.trueTotal)} captured`, source: p.trueTotalSource || null }
        : { tone: 'warn', text: `Captured ${formatFullNumber(capN)} of ${formatFullNumber(p.trueTotal)}`, source: p.trueTotalSource || null };
    }

    let stats = null;
    const s = p.stats;
    if (s && s.kind === 'groover') {
      stats = {
        kind: 'groover',
        rows: [
          { label: 'Feedbacks', value: s.feedbacks != null ? formatFullNumber(s.feedbacks) : '—' },
          { label: 'Shared', value: s.shared != null ? formatFullNumber(s.shared) : '—' },
          { label: 'Share promise', value: s.sharePromise != null ? formatFullNumber(s.sharePromise) : '—' },
          { label: 'Contacted', value: s.contacted != null ? formatFullNumber(s.contacted) : '—' },
          // Forward the Groover credit (Grooviz) balance — previously dropped
          // here. NULL ≠ 0: an uncaptured balance stays '—', never a fake 0.
          { label: 'Grooviz balance', value: s.groovizBalance != null ? formatFullNumber(s.groovizBalance) : '—' },
        ],
        responseFeed: (s.responseFeed && s.responseFeed.total != null)
          ? {
              complete: s.responseFeed.complete === true,
              text: `${formatFullNumber(s.responseFeed.captured != null ? s.responseFeed.captured : 0)} of ${formatFullNumber(s.responseFeed.total)} responses loaded`,
            }
          : null,
      };
    } else if (s && s.kind === 'submithub') {
      stats = {
        kind: 'submithub',
        rows: [
          { label: 'Songs tracked', value: formatFullNumber(s.songsTracked || 0) },
          { label: 'Approved', value: formatFullNumber(s.approved || 0) },
          { label: 'Premium spent', value: formatFullNumber(s.spentPremium || 0) },
          { label: 'Standard spent', value: formatFullNumber(s.spentStandard || 0) },
        ],
        artists: (s.artists || []).map((a) => ({
          name: a.name || '—',
          songs: a.songs != null ? formatFullNumber(a.songs) : '—',
          approved: a.approved != null ? formatFullNumber(a.approved) : '—',
          approvalPct: a.approvalPct != null ? fmtPct(a.approvalPct) : '—',
        })),
        // S2: per-song stats from pitch_song_stats (campaigns tab capture).
        songStats: (s.songStats || []).map((ss) => ({
          trackTitle: ss.trackTitle || '—',
          popularityScore: ss.popularityScore != null ? String(ss.popularityScore) : null,
          approvalPct: ss.approvalPct != null ? fmtPct(ss.approvalPct) : null,
          approvedCount: ss.approvedCount != null ? formatFullNumber(ss.approvedCount) : null,
          totalCredits: ss.totalCredits != null ? formatFullNumber(ss.totalCredits) : null,
          refundedCredits: ss.refundedCredits != null ? formatFullNumber(ss.refundedCredits) : null,
          recipients: ss.recipients != null ? formatFullNumber(ss.recipients) : null,
          responses: ss.responses != null ? formatFullNumber(ss.responses) : null,
          shared: ss.shared != null ? formatFullNumber(ss.shared) : null,
          genres: Array.isArray(ss.genres) ? ss.genres : [],
        })),
      };
    } else if (s && s.kind === 'dailyplaylists') {
      const hs = s.headerStats || {};
      stats = {
        kind: 'dailyplaylists',
        rows: [
          { label: 'Songs', value: hs.songs != null ? formatFullNumber(hs.songs) : '—' },
          { label: 'Submissions', value: hs.submissions != null ? formatFullNumber(hs.submissions) : '—' },
          { label: 'Approved', value: hs.approved != null ? formatFullNumber(hs.approved) : '—' },
          { label: 'Pending', value: hs.pending != null ? formatFullNumber(hs.pending) : '—' },
        ],
        songSummaries: (s.songSummaries || []).slice(0, 50).map((ss) => ({
          track: ss.track || '—',
          collaborators: ss.collaborators || null,
          // Forward the DP per-song last-submitted date — previously dropped.
          lastSubmitted: ss.lastSubmitted || null,
          approved: ss.approved != null ? formatFullNumber(ss.approved) : '—',
          pending: ss.pending != null ? formatFullNumber(ss.pending) : '—',
          declined: ss.declined != null ? formatFullNumber(ss.declined) : '—',
        })),
      };
    } else if (s && s.kind === 'amazon-pitches') {
      stats = {
        kind: 'amazon-pitches',
        rows: [
          { label: 'Total pitches', value: s.total != null ? formatFullNumber(s.total) : '—' },
          { label: 'Accepted', value: s.accepted != null ? formatFullNumber(s.accepted) : '—' },
          { label: 'Rejected', value: s.rejected != null ? formatFullNumber(s.rejected) : '—' },
          { label: 'Pending', value: s.pending != null ? formatFullNumber(s.pending) : '—' },
        ],
      };
    }

    // Per-platform freshness: ISO timestamp → relative "as of X" label + stale flag.
    let freshness = null;
    if (p.capturedAt) {
      const relTime = formatRelativeTime(p.capturedAt);
      const diffMs = Date.now() - new Date(p.capturedAt).getTime();
      const diffDays = diffMs / 86400000;
      freshness = {
        relTime,
        stale: Number.isFinite(diffDays) && diffDays > STALE_DAYS,
        tier: !Number.isFinite(diffDays) ? 'idle' : diffDays < 7 ? 'good' : diffDays < 14 ? 'warn' : 'bad',
      };
    }

    return {
      platformKey: p.platformKey,
      label: p.label || playlistPlatformName(p.platformKey),
      capturedTotal: formatFullNumber(cap.total || 0),
      capturedTotalNum: cap.total || 0,
      placements: formatFullNumber(cap.placements || 0),
      acceptanceRate: accRate,
      reconcile,
      // Row freshness: null when capturedAt is unknown; otherwise { relTime, stale }.
      freshness,
      stats,
    };
  });
}

// ── The platforms' own figures, as numbers (2026-09-25 optimize-16 w2b1) ────
// The truth cards (DESIGN-1.6 §5.4) print what each platform's own page said
// at its last capture, beside what our records hold. mapPlatformBreakdown
// above formats those figures to strings for the legacy desk; the cards need
// the numbers (and absent stays null, never 0). `history` is the dated list
// of dashboard snapshots when the read model supplies it (the step chart);
// until it does the card draws no chart and says nothing about one.
function _num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function mapTruth(list) {
  const out = {};
  for (const p of (Array.isArray(list) ? list : [])) {
    if (!p || !p.platformKey) continue;
    const cap = p.captured || {};
    const s = p.stats || {};
    const t = {
      platformKey: p.platformKey,
      label: p.label || playlistPlatformName(p.platformKey),
      capturedAt: p.capturedAt || s.capturedAt || null,
      records: {
        total: _num(cap.total), accepted: _num(cap.accepted), rejected: _num(cap.rejected), pending: _num(cap.pending),
      },
      trueTotal: _num(p.trueTotal),
      trueTotalSource: p.trueTotalSource || null,
      kind: s.kind || null,
    };
    if (s.kind === 'dailyplaylists') {
      const hs = s.headerStats || {};
      t.dashboard = { songs: _num(hs.songs), submissions: _num(hs.submissions), approved: _num(hs.approved), pending: _num(hs.pending) };
      t.songs = (Array.isArray(s.songSummaries) ? s.songSummaries : []).map((x) => ({
        track: x && x.track != null ? String(x.track) : null,
        approved: _num(x && x.approved), pending: _num(x && x.pending), declined: _num(x && x.declined),
        lastSubmitted: x && x.lastSubmitted ? String(x.lastSubmitted) : null,
      })).filter((x) => x.track);
      t.history = (Array.isArray(s.history) ? s.history : [])
        .map((h) => ({
          at: h && (h.capturedAt || h.at) ? String(h.capturedAt || h.at) : null,
          submissions: _num(h && h.submissions), approved: _num(h && h.approved), pending: _num(h && h.pending),
        }))
        .filter((h) => h.at);
    } else if (s.kind === 'submithub') {
      const a = Array.isArray(s.artists) && s.artists.length === 1 ? s.artists[0] : null;
      t.profile = {
        songs: _num(s.songs != null ? s.songs : (a && a.songs)),
        approved: _num(s.approved != null ? s.approved : (a && a.approved)),
        approvalPct: _num(a ? a.approvalPct : null),
        spentPremium: _num(s.spentPremium),
        spentStandard: _num(s.spentStandard),
        artists: (Array.isArray(s.artists) ? s.artists : []).length,
      };
    } else if (s.kind === 'groover') {
      t.band = {
        feedbacks: _num(s.feedbacks), shared: _num(s.shared), sharePromise: _num(s.sharePromise),
        responses: s.responseFeed ? _num(s.responseFeed.total) : null,
        responsesLoaded: s.responseFeed ? _num(s.responseFeed.captured) : null,
      };
    }
    out[p.platformKey] = t;
  }
  return out;
}

// Compose the Playlisting page VM. Returns null when the window.api surface is
// absent or accountId is falsy — the view renders an honest empty state.
//
// Returns:
//   {
//     summary:     Array<{ label, value, sub }>   // full-set KPI band (default)
//     submissions: Array<MappedRow>               // full set (view filters/sorts)
//     filters:     { statuses: Opt[], platforms: Opt[], tracks: Opt[] }
//     funnel:      FunnelVM | null                // full-set funnel (default)
//   }
// The view recomputes summary + funnel from the filtered slice via compute.js, so
// these top-level values are the "All statuses · All platforms" baseline.
//
// 2026-09-25 optimize-16 w0r (r8-curators MUST-FIX 2 + 3) — two more keys:
//     pitchesClock:   { asOf, basis, newestCapture, newestRecord }
//                     the pitch dataset clock = the newest pitch capture for
//                     this artist (platformBreakdown capturedAt), folded with
//                     the newest pitch/resolution date. Also attached
//                     non-enumerably to `submissions` so compute.js
//                     filterRows measures every 7d/28d/90d window from it.
//     misattribution: { status, reason, checkedArtists, count, flaggedIds,
//                       groups[{ …, text }], byRowId }
//                     rows whose song matches ANOTHER workspace artist's
//                     release and none of this artist's
//                     (adapters/curator-identity.js loadPitchMisattribution).
//                     status 'unchecked' ≠ nothing flagged.
// `workspaceArtists` ([{ id, name }]) is the workspace roster the caller
// already holds (state.workspace.artists); without it the check is honestly
// 'unchecked'. The release reads are local database reads, no collection.
export async function loadPlaylistingVM(accountId, { workspaceArtists } = {}) {
  if (!accountId) return null;
  if (
    !window.api ||
    !window.api.v2 ||
    !window.api.v2.playlisting ||
    typeof window.api.v2.playlisting.load !== 'function'
  ) {
    return null;
  }

  // The pitch read is issued FIRST, so the main process answers it before
  // any release read queued behind it.
  const pitchRead = Promise.resolve().then(() => window.api.v2.playlisting.load(accountId));

  // Release TITLES for the misattribution check (2026-09-25 optimize-16 w0i,
  // performance): read once per workspace snapshot and reused across pitching
  // reads and artist switches (curator-identity.js cachedReleaseReader) — a
  // warm read issues no discography IPC at all. A cold read starts here, in
  // parallel with the pitch read, and settles to null on failure (never an
  // unhandled rejection).
  const disco = window.api.v2.discography;
  const discoLoad = disco && typeof disco.load === 'function' ? (id) => disco.load(id) : null;
  const loadReleases = cachedReleaseReader(discoLoad, workspaceArtists);
  const otherArtists = (Array.isArray(workspaceArtists) ? workspaceArtists : []).filter((a) => a && a.id !== accountId);
  // w2b1 (u25): this artist's own catalog is read on every load (not only
  // when there is another artist to check against): Pitch next names the next
  // release, and album tracks name their album.
  const ownCatalog = loadReleases ? Promise.resolve(loadReleases(accountId)).catch(() => null) : Promise.resolve(null);
  if (loadReleases && otherArtists.length) {
    otherArtists.forEach((a) => loadReleases(a.id));
  }

  let raw;
  try {
    raw = await pitchRead;
  } catch (_e) {
    return null;
  }

  if (!raw) return null;

  const submissions = (raw.submissions || []).map(mapSubmission);

  // The pitch dataset clock (never the wall clock) — see the header.
  const pitchesClock = pitchesClockInfo(submissions, { captureTimes: pitchCaptureTimes(raw.platformBreakdown) });
  Object.defineProperty(submissions, 'pitchesClock', { value: pitchesClock, enumerable: false, configurable: true });

  const misattribution = await loadPitchMisattribution({
    accountId, submissions, workspaceArtists, loadReleases,
  });

  // Full-set summary + funnel derived from the mapped rows (not from the
  // read-model's pre-baked summary) so the SAME pure helpers produce both the
  // baseline and the per-filter slice in the view — single source of truth.
  const summary = computeSummary(submissions);
  const funnel = computeFunnel(submissions);

  const filters = {
    statuses: buildStatusOptions(raw.filters ? raw.filters.statuses : []),
    platforms: buildPlatformOptions(raw.filters ? raw.filters.platforms : []),
    tracks: buildTrackOptions(submissions),
  };

  // Unified per-platform pitching breakdown (Phase D). Honest-empty [] until
  // pitches/stats are captured. The view renders it between the funnel and the
  // by-song section; low-signal counters live HERE, never in Trends.
  const platformBreakdown = mapPlatformBreakdown(raw.platformBreakdown);

  // §11: ghost cards for always-known pitch platforms with no captured data.
  // Only groover/submithub/dailyplaylists get ghosts; amazon appears only when
  // rows exist (the read model handles that via listAmazonAlbumPitches).
  const KNOWN_PITCH_PLATFORMS = ['groover', 'submithub', 'dailyplaylists'];
  // COPY FIX: these read "Connect pitch capture in Data →". Data is a retired
  // route — there is nothing behind that arrow — and the affordance these
  // ghosts sit beside dispatches 'open-import', which opens the CSV import
  // modal. A label must name what the click does, so it names the import.
  const GHOST_CTAS = {
    groover: 'Nothing captured yet · import a Groover CSV',
    submithub: 'Nothing captured yet · import a SubmitHub CSV',
    dailyplaylists: 'Nothing captured yet · import a Daily Playlists CSV',
  };
  const presentKeys = new Set(platformBreakdown.map((p) => p.platformKey));
  for (const key of KNOWN_PITCH_PLATFORMS) {
    if (!presentKeys.has(key)) {
      platformBreakdown.push({
        platformKey: key,
        label: playlistPlatformName(key),
        isGhost: true,
        cta: GHOST_CTAS[key],
      });
    }
  }

  // D5: the read model folds re-capture twins and states the fold once.
  const dd = raw.pitchDedupe && typeof raw.pitchDedupe === 'object' ? raw.pitchDedupe : null;
  const pitchDedupe = dd ? { rawRows: _num(dd.rawRows), uniqueRows: _num(dd.uniqueRows), twinsFolded: _num(dd.twinsFolded) } : null;
  const own = await ownCatalog;
  const releases = own && Array.isArray(own.releases) ? own.releases.filter((r) => r && r.title) : null;

  // The artist's own name from the workspace roster, so a caller that passes
  // no ctx (Playlists' matrix head) still names whose songs these are.
  const me = (Array.isArray(workspaceArtists) ? workspaceArtists : []).find((a) => a && a.id === accountId);
  return {
    artistName: me && me.name ? String(me.name) : null,
    summary, submissions, filters, funnel, platformBreakdown, pitchesClock, misattribution,
    truth: mapTruth(raw.platformBreakdown),
    pitchDedupe,
    releases,
    platformPlacements: raw.platformPlacements || null,
  };
}
