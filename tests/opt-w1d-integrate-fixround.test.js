'use strict';

// optimize-16 · wave 1d · integration (u1d) FIX ROUND (2026-09-25).
//
// 1. The bell's seen marks. Findings are stamped with the END of the window
//    they measured (often weeks before they are found); the weekly brief's
//    cards with the brief's week end. One shared mark let "Mark all seen" on a
//    Sep 21 brief swallow a later finding whose window ended Sep 14: no dot,
//    and nothing added to the badge. Findings and brief rows now keep their
//    own marks.
// 2. The badge's accessible name spells out the two terms of the ONE count:
//    Needs-you to-dos are never called "new".
// 3. The sidebar org line never clips the role (§5.1 "{org} · You're the
//    admin"): the org name gives way first, the role never truncates.
// 4. The avatar in the trailing [Journal · Bell · Avatar] group is concentric
//    with its circular capsule (§2.2: child radius = parent − padding).
// 5. §2.7 perf: the toolbar capsules drop the overlay-blended grain layer,
//    the largest single glass cost measured over scrolling content.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const css = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', 'styles', rel), 'utf8');

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne' };
const KIT = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh' };

test('bell seen: a brief week end never marks a later-found finding as seen (the verifier repro)', async () => {
  const { buildBellModel, bellCount, markAllSeen } = await import(url('layout/bell-model.js'));
  const lanes1 = { [MAX.id]: { rows: [{ ttl: 'Amber Signal', windowEnd: '2026-08-31' }], unusual: [{ ttl: 'brief card', windowEnd: '2026-09-21' }] } };
  const seen = markAllSeen(lanes1, '2026-09-25T00:00:00Z');
  const before = buildBellModel({ artists: [MAX], lanes: lanes1, seen });
  assert.equal(bellCount(before), 0, 'after Mark all seen nothing is new');

  // A new finding arrives whose measured window ended Sep 14 (before the brief's week end).
  const lanes2 = { [MAX.id]: { rows: [{ ttl: 'Amber Signal', windowEnd: '2026-08-31' }, { ttl: 'New finding', windowEnd: '2026-09-14' }], unusual: lanes1[MAX.id].unusual } };
  const after = buildBellModel({ artists: [MAX], lanes: lanes2, seen });
  const worth = after.groups.find((g) => g.id === 'worth').rows;
  assert.equal(worth.find((r) => r.text === 'New finding').unseen, true, 'the new finding carries a dot');
  assert.equal(worth.find((r) => r.text === 'brief card').unseen, false, 'the seen brief card stays seen');
  assert.equal(bellCount(after), 1, 'and it adds exactly one to the badge');

  // Same data without brief rows: the same answer (the behaviour before the brief joined).
  const plain = { [MAX.id]: { rows: lanes2[MAX.id].rows } };
  const seenPlain = markAllSeen({ [MAX.id]: { rows: lanes1[MAX.id].rows } }, '2026-09-25T00:00:00Z');
  assert.equal(bellCount(buildBellModel({ artists: [MAX], lanes: plain, seen: seenPlain })), 1);
});

test('bell seen: a new brief week is new even when the findings mark is later; marks move independently', async () => {
  const { buildBellModel, bellCount, markAllSeen } = await import(url('layout/bell-model.js'));
  const seen = { at: null, marks: { [MAX.id]: '2026-09-30' }, briefMarks: { [MAX.id]: '2026-09-14' } };
  const lanes = { [MAX.id]: { rows: [{ ttl: 'Old finding', windowEnd: '2026-09-30' }], unusual: [{ ttl: 'this week', windowEnd: '2026-09-21' }] } };
  const m = buildBellModel({ artists: [MAX], lanes, seen });
  assert.deepEqual(m.groups.find((g) => g.id === 'worth').rows.map((r) => [r.text, r.unseen]), [['Old finding', false], ['this week', true]]);
  assert.equal(bellCount(m), 1);
  const next = markAllSeen(lanes, 'x');
  assert.deepEqual(next.marks, { [MAX.id]: '2026-09-30' });
  assert.deepEqual(next.briefMarks, { [MAX.id]: '2026-09-21' });
  // Per-artist: Delia's marks are her own.
  const both = buildBellModel({
    artists: [MAX, KIT],
    lanes: { ...lanes, [KIT.id]: { rows: [{ ttl: 'Delia finding', windowEnd: '2026-09-01' }], unusual: null } },
    seen: next,
  });
  assert.equal(bellCount(both), 1, 'Delia has no mark yet, so her finding is new; Elias is fully seen');
});

test('bell seen: a mark stored before the brief joined reads with an empty briefMarks, never the findings mark', async () => {
  const { loadBellSeen, BELL_SEEN_KEY } = await import(url('layout/bell-model.js'));
  const store = new Map([[BELL_SEEN_KEY, JSON.stringify({ at: '2026-09-20T00:00:00Z', marks: { [MAX.id]: '2026-09-21' } })]]);
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
  try {
    assert.deepEqual(loadBellSeen(), { at: '2026-09-20T00:00:00Z', marks: { [MAX.id]: '2026-09-21' }, briefMarks: {} });
    store.set(BELL_SEEN_KEY, JSON.stringify({ at: 1, marks: [1], briefMarks: 'x' }));
    assert.deepEqual(loadBellSeen(), { at: null, marks: {}, briefMarks: {} }, 'malformed maps read as empty');
  } finally { delete globalThis.localStorage; }
});

test('bell badge name: to-dos and news are named apart; the number still equals the ONE count', async () => {
  const { buildBellModel, bellCount, bellParts } = await import(url('layout/bell-model.js'));
  const { renderShell } = await import(url('layout/shell.js'));
  const queue = { items: [
    { tier: 'required_missing', service: 'Spotify for Artists', artists: [{ name: 'Elias Thorne', accountId: MAX.id }], reason: 'Due.' },
    { tier: 'overdue', service: 'TikTok', artists: [{ name: 'Elias Thorne', accountId: MAX.id }], reason: 'Due.' },
    { tier: 'closing_window', service: 'YouTube', artists: [{ name: 'Elias Thorne', accountId: MAX.id }], reason: 'Due.' },
  ] };
  const lanes = { [MAX.id]: { rows: Array.from({ length: 6 }, (_, i) => ({ ttl: `F${i}`, windowEnd: '2026-09-2' + i })), tooSmall: 0 } };
  const shell = (bell) => renderShell({ workspace: { artists: [MAX] }, route: 'today', activeArtistId: MAX.id, bodyHtml: '', themeMode: 'dark', theme: {}, bell });

  const m = buildBellModel({ artists: [MAX], lanes, queue, collectRole: 'writer', seen: { at: null, marks: {} } });
  assert.deepEqual(bellParts(m), { needs: 3, fresh: 6 });
  assert.equal(bellCount(m), 9);
  let html = shell(m);
  assert.match(html, /<span class="notif-badge" aria-hidden="true">9<\/span>/);
  assert.match(html, /aria-label="Alerts, 3 need you, 6 new"/);
  assert.ok(!/Alerts, 9 new/.test(html), 'the to-dos are not called new');

  const onlyNews = buildBellModel({ artists: [MAX], lanes, queue: null, collectRole: 'writer', seen: { at: null, marks: {} } });
  assert.match(shell(onlyNews), /aria-label="Alerts, 6 new"/);
  const onlyTodos = buildBellModel({ artists: [MAX], lanes: {}, queue, collectRole: 'writer' });
  assert.match(shell(onlyTodos), /aria-label="Alerts, 3 need you"/);
  const none = buildBellModel({ artists: [MAX], lanes: {}, queue: null, collectRole: 'writer' });
  html = shell(none);
  assert.match(html, /aria-label="Alerts"/);
  assert.ok(!/notif-badge/.test(html));
});

test('org line: the role never truncates; the org name gives way first and the full line is the tooltip', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell({
    workspace: { artists: [MAX], user: { name: 'A', role: 'Admin' } }, route: 'today', activeArtistId: MAX.id, bodyHtml: '', themeMode: 'dark',
    theme: {}, org: { name: 'Green Door Artists' },
  });
  const m = html.match(/<p class="sb-org"[^>]*>/);
  assert.ok(m, 'the org line renders');
  assert.match(m[0], /title="Green Door Artists · You’re the admin"/, 'the whole line is one hover away');
  const s = css('03-sidebar.css');
  const rule = (sel) => {
    const i = s.indexOf(sel + ' {');
    assert.ok(i >= 0, `rule ${sel}`);
    return s.slice(i, s.indexOf('}', i));
  };
  assert.match(rule('#sidebar .sb-org-name'), /text-overflow: ellipsis/, 'the name is what shortens');
  assert.match(rule('#sidebar .sb-org-name'), /min-width: 0/);
  assert.match(rule('#sidebar .sb-org-role'), /flex: none/, 'the role keeps its full width');
  assert.ok(!/text-overflow/.test(rule('#sidebar .sb-org-role')), 'the role never ellipsizes');
});

test('trailing group: the avatar is round inside its circular capsule (concentric radii, §2.2)', async () => {
  // 1.9 Task 15 fix round 1: avatar() draws the kit disc (.kit-av), round by
  // itself, so the forced-radius rule on the old .avatar-chip class went.
  // The behaviour pinned here is the same: the top bar and account-menu
  // avatar is round.
  const { avatar } = await import(url('components/ui.js'));
  for (const size of [24, 32]) assert.match(avatar('Sam Rivera', size), /^<span class="kit-av kit-av--\d+"/);
  const tile = css('13-kit-tile.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(/\.kit-av\s*\{([^}]*)\}/.exec(tile)[1], /border-radius: var\(--r-pill\);/);
  const s = css('02-shell-topbar.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(s, /#acctbtn \.kit-av[^{]*\{[^}]*border-radius/, 'nothing squares the disc in the top bar');
});

test('perf (§2.7, measured): the toolbar capsules carry no overlay-blended grain; the sidebar and overlays keep theirs', () => {
  const g = css('96-glass.css');
  // 2026-09-25 optimize-16 w1d (orchestrator): scoped so the menus inside #chrome (overlay tier) keep their grain.
  assert.match(g, /\n#chrome \.lg__grain:not\(\.lg--overlay \*\) \{ display: none; \}/, 'the grain over scrolling content is dropped in the toolbar capsules only');
  // The generic grain layer (sidebar, menus, sheets) is unchanged: still the overlay blend.
  const i = g.indexOf('\n.lg__grain {');
  assert.ok(i >= 0);
  assert.match(g.slice(i, g.indexOf('}', i)), /mix-blend-mode: overlay;/);
});
