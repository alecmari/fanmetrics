// screens/today/pack.js — the board's own first-fit-dense packer (U-20, M8).
//
// PORTED FROM TODAY-REFINED.html:6656-6704 (`colsNow` / `dims` / `pack`).
// Pure: no DOM, no `await`, no `window.api`, no wall clock, no import-time side
// effect. The two measurements `colsNow` needs (the document width and the
// board's own width) are ARGUMENTS, so the whole column decision is testable
// without a browser and the one DOM read lives at the call site.
//
// WHY A HAND-ROLLED PACKER RATHER THAN `grid-auto-flow: dense`
// (the artifact's own recorded reason, TODAY-REFINED.html:241-243):
//   "first-fit dense, same discipline as grid-auto-flow:dense but observable,
//    so empty slots and keyboard row-moves are known quantities rather than
//    whatever the UA decided."
// Three things the UA will not hand back: the exact set of empty cells (edit
// mode renders them as real drop targets), row membership (so keyboard up/down
// means a row), and stable geometry across a re-render (so FLIP has something
// to invert against).

// The closed size grammar (Apple bar #1 — every size has its own authored
// layout and no free resize exists). `1x2` is the ONE portrait size (B2):
// "longer rather than wider".
export const SIZES = Object.freeze(['1x1', '1x2', '2x1', '2x2', 'row']);

// size → [w, h] in grid cells, clamped to the live column count so a `row`
// item is exactly as wide as the grid currently is.
// TODAY-REFINED.html:6668-6675 verbatim.
const FOOTPRINT = Object.freeze({
  '1x1': [1, 1],
  '1x2': [1, 2],
  '2x1': [2, 1],
  '2x2': [2, 2],
});

export function dims(size, cols) {
  const c = Math.max(1, Number(cols) || 1);
  const t = size === 'row' ? [c, 1] : (FOOTPRINT[size] || [1, 1]);
  return [Math.min(t[0], c), t[1]];
}

// ── B103 (POLISH ITER-1, L04) · THE COLUMN MODULE, NAMED ───────────────────
//
// The board's authored column is 281.5px with an 18px gutter — that is what
// 1180 = 4·281.5 + 3·18 has always meant, and every card-interior measurement
// in 22-today-w*.css is authored against it. These constants exist so the
// number is stated ONCE and `20-today.css`'s `--wcol`/`--wgap` and the ladder
// of page caps can be read against the same derivation.
//
// COL_FLOOR is the SQUEEZE FLOOR, not a second module: the count only drops
// once a column would be narrower than this. 190px is where the pre-lane board
// already lived in edit mode ((842 − 3·18)/4 = 197px), so keeping it as the
// floor means the ≤1440 behaviour below is byte-for-byte what shipped.
export const COL_IDEAL = 281.5;
export const COL_FLOOR = 190;
export const COL_GAP = 18;
export const COL_MAX = 10;

/** The width `n` columns need at the squeeze floor. */
function floorWidth(n) {
  return n * COL_FLOOR + (n - 1) * COL_GAP;
}

/**
 * colsNow(viewportW, boardW) → 10 | 8 | 6 | 4 | 2 | 1.
 *
 * 1.6 W3 (32" display, owner 2026-09-25: "width adds content, not bigger
 * boxes") — two more even rungs: 8 columns from 2800px (cap 2378px =
 * 8·281.5 + 7·18) and 10 from 3400px (cap 2977px = 10·281.5 + 9·18), mirrored
 * by `20-today.css`'s `.board-page` ladder. The rungs start where the shell's
 * content box can hold the whole cap at the authored module, so 2560 keeps its
 * 6-column board exactly as before.
 *
 * WAS (TODAY-REFINED.html:6656-6667 verbatim):
 *   let c = w < 700 ? 1 : w < 1100 ? 2 : 4;
 *   if (c === 4 && bw < 760) c = 2;
 *   if (c === 2 && bw < 380) c = 1;
 * — a ceiling of FOUR at every width, which is why a 2000px window measured
 * `281.5px ×4`, a 1180px board and 820px (41%) of margin while `scrollHeight`
 * stayed 2111 at 1440, 1920 and 2000 alike. DESIGN-STANDARD §3: "wide windows
 * get more content, not more margin."
 *
 * NOW: one rung is added at the top (6 columns from 1800px, mirrored by
 * `20-today.css`'s `.board-page` cap of 1779px = 6·281.5 + 5·18) and the board's
 * own measured width still clamps the count down, for the original rule's own
 * reason — the 320px edit dock narrows the board and no viewport media query
 * can see it.
 *
 * THE COUNT IS ALWAYS EVEN ABOVE 1. Measured the hard way: a first pass allowed
 * odd counts and produced THREE columns in edit mode at 1440, which on a board
 * whose size grammar is 1x1 / 1x2 / 2x1 / 2x2 / row left a permanently empty
 * third column — every 2-wide card paired off and the remainder had nowhere to
 * go (shots-l04-after/07-edit-mode.png, first pass). Even counts only: 1, 2, 4,
 * 6. The clamp therefore steps DOWN BY TWO rather than to an exact fit.
 *
 * The narrow end is unchanged: below 1100 the viewport still forces 2, below
 * 700 still 1, the ~760px board floor still collapses to 2 (it is now expressed
 * as floorWidth(4) = 814 rather than the literal), and the 380px board floor
 * still collapses 2 → 1.
 */
export function colsNow(viewportW, boardW) {
  const w = Number(viewportW) > 0 ? Number(viewportW) : 0;
  if (!w) return 4;
  let c;
  if (w < 700) c = 1;
  else if (w < 1100) c = 2;
  else if (w < 1800) c = 4;
  else if (w < 2800) c = 6;
  else if (w < 3400) c = 8;
  else c = COL_MAX;

  const bw = Number(boardW) > 0 ? Number(boardW) : 0;
  if (bw) {
    while (c > 2 && floorWidth(c) > bw) c -= 2;
    if (c === 2 && bw < 380) c = 1;
  }
  return c;
}

/**
 * pack(items, cols) → { placed, rows, holes }
 *
 * First-fit dense over the item order at the current column count.
 *
 * THE SEARCH BOUND IS COMPUTED, NOT GUESSED (the artifact's own recorded
 * defect): stacking every item in one column is the worst legal packing, so a
 * first-fit slot always exists at or below the total stacked height. A LITERAL
 * cap (the old 400) FAILED OPEN past it — item 401 "placed" at (0, cols) grew a
 * phantom column. On exhaustion this fails CLOSED, IN-GRID, at (bound, 0).
 *
 * `holes` is part of the contract, not a diagnostic: edit mode renders one real
 * drop target per hole, and M3 asserts it is empty for the stock default board
 * at 4, 2 and 1 columns.
 */
export function pack(items, cols) {
  const c = Math.max(1, Number(cols) || 1);
  const list = Array.isArray(items) ? items : [];
  const occ = [];
  const row = (r) => occ[r] || (occ[r] = new Array(c).fill(false));
  const fits = (r, col, w, h) => {
    if (col + w > c) return false;
    for (let i = 0; i < h; i += 1) {
      for (let j = 0; j < w; j += 1) if (row(r + i)[col + j]) return false;
    }
    return true;
  };
  const take = (r, col, w, h) => {
    for (let i = 0; i < h; i += 1) {
      for (let j = 0; j < w; j += 1) row(r + i)[col + j] = true;
    }
  };

  const out = [];
  const bound = list.reduce((a, x) => a + dims(x && x.size, c)[1], 0) + 4;

  for (const it of list) {
    const d = dims(it && it.size, c);
    const w = d[0];
    const h = d[1];
    let r = 0;
    let col = 0;
    let done = false;
    for (r = 0; !done && r <= bound; r += 1) {
      for (col = 0; col < c; col += 1) {
        if (fits(r, col, w, h)) { done = true; break; }
      }
    }
    if (done) { r -= 1; } else { r = bound; col = 0; }
    take(r, col, w, h);
    out.push({
      iid: it && it.iid, tpl: it && it.tpl, size: it && it.size, r, c: col, w, h,
    });
  }

  const rows = occ.length;
  const holes = [];
  for (let r = 0; r < rows; r += 1) {
    for (let col = 0; col < c; col += 1) if (!row(r)[col]) holes.push({ r, c: col });
  }
  return { placed: out, rows, holes };
}

/**
 * rowStep(placed, index) → how many widgets sit in the packed row this item is
 * in. M11: "the closest honest analogue of 'a row' on a dense-packed grid of
 * mixed sizes." Never below 1, so an ArrowDown always moves.
 */
export function rowStep(placed, index) {
  if (!Array.isArray(placed) || index < 0 || index >= placed.length) return 1;
  const p = placed[index];
  if (!p) return 1;
  return Math.max(1, placed.filter((q) => q && q.r === p.r).length);
}

/**
 * hitIndexAt(packed, r, c, itemCount) → the item index a (row, column) cell
 * addresses during a drag. A cell OCCUPIED by an item is that item; an EMPTY
 * cell maps to the first item after it in reading order — which is what makes a
 * hole a real drop target rather than a dead zone. Past the last item it is the
 * last index.
 */
export function hitIndexAt(packed, r, c, itemCount) {
  if (!packed || !Array.isArray(packed.placed)) return -1;
  const placed = packed.placed;
  for (let i = 0; i < placed.length; i += 1) {
    const p = placed[i];
    if (r >= p.r && r < p.r + p.h && c >= p.c && c < p.c + p.w) return i;
  }
  for (let i = 0; i < placed.length; i += 1) {
    const p = placed[i];
    if (p.r > r || (p.r === r && p.c > c)) return i;
  }
  const n = Number.isFinite(Number(itemCount)) ? Number(itemCount) : placed.length;
  return n - 1;
}
