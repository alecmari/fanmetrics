'use strict';

// tests/opt-ui1-today-releases-menu.test.js — 2026-09-30 optimize-16 UI fixes
// from the live check + reachability audit:
//   1. Today's week title never clips (the masthead wraps, container query).
//   2. "+ Note" / "+ Task" open the Journal composer for the current artist.
//   3. goal-archive (Today) and goal-view-items (goals adapter) are gone.
//   4. Releases opens on the cover grid, titled "Releases", one compact
//      source line with each service's date behind the ⓘ.
//   5. Audience carries no stale "Explore" kicker.
//   6. Go menu lists Status and Connections.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const R = path.join(ROOT, 'renderer', 'social');
const { streams } = require('./_numbers17-streams.cjs');
const url = (rel) => 'file://' + path.join(R, rel);
const css = (f) => fs.readFileSync(path.join(R, 'styles', f), 'utf8');

// ── 1 · masthead wrap rule ──────────────────────────────────────────────────

test('Today head: the stat-card masthead is gone from the CSS; the title is pageTitle\'s, never its own face', () => {
  const s = css('22-today-brief.css');
  // 1.9 Plan D Today Task 13: the masthead and its stat cards left; the one
  // pageHead (07-page-anatomy.css) wraps and holds the title.
  assert.doesNotMatch(s, /\.tb-masthead|\.tb-statcard|\.tb-mast-title|@container tb-mast/);
  assert.doesNotMatch(s, /\.tb-week\s*\{/, 'the head sets no title face of its own');
});

// ── 2 · + Note / + Task ─────────────────────────────────────────────────────

test('Needs you footer: + Note / + Task use the Journal door, and the door opens the right composer for the artist', async () => {
  // 1.9 Plan D Task 13: the footer's Journal door lives in the Needs you
  // desk tile (the brief band's footer is gone).
  await import(url('screens/today/widgets/index.js'));
  const { deskNeedsRender } = await import(url('screens/today/widgets/desk-needs.js'));
  const tile = deskNeedsRender({ openTasks: [{ title: 't' }] }, { role: 'writer' });
  assert.ok(!/today-open-note|today-open-task/.test(tile), 'no handler-less actions');
  for (const kind of ['note', 'task']) {
    const b = new RegExp('<button[^>]*data-journal-kind="' + kind + '"[^>]*>').exec(tile);
    assert.ok(b && /data-action="journal-open-for"/.test(b[0]) && /data-journal-scope="artist"/.test(b[0]), kind + ' door in the tile');
  }

  const { actions } = await import(url('screens/journal/handlers.js'));
  for (const kind of ['note', 'task']) {
    let renders = 0;
    const ctx = { activeArtistId: 'acct-mel', _render: () => { renders += 1; } };
    const target = { dataset: { journalScope: 'artist', journalKind: kind } };
    actions['journal-open-for'](target, ctx, 'click');
    assert.equal(ctx.journalOpen, true);
    assert.equal(ctx.journalComposerOpen, true);
    assert.equal(ctx.journalDraft.kind, kind);
    assert.equal(ctx.journalDraft.accountId, 'acct-mel', 'prefilled with the current artist');
    assert.equal(ctx.journalDraft.scopeKey, 'artist');
    assert.ok(renders >= 1);
  }
});

// ── 3 · dead goal actions ───────────────────────────────────────────────────

test('goal-archive is gone from Today; goal-view-items is gone from the goals adapter', async () => {
  const { actions } = await import(url('screens/today/handlers.js'));
  assert.equal(actions['goal-archive'], undefined);
  const src = fs.readFileSync(path.join(R, 'adapters', 'goals-adapter.js'), 'utf8');
  assert.ok(!src.includes('goal-view-items'));
  const { goalCardVM } = await import(url('adapters/goals-adapter.js'));
  const vm = goalCardVM({ id: 1, type: 'content_cadence', title: 'Post', status: 'on_track', target: 3, current: 1, contributingItems: [{ id: 'p1' }] });
  assert.equal(vm.contributing, undefined);
});

// ── 4 · Releases ────────────────────────────────────────────────────────────

const DAYS = ['2026-07-19', '2026-07-26', '2026-08-02', '2026-08-09', '2026-08-16', '2026-08-23', '2026-08-30', '2026-09-06', '2026-09-12', '2026-09-20'];
const dayNum = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
function series(id, perWeek, own) {
  const out = [];
  let v = 1000;
  DAYS.forEach((d, i) => {
    if (i > 0) v += Math.round((perWeek[i - 1] * (dayNum(d) - dayNum(DAYS[i - 1]))) / 7);
    out.push({ releaseId: id, at: d, streams: v, own7d: own[i] == null ? null : own[i] });
  });
  return out;
}
async function releasesVm() {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const releases = [
    { id: 'ctm', title: 'Paper Lanterns', releaseType: 'Single', releaseDate: '2025-12-05T00:00:00Z', meta: 'Single · 2025',
      ...streams({ spotify: { lifetime: 70000, gain: 1238, span: 8, to: '2026-09-20' }, amazon: { lifetime: 5000, gain: 40, span: 7, to: '2026-09-21', through: '2026-09-21' } }, { coverageOf: 2 }) },
    { id: 'gl', title: 'Amber Signal', releaseType: 'Single', releaseDate: '2025-09-19T00:00:00Z', meta: 'Single · 2025',
      ...streams({ spotify: { lifetime: 30000, gain: 603, span: 8, to: '2026-09-20' } }, { coverageOf: 2 }) },
  ];
  const own = (a) => [null, null, null, null, null, null, a[0], a[1], a[2], a[3]];
  const readings = [
    ...series('ctm', [700, 720, 710, 730, 690, 700, 715, 705, 1600], own([700, 710, 635, 1238])),
    ...series('gl', [280, 270, 290, 285, 275, 280, 270, 285, 290], own([280, 290, 556, 603])),
  ];
  const report = buildCatalogReport({ releases, readings, today: '2026-09-25' });
  return {
    releases,
    serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }, { key: 'applemusic', name: 'Apple Music', day: '2026-09-19' }, { key: 'amazon', name: 'Amazon Music', day: '2026-09-21' }],
    report, reportState: 'ok',
  };
}

test('Releases: the cover grid is the default; List and the Streams report stay reachable', async () => {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const vm = await releasesVm();
  const ctx = { artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {} };
  const html = renderDiscographyView(vm, ctx);
  assert.match(html, /data-mode="table"/);
  assert.match(html, /class="catgr" data-list-keys role="list"/, 'the cover grid renders by default');
  assert.match(html, /data-action="catalog-releases-view-set" data-value="list"/, 'List is one click away');
  // Since the kit segmented control (1.9 Plan B) a tab is a role="tab" button
  // with aria-selected, and its words sit in a kit-seg-label span.
  assert.match(html, /<button type="button" class="kit-seg-tab" role="tab" aria-selected="false"[^>]*data-action="catalog-view-mode-set" data-value="cards"[^>]*><span class="kit-seg-label">Streams<\/span>/, 'the Streams report is one click away');
  assert.match(html, /<button type="button" class="kit-seg-tab" role="tab" aria-selected="true"[^>]*data-action="catalog-view-mode-set" data-value="compact"[^>]*><span class="kit-seg-label">Releases<\/span>/, 'Releases is the selected segment');
  const report = renderDiscographyView(vm, { ...ctx, catalogViewMode: 'cards' });
  assert.match(report, /data-mode="report"/);
  assert.match(report, /Streams gained/);
  // The screen's own default state agrees with the view.
  const src = fs.readFileSync(path.join(R, 'screens', 'music', 'index.js'), 'utf8');
  assert.match(src, /catalogViewMode: 'compact'/);
  assert.match(src, /state\.catalogViewMode \|\| 'compact'/);
});

test('Releases: titled "Releases" in the display serif, one compact source line, per-service dates in the ⓘ', async () => {
  const { renderDiscographyView, _internals } = await import(url('screens/music/catalog/view.js'));
  const vm = await releasesVm();
  const html = renderDiscographyView(vm, { artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {} });
  assert.match(html, /<h1 class="pa-title">Releases<\/h1>/);
  assert.ok(!/Catalog · week/.test(html));
  const sub = /<div class="pa-meta">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(sub);
  assert.match(sub[1], /Data through<\/span><span class="pa-chip__v">Sep 19–21<\/span>/);
  assert.ok(!/Elias Thorne/.test(sub[1]), 'no artist chip');
  // Live-look fix (controller ruling 2026-11-17): every service's own date is
  // the card the "Data through" ⓘ opens; no line above the hero repeats it.
  assert.doesNotMatch(html, /class="catr-dates"/);
  assert.match(sub[1], /data-pop="fk:Each service&#39;s own data date: Spotify Sep 20 · Apple Music Sep 19 · Amazon Music Sep 21\."/, 'every service date stays on the page');
  assert.equal(_internals._dayRange(['2026-09-20']), 'Sep 20');
  assert.equal(_internals._dayRange(['2026-08-30', '2026-09-02']), 'Aug 30–Sep 2');
  const s = css('22-music-catalog.css');
  // Plan D Releases Task 2: the Releases title is pageHead's pa-title (07-page-anatomy.css);
  // the catalog partial sets no display face of its own.
  assert.doesNotMatch(s, /\.catr-title\s*\{|var\(--font-display\)/);
});

// ── 5 · Audience kicker ─────────────────────────────────────────────────────

test('Audience header has no stale "Explore" kicker', () => {
  const src = fs.readFileSync(path.join(R, 'screens', 'explore', 'audience.js'), 'utf8');
  assert.ok(!src.includes('aud-head__k'));
  assert.ok(!/>Explore<\/p>/.test(src));
  assert.ok(!css('22-explore-aud.css').includes('aud-head__k'));
});

// ── 6 · Go menu ─────────────────────────────────────────────────────────────

test('Go menu: Status and Connections, routed like the sidebar footer', () => {
  const M = require('../electron/app-menu');
  const calls = [];
  const t = M.buildMenuTemplate({ isPackaged: true, actions: { go: (item) => calls.push(item), settings: () => {} } });
  const go = t.find((m) => m.label === 'Go').submenu;
  const ids = go.filter((i) => i.id).map((i) => i.id);
  assert.ok(ids.indexOf('go-status') > ids.indexOf('go-questions'));
  assert.ok(ids.indexOf('go-connections') < ids.indexOf('go-settings'));
  const st = go.find((i) => i.id === 'go-status');
  const cx = go.find((i) => i.id === 'go-connections');
  assert.equal(st.label, 'Status');
  assert.equal(cx.label, 'Connections');
  assert.equal(st.accelerator, undefined, '⌘1–⌘5 stay the sidebar rows');
  st.click(); cx.click();
  assert.deepEqual(calls.map((c) => c.route), ['status', 'connections']);
});
