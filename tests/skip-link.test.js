'use strict';

// tests/skip-link.test.js — U4.2 grammar ledger.
//
// THE FINDING: this app had NO skip link anywhere. Every keyboard user, on
// every route change, had to tab through the entire floating chrome — history
// capsule, workspace capsule, every route tab, every right-hand utility — to
// reach the first control of the screen they had just navigated to.
//
// WHAT THIS PINS, and why each half matters:
//   1. The skip link exists and is the FIRST FOCUSABLE NODE IN DOM ORDER. Not
//      "present somewhere" — a skip link rendered after the chrome is useless,
//      because you have to tab the chrome to reach it.
//
//      WAVE-4 LIVE-QA (bug 4) — this clause used to be written as "first in
//      the tab order", and the live pass correctly pointed out that one Tab
//      from a cold boot does NOT reach it. That reading was the claim's fault,
//      not the app's. core/scroll-keeper.js's moveFocusOnRouteChange() focuses
//      the route's <h1> inside <main id="main-content"> at boot and on every
//      route change (the shell-main-landmark-focus contract, which is the
//      right behaviour for screen-reader users), so from boot the FIRST Tab
//      lands on the screen's own first control — the skip link's destination
//      is already where focus is, and a link in front of it would be a no-op
//      with an announcement.
//
//      DIRECTOR RULING: keep boot focus on main; restate the contract. The
//      link serves a keyboard user standing in the CHROME — from any chrome
//      control, tabbing forward reaches DOM stop #0 and one press then skips
//      the remaining chrome. So what is pinned below is DOM ORDER: no
//      focusable node may be emitted before it. That is a property of the
//      template, checkable statically, and it is the property the affordance
//      actually depends on.
//   2. It points at a REAL target that can actually receive focus. A skip link
//      whose target does not exist, or exists but is not focusable, silently
//      does nothing — which is worse than not having one, because assistive
//      tech announces an affordance the app does not honour.
//   3. It is VISIBLE WHEN FOCUSED and hidden by a technique that keeps it
//      focusable. `display:none` / `visibility:hidden` both remove an element
//      from the tab order, so either would make the link unreachable.
//   4. It uses the renderer's delegated `data-action` idiom and NOT an
//      `href="#main-content"` — this app routes on the URL hash, so a fragment
//      link would clobber the live route.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SHELL = fs.readFileSync(path.join(ROOT, 'renderer/social/layout/shell.js'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/02-shell-topbar.css'), 'utf8');
const BUNDLE = fs.readFileSync(path.join(ROOT, 'renderer/social/styles.css'), 'utf8');

// Comment-stripped views, so a mention in prose never satisfies an assertion.
const strip = (js) => js.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, '')
  .replace(/<!--[\s\S]*?-->/g, ' ');
const SHELL_CODE = strip(SHELL);
const APP_CODE = strip(APP);

test('the shell renders a skip link', () => {
  assert.match(SHELL_CODE, /class="skip-link"/, 'no .skip-link in the shell template');
  assert.match(SHELL_CODE, /data-action="skip-to-main"/);
  assert.match(SHELL_CODE, /Skip to main content/);
});

// The template literal renderShell() actually returns — NOT the whole module.
// shell.js also holds a dozen helper emitters (the capsules, the tab strip)
// which are defined ABOVE renderShell and interpolated INTO it further down;
// scanning the file as one string would read those definitions as markup that
// precedes the skip link, which is the opposite of the truth.
function shellTemplate() {
  const at = SHELL_CODE.indexOf('class="skip-link"');
  assert.notEqual(at, -1, 'no skip link to locate a template around');
  const open = SHELL_CODE.lastIndexOf('`', at);
  const close = SHELL_CODE.indexOf('`', at);
  assert.ok(open !== -1 && close !== -1);
  return SHELL_CODE.slice(open + 1, close);
}

test('the skip link is the FIRST FOCUSABLE IN DOM ORDER — no focusable node in the shell precedes it', () => {
  const tpl = shellTemplate();
  // The START OF THE TAG, not of the class attribute — the skip link's own
  // `<button` opener would otherwise count as a focusable that precedes it.
  const skipAt = tpl.lastIndexOf('<', tpl.indexOf('class="skip-link"'));
  assert.notEqual(skipAt, -1);

  // Everything in the shell template that can take focus. `tabindex="-1"` is
  // excluded on purpose: it is programmatically focusable but NOT in the tab
  // order, which is exactly what <main id="main-content"> is.
  const FOCUSABLE = /<(?:button|a|input|select|textarea)\b|tabindex="0"/g;
  let m;
  const before = [];
  while ((m = FOCUSABLE.exec(tpl))) {
    if (m.index < skipAt) before.push(`${m[0]} @${m.index}`);
  }
  // An interpolation before the skip link could smuggle in a focusable too —
  // the helpers that build the chrome all return markup. None may precede it.
  const INTERP = /\$\{/g;
  while ((m = INTERP.exec(tpl))) {
    if (m.index < skipAt) before.push(`interpolation @${m.index}`);
  }
  assert.deepEqual(
    before, [],
    'Focusable nodes are emitted BEFORE the skip link, so a keyboard user must '
    + 'tab through them to reach it — which defeats the whole point:\n' + before.join('\n'),
  );
});

// The boot-focus half of the ruling, pinned so a future edit cannot quietly
// move focus off the landmark and leave the comment above lying about it.
test('boot/route-change focus lands INSIDE main — the skip link\'s destination, not the link', () => {
  const KEEPER = strip(fs.readFileSync(
    path.join(ROOT, 'renderer/social/core/scroll-keeper.js'), 'utf8',
  ));
  const fn = KEEPER.match(/export function moveFocusOnRouteChange[\s\S]*?\n\}/);
  assert.ok(fn, 'moveFocusOnRouteChange is gone — the shell-main-landmark-focus contract with it');
  assert.match(fn[0], /getElementById\('main-content'\)/,
    'route-change focus must resolve the same landmark the skip link targets');
  assert.match(fn[0], /querySelector\('h1, h2'\)/,
    'the route heading is preferred over the bare landmark, so arrival announces the route');
  assert.match(fn[0], /focus\(\{ preventScroll: true \}\)/);
  // And the shell must NOT focus its own skip link at boot — the ruling is
  // that main keeps focus, which is only true while nothing else claims it.
  assert.doesNotMatch(SHELL_CODE, /skip-link[\s\S]{0,200}?\.focus\(/,
    'the shell must not focus the skip link itself — boot focus stays on main');
});

test('the skip link has no positive tabindex (it wins by DOM position, not by fighting the order)', () => {
  const tag = SHELL_CODE.slice(
    SHELL_CODE.lastIndexOf('<', SHELL_CODE.indexOf('class="skip-link"')),
    SHELL_CODE.indexOf('>', SHELL_CODE.indexOf('class="skip-link"')) + 1,
  );
  assert.ok(!/tabindex="[1-9]/.test(tag), `positive tabindex on the skip link: ${tag}`);
});

test('the skip link targets a real, focusable landmark', () => {
  // The handler names an id…
  const handler = APP_CODE.match(/action === 'skip-to-main'[\s\S]{0,400}?\n  \}/);
  assert.ok(handler, "no 'skip-to-main' branch in app.js's handleAction");
  const idMatch = handler[0].match(/getElementById\('([^']+)'\)/);
  assert.ok(idMatch, 'the skip handler must resolve a real element by id');
  const targetId = idMatch[1];

  // …and the shell renders exactly that id, on a real <main> landmark that is
  // programmatically focusable.
  const landmark = SHELL_CODE.match(new RegExp(`<main[^>]*id="${targetId}"[^>]*>`));
  assert.ok(landmark, `the shell renders no <main id="${targetId}">`);
  assert.match(landmark[0], /tabindex="-1"/,
    'the landmark must carry tabindex="-1" or .focus() is a no-op on it');

  assert.match(handler[0], /\.focus\(\{ preventScroll: true \}\)/,
    'focus must move to the landmark, and must not hijack the route scroll position');
});

test('the skip link is a delegated button, NOT a fragment link (this app routes on the hash)', () => {
  const tag = SHELL_CODE.slice(
    SHELL_CODE.lastIndexOf('<', SHELL_CODE.indexOf('class="skip-link"')),
    SHELL_CODE.indexOf('>', SHELL_CODE.indexOf('class="skip-link"')) + 1,
  );
  assert.match(tag, /^<button\b/, `the skip link must be a <button>, got: ${tag}`);
  assert.ok(!/href=/.test(tag), 'a fragment href would overwrite the live #/route hash');
  assert.ok(!/\bon[a-z]+=/.test(tag), 'delegated data-action only — no inline handlers');
});

test('the skip link is hidden by a technique that KEEPS it focusable, and is visible when focused', () => {
  const rule = CSS.match(/\.skip-link\s*\{[^}]*\}/);
  assert.ok(rule, 'no .skip-link rule in 02-shell-topbar.css');
  const body = rule[0];
  assert.ok(!/display:\s*none/.test(body), 'display:none removes it from the tab order');
  assert.ok(!/visibility:\s*hidden/.test(body), 'visibility:hidden removes it from the tab order');
  assert.match(body, /clip-path:\s*inset\(/, 'expected the clip technique that preserves focusability');

  const focusRule = CSS.match(/\.skip-link:focus-visible\s*\{[^}]*\}/);
  assert.ok(focusRule, 'no :focus-visible rule — a skip link you cannot see when focused is a trap');
  assert.match(focusRule[0], /clip-path:\s*none/);
  assert.match(focusRule[0], /outline:/, 'it must carry a real focus ring');

  assert.match(BUNDLE, /\.skip-link\s*\{/, 'the rule must reach the generated bundle');
});
