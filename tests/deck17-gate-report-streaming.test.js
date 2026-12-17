'use strict';
// deck-17 gate: the weekly report prints the REAL numbers-17 streaming slide shapes
// (stream-total segments, stream-cumulative plot, stream-weekly-spike hero/weeks,
// stream-songs rows) — never an empty page or "[object Object]".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

test('report meeting pages render real stream-* slides', async () => {
  const Doc = await import('file://' + path.resolve(__dirname, '..', 'renderer/social/screens/explore/report/document.js'));
  const seg = (platform, name, gain) => ({ platform, name, included: true, gain, valueText: '+' + gain, spanText: '7 days', throughText: 'through Oct 5', lifetimeText: '1,000' });
  const deck = { ok: true, slides: [
    { kind: 'stream-total', headline: 'Streams gained', hero: { valueText: '+30' }, combined: { valueText: '+30', perWeekText: '+30 per 7 days' }, lifetime: { valueText: '2,000' },
      segments: [seg('spotify', 'Spotify', 20), seg('applemusic', 'Apple Music', 10)], coverage: { text: 'All 2 services', dots: [] }, spotifyCheck: { valueText: '19' } },
    { kind: 'stream-cumulative', headline: 'Lifetime streams', hero: { valueText: '2,000', label: 'on Oct 4' }, end: { dateText: 'Oct 4' },
      plot: { rangeText: 'Sep 12–Oct 4', total: [{ x: 0, y: 0.1 }, { x: 0.5, y: 0.5 }, { x: 1, y: 0.9 }] }, coverage: { text: '2 of 2 services in the total', dots: [] }, axisNote: 'axis starts at 1,000' },
    { kind: 'stream-weekly-spike', headline: 'Weekly streams', stateText: 'Usual week', hero: { ratioText: '1.0×', unitText: 'a usual week', gainText: '+30', weekText: 'Sep 28–Oct 5', label: 'per 7 days' },
      weeks: [{ heightPct: 50, label: 'a' }, { heightPct: 60, label: 'b', current: true }], usual: { medianPct: 55, medianText: '28', weeksUsed: 2 }, coverage: { text: 'All 2 services read' } },
    { kind: 'stream-songs', headline: 'Songs against their own baseline', weekText: 'Week to Oct 5', rows: [{ title: 'Song A', valueText: '+10', barPct: 100, chip: { text: '1.2× its usual' } }], shown: 1, of: 1 },
  ] };
  const out = Doc.renderMeetingPages({ ok: true, deck }, { preset: 'weekly' });
  const html = Array.isArray(out) ? out.join('') : String(out);
  assert.doesNotMatch(html, /\[object Object\]|undefined|NaN/);
  for (const t of ['Spotify', 'Apple Music', '+30 per 7 days', 'on Oct 4', '1.0×', 'Usual week', 'Song A', '1.2× its usual']) assert.ok(html.includes(t), 'prints ' + t);
});
