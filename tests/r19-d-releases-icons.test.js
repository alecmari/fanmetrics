'use strict';

// tests/r19-d-releases-icons.test.js — 1.9 Plan D, Releases Task 12: the 11
// hand-drawn icons in the music screens move to the one icon set (icon()).
//
//   catalog/view.js GLYPH   done check · todo none (words only) · capture refresh
//                           · revision pencil · up trending-up · down trending-down
//   pitching/followups-view.js WARN_ICON   alert-triangle
//   playlists/view.js MARK  approved check · declined x · awaiting clock · none (no icon)
//
// Every mark is aria-hidden and sits beside its words.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const FX = require('./fixtures/opt-w2b1-u25-pitching.json');

const FILES = [
  ['screens', 'music', 'catalog', 'view.js'],
  ['screens', 'music', 'pitching', 'followups-view.js'],
  ['screens', 'music', 'playlists', 'view.js'],
];

test('the three files hold no hand-drawn <svg or <path', () => {
  for (const f of FILES) {
    const src = fs.readFileSync(path.join(SOCIAL, ...f), 'utf8');
    assert.ok(!src.includes('<svg'), `${f.join('/')}: no <svg literal`);
    assert.ok(!src.includes('<path'), `${f.join('/')}: no <path literal`);
  }
});

test('the catalog marks are icon-set icons; a to-do has words only', async () => {
  const { icon } = await import(url('icons.js'));
  const { CATALOG_GLYPHS } = await import(url('screens', 'music', 'catalog', 'view.js'));
  assert.equal(CATALOG_GLYPHS.done, icon('check'));
  assert.equal(CATALOG_GLYPHS.todo, '');
  assert.equal(CATALOG_GLYPHS.capture, icon('refresh'));
  assert.equal(CATALOG_GLYPHS.revision, icon('pencil'));
  assert.equal(CATALOG_GLYPHS.up, icon('trending-up'));
  assert.equal(CATALOG_GLYPHS.down, icon('trending-down'));
  for (const k of ['done', 'capture', 'revision', 'up', 'down']) assert.match(CATALOG_GLYPHS[k], /aria-hidden="true"/);
});

test('the Pitching freshness line draws the alert-triangle icon beside its words', async () => {
  const { icon } = await import(url('icons.js'));
  const { renderFreshness } = await import(url('screens', 'music', 'pitching', 'followups-view.js'));
  const html = renderFreshness({ platforms: [], text: 'Statuses can be no newer than your last captures: SubmitHub Nov 13' }, {});
  assert.ok(html.includes(icon('alert-triangle', { className: 'ptc-fresh__i' })));
  assert.match(html, /<p class="ptc-fresh__t">Statuses can be no newer than your last captures: SubmitHub Nov 13\.<\/p>/);
});

async function playlistsHtml() {
  const fx = FX.max;
  const pl = JSON.parse(JSON.stringify(fx.pl));
  const disco = { [FX.max.id]: { releases: FX.max.releases }, [FX.kit.id]: { releases: FX.kit.releases } };
  globalThis.window = { api: { v2: { playlisting: { load: async () => pl }, discography: { load: async (id) => disco[id] } } } };
  let vmRead;
  try {
    const { loadPlaylistingVM } = await import(url('screens', 'music', 'pitching', 'adapter.js'));
    vmRead = await loadPlaylistingVM(fx.id, {});
  } finally { delete globalThis.window; }
  const PA = await import(url('adapters', 'playlists-adapter.js'));
  PA._resetPlaylistSnapshotsCell();
  const { renderMusicPlaylists } = await import(url('screens', 'music', 'playlists', 'view.js'));
  return renderMusicPlaylists(PA.buildPlaylistsVM(vmRead, null, { artistName: 'Elias Thorne' }), { ctx: { collectRole: 'writer' } });
}

test('the Playlists status marks are icon-set icons beside their words; "not pitched" has no icon', async () => {
  const { icon } = await import(url('icons.js'));
  const html = await playlistsHtml();
  const want = { approved: 'check', declined: 'x', awaiting: 'clock' };
  for (const [k, name] of Object.entries(want)) {
    const mark = icon(name, { size: 14, className: `mpl2-m mpl2-m--${k}` });
    assert.ok(html.includes(mark), `${k}: the ${name} icon`);
    assert.match(mark, /aria-hidden="true"/);
  }
  // the words stay as text beside the marks
  assert.match(html, /<span class="mpl2-chip mpl2-chip--ok"><svg[^>]*mpl2-m--approved[^>]*>[\s\S]*?<\/svg><span class="n">\d+<\/span> approved<\/span>/);
  assert.match(html, /mpl2-m--declined[^>]*>[\s\S]*?<\/svg><span class="n">\d+<\/span> declined<\/span>/);
  const legend = /<div class="mpl2-legend" aria-label="Key">([\s\S]*?)<\/div>/.exec(html)[1];
  assert.match(legend, /<\/svg>approved<\/span>/);
  assert.match(legend, /<\/svg>declined<\/span>/);
  assert.match(legend, /<\/svg>awaiting<\/span>/);
  assert.match(legend, /<span class="mpl2-key">not pitched<\/span>/, 'no icon for not pitched, words only');
  assert.ok(!html.includes('mpl2-m--none'));
});
