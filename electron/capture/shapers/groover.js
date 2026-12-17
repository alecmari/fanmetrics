'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture shaper — Groover (PITCHING · READ-ONLY, release 3.6).
//
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  READ-ONLY — the DOM script below NEVER clicks, submits, or navigates.  ║
// ║  It only reads the __NUXT_DATA__ JSON island, the rendered              ║
// ║  "All responses" feed, and — when the USER has opened one — the inline  ║
// ║  per-submission detail (?submission=NNN) / per-track view (?track=NNN). ║
// ║  Opening a submission/track is a USER gesture; we only read its DOM.    ║
// ║  Spending Grooviz is IRREVERSIBLE and is never triggered here.          ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// Port of extension/collectors/groover.js: the Nuxt-3 deref reader + the
// text-anchored response-card parser run INSIDE the page (capture-host calls
// webContents.executeJavaScript(domScript) on a poll); the submission
// assembly (campaign/track joins, date/refund parsing, status normalization,
// detail-enrichment merge) runs here in main.
//
// ── UNVERIFIED-DOM CAVEAT (read before touching the detail selectors) ────────
// The per-submission detail overlay (?submission=NNN) and the per-track header
// (?track=NNN) were mapped from 2026-06-15 discovery screenshots, NOT from a
// live DOM dump — Groover's markup classes are unknown. So the detail reader
// uses LAYERED, text-anchored heuristics (mailto links, the literal phrase
// "Add your track to playlist", the response prefix-join) rather than brittle
// class selectors, and DEGRADES GRACEFULLY: if a detail region isn't found, the
// list-row card is still captured (honest partial). All enrichment is keyed by
// the ?submission=NNN id from the URL so a detail NEVER creates a duplicate row.
// ─────────────────────────────────────────────────────────────────────────────

const { createPitchingPayload, normalizePitchStatus } = require('../contract');

const PLATFORM = 'groover';

// ── NETWORK MATCHERS (spec §2.1 — Groover promoted from DOM-only) ─────────────
//
// Groover is a Nuxt-3 SPA over a Django-REST backend: every submission row the
// DOM parser reconstructs heuristically is already typed and complete in JSON.
// The census observed 66 JSON endpoint patterns and consumed ZERO of them; the
// `3 of 73` failure class exists only because the denominator came from scraped
// footer text instead of the DRF envelope's authoritative `count`.
//
// ORDER MATTERS: `/submission/submissions/count/` must be tested BEFORE the
// list matcher, or the count endpoint is swallowed as a (malformed) list page.
// These are all GET endpoints the user's own browsing already caused; nothing
// here initiates a request, and the observer NEVER follows `next`.
const MATCHERS = [
  { id: 'submissions-count', test: (u) => /\/core\/submission\/submissions\/count\//.test(u) },
  { id: 'submissions',       test: (u) => /\/core\/submission\/submissions\/(\?|$)/.test(u) },
  { id: 'submission-meta',   test: (u) => /\/core\/submission\/submission\/meta\//.test(u) },
  { id: 'campaigns',         test: (u) => /\/core\/submission\/filter-campaign\//.test(u) || /\/core\/product\/service\/sent_for_track\//.test(u) },
  { id: 'tracks',            test: (u) => /\/core\/track\/track\//.test(u) },
  { id: 'band-stats',        test: (u) => /\/core\/band\/band\/self\//.test(u) || /\/core\/band\/band\/\d+\/stats\//.test(u) },
  { id: 'influencers',       test: (u) => /\/core\/influencer\/statsv3\//.test(u) },
  { id: 'rating-criteria',   test: (u) => /\/core\/answer\/rating-criteria\//.test(u) },
];

// ── DOM script (runs in the page; MUST be a self-contained expression) ────────
// Returns { bandStats, tracks, campaigns, cards, submissionId, trackId,
//   submissionDetail, trackView, paginationTotal, pathname, search } — all
// JSON-serializable. Read-only: document reads only; no .click(), no .submit(),
// no fetch, no navigation, no synthetic scroll.
const domScript = `(() => {
  'use strict';
  function derefNuxt3(nodes, idx, seen) {
    if (idx === null || idx === undefined) return null;
    if (typeof idx !== 'number') return idx;
    if (seen.has(idx)) return seen.get(idx);
    const node = nodes[idx];
    if (node === null || node === undefined) return node;
    if (typeof node !== 'object') return node;
    if (Array.isArray(node) && node.length === 2 && typeof node[0] === 'string' &&
        (node[0] === 'ShallowReactive' || node[0] === 'Ref' || node[0] === 'ShallowRef' || node[0] === 'Reactive')) {
      const inner = derefNuxt3(nodes, node[1], seen);
      seen.set(idx, inner);
      return inner;
    }
    if (Array.isArray(node)) {
      const result = [];
      seen.set(idx, result);
      for (let i = 0; i < node.length; i++) {
        result.push(typeof node[i] === 'number' ? derefNuxt3(nodes, node[i], seen) : node[i]);
      }
      return result;
    }
    const result = {};
    seen.set(idx, result);
    for (const k of Object.keys(node)) {
      const v = node[k];
      result[k] = typeof v === 'number' ? derefNuxt3(nodes, v, seen) : v;
    }
    return result;
  }

  let nuxt = null;
  try {
    const el = document.getElementById('__NUXT_DATA__');
    if (el && el.textContent) {
      const nodes = JSON.parse(el.textContent);
      if (Array.isArray(nodes) && nodes.length > 0) {
        const root = derefNuxt3(nodes, 0, new Map());
        const data = root && typeof root === 'object' ? root.data : null;
        if (data && typeof data === 'object') {
          nuxt = {
            bandStats: (data.bandStats && typeof data.bandStats === 'object') ? data.bandStats : null,
            tracks: Array.isArray(data.tracks) ? data.tracks : [],
            campaigns: Array.isArray(data.campaigns) ? data.campaigns : [],
          };
        }
      }
    }
  } catch (_) { nuxt = null; }
  if (!nuxt) {
    try {
      const data = window.__NUXT__ && window.__NUXT__.data;
      if (data) {
        nuxt = {
          bandStats: data.bandStats || null,
          tracks: Array.isArray(data.tracks) ? data.tracks : [],
          campaigns: Array.isArray(data.campaigns) ? data.campaigns : [],
        };
      }
    } catch (_) { nuxt = null; }
  }

  // ── Selected band identity (read-only; for per-row attribution) ───────────
  // Groover's /en/band/dashboard is per-band; the shared login can switch bands
  // via 'Use Groover as …'. Capture WHICH band is selected so the importer can
  // route rows to the right account and block a cross-artist import. Best-effort
  // multi-source with fallbacks; bandNameSource records which source succeeded.
  let bandName = null;
  let bandNameSource = null;
  // Source 1: NUXT bandStats object (band_name / bandName / name fields).
  try {
    if (nuxt && nuxt.bandStats && typeof nuxt.bandStats === 'object') {
      const v = nuxt.bandStats.band_name || nuxt.bandStats.bandName || nuxt.bandStats.name || null;
      if (v && typeof v === 'string' && v.trim()) { bandName = v; bandNameSource = 'nuxt_bandStats'; }
    }
  } catch (_) {}
  // Source 2: Deep NUXT data scan (band / currentBand / me / user / profile keys).
  if (!bandName) {
    try {
      const el = document.getElementById('__NUXT_DATA__');
      if (el && el.textContent) {
        const nodes = JSON.parse(el.textContent);
        if (Array.isArray(nodes)) {
          const root2 = derefNuxt3(nodes, 0, new Map());
          const d = root2 && typeof root2 === 'object' ? root2.data : null;
          const cands = [];
          if (d && typeof d === 'object') {
            for (const k of ['band','currentBand','me','user','profile']) {
              const o = d[k];
              if (o && typeof o === 'object') cands.push(o.name || o.band_name || o.displayName || o.artistName);
              else if (typeof o === 'string') cands.push(o);
            }
            if (d.band_name) cands.push(d.band_name);
            if (d.bandName) cands.push(d.bandName);
          }
          const found = cands.find((x) => typeof x === 'string' && x.trim());
          if (found) { bandName = found; bandNameSource = 'nuxt_data_deep'; }
        }
      }
    } catch (_) {}
  }
  // Source 3: DOM anchor — 'Use Groover as <Band>' switcher / band-profile header.
  if (!bandName) {
    try {
      const txt = ((document.body && document.body.textContent) || '');
      const m = txt.match(/Use Groover as\\s+([^\\n\\r\\u2026]{1,80}?)\\s*(?:\\n|$)/i);
      if (m && m[1] && m[1].trim()) { bandName = m[1].trim(); bandNameSource = 'dom_switcher'; }
    } catch (_) {}
  }
  // Source 4: document.title — often "Band Name | Groover" or "Band Name - Groover".
  if (!bandName) {
    try {
      const title = document.title || '';
      const m = title.match(/^([^|\\u2013\\u2014-]{2,80}?)\\s*[|\\u2013\\u2014-]/);
      if (m && m[1]) {
        const v = m[1].trim();
        if (v && !v.toLowerCase().includes('groover') && !v.toLowerCase().includes('dashboard')) {
          bandName = v; bandNameSource = 'document_title';
        }
      }
    } catch (_) {}
  }
  if (bandName) bandName = String(bandName).trim().slice(0, 120) || null;
  if (!bandName) bandNameSource = null;

  // ── URL state — which detail / track view the USER has open (read-only) ─────
  function idFromSearch(name) {
    try {
      const m = (location.search || '').match(new RegExp('[?&]' + name + '=(\\\\d+)'));
      return m ? m[1] : null;
    } catch (_) { return null; }
  }
  const submissionId = idFromSearch('submission');
  const trackId = idFromSearch('track');

  const STATUS_TOKENS = ['share', 'feedback', 'expired'];
  function textIn(root, selectors) {
    for (const sel of selectors) {
      try {
        const el = root.querySelector(sel);
        if (el) {
          const t = el.textContent && el.textContent.trim();
          if (t) return t;
        }
      } catch (_) {}
    }
    return null;
  }
  function findCards() {
    const sels = ['[data-testid="response-card"]', '.response-card', '.campaign-response', '.influencer-response', '[class*="response"]'];
    for (const sel of sels) {
      try {
        const nodes = Array.from(document.querySelectorAll(sel));
        if (nodes.length > 0) return nodes;
      } catch (_) {}
    }
    const statusCandidates = Array.from(document.querySelectorAll('*')).filter((el) => {
      const t = el.textContent && el.textContent.trim().toLowerCase();
      return STATUS_TOKENS.indexOf(t) !== -1 && el.children.length === 0;
    });
    const cards = new Set();
    for (const el of statusCandidates) {
      const card = el.parentElement && el.parentElement.parentElement;
      if (card) cards.add(card);
    }
    return Array.from(cards);
  }

  // Pull a ?submission=NNN id out of any link inside/around a card row.
  function submissionIdOf(card) {
    try {
      const a = card.querySelector('a[href*="submission="]');
      const href = a ? (a.getAttribute('href') || '') : ((card.getAttribute && card.getAttribute('href')) || '');
      const m = href.match(/submission=(\\d+)/);
      if (m) return m[1];
    } catch (_) {}
    return null;
  }

  const cards = [];
  for (const card of findCards()) {
    try {
      let curatorName = textIn(card, ['[data-testid="curator-name"]', '.response-card__curator', '.influencer-name', '[class*="curator"]', '[class*="influencer-name"]']);
      let rawStatus = textIn(card, ['[data-testid="response-status"]', '.response-card__status', '[class*="status"]', '[class*="response-type"]']);
      let body = textIn(card, ['[data-testid="response-body"]', '.response-card__body', '[class*="body"]', '[class*="feedback"]', '[class*="message"]', 'a[href*="open.spotify.com"]']);
      let dateRaw = textIn(card, ['[data-testid="response-date"]', '.response-card__date', '[class*="date"]', 'time']);

      if (!rawStatus) {
        const texts = [];
        for (const child of card.querySelectorAll('*')) {
          const t = child.textContent && child.textContent.trim();
          if (t && child.children.length === 0) texts.push(t);
        }
        const idx = texts.findIndex((t) => STATUS_TOKENS.indexOf(t.toLowerCase()) !== -1);
        if (idx < 0) continue;
        curatorName = idx > 0 ? texts[idx - 1] : null;
        rawStatus = texts[idx];
        body = idx + 1 < texts.length ? texts[idx + 1] : null;
        dateRaw = idx + 2 < texts.length ? texts[idx + 2] : null;
        if (curatorName) {
          const lc = curatorName.trim().toLowerCase();
          const looksDate = /^[0-9]{1,2}\\s+\\w+$|^\\w+\\s+[0-9]{1,2}$|grooviz|refunded/.test(lc) || STATUS_TOKENS.indexOf(lc) !== -1 || curatorName.trim().length < 2;
          if (looksDate) {
            let j = idx - 2; curatorName = null;
            while (j >= 0) { const c = texts[j].trim(); const clc = c.toLowerCase(); if (c.length >= 2 && STATUS_TOKENS.indexOf(clc) === -1 && !/grooviz|refunded/.test(clc) && !/^[0-9]{1,2}\\s+\\w+$|^\\w+\\s+[0-9]{1,2}$/.test(clc)) { curatorName = c; break; } j--; }
          }
        }
      }
      if (!rawStatus || STATUS_TOKENS.indexOf(rawStatus.toLowerCase()) === -1) continue;

      // Per-card playlist link (more reliable than a body-text regex).
      let playlistUrl = null;
      try {
        const a = card.querySelector('a[href*="open.spotify.com/playlist"]');
        if (a) playlistUrl = a.getAttribute('href') || null;
      } catch (_) {}

      cards.push({ curatorName: curatorName || null, rawStatus, body: body || null, dateRaw: dateRaw || null, playlistUrl, submissionId: submissionIdOf(card) });
    } catch (_) {}
  }

  // When the user has a single submission open, the one visible header row IS
  // that submission — stamp the URL id on it so the detail merges to one row.
  if (submissionId && cards.length === 1 && !cards[0].submissionId) {
    cards[0].submissionId = submissionId;
  }

  // ── Pagination total — "1 – 20 of 69" → 69 (scroll-completeness signal) ─────
  let paginationTotal = null;
  try {
    let pagText = '';
    const pagEls = document.querySelectorAll('[class*="pagination"], [class*="pager"], nav, footer');
    for (const el of pagEls) {
      const t = el.textContent || '';
      if (/\\bof\\b/i.test(t) && /\\d\\s*[\\u2013\\u2014-]\\s*\\d/.test(t)) { pagText = t; break; }
    }
    if (!pagText) pagText = ((document.body && document.body.textContent) || '').slice(0, 20000);
    const m = pagText.match(/(\\d+)\\s*[\\u2013\\u2014-]\\s*(\\d+)\\s+of\\s+([\\d,]+)/i);
    if (m) paginationTotal = parseInt(m[3].replace(/,/g, ''), 10);
  } catch (_) {}

  // ── Per-submission detail (?submission=NNN) — READ-ONLY, text-anchored ──────
  // Captured ONLY when the user has opened a detail. We collect raw pieces here;
  // the main-side _parseSubmissionDetail does the extraction so the logic is
  // testable. mailto + the "Add your track to playlist" phrase are reliable
  // anchors; the curator-message text is prefix-joined to the card body in main.
  let submissionDetail = null;
  if (submissionId) {
    try {
      const ANCHORS = ['add your track to playlist', 'shared their email', 'track pitch', 'listened to your track', 'custom message'];
      function looksLikeDetail(el) {
        const t = (el.textContent || '').toLowerCase();
        for (const a of ANCHORS) { if (t.indexOf(a) !== -1) return true; }
        return false;
      }
      // Prefer the smallest container that carries a detail anchor.
      let container = null;
      const candSel = ['[class*="submission"]', '[class*="conversation"]', '[class*="thread"]', '[role="dialog"]', '[class*="detail"]', '[class*="drawer"]', 'main'];
      for (const sel of candSel) {
        try {
          const nodes = Array.from(document.querySelectorAll(sel)).filter(looksLikeDetail);
          if (nodes.length) {
            nodes.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
            container = nodes[0];
            break;
          }
        } catch (_) {}
      }
      const root = container || document.body;

      // The header row of the open submission. In Groover's inline-replace
      // layout the list collapses to JUST this row, so cards.length === 1 means
      // cards[0] IS the open submission — a safe identity for main-side binding
      // even when the list row carried no ?submission link. When >1 card is
      // visible we cannot be sure which is the open one, so leave headerCard null
      // and let buildPayload fall back to the feedback prefix-join (content match)
      // rather than risk binding the detail to the wrong card.
      const headerCard = (cards.length === 1)
        ? { curatorName: cards[0].curatorName, rawStatus: cards[0].rawStatus, dateRaw: cards[0].dateRaw, body: cards[0].body }
        : null;

      // mailto link (the shared curator email, if the user scrolled to it).
      let mailto = null;
      try {
        const a = root.querySelector('a[href^="mailto:"]') || document.querySelector('a[href^="mailto:"]');
        if (a) mailto = (a.getAttribute('href') || '').replace(/^mailto:/i, '').split('?')[0] || null;
      } catch (_) {}

      // The opportunity bullet, e.g. "✓ Main — Add your track to playlist(s)".
      let opportunityRaw = null;
      try {
        for (const el of root.querySelectorAll('*')) {
          if (el.children.length === 0) {
            const t = (el.textContent || '').trim();
            if (/add your track to playlist/i.test(t)) { opportunityRaw = t; break; }
          }
        }
      } catch (_) {}

      // Leaf text blocks (candidates for the full curator feedback) + full text.
      const textBlocks = [];
      try {
        for (const el of root.querySelectorAll('*')) {
          if (el.children.length === 0) {
            const t = (el.textContent || '').trim();
            if (t && t.length > 1) textBlocks.push(t);
            if (textBlocks.length >= 400) break;
          }
        }
      } catch (_) {}
      const fullText = ((root.textContent) || '').slice(0, 12000);

      submissionDetail = { submissionId, mailto, opportunityRaw, headerCard, textBlocks, fullText };
    } catch (_) { submissionDetail = null; }
  }

  // ── Per-track view (?track=NNN) — confirms the user opened a track header ───
  let trackView = null;
  if (trackId) {
    try {
      let releaseDate = null;
      for (const el of document.querySelectorAll('*')) {
        if (el.children.length === 0) {
          const t = (el.textContent || '').trim();
          const m = t.match(/release date[:\\s]*([0-9]{1,2}\\s+\\w+\\s+[0-9]{4})/i);
          if (m) { releaseDate = m[1]; break; }
        }
      }
      trackView = { trackId, releaseDate };
    } catch (_) { trackView = { trackId, releaseDate: null }; }
  }

  return {
    bandStats: nuxt ? nuxt.bandStats : null,
    tracks: nuxt ? nuxt.tracks : [],
    campaigns: nuxt ? nuxt.campaigns : [],
    cards,
    submissionId,
    trackId,
    submissionDetail,
    trackView,
    paginationTotal,
    pathname: location.pathname,
    search: location.search || '',
    bandName: bandName || null,
    bandNameSource: bandNameSource || null,
  };
})()`;

// ── Main-side helpers (ports of the extension internals) ─────────────────────

function _parseGrooverDate(raw) {
  if (!raw) return null;
  try {
    const now = new Date();
    const candidate = new Date(`${String(raw).trim()} ${now.getFullYear()}`);
    if (isNaN(candidate.getTime())) return null;
    if (candidate.getTime() - now.getTime() > 30 * 24 * 60 * 60 * 1000) {
      candidate.setFullYear(now.getFullYear() - 1);
    }
    return candidate.toISOString().slice(0, 10);
  } catch (_) {
    return null;
  }
}

function _parseRefundCredits(body) {
  if (!body) return null;
  const m = String(body).match(/refunded\s+(\d+)\s+grooviz/i);
  return m ? -parseInt(m[1], 10) : null;
}

function _buildTrackMap(tracks) {
  const map = new Map();
  for (const t of tracks || []) {
    if (t && t.id != null && t.name) map.set(String(t.id), String(t.name));
  }
  return map;
}

function _buildCampaignMap(campaigns) {
  const map = new Map();
  for (const c of campaigns || []) {
    if (!c || c.id == null) continue;
    map.set(String(c.id), {
      trackId: c.track_id != null ? String(c.track_id) : null,
      dateSent: c.date_sent ? String(c.date_sent) : null,
      info: c.info ? String(c.info) : null,
    });
  }
  return map;
}

// Strip a trailing truncation ellipsis ("…" or "...") + whitespace, lower-cased.
function _truncPrefix(s) {
  return String(s || '').replace(/[\s.…]+$/, '').trim().toLowerCase();
}

const _EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

// Minimum truncated-preview length we will trust for a feedback prefix-join.
// A short generic opening ("Hi, great track ...") is not curator-unique, so a
// different curator's block sharing that opening could be mis-joined — a
// fabrication risk. Real Groover previews run well past this; require a
// distinctive prefix before upgrading.
const _MIN_JOIN_PREFIX = 24;

/**
 * Extract the enrichment fields from a raw submission-detail object (as produced
 * by the domScript), prefix-joining the curator feedback against the list-row
 * card body so the FULL feedback replaces the truncated preview.
 *
 * Returns { curatorEmail, opportunityType, customMessage, fullFeedback } — any
 * field is null when not confidently found (never fabricated).
 *
 * @param {object} detail   - { submissionId, mailto, opportunityRaw, textBlocks, fullText }
 * @param {object} [card]   - the matching list-row card (for the feedback prefix-join)
 */
function _parseSubmissionDetail(detail, card) {
  if (!detail || typeof detail !== 'object') return null;
  const out = { curatorEmail: null, opportunityType: null, customMessage: null, fullFeedback: null };

  // Email — prefer the mailto link, fall back to an email regex over the text.
  if (detail.mailto && _EMAIL_RE.test(detail.mailto)) {
    out.curatorEmail = detail.mailto.trim();
  } else if (detail.fullText) {
    const m = String(detail.fullText).match(_EMAIL_RE);
    if (m) out.curatorEmail = m[0];
  }

  // Opportunity type — the label before "— Add your track to playlist".
  if (detail.opportunityRaw) {
    const m = String(detail.opportunityRaw).match(/([A-Za-z][A-Za-z /&]*?)\s*[–—-]\s*add your track to playlist/i);
    if (m) {
      const label = m[1].replace(/^[\s✓✔*•]+/, '').trim();
      if (label) out.opportunityType = label;
    }
  }

  const blocks = Array.isArray(detail.textBlocks) ? detail.textBlocks : [];

  // Per-submission "Custom message" — the artist's personalized note to THIS
  // curator (distinct from the track-level campaign.info pitch). Anchored on the
  // literal "Custom message" label; take the following block, or the inline tail.
  for (let i = 0; i < blocks.length; i++) {
    const t = String(blocks[i] || '').trim();
    if (/^custom message[:\s]/i.test(t)) {
      const tail = t.replace(/^custom message[:\s]+/i, '').trim();
      if (tail) { out.customMessage = tail; break; }
    }
    if (/^custom message$/i.test(t) && blocks[i + 1]) {
      out.customMessage = String(blocks[i + 1]).trim() || null;
      break;
    }
  }

  // Full curator feedback — the detail text block that STARTS WITH the card's
  // truncated body prefix (a reliable join). Only upgrade when we find a longer
  // block; never store an unrelated block; require a distinctive prefix.
  const cardBody = card && card.body ? String(card.body) : null;
  if (cardBody) {
    const prefix = _truncPrefix(cardBody);
    if (prefix.length >= _MIN_JOIN_PREFIX) {
      const probe = prefix.slice(0, Math.min(prefix.length, 60));
      let best = null;
      for (const b of blocks) {
        const norm = String(b || '').trim();
        if (norm.toLowerCase().indexOf(probe) === 0) {
          if (!best || norm.length > best.length) best = norm;
        }
      }
      if (best && best.length > cardBody.trim().length) out.fullFeedback = best;
    }
  }

  return out;
}

function _assembleSubmission(card, trackMap, campaignMap, detail, bandName, fallbackTrackTitle) {
  const { curatorName, rawStatus, body, dateRaw } = card;
  const dateResolved = _parseGrooverDate(dateRaw);
  const normalizedStatus = normalizePitchStatus(PLATFORM, rawStatus);

  let playlistUrl = card.playlistUrl || null;
  let feedback = null;
  let credits = null;
  const statusLower = (rawStatus || '').trim().toLowerCase();
  if (statusLower === 'share') {
    if (!playlistUrl && body) {
      const m = String(body).match(/https?:\/\/open\.spotify\.com\/playlist\/[A-Za-z0-9]+/);
      playlistUrl = m ? m[0] : null;
    }
  } else if (statusLower === 'feedback') {
    feedback = body || null;
    playlistUrl = null;
  } else if (statusLower === 'expired') {
    credits = _parseRefundCredits(body);
    playlistUrl = null;
  }

  // Best-effort campaign match: closest date_sent <= dateResolved.
  let bestCampaign = null;
  let bestDelta = Infinity;
  const resolvedTs = dateResolved ? new Date(dateResolved).getTime() : null;
  for (const [, c] of campaignMap) {
    if (!c.dateSent) continue;
    const sentTs = new Date(c.dateSent).getTime();
    if (isNaN(sentTs)) continue;
    if (resolvedTs !== null && sentTs > resolvedTs) continue;
    const delta = resolvedTs !== null ? resolvedTs - sentTs : 0;
    if (delta < bestDelta) { bestDelta = delta; bestCampaign = c; }
  }

  // Campaign match is the primary resolution. When campaigns weren't captured,
  // fall back to a single visited perTrackView if supplied by buildPayload.
  const trackTitle = (bestCampaign && bestCampaign.trackId)
    ? (trackMap.get(bestCampaign.trackId) || null)
    : (fallbackTrackTitle || null);

  // ── Detail enrichment (GAP-3/GAP-5) ─────────────────────────────────────────
  // `detail` is already bound to THIS card by buildPayload (_findDetailForCard),
  // captured only when the USER opened ?submission=NNN. It NEVER creates a new
  // row — it only enriches this card's submission. The full curator feedback
  // (prefix-joined) replaces the truncated list preview; curatorEmail +
  // opportunityType + the per-submission custom message are added.
  // curatorName for the UNIQUE key stays the LIST-ROW name (it is the dedup key
  // component and is never overwritten by a detail render — see the shapeDom
  // reconcile-by-submissionId merge), so enrichment never introduces dedup drift.
  let curatorEmail = null;
  let opportunityType = null;
  let customMessage = null;
  if (detail) {
    const parsed = _parseSubmissionDetail(detail, card);
    if (parsed) {
      curatorEmail = parsed.curatorEmail || null;
      opportunityType = parsed.opportunityType || null;
      customMessage = parsed.customMessage || null;
      if (parsed.fullFeedback) {
        // Upgrade the truncated Feedback-card body to the full curator message.
        if (statusLower === 'feedback' || feedback) feedback = parsed.fullFeedback;
      }
    }
  }

  // GAP-2: the outbound pitch text (campaign.info) was extracted but dropped.
  // It is prose, not a URL — storing it in comment_link would fail the
  // playlisting view's isHttpsUrl render guard, so it rides payload_json via raw.
  const pitchText = bestCampaign && bestCampaign.info ? bestCampaign.info : null;

  // Everything that has no first-class pitch_submissions column rides raw ->
  // payload_json (sync-import line ~353). Omit empty keys so re-imports of an
  // unenriched capture stay byte-stable.
  const raw = {};
  if (pitchText) raw.pitchText = pitchText;
  if (customMessage) raw.customMessage = customMessage;
  if (opportunityType) raw.opportunityType = opportunityType;
  if (card.submissionId) raw.submissionId = String(card.submissionId);

  return {
    trackTitle,
    artistName: bandName || null,
    curatorName: curatorName || null,
    curatorEmail,
    playlistName: null,
    playlistUrl,
    playlistSaves: null,
    pitchType: 'playlist',
    credits,
    status: normalizedStatus,
    feedback,
    datePitched: bestCampaign && bestCampaign.dateSent ? bestCampaign.dateSent : null,
    dateResolved,
    commentLink: null,
    ...(Object.keys(raw).length ? { raw } : {}),
  };
}

// ── JSON (network) helpers — spec §2.1 ───────────────────────────────────────

function _int(v) {
  const n = typeof v === 'number' ? v : parseInt(String(v == null ? '' : v), 10);
  return Number.isFinite(n) ? n : null;
}

/** Pull `limit`/`offset` off a list URL. Absent params are honestly null. */
function _pageParamsFromUrl(url) {
  const out = { limit: null, offset: null };
  try {
    const q = String(url || '');
    const lm = q.match(/[?&]limit=(\d+)/);
    const om = q.match(/[?&]offset=(\d+)/);
    if (lm) out.limit = _int(lm[1]);
    if (om) out.offset = _int(om[1]);
  } catch (_) { /* keep nulls */ }
  return out;
}

/**
 * Read a DRF pagination envelope. TWO CONVENTIONS COEXIST on Groover
 * (spec §2.1): on `submissions` `next` is a URL STRING; on
 * `influencer/statsv3?bulk` `next` is a BOOLEAN. Branch on the TYPE — never
 * assume one convention, and never mistake one for the other.
 *
 * @returns {{count:number|null, hasNext:boolean|null, nextKind:'url'|'bool'|'none'}}
 */
function _readEnvelope(body) {
  const out = { count: null, hasNext: null, nextKind: 'none' };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return out;
  out.count = _int(body.count);
  const next = body.next;
  if (typeof next === 'boolean') { out.nextKind = 'bool'; out.hasNext = next; }
  else if (typeof next === 'string' && next) { out.nextKind = 'url'; out.hasNext = true; }
  else if (next === null || next === undefined) { out.hasNext = false; }
  return out;
}

// Groover's short internal `status` code family → the legacy DOM status token
// `normalizePitchStatus` already understands. contract.js is FROZEN, so the
// mapping lands here; the raw `status` code AND `progress_status` are BOTH kept
// on the emitted row so drift stays visible instead of being erased.
//
// The share-vs-feedback distinction is DERIVED FROM DATA, not guessed: a curator
// who actually shared has a `given_opportunities[]` entry whose own `status` is
// `done`. A `done` submission whose opportunity is still `pending` is a promise,
// not a share — it stays `feedback`. Nothing is inferred from the decision-code
// integers (`answer.decisions`), whose meaning the census did not establish.
function _statusTokenFromJson(row) {
  const prog = String(row && row.progress_status || '').toLowerCase();
  if (prog === 'expired' || prog === 'canceled' || prog === 'cancelled') return 'expired';
  const opps = (row && row.answer && Array.isArray(row.answer.given_opportunities))
    ? row.answer.given_opportunities : [];
  const shared = opps.some((o) => o && String(o.status || '').toLowerCase() === 'done');
  if (prog === 'done') return shared ? 'share' : 'feedback';
  if (shared) return 'share';
  return null; // in_progress / unknown → PENDING via normalizePitchStatus
}

/** First completed playlist link on the answer, if any. Never fabricated. */
function _shareLinkFromJson(row) {
  const ans = row && row.answer;
  if (!ans) return null;
  const opps = Array.isArray(ans.given_opportunities) ? ans.given_opportunities : [];
  for (const o of opps) {
    if (!o || String(o.status || '').toLowerCase() !== 'done') continue;
    const links = Array.isArray(o.links) ? o.links : [];
    for (const l of links) if (typeof l === 'string' && /^https?:\/\//.test(l)) return l;
  }
  if (typeof ans.link === 'string' && /^https?:\/\//.test(ans.link)) return ans.link;
  return null;
}

/** Compact the listen/share telemetry rows (`given_opportunities[]`). */
function _opportunitiesFromJson(row) {
  const ans = row && row.answer;
  const opps = (ans && Array.isArray(ans.given_opportunities)) ? ans.given_opportunities : [];
  const out = [];
  for (const o of opps) {
    if (!o || typeof o !== 'object') continue;
    const links = Array.isArray(o.links) ? o.links.filter((l) => typeof l === 'string') : [];
    let position = null;
    try {
      const ctx = o.context && typeof o.context === 'object' ? o.context : null;
      if (ctx) {
        for (const k of Object.keys(ctx)) {
          const p = ctx[k] && _int(ctx[k].position);
          if (p != null) { position = p; break; }
        }
      }
    } catch (_) { /* position stays null */ }
    out.push({
      id: o.id != null ? String(o.id) : null,
      opportunity: o.opportunity != null ? String(o.opportunity) : null,
      status: o.status != null ? String(o.status) : null,
      links,
      playlistPosition: position,
      completedAt: o.completed_at != null ? String(o.completed_at) : null,
    });
  }
  return out;
}

const _ISO_DAY = (v) => {
  if (v == null) return null;
  const s = String(v);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
};

/**
 * Normalize ONE `results[]` submission row into the typed record the payload is
 * built from. The curator NAME is deliberately absent here: `row.influencer` is
 * a bare id, and the name comes from a LATER `statsv3` join at buildPayload
 * time. A submission whose influencer id has no observed stats row keeps a NULL
 * curator name FOREVER — a placeholder would be a fabrication (spec §2.1).
 */
function _normalizeJsonSubmission(row) {
  if (!row || typeof row !== 'object' || row.id == null) return null;
  const track = row.track && typeof row.track === 'object' ? row.track : null;
  const campaign = row.campaign && typeof row.campaign === 'object' ? row.campaign : null;
  const ans = row.answer && typeof row.answer === 'object' ? row.answer : null;
  const messages = (ans && Array.isArray(ans.messages))
    ? ans.messages.map((m) => (m && m.message != null ? String(m.message) : null)).filter(Boolean)
    : [];
  return {
    submissionId: String(row.id),
    statusToken: _statusTokenFromJson(row),
    statusCode: row.status != null ? String(row.status) : null,
    progressStatus: row.progress_status != null ? String(row.progress_status) : null,
    statusHistory: Array.isArray(row.status_history) ? row.status_history : [],
    influencerId: row.influencer != null ? String(row.influencer) : null,
    influencerEmail: typeof row.influencer_email === 'string' ? row.influencer_email : null,
    influencerCost: row.influencer_cost != null ? String(row.influencer_cost) : null,
    trackId: track && track.id != null ? String(track.id) : null,
    trackName: track && track.name != null ? String(track.name) : null,
    trackLink: track && track.link != null ? String(track.link) : null,
    albumCover: track && track.album_cover != null ? String(track.album_cover) : null,
    releaseDate: track ? _ISO_DAY(track.release_date) : null,
    campaignId: campaign && campaign.id != null ? String(campaign.id) : null,
    campaignInfo: campaign && campaign.info != null ? String(campaign.info) : null,
    dateSent: _ISO_DAY(row.date_sent),
    dateAnswered: _ISO_DAY(row.date_answered),
    dateShared: _ISO_DAY(row.date_shared),
    deadlineDate: _ISO_DAY(row.deadline_date),
    expiryDate: _ISO_DAY(row.expiry_date),
    feedback: ans && typeof ans.feedback === 'string' && ans.feedback.trim() ? ans.feedback : null,
    rating: ans && ans.rating != null ? ans.rating : null,
    answerId: ans && ans.id != null ? String(ans.id) : null,
    answerLink: ans && typeof ans.link === 'string' ? ans.link : null,
    decisions: ans && Array.isArray(ans.decisions) ? ans.decisions : [],
    messages,
    shareLink: _shareLinkFromJson(row),
    opportunities: _opportunitiesFromJson(row),
    refundRequestedAt: _ISO_DAY(row.artist_requested_refund_at),
    isRefundPossible: typeof row.is_refund_possible === 'boolean' ? row.is_refund_possible : null,
  };
}

/**
 * Keep ONLY the identity + headline fields off a `statsv3` influencer row. The
 * live payload is very wide (per-genre acceptance-rate maps); the rest is
 * dropped AT PARSE TIME rather than carried in state (spec §2.1).
 */
function _normalizeInfluencer(row) {
  if (!row || typeof row !== 'object') return null;
  const id = row.id != null ? String(row.id) : (row.pk != null ? String(row.pk) : null);
  if (!id) return null;
  const name = typeof row.entity === 'string' && row.entity.trim() ? row.entity.trim() : null;
  const ls = row.latest_stats && typeof row.latest_stats === 'object' ? row.latest_stats : null;
  return {
    id,
    name,                                  // may be null — NEVER synthesised
    cost: row.cost != null ? row.cost : null,
    followers: _int(row.followers),
    slug: typeof row.slug === 'string' ? row.slug : null,
    acceptanceRate: ls && ls.acceptation_rate != null ? ls.acceptation_rate : null,
    answerRateMonthly: ls && ls.answer_rate_monthly != null ? ls.answer_rate_monthly : null,
  };
}

/**
 * The union of every submission the run captured, JSON-first.
 *
 * A JSON row ALWAYS wins over a DOM card for the same submission: DOM cards are
 * a text-anchored reconstruction of exactly this data. A DOM card is emitted
 * only when no JSON row claims it —
 *   1. by submission id (the strong, id-carrying case), then
 *   2. by (curator name + resolved date) when BOTH sides carry a non-empty
 *      curator name — the overlay layout where the list row had no id link.
 * A DOM card with no id and no curator name is never folded away on a guess; it
 * is emitted, so an honest duplicate is preferable to a silent deletion.
 *
 * @returns {{ json: object[], domCards: object[] }}
 */
function _unionRows(state) {
  // Scope to the ACTIVE band. A shared Groover login hosts several bands, and a
  // payload carries exactly one artistRef — emitting another band's rows would
  // be cross-artist contamination, not extra coverage.
  const band = state.activeBandId || null;
  const all = [...state.jsonById.values()];
  const json = band ? all.filter((j) => j.bandId == null || j.bandId === band) : all;
  const claimedIds = new Set(json.map((j) => j.submissionId));
  const identityKeys = new Set();
  for (const j of json) {
    const inf = j.influencerId ? state.influencerById.get(j.influencerId) : null;
    const n = String((inf && inf.name) || '').trim().toLowerCase();
    const d = j.dateAnswered || j.dateShared || j.dateSent || '';
    if (n) identityKeys.add(`${n}§${d}`);
  }
  const domCards = [];
  for (const card of state.cardsByKey.values()) {
    const sid = card.submissionId ? String(card.submissionId) : null;
    if (sid && claimedIds.has(sid)) continue;
    const n = String(card.curatorName || '').trim().toLowerCase();
    if (n) {
      const d = _parseGrooverDate(card.dateRaw) || '';
      if (identityKeys.has(`${n}§${d}`)) continue;
    }
    domCards.push(card);
  }
  return { json, domCards };
}

/** Rows captured so far, across BOTH lanes (the responseFeed numerator). */
function _capturedCount(state) {
  const { json, domCards } = _unionRows(state);
  return json.length + domCards.length;
}

/** The generic coverage record for the responseFeed role (spec §3 CAP-41). */
function _feedCoverage(state) {
  const hasApi = state.apiCount != null;
  return {
    observed: _capturedCount(state),
    // `expected: null` is an HONEST unknown denominator, never an implied zero.
    expected: hasApi ? state.apiCount : null,
    source: hasApi ? 'api' : 'dom',
  };
}

function _noteIssue(state, issue) {
  if (!Array.isArray(state._domIssues)) state._domIssues = [];
  if (state._domIssues.length >= 200) return;
  state._domIssues.push(issue);
}

// ── Shaper surface ────────────────────────────────────────────────────────────

function createState() {
  return {
    bandStats: null,
    tracks: [],
    campaigns: [],
    cardsByKey: new Map(),       // dedupe key → card (feed grows as the user scrolls)
    keyBySubmissionId: new Map(), // submissionId → the FIRST cardsByKey key seen for it
    detailsById: new Map(),      // submissionId → raw detail (per opened ?submission=NNN)
    visitedTracks: new Set(),    // trackIds whose per-track view the user opened
    responseTotal: null,         // authoritative total — API envelope `count` ONLY
    pathname: null,
    bandName: null,
    bandNameSource: null,
    // ── JSON lane (spec §2.1) ────────────────────────────────────────────────
    jsonById: new Map(),         // submissionId → normalized JSON submission
    influencerById: new Map(),   // influencer id → { name, cost, followers, … }
    apiCount: null,              // DRF envelope `count` — the ONLY denominator
    apiCountByBand: new Map(),   // band_id → its own envelope count
    activeBandId: null,          // band_id of the latest observed submissions page
    pagesByOffset: new Map(),    // "band:offset" → { count, limit, offset, receivedRows }
    domPaginationTotal: null,    // scraped footer total — CROSS-CHECK ONLY
    apiTracksById: new Map(),    // track id → { name, link, releaseDate }
    apiCampaigns: [],            // /filter-campaign/ rows (track linkage)
    sentForTrack: new Map(),     // track id → services sent
    submissionMeta: null,        // /submission/meta/ aggregate counts
    submissionsCount: null,      // /submissions/count/ aggregate block
    ratingCriteriaByAnswer: new Map(), // answer id → criteria rows
    _domIssues: [],              // honesty forensics (mismatches, unresolved joins)
  };
}

/**
 * Network matcher. Groover is now a NETWORK shaper with a DOM fallback; see
 * MATCHERS above. `method` is accepted for interface parity (all Groover
 * endpoints consumed here are GET) and never used to widen the surface.
 */
function matches(url) {
  const u = String(url || '');
  for (const m of MATCHERS) {
    if (m.test(u)) return m.id;
  }
  return null;
}

/**
 * Feed ONE matched network response. Read-only: `evt.json` is a body the page's
 * own session already received. The observer NEVER follows `next` — reaching
 * page 2 is the USER's scroll; we read whatever that scroll caused.
 *
 * @param {{url:string, json:any}} evt
 * @param {object} state
 * @returns {{roles:string[], coverage?:object, degraded?:string[]}|null}
 */
function shape(evt, state) {
  if (!evt || !state) return null;
  const url = String(evt.url || '');
  const role = matches(url);
  if (!role) return null;
  const body = evt.json;
  if (body === null || body === undefined) return null;
  const roles = [];
  const degraded = [];

  switch (role) {
    case 'submissions': {
      const env = _readEnvelope(body);
      const rows = (body && Array.isArray(body.results)) ? body.results : null;
      if (!rows) return null;
      const { limit, offset } = _pageParamsFromUrl(url);
      // Groover's shared login can switch bands ("Use Groover as …"), and a
      // count from band A must NEVER become the denominator for band B's rows.
      // Every page is therefore tagged with its own band_id, and the ACTIVE band
      // (the one the user's latest scroll requested) owns both the denominator
      // and the emitted rows.
      const bm = url.match(/[?&]band_id=(\d+)/);
      const bandId = bm ? bm[1] : null;
      if (bandId) state.activeBandId = bandId;
      // A `track_ids`-filtered page's `count` is that TRACK's total, not the
      // feed's. Treating it as the responseFeed denominator would swap in a much
      // smaller number and declare a partial capture complete — the 3-of-73
      // defect wearing a different hat. Only the UNFILTERED feed sets the total.
      const filtered = /[?&]track_ids=/.test(url);
      // §2.1: state.responseTotal comes from the API `count` and ONLY from it.
      if (env.count != null && !filtered) {
        state.apiCountByBand.set(bandId || 'unknown', env.count);
        state.apiCount = state.apiCountByBand.get(state.activeBandId || 'unknown');
        if (state.apiCount == null) state.apiCount = env.count;
        state.responseTotal = state.apiCount;
        // The scraped footer total is a CROSS-CHECK, never a source.
        if (state.domPaginationTotal != null && state.domPaginationTotal !== state.apiCount) {
          _noteIssue(state, {
            type: 'groover_total_mismatch',
            apiCount: state.apiCount,
            domPaginationTotal: state.domPaginationTotal,
          });
        }
      }
      let added = 0;
      for (const raw of rows) {
        const norm = _normalizeJsonSubmission(raw);
        if (!norm) continue;
        norm.bandId = bandId;
        const prev = state.jsonById.get(norm.submissionId);
        // Re-observing the same submission OVERWRITES with the fresher row
        // (idempotent union across offsets); it never forks a second row.
        state.jsonById.set(norm.submissionId, prev ? { ...prev, ...norm } : norm);
        if (!prev) added++;
        // A JSON row is authoritative for a DOM card carrying the same id.
        if (state.keyBySubmissionId.has(norm.submissionId)) {
          const key = state.keyBySubmissionId.get(norm.submissionId);
          const card = state.cardsByKey.get(key);
          if (card) card._supersededByJson = true;
        }
      }
      state.pagesByOffset.set(`${bandId || 'unknown'}:${filtered ? 'track' : 'all'}:${offset == null ? 'unknown' : offset}`, {
        bandId, trackFiltered: filtered, count: env.count, limit, offset,
        receivedRows: rows.length, nextKind: env.nextKind,
      });
      if (added > 0 || rows.length > 0) roles.push('responseFeed');
      break;
    }

    case 'submissions-count': {
      // Aggregate cross-check block ({ campaigns, opportunities }); NOT the
      // responseFeed denominator — that is the list envelope's `count`.
      if (body && typeof body === 'object' && !Array.isArray(body)) state.submissionsCount = body;
      break;
    }

    case 'submission-meta': {
      if (body && typeof body === 'object' && !Array.isArray(body)) state.submissionMeta = body;
      break;
    }

    case 'tracks': {
      const rows = Array.isArray(body) ? body
        : (body && Array.isArray(body.results) ? body.results : (body && body.id != null ? [body] : null));
      if (!rows || rows.length === 0) return null;
      for (const t of rows) {
        if (!t || t.id == null) continue;
        const id = String(t.id);
        const prev = state.apiTracksById.get(id) || {};
        state.apiTracksById.set(id, {
          id,
          name: t.name != null ? String(t.name) : (prev.name || null),
          link: t.link != null ? String(t.link) : (prev.link || null),
          releaseDate: _ISO_DAY(t.release_date) || prev.releaseDate || null,
          albumCover: t.album_cover != null ? String(t.album_cover) : (prev.albumCover || null),
        });
      }
      roles.push('tracks');
      // A per-track detail response on `/core/track/track/{id}/` is the JSON
      // twin of the ?track=NNN gesture the DOM lane calls perTrackView. The user
      // opening that track is what caused it; we only read the result.
      const detail = url.match(/\/core\/track\/track\/(\d+)\//);
      if (detail) {
        state.visitedTracks.add(detail[1]);
        roles.push('perTrackView');
      }
      break;
    }

    case 'campaigns': {
      if (/\/sent_for_track\//.test(url)) {
        const tm = url.match(/[?&]track=(\d+)/);
        if (tm && Array.isArray(body)) state.sentForTrack.set(tm[1], body.length);
        // sent_for_track alone is not the campaigns feed; no role.
        break;
      }
      const rows = Array.isArray(body) ? body : (body && Array.isArray(body.results) ? body.results : null);
      if (!rows || rows.length === 0) return null;
      state.apiCampaigns = rows;
      // JSON campaigns are authoritative track linkage — feed the same
      // campaignMap the DOM lane builds so buildPayload is source-agnostic.
      if (!Array.isArray(state.campaigns) || state.campaigns.length === 0) state.campaigns = rows;
      roles.push('campaigns');
      break;
    }

    case 'band-stats': {
      if (/\/band\/self\//.test(url)) {
        const rows = (body && Array.isArray(body.results)) ? body.results : null;
        if (!rows || rows.length === 0) return null;
        const band = rows[0];
        if (band && !state.bandName) {
          const n = band.name || band.band_name || null;
          if (n && String(n).trim()) { state.bandName = String(n).trim(); state.bandNameSource = 'api_band_self'; }
        }
        roles.push('bandStats');
        break;
      }
      // /band/{id}/stats/ — the same block shapeDom stores.
      if (body && typeof body === 'object' && typeof body.feedbacks === 'number') {
        state.bandStats = body;
        roles.push('bandStats');
      }
      break;
    }

    case 'influencers': {
      // The curator-identity join. `next` here is a BOOLEAN — reading it as a
      // URL (the submissions convention) would be a type confusion; _readEnvelope
      // branches on the type and neither convention is mistaken for the other.
      const env = _readEnvelope(body);
      if (env.nextKind === 'url') {
        _noteIssue(state, { type: 'groover_statsv3_next_convention_changed', nextKind: env.nextKind });
      }
      const rows = (body && Array.isArray(body.results)) ? body.results : (Array.isArray(body) ? body : null);
      if (!rows || rows.length === 0) return null;
      let learned = 0;
      for (const r of rows) {
        const inf = _normalizeInfluencer(r);
        if (!inf) continue;
        const prev = state.influencerById.get(inf.id);
        state.influencerById.set(inf.id, prev ? { ...prev, ...inf } : inf);
        learned++;
      }
      // Curator identity is a JOIN, not a checklist role (spec §4).
      if (learned === 0) return null;
      break;
    }

    case 'rating-criteria': {
      const am = url.match(/[?&]answer_id=(\d+)/);
      const rows = Array.isArray(body) ? body : (body && Array.isArray(body.results) ? body.results : null);
      if (!am || !rows || rows.length === 0) return null;
      state.ratingCriteriaByAnswer.set(am[1], rows.map((c) => ({
        id: c && c.id != null ? String(c.id) : null,
        name: c && c.name != null ? String(c.name) : null,
      })));
      roles.push('submissionDetail');
      break;
    }

    default:
      return null;
  }

  const out = { roles };
  if (state.jsonById.size > 0 || state.cardsByKey.size > 0) {
    out.coverage = { responseFeed: _feedCoverage(state) };
  }
  // An unresolved curator join is a visible shortfall, not a silent null.
  const unresolvedJoins = [...state.jsonById.values()]
    .filter((j) => j.influencerId && !state.influencerById.has(j.influencerId)).length;
  if (unresolvedJoins > 0) degraded.push('curator-join-unresolved');
  if (degraded.length > 0) out.degraded = degraded;
  if (roles.length === 0 && !out.coverage) return null;
  return out;
}

// Dedup key for a feed card. ALWAYS the legacy curator+status+date+body key — it
// is the pitch_submissions UNIQUE-key identity and MUST stay stable across polls.
// submissionId is NEVER part of the key: keying by id would fork one submission
// into two rows when the list row (no ?submission link) and the detail-open poll
// (id stamped) produce different keys. The id is reconciled separately (see
// shapeDom's keyBySubmissionId index) so a later id-bearing poll merges onto the
// first-seen card instead of inserting a duplicate.
function _cardKey(card) {
  return [card.curatorName || '', card.rawStatus || '', card.dateRaw || '', (card.body || '').slice(0, 80)].join('§');
}

// Bind each captured submission-detail to EXACTLY ONE feed card, strongest
// signal first, so a detail can never enrich two rows (the symptom if a near-
// duplicate card also matched by prefix). Returns Map(card -> detail).
//   pass 1: the card's own submissionId (set on the open row / copied in merge)
//   pass 2: the detail's header-card identity (same legacy key) — covers a layout
//           where the list row never carried an id but exactly one card was open
//   pass 3: a feedback prefix-join (the detail block that starts with the card's
//           >=24-char truncated preview) — content match for the overlay layout
// A detail consumed by an earlier pass is never reconsidered, so the strongest
// match wins regardless of card iteration order.
function _bindDetails(cards, detailsById) {
  const bound = new Map();
  if (!detailsById || detailsById.size === 0) return bound;
  const consumed = new Set();

  for (const card of cards) {
    const sid = card.submissionId ? String(card.submissionId) : null;
    if (sid && !consumed.has(sid) && detailsById.has(sid)) {
      bound.set(card, detailsById.get(sid));
      consumed.add(sid);
    }
  }
  for (const card of cards) {
    if (bound.has(card)) continue;
    const ckey = _cardKey(card);
    for (const d of detailsById.values()) {
      const sid = String(d.submissionId);
      if (consumed.has(sid)) continue;
      if (d.headerCard && _cardKey(d.headerCard) === ckey) {
        bound.set(card, d); consumed.add(sid); break;
      }
    }
  }
  for (const card of cards) {
    if (bound.has(card)) continue;
    const prefix = _truncPrefix(card.body);
    if (prefix.length < _MIN_JOIN_PREFIX) continue;
    const probe = prefix.slice(0, Math.min(prefix.length, 60));
    for (const d of detailsById.values()) {
      const sid = String(d.submissionId);
      if (consumed.has(sid)) continue;
      if (Array.isArray(d.textBlocks) &&
          d.textBlocks.some((b) => String(b || '').trim().toLowerCase().indexOf(probe) === 0)) {
        bound.set(card, d); consumed.add(sid); break;
      }
    }
  }
  return bound;
}

/**
 * Feed one DOM-poll result. Returns { roles } per the checklist-spec groover
 * roles: bandStats / tracks / campaigns / responseFeed / submissionDetail /
 * perTrackView (the last three are optional, per-gesture).
 */
function shapeDom(result, state) {
  if (!result || typeof result !== 'object') return null;
  const roles = [];

  if (result.bandStats && typeof result.bandStats === 'object'
      && typeof result.bandStats.feedbacks === 'number') {
    state.bandStats = result.bandStats;
    roles.push('bandStats');
  }
  if (Array.isArray(result.tracks) && result.tracks.length > 0) {
    state.tracks = result.tracks;
    roles.push('tracks');
  }
  if (Array.isArray(result.campaigns) && result.campaigns.length > 0) {
    state.campaigns = result.campaigns;
    // Only satisfy the role when the user specifically visited the campaigns
    // page — not when campaigns auto-loaded from the dashboard NUXT island.
    // state.campaigns is always updated so the fallback track-linkage path
    // (single-track perTrackView) still has whatever data was captured.
    const onCampaignsPage = typeof result.pathname === 'string' &&
      result.pathname.toLowerCase().includes('campaign');
    if (onCampaignsPage) roles.push('campaigns');
  }
  if (Array.isArray(result.cards) && result.cards.length > 0) {
    for (const card of result.cards) {
      const sid = card.submissionId ? String(card.submissionId) : null;
      // Reconcile by submissionId: the FIRST key seen for a submission is
      // canonical, so a later poll whose row rendered a different curator name
      // (e.g. a fuller detail-header name) merges onto the original card instead
      // of forking a second row. This makes curator_name (the UNIQUE-key
      // component) deterministic and poll-order-independent.
      let key = _cardKey(card);
      if (sid && state.keyBySubmissionId.has(sid)) {
        key = state.keyBySubmissionId.get(sid);
      }
      if (state.cardsByKey.has(key)) {
        // Merge: enrich the first-seen card without ever overwriting its
        // identity (curatorName/rawStatus/dateRaw/body stay as first captured).
        const prev = state.cardsByKey.get(key);
        if (!prev.submissionId && card.submissionId) prev.submissionId = card.submissionId;
        if (!prev.playlistUrl && card.playlistUrl) prev.playlistUrl = card.playlistUrl;
      } else {
        state.cardsByKey.set(key, card);
      }
      if (sid && !state.keyBySubmissionId.has(sid)) state.keyBySubmissionId.set(sid, key);
    }
    roles.push('responseFeed');
  }

  // Per-submission detail (optional) — only when the USER opened ?submission=NNN.
  if (result.submissionDetail && result.submissionDetail.submissionId) {
    state.detailsById.set(String(result.submissionDetail.submissionId), result.submissionDetail);
    roles.push('submissionDetail');
  }

  // Per-track view (optional) — confirms the user opened a track header.
  if (result.trackView && result.trackView.trackId) {
    state.visitedTracks.add(String(result.trackView.trackId));
    roles.push('perTrackView');
  }

  // Pagination total. §2.1 RETIRES this as a SOURCE: the scraped footer string
  // ("1 – 20 of 69") is now only a CROSS-CHECK against the API envelope `count`,
  // because a footer-derived denominator is exactly what produced the 3-of-73
  // failure class. It fills state.responseTotal ONLY while no API count exists.
  if (typeof result.paginationTotal === 'number' && result.paginationTotal > 0) {
    state.domPaginationTotal = Math.max(state.domPaginationTotal || 0, result.paginationTotal);
    if (state.apiCount == null) {
      state.responseTotal = Math.max(state.responseTotal || 0, result.paginationTotal);
    } else {
      state.responseTotal = state.apiCount;
      if (state.domPaginationTotal !== state.apiCount) {
        _noteIssue(state, {
          type: 'groover_total_mismatch',
          apiCount: state.apiCount,
          domPaginationTotal: state.domPaginationTotal,
        });
      }
    }
  }

  if (result.bandName && typeof result.bandName === 'string' && !state.bandName) {
    state.bandName = result.bandName;
    state.bandNameSource = result.bandNameSource || null;
  }
  if (result.pathname) state.pathname = result.pathname;

  // G3 (unchanged contract): responseFeedCount is the unique DOM card count.
  // The generic coverage record rides alongside it (spec §3 CAP-41) and carries
  // the API denominator when one has been observed.
  const out = { roles, responseFeedCount: state.cardsByKey.size };
  if (state.jsonById.size > 0 || state.cardsByKey.size > 0) {
    out.coverage = { responseFeed: _feedCoverage(state) };
  }
  return out;
}

/**
 * Turn one normalized JSON submission into the emitted payload row.
 *
 * The curator NAME is joined here from `state.influencerById`, built from
 * `/core/influencer/statsv3/?bulk` → `results[].entity`. When the join MISSES,
 * the name stays NULL and the row is marked `curatorNameUnresolved` with the
 * bare influencer id — a placeholder string would be a fabrication (spec §2.1),
 * and a null the consumer can see beats a name the platform never sent.
 */
function _assembleJsonSubmission(j, state, bandName) {
  const inf = j.influencerId ? state.influencerById.get(j.influencerId) : null;
  const curatorName = (inf && inf.name) ? inf.name : null;
  const token = j.statusToken;
  const status = normalizePitchStatus(PLATFORM, token || '');
  const trackFromApi = j.trackId ? state.apiTracksById.get(j.trackId) : null;

  // Legacy field semantics are preserved exactly: feedback carries the curator's
  // message, playlistUrl only ever carries a REAL shared playlist link.
  const isShare = token === 'share';
  const raw = {
    submissionId: j.submissionId,
    source: 'api',
    // The short internal code AND the human-readable one, so drift is visible.
    statusCode: j.statusCode,
    progressStatus: j.progressStatus,
  };
  if (j.campaignInfo) raw.pitchText = j.campaignInfo;
  if (j.campaignId) raw.campaignId = j.campaignId;
  if (j.trackId) raw.trackId = j.trackId;
  if (j.answerId) raw.answerId = j.answerId;
  if (j.rating != null) raw.rating = j.rating;
  if (j.decisions.length) raw.decisions = j.decisions;
  if (j.messages.length) raw.messages = j.messages;
  if (j.opportunities.length) raw.opportunities = j.opportunities;
  if (j.statusHistory.length) raw.statusHistory = j.statusHistory;
  if (j.influencerCost != null) raw.influencerCost = j.influencerCost;
  if (j.dateAnswered) raw.dateAnswered = j.dateAnswered;
  if (j.dateShared) raw.dateShared = j.dateShared;
  if (j.deadlineDate) raw.deadlineDate = j.deadlineDate;
  if (j.expiryDate) raw.expiryDate = j.expiryDate;
  if (j.refundRequestedAt) raw.refundRequestedAt = j.refundRequestedAt;
  if (j.isRefundPossible != null) raw.isRefundPossible = j.isRefundPossible;
  if (j.releaseDate) raw.trackReleaseDate = j.releaseDate;
  if (j.trackLink) raw.trackLink = j.trackLink;
  if (inf) {
    if (inf.followers != null) raw.curatorFollowers = inf.followers;
    if (inf.acceptanceRate != null) raw.curatorAcceptanceRate = inf.acceptanceRate;
  }
  if (!curatorName && j.influencerId) {
    // The honest marker: we KNOW who this is by id, we just never saw the row
    // that names them. Visible instead of papered over.
    raw.curatorNameUnresolved = true;
    raw.influencerId = j.influencerId;
  }
  const criteria = j.answerId ? state.ratingCriteriaByAnswer.get(j.answerId) : null;
  if (criteria && criteria.length) raw.ratingCriteria = criteria;

  return {
    trackTitle: j.trackName || (trackFromApi && trackFromApi.name) || null,
    artistName: bandName || null,
    curatorName,
    curatorEmail: j.influencerEmail || null,
    playlistName: null,
    playlistUrl: isShare ? (j.shareLink || null) : null,
    playlistSaves: null,
    pitchType: 'playlist',
    credits: null,
    status,
    feedback: (token === 'feedback' || j.feedback) ? (j.feedback || null) : null,
    datePitched: j.dateSent || null,
    dateResolved: j.dateAnswered || j.dateShared || null,
    commentLink: null,
    raw,
  };
}

function buildPayload(state) {
  const trackMap = _buildTrackMap(state.tracks);
  const campaignMap = _buildCampaignMap(state.campaigns);

  // When no campaigns were captured, a single-track perTrackView observation
  // gives us a reliable title fallback: the user opened exactly one track's
  // page, so every response on the All-Responses feed must belong to it.
  // With ≥2 visited tracks we cannot safely assign submissions, so skip.
  let fallbackTrackTitle = null;
  if (state.campaigns.length === 0 && state.visitedTracks.size === 1) {
    const [visitedId] = state.visitedTracks;
    fallbackTrackTitle = trackMap.get(String(visitedId)) || null;
  }

  // JSON wins. `_unionRows` returns the JSON rows plus only those DOM cards no
  // JSON row already claims, so a submission never forks into two payload rows
  // when both lanes observed it.
  const { json: jsonRows, domCards: cards } = _unionRows(state);
  const detailForCard = _bindDetails(cards, state.detailsById);

  const submissions = [];
  for (const j of jsonRows) {
    try {
      submissions.push(_assembleJsonSubmission(j, state, state.bandName || null));
    } catch (_) { /* skip malformed JSON row */ }
  }
  for (const card of cards) {
    try {
      submissions.push(_assembleSubmission(card, trackMap, campaignMap, detailForCard.get(card) || null, state.bandName || null, fallbackTrackTitle));
    } catch (_) { /* skip malformed card */ }
  }

  const payload = createPitchingPayload({
    platform: PLATFORM,
    artistRef: {
      id: state.pathname || null,
      url: 'https://groover.co' + (state.pathname || '/en/band/dashboard/'),
      name: state.bandName || null,
    },
    submissions,
  });
  if (!state.bandName) payload._artistUnverified = true;
  if (state.bandStats) payload._bandStats = state.bandStats;
  // G5: flag whether campaigns were captured so sync-import can warn when
  // pitches land without track links. True = linkage was available.
  payload._hasCampaigns = state.campaigns.length > 0;
  // Honest scroll-completeness signal (GAP-4): the all-responses total vs. how
  // many distinct submissions the user actually scrolled into view. cardsByKey is
  // de-duplicated (one entry per submission — see _cardKey + reconcile), so the
  // count never inflates when a detail is opened on an already-listed row. The
  // signal is persisted in pitch_band_stats.payload_json by sync-import (groover
  // path); a consumer can warn "captured N of TOTAL".
  //
  // §2.1 rewrite: `captured` is now the UNION across both lanes and `total` is
  // the API envelope `count` whenever one was observed — the scraped footer
  // string is demoted to a cross-check. The three keys and their meanings are
  // unchanged, so `sync-import`'s groover path stays byte-compatible (§7).
  const captured = submissions.length;
  const total = state.responseTotal != null ? state.responseTotal : null;
  payload._responseFeed = {
    total,
    captured,
    complete: total != null ? captured >= total : null,
  };
  // §7 dual-emit: the honest, tagged record rides in a SIBLING key the current
  // ingest ignores. Nothing above changed shape to make room for it.
  const pages = [...state.pagesByOffset.values()]
    .sort((a, b) => (a.offset == null ? -1 : a.offset) - (b.offset == null ? -1 : b.offset));
  const unresolvedCurators = jsonRows.filter((j) => j.influencerId && !state.influencerById.has(j.influencerId)).length;
  payload.signals = {
    ...(payload.signals && typeof payload.signals === 'object' ? payload.signals : {}),
    tagged: {
      responseFeed: {
        observed: captured,
        expected: total,
        denominatorSource: state.apiCount != null ? 'api' : (state.domPaginationTotal != null ? 'dom' : null),
        apiCount: state.apiCount,
        domPaginationTotal: state.domPaginationTotal,
        jsonRows: jsonRows.length,
        domRows: cards.length,
        pages,
      },
      curatorJoin: {
        observedInfluencers: state.influencerById.size,
        unresolved: unresolvedCurators,
      },
      ...(state.submissionMeta ? { submissionMeta: state.submissionMeta } : {}),
      ...(state.submissionsCount ? { submissionsCount: state.submissionsCount } : {}),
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
  matchers: MATCHERS,
  matches,
  domScript,
  createState,
  shape,
  shapeDom,
  buildPayload,
  // exported for tests
  _readEnvelope,
  _pageParamsFromUrl,
  _statusTokenFromJson,
  _normalizeJsonSubmission,
  _normalizeInfluencer,
  _unionRows,
  _feedCoverage,
  _parseGrooverDate,
  _parseRefundCredits,
  _assembleSubmission,
  _parseSubmissionDetail,
  _buildTrackMap,
  _buildCampaignMap,
};
