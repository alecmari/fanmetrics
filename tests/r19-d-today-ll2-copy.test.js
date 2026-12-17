'use strict';

// tests/r19-d-today-ll2-copy.test.js — 1.9 Plan D, Today live look 2, the
// second commit: What changed shows two compact rows at its default size (2x1)
// with every honesty mark and source trigger kept on each row; nothing is said
// twice (Next up's title, the hero's "Streams gained", the desk tiles' own
// "need a capture" freshness line).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);
const css = () => fs.readFileSync(path.join(ROOT, 'styles', '22-today-desk.css'), 'utf8');

const series = (pairs) => ({ points: pairs.map(([date, value]) => ({ date, value })) });
const acct = (k, label, from, to) => ({
  platformKey: k, basePlatform: k, label,
  followerSeries: series([['2026-11-01', from - 5], ['2026-11-08', from], ['2026-11-15', to]]),
});
const DATA = {
  mode: 'one', accountId: 'a', artistName: 'Juniper Vale', releases: [], posts: [], unusual: [],
  trends: { platforms: [
    acct('tiktok', '@junipervale.tt', 800, 2800),
    acct('youtubemusic', 'Juniper Vale (YouTube Music)', 41000, 42000),
    acct('instagram', '@junipervale', 12000, 12412),
  ] },
};

async function changed() {
  await import(url('screens/today/widgets/index.js'));
  return import(url('screens/today/widgets/desk-changed.js'));
}

const rowsOf = (html) => html.split('<li class="dk-chg"').slice(1);

test('What changed at 2x1: two rows and the "and N more" door', async () => {
  const { deskChangedRender, CHANGED_ROW_CAPS } = await changed();
  assert.equal(CHANGED_ROW_CAPS['2x1'], 2);
  const html = deskChangedRender(DATA, { cfg: { tab: 'audience' } }, { size: '2x1' });
  assert.equal(rowsOf(html).length, 2);
  assert.match(html, /and 1 more/);
});

test('every drawn row keeps its number menu and source trigger; a rounded service keeps ≈ and has no chip', async () => {
  const { deskChangedRender } = await changed();
  const html = deskChangedRender(DATA, { cfg: { tab: 'audience' } }, { size: '2x2' });
  const rows = rowsOf(html);
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.match(r, /data-num="today-changed:a:/);
    assert.match(r, /data-num-label="[^"]*Juniper Vale, [^"]*→[^"]*"/, 'names its artist and window');
    assert.match(r, /class="kit-source-trigger"/);
  }
  const ytm = rows.find((r) => /data-key="youtubemusic:/.test(r));
  assert.match(ytm, /≈\s42K/);
  assert.doesNotMatch(ytm, /kit-stat__foot/);
  const tt = rows.find((r) => /data-key="tiktok:/.test(r));
  assert.match(tt, /kit-stat__foot/, 'an exact service keeps its change chip');
});

test('the compact row: one line for name, spark and figure, the sub line under them', () => {
  const s = css();
  assert.match(s, /\.dk-chg \{[^}]*grid-template-areas: "th ti sp nu" "th su su su"/);
  assert.match(s, /\.dk-chg__name \{ display: contents; \}/);
  assert.match(s, /\.dk-chg__num \.kit-stat \{[^}]*flex-direction: row/);
});

test('the desk tiles do not repeat the coverage line in their foot', () => {
  assert.match(css(), /\.wcard\[data-tpl\^="desk-"\] \.wfresh \{ display: none; \}/);
});

test('Next up says the title once: the echo drops its own "name, day" opening', async () => {
  await import(url('screens/today/widgets/index.js'));
  const { echoRest } = await import(url('screens/today/widgets/desk-next.js'));
  assert.equal(echoRest('Denver, Dec 3 · 412 Spotify listeners · 3 fans asked', 'Denver'), '412 Spotify listeners · 3 fans asked');
  assert.equal(echoRest('Denver, Dec 3 · 412 Spotify listeners', 'Denver at the Ogden'), 'Denver · 412 Spotify listeners');
  assert.equal(echoRest('Denver, Dec 3', 'Denver'), '');
  assert.equal(echoRest('No comma here', 'Denver'), 'No comma here');
});

test('the hero stat label is the artist, not "Streams gained" a second time', () => {
  const src = fs.readFileSync(path.join(ROOT, 'screens', 'today', 'widgets', 'desk-streams.js'), 'utf8');
  assert.match(src, /const label = who \|\| 'Streams gained';/);
});

test('measured fits at 2x1: the "and N more" door, Coverage\'s map line and Unusual moves\' figure stay inside the frame', () => {
  const s = css();
  assert.match(s, /\.dk-chgs \{[^}]*gap: var\(--space-1\)/);
  assert.match(s, /\.dk-chg \{[^}]*padding-block: 0;/);
  assert.match(s, /\.desk-cov \{[^}]*gap: calc\(var\(--space-1\) \/ 2\)/);
  assert.match(s, /\.desk-cov-grid th, \.desk-cov-grid td \{ padding: calc\(var\(--space-1\) \/ 2\);/);
  assert.match(s, /\.dk-um__chip \.kit-stat \{[^}]*padding: 0;/);
});

test('measured fits at 1x1 and in the artist column: the capture count is one line, the coverage artist cell gives way to the meters', () => {
  const s = css();
  assert.match(s, /\.dk-cap__count \.kit-stat \{[^}]*flex-direction: row;[^}]*padding: 0;/);
  assert.match(s, /\.dk-cap \{[^}]*gap: var\(--space-1\)/);
  assert.match(s, /\.desk-cov-grid tbody td:first-child, \.desk-cov-grid thead th:first-child \{ width: 100%; max-width: 0; \}/);
  assert.match(s, /\.desk-cov-counts \{ overflow: hidden; text-overflow: ellipsis; \}/);
});
