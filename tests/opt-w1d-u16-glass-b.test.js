// opt-w1d-u16 · DESIGN-1.6 §2 — Glass B, Apple-true (2026-09-25 optimize-16
// w1d, unit 1.6). Glass on chrome only; the sidebar is frost (no map); the
// overlay tier has one outline; the scroll edge is soft by default and hard on
// pinned-header views, under RT and IC; RT and IC reach the CSS from every
// source (OS, nativeTheme bridge, in-app); theme.js emits ONE theme event.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = (...p) => path.join(__dirname, '..', ...p);
const read = (...p) => fs.readFileSync(R(...p), 'utf8');
const GLASS_CSS = read('renderer', 'social', 'styles', '96-glass.css');
const B = GLASS_CSS.slice(GLASS_CSS.indexOf('DESIGN-1.6 §2 · GLASS B, APPLE-TRUE'), GLASS_CSS.indexOf('SELECTION MATERIALITY.'));
const GLASS_JS = read('renderer', 'social', 'components', 'glass.js');
const THEME_JS = read('renderer', 'social', 'theme.js');

/* ── 1 · content glass is gone ───────────────────────────────────────────── */

test('§2.1: the workbench, frames and hero cards render as no box (display:contents, layers hidden)', () => {
  assert.match(B, /:is\(\.lg--frame, \.lg--hero, \.lg--workbench, \.route-workbench\):not\(\.lg--specimen\) \{\s*display: contents;/);
  assert.match(B, /:is\(\.lg--frame, \.lg--hero, \.lg--workbench\):not\(\.lg--specimen\) > :is\(\.lg__lens, \.lg__plate, \.lg__tint, \.lg__gloss, \.lg__rim, \.lg__grain\) \{\s*display: none !important;/);
  // 2026-09-25 optimize-16 w1d fix round: the .sn-pane --sf-raised override
  // flattened pane and plates onto one rung; 20-settings.css owns the opaque
  // --sf-base pane (plates --sf-raised on it), and no-content-glass proves it
  // opaque.
  assert.ok(!/\.sn-pane \{ background:/.test(B), 'no .sn-pane paint override here');
  assert.match(read('renderer', 'social', 'styles', '20-settings.css'), /\.sn-pane \{[^}]*background: var\(--sf-base\);/);
  assert.match(B, /\.cnxb \.cnx-fwrap,\s*\.dock \{\s*background: var\(--sf-raised\);\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;/);
});

test('§2.1: the engine never lenses a content frame at any level', () => {
  const fn = GLASS_JS.slice(GLASS_JS.indexOf('function isQuietFrame'), GLASS_JS.indexOf('export const FROST_SAT'));
  // 2026-09-25 optimize-16 w1d fix round: content-plane capsules join the quiet set.
  assert.match(fn, /return el\.classList\.contains\('lg--frame'\)\s*\|\| el\.classList\.contains\('lg--workbench'\)\s*\|\| el\.classList\.contains\('lg--hero'\)\s*\|\| isContentPlaneGlass\(el\);/);
  assert.ok(!/--g-content/.test(fn), 'no detent can walk a card back to material');
});

/* ── 2 · the sidebar is frost only ───────────────────────────────────────── */

test('§2.1: the sidebar plate is FROST — blur(12px) saturate(1.6) brightness(1.01), no url(#…) map', async () => {
  const g = await import('../renderer/social/components/glass.js');
  assert.equal(g.FROST_SAT, 1.6);
  assert.equal(g.FROST_BRIGHT, 1.01);
  assert.equal(g.FROST_BLUR_MAX, 12);
  assert.equal(g.FROST_AREA_WEIGHT, 0.5, '§2.7 area recount: frost at 0.5×');
  const frost = GLASS_JS.slice(GLASS_JS.indexOf('function applyFrost'), GLASS_JS.indexOf('function applyScale'));
  assert.match(frost, /`blur\(\$\{blur\.toFixed\(1\)\}px\) saturate\(\$\{FROST_SAT\}\) brightness\(\$\{FROST_BRIGHT\}\)`/);
  assert.ok(!/url\(#/.test(frost), 'no displacement map on the sidebar');
  const fakeSidebarPlate = { dataset: {}, classList: { contains: (c) => c === 'sb-plate' }, closest: (s) => (s === '#sidebar' ? {} : null) };
  assert.equal(g.isFrostSurface(fakeSidebarPlate), true);
  assert.equal(g.isFrostSurface({ dataset: { lens: 'frost' }, classList: { contains: () => false } }), true);
  assert.equal(g.isFrostSurface({ dataset: {}, classList: { contains: () => false }, closest: () => null }), false);
});

test('§2.2: sidebar material — no rim, gloss .55, per-theme trailing edge', () => {
  assert.match(B, /#sidebar \.sb-plate > \.lg__rim \{ display: none; \}/);
  assert.match(B, /#sidebar \.sb-plate > \.lg__gloss \{ opacity: calc\(\.55 \* var\(--g-ctx-gloss, 1\)\); \}/);
  assert.match(B, /inset -1px 0 0 color-mix\(in oklab, var\(--text\) 10%, transparent\),\s*1px 0 0 oklch\(0% 0 0 \/ \.22\);/);
  assert.match(B, /inset -1px 0 0 rgb\(255 255 255 \/ \.6\),\s*1px 0 0 oklch\(40% \.02 var\(--sub-h\) \/ \.14\);/);
});

test('§2.4: Tinted | Clear plate and capsule tint values are the spec table', () => {
  assert.match(GLASS_CSS, /html \{ --sb-plate-sf: var\(--sf-raised\); --sb-plate-a: \.74; --cap-tint: \.38; \}/);
  assert.match(GLASS_CSS, /html\[data-chrome-tint="clear"\] \{ --sb-plate-a: \.52; --cap-tint: \.30; \}/);
  assert.match(GLASS_CSS, /html\[data-mode="dark"\] \{ --sb-plate-sf: var\(--sf-base\); --sb-plate-a: \.80; \}/);
  assert.match(GLASS_CSS, /html\[data-mode="dark"\]\[data-chrome-tint="clear"\] \{ --sb-plate-a: \.58; \}/);
  assert.match(GLASS_CSS, /html\[data-mode="dark"\]\[data-tone="midnight"\] \{ --sb-plate-a: \.84; \}/);
  assert.match(GLASS_CSS, /html\[data-mode="dark"\]\[data-tone="midnight"\]\[data-chrome-tint="clear"\] \{ --sb-plate-a: \.62; \}/);
  assert.match(GLASS_CSS, /html\[data-scrolled="1"\] \.cpill \{ --g-tint: calc\(var\(--cap-tint, \.38\) \+ \.08\); \}/);
});

/* ── 3 · overlays: one outline; the menu anchoring ───────────────────────── */

test('§2.8: overlays have ONE outline — the plate is not inset against its bezel, the tint band is gone', () => {
  assert.match(B, /:is\(\.lg--overlay, \.pop\.lg\) > \.lg__plate \{\s*inset: 0;/);
  assert.match(B, /:is\(\.lg--overlay, \.pop\.lg\) > \.lg__tint \{ display: none; \}/);
  // 2026-09-25 optimize-16 w1d fix round: the gloss is a RAMP from the edge,
  // never a hard content-box ring (that drew the Dusk inner outline).
  const gloss = /:is\(\.lg--overlay, \.pop\.lg\) > \.lg__gloss \{([^}]*)\}/.exec(B)[1];
  assert.match(gloss, /--ov-g: calc\(var\(--g-bezel, 9\) \* 2px\);/);
  assert.match(gloss, /linear-gradient\(90deg, #000 0, transparent var\(--ov-g\), transparent calc\(100% - var\(--ov-g\)\), #000 100%\)/);
  assert.match(gloss, /mask-composite: add;/);
  assert.ok(!/content-box/.test(gloss), 'no hard content-box edge');
  assert.ok(!/padding:/.test(gloss));
});

test('§2.8: the artist menu is anchored 6px under the switcher, at its width, and hides the indicator', () => {
  assert.match(B, /#sidebar #wscap \{ anchor-name: --sa-wscap; \}/);
  assert.match(B, /top: calc\(anchor\(--sa-wscap bottom\) \+ 6px\);/);
  assert.match(B, /right: anchor\(--sa-wscap right\);/);
  assert.match(B, /#sidebar:has\(#wsmenu:not\(\[hidden\]\)\) #tabs \.tab-liquid \{ opacity: 0; \}/);
});

/* ── 4 · the scroll edge ─────────────────────────────────────────────────── */

test('§2.5: the soft edge — 76px, blur 16px, 92% --sf-base to 52px, fading at 76px, ramped on data-scrolled', () => {
  const soft = /#scroll-edge \{([^}]*)\}/.exec(B)[1];
  for (const d of ['position: fixed', 'height: 76px', 'blur(16px)', 'color-mix(in oklab, var(--sf-base) 92%, transparent)', '#000 52px, transparent 76px', 'opacity: 0', 'pointer-events: none']) {
    assert.ok(soft.includes(d), `soft edge declares ${d}`);
  }
  assert.match(B, /html\[data-scrolled="1"\] #scroll-edge \{ opacity: 1; \}/);
});

test('§2.5: the hard edge — pinned-header views, Present, RT and IC — is opaque --sf-base with a --rule', () => {
  for (const sel of ['html[data-scroll-edge="hard"] #scroll-edge', 'html:has(#main-content [data-scroll-edge="hard"]) #scroll-edge', 'html[data-present] #scroll-edge', 'html[data-glass="off"] #scroll-edge', 'html[data-ic="1"] #scroll-edge']) {
    assert.ok(B.includes(sel), `${sel} is hard`);
  }
  assert.match(B, /box-shadow: 0 1px 0 var\(--rule\);\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;/);
  assert.match(B, /@media \(prefers-reduced-motion: reduce\) \{ #scroll-edge \{ transition: none; \} \}/);
});

/* ── 5 · accessibility of materials ──────────────────────────────────────── */

test('§2.6 RT: sidebar --sf-sunken 92% toward the ambient hue, capsules --sf-raised-2', () => {
  assert.match(B, /html\[data-glass="off"\] #sidebar \.sb-plate > \.lg__plate \{\s*background: color-mix\(in oklab, var\(--sf-sunken\) 92%, oklch\(var\(--amb-l, 40%\) \.12 var\(--amb-chrome-h, var\(--g-edge-h\)\)\)\);/);
  assert.match(B, /html\[data-glass="off"\] \.cpill \{ background: var\(--sf-raised-2\); \}/);
});

test('§2.6 IC: solid glass, strong trailing edge, --accent 24% selection with a ring, ink --text', () => {
  assert.match(B, /html\[data-ic="1"\] #sidebar \.sb-plate \{\s*border: 0;\s*box-shadow: inset -1px 0 0 var\(--rule-strong\);/);
  assert.match(B, /background: color-mix\(in oklab, var\(--accent\) 24%, var\(--sf-raised\)\);\s*box-shadow: inset 0 0 0 1px var\(--rule-strong\);/);
  assert.match(B, /html\[data-ic="1"\] #sidebar \.tab\[aria-current="page"\],\s*html\[data-ic="1"\] #sidebar \.tab\[data-holds="1"\] \{ color: var\(--text\); \}/);
});

function stubDom() {
  const style = new Map();
  const attrs = {};
  const dashed = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  const docEl = {
    style: { setProperty: (k, v) => style.set(k, String(v)), getPropertyValue: (k) => style.get(k) || '', removeProperty: (k) => style.delete(k) },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    removeAttribute: (k) => { delete attrs[k]; },
  };
  docEl.dataset = new Proxy({}, {
    get: (_t, k) => attrs[dashed(String(k))],
    set: (_t, k, v) => { attrs[dashed(String(k))] = String(v); return true; },
    deleteProperty: (_t, k) => { delete attrs[dashed(String(k))]; return true; },
    has: (_t, k) => dashed(String(k)) in attrs,
  });
  const body = { appendChild() {}, insertBefore() {} };
  globalThis.document = {
    documentElement: docEl, body,
    createElementNS: () => ({ setAttribute() {}, style: {}, appendChild() {} }),
    createElement: () => ({ style: {} }),
    getElementById: () => null, querySelectorAll: () => [], addEventListener() {},
    hasFocus: () => true,
  };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  globalThis.CSS = { supports: () => true };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.innerWidth = 1440; globalThis.innerHeight = 900;
  globalThis.addEventListener = () => {};
  return { attrs };
}

test('§2.6: Contrast: More in the app stamps html[data-ic] exactly like the OS switch; native RT forces matte', async () => {
  const { attrs } = stubDom();
  const g = await import('../renderer/social/components/glass.js?u16=a11y');
  g.initGlass({ level: g.GLASS_STANDARD });
  assert.equal(attrs['data-ic'], undefined, 'no IC at rest');
  assert.equal(attrs['data-glass'], 'on');
  g.setGlassA11y({ inAppContrast: true });
  assert.equal(attrs['data-ic'], '1', 'the in-app toggle reaches the CSS hook');
  assert.equal(g.increaseContrastOn(), true);
  g.setGlassA11y({ inAppContrast: false, nativeIncreaseContrast: true });
  assert.equal(attrs['data-ic'], '1', 'the nativeTheme bridge reaches it too');
  g.setGlassA11y({ nativeIncreaseContrast: false, nativeReduceTransparency: true });
  assert.equal(attrs['data-ic'], undefined);
  assert.equal(attrs['data-glass'], 'off', 'native Reduce Transparency forces matte (the §2.6 RT recipe)');
  g.setGlassA11y({ nativeReduceTransparency: false });
  assert.equal(attrs['data-glass'], 'on');
});

/* ── 6 · theme.js: one event, and the G-RT bridge ────────────────────────── */

test('theme.js emits ONE sa:theme-changed event at the end of applyTheme, after the glass resolve', () => {
  const start = THEME_JS.indexOf('export function applyTheme');
  const body = THEME_JS.slice(start, THEME_JS.indexOf('\n}', start));
  const resolve = body.indexOf('glassResolve()');
  const emit = body.indexOf('emitThemeChanged(theme, mode, tone)');
  assert.ok(resolve > 0 && emit > resolve, 'the event fires after the tokens and the material resolve');
  assert.equal((THEME_JS.match(/new CustomEvent\(/g) || []).length, 1, 'one event constructor');
  assert.match(THEME_JS, /export const THEME_CHANGED_EVENT = 'sa:theme-changed';/);
});

test('backdrop and the Appearance sheet listen to the theme event (a macOS flip repaints wells and swatches)', () => {
  assert.match(read('renderer', 'social', 'components', 'backdrop.js'), /addEventListener\('sa:theme-changed', \(\) => \{\s*try \{\s*applySubstrateColor\(\);/);
  assert.match(read('renderer', 'social', 'components', 'appearance-panel.js'), /addEventListener\('sa:theme-changed', \(\) => \{\s*if \(ui\.open\) repaint\(\);/);
});

test('G-RT: ensureA11yBridge is a no-op without the IPC, and forwards nativeTheme values when it exists', async () => {
  stubDom();
  const th = await import('../renderer/social/theme.js?u16=bridge');
  const g = await import('../renderer/social/components/glass.js');
  globalThis.window = { api: {} };
  assert.equal(th.ensureA11yBridge(), false, 'no theme channel: CSS media queries + in-app toggles stand');
  let push = null;
  globalThis.window = { api: { theme: { onA11y: (cb) => { push = cb; } } } };
  assert.equal(th.ensureA11yBridge(), true);
  push({ reduceTransparency: true, increaseContrast: false });
  assert.equal(g.getGlassA11y().nativeReduceTransparency, true);
  push({ reduceTransparency: false, increaseContrast: false });
  assert.equal(th.ensureA11yBridge(), false, 'subscribes once');
  delete globalThis.window;
});

/* ── 7 · w1d FIX ROUND (2026-09-25) ──────────────────────────────────────── */

// A minimal canvas so the map painters run under node: ImageData is a plain
// RGBA buffer and toDataURL hands the buffer back for comparison.
function withCanvas(fn) {
  const saved = globalThis.document;
  const canvases = [];
  globalThis.document = {
    documentElement: {},
    createElement: (tag) => {
      assert.equal(tag, 'canvas');
      const cv = { width: 0, height: 0, img: null };
      cv.getContext = () => ({
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (img) => { cv.img = img; },
      });
      cv.toDataURL = () => cv;
      canvases.push(cv);
      return cv;
    },
  };
  try { return fn(canvases); } finally { globalThis.document = saved; }
}

test('§2.7 plan of record: a one-shape group map equals the per-surface map, pixel for pixel', async () => {
  const g = await import('../renderer/social/components/glass.js');
  withCanvas(() => {
    const single = g.makeDisplacementMap(120, 38, 19, 10, 14);
    const grouped = g.makeGroupDisplacementMap(120, 38, [{ x: 0, y: 0, w: 120, h: 38, radius: 19, bezel: 10, thickness: 14 }]);
    assert.equal(grouped.pad, single.pad);
    assert.deepEqual(Array.from(grouped.href.img.data), Array.from(single.href.img.data));
  });
});

test('§2.7 plan of record: the combined map paints every capsule at its offset and leaves the gap neutral', async () => {
  const g = await import('../renderer/social/components/glass.js');
  withCanvas(() => {
    const shapes = [
      { x: 0, y: 0, w: 260, h: 38, radius: 19, bezel: 10, thickness: 14 },
      { x: 268, y: 0, w: 156, h: 38, radius: 19, bezel: 10, thickness: 14 },
    ];
    const m = g.makeGroupDisplacementMap(424, 38, shapes);
    const { width: W, data: D } = m.href.img;
    const px = (x, y) => { const i = ((y + m.pad) * W + (x + m.pad)) * 4; return [D[i], D[i + 1], D[i + 2]]; };
    assert.deepEqual(px(264, 19), [128, 128, 0], 'the 8px gap between capsules is neutral (no bend, no frost)');
    assert.ok(px(130, 19)[2] > 200, 'the first capsule is frosted at its centre');
    assert.ok(px(346, 19)[2] > 200, 'the second capsule is frosted at its centre');
    assert.notDeepEqual(px(269, 19).slice(0, 2), [128, 128], 'the second capsule bends at its own rim');
  });
});

test('§2.7 plan of record: the group lens is clipped to the union of its capsules', async () => {
  const g = await import('../renderer/social/components/glass.js');
  const clip = g.groupClipPath([
    { x: 0, y: 0, w: 260, h: 38, radius: 19 },
    { x: 268, y: 0, w: 156, h: 38, radius: 19 },
  ]);
  assert.match(clip, /^path\('M19 0H241A19 19 0 0 1 260 19V19A19 19 0 0 1 241 38H19A19 19 0 0 1 0 19V19A19 19 0 0 1 19 0Z/);
  assert.equal((clip.match(/Z/g) || []).length, 2, 'one closed sub-path per capsule');
});

test('§2.7 plan of record: the engine groups the toolbar\'s own capsule groups, one lens each, members quiet', () => {
  // 2026-09-25 optimize-16 w1d (integration): the trailing group is the
  // explicit [data-glass-group] #utilcap [Journal · Bell · Avatar]; Search keeps
  // its own lens, so `.cx-r` is no longer a group host — only the leading `.cx-l`.
  assert.match(GLASS_JS, /export const GROUP_HOST_SELECTOR = '\[data-glass-group\], #chrome > \.cx-l';/);
  const sync = GLASS_JS.slice(GLASS_JS.indexOf('function syncGroups'), GLASS_JS.indexOf('function cachedGroupMap'));
  assert.match(sync, /g\.host\.insertBefore\(lens, g\.host\.firstChild\)/, 'the one lens paints before its capsules');
  assert.match(sync, /makeGroupDisplacementMap|cachedGroupMap\(key, uw, uh, shapes\)/);
  assert.match(sync, /g\.lens\.style\.clipPath = groupClipPath\(shapes\)/);
  assert.match(GLASS_JS, /if \(groupedMembers\.has\(el\)\) return \{ w, h, grouped: true \};/, 'a grouped capsule builds no map of its own');
  assert.match(GLASS_JS, /if \(rec\.grouped\) \{ rec\.active = false; clearLensFilter\(rec\.lens\); return; \}/);
  // Overlays beside the capsules (the account and bell menus) never join.
  const member = GLASS_JS.slice(GLASS_JS.indexOf('function isGroupMember'), GLASS_JS.indexOf('function readGroupMembership'));
  assert.match(member, /lg--overlay/);
  assert.match(member, /TRANSIENT_CLASS/);
  // The budget charges the group once, on the chrome plane.
  assert.match(GLASS_JS, /§2\.7: a capsule group is ONE pass over its union box, chrome plane\./);
  // CSS: the lens host layer, and matte / IC / forced colours remove it.
  assert.match(B, /\.lg-group__lens \{\s*position: absolute;/);
  assert.match(B, /html\[data-glass="off"\] \.lg-group__lens,\s*html\[data-ic="1"\] \.lg-group__lens \{ display: none; \}/);
  assert.match(B, /\[data-lg-grouped\] > \.lg__lens \{ will-change: auto; \}/);
});

test('§2.1: glass capsules inside the content plane or the Present stage are content (no lens, matte)', async () => {
  const g = await import('../renderer/social/components/glass.js');
  const el = (cls, planes) => ({ classList: { contains: (c) => cls.includes(c) }, closest: (sel) => (planes.some((p) => sel.includes(p)) ? {} : null) });
  assert.equal(g.isContentPlaneGlass(el(['xrpt-presets', 'lg', 'lg--chrome'], ['#main-content'])), true, 'Reports presets strip');
  assert.equal(g.isContentPlaneGlass(el(['mm-nav', 'lg', 'lg--chrome'], ['.mm-stage'])), true, 'the Present dock');
  assert.equal(g.isContentPlaneGlass(el(['xcap', 'lg'], ['#main-content', '[data-glass-docked]'])), false, 'a docked sub-nav keeps glass');
  assert.equal(g.isContentPlaneGlass(el(['pop', 'lg', 'lg--overlay'], ['#main-content'])), false, 'a menu opened from content keeps glass');
  assert.equal(g.isContentPlaneGlass(el(['specglass', 'lg', 'lg--specimen'], ['#main-content'])), false, 'the Appearance specimen');
  assert.equal(g.isContentPlaneGlass(el(['cpill', 'lg'], [])), false, 'a toolbar capsule is chrome');
  assert.match(B, /:is\(#main-content, \.mm-stage\) \.lg:not\(\.lg--specimen, \.lg--overlay, \.lg--sheet, \.pop, \.cpt-tray, \[data-glass-docked\] \*, \[data-glass-docked\]\) > :is\(\.lg__lens, \.lg__tint, \.lg__gloss, \.lg__grain, \.lg__rim\) \{\s*display: none !important;/);
});

test('§2.1/§2.3/§2.5 Present: the stage hard-offs the chrome lenses, the ambient and the soft edge', () => {
  assert.match(B, /html:has\(\.mm-stage\) :is\(#chrome, #sidebar\) :is\(\.lg__lens, \.lg-group__lens\) \{\s*-webkit-backdrop-filter: none !important;\s*backdrop-filter: none !important;/);
  assert.ok(B.includes('html:has(.mm-stage) #scroll-edge,'));
  const BD = read('renderer', 'social', 'styles', '97-backdrop.css');
  assert.ok(BD.includes('html:has(.mm-stage) #ambient > .amb-layer,'));
});

test('§2.6/§2.3 forced colours: #ambient is display:none (the host, not only its layers)', () => {
  const BD = read('renderer', 'social', 'styles', '97-backdrop.css');
  const fc = BD.slice(BD.lastIndexOf('@media (forced-colors: active) {'));
  assert.match(fc, /#ambient \{ display: none !important; \}/);
  assert.ok(!/#ambient \{ background: Canvas; \}/.test(fc));
  const fc96 = GLASS_CSS.slice(GLASS_CSS.indexOf('@media (forced-colors: active) {', GLASS_CSS.indexOf('A11y H')));
  assert.match(fc96, /#ambient \{ display: none !important; \}/);
});

test('§2.8: the overlay plate feathers to 88% at the bezel (a row under the menu edge does not read through)', () => {
  const plate = /:is\(\.lg--overlay, \.pop\.lg\) > \.lg__plate \{([^}]*)\}/.exec(B)[1];
  assert.ok(plate.includes('rgb(0 0 0 / .88)'));
  assert.ok(!plate.includes('rgb(0 0 0 / .78)'));
});
