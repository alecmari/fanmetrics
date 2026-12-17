'use strict';

// tests/r19-d-releases-pitching.test.js — 1.9 Plan D, Releases Task 11 (and
// Task 11a below): Pitching on the kit.
//
//   · curator names carry the K15 curator badge;
//   · an awaiting row's followers figure sits in its own number host
//     (numAttrs, ref playlist:<playlistId>:followers) nested inside the row's
//     own pitching-row-menu host, so a right-click on the number opens the
//     number menu and anywhere else on the row opens the row menu; a missing
//     followers count is a gap with no menu;
//   · the follow-up sentence quotes the owner-typed playlist or curator name;
//   · order (S13): lead, lanes, then one quiet tray (truth, freshness,
//     misattribution); a trust-blocking freshness item is one kit banner line
//     above the lanes;
//   · tabs (S15) through K2, the lead's figures with numAttrs and one short
//     visible fact line, lanes with list keys (S14), empty and loading on K17.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom.js');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const V = () => import(url('screens', 'music', 'pitching', 'view.js'));

const NOW = Date.parse('2026-11-15T18:00:00Z');
const ART = 'art-1';
const WRITER = { activeArtistId: ART, artistName: 'Delia Marsh', collectRole: 'writer' };
const READER = { activeArtistId: ART, artistName: 'Delia Marsh', collectRole: 'reader' };

function vm({ spotifyCaptured = null } = {}) {
  // `kind: 'plain'` draws the plain records card (no platform page figures).
  const truth = { submithub: { kind: 'plain', capturedAt: '2026-11-13T12:00:00Z' } };
  if (spotifyCaptured) truth.spotify = { kind: 'plain', capturedAt: spotifyCaptured };
  return {
    submissions: [
      { id: 1, statusKey: 'pending', platformKey: 'spotify', track: 'Paper Moons', trackKey: 'paper moons', playlist: 'Caused By Rain', curator: 'Lo-Fi Lane', playlistSaves: 18400, playlistUrl: 'https://open.spotify.com/playlist/abc', datePitched: '2026-11-03', source: 'manual' },
      { id: 2, statusKey: 'pending', platformKey: 'spotify', track: 'Paper Moons', trackKey: 'paper moons', playlist: '', curator: 'Lo-Fi Lane', playlistSaves: null, datePitched: '2026-11-04', source: 'manual' },
      { id: 3, statusKey: 'pending', platformKey: 'spotify', track: 'Glass', trackKey: 'glass', playlist: '', curator: '', datePitched: '2026-11-05', source: 'manual' },
      { id: 4, statusKey: 'accepted', platformKey: 'submithub', track: 'Glass', trackKey: 'glass', playlist: 'Night Owls', curator: 'Owl <b>x</b>', datePitched: '2026-10-01', dateResolved: '2026-10-05' },
      { id: 5, statusKey: 'rejected', platformKey: 'submithub', track: 'Glass', trackKey: 'glass', playlist: 'Dawn', curator: 'Dawn Co', datePitched: '2026-10-02', dateResolved: '2026-10-06' },
    ],
    truth,
    releases: [],
    pitchesClock: { newestCapture: '2026-11-14', basis: 'capture' },
    filters: {},
  };
}

const rowOf = (html, id) => {
  const i = html.indexOf(`data-row-key="await:${id}"`);
  assert.ok(i > 0, `awaiting row ${id} is drawn`);
  const start = html.lastIndexOf('<li', i);
  const end = html.indexOf('</li>', i);
  return html.slice(start, end + 5);
};

test('an awaiting row: curator badge, followers in a number host nested in the row menu host, the row text around it', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm(), WRITER, { now: NOW });
  const row = rowOf(html, 1);
  // WB fix wave: the badge sits beside the visible name, so it is hidden from assistive tech (the name is read once).
  assert.match(row, /<span class="kit-curator" aria-hidden="true">LL<\/span><span class="ptc-cur__n">Lo-Fi Lane<\/span>/, 'the K15 badge for the curator');
  assert.match(row, /^<li[^>]*data-context-action="pitching-row-menu"/, 'the row keeps its own menu');
  // WB fix wave: the one playlist key (platform|name|curator), and the ref names the pitch record the figure is from.
  assert.match(row, /data-num="playlist:spotify\|caused by rain\|lo fi lane:followers:pitch:1"[^>]*data-num-value="18,400"[^>]*data-num-label="[^"]*not dated"[^>]*data-num-account="art-1"[^>]*data-context-action="num-menu"[^>]*>18,400<\/span> followers/);
  // the words around it read as before
  const text = row.replace(/<[^>]+>/g, '');
  assert.match(text, /Paper Moons→Caused By Rain/);
  assert.match(text, /LLLo-Fi Lane · 18,400 followers · pitched Nov 3/);
});

test('followers missing: a gap and no number host', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm(), WRITER, { now: NOW });
  const row = rowOf(html, 2);
  assert.ok(!row.includes('data-num='), 'no number menu on a gap');
  // Live-look fix 2026-11-17: the missing count is said in words, never a bare dash or zero.
  assert.match(row, /<span class="ptc-row__fol ptc-absent">followers not read<\/span>/);
  assert.doesNotMatch(row, /· — followers|\b0 followers/);
});

test('contextmenu reaches num-menu on the followers figure and pitching-row-menu on the title', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm(), WRITER, { now: NOW });
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, html);
    const row = doc.body.querySelector('[data-row-key="await:1"]');
    const num = row.querySelector('[data-num]');
    const host = (el) => el.closest('[data-context-action]').getAttribute('data-context-action');
    assert.equal(host(num), 'num-menu');
    assert.equal(host(row.querySelector('.ptc-row__song')), 'pitching-row-menu');
    assert.equal(num.parentNode.closest('[data-context-action]'), row, 'the number host sits inside the row host');
  } finally { restore(); }
});

test('loading is kit skeletons only; the empty log is one line and one action', async () => {
  const { renderPlaylistingView } = await V();
  const sk = renderPlaylistingView(null, { ...WRITER, routeLoading: true });
  assert.match(sk, /class="kit-skel kit-skel--/);
  assert.ok(!sk.includes('ptc-skel'));
  const empty = renderPlaylistingView(null, WRITER);
  assert.match(empty, /<p class="kit-empty__line">No pitches logged yet\.<\/p>/);
  assert.equal((empty.match(/data-action="playlisting-log-pitch"/g) || []).length, 1, 'one action');
  assert.match(empty, />Log a pitch…</);
  assert.ok(!empty.includes('ptc-note'), 'no second paragraph');
  assert.ok(!empty.includes('kit-empty__note'), 'no second sentence beside the line');
  assert.ok(!/unread record/.test(empty));
});

test('a reader render: Remind me on a waiting pitch, but no row menu, no Log a pitch, no edit, no delete', async () => {
  const { renderPlaylistingView } = await V();
  const { OWNER_DATA_WRITE_ACTIONS, WRITER_ONLY_ACTIONS } = await import(url('state', 'collect-role.js'));
  // A Journal task is stored on this Mac only: not an owner-data write.
  assert.ok(!OWNER_DATA_WRITE_ACTIONS.includes('pitching-remind'));
  assert.ok(!WRITER_ONLY_ACTIONS.includes('pitching-remind'));
  for (const reader of [READER, { ...WRITER, editionRole: 'reader' }]) {
    const html = renderPlaylistingView(vm(), reader, { now: NOW });
    const row = rowOf(html, 1);
    assert.match(row, /<button type="button" class="btn sm ghost ptc-hover" data-action="pitching-remind" data-text="[^"]+">Remind me<\/button>/, 'Remind me on the awaiting row');
    assert.ok(!row.includes('data-context-action="pitching-row-menu"'), 'no row menu host');
    for (const w of ['pitch-row-delete', 'pitch-status-update', 'pitch-row-reassign', 'pitch-rows-reassign', 'pp-correct-open']) assert.ok(!html.includes(w), `no ${w}`);
  }
  const html = renderPlaylistingView(vm(), READER, { now: NOW });
  assert.ok(!html.includes('pitching-row-menu'), 'no row menu host');
  assert.ok(!html.includes('playlisting-log-pitch'), 'no Log a pitch');
  assert.ok(!html.includes('pitching-log-prefill'));
  const empty = renderPlaylistingView(null, READER);
  assert.ok(!empty.includes('playlisting-log-pitch'));
  assert.match(empty, /No pitches logged yet\./);
});

test('the follow-up sentence quotes the playlist or curator name; Remind me files that sentence', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm(), WRITER, { now: NOW });
  const want1 = 'Follow up on “Paper Moons” to “Caused By Rain” (Spotify, pitched Nov 3)';
  assert.match(rowOf(html, 1), new RegExp(`data-remind-text="${want1.replace(/[()]/g, '\\$&')}"`));
  assert.match(rowOf(html, 2), /data-remind-text="Follow up on “Paper Moons” to “Lo-Fi Lane” \(Spotify, pitched Nov 4\)"/);
  assert.match(rowOf(html, 3), /data-remind-text="Follow up on “Glass” \(Spotify, pitched Nov 5\)"/);

  const created = [];
  const doc = new KitDocument();
  const restore = install(doc);
  globalThis.window.api = { v2: { journal: { create: async (id, data) => { created.push([id, data]); return { ok: true }; } } } };
  try {
    await mount(doc, html);
    const btn = doc.body.querySelector('[data-row-key="await:1"] [data-action="pitching-remind"]');
    const { actions } = await import(url('screens', 'music', 'pitching', 'handlers.js'));
    await actions['pitching-remind'](btn, { ...WRITER }, 'click');
    assert.deepEqual(created, [[ART, { body: want1, kind: 'task', scopeType: 'artist' }]]);
  } finally { restore(); }
});

test('order (S13): lead, then the lanes, then one tray holding truth, freshness and misattribution', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm({ spotifyCaptured: '2026-11-14T12:00:00Z' }), WRITER, { now: NOW });
  const lead = html.indexOf('class="ptc-lead');
  const lanes = html.indexOf('class="ptc-lanes');
  const awaiting = html.indexOf('ptc-lane--await');
  const tray = html.indexOf('class="kit-tray ptc-quiet');
  assert.ok(lead > 0 && lead < lanes && lanes < awaiting, 'lead first, then the lanes');
  assert.ok(tray > awaiting, 'the tray comes after the lanes');
  const trayEnd = html.indexOf('</section>', html.indexOf('ptc-perf') > 0 ? tray : tray);
  for (const cls of ['ptc-truths', 'ptc-fresh']) {
    const at = html.indexOf(`class="${cls}`);
    assert.ok(at > tray, `${cls} inside the tray, after the lanes`);
  }
  assert.ok(trayEnd > tray);
  assert.ok(!html.includes('kit-banner'), 'every read current: no banner');
  assert.ok(html.indexOf('ptc-perf') > tray, 'performance last');
});

test('a stale Pitching read: one kit banner line above the lanes', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm(), WRITER, { now: NOW });
  assert.equal((html.match(/class="kit-banner kit-banner--needs-you"/g) || []).length, 1);
  assert.ok(html.indexOf('kit-banner') < html.indexOf('class="ptc-lanes'));
  assert.ok(html.indexOf('kit-banner') > html.indexOf('class="ptc-lead'));
});

test('tabs (S15): the view switch is K2; pressing Curators asks for curators', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm(), WRITER, { now: NOW });
  const seg = /<div class="kit-seg[^"]*" role="tablist" aria-label="Pitching view"[\s\S]*?<\/div>/.exec(html);
  assert.ok(seg, 'kit segmented');
  assert.equal((seg[0].match(/role="tab"/g) || []).length, 3);
  assert.match(seg[0], /aria-selected="true"[^>]*data-action="playlisting-set-view" data-value="followups"/);
  assert.ok(!html.includes('ptc-tabs'));
  assert.ok(!/class="segmented/.test(html));
  const { actions } = await import(url('screens', 'music', 'pitching', 'handlers.js'));
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, seg[0]);
    const cur = doc.body.querySelector('[data-value="curators"]');
    const ctx = { ...WRITER, _render() {} };
    actions['playlisting-set-view'](cur, ctx, 'click');
    assert.equal(ctx.playlistingViewMode, 'curators');
  } finally { restore(); }
});

test('lead (S15): accepted, rate and oldest carry numAttrs; short tips only; a visible fact line', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm(), WRITER, { now: NOW });
  const lead = html.slice(html.indexOf('<section class="ptc-lead'), html.indexOf('</section>', html.indexOf('<section class="ptc-lead')));
  assert.match(lead, /data-num="pitching:art-1:accepted:last-90"[^>]*data-num-value="1"/);
  assert.match(lead, /data-num="pitching:art-1:rate:last-90"[^>]*data-num-value="50\.0%"/);
  assert.match(lead, /data-num="pitching:art-1:oldest"[^>]*data-num-value="11 d"/);
  for (const m of lead.matchAll(/data-pop="fk:([^"]*)"/g)) assert.ok(m[1].length <= 80, `tip too long: ${m[1]}`);
  assert.match(lead.replace(/<[^>]+>/g, ''), /By pitch date, to Nov 14/, 'sentence case (WB fix wave)');
});

test('list keys (S14): the Awaiting and Pitch next roots carry data-list-keys, each row data-row', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm({ spotifyCaptured: '2026-11-14T12:00:00Z' }), WRITER, { now: NOW });
  assert.match(html, /<section class="ptc-card ptc-lane ptc-lane--await"[^>]*data-list-keys/);
  assert.match(html, /<section class="ptc-card ptc-lane ptc-lane--next"[^>]*data-list-keys/);
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, html);
    for (const sel of ['.ptc-lane--await', '.ptc-lane--next']) {
      const lane = doc.body.querySelector(sel);
      for (const li of lane.querySelectorAll('li.ptc-row')) assert.ok(li.hasAttribute('data-row'), `${sel} row has data-row`);
    }
    assert.ok(doc.body.querySelectorAll('.ptc-lane--await li.ptc-row').length >= 3);
    assert.ok(doc.body.querySelectorAll('.ptc-lane--next li.ptc-row').length >= 1);
  } finally { restore(); }
});

test('curator names are escaped inside their badges', async () => {
  const { renderCurators } = await import(url('screens', 'music', 'pitching', 'curators-view.js'));
  const html = renderCurators(vm(), WRITER);
  assert.ok(!html.includes('<b>x</b>'));
  // WB fix wave: the badge beside the name is hidden from assistive tech; the escaped name is the visible one.
  assert.match(html, /class="kit-curator" aria-hidden="true">O[^<]*<\/span><span class="ptc-cur__n">Owl &lt;b&gt;x&lt;\/b&gt;</);
});

// ── Task 11a: the Pitching Log table on the kit (design review S14) ─────────

const LOG = (extra = {}) => ({ ...WRITER, playlistingViewMode: 'log', ...extra });

test('Log: a kit.table root with list keys; the sorted header keeps its aria-sort', async () => {
  const { renderPlaylistingView } = await V();
  const html = renderPlaylistingView(vm(), LOG(), { now: NOW });
  assert.match(html, /<div class="kit-table" id="ptc-log" role="region" tabindex="0" aria-labelledby="ptc-log-caption" data-list-keys/);
  assert.ok(!html.includes('ptc-sort'), 'no hand sort buttons');
  assert.match(html, /<th scope="col" class="kit-table__h" aria-sort="descending"><button type="button" class="kit-table__sort" data-action="playlisting-sort" data-sort-key="date"><span class="kit-table__lbl">Pitched<\/span>/);
  const asc = renderPlaylistingView(vm(), LOG({ playlistingSort: { key: 'track', dir: 'asc' } }), { now: NOW });
  assert.match(asc, /aria-sort="ascending"><button type="button" class="kit-table__sort" data-action="playlisting-sort" data-sort-key="track">/);
  for (const key of ['track', 'playlist', 'platform', 'status', 'date', 'resolved']) {
    assert.match(html, new RegExp(`data-action="playlisting-sort" data-sort-key="${key}"`), `${key} sorts`);
  }
  assert.match(html, /<tr class="kit-table__row" data-row="1" tabindex="-1" data-pitch-row="1">/);
});

test('Log: pressing a sortable header fires playlisting-sort with its key; its stable selector finds it alone', async () => {
  const { renderPlaylistingView } = await V();
  const { actions } = await import(url('screens', 'music', 'pitching', 'handlers.js'));
  const { stableSelectorFor } = await import(url('core', 'scroll-keeper.js'));
  const html = renderPlaylistingView(vm(), LOG(), { now: NOW });
  const hadCss = typeof globalThis.CSS !== 'undefined';
  if (!hadCss) globalThis.CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, html);
    const btn = doc.body.querySelector('#ptc-log button[data-sort-key="platform"]');
    const ctx = { ...LOG(), _rerenderWithLoad() {} };
    actions['playlisting-sort'](btn, ctx, 'click');
    assert.deepEqual(ctx.playlistingSort, { key: 'platform', dir: 'desc' });
    const sel = stableSelectorFor(btn);
    assert.equal(sel, '[data-action="playlisting-sort"][data-sort-key="platform"]');
    const hits = doc.body.querySelectorAll(sel);
    assert.equal(hits.length, 1);
    assert.ok(hits[0] === btn);
  } finally { restore(); if (!hadCss) delete globalThis.CSS; }
});

test('Log: a pitch with no date shows a gap mark, never a made-up date; curator names come out escaped with their badge', async () => {
  const { renderPlaylistingView } = await V();
  const v = vm();
  v.submissions.push({ id: 9, statusKey: 'pending', platformKey: 'submithub', track: 'Undated', trackKey: 'undated', playlist: 'Lofi', curator: '<b>Cur</b>', datePitched: '—' });
  const html = renderPlaylistingView(v, LOG({ playlistingRowsPerPage: 50 }), { now: NOW });
  const i = html.indexOf('data-row="9"');
  assert.ok(i > 0);
  const row = html.slice(i, html.indexOf('</tr>', i));
  assert.match(row, /class="kit-gap" role="img" aria-label="Date unknown"/);
  assert.ok(!/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d/.test(row.replace(/<[^>]+>/g, ' ')), 'no date printed');
  assert.ok(!html.includes('<b>Cur</b>'));
  assert.match(row, /class="kit-curator" aria-hidden="true">[^<]*<\/span><span class="ptc-cur__n">&lt;b&gt;Cur&lt;\/b&gt;</);
});

test('Log: an empty log is the table\'s one empty line; a reader gets the same table without row actions', async () => {
  const { renderLog } = await import(url('screens', 'music', 'pitching', 'log-view.js'));
  const empty = renderLog({ submissions: [], filters: {} }, LOG());
  assert.match(empty, /<tr class="kit-table__empty"><td colspan="7"><div class="kit-empty"><p class="kit-empty__line">No pitches logged yet\.<\/p>/);
  const reader = renderLog(vm(), { ...READER, playlistingViewMode: 'log' });
  assert.match(reader, /id="ptc-log"/);
  assert.ok(!reader.includes('pitch-row-delete'));
  assert.ok(!reader.includes('pitch-status-update'));
});
