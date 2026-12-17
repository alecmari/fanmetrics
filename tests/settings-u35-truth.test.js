'use strict';

// U3.5 — Settings truth, Appearance convergence, shell verbs.
//
// Six audit findings, one file, because they share one subject: whether what
// the Settings surface SAYS matches what the app DOES.
//
//   F-12  Appearance is presented twice and the two presentations collided on
//         element ids, so a preview written on one landed on the other; and a
//         commit on one left the other stale. Both are closed here.
//   F-36  The backdrop hue-preset swatches reported the OPPOSITE of the hue
//         they were on.
//   F-14  Settings rows printed repo paths, preload symbols and internal
//         decision ids to the owner as if they were provenance.
//   F-21  Team & devices was a two-panel surface with zero controls; its first
//         fix was an honest "not available yet" card, and THAT card became the
//         false claim once this build shipped the coworker alpha. The row now
//         pins the retired sentences as absent.
//   F-22  The notification bell.
//   F-41  A ⌘K command that opened a presentation layer over no report.
//
// Plus the deep-link lane: the settings section pre-select wrote a key the
// live chassis does not read, four CTAs still used a retired Settings
// sub-section id, and two shared components named surfaces the product
// deleted.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => path.join(ROOT, 'renderer', 'social', p);
const readRenderer = (p) => fs.readFileSync(R(p), 'utf8');

// ── A minimal DOM, enough for the two Appearance surfaces ───────────────────
//
// Both read `document.documentElement` for the live theme and paint readouts
// by querying the document. Nothing here simulates layout; it simulates
// exactly the four operations the painters perform.

function makeStyle() {
  const props = new Map();
  return {
    getPropertyValue: (k) => (props.has(k) ? props.get(k) : ''),
    setProperty: (k, v) => props.set(k, String(v)),
    removeProperty: (k) => props.delete(k),
  };
}

function makeClassList() {
  const set = new Set();
  return {
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, on) => (on ? set.add(c) : set.delete(c)),
    contains: (c) => set.has(c),
  };
}

function makeNode(tag, attrs) {
  const node = {
    tagName: String(tag).toUpperCase(),
    attrs: Object.assign({}, attrs),
    textContent: '',
    hidden: false,
    style: makeStyle(),
    classList: makeClassList(),
    children: [],
    parentElement: null,
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; },
    insertBefore(c) { this.children.unshift(c); c.parentElement = this; return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
  };
  // `dataset` and the attribute map are ONE store, as they are in a real DOM:
  // theme.js writes `documentElement.dataset.mode` and the panel reads
  // `getAttribute('data-mode')`, so a stub where those diverge would pass a
  // round-trip the product would fail.
  const dashed = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  node.dataset = new Proxy({}, {
    get: (_t, k) => (typeof k === 'string' ? node.attrs[dashed(k)] : undefined),
    set: (_t, k, v) => { node.attrs[dashed(k)] = String(v); return true; },
    has: (_t, k) => Object.prototype.hasOwnProperty.call(node.attrs, dashed(k)),
    deleteProperty: (_t, k) => { delete node.attrs[dashed(k)]; return true; },
    ownKeys: () => Object.keys(node.attrs).filter((k) => k.startsWith('data-'))
      .map((k) => k.slice(5).replace(/-([a-z])/g, (_s, c) => c.toUpperCase())),
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });
  return node;
}

// Parse every tag in an HTML string into flat nodes. Sufficient because the
// painters only ever select on attributes, never on structure.
function parseNodes(html) {
  const out = [];
  const re = /<([a-zA-Z][\w-]*)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*\/?>/g;
  let m;
  while ((m = re.exec(html))) {
    const attrs = {};
    const are = /([^\s=]+)(?:="([^"]*)")?/g;
    let a;
    while ((a = are.exec(m[2] || ''))) {
      if (!a[1]) continue;
      attrs[a[1]] = a[2] == null ? '' : a[2];
    }
    out.push(makeNode(m[1], attrs));
  }
  return out;
}

function installDom(mode) {
  const docEl = makeNode('html', { 'data-mode': mode || 'light' });
  const store = new Map();
  const doc = {
    documentElement: docEl,
    head: makeNode('head'),
    body: makeNode('body'),
    _nodes: [],
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    querySelector() { return null; },
    querySelectorAll(sel) {
      const m = /^\[([^=]+)="([^"]*)"\]$/.exec(sel);
      if (!m) return [];
      return doc._nodes.filter((n) => n.getAttribute(m[1]) === m[2]);
    },
    getElementById(id) { return doc._nodes.find((n) => n.getAttribute('id') === id) || null; },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = doc;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.addEventListener = globalThis.addEventListener || (() => {});
  globalThis.removeEventListener = globalThis.removeEventListener || (() => {});
  globalThis.getComputedStyle = globalThis.getComputedStyle || (() => ({ getPropertyValue: () => '' }));
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.devicePixelRatio = 2;
  globalThis.requestAnimationFrame = globalThis.requestAnimationFrame || ((fn) => { fn(0); return 0; });
  globalThis.cancelAnimationFrame = globalThis.cancelAnimationFrame || (() => {});
  globalThis.window = globalThis.window || {};
  globalThis.window.innerWidth = 1440;
  globalThis.window.innerHeight = 900;
  globalThis.matchMedia = globalThis.matchMedia || (() => ({
    matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  return doc;
}

// ═══════════════════════════════════════════════════════════════════════════
// F-36 — the inverted hue-preset pressed state
// ═══════════════════════════════════════════════════════════════════════════

test('F-36: hueDistance is the shortest way round the wheel, including across the 0/359 seam', async () => {
  installDom();
  const { hueDistance } = await import('../renderer/social/components/appearance-panel.js');
  assert.equal(hueDistance(0, 0), 0, 'the same hue is zero degrees away from itself');
  assert.equal(hueDistance(10, 350), 20, 'ten past the seam is twenty from ten before it');
  assert.equal(hueDistance(350, 10), 20, 'and the measure is symmetric');
  assert.equal(hueDistance(0, 180), 180, 'opposite hues are the maximum distance apart');
  assert.equal(hueDistance(90, 270), 180);
  assert.equal(hueDistance(359, 1), 2, 'two degrees apart across the seam, not 358');
});

test('F-36: a preset swatch is PRESSED when it matches the well and NOT when it is opposite', async () => {
  installDom();
  const { isHuePresetActive } = await import('../renderer/social/components/appearance-panel.js');
  // The defect: the comparison direction was inverted, so the exact match
  // rendered unpressed and the opposite hue rendered pressed. This assertion
  // fails against the pre-fix predicate in BOTH directions.
  assert.equal(isHuePresetActive(0, 0), true, 'the matching swatch is the pressed one');
  assert.equal(isHuePresetActive(265, 265), true);
  assert.equal(isHuePresetActive(0, 180), false, 'the opposite swatch is NOT pressed');
  assert.equal(isHuePresetActive(265, 85), false);
  // Across the seam, an exact match still reads as one.
  assert.equal(isHuePresetActive(359, 359), true);
  // And a merely-near preset is not claimed as the selection.
  assert.equal(isHuePresetActive(10, 350), false);
  assert.equal(isHuePresetActive(350, 10), false);
});

test('F-36: the rendered editor presses exactly one swatch per well — the one it is on', async () => {
  installDom();
  const ap = await import('../renderer/social/components/appearance-panel.js');
  const bd = await import('../renderer/social/components/backdrop.js');
  ap.initAppearance();
  // Put well 0 ON a preset hue deliberately. Without this the wells sit on
  // accent-derived hues that are not presets, and BOTH the correct and the
  // inverted predicate happen to press almost nothing — the rendered check
  // would pass against the defect. Landing a well exactly on a preset is what
  // makes the assertion decisive.
  const target = bd.BD_HUE_PRESETS[1];
  ap.handleAppearanceAction(
    { dataset: { action: 'ap-bdwell', i: '0', h: String(target) } }, 'click',
  );
  const html = ap.renderBdEditor();
  const swatches = html.match(/<button class="hsw"[^>]*>/g) || [];
  assert.ok(swatches.length >= bd.BD_HUE_PRESETS.length, 'the editor draws the preset rail');
  const pressed = swatches.filter((s) => /aria-pressed="true"/.test(s));
  // Every well starts on an accent-derived hue, which need not be a preset —
  // so the honest floor is "never more than one preset pressed per well", and
  // never the inverted "all but one pressed" the defect produced.
  const wells = (html.match(/<div class="hrow">/g) || []).length;
  assert.ok(wells > 0, 'at least one well is drawn');
  assert.ok(
    pressed.length <= wells,
    `at most one pressed swatch per well; got ${pressed.length} pressed across ${wells} wells`,
  );
  assert.ok(
    pressed.length < swatches.length - wells,
    'the inverted predicate pressed nearly every swatch — that must not be the shape',
  );

  // Well 0 is ON a preset, so exactly that preset's swatch must be pressed in
  // the first well's rail — and the swatch opposite it must not be.
  const firstRail = html.slice(html.indexOf('<div class="hrow">'));
  const firstRailEnd = firstRail.indexOf('</div>');
  const railHtml = firstRail.slice(0, firstRailEnd);
  const railSwatches = railHtml.match(/<button class="hsw"[^>]*>/g) || [];
  const onTarget = railSwatches.filter((sw) => sw.includes(`data-h="${target}"`));
  assert.equal(onTarget.length, 1, 'the target preset is drawn once');
  assert.match(onTarget[0], /aria-pressed="true"/, 'the swatch the well is ON reads as pressed');
  assert.equal(
    railSwatches.filter((sw) => /aria-pressed="true"/.test(sw)).length, 1,
    'and it is the ONLY pressed swatch in that well\'s rail',
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// F-12 — two surfaces, one store
// ═══════════════════════════════════════════════════════════════════════════

// Element ids only. The leading whitespace is load-bearing: without it this
// also collects `data-id`, `data-run-id` and every other attribute ENDING in
// "id", none of which are in the document-wide namespace getElementById reads.
function idsIn(html) {
  const out = new Set();
  const re = /\sid="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) out.add(m[1]);
  return out;
}

test('F-12b: the overlay sheet and the Settings section emit DISJOINT element ids', async () => {
  installDom();
  const ap = await import('../renderer/social/components/appearance-panel.js');
  ap.initAppearance();
  const section = await import('../renderer/social/screens/settings/sections/appearance.js');

  // The deep colour editor is opened so its well ids are in the comparison
  // too — those were the other half of the getElementById surface.
  ap.handleAppearanceAction({ dataset: { action: 'ap-bdcust' } }, 'click');
  const overlayIds = idsIn(ap.renderAppearancePanel());
  const settingsIds = idsIn(section.renderAppearanceSection(null, { settingsDisc: {} }));

  // MEDIUM-4 · THE ONE EXEMPTION IS RETIRED. `areaOut` used to be deleted from
  // this set before the comparison, because components/glass.js looked the
  // readout up by that bare literal and renaming it meant editing a file the
  // unit did not own. It is now `apov-area-out` like every other id on this
  // surface, and glass.js resolves the readout by namespace instead of by one
  // hardcoded string — so there is nothing left to exempt, and the assertion
  // below covers every id the panel emits without a hole in it.
  assert.equal(overlayIds.has('areaOut'), false,
    'the bare `areaOut` id is gone — the namespace rule now has no exceptions');

  assert.ok(overlayIds.size > 0 && settingsIds.size > 0, 'both surfaces emit ids at all');
  const shared = [...overlayIds].filter((id) => settingsIds.has(id));
  assert.deepEqual(shared, [], `no id may be emitted by both surfaces; shared: ${shared.join(', ')}`);

  // And the namespaces are the declared ones, so a new id cannot quietly
  // rejoin the shared pool by being written without a prefix.
  for (const id of overlayIds) assert.match(id, /^apov-/, `overlay id '${id}' must be namespaced`);
  for (const id of settingsIds) assert.match(id, /^apset-/, `settings id '${id}' must be namespaced`);
});

test('F-12a: every Appearance control round-trips — a write on either surface shows on both', async () => {
  const doc = installDom();
  const ap = await import('../renderer/social/components/appearance-panel.js');
  const section = await import('../renderer/social/screens/settings/sections/appearance.js');
  ap.resetAppearance();

  // BOTH surfaces mounted at once — the condition under which the id
  // collision used to bite.
  // 2026-09-25 optimize-16 w1a: the Settings side is General › Appearance
  // plus Advanced › Materials (grain and the accent sliders moved there).
  const paint = () => {
    doc._nodes = parseNodes(
      ap.renderAppearancePanel() + section.renderAppearanceSection(null, { settingsDisc: {} })
        + section.renderAdvancedMaterialsRows({ settingsDisc: {} }),
    );
  };
  const readouts = (role) => doc.querySelectorAll(`[data-ap-out="${role}"]`).map((n) => n.textContent);

  // Each case: [what to click/drag, on which surface's dialect, what must agree]
  const cases = [
    ['ap-theme', { v: 'dark' }, 'click', () => ap.appearanceState(), (s) => assert.equal(s.dark, true)],
    ['ap-density', { v: 'compact' }, 'click', null, null],
    // 1.9 Task 9: Motion moved to the Liveliness slider (set-liveliness,
    // screens/settings/liveliness.js, tests/r19-liveliness-handler.test.js).
    ['ap-contrast', { v: 'more' }, 'click', () => ap.appearanceState(), (s) => assert.equal(s.contrast, 'more')],
    ['ap-surfaces', { v: 'solid' }, 'click', () => ap.appearanceState(), (s) => assert.equal(s.surfaces, 'solid')],
    ['ap-backdrop', { v: 'paper' }, 'click', () => ap.appearanceState(), (s) => assert.equal(s.backdrop, 'paper')],
    ['ap-bdmotion', { v: 'animated' }, 'click', null, null],
  ];
  for (const [action, ds, kind, read, check] of cases) {
    const ok = ap.handleAppearanceAction({ dataset: Object.assign({ action }, ds) }, kind);
    assert.equal(ok, true, `${action} must be handled`);
    if (check) check(read());
  }

  // GRAIN, from the quick popover's dialect — the control the two surfaces
  // used to describe with two different vocabularies (absolute value here,
  // next-value key there).
  ap.handleAppearanceAction({ dataset: { action: 'ap-grain', v: '0' } }, 'click');
  assert.equal(ap.appearanceState().grain, 0, 'the popover turned grain off');
  paint();
  let grainSegs = doc._nodes.filter((n) => n.getAttribute('data-action') === 'ap-grain');
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §2.3): the overlay sheet's
  // Backdrop section retired with the animated field, so grain is drawn by
  // the Settings surface only (Advanced › Materials); the store still
  // round-trips through the overlay's dialect.
  assert.ok(grainSegs.length >= 2, 'the Settings surface draws an On and an Off segment');
  for (const n of grainSegs) {
    const want = n.getAttribute('data-v') === '0' || n.getAttribute('data-value') === '0';
    assert.equal(n.getAttribute('aria-pressed'), String(want), 'both surfaces agree grain is off');
  }

  // And back on, this time through the SETTINGS dialect (`data-value`) — the
  // direction that used to be one-way.
  ap.handleAppearanceAction({ dataset: { action: 'ap-grain', v: '1' } }, 'click');
  assert.equal(ap.appearanceState().grain, 1, 'the settings surface turned grain back on');
  paint();
  grainSegs = doc._nodes.filter((n) => n.getAttribute('data-action') === 'ap-grain');
  for (const n of grainSegs) {
    const want = n.getAttribute('data-v') === '1' || n.getAttribute('data-value') === '1';
    assert.equal(n.getAttribute('aria-pressed'), String(want), 'both surfaces agree grain is on');
  }

  // TRANSLUCENCY — a two-phase control. The drag previews, and the preview
  // must land on BOTH readouts, not on whichever the markup put first.
  ap.handleAppearanceAction({ dataset: { action: 'ap-surfaces', v: 'glass' } }, 'click');
  paint();
  ap.handleAppearanceAction({ dataset: { action: 'ap-glass' }, value: '42' }, 'input');
  const glassOut = readouts('glass');
  // 2026-09-25 optimize-16 w1a: Settings draws a choice over the same stored
  // level, not a slider, so only the overlay carries a live readout; the
  // settings choice follows the stored level on commit. 1.9 D Task 6: the
  // Surfaces tiles (Clear · Tinted · Solid) carry that choice.
  assert.equal(glassOut.length, 1, 'the overlay carries the translucency readout');
  assert.ok(glassOut.every((t) => /42%/.test(t)), `the readout shows the dragged value; got ${JSON.stringify(glassOut)}`);
  ap.handleAppearanceAction({ dataset: { action: 'ap-glass' }, value: '85' }, 'change');
  paint();
  const clear = doc._nodes.filter((n) => n.getAttribute('data-action') === 'cz-set' && n.getAttribute('data-key') === 'glass' && n.getAttribute('data-value') === 'clear');
  assert.equal(clear.length, 1);
  assert.equal(clear[0].getAttribute('aria-checked'), 'true', 'a stored level ≥ .75 reads as Clear');

  // ACCENT hue + chroma, same shape.
  ap.handleAppearanceAction({ dataset: { action: 'ap-accent-hue' }, value: '123' }, 'input');
  const hueOut = readouts('hue');
  assert.equal(hueOut.length, 2, 'both surfaces carry an accent-hue readout');
  assert.ok(hueOut.every((t) => t === '123'), `both hue readouts preview together; got ${JSON.stringify(hueOut)}`);

  ap.handleAppearanceAction({ dataset: { action: 'ap-accent-chroma' }, value: '90' }, 'input');
  const chromaOut = readouts('chroma');
  assert.equal(chromaOut.length, 2, 'both surfaces carry an accent-chroma readout');
  assert.ok(new Set(chromaOut).size === 1, `both chroma readouts agree; got ${JSON.stringify(chromaOut)}`);
});

test('F-12: a committed write announces itself, so the other surface is never left stale', async () => {
  installDom();
  const ap = await import('../renderer/social/components/appearance-panel.js');
  ap.resetAppearance();

  const seen = [];
  const off = ap.onAppearanceChange((s) => seen.push(s.backdrop));
  ap.handleAppearanceAction({ dataset: { action: 'ap-backdrop', v: 'paper' } }, 'click');
  assert.deepEqual(seen, ['paper'], 'a commit notifies exactly once');

  // A DRAG must not: a re-render mid-drag destroys the range under the pointer.
  seen.length = 0;
  ap.handleAppearanceAction({ dataset: { action: 'ap-glass' }, value: '30' }, 'input');
  assert.deepEqual(seen, [], 'a preview is not a commit');

  // The release is.
  ap.handleAppearanceAction({ dataset: { action: 'ap-glass' }, value: '30' }, 'change');
  assert.equal(seen.length, 1, 'the release commits and announces');

  off();
  seen.length = 0;
  ap.handleAppearanceAction({ dataset: { action: 'ap-backdrop', v: 'field' } }, 'click');
  assert.deepEqual(seen, [], 'unsubscribing works');
});

test('F-12: ap-grain refuses a click that carries no value, instead of silently turning grain off', async () => {
  installDom();
  const ap = await import('../renderer/social/components/appearance-panel.js');
  ap.resetAppearance();
  assert.equal(ap.appearanceState().grain, 1, 'grain starts on');
  const handled = ap.handleAppearanceAction({ dataset: { action: 'ap-grain' } }, 'click');
  assert.equal(handled, false, 'a valueless grain click is not handled');
  assert.equal(ap.appearanceState().grain, 1, 'and grain is untouched');
});

// ═══════════════════════════════════════════════════════════════════════════
// F-14 — the vocabulary sweep, across every registered section
// ═══════════════════════════════════════════════════════════════════════════

const BANNED = [
  [/\.(js|mjs|cjs)\b/, 'a source-file name'],
  [/window\.api\./, 'a preload symbol'],
  [/\bSD-[A-Z0-9-]+\b/, 'an internal debt id'],
  [/\bD-U\d/, 'an internal deviation id'],
  [/PORT-MAP/, 'an internal planning document'],
  // ── A1 (F-14 residual, 2026-08-23) ─────────────────────────────────────
  // The Engine & insights section shipped an internal decisions register into
  // a normal Settings panel: five cards each stamped with the paragraph number
  // of a spec the owner has never seen (§11.1 … §11.5), one option labelled
  // with a superseded decision code ("Superseded R25 draft"), and the literal
  // string 'DECISION PENDING'. Every one of those was caught by a reader, not
  // by this sweep, because the sweep only knew about file names, preload
  // symbols and two id prefixes. These three rows close that class.
  [/§\s*\d/, 'a spec section number'],
  // Covers both shapes this repo uses: a bare 'R25' and a lettered 'R-P4'.
  [/\bR-?[A-Z]?\d{1,3}\b(?!\s*(?:%|px|ms|s\b))/, 'an internal decision code'],
  // Layer vocabulary. "Read model" is how the codebase talks about itself; the
  // owner needs to know what is and is not recorded, not which layer would
  // have recorded it. Same for the storage-shaped words beside it.
  [/\bread model\b/i, 'an internal layer name'],
  [/\bwrite model\b/i, 'an internal layer name'],
  [/\bnamespace\b/i, 'a storage-implementation word'],
  [/\bIPC\b/, 'a transport-implementation word'],
];

async function renderEverySection() {
  installDom();
  await import('../renderer/social/screens/settings/index.js');
  const view = await import('../renderer/social/screens/settings/view.js');
  const out = {};
  for (const id of view.registeredSettingsSections()) {
    out[id] = view.renderSettingsChassis(null, {
      settingsSectionId: id,
      settingsDisc: {},
      appVersion: '1.5.0',
      buildIdentity: {
        version: '1.5.0', shortSha: 'b069318', generation: 'V5 Signal', packaged: false,
      },
      organization: null,
    });
  }
  return out;
}

test('F-14: no registered Settings section shows the owner a repo path, a preload symbol or an internal id', async () => {
  const rendered = await renderEverySection();
  const ids = Object.keys(rendered);
  // 2026-09-25 optimize-16 w1a: Settings is seven job pages now (DESIGN-1.6 §5.9).
  assert.ok(ids.length >= 7, `every rail section must be registered; got ${ids.length}: ${ids}`);

  const offences = [];
  for (const [id, html] of Object.entries(rendered)) {
    // Strip the surface's own markup: an attribute value like data-action or a
    // class name is not copy the owner reads. Only TEXT is on trial.
    const text = html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');
    for (const [re, what] of BANNED) {
      const hit = text.match(re);
      if (hit) offences.push(`${id}: ${what} — "${hit[0]}" in "${text.slice(Math.max(0, hit.index - 60), hit.index + 60).trim()}"`);
    }
  }
  assert.deepEqual(offences, [], `sections must speak the owner's language:\n${offences.join('\n')}`);
});

test('F-14: the provenance slot still says WHERE a value comes from — it was rewritten, not emptied', async () => {
  const rendered = await renderEverySection();
  const withProv = Object.entries(rendered).filter(([, html]) => /class="sn-prov"/.test(html));
  // 2026-09-25 optimize-16 w1a: seven job pages, so the floor is three of seven.
  assert.ok(withProv.length >= 3, 'most sections still carry provenance lines');
  for (const [id, html] of withProv) {
    const lines = [...html.matchAll(/<div class="sn-prov">([\s\S]*?)<\/div>/g)]
      .map((m) => m[1].replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim());
    for (const line of lines) {
      assert.ok(line.length > 0, `${id}: a provenance slot must not render blank`);
      assert.ok(/\s/.test(line), `${id}: "${line}" reads as a token, not a sentence`);
    }
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// F-21 — Team & devices
// ═══════════════════════════════════════════════════════════════════════════

// F-21's ORIGINAL finding was a two-panel Team & devices surface with zero
// controls on it. Its first fix was the honest card that said collaboration was
// not available yet — TRUE at the time, and FALSE in this build, which ships the
// coworker alpha: a teammate redeems an invitation on Settings › Account, the
// first-run card tells them to, and the workspace transfer door is live. The
// owner had no way to ISSUE one, and this section was actively denying that any
// of it existed.
//
// So the assertion inverts, and the half that matters most is the same half it
// always was: THE SECTION MUST NOT MAKE A CLAIM THAT IS NOT TRUE. The retired
// sentences are named here individually so that re-introducing any one of them
// fails, rather than only the shape of the old card.

const RETIRED_TEAM_CLAIMS = [
  'Working with other people is not available yet',
  'Fanmetrics runs on one Mac today',
  'arrives together, because none of it is safe to ship by halves',
  'Pairing a second machine',
  'nothing on this page is waiting on you',
];

test('F-21: Team & devices makes no claim this build contradicts', async () => {
  const rendered = await renderEverySection();
  const html = rendered.team;
  assert.ok(html, 'the team section is registered');

  const paneAt = html.indexOf('<div class="sn-pane');
  assert.ok(paneAt >= 0, 'the Settings workbench pane is present');
  const body = html.slice(paneAt);
  const text = body.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');

  for (const claim of RETIRED_TEAM_CLAIMS) {
    assert.ok(
      !text.includes(claim),
      `the section still says "${claim}", which this build contradicts`,
    );
  }
  assert.ok(
    !/not available yet/i.test(text),
    'collaboration IS available in this build; the section must not say otherwise',
  );

  // The source, too: a retired sentence sitting in a branch this fixture does
  // not reach is still a sentence the product can print.
  const src = readRenderer('screens/settings/sections/team.js');
  const code = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const claim of RETIRED_TEAM_CLAIMS) {
    assert.ok(!code.includes(claim), `"${claim}" is still renderable from this section`);
  }

  // The rail badge is still absent: "you have not invited anyone" is a
  // configuration, not a fault, and the badge vocabulary is a claim about state.
  const mod = await import('../renderer/social/screens/settings/sections/team.js');
  assert.equal(typeof mod.teamBadge, 'undefined', 'the section declares no badge function');
  const rail = html.slice(0, paneAt);
  const teamItem = rail.match(/<[^>]*data-id="team"[^>]*>[\s\S]{0,240}/);
  if (teamItem) assert.ok(!/sn-badge/.test(teamItem[0]), 'the rail item carries no badge');
});

// ═══════════════════════════════════════════════════════════════════════════
// F-41 — the palette command with no report behind it
// ═══════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2b2 (u28): Meeting Mode is retired into Present, which composes its
// own Weekly document; its palette entry is "Present this week" (cmd-present),
// not the withdrawn cmd-meeting-present.
test('F-41: "Present report" is absent from the palette; Present replaces Meeting Mode', async () => {
  const nav = await import('../renderer/social/core/nav-index.js');
  assert.ok(
    !nav.COMMAND_ENTRIES.some((e) => e.id === 'cmd-meeting-present'),
    'the entry is withdrawn',
  );
  assert.ok(
    !/cmd-meeting-present/.test(readRenderer('components/command-palette.js')),
    'and its executor branch went with it',
  );
  const handlers = readRenderer('screens/present/handlers.js');
  assert.match(handlers, /'present-enter':/, 'Present keeps its own way in');
  assert.match(handlers, /'present-exit':/, 'and its own way out');
  // 2026-09-25 optimize-16 w2b2 (u28 fix round): only a compatibility stub
  // remains at this path (it registers Present) until the barrel import goes.
  assert.ok(!fs.existsSync(R('screens/meeting/index.js')) || /COMPATIBILITY STUB/.test(fs.readFileSync(R('screens/meeting/index.js'), 'utf8')),
    'Meeting Mode is deleted (a stub at most)');
  assert.ok(nav.COMMAND_ENTRIES.some((e) => e.id === 'cmd-present' && e.route === 'present'));
});

// ═══════════════════════════════════════════════════════════════════════════
// The deep-link lane
// ═══════════════════════════════════════════════════════════════════════════

test('deep-link: the settings pre-select writes the key the live chassis reads', async () => {
  const src = readRenderer('app.js');
  assert.match(
    src,
    /state\.route === 'settings' && target\.dataset\.section && isSettingsSection\(target\.dataset\.section\)/,
    'the guard is the rail\'s own predicate, not the legacy Set',
  );
  // 2026-09-25 optimize-16 w1d (1.1a spine): the id is resolved through
  // screens/settings/alias.js first, so state never stores a retired id.
  assert.match(src, /state\.settingsSectionId = resolveSettingsSection\(target\.dataset\.section\);/, 'and it writes the live key, alias-resolved');
  assert.ok(
    !/state\.settingsSection = target\.dataset\.section;/.test(src),
    'the legacy key is no longer written from the deep link',
  );
});

test('deep-link: a valid settings deep-link lands on its section, including the ruled eleventh', async () => {
  installDom();
  const { isSettingsSection, SETTINGS_SECTION_IDS } = await import('../renderer/social/screens/settings/rail.js');
  // 'personas' is live (U3.1) and the legacy Set never knew about it — the
  // exact case the repaired guard exists to admit.
  assert.equal(isSettingsSection('personas'), true);
  for (const id of SETTINGS_SECTION_IDS) assert.equal(isSettingsSection(id), true);
  // And Connections is NOT one — it is a first-class route now, which is why
  // the four CTAs below had to be retargeted rather than re-guarded.
  assert.equal(isSettingsSection('connections'), false);

  const view = await import('../renderer/social/screens/settings/view.js');
  await import('../renderer/social/screens/settings/index.js');
  const html = view.renderSettingsChassis(null, { settingsSectionId: 'personas', settingsDisc: {} });
  // 2026-09-25 optimize-16 w1a: a retired id resolves through the alias table
  // (screens/settings/alias.js) to its new home — Personas lives on Artists.
  assert.match(html, /data-section="artists"/, 'the chassis opens the deep-linked section');
  assert.match(html, /data-panel="pe-personas"/, 'and the personas panel is on it');
});


// 2026-09-24 optimize-16 C2: removed cases for components/health-inline.js (deleted runtime orphan)
test('deep-link: Diagnostics names no retired surface', async () => {
  const rendered = await renderEverySection();
  // 2026-09-25 optimize-16 w1a: Diagnostics & about is Advanced now.
  const diag = rendered.advanced.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');
  assert.ok(!/Fleet console/i.test(diag), 'no admin fleet console is advertised');
  assert.ok(!/\badmin\b/i.test(diag), 'and nothing is tagged as an admin product');
});

test('deep-link: the router keeps no Settings-connections residue', () => {
  const src = readRenderer('router/index.js');
  assert.ok(
    !/state\.settingsSection === 'connections'/.test(src),
    'the guard on a condition that can no longer be true is gone',
  );
  assert.match(src, /\n {2}state\.connections = null;/, 'the field is cleared unconditionally');
});

// ═══════════════════════════════════════════════════════════════════════════
// F-22 — the notification bell
// ═══════════════════════════════════════════════════════════════════════════
//
// VERDICT: CLOSED AS HONEST — RE-PINNED at UNIT S4 (10.6b bug fix, owner
// report 2026-08-27).
//
// The original finding here pinned the bell's route to Music › Pitching, on
// the theory that naming the destination in words made the claim honest even
// though the glyph itself couldn't. That was itself the bug: from any OTHER
// screen a click on the bell silently abandoned wherever the user was and
// dropped them on Music › Pitching, no matter what the click had nothing to
// do with. See tests/notif-bell-routing.test.js and the UNIT S4 comment in
// tests/shell-main-landmark-focus.test.js for the incident.
//
// THE FIX: the bell no longer routes anywhere. It opens its own popover
// (`notif-menu-toggle`, the same toggle/outside-click/Esc posture as
// `account-menu-toggle`) which states honestly that no notifications feed
// exists yet — see layout/shell.js's renderNotificationBell/
// renderNotificationMenu. The badge still reads the real unseen-pitch-count
// signal (a working number, kept), but the bell's own labels no longer claim
// a destination the click doesn't go to.
//
// What this pins: no route/section targeting survives on the bell, the
// toggle action and its aria-expanded state are present, and the labels say
// "notifications" honestly rather than naming a screen the click no longer
// visits.

test('F-22: the bell opens its own popover and claims no destination it does not go to', () => {
  const src = readRenderer('layout/shell.js');
  const fn = src.slice(src.indexOf('function renderNotificationBell'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));

  assert.match(body, /data-action="notif-menu-toggle"/, 'it opens its own popover rather than navigating');
  assert.ok(!/data-action="route"/.test(body), 'the bell no longer carries a route action');
  assert.ok(!/data-route="music"/.test(body), 'and no longer targets Music');
  assert.ok(!/data-section="pitching"/.test(body), 'and no longer targets the Pitching section');
  assert.match(body, /aria-expanded="\$\{open \? 'true' : 'false'\}"/, 'the popover open state is reported honestly');
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §5.1 "Bell"): the bell is named
  // "Alerts" (the popover header's own word) and its accessible name says
  // what the badge counts: "Alerts, N new".
  assert.match(body, /title="Alerts"/, 'the tooltip names what the control actually is');
  assert.ok(!/go to Music/i.test(body), 'no owner-facing copy claims the bell navigates to Music');
  // 2026-09-25 optimize-16 w1d fix round: the name spells out the two terms
  // of the one count ("Alerts, 3 need you, 6 new"); Needs-you to-dos are
  // never called "new".
  assert.match(body, /bellParts\(model\)/, 'the name reads the same two terms the count adds up');
  assert.match(body, /\$\{needs\} need you/, 'to-dos are named as to-dos');
  assert.match(body, /\$\{fresh\} new/, 'only unseen news is called new');
  // The glyph is deliberately the platform bell — unchanged by this fix.
  // Pinned so a future change to it is a decision rather than a drift.
  assert.match(body, /icon\('bell'/, 'the glyph is the conventional bell, by decision');
});
