'use strict';

// opt-w1f-u1fi-fixround.test.js — optimize-16 w1f INTEGRATION fix round
// (2026-09-25). What the independent verifier found, held:
//
//  (E) The legend's Note swatch showed only the FIRST note initial: a chart
//      drawing an "E" and an "R" note keyed "E" alone, implying every note is
//      "E". Now: one lettered triangle per DISTINCT initial (up to 3); past
//      that, one neutral "N" with "(letter is its initial)"; plus the small
//      plain triangle when a note has no initial. The glyph is the chart's own
//      (noteInitialGlyph), so the key never draws a shape the chart does not.
//  (4) sentencePassport turned the glance form's "vs 88,100 · May 11" into
//      "vs 88,100 , May 11." (a stray space). It now reads
//      "vs 88,100 on May 11." — a path inferred rounding reaches more often.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const load = (rel) => import('file://' + path.join(ROOT, rel));
const NOW = '2026-09-25T12:00:00Z';
const series = { id: 'n', noun: 'followers', platform: 'tiktok', metricKind: 'level',
  points: [{ t: '2026-09-01', v: 100 }, { t: '2026-09-08', v: 110 }, { t: '2026-09-15', v: 120 }, { t: '2026-09-22', v: 130 }] };

async function noteKey(markers) {
  const k = await load('components/chart-kernel.js');
  const html = k.renderChart(series, { now: NOW, markers });
  const legend = html.slice(html.indexOf('<div class="ck-legend">'), html.indexOf('<details class="ck-keyall">'));
  const keys = legend.split('<span class="ck-key').slice(1);
  const note = keys.find((s) => /Note/.test(s.replace(/<[^>]*>/g, ''))) || null;
  return { html, legend, note };
}
const lettersIn = (s) => Array.from(String(s).matchAll(/<text class="chart-evt-initial"[^>]*>([^<]*)<\/text>/g)).map((m) => m[1]);

test('E · two distinct initials: the legend keys BOTH lettered triangles, in first-seen order', async () => {
  const ev = await load('components/chart-events.js');
  const { html, note } = await noteKey([
    { date: '2026-09-03', kind: 'note', label: 'Exact counts from here', initial: 'E' },
    { date: '2026-09-17', kind: 'note', label: 'Radio session', initial: 'R' },
    { date: '2026-09-20', kind: 'note', label: 'Email sent', initial: 'E' },
  ]);
  assert.ok(note, 'a Note key is drawn');
  assert.deepEqual(lettersIn(note), ['E', 'R'], 'one swatch per distinct initial, never the first alone');
  const color = ev.eventKind('note').color;
  for (const ch of ['E', 'R']) assert.ok(note.includes(ev.noteInitialGlyph(ch, 11, 6, color, 0.72)), ch + ': the chart\'s own lettered mark');
  // …and the chart draws those letters.
  const chart = html.slice(0, html.indexOf('<div class="ck-legend">'));
  for (const ch of ['E', 'R']) assert.ok(lettersIn(chart).includes(ch), 'the chart draws ' + ch);
  assert.match(note.replace(/<[^>]*>/g, ''), /Note$/);
});

test('E · one initial: a single lettered swatch (unchanged)', async () => {
  const { note } = await noteKey([{ date: '2026-09-10', kind: 'note', label: 'Called the label', initial: 'C' }]);
  assert.deepEqual(lettersIn(note), ['C']);
});

test('E · more than three distinct initials: one neutral "N" that says what the letter is', async () => {
  const { note } = await noteKey([
    { date: '2026-09-02', kind: 'note', label: 'a', initial: 'A' },
    { date: '2026-09-06', kind: 'note', label: 'b', initial: 'B' },
    { date: '2026-09-12', kind: 'note', label: 'c', initial: 'C' },
    { date: '2026-09-18', kind: 'note', label: 'd', initial: 'D' },
  ]);
  assert.deepEqual(lettersIn(note), ['N']);
  assert.match(note.replace(/<[^>]*>/g, ''), /Note \(letter is its initial\)$/);
});

test('E · a note with no initial adds the plain triangle beside the lettered ones', async () => {
  const ev = await load('components/chart-events.js');
  const ek = ev.eventKind('note');
  const { note } = await noteKey([
    { date: '2026-09-03', kind: 'note', label: 'Exact', initial: 'E' },
    { date: '2026-09-17', kind: 'note', label: '—' },
  ]);
  assert.deepEqual(lettersIn(note), ['E']);
  assert.ok(note.includes(ev.eventGlyph(ek.shape, 11, 6, ek.color)), 'the plain note triangle is keyed too');
});

test('E · no note has an initial: the plain triangle alone (the w0bi key, unchanged)', async () => {
  const ev = await load('components/chart-events.js');
  const ek = ev.eventKind('note');
  const { note } = await noteKey([{ date: '2026-09-09', kind: 'note', label: 'Note' }]);
  assert.deepEqual(lettersIn(note), []);
  assert.ok(note.includes(ev.eventGlyph(ek.shape, 11, 6, ek.color)));
  assert.ok(!note.includes('ck-key__sws'), 'no swatch group for a single plain swatch');
});

test('E · the swatch group CSS closes only the box padding (12-chart-kernel.css)', () => {
  const css = require('fs').readFileSync(path.join(ROOT, 'styles', '12-chart-kernel.css'), 'utf8');
  assert.match(css, /\.ck-key__sws \{ display: inline-flex; flex: none; align-items: center; \}/);
  assert.match(css, /\.ck-key__sws > \.ck-key__sw \+ \.ck-key__sw \{ margin-inline-start: -4px; \}/);
});

test('4 · sentencePassport: "vs 88,100 on May 11.", never "vs 88,100 , May 11."', async () => {
  const P = await load('adapters/_shared/passport.js');
  const TIKTOK = [
    { date: '2026-05-11', value: 88100, source: null },
    { date: '2026-05-18', value: 88100, source: null },
    { date: '2026-09-21', value: 87479, source: 'exact' },
  ];
  const p = P.buildPassport({ kind: 'followers', platform: 'tiktok', handle: '@eliasthornemusic', value: 88100, source: null,
    dataDate: '2026-05-18', now: '2026-09-25T15:00:00Z', points: TIKTOK.slice(0, 2), series: TIKTOK, method: 'browser', expectedDays: 7 });
  const s = P.sentencePassport(p);
  assert.doesNotMatch(s, /\s,/, 'no space before a comma: ' + s);
  assert.doesNotMatch(s, /·/);
  assert.match(s, /No (measurable )?change vs 88,100 on May 11\.$/, s);
  // The glance form keeps its dot (the tile and changeText read it).
  const ch = P.changeParts(p);
  assert.match(ch.words, /vs 88,100 · May 11/);
});
