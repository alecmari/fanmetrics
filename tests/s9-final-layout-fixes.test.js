'use strict';

// tests/s9-final-layout-fixes.test.js — S9 final QA, P2-4 · P3-5 · P3-6.
//
// Three layout defects that share one shape: a track, a page or a column was
// allowed to take whatever width or height its content wanted, and the thing
// that gave way was a FACT — an account's name, the rest of a ranked table, the
// separation between a number and the caption beside it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

const AUD_CSS = stripCss(read('renderer/social/styles/22-explore-aud.css'));
const CMP_CSS = stripCss(read('renderer/social/styles/22-explore-cmp.css'));
const RPT_CSS = stripCss(read('renderer/social/styles/22-explore-rpt.css'));
const BUNDLE = stripCss(read('renderer/social/styles.css'));
const BLOCKS = read('renderer/social/screens/explore/report/blocks.js');

function ruleBody(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[},])\\s*${esc}\\s*\\{([^}]*)\\}`, 'm');
  const m = re.exec(css);
  assert.ok(m, `no \`${selector}\` rule found`);
  return m[2];
}

// Count top-level grid tracks: `minmax(a, b)` is ONE track however many commas
// it hides, so parens have to be balanced away.
function tracks(tpl) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of tpl) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ' ' && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// P2-4 · THE GROWTH LEGEND'S NAME TRACK
//
// EVIDENCE: six of eighteen legend rows rendered with NO NAME AT ALL, and
// three accounts sharing one handle became indistinguishable from each other.
// The row is six tracks; only the name was `minmax(0, 1fr)`, i.e. "take what
// is left" — and in a 410px column, after 90px of fixed tracks, 45px of gaps,
// a 132px-floor delta chip that grows to its own content and a ~62px
// provenance pill, nothing was left. A 0px track cannot ellipsise either: the
// `text-overflow: ellipsis` on `.xa-nm` needs a width to put the ellipsis in,
// so the name did not truncate, it vanished.
// ═══════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* follower legend and delta chip CSS (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('P2-4: the legend name track has a readable floor, not zero')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* follower legend and delta chip CSS (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('P2-4: the ellipsis the floor exists for is still declared')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* follower legend and delta chip CSS (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('P2-4: a legend column is never narrower than the row it must hold')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* follower legend and delta chip CSS (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('P2-4: the delta chip still grows to its whole content (S9 §3 repair 2 holds)')

// ═══════════════════════════════════════════════════════════════════════════
// P3-5 · THE REPORT'S PRINTED PAGES
//
// EVIDENCE: nine folios inside one ~21,955px column, reading as a single
// endless scroll rather than nine sheets. `paginate()` allots a `unit:'full'`
// section a whole A4 page, but the slot model reasons in SLOTS and never in
// millimetres — so nothing stopped a section printing more rows than its page
// could hold. `_geoRows` flattened every platform × scope × entry with no cap
// at all, and one `.rpt-page` grew to roughly twenty times a page.
// ═══════════════════════════════════════════════════════════════════════════

test('P3-5: the ONE table treatment carries a page-derived row budget', () => {
  assert.match(BLOCKS, /export const ROWS_PER_PAGE = (\d+);/,
    'the budget is a named constant, not a number sprinkled per block');
  const n = Number(/export const ROWS_PER_PAGE = (\d+);/.exec(BLOCKS)[1]);
  // 297mm of sheet less 36mm of margin, less ~70mm of opener and table head,
  // over ~7.4mm a row.
  assert.ok(n > 0 && n <= 30,
    `${n} rows does not fit an A4 page at the body rung — the budget must be `
    + 'derived from the page the model allots, not chosen for comfort');
  const fn = /export function factTable\(columns, rows, opts\) \{[\s\S]*?\n\}/.exec(BLOCKS);
  assert.ok(fn, 'factTable must take the opts argument');
  assert.match(fn[0], /all\.slice\(0, limit\)/,
    'and apply the budget at the ONE place every table passes through, so the '
    + 'next table is bounded without its author having to remember');
});

test('P3-5: a truncated table SAYS how many rows it held back', () => {
  const fn = /export function factTable\(columns, rows, opts\) \{[\s\S]*?\n\}/.exec(BLOCKS)[0];
  assert.match(fn, /const dropped = all\.length - list\.length;/);
  assert.match(fn, /dropped > 0/, 'the remainder line is conditional on there being one');
  assert.match(fn, /printNote\(/,
    'and it is stated in the document, in the shared note treatment — a reader '
    + 'shown 24 rows with no note has been told, silently, that there are 24');
  assert.match(fn, /are in the data, not lost/,
    'the copy must say the rows still exist rather than implying they were dropped');
});

test('P3-5: the two blocks that had no cap now rank BEFORE they cut', () => {
  for (const name of ['_geoTable', '_geoMap']) {
    const fn = new RegExp(`function ${name}\\(data\\) \\{[\\s\\S]*?\\n\\}`).exec(BLOCKS);
    assert.ok(fn, `${name} must exist`);
    assert.match(fn[0], /sort\(/,
      `${name} must rank before the budget cuts it — a Top-N that is not sorted `
      + 'is just whichever rows the flattening loop reached first');
    assert.match(fn[0], /\{ noun: 'places' \}/,
      `${name} must name what a row is, so the remainder line reads in owner language`);
  }
});

test('P3-5: a sheet is drawn as a sheet — its own paper, its own edge, its own gutter', () => {
  const page = ruleBody(RPT_CSS, '.rpt-page');
  assert.match(page, /min-height\s*:\s*297mm/, 'a sheet is never shorter than a page');
  assert.match(page, /background\s*:\s*var\(--rpt-paper\)/);
  // Two shadow terms: a contact edge and a lift. One faint term left the sheet
  // edge indistinguishable from the app surface in light mode.
  const shadow = /box-shadow\s*:([^;]+);/.exec(page);
  assert.ok(shadow, '.rpt-page must carry a shadow');
  assert.ok(shadow[1].split('),').length >= 2 || (shadow[1].match(/rgb\(/g) || []).length >= 2,
    `a single faint term does not read as paper: \`${shadow[1].trim()}\``);
  assert.doesNotMatch(page, /overflow\s*:\s*hidden/,
    'a sheet must NEVER clip: the fix is to bound what is printed on it, not to '
    + 'hide what overflowed');

  const doc = ruleBody(RPT_CSS, '.rpt-doc');
  assert.match(doc, /gap\s*:\s*var\(--space-7\)/,
    'the gutter between two sheets IS the page break on screen');
});

test('P3-5: the sheet rules survive into the built bundle', () => {
  assert.match(BUNDLE, /\.rpt-page\s*\{[^}]*min-height:\s*297mm/);
});

// ═══════════════════════════════════════════════════════════════════════════
// P3-6 · THE PICKER'S ELLIPSIS GUTTER
//
// EVIDENCE: a truncated caption's "…" ran straight into the metric column, so
// the row read as one run-on string. The row's flex `gap` was not that gutter —
// the ellipsis renders at the very edge of the text column's content box.
// ═══════════════════════════════════════════════════════════════════════════

test('P3-6: the caption column reserves a gutter before the metric', () => {
  const main = ruleBody(CMP_CSS, '.route-overlays .xc-row-main');
  assert.match(main, /padding-inline-end\s*:\s*var\(--space-\d\)/,
    'the gutter belongs on the TEXT column so the caption truncates one glyph '
    + 'sooner and ends short of the boundary — that is what makes it a gutter '
    + 'rather than a gap');
  assert.match(main, /min-width\s*:\s*0/,
    'padding, not margin, so the column still shrinks');
});

test('P3-6: the measured figure is never the thing that gives way', () => {
  const fig = ruleBody(CMP_CSS, '.route-overlays .xc-row-fig');
  assert.match(fig, /flex\s*:\s*0 0 auto/,
    'without this the flex default let a long caption squeeze the number instead '
    + 'of truncating itself');
  assert.match(fig, /white-space\s*:\s*nowrap/);
});

test('P3-6: the thumbnail rule is scoped to every layer that actually draws one', () => {
  // The original rule of this test: a `.xc-thumb` rule scoped to a layer that
  // does not contain the element is dead CSS. That still holds — what changed
  // is the POPULATION. When the picker moved to the route-overlay layer it was
  // the only site, so the rule moved with it. Owner ruling 10.6c.2 then put the
  // same plate in the segment BODY too (enriched panel headers and the
  // ranked-value rows), so both scopes now have real elements and the rule must
  // cover both — declared as one selector list, so the two mounts cannot drift
  // into two different plates for the same post.
  assert.match(CMP_CSS, /\.route-overlays \.xc-thumb,\s*\n\.expl-chassis \.xc-thumb\s*\{/);
  const view = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/explore/compare/view.js'), 'utf8');
  assert.match(view, /_thumb\(panel, ctx, mode\)/, 'the panel header draws one');
  assert.match(view, /_thumb\(r, ctx, c\.mode\)/, 'and so does a ranked-value row');
});
