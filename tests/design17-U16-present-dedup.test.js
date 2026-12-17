import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSlide } from '../renderer/social/screens/present/view.js';

const ent = (slide) => ({ slide, artistName: 'A', weekText: 'W', key: 'k' });

test('streaming slide prints the shared status once and keeps the title short', () => {
  const rows = ['Spotify', 'Apple', 'YT'].map((name, i) => ({ name, valueText: '+1', dir: 'up', basisText: 'Sep 1–8', statusText: i === 1 ? 'New plays between readings' : 'New streams between readings' }));
  const html = renderSlide(ent({ kind: 'streaming-platforms', headline: 'We got +4,842 streams across 6 services, over 7–14 days, 5–11 of 11 tracks', rows, note: 'N.' }), { index: 0, total: 1 });
  assert.equal((html.match(/New streams between readings/g) || []).length, 1);
  assert.equal((html.match(/New plays between readings/g) || []).length, 1);
  assert.match(html, /<h2 class="pr-headline">We got \+4,842 streams across 6 services<\/h2>/);
});

test('top songs rows do not repeat the bar figure', () => {
  const html = renderSlide(ent({ kind: 'top-songs', headline: 'Top', rows: [{ rank: 1, title: 'S', value: 1531, valueText: '+1,531', basisText: '+1,531 streams across 5 of 6 services' }] }), { index: 0, total: 1 });
  assert.match(html, /pr-rank-basis">Across 5 of 6 services/);
});

test('list titles split, tile captions drop label words, lanes never strand', () => {
  const top = renderSlide(ent({ kind: 'top-songs', headline: 'Top songs on Apple Music: streams gained between readings, Sep 19 → Oct 3', rows: [], note: 'N.' }), { index: 0, total: 1 });
  assert.match(top, /<h2 class="pr-headline">Top songs on Apple Music<\/h2>/);
  assert.match(top, /pr-fine/);
  // deck-17 moved The week to figure cards (slides/figures.js): the passport
  // and the readings-compared lanes live behind the info mark, one line each.
  const wk = renderSlide(ent({ kind: 'week', headline: 'H', lanesLine: 'Readings compared: Social Sep 14 → Sep 21 · 7 days; Spotify Sep 12 → Sep 20 · 8 days',
    coverage: { status: 'complete', chip: 'All in', text: 'Every source read.' },
    tiles: [{ label: 'TikTok followers · @m', valueText: '1', passportLine: 'TikTok followers on @m · as of Oct 5 · exact', delta: { text: 'x' } }] }), { index: 0, total: 1 });
  assert.match(wk, /p2-tip"><span>As of Oct\u00a0\d|p2-tip"><span>As of Oct 5 · exact/);
  assert.doesNotMatch(wk, /TikTok followers on @m/);
  assert.match(wk, /<span>Readings compared: Social Sep/);
});

test('trend sub line drops words the title already says', () => {
  const html = renderSlide(ent({ kind: 'trend', headline: 'Spotify monthly listeners: 2,355 on Oct 3', unitLine: 'monthly listeners, Spotify · a rolling count Spotify reports · precision not recorded', points: [] }), { index: 0, total: 1 });
  assert.match(html, /<p class="pr-sub">A rolling count Spotify reports · precision not recorded<\/p>/);
});
