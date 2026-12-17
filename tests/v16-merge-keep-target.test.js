/* global window */
'use strict';

// 1.6 leftover: the merge sheet's "keep <target>'s readings" choice.
//   (1) backend: a collision preview offers it; a planKey only applies the
//       choice that produced it; the keep choice executes and Undo restores.
//   (2) renderer: figure-first sheet, escaped names, the preview is re-run on
//       choosing, the apply sends the planKey + choice of the preview the
//       owner saw, and a slower stale answer can't replace a newer one.
// Runs on a small synthetic DB built by the migration runner (no fixture).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v16-keep-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const tools = require('../electron/v2/write-models/artist-merge');
const store = require('../electron/store/accounts-store');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* ok */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* ok */ }
});

const A = '11111111-1111-4111-8111-111111111111'; // the duplicate (merges away)
const B = '22222222-2222-4222-8222-222222222222'; // the target

function snap(db, id, day, followers) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers)
              VALUES (?, 'instagram', 'instagram', ?, ?, ?)`).run(id, day, `${day}T10:00:00Z`, followers);
}

test('backend: a stale planKey cannot apply the other choice; keep-target executes and Undo restores', async () => {
  const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
  fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }));
  await store.addAccount({ id: A, name: 'Dup <b>Artist</b>', platforms: {} });
  await store.addAccount({ id: B, name: 'Main Artist', platforms: {} });
  // Same platform, same two days, different numbers; plus one day only A has.
  snap(db, A, '2026-09-01', 100); snap(db, B, '2026-09-01', 150);
  snap(db, A, '2026-09-02', 110); snap(db, B, '2026-09-02', 160);
  snap(db, A, '2026-09-03', 120);
  const count = (id) => db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?').get(id).n;

  // Without the choice: refused, with the offer attached.
  const refused = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'collision');
  assert.equal(refused.canKeepTarget, true);
  assert.equal(refused.keepTargetLabel, 'Keep Main Artist’s readings for those days');
  assert.equal(refused.leaveBothLabel, 'Leave both as they are');
  assert.equal(refused.conflicts.length, 2);

  // With the choice: a real preview; the counts differ from nothing-to-compare.
  const pv = tools.previewMergeArtists({ fromId: A, toId: B, keepTarget: true });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.equal(pv.dropped.daily_snapshots, 2, 'two overlapping days set aside');
  assert.equal(pv.tables.daily_snapshots, 1, 'the one day only A has moves');

  // The keep-choice's planKey cannot apply the other choice (still refused).
  const wrong = await tools.mergeArtists({ fromId: A, toId: B, planKey: pv.planKey });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, 'collision');
  assert.equal(count(A), 3); assert.equal(count(B), 2);
  // A planKey that is not the current plan's is refused as stale even with the choice.
  const stale = await tools.mergeArtists({ fromId: A, toId: B, keepTarget: true, planKey: 'deadbeefdeadbeef' });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'stale-preview');
  assert.equal(count(A), 3); assert.equal(count(B), 2);

  // The matching pair applies: B's readings stay, A's overlapping days go aside.
  const res = await tools.mergeArtists({ fromId: A, toId: B, keepTarget: true, planKey: pv.planKey });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(count(A), 0); assert.equal(count(B), 3);
  assert.equal(db.prepare("SELECT followers AS f FROM daily_snapshots WHERE account_id = ? AND snapshot_date = '2026-09-01'").get(B).f, 150);

  // Undo brings A's readings back exactly.
  const undo = await tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.equal(count(A), 3); assert.equal(count(B), 2);
  assert.equal(db.prepare("SELECT followers AS f FROM daily_snapshots WHERE account_id = ? AND snapshot_date = '2026-09-01'").get(A).f, 100);
});

test('backend + sheet numbers: platform-days count once, identical copies are not "set aside" (critic F3/F4)', async () => {
  const db = require('../electron/v2/db/index').getDatabase ? require('../electron/v2/db/index').getDatabase() : null;
  const A2 = '33333333-3333-4333-8333-333333333333';
  const B2 = '44444444-4444-4444-8444-444444444444';
  await store.addAccount({ id: A2, name: 'Alpha', platforms: {} });
  await store.addAccount({ id: B2, name: 'Beta', platforms: {} });
  const d = db || bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
  const sn = (id, plat, day, f) => d.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers)
    VALUES (?, ?, ?, ?, ?, ?)`).run(id, plat, plat, day, `${day}T10:00:00Z`, f);
  // One calendar day where two platforms differ, plus three identical days.
  sn(A2, 'instagram', '2026-09-01', 1); sn(B2, 'instagram', '2026-09-01', 2);
  sn(A2, 'tiktok', '2026-09-01', 1); sn(B2, 'tiktok', '2026-09-01', 2);
  for (const day of ['2026-08-01', '2026-08-02', '2026-08-03']) { sn(A2, 'instagram', day, 5); sn(B2, 'instagram', day, 5); }
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const ref = tools.previewMergeArtists({ fromId: A2, toId: B2 });
  const ov = T.overlapSummary(ref.conflicts);
  assert.equal(ref.conflicts.length, 2);
  assert.equal(T.overlapDayCount(ref.conflicts), 1, 'two platforms on one date is one day');
  assert.equal(ov.readings, 2);
  const pv = tools.previewMergeArtists({ fromId: A2, toId: B2, keepTarget: true });
  assert.equal(pv.summary.duplicatesDropped, 5, 'differing + identical');
  const v = T.mergeChoiceView({ fromName: 'Alpha', toName: 'Beta', overlap: ov, choice: 'target', preview: pv });
  assert.match(v.figure, /1<\/span> day overlaps/);
  assert.match(v.result, /2 readings of Alpha’s are set aside; Beta’s stay\./);
  assert.match(v.result, /3 identical readings are kept once\./);
  assert.match(v.result, /Alpha leaves the roster/, 'the source artist leaving is stated');
  assert.match(v.result, /backup is taken first/i);
});

test('IPC trio passes keepTarget through to the planner, and only the previewed pair may execute', () => {
  const handlers = fs.readFileSync(path.join(__dirname, '../electron/ipc-handlers.js'), 'utf8');
  assert.match(handlers, /payload\.keepTarget === true\) clean\.keepTarget = true/);
  assert.match(handlers, /TOOLS_MERGE_ARTISTS[\s\S]{0,300}requirePlanKey: true/);
});

// ── renderer ────────────────────────────────────────────────────────────────

const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms));

function fakeApi(log, { previewDelay } = {}) {
  global.window = {
    api: { v2: { tools: {
      previewMerge: async (p) => {
        log.push(['previewMerge', p]);
        const n = log.filter((l) => l[0] === 'previewMerge' && l[1].keepTarget).length;
        let planKey = 'aaaaaaaa11111111';
        if (p.keepTarget && previewDelay) planKey = (await previewDelay(p, n)) || planKey;
        return p.keepTarget
          ? { ok: true, from: { id: p.fromId, name: 'A' }, to: { id: p.toId, name: 'B' }, summary: { posts: 4, duplicatesDropped: 2, readingsSetAside: 1, correctionsSetAside: 1, totalRows: 4 }, planKey }
          : { ok: false, code: 'collision', error: 'Can’t merge', canKeepTarget: true, keepTargetLabel: 'Keep B\'s readings for those days', conflicts: [{ table: 'daily_snapshots', platformKey: 'instagram', date: '2026-09-01' }, { table: 'daily_snapshots', platformKey: 'instagram', date: '2026-09-02' }] };
      },
      mergeArtists: async (p) => { log.push(['mergeArtists', p]); return { ok: true, undoToken: 'abcdef0123456789' }; },
    } } },
  };
}

const REFUSAL = { ok: false, canKeepTarget: true, conflicts: [{ platformKey: 'instagram', date: '2026-09-01' }, { platformKey: 'instagram', date: '2026-09-02' }] };

test('renderer: previewMerge stamps the choice; apply sends that preview\'s planKey with its own choice', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const log = [];
  fakeApi(log);
  const refusal = await T.previewMerge('f', 't');
  assert.equal(refusal.ok, false);
  assert.equal(refusal.canKeepTarget, true);
  assert.equal(refusal.conflicts.length, 2);
  assert.deepEqual(log[0][1], { fromId: 'f', toId: 't' }, 'no keepTarget unless asked');
  const keep = await T.previewMerge('f', 't', { keepTarget: true });
  assert.deepEqual(log[1][1], { fromId: 'f', toId: 't', keepTarget: true });
  assert.equal(keep.keepTarget, true);
  await T.applyMergePreview(keep);
  assert.deepEqual(log[2], ['mergeArtists', { fromId: 'f', toId: 't', planKey: 'aaaaaaaa11111111', keepTarget: true }]);
  await T.applyMergePreview({ ok: true, from: { id: 'f' }, to: { id: 't' }, planKey: 'bbbbbbbb22222222', keepTarget: false });
  assert.deepEqual(log[3][1], { fromId: 'f', toId: 't', planKey: 'bbbbbbbb22222222' });
  const n = log.length;
  assert.equal((await T.applyMergePreview(null)).ok, false);
  assert.equal((await T.applyMergePreview(refusal)).ok, false);
  assert.equal(log.length, n);
});

test('renderer view: figure first, honest labels, escaped names, undated conflicts are not days', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const evil = '<img src=x onerror=1>';
  assert.equal(T.overlapDayCount([{ platformKey: 'ig', date: '2026-09-01' }, { platformKey: 'tt', date: '2026-09-01' }, { platformKey: 'ig', date: '2026-09-02' }, { date: null }]), 2);
  const ov = T.overlapSummary([{ platformKey: 'ig', date: '2026-09-01' }, { platformKey: 'ig', date: '2026-09-02' }]);
  const v = T.mergeChoiceView({ fromName: evil, toName: evil, overlap: ov, choice: 'from' });
  const all = Object.values(v).filter((x) => typeof x === 'string').join('|');
  assert.equal(all.includes('<img'), false, 'names escaped');
  assert.match(v.figure, /2<\/span> days overlap/);
  assert.match(v.strip, /ig · 2 days/);
  assert.equal(v.fromTitle, 'Leave both as they are', 'the default no longer promises a merge that cannot happen');
  assert.equal(v.canApply, false, 'cannot apply the default (nothing merges)');
  assert.match(v.targetTitle, /^Keep .*’s readings for those days$/, 'one apostrophe style, built from the name');
  const undated = T.mergeChoiceView({ fromName: 'A', toName: 'B', overlap: T.overlapSummary([{ platformKey: 'ig', date: null }]), choice: 'from' });
  assert.match(undated.figure, /1<\/span> reading differs/);
  assert.equal(/day/.test(undated.figure), false);
  const one = T.mergeChoiceView({ fromName: 'A', toName: 'B', overlap: T.overlapSummary([{ date: '2026-09-01' }]), choice: 'from' });
  assert.match(one.figure, /day overlaps/);
  const ready = T.mergeChoiceView({ fromName: 'A', toName: 'B', overlap: ov, choice: 'target', preview: { ok: true, summary: { posts: 4, duplicatesDropped: 2, readingsSetAside: 2, platforms: 1 } } });
  assert.match(ready.result, /Moves 4 posts into B\./);
  assert.match(ready.result, /2 readings of A’s are set aside; B’s stay\./);
  assert.match(ready.result, /A leaves the roster/);
  assert.equal(ready.canApply, true);
  const nothing = T.mergeChoiceView({ fromName: 'A', toName: 'B', overlap: ov, choice: 'target', preview: { ok: true, summary: {} } });
  assert.match(nothing.result, /Nothing else moves into B\./);
  assert.equal(T.renderToolsStrip({ mode: 'edit', canWriteOwner: false, toolArtists: [{ id: 'x', name: 'X' }] }, 'A'), '', 'reader Macs see nothing');
});

// A DOM small enough to read, real enough for the sheet: class lists, focus,
// getElementById and a document-level keydown list in registration order.
function stubDom() {
  const doc = { activeElement: null, kd: [], timers: [] };
  const mk = (tag) => {
    const el = {
      tag, className: '', children: [], attrs: {}, listeners: {}, parentNode: null, _html: '', disabled: false, id: '',
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; },
      addEventListener(t, f) { this.listeners[t] = f; },
      focus() { doc.activeElement = this; },
      set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; },
    };
    const self = el;
    el.classList = {
      contains: (c) => self.className.split(/\s+/).includes(c),
      add: (c) => { if (!self.className.split(/\s+/).includes(c)) self.className = `${self.className} ${c}`.trim(); },
      remove: (c) => { self.className = self.className.split(/\s+/).filter((x) => x && x !== c).join(' '); },
    };
    return el;
  };
  doc.body = mk('body');
  doc.createElement = mk;
  const find = (n, id) => { if (n.id === id) return n; for (const c of n.children) { const r = find(c, id); if (r) return r; } return null; };
  doc.getElementById = (id) => find(doc.body, id);
  // Phase-aware, like a browser: capture listeners run first, in registration
  // order, then bubble ones; stopPropagation() ends the dispatch.
  doc.addEventListener = (t, f, cap) => { if (t === 'keydown') doc.kd.push({ f, cap: cap === true || !!(cap && cap.capture === true) }); };
  doc.removeEventListener = (t, f, cap) => { const c = cap === true || !!(cap && cap.capture); doc.kd = doc.kd.filter((x) => !(x.f === f && x.cap === c)); };
  doc.fire = (e) => {
    let stopped = false;
    const ev2 = Object.create(e);
    ev2.stopPropagation = () => { stopped = true; if (typeof e.stopPropagation === 'function') e.stopPropagation(); };
    const list = [...doc.kd];
    for (const x of [...list.filter((y) => y.cap), ...list.filter((y) => !y.cap)]) { if (stopped) break; x.f(ev2); }
  };
  global.document = doc;
  return doc;
}
const ev = (key, extra = {}) => { let prevented = false; return { key, ...extra, get defaultPrevented() { return prevented; }, preventDefault() { prevented = true; }, stopPropagation() {} }; };
const click = (backdrop, action, extra = {}) => {
  const el = { disabled: false, getAttribute: (k) => (k === 'data-action' ? action : extra[k] ?? null) };
  backdrop.listeners.click({ target: { closest: () => el } });
};
const parts = (doc) => {
  const root = doc.getElementById('sa-confirm-root');
  const backdrop = root.children[root.children.length - 1];
  const content = backdrop.children[0].children[0];
  const [, , , , group, res, footer] = content.children;
  return { root, backdrop, content, res, optFrom: group.children[0], optTarget: group.children[1], cancel: footer.children[0], apply: footer.children[1] };
};
const open = (T, extra = {}) => T.openMergeChoiceSheet({ fromId: 'f', toId: 't', fromName: 'A', toName: 'B', refusal: REFUSAL, ...extra });
const cleanup = () => { delete global.document; delete global.window; };

test('sheet: mounts in #sa-confirm-root (the live-modal slot), glass scanned, figure first; choose re-runs, apply hands back the preview on screen', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  const log = [];
  fakeApi(log);
  const p = open(T);
  await flush();
  const { root, backdrop, content, res, optFrom, optTarget, apply, cancel } = parts(doc);
  assert.equal(root.id, 'sa-confirm-root', 'F1/F2: mounted where confirmModal mounts');
  assert.equal(doc.body.children.includes(backdrop), false, 'never directly on document.body');
  assert.match(backdrop.className, /sa-confirm-backdrop/);
  assert.equal(backdrop.classList.contains('is-in'), true, 'enter animation class set');
  assert.equal(backdrop.children[0].getAttribute('data-glass'), '', 'the dialog carries the glass hook glassScan() mounts');
  assert.match(content.children[1].innerHTML, /2<\/span> days overlap/);
  assert.equal(apply.disabled, true, 'the default cannot merge');
  assert.equal(apply.getAttribute('data-owner-write'), '', 'F9: reader refusal marker on Merge');
  assert.equal(doc.activeElement, optFrom, 'initial focus lands on the checked option');
  // Pre-fetched while reading: choosing shows counts instantly, with no second call.
  assert.equal(log.filter((l) => l[0] === 'previewMerge').length, 1);
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
  assert.equal(optTarget.getAttribute('aria-checked'), 'true');
  assert.equal(optTarget.getAttribute('tabindex'), '0');
  assert.equal(optFrom.getAttribute('tabindex'), '-1');
  assert.match(res.innerHTML, /Moves 4 posts into B\./);
  assert.equal(res.getAttribute('role'), 'status', 'one persistent live region');
  assert.equal(apply.disabled, false);
  click(backdrop, 'ah-keep-apply');
  const pv = await p;
  assert.equal(pv.keepTarget, true);
  assert.equal(pv.planKey, 'aaaaaaaa11111111');
  assert.equal(backdrop.classList.contains('is-out'), true, 'exit animation, not an instant removal');
  assert.equal(doc.kd.length, 0, 'listener removed on close');
  const q = open(T);
  await flush();
  click(parts(doc).backdrop, 'ah-keep-cancel');
  assert.equal(await q, null);
  assert.ok(cancel);
  cleanup();
});

test('sheet race (critic F7): three overlapping previews, answers land out of order, the apply sends the newest planKey only', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  const log = [];
  const gates = {};
  fakeApi(log, { previewDelay: (p, n) => new Promise((r) => { gates[n] = (k) => r(k); }) });
  const p = open(T);
  await flush();
  const { backdrop, content, res, apply } = parts(doc);
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' }); // call 2 supersedes the pending warm-up (call 1)
  assert.match(res.innerHTML, /Counting/);
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'from' });
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' }); // call 3 supersedes call 2
  assert.equal(log.filter((l) => l[0] === 'previewMerge' && l[1].keepTarget).length, 3);
  click(backdrop, 'ah-keep-apply');
  assert.equal(apply.disabled, true, 'still loading: ignored');
  gates[3]('cccccccc33333333'); await flush();
  gates[1]('aaaaaaaa11111111'); gates[2]('bbbbbbbb22222222'); await flush();
  assert.equal(apply.disabled, false);
  assert.match(res.innerHTML, /Moves 4 posts/);
  click(backdrop, 'ah-keep-apply');
  const pv = await p;
  assert.equal(pv.planKey, 'cccccccc33333333', 'a slower, older answer never replaces the newest');
  assert.ok(content);
  cleanup();
});

test('sheet keyboard (critic F6): focus survives a choice, arrows move the radio, Tab is trapped, Escape closes', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  fakeApi([]);
  const p = open(T);
  await flush();
  const { optFrom, optTarget, cancel, apply } = parts(doc);
  assert.equal(doc.activeElement, optFrom);
  const down = ev('ArrowDown');
  doc.fire(down);
  assert.equal(down.defaultPrevented, true);
  assert.equal(optTarget.getAttribute('aria-checked'), 'true');
  assert.equal(doc.activeElement, optTarget, 'focus follows the choice; the node was patched, not replaced');
  await flush();
  assert.equal(apply.disabled, false);
  // Tab ring: checked option, Cancel, Merge, and back around.
  doc.fire(ev('Tab')); assert.equal(doc.activeElement, cancel);
  doc.fire(ev('Tab')); assert.equal(doc.activeElement, apply);
  doc.fire(ev('Tab')); assert.equal(doc.activeElement, optTarget, 'never leaves the dialog');
  doc.fire(ev('Tab', { shiftKey: true })); assert.equal(doc.activeElement, apply);
  doc.fire(ev('ArrowUp')); // focus is on Merge, not the radio: arrows do nothing
  assert.equal(optTarget.getAttribute('aria-checked'), 'true');
  doc.fire(ev('Escape'));
  assert.equal(await p, null);
  cleanup();
});

test('critic F1 repro: one Escape closes the sheet, not the artist drawer behind it', async () => {
  const R = (x) => `../renderer/social/${x}`;
  const app = await import(R('app.js'));
  const { state } = await import(R('state/index.js'));
  const T = await import(R('overlays/artist-tools.js'));
  const doc = stubDom();
  fakeApi([]);
  doc.addEventListener('keydown', app._globalKeydownForTest); // registered at boot, before any sheet
  state.artistDrawer = { accountId: 'f', mode: 'edit', busy: false };
  const p = open(T);
  await flush();
  assert.equal(app._liveConfirmDialogForTest(), true, 'the global ladder sees the sheet as the live modal');
  doc.fire(ev('Escape', { metaKey: false, ctrlKey: false }));
  assert.equal(await p, null, 'sheet closed');
  assert.ok(state.artistDrawer, 'the drawer must survive the first Escape');
  assert.equal(app._liveConfirmDialogForTest(), false, 'a closing sheet gives the key back');
  state.artistDrawer = null;
  cleanup();
});

test('sheet: only one at a time (critic F8)', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  fakeApi([]);
  const p = open(T);
  assert.equal(await open(T), null, 'a second open is refused');
  await flush();
  assert.equal(doc.getElementById('sa-confirm-root').children.length, 1);
  doc.fire(ev('Escape'));
  await p;
  cleanup();
});

test('action wiring (critic F7/F9): a collision with canKeepTarget opens the sheet and the apply sends {planKey, keepTarget:true}; a role flip blocks it', async () => {
  const A = await import('../renderer/social/overlays/artist-window-actions.js');
  const doc = stubDom();
  const log = [];
  fakeApi(log);
  const drawer = () => ({ accountId: 'f', mode: 'edit', existing: { name: 'A' }, toolArtists: [{ id: 't', name: 'B' }] });
  const state = { artistDrawer: drawer(), workspace: { artists: [{ id: 'f' }, { id: 't' }] }, activeArtistId: 'f' };
  A.installArtistWindowActions({ state, render() {}, refreshWorkspace: async () => {} });
  const target = { dataset: { toId: 't' } };
  const run = A.artistWindowActions['ah-merge-artist'](target, null, 'click');
  await flush(60);
  const { backdrop } = parts(doc);
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
  click(backdrop, 'ah-keep-apply');
  await run;
  const sent = log.find((l) => l[0] === 'mergeArtists');
  assert.deepEqual(sent[1], { fromId: 'f', toId: 't', planKey: 'aaaaaaaa11111111', keepTarget: true });
  assert.equal(state.activeArtistId, 't');

  // Role flips to reader while the sheet is open: nothing is written.
  log.length = 0;
  state.activeArtistId = 'f'; state.artistDrawer = drawer();
  const run2 = A.artistWindowActions['ah-merge-artist'](target, null, 'click');
  await flush(60);
  const b2 = parts(doc).backdrop;
  click(b2, 'ah-keep-choose', { 'data-choice': 'target' });
  state.editionRole = 'reader';
  click(b2, 'ah-keep-apply');
  await run2;
  assert.equal(log.some((l) => l[0] === 'mergeArtists'), false, 'no write after the role flipped');

  // A second click while one merge is open does nothing.
  state.editionRole = undefined; state.artistDrawer = drawer();
  log.length = 0;
  const r3 = A.artistWindowActions['ah-merge-artist'](target, null, 'click');
  const r4 = A.artistWindowActions['ah-merge-artist'](target, null, 'click');
  await flush(60);
  assert.equal(doc.getElementById('sa-confirm-root').children.filter((c) => !c.classList.contains('is-out')).length, 1, 'one sheet');
  doc.fire(ev('Escape'));
  await Promise.all([r3, r4]);
  cleanup();
});


// Stand-in for accounts-history.js's .am-modal Tab trap. Since 1.9 Plan B
// Task 10 that trap is a watched layer on the one focus stack
// (installDialogFocusTrap → watchLayer), registered first, like the real
// import-time trap: open, it would pull focus into the artist window. Was: a
// document-level keydown listener of its own, which the sheet had to out-run
// in the capture phase.
async function amModalTrap(doc) {
  const FL = await import('../renderer/social/core/focus-layers.js');
  const inside = { id: 'am-first', offsetWidth: 1, focus() { doc.activeElement = this; } };
  const drawer = { contains: (n) => n === inside, querySelectorAll: () => [inside] };
  const unwatch = FL.watchLayer({ present: () => true, root: () => drawer, doc });
  inside.unwatch = unwatch;
  return inside;
}

test('critic N1 repro: Tab cycles the sheet even when the artist window traps Tab at document level', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  const drawerNode = await amModalTrap(doc); // registered BEFORE the sheet, like the real import-time trap
  try {
    fakeApi([]);
    const p = open(T);
    await flush();
    const { optFrom, optTarget, cancel, apply } = parts(doc);
    click(parts(doc).backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
    optTarget.focus(); // a real click focuses the button it lands on
    await flush();
    const seq = [];
    for (let i = 0; i < 4; i++) { doc.fire(ev('Tab')); seq.push(doc.activeElement); }
    assert.deepEqual(seq, [cancel, apply, optTarget, cancel], 'Tab reaches Cancel and Merge and wraps');
    const back = [];
    for (let i = 0; i < 3; i++) { doc.fire(ev('Tab', { shiftKey: true })); back.push(doc.activeElement); }
    assert.deepEqual(back, [optTarget, apply, cancel], 'Shift-Tab walks back');
    assert.notEqual(doc.activeElement, drawerNode, 'focus never lands in the drawer behind');
    assert.ok(optFrom);
    doc.fire(ev('Escape'));
    await p;
  } finally {
    // A failed assertion must not leave the watch on the shared stack for
    // the tests after this one.
    drawerNode.unwatch();
    cleanup();
  }
});

// 1.9 Plan B Task 10: the sheet's keys come from the one focus stack
// (core/focus-layers.js). Was: "binds Tab in capture and Escape in bubble"
// (one capture listener of its own for Tab, one bubble listener for Escape and
// the arrows, and a capture-phase Escape left alone so the global ladder could
// stand down first). Now: the stack's one capture listener, live only while
// the sheet is up, consumes Escape before any other handler sees it, so the
// ladder never meets it (the F1 repro above is the behaviour contract).
test('critic N2: the sheet keys through the one focus stack: one capture listener while open, Escape consumed there, none left on close', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  fakeApi([]);
  const p = open(T);
  await flush();
  assert.equal(doc.kd.filter((x) => x.cap).length, 1, 'one capture listener (the stack)');
  assert.equal(doc.kd.filter((x) => !x.cap).length, 0, 'no private bubble listener');
  let stopped = false;
  const early = { key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() { stopped = true; } };
  for (const x of doc.kd.filter((y) => y.cap)) x.f(early);
  assert.equal(stopped, true, 'Escape is consumed by the stack: no later handler sees it');
  assert.equal(await p, null, 'and it closed the sheet');
  assert.equal(doc.kd.length, 0, 'the listener is gone with the sheet');
  cleanup();
});

test('critic N3: stale counts are re-run on choose; a stale-preview refusal keeps the sheet open, re-counts and applies the NEW planKey only', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  const log = [];
  fakeApi(log);
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    let planKey = 'aaaaaaaa11111111';
    window.api.v2.tools.previewMerge = async (p) => {
      log.push(['previewMerge', p]);
      return p.keepTarget
        ? { ok: true, from: { id: 'f', name: 'A' }, to: { id: 't', name: 'B' }, summary: { posts: 4, duplicatesDropped: 2, readingsSetAside: 1, correctionsSetAside: 1 }, planKey }
        : { ok: false, code: 'collision', canKeepTarget: true, conflicts: [] };
    };
    let calls = 0;
    window.api.v2.tools.mergeArtists = async (p) => {
      log.push(['mergeArtists', p]);
      calls += 1;
      return calls === 1 ? { ok: false, code: 'stale-preview', error: 'changed' } : { ok: true, undoToken: 'abcdef0123456789' };
    };
    const p = open(T, { apply: (pv) => T.applyMergePreview(pv) });
    await flush();
    const { backdrop, res, apply } = parts(doc);
    now += 60000; // the warm counts are a minute old
    click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
    assert.equal(log.filter((l) => l[0] === 'previewMerge').length, 2, 'aged counts are re-run on choose');
    assert.match(res.innerHTML, /Updating/, 'old counts stay visible while updating');
    await flush();
    assert.equal(apply.disabled, false);
    planKey = 'bbbbbbbb22222222'; // the data changes under the owner
    click(backdrop, 'ah-keep-apply');
    assert.match(res.innerHTML, /Merging/);
    await flush();
    assert.equal(backdrop.classList.contains('is-out'), false, 'sheet stays open after a stale refusal');
    assert.match(res.innerHTML, /numbers changed/);
    assert.equal(log.filter((l) => l[0] === 'mergeArtists').length, 1);
    assert.equal(apply.disabled, false, 're-counted');
    click(backdrop, 'ah-keep-apply');
    const out = await p;
    const sent = log.filter((l) => l[0] === 'mergeArtists').map((l) => l[1]);
    assert.equal(sent[0].planKey, 'aaaaaaaa11111111');
    assert.equal(sent[1].planKey, 'bbbbbbbb22222222', 'the second apply carries only the new plan');
    assert.equal(sent[1].keepTarget, true);
    assert.equal(out.applied.ok, true);
  } finally { Date.now = realNow; cleanup(); }
});

test('critic N4: a role flip while the sheet is open toasts instead of failing silently', async () => {
  const A = await import('../renderer/social/overlays/artist-window-actions.js');
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  const doc = stubDom();
  const log = [];
  fakeApi(log);
  const state = { artistDrawer: { accountId: 'f', mode: 'edit', existing: { name: 'A' }, toolArtists: [{ id: 't', name: 'B' }] }, workspace: { artists: [] }, activeArtistId: 'f' };
  A.installArtistWindowActions({ state, render() {}, refreshWorkspace: async () => {} });
  const run = A.artistWindowActions['ah-merge-artist']({ dataset: { toId: 't' } }, null, 'click');
  await flush(60);
  const b = parts(doc).backdrop;
  click(b, 'ah-keep-choose', { 'data-choice': 'target' });
  state.editionRole = 'reader';
  click(b, 'ah-keep-apply');
  await run;
  assert.equal(log.some((l) => l[0] === 'mergeArtists'), false);
  assert.deepEqual(toasts.map((t) => t.kind), ['info']);
  assert.match(toasts[0].text, /read-only now/);
  delete globalThis.__SA_TOAST_SPY__;
  cleanup();
});

// N6/N7/N8: while "Merging…" shows, the sheet is frozen on every input path.
async function openMergingSheet(T, doc, log) {
  fakeApi(log);
  let release;
  const gate = new Promise((r) => { release = r; });
  window.api.v2.tools.mergeArtists = async (p) => { log.push(['mergeArtists', p]); await gate; return { ok: true, undoToken: 'abcdef0123456789' }; };
  const p = open(T, { apply: (pv) => T.applyMergePreview(pv) });
  await flush();
  const parts0 = parts(doc);
  click(parts0.backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
  click(parts0.backdrop, 'ah-keep-apply');
  return { p, release, ...parts0 };
}

test('critic N6/N7: every input path is inert while Merging; the write then completes and resolves applied', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  const log = [];
  const { p, release, backdrop, res, optFrom, optTarget, cancel, apply } = await openMergingSheet(T, doc, log);
  assert.match(res.innerHTML, /Merging/);
  let settled = false;
  p.then(() => { settled = true; });
  // Backdrop click (target === backdrop) must not cancel.
  backdrop.listeners.click({ target: backdrop });
  // Option click must not flip the choice.
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'from' });
  click(backdrop, 'ah-keep-cancel');
  click(backdrop, 'ah-keep-apply');
  for (const k of ['Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab']) doc.fire(ev(k));
  await flush();
  assert.equal(settled, false, 'the sheet is still open');
  assert.equal(optTarget.getAttribute('aria-checked'), 'true');
  assert.equal(optFrom.getAttribute('aria-checked'), 'false');
  assert.equal(optFrom.disabled && optTarget.disabled, true, 'options disabled while writing');
  assert.equal(cancel.disabled, true);
  assert.equal(apply.disabled, true);
  assert.match(res.innerHTML, /Merging/, 'status still tells the truth');
  assert.equal(log.filter((l) => l[0] === 'mergeArtists').length, 1, 'one write only');
  release();
  const out = await p;
  assert.equal(out.applied.ok, true);
  assert.equal(log.find((l) => l[0] === 'mergeArtists')[1].keepTarget, true);
  cleanup();
});

test('critic N6 action level: a backdrop click mid-merge cannot skip the Undo toast', async () => {
  const A = await import('../renderer/social/overlays/artist-window-actions.js');
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  const log = [];
  fakeApi(log);
  let release;
  const gate = new Promise((r) => { release = r; });
  window.api.v2.tools.mergeArtists = async (p) => { log.push(['mergeArtists', p]); await gate; return { ok: true, undoToken: 'abcdef0123456789' }; };
  const state = { artistDrawer: { accountId: 'f', mode: 'edit', existing: { name: 'A' }, toolArtists: [{ id: 't', name: 'B' }] }, workspace: { artists: [] }, activeArtistId: 'f' };
  A.installArtistWindowActions({ state, render() {}, refreshWorkspace: async () => {} });
  const run = A.artistWindowActions['ah-merge-artist']({ dataset: { toId: 't' } }, null, 'click');
  await flush(60);
  const b = parts(doc).backdrop;
  click(b, 'ah-keep-choose', { 'data-choice': 'target' });
  click(b, 'ah-keep-apply');
  b.listeners.click({ target: b });
  release();
  await run;
  assert.equal(log.filter((l) => l[0] === 'mergeArtists').length, 1);
  assert.ok(toasts.length >= 1, 'the owner is told, with Undo');
  assert.equal(state.activeArtistId, 't', 'the owner lands on the merged artist');
  assert.ok(T);
  delete globalThis.__SA_TOAST_SPY__;
  cleanup();
});

test('critic N8: the "numbers changed" notice clears when the owner leaves the option and returns', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  const log = [];
  fakeApi(log);
  let calls = 0;
  window.api.v2.tools.mergeArtists = async (p) => { log.push(['mergeArtists', p]); calls += 1; return { ok: false, code: 'stale-preview', error: 'changed' }; };
  const p = open(T, { apply: (pv) => T.applyMergePreview(pv) });
  await flush();
  const { backdrop, res } = parts(doc);
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
  click(backdrop, 'ah-keep-apply');
  await flush();
  assert.match(res.innerHTML, /numbers changed/);
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'from' });
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
  await flush();
  assert.doesNotMatch(res.innerHTML, /numbers changed/);
  assert.equal(calls, 1);
  click(backdrop, 'ah-keep-cancel');
  assert.equal(await p, null);
  cleanup();
});

// FU-MERGE rev 1 (critic CR1-4): the sheet shows the labels the refusal
// carries, not its own fallbacks — distinct labels prove the hand-off.
test('sheet: the two options show the refusal\'s own labels, and name the corrections the keep choice sets aside', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  fakeApi([]);
  const p = open(T, { refusal: { ...REFUSAL, keepTargetLabel: 'KEEP-<LABEL>', leaveBothLabel: 'LEAVE-LABEL', keepTargetCorrections: [{ platformKey: 'instagram', metric: 'followers', day: '2026-09-11' }] } });
  await flush();
  const { backdrop, optFrom, optTarget, res } = parts(doc);
  assert.equal(optTarget.children[0].innerHTML, 'KEEP-&lt;LABEL&gt;', 'escaped once, from the refusal');
  assert.equal(optFrom.children[0].innerHTML, 'LEAVE-LABEL');
  assert.match(optTarget.children[1].innerHTML, /readings for those days and its correction for instagram followers on Sep 11 are set aside\. Undo brings them back\./);
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
  // 1 reading + 1 correction set aside: the correction is its own line, never "identical".
  assert.match(res.innerHTML, /1 correction of A’s is set aside; B’s stay\./);
  assert.doesNotMatch(res.innerHTML, /identical/);
  click(backdrop, 'ah-keep-cancel');
  assert.equal(await p, null);
  cleanup();
});

// critic CR1-5: a reader Mac hides Merge (html[data-owner-data=read]), so Tab never lands on it.
test('sheet: in reader mode Tab skips the hidden Merge button', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const doc = stubDom();
  doc.documentElement = { getAttribute: (k) => (k === 'data-owner-data' ? 'read' : null) };
  fakeApi([]);
  const p = open(T);
  await flush();
  const { backdrop, optTarget, cancel, apply } = parts(doc);
  click(backdrop, 'ah-keep-choose', { 'data-choice': 'target' });
  optTarget.focus();
  assert.equal(apply.disabled, false);
  doc.fire(ev('Tab')); assert.equal(doc.activeElement, cancel);
  doc.fire(ev('Tab')); assert.equal(doc.activeElement, optTarget, 'Merge is hidden for readers: the ring skips it');
  doc.fire(ev('Escape'));
  assert.equal(await p, null);
  cleanup();
});
