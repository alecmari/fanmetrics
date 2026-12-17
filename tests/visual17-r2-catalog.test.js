'use strict';

// tests/visual17-r2-catalog.test.js — round 2 of VISUAL-FIRST-17 on Releases
// (unit r2-catalog). Fewer figures: the bar plus the top few logo+number pairs,
// every other service a small logo (dimmed when left out, no "—"). Windows that
// differ are never hidden by a tie. A ≈ figure's accessible name never says
// "exact". The totals panel is one full-width column; the Streams rows are
// drawn (bar + logos), not chips and sentences.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const dec = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const text = (h) => dec(h.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '24-vf-catalog.css'), 'utf8');

const TIE = [
  { platform: 'spotify', label: 'Spotify', gain: 900, span: '8 days', included: true },
  { platform: 'applemusic', label: 'Apple Music', gain: 300, span: '15 days', included: true },
  { platform: 'youtube', label: 'YouTube Music', gain: 100, span: '7 days', included: true },
  { platform: 'pandora', label: 'Pandora', gain: 0, span: '7 days', included: true },
  { platform: 'soundcloud', label: 'SoundCloud', gain: null, included: false, reason: 'not read recently', state: 'stale' },
];

test('commonSpan: a tie is not a majority; a strict plurality still wins', async () => {
  const { commonSpan } = await import(url('components/service-viz.js'));
  assert.equal(commonSpan(TIE.slice(0, 3)), '');
  assert.equal(commonSpan([{ span: '7 days' }, { span: '7 days' }, { span: '8 days' }]), '7 days');
  assert.equal(commonSpan([{ span: '7 days', included: false }, { span: '8 days' }]), '8 days');
});

test('serviceBar: three different spans all print (no suffix hidden by a tie)', async () => {
  const { serviceBar } = await import(url('components/service-viz.js'));
  const html = serviceBar(TIE.slice(0, 3), { tip: 'x' });
  const legend = text(html.slice(html.indexOf('class="sv-legend"')));
  assert.match(legend, /8 days/);
  assert.match(legend, /15 days/);
  assert.match(legend, /7 days/);
});

test('serviceBar topPairs: top pairs carry numbers; the rest are small logos, left-out dimmed, no dash', async () => {
  const { serviceBar } = await import(url('components/service-viz.js'));
  const html = serviceBar(TIE, { topPairs: 2, tip: false });
  const legend = html.slice(html.indexOf('class="sv-legend"'));
  assert.equal((legend.match(/class="sv-chip(?: sv-chip--out)?"/g) || []).length, 2, 'two pairs');
  assert.ok(!/sv-chip--out/.test(legend) && !legend.includes('—'), 'no placeholder');
  const tail = legend.slice(legend.indexOf('class="sv-tail"'));
  assert.equal((tail.match(/class="sv-logo/g) || []).length, 3, 'YouTube Music, Pandora (zero), SoundCloud as logos');
  assert.equal((tail.match(/sv-logo--dim/g) || []).length, 1, 'only the left-out one is dimmed');
  assert.match(dec(tail), /SoundCloud: left out, not read recently/);
});

test('totals panel and Streams rows: single column, drawn rows, one tip per row, no "exact" on ≈', async () => {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const rel = {
    id: 'one', title: 'Only', releaseDate: '2025-01-01T00:00:00Z', meta: 'Single · 2025',
    ...streams({ spotify: { lifetime: 8000, gain: 640, own7d: 600 }, applemusic: { lifetime: 1500, gain: 90, span: 9 }, pandora: { lifetime: 200, gain: null } }, { coverageOf: 3 }),
  };
  const readings = [{ releaseId: 'one', at: '2026-09-13', streams: 100, own7d: 10 }, { releaseId: 'one', at: '2026-09-20', streams: 120, own7d: 12 }];
  const report = buildCatalogReport({ releases: [rel], readings, today: '2026-09-25' });
  const html = renderDiscographyView(
    { releases: [rel], report, reportState: 'ok', serviceDates: [] },
    { artistName: 'Elias Thorne', collectRole: 'writer', discographySort: 'week', mediaCache: {}, catalogViewMode: 'cards' },
  );
  // 1.9 Plan D Task 7b: the Streams rows are the kit table catr-streams. The
  // row draws the bar (no chips), carries no ⓘ (the long sentence left with the
  // tip), and says its window and part count as one quiet visible line.
  const row = /<tr class="kit-table__row kit-table__row--act" data-row="one"[\s\S]*?<\/tr>/.exec(html)[0];
  assert.ok(row.includes('class="sv-bar"') && !/gx-chip/.test(row));
  assert.equal((row.match(/class="fk-tip"/g) || []).length, 0);
  const rowLine = (row.match(/<span class="catr-sx-why">([^<]*)<\/span>/g) || []).find((x) => /across \d/.test(x));
  assert.ok(rowLine, 'the window and the part count are drawn');
  assert.match(rowLine, /over 7–9 days · across 2 of 3 services/);
  assert.doesNotMatch(text(row.replace(rowLine, '')), /across \d|over \d/, 'services and windows are not other visible prose');
  // the coverage logo row is there for every artist, not only when something lags
  const tot = html.slice(html.indexOf('class="gx-tot gx-tot--vf'), html.indexOf('</section>', html.indexOf('class="gx-tot gx-tot--vf')));
  assert.match(tot, /class="sv-cov"/);
  // no aria-label calls a ≈ figure exact
  for (const m of tot.matchAll(/aria-label="([^"]*)"/g)) {
    if (/approximately|about /i.test(dec(m[1]))) assert.doesNotMatch(dec(m[1]), /\bexact\b/);
  }
});

test('css: the totals panel is one column; left-out logos are dimmed legibly in dark mode', () => {
  assert.match(css, /\.gx-tot--vf\.catr-tot\.pa-panel\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /html\[data-mode="dark"\][^{]*\.sv-logo--dim/);
  assert.ok(!/margin-right:\s*-10px/.test(css), 'no magic negative margin');
});
