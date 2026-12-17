// components/liquid-indicator.js — the liquid tab indicator.
//
// On tab change the selected fill ELONGATES toward the target, is ABSORBED,
// and SETTLES — critically damped, never overshooting (a click carries no
// momentum to rebound with).
//
// Why one indicator element: render() replaces #app.innerHTML wholesale, so
// both tabs are rebuilt and a CSS transition on `.tab` has no surviving node
// to live on. The fill moves onto one `.tab-liquid` span (first child of the
// container, behind the labels). While the engine drives a container it
// carries data-liquid="on" and the stylesheet hands the selected background
// to the span; without JS the per-tab paint stands.
//
// Surviving the swap: geometry and any in-flight travel live in module
// state, and syncLiquidIndicator() runs synchronously after every swap,
// before paint, re-binding to the fresh span and writing the current frame.
// An interrupt therefore continues from the visible position.
//
// Travel vs snap: only an activation inside the tablist travels (a click —
// keyboard Enter/Space dispatch one — or a registered arming key). Boot, deep
// links, palette navigation, resize and data re-renders snap. Intent is
// captured by one delegated capture-phase listener that never handles the
// action itself.
//
// Never: import materialize/glass/light-origin; use an SVG goo filter;
// animate layout (frames write only transform; width changes only at a snap
// or settle, together with scaleX(1)); invent a duration (it comes from
// --dur-tab-marker, 0 → snap); touch aria (the span is aria-hidden).

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE MOTION PROFILE — pure math, no DOM
   A critically damped unit step, y(τ) = 1 − (1 + kτ)·e^(−kτ): monotonic and
   approaching from below, so it cannot overshoot at any k. Each curve is
   normalised by its own y(1) so the landing is exact at τ = 1.
   The LEADING edge runs on K_LEAD and the TRAILING edge on the slower K_TRAIL;
   the gap between them is the elongation. Closer constants read as a rigid
   slide, further apart as a rubber band — these two numbers are the taste.
   ═══════════════════════════════════════════════════════════════════════════ */

export const K_LEAD = 9.8;
export const K_TRAIL = 4.0;
const K_CENTER = (K_LEAD + K_TRAIL) / 2;
// These bounds are deliberately wider than the shipped recipes, but not so
// wide that a malformed custom property turns a navigation cue into a snap or
// a cartoon. CSS owns the recipe; the engine is its defensive resolver.
const LIQUID_K_MIN = 0.1;
const LIQUID_K_MAX = 24;
const LIQUID_WAKE_OPACITY_MAX = 0.22;

// A rAF callback can be queued while the main thread is busy rendering a
// route.  The callback's wall-clock timestamp then describes time the eye
// never saw; consuming it would turn the first resumed frame into a teleport.
// Keep a delayed callback on the last painted frame and let the next ordinary
// rAF continue the travel.  This is deliberately a presentation budget, not a
// motion duration: the motion token still owns the travel's actual settle.
const FRAME_GAP_BUDGET_MS = 70;
// A healthy display presents at most once per 60 Hz refresh. A callback that
// arrives late (but inside the blocked-render budget) integrates only ONE
// presentation step and carries the remainder in `start`, so dropped frames
// do not compress the travel into a jump. The step is the display's measured
// cadence (`presentedGapMs`), capped at 60 Hz — a full 16.7ms step on a
// 120 Hz panel lurches. Under-measuring only lengthens the travel.
const PRESENTATION_STEP_MS = 1000 / 60;
// The capture write only has to establish a changed compositor frame. Keeping
// it to a tenth of the ordinary presentation step preserves enough remaining
// distance for a near-destination reversal to inherit its physical velocity.
const PRE_PRESENT_STEP_MS = PRESENTATION_STEP_MS / 10;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * The normalised critically damped unit-step response at normalised time τ.
 * Monotonic on [0,1], y(0)=0, y(1)=1, and 0 ≤ y ≤ 1 throughout — so a position
 * interpolated with it can never pass its target.
 */
export function dampedProgress(tau, k) {
  if (!(tau > 0)) return 0;
  if (tau >= 1) return 1;
  const raw = (t) => 1 - (1 + k * t) * Math.exp(-k * t);
  return raw(tau) / raw(1);
}

/**
 * The same critical response with an optional carried initial velocity. The
 * velocity is expressed in normalised-distance per normalised-duration. A
 * retargeted indicator can therefore leave the interruption with the exact
 * velocity of the frame the user saw, while the exponential remains
 * critically damped (there is no oscillatory term to rebound from).
 *
 * The bounded velocity window is intentional. A very fast reversal can ask a
 * critical response to cross its destination before it has time to damp. The
 * cap keeps the response monotonic toward its new destination; ordinary
 * interruptions are well inside it and retain their measured velocity.
 */
function dampedProgressWithVelocity(tau, k, velocity) {
  if (!(tau > 0)) return 0;
  if (tau >= 1) return 1;
  if (!Number.isFinite(velocity) || Math.abs(velocity) < 1e-9) {
    return dampedProgress(tau, k);
  }
  const v = clamp(velocity, -k * 0.9, k * 0.72);
  const raw = (t) => 1 - (1 + (k - v) * t) * Math.exp(-k * t);
  const correction = 1 - raw(1);
  // Smoothstep has zero slope at the origin: it pins the landing exactly
  // without changing the carried velocity at the interruption.
  const settle = tau * tau * (3 - 2 * tau);
  return raw(tau) + correction * settle;
}

function dampedVelocity(tau, k, velocity) {
  if (!(tau >= 0) || tau >= 1) return 0;
  const v = clamp(Number.isFinite(velocity) ? velocity : 0, -k * 0.9, k * 0.72);
  const raw = (t) => 1 - (1 + (k - v) * t) * Math.exp(-k * t);
  const correction = 1 - raw(1);
  const settleVelocity = 6 * tau * (1 - tau);
  return (v + k * (k - v) * tau) * Math.exp(-k * tau) + correction * settleVelocity;
}

/**
 * Scale the amount of edge separation by the actual empty gap between the
 * two pills. Adjacent tabs have a two-pixel gap but often very different
 * widths; treating their width delta as travel distance is what made the
 * old edge pair briefly balloon. Long hops retain almost the full liquid
 * pull, while adjacent hops get a restrained, still-visible elongation.
 */
function profileFor(from, to, recipe) {
  const leadK = Number.isFinite(recipe && recipe.leadK) ? recipe.leadK : K_LEAD;
  const trailK = Number.isFinite(recipe && recipe.trailK) ? recipe.trailK : K_TRAIL;
  const forward = to.l >= from.l;
  const gap = forward
    ? Math.max(0, to.l - from.r)
    : Math.max(0, from.l - to.r);
  const elasticity = 0.56 + (0.44 * gap) / (gap + 24);
  // Short hops need to answer in their first frames. This is a shape-speed
  // adjustment, not a second duration: the motion token still owns settle.
  const speed = 1 + (0.38 * (1 - gap / (gap + 100)));
  const center = ((leadK + trailK) / 2 || K_CENTER) * speed;
  return {
    lead: center + (leadK - center) * elasticity,
    trail: center + (trailK - center) * elasticity,
  };
}

/**
 * Build a travel plan between two edge pairs expressed in the CONTAINER's own
 * coordinate space (x from the container's left content edge).
 *
 * `forward` decides which edge leads: travelling right, the right edge leads;
 * travelling left, the left edge does. Ties (a pure width change on the same
 * position, which the five-tab island cannot actually produce) are treated as
 * forward, arbitrarily and harmlessly.
 */
export function planTravel(from, to, options) {
  const opts = options || {};
  const profile = profileFor(from, to, opts);
  const duration = Number(opts.duration) || 0;
  const carried = opts.velocity || {};
  const forward = to.l >= from.l;
  const leadEdge = forward ? 'r' : 'l';
  const trailEdge = forward ? 'l' : 'r';
  const normaliseVelocity = (edge) => {
    const delta = to[edge] - from[edge];
    if (!duration || !delta || !Number.isFinite(carried[edge])) return 0;
    return (carried[edge] * duration) / delta;
  };
  return {
    fromL: from.l,
    fromR: from.r,
    toL: to.l,
    toR: to.r,
    forward,
    leadK: profile.lead,
    trailK: profile.trail,
    // Edge velocity in normalised units, used only when a travel is
    // interrupted. Zero preserves the original, rest-starting response.
    velocityLead: normaliseVelocity(leadEdge),
    velocityTrail: normaliseVelocity(trailEdge),
  };
}

/**
 * The edge pair at normalised time τ.
 *
 * INVARIANT (proved, and pinned by the tests): the width never collapses.
 * For a forward travel r−l = fromW + lead·dR − trail·dL with lead ≥ trail, so
 * r−l ≥ fromW − (dL − dR) = toW; symmetrically for a reverse travel. The shape
 * is therefore always at least as wide as the narrower of the two pills, and
 * `scaleX` can never be driven to zero or negative.
 */
export function sampleTravel(plan, tau) {
  const lead = dampedProgressWithVelocity(tau, plan.leadK || K_LEAD, plan.velocityLead || 0);
  const trail = dampedProgressWithVelocity(tau, plan.trailK || K_TRAIL, plan.velocityTrail || 0);
  const pl = plan.forward ? trail : lead;
  const pr = plan.forward ? lead : trail;
  return {
    l: plan.fromL + (plan.toL - plan.fromL) * pl,
    r: plan.fromR + (plan.toR - plan.fromR) * pr,
  };
}

/** Edge velocity in px per millisecond at a point in a travel. */
function sampleTravelVelocity(plan, tau, duration) {
  const lead = dampedVelocity(tau, plan.leadK || K_LEAD, plan.velocityLead || 0);
  const trail = dampedVelocity(tau, plan.trailK || K_TRAIL, plan.velocityTrail || 0);
  const pl = plan.forward ? trail : lead;
  const pr = plan.forward ? lead : trail;
  const dL = plan.toL - plan.fromL;
  const dR = plan.toR - plan.fromR;
  const scale = duration > 0 ? 1 / duration : 0;
  return {
    l: dL * pl * scale,
    r: dR * pr * scale,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   2 · ENVIRONMENT — read late, never captured at module scope, because the
   test harness installs its DOM after this module is imported (the same
   discipline components/materialize.js §2 states for the same reason).
   ═══════════════════════════════════════════════════════════════════════════ */

const doc = () => (typeof document !== 'undefined' ? document : null);

function reducedMotion() {
  return typeof matchMedia === 'function'
    && !!matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function now() {
  const p = typeof performance !== 'undefined' ? performance : null;
  return p && typeof p.now === 'function' ? p.now() : Date.now();
}

function raf(fn) {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(fn);
  return null;
}

function caf(id) {
  if (id != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
}

/**
 * A duration TOKEN, in milliseconds. `0.21s`, `210ms` and `0s` all resolve; an
 * unresolvable token resolves to 0, which routes the change down the SNAP path.
 * There is deliberately no numeric fallback — inventing one would be the first
 * duration literal in this file and the Appearance motion axis would silently
 * stop reaching the chrome's most visible transition.
 *
 * prefers-reduced-motion is ALSO consulted, and it wins. 00-base.css's
 * consolidated reduced-motion block collapses CSS animations and transitions
 * but does not zero the recipe tokens (they are custom properties, not
 * durations the UA can floor), so a JS-driven travel that trusted the token
 * alone would keep travelling for a user who asked it not to.
 */
function readDurMs(el, prop) {
  if (reducedMotion()) return 0;
  if (typeof getComputedStyle !== 'function' || !el) return 0;
  let cs = null;
  try { cs = getComputedStyle(el); } catch (_) { return 0; }
  if (!cs || typeof cs.getPropertyValue !== 'function') return 0;
  const rawStr = String(cs.getPropertyValue(prop) || '').trim();
  if (!rawStr) return 0;
  const n = parseFloat(rawStr);
  if (!Number.isFinite(n)) return 0;
  // 1.9 F3: Instant's speeds are 0.001ms (so transitionend still fires);
  // anything under a millisecond is no motion at all.
  const ms = /ms\s*$/i.test(rawStr) ? n : n * 1000;
  return ms < 1 ? 0 : ms;
}

/**
 * Resolve a non-duration liquid recipe token from the live container. These
 * values travel with the Appearance profile, while the constants above keep
 * the engine deterministic in tests, a partially loaded stylesheet, and an
 * invalid custom-property state.
 */
function readMotionNumber(el, prop, fallback, min, max) {
  if (typeof getComputedStyle !== 'function' || !el) return fallback;
  let cs = null;
  try { cs = getComputedStyle(el); } catch (_) { return fallback; }
  if (!cs || typeof cs.getPropertyValue !== 'function') return fallback;
  const value = parseFloat(String(cs.getPropertyValue(prop) || '').trim());
  if (!Number.isFinite(value)) return fallback;
  return clamp(value, min, max);
}

function liquidRecipeFor(el) {
  const leadK = readMotionNumber(el, '--liquid-lead-k', K_LEAD, LIQUID_K_MIN, LIQUID_K_MAX);
  const trailK = readMotionNumber(el, '--liquid-trail-k', K_TRAIL, LIQUID_K_MIN, LIQUID_K_MAX);
  // The critical-damping proof relies on a distinct leading edge. Preserve the
  // known-safe recipe instead of guessing how an inverted CSS pair should act.
  const shape = leadK > trailK ? { leadK, trailK } : { leadK: K_LEAD, trailK: K_TRAIL };
  return {
    ...shape,
    wakeOpacity: readMotionNumber(
      el,
      '--liquid-wake-opacity',
      0,
      0,
      LIQUID_WAKE_OPACITY_MAX,
    ),
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   3 · THE REGISTRY — the engine is written against a spec, not `#tabs`: each
   consumer (#tabs, the `.xtabs` subnavs, Explore's `.xseg`, vertical lists)
   costs one idempotent registerTablist() call.
   ═══════════════════════════════════════════════════════════════════════════ */

const DEFAULTS = {
  itemSelector: '.tab',
  currentAttr: 'aria-current',
  currentValue: 'page',
  durationVar: '--dur',
  indicatorClass: 'tab-liquid',
  // The axis. The motion math interpolates an edge pair, so a vertical
  // consumer flips only which dimension edgesOf measures and which transform
  // channel writeFrame writes (translateY/scaleY, paired with height). 'x' is
  // the default.
  axis: 'x',
  // Optional override for the item identity `keyOf` derives. Default null →
  // the `data-route`/`data-section` pair shell.js already stamps, with a
  // positional fallback. A list whose ROWS ARE REBUILT PER KEYSTROKE (the
  // command palette) has no route and no section, and its positional index is
  // not an identity at all — row #0 after a filter is a different command than
  // row #0 before it. Such a consumer names the attribute that carries its own
  // stable key.
  keyAttr: null,
  // Keys that ARM a travel, for a list whose activation is not a click. Empty
  // by default: a tablist's Enter/Space already dispatch a click, so `#tabs`
  // and every subnav need nothing here. The palette's ↑/↓ move the selection
  // WITHOUT any click at all, so they are named explicitly.
  keys: null,
  // Where those keys must be pressed. Defaults to the container itself; the
  // palette needs a wider scope because the arrow keys land on the SEARCH
  // INPUT, which is a sibling of the listbox, not a descendant of it.
  keyScope: null,
  // Opt-in STABLE-LIST gate — see §5's classification note. Off by default so
  // the horizontal consumers keep the exact travel/snap classification U6.1
  // shipped and U6.6 extended.
  stableListOnly: false,
  // The primary chrome can show its first liquid frame before app.js replaces
  // the route DOM. Local tablists do not own a route commit, so they retain the
  // ordinary capture → next-sync lifecycle by default.
  prePresentRouteActivation: false,
};

const tablists = new Map();

/* ═══════════════════════════════════════════════════════════════════════════
   3b · THE PRE-STAMP
   data-liquid="on" is the handover gate. If it were added only by
   syncLiquidIndicator() (after the commit's forced style flushes), a fresh
   sub-tab's first computed style would be the fallback opaque fill, and the
   fallback's background transition would visibly animate it away — a
   "pressed" flash on every rebuild. So registered views stamp the attribute
   into their markup via liquidReadyAttr(). The no-JS guarantee holds: the
   attribute can only be emitted when this module is loaded.
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * liquidReadyAttr() → ` data-liquid="on"` (with a leading space, ready to
 * splice into a tag) — for tab/segment containers that are registered with
 * this engine. Never call it on a container the engine does not drive: the
 * attribute would suppress the fallback selection with nothing to replace it.
 */
export function liquidReadyAttr() {
  return ' data-liquid="on"';
}

/**
 * Register a tablist for the liquid indicator.
 *
 * @param {object} spec
 * @param {string} spec.id             stable key for this tablist's state
 * @param {string} spec.selector       CSS selector for the container element
 * @param {string} [spec.itemSelector] selector for the items, default '.tab'
 * @param {string} [spec.currentAttr]  attribute marking the current item
 * @param {string} [spec.currentValue] the value that attribute must hold
 * @param {string} [spec.durationVar]  motion token to read the duration from
 * @param {string} [spec.indicatorClass] class of the indicator span
 */
export function registerTablist(spec) {
  if (!spec || !spec.id || !spec.selector) return null;
  const existing = tablists.get(spec.id);
  const merged = { ...DEFAULTS, ...spec };
  if (existing) {
    Object.assign(existing.spec, merged);
    return existing;
  }
  const entry = {
    spec: merged,
    // The item currently at rest under the indicator (its stable key), and the
    // geometry the indicator was last SETTLED to. `null` means "the indicator
    // is not showing" — first paint, or a route with no primary tab.
    key: null,
    rest: null,
    // The previous sync's complete ordered-key signature. Read only by a
    // `stableListOnly` consumer (see §5), written by every sync so the gate is
    // never comparing against a stale pass.
    listSig: null,
    // The live travel, if any: { plan, dur, start, at }. `at` is the last edge
    // pair actually written, and it is what an interrupt continues from.
    anim: null,
    frame: null,
    // Set by the delegated click listener, consumed and cleared by the next
    // sync. One boolean per tablist — a click in the subnav must not make the
    // top nav travel.
    pending: false,
    // A primary-nav activation has already written a presentation frame onto
    // the live, outgoing chrome. `pending` remains true so the following route
    // sync can reconcile a redirect, but tick() must not freeze this plan.
    prePresented: false,
  };
  tablists.set(spec.id, entry);
  return entry;
}

// The primary chrome tablist, registered at module load so app.js's single
// wiring call is the only integration point. It uses the same
// activation-owned lifecycle as every consumer: a route's data state never
// decides when its visual response begins.
registerTablist({ id: 'chrome-tabs', selector: '#tabs', prePresentRouteActivation: true });

/* ═══════════════════════════════════════════════════════════════════════════
   4 · GEOMETRY

   Everything is expressed as an EDGE PAIR {l, r} in the container's own
   coordinate space, so a container that itself moves (the chrome re-flowing at
   a narrow window, the island re-centring) never smears the travel: both ends
   are relative to the same origin and the pair is re-measured on every sync.
   ═══════════════════════════════════════════════════════════════════════════ */

function rectOf(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  try { return el.getBoundingClientRect(); } catch (_) { return null; }
}

/** Is this spec vertical? One predicate, so the axis is read in one place. */
function isY(spec) {
  return !!spec && spec.axis === 'y';
}

/** The laid-out measure the transform's scale channel is paired with. */
function sizeProp(spec) {
  return isY(spec) ? 'height' : 'width';
}

/**
 * The item's edges relative to the container's leading content edge (left on
 * x, top on y). Scrolling containers (.sn-rail, .pal-listbox) position the
 * indicator against their CONTENT origin, so the scroll offset is added back
 * to the viewport-relative rect; for non-scrolling consumers it is 0.
 */
function edgesOf(container, item, spec) {
  const cb = rectOf(container);
  const ib = rectOf(item);
  if (!cb || !ib) return null;
  const y = isY(spec);
  const scroll = (y ? container.scrollTop : container.scrollLeft) || 0;
  const l = (y ? ib.top - cb.top : ib.left - cb.left) + scroll;
  const r = l + ((y ? ib.height : ib.width) || 0);
  if (!Number.isFinite(l) || !Number.isFinite(r) || r <= l) return null;
  return { l, r };
}

/**
 * Write ONE frame. `base` is the element's laid-out width; the transform maps
 * [0, base] onto [l, r] with the origin at the element's left edge
 * (`transform-origin: 0 50%` in the stylesheet). At a snap or settle base IS
 * the target width, so scaleX is exactly 1 and nothing distorted is left
 * standing. The radius is never written per frame: the pill radius is clamped
 * to half-height, so under scaleX the ends go elliptical with the stretch, for
 * free, on the compositor.
 */
function writeFrame(el, l, r, base, spec) {
  if (!el || !el.style) return;
  const w = Math.max(base, 0.001);
  const s = (r - l) / w;
  // The AXIS flips the channel and nothing else: the offset still moves the
  // leading edge, the scale still maps the laid-out box onto the edge pair,
  // and the origin is still pinned to the leading edge (declared per consumer
  // in the stylesheet as `0 50%` / `0 0`).
  el.style.transform = isY(spec)
    ? `translate3d(0, ${l.toFixed(2)}px, 0) scaleY(${s.toFixed(5)})`
    : `translate3d(${l.toFixed(2)}px, 0, 0) scaleX(${s.toFixed(5)})`;
}

/** Snap: one statement, both the laid-out measure and an identity scale. */
function writeRest(el, edges, spec) {
  if (!el || !el.style) return;
  el.style[sizeProp(spec)] = `${(edges.r - edges.l).toFixed(2)}px`;
  writeFrame(el, edges.l, edges.r, edges.r - edges.l, spec);
}

// The wake is a bounded, static paint carried by the moving indicator. It is
// written only at lifecycle boundaries — never in the frame loop — so travel
// stays transform-only on the compositor.
function writeWakeOpacity(el, value) {
  if (!el || !el.style) return;
  const resolved = clamp(Number.isFinite(value) ? value : 0, 0, LIQUID_WAKE_OPACITY_MAX);
  if (typeof el.style.setProperty === 'function') {
    el.style.setProperty('--liquid-wake-opacity-resolved', String(resolved));
  } else {
    // The narrow test DOM models style as a plain object.
    el.style['--liquid-wake-opacity-resolved'] = String(resolved);
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   5 · THE SYNC PASS — one per render, synchronous, before paint
   ═══════════════════════════════════════════════════════════════════════════ */

function itemsOf(container, spec) {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  let list = [];
  try { list = container.querySelectorAll(spec.itemSelector) || []; } catch (_) { return []; }
  return Array.prototype.slice.call(list);
}

function isCurrent(item, spec) {
  if (!item || typeof item.getAttribute !== 'function') return false;
  return item.getAttribute(spec.currentAttr) === spec.currentValue;
}

/**
 * A stable identity for an item, so "the current tab changed" is a comparison
 * of MEANING rather than of node identity (every node is new after a swap).
 * `data-route` is what shell.js already stamps; the index is the fallback for a
 * tablist whose items carry neither route nor section.
 */
function keyOf(item, index, spec) {
  if (item && typeof item.getAttribute === 'function') {
    if (spec && spec.keyAttr) {
      const explicit = item.getAttribute(spec.keyAttr);
      if (explicit) return explicit;
    }
    const route = item.getAttribute('data-route');
    const section = item.getAttribute('data-section');
    if (route || section) return `${route || ''}/${section || ''}`;
  }
  return `#${index}`;
}

/**
 * A collision-safe identity for a stable list. Count + first key is not
 * enough: a palette query can keep both while replacing or reordering a later
 * row. Length-prefixing each ordered key makes separators and key contents
 * unambiguous, so any membership or order change forces a snap.
 */
function listSignature(keys) {
  return keys.map((key) => `${key.length}:${key}`).join('|');
}

/**
 * Find (or, for a tablist whose view does not render one, create) the single
 * indicator span. It is always the container's FIRST child: absolutely
 * positioned and positioned-first means every later sibling — the labels —
 * paints above it without anyone needing a z-index.
 */
function indicatorOf(container, spec) {
  let el = null;
  try { el = container.querySelector(`.${spec.indicatorClass}`); } catch (_) { el = null; }
  if (el) return el;
  const d = doc();
  if (!d || typeof d.createElement !== 'function') return null;
  el = d.createElement('span');
  el.className = spec.indicatorClass;
  el.setAttribute('aria-hidden', 'true');
  if (container.firstChild) container.insertBefore(el, container.firstChild);
  else if (typeof container.appendChild === 'function') container.appendChild(el);
  return el;
}

function setFlag(container, name, on) {
  if (!container || !container.dataset) return;
  if (on) container.dataset[name] = on;
  else delete container.dataset[name];
}

function stopAnim(entry) {
  caf(entry.frame);
  entry.frame = null;
  entry.anim = null;
}

function tick(entry, container, el) {
  const a = entry.anim;
  if (!a) return;
  // A click capture may have armed a retarget while this callback was already
  // queued. Do not let that stale callback consume wall-clock time before the
  // immediate post-activation sync reaches syncOne. This is a one-frame
  // presentation guard, not a route/data-settlement hold.
  if (entry.pending && !entry.prePresented) {
    const held = a.at || sampleTravel(a.plan, 0);
    const live = entry.el || el;
    writeFrame(live, held.l, held.r, a.base, entry.spec);
    entry.frame = null;
    return;
  }
  const timestamp = now();
  const gap = Number.isFinite(a.lastTickAt) ? timestamp - a.lastTickAt : 0;
  if (gap > FRAME_GAP_BUDGET_MS) {
    // There was no painted frame during this gap.  Do not extrapolate through
    // it from the clock: the last written `at` is the only position the user
    // could have seen, and it is also the correct origin for a click that
    // arrives as the blocked render resumes.
    a.start += gap;
    a.lastTickAt = timestamp;
    const held = a.at || sampleTravel(a.plan, 0);
    const live = entry.el || el;
    writeFrame(live, held.l, held.r, a.base, entry.spec);
    entry.frame = raf(() => tick(entry, entry.container || container, entry.el || el));
    return;
  }
  // Learn the cadence from the frames that were actually presented. Only a
  // healthy gap is evidence of the display's rhythm; a late callback is the
  // thing being measured, not a measurement.
  if (gap > 0 && gap <= PRESENTATION_STEP_MS) {
    a.presentedGapMs = Math.max(Number(a.presentedGapMs) || 0, gap);
  }
  const presentationStep = Number(a.presentedGapMs) > 0
    ? Math.min(PRESENTATION_STEP_MS, a.presentedGapMs)
    : PRESENTATION_STEP_MS;
  if (gap > presentationStep) {
    // The eye missed the extra wall-clock time. Preserve the motion's
    // presentation cadence by making only one PRESENTED refresh worth of
    // progress on this callback; subsequent callbacks consume the carried
    // time at the same bounded rate.
    a.start += gap - presentationStep;
  }
  a.lastTickAt = timestamp;
  const tau = Math.min(1, (timestamp - a.start) / a.dur);
  const at = sampleTravel(a.plan, tau);
  a.at = at;
  a.velocity = sampleTravelVelocity(a.plan, tau, a.dur);
  const live = entry.el || el;
  writeFrame(live, at.l, at.r, a.base, entry.spec);
  if (tau >= 1) {
    // SETTLE. The laid-out width becomes the target width in the same
    // statement that returns scaleX to 1, so the settled pill is exact and no
    // residual stretch is left on the node for the next travel to inherit.
    writeRest(live, { l: a.plan.toL, r: a.plan.toR }, entry.spec);
    writeWakeOpacity(live, 0);
    entry.rest = { l: a.plan.toL, r: a.plan.toR };
    stopAnim(entry);
    setFlag(entry.container || container, 'liquidTravel', null);
    return;
  }
  entry.frame = raf(() => tick(entry, entry.container || container, entry.el || el));
}

/**
 * Start (or redirect) one liquid travel from the last frame the eye saw.
 *
 * A chrome-route activation may ask for `prePresent`: the outgoing, still-live
 * indicator advances a small compositor sample synchronously, then app.js
 * gives that frame a presentation boundary before it commits the new route.
 * All other consumers use the ordinary zero-time origin and remain unchanged.
 */
function beginTravel(entry, container, el, currentKey, target, fromEdges, dur, options = {}) {
  const spec = entry.spec;
  const priorAnim = entry.anim;
  const priorVelocity = priorAnim && priorAnim.velocity;
  const base = priorAnim && Number.isFinite(priorAnim.base)
    ? priorAnim.base
    : Math.max(fromEdges.r - fromEdges.l, 0.001);
  stopAnim(entry);
  // Keep the original laid-out base through an interruption. Replacing it
  // with the currently stretched presentation width would preserve the
  // geometric edges but expose a raw width jump plus `scaleX(1)` to the
  // compositor and motion-film trace. The base is allowed to change only at
  // the exact settle, where writeRest adopts the target width deliberately.
  const recipe = liquidRecipeFor(container);
  const plan = planTravel(fromEdges, target, {
    duration: dur,
    velocity: priorVelocity,
    leadK: recipe.leadK,
    trailK: recipe.trailK,
  });
  const prePresent = !!options.prePresent;
  const startedAt = now();
  const prePresentStep = prePresent ? PRE_PRESENT_STEP_MS : 0;
  entry.anim = {
    plan,
    dur,
    base,
    start: startedAt,
    at: { l: fromEdges.l, r: fromEdges.r },
    velocity: priorVelocity || { l: 0, r: 0 },
    wakeOpacity: recipe.wakeOpacity,
    lastTickAt: startedAt,
    // The panel's cadence belongs to the DISPLAY, not to one travel. Carrying
    // it across a retarget is what lets the very first callback after a
    // blocked route render already know how often the eye is being served.
    presentedGapMs: (priorAnim && Number(priorAnim.presentedGapMs)) || 0,
    key: currentKey,
  };
  entry.key = currentKey;
  entry.prePresented = prePresent;
  setFlag(container, 'liquidTravel', '1');
  el.style[sizeProp(spec)] = `${base.toFixed(2)}px`;
  if (prePresent) {
    // A transformed frame must exist before the route DOM is allowed to go
    // away. Starting exactly at τ=0 only re-writes the rest geometry and
    // leaves the first observable movement to a post-commit rAF.
    const at = sampleTravel(plan, Math.min(1, prePresentStep / dur));
    // This write is deliberately presentation-only. The actual spring stays
    // rooted at `fromEdges` until its first display tick, preserving a carried
    // reversal velocity instead of re-normalising it against the tiny remaining
    // distance a speculative capture step would leave.
    writeFrame(el, at.l, at.r, base, spec);
  } else {
    writeFrame(el, fromEdges.l, fromEdges.r, base, spec);
  }
  writeWakeOpacity(el, recipe.wakeOpacity);
  entry.frame = raf(() => tick(entry, container, el));
  return true;
}

function prePresentRouteActivation(entry, container, item) {
  const spec = entry.spec;
  if (!spec.prePresentRouteActivation) return false;
  const items = itemsOf(container, spec);
  let current = null;
  let currentKey = null;
  let itemKey = null;
  for (let i = 0; i < items.length; i += 1) {
    const key = keyOf(items[i], i, spec);
    if (items[i] === item) itemKey = key;
    if (!current && isCurrent(items[i], spec)) {
      current = items[i];
      currentKey = key;
    }
  }
  const el = indicatorOf(container, spec);
  const target = edgesOf(container, item, spec);
  const origin = entry.anim ? entry.anim.at : (entry.rest || edgesOf(container, current, spec));
  const dur = readDurMs(container, spec.durationVar);
  if (!current || !el || !target || !origin || !itemKey || !(dur > 0)) return false;
  // A second click can reverse a primed route before the first route commit.
  // The physically-current item is normally a no-op, except when the logical
  // plan is already travelling away from it and needs to bend back.
  if (itemKey === currentKey && !(entry.prePresented && entry.anim && entry.anim.key !== itemKey)) {
    return false;
  }
  return beginTravel(entry, container, el, itemKey, target, origin, dur, { prePresent: true });
}

function syncOne(entry, root) {
  const spec = entry.spec;
  const scope = root || doc();
  let container = null;
  if (scope && typeof scope.querySelector === 'function') {
    try { container = scope.querySelector(spec.selector); } catch (_) { container = null; }
  }
  const wanted = entry.pending;
  entry.pending = false;
  entry.prePresented = false;

  if (!container) {
    // The tablist is not on screen this paint (a route without a subnav, or a
    // transient container such as the closed palette). Forget everything: the
    // next appearance is a first appearance and snaps.
    stopAnim(entry);
    entry.key = null;
    entry.rest = null;
    entry.listSig = null;
    entry.container = null;
    entry.el = null;
    return;
  }
  entry.container = container;

  const items = itemsOf(container, spec);
  let current = null;
  let currentKey = null;
  const keys = [];
  for (let i = 0; i < items.length; i += 1) {
    keys.push(keyOf(items[i], i, spec));
    if (!current && isCurrent(items[i], spec)) { current = items[i]; currentKey = keys[i]; }
  }
  // THE LIST SIGNATURE (consumed only under `stableListOnly`, below).
  const listSig = listSignature(keys);
  const prevSig = entry.listSig;
  const prevStillPresent = entry.key != null && keys.indexOf(entry.key) >= 0;
  entry.listSig = listSig;

  const el = indicatorOf(container, spec);
  entry.el = el;

  if (!current || !el) {
    // No selected tab on this route (Settings, a drill-in, an empty subnav).
    // The fill has nothing to sit under, so it is withdrawn and the tabs keep
    // their ordinary unselected paint. Returning to a tab from here SNAPS —
    // there is no remembered position to travel from, which is honest: the
    // selection did not slide anywhere, it reappeared.
    stopAnim(entry);
    setFlag(container, 'liquid', 'off');
    setFlag(container, 'liquidTravel', null);
    entry.key = null;
    entry.rest = null;
    writeWakeOpacity(el, 0);
    return;
  }

  setFlag(container, 'liquid', 'on');
  const target = edgesOf(container, current, spec);
  if (!target) { stopAnim(entry); return; }

  // A travel already running toward this same target survives the re-render:
  // re-bind to the fresh node, re-assert the travel flag, repaint the frame we
  // are on. This is the data-tick case — a render that is not a navigation must
  // not amputate a navigation's motion.
  if (entry.anim && entry.anim.key === currentKey
      && Math.abs(entry.anim.plan.toL - target.l) < 0.5
      && Math.abs(entry.anim.plan.toR - target.r) < 0.5) {
    setFlag(container, 'liquidTravel', '1');
    const at = entry.anim.at || sampleTravel(entry.anim.plan, 0);
    el.style[sizeProp(spec)] = `${entry.anim.base.toFixed(2)}px`;
    writeFrame(el, at.l, at.r, entry.anim.base, spec);
    writeWakeOpacity(el, entry.anim.wakeOpacity);
    entry.key = currentKey;
    return;
  }

  const dur = readDurMs(container, spec.durationVar);
  const fromEdges = entry.anim ? entry.anim.at : entry.rest;
  // Stable-list rule (opt-in via `stableListOnly`). A tablist is a fixed set,
  // but a filtered list (the command palette) rebuilds its rows per
  // keystroke, and travelling between two rows that were never on screen
  // together would misrepresent what moved. So such a consumer travels only
  // when the complete ordered key signature is unchanged AND the previous
  // key is still present; anything else snaps. Arrow steps travel; filter
  // re-renders snap.
  const listStable = !spec.stableListOnly || (prevSig === listSig && prevStillPresent);
  const travels = wanted
    && dur > 0
    && !!fromEdges
    && entry.key != null
    && entry.key !== currentKey
    && listStable;

  if (!travels) {
    stopAnim(entry);
    setFlag(container, 'liquidTravel', null);
    writeRest(el, target, spec);
    writeWakeOpacity(el, 0);
    entry.rest = target;
    entry.key = currentKey;
    return;
  }

  // TRAVEL. An interrupt starts from where the shape VISIBLY is (the last
  // written edge pair), never from the abandoned rest rect, so a second click
  // mid-travel bends the motion instead of teleporting it.
  beginTravel(entry, container, el, currentKey, target, fromEdges, dur);
}

/* ═══════════════════════════════════════════════════════════════════════════
   6 · LISTENERS — installed once, on `document`/`window`, so they survive
   every `#app` innerHTML swap (the pattern initLightOrigin and
   initPressResponse already use, app.js:4620/:4627).
   ═══════════════════════════════════════════════════════════════════════════ */

let installed = false;
let resizeFrame = null;

function onClickCapture(ev) {
  const t = ev && ev.target;
  if (!t || typeof t.closest !== 'function') return;
  for (const entry of tablists.values()) {
    const spec = entry.spec;
    let item = null;
    try { item = t.closest(spec.itemSelector); } catch (_) { item = null; }
    if (!item || typeof item.closest !== 'function') continue;
    let container = null;
    try { container = item.closest(spec.selector); } catch (_) { container = null; }
    if (!container) continue;
    // Re-activating the tab you are already on is not a move; leave the flag
    // down so a stray click cannot arm a travel that a later deep link spends.
    // The one exception is an outgoing primary route that has been primed but
    // has not committed yet: clicking its physical origin is an immediate
    // reversal, not a stray re-click.
    const primed = prePresentRouteActivation(entry, container, item);
    if (primed) {
      entry.pending = true;
      return;
    }
    if (!isCurrent(item, spec)) {
      // The activation itself can be followed by a synchronous route render
      // that blocks the renderer long enough for the already-queued rAF to
      // wake with a stale wall-clock timestamp. Freeze the last painted frame
      // at the intent boundary; syncOne will retarget it once the new nodes
      // exist. This makes interruption deterministic even if the click's
      // render consumes the whole remaining motion window.
      entry.pending = true;
      if (entry.anim && entry.frame != null) {
        caf(entry.frame);
        entry.frame = null;
        entry.anim.lastTickAt = now();
      }
    }
    return;
  }
}

/**
 * The key arm. Tablists need nothing here (Enter/Space dispatch a click), but
 * a listbox moved with ↑/↓ dispatches no click, so its intent is read from the
 * key. Capture phase, never handled or preventDefault'd, and only consulted
 * for registrations that name their keys.
 */
function onKeyCapture(ev) {
  const key = ev && ev.key;
  if (!key) return;
  const t = ev.target;
  for (const entry of tablists.values()) {
    const spec = entry.spec;
    if (!Array.isArray(spec.keys) || spec.keys.indexOf(key) < 0) continue;
    const scope = spec.keyScope || spec.selector;
    let inScope = false;
    if (t && typeof t.closest === 'function') {
      try { inScope = !!t.closest(scope); } catch (_) { inScope = false; }
    }
    if (inScope) { entry.pending = true; return; }
  }
}

function onResize() {
  // Re-measure and SNAP, debounced to one frame. A resize is not an
  // activation: the pill did not move, the layout did, and animating a
  // re-measure would read as the chrome sloshing while the window is dragged.
  if (resizeFrame != null) return;
  resizeFrame = raf(() => {
    resizeFrame = null;
    for (const entry of tablists.values()) { stopAnim(entry); entry.pending = false; }
    syncLiquidIndicator();
  });
  if (resizeFrame == null) {
    for (const entry of tablists.values()) { stopAnim(entry); entry.pending = false; }
    syncLiquidIndicator();
  }
}

function install() {
  if (installed) return;
  const d = doc();
  if (!d || typeof d.addEventListener !== 'function') return;
  installed = true;
  // CAPTURE, so the intent is recorded before app.js's own bubbling
  // `data-action` delegation runs the navigation and re-renders. This listener
  // never handles the action and never calls preventDefault.
  d.addEventListener('click', onClickCapture, true);
  d.addEventListener('keydown', onKeyCapture, true);
  if (typeof addEventListener === 'function') addEventListener('resize', onResize);
}

/* ═══════════════════════════════════════════════════════════════════════════
   7 · THE ONE PUBLIC CALL

   app.js calls this once per render, after the swap and after the DOM is
   otherwise composed, and it is synchronous — the frame it writes is the frame
   that paints, so a fresh indicator node never flashes at the wrong position.
   Idempotent, and a no-op without a document.
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * Is any registered tablist mid-travel? Timer-driven full renders use this to
 * avoid interrupting on-screen motion. `entry.anim` is set at travel start and
 * nulled at settle, snap, interrupt and resize.
 */
export function isIndicatorTraveling() {
  for (const entry of tablists.values()) {
    if (entry.anim) return true;
  }
  return false;
}

/**
 * True only between a primary-tab capture and its next route render. app.js
 * uses this narrow signal to give the pre-written marker one presentation
 * boundary before it replaces the whole route DOM. Other tablists and ordinary
 * in-flight travels deliberately do not delay navigation.
 */
export function hasPrePresentedChromeActivation() {
  const entry = tablists.get('chrome-tabs');
  return !!(entry && entry.prePresented && entry.anim);
}

// The defer-and-re-arm cadence for a timer whose render would land mid-travel:
// ~90ms per retry (comfortably past a travel's remaining life without starving
// the timer's own purpose), capped so a pathological travel loop can never
// starve the deferred work forever (5 × 90ms ≈ two full travel windows).
export const TRAVEL_DEFER_RETRY_MS = 90;
export const TRAVEL_DEFER_RETRY_CAP = 5;

/**
 * Wrap a timer callback whose work is a FULL RENDER so it defers while a
 * travel is on screen instead of freezing it.
 *
 * The returned callback, when fired: if a travel is in flight (and the retry
 * cap is not exhausted) it re-schedules ITSELF in TRAVEL_DEFER_RETRY_MS and
 * hands the new timer id to `rearm` — so the caller's timer variable stays
 * truthy and its "already scheduled" guard keeps coalescing new requests —
 * otherwise it runs `tick`. The retry count resets on every completed tick,
 * so the cap bounds each burst, not the lifetime.
 *
 * @param {Function} tick   the real work (clear the timer var, render)
 * @param {Function} rearm  receives the re-scheduled timer id
 */
export function travelDeferredTick(tick, rearm) {
  let retries = 0;
  const guarded = () => {
    if (isIndicatorTraveling() && retries < TRAVEL_DEFER_RETRY_CAP
        && typeof setTimeout === 'function') {
      retries += 1;
      const id = setTimeout(guarded, TRAVEL_DEFER_RETRY_MS);
      if (typeof rearm === 'function') rearm(id);
      return;
    }
    retries = 0;
    tick();
  };
  return guarded;
}

export function syncLiquidIndicator(root) {
  const scope = root || doc();
  if (!scope) return;
  install();
  for (const entry of tablists.values()) {
    try { syncOne(entry, scope); } catch (_) { /* the chrome must never fail a render */ }
  }
}

export default syncLiquidIndicator;
