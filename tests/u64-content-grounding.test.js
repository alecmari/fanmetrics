'use strict';

// tests/u64-content-grounding.test.js — UNIT U6.4, the content grounding sweep.
//
// OWNER DIRECTIVE 2026-08-22, verbatim, with screenshots:
//
//   "make sure stuff like this finds a home. whether its a liquid glass raised
//    wide pill, or some other format, but it looks weird when its directly on
//    the background. there needs to be hierarchy and separation so that the
//    background is the BACK GROUND."
//
// This is B151's law — "the content plane is a surface, never the backdrop"
// (20-content.css, and tests/content-side-plate-continuity.test.js pins its
// Content-route half) — applied to the surfaces the census found compositing
// bare on the animated gradient field (styles/97-backdrop.css).
//
// TWO NAMED EXEMPLARS from the owner's screenshots, and this file pins both:
//
//   1. THE TODAY PROVENANCE / STATUS STRIP — `#kickrow`: the kicker sentence
//      ("today · no dataset date in this build · finding tiers are not graded
//      in this build"), the two status pills and the Customize button. LANDED
//      as a raised wide pill built from the surface tokens.
//   2. THE NO-ARTIST BOARD EMPTY STATE — `.board-empty`: "There is no artist
//      workspace to draw a board for." LANDED on the shared absence plate.
//
// WHY THE STRIP IS A PLATE AND NOT THE GLASS MATERIAL is recorded in full
// above the rule in 20-today.css and asserted here as a NEGATIVE: `.lg`
// declares a transparent background and its layers are mounted by
// `glassScan()`, which no route-content render path calls — so a `.lg` in the
// page body ships as a see-through box. The last test in this file is the
// guard against someone "upgrading" the strip to glass without first giving
// route content a scan hook.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');
const stripJsComments = (js) => js
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^\s*\/\/.*$/gm, ' ');

const ABSENCE_CSS = stripCss(read('renderer/social/styles/11-absence.css'));
const TODAY_CSS = stripCss(read('renderer/social/styles/20-today.css'));
const CONN_CSS = stripCss(read('renderer/social/styles/20-connections.css'));
const TODAY_VIEW = stripJsComments(read('renderer/social/screens/today/view.js'));
const TODAY_BOARD = stripJsComments(read('renderer/social/screens/today/board.js'));
const CONN_VIEW = stripJsComments(read('renderer/social/screens/connections/view.js'));
const BUNDLE = stripCss(read('renderer/social/styles.css'));

const rule = (css, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|})\\s*' + esc + '\\s*\\{([^}]*)\\}').exec(css);
  return m ? m[1] : null;
};

// ── the shared plate ───────────────────────────────────────────────────────

test('U6.4 · `.absence-plate` exists, and it is the surface tokens — no new material tier', () => {
  const body = rule(ABSENCE_CSS, '.absence-plate');
  assert.ok(body, 'the shared page-level absence plate is gone — every PROSE landing above depends on it');
  assert.match(body, /background:\s*var\(--sf-raised\)/,
    'the plate must be the card fill, from the token (B151 plated .ctnt-page on the same one)');
  assert.match(body, /border:\s*1px solid var\(--rule-faint\)/,
    'the same hairline every resting surface in the product draws');
  assert.match(body, /border-radius:\s*var\(--r-md\)/);
  assert.doesNotMatch(body, /#[0-9a-fA-F]{3,8}|rgba?\(/,
    'tokens only — no literal colour may enter the plate');
  assert.doesNotMatch(body, /backdrop-filter|box-shadow/,
    'no new material tier and no decoration: a resting plate in this app has neither');
});

test('U6.4 · the plate is OPT-IN — `.absence` itself is never plated', () => {
  const body = rule(ABSENCE_CSS, '.absence');
  assert.ok(body, 'the absence envelope rule is gone');
  assert.doesNotMatch(body, /background/,
    '`.absence` renders INSIDE a card on almost every surface in the app; plating the envelope '
    + 'itself would double-plate every one of them. The plate is a separate class the PAGE-LEVEL '
    + 'callers wear.');
});

// ── exemplar 1 · the Today provenance / status strip ───────────────────────



// 2026-09-27 optimize-16 today (owner-approved Today-brief mock, part A):
// THE KICKER PILLS ROW IS CUT. `#kickrow` is no longer emitted at all — the
// week's own head (`todayHeadHTML`, brief-view.js) is the page header now,
// and `id="kickrow"`/`#kickrow .spill`'s surviving CSS rules (asserted by the
// two tests above) are dead weight this unit does not own cleaning up. The
// "one emitter, so empty and populated boards are plated identically" law
// still holds — it is now `headHTML`, built from ONE `todayHeadHTML(brief, ...)`
// call and interpolated into both of renderTodayBoardPage's return paths
// (1.9 Plan D Task 13: one pageHead, no brief band).
test('U6.4 · ONE head emitter, so the empty and populated boards carry the same header', () => {
  assert.ok(!/id="kickrow"/.test(TODAY_VIEW), 'the kicker pills row is retired — no emitter should still print it');
  const hits = TODAY_VIEW.match(/todayHeadHTML\(brief,/g) || [];
  assert.equal(hits.length, 1,
    'headHTML is built from exactly one todayHeadHTML(brief, ...) call and shared by both branches; a '
    + 'second call site is how a populated state could silently drift from the empty one');
  const returns = TODAY_VIEW.match(/board-page[\s\S]{0,200}?\+ headHTML/g) || [];
  assert.equal(returns.length, 2, 'both the empty branch and the populated branch must carry headHTML');
  assert.ok(!/briefHTML|mastheadHTML/.test(TODAY_VIEW), 'the brief band is gone');
});

// ── exemplar 2 · the no-artist board empty state ───────────────────────────

test('U6.4 · exemplar 2 — the no-artist board prose is emitted onto the shared plate', () => {
  // 1.9 Plan D Today Task 1: the kit's empty state (one line, one action) now
  // draws it, inside the board-empty envelope, never bare on the backdrop.
  assert.match(TODAY_VIEW, /class="board-empty absence-plate">' \+ \(roleOf\(ctx\) === 'reader'[\s\S]*deskEmptyHTML\(/,
    'the owner\'s second named exemplar: "There is no artist workspace to draw a board for." '
    + 'was prose directly on the backdrop');
  assert.match(TODAY_VIEW, /There is no artist workspace to draw a board for\./,
    'the statement itself is unchanged — this unit moved the surface, never the words');
});

test('U6.4 · BOTH `.board-empty` emitters wear the plate — one law, no dialect', () => {
  // Both emitters go through the one kit empty state (deskEmptyHTML).
  assert.match(TODAY_BOARD, /class="board-empty absence-plate">' \+ deskEmptyHTML\(\s*'This board has no widgets on it\./,
    'board.js\'s "This board has no widgets on it." is the same envelope on the same backdrop');
  const bare = [TODAY_VIEW, TODAY_BOARD]
    .flatMap((src) => src.match(/class="board-empty[^"]*"[^>]*>(?!' \+ (?:\(roleOf|deskEmptyHTML))/g) || []);
  assert.deepEqual(bare, [], 'a `.board-empty` that does not hold the kit empty state is an unplated one');
  const unplated = [TODAY_VIEW, TODAY_BOARD].flatMap((src) => src.match(/class="board-empty(?! absence-plate")[^"]*"/g) || []);
  assert.deepEqual(unplated, [], 'every `.board-empty` envelope wears the shared plate');
});

test('U6.4 · `.board-empty` keeps its own metrics and its edge', () => {
  const body = rule(TODAY_CSS, '.board-empty');
  assert.ok(body, 'the board-empty envelope rule is gone');
  assert.match(body, /border:\s*1px solid var\(--rule-faint\)/,
    'declared locally as well, byte-identical to the shared class, so the envelope is never '
    + 'edgeless if a caller drops the class');
  assert.match(body, /padding:/, 'geometry is the route partial\'s concern, not the plate\'s');  assert.match(body, /background:\s*var\(--sf-raised\)/,
    'the kit empty state has no surface of its own: the envelope is the plane, never the backdrop');
  assert.equal(rule(TODAY_CSS, '.board-empty .nt'), null, 'dead rule: the kit empty state draws no .nt');
  assert.equal(rule(TODAY_CSS, '.board-empty .nm'), null, 'dead rule: the kit empty state draws no .nm');
});

// ── the Connections pair, landed under the same law ────────────────────────

test('U6.4 · the Connections whole-page absence is plated', () => {
  assert.match(CONN_VIEW, /class="conn-empty absence-plate"/,
    'this block is the ONLY thing on the screen in that state');
  const body = rule(CONN_CSS, '.conn-empty');
  assert.ok(body, 'the .conn-empty rule is gone');
  assert.doesNotMatch(body, /padding:\s*var\(--space-4\) 0/,
    'the old vertical-only padding would leave the plate with no horizontal inset — the shared '
    + 'class\'s symmetric padding is what applies now');
});

test('U6.4 · the Connections all-filtered-out board state is plated', () => {
  assert.match(CONN_VIEW, /class="boardempty absence-plate"/);
  const body = rule(CONN_CSS, '.cnxb .boardempty');
  assert.ok(body, 'the .cnxb .boardempty rule is gone');
  assert.match(body, /padding:\s*var\(--space-4\) var\(--space-4\)/,
    'the local metric now carries a horizontal inset, which `var(--space-4) 0` did not');
});

// ── the negative guards ────────────────────────────────────────────────────


