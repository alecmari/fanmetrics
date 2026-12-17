// no-content-glass · DESIGN-1.6 §2.1 (2026-09-25 optimize-16 w1d, unit 1.6).
//
// Glass lives ONLY on chrome: the sidebar, toolbar capsules, menus, popovers,
// the ⌘K palette, sheet frames, toasts, the scroll edge and full-viewport
// scrims. Content — cards, tables, charts, numbers, legends, sticky rails,
// Settings panes, the Journal dock body, the About card, the Present stage —
// sits opaque on the window.
//
// Two halves:
//   1 · STATIC, always runs: every rule in the built bundle that declares a
//       non-`none` backdrop-filter is on the chrome allow-list below, and the
//       two legacy content hooks resolve their token to `none`.
//   2 · COMPUTED, runs when playwright-core and Chrome are present (skips
//       otherwise): the real bundle styles a page of representative content in
//       every theme and material state, and no element below the toolbar band
//       that contains a chart, table, number or legend — nor any ancestor of
//       it — has a computed backdrop-filter or a translucent background colour.

/* global document, getComputedStyle -- page.evaluate callbacks run in the browser */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const WT = path.join(__dirname, '..');

let bundlePromise = null;
function bundle() {
  if (!bundlePromise) {
    bundlePromise = import(pathToFileURL(path.join(WT, 'scripts', 'build-css.mjs')).href)
      .then((m) => m.buildBundle(path.join(WT, 'renderer', 'social', 'styles')).css);
  }
  return bundlePromise;
}

/* The chrome allow-list: the selector lists that may carry a backdrop-filter.
   Matched as whole selector lists (whitespace-normalised). */
const CHROME_BACKDROP_SELECTORS = new Set([
  // full-viewport scrims under modal sheets
  '.drawer-backdrop', '.am-backdrop', '.mm-backdrop', '.wn-backdrop', '.activity-backdrop',
  '.modal-overlay', '.sa-confirm-backdrop', '.pal-overlay',
  // the collapsed rail's flyout (a menu)
  '#sidebar .sb-group:hover > .sb-sub, #sidebar .sb-group:focus-within > .sb-sub',
  // Tier-2 transient planes (the config sheet, the Explore chip popover, beaks).
  // release-18 glass audit: `.cnxb .cnx-fwrap` and `.dock` (content control
  // planes) left this list and no longer declare the material at all; the
  // computed half below still proves them opaque.
  '#cfg, .expl-chassis .xq-chippop',
  '[data-beak]::after, .expl-chassis .xq-chippop::after',
  '#cfgbeak',
  // the scroll edge (a frost band, not a surface)
  '#scroll-edge',
]);
/* Legacy content hooks that read a token which must stay `none`. */
// (release-18 glass audit: `.insight` no longer reads it; `.roster-card` was already gone.)
const TOKEN_HOOKS = {};

function backdropRules(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    const bf = /(?:^|;)\s*(?:-webkit-)?backdrop-filter\s*:\s*([^;]+)/.exec(m[2]);
    if (!bf || /^\s*none\b/.test(bf[1])) continue;
    out.push({ sel: m[1].trim().replace(/\s+/g, ' '), value: bf[1].trim() });
  }
  return out;
}

test('§2.1 static: every backdrop-filter in the bundle is chrome (allow-list), never content', async () => {
  const css = await bundle();
  const offenders = [];
  for (const r of backdropRules(css)) {
    if (CHROME_BACKDROP_SELECTORS.has(r.sel)) continue;
    if (TOKEN_HOOKS[r.sel] && r.value === `var(${TOKEN_HOOKS[r.sel]})`) continue;
    offenders.push(`${r.sel} → ${r.value}`);
  }
  assert.deepEqual(offenders, [], `content selectors carrying a backdrop-filter:\n${offenders.join('\n')}`);
});

test('§2.1 static: the legacy card token resolves to none (00-base :root and theme.js)', () => {
  const base = fs.readFileSync(path.join(WT, 'renderer', 'social', 'styles', '00-base.css'), 'utf8');
  assert.match(base, /--card-backdrop:\s*none;/);
  const theme = fs.readFileSync(path.join(WT, 'renderer', 'social', 'theme.js'), 'utf8');
  assert.match(theme, /vars\['--card-backdrop'\] = 'none';/);
});

test('§2.1 static: no content class ever takes the glass tier (.lg on cards, tables, charts)', async () => {
  const css = await bundle();
  // A `.lg--frame`/`.lg--workbench`/`.lg--hero` host renders as no box at all.
  assert.match(css, /:is\(\.lg--frame, \.lg--hero, \.lg--workbench, \.route-workbench\):not\(\.lg--specimen\)\s*\{\s*display:\s*contents;/);
});

/* ── the translucency reader ─────────────────────────────────────────────
   Chrome serialises a computed background in the colour's own space:
   rgb()/rgba() for sRGB, but oklab()/oklch()/lab()/color(srgb …) for every
   color-mix() — this codebase's main translucency idiom. The first version of
   this test read only rgb()/rgba() and called anything else opaque (w1d fix
   round: alpha('oklab(0.18 0 -0.01 / 0.5)') returned 1). This reader takes the
   `/ alpha` of ANY colour function, the 4th comma argument of legacy
   rgba()/hsla(), #rgba / #rrggbbaa, and `transparent`. In the browser it is
   checked against the pixel truth (a canvas fill), and the worse of the two
   wins. */
function alphaOf(c) {
  // Self-contained (it is also stringified into the page), so every helper
  // lives inside it.
  const num = (t) => (/%$/.test(t) ? parseFloat(t) / 100 : parseFloat(t));
  const clamp = (a) => Math.max(0, Math.min(1, a));
  // Split a function body on TOP-LEVEL commas (not those inside nested calls).
  const splitTop = (body) => {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const ch of body) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  const read = (raw) => {
    const v = String(raw || '').trim().toLowerCase();
    if (!v || v === 'transparent') return 0;
    const hex = /^#([0-9a-f]{3,8})$/.exec(v);
    if (hex) {
      const h = hex[1];
      if (h.length === 4) return parseInt(h[3] + h[3], 16) / 255;
      if (h.length === 8) return parseInt(h.slice(6), 16) / 255;
      return 1;
    }
    const fn = /^([a-z-]+)\((.*)\)$/.exec(v);
    if (!fn) return 1;
    const name = fn[1];
    const body = fn[2];
    if (name === 'color-mix') {
      // color-mix(in <space>, <c1> [p1], <c2> [p2]). Premultiplied mixing:
      // alpha = a1·w1 + a2·w2 with the percentages normalised, times the
      // alpha multiplier when they sum under 100%. So a `transparent`
      // operand, or any operand with an alpha under 1, makes the result
      // translucent (unless its own weight is 0).
      const parts = splitTop(body);
      if (parts.length < 3) return 1;
      const op = (t) => {
        const m = /^(.*?)(?:\s+(-?[\d.]+)%)?$/.exec(t.trim());
        const pm = /^(-?[\d.]+)%\s+(.*)$/.exec(t.trim());
        if (pm) return { color: pm[2], pct: parseFloat(pm[1]) };
        return { color: m[1], pct: m[2] == null ? null : parseFloat(m[2]) };
      };
      const a = op(parts[1]);
      const b = op(parts[2]);
      let p1 = a.pct;
      let p2 = b.pct;
      if (p1 == null && p2 == null) { p1 = 50; p2 = 50; } else if (p1 == null) p1 = 100 - p2; else if (p2 == null) p2 = 100 - p1;
      const sum = p1 + p2;
      if (!(sum > 0)) return 0;
      const mix = (read(a.color) * p1 + read(b.color) * p2) / sum;
      return clamp(mix * Math.min(1, sum / 100));
    }
    // The `/ alpha` of any colour function (rgb, hsl, hwb, lab, lch, oklab,
    // oklch, color()): the last TOP-LEVEL slash, so a nested operand's slash
    // is never taken for this colour's own.
    let depth = 0;
    let slash = -1;
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === '/' && depth === 0) slash = i;
    }
    if (slash >= 0) {
      const a = num(body.slice(slash + 1).trim());
      return Number.isFinite(a) ? clamp(a) : 1;
    }
    // Legacy comma syntax: rgba(r, g, b, a) / hsla(h, s, l, a).
    const commas = splitTop(body);
    if (commas.length === 4 && /^(rgba?|hsla?)$/.test(name)) {
      const a = num(commas[3]);
      return Number.isFinite(a) ? clamp(a) : 1;
    }
    return 1;
  };
  return read(c);
}

test('§2.1 the translucency reader sees every colour syntax (oklab/oklch/color()/lab/hex/rgba)', () => {
  assert.equal(alphaOf('oklab(0.18 0 -0.01 / 0.5)'), 0.5);
  assert.equal(alphaOf('oklch(0.4 0.1 300 / 0.92)'), 0.92);
  assert.equal(alphaOf('color(srgb 0.1 0.2 0.3 / 0.35)'), 0.35);
  assert.equal(alphaOf('lab(20 0 0 / 40%)'), 0.4);
  assert.equal(alphaOf('rgba(10, 20, 30, 0.25)'), 0.25);
  assert.equal(alphaOf('rgb(10 20 30 / 0.7)'), 0.7);
  assert.equal(alphaOf('#11223380'), 0x80 / 255);
  assert.equal(alphaOf('transparent'), 0);
  assert.equal(alphaOf('oklab(0.18 0 -0.01)'), 1);
  assert.equal(alphaOf('rgb(10, 20, 30)'), 1);
});

// 2026-09-25 optimize-16 w1d (integration): the reader's own self-tests for
// every syntax the verifier named — hsl()/hsla(), and color-mix() with a
// transparent operand or a translucent one ('/ a<1'), including nesting.
test('§2.1 the translucency reader: hsl() and hsla()', () => {
  assert.equal(alphaOf('hsl(120 50% 50% / 0.3)'), 0.3);
  assert.equal(alphaOf('hsla(120, 50%, 50%, 0.6)'), 0.6);
  assert.equal(alphaOf('hsl(120, 50%, 50%)'), 1);
  assert.equal(alphaOf('hsl(120 50% 50%)'), 1);
});

test('§2.1 the translucency reader: color-mix() with transparent is translucent', () => {
  assert.equal(alphaOf('color-mix(in oklab, var(--sf-base) 92%, transparent)'), 0.92);
  assert.equal(alphaOf('color-mix(in oklab, transparent, red)'), 0.5, 'no percentages: 50/50');
  assert.equal(alphaOf('color-mix(in srgb, transparent 30%, blue)'), 0.7);
  assert.ok(alphaOf('color-mix(in oklab, oklch(50% .1 300) 40%, transparent)') < 1);
  assert.equal(alphaOf('color-mix(in oklab, red 100%, transparent)'), 1, 'a 0% transparent weight adds nothing');
});

test('§2.1 the translucency reader: color-mix() with a translucent operand is translucent', () => {
  const a = alphaOf('color-mix(in oklab, oklch(50% .1 300 / .5) 50%, oklch(40% .02 280))');
  assert.ok(a > 0 && a < 1, `mix of a /.5 and an opaque colour: ${a}`);
  assert.equal(alphaOf('color-mix(in oklab, oklab(0.2 0 0 / 0.4), rgb(0 0 0 / 0.4))'), 0.4);
  assert.ok(alphaOf('color-mix(in oklab, rgba(0, 0, 0, .2) 50%, #0008)') < 1);
});

test('§2.1 the translucency reader: opaque color-mix() and percentages under 100%', () => {
  assert.equal(alphaOf('color-mix(in oklab, red 50%, blue)'), 1);
  assert.equal(alphaOf('color-mix(in oklab, red, oklch(50% .1 300))'), 1);
  assert.equal(alphaOf('color-mix(in oklab, red 30%, blue 30%)'), 0.6, 'weights under 100% scale alpha');
  // A nested colour's slash is never read as the outer colour's alpha.
  assert.equal(alphaOf('color(srgb 0.1 0.2 0.3)'), 1);
});

/* ── 2 · computed ────────────────────────────────────────────────────────── */

function loadPlaywright() {
  try {
    const pw = require('playwright-core');
    const exe = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (!fs.existsSync(exe)) return null;
    return { chromium: pw.chromium, exe };
  } catch (_) {
    return null;
  }
}

const PAGE = (css) => `<!doctype html><html data-mode="dark"><head><style>${css}</style>
<style>:root{--sb-w:256px}</style></head><body>
<div id="ambient" aria-hidden="true"><div class="amb-layer" data-on></div><div class="amb-layer"></div></div>
<div id="scroll-edge" aria-hidden="true"></div>
<div id="app" class="app app--topbar app--sidebar"><div class="shell-body">
  <aside id="sidebar" class="sb"><div class="sb-plate lg lg--chrome" data-glass><div class="lg__lens"></div><div class="lg__plate"></div><div class="lg__content"></div></div></aside>
  <main id="main-content" class="content">
    <div class="view-wrap route-workbench-host">
      <div class="route-workbench lg lg--workbench" data-glass aria-hidden="true"><div class="lg__lens"></div><div class="lg__plate"></div><div class="lg__tint"></div><div class="lg__gloss"></div></div>
      <div class="route-workbench__content">
        <section class="wcard" data-probe><h3>Streams</h3><span class="pp-num" data-probe-leaf>367,585</span></section>
        <section class="lg lg--frame" data-glass data-probe><div class="lg__lens"></div><div class="lg__plate"></div><div class="lg__content"><table data-probe-leaf><tr><th scope="col">Service</th><td>69,263</td></tr></table></div></section>
        <section class="lg lg--frame lg--hero" data-glass data-probe><div class="lg__plate"></div><div class="lg__content"><svg data-probe-leaf role="img" width="100" height="40"><path d="M0 40L100 0"/></svg></div></section>
        <div class="insight" data-probe><span class="legend" data-probe-leaf>Readings</span></div>
        <div class="roster-card" data-probe><span class="pp-num" data-probe-leaf>12</span></div>
        <div class="cnxb"><div class="cnx-fwrap" data-probe><table data-probe-leaf><tr><td>4</td></tr></table></div></div>
        <aside class="dock" data-probe><span class="pp-num" data-probe-leaf>3</span></aside>
        <div class="xcap lg lg--chrome" data-glass data-probe><div class="lg__lens"></div><div class="lg__plate"></div><div class="lg__tint"></div><div class="lg__gloss"></div><div class="lg__content"><span class="legend" data-probe-leaf>Catalog</span></div></div>
        <div class="xrpt-presets lg lg--chrome" data-glass data-probe><div class="lg__lens"></div><div class="lg__plate"></div><div class="lg__content"><span class="pp-num" data-probe-leaf>90</span></div></div>
        <div class="sn-pane lg lg--workbench" data-probe><div class="sn-pane__content"><span class="pp-num" data-probe-leaf>1,000</span></div></div>
        <div class="sn-pane" data-probe><div class="sn-pane__content"><section class="sn-plate"><span class="pp-num" data-probe-leaf>42</span></section></div></div>
      </div>
    </div>
  </main>
</div></div></body></html>`;

test('§2.1 computed: no chart/table/number/legend below the toolbar band has a backdrop-filter or a translucent ancestor', async (t) => {
  const pw = loadPlaywright();
  if (!pw) { t.skip('playwright-core or Chrome not available'); return; }
  const css = await bundle();
  const html = PAGE(css);
  const srv = http.createServer((_q, res) => { res.setHeader('content-type', 'text/html'); res.end(html); });
  await new Promise((r) => srv.listen(0, r));
  const b = await pw.chromium.launch({ executablePath: pw.exe, headless: true });
  try {
    const states = [];
    for (const mode of [['light', null], ['dark', null], ['dark', 'midnight']]) {
      for (const glass of ['on', 'off']) for (const tint of ['tinted', 'clear']) states.push({ mode: mode[0], tone: mode[1], glass, tint });
    }
    // Runs in the page: every leaf below the band, every ancestor.
    const probe = (st) => {
      const h = document.documentElement;
      h.setAttribute('data-mode', st.mode);
      if (st.tone) h.setAttribute('data-tone', st.tone); else h.removeAttribute('data-tone');
      h.setAttribute('data-glass', st.glass);
      h.setAttribute('data-chrome-tint', st.tint);
      // eslint-disable-next-line no-new-func
      const parsed = new Function(`return (${st.alphaSrc})`)();
      const cv = document.createElement('canvas');
      cv.width = 1; cv.height = 1;
      const cx = cv.getContext('2d', { willReadFrequently: true });
      const pixel = (c) => {
        cx.clearRect(0, 0, 1, 1);
        cx.fillStyle = '#000';
        cx.fillStyle = c;
        cx.fillRect(0, 0, 1, 1);
        return cx.getImageData(0, 0, 1, 1).data[3] / 255;
      };
      // The worse (more translucent) reading of parser and pixel wins.
      const alpha = (c) => Math.min(parsed(c), pixel(c));
      const band = 76;
      const out = [];
      for (const leaf of document.querySelectorAll('[data-probe-leaf]')) {
        const r = leaf.getBoundingClientRect();
        if (r.bottom <= band || r.height === 0) continue;
        for (let n = leaf; n && n !== document.documentElement; n = n.parentElement) {
          const cs = getComputedStyle(n);
          const bf = cs.backdropFilter;
          const a = alpha(cs.backgroundColor);
          const name = n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (n.className && typeof n.className === 'string' ? '.' + n.className.trim().split(/\s+/).join('.') : '');
          if (bf && bf !== 'none') out.push(`${name} backdrop-filter ${bf}`);
          if (a > 0 && a < 0.999) out.push(`${name} translucent background ${cs.backgroundColor}`);
          // A glass host paints its material in SIBLING layers under the
          // content, not in its own background: a visible lens, veil or
          // translucent plate there is glass under the leaf too.
          for (const layer of n.children) {
            if (!layer.matches('.lg__lens, .lg__plate, .lg__tint')) continue;
            const ls = getComputedStyle(layer);
            if (ls.display === 'none' || ls.visibility === 'hidden') continue;
            const lr = layer.getBoundingClientRect();
            if (!lr.width || !lr.height) continue;
            const lbf = ls.backdropFilter;
            const la = alpha(ls.backgroundColor);
            const img = ls.backgroundImage && ls.backgroundImage !== 'none';
            if (lbf && lbf !== 'none') out.push(`${name} > ${layer.className} backdrop-filter ${lbf}`);
            if ((la > 0 && la < 0.999) || img) out.push(`${name} > ${layer.className} translucent layer ${ls.backgroundColor}${img ? ' + image' : ''}`);
          }
        }
      }
      return [...new Set(out)];
    };
    const page = await b.newPage({ viewport: { width: 1440, height: 1400 } });
    await page.goto(`http://127.0.0.1:${srv.address().port}/`);
    const failures = [];
    for (const s of states) {
      const bad = await page.evaluate(probe, { ...s, alphaSrc: alphaOf.toString() });
      if (bad.length) failures.push(`${JSON.stringify(s)}:\n  ${bad.join('\n  ')}`);
    }
    assert.deepEqual(failures, [], failures.join('\n'));

    // The detector itself: a number inside a color-mix(in oklab …) veil — the
    // blind spot the rgb-only reader had — must be reported.
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.id = 'canary';
      d.style.background = 'color-mix(in oklab, var(--sf-base) 50%, transparent)';
      d.innerHTML = '<span class="pp-num" data-probe-leaf>7</span>';
      document.querySelector('.route-workbench__content').appendChild(d);
    });
    const caught = await page.evaluate(probe, { mode: 'dark', tone: null, glass: 'on', tint: 'tinted', alphaSrc: alphaOf.toString() });
    assert.ok(caught.some((l) => /^div#canary translucent background oklab/.test(l)), `the oklab veil is caught: ${caught.join(' | ')}`);
  } finally {
    await b.close();
    srv.close();
  }
});
