'use strict';

// opt-w0b-u10-feeds-and-inspect.test.js — the pieces around the chart kernel
// (optimize-16 w0b u10, 2026-09-25): the one marker feed per artist
// (markersFor), the one window vocabulary (resolveScope), the Lens and tooltip
// reading the kernel's point record, and the flipped sparkline default.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const load = (rel) => import('file://' + path.join(ROOT, rel));

// ── markersFor ───────────────────────────────────────────────────────────────

test('markersFor: accepted pitches on their resolved date only; free-text dates dropped and counted', async () => {
  const { markersFor } = await load('components/chart-marker-sources.js');
  const r = markersFor({ accountId: 'a' }, {
    releases: [{ release_date: '2026-05-08T00:00:00Z', title: 'September (feat. Ava Lindqvist)' }, { release_date: null, title: 'Undated' }],
    // Real clone rows: date_resolved sometimes holds "Oct 06, 2025" or "a year ago".
    pitches: [
      { status: 'accepted', date_resolved: '2026-06-22', playlist_name: 'Indie Pop Discovery', track_title: 'Middle of Nowhere' },
      { status: 'accepted', date_resolved: '2026-06-22', playlist_name: 'Indie Pop Discovery', track_title: 'Middle of Nowhere' },
      { status: 'accepted', date_resolved: 'Oct 06, 2025' },
      { status: 'accepted', date_resolved: 'a year ago' },
      { status: 'pending', date_resolved: '2026-06-23', playlist_name: 'P' },
      { status: 'rejected', date_resolved: '2026-06-24', playlist_name: 'R' },
    ],
    playlists: [{ first_seen: '2026-07-02', name: 'Folk and Funk Rock' }],
    milestones: [],
    notes: [{ created_at: '2026-07-10T12:00:00Z', body: 'Radio interview   aired' }],
    trackingStart: { date: '2026-06-01', label: 'Tracking started' },
    events: [],   // 1.9 Plan D Task 6: the calendar feed, read and empty
  }, { from: '2026-05-01', to: '2026-09-30' });
  assert.deepStrictEqual(r.markers.map((m) => [m.date, m.kind]), [
    ['2026-05-08', 'release'], ['2026-06-01', 'tracking'], ['2026-06-22', 'pitch'],
    ['2026-07-02', 'playlist-seen'], ['2026-07-10', 'note'],
  ]);
  assert.strictEqual(r.markers.find((m) => m.kind === 'pitch').label, 'Middle of Nowhere · Indie Pop Discovery');
  assert.strictEqual(r.markers.find((m) => m.kind === 'note').label, 'Radio interview aired');
  // 2026-09-25 optimize-16 w0b (u10 fix round): "Oct 06, 2025" is a written
  // calendar date, now read through the format kernel (it falls outside this
  // window, so it is not drawn here); only "a year ago" is dropped.
  assert.strictEqual(r.dropped.pitches, 1);
  assert.strictEqual(r.dropped.releases, 1);
  assert.deepStrictEqual(r.unread, []);
});

test('markersFor (fix round): written "Mon DD, YYYY" accepted-pitch dates land on their real day; relative text never does', async () => {
  const { markersFor } = await load('components/chart-marker-sources.js');
  // Real clone rows (pitch_submissions.date_resolved): 12 of Elias's accepted
  // pitches are stored as "Oct 03, 2025" / "Oct 06, 2025".
  const r = markersFor({}, {
    releases: [], playlists: [], milestones: [], notes: [], trackingStart: '2025-01-01',
    pitches: [
      { status: 'accepted', date_resolved: 'Oct 03, 2025', playlist_name: 'A' },
      { status: 'accepted', date_resolved: 'Oct 06, 2025', playlist_name: 'B' },
      { status: 'accepted', date_resolved: 'October 7, 2025', playlist_name: 'C' },
      { status: 'accepted', date_resolved: 'Sept 9, 2025', playlist_name: 'D' },
      { status: 'accepted', date_resolved: 'Feb 30, 2026', playlist_name: 'bad day' },
      { status: 'accepted', date_resolved: '10/06/2025', playlist_name: 'ambiguous' },
      { status: 'accepted', date_resolved: '4 months ago', playlist_name: 'relative' },
      { status: 'accepted', date_resolved: 'Ju 9, 2025', playlist_name: 'too short' },
    ],
  });
  assert.deepStrictEqual(r.markers.filter((m) => m.kind === 'pitch').map((m) => [m.date, m.label]), [
    ['2025-09-09', 'D'], ['2025-10-03', 'A'], ['2025-10-06', 'B'], ['2025-10-07', 'C'],
  ]);
  assert.strictEqual(r.dropped.pitches, 4, 'invalid, numeric, relative and 2-letter forms are dropped and counted');
});

test('markersFor (fix round): an instant lands on its Central day, the same day the kernel files a reading at that instant', async () => {
  const { markersFor, notesToMarkers } = await load('components/chart-marker-sources.js');
  const k = await load('components/chart-kernel.js');
  const at = '2026-09-20T03:00:00Z';                   // Sep 19, 10 PM Central
  const r = markersFor({}, { releases: [], pitches: [], playlists: [], milestones: [], trackingStart: '2026-01-01', notes: [{ created_at: at, body: 'n' }] });
  const note = r.markers.find((m) => m.kind === 'note');
  assert.strictEqual(note.date, '2026-09-19');
  assert.strictEqual(note.date, k.isoOfDay(k.dayNum(at)), 'marker day === kernel reading day');
  assert.strictEqual(notesToMarkers([{ createdAt: at, text: 'x' }])[0].date, '2026-09-19');
  // A stored bare day (UTC midnight) stays the day it names.
  assert.strictEqual(notesToMarkers([{ createdAt: '2026-09-20T00:00:00Z', text: 'y' }])[0].date, '2026-09-20');
});

test('markersFor: a feed that was not read is listed as unread, never drawn as "none"', async () => {
  const { markersFor, setJournalMarkerSource } = await load('components/chart-marker-sources.js');
  setJournalMarkerSource(null);
  const r = markersFor({ accountId: 'a' }, { releases: [], pitches: null });
  // 1.9 Plan D Task 6: the calendar feed (events), never primed here, is unread too.
  assert.deepStrictEqual(r.unread.sort(), ['events', 'milestones', 'notes', 'pitches', 'playlists', 'trackingStart']);
  assert.deepStrictEqual(r.markers, []);
});

test('markersFor: notes default to the primed Journal window', async () => {
  const m = await load('components/chart-marker-sources.js');
  m.setJournalMarkerSource(async () => [{ date: '2026-08-02', body: 'Pitch sent' }]);
  await m.primeJournalMarkers('acct', '2026-06-01', '2026-09-30');
  const r = m.markersFor({ accountId: 'acct' }, { releases: [], pitches: [], playlists: [], milestones: [], trackingStart: null }, { from: '2026-07-01', to: '2026-09-01' });
  assert.deepStrictEqual(r.markers, [{ date: '2026-08-02', kind: 'note', label: 'Pitch sent' }]);
  m.setJournalMarkerSource(null);
});

test('the tracking-start kind has a label and shape (never colour alone)', async () => {
  const { eventKind } = await load('components/chart-events.js');
  assert.strictEqual(eventKind('tracking').label, 'Tracking started');
  assert.strictEqual(eventKind('tracking').shape, 'bar');
});

// ── resolveScope ─────────────────────────────────────────────────────────────

test('resolveScope: one vocabulary, anchored on the dataset date, never the wall clock', async () => {
  const { resolveScope, SCOPES } = await load('components/time-scope.js');
  assert.deepStrictEqual(SCOPES.map((s) => s.key), ['4w', '12w', '26w', '52w', 'all']);
  assert.deepStrictEqual(resolveScope('12w', { anchor: '2026-09-21' }), { key: '12w', label: '12 weeks', from: '2026-06-29', to: '2026-09-21', days: 84 });
  assert.strictEqual(resolveScope('12w', {}), null, 'no anchor → no window');
  assert.strictEqual(resolveScope('90d', { anchor: '2026-09-21' }), null);
  assert.deepStrictEqual(resolveScope('all', { anchor: '2026-09-21', first: '2025-04-11' }).from, '2025-04-11');
  assert.strictEqual(resolveScope('all', { anchor: '2026-09-21' }), null);
});

// ── Lens + tooltip read the point record ─────────────────────────────────────

function fakeHit(attrs) {
  return { getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null) };
}

test('Lens: change and "vs usual" come from the kernel record when the caller passes none', async () => {
  const lens = await load('components/lens.js');
  const rec = JSON.stringify({ i: '2026-09-21', d: 'Sep 21', v: '346,019', c: '−269 (−0.1%) since Sep 14', u: 'A usual week is about +18', x: null, s: null, k: 0 });
  const hit = fakeHit({ 'data-cv': '346,019', 'data-cl': 'Sep 21', 'data-cs': '@themrsynthman', 'data-pr': rec });
  const ctx = {};
  lens.openLensFromHit(ctx, hit, null);
  assert.strictEqual(ctx.lens.vsTypical, 'A usual week is about +18');
  assert.strictEqual(ctx.lens.record.changeText, '−269 (−0.1%) since Sep 14');
  const html = lens.lensHtml(ctx);
  assert.ok(html.includes('Change'));
  assert.ok(html.includes('−269 (−0.1%) since Sep 14'));
  assert.ok(html.includes('A usual week is about +18'));
  // A caller's explicit extra still wins.
  const ctx2 = {};
  lens.openLensFromHit(ctx2, hit, null, { vsTypical: 'explicit' });
  assert.strictEqual(ctx2.lens.vsTypical, 'explicit');
});

test('Lens: a legacy hit without a record renders exactly as before (no record rows)', async () => {
  const lens = await load('components/lens.js');
  const ctx = {};
  lens.openLensFromHit(ctx, fakeHit({ 'data-cv': '5', 'data-cl': 'Sep 1', 'data-cs': 'S' }), null, { delta: 3 });
  assert.strictEqual(ctx.lens.record, null);
  const html = lens.lensHtml(ctx);
  assert.ok(html.includes('Δ'));
  assert.ok(!html.includes('How exact'));
});

test('Lens: the record rows are escaped', async () => {
  const lens = await load('components/lens.js');
  const rec = JSON.stringify({ i: '2026-09-21', d: 'Sep 21', v: '1', c: '<img src=x>', u: null, x: '<b>', s: '<i>', k: 0 });
  const ctx = {};
  lens.openLensFromHit(ctx, fakeHit({ 'data-cv': '1', 'data-cl': 'Sep 21', 'data-cs': 'S', 'data-pr': rec }), null);
  const html = lens.lensHtml(ctx);
  assert.ok(!html.includes('<img src=x>'));
  assert.ok(!html.includes('<b>') && !html.includes('<i>'));
});

// ── the flipped sparkline default ────────────────────────────────────────────

test('sparkline: an all-finite series is byte-identical whether or not the retired breakOnGaps key is passed', async () => {
  const { sparkline } = await load('components/chart-lines.js');
  const pts = [3, 5, 4, 8, 9];
  assert.strictEqual(sparkline(pts, { w: 140, h: 34, dots: true, name: 'S' }), sparkline(pts, { w: 140, h: 34, dots: true, name: 'S', breakOnGaps: true }));
  const out = sparkline(pts, { w: 140, h: 34, fill: true, name: 'S' });
  assert.strictEqual((out.match(/<path /g) || []).length, 2, 'one fill + one stroke, as before');
});

test('sparkline: holes lift the pen, refuse the fill, and never become 0', async () => {
  const { sparkline } = await load('components/chart-lines.js');
  const out = sparkline([3, '', undefined, 8, 9], { w: 140, h: 34, fill: true });
  assert.ok(!out.includes('linearGradient'));
  assert.ok(out.includes('spark-lone'));
  assert.strictEqual(sparkline([null, 4], {}), '', 'one observation is not a trend');
});
