'use strict';

// tests/status-rail.test.js — LF-1: the unified status rail.
//
// renderer/social/layout/status-rail.js (the scrape-progress card) mounts
// into the SAME fixed strip core/toast.js already owns
// (ensureStatusRailRoot), so the two entry types can never again render as
// two separate, overlapping fixed elements — this is the structural fix for
// the owner's live finding ("the scraping bar and the notification bar...
// gets confusing sometimes when they overlap").
//
// Covers:
//   1. buildScrapeRailVM — honest VM shape: null when idle, queued vs running
//      phases, determinate percent only when current/total are both real.
//   2. renderScrapeStatusCard — XSS guard: a malicious account/artist name in
//      title/detail is escaped, never emitted as raw markup.
//   3. Stacking-sibling guard — a toast (core/toast.js showToast) and the
//      scrape-progress card (updateScrapeStatusRail) end up as DOM SIBLINGS
//      under ONE shared root, never two separately-positioned fixed nodes.
//      The card stays the LAST child (pinned bottom) while the toast inserts
//      itself above it.
//   4. Reduced-motion — the new partial relies on 00-base.css's single
//      universal prefers-reduced-motion block (§6.4) rather than adding a
//      local one (the exact anti-pattern that block was introduced to kill).
//   5. app.js no longer stacks a `state.notice` banner for scrape start/
//      cancel/complete — the terminal outcomes route through showToast
//      instead (source-level check).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const STATUS_RAIL_PATH = path.resolve(__dirname, '..', 'renderer', 'social', 'layout', 'status-rail.js');
const TOAST_PATH = path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'toast.js');
const APP_PATH = path.resolve(__dirname, '..', 'renderer', 'social', 'app.js');

async function loadStatusRail() {
  return import('file://' + STATUS_RAIL_PATH);
}

// ---------------------------------------------------------------------------
// Minimal hand-rolled DOM shim (no jsdom in this repo — mirrors the
// FakeElement style used by tests/islands.test.js / tests/counter-island.test.js,
// extended with just enough surface for core/toast.js + status-rail.js:
// id/className/classList, setAttribute, style, insertBefore, createTextNode,
// and a document.getElementById that walks the live tree).
// ---------------------------------------------------------------------------

function _camelToDash(s) {
  return 'data-' + s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

class FakeClassList {
  constructor(el) { this._el = el; this._set = new Set(); }
  add(...names) { for (const n of names) this._set.add(n); this._sync(); }
  remove(...names) { for (const n of names) this._set.delete(n); this._sync(); }
  toggle(name, force) {
    const has = this._set.has(name);
    const next = force == null ? !has : !!force;
    if (next) this._set.add(name); else this._set.delete(name);
    this._sync();
    return next;
  }
  contains(name) { return this._set.has(name); }
  _sync() { this._el._className = Array.from(this._set).join(' '); }
  _fromString(str) {
    this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    this._el._className = String(str || '');
  }
}

class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this._attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this._textContent = '';
    this._className = '';
    this.id = '';
    this.style = {};
    this.classList = new FakeClassList(this);
    this.dataset = new Proxy({}, {
      get: (_t, prop) => this._attrs.get(_camelToDash(prop)),
      set: (_t, prop, val) => { this._attrs.set(_camelToDash(prop), val); return true; },
      has: (_t, prop) => this._attrs.has(_camelToDash(prop)),
    });
  }

  get className() { return this._className; }
  set className(v) { this.classList._fromString(v); }

  get textContent() { return this._textContent; }
  set textContent(v) {
    this._textContent = v == null ? '' : String(v);
    // Real DOM textContent-set removes children; mirror that so stale child
    // nodes (e.g. a previous count span) can't linger.
    for (const c of this.children) c.parentNode = null;
    this.children = [];
  }

  get firstChild() { return this.children[0] || null; }

  setAttribute(name, value) { this._attrs.set(name, String(value)); }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(newNode, refNode) {
    newNode.parentNode = this;
    if (refNode == null) { this.children.push(newNode); return newNode; }
    const i = this.children.indexOf(refNode);
    if (i < 0) { this.children.push(newNode); return newNode; }
    this.children.splice(i, 0, newNode);
    return newNode;
  }

  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parentNode = null;
    return child;
  }

  addEventListener() { /* no-op — fake env never fires transitionend */ }
}

class FakeTextNode {
  constructor(text) { this.tagName = '#text'; this._textContent = String(text == null ? '' : text); this.parentNode = null; }
  get textContent() { return this._textContent; }
}

function makeFakeDom() {
  const body = new FakeElement('body');
  const doc = {
    body,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
    getElementById(id) {
      const walk = (el) => {
        if (el.id === id) return el;
        for (const c of el.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(body);
    },
  };
  return doc;
}

// ---------------------------------------------------------------------------
// 1. buildScrapeRailVM — honest VM shape.
// ---------------------------------------------------------------------------

test('buildScrapeRailVM: nothing running -> null (honest absence, no fabricated idle bar)', async () => {
  const { buildScrapeRailVM } = await loadStatusRail();
  assert.equal(buildScrapeRailVM({ inFlight: [], platformsInFlight: [], commentsInFlight: [] }, {}, {}), null);
  assert.equal(buildScrapeRailVM(null, null, null), null);
});

test('buildScrapeRailVM: a run with no step yet reads "queued" / "Connecting…" — never a fabricated percent', async () => {
  const { buildScrapeRailVM } = await loadStatusRail();
  const vm = buildScrapeRailVM(
    { inFlight: [{ id: 'r1', accountName: 'Elias Thorne', platform: null }], platformsInFlight: [], commentsInFlight: [] },
    {},
    {},
  );
  assert.ok(vm);
  assert.equal(vm.phase, 'queued');
  assert.equal(vm.title, 'Elias Thorne');
  assert.equal(vm.percent, null);
  assert.equal(vm.current, null);
  assert.equal(vm.total, null);
});

test('buildScrapeRailVM: a run with a real current/total step -> determinate percent + "running"', async () => {
  const { buildScrapeRailVM } = await loadStatusRail();
  const vm = buildScrapeRailVM(
    {
      inFlight: [],
      platformsInFlight: [{ id: 'r2', accountName: 'Elias Thorne', platform: 'instagram' }],
      commentsInFlight: [],
    },
    { r2: { phase: 'posts', current: 7, total: 20 } },
    { instagram: { startedAt: Date.now() - 5000, lastSeen: Date.now(), lastMs: null } },
  );
  assert.ok(vm);
  assert.equal(vm.phase, 'running');
  assert.equal(vm.current, 7);
  assert.equal(vm.total, 20);
  assert.equal(vm.percent, 35);
  assert.match(vm.detail, /Instagram · posts/);
  assert.ok(vm.elapsedLabel, 'elapsed label should be derived from scrapeTiming');
});

test('buildScrapeRailVM: two artists running -> honest combined title, never a fabricated single name', async () => {
  const { buildScrapeRailVM } = await loadStatusRail();
  const vm = buildScrapeRailVM(
    {
      inFlight: [
        { id: 'r1', accountName: 'Elias Thorne', platform: null },
        { id: 'r2', accountName: 'Aria', platform: null },
      ],
      platformsInFlight: [],
      commentsInFlight: [],
    },
    {},
    {},
  );
  assert.equal(vm.title, '2 artists');
});

// ---------------------------------------------------------------------------
// 2. renderScrapeStatusCard — XSS guard.
// ---------------------------------------------------------------------------

test('renderScrapeStatusCard: a malicious account/artist name is escaped, never raw markup', async () => {
  const { renderScrapeStatusCard } = await loadStatusRail();
  const html = renderScrapeStatusCard({
    phase: 'running',
    title: '<img src=x onerror=alert(1)>',
    detail: '"><script>alert(2)</script>',
    percent: 40,
    current: 4,
    total: 10,
    elapsedLabel: '0:45',
  });
  assert.ok(!html.includes('<img src=x'), 'raw <img onerror> must never appear');
  assert.ok(!html.includes('<script>alert(2)</script>'), 'raw <script> must never appear');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
});

test('renderScrapeStatusCard: null vm renders nothing', async () => {
  const { renderScrapeStatusCard } = await loadStatusRail();
  assert.equal(renderScrapeStatusCard(null), '');
});

// ---------------------------------------------------------------------------
// 3. Stacking-sibling guard.
// ---------------------------------------------------------------------------

test('status rail: the scrape-progress card and a toast render as DOM SIBLINGS under ONE shared root, card pinned last', async () => {
  const doc = makeFakeDom();
  const priorDocument = global.document;
  const priorRAF = global.requestAnimationFrame;
  const priorSetTimeout = global.setTimeout;
  global.document = doc;
  // Neutralize timers/rAF so showToast's dismiss/entrance scheduling never
  // fires in this synchronous, DOM-only assertion (avoids a real 4.2s wait
  // and keeps the test purely structural).
  global.requestAnimationFrame = () => 0;
  global.setTimeout = () => 0;
  try {
    const { updateScrapeStatusRail, buildScrapeRailVM } = await loadStatusRail();
    const toastMod = await import('file://' + TOAST_PATH);

    const vm = buildScrapeRailVM(
      { inFlight: [{ id: 'r1', accountName: 'Elias Thorne', platform: null }], platformsInFlight: [], commentsInFlight: [] },
      {},
      {},
    );
    updateScrapeStatusRail(vm);

    const root = doc.getElementById('sa-toast-root');
    assert.ok(root, 'shared status-rail root must exist after mounting the scrape card');
    assert.equal(root.children.length, 1, 'only the scrape card so far');
    assert.equal(root.children[0].id, 'sa-scrape-status');

    toastMod.showToast('success', 'Refreshed instagram.');

    assert.equal(root.children.length, 2, 'toast + scrape card must be SIBLINGS under the SAME root — never two separate fixed containers');
    assert.equal(root.children[1].id, 'sa-scrape-status', 'the scrape card stays the LAST (pinned/bottom) child');
    assert.ok(root.children[0].className.includes('sa-toast'), 'the toast is the sibling that queues above the pinned card');

    // A second toast still inserts before the pinned card (queues correctly).
    toastMod.showToast('info', 'Already refreshing tiktok.');
    assert.equal(root.children.length, 3);
    assert.equal(root.children[2].id, 'sa-scrape-status', 'card remains pinned last through repeated toast insertions');

    // Once the scrape ends, the card is honestly removed — no stale "0%"
    // bar lingering after work is done — while toasts remain untouched.
    updateScrapeStatusRail(null);
    assert.equal(root.children.length, 2, 'scrape card removed cleanly, toasts unaffected');
    assert.ok(root.children.every((c) => c.id !== 'sa-scrape-status'));
  } finally {
    global.document = priorDocument;
    global.requestAnimationFrame = priorRAF;
    global.setTimeout = priorSetTimeout;
  }
});

test('status rail: updateScrapeStatusRail updates the SAME node in place across ticks (never recreates it) so the fill width can transition', async () => {
  const doc = makeFakeDom();
  const priorDocument = global.document;
  global.document = doc;
  try {
    const { updateScrapeStatusRail } = await loadStatusRail();
    updateScrapeStatusRail({ phase: 'running', title: 'Elias Thorne', detail: 'Instagram · posts', percent: 10, current: 2, total: 20, elapsedLabel: '0:05' });
    const first = doc.getElementById('sa-scrape-status');
    assert.ok(first);
    assert.equal(first._fillEl.style.width, '10%');

    updateScrapeStatusRail({ phase: 'running', title: 'Elias Thorne', detail: 'Instagram · posts', percent: 55, current: 11, total: 20, elapsedLabel: '0:09' });
    const second = doc.getElementById('sa-scrape-status');
    assert.equal(second, first, 'the SAME node must be reused across ticks — recreating it would give the fill nothing to transition FROM');
    assert.equal(second._fillEl.style.width, '55%');
  } finally {
    global.document = priorDocument;
  }
});

// ---------------------------------------------------------------------------
// 4. Reduced-motion — relies on the universal 00-base.css block, no local one.
// ---------------------------------------------------------------------------

test('95-status-rail.css: no local prefers-reduced-motion block (relies on the universal 00-base.css §6.4 block)', () => {
  const cssPath = path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '95-status-rail.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.ok(!/@media\s*\(prefers-reduced-motion/.test(css), 'this partial must not add its own reduced-motion block');
  // Sanity: the spin animation this relies on being collapsed globally is
  // actually present, so the "relies on the universal block" claim is
  // meaningful and not describing dead code.
  assert.match(css, /animation:\s*spin 1s linear infinite/);
});

// W-FIXWAVE (motion cluster, tokens-grammar.C0). This test used to assert the
// OPPOSITE — `assert.match(css, /@keyframes sa-status-shimmer/)` — as a sanity
// check that the reduced-motion claim above wasn't describing dead code. That
// made the suite actively defend a banned pattern: the motion law bans shimmer
// unconditionally, and "reduced-motion collapses it" is a floor, not a licence.
// The indeterminate fill is now static for every user, so the assertion is
// inverted into a regression fence.
test('95-status-rail.css: the indeterminate fill is STATIC — no shimmer keyframe, no sweep animation (motion law: no shimmer, ever)', () => {
  const cssPath = path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '95-status-rail.css');
  // Comments are stripped throughout: this partial's prose deliberately names
  // the deleted keyframe to explain WHY it went, and a doc comment must never
  // satisfy or trip a lint.
  const live = fs.readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  assert.ok(!/@keyframes\s+sa-status-shimmer/.test(live),
    'the sa-status-shimmer keyframe must stay deleted');

  // Isolate the indeterminate rule body and prove it carries no animation at
  // all — not just "not sa-status-shimmer" (a rename would slip through that).
  const rule = live.match(/\.sa-status-bar\.indeterminate\s+\.sa-status-bar-fill\s*\{([^}]*)\}/);
  assert.ok(rule, '.sa-status-bar.indeterminate .sa-status-bar-fill rule must still exist');
  assert.ok(!/animation/.test(rule[1]),
    `the indeterminate fill must declare no animation; got: ${rule[1].trim()}`);
  // It must still READ as indeterminate: a partial, non-transitioning fill.
  assert.match(rule[1], /width:\s*32%/);

  // Nothing else in this partial may sweep/shimmer either. `spin` is the one
  // sanctioned loop here (a real busy indicator for genuinely unbounded work).
  const loops = [...live.matchAll(/animation:\s*([a-zA-Z-]+)/g)].map((m) => m[1]);
  assert.deepEqual(loops.sort(), ['sa-status-card-in', 'spin'],
    `only the one-shot card enter and the busy spinner may animate here; got ${loops.join(', ')}`);
});

test('00-base.css: the universal reduced-motion block still exists and collapses all animations', () => {
  const cssPath = path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '00-base.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});

// ---------------------------------------------------------------------------
// 5. app.js no longer stacks a state.notice banner for scrape progress —
//    terminal outcomes route through showToast instead (source-level check,
//    matching this repo's own established convention for asserting wiring
//    without spinning up the full renderer).
// ---------------------------------------------------------------------------

test('app.js: scrape start/cancel/complete no longer set state.notice — they route through showToast', () => {
  const src = fs.readFileSync(APP_PATH, 'utf8');
  assert.ok(!src.includes("state.notice = { kind: 'info', text: 'Refreshing scrape data…' }"),
    'the old non-animated "Refreshing scrape data…" banner text must be gone — the status rail card covers this now');
  assert.ok(!src.includes("state.notice = { kind: 'info', text: 'Scrape cancelled.' }"),
    'scrape-cancelled must route through showToast, not the reset-banner');
  assert.match(src, /showToast\('info', 'Sweep cancelled\.'\)/);
  assert.match(src, /showToast\('success', 'Data collection complete/);
  assert.match(src, /import \{ buildScrapeRailVM, updateScrapeStatusRail \} from '\.\/layout\/status-rail\.js';/);
  assert.match(src, /updateScrapeStatusRail\(buildScrapeRailVM\(state\.activity\.data, state\.scrapeSteps, state\.scrapeTiming\)\)/);
});
