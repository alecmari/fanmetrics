'use strict';

// tests/opt-w2-u210-roster-fixround.test.js — optimize-16 wave 2b-1, unit 2.10,
// fix round (2026-09-25). Regression pins for the ten issues an independent
// verifier found in the first Roster build (DESIGN-1.6 §5.10, §6, §7):
//   1  the writer line broke apart at 1280 (inline-flex text pieces);
//   2  the 1280 tracks were a private compact tier under the spec's 400px floor;
//   3  the top-post fallback was a glyph plate, hidden below 1100px;
//   4  roster-present wrote ctx.route by hand (pinned in roster-screen.test.js);
//   5  the loading skeleton was not at the loaded page's geometry;
//   6  "Posts this week" and the writer-health track had no columns of their own;
//   7  the scraper's "... See more" was printed in the caption;
//   8  a raw px radius in the CSS;
//   9  (the scrolled-state snapshot: headless evidence, not a unit test);
//  10  loadWorkspace built the roster block for every caller (the menu bar).
// 2026-09-27 optimize-16 W2 integration: items 2 and 6 are re-pinned to the
// verifier's second verdict: §5.10's five data tracks with no minimum table
// width (no sideways scroll at 1280–1728 with the sidebar open, heads pinned),
// "Posts this week" a line under the top post, the oldest capture a line in
// the Artist cell. New pins for the cover grid and the jump card live in
// tests/opt-w2-u210-roster-integrate.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer/social', rel);
const M = require('../electron/v2/read-models/workspace-read-model.js');
const CSS = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-roster.css'), 'utf8');
const CSS_NC = CSS.replace(/\/\*[\s\S]*?\*\//g, '');

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const skipClone = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';
const NOW = '2026-09-25T15:00:00.000Z';

let A; let V;
test.before(async () => {
  A = await import(url('screens/roster/adapter.js'));
  V = await import(url('screens/roster/view.js'));
});

const textOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function block(over = {}) {
  return {
    ok: true, now: NOW,
    windows: { followers: { ok: true, from: '2026-09-14', to: '2026-09-21', days: 7 }, spotify: { ok: true, from: '2026-09-12', to: '2026-09-20', days: 8 } },
    artists: [{
      id: 'x', name: 'Xan', names: 1, accounts: 2, up: null, asOf: '2026-09-21', newer: null,
      followers: { ok: false, reason: 'no_readings', rows: [], narrow: [], wide: [] },
      listeners: { state: 'absent', reason: 'not_collected' }, streams: { state: 'absent', reason: 'not_collected' },
      topPost: {
        state: 'ok',
        post: {
          postId: 7, platform: 'instagram', platformKey: 'instagram', typeWord: 'reel', publishDay: '2026-09-17',
          caption: 'Winter Solace! #holidays', cover: 'https://cdn.example/c.jpg',
          figure: { value: 1094, noun: 'views', metricKey: 'views', date: '2026-09-21', ageDays: 4 },
          words: { display: 'about half of usual' },
        },
      },
      postsThisWeek: { state: 'ok', from: '2026-09-15', to: '2026-09-21', perPlatform: [{ platform: 'facebook', count: 1 }, { platform: 'instagram', count: 1 }] },
      errors: {},
      ...over,
    }],
  };
}
const HEALTH = { now: '2026-09-25', artists: [{ accountId: 'x', connections: [
  { key: 'team:dp', label: 'Daily Playlists', lane: 'team', grade: 'missing', overdue: true, ageDays: 74, pitching: true,
    lastCollected: { day: '2026-07-13' }, captureDays: ['2026-06-12', '2026-06-26', '2026-07-06', '2026-07-13'] },
  { key: 'auto:fb', label: 'Facebook', lane: 'auto', grade: 'current', overdue: false, ageDays: 1, lastCollected: { day: '2026-09-24' }, captureDays: [] },
  { key: 'auto:sp', label: 'Spotify top tracks', lane: 'auto', grade: 'stopped', ageDays: 109 },
] }] };

// ── 1 · the writer line never breaks into loose pieces ─────────────────────
test('1: the oldest-capture line is one wrapping line (source, then its age whole); no inline-flex text pieces', () => {
  const html = V.renderRoster(A.buildRosterVM({ status: 'ready', block: block(), health: HEALTH, spans: {} }), { collectRole: 'writer' });
  assert.doesNotMatch(html, /rst-oldest/, 'the retired inline-flex writer line is gone');
  assert.doesNotMatch(CSS, /\.rst-oldest/);
  // 2026-09-27 W2 integration: the line lives in the Artist cell (§5.10 cell 1).
  const art = html.match(/<th scope="row" class="rst-c rst-c--art"[\s\S]*?<\/th>/)[0];
  const line = art.match(/<p class="rst-old">([\s\S]*?)<\/p>/);
  assert.ok(line, 'one paragraph holds the source and its age');
  assert.match(line[1], /Oldest capture: <span class="rst-old__l">Daily Playlists<\/span> <span class="rst-nw rst-old__late">· <span class="n">74<\/span> days<\/span>/,
    'the age and its separator are one nowrap unit: a "·" is never left alone on a line');
  assert.match(line[1], /data-action="route" data-route="connections"/);
});

// ── 2 · §5.10 tracks, no private compact tier ──────────────────────────────
test('2: the tracks are §5.10’s (190px · minmax(400px,1.7fr) · 1fr · 1fr · 1.35fr; ≥2200 240px · minmax(520px,1.6fr) · … 1.4fr)', () => {
  for (const [k, v] of [['--rst-art', '190px'], ['--rst-fol-min', '400px'], ['--rst-fol-fr', '1.7'], ['--rst-post-fr', '1.35']]) {
    assert.match(CSS_NC, new RegExp(`${k}: ${v.replace('.', '\\.')};`), `${k} ${v}`);
  }
  const wide = CSS_NC.match(/@container rst \(min-width: 1840px\) \{\s*\.rst-table \{([\s\S]*?)\}/);
  assert.ok(wide, 'the ≥ 2200 tier');
  for (const [k, v] of [['--rst-art', '240px'], ['--rst-fol-min', '520px'], ['--rst-fol-fr', '1.6'], ['--rst-post-fr', '1.4']]) {
    assert.match(wide[1], new RegExp(`${k}: ${v.replace('.', '\\.')};`), `wide ${k} ${v}`);
  }
  assert.match(CSS_NC, /--rst-fol: max\(var\(--rst-fol-min\),/, 'followers never go under the floor');
  assert.doesNotMatch(CSS_NC, /max-width: 1099px/, 'the private compact tier is gone');
  assert.doesNotMatch(CSS_NC, /\.rst-fr__per[^{]*\{[^}]*text-overflow: ellipsis/, 'a persona name is never cut');
  // 2026-09-27 W2 integration: the five tracks fit the page at 1280–1728 with
  // the sidebar open, so there is no minimum table width and no sideways
  // scroll in the plate (which also kept the heads from pinning).
  assert.doesNotMatch(CSS_NC, /overflow-x: auto/, 'the table never scrolls sideways');
  assert.doesNotMatch(CSS_NC, /--rst-min|min-width: var\(--rst/, 'no self-imposed minimum table width');
  assert.doesNotMatch(CSS_NC, /--rst-week-fr|--rst-hl-fr|rst-col--week|rst-col--hl/, 'five data tracks, no sixth or seventh');
});

// ── 3 · real artwork, else a text card; never hidden ───────────────────────
test('3: the top post shows its cover when resolved, a text card otherwise; the slot is never hidden', () => {
  const b = block();
  const cover = b.artists[0].topPost.post.cover;
  const card = V.renderRoster(A.buildRosterVM({ status: 'ready', block: b, spans: {} }), { collectRole: 'writer', mediaCache: {} });
  assert.match(card, /<p class="rst-post__card"><span class="rst-post__cq">Winter Solace! #holidays<\/span><\/p>/, 'the text card carries the caption');
  assert.doesNotMatch(card, /rst-post__cap/, 'the caption is printed once');
  const art = V.renderRoster(A.buildRosterVM({ status: 'ready', block: b, spans: {} }), { collectRole: 'writer', mediaCache: { [cover]: 'data:image/png;base64,AAAA' } });
  assert.match(art, /<span class="rst-post__art"><img src="data:image\/png;base64,AAAA"/);
  assert.match(art, /rst-post__cap/);
  const pending = V.renderRoster(A.buildRosterVM({ status: 'ready', block: b, spans: {} }), { collectRole: 'writer', mediaCache: { [cover]: 'pending' } });
  assert.match(pending, /<div data-cover-slot="cs\d+" class="rst-post rst-post--text"/, 'the whole block is the cover slot, so a landing cover swaps it in');
  const none = block();
  none.artists[0].topPost.post.caption = null;
  const empty = V.renderRoster(A.buildRosterVM({ status: 'ready', block: none, spans: {} }), { collectRole: 'writer' });
  assert.match(empty, /rst-post__card is-empty"><span class="rst-post__cq">No caption</, 'no caption still keeps the card');
  assert.doesNotMatch(CSS_NC, /rst-post__art[^{]*\{[^}]*display: none/);
});

// ── 5 · the skeleton is the loaded page's geometry ─────────────────────────
test('5: loading keeps the heads with their basis lines, the Present button, and six follower lines per row', () => {
  const vm = A.buildRosterVM(null, { artistCount: 2 });
  const html = V.renderRoster(vm, { collectRole: 'writer' });
  const ready = V.renderRoster(A.buildRosterVM({ status: 'ready', block: block(), health: HEALTH, spans: {} }), { collectRole: 'writer' });
  const heads = (h) => (h.match(/<span class="rst-th__t">[^<]+<\/span>/g) || []);
  assert.deepEqual(heads(html), heads(ready), 'the same heads');
  assert.equal((html.match(/rst-th__b/g) || []).length, (ready.match(/rst-th__b/g) || []).length, 'every loading head keeps its basis line');
  // 2026-09-27 W2 integration: five heads, each with its basis line (Artist too).
  assert.equal((html.match(/rst-th__b/g) || []).length, 5, 'every head, Artist included');
  assert.match(html, /<button type="button" class="btn primary rst-btn" disabled aria-disabled="true">Present both artists<\/button>/);
  assert.equal((html.match(/rst-row--sk/g) || []).length, 2, 'one skeleton row per listed artist');
  assert.equal((html.match(/rst-fr rst-fr--sk/g) || []).length, 12, 'six follower lines per row');
  assert.equal((html.match(/<col /g) || []).length, (ready.match(/<col /g) || []).length, 'the same tracks');
  assert.doesNotMatch(html, /rst-sk--av"[^>]*><\/span><span class="rst-sk" style/, 'the avatar placeholder no longer shares a line with a margin-less bar');
});

// ── 6 · Posts this week and the oldest capture fold into existing cells ────
// 2026-09-27 optimize-16 W2 integration (second verdict): §5.10's five data
// tracks for every role; the week's posts are a line under the top post and
// the oldest capture a line in the Artist cell.
test('6: five columns for writer and reader; the week’s posts under the top post; cols match heads', () => {
  const data = { status: 'ready', block: block(), health: HEALTH, spans: {} };
  const writer = V.renderRoster(A.buildRosterVM(data), { collectRole: 'writer' });
  const reader = V.renderRoster(A.buildRosterVM(data), { collectRole: 'reader' });
  const heads = (h) => (h.match(/<th scope="col"/g) || []).length;
  const cols = (h) => (h.match(/<col /g) || []).length;
  const cells = (h) => (h.match(/<tr class="rst-row"[\s\S]*?<\/tr>/)[0].match(/<t[dh] [^>]*class="rst-c /g) || []).length;
  for (const h of [writer, reader]) { assert.equal(heads(h), 5); assert.equal(cols(h), 5); assert.equal(cells(h), 5); }
  assert.match(writer, /<span class="rst-th__t">Artist<\/span><span class="rst-th__b"><button[^>]*accounts up this week/, 'the Artist head keeps its basis behind an info tip');
  assert.doesNotMatch(writer, /rst-c--week|rst-c--hl|Posts this week<\/span><span class="rst-th__b"/);
  const post = writer.match(/<td class="rst-c rst-c--post"[\s\S]*?<\/td>/)[0];
  const pw = post.match(/<p class="rst-pw"[\s\S]*?<\/p>/);
  assert.ok(pw, 'the week’s posts are a line in the Top post cell');
  assert.match(pw[0], /aria-label="Posts Sep 15–21, per platform"/);
  assert.match(textOf(pw[0]), /Posts Sep 15–21 .*Facebook 1 .*Instagram 1/, 'per platform, never summed');
  assert.doesNotMatch(textOf(pw[0]), /\b2\b/, 'no total of the two');
  assert.doesNotMatch(reader, /Oldest capture|rst-old/);
});

test('6: captureTicks and healthVM — never an empty week for a source that keeps no capture days', () => {
  const t = A.captureTicks(['2026-06-12', '2026-07-06', '2026-07-13', '2026-09-21'], '2026-09-25');
  assert.equal(t.length, 12);
  assert.equal(t[11].to, '2026-09-25');
  assert.equal(t[0].from, '2026-07-04');
  assert.deepEqual(t.filter((w) => w.on).map((w) => w.to), ['2026-07-10', '2026-07-17', '2026-09-25']);
  assert.equal(A.captureTicks([], '2026-09-25'), null, 'automatic lanes keep no capture days: no ticks at all, never 0 of 12');
  const h = A.healthVM(HEALTH.artists[0].connections.concat([{ key: 'team:sh', label: 'SubmitHub', lane: 'team', grade: 'missing', overdue: true, ageDays: 20 }]), '2026-09-25');
  assert.equal(h.label, 'Daily Playlists');
  assert.equal(h.moreText, '1 more overdue in Connections');
  assert.equal(A.healthVM([], '2026-09-25').state, 'none');
});

// ── 7 · the scraper's fold is not caption text ─────────────────────────────
test('7: "… See more" is the page’s fold, never caption text; the cut stays one ellipsis', () => {
  assert.equal(M._unfold('My reaction to singing with Raphael Dubré The Stage ... See more'), 'My reaction to singing with Raphael Dubré The Stage…');
  assert.equal(M._unfold('a b… See more'), 'a b…');
  assert.equal(M._unfold('see more of us'), 'see more of us', 'only the trailing fold');
  assert.equal(M._unfold('plain words'), 'plain words');
});

test('7 (clone): no top-post caption on the roster carries "See more"', { skip: skipClone }, () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const r = M.loadRoster(db, { now: NOW });
    for (const a of r.artists) {
      const cap = a.topPost && a.topPost.post ? a.topPost.post.caption : null;
      if (cap) assert.doesNotMatch(cap, /see more/i, a.name);
    }
    const max = r.artists.find((a) => a.name === 'Elias Thorne');
    assert.equal(max.topPost.post.caption, 'My reaction to singing with Raphael Dubré The Stage…');
  } finally { db.close(); }
});

// ── 8 · tokens only ─────────────────────────────────────────────────────────
test('8: no raw px radius and no hex in 20-roster.css', () => {
  assert.doesNotMatch(CSS_NC, /border-radius:\s*\d/);
  assert.doesNotMatch(CSS_NC, /#[0-9a-f]{3,8}\b/i);
});

// ── 9 · the pinned heads sit under the hard edge ───────────────────────────
test('9: heads pin at the scroller’s content edge (0 = directly under the 76px hard edge); no scrolling plate to trap them', () => {
  assert.match(CSS_NC, /\.rst-th \{\s*position: sticky;\s*top: var\(--rst-sticky\);/);
  assert.match(CSS_NC, /--rst-sticky: 0px;/);
});

// ── 10 · only the Roster pays for the Roster block ──────────────────────────
test('10: loadWorkspace builds the roster block only when asked', () => {
  assert.equal('roster' in M.loadWorkspace({ settings: { user: { name: 'T' }, orgMode: false, aiEnabled: false } }), false, 'the menu bar’s read never pays');
  assert.equal('roster' in M.loadWorkspace({ roster: false }), false);
  assert.equal('roster' in M.loadWorkspace({ roster: true }), true);
  // 2026-09-27 optimize-16 W2 integration: the IPC handler now forwards `{ roster }`,
  // so a bare call (boot, Today, Settings…) no longer pays for the block.
  assert.equal('roster' in M.loadWorkspace(), false, 'a plain workspace.load never pays');
  const handlers = fs.readFileSync(path.join(ROOT, 'electron/ipc-handlers.js'), 'utf8');
  assert.match(handlers, /loadWorkspace\(\{ roster: !!\(opts && opts\.roster === true\) \}\)/, 'the handler forwards only the roster flag');
  const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  assert.match(preload, /opts && opts\.roster === true \? ipcRenderer\.invoke\(C\.V2\.WORKSPACE_LOAD, \{ roster: true \}\) : ipcRenderer\.invoke\(C\.V2\.WORKSPACE_LOAD\)/, 'preload forwards only the roster flag');
  const menubar = fs.readFileSync(path.join(ROOT, 'electron/menubar/index.js'), 'utf8');
  assert.match(menubar, /loadWorkspace\(\{ settings \}\)/, 'the menu bar passes options, so it is skipped');
  const adapter = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/roster/adapter.js'), 'utf8');
  assert.match(adapter, /api\.v2\.workspace\.load\(\{ roster: true \}\)/, 'the Roster screen asks for its block');
});
