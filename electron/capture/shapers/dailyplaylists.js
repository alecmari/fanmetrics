'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture shaper — Daily Playlists (PITCHING · READ-ONLY, release 3.6).
//
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  READ-ONLY — the DOM script NEVER clicks. Unlike the extension          ║
// ║  collector (which clicked the "Show Details" expander itself), the      ║
// ║  capture window treats expansion as a USER gesture: the companion       ║
// ║  panel instructs the user to click "Show Details" on each song card,    ║
// ║  and the poll parses whatever detail tables are currently expanded.     ║
// ║  (checklist-spec.js D-note: "the expansion click is a USER gesture —    ║
// ║  we never synthesize it".)                                              ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// Port of extension/collectors/dailyplaylists.js DOM structure knowledge
// (live-verified 2026-06-10/06-15 against Elias Thorne III): song cards are
// container children with exactly 2 child nodes + "Last Submitted" text; an
// expanded detail table is the card's NEXT SIBLING whose text starts with
// "Cover" and which holds open.spotify.com/playlist anchors in 7- or 8-cell rows.
//
// House pattern (mirrors Groover/SubmitHub): the in-page domScript returns RAW
// data only — the cells of each detail row, the dashboard KPI tiles, and the
// per-card aggregate counts. The cell→field MAPPING (curator / track-count /
// saves / date / status) runs main-side in `_mapDetailCells`, which is pure,
// exported, and unit-tested against 7- AND 8-cell fixtures derived from the live
// screenshots. The mapping is DATE-ANCHORED: it locates the DD/MM/YYYY column by
// pattern and reads the two numeric columns relative to it, so it stays correct
// whether the leftmost "Cover" cell renders as one combined cell (7 cells total)
// or two image cells (8 cells total). See discovery-captures/dailyplaylists/.
// ─────────────────────────────────────────────────────────────────────────────

const { createPitchingPayload, normalizePitchStatus } = require('../contract');

const PLATFORM = 'dailyplaylists';

// ── NETWORK MATCHER (spec §2.2 — DP promoted from DOM-only) ──────────────────
//
// Daily Playlists is a Gatsby React SPA over exactly ONE GraphQL endpoint:
// `POST https://api.dailyplaylists.com/graphql`. The census observed 20 JSON
// patterns and consumed ZERO. The entire submission ledger resolves in a single
// round trip as `data.allTrackSubmissions[]` — the "expand every card and scroll
// each table" gesture the checklist demands is collecting BY HAND data that
// already arrived complete in one response.
//
// Because every request hits the same URL, `matches()` CANNOT distinguish the
// queries; it returns one `graphql` role and the real classification happens in
// `shape()` over the parsed body (plus the postData root operation, for
// provenance). This is the documented §2.2 design, not a shortcut.
const GRAPHQL_RE = /(^|\/\/)api\.dailyplaylists\.com\/graphql(\?|$)/;

// The four dashboard KPI tiles, keyed by their on-screen sub-label text
// (live-verified shot 001). Ratings is a Pro-only padlock tile with no number
// and is intentionally absent (SKIP — inaccessible on Free accounts).
const KPI_SUBLABELS = {
  songs:       'Number of songs submitted',
  submissions: 'Number of submissions made',
  approved:    'Number of approved submissions',
  pending:     'Number of pending submissions',
};

// ── DOM script (runs in the page; self-contained; READ-ONLY, NO CLICKS) ──────
// Returns { hydrated, artistName, cardCount, expandedCount, rows, headerStats,
//           cardStats }. Every detail row carries its raw `cells` (cell texts);
// the field mapping happens main-side in _mapDetailCells (testable). Read-only:
// document reads only — no .click(), no .submit(), no fetch, no XHR.
const domScript = `(() => {
  'use strict';
  function parseIntSafe(text) {
    const n = parseInt((text || '').replace(/,/g, '').trim(), 10);
    return isNaN(n) ? null : n;
  }

  const bodyText = document.body ? (document.body.innerText || '') : '';
  const hydrated = bodyText.indexOf('Last Submitted') !== -1;

  // Artist name (profile sidebar): P.ProfileJoinedDate's previous sibling P.
  let artistName = null;
  try {
    const joinedEls = Array.from(document.querySelectorAll('p')).filter(
      (p) => p.className && String(p.className).indexOf('ProfileJoinedDate') !== -1
    );
    if (joinedEls.length) {
      const joinedP = joinedEls[0];
      const prev = joinedP.previousElementSibling;
      if (prev && prev.tagName === 'P') {
        const name = prev.textContent.trim();
        if (name) artistName = name;
      }
      if (!artistName && joinedP.parentElement) {
        const nameP = joinedP.parentElement.querySelector('[class*="ProfileName"]');
        if (nameP) {
          const name = nameP.textContent.trim();
          if (name) artistName = name;
        }
      }
    }
  } catch (_) {}

  // Dashboard KPI tiles (Songs / Submissions / Approved / Pending). Each tile is
  // the SMALLEST element that holds exactly ONE "Number of …" sub-label; its
  // headline number is the first pure-integer line inside it. Visible on load —
  // no expansion needed. Ratings (Pro padlock) has no "Number of …" label and is
  // intentionally never matched.
  const KPI_SUBLABELS = ${JSON.stringify(KPI_SUBLABELS)};
  function readKpi(subLabel) {
    try {
      const els = Array.from(document.querySelectorAll('div, section, article, li'));
      for (const el of els) {
        const t = el.innerText || '';
        if (t.indexOf(subLabel) === -1) continue;
        const lines = t.split('\\n').map((s) => s.trim()).filter(Boolean);
        // Reject containers that wrap MORE than one KPI tile (e.g. the whole
        // header row) — the real tile holds exactly one "Number of …" label.
        const labelCount = lines.filter((l) => l.indexOf('Number of ') === 0).length;
        if (labelCount !== 1) continue;
        for (const line of lines) {
          if (/^[0-9][0-9,]*$/.test(line)) return parseIntSafe(line);
        }
      }
    } catch (_) {}
    return null;
  }
  const headerStats = {
    songs:       readKpi(KPI_SUBLABELS.songs),
    submissions: readKpi(KPI_SUBLABELS.submissions),
    approved:    readKpi(KPI_SUBLABELS.approved),
    pending:     readKpi(KPI_SUBLABELS.pending),
  };

  // Songs container: first direct child's text starts with "Sort by Date".
  const allDivs = Array.from(document.querySelectorAll('div'));
  const container = allDivs.find((el) => {
    if (el.children.length < 2) return false;
    const firstChildText = (el.children[0] && el.children[0].innerText || '').trim();
    return firstChildText.indexOf('Sort by Date') === 0;
  });

  let cardCount = 0;
  let expandedCount = 0;
  const rows = [];
  const cardStats = [];

  if (container) {
    const children = Array.from(container.children);
    let lastCardTitle = null;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const text = child.innerText || '';

      // Song card: exactly 2 children + "Last Submitted" text, not a detail table.
      if (child.children.length === 2 && text.indexOf('Last Submitted') !== -1 && text.indexOf('Cover') !== 0) {
        cardCount++;
        const summaryArea = child.children[0];
        const metricsArea = child.children[1];

        // Title: first <a> inside the summary area (child[0]).
        let title = null;
        try {
          if (summaryArea) {
            const titleLink = summaryArea.querySelector('a');
            if (titleLink) title = titleLink.textContent.trim() || null;
          }
          if (!title) {
            const lines = text.split('\\n').map((l) => l.trim()).filter(Boolean);
            title = lines[0] || null;
          }
        } catch (_) {}
        lastCardTitle = title;

        // Per-card aggregate counts + collaborators + Last Submitted — all
        // visible without expansion (shot 002). Captured at zero user cost.
        try {
          const summaryText = (summaryArea && summaryArea.innerText) || '';
          const sLines = summaryText.split('\\n').map((l) => l.trim()).filter(Boolean);
          let lastSubmittedRaw = null;
          const collaboratorLines = [];
          for (const l of sLines) {
            const lm = l.match(/^Last Submitted\\s+(.+)$/);
            if (lm) { lastSubmittedRaw = lm[1].trim(); continue; }
            if (l === 'Spotify' || l === title) continue;
            collaboratorLines.push(l);
          }
          const metricsText = (metricsArea && metricsArea.innerText) || '';
          const apM = metricsText.match(/Approved\\s+([0-9,]+)/);
          const peM = metricsText.match(/Pending\\s+([0-9,]+)/);
          const deM = metricsText.match(/Declined\\s+([0-9,]+)/);
          cardStats.push({
            trackTitle: title || null,
            collaborators: collaboratorLines.length ? collaboratorLines.join(' ') : null,
            lastSubmittedRaw,
            approved: apM ? parseIntSafe(apM[1]) : null,
            pending:  peM ? parseIntSafe(peM[1]) : null,
            declined: deM ? parseIntSafe(deM[1]) : null,
          });
        } catch (_) {}
        continue;
      }

      // Expanded detail table: next sibling whose text starts with "Cover" and
      // which contains Spotify playlist anchors. Belongs to lastCardTitle. We
      // return each row's RAW cell texts; main-side _mapDetailCells maps them.
      if (text.indexOf('Cover') === 0) {
        const anchors = Array.from(child.querySelectorAll('a[href*="open.spotify.com/playlist"]'));
        if (anchors.length === 0) continue;
        expandedCount++;
        for (const anchor of anchors) {
          try {
            // Walk up to the row element. The detail table renders either 7
            // cells (Cover is one combined cell) or 8 cells (Cover splits into a
            // platform-badge cell + an artwork cell). Accept a tolerant 6–9 to
            // survive minor structure drift; the main-side mapper is anchored to
            // the date column, not to a fixed cell count.
            let rowEl = anchor.parentElement;
            for (let k = 0; k < 6; k++) {
              if (!rowEl) break;
              const cc = rowEl.children.length;
              if (cc >= 6 && cc <= 9) break;
              rowEl = rowEl.parentElement;
            }
            if (!rowEl) continue;
            const cc = rowEl.children.length;
            if (cc < 6 || cc > 9) continue;
            const cells = Array.from(rowEl.children).map((c) => (c.innerText || c.textContent || '').trim());
            rows.push({
              trackTitle: lastCardTitle || 'Unknown',
              playlistUrl: anchor.getAttribute('href') || null,
              playlistName: anchor.textContent.trim() || null,
              cells,
            });
          } catch (_) {}
        }
      }
    }
  }

  return { hydrated, artistName, cardCount, expandedCount, rows, headerStats, cardStats };
})()`;

// ── Main-side helpers ─────────────────────────────────────────────────────────

function _parseIntLoose(text) {
  if (text == null) return null;
  const s = String(text).replace(/,/g, '').trim();
  if (!/^[0-9]+$/.test(s)) return null;
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : null;
}

function _normalizeDate(raw) {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
}

/**
 * Map an expanded detail-row's raw cell texts to pitch fields.
 *
 * The Daily Playlists detail table columns are, left→right:
 *   Cover | Title | Curator | Songs | Followers | Date | Status
 * "Cover" renders as ONE combined cell (7 cells/row) on some layouts and as TWO
 * image cells (8 cells/row) on others — a leading-cell offset that would
 * silently mis-read the two unlabelled numeric columns (Songs/track-count,
 * Followers/saves) if we used fixed indices. Both numeric columns are plain
 * integers, so they cannot be told apart by value; instead we ANCHOR on the
 * invariant Date column (DD/MM/YYYY) and read the two numerics immediately to
 * its left: ...[track-count][saves][DATE][STATUS]. This is correct for 7- AND
 * 8-cell rows. Date and status additionally fall back to a full-row pattern
 * scan; the numerics fall back to fixed positions [4]/[5] only when no date is
 * located. Every unresolved field is COUNTED (issues) rather than dropped.
 *
 * @param {Array<string>} cells - raw cell texts of the row
 * @param {{ playlistName?: string }} [opts] - anchor-derived hints
 * @returns {{ curatorName, playlistName, playlistTrackCount, playlistSaves,
 *             rawDate, rawStatus, issues }}
 */
function _mapDetailCells(cells, opts) {
  const o = opts || {};
  const DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{4}$/;
  const STATUS_RE = /^(accepted|pending|declined)$/i;
  const txt = (Array.isArray(cells) ? cells : []).map((c) => (c == null ? '' : String(c)).trim());
  const issues = {};

  // Status: anchored by pattern; fall back to the fixed [7] slot.
  const statusIdx = txt.findIndex((t) => STATUS_RE.test(t));
  const rawStatus = statusIdx >= 0 ? txt[statusIdx] : (STATUS_RE.test(txt[7] || '') ? txt[7] : null);
  if (!rawStatus) issues.statusParseFails = 1;

  // Date: the canonical row order is …Date, Status, so PREFER the cell
  // immediately LEFT of the status column — this ignores any spurious
  // date-looking value elsewhere in the row (e.g. a follower count that happens
  // to read like DD/MM/YYYY). Fall back to the first DD/MM/YYYY cell, then the
  // historical fixed [6] slot.
  const dateIdx = (statusIdx >= 1 && DATE_RE.test(txt[statusIdx - 1]))
    ? statusIdx - 1
    : txt.findIndex((t) => DATE_RE.test(t));
  const rawDate = dateIdx >= 0 ? txt[dateIdx] : (DATE_RE.test(txt[6] || '') ? txt[6] : null);
  if (!rawDate) issues.dateParseFails = 1;

  // Numerics: the two integer columns immediately LEFT of the date column
  // (track-count then saves). When no date anchor exists, fall back to the
  // historical fixed positions [4]=Songs, [5]=Followers.
  let trackTxt;
  let savesTxt;
  if (dateIdx >= 2) {
    trackTxt = txt[dateIdx - 2];
    savesTxt = txt[dateIdx - 1];
  } else {
    trackTxt = txt[4];
    savesTxt = txt[5];
  }
  const playlistTrackCount = _parseIntLoose(trackTxt);
  const playlistSaves = _parseIntLoose(savesTxt);
  if (playlistTrackCount == null) issues.trackCountFails = 1;
  if (playlistSaves == null) issues.savesFails = 1;

  // Curator: the text column immediately left of the track-count column.
  let curatorName;
  if (dateIdx >= 3) curatorName = txt[dateIdx - 3] || null;
  else curatorName = txt[3] || null;

  // Playlist name: prefer the anchor's own text (most reliable); else the Title
  // column (left of curator).
  const fromAnchor = (o.playlistName && String(o.playlistName).trim()) || null;
  const fromCell = dateIdx >= 4 ? (txt[dateIdx - 4] || null) : (txt[2] || null);
  const playlistName = fromAnchor || fromCell || null;

  return { curatorName, playlistName, playlistTrackCount, playlistSaves, rawDate, rawStatus, issues };
}

// Map a raw detail row { trackTitle, playlistUrl, playlistName, cells } from the
// domScript into the canonical row shape consumed by buildPayload's dedupe map.
function _mapDetailRow(raw) {
  const m = _mapDetailCells(raw.cells, { playlistName: raw.playlistName });
  return {
    trackTitle: raw.trackTitle || 'Unknown',
    playlistName: m.playlistName,
    playlistUrl: raw.playlistUrl || null,
    curatorName: m.curatorName,
    playlistTrackCount: m.playlistTrackCount,
    playlistSaves: m.playlistSaves,
    rawDate: m.rawDate,
    rawStatus: m.rawStatus,
    _issues: m.issues,
  };
}

// ── GraphQL (network) helpers — spec §2.2 ────────────────────────────────────

/**
 * The root operation name from a GraphQL request body.
 *
 * The replay corpus stores request bodies as recorder SUMMARIES with long
 * strings ellipsis-truncated, so the full query text is NOT assertable — but the
 * root operation always survives at the head of the string. Used for provenance
 * and as a cross-check; the authoritative classification is the response body's
 * own `data` keys, which are never truncated at the key level.
 *
 * @returns {string|null}
 */
function _rootOperation(postData) {
  if (typeof postData !== 'string' || !postData) return null;
  let text = postData;
  try {
    const parsed = JSON.parse(postData);
    // An explicit `operationName` is the client's own declared name — prefer it.
    // DP's observed queries are anonymous (`query { allTrackSubmissions … }`), so
    // in practice the ROOT FIELD below is what identifies them, matching how the
    // fixture corpus keys its `family`/`variant`.
    if (parsed && typeof parsed.operationName === 'string' && parsed.operationName) {
      return parsed.operationName;
    }
    if (parsed && typeof parsed.query === 'string') text = parsed.query;
  } catch (_) { /* fall through to a raw scan */ }
  const m = String(text).match(/\b(?:query|mutation)\b[^{]*\{\s*([A-Za-z_][A-Za-z0-9_]*)/);
  return m ? m[1] : null;
}

const _DP_ISO_DAY = (v) => {
  if (v == null) return null;
  const m = String(v).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
};

const _dpNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Composite row identity.
 *
 * ROW IDENTITY IS AN OPEN QUESTION (spec §2.2): the census observed NO
 * submission-row `id` on `allTrackSubmissions[]`. Until one is confirmed, rows
 * key by `(playlist.spotifyId, track.spotifyId, createdAt)` and the run records
 * `dp_missing_submission_id` ONCE so the gap stays visible. If a future capture
 * shows an id field, it takes over as the key — that branch is here already.
 */
function _submissionKey(row) {
  if (row && row.id != null) return `id:${row.id}`;
  const p = (row && row.playlist && row.playlist.spotifyId) || '';
  const t = (row && row.track && row.track.spotifyId) || '';
  const c = (row && row.createdAt) || '';
  return `k:${p}§${t}§${c}`;
}

/** Normalize one `allTrackSubmissions[]` row into the typed record. */
function _normalizeJsonSubmission(row) {
  if (!row || typeof row !== 'object') return null;
  const pl = row.playlist && typeof row.playlist === 'object' ? row.playlist : null;
  const tr = row.track && typeof row.track === 'object' ? row.track : null;
  if (!pl && !tr) return null;
  const artistsArr = (tr && Array.isArray(tr.artistsArr)) ? tr.artistsArr : [];
  return {
    key: _submissionKey(row),
    hasRowId: row.id != null,
    rawStatus: row.status != null ? String(row.status) : null,
    declineReason: row.declineReason != null ? String(row.declineReason) : null,
    isAutomatedSubmission: typeof row.isAutomatedSubmission === 'boolean' ? row.isAutomatedSubmission : null,
    createdAt: row.createdAt != null ? String(row.createdAt) : null,
    createdDay: _DP_ISO_DAY(row.createdAt),
    spotifyUserId: row.spotifyUserId != null ? String(row.spotifyUserId) : null,
    playlistId: pl && pl.id != null ? String(pl.id) : null,
    playlistName: pl && pl.name != null ? String(pl.name) : null,
    playlistOwnerName: pl && pl.ownerName != null ? String(pl.ownerName) : null,
    playlistOwnerSlug: pl && pl.ownerSlug != null ? String(pl.ownerSlug) : null,
    playlistSpotifyId: pl && pl.spotifyId != null ? String(pl.spotifyId) : null,
    playlistSpotifyOwnerId: pl && pl.spotifyOwnerId != null ? String(pl.spotifyOwnerId) : null,
    playlistFollowers: pl ? _dpNum(pl.totalFollowers) : null,
    playlistTracks: pl ? _dpNum(pl.totalTracks) : null,
    trackName: tr && tr.name != null ? String(tr.name) : null,
    trackSpotifyId: tr && tr.spotifyId != null ? String(tr.spotifyId) : null,
    trackArtists: tr && tr.artists != null ? String(tr.artists) : null,
    trackArtistsArr: artistsArr.map((a) => ({
      displayName: a && a.displayName != null ? String(a.displayName) : null,
      spotifyId: a && a.spotifyId != null ? String(a.spotifyId) : null,
    })),
    trackAcceptanceRate: tr ? _dpNum(tr.acceptanceRate) : null,
    trackAcceptedSubmissions: tr ? _dpNum(tr.acceptedSubmissions) : null,
  };
}

function _dpNoteIssue(state, issue) {
  if (!Array.isArray(state._domIssues)) state._domIssues = [];
  if (state._domIssues.some((i) => i && i.type === issue.type)) return; // once per run
  if (state._domIssues.length >= 200) return;
  state._domIssues.push(issue);
}

/**
 * The union of captured submissions, JSON-first.
 *
 * A JSON row ALWAYS wins over a DOM row for the same (track, playlist): the DOM
 * table is a rendering of exactly this data, and re-emitting it would double a
 * submission the ingest keys by (track, playlist, curator, date). A DOM row is
 * kept only when no JSON row covers its pair.
 *
 * @returns {{ json: object[], domRows: object[] }}
 */
function _dpUnionRows(state) {
  const json = [...state.jsonByKey.values()];
  const claimed = new Set();
  for (const j of json) {
    const t = String(j.trackName || '').trim().toLowerCase();
    const p = String(j.playlistName || '').trim().toLowerCase();
    if (t && p) claimed.add(`${t}§${p}`);
  }
  const domRows = [];
  for (const row of state.rowsByKey.values()) {
    const t = String(row.trackTitle || '').trim().toLowerCase();
    const p = String(row.playlistName || '').trim().toLowerCase();
    if (t && p && claimed.has(`${t}§${p}`)) continue;
    domRows.push(row);
  }
  return { json, domRows };
}

/**
 * Coverage for the `detailRows` role (spec §3 CAP-41 + §2.2).
 *
 * The denominator is `dashboardAnalytics.submissions`, and it is the check that
 * will surface silent truncation on a large account: DP's submissions query
 * showed NO limit/offset/cursor at the observed account size, but that is an
 * observation, not a guarantee. `expected: null` until the tile arrives — an
 * honest unknown, never an implied zero.
 */
function _dpDetailCoverage(state) {
  const { json, domRows } = _dpUnionRows(state);
  const expected = state.analytics && state.analytics.submissions != null
    ? state.analytics.submissions : null;
  return {
    observed: json.length + domRows.length,
    expected,
    source: json.length > 0 ? 'api' : 'dom',
  };
}

function createState() {
  return {
    artistName: null,
    cardCount: 0,
    expandedCount: 0,
    headerStats: null,             // { songs, submissions, approved, pending } — latest non-empty poll wins
    cardStatsByTitle: new Map(),   // trackTitle → per-card aggregate (latest poll wins)
    rowsByKey: new Map(),          // dedupe key → mapped row (accumulates as user expands cards)
    // Forensic parse-quality counters, accumulated per UNIQUE captured row
    // (dedup-gated, so a re-poll of the same expanded table never double-counts).
    // §2.2: these now also count JSON FIELD misses, a stronger signal than a DOM
    // miss — a null in the API body is the platform's own answer, not a parse
    // failure of ours.
    unresolved: { dateParseFails: 0, statusParseFails: 0, trackCountFails: 0, savesFails: 0 },
    // ── GraphQL lane (spec §2.2) ─────────────────────────────────────────────
    jsonByKey: new Map(),          // composite key → normalized JSON submission
    analytics: null,               // data.dashboardAnalytics — the denominator
    artistsBySpotifyId: new Map(), // data.allArtists[] roll-up
    userContext: null,             // data.User quota/credit block
    graphqlErrors: 0,              // responses carrying errors[] (satisfy NO role)
    operationsSeen: new Set(),     // root operation names observed (provenance)
    _domIssues: [],                // honesty forensics
  };
}

/**
 * Network matcher. One endpoint, one role — see GRAPHQL_RE. `method` is checked
 * so a stray GET to the same path is not mistaken for a query response.
 */
function matches(url, method) {
  const u = String(url || '');
  if (!GRAPHQL_RE.test(u)) return null;
  if (method != null && String(method).toUpperCase() !== 'POST') return null;
  return 'graphql';
}

/**
 * Feed ONE matched GraphQL response. Classification happens HERE, on the parsed
 * body, because every DP request shares one URL (§2.2).
 *
 * @param {{url:string, method?:string, postData?:string, json:any}} evt
 * @returns {{roles:string[], coverage?:object, degraded?:string[]}|null}
 */
function shape(evt, state) {
  if (!evt || !state) return null;
  if (!matches(evt.url, evt.method)) return null;
  const body = evt.json;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  const op = _rootOperation(evt.postData);
  if (op) state.operationsSeen.add(op);

  // A response carrying errors[] must NEVER partially satisfy a role: an error
  // envelope is a degraded signal, not data (§2.2).
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    state.graphqlErrors++;
    _dpNoteIssue(state, { type: 'dp_graphql_error_envelope', operation: op || null });
    return { roles: [], degraded: ['shaper-errors'] };
  }

  const data = body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

  const roles = [];
  const degraded = [];
  let touched = false;

  // ── data.allTrackSubmissions[] → detailRows (the submission ledger) ─────────
  if (Array.isArray(data.allTrackSubmissions)) {
    touched = true;
    let missingId = false;
    for (const raw of data.allTrackSubmissions) {
      const norm = _normalizeJsonSubmission(raw);
      if (!norm) continue;
      if (!norm.hasRowId) missingId = true;
      if (norm.rawStatus == null) state.unresolved.statusParseFails++;
      if (norm.createdDay == null) state.unresolved.dateParseFails++;
      if (norm.playlistTracks == null) state.unresolved.trackCountFails++;
      if (norm.playlistFollowers == null) state.unresolved.savesFails++;
      const prev = state.jsonByKey.get(norm.key);
      state.jsonByKey.set(norm.key, prev ? { ...prev, ...norm } : norm);
    }
    if (missingId) {
      _dpNoteIssue(state, {
        type: 'dp_missing_submission_id',
        note: 'allTrackSubmissions rows carry no submission id; keyed by (playlist.spotifyId, track.spotifyId, createdAt)',
      });
    }
    if (state.jsonByKey.size > 0) roles.push('detailRows');
  }

  // ── data.dashboardAnalytics → headerStats + the detailRows denominator ──────
  const an = data.dashboardAnalytics;
  if (an && typeof an === 'object' && !Array.isArray(an)) {
    touched = true;
    state.analytics = {
      songs: _dpNum(an.songs),
      submissions: _dpNum(an.submissions),
      approved: _dpNum(an.approved),
      pending: _dpNum(an.pending),
      ratings: _dpNum(an.ratings),
    };
    // JSON wins over the DOM KPI tiles for the same four numbers.
    state.headerStats = {
      songs: state.analytics.songs,
      submissions: state.analytics.submissions,
      approved: state.analytics.approved,
      pending: state.analytics.pending,
    };
    roles.push('headerStats');
  }

  // ── data.allArtists[] → songCards / artist roll-up ──────────────────────────
  if (Array.isArray(data.allArtists) && data.allArtists.length > 0) {
    touched = true;
    for (const a of data.allArtists) {
      if (!a || typeof a !== 'object') continue;
      const id = a.spotifyId != null ? String(a.spotifyId) : (a.displayName != null ? String(a.displayName) : null);
      if (!id) continue;
      state.artistsBySpotifyId.set(id, {
        displayName: a.displayName != null ? String(a.displayName) : null,
        spotifyId: a.spotifyId != null ? String(a.spotifyId) : null,
        spotifyUrl: a.spotifyUrl != null ? String(a.spotifyUrl) : null,
        totalFollowers: _dpNum(a.totalFollowers),
        totalSubmissions: _dpNum(a.totalSubmissions),
      });
      if (!state.artistName && a.displayName) state.artistName = String(a.displayName);
    }
    roles.push('songCards');
  }

  // ── data.User → quota + credit context (no checklist role) ──────────────────
  const user = data.User;
  if (user && typeof user === 'object' && !Array.isArray(user)) {
    touched = true;
    state.userContext = {
      spotifyId: user.spotifyId != null ? String(user.spotifyId) : null,
      displayName: user.displayName != null ? String(user.displayName) : null,
      totalSubmissionsThisWeek: _dpNum(user.totalSubmissionsThisWeek),
      weeklyStandardSubmissionLimit: _dpNum(user.weeklyStandardSubmissionLimit),
      premiumSubmissionTokensAmount: _dpNum(user.premiumSubmissionTokensAmount),
      extraSubmissionsAmount: _dpNum(user.extraSubmissionsAmount),
      smartSubmissionsAmount: _dpNum(user.smartSubmissionsAmount),
      submissionResetDate: user.submissionResetDate != null ? String(user.submissionResetDate) : null,
      availableSubmissionTokenGrants: user.availableSubmissionTokenGrants != null
        ? user.availableSubmissionTokenGrants : null,
      isProMember: typeof user.isProMember === 'boolean' ? user.isProMember : null,
    };
    if (!state.artistName && user.displayName) state.artistName = String(user.displayName);
  }

  if (!touched) return null;

  const out = { roles };
  if (state.jsonByKey.size > 0 || state.rowsByKey.size > 0 || state.analytics) {
    out.coverage = { detailRows: _dpDetailCoverage(state) };
  }
  // §2.2: a submissions list SHORTER than the analytics denominator is the
  // signal that will surface silent truncation on a large account. It is a
  // degraded run with an unknown true denominator, not a complete one.
  const cov = out.coverage && out.coverage.detailRows;
  if (cov && cov.expected != null && cov.observed < cov.expected) {
    degraded.push('denominator-unknown');
  }
  if (degraded.length > 0) out.degraded = degraded;
  return out;
}

/**
 * Turn one normalized JSON submission into the emitted payload row. Field
 * semantics match the DOM lane exactly so both sources land identically.
 */
function _assembleJsonSubmission(j) {
  const day = j.createdDay;
  return {
    trackTitle: j.trackName || 'Unknown',
    // The playlist OWNER is the curator on DP — the same person the detail
    // table's Curator column names.
    curatorName: j.playlistOwnerName || null,
    curatorEmail: null,
    playlistName: j.playlistName || null,
    // Canonical Spotify URL rebuilt from the id the API returned. Not a guess:
    // it is the same href the DOM anchor carries. Omitted when there is no id.
    playlistUrl: j.playlistSpotifyId ? `https://open.spotify.com/playlist/${j.playlistSpotifyId}` : null,
    playlistSaves: j.playlistFollowers != null ? j.playlistFollowers : null,
    playlistTrackCount: j.playlistTracks != null ? j.playlistTracks : null,
    pitchType: 'playlist',
    credits: null,
    status: normalizePitchStatus(PLATFORM, j.rawStatus || ''),
    // DP shows no curator feedback to the artist — correctly null. The decline
    // REASON is a platform-side code, not curator prose; it rides raw.
    feedback: null,
    datePitched: day || null,
    dateResolved: day || null,   // DP exposes no separate resolve date
    commentLink: null,
    raw: {
      source: 'api',
      rawStatus: j.rawStatus || null,
      ...(j.declineReason ? { declineReason: j.declineReason } : {}),
      ...(j.isAutomatedSubmission != null ? { isAutomatedSubmission: j.isAutomatedSubmission } : {}),
      ...(j.createdAt ? { createdAt: j.createdAt } : {}),
      ...(j.spotifyUserId ? { spotifyUserId: j.spotifyUserId } : {}),
      ...(j.playlistId ? { playlistId: j.playlistId } : {}),
      ...(j.playlistSpotifyId ? { playlistSpotifyId: j.playlistSpotifyId } : {}),
      ...(j.playlistSpotifyOwnerId ? { playlistSpotifyOwnerId: j.playlistSpotifyOwnerId } : {}),
      ...(j.playlistOwnerSlug ? { playlistOwnerSlug: j.playlistOwnerSlug } : {}),
      ...(j.trackSpotifyId ? { trackSpotifyId: j.trackSpotifyId } : {}),
      ...(j.trackArtists ? { trackArtists: j.trackArtists } : {}),
      ...(j.trackArtistsArr.length ? { trackArtistsArr: j.trackArtistsArr } : {}),
      ...(j.trackAcceptanceRate != null ? { trackAcceptanceRate: j.trackAcceptanceRate } : {}),
      ...(j.trackAcceptedSubmissions != null ? { trackAcceptedSubmissions: j.trackAcceptedSubmissions } : {}),
    },
  };
}

function _hasHeaderStat(hs) {
  return !!(hs && typeof hs === 'object'
    && (hs.songs != null || hs.submissions != null || hs.approved != null || hs.pending != null));
}

/**
 * Feed one DOM-poll result. Roles per checklist-spec dailyplaylists:
 * songCards (required) / headerStats (optional) / detailRows (required).
 */
function shapeDom(result, state) {
  if (!result || typeof result !== 'object') return null;
  const roles = [];

  if (result.artistName && !state.artistName) state.artistName = result.artistName;
  if (typeof result.cardCount === 'number' && result.cardCount > state.cardCount) {
    state.cardCount = result.cardCount;
  }
  if (typeof result.expandedCount === 'number' && result.expandedCount > state.expandedCount) {
    state.expandedCount = result.expandedCount;
  }
  if (result.hydrated && state.cardCount > 0) roles.push('songCards');

  // Dashboard KPI tiles (optional role). JSON wins: once `dashboardAnalytics`
  // has been observed it owns these four numbers, and a DOM re-read of the same
  // tiles must not overwrite the typed values with scraped text.
  if (_hasHeaderStat(result.headerStats) && !state.analytics) {
    state.headerStats = {
      songs:       result.headerStats.songs != null ? result.headerStats.songs : null,
      submissions: result.headerStats.submissions != null ? result.headerStats.submissions : null,
      approved:    result.headerStats.approved != null ? result.headerStats.approved : null,
      pending:     result.headerStats.pending != null ? result.headerStats.pending : null,
    };
  }
  if (_hasHeaderStat(state.headerStats)) roles.push('headerStats');

  // Per-card aggregate summaries — accumulate by title (latest poll wins).
  if (Array.isArray(result.cardStats)) {
    for (const cs of result.cardStats) {
      if (cs && cs.trackTitle) state.cardStatsByTitle.set(cs.trackTitle, cs);
    }
  }

  // Expanded detail rows. A raw row (carrying `cells`) is mapped main-side; a
  // pre-mapped row (test fixtures / extension parity) is taken as-is. Parse
  // issues are folded into state.unresolved ONLY for newly-seen rows.
  if (Array.isArray(result.rows)) {
    for (const raw of result.rows) {
      if (!raw) continue;
      const row = Array.isArray(raw.cells) ? _mapDetailRow(raw) : raw;
      const key = [row.trackTitle || '', row.playlistName || '', row.curatorName || '', row.rawDate || ''].join('§');
      if (state.rowsByKey.has(key)) continue;
      state.rowsByKey.set(key, row);
      const issues = row._issues;
      if (issues) {
        for (const k of Object.keys(state.unresolved)) {
          if (issues[k]) state.unresolved[k] += issues[k];
        }
      }
    }
  }
  if (state.rowsByKey.size > 0 || state.jsonByKey.size > 0) roles.push('detailRows');

  const out = { roles };
  if (state.jsonByKey.size > 0 || state.rowsByKey.size > 0 || state.analytics) {
    out.coverage = { detailRows: _dpDetailCoverage(state) };
  }
  return out;
}

function buildPayload(state) {
  // JSON wins over the DOM table; `_dpUnionRows` keeps only DOM rows no JSON row
  // already covers, so a submission never doubles when both lanes saw it.
  const { json: jsonRows, domRows } = _dpUnionRows(state);
  const submissions = [];
  for (const j of jsonRows) {
    try { submissions.push(_assembleJsonSubmission(j)); } catch (_) { /* skip malformed */ }
  }
  for (const row of domRows) {
    const datePitched = _normalizeDate(row.rawDate);
    submissions.push({
      trackTitle: row.trackTitle || 'Unknown',
      curatorName: row.curatorName || null,
      curatorEmail: null,
      playlistName: row.playlistName || null,
      playlistUrl: row.playlistUrl || null,
      playlistSaves: row.playlistSaves != null ? row.playlistSaves : null,
      playlistTrackCount: row.playlistTrackCount != null ? row.playlistTrackCount : null,
      pitchType: 'playlist',
      credits: null,
      status: normalizePitchStatus(PLATFORM, row.rawStatus || ''),
      feedback: null, // DP shows no curator feedback to the artist — correctly null.
      datePitched: datePitched || null,
      dateResolved: datePitched, // DP doesn't expose a separate resolve date
      commentLink: null,
    });
  }

  const payload = createPitchingPayload({
    platform: PLATFORM,
    artistRef: {
      id: null,
      url: 'https://dailyplaylists.com/dashboard/',
      name: state.artistName,
    },
    submissions,
  });

  // Forensic blocks (mirrors Groover's payload._bandStats). The sync-import
  // dailyplaylists path persists these into stream_imports.payload_json so the
  // account-level totals and per-song summaries the user sees on load are stored
  // even when only a subset of cards was expanded into detail rows.
  if (_hasHeaderStat(state.headerStats)) payload._headerStats = state.headerStats;
  if (state.cardStatsByTitle.size > 0) {
    payload._songSummaries = Array.from(state.cardStatsByTitle.values()).map((cs) => ({
      trackTitle: cs.trackTitle || null,
      collaborators: cs.collaborators || null,
      lastSubmitted: _normalizeDate(cs.lastSubmittedRaw) || null,
      lastSubmittedRaw: cs.lastSubmittedRaw || null,
      approved: cs.approved != null ? cs.approved : null,
      pending: cs.pending != null ? cs.pending : null,
      declined: cs.declined != null ? cs.declined : null,
    }));
  }
  const hasUnresolved = state.unresolved
    && Object.keys(state.unresolved).some((k) => state.unresolved[k] > 0);
  if (hasUnresolved) payload._honesty = { unresolved: { ...state.unresolved } };

  // §7 dual-emit: everything above keeps its existing shape and semantics; the
  // window/provenance-tagged record rides in a SIBLING key the current ingest
  // ignores and Wave-5 will promote.
  const expected = state.analytics && state.analytics.submissions != null
    ? state.analytics.submissions : null;
  const observed = submissions.length;
  payload.signals = {
    ...(payload.signals && typeof payload.signals === 'object' ? payload.signals : {}),
    tagged: {
      detailRows: {
        observed,
        expected,
        // The denominator is an aggregate tile, not a list envelope — say so.
        denominatorSource: expected != null ? 'api' : null,
        jsonRows: jsonRows.length,
        domRows: domRows.length,
        // Pagination was NEVER observed on this query. That is an observation at
        // the owner's account size, not a guarantee — this flag is what makes a
        // future silent truncation visible instead of silent.
        truncationSuspected: expected != null && observed < expected,
      },
      graphql: {
        operations: [...state.operationsSeen],
        errorEnvelopes: state.graphqlErrors,
      },
      ...(state.analytics ? { dashboardAnalytics: state.analytics } : {}),
      ...(state.userContext ? { userContext: state.userContext } : {}),
      ...(state.artistsBySpotifyId.size
        ? { artists: [...state.artistsBySpotifyId.values()] } : {}),
    },
  };
  if (state._domIssues && state._domIssues.length) {
    payload._captureIssues = { honesty: state._domIssues.slice() };
  }

  return payload;
}

module.exports = {
  platform: PLATFORM,
  kind: 'pitching',
  matchers: [{ id: 'graphql', test: (u) => GRAPHQL_RE.test(String(u || '')) }],
  matches,
  domScript,
  createState,
  shape,
  shapeDom,
  buildPayload,
  // exported for tests
  _rootOperation,
  _submissionKey,
  _normalizeJsonSubmission,
  _dpUnionRows,
  _dpDetailCoverage,
  _normalizeDate,
  _mapDetailCells,
  _mapDetailRow,
};
