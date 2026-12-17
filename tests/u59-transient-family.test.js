'use strict';

// tests/u59-transient-family.test.js
//
// UNIT U5.9 — the transient-surface family rebuild.
//
// AUDIT F-42 "Activity is the unchanged 1.0.2 drawer … redesign as a supported
// transient-plane surface with substrate-responsive glass at its chrome/frame,
// an opaque legible run-history plate, source-anchored materialization."
//
// AUDIT F-43 "treat [Search and Keyboard Shortcuts] as one source-anchored
// command material: substrate-derived edge response, scale-dependent thickness,
// immediate focus/press illumination, opaque inner result/table plates, and
// physical open/close symmetry."
//
// This unit is OPTICAL. Wave 3's dialog semantics are FROZEN, and the gates
// below are written so that any drift in them fails here rather than in a
// screen-reader session:
//
//   1  all three surfaces emit the SAME tier class set and the data-glass
//      attribute the engine's scan selector requires (`.lg[data-glass]` —
//      omitting it was live bug B-2)
//   2  the Activity panel's ARIA is byte-identical to Wave 3's
//   3  the Wave-3 focus engines keep their contract (roster, API, Tab trap)
//   4  every text-bearing node lives inside `.lg__content`
//   5  no nested `.lg`
//   6  00-base.css declares no material for `.activity-panel`, and the
//      geometry it does declare is unchanged
//   7  `.pal-dialog` has left every Tier-2 group; `#cfg` / `.xq-chippop` have
//      not
//   8  the Scrim Plane is untouched and `.pal-overlay` is still in the
//      data-glass="off" family
//   9  the area budget is measured on a real engine pass at 1440x900, in the
//      worst reachable state, and BOTH planes are green
//  10  the single-open family is closed — Activity, palette and sheet are
//      mutually exclusive, so the worst state is one transient surface
//  11  no retired route is emitted by the Activity panel
//  12  all three materialize in and out with CRITICAL damping, and none of
//      them applies a slideIn/slideOut/fadeIn keyframe from this unit's files
//
// No jsdom in this repo — the DOM work reuses the hand-rolled shim idiom from
// tests/u57-materialization.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (...p) => path.join(ROOT, ...p);
const read = (...p) => fs.readFileSync(R(...p), 'utf8');
const rendererUrl = (rel) => require('url').pathToFileURL(R('renderer', 'social', rel)).href;

const ACTIVITY_JS = read('renderer', 'social', 'layout', 'activity-panel.js');
const PALETTE_JS = read('renderer', 'social', 'components', 'command-palette.js');
const APP_JS = read('renderer', 'social', 'app.js');
const BASE_CSS = read('renderer', 'social', 'styles', '00-base.css');
const GLASS_CSS = read('renderer', 'social', 'styles', '96-glass.css');
const GLASS_JS = read('renderer', 'social', 'components', 'glass.js');

// Source assertions are about CODE. Every one of these files documents at
// length what it must NOT do, so a raw-text scan would fail on the rationale.
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const cssCode = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/* ═══════════════════════════════════════════════════════════════════════════
   HTML helpers — the three surfaces, rendered for real.
   ═══════════════════════════════════════════════════════════════════════════ */

const ACTIVITY_FIXTURE = {
  runs: [
    { id: 1, status: 'ok', platform: 'instagram', platformUsername: '@delia', runType: 'profile', startedAt: '2026-08-20T10:00:00.000Z', finishedAt: '2026-08-20T10:01:00.000Z', durationMs: 60000 },
    { id: 2, status: 'failed', platform: 'facebook', platformUsername: '@delia', runType: 'profile', startedAt: '2026-08-20T09:00:00.000Z', finishedAt: '2026-08-20T09:00:30.000Z', errorMessage: 'login required' },
  ],
  inFlight: [{ id: 3, platform: 'tiktok', platformUsername: '@delia', startedAt: '2026-08-20T11:00:00.000Z' }],
  failedLast24h: 1,
  successLast24h: 1,
  generatedAt: '2026-08-20T11:00:05.000Z',
};

const PALETTE_CTX = { palette: { open: true, query: '', activeIndex: 0 }, discography: null };
const SHEET_CTX = { shortcutSheetOpen: true };

async function surfaces() {
  const { renderActivityPanel } = await import(rendererUrl('layout/activity-panel.js'));
  const { commandPaletteHtml, shortcutSheetHtml } = await import(rendererUrl('components/command-palette.js'));
  return {
    activity: renderActivityPanel(ACTIVITY_FIXTURE, {}),
    palette: commandPaletteHtml(PALETTE_CTX),
    sheet: shortcutSheetHtml(SHEET_CTX),
  };
}

/** The opening tag of the glass surface inside one of the three strings. */
function surfaceTag(html, cls) {
  const re = new RegExp(`<(aside|div)[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>`);
  const m = html.match(re);
  assert.ok(m, `a <${cls}> opening tag exists`);
  return m[0];
}

function classListOf(tag) {
  const m = tag.match(/class="([^"]*)"/);
  return (m ? m[1] : '').split(/\s+/).filter(Boolean);
}

/** The inner HTML of the surface element (everything after its opening tag). */
function surfaceInner(html, cls) {
  const tag = surfaceTag(html, cls);
  const start = html.indexOf(tag) + tag.length;
  return html.slice(start);
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · ONE MATERIAL, THREE SURFACES
   ═══════════════════════════════════════════════════════════════════════════ */

const TIER_SET = ['lg', 'lg--overlay', 'lg--sheet'];

test('U5.9-1 · all three surfaces emit the same tier class set AND the data-glass attribute', async () => {
  const s = await surfaces();
  const cases = [
    ['activity', s.activity, 'activity-panel'],
    ['palette', s.palette, 'pal-dialog'],
    ['sheet', s.sheet, 'sheet-dialog'],
  ];
  for (const [name, html, cls] of cases) {
    const tag = surfaceTag(html, cls);
    const classes = classListOf(tag);
    for (const t of TIER_SET) {
      assert.ok(classes.includes(t), `${name} carries ${t} (got: ${classes.join(' ')})`);
    }
    // THE ATTRIBUTE IS THE MOUNT. components/glass.js's scan selector is
    // `.lg[data-glass]`; a `.lg` without it is a surface the engine never
    // mounts — which shipped once, as live bug B-2, and is why this is its own
    // assertion rather than a detail of the one above.
    assert.match(tag, /\sdata-glass(?=[\s>=])/, `${name} carries the data-glass attribute`);
  }

  // …and it is the SAME set, not three overlapping ones.
  const sets = cases.map(([, html, cls]) => classListOf(surfaceTag(html, cls)).filter((c) => TIER_SET.includes(c)).sort().join(' '));
  assert.equal(new Set(sets).size, 1, `one tier set across the family (got ${JSON.stringify(sets)})`);
});

test('U5.9-1b · the scan selector this depends on is still `.lg[data-glass]`', () => {
  assert.match(code(GLASS_JS), /querySelectorAll\('\.lg\[data-glass\]'\)/,
    'if the engine ever stops requiring the attribute, the emitters above are over-specified, not wrong — but this must be a deliberate change');
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE FROZEN ARIA
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-2 · the Activity panel\'s ARIA is byte-identical to Wave 3\'s', async () => {
  const s = await surfaces();
  const tag = surfaceTag(s.activity, 'activity-panel');
  // The exact byte sequence Wave 3 shipped, in Wave 3's order.
  const ARIA = ' role="dialog" aria-modal="true" aria-label="Activity"';
  assert.ok(tag.includes(ARIA), `the frozen ARIA string is present verbatim (tag: ${tag})`);
  // 2026-09-24 optimize-16 U27: the old "hashes to itself" assertion compared
  // a sha256 of ARIA with a sha256 of the same slice — a restated includes().
  // The invariant it meant is that each attribute appears ONCE with its value.
  for (const attr of ['role', 'aria-modal', 'aria-label']) {
    assert.equal((tag.match(new RegExp(` ${attr}="`, 'g')) || []).length, 1, `exactly one ${attr} on the panel`);
  }
  assert.ok(!/role="complementary"/.test(s.activity), 'still never complementary');
  assert.match(s.activity, /class="activity-title activity-head-title" tabindex="-1"/,
    'the heading keeps tabindex="-1" — the modality engine focuses it, and it must not become a tab stop');

  // The sheet and the palette keep theirs too.
  // U-LC1 RE-FILM: the palette's dialog ROLE moved from `.pal-dialog` to its
  // wrapping `.pal-cluster`, so the trap can be swept from the element that
  // actually contains the whole palette — the pill AND its four glass
  // satellites, which live outside the pill by material law. There is still
  // exactly ONE dialog in the tree; it simply names the right box now.
  assert.ok(surfaceTag(s.palette, 'pal-cluster').includes(' role="dialog" aria-modal="true" aria-label="Command palette"'));
  assert.ok(!surfaceTag(s.palette, 'pal-dialog').includes('role="dialog"'), 'and the pill no longer claims a second one');
  assert.ok(surfaceTag(s.sheet, 'sheet-dialog').includes(' role="dialog" aria-modal="true" aria-labelledby="sheet-title"'));
  assert.match(s.palette, /data-modal-stop/, 'the palette keeps its outside-click stop');
  assert.match(s.sheet, /data-modal-stop/, 'so does the sheet');
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 · THE WAVE-3 ENGINES ARE UNTOUCHED
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-3 · overlay-modality.js keeps the covering-overlay roster and API this family relies on', async () => {
  // 2026-09-24 optimize-16 U27: this used to be a whole-file sha256 pin on
  // core/overlay-modality.js and components/dialog-focus.js. It was re-pinned
  // on every legitimate edit and never caught a regression, because a digest
  // cannot say WHAT changed. The contract it stood for is asserted directly:
  // the exact roster of covering overlays (this test), the public engine API
  // (below), the Tab trap's behaviour (U5.9-3a, plus tests/u34-overlay-
  // modality.test.js F-38a..c for overlay-modality's own trap).
  const MODALITY = code(read('renderer', 'social', 'core', 'overlay-modality.js'));
  const roster = [...MODALITY.matchAll(/registerCoveringOverlay\(\{\s*selector: '([^']+)', heading: '([^']+)', covering: ([^}]+?)\s*\}\)/g)]
    .map((m) => [m[1], m[2], m[3].trim()]);
  assert.deepEqual(roster, [
    ['.jr-panel', '#jr-title', 'COVERING_MEDIA'],
    ['.activity-panel', '.activity-head-title', "'always'"],
    ['.pal-cluster', '#sa-palette-search', "'always'"],
    ['.sheet-dialog', '#sheet-title', "'always'"],
  ], 'the covering-overlay roster is exactly these four, in this order — a new or widened registration is a deliberate edit here');
  // No two registrations share a selector: one node is never arbitrated by
  // two controllers.
  assert.equal(new Set(roster.map((r) => r[0])).size, roster.length, 'registrations are disjoint by selector');
  // The disjointness the old `:not()` bought is structural: the `?` sheet
  // emits no `.pal-cluster`.
  assert.ok(!/\.pal-cluster/.test(read('renderer', 'social', 'components', 'command-palette.js').split('shortcutSheetHtml')[1] || ''),
    'the `?` sheet emits no .pal-cluster, so the two controllers stay disjoint');

  const mod = await import(rendererUrl('core/overlay-modality.js'));
  for (const name of ['applyOverlayModality', 'panelFocusRing', 'handleTrapKeydown', 'openerSelectorFor',
    'restoreOpener', 'registerCoveringOverlay', 'bindOverlayModality', 'syncAriaExpansion']) {
    assert.equal(typeof mod[name], 'function', `overlay-modality exports ${name}()`);
  }
  assert.equal(mod.COVERING_MEDIA, '(max-width: 900px)', 'the Journal still covers at the same 900px breakpoint CSS declares');
});

test('U5.9-3a · dialog-focus.js still traps Tab inside the dialog and skips non-stops', async () => {
  // Behavioural replacement for the dialog-focus.js hash pin (see U5.9-3).
  const df = await import(rendererUrl('components/dialog-focus.js'));
  const prevDoc = globalThis.document;
  const listeners = [];
  const mkEl = (name, attrs = {}, size = 10) => ({
    name, offsetWidth: size, offsetHeight: size,
    hasAttribute: (a) => Object.prototype.hasOwnProperty.call(attrs, a),
    getAttribute: (a) => (a in attrs ? attrs[a] : null),
    focus() { globalThis.document.activeElement = this; },
  });
  const first = mkEl('first');
  const mid = mkEl('mid');
  const last = mkEl('last');
  const disabled = mkEl('disabled', { disabled: '' });
  const hidden = mkEl('hidden', { 'aria-hidden': 'true' });
  const collapsed = mkEl('collapsed', {}, 0);
  let seenSelector = '';
  const root = {
    querySelectorAll(sel) { seenSelector = sel; return [first, disabled, mid, hidden, collapsed, last]; },
    querySelector() { return null; },
    contains: (el) => [first, mid, last, disabled, hidden, collapsed].includes(el),
  };
  try {
    globalThis.document = {
      activeElement: null,
      addEventListener: (type, fn) => listeners.push([type, fn]),
      querySelector: (sel) => (sel === '.u59-test-dialog' ? root : null),
    };
    assert.deepEqual(df.focusablesIn(root).map((e) => e.name), ['first', 'mid', 'last'],
      'disabled, aria-hidden and zero-size nodes are never Tab stops');
    assert.match(seenSelector, /\[tabindex\]:not\(\[tabindex="-1"\]\)/,
      'a tabindex="-1" heading (the modality engine\'s focus target) is excluded from the ring');

    df.installDialogFocusTrap('.u59-test-dialog');
    df.installDialogFocusTrap('.u59-test-dialog');
    assert.equal(listeners.length, 1, 'installing the same trap twice binds one listener');
    const onKey = listeners[0][1];
    const press = (shiftKey, key = 'Tab') => {
      const ev = { key, shiftKey, prevented: false, preventDefault() { this.prevented = true; } };
      onKey(ev);
      return ev;
    };

    globalThis.document.activeElement = last;
    assert.equal(press(false).prevented, true, 'Tab off the last stop is intercepted');
    assert.equal(globalThis.document.activeElement, first, '…and wraps to the first');
    assert.equal(press(true).prevented, true, 'Shift-Tab off the first stop is intercepted');
    assert.equal(globalThis.document.activeElement, last, '…and wraps to the last');
    globalThis.document.activeElement = mid;
    assert.equal(press(false).prevented, false, 'Tab between inner stops is left to the browser');
    globalThis.document.activeElement = { name: 'outside' };
    press(false);
    assert.equal(globalThis.document.activeElement, first, 'focus outside the dialog is pulled back in');
    globalThis.document.activeElement = last;
    assert.equal(press(false, 'Escape').prevented, false, 'a non-Tab key is never intercepted');
  } finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  }
});

test('U5.9-3b · 97-backdrop.css (the Scrim Plane\'s neighbour) stays an inert substrate under the transient family', () => {
  // 2026-09-24 optimize-16 U27: this was a whole-file sha256 pin, re-pinned
  // four times (U6.5, the perceptibility retune, S9 performance, the visual
  // audit) and never once red for a real regression. What U5.9 actually
  // needs from its neighbour is asserted here; everything the substrate's own
  // owner changes (motion, chroma, timing) is gated in full by
  // tests/u65-animated-backgrounds.test.js.
  const css = cssCode(read('renderer', 'social', 'styles', '97-backdrop.css'));
  // 2026-09-27 optimize-16 w2c: the retired #field is deleted; the substrate
  // is now the static #ambient (§2.3), fixed at z-index -1.
  const field = /#ambient\s*\{([^}]*)\}/.exec(css);
  assert.ok(field, '#ambient is declared');
  assert.match(field[1], /position:\s*fixed/, 'the substrate is fixed to the viewport');
  assert.match(field[1], /z-index:\s*-1\b/, 'the substrate sits beneath every transient surface');
  assert.match(field[1], /pointer-events:\s*none/, 'the substrate never takes a click from a panel or scrim');
  assert.equal(/backdrop-filter/.test(css), false, 'the substrate is what the glass refracts — it is never a lens itself');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim());
  const reach = selectors.filter((sel) => /\.(activity-|pal-|sheet-|lg\b|jr-panel|modal-overlay|sa-confirm)/.test(sel));
  assert.deepEqual(reach, [], 'the substrate never styles a transient surface, scrim or glass lens');
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 · EVERY GLYPH ON THE PLATE
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-4 · every text-bearing node sits inside one .lg__content wrapper', async () => {
  const s = await surfaces();
  for (const [name, html, cls] of [['activity', s.activity, 'activity-panel'], ['palette', s.palette, 'pal-dialog'], ['sheet', s.sheet, 'sheet-dialog']]) {
    const inner = surfaceInner(html, cls);
    const openIdx = inner.indexOf('<div class="lg__content">');
    assert.ok(openIdx >= 0, `${name} opens a .lg__content wrapper`);
    // Nothing but whitespace may precede it inside the surface: content
    // emitted BEFORE the wrapper would sit under the engine's own layers,
    // which are inserted as the element's first children at mount time.
    assert.equal(inner.slice(0, openIdx).trim(), '', `${name} emits no content ahead of .lg__content`);
    assert.equal((inner.match(/class="lg__content"/g) || []).length, 1, `${name} has exactly one content layer`);
    // No emitter may hand-write a material LAYER — those are the engine's.
    for (const layer of ['lg__lens', 'lg__plate', 'lg__tint', 'lg__gloss', 'lg__rim', 'lg__grain']) {
      assert.ok(!inner.includes(layer), `${name} does not hand-author .${layer}`);
    }
  }

  // The law this enforces, still stated where it is enforced.
  assert.match(cssCode(GLASS_CSS), /\.lg__content\s*\{[^}]*z-index:\s*7/, 'the content layer is still z7');
  // SUPERSEDED (UNIT S5, OWNER RULING 10.6e, 2026-08-27) — the bare `+ .40`
  // literal this line used to pin was only opaque-clamped in LIGHT (floor
  // .72 + .40 = 1.12); DARK read .95, five points short of the ceiling. The
  // lift now comes from a shared --g-overlay-a-lift token (.50) that clamps
  // both themes to 100% — see tests/s5-overlay-opacity-and-group-headings
  // .test.js for the full pin (token, every plate/beak consumer, worst-case
  // opacity arithmetic). This line still enforces "the overlay plate stays
  // opaque at every slider position"; it just names the current mechanism.
  assert.match(cssCode(GLASS_CSS), /\.lg--overlay > \.lg__plate,[\s\S]{0,200}var\(--g-a\) \+ var\(--g-overlay-a-lift\)/,
    'the overlay plate keeps its clamped lift — opaque at every slider position, both themes');
});

test('U5.9-4b · the sheet rung\'s plate covers the tightest content inset in the family', () => {
  const css = cssCode(GLASS_CSS);
  const m = css.match(/\.lg--sheet > \.lg__plate\s*\{([^}]*)\}/);
  assert.ok(m, '.lg--sheet declares its own plate inset');
  const inset = Number((m[1].match(/inset:\s*(\d+)px/) || [])[1]);
  assert.ok(Number.isFinite(inset), 'the inset is a plain px value');
  // --space-2 (8px) is the tightest content inset in the family (.pal-foot,
  // .pal-listbox, .sheet-table td). The plate must reach further in than that,
  // or those glyphs stand on the translucent band.
  assert.ok(inset < 8, `the plate reaches inside the 8px floor (got ${inset}px)`);
  // …and it must still leave a visible band: a plate at inset 0 would hide the
  // lens entirely and the surface would stop being glass at all.
  assert.ok(inset > 0, `a glass band survives at the frame (got ${inset}px)`);
});

/* ═══════════════════════════════════════════════════════════════════════════
   5 · NO GLASS ON GLASS
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-5 · no descendant of any of the three surfaces carries .lg', async () => {
  const s = await surfaces();
  for (const [name, html, cls] of [['activity', s.activity, 'activity-panel'], ['palette', s.palette, 'pal-dialog'], ['sheet', s.sheet, 'sheet-dialog']]) {
    const inner = surfaceInner(html, cls);
    for (const m of inner.matchAll(/class="([^"]*)"/g)) {
      const classes = m[1].split(/\s+/).filter(Boolean);
      assert.ok(!classes.includes('lg'), `${name} has no nested .lg (found on: ${m[1]})`);
      assert.ok(!classes.some((c) => c.startsWith('lg--')), `${name} has no nested tier class (found on: ${m[1]})`);
    }
  }
  assert.match(cssCode(GLASS_CSS), /\.lg \.lg:not\(\.lg--specimen\) \.lg__lens\s*\{[^}]*backdrop-filter:\s*none\s*!important/,
    'the nested-glass kill is still in force');
});

/* ═══════════════════════════════════════════════════════════════════════════
   6 · 00-base.css OWNS GEOMETRY, NOT MATERIAL
   ═══════════════════════════════════════════════════════════════════════════ */

function blockBody(css, selector) {
  const i = cssCode(css).indexOf(selector);
  assert.ok(i >= 0, `${selector} exists`);
  const rest = cssCode(css).slice(i + selector.length);
  return rest.slice(0, rest.indexOf('}'));
}

test('U5.9-6 · .activity-panel declares no material in 00-base.css, and its geometry is unchanged', () => {
  const body = blockBody(BASE_CSS, '.activity-panel {');
  for (const prop of ['background', 'border', 'border-radius', 'box-shadow', 'isolation']) {
    assert.ok(!new RegExp(`(^|;|\\s)${prop}\\s*:`).test(body),
      `.activity-panel must not declare ${prop} — the material lives in 96-glass.css (got: ${body.trim()})`);
  }
  // The geometry, byte-for-byte what it was.
  for (const decl of [
    'position: fixed',
    'top: 16px',
    'right: 16px',
    'width: 380px',
    'max-height: calc(100vh - 96px)',
    'display: flex',
    'flex-direction: column',
    'z-index: 200',
    'overflow: hidden',
  ]) {
    assert.ok(body.includes(decl), `.activity-panel keeps its geometry: ${decl}`);
  }
});

test('U5.9-6b · neither partial re-declares a backdrop-filter on a surface the Scrim Plane owns', () => {
  // 96- sorts last, so a duplicate here would lose anyway and only leave two
  // descriptions of one surface to drift.
  const baseActivityBackdrop = blockBody(BASE_CSS, '.activity-backdrop {');
  assert.ok(!/backdrop-filter/.test(baseActivityBackdrop), '00-base.css declares no blur for the Activity scrim');
  const paletteCss = cssCode(read('renderer', 'social', 'styles', '10-command-palette.css'));
  assert.ok(!/backdrop-filter/.test(paletteCss), '10-command-palette.css declares no blur at all');
  // …and no material on .pal-dialog there either.
  const palDialog = blockBody(read('renderer', 'social', 'styles', '10-command-palette.css'), '.pal-dialog {');
  for (const prop of ['background', 'border', 'box-shadow']) {
    assert.ok(!new RegExp(`(^|;|\\s)${prop}\\s*:`).test(palDialog), `.pal-dialog declares no ${prop} in its geometry partial`);
  }
  // ONE backdrop-filter per surface: the engine mounts exactly one lens, and
  // the Tier-2 recipe must no longer reach these three. `.pal-dialog` may
  // still be NAMED in 96-glass.css — it owns the content LAYER rule for the
  // family — but it may never again carry material there.
  const palRules = [...cssCode(GLASS_CSS).matchAll(/([^{}]*\.pal-dialog[^{}]*)\{([^}]*)\}/g)];
  for (const [, sel, body] of palRules) {
    assert.match(sel, /\.pal-dialog > \.lg__content/, `the only .pal-dialog rule left here is the content layer (found: ${sel.trim()})`);
    for (const prop of ['background', 'backdrop-filter', 'box-shadow', 'border:']) {
      assert.ok(!body.includes(prop), `and it declares no ${prop}`);
    }
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   7 · THE TIER-2 GROUPS
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-7 · .pal-dialog left every Tier-2 group; #cfg and .xq-chippop are in all of them', () => {
  const css = cssCode(GLASS_CSS);
  // The five groups the palette used to belong to: the control-plane fill, the
  // transient fill, the shadow pair, its light-mode variant, and the radius.
  const groups = [
    { name: 'control-plane fill', re: /#cfg,\n\.expl-chassis \.xq-chippop \{\n\s*background: var\(--plane-control\)/ },
    { name: 'transient fill', re: /#cfg,\n\.expl-chassis \.xq-chippop \{\n\s*background: var\(--plane-transient\)/ },
    { name: 'shadow', re: /#cfg,\n\.expl-chassis \.xq-chippop \{\n\s*--g-shadow: \.28;/ },
    { name: 'light-mode shadow', re: /html:not\(\[data-mode="dark"\]\) #cfg,\nhtml:not\(\[data-mode="dark"\]\) \.expl-chassis \.xq-chippop \{ --g-shadow: \.14; \}/ },
    { name: 'radius', re: /#cfg,\n\.expl-chassis \.xq-chippop \{ border-radius: var\(--r-lg\); \}/ },
  ];
  for (const g of groups) {
    assert.match(css, g.re, `the ${g.name} group still carries #cfg and .xq-chippop, and no longer carries .pal-dialog`);
  }
  // The off-switch family keeps them too.
  assert.match(css, /html\[data-glass="off"\] #cfg,\nhtml\[data-glass="off"\] \.expl-chassis \.xq-chippop/,
    'the Tier-2 fallback family is unchanged');
});

/* ═══════════════════════════════════════════════════════════════════════════
   8 · THE SCRIM PLANE
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-8 · the Scrim Plane is byte-identical and .pal-overlay is still switched off with it', () => {
  const css = GLASS_CSS;
  const SCRIM = [
    '.activity-backdrop { backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); }',
    '.modal-overlay { backdrop-filter: blur(2.5px); -webkit-backdrop-filter: blur(2.5px); }',
    '.sa-confirm-backdrop { backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }',
    '.pal-overlay { backdrop-filter: blur(2.5px); -webkit-backdrop-filter: blur(2.5px); }',
  ];
  for (const line of SCRIM) assert.ok(css.includes(line), `Scrim Plane line unchanged: ${line}`);
  // B3: the family GREW (`.am-backdrop`, `.drawer-backdrop`, `.collect-overlay`
  // joined it), so this checks membership rather than a byte-exact four-row
  // block. The completeness of the family is enforced by the sweep in
  // tests/u34-overlay-modality.test.js; what U5.9-8 owns is that the four
  // scrims IT is about are still in it. Stricter than before on the four, and
  // no longer breakable by a legitimate fifth.
  const offBlock = /((?:html\[data-glass="off"\][^,{]*,\s*)*html\[data-glass="off"\][^,{]*)\{([^}]*backdrop-filter:\s*none[^}]*)\}/.exec(cssCode(css));
  assert.ok(offBlock, 'the data-glass="off" scrim neutraliser exists');
  for (const sel of ['.activity-backdrop', '.modal-overlay', '.pal-overlay', '.sa-confirm-backdrop']) {
    assert.ok(offBlock[1].includes(`html[data-glass="off"] ${sel}`),
      `${sel} is still in the data-glass="off" family`);
  }
  assert.match(offBlock[2], /backdrop-filter:\s*none/);
  // A scrim has no source, so it keeps its fade (U5.7's ruling) — and the
  // surfaces above it must not.
  const paletteCss = cssCode(read('renderer', 'social', 'styles', '10-command-palette.css'));
  assert.match(paletteCss, /\.pal-overlay \{[^}]*animation: fadeIn/, 'the scrim keeps its fadeIn');
});

/* ═══════════════════════════════════════════════════════════════════════════
   9 · THE AREA BUDGET — MEASURED, TWO PLANES
   ═══════════════════════════════════════════════════════════════════════════ */

/* A DOM shim sized for exactly one job: let glass.js's OWN scan build its OWN
   records, then let its OWN areaBudget measure them. The nodes are scanned at
   0x0 — which is the path a popover already takes (`rebuild` bails before it
   ever reaches the canvas or getComputedStyle) — and only then given their real
   boxes, so no displacement map is generated and the measurement is still the
   engine's, not a restatement of it. */
// Every shim node ever created, so a second install can DISCONNECT the first
// one's nodes: components/glass.js is a module singleton and its record list
// survives between tests in this file. glassScan drops records whose element
// has left the DOM, which is exactly what this reproduces.
const ALL_SHIM_NODES = [];

function installBudgetDom() {
  for (const n of ALL_SHIM_NODES) {
    n.isConnected = false;
    for (const c of n.children) c.isConnected = false;
  }
  const registry = [];
  const mkEl = (cls) => {
    const classes = new Set(String(cls).split(/\s+/).filter(Boolean));
    const el = {
      tagName: 'DIV',
      children: [],
      dataset: {},
      isConnected: true,
      _box: { left: 0, top: 0, width: 0, height: 0 },
      style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
      classList: {
        contains: (c) => classes.has(c),
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => classes.add(x)); },
      get firstElementChild() { return el.children[0] || null; },
      insertBefore(child, before) {
        const i = before ? el.children.indexOf(before) : -1;
        if (i < 0) el.children.push(child); else el.children.splice(i, 0, child);
        child.isConnected = true;
        return child;
      },
      querySelector(sel) {
        const want = String(sel).replace(/^\./, '');
        return el.children.find((c) => c.classList.contains(want)) || null;
      },
      getBoundingClientRect() {
        const b = el._box;
        return { ...b, right: b.left + b.width, bottom: b.top + b.height };
      },
    };
    return el;
  };
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.document = {
    documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' } },
    body: mkEl('body'),
    createElement: () => mkEl(''),
    createElementNS: () => mkEl(''),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.lg[data-glass]' ? registry.slice() : []),
    addEventListener() {}, removeEventListener() {},
  };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '', borderTopLeftRadius: '12px' });
  return {
    registry,
    add(cls, box) {
      const el = mkEl(cls);
      el.setAttribute = () => {};
      registry.push(el);
      ALL_SHIM_NODES.push(el);
      return { el, show: () => { el._box = { ...box }; } };
    },
    reset() { registry.length = 0; },
  };
}

// The three surfaces at their worst reachable extent on a 1440x900 viewport,
// derived from the CSS rather than guessed:
//   activity  380px wide  x  calc(100vh - 96px) = 804px   (00-base.css)
//   palette   560px wide  x  70vh               = 630px   (10-command-palette)
//   sheet     480px wide  x  80vh               = 720px   (10-command-palette)
const WORST = {
  activity: { left: 1044, top: 16, width: 380, height: 804 },
  palette: { left: 440, top: 108, width: 560, height: 630 },
  sheet: { left: 480, top: 90, width: 480, height: 720 },
};
// The persistent chrome plane: the topbar's eight `.lg` capsules (layout/
// shell.js), 38px tall, ~790px of total width.
const CHROME = [
  { left: 16, top: 12, width: 200, height: 38 },
  { left: 224, top: 12, width: 120, height: 38 },
  { left: 352, top: 12, width: 38, height: 38 },
  { left: 398, top: 12, width: 120, height: 38 },
  { left: 526, top: 12, width: 200, height: 38 },
  { left: 734, top: 12, width: 38, height: 38 },
  { left: 780, top: 12, width: 38, height: 38 },
  { left: 826, top: 12, width: 38, height: 38 },
];

test('U5.9-9 · the engine\'s own budget is green on BOTH planes in the worst reachable state', async () => {
  const env = installBudgetDom();
  const glass = await import(rendererUrl('components/glass.js'));

  // The persistent plane, always on screen.
  const chrome = CHROME.map((b) => env.add('cpill lg', b));
  // Every transient surface at its worst extent. They are registered together
  // and shown ONE AT A TIME, because the single-open family (test 10) is what
  // makes one-at-a-time the worst case that actually exists.
  const transients = {
    activity: env.add('activity-panel lg lg--overlay lg--sheet', WORST.activity),
    palette: env.add('pal-dialog lg lg--overlay lg--sheet', WORST.palette),
    sheet: env.add('pal-dialog sheet-dialog lg lg--overlay lg--sheet', WORST.sheet),
  };

  glass.glassScan();                 // records built at 0x0 — no map generated
  for (const c of chrome) c.show();  // the chrome plane is now real

  const report = {};
  for (const key of Object.keys(transients)) {
    // Only this surface is on screen; the others measure 0x0, which areaBudget
    // charges as nothing — the same thing a closed surface does in the app.
    for (const k of Object.keys(transients)) {
      // A closed surface is not in the document at all; the shim's equivalent
      // is a box the budget's own offscreen test skips outright.
      transients[k].el._box = k === key ? { ...WORST[k] } : { left: 0, top: -4000, width: 0, height: 0 };
    }
    const b = glass.areaBudget();
    report[key] = b;

    assert.equal(b.over, false,
      `${key}: budget green — chrome ${b.label}, transient ${b.transientLabel}, large ${b.large}/${b.largeCap}, full ${b.fullArea}/${b.fullAreaCap}`);
    assert.equal(b.overArea, false, `${key}: chrome plane within 25% (${(b.area * 100).toFixed(1)}%)`);
    assert.equal(b.overTransient, false, `${key}: transient plane within 30% (${(b.transientArea * 100).toFixed(1)}%)`);
    assert.equal(b.transient, 1, `${key}: exactly one transient surface is charged`);
    // The chrome plane's own figure must NOT have absorbed the transient one —
    // that is the whole point of the split.
    assert.ok(b.area < 0.05, `${key}: the chrome plane is charged the capsules only (${(b.area * 100).toFixed(1)}%)`);
    assert.ok(b.transientArea > 0.2, `${key}: the transient surface is charged in FULL, not discounted (${(b.transientArea * 100).toFixed(1)}%)`);
  }

  // The measured numbers, recorded in the assertion message of the tightest
  // one so a regression reports what it actually cost.
  const worst = Object.entries(report).sort((a, b2) => b2[1].transientArea - a[1].transientArea)[0];
  assert.ok(worst[1].transientArea <= 0.30,
    `the worst reachable transient state is ${worst[0]} at ${(worst[1].transientArea * 100).toFixed(1)}% of 30%`);
});

test('U5.9-9b · the split is real: two transient surfaces at once WOULD bust the cap', async () => {
  // The refutation of the exclusivity ruling. If the single-open family ever
  // regresses, the budget must say so rather than absorb it — this is the
  // state test 10 exists to make unreachable, asserted here as genuinely over.
  const env = installBudgetDom();
  const glass = await import(rendererUrl('components/glass.js'));
  const a = env.add('activity-panel lg lg--overlay lg--sheet', WORST.activity);
  const p = env.add('pal-dialog lg lg--overlay lg--sheet', WORST.palette);
  glass.glassScan();
  a.show(); p.show();
  const b = glass.areaBudget();
  assert.equal(b.transient, 2, 'both are charged to the transient plane');
  assert.equal(b.overTransient, true, `two at once busts 30% (${(b.transientArea * 100).toFixed(1)}%)`);
  assert.equal(b.over, true, 'and the verdict is honest about it');
});

test('U5.9-9b · glassBudget reports both planes, and `over` is true if EITHER busts', () => {
  const js = code(GLASS_JS);
  assert.match(js, /const CAP_AREA = 0\.25;/, 'the chrome plane keeps its cap');
  assert.match(js, /const CAP_TRANSIENT_AREA = 0\.30;/, 'the transient plane has its own');
  assert.match(js, /const TRANSIENT_CLASS = 'lg--sheet';/, 'sorted by the tier class, not a second marker');
  // The verdict is a disjunction over BOTH planes and BOTH count caps —
  // neither may be dropped from it.
  const m = js.match(/const over = overArea([\s\S]*?);\n/);
  assert.ok(m, 'glassBudget computes `over`');
  for (const term of ['overTransient', 'CAP_LARGE', 'CAP_FULL_AREA']) {
    assert.ok(m[1].includes(term), `the verdict still includes ${term}`);
  }
  // The measurement sorts by plane.
  assert.match(js, /classList && n\.el\.classList\.contains\(TRANSIENT_CLASS\)/,
    'areaBudget reads the live class rather than a cached flag');
  assert.match(js, /transientArea:/, 'the transient figure is reported');
  assert.match(js, /transientAreaCap:/, 'so is its cap');
});

/* ═══════════════════════════════════════════════════════════════════════════
   10 · THE SINGLE-OPEN FAMILY
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-10 · Activity, the palette and the sheet are mutually exclusive', async () => {
  // The palette ⇄ sheet half is Wave 3's, and still holds.
  const pal = await import(rendererUrl('components/command-palette.js'));
  const ctx = { palette: null, shortcutSheetOpen: true };
  pal.openPalette(ctx);
  assert.equal(ctx.shortcutSheetOpen, false, 'opening the palette closes the sheet');
  pal.toggleShortcutSheet(ctx);
  assert.equal(ctx.palette, null, 'opening the sheet closes the palette');

  // The Activity half is U5.9's, enforced as ONE invariant over the state in
  // app.js's render loop rather than at each of the four openers.
  const js = code(APP_JS);
  assert.match(js, /function _transientReconcile\(\)/, 'the family is reconciled in one place');
  assert.match(js, /const opened = TRANSIENT_SURFACES\.filter\(\(s\) => s\.isOpen\(\) && !_transientPrev\[s\.key\]\)/,
    'the surface that opened on this tick is the one that wins');
  assert.match(js, /superseded\.add\(s\.key\)/, 'every other open member of the family is closed');
  assert.match(js, /_transientBeforeRender\(\)\) return;/, 'and it runs before the repaint');
  // All three are in the family.
  const fam = js.match(/const TRANSIENT_SURFACES = \[([\s\S]*?)\n\];/);
  assert.ok(fam, 'the family is declared');
  for (const key of ["key: 'activity'", "key: 'palette'", "key: 'sheet'"]) {
    assert.ok(fam[1].includes(key), `the family includes ${key}`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   11 · NO RETIRED ROUTE
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-11 · the Activity panel emits no retired route', async () => {
  const { RETIRED_ROUTES } = await import(rendererUrl('core/retired-routes.js'));
  const s = await surfaces();
  const routes = [...s.activity.matchAll(/data-route="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(routes.length > 0, 'the fixture renders a failed row, so there IS a route to check');
  for (const r of routes) {
    assert.ok(!RETIRED_ROUTES.has(r), `data-route="${r}" is not retired`);
  }
  assert.deepEqual([...new Set(routes)], ['connections'],
    'U3.5 retargeted failedRunRoute to Connections and it stayed there');
});

/* ═══════════════════════════════════════════════════════════════════════════
   12 · MATERIALIZATION, BOTH DIRECTIONS, CRITICALLY DAMPED
   ═══════════════════════════════════════════════════════════════════════════ */

// U-LC1 (Liquid Command) director ruling, 2026-08-24 — a NARROWLY SCOPED
// amendment to U5.9-12, not a reopening of it. APPLE-MOTION-SPEC.md §1.1
// (owner-approved, Gate A) requires the palette's OPEN travel to carry one
// ~2% geometric overshoot; §8.8's "menus stay critically damped" default
// still governs everything else in this family. The amendment: the palette's
// arrival ALONE may resolve to DAMPING.SETTLE (materialize.js's new,
// narrowly-licensed curve — see its own header comment); Activity's and the
// sheet's arrival, and EVERY dismissal (all three surfaces, no exceptions —
// motion principle 2, "exits are never elastic"), stay pinned to CRITICAL,
// asserted explicitly below so the loosening cannot silently widen.
test('U5.9-12 · dismissal (all three surfaces) and Activity/sheet arrival stay CRITICAL; the palette OPEN travel alone rides SETTLE (U-LC1, APPLE-MOTION-SPEC.md §1.1)', () => {
  const js = code(APP_JS);
  assert.match(js, /import \{ initPressResponse, materializeIn, materializeOut, DAMPING \}/,
    'both directions are imported');
  // The ONE call site for materializeIn (shared by all three surfaces) now
  // branches on `s.key` — this ternary IS the whole scoping mechanism: every
  // key other than 'palette' still resolves to CRITICAL through it.
  assert.match(
    js,
    /materializeIn\(node, rect, \{\n\s*damping: s\.key === 'palette' \? DAMPING\.SETTLE : DAMPING\.CRITICAL,/,
    "the palette's arrival alone may ride SETTLE; Activity and the sheet resolve to CRITICAL through the same ternary",
  );
  // Dismissal (`_transientDismiss`, the ONE materializeOut call site, shared
  // by all three surfaces) is UNCHANGED — no ternary, no per-surface branch,
  // unconditionally CRITICAL.
  assert.match(js, /materializeOut\(node, rect, \{\n\s*damping: DAMPING\.CRITICAL/,
    'dismissal is critically damped for every surface, unconditionally — this unit adds no exit exception');
  assert.ok(!/DAMPING\.MOMENTUM/.test(js), 'MOMENTUM (the ~10%-overshoot curve) still has zero call sites in app.js');
  assert.match(js, /DAMPING\.SETTLE/, 'the new curve is actually referenced, not just imported');

  // Source anchors, one per surface.
  assert.match(js, /source: \(\) => _q\('\[data-action="toggle-activity"\]'\)/, 'Activity anchors to its toggle pill');
  assert.match(js, /source: \(\) => _q\('#searchcap'\) \|\| _q\('#searchbtn'\)/, 'the palette anchors to the search capsule');
  assert.match(js, /_sheetSourceRect = _rectOf\(pal\)/, 'the sheet anchors to the palette it came from');

  // The classification rule, stated once and only once.
  assert.match(js, /const instant = superseded\.has\(s\.key\) \|\| navigating \|\| deferred;/,
    'supersession and navigation are the instant cases; everything else waits for the travel');

  // The focus lifecycle: entry at arrival start, opener restore at dismissal
  // start. Both through the Wave-3 identity contract.
  assert.match(js, /onStart: \(\) => \{ _transientRestoreOpener\(s\); \}/, 'opener restore fires at dismissal START');
  assert.match(js, /onStart: \(\) => \{\n\s*const target = s\.focusIn\(\);/, 'focus entry fires at arrival START');
});

test('U5.9-12b · this unit applies no entrance keyframe to the three surfaces', () => {
  // The keyframes themselves STAY in 00-base.css — the post drawer and others
  // still consume them. What must be gone is any APPLICATION of them to these
  // three surfaces, from the files this unit owns.
  const base = cssCode(BASE_CSS);
  for (const sel of ['.activity-panel', '.pal-dialog', '.sheet-dialog']) {
    const i = base.indexOf(`${sel} {`);
    if (i < 0) continue;
    const body = base.slice(i, base.indexOf('}', i));
    assert.ok(!/animation:/.test(body), `${sel} applies no keyframe in 00-base.css`);
  }
  assert.match(base, /@keyframes slideIn \{/, 'the keyframes themselves are untouched — other consumers exist');
  assert.match(base, /@keyframes fadeIn \{/);
  const glassCssBody = cssCode(GLASS_CSS);
  assert.ok(!/\.lg--sheet[^{]*\{[^}]*animation:/.test(glassCssBody), 'the lg rung applies no keyframe either');
  // …and no emitter reaches for one of the three banned entrance keyframes.
  // (activity-panel.js does still carry `animation-delay` on the in-flight
  // spinner and the live dot — a RUNNING-state indicator, not an entrance, and
  // not this unit's to touch.)
  for (const [name, src] of [['activity-panel.js', ACTIVITY_JS], ['command-palette.js', PALETTE_JS]]) {
    for (const kf of ['slideIn', 'slideOut', 'fadeIn']) {
      assert.ok(!code(src).includes(kf), `${name} applies no ${kf}`);
    }
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   13 · RENDERER LAW
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.9-13 · the emitters stay inside renderer law', () => {
  for (const [name, src] of [['activity-panel.js', ACTIVITY_JS], ['command-palette.js', PALETTE_JS]]) {
    assert.ok(!/\bon(click|input|change|keydown|mouseover)\s*=/.test(code(src)), `${name} uses no inline handler`);
    assert.ok(/escapeHtml/.test(src), `${name} escapes interpolated values`);
    assert.ok(!/require\(|process\.|window\.api\./.test(code(src)), `${name} reaches no Node surface`);
  }
  // Tokens only — no raw colour or radius arrived with the material.
  const newCss = cssCode(GLASS_CSS);
  const sheetBlocks = [...newCss.matchAll(/\.lg--sheet[^{]*\{([^}]*)\}/g)].map((m) => m[1]).join(';');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(sheetBlocks), 'no hex literals on the lg rung');
  assert.ok(!/\brgba?\(/.test(sheetBlocks), 'no rgb literals either');
});
