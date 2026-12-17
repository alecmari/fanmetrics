// screens/kit/filter-demo.js — the kit page's working filter fields (1.9
// Plan B, Task 19; K4). Dev page only.
//
// The `typing` and `suggesting` specimens of components/kit/filter-field.js
// carry the action prefix DEMO_PREFIX; this file answers those actions so the
// field can be typed into on the kit page. It plays a screen's part: a model
// per field (tokens, draft, suggestions, count, views), a pure reducer
// (demoStep) over a fixed list of 148 made-up posts, and a repaint of that one
// field. The repaint follows the contract in the kit file's header: it
// patches the field IN PLACE (fix round 1). The root, the input <id>-input
// (so focus and the caret never move) and the count <id>-count (the live
// region, updated with updateFilterCount: the number rolls, the noun is text)
// stay the same nodes; the tokens, Clear, the list and the views row are
// swapped for fresh ones. The list is drawn `listHeld` when it was already
// open, so its entrance plays once; a token's entrance plays only on the paint
// where it arrived (ruling R50).
//
// The page's static specimens are frozen strings; nothing here changes the
// page's own render. A later full render of the page draws the specimens as
// they were.

import { registerActions } from '../../core/events.js';
import { nodesFromMarkup } from '../../core/markup-nodes.js';
import { filterField, countNoun, parseFilterText } from '../../components/kit/index.js';
import { syncFilterField, updateFilterCount } from '../../components/filter-field-keys.js';

export const DEMO_PREFIX = 'kitff';
export const DEMO_TOTAL = 148;

const FIELDS = ['platform', 'type', 'artist'];
const LABELS = { platform: 'Platform', type: 'Type', artist: 'Artist' };
const VALUES = {
  platform: ['TikTok', 'Instagram', 'YouTube', 'Spotify'],
  type: ['Reel', 'Short', 'Story', 'Post'],
  artist: ['The Lanterns', 'North Pier'],
};
const WORDS = ['lofi', 'tour', 'live', 'studio', 'teaser', 'acoustic'];

// 148 posts: 31 on TikTok, 64 on Instagram, 22 on YouTube, 31 on Spotify.
const POSTS = Object.freeze(Array.from({ length: DEMO_TOTAL }, (_, i) => Object.freeze({
  platform: i < 31 ? 'TikTok' : i < 95 ? 'Instagram' : i < 117 ? 'YouTube' : 'Spotify',
  type: VALUES.type[i % 4],
  artist: i % 3 === 0 ? 'The Lanterns' : 'North Pier',
  caption: WORDS[i % WORDS.length],
})));

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// The words of the draft that filter now: bare words, not a key being typed.
function draftWords(draft) {
  const text = parseFilterText(draft, FIELDS).find((p) => p.key === 'text');
  return text ? text.value.split(/\s+/).filter((w) => w && !w.includes(':')) : [];
}

function matches(post, tokens, words) {
  for (const t of tokens) if (!same(post[t.key], t.value)) return false;
  for (const w of words) if (!post.caption.includes(w.toLowerCase())) return false;
  return true;
}

function suggest(draft, tokens) {
  const last = String(draft).split(/\s+/).pop() || '';
  if (last === '') return [];
  const pair = last.match(/^([^:]+):(.*)$/);
  if (pair) {
    const key = FIELDS.find((f) => same(f, pair[1]));
    if (!key) return [];
    const pool = POSTS.filter((p) => matches(p, tokens, []));
    return VALUES[key]
      .filter((v) => v.toLowerCase().startsWith(pair[2].toLowerCase()))
      .filter((v) => !tokens.some((t) => t.key === key && same(t.value, v)))
      .map((v) => {
        const n = pool.filter((p) => same(p[key], v)).length;
        return { key, label: v, value: v, hint: `${n} ${countNoun(n, 'posts')}` };
      });
  }
  return FIELDS.filter((f) => f.startsWith(last.toLowerCase()) && f !== last.toLowerCase())
    .map((f) => ({ key: f, label: LABELS[f], hint: `${f}:` }));
}

function settle(m) {
  const tokens = m.tokens.map((t) => ({ ...t }));
  return {
    ...m,
    tokens,
    suggestions: suggest(m.draft, tokens),
    resultCount: POSTS.filter((p) => matches(p, tokens, draftWords(m.draft))).length,
  };
}

/** demoInit(draft = '') -> a fresh model: no tokens, every post counted. */
export function demoInit(draft = '') {
  return settle({ tokens: [], draft: String(draft), views: [], activeView: null, resultNoun: 'posts', saved: {} });
}

/**
 * demoStep(model, kind, detail) -> the next model. kind: 'input' ({ value }),
 * 'add' ({ key, value? }: with no value the draft becomes "key:"), 'remove'
 * ({ key, value? }: the last token with that key), 'clear', 'save-view',
 * 'apply-view' ({ view }). Pure.
 */
export function demoStep(model, kind, detail = {}) {
  const m = { ...model, tokens: model.tokens.map((t) => ({ ...t, entering: false })) };
  if (kind === 'input') {
    m.draft = String(detail.value || '');
  } else if (kind === 'add') {
    const key = FIELDS.includes(detail.key) ? detail.key : null;
    if (!key) return settle(m);
    if (detail.value == null || detail.value === '') {
      m.draft = `${key}:`;
    } else {
      m.tokens.push({ key, label: LABELS[key], value: String(detail.value), entering: true });
      m.draft = '';
      m.activeView = null;
    }
  } else if (kind === 'remove') {
    let at = -1;
    m.tokens.forEach((t, i) => { if (t.key === detail.key && (detail.value == null || same(t.value, detail.value))) at = i; });
    if (at >= 0) { m.tokens.splice(at, 1); m.activeView = null; }
  } else if (kind === 'clear') {
    m.tokens = [];
    m.draft = '';
    m.activeView = null;
  } else if (kind === 'save-view') {
    if (m.tokens.length) {
      const id = `v${m.views.length + 1}`;
      m.views = [...m.views, { id, name: m.tokens.map((t) => t.value).join(' on ') }];
      m.saved = { ...m.saved, [id]: m.tokens.map((t) => ({ ...t })) };
      m.activeView = id;
    }
  } else if (kind === 'apply-view') {
    const saved = m.saved[detail.view];
    if (saved) { m.tokens = saved.map((t) => ({ ...t })); m.activeView = detail.view; m.draft = ''; }
  }
  return settle(m);
}

// ── the page side ───────────────────────────────────────────────────────────

const _models = new Map();

const kids = (el) => (el ? [...el.children] : []);
const has = (el, cls) => !!(el && el.classList && el.classList.contains(cls));

// Swap `oldEl` for `newEl` under `parent` (either may be missing).
function swap(parent, oldEl, newEl, before = null) {
  if (oldEl && newEl) parent.replaceChild ? parent.replaceChild(newEl, oldEl) : (parent.insertBefore(newEl, oldEl), parent.removeChild(oldEl));
  else if (oldEl) parent.removeChild(oldEl);
  else if (newEl) parent.insertBefore(newEl, before);
}

function paint(root, model) {
  const doc = root.ownerDocument;
  const id = root.id;
  const oldList = root.querySelector('[role="listbox"]');
  const held = !!(oldList && !oldList.hasAttribute('hidden'));
  const [fresh] = nodesFromMarkup(filterField({ id, actionPrefix: DEMO_PREFIX, inline: true, ...model, listHeld: held }), doc);
  if (!fresh) return;
  const field = root.querySelector('.kit-filter__field');
  const input = doc.getElementById(`${id}-input`);
  const freshField = fresh.querySelector('.kit-filter__field');
  if (!field || !input || !freshField) { root.replaceWith(fresh); return; }

  // Tokens: every child of the field before the input.
  for (const c of kids(field)) if (c !== input && !has(c, 'kit-filter__end')) field.removeChild(c);
  for (const c of kids(freshField)) if (has(c, 'kit-token')) field.insertBefore(c, input);

  // The end: the count node stays and is updated in place; Clear is swapped.
  let end = field.querySelector('.kit-filter__end');
  const freshEnd = freshField.querySelector('.kit-filter__end');
  if (!end && freshEnd) { field.appendChild(freshEnd); end = null; } else if (end) {
    const count = end.querySelector('.kit-filter__count');
    for (const c of kids(end)) if (c !== count) end.removeChild(c);
    if (count) updateFilterCount(count, model.resultCount, model.resultNoun);
    for (const c of kids(freshEnd)) if (!has(c, 'kit-filter__count')) end.appendChild(c);
  }

  // The list and the views row.
  const box = root.querySelector('.kit-filter__box');
  swap(box, oldList, fresh.querySelector('[role="listbox"]'));
  swap(root, root.querySelector('.kit-filter__views'), fresh.querySelector('.kit-filter__views'));

  // The draft: the reducer may have changed it (a pick clears it).
  if (input.value !== model.draft) {
    input.value = model.draft;
    if (typeof input.setSelectionRange === 'function') input.setSelectionRange(model.draft.length, model.draft.length);
  }
  syncFilterField(input);
  if (doc.activeElement !== input && typeof input.focus === 'function') input.focus({ preventScroll: true });
}

function step(target, kind, detail) {
  const root = target && typeof target.closest === 'function' ? target.closest('.kit-filter') : null;
  if (!root || !root.id) return;
  const input = root.querySelector('input');
  const now = _models.get(root.id) || demoInit(input ? input.value : '');
  const next = demoStep(now, kind, detail);
  _models.set(root.id, next);
  paint(root, next);
}

/** demoStepFor(target, kind, detail) — one step for the field `target` sits in, and its repaint. */
export function demoStepFor(target, kind, detail = {}) { step(target, kind, detail); }

/** demoModelCount() -> how many fields hold a model (the page's live state). */
export function demoModelCount() { return _models.size; }

/**
 * resetFilterDemo() — drop every field's model. The kit page's one lifecycle
 * (screens/kit/live.js stopLive) calls it when the page leaves; the demo
 * holds no timer or listener of its own, so its models are all it has.
 */
export function resetFilterDemo() { _models.clear(); }

const ds = (t, k) => (t && t.getAttribute ? t.getAttribute(`data-${k}`) : null);
const onClick = (fn) => (target, _ctx, eventType) => { if (!eventType || eventType === 'click') fn(target); };

registerActions({
  [`${DEMO_PREFIX}-input`]: (target, _ctx, eventType) => {
    if (eventType !== 'input') return;
    step(target, 'input', { value: target.value });
  },
  [`${DEMO_PREFIX}-add`]: onClick((t) => step(t, 'add', { key: ds(t, 'key'), value: ds(t, 'value') })),
  [`${DEMO_PREFIX}-remove`]: onClick((t) => step(t, 'remove', { key: ds(t, 'key'), value: ds(t, 'value') })),
  [`${DEMO_PREFIX}-clear`]: onClick((t) => step(t, 'clear', {})),
  [`${DEMO_PREFIX}-save-view`]: onClick((t) => step(t, 'save-view', {})),
  [`${DEMO_PREFIX}-apply-view`]: onClick((t) => step(t, 'apply-view', { view: ds(t, 'view') })),
});
