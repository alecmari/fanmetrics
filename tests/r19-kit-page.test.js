'use strict';

// tests/r19-kit-page.test.js — K20, the kit page (1.9 Plan B, Task 6).
// The page draws whatever KIT holds, in array order: one tray per entry, one
// card per specimen with the state name under it. It is a dev-only route,
// reached with localStorage sa_dev_screen = 'kit', never in the sidebar and
// never written to sa_route.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (rel) => pathToFileURL(path.join(SOCIAL, rel)).href;

let KIT;
let kit;
let renderKitPage;
let specimensOf;
let DEV_SCREENS;
let DEV_ONLY_ROUTES;
test.before(async () => {
  kit = await import(url('components/kit/index.js'));
  ({ KIT } = kit);
  ({ renderKitPage, specimensOf } = await import(url('screens/kit/index.js')));
  ({ DEV_SCREENS } = await import(url('core/dev-switch.js')));
  ({ DEV_ONLY_ROUTES } = await import(url('state/index.js')));
});

// The page's markup for one entry: from its data-kit-id hook to the next one.
function entrySlices(html) {
  const starts = [...html.matchAll(/data-kit-id="/g)].map((m) => m.index);
  return starts.map((s, i) => html.slice(s, starts[i + 1] ?? html.length));
}

// ── the brief's own ─────────────────────────────────────────────────────────
test('the kit route is dev only', () => {
  assert.ok(DEV_SCREENS.includes('kit'));
  assert.ok(DEV_ONLY_ROUTES.has('kit'));
});

test('the page shows every kit entry and every one of its states', () => {
  const html = renderKitPage();
  // Task 15: an entry that takes outside data (K15's icon set) is drawn from
  // specimens(inputs); the page draws specimensOf(entry), the same states.
  for (const k of KIT) for (const s of specimensOf(k)) assert.ok(html.includes(s.html), `${k.id}:${s.state}`);
  for (const k of KIT) assert.deepEqual(specimensOf(k).map((s) => s.state), k.module.SPECIMENS.map((s) => s.state), `${k.id}: the same states`);
});

test('only one inverse card is shown per tray on the page', () => {
  const slices = entrySlices(renderKitPage());
  assert.equal(slices.length, KIT.length, 'one hooked tray per entry');
  for (const [i, slice] of slices.entries()) {
    const trays = (slice.match(/class="kit-tray[\s"]/g) || []).length;
    assert.equal(trays, 1, `${KIT[i].id}: its slice holds exactly its own tray`);
    const inv = (slice.match(/\bkit-card--inv\b/g) || []).length;
    assert.ok(inv <= 1, `${KIT[i].id}: ${inv} inverse cards in one tray`);
  }
});

// ── KIT ─────────────────────────────────────────────────────────────────────
test('KIT is frozen, in K order, and K20 (the page) is not an entry of itself', () => {
  assert.ok(Object.isFrozen(KIT));
  assert.ok(KIT.length >= 1);
  const ks = KIT.map((k) => k.k);
  for (const n of ks) assert.ok(Number.isInteger(n) && n >= 1 && n <= 21 && n !== 20, `K${n}`);
  assert.deepEqual(ks, [...ks].sort((a, b) => a - b), 'entries are in K order');
  assert.equal(new Set(KIT.map((k) => k.id)).size, KIT.length, 'ids are unique');
  for (const k of KIT) {
    assert.ok(Object.isFrozen(k));
    assert.ok(k.title && typeof k.title === 'string');
    assert.ok(Array.isArray(k.module.STATES) && Array.isArray(k.module.SPECIMENS));
  }
});

test('the tray and card are entry K16 with id tray', () => {
  const entry = KIT.find((k) => k.id === 'tray');
  assert.ok(entry);
  assert.equal(entry.k, 16);
  assert.equal(typeof entry.module.tray, 'function');
});

test('index re-exports the render functions by name', () => {
  assert.equal(typeof kit.tray, 'function');
  assert.equal(typeof kit.card, 'function');
});

test('the kit index is pure', () => assert.deepEqual(importsOutsideKit('components/kit/index.js'), []));

// ── the page ────────────────────────────────────────────────────────────────
test('the page has one title, and the state name under each specimen', () => {
  const html = renderKitPage();
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.match(html, /<h1 class="kitp-title">Kit<\/h1>/);
  for (const k of KIT) {
    assert.ok(html.includes(`data-kit-id="${k.id}"`), `${k.id} has its hook`);
    for (const s of k.module.SPECIMENS) {
      assert.ok(html.includes(`<span class="kitp-state">${s.state}</span>`), `${k.id}:${s.state} names its state`);
    }
  }
});

test('the page draws KIT in array order', () => {
  const html = renderKitPage();
  const order = [...html.matchAll(/data-kit-id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, KIT.map((k) => k.id));
});

test('the page is registered as a screen with no ctx reads', async () => {
  const screens = await import(url('core/screens.js'));
  const meta = screens.getScreenMeta('kit');
  assert.ok(meta, 'kit is registered');
  assert.deepEqual(meta.ctxKeys, []);
});

test('the barrel loads the kit page', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'index.js'), 'utf8');
  assert.match(src, /^import '\.\/kit\/index\.js';$/m);
});

// Ledger 213: `export *` drops a name two modules both export, silently.
// Apart from STATES and SPECIMENS (left out on purpose), every name a kit
// module exports is exported by that module alone and reaches the barrel as
// the same value.
test('no two kit modules export the same name, so the barrel drops nothing but STATES and SPECIMENS', async () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'components', 'kit', 'index.js'), 'utf8');
  const files = [...src.matchAll(/^export \* from '\.\/([a-z-]+\.js)';$/gm)].map((m) => m[1]);
  assert.ok(files.length >= 22, `the barrel re-exports every kit module (got ${files.length})`);
  const owner = new Map();
  for (const file of files) {
    const mod = await import(url(`components/kit/${file}`));
    for (const name of Object.keys(mod)) {
      if (name === 'STATES' || name === 'SPECIMENS') continue;
      assert.ok(!owner.has(name), `${name} is exported by both ${owner.get(name)} and ${file}`);
      owner.set(name, file);
      assert.equal(kit[name], mod[name], `the barrel carries ${name} from ${file}`);
    }
  }
  assert.equal('STATES' in kit, false);
  assert.equal('SPECIMENS' in kit, false);
});

test('the kit page is never in the sidebar', async () => {
  const { NAV_ITEMS } = await import(url('layout/shell.js'));
  const routes = (NAV_ITEMS || []).map((i) => i && (i.route || i.id));
  assert.ok(!routes.includes('kit'));
});

test('the page partial uses only tokens', () => assert.deepEqual(rawValuesIn('20-kit-page.css'), []));

// ── wide specimens: an entry's optional cols (Task 7 fix round, R37) ───────
test('an entry with cols 1 or 2 gets one or two wide columns; without cols, the auto-fill grid', () => {
  const tray = KIT.find((k) => k.id === 'tray');
  const specsClass = (entry) => /<div class="(kitp-specs[^"]*)">/.exec(renderKitPage([entry]))[1];
  assert.equal(specsClass({ ...tray, cols: 1 }), 'kitp-specs kitp-specs--c1');
  assert.equal(specsClass({ ...tray, cols: 2 }), 'kitp-specs kitp-specs--c2');
  assert.equal(tray.cols, undefined, 'the tray entry has no cols');
  assert.equal(specsClass(tray), 'kitp-specs');
  for (const bad of [0, 3, '2', 1.5, 'wide']) {
    assert.throws(() => renderKitPage([{ ...tray, cols: bad }]), /cols/, `cols ${bad}`);
  }
  assert.ok(renderKitPage().includes('kitp-specs kitp-specs--c2'), 'the button entry asks for two');
});

test('the page partial gives the column classes and falls back to one column when narrow', () => {
  const css = fs.readFileSync(path.join(SOCIAL, 'styles', '20-kit-page.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.kitp-specs--c1\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);\s*\}/);
  assert.match(css, /\.kitp-specs--c2\s*\{\s*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);\s*\}/);
  assert.match(css, /\.kitp-entry\s*\{\s*container:\s*kitp-entry \/ inline-size;\s*\}/);
  assert.match(css, /@container kitp-entry \(width < \d+px\)\s*\{\s*\.kitp-specs--c2\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);\s*\}\s*\}/);
});

test('every caption carries its full words, escaped, in a title on the caption (live gate Minor 2)', () => {
  const html = renderKitPage();
  const labels = [...html.matchAll(/<span class="kitp-label"([^>]*)>([^<]*)<\/span>/g)];
  assert.ok(labels.length > 100, 'every specimen');
  for (const [, attrs, text] of labels) assert.equal(attrs, ` title="${text}"`);
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'screens', 'kit', 'index.js'), 'utf8');
  assert.match(src, /<span class="kitp-label" title="\$\{escapeHtml\(s\.label\)\}">\$\{escapeHtml\(s\.label\)\}<\/span>/);
});
