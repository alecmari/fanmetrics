'use strict';

// vf-rail round 2: logos-only strip under the bar (no legend numbers, no "+N" fold,
// no "—" chip), left-out logo dimmed, n/m when partial, and the total-sort meta
// line keeps the approximate mark.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

async function build(per, opts, sort = 'week') {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const { streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
  const r = { id: 'R', title: 'Paper Lanterns', line2: 'Single · 2024', ...streams(per, opts) };
  const row = { ...r, streams: streamsFacts(r) };
  return renderMusicRail({ all: [row], reportState: 'ok', platforms: [] }, { discographySort: sort, mediaCache: {} });
}

const SIX = {
  spotify: { lifetime: 200000, gain: 1064, span: 7 },
  applemusic: { lifetime: 40000, gain: 345, span: 14 },
  amazon: { lifetime: 9000, gain: 120, span: 7 },
  pandora: { lifetime: 8000, gain: 60, span: 7 },
  youtubemusic: { lifetime: 5000, gain: 40, span: 7 },
  deezer: { lifetime: 4000, gain: null },
};

test('rail row: logos strip, no legend chips, no fold, left-out logo dimmed with n/m', async () => {
  const html = await build(SIX, { coverageOf: 6 });
  assert.match(html, /mrl-bar-logos/);
  assert.doesNotMatch(html, /sv-legend|sv-more|sv-chip/);
  assert.match(html, /sv-logo--dim/);
  // YouTube Music's +40 here is a rounded service: never in the gain (D14, Plan D Releases Task 1).
  assert.match(html, /mrl-bar-n[^>]*>4\/6</);
});

test('total sort: the moved gain keeps its approximate mark', async () => {
  const html = await build(SIX, { coverageOf: 6 }, 'total');
  const m = html.match(/mrl-all n">([^<]*) gained</);
  assert.ok(m, 'gain on the meta line');
  const hero = (await build(SIX, { coverageOf: 6 })).match(/mrl-fig n[^>]*>([^<]*)</)[1];
  assert.equal(m[1], hero);
});

test('round 2: the differing window is visible on the row (7–14 d), in both views', async () => {
  const week = await build(SIX, { coverageOf: 6 });
  assert.match(week, /mrl-span n"[^>]*>7–14 d</);
  const total = await build(SIX, { coverageOf: 6 }, 'total');
  assert.match(total, /mrl-span n"[^>]*>7–14 d</);
});

test('round 2: total view draws the bar from lifetime shares, not the gain', async () => {
  const week = await build(SIX, { coverageOf: 6 });
  const total = await build(SIX, { coverageOf: 6 }, 'total');
  const w = (h) => [...h.matchAll(/--sv-w:([\d.]+)%/g)].map((m) => Number(m[1]));
  const wk = w(week); const tt = w(total);
  assert.ok(wk.length && tt.length);
  assert.ok(Math.abs(tt[0] - 200000 / 266000 * 100) < 1, `spotify total share ${tt[0]}`);
  assert.notDeepEqual(wk, tt);
  assert.match(total, /Total streams by service/);
  assert.doesNotMatch(week + total, /about 7 days earlier/);
});

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

test('round 3: gained view attaches the window to the gain figure, not the lifetime total', async () => {
  const week = await build(SIX, { coverageOf: 6 });
  assert.match(week, /<span class="mrl-figw"><span class="mrl-fig n"[^>]*>[^<]+<\/span> <span class="mrl-span n"[^>]*>7–14 d<\/span><\/span>/);
  const meta = week.match(/<span class="mrl-meta">[\s\S]*?<\/span><\/span><\/span>/)[0];
  assert.doesNotMatch(meta, /mrl-span/, 'no window after the total');
  const total = await build(SIX, { coverageOf: 6 }, 'total');
  assert.doesNotMatch(total, /mrl-figw/);
  assert.match(total, /gained<\/span> <span class="mrl-span n"/);
});

test('round 3: total view dims only a service with no total; a counted service keeps its date and is not dimmed', async () => {
  const total = await build({
    spotify: { lifetime: 80000, gain: 900, span: 7 },
    tidal: { lifetime: 110, gain: null, through: '2026-05-25' },
    deezer: { lifetime: null, gain: null },
  }, { coverageOf: 3 }, 'total');
  const dims = (total.match(/sv-logo sv-logo--dim/g) || []).length;
  assert.ok(dims <= 1, `only the no-total service may dim, got ${dims}`);
  assert.doesNotMatch(total, /sv-logo--stale/);
  assert.match(decode(total), /Tidal: 110 in total, through May 25/);
});

test('round 3: total view aria and hover lead with the total and per-service lifetimes', async () => {
  const total = await build(SIX, { coverageOf: 6 }, 'total');
  const aria = decode(total.match(/<button type="button" class="mrl-row[^>]*aria-label="([^"]*)"/)[1]);
  assert.ok(aria.indexOf('in total') < aria.indexOf('gained'), aria);
  assert.match(aria, /by service: Spotify 200,000/);
  const title = decode(total.match(/<button type="button" class="mrl-row[^>]*\stitle="([^"]*)"/)[1]);
  assert.match(title.split('\n')[0], /in total/);
});
