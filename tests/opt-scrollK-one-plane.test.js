'use strict';

// tests/opt-scrollK-one-plane.test.js — optimize-16 Scroll K (2026-09-24).
//
// THE OWNER'S 1.6 PLAN: one scroll plane per screen. `main.content` is the
// plane; a screen may keep AT MOST ONE secondary scroller, and only a true
// sidebar/list that must stay in view while the plane moves — sticky within
// the plane at a bounded height. Everything else flows. Measured live before
// the change (1440x900): Content ran three independent scrollers, Music three
// (with the shell scroller clipped off), Settings two, Ask one inner seat in
// place of the plane, and the Reports/Connections/Music rails were dead ports
// that swallowed the wheel.
//
// This file pins the per-screen allowlist through the same CSS/source contract
// tests/scroll-reset-census.test.js reads, plus the scroll-keeper rules the
// one plane depends on (fresh navigation → top, Back → restore, artist → top).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const STYLES = path.join(ROOT, 'renderer', 'social', 'styles');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

// Rules with their at-rule context: [{ file, media, selector, body }].
function cssRules() {
  const out = [];
  for (const file of fs.readdirSync(STYLES).filter((f) => f.endsWith('.css')).sort()) {
    const css = stripCss(fs.readFileSync(path.join(STYLES, file), 'utf8'));
    const stack = [];
    let buf = '';
    for (const ch of css) {
      if (ch === '{') {
        stack.push({ head: buf.trim(), start: true });
        buf = '';
      } else if (ch === '}') {
        const top = stack.pop();
        if (top && !top.head.startsWith('@')) {
          out.push({
            file,
            media: stack.map((s) => s.head).filter((h) => h.startsWith('@')).join(' '),
            selector: top.head,
            body: buf,
          });
        }
        buf = '';
      } else {
        buf += ch;
      }
    }
  }
  return out;
}
const RULES = cssRules();
const scrolls = (body) => /overflow(?:-y)?\s*:\s*(auto|scroll)/.test(body);
const lastCompoundClasses = (selector) => {
  const found = new Set();
  for (const part of selector.split(',')) {
    const c = part.trim().split(/\s+/);
    for (const k of c[c.length - 1].match(/\.([A-Za-z_][\w-]*)/g) || []) found.add(k.slice(1));
  }
  return found;
};
// Scroller classes (census method) matching a screen's own class family,
// at the desktop layout (outside any max-width media / container tier).
function desktopScrollers(re) {
  const out = new Set();
  for (const r of RULES) {
    if (!scrolls(r.body)) continue;
    if (/max-width|@container/.test(r.media)) continue;
    for (const cls of lastCompoundClasses(r.selector)) if (re.test(cls)) out.add(cls);
  }
  return [...out].sort();
}

/* ── 1 · the per-screen allowlist ─────────────────────────────────────────── */

const ALLOWLIST = [
  // [screen, class family, the ONE allowed secondary (or none), why]
  // 2026-09-25 optimize-16 w2a1: DESIGN-1.6 §5.3 (the build spec, which wins)
  // makes the Posts grid pane "sticky and scrolls independently"
  // (ctnt-grid__scroll, bounded, never overscroll-contained); the post page
  // menu's list (ctnt-menu__content; the toolbar menus went with 1.9 Plan D
  // Content Task 4's filter field) is a popover on the overlay tier, not a
  // pane; ctnt-detail stays the Table/Calendar rail.
  // 2026-09-27 1.6 post page (owner-approved): the post page's list rail
  // (≥1600px) is the page mode's one sticky secondary; the grid is not drawn
  // while the page is open.
  ['Content', /^(ctnt-|content-)/, ['ctnt-detail', 'ctnt-grid__scroll', 'ctnt-menu__content', 'ctnt-pm__rail'], 'the Table/Calendar rail, the sticky Posts grid (§5.3), the post page list rail and the post page menu'],
  ['Music', /^(mus-|mrl-|mpt|mpr|placements-|hist-|rdx-)/, ['mrl-rows'], 'the catalog rail\'s release list'],
  // 2026-09-25 optimize-16 w1a: the Settings rail CSS is deleted (the section
  // list lives in the one app sidebar), so Settings has no inner scroller.
  ['Settings', /^sn-/, [], 'none — the section list is in the app sidebar'],
  ['Ask', /^xask/, [], 'none — the answer flows into the plane'],
  ['Today', /^(wbody|wquiet|quiet-)/, [], 'none — the Quiet row is spanned to fit'],
];

for (const [screen, family, allowed, why] of ALLOWLIST) {
  test(`Scroll K · ${screen}: the only inner vertical scroller is ${allowed.join(', ') || 'none'} (${why})`, () => {
    assert.deepEqual(desktopScrollers(family), allowed);
  });
}

test('Scroll K · Reports: the canvas flows; the share rail is the one sticky secondary', () => {
  const rpt = RULES.filter((r) => r.file === '22-explore-rpt.css' && !r.media);
  const canvas = rpt.find((r) => /\[data-explore-seg="report"\]\s+\.xcanvas\b/.test(r.selector));
  assert.ok(canvas, 'no report canvas rule');
  assert.match(canvas.body, /overflow-y:\s*visible/);
  const rail = rpt.find((r) => /\[data-explore-seg="report"\]\s+\.xrail\b/.test(r.selector) && /sticky/.test(r.body));
  assert.ok(rail, 'the report share rail is not sticky');
  assert.match(rail.body, /max-height:/);
  // The old bounded four-deep chain (height:100% on the chassis) is gone.
  assert.ok(!rpt.some((r) => /\[data-explore-seg="report"\]\s*$/.test(r.selector) && /height:\s*100%/.test(r.body)));
});

/* ── 2 · the secondaries are sticky, bounded, and never dead ports ─────────── */

const SECONDARIES = [
  ['20-content.css', /\.ctnt-detail$/],
  ['20-music.css', /\.mus-rail$/],
  // 2026-09-24 optimize-16 Rail Q: the Settings section rail is retired (its list is the one
  // app sidebar now), so it is no longer a secondary.
  ['22-explore-rpt.css', /\.xrail$/],
  ['22-connections-right.css', /> \.cnxr$/],
];

for (const [file, sel] of SECONDARIES) {
  test(`Scroll K · ${file} ${sel}: sticky at a bounded height`, () => {
    const rule = RULES.find((r) => r.file === file && !/max-width/.test(r.media)
      && sel.test(r.selector.trim()) && /position:\s*sticky/.test(r.body));
    assert.ok(rule, `no sticky rule for ${sel} in ${file}`);
    // 2026-09-24 optimize-16 Rail Q: the bound is the one chrome-column token
    // (03-sidebar.css --chrome-col-h = 100vh minus the shared top/bottom inset).
    assert.match(rule.body, /(max-)?height:\s*(calc\(100vh|var\(--chrome-col-h\))/, 'a sticky secondary needs its own bounded height');
  });
}

test('Scroll K · dead-port rule: no secondary scroller is overscroll-contained', () => {
  // A contained overflow:auto box with nothing to scroll swallows the wheel
  // instead of passing it to the plane (measured live on the Music, Settings,
  // Reports and Connections rails). The allowed secondaries must not carry it.
  const secondary = /\.(ctnt-detail|mrl-rows|sn-rail__scroll|cnxr)\b|\[data-explore-seg="report"\]\s+\.xrail/;
  for (const r of RULES) {
    if (!secondary.test(r.selector)) continue;
    assert.doesNotMatch(r.body, /overscroll-behavior(?:-y)?:\s*contain/,
      `${r.file}: ${r.selector} is overscroll-contained`);
  }
});

/* ── 3 · the fixed-height frames are gone at desktop width ─────────────────── */

test('Scroll K · no screen pins .view-wrap to 100% except Compare', () => {
  const pins = RULES.filter((r) => !/max-width/.test(r.media)
    && /^\.view-wrap:has\(/.test(r.selector) && /height:\s*100%/.test(r.body));
  for (const r of pins) {
    assert.match(r.selector, /data-explore-seg="compare"/, `${r.file}: ${r.selector} still pins the route frame`);
  }
});

test('Scroll K · Music no longer clips the shell scroller', () => {
  const clip = RULES.filter((r) => /(\.content|html|body):has\(\.page\.mus-chassis\)/.test(r.selector)
    && /overflow:\s*clip/.test(r.body));
  assert.equal(clip.length, 0);
});

test('Scroll K · overlay scrollbars: no global ::-webkit-scrollbar styling', () => {
  // Any ::-webkit-scrollbar rule forces Chromium onto classic, always-drawn,
  // width-eating scrollbars; unstyled, Electron on macOS draws overlay ones.
  const base = stripCss(read('renderer/social/styles/00-base.css'));
  assert.doesNotMatch(base, /(^|[\s,}])::-webkit-scrollbar/);
});

/* ── 4 · the markup matches ────────────────────────────────────────────────── */

test('Scroll K · Content wraps detail + rail in ONE keyed secondary; panes carry no keys', () => {
  const view = read('renderer/social/screens/content/view.js');
  // 2026-09-25 optimize-16 w2a1: #content-middle went with the three-pane
  // Posts view; the keyed secondary now wraps the Table/Calendar side rail.
  assert.match(view, /<div class="ctnt-detail" data-scroll-preserve="content-detail"><div class="ctnt-pane" id="content-side">/);
  assert.doesNotMatch(view, /class="ctnt-pane"[^>]*data-scroll-preserve/);
});

test('Scroll K · Music panes, Ask seat, report canvas and settings pane carry no scroll keys', () => {
  const music = read('renderer/social/screens/music/view.js');
  assert.doesNotMatch(music, /class="mus-(page|detail|right)[^"]*"[^>]*data-scroll-preserve/);
  assert.doesNotMatch(read('renderer/social/screens/explore/ask-view.js'), /class="xask-scroll" data-scroll-preserve/);
  assert.doesNotMatch(read('renderer/social/screens/explore/report/view.js'), /class="xcanvas" data-scroll-preserve/);
  const settings = read('renderer/social/screens/settings/view.js');
  assert.doesNotMatch(settings, /sn-pane__content lg__content" tabindex="0"/);
});

test('Scroll K · release history renders the capped weeks instead of scrolling them', () => {
  const src = read('renderer/social/screens/music/release/view.js');
  assert.match(src, /rows\.slice\(0, HISTORY_CAP\)/);
  assert.doesNotMatch(src, /class="hist-body" data-scroll-preserve/);
});

/* ── 5 · scroll-keeper: fresh nav → top, Back → restore, artist → top ─────── */

async function keeper() {
  const mod = await import(pathToFileURL(path.join(ROOT, 'renderer/social/core/scroll-keeper.js')).href);
  mod.resetForTest();
  return mod;
}
function fakeDoc(y) {
  const el = { scrollTop: y, scrollHeight: 10000, clientHeight: 900 };
  return { el, doc: { querySelector: (s) => (s === '.content' ? el : null) } };
}
// One render: capture, commit, and report where the plane would land.
function renderAt(mod, route, y, opts) {
  const { doc } = fakeDoc(y);
  const r = mod.captureBeforeRender(route, doc, opts);
  mod.commitRoute(route);
  return r.targetY;
}

test('Scroll K · keeper: a same-key re-render keeps the plane where it is', async () => {
  const mod = await keeper();
  const entry = {};
  renderAt(mod, 'content', 0, { scrollKey: 'A|content', historyEntry: entry });
  assert.equal(renderAt(mod, 'content', 640, { scrollKey: 'A|content', historyEntry: entry }), 640);
});

test('Scroll K · keeper: a fresh navigation to a visited view starts at the top', async () => {
  const mod = await keeper();
  const e1 = {}; const e2 = {}; const e3 = {};
  renderAt(mod, 'explore', 0, { scrollKey: 'A|explore|audience', historyEntry: e1 });
  renderAt(mod, 'explore', 0, { scrollKey: 'A|explore|investigations', historyEntry: e2 });
  // Leaving Ask scrolled to 700 saves 700 for Ask …
  const y = renderAt(mod, 'explore', 700, { scrollKey: 'A|explore|audience', historyEntry: e3 });
  assert.equal(y, 0, 'Audience (same ROUTE as Ask) must not inherit Ask\'s 700');
});

test('Scroll K · keeper: Back restores the saved position', async () => {
  const mod = await keeper();
  const catalog = {}; const release = {};
  renderAt(mod, 'music', 0, { scrollKey: 'A|music|catalog', historyEntry: catalog });
  // Scrolled the catalog to 900, opened a release (fresh → top) …
  assert.equal(renderAt(mod, 'music', 900, { scrollKey: 'A|music|release|r1', historyEntry: release }), 0);
  // … then Back to the catalog entry this keeper has already seen.
  assert.equal(renderAt(mod, 'music', 300, { scrollKey: 'A|music|catalog', historyEntry: catalog }), 900);
});

test('Scroll K · keeper: an artist switch resets to the top', async () => {
  const mod = await keeper();
  const e = {};
  renderAt(mod, 'content', 0, { scrollKey: 'A|content', historyEntry: e, scope: 'A' });
  renderAt(mod, 'content', 1200, { scrollKey: 'A|content', historyEntry: e, scope: 'A' });
  assert.equal(renderAt(mod, 'content', 1200, { scrollKey: 'B|content', historyEntry: e, scope: 'B' }), 0);
  // … and switching BACK to artist A is a fresh start too, not a restore of A's 1200.
  renderAt(mod, 'content', 400, { scrollKey: 'B|content', historyEntry: e, scope: 'B' });
  assert.equal(renderAt(mod, 'content', 400, { scrollKey: 'A|content', historyEntry: e, scope: 'A' }), 0);
});

test('Scroll K · keeper: a caller passing no options keeps the legacy route memory', async () => {
  const mod = await keeper();
  renderAt(mod, 'today', 0);
  renderAt(mod, 'content', 500);
  assert.equal(renderAt(mod, 'today', 0), 500, 'route change → saved (legacy)');
});

// 2026-09-25 optimize-16 orchestrator: navigateTo pushes the new history entry
// AFTER render, so the outgoing entry must never be read as a Back target
// (live: Today → Music by sidebar restored Music's old 900px instead of top).
test('app.js passes a history entry only when it already names the incoming route', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../renderer/social/app.js'), 'utf8');
  assert.match(src, /historyEntry: _cur && _cur\.route === incomingRoute \? _cur : null/);
});
