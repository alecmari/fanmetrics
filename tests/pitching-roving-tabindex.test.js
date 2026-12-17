'use strict';

// tests/pitching-roving-tabindex.test.js — U4.2 grammar ledger.
//
// THE FINDING: every submission row in Music's pitching centre pane is a real
// `<button>` — correct for the mouse and for Enter/Space, wrong for Tab. Each
// row was its own tab stop, so a keyboard user crossing the pane to reach the
// pager below had to press Tab once per row, on every page, forever.
//
// THE FIX: a roving tabindex. Exactly ONE row is a tab stop — the SELECTED
// row, or the first when nothing is selected, so Tab lands on the row the
// detail pane is actually showing. Arrow keys move between rows.
//
// THE TRADE THIS PINS: removing tab stops without adding arrow navigation
// would be a worse defect than the one being fixed — one reachable row and no
// way to reach the rest. Both halves are asserted here, together, because
// either alone is a regression.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const strip = (js) => js.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, '');

const VIEW = strip(read('renderer/social/screens/music/pitching.js'));
const HANDLERS = strip(read('renderer/social/screens/music/pitching/handlers.js'));

// 2026-09-25 optimize-16 w2b1 (u25): the release-scoped submission list these
// two tests pinned is retired (DESIGN-1.6 §5.4: Pitching is ONE screen,
// Follow-ups | Curators | Log). screens/music/pitching.js is a bridge that
// renders that one screen, so it has no row list of its own; the Log is a
// real <table> whose row actions are native buttons. The handler half below
// (the scoped arrow walk) still stands for the rows that carry the class.
test('the retired release-scoped list renders the one Pitching screen instead', () => {
  assert.match(VIEW, /renderPlaylistingView\(ctx\.playlisting \|\| null, ctx\)/, 'the bridge renders the one screen');
  assert.ok(!/music-pitch-select/.test(VIEW), 'no second, release-scoped row list');
});

test('arrow keys move between rows, and Home/End reach the ends', () => {
  assert.match(HANDLERS, /ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last'/);
  assert.match(HANDLERS, /rows\[next\]\.focus\(\)/);
  // The roving index MOVES with the focus, or tabbing away and back would
  // return to a row the user has left.
  assert.match(HANDLERS, /el\.setAttribute\('tabindex', '-1'\);\s*\n\s*rows\[next\]\.setAttribute\('tabindex', '0'\);/);
});

test('arrow navigation moves FOCUS only — it never selects', () => {
  const branch = HANDLERS.slice(
    HANDLERS.indexOf("contains('mpt-row')"),
    HANDLERS.indexOf("if (event.key !== 'Enter'"),
  );
  assert.ok(branch.length > 0, 'the arrow branch was not found');
  assert.ok(!/\.click\(\)/.test(branch),
    'an arrow key must not activate a row — it would re-target the detail pane while browsing');
});

test('the arrow branch is scoped by the row class, NOT by #pd-page (which is a different surface)', () => {
  const branchStart = HANDLERS.indexOf("contains('mpt-row')");
  assert.notEqual(branchStart, -1);
  const enterStart = HANDLERS.indexOf("if (event.key !== 'Enter'");
  assert.ok(branchStart < enterStart, 'the arrow branch must run before the Enter/Space gate');

  // `#pd-page` is the pitch DESK. `.mpt-row` lives in Music's pitching centre
  // pane. Gating the arrow branch on that root would make it dead code — this
  // asserts the root lookup happens only in the Enter/Space branch below it.
  const branch = HANDLERS.slice(branchStart, enterStart);
  assert.ok(!/pd-page/.test(branch), 'the arrow branch must not be gated on #pd-page');
  assert.match(HANDLERS.slice(enterStart), /getElementById\('pd-page'\)/,
    'the pre-existing Enter/Space contract stays scoped to its own screen root');
});

test('the sibling walk cannot escape the row list', () => {
  const branch = HANDLERS.slice(
    HANDLERS.indexOf("contains('mpt-row')"),
    HANDLERS.indexOf("if (event.key !== 'Enter'"),
  );
  assert.match(branch, /el\.parentNode\.querySelectorAll\('\.mpt-row'\)/,
    'rows are collected from the focused row OWN container, never from the document');
  assert.ok(!/document\.querySelectorAll/.test(branch));
});
