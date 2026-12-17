'use strict';
// 1.7 U5 Calendar: the U5 round-2 critic's repros (R2-F1..F5), pinned.
//   R2-F1  an open popover never pulls focus back from the ⌘K palette / Help,
//          and the Calendar's single-letter keys stay quiet under a foreign modal
//   R2-F2  a week strip with no capture yet shows the last known value, quietly
//   R2-F3  a handle shown for 2+ accounts is never cut (title + wraps)
//   R2-F4  the day list's release-window row has a visible lane swatch
//   R2-F5  "< 0.1%" carries its sign
// No jsdom here: a small fake DOM covers the focus pass.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const A = () => import(url('adapters/event-calendar-adapter.js'));
const FIT = () => import(url('screens/event-calendar/fit.js'));

// ── fake DOM with ancestry, so closest() answers like a browser ─────────────
const body = { tagName: 'BODY', nodeType: 1, isConnected: true, closest: () => null };
globalThis.document = globalThis.document || { body, activeElement: body, querySelector: () => null };
globalThis.document.body = globalThis.document.body || body;
function node(name, { matches = [], parent = null } = {}) {
  const n = {
    name, nodeType: 1, isConnected: true, dataset: {}, hidden: false, offsetParent: {}, tabIndex: -1, parent,
    focus() { globalThis.document.activeElement = this; },
    closest(sel) {
      for (let x = this; x; x = x.parent) if (sel.split(',').some((s) => x._m.includes(s.trim()))) return x;
      return null;
    },
  };
  n._m = matches;
  return n;
}

test('R2-F1: focus moving to the palette input frees the popover; later passes leave it there', async () => {
  const { focusPass, isForeignFocus } = await FIT();
  focusPass({ querySelector: () => null, querySelectorAll: () => [] }); // reset
  const page = node('page', { matches: ['.cal-page'] });
  const main = node('main', { matches: ['.cal-main'], parent: page });
  const pop = node('pop', { matches: ['.cal-main .cal-pop', '.cal-pop'], parent: main });
  pop.dataset = { popFor: 'event', popId: 'e9' };
  const open = node('open', { parent: pop });
  open.dataset = { action: 'event-open', id: 'e9' };
  pop.contains = (x) => x === pop || x === open;
  pop.querySelector = (sel) => (sel === '.pop-f .btn.primary' ? open : null);
  pop.querySelectorAll = () => [open];
  const root = { querySelector: (sel) => (sel === '.cal-main .cal-pop' ? pop : null), querySelectorAll: () => [] };

  globalThis.document.activeElement = body;
  focusPass(root);
  assert.equal(globalThis.document.activeElement, open, 'popover takes focus first');

  // ⌘K: the palette (outside .cal-page, role=dialog aria-modal) focuses its input.
  const pal = node('pal', { matches: ['[role="dialog"]:not(.cal-pop)', '[aria-modal="true"]'] });
  const input = node('pal-search-input', { parent: pal });
  assert.equal(isForeignFocus(input), true);
  globalThis.document.activeElement = input;
  focusPass(root); // the commit that drew the palette
  assert.equal(globalThis.document.activeElement, input, 'the palette keeps focus');
  focusPass(root); // a later commit (typing re-renders the palette)
  assert.equal(globalThis.document.activeElement, input);

  // Esc closes the palette; the shell's restore lands on another popover control
  // (its selector matches Edit before Open): the next pass resumes on Open.
  const edit = node('edit', { parent: pop });
  edit.dataset = { action: 'event-open', id: 'e9', edit: '1' };
  pop.contains = (x) => x === pop || x === open || x === edit;
  pop.querySelectorAll = () => [edit, open];
  globalThis.document.activeElement = edit;
  focusPass(root);
  assert.equal(globalThis.document.activeElement, open, 'focus comes back to the control the user had');

  // Inside the Calendar: the popover, the chip and <body> are not foreign.
  assert.equal(isForeignFocus(open), false);
  assert.equal(isForeignFocus(node('chip', { parent: main })), false);
  assert.equal(isForeignFocus(body), false);
  // Help modal inside nothing / a sheet with aria-modal: foreign.
  assert.equal(isForeignFocus(node('help', { matches: ['[aria-modal="true"]'] })), true);
  // A detached node (the commit removed it) is not foreign: focus may be restored.
  const gone = node('gone', { parent: main });
  gone.isConnected = false;
  assert.equal(isForeignFocus(gone), false);
});

test('R2-F1: a fresh popover after the palette closes keeps focus again', async () => {
  const { focusPass } = await FIT();
  const page = node('page', { matches: ['.cal-page'] });
  const main = node('main', { matches: ['.cal-main'], parent: page });
  const pop = node('pop2', { matches: ['.cal-main .cal-pop', '.cal-pop'], parent: main });
  pop.dataset = { popFor: 'event', popId: 'e10' };
  const open = node('open2', { parent: pop });
  pop.contains = (x) => x === pop || x === open;
  pop.querySelector = (sel) => (sel === '.pop-f .btn.primary' ? open : null);
  pop.querySelectorAll = () => [open];
  globalThis.document.activeElement = body;
  focusPass({ querySelector: (sel) => (sel === '.cal-main .cal-pop' ? pop : null), querySelectorAll: () => [] });
  assert.equal(globalThis.document.activeElement, open);
});

test('R2-F1: the Calendar key handler bails while a modal from elsewhere is open', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/event-calendar/fit.js'), 'utf8');
  const onKey = src.slice(src.indexOf('function _onKey'));
  const guard = onKey.indexOf('if (_modalAtKey || _foreignModal()) return;');
  // 1.9 Task 10 fix round 1 (A1): Esc in a popover is the focus stack's now
  // (calPopLayer), so the guard is pinned before T / W / M here, and the
  // popover's own stand-down is its layer's present().
  assert.ok(guard > 0 && guard < onKey.indexOf("ev.key === 't'"), 'foreign-modal guard runs before T / W / M');
  assert.match(src, /present: \(\) => !!_popRoot\(\) && !_foreignModal\(\)/, 'the popover layer stands down under a modal from elsewhere');
  // the snapshot is taken in the capture phase, before the app's Esc closes Help
  const is = src.slice(src.indexOf('export function inputStart'), src.indexOf('export function trapTab'));
  assert.match(is, /if \(ev\.type === 'keydown'\) _modalAtKey = !!_foreignModal\(\);/);
  // focusin into a foreign surface frees the popover before any pass is scheduled
  const fi = src.slice(src.indexOf('function _onFocusIn'), src.indexOf('export function inputStart'));
  assert.ok(fi.indexOf('isForeignFocus(t)') < fi.indexOf('_schedule()'));
});

function trend(points, extra = []) {
  return { metrics: { followers: { perPlatform: [{ platformKey: 'instagram', basePlatform: 'instagram', username: 'eliasthorne_official', points }, ...extra] } } };
}
const artist = { id: 'max', name: 'Elias Thorne', first: 'Elias', hue: 10 };

test('R2-F2: a week with no capture yet shows the newest value before it, quietly, no change', async () => {
  const a = await A();
  const wk = await import(url('screens/event-calendar/week.js'));
  const today = '2026-10-04'; // Sunday: the whole shown week is today + future
  const acct = a.followerAccounts(trend([{ date: '2026-09-20', value: 5301 }, { date: '2026-09-27', value: 5347 }]))[0];
  const vm = a.weekStripVM(acct, a.dailyValues(acct, '2026-10-04', '2026-10-10', today), { today });
  assert.deepEqual(vm.cells.map((c) => c.state), ['pending', 'future', 'future', 'future', 'future', 'future', 'future']);
  assert.equal(vm.value, null);
  assert.deepEqual(vm.lastKnown, { value: '5,347', day: 'Sep 27' });
  const html = wk.weekStrips({ main: [{ ...vm, artist }], all: [] });
  assert.match(html, /class="wa-lk" style="grid-column:2 \/ -1"><b>5,347<\/b><small>last captured Sep 27<\/small>/);
  assert.doesNotMatch(html, /wa-dot|since|>0</);
  // A week that has a capture shows no last-known line.
  const acct2 = a.followerAccounts(trend([{ date: '2026-10-05', value: 5350 }]))[0];
  const vm2 = a.weekStripVM(acct2, a.dailyValues(acct2, '2026-10-04', '2026-10-10', '2026-10-06'), { today: '2026-10-06' });
  assert.equal(vm2.lastKnown, null);
  assert.doesNotMatch(wk.weekStrips({ main: [{ ...vm2, artist }], all: [] }), /wa-lk/);
  // Nothing ever captured: no figure, never 0.
  const vm3 = a.weekStripVM(a.followerAccounts(trend([]))[0] || { points: [] }, a.dailyValues({ points: [] }, '2026-10-04', '2026-10-10', today), { today });
  assert.equal(vm3.lastKnown, null);
});

test('R2-F3: a shown handle is never cut: full title, wraps instead of an ellipsis', async () => {
  const a = await A();
  const wk = await import(url('screens/event-calendar/week.js'));
  const acct = a.followerAccounts(trend([{ date: '2026-10-01', value: 10 }]))[0];
  const vm = { ...a.weekStripVM(acct, a.dailyValues(acct, '2026-09-27', '2026-10-03', '2026-10-01'), { today: '2026-10-01' }), handle: '@eliasthorne_official', artist };
  const html = wk.weekStrips({ main: [vm], all: [] });
  assert.match(html, /<b class="is-handle" title="@eliasthorne_official">@eliasthorne_official<\/b>/);
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/23-calendar.css'), 'utf8');
  assert.match(css, /\.wa-lab b\.is-handle \{[^}]*white-space: normal;[^}]*text-overflow: clip;[^}]*overflow-wrap: break-word;/);
});

test('R2-F4: the release-window swatch in the day list is a tinted lane with an accent edge', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/23-calendar.css'), 'utf8');
  const rule = css.match(/\.dp-rel \{[^}]*\}/)[0];
  assert.match(rule, /color-mix\(in oklab, var\(--accent\) 24%, transparent\)/);
  assert.match(rule, /inset 3px 0 0 var\(--accent\)/);
});

test('R2-F5: under 0.1 % keeps its sign', async () => {
  const a = await A();
  const chip = { artist, day: '2026-10-03', layer: 'shows' };
  const down = a.popoverNumbersVM(trend([{ date: '2026-09-26', value: 5349 }, { date: '2026-09-28', value: 5347 }]), chip, { today: '2026-10-01' });
  assert.equal(down.pct, '−< 0.1%');
  const up = a.popoverNumbersVM(trend([{ date: '2026-09-26', value: 5347 }, { date: '2026-09-28', value: 5349 }]), chip, { today: '2026-10-01' });
  assert.equal(up.pct, '+< 0.1%');
});

test('R2-F1: with Help open, a shell restore that drags focus into the popover is handed back to Help', async () => {
  const { focusPass } = await FIT();
  focusPass({ querySelector: () => null, querySelectorAll: () => [] });
  const page = node('page', { matches: ['.cal-page'] });
  const main = node('main', { matches: ['.cal-main'], parent: page });
  const pop = node('pop3', { matches: ['.cal-main .cal-pop', '.cal-pop'], parent: main });
  pop.dataset = { popFor: 'event', popId: 'e11' };
  const open = node('open3', { parent: pop });
  const edit = node('edit3', { parent: pop });
  pop.contains = (x) => x === pop || x === open || x === edit;
  pop.querySelector = (sel) => (sel === '.pop-f .btn.primary' ? open : null);
  pop.querySelectorAll = () => [edit, open];
  const root = { querySelector: (sel) => (sel === '.cal-main .cal-pop' ? pop : null), querySelectorAll: () => [] };
  const help = node('hlp-modal', { matches: ['[role="dialog"]:not(.cal-pop)', '[aria-modal="true"]'] });
  const search = node('help-search', { parent: help });
  help.contains = (x) => x === help || x === search;
  const doc = globalThis.document;
  const prevQSA = doc.querySelectorAll;
  try {
    globalThis.document.activeElement = body;
    doc.querySelectorAll = () => [];
    focusPass(root);
    assert.equal(doc.activeElement, open);
    // Help opens and focuses its search; the app's restore then lands on Edit.
    doc.querySelectorAll = (sel) => (sel === '[aria-modal="true"]' ? [help] : []);
    doc.activeElement = search;
    focusPass(root);
    assert.equal(doc.activeElement, search);
    doc.activeElement = edit; // scroll-keeper restore
    focusPass(root);
    assert.equal(doc.activeElement, help, 'no _awayEl recorded by focusin here: the modal itself takes focus');
    // Help closes: focus returns to Open.
    doc.querySelectorAll = () => [];
    doc.activeElement = body;
    focusPass(root);
    assert.equal(doc.activeElement, open);
  } finally { doc.querySelectorAll = prevQSA; }
});
