'use strict';

// tests/visual17-service-viz.test.js — VISUAL-FIRST-17 shared component
// (renderer/social/components/service-viz.js): logos instead of names, one
// stacked bar instead of a chip row, a dimmed-logo coverage row instead of
// "across N of M services" — with every honesty fact still rendered (≈, the
// left-out service and its reason, the windows) in the ⓘ / accessible name.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const load = () => import(url('components/service-viz.js'));
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const ITEMS = [
  { platform: 'spotify', label: 'Spotify', gain: 1064, span: '7 days', included: true },
  { platform: 'applemusic', label: 'Apple Music', gain: 345, span: '14 days', included: true },
  { platform: 'youtube', label: 'YouTube Music', gain: 100, rounded: true, span: '7 days', included: true },
  { platform: 'pandora', label: 'Pandora', gain: 0, span: '7 days', included: true },
  { platform: 'soundcloud', label: 'SoundCloud', gain: null, included: false, reason: 'not read recently', state: 'stale' },
];

test('serviceKey folds aliases and the YouTube Music lane alias', async () => {
  const { serviceKey } = await load();
  assert.equal(serviceKey('apple'), 'applemusic');
  assert.equal(serviceKey('apple_2'), 'applemusic');
  assert.equal(serviceKey('youtube', 'YouTube Music'), 'youtubemusic');
  assert.equal(serviceKey('youtube', 'YouTube'), 'youtube');
});

test('serviceColor is a --pf token, never a raw hex', async () => {
  const { serviceColor } = await load();
  assert.equal(serviceColor('spotify'), 'var(--pf-spotify, var(--text-3))');
  assert.equal(serviceColor('apple'), 'var(--pf-apple, var(--text-3))');
  assert.equal(serviceColor('youtube', 'YouTube Music'), 'var(--pf-youtubemusic, var(--text-3))');
  assert.ok(!/#[0-9a-f]{3,6}/i.test(serviceColor('pandora')));
});

test('barSegments: widths ∝ positive gains, sorted, excluded and zero gains take no width', async () => {
  const { barSegments } = await load();
  const segs = barSegments(ITEMS);
  assert.deepEqual(segs.map((s) => s.key), ['spotify', 'applemusic', 'youtubemusic']);
  const sum = 1064 + 345 + 100;
  assert.equal(segs[0].pct, Math.round((1064 / sum) * 1000) / 10);
  const total = segs.reduce((a, s) => a + s.pct, 0);
  assert.ok(Math.abs(total - 100) < 0.5, `widths add to ~100 (${total})`);
  assert.deepEqual(barSegments([{ platform: 'spotify', gain: -5, included: true }]), [], 'a drop has no bar width');
  assert.deepEqual(barSegments([]), []);
});

test('serviceBar: one segment per gaining service, legend keeps ≈ and the left-out service', async () => {
  const { serviceBar } = await load();
  const html = serviceBar(ITEMS, { label: 'Streams gained by service', tip: 'Each service over its own window, summed.' });
  assert.equal((html.match(/class="sv-bar-seg"/g) || []).length, 3);
  assert.match(html, /style="--sv-w:[\d.]+%;--sv-c:var\(--svc-spotify, var\(--pf-spotify/);
  // the legend: logo + number, ≈ on the rounded one, — on the left-out one
  assert.match(html, /≈ \+100/);
  assert.match(html, /sv-chip sv-chip--out/);
  assert.match(html, /sv-logo sv-logo--dim sv-logo--stale/);
  // the span differs only for Apple → only Apple carries the muted suffix
  assert.equal((html.match(/class="sv-chip-s"/g) || []).length, 1);
  assert.match(html, /<span class="sv-chip-s">14 days<\/span>/);
  // the honesty sentence is in the accessible name and the ⓘ
  const d = decode(html);
  assert.match(d, /aria-label="Streams gained by service: Spotify: \+1,064 over 7 days; Apple Music: \+345 over 14 days; YouTube Music: ≈ \+100 over 7 days; Pandora: 0 over 7 days; SoundCloud: left out, not read recently"/);
  assert.match(d, /data-pop="fk:Each service over its own window, summed\. Most services: 7 days\."/);
  // no service NAME printed as visible text in the legend (logos carry it)
  const visible = html.replace(/<[^>]+>/g, ' ');
  assert.ok(!/Spotify|Apple Music|SoundCloud/.test(visible), 'names live in titles/aria only');
});

test('serviceBar: maxLegend folds the tail into +N with names in the title', async () => {
  const { serviceBar } = await load();
  const html = decode(serviceBar(ITEMS, { maxLegend: 3 }));
  assert.match(html, /<span class="sv-more" title="Pandora: 0 over 7 days; SoundCloud: left out, not read recently">\+2<\/span>/);
});

test('serviceBar: tip:false draws no ⓘ (link cards) but keeps the accessible name', async () => {
  const { serviceBar } = await load();
  const html = serviceBar(ITEMS, { tip: false });
  assert.ok(!/<button/.test(html), 'no nested button');
  assert.match(decode(html), /SoundCloud: left out, not read recently/);
});

test('serviceBar: nothing gained still draws an (empty) labelled track; no items → empty', async () => {
  const { serviceBar } = await load();
  assert.equal(serviceBar([]), '');
  const html = serviceBar([{ platform: 'pandora', label: 'Pandora', gain: null, included: false, reason: 'first reading' }]);
  assert.match(html, /sv-bar-track--empty/);
  assert.match(decode(html), /Pandora: left out, first reading/);
});

test('coverageRow: dims the left-out logo, counts n/m, and keeps the sentence', async () => {
  const { coverageRow } = await load();
  const html = decode(coverageRow(ITEMS, { tip: 'Across 4 of 5 services. Left out: SoundCloud (not read recently).' }));
  assert.match(html, />4\/5</);
  assert.match(html, /sv-cov-n n sv-cov-n--part/);
  assert.equal((html.match(/sv-logo--dim/g) || []).length, 1);
  assert.match(html, /aria-label="Services counted: 4 of 5; left out: SoundCloud \(not read recently\)"/);
  assert.match(html, /data-pop="fk:Across 4 of 5 services\. Left out: SoundCloud \(not read recently\)\."/);
  const full = decode(coverageRow(ITEMS.slice(0, 2)));
  assert.match(full, />2\/2</);
  assert.ok(!/sv-cov-n--part/.test(full));
});

test('serviceChip / freshDot / serviceLogo', async () => {
  const { serviceChip, freshDot, serviceLogo } = await load();
  const chip = decode(serviceChip(ITEMS[2], { showName: true }));
  assert.match(chip, /role="img"/);
  assert.match(chip, /aria-label="YouTube Music: ≈ \+100 over 7 days"/);
  assert.match(chip, /<span class="sv-chip-k">YouTube Music<\/span>/);
  assert.equal(freshDot('current'), '', 'only the exception is marked');
  assert.match(decode(freshDot('behind', { title: 'Some tracks through May 25' })), /aria-label="Some tracks through May 25"/);
  assert.match(freshDot('stale'), /sv-fresh--stale/);
  assert.match(serviceLogo('spotify', { title: 'Spotify <b>' }), /title="Spotify &lt;b&gt;"/);
  assert.equal(serviceLogo(''), '');
});

test('breakdownChips carries the numeric gain and freshness state the bar needs', async () => {
  const { breakdownChips } = await import(url('screens/music/catalog/report-model.js'));
  const f = {
    platforms: [
      { platform: 'spotify', label: 'Spotify', included: true, gain: 70, spanMin: 7, spanMax: 7 },
      { platform: 'soundcloud', label: 'SoundCloud', included: false, gain: null, reason: 'not-read-recently' },
    ],
  };
  const chips = breakdownChips(f);
  assert.equal(chips[0].gain, 70);
  assert.equal(chips[0].state, 'current');
  assert.equal(chips[1].gain, null);
  assert.equal(chips[1].state, 'stale');
});

// ── r3-colors: brand colours + promoted tail ─────────────────────────────────
const fs = require('node:fs');
const CSS = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '05-service-viz.css'), 'utf8');
// The --svc-* declarations moved to 01-tokens.css (raw-value gate, 1.9 Plan B R26),
// same selectors and values; SVC is that block.
const TOKENS = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '01-tokens.css'), 'utf8');
const SVC = TOKENS.slice(TOKENS.indexOf('/* from 05-service-viz.css */'), TOKENS.indexOf('/* from 20-settings.css'));

test('serviceBrandColor: logo-hue token for the streaming services, --pf fallback otherwise', async () => {
  const { serviceBrandColor, SERVICE_BRAND_KEYS } = await load();
  assert.equal(serviceBrandColor('spotify'), 'var(--svc-spotify, var(--pf-spotify, var(--text-3)))');
  assert.equal(serviceBrandColor('apple'), 'var(--svc-applemusic, var(--pf-apple, var(--text-3)))');
  assert.equal(serviceBrandColor('youtube', 'YouTube Music'), 'var(--svc-youtubemusic, var(--pf-youtubemusic, var(--text-3)))');
  assert.equal(serviceBrandColor('twitch'), 'var(--pf-twitch, var(--text-3))', 'no brand token: cooled paint');
  assert.ok(!/#[0-9a-f]{3,6}/i.test(serviceBrandColor('pandora')));
  for (const k of SERVICE_BRAND_KEYS) {
    const light = SVC.match(new RegExp(':root \\{[^}]*--svc-' + k + ':'));
    const dark = SVC.match(new RegExp(':root\\[data-mode="dark"\\] \\{[^}]*--svc-' + k + ':'));
    assert.ok(light && dark, k + ' has a light and a dark value');
  }
});

test('the two reds are separated: Apple Music is the lighter tint of YouTube Music in both themes', () => {
  const L = (block, k) => Number(new RegExp('--svc-' + k + ': oklch\\(([\\d.]+)').exec(block)[1]);
  const light = SVC.slice(SVC.indexOf(':root {'), SVC.indexOf(':root[data-mode="dark"]'));
  const dark = SVC.slice(SVC.indexOf(':root[data-mode="dark"]'));
  assert.ok(L(light, 'applemusic') - L(light, 'youtubemusic') >= 0.08);
  assert.ok(L(dark, 'applemusic') - L(dark, 'youtubemusic') >= 0.12);
  assert.match(CSS, /\.sv-bar-track[^}]*gap: 1px/);
});

test('bar legend entries carry a brand-coloured tick matching their segment', async () => {
  const { serviceBar } = await load();
  const html = serviceBar(ITEMS, { tip: 'x' });
  assert.equal((html.match(/class="sv-chip-t"/g) || []).length, 3, 'one tick per gaining service');
  assert.match(html, /class="sv-chip-t" style="--sv-c:var\(--svc-spotify/);
});

test('topPairs: a tail service with its own window is promoted to a logo+number pair', async () => {
  const { serviceBar } = await load();
  const items = [
    { platform: 'spotify', label: 'Spotify', gain: 900, span: '7 days', included: true },
    { platform: 'applemusic', label: 'Apple Music', gain: 400, span: '7 days', included: true },
    { platform: 'pandora', label: 'Pandora', gain: 50, span: '7 days', included: true },
    { platform: 'amazon', label: 'Amazon Music', gain: 30, span: '15 days', included: true },
  ];
  const html = serviceBar(items, { topPairs: 2, tip: false });
  const legend = html.slice(html.indexOf('class="sv-legend"'));
  assert.equal((legend.match(/class="sv-chip(?: sv-chip--out)?"/g) || []).length, 3, 'Amazon Music promoted');
  assert.match(legend, /<span class="sv-chip-s">15 days<\/span>/);
  const tail = legend.slice(legend.indexOf('class="sv-tail"'));
  assert.equal((tail.match(/class="sv-logo/g) || []).length, 1, 'only Pandora (same window) stays a logo');
});
