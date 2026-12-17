// components/ambient.js — the ambient substrate `#ambient` (DESIGN-1.6 §2.3).
// CSS: styles/97-backdrop.css §A.
//
// What it is: a STATIC wash of two colour wells behind everything. The window
// (the content column, opaque --sf-base) hides it except under the sidebar and
// in the toolbar band, so the only glass that shows colour is chrome glass.
// It replaces the animated #field (retired in 1.6): there is no loop, no
// parallax and no keyframe here. The single animation is a crossfade when the
// SUBJECT changes (org → artist → release), glide 750ms, opacity only.
//
// Sources (§2.3 source precedence):
//   · default, and the only source until G-AMB lands: the ORG wells that
//     components/backdrop.js resolves (--bd-h1/--bd-c1, --bd-h2/--bd-c2 on
//     <html>) — used on every screen;
//   · after G-AMB: a caller hands setAmbientSubject() the release's cover wells
//     on its release page, or the artist's stored identity pair on artist
//     screens. coverWellsBridge() feature-detects the IPC; absent, callers stay
//     on org wells.
//
// Hue hygiene is applied here, in one pure resolver (resolveAmbientWells), so
// every source goes through the same rules:
//   · Dusk and Midnight: a well with hue 60–115° (olive) is replaced by the next
//     candidate at least 45° from the other well, or capped at chroma .04;
//   · any well within ±20° of the --good / --bad / --warn hue is capped at .06;
//   · the higher-chroma non-olive well becomes h1.
// The ambient never encodes data: nothing here reads a metric, a delta or a
// signal state — only hues.
//
// Hard off (CSS): print, html[data-export], html[data-present], Increase
// Contrast (media query and html[data-ic]) and forced colours.
//
// Leaf module: imports nothing. initAmbient() is the single, idempotent entry
// point; importing this module has no side effects.

export const AMBIENT_ID = 'ambient';
const LAYER_CLASS = 'amb-layer';

/* Hygiene constants (§2.3). Hues in degrees, chroma in OKLCH units. */
export const OLIVE_HUE_MIN = 60;
export const OLIVE_HUE_MAX = 115;
export const OLIVE_CHROMA_CAP = 0.04;
export const SIGNAL_BAND_DEG = 20;
export const SIGNAL_CHROMA_CAP = 0.06;
export const MIN_WELL_SEPARATION = 45;
/* The signal hues as authored in 00-base.css (--good 163, --warn 74,
   --bad 25–27). Used only when the live tokens cannot be parsed. */
export const SIGNAL_HUES_FALLBACK = Object.freeze({ good: 163, warn: 74, bad: 25 });

/* Crossfade timings (§2.3, §3.4). The CSS reads the duration from the motion
   tokens; these mirror them for the JS that times the layer swap. */
export const CROSSFADE_MS = 750;
export const CROSSFADE_REDUCED_MS = 300;

const hasDom = () => typeof document !== 'undefined' && !!document.documentElement && !!document.body;
const norm = (h) => ((Number(h) % 360) + 360) % 360;

export function hueDistance(a, b) {
  const d = Math.abs(norm(a) - norm(b)) % 360;
  return d > 180 ? 360 - d : d;
}

export function isOliveHue(h) {
  const n = norm(h);
  return n >= OLIVE_HUE_MIN && n <= OLIVE_HUE_MAX;
}

function cleanWell(w) {
  if (!w) return null;
  const h = Number(w.h);
  const c = Number(w.c);
  if (!Number.isFinite(h) || !Number.isFinite(c)) return null;
  return { h: norm(h), c: Math.max(0, c) };
}

/**
 * The hue-hygiene resolver. Pure and total.
 *
 * @param {Array<{h:number,c:number}>} candidates  wells in preference order
 *   (well 1, well 2, then any further bins the source has, e.g. a cover's
 *   remaining hue bins). Unparseable entries are skipped.
 * @param {{dark?:boolean, signalHues?:{good?:number,warn?:number,bad?:number}}} opts
 * @returns {null | {h1:number,c1:number,h2:number,c2:number,notes:string[]}}
 *   null when there is nothing usable (the caller keeps what CSS resolved).
 */
export function resolveAmbientWells(candidates, opts) {
  const o = opts || {};
  const dark = !!o.dark;
  const list = (Array.isArray(candidates) ? candidates : []).map(cleanWell).filter(Boolean);
  if (!list.length) return null;
  const notes = [];

  // Two wells; a one-well source repeats its well (one material, no invented hue).
  let a = list[0];
  let b = list[1] || list[0];
  const rest = list.slice(2);

  if (dark) {
    const fix = (w, other, slot) => {
      if (!isOliveHue(w.h)) return w;
      const alt = rest.find((r) => !isOliveHue(r.h) && hueDistance(r.h, other.h) >= MIN_WELL_SEPARATION);
      if (alt) {
        rest.splice(rest.indexOf(alt), 1);
        notes.push(`olive ${slot} replaced`);
        return alt;
      }
      notes.push(`olive ${slot} capped`);
      return { h: w.h, c: Math.min(w.c, OLIVE_CHROMA_CAP) };
    };
    a = fix(a, b, 'well 1');
    b = fix(b, a, 'well 2');
  }

  const sig = { ...SIGNAL_HUES_FALLBACK, ...(o.signalHues || {}) };
  const signalList = [sig.good, sig.warn, sig.bad].filter((h) => Number.isFinite(Number(h)));
  const capSignal = (w, slot) => {
    if (signalList.some((s) => hueDistance(w.h, s) <= SIGNAL_BAND_DEG) && w.c > SIGNAL_CHROMA_CAP) {
      notes.push(`${slot} near a signal hue`);
      return { h: w.h, c: SIGNAL_CHROMA_CAP };
    }
    return w;
  };
  a = capSignal(a, 'well 1');
  b = capSignal(b, 'well 2');

  // The higher-chroma, non-olive well is h1 (the dominant material).
  const rank = (w) => (isOliveHue(w.h) ? -1 : 0) * 10 + w.c;
  if (rank(b) > rank(a)) {
    const t = a;
    a = b;
    b = t;
  }
  return {
    h1: +a.h.toFixed(1),
    c1: +a.c.toFixed(4),
    h2: +b.h.toFixed(1),
    c2: +b.c.toFixed(4),
    notes,
  };
}

/* ── Live inputs ─────────────────────────────────────────────────────────── */

function rootVar(name) {
  if (!hasDom() || typeof getComputedStyle !== 'function') return NaN;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name);
  return raw ? parseFloat(String(raw).trim()) : NaN;
}

/* The hue of an `oklch(L C H)` token, or NaN. */
export function hueOfOklch(value) {
  const m = /oklch\(\s*[\d.]+%?\s+[\d.]+\s+(-?[\d.]+)/i.exec(String(value || ''));
  return m ? norm(parseFloat(m[1])) : NaN;
}

function liveSignalHues() {
  const out = {};
  if (!hasDom() || typeof getComputedStyle !== 'function') return out;
  const cs = getComputedStyle(document.documentElement);
  for (const k of ['good', 'warn', 'bad']) {
    const h = hueOfOklch(cs.getPropertyValue('--' + k));
    if (Number.isFinite(h)) out[k] = h;
  }
  return out;
}

/* The org wells as backdrop.js resolved them (read, never written). */
export function orgWells() {
  const out = [];
  for (let i = 1; i <= 4; i++) {
    const h = rootVar('--bd-h' + i);
    const c = rootVar('--bd-c' + i);
    if (Number.isFinite(h) && Number.isFinite(c)) out.push({ h, c });
  }
  return out;
}

const isDarkMode = () => hasDom() && document.documentElement.getAttribute('data-mode') === 'dark';

function reducedMotion() {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (_) {
    return false;
  }
}

/* ── G-AMB bridge (feature-detected) ───────────────────────────────────────
   Unit 1.9's `cover:wells` channel: `window.api.cover.wells(releaseId)` →
   { ok, releaseId, key, wells: [{h,c,share}] | null, candidates: [...],
   reason }. Keyed by RELEASE id (never a cover key). The bridge unwraps the
   envelope into the resolver's preference-ordered list: with two wells, the
   whole candidate list (the two wells first, then the cover's further hue
   bins — what hue hygiene replaces an olive well from); with one well, that
   well. Anything else (no artwork, not cached yet, undecodable, no colour, a
   refusal) is null, and the caller stays on org wells. Absent channel → the
   bridge itself is null (the declined-gate fallback). 2026-09-25 optimize-16
   w1d integration: the first cut expected a bare array and also probed a
   `media.coverWells` preload never had. */
export function coverWellsBridge() {
  if (typeof window === 'undefined' || !window.api) return null;
  const api = window.api;
  if (!api.cover || typeof api.cover.wells !== 'function') return null;
  return async (releaseId) => {
    const r = await api.cover.wells(releaseId);
    if (!r || r.ok !== true || !Array.isArray(r.wells) || !r.wells.length) return null;
    return r.wells.length >= 2 && Array.isArray(r.candidates) && r.candidates.length ? r.candidates : r.wells;
  };
}

/* ── Source precedence by ROUTE (§2.3) ─────────────────────────────────────
   (1) the release page → that release's cover wells;
   (2) an artist-scoped screen → the artist's stable identity pair;
   (3) org screens (Roster — every artist —, Settings, Connections, first run,
       the Journal) → org wells.
   Pure: reads only the fields it is handed. */
export const ORG_AMBIENT_ROUTES = Object.freeze(['roster', 'settings', 'connections', 'onboarding', 'signin', 'journal', 'data', 'admin']);

export function ambientSubjectFor({ route = null, musicSection = null, currentReleaseId = null, activeArtistId = null } = {}) {
  if (route === 'music' && musicSection === 'release' && currentReleaseId) {
    return { kind: 'release', key: 'release:' + String(currentReleaseId), releaseId: String(currentReleaseId) };
  }
  if (!route || ORG_AMBIENT_ROUTES.includes(route) || !activeArtistId) return { kind: 'org', key: 'org' };
  return { kind: 'artist', key: 'artist:' + String(activeArtistId), artistId: String(activeArtistId) };
}

/* ── The artist's STABLE identity pair (§2.3 (2)) ──────────────────────────
   Chosen ONCE per artist from the "latest released and measurable" release
   (adapters/_shared/release-resolver.js resolveLatestMeasurableRelease — the
   caller runs it; this module only shapes its input and stores its answer)
   and then kept: it is not re-derived on the next visit, so an artist's
   colour never drifts on its own. Stored per Mac (a convenience, never shared)
   until Roster › Edit owns the choice. A stored `releaseId: null` means "no
   measurable release" (Delia Marsh today: every release predates its
   captures) and keeps that artist on org wells without re-reading. */
export const IDENTITY_KEY = 'sa_amb_identity';
export const IDENTITY_CANDIDATE_CAP = 4;
const TWIN_RE = /\s-\s(single|ep)$/i;

/**
 * identityCandidates(releases, asOfDay) → up to IDENTITY_CANDIDATE_CAP release
 * rows worth checking, newest first: released on or before `asOfDay`, with
 * artwork, not an Apple "- Single"/"- EP" twin (the resolver folds those), not
 * a manual group parent. Pure.
 */
export function identityCandidates(releases, asOfDay) {
  const day = typeof asOfDay === 'string' ? asOfDay.slice(0, 10) : null;
  return (Array.isArray(releases) ? releases : [])
    .filter((r) => r && r.id != null && r.artworkUrl && typeof r.releaseDate === 'string'
      && !r.isGroup && !TWIN_RE.test(String(r.title || ''))
      && (!day || r.releaseDate.slice(0, 10) <= day))
    .sort((a, b) => (a.releaseDate < b.releaseDate ? 1 : a.releaseDate > b.releaseDate ? -1 : 0))
    .slice(0, IDENTITY_CANDIDATE_CAP);
}

/**
 * captureSpan(history) → { earliestCaptureDate, latestCaptureDate } from a
 * release's measured history rows ({ week, measured }), or nulls. A week row
 * is labelled by its END day, so the earliest date is a conservative (late)
 * bound on the first capture: it can only make a release LESS measurable,
 * never invent one. Pure.
 */
export function captureSpan(history) {
  const weeks = (Array.isArray(history) ? history : [])
    .filter((h) => h && h.measured !== false && typeof h.week === 'string')
    .map((h) => h.week.slice(0, 10))
    .sort();
  return { earliestCaptureDate: weeks[0] || null, latestCaptureDate: weeks[weeks.length - 1] || null };
}

function _identityStore() {
  try {
    const raw = globalThis.localStorage && globalThis.localStorage.getItem(IDENTITY_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? v : {};
  } catch (_) {
    return {};
  }
}

/** The stored identity for one artist: { releaseId|null, wells|null, at } or undefined (never chosen). */
export function loadIdentityPair(artistId) {
  if (artistId == null) return undefined;
  const rec = _identityStore()[String(artistId)];
  if (!rec || typeof rec !== 'object') return undefined;
  const wells = Array.isArray(rec.wells) ? rec.wells.map(cleanWell).filter(Boolean) : null;
  return { releaseId: rec.releaseId == null ? null : String(rec.releaseId), wells: wells && wells.length ? wells : null, at: rec.at || null };
}

export function saveIdentityPair(artistId, rec) {
  if (artistId == null) return;
  try {
    const all = _identityStore();
    all[String(artistId)] = {
      releaseId: rec && rec.releaseId != null ? String(rec.releaseId) : null,
      wells: rec && Array.isArray(rec.wells) ? rec.wells.map(cleanWell).filter(Boolean) : null,
      at: rec && rec.at ? String(rec.at) : null,
    };
    if (globalThis.localStorage) globalThis.localStorage.setItem(IDENTITY_KEY, JSON.stringify(all));
  } catch (_) { /* a per-Mac convenience; the ambient still paints org wells */ }
}

/* ── DOM ─────────────────────────────────────────────────────────────────── */

let booted = false;
let subject = { kind: 'org', key: 'org', wells: null };
let active = 0;
let swapTimer = null;

/* The host is the shell's (<div id="ambient" aria-hidden="true">, first child
   of <body>). If the shell has not rendered it, one is created in the same
   place so the substrate never depends on boot order. */
export function mountAmbient() {
  if (!hasDom()) return null;
  let host = document.getElementById(AMBIENT_ID);
  if (!host) {
    host = document.createElement('div');
    host.id = AMBIENT_ID;
    host.setAttribute('aria-hidden', 'true');
    document.body.insertBefore(host, document.body.firstChild);
  }
  if (!host.getAttribute('aria-hidden')) host.setAttribute('aria-hidden', 'true');
  const layers = host.querySelectorAll(':scope > .' + LAYER_CLASS);
  if (layers.length !== 2) {
    host.textContent = '';
    for (let i = 0; i < 2; i++) {
      const l = document.createElement('div');
      l.className = LAYER_CLASS;
      if (i === 0) l.setAttribute('data-on', '');
      host.appendChild(l);
    }
    active = 0;
  }
  return host;
}

function layerAt(i) {
  const host = document.getElementById(AMBIENT_ID);
  return host ? host.querySelectorAll(':scope > .' + LAYER_CLASS)[i] || null : null;
}

function paint(layer, w) {
  if (!layer) return;
  const S = layer.style;
  if (!w) {
    // Nothing resolvable: fall back to the stylesheet's org defaults.
    for (const p of ['--amb-h1', '--amb-c1-src', '--amb-h2', '--amb-c2-src']) S.removeProperty(p);
    return;
  }
  S.setProperty('--amb-h1', String(w.h1));
  S.setProperty('--amb-c1-src', String(w.c1));
  S.setProperty('--amb-h2', String(w.h2));
  S.setProperty('--amb-c2-src', String(w.c2));
}

/* The live subject's dominant hue, mirrored on <html> for chrome that must
   tint toward the ambient without seeing it (the Reduce Transparency sidebar,
   96-glass.css §2 ·5). */
function mirrorChromeHue(w) {
  if (!hasDom()) return;
  const S = document.documentElement.style;
  if (w) S.setProperty('--amb-chrome-h', String(w.h1));
  else S.removeProperty('--amb-chrome-h');
}

function resolveFor(sub) {
  const src = sub && Array.isArray(sub.wells) && sub.wells.length ? sub.wells : orgWells();
  return resolveAmbientWells(src, { dark: isDarkMode(), signalHues: liveSignalHues() });
}

/**
 * Repaint the CURRENT subject in place (no crossfade): a light/dark flip, a
 * tone change, or an edit to the org wells. The theme switch crossfades the
 * surfaces on its own; the ambient never animates on a route or theme change.
 */
export function refreshAmbient() {
  if (!hasDom()) return null;
  mountAmbient();
  const w = resolveFor(subject);
  paint(layerAt(active), w);
  mirrorChromeHue(w);
  const host = document.getElementById(AMBIENT_ID);
  if (host) host.setAttribute('data-subject', subject.kind);
  return w;
}

/**
 * Change the subject. Same key → no-op. Otherwise the new wells are painted on
 * the hidden layer and the two layers crossfade (opacity only; 750ms, 300ms
 * under Reduce Motion). A new change during a crossfade simply retargets.
 *
 * @param {{kind:'org'|'artist'|'release', key:string, wells?:Array<{h:number,c:number}>}|null} next
 *   null returns to org wells.
 */
export function setAmbientSubject(next) {
  const n = next && next.key ? { kind: next.kind || 'org', key: String(next.key), wells: next.wells || null }
    : { kind: 'org', key: 'org', wells: null };
  if (n.key === subject.key && n.kind === subject.kind) return false;
  subject = n;
  if (!hasDom()) return true;
  mountAmbient();
  const incoming = active === 0 ? 1 : 0;
  const w = resolveFor(subject);
  paint(layerAt(incoming), w);
  mirrorChromeHue(w);
  const inL = layerAt(incoming);
  const outL = layerAt(active);
  if (inL) inL.setAttribute('data-on', '');
  if (outL) outL.removeAttribute('data-on');
  active = incoming;
  const host = document.getElementById(AMBIENT_ID);
  if (host) host.setAttribute('data-subject', subject.kind);
  if (swapTimer) clearTimeout(swapTimer);
  // Nothing to clean up after the fade: the hidden layer simply rests at 0.
  swapTimer = setTimeout(() => { swapTimer = null; }, reducedMotion() ? CROSSFADE_REDUCED_MS : CROSSFADE_MS);
  return true;
}

export const getAmbientSubject = () => ({ ...subject });

export function initAmbient() {
  if (!hasDom()) return null;
  mountAmbient();
  if (!booted) {
    booted = true;
    // One theme event (theme.js) repaints the wells for the new mode/tone.
    document.addEventListener('sa:theme-changed', () => {
      try { refreshAmbient(); } catch (_) { /* the substrate never breaks the theme */ }
    });
  }
  return refreshAmbient();
}
