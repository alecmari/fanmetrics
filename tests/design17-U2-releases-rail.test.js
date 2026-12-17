// design-17 U2 — Releases list, mode header and release rail (SCREEN-ANATOMY-17).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = (p) => pathToFileURL(path.join(ROOT, 'renderer/social', p)).href;
const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-music.css'), 'utf8');

const rail = {
  all: [
    { id: 'a', title: 'The Daydreamer', line2: 'Album · 5 tracks · 2024', week: { n: 1048, partial: null, day: '2026-09-20' },
      allTime: 100847, upcoming: null, reason: null, isGroup: true, releaseDay: '2025-02-28', artworkUrl: null },
    { id: 'b', title: 'Blue Skies', line2: 'Release · 2026', week: null, allTime: null,
      upcoming: { days: 49, day: '2026-11-13' }, reason: 'upcoming', isGroup: false, releaseDay: '2026-11-13', artworkUrl: null },
  ],
  platforms: [{ lastSyncedAt: '2026-10-05T10:00:00Z' }],
  endDay: '2026-09-20', counts: { releases: 2, live: 1, empty: 1 },
};

test('rail head: title with its ⓘ, a real gained | total switch, no Captured stamp, no caption', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const html = renderMusicRail(rail, { mediaCache: {}, discographySort: 'total' });
  assert.match(html, /<h2 class="mrl-head-t">Releases <button[^>]*class="whyq"/);
  // 1.9 Task 8a: segmented() is the K2 kit tablist (was `.segmented`
  // role="group" with aria-pressed); the selection is aria-selected.
  // 1.9 Plan D Task 7: the rail holds no <select>; the Gained | Total switch
  // and the old order dropdown's Newest | A–Z are one K2 control.
  assert.match(html, /<div class="kit-seg kit-seg--sm" role="tablist" aria-label="Order releases"/);
  assert.match(html, /aria-selected="true" tabindex="0" data-action="discography-set-sort" data-value="total"><span class="kit-seg-label">Total</);
  assert.match(html, /aria-selected="false" tabindex="-1" data-action="discography-set-sort" data-value="week"><span class="kit-seg-label">Gained</);
  assert.ok(!/<select/.test(html), 'the rail holds no select');
  assert.ok(!/Captured|class="mrl-cap"|mrl-colk/.test(html));
});

test('rail rows: one meta line, no per-service chips, the grid monogram for no-art releases', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const html = renderMusicRail(rail, { mediaCache: {}, discographySort: 'week' });
  assert.ok(!/gx-chips|gx-sub/.test(html), 'chips and coverage sentence are gone from the rail');
  assert.equal((html.match(/class="mrl-meta"/g) || []).length, 2, 'exactly one meta line per row');
  assert.match(html, /class="mrl-art mrl-art--none"[^>]*>BL</, 'Blue Skies wears the BL monogram the grid uses');
  assert.ok(!/>no art</.test(html));
});

test('compact list: no note row, ⓘ in the head, nowrap breakdown and head labels', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/music/catalog-compact.js'), 'utf8');
  assert.ok(!/mus-clist-note/.test(src) && !/mus-clist-note/.test(css));
  assert.match(src, /mus-clist-head-t">Release \$\{infoTip\(note/);
  const vf = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/24-vf-catlist.css'), 'utf8');
  assert.match(vf, /\.mus-cmeta\.mus-cvf \{[^}]*white-space: nowrap/);
  assert.match(css, /\.mus-clist-head > span \{[^}]*white-space: nowrap/);
});

test('mode header: one action group, pinned top-right in every mode', () => {
  const a = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/24-anat-u2.css'), 'utf8');
  assert.match(a, /\.catr > \.pa-head \.catr-actions \{[^}]*flex-wrap: nowrap/);
});

test('the sort action accepts the rail switch click', () => {
  const h = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/music/catalog/handlers.js'), 'utf8');
  assert.match(h, /eventType === 'click' && target\.dataset && target\.dataset\.value/);
});

test('rail revise: the order control never prints the same value twice', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const html = renderMusicRail(rail, { mediaCache: {}, discographySort: 'week' });
  const ctl = html.match(/<div class="mrl-head-ctl">[\s\S]*?<\/div><\/div>/)[0];
  const labels = [...ctl.matchAll(/<span class="kit-seg-label">([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(labels, ['Gained', 'Total', 'Newest', 'A–Z']);
  assert.ok(!/Streams gained|Total streams|By figure/.test(ctl), 'no second control restates Gained / Total');
});

test('rail revise: an unreleased item shows the "in N days" pill, not a measured zero', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const withZero = { ...rail, all: [rail.all[0], { ...rail.all[1], streams: { scope: 'all', gain: 0, lifetime: 0, platforms: [], byService: [] } }] };
  const html = renderMusicRail(withZero, { mediaCache: {}, discographySort: 'week' });
  const blue = html.match(/data-id="b"[\s\S]*?<\/button>/)[0];
  assert.match(blue, /in 49 days/);
  assert.ok(!/ 0 total|>\+?0</.test(blue), 'no bare zero for a release that is not out');
});

test('compact list: the not-counted caveat is a dimmed logo and an n/m that never ellipsise away', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/music/catalog-compact.js'), 'utf8');
  const vf = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/24-vf-catlist.css'), 'utf8');
  assert.match(src, /_keyedLogos\(chips/);
  assert.match(vf, /\.mus-cvf \.sv-cov \{ flex: none;/);
  assert.match(src, /<span aria-hidden="true"><\/span>/);
});

test('streams mode: the scope sentence is behind an ⓘ and facts break only between segments', () => {
  const v = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/music/catalog/view.js'), 'utf8');
  assert.ok(!/shared = \['each over its own window'\]/.test(v));
  assert.match(v, /About streams gained/);
  assert.match(v, /function _segs/);
});
