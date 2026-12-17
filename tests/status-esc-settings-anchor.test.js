'use strict';

// 2026-10-01 (owner: "fix the esc and schedule link too"):
//   1. Escape steps back one layer on every Status sheet and confirm, and
//      hands focus back to the control that opened it (statusEscape + the
//      Status rung of app.js's one Escape ladder).
//   2. A Settings deep link can name one block (data-anchor): the Status
//      schedule links land ON the Schedule block (core/settings-anchor.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', rel), 'utf8');

let H; let SA;
test.before(async () => {
  H = await import(url('screens/status/handlers.js'));
  SA = await import(url('core/settings-anchor.js'));
});

// ── 1. Escape ───────────────────────────────────────────────────────────────

test('Esc: nothing open on Status → not consumed', () => {
  assert.equal(H.statusEscape({ statusData: { raw: {} }, statusTools: { scan: null } }), null);
  assert.equal(H.statusEscape(null), null);
});

test('Esc: Storage sheet closes, focus returns to "Clean up…"; its confirm steps back first', () => {
  const s = { statusTools: { scan: { ok: true }, sheet: { kind: 'storage', confirm: true, selected: ['logs'] } } };
  let r = H.statusEscape(s);
  assert.equal(r.focus, '[data-action="status-storage-confirm"]');
  assert.equal(s.statusTools.sheet.confirm, false, 'the confirm closed, the sheet stays');
  assert.deepEqual(s.statusTools.sheet.selected, ['logs'], 'the picks survive');
  r = H.statusEscape(s);
  assert.equal(r.focus, '[data-action="status-storage-open"]');
  assert.equal(s.statusTools.sheet, null);
  assert.deepEqual(s.statusTools.scan, { ok: true }, 'the measurement is kept');
});

test('Esc: Diagnostics sheet closes, focus returns to "Export…"', () => {
  const s = { statusTools: { sheet: { kind: 'diag' } } };
  assert.equal(H.statusEscape(s).focus, '[data-action="status-diag-open"]');
  assert.equal(s.statusTools.sheet, null);
});

test('Esc: swallowed (and nothing closes) while a cleanup or a save runs', () => {
  const run = { statusTools: { sheet: { kind: 'storage', running: true, confirm: true } } };
  assert.deepEqual(H.statusEscape(run), { focus: null });
  assert.equal(run.statusTools.sheet.confirm, true);
  const save = { statusTools: { sheet: { kind: 'diag', saving: true } } };
  assert.deepEqual(H.statusEscape(save), { focus: null });
  assert.ok(save.statusTools.sheet);
});

test('Esc: Backups confirm → back to the list (focus on that copy\'s Restore…), then the sheet closes to its opener', () => {
  const s = { statusData: { raw: {}, sheet: { open: true, confirm: 'backup-2026.zip', opener: '[data-action="status-backups-open"][data-key="backup"]' } } };
  let r = H.statusEscape(s);
  assert.match(r.focus, /^\[data-action="status-backups-pick"\]\[data-name="backup-2026\.zip"\]$|^\[data-action="status-backups-pick"\]\[data-name="backup-2026\\\.zip"\]$/);
  assert.equal(s.statusData.sheet.confirm, null);
  assert.equal(s.statusData.sheet.open, true);
  r = H.statusEscape(s);
  assert.equal(r.focus, '[data-action="status-backups-open"][data-key="backup"]');
  assert.equal(s.statusData.sheet, null);
  assert.deepEqual(s.statusData.raw, {}, 'the status read is untouched');
});

test('Esc: a hostile copy name cannot break out of the focus selector', () => {
  const s = { statusData: { sheet: { open: true, confirm: 'a"]b\\' } } };
  const sel = H.statusEscape(s).focus;
  assert.ok(!sel.includes('a"]'), sel);
});

test('Esc: never during a restore or after it (the app is relaunching)', () => {
  for (const flag of ['restoring', 'done']) {
    const s = { statusData: { sheet: { open: true, confirm: 'x', [flag]: true } } };
    assert.deepEqual(H.statusEscape(s), { focus: null });
    assert.equal(s.statusData.sheet.open, true);
  }
});

test('Esc: a Team sync question closes and focus returns to the button that asked', () => {
  const hold = { statusData: { syncConfirm: 'hold' } };
  assert.equal(H.statusEscape(hold).focus, '[data-action="status-sync-release"]');
  assert.equal(hold.statusData.syncConfirm, null);
  const reset = { statusData: { syncConfirm: 'reset:org' } };
  assert.equal(H.statusEscape(reset).focus, '[data-action="status-sync-reset"][data-partition="org"]');
  const busy = { statusData: { syncConfirm: 'hold', syncBusy: 'hold' } };
  assert.deepEqual(H.statusEscape(busy), { focus: null });
  assert.equal(busy.statusData.syncConfirm, 'hold');
});

test('Esc: the Backups sheet remembers which door opened it', async () => {
  const ctx = { statusData: { raw: {} }, _render() {} };
  const p = H.actions['status-backups-open']({ dataset: { key: 'backup' } }, ctx, 'click');
  assert.equal(ctx.statusData.sheet.opener, '[data-action="status-backups-open"][data-key="backup"]');
  await p.catch(() => {});
  const ctx2 = { statusData: { raw: {} }, _render() {} };
  const p2 = H.actions['status-backups-open']({ dataset: { key: 'x"]' } }, ctx2, 'click');
  assert.equal(ctx2.statusData.sheet.opener, '', 'an odd key is never put in a selector');
  await p2.catch(() => {});
});

test('Esc: app.js has one Status rung in its Escape ladder, guarded to the Status route', () => {
  const app = read('app.js');
  assert.match(app, /import \{ statusEscape \} from '\.\/screens\/status\/handlers\.js';/);
  const rung = app.match(/if \(event\.key === 'Escape' && state\.route === 'status'\) \{[\s\S]*?\n {4}\}\n/);
  assert.ok(rung, 'the rung exists');
  assert.match(rung[0], /statusEscape\(state\)/);
  assert.match(rung[0], /_keyboardRender\(\)/, 'TYPE-01: an Escape-close stamps a dispatch');
  assert.match(rung[0], /_refocusAfterEscape\(_st\.focus\)/);
  assert.equal(app.split("state.route === 'status')").length, 2, 'exactly one rung');
});

// ── 2. Settings deep link ───────────────────────────────────────────────────

test('anchor ids: lowercase id characters only', () => {
  assert.ok(SA.isSettingsAnchor('cn-schedule'));
  for (const bad of ['', 'CN', 'a b', 'a"]', '1x', null, 7, 'x'.repeat(65)]) assert.equal(SA.isSettingsAnchor(bad), false, String(bad));
});

test('settingsLinkAttrs: the one reusable deep-link shape; bad values are dropped', () => {
  assert.equal(SA.settingsLinkAttrs({ section: 'connections-keys', anchor: 'cn-schedule' }),
    ' data-action="open-artist-at" data-route="settings" data-section="connections-keys" data-anchor="cn-schedule"');
  assert.equal(SA.settingsLinkAttrs({ section: 'x"><img', anchor: '"' }), ' data-action="open-artist-at" data-route="settings"');
});

function fakeEl({ controls = 1 } = {}) {
  const cls = new Set();
  const focused = [];
  const ctl = { tag: 'button', focus(o) { focused.push(['ctl', o]); }, matches: () => true, getAttribute: () => null };
  const h2 = { tag: 'h2', attrs: {}, focus(o) { focused.push(['h2', o]); }, matches: () => false, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, setAttribute(k, v) { this.attrs[k] = v; } };
  const scrolled = [];
  return {
    focused, scrolled, cls, h2,
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
    scrollIntoView(o) { scrolled.push(o); },
    querySelector(sel) { return sel.startsWith('button') ? (controls ? ctl : null) : (sel === 'h2, h3' ? h2 : null); },
  };
}
const fakeDoc = (map) => ({ querySelector: (sel) => map[sel] || null });
const fakeWin = (reduced) => ({
  matchMedia: () => ({ matches: reduced }),
  document: { documentElement: { getAttribute: () => null } },
  setTimeout: (fn) => { fakeWin.timers.push(fn); return 1; },
});
fakeWin.timers = [];

test('landOn: scrolls instantly (nothing for a later scrollTop write to cancel), highlights once, focuses the first control', () => {
  const el = fakeEl();
  SA.landOn(el, { win: fakeWin(false) });
  assert.deepEqual(el.scrolled[0], { block: 'start', behavior: 'auto' });
  assert.ok(el.cls.has(SA.LANDED_CLASS));
  assert.equal(el.focused[0][0], 'ctl');
  assert.deepEqual(el.focused[0][1], { preventScroll: true }, 'focus never fights the scroll');
  fakeWin.timers.splice(0).forEach((fn) => fn());
  assert.equal(el.cls.has(SA.LANDED_CLASS), false, 'the highlight is one beat');
  const r = fakeEl();
  SA.landOn(r, { win: fakeWin(true) });
  assert.equal(r.scrolled[0].behavior, 'auto');
  fakeWin.timers.length = 0;
});

// rev1 H1: a scrollTop write arriving after the landing (route scroll memory,
// a same-route restore) must not leave the block off-screen.
function holdDoc(map) {
  const listeners = {};
  return {
    body: { tag: 'body' },
    activeElement: null,
    querySelector: (sel) => map[sel] || null,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
    fire(type) { (listeners[type] || []).slice().forEach((fn) => fn()); },
    listeners,
  };
}

function holdWin() {
  const win = {
    timers: [], frames: [],
    setTimeout: (fn, ms) => { win.timers.push({ fn, ms }); return win.timers.length; },
    clearTimeout() {},
    requestAnimationFrame: (fn) => { win.frames.push(fn); return win.frames.length; },
    runFrames() { while (win.frames.length) win.frames.shift()(); },
  };
  return win;
}

test('hold: a later scroll write is undone — the block is put back under the chrome (and focus back into it)', () => {
  SA.clearSettingsAnchor();
  const win = holdWin();
  const block = fakeEl();
  const doc = holdDoc({ '[data-panel="cn-schedule"]': block });
  const t0 = 5_000_000;
  SA.landOn(block, { win, doc, anchor: 'cn-schedule', now: t0 });
  assert.equal(SA.heldSettingsAnchor(), 'cn-schedule');
  assert.equal(block.scrolled.length, 1);
  // Settings repaints (a new node) and a restore writes scrollTop = 0; focus fell to <body>.
  const repainted = fakeEl();
  const doc2map = { '[data-panel="cn-schedule"]': repainted };
  doc.querySelector = (sel) => doc2map[sel] || null;
  doc.activeElement = doc.body;
  assert.equal(SA.reassertLanding({ now: t0 + 300 }), true);
  assert.deepEqual(repainted.scrolled[0], { block: 'start', behavior: 'auto' }, 'scrolled back, instantly');
  assert.equal(repainted.focused[0][0], 'ctl', 'focus is put back in the block');
  // The route-change heading focus of a late replay is taken back too.
  doc.activeElement = { tag: 'h1', matches: (sel) => sel.includes('h1') };
  SA.reassertLanding({ now: t0 + 350 });
  assert.equal(repainted.focused.length, 2);
  // Focus somewhere real (a field, a sheet): the hold never steals it.
  doc.activeElement = { tag: 'input', matches: () => false };
  SA.reassertLanding({ now: t0 + 400 });
  assert.equal(repainted.focused.length, 2);
  // The checkpoints re-apply on their own, with no commit to prompt them.
  const before = repainted.scrolled.length;
  const checks = win.timers.filter((x) => SA.HOLD_CHECKS_MS.includes(x.ms));
  assert.equal(checks.length, SA.HOLD_CHECKS_MS.length);
  checks[0].fn();
  assert.equal(repainted.scrolled.length, before + 1);
  // Past HOLD_MS (and with no frame check outstanding) the hold lets go.
  win.runFrames();
  assert.equal(SA.reassertLanding({ now: t0 + SA.HOLD_MS + 1 }), false);
  assert.equal(SA.heldSettingsAnchor(), null);
  assert.equal((doc.listeners.wheel || []).length, 0, 'its listeners are removed');
});

test('hold: app.js\'s two-frame replay that arrives LATE (after HOLD_MS) is still undone', () => {
  SA.clearSettingsAnchor();
  const win = holdWin();
  const block = fakeEl();
  const doc = holdDoc({ '[data-panel="cn-schedule"]': block });
  SA.landOn(block, { win, doc, anchor: 'cn-schedule', now: 1 });
  // Frames are throttled: every clock checkpoint runs first.
  for (const x of win.timers.filter((t) => SA.HOLD_CHECKS_MS.includes(t.ms))) x.fn();
  assert.equal(SA.heldSettingsAnchor(), 'cn-schedule', 'still held: its frame check has not run');
  // Then the replay writes scrollTop = 0 and focuses the page heading …
  doc.activeElement = { tag: 'h1', matches: (sel) => sel.includes('h1') };
  const n = block.scrolled.length;
  win.runFrames(); // … and the frame check after it puts the landing back.
  assert.equal(block.scrolled.length, n + 1);
  assert.equal(block.focused.at(-1)[0], 'ctl');
  assert.equal(SA.heldSettingsAnchor(), null, 'then the hold ends');
  // A hard cap: the hold never outlives HOLD_MAX_MS.
  SA.landOn(fakeEl(), { win, doc, anchor: 'cn-schedule', now: 1 });
  win.timers.findLast((t) => t.ms === SA.HOLD_MAX_MS).fn();
  assert.equal(SA.heldSettingsAnchor(), null);
  SA.clearSettingsAnchor();
});

test('hold: the owner\'s own scroll, click or key ends it at once', () => {
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    SA.clearSettingsAnchor();
    const win = { setTimeout: () => 0, clearTimeout() {} };
    const block = fakeEl();
    const doc = holdDoc({ '[data-panel="cn-schedule"]': block });
    SA.landOn(block, { win, doc, anchor: 'cn-schedule', now: 1 });
    doc.fire(type);
    assert.equal(SA.heldSettingsAnchor(), null, type);
    assert.equal(SA.reassertLanding({ now: 2 }), false, type);
    assert.equal(block.scrolled.length, 1, `${type}: never scrolled again`);
  }
  SA.clearSettingsAnchor();
});

test('hold: the commit hook re-checks a held landing after app.js\'s two-frame restore', () => {
  const src = read('core/settings-anchor.js');
  assert.match(src, /else if \(_hold\) _afterRestore\(_hold\);/);
  assert.match(src, /if \(raf\) raf\(\(\) => raf\(done\)\);/);
  assert.doesNotMatch(src, /behavior: 'smooth'/, 'no smooth scroll to be cancelled');
});

test('landOn: a block with no control focuses its heading (made focusable, never a tab stop)', () => {
  const el = fakeEl({ controls: 0 });
  SA.landOn(el, { win: fakeWin(false) });
  assert.equal(el.focused[0][0], 'h2');
  assert.equal(el.h2.attrs.tabindex, '-1');
});

test('tryLandPending: waits for the block, lands once (control or not), expires quietly', () => {
  SA.clearSettingsAnchor();
  const t0 = 1_000_000;
  assert.equal(SA.requestSettingsAnchor('bad id', { now: t0, subscribe: false }), false);
  assert.equal(SA.requestSettingsAnchor('cn-schedule', { now: t0, subscribe: false }), true);
  assert.equal(SA.pendingSettingsAnchor(), 'cn-schedule');
  // Not drawn yet.
  assert.equal(SA.tryLandPending({ doc: fakeDoc({}), win: fakeWin(false), now: t0 + 10 }), false);
  // A block with no control (this Mac does not run the schedule) still lands.
  const plain = fakeEl({ controls: 0 });
  assert.equal(SA.tryLandPending({ doc: fakeDoc({ '[data-panel="cn-schedule"]': plain }), win: fakeWin(false), now: t0 + 80 }), true);
  assert.equal(plain.focused[0][0], 'h2');
  assert.equal(SA.pendingSettingsAnchor(), null, 'one landing per link');
  assert.equal(SA.tryLandPending({ doc: fakeDoc({ '[data-panel="cn-schedule"]': fakeEl() }), now: t0 + 90 }), false);
  // Expired: dropped, nothing focused.
  SA.requestSettingsAnchor('cn-schedule', { now: t0, subscribe: false });
  const late = fakeEl();
  assert.equal(SA.tryLandPending({ doc: fakeDoc({ '[data-panel="cn-schedule"]': late }), now: t0 + SA.ANCHOR_WAIT_MS + 1 }), false);
  assert.equal(late.focused.length, 0);
  assert.equal(SA.pendingSettingsAnchor(), null);
  SA.clearSettingsAnchor();
  fakeWin.timers.length = 0;
});

test('scheduleLand: lands only after the commits settle (one focus, on the final block)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  SA.clearSettingsAnchor();
  SA.requestSettingsAnchor('cn-schedule', { subscribe: false });
  t.mock.timers.tick(SA.SETTLE_MS - 10);
  SA.scheduleLand(); // a commit arrived: the wait restarts
  t.mock.timers.tick(SA.SETTLE_MS - 10);
  assert.equal(SA.pendingSettingsAnchor(), 'cn-schedule', 'still settling');
  SA.clearSettingsAnchor();
  t.mock.timers.reset();
});

test('app.js: open-artist-at carries data-anchor and asks for the landing only on a real Settings section', () => {
  const app = read('app.js');
  assert.match(app, /anchor: target\.dataset\.anchor \|\| null,/);
  assert.match(app, /if \(section && landed === 'settings' && isSettingsSection\(section\)\) \{\s*state\.settingsSectionId = resolveSettingsSection\(section\);[\s\S]{0,140}if \(isSettingsAnchor\(anchor\)\) requestSettingsAnchor\(anchor\);/);
});

test('the Schedule block is the panel the anchor names', () => {
  const src = read('screens/settings/sections/collector.js');
  assert.ok((src.match(/id: 'cn-schedule'/g) || []).length >= 3, 'every Schedule panel variant carries the id');
  assert.match(read('screens/settings/row.js'), /attr\('data-panel', o\.id\)/);
});

test('Settings CSS: the landed beat is on tokens and stills under reduced motion', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '20-settings.css'), 'utf8');
  // rev1 M1: the title lands clear of the chrome's fade band, at full contrast.
  // Below the frost band AND #scrimtop's dim (--scrim-h), whichever is lower.
  assert.match(css, /\.sn-panel\[data-panel\] \{ scroll-margin-top: max\(var\(--scrim-h, 150px\), calc\(var\(--chrome-inset-top, 76px\) \+ var\(--space-5\)\)\); \}/);
  assert.match(css, /\.sn-panel\.is-landed > \.sn-plate \{ animation: sn-landed calc\(var\(--dur-chart\) \* 2\.5\) var\(--ease\) both; \}/);
  const rm = css.split('@media (prefers-reduced-motion: reduce)').slice(1).join('');
  assert.match(rm, /\.sn-panel\.is-landed > \.sn-plate \{ animation: none;/);
});

// ── rev1: focus INTO the sheets, the confirm answers, the shared link shape ──

test('Status sheets keep the shared dialog floor: focus moves in on open, Tab stays in', () => {
  const src = read('screens/status/handlers.js');
  assert.match(src, /import \{ installDialogFocusTrap, focusFirstIn \} from '\.\.\/\.\.\/components\/dialog-focus\.js';/);
  assert.match(src, /installDialogFocusTrap\('\.sta-sheet'\);/);
  for (const open of ['status-backups-open', 'status-storage-open', 'status-diag-open']) {
    const body = src.split(`'${open}': async`)[1].split(/\n {2}'/)[0];
    assert.match(body, /focusFirstIn\(SHEET\);/, open);
  }
  // rev1 M2 (live): app.js's same-route restore re-focuses the opener after
  // that one-frame focusFirstIn, so the render pass itself asserts the sheet's
  // focus (next to the Activity / Journal rule), on every replay.
  const app = read('app.js');
  assert.match(app, /import \{ focusFirstIn, focusablesIn \} from '\.\/components\/dialog-focus\.js';/);
  const rule = app.split("Status's Backups / Storage / Diagnostics sheet (2026-10-01")[1];
  assert.ok(rule, 'the Status sheet rule sits in the overlay focus block');
  const head = rule.split('} catch (_) { /* overlay focus')[0];
  assert.match(head, /state\.route === 'status' \? document\.querySelector\('\.sta-sheet\[role="dialog"\]'\) : null/);
  assert.match(head, /!\(active && typeof active\.closest === 'function' && active\.closest\('\.sta-sheet'\)\)/);
  assert.match(head, /focusablesIn\(sheet\)\[0\]/);
});

test('A confirm takes focus on its safe answer, and Cancel hands it back to the button that asked', () => {
  const src = read('screens/status/handlers.js');
  const body = (name) => src.split(`'${name}': `)[1].split(/\n {2}'/)[0];
  assert.match(body('status-storage-confirm'), /_focusAfterPaint\(`\$\{SHEET\} \[data-action="status-storage-cancel"\]`\)/);
  assert.match(body('status-storage-cancel'), /_focusAfterPaint\(`\$\{SHEET\} \[data-action="status-storage-confirm"\]`\)/);
  assert.match(body('status-backups-pick'), /_focusAfterPaint\(`\$\{SHEET\} \[data-action="status-backups-cancel"\]`\)/);
  assert.match(body('status-backups-cancel'), /status-backups-pick"\]\[data-name="\$\{_attr\(asked\)\}"\]/);
  assert.match(body('status-sync-release'), /_focusAfterPaint\('\[data-action="status-sync-cancel"\]'\)/);
  assert.match(body('status-sync-cancel'), /_focusAfterPaint\(_syncAskedBy\(asked\)\)/);
});

test('Both Status schedule links use the one reusable deep-link shape (settingsLinkAttrs)', async () => {
  const view = read('screens/status/view.js');
  assert.match(view, /import \{ settingsLinkAttrs \} from '\.\.\/\.\.\/core\/settings-anchor\.js';/);
  assert.match(view, /if \(route === 'settings'\) return settingsLinkAttrs\(\{ section: f\.section \|\| null, anchor: f\.anchor \|\| null \}\);/);
  assert.doesNotMatch(view, /data-anchor=/, 'nothing builds data-anchor by hand');
});

test('"Turn on…" is gated on this build running the schedule (rev1 L2; behaviour in status-screen.test.js)', () => {
  assert.match(read('adapters/status-adapter.js'), /label: scheduleRunsHere \? 'Turn on…' : 'Schedule settings…'/);
  assert.match(read('screens/status/index.js'), /scheduleRunsHere: automatedScrapingEnabledFrom\(state\),/);
});

// ── rev2 M1: a confirm's focused Cancel is never below the sheet's edge ─────

function fakeSheet({ top = 80, bottom = 720, scrollTop = 72 } = {}) {
  const sheet = { scrollTop, getBoundingClientRect: () => ({ top, bottom }) };
  // Content moves up as the sheet scrolls.
  const node = (cls, top0, bottom0, parent) => ({
    cls, parent,
    closest(sel) {
      for (let n = this; n; n = n.parent) {
        if (n === sheet && sel.includes('.sta-sheet')) return sheet;
        if (n.cls && sel.split(',').some((s) => s.trim() === '.' + n.cls)) return n;
      }
      return null;
    },
    getBoundingClientRect: () => ({ top: top0 - (sheet.scrollTop - scrollTop), bottom: bottom0 - (sheet.scrollTop - scrollTop) }),
  });
  return { sheet, node };
}

test('rev2 M1: revealInSheet scrolls the whole confirm (and its focused Cancel) inside the sheet\'s visible box', () => {
  // The 1280×800 case the critic measured: sheet box 80–720, Cancel at 737–769.
  const { sheet, node } = fakeSheet();
  const confirm = node('sta-confirm', 640, 785, sheet);
  const cancel = node(null, 737, 769, confirm);
  const top = H.revealInSheet(cancel);
  assert.ok(top > 72, 'the sheet scrolled down');
  const s = sheet.getBoundingClientRect();
  const c = cancel.getBoundingClientRect();
  const b = confirm.getBoundingClientRect();
  assert.ok(c.top >= s.top && c.bottom <= s.bottom, `Cancel ${c.top}–${c.bottom} inside ${s.top}–${s.bottom}`);
  assert.ok(b.bottom <= s.bottom - H.SHEET_REVEAL_PAD + 0.5, 'the whole confirm block (its warning and both buttons) is in view');
});

test('rev2 M1: revealInSheet leaves an in-view control alone, and never scrolls outside a sheet', () => {
  const { sheet, node } = fakeSheet({ scrollTop: 0 });
  const confirm = node('sta-confirm', 300, 420, sheet);
  const cancel = node(null, 380, 412, confirm);
  assert.equal(H.revealInSheet(cancel), null);
  assert.equal(sheet.scrollTop, 0);
  const loose = { closest: () => null, getBoundingClientRect: () => ({ top: 2000, bottom: 2040 }) };
  assert.equal(H.revealInSheet(loose), null);
  assert.equal(H.revealInSheet(null), null);
});

test('rev2 M1: a confirm taller than the sheet keeps the focused Cancel visible', () => {
  const { sheet, node } = fakeSheet({ top: 80, bottom: 400, scrollTop: 0 });
  const confirm = node('sta-confirm', 200, 900, sheet);
  const cancel = node(null, 850, 882, confirm);
  H.revealInSheet(cancel);
  const s = sheet.getBoundingClientRect();
  const c = cancel.getBoundingClientRect();
  assert.ok(c.top >= s.top && c.bottom <= s.bottom, `Cancel ${c.top}–${c.bottom} inside ${s.top}–${s.bottom}`);
});

test('rev2 M1: every confirm focus goes through the reveal (focus without preventScroll surprises nobody)', () => {
  const src = read('screens/status/handlers.js');
  const fn = src.slice(src.indexOf('function _focusAfterPaint'), src.indexOf('function _focusAfterPaint') + 1400);
  assert.match(fn, /revealInSheet\(el\)/);
  // …and again after app.js's two-frame data-scroll-preserve replay.
  assert.match(fn, /apply\(\); requestAnimationFrame\(again\)/);
  assert.match(fn, /revealInSheet\(a\)/);
});

test('rev2 L1: the first commit that draws the block scrolls it under the chrome at once (no frame at the top); focus and highlight still wait', () => {
  SA.clearSettingsAnchor();
  const t0 = 2_000_000;
  SA.requestSettingsAnchor('cn-schedule', { now: t0, subscribe: false });
  assert.equal(SA.prepositionPending({ doc: fakeDoc({}), win: null, now: t0 + 5 }), false, 'not drawn yet');
  const el = fakeEl();
  const frames = [];
  const win = { requestAnimationFrame: (fn) => frames.push(fn) };
  assert.equal(SA.prepositionPending({ doc: fakeDoc({ '[data-panel="cn-schedule"]': el }), win, now: t0 + 20 }), true);
  assert.equal(el.scrolled.length, 1);
  assert.equal(el.scrolled[0].behavior, 'auto', 'instant');
  assert.equal(el.focused.length, 0, 'no focus before the block settles');
  assert.equal(el.cls.has(SA.LANDED_CLASS), false, 'no highlight before the block settles');
  assert.equal(SA.pendingSettingsAnchor(), 'cn-schedule', 'the landing is still pending');
  // After app.js's two-frame replay the block is put back again.
  frames.shift()(); frames.shift()();
  assert.equal(el.scrolled.length, 2);
  // Expired: nothing moves.
  assert.equal(SA.prepositionPending({ doc: fakeDoc({ '[data-panel="cn-schedule"]': el }), win: null, now: t0 + SA.ANCHOR_WAIT_MS + 1 }), false);
  SA.clearSettingsAnchor();
});
