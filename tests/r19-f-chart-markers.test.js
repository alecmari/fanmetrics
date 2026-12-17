'use strict';

// 1.9 Plan F, Task 6 (P6): pin the existing events:chart-markers channel the
// time charts will draw shows and press from. No product code: if a test here
// fails, the channel changed and Part 2's P6 line must change with it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./fixtures/v17-ipc-calendar-harness');

const OCT = { from: '2026-10-01', to: '2026-10-31' };

const ev = (accountId, type, title, day, extra = {}) => ({
  accountId, type, title, tz: 'America/Chicago', allDay: true, startDay: day, ...extra,
});

async function octoberWorld() {
  const h = harness();
  const { EVENTS } = h.CHANNELS;
  const make = async (input) => {
    const out = await h.invoke(EVENTS.CREATE, input);
    assert.equal(out.ok, true, JSON.stringify(out));
    return out.event.id;
  };
  await make(ev('acc-mel', 'show', 'Elias at Knuckleheads', '2026-10-18', { venue: 'Knuckleheads', city: 'Kansas City' }));
  await make(ev('acc-mel', 'press', 'Radio interview', '2026-10-20'));
  await make(ev(null, 'campaign', 'Label campaign', '2026-10-19'));
  await make(ev('acc-delia', 'show', 'Delia at the Bottleneck', '2026-10-18', { venue: 'The Bottleneck', city: 'Lawrence' }));
  await make(ev('acc-mel', 'other', 'Flight to Denver', '2026-10-18', { layer: 'travel' }));
  const gone = await make(ev('acc-mel', 'show', 'Elias at recordBar', '2026-10-21', { venue: 'recordBar', city: 'Kansas City' }));
  const hid = await h.invoke(EVENTS.HIDE, { id: gone });
  assert.notEqual(hid.ok, false, JSON.stringify(hid));
  const call = (ch, payload) => h.invoke(ch === 'events:chart-markers' ? EVENTS.CHART_MARKERS : ch, payload);
  return { h, call, make };
}

test('shows and press come back with their type, for one artist and for all artists', async () => {
  // acc-mel: a show 2026-10-18 and a press day 2026-10-20; all artists: a campaign 2026-10-19;
  // acc-delia: a show 2026-10-18; a travel-layer event 2026-10-18; a deleted show 2026-10-21.
  const { call } = await octoberWorld();
  const r = await call('events:chart-markers', { accountId: 'acc-mel', ...OCT });
  assert.equal(r.available, true);
  assert.deepEqual(r.markers.map((m) => [m.day, m.type]), [['2026-10-18', 'show'], ['2026-10-19', 'campaign'], ['2026-10-20', 'press']]);
});

test('a marker that began before the chart is pinned to its first day', async () => {
  const { call, make } = await octoberWorld();
  // A press run from Oct 17 to Oct 21 began before a chart that starts Oct 19.
  await make(ev('acc-mel', 'press', 'Press week', '2026-10-17', { endDay: '2026-10-21' }));
  const r = await call('events:chart-markers', { accountId: 'acc-mel', from: '2026-10-19', to: '2026-10-31' });
  assert.ok(r.markers.every((m) => m.day >= '2026-10-19'));
  const week = r.markers.find((m) => m.label.includes('Press week'));
  assert.ok(week, 'the run that began before the chart is still drawn');
  assert.equal(week.day, '2026-10-19');
});
