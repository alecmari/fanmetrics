'use strict';
// U15 (2026-09-24 optimize-16) — event markers: placement, collision-safe
// stacking, escaping, the release-detail wiring and the Journal plug-in point.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SOCIAL = path.resolve(__dirname, '..', 'renderer', 'social');
const imp = (f) => import('file://' + path.join(SOCIAL, f));

const xOfLinear = (iso) => {
  const t = Date.parse(iso + 'T00:00:00Z');
  const s = Date.parse('2026-06-01T00:00:00Z');
  const d = (t - s) / 86400000;
  return d < 0 || d > 30 ? null : 100 + d * 20; // 20 units per day
};

test('layoutEvents: far-apart markers stay on row 0; near ones stack upward', async () => {
  const { layoutEvents, EVT_MIN_GAP } = await imp('components/chart-events.js');
  assert.ok(EVT_MIN_GAP > 3);
  const far = layoutEvents([{ date: '2026-06-01', kind: 'post' }, { date: '2026-06-05', kind: 'note' }], xOfLinear);
  assert.deepEqual(far.placed.map((p) => p.row), [0, 0]);
  // 0.4 day apart = 8 units < min gap → second row. (x differs, so not one cluster)
  const near = layoutEvents([
    { date: '2026-06-02', kind: 'post' }, { date: '2026-06-02', at: '2026-06-02', kind: 'post' },
  ], (iso) => 200);
  assert.equal(near.placed.length, 1, 'the same spot is ONE glyph');
  assert.equal(near.placed[0].items.length, 2, '…that counts both');
  let n = 0;
  const stacked = layoutEvents(['a', 'b', 'c'].map((k, i) => ({ date: `2026-06-0${i + 1}`, kind: 'post' })), () => 100 + (n++) * 4);
  assert.deepEqual(stacked.placed.map((p) => p.row), [0, 1, 2]);
});

test('layoutEvents: past the last row a marker folds into the nearest glyph (count grows, nothing dropped)', async () => {
  const { layoutEvents } = await imp('components/chart-events.js');
  let n = 0;
  const evs = [1, 2, 3, 4].map((i) => ({ date: `2026-06-0${i}`, kind: 'note', label: 'n' + i }));
  const out = layoutEvents(evs, () => 100 + (n++) * 3.2); // four glyphs inside one min-gap
  const total = out.placed.reduce((a, p) => a + p.items.length, 0);
  assert.equal(total, 4, 'every event is still accounted for');
  assert.equal(out.placed.length, 3);
  assert.ok(out.placed.some((p) => p.items.length === 2), 'the fourth joined a glyph as a count');
  assert.ok(out.placed.every((p) => p.row <= 2));
});

test('layoutEvents: an undated or out-of-range event is never drawn at a clamped edge', async () => {
  const { layoutEvents } = await imp('components/chart-events.js');
  const out = layoutEvents([
    { date: '2026-06-03', kind: 'post' },
    { date: '2027-01-01', kind: 'post' },
    { date: 'a year ago', kind: 'pitch' },
  ], xOfLinear);
  assert.equal(out.placed.length, 1);
  assert.equal(out.offscreen, 1, 'out-of-range is counted');
});

test('eventMarkersSvg: labels are escaped; only real actions become controls', async () => {
  const { eventMarkersSvg } = await imp('components/chart-events.js');
  const { svg } = eventMarkersSvg({
    events: [
      { date: '2026-06-02', kind: 'post', label: '<img src=x onerror=alert(1)>' },
      { date: '2026-06-20', kind: 'pitch', label: 'Mood', href: 'https://example.com/p' },
      { date: '2026-06-25', kind: 'note', label: 'x', href: 'javascript:alert(1)' },
    ],
    xOf: xOfLinear,
    baselineY: 200,
  });
  assert.ok(!svg.includes('<img'), 'no raw markup from a label');
  assert.ok(svg.includes('&lt;img'));
  assert.equal((svg.match(/data-action="open-link"/g) || []).length, 1, 'only the http(s) href is a link');
  assert.ok(!svg.includes('javascript:'));
  assert.ok(!/\son[a-z]+=/i.test(svg.replace(/&lt;img[^"]*/g, '')), 'no inline handlers');
  assert.match(svg, /chart-evt--pitch is-actionable/);
});

test('lineChart: events land on their date and the out-of-window count is stamped', async () => {
  const { lineChart } = await imp('components/chart-lines.js');
  const svg = lineChart({
    series: [{ name: 'S', points: [1, 2, 3] }],
    dates: ['2026-06-01', '2026-06-08', '2026-06-15'],
    yMax: 4, yTicks: [0, 4],
    width: 760, padL: 54, padR: 24,
    events: [{ date: '2026-06-08', kind: 'pitch', label: 'A' }, { date: '2026-09-01', kind: 'note', label: 'B' }],
  });
  const plotW = 760 - 54 - 24;
  const x = (54 + plotW / 2).toFixed(1);
  assert.match(svg, new RegExp(`class="chart-evt-tick" x1="${x.replace('.', '\\.')}"`));
  assert.match(svg, /data-evt-offscreen="1"/);
  // `markers` as an array is the same thing (the brief's spelling), sample beads kept.
  const alias = lineChart({
    series: [{ name: 'S', points: [1, 2, 3] }],
    dates: ['2026-06-01', '2026-06-08', '2026-06-15'],
    yMax: 4, yTicks: [0, 4],
    markers: [{ date: '2026-06-08', kind: 'post', label: 'A' }],
  });
  assert.match(alias, /chart-evt--post/);
  // No date axis → nothing to place against → nothing drawn.
  const none = lineChart({ series: [{ name: 'S', points: [1, 2] }], yMax: 3, yTicks: [0, 3], events: [{ date: '2026-06-01', kind: 'post' }] });
  assert.ok(!none.includes('chart-evt-glyph'));
});

test('eventCardHtml: the hover card re-escapes decoded attribute text', async () => {
  const { eventCardHtml } = await imp('components/chart-tooltip.js');
  const html = eventCardHtml('Jun 2, 2026', 'Post\t<b>hi</b>\nNote\tsecond', 'var(--chart-2)');
  assert.ok(html.includes('&lt;b&gt;hi&lt;/b&gt;'));
  assert.equal((html.match(/class="ct-row ct-evt"/g) || []).length, 2);
});

test('release detail: accepted pitches become dated markers — duplicates and undated rows handled', async () => {
  const { buildReleaseEvents, parseMarkerDay } = await imp('screens/music/release-detail.js');
  assert.equal(parseMarkerDay('Oct 06, 2025'), '2025-10-06');
  assert.equal(parseMarkerDay('2026-06-22T12:00:00Z'), '2026-06-22');
  assert.equal(parseMarkerDay('4 months ago'), null, 'relative text is not a day');
  assert.equal(parseMarkerDay('Feb 31, 2025'), null);
  const { events, undated } = buildReleaseEvents({
    placements: [
      { statusLabel: 'accepted', dateResolved: 'Oct 08, 2025', playlistName: 'Mood : Love', curatorName: 'Ann' },
      { statusLabel: 'accepted', dateResolved: 'Oct 08, 2025', playlistName: 'Mood : Love', curatorName: 'Ann' },
      { statusLabel: 'accepted', dateResolved: 'a year ago', playlistName: 'Old' },
      { statusLabel: 'declined', dateResolved: '2025-10-01', playlistName: 'No' },
    ],
    attribution: { linkedPosts: [{ snippet: 'teaser', publishedAt: '2025-10-02T18:00:00Z' }, { snippet: 'no date' }] },
  });
  assert.equal(undated, 1);
  assert.deepEqual(events.map((e) => [e.date, e.kind]), [['2025-10-02', 'post'], ['2025-10-08', 'pitch']]);
  assert.equal(events[1].at, '2025-10-06', 'pinned onto its week (Monday) on the weekly chart');
  assert.equal(events[1].label, 'Mood : Love · Ann');
});

test('journal plug-in: nothing primed reads as NOT READ (null), never as "no notes"', async () => {
  const src = await imp('components/chart-marker-sources.js');
  src.setJournalMarkerSource(null);
  assert.equal(src.peekJournalMarkers('acc', null, null), null);
  assert.deepEqual(await src.journalMarkers('acc', '2026-01-01', '2026-02-01'), []);
  src.setJournalMarkerSource(async (acc, from, to) => ({ notes: [
    { date: '2026-01-10', title: 'Radio spot' },
    { createdAt: '2026-01-20T09:00:00Z', body: 'Tour  announced\nnext week' },
    { title: 'undated' },
  ] }));
  assert.equal(src.peekJournalMarkers('acc'), null, 'injected but not primed yet');
  const primed = await src.primeJournalMarkers('acc', '2026-01-01', '2026-02-01');
  assert.deepEqual(primed.map((m) => [m.date, m.kind]), [['2026-01-10', 'note'], ['2026-01-20', 'note']]);
  assert.equal(primed[1].label, 'Tour announced next week');
  assert.equal(src.peekJournalMarkers('acc', '2026-01-15', '2026-02-01').length, 1);
  assert.equal(src.peekJournalMarkers('acc', '2025-12-01', null), null, 'a window wider than primed is not claimed');
  const { events } = (await imp('screens/music/release-detail.js')).buildReleaseEvents({ placements: [] }, { accountId: 'acc' });
  assert.equal(events.filter((e) => e.kind === 'note').length, 2, 'release detail reads the primed notes');
  src.setJournalMarkerSource(async () => { throw new Error('boom'); });
  assert.deepEqual(await src.journalMarkers('acc', null, null), [], 'a failed read draws nothing');
  src.setJournalMarkerSource(null);
});
