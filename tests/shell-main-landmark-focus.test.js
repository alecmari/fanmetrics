'use strict';

// A11y (ACCESSIBILITY-AUDIT.md §2.1/§2.2/§2.3 BLOCKERS):
//   1. The routed content region must be a real <main> landmark (was a bare
//      <div class="main"> wrapping a <div class="content">) so screen-reader
//      users can jump straight to it.
//   2. On a real ROUTE change (not a same-route data re-render), focus must
//      move into the new screen — otherwise every #app.innerHTML swap in
//      app.js's render() silently drops focus back to <body>.
//
// This file covers the static shell markup (renderShell) and the
// scroll-keeper focus hook (moveFocusOnRouteChange) in isolation, mirroring
// tests/campaign-strip-shell.test.js's direct-renderShell idiom and
// tests/calendar-a11y-grid-structure.test.js's a11y-regression-guard style.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

let renderShell;
let moveFocusOnRouteChange;
let resetForTest;

test.before(async () => {
  const shellMod = await import(rendererUrl('layout/shell.js'));
  renderShell = shellMod.renderShell;
  const keeperMod = await import(rendererUrl('core/scroll-keeper.js'));
  moveFocusOnRouteChange = keeperMod.moveFocusOnRouteChange;
  resetForTest = keeperMod.resetForTest;
});

function baseShellArgs(overrides = {}) {
  return {
    workspace: { artists: [] },
    route: 'dashboard',
    activeArtistId: null,
    bodyHtml: '<div><h2>Dashboard</h2><p>body</p></div>',
    themeMode: 'dark',
    theme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    ...overrides,
  };
}

// ── Static markup: <main> landmark ───────────────────────────────────────────

test('renderShell: routed content renders inside a real <main> landmark with a stable id + aria-label', () => {
  const html = renderShell(baseShellArgs());
  assert.match(html, /<main id="main-content" class="content"[^>]*aria-label="[^"]+"[^>]*>/, 'a <main id="main-content"> landmark wraps the content region');
  assert.doesNotMatch(html, /<div class="content">/, 'the old bare <div class="content"> wrapper is gone');
});

test('renderShell: <main> is a valid programmatic focus target (tabindex="-1", not in the Tab order)', () => {
  const html = renderShell(baseShellArgs());
  const mainOpenTag = html.match(/<main id="main-content"[^>]*>/)[0];
  assert.match(mainOpenTag, /tabindex="-1"/, 'main carries tabindex="-1" so .focus() can target it without adding a new stop to the Tab order');
});

test('renderShell: body content still renders inside the <main> landmark (bodyHtml unchanged)', () => {
  const html = renderShell(baseShellArgs({ bodyHtml: '<div class="marker-xyz">hi</div>' }));
  const mainBlock = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  assert.match(mainBlock, /marker-xyz/, 'bodyHtml is still rendered, now inside <main> instead of the old div');
});

test('renderShell: drag-strip no longer carries the redundant aria-hidden="false" (audit POLISH item)', () => {
  const html = renderShell(baseShellArgs());
  assert.doesNotMatch(html, /class="drag-strip" aria-hidden="false"/, 'aria-hidden="false" is the default and was removed as dead/misleading markup');
});

// TRANSCRIBED at W4 (U-91, U03-PIN-TABLE.md pin #9): the flow topbar's
// `.notif-bell-wrap` inside `tb-zone-right` is retired along with the whole
// three-track layout. The island re-seats the SAME bell component inside
// `#utilcap`, the right group's utility capsule, now wrapped in `.notif-wrap`
// (UNIT S4, 10.6b fix — see below) rather than sitting bare in the capsule's
// `.lg__content`. The surviving a11y contract — the bell is still reachable
// inside the header — is re-pinned against the island chrome below.
//
// UNIT S4 (10.6b bug fix, owner report 2026-08-27): this test used to PIN the
// bug. The bell carried `data-action="route" data-route="music"
// data-section="pitching"`, so every click — from any screen — silently
// abandoned wherever the user was and dropped them on Music › Pitching.
// Nothing about a bell icon says "go to Pitching". The fix: the bell now
// opens its own popover (`notif-menu-toggle`) instead of navigating anywhere,
// and the popover states honestly that no notifications feed exists yet
// (the real feed is a later backend merge). See layout/shell.js's
// renderNotificationBell/renderNotificationMenu and app.js's
// 'notif-menu-toggle' registered action.
test('renderShell: the notification bell is reachable inside the topbar chrome (#utilcap, the right group\'s utility capsule)', () => {
  const html = renderShell(baseShellArgs());
  assert.match(
    html,
    // 2026-09-25 optimize-16 w1d (integration): #utilcap is now the trailing
    // capsule GROUP (DESIGN-1.6 §2.7 [data-glass-group]); the bell is its own
    // circle capsule #bellcap inside it.
    /<header class="tb" id="chrome"[^>]*>[\s\S]*<div id="utilcap" class="cx-group tb-nodrag" data-glass-group="trailing"[^>]*>[\s\S]*<div id="bellcap" class="cpill cpill--circ lg tb-nodrag" data-glass>[\s\S]*class="iconbtn notif-bell-btn[^"]*"[\s\S]*<\/header>/,
    'notification bell renders inside the topbar header, inside the utility capsule'
  );
  // Anchored on `id="notifbtn"` rather than a bare non-greedy scan from the
  // first `<button` in the document: the topbar has several OTHER buttons
  // with `data-action="route"` before the bell (history, settings, …), and a
  // loose `<button[\s\S]*?notif-bell-btn` match would swallow all of them —
  // making a "no data-action=route on the bell" assertion false-positive on
  // one of THOSE buttons instead of actually inspecting the bell.
  const bell = html.match(/<button\s+id="notifbtn"[\s\S]*?<\/button>/);
  assert.ok(bell, 'expected the bell button');
  // THE FIX ITSELF: the bell toggles its own popover, never routes.
  assert.match(
    bell[0],
    /class="iconbtn notif-bell-btn[^"]*"\s+type="button"\s+data-action="notif-menu-toggle"/,
    'bell button opens its own notifications popover via notif-menu-toggle'
  );
  assert.ok(!/data-action="route"/.test(bell[0]), 'the bell no longer carries a route action');
  assert.ok(!/data-route="music"/.test(bell[0]), 'the bell no longer targets Music');
  assert.ok(!/data-section="pitching"/.test(bell[0]), 'the bell no longer targets the Pitching section');
  assert.ok(!/playlisting/i.test(bell[0]), 'no retired "playlisting" route id survives on the bell');
  assert.ok(!/go to Playlisting/i.test(html), 'and no owner-facing copy names the retired Playlisting screen');
  assert.ok(!/go to Music/i.test(html), 'and no owner-facing copy claims the bell navigates to Music');
});

// UNIT S4 (10.6b fix): the notifications popover itself — opened, it must
// state HONESTLY that there is no notifications feed yet (the real feed is a
// later backend merge), never fabricate content, and never carry a route
// action of its own.
test('renderShell: the notifications popover renders an honest empty state when open, and nothing when closed', () => {
  const closedHtml = renderShell(baseShellArgs({ notifMenuOpen: false }));
  assert.doesNotMatch(closedHtml, /id="notifmenu"/, 'the popover is not in the DOM at all while closed');

  const openHtml = renderShell(baseShellArgs({ notifMenuOpen: true }));
  assert.match(openHtml, /id="notifmenu"[^>]*role="dialog"/, 'the open popover is a labelled dialog surface');
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §5.1 "Bell"): the popover is the
  // Alerts list for both artists; with no artist and no group it says so in
  // one line.
  assert.match(openHtml, /Nothing to report\./, 'states honestly that there is nothing to show yet');
  const popover = openHtml.match(/<div id="notifmenu"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/);
  assert.ok(popover, 'expected the popover markup');
  assert.ok(!/data-action="route"/.test(popover[0]), 'the popover carries no navigation of its own');

  const bellOpen = openHtml.match(/<button\s+id="notifbtn"[\s\S]*?<\/button>/);
  assert.match(bellOpen[0], /aria-expanded="true"/, 'the bell reports the popover\'s open state');
  const bellClosed = closedHtml.match(/<button\s+id="notifbtn"[\s\S]*?<\/button>/);
  assert.match(bellClosed[0], /aria-expanded="false"/, 'and the closed state when the popover is not open');
});

// ── Journal button: LABELLED (DESIGN-1.6 §2.2 / §5.11) ──────────────────────
//
// 2026-09-25 optimize-16 w1d: the owner's 2026-07-24 icon-only ruling is
// superseded by DESIGN-1.6 §5.11 ("the labelled 'Journal' toolbar capsule")
// inside the one shared group [Journal · Bell · Avatar] (§2.2). The visible
// word IS the accessible name now, so the pins below assert the two agree.
test('renderShell: the Journal button is labelled — one visible "Journal" word, no badge', () => {
  const html = renderShell(baseShellArgs({ journal: { open: true, html: '' } }));
  const btn = html.match(/<button class="tb-journal-btn[\s\S]*?<\/button>/);
  assert.ok(btn, 'the Journal button renders in the toolbar trailing group');
  assert.match(btn[0], /<span class="tb-textbtn-label">Journal<\/span>/, 'the word is drawn');
  assert.doesNotMatch(btn[0], /tb-journal-label/, 'the old breakpoint-hidden label span is not back');
});

test('renderShell: the labelled Journal button keeps its accessible name and toggle', () => {
  const html = renderShell(baseShellArgs({ journal: { open: true, html: '' } }));
  const btnOpenTag = html.match(/<button class="tb-journal-btn[^>]*>/)[0];
  assert.match(btnOpenTag, /aria-label="Journal"/, 'the name matches the drawn word');
  assert.match(btnOpenTag, /data-action="journal-toggle"/, 'the toggle action is unchanged');
  assert.match(btnOpenTag, /aria-expanded="true"/, 'it reports the dock state');
});

test('renderShell: the Journal button carries no unread badge (DESIGN-1.6 §5.11)', () => {
  // 2026-09-25 optimize-16 w1ai-b: the always-zero unread badge is removed;
  // a stray journalUnread prop draws nothing and the name stays "Journal".
  const html = renderShell(baseShellArgs({ journalUnread: 3, journal: { open: true, html: '' } }));
  const btn = html.match(/<button class="tb-journal-btn[\s\S]*?<\/button>/)[0];
  assert.match(btn, /aria-label="Journal"/);
  assert.doesNotMatch(btn, /tb-journal-badge|unread/);
  assert.doesNotMatch(btn, /tb-journal-label/, 'no breakpoint-hidden label span');
});

// ── Focus hook: moveFocusOnRouteChange ───────────────────────────────────────

// Minimal DOM shim — enough for moveFocusOnRouteChange's getElementById +
// querySelector('h1, h2') + .focus({ preventScroll }) calls, without pulling
// in jsdom (this repo has no DOM test dependency).
function makeFakeDoc({ withHeading = true } = {}) {
  const focusCalls = [];
  function makeEl(tag) {
    const attrs = {};
    return {
      tagName: tag.toUpperCase(),
      hasAttribute(name) { return name in attrs; },
      setAttribute(name, val) { attrs[name] = val; },
      getAttribute(name) { return attrs[name] ?? null; },
      focus(opts) { focusCalls.push({ tag, opts }); },
    };
  }
  const main = makeEl('main');
  const heading = withHeading ? makeEl('h2') : null;
  return {
    doc: {
      getElementById(id) { return id === 'main-content' ? main : null; },
    },
    main,
    heading,
    focusCalls,
    // Patch querySelector onto main post-construction (needs `heading` in closure).
    wire() {
      main.querySelector = (sel) => (sel === 'h1, h2' ? heading : null);
      return this;
    },
  };
}

test('moveFocusOnRouteChange: no-op on a same-route re-render (sameRoute=true)', () => {
  const { doc, main, wire, focusCalls } = makeFakeDoc().wire();
  moveFocusOnRouteChange(true, doc);
  assert.equal(focusCalls.length, 0, 'same-route data re-renders must never steal focus');
  void main;
});

test('moveFocusOnRouteChange: on a real route change, focuses the new screen\'s heading', () => {
  const { doc, heading, wire, focusCalls } = makeFakeDoc({ withHeading: true }).wire();
  moveFocusOnRouteChange(false, doc);
  assert.equal(focusCalls.length, 1, 'exactly one focus() call on a real route change');
  assert.equal(focusCalls[0].tag, 'h2', 'focuses the screen heading, not the <main> shell');
  assert.deepEqual(focusCalls[0].opts, { preventScroll: true }, 'focus() is called with preventScroll:true so no scroll jump occurs');
  assert.equal(heading.getAttribute('tabindex'), '-1', 'heading gets a programmatic-only tabindex so focus() actually lands');
});

test('moveFocusOnRouteChange: falls back to the <main> landmark when the screen has no heading', () => {
  const { doc, main, wire, focusCalls } = makeFakeDoc({ withHeading: false }).wire();
  moveFocusOnRouteChange(false, doc);
  assert.equal(focusCalls.length, 1);
  assert.equal(focusCalls[0].tag, 'main', 'falls back to <main> itself when no h1/h2 is present');
  void main;
});

test('moveFocusOnRouteChange: never throws when #main-content is missing (best-effort)', () => {
  assert.doesNotThrow(() => moveFocusOnRouteChange(false, { getElementById: () => null }));
});

test.after(() => { if (resetForTest) resetForTest(); });
