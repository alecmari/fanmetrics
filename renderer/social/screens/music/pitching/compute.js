// screens/playlisting/compute.js — pure funnel + summary derivations.
//
// Shared by BOTH the adapter (full-set baseline) and the view (per-filter slice).
// DESIGN-V2 §5: the funnel + summary KPI band must reflect the ACTIVE FILTERS.
// In this tree the status/platform <select>s do NOT re-run the adapter — they
// filter the already-loaded VM in the view (view.js applyFilter). So the summary
// + funnel are computed by these PURE helpers, invoked by the adapter on the full
// set and by the view on the filtered slice — one source of truth, with the
// cost/unit formatting living in exactly one place.
//
// All functions operate on MAPPED submission rows (the shape mapSubmission emits
// in adapter.js), reading these normalised fields:
//   - statusKey  : raw lowercase status ('accepted' | 'rejected' | 'pending' | …)
//   - creditsNum : numeric credits, or null when the row carries no credit data
//   - track / platformKey / platformName : read by computeBySong only
// None mutates its input. This module imports only lib.js (formatters) and the
// pure adapters/table-sort.js + adapters/curator-identity.js (w0-8) so the DAG
// stays acyclic (adapter → compute → lib/adapters; view → compute → lib/adapters).
import { formatFullNumber, getPlatformMeta } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { stableSort } from '../../../adapters/table-sort.js';
import {
  canonicalCuratorName, curatorIdentityKey, pickCuratorDisplayName, normalizePlaylistUrlKey,
  latestPitchDate, parsePitchDate, rankCuratorsByAcceptance,
  misattributionModel,
  PITCH_DATE_UNKNOWN_LABEL, pitchesDatasetClock, pitchesClockInfo, pitchesClockBasisLabel,
  pitchCaptureTimes, daysBetweenIso, addDaysIso,
} from '../../../adapters/curator-identity.js';
// Re-exported so a caller (view.js, kanban.js, adapter.js) that already
// imports the filter/age helpers from THIS module can get the matching
// dataset clock from the same place, without a second import line into
// adapters/.
export { pitchesDatasetClock, pitchesClockInfo, pitchCaptureTimes };

// Pitch-service display names. submithub / groover / dailyplaylists are now
// registered in lib.js PLATFORM_META so getPlatformMeta resolves them directly.
// The local fallback map is kept for safety (same values) and strips any compound
// suffix (_2) before the lookup. For social keys (spotify, applemusic …) that can
// legitimately appear on a pitch row, it defers straight to getPlatformMeta.
const PITCH_PLATFORM_NAMES = {
  submithub: 'SubmitHub',
  groover: 'Groover',
  dailyplaylists: 'Daily Playlists',
};

// Resolve a readable platform name for a pitch row / filter option. Strips any
// compound suffix (_2) the way getPlatformMeta does, checks the pitch-service map
// first, then defers to getPlatformMeta for social keys.
export function playlistPlatformName(key) {
  const base = String(key || '').replace(/_\d+$/, '');
  if (PITCH_PLATFORM_NAMES[base]) return PITCH_PLATFORM_NAMES[base];
  return getPlatformMeta(base).name;
}

// Append the "credit(s)" unit to a numeric credit value (DESIGN-V2 §5: cost
// figures read "0.7 credits" / "42 credits", never bare numbers). Singular
// "1 credit", plural otherwise. `display` is the already-formatted number string.
function withCreditUnit(numeric, display) {
  const n = Number(numeric);
  const unit = n === 1 ? 'credit' : 'credits';
  return `${display} ${unit}`;
}

// Tally accepted / resolved / creditsSpent over a slice of mapped rows.
// Item 5: credits are split into positiveSpent (floor for display) and
// refunds (negative values, shown separately when nonzero). Cost-per-placement
// is computed per-platform (Groover credits ÷ Groover placements).
function tally(rows) {
  let accepted = 0;
  let resolved = 0; // accepted + rejected (pending excluded)
  let paidPlacements = 0;  // DISP-6: accepted rows that actually cost credits (creditsNum>0)
  let creditsSpent = 0;    // signed sum (may be negative when refunds exceed charges)
  let positiveSpent = 0;   // sum of positive-only credits (floor for display)
  let refunds = 0;         // sum of negative credits (absolute value for display)
  let hasCredits = false;
  // Per-platform credit + placement tally (for per-platform cost cards).
  const platformCredits = new Map(); // platformKey → { credits, accepted }
  for (const r of rows) {
    const s = r.statusKey || '';
    if (s === 'accepted') {
      accepted++; resolved++;
      // DISP-6: only count this placement toward cost-per-placement when it
      // actually cost credits. Free Daily Playlists acceptances (creditsNum===0)
      // must NOT pad the denominator — that diluted CPP ~5x on the live data.
      if (r.creditsNum != null && r.creditsNum > 0) paidPlacements++;
    }
    else if (s === 'rejected') { resolved++; }
    if (r.creditsNum != null) {
      creditsSpent += r.creditsNum;
      hasCredits = true;
      if (r.creditsNum > 0) {
        positiveSpent += r.creditsNum;
      } else if (r.creditsNum < 0) {
        refunds += Math.abs(r.creditsNum);
      }
      // Per-platform tally.
      if (r.platformKey) {
        let pt = platformCredits.get(r.platformKey);
        if (!pt) { pt = { credits: 0, accepted: 0, paidPlacements: 0, name: r.platformName || playlistPlatformName(r.platformKey) }; platformCredits.set(r.platformKey, pt); }
        pt.credits += r.creditsNum;
        if (s === 'accepted') {
          pt.accepted++;
          if (r.creditsNum > 0) pt.paidPlacements++; // DISP-6: paid-only denominator
        }
      }
    }
  }
  return { accepted, resolved, paidPlacements, creditsSpent, positiveSpent, refunds, hasCredits, platformCredits };
}

// Build the pitch funnel (Submitted → Responded → Accepted) plus the optional
// cost cards, from a slice of mapped submission rows.
//   - Submitted : every row in the slice.
//   - Responded : any non-pending response (accepted OR rejected = "resolved").
//     Pending count = Submitted − Responded (the visual gap in the funnel).
//   - Accepted  : statusKey === 'accepted' (= placements, CONTRACT 2).
//
// Item 5: 4-step funnel (Submitted/Responded/Accepted/Placed) replaced with
// 3-step (Submitted/Responded/Accepted). Pending rows are the gap between
// Submitted and Responded. `placed` is preserved for backward compat with
// tests/by-song but is no longer a funnel step.
//
// Returns null when the slice is empty so the caller omits the funnel section
// entirely (returning null keeps an empty pipeline off the page rather than
// rendering a "No pitches yet" tile that duplicates the table's empty state).
//
// Cost cards (`costs`) are emitted ONLY when credit data is present in the slice
// (any row carries a non-null creditsNum). When no row has credit data the field
// is OMITTED (not []) so the view renders no cost band — honest.
// Item 5 credit fix: displayed "Credits spent" = positiveSpent (floor at sum
// of positive values); refunds shown separately when nonzero.
// Cost-per-placement is per-platform (Groover credits ÷ Groover placements),
// labeled, not blended across free platforms (cross-platform cpp only shows when
// there is only one platform with credit data).
export function computeFunnel(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return null;

  const { accepted, resolved, paidPlacements, positiveSpent, refunds, hasCredits, platformCredits } = tally(list);
  const pending = list.length - resolved; // visual gap between Submitted and Responded

  const funnel = {
    submitted: list.length,
    responded: resolved,
    pending,   // count displayed in the gap label
    accepted,
    placed: accepted, // backward compat
  };

  if (hasCredits) {
    const costs = [];

    // Per-platform cost-per-placement cards (Item 5: labeled, not blended).
    // DISP-6: divide each platform's credits by its PAID placements only
    // (creditsNum>0 accepted rows), never by ALL accepted — free acceptances on
    // that platform must not dilute its per-placement cost.
    const platformsWithCredits = [...platformCredits.entries()]
      .filter(([, pt]) => pt.credits > 0 && pt.paidPlacements > 0);
    if (platformsWithCredits.length > 1) {
      // Multiple credit-bearing platforms → per-platform cpp cards.
      for (const [, pt] of platformsWithCredits) {
        const cpp = Math.round((pt.credits / pt.paidPlacements) * 10) / 10;
        costs.push({
          // Fold the paid-placement count into the label — the funnel cost card
          // renders only { label, value } (no sub slot), so "N paid" lives here.
          label: `${pt.name} · cost/placement (${pt.paidPlacements} paid)`,
          value: withCreditUnit(cpp, cpp.toFixed(1)),
        });
      }
    } else if (paidPlacements > 0 && positiveSpent > 0) {
      // Single platform or blended (free + paid) — show single cpp over PAID
      // placements only. DISP-6: dividing positiveSpent by ALL accepted diluted
      // this ~5x because free Daily Playlists acceptances padded the denominator.
      const cpp = Math.round((positiveSpent / paidPlacements) * 10) / 10;
      costs.push({
        label: `Cost per placement (${paidPlacements} paid)`,
        value: withCreditUnit(cpp, cpp.toFixed(1)),
      });
    }

    // Credits spent: floor at positive sum (refunds not subtracted from display).
    costs.push({
      label: 'Credits spent',
      value: withCreditUnit(positiveSpent, formatFullNumber(positiveSpent)),
    });

    // Show refunds as a separate card when nonzero (Item 5: refunds separately).
    if (refunds > 0) {
      costs.push({
        label: 'Refunds',
        value: withCreditUnit(refunds, `+${formatFullNumber(refunds)}`),
      });
    }

    funnel.costs = costs;
  }

  return funnel;
}

// Group a slice of mapped submission rows by CANONICAL track key and aggregate
// the per-song pipeline. Powers the "By song" section + the per-song
// platform-effort comparison (Groover vs Daily Playlists for the same song).
//
// Uses `row.trackKey` (the canonical grouping key from adapters/title-key.js,
// set by the adapter) so that title variants like "Paper Lanterns" and
// "Paper Lanterns (Cover of Old Band)" collapse into ONE song bucket.  The display
// title is chosen as the most-common raw `row.track` among the variants in the
// group; ties broken by shortest title, then alphabetically.
//
// Reads row fields: `trackKey`, `track`, `statusKey`, `platformKey`,
// `platformName`. Falls back gracefully when `trackKey` is absent (legacy rows
// without the field use `track` directly so old tests/stubs keep passing).
//
// Returns an ORDERED array of song entries:
//   {
//     track:             string   // best display title for the group ('' for no-track)
//     trackKey:          string   // canonical grouping key ('') for the no-track bucket
//     isNoTrack:         bool     // true only for the '' bucket
//     pitched:           number   // rows in the group
//     responded:         number   // accepted + rejected (pending excluded)
//     accepted:          number
//     placed:            number   // = accepted (CONTRACT 2)
//     acceptanceRate:    number|null  // accepted/responded %, one decimal
//     acceptanceDisplay: string   // '33.3%' or '—' when nothing resolved yet
//     platforms:         Array<{ key, name, pitched, accepted }>
//   }
// Ordering: pitched desc, then accepted desc, then display-title asc
// (case-insensitive). Rows with NO recorded track group into ONE honest bucket
// (trackKey:'', isNoTrack:true) appended LAST. Platforms within a song sort
// pitched desc, then name asc.
// Rows with no platformKey count toward the song totals but get no platform
// split entry. Returns [] on an empty slice.
export function computeBySong(rows) {
  const list = Array.isArray(rows) ? rows : [];

  // groupKey → { titleCounts: Map<string,number>, pitched, responded, accepted, platforms }
  const groups = new Map();

  for (const r of list) {
    // Use trackKey when present (new rows from adapter); fall back to track for
    // legacy test rows that don't carry the field.
    const gk = (r.trackKey != null) ? String(r.trackKey) : String(r.track || '').toLowerCase().trim();
    const displayTitle = typeof r.track === 'string' ? r.track : '';

    let g = groups.get(gk);
    if (!g) {
      g = { titleCounts: new Map(), pitched: 0, responded: 0, accepted: 0, platforms: new Map() };
      groups.set(gk, g);
    }
    // Track raw display-title occurrences to pick the best display title later.
    if (displayTitle) {
      g.titleCounts.set(displayTitle, (g.titleCounts.get(displayTitle) || 0) + 1);
    }

    g.pitched++;
    const s = r.statusKey || '';
    if (s === 'accepted') { g.accepted++; g.responded++; }
    else if (s === 'rejected') { g.responded++; }
    const pk = r.platformKey || '';
    if (pk) {
      let p = g.platforms.get(pk);
      if (!p) {
        p = { key: pk, name: r.platformName || playlistPlatformName(pk), pitched: 0, accepted: 0 };
        g.platforms.set(pk, p);
      }
      p.pitched++;
      if (s === 'accepted') p.accepted++;
    }
  }

  // Choose the best display title for a group: most-common raw title; ties →
  // shortest; ties → alphabetically first.
  function pickBestTitle(titleCounts) {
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
    return best || '';
  }

  const songs = [];
  let noTrackBucket = null;
  for (const [gk, g] of groups) {
    const displayTitle = pickBestTitle(g.titleCounts);
    const isNoTrack = gk === '';
    const acceptanceRate = g.responded > 0
      ? Math.round((g.accepted / g.responded) * 1000) / 10
      : null;
    const entry = {
      track: displayTitle,
      trackKey: gk,
      isNoTrack,
      pitched: g.pitched,
      responded: g.responded,
      accepted: g.accepted,
      placed: g.accepted, // CONTRACT 2 — an accepted pitch IS a placement.
      acceptanceRate,
      acceptanceDisplay: acceptanceRate != null ? fmtPct(acceptanceRate) : '—',
      platforms: [...g.platforms.values()]
        .sort((a, b) => (b.pitched - a.pitched) || a.name.localeCompare(b.name)),
    };
    if (isNoTrack) noTrackBucket = entry;
    else songs.push(entry);
  }

  songs.sort((a, b) =>
    (b.pitched - a.pitched)
    || (b.accepted - a.accepted)
    || a.track.localeCompare(b.track, undefined, { sensitivity: 'base' }));
  if (noTrackBucket) songs.push(noTrackBucket);
  return songs;
}

// Build the summary KPI cards from a slice of mapped submission rows. Re-derivable
// per filter (§5). Returns formatted display strings ('—' for no-denominator).
//   - Total pitched      : slice length
//   - Acceptance rate    : accepted / resolved as "30.0%" (null → '—'); sub "<a>/<r>"
//   - Placements         : accepted count
//   - Credits spent      : Σ credits with unit ("42 credits"); omitted when no
//                          credit data in the slice (hide-unavailable §2)
//   - Cost per placement : creditsSpent / placements with unit ("0.7 credits");
//                          '—' when no placements; omitted when no credit data
export function computeSummary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const { accepted, resolved, paidPlacements, positiveSpent, hasCredits } = tally(list);
  const creditsSpent = positiveSpent; // use positive-only floor for display

  const acceptanceRate = resolved > 0
    ? Math.round((accepted / resolved) * 1000) / 10
    : null;

  const cards = [
    { label: 'Total pitched', value: formatFullNumber(list.length), sub: null },
    {
      label: 'Acceptance rate',
      value: acceptanceRate != null ? fmtPct(acceptanceRate) : '—',
      sub: `${accepted}/${resolved}`,
    },
    { label: 'Placements', value: formatFullNumber(accepted), sub: null },
  ];

  if (hasCredits) {
    cards.push({
      label: 'Credits spent',
      value: withCreditUnit(creditsSpent, formatFullNumber(creditsSpent)),
      sub: null,
    });
    // DISP-6: cost per placement divides credits by PAID placements only
    // (creditsNum>0 accepted rows). Dividing by ALL accepted diluted this ~5x on
    // the live data because free Daily Playlists acceptances padded the
    // denominator. null/"—" when there are no paid placements (honest).
    const cpp = paidPlacements > 0 ? Math.round((creditsSpent / paidPlacements) * 10) / 10 : null;
    cards.push({
      label: 'Cost per placement',
      value: cpp != null ? withCreditUnit(cpp, cpp.toFixed(1)) : '—',
      sub: paidPlacements > 0 ? `${paidPlacements} paid` : 'no paid placements',
    });
  }

  return cards;
}

// Group a slice of mapped submission rows into one entry per curator
// relationship (curator + playlist) and aggregate pitch counts, acceptance
// rate, last interaction date, and playlist follower count. Powers the
// "By curator" view toggle (Item 6) and the Pitch Desk scorecards.
//
// w0-8 (2026-09-24/25 optimize-16) — ONE curator identity:
//   Rows join the same entry when EITHER
//     (a) they share a normalised playlist URL, OR
//     (b) they share the curator identity key (adapters/curator-identity.js
//         curatorIdentityKey: tier line stripped, case/punctuation folded, so
//         "Velvet Arcade Music\nStandard" = "Velvet Arcade Music" and SubmitHub's
//         slug "tobias-ahlers" = "Tobias Ahlers") AND the same playlist name.
//   Union-find over those two keys — the same linking rule Playlists uses
//   (adapters/playlists-adapter.js). Real data needs both: SubmitHub stores
//   "tobias-ahlers" on a placeholder playlist name "Spotify" whose URL is the
//   same as "Tobias Ahlers / Mood : Love"; Daily Playlists re-stores a name
//   with a tier suffix.
//   Display: the non-slug, most-frequent curator spelling and the
//   most-frequent playlist name; every other curator spelling seen in the
//   group is listed in `aliases` (never hidden).
//
// Ranking (w0-8): acceptances first, then the largest follower figure on an
// ACCEPTED row (largestPlacedSaves), then most recent contact — the shared
// rankCuratorsByAcceptance rule. Previously acceptance RATE, which put a
// 1-of-1 curator above a 11-of-11 one.
//
// Reads row fields: id, curator, playlist, playlistUrl, playlistSaves,
// statusKey, datePitched, dateResolved, commentLink, platformKey, platformName,
// curatorEmail, trackKey (for distinct track count).
//
// Each entry shape:
//   {
//     curatorKey:      string   // stable key: the first row's `identity||playlist`
//     curator:         string   // display curator name ('—' when none recorded)
//     aliases:         string[] // other spellings merged into this entry
//     playlist:        string   // display playlist name
//     playlistUrl:     string   // may be ''
//     playlistSaves:   number|null   // first captured figure (display)
//     largestPlacedSaves: number|null // max figure on an accepted row (ranking)
//     commentLink:     string   // may be ''
//     platformKey:     string
//     platformName:    string
//     pitches:         number
//     accepted:        number
//     responded:       number
//     acceptanceRate:  number|null   // accepted/responded %, one decimal
//     acceptanceDisplay: string      // '33.3%' or '—'
//     lastInteraction: string|null   // latest PARSED date, 'YYYY-MM-DD'
//     undatedPitches:  number        // rows with no readable date at all
//     tracks:          number        // distinct track count (trackKey)
//   }
export function computeCuratorRollup(rows) {
  const list = Array.isArray(rows) ? rows : [];

  // '' / '—' treated as the same missing value.
  const present = (v) => (v == null || v === '—' || String(v).trim() === '') ? '' : String(v).trim();

  // ── union-find over link keys ──
  const parent = new Map();
  const find = (k) => {
    let x = k;
    while (parent.get(x) !== x) x = parent.get(x);
    let y = k; // path compression
    while (parent.get(y) !== x) { const n = parent.get(y); parent.set(y, x); y = n; }
    return x;
  };
  const add = (k) => { if (!parent.has(k)) parent.set(k, k); };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(rb, ra); };

  // w0-8 repair round (2026-09-25 optimize-16, r8-curators MUST-FIX 1) — a
  // row with NEITHER a curator NOR a playlist name must never collide with
  // every OTHER such row under one shared 'name:||' key. Before this fix,
  // ALL anonymous rows (no curator, no playlist) got the identical nameKey
  // 'name:||'; if just one of them also carried a playlistUrl matching a
  // NAMED curator's row, union-find merged the WHOLE anonymous bucket into
  // that curator's group (aliases stayed empty, so nothing on screen showed
  // it happened) — music-pitch-curator-rollup-anon-collision. Each of these
  // rows now gets its own non-linking identity derived from the pitch row's
  // id (falling back to its position when id is absent, which real captured
  // rows never do). It can still join a group through a REAL shared signal
  // — the same playlistUrl, below — but never through a fabricated "no name"
  // identity shared with every other nameless row.
  const rowKeys = list.map((r, i) => {
    const idKey = curatorIdentityKey(r.curator);
    const plName = present(r.playlist);
    const hasIdentity = idKey !== '' || plName !== '';
    const rowId = r && r.id != null ? r.id : `i${i}`;
    const nameKey = hasIdentity ? `name:${idKey}||${plName.toLowerCase()}` : `row:${rowId}`;
    const stableKey = hasIdentity ? `${idKey}||${plName}` : `row:${rowId}`;
    const urlKey = normalizePlaylistUrlKey(r.playlistUrl);
    add(nameKey);
    if (urlKey) { add(`url:${urlKey}`); union(nameKey, `url:${urlKey}`); }
    return { nameKey, stableKey };
  });

  const groups = new Map(); // root → aggregate
  list.forEach((r, i) => {
    const root = find(rowKeys[i].nameKey);
    let g = groups.get(root);
    if (!g) {
      g = {
        curatorKey: rowKeys[i].stableKey,
        curatorNames: new Map(),
        playlistNames: new Map(),
        curatorEmail: '',
        playlistUrl: '',
        playlistSaves: null,
        largestPlacedSaves: null,
        commentLink: '',
        platformKey: r.platformKey || '',
        platformName: r.platformName || (r.platformKey ? playlistPlatformName(r.platformKey) : ''),
        pitches: 0,
        accepted: 0,
        responded: 0,
        lastInteraction: null,
        undatedPitches: 0,
        trackSet: new Set(),
      };
      groups.set(root, g);
    }

    const cur = canonicalCuratorName(present(r.curator));
    if (cur) g.curatorNames.set(cur, (g.curatorNames.get(cur) || 0) + 1);
    const pl = present(r.playlist);
    if (pl) g.playlistNames.set(pl, (g.playlistNames.get(pl) || 0) + 1);

    g.pitches++;
    const s = r.statusKey || '';
    if (s === 'accepted') { g.accepted++; g.responded++; }
    else if (s === 'rejected') { g.responded++; }

    // Last interaction = max of datePitched and dateResolved, compared as
    // PARSED dates. SubmitHub rows carry date text like "Oct 06, 2025"
    // alongside other rows' ISO 'YYYY-MM-DD' — a raw string compare sorts
    // lexically, not chronologically. A row with no readable date at all is
    // counted in undatedPitches (date unknown) — never dropped, never guessed.
    const rowLatest = latestPitchDate(r.datePitched, r.dateResolved);
    if (rowLatest == null) g.undatedPitches++;
    else if (!g.lastInteraction || rowLatest > g.lastInteraction) g.lastInteraction = rowLatest;

    if (r.trackKey) g.trackSet.add(r.trackKey);
    else if (r.track && r.track !== '—') g.trackSet.add(r.track);

    const saves = r.playlistSaves != null && Number.isFinite(Number(r.playlistSaves)) ? Number(r.playlistSaves) : null;
    if (g.playlistSaves == null && saves != null) g.playlistSaves = saves;
    if (s === 'accepted' && saves != null && (g.largestPlacedSaves == null || saves > g.largestPlacedSaves)) {
      g.largestPlacedSaves = saves;
    }
    // Prefer non-empty values for display fields (later rows may fill in details).
    if (!g.playlistUrl && r.playlistUrl) g.playlistUrl = r.playlistUrl;
    if (!g.commentLink && r.commentLink) g.commentLink = r.commentLink;
    if (!g.curatorEmail && r.curatorEmail) g.curatorEmail = r.curatorEmail;
    if (!g.platformKey && r.platformKey) {
      g.platformKey = r.platformKey;
      g.platformName = r.platformName || playlistPlatformName(r.platformKey);
    }
  });

  // Playlist display: most frequent name, but a bare service name
  // ("Spotify" — what SubmitHub's slug rows carry instead of the playlist's
  // title) only when no real title was captured for this playlist.
  const SERVICE_PLACEHOLDER = /^(spotify|apple music|youtube|youtube music|soundcloud|deezer|tidal|amazon music)$/i;
  const pickPlaylistName = (counts) => {
    let best = '';
    let bestScore = null;
    for (const [k, n] of counts) {
      const score = [SERVICE_PLACEHOLDER.test(k) ? 0 : 1, n];
      if (!bestScore || score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
        best = k; bestScore = score;
      }
    }
    return best;
  };

  const entries = [...groups.values()].map((g) => {
    const acceptanceRate = g.responded > 0
      ? Math.round((g.accepted / g.responded) * 1000) / 10
      : null;
    const curator = pickCuratorDisplayName(g.curatorNames);
    return {
      curatorKey:       g.curatorKey,
      curator:          curator || '—',
      aliases:          [...g.curatorNames.keys()].filter((n) => n !== curator),
      curatorEmail:     g.curatorEmail,
      playlist:         pickPlaylistName(g.playlistNames) || '—',
      playlistUrl:      g.playlistUrl,
      playlistSaves:    g.playlistSaves,
      largestPlacedSaves: g.largestPlacedSaves,
      commentLink:      g.commentLink,
      platformKey:      g.platformKey,
      platformName:     g.platformName,
      pitches:          g.pitches,
      accepted:         g.accepted,
      responded:        g.responded,
      acceptanceRate,
      acceptanceDisplay: acceptanceRate != null ? fmtPct(acceptanceRate) : '—',
      lastInteraction:  g.lastInteraction,
      undatedPitches:   g.undatedPitches,
      tracks:           g.trackSet.size,
    };
  });

  // One ranking everywhere: acceptances, then largest follower figure placed,
  // then recency, then name (adapters/curator-identity.js).
  return rankCuratorsByAcceptance(entries);
}

// ── Filter + sort (moved from view.js — pure derivations belong here) ─────────

// Return the YYYY-MM-DD prefix when `value` is an ISO(-ish) date string, else
// null. We only treat a leading YYYY-MM-DD as ISO — that's what the write paths
// emit; anything else (a free-text label) is left for the caller to show as-is.
export function isoDatePrefix(value) {
  if (value == null) return null;
  const s = String(value);
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}

// A sortable key for a (possibly non-ISO) resolved date. ISO values sort by
// their YYYY-MM-DD prefix; any unparseable/non-ISO value sorts to "" so it
// lands consistently at one end rather than interleaving via raw char compare.
function resolvedSortKey(value) {
  return isoDatePrefix(value) || '';
}

// PD-25 — the LOCAL calendar date, as YYYY-MM-DD.
//
// `new Date().toISOString().slice(0, 10)` was used in three places as "today"
// and it is not today: it is today in UTC. West of Greenwich that means any
// pitch logged after ~17:00 local is stamped with TOMORROW's date, which is
// then written to SQLite by the Log-pitch modal and reprinted in the
// artist-facing digest. Verified in a single frame: the modal captured at
// 21:54 PDT on 2026-07-25 pre-filled "07/26/2026".
//
// Deliberately NOT applied to `digest.js`'s `dateStr`/`addDays`, which parse or
// advance an ALREADY-ANCHORED YYYY-MM-DD in UTC on purpose — that arithmetic is
// timezone-free and correct. The bug is only ever in asking the wall clock what
// day it is.
export function toLocalYmd(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Human label for a window key — the one place the log note, the story subtitle
// and any other consumer read the active window from, so a hardcoded "90 days"
// can never contradict the active pill again (PD-3/PD-19).
export const WINDOW_LABELS = { '7d': '7 days', '28d': '28 days', '90d': '90 days', all: 'all time' };
export function windowLabel(windowKey) {
  return WINDOW_LABELS[windowKey || 'all'] || WINDOW_LABELS.all;
}

// Filter the submissions list by ctx.playlistingFilter (status + platform +
// track + window + search). '' and undefined = All.
//   - status: raw lowercase statusKey
//   - platform: platformKey
//   - track: CANONICAL KEY (trackKey), falls back to row.track for legacy rows
//   - window: date window key ('7d'|'28d'|'90d'|'all') applied to datePitched
//   - search: case-insensitive substring over curator+playlist+track+feedback
// This is the slice the funnel + summary KPIs are computed from (§5).
//
// w0-8 (2026-09-25 optimize-16) — undated pitches and the date window:
//   A row whose pitch date is missing or unreadable cannot be placed inside or
//   outside a 7d/28d/90d window, so it is left out of that window — but never
//   silently. The returned array carries a non-enumerable
//   `undatedOutsideWindow` count: rows that passed every OTHER filter and were
//   left out only because their pitch date is unknown (0 when the window is
//   'all'). On the clone DB, Elias's 70 SubmitHub rows all have an empty
//   date_pitched; the 90d window used to drop all 70 with no trace. Read it
//   with windowUndatedNote(slice) for the one-line disclosure.
//   The window compares PARSED dates (parsePitchDate), so a text date such as
//   "Oct 06, 2025" is placed by its calendar date instead of passing every
//   window because "O" sorts above "2".
//
// w0-8 repair round (2026-09-25 optimize-16, r8-curators MUST-FIX 2) — the
// window cutoff is measured from THE PITCH DATASET CLOCK (the newest pitch
// capture for this artist — adapters/curator-identity.js pitchesClockInfo),
// never `new Date()`. The clock is resolved in this order:
//   - the newest pitch CAPTURE, read from filter.clock (a pitchesClockInfo
//     object the view may pass: vm.pitchesClock) or else from
//     submissions.pitchesClock (the same object, which the pitching adapter
//     attaches non-enumerably to vm.submissions, so every filterRows call on
//     the full list gets the capture clock without extra plumbing);
//   - folded with the rows' own newest pitch/resolution date, so the clock is
//     never older than a row in the list (basis 'records' when a row date is
//     newer, or when no capture time reached this function).
// `submissions` is always ONE artist's full pitch list, so the clock is that
// artist's own. When no clock can be resolved at all, a 7d/28d/90d window
// excludes every row (counted, never silently kept) rather than falling back
// to a fabricated "today".
// The result carries (non-enumerable): undatedOutsideWindow, windowKey,
// datasetClockIso and datasetClockBasis. The clock fields are set on EVERY
// result, window 'all' included, so kanban ages and age chips can read the
// clock off the slice they already hold (pitchAgeDays(row.datePitched,
// slice.datasetClockIso)).
function resolvePitchesClock(list, filter) {
  // A supplied clock contributes its CAPTURE date; the rows in `list` are
  // always folded in too, so the clock is never older than a pitch or a
  // resolution in the list (no negative ages, no row past the window's end).
  const supplied = [filter && filter.clock, list && list.pitchesClock]
    .find((c) => c && (parsePitchDate(c.newestCapture) || parsePitchDate(c.asOf)));
  let captureTimes = [];
  if (supplied) {
    const cap = supplied.newestCapture !== undefined
      ? supplied.newestCapture
      : (supplied.basis === 'capture' ? supplied.asOf : null);
    if (parsePitchDate(cap)) captureTimes = [cap];
  }
  const info = pitchesClockInfo(list, { captureTimes });
  return info.asOf ? { asOf: info.asOf, basis: info.basis } : { asOf: null, basis: null };
}

export function filterRows(submissions, filter) {
  const f = filter || {};
  const status = (f.status || '').toLowerCase();
  const platform = f.platform || '';
  const track = f.track || '';
  const windowKey = f.window || 'all';
  const search = (f.search || '').toLowerCase().trim();
  const list = Array.isArray(submissions) ? submissions : [];

  // The dataset clock — see the header. Never the wall clock.
  const clock = resolvePitchesClock(list, f);
  let cutoff = '';
  let windowUncomputable = false;
  if (windowKey !== 'all') {
    const days = windowKey === '7d' ? 7 : windowKey === '28d' ? 28 : 90;
    if (clock.asOf) {
      cutoff = addDaysIso(clock.asOf, -days);
    } else {
      // Nothing gives a clock, so there is no point to measure a window
      // from — every row is honestly outside it.
      windowUncomputable = true;
    }
  }

  let undatedOutsideWindow = 0;
  const out = list.filter((row) => {
    const statusMatch = status === '' || row.statusKey === status;
    const platformMatch = platform === '' || row.platformKey === platform;
    const trackMatch = track === '' || (
      row.trackKey != null ? row.trackKey === track : row.track === track
    );
    // Search: case-insensitive substring over curator, playlist, track, feedback.
    const searchMatch = !search || (
      (row.curator  && row.curator  !== '—' && row.curator.toLowerCase().includes(search))  ||
      (row.playlist && row.playlist !== '—' && row.playlist.toLowerCase().includes(search)) ||
      (row.track    && row.track.toLowerCase().includes(search))                            ||
      (row.feedback && row.feedback.toLowerCase().includes(search))
    );
    if (!(statusMatch && platformMatch && trackMatch && searchMatch)) return false;
    if (windowKey === 'all') return true;
    if (windowUncomputable) { undatedOutsideWindow++; return false; }
    // Date window on the PARSED pitch date. Unknown date → left out of the
    // window, and counted (never silently dropped).
    const pitched = parsePitchDate(row.datePitched);
    if (pitched == null) { undatedOutsideWindow++; return false; }
    return pitched >= cutoff;
  });
  return stampSlice(out, {
    undatedOutsideWindow,
    windowKey,
    datasetClockIso: clock.asOf,
    datasetClockBasis: clock.basis,
  });
}

// Non-enumerable slice metadata: the array still reads as plain rows.
function stampSlice(arr, meta) {
  for (const [k, v] of Object.entries(meta)) {
    Object.defineProperty(arr, k, { value: v, enumerable: false, configurable: true });
  }
  return arr;
}
function sliceMeta(slice) {
  return {
    undatedOutsideWindow: slice.undatedOutsideWindow || 0,
    windowKey: slice.windowKey || 'all',
    datasetClockIso: slice.datasetClockIso || null,
    datasetClockBasis: slice.datasetClockBasis || null,
  };
}

// "2026-07-16, the newest pitch capture" — how a note names the clock.
// The label comes from the slice's OWN basis ('capture' | 'records'), so a
// clock set by a pitch date on file never calls itself a capture.
function clockPhrase(slice) {
  const iso = slice && slice.datasetClockIso;
  if (!iso) return '';
  const label = pitchesClockBasisLabel(slice.datasetClockBasis);
  return label ? `${iso}, ${label}` : iso;
}

// 2026-09-25 optimize-16 w0i: the same phrase for the view's age chips and
// kanban cards, so every "as of" on the pitching screen names the basis the
// funnel line names (was: the chip always said "the newest pitch capture",
// even when a pitch date on file set the clock).
export function pitchClockPhrase(slice) {
  return clockPhrase(slice);
}

// The window note (MUST-FIX 2: "say so in the window note"). One line naming
// the window AND the date it is counted back from, because that date is the
// dataset clock, not today. null for window 'all' (no window to explain).
//   "Last 90 days, counted back from 2026-07-16, the newest pitch capture — not from today"
//   "Last 7 days can't be measured: no pitch capture or pitch date on file"
export function windowClockNote(slice) {
  if (!slice || !slice.windowKey || slice.windowKey === 'all') return null;
  const label = windowLabel(slice.windowKey);
  if (!slice.datasetClockIso) return `Last ${label} can’t be measured: no pitch capture or pitch date on file`;
  return `Last ${label}, counted back from ${clockPhrase(slice)} — not from today`;
}

// One-line disclosure for pitches a date window left out because their pitch
// date is unknown. `slice` is a filterRows() result. null when nothing was
// left out (window 'all', or every row dated) — the caller renders nothing.
//   "70 pitches with no pitch date are left out of the last 90 days
//    (counted back from 2026-07-16, the newest pitch capture)"
// The window is measured from the dataset clock, so the note names it —
// otherwise a reader assumes "the last 90 days" means real-world today.
// `{ omitClock: true }` drops the parenthetical when the caller already
// prints windowClockNote(slice) on the same line (no clock said twice).
export function windowUndatedNote(slice, { omitClock = false } = {}) {
  const n = slice && Number(slice.undatedOutsideWindow);
  if (!n) return null;
  const noun = n === 1 ? 'pitch with no pitch date is' : 'pitches with no pitch date are';
  const phrase = omitClock ? '' : clockPhrase(slice);
  const clockNote = phrase ? ` (counted back from ${phrase})` : '';
  return `${formatFullNumber(n)} ${noun} left out of the last ${windowLabel(slice.windowKey)}${clockNote}`;
}

// Compute age in days from a datePitched string to `asOf` (a dataset-clock
// date, itself anything parsePitchDate accepts). Returns null when either
// side is absent or invalid.
//
// w0-8 repair round (2026-09-25 optimize-16, r8-curators MUST-FIX 2) — `asOf`
// REPLACES the wall clock (`new Date()`) this function used to read. It is
// the pitch dataset clock (the newest pitch capture for this artist), never
// real-world today. Every filterRows()/applyFilter() result carries it as
// `datasetClockIso`, so a caller holding a slice passes
// `pitchAgeDays(row.datePitched, slice.datasetClockIso)`. With no `asOf`
// the age cannot be measured honestly, so this returns null rather than
// guessing from the machine's own clock.
export function pitchAgeDays(datePitched, asOf) {
  const iso = parsePitchDate(datePitched);
  if (!iso) return null;
  return daysBetweenIso(iso, asOf);
}

// Apply ctx.playlistingFilter to the submissions list, then sort by the active
// sort key/dir. Sorting is stable and in-view (no reload) via the shared
// adapters/table-sort.js stableSort.
// Item 3: 'quiet-curators' preset sorts pending rows, oldest first.
// U-1: rows MISSING the active sort value (adapter placeholder '—' or empty)
// always sink to the BOTTOM regardless of direction (stableSort missingSinks
// default) — '—' (U+2014) compares above any date/name string, which floated
// curator-less pending husks to the top of the default date-desc table.
export function applyFilter(submissions, filter, sort) {
  const filtered = filterRows(submissions, filter);
  if (!sort || !sort.key) return filtered;

  // "Quiet curators" preset: pending rows only — see groupQuietCurators.
  // Dated rows oldest first; rows with no readable pitch date follow as their
  // own "Date unknown" group (each carries pitchDateUnknown: true, and the
  // array a non-enumerable `undatedStart` index where that group begins).
  if (sort.key === 'quiet-curators') {
    const { dated, undated } = groupQuietCurators(filtered);
    const out = stampSlice(dated.concat(undated), sliceMeta(filtered));
    Object.defineProperty(out, 'undatedStart', { value: dated.length, enumerable: false });
    return out;
  }

  const keyFn = (row) => {
    switch (sort.key) {
      case 'curator': return String(row.curator || '').toLowerCase();
      case 'playlist': return String(row.playlist || '').toLowerCase();
      case 'track': return String(row.track || '').toLowerCase();
      case 'platform': return String(row.platformName || '').toLowerCase();
      case 'status': return String(row.statusLabel || '').toLowerCase();
      case 'date': return String(row.datePitched || '');
      // HARD-020: parse to a sortable ISO/empty key — a non-ISO label like
      // "Sep 22, 20" yields '' and sinks last via the missing-value rule,
      // instead of being interleaved by a raw lexicographic compare.
      case 'resolved': return resolvedSortKey(row.dateResolved);
      default: return '';
    }
  };
  // The sorted copy keeps the slice metadata (dataset clock, undated count).
  return stampSlice(stableSort(filtered, keyFn, sort.dir === 'asc' ? 'asc' : 'desc'), sliceMeta(filtered));
}

// w0-8 (2026-09-25 optimize-16) — the follow-up queue never ranks a pitch by a
// guessed age. Pending rows split into:
//   dated   : parseable pitch date, oldest first (ties keep input order)
//   undated : no readable pitch date — their own group, in input order, each
//             returned as a shallow copy with pitchDateUnknown: true
// On the clone DB Elias has 12 pending SubmitHub pitches with an empty
// date_pitched; the old raw-string sort put them after 2026-07-10, i.e. ranked
// them as the NEWEST pitches. `undatedLabel` is the group heading.
export function groupQuietCurators(rows) {
  const dated = [];
  const undated = [];
  (Array.isArray(rows) ? rows : []).forEach((r, i) => {
    if (!r || r.statusKey !== 'pending') return;
    const iso = parsePitchDate(r.datePitched);
    if (iso) dated.push({ r, iso, i });
    else undated.push({ ...r, pitchDateUnknown: true });
  });
  dated.sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : a.i - b.i));
  return {
    dated: dated.map((d) => d.r),
    undated,
    undatedLabel: `Pitched: ${PITCH_DATE_UNKNOWN_LABEL.toLowerCase()}`,
  };
}

// w0-8 (2026-09-25 optimize-16) — pitch rows that look like ANOTHER artist's
// song (music-pitch-misattributed-rows). Pure: the caller supplies the
// catalog from adapters/curator-identity.js buildAttributionCatalog (this
// artist's release titles + every other workspace artist's). Returns a
// banner-ready model for wave 2:
//   {
//     count:      number                // flagged rows
//     flaggedIds: Array<id>             // every flagged row id
//     groups:     Array<{ matchedArtistId, matchedArtistName, track, count,
//                         rowIds, text }>  // one banner line per artist+song
//   }
// Clone DB: Delia Marsh's Groover rows 620–622 ("Middle of Nowhere",
// 2026-06-22, 1 accepted + 2 rejected) → one group, text
// "3 pitches look like Elias Thorne’s “Middle of Nowhere”". Elias's own rows → 0.
// Nothing here moves or hides a row: withoutMisattributed() is the explicit,
// labelled exclusion the view may apply to the headline funnel.
//
// w0-8 repair round (2026-09-25 optimize-16 w0r, MUST-FIX 3): the same model
// the pitching adapter now puts on the view-model as vm.misattribution
// (adapters/curator-identity.js misattributionModel / loadPitchMisattribution),
// so it also carries status: 'checked' and byRowId (per-row flags).
export function computeMisattribution(rows, catalog) {
  return misattributionModel(rows, catalog);
}

// The rows with flagged ids removed, plus the note that says so. Use only
// alongside the banner — the exclusion is always stated.
//   { rows, excluded, note: "Leaves out 3 pitches that look like another artist’s song" | null }
export function withoutMisattributed(rows, misattribution) {
  const list = Array.isArray(rows) ? rows : [];
  const ids = new Set((misattribution && misattribution.flaggedIds) || []);
  if (!ids.size) return { rows: list, excluded: 0, note: null };
  const kept = list.filter((r) => !ids.has(r.id));
  const excluded = list.length - kept.length;
  const note = excluded
    ? `Leaves out ${formatFullNumber(excluded)} ${excluded === 1 ? 'pitch that looks' : 'pitches that look'} like another artist\u2019s song`
    : null;
  return { rows: kept, excluded, note };
}

// ── B6 #42: the page's lead figure — the last 90 days vs the previous 90 ────
// Both windows are counted back from THE PITCH DATASET CLOCK (never today),
// by pitch date: last = [clock − 90 d, clock], previous = [clock − 180 d,
// clock − 90 d). The same cutoff as filterRows' "Last 90 days". The rate is
// THE ONE RATE (accepted ÷ decided, pending excluded) — the same definition
// computeSummary and followups-model approvalRate use. Undated pitches are
// in neither window and are counted, never guessed. Pure.
export const LEAD_WINDOW_DAYS = 90;

function _rateOf(accepted, rejected) {
  const decided = accepted + rejected;
  return decided > 0 ? Math.round((accepted / decided) * 1000) / 10 : null;
}

/**
 * pitchLead(submissions, { clock }) → { ok, asOf, basis, last, prev, undated,
 *   undatedPending, oldest, reason }
 *   last / prev: { from, to, pitched, accepted, rejected, pending, decided, rate }
 *   oldest: the oldest PENDING pitch with a pitch date — { id, curator,
 *     withheld, playlist, url, datePitched, ageDays, platformName } — or null.
 *   undatedPending: pending pitches with NO pitch date. They can never be
 *     `oldest` (their age is unknown, never guessed), so `oldest` is only the
 *     oldest DATED waiting pitch; the view must say so when this is > 0
 *     (2026-10-01 RT-FIX content-5, docs/RETRACE-1.6.md).
 *   undatedPendingAges: [{ text, platformKey }] — the site's own relative age
 *     text ("a year ago", read model `relativeAge`) of each undated waiting
 *     pitch that has one, passed through as text, never turned into a date;
 *     the view names the oldest (RT-FIX rev1 RTC-3).
 */
export function pitchLead(submissions, { clock = null } = {}) {
  const list = Array.isArray(submissions) ? submissions : [];
  const c = resolvePitchesClock(list, { clock });
  if (!c.asOf) {
    return { ok: false, asOf: null, basis: null, last: null, prev: null, undated: 0, undatedPending: 0, undatedPendingAges: [], oldest: null,
      reason: 'No pitch capture or pitch date is on file, so the last 90 days have no end date.' };
  }
  const cut1 = addDaysIso(c.asOf, -LEAD_WINDOW_DAYS);
  const cut2 = addDaysIso(c.asOf, -2 * LEAD_WINDOW_DAYS);
  const blank = (from, to) => ({ from, to, pitched: 0, accepted: 0, rejected: 0, pending: 0, decided: 0, rate: null });
  const last = blank(cut1, c.asOf);
  const prev = blank(cut2, addDaysIso(cut1, -1));
  let undated = 0;
  let undatedPending = 0;
  const undatedPendingAges = [];
  let oldest = null;
  for (const r of list) {
    const d = parsePitchDate(r && r.datePitched);
    const s = r && r.statusKey === 'accepted' ? 'accepted' : (r && r.statusKey === 'rejected' ? 'rejected' : 'pending');
    if (!d) {
      undated += 1;
      if (s === 'pending') {
        undatedPending += 1;
        if (typeof r.relativeAge === 'string' && r.relativeAge.trim()) undatedPendingAges.push({ text: r.relativeAge.trim(), platformKey: r.platformKey || null });
      }
      continue;
    }
    const w = d >= cut1 && d <= c.asOf ? last : (d >= cut2 && d < cut1 ? prev : null);
    if (w) { w.pitched += 1; w[s] += 1; }
    if (s === 'pending' && (!oldest || d < oldest.datePitched || (d === oldest.datePitched && String(r.id) < String(oldest.id)))) {
      const url = typeof r.playlistUrl === 'string' && /^https?:\/\//i.test(r.playlistUrl) ? r.playlistUrl : null;
      oldest = {
        id: r.id,
        curator: r.curatorShown || (r.curator && r.curator !== '—' ? r.curator : null),
        withheld: !!r.curatorWithheld,
        playlist: r.playlist && r.playlist !== '—' ? r.playlist : null,
        url,
        datePitched: d,
        platformName: r.platformName || null,
      };
    }
  }
  for (const w of [last, prev]) { w.decided = w.accepted + w.rejected; w.rate = _rateOf(w.accepted, w.rejected); }
  if (oldest) oldest.ageDays = daysBetweenIso(oldest.datePitched, c.asOf);
  return { ok: true, asOf: c.asOf, basis: c.basis, last, prev, undated, undatedPending, undatedPendingAges, oldest, reason: null };
}
