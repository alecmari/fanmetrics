// components/kit/sync-dot.js — K18, the sync dot (1.9 Plan B, Task 16;
// mockups/1.9/design-direction.src.html `.dot`, `.dot.send`, `.dot.held`).
//
//   syncDot({ tone, count, label }) -> string
//
// `tone` is what syncTone (adapters/sync-safety-adapter.js, Plan A) returns:
// 'ok' | 'sending' | 'held' | 'offline' | 'bad' (SYNC_TONES). Anything else
// throws here; a screen that draws the dot maps or guards first (the shell
// does, so a live screen never throws).
//
// THE SHAPE TELLS THE TONE; colour only supports it. Each tone has its own
// shape class (`kit-sync-shape--…`), drawn in CSS, no icon:
//   ok       a filled dot (--good)                       kit-sync-shape--dot
//   sending  a ring with its top half filled (accent):
//            something is on its way. Static: no loop.  kit-sync-shape--half
//   held     a pause mark, two bars (--warn)            kit-sync-shape--pause
//   offline  a hollow dot struck through (--text-3)     kit-sync-shape--slash
//   bad      a filled triangle (--bad, the only red)    kit-sync-shape--triangle
// None of them is one of the six source glyphs' classes, and none of them
// moves: the dot is calm (the mockup's ping loop is not taken).
//
// `count` above zero prints beside the mark in tabular figures at the 12 px
// floor, capped at "99+"; anything that is not a whole number above zero
// prints nothing. `label` is the spoken name: with it the dot is a named
// image (role="img", aria-label, the count added as ", 3"); without it the
// dot is decoration (aria-hidden), for a place that already says it (the
// account button's own name carries the sync words).
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';

export const SYNC_TONES = Object.freeze(['ok', 'sending', 'held', 'offline', 'bad']);

export const SYNC_SHAPES = Object.freeze({
  ok: 'dot', sending: 'half', held: 'pause', offline: 'slash', bad: 'triangle',
});

export const SYNC_COUNT_CAP = 99;

function countText(count) {
  const n = Number(count);
  if (count === null || count === undefined || count === '' || !Number.isInteger(n) || n <= 0) return '';
  return n > SYNC_COUNT_CAP ? `${SYNC_COUNT_CAP}+` : String(n);
}

/** syncDot({ tone, count, label }) -> string. See the header. */
export function syncDot({ tone, count, label } = {}) {
  if (!SYNC_TONES.includes(tone)) throw new Error(`syncDot: tone must be one of ${SYNC_TONES.join(', ')} (got ${tone})`);
  const n = countText(count);
  const name = label === null || label === undefined ? '' : String(label).trim();
  const a11y = name ? ` role="img" aria-label="${escapeHtml(n ? `${name}, ${n}` : name)}"` : ' aria-hidden="true"';
  return `<span class="kit-sync kit-sync--${tone}"${a11y}>`
    + `<span class="kit-sync__mark kit-sync-shape--${SYNC_SHAPES[tone]}"></span>`
    + (n ? `<span class="kit-sync__n" aria-hidden="true">${escapeHtml(n)}</span>` : '')
    + '</span>';
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze(['ok', 'sending', 'held', 'offline', 'bad', 'with-count']);

const WORDS = Object.freeze({
  ok: 'Team data current',
  sending: 'Sending 3 changes',
  held: '1 change held for review',
  offline: 'Team server out of reach',
  bad: 'Team sync not working',
});

const spec = (state, label, html) => Object.freeze({ state, label, html });
const line = (dot, words) => `<span class="kit-sync-spec">${dot}<span class="kit-sync-spec__t">${escapeHtml(words)}</span></span>`;

const SHAPE_WORDS = Object.freeze({
  dot: 'a filled dot', half: 'a half-filled ring', pause: 'a pause mark', slash: 'a struck hollow dot', triangle: 'a red triangle',
});

export const SPECIMENS = Object.freeze([
  ...SYNC_TONES.map((tone) => spec(tone, `${WORDS[tone]}: ${SHAPE_WORDS[SYNC_SHAPES[tone]]}`,
    line(syncDot({ tone, label: WORDS[tone] }), WORDS[tone]))),
  spec('with-count', 'Held, with three cards waiting on Status',
    line(syncDot({ tone: 'held', count: 3, label: 'Team sync: needs a look' }), 'Team sync: needs a look')),
]);
