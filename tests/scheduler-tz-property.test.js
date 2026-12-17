'use strict';

// Round 3 (third verifier pass): property test of the workspace-time-zone
// schedule arithmetic in electron/shared/scheduler.js and the period start in
// electron/shared/sweep-plan.js. For a spread of zones (west/east of UTC,
// half-hour and 45-minute offsets, northern and southern DST) and every hour
// of 2027-2028 (2028 is a leap year), with the schedule hour and weekday
// varied across the run:
//   · the next daily / weekly occurrence is strictly after now and no
//     occurrence lies between now and it;
//   · it lands on hour:00 local (or, where hour:00 does not exist that day,
//     on the instant the clocks jumped forward);
//   · consecutive occurrences are 1 / 7 local calendar days apart;
//   · periodStartMs is the latest occurrence at or before now.

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../electron/shared/scheduler');
const P = require('../electron/shared/sweep-plan');

const ZONES = [
  'America/Chicago', 'America/Los_Angeles', 'Asia/Tokyo', 'Pacific/Auckland', 'UTC',
  'Asia/Kolkata', // +5:30
  'Australia/Adelaide', // +9:30 / +10:30, southern-hemisphere DST
  'Asia/Kathmandu', // +5:45
  'Pacific/Chatham', // +12:45 / +13:45 with DST
  'America/Santiago', // southern-hemisphere DST
];
const DOWS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const FMT = new Map();
function wall(utcMs, tz) {
  let f = FMT.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); FMT.set(tz, f); }
  const o = {};
  for (const p of f.formatToParts(new Date(utcMs))) o[p.type] = p.value;
  const dayNum = Date.UTC(Number(o.year), Number(o.month) - 1, Number(o.day)) / 86400000;
  return { dayNum, hour: Number(o.hour) % 24, minute: Number(o.minute), dow: new Date(dayNum * 86400000).getUTCDay() };
}
const wallMs = (ms, tz) => { const w = wall(ms, tz); return (w.dayNum * 1440 + w.hour * 60 + w.minute) * 60000; };
const offsetAt = (ms, tz) => wallMs(Math.floor(ms / 60000) * 60000, tz) - Math.floor(ms / 60000) * 60000;
function assertOnGrid(ms, hour, tz, msg) {
  const w = wall(ms, tz);
  if (w.hour === hour && w.minute === 0) return w;
  // hour:00 does not exist that local day (clocks went forward over it): the
  // wall time moves forward by the gap, exactly like JS Date in the host zone.
  const target = (w.dayNum * 24 + hour) * 3600000;
  const before = offsetAt(ms - 4 * 3600000, tz);
  const after = offsetAt(ms + 4 * 3600000, tz);
  assert.ok(after > before, `${msg}: lands on ${w.hour}:${w.minute}, not ${hour}:00, and no gap`);
  assert.notEqual(wallMs(target - after, tz), target, `${msg}: ${hour}:00 exists but was not chosen`);
  assert.equal(ms, target - before, `${msg}: not moved forward by the gap`);
  return w;
}

for (const tz of ZONES) {
  test(`schedule arithmetic in ${tz}: next / spacing / period start, every hour of 2027-2028`, () => {
    const start = Date.UTC(2027, 0, 1, 0, 30);
    const end = Date.UTC(2029, 0, 1, 0, 30);
    let i = 0;
    let checked = 0;
    for (let now = start; now < end; now += 3600000, i++) {
      const hour = (i * 7) % 24;
      const dow = DOWS[Math.floor(i / 24) % 7];
      for (const cadence of ['daily', 'weekly']) {
        const span = cadence === 'daily' ? 1 : 7;
        const next = S.computeNextScheduledAtMsForCadence(new Date(now), cadence, hour, dow, tz);
        const msg = `${cadence} ${dow} ${hour}:00 now=${new Date(now).toISOString()}`;
        assert.ok(next > now, `${msg}: next ${new Date(next).toISOString()} is not after now`);
        const w = assertOnGrid(next, hour, tz, msg);
        if (cadence === 'weekly') assert.equal(w.dow, DOWS.indexOf(dow), `${msg}: wrong weekday`);
        const next2 = S.computeNextScheduledAtMsForCadence(new Date(next), cadence, hour, dow, tz);
        assert.equal(wall(next2, tz).dayNum - w.dayNum, span, `${msg}: consecutive occurrences not ${span} local day(s) apart`);
        const ps = P.periodStartMs({ nowMs: now, cadence, hour, dayOfWeek: dow, tz, computeNext: S.computeNextScheduledAtMsForCadence });
        assert.ok(ps <= now, `${msg}: period start after now`);
        assertOnGrid(ps, hour, tz, `${msg} period start`);
        assert.equal(S.computeNextScheduledAtMsForCadence(new Date(ps), cadence, hour, dow, tz), next, `${msg}: period start is not the latest occurrence at or before now`);
        checked += 1;
      }
    }
    assert.ok(checked >= 2 * 17544);
  });
}

test('named DST and calendar cases: gaps move forward, repeats take the first, month and year ends land on the right day', () => {
  const W = S.localWallClockToUtcMs;
  assert.equal(W(2027, 2, 14, 2, 'America/Chicago'), Date.UTC(2027, 2, 14, 8), 'Chicago 02:00 on spring-forward day → 03:00 CDT');
  assert.equal(W(2027, 10, 7, 1, 'America/Chicago'), Date.UTC(2027, 10, 7, 6), 'Chicago 01:00 on fall-back day → the first (CDT) one');
  assert.equal(W(2028, 3, 2, 2, 'Pacific/Auckland'), Date.UTC(2028, 3, 1, 13), 'Auckland 02:00 on DST end → the first (NZDT) one');
  assert.equal(W(2027, 8, 26, 2, 'Pacific/Auckland'), Date.UTC(2027, 8, 25, 14), 'Auckland 02:00 on DST start → 03:00 NZDT');
  assert.equal(W(2028, 1, 29, 9, 'Asia/Kolkata'), Date.UTC(2028, 1, 29, 3, 30), 'leap day');
  // The verifier's case: a daily sweep after 23:00 on Dec 31 and the next on Jan 1.
  const next = S.computeNextScheduledAtMsForCadence(new Date(Date.UTC(2027, 0, 1, 5, 30)), 'daily', 23, null, 'America/Chicago');
  assert.equal(next, Date.UTC(2027, 0, 2, 5), 'Dec 31 23:30 → Jan 1 23:00, not two days on');
  const wk = S.computeNextScheduledAtMsForCadence(new Date(Date.UTC(2026, 11, 31, 18)), 'weekly', 9, 'fri', 'Asia/Tokyo');
  assert.equal(wk, Date.UTC(2027, 0, 1, 0), 'Thu Dec 31 → Fri Jan 1 09:00 JST, not Dec 23');
});
