'use strict';

// VISUAL-FIRST-17 unit vf-content: the Content coverage table (logo + @handle,
// no platform name, freshness ring), the removed-posts line ("n marked removed"
// + per-account logo chips + the full sentence behind the ⓘ), and the
// duplicate-suggestion meta (logo only). Every honesty phrase stays rendered.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROWS, contentUniverseFixture, voicePerf } = require('./opt-w2-u22-fixture.cjs');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);

async function grid(extraCtx = {}) {
  const posts = await import(R('screens/content/posts.js'));
  const F = await import(R('screens/content/filters.js'));
  const { initContentRail } = await import(R('screens/content/rail.js'));
  const { renderContentView } = await import(R('screens/content/view.js'));
  const vm = await contentUniverseFixture({ rows: ROWS });
  const fsx = F.initContentFilters();
  const { groups } = posts.postGroupsFor(fsx, vm);
  const voice = groups[0];
  const ctx = {
    activeArtistId: 'artist-1', artistName: 'Elias Thorne', mediaCache: {},
    contentFilters: fsx, contentRail: initContentRail(), contentUniverse: vm,
    contentPerf: { accountId: 'artist-1', status: 'ready', map: voicePerf(voice.key) },
    contentPostOpen: false, contentCovOpen: true,
    ...extraCtx,
  };
  return renderContentView(null, ctx);
}

const COV = {
  accountId: 'artist-1', ok: true,
  saved: { facebook: 207, instagram: 191, tiktok: 257 },
  reported: { tiktok: { n: 274, day: '2026-09-21' }, instagram: { n: 151, day: '2026-09-21' } },
  removed: null,
};

test('coverage rows: logo + handle, platform name only visually hidden, no "profile read" text', async () => {
  const html = await grid({ contentCoverage: COV });
  const table = html.slice(html.indexOf('ctnt-cov__table'), html.indexOf('</table>'));
  assert.match(table, /class="sv-logo/);
  assert.match(table, /class="pp-vh">TikTok</);
  assert.doesNotMatch(table, /profile read/);
  assert.doesNotMatch(table, /ctnt-cov__day/);
  assert.match(table, /257 of 274 posts/);
});

test('a row read on another day: amber ring on its logo, the date in title and screen-reader text', async () => {
  const html = await grid({ contentCoverage: { ...COV, reported: { tiktok: { n: 274, day: '2026-09-21' }, instagram: { n: 400, day: '2026-05-25' } } } });
  const table = html.slice(html.indexOf('ctnt-cov__table'), html.indexOf('</table>'));
  assert.match(table, /sv-logo--behind/);
  assert.match(table, /title="[^"]*profile read May 25"/);
  assert.match(table, /class="pp-vh">Instagram, profile read May 25</);
  assert.doesNotMatch(table, /class="ctnt-cov__day"/);
});

test('honesty: the foot still says the two counts are compared, never explained', async () => {
  const html = await grid({ contentCoverage: COV });
  assert.match(html, /the two are compared, never explained/);
});

test('removed line: "73 marked removed" + one logo chip per account, sentence in the ⓘ', async () => {
  const cov = { ...COV, saved: { facebook: 207, instagram: 191 }, reported: {}, removed: { facebook: { n: 67, day: '2026-06-02' }, instagram: { n: 6, day: '2026-06-02' } } };
  const html = await grid({ contentCoverage: cov });
  const m = html.match(/<p class="ctnt-cov__rm">[\s\S]*?<\/p>/);
  assert.ok(m, 'removed line rendered');
  const p = m[0];
  assert.match(p, /<span class="n">73<\/span> marked removed/);
  assert.equal((p.match(/class="vfc-rm-chip"/g) || []).length, 2);
  assert.match(p, /aria-label="Facebook @eliasthornemusic 67"/);
  assert.match(p, /sv-logo/);
  assert.match(p, /data-pop="fk:73 saved posts were marked removed on Jun 2 and are not counted above: Facebook @eliasthornemusic 67 · Instagram @eliasthornemusic 6\."/);
  assert.doesNotMatch(p.replace(/data-pop="[^"]*"|aria-label="[^"]*"/g, ''), /not counted above/);
});

test('detail-strip honesty note stays in the ⓘ', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/content/posts.js'), 'utf8');
  assert.match(src, /Accounts are never pooled and nothing is added across platforms/);
});

test('24-vf-content.css: tokens only, no raw hex, no sub-12px text', () => {
  const c = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/24-vf-content.css'), 'utf8');
  assert.doesNotMatch(c, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(c, /font-size:\s*(1[01]|[0-9])px/);
});

test('only a row older than the newest counted reading is ringed; no shared day is a neutral note', async () => {
  const same = await grid({ contentCoverage: { ...COV, reported: { tiktok: { n: 274, day: '2026-09-21' }, instagram: { n: 400, day: '2026-09-21' } } } });
  assert.doesNotMatch(same.slice(same.indexOf('ctnt-cov__table'), same.indexOf('</table>')), /sv-logo--behind/);
  const one = await grid({ contentCoverage: { ...COV, reported: { tiktok: { n: 274, day: '2026-09-21' } } } });
  const t1 = one.slice(one.indexOf('ctnt-cov__table'), one.indexOf('</table>'));
  assert.doesNotMatch(t1, /sv-logo--behind/);
  const mixed = await grid({ contentCoverage: { ...COV, reported: { tiktok: { n: 274, day: '2026-09-21' }, instagram: { n: 400, day: '2026-05-25' } } } });
  const t2 = mixed.slice(mixed.indexOf('ctnt-cov__table'), mixed.indexOf('</table>'));
  assert.equal((t2.match(/sv-logo--behind/g) || []).length, 1);
});

test('logo is aria-hidden in the coverage row (name read once)', async () => {
  const html = await grid({ contentCoverage: COV });
  assert.match(html, /<span aria-hidden="true" class="vfc-logo">/);
});

test('r2: a profile count lower than saved stays visible ("154 on profile"), not a dash', async () => {
  const html = await grid({ contentCoverage: { ...COV, saved: { facebook: 207, instagram: 194, tiktok: 257 }, reported: { instagram: { n: 154, day: '2026-09-21' }, tiktok: { n: 274, day: '2026-09-21' } } } });
  const table = html.slice(html.indexOf('ctnt-cov__table'), html.indexOf('</table>'));
  assert.match(table, /class="ctnt-cov__note vfc-mis"[^>]*aria-label="194 saved · profile shows 154"><span class="n">154<\/span> on profile/);
});

test('r2: a non-counted reading (no lifetime count) neither sets the newest day nor rings a counted row', async () => {
  const html = await grid({ contentCoverage: { ...COV, reported: { facebook: { n: 20, day: '2026-10-07' }, instagram: { n: 400, day: '2026-10-05' }, tiktok: { n: 274, day: '2026-10-05' } } } });
  const table = html.slice(html.indexOf('ctnt-cov__table'), html.indexOf('</table>'));
  assert.doesNotMatch(table, /sv-logo--behind/);
  assert.doesNotMatch(table, /Facebook, profile read/);
});

test('r2: card footer prints the metric, the platform rides in title and screen-reader text', async () => {
  const html = await grid({});
  // 1.9 Task 7: the card's one figure is a kit stat; its platform rides in the
  // number host's label (the number menu and pin say it).
  assert.match(html, /<span class="kit-stat__label">(?:Views|Likes|Vs usual)<\/span>/);
  assert.match(html, /data-num-label="(?:Views|Likes|Vs usual), [A-Z][^"]*"/);
  assert.doesNotMatch(html, /each account’s day is on its logo/);
});
