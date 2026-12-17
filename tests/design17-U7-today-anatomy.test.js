'use strict';
// design-17 U7 (rewritten for 1.9 Plan D Task 13) — Today's one pageHead; the brief band's
// KPI cards, Needs-you panel and change cards left for the desk tiles.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);
const css = fs.readFileSync(path.join(ROOT, 'styles', '22-today-brief.css'), 'utf8');

const masthead = { line: 'Week ending Wed Oct 7', endLabel: 'Week ending Wed Oct 7', ageText: '7 days ago', endsOnNote: 'Ends on the newest reading.',
  weeksDiffer: true, otherWeeksNote: 'Delia Marsh’s week ends Wed Oct 7', leadText: '2 unusual moves', lead: { unusual: 2, missing: 0, captures: 5, text: 'x' }, sinceLastSeen: null };
const vm = (over = {}) => ({
  masthead,
  missing: [],
  needsYou: { captureNext: [{ service: 'Spotify', key: 'a', action: { route: 'connections' } }], captureTotal: 5, pitchesWaiting: [], goalsOffPace: [], openTasks: [] },
  briefs: [{ artistId: 'max', artistName: 'Elias Thorne', brief: { ok: true, masthead: { ...masthead, endLabel: 'Week ending Fri Oct 9', ageText: '5 days ago' } } }],
  ...over,
});

test('the head is a pageHead: serif Today, day and week chips, ⓘ attached, actions top-right', async () => {
  const { todayHeadHTML } = await import(url('screens/today/brief-view.js'));
  const html = todayHeadHTML(vm(), { today: '2026-11-12' });
  assert.match(html, /<header class="pa-head">/);
  assert.match(html, /<h1 class="pa-title">Today<\/h1>/);
  assert.match(html, /pa-chip__v">Thu, Nov 12 · week 46/, 'the day chip is first');
  assert.ok(html.indexOf('Thu, Nov 12') < html.indexOf('Week ending Wed Oct 7'), 'the day chip leads the week chip');
  assert.match(html, /pa-chip__v">Week ending Wed Oct 7/);
  assert.match(html, /pa-meta__end/);
  assert.match(html, /pa-head__actions">[\s\S]*tb-present/);
  assert.ok(!/class="tb-week-sub"/.test(html), 'no loose grey sub-line');
  assert.ok(!/tb-statcard|tb-masthead/.test(html), 'no stat cards');
});

test('the head is workspace-wide: the combined week, whichever artist is active', async () => {
  const { todayHeadHTML } = await import(url('screens/today/brief-view.js'));
  const html = todayHeadHTML(vm(), { activeArtistId: 'max' });
  assert.match(html, /Wed Oct 7/);
  assert.ok(!/Fri Oct 9/.test(html));
});

test('dayWeekChip: ISO week, Central day given, no clock read', async () => {
  const { dayWeekChip } = await import(url('screens/today/brief-view.js'));
  assert.equal(dayWeekChip('2026-11-12'), 'Thu, Nov 12 · week 46');
  assert.equal(dayWeekChip('2026-01-01'), 'Thu, Jan 1 · week 1');
  assert.equal(dayWeekChip('2027-01-01'), 'Fri, Jan 1 · week 53');
  assert.equal(dayWeekChip('nope'), '');
  assert.equal(dayWeekChip('2026-02-30'), '');
  assert.equal(dayWeekChip(undefined), '');
});

test('the What\'s missing card draws only when the read model has lines', async () => {
  const b = await import(url('screens/today/brief-view.js'));
  assert.equal(b.missingBlockHTML(vm()), '');
  const html = b.missingBlockHTML(vm({ missing: [{ key: 'm', label: 'Spotify switched source', text: 'A source switch.', kind: 'source_switch', platform: 'spotify', artistName: 'Elias Thorne' }] }));
  assert.match(html, /class="tb-panel tb-missing"/);
  assert.match(html, /Spotify switched source/);
  assert.match(html, /tb-panel-count">1</);
});

test('CSS: the removed band\'s rules are gone; the missing card keeps the panel anatomy tokens', () => {
  assert.doesNotMatch(css, /\.tb-card|\.tb-changed|\.tb-needs|\.tb-statcard|\.tb-roster|\.tb-brief/);
  assert.match(css, /\.tb-panel \{[^}]*var\(--sf-raised\)[^}]*var\(--r-md\)/);
});
