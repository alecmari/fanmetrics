'use strict';

// Plan D Releases, Task 6: remix and live versions fold under the original
// (display only; Decision 2, ruling 7, design review S6, Review focus 3).
//
// Fixture: "Home" (+900), "Home (Live at KEXP)" (+120), "Home (Cosmo Remix)"
// (+40), Spotify only. Folding hides no release and sums nothing: every
// release keeps its own figures and stays reachable.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');
const { KitDocument, mount, install } = require('./helpers/kit-dom.js');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-home';

globalThis.localStorage = globalThis.localStorage || {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};

function rel(id, title, gain, lifetime, extra = {}) {
  const base = streams({ spotify: { lifetime, gain } });
  return { id, releaseId: id, title, line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-10-01T00:00:00Z', ...base, ...extra };
}
function home({ remixGain = 40, remixLife = 1400 } = {}) {
  return [
    rel('r-home', 'Home', 900, 50000),
    rel('r-live', 'Home (Live at KEXP)', 120, 3000),
    rel('r-remix', 'Home (Cosmo Remix)', remixGain, remixLife),
  ];
}

async function vmOf(releases) {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const report = buildCatalogReport({ releases, readings: [], today: '2026-11-17' });
  return { releases, report, reportState: 'ok', serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }] };
}

const CTX = { activeArtistId: ACC, artistName: 'Home Artist', collectRole: 'writer', mediaCache: {} };

async function render(releases, { sort = 'week', view = 'grid', ctx = CTX } = {}) {
  const { renderDiscographyView, setCatalogReleasesViewMode } = await import(url('screens/music/catalog/view.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogPlatformFilter('all');
  setCatalogReleasesViewMode(view);
  return renderDiscographyView(await vmOf(releases), { ...ctx, discographySort: sort, catalogViewMode: 'compact' });
}

const cards = (html) => [...html.matchAll(/<div class="catgr-card[^"]*"[^>]*data-peek-id="([^"]*)"[\s\S]*?(?=<div class="catgr-card|<\/div>\s*<\/div>\s*<\/section>|$)/g)]
  .map((m) => ({ id: m[1], html: m[0] }));
const ids = (html) => cards(html).map((c) => c.id);
const disclosure = (html) => /<button[^>]*data-action="catalog-versions-toggle"[^>]*>[\s\S]*?<\/button>/.exec(html);
const text = (h) => String(h || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const countChip = (html) => {
  const m = /id="catr-rel"[\s\S]*?class="pa-chip[^"]*"[^>]*>([\s\S]*?)<\/span>\s*<\/span>/.exec(html)
    || /(\d+ releases?[^<]*)/.exec(html);
  return text(m ? m[1] : '');
};

test('versionStem and versionKind read only a version tail', async () => {
  const { versionStem, versionKind } = await import(url('adapters/music-versions.js'));
  assert.equal(versionStem('Home (Live at KEXP)'), 'home');
  assert.equal(versionStem('Home - Remix'), 'home');
  assert.equal(versionStem('Mixtape Summer'), null);
  assert.equal(versionStem('Home'), null);
  assert.equal(versionStem('Summer (Mixtape)'), null, 'mix is a whole word');
  assert.equal(versionStem('Home [Acoustic]'), 'home');
  assert.equal(versionKind('Home (Live at KEXP)'), 'Live');
  assert.equal(versionKind('Home (Cosmo Remix)'), 'Remix');
  assert.equal(versionKind('Home - Radio Edit'), 'Edit');
});

test('sort week: one "Home" card with its own +900, a closed disclosure naming the biggest version, the count chip', async () => {
  const { clearVersionsOpen } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const html = await render(home());
  assert.deepEqual(ids(html), ['r-home']);
  const c = cards(html)[0].html;
  assert.match(c, />\+900</);
  assert.doesNotMatch(c, /1,060/, 'the card is never the sum of the versions (the catalog hero is every release, 1,060)');
  const d = disclosure(c);
  assert.ok(d, 'the original card carries the disclosure');
  assert.match(d[0], /aria-expanded="false"/);
  assert.match(d[0], /catgr-raise/);
  assert.equal(text(d[0]), '2 versions · biggest +120, Sep 13 to Sep 20');
  assert.match(html, /3 releases · 2 shown under their original/);
});

test('pressing the disclosure re-renders with both versions as cards right after "Home"', async () => {
  const { clearVersionsOpen } = await import(url('adapters/music-versions.js'));
  const { catalogVersionActions } = await import(url('screens/music/catalog/view.js'));
  clearVersionsOpen();
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    let rendered = 0;
    const ctx = { ...CTX, _render: () => { rendered += 1; } };
    await mount(doc, await render(home()));
    const btn = doc.body.querySelector('[data-action="catalog-versions-toggle"]');
    assert.ok(btn);
    catalogVersionActions['catalog-versions-toggle'](btn, ctx, 'click');
    assert.equal(rendered, 1);
    const html = await render(home());
    assert.deepEqual(ids(html), ['r-home', 'r-live', 'r-remix']);
    assert.match(disclosure(html)[0], /aria-expanded="true"/);
    const [, live, remix] = cards(html);
    assert.match(live.html, />\+120</);
    assert.match(remix.html, />\+40</);
    assert.match(live.html, /<a class="catgr-open"[^>]*data-release-id="r-live"/);
    assert.match(remix.html, /<a class="catgr-open"[^>]*data-release-id="r-remix"/);
    assert.match(live.html, /<span class="kit-token__label">Live<\/span>/);
    assert.match(remix.html, /<span class="kit-token__label">Remix<\/span>/);
    assert.match(live.html, /version of “Home”/);
    assert.match(remix.html, /version of “Home”/);
    // the same [data-list-keys] region, as data-row items
    const region = /<div class="catgr" data-list-keys role="list">[\s\S]*$/.exec(html)[0];
    for (const id of ['r-live', 'r-remix']) assert.match(region, new RegExp(`data-row[^>]*data-peek-id="${id}"`));
    // closing again
    const doc2 = new KitDocument();
    install(doc2);
    await mount(doc2, html);
    catalogVersionActions['catalog-versions-toggle'](doc2.body.querySelector('[data-action="catalog-versions-toggle"]'), ctx, 'click');
    assert.deepEqual(ids(await render(home())), ['r-home']);
  } finally { restore(); clearVersionsOpen(); }
});

test('ruling 7: a remix that outgains its original under week or total is a top-level card, not folded', async () => {
  const { clearVersionsOpen } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const html = await render(home({ remixGain: 40120 }));
  assert.deepEqual(ids(html), ['r-remix', 'r-home']);
  assert.equal(text(disclosure(html)[0]), '1 version · +120, Sep 13 to Sep 20');
  assert.match(html, /3 releases · 1 shown under its original/);
  const total = await render(home({ remixGain: 40, remixLife: 90000 }), { sort: 'total' });
  assert.deepEqual(ids(total), ['r-remix', 'r-home']);
  assert.match(total, /3 releases · 1 shown under its original/);
});

test('ruling 7, sort az: all fold under "Home" and the disclosure names the biggest version', async () => {
  const { clearVersionsOpen } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const html = await render(home({ remixGain: 40120 }), { sort: 'az' });
  assert.deepEqual(ids(html), ['r-home']);
  assert.equal(text(disclosure(html)[0]), '2 versions · biggest +40,120, Sep 13 to Sep 20');
});

test('versions whose figures are all gaps: the disclosure reads "2 versions", never "biggest +0"', async () => {
  const { clearVersionsOpen } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const list = [rel('r-home', 'Home', 900, 50000), rel('r-live', 'Home (Live)', null, null), rel('r-remix', 'Home (Remix)', null, null)];
  const html = await render(list, { sort: 'az' });
  assert.equal(text(disclosure(html)[0]), '2 versions');
  assert.doesNotMatch(html, /biggest/);
});

test('the hero and catalogStreams are the same with and without the fold', async () => {
  const { catalogStreams, streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
  const list = home();
  const rows = list.map((r) => ({ ...r, streams: streamsFacts(r) }));
  assert.equal(catalogStreams(rows).gain, 1060);
  const hero = (h) => text(/<div class="gx-tot[\s\S]*?<\/div>/.exec(h)[0]);
  const { clearVersionsOpen, toggleVersionsOpen } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const closed = await render(list);
  toggleVersionsOpen('r-home');
  const open = await render(list);
  clearVersionsOpen();
  const unfolded = await render(home({ remixGain: 40120 }));
  assert.match(hero(closed), /1,060/);
  assert.equal(hero(closed), hero(open));
  assert.match(hero(unfolded), /41,140/);
});

test('"Intro (Remix)" with two "Intro" releases stays top-level; a grouped original keeps its version top-level', async () => {
  const { foldVersions } = await import(url('adapters/music-versions.js'));
  const two = [rel('a', 'Intro', 10, 100), rel('b', 'Intro', 5, 50), rel('c', 'Intro (Remix)', 1, 10)];
  assert.deepEqual(foldVersions(two, { sort: 'az' }).map((x) => [x.release.id, x.versions.length]), [['a', 0], ['b', 0], ['c', 0]]);
  const grouped = [rel('a', 'Home', 10, 100, { groupId: 'g1' }), rel('b', 'Home (Live)', 1, 10)];
  assert.deepEqual(foldVersions(grouped, { sort: 'az' }).map((x) => x.release.id), ['a', 'b']);
  const groupRow = [rel('g', 'Home', 10, 100, { isGroup: true }), rel('b', 'Home (Live)', 1, 10)];
  assert.deepEqual(foldVersions(groupRow, { sort: 'az' }).map((x) => x.versions.length), [0, 0]);
});

test('nothing is ever dropped: every release id is reachable from the page, closed or open (Review focus 3)', async () => {
  const { clearVersionsOpen, foldVersions } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const list = [...home(), rel('i1', 'Intro', 10, 100), rel('i2', 'Intro', 5, 50), rel('i3', 'Intro (Remix)', 1, 10), rel('x', 'Home (Live) (Remix)', 2, 20)];
  const entries = foldVersions(list, { sort: 'az' });
  const reach = new Set(entries.flatMap((x) => [x.release.id, ...x.versions.map((v) => v.id)]));
  assert.equal(reach.size, list.length);
  for (const view of ['grid', 'list']) {
    const html = await render(list, { sort: 'az', view });
    const seen = new Set([...html.matchAll(/data-(?:release-)?id="([^"]*)"/g)].map((m) => m[1]));
    for (const r of list) {
      const direct = seen.has(r.id);
      const folded = entries.some((x) => x.versions.some((v) => v.id === r.id) && seen.has(x.release.id));
      assert.ok(direct || folded, `${view}: ${r.id} is reachable`);
    }
  }
});

test('List: the original row carries the disclosure; opened versions follow as rows', async () => {
  const { clearVersionsOpen, toggleVersionsOpen } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const closed = await render(home(), { view: 'list' });
  const d = disclosure(closed);
  assert.ok(d, 'the list carries the disclosure');
  assert.equal(text(d[0]), '2 versions · biggest +120, Sep 13 to Sep 20');
  assert.doesNotMatch(closed, /data-release-id="r-live"/);
  toggleVersionsOpen('r-home');
  const open = await render(home(), { view: 'list' });
  // 1.9 Plan D Task 7: List is the kit table; opened versions are rows carrying data-version-of.
  const order = [...open.matchAll(/<tr class="kit-table__row" data-row="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['r-home', 'r-live', 'r-remix']);
  assert.equal((open.match(/data-version-of="r-home"/g) || []).length, 2);
  assert.match(open, /version of “Home”/);
  clearVersionsOpen();
});

test('a title with <img onerror> comes out escaped', async () => {
  const { clearVersionsOpen, toggleVersionsOpen } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const bad = '<img src=x onerror=alert(1)>';
  const list = [rel('o', bad, 900, 5000), rel('v', `${bad} (Live)`, 10, 100)];
  toggleVersionsOpen('o');
  for (const view of ['grid', 'list']) {
    const html = await render(list, { sort: 'az', view });
    assert.doesNotMatch(html, /<img src=x/);
    assert.match(html, /version of “&lt;img src=x onerror=alert\(1\)&gt;”/);
  }
  clearVersionsOpen();
});

// R3 review I1: the app puts focus back after a re-render through
// stableSelectorFor, which tells same-action buttons apart by a listed data-*
// key. Each disclosure names its original with data-id, so the second one's
// selector matches only the second one (grid and List).
test('two originals with versions: the second disclosure\'s stable selector matches only that button', async () => {
  const { clearVersionsOpen } = await import(url('adapters/music-versions.js'));
  const { stableSelectorFor } = await import(url('core/scroll-keeper.js'));
  clearVersionsOpen();
  const list = [...home(), rel('r-sky', 'Sky', 800, 40000), rel('r-sky-live', 'Sky (Live)', 30, 900)];
  const hadCss = typeof globalThis.CSS !== 'undefined';
  if (!hadCss) globalThis.CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  try {
    for (const view of ['grid', 'list']) {
      const html = await render(list, { sort: 'az', view });
      const btns = [...html.matchAll(/<button[^>]*data-action="catalog-versions-toggle"[^>]*>/g)].map((m) => m[0]);
      assert.equal(btns.length, 2, `${view}: two disclosures`);
      for (const b of btns) assert.doesNotMatch(b, /data-original-id/);
      assert.match(btns[0], /data-id="r-home"/);
      assert.match(btns[1], /data-id="r-sky"/);
      const doc = new KitDocument();
      const restore = install(doc);
      try {
        await mount(doc, html);
        const live = doc.body.querySelectorAll('[data-action="catalog-versions-toggle"]');
        assert.equal(live.length, 2);
        const sel = stableSelectorFor(live[1]);
        assert.equal(sel, '[data-action="catalog-versions-toggle"][data-id="r-sky"]', `${view}: the selector names the original`);
        const hits = doc.body.querySelectorAll(sel);
        assert.equal(hits.length, 1, `${view}: one match`);
        assert.ok(hits[0] === live[1], `${view}: the match is the second button`);
      } finally { restore(); }
    }
  } finally { if (!hadCss) delete globalThis.CSS; clearVersionsOpen(); }
});

test('the handler reads data-id', async () => {
  const { clearVersionsOpen, versionsOpen } = await import(url('adapters/music-versions.js'));
  const { catalogVersionActions } = await import(url('screens/music/catalog/view.js'));
  clearVersionsOpen();
  catalogVersionActions['catalog-versions-toggle']({ dataset: { id: 'r-sky' } }, { _render() {} }, 'click');
  assert.equal(versionsOpen('r-sky'), true);
  clearVersionsOpen();
});

// R3 review I2: the disclosure's figure names its window, visibly and in the
// button's accessible name.
test('the disclosure names the biggest version\'s window: a gain its dates, a ≈ lifetime its through date', async () => {
  const { clearVersionsOpen } = await import(url('adapters/music-versions.js'));
  clearVersionsOpen();
  const aria = (b) => /aria-label="([^"]*)"/.exec(b)[1].replace(/\s+/g, ' '); // ≈ keeps its thin space
  for (const view of ['grid', 'list']) {
    const html = await render(home(), { view });
    const d = disclosure(html)[0];
    assert.equal(text(d), '2 versions · biggest +120, Sep 13 to Sep 20', view);
    assert.equal(aria(d), '2 versions of Home. The biggest gained 120 streams, Sep 13 to Sep 20', view);
  }
  const ytm = streams({ youtubemusic: { lifetime: 181500, gain: null, through: '2026-09-22' } });
  const list = [rel('r-home', 'Home', 900, 500000), { id: 'r-live', releaseId: 'r-live', title: 'Home (Live)', line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-10-01T00:00:00Z', ...ytm }];
  for (const view of ['grid', 'list']) {
    const html = await render(list, { sort: 'total', view });
    const d = disclosure(html)[0];
    assert.equal(text(d), '1 version · ≈ 181,500, through Sep 22', view);
    // R5 m6: spoken as "approximately", never the glyph
    assert.equal(aria(d), '1 version of Home. The version has approximately 181,500 streams in total, through Sep 22', view);
  }
});

// R3 review M6: a fold reads the whole suffix as a version marker; a deluxe
// is its own release; a version folds only under the same release type.
test('folds only real versions: "- Live and Let Die", a deluxe and a live single under an album stay top-level', async () => {
  const { foldVersions, versionStem, versionKind } = await import(url('adapters/music-versions.js'));
  const shape = (list) => foldVersions(list, { sort: 'az' }).map((x) => [x.release.id, x.versions.map((v) => v.id)]);
  assert.equal(versionStem('Rock - Live and Let Die'), null);
  assert.deepEqual(shape([rel('a', 'Rock', 10, 100), rel('b', 'Rock - Live and Let Die', 1, 10)]), [['a', []], ['b', []]]);
  assert.equal(versionStem('Album (Deluxe Version)'), null);
  assert.deepEqual(shape([rel('a', 'Album', 10, 100), rel('b', 'Album (Deluxe Version)', 1, 10)]), [['a', []], ['b', []]]);
  assert.deepEqual(shape([rel('a', 'Home', 10, 100, { releaseType: 'album' }), rel('b', 'Home (Live)', 1, 10, { releaseType: 'single' })]), [['a', []], ['b', []]]);
  // true positives, one per marker kind
  const yes = {
    'Home (Live)': 'Live', 'Home (Live at KEXP)': 'Live', 'Home - Live': 'Live', 'Home (Cosmo Remix)': 'Remix',
    'Home - Cosmo Remix': 'Remix', 'Home (Acoustic)': 'Acoustic', 'Home (Radio Edit)': 'Edit', 'Home (Extended Mix)': 'Remix',
    'Home (Rework)': 'Rework', 'Home (Acoustic Version)': 'Acoustic', 'Home (Remixed by Kay)': 'Remix',
  };
  for (const [t, kind] of Object.entries(yes)) {
    assert.equal(versionStem(t), 'home', t);
    assert.equal(versionKind(t), kind, t);
    assert.deepEqual(shape([rel('a', 'Home', 10, 100, { releaseType: 'single' }), rel('b', t, 1, 10, { releaseType: 'single' })]), [['a', ['b']]], t);
  }
  // a missing type on either side still folds
  assert.deepEqual(shape([rel('a', 'Home', 10, 100), rel('b', 'Home (Live)', 1, 10, { releaseType: 'single' })]), [['a', ['b']]]);
});

// R5 m6: the spoken label says "approximately", never the glyph, and keeps it
// on an approximate gain; the visible words keep "≈".
test('R5 m6: the disclosure\'s accessible name says "approximately" for a ≈ figure', async () => {
  const { versionsInfo } = await import(url('screens/music/catalog/adapter.js'));
  const ytm = streams({ youtubemusic: { lifetime: 181500, gain: null, through: '2026-09-22' } });
  const v = { id: 'r-live', title: 'Home (Live)', ...ytm };
  const life = versionsInfo([v], 'total', null, 'Home');
  assert.match(life.label, /≈/);
  assert.doesNotMatch(life.aria, /≈/);
  assert.equal(life.aria.replace(/\s+/g, ' '), '1 version of Home. The version has approximately 181,500 streams in total, through Sep 22');
  // an approximate gain keeps "approximately" in the spoken words
  const approx = { id: 'r-x', title: 'Home (Live)', streams: { gain: 120, gainApprox: true, lifetime: null, fromDate: '2026-09-13', toDate: '2026-09-20' } };
  const g = versionsInfo([approx], 'week', null, 'Home');
  assert.match(g.label, /≈/);
  assert.doesNotMatch(g.aria, /≈/);
  assert.equal(g.aria, '1 version of Home. The version gained approximately 120 streams, Sep 13 to Sep 20');
  // an exact gain says no "approximately"
  const exact = versionsInfo([{ ...approx, streams: { ...approx.streams, gainApprox: false } }], 'week', null, 'Home');
  assert.equal(exact.aria, '1 version of Home. The version gained 120 streams, Sep 13 to Sep 20');
});

// R5 m7: a possessive tail is a re-recording, not a version.
test('R5 m7: "(Taylor\'s Version)" and "(Taylor’s Version)" never fold', async () => {
  const { foldVersions, versionStem } = await import(url('adapters/music-versions.js'));
  const shape = (list) => foldVersions(list, { sort: 'az' }).map((x) => [x.release.id, x.versions.map((v) => v.id)]);
  for (const t of ["Fearless (Taylor's Version)", 'Fearless (Taylor’s Version)']) {
    assert.equal(versionStem(t), null, t);
    assert.deepEqual(shape([rel('a', 'Fearless', 10, 100), rel('b', t, 1, 10)]), [['a', []], ['b', []]], t);
  }
  assert.equal(versionStem('Home (Radio Version)'), 'home', 'a plain version tail still folds');
});
