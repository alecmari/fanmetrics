'use strict';

// optimize-16 w1a · unit 1.7 (u17-motion) — DESIGN-1.6 §3.2 route/morph
// transitions and §3.4 Reduce Motion, through core/view-transitions.js.
//
//   · motionAllowed() returns a plan {kind:'full'|'fade'|'none'}, and NO caller
//     anywhere in renderer/social treats it as a boolean;
//   · Reduce Motion runs a 150ms crossfade with nothing named (no travel);
//   · a route change never translates: out 100ms, in 150ms;
//   · card → detail: only artwork and title travel, on the smooth spring;
//     the rest crossfades in 180ms.

const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const VT_CSS = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/25-view-transitions.css'), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

let M;
before(async () => { M = await import('../renderer/social/core/view-transitions.js'); });
beforeEach(() => M._resetViewTransitionsForTests());

function el(attrs = {}) {
  return {
    attrs: { ...attrs },
    style: { viewTransitionName: '', viewTransitionClass: '' },
    isConnected: true,
    parentElement: null,
    matches(sel) {
      const m = /^\[(data-vt-(?:card|detail))="([^"]+)"\]$/.exec(sel);
      return !!(m && this.attrs[m[1]] === m[2]);
    },
    querySelector() { return null; },
    closest() { return null; },
    getBoundingClientRect() { return { top: 10, left: 10, bottom: 50, right: 50, width: 40, height: 40 }; },
  };
}

function env({ motion = 'standard', reduced = false, supported = true } = {}) {
  let els = [];
  const transitions = [];
  const doc = {
    documentElement: { dataset: { motion } },
    querySelectorAll(sel) { return els.filter((e) => e.isConnected && e.matches(sel)); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  };
  if (supported) {
    doc.startViewTransition = (cb) => {
      let done;
      const t = {
        ran: false,
        run() { if (!this.ran) { this.ran = true; cb(); } },
        skipTransition() {},
        ready: Promise.resolve(),
        updateCallbackDone: Promise.resolve(),
        finished: new Promise((r) => { done = r; }),
        finish() { this.run(); done(); },
      };
      transitions.push(t);
      return t;
    };
  }
  const e = {
    document: doc,
    matchMedia: (q) => ({ matches: reduced && /reduced-motion/.test(q) }),
    performance: { now: () => 1000 },
    innerWidth: 1000,
    innerHeight: 800,
  };
  return { env: e, doc, transitions, setEls(list) { els = list; } };
}

test('u17 · motionAllowed() is a plan: full / fade / none; Instant wins over Reduce Motion', () => {
  assert.equal(M.motionAllowed({ env: env().env }).kind, 'full');
  assert.equal(M.motionAllowed({ env: env({ reduced: true }).env }).kind, 'fade');
  assert.equal(M.motionAllowed({ env: env({ motion: 'instant' }).env }).kind, 'none');
  assert.equal(M.motionAllowed({ env: env({ motion: 'instant', reduced: true }).env }).kind, 'none');
  // Always an object — the reason every caller must read .kind.
  for (const o of [{}, { reduced: true }, { motion: 'instant' }]) {
    assert.equal(typeof M.motionAllowed({ env: env(o).env }), 'object');
  }
  assert.equal(M.isFullMotion(M.MOTION_FULL), true);
  assert.equal(M.isFullMotion(M.MOTION_FADE), false);
  assert.equal(M.isFullMotion(M.MOTION_NONE), false);
  assert.ok(Object.isFrozen(M.MOTION_FULL) && Object.isFrozen(M.MOTION_FADE) && Object.isFrozen(M.MOTION_NONE));
});

test('u17 · no caller in renderer/social treats the plan as a boolean', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name)) files.push(p);
    }
  };
  walk(path.join(ROOT, 'renderer/social'));
  const BOOLEAN_USE = /(?:!\s*motionAllowed\s*\([^)]*\)(?!\s*\.)|(?:if|while)\s*\(\s*motionAllowed\s*\([^)]*\)\s*\)|(?:&&|\|\||\?)\s*motionAllowed\s*\([^)]*\)(?!\s*\.)|motionAllowed\s*\([^)]*\)\s*(?:&&|\|\||\?))/;
  const offenders = [];
  const callers = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    if (!/motionAllowed\s*\(/.test(src)) continue;
    callers.push(path.relative(ROOT, f));
    if (BOOLEAN_USE.test(src)) offenders.push(path.relative(ROOT, f));
  }
  assert.deepEqual(offenders, [], `motionAllowed() used as a boolean in: ${offenders.join(', ')}`);
  assert.ok(callers.includes('renderer/social/layout/sidebar-rail.js'), 'the sidebar rail is a known caller');
  assert.ok(callers.includes('renderer/social/components/materialize.js'), 'materialize reads the plan');
});

test('u17 · transitionsEnabled(): true for full and fade, false for none or no platform support', () => {
  assert.equal(M.transitionsEnabled({ env: env().env }), true);
  assert.equal(M.transitionsEnabled({ env: env({ reduced: true }).env }), true);
  assert.equal(M.transitionsEnabled({ env: env({ motion: 'instant' }).env }), false);
  assert.equal(M.transitionsEnabled({ env: env({ supported: false }).env }), false);
});

test('u17 · Reduce Motion: a morph becomes a crossfade — nothing is named, the plan is stamped "fade"', async () => {
  const h = env({ reduced: true });
  const ident = M.vtIdent('release', 'r1', 'art');
  const card = el({ 'data-vt-card': ident });
  h.setEls([card]);
  const dest = el({ 'data-vt-detail': ident });
  const out = M.withTransition(() => { card.isConnected = false; h.setEls([dest]); },
    { kind: 'morph', routeChanged: true, morph: { kind: 'release', id: 'r1', dir: 'forward' } }, { env: h.env });
  assert.equal(out.transitioned, true, 'Reduce Motion still transitions (a fade), it does not cut');
  assert.equal(h.doc.documentElement.dataset.vtMotion, 'fade');
  assert.equal(card.style.viewTransitionName, '', 'the source is not named');
  h.transitions[0].run();
  assert.equal(dest.style.viewTransitionName, '', 'nor the destination — nothing travels');
  h.transitions[0].finish();
  await out.finished;
  assert.equal(h.doc.documentElement.dataset.vtMotion, undefined, 'the stamp is cleared on finish');
});

test('u17 · Instant: the update simply happens', () => {
  const h = env({ motion: 'instant' });
  let n = 0;
  const out = M.withTransition(() => { n += 1; }, { kind: 'route', routeChanged: true }, { env: h.env });
  assert.equal(n, 1);
  assert.equal(out.transitioned, false);
  assert.equal(h.transitions.length, 0);
});

test('u17 · full motion: a route change is stamped "full" and never sets a lift', () => {
  const h = env();
  M.withTransition(() => {}, { kind: 'route', routeChanged: true }, { env: h.env });
  assert.equal(h.doc.documentElement.dataset.vt, 'route');
  assert.equal(h.doc.documentElement.dataset.vtMotion, 'full');
  assert.equal(h.doc.documentElement.dataset.vtLift, undefined);
});

// ── the CSS half ────────────────────────────────────────────────────────────

test('u17 · route change CSS: out and in on --dur (1.9 F3: route change), opacity only', () => {
  const css = strip(VT_CSS);
  assert.match(css, /::view-transition-old\(sa-main\)\s*\{\s*animation:\s*sa-vt-fade-out var\(--dur\) /);
  assert.match(css, /::view-transition-new\(sa-main\)\s*\{\s*animation:\s*sa-vt-fade-in var\(--dur\) /);
  assert.match(css, /::view-transition-group\(sa-main\)\s*\{\s*animation:\s*none;/, 'the column box never moves');
  // No translate, scale or lift anywhere in the file's keyframes or rules.
  assert.equal(/translate|data-vt-lift|lift-in/.test(css), false, 'no translate and no lift');
  const kfs = css.match(/@keyframes[^{]+\{[\s\S]*?\}\s*\}/g) || [];
  for (const k of kfs) assert.equal(/transform|scale/.test(k), false, `keyframe moves nothing: ${k}`);
});

test('u17 · card → detail CSS: only the art and title groups travel, on --dur-slow / --ease-enter (no spring); the rest is --dur', () => {
  const css = strip(VT_CSS);
  assert.match(css, /::view-transition-group\(\*\.sa-morph-art\),\s*::view-transition-group\(\*\.sa-morph-title\)\s*\{\s*animation-duration:\s*var\(--dur-slow\);\s*animation-timing-function:\s*var\(--ease-enter\);/);
  assert.match(css, /html\[data-vt="morph"\]::view-transition-old\(sa-main\)\s*\{\s*animation:\s*sa-vt-fade-out var\(--dur\) /);
  assert.match(css, /html\[data-vt="morph"\]::view-transition-new\(sa-main\)\s*\{\s*animation:\s*sa-vt-fade-in var\(--dur\) /);
  // The travelling classes are exactly the two parts the module names.
  const classes = new Set([...css.matchAll(/\*\.(sa-morph-[\w-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...classes].sort(), ['sa-morph-art', 'sa-morph-title']);
  // Every named group is gated: exactly one view-transition-name declaration.
  assert.equal((css.match(/view-transition-name\s*:/g) || []).length, 1);
});

test('u17 · Reduce Motion CSS: a --dur-fast (120ms) opacity crossfade, groups never travel', () => {
  const css = strip(VT_CSS);
  assert.match(css, /html\[data-vt-motion="fade"\]::view-transition-old\(sa-main\),\s*html\[data-vt-motion="fade"\]::view-transition-new\(sa-main\)\s*\{\s*animation-duration:\s*var\(--dur-fast\);/);
  const media = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(media, 'a reduced-motion block exists');
  assert.match(media[1], /::view-transition-group\(\*\)\s*\{\s*animation:\s*none !important;/);
  assert.match(media[1], /::view-transition-old\(\*\)\s*\{\s*animation:\s*sa-vt-fade-out var\(--dur-fast\)/);
  assert.match(media[1], /::view-transition-new\(\*\)\s*\{\s*animation:\s*sa-vt-fade-in var\(--dur-fast\)/);
});

// 2026-09-25 optimize-16 w1a fix round: the collapse no longer SNAPS under
// Reduce Motion — it crossfades the window over 150ms (a 'crossfade' view
// transition); only Instant simply changes.
test('u17 · sidebar-rail: only a full plan slides; Reduce Motion crossfades (collapse + rows); Instant changes', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/layout/sidebar-rail.js'), 'utf8');
  assert.match(src, /const plan = motionAllowed\(\);\s*if \(plan\.kind === 'fade'\) \{[\s\S]*?withTransition\(\(\) => \{\s*commit\(\);[\s\S]*?\{ kind: 'crossfade' \}\);/);
  assert.match(src, /if \(plan\.kind !== 'full' \|\| dur <= 0\) \{/);
  assert.match(src, /plan\.kind === 'none'\) return;/);
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §3.2 + the w1c ruling): the
  // Settings swap never slides — it is ONE 150ms opacity crossfade of the
  // list in every plan that moves at all (Reduce Motion is already a fade),
  // and Instant ('none') swaps with no fade.
  assert.match(src, /export const SIDEBAR_SWAP_MS = 150;/);
  // w1d fix round (2026-09-25 optimize-16): rows fade, not `.sb-body`.
  assert.match(src, /el\.animate\(\[\{ opacity: 0 \}, \{ opacity: 1 \}\], \{ duration: SIDEBAR_SWAP_MS, easing: 'linear'/);
  assert.doesNotMatch(src.slice(src.indexOf('export function syncSidebarMode')), /translateX/, 'no slide');
});

test('u17 · crossfade plan: nothing named, stamped "crossfade", and its update is never a folding target', async () => {
  const h = env({ reduced: true });
  const main = el({});
  h.setEls([main]);
  let pendingInside = null;
  const out = M.withTransition(() => { pendingInside = M.transitionUpdatePending(); }, { kind: 'crossfade' }, { env: h.env });
  assert.equal(out.transitioned, true);
  assert.equal(h.doc.documentElement.dataset.vtXfade, '', 'stamped data-vt-xfade');
  assert.equal(h.doc.documentElement.dataset.vt, undefined, 'never data-vt, so <main> is not named');
  h.transitions[0].run();
  assert.equal(pendingInside, false, "app.js render() inside the update must not be folded away");
  h.transitions[0].finish();
  await out.finished;
  assert.equal(h.doc.documentElement.dataset.vtXfade, undefined, 'cleared on finish');
});

test('u17 · crossfade CSS: the root snapshot crossfades over --dur-fast and <main> is not named', () => {
  const css = strip(VT_CSS);
  assert.match(css, /html\[data-vt\] #main-content \{ view-transition-name: sa-main; \}/);
  assert.equal(/data-vt-xfade[^{]*#main-content/.test(css), false, 'the crossfade never names <main>');
  assert.match(css, /html\[data-vt-xfade\]::view-transition-old\(root\)\s*\{\s*display:\s*block;\s*animation:\s*sa-vt-fade-out var\(--dur-fast\) linear both !important;/);
  assert.match(css, /html\[data-vt-xfade\]::view-transition-new\(root\)\s*\{\s*animation:\s*sa-vt-fade-in var\(--dur-fast\) linear both !important;/);
});
