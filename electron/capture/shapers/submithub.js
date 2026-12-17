'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture shaper — SubmitHub (PITCHING · READ-ONLY, release 3.6).
//
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  READ-ONLY — the DOM script NEVER clicks "PROMOTE", "/submit",          ║
// ║  "/promotion?song=…", "CLICK HERE" (press-quotes / ChatGPT summary),    ║
// ║  "More detail" expanders, or anything that sends a pitch / spends        ║
// ║  credits. It only READS already-rendered DOM and returns structured data.║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// SubmitHub is a Meteor app — data renders via DDP into the DOM; there is no
// replayable JSON API (shaper.matches() returns null for every URL, so the CDP
// observer never intercepts SubmitHub traffic). ALL collection is the read-only
// DOM poll (capture-host.js _startDomPoll → wc.executeJavaScript(domScript,
// false)). The script dispatches on the current route the USER navigated to:
//
//   /  ·  /submissions            → song list                 (role songList)
//   /song/<slug>?view=activity    → per-curator response blocks(role activityBlocks)
//   /song/<slug>?view=results     → Spotify Popularity Score   (role resultsStats, opt)
//   /song/<slug>?view=campaigns   → per-song campaign stats     (opportunistic)
//   /activity                     → global response feed        (opportunistic)
//   /my-artists                   → per-artist roll-ups         (role myArtists, opt)
//
// Discovery: 12 full-page screenshots walked live 2026-06-15
// (discovery-captures/submithub/) + docs/handoffs/submithub-sync-handoff.md.
//
// ATTRIBUTION (multi-artist): one SubmitHub login hosts MANY artists (e.g. Elias
// Thorne III + Delia Marsh). artistRef.name is therefore left NULL — the login
// name must NOT gate the payload-level attribution guard. Instead EVERY emitted
// submission carries a top-level `artist` (the per-song artist), and sync-import
// skips rows whose artist does not belong to the active account. Per-song /
// per-artist stat rows carry the same `artist` tag for the same reason.
// ─────────────────────────────────────────────────────────────────────────────

const { createPitchingPayload, normalizePitchStatus } = require('../contract');

const PLATFORM = 'submithub';

// Listen-duration parser — "Declined after 2 minutes, 25 seconds (MP3)" /
// "Approved after 45 seconds (stream)". Defined ONCE here (as source text) so it
// is unit-testable on the main side (exported as _listenFnSrc) AND injected
// verbatim into the in-page domScript below — a single source of truth, no
// divergent copies. The capture group is GREEDY up to the last time-unit word so
// multi-unit strings ("2 minutes, 25 seconds" → 145s) are not truncated to the
// first unit. Returns { raw, seconds, format }.
const LISTEN_FN_SRC = `function extractListen(s) {
    const out = { raw: null, seconds: null, format: null };
    if (!s) return out;
    const m = s.match(/\\b(?:approved|declined|saved|listened|skipped)\\s+after\\s+([0-9][^()\\n]*(?:seconds?|secs?|minutes?|mins?|hours?))\\s*(?:\\(([^)]+)\\))?/i);
    if (!m) return out;
    out.raw = m[1].trim();
    out.format = m[2] ? m[2].trim() : null;
    let secs = 0, ok = false;
    const h = out.raw.match(/(\\d+)\\s*hours?/i); if (h) { secs += Number(h[1]) * 3600; ok = true; }
    const mi = out.raw.match(/(\\d+)\\s*(?:minutes?|mins?)/i); if (mi) { secs += Number(mi[1]) * 60; ok = true; }
    const se = out.raw.match(/(\\d+)\\s*(?:seconds?|secs?)/i); if (se) { secs += Number(se[1]); ok = true; }
    out.seconds = ok ? secs : null;
    return out;
  }`;

// ── DOM script (runs in the page; self-contained; READ-ONLY) ─────────────────
// Returns { route, accountName, songs?|songCtx?|responses?|results?|campaigns?|
//           feed?|artists? } depending on the route the user is on.
const domScript = `(() => {
  'use strict';
  function parseNum(text) {
    if (text == null) return null;
    const cleaned = String(text).replace(/,/g, '').trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  function txt(el) { return el ? (el.innerText || '').trim() : ''; }

  // Listen-duration parser — injected from LISTEN_FN_SRC (single source of truth,
  // unit-tested main-side). Returns { raw, seconds, format }.
  ${LISTEN_FN_SRC}

  // One curator-response block (.box.mrg-bottom-30). Shared by the per-song
  // Activity tab and the global /activity feed; readSong=true also extracts the
  // song (artist – title – slug) that the feed shows per row.
  function parseResponseBox(box, readSong) {
    try {
      const curatorAnchor = box.querySelector('.blog-title a.purple-link') || box.querySelector('.blog-title a') || box.querySelector('a.purple-link');
      let curatorName = curatorAnchor ? txt(curatorAnchor).split('\\n')[0].trim() : '';
      if (!curatorName) {
        const bt = box.querySelector('.blog-title');
        if (bt) curatorName = txt(bt).split('\\n')[0].trim();
      }
      if (!curatorName) return null;
      const typeSpan = box.querySelector('.blog-title .mrg-right-05');
      const curatorType = typeSpan ? txt(typeSpan) : '';
      const creditsSpan = box.querySelector('.mrg-right-05.lowercase');
      const creditsText = creditsSpan ? txt(creditsSpan) : '';
      const creditsMatch = creditsText.match(/^(\\d+)/);
      const credits = creditsMatch ? parseNum(creditsMatch[1]) : null;
      const approvedEl = box.querySelector('span.action.approved');
      const declinedEl = box.querySelector('span.action.declined');
      const rawStatus = approvedEl ? 'Approved' : declinedEl ? 'Declined' : 'pending';
      const statusEl = approvedEl || declinedEl;
      let date = null;
      if (statusEl) {
        const statusParent = statusEl.closest('div');
        if (statusParent) {
          const dateEls = statusParent.querySelectorAll('span.small.grey-text.mrg-left-05');
          if (dateEls.length > 0) date = txt(dateEls[dateEls.length - 1]) || null;
        }
      }
      if (!date) {
        const tsEl = box.querySelector('a.table-action-timestamp');
        if (tsEl) date = txt(tsEl) || null;
      }
      const feedbackEl = box.querySelector('.red-box.pad-10, .teal-box.pad-10');
      let feedback = null;
      if (feedbackEl) {
        let raw = txt(feedbackEl);
        raw = raw.replace(/^MANAGE\\s*/i, '').trim();
        raw = raw.replace(/\\s*Translate\\s*$/i, '').trim();
        feedback = raw || null;
      }
      let playlistName = null, playlistUrl = null, playlistSaves = null;
      if (rawStatus === 'Approved') {
        const playlistAnchor = box.querySelector('.purple-box a[href*="/playlist/"]');
        if (playlistAnchor) {
          const playlistText = txt(playlistAnchor);
          const savesMatch = playlistText.match(/\\((\\d[\\d,]*)\\s+followers/);
          playlistSaves = savesMatch ? parseNum(savesMatch[1]) : null;
          playlistName = playlistText.replace(/\\s*\\(.*$/, '').trim() || null;
          const rawHref = playlistAnchor.getAttribute('href') || '';
          if (rawHref.indexOf('http') === 0) playlistUrl = rawHref;
          else if (rawHref) playlistUrl = location.origin + rawHref;
        }
      }
      // Listen duration before the curator's decision ("Declined after N min").
      const listen = extractListen(box.innerText || '');
      const resp = {
        curatorName, curatorType, credits, date, rawStatus, feedback,
        playlistName, playlistUrl, playlistSaves,
        listenSeconds: listen.seconds, listenRaw: listen.raw, listenFormat: listen.format,
      };
      if (readSong) {
        const songLink = box.querySelector('a[href*="/song/"]');
        if (songLink) {
          const sTxt = txt(songLink);
          const href = songLink.getAttribute('href') || '';
          const sm = href.match(/\\/song\\/([^?/]+)/);
          resp.slug = sm ? sm[1] : null;
          const parts = sTxt.split(/\\s[-–—]\\s/);
          if (parts.length >= 2) { resp.artist = parts[0].trim(); resp.trackTitle = parts.slice(1).join(' - ').trim() || null; }
          else { resp.trackTitle = sTxt || null; }
        }
        if (!resp.date) {
          const dm = (box.innerText || '').match(/([A-Z][a-z]{2,8}\\.?\\s+\\d{1,2},\\s+\\d{4})/);
          if (dm) resp.date = dm[1];
        }
      }
      return resp;
    } catch (_) { return null; }
  }

  let accountName = null;
  try {
    const Meteor = window.Meteor;
    if (Meteor && typeof Meteor.user === 'function') {
      const user = Meteor.user();
      if (user) accountName = (user.username || (user.profile && user.profile.name) || (user.emails && user.emails[0] && user.emails[0].address) || '').trim() || null;
    }
  } catch (_) {}

  const path = location.pathname;
  const qs = location.search;

  // ── HOME (/) and SUBMISSIONS list — identical li.collection-item.avatar DOM ──
  if (path === '/' || path === '/submissions' || path === '/submissions/') {
    const songs = [];
    try {
      document.querySelectorAll('LI.collection-item.avatar').forEach((li) => {
        try {
          const artistLink = li.querySelector('a[href*="/artist/"]');
          const artist = artistLink ? txt(artistLink) : '';
          const songLinks = Array.from(li.querySelectorAll('a[href*="/song/"]'));
          const primary = songLinks.find((a) => !(a.getAttribute('href') || '').includes('view='));
          if (!primary) return;
          const title = txt(primary);
          const href = primary.getAttribute('href') || '';
          const slugMatch = href.match(/\\/song\\/([^?/]+)/);
          if (!slugMatch) return;
          const slug = slugMatch[1];
          const actLink = li.querySelector('a[href*="view=activity"]');
          const responses = actLink ? parseNum(txt(actLink)) : null;
          const campLink = li.querySelector('a[href*="view=campaigns"]');
          const recipients = campLink ? parseNum(txt(campLink)) : null;
          const rowText = li.innerText || '';
          const approved = parseNum((rowText.match(/Approved[^)]*\\)\\s*(\\d[\\d,]*)/) || [])[1]);
          const shared = parseNum((rowText.match(/\\((\\d[\\d,]*)\\s+shared\\)/) || [])[1]);
          if (title) songs.push({ artist, title, slug, recipients, responses, approved, shared });
        } catch (_) {}
      });
    } catch (_) {}
    return { route: 'submissions', songs, accountName };
  }

  // ── SONG DETAIL — view dispatched by query string ───────────────────────────
  if (path.indexOf('/song/') === 0) {
    const slugMatch = path.match(/\\/song\\/([^/?]+)/);
    const slug = slugMatch ? slugMatch[1] : null;
    let artistName = null, trackTitle = null;
    try {
      const content = document.querySelector('.campaign-box-content');
      if (content) {
        const titleEl = content.querySelector('.title');
        const subTitleEl = content.querySelector('.sub-title');
        if (titleEl) artistName = txt(titleEl) || null;
        if (subTitleEl) trackTitle = txt(subTitleEl) || null;
      }
    } catch (_) {}
    if (!trackTitle || !artistName) {
      try {
        const raw = document.title.replace(/\\s*\\|\\s*SubmitHub\\s*$/i, '').trim();
        const dashIdx = raw.indexOf(' - ');
        if (dashIdx >= 0) {
          if (!artistName) artistName = raw.slice(0, dashIdx).trim() || null;
          if (!trackTitle) trackTitle = raw.slice(dashIdx + 3).trim() || null;
        } else if (!trackTitle) trackTitle = raw || null;
      } catch (_) {}
    }
    const songCtx = { slug, artistName, trackTitle };

    // RESULTS tab — Spotify Popularity Score (NO curator blocks live here; the
    // old guard let the poll fire but the parser read nothing — the structural
    // gap this fixes).
    if (qs.indexOf('view=results') !== -1) {
      let popularityScore = null, popularityThreshold = null;
      try {
        const statsEl = document.querySelector('.statistics, .statistics-section, .stats, .stats-section');
        const scope = (statsEl && statsEl.innerText) || (document.body && document.body.innerText) || '';
        if (/popularity score/i.test(scope)) {
          const m = scope.match(/Current Score:\\s*(\\d+)/i);
          if (m) popularityScore = parseNum(m[1]);
          const t = scope.match(/over\\s+(\\d+)\\s+(?:triggers|to trigger|points)/i);
          if (t) popularityThreshold = parseNum(t[1]);
        }
      } catch (_) {}
      return { route: 'results', songCtx, results: { popularityScore, popularityThreshold }, accountName };
    }

    // CAMPAIGNS tab — per-song summary stats + campaign genres.
    if (qs.indexOf('view=campaigns') !== -1) {
      let totalResponses = null, totalCredits = null, refundedCredits = null, approvedCount = null, approvalPct = null;
      const genres = [];
      try {
        const tables = Array.from(document.querySelectorAll('table'));
        // Summary stats table: header row (Responses / Credits used / Approved)
        // + a value row, mapped by column index (robust to label re-ordering).
        for (const tbl of tables) {
          if ((tbl.innerText || '').toLowerCase().indexOf('credits used') === -1) continue;
          const rows = Array.from(tbl.querySelectorAll('tr'));
          if (rows.length < 2) continue;
          const headers = Array.from(rows[0].querySelectorAll('th,td')).map((c) => txt(c).toLowerCase());
          const values = Array.from(rows[1].querySelectorAll('th,td')).map((c) => txt(c));
          const get = (label) => { const i = headers.findIndex((h) => h.indexOf(label) !== -1); return i >= 0 ? values[i] : null; };
          const respCell = get('responses');
          const credCell = get('credits used');
          const apprCell = get('approved');
          if (respCell != null) totalResponses = parseNum((respCell.match(/\\d[\\d,]*/) || [])[0]);
          if (credCell != null) {
            totalCredits = parseNum((credCell.match(/\\d[\\d,]*/) || [])[0]);
            const rm = credCell.match(/(\\d[\\d,]*)\\s*refunded/i);
            refundedCredits = rm ? parseNum(rm[1]) : null;
          }
          if (apprCell != null) {
            approvedCount = parseNum((apprCell.match(/\\d[\\d,]*/) || [])[0]);
            const pm = apprCell.match(/\\((\\d[\\d.]*)%\\)/);
            approvalPct = pm ? parseNum(pm[1]) : null;
          }
          break;
        }
        // Campaign rows table: collect the Genres column.
        for (const tbl of tables) {
          const rows = Array.from(tbl.querySelectorAll('tr'));
          if (!rows.length) continue;
          const headers = Array.from(rows[0].querySelectorAll('th,td')).map((c) => txt(c).toLowerCase());
          const gi = headers.findIndex((h) => h.indexOf('genre') !== -1);
          if (gi < 0) continue;
          for (let r = 1; r < rows.length; r++) {
            const cells = Array.from(rows[r].querySelectorAll('th,td'));
            if (gi < cells.length) {
              txt(cells[gi]).split(/,/).forEach((x) => { const v = x.trim(); if (v && genres.indexOf(v) === -1) genres.push(v); });
            }
          }
          break;
        }
      } catch (_) {}
      return { route: 'campaigns', songCtx, campaigns: { totalResponses, totalCredits, refundedCredits, approvedCount, approvalPct, genres }, accountName };
    }

    // ACTIVITY tab — per-curator response blocks (the canonical pitch ledger).
    if (qs.indexOf('view=activity') !== -1) {
      const responses = [];
      try {
        document.querySelectorAll('.box.mrg-bottom-30').forEach((box) => {
          const r = parseResponseBox(box, false);
          if (r) responses.push(r);
        });
      } catch (_) {}
      return { route: 'activity', songCtx, responses, accountName };
    }

    // Any other song view (?view=song metadata / edit / default) → SKIP. Release
    // date + duration live here but are SubmitHub form fields (and already
    // sourced from streaming captures); not pitching analytics.
    return { route: 'other', accountName };
  }

  // ── GLOBAL ACTIVITY FEED (/activity) — per-submission cards (alt capture) ───
  if (path === '/activity' || path === '/activity/') {
    const feed = [];
    try {
      document.querySelectorAll('.box.mrg-bottom-30').forEach((box) => {
        const r = parseResponseBox(box, true);
        if (r && r.curatorName) feed.push(r);
      });
    } catch (_) {}
    return { route: 'feed', feed, accountName };
  }

  // ── MY ARTISTS (/my-artists) — per-artist roll-up cards ─────────────────────
  if (path === '/my-artists' || path === '/my-artists/') {
    const artists = [];
    try {
      const candidates = [];
      document.querySelectorAll('div, li').forEach((node) => {
        const t = (node.innerText || '').trim();
        if (!t || t.length > 400) return;
        if (!/\\bSongs\\b/i.test(t) || !/\\bApproved\\b/i.test(t) || !/\\bSpent\\b/i.test(t)) return;
        candidates.push({ node, t, len: t.length });
      });
      // Smallest (most specific) cards first so an outer wrapper holding BOTH
      // cards is skipped once each artist name is already claimed.
      candidates.sort((a, b) => a.len - b.len);
      const seen = {};
      for (const c of candidates) {
        const t = c.t;
        let name = null;
        for (const line of t.split('\\n')) {
          const l = line.trim();
          if (l && !/^(Songs|Approved|Spent)\\b/i.test(l) && !/^\\d/.test(l)) { name = l; break; }
        }
        if (!name || seen[name.toLowerCase()]) continue;
        seen[name.toLowerCase()] = true;
        const songsM = t.match(/Songs\\s*:?\\s*(\\d[\\d,]*)/i);
        const apprM = t.match(/Approved\\s*:?\\s*(\\d[\\d,]*)\\s*\\((\\d[\\d.]*)%\\)/i);
        const spentM = t.match(/Spent\\s*:?\\s*(\\d[\\d,]*)\\s*premium[,;\\s]*(\\d[\\d,]*)\\s*standard/i);
        artists.push({
          artistName: name,
          songs: songsM ? parseNum(songsM[1]) : null,
          approved: apprM ? parseNum(apprM[1]) : null,
          approvalPct: apprM ? parseNum(apprM[2]) : null,
          spentPremium: spentM ? parseNum(spentM[1]) : null,
          spentStandard: spentM ? parseNum(spentM[2]) : null,
        });
      }
    } catch (_) {}
    return { route: 'artists', artists, accountName };
  }

  return { route: 'other', accountName };
})()`;

// ── Main-side helpers ─────────────────────────────────────────────────────────

function _normalizePitchType(rawType) {
  const t = (rawType || '').toLowerCase();
  if (t.includes('playlist')) return 'playlist';
  if (t.includes('blog')) return 'blog';
  if (t.includes('radio')) return 'radio';
  return 'other';
}

function _num(v) { return (v === null || v === undefined || Number.isNaN(v)) ? null : v; }

// HARD-020: SubmitHub renders a curator-response date as a raw DOM string —
// either an absolute date ('Sep 22, 2025') or a relative phrase ('a year ago',
// '2 days ago'). Both were stored verbatim, so the renderer's slice(0,10) mangled
// them ('Sep 22, 20') and they sorted ABOVE every ISO date lexically. Normalize
// to ISO YYYY-MM-DD here, at the single point where dateResolved is assigned.
//
// Rules (honesty-first — never fabricate a date we can't pin down):
//   • Already ISO ('2025-09-22', '2025-09-22T…') → slice to the YYYY-MM-DD.
//   • Absolute calendar date that carries a 4-digit year ('Sep 22, 2025',
//     'September 22, 2025', '22 Sep 2025', '9/22/2025') → parse to UTC ISO.
//   • Relative phrases ('a year ago', '2 days ago', 'yesterday', 'just now') →
//     null. There is no trustworthy anchor to resolve them against; a guessed
//     date is data corruption, an honest null is not.
//   • Anything unparseable → null.
const _ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;
function _normalizeResolvedDate(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  // Fast path: already ISO (optionally with a time component).
  const iso = s.match(_ISO_DATE_RE);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  // Reject relative phrases outright (no honest anchor). A real absolute date
  // always carries an explicit 4-digit year; relative SubmitHub strings never do.
  if (!/\b\d{4}\b/.test(s) || /\bago\b|yesterday|today|tomorrow|just now|moments?/i.test(s)) {
    return null;
  }
  // Absolute date with a year — parse via Date and re-emit from UTC components so
  // the calendar day can't shift under a local timezone.
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  const y = d.getUTCFullYear();
  if (!Number.isFinite(y) || y < 1970 || y > 2999) return null;
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

// ═════════════════════════════════════════════════════════════════════════════
// PASSIVE WEBSOCKET LANE (spec §2.3 + §5) — Meteor DDP over SockJS
// ═════════════════════════════════════════════════════════════════════════════
//
// SubmitHub has effectively no HTTP JSON: the census kept exactly TWO bodies
// worth keeping from a whole walkthrough (`api/get-share-data` and the
// `sockjs/info` handshake). All real submission data travels over the
// SockJS/WebSocket DDP channel. This lane READS INBOUND FRAMES ONLY.
//
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  OBSERVE-ONLY. Nothing here sends a frame, subscribes, calls a method,   ║
// ║  or replies. The observer deliberately does not handle the CDP           ║
// ║  outbound-frame event at all, so a frame the PAGE sent is never even     ║
// ║  seen here — outbound frames can carry credentials and recording them    ║
// ║  buys nothing. The lane has no write path to disguise, so there is no    ║
// ║  stealth engineering anywhere in it.                                     ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// ── HONEST STATUS OF THIS CODE ───────────────────────────────────────────────
// The census recorded NO decoded frame bodies — the recorder could not see the
// socket, so no real SubmitHub DDP frame has ever passed through this function.
// Everything below is written from the PUBLIC DDP/SockJS protocol plus the real
// `sockjs/info` handshake fixture. Consequently:
//   • collection names are DISCOVERED AT RUNTIME, never assumed;
//   • routing is by FIELD SHAPE, never by a guessed collection name;
//   • anything the shape test cannot classify is RECORDED AND SURFACED, and
//     satisfies no role.
// The first shipped build is EXPECTED to land with collections unclassified.
// That is the honest state, and it must stay visible rather than be papered
// over — the acceptance gate is "the unclassified list is recorded and
// surfaced", not "the list is empty". Validation against a live socket is an
// explicit open item, not a completed step.

// SockJS transport URL for the SubmitHub Meteor server. Host-locked: a shaper
// must never claim a socket belonging to a third party that happens to share a
// path shape (analytics, chat widgets, CDNs).
const _SH_SOCKET_RE = /^wss?:\/\/(?:[a-z0-9-]+\.)*submithub\.com\/(?:[^?#]*\/)?sockjs\//i;

/**
 * Does this WebSocket belong to SubmitHub? (§5 — the observer drops every
 * socket the active shaper does not claim.)
 * @param {string} url
 * @returns {boolean}
 */
function matchesSocket(url) {
  const u = String(url || '');
  if (!u) return false;
  return _SH_SOCKET_RE.test(u);
}

/**
 * Unwrap a SockJS envelope into zero or more DDP message strings.
 *
 * SockJS frames are: `o` (open), `h` (heartbeat), `c[code,reason]` (close),
 * `a[json,json,…]` (array of JSON-encoded DDP message STRINGS) and `m"json"`
 * (a single message). Only `a` and `m` carry payload.
 *
 * A malformed frame yields an empty list — it is DROPPED SILENTLY, exactly as
 * the HTTP path drops a non-JSON body. A truncated JSON parse is a silent
 * corruption vector, so nothing is ever parsed on a best-effort basis.
 *
 * @param {string} frameText
 * @returns {string[]} DDP message strings (possibly empty)
 */
function _unwrapSockJs(frameText) {
  if (typeof frameText !== 'string' || frameText.length === 0) return [];
  const kind = frameText[0];
  if (kind === 'o' || kind === 'h' || kind === 'c') return [];
  try {
    if (kind === 'a') {
      const arr = JSON.parse(frameText.slice(1));
      if (!Array.isArray(arr)) return [];
      return arr.filter((s) => typeof s === 'string');
    }
    if (kind === 'm') {
      const one = JSON.parse(frameText.slice(1));
      return typeof one === 'string' ? [one] : [];
    }
    // Some deployments send bare DDP JSON with no SockJS envelope.
    if (kind === '{') {
      JSON.parse(frameText);          // validate; parsed again by the caller
      return [frameText];
    }
  } catch (_) { return []; }
  return [];
}

/**
 * Decode one DDP message string. Only the document-bearing messages are routed:
 * `added` | `changed` | `removed`. Heartbeats, `ping`/`pong`, `ready`, `nosub`,
 * `connect`, `connected`, `result` and `updated` are IGNORED — they carry no
 * submission data and several carry session tokens.
 *
 * @returns {{msg:string, collection:string, id:string|null, fields:object}|null}
 */
function _decodeDdp(text) {
  let m = null;
  try { m = JSON.parse(text); } catch (_) { return null; }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const msg = typeof m.msg === 'string' ? m.msg : null;
  if (msg !== 'added' && msg !== 'changed' && msg !== 'removed') return null;
  const collection = typeof m.collection === 'string' ? m.collection : null;
  if (!collection) return null;
  const fields = (m.fields && typeof m.fields === 'object' && !Array.isArray(m.fields)) ? m.fields : {};
  return { msg, collection, id: m.id != null ? String(m.id) : null, fields };
}

/** First present key from a candidate family; null when none is present. */
function _pick(fields, candidates) {
  for (const c of candidates) {
    if (Object.prototype.hasOwnProperty.call(fields, c)) {
      const v = fields[c];
      if (v !== null && v !== undefined && v !== '') return v;
    }
  }
  return null;
}

// Field FAMILIES, not collection names. A DDP collection name is an
// implementation detail the server can rename at will; the document's shape is
// what actually tells us what it is. These families are the public-protocol
// vocabulary a Meteor pitch app would use — they are NOT confirmed against a
// recorded SubmitHub frame (see the honest-status note above).
const _F_CURATOR = ['blogId', 'blog', 'curatorId', 'curator', 'recipientId', 'recipient', 'channelId', 'channel'];
const _F_STATUS = ['status', 'decision', 'responseStatus', 'state', 'approved', 'declined'];
const _F_TRACK = ['songId', 'song', 'trackId', 'track', 'songSlug', 'slug'];
const _F_SLUG = ['slug', 'songSlug'];
const _F_TITLE = ['title', 'songTitle', 'name', 'trackTitle'];
const _F_COUNT = ['submissionCount', 'numSubmissions', 'submissions', 'responseCount', 'responses', 'recipients', 'sent'];

/**
 * Classify a DDP document BY FIELD SHAPE.
 *
 *   submission — carries a curator/recipient identity AND a status-like field
 *                AND a track reference
 *   song       — carries a slug/title AND a submission count
 *
 * Returns null for everything else. A null is NOT a failure to be worked
 * around: it is the honest answer, and the caller records the collection with
 * its field key list so the gap is visible in the panel.
 *
 * @returns {'submission'|'song'|null}
 */
function _classifyDdpDoc(fields) {
  if (!fields || typeof fields !== 'object') return null;
  const curator = _pick(fields, _F_CURATOR);
  const status = _pick(fields, _F_STATUS);
  const track = _pick(fields, _F_TRACK);
  if (curator != null && status != null && track != null) return 'submission';

  const slug = _pick(fields, _F_SLUG);
  const title = _pick(fields, _F_TITLE);
  const count = _pick(fields, _F_COUNT);
  if ((slug != null || title != null) && typeof count === 'number') return 'song';

  return null;
}

const _shStr = (v) => {
  if (v == null) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  // A nested object identity ({ _id, name }) collapses to its display value.
  if (typeof v === 'object' && !Array.isArray(v)) {
    const n = v.name || v.title || v.displayName || v._id || v.id;
    return n != null ? String(n).trim() || null : null;
  }
  return null;
};

/** Map a classified submission document onto the curator-response row shape. */
function _wsSubmissionRow(doc) {
  const f = doc.fields;
  const curatorName = _shStr(_pick(f, ['blogName', 'curatorName', 'recipientName', 'channelName', 'name']))
    || _shStr(_pick(f, _F_CURATOR));
  const rawStatus = _shStr(_pick(f, _F_STATUS));
  const slug = _shStr(_pick(f, _F_SLUG));
  const trackTitle = _shStr(_pick(f, ['songTitle', 'trackTitle', 'title']));
  const artist = _shStr(_pick(f, ['artistName', 'artist']));
  const date = _shStr(_pick(f, ['respondedAt', 'updatedAt', 'createdAt', 'date', 'answeredAt']));
  const feedback = _shStr(_pick(f, ['feedback', 'note', 'message', 'comment']));
  const playlistName = _shStr(_pick(f, ['playlistName', 'playlist']));
  const playlistUrl = _shStr(_pick(f, ['playlistUrl', 'playlistLink']));
  const credits = _pick(f, ['credits', 'creditsUsed', 'cost']);
  const curatorType = _shStr(_pick(f, ['blogType', 'curatorType', 'type']));
  return {
    ddpId: doc.id,
    collection: doc.collection,
    curatorName,
    curatorType,
    credits: typeof credits === 'number' ? credits : null,
    date,
    rawStatus,
    feedback,
    playlistName,
    playlistUrl,
    playlistSaves: null,
    slug,
    trackTitle,
    artist,
    listenSeconds: null,
    listenRaw: null,
    listenFormat: null,
  };
}

/** Map a classified song document onto the song-list row shape. */
function _wsSongRow(doc) {
  const f = doc.fields;
  return {
    ddpId: doc.id,
    collection: doc.collection,
    slug: _shStr(_pick(f, _F_SLUG)) || (doc.id != null ? String(doc.id) : null),
    title: _shStr(_pick(f, _F_TITLE)),
    artist: _shStr(_pick(f, ['artistName', 'artist'])),
    responses: (() => { const v = _pick(f, ['responseCount', 'responses', 'submissionCount', 'numSubmissions']); return typeof v === 'number' ? v : null; })(),
    recipients: (() => { const v = _pick(f, ['recipients', 'sent', 'submissions']); return typeof v === 'number' ? v : null; })(),
    approved: (() => { const v = _pick(f, ['approvedCount', 'approved']); return typeof v === 'number' ? v : null; })(),
    shared: (() => { const v = _pick(f, ['sharedCount', 'shared']); return typeof v === 'number' ? v : null; })(),
  };
}

/**
 * Feed ONE passive inbound WebSocket frame (§5). The observer has already
 * enforced the size and per-socket caps and hands the raw frame text straight
 * here — it is never logged, never written to disk, and never placed in the
 * status DTO. Only classified, shaped rows leave this function.
 *
 * @param {string} frameText
 * @param {object} state
 * @returns {{roles:string[], coverage?:object, degraded?:string[]}|null}
 */
function wsFrame(frameText, state) {
  if (!state) return null;
  const messages = _unwrapSockJs(frameText);
  if (messages.length === 0) {
    // Not a payload frame (heartbeat/open/close) or not decodable. Dropped
    // silently, exactly as the HTTP path drops a non-JSON body. A decode miss
    // is a `degraded` signal, never a capture failure the user sees.
    if (typeof frameText === 'string' && frameText.length > 0
        && 'ohc'.indexOf(frameText[0]) === -1) {
      state.wsDecodeFailures = (state.wsDecodeFailures || 0) + 1;
    }
    return null;
  }

  const roles = [];
  let classified = 0;

  for (const text of messages) {
    const doc = _decodeDdp(text);
    if (!doc) continue;
    state.wsFramesDecoded = (state.wsFramesDecoded || 0) + 1;

    // Record EVERY distinct collection name we see, classified or not.
    const seen = state.wsCollections.get(doc.collection) || { count: 0, fields: new Set() };
    seen.count++;
    for (const k of Object.keys(doc.fields)) seen.fields.add(k);
    state.wsCollections.set(doc.collection, seen);

    if (doc.msg === 'removed') continue; // a tombstone carries no fields to shape

    const kind = _classifyDdpDoc(doc.fields);

    if (kind === null) {
      // NOT guessed into a role. Recorded with its name and field KEY LIST (keys
      // only — never values) so the gap is visible in the panel and the ledger.
      const prev = state.wsUnclassifiedByCollection.get(doc.collection)
        || { collection: doc.collection, count: 0, fieldKeys: new Set() };
      prev.count++;
      for (const k of Object.keys(doc.fields)) prev.fieldKeys.add(k);
      state.wsUnclassifiedByCollection.set(doc.collection, prev);
      if (!state._domIssues.some((i) => i && i.type === 'submithub_ws_unclassified' && i.collection === doc.collection)) {
        state._domIssues.push({
          type: 'submithub_ws_unclassified',
          collection: doc.collection,
          fieldKeys: [...prev.fieldKeys],
        });
      } else {
        for (const i of state._domIssues) {
          if (i && i.type === 'submithub_ws_unclassified' && i.collection === doc.collection) {
            i.fieldKeys = [...prev.fieldKeys];
          }
        }
      }
      // CAPTURE_DIAG: collection NAME and field KEY LIST only. Never a value.
      if (process.env.CAPTURE_DIAG) {
        try {
          // eslint-disable-next-line no-console
          console.log(`[capture][diag] submithub ws unclassified collection=${doc.collection} fields=${[...prev.fieldKeys].join(',')}`);
        } catch (_) { /* diagnostics never break capture */ }
      }
      continue;
    }

    if (kind === 'submission') {
      const row = _wsSubmissionRow(doc);
      const key = doc.id != null
        ? `id:${doc.collection}:${doc.id}`
        : `k:${String(row.slug || '').toLowerCase()}§${String(row.curatorName || '').toLowerCase()}§${String(row.playlistName || '').toLowerCase()}`;
      const prev = state.wsSubmissionsByKey.get(key);
      // `changed` patches the document it belongs to; it never forks a new row.
      state.wsSubmissionsByKey.set(key, prev ? { ...prev, ...row } : row);
      classified++;
      if (!roles.includes('activityBlocks')) roles.push('activityBlocks');
      continue;
    }

    // kind === 'song'
    const row = _wsSongRow(doc);
    if (row.slug) {
      const prev = state.wsSongsBySlug.get(row.slug);
      state.wsSongsBySlug.set(row.slug, prev ? { ...prev, ...row } : row);
      classified++;
      if (!roles.includes('songList')) roles.push('songList');
    }
  }

  if (roles.length === 0 && classified === 0 && state.wsUnclassifiedByCollection.size === 0) return null;

  const out = { roles };
  const coverage = {};
  // §4: the status DTO reports WHICH source satisfied the role. `_mergeSource`
  // in capture-session turns ws + dom into 'both' on its own.
  if (roles.includes('songList')) {
    coverage.songList = { observed: state.wsSongsBySlug.size, source: 'ws' };
  }
  if (roles.includes('activityBlocks')) {
    coverage.activityBlocks = { observed: state.wsSubmissionsByKey.size, source: 'ws' };
  }
  if (Object.keys(coverage).length > 0) out.coverage = coverage;
  // Unclassified frames are a degradation signal in their own right; the run
  // still imports, it just says so.
  if (state.wsUnclassifiedByCollection.size > 0) out.degraded = ['unclassified-frames'];
  return out;
}

function createState() {
  return {
    accountName: null,
    songs: [],                    // from / and /submissions
    activitiesBySlug: new Map(),  // slug → { songCtx, responses }   (view=activity)
    feedResponses: new Map(),     // key  → response                 (/activity feed)
    resultsBySlug: new Map(),     // slug → { popularityScore, popularityThreshold }
    campaignsBySlug: new Map(),   // slug → { totalResponses, totalCredits, ... }
    artistStats: new Map(),       // artistName → roll-up            (/my-artists)
    _domIssues: [],               // format-drift forensics (carried in payload)
    // ── Passive DDP lane (§2.3/§5) ───────────────────────────────────────────
    wsCollections: new Map(),      // collection → { count, fields:Set }  (ALL seen)
    // NOTE the name: capture-session's `_wsUnclassifiedCount` special-cases a
    // state field literally called `wsUnclassified` and short-circuits on it, so
    // an EMPTY map there would shadow its `_domIssues` fallback and report zero.
    // The accumulator is therefore named distinctly, and `_domIssues` (one entry
    // per distinct unclassified collection) stays the count surface.
    wsUnclassifiedByCollection: new Map(), // collection → { count, fieldKeys:Set }
    wsSubmissionsByKey: new Map(), // key → curator-response row from DDP
    wsSongsBySlug: new Map(),      // slug → song row from DDP
    wsFramesDecoded: 0,
    wsDecodeFailures: 0,
  };
}

function matches() { return null; } // no replayable HTTP JSON — the DDP socket is the lane

/**
 * Feed one DOM-poll result. Roles per checklist-spec submithub:
 *   songList / activityBlocks (required) · resultsStats / myArtists (optional).
 * Campaigns + the global feed accumulate state but emit no checklist role (they
 * are opportunistic captures outside the guided walk).
 */
function shapeDom(result, state) {
  if (!result || typeof result !== 'object') return null;
  const roles = [];
  if (result.accountName && !state.accountName) state.accountName = result.accountName;

  if (result.route === 'submissions' && Array.isArray(result.songs)) {
    const valid = result.songs.filter((s) => s && s.slug && s.title);
    const invalid = result.songs.length - valid.length;
    if (invalid > 0) state._domIssues.push({ type: 'submithub_songlist_malformed', count: invalid, total: result.songs.length });
    if (valid.length > 0) { state.songs = valid; roles.push('songList'); }
  }

  if (result.route === 'activity' && result.songCtx && Array.isArray(result.responses)) {
    const slug = result.songCtx.slug || `unknown-${state.activitiesBySlug.size}`;
    const valid = result.responses.filter((r) => r && r.curatorName && String(r.curatorName).trim());
    const invalid = result.responses.length - valid.length;
    if (invalid > 0) state._domIssues.push({ type: 'submithub_response_malformed', slug, count: invalid, total: result.responses.length });
    if (valid.length > 0 || !state.activitiesBySlug.has(slug)) {
      state.activitiesBySlug.set(slug, { songCtx: result.songCtx, responses: valid });
    }
    if (valid.length > 0) roles.push('activityBlocks');
  }

  if (result.route === 'results' && result.songCtx && result.songCtx.slug) {
    const slug = result.songCtx.slug;
    const r = result.results || {};
    if (r.popularityScore != null || r.popularityThreshold != null) {
      const prev = state.resultsBySlug.get(slug) || {};
      state.resultsBySlug.set(slug, {
        trackTitle: result.songCtx.trackTitle || prev.trackTitle || null,
        artistName: result.songCtx.artistName || prev.artistName || null,
        popularityScore: r.popularityScore != null ? r.popularityScore : (prev.popularityScore != null ? prev.popularityScore : null),
        popularityThreshold: r.popularityThreshold != null ? r.popularityThreshold : (prev.popularityThreshold != null ? prev.popularityThreshold : null),
      });
      roles.push('resultsStats');
    }
  }

  if (result.route === 'campaigns' && result.songCtx && result.songCtx.slug) {
    const slug = result.songCtx.slug;
    const c = result.campaigns || {};
    const hasGenres = Array.isArray(c.genres) && c.genres.length > 0;
    const hasStat = ['totalResponses', 'totalCredits', 'refundedCredits', 'approvedCount', 'approvalPct'].some((k) => c[k] != null);
    if (hasStat || hasGenres) {
      const prev = state.campaignsBySlug.get(slug) || {};
      const pick = (k) => (c[k] != null ? c[k] : (prev[k] != null ? prev[k] : null));
      state.campaignsBySlug.set(slug, {
        trackTitle: result.songCtx.trackTitle || prev.trackTitle || null,
        artistName: result.songCtx.artistName || prev.artistName || null,
        totalResponses: pick('totalResponses'),
        totalCredits: pick('totalCredits'),
        refundedCredits: pick('refundedCredits'),
        approvedCount: pick('approvedCount'),
        approvalPct: pick('approvalPct'),
        genres: hasGenres ? c.genres : (prev.genres || []),
      });
      // S3: emit the campaigns role so the checklist marks it satisfied.
      if (!roles.includes('campaigns')) roles.push('campaigns');
    }
  }

  if (result.route === 'feed' && Array.isArray(result.feed)) {
    for (const item of result.feed) {
      if (!item || !item.curatorName || !String(item.curatorName).trim()) continue;
      const key = [item.artist || '', item.trackTitle || '', item.curatorName || '', item.date || ''].join('|').toLowerCase();
      state.feedResponses.set(key, item);
    }
  }

  if (result.route === 'artists' && Array.isArray(result.artists)) {
    let any = false;
    for (const a of result.artists) {
      if (!a || !a.artistName || !String(a.artistName).trim()) continue;
      state.artistStats.set(String(a.artistName).trim(), a);
      any = true;
    }
    if (any) roles.push('myArtists');
  }

  // §4: every role reports which SOURCE satisfied it. The DOM lane stamps 'dom';
  // when the DDP lane also satisfied the role, capture-session merges the two
  // into 'both'. The DOM fallback keeps full standing — it satisfies these roles
  // on its own whenever no frame classifies.
  const out = { roles };
  const coverage = {};
  if (roles.includes('songList')) coverage.songList = { observed: state.songs.length, source: 'dom' };
  if (roles.includes('activityBlocks')) {
    let blocks = 0;
    for (const { responses } of state.activitiesBySlug.values()) blocks += responses.length;
    coverage.activityBlocks = { observed: blocks, source: 'dom' };
  }
  if (roles.includes('resultsStats')) coverage.resultsStats = { observed: state.resultsBySlug.size, source: 'dom' };
  if (roles.includes('myArtists')) coverage.myArtists = { observed: state.artistStats.size, source: 'dom' };
  if (roles.includes('campaigns')) coverage.campaigns = { observed: state.campaignsBySlug.size, source: 'dom' };
  if (Object.keys(coverage).length > 0) out.coverage = coverage;
  return out;
}

// One normalized curator-response submission (without pushing). `sourceRoute` is
// 'activity' (per-song) or 'feed' (global feed) — kept in raw for forensics.
function _curatorSubmission(r, songCtx, accountName, sourceRoute) {
  return {
    trackTitle: (songCtx && songCtx.trackTitle) || '',
    // Top-level artist drives sync-import's per-row multi-artist attribution.
    artist: (songCtx && songCtx.artistName) || null,
    curatorName: r.curatorName || '',
    curatorEmail: null,
    playlistName: r.playlistName || null,
    playlistUrl: r.playlistUrl || null,
    playlistSaves: r.playlistSaves || null,
    pitchType: _normalizePitchType(r.curatorType),
    credits: r.credits != null ? r.credits : null,
    status: normalizePitchStatus(PLATFORM, r.rawStatus),
    feedback: r.feedback || null,
    datePitched: null,                  // SubmitHub never exposes the pitch date
    dateResolved: _normalizeResolvedDate(r.date), // HARD-020: ISO YYYY-MM-DD or null
    commentLink: null,
    // raw is what sync-import persists into pitch_submissions.payload_json.
    raw: {
      type: 'curator_response',
      sourceRoute: sourceRoute || null,
      curatorType: r.curatorType || null,
      slug: (songCtx && songCtx.slug) || r.slug || null,
      listenSeconds: _num(r.listenSeconds),
      listenRaw: r.listenRaw || null,
      listenFormat: r.listenFormat || null,
    },
  };
}

// Fold curator rows so a response seen on BOTH a song's Activity tab and the
// global feed collapses to one row, WITHOUT clobbering a genuine multi-playlist
// approval. The richer row (resolved status / feedback / playlist / listen) wins.
//
//   Pass 1 folds exact (track|curator|playlist) duplicates.
//   Pass 2 folds a no-playlist row into the SINGLE playlist-bearing row for the
//   same (track|curator) — the case where the feed card omits the playlist link
//   that the Activity tab shows. Two genuine playlists (two non-empty names) are
//   left distinct, matching the pitch_submissions UNIQUE(…, playlist_name, …) key.
//
// §2.3 precedence: when the two rows come from DIFFERENT lanes, the DDP frame
// wins outright — it is the typed document the DOM is a rendering OF. Status
// rank only decides between rows of the SAME provenance, so every pre-existing
// DOM-vs-DOM fold behaves exactly as before.
const _rankStatus = (s) => (s === 'accepted' ? 3 : s === 'rejected' ? 2 : 1);
const _isWs = (r) => !!(r && r.raw && r.raw.source === 'ws');
function _foldRows(a, b) {
  let winner;
  if (_isWs(a) !== _isWs(b)) winner = _isWs(a) ? a : b;
  else winner = _rankStatus(a.status) >= _rankStatus(b.status) ? a : b;
  const other = winner === a ? b : a;
  const merged = { ...other, ...winner };
  merged.feedback = winner.feedback || other.feedback || null;
  merged.playlistName = winner.playlistName || other.playlistName || null;
  merged.playlistUrl = winner.playlistUrl || other.playlistUrl || null;
  merged.playlistSaves = winner.playlistSaves != null ? winner.playlistSaves : (other.playlistSaves != null ? other.playlistSaves : null);
  merged.credits = winner.credits != null ? winner.credits : (other.credits != null ? other.credits : null);
  merged.dateResolved = winner.dateResolved || other.dateResolved || null;
  merged.artist = winner.artist || other.artist || null;
  merged.raw = {
    ...other.raw, ...winner.raw,
    listenSeconds: (winner.raw && winner.raw.listenSeconds != null) ? winner.raw.listenSeconds : (other.raw && other.raw.listenSeconds != null ? other.raw.listenSeconds : null),
    listenRaw: (winner.raw && winner.raw.listenRaw) || (other.raw && other.raw.listenRaw) || null,
    listenFormat: (winner.raw && winner.raw.listenFormat) || (other.raw && other.raw.listenFormat) || null,
  };
  return merged;
}
function _mergeCuratorRows(rows) {
  const norm = (v) => String(v || '').trim().toLowerCase();
  // Pass 1 — exact (track|curator|playlist) duplicates.
  const byKey = new Map();
  for (const row of rows) {
    const key = [norm(row.trackTitle), norm(row.curatorName), norm(row.playlistName)].join('|');
    const prev = byKey.get(key);
    byKey.set(key, prev ? _foldRows(prev, row) : row);
  }
  // Pass 2 — fold a no-playlist row into the single playlist-bearing row for the
  // same (track|curator).
  const groups = new Map();
  for (const row of byKey.values()) {
    const gk = [norm(row.trackTitle), norm(row.curatorName)].join('|');
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(row);
  }
  const out = [];
  for (const group of groups.values()) {
    if (group.length === 1) { out.push(group[0]); continue; }
    const withPl = group.filter((r) => norm(r.playlistName));
    const without = group.filter((r) => !norm(r.playlistName));
    if (withPl.length === 1 && without.length > 0) {
      let merged = withPl[0];
      for (const w of without) merged = _foldRows(merged, w);
      out.push(merged);
    } else {
      out.push(...group); // genuine multi-playlist (or nothing to fold) — keep all
    }
  }
  return out;
}

// Per-song stat rows (canonical per-song store): merge the song-list counts with
// the campaigns-tab + results-tab facts, keyed by slug. Keys match exactly what
// sync-import's upsertPitchSongStats reads, so every visible count is stored:
//   • responses/approvedCount seed from the song list, then the Campaigns tab
//     (totalResponses / approvedCount) refines them when the user opens it.
/**
 * The song list across BOTH lanes, keyed by slug. A DDP song document wins over
 * the DOM row for the same slug (it is the typed source the list renders FROM);
 * a DOM-only slug survives untouched, so the DOM fallback keeps full standing.
 */
function _mergedSongs(state) {
  const bySlug = new Map();
  for (const s of state.songs) {
    if (s && s.slug) bySlug.set(s.slug, { ...s });
  }
  for (const w of state.wsSongsBySlug.values()) {
    if (!w || !w.slug) continue;
    const prev = bySlug.get(w.slug) || {};
    const pick = (a, b) => (a != null ? a : (b != null ? b : null));
    bySlug.set(w.slug, {
      ...prev,
      slug: w.slug,
      title: pick(w.title, prev.title),
      artist: pick(w.artist, prev.artist),
      responses: pick(w.responses, prev.responses),
      recipients: pick(w.recipients, prev.recipients),
      approved: pick(w.approved, prev.approved),
      shared: pick(w.shared, prev.shared),
      _source: 'ws',
    });
  }
  return [...bySlug.values()];
}

function _buildSongStats(state) {
  const bySlug = new Map();
  const ensure = (slug) => { if (!bySlug.has(slug)) bySlug.set(slug, { slug }); return bySlug.get(slug); };
  for (const song of _mergedSongs(state)) {
    if (!song.slug) continue;
    const cur = ensure(song.slug);
    cur.trackTitle = cur.trackTitle || song.title || null;
    cur.artist = cur.artist || song.artist || null;
    cur.recipients = _num(song.recipients);
    cur.responses = _num(song.responses);
    cur.shared = _num(song.shared);
    cur.approvedCount = _num(song.approved);
  }
  for (const [slug, c] of state.campaignsBySlug.entries()) {
    const cur = ensure(slug);
    cur.trackTitle = cur.trackTitle || c.trackTitle || null;
    cur.artist = cur.artist || c.artistName || null;
    if (c.totalResponses != null) cur.responses = _num(c.totalResponses);
    if (c.approvedCount != null) cur.approvedCount = _num(c.approvedCount);
    cur.totalCredits = _num(c.totalCredits);
    cur.refundedCredits = _num(c.refundedCredits);
    cur.approvalPct = _num(c.approvalPct);
    if (Array.isArray(c.genres) && c.genres.length) cur.genres = c.genres;
  }
  for (const [slug, r] of state.resultsBySlug.entries()) {
    const cur = ensure(slug);
    cur.trackTitle = cur.trackTitle || r.trackTitle || null;
    cur.artist = cur.artist || r.artistName || null;
    cur.popularityScore = _num(r.popularityScore);
    cur.popularityThreshold = _num(r.popularityThreshold);
  }
  return Array.from(bySlug.values());
}

function buildPayload(state) {
  const accountName = state.accountName || 'SubmitHub account';

  // 1) Curator rows from the per-song Activity views.
  const curatorRows = [];
  const coveredSlugs = new Set();
  const coveredTitles = new Set();
  const normTitle = (t) => String(t || '').trim().toLowerCase();
  for (const { songCtx, responses } of state.activitiesBySlug.values()) {
    if (songCtx && songCtx.slug) coveredSlugs.add(songCtx.slug);
    if (songCtx && songCtx.trackTitle) coveredTitles.add(normTitle(songCtx.trackTitle));
    for (const r of responses) curatorRows.push(_curatorSubmission(r, songCtx, accountName, 'activity'));
  }
  // 2) Curator rows from the global /activity feed (deduped against #1 below).
  for (const item of state.feedResponses.values()) {
    const songCtx = { slug: item.slug || null, artistName: item.artist || null, trackTitle: item.trackTitle || null };
    if (item.slug) coveredSlugs.add(item.slug);
    if (item.trackTitle) coveredTitles.add(normTitle(item.trackTitle));
    curatorRows.push(_curatorSubmission(item, songCtx, accountName, 'feed'));
  }
  // 2b) Curator rows from the PASSIVE DDP lane (§2.3). They merge into the SAME
  //     keyed store as the DOM rows via _mergeCuratorRows, and win on conflict.
  for (const r of state.wsSubmissionsByKey.values()) {
    const songCtx = { slug: r.slug || null, artistName: r.artist || null, trackTitle: r.trackTitle || null };
    if (r.slug) coveredSlugs.add(r.slug);
    if (r.trackTitle) coveredTitles.add(normTitle(r.trackTitle));
    const row = _curatorSubmission(r, songCtx, accountName, 'ws');
    row.raw.source = 'ws';
    row.raw.ddpCollection = r.collection || null;
    curatorRows.push(row);
  }

  const submissions = _mergeCuratorRows(curatorRows);

  // 3) Summary skeleton rows for songs with NO curator data from either path
  //    (so their counts still land; matches the pre-existing behavior).
  for (const song of _mergedSongs(state)) {
    if (song.slug && coveredSlugs.has(song.slug)) continue;
    if (song.title && coveredTitles.has(normTitle(song.title))) continue;
    submissions.push({
      trackTitle: song.title || '',
      artist: song.artist || null,
      curatorName: '',
      curatorEmail: null,
      playlistName: null,
      playlistUrl: null,
      playlistSaves: null,
      pitchType: 'other',
      credits: null,
      status: 'pending',
      feedback: null,
      datePitched: null,
      dateResolved: null,
      commentLink: null,
      raw: {
        type: 'song_summary',
        slug: song.slug || null,
        recipients: _num(song.recipients),
        responses: _num(song.responses),
        approved: _num(song.approved),
        shared: _num(song.shared),
      },
    });
  }

  const payload = createPitchingPayload({
    platform: PLATFORM,
    // Multi-artist: the login name must NOT gate attribution. Per-row `artist`
    // is authoritative; sync-import skips foreign-artist rows. (See header.)
    artistRef: { id: null, url: 'https://www.submithub.com', name: null },
    submissions,
  });

  const songStats = _buildSongStats(state);
  if (songStats.length) payload.submithubSongStats = songStats;
  const artistStats = Array.from(state.artistStats.values()).map((a) => ({
    artistName: a.artistName,
    songs: _num(a.songs),
    approved: _num(a.approved),
    approvalPct: _num(a.approvalPct),
    spentPremium: _num(a.spentPremium),
    spentStandard: _num(a.spentStandard),
  }));
  if (artistStats.length) payload.submithubArtistStats = artistStats;
  if (state._domIssues && state._domIssues.length) payload._captureIssues = { format_drift: state._domIssues };
  // Forensic only — the SubmitHub login name; NEVER used for attribution.
  payload._account = accountName;

  // §7 dual-emit: everything above keeps its existing shape; the passive-DDP
  // record rides in a SIBLING key the current ingest ignores.
  //
  // §2.3 ACCEPTANCE GATE: the unclassified list is RECORDED AND SURFACED, not
  // empty. `wsCollections` is every collection name the socket carried;
  // `unclassified` is the subset the field-shape test could not route, with
  // its field KEY LIST. Names and keys only — never a field VALUE.
  if (state.wsCollections.size > 0 || state.wsFramesDecoded > 0 || state.wsDecodeFailures > 0) {
    payload.signals = {
      ...(payload.signals && typeof payload.signals === 'object' ? payload.signals : {}),
      tagged: {
        ws: {
          framesDecoded: state.wsFramesDecoded || 0,
          decodeFailures: state.wsDecodeFailures || 0,
          collections: [...state.wsCollections.entries()].map(([collection, v]) => ({
            collection, count: v.count, fieldKeys: [...v.fields],
          })),
          unclassified: [...state.wsUnclassifiedByCollection.values()].map((u) => ({
            collection: u.collection, count: u.count, fieldKeys: [...u.fieldKeys],
          })),
          classified: {
            submissions: state.wsSubmissionsByKey.size,
            songs: state.wsSongsBySlug.size,
          },
        },
      },
    };
  }

  return payload;
}

module.exports = {
  platform: PLATFORM,
  kind: 'pitching',
  matchers: [],
  matches,
  domScript,
  createState,
  shape: () => null,
  shapeDom,
  buildPayload,
  // ── Passive WS lane (§5) ────────────────────────────────────────────────────
  matchesSocket,
  wsFrame,
  // exported for tests
  _unwrapSockJs,
  _decodeDdp,
  _classifyDdpDoc,
  _mergedSongs,
  _normalizePitchType,
  _normalizeResolvedDate,
  _mergeCuratorRows,
  _buildSongStats,
  _listenFnSrc: LISTEN_FN_SRC,
};
