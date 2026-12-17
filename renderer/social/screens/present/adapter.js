// screens/present/adapter.js — the async boundary for Present (DESIGN-1.6 §5.7).
//
// 2026-09-25 optimize-16 w2b2 (u28). Present is ONE ReportDocument: the
// EXISTING compose channel (window.api.v2.reportCompositions.compose, through
// adapters/report-adapter.js composeDocument) called with the Weekly preset.
// The engine (electron/v2/report/compose.js → deck.js) attaches `doc.deck`,
// the slide list the stage prints. This file:
//   · builds the Weekly compose request from the ONE renderer preset list
//     (screens/explore/report/derive.js PRESETS, mirrored from the engine and
//     pinned by tests/opt-w2-u28-report.test.js);
//   · drops hidden spans from follower series (adapters/accounts-adapter.js
//     loadHiddenSpans + dropHiddenSpans + hiddenSpanNote — display only, the
//     stored readings are untouched) and adds the span note to the slide;
//   · returns one of four typed states, never merged:
//       { state:'ok', deck, doc }          a deck to present
//       { state:'refused', why }           compose refused (nothing to report)
//       { state:'error', why }             the read failed (R retries)
//       { state:'empty', why }             composed, but no deck (e.g. no brief)
//   · warms the post thumbnails (1.7 deck-17): the cover URLs on the
//     posts-recent / post-history / post-comments slides go through the same
//     main-process `media:cover` proxy the Today latest-posts widget uses, and
//     the slide keeps the resulting sa-cover:// reference as `coverSrc`. A cover
//     that is not ready in time, or that the proxy cannot fetch, has no
//     `coverSrc`, and the slide draws its platform logo tile instead.
// Nothing here computes a figure.

import { composeDocument } from '../../adapters/report-adapter.js';
import { loadHiddenSpans, dropHiddenSpans, hiddenSpanNote } from '../../adapters/accounts-adapter.js';
import { fmtWindow } from '../../lib/passport-format.js';
import { presetById, composeRequest, ensureReportState } from '../explore/report/derive.js';

export const PRESENT_PRESET_ID = 'weekly';

// ── post thumbnails (deck-17 U3) ─────────────────────────────────────────────

const COVER_KINDS = Object.freeze({ 'posts-recent': 'posts', 'post-history': 'posts', 'post-comments': 'comments', 'stream-songs': 'rows', 'best-post': 'posts' });
const SAFE_COVER_SRC = /^(data:image\/|sa-cover:)/i;
const COVER_WARM_MS = 2500;
const COVER_CONCURRENCY = 4;
/** url → warmed sa-cover:// (or data:image) reference; only successes are kept. */
const _warmed = new Map();

function mediaBridge() {
  const api = globalThis.window && globalThis.window.api;
  return (api && api.media && typeof api.media.cover === 'function') ? api.media : null;
}

// The printed report also lists every new post (deck-posts `allPosts`).
const EXPORT_COVER_KINDS = Object.freeze({ ...COVER_KINDS, 'posts-recent': ['posts', 'allPosts'] });

function _fields(kinds, slide) {
  const f = kinds[slide && slide.kind];
  return f ? [].concat(f) : [];
}

function _coverItems(slide, kinds = COVER_KINDS) {
  return [].concat(..._fields(kinds, slide).map((field) => (Array.isArray(slide[field]) ? slide[field] : [])));
}

/** collectCoverUrls(deck) → the distinct CDN cover URLs the deck's post slides carry. */
export function collectCoverUrls(deck, kinds = COVER_KINDS) {
  const out = new Set();
  for (const s of (deck && Array.isArray(deck.slides) ? deck.slides : [])) {
    for (const it of _coverItems(s, kinds)) if (it && typeof it.coverUrl === 'string' && it.coverUrl) out.add(it.coverUrl);
  }
  return [...out];
}

/** applyCoverSrc(deck, map) → a NEW deck whose post slides carry `coverSrc` where the map has one. Pure. */
export function applyCoverSrc(deck, map, kinds = COVER_KINDS) {
  if (!deck || !Array.isArray(deck.slides) || !map || !map.size) return deck;
  const fix = (it) => {
    const src = it && it.coverUrl ? map.get(it.coverUrl) : null;
    return src && SAFE_COVER_SRC.test(src) ? { ...it, coverSrc: src } : it;
  };
  const slides = deck.slides.map((s) => {
    const fields = _fields(kinds, s).filter((f) => Array.isArray(s[f]));
    if (!fields.length) return s;
    const next = { ...s };
    for (const f of fields) next[f] = s[f].map(fix);
    return next;
  });
  return { ...deck, slides };
}

/**
 * warmDeckCovers(deck, opts) → the deck with `coverSrc` on every item whose
 * cover warmed within `timeoutMs`. Never throws, never holds the deck back for
 * longer than the timeout; a manual-upload `data:` cover is used as it is and
 * is never sent to the proxy.
 */
export async function warmDeckCovers(deck, { media = mediaBridge(), timeoutMs = COVER_WARM_MS, concurrency = COVER_CONCURRENCY } = {}) {
  const urls = collectCoverUrls(deck);
  if (!urls.length) return deck;
  const found = new Map();
  const todo = [];
  for (const u of urls) {
    if (_warmed.has(u)) found.set(u, _warmed.get(u));
    else if (/^data:image\//i.test(u)) found.set(u, u);
    else todo.push(u);
  }
  if (todo.length && media) {
    const queue = todo.slice();
    const worker = async () => {
      while (queue.length) {
        const u = queue.shift();
        try {
          const res = await media.cover(u);
          const src = res && (res.coverUrl || res.dataUrl);
          if (typeof src === 'string' && SAFE_COVER_SRC.test(src)) { _warmed.set(u, src); found.set(u, src); }
        } catch (_) { /* this tile keeps its logo fallback */ }
      }
    };
    const pool = Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
    let timer = null;
    await Promise.race([pool, new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
    if (timer) clearTimeout(timer);
  }
  return applyCoverSrc(deck, found);
}

// 2026-10-22: the exported PDF/HTML is a standalone file — it can only show a
// cover embedded as a data:image (document.js `_SAFE_COVER_STANDALONE`), never
// an sa-cover:// link. Before this, the report export never warmed covers at
// all, so every post printed as a logo tile. Same proxy, same fallback: a
// cover that is not ready in time keeps its tile. Export waits longer than the
// live deck because a save is not a screen paint.
const EXPORT_COVER_WARM_MS = 8000;
const _warmedData = new Map();

/** warmDeckCoversForExport(deck, opts) → the deck with data:image `coverSrc` where the proxy answered. */
export async function warmDeckCoversForExport(deck, { media = mediaBridge(), timeoutMs = EXPORT_COVER_WARM_MS, concurrency = COVER_CONCURRENCY } = {}) {
  const urls = collectCoverUrls(deck, EXPORT_COVER_KINDS);
  if (!urls.length) return deck;
  const found = new Map();
  const todo = [];
  for (const u of urls) {
    if (_warmedData.has(u)) found.set(u, _warmedData.get(u));
    else if (/^data:image\//i.test(u)) found.set(u, u);
    else todo.push(u);
  }
  if (todo.length && media) {
    const queue = todo.slice();
    const worker = async () => {
      while (queue.length) {
        const u = queue.shift();
        try {
          const res = await media.cover(u);
          const src = res && res.dataUrl;
          if (typeof src === 'string' && /^data:image\//i.test(src)) { _warmedData.set(u, src); found.set(u, src); }
        } catch (_) { /* this tile keeps its logo fallback */ }
      }
    };
    const pool = Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
    let timer = null;
    await Promise.race([pool, new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
    if (timer) clearTimeout(timer);
  }
  return applyCoverSrc(deck, found, EXPORT_COVER_KINDS);
}

/** warmDocCoversForExport(doc, opts) → a NEW doc whose deck(s) carry data:image covers. Never throws. */
export async function warmDocCoversForExport(doc, opts) {
  if (!doc || typeof doc !== 'object') return doc;
  try {
    const out = { ...doc };
    if (doc.deck) out.deck = await warmDeckCoversForExport(doc.deck, opts);
    if (Array.isArray(doc.decks)) out.decks = await Promise.all(doc.decks.map((d) => warmDeckCoversForExport(d, opts)));
    return out;
  } catch (_) {
    return doc;
  }
}

/** The Weekly compose request (the deck's document). */
export function weeklyRequest({ personaId = null } = {}) {
  const preset = presetById(PRESENT_PRESET_ID);
  const slice = ensureReportState({
    preset: PRESENT_PRESET_ID,
    picks: (preset ? preset.sections : []).map((sectionId) => ({ sectionId, params: {} })),
    windowDays: preset && preset.windowDays ? preset.windowDays : 7,
  });
  return composeRequest(slice, { personaId, name: '' });
}

/**
 * applyHiddenSpans(deck, spans) → a NEW deck whose follower slides carry no
 * point inside a live hidden span for that account, plus the span's note.
 * Pure; exported for the tests.
 */
export function applyHiddenSpans(deck, spans) {
  if (!deck || !Array.isArray(deck.slides) || !Array.isArray(spans) || !spans.length) return deck;
  const fix = (acc) => {
    if (!acc || !Array.isArray(acc.points)) return acc;
    const key = acc.accountKey || null;
    if (!key) return acc;
    const { points, dropped } = dropHiddenSpans(acc.points, spans, key);
    if (!dropped) return acc;
    return { ...acc, points, hiddenNote: hiddenSpanNote(spans, key, (a, b) => fmtWindow(a, b)) || null };
  };
  const slides = deck.slides.map((s) => (s && s.kind === 'followers'
    ? { ...s, hero: fix(s.hero), others: (s.others || []).map(fix) }
    : s));
  return { ...deck, slides };
}

/** loadPresentDeck(accountId, opts) → one of the four typed states above. */
export async function loadPresentDeck(accountId, { personaId = null } = {}) {
  if (!accountId) return { state: 'error', why: 'No artist is selected.' };
  const [result, spans] = await Promise.all([
    composeDocument(accountId, weeklyRequest({ personaId })),
    loadHiddenSpans(accountId).catch(() => []),
  ]);
  if (!result || result.ok !== true) {
    if (result && result.refusal) {
      return { state: 'refused', why: String(result.refusal.why || 'There is nothing to present for this week.') };
    }
    return { state: 'error', why: String((result && result.error) || 'This week’s slides could not be prepared.') };
  }
  if (!result.deck || result.deck.ok !== true || !Array.isArray(result.deck.slides) || !result.deck.slides.length) {
    return { state: 'empty', why: 'This week’s document has no slides to show.', doc: result };
  }
  let deck = applyHiddenSpans(result.deck, spans);
  try { deck = await warmDeckCovers(deck); } catch (_) { /* thumbnails are an extra, never a blocker */ }
  return { state: 'ok', deck, doc: result };
}

/**
 * loadRosterDecks(artists) → [{ artistId, name, result }] in the order given
 * (the workspace's own order; fairness: fixed, never ranked).
 */
export async function loadRosterDecks(artists) {
  const list = (Array.isArray(artists) ? artists : []).filter((a) => a && a.id);
  const results = await Promise.all(list.map((a) => loadPresentDeck(a.id)));
  return list.map((a, i) => ({ artistId: a.id, name: a.name || '', result: results[i] }));
}
