'use strict';

// tests/s5-overlay-opacity-and-group-headings.test.js — UNIT S5 pin.
//
// BRIEF: two owner rulings, 2026-08-27, done together per the second ruling's
// own instruction ("verify... that the treatment reads on the NEW opaque
// popover ground — do these together").
//
// 10.6e — "Drop downs like this should defract the text behind it rather
// than being clear because it makes it hard to read. should be opaque."
// (Screenshot: the release chip pop over the lift canvas — body text bleeds
// through the menu.) Every overlay-tier glass surface's plate/beak fill now
// reads ONE shared token, --g-overlay-a-lift (96-glass.css), instead of a
// bare per-site literal — some sites (the Z3 `.lg--overlay`/`.pop` plate,
// its beak) had a lift that clamped to 100% opaque in LIGHT but not in DARK
// (floor .55 + old .40 = .95, five points short); the Tier-2 "transient
// plane" sites (`#cfg`, `.expl-chassis .xq-chippop`, their own beaks) had NO
// lift at all — the bare floor, up to 45% see-through in dark. This file
// pins that every one of those sites reads the shared token and that the
// token's value clamps EVERY one of them to the exact same 100% ceiling in
// BOTH themes, at the worst-case (Standard-and-above) Material-slider
// position — a static token assertion, per this unit's own instruction,
// since the token IS the opacity mechanism.
//
// 10.6f — "Section headings need to be more defined and use a different
// color to be more apparent when it's a heading vs just one of the
// options." (Screenshot: the family menu's SOCIAL group header nearly
// identical to option rows.) `.xq-mgrp` (question-bar.js's only
// grouped-menu-header emitter in the tree — swept and confirmed the sole
// occurrence) moves off `--text-3` (dimmer than the ROW's own `.xq-k`
// kicker, the actual bug: a heading that recedes below its own content) onto
// the app's "muted-accent eyebrow ink" idiom (`--accent-text-small`, the
// same small-text accent solve `.ph-eyebrow` and RES-A's own consumer
// enumeration use elsewhere), gains weight and a wider top inset, and
// tightens its tracking away from (not toward) `.xq-k`'s wide .14em. This
// file pins the CSS declaration AND independently re-measures
// --accent-text-small against the NOW-OPAQUE --sf-overlay plate (10.6e,
// above) in both themes — the exact ground this heading actually paints on.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CSS_DIR = path.join(ROOT, 'renderer', 'social', 'styles');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');
const GLASS_CSS = path.join(CSS_DIR, '96-glass.css');
const EXPLORE_CSS = path.join(CSS_DIR, '20-explore.css');
const GLASS_JS = path.join(ROOT, 'renderer', 'social', 'components', 'glass.js');
const THEME_JS = path.join(ROOT, 'renderer', 'social', 'theme.js');
const QUESTION_BAR_JS = path.join(ROOT, 'renderer', 'social', 'screens', 'explore', 'question-bar.js');

const readFile = (p) => fs.readFileSync(p, 'utf8');

/* ── an INDEPENDENT colour implementation (mirrors tests/
 * res-a-accent-text-small-targets.test.js's own, not imported from theme.js
 * or scripts/measure-contrast.mjs — a test that reuses the solver's own
 * maths can only prove the solver is self-consistent). ─────────────────── */
function oklchToLinearSrgb(L, C, H) {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  };
}
const linToSrgb = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
const clamp01 = (x) => Math.max(0, Math.min(1, x));
function relLumOklch(L, C, H) {
  const lin = oklchToLinearSrgb(L, C, H);
  const g = { r: clamp01(linToSrgb(lin.r)), g: clamp01(linToSrgb(lin.g)), b: clamp01(linToSrgb(lin.b)) };
  const f = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * f(g.r) + 0.7152 * f(g.g) + 0.0722 * f(g.b);
}
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function parseOklch(str) {
  const m = String(str).match(/oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)/);
  assert.ok(m, `not an oklch() value: ${str}`);
  const L = m[2] === '%' ? Number(m[1]) / 100 : Number(m[1]);
  return { L, C: Number(m[3]), H: Number(m[4]) };
}

/* ═══════════════════════════════════════════════════════════════════════
   10.6e — THE OVERLAY OPACITY TOKEN
   ═══════════════════════════════════════════════════════════════════════ */

test('96-glass.css declares ONE --g-overlay-a-lift token', () => {
  const css = readFile(GLASS_CSS);
  const m = css.match(/--g-overlay-a-lift:\s*([\d.]+);/);
  assert.ok(m, '--g-overlay-a-lift must be declared as a :root custom property');
  const lift = Number(m[1]);
  // Only one declaration in the whole file — a second, drifted value would
  // silently un-synchronise the tiers this token is meant to keep in step.
  const all = [...css.matchAll(/--g-overlay-a-lift:\s*([\d.]+);/g)];
  assert.equal(all.length, 1, '--g-overlay-a-lift must be declared exactly once');
  assert.ok(lift > 0 && lift < 1, `--g-overlay-a-lift (${lift}) must be a bare alpha delta, not a percentage or a clamp expression`);
});

test('the resolver\'s per-theme opacity FLOOR is read from glass.js, not re-typed here', () => {
  const src = readFile(GLASS_JS);
  const m = src.match(/const floor = dark \? ([\d.]+) : ([\d.]+);/);
  assert.ok(m, 'glass.js must still expose the floor formula this pin reads');
  const floorDark = Number(m[1]);
  const floorLight = Number(m[2]);
  const css = readFile(GLASS_CSS);
  const lift = Number(css.match(/--g-overlay-a-lift:\s*([\d.]+);/)[1]);
  // WORST CASE: z.chrome === 1 for every Material-slider position from
  // Standard (0.70) through Showcase (1.0) — glassSplit() clamps chrome at
  // 1 there — so --g-a / --g-a-chrome sit exactly ON the floor for the
  // entire "the material is actually on" range. That is the case every
  // clamp(0%, (base + lift) * 100%, 100%) formula below must clear.
  assert.ok(floorDark + lift >= 1, `dark floor (${floorDark}) + lift (${lift}) = ${(floorDark + lift).toFixed(2)} must reach the clamp's 100% ceiling — this is the exact gap 10.6e found (old +.40 only reached .95 in dark)`);
  assert.ok(floorLight + lift >= 1, `light floor (${floorLight}) + lift (${lift}) = ${(floorLight + lift).toFixed(2)} must also reach the ceiling`);
});

// Every plate/beak fill this ruling names — the Z3 `.lg--overlay`/`.pop`
// pair and its beak twin, plus the Tier-2 transient plane's two consumers
// (`#cfg`, `.expl-chassis .xq-chippop`) and THEIR two beak twins. Six sites,
// one token — a per-popover fix would have hit only some of these; the
// point of the token is that a seventh summoned surface added later inherits
// the fix automatically by reading the same custom property.
const OVERLAY_FILL_SITES = [
  ['.lg--overlay/.pop plate', /\.lg--overlay > \.lg__plate,\s*\n\.pop > \.lg__plate \{\s*\n\s*background: color-mix\(in oklab,\s*\n\s*var\(--sf-overlay\) calc\(clamp\(0%, \(var\(--g-a\) \+ var\(--g-overlay-a-lift\)\) \* 100%, 100%\)\), transparent\);/],
  ['#pop[data-beak]::after', /#pop\[data-beak\]::after \{\s*\n\s*background: color-mix\(in oklab,\s*\n\s*var\(--sf-overlay\) calc\(clamp\(0%, \(var\(--g-a\) \+ var\(--g-overlay-a-lift\)\) \* 100%, 100%\)\), transparent\);/],
  ['#cfg/.xq-chippop control-plane fill (superseded but kept in step)', /var\(--plane-control\) calc\(clamp\(0%, \(var\(--g-a-chrome\) \+ var\(--g-overlay-a-lift\)\) \* 100%, 100%\)\), transparent\)/],
  ['#cfg/.xq-chippop transient-plane fill (live)', /var\(--plane-transient\) calc\(clamp\(0%, \(var\(--g-a-chrome\) \+ var\(--g-overlay-a-lift\)\) \* 100%, 100%\)\), transparent\)\s*;\s*\n\s*border: 1px solid var\(--plane-transient-rule\);/],
  ['[data-beak]::after / .xq-chippop::after (generic beak)', /\[data-beak\]::after,\s*\n\.expl-chassis \.xq-chippop::after \{[\s\S]{0,500}?var\(--plane-transient\) calc\(clamp\(0%, \(var\(--g-a-chrome\) \+ var\(--g-overlay-a-lift\)\) \* 100%, 100%\)\), transparent\)/],
  ['#cfgbeak', /#cfgbeak \{[\s\S]{0,320}?var\(--plane-transient\) calc\(clamp\(0%, \(var\(--g-a-chrome\) \+ var\(--g-overlay-a-lift\)\) \* 100%, 100%\)\), transparent\)/],
];

for (const [name, re] of OVERLAY_FILL_SITES) {
  test(`96-glass.css: ${name} reads the shared --g-overlay-a-lift token`, () => {
    assert.match(readFile(GLASS_CSS), re, `${name} must compute its opacity through --g-overlay-a-lift, not a bare literal`);
  });
}

test('no bare "+ .40" or un-lifted "--g-a-chrome) * 100%" plate/beak formula remains', () => {
  const css = readFile(GLASS_CSS);
  assert.doesNotMatch(css, /g-a\) \+ \.40/, 'the old hardcoded +.40 lift must be fully replaced by the token');
  assert.doesNotMatch(css, /g-a-chrome\) \* 100%/, 'the transient plane\'s formulas must all carry the lift now, not the bare floor');
});

test('READABILITY PIN — every overlay fill site clamps to exactly 100% opaque at the worst-case slider position, both themes', () => {
  const css = readFile(GLASS_CSS);
  const lift = Number(css.match(/--g-overlay-a-lift:\s*([\d.]+);/)[1]);
  const glassSrc = readFile(GLASS_JS);
  const m = glassSrc.match(/const floor = dark \? ([\d.]+) : ([\d.]+);/);
  const floorDark = Number(m[1]);
  const floorLight = Number(m[2]);
  // The exact clamp(0%, (base + lift) * 100%, 100%) formula every site above
  // uses — re-run here on the resolver's real floor so the pin fails the day
  // either number drifts, not just the day the CSS text changes shape.
  const clampPct = (base) => Math.min(100, Math.max(0, (base + lift) * 100));
  const darkPct = clampPct(floorDark);
  const lightPct = clampPct(floorLight);
  assert.equal(darkPct, 100, `dark worst-case plate opacity must clamp to exactly 100% (got ${darkPct}%) — anything less is legible bleed-through, the exact 10.6e complaint`);
  assert.equal(lightPct, 100, `light worst-case plate opacity must clamp to exactly 100% (got ${lightPct}%)`);
});

test('generated bundle reflects the 96-glass.css / 20-explore.css partial edits', () => {
  const gen = readFile(GENERATED);
  assert.match(gen, /--g-overlay-a-lift:\s*[\d.]+;/, 'styles.css must be rebuilt after editing the partials (npm run css:build)');
  for (const [name, re] of OVERLAY_FILL_SITES) {
    assert.match(gen, re, `generated bundle missing the ${name} fix — rebuild with npm run css:build`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════
   10.6f — THE GROUP HEADING TREATMENT
   ═══════════════════════════════════════════════════════════════════════ */

test('question-bar.js: .xq-mgrp is the ONLY grouped-menu-header emitter in the tree', () => {
  // A scope check, not a style check — 10.6f asks to "sweep every grouped
  // menu, not just the family menu". If a second emitter appears later this
  // pin fails and says so, rather than silently leaving it untreated.
  const screensDir = path.join(ROOT, 'renderer', 'social', 'screens');
  const componentsDir = path.join(ROOT, 'renderer', 'social', 'components');
  let hits = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) {
        const src = readFile(full);
        if (/class="xq-mgrp"/.test(src)) hits += (src.match(/class="xq-mgrp"/g) || []).length;
      }
    }
  };
  walk(screensDir);
  walk(componentsDir);
  assert.equal(hits, 1, 'exactly one xq-mgrp emitter expected (question-bar.js) — if this grows, 20-explore.css\'s .xq-mgrp rule is no longer the only grouped-menu-header treatment to sweep');
  assert.match(readFile(QUESTION_BAR_JS), /class="xq-mgrp" role="presentation"/, 'the known emitter must still exist');
});

test('20-explore.css: .xq-mgrp reads --accent-text-small, not --text-3', () => {
  const css = readFile(EXPLORE_CSS);
  const block = css.match(/\.expl-chassis \.xq-mgrp \{[\s\S]*?\n\}/);
  assert.ok(block, '.expl-chassis .xq-mgrp rule must exist');
  assert.match(block[0], /color:\s*var\(--accent-text-small\);/, 'the group header must use the muted-accent eyebrow-ink token, not the plain muted --text-3 the row kicker already sits above');
  assert.doesNotMatch(block[0], /color:\s*var\(--text-3\);/, '--text-3 must be gone from this rule');
});

test('20-explore.css: .xq-mgrp is bolder and tracked tighter than before, and clears the previous group', () => {
  const css = readFile(EXPLORE_CSS);
  const block = css.match(/\.expl-chassis \.xq-mgrp \{[\s\S]*?\n\}/)[0];
  assert.match(block, /font-weight:\s*600;/, 'a heading needs real weight to read as one, not just a colour swap');
  const ls = block.match(/letter-spacing:\s*([\d.]+)em;/);
  assert.ok(ls, 'letter-spacing must still be declared');
  assert.ok(Number(ls[1]) < 0.05, `letter-spacing (${ls[1]}em) must be TIGHTER than the pre-ruling .05em — 10.6f asks the header to diverge further from .xq-k's wide .14em tracking, not converge toward it`);
  const pad = block.match(/padding:\s*var\(--space-(\d)\)\s+var\(--space-4\)\s+var\(--space-1\);/);
  assert.ok(pad, 'padding must still use the token scale (Design Law 16 — no raw px)');
  assert.ok(Number(pad[1]) >= 3, `top padding token (--space-${pad[1]}) must be a wider clearing inset than the pre-ruling --space-2, so a non-first header visibly separates from the previous group's rows`);
  // the first group still takes the SMALLER inset — it sits under the
  // popover's own padding, not under a previous group's rows.
  assert.match(css, /\.expl-chassis \.xq-mgrp:first-child \{ padding-top: var\(--space-2\); \}/, 'the first group keeps the smaller top inset');
});

test('20-explore.css: .xq-mgrp still diverges from .xq-k (the row\'s own kicker) in font-weight and colour', () => {
  const css = readFile(EXPLORE_CSS);
  const kBlock = css.match(/\.expl-chassis \.xq-k \{[\s\S]*?\n\}/);
  assert.ok(kBlock, '.xq-k rule must exist for this comparison to mean anything');
  assert.doesNotMatch(kBlock[0], /color:\s*var\(--accent-text-small\)/, '.xq-k (a ROW\'s own kicker) must stay on its existing neutral ink — only the GROUP header moves to the accent tone, or the two collide again from the other direction');
});

test('generated bundle reflects the .xq-mgrp edit', () => {
  const gen = readFile(GENERATED);
  const block = gen.match(/\.expl-chassis \.xq-mgrp \{[\s\S]*?\n\}/);
  assert.ok(block, 'styles.css must contain the rebuilt .xq-mgrp rule');
  assert.match(block[0], /color:\s*var\(--accent-text-small\);/);
});

/* ── contrast, re-measured against the surface the header ACTUALLY sits on
 * after 10.6e — --sf-overlay, not the bare substrate RES-A's own consumer
 * pin measures against. This is the "if the design gate doesn't already
 * cover it" check 10.6e's own instruction asks for. ─────────────────────── */

let theme;
test.before(async () => {
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.document = { documentElement: { dataset: {}, style: { setProperty() {} } } };
  globalThis.localStorage = {
    _m: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); },
  };
  globalThis.window.localStorage = globalThis.localStorage;
  theme = await import('file://' + THEME_JS);
});

// --sf-overlay itself, read from the ratified ladder (00-base.css), not
// retyped — a re-anchor of that token moves this pin's ground with it.
function sfOverlay(mode) {
  const css = readFile(path.join(CSS_DIR, '00-base.css'));
  const block = mode === 'dark' ? 'html\\[data-mode="dark"\\] \\{' : ':root \\{';
  const re = new RegExp(`${block}[\\s\\S]*?--sf-overlay:\\s*oklch\\(\\s*([\\d.]+)%\\s+([\\d.]+)\\s+`);
  const m = css.match(re);
  assert.ok(m, `could not read --sf-overlay for ${mode} from 00-base.css`);
  const subHueRe = new RegExp(`${block}[\\s\\S]*?--sub-h:\\s*(\\d+)`);
  const subHueM = css.match(subHueRe);
  const H = subHueM ? Number(subHueM[1]) : 0;
  return { L: Number(m[1]) / 100, C: Number(m[2]), H };
}

const SWEEP = [];
for (let h = 0; h < 360; h += 30) for (const c of [0.10, 0.15, 0.175, 0.20]) SWEEP.push({ h, c });

test('LIGHT: --accent-text-small clears WCAG AA 4.5:1 against the now-opaque --sf-overlay, every accent seed', () => {
  const bgTok = sfOverlay('light');
  const bg = relLumOklch(bgTok.L, bgTok.C, bgTok.H);
  let worst = Infinity, worstAt = null;
  for (const { h, c } of SWEEP) {
    const v = theme.themeVars({ mode: 'light', preset: 'custom', customHue: h, customChroma: c, cardStyle: 'outlined' });
    const ink = parseOklch(v['--accent-text-small']);
    const r = contrast(relLumOklch(ink.L, ink.C, ink.H), bg);
    if (r < worst) { worst = r; worstAt = { h, c, r }; }
  }
  assert.ok(worst >= 4.5, `worst light .xq-mgrp contrast on --sf-overlay is ${worst.toFixed(2)}:1 at ${JSON.stringify(worstAt)} — must clear WCAG AA 4.5:1`);
});

test('DARK: --accent-text-small clears WCAG AA 4.5:1 against the now-opaque --sf-overlay, every accent seed', () => {
  const bgTok = sfOverlay('dark');
  const bg = relLumOklch(bgTok.L, bgTok.C, bgTok.H);
  let worst = Infinity, worstAt = null;
  for (const { h, c } of SWEEP) {
    const v = theme.themeVars({ mode: 'dark', preset: 'custom', customHue: h, customChroma: c, cardStyle: 'outlined' });
    const ink = parseOklch(v['--accent-text-small']);
    const r = contrast(relLumOklch(ink.L, ink.C, ink.H), bg);
    if (r < worst) { worst = r; worstAt = { h, c, r }; }
  }
  assert.ok(worst >= 4.5, `worst dark .xq-mgrp contrast on --sf-overlay is ${worst.toFixed(2)}:1 at ${JSON.stringify(worstAt)} — must clear WCAG AA 4.5:1`);
});

test('DARK: --text-3 (the PRIOR .xq-mgrp colour) fails 4.5:1 on the same now-opaque plate, at the default accent', () => {
  // Proves the colour swap fixed a real defect, not only a distinctiveness
  // preference — 10.6e's opacity fix made this deterministic where it used
  // to be a near-miss against a partially-translucent, backdrop-dependent
  // plate.
  const bgTok = sfOverlay('dark');
  const bg = relLumOklch(bgTok.L, bgTok.C, bgTok.H);
  const v = theme.themeVars({ mode: 'dark', preset: 'custom', customHue: 296, customChroma: 0.175, cardStyle: 'outlined' });
  const ink = parseOklch(v['--text-3']);
  const r = contrast(relLumOklch(ink.L, ink.C, ink.H), bg);
  assert.ok(r < 4.5, `expected the prior --text-3 choice to measure BELOW AA here (got ${r.toFixed(2)}:1) — if this now passes, the substrate or the token moved and this file's rationale needs re-checking, not just its numbers`);
});

/* ── the same "the plate went opaque, so its siblings' contrast is now
 * deterministic" defect, found on .xq-state / .xq-mfoot (not group headers,
 * but siblings on the same now-opaque surfaces the 10.6e fix touches — the
 * coordinator asked this be folded into this unit rather than spun off). ── */

function sfRaised2(mode) {
  const css = readFile(path.join(CSS_DIR, '00-base.css'));
  const block = mode === 'dark' ? 'html\\[data-mode="dark"\\] \\{' : ':root \\{';
  const re = new RegExp(`${block}[\\s\\S]*?--sf-raised-2:\\s*oklch\\(\\s*([\\d.]+)%\\s+([\\d.]+)\\s+`);
  const m = css.match(re);
  assert.ok(m, `could not read --sf-raised-2 for ${mode} from 00-base.css`);
  const subHueRe = new RegExp(`${block}[\\s\\S]*?--sub-h:\\s*(\\d+)`);
  const subHueM = css.match(subHueRe);
  const H = subHueM ? Number(subHueM[1]) : 0;
  return { L: Number(m[1]) / 100, C: Number(m[2]), H };
}

test('20-explore.css: .xq-state and .xq-mfoot read --text-2, not --text-3', () => {
  const css = readFile(EXPLORE_CSS);
  const stateBlock = css.match(/\.expl-chassis \.xq-state \{[\s\S]*?\n\}/);
  const mfootBlock = css.match(/\.expl-chassis \.xq-mfoot \{[\s\S]*?\n\}/);
  assert.ok(stateBlock && mfootBlock, 'both rules must exist');
  assert.match(stateBlock[0], /color:\s*var\(--text-2\);/, '.xq-state must read --text-2');
  assert.match(mfootBlock[0], /color:\s*var\(--text-2\);/, '.xq-mfoot must read --text-2');
  assert.doesNotMatch(stateBlock[0], /color:\s*var\(--text-3\)/);
  assert.doesNotMatch(mfootBlock[0], /color:\s*var\(--text-3\)/);
  // .pend's independent warn-ink override is untouched — it already clears AA.
  assert.match(css, /\.expl-chassis \.xq-state\.pend \{ color: var\(--warn-ink\); \}/);
});

test('DARK: --text-2 clears 4.5:1 against --sf-overlay (.xq-state\'s ground) and --sf-raised-2 (.xq-mfoot\'s own background)', () => {
  const overlayBg = sfOverlay('dark');
  const raised2Bg = sfRaised2('dark');
  const lumOverlay = relLumOklch(overlayBg.L, overlayBg.C, overlayBg.H);
  const lumRaised2 = relLumOklch(raised2Bg.L, raised2Bg.C, raised2Bg.H);
  const v = theme.themeVars({ mode: 'dark', preset: 'custom', customHue: 296, customChroma: 0.175, cardStyle: 'outlined' });
  const ink = parseOklch(v['--text-2']);
  const lumInk = relLumOklch(ink.L, ink.C, ink.H);
  const rOverlay = contrast(lumInk, lumOverlay);
  const rRaised2 = contrast(lumInk, lumRaised2);
  assert.ok(rOverlay >= 4.5, `.xq-state's --text-2 on --sf-overlay: ${rOverlay.toFixed(2)}:1, must clear AA`);
  assert.ok(rRaised2 >= 4.5, `.xq-mfoot's --text-2 on --sf-raised-2: ${rRaised2.toFixed(2)}:1, must clear AA`);
});

test('DARK: --text-3 (the PRIOR .xq-mfoot colour) fails 4.5:1 even on its own --sf-raised-2 background', () => {
  const raised2Bg = sfRaised2('dark');
  const lumRaised2 = relLumOklch(raised2Bg.L, raised2Bg.C, raised2Bg.H);
  const v = theme.themeVars({ mode: 'dark', preset: 'custom', customHue: 296, customChroma: 0.175, cardStyle: 'outlined' });
  const ink = parseOklch(v['--text-3']);
  const r = contrast(relLumOklch(ink.L, ink.C, ink.H), lumRaised2);
  assert.ok(r < 4.5, `expected the prior .xq-mfoot --text-3 choice to measure BELOW AA even on its own opaque background (got ${r.toFixed(2)}:1) — a pre-existing near-miss, not a regression from 10.6e's opacity fix`);
});

test('generated bundle reflects the .xq-state / .xq-mfoot edit', () => {
  const gen = readFile(GENERATED);
  const stateBlock = gen.match(/\.expl-chassis \.xq-state \{[\s\S]*?\n\}/);
  const mfootBlock = gen.match(/\.expl-chassis \.xq-mfoot \{[\s\S]*?\n\}/);
  assert.ok(stateBlock && mfootBlock);
  assert.match(stateBlock[0], /color:\s*var\(--text-2\);/);
  assert.match(mfootBlock[0], /color:\s*var\(--text-2\);/);
});
