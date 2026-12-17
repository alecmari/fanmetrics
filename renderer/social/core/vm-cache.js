// core/vm-cache.js — perf U2: retained view models + one data epoch.
//
// THE PROBLEM. Every sidebar click re-ran the destination screen's whole
// load(): 14 IPC reads for Today, ~23 for Audience/Reports (plus covers), even
// when the user was looking at that exact screen seconds ago and nothing in
// the store had changed since.
//
// THE FIX, IN TWO PARTS.
//
// 1. ONE DATA EPOCH. A counter that moves whenever stored data may have
//    changed: a capture/scrape activity push, a backfill finishing, a team
//    sync edition landing, a team event, and — conservatively — ANY user
//    gesture that is not pure navigation (a click on a data-action outside the
//    read-only allowlist, any form input/change/submit). A view model read at
//    epoch N is provably current while the epoch is still N: nothing that
//    could write has happened since. A TTL caps it anyway (relative-time
//    labels, writes this module cannot see).
//
// 2. A RETAINED-VM STORE. Per (route, artist, persona, section) key, the
//    route's view-model fields as they stood when its load() resolved,
//    stamped with { epoch, readAt }. The router restores them on the way back
//    and skips the load when the entry is fresh; otherwise it restores, marks
//    the route stale, and revalidates in place.
//
// THE ISOLATION RULES (non-negotiable):
//   - every key names the artist; an entry is only ever read back under the
//     exact key it was written with (no fallbacks, no "nearest" match);
//   - secret-bearing fields (pairing codes, invitation tokens, sync state) are
//     never stored — isSecretField() refuses them by name, whatever route
//     wrote them;
//   - memory is capped (LRU by estimated bytes).
//
// Pure apart from installEpochSources(), which only SUBSCRIBES (never sends).

export const VM_FRESH_MS = 90_000;
export const VM_CACHE_MAX_BYTES = 24 * 1024 * 1024;
export const VM_CACHE_MAX_ENTRIES = 24;

// ── the data epoch ──────────────────────────────────────────────────────────
let _epoch = 1;
const _epochListeners = new Set();

export function dataEpoch() { return _epoch; }

// The last few bump reasons (strings only), for the perf harness.
export const epochLog = [];

export function bumpDataEpoch(reason) {
  _epoch += 1;
  epochLog.push(String(reason || ''));
  if (epochLog.length > 20) epochLog.shift();
  for (const fn of _epochListeners) { try { fn(_epoch, reason); } catch (_) { /* a listener never breaks a bump */ } }
  return _epoch;
}

export function onDataEpoch(fn) {
  if (typeof fn !== 'function') return () => {};
  _epochListeners.add(fn);
  return () => _epochListeners.delete(fn);
}

/**
 * isFresh(stamp, { now, ttl }) — a read stamped { epoch, readAt } is fresh
 * while the epoch has not moved and it is younger than the TTL.
 */
export function isFresh(stamp, { now = Date.now(), ttl = VM_FRESH_MS } = {}) {
  if (!stamp || typeof stamp !== 'object') return false;
  if (stamp.epoch !== _epoch) return false;
  const age = now - Number(stamp.readAt);
  return Number.isFinite(age) && age >= 0 && age < ttl;
}

// Pure navigation / chrome gestures that cannot write stored data. Anything
// NOT on this list bumps the epoch when clicked — a false bump only costs one
// revalidation; a missed one would show stale numbers, so the list is short.
export const READ_ONLY_ACTIONS = new Set([
  'route', 'navigate', 'select-artist', 'chrome-wsmenu', 'history-back', 'history-forward',
  'sidebar-toggle', 'skip-to-main', 'notif-menu-toggle', 'account-menu-toggle', 'journal-toggle',
  'questions-open', 'search', 'subbar-select', 'music-subnav-select', 'a-seg', 'dismiss-notice',
  'theme-set',
]);

// Cmd/Ctrl chords that only move around (route digits, history brackets,
// the palette, find, copy, zoom) — every other chord bumps the epoch.
const NAV_CHORD_RE = /^(?:[0-9\[\]kKfFcC=+\-]|Meta|Control|Shift|Alt|Tab|Arrow\w+)$/;

export function actionBumpsEpoch(action) {
  if (!action) return false;
  return !READ_ONLY_ACTIONS.has(String(action));
}

let _sourcesInstalled = false;
/**
 * installEpochSources(win) — subscribe once to every push that can mean "the
 * store changed", plus the document-level gesture guard. Idempotent.
 */
export function installEpochSources(win = (typeof window !== 'undefined' ? window : null)) {
  if (_sourcesInstalled || !win) return false;
  _sourcesInstalled = true;
  const api = win.api || null;
  const sub = (fn, reason) => { try { if (typeof fn === 'function') fn(() => bumpDataEpoch(reason)); } catch (_) { /* absent bridge */ } };
  if (api) {
    if (api.activity) sub(api.activity.onUpdate && api.activity.onUpdate.bind(api.activity), 'activity');
    if (api.importBootstrap) sub(api.importBootstrap.onUpdate && api.importBootstrap.onUpdate.bind(api.importBootstrap), 'import');
    if (api.sync) sub(api.sync.onEditionChanged && api.sync.onEditionChanged.bind(api.sync), 'sync');
    if (api.team) sub(api.team.onEvent && api.team.onEvent.bind(api.team), 'team');
    if (api.capture) sub(api.capture.onStatus && api.capture.onStatus.bind(api.capture), 'capture');
    if (api.comments) sub(api.comments.onProgress && api.comments.onProgress.bind(api.comments), 'comments');
    if (api.creative) sub(api.creative.onProgress && api.creative.onProgress.bind(api.creative), 'creative');
    if (api.storage) sub(api.storage.onHealth && api.storage.onHealth.bind(api.storage), 'storage');
    if (api.nav) sub(api.nav.onMenuCommand && api.nav.onMenuCommand.bind(api.nav), 'menu');
  }
  const doc = win.document;
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('click', (ev) => {
      const t = ev && ev.target;
      const el = t && typeof t.closest === 'function' ? t.closest('[data-action]') : null;
      if (el && actionBumpsEpoch(el.getAttribute('data-action'))) bumpDataEpoch('action');
    }, true);
    // perf U2 r1 (critic U2-C3a): two keyboard paths reach app.js's
    // dispatch() with NO click event — Enter/Space on a focused
    // [role=button][data-action] (D-38) and the global shortcuts. Mirror them
    // here: a keyboard activation of a non-read-only action, and any
    // Cmd/Ctrl chord that is not plain navigation, moves the epoch. A false
    // bump costs one revalidation; a missed one would show stale numbers.
    doc.addEventListener('keydown', (ev) => {
      if (!ev) return;
      const key = String(ev.key || '');
      if (key === 'Enter' || key === ' ') {
        const t = (doc.activeElement && doc.activeElement !== doc.body) ? doc.activeElement : ev.target;
        const el = t && typeof t.closest === 'function' ? t.closest('[data-action]') : null;
        if (el && actionBumpsEpoch(el.getAttribute('data-action'))) bumpDataEpoch('key');
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && !NAV_CHORD_RE.test(key)) bumpDataEpoch('chord');
    }, true);
    const edit = () => bumpDataEpoch('edit');
    doc.addEventListener('change', edit, true);
    doc.addEventListener('submit', edit, true);
    doc.addEventListener('input', edit, true);
  }
  return true;
}

// A stable id per bridge object, so a memo never answers one bridge (a test's
// fake, a reloaded preload) with another bridge's result.
const _bridgeIds = new WeakMap();
let _bridgeSeq = 0;
export function bridgeKey(obj) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return 'b0';
  let id = _bridgeIds.get(obj);
  if (!id) { _bridgeSeq += 1; id = `b${_bridgeSeq}`; _bridgeIds.set(obj, id); }
  return id;
}

// ── memo: single-flight + epoch/TTL freshness, per key ─────────────────────
/**
 * createMemo({ ttl, minGap }) → { get(key, fn), peek(key), clear() }.
 * get() shares one in-flight promise per key, and answers from the last
 * successful result while it is fresh (same epoch, younger than ttl) — or,
 * when `minGap` is set, while it is younger than minGap regardless of TTL but
 * still only within the same epoch. A rejected/failed read is never cached.
 * `accept(result)` decides what counts as a success worth keeping.
 */
export function createMemo({ ttl = VM_FRESH_MS, accept = (r) => r != null, now = () => Date.now() } = {}) {
  const done = new Map(); // key → { value, epoch, readAt }
  const flight = new Map(); // key → { promise, epoch }
  return {
    get(key, fn) {
      if (!retentionEnabled()) return Promise.resolve().then(fn);
      const k = String(key);
      const hit = done.get(k);
      if (hit && isFresh(hit, { now: now(), ttl })) return Promise.resolve(hit.value);
      const f = flight.get(k);
      if (f && f.epoch === _epoch) return f.promise;
      const epoch = _epoch;
      const startedAt = now();
      const p = Promise.resolve().then(fn).then((value) => {
        if (flight.get(k) && flight.get(k).promise === p) flight.delete(k);
        if (accept(value)) done.set(k, { value, epoch, readAt: startedAt });
        return value;
      }, (err) => {
        if (flight.get(k) && flight.get(k).promise === p) flight.delete(k);
        throw err;
      });
      flight.set(k, { promise: p, epoch });
      return p;
    },
    peek(key) { const h = done.get(String(key)); return h ? h.value : undefined; },
    /**
     * peekFresh(key) → the kept value while get() would answer it without a
     * read (same epoch, inside the TTL), else undefined. Lets a caller use a
     * hit SYNCHRONOUSLY — folding it into the paint it is already making —
     * instead of a microtask later through a second, separate render.
     */
    peekFresh(key) {
      if (!retentionEnabled()) return undefined;
      const h = done.get(String(key));
      return h && isFresh(h, { now: now(), ttl }) ? h.value : undefined;
    },
    clear() { done.clear(); flight.clear(); },
    get size() { return done.size; },
  };
}

// ── the retained-VM store ───────────────────────────────────────────────────
// Field names that may carry a bearer secret or live sync/pairing state. Never
// stored, whatever route wrote them.
const SECRET_RE = /(team|pair|cloud|token|secret|invite|passw|credential|sync|modal|oauth|apikey|api_key)/i;
// Shell-level fields a screen load may touch but that are not the screen's VM.
const SHELL_FIELDS = new Set([
  'route', 'activeArtistId', 'workspace', 'artists', 'loading', 'routeLoading', 'routeRead',
  'notice', 'retiredNotice', 'personaOptions', 'selectedPersonaId', 'collectRole', 'statusRed',
  'activity', 'scrapeSteps', 'scrapeTiming', 'routeHistory', 'drillStack', 'lens', 'palette',
  'organization', 'org', 'creativeModel', 'storageHealthWarning', 'askCache', '_render',
  'editionRole', 'editionSync', 'syncSafety', 'coachMarksSeen', 'creativeByPostId', 'routeStale', 'mediaCache',
]);

// Navigation identity: the fields core/route-cache.js routeCacheKey() already
// folds into the KEY for the route they belong to. Excluded from the inputs
// fingerprint so another route's identity moving (e.g. exploreSeg when the
// user visits Reports) never invalidates this route's entry; the key covers
// them where they matter.
const NAV_IDENTITY = /^(exploreSeg|exploreFamily|contentView|contentPostId|currentReleaseId|[a-z]+Section)$/;

export function isSecretField(name) { return SECRET_RE.test(String(name || '')); }

/** isCacheableField(name, value) — a non-secret, non-shell, object-valued VM field. */
export function isCacheableField(name, value) {
  if (!name || typeof name !== 'string') return false;
  if (SHELL_FIELDS.has(name) || isSecretField(name)) return false;
  return value !== null && typeof value === 'object';
}

/** isScalarOutputField(name, value) — a non-secret, non-shell scalar a load wrote. */
export function isScalarOutputField(name, value) {
  if (!name || typeof name !== 'string' || name.charAt(0) === '_') return false;
  if (SHELL_FIELDS.has(name) || isSecretField(name)) return false;
  const t = typeof value;
  return value === null || t === 'string' || t === 'number' || t === 'boolean';
}

// ── load inputs ─────────────────────────────────────────────────────────────
// A retained VM is only valid for the UI state it was computed under: filters,
// sorts, ranges, toggles. Those live on `state` as scalars or small objects,
// and an artist switch resets them (resetScopedViewState) WITHOUT a gesture
// that bumps the epoch. So each entry carries a fingerprint of every small,
// non-shell, non-secret field as it stood when its load STARTED (minus the
// fields that load itself wrote), and a restore requires the same fingerprint
// now. A false mismatch only costs one ordinary load.
const INPUT_MAX_BYTES = 4096;

export function inputFingerprint(st, exclude = null) {
  const out = {};
  if (!st || typeof st !== 'object') return out;
  for (const k of Object.keys(st)) {
    if (k.charAt(0) === '_' || SHELL_FIELDS.has(k) || isSecretField(k) || NAV_IDENTITY.test(k)) continue;
    if (exclude && exclude.has(k)) continue;
    const v = st[k];
    const t = typeof v;
    // null and absent are the same input (the nav clear block nulls fields
    // that were never set).
    if (v === null || t === 'function' || t === 'undefined' || t === 'symbol') continue;
    if (t !== 'object') { out[k] = t === 'string' ? `s:${v}` : `${t}:${String(v)}`; continue; }
    if (v instanceof Set || v instanceof Map) continue;
    if (estimateBytes(v, 400) > INPUT_MAX_BYTES) continue; // a VM, not an input
    try { out[k] = `j:${JSON.stringify(v)}`; } catch (_) { /* cyclic: not an input */ }
  }
  return out;
}

/**
 * inputsMismatch(saved, now, ignore) → the differing field names ([] = same).
 * `ignore` — field names known to be some screen's OUTPUT (written by a load),
 * which are never inputs: another route's VM moving must not invalidate this one.
 */
export function inputsMismatch(saved, now, ignore = null) {
  if (!saved || !now) return ['<none>'];
  const diff = [];
  for (const k of Object.keys(saved)) if (!(ignore && ignore.has(k)) && saved[k] !== now[k]) diff.push(k);
  for (const k of Object.keys(now)) if (!(ignore && ignore.has(k)) && !(k in saved)) diff.push(k);
  return diff;
}

/**
 * retentionEnabled(win) — the kill switch (and the A/B lever the perf harness
 * uses): localStorage 'sa.perf.vmcache' = 'off' turns retention and the memos
 * off. Unreadable storage = on.
 */
export function retentionEnabled(win = (typeof window !== 'undefined' ? window : null)) {
  try { return !(win && win.localStorage && win.localStorage.getItem('sa.perf.vmcache') === 'off'); } catch (_) { return true; }
}

/**
 * vmKey({ route, artistId, persona, section }) → string | null. Null (never
 * cache) when there is no artist or no route.
 */
export function vmKey({ route, artistId, persona = null, section = null } = {}) {
  if (!route || artistId == null || artistId === '') return null;
  const s = (v) => (v == null ? '' : String(v));
  return JSON.stringify([s(route), s(artistId), s(persona), s(section)]);
}

// Rough retained size of a value graph (strings ×2 bytes, numbers 8), with a
// visit cap so a pathological graph can never stall a navigation.
export function estimateBytes(value, cap = 200_000) {
  let bytes = 0; let visits = 0;
  const seen = new Set();
  const stack = [value];
  while (stack.length && visits < cap) {
    const v = stack.pop(); visits += 1;
    if (v == null) { bytes += 8; continue; }
    const t = typeof v;
    if (t === 'string') { bytes += 2 * v.length + 16; continue; }
    if (t !== 'object') { bytes += 8; continue; }
    if (seen.has(v)) continue;
    seen.add(v);
    if (Array.isArray(v)) { bytes += 16 + 8 * v.length; for (const x of v) stack.push(x); continue; }
    if (v instanceof Map) { bytes += 32; for (const [k, x] of v) { stack.push(k); stack.push(x); } continue; }
    if (v instanceof Set) { bytes += 32; for (const x of v) stack.push(x); continue; }
    for (const k of Object.keys(v)) { bytes += 2 * k.length + 16; stack.push(v[k]); }
  }
  if (stack.length) bytes += stack.length * 64; // capped: count the rest coarsely
  return bytes;
}

// Per-value size memo (object identity). A retained VM's field objects are
// replaced, never mutated, when their data changes, so re-putting an entry on
// leave (the late-write fold) re-measures only the fields that actually moved
// instead of walking every retained graph again in the click task.
const _sizeMemo = new WeakMap();
function _sizeOf(value) {
  if (value === null || typeof value !== 'object') return estimateBytes(value);
  let n = _sizeMemo.get(value);
  if (n === undefined) { n = estimateBytes(value); _sizeMemo.set(value, n); }
  return n;
}

/** createVmCache({ maxBytes, maxEntries }) — LRU of { fields, epoch, readAt, artistId, bytes }. */
export function createVmCache({ maxBytes = VM_CACHE_MAX_BYTES, maxEntries = VM_CACHE_MAX_ENTRIES } = {}) {
  const map = new Map(); // key → entry; insertion order = recency
  let total = 0;
  const drop = (k) => { const e = map.get(k); if (e) { total -= e.bytes; map.delete(k); } };
  return {
    /**
     * put(key, artistId, fields, stamp, { primitives, inputs }) — stores only
     * cacheable fields (object-valued; plus scalar outputs when `primitives`).
     * `inputs` (an inputFingerprint) rides along for the restore-time check.
     */
    put(key, artistId, fields, stamp, { primitives = false, inputs = null } = {}) {
      if (!key || artistId == null || !fields || typeof fields !== 'object') return false;
      const kept = {};
      let n = 0;
      for (const [name, value] of Object.entries(fields)) {
        if (isCacheableField(name, value) || (primitives && isScalarOutputField(name, value))) { kept[name] = value; n += 1; }
      }
      if (!n) return false;
      let bytes = 64;
      for (const [name, value] of Object.entries(kept)) bytes += 2 * name.length + 16 + _sizeOf(value);
      if (bytes > maxBytes) return false;
      drop(key);
      map.set(key, {
        artistId: String(artistId), fields: kept, bytes, inputs,
        epoch: stamp && stamp.epoch != null ? stamp.epoch : _epoch,
        readAt: stamp && stamp.readAt != null ? stamp.readAt : Date.now(),
      });
      total += bytes;
      while (map.size > maxEntries || total > maxBytes) drop(map.keys().next().value);
      return true;
    },
    /** get(key, artistId) → entry | null. Refuses a key whose artist differs. */
    get(key, artistId) {
      if (!key || artistId == null) return null;
      const e = map.get(key);
      if (!e || e.artistId !== String(artistId)) return null;
      map.delete(key); map.set(key, e);
      return e;
    },
    delete(key) { drop(key); },
    clear() { map.clear(); total = 0; },
    get size() { return map.size; },
    get bytes() { return total; },
    keys() { return Array.from(map.keys()); },
  };
}

export const vmCache = createVmCache();

/** Test seam: reset the epoch and listeners. */
export function _resetVmCacheForTests() {
  _epoch = 1; _epochListeners.clear(); vmCache.clear(); _sourcesInstalled = false;
  epochLog.length = 0;
}
