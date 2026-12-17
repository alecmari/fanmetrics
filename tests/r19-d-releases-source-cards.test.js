'use strict';

// Plan D Releases, Task 3: source cards and the number menu on every number of
// the Releases screen and the release page.
//
// Fixture "Paper Moons" (Task 1's, today's shape): Spotify +4,210 with its
// reading facts, Apple Music +380 with facts that are all null (an empty
// form), YouTube Music a rounded service with lifetime 52,000 and no facts.
//
// Controller rulings (R1b): only a service's own figure on a release has a
// source card and a trigger, and only when its facts exist; combined and
// catalog-wide figures carry the number menu alone; grid cards (<a>) and rail
// rows (<button>) never hold a trigger; every number names its artist, and a
// windowed figure names its window; a gap never carries a number menu; no tip
// is over 80 characters, except the ones named in TIP_WAITS below.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-paper';

globalThis.localStorage = globalThis.localStorage || {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};

const SPOTIFY_FACTS = Object.freeze({
  source: 'scrape', capturedAt: '2026-11-14T10:00:00.000Z', capturedBy: { peerId: 'peer-a', label: 'MacBook' },
  dataThrough: '2026-11-13', dataThroughBasis: 'reported', precision: 'exact', basis: 'lifetime',
});
const NULL_FACTS = Object.freeze({ source: null, capturedAt: null, capturedBy: null, dataThrough: null, dataThroughBasis: null, precision: null, basis: null });

function paperMoons(title = 'Paper Moons') {
  const base = streams({
    spotify: { lifetime: 120400, gain: 4210 },
    applemusic: { lifetime: 9100, gain: 380 },
    youtubemusic: { lifetime: 52000, gain: null },
  });
  const ytm = base.lifetimeByPlatform.find((p) => p.platform === 'youtubemusic');
  ytm.platformKey = 'youtubemusic';
  ytm.included = false;
  ytm.noGainReason = 'rounded-counts';
  ytm.excludedReason = 'rounded-counts';
  ytm.sourceFacts = null;
  base.combinedGain.excludedPlatforms = [{ platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded-counts' }];
  base.lifetimeByPlatform.find((p) => p.platform === 'spotify').sourceFacts = { ...SPOTIFY_FACTS };
  base.lifetimeByPlatform.find((p) => p.platform === 'applemusic').sourceFacts = { ...NULL_FACTS };
  return { id: 'rel-1', releaseId: 'rel-1', title, line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-10-01T00:00:00Z', ...base };
}

async function catalogVm(rel) {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const readings = [{ releaseId: rel.id, at: '2026-11-06', streams: 100, own7d: 10 }, { releaseId: rel.id, at: '2026-11-13', streams: 120, own7d: 12 }];
  const report = buildCatalogReport({ releases: [rel], readings, today: '2026-11-17' });
  return { releases: [rel], report, reportState: 'ok', serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }] };
}

const CTX = { activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {} };
const releaseCtx = () => ({ ...CTX, discography: { today: '2026-11-17', releases: [], report: null, syncPlatforms: [] } });

// Every catalog render the screen can draw: Releases (grid) and Streams mode,
// combined and scoped to each service.
async function catalogRenders(rel) {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  const vm = await catalogVm(rel);
  const out = [];
  for (const mode of ['compact', 'cards']) {
    for (const plat of ['all', 'spotify', 'applemusic', 'youtubemusic']) {
      setCatalogPlatformFilter(plat);
      out.push({ name: `${mode}/${plat}`, html: renderDiscographyView(vm, { ...CTX, catalogViewMode: mode }) });
    }
  }
  setCatalogPlatformFilter('all');
  return out;
}

async function releaseHtml(rel) {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  return renderReleasePage(rel, releaseCtx());
}

// Each element that opens with data-num: its attributes as a map.
function numHosts(html) {
  return [...html.matchAll(/<[a-z]+\s[^>]*data-num="[^>]*>/g)].map((m) => {
    const tag = m[0];
    const attrs = {};
    for (const a of tag.matchAll(/([a-z-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
    return { tag, attrs, at: m.index };
  });
}

// The text of every ⓘ on the page (its data-pop after the prefix).
function tips(html) {
  return [...html.matchAll(/<button[^>]*class="fk-tip"[^>]*>/g)].map((m) => {
    const d = /data-pop="([^"]*)"/.exec(m[0]);
    const raw = d ? d[1].replace(/^[^:]*:/, '') : '';
    return raw.replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  });
}

// Tips over 80 characters that wait for a later task, named one by one. None
// is left: Task 4 drew the Releases hero's gain tip as its visible fact line
// and token row, and the R1 fix wave split the heat table's shading sentence
// (written in catalog/view.js) into a short tip and a visible line.
// Live-look fix (controller ruling 2026-11-17): the hero's two long sentences
// (each service's gain; each service's total and date) and each service's own
// data date are the cards their ⓘ open, and the figures' hidden descriptions;
// they left the visible hero so the grid starts above the fold.
const TIP_WAITS = [/^Each service’s share of the streams gained\. /, /^[≈\d][^·]* streams in total · /, /^Each service's own data date: /];

test('every number carries a value, its artist, and (when windowed) its window; a gap carries none', async () => {
  const rel = paperMoons();
  const pages = [...await catalogRenders(rel), { name: 'release', html: await releaseHtml(rel) }];
  for (const { name, html } of pages) {
    const hosts = numHosts(html);
    assert.ok(hosts.length > 0, `${name}: numbers carry the menu`);
    for (const h of hosts) {
      const a = h.attrs;
      assert.ok(a['data-num-value'] && a['data-num-value'].trim(), `${name}: ${a['data-num']} has a value`);
      assert.doesNotMatch(a['data-num-value'], /^[—–-]$/, `${name}: a gap never carries a number`);
      assert.equal(a['data-context-action'], 'num-menu');
      assert.equal(a['data-num-account'], ACC, `${name}: ${a['data-num']} names its artist`);
      if (/:(gain|change)/.test(a['data-num'])) {
        assert.match(a['data-num'], /:\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/, `${name}: ${a['data-num']} names its window`);
        assert.match(a['data-num-label'], /[A-Z][a-z]{2} \d{1,2}( to [A-Z][a-z]{2} \d{1,2})?$/, `${name}: the label names the window`);
        assert.ok(a['data-we-from'] && a['data-we-to'], `${name}: ${a['data-num']} carries its window for What else`);
      }
    }
  }
});

test('the release page: Spotify’s gain has its source trigger; Apple Music and YouTube Music get the menu only', async () => {
  const html = await releaseHtml(paperMoons());
  const hosts = numHosts(html);
  const gain = hosts.find((h) => h.attrs['data-num'] === 'release:rel-1:spotify:gain:2026-09-13..2026-09-20');
  assert.ok(gain, 'the Spotify gain host');
  assert.equal(gain.attrs['data-num-value'], '+4,210');
  assert.equal(gain.attrs['data-num-src'], 'src-release-rel-1-spotify-gain');
  assert.equal(gain.attrs['data-we-series'], 'streams:spotify');
  const after = html.slice(gain.at, gain.at + 900);
  assert.match(after, /class="kit-source-trigger"[^>]*aria-controls="src-release-rel-1-spotify-gain"/, 'the trigger sits inside the host');
  assert.match(after, /kit-source-trigger__num">\+4,210</);
  assert.ok(hosts.some((h) => h.attrs['data-num-src'] === 'src-release-rel-1-spotify-total'), 'Spotify’s total has its card too');

  for (const svc of ['applemusic', 'youtubemusic']) {
    assert.ok(hosts.some((h) => h.attrs['data-num'] === `release:rel-1:${svc}:total`), `${svc}: total has the menu`);
    assert.doesNotMatch(html, new RegExp(`src-release-rel-1-${svc}`), `${svc}: no card and no trigger (empty facts)`);
  }
  const apple = hosts.find((h) => h.attrs['data-num'] === 'release:rel-1:applemusic:gain:2026-09-13..2026-09-20');
  assert.ok(apple && !apple.attrs['data-num-src'], 'Apple Music gain: menu, no source');

  const ytm = hosts.find((h) => h.attrs['data-num'] === 'release:rel-1:youtubemusic:total');
  assert.match(ytm.attrs['data-num-value'], /^≈/, 'the rounded lifetime is drawn approximate');
  assert.match(ytm.attrs['data-num-label'], /≈/, 'its label says it is approximate');
  assert.ok(!('data-we-from' in ytm.attrs), 'a rounded lifetime carries no window');
  assert.ok(!hosts.some((h) => /youtubemusic:gain/.test(h.attrs['data-num'])), 'no YouTube Music gain is a number');

  // Combined figures: the menu, no card.
  for (const ref of ['release:rel-1:combined:gain:2026-09-13..2026-09-20', 'release:rel-1:combined:total']) {
    const h = hosts.find((x) => x.attrs['data-num'] === ref);
    assert.ok(h, ref);
    assert.ok(!h.attrs['data-num-src'], `${ref}: no source card`);
  }
  assert.equal(hosts.find((x) => x.attrs['data-num'] === 'release:rel-1:combined:gain:2026-09-13..2026-09-20').attrs['data-num-value'], '+4,590');
});

test('the Releases screen: menus only, no trigger, no catalog card; grid cards hold no nested control', async () => {
  for (const { name, html } of await catalogRenders(paperMoons())) {
    assert.doesNotMatch(html, /kit-source-trigger/, `${name}: no source trigger`);
    assert.doesNotMatch(html, /src-catalog-/, `${name}: no catalog card id`);
    assert.doesNotMatch(html, /data-num-src=/, `${name}: no number names a card`);
    for (const card of html.match(/<a class="catgr-card"[\s\S]*?<\/a>/g) || []) {
      assert.doesNotMatch(card, /role="button"|<button/, `${name}: nothing interactive nests inside a grid card`);
    }
  }
  const [grid] = await catalogRenders(paperMoons());
  const refs = numHosts(grid.html).map((h) => h.attrs['data-num']);
  assert.ok(refs.includes('catalog:combined:gain:2026-09-13..2026-09-20'), 'the hero gain');
  assert.ok(refs.includes('catalog:combined:total'), 'the hero total');
  assert.ok(refs.includes('release:rel-1:combined:gain:2026-09-13..2026-09-20'), 'the grid card gain');
  assert.ok(refs.includes('release:rel-1:combined:total'), 'the grid card total');
});

test('the rail draws no source trigger inside its row buttons', async () => {
  const { streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const rel = paperMoons();
  const html = renderMusicRail({ all: [{ ...rel, streams: streamsFacts(rel) }], reportState: 'ok', platforms: [] }, { ...CTX, discographySort: 'week' });
  assert.doesNotMatch(html, /kit-source-trigger|data-num-src=/);
});

test('a scoped rounded service: its lifetime says ≈ and has no window; its gain is a gap with no menu', async () => {
  const renders = await catalogRenders(paperMoons());
  let spotifySeen = 0;
  for (const { name, html } of renders.filter((r) => r.name.endsWith('/youtubemusic'))) {
    const hosts = numHosts(html);
    assert.ok(!hosts.some((h) => /:gain/.test(h.attrs['data-num'])), `${name}: no gain menu for a rounded service`);
    // The Last 8 captures heat is Spotify's own weekly steps whatever the
    // filter (R5 I4 gave its cells a menu); those name Spotify and are exact
    // (R10 m7: asserted, not only skipped).
    const spotifyHosts = hosts.filter((x) => /^release:[^:]+:spotify:/.test(x.attrs['data-num']));
    spotifySeen += spotifyHosts.length;
    for (const h of spotifyHosts) {
      assert.match(h.attrs['data-num-label'] || '', /Spotify/, `${name}: ${h.attrs['data-num']} names Spotify in its label`);
      assert.doesNotMatch(h.attrs['data-num-value'] || '', /^≈/, `${name}: ${h.attrs['data-num']} is exact`);
    }
    for (const h of hosts.filter((x) => !/^release:[^:]+:spotify:/.test(x.attrs['data-num']))) {
      assert.match(h.attrs['data-num-value'], /^≈/, `${name}: ${h.attrs['data-num']} approximate`);
      assert.match(h.attrs['data-num-label'], /≈/);
      assert.ok(!('data-we-from' in h.attrs), `${name}: no window on a lifetime`);
    }
  }
  assert.ok(spotifySeen > 0, 'the Spotify hosts under a YouTube Music scope are drawn, and so checked');
});

test('no tip is over 80 characters; each longer sentence is drawn in full as visible text', async () => {
  const rel = paperMoons();
  const pages = [...await catalogRenders(rel), { name: 'release', html: await releaseHtml(rel) }];
  for (const { name, html } of pages) {
    for (const t of tips(html)) {
      if (TIP_WAITS.some((re) => re.test(t))) continue;
      assert.ok(t.length <= 80, `${name}: a tip of ${t.length} characters: ${t}`);
    }
  }
  // The release page's left-out note (200 characters) is drawn in the panel foot.
  const page = pages[pages.length - 1].html;
  assert.match(page, /<span class="pa-foot__t">Left out of the gained figure: YouTube Music/);
  // 1.9 Plan D Task 7b: the Streams card's method sentence and its tip are
  // gone; the hero's visible fact line carries those words.
  const cards = pages.find((p) => p.name === 'cards/all').html;
  assert.doesNotMatch(cards, /The streams each service gained over its own window; the service-by-service breakdown/);
  assert.match(cards, /<p class="gx-tot-facts">[^<]*each over its own/);
});

test('musicSourceEntries: one entry per service figure with facts; empty forms give no card', async () => {
  const { musicSourceEntries } = await import(url('screens/music/source-cards.js'));
  const { collectSourceCards } = await import(url('adapters/_shared/source-card.js'));
  const rel = paperMoons();
  const entries = musicSourceEntries(rel, 'release', releaseCtx());
  const ids = entries.map((x) => x.id).sort();
  assert.deepEqual(ids, [
    'src-release-rel-1-applemusic-gain', 'src-release-rel-1-applemusic-total',
    'src-release-rel-1-spotify-gain', 'src-release-rel-1-spotify-total',
  ]);
  const cards = collectSourceCards(entries);
  assert.deepEqual([...cards.keys()].sort(), ['src-release-rel-1-spotify-gain', 'src-release-rel-1-spotify-total'], 'seven nulls give no card');
  const g = cards.get('src-release-rel-1-spotify-gain');
  assert.match(g.sentence, /^Spotify: \+4,210 streams over 7 days, Sep 13 to Sep 20/);
  assert.equal(g.source, 'Spotify, read on screen');
  assert.deepEqual(musicSourceEntries(await catalogVm(rel), 'catalog', CTX), [], 'the Releases screen has no cards');
});

test('renderMusicView sets the one popover context with exactly the cards it drew', async () => {
  const { renderMusicView } = await import(url('screens/music/view.js'));
  const { setPopoverContext, getPopoverContext } = await import(url('components/popover.js'));
  const rel = paperMoons();
  setPopoverContext({ sentinel: true });
  const html = renderMusicView(null, { ...releaseCtx(), musicSection: 'release', currentReleaseId: 'rel-1', releaseDetailPage: rel, musicRail: null });
  const ctx = getPopoverContext();
  assert.ok(!ctx.sentinel, 'the screen set its own context');
  assert.ok(ctx.sourceCards instanceof Map);
  const drawn = [...html.matchAll(/data-pop="src:([^"]+)"/g)].map((m) => m[1]).sort();
  assert.ok(drawn.length >= 2, 'the release page drew its triggers');
  assert.deepEqual([...ctx.sourceCards.keys()].sort(), [...new Set(drawn)]);

  setPopoverContext({ sentinel: true });
  const vm = await catalogVm(rel);
  renderMusicView(null, { ...CTX, musicSection: 'catalog', discography: vm, musicRail: null });
  const c2 = getPopoverContext();
  assert.ok(!c2.sentinel && c2.sourceCards instanceof Map && c2.sourceCards.size === 0, 'the Releases screen registers no card');
});

test('a release title is escaped in every number label', async () => {
  const rel = paperMoons('<script>x</script>');
  for (const { name, html } of await catalogRenders(rel)) {
    for (const h of numHosts(html)) assert.doesNotMatch(h.tag, /<script>/, name);
  }
});

// R1 review I2: the heat table's shading sentence is visible text; its tip is
// a short hint of 80 characters or fewer.
test('the heat table\'s shading sentence is visible text, its tip is short', async () => {
  const rel = paperMoons();
  const cards = (await catalogRenders(rel)).find((p) => p.name === 'cards/all').html;
  assert.match(cards, /<span class="heat__foot-t">Each week is shaded against that release’s usual week as it stood at that capture \(the median of up to 8 weekly steps before it\); the last column is the usual now\. Shades compare weeks, not releases\. Hatched columns are shorter than 4 days or longer than 10, so their per-week figure is an average\.<\/span>/);
  assert.ok(tips(cards).includes('Each week is shaded against that release’s own usual week.'));
});

// R1 review M8 / Decision 16: no visible text or tip on this screen says the
// services' figures were added. The rewordings are pinned.
const ADDED = /\badded up\b|\badded together\b|\badd them in\b|\badds each\b|\bnever added in\b|, added up/i;
test('no sentence on the Releases screen says services were added', async () => {
  const rel = paperMoons();
  rel.lifetimeByPlatform.push({ ...rel.lifetimeByPlatform[0], platform: 'soundcloud', label: 'SoundCloud', platformKey: 'soundcloud', gain: null, included: false, lifetime: 900, sourceFacts: null });
  const pages = [...await catalogRenders(rel), { name: 'release', html: await releaseHtml(rel) }];
  for (const { name, html } of pages) {
    const text = html.replace(/<[^>]*>/g, ' ');
    assert.doesNotMatch(text, ADDED, `${name}: visible text`);
    for (const t of tips(html)) assert.doesNotMatch(t, ADDED, `${name}: tip ${t}`);
  }
  const cards = pages.find((p) => p.name === 'cards/all').html;
  assert.doesNotMatch(cards, /The streams each service gained over its own window; the service-by-service breakdown/); // 1.9 Plan D Task 7b
  // The List view's column note too (Task 6 commit: it still said "added up").
  const { renderDiscographyView, setCatalogReleasesViewMode } = await import(url('screens/music/catalog/view.js'));
  setCatalogReleasesViewMode('list');
  try {
    const list = renderDiscographyView(await catalogVm(rel), { ...CTX, catalogViewMode: 'compact' });
    assert.match(list, /<div class="kit-table" id="catr-list"/); // 1.9 Plan D Task 7: List is the kit table
    for (const t of tips(list)) assert.doesNotMatch(t, ADDED, `list: tip ${t}`);
    assert.doesNotMatch(list.replace(/<[^>]*>/g, ' '), ADDED);
  } finally { setCatalogReleasesViewMode('grid'); }
  const fs = require('node:fs');
  const rail = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/music/rail.js'), 'utf8');
  assert.match(rail, /The figure combines those gains, and the window/);
  assert.match(rail, /The total combines each service’s lifetime count\./);
  assert.doesNotMatch(rail, ADDED);
  const page = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/music/release/page.js'), 'utf8');
  assert.match(page, /the totals above count them as streams\./);
  assert.match(page, /the total above counts each service’s newest reading\./);
});

// R4 concern 6 (fix wave "Also"): a per-service gain names ITS OWN window, in
// its ref and its label, on the release page and wherever the screen is scoped
// to that service; two services with different windows are two figures.
test('a per-service gain names its own window: two services with different windows pin as two figures', async () => {
  const base = streams({
    spotify: { lifetime: 120400, gain: 4210, from: '2026-09-13', to: '2026-09-20' },
    applemusic: { lifetime: 9100, gain: 380, span: 9, from: '2026-09-09', to: '2026-09-18' },
  });
  const rel = { id: 'rel-w', releaseId: 'rel-w', title: 'Two Windows', line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-10-01T00:00:00Z', ...base };
  const page = numHosts(await releaseHtml(rel));
  const sp = page.find((h) => /^release:rel-w:spotify:gain:/.test(h.attrs['data-num']));
  const am = page.find((h) => /^release:rel-w:applemusic:gain:/.test(h.attrs['data-num']));
  assert.ok(sp && am, 'both per-service gains carry the menu');
  assert.equal(sp.attrs['data-num'], 'release:rel-w:spotify:gain:2026-09-13..2026-09-20');
  assert.equal(am.attrs['data-num'], 'release:rel-w:applemusic:gain:2026-09-09..2026-09-18');
  assert.match(sp.attrs['data-num-label'], /Sep 13 to Sep 20$/);
  assert.match(am.attrs['data-num-label'], /Sep 9 to Sep 18$/);
  assert.notEqual(sp.attrs['data-num'], am.attrs['data-num']);
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  const vm = await catalogVm(rel);
  try {
    for (const mode of ['compact', 'cards']) {
      setCatalogPlatformFilter('applemusic');
      const hosts = numHosts(renderDiscographyView(vm, { ...CTX, catalogViewMode: mode }));
      const g = hosts.find((h) => /^release:rel-w:applemusic:gain:/.test(h.attrs['data-num']));
      assert.ok(g, `${mode}: the scoped gain carries the menu`);
      assert.equal(g.attrs['data-num'], 'release:rel-w:applemusic:gain:2026-09-09..2026-09-18', mode);
      assert.match(g.attrs['data-num-label'], /Sep 9 to Sep 18$/, mode);
    }
  } finally { setCatalogPlatformFilter('all'); }
});
