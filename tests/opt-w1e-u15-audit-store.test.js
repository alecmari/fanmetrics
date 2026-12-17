// 2026-09-25 optimize-16 w1e (unit 1.5) — AUDIT FIXES, the store and
// renderer half (the IPC half is tests/opt-w1e-u15-audit-ipc.test.js):
//   store M1  a hide can never be stranded: hideSpan retires the account's
//             other live hides in the same transaction, and the sheet gives
//             every live hide the detector no longer points at its own
//             "Show again";
//   L2        removing one account (purgePlatformData) removes its hide, so a
//             new account reusing the compound key does not inherit it;
//   minor     REASONS vocabulary; release_title clipped to 300 characters;
//   L4        board.json is size-checked BEFORE JSON.parse;
//   store L4  the board restore is all-or-nothing;
//   M1 / L3   the Settings toasts say only what is known: the layout comes
//             back "when the app restarts", a skipped board is named, and the
//             import hands main this Mac's board for the safety backup.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const { installElectronStub, makeTempBase, freshDb, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('opt-w1e-u15-audit-store');
installElectronStub(BASE);
try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { closeDatabase } = require('../electron/v2/db/index');
const spans = require('../electron/v2/write-models/chart-hidden-spans');
const rwW = require('../electron/v2/write-models/release-windows');
const accountsW = require('../electron/v2/write-models/accounts');
const wt = require('../electron/workspace-transfer');

process.on('exit', () => { try { closeDatabase(); } catch (_) {} cleanup(BASE); });

const ROOT = path.resolve(__dirname, '..');
const url = (p) => pathToFileURL(path.join(ROOT, 'renderer/social', p)).href;
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const NOW = '2026-09-25T15:00:00.000Z';

let n = 0;
function db() { n += 1; return freshDb(BASE, `audit-${n}.sqlite`); }
function seedAccount(d, id = crypto.randomUUID(), keys = ['facebook', 'facebook_2']) {
  d.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, 'Artist', NOW, NOW);
  for (const k of keys) {
    d.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
               VALUES (?, ?, 'facebook', 1, ?, ?)`).run(id, k, NOW, NOW);
  }
  return id;
}
const live = (d, id) => d.prepare('SELECT platform_key p, from_day f, to_day t FROM chart_hidden_spans WHERE account_id = ? AND shown_at IS NULL ORDER BY platform_key, from_day').all(id)
  .map((r) => [r.p, r.f, r.t]);

// ── store M1(b) ─────────────────────────────────────────────────────────────

test('store M1: a new hide retires the account’s older live hide in the same transaction; other accounts and artists untouched', () => {
  const d = db();
  const a = seedAccount(d); const b = seedAccount(d);
  const old = spans.hideSpan({ accountId: a, platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', now: NOW });
  spans.hideSpan({ accountId: a, platformKey: 'facebook', fromDay: '2025-01-01', toDay: '2025-02-01', now: NOW });
  spans.hideSpan({ accountId: b, platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', now: NOW });
  // the detector's span drifted (an earlier backfill): hiding the new span
  const next = spans.hideSpan({ accountId: a, platformKey: 'facebook_2', fromDay: '2025-03-01', toDay: '2026-04-20', now: NOW });
  assert.equal(next.created, true);
  assert.equal(next.retired, 1, 'the older live hide of that account was retired');
  assert.deepEqual(live(d, a), [['facebook', '2025-01-01', '2025-02-01'], ['facebook_2', '2025-03-01', '2026-04-20']]);
  assert.deepEqual(live(d, b), [['facebook_2', '2025-04-11', '2026-04-20']], 'another artist keeps its hide');
  const retired = d.prepare('SELECT shown_at FROM chart_hidden_spans WHERE id = ?').get(old.id);
  assert.equal(retired.shown_at, NOW, 'retired softly: the row stays, shown_at set');
  // the same span again is the live row, and retires nothing
  const again = spans.hideSpan({ accountId: a, platformKey: 'facebook_2', fromDay: '2025-03-01', toDay: '2026-04-20' });
  assert.deepEqual([again.id, again.created, again.retired], [next.id, false, 0]);
});

test('store M1: the retire and the insert are one transaction — a failed insert leaves the old hide live', () => {
  const d = db();
  const a = seedAccount(d);
  spans.hideSpan({ accountId: a, platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', now: NOW });
  // to_day before from_day breaks 059's CHECK inside the transaction
  assert.throws(() => spans.hideSpan({ accountId: a, platformKey: 'facebook_2', fromDay: '2026-05-01', toDay: '2026-04-01', now: NOW }), /CHECK/);
  assert.deepEqual(live(d, a), [['facebook_2', '2025-04-11', '2026-04-20']], 'rolled back: the old hide is still live');
});

test('minor: hideSpan refuses a reason outside REASONS', () => {
  db();
  assert.deepEqual(spans.REASONS, ['copied_history']);
  const r = spans.hideSpan({ accountId: 'x', platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', reason: 'because' });
  assert.match(r.error, /Unknown reason/);
});

// ── store M1(a) — the sheet ─────────────────────────────────────────────────

function sheetDrawer(hiddenSpans, flags, accounts = null) {
  const acct = (k, f) => ({ platformKey: k, basePlatform: 'facebook', handle: k, enabled: true, personaId: null, history: null, readings: 1, posts: 1, postsNoun: 'posts', collectedBy: {}, flags: f });
  return {
    mode: 'edit', accountId: 'M', existing: { id: 'M', name: 'Elias Thorne', platforms: { facebook: { enabled: true }, facebook_2: { enabled: true } } },
    draft: { name: 'Elias Thorne', platforms: { facebook: { enabled: true, username: '', url: '' }, facebook_2: { enabled: true, username: '', url: '' } } },
    busy: false, error: null, confirmRemove: false, sessionState: {}, autoScrapeEnabled: true, tab: 'accounts', schedule: { master: true },
    history: { status: 'ready', data: { ok: true, accountId: 'M', name: 'Elias Thorne', history: null, personas: [], hiddenSpans, flags, wholeArtist: [],
      accounts: accounts || [acct('facebook', []), acct('facebook_2', flags)] } },
  };
}

test('store M1: every live hide the detector no longer points at gets its own “Hidden earlier … Show again” row', async () => {
  const { renderAccountsHistorySheet } = await import(url('overlays/accounts-history.js'));
  const OLD = { id: '11111111-1111-4111-8111-111111111111', platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', reason: 'copied_history' };
  const CUR = { id: '22222222-2222-4222-8222-222222222222', platformKey: 'facebook_2', fromDay: '2025-03-01', toDay: '2026-04-20', reason: 'copied_history' };
  const GONE = { id: '33333333-3333-4333-8333-333333333333', platformKey: 'facebook_3', fromDay: '2024-01-01', toDay: '2024-02-01', reason: 'copied_history' };
  const flag = { code: 'copied_history', platformKey: 'facebook_2', addedOn: '2026-04-21', matchesPlatformKey: 'facebook', matchesHandle: 'x', sameDates: 27, sharedDates: 53, span: { fromDay: '2025-03-01', toDay: '2026-04-20' } };

  // drifted: the detector's span has no hide yet, an older hide is still live
  let html = renderAccountsHistorySheet(sheetDrawer([OLD], [{ ...flag, hiddenSpanId: null }]), { now: NOW });
  assert.match(html, new RegExp(`data-action="ah-show-span"[^>]*data-span-id="${OLD.id}"`), 'the stranded hide can be shown again');
  assert.match(text(html).replace(/ /g, ' '), /Hidden earlier · Apr 11, 2025 – Apr 20, 2026 on charts/);
  assert.match(html, /data-action="ah-hide-span"/, 'the current span can still be hidden');

  // hidden now: the current hide is the flag's own control, not a stale row
  html = renderAccountsHistorySheet(sheetDrawer([CUR], [{ ...flag, hiddenSpanId: CUR.id }]), { now: NOW });
  assert.doesNotMatch(html, /data-stale-span=/);
  assert.match(html, new RegExp(`data-span-id="${CUR.id}"`));

  // no flag at all any more (history no longer looks copied): the hide still has its row
  html = renderAccountsHistorySheet(sheetDrawer([OLD], []), { now: NOW });
  assert.match(html, new RegExp(`data-stale-span="${OLD.id}"`));

  // a hide on an account the sheet no longer lists
  html = renderAccountsHistorySheet(sheetDrawer([GONE], []), { now: NOW });
  assert.match(text(html), /Hidden on charts · accounts no longer listed/);
  assert.match(html, new RegExp(`data-action="ah-show-span"[^>]*data-span-id="${GONE.id}"`));
});

// ── L2 ──────────────────────────────────────────────────────────────────────

test('L2: removing one account removes its hide; a new account under the same key inherits nothing', () => {
  const d = db();
  const a = seedAccount(d);
  spans.hideSpan({ accountId: a, platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', now: NOW });
  spans.hideSpan({ accountId: a, platformKey: 'facebook', fromDay: '2025-01-01', toDay: '2025-02-01', now: NOW });
  const out = accountsW.purgePlatformData({ accountId: a, platformKey: 'facebook_2' });
  assert.equal(out.hiddenSpans, 1);
  assert.deepEqual(live(d, a), [['facebook', '2025-01-01', '2025-02-01']], 'the sibling account keeps its hide');
  assert.equal(d.prepare("SELECT COUNT(*) n FROM chart_hidden_spans WHERE account_id = ? AND platform_key = 'facebook_2'").get(a).n, 0, 'retired rows go too');
  d.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
             VALUES (?, 'facebook_2', 'facebook', 1, ?, ?)`).run(a, NOW, NOW);
  const { loadHiddenSpans } = require('../electron/v2/read-models/account-history-read-model');
  assert.deepEqual(loadHiddenSpans(a, { db: d }).spans.filter((s) => s.platformKey === 'facebook_2'), []);
});

// ── minor: release_title ────────────────────────────────────────────────────

test('minor: a release title longer than 300 characters is clipped for the window (code points, never split), not refused', () => {
  const d = db();
  const a = seedAccount(d, crypto.randomUUID(), []);
  const rel = crypto.randomUUID();
  const long = `${'🎹'.repeat(10)}${'x'.repeat(400)}`;
  d.prepare('INSERT INTO releases (id, account_id, title, release_date, canonical_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(rel, a, long, '2026-05-08T00:00:00Z', `k-${rel}`, NOW, NOW);
  const res = rwW.setReleaseWindow({ accountId: a, releaseRef: rel, startDay: '2026-05-08', endDay: '2026-06-04', now: NOW });
  assert.equal(res.ok, true, res.error);
  const row = d.prepare('SELECT release_title t, length(release_title) n FROM release_windows WHERE id = ?').get(res.id);
  assert.equal(row.n, 300);
  assert.equal(rwW.TITLE_MAX, 300);
  assert.ok(row.t.startsWith('🎹'.repeat(10)), 'surrogate pairs intact');
  // the update path clips too
  assert.equal(rwW.setReleaseWindow({ accountId: a, releaseRef: rel, startDay: '2026-05-09', endDay: '2026-06-04', now: NOW }).created, false);
  assert.equal(d.prepare('SELECT length(release_title) n FROM release_windows WHERE id = ?').get(res.id).n, 300);
});

// ── L4 ──────────────────────────────────────────────────────────────────────

test('L4: an oversized board.json is skipped BEFORE JSON.parse; an ordinary one still parses', () => {
  const big = { name: 'board.json', data: Buffer.alloc(wt.BOARD_FILE_MAX + 1, 0x20) };
  const realParse = JSON.parse;
  let parses = 0;
  JSON.parse = (...a) => { parses += 1; return realParse(...a); };
  try {
    assert.equal(wt.readBundleBoard([big]), null);
    assert.equal(parses, 0, 'never parsed');
    const small = { name: 'board.json', data: Buffer.from(JSON.stringify({ schema: 'fanmetrics-board', v: 1, storage: { 'today.pins.v1': '{}' } })) };
    assert.deepEqual(wt.readBundleBoard([small]).storage, { 'today.pins.v1': '{}' });
    assert.equal(parses, 1);
  } finally {
    JSON.parse = realParse;
  }
});

// ── store L4 ────────────────────────────────────────────────────────────────

function storage({ failOn = null } = {}) {
  const m = new Map();
  return {
    get length() { return m.size; }, key: (i) => Array.from(m.keys())[i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (k === failOn) throw new Error('QuotaExceededError'); m.set(k, String(v)); },
    removeItem: (k) => m.delete(k), _m: m,
  };
}

test('store L4: the board restore is all-or-nothing — one failed write puts every key back and throws', async () => {
  const pins = await import(url('adapters/pins-adapter.js'));
  const ls = storage({ failOn: 'today.layout.v2' });
  ls._m.set('today.pins.v1', 'MINE');
  globalThis.localStorage = ls;
  try {
    assert.throws(() => pins.restoreBoardSnapshot({ storage: { 'today.pins.v1': 'THEIRS', 'today.boards.v1': 'NEW', 'today.layout.v2': 'BIG' } }), /keeps its own layout/);
    assert.deepEqual(Object.fromEntries(ls._m), { 'today.pins.v1': 'MINE' }, 'the old value is back and the new key is gone');
    globalThis.localStorage = storage();
    assert.equal(pins.restoreBoardSnapshot({ storage: { 'today.pins.v1': 'THEIRS', 'today.boards.v1': 'NEW' } }), 2);
    assert.equal(pins.restoreBoardSnapshot(null), 0);
  } finally {
    delete globalThis.localStorage;
  }
});

// ── the Settings toasts (M1 wording, L3, store L3) ──────────────────────────

async function withSettingsDom(fn) {
  const prev = { ls: globalThis.localStorage, doc: globalThis.document, win: globalThis.window, spy: globalThis.__SA_TOAST_SPY__ };
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  globalThis.document = { body: { appendChild() {} }, createElement: () => ({ classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {}, addEventListener() {}, style: {} }), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
  try {
    return await fn(toasts);
  } finally {
    globalThis.localStorage = prev.ls; globalThis.document = prev.doc; globalThis.window = prev.win; globalThis.__SA_TOAST_SPY__ = prev.spy;
  }
}

test('Settings › Import: hands main this Mac’s board, and promises the layout for the restart — never “restored” before the flush', async () => {
  await withSettingsDom(async (toasts) => {
    globalThis.localStorage = storage();
    globalThis.localStorage.setItem('today.pins.v1', 'MINE');
    const calls = [];
    globalThis.window = { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), api: { workspaceTransfer: {
      import: async (...a) => { calls.push(a); return { ok: true, board: { storage: { 'today.layout.v2': '{"a":1}' } } }; },
    } } };
    const h = await import(url('screens/settings/handlers.js'));
    await h.actions['settings-import-workspace'](null, {}, 'click');
    assert.deepEqual(calls, [[{ board: { storage: { 'today.pins.v1': 'MINE' } } }]], 'this Mac’s board goes to the safety backup');
    const t = toasts.at(-1).text;
    assert.match(t, /The Today layout and pins from the export will be restored when the app restarts\./);
    assert.doesNotMatch(t, /were restored/);

    // a restore that could not be written says so, and this Mac keeps its own
    globalThis.localStorage = storage({ failOn: 'today.layout.v2' });
    await h.actions['settings-import-workspace'](null, {}, 'click');
    assert.match(toasts.at(-1).text, /couldn’t be written on this Mac, so it keeps its own/);
    assert.deepEqual(calls.at(-1), [], 'no board on this Mac: the import is called with no arguments');
  });
});

test('Settings › Export: a skipped board is a warning that names why; the export itself succeeded', async () => {
  await withSettingsDom(async (toasts) => {
    globalThis.localStorage = storage();
    globalThis.window = { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), api: { workspaceTransfer: {
      export: async () => ({ ok: true, path: '/x.zip', counts: { files: 4 }, boardSkipped: 'The Today layout is too large to export.' }),
    } } };
    const h = await import(url('screens/settings/handlers.js'));
    await h.actions['settings-export-workspace'](null, {}, 'click');
    assert.equal(toasts.at(-1).kind, 'warn');
    assert.match(toasts.at(-1).text, /Exported workspace \(4 files\) to \/x\.zip\. The Today layout and pins were left out: The Today layout is too large to export\./);
  });
});

test('L5a: the Sheets confirm counts come from the format kernel (grouped), not a bare toLocaleString', async () => {
  const { sheetsSyncConfirmCopy } = await import(url('screens/settings/handlers.js'));
  const c = sheetsSyncConfirmCopy({ ok: true, tabs: [{ name: 'Streams', rowCount: 12345, blankRows: 1200 }], postViews: [], problems: [], warnings: [] });
  assert.match(c.message, /Streams: 12,345 rows \(1,200 blank, each with its reason\)/);
});
