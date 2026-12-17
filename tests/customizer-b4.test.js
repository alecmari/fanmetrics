'use strict';

// 1.6 B4 — the Customizer + Settings › Appearance.
//
// Covers: the closed option ladders and their clamps, the three presets (the
// documented values), each control writing the right token/attribute and
// persisting, Reset and Revert, per-display memory with fake display ids (the
// TV look follows the window onto the TV and back), the colour-blind service
// palette (a numeric distance check), escaping and no inline handlers, the
// token defaults being a no-op, and the main-process half (Text size channel,
// display event, View › Customize…).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const R = (...p) => path.join(ROOT, 'renderer', 'social', ...p);
const url = (...p) => 'file://' + R(...p);
const read = (...p) => fs.readFileSync(R(...p), 'utf8');

// ── a DOM/localStorage stub just rich enough for the glass + theme engines ──
function installEnv() {
  const mem = {};
  const vars = {};
  const dataset = { mode: 'light' };
  const root = {
    dataset,
    style: {
      setProperty(k, v) { vars[k] = v; },
      removeProperty(k) { delete vars[k]; },
      getPropertyValue(k) { return vars[k] || ''; },
    },
    getAttribute: () => null,
    setAttribute() {},
    removeAttribute() {},
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
  };
  const prev = {};
  const set = (k, v) => { prev[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
  set('localStorage', {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
    removeItem: (k) => { delete mem[k]; },
  });
  set('document', {
    documentElement: root, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, body: null, getElementById: () => null,
  });
  set('innerWidth', 1440);
  set('innerHeight', 900);
  const zoomCalls = [];
  set('window', {
    addEventListener() {},
    dispatchEvent() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    api: {
      textSize: {
        get: async () => ({ factor: 1, displayId: '1' }),
        set: async (f) => { zoomCalls.push(f); return { success: true, factor: f }; },
      },
    },
  });
  return {
    mem, vars, dataset, zoomCalls,
    restore() { for (const [k, d] of Object.entries(prev)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } },
  };
}

// ── 1 · the model: ladders, clamps, presets ─────────────────────────────────
test('ladders are closed, and Text size offers 100–175% with no 200% step (checklist B7)', async () => {
  const M = await import(url('components', 'appearance-model.js'));
  assert.deepEqual([...M.TEXT_SIZE_CHOICES], [1, 1.1, 1.25, 1.5, 1.75]);
  assert.ok(!M.TEXT_SIZE_CHOICES.includes(2));
  assert.deepEqual([...M.NUM_SCALES], [1, 1.15, 1.3]);
  assert.deepEqual([...M.NUM_WEIGHTS], [500, 600, 700]);
  assert.deepEqual([...M.LEADINGS], [1, 1.15, 1.3]);
  assert.deepEqual([...M.TARGET_IDS], ['standard', 'large', 'largest']);
  assert.deepEqual([...M.CHART_LINE_IDS], ['standard', 'thick', 'thickest']);
  // 1.9 Task 9: MOTION_CHOICES is gone; Motion is the Liveliness slider, whose
  // five stops cover every stored motion value.
  assert.equal(M.MOTION_CHOICES, undefined);
  const L = await import(url('components', 'kit', 'liveliness.js'));
  assert.deepEqual(L.LIVELINESS_STOPS.map((s) => s.id), ['instant', 'reduced', 'calm', 'standard', 'flowing']);
});

test('loadCustom clamps every field to its ladder; junk reads as the defaults', async () => {
  const M = await import(url('components', 'appearance-model.js'));
  assert.deepEqual(M.loadCustom(null), { ...M.DEFAULT_CUSTOM });
  assert.deepEqual(M.loadCustom({ numScale: 9, numWeight: '600x', leading: -1, targets: 'huge', chartLine: {}, preset: 'nope' }), { ...M.DEFAULT_CUSTOM });
  const ok = M.loadCustom({ numScale: '1.15', numWeight: 700, leading: 1.3, targets: 'largest', chartLine: 'thick', preset: 'tv' });
  assert.deepEqual(ok, { numScale: 1.15, numWeight: 700, leading: 1.3, targets: 'largest', chartLine: 'thick', preset: 'tv' });
});

test('the defaults write NOTHING; each dial writes exactly its token', async () => {
  const M = await import(url('components', 'appearance-model.js'));
  assert.deepEqual(M.customVars(M.DEFAULT_CUSTOM), {});
  assert.deepEqual(M.customVars({ numScale: 1.3 }), { '--num-scale': '1.3' });
  assert.deepEqual(M.customVars({ numWeight: 700 }), { '--fw-num': '700' });
  assert.deepEqual(M.customVars({ leading: 1.15 }), { '--lh-scale': '1.15' });
  assert.deepEqual(M.customVars({ targets: 'large' }), { '--hit': '36px' });
  assert.deepEqual(M.customVars({ targets: 'largest' }), { '--hit': '44px' });
  assert.deepEqual(M.customVars({ chartLine: 'thick' }), { '--chart-line-k': '1.333' });
  assert.deepEqual(M.customVars({ chartLine: 'thickest' }), { '--chart-line-k': '1.778', '--chart-grid-w': '1.5px' });
  // 2.25 × k is the stroke on the control: 3 and 4 px.
  assert.ok(Math.abs(2.25 * 1.333 - 3) < 0.01 && Math.abs(2.25 * 1.778 - 4) < 0.01);
});

test('the presets are the documented values', async () => {
  const M = await import(url('components', 'appearance-model.js'));
  const P = M.PRESETS;
  assert.deepEqual(Object.keys(P), ['standard', 'easier', 'tv']);
  const pick = (p) => ({ n: p.numScale, w: p.numWeight, l: p.leading, c: p.contrast, g: p.glass, s: p.surfaces, m: p.motionId, t: p.targets, ch: p.chartLine, z: p.zoom });
  assert.deepEqual(pick(P.standard), { n: 1, w: 500, l: 1, c: 'system', g: 0.70, s: 'glass', m: 'standard', t: 'standard', ch: 'standard', z: 1 });
  // 1.9 D Task 6: "Easier to read" stores Tinted (0.70), not the clearer 0.88.
  assert.deepEqual(pick(P.easier), { n: 1.15, w: 600, l: 1.15, c: 'more', g: 0.70, s: 'glass', m: 'reduced', t: 'large', ch: 'thick', z: 1.25 });
  assert.deepEqual(pick(P.tv), { n: 1.3, w: 700, l: 1.15, c: 'more', g: 0.70, s: 'solid', m: 'reduced', t: 'large', ch: 'thickest', z: 1.5 });
  for (const p of Object.values(P)) assert.ok(M.TEXT_SIZE_CHOICES.includes(p.zoom), 'a preset never asks for a step the Customizer does not offer');
  // Colour-blind safe is not part of any preset.
  for (const p of Object.values(P)) assert.ok(!('chartPalette' in p));
});

// ── 2 · applyAppearanceVars: tokens + attributes, written and removed ───────
test('applyAppearanceVars writes the dials inline, removes them at the default, and stamps data-cvd', async () => {
  const env = installEnv();
  try {
    const { applyAppearanceVars } = await import(url('screens', 'settings', 'appearance-vars.js'));
    applyAppearanceVars({ motionId: 'standard' }, null, { numScale: 1.3, numWeight: 700, leading: 1.15, targets: 'large', chartLine: 'thickest' });
    assert.equal(env.vars['--num-scale'], '1.3');
    assert.equal(env.vars['--fw-num'], '700');
    assert.equal(env.vars['--lh-scale'], '1.15');
    assert.equal(env.vars['--hit'], '36px');
    assert.equal(env.vars['--chart-line-k'], '1.778');
    assert.equal(env.vars['--chart-grid-w'], '1.5px');
    assert.equal(env.dataset.cvd, undefined);
    applyAppearanceVars({ motionId: 'standard', chartPalette: 'colorblind' }, null, {});
    for (const k of ['--num-scale', '--fw-num', '--lh-scale', '--hit', '--chart-line-k', '--chart-grid-w']) assert.ok(!(k in env.vars), `${k} removed at its default`);
    assert.equal(env.dataset.cvd, 'on');
    applyAppearanceVars({ motionId: 'standard', chartPalette: 'default' }, null, {});
    assert.equal(env.dataset.cvd, undefined);
  } finally { env.restore(); }
});

// 1.9 Plan B Task 5 (R23): html[data-motion="reduced"] is the ONE definition;
// nothing writes the motion tokens inline, so the stylesheet always wins.
test('Motion › Reduced: no inline durations; html[data-motion="reduced"] keeps the 120ms fade, travel goes', async () => {
  const env = installEnv();
  try {
    const { applyAppearanceVars } = await import(url('screens', 'settings', 'appearance-vars.js'));
    applyAppearanceVars({ motionId: 'reduced' }, null, {});
    const css = read('styles', '00-skins.css');
    const block = css.match(/html\[data-motion="reduced"\]\s*\{([^}]*)\}/)[1];
    const decl = (n) => (block.match(new RegExp('--' + n + ':\\s*([^;]+);')) || [])[1].trim();
    for (const k of ['dur-micro', 'dur-fast', 'dur', 'dur-slow', 'dur-chart', 'ease-enter']) assert.equal(env.vars['--' + k], undefined, `--${k} is not written inline`);
    // fades stay at 120ms, every other speed (travel) is gone.
    assert.equal(decl('dur-fast'), '120ms');
    for (const k of ['dur-micro', 'dur', 'dur-slow', 'dur-chart']) assert.equal(decl(k), '0.001ms', `--${k}`);
    assert.equal(decl('motion-distance'), '0');
    assert.equal(decl('scale-press'), '1');
    for (const t of ['route', 'toast', 'dialog', 'drawer']) assert.equal(decl(`dist-${t}-enter`), '0px');
  } finally { env.restore(); }
});

// ── 3 · the store: each control writes, persists; presets; Reset; Revert ────
test('each control writes its token and persists (sa_appearance / sa_profile)', async () => {
  const env = installEnv();
  try {
    const P = await import(url('components', 'appearance-panel.js'));
    const { loadProfile } = await import(url('profile.js'));
    P.resetAppearance();
    P.setCustom({ numScale: 1.15 });
    assert.equal(env.vars['--num-scale'], '1.15');
    assert.equal(JSON.parse(env.mem.sa_appearance).numScale, 1.15);
    P.setCustom({ numWeight: 600 });
    assert.equal(env.vars['--fw-num'], '600');
    P.setCustom({ leading: 1.3 });
    assert.equal(env.vars['--lh-scale'], '1.3');
    P.setCustom({ targets: 'largest' });
    assert.equal(env.vars['--hit'], '44px');
    assert.equal(JSON.parse(env.mem.sa_appearance).targets, 'largest');
    P.setCustom({ chartLine: 'thick' });
    assert.equal(env.vars['--chart-line-k'], '1.333');
    // junk is refused by the clamp, not written.
    P.setCustom({ numScale: 99 });
    assert.equal(env.vars['--num-scale'], undefined, 'an off-ladder value snaps to the default (and the default writes nothing)');
    P.applyOption('glass', 'solid');
    assert.equal(JSON.parse(env.mem.sa_appearance).surfaces, 'solid');
    // 1.9 D Task 6: Clear · Tinted · Solid; 'frosted' is an alias of Tinted.
    P.applyOption('glass', 'frosted');
    assert.equal(JSON.parse(env.mem.sa_appearance).glass, 0.70);
    assert.equal(JSON.parse(env.mem.sa_appearance).surfaces, 'glass');
    P.applyOption('glass', 'clear');
    assert.equal(JSON.parse(env.mem.sa_appearance).glass, 0.85);
    assert.equal(JSON.parse(env.mem.sa_appearance).surfaces, 'glass');
    P.applyOption('contrast', 'more');
    assert.equal(JSON.parse(env.mem.sa_appearance).contrast, 'more');
    P.setMotion('reduced');
    assert.equal(loadProfile().motionId, 'reduced');
    assert.equal(JSON.parse(env.mem.sa_profile).motionId, 'reduced');
    P.setMotion('bogus');
    assert.equal(loadProfile().motionId, 'reduced', 'an unknown motion id is ignored');
    P.setPalette('colorblind');
    assert.equal(env.dataset.cvd, 'on');
    assert.equal(loadProfile().chartPalette, 'colorblind');
    P.setPalette('default');
    assert.equal(env.dataset.cvd, undefined);
  } finally { env.restore(); }
});

test('presets apply the documented values (incl. Text size for this display); touching a control shows Custom', async () => {
  const env = installEnv();
  try {
    const P = await import(url('components', 'appearance-panel.js'));
    const M = await import(url('components', 'appearance-model.js'));
    const { loadProfile } = await import(url('profile.js'));
    P.resetAppearance();
    await P.applyPreset('tv');
    let a = P.getAppearance();
    assert.deepEqual([a.numScale, a.numWeight, a.leading, a.contrast, a.surfaces, a.targets, a.chartLine], [1.3, 700, 1.15, 'more', 'solid', 'large', 'thickest']);
    assert.equal(loadProfile().motionId, 'reduced');
    assert.equal(env.zoomCalls.at(-1), 1.5);
    assert.equal(M.presetOf(a, loadProfile()), 'tv');
    assert.equal(env.vars['--hit'], '36px');
    await P.applyPreset('easier');
    a = P.getAppearance();
    assert.equal(env.zoomCalls.at(-1), 1.25);
    assert.equal(M.presetOf(a, loadProfile()), 'easier');
    assert.equal(a.glass, 0.70);
    P.setCustom({ numScale: 1.3 });
    assert.equal(M.presetOf(P.getAppearance(), loadProfile()), 'custom', 'any control touched after a preset shows Custom');
    await P.applyPreset('standard');
    assert.equal(M.presetOf(P.getAppearance(), loadProfile()), 'standard');
    assert.equal(env.zoomCalls.at(-1), 1);
    assert.equal(env.vars['--num-scale'], undefined, 'Standard is the token default: nothing written');
  } finally { env.restore(); }
});

test('Reset restores the defaults (and Text size 100%); Revert restores the sheet-open snapshot', async () => {
  const env = installEnv();
  try {
    const P = await import(url('components', 'appearance-panel.js'));
    const M = await import(url('components', 'appearance-model.js'));
    const { loadProfile } = await import(url('profile.js'));
    P.resetAppearance();
    P.setCustom({ numScale: 1.15 });
    const snap = P.snapshotAppearance(1.25);
    await P.applyPreset('tv');
    P.setPalette('colorblind');
    await P.restoreAppearance(snap);
    const a = P.getAppearance();
    assert.equal(a.numScale, 1.15);
    assert.equal(a.surfaces, 'glass');
    assert.equal(loadProfile().motionId, 'standard');
    assert.equal(loadProfile().chartPalette || 'default', 'default');
    assert.equal(env.vars['--num-scale'], '1.15');
    assert.equal(env.dataset.cvd, undefined);
    assert.equal(env.zoomCalls.at(-1), 1.25, 'Revert puts the Text size back');

    await P.applyPreset('tv');
    await P.resetCustomizer();
    assert.deepEqual(M.loadCustom(P.getAppearance()), { ...M.DEFAULT_CUSTOM });
    assert.equal(P.getAppearance().surfaces, 'glass');
    assert.equal(env.zoomCalls.at(-1), 1);
    assert.equal(env.vars['--hit'], undefined);
  } finally { env.restore(); }
});

// ── 4 · per-display memory, with fake display ids ───────────────────────────
test('pure memory: a display keeps its own look; the TV look never leaks to a display with no memory', async () => {
  const M = await import(url('components', 'appearance-model.js'));
  const std = M.memoryFields({ ...M.DEFAULT_CUSTOM, contrast: 'system', surfaces: 'glass', glass: 0.7 }, { motionId: 'standard' });
  const tvA = { ...M.presetAppearancePatch('tv') };
  const tv = M.memoryFields(tvA, { motionId: 'reduced' });
  assert.equal(tv.preset, 'tv');
  let mem = M.rememberDisplay(null, '111', std);
  mem = M.rememberDisplay(mem, '222', tv);
  assert.deepEqual(Object.keys(mem.displays).sort(), ['111', '222']);
  assert.equal(mem.home.preset, 'standard', 'home is the last non-TV look');
  assert.equal(M.fieldsForDisplay(mem, '222', std).preset, 'tv', 'arriving on the TV applies the TV look');
  assert.equal(M.fieldsForDisplay(mem, '111', tv).preset, 'standard', 'arriving back gives that display its own look');
  assert.equal(M.fieldsForDisplay(mem, '333', tv).preset, 'standard', 'an unknown display leaves the TV look for home');
  assert.equal(M.fieldsForDisplay(mem, '333', std), null, 'nothing to change when nothing is remembered and no TV look is in force');
  // bad ids are not stored
  assert.deepEqual(Object.keys(M.rememberDisplay(null, '../x', std).displays), []);
  assert.deepEqual(Object.keys(M.loadDisplayMemory({ displays: { abc: std, 7: std } }).displays), ['7']);
  // bounded
  let big = null;
  for (let i = 0; i < M.DISPLAY_MEMORY_MAX + 5; i++) big = M.rememberDisplay(big, String(i), std);
  assert.equal(Object.keys(big.displays).length, M.DISPLAY_MEMORY_MAX);
});

test('end to end: choose TV on display 7, move to display 3 and back (sa:display-changed)', async () => {
  const env = installEnv();
  try {
    const P = await import(url('components', 'appearance-panel.js'));
    const M = await import(url('components', 'appearance-model.js'));
    const { loadProfile } = await import(url('profile.js'));
    P.resetAppearance();
    const lookOf = () => M.presetOf(P.getAppearance(), loadProfile());
    // the window starts on the 32-inch display (id 3)
    P.handleDisplayChanged({ id: '3', zoom: 1 });
    assert.equal(lookOf(), 'standard');
    // dragged onto the TV (id 7) — nothing remembered there yet, nothing changes
    P.handleDisplayChanged({ id: '7', zoom: 1 });
    assert.equal(lookOf(), 'standard');
    await P.applyPreset('tv');
    assert.equal(lookOf(), 'tv');
    // back to the desk: its own (standard) look returns
    assert.equal(P.handleDisplayChanged({ id: '3', zoom: 1 }), true);
    assert.equal(lookOf(), 'standard');
    assert.equal(env.vars['--num-scale'], undefined);
    // to the TV again: the TV look comes back BY ITSELF
    assert.equal(P.handleDisplayChanged({ id: '7', zoom: 1.5 }), true);
    assert.equal(lookOf(), 'tv');
    assert.equal(env.vars['--num-scale'], '1.3');
    assert.equal(P.getAppearance().surfaces, 'solid');
    // a third display nobody chose anything on: the TV look does not follow
    assert.equal(P.handleDisplayChanged({ id: '9', zoom: 1 }), true);
    assert.equal(lookOf(), 'standard');
    // junk ids are ignored
    assert.equal(P.handleDisplayChanged({ id: 'abc' }), false);
    assert.equal(P.cachedTextSize(), 1);
  } finally { env.restore(); }
});

// ── 5 · colour-blind service palette: numeric distinctness ─────────────────
// Same maths as the search that produced the palette: oklch → linear sRGB →
// Machado (2009) severity-1 deuteranopia / protanopia → OKLab distance.
function oklchToLinear(L, C, h) {
  const a = C * Math.cos(h * Math.PI / 180); const b = C * Math.sin(h * Math.PI / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
}
function toOklab(rgb) {
  const [r, g, b] = rgb.map((c) => Math.max(0, Math.min(1, c)));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
const DEUT = [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]];
const PROT = [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]];
const mul = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
function views(c) {
  const lin = oklchToLinear(...c);
  return [toOklab(lin), toOklab(mul(DEUT, lin)), toOklab(mul(PROT, lin))];
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const minDist = (c1, c2) => Math.min(...views(c1).map((v, i) => dist(v, views(c2)[i])));
function parseBlock(css, selector) {
  const i = css.indexOf(selector + ' {');
  assert.ok(i >= 0, `${selector} block present`);
  const body = css.slice(i, css.indexOf('}', i));
  const out = {};
  for (const m of body.matchAll(/--pf-([a-z]+):\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/g)) out[m[1]] = [Number(m[2]), Number(m[3]), Number(m[4])];
  return out;
}
const PF = read('styles', '06-platform-hues.css');
const SERVICES = ['instagram', 'facebook', 'tiktok', 'youtube', 'x', 'spotify', 'apple', 'amazon', 'pandora', 'soundcloud', 'youtubemusic', 'twitch'];

for (const [mode, selector] of [['light', 'html[data-cvd="on"]'], ['dark', 'html[data-cvd="on"][data-mode="dark"]']]) {
  test(`colour-blind palette (${mode}): all twelve services stay apart, normal / deuteranopia / protanopia`, () => {
    const pal = parseBlock(PF, selector);
    assert.deepEqual(Object.keys(pal).sort(), [...SERVICES].sort());
    let worst = Infinity;
    for (let i = 0; i < SERVICES.length; i++) {
      for (let j = i + 1; j < SERVICES.length; j++) worst = Math.min(worst, minDist(pal[SERVICES[i]], pal[SERVICES[j]]));
    }
    assert.ok(worst >= 0.055, `the closest pair is ${worst.toFixed(3)} apart (need >= 0.055 OKLab)`);
    // The pair red-green blindness merges: Spotify green vs YouTube red.
    assert.ok(minDist(pal.spotify, pal.youtube) >= 0.12, `Spotify vs YouTube ${minDist(pal.spotify, pal.youtube).toFixed(3)}`);
    // lightness stays inside the band that clears 3:1 on the substrate.
    for (const s of SERVICES) {
      const L = pal[s][0];
      if (mode === 'light') assert.ok(L >= 0.35 && L <= 0.55, `${s} L ${L}`);
      else assert.ok(L >= 0.66 && L <= 0.85, `${s} L ${L}`);
    }
  });
}

test('the standard table really is the problem the block fixes (Spotify vs YouTube under red-green blindness)', () => {
  const light = parseBlock(PF, ':root');
  const std = minDist(light.spotify, light.youtube);
  const cvd = minDist(parseBlock(PF, 'html[data-cvd="on"]').spotify, parseBlock(PF, 'html[data-cvd="on"]').youtube);
  assert.ok(cvd > std * 1.5, `colour-blind pair distance ${cvd.toFixed(3)} beats the standard ${std.toFixed(3)}`);
});

test('the kernel adds shapes, a dash and an end label when html[data-cvd] is on', async () => {
  const env = installEnv();
  try {
    const { renderChart } = await import(url('components', 'chart-kernel.js'));
    const days = ['2026-09-01', '2026-09-08', '2026-09-15', '2026-09-22'];
    const mk = (platform, vals) => ({ id: platform, label: platform, noun: 'listeners', platform, metricKind: 'cumulative', points: days.map((t, i) => ({ t, v: vals[i], source: 'captured' })) });
    const series = [mk('spotify', [10, 20, 30, 40]), mk('youtube', [15, 18, 25, 33])];
    const opts = { legend: false, table: false, footer: false, inspectable: false, now: '2026-09-22' };
    const off = renderChart(series, opts);
    env.dataset.cvd = 'on';
    const on = renderChart(series, opts);
    assert.ok(!off.includes('ck-endlabel'));
    assert.ok(on.includes('ck-endlabel'), 'direct end labels');
    assert.ok(/<path d="M[^"]*Z"/.test(on.replace(off, '')) || on.length > off.length, 'extra marker shapes are drawn');
    assert.ok(on.includes('class="ck-line"'));
  } finally { env.restore(); }
});

// ── 6 · the sheet and the Settings rows: escaping, no inline handlers ──────
test('the Customizer sheet renders escaped, delegated markup only', async () => {
  const env = installEnv();
  try {
    const C = await import(url('overlays', 'customizer.js'));
    const html = C.renderCustomizerSheet({ snap: {}, dirty: true, zoom: 1.25, openerSel: '<b>"x"</b>' });
    assert.ok(html.includes('role="dialog"') && html.includes('aria-modal="true"'));
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no inline handlers');
    assert.ok(!/<script/i.test(html));
    for (const a of ['cz-set', 'cz-preset', 'cz-reset', 'cz-revert', 'cz-done', 'cz-text', 'cz-cvd']) assert.ok(html.includes(`data-action="${a}"`), a);
    assert.ok(!html.includes('<b>"x"</b>'), 'the opener selector never reaches the markup');
    // the three presets are radios; exactly one is on
    assert.equal((html.match(/class="cz-pc( is-on)?"/g) || []).length, 3);
    assert.ok(html.includes('data-value="1.75"') && !html.includes('data-value="2"'), 'no 200% step');
    assert.ok(html.includes('aria-label="Text size"'));
    // Room view pairs with the TV preset only
    assert.ok(!html.includes('cz-room-view'));
    const P = await import(url('components', 'appearance-panel.js'));
    await P.applyPreset('tv');
    const tvHtml = C.renderCustomizerSheet({ snap: {}, dirty: true, zoom: 1.5, openerSel: null });
    assert.ok(tvHtml.includes('data-action="cz-room-view"') && tvHtml.includes('Open Room view'));
    assert.equal(C.renderCustomizerSheet(null), '');
    // Revert is disabled until something changed
    assert.ok(/data-action="cz-revert" disabled/.test(C.renderCustomizerSheet({ snap: {}, dirty: false, zoom: 1, openerSel: null })));
  } finally { env.restore(); }
});

test('Customizer actions: routing, Esc-style revert, Done keeps', async () => {
  const env = installEnv();
  try {
    const C = await import(url('overlays', 'customizer.js'));
    const P = await import(url('components', 'appearance-panel.js'));
    P.resetAppearance();
    const ctx = { customizer: null, _render() {} };
    C.openCustomizer(ctx);
    assert.ok(ctx.customizer && ctx.customizer.snap);
    C.actions['cz-set']({ dataset: { key: 'numScale', value: '1.3' } }, ctx, 'click');
    assert.equal(P.getAppearance().numScale, 1.3);
    assert.equal(ctx.customizer.dirty, true);
    C.actions['cz-set']({ dataset: { key: 'numScale', value: 'nope' } }, ctx, 'click');
    assert.equal(P.getAppearance().numScale, 1, 'a bad value snaps to the default');
    C.actions['cz-set']({ dataset: { key: 'bogus', value: 'x' } }, ctx, 'click');
    await C.actions['cz-text']({ dataset: { value: '2' } }, ctx, 'click');
    assert.ok(!env.zoomCalls.includes(2), 'no 200% is ever requested');
    await C.actions['cz-text']({ dataset: { value: '1.75' } }, ctx, 'click');
    assert.equal(env.zoomCalls.at(-1), 1.75);
    C.actions['cz-set']({ dataset: { key: 'numScale', value: '1.3' } }, ctx, 'click');
    await C.closeCustomizer(ctx, { revert: true });
    assert.equal(ctx.customizer, null);
    assert.equal(P.getAppearance().numScale, 1, 'Esc reverted');
    assert.equal(env.zoomCalls.at(-1), 1, 'and put the Text size back');
    C.openCustomizer(ctx);
    C.actions['cz-set']({ dataset: { key: 'numScale', value: '1.15' } }, ctx, 'click');
    await C.closeCustomizer(ctx, { revert: false });
    assert.equal(P.getAppearance().numScale, 1.15, 'Done keeps');
  } finally { env.restore(); }
});

test('Settings › Appearance: four preview rows, then More… (collapsed by default)', async () => {
  const env = installEnv();
  try {
    const A = await import(url('screens', 'settings', 'sections', 'appearance.js'));
    const closed = A.renderAppearanceSection(null, { settingsDisc: {} });
    assert.equal((closed.match(/class="apm-row"/g) || []).length, 4);
    for (const label of ['Theme', 'Accent', 'Surfaces', 'Text size']) assert.ok(closed.includes(`>${label}</div>`), label);
    assert.ok(closed.includes('data-action="ap-theme"'));
    assert.equal((closed.match(/data-action="cz-set" data-key="glass"/g) || []).length, 3, 'three Surfaces tiles');
    assert.ok(closed.includes('data-action="cz-text"'));
    assert.ok(!closed.includes('data-value="2"'), 'no 200% step');
    assert.ok(/aria-expanded="false"[^>]*aria-controls="apset-more-body"/.test(closed), 'More… is a collapsed disclosure');
    const open = A.renderAppearanceSection(null, { settingsDisc: { 'ap-more': true } });
    assert.ok(/aria-expanded="true"[^>]*aria-controls="apset-more-body"/.test(open));
    for (const v of ['customizer-open', 'cz-preset', 'ap-contrast', 'set-liveliness', 'ap-density', 'ap-palette', 'ap-reset']) assert.ok(open.includes(`data-action="${v}"`), v);
    assert.ok(!open.includes('data-action="ap-transparency"'), 'the duplicate Sidebar & toolbar row is gone');
    assert.ok(/<input type="range"[^>]*data-action="set-liveliness"/.test(open), 'Motion is the Liveliness slider');
    assert.ok(open.includes('>Fades only</li>'), 'Motion offers Fades only (stored as reduced)');
    assert.ok(!/\son[a-z]+\s*=/i.test(open), 'no inline handlers');
  } finally { env.restore(); }
});

// ── 7 · token + style contracts ─────────────────────────────────────────────
test('token defaults: every new token exists at a no-op value and the ladder reads through it', () => {
  const css = read('styles', '01-tokens.css');
  const d = (n) => (css.match(new RegExp('--' + n + ':\\s*([^;]+);')) || [])[1].trim();
  assert.equal(d('num-scale'), '1');
  assert.equal(d('lh-scale'), '1');
  assert.equal(d('hit'), '28px');
  assert.equal(d('hit-x'), 'calc(var(--hit) - 28px)');
  assert.equal(d('chart-line-k'), '1');
  assert.equal(d('chart-line-w'), 'calc(2.25px * var(--chart-line-k))');
  assert.equal(d('chart-grid-w'), '1px');
  assert.equal(d('motion-distance'), '1');
  assert.equal(d('fs-figure'), 'calc(40px * var(--num-scale))');
  assert.equal(d('fs-num'), 'calc(15px * var(--num-scale))');
  assert.equal(d('lh-body'), 'calc(1.50 * var(--lh-scale))');
  assert.equal(d('lh-label'), 'calc(1.38 * var(--lh-scale))');
  assert.equal(d('lh-meta'), 'calc(1.32 * var(--lh-scale))');
  // display / title / num leading stay fixed: tight headings are part of the design.
  assert.equal(d('lh-display'), '1.02');
  assert.equal(d('lh-num'), '1.20');
});

test('the dials are consumed: targets, figures, line weight, travel', () => {
  const base = read('styles', '00-base.css');
  // the button rung is the --ctl-h token (32px since 1.9, PLAN-1.9 §5.3), still grown by --hit-x
  assert.match(base, /\.btn,\s*\.btn-ghost\s*\{[^}]*height:\s*calc\(var\(--ctl-h\) \+ var\(--hit-x\)\)/);
  assert.match(base, /--ctl-h:\s*32px;/);
  assert.match(base, /padding:\s*calc\(5px \+ var\(--hit-x\) \/ 2\) 10px/);
  assert.match(read('styles', '03-sidebar.css'), /min-height:\s*calc\(32px \+ var\(--hit-x\)\)/);
  assert.match(read('styles', '20-settings.css'), /\.sn-segb\s*\{[^}]*min-height:\s*calc\(24px \+ var\(--hit-x\)\)/);
  assert.match(read('styles', '20-connections.css'), /\.cx-cd__big\s*\{\s*font-size:\s*var\(--fs-figure\)/);
  const k = read('styles', '12-chart-kernel.css');
  assert.match(k, /\.ln-path\s*\{\s*stroke-width:\s*calc\(var\(--sw, 2\.25px\) \* var\(--chart-line-k\)\)/);
  assert.match(k, /\.ck-line\s*\{\s*stroke-width:\s*calc\(2px \* var\(--chart-line-k\)\)/);
  assert.match(k, /\.ck-grid\s*\{\s*stroke-width:\s*var\(--chart-grid-w\)/);
  assert.match(read('components', 'chart-lines.js'), /style="--sw:\$\{Number\(sr\.sw\) \|\| 2\.25\}px"/);
});

test('30-customizer.css: tokens only, >= 12px, no capitals, no glass on content', () => {
  const css = read('styles', '30-customizer.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of css.matchAll(/font-size:\s*([\d.]+)px/g)) assert.ok(Number(m[1]) >= 12, `font-size ${m[0]}`);
  for (const m of css.matchAll(/font:[^;]*?([\d.]+)px\//g)) assert.ok(Number(m[1]) >= 12, `font ${m[0]}`);
  assert.ok(!/text-transform:\s*uppercase/.test(css));
  assert.ok(!/backdrop-filter/.test(css), 'the sheet and its preview are solid: glass never sits on content');
  assert.ok(/forced-colors:\s*active/.test(css) && /prefers-reduced-motion:\s*reduce/.test(css));
});

test('the bundle carries the new blocks (npm run build:css)', () => {
  const bundle = read('styles.css');
  for (const needle of ['--chart-line-k', 'html[data-motion="reduced"]', 'html[data-cvd="on"]', '.cz-modal', '--hit-x']) assert.ok(bundle.includes(needle), needle);
});

// ── 8 · the main-process half ───────────────────────────────────────────────
test('main: View › Customize… sends the menu command; the Text size channel and display event exist', () => {
  const M = require('../electron/app-menu.js');
  const { CHANNELS } = require('../electron/ipc-contract.js');
  assert.equal(M.MENU_COMMANDS.CUSTOMIZE, 'customize');
  let sent = null;
  const tpl = M.buildMenuTemplate({ isPackaged: true, actions: { customize: () => { sent = 'customize'; } } });
  const view = tpl.find((m) => m.label === 'View');
  const item = view.submenu.find((i) => i.id === 'view-customize');
  assert.ok(item && item.label === 'Customize…');
  item.click();
  assert.equal(sent, 'customize');
  assert.deepEqual({ ...CHANNELS.TEXT_SIZE }, { GET: 'text-size:get', SET: 'text-size:set' });
});

test('main: setTextSize snaps onto the ladder, persists per display, and tells the renderer which display it is on', async () => {
  const M = require('../electron/app-menu.js');
  const { CHANNELS } = require('../electron/ipc-contract.js');
  let disk = {};
  const js = [];
  const wc = {
    zoom: 1,
    getZoomFactor() { return this.zoom; },
    setZoomFactor(z) { this.zoom = z; },
    setVisualZoomLevelLimits() {},
    isLoading: () => false,
    executeJavaScript: async (code) => { js.push(code); return '1'; },
    send() {},
    on() {},
  };
  const win = { webContents: wc, display: 7, getBounds: () => ({}), isDestroyed: () => false, show() {}, focus() {}, setWindowButtonPosition() {}, on() {} };
  const ctl = M.createAppMenu({
    electron: { screen: { getDisplayMatching: () => ({ id: win.display }), on() {} }, Menu: null },
    platform: 'darwin',
    getMainWindow: () => win,
    loadSettings: () => JSON.parse(JSON.stringify(disk)),
    savePartialSettings: async (patch) => { disk = { ...disk, ...patch }; return { success: true }; },
    channels: CHANNELS,
    timers: { setTimeout: (fn) => { setImmediate(fn); return 1; }, clearTimeout() {} },
  });
  assert.equal(await ctl.setTextSize(1.5), 1.5);
  assert.equal(await ctl.setTextSize(1.6), 1.5, 'an off-ladder factor snaps to the nearest step');
  assert.deepEqual(disk.textZoomByDisplay, { 7: 1.5 });
  assert.deepEqual(ctl.readTextSize(), { factor: 1.5, displayId: '7' });
  const last = js.at(-1);
  assert.match(last, /dataset\.saDisplay='7'/);
  assert.match(last, /sa:display-changed/);
  assert.match(last, /zoom:1\.5/);
  // a hostile display id never reaches the injected script
  win.display = "1');alert(1);//";
  js.length = 0;
  ctl.applyZoom(win);
  assert.ok(!js.some((c) => c.includes('alert')), 'display ids are validated before they are injected');
});
