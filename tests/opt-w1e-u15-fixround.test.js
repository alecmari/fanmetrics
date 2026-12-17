// 2026-09-25 optimize-16 w1e (unit 1.5) FIX ROUND — regressions for every
// issue the independent verifier raised against the owner objects:
//   1. the removal purge covers migration 059's two tables (release_windows,
//      chart_hidden_spans), so the alert's counts are what removal deletes;
//   2. "Move to…" Undo acts on the artist it was made for, whichever sheet is
//      open, and the backend refuses a persona from another artist;
//   3. Settings › Export carries board.json and Settings › Import restores it;
//   4. "Convert to release window" never fails quietly;
//   5. no Release window door before tracking, and none for a reader Mac;
//   6. a span that crosses a year names both years;
//   7. two series of one service say what each counts;
//   8. tokenised radii, the scrim fades by opacity, no nested scroller;
//   9. one "where this lives": the generic local/shared scopes live here too.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const { installElectronStub, makeTempBase, freshDb, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('opt-w1e-u15-fix');
installElectronStub(BASE);
try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { closeDatabase } = require('../electron/v2/db/index');
const accountsW = require('../electron/v2/write-models/accounts');
const personasW = require('../electron/v2/write-models/personas');
const historyR = require('../electron/v2/read-models/account-history-read-model');

process.on('exit', () => { try { closeDatabase(); } catch (_) {} cleanup(BASE); });

const ROOT = path.resolve(__dirname, '..');
const url = (p) => pathToFileURL(path.join(ROOT, 'renderer/social', p)).href;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const NOW = '2026-09-25T15:00:00.000Z';

let n = 0;
function db() { n += 1; return freshDb(BASE, `fix-${n}.sqlite`); }
function seedAccount(d, id = crypto.randomUUID()) {
  d.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, `Artist ${id.slice(0, 4)}`, NOW, NOW);
  d.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
             VALUES (?, 'facebook', 'facebook', 1, ?, ?)`).run(id, NOW, NOW);
  return id;
}
function seedOwnerObjects(d, id) {
  d.prepare(`INSERT INTO release_windows (id, account_id, release_ref, start_day, end_day, created_at, updated_at)
             VALUES (?, ?, 'rel-1', '2026-05-08', '2026-06-04', ?, ?)`).run(crypto.randomUUID(), id, NOW, NOW);
  d.prepare(`INSERT INTO release_windows (id, account_id, release_ref, start_day, end_day, created_at, updated_at, cleared_at)
             VALUES (?, ?, 'rel-2', '2026-01-01', '2026-01-28', ?, ?, ?)`).run(crypto.randomUUID(), id, NOW, NOW, NOW);
  d.prepare(`INSERT INTO chart_hidden_spans (id, account_id, platform_key, from_day, to_day, created_at, updated_at)
             VALUES (?, ?, 'facebook_2', '2025-04-11', '2026-04-20', ?, ?)`).run(crypto.randomUUID(), id, NOW, NOW);
}

// ── 1. purge ────────────────────────────────────────────────────────────────

test('purge plan: release_windows and chart_hidden_spans are counted by the dry run and deleted by the removal; another artist untouched', () => {
  const tables = accountsW.ACCOUNT_PURGE_PLAN.map((s) => s.table);
  assert.ok(tables.includes('release_windows'));
  assert.ok(tables.includes('chart_hidden_spans'));
  const d = db();
  const a = seedAccount(d); const b = seedAccount(d);
  seedOwnerObjects(d, a); seedOwnerObjects(d, b);
  const pre = accountsW.previewAccountRemoval({ accountId: a });
  assert.equal(pre.tables.releaseWindows, 2, 'the cleared window is erased too, so it is counted');
  assert.equal(pre.tables.hiddenSpans, 1);
  d.exec('PRAGMA foreign_keys = OFF'); // the purge must not rely on CASCADE
  const out = accountsW.purgeAccountData({ accountId: a });
  d.exec('PRAGMA foreign_keys = ON');
  assert.equal(out.releaseWindows, 2);
  assert.equal(out.hiddenSpans, 1);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM release_windows WHERE account_id = ?').get(a).n, 0);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM chart_hidden_spans WHERE account_id = ?').get(a).n, 0);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM release_windows WHERE account_id = ?').get(b).n, 2);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM chart_hidden_spans WHERE account_id = ?').get(b).n, 1);
});

test('removal alert counts come from the dry run for 059 tables (the sheet fallback is only for an older dry run)', async () => {
  const { removalCountRows } = await import(url('adapters/accounts-adapter.js'));
  const rows = removalCountRows({ tables: { releaseWindows: 2, hiddenSpans: 1, snapshots: 10 } }, { releaseWindows: 9, hiddenSpans: 9, pins: 3 });
  const all = Object.fromEntries(rows.all.map((r) => [r.key, r.n]));
  assert.equal(all.releaseWindows, 2);
  assert.equal(all.hiddenSpans, 1);
  assert.equal(all.pins, 3);
});

// ── 2. Move to… / Undo ──────────────────────────────────────────────────────

test('backend: a persona from another artist is refused; the owner artist’s own persona and null still work', () => {
  const d = db();
  const a = seedAccount(d); const b = seedAccount(d);
  const pa = crypto.randomUUID(); const pb = crypto.randomUUID();
  personasW.upsertPersona({ id: pa, accountId: a, name: 'A one', isPrimary: true });
  personasW.upsertPersona({ id: pb, accountId: b, name: 'B one', isPrimary: true });
  const bad = personasW.assignPlatformToPersona({ accountId: b, platformKey: 'facebook', personaId: pa });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'persona-not-owned');
  assert.equal(d.prepare("SELECT persona_id FROM account_platforms WHERE account_id = ? AND platform_key = 'facebook'").get(b).persona_id, null);
  assert.equal(personasW.assignPlatformToPersona({ accountId: b, platformKey: 'facebook', personaId: pb }).ok, true);
  assert.equal(personasW.assignPlatformToPersona({ accountId: b, platformKey: 'facebook', personaId: null }).ok, true);
  const src = read('electron/ipc-handlers.js');
  assert.match(src, /if \(!result\.ok\) return \{ error: result\.error \|\| 'Platform account not found' \};/);
});

test('Undo writes the first artist’s persona back onto the FIRST artist, even after another artist’s sheet opened', async () => {
  // Since the kit toast (1.9 Plan B, Task 13) showToast draws its face from a
  // markup string (core/markup-nodes.js), so the toast is read from a real
  // DOM double: the one in helpers/kit-dom.js.
  const { KitDocument } = require('./helpers/kit-dom');
  const doc = new KitDocument();
  const prevDoc = globalThis.document; const prevWin = globalThis.window; const prevRaf = globalThis.requestAnimationFrame;
  globalThis.document = doc;
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  const MAX = 'max-id'; const KIT = 'kit-id';
  const accounts = { [MAX]: { id: MAX, name: 'Elias Thorne', platforms: { facebook: { enabled: true } } }, [KIT]: { id: KIT, name: 'Delia Marsh', platforms: { facebook: { enabled: true } } } };
  const calls = [];
  const hist = (id) => ({ ok: true, accountId: id, name: accounts[id].name, history: null,
    personas: id === MAX ? [{ id: 'max-p1', name: 'Elias Thorne III', isPrimary: true }, { id: 'max-p2', name: 'MrSynthman', isPrimary: false }] : [{ id: 'kit-p1', name: 'Delia Marsh', isPrimary: true }],
    accounts: [{ platformKey: 'facebook', handle: 'x', personaId: id === MAX ? 'max-p1' : 'kit-p1', flags: [] }], wholeArtist: [], hiddenSpans: [], flags: [] });
  globalThis.window = { api: {
    accounts: { list: async () => ({ accounts: Object.values(accounts) }), historySummary: async (id) => hist(id) },
    settings: { load: async () => ({ autoScrapeEnabled: true }) },
    v2: { personas: { assignPlatform: async (accountId, p) => { calls.push({ accountId, ...p }); return { ok: true, changed: 1 }; } } },
  } };
  try {
    const m = await import(url('overlays/artist-window-actions.js'));
    const state = { artistDrawer: null };
    m.installArtistWindowActions({ state, render() {}, refreshWorkspace: async () => {}, loadRouteData: async () => {}, persistState() {} });
    await m.openArtistDrawer({ mode: 'edit', accountId: MAX });
    await m.artistWindowActions['ah-move-persona']({ dataset: { platform: 'facebook', personaId: 'max-p2' } }, state, 'click');
    state.artistDrawer = null;
    await m.openArtistDrawer({ mode: 'edit', accountId: KIT });
    const toast = doc.getElementById('sa-toast-root');
    assert.ok(toast, 'a toast is up');
    const undo = Array.from(toast.querySelectorAll('button.kit-btn')).find((b) => b.textContent.trim() === 'Undo');
    assert.ok(undo, 'the toast offers Undo');
    doc.fire('click', { target: undo });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(calls, [
      { accountId: MAX, platformKey: 'facebook', personaId: 'max-p2' },
      { accountId: MAX, platformKey: 'facebook', personaId: 'max-p1' },
    ]);
    assert.ok(!calls.some((c) => c.accountId === KIT), 'Delia’s account is never written');
  } finally {
    globalThis.document = prevDoc; globalThis.window = prevWin; globalThis.requestAnimationFrame = prevRaf;
  }
});

// ── 3. Settings export / import carry the board ─────────────────────────────

test('Settings › Export sends board.json; Settings › Import restores it (unknown keys ignored)', async () => {
  const store = { 'today.pins.v1': '{"v":1,"pins":[]}', unrelated: 'x' };
  const prev = { ls: globalThis.localStorage, doc: globalThis.document, win: globalThis.window };
  globalThis.localStorage = { get length() { return Object.keys(store).length; }, key(i) { return Object.keys(store)[i]; }, getItem(k) { return store[k] ?? null; }, setItem(k, v) { store[k] = String(v); }, removeItem(k) { delete store[k]; } };
  globalThis.document = { body: { appendChild() {} }, createElement: () => ({ classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {}, addEventListener() {}, style: {} }), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
  const calls = [];
  globalThis.window = { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), api: { workspaceTransfer: {
    export: async (o) => { calls.push(['export', o]); return { ok: true, path: '/x.zip', counts: { files: 3 } }; },
    import: async () => { calls.push(['import']); return { ok: true, board: { storage: { 'today.layout.v2': '{"a":1}', 'evil.key': 'no' } } }; },
  } } };
  try {
    const h = await import(url('screens/settings/handlers.js'));
    await h.actions['settings-export-workspace'](null, {}, 'click');
    await h.actions['settings-import-workspace'](null, {}, 'click');
    assert.deepEqual(calls[0], ['export', { board: { storage: { 'today.pins.v1': '{"v":1,"pins":[]}' } } }]);
    assert.equal(store['today.layout.v2'], '{"a":1}');
    assert.equal(store['evil.key'], undefined);
  } finally {
    globalThis.localStorage = prev.ls; globalThis.document = prev.doc; globalThis.window = prev.win;
  }
  // main flushes local storage before app.exit() relaunches: now proven by
  // behaviour, not source text (audit fix M1, 2026-09-25) — the IMPORT
  // handler is driven end to end with fake timers in
  // tests/opt-w1e-u15-audit-ipc.test.js (flush at 3000 ms, relaunch 750 ms later).
});

// ── 4 & 5. release window: convert, before tracking, readers ────────────────

function rwWindowApi(vmOver = {}) {
  const sets = [];
  return { sets, api: { v2: { releaseWindows: {
    get: async () => ({ ok: true, available: true, release: { id: 'rel-1', title: 'X', releaseDay: '2026-08-29' }, window: null, trackingBegan: { day: '2024-01-01' }, beforeTracking: false, suggestion: { startDay: '2026-08-29', endDay: '2026-09-25', days: 28 }, today: '2026-09-25', ...vmOver }),
    set: async (...a) => { sets.push(a); return { ok: true }; },
  } } } };
}

test('Convert with a free-text campaign marker opens the editor prefilled and says why; nothing is written', async () => {
  const prev = { ls: globalThis.localStorage, win: globalThis.window };
  globalThis.localStorage = { _s: { sa_campaign_release_id: 'rel-1', sa_campaign_artist_id: 'A', sa_campaign_start: '2026-09-01', sa_campaign_length: '21', sa_campaign_marker: 'Blue Fields' }, getItem(k) { return this._s[k] ?? null; } };
  const { sets, api } = rwWindowApi();
  globalThis.window = { api };
  try {
    const rw = await import(url('components/release-window.js'));
    rw._resetReleaseWindowCache();
    const ctx = { activeArtistId: 'A', _render() {} };
    rw.releaseWindowBlock(ctx, 'rel-1');
    await new Promise((r) => setTimeout(r, 20));
    await rw.releaseWindowActions['rw-convert']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
    const entry = rw.releaseWindowEntry('A', 'rel-1');
    assert.equal(sets.length, 0);
    assert.equal(entry.editing, true);
    assert.equal(entry.draft.hashtag, 'Blue Fields');
    assert.equal(entry.draft.source, 'converted-campaign');
    const t = text(rw.renderReleaseWindow(entry, { releaseId: 'rel-1' }));
    assert.match(t, /marker “Blue Fields” isn’t one hashtag/);
    // an error from a closed-editor action is drawn too
    const closed = text(rw.renderReleaseWindow({ ...entry, editing: false, error: 'Couldn’t save the release window.' }, { releaseId: 'rel-1' }));
    assert.match(closed, /Couldn’t save the release window\./);
  } finally {
    globalThis.localStorage = prev.ls; globalThis.window = prev.win;
  }
});

test('before tracking: the header button is hidden and rw-edit opens nothing; readers get no create/repair doors', async () => {
  const rw = await import(url('components/release-window.js'));
  const pre = { status: 'ready', vm: { beforeTracking: true, window: null, trackingBegan: { day: '2023-11-12' } } };
  assert.equal(rw.renderReleaseWindowButton(pre, { releaseId: 'r' }), '');
  assert.match(text(rw.renderReleaseWindow(pre, { releaseId: 'r' })), /No release window: came out before tracking began/);
  const none = { status: 'ready', vm: { beforeTracking: false, window: null, suggestion: { startDay: '2026-08-29', endDay: '2026-09-25', days: 28 } } };
  assert.match(text(rw.renderReleaseWindowButton(none, { releaseId: 'r' })), /Set release window/);
  assert.equal(rw.renderReleaseWindowButton(none, { releaseId: 'r', reader: true }), '');
  const readerNone = rw.renderReleaseWindow(none, { releaseId: 'r', reader: true });
  assert.doesNotMatch(readerNone, /data-action="rw-(edit|convert|clear)"/);
  const ended = { status: 'ready', vm: { window: { state: 'ended', startDay: '2026-05-08', endDay: '2026-06-04', days: 28, releaseFound: true, source: 'owner' } } };
  const readerEnded = rw.renderReleaseWindow(ended, { releaseId: 'r', reader: true, now: '2026-09-25' });
  assert.match(readerEnded, /data-action="rw-recap"/, 'the recap is a view, not a door');
  assert.doesNotMatch(readerEnded, /data-action="rw-(edit|clear)"/);
  // the verbs refuse on a reader Mac as well
  const prevWin = globalThis.window;
  const { sets, api } = rwWindowApi({ beforeTracking: true });
  globalThis.window = { api };
  try {
    rw._resetReleaseWindowCache();
    const ctx = { activeArtistId: 'B', _render() {} };
    assert.equal(rw.releaseWindowButton(ctx, 'rel-9').includes('disabled'), true, 'reading: a disabled placeholder');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rw.releaseWindowButton(ctx, 'rel-9'), '', 'before tracking once known: no button');
    rw.releaseWindowActions['rw-edit']({ dataset: { releaseId: 'rel-9' } }, ctx, 'click');
    assert.notEqual(rw.releaseWindowEntry('B', 'rel-9').editing, true);
    assert.equal(rw.releaseWindowButton({ ...ctx, collectRole: 'reader' }, 'rel-9'), '');
    assert.equal(sets.length, 0);
  } finally {
    globalThis.window = prevWin;
  }
});

// ── 6. dates ────────────────────────────────────────────────────────────────

test('a span crossing a year names both years (G-FB Hide label)', async () => {
  const { fmtSpan } = await import(url('adapters/release-window-adapter.js'));
  assert.equal(fmtSpan('2025-04-11', '2026-04-20', { now: '2026-09-25' }).replace(/ /g, ' '), 'Apr 11, 2025 – Apr 20, 2026');
  const same = fmtSpan('2026-05-08', '2026-06-04', { now: '2026-09-25' }).replace(/ /g, ' ');
  assert.equal(same, 'May 8 – Jun 4');
  const { renderAccountsHistorySheet } = await import(url('overlays/accounts-history.js'));
  const COPIED = { code: 'copied_history', platformKey: 'facebook_2', addedOn: '2026-04-21', matchesPlatformKey: 'facebook', matchesHandle: 'eliasthornemusic', sameDates: 27, sharedDates: 53, span: { fromDay: '2025-04-11', toDay: '2026-04-20' }, hiddenSpanId: null };
  const html = renderAccountsHistorySheet({
    mode: 'edit', accountId: 'M', existing: { id: 'M', name: 'Elias Thorne', platforms: { facebook_2: { enabled: true } } },
    draft: { name: 'Elias Thorne', platforms: { facebook_2: { enabled: true, username: '', url: '' } } }, busy: false, error: null, confirmRemove: false, sessionState: {},
    autoScrapeEnabled: true, tab: 'accounts', schedule: { master: true },
    history: { status: 'ready', data: { ok: true, accountId: 'M', name: 'Elias Thorne', history: null, personas: [], hiddenSpans: [], flags: [COPIED], wholeArtist: [],
      accounts: [{ platformKey: 'facebook_2', basePlatform: 'facebook', handle: 'x', enabled: true, personaId: null, history: null, readings: 1, posts: 1, postsNoun: 'posts', collectedBy: {}, flags: [COPIED] }] } },
  });
  assert.match(text(html).replace(/ /g, ' '), /Hide Apr 11, 2025 – Apr 20, 2026 on charts/);
});

// ── 7. two series of one service ────────────────────────────────────────────

test('whole-artist rows say what each series counts (Apple Music streams vs imported monthly listeners)', async () => {
  const d = db();
  const a = seedAccount(d);
  const ins = d.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, payload_json)
                         VALUES (?, ?, 'apple', ?, ?, ?)`);
  ins.run(a, 'apple', '2026-06-29', NOW, JSON.stringify({ streams: 1947, followers: null, window_label: 'Last 28 days' }));
  ins.run(a, 'applemusic', '2025-04-28', NOW, JSON.stringify({ source: 'workbook-backfill', monthly_listeners: 41 }));
  const h = historyR.loadAccountHistory(a, { db: d });
  const by = Object.fromEntries(h.wholeArtist.map((w) => [w.platformKey, w]));
  assert.deepEqual(by.apple.metrics, ['streams']);
  assert.deepEqual(by.applemusic.metrics, ['monthly_listeners']);
  const { wholeArtistSub } = await import(url('overlays/accounts-history.js'));
  const subA = wholeArtistSub(by.apple); const subB = wholeArtistSub(by.applemusic);
  assert.notEqual(subA, subB);
  assert.equal(subA, 'Streams');
  assert.equal(subB, 'Monthly listeners');
  assert.equal(wholeArtistSub({ metrics: ['monthly_listeners', 'followers', 'streams'] }), 'Monthly listeners +2 more');
});

// ── 8. CSS ──────────────────────────────────────────────────────────────────

test('CSS: no raw px radius, the scrim fades by opacity, the removal list is not a nested scroller', () => {
  for (const f of ['renderer/social/styles/30-artist-modal.css', 'renderer/social/styles/30-release-window.css']) {
    const css = read(f);
    assert.doesNotMatch(css, /border-radius:\s*\d+(\.\d+)?px/, `${f}: radius from tokens`);
  }
  const css = read('renderer/social/styles/30-artist-modal.css');
  assert.doesNotMatch(css, /@keyframes[^{]+\{[^}]*\{\s*background:/, 'no keyframe animates background');
  assert.match(css, /\.am-overlay\[data-enter\] > \.am-backdrop \{\s*animation: ah-fade/);
  const all = css.match(/\.ah-alert__all \{[^}]*\}/)[0];
  assert.doesNotMatch(all, /overflow-y|max-height/);
});

// ── 9. one "where this lives" ───────────────────────────────────────────────

test('where-this-lives: generic local/shared scopes match the passport chip words; owner objects stay local', async () => {
  const w = await import(url('components/where-this-lives.js'));
  assert.equal(w.whereThisLivesWords('local'), 'On this Mac · not shared with your team');
  assert.equal(w.whereThisLivesWords('shared'), 'Shared with your team');
  assert.match(w.whereThisLives('shared'), /data-where="shared"/);
  for (const k of Object.keys(w.OBJECT_HOMES)) assert.equal(w.OBJECT_HOMES[k].shared, false);
  assert.ok(!('local' in w.OBJECT_HOMES) && !('shared' in w.OBJECT_HOMES));
});
