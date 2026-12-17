// components/kit/empty.js — K17, the empty state and the skeleton (1.9 Plan B,
// Task 18; docs/PLAN-1.9.md §K17: "one design. Freshness mark, one line, one
// button. No illustrations"; "a blank is drawn as blank, with the action that
// fills it").
//
//   emptyState({ age, line, note, action, live }) -> string
//   skeleton({ kind, rows }) -> string
//
// THE EMPTY STATE is one design: an optional age meter (the K14 ageMeter
// model: { state, label, basis, spoken }), one line, an optional quiet second
// sentence (`note`), and at most one button. No illustration, no icon tile, no
// image element; the only svg it can hold is the button's own icon. `line` is
// required (it throws without one). `age` is optional because most callers
// have no age to give (ruling R84): with none, no meter is drawn — an unknown
// age is never drawn as "never". `action` is { label, action, dataAttrs, kind }
// or null and draws one kit button() (kind 'plain' unless the caller names
// 'primary'); an array, or a second action under `actions`, throws. The block
// is role="status" only when the caller asks (`live: true`): a static empty
// region does not announce itself on every render. `line` and `note` are text
// and are escaped.
//
// THE SKELETON is static geometry: blocks, no shimmer, no pulse, nothing that
// loops (ruling R82; the standing static-skeleton law in 10-skeleton.css and
// 11-absence.css wins over the mockup's looping .skel). Its one motion: it
// stays invisible for a short hold (about 300 ms on Standard) and then fades
// in once, so a fast load shows nothing at all (13-kit-empty.css). Under
// Fades only, Instant and Reduce Motion it shows at once (25-shell-motion.css).
// The wrapper carries data-skel-delay and aria-hidden="true": the caller owns
// the live region that says "Loading". `kind` is 'rows' | 'stat' | 'chart' |
// 'tile'; `rows` is the number of rows (rows), stats (stat) or tiles (tile),
// clamped to 1..12; a chart is one plot.
//
// Pure kit module: imports only from components/kit/.

import { escapeHtml } from './_html.js';
import { ageMeter } from './age.js';
import { button } from './button.js';

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

function actionHtml(action) {
  if (action === null || action === undefined) return '';
  if (Array.isArray(action)) throw new Error('emptyState: one action at most (an empty state has one button)');
  if (typeof action !== 'object') throw new Error('emptyState: action is { label, action, dataAttrs } or null');
  const kind = action.kind === 'primary' ? 'primary' : 'plain';
  return `<div class="kit-empty__act">${button({
    label: action.label, action: action.action, dataAttrs: action.dataAttrs, icon: action.icon, kind, size: 'sm',
  })}</div>`;
}

/** emptyState({ age, line, note, action, live }) -> string. See the header. */
export function emptyState(opts = {}) {
  const { age, line, note, action, live } = opts || {};
  if (opts && opts.actions !== undefined) throw new Error('emptyState: one action at most (pass `action`, not `actions`)');
  const l = text(line);
  if (!l) throw new Error('emptyState: line is required');
  const n = text(note);
  // A state outside AGE_STATES draws no meter (ageMeter returns ''), so no box.
  const ageHtml = age && typeof age === 'object' ? ageMeter(age) : '';
  const meter = ageHtml ? `<div class="kit-empty__age">${ageHtml}</div>` : '';
  return `<div class="kit-empty"${live ? ' role="status"' : ''}>`
    + meter
    + `<p class="kit-empty__line">${escapeHtml(l)}</p>`
    + (n ? `<p class="kit-empty__note">${escapeHtml(n)}</p>` : '')
    + actionHtml(action)
    + '</div>';
}

export const SKELETON_KINDS = Object.freeze(['rows', 'stat', 'chart', 'tile']);
const DEFAULT_COUNT = Object.freeze({ rows: 3, stat: 3, chart: 1, tile: 6 });

function count(kind, rows) {
  const n = Math.round(Number(rows));
  return Number.isFinite(n) && rows !== null && rows !== '' ? Math.max(1, Math.min(12, n)) : DEFAULT_COUNT[kind];
}

const bar = (cls) => `<span class="kit-skel__bar ${cls}"></span>`;

/** skeleton({ kind, rows }) -> string. See the header. Throws on an unknown kind. */
export function skeleton({ kind = 'rows', rows } = {}) {
  if (!SKELETON_KINDS.includes(kind)) throw new Error(`skeleton: unknown kind "${kind}" (one of ${SKELETON_KINDS.join(', ')})`);
  let inner = '';
  if (kind === 'chart') {
    inner = bar('kit-skel__title') + '<span class="kit-skel__plot"></span>';
  } else {
    const n = count(kind, rows);
    for (let i = 0; i < n; i += 1) {
      if (kind === 'rows') inner += `<span class="kit-skel__row">${bar('kit-skel__lead')}${bar('kit-skel__text')}</span>`;
      else if (kind === 'stat') inner += `<span class="kit-skel__stat">${bar('kit-skel__label')}${bar('kit-skel__value')}</span>`;
      else inner += '<span class="kit-skel__tile"></span>';
    }
  }
  return `<div class="kit-skel kit-skel--${kind}" data-skel-delay aria-hidden="true">${inner}</div>`;
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze([
  'never-captured', 'nothing-matches', 'not-connected', 'line-only', 'with-note', 'action-focus',
  'skeleton-rows', 'skeleton-stat', 'skeleton-chart', 'skeleton-tile',
]);

const spec = (state, label, html) => Object.freeze({ state, label, html });
// The kit button's focus look, forced for the page (the class the live
// :focus-visible matches in 13-kit-button.css).
const focused = (html) => html.replace('class="kit-btn ', 'class="kit-btn is-focus ');

const CAPTURE = { label: 'Capture now', action: 'kit-capture' };

export const SPECIMENS = Object.freeze([
  spec('never-captured', 'Never captured: the meter, one line, the action that fills it', emptyState({
    age: { state: 'never' }, line: 'No streams captured for Low Tide yet.', action: CAPTURE,
  })),
  spec('nothing-matches', 'Nothing matches the filters: no meter, a clear action', emptyState({
    line: 'No posts match these filters.', action: { label: 'Clear filters', action: 'kit-clear' },
  })),
  spec('not-connected', 'Not connected: the meter is hatched, a connect action', emptyState({
    age: { state: 'unreadable' }, line: 'Spotify is not connected.', note: 'Connect it to read streams and listeners.',
    action: { label: 'Connect Spotify', action: 'kit-connect' },
  })),
  spec('line-only', 'One line and nothing else', emptyState({ line: 'Nothing new this week.' })),
  spec('with-note', 'A line and a quiet second sentence', emptyState({
    line: 'No goals for this artist yet.', note: 'A goal needs a captured number to measure against.',
  })),
  spec('action-focus', 'The button with keyboard focus', focused(emptyState({
    age: { state: 'never' }, line: 'No streams captured for Low Tide yet.', action: CAPTURE,
  }))),
  spec('skeleton-rows', 'Rows: static, shown only after a short hold', skeleton({ kind: 'rows', rows: 4 })),
  spec('skeleton-stat', 'Stats: a label and a number each', skeleton({ kind: 'stat', rows: 3 })),
  spec('skeleton-chart', 'Chart: a title and one plot', skeleton({ kind: 'chart' })),
  spec('skeleton-tile', 'Tiles: a grid of blocks', skeleton({ kind: 'tile', rows: 6 })),
]);
