// opt-w1d-u16 · DESIGN-1.6 §2.3 — the ambient substrate `#ambient`
// (2026-09-25 optimize-16 w1d, unit 1.6 Glass & ambient).
//
// Pins: the hue-hygiene resolver (olive in dark themes, signal hues, h1 order),
// the static paint (no animation but the subject crossfade), the theme
// constants, the hard-off list, and that backdrop.js no longer mounts the
// retired animated #field but drives #ambient instead.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = (...p) => path.join(__dirname, '..', ...p);
const read = (...p) => fs.readFileSync(R(...p), 'utf8');
const BACKDROP_CSS = read('renderer', 'social', 'styles', '97-backdrop.css');
const AMB_CSS = BACKDROP_CSS.slice(BACKDROP_CSS.indexOf('A · THE AMBIENT SUBSTRATE #ambient'));

const load = () => import('../renderer/social/components/ambient.js');

/* ── minimal DOM (enough for mountAmbient / setAmbientSubject) ───────────── */
function makeStyle() {
  const props = new Map();
  return {
    setProperty: (k, v) => props.set(k, String(v)),
    getPropertyValue: (k) => (props.has(k) ? props.get(k) : ''),
    removeProperty: (k) => props.delete(k),
  };
}
function makeNode(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    attrs: {},
    style: makeStyle(),
    children: [],
    parentNode: null,
    id: '',
    className: '',
    get firstChild() { return this.children[0] || null; },
    set textContent(_v) { this.children = []; },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    insertBefore(c, ref) {
      c.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
      return c;
    },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    querySelectorAll(sel) {
      const m = /^:scope > \.(.+)$/.exec(sel);
      return m ? this.children.filter((c) => c.className === m[1]) : [];
    },
  };
  return node;
}
function installDom(mode) {
  const html = makeNode('html');
  html.setAttribute('data-mode', mode || 'dark');
  const body = makeNode('body');
  const listeners = {};
  const doc = {
    documentElement: html,
    body,
    createElement: (t) => {
      const n = makeNode(t);
      Object.defineProperty(n, 'id', { get() { return n.attrs.id || ''; }, set(v) { n.attrs.id = String(v); } });
      return n;
    },
    getElementById: (id) => body.children.find((c) => c.attrs && c.attrs.id === id) || null,
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    dispatchEvent: (e) => { for (const fn of listeners[e.type] || []) fn(e); return true; },
  };
  globalThis.document = doc;
  globalThis.getComputedStyle = (el) => ({ getPropertyValue: (k) => el.style.getPropertyValue(k) });
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  return { html, body, doc };
}

/* ── 1 · the resolver ────────────────────────────────────────────────────── */

test('§2.3 hygiene: in Dusk/Midnight an olive well is replaced by the next bin ≥45° away', async () => {
  const a = await load();
  const r = a.resolveAmbientWells(
    [{ h: 88, c: 0.12 }, { h: 250, c: 0.10 }, { h: 230, c: 0.09 }, { h: 330, c: 0.11 }],
    { dark: true },
  );
  // 230 is only 20° from the other well (250), so the resolver skips it for 330.
  assert.ok(!a.isOliveHue(r.h1) && !a.isOliveHue(r.h2), 'no olive well survives in a dark theme');
  assert.deepEqual([r.h1, r.h2].sort((x, y) => x - y), [250, 330]);
  assert.ok(r.notes.includes('olive well 1 replaced'));
});

test('§2.3 hygiene: with no replacement bin, an olive well is capped at chroma .04 (dark only)', async () => {
  const a = await load();
  const dark = a.resolveAmbientWells([{ h: 100, c: 0.13 }, { h: 250, c: 0.10 }], { dark: true });
  const olive = dark.h1 === 100 ? { h: dark.h1, c: dark.c1 } : { h: dark.h2, c: dark.c2 };
  assert.equal(olive.c, a.OLIVE_CHROMA_CAP);
  // The higher-chroma NON-olive well becomes h1.
  assert.equal(dark.h1, 250);
  const light = a.resolveAmbientWells([{ h: 100, c: 0.13 }, { h: 250, c: 0.10 }], { dark: false });
  // Daylight keeps the olive well's chroma (the cap is dark-only); the
  // non-olive well still becomes h1 (the ordering rule applies everywhere).
  assert.equal(light.h1, 250);
  assert.equal(light.h2, 100);
  assert.equal(light.c2, 0.13, 'no cap in Daylight');
});

test('§2.3 hygiene: a well within ±20° of --good / --bad / --warn is capped at .06', async () => {
  const a = await load();
  const r = a.resolveAmbientWells([{ h: 170, c: 0.14 }, { h: 30, c: 0.12 }], { dark: false, signalHues: { good: 163, warn: 74, bad: 25 } });
  assert.equal(r.c1, a.SIGNAL_CHROMA_CAP);
  assert.equal(r.c2, a.SIGNAL_CHROMA_CAP);
  const clear = a.resolveAmbientWells([{ h: 296, c: 0.14 }, { h: 344, c: 0.14 }], { dark: true });
  assert.equal(clear.c1, 0.14, 'amethyst org wells are untouched');
  assert.deepEqual(clear.notes, []);
});

test('§2.3 hygiene: empty or unparseable input returns null (the stylesheet keeps its org wells)', async () => {
  const a = await load();
  assert.equal(a.resolveAmbientWells([], { dark: true }), null);
  assert.equal(a.resolveAmbientWells([{ h: 'x', c: null }], { dark: true }), null);
  const one = a.resolveAmbientWells([{ h: 296, c: 0.1 }], { dark: true });
  assert.equal(one.h1, one.h2, 'a one-well source repeats its well — no invented hue');
});

test('hueOfOklch reads the hue channel of an oklch() token', async () => {
  const a = await load();
  assert.equal(a.hueOfOklch('oklch(50.5% 0.132 163)'), 163);
  assert.ok(Number.isNaN(a.hueOfOklch('#fff')));
});

/* ── 2 · the DOM: host, layers, crossfade ────────────────────────────────── */

test('mountAmbient creates one aria-hidden host as the FIRST child of body, with two layers', async () => {
  const { body } = installDom('dark');
  body.appendChild(makeNode('div'));
  const a = await load();
  const host = a.mountAmbient();
  assert.equal(body.children[0], host);
  assert.equal(host.getAttribute('aria-hidden'), 'true');
  assert.equal(host.children.length, 2);
  assert.equal(a.mountAmbient(), host, 'idempotent');
  assert.equal(host.children.length, 2);
});

test('setAmbientSubject crossfades by swapping which layer is on; the same subject is a no-op', async () => {
  const { html } = installDom('dark');
  html.style.setProperty('--bd-h1', '296');
  html.style.setProperty('--bd-c1', '0.175');
  html.style.setProperty('--bd-h2', '344');
  html.style.setProperty('--bd-c2', '0.175');
  const a = await load();
  a.initAmbient();
  const host = globalThis.document.getElementById('ambient');
  const on = () => host.children.findIndex((l) => l.hasAttribute('data-on'));
  const first = on();
  assert.equal(host.children[first].style.getPropertyValue('--amb-h1'), '296');
  assert.equal(html.style.getPropertyValue('--amb-chrome-h'), '296', 'the chrome hue is mirrored on <html>');
  assert.equal(a.setAmbientSubject({ kind: 'release', key: 'rel-1', wells: [{ h: 210, c: 0.12 }, { h: 20, c: 0.05 }] }), true);
  assert.notEqual(on(), first, 'the other layer is now on');
  assert.equal(host.children[on()].style.getPropertyValue('--amb-h1'), '210');
  assert.equal(a.setAmbientSubject({ kind: 'release', key: 'rel-1' }), false, 'same subject: no crossfade');
  a.setAmbientSubject(null);
  assert.equal(a.getAmbientSubject().kind, 'org');
});

test('G-AMB bridge is feature-detected: absent IPC → null (org wells everywhere)', async () => {
  const a = await load();
  globalThis.window = { api: {} };
  assert.equal(a.coverWellsBridge(), null);
  // 2026-09-25 optimize-16 w1d (integration): the stub returns the real
  // cover:wells ENVELOPE (ipc-contract.js COVER.WELLS), keyed by release id;
  // the bridge unwraps it (candidates when two wells, else the wells; any
  // other answer → null, org wells).
  const calls = [];
  const env = {
    ok: true, releaseId: 'rel-1', key: 'abc', reason: null,
    wells: [{ h: 210, c: 0.12, share: 0.5 }, { h: 20, c: 0.05, share: 0.2 }],
    candidates: [{ h: 210, c: 0.12, share: 0.5 }, { h: 20, c: 0.05, share: 0.2 }, { h: 300, c: 0.08, share: 0.1 }],
  };
  globalThis.window = { api: { cover: { wells: async (id) => { calls.push(id); return env; } } } };
  const bridge = a.coverWellsBridge();
  assert.equal(typeof bridge, 'function');
  assert.deepEqual(await bridge('rel-1'), env.candidates, 'two wells → the whole candidate list');
  assert.deepEqual(calls, ['rel-1'], 'keyed by the release id');
  globalThis.window = { api: { cover: { wells: async () => ({ ...env, wells: [env.wells[0]], candidates: [env.wells[0]] }) } } };
  assert.deepEqual(await a.coverWellsBridge()('rel-1'), [env.wells[0]], 'one well → that well');
  for (const r of [{ ok: true, wells: null, candidates: [], reason: 'no_cached_cover' }, { error: 'x', code: 'E' }, null]) {
    globalThis.window = { api: { cover: { wells: async () => r } } };
    assert.equal(await a.coverWellsBridge()('rel-1'), null, `no wells → null (${JSON.stringify(r)})`);
  }
  // The retired media.coverWells probe is gone (preload never had it).
  globalThis.window = { api: { media: { coverWells: async () => [{ h: 1, c: 0.1 }] } } };
  assert.equal(a.coverWellsBridge(), null);
  delete globalThis.window;
});

/* ── 3 · the CSS ─────────────────────────────────────────────────────────── */

test('§2.3 paint: fixed, inset 0, z -1, no pointer events, over --sf-base', () => {
  const host = /#ambient \{([^}]*)\}/.exec(AMB_CSS)[1];
  for (const d of ['position: fixed', 'inset: 0', 'z-index: -1', 'pointer-events: none', 'background: var(--sf-base)']) {
    assert.ok(host.includes(d), `#ambient declares ${d}`);
  }
  assert.match(AMB_CSS, /html:has\(> body > #ambient\) body \{ background: transparent; \}/, 'body is transparent');
});

test('§2.3 paint: two h1 wells at 0% 0% and 0% 100% (38vw × 62vh, .95/.90) and the two band wells', () => {
  assert.match(AMB_CSS, /radial-gradient\(38vw 62vh at 0% 0%,\s+oklch\(var\(--amb-l\) var\(--amb-cc1\) var\(--amb-hh1\) \/ \.95\)/);
  assert.match(AMB_CSS, /radial-gradient\(38vw 62vh at 0% 100%, oklch\(var\(--amb-l\) var\(--amb-cc1\) var\(--amb-hh1\) \/ \.90\)/);
  assert.match(AMB_CSS, /at 52% 0%,\s+oklch\(var\(--amb-l\) var\(--amb-cc2\) var\(--amb-hh2\) \/ var\(--amb-band-a\)\)/);
  assert.match(AMB_CSS, /at 100% 0%, oklch\(var\(--amb-l\) var\(--amb-cc1\) var\(--amb-hh1\) \/ \.45\)/);
  assert.match(AMB_CSS, /min\(var\(--amb-c1-src, var\(--bd-c1\)\), \.14\) \* var\(--amb-k\)/, 'chroma = min(src, .14) × k');
});

test('§2.3 theme constants: Dusk 40%/.85, Daylight 86%/.55, Midnight 24%/.75; band .30 dark / .45 light', () => {
  assert.match(AMB_CSS, /html \{ --amb-l: 86%; --amb-k: \.55; --amb-band-a: \.45; \}/);
  assert.match(AMB_CSS, /html\[data-mode="dark"\] \{ --amb-l: 40%; --amb-k: \.85; --amb-band-a: \.30; \}/);
  assert.match(AMB_CSS, /html\[data-mode="dark"\]\[data-tone="midnight"\] \{ --amb-l: 24%; --amb-k: \.75; \}/);
  assert.match(AMB_CSS, /html\[data-window="inactive"\] #ambient \{ --amb-win-k: \.6; \}/, 'inactive window: chroma × .6');
});

test('§2.3 static: no keyframes, no animation; the only transition is the glide opacity crossfade', () => {
  assert.ok(!/@keyframes|animation\s*:/.test(AMB_CSS), 'the ambient never animates');
  // 1.9 Plan B Task 5 (R25): the glide spring is retired; the crossfade runs the slow speed.
  assert.match(AMB_CSS, /transition: opacity var\(--dur-slow\) var\(--ease-standard\)/);
  // 1.9 F3 (live-check fix): no derived speeds; the crossfade takes the one
  // speed Reduce Motion keeps at every setting (120ms; was --dur-fast × 2).
  assert.match(AMB_CSS, /prefers-reduced-motion: reduce\)[\s\S]*transition-duration: var\(--dur-fast\)/, 'Reduce Motion: the fast speed');
});

test('§2.3 hard off: print, export, Present, Increase Contrast and forced colours', () => {
  assert.match(AMB_CSS, /@media print \{ #ambient \{ display: none !important; \} \}/);
  for (const sel of ['html[data-export] #ambient > .amb-layer', 'html[data-present] #ambient > .amb-layer', 'html[data-ic="1"] #ambient > .amb-layer']) {
    assert.ok(AMB_CSS.includes(sel), `${sel} is hidden`);
  }
  assert.match(AMB_CSS, /@media \(prefers-contrast: more\) \{\s*#ambient > \.amb-layer, #ambient::after \{ display: none; \}/);
  // 2026-09-25 optimize-16 w1d fix round (§2.6 "#ambient display:none"): the
  // host itself goes in forced colours, not only its layers; and Present is
  // keyed on the stage (html:has(.mm-stage)) as well as html[data-present].
  assert.match(AMB_CSS, /@media \(forced-colors: active\) \{\s*#ambient \{ display: none !important; \}\s*html:has\(> body > #ambient\) body \{ background: Canvas; \}/);
  assert.ok(AMB_CSS.includes('html:has(.mm-stage) #ambient > .amb-layer'), 'the Present stage hides the wash');
});

test('the window: #main-content is opaque --sf-base below a 76px toolbar band; RT and IC remove the band', () => {
  assert.match(AMB_CSS, /#main-content \{\s*background: linear-gradient\(180deg,\s*transparent 0,[\s\S]*var\(--sf-base\) 76px\);/);
  assert.match(AMB_CSS, /html\[data-glass="off"\] #main-content,\s*html\[data-ic="1"\] #main-content \{ background: var\(--sf-base\); \}/);
});

/* ── 4 · backdrop.js retires the field and drives the ambient ────────────── */

test('backdrop.js: initBackdrop unmounts the retired #field and inits #ambient; wells repaint it', () => {
  const src = read('renderer', 'social', 'components', 'backdrop.js');
  const init = src.slice(src.indexOf('export function initBackdrop'));
  assert.ok(!/\n\s*mountField\(\);/.test(init), 'initBackdrop no longer mounts #field');
  assert.match(init, /unmountField\(\);/);
  assert.match(init, /initAmbient\(\);/);
  assert.match(init, /addEventListener\('sa:theme-changed'/, 'a theme flip re-resolves the wells');
  const apply = src.slice(src.indexOf('export function applySubstrateColor'), src.indexOf('export function applyBackdrop'));
  assert.match(apply, /refreshAmbient\(\);/);
});
