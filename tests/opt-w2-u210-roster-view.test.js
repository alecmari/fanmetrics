'use strict';

// tests/opt-w2-u210-roster-view.test.js — optimize-16 wave 2b-1, unit 2.10
// (2026-09-25). The Roster view model and view (DESIGN-1.6 §5.10, §4, §7):
// the lede names the real comparison days, sentence-case heads with one basis
// line, passport cells, the chart kernel's sparklines, hidden spans dropped
// and named, every cell a door to its home, writer-only controls removed for
// readers, the typed states, real table semantics, and no totals.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer/social', rel);
const M = require('../electron/v2/read-models/workspace-read-model.js');

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const skipClone = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';
const NOW = '2026-09-25T15:00:00.000Z';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';

let A; let V;
test.before(async () => {
  A = await import(url('screens/roster/adapter.js'));
  V = await import(url('screens/roster/view.js'));
});

const textOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

function passport(n, from, extra = {}) {
  return {
    metric: { kind: 'followers', noun: 'followers' }, whose: { platform: 'instagram' }, value: { n }, period: { kind: 'point' },
    asOf: { basis: 'moment', dataDate: '2026-09-21' }, exact: { mark: null },
    compare: from == null ? null : {
      from: { n: from, date: '2026-09-14' }, to: { n, date: '2026-09-21' }, sameSource: true, reason: null,
      delta: n - from, pct: ((n - from) / from) * 100, days: 7, ...extra,
    },
  };
}
function block(artistOverrides = {}) {
  return {
    ok: true, now: NOW,
    windows: { followers: { ok: true, from: '2026-09-14', to: '2026-09-21', days: 7 }, spotify: { ok: true, from: '2026-09-12', to: '2026-09-20', days: 8 } },
    artists: [{
      id: 'x', name: 'Xan <b>', names: 2, accounts: 3, up: { up: 1, of: 1 }, asOf: '2026-09-21', newer: null,
      followers: {
        ok: true, narrow: ['instagram'], wide: ['instagram'],
        rows: [{
          key: 'instagram', platformKey: 'instagram', platform: 'instagram', handleText: '@xan', noun: 'followers', state: 'change',
          change: 10, primary: true, passport: passport(1080, 1070),
          spark: { from: '2026-06-30', to: '2026-09-21', points: ['2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21'].map((date, i) => ({ date, value: 1050 + i * 10, source: 'captured', step: 0 })) },
        }],
      },
      listeners: { state: 'absent', reason: 'not_collected', passport: null },
      streams: { state: 'absent', reason: 'not_collected', passport: null },
      topPost: { state: 'none' },
      postsThisWeek: { state: 'none', perPlatform: [] },
      errors: {},
      ...artistOverrides,
    }],
  };
}

test('lede, heads and footer: the real days, one basis line each, no totals', () => {
  const vm = A.buildRosterVM({ status: 'ready', block: block(), spans: {} });
  const html = V.renderRoster(vm, { collectRole: 'writer' });
  const t = textOf(html);
  assert.match(t, /Is each artist growing\? Followers compare Mon Sep 14 → Mon Sep 21 ?; Spotify compares Sep 12 → Sep 20 ?\(Spotify’s dates\)\./);
  for (const h of ['Artist', 'Followers', 'Spotify monthly listeners', 'Spotify streams', 'Top post this week']) {
    assert.match(html, new RegExp(`<th scope="col"[^>]*><span class="rst-th__t">${h}</span>`), `head ${h}`);
  }
  // 2026-09-27 optimize-16 w2c: weekly-change bars are the default face, so the basis drops "lines:".
  assert.match(html, /same source only · Sep 14–21 · 12 weeks, own scale/);
  assert.match(html, /rolling 28-day total, not new streams/);
  assert.match(t, /never added across accounts, platforms or artists/);
  assert.match(t, /Days are Central time/);
  assert.match(t, /share 20 of their 28 days/);
  assert.doesNotMatch(t, /\breach\b|\btotal of\b/i);
});

test('real table semantics: th scope="col" heads, th scope="row" per artist, a caption; no inline handlers, escaped data', () => {
  const html = V.renderRoster(A.buildRosterVM({ status: 'ready', block: block(), spans: {} }), { collectRole: 'writer' });
  assert.match(html, /<table class="rst-table"><caption/);
  assert.equal((html.match(/<th scope="row"/g) || []).length, 1);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(html, /Xan <b>/);
  assert.match(html, /Xan &lt;b&gt;/);
  assert.match(html, /data-scroll-edge="hard"/, 'pinned heads run the hard scroll edge');
  assert.doesNotMatch(html, /backdrop-filter|class="[^"]*\blg\b/, 'no glass on content');
});

test('every cell opens its home through open-artist-at; numbers open the About card', () => {
  const html = V.renderRoster(A.buildRosterVM({ status: 'ready', block: block(), spans: {} }), { collectRole: 'writer' });
  assert.match(html, /<th scope="row" class="rst-c rst-c--art" data-action="open-artist-at" data-artist-id="x" data-route="today"/);
  assert.match(html, /<td class="rst-c rst-c--fol" data-action="open-artist-at" data-artist-id="x" data-route="explore" data-seg="audience"/);
  assert.match(html, /<td class="rst-c rst-c--num" data-action="open-artist-at" data-artist-id="x" data-route="music" data-section="catalog"/);
  assert.match(html, /<td class="rst-c rst-c--post" data-action="open-artist-at" data-artist-id="x" data-route="content"/);
  assert.match(html, /class="rst-door"[^>]*data-route="explore"/, 'a keyboard door inside the Spotify cell');
  assert.match(html, /class="pp-num[^"]*" data-action="passport:open"/);
});

test('writer-only controls are removed for readers, never disabled; readers get the as-of line', () => {
  const b = block();
  const health = { artists: [{ accountId: 'x', connections: [
    { label: 'SubmitHub', lane: 'team', grade: 'missing', ageDays: 102, pitching: true, lastCollected: { day: '2026-06-15' } },
    { label: 'Spotify top tracks', lane: 'auto', grade: 'stopped', ageDays: 107, lastCollected: { day: '2026-06-10' } },
    { label: 'Imports', lane: 'import', grade: 'current', ageDays: 116, lastCollected: { day: '2026-06-01' } },
  ] }] };
  const writer = V.renderRoster(A.buildRosterVM({ status: 'ready', block: b, health, spans: {} }), { collectRole: 'writer' });
  const reader = V.renderRoster(A.buildRosterVM({ status: 'ready', block: b, health, spans: {} }), { collectRole: 'reader' });
  assert.match(writer, /data-action="open-add-artist">Add artist…</);
  assert.match(writer, /data-action="open-edit-artist" data-artist-id="x"/);
  // 2026-09-27 optimize-16 W2 integration: the oldest capture is back in the
  // Artist cell as §5.10 cell 1's one line (the separate track made the table
  // overflow at 1280–1512 with the sidebar open).
  assert.match(textOf(writer), /Oldest capture: SubmitHub · 102 days/, 'the most overdue running collector; stopped and imports are not chores');
  assert.doesNotMatch(writer, /rst-c--hl|<span class="rst-th__t">Oldest capture/, 'no writer-health track');
  assert.match(writer, /data-route="connections"/);
  for (const w of ['open-add-artist', 'open-edit-artist', 'Oldest capture', 'data-route="connections"']) assert.ok(!reader.includes(w), `reader: ${w} removed`);
  assert.match(textOf(reader), /Numbers as of Sep 21/);
  assert.match(writer, /Pitching isn’t on Roster\. Its statuses were last captured Jun 15 \(Xan &lt;b&gt;\)/);
  // FU-BOOT rev2 (N5): the name is escaped inside its own bidi isolate.
  assert.match(reader, /data-action="roster-present">Present <bdi>Xan &lt;b&gt;<\/bdi></);
});

test('the size flag, the switch row and the not-read row say what they are (no delta across a switch)', () => {
  const rows = [
    {
      key: 'instagram', platformKey: 'instagram', platform: 'instagram', handleText: '@xan', noun: 'followers', state: 'change', change: 8851,
      primary: true, passport: passport(36802, 27951, { unusual: true, jump: true }),
      jump: { pct: 31.666, days: 7, usualPct: 0.06, postsBetween: 2, postIds: [1, 2], interval: { from: '2026-09-14', to: '2026-09-21', precisionDays: 7 } },
      spark: null,
    },
    {
      key: 'facebook', platformKey: 'facebook', platform: 'facebook', handleText: 'xanpage', noun: 'followers', state: 'switch', change: null,
      primary: false, persona: 'Other name', passport: { ...passport(15845, null), compare: { sameSource: false, reason: 'source_changed', switchDate: '2026-09-21' } },
      switch: { date: '2026-09-21', reason: 'source_changed', fromNoun: 'page likes', toNoun: 'followers', inWindow: true }, spark: null,
    },
    {
      key: 'twitch', platformKey: 'twitch', platform: 'twitch', handleText: '@xan', noun: 'followers', state: 'not_read', change: null,
      primary: true, passport: passport(2959, null), notReadSince: '2026-08-30', spark: null,
    },
  ];
  const b = block({ followers: { ok: true, rows, narrow: ['instagram', 'facebook', 'twitch'], wide: ['instagram', 'facebook', 'twitch'] } });
  const html = V.renderRoster(A.buildRosterVM({ status: 'ready', block: b, spans: {} }), { collectRole: 'writer' });
  const t = textOf(html);
  assert.match(t, /Unusual jump: \+31\.7% in a week \(usually under 1%\)/);
  assert.match(t, /2 posts between the readings/);
  assert.match(t, /page likes → followers/);
  assert.match(t, /15,845 on Sep 21, the first reading as followers/);
  assert.match(t, /Other name/, 'a second name is said beside its handle');
  const fbRow = html.slice(html.indexOf('data-state="switch"'), html.indexOf('data-state="not_read"'));
  assert.doesNotMatch(fbRow, /pp-d--up|pp-d--down|\+2,325/, 'no delta across the switch');
  assert.match(t, /no reading since Aug 30/);
  assert.match(html, /pp-d--material/, 'colour only on the unusual move');
  assert.equal((html.match(/<svg class="rst-mk"/g) || []).length >= 2, true, 'the flag and switch marks are SVG, never font glyphs');
});

test('sparklines come from the chart kernel, drop the owner’s hidden spans, and the footer names them', () => {
  const spans = { x: [{ id: 1, platformKey: 'instagram', fromDay: '2026-09-01', toDay: '2026-09-10', reason: 'copied_history' }] };
  const vm = A.buildRosterVM({ status: 'ready', block: block(), spans });
  const row = vm.artists[0].followers.rows[0];
  assert.equal(row.spark.dropped, 1, 'the Sep 7 reading is left undrawn');
  assert.ok(row.spark.series.points.every((p) => p.date !== '2026-09-07'));
  const html = V.renderRoster(vm, { collectRole: 'writer' });
  assert.match(html, /<svg class="ck-spark"/, 'the kernel draws it');
  assert.match(html, /<li>Xan &lt;b&gt; · Instagram @xan: [^<]*hidden on charts \(looks copied\)<\/li>/);
  assert.equal(vm.hiddenNotes.length, 1);
  assert.match(vm.hiddenNotes[0], /hidden on charts \(looks copied\)/);
  const clean = A.buildRosterVM({ status: 'ready', block: block(), spans: {} });
  assert.equal(clean.hiddenNotes.length, 0, 'no note when nothing is hidden');
});

test('states: loading skeleton at final geometry, typed error with Retry, empty roster, per-cell error and quiet cells', () => {
  const loading = V.renderRoster(A.buildRosterVM(null), { collectRole: 'writer' });
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /rst-row--sk/);
  const error = V.renderRoster(A.buildRosterVM({ status: 'error', error: 'read_failed' }), { collectRole: 'writer' });
  assert.match(error, /role="alert"/);
  assert.match(error, /data-action="roster-retry"/);
  const empty = V.renderRoster(A.buildRosterVM({ status: 'ready', block: { ok: false, reason: 'no_artists', now: NOW, windows: {}, artists: [] } }), { collectRole: 'writer' });
  assert.match(empty, /Add your first artist…/);
  const emptyReader = V.renderRoster(A.buildRosterVM({ status: 'ready', block: { ok: false, reason: 'no_artists', now: NOW, windows: {}, artists: [] } }), { collectRole: 'reader' });
  assert.doesNotMatch(emptyReader, /open-add-artist/);
  const broken = block({ errors: { spotify: 'read_failed' }, listeners: { state: 'error' }, streams: { state: 'error' },
    followers: { ok: false, reason: 'no_readings', rows: [], narrow: [], wide: [] } });
  const html = V.renderRoster(A.buildRosterVM({ status: 'ready', block: broken, spans: {} }), { collectRole: 'writer' });
  assert.match(textOf(html), /Not enough readings in this window/);
  assert.equal((html.match(/rst-cellerr/g) || []).length, 2, 'each Spotify cell says it could not be read, with Retry');
  const absent = V.renderRoster(A.buildRosterVM({ status: 'ready', block: block(), spans: {} }), { collectRole: 'writer' });
  assert.match(absent, /pp-ab--hero/, 'an absent Spotify figure is "—" with its reason, never 0');
  assert.match(textOf(absent), /not collected by this app/);
});

test('copy: no display case-mapping, no uppercase CSS, no letter-spaced labels, no Fraunces in the roster', () => {
  for (const f of ['screens/roster/view.js', 'screens/roster/adapter.js', 'screens/roster/handlers.js', 'screens/roster/index.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'renderer/social', f), 'utf8');
    assert.doesNotMatch(src, /\.toUpperCase\(\)/, f);
  }
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-roster.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /text-transform:\s*uppercase/);
  assert.doesNotMatch(css, /--font-display|Fraunces/);
  assert.doesNotMatch(css, /backdrop-filter/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'tokens only, no hex');
  for (const m of css.matchAll(/letter-spacing:\s*([0-9.]+)em/g)) assert.ok(Number(m[1]) <= 0.02, 'label letter-spacing ≤ 0.02em');
  for (const m of css.matchAll(/font-size:\s*([0-9.]+)px/g)) assert.ok(Number(m[1]) >= 12, `caption floor 12px (${m[1]}px)`);
});

test('clone: the rendered roster for both artists states the spec’s figures in passport cells', { skip: skipClone }, () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  let b;
  try { b = M.loadRoster(db, { now: NOW }); } finally { db.close(); }
  const html = V.renderRoster(A.buildRosterVM({ status: 'ready', block: b, spans: {} }), { collectRole: 'writer' });
  const t = textOf(html);
  assert.match(t, /Followers compare Mon Sep 14 → Mon Sep 21 for everyone; Spotify compares Sep 12 → Sep 20/);
  assert.match(t, /12,814/);
  assert.match(t, /−177/);
  assert.match(t, /vs 12,991 · Sep 12/);
  assert.match(t, /23,715/);
  assert.match(t, /−530/);
  assert.match(t, /vs 24,245 · Sep 12/);
  assert.match(t, /1,094 views so far \(4 days old\) · as of Sep 21/);
  assert.match(t, /\+8,851/);
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through Sep
  // 27); recomputed by SQL, same as opt-w2-u210-roster-readmodel.test.js's
  // `k.newer` pin: Delia's newest reading beyond the Sep 21 window is now
  // Sep 27 (was Sep 24).
  assert.match(t, /Newer readings from Sep 27 are on Delia Marsh’s Today\./);
  assert.match(t, /Up on 5 of 9 accounts this week/);
  assert.match(t, /2 names · 12 accounts/);
  assert.match(html, /data-artist-id="a622d8bb-ad69-45db-a80e-7bb7b7547ce7"/);
  assert.match(html, /data-action="roster-present">Present both artists</);
  assert.ok(html.indexOf(MAX) > 0);
});
