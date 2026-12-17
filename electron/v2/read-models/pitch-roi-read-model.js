'use strict';

// Pitch-ROI read model (DESIGN-SPEC §4.4 Pitching tab, §5 row 5; ledger A2 +
// Curator CRM board A6).
//
// loadPitchRoi(accountId, opts?) composes the pitching ROI ledger: a
// submitted→accepted/rejected/pending funnel (overall + per platform), a
// cost ledger (credits spent/refunded + honest cost-per-acceptance), curator
// scorecards grouped by curator_name, an aging board of pending pitches, and
// a per-song reshape of pitch_song_stats that surfaces the two DATA-INVENTORY
// under-surfaced fields (`shared`, popularity_score/threshold).
//
// SOURCE TABLES (all ARTIST-LEVEL — account_id scoped, never persona-scoped,
// per CLAUDE.md + CONTRACT 2):
//   pitch_submissions   (migration 007) — one row per curator response; the
//                        funnel/curator/aging bases. `credits` is populated
//                        for Groover (refund amount only, on 'expired'→
//                        rejected rows) and SubmitHub (per-response credit
//                        spend from the Activity tab). Daily Playlists never
//                        sets credits (free platform, always NULL).
//   pitch_status_events (migration 015) — accepted/rejected transition log;
//                        NOT used here (loadPitchRoi reads current-state
//                        pitch_submissions rows, not the transition history —
//                        pitch_status_events already has its own notification
//                        surface in notifications-read-model.js).
//   pitch_song_stats    (migration 021, platform_key ALWAYS 'submithub' today
//                        per the migration's own comment) — per-song
//                        aggregates: total_credits is the SAME spend already
//                        summed per-row in pitch_submissions.credits for
//                        submithub, just at song-level granularity instead of
//                        per-curator-response granularity.
//   pitch_artist_stats  (migration 021, submithub-only) — per-artist roll-ups;
//                        not consumed here (curator scorecards group by
//                        curator_name from pitch_submissions, not artist).
//   pitch_band_stats    (migration 019, Groover headline KPIs) — no credits
//                        column at all (grooviz_balance is a reserved/never-
//                        populated dormant field per the migration comment);
//                        not a cost source, so it plays no part in the ledger.
//
// NO-DOUBLE-COUNT RULE (investigated 2026-07-06, pinned by test):
//   SubmitHub's per-curator-response `pitch_submissions.credits` and its
//   per-song `pitch_song_stats.total_credits` measure the SAME underlying
//   credit spend at two different granularities (one row per response vs one
//   row per song). Summing both would double-count every submithub credit.
//   Groover's `pitch_submissions.credits` is a REFUND amount (only set on
//   'expired'→rejected rows, never a spend) and Groover has no pitch_song_stats
//   rows at all (that table is submithub-only per 021's own header comment),
//   so there is nothing to double-count there. Daily Playlists never sets
//   credits on either side.
//   THE RULE THIS FILE IMPLEMENTS:
//     creditsSpent = SUM(pitch_submissions.credits) for every platform EXCEPT
//                    'submithub', PLUS SUM(pitch_song_stats.total_credits)
//                    for platform_key = 'submithub' (the authoritative
//                    per-song aggregate, in place of the per-row credits for
//                    that one platform only).
//   This keeps Groover's refund-credit rows (small negative-ish signal) and
//   any future platform's per-row credits intact, while using SubmitHub's own
//   song-level total (not a re-derived sum of its rows) as its cost source —
//   never both.
//
// House conventions (mirrored from playlisting-read-model.js / comment-intel-
// read-model.js):
//   - tryDb() swallows a missing/un-bootstrapped DB and returns null.
//   - Every early-exit returns a FRESH spread of a frozen EMPTY (never the
//     frozen object itself) so a caller cannot mutate shared state.
//   - Synchronous, parameterized SQL only. No async, no string-built SQL.
//   - `now` is an injected param (default new Date().toISOString()) — same
//     testability seam as coverage-read-model / comment-intel-read-model.
//   - Reuses playlisting-read-model's exported `platformLabel` rather than
//     duplicating the platform → human-label map, and does NOT alter
//     loadPlaylisting's own output.

const { tryDb } = require('../db/helpers/db-safe');
const { DAY_MS } = require('./_date-utils');
const { platformLabel } = require('./playlisting-read-model');
const { parsePitchDate } = require('./_pitch-date');
const { dedupePitchRows, curatorKey } = require('./_pitch-dedupe');

const MAX_CURATORS = 25;
const SUBMITHUB = 'submithub';

function _safeParseArr(json) {
  if (!json || typeof json !== 'string') return [];
  try { const v = JSON.parse(json); return Array.isArray(v) ? v : []; }
  catch (_) { return []; }
}

// Frozen EMPTY VM. Every early-exit path returns a fresh spread of this so the
// renderer adapter can destructure safely without null-guarding every field.
// Honest defaults: 0 for counts, null for derived ratios (no fabricated values).
const EMPTY = Object.freeze({
  funnel: Object.freeze({
    submitted: 0,
    pending: 0,
    accepted: 0,
    rejected: 0,
    acceptRatePct: null,
    perPlatform: Object.freeze([]),
  }),
  costs: Object.freeze({
    creditsSpent: 0,
    creditsRefunded: 0,
    costPerAcceptance: null,
  }),
  curators: Object.freeze([]),
  curatorTotals: Object.freeze({
    curators: 0, shown: 0, accepted: 0, acceptingCurators: 0,
    hiddenCurators: 0, hiddenAccepted: 0, hiddenPitches: 0, unnamedAccepted: 0,
  }),
  aging: Object.freeze([]),
  bySong: Object.freeze([]),
  // D5 (2026-09-25 optimize-16 w2pre): re-capture twins folded before counting.
  pitchDedupe: Object.freeze({ rawRows: 0, uniqueRows: 0, twinsFolded: 0 }),
});

function _freshEmpty() {
  return {
    ...EMPTY,
    funnel: { ...EMPTY.funnel, perPlatform: [] },
    costs: { ...EMPTY.costs },
    curators: [],
    curatorTotals: { ...EMPTY.curatorTotals },
    aging: [],
    bySong: [],
    pitchDedupe: { ...EMPTY.pitchDedupe },
  };
}

// Build one funnel bucket { submitted, pending, accepted, rejected, acceptRatePct }
// from an array of { status } rows.
function _funnelFromRows(rows) {
  let pending = 0, accepted = 0, rejected = 0;
  for (const r of rows) {
    const st = (r.status || '').toLowerCase();
    if (st === 'accepted') accepted++;
    else if (st === 'rejected') rejected++;
    else pending++; // honest bucket: anything not accepted/rejected counts as pending
  }
  const submitted = rows.length;
  const resolved = accepted + rejected;
  const acceptRatePct = resolved > 0 ? Math.round((accepted / resolved) * 1000) / 10 : null;
  return { submitted, pending, accepted, rejected, acceptRatePct };
}

/**
 * loadPitchRoi(accountId, opts?) →
 *   {
 *     funnel: { submitted, pending, accepted, rejected, acceptRatePct,
 *               perPlatform: [{ platformKey, label, submitted, pending,
 *                               accepted, rejected, acceptRatePct }] },
 *     costs: { creditsSpent, creditsRefunded, costPerAcceptance },
 *     curators: [{ name, pitches, accepted, rejected, pending, acceptRatePct,
 *                  lastOutcomeAt, platforms }]  (up to 25, most
 *                  acceptances first — see curatorTotals for the rest),
 *     curatorTotals: { curators, shown, accepted, acceptingCurators, hiddenCurators,
 *                      hiddenAccepted, hiddenPitches, unnamedAccepted },
 *     aging: [{ trackTitle, curator, platform, datePitched, ageDays }]
 *            (pending pitches, oldest first),
 *     bySong: [{ platformKey, slug, trackTitle, artistName, popularityScore,
 *                popularityThreshold, totalCredits, refundedCredits,
 *                approvedCount, approvalPct, recipients, responses, shared,
 *                genres, capturedAt }],
 *   }
 *
 * ARTIST-LEVEL: accountId scoped, never persona-scoped (mirrors
 * playlisting-read-model.js — pitches are account-scoped per CLAUDE.md +
 * CONTRACT 2). Returns a frozen EMPTY spread when the DB is unavailable or
 * the account is missing/archived.
 *
 * @param {string} accountId   - UUID of the owning account (required)
 * @param {object} [opts]
 * @param {string} [opts.now]  - injected "now" ISO instant (OS fallback:
 *   new Date().toISOString()) — used to compute aging.ageDays.
 * @returns {{ funnel: object, costs: object, curators: Array, aging: Array, bySong: Array }}
 */
function loadPitchRoi(accountId, opts = {}) {
  const nowIso = (opts && opts.now) || new Date().toISOString();
  const nowMs = (() => { const t = Date.parse(nowIso); return Number.isFinite(t) ? t : Date.now(); })();

  const db = tryDb();
  if (!db) return _freshEmpty();

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return _freshEmpty();

  // Single query — every pitch_submissions column needed for the funnel,
  // curator scorecards, and aging board.
  const rawRows = db.prepare(`
    SELECT id, platform_key, status, curator_name, track_title, playlist_name,
           date_pitched, date_resolved, credits, release_id, payload_json, feedback
      FROM pitch_submissions
     WHERE account_id = ?
  `).all(accountId);
  // D5 (2026-09-25 optimize-16 w2pre): one row per real pitch — Daily
  // Playlists re-capture twins are folded (read-only; see _pitch-dedupe.js).
  const dedupe = dedupePitchRows(rawRows);
  const rows = dedupe.rows;
  const pitchDedupe = { rawRows: dedupe.rawRows, uniqueRows: dedupe.uniqueRows, twinsFolded: dedupe.twinsFolded };

  // NOTE: intentionally NOT early-exiting when `rows` is empty — bySong reads
  // pitch_song_stats independently of pitch_submissions (a song's Campaigns/
  // Results-tab stats can be captured before or without a matching pitch row),
  // so an account with zero pitch_submissions rows but real pitch_song_stats
  // rows must still surface bySong honestly instead of masking it behind an
  // early EMPTY return. The funnel/costs/curators/aging blocks below all
  // degrade gracefully to their honest empty shapes when `rows` is [].

  // ---------------------------------------------------------------- funnel --
  const overall = _funnelFromRows(rows);

  const byPlatform = new Map(); // platformKey -> rows[]
  for (const r of rows) {
    const key = r.platform_key || 'unknown';
    if (!byPlatform.has(key)) byPlatform.set(key, []);
    byPlatform.get(key).push(r);
  }
  const perPlatform = Array.from(byPlatform.keys()).sort().map((key) => ({
    platformKey: key,
    label: platformLabel(key),
    ..._funnelFromRows(byPlatform.get(key)),
  }));

  const funnel = { ...overall, perPlatform };

  // ----------------------------------------------------------------- costs --
  // NO-DOUBLE-COUNT RULE (see file header): SubmitHub's spend is taken from
  // pitch_song_stats.total_credits (song-level aggregate) INSTEAD OF summing
  // pitch_submissions.credits for submithub rows — the same spend at two
  // granularities. Every other platform sums its own pitch_submissions.credits.
  let creditsSpent = 0;
  for (const r of rows) {
    if (r.platform_key === SUBMITHUB) continue; // excluded: song_stats is authoritative for submithub
    if (r.credits != null) creditsSpent += Number(r.credits);
  }
  let submithubRefunded = 0;
  try {
    const songStatsRows = db.prepare(
      `SELECT total_credits, refunded_credits FROM pitch_song_stats WHERE account_id = ? AND platform_key = ?`
    ).all(accountId, SUBMITHUB);
    for (const s of songStatsRows) {
      if (s.total_credits != null) creditsSpent += Number(s.total_credits);
      if (s.refunded_credits != null) submithubRefunded += Number(s.refunded_credits);
    }
  } catch (_) { /* pitch_song_stats absent on a pre-021 DB — honest: no submithub song-level cost */ }

  // creditsRefunded: SubmitHub's explicit refunded_credits column (song-level)
  // PLUS Groover's refund-amount rows (credits is only ever set on Groover's
  // 'expired' → rejected rows — see contract.js normalizePitchStatus and
  // groover shaper's _parseRefundCredits). Both are genuine refunds, not
  // spend, so they are additive (no double-count risk vs the spend above).
  let grooverRefunded = 0;
  for (const r of rows) {
    if (r.platform_key === 'groover' && r.status === 'rejected' && r.credits != null) {
      grooverRefunded += Number(r.credits);
    }
  }
  const creditsRefunded = submithubRefunded + grooverRefunded;

  const acceptedCount = overall.accepted;
  const costPerAcceptance = acceptedCount > 0
    ? Math.round((creditsSpent / acceptedCount) * 10) / 10
    : null; // honest null — never Infinity/0 fabrication at 0 acceptances

  const costs = { creditsSpent, creditsRefunded, costPerAcceptance };

  // -------------------------------------------------------------- curators --
  // Group by curator_name; exclude null/empty names; require >= 1 resolved
  // outcome (accepted or rejected) so a curator with only pending pitches
  // doesn't clutter the scorecard before there is anything to score.
  // D5: one curator = curatorKey (tier line "\nStandard" dropped, case-folded),
  // so "Steve Marks Music" and "Steve Marks Music\nStandard" are one card. The
  // shown name is the first line of the first spelling seen.
  const byCurator = new Map(); // key -> { name, pitches, accepted, rejected, pending, lastOutcomeAt, platforms:Set }
  for (const r of rows) {
    const key = curatorKey(r.curator_name);
    if (!key) continue;
    if (!byCurator.has(key)) {
      const shown = String(r.curator_name).split(/[\r\n]/)[0].trim();
      byCurator.set(key, { name: shown, pitches: 0, accepted: 0, rejected: 0, pending: 0, lastOutcomeAt: null, platforms: new Set() });
    }
    const c = byCurator.get(key);
    c.pitches++;
    c.platforms.add(r.platform_key || 'unknown');
    const st = (r.status || '').toLowerCase();
    // 2026-09-24 optimize-16 (#32): date_resolved can be display text
    // ("Oct 03, 2025", "4 months ago"); compare the PARSED calendar date so a
    // text row neither wins the lexical max nor leaks a non-date downstream.
    // Relative text parses to null — that outcome is simply undated.
    const resolvedIso = parsePitchDate(r.date_resolved);
    if (st === 'accepted') {
      c.accepted++;
      if (resolvedIso && (!c.lastOutcomeAt || resolvedIso > c.lastOutcomeAt)) c.lastOutcomeAt = resolvedIso;
    } else if (st === 'rejected') {
      c.rejected++;
      if (resolvedIso && (!c.lastOutcomeAt || resolvedIso > c.lastOutcomeAt)) c.lastOutcomeAt = resolvedIso;
    } else {
      c.pending++;
    }
  }

  const scored = Array.from(byCurator.entries())
    .filter(([, c]) => (c.accepted + c.rejected) >= 1)
    .map(([, c]) => {
      const resolved = c.accepted + c.rejected;
      return {
        name: c.name,
        pitches: c.pitches,
        accepted: c.accepted,
        rejected: c.rejected,
        pending: c.pending,
        acceptRatePct: resolved > 0 ? Math.round((c.accepted / resolved) * 1000) / 10 : null,
        lastOutcomeAt: c.lastOutcomeAt,
        platforms: Array.from(c.platforms).sort(),
      };
    })
    // 2026-09-24 optimize-16 (#31): most ACCEPTANCES first, then most pitches,
    // then name — ranked BEFORE the cut. Ranking by pitch count kept 25
    // high-volume curators that covered only 78 of Elias's 120 acceptances; the
    // cap must drop the curators that placed least, not the ones that placed.
    .sort((a, b) => (b.accepted - a.accepted) || (b.pitches - a.pitches) || a.name.localeCompare(b.name));
  const curators = scored.slice(0, MAX_CURATORS);
  const hidden = scored.slice(MAX_CURATORS);
  const sumOf = (list, k) => list.reduce((n, c) => n + c[k], 0);
  // The cut is stated, never silent: how many scored curators exist, how many
  // were returned, and exactly what the uncounted remainder holds. Accepted
  // rows with no curator name are counted separately — they belong to no
  // curator, returned or not.
  let unnamedAccepted = 0;
  for (const r of rows) {
    if ((r.status || '').toLowerCase() === 'accepted' && !(r.curator_name && String(r.curator_name).trim())) unnamedAccepted++;
  }
  const curatorTotals = {
    curators: scored.length,
    shown: curators.length,
    accepted: sumOf(scored, 'accepted'),
    acceptingCurators: scored.filter((c) => c.accepted > 0).length,
    hiddenCurators: hidden.length,
    hiddenAccepted: sumOf(hidden, 'accepted'),
    hiddenPitches: sumOf(hidden, 'pitches'),
    unnamedAccepted,
  };

  // ---------------------------------------------------------------- aging --
  // Pending pitches only, sorted oldest-first (earliest date_pitched first;
  // pitches with no date_pitched sort last since age cannot be honestly
  // computed for them and they should not masquerade as "oldest").
  const pendingRows = rows.filter((r) => (r.status || '').toLowerCase() !== 'accepted' && (r.status || '').toLowerCase() !== 'rejected');
  const aging = pendingRows
    .map((r) => {
      // 2026-09-24 optimize-16 (#32): parse display text ("Oct 03, 2025") to
      // its calendar date; relative text ("4 months ago") stays undated (null)
      // instead of reaching the renderer as a string that is not a date.
      const datePitched = parsePitchDate(r.date_pitched);
      let ageDays = null;
      if (datePitched) {
        const t = Date.parse(`${datePitched}T00:00:00Z`);
        if (Number.isFinite(t)) ageDays = Math.max(0, Math.round((nowMs - t) / DAY_MS));
      }
      return {
        trackTitle: r.track_title || null,
        curator: r.curator_name || null,
        platform: r.platform_key || null,
        datePitched,
        ageDays,
      };
    })
    .sort((a, b) => {
      // Oldest first: unknown dates (null ageDays) sort after every known age.
      if (a.ageDays == null && b.ageDays == null) return 0;
      if (a.ageDays == null) return 1;
      if (b.ageDays == null) return -1;
      return b.ageDays - a.ageDays;
    });

  // --------------------------------------------------------------- bySong --
  // Reshape pitch_song_stats verbatim (all platforms that have rows — today
  // always submithub per the migration's own comment, but the query is not
  // hard-coded to that platform so a future writer needs no read-model change).
  // Surfaces the two DATA-INVENTORY-flagged under-surfaced fields: `shared`
  // (021:35-56 FLAG) and popularity_score/popularity_threshold.
  let bySong = [];
  try {
    const songRows = db.prepare(`
      SELECT platform_key, slug, track_title, artist_name, popularity_score,
             popularity_threshold, total_credits, refunded_credits,
             approved_count, approval_pct, recipients, responses, shared,
             genres_json, captured_at
        FROM pitch_song_stats
       WHERE account_id = ?
       ORDER BY track_title ASC
    `).all(accountId);
    bySong = songRows.map((s) => ({
      platformKey: s.platform_key,
      slug: s.slug,
      trackTitle: s.track_title || null,
      artistName: s.artist_name || null,
      popularityScore: s.popularity_score != null ? Number(s.popularity_score) : null,
      popularityThreshold: s.popularity_threshold != null ? Number(s.popularity_threshold) : null,
      totalCredits: s.total_credits != null ? Number(s.total_credits) : null,
      refundedCredits: s.refunded_credits != null ? Number(s.refunded_credits) : null,
      approvedCount: s.approved_count != null ? Number(s.approved_count) : null,
      approvalPct: s.approval_pct != null ? Number(s.approval_pct) : null,
      recipients: s.recipients != null ? Number(s.recipients) : null,
      responses: s.responses != null ? Number(s.responses) : null,
      shared: s.shared != null ? Number(s.shared) : null,
      genres: _safeParseArr(s.genres_json),
      capturedAt: s.captured_at || null,
    }));
  } catch (_) { /* pitch_song_stats absent on a pre-021 DB — honest empty bySong */ }

  return { funnel, costs, curators, curatorTotals, aging, bySong, pitchDedupe };
}

module.exports = { loadPitchRoi, EMPTY };
