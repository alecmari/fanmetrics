'use strict';

// tests/r19-d-today-needs.test.js — 1.9 Plan D, Today Task 6: Needs you.
// Each group of the brief's needsYou is one counted row with one button;
// captures live on the capture tile, not here. The owner's goal title is a
// quote. Writers get one quiet footer row (+ Note, + Task, + Goal).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

const NEEDS = {
  captureNext: [{ key: 'spotify:a', service: 'Spotify' }], captureTotal: 1,
  pitchesWaiting: [{ key: 'pitches', total: 3, artistId: 'a', artistName: 'Juniper Vale' }],
  results: [{ unseenCount: 2, artistId: 'a', artistName: 'Juniper Vale' }],
  goalsOffPace: [{ title: 'Hit 10k on Spotify', artistId: 'a', artistName: 'Juniper Vale' }],
  openTasks: [{ title: 'Call the venue', artistId: 'a' }, { title: 'Send stems', artistId: 'b' }, { title: 'x', artistId: 'a' }, { title: 'y', artistId: 'a' }],
};
const EMPTY_NEEDS = { captureNext: [], pitchesWaiting: [], results: [], goalsOffPace: [], openTasks: [] };
const withGoal = (title) => ({ ...EMPTY_NEEDS, goalsOffPace: [{ title, artistId: 'a', artistName: 'Juniper Vale' }] });

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const needs = await import(url('screens/today/widgets/desk-needs.js'));
  const board = await import(url('screens/today/board.js'));
  return { ...needs, board };
}

const bodyOf = (html) => html.slice(html.indexOf('class="wbody"'));
const viewButtons = (html) => (bodyOf(html).match(/<button[^>]*>/g) || []);

test('each group is one counted row with one button', async () => {
  const { deskNeedsRender, deskNeedsHead } = await mods();
  const html = deskNeedsRender(NEEDS, { role: 'writer' });
  assert.match(html, /data-list-keys/);
  assert.equal((html.match(/data-row(?=[\s>])/g) || []).length, 4);
  assert.match(html, /3 pitches waiting/);
  assert.match(html, /2 results you haven’t seen/);
  assert.match(html, /1 goal off pace/);
  assert.match(html, /4 open tasks/);
  assert.doesNotMatch(html, /Captures to do/);
  assert.match(deskNeedsHead(NEEDS), /class="[^"]*mono[^"]*"[^>]*>4 things</);
  assert.match(html, /kit-btn--quiet[^>]*>(?:<span[^>]*>)?\+ Note</); // the footer is one quiet sm row
  for (const row of html.match(/<li[^>]*data-row[\s\S]*?<\/li>/g)) {
    assert.equal((row.match(/<button/g) || []).length, 1, row);
  }
  assert.match(html, /data-route="music"[^>]*data-section="pitching"[^>]*>(?:<span[^>]*>)?Review</);
});

test('the footer Journal door and + Goal are in the tile', async () => {
  const { deskNeedsRender } = await mods();
  const html = deskNeedsRender(NEEDS, { role: 'writer' });
  const note = /<button[^>]*data-journal-kind="note"[^>]*>/.exec(html);
  const task = /<button[^>]*data-journal-kind="task"[^>]*>/.exec(html);
  assert.ok(note && /data-action="journal-open-for"/.test(note[0]) && /data-journal-scope="artist"/.test(note[0]));
  assert.ok(task && /data-action="journal-open-for"/.test(task[0]));
  assert.match(html, /data-action="goal-create-open"/);
});

test('the owner’s goal title is a quote', async () => {
  const { deskNeedsRender } = await mods();
  assert.match(deskNeedsRender(withGoal('Hit 10k on Spotify')), /“Hit 10k on Spotify”/);
  assert.match(deskNeedsRender(withGoal('<b>x</b>')), /“&lt;b&gt;x&lt;\/b&gt;”/);
});

test('nothing waiting is one line and one action', async () => {
  const { deskNeedsRender } = await mods();
  const html = deskNeedsRender(EMPTY_NEEDS, { role: 'writer' });
  assert.match(html, /Nothing needs you right now\./);
  assert.equal(viewButtons(html).length, 1); // + Task
  assert.match(html, /data-journal-kind="task"/);
});

test('a reader gets the rows without the footer', async () => {
  const { deskNeedsRender } = await mods();
  const html = deskNeedsRender(NEEDS, { role: 'reader' });
  assert.match(html, /3 pitches waiting/);
  assert.doesNotMatch(html, /\+ Note|\+ Task|\+ Goal|goal-create-open|journal-open-for/);
  const empty = deskNeedsRender(EMPTY_NEEDS, { role: 'reader' });
  assert.match(empty, /Nothing needs you right now\./);
  assert.equal(viewButtons(empty).length, 0);
});

test('with one artist chosen the rows count that artist only', async () => {
  const { deskNeedsRender, needsRowsModel } = await mods();
  const rows = needsRowsModel(NEEDS, { artistId: 'b' });
  assert.deepEqual(rows.map((r) => r.key), ['tasks']);
  assert.match(deskNeedsRender(NEEDS, { role: 'writer', artistId: 'b' }), /1 open task(?!s)/);
});

test('the template is a single-instance desk tile', async () => {
  const { board } = await mods();
  const def = board.getWidget('desk-needs');
  assert.equal(def.title, 'Needs you');
  assert.deepEqual(def.sizes, ['1x1', '1x2', '2x2']);
  assert.equal(def.defaultSize, '1x2');
  assert.equal(def.multi, false);
  assert.equal(def.quiet, false);
  assert.equal(typeof def.headActions, 'function');
  assert.ok(board.visibleTpls().includes('desk-needs'));
});

test('no popover in the tile opens on hover', async () => {
  const { deskNeedsRender } = await mods();
  const html = deskNeedsRender(NEEDS, { role: 'writer' });
  for (const p of (html.match(/<[^>]*data-pop="[^"]*"[^>]*>/g) || [])) assert.match(p, /data-pop-press/, p);
});

test('a failed read for the chosen artist is a gap with words, never "nothing needs you"', async () => {
  const { deskNeedsRender } = await mods();
  const errors = [{ artistId: 'a', artistName: 'Juniper Vale', reason: 'read_failed' }];
  const html = deskNeedsRender(EMPTY_NEEDS, { role: 'writer', artistId: 'a', errors });
  assert.doesNotMatch(html, /Nothing needs you right now/);
  assert.match(html, /Couldn’t read what needs you for Juniper Vale\./);
  // another artist chosen, read fine: the empty line stands
  assert.match(deskNeedsRender(EMPTY_NEEDS, { role: 'writer', artistId: 'b', errors }), /Nothing needs you right now\./);
});

test('with All artists and one read failed, the rows read stay and the failed artist is named', async () => {
  const { deskNeedsRender } = await mods();
  const errors = [{ artistId: 'b', artistName: 'The <i>Lanterns</i>', reason: 'read_failed' }];
  const html = deskNeedsRender(NEEDS, { role: 'writer', artistId: null, errors });
  assert.match(html, /3 pitches waiting/);
  assert.match(html, /Couldn’t read what needs you for The &lt;i&gt;Lanterns&lt;\/i&gt;\./);
  const empty = deskNeedsRender(EMPTY_NEEDS, { role: 'writer', artistId: null, errors });
  assert.doesNotMatch(empty, /Nothing needs you right now/);
});

test('the desk tile hands the brief errors to Needs you', async () => {
  const { board } = await mods();
  const desk = await import(url('screens/today/desk-context.js'));
  desk.setDeskContext({ activeArtistId: 'a', collectRole: 'writer', brief: { needsYou: EMPTY_NEEDS, errors: [{ artistId: 'a', artistName: 'Juniper Vale' }] } });
  const html = board.getWidget('desk-needs').render({}, { size: '1x2' });
  assert.match(html, /Couldn’t read what needs you for Juniper Vale\./);
  desk.setDeskContext({ activeArtistId: null, brief: undefined });
});
