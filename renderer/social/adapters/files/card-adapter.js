// adapters/files/card-adapter.js — the ONE Files card's view model, plus the
// shared thumbnail and card caches (1.7 U8).
//
// The card sits on a release page, an event sheet, a Journal day and the drop
// sheet (UI-17-BUILD-PLAN §2 U8/U9). Its header count always equals what it
// holds: "Files 7 · 5 images · 2 documents". Release slots (Cover · Press ·
// One-sheet · Bio) and event slots (Rider · Flyer) come from the read model's
// `slots` (a file of that Type is attached; nothing more is claimed).
//
// Caches live here so the library and every card share one thumbnail read
// (files:thumbs, at most 48 ids per call) and a card is read once per owner
// until a write invalidates it.
import { fileVM, fmtCountWord, typeLabel, callFiles } from './library-adapter.js';

const SLOT_LABELS = Object.freeze({ cover: 'Cover', press: 'Press', one_sheet: 'One-sheet', bio: 'Bio', rider: 'Rider', flyer: 'Flyer' });
const SLOT_PLURALS = Object.freeze({ cover: 'covers', press: 'press files', one_sheet: 'one-sheets', bio: 'bios', rider: 'riders', flyer: 'flyers', photo: 'photos', logo: 'logos' });
const DROP_HINT = Object.freeze({ release: 'A cover, press photo, one-sheet or bio', event: 'A rider, flyer or booking email', journal: 'Anything for this day' });

/** The image columns a card draws at each container width (23-files.css .fc-imgs). */
export const CARD_COLS = Object.freeze([3, 4, 6]);

/**
 * cardVM(card, { owner, id, label, thumbs, selectedId }) → the card model, or
 * { state: 'loading' | 'error' } before / without a read.
 * The header summary comes from the read model's byFamily (every file on the
 * card, not the rows read). Images never vanish silently: for each column
 * count the card draws (3 / 4 / 6), `fit[cols]` says how many tiles show and
 * how many the "+N more" tile stands for, so the tiles shown + N = the images.
 */
export function cardVM(card, { owner = 'release', id = '', label = '', thumbs = {}, selectedId = null, orgName = '' } = {}) {
  const base = { owner, id: String(id || ''), label: String(label || ''), dropHint: DROP_HINT[owner] || DROP_HINT.journal };
  if (card == null) return { ...base, state: 'loading' };
  if (!card.ok) return { ...base, state: 'error', error: card.error ? String(card.error) : '' };
  const items = (Array.isArray(card.items) ? card.items : []).map((i) => fileVM(i, { thumbs, orgName, selectedId }));
  const images = items.filter((f) => f.isImage);
  const docs = items.filter((f) => !f.isImage);
  const count = typeof card.count === 'number' ? card.count : items.length;
  const fam = card.byFamily && typeof card.byFamily === 'object' ? card.byFamily : null;
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const imageTotal = fam ? n(fam.image) : images.length;
  const docTotal = fam ? n(fam.document) + n(fam.import) : docs.length;
  const parts = [];
  if (imageTotal) parts.push(fmtCountWord(imageTotal, 'image', 'images'));
  if (docTotal) parts.push(fmtCountWord(docTotal, 'document', 'documents'));
  const fit = {};
  for (const cols of CARD_COLS) {
    const room = imageTotal > cols ? cols - 1 : cols;
    const shown = Math.min(images.length, room);
    fit[cols] = { shown, more: Math.max(0, imageTotal - shown) };
  }
  const slots = (Array.isArray(card.slots) ? card.slots : []).map((s) => ({ type: s.type, label: SLOT_LABELS[s.type] || typeLabel(s.type), plural: SLOT_PLURALS[s.type] || `${typeLabel(s.type).toLowerCase()} files`, filled: (s.count || 0) > 0 }));
  const docsHidden = Math.max(0, docTotal - docs.length);
  return { ...base, state: count ? 'full' : 'empty', count, summary: parts.join(' · '), slots, images, docs, imageTotal, docTotal, fit, docsHidden,
    hidden: Math.max(0, count - items.length) };
}

// ── shared caches ───────────────────────────────────────────────────────────

const _thumbs = new Map(); // id → dataUrl | null (null = asked, none)
const _inflight = new Set();
const _cards = new Map(); // `${owner}:${id}` → card answer
const _cardsInflight = new Set();

export function thumbsFor(ids) {
  const out = {};
  for (const id of ids || []) if (_thumbs.has(id)) out[id] = _thumbs.get(id);
  return out;
}
export function allThumbs() { return Object.fromEntries(_thumbs); }

/** Ask main for the missing thumbnails (48 per call). Resolves true when any arrived. */
export async function loadThumbs(ids) {
  const want = [...new Set((ids || []).filter((id) => typeof id === 'string' && id && !_thumbs.has(id) && !_inflight.has(id)))];
  if (!want.length) return false;
  want.forEach((id) => _inflight.add(id));
  let got = false;
  try {
    for (let i = 0; i < want.length; i += 48) {
      const part = want.slice(i, i + 48);
      const r = await callFiles('thumbs', { ids: part });
      for (const id of part) {
        const v = r && typeof r[id] === 'string' && /^data:image\/(jpeg|png);base64,/.test(r[id]) ? r[id] : null;
        _thumbs.set(id, v);
        if (v) got = true;
      }
    }
  } finally {
    want.forEach((id) => _inflight.delete(id));
  }
  return got;
}

export function cachedCard(owner, id) { return _cards.get(`${owner}:${id}`); }

/** Read one card (once until invalidated); then its image thumbnails. onReady() after each arrival. */
export async function loadCard(owner, id, onReady) {
  const key = `${owner}:${id}`;
  if (_cards.has(key) || _cardsInflight.has(key)) return;
  _cardsInflight.add(key);
  let r;
  try { r = await callFiles('card', { owner, id }); } finally { _cardsInflight.delete(key); }
  _cards.set(key, r && typeof r === 'object' ? r : { ok: false });
  if (typeof onReady === 'function') onReady();
  const ids = r && r.ok && Array.isArray(r.items) ? r.items.filter((i) => /^image\//.test(String(i.mime || ''))).map((i) => i.id) : [];
  if (await loadThumbs(ids) && typeof onReady === 'function') onReady();
}

/** After any file write: forget every card (they re-read on the next paint). */
export function invalidateCards() { _cards.clear(); }
export function forgetThumb(id) { _thumbs.delete(id); }

// The open slot picker ({ owner, id, type, artistName, items | null }); one at a time.
let _slot = null;
export function slotPick() { return _slot; }
export function setSlotPick(v) { _slot = v && typeof v === 'object' ? { ...v } : null; }

// The file selected on a card (Quick Look target); the library keeps its own in state.
let _sel = null;
export function selectedFile() { return _sel; }
export function setSelectedFile(id) { _sel = typeof id === 'string' && id ? id : null; }
