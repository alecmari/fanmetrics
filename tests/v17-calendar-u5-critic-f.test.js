'use strict';
// 1.7 U5 Calendar: the U5 round-1 critic's repros (F1-F9), pinned.
//   F1  Return on a day opens the day list and focus lands on its first row
//   F2  an opened event popover takes focus (Open); Tab stays inside it
//   F3  the day list writes times in CT, then local time
//   F4  today's tick never sits on a window's name (adapter + fit pass)
//   F5  a change under 0.1 % reads "< 0.1%", never rounded up to 0.1 %
//   F6  captures paused before the window: the newest value, quiet, no change
//   F7  a keyboard Today focuses today's cell; a mouse click does not
//   F8  the sign-in-again banner's border is tinted with --warn
//   F9  today without a capture yet is 'pending', not "Not captured"
// No jsdom here: a small fake DOM covers the focus pass.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const A = () => import(url('adapters/event-calendar-adapter.js'));
const FIT = () => import(url('screens/event-calendar/fit.js'));
const TODAY = '2026-10-01';
const ARTISTS = [{ id: 'kit', name: 'Delia Marsh', enabledPlatforms: ['instagram'] }];

// ── fake DOM ────────────────────────────────────────────────────────────────
const body = { tagName: 'BODY' };
globalThis.document = globalThis.document || { body, activeElement: body, querySelector: () => null };
function el(name, { data = {}, cls = '' } = {}) {
  return {
    name, dataset: data, className: cls, hidden: false, offsetParent: {}, tabIndex: -1,
    focus() { globalThis.document.activeElement = this; },
    closest: () => null,
  };
}
function pop(kind, { id = '', day = '', rows = [], open = null, edit = null } = {}) {
  const kids = [...rows, edit, open].filter(Boolean);
  const p = el(`pop-${kind}`, { data: { popFor: kind, popId: id, forDay: day } });
  p.contains = (x) => x === p || kids.includes(x);
  p.querySelector = (sel) => (sel === '.pop-f .btn.primary' ? open : sel === '.dp-row, .pp-row' ? rows[0] || null : null);
  p.querySelectorAll = () => kids;
  return p;
}
function root({ popEl = null, today = null } = {}) {
  return {
    querySelector: (sel) => (sel === '.cal-main .cal-pop' ? popEl : sel === '.cal-cell.is-today' ? today : null),
    querySelectorAll: () => [],
  };
}

test('F1: a day list opened from the keyboard takes focus on its first row (not <body>)', async () => {
  const { focusPass } = await FIT();
  focusPass(root()); // no popover: resets
  const r1 = el('row1', { data: { action: 'cal-event', id: 'e1' } });
  const r2 = el('row2', { data: { action: 'cal-posts', day: '2026-10-12' } });
  globalThis.document.activeElement = body; // the repaint replaced the focused cell
  focusPass(root({ popEl: pop('day', { day: '2026-10-12', rows: [r1, r2] }) }));
  assert.equal(globalThis.document.activeElement, r1);
});

test('F2: an opened event popover takes focus on Open, and Tab cycles inside it', async () => {
  const { focusPass, trapTab, inputStart } = await FIT();
  focusPass(root());
  const chip = el('chip', { cls: 'ev-chip is-open' });
  globalThis.document.activeElement = chip; // Return on the chip leaves focus there
  const open = el('open', { data: { action: 'event-open', id: 'e9' } });
  const edit = el('edit', { data: { action: 'event-open', id: 'e9', edit: '1' } });
  const p = pop('event', { id: 'e9', open, edit });
  focusPass(root({ popEl: p }));
  assert.equal(globalThis.document.activeElement, open);
  // The app's same-route focus restore puts focus back on the opener chip:
  // the next pass (after that commit) brings it back to Open.
  globalThis.document.activeElement = chip;
  focusPass(root({ popEl: p }));
  assert.equal(globalThis.document.activeElement, open);
  // A repaint that drops focus to <body> also comes back inside.
  globalThis.document.activeElement = body;
  focusPass(root({ popEl: p }));
  assert.equal(globalThis.document.activeElement, open);
  // Tab from the last control wraps to the first; Shift+Tab from the first wraps to the last.
  let prevented = 0;
  trapTab({ target: open, shiftKey: false, preventDefault: () => { prevented += 1; } }, p);
  assert.equal(globalThis.document.activeElement, edit);
  // The user's choice (Edit) survives a restore that lands on another control.
  globalThis.document.activeElement = open;
  focusPass(root({ popEl: p }));
  assert.equal(globalThis.document.activeElement, edit);
  trapTab({ target: edit, shiftKey: true, preventDefault: () => { prevented += 1; } }, p);
  assert.equal(globalThis.document.activeElement, open);
  assert.equal(prevented, 2);
  // A click outside the popover frees focus: later passes leave it alone.
  inputStart({ type: 'pointerdown', target: { closest: () => null } });
  globalThis.document.activeElement = chip;
  focusPass(root({ popEl: p }));
  assert.equal(globalThis.document.activeElement, chip);
  // The popover roots are focusable fallbacks.
  const popover = await import(url('screens/event-calendar/popover.js'));
  const a = await A();
  const c = a.chipVM({ id: 'e9', groupId: 'e9', accountId: 'kit', type: 'show', title: 'Liberty Hall', source: 'manual', layer: 'main', allDay: false,
    startsAt: '2026-10-06T00:00:00Z', centralDay: '2026-10-05', central: { day: '2026-10-05', time: '19:00', timeLabel: '7:00 PM CDT' }, calendarLayer: 'shows' },
  { byId: a.artistIndex(ARTISTS), today: TODAY });
  assert.match(popover.eventPopover(c, { today: TODAY }), /data-pop-for="event" data-pop-id="e9" role="dialog" tabindex="-1"/);
});

test('F3: the day list writes "7:00 PM CT", then the local time, like Coming up', async () => {
  const a = await A();
  const popover = await import(url('screens/event-calendar/popover.js'));
  const day = '2026-10-12';
  const raw = {
    available: true, from: '2026-09-27', to: '2026-10-31', layers: [], windows: [],
    days: { [day]: { events: [{ id: 'e1', groupId: 'e1', accountId: 'kit', type: 'show', title: 'Whelan’s', source: 'google', layer: 'main', allDay: false,
      startsAt: '2026-10-13T00:00:00Z', centralDay: day, centralEndDay: day, central: { day, time: '19:00', timeLabel: '7:00 PM CDT' },
      local: { label: '1:00 AM Dublin time' }, calendarLayer: 'shows' }], releases: [], windows: [], posts: { count: 0, byAccount: {} } } },
  };
  const html = popover.dayPopover(a.dayListVM(raw, day, { today: TODAY, artists: ARTISTS }));
  assert.match(html, /7:00 PM CT · 1:00 AM Dublin time/);
  assert.doesNotMatch(html, /CDT/);
});

test('F4: today on the window-name column gets no tick; elsewhere it does', async () => {
  const a = await A();
  const item = { win: ['2026-09-25', '2026-10-23'], out: '2026-10-09', title: 'Blue Fields' };
  const onLabel = a.weekLanes([item], '2026-09-27', '2026-10-03', '2026-09-27')[0];
  assert.equal(onLabel.win.label, true);
  assert.equal(onLabel.win.tick, null);
  assert.ok(onLabel.win.p > 0, 'the gone fill still ends at today');
  const later = a.weekLanes([item], '2026-09-27', '2026-10-03', '2026-09-29')[0];
  assert.equal(later.win.tick, 35.71);
});

test('F4: the fit pass hides a tick whose box overlaps the window name', async () => {
  const { fitTicks } = await FIT();
  const rect = (l, r) => () => ({ left: l, right: r, top: 0, bottom: 20 });
  const mk = (tick, label) => {
    const t = { hidden: false, getBoundingClientRect: rect(...tick) };
    const l = { getBoundingClientRect: rect(...label) };
    return { t, w: { querySelector: (s) => (s === '.rel-prog' ? t : s === '.rel-wl' ? l : null) } };
  };
  const hit = mk([150, 152], [100, 230]);
  const clear = mk([400, 402], [100, 230]);
  fitTicks({ querySelectorAll: () => [hit.w, clear.w] });
  assert.equal(hit.t.hidden, true);
  assert.equal(clear.t.hidden, false);
});

function trend(points) {
  return { metrics: { followers: { perPlatform: [{ platformKey: 'instagram', basePlatform: 'instagram', username: 'kit', points }] } } };
}
const chip = { artist: { id: 'kit', name: 'Delia Marsh', first: 'Delia', hue: 10 }, day: '2026-10-03', layer: 'shows' };

test('F5: 5,349 to 5,347 reads "< 0.1%", not "≈ −0.1%"; a real 2 % still reads "≈ +2%"', async () => {
  const a = await A();
  const tiny = a.popoverNumbersVM(trend([{ date: '2026-09-26', value: 5349 }, { date: '2026-09-28', value: 5347 }]), chip, { today: TODAY });
  assert.equal(tiny.change, '−2 since Sep 26');
  assert.equal(tiny.pct, '−< 0.1%'); // signed since round 2 (R2-F5)
  const real = a.popoverNumbersVM(trend([{ date: '2026-09-26', value: 5000 }, { date: '2026-09-28', value: 5100 }]), chip, { today: TODAY });
  assert.equal(real.pct, '≈ +2%');
});

test('F6: captures that stopped before the window still show the newest value, quietly, with no change', async () => {
  const a = await A();
  const popover = await import(url('screens/event-calendar/popover.js'));
  const late = { ...chip, day: '2026-10-06' }; // window Sep 29 – Oct 13; last capture Sep 27
  const n = a.popoverNumbersVM(trend([{ date: '2026-09-20', value: 5301 }, { date: '2026-09-27', value: 5347 }]), late, { today: '2026-10-04' });
  assert.equal(n.value, null);
  assert.deepEqual(n.lastKnown, { value: '5,347', day: 'Sep 27' });
  const html = popover.popoverNumbers(n);
  assert.match(html, /pn-fig is-last/);
  assert.match(html, /5,347/);
  assert.match(html, /last captured Sep 27/);
  assert.match(html, /Not captured in these days/);
  assert.doesNotMatch(html, /pn-ch|pn-pct/);
  // Nothing captured at all: no figure, never 0.
  const none = popover.popoverNumbers(a.popoverNumbersVM(trend([]), late, { today: '2026-10-04' }));
  assert.match(none, /Not captured in these days/);
  assert.doesNotMatch(none, /pn-fig|>0</);
});

test('F7: a keyboard Today (click detail 0) focuses today once drawn; a mouse click does not', async () => {
  const { focusPass } = await FIT();
  const { actions } = await import(url('screens/event-calendar/handlers.js'));
  const ctx = () => ({ route: 'event-calendar', calView: 'month', calCursor: '2026-11-15', calLayers: null, _calRestored: true, _render: () => undefined, _rerenderWithLoad: () => undefined });
  const today = el('today');
  const btn = el('todayBtn');
  globalThis.document.activeElement = btn;
  actions['cal-today'](btn, ctx(), 'click', { detail: 1 });
  focusPass(root({ today }));
  assert.equal(globalThis.document.activeElement, btn, 'mouse click leaves focus on the button');
  actions['cal-today'](btn, ctx(), 'click', { detail: 0 });
  focusPass(root()); // the new month is not drawn yet: the request waits
  assert.equal(globalThis.document.activeElement, btn);
  focusPass(root({ today }));
  assert.equal(globalThis.document.activeElement, today);
  assert.equal(today.tabIndex, 0);
});

test('F8: the sign-in-again banner border is tinted with --warn (tokens only)', () => {
  const css = fs.readFileSync(path.resolve(ROOT, 'renderer/social/styles/23-calendar.css'), 'utf8');
  assert.match(css, /\.cal-connect\.cal-reauth \{ border-color: color-mix\(in oklab, var\(--warn\) \d+%, var\(--rule\)\);/);
});

test('F9: today without a capture is pending (blank, "Not captured yet"), not a lapse', async () => {
  const a = await A();
  const wk = await import(url('screens/event-calendar/week.js'));
  const acct = a.followerAccounts(trend([{ date: '2026-09-30', value: 2403 }]))[0];
  const row = { ...a.weekStripVM(acct, a.dailyValues(acct, '2026-09-27', '2026-10-03', TODAY), { today: TODAY }), artist: chip.artist };
  assert.deepEqual(row.cells.map((c) => c.state), ['gap', 'gap', 'gap', 'cap', 'pending', 'future', 'future']);
  const html = wk.weekStrips({ main: [row], all: [row] });
  assert.match(html, /Not captured · 3 days/);
  assert.match(html, /is-future is-pending[^>]*title="Not captured yet"/);
  assert.equal((html.match(/wa-dot is-gap/g) || []).length, 3);
});
