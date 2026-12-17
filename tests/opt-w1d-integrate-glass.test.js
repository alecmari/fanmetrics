'use strict';

// optimize-16 · wave 1d · integration (u1d) — SHELL AND GLASS AS ONE SYSTEM
// (2026-09-25). §2.7 plan of record (the trailing [Journal · Bell · Avatar]
// group: three capsules, one lens, one combined map; Search keeps its own),
// §2.6 focus ring and forced colours, §2.5/§2.3 240ms, §2.8 menu footer on
// one caption line, §2.1 Settings on three rungs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');
const GLASS = read('styles/96-glass.css');
const BACK = read('styles/97-backdrop.css');
const TOP = read('styles/02-shell-topbar.css');

function args(extra = {}) {
  return {
    workspace: { artists: [{ id: 'a', name: 'Elias Thorne' }], user: { name: 'Alec Marinov', role: 'Admin' } },
    route: 'today', activeArtistId: 'a', bodyHtml: '', themeMode: 'dark', theme: { mode: 'dark' }, notice: null, activity: null,
    org: { id: 'o', name: 'GreenDoorArtists' }, ...extra,
  };
}

test('§2.7 markup: the trailing group is ONE [data-glass-group] of four capsules; Search is outside it', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell(args());
  const r = html.slice(html.indexOf('<div class="cx cx-r">'));
  const group = r.slice(r.indexOf('<div id="utilcap"'), r.indexOf('<!-- Both popovers'));
  assert.match(group, /^<div id="utilcap" class="cx-group tb-nodrag" data-glass-group="trailing" role="group"/);
  const caps = [...group.matchAll(/<div id="(\w+)" class="cpill[^"]*"/g)].map((m) => m[1]);
  // 2026-09-27 optimize-16: the Questions door sits between Journal and the bell.
  assert.deepEqual(caps, ['journalcap', 'questionscap', 'bellcap', 'acctcap'], 'Journal · Questions · Bell · Avatar, each its own glass shape');
  assert.match(group, /id="questionscap" class="cpill cpill--circ lg tb-nodrag" data-glass/);
  assert.match(group, /id="bellcap" class="cpill cpill--circ lg tb-nodrag" data-glass/);
  assert.match(group, /id="acctcap" class="cpill cpill--circ lg tb-nodrag" data-glass/);
  assert.ok(r.indexOf('id="searchcap"') < r.indexOf('id="utilcap"'), 'Search leads the trailing side');
  assert.doesNotMatch(group, /searchcap/, 'Search is not in the group');
  // The popovers stay siblings of the group, never inside a .lg.
  assert.doesNotMatch(group, /id="notifmenu"|id="acctmenu"/);
});

test('§2.7 engine: group hosts are [data-glass-group] and the leading .cx-l only', () => {
  const js = read('components/glass.js');
  assert.match(js, /export const GROUP_HOST_SELECTOR = '\[data-glass-group\], #chrome > \.cx-l';/);
  assert.match(TOP, /#utilcap \{\s*position: relative;\s*display: flex;\s*align-items: center;\s*gap: var\(--space-2\);\s*pointer-events: none;\s*\}/);
});

test('§2.6 focus on capsules reads the ring token with no raw --accent fallback', () => {
  assert.match(GLASS, /\.cpill :focus-visible \{ outline: var\(--focus-w, 2px\) solid var\(--accent-ring, var\(--interact\)\); outline-offset: -2px; \}/);
});

test('§2.6 / §2.3 forced colours: #ambient display:none (the host, not only its layers)', () => {
  assert.match(BACK, /@media \(forced-colors: active\) \{\s*#ambient \{ display: none !important; \}/);
});

// 1.9 Plan B Task 5 (R25): the glass layer's own --dur-240 is gone; both
// sites run the slow speed (280ms Standard), and Instant zeroes it through
// html[data-motion="instant"] (0.001ms) like every other speed.
test('§2.5 / §2.3 timing is the slow speed (--dur-240 retired); Instant is 0', () => {
  assert.doesNotMatch(GLASS, /--dur-240/);
  assert.doesNotMatch(BACK, /--dur-240/);
  assert.match(GLASS, /transition: opacity var\(--dur-slow\) var\(--ease-standard\);\s*\}\s*html\[data-scrolled="1"\] #scroll-edge/);
  assert.match(BACK, /transition: --amb-win-k var\(--dur-slow\) var\(--ease-standard\);/);
  assert.match(GLASS, /html\[data-motion="instant"\] #scroll-edge \{ transition: none; \}/);
});

test('§2.8 the artist menu footer is one caption line (12px, never wraps)', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell(args());
  assert.match(html, /<p class="menufoot menucap wsmenu-foot" title="Each artist’s data stays separate\.">Each artist’s data is separate\.<\/p>/);
  assert.match(TOP, /\.wsmenu-foot \{\s*white-space: nowrap;\s*overflow: hidden;\s*text-overflow: ellipsis;\s*\}/);
  // The org name renders verbatim (G-ORG not adopted).
  assert.match(html, /GreenDoorArtists/);
});

test('§2.1 Settings: window --sf-base, pane --sf-raised, plates --sf-raised-2 (three rungs, never two on one)', () => {
  assert.match(GLASS, /\.sn-pane \{\s*background: var\(--sf-raised\);/);
  assert.match(GLASS, /\.sn-pane \.sn-plate \{\s*background: var\(--sf-raised-2\);/);
  const settings = read('styles/20-settings.css');
  assert.match(settings, /\.sn-plate \{\s*background: var\(--sf-raised\);/, '20-settings keeps its own base rule; the rung pairing is in 96-glass');
});

test('menu bezel: the overlay gloss is a RAMP mask (no hard content-box edge = no inner plate)', () => {
  const block = GLASS.slice(GLASS.indexOf(':is(.lg--overlay, .pop.lg) > .lg__gloss {'));
  assert.match(block, /mask-composite: add;/);
  assert.doesNotMatch(block.slice(0, block.indexOf('}')), /content-box/);
});
