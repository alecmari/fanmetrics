// components/kit/filter-field.js — K4, the filter field (1.9 Plan B, Task 19;
// mockups/1.9/design-direction.src.html `.field`, `.field .count`, `.chip.sel`,
// `.chip.in`; PLAN-1.9.md K4).
//
//   filterField({ id, tokens, draft, suggestions, resultCount, resultNoun,
//                 views, activeView, actionPrefix, label, inline, listHeld }) -> string
//   parseFilterText(text, fields) -> [{ key, value }]
//   countNoun(count, resultNoun) -> string
//
// THE LOOK. One field (the mockup's .field: --sf-raised-2, a 1px inset --rule
// edge, --r-ctl corners) holding the tokens, then the text input, then the
// count at the far end, then Clear when there is something to clear. The
// tokens are the K3 kit token, removable and selected (the mockup's
// `.chip.sel`); this file does not restyle them. When the input has focus the
// FIELD shows the kit focus ring (--interact, on
// `:has(.kit-filter__input:focus)` or the forced `.is-focus`), once; the
// input draws no ring of its own. The caret is the input's real caret.
//
// ROLES. The input is role="combobox" with aria-expanded, aria-autocomplete=
// "list" and an accessible name (`label`, default "Filter"). With suggestions
// it also has aria-controls="<id>-list" and the list is drawn: a role=
// "listbox" of role="option" rows, each with its label and a quiet hint,
// drawn with the K5 list look (.kit-menu / .kit-menu__item; that list's
// entrance and its fade twins under Fades only and Reduce Motion come with
// the class). With no suggestions there is NO listbox element, aria-expanded
// is "false" and there is no aria-controls (nothing points at a list that is
// not there). The count is one aria-live="polite" region holding words only:
// the number (rollMarkup, so a screen can rollTo it) and the noun ("148
// posts", "1 post"); for 0 it reads "No posts match". With resultCount null
// (or not a number) there is no count.
//
// STABLE IDS from `id`: the root <id>, the input <id>-input, the listbox
// <id>-list, each option <id>-opt-<i>, the count <id>-count.
//
// ACTIONS, each `<actionPrefix>-…` on delegated data-action:
//   -input        the text input (an `input` event; the screen reads .value)
//   -add          a suggestion row (data-key; data-value when the suggestion
//                 has a `value`)
//   -remove       a token's remove button (data-key; data-value when the token
//                 has one). The LAST token's remove button carries data-last:
//                 Backspace in an empty input is that button's click (the key
//                 engine, components/filter-field-keys.js).
//   -clear        Clear: shown when resultCount is 0, or there is a token or a
//                 draft
//   -save-view    Save view: shown with at least one token and no activeView
//                 that names one of `views`
//   -apply-view   a saved view token (data-view); the active one is selected
//                 (aria-pressed="true")
//
// A SCREEN THAT RE-RENDERS ON EACH KEYSTROKE keeps TWO nodes alive across its
// renders: the input <id>-input and the count <id>-count.
//   · The input keeps its value, focus and caret: its id is stable, and
//     app.js's focus island (core/islands.js + components/focus-island.js)
//     puts the SAME live <input> back into fresh markup, the way Content's
//     search box (screens/content/filters.js `input#content-search-input`)
//     survives. The screen keeps `id` the same, passes the draft it holds as
//     `draft`, debounces its state change on `-input` (Content waits 250 ms)
//     and never moves focus itself after an `-input`.
//   · The count is a live region: a region inserted with its words already
//     in it is often not announced (VoiceOver), so it is never re-inserted.
//     The screen updates it in place with updateFilterCount(countEl, n, noun)
//     (components/filter-field-keys.js: the number through rollTo, the noun
//     and "No posts match" as text, nothing written when the words are the
//     same). A screen whose render redraws the whole field carries the old
//     count node across (or patches the field in place, as the kit page's
//     demo does, screens/kit/filter-demo.js) and then calls updateFilterCount.
//   · `listHeld: true` when the previous render already showed the list: the
//     list is drawn without its entrance, so it opens like a menu once and
//     does not replay on every keystroke.
// The kept input still carries the old render's aria-expanded / aria-controls
// / aria-activedescendant: the key engine re-reads them from the drawn list
// after each render while the input has focus (syncFilterField). After
// `-add`, `-remove` or `-clear` a screen that rebuilt the field focuses
// <id>-input again.
//
// STARTERS (1.9 Plan D Task 15a). `starters` has the shape of `suggestions`.
// When the draft is empty, `suggestions` is empty and `starters` is not, the
// listbox is drawn `hidden` with data-starters (aria-expanded "false", no
// aria-controls). The key engine shows it while the input has focus and its
// value is empty, and hides it on the first typed character, on Escape and on
// focusout. Non-empty `suggestions` always win; without `starters` nothing
// changes.
//
// `inline: true` draws the suggestion list in flow (the kit page); without it
// the list floats under the field. `entering` on a token passes through to
// token() (ruling R50: only when the screen says a token just arrived).
//
// ERRORS. A missing `id` or `actionPrefix` (or a prefix that is not lowercase
// letters, digits and hyphens) is a programming error and throws at call
// time. Runtime data never throws: a token with no label is named by its key,
// a suggestion with no hint draws none, a stale activeView selects nothing,
// a non-array list is empty, a non-number count draws no count.
//
// Every caller string is escaped. Pure kit module: imports only from
// components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { token } from './token.js';
import { button } from './button.js';
import { rollMarkup } from './roll.js';

const PREFIX = /^[a-z0-9-]+$/;
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const str = (v) => (v == null ? '' : String(v));

// ── parseFilterText ─────────────────────────────────────────────────────────

// key:"quoted value" | key:value | "quoted phrase" | word
const PART = /([^\s:"]+):(?:"([^"]*)"?|(\S*))|"([^"]*)"?|(\S+)/g;

/**
 * parseFilterText(text, fields) -> [{ key, value }]
 * `key:value` pairs for keys in `fields` (matched without regard to case, given
 * back as written in `fields`); a quoted value keeps its spaces; an unknown key
 * or a key with no value yet stays text; every bare word joins, in order, into
 * one `{ key: 'text', value }` entry, which comes last. Empty or whitespace
 * text gives []. Pure; never throws.
 */
export function parseFilterText(text, fields) {
  if (typeof text !== 'string' || text.trim() === '') return [];
  const known = Array.isArray(fields) ? fields.filter((f) => typeof f === 'string' && f !== '') : [];
  const pairs = [];
  const words = [];
  PART.lastIndex = 0;
  let m;
  while ((m = PART.exec(text))) {
    if (m[1] !== undefined) {
      const value = m[2] !== undefined ? m[2] : m[3];
      const field = known.find((f) => f.toLowerCase() === m[1].toLowerCase());
      if (field && value.trim() !== '') pairs.push({ key: field, value });
      else words.push(m[0]);
    } else if (m[4] !== undefined) {
      if (m[4].trim() !== '') words.push(m[4]);
    } else {
      words.push(m[5]);
    }
  }
  if (words.length) pairs.push({ key: 'text', value: words.join(' ') });
  return pairs;
}

// ── the noun ────────────────────────────────────────────────────────────────

// resultNoun is a plural word ("posts") or { one, other }. With a plain word
// the singular drops one final "s" (no plural helper exists in
// lib/passport-format.js); pass { one, other } for any other noun.
function nouns(resultNoun) {
  if (resultNoun && typeof resultNoun === 'object') {
    const other = str(resultNoun.other) || 'posts';
    return { one: str(resultNoun.one) || other, other };
  }
  const other = str(resultNoun).trim() || 'posts';
  return { one: /[^s]s$/i.test(other) ? other.slice(0, -1) : other, other };
}

/** countNoun(count, resultNoun) -> the noun for `count` ("post" for 1, else "posts"). */
export function countNoun(count, resultNoun) {
  const n = nouns(resultNoun);
  return Number(count) === 1 ? n.one : n.other;
}

// ── the field ───────────────────────────────────────────────────────────────

function tokenLabel(t) {
  const name = str(t.label) || str(t.key) || 'Filter';
  const value = str(t.value);
  return value ? `${name}: ${value}` : name;
}

function render(opts = {}, force = {}) {
  const { id, tokens, draft, suggestions, resultCount, resultNoun, views, activeView, actionPrefix, label, inline, listHeld, starters } = opts;
  if (id == null || String(id).trim() === '') throw new Error('filterField: id is required (the input, list and count ids come from it)');
  if (actionPrefix == null || !PREFIX.test(String(actionPrefix))) {
    throw new Error('filterField: actionPrefix is required, lowercase letters, digits and hyphens');
  }
  const fid = escapeHtml(id);
  const p = escapeHtml(actionPrefix);
  const toks = list(tokens);
  const sugg = list(suggestions);
  const vws = list(views).filter((v) => str(v.id) !== '');
  const text = str(draft);
  const count = typeof resultCount === 'number' && Number.isFinite(resultCount) && resultCount >= 0 ? Math.round(resultCount) : null;
  const active = vws.some((v) => str(v.id) === str(activeView)) ? str(activeView) : null;
  const listId = `${fid}-list`;
  const open = sugg.length > 0;
  // Starter suggestions (1.9 Plan D Task 15a): with no draft and no
  // suggestions, the starters are drawn as a hidden list the key engine shows
  // only while the empty input has focus. Suggestions always win.
  const startRows = !open && text === '' ? list(starters) : [];
  const starting = startRows.length > 0;
  const at = open && Number.isInteger(force.active) && force.active >= 0 && force.active < sugg.length ? force.active : null;

  const tokenHtml = toks.map((t, i) => token({
    label: tokenLabel(t),
    removeAction: `${actionPrefix}-remove`,
    dataAttrs: { key: str(t.key), value: t.value == null ? null : str(t.value), last: i === toks.length - 1 ? '' : null },
    selected: true,
    entering: !!t.entering,
  })).join('');

  const input = `<input type="text" class="kit-filter__input" id="${fid}-input" role="combobox"`
    + ` aria-expanded="${open ? 'true' : 'false'}"${open ? ` aria-controls="${listId}"` : ''} aria-autocomplete="list"`
    + `${at != null ? ` aria-activedescendant="${fid}-opt-${at}"` : ''}`
    + ` aria-label="${escapeHtml(str(label) || 'Filter')}" data-action="${p}-input" value="${escapeHtml(text)}"`
    + ' autocomplete="off" spellcheck="false">';

  let countHtml = '';
  if (count !== null) {
    const words = count === 0
      ? escapeHtml(`No ${nouns(resultNoun).other} match`)
      : `${rollMarkup(count)}<span class="kit-filter__noun"> ${escapeHtml(countNoun(count, resultNoun))}</span>`;
    countHtml = `<span class="kit-filter__count" id="${fid}-count" aria-live="polite" aria-atomic="true">${words}</span>`;
  }

  const clear = count === 0 || toks.length > 0 || text !== ''
    ? button({ label: 'Clear', kind: 'quiet', size: 'sm', action: `${actionPrefix}-clear` })
    : '';

  const rows = (starting ? startRows : sugg).map((s, i) => {
    const hint = str(s.hint);
    const cls = `kit-menu__item kit-filter__opt${i === at ? ' is-active' : ''}${force.hover === i ? ' is-hover' : ''}`;
    return `<div class="${cls}" id="${fid}-opt-${i}" role="option" aria-selected="${i === at ? 'true' : 'false'}"`
      + ` data-action="${p}-add" data-key="${escapeHtml(str(s.key))}"${s.value != null ? ` data-value="${escapeHtml(str(s.value))}"` : ''}>`
      + `<span class="kit-menu__label">${escapeHtml(str(s.label) || str(s.key) || 'Suggestion')}</span>`
      + (hint ? `<span class="kit-filter__hint">${escapeHtml(hint)}</span>` : '')
      + '</div>';
  }).join('');
  let listbox = '';
  if (open) listbox = `<div class="kit-menu kit-filter__list${listHeld ? ' kit-filter__list--held' : ''}" id="${listId}" role="listbox" aria-label="Suggestions">${rows}</div>`;
  else if (starting) listbox = `<div class="kit-menu kit-filter__list" id="${listId}" role="listbox" aria-label="Suggestions" data-starters hidden>${rows}</div>`;

  const save = toks.length > 0 && active === null
    ? button({ label: 'Save view', kind: 'quiet', size: 'sm', action: `${actionPrefix}-save-view` })
    : '';
  const viewTokens = vws.map((v) => token({
    label: str(v.name) || str(v.id),
    action: `${actionPrefix}-apply-view`,
    dataAttrs: { view: str(v.id) },
    selected: str(v.id) === active,
  })).join('');
  const viewsRow = viewTokens || save
    ? `<div class="kit-filter__views" role="group" aria-label="Saved views">`
      + (viewTokens ? `<span class="kit-filter__views-label" aria-hidden="true">Views</span>${viewTokens}` : '')
      + save + '</div>'
    : '';

  const fieldCls = `kit-filter__field${force.field ? ` ${force.field}` : ''}`;
  return `<div class="kit-filter${inline ? ' kit-filter--inline' : ''}" id="${fid}">`
    + '<div class="kit-filter__box">'
    + `<div class="${fieldCls}">${tokenHtml}${input}`
    + (countHtml || clear ? `<span class="kit-filter__end">${countHtml}${clear}</span>` : '')
    + '</div>'
    + listbox
    + '</div>'
    + viewsRow
    + '</div>';
}

/**
 * filterField({ id, tokens, draft, suggestions, resultCount, resultNoun,
 * views, activeView, actionPrefix, label = 'Filter', inline, listHeld }) -> string
 * `tokens`: [{ key, label, value, entering? }]; `suggestions`: [{ key, label,
 * hint, value? }]; `views`: [{ id, name }]. See the header.
 */
export function filterField(opts = {}) {
  return render(opts);
}

// ── states and specimens ────────────────────────────────────────────────────

export const STATES = Object.freeze(['empty', 'hover', 'focus', 'typing', 'suggesting', 'row-hover',
  'with-tokens', 'one-result', 'no-results', 'saved-view']);

// The kit page's working specimens (typing, suggesting) carry this prefix; the
// page's own handler (screens/kit/filter-demo.js) answers it.
const LIVE = 'kitff';
const STILL = 'kit-filter-demo';

const PLATFORM = { key: 'platform', label: 'Platform', value: 'TikTok' };
const SINCE = { key: 'since', label: 'Since release' };
const ARTIST = { key: 'artist', label: 'Artist', value: 'The Lanterns' };
const KEY_SUGG = [
  { key: 'platform', label: 'Platform', hint: 'platform:tiktok' },
  { key: 'type', label: 'Type', hint: 'type:reel' },
  { key: 'artist', label: 'Artist', hint: 'artist:"the lanterns"' },
];
const VALUE_SUGG = [
  { key: 'platform', label: 'TikTok', value: 'TikTok', hint: '31 posts' },
  { key: 'platform', label: 'Instagram', value: 'Instagram', hint: '64 posts' },
  { key: 'platform', label: 'YouTube', value: 'YouTube', hint: '22 posts' },
  { key: 'platform', label: 'Spotify', value: 'Spotify', hint: '31 posts' },
];
const VIEWS = [{ id: 'lanterns-tiktok', name: 'Lanterns launch on TikTok' }, { id: 'since', name: 'Since release' }];

const f = (id, extra, force, prefix = STILL) => render({ id: `kitsp-ff-${id}`, actionPrefix: prefix, resultNoun: 'posts', inline: true, ...extra }, force);
const spec = (state, label, html) => Object.freeze({ state, label, html });

export const SPECIMENS = Object.freeze([
  spec('empty', 'At rest: no filters, every post counted', f('empty', { resultCount: 148 })),
  spec('hover', 'The pointer is on the field: the edge steps up', f('hover', { resultCount: 148 }, { field: 'is-hover' })),
  spec('focus', 'The input has focus: one ring, on the field', f('focus', { resultCount: 148 }, { field: 'is-focus' })),
  spec('typing', 'Type here: a word, or a key such as platform:', f('typing', { draft: 'lo', resultCount: 25, tokens: [] }, {}, LIVE)),
  spec('suggesting', 'Suggestions under the field, arrow keys on the second', f('suggest',
    { draft: 'platform:', suggestions: VALUE_SUGG, resultCount: 148 }, { field: 'is-focus', active: 1 }, LIVE)),
  spec('row-hover', 'Pointer on a row: the arrow-key look', f('rowhover',
    { draft: 't', suggestions: KEY_SUGG, resultCount: 148 }, { field: 'is-focus', hover: 0 })),
  spec('with-tokens', 'Three filters, the newest just arrived', f('tokens',
    { tokens: [PLATFORM, SINCE, { ...ARTIST, entering: true }], resultCount: 5 })),
  spec('one-result', 'One post left: the noun is singular', f('one', { tokens: [PLATFORM, ARTIST], resultCount: 1 })),
  spec('no-results', 'Nothing matches: it says so, and Clear is there', f('none', { tokens: [PLATFORM], draft: 'zzz', resultCount: 0 })),
  spec('saved-view', 'A saved view is applied; the other views sit beside it', f('view',
    { tokens: [PLATFORM, SINCE, ARTIST], resultCount: 5, views: VIEWS, activeView: 'lanterns-tiktok' })),
]);
