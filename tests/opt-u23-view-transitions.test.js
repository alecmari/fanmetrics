'use strict';

// optimize-16 U23 — core/view-transitions.js: name sanitization, the motion
// gates (reduced motion / Instant profile / unsupported platform), the overlap
// guard, card→detail pairing, and transition planning.
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

let vtIdent; let vtName; let motionAllowed; let transitionsSupported; let transitionsEnabled;
let withTransition; let planTransition; let detailIdentity; let snapshotIdentity; let screenKey;
let noteUserIntent; let peekUserIntent; let takeUserIntent; let transitionUpdatePending;
let INTENT_TTL_MS; let _resetViewTransitionsForTests;

before(async () => {
  const M = await import('file://' + path.join(__dirname, '..', 'renderer', 'social', 'core', 'view-transitions.js'));
  ({
    vtIdent, vtName, motionAllowed, transitionsSupported, transitionsEnabled,
    withTransition, planTransition, detailIdentity, snapshotIdentity, screenKey,
    noteUserIntent, peekUserIntent, takeUserIntent, transitionUpdatePending,
    INTENT_TTL_MS, _resetViewTransitionsForTests,
  } = M);
});

const ROOT = path.resolve(__dirname, '..');

beforeEach(() => _resetViewTransitionsForTests());

// ── A tiny fake DOM: just enough for [data-vt-role="ident"] lookups ─────────
function makeEl(attrs = {}, parent = null) {
  const el = {
    attrs: { ...attrs },
    style: { viewTransitionName: '', viewTransitionClass: '' },
    isConnected: true,
    parentElement: parent,
    children: [],
    matches(sel) {
      const m = /^\[(data-vt-(?:card|detail))="([^"]+)"\]$/.exec(sel);
      return !!(m && this.attrs[m[1]] === m[2]);
    },
    querySelector(sel) {
      for (const c of this.children) {
        if (c.matches(sel)) return c;
        const inner = c.querySelector(sel);
        if (inner) return inner;
      }
      return null;
    },
    closest() { return null; },
    getBoundingClientRect() { return { top: 10, left: 10, bottom: 50, right: 50, width: 40, height: 40 }; },
  };
  if (parent) parent.children.push(el);
  return el;
}

function makeEnv({ supported = true, motion = 'standard', reduced = false } = {}) {
  let els = [];
  const calls = { start: 0, skip: 0 };
  const transitions = [];
  const doc = {
    documentElement: { dataset: { motion } },
    querySelectorAll(sel) { return els.filter((e) => e.isConnected && e.matches(sel)); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  };
  if (supported) {
    doc.startViewTransition = (cb) => {
      calls.start += 1;
      let resolveFinished;
      const t = {
        cb,
        ran: false,
        run() { if (!this.ran) { this.ran = true; cb(); } },
        skipTransition() { calls.skip += 1; },
        ready: Promise.resolve(),
        updateCallbackDone: Promise.resolve(),
        finished: new Promise((r) => { resolveFinished = r; }),
        finish() { this.run(); resolveFinished(); },
      };
      transitions.push(t);
      return t;
    };
  }
  const env = {
    document: doc,
    matchMedia: (q) => ({ matches: reduced && /reduced-motion/.test(q) }),
    performance: { now: () => env._t },
    innerWidth: 1000,
    innerHeight: 800,
    _t: 1000,
  };
  return {
    env, doc, calls, transitions,
    setEls(list) { els = list; },
    get els() { return els; },
  };
}

// ── Names ───────────────────────────────────────────────────────────────────

test('vtIdent: only [A-Za-z0-9_-], prefixed, part before id', () => {
  assert.equal(vtIdent('release', 'abc-123', 'art'), 'sa-vt-release-art-abc-123');
  assert.equal(vtIdent('post', 42, 'title'), 'sa-vt-post-title-42');
  const hostile = vtIdent('release', '"><img src=x onerror=alert(1)>', 'art');
  assert.match(hostile, /^[A-Za-z0-9_-]+$/);
  assert.ok(!/[<>"'\s=()]/.test(hostile));
});

test('vtIdent: injective — ids that differ only in escaped characters never collide', () => {
  const ids = ['a b', 'a_b', 'a_20_b', 'a-b', 'a.b', 'a/b', 'ab', 'A b'];
  const names = ids.map((id) => vtIdent('release', id, 'art'));
  assert.equal(new Set(names).size, ids.length, names.join(' | '));
});

test('vtIdent: refuses unknown kinds/parts, empty, null and oversized ids', () => {
  assert.equal(vtIdent('artist', 'x', 'art'), '');
  assert.equal(vtIdent('release', 'x', 'body'), '');
  assert.equal(vtIdent('release', null, 'art'), '');
  assert.equal(vtIdent('release', '', 'art'), '');
  assert.equal(vtIdent('release', 'x'.repeat(161), 'art'), '');
});

test('vtName: returns an inert hook attribute (never a style), role-scoped', () => {
  assert.equal(vtName('release', 'r1', 'art', 'card'), ' data-vt-card="sa-vt-release-art-r1"');
  assert.equal(vtName('release', 'r1', 'title', 'detail'), ' data-vt-detail="sa-vt-release-title-r1"');
  assert.equal(vtName('release', 'r1', 'art', 'style'), '');
  assert.equal(vtName('release', null, 'art', 'card'), '');
  assert.ok(!/view-transition-name|style=/.test(vtName('post', 7)));
});

// ── Gates ───────────────────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w1a: DESIGN-1.6 §3.4 — motionAllowed() returns a plan,
// {kind:'full'|'fade'|'none'}; Reduce Motion is a 150ms crossfade, not a cut.
test('motion gates: Instant is none, prefers-reduced-motion is fade, otherwise full', () => {
  assert.deepEqual(motionAllowed({ env: makeEnv().env }), { kind: 'full' });
  assert.deepEqual(motionAllowed({ env: makeEnv({ motion: 'instant' }).env }), { kind: 'none' });
  assert.deepEqual(motionAllowed({ env: makeEnv({ reduced: true }).env }), { kind: 'fade' });
  // 1.9 F3 fix round: the Reduced setting takes the Reduce Motion plan.
  assert.deepEqual(motionAllowed({ env: makeEnv({ motion: 'reduced' }).env }), { kind: 'fade' });
  assert.equal(transitionsSupported({ env: makeEnv({ supported: false }).env }), false);
  assert.equal(transitionsEnabled({ env: makeEnv({ supported: false }).env }), false);
  assert.equal(transitionsEnabled({ env: makeEnv().env }), true);
  assert.equal(transitionsEnabled({ env: makeEnv({ reduced: true }).env }), true, 'Reduce Motion still crossfades');
  assert.equal(transitionsEnabled({ env: makeEnv({ motion: 'instant' }).env }), false);
});

for (const [label, opts] of [
  ['Instant profile', { motion: 'instant' }],
  ['no View Transitions support', { supported: false }],
]) {
  test(`withTransition bypass (${label}): update runs synchronously, no transition`, () => {
    const h = makeEnv(opts);
    let n = 0;
    const out = withTransition(() => { n += 1; }, { kind: 'route', routeChanged: true }, { env: h.env });
    assert.equal(n, 1, 'update ran inline');
    assert.equal(out.transitioned, false);
    assert.equal(h.calls.start, 0);
    assert.equal(h.doc.documentElement.dataset.vt, undefined);
  });
}

test('withTransition: a thrown update with no transition propagates (never swallowed)', () => {
  const h = makeEnv({ supported: false });
  assert.throws(() => withTransition(() => { throw new Error('boom'); }, { kind: 'route' }, { env: h.env }), /boom/);
});

test('withTransition: route plan marks <html>, defers the update, clears on finish', async () => {
  const h = makeEnv();
  let n = 0;
  const out = withTransition(() => { n += 1; }, { kind: 'route', routeChanged: true }, { env: h.env });
  assert.equal(out.transitioned, true);
  assert.equal(n, 0, 'the platform captures the old frame before the update');
  assert.equal(transitionUpdatePending(), true);
  assert.equal(h.doc.documentElement.dataset.vt, 'route');
  // 2026-09-25 optimize-16 w1a: no lift any more (DESIGN-1.6 §3.2 "No
  // translate"); the plan's kind is stamped instead.
  assert.equal(h.doc.documentElement.dataset.vtLift, undefined);
  assert.equal(h.doc.documentElement.dataset.vtMotion, 'full');
  h.transitions[0].finish();
  await out.finished;
  assert.equal(n, 1);
  assert.equal(transitionUpdatePending(), false);
  assert.equal(h.doc.documentElement.dataset.vt, undefined);
  assert.equal(h.doc.documentElement.dataset.vtMotion, undefined);
});

test('overlap guard: a new transition skips the running one; never two at once', async () => {
  const h = makeEnv();
  let a = 0; let b = 0;
  withTransition(() => { a += 1; }, { kind: 'route', routeChanged: true }, { env: h.env });
  const second = withTransition(() => { b += 1; }, { kind: 'route', routeChanged: true }, { env: h.env });
  assert.equal(h.calls.skip, 1, 'the first transition was skipped');
  assert.equal(h.calls.start, 2);
  // The platform still runs the skipped transition's update (it must be
  // idempotent — it renders the current state), then the new one.
  h.transitions[0].finish();
  h.transitions[1].finish();
  await second.finished;
  assert.equal(a, 1);
  assert.equal(b, 1);
  assert.equal(h.doc.documentElement.dataset.vt, undefined);
});

test('morph forward: source card named before capture, detail named after update, both cleared on finish', async () => {
  const h = makeEnv();
  const artIdent = vtIdent('release', 'r9', 'art');
  const titleIdent = vtIdent('release', 'r9', 'title');
  // Old DOM: the same release twice (rail + catalog row); the clicked row wins.
  const railRow = makeEl({});
  const railArt = makeEl({ 'data-vt-card': artIdent }, railRow);
  const railTitle = makeEl({ 'data-vt-card': titleIdent }, railRow);
  const catRow = makeEl({});
  const catArt = makeEl({ 'data-vt-card': artIdent }, catRow);
  h.setEls([railRow, railArt, railTitle, catRow, catArt]);

  const detailArt = makeEl({ 'data-vt-detail': artIdent });
  const detailTitle = makeEl({ 'data-vt-detail': titleIdent });
  const plan = { kind: 'morph', routeChanged: false, morph: { kind: 'release', id: 'r9', dir: 'forward' } };
  const out = withTransition(() => {
    // The update replaces the route: old nodes detach, new ones arrive.
    for (const e of h.els) e.isConnected = false;
    h.setEls([detailArt, detailTitle]);
  }, plan, { env: h.env, origin: railRow });

  assert.equal(railArt.style.viewTransitionName, artIdent, 'clicked rail art is the source');
  assert.equal(railArt.style.viewTransitionClass, 'sa-morph-art');
  assert.equal(railTitle.style.viewTransitionName, titleIdent);
  assert.equal(catArt.style.viewTransitionName, '', 'the duplicate row is NOT named (no duplicate names)');
  assert.equal(h.doc.documentElement.dataset.vt, 'morph');
  assert.equal(h.doc.documentElement.dataset.vtLift, undefined, 'no lift inside one screen');

  h.transitions[0].run();
  assert.equal(detailArt.style.viewTransitionName, artIdent);
  assert.equal(detailTitle.style.viewTransitionName, titleIdent);

  h.transitions[0].finish();
  await out.finished;
  for (const el of [railArt, railTitle, detailArt, detailTitle]) {
    assert.equal(el.style.viewTransitionName, '', 'names exist only while the transition runs');
  }
});

test('morph: a source node that survives the update loses its name before the destination gets it', () => {
  const h = makeEnv();
  const ident = vtIdent('creative', 5, 'art');
  const card = makeEl({ 'data-vt-card': ident });
  const hero = makeEl({ 'data-vt-detail': ident });
  h.setEls([card]);
  withTransition(() => { h.setEls([card, hero]); }, {
    kind: 'morph', morph: { kind: 'creative', id: '5', dir: 'forward' },
  }, { env: h.env });
  h.transitions[0].run();
  assert.equal(card.style.viewTransitionName, '');
  assert.equal(hero.style.viewTransitionName, ident);
});

test('morph back: the detail header is the source, the card is the destination', () => {
  const h = makeEnv();
  const ident = vtIdent('release', 'r2', 'art');
  const head = makeEl({ 'data-vt-detail': ident });
  const railSameRow = makeEl({ 'data-vt-card': ident });
  h.setEls([head, railSameRow]);
  const rowAfter = makeEl({ 'data-vt-card': ident });
  withTransition(() => {
    head.isConnected = false; railSameRow.isConnected = false;
    h.setEls([rowAfter]);
  }, { kind: 'morph', morph: { kind: 'release', id: 'r2', dir: 'back' } }, { env: h.env });
  assert.equal(head.style.viewTransitionName, ident);
  assert.equal(railSameRow.style.viewTransitionName, '');
  h.transitions[0].run();
  assert.equal(rowAfter.style.viewTransitionName, ident);
});

test('morph forward into a detail already on screen swaps instantly (nothing travels, no column fade)', () => {
  const h = makeEnv();
  const ident = vtIdent('creative', 1, 'art');
  const card = makeEl({ 'data-vt-card': ident });
  const hero = makeEl({ 'data-vt-detail': ident });
  h.setEls([card, hero]);
  let updated = false;
  const r = withTransition(() => { updated = true; }, { kind: 'morph', morph: { kind: 'creative', id: '1', dir: 'forward' } }, { env: h.env });
  assert.equal(updated, true, 'the update ran synchronously');
  assert.equal(h.transitions.length, 0, 'no view transition was started');
  assert.equal(r.transitioned, false);
  assert.equal(card.style.viewTransitionName, '');
  assert.equal(hero.style.viewTransitionName, '');
});

test('a screen change with no travelling pair still crossfades the column', () => {
  const h = makeEnv();
  withTransition(() => {}, { kind: 'morph', routeChanged: true, morph: { kind: 'creative', id: '9', dir: 'forward' } }, { env: h.env });
  assert.equal(h.transitions.length, 1);
});

// ── Intent + planning ───────────────────────────────────────────────────────

test('user intent expires after INTENT_TTL_MS and is single-use', () => {
  const h = makeEnv();
  noteUserIntent('T', { env: h.env });
  assert.equal(peekUserIntent({ env: h.env }).target, 'T');
  h.env._t += INTENT_TTL_MS + 1;
  assert.equal(peekUserIntent({ env: h.env }), null);
  noteUserIntent(null, { env: h.env });
  assert.ok(takeUserIntent({ env: h.env }));
  assert.equal(peekUserIntent({ env: h.env }), null);
});

test('detailIdentity / screenKey', () => {
  assert.deepEqual(detailIdentity({ route: 'music', musicSection: 'release', currentReleaseId: 7 }), { kind: 'release', id: '7' });
  assert.equal(detailIdentity({ route: 'music', musicSection: 'catalog', currentReleaseId: 7 }), null);
  assert.deepEqual(detailIdentity({ route: 'content', contentSection: 'post', contentPostId: 3 }), { kind: 'post', id: '3' });
  assert.deepEqual(detailIdentity({ route: 'content', contentSection: 'library', contentSel: 11 }), { kind: 'creative', id: '11' });
  assert.equal(detailIdentity({ route: 'content', contentSection: 'library', contentView: 'table', contentSel: 11 }), null);
  assert.equal(screenKey({ route: 'music', musicSection: 'pitching' }), 'music:pitching');
  assert.equal(screenKey({ route: 'today' }), 'today');
});

test('planTransition: gesture required; artist switch never animates', () => {
  const a = snapshotIdentity({ activeArtistId: 'A', route: 'today' });
  const b = snapshotIdentity({ activeArtistId: 'A', route: 'music', musicSection: 'catalog' });
  const other = snapshotIdentity({ activeArtistId: 'B', route: 'music', musicSection: 'catalog' });
  assert.equal(planTransition(a, b, { userIntent: null }), null);
  assert.deepEqual(planTransition(a, b, { userIntent: {} }), { kind: 'route', routeChanged: true });
  assert.equal(planTransition(b, other, { userIntent: {} }), null);
  assert.equal(planTransition(null, b, { userIntent: {} }), null);
  assert.equal(planTransition(b, b, { userIntent: {} }), null);
});

test('planTransition: forward into a detail, back out of it, and sibling picks swap in place', () => {
  const cat = snapshotIdentity({ activeArtistId: 'A', route: 'music', musicSection: 'catalog' });
  const rel1 = snapshotIdentity({ activeArtistId: 'A', route: 'music', musicSection: 'release', currentReleaseId: 'r1' });
  const rel2 = snapshotIdentity({ activeArtistId: 'A', route: 'music', musicSection: 'release', currentReleaseId: 'r2' });
  const i = { userIntent: {} };
  assert.deepEqual(planTransition(cat, rel1, i), { kind: 'morph', routeChanged: true, morph: { kind: 'release', id: 'r1', dir: 'forward' } });
  assert.deepEqual(planTransition(rel1, cat, i), { kind: 'morph', routeChanged: true, morph: { kind: 'release', id: 'r1', dir: 'back' } });
  assert.equal(planTransition(rel1, rel2, i), null, 'a sibling pick swaps in place, no whole-column crossfade');
  const post1 = snapshotIdentity({ activeArtistId: 'A', route: 'content', contentSel: 'p1' });
  const post2 = snapshotIdentity({ activeArtistId: 'A', route: 'content', contentSel: 'p2' });
  assert.equal(planTransition(post1, post2, i), null, 'picking another post in the list is instant');
});

// ── CSS contract ────────────────────────────────────────────────────────────

test('25-view-transitions.css: input passes through, chrome excluded, reduced motion covered, no permanent names', () => {
  const css = readFileSync(path.join(ROOT, 'renderer/social/styles/25-view-transitions.css'), 'utf8');
  assert.match(css, /::view-transition\s*\{\s*pointer-events:\s*none;/);
  assert.match(css, /::view-transition-old\(root\)\s*\{\s*display:\s*none;/);
  assert.match(css, /html\[data-vt\] #main-content\s*\{\s*view-transition-name:\s*sa-main;/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  // 1.9 Plan B Task 5 (R25): the route fade runs --dur; the travelling pair
  // runs --dur-slow on --ease-enter (no spring outside the press).
  assert.match(css, /sa-vt-fade-in var\(--dur\)/);
  assert.match(css, /animation-duration: var\(--dur-slow\);\s*animation-timing-function: var\(--ease-enter\);/);
  assert.doesNotMatch(css, /var\(--spring/);
  // Every view-transition-name in the file is gated on html[data-vt].
  const names = css.split('\n').filter((l) => /view-transition-name\s*:/.test(l) && !/^\s*\*|^\s*\/\*/.test(l));
  assert.equal(names.length, 1, names.join('\n'));
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css.replace(/#main-content|#sa-route/g, '')), 'no hex colours');
});
