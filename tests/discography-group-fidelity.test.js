'use strict';

// Manual album/EP grouping — renderer fidelity + interactions.
//
// Covers:
//   1. VIEW: group row markers (rollup total, "<Type> · N songs" meta, expand
//      caret + aria-expanded), inline member rows on expand (indented,
//      open-release per member), Ungroup affordance, escaping of user titles.
//   2. VIEW select mode: pick rows + checkbox, inert group rows, the floating
//      "Group as…" bar (type segs, escaped title input, gated Create).
//   3. ADAPTER: mapRelease group mapping (meta, members with groupId; non-group
//      rows carry NO group keys) + release-detail member formatting.
//   4. HANDLERS: toggle-group / select-toggle / pick / name (no rerender) /
//      create (payload + local validation) / ungroup (confirm-gated when the
//      group cannot be re-created; else undo, see r19-d-releases-undo).
//   5. RELEASE-DETAIL VIEW: "Songs on this <Type>" breakdown card.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const BASE = path.resolve(__dirname, '..', 'renderer', 'social');
const fileUrl = (rel) => 'file://' + path.join(BASE, rel);

async function loadDiscographyView() {
  return (await import(fileUrl('screens/music/catalog/view.js'))).renderDiscographyView;
}
async function loadReleaseDetailView() {
  return (await import(fileUrl('screens/music/release/view.js'))).renderReleaseDetailView;
}
async function loadHandlers() {
  return import(fileUrl('screens/music/catalog/handlers.js'));
}
async function loadBaseAdapter() {
  return import(fileUrl('adapters/discography-adapter.js'));
}

// ── VM builders ──────────────────────────────────────────────────────────────

function memberVm(id, title) {
  return {
    id, title, releaseType: 'single', releaseDate: '2026-01-01', meta: 'single · 2026',
    total: '1,500', totalNum: 1500, week: '+50.0%', weekTone: 'pos', fastest: false,
    sources: ['spotify'], spark: [1, 2, 3], groupId: 'g1',
  };
}

function groupVm() {
  return {
    id: 'g1', title: 'Album <script>X', releaseType: 'album', releaseDate: null,
    isGroup: true, memberCount: 2, typeLabel: 'Album', meta: 'Album · 2 songs',
    total: '2,500', totalNum: 2500, week: '+150.0%', weekTone: 'pos', fastest: false,
    sources: ['apple', 'spotify'], spark: [1000, 1500, 2500],
    members: [memberVm('m1', 'Song A'), memberVm('m2', 'Song <b>B')],
  };
}

function songVm(id, title) {
  const m = memberVm(id, title);
  delete m.groupId;
  return m;
}

function fullVm() {
  return {
    summary: [
      { label: 'Catalog streams', value: '2,550', delta: null, deltaTone: null, spark: [], releaseId: null },
      { label: 'Releases', value: '3', delta: null, deltaTone: null, spark: [], releaseId: null },
    ],
    sourceMix: [{ platformKey: 'spotify', name: 'Spotify', hue: 145, total: 2550, pct: 100 }],
    releases: [groupVm(), songVm('s1', 'Loner One'), songVm('s2', 'Loner Two')],
  };
}

// 2026-09-25 optimize-16 w2a1 (u24): the grouping workflow lives in the
// Catalog report's TABLE view (catalog-compact.js, the `.mus-c*` listing) —
// the Report view has no list toolbar. Same actions, same gates, new markup.
const baseCtx = { discographySort: 'streams', artistName: 'Artist', catalogViewMode: 'compact' };

// ── 1. group row + expand ────────────────────────────────────────────────────

// 2026-09-27 optimize-16: the Releases table now defaults to a cover Grid;
// these fidelity checks cover the List view, so pin the remembered choice.
if (typeof globalThis.localStorage === 'undefined') {
  const _ls = new Map([['sa_catalog_releases_view', 'list']]);
  globalThis.localStorage = { getItem: (k) => (_ls.has(k) ? _ls.get(k) : null), setItem: (k, v) => _ls.set(k, String(v)), removeItem: (k) => _ls.delete(k) };
}

test('group row: rollup markers, collapsed by default, expands to member rows', async () => {
  const render = await loadDiscographyView();

  // 1.9 Plan D Task 7: List is the kit table; a group is a row whose first
  // cell holds the disclosure; opened members follow as rows (K12 has no
  // nested rows) carrying data-member-of. A group row has no Peek.
  const collapsed = render(fullVm(), { ...baseCtx });
  const gRow = /<tr class="kit-table__row" data-row="g1"[^>]*>/.exec(collapsed);
  assert.ok(gRow, 'group row present');
  assert.ok(!/data-peek-kind/.test(gRow[0]), 'a group row carries no Peek');
  assert.match(collapsed, /data-action="discography-toggle-group" data-group-id="g1"/);
  assert.match(collapsed, /aria-expanded="false"/);
  assert.match(collapsed, /Album · 2 songs/, 'type · N songs meta');
  assert.ok(!/data-member-of=/.test(collapsed), 'members hidden while collapsed');

  const expanded = render(fullVm(), { ...baseCtx, discographyExpandedGroups: { g1: true } });
  assert.match(expanded, /aria-expanded="true"/);
  assert.match(expanded, /<tr class="kit-table__row" data-row="m1"[^>]*data-member-of="g1"/, 'member rows rendered');
  assert.match(expanded, /<tr class="kit-table__row" data-row="m2"[^>]*data-member-of="g1"/);
  assert.match(expanded, /data-action="open-release" data-drill data-drill-mode="descend"\s+data-release-id="m1"/, 'member → its release detail');
  assert.match(expanded, /data-action="open-release" data-drill data-drill-mode="descend"\s+data-release-id="m2"/);
  assert.match(expanded, /data-action="discography-ungroup"\s+data-group-id="g1"/, 'Ungroup affordance');
  assert.match(expanded, /Open Album page/, 'group drill-in to the album page');
});

test('group row escaping: titles never reach the DOM raw', async () => {
  const render = await loadDiscographyView();
  const html = render(fullVm(), { ...baseCtx, discographyExpandedGroups: { g1: true } });
  assert.ok(!html.includes('<script>'), 'group title escaped');
  assert.ok(!html.includes('<b>B'), 'member title escaped');
  assert.ok(html.includes('Album &lt;script&gt;X'));
  assert.ok(html.includes('Song &lt;b&gt;B'));
});

// ── 2. select mode ───────────────────────────────────────────────────────────

test('select mode: header toggle, pick rows, inert groups, floating bar', async () => {
  const render = await loadDiscographyView();

  // The toolbar "Group" toggle appears when ≥2 groupable rows exist.
  const idle = render(fullVm(), { ...baseCtx });
  assert.match(idle, /data-action="discography-select-toggle"/, 'Group toggle in the Table toolbar');
  // A reader never sees it (writer-only create control).
  assert.doesNotMatch(render(fullVm(), { ...baseCtx, collectRole: 'reader' }), /data-action="discography-select-toggle"/);

  const select = { active: true, picked: { s1: true }, type: 'album', name: 'My <Album>', error: null, busy: false };
  const html = render(fullVm(), { ...baseCtx, catalogViewMode: 'cards', discographySelect: select });

  assert.match(html, /mus-crow--pick/, 'songs become pick rows (select mode pins the Table view)');
  assert.match(html, /data-action="discography-toggle-pick" data-release-id="s1"/);
  assert.match(html, /mus-crow--pick is-picked/, 'picked row flagged');
  assert.match(html, /mus-crow--inert/, 'group rows inert in select mode (no nesting)');
  assert.ok(!/data-action="discography-toggle-group"/.test(html), 'no expand while selecting');

  // Floating bar: count, type segs, escaped name input, gated Create.
  assert.match(html, /mus-cgbar/);
  assert.match(html, /<b>1<\/b> selected/);
  assert.match(html, /data-action="discography-group-type" data-type="album"/);
  assert.match(html, /data-action="discography-group-type" data-type="ep"/);
  assert.match(html, /data-action="discography-group-name"/);
  assert.ok(html.includes('value="My &lt;Album&gt;"'), 'title input value escaped');
  assert.match(html, /data-action="discography-group-create"\s+disabled/, 'Create gated below 2 picks');
  assert.match(html, /data-action="discography-select-toggle">Cancel/);

  // 2 picks + a name → Create enabled.
  const ready = render(fullVm(), {
    ...baseCtx,
    discographySelect: { ...select, picked: { s1: true, s2: true } },
  });
  assert.ok(!/data-action="discography-group-create"\s+disabled/.test(ready), 'Create enabled at 2 picks + title');
});

// ── 3. adapter mapping ───────────────────────────────────────────────────────

test('adapter: mapRelease shapes group rows (meta, members+groupId); non-groups unchanged', async () => {
  const { loadDiscographyVM } = await loadBaseAdapter();
  globalThis.window = {
    api: { v2: { discography: { load: async () => ({
      summary: [],
      sourceMix: [{ platformKey: 'spotify', total: 2500 }],
      releases: [
        {
          id: 'g1', title: 'Album X', releaseType: 'album', releaseDate: null,
          total: 2500, weekDelta: 150, sources: ['spotify'], spark: [1, 2],
          isGroup: true, memberCount: 2,
          members: [
            { id: 'm1', title: 'Song A', releaseType: 'single', releaseDate: '2026-01-01', total: 1500, weekDelta: 50, sources: ['spotify'], spark: [1, 2], groupId: 'g1' },
            { id: 'm2', title: 'Song B', releaseType: 'single', releaseDate: null, total: 1000, weekDelta: null, sources: ['spotify'], spark: [], groupId: 'g1' },
          ],
        },
        { id: 's1', title: 'Loner', releaseType: 'single', releaseDate: null, total: 50, weekDelta: null, sources: ['spotify'], spark: [] },
      ],
    }) } } },
  };
  const vm = await loadDiscographyVM('artist-1');
  const group = vm.releases[0];
  assert.equal(group.isGroup, true);
  assert.equal(group.meta, 'Album · 2 songs');
  assert.equal(group.typeLabel, 'Album');
  assert.equal(group.total, '2,500');
  assert.equal(group.members.length, 2);
  assert.equal(group.members[0].groupId, 'g1');
  assert.equal(group.members[0].total, '1,500');

  const plain = vm.releases[1];
  assert.ok(!('isGroup' in plain), 'non-group rows carry no group keys');
  assert.ok(!('members' in plain));
});

test('adapter: release-detail group VM formats the member breakdown; non-group untouched', async () => {
  const { loadReleaseDetailVM } = await loadBaseAdapter();
  const rawDetail = {
    id: 'g1', title: 'Album X', releaseType: 'album', releaseDate: '2026-01-01',
    summary: [], chart: { xLabels: [], series: [] }, table: [], total: {}, history: [],
    demographics: null, geo: null, signals: [], availability: null,
    isGroup: true, memberCount: 2,
    members: [
      { id: 'm1', title: 'Song A', total: 1500, weekAbs: 500, weekDelta: 50, sources: ['spotify'] },
      { id: 'm2', title: 'Song B', total: 1000, weekAbs: null, weekDelta: null, sources: ['spotify'] },
    ],
  };
  globalThis.window = {
    api: { v2: { discography: { releaseDetail: async () => rawDetail } } },
  };
  const vm = await loadReleaseDetailVM('artist-1', 'g1');
  assert.equal(vm.isGroup, true);
  assert.equal(vm.typeLabel, 'Album');
  assert.match(vm.meta, /^Album · 2 songs/);
  assert.equal(vm.members[0].total, '1,500');
  assert.equal(vm.members[0].week, '+500');
  assert.equal(vm.members[0].weekTone, 'pos');
  assert.equal(vm.members[1].week, '—', 'null weekAbs renders the honest dash');

  // Non-group detail: no group keys appear.
  globalThis.window = {
    api: { v2: { discography: { releaseDetail: async () => ({ ...rawDetail, isGroup: undefined, members: undefined }) } } },
  };
  const plain = await loadReleaseDetailVM('artist-1', 'r1');
  assert.ok(!('isGroup' in plain));
  assert.ok(!('members' in plain));
});

// ── 4. handlers ──────────────────────────────────────────────────────────────

function freshCtx() {
  let rerenders = 0;
  const ctx = {
    activeArtistId: 'artist-1',
    discographyExpandedGroups: {},
    discographySelect: { active: false, picked: {}, type: 'album', name: '', error: null, busy: false },
    _rerenderWithLoad: () => { rerenders += 1; },
  };
  return { ctx, count: () => rerenders };
}

test('handlers: toggle-group flips expansion and re-renders', async () => {
  const { actions } = await loadHandlers();
  const { ctx, count } = freshCtx();
  const target = { dataset: { groupId: 'g1' } };

  actions['discography-toggle-group'](target, ctx, 'click');
  assert.equal(ctx.discographyExpandedGroups.g1, true);
  actions['discography-toggle-group'](target, ctx, 'click');
  assert.equal(ctx.discographyExpandedGroups.g1, false);
  assert.equal(count(), 2);
});

test('handlers: select-toggle enters/exits fresh; pick toggles; name input does NOT re-render', async () => {
  const { actions } = await loadHandlers();
  const { ctx, count } = freshCtx();

  actions['discography-select-toggle']({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.discographySelect.active, true);

  actions['discography-toggle-pick']({ dataset: { releaseId: 's1' } }, ctx, 'click');
  assert.equal(ctx.discographySelect.picked.s1, true);
  actions['discography-toggle-pick']({ dataset: { releaseId: 's1' } }, ctx, 'click');
  assert.ok(!ctx.discographySelect.picked.s1, 'second click unpicks');

  actions['discography-group-type']({ dataset: { type: 'ep' } }, ctx, 'click');
  assert.equal(ctx.discographySelect.type, 'ep');

  const renders = count();
  actions['discography-group-name']({ value: 'My EP' }, ctx, 'input');
  assert.equal(ctx.discographySelect.name, 'My EP');
  assert.equal(count(), renders, 'keystrokes never re-render (caret preservation)');

  // Exit clears everything for the next session.
  actions['discography-toggle-pick']({ dataset: { releaseId: 's2' } }, ctx, 'click');
  actions['discography-select-toggle']({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.discographySelect.active, false);
  assert.deepEqual(ctx.discographySelect.picked, {});
  assert.equal(ctx.discographySelect.name, '');
});

test('handlers: group-create validates locally, sends the IPC payload, exits select mode', async () => {
  const { actions } = await loadHandlers();
  const { ctx } = freshCtx();
  const calls = [];
  globalThis.window = {
    api: { v2: { releaseGroups: {
      create: async (accountId, payload) => { calls.push({ accountId, payload }); return { ok: true, group: { id: 'g-new', memberCount: 2 } }; },
    } } },
  };

  ctx.discographySelect = { active: true, picked: { s1: true }, type: 'ep', name: 'My EP', error: null, busy: false };
  await actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(calls.length, 0, 'fewer than 2 picks never reaches IPC');
  assert.match(ctx.discographySelect.error, /at least 2/);

  ctx.discographySelect = { active: true, picked: { s1: true, s2: true }, type: 'ep', name: '  ', error: null, busy: false };
  await actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(calls.length, 0, 'blank title never reaches IPC');
  assert.match(ctx.discographySelect.error, /Name the EP/);

  ctx.discographySelect = { active: true, picked: { s1: true, s2: true }, type: 'ep', name: 'My EP', error: null, busy: false };
  await actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].accountId, 'artist-1');
  assert.deepEqual(calls[0].payload, { title: 'My EP', releaseType: 'ep', memberReleaseIds: ['s1', 's2'] });
  assert.equal(ctx.discographySelect.active, false, 'success exits select mode');
  assert.equal(ctx.discographyExpandedGroups['g-new'], true, 'new group auto-expands');
});

test('handlers: group-create surfaces an IPC error and stays in select mode', async () => {
  const { actions } = await loadHandlers();
  const { ctx } = freshCtx();
  globalThis.window = {
    api: { v2: { releaseGroups: { create: async () => ({ error: 'A selected release is already part of another album or EP.' }) } } },
  };
  ctx.discographySelect = { active: true, picked: { s1: true, s2: true }, type: 'album', name: 'X', error: null, busy: false };
  await actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.discographySelect.active, true, 'stays open so the user can fix the picks');
  assert.equal(ctx.discographySelect.busy, false);
  assert.match(ctx.discographySelect.error, /already part of another/);
});

// 1.9 Plan D Releases R10 C1: every ungroup asks first and has no undo
// (tests/r19-d-releases-undo.test.js), here a group with no catalog VM.
test('handlers: ungroup is confirm-gated — with no DOM the confirm resolves false and IPC is never called', async () => {
  const { actions } = await loadHandlers();
  const { ctx } = freshCtx();
  const calls = [];
  globalThis.window = {
    api: { v2: { releaseGroups: { dissolve: async (...a) => { calls.push(a); return { ok: true, removed: true }; } } } },
  };
  await actions['discography-ungroup']({ dataset: { groupId: 'g1', groupTitle: 'Album X' } }, ctx, 'click');
  assert.equal(calls.length, 0, 'destructive action blocked without an explicit confirm');
});

// ── 5. release-detail member breakdown ──────────────────────────────────────

function detailVm(extra = {}) {
  return {
    id: 'g1', title: 'Album X', releaseType: 'album', releaseDate: null, artworkUrl: null,
    meta: 'Album · 2 songs', summary: [], chart: { xLabels: [], dates: [], series: [], hasData: false },
    table: [], total: null, columns: {}, history: [], demographics: null, geo: null, signals: [],
    ...extra,
  };
}

test('release-detail: group page renders the "Songs on this Album" breakdown above the chart', async () => {
  const render = await loadReleaseDetailView();
  const vm = detailVm({
    isGroup: true, memberCount: 2, typeLabel: 'Album',
    members: [
      { id: 'm1', title: 'Song <i>A', total: '1,500', week: '+500', weekPct: '+50.0%', weekTone: 'pos' },
      { id: 'm2', title: 'Song B', total: '1,000', week: '—', weekPct: null, weekTone: null },
    ],
  });
  const html = render(vm, {});
  assert.match(html, /rel-members-card/);
  assert.match(html, /Songs on this Album/);
  // W-INT-6: the DRILL contract (data-drill/data-drill-mode/data-entity-ref)
  // now sits between the action and the id on this row.
  assert.match(html, /data-action="open-release" data-drill data-drill-mode="descend" data-entity-ref="release:m1" data-release-id="m1"/, 'member drills into its own page');
  assert.ok(!html.includes('<i>A'), 'member title escaped');
  assert.ok(html.includes('Song &lt;i&gt;A'));
  assert.match(html, /\+500/);
});

test('release-detail: non-group page renders NO member card', async () => {
  const render = await loadReleaseDetailView();
  const html = render(detailVm(), {});
  assert.ok(!/rel-members-card/.test(html));
});
