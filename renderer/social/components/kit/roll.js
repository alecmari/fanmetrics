// components/kit/roll.js — the rolling number (1.9 Plan B, Task 14; K13's
// helper, no kit entry of its own; mockups/1.9/design-direction.src.html
// `.odo`). One shared helper: the stat, the live capsule and the capture
// panel all draw a changing number with it.
//
//   rollMarkup(value, { format }) -> string
//   rollTo(el, next, { format }) -> boolean   (true when anything changed;
//                                              false, writing nothing, when
//                                              `el` is not a .kit-roll root)
//   gapMark({ label }) -> string
//
// THE LOOK. The formatted string is split by character. Each digit is one
// clipped column holding 0 to 9, placed by a transform (translateY of
// --roll-d tenths); every other character (a separator, a sign, a unit, the
// approximately sign) is a static cell. Tabular figures, so a column never
// changes width.
//
// THE RULE (law M-12 as re-decided on 2026-11-12, DESIGN-LAWS-REGISTRY.md): a
// number rolls only when its value changes while you watch.
//   · First paint never rolls: rollMarkup draws the final value and arms no
//     transition. The roll is armed (`.is-armed` on the root) by rollTo, the
//     first time a value really changes.
//   · rollTo moves only the columns whose digit changed, over --dur-chart.
//     When the number of characters changes, cells line up from the right: a
//     new leading cell is drawn at its own digit and fades in (`.is-new`), it
//     never rolls in from zero; cells that are no longer needed go.
//   · A call made mid-roll writes the new target onto the same column, and
//     the browser's transition retargets from where the column is: nothing is
//     reset and nothing jumps back.
//   · The same value does nothing: no class change, no style write.
//   · A missing value (null, undefined, '', or anything the format prints as
//     the absent mark) is the gap mark, never 0. rollTo to or from a gap swaps
//     with no roll.
//   · Under Fades only, Instant and macOS Reduce Motion the value swaps with no
//     roll (25-shell-motion.css; --dur-chart is ~0 there too).
//
// WHAT A SCREEN READER GETS. The cells are aria-hidden; the whole formatted
// value is one visually hidden text (`.kit-vh`) beside them, which rollTo
// updates. Never one announcement per digit. When the number sits inside a
// K6 source trigger, rollTo keeps the trigger's spoken name in step.
//
// THE GAP MARK. gapMark() is the dash a missing value prints, as an element a
// name is allowed on (role="img"; a bare span may not carry aria-label, axe
// aria-prohibited-attr). Tasks 17 and 18 print the same mark.
//
// `format` is a function from lib/passport-format.js (fmtCount by default);
// whatever it returns is escaped. rollTo touches the DOM only through the
// element it is given; this module does nothing at import and adds no
// listeners.
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { ABSENT, fmtCount } from '../../lib/passport-format.js';
import { sourceTriggerName } from './source-card.js';

/** The words a missing value is named by. */
export const GAP_LABEL = 'No reading';

const DIGITS = '0123456789';
const isDigit = (ch) => ch >= '0' && ch <= '9' && ch.length === 1;

/** gapMark({ label }) -> the dash for a missing value, named for assistive tech. */
export function gapMark({ label = GAP_LABEL } = {}) {
  return `<span class="kit-gap" role="img" aria-label="${escapeHtml(label)}">${ABSENT}</span>`;
}

/**
 * The text a value prints as, or null for a gap. Never throws: a format that
 * throws, or prints the absent mark, is a gap.
 */
export function rollText(value, { format } = {}) {
  if (value === null || value === undefined || value === '') return null;
  const f = typeof format === 'function' ? format : fmtCount;
  let s;
  try { s = f(value); } catch (_) { return null; }
  if (s === null || s === undefined) return null;
  s = String(s).trim();
  if (!s || s === ABSENT || /NaN/.test(s)) return null;
  return s;
}

function digitMarkup(ch) {
  let col = '';
  for (const d of DIGITS) col += `<span>${d}</span>`;
  return `<span class="kit-roll__d" data-digit="${ch}"><span class="kit-roll__col" style="--roll-d: ${ch}">${col}</span></span>`;
}

/** rollMarkup(value, { format }) -> the number at rest. See the header. */
export function rollMarkup(value, { format } = {}) {
  const text = rollText(value, { format });
  if (text === null) return `<span class="kit-roll kit-roll--gap" data-roll="">${gapMark()}</span>`;
  const cells = [...text].map((ch) => (isDigit(ch) ? digitMarkup(ch) : `<span class="kit-roll__c">${escapeHtml(ch)}</span>`)).join('');
  return `<span class="kit-roll" data-roll="${escapeHtml(text)}">`
    + `<span class="kit-roll__cells" aria-hidden="true">${cells}</span>`
    + `<span class="kit-vh">${escapeHtml(text)}</span></span>`;
}

// ── rollTo ───────────────────────────────────────────────────────────────────

function el(doc, tag, cls) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  return n;
}

function digitNode(doc, ch) {
  const d = el(doc, 'span', 'kit-roll__d');
  d.setAttribute('data-digit', ch);
  const col = el(doc, 'span', 'kit-roll__col');
  col.style.setProperty('--roll-d', ch);
  for (const k of DIGITS) {
    const s = el(doc, 'span');
    s.textContent = k;
    col.appendChild(s);
  }
  d.appendChild(col);
  return d;
}

function staticNode(doc, ch) {
  const c = el(doc, 'span', 'kit-roll__c');
  c.textContent = ch;
  return c;
}

const cellNode = (doc, ch) => (isDigit(ch) ? digitNode(doc, ch) : staticNode(doc, ch));
const isDigitCell = (n) => n.classList.contains('kit-roll__d');

function clear(node) {
  for (const c of [...node.childNodes]) node.removeChild(c);
}

// The visible cells and the spoken text, built fresh: no roll.
function paintFresh(root, text) {
  const doc = root.ownerDocument;
  clear(root);
  const cells = el(doc, 'span', 'kit-roll__cells');
  cells.setAttribute('aria-hidden', 'true');
  for (const ch of text) cells.appendChild(cellNode(doc, ch));
  const sr = el(doc, 'span', 'kit-vh');
  sr.textContent = text;
  root.appendChild(cells);
  root.appendChild(sr);
}

function nameTrigger(root, text) {
  const trig = typeof root.closest === 'function' ? root.closest('.kit-source-trigger') : null;
  if (trig) trig.setAttribute('aria-label', sourceTriggerName(text === null ? GAP_LABEL : text));
}

/**
 * rollTo(el, next, { format }) -> true when the number changed, false when it
 * was already showing `next` (then nothing is written). `el` is the
 * `.kit-roll` element rollMarkup drew. See the header.
 */
export function rollTo(root, next, { format } = {}) {
  // A missing or wrong root (not the .kit-roll rollMarkup drew) is a no-op.
  if (!root || typeof root.getAttribute !== 'function' || !root.ownerDocument) return false;
  if (!root.classList || !root.classList.contains('kit-roll')) return false;
  const text = rollText(next, { format });
  const was = root.getAttribute('data-roll');
  const prev = was === null || was === '' ? null : was;
  if (prev === text) return false;
  const doc = root.ownerDocument;
  root.setAttribute('data-roll', text === null ? '' : text);
  nameTrigger(root, text);

  if (text === null) { // to a gap: a swap
    clear(root);
    const tmp = el(doc, 'span', 'kit-gap');
    tmp.setAttribute('role', 'img');
    tmp.setAttribute('aria-label', GAP_LABEL);
    tmp.textContent = ABSENT;
    root.appendChild(tmp);
    if (root.classList.contains('is-armed')) root.classList.remove('is-armed');
    root.classList.add('kit-roll--gap');
    return true;
  }

  const cells = root.querySelector('.kit-roll__cells');
  if (prev === null || !cells) { // from a gap: a swap
    if (root.classList.contains('kit-roll--gap')) root.classList.remove('kit-roll--gap');
    paintFresh(root, text);
    return true;
  }

  if (!root.classList.contains('is-armed')) root.classList.add('is-armed');
  // A snapshot: `children` is a live collection, and removing from it while
  // looping skips the next cell (a 1,000 -> 999 roll drew ",999").
  const old = [...cells.children];
  const chars = [...text];
  const shift = old.length - chars.length;
  // Line up from the right; reuse a cell of the same kind in the same place.
  const plan = chars.map((ch, j) => {
    const o = j + shift >= 0 ? old[j + shift] : null;
    if (o && isDigitCell(o) === isDigit(ch)) {
      if (isDigit(ch)) {
        if (o.getAttribute('data-digit') !== ch) {
          o.setAttribute('data-digit', ch);
          const col = o.querySelector('.kit-roll__col');
          if (col) col.style.setProperty('--roll-d', ch);
        }
      } else if (o.textContent !== ch) {
        o.textContent = ch;
      }
      return o;
    }
    const n = cellNode(doc, ch);
    n.classList.add('is-new');
    return n;
  });
  // Drop the cells no longer used; insert new ones without moving kept ones
  // (moving a node would cancel its running transition).
  for (const o of old) if (!plan.includes(o)) cells.removeChild(o);
  for (let j = plan.length - 1; j >= 0; j -= 1) {
    if (plan[j].parentNode === cells) continue;
    cells.insertBefore(plan[j], j + 1 < plan.length ? plan[j + 1] : null);
  }
  const sr = root.querySelector('.kit-vh');
  if (sr) sr.textContent = text;
  return true;
}
