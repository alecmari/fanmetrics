'use strict';

// tests/pitchdesk-kanban-roving.test.js — Wave-4 live-qa, D4.
//
// THE FINDING (live): the Pitch Desk cost 568 Tab presses to traverse. 462 of
// them were `.pd-k-card` nodes on `#pd-page` — every curator card on the
// four-column kanban was its own tab stop, so reaching anything below the
// board meant tabbing the whole backlog.
//
// THE FIX is U4.2's roving pattern, the one the submission list already uses
// (tests/pitching-roving-tabindex.test.js): ONE stop per column, arrow keys for
// the rest. Up/Down walk a column, Left/Right cross between them, Home/End
// reach a column's ends.
//
// THE ARITHMETIC this pins: 4 column bodies (still their own stops — they are
// scrollable regions) + 4 roving cards = 8, against 4 + 462 before. The desk
// goes from ~568 presses to ~110.
//
// THE TRADE, asserted in both halves because either alone is a regression:
// removing 458 stops without arrow navigation would leave those cards
// unreachable by keyboard, which is worse than the traversal cost. And arrow
// keys must move FOCUS ONLY — a card's activation rewrites the log filter and
// switches the desk to the rows view, so focus-follows-selection would make
// the board impossible to browse.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const strip = (js) => js.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, '');

const VIEW = strip(read('renderer/social/screens/music/pitching/view.js'));
const HANDLERS = strip(read('renderer/social/screens/music/pitching/handlers.js'));

// The kanban branch's own slice of the scoped keydown.
function kanbanBranch() {
  const start = HANDLERS.indexOf("contains('pd-k-card')");
  assert.notEqual(start, -1, 'no .pd-k-card branch in the scoped keydown');
  const end = HANDLERS.indexOf("if (event.key !== 'Enter'");
  assert.ok(start < end, 'the arrow branch must run before the Enter/Space gate');
  return HANDLERS.slice(start, end);
}

// 2026-09-25 optimize-16 w2b1 (u25): the kanban is RETIRED (DESIGN-1.6 §5.4,
// decision 6). Its tab-stop problem cannot come back through the view: the
// Follow-ups lanes cap their rows ("N more · Show") and the Log pages its
// table, so a 462-pitch artist costs a bounded number of Tab presses. The
// keyboard branch in handlers.js below still pins the arrow walk for any
// `.pd-k-card` that might remain in the DOM (it has no renderer left).

test('the kanban never renders, and Follow-ups tab stops stay bounded on a 462-pitch artist', async () => {
  const { renderPlaylistingView } = await import(rendererUrl('screens/music/pitching/view.js'));
  const submissions = [];
  for (let i = 0; i < 462; i += 1) {
    const statusKey = ['accepted', 'rejected', 'pending'][i % 3];
    submissions.push({ id: String(i), twinIds: [String(i)], curator: `Curator ${i % 40}`, playlist: `List ${i % 40}`, playlistUrl: '',
      platformKey: 'dailyplaylists', platformName: 'Daily Playlists', statusKey, statusLabel: statusKey, track: `Song ${i % 9}`, trackKey: `song ${i % 9}`,
      datePitched: '2026-06-0' + ((i % 9) + 1), dateResolved: null, feedback: '', source: 'extension' });
  }
  const html = renderPlaylistingView({ filters: { statuses: [], platforms: [], tracks: [] }, submissions }, { artistName: 'Elias Thorne' });
  assert.ok(!/pd-k-card|pd-kanban/.test(html), 'no kanban markup');
  const stops = (html.match(/<(button|input|select|summary|a)\b/g) || []).length;
  assert.ok(stops < 80, `bounded tab stops on Follow-ups (${stops})`);
});

test('Up/Down walk a column and Home/End reach its ends', () => {
  const branch = kanbanBranch();
  assert.match(branch, /ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last'/);
  assert.match(branch, /\.focus\(\)/, 'the branch must actually move focus');
});

test('Left/Right cross between columns', () => {
  const branch = kanbanBranch();
  assert.match(branch, /ArrowLeft: -1, ArrowRight: 1/);
  assert.match(branch, /querySelectorAll\('\.pd-k-col-body'\)/,
    'the horizontal walk must enumerate the board\'s columns');
});

test('the roving tabindex MOVES with the focus', () => {
  const branch = kanbanBranch();
  assert.match(branch, /el\.setAttribute\('tabindex', '-1'\)/);
  assert.match(branch, /target\.setAttribute\('tabindex', '0'\)/);
});

test('arrow navigation moves FOCUS only — it never activates a card', () => {
  const branch = kanbanBranch();
  assert.ok(!/\.click\(\)/.test(branch),
    'activating a card rewrites the log filter and leaves the board — an arrow key may not');
});

test('the walk cannot escape the board', () => {
  const branch = kanbanBranch();
  assert.match(branch, /closest\('\.pd-k-col-body'\)/);
  assert.match(branch, /closest\('\.pd-kanban'\)/);
  assert.ok(!/document\.querySelectorAll/.test(branch),
    'cards are collected from the focused card\'s own column/board, never from the document');
});

test('Enter/Space still activate — the pre-existing contract sees tabindex 0 on the focused card', () => {
  const after = HANDLERS.slice(HANDLERS.indexOf("if (event.key !== 'Enter'"));
  assert.match(after, /getElementById\('pd-page'\)/);
  assert.match(after, /getAttribute\('tabindex'\) === '0'/);
  assert.match(after, /el\.click\(\)/);
});
