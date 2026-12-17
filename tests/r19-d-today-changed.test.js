'use strict';

// tests/r19-d-today-changed.test.js — 1.9 Plan D, Today Task 8: What changed.
// Three tabs (Releases, Posts, Audience) in the tile head, the current tab
// remembered on the tile; one row shape on every tab (thumb, name, spark,
// change chip); Audience ordered by the size of the change, never adding
// accounts, and leaving out a move Unusual moves already shows; a rounded
// service shows "≈" on its figure and no change chip; no weekly bars on the
// tile. A tab switch is a view switch: it is not undoable and it does not
// break an older board undo.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

const series = (pairs) => ({ points: pairs.map(([date, value]) => ({ date, value })) });
const acct = (platformKey, label, from, to, base) => ({
  platformKey, basePlatform: base || platformKey, label,
  followerSeries: series([['2026-11-01', from - 5], ['2026-11-08', from], ['2026-11-15', to]]),
});

const DATA = {
  mode: 'one', accountId: 'a', artistName: 'Juniper Vale',
  releases: [
    { id: 'r1', title: 'Low Tide', artworkUrl: null, total: 410000, combinedGain: { gain: 1200, fromDate: '2026-11-08', toDate: '2026-11-15' }, spark: [1, 2, 4, 7] },
    { id: 'r2', title: 'Ember', artworkUrl: null, total: 90000, combinedGain: { gain: 300, fromDate: '2026-11-08', toDate: '2026-11-15' }, spark: [1, 2, 2, 3] },
    { id: 'r3', title: 'Quiet', artworkUrl: null, total: 5000, combinedGain: { gain: null }, spark: [] },
  ],
  trends: { platforms: [
    acct('spotify', 'Spotify', 4700, 4712),
    acct('instagram', '@junipervale', 12000, 12412),
    acct('youtube', 'Juniper Vale (YouTube)', 3000, 3096),
    acct('tiktok', '@junipervale.tt', 800, 2800),
    acct('youtubemusic', 'Juniper Vale (YouTube Music)', 41000, 42000),
  ] },
  posts: [
    { i: 0, pk: 'instagram', bp: 'instagram', handle: '@junipervale', date: '2026-11-14', value: 5400, metric: 'views', caption: 'New single <out> Friday' },
    { i: 1, pk: 'tiktok', bp: 'tiktok', handle: '@junipervale.tt', date: '2026-11-15', value: 22000, metric: 'views', caption: '' },
  ],
  unusual: [],
};

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const changed = await import(url('screens/today/widgets/desk-changed.js'));
  const board = await import(url('screens/today/board.js'));
  const ctx = await import(url('screens/today/desk-context.js'));
  return { ...changed, board, ctx };
}

test('three tabs, one pill, the current tab remembered on the tile, drawn in the head and not the body', async () => {
  const { deskChangedHead, deskChangedRender } = await mods();
  const head = deskChangedHead(DATA, { cfg: { tab: 'posts' }, iid: 'desk-changed#1' });
  assert.match(head, /role="tablist"[^>]*aria-label="What changed"/);
  assert.match(head, /aria-selected="true"[^>]*data-action="desk-changed-tab"[^>]*data-value="posts"/);
  assert.match(head, /data-wid="desk-changed#1"/);
  const body = deskChangedRender(DATA, { cfg: { tab: 'posts' } });
  assert.match(body, /kit-tray__head[\s\S]*role="tablist"/);
  const inBody = body.slice(body.indexOf('class="wbody"'));
  assert.doesNotMatch(inBody, /role="tablist"/);
});

test('Releases rows lead with cover art, Posts and Audience rows with a platform tile', async () => {
  const { deskChangedRender } = await mods();
  assert.match(deskChangedRender(DATA, { cfg: { tab: 'releases' } }), /kit-cover[^>]*>[\s\S]*Low Tide/);
  assert.match(deskChangedRender(DATA, { cfg: { tab: 'posts' } }), /kit-ptile[\s\S]*@junipervale/);
  assert.match(deskChangedRender(DATA, { cfg: { tab: 'audience' } }), /kit-ptile[\s\S]*@junipervale/);
});

test('every tab has one row shape and no weekly bars', async () => {
  const { deskChangedRender } = await mods();
  for (const tab of ['releases', 'posts', 'audience']) {
    const html = deskChangedRender(DATA, { cfg: { tab } });
    const rows = html.match(/<li class="dk-chg"[^>]*data-row/g) || [];
    assert.ok(rows.length >= 1, tab);
    assert.doesNotMatch(html, /ck--weekly|ck-wk__bar|kit-weekly|wk-bar/, tab);
    assert.doesNotMatch(html, /class="[^"]*bar-top/, tab);
  }
});

test('Releases: ordered by the gain, a release with no measured gain is left out, never 0', async () => {
  const { deskChangedRender } = await mods();
  const html = deskChangedRender(DATA, { cfg: { tab: 'releases' } }, { size: '2x2' });
  const keys = [...html.matchAll(/data-key="release:([a-z0-9]+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['r1', 'r2']);
  assert.match(html, /\+1,200/);
  assert.doesNotMatch(html, /Quiet/);
});

test('Audience rows are ordered by the size of the change, usual or not, and never added', async () => {
  const { deskChangedRender, audienceRowsModel } = await mods();
  // +2,000, +412, +96, +12; the rounded service has no change and comes last
  assert.deepEqual(audienceRowsModel(DATA.trends, { unusual: [] }).map((r) => r.platformKey), ['tiktok', 'instagram', 'youtube', 'spotify', 'youtubemusic']);
  // Live look 2: 2x2 draws the first five (CHANGED_ROW_CAPS).
  const html = deskChangedRender(DATA, { cfg: { tab: 'audience' } }, { size: '2x2' });
  const keys = [...html.matchAll(/data-key="([a-z]+):(?:followers|subscribers)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['tiktok', 'instagram', 'youtube', 'spotify', 'youtubemusic']);
  assert.doesNotMatch(html, /2,520|2520/, 'never the sum of the accounts');
});

test('Audience never repeats a move Unusual moves shows', async () => {
  const { deskChangedRender } = await mods();
  const data = { ...DATA, unusual: [{ platformKey: 'tiktok', measure: 'followers' }] };
  const html = deskChangedRender(data, { cfg: { tab: 'audience' } });
  assert.doesNotMatch(html, /data-key="tiktok:followers"/);
  assert.match(html, /data-key="instagram:followers"/);
});

test('the Unusual moves list is read from the brief for this artist', async () => {
  const { unusualFromBrief } = await mods();
  // The read model's cards carry their series as `id` (weekly-brief-read-model
  // _seriesCard), with the `distance` the Unusual moves bars are drawn from.
  const brief = { whatChanged: {
    top: { id: 'audience:tiktok', kind: 'followers', distance: 3, artistId: 'a' },
    more: [{ id: 'audience:youtube', kind: 'subscribers', distance: 2, artistId: 'a' }, { id: 'audience:instagram', kind: 'followers', distance: 1, artistId: 'b' }],
    also: [{ id: 'streams:spotify', kind: 'streams', artistId: 'a' }],
  } };
  assert.deepEqual(unusualFromBrief(brief, 'a'), [{ platformKey: 'tiktok', measure: 'followers' }, { platformKey: 'youtube', measure: 'subscribers' }]);
  assert.deepEqual(unusualFromBrief(null, 'a'), []);
});

test('a rounded service row shows ≈ on its figure and no change chip', async () => {
  const { audienceRowsModel, deskChangedRender } = await mods();
  const rows = audienceRowsModel(DATA.trends, { unusual: [] });
  const ytm = rows.find((r) => r.platformKey === 'youtubemusic');
  assert.ok(ytm, 'the rounded service keeps its row');
  assert.equal(ytm.change, null);
  assert.equal(ytm.rounded, true);
  const two = { ...DATA, trends: { platforms: DATA.trends.platforms.filter((p) => p.platformKey === 'spotify' || p.platformKey === 'youtubemusic') } };
  const html = deskChangedRender(two, { cfg: { tab: 'audience' } }, { size: '2x2' });
  const li = /<li class="dk-chg"[^>]*data-key="youtubemusic:[a-z]+"[\s\S]*?<\/li>/.exec(html)[0];
  assert.match(li, /≈ 42K|≈ 42K|≈ 42,000/);
  assert.doesNotMatch(li, /kit-stat__delta/);
});

test('two rows at 2x1, five at 2x2, then "and N more" (live look 2)', async () => {
  const { deskChangedRender } = await mods();
  const small = deskChangedRender(DATA, { cfg: { tab: 'audience' } }, { size: '2x1' });
  assert.equal((small.match(/<li class="dk-chg"/g) || []).length, 2);
  assert.match(small, /and 3 more/);
  const big = deskChangedRender(DATA, { cfg: { tab: 'audience' } }, { size: '2x2' });
  assert.equal((big.match(/<li class="dk-chg"/g) || []).length, 5);
  assert.doesNotMatch(big, /and \d+ more/);
});

test('every number names its artist and window', async () => {
  const { deskChangedRender } = await mods();
  const html = deskChangedRender(DATA, { cfg: { tab: 'releases' } });
  assert.match(html, /data-num-account="a"/);
  const label = /data-num-label="([^"]*)"/.exec(html)[1];
  assert.match(label, /Juniper Vale/); assert.match(label, /Nov 8 → Nov 15/);
});

test('the owner’s caption is a quote and every value is escaped', async () => {
  const { deskChangedRender } = await mods();
  const html = deskChangedRender(DATA, { cfg: { tab: 'posts' } }, { size: '2x2' });
  assert.match(html, /“New single &lt;out&gt; Friday”/);
  assert.doesNotMatch(html, /<out>/);
});

test('each tab has its own empty line, and an unread lane is not "none"', async () => {
  const { deskChangedRender } = await mods();
  const none = { ...DATA, releases: [], posts: [], trends: { platforms: [] } };
  assert.match(deskChangedRender(none, { cfg: { tab: 'releases' } }), /No release has a measured gain yet\./);
  assert.match(deskChangedRender(none, { cfg: { tab: 'posts' } }), /No posts read for this artist yet\./);
  assert.match(deskChangedRender(none, { cfg: { tab: 'audience' } }), /No account has two readings from the same source yet\./);
  const unread = { ...DATA, releases: null, posts: null, trends: null };
  for (const tab of ['releases', 'posts', 'audience']) {
    const html = deskChangedRender(unread, { cfg: { tab } });
    assert.match(html, /kit-gap|could not be read|not read yet/i, tab);
    assert.doesNotMatch(html, /No release has|No posts read|No account has/, tab);
  }
});

test('a usual week keeps its usual-week words', async () => {
  const { cardWeeklyModel } = await mods();
  const { weeklyUsualWords } = await import(url('components/chart-kernel.js'));
  const pts = [['2026-08-23', 100], ['2026-08-30', 200], ['2026-09-06', 300], ['2026-09-13', 400], ['2026-09-20', 500], ['2026-09-27', 600]]
    .map(([date, value]) => ({ date, value }));
  const m = cardWeeklyModel({ kind: 'release', platform: 'spotify', evidence: { points: pts, window: { from: '2026-08-23', to: '2026-09-27' } } });
  assert.ok(m && m.ok);
  assert.match(weeklyUsualWords(m), /\+100\b/);
});

test('the template: single instance, sizes 2x1 and 2x2, holds its place, a tab knob', async () => {
  const { board } = await mods();
  const def = board.getWidget('desk-changed');
  assert.equal(def.title, 'What changed');
  assert.deepEqual(def.sizes, ['2x1', '2x2']);
  assert.equal(def.defaultSize, '2x1');
  assert.equal(def.multi, false);
  assert.equal(def.quiet, false);
  assert.equal(typeof def.headActions, 'function');
  const knob = def.cfgSchema.find((k) => k.key === 'tab');
  assert.ok(knob && knob.view === true, 'the tab is a view knob');
  assert.ok(board.visibleTpls().includes('desk-changed'));
});

// ── the tab verb and the board undo (review M-i) ─────────────────────────────

const { KitDocument, mount, install } = require('./helpers/kit-dom');
const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const furl = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const BOARDS_KEY = 'today.boards.v1';
const ARTISTS = [{ id: 'ws-a', name: 'Artist A' }];
const realSetTimeout = globalThis.setTimeout;
const unref = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };
let fresh = 0;

async function boot(items) {
  const U = await import(furl('core', 'undo-stack.js'));
  const P = await import(furl('screens', 'today', 'persistence.js'));
  const doc = new KitDocument();
  await mount(doc, '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>');
  const record = { v: 1, lv: P.BOARD_LAYOUT_VERSION, seq: 500, chrome: 'hairline', chromeBy: {}, boards: { 'ws-a': items }, mig: [] };
  const values = new Map([[BOARDS_KEY, JSON.stringify(record)]]);
  const storage = { getItem: (k) => (values.has(k) ? values.get(k) : null), setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k) };
  const restore = install(doc, { localStorage: storage, setTimeout: (fn, ms, ...a) => unref(realSetTimeout(fn, ms, ...a)) });
  fresh += 1;
  const H = await import(furl('screens', 'today', 'handlers.js') + '?today-changed=' + fresh);
  U.clearUndo();
  H.initBoard({ artists: ARTISTS, activeArtistId: 'ws-a' });
  return { H, U, restore, stored: () => JSON.parse(values.get(BOARDS_KEY)).boards['ws-a'] };
}

test('a tab switch is remembered on the tile, is not undoable, and an older board undo still works after it', async () => {
  const { H, U, restore, stored } = await boot([
    { iid: 'desk-changed#401', tpl: 'desk-changed', size: '2x1', cfg: { tab: 'releases' } },
    { iid: 'streams#402', tpl: 'streams', size: '2x1', cfg: {} },
  ]);
  try {
    H.boardActions.remove({ dataset: { wid: 'streams#402' } }, undefined, 'click');
    assert.equal(U.canUndo(), true);
    H.boardActions['desk-changed-tab']({ dataset: { wid: 'desk-changed#401', value: 'audience' } }, undefined, 'click');
    const item = H.boardSnapshot().items.find((x) => x.iid === 'desk-changed#401');
    assert.equal(item.cfg.tab, 'audience');
    assert.equal(stored().find((x) => x.iid === 'desk-changed#401').cfg.tab, 'audience', 'remembered on the tile');
    // an unknown tab is refused, nothing moves
    H.boardActions['desk-changed-tab']({ dataset: { wid: 'desk-changed#401', value: 'nope' } }, undefined, 'click');
    assert.equal(H.boardSnapshot().items.find((x) => x.iid === 'desk-changed#401').cfg.tab, 'audience');
    const r = await U.undoLast();
    assert.equal(r.ok, true, 'the remove is still undoable after a tab switch: ' + r.reason);
    assert.deepEqual(H.boardSnapshot().items.map((x) => x.tpl), ['desk-changed', 'streams']);
    assert.equal(H.boardSnapshot().items.find((x) => x.iid === 'desk-changed#401').cfg.tab, 'audience', 'the undo keeps the tab the person is looking at');
    assert.equal(U.canUndo(), false, 'the tab switch pushed nothing');
  } finally { restore(); U.clearUndo(); }
});

// ── T7 review fix wave: I1, I2, M5 ───────────────────────────────────────────

// The real read-model shape (review probe I1): Spotify 10,000 → 12,000 and
// YouTube Music 500,000 → 600,000. The release's lifetime (`total`, the
// combined lifetime) adds every lane, the rounded one included; the counted
// gain leaves YouTube Music out.
const relWith = (platforms, extra = {}) => ({
  id: 'r7', title: 'Harbour', artworkUrl: null, total: 612000,
  combinedLifetime: { value: 612000, platforms },
  combinedGain: { gain: 1000, fromDate: '2026-11-08', toDate: '2026-11-15', includedPlatforms: ['spotify'] },
  spark: [600000, 611000, 612000],
  ...extra,
});
const relRow = (html) => /<li class="dk-chg"[^>]*data-key="release:r7"[\s\S]*?<\/li>/.exec(html)[0];

test('What changed › Releases: the figure is the gain, with no percent built from the lifetime', async () => {
  const { deskChangedRender } = await mods();
  const html = deskChangedRender({ ...DATA, releases: [relWith(['spotify', 'youtubemusic'])] }, { cfg: { tab: 'releases' } });
  const li = relRow(html);
  assert.match(li, /data-num-value="1000"/);
  assert.match(li, /kit-stat__value[\s\S]*\+1,000/);
  assert.doesNotMatch(li, /%/, 'no percent: the kit would build one from a lifetime and a gain over different services');
  assert.doesNotMatch(li, /kit-stat__delta/);
  assert.doesNotMatch(li, /\(\+0\.2%\)/);
});

test('What changed › Releases: the lifetime is in the sub line, with ≈ only when a rounded service is in it', async () => {
  const { deskChangedRender } = await mods();
  for (const key of ['youtubemusic', 'youtubeMusic', 'youtube_music']) {
    const li = relRow(deskChangedRender({ ...DATA, releases: [relWith(['spotify', key])] }, { cfg: { tab: 'releases' } }));
    assert.match(li, /class="dk-chg__sub">[^<]*≈\s612,000 lifetime/, key);
  }
  const plain = relRow(deskChangedRender({ ...DATA, releases: [relWith(['spotify', 'applemusic'])] }, { cfg: { tab: 'releases' } }));
  assert.match(plain, /class="dk-chg__sub">[^<]*612,000 lifetime/);
  assert.doesNotMatch(plain, /≈/);
});

test('What changed › Releases: a missing gain draws no figure, never zero', async () => {
  const { deskChangedRender } = await mods();
  const html = deskChangedRender({ ...DATA, releases: [relWith(['spotify'], { combinedGain: { gain: null } }), DATA.releases[0]] }, { cfg: { tab: 'releases' } });
  assert.doesNotMatch(html, /data-key="release:r7"/);
  // (a rolled number always holds a 0 digit column, so look at the values)
  assert.doesNotMatch(html, /data-num-value="0"|aria-label="\+?0, where|612,000/);
});

test('every What changed row keeps its source within reach', async () => {
  const { deskChangedRender, ctx } = await mods();
  const data = { ...DATA, releases: [relWith(['spotify', 'youtubemusic']), ...DATA.releases] };
  for (const tab of ['releases', 'posts', 'audience']) {
    const html = deskChangedRender(data, { cfg: { tab } }, { size: '2x2' });
    const rows = html.match(/<li class="dk-chg"[\s\S]*?<\/li>/g) || [];
    assert.ok(rows.length >= 2, tab);
    for (const li of rows) {
      const src = /data-num-src="([^"]+)"/.exec(li);
      assert.ok(src, tab + ': the number names its source card');
      assert.ok(ctx.deskSourceCards().has(src[1]), tab + ': the card is registered for ' + src[1]);
      const trig = /aria-label="([^"]+), where this number came from"/.exec(li);
      assert.ok(trig, tab + ': the figure is a source trigger');
      assert.match(li, new RegExp('data-pop="src:' + src[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"'));
      assert.match(trig[1], /\d/, tab + ': the trigger is named by its figure');
    }
  }
  const rel = relRow(deskChangedRender(data, { cfg: { tab: 'releases' } }, { size: '2x2' }));
  assert.match(rel, /aria-label="\+1,000, where this number came from"/);
});

test('with All artists What changed says whose rows they are; with one artist it does not', async () => {
  const { deskChangedRender } = await mods();
  for (const tab of ['releases', 'posts', 'audience']) {
    assert.match(deskChangedRender({ ...DATA, allArtists: true }, { cfg: { tab } }), /For Juniper Vale\./, tab);
    assert.doesNotMatch(deskChangedRender({ ...DATA, allArtists: false }, { cfg: { tab } }), /For Juniper Vale\./, tab);
  }
});
