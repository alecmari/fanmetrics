'use strict';

// r18-tlrow (2026-10-26) — the artist switcher moves into the top strip,
// beside the macOS traffic lights, when the sidebar is OPEN on macOS. The
// collapsed rail, the <1100px auto-collapse and non-macOS keep today's layout.
//
// Geometry pinned against electron/app-menu.js (unchanged): the lights span
// x 12 → 71.5pt at every Text size (TL_X is not zoomed) on the centreline
// round(35 × zoom)pt = 35 CSS px. Measured live (scratch profile, 1280×800 and
// a wide window over every ZOOM_STEPS rung): left edge 86pt, centre within
// 0.5pt of the lights' centreline.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.resolve(ROOT, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const SIDEBAR = stripComments(read('renderer/social/styles/03-sidebar.css'));
const BUNDLE = read('renderer/social/styles.css');
const MENU = read('electron/app-menu.js');
const LOADER = read('renderer/css-loader.js');

/** The body of the first at-rule / rule whose prelude starts at `head`. */
function block(css, head, from = 0) {
  const at = css.indexOf(head, from);
  if (at < 0) return null;
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  return null;
}
const rule = (css, sel) => {
  const re = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
  const m = css.match(re);
  return m ? m[1] : null;
};
const OPEN = block(SIDEBAR, '@container sb (min-width: 101px)');
const RAIL = block(SIDEBAR, '@container sb (max-width: 100px)');

test('the open-sidebar strip rules exist and are the exact complement of the rail query', () => {
  assert.ok(OPEN, '@container sb (min-width: 101px) block exists');
  assert.ok(RAIL, 'the collapsed-rail container query still exists');
  // Every strip rule is gated on macOS — none can reach Windows / other.
  const selectors = [...OPEN.matchAll(/(^|\})\s*([^{}]+)\{/g)].map((m) => m[2].trim());
  assert.ok(selectors.length >= 5, 'strip selectors found');
  for (const s of selectors) assert.match(s, /^html\[data-platform="mac"\]/, `macOS-gated: ${s}`);
  // The strip never declares anything for the Windows/other platforms.
  assert.doesNotMatch(SIDEBAR, /data-platform="(win|other)"\][^{]*#wscap/);
});

test('open + darwin: the switcher sits in the top strip, on the lights\' centreline, clear of them', () => {
  assert.match(SIDEBAR, /--sb-ws-strip-x: calc\(86px \/ var\(--app-zoom, 1\)\);/, '86pt from the window edge at every Text size');
  assert.match(SIDEBAR, /--sb-ws-strip-cy: 35px;/, 'the lights\' centreline');
  assert.match(SIDEBAR, /--sb-ws-strip-h: 30px;/);
  const cap = rule(OPEN, 'html[data-platform="mac"] #sidebar #wscap');
  assert.ok(cap, '#wscap strip rule');
  assert.match(cap, /position: fixed;/);
  assert.match(cap, /top: calc\(var\(--sb-ws-strip-cy\) - var\(--sb-ws-strip-h\) \/ 2\);/, 'centred on y 35');
  assert.match(cap, /left: var\(--sb-ws-strip-x\);/);
  assert.match(cap, /max-width: calc\(var\(--sb-w\) - var\(--sb-ws-strip-x\) - var\(--space-3\)\);/, 'never past the sidebar edge');
  assert.match(cap, /-webkit-app-region: no-drag;/);
  const pill = rule(OPEN, 'html[data-platform="mac"] #sidebar #wscap .wspill');
  assert.match(pill, /height: var\(--sb-ws-strip-h\);/);
  assert.match(pill, /width: auto;/, 'compact toolbar item, not a full-width row');
  const name = rule(OPEN, 'html[data-platform="mac"] #sidebar #wscap .wsname');
  assert.match(name, /font-size: var\(--fs-body\);/);
  assert.match(name, /font-weight: 500;/, 'the rows\' own face');
  // The ring is drawn INSIDE the pill, so it can never reach the lights.
  assert.match(rule(OPEN, 'html[data-platform="mac"] #sidebar #wscap .wspill:focus-visible'), /outline-offset: calc\(var\(--focus-w\) \* -1\);/);
  // The base rules keep the name truncating (ellipsis) and the 22px avatar.
  assert.match(rule(read('renderer/social/styles/02-shell-topbar.css'), '#wscap .wsname'), /text-overflow: ellipsis;/);
  assert.match(rule(read('renderer/social/styles/02-shell-topbar.css'), '#chrome .wsav'), /width: 22px;/);
});

test('open + darwin: the artist menu drops 6px below the strip switcher, left-aligned with it', () => {
  const m = rule(OPEN, 'html[data-platform="mac"]:not([data-rail="collapsed"]) #sidebar #wsmenu');
  assert.ok(m, '#wsmenu strip rule (outranks 96-glass.css\'s anchor rules on specificity)');
  assert.match(m, /--sb-ws-bottom: calc\(var\(--sb-ws-strip-cy\) \+ var\(--sb-ws-strip-h\) \/ 2\);/);
  assert.match(m, /position: fixed;/);
  assert.match(m, /top: calc\(var\(--sb-ws-bottom\) \+ 6px\);/);
  assert.match(m, /left: var\(--sb-ws-strip-x\);/);
  assert.match(m, /min-width: 248px;/);
});

test('rail / narrow / non-darwin: today\'s layout is unchanged', () => {
  // The rows start under the light strip; in the open strip state they simply
  // move up because #wscap leaves the flow.
  assert.match(SIDEBAR, /--sb-top: 62px;/);
  assert.match(SIDEBAR, /--sb-ws-h: 40px;/);
  assert.match(SIDEBAR, /--sb-ws-bottom: calc\(var\(--sb-top\) \+ var\(--sb-ws-h\)\);/);
  const row = rule(SIDEBAR, '#sidebar #wscap .wspill');
  assert.match(row, /width: 100%;/);
  assert.match(row, /height: var\(--sb-ws-h\);/);
  assert.match(SIDEBAR, /#sidebar #wsmenu \{\s*left: 10px;\s*top: calc\(var\(--sb-ws-bottom\) \+ 6px\);/);
  // The rail still re-seats the switcher as its 28px avatar, and the narrow
  // window still collapses to the rail through --sb-w.
  assert.match(RAIL, /#sidebar #wscap \.wsav \{\s*width: 28px;\s*height: 28px;/);
  assert.match(SIDEBAR, /@media \(max-width: 1099px\) \{\s*:root \{\s*--sb-w: var\(--sb-w-rail\);/);
  // No strip rule lives outside the open-sidebar container query.
  const outside = SIDEBAR.replace(OPEN, '');
  assert.doesNotMatch(outside, /html\[data-platform="mac"\][^{]*#wscap/);
});

test('the geometry it relies on is still what main gives the lights', () => {
  assert.match(MENU, /const TL_X = 10;/);
  assert.match(MENU, /const TL_CENTRE = 35;/);
  assert.match(MENU, /return \{ x: TL_X, y: Math\.round\(TL_CENTRE \* snapZoom\(factor\)\) - TL_HALF \};/);
  assert.match(LOADER, /dataset\.platform = \/mac\/i\.test\(p\) \? 'mac'/, 'the renderer\'s platform signal');
});

test('the built bundle carries the strip rules (css:build ran)', () => {
  assert.ok(BUNDLE.includes('@container sb (min-width: 101px)'));
  assert.ok(BUNDLE.includes('--sb-ws-strip-x: calc(86px / var(--app-zoom, 1));'));
});
