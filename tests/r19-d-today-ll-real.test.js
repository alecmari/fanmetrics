'use strict';

// tests/r19-d-today-ll-real.test.js — Today live-look fix wave, commit 2: the
// capture tile agrees with Coverage; marks, covers and doors are real.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  return {
    cap: await import(url('screens/today/widgets/desk-capture.js')),
    cov: await import(url('screens/today/widgets/desk-coverage.js')),
    changed: await import(url('screens/today/widgets/desk-changed.js')),
    since: await import(url('screens/today/widgets/desk-since.js')),
    sinceA: await import(url('adapters/today-since-adapter.js')),
  };
}

const chip = (platform, grade, extra = {}) => ({ platform, name: platform[0].toUpperCase() + platform.slice(1), grade, lane: 'auto', accounts: 1, ...extra });
// One artist, two sources never captured, an empty capture queue.
const BRIEF = { coverageByArtist: [{ artistId: 'a', artistName: 'Demo Band Two',
  chips: [chip('instagram', 'current', { ageDays: 1 }), chip('tiktok', 'missing'), chip('youtube', 'missing')] }], missing: [] };

// ── the capture tile and Coverage share one count ────────────────────────────

test('one function counts the sources that need a capture, never-captured ones included', async () => {
  const { cap } = await mods();
  assert.equal(cap.sourcesNeedingCapture(BRIEF.coverageByArtist, { artistId: 'a' }), 2);
  assert.equal(cap.sourcesNeedingCapture(BRIEF.coverageByArtist, { artistId: 'zzz' }), 0);
  assert.equal(cap.sourcesNeedingCapture(null, { artistId: 'a' }), null, 'not read is a gap, never 0');
});

test('the capture tile never says up to date while Coverage counts sources that need a capture', async () => {
  const { cap, cov } = await mods();
  const queue = { items: [], upToDate: { line: 'Every source is up to date.' } };
  const html = cap.deskCaptureBody(queue, { artistId: 'a', role: 'writer', artistName: 'Demo Band Two', coverage: BRIEF.coverageByArtist });
  assert.doesNotMatch(html, /up to date/);
  // Live look 2: the count is the tile's headline (Need a capture, 2).
  assert.match(html, /kit-stat__label">Need a capture<[\s\S]*data-roll="2"/);
  const grid = cov.deskCoverageBody(cov.coverageGrid(BRIEF, { artistId: 'a' }), { size: '2x1' });
  assert.match(grid, /2 need a capture/, 'the same count on Coverage');
  // With nothing to capture anywhere, the line is said.
  const done = { coverageByArtist: [{ artistId: 'a', artistName: 'Demo Band Two', chips: [chip('instagram', 'current', { ageDays: 1 })] }] };
  const ok = cap.deskCaptureBody(queue, { artistId: 'a', role: 'writer', coverage: done.coverageByArtist });
  assert.match(ok, /Every source is up to date\./);
});

// ── doors ────────────────────────────────────────────────────────────────────

function registeredRoutes() {
  const out = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/registerScreen\(\s*'([a-z-]+)'/g)) out.add(m[1]);
      }
    }
  };
  walk(path.join(ROOT, 'screens'));
  return out;
}

test('every route a Today desk tile opens is a registered route, never a rehomed alias', async () => {
  const router = await import(url('router/index.js')).catch(() => null);
  const rehomed = router && router.REHOMED_ROUTES ? Object.keys(router.REHOMED_ROUTES)
    : Object.keys({ trends: 1, compare: 1, export: 1, calendar: 1, timeline: 1, dashboard: 1, discography: 1, 'release-detail': 1, playlisting: 1, posts: 1, 'post-detail': 1 });
  const routes = registeredRoutes();
  const dir = path.join(ROOT, 'screens', 'today', 'widgets');
  const found = [];
  for (const f of fs.readdirSync(dir).filter((n) => /^desk-.*\.js$/.test(n))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/(?:\broute: '|data-route=")([a-z-]+)['"]/g)) found.push([f, m[1]]);
  }
  assert.ok(found.length >= 5);
  for (const [f, r] of found) {
    assert.ok(routes.has(r), f + ': ' + r + ' is a registered route');
    assert.ok(!rehomed.includes(r), f + ': ' + r + ' is not a rehomed alias');
  }
  const next = fs.readFileSync(path.join(dir, 'desk-next.js'), 'utf8');
  assert.match(next, /route: 'event-calendar'/);
});

// ── platform marks ───────────────────────────────────────────────────────────

test('Coverage heads draw each platform’s mark and are named in words', async () => {
  const { cov } = await mods();
  const html = cov.deskCoverageBody(cov.coverageGrid(BRIEF, { artistId: 'a' }), { size: '2x1' });
  const head = html.slice(html.indexOf('<thead>'), html.indexOf('</thead>'));
  for (const [key, name] of [['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['youtube', 'YouTube']]) {
    const th = new RegExp('<th scope="col"[^>]*>(?:(?!</th>)[\\s\\S])*data-platform="' + key + '"(?:(?!</th>)[\\s\\S])*</th>').exec(head);
    assert.ok(th, key + ' head');
    assert.match(th[0], new RegExp('aria-label="' + name + '"'));
    assert.match(th[0], /<span class="kit-ptile__mark" aria-hidden="true"><svg/, key + ': the mark is drawn');
  }
});

test('an Audience row names its service in words as well as by mark', async () => {
  const { changed } = await mods();
  const series = (pairs) => ({ points: pairs.map(([date, value]) => ({ date, value })) });
  const trends = { platforms: [
    { platformKey: 'instagram', basePlatform: 'instagram', label: 'demotwo', followerSeries: series([['2026-11-01', 90], ['2026-11-08', 100], ['2026-11-15', 130]]) },
  ] };
  const html = changed.deskChangedBody({ accountId: 'a', artistName: 'Demo Band Two', trends }, { cfg: { tab: 'audience' }, size: '2x1' });
  const li = /<li class="dk-chg"[\s\S]*?<\/li>/.exec(html)[0];
  assert.match(li, /<span class="kit-ptile__mark" aria-hidden="true"><svg/);
  assert.match(li, /class="dk-chg__sub">Instagram · /);
});

test('Since draws each platform’s mark', async () => {
  const { since, sinceA } = await mods();
  const vm = sinceA.sinceModel({ ok: true, accountId: 'a', since: '2026-11-05T18:00:00.000Z', sinceBasis: 'last-capture', fromDate: '2026-11-05', toDate: '2026-11-09', newCaptures: 2, text: '', leftOut: [],
    stats: [{ key: 'followers', from: 1, to: 5, change: 4, platforms: ['instagram'], byPlatform: [{ platformKey: 'instagram', from: 1, to: 5, change: 4 }] },
      { key: 'streams', from: null, to: null, change: null, platforms: [], byPlatform: [] },
      { key: 'listeners', from: null, to: null, change: null, platforms: [], byPlatform: [] }] });
  const html = since.deskSinceBody(vm, { size: '1x1', accountId: 'a' });
  assert.match(html, /data-platform="instagram"><span class="kit-ptile__mark" aria-hidden="true"><svg/);
});

// ── covers ───────────────────────────────────────────────────────────────────

test('a cover is never loaded from a remote address on Today', async () => {
  const { changed } = await mods();
  const releases = [{ id: 'r1', title: 'Paper Lanterns', artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/a/600x600bb.jpg', totalNum: 5000, total: '5,000',
    combinedGain: { gain: 100, fromDate: '2026-11-08', toDate: '2026-11-15' }, spark: [1, 2] }];
  const html = changed.deskChangedBody({ accountId: 'a', artistName: 'Elias', releases }, { cfg: { tab: 'releases' }, size: '2x1' });
  assert.doesNotMatch(html, /<img[^>]*src="https?:/);
  assert.doesNotMatch(html, /url\(\s*['"]?https?:/);
  const local = changed.deskChangedBody({ accountId: 'a', artistName: 'Elias', releases: [{ ...releases[0], artworkUrl: 'sa-cover://' + 'a'.repeat(40) }] }, { cfg: { tab: 'releases' }, size: '2x1' });
  assert.match(local, /<img[^>]*src="sa-cover:\/\/a{40}"/, 'the app’s own cover resource is drawn');
});

// ── the lifetime sub line ────────────────────────────────────────────────────

test('a release row as the discography adapter shapes it keeps its "≈ … lifetime" sub line', async () => {
  const { changed } = await mods();
  // The adapter's `total` is a formatted string; the number is `totalNum`.
  const releases = [{ id: 'r1', title: 'Low Tide', artworkUrl: null, total: '612,000', totalNum: 612000,
    combinedLifetime: { value: 612000, platforms: ['spotify', 'applemusic', 'youtubemusic'] },
    combinedGain: { gain: 1155, fromDate: '2026-11-09', toDate: '2026-11-16' }, spark: [1, 2, 3] }];
  const html = changed.deskChangedBody({ accountId: 'a', artistName: 'Demo Band Two', releases }, { cfg: { tab: 'releases' }, size: '2x1' });
  assert.match(html, /class="dk-chg__sub">Nov 9 → Nov 16 · ≈ 612,000 lifetime</);
});
