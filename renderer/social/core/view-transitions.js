// core/view-transitions.js — optimize-16 U23: card→detail morphs and route
// crossfades on top of same-document View Transitions (Chromium ≥ 111).
//
// WHAT IT DOES
//   withTransition(update, plan) runs one synchronous DOM update inside
//   `document.startViewTransition` when the platform supports it AND motion is
//   allowed, and as a plain synchronous call otherwise. Two plans exist:
//     { kind: 'route' }  — a screen change. The outgoing screen fades out over
//                          100ms and the incoming one fades in over 150ms,
//                          with NO translate (DESIGN-1.6 §3.2); the sidebar,
//                          toolbar and ambient are NOT animated (they are
//                          simply the new state).
//     { kind: 'crossfade' } — Reduce Motion only: a chrome change that would
//                          slide (the sidebar collapse) becomes one 150ms
//                          crossfade of the whole window, in place.
//     { kind: 'morph', morph: { kind, id, dir } }
//                        — a card's artwork + title travel into the detail
//                          header (dir 'forward'), or back out of it (dir
//                          'back') on the smooth spring. Everything else in
//                          <main> crossfades in 180ms.
//
// THE MOTION PLAN (DESIGN-1.6 §3.4, 2026-09-25). motionAllowed() no longer
//   answers yes/no; it returns a plan, { kind: 'full' | 'fade' | 'none' }:
//     full — the motion above;
//     fade — Reduce Motion: every travel becomes a 150ms opacity crossfade
//            (no names are applied, so nothing moves or scales);
//     none — the Instant profile: the update simply happens.
//   A plan is an object and therefore always truthy, so a caller must read
//   `.kind` — never `if (motionAllowed())`. isFullMotion(plan) is the one-line
//   guard for "may this move?".
//
// WHY NAMES ARE APPLIED HERE, NOT WRITTEN INTO THE MARKUP
//   The brief sketched `vtName(kind, id)` as a helper returning a
//   `style="view-transition-name:…"` attribute. That shape is deliberately NOT
//   what ships, for three measured reasons:
//     1. Duplicate names abort a transition. A release can be on screen twice
//        at once (the rail row AND a catalog row), and every rail row would
//        carry a name permanently — one duplicate and Chromium skips the whole
//        transition with an InvalidStateError.
//     2. A permanent name makes every card its own captured layer on EVERY
//        route change (dozens of little groups sliding independently).
//     3. The render path diffs HTML strings (app.js commitHost). A name that
//        exists only while a transition is live would have to be written into,
//        then removed from, the markup — a full route rewrite each time.
//   So views carry an inert HOOK instead (`data-vt-card` / `data-vt-detail`,
//   whose value is the sanitized name), and this module sets
//   `style.viewTransitionName` on exactly ONE source element and ONE
//   destination element per part, for the active pair only, and strips both
//   when the transition finishes. vtName() keeps the brief's name and returns
//   that hook attribute; vtIdent() is the sanitized name itself.
//
// MOTION LAW (Apple motion principles, owner 1.6): material leads, geometry
// follows; no bounce on data; interruptible (a new transition skips the
// running one); Reduce Motion crossfades; the Instant profile means NO
// transition at all — the update just happens. Input is never blocked:
// 25-view-transitions.css sets
// `pointer-events: none` on the ::view-transition overlay so clicks reach the
// live DOM underneath while the pseudo-elements animate.
//
// Pure module: no app.js import, no window.api, reads the environment late
// (the test harness installs its fake document after import).

const NAME_PREFIX = 'sa-vt';
const KINDS = new Set(['release', 'post', 'creative', 'audience']);
const PARTS = Object.freeze(['art', 'title']);
const ROLES = new Set(['card', 'detail']);
const MAX_ID_LENGTH = 160;

// How long a user gesture keeps the right to animate the next commit. A commit
// that is not the direct result of a click/keypress (a poll landing, a scrape
// tick, a boot restore) never animates.
export const INTENT_TTL_MS = 1200;
// How long a morph may hold the activation paint waiting for the detail's data
// so the artwork lands on the real header instead of a skeleton. Past this the
// morph runs against whatever is ready (the press state already acknowledged
// the tap). Deliberately short: a hold longer than a couple of frames reads as
// lag, not polish.
export const MORPH_HOLD_MS = 180;

function _env(opts) {
  return (opts && opts.env) || globalThis;
}

function _now(env) {
  const p = env && env.performance;
  if (p && typeof p.now === 'function') return p.now();
  return Date.now();
}

// ── Names ───────────────────────────────────────────────────────────────────

/**
 * vtIdent(kind, id, part) → a CSS <custom-ident> safe for view-transition-name,
 * or '' when the inputs are not nameable.
 *
 * Injective: every character outside [A-Za-z0-9-] (including '_' itself) is
 * written as `_<hex>_`, so two different ids can never share a name. kind and
 * part come from closed sets and contain no '-', and part precedes the id, so
 * the prefix is unambiguous. Output only ever contains [A-Za-z0-9_-].
 */
export function vtIdent(kind, id, part = 'art') {
  if (!KINDS.has(kind) || !PARTS.includes(part)) return '';
  if (id == null) return '';
  const raw = String(id);
  if (!raw || raw.length > MAX_ID_LENGTH) return '';
  let enc = '';
  for (const ch of raw) {
    if (/^[A-Za-z0-9-]$/.test(ch)) enc += ch;
    else enc += `_${ch.codePointAt(0).toString(16)}_`;
  }
  return `${NAME_PREFIX}-${kind}-${part}-${enc}`;
}

/**
 * vtName(kind, id, part, role) → ` data-vt-<role>="<ident>"` (leading space) or
 * '' when not nameable. role: 'card' (the thing you tap) | 'detail' (the header
 * it opens into). Interpolate directly into an element's attribute list.
 */
export function vtName(kind, id, part = 'art', role = 'card') {
  if (!ROLES.has(role)) return '';
  const ident = vtIdent(kind, id, part);
  return ident ? ` data-vt-${role}="${ident}"` : '';
}

// ── Environment gates ───────────────────────────────────────────────────────

export function transitionsSupported(opts) {
  const env = _env(opts);
  const doc = env && env.document;
  return !!(doc && typeof doc.startViewTransition === 'function');
}

export const MOTION_FULL = Object.freeze({ kind: 'full' });
export const MOTION_FADE = Object.freeze({ kind: 'fade' });
export const MOTION_NONE = Object.freeze({ kind: 'none' });

/**
 * motionAllowed(opts) → { kind: 'full' | 'fade' | 'none' } (DESIGN-1.6 §3.4).
 *   none — the Instant profile (html[data-motion="instant"]); wins over
 *          Reduce Motion, because Instant is 0ms everywhere.
 *   fade — prefers-reduced-motion, or the Reduced setting
 *          (html[data-motion="reduced"]): translate, scale and morph become an
 *          opacity crossfade on --dur-fast (120ms).
 *   full — everything else.
 * ALWAYS truthy: read `.kind`, or use isFullMotion().
 */
export function motionAllowed(opts) {
  const env = _env(opts);
  const doc = env && env.document;
  const root = doc && doc.documentElement;
  if (root && root.dataset && root.dataset.motion === 'instant') return MOTION_NONE;
  // 1.9 F3: the Reduced setting ("Fades only") is the in-app twin of Reduce
  // Motion, so it takes the same plan: fades, no travel, no scale.
  if (root && root.dataset && root.dataset.motion === 'reduced') return MOTION_FADE;
  const mm = env && env.matchMedia;
  if (typeof mm === 'function') {
    try {
      if (mm.call(env, '(prefers-reduced-motion: reduce)').matches) return MOTION_FADE;
    } catch (_) { /* treat an unreadable query as "no preference" */ }
  }
  return MOTION_FULL;
}

/** True only for a plan that may translate, scale or morph. */
export function isFullMotion(plan) {
  return !!(plan && plan.kind === 'full');
}

/**
 * A view transition runs for 'full' (route crossfade / morph) and for 'fade'
 * (the Reduce Motion crossfade); only 'none' — or no platform support — skips
 * it. Boolean on purpose: callers (app.js) only ask "wrap this commit?", and
 * withTransition itself reads the plan to decide HOW it moves.
 */
export function transitionsEnabled(opts) {
  return transitionsSupported(opts) && motionAllowed(opts).kind !== 'none';
}

// ── User intent ─────────────────────────────────────────────────────────────

let _intent = null; // { at, target }

/** Stamp a user gesture (dispatch, navigateTo). `target` may be null. */
export function noteUserIntent(target = null, opts) {
  _intent = { at: _now(_env(opts)), target: target || null };
}

/** The live intent, or null once it is older than INTENT_TTL_MS. */
export function peekUserIntent(opts) {
  if (!_intent) return null;
  if (_now(_env(opts)) - _intent.at > INTENT_TTL_MS) { _intent = null; return null; }
  return _intent;
}

/** Consume the intent (one gesture animates one commit). */
export function takeUserIntent(opts) {
  const i = peekUserIntent(opts);
  _intent = null;
  return i;
}

// ── Planning ────────────────────────────────────────────────────────────────

/**
 * detailIdentity(state) → { kind, id } | null — which card-backed detail the
 * state is showing. Streams (release) and posts are separate kinds so a
 * release id can never pair with a post card.
 */
export function detailIdentity(state) {
  if (!state || typeof state !== 'object') return null;
  if (state.route === 'music' && state.musicSection === 'release' && state.currentReleaseId != null) {
    return { kind: 'release', id: String(state.currentReleaseId) };
  }
  // release-18: an Audience tile opens its detail page (the tile morphs into
  // the page head; Back morphs it home).
  if (state.route === 'explore' && state.exploreSeg === 'audience' && state.audienceSection != null) {
    return { kind: 'audience', id: String(state.audienceSection) };
  }
  if (state.route === 'content') {
    if (state.contentSection === 'post' && state.contentPostId != null) {
      return { kind: 'post', id: String(state.contentPostId) };
    }
    const postsView = state.contentView == null || state.contentView === 'posts';
    if (state.contentSection !== 'post' && state.contentSection !== 'comments'
      && postsView && state.contentSel != null) {
      return { kind: 'creative', id: String(state.contentSel) };
    }
  }
  return null;
}

/** screenKey(state) — route + its own section: what "a screen change" means. */
export function screenKey(state) {
  if (!state || !state.route) return '';
  const route = String(state.route);
  const section = state[`${route}Section`];
  return section == null ? route : `${route}:${section}`;
}

/** snapshotIdentity(state) — the three facts planTransition compares. */
export function snapshotIdentity(state) {
  return {
    artistId: state && state.activeArtistId != null ? String(state.activeArtistId) : null,
    screenKey: screenKey(state),
    detail: detailIdentity(state),
  };
}

function _sameDetail(a, b) {
  return !!(a && b && a.kind === b.kind && a.id === b.id);
}

/**
 * planTransition(prev, next, { userIntent }) → plan | null.
 *   - no user gesture            → null (background commits never animate)
 *   - artist changed             → null (an artist switch is instant; nothing
 *                                  from the old artist is ever animated into
 *                                  the new one)
 *   - a new detail opened        → morph forward to it
 *   - a sibling detail picked    → null (instant swap in place)
 *   - the detail closed          → morph back out of it
 *   - the screen changed         → route crossfade
 */
export function planTransition(prev, next, { userIntent = null } = {}) {
  if (!userIntent || !prev || !next) return null;
  if (prev.artistId !== next.artistId) return null;
  const routeChanged = prev.screenKey !== next.screenKey;
  const pd = prev.detail;
  const nd = next.detail;
  // Picking a sibling (another post in the list, another release while one is
  // open) swaps in place, like Mail or Music: crossfading the whole column on
  // every pick read as the app flickering (owner, 2026-10-12).
  if (pd && nd && pd.kind === nd.kind && !routeChanged) return null;
  if (nd && !_sameDetail(pd, nd)) {
    return { kind: 'morph', routeChanged, morph: { kind: nd.kind, id: nd.id, dir: 'forward' } };
  }
  if (!nd && pd) {
    return { kind: 'morph', routeChanged, morph: { kind: pd.kind, id: pd.id, dir: 'back' } };
  }
  if (routeChanged) return { kind: 'route', routeChanged: true };
  return null;
}

// ── Element pairing ─────────────────────────────────────────────────────────

function _inViewport(el, env) {
  try {
    const r = el.getBoundingClientRect();
    const h = (env && env.innerHeight) || Infinity;
    const w = (env && env.innerWidth) || Infinity;
    return r.bottom > 0 && r.right > 0 && r.top < h && r.left < w && (r.width > 0 || r.height > 0);
  } catch (_) {
    return true;
  }
}

function _pick(doc, role, ident, near, env) {
  if (!doc || typeof doc.querySelectorAll !== 'function' || !ident) return null;
  const sel = `[data-vt-${role}="${ident}"]`;
  // The element the user actually touched wins (the same release can be in the
  // rail and in a catalog row at once).
  if (near && near.isConnected !== false && typeof near.closest === 'function') {
    let node = near;
    for (let depth = 0; node && depth < 6; depth += 1) {
      if (typeof node.matches === 'function' && node.matches(sel)) return node;
      if (typeof node.querySelector === 'function') {
        const inner = node.querySelector(sel);
        if (inner) return inner;
      }
      node = node.parentElement;
    }
  }
  const all = Array.from(doc.querySelectorAll(sel));
  if (!all.length) return null;
  return all.find((el) => _inViewport(el, env)) || null;
}

function _name(el, ident, part) {
  try {
    el.style.viewTransitionName = ident;
    el.style.viewTransitionClass = `sa-morph-${part}`;
  } catch (_) { /* style unavailable */ }
}

function _unname(el, ident) {
  try {
    if (el && el.style && el.style.viewTransitionName === ident) {
      el.style.viewTransitionName = '';
      el.style.viewTransitionClass = '';
    }
  } catch (_) { /* detached */ }
}

// ── The transition ──────────────────────────────────────────────────────────

let _active = null; // { gen, vt, named: [[el, ident]], pending }
let _gen = 0;

/** True while a started transition has not yet run its DOM update. */
export function transitionUpdatePending() {
  return !!(_active && _active.pending);
}

/** The running transition's plan kind, or null. */
export function activeTransitionKind() {
  return _active ? _active.kind : null;
}

function _finish(entry, doc) {
  for (const [el, ident] of entry.named) _unname(el, ident);
  entry.named = [];
  entry.pending = false;
  if (_active === entry) {
    _active = null;
    const root = doc && doc.documentElement;
    if (root && root.dataset) {
      delete root.dataset.vt;
      delete root.dataset.vtXfade;
      delete root.dataset.vtMotion;
    }
  }
}

/**
 * withTransition(update, plan, opts) → { transitioned, finished }
 *
 * `update` must be synchronous and idempotent (render the CURRENT state): it
 * can be invoked for a transition that was skipped by a newer one.
 * Never throws for environment reasons; an exception from `update` itself
 * propagates when there is no transition, and is logged when there is one
 * (the transition's update runs inside the platform's callback).
 */
export function withTransition(update, plan = { kind: 'route' }, opts = {}) {
  const env = _env(opts);
  const doc = env && env.document;
  if (typeof update !== 'function') return { transitioned: false, finished: Promise.resolve() };
  const motion = motionAllowed({ env });
  if (!plan || motion.kind === 'none' || !transitionsSupported({ env })) {
    update();
    return { transitioned: false, finished: Promise.resolve() };
  }

  // OVERLAP GUARD — interruptible, never stacked. The running transition is
  // skipped (it jumps to its end state; the platform still runs its update)
  // and its names are stripped before the new pair is chosen, so two
  // transitions can never hold the same name at once.
  if (_active) {
    const prev = _active;
    try { if (prev.vt && typeof prev.vt.skipTransition === 'function') prev.vt.skipTransition(); } catch (_) { /* already done */ }
    _finish(prev, doc);
  }

  const gen = ++_gen;
  // 'crossfade' (2026-09-25 fix round): the whole window crossfades in place
  // over --dur-rm-fade — the Reduce Motion form of a chrome change that would
  // otherwise slide (the sidebar collapse, layout/sidebar-rail.js).
  const kind = plan.kind === 'morph' ? 'morph' : (plan.kind === 'crossfade' ? 'crossfade' : 'route');
  const entry = { gen, kind, vt: null, named: [], pending: true };
  const root = doc.documentElement;
  if (root && root.dataset) {
    if (kind === 'crossfade') {
      // Its own stamp, NOT data-vt: html[data-vt] names <main>, and a named
      // column would be stretched between two widths for the whole fade.
      root.dataset.vtXfade = '';
    } else {
      root.dataset.vt = kind;
    }
    // 'full' | 'fade' — 25-view-transitions.css times the crossfade from it.
    // A route change never translates (DESIGN-1.6 §3.2), so there is no lift.
    root.dataset.vtMotion = motion.kind;
  }

  // SOURCE — named in the OLD DOM, before the platform captures it. Under the
  // Reduce Motion plan nothing is named: the artwork does not travel, the
  // whole column crossfades.
  let morph = kind === 'morph' && motion.kind === 'full' ? plan.morph : null;
  // A forward morph into a detail that is ALREADY on screen (the first card of
  // a list whose detail was showing by default) has nothing to travel: the
  // header would fly in on top of itself. Crossfade instead.
  if (morph && morph.dir !== 'back' && typeof doc.querySelector === 'function') {
    const showing = PARTS.some((part) => {
      const ident = vtIdent(morph.kind, morph.id, part);
      return !!(ident && doc.querySelector(`[data-vt-detail="${ident}"]`));
    });
    if (showing) morph = null;
  }
  const srcRole = morph && morph.dir === 'back' ? 'detail' : 'card';
  const dstRole = srcRole === 'card' ? 'detail' : 'card';
  const near = opts.origin || null;
  const sources = [];
  if (morph) {
    for (const part of PARTS) {
      const ident = vtIdent(morph.kind, morph.id, part);
      const el = _pick(doc, srcRole, ident, near, env);
      if (el) { _name(el, ident, part); sources.push([el, ident, part]); entry.named.push([el, ident]); }
    }
  }

  // A morph with nothing to travel (no card/header pair on screen) and no
  // screen change would only fade the whole column out and back in, which
  // reads as the app reloading on a click (owner, 2026-10-12). Swap instantly.
  const idle = kind === 'morph' && motion.kind === 'full' && !sources.length && !plan.routeChanged;

  const run = () => {
    // A crossfade's update is someone else's commit (the sidebar's), which
    // calls app.js render() inside it; app.js folds commits into a PENDING
    // transition update and would drop that render. So a crossfade is never a
    // folding target: it reads as not pending while its update runs.
    if (kind === 'crossfade') entry.pending = false;
    try {
      update();
    } finally {
      entry.pending = false;
    }
    if (gen !== _gen || !morph) return;
    // DESTINATION — named in the NEW DOM. A source node that survived the
    // update (its host diffed clean) loses its name first: one name, one node.
    for (const [el, ident, part] of sources) {
      if (el.isConnected) _unname(el, ident);
      const dest = _pick(doc, dstRole, ident, null, env);
      if (dest) { _name(dest, ident, part); entry.named.push([dest, ident]); }
    }
  };

  let vt = null;
  if (!idle) {
    try {
      vt = doc.startViewTransition(run);
    } catch (_) {
      vt = null;
    }
  }
  if (!vt) {
    // The platform refused synchronously — plain update, nothing animated.
    if (entry.pending) run();
    _finish(entry, doc);
    return { transitioned: false, finished: Promise.resolve() };
  }
  entry.vt = vt;
  _active = entry;
  const swallow = () => {};
  if (vt.ready && typeof vt.ready.catch === 'function') vt.ready.catch(swallow);
  if (vt.updateCallbackDone && typeof vt.updateCallbackDone.catch === 'function') {
    vt.updateCallbackDone.catch((error) => {
      entry.pending = false;
      if (error && error.name !== 'AbortError') console.error('[view-transitions] update failed', error);
    });
  }
  const finished = (vt.finished && typeof vt.finished.then === 'function')
    ? vt.finished.then(() => _finish(entry, doc), () => _finish(entry, doc))
    : Promise.resolve(_finish(entry, doc));
  return { transitioned: true, finished };
}

/** Test seam — module state is process-wide, exactly like the render cache. */
export function _resetViewTransitionsForTests() {
  _active = null;
  _gen = 0;
  _intent = null;
}
