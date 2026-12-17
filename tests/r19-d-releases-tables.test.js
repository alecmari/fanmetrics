'use strict';

// Plan D Releases, Task 8: the release page's per-service and track lists as
// sortable kit tables, the card order, the Read column, the header's Pin to
// Today with its word, the more menu on the kit, Esc back to Releases, and
// the not-found state whose live region holds words only.
//
// Fixture "Paper Moons" (an album of four tracks), today 2026-11-16:
// Spotify +4,210 over 7 days, data through Nov 14; Apple Music +380 over 9
// days, data through Nov 1 (15 days old: late); YouTube Music a rounded
// service, lifetime 52,000, data through Nov 12, no weekly change. Track 3
// has no gain reading (a gap, never 0).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');
const { KitDocument, mount, install } = require('./helpers/kit-dom.js');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-paper';

globalThis.localStorage = globalThis.localStorage || {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};

function track(id, title, gain, lifetime) {
  const s = streams({ spotify: { lifetime, gain, through: '2026-11-14', from: '2026-11-07', to: '2026-11-14' } });
  return {
    id, title,
    combinedGain: gain == null ? null : s.combinedGain,
    combinedLifetime: s.combinedLifetime,
    lifetimeByPlatform: s.lifetimeByPlatform,
  };
}

function paperMoons({ tracks = true } = {}) {
  const base = streams({
    spotify: { lifetime: 120400, gain: 4210, span: 7, from: '2026-11-07', to: '2026-11-14', through: '2026-11-14' },
    applemusic: { lifetime: 9100, gain: 380, span: 9, from: '2026-10-23', to: '2026-11-01', through: '2026-11-01' },
    youtubemusic: { lifetime: 52000, gain: null, through: '2026-11-12' },
  });
  const ytm = base.lifetimeByPlatform.find((p) => p.platform === 'youtubemusic');
  ytm.included = false;
  ytm.noGainReason = 'rounded-counts';
  ytm.excludedReason = 'rounded-counts';
  base.combinedGain.excludedPlatforms = [{ platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded-counts' }];
  const members = tracks ? [
    track('t-1', 'Low Tide', 1200, 40000),
    track('t-2', 'Kites', 300, 9000),
    track('t-3', 'Glasshouse', null, 900),
    track('t-4', 'Saltwater', 800, 21000),
  ] : [];
  return {
    id: 'rel-1', title: 'Paper Moons', releaseType: 'Album', releaseDate: '2026-09-04T00:00:00Z',
    isGroup: true, memberCount: members.length, members, artworkUrl: 'https://example.test/cover.jpg', ...base,
  };
}

const ctx = (role = 'writer') => ({
  activeArtistId: ACC, artistName: 'Paper', collectRole: role, mediaCache: {},
  discography: { today: '2026-11-16', releases: [], report: null, syncPlatforms: [] },
});

const slice = (html, start, endMark = '</table>') => {
  const i = html.indexOf(start);
  assert.ok(i >= 0, `found ${start}`);
  return html.slice(i, html.indexOf(endMark, i));
};
const rowOrder = (tableHtml) => [...tableHtml.matchAll(/<tr class="kit-table__row[^"]*" data-row="([^"]+)"/g)].map((m) => m[1]);

async function page(vm = paperMoons(), c = ctx()) {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  return renderReleasePage(vm, c);
}

test('per service: a sortable kit table with five headers, Gained largest first', async () => {
  const html = await page();
  const svc = slice(html, 'id="rp-services"');
  assert.match(html, /<div class="kit-table" id="rp-services" role="region" tabindex="0" aria-labelledby="rp-services-caption" data-list-keys/);
  const heads = [...svc.matchAll(/data-action="release-services-sort" data-sort-key="([^"]+)"><span class="kit-table__lbl">([^<]+)</g)].map((m) => m[2]);
  assert.deepEqual(heads, ['Service', 'Gained', 'Total so far', 'Usual span', 'Read']);
  assert.match(svc, /aria-sort="descending"><button type="button" class="kit-table__sort" data-action="release-services-sort" data-sort-key="gained"/);
  assert.deepEqual(rowOrder(svc), ['spotify', 'applemusic', 'youtubemusic'], 'Spotify, Apple Music, then the gap');
  const ytm = svc.slice(svc.indexOf('data-row="youtubemusic"'));
  assert.match(ytm, /kit-gap/, 'YouTube Music: a gap under Gained');
  assert.match(ytm, />≈.52,000</u, 'its lifetime with ≈');
  assert.match(svc, /4,210/);
  assert.match(svc, /380/);
});

test('Read column: an age meter and the date; no dim logo and no "When this was read" tip', async () => {
  const html = await page();
  const svc = slice(html, 'id="rp-services"');
  const row = (k) => { const i = svc.indexOf(`data-row="${k}"`); return svc.slice(i, svc.indexOf('</tr>', i)); };
  assert.match(row('spotify'), /data-age="current"[\s\S]*Nov 14/);
  assert.match(row('applemusic'), /data-age="late"[\s\S]*Nov 1\b/);
  assert.doesNotMatch(svc, /sv-logo--dim/);
  assert.doesNotMatch(html, /When this was read/);
});

test('pressing the Read header sorts oldest first; pressing Gained flips it, gaps last both ways', async () => {
  const { actions } = await import(url('screens/music/release/handlers.js'));
  let renders = 0;
  const state = { currentReleaseId: 'rel-1', _render() { renders += 1; } };
  actions['release-services-sort']({ dataset: { sortKey: 'read' } }, state, 'click');
  let svc = slice(await page(), 'id="rp-services"');
  assert.match(svc, /aria-sort="ascending"><button type="button" class="kit-table__sort" data-action="release-services-sort" data-sort-key="read"/);
  assert.deepEqual(rowOrder(svc), ['applemusic', 'youtubemusic', 'spotify'], 'oldest reading first');
  actions['release-services-sort']({ dataset: { sortKey: 'gained' } }, state, 'click');
  actions['release-services-sort']({ dataset: { sortKey: 'gained' } }, state, 'click');
  svc = slice(await page(), 'id="rp-services"');
  assert.match(svc, /aria-sort="ascending"><button type="button" class="kit-table__sort" data-action="release-services-sort" data-sort-key="gained"/);
  assert.deepEqual(rowOrder(svc), ['applemusic', 'spotify', 'youtubemusic'], 'smallest first, the gap still last');
  assert.equal(renders, 3);
  // Another release starts from the default again.
  const other = paperMoons();
  other.id = 'rel-2';
  svc = slice(await page(other), 'id="rp-services"');
  assert.deepEqual(rowOrder(svc), ['spotify', 'applemusic', 'youtubemusic']);
});

test('card order: gain card, chart, per service, tracks; the gain card holds the figures, the bar and one fact line, no table', async () => {
  const { releaseTableSort } = await import(url('screens/music/release/adapter.js'));
  releaseTableSort('rel-reset');
  const html = await page();
  const gain = html.indexOf('id="rp-streams"');
  const chart = html.indexOf('id="rp-mom"');
  const svc = html.indexOf('id="rp-services-card"');
  const trk = html.indexOf('id="rp-tracks"');
  assert.ok(gain >= 0 && chart > gain && svc > chart && trk > svc, `order ${gain} ${chart} ${svc} ${trk}`);
  const card = html.slice(gain, chart);
  assert.doesNotMatch(card, /<table/);
  assert.match(card, /<p class="rp-fact-line">2 of 3 services · each over its own 7 to 9 days<\/p>/);
  assert.doesNotMatch(card, /added/i);
  assert.match(html, /class="kit-card[^"]*" id="rp-services-card"/);
  assert.match(html.slice(0, chart), /class="kit-card[^"]*" id="rp-streams"/);
});

test('per-service Gained cells carry the number menu; the YouTube Music row has none on Gained', async () => {
  const html = await page();
  const svc = slice(html, 'id="rp-services"');
  assert.match(svc, /data-num="release:rel-1:spotify:gain:2026-11-07\.\.2026-11-14"/);
  assert.match(svc, /data-num="release:rel-1:applemusic:gain:2026-10-23\.\.2026-11-01"/);
  assert.doesNotMatch(svc, /youtubemusic:gain/);
});

test('header: Pin to Today is a kit button with its word and aria-pressed; the writer\'s more menu is a kit menu', async () => {
  const html = await page();
  const head = html.slice(0, html.indexOf('</header>'));
  assert.match(head, /<button type="button" class="kit-btn kit-btn--quiet kit-btn--sm"[^>]*data-action="release-pin-today"[^>]*>[\s\S]*?Pin to Today<\/span><\/button>/);
  assert.match(head, /data-action="release-pin-today"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*data-action="release-pin-today"/);
  const menu = head.slice(head.indexOf('role="menu"'));
  assert.match(head, /<div class="kit-menu[^"]*"[^>]*role="menu"/);
  for (const w of ['Replace cover', 'Import a spreadsheet', 'Delete release', 'Add note', 'Set a goal']) {
    assert.match(menu, new RegExp(`role="menuitem"[^>]*>(?:<span class="kit-menu__icon"[^>]*>[\\s\\S]*?</span>)?<span class="kit-menu__label">${w}`), w);
  }
  const reader = await page(paperMoons(), ctx('reader'));
  assert.doesNotMatch(reader.slice(0, reader.indexOf('</header>')), /role="menu"/, 'a reader has no more menu');
});

test('tracks: a sortable kit table; track 3 is a gap, never 0, and sorts last by Gained; the first cell is a real button', async () => {
  const { actions } = await import(url('screens/music/release/handlers.js'));
  const html = await page();
  const t = slice(html, 'id="rp-tracks-t"');
  assert.match(html, /<div class="kit-table" id="rp-tracks-t" role="region"[^>]*data-list-keys/);
  const r3 = t.slice(t.indexOf('data-row="t-3"'), t.indexOf('</tr>', t.indexOf('data-row="t-3"')));
  assert.match(r3, /kit-gap/);
  assert.doesNotMatch(r3, />\+?0</);
  for (const m of t.matchAll(/<tr class="kit-table__row[^>]*>(<td[^>]*>)([\s\S]*?)<\/td>/g)) {
    assert.match(m[2], /<button type="button"[^>]*data-action="open-release"/, 'the first cell holds the open button');
  }
  const state = { currentReleaseId: 'rel-1', _render() {} };
  actions['release-tracks-sort']({ dataset: { sortKey: 'gained' } }, state, 'click');
  let t2 = slice(await page(), 'id="rp-tracks-t"');
  assert.deepEqual(rowOrder(t2), ['t-1', 't-4', 't-2', 't-3']);
  actions['release-tracks-sort']({ dataset: { sortKey: 'gained' } }, state, 'click');
  t2 = slice(await page(), 'id="rp-tracks-t"');
  assert.deepEqual(rowOrder(t2), ['t-2', 't-4', 't-1', 't-3'], 'the gap is last both ways');
});

test('an album with no tracks on record says so in the table', async () => {
  const html = await page(paperMoons({ tracks: false }));
  const t = slice(html, 'id="rp-tracks-t"');
  assert.match(t, /No tracks on record for this release\./);
});

test('release not found: the status region holds words only; the button sits outside it and works', async () => {
  const { renderReleaseDetailView } = await import(url('screens/music/release/view.js'));
  const html = renderReleaseDetailView(null, {});
  const st = /<([a-z]+)[^>]*role="status"[^>]*>([\s\S]*?)<\/\1>/.exec(html);
  assert.ok(st, 'a status region');
  assert.match(st[2], /Release not found/);
  assert.doesNotMatch(st[2], /<button|<a /);
  assert.match(html, /data-action="music-section-set" data-value="catalog"/);
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, html);
    const btn = doc.querySelector('[data-action="music-section-set"]');
    assert.ok(btn && btn.tagName === 'BUTTON');
    assert.equal(btn.closest('[role="status"]'), null);
    let fired = null;
    doc.addEventListener('click', (ev) => { const t = ev.target; fired = t.getAttribute('data-action') + ':' + t.getAttribute('data-value'); });
    btn.focus();
    btn.click();
    assert.equal(fired, 'music-section-set:catalog');
  } finally { restore(); }
});

test('Esc with no layer open goes back to Releases and focus lands on the card that opened the page', async () => {
  const { actions, releaseEscape } = await import(url('screens/music/release/handlers.js'));
  const catalogHtml = '<main><div class="catgr"><a class="catgr-open" data-action="open-release" data-release-id="rel-1" href="#">Paper Moons</a></div></main>'
    + '<aside class="mus-rail"><button type="button" data-action="open-release" data-release-id="rel-1">Paper Moons</button></aside>';
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    const clear = () => { for (const n of Array.from(doc.body.childNodes)) doc.body.removeChild(n); };
    const releaseHtml = await page();
    const state = {
      route: 'music', musicSection: 'catalog', activeArtistId: ACC, drillStack: [],
      _render() { clear(); return mount(doc, state.musicSection === 'release' ? releaseHtml : catalogHtml); },
    };
    await mount(doc, catalogHtml);
    const opener = doc.querySelector('.catgr-open');
    actions['open-release'](opener, state, 'click');
    assert.equal(state.musicSection, 'release');
    await state._render();
    // An open more menu is a layer: Esc closes it alone.
    const more = doc.querySelector('details.rp-more-menu');
    more.setAttribute('open', '');
    assert.equal(releaseEscape(state), true);
    assert.equal(more.hasAttribute('open'), false);
    assert.equal(state.musicSection, 'release');
    // No layer: back to Releases, focus on the card that opened it.
    assert.equal(releaseEscape(state), true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(state.musicSection, 'catalog');
    const f = doc.activeElement;
    assert.ok(f && f.getAttribute('data-release-id') === 'rel-1', 'focus on the opener');
    assert.equal(f.closest('.mus-rail'), null, 'the grid card, not the rail row');
    // Not on the release page: Esc is not taken.
    assert.equal(releaseEscape(state), false);
  } finally { restore(); }
});

test('Esc under an open modal does nothing on the release page', async () => {
  const { releaseEscape } = await import(url('screens/music/release/handlers.js'));
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, `${await page()}<div role="dialog" aria-modal="true">x</div>`);
    const state = { route: 'music', musicSection: 'release', currentReleaseId: 'rel-1', _render() {} };
    assert.equal(releaseEscape(state), false);
    assert.equal(state.musicSection, 'release');
  } finally { restore(); }
});

// Task 8 leftover (R6): the header cover is the kit's cover piece (K15), the
// same piece the grid card draws; no art gives the title's initial, never an
// empty box, and the shared view-transition name stays on the cover.
test('the header cover is the kit cover piece: art when stored, the initial when not', async () => {
  const withArt = paperMoons();
  withArt.artworkUrl = 'data:image/png;base64,iVBORw0KGgo=';
  const head = (html) => html.slice(html.indexOf('<header class="rp-head"'), html.indexOf('rp-head__main'));
  const a = head(await page(withArt));
  assert.match(a, /<span class="rp-art"[^>]*>\s*<span class="kit-cover kit-cover--lg kit-cover--art"/);
  assert.match(a, /<img class="kit-cover__img" src="data:image\/png;base64,iVBORw0KGgo="/);
  const none = paperMoons();
  none.artworkUrl = null;
  const n = head(await page(none));
  assert.match(n, /<span class="rp-art rp-art--none"[^>]*title="No cover image is stored for this release\."/);
  assert.match(n, /<span class="kit-cover kit-cover--lg kit-cover--none"[^>]*>P<\/span>/);
  assert.doesNotMatch(n, /<img/);
});
