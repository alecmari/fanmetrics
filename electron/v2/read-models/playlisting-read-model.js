'use strict';

// Playlisting read model (3.5 rewrite, S6 surfaces).
//
// Returns pitch submission history from `pitch_submissions` (migration 007).
// ARTIST-LEVEL: keys on account_id, never persona-scoped. Streaming/releases
// and pitches are all account-scoped per CLAUDE.md + CONTRACT 2.
//
// House conventions (mirrored from discography-read-model / milestones-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the frozen
//    object itself) so a caller cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//
// Source table (migration 007): pitch_submissions
// Write-model: electron/v2/write-models/pitches.js (not owned by this file)

const { tryDb } = require('../db/helpers/db-safe');
const { listAmazonAlbumPitches } = require('../write-models/amazon-pitches');
const { dedupePitchRows } = require('./_pitch-dedupe');

// Human labels for the pitching platforms (backend-side; the renderer has its
// own platformName but the read model returns a ready label for the unified
// breakdown so the adapter stays thin).
const PLATFORM_LABELS = {
  groover: 'Groover',
  submithub: 'SubmitHub',
  dailyplaylists: 'Daily Playlists',
  spotify: 'Spotify',
  apple: 'Apple Music',
  applemusic: 'Apple Music',
  amazon: 'Amazon Music',
  pandora: 'Pandora',
};
function platformLabel(key) {
  return PLATFORM_LABELS[key] || (key ? key.charAt(0).toUpperCase() + key.slice(1) : '—');
}

function _safeParse(json) {
  if (!json || typeof json !== 'string') return {};
  try { const v = JSON.parse(json); return (v && typeof v === 'object') ? v : {}; }
  catch (_) { return {}; }
}

// ---------------------------------------------------------------------------
// buildPlatformBreakdown(db, accountId, submissionRows) → Array
// ---------------------------------------------------------------------------
// The unified pitching surface (Phase D): per-platform captured aggregates +
// the dashboard's OWN headline totals for honest captured-vs-true reconciliation
// + the per-platform stat blocks each capture-hardening branch persisted but
// deferred displaying (Groover pitch_band_stats, SubmitHub pitch_song/artist_
// stats, Daily Playlists dpHeaderStats/dpSongSummaries). NONE of this is a
// trend — it is a static per-platform snapshot. Additive: a platform with no
// pitches and no stats simply does not appear.
function buildPlatformBreakdown(db, accountId, submissionRows) {
  // 1) Captured aggregates per platform (from pitch_submissions rows we already have).
  const byPlatform = new Map(); // key → { total, accepted, rejected, pending, placements }
  for (const r of submissionRows) {
    const key = r.platform_key || 'unknown';
    if (!byPlatform.has(key)) byPlatform.set(key, { total: 0, accepted: 0, rejected: 0, pending: 0 });
    const a = byPlatform.get(key);
    a.total++;
    const st = (r.status || '').toLowerCase();
    if (st === 'accepted') a.accepted++;
    else if (st === 'rejected') a.rejected++;
    else if (st === 'pending') a.pending++;
  }

  // 2) Groover headline KPIs + scroll-completeness (pitch_band_stats, migration 019).
  //    Latest captured_at per platform_key.
  const bandStatsByPlatform = new Map();
  try {
    const bandRows = db.prepare(`
      SELECT platform_key, feedbacks, shared, share_promise, contacted, grooviz_balance, payload_json, captured_at
        FROM pitch_band_stats WHERE account_id = ?
       ORDER BY captured_at DESC
    `).all(accountId);
    for (const b of bandRows) {
      if (bandStatsByPlatform.has(b.platform_key)) continue; // first = latest
      const pj = _safeParse(b.payload_json);
      const rf = pj && pj.responseFeed && typeof pj.responseFeed === 'object' ? pj.responseFeed : null;
      bandStatsByPlatform.set(b.platform_key, {
        feedbacks: b.feedbacks != null ? Number(b.feedbacks) : null,
        shared: b.shared != null ? Number(b.shared) : null,
        sharePromise: b.share_promise != null ? Number(b.share_promise) : null,
        contacted: b.contacted != null ? Number(b.contacted) : null,
        groovizBalance: b.grooviz_balance != null ? Number(b.grooviz_balance) : null,
        capturedAt: b.captured_at || null,
        responseFeed: rf ? {
          total: rf.total != null ? Number(rf.total) : null,
          captured: rf.captured != null ? Number(rf.captured) : null,
          complete: rf.complete === true,
        } : null,
      });
    }
  } catch (_) { /* table absent on a pre-019 DB — honest: no groover stats */ }

  // 3) SubmitHub per-artist roll-ups + per-song tracking count (migration 021).
  const submithubStats = (() => {
    try {
      const artists = db.prepare(`
        SELECT artist_name, songs_count, approved_count, approval_pct, spent_premium, spent_standard, captured_at
          FROM pitch_artist_stats WHERE account_id = ? AND platform_key = 'submithub'
         ORDER BY (approved_count IS NULL) ASC, approved_count DESC, artist_name ASC
      `).all(accountId);
      const songsTracked = db.prepare(
        "SELECT COUNT(*) AS n FROM pitch_song_stats WHERE account_id = ? AND platform_key = 'submithub'"
      ).get(accountId).n;
      if (!artists.length && !songsTracked) return null;
      let songs = 0, approved = 0, spentPremium = 0, spentStandard = 0;
      const artistRows = artists.map((a) => {
        if (a.songs_count != null) songs += Number(a.songs_count);
        if (a.approved_count != null) approved += Number(a.approved_count);
        if (a.spent_premium != null) spentPremium += Number(a.spent_premium);
        if (a.spent_standard != null) spentStandard += Number(a.spent_standard);
        return {
          name: a.artist_name,
          songs: a.songs_count != null ? Number(a.songs_count) : null,
          approved: a.approved_count != null ? Number(a.approved_count) : null,
          approvalPct: a.approval_pct != null ? Number(a.approval_pct) : null,
          spentPremium: a.spent_premium != null ? Number(a.spent_premium) : null,
          spentStandard: a.spent_standard != null ? Number(a.spent_standard) : null,
        };
      });
      // S2: per-song stats from pitch_song_stats (popularity, credits, approval, genres).
      const songStatRows = (() => {
        try {
          return db.prepare(`
            SELECT slug, track_title, artist_name, popularity_score, popularity_threshold,
                   total_credits, refunded_credits, approved_count, approval_pct,
                   recipients, responses, shared, genres_json
              FROM pitch_song_stats
             WHERE account_id = ? AND platform_key = 'submithub'
             ORDER BY track_title ASC
          `).all(accountId).map((ss) => ({
            slug: ss.slug,
            trackTitle: ss.track_title || null,
            artistName: ss.artist_name || null,
            popularityScore: ss.popularity_score != null ? Number(ss.popularity_score) : null,
            popularityThreshold: ss.popularity_threshold != null ? Number(ss.popularity_threshold) : null,
            totalCredits: ss.total_credits != null ? Number(ss.total_credits) : null,
            refundedCredits: ss.refunded_credits != null ? Number(ss.refunded_credits) : null,
            approvedCount: ss.approved_count != null ? Number(ss.approved_count) : null,
            approvalPct: ss.approval_pct != null ? Number(ss.approval_pct) : null,
            recipients: ss.recipients != null ? Number(ss.recipients) : null,
            responses: ss.responses != null ? Number(ss.responses) : null,
            shared: ss.shared != null ? Number(ss.shared) : null,
            genres: (() => { try { return JSON.parse(ss.genres_json || '[]'); } catch (_) { return []; } })(),
          }));
        } catch (_) { return []; }
      })();
      // Latest capturedAt across all artist rows
      const capturedAt = artists.reduce((best, a) => {
        if (!a.captured_at) return best;
        return (!best || a.captured_at > best) ? a.captured_at : best;
      }, null);
      return { songsTracked: Number(songsTracked), artists: artistRows, songStats: songStatRows, songs, approved, spentPremium, spentStandard, capturedAt };
    } catch (_) { return null; }
  })();

  // 4) Daily Playlists dashboard headline KPIs (dpHeaderStats) + per-song
  //    summaries — stored in the latest dailyplaylists stream_imports payload_json.
  const dpStats = (() => {
    try {
      const row = db.prepare(`
        SELECT payload_json, created_at FROM stream_imports
         WHERE account_id = ? AND service = 'dailyplaylists'
           AND (payload_json LIKE '%dpHeaderStats%' OR payload_json LIKE '%dpSongSummaries%')
         ORDER BY created_at DESC LIMIT 1
      `).get(accountId);
      if (!row) return null;
      const pj = _safeParse(row.payload_json);
      const hs = pj.dpHeaderStats && typeof pj.dpHeaderStats === 'object' ? pj.dpHeaderStats : null;
      const summaries = Array.isArray(pj.dpSongSummaries) ? pj.dpSongSummaries : [];
      if (!hs && !summaries.length) return null;
      // 2026-09-27 optimize-16 W2 integration (u25 B): every stored dashboard
      // snapshot, oldest first, for the Daily Playlists step chart. Reads rows
      // already captured; absent counts stay null (never 0).
      let history = [];
      try {
        history = db.prepare(`
          SELECT payload_json, created_at FROM stream_imports
           WHERE account_id = ? AND service = 'dailyplaylists'
             AND payload_json LIKE '%dpHeaderStats%'
           ORDER BY created_at ASC
        `).all(accountId).map((h) => {
          const x = _safeParse(h.payload_json).dpHeaderStats || {};
          return {
            capturedAt: h.created_at || null,
            submissions: x.submissions != null ? Number(x.submissions) : null,
            approved: x.approved != null ? Number(x.approved) : null,
            pending: x.pending != null ? Number(x.pending) : null,
          };
        });
      } catch (_) { history = []; }
      return {
        capturedAt: row.created_at || null,
        history,
        headerStats: hs ? {
          songs: hs.songs != null ? Number(hs.songs) : null,
          submissions: hs.submissions != null ? Number(hs.submissions) : null,
          approved: hs.approved != null ? Number(hs.approved) : null,
          pending: hs.pending != null ? Number(hs.pending) : null,
        } : null,
        songSummaries: summaries.map((s) => ({
          track: s.trackTitle != null ? s.trackTitle : (s.track != null ? s.track : (s.title != null ? s.title : null)),
          collaborators: s.collaborators != null ? s.collaborators : null,
          lastSubmitted: s.lastSubmitted != null ? s.lastSubmitted : null,
          approved: s.approved != null ? Number(s.approved) : null,
          pending: s.pending != null ? Number(s.pending) : null,
          declined: s.declined != null ? Number(s.declined) : null,
        })),
      };
    } catch (_) { return null; }
  })();

  // 5a) Amazon album-pitch ledger (migration 020). The write-model captures and
  //     persists these rows; until now no read-model surfaced them. We show an
  //     'amazon-pitches' stats block alongside any pitch_submissions rows for amazon.
  //     Honest empty state: no rows → no platform entry added here.
  let amazonPitchStats = null;
  try {
    const amazonPitches = listAmazonAlbumPitches({ accountId });
    if (amazonPitches && amazonPitches.length > 0) {
      const counts = { accepted: 0, rejected: 0, pending: 0 };
      for (const p of amazonPitches) {
        const st = String(p.status || '').toLowerCase();
        if (st === 'accepted') counts.accepted++;
        else if (st === 'rejected') counts.rejected++;
        else counts.pending++;
      }
      // capturedAt from the most recent pitch row
      const latestCapturedAt = amazonPitches.reduce((best, p) => {
        if (!p.captured_at) return best;
        return (!best || p.captured_at > best) ? p.captured_at : best;
      }, null);
      amazonPitchStats = {
        kind: 'amazon-pitches',
        total: amazonPitches.length,
        accepted: counts.accepted,
        rejected: counts.rejected,
        pending: counts.pending,
        capturedAt: latestCapturedAt,
        pitches: amazonPitches.map((p) => ({
          title: p.album_title || p.album_asin || '—',
          status: String(p.status || 'pending'),
          pitchDate: p.pitch_date || null,
        })),
      };
    }
  } catch (_) { /* amazon_album_pitches absent on pre-020 DB — honest no-op */ }

  // 5b) Assemble one entry per platform that has EITHER captured pitches OR stats.
  const keys = new Set([...byPlatform.keys()]);
  if (bandStatsByPlatform.size) for (const k of bandStatsByPlatform.keys()) keys.add(k);
  if (submithubStats) keys.add('submithub');
  if (dpStats) keys.add('dailyplaylists');
  if (amazonPitchStats) keys.add('amazon');

  const out = [];
  for (const key of keys) {
    const cap = byPlatform.get(key) || { total: 0, accepted: 0, rejected: 0, pending: 0 };
    const resolved = cap.accepted + cap.rejected;
    const acceptanceRate = resolved > 0 ? Math.round((cap.accepted / resolved) * 1000) / 10 : null;

    let trueTotal = null;
    let trueTotalSource = null;
    let stats = null;
    let capturedAt = null;

    if (key === 'groover' && bandStatsByPlatform.has('groover')) {
      const bs = bandStatsByPlatform.get('groover');
      stats = { kind: 'groover', ...bs };
      capturedAt = bs.capturedAt || null;
      if (bs.responseFeed && bs.responseFeed.total != null) {
        trueTotal = bs.responseFeed.total;
        trueTotalSource = 'Groover responses';
      }
    } else if (key === 'submithub' && submithubStats) {
      stats = { kind: 'submithub', ...submithubStats };
      capturedAt = submithubStats.capturedAt || null;
      // trueTotal intentionally omitted: songs_count and submission_count are
      // different units; comparing them produces a misleading reconcile badge.
      // The per-song detail is shown in the stats grid ('Songs tracked: N').
    } else if (key === 'dailyplaylists' && dpStats) {
      stats = { kind: 'dailyplaylists', ...dpStats };
      capturedAt = dpStats.capturedAt || null;
      if (dpStats.headerStats && dpStats.headerStats.submissions != null) {
        trueTotal = dpStats.headerStats.submissions;
        trueTotalSource = 'Daily Playlists dashboard';
      }
    } else if (key === 'amazon' && amazonPitchStats) {
      stats = amazonPitchStats;
      capturedAt = amazonPitchStats.capturedAt || null;
    }

    out.push({
      platformKey: key,
      label: platformLabel(key),
      captured: {
        total: cap.total,
        accepted: cap.accepted,
        rejected: cap.rejected,
        pending: cap.pending,
        placements: cap.accepted,
        acceptanceRate,
      },
      // Honest reconciliation: when the dashboard exposes its own total and we
      // captured fewer rows, the view flags the shortfall ("captured N of M").
      trueTotal,
      trueTotalSource,
      reconciled: trueTotal == null ? null : (cap.total >= trueTotal),
      // Per-platform freshness: ISO timestamp of the most recent capture.
      // null when unknown (pre-freshness DB rows or platforms without a stats table).
      capturedAt,
      stats,
    });
  }

  // Stable order: most-captured first, then label.
  out.sort((a, b) => (b.captured.total - a.captured.total) || a.label.localeCompare(b.label));
  return out;
}

// Frozen EMPTY VM. Every early-exit path returns a fresh spread of this so the
// renderer adapter can destructure safely without null-guarding every field.
// Honest defaults: 0 for counts, null for derived ratios (no fabricated values).
const EMPTY_PLAYLISTING = Object.freeze({
  summary: Object.freeze([
    { label: 'Total pitched',      value: 0,    sub: null },
    { label: 'Acceptance rate',    value: null, sub: '0 of 0 resolved' },
    { label: 'Placements',         value: 0 },
    { label: 'Credits spent',      value: 0 },
    { label: 'Cost per placement', value: null },
  ]),
  submissions: Object.freeze([]),
  filters: Object.freeze({
    statuses:  Object.freeze([]),
    platforms: Object.freeze([]),
  }),
  // Unified per-platform pitching breakdown (Phase D). Empty until pitches/stats
  // are captured. Each entry: { platformKey, label, captured, trueTotal,
  // trueTotalSource, reconciled, stats }.
  platformBreakdown: Object.freeze([]),
  // optimize-16 U22: Apple radio / playlist breakouts (NOT pitches) —
  // capture-extras-read-model loadArtistPlacements; filled by loadPlaylisting.
  platformPlacements: null,
  // D5 (2026-09-25 optimize-16 w2pre): { rawRows, uniqueRows, twinsFolded }.
  pitchDedupe: Object.freeze({ rawRows: 0, uniqueRows: 0, twinsFolded: 0 }),
});


/**
 * loadPlaylisting(accountId, opts?) → { summary, submissions, filters, pitchDedupe, … }
 *
 * Loads all pitch submissions for the given account from `pitch_submissions`
 * and folds re-capture twins with dedupePitchRows() (D5, 2026-09-25
 * optimize-16 w2pre): every figure below counts UNIQUE PITCHES, not stored
 * rows. pitchDedupe = { rawRows, uniqueRows, twinsFolded } states the fold.
 * ARTIST-LEVEL: opts is accepted for API symmetry with other read models but
 * is intentionally unused (no personaId scoping — pitches are account-scoped).
 *
 * summary:
 *   - Total pitched        : unique pitches (== pitchDedupe.uniqueRows)
 *   - Acceptance rate      : accepted / (accepted + rejected) as 0..100 number
 *                            or null when 0 resolved; sub = '<accepted>/<resolved>'
 *   - Placements           : unique pitches whose winning status is 'accepted'
 *   - Credits spent        : SUM(credits) over unique pitches (a folded twin's
 *                            credits are the base row's, never added twice)
 *   - Cost per placement   : creditsSpent / placements, null when 0 placements
 *
 * submissions: one per unique pitch, ordered date_pitched DESC NULLS LAST,
 * id DESC (camelCase keys); each carries twinIds (every stored id it stands
 * for — write-side actions must apply to all of them).
 * filters: distinct status values + distinct base platform_key values, both sorted.
 *
 * Returns a frozen EMPTY spread when the DB is unavailable or the account is
 * missing/archived.
 *
 * @param {string} accountId   - UUID of the owning account (required)
 * @param {object} [opts]      - reserved (currently unused)
 * @returns {{ summary: Array, submissions: Array, filters: object }}
 */
// optimize-16 U22: radio stations / playlists that carried the artist or a
// song (Apple Trends breakouts, migration 057) ride on the playlisting VM the
// Music › Playlists screen already loads. They are NOT pitches and never mix
// into submissions or the acceptance figures — a separate key, null when the
// account is missing.
function loadPlaylisting(accountId, _opts) {
  const vm = _loadPlaylistingCore(accountId, _opts);
  let platformPlacements = null;
  try {
    const { loadArtistPlacements } = require('./capture-extras-read-model');
    platformPlacements = loadArtistPlacements(accountId);
  } catch (_) { platformPlacements = null; }
  return { ...vm, platformPlacements };
}

function _loadPlaylistingCore(accountId, _opts) {
  const db = tryDb();
  if (!db) return { ...EMPTY_PLAYLISTING };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY_PLAYLISTING };

  // ------------------------------------------------------------------ rows --
  // Single query — pull every column needed for both the summary and submission
  // list. ORDER BY date_pitched DESC NULLS LAST, id DESC per CONTRACT 2.
  // WU-B6: include `source` so provenance can be surfaced per row.
  const rawRows = db.prepare(`
    SELECT id,
           curator_name,
           curator_email,
           playlist_name,
           playlist_url,
           playlist_saves,
           platform_key,
           status,
           pitch_type,
           track_title,
           date_pitched,
           date_resolved,
           feedback,
           comment_link,
           credits,
           source,
           payload_json,
           release_id
      FROM pitch_submissions
     WHERE account_id = ?
     ORDER BY
       CASE WHEN (date_pitched IS NULL OR date_pitched = '') AND (date_resolved IS NULL OR date_resolved = '') THEN 1 ELSE 0 END ASC,
       COALESCE(NULLIF(date_pitched,''), NULLIF(date_resolved,'')) DESC,
       id DESC
  `).all(accountId);

  // D5 (2026-09-25 optimize-16 w2pre): fold Daily Playlists re-capture twins
  // (curator spelled with and without the "\nStandard" tier line) so every
  // figure below counts one row per real pitch. Read-only — stored rows are
  // untouched; each folded row carries twinIds for write-side actions.
  const dedupe = dedupePitchRows(rawRows);
  const rows = dedupe.rows;
  const pitchDedupe = {
    rawRows: dedupe.rawRows,
    uniqueRows: dedupe.uniqueRows,
    twinsFolded: dedupe.twinsFolded,
  };

  // ------------------------------------------------------------ aggregates --
  let totalPitched = 0;
  let accepted     = 0;
  let resolved     = 0;   // accepted + rejected (pending excluded)
  let creditsSpent = 0;
  let paidPlacements = 0; // DISP-6: accepted placements that actually cost credits

  for (const r of rows) {
    totalPitched++;
    if (r.status === 'accepted') {
      accepted++; resolved++;
      if (r.credits != null && Number(r.credits) > 0) paidPlacements++;
    }
    else if (r.status === 'rejected') { resolved++; }
    // Any non-null integer credits contribution (0 is valid and must be preserved).
    if (r.credits != null) creditsSpent += Number(r.credits);
  }

  const placements = accepted;  // CONTRACT 2: placements = count status=accepted

  // Acceptance rate: null when 0 resolved (no denominator), 0..100 number otherwise.
  const acceptanceRate = resolved > 0
    ? Math.round((accepted / resolved) * 1000) / 10   // one-decimal, matches trends formula
    : null;

  // Cost per placement: credits spent ÷ PAID placements only. DISP-6: dividing
  // by ALL accepted placements diluted the figure ~5x because free Daily
  // Playlists acceptances (0 credits) padded the denominator. null when there
  // are no paid placements (division-by-zero honesty).
  const costPerPlacement = paidPlacements > 0
    ? Math.round((creditsSpent / paidPlacements) * 10) / 10  // one-decimal credit cost
    : null;

  // ------------------------------------------------------------- summary --
  const summary = [
    { label: 'Total pitched',      value: totalPitched,   sub: null },
    // U-3: spell out the denominator — '60/211' beside 'Total pitched 223'
    // read as a mismatch; 'of N resolved' says why pendings are excluded.
    { label: 'Acceptance rate',    value: acceptanceRate, sub: `${accepted} of ${resolved} resolved` },
    { label: 'Placements',         value: placements },
    { label: 'Credits spent',      value: creditsSpent },
    { label: 'Cost per placement', value: costPerPlacement, sub: paidPlacements > 0 ? `${paidPlacements} paid` : 'no paid placements' },
  ];

  // ---------------------------------------------------------- submissions --
  const submissions = rows.map(r => {
    const isPending = r.status && r.status.toLowerCase() === 'pending';
    // Defensive NULL-out: pending rows must never carry a date_resolved value
    // (26 legacy rows had junk date_resolved from a write-path bug). The view
    // already guards this in renderDateResolvedCell, but the canonical fix is
    // here in the read model so compute.js and the adapter both see clean data.
    const dateResolved = isPending ? null : (r.date_resolved != null ? r.date_resolved : null);
    // S1: dateIsResolved is true for resolved rows where date_pitched is empty
    // but date_resolved is present (e.g. all SubmitHub rows). The renderer
    // shows "Resolved <date>" in the Pitched column instead of a dash.
    const dateIsResolved = !isPending && (!r.date_pitched || r.date_pitched === '') && !!dateResolved;
    // S4: parse listen duration from payload_json (SubmitHub activity rows).
    const _pj = _safeParse(r.payload_json);
    // 2026-09-27 optimize-16 W2 integration (u25 C): SubmitHub stores a
    // pending pitch's age as relative text ("4 months ago") in date_resolved.
    // Passed through as text only — never turned into a date.
    const relativeAge = isPending && typeof r.date_resolved === 'string'
      && /^\s*(?:about\s+)?(?:a|an|one|\d+)\s+(?:second|minute|hour|day|week|month|year)s?\s+ago\s*$/i.test(r.date_resolved)
      ? r.date_resolved.trim() : null;
    return {
      id:           r.id,
      // D5: every stored id this pitch stands for (twins included). A Log /
      // reassign / delete action must apply to all of them.
      twinIds:      Array.isArray(r.twinIds) ? r.twinIds.slice() : [r.id],
      curatorName:  r.curator_name  != null ? r.curator_name  : null,
      curatorEmail: r.curator_email != null ? r.curator_email : null,
      playlistName: r.playlist_name ? r.playlist_name : null,
      playlistUrl:  r.playlist_url  != null ? r.playlist_url  : null,
      playlistSaves:r.playlist_saves != null ? Number(r.playlist_saves) : null,
      platformKey:  r.platform_key,
      status:       r.status,
      pitchType:    r.pitch_type    != null ? r.pitch_type    : null,
      trackTitle:   r.track_title   != null ? r.track_title   : null,
      datePitched:  r.date_pitched ? r.date_pitched : null,
      dateResolved,
      dateIsResolved,
      feedback:     r.feedback      != null ? r.feedback      : null,
      commentLink:  r.comment_link  != null ? r.comment_link  : null,
      credits:      r.credits       != null ? Number(r.credits) : null,
      // WU-B6: provenance tag. Default 'extension' for legacy rows where source
      // was not explicitly stored (matches the pitch_submissions 007 default).
      source:       r.source        != null ? r.source        : 'extension',
      // S4: listen duration (SubmitHub only; null for all other platforms).
      listenSeconds: (_pj.listenSeconds != null && typeof _pj.listenSeconds === 'number') ? _pj.listenSeconds : null,
      listenRaw:     (typeof _pj.listenRaw === 'string' && _pj.listenRaw) ? _pj.listenRaw : null,
      relativeAge,
      // u25 C/E: the durable original owner written by reassignPitchRows.
      movedFrom: (_pj.movedFrom && _pj.movedFrom.accountId)
        ? { accountId: String(_pj.movedFrom.accountId), at: _pj.movedFrom.at || null } : null,
    };
  });

  // -------------------------------------------------------------- filters --
  // Distinct status values and base platform_keys, each sorted ascending.
  // Computed from the already-fetched rows (no second query needed).
  const statusSet   = new Set();
  const platformSet = new Set();
  for (const r of rows) {
    if (r.status      != null) statusSet.add(r.status);
    if (r.platform_key != null) platformSet.add(r.platform_key);
  }

  const statuses  = Array.from(statusSet).sort();
  const platforms = Array.from(platformSet).sort();

  // Unified per-platform breakdown + honest captured-vs-true reconciliation +
  // the deferred per-platform stat blocks (Phase D). Additive — existing callers
  // ignore the new key.
  const platformBreakdown = buildPlatformBreakdown(db, accountId, rows);

  return {
    summary,
    submissions,
    filters: { statuses, platforms },
    platformBreakdown,
    // D5 honesty metadata: "233 duplicate rows from re-captures counted once".
    pitchDedupe,
  };
}

// platformLabel exported for reuse by sibling pitching read models (e.g.
// pitch-roi-read-model) so the human-readable platform names stay in one
// place — additive export only, no change to loadPlaylisting's own output.
module.exports = { loadPlaylisting, EMPTY_PLAYLISTING, buildPlatformBreakdown, platformLabel };
