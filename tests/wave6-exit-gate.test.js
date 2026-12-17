'use strict';

// W6-EXIT — the Wave 6 exit gate's four ruled items, pinned.
//
//   item 1 · DRAWER DISPOSITION. The post drawer had no live opener (D-18
//            removed the last one when Content's chassis took over post
//            detail). It was ruled DORMANT-CORRECT here, then removed as
//            unreachable with core/drawer-exit.js in 1.9 Plan A (R12), so
//            its W6-EXIT-1 pin went with it.
//   item 2 · THE EXPLORE CAPSULE'S 5PX OFFSET. `.content` reserved no
//            scrollbar gutter, so Explore's centred capsule sat 5px left of
//            the centre Music's holds (clientWidth 1430 vs 1440). The fix is
//            a symmetric gutter scoped to the Explore-hosting scroller; the
//            rule's presence is the statically assertable half.
//   item 3 · ACTIVATION-OWNED TRAVEL. The flagship top-nav travel begins on
//            the first post-click swap from its last presented edge pair.
//            Route data never holds that response; only the final data commit
//            defers while an indicator is actively traveling.
//   item 4 · INSTANT vs FLOWING, ruled INDEPENDENT AXES BY DESIGN. The
//            Instant MOTION profile governs interaction speed; backdrop
//            drift is ambience with its own Still detent. The ruling made
//            assertable: `data-motion="instant"` does not force
//            `data-bd-motion="still"`.
//
// The indicator harness below is the U6.1 harness (tests/u61-liquid-
// indicator.test.js), trimmed to the surface these tests drive; the backdrop
// harness is the U6.5 one. Both are hand-built — this repo has no jsdom.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const IND_PATH = path.join(ROOT, 'renderer', 'social', 'components', 'liquid-indicator.js');
const APP_PATH = path.join(ROOT, 'renderer', 'social', 'app.js');
const EXPLORE_CSS_PATH = path.join(ROOT, 'renderer', 'social', 'styles', '20-explore.css');
const BACKDROP_PATH = path.join(ROOT, 'renderer', 'social', 'components', 'backdrop.js');

let bust = 0;
function freshIndicator() {
  bust += 1;
  return import(`${pathToFileURL(IND_PATH).href}?w6exit=${bust}`);
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE INDICATOR HARNESS — a minimal DOM, a driven clock, a driven rAF
   (tests/u61-liquid-indicator.test.js's harness, same shapes)
   ═══════════════════════════════════════════════════════════════════════════ */

const TABS = [
  { route: 'today', left: 0, width: 62 },
  { route: 'content', left: 64, width: 84 },
  { route: 'music', left: 150, width: 58 },
  { route: 'explore', left: 210, width: 72 },
  { route: 'connections', left: 284, width: 108 },
];

function makeEl(tag, opts) {
  const o = opts || {};
  const el = {
    tag,
    className: o.className || '',
    _attrs: { ...(o.attrs || {}) },
    _id: o.id || '',
    dataset: {},
    children: [],
    parent: null,
    style: {},
    _box: o.box || { left: 0, width: 0 },
    get firstChild() { return this.children[0] || null; },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    setAttribute(name, value) { this._attrs[name] = String(value); },
    getBoundingClientRect() {
      return { left: this._box.left, top: 0, width: this._box.width, height: 32 };
    },
    matches(sel) {
      if (sel.startsWith('#')) return this._id === sel.slice(1);
      if (sel.startsWith('.')) return String(this.className).split(/\s+/).includes(sel.slice(1));
      return this.tag === sel;
    },
    closest(sel) {
      let n = this;
      while (n) {
        if (n.matches(sel)) return n;
        n = n.parent;
      }
      return null;
    },
    _walk(out) {
      for (const c of this.children) { out.push(c); c._walk(out); }
      return out;
    },
    querySelectorAll(sel) { return this._walk([]).filter((n) => n.matches(sel)); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    appendChild(child) { child.parent = this; this.children.push(child); return child; },
    insertBefore(child, ref) {
      child.parent = this;
      const i = this.children.indexOf(ref);
      this.children.splice(i < 0 ? this.children.length : i, 0, child);
      return child;
    },
  };
  return el;
}

/** Fresh nodes every time — exactly what app.js's innerHTML swap produces. */
function buildTabs(currentRoute, opts) {
  const o = opts || {};
  const id = o.id || 'tabs';
  const itemClass = o.itemClass || 'tab';
  const container = makeEl('nav', { id, box: { left: 0, width: 392 } });
  container.appendChild(makeEl('span', { className: 'tab-liquid', attrs: { 'aria-hidden': 'true' } }));
  for (const t of TABS) {
    const attrs = { 'data-route': t.route, 'data-action': 'route' };
    if (t.route === currentRoute) attrs['aria-current'] = 'page';
    container.appendChild(makeEl('button', {
      className: itemClass,
      attrs,
      box: { left: t.left, width: t.width },
    }));
  }
  return container;
}

function installDom() {
  let clock = 0;
  const frames = [];
  const listeners = new Map();
  let root = null;

  const doc = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    createElement(tag) { return makeEl(tag, {}); },
    querySelectorAll(sel) { return root ? root._walk([root]).filter((n) => n.matches(sel)) : []; },
    querySelector(sel) { return doc.querySelectorAll(sel)[0] || null; },
  };

  globalThis.document = doc;
  globalThis.window = { addEventListener: (t, f) => doc.addEventListener(t, f) };
  globalThis.addEventListener = () => {};
  globalThis.performance = { now: () => clock };
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  globalThis.cancelAnimationFrame = (id) => { if (id) frames[id - 1] = null; };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (p) => (p === '--dur' ? '0.21s' : '') /* 1.9 B Task 5: the indicator reads --dur */,
  });

  return {
    get container() { return root; },
    render(currentRoute, renderOpts) { root = buildTabs(currentRoute, renderOpts); return root; },
    mount(el) { root = el; return el; },
    advance(ms) { clock += ms; },
    flush() {
      const batch = frames.splice(0, frames.length);
      let ran = 0;
      for (const fn of batch) { if (fn) { fn(clock); ran += 1; } }
      return ran;
    },
    click(el) {
      for (const fn of (listeners.get('click') || []).slice()) fn({ target: el });
    },
    tabByRoute(route, itemClass) {
      return root.querySelectorAll(`.${itemClass || 'tab'}`)
        .find((t) => t.getAttribute('data-route') === route);
    },
    get indicator() { return root.querySelector('.tab-liquid'); },
  };
}

function edges(el) {
  const m = /translate3d\((-?[\d.]+)px, 0, 0\) scaleX\((-?[\d.]+)\)/.exec(el.style.transform || '');
  assert.ok(m, `expected a transform, got ${JSON.stringify(el.style.transform)}`);
  const base = parseFloat(el.style.width);
  const l = parseFloat(m[1]);
  const s = parseFloat(m[2]);
  return { l, r: l + base * s, w: base * s, scale: s };
}

function tabEdges(route) {
  const t = TABS.find((x) => x.route === route);
  return { l: t.left, r: t.left + t.width };
}

/* ═══════════════════════════════════════════════════════════════════════════
   item 3 · ACTIVATION-OWNED TRAVEL
   ═══════════════════════════════════════════════════════════════════════════ */

test('W6-EXIT-3a the first post-click swap starts travel immediately and rebinds it', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshIndicator();

  // Boot paint.
  dom.render('today');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquidTravel, undefined, 'boot does not travel');

  // The user clicks "connections". Chrome writes a changed outgoing frame in
  // capture, then app.js gives it two presentation callbacks before route DOM
  // replacement.
  dom.click(dom.tabByRoute('connections'));
  const before = edges(dom.indicator);
  assert.ok(Math.abs(before.l) > 0.01 || Math.abs(before.r - 62) > 0.01,
    'capture pre-writes an observable liquid frame before route commit');
  dom.advance(16);
  dom.flush();
  dom.advance(16);
  dom.flush();
  const presented = edges(dom.indicator);

  // rerenderWithLoad's immediate paint: the route swapped and the indicator
  // starts before route data returns.
  dom.render('connections');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquidTravel, '1',
    'the activation owns an immediate visual response');
  const first = edges(dom.indicator);
  assert.ok(Math.abs(first.l - presented.l) < 0.05 && Math.abs(first.r - presented.r) < 0.05,
    'the route node rebinds the geometry that actually crossed the fence');
  dom.advance(50);
  assert.equal(dom.flush(), 1, 'the frame loop is active before route data settles');

  // A later route/data render rebinds the live plan without restarting it.
  const visible = edges(dom.indicator);
  dom.render('connections');
  syncLiquidIndicator();
  const rebound = edges(dom.indicator);
  assert.ok(Math.abs(rebound.l - visible.l) < 0.05 && Math.abs(rebound.r - visible.r) < 0.05,
    'the data render rebinds the exact presentation state instead of snapping');

  const target = tabEdges('connections');
  for (let i = 0; i < 60; i += 1) { dom.advance(6); dom.flush(); }
  const settled = edges(dom.indicator);
  assert.ok(Math.abs(settled.l - target.l) < 0.05 && Math.abs(settled.r - target.r) < 0.05,
    'and it settles exactly on the destination');
  assert.equal(dom.container.dataset.liquidTravel, undefined, 'flag released at settle');
});

test('W6-EXIT-3b a second click mid-travel still re-targets from the visible position', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshIndicator();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('connections'));
  dom.render('connections');
  syncLiquidIndicator();

  dom.advance(70);
  dom.flush();
  const mid = edges(dom.indicator);
  assert.ok(mid.l > 1 && mid.l < tabEdges('connections').l, 'genuinely mid-flight');

  // Second click while the first travel runs: its immediate fresh-node sync
  // retargets from the last presentation rather than freezing it...
  dom.click(dom.tabByRoute('music'));
  dom.render('music');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquidTravel, '1', 'the in-flight travel is not amputated');
  const resumed = edges(dom.indicator);
  assert.ok(Math.abs(resumed.l - mid.l) < 0.05 && Math.abs(resumed.r - mid.r) < 0.05,
    'the redirected travel starts from the frame the eye last saw');

  const target = tabEdges('music');
  for (let i = 0; i < 80; i += 1) { dom.advance(6); dom.flush(); }
  const settled = edges(dom.indicator);
  assert.ok(Math.abs(settled.l - target.l) < 0.05 && Math.abs(settled.r - target.r) < 0.05,
    'and still lands exactly on the new destination');
});

test('W6-EXIT-3c a subnav consumer keeps the same immediate activation contract', async () => {
  const dom = installDom();
  const mod = await freshIndicator();

  // A second tablist registered exactly as U6.6's subnavs are.
  mod.registerTablist({
    id: 'w6-sub',
    selector: '#sub',
    itemSelector: '.xtab',
    durationVar: '--dur', // 1.9 B Task 5: one of the five speeds (was --dur-subnav-marker)
  });

  dom.mount(buildTabs('today', { id: 'sub', itemClass: 'xtab' }));
  mod.syncLiquidIndicator();
  dom.click(dom.tabByRoute('music', 'xtab'));
  dom.mount(buildTabs('music', { id: 'sub', itemClass: 'xtab' }));
  mod.syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquidTravel, '1',
    'the subnav travel starts immediately from its activation');
});

test('W6-EXIT-3d static: route data cannot hold primary travel and final commit is guarded', () => {
  const app = fs.readFileSync(APP_PATH, 'utf8');
  assert.match(app, /syncLiquidIndicator\(\);/,
    'app.js immediately synchronizes the visual transaction');
  assert.doesNotMatch(app, /routeSettled/,
    'app.js does not couple top-nav activation to route-data settlement');
  assert.match(app, /await renderAfterLiquidTravel\(\);/,
    'only rerenderWithLoad’s final data commit waits for an active travel');
  // perf U3: the bounded wait is gone — a navigation patches the sidebar in
  // place instead of rewriting it, so the final commit cannot cut a travel.
  assert.match(app, /function renderAfterLiquidTravel\(\) \{\s*render\(\);/,
    'the final data commit lands as soon as the load does');
  const rerenderWithLoad = app.slice(
    app.indexOf('async function rerenderWithLoad()'),
    app.indexOf('function renderAfterLiquidTravel()'),
  );
  assert.ok(
    rerenderWithLoad.indexOf('state.routeLoading = true;')
      < rerenderWithLoad.indexOf('render();')
      && rerenderWithLoad.indexOf('render();')
      < rerenderWithLoad.indexOf('await renderAfterLiquidTravel();'),
    'the loading paint remains immediate and only the later data commit is guarded',
  );
  const src = fs.readFileSync(IND_PATH, 'utf8');
  assert.match(src, /registerTablist\(\{ id: 'chrome-tabs', selector: '#tabs', prePresentRouteActivation: true \}\);/,
    'only the primary tablist opts into pre-commit presentation');
  assert.doesNotMatch(src, /travelAfterSettle|routeSettled/,
    'the engine has no data-owned pre-motion hold');
  assert.match(app, /hasPrePresentedChromeActivation\(\)[\s\S]*await awaitChromeLiquidPresentation\(\)/,
    'only a licensed primary activation takes the presentation fence');
  assert.match(app, /await nextPresentationFrame\(\);\s*await nextPresentationFrame\(\);/,
    'the fence keeps one actual display boundary before route commit');
  assert.match(app, /if \(!isCurrentChromeRouteAction\(routeActionEpoch\)\) return;/,
    'a rapid route reversal cancels the stale deferred commit');
});

test('W6-EXIT-3e app route fence waits two frames and only the latest chrome action commits', async () => {
  const app = fs.readFileSync(APP_PATH, 'utf8');
  const start = app.indexOf('let _chromeRouteActionEpoch = 0;');
  const end = app.indexOf('// ── Typing guard', start);
  assert.ok(start >= 0 && end > start, 'the app owns one isolated chrome-route fence seam');

  const queued = [];
  const priorRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => { queued.push(fn); return queued.length; };
  try {
    // Execute the actual app helper block, not a retyped scheduler model.
    const fence = Function(`${app.slice(start, end)}; return {
      beginChromeRouteAction,
      isCurrentChromeRouteAction,
      awaitChromeLiquidPresentation,
    };`)();
    const commits = [];
    const commitLatest = async (name) => {
      const epoch = fence.beginChromeRouteAction();
      await fence.awaitChromeLiquidPresentation();
      if (fence.isCurrentChromeRouteAction(epoch)) commits.push(name);
    };

    const first = commitLatest('content');
    assert.equal(queued.length, 1, 'licensed action queues its first presentation frame');
    const second = commitLatest('music');
    assert.equal(queued.length, 2, 'a reversal stays responsive rather than waiting for the first fence');

    const firstFrame = queued.splice(0, queued.length);
    firstFrame.forEach((fn) => fn());
    await Promise.resolve();
    assert.equal(queued.length, 2, 'each route action schedules its second frame only after the first frame');

    const secondFrame = queued.splice(0, queued.length);
    secondFrame.forEach((fn) => fn());
    await Promise.all([first, second]);
    assert.deepEqual(commits, ['music'], 'the stale action cannot commit ahead of the reversal');
  } finally {
    if (priorRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = priorRaf;
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   item 3 follow-up · ACTIVE-TRAVEL RENDER GUARD (W6-GATE-2)

   Activation now starts immediately, so any independently timed full render
   can still interrupt its visible 210ms presentation window. The engine
   exports a travel-in-flight query and bounded defer-and-re-arm wrapper;
   timer-driven full renders — including rerenderWithLoad's final data commit
   — use it (or, for the 1s elapsed interval, skip the render tick while
   traveling).
   ═══════════════════════════════════════════════════════════════════════════ */

test('W6-GATE-2a isIndicatorTraveling(): false at rest, true on immediate activation, false at settle', async () => {
  const dom = installDom();
  const mod = await freshIndicator();

  dom.render('today');
  mod.syncLiquidIndicator();
  assert.equal(mod.isIndicatorTraveling(), false, 'at rest: nothing travels');

  // The immediate post-click swap starts travel; the route-data result has no
  // bearing on this state.
  dom.click(dom.tabByRoute('connections'));
  dom.render('connections');
  mod.syncLiquidIndicator();
  assert.equal(mod.isIndicatorTraveling(), true, 'immediate activation -> true');
  dom.advance(60);
  dom.flush();
  assert.equal(mod.isIndicatorTraveling(), true, 'still true mid-flight');

  for (let i = 0; i < 60; i += 1) { dom.advance(6); dom.flush(); }
  assert.equal(mod.isIndicatorTraveling(), false, 'settle -> false');
});

test('W6-GATE-2b travelDeferredTick defers while traveling and runs the tick after settle', async () => {
  const dom = installDom();
  const mod = await freshIndicator();

  // Stub the module's clock for the wrapper's own re-arm (the harness already
  // stubs rAF/performance; setTimeout is what the wrapper schedules with).
  const realSetTimeout = globalThis.setTimeout;
  const scheduled = [];
  globalThis.setTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; };
  try {
    // Put a real travel on screen.
    dom.render('today');
    mod.syncLiquidIndicator();
    dom.click(dom.tabByRoute('connections'));
    dom.render('connections');
    mod.syncLiquidIndicator();
    assert.equal(mod.isIndicatorTraveling(), true, 'precondition: a travel is in flight');

    let ticks = 0;
    let timerVar = null; // stands in for app.js's _coverRerenderTimer
    const guarded = mod.travelDeferredTick(
      () => { timerVar = null; ticks += 1; },
      (id) => { timerVar = id; },
    );

    // The 80ms debounce fires mid-travel — the unguarded callback would have
    // rendered right here (this is the failing-before behaviour the trace
    // caught: TimerFire -> render -> 176ms rAF gap).
    guarded();
    assert.equal(ticks, 0, 'no render mid-travel');
    assert.equal(scheduled.length, 1, 'the callback re-scheduled itself instead');
    assert.equal(scheduled[0].ms, mod.TRAVEL_DEFER_RETRY_MS, 'at the retry cadence');
    assert.equal(timerVar, 1, 'and re-armed the caller timer var, so coalescing holds');

    // The travel settles...
    for (let i = 0; i < 60; i += 1) { dom.advance(6); dom.flush(); }
    assert.equal(mod.isIndicatorTraveling(), false);

    // ...and the deferred retry now renders.
    scheduled[0].fn();
    assert.equal(ticks, 1, 'the deferred render lands after the travel');
    assert.equal(timerVar, null, 'the tick cleared the timer var (app.js contract)');
    assert.equal(scheduled.length, 1, 'no further re-arm once the work ran');
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test('W6-GATE-2c the retry cap: a travel that never settles cannot starve the tick forever', async () => {
  const dom = installDom();
  const mod = await freshIndicator();

  const realSetTimeout = globalThis.setTimeout;
  const scheduled = [];
  globalThis.setTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; };
  try {
    dom.render('today');
    mod.syncLiquidIndicator();
    dom.click(dom.tabByRoute('connections'));
    dom.render('connections');
    mod.syncLiquidIndicator();
    // NEVER advance the clock: the travel stays in flight (pathological case).
    assert.equal(mod.isIndicatorTraveling(), true);

    let ticks = 0;
    const guarded = mod.travelDeferredTick(() => { ticks += 1; }, () => {});
    guarded();
    for (let i = 0; i < mod.TRAVEL_DEFER_RETRY_CAP; i += 1) {
      const next = scheduled[scheduled.length - 1];
      next.fn();
    }
    assert.equal(ticks, 1, 'after the capped retries the tick runs anyway');
    assert.equal(scheduled.length, mod.TRAVEL_DEFER_RETRY_CAP, 'exactly CAP re-arms, no more');

    // And the cap RESETS: the next burst gets its full retry budget again.
    guarded();
    assert.equal(ticks, 1, 'a new burst defers again (count was reset by the completed tick)');
    assert.equal(scheduled.length, mod.TRAVEL_DEFER_RETRY_CAP + 1);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test('W6-GATE-2d static: every timer-driven full render in app.js is travel-guarded', () => {
  const app = fs.readFileSync(APP_PATH, 'utf8');
  // THE COVER DEBOUNCE IS GONE ENTIRELY (154-6 A1) — the same disposition the
  // step and creative-chip debounces got below, and for a stronger reason: a
  // resolving cover no longer renders AT ALL. It repaints its own fragment
  // through cover-slots.js (`patchCoverSlots`), so there is no timer-driven
  // render left to land mid-travel, guarded or otherwise. This gate now pins
  // the absence of all three pieces plus the mechanism that replaced them.
  assert.doesNotMatch(app, /setTimeout\(\(\) => \{ _coverRerenderTimer = null; render\(\); \}, 80\)/,
    'the unguarded cover-rerender callback is gone');
  assert.doesNotMatch(app, /_coverRerenderTimer = setTimeout\(/,
    'the cover debounce no longer arms a render timer at all');
  assert.doesNotMatch(app, /const _coverRerenderTick = travelDeferredTick\(/,
    'and the guarded tick it used to schedule is gone with it');
  assert.match(app, /\.finally\(\(\) => \{ patchCoverSlots\(url\); \}\)/,
    'a resolving cover patches its own slot instead of rendering');
  assert.match(app, /resetCoverSlots\(\);/,
    'and render() drops the slot registry for the DOM it is replacing');
  // The other timer-driven full render found by the sweep: the activity
  // refresh, wrapped the same way.
  assert.match(app, /_activityRefreshTimer = setTimeout\(travelDeferredTick\(/,
    'the activity-refresh debounce is guarded');

  // ── THE STEP AND CREATIVE-CHIP DEBOUNCES ARE GONE ENTIRELY ───────────────
  // This test used to require each of them to be built with the travel
  // wrapper. Both timers have since been removed rather than guarded, which
  // satisfies this gate's intent more completely than a guard does: there is
  // no timer-driven render left to land mid-travel because there is no timer.
  //
  // The reason they went is that neither could ever fire a render. The step
  // debounce repainted Data › Collect and Calendar; the creative-chip debounce
  // repainted Calendar. 'data' is in RETIRED_ROUTES and 'calendar' is rehomed
  // onto Content, so `state.route` cannot hold either value and both callbacks
  // could only return. They were arming a deferred timer per scrape event to
  // do nothing. The named functions survive as no-ops because
  // boot/subscriptions.js takes them as injected hooks.
  //
  // Asserted as ABSENCE, so a future re-introduction has to come back through
  // this gate and take the wrapper with it.
  assert.doesNotMatch(app, /_stepRerenderTimer\s*=\s*setTimeout\(/,
    'the step-rerender timer is gone, not merely guarded');
  assert.doesNotMatch(app, /_creativeChipRerenderTimer\s*=\s*setTimeout\(/,
    'the creative-chip timer is gone, not merely guarded');
  assert.match(app, /function scheduleStepRerender\(\)/,
    'the injected hook boot/subscriptions.js calls still exists');
  assert.match(app, /function scheduleCreativeChipRerender\(\)/,
    'and so does the other one');

  // THE SWEEP ITSELF, rather than a fixed list: any NEW `setTimeout` in app.js
  // whose callback reaches render() must go through the wrapper. This is what
  // stops the next timer from being added without one.
  const timers = [...app.matchAll(/setTimeout\(([\s\S]{0,400}?)\n?\s*\}?,\s*\d+\)/g)];
  const unguarded = timers
    .filter((m) => /(^|[^\w.])render\(\)/.test(m[1]))
    .filter((m) => !/travelDeferredTick|_coverRerenderTick/.test(m[1]))
    .map((m) => m[1].split('\n')[0].trim().slice(0, 90));
  assert.deepEqual(unguarded, [],
    `every setTimeout in app.js that reaches render() must take the travel wrapper:\n  ${unguarded.join('\n  ')}`);
  // The 1s elapsed INTERVAL cannot defer-and-re-arm (it re-fires on its own);
  // it skips the render tick while traveling instead — the next second lands
  // long after any 210ms travel, so nothing is lost and nothing can starve.
  assert.match(app, /if \(isIndicatorTraveling\(\)\) return;/,
    'the elapsed ticker skips its render tick while a travel is on screen');
  // The wrapper import rides the one existing engine import.
  assert.match(app,
    /import \{[\s\S]*syncLiquidIndicator,[\s\S]*isIndicatorTraveling,[\s\S]*hasPrePresentedChromeActivation,[\s\S]*travelDeferredTick,[\s\S]*\} from '\.\/components\/liquid-indicator\.js';/,
    'one import line, from the one engine module');
});

/* ═══════════════════════════════════════════════════════════════════════════
   item 2 · THE EXPLORE SCROLLER'S SYMMETRIC GUTTER (the assertable half —
   the 5px measurement itself needs a live scrollbar, which only the live-qa
   pass has)
   ═══════════════════════════════════════════════════════════════════════════ */

test('W6-EXIT-2 the Explore-hosting scroller reserves a symmetric scrollbar gutter', () => {
  const css = fs.readFileSync(EXPLORE_CSS_PATH, 'utf8');
  assert.match(
    css,
    /\.content:has\(\.page\.expl-chassis\)\s*\{\s*scrollbar-gutter:\s*stable both-edges;\s*\}/,
    'scrollbar-gutter: stable both-edges, scoped to the Explore-hosting .content',
  );
  // The scope is the fix's other half: the shared `.content` rule itself must
  // NOT have grown a gutter — every other route keeps today's geometry.
  const base = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css'), 'utf8');
  assert.doesNotMatch(base, /scrollbar-gutter/,
    'the shared scroller is untouched; the gutter is Explore-scoped');
});

/* ═══════════════════════════════════════════════════════════════════════════
   item 4 · INSTANT vs FLOWING — INDEPENDENT AXES BY DESIGN
   (W6-EXIT item 4: the Instant MOTION profile governs interaction speed;
   backdrop drift is ambience with its own Still detent — deliberately
   independent; owner review item. This test is the ruling made assertable.)
   ═══════════════════════════════════════════════════════════════════════════ */

test('W6-EXIT-4 data-motion="instant" does NOT force data-bd-motion="still"', async () => {
  // The U6.5 backdrop harness, trimmed: the painter only reads/writes root
  // attributes and mounts the field under <body>.
  const docEl = makeEl('html');
  docEl.setAttribute('data-mode', 'light');
  // The Instant MOTION profile is on — the interaction axis at its fastest.
  docEl.setAttribute('data-motion', 'instant');
  const body = makeEl('body');
  const doc = {
    documentElement: docEl,
    body,
    visibilityState: 'visible',
    createElement: (t) => makeEl(t, {}),
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getElementById(id) { return body._walk([]).find((n) => n._id === id) || null; },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = doc;
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }) };
  globalThis.matchMedia = globalThis.window.matchMedia;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });

  const bd = await import(pathToFileURL(BACKDROP_PATH).href);
  bd.initBackdrop({ motion: 'animated' });

  assert.equal(docEl.getAttribute('data-bd-motion'), 'animated',
    'the backdrop keeps its own On state under the Instant profile');
  assert.equal(docEl.getAttribute('data-static'), '0',
    'and is not composed as the Still picture');
  assert.equal(bd.isStill(), false, 'isStill() never consults the profile axis');
  // The one input that stills BOTH axes stays prefers-reduced-motion, which
  // this harness answers false — backdrop.js's isStill() consults it first.
});
