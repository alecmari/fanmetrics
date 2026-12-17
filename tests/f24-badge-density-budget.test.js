'use strict';

// tests/f24-badge-density-budget.test.js — U4.2 · F-24 (evidence-rail
// compression).
//
// THE FINDING, restated so this file stands alone. `headCluster()`
// (renderer/social/components/stamp.js) is the SANCTIONED — and per rule B6
// the ONLY — way to build a card's right-side header cluster, so that a card
// "cannot grow a second one". It was under-adopted rather than missing: at the
// time of this unit exactly one surface in the product called it (Today's
// board, screens/today/board.js:649). Everywhere else a head that wanted a
// third or fourth evidence chip simply appended one, and nothing in the tree
// said how many was too many.
//
// THE RULE THIS PINS. A header cluster admits BADGE_BUDGET (3) members total.
// The surplus FOLDS into the disclosure the stamp already owns — one `+N`
// control on the same `data-action="pop"` — and is never dropped. The stamp
// itself is outside the droppable set: a freshness claim is never the member
// that folds, exactly as it is never the member that ellipses.
//
// WHAT THIS FILE DELIBERATELY DOES NOT TOUCH. `oldestOf()` and `groupStamp()`
// are freshness SEMANTICS (a group is only as fresh as its stalest member).
// This is a density rule about how many things sit beside a stamp; it must not
// be able to change what a stamp says. The last test in this file asserts that
// separation directly.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STAMP_SRC = path.join(ROOT, 'renderer', 'social', 'components', 'stamp.js');

// The component is an ESM module in a CJS test suite, which is the same
// situation every other renderer-component test in this tree is in: read the
// source and evaluate the pure functions. `headCluster` depends on
// `sourceChip`, `escapeHtml`, `pr`, `attr` and (since 1.9 Plan D Task 13,
// the +N is press-only) the kit's `popPressAttrs`, all of which are pure
// string work, so a small harness is exact rather than approximate.
function loadHeadCluster() {
  const src = fs.readFileSync(STAMP_SRC, 'utf8');
  const grab = (name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `${name} not found in stamp.js`);
    // Slice to the closing brace AT COLUMN 0 — house style for a top-level
    // function. Brace-depth counting is the obvious approach and is WRONG
    // here: `headCluster(parts = {})` opens and closes a brace in its own
    // parameter list, so a naive depth scan returns an empty body.
    const end = src.indexOf('\n}', start);
    assert.notEqual(end, -1, `no column-0 closing brace after ${name}`);
    return src.slice(start, end + 2);
  };
  const budgetMatch = src.match(/export const BADGE_BUDGET = (\d+);/);
  assert.ok(budgetMatch, 'BADGE_BUDGET must be exported from stamp.js');
  const body = [
    'const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")'
      + '.replace(/>/g, "&gt;").replace(/"/g, "&quot;");',
    'const pr = (s) => escapeHtml(String(s));',
    // components/kit/source-card.js popPressAttrs, as it writes a trigger with no controls.
    'const popPressAttrs = ({ pop }) => ` data-pop="${escapeHtml(pop)}" data-pop-press aria-haspopup="dialog" aria-expanded="false"`;',
    `const BADGE_BUDGET = ${budgetMatch[1]};`,
    grab('attr'),
    grab('sourceChip'),
    grab('headCluster'),
    'return { headCluster, sourceChip, BADGE_BUDGET };',
  ].join('\n');
  // eslint-disable-next-line no-new-func
  return new Function(body)();
}

const { headCluster, BADGE_BUDGET } = loadHeadCluster();

const countMembers = (html) => (html.match(/<(span|button)\b/g) || []).length - 1; // minus the wrapper

test('F-24: the budget is three, and the ratified wsrc · mark · stamp cluster sits exactly at it', () => {
  assert.equal(BADGE_BUDGET, 3);
  const html = headCluster({
    src: 'Explore', mark: '<span class="m">M</span>', stamp: '<span class="stm">as of 2026-08-01</span>',
  });
  assert.equal(countMembers(html), 3);
  assert.match(html, /^<span class="stm-cluster">/);
  assert.ok(!html.includes('stm-more'), 'a cluster at budget must not grow an overflow control');
});

test('F-24: a fourth member folds into the ⓘ disclosure rather than rendering', () => {
  const html = headCluster({
    src: 'Explore',
    mark: '<span class="m">M</span>',
    badges: ['<span class="b">B1</span>', '<span class="b">B2</span>'],
    stamp: '<span class="stm">as of 2026-08-01</span>',
    pop: 'method-note',
  });
  // Two of the four front members fit beside the stamp; the other two fold.
  assert.ok(html.includes('B1') === false && html.includes('B2') === false,
    'the surplus badges must not render as badges');
  assert.match(html, /<button class="stm-more" type="button" data-action="pop" data-pop="method-note" data-pop-press aria-haspopup="dialog"/);
  assert.match(html, /aria-label="2 more, show details"/);
  assert.match(html, />\+2</, 'the count of what folded is stated, not hidden');
  // The stamp survives untouched.
  assert.ok(html.includes('as of 2026-08-01'));
});

test('F-24: the stamp is never the member that folds', () => {
  const stampHtml = '<span class="stm">as of 2026-08-01</span>';
  const html = headCluster({
    src: 'Explore',
    mark: '<span class="m">M</span>',
    badges: ['<span class="b">B1</span>', '<span class="b">B2</span>', '<span class="b">B3</span>'],
    stamp: stampHtml,
    pop: 'method-note',
  });
  assert.ok(html.includes(stampHtml), 'the freshness claim must survive any density pressure');
  // …and it is last in the row, after the overflow control.
  assert.ok(html.indexOf('stm-more') < html.indexOf('as of 2026-08-01'));
});

test('F-24: with no disclosure to fold into, evidence is kept rather than dropped', () => {
  // A budget may COMPRESS evidence. It may never DELETE it. Without a `pop`
  // key there is no disclosure, so over-budget members still render — the
  // surface is over budget and that is a finding, not a licence to lose a fact.
  const html = headCluster({
    src: 'Explore',
    mark: '<span class="m">M</span>',
    badges: ['<span class="b">B1</span>', '<span class="b">B2</span>'],
    stamp: '<span class="stm">as of 2026-08-01</span>',
  });
  assert.ok(html.includes('B1') && html.includes('B2'));
  assert.ok(!html.includes('stm-more'));
  assert.equal(countMembers(html), 5);
});

test('F-24: an empty cluster is still empty (no wrapper, no affordance)', () => {
  assert.equal(headCluster({}), '');
  assert.equal(headCluster({ pop: 'method-note' }), '',
    'a pop key alone is not evidence and must not conjure a cluster');
});

test('F-24: badges are coerced and blank-filtered, never interpolated raw into the count', () => {
  const html = headCluster({
    badges: [null, '', '<span class="b">B1</span>', undefined],
    stamp: '<span class="stm">as of 2026-08-01</span>',
    pop: 'method-note',
  });
  assert.equal(countMembers(html), 2, 'blank badges are not members and must not consume budget');
  assert.ok(!html.includes('stm-more'));
});

test('F-24: the budget cannot reach freshness semantics — oldestOf/groupStamp are untouched', () => {
  const src = fs.readFileSync(STAMP_SRC, 'utf8');
  const headStart = src.indexOf('export function headCluster');
  const headEnd = src.indexOf('\n}', headStart);
  const head = src.slice(headStart, headEnd);
  for (const name of ['oldestOf', 'groupStamp', 'stampText', 'toIsoDate', 'dnum']) {
    assert.ok(
      !head.includes(name),
      `headCluster must not reach ${name} — density is not a freshness decision`,
    );
  }
});

test('F-24: the overflow control has a style rule (a fold nobody can see is a drop)', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/11-chips.css'), 'utf8');
  assert.match(css, /\.stm-more\s*\{/);
  const generated = fs.readFileSync(path.join(ROOT, 'renderer/social/styles.css'), 'utf8');
  assert.match(generated, /\.stm-more\s*\{/, 'the rule must reach the generated bundle');
});
