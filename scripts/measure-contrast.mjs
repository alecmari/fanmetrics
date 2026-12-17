#!/usr/bin/env node
/*
 * scripts/measure-contrast.mjs
 *
 * Reusable WCAG contrast auditor for the Fanmetrics theme substrate.
 * Written for W-THEME-T0 (Direction C "Signal", docs/v5-redesign/
 * THEME-REFRESH-OPTIONS.md) and intended to be reusable by later theme units
 * (e.g. T3) — do not fold this into a one-off script.
 *
 * What it does:
 *   1. Parses the `:root { ... }` custom-property block out of
 *      renderer/social/styles/00-base.css (the light-mode pre-paint
 *      fallback — the only substrate 00-base.css actually defines).
 *   2. Computes the equivalent DARK-mode semantic values by replicating
 *      renderer/social/theme.js's themeVars() dark-branch FORMULAS for the
 *      default ('indigo') preset at the new hue. This script does not import
 *      theme.js (kept dependency-free / reusable outside the app boot path);
 *      the formulas are transcribed by hand and must be kept in sync with
 *      theme.js if the dark-branch formulas change (T2's job).
 *   3. Converts every oklch(...) value to sRGB and prints the WCAG 2.1
 *      contrast ratio for every semantic-as-text pairing the design system
 *      actually renders: --text-1/2/3 on every surface, --good/--warn/--bad/
 *      --info/--secondary used as text on surface+bg, and the .pg-chip
 *      computed fg/bg formula (platform glyph chip).
 *   4. Exits non-zero (and prints a FAIL summary) if any pairing is below
 *      4.5:1, so this can be wired into a gate later.
 *
 * Usage: node scripts/measure-contrast.mjs
 *
 * 1.9 Plan B Task 23 (rulings R11, R102): importable. A test may `import`
 * this file for `ratio` and the oklch parsers; `main()` (which calls
 * process.exit) runs only when the file is the entry point, so importing it
 * has no side effect. Command-line output and exit codes are unchanged apart
 * from the Content-links section appended at the end of the report.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_CSS = path.join(__dirname, '..', 'renderer', 'social', 'styles', '00-base.css');
const THEME_JS = path.join(__dirname, '..', 'renderer', 'social', 'theme.js');

// ---------------------------------------------------------------------------
// oklch <-> sRGB (mirrors theme.js's approximation exactly, so ratios here
// match what theme.js's own clampLForWhiteInk() machinery sees).
// ---------------------------------------------------------------------------

function oklabToLinearRGB(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

function linearToLum(c) {
  return Math.max(0, Math.min(1, c));
}

// oklch(L C H) -> WCAG relative luminance (L given as 0..1, H in degrees)
function oklchToRelLum(L, C, H) {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);
  const [r, g, bl] = oklabToLinearRGB(L, a, b);
  return 0.2126 * linearToLum(r) + 0.7152 * linearToLum(g) + 0.0722 * linearToLum(bl);
}

function wcagContrast(lumA, lumB) {
  const light = Math.max(lumA, lumB) + 0.05;
  const dark = Math.min(lumA, lumB) + 0.05;
  return light / dark;
}

// Parses "oklch(54% 0.176 282)" / "oklch(0.54 0.176 282)" / with an optional
// "/ alpha" — alpha is ignored for contrast math (callers pass opaque
// backgrounds; text-as-color pairings in this system are always opaque).
export function parseOklch(str) {
  const m = String(str).match(
    /oklch\(\s*([\d.]+)%?\s+([\d.]+)\s+([\d.]+)/
  );
  if (!m) return null;
  let L = parseFloat(m[1]);
  const C = parseFloat(m[2]);
  const H = parseFloat(m[3]);
  // Heuristic matching theme.js's own literals: values > 1 are "54%" written
  // without the % sign lost in a naive regex; here we detect the presence of
  // '%' directly instead of guessing.
  if (str.includes('%')) L = L / 100;
  return { L, C, H };
}

export function relLumFromOklchString(str) {
  const parsed = parseOklch(str);
  if (!parsed) throw new Error(`Could not parse oklch() from: ${str}`);
  return oklchToRelLum(parsed.L, parsed.C, parsed.H);
}

export function ratio(fgStr, bgStr) {
  return wcagContrast(relLumFromOklchString(fgStr), relLumFromOklchString(bgStr));
}

// ---------------------------------------------------------------------------
// 1. Parse the :root block out of 00-base.css
// ---------------------------------------------------------------------------

export function parseRootBlock(css) {
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\n\}/);
  if (!rootMatch) throw new Error('Could not find :root { ... } block in 00-base.css');
  // U10-01 (2026-07-24): strip /* ... */ comments FIRST. Without this, prose
  // that merely MENTIONS a token clobbers the real declaration — the block's
  // campaign-rose note contains "(--secondary-ink/--good-ink: light clamps L
  // down for AA-as-text-on-tint; …)", whose tail matches the declaration regex
  // and set --good-ink to the string "light clamps L down …". That has been
  // true since unit 0, and it made this script throw on every run since — i.e.
  // it silently stopped being runnable rather than reporting a wrong number.
  const body = rootMatch[1].replace(/\/\*[\s\S]*?\*\//g, '');
  const vars = {};
  // Match "--name: value;" lines, tolerant of trailing inline comments.
  const re = /--([a-zA-Z0-9-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(body))) {
    vars[`--${m[1]}`] = m[2].trim();
  }
  return vars;
}

// The legacy --bg/--surface ladder is bridged at runtime. Read the CSS roles
// it actually resolves to, not the dead :root fallback declarations.
export function parsePaintedLegacySurfaces(css, mode) {
  const selector = mode === 'light' ? 'html[data-mode="light"], :root {' : 'html[data-mode="dark"] {';
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf('\n}', start));
  const hue = Number(/--sub-h:\s*(\d+)/.exec(block)?.[1]);
  const read = (name) => {
    const m = new RegExp(`--${name}:\\s*oklch\\(\\s*([\\d.]+)%\\s+([\\d.]+)\\s+var\\(--sub-h\\)\\)`).exec(block);
    if (!m || !Number.isFinite(hue)) throw new Error(`Could not parse painted --${name} for ${mode}`);
    return `oklch(${m[1]}% ${m[2]} ${hue})`;
  };
  return {
    '--bg': read('sf-base'), '--bg-2': read('sf-sunken'), '--bg-3': read('sf-sunken-2'),
    '--surface': read('sf-raised'), '--surface-2': read('sf-raised-2'),
  };
}

// ---------------------------------------------------------------------------
// 2. Dark-mode formulas transcribed from theme.js themeVars() dark branch,
//    for the default 'indigo' preset.
//
//    W-THEME-T3-FIX-1 (2026-07-07): the structural-neutral ladder
//    (bg/bg-2/bg-3/surface/surface-2/border/border-2/text/text-2/text-3) is
//    now de-tinted and RE-ANCHORED at --bg 12% (Direction C target, per
//    THEME-REFRESH-OPTIONS.md line 63) with a FIXED pinned hue (250) and a
//    fixed low chroma budget (`neutralTint`), independent of the live accent
//    hue/chroma — this landed in theme.js's dark branch (previously it
//    inherited the accent hue at up to chroma*0.35, which is the exact bug
//    this fix unit corrected). `hue`/`chroma` params are kept (still needed
//    by callers for --good/--warn/etc. context) but no longer drive the
//    neutral ladder. Re-transcribe here if theme.js's dark-branch formulas
//    change again.
// ---------------------------------------------------------------------------

function darkVarsFor(_hue, _chroma) {
  const H = 250;
  const neutralTint = 0.007;
  return {
    '--bg': `oklch(12% ${(neutralTint * 0.4).toFixed(4)} ${H})`,
    '--bg-2': `oklch(14.5% ${(neutralTint * 0.5).toFixed(4)} ${H})`,
    '--bg-3': `oklch(20.5% ${(neutralTint * 0.6).toFixed(4)} ${H})`,
    '--surface': `oklch(17% ${(neutralTint * 0.6).toFixed(4)} ${H})`,
    '--surface-2': `oklch(21% ${(neutralTint * 0.7).toFixed(4)} ${H})`,
    '--text': `oklch(96% ${(neutralTint * 0.15).toFixed(4)} ${H})`,
    '--text-2': `oklch(72% ${(neutralTint * 0.2).toFixed(4)} ${H})`,
    '--text-3': `oklch(62% ${(neutralTint * 0.25).toFixed(4)} ${H})`,
    '--good': 'oklch(78.6% 0.165 157)',
    '--warn': 'oklch(81.7% 0.15 80)',
    '--bad': 'oklch(71.1% 0.173 21)',
    '--info': 'oklch(72% 0.14 245)',
    '--secondary': 'oklch(72% 0.12 195)',
    // S7-AXE-CLOSE-2: the `-ink` variants, transcribed from theme.js's dark
    // branch (lines ~228-244) — dark mode's own comment says "ink = fill",
    // i.e. these are literally the SAME value as their non-ink sibling above
    // (dark mode never needs a darker/lighter split the way light mode's
    // badge-tint AA fix does). Kept as separate entries (not aliased) so a
    // future dark-branch change that stops sharing the value doesn't need to
    // touch the row-building code below, only this map.
    '--good-ink': 'oklch(78.6% 0.165 157)',
    '--warn-ink': 'oklch(81.7% 0.15 80)',
    '--bad-ink': 'oklch(71.1% 0.173 21)',
    '--info-ink': 'oklch(72% 0.14 245)',
    '--secondary-ink': 'oklch(72% 0.12 195)',
  };
}

// ---------------------------------------------------------------------------
// 3. Report
// ---------------------------------------------------------------------------

function pgChipPair(hue, _dark) {
  // .pg-chip: bg oklch(72% 0.14 H) (W-THEME-T3-FIX-2: now fully opaque, was
  // 18% alpha over --surface) with ONE dark-ink fg oklch(30% 0.13 H) shared
  // by both themes (see 00-base.css .pg-chip). The previous dark-mode branch
  // flipped to a LIGHT fg, which cannot clear 4.5:1 against this bg's own
  // L/C/H treated as the effective background (the conservative/harder case,
  // since the bg is now opaque so this is also the REAL rendered case, not
  // just an approximation). `_dark` is kept as a parameter for call-site
  // symmetry with other pair helpers even though the formula no longer
  // branches on it.
  const fg = `oklch(30% 0.13 ${hue})`;
  const bg = `oklch(72% 0.14 ${hue})`;
  return { fg, bg };
}

// ---------------------------------------------------------------------------
// Chart-on-substrate section (W-THEME-T2, Direction C "Signal") — replicates
// theme.js's Categorical chart ramp formulas (both light/dark branches) so
// this script can verify the >=3:1 non-text/graphical-object WCAG threshold
// (1.4.11, the applicable bar for chart lines/dots/legend swatches — NOT the
// 4.5:1 text threshold used elsewhere in this file) holds for every series
// against the substrate it actually renders on. Kept dependency-free (no
// import of theme.js) per this file's existing convention — re-transcribe if
// theme.js's chart formulas change.
//
// chart-1 is always the live --accent value exactly (not reproduced here —
// reuses the already-parsed `accent`). chart-2 is the fixed static --secondary
// teal (H195). chart-3..6 sit at +45/+90/+135/+180 from the accent hue, all
// at chroma 0.17 (T2's chroma bump from 0.15).
function chartSeriesFor(hue, dark) {
  const wrap = (h) => ((h % 360) + 360) % 360;
  const L = dark ? 0.70 : 0.58;
  const C = 0.17;
  const secondaryL = dark ? 0.72 : 0.505; // matches theme.js's --secondary (chroma-0 collapse not modeled here — chroma>0 path only)
  return {
    'chart-2 (secondary, fixed H195)': { L: secondaryL, C: 0.12, H: 195 },
    'chart-3 (+45)': { L, C, H: wrap(hue + 45) },
    'chart-4 (+90)': { L, C, H: wrap(hue + 90) },
    'chart-5 (+135)': { L, C, H: wrap(hue + 135) },
    'chart-6 (+180)': { L, C, H: wrap(hue + 180) },
  };
}

function chartOnSubstrateRows(accent, accentLightStr, light, dark) {
  const rows = [];
  // Light: chart dots/lines render on --surface (near-white) and --bg
  // (96.5% neutral) — check both, report the worse (harder) case.
  const lightSubstrates = { '--surface (light)': light['--surface'], '--bg (light)': light['--bg'] };
  // Dark: the re-anchored, de-tinted substrate (W-THEME-T3-FIX-1 landed the
  // Direction-C target: --bg 12% 0.0028 250, hue-250-pinned, independent of
  // the live accent hue) — this WAS a dual CURRENT-vs-TARGET check while the
  // re-anchor was still pending; now that it has landed there is only one
  // real substrate to check (per T2's own handoff note: "just delete the
  // CURRENT live row once true").
  const darkSubstrates = { '--bg (dark)': dark['--bg'] };

  const lightSeries = chartSeriesFor(accent.H, false);
  const darkSeries = chartSeriesFor(accent.H, true);

  for (const [subName, subVal] of Object.entries(lightSubstrates)) {
    for (const [name, c] of Object.entries(lightSeries)) {
      const fg = `oklch(${(c.L * 100).toFixed(2)}% ${c.C} ${c.H})`;
      const r = ratio(fg, subVal);
      rows.push({ mode: 'light', fg: name, bg: subName, ratio: r, pass: r >= 3.0 });
    }
    // chart-1 == --accent exactly
    const r1 = ratio(accentLightStr, subVal);
    rows.push({ mode: 'light', fg: 'chart-1 (=accent)', bg: subName, ratio: r1, pass: r1 >= 3.0 });
  }
  for (const [subName, subVal] of Object.entries(darkSubstrates)) {
    for (const [name, c] of Object.entries(darkSeries)) {
      const fg = `oklch(${(c.L * 100).toFixed(2)}% ${c.C} ${c.H})`;
      const r = ratio(fg, subVal);
      rows.push({ mode: 'dark', fg: name, bg: subName, ratio: r, pass: r >= 3.0 });
    }
    // chart-1 (dark) == --accent at L=72%, same hue/chroma as the preset
    const accentDark = `oklch(72% ${accent.C} ${accent.H})`;
    const r1 = ratio(accentDark, subVal);
    rows.push({ mode: 'dark', fg: 'chart-1 (=accent, L72)', bg: subName, ratio: r1, pass: r1 >= 3.0 });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// theme.js LIGHT-branch literals (U10-01, 2026-07-24).
//
// Why this exists: `:root` in 00-base.css is only the PRE-PAINT FALLBACK. The
// values the app actually renders — and the ones axe-core measures — are
// written by theme.js's themeVars() at boot. For the neutral ladder the two
// agree, but for the semantic fills they DO NOT (see the divergence table this
// script now prints), so any tint composited from the :root fill reproduces a
// background the browser never paints. This reader returns the live light-mode
// literal for a token, falling back to `null` when the token is computed rather
// than written as a literal (callers then keep the :root value).
// ---------------------------------------------------------------------------

function parseThemeLight(js, name) {
  // themeVars() writes the dark branch first, then the light branch under the
  // "Surfaces (light)" banner — slice to it so a dark literal never wins.
  const lightStart = js.indexOf('// ── Surfaces (light)');
  if (lightStart < 0) throw new Error('Could not find theme.js light branch banner');
  const light = js.slice(lightStart);
  const re = new RegExp(`'--${name}'\\]\\s*=\\s*'(oklch\\([^']+\\))'`, 'g');
  const found = [...light.matchAll(re)].map((m) => m[1]);
  if (!found.length) return null;
  // --secondary/--secondary-ink are assigned twice: the C===0 mono/high-contrast
  // preset gets a neutral pair. Prefer the chromatic literal — the mono branch
  // is a separate, already-safe neutral-on-neutral pairing.
  return found.find((v) => !/\s0\s/.test(v)) || found[0];
}

// ---------------------------------------------------------------------------
// Tinted-pill section (U10-01, 2026-07-24) — the geometry every section above
// this one is BLIND to. Everything else in this file pairs an opaque fg against
// an opaque bg token. `.delta.pos` / `.delta.neg` / `.src-good|-warn|-bad` /
// `.am-pill` do not paint on a token: they paint on a TRANSLUCENT tint of their
// own semantic fill, composited over whatever substrate the pill happens to sit
// on. That composite is the background axe measures, and it is where the
// populated-clone sweep found 11 serious color-contrast hits on today/light.
//
// COMPOSITING MODEL: Chromium composites a translucent color over its opaque
// parent in GAMMA sRGB space (8-bit), NOT in oklch-component space and NOT in
// luminance space. This is not an assumption — the model is pinned below
// against the two backgrounds axe itself reported live (#c5e0da for
// `.delta.pos`, #e9d2d4 for `.delta.neg`, both over --bg #f0f4f7). If the
// self-check row prints MODEL-DRIFT, every ratio in this section is void and
// the model must be re-derived before any token is re-tuned.
//
// Kept in sync with tests/fw-ink-worst-case-contrast.test.js, which gates the
// same rule in CI; this script is the interactive/reusable auditor.
// ---------------------------------------------------------------------------

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const linToSrgb = (c) => {
  const v = clamp01(c);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
};
const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

// oklch string -> 8-bit sRGB triple (the byte values a browser actually paints)
function oklchToRgb8(str) {
  const { L, C, H } = parseOklch(str);
  const h = (H * Math.PI) / 180;
  const [r, g, b] = oklabToLinearRGB(L, C * Math.cos(h), C * Math.sin(h));
  return [linToSrgb(r), linToSrgb(g), linToSrgb(b)].map((v) => Math.round(v * 255));
}
const hex8 = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
function relLum8(rgb) {
  const [r, g, b] = rgb.map((v) => srgbToLin(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast8(fg, bg) {
  const a = relLum8(fg);
  const b = relLum8(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
// Chromium's paint-time "source-over" in gamma sRGB space.
const over8 = (fg, alpha, bg) => fg.map((v, i) => Math.round(alpha * v + (1 - alpha) * bg[i]));

// Alphas actually present in the partials for an `-ink`-on-own-tint pairing.
// 18% is the highest in use (.delta, .src-*, .am-pill) — grep before raising.
const TINT_ALPHAS = [0.08, 0.1, 0.12, 0.14, 0.15, 0.16, 0.18];
const SEMANTIC_TINTED = ['good', 'warn', 'bad', 'info', 'secondary'];

function tintedPillRows(light, dark) {
  const rows = [];
  // --surface is literal white in light mode (not an oklch token in :root's
  // ladder shape), so it is supplied directly rather than parsed.
  const lightSubstrates = {
    '--surface': oklchToRgb8(light['--surface']),
    '--bg': oklchToRgb8(light['--bg']),
    '--bg-2': oklchToRgb8(light['--bg-2']),
    '--bg-3': oklchToRgb8(light['--bg-3']),
  };
  const darkSubstrates = {
    '--bg': oklchToRgb8(dark['--bg']),
    '--bg-2': oklchToRgb8(dark['--bg-2']),
    '--bg-3': oklchToRgb8(dark['--bg-3']),
    '--surface': oklchToRgb8(dark['--surface']),
  };

  const sweep = (mode, vars, substrates) => {
    for (const name of SEMANTIC_TINTED) {
      const fill = oklchToRgb8(vars[`--${name}`]);
      const ink = oklchToRgb8(vars[`--${name}-ink`]);
      for (const [subName, sub] of Object.entries(substrates)) {
        // Report the WORST alpha for this (token, substrate) pair — every
        // lighter alpha is strictly safer on a light substrate, and printing
        // all seven per pair would bury the signal in 140 rows.
        let worst = Infinity;
        let worstAlpha = null;
        for (const alpha of TINT_ALPHAS) {
          const r = contrast8(ink, over8(fill, alpha, sub));
          if (r < worst) { worst = r; worstAlpha = alpha; }
        }
        rows.push({
          mode,
          fg: `--${name}-ink`,
          bg: `--${name}@${(worstAlpha * 100).toFixed(0)}% / ${subName}`,
          ratio: worst,
          pass: worst >= 4.5,
        });
      }
    }
  };

  sweep('light', light, lightSubstrates);
  sweep('dark', dark, darkSubstrates);
  return rows;
}

// Pins the compositing model to the two backgrounds axe reported live on
// today/light (see tests/fw-ink-worst-case-contrast.test.js §0).
function tintModelSelfCheck(light) {
  const parent = oklchToRgb8(light['--bg']);
  const good = over8(oklchToRgb8(light['--good']), 0.18, parent);
  const bad = over8(oklchToRgb8(light['--bad']), 0.18, parent);
  return {
    parentOk: hex8(parent) === '#f4f3f0',
    goodOk: hex8(good) === '#c8ddd3',
    badOk: hex8(bad) === '#ebd0cd',
    parent: hex8(parent),
    good: hex8(good),
    bad: hex8(bad),
  };
}

function main() {
  const css = fs.readFileSync(BASE_CSS, 'utf8');
  const light = { ...parseRootBlock(css), ...parsePaintedLegacySurfaces(css, 'light') };
  // Do not treat themeVars' complete compatibility map as paint output.
  // applyTheme() writes the bridge pointers and solver outputs only; semantic
  // fills otherwise resolve from CSS. The painted substrate was merged above.
  const liveLight = { ...light };

  const accent = parseOklch(light['--accent']);
  const dark = { ...darkVarsFor(accent.H, accent.C), ...parsePaintedLegacySurfaces(css, 'dark') };

  const rows = [];
  const surfacesLight = ['--bg', '--surface', '--bg-2'];
  const surfacesDark = ['--bg', '--surface', '--bg-2'];
  const textTokensLight = ['--text', '--text-2', '--text-3'];
  const semanticAsText = ['--good', '--warn', '--bad', '--info', '--secondary'];
  // S7-AXE-CLOSE-2: the `-ink` variants used as flat text on a plain
  // surface (not a tinted pill) — e.g. Music's .disc-freshness-stale chip,
  // which sits directly on --bg. Distinct from semanticAsText above (the
  // non-ink tokens), which are ALSO swept against plain surfaces even
  // though their primary use is a badge/pill's own tinted background —
  // both lists exist because both usages are real in this codebase.
  const semanticInkAsText = ['--good-ink', '--warn-ink', '--bad-ink', '--info-ink', '--secondary-ink'];

  function record(mode, fgName, fgVal, bgName, bgVal) {
    const r = ratio(fgVal, bgVal);
    rows.push({ mode, fg: fgName, bg: bgName, ratio: r, pass: r >= 4.5 });
  }

  for (const bgName of surfacesLight) {
    for (const fgName of textTokensLight) {
      record('light', fgName, light[fgName], bgName, light[bgName]);
    }
    for (const fgName of semanticAsText) {
      record('light', fgName, light[fgName], bgName, light[bgName]);
    }
    for (const fgName of semanticInkAsText) {
      record('light', fgName, light[fgName], bgName, light[bgName]);
    }
  }

  for (const bgName of surfacesDark) {
    for (const fgName of ['--text', '--text-2', '--text-3']) {
      record('dark', fgName, dark[fgName], bgName, dark[bgName]);
    }
    for (const fgName of semanticAsText) {
      record('dark', fgName, dark[fgName], bgName, dark[bgName]);
    }
    for (const fgName of semanticInkAsText) {
      record('dark', fgName, dark[fgName], bgName, dark[bgName]);
    }
  }

  // .pg-chip fg/bg, swept across every PLATFORM_META hue (lib.js), both
  // modes. W-THEME-T3-FIX-2: this previously only checked the live THEME
  // accent hue (accent.H) — but --pg-h is a PLATFORM hue set per-chip by
  // lib.js's platformGlyph(), entirely independent of the accent preset, so
  // that was the wrong variable and could pass while individual platform
  // chips (e.g. TikTok hue=195, YouTube hue=10) still failed. Transcribed by
  // hand from renderer/social/lib.js PLATFORM_META (dependency-free, per this
  // file's own convention) — re-sync if lib.js's hue list changes.
  const PLATFORM_HUES = [340, 195, 10, 5, 140, 240, 30, 220, 215, 0, 270, 260, 190, 280, 160, 200];
  for (const pgHue of PLATFORM_HUES) {
    const pgLight = pgChipPair(pgHue, false);
    const pgDark = pgChipPair(pgHue, true);
    rows.push({ mode: 'light', fg: `.pg-chip fg (H${pgHue})`, bg: '.pg-chip bg', ratio: ratio(pgLight.fg, pgLight.bg), pass: ratio(pgLight.fg, pgLight.bg) >= 4.5 });
    rows.push({ mode: 'dark', fg: `.pg-chip fg (H${pgHue})`, bg: '.pg-chip bg', ratio: ratio(pgDark.fg, pgDark.bg), pass: ratio(pgDark.fg, pgDark.bg) >= 4.5 });
  }

  let anyFail = false;
  console.log('mode  | fg              | bg        | ratio  | verdict');
  console.log('------|-----------------|-----------|--------|--------');
  for (const row of rows) {
    const line = `${row.mode.padEnd(5)} | ${row.fg.padEnd(15)} | ${row.bg.padEnd(9)} | ${row.ratio.toFixed(2).padStart(5)}:1 | ${row.pass ? 'PASS' : 'FAIL'}`;
    console.log(line);
    if (!row.pass) anyFail = true;
  }

  console.log('');
  console.log(`accent hue=${accent.H} chroma=${accent.C}`);
  console.log(anyFail ? 'RESULT: one or more pairings FAIL >=4.5:1' : 'RESULT: all pairings PASS >=4.5:1');

  // ── Chart-on-substrate section (W-THEME-T2) — threshold is 3:1 (WCAG
  // 1.4.11 non-text/graphical-object), not 4.5:1. Reported and gated
  // separately from the text-contrast rows above. ─────────────────────────
  console.log('');
  console.log('=== Chart-on-substrate (>=3:1, WCAG 1.4.11 graphical objects) ===');
  console.log('mode  | series                          | substrate                          | ratio  | verdict');
  console.log('------|----------------------------------|-------------------------------------|--------|--------');
  const chartRows = chartOnSubstrateRows(accent, light['--accent'], light, dark);
  let anyChartFail = false;
  for (const row of chartRows) {
    const line = `${row.mode.padEnd(5)} | ${row.fg.padEnd(32)} | ${row.bg.padEnd(35)} | ${row.ratio.toFixed(2).padStart(5)}:1 | ${row.pass ? 'PASS' : 'FAIL'}`;
    console.log(line);
    if (!row.pass) anyChartFail = true;
  }
  console.log('');
  console.log(anyChartFail ? 'CHART RESULT: one or more series FAIL >=3:1 against a substrate' : 'CHART RESULT: all series PASS >=3:1 against every substrate checked');

  // ── Tinted-pill section (U10-01) — `-ink` text on its OWN semantic tint,
  // composited over each substrate. Threshold is the 4.5:1 text bar. ────────
  console.log('');
  console.log('=== Tinted pills: -ink on its own tint (.delta / .src-* / .am-pill), >=4.5:1 ===');
  const model = tintModelSelfCheck(liveLight);
  if (model.parentOk && model.goodOk && model.badOk) {
    console.log(`model self-check: OK — --bg=${model.parent}, good@18%=${model.good}, bad@18%=${model.bad} (matches axe's live measurements)`);
  } else {
    console.log(`MODEL-DRIFT: composited --bg=${model.parent} (want #f4f3f0), good@18%=${model.good} (want #c8ddd3), bad@18%=${model.bad} (want #ebd0cd)`);
    console.log('MODEL-DRIFT: the substrate or the semantic fills moved — every ratio below is VOID until the model is re-derived against a fresh axe reading.');
  }
  console.log('mode  | fg              | tint / substrate           | ratio  | verdict');
  console.log('------|-----------------|----------------------------|--------|--------');
  const tintRows = tintedPillRows(liveLight, dark);
  let anyTintFail = false;
  for (const row of tintRows) {
    console.log(`${row.mode.padEnd(5)} | ${row.fg.padEnd(15)} | ${row.bg.padEnd(26)} | ${row.ratio.toFixed(2).padStart(5)}:1 | ${row.pass ? 'PASS' : 'FAIL'}`);
    if (!row.pass) anyTintFail = true;
  }
  console.log('');
  console.log(anyTintFail
    ? 'TINT RESULT: one or more -ink/own-tint pairings FAIL >=4.5:1 (worst alpha shown per pair)'
    : 'TINT RESULT: all -ink/own-tint pairings PASS >=4.5:1 at every alpha in use, on every substrate');

  // ── Content links (1.9 Plan B Task 23, F11) — the 12-13px link-style
  // controls on Content (.ctnt-link, .ctnt-openon, .ctnt-menu__whole,
  // .ctnt-sug__go) read --accent-text, the accent-as-plain-text token, on the
  // painted planes they sit on: the page (--sf-base), the card and panel
  // (--sf-raised), card-in-card (--sf-raised-2) and the menu plate
  // (--sf-overlay). The dark --accent-text is the L72 fill, as in theme.js.
  // tests/r19-b-contrast.test.js gates the same pairs through theme.js's own
  // solver for every accent the product offers, in light, dark and Midnight.
  console.log('');
  console.log('=== Content links (.ctnt-link / .ctnt-openon / .ctnt-menu__whole / .ctnt-sug__go), --accent-text, >=4.5:1 ===');
  console.log('mode  | fg              | plane                        | ratio  | verdict');
  console.log('------|-----------------|------------------------------|--------|--------');
  const linkRows = contentLinkRows(light, dark, accent, css);
  let anyLinkFail = false;
  for (const row of linkRows) {
    console.log(`${row.mode.padEnd(5)} | ${row.fg.padEnd(15)} | ${row.bg.padEnd(28)} | ${row.ratio.toFixed(2).padStart(5)}:1 | ${row.pass ? 'PASS' : 'FAIL'}`);
    if (!row.pass) anyLinkFail = true;
  }
  console.log('');
  console.log(anyLinkFail
    ? 'LINK RESULT: one or more Content link pairings FAIL >=4.5:1'
    : 'LINK RESULT: all Content link pairings PASS >=4.5:1');

  const modelBroken = !(model.parentOk && model.goodOk && model.badOk);
  process.exit(anyFail || anyChartFail || anyTintFail || anyLinkFail || modelBroken ? 1 : 0);
}

// The menu plate is --sf-overlay, which the legacy bridge does not map; read
// it from the same painted mode block parsePaintedLegacySurfaces reads.
function paintedOverlay(css, mode) {
  const selector = mode === 'light' ? 'html[data-mode="light"], :root {' : 'html[data-mode="dark"] {';
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf('\n}', start));
  const hue = Number(/--sub-h:\s*(\d+)/.exec(block)?.[1]);
  const m = /--sf-overlay:\s*oklch\(\s*([\d.]+)%\s+([\d.]+)\s+var\(--sub-h\)\)/.exec(block);
  if (!m || !Number.isFinite(hue)) throw new Error(`Could not parse painted --sf-overlay for ${mode}`);
  return `oklch(${m[1]}% ${m[2]} ${hue})`;
}

export function contentLinkRows(light, dark, accent, css) {
  const rows = [];
  const lightPlanes = {
    '--sf-base (page)': light['--bg'],
    '--sf-raised (card)': light['--surface'],
    '--sf-raised-2 (card-in-card)': light['--surface-2'],
    '--sf-overlay (menu)': paintedOverlay(css, 'light'),
  };
  const darkPlanes = {
    '--sf-base (page)': dark['--bg'],
    '--sf-raised (card)': dark['--surface'],
    '--sf-raised-2 (card-in-card)': dark['--surface-2'],
    '--sf-overlay (menu)': paintedOverlay(css, 'dark'),
  };
  const darkInk = `oklch(72% ${accent.C} ${accent.H})`;
  for (const [name, bg] of Object.entries(lightPlanes)) {
    const r = ratio(light['--accent-text'], bg);
    rows.push({ mode: 'light', fg: '--accent-text', bg: name, ratio: r, pass: r >= 4.5 });
  }
  for (const [name, bg] of Object.entries(darkPlanes)) {
    const r = ratio(darkInk, bg);
    rows.push({ mode: 'dark', fg: '--accent-text', bg: name, ratio: r, pass: r >= 4.5 });
  }
  return rows;
}

// Run only as the entry point, so a test can import ratio() and the parsers
// without this file calling process.exit (rulings R11, R102).
const invokedAs = process.argv[1] ? pathToFileURL(fs.realpathSync(process.argv[1])).href : '';
if (import.meta.url === invokedAs) main();
