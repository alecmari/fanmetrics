'use strict';

// tests/r19-d-shared-chart-markers.test.js — 1.9 Plan D, Group 0, Task 6
// (P6): calendar events (shows, press, radio/TV/sync) as neutral diamonds on
// the time charts, fed from the existing events:chart-markers channel through
// prime (async) and peek (sync). The marker's day is main's Central day,
// passed through untouched; the label is main's, with no app words added.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const ANSWER = { available: true, markers: [
  { day: '2026-10-18', label: 'Oct 18 · Knuckleheads show', eventId: 'ev-1', type: 'show' },
  { day: '2026-10-19', label: 'Oct 19 · Label campaign', eventId: 'ev-2', type: 'campaign' },
] };

let answer = ANSWER;
const calls = [];
globalThis.window = globalThis.window || {};
globalThis.window.api = { v2: { events: { chartMarkers: async (payload) => { calls.push(payload); return answer; } } } };

const lvl = (id, points) => ({ id, label: 'Elias', noun: 'followers', platform: 'instagram', metricKind: 'level', points });
const SERIES_OCT = lvl('oct', ['01', '08', '15', '22', '29'].map((d, i) => ({ t: `2026-10-${d}`, v: 100 + i * 10 })));
const SERIES_FROM_OCT_5 = lvl('oct5', ['05', '12', '19', '26'].map((d, i) => ({ t: `2026-10-${d}`, v: 100 + i * 10 })));
const SERIES_NOV = lvl('nov', [1, 2, 3, 4, 5, 6, 7, 8].map((d) => ({ t: `2026-11-0${d}`, v: 200 + d })));
const OCT_DAYS = ['2026-10-01', '2026-10-08', '2026-10-15', '2026-10-22', '2026-10-29'];
const SERIES_LINE = [{ name: 'S', points: [100, 110, 120, 130, 140] }];
const WEEKLY_DAYS = ['09-07', '09-14', '09-21', '09-28', '10-05', '10-12', '10-19', '10-26', '11-02', '11-09', '11-16'];
const WEEKLY_POINTS = WEEKLY_DAYS.map((d, i) => ({ date: '2026-' + d, value: 1000 + i * 12 + (i % 3) * 4, source: null }));
const NOW = '2026-11-17T12:00:00Z';

const diamondX = (svg) => {
  const m = /<path class="chart-evt-glyph" d="M([\d.]+) /.exec(svg);
  assert.ok(m, 'a diamond is drawn');
  return Number(m[1]);
};

let MS; let CK; let CE; let CL; let US; let CM;
test.before(async () => {
  MS = await import(url('components', 'chart-marker-sources.js'));
  CK = await import(url('components', 'chart-kernel.js'));
  CE = await import(url('components', 'chart-events.js'));
  CL = await import(url('components', 'chart-lines.js'));
  US = await import(url('adapters', '_shared', 'usual.js'));
  CM = await import(url('adapters', '_shared', 'calendar-markers.js'));
});

test('prime asks once for the window; peek gives show and press as diamonds, labels untouched', async () => {
  await MS.primeCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31');
  assert.deepEqual(calls, [{ accountId: 'acc-mel', from: '2026-10-01', to: '2026-10-31' }]);
  assert.deepEqual(MS.peekCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31'),
    [{ date: '2026-10-18', kind: 'calendar', label: 'Oct 18 · Knuckleheads show', data: { 'event-id': 'ev-1' } }]);
  assert.deepEqual(MS.peekCalendarMarkers('acc-mel', '2026-10-15', '2026-10-20', { types: ['campaign'] }).map((m) => m.label), ['Oct 19 · Label campaign']);
  assert.deepEqual(CM.CALENDAR_MARKER_TYPES, ['show', 'press', 'radio_tv_sync']);
});

test('not read is null, never none; no events table is none', async () => {
  answer = { ok: false, error: 'Pick a shorter range.', code: 'E_INVALID' };
  await MS.primeCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31');
  assert.equal(MS.peekCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31'), null);
  assert.equal(MS.peekCalendarMarkers('acc-mel', '2026-09-01', '2026-10-31'), null); // window not primed
  answer = { available: false, markers: [] }; MS.forgetCalendarMarkers();
  await MS.primeCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31');
  assert.deepEqual(MS.peekCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31'), []);
  assert.ok(MS.markersFor({ accountId: 'acc-delia' }, {}, { from: '2026-10-01', to: '2026-10-31' }).unread.includes('events'));
  answer = ANSWER; MS.forgetCalendarMarkers();
  await MS.primeCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31');
});

test('the adapter never rejects: a missing bridge or a thrown read is null (not read)', async () => {
  const saved = globalThis.window.api;
  globalThis.window.api = {};
  assert.equal(await CM.loadCalendarMarkers({ accountId: 'acc-mel', from: '2026-10-01', to: '2026-10-31' }), null);
  globalThis.window.api = { v2: { events: { chartMarkers: async () => { throw new Error('boom'); } } } };
  assert.equal(await CM.loadCalendarMarkers({ accountId: 'acc-mel', from: '2026-10-01', to: '2026-10-31' }), null);
  globalThis.window.api = { v2: { events: { chartMarkers: async () => ({ available: false, markers: [] }) } } };
  assert.deepEqual(await CM.loadCalendarMarkers({ accountId: 'acc-mel', from: '2026-10-01', to: '2026-10-31' }), []);
  globalThis.window.api = saved;
});

test('an event with no usable day draws no marker', async () => {
  answer = { available: true, markers: [{ day: null, label: 'No day', eventId: 'ev-x', type: 'show' }, { day: 'soon', label: 'Soon', eventId: 'ev-y', type: 'show' }, ANSWER.markers[0]] };
  MS.forgetCalendarMarkers();
  await MS.primeCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31');
  assert.deepEqual(MS.peekCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31').map((m) => m.label), ['Oct 18 · Knuckleheads show']);
  answer = ANSWER; MS.forgetCalendarMarkers();
  await MS.primeCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31');
});

test('markersFor merges the events feed: undefined peeks, an array is used as given, null is unread', () => {
  const peeked = MS.markersFor({ accountId: 'acc-mel' }, {}, { from: '2026-10-01', to: '2026-10-31' });
  assert.ok(!peeked.unread.includes('events'));
  assert.deepEqual(peeked.markers.filter((m) => m.kind === 'calendar').map((m) => m.label), ['Oct 18 · Knuckleheads show']);
  const given = MS.markersFor({ accountId: 'acc-mel' }, { events: [{ date: '2026-10-20', kind: 'calendar', label: 'Oct 20 · Radio' }] }, { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(given.markers.filter((m) => m.kind === 'calendar').map((m) => m.label), ['Oct 20 · Radio']);
  assert.ok(MS.markersFor({ accountId: 'acc-mel' }, { events: null }, {}).unread.includes('events'));
});

test('a kernel chart draws the diamond with the label as main wrote it', () => {
  const svg = CK.renderChart(SERIES_OCT, { now: NOW, window: { from: '2026-10-01', to: '2026-10-31' }, markers: MS.peekCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31') });
  assert.match(svg, /class="chart-evt chart-evt--calendar"/);
  assert.match(svg, /data-evt-items="Event&#9;Oct 18 · Knuckleheads show"|data-evt-items="Event\tOct 18 · Knuckleheads show"/);
  assert.match(svg, /<path class="chart-evt-glyph" d="M[\d.]+ [\d.]+ L[\d.]+ [\d.]+ L[\d.]+ [\d.]+ L[\d.]+ [\d.]+ Z"/);
});

test('no events: no layer and no key row; an event before the first capture is not drawn', () => {
  assert.doesNotMatch(CK.renderChart(SERIES_OCT, { now: NOW, window: { from: '2026-10-01', to: '2026-10-31' }, markers: [] }), /chart-evts|>Event</);
  const early = [{ date: '2026-10-02', kind: 'calendar', label: 'Oct 2 · Early show' }];
  assert.doesNotMatch(CK.renderChart(SERIES_FROM_OCT_5, { now: NOW, window: { from: '2026-10-01', to: '2026-10-31' }, markers: early }), /chart-evt--calendar/);
});

test('the app adds no words of its own to a marker', () => {
  assert.equal(US.causalVerbIn(CE.EVENT_KINDS.calendar.label), null);
  assert.deepEqual({ ...CE.EVENT_KINDS.calendar }, { label: 'Event', shape: 'diamond', color: 'var(--text-2)' });
  assert.equal(CE.EVENT_KINDS.pitch.color, 'var(--good)', 'pitch accepted keeps its green diamond');
});

test('a line chart takes the same markers through events', () => {
  assert.match(CL.lineChart({ series: SERIES_LINE, dates: OCT_DAYS, yMax: 150, yTicks: [0, 150], events: MS.peekCalendarMarkers('acc-mel', '2026-10-01', '2026-10-31') }), /chart-evt--calendar/);
});

test('the per-week bars draw the same diamonds; with no markers the chart is unchanged', () => {
  const m = CK.weeklyChange(WEEKLY_POINTS, { platform: 'instagram', noun: 'followers', window: { from: '2026-09-07', to: '2026-11-16' } });
  assert.equal(m.ok, true);
  const plain = CK.renderWeeklyBars(m, { width: 640, height: 160 });
  assert.equal(CK.renderWeeklyBars(m, { width: 640, height: 160, markers: [] }), plain);
  assert.doesNotMatch(plain, /chart-evt|Diamonds/);
  const withShow = CK.renderWeeklyBars(m, { width: 640, height: 160, markers: [{ date: '2026-10-18', kind: 'calendar', label: 'Oct 18 · Knuckleheads show' }] });
  assert.match(withShow, /class="chart-evt chart-evt--calendar"/);
  assert.match(withShow, /Diamonds: events from the calendar/);
  assert.match(withShow, /<desc>[^<]*Oct 18 · Knuckleheads show/);
  // S6-F I2 (controller ruling, amends the plan's "before hits"): the
  // diamonds are drawn after the bars AND after the bars' hit rects, so a
  // diamond can be hovered and shows its own card.
  const svgPart = withShow.slice(withShow.indexOf('<svg'), withShow.indexOf('</svg>'));
  assert.ok(svgPart.indexOf('chart-evts') > svgPart.lastIndexOf('ck-wk__bar'));
  assert.ok(svgPart.indexOf('chart-evts') > svgPart.lastIndexOf('class="chart-hit"'), 'the diamonds sit above the hit rects');
  // No bar hit rect is drawn after (so on top of) the diamond's own hit area.
  const evtHit = /<rect class="chart-evt-hit" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svgPart);
  assert.ok(evtHit, 'the diamond has a hit area');
  const after = svgPart.slice(svgPart.indexOf('class="chart-evt-hit"'));
  assert.doesNotMatch(after, /class="chart-hit"/, 'no bar hit rect covers the diamond');
  assert.doesNotMatch(CK.renderWeeklyBars(m, { width: 640, height: 160, markers: [{ date: '2026-06-01', kind: 'calendar', label: 'Jun 1 · Old show' }] }), /chart-evt--calendar|Diamonds/);
});

test('the weekly bars draw a marker in a no-capture week: the event happened, only the reading is missing', () => {
  const holed = WEEKLY_POINTS.filter((p) => p.date !== '2026-10-12' && p.date !== '2026-10-19');
  const m = CK.weeklyChange(holed, { platform: 'instagram', noun: 'followers', window: { from: '2026-09-07', to: '2026-11-16' } });
  assert.ok(m.bars.some((b) => b.state === 'gap'));
  const html = CK.renderWeeklyBars(m, { width: 640, height: 160, markers: [{ date: '2026-10-14', kind: 'calendar', label: 'Oct 14 · Gap show' }] });
  assert.match(html, /chart-evt--calendar/);
});

test('marker days are Central days: an event at 23:30 Central sits on that day, not the UTC next day', async () => {
  // Main stored central_day 2026-11-04 for starts_at 2026-11-05T05:30:00.000Z (23:30 CST, Nov 4).
  answer = { available: true, markers: [{ day: '2026-11-04', label: 'Nov 4 · Late set', eventId: 'ev-late', type: 'show' }] };
  MS.forgetCalendarMarkers(); await MS.primeCalendarMarkers('acc-mel', '2026-11-01', '2026-11-08');
  const [mk] = MS.peekCalendarMarkers('acc-mel', '2026-11-01', '2026-11-08');
  assert.equal(mk.date, '2026-11-04');
  assert.deepEqual(MS.peekCalendarMarkers('acc-mel', '2026-11-05', '2026-11-08'), [], 'a Nov 5 window does not hold it');
  // On a chart, the diamond's x is Nov 4's x, which is left of Nov 5's.
  const xNov4 = diamondX(CK.renderChart(SERIES_NOV, { now: NOW, window: { from: '2026-11-01', to: '2026-11-08' }, markers: [mk] }));
  const xNov5 = diamondX(CK.renderChart(SERIES_NOV, { now: NOW, window: { from: '2026-11-01', to: '2026-11-08' }, markers: [{ ...mk, date: '2026-11-05' }] }));
  assert.ok(xNov4 < xNov5);
});

test('a marker label is escaped on the chart', () => {
  const svg = CK.renderChart(SERIES_OCT, { now: NOW, window: { from: '2026-10-01', to: '2026-10-31' }, markers: [{ date: '2026-10-18', kind: 'calendar', label: 'Oct 18 · <img src=x onerror=1>' }] });
  assert.doesNotMatch(svg, /<img/);
});
