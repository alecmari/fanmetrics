'use strict';

// PLAN-TEAM-SYNC U7: the TEAM CAPTURE LOCK seam for the capture window.
//
// Pure module (no Electron import). capture-host.js reads the configuration
// held here and calls the helpers below; nothing in this file opens a window,
// observes a page or talks to the network.
//
//   - FLAG       default OFF. On only when SA_TEAM_CAPTURE=1 AND SA_TEAM_CAPTURE's
//                prerequisite SA_SERVICE_EDITIONS=1, or (no env) the persisted
//                switch settings.teamCapture (teamCaptureFlags; the same switch
//                U8's team-capture-handlers reads, owner gate G5) or a caller
//                passes configureTeamCapture({ enabled: true }), AND a lease
//                manager (electron/team/capture-lease.js, U5) is configured.
//                Off = the capture window behaves exactly as it did before U7.
//   - SCOPE      for-Artists STREAMING captures only (spotify, apple, amazon,
//                pandora). The lock is per SERVICE (shared portal login), never
//                per artist. Pitching captures never take a lease.
//   - PUBLISH    U6's service publisher is INJECTED (servicePublisher.publishNow
//                (partition, lease), PLAN §5.3) so this unit does not depend on
//                U6 landing first; tests pass a fake.
//   - QUIT       the lease manager's attachQuitRelease (U5) is driven through a
//                small app adapter so main.js's own before-quit chain awaits the
//                release instead of a second handler re-quitting the app early.
//
// Building the real manager needs the edition relay and the signed-in context,
// whose token supplier must come from THE shared cloud session (ipc-handlers,
// R7: a second session would rotate the refresh token twice). So main.js only
// calls installTeamCapture({ powerSaveBlocker, ... }) at boot, and the code that
// owns the shared session calls connectLeaseRelay({ relay, getContext }) once;
// that builds the U5 manager, hands it to capture-host and to U8's status
// handlers (setTeamCaptureLeaseManager).

const teamFlags = require('../v2/sync/team-flags');
const { FLAG_ENV, SERVICE_FLAG_ENV } = teamFlags;

/**
 * The two team-sync switches and how they relate (PLAN-TEAM-SYNC):
 *   SA_SERVICE_EDITIONS=1  format-2 editions + the service receiver/publisher
 *                          (receive-only on its own: nothing publishes without
 *                          a capture lease).
 *   SA_TEAM_CAPTURE=1      the capture lock, the streaming-capturer lane and the
 *                          wiring that publishes captures. It NEEDS service
 *                          editions (catch-up before a capture, publish after),
 *                          so SA_TEAM_CAPTURE=1 without SA_SERVICE_EDITIONS=1 is
 *                          refused: team capture stays OFF and `inconsistent`
 *                          says why. The reverse (service editions alone) is
 *                          refused the same way (review F3): both or neither.
 *   settings.teamCapture   (release 18) the persisted per-install switch. Fix
 *                          round 3: with no environment, service editions
 *                          (RECEIVE) are always on, and the switch (or the
 *                          recorded team cutover) turns CAPTURE on.
 * → { enabled: CAPTURE, serviceEditions: RECEIVE, inconsistent, reason }
 *   (where it came from: team-flags.teamSyncFlags(env).source)
 */
function teamCaptureFlags(env = process.env) {
  // Release 18: one resolver for both flags (electron/v2/sync/team-flags.js).
  // The environment wins when it sets either variable; otherwise RECEIVE is on
  // and the persisted per-install switch settings.teamCapture (or the recorded
  // team cutover) turns CAPTURE on. Resolved
  // at call time, so a packaged app opened from Finder or at login (no env)
  // still honours the setting.
  const f = teamFlags.teamSyncFlags(env);
  return { enabled: f.enabled, serviceEditions: f.serviceEditions, inconsistent: f.inconsistent, reason: f.reason };
}

const STREAMING_SERVICES = Object.freeze(['spotify', 'apple', 'amazon', 'pandora']);
// Owner ruling 2026-10-19: curator pitching is team work. Every pitching
// portal capture (and every manual pitch write) holds the ONE 'pitches' lease
// and publishes the per-artist 'pitches' partition (edition-tables (c)).
const PITCH_SERVICE = 'pitches';
const PITCH_PORTALS = Object.freeze(['groover', 'submithub', 'dailyplaylists']);

const SERVICE_SHORT = Object.freeze({
  spotify: 'Spotify', apple: 'Apple Music', amazon: 'Amazon Music', pandora: 'Pandora',
  pitches: 'pitching',
});

// `enabled` is a live getter, not a value captured at import: the flag comes
// from teamCaptureFlags() each time (settings read once per process), unless a
// caller pinned it with configureTeamCapture({ enabled }).
let _enabledOverride = null;
const state = {
  get enabled() { return _enabledOverride !== null ? _enabledOverride : teamCaptureFlags().enabled === true; },
  set enabled(v) { _enabledOverride = typeof v === 'boolean' ? v : null; },
  lease: null,
  servicePublisher: null,
  catchUp: null,
  resolveArtistId: null,
  // Review F1 seams (tests): the database the rollback snapshot reads (default
  // the app's v2 db) and the publish retry window (default ~2 min).
  getDb: null,
  publishRetryMs: null,
  // PLAN-TEAM-SYNC §5.3b: owner tools reach the team as ONE bundle (team/bundle-run).
  //   bundle   v2/sync/bundle-publish instance (build, upload, bundle_commit, status)
  //   journal  team/bundle-journal instance (default: userData)
  bundle: null,
  journal: null,
  // Release 18 sync-wire fix round 2: () => true while this Mac is the team's
  // main computer and the team has not cut over yet (edition-sync-service
  // serviceEditions.writerUnleased, wired by team-capture-wiring). Its writes
  // then run unleased, as with the switch off (teamLockApplies).
  unleasedNow: null,
};

// What main.js hands over at boot (installTeamCapture).
const runtime = { installed: false, powerSaveBlocker: null, log: null };

/**
 * Configure (or reconfigure) the team capture lock. Keys left out keep their
 * value. Returns the effective { enabled, hasLease, hasPublisher }.
 *   enabled           boolean  the flag (default from SA_TEAM_CAPTURE=1)
 *   lease             U5 createCaptureLeaseManager(...) instance
 *   servicePublisher  U6 { publishNow(partition, lease) }
 *   catchUp           optional async (partition, lease) => void, run after the
 *                     lease is acquired and before the window opens (§5.3)
 *   resolveArtistId   optional async (accountId) => the server artist uuid the
 *                     lease is taken for (U6 serviceEditions.resolveArtistId);
 *                     null = the artist is not shared with the team yet
 */
function configureTeamCapture(opts = {}) {
  if (opts && typeof opts === 'object') {
    if (typeof opts.enabled === 'boolean') state.enabled = opts.enabled;
    if ('lease' in opts) state.lease = opts.lease || null;
    if ('servicePublisher' in opts) state.servicePublisher = opts.servicePublisher || null;
    if ('catchUp' in opts) state.catchUp = typeof opts.catchUp === 'function' ? opts.catchUp : null;
    if ('resolveArtistId' in opts) state.resolveArtistId = typeof opts.resolveArtistId === 'function' ? opts.resolveArtistId : null;
    if ('getDb' in opts) state.getDb = typeof opts.getDb === 'function' ? opts.getDb : null;
    if ('publishRetryMs' in opts) state.publishRetryMs = Number.isFinite(opts.publishRetryMs) && opts.publishRetryMs >= 0 ? opts.publishRetryMs : null;
    if ('bundle' in opts) state.bundle = opts.bundle && typeof opts.bundle.build === 'function' && typeof opts.bundle.commit === 'function' ? opts.bundle : null;
    if ('journal' in opts) state.journal = opts.journal && typeof opts.journal.read === 'function' ? opts.journal : null;
    if ('unleasedNow' in opts) state.unleasedNow = typeof opts.unleasedNow === 'function' ? opts.unleasedNow : null;
  }
  return { enabled: state.enabled, hasLease: !!state.lease, hasPublisher: !!state.servicePublisher };
}

function teamConfig() { return state; }

/**
 * The lease service a capture or write of `platformKey` holds: the streaming
 * service itself, 'pitches' for a pitching portal (or 'pitches' itself), else
 * null (no team lock).
 */
function leaseServiceFor(platformKey) {
  const k = String(platformKey || '').toLowerCase();
  if (STREAMING_SERVICES.includes(k) || k === PITCH_SERVICE) return k;
  if (PITCH_PORTALS.includes(k)) return PITCH_SERVICE;
  // Every alias the edition registry routes to a service partition
  // (applemusic -> apple, amazonmusic -> amazon): a write of those rows takes
  // that service's lease too (review F5).
  try {
    const keys = require('../v2/sync/edition-tables').SERVICE_PLATFORM_KEYS;
    for (const [svc, list] of Object.entries(keys)) if (list.includes(k)) return svc;
  } catch (_) { /* registry not loadable: the four keys above */ }
  return null;
}

/**
 * True when a capture or write of `platformKey` must hold the service lease.
 * Review F3: with the flags on this holds even while no lease manager is
 * connected (signed out, a start failure): the caller then refuses with a plain
 * reason (leaseRefusalMessage E_LEASE_OFFLINE / signed_out); there is never an
 * unleased service or pitch write.
 */
function teamLockApplies(platformKey) {
  if (!(state.enabled && leaseServiceFor(platformKey))) return false;
  // Fix round 2: the main computer before the team cutover writes unleased
  // (its format-1 base editions carry the rows; every teammate's gate is shut).
  // Fix round 3: never while the cutover is being recorded (holdUnleasedWrites).
  if (!unleased.hold && _unleasedHook()) return false;
  return true;
}

function _unleasedHook() {
  if (typeof state.unleasedNow !== 'function') return false;
  try { return state.unleasedNow() === true; } catch (_) { return false; }
}

// ── Unleased writes in flight (sync-wire fix round 3) ───────────────────────
//
// Whether a write takes a lease is decided once, when it starts. An unleased
// write of the main computer that is still running when the team cutover is
// recorded would land after it: no format-2 base carries it, no service edition
// is published, and its own service receiver puts the seed copy back over it
// (the rows are lost). So every unleased write of a locked service is counted
// while it runs, and the cutover (edition-sync-service cutoverAfterSeed):
//   1. holds new unleased writes (holdUnleasedWrites): teamLockApplies answers
//      true meanwhile; runUnderServiceLease and capture-host wait for the hold
//      to end and then decide again (leased after a cutover, unleased if not);
//   2. waits for the counted ones to finish (whenUnleasedWritesDrain);
//   3. plans again, then records the cutover, then lets the held ones go.
// A seed run refuses to start while any is counted (E_SEED_WRITE_ACTIVE).
const unleased = { inFlight: 0, serial: 0, hold: null, drainWaiters: new Set() };

/** True when a write of `platformKey` runs unleased only because this is the main computer before the cutover. */
function unleasedReason(platformKey) {
  return !!(state.enabled && leaseServiceFor(platformKey)) && _unleasedHook();
}

function _notifyDrain() {
  if (unleased.inFlight > 0) return;
  for (const w of [...unleased.drainWaiters]) { try { w(); } catch (_) { /* ignore */ } }
}

/**
 * Count one unleased write of `platformKey`. -> release() (idempotent), or
 * null when the write is not an unleased one (no lock at all, or it takes the
 * lease). opts.force counts it regardless (an import of a window that was
 * opened unleased).
 */
function beginUnleasedWrite(platformKey, opts = {}) {
  if (!(opts && opts.force === true) && (unleased.hold || !unleasedReason(platformKey))) return null;
  unleased.inFlight += 1;
  unleased.serial += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    unleased.inFlight = Math.max(0, unleased.inFlight - 1);
    _notifyDrain();
  };
}

/**
 * Run `fn` counted as an unleased write when it is one. A synchronous `fn`
 * stays synchronous (its value is returned as is); a promise is counted until
 * it settles.
 */
function runUnleasedWrite(platformKey, fn) {
  const release = beginUnleasedWrite(platformKey);
  if (!release) return fn();
  let v;
  try { v = fn(); } catch (err) { release(); throw err; }
  if (v && typeof v.then === 'function') return Promise.resolve(v).finally(release);
  release();
  return v;
}

function unleasedWritesInFlight() { return unleased.inFlight; }
/** Increases with every counted write (a cutover plans again when it moved). */
function unleasedWriteSerial() { return unleased.serial; }
function unleasedHeld() { return !!unleased.hold; }
/**
 * Sync-wire fix round 4: has this Mac recorded the team cutover (team-flags
 * teamCutoverDone)? An unleased capture window compares it at open and at
 * import, so only a cutover recorded while it was open refuses its import.
 */
function cutoverRecorded() {
  try { return teamFlags.teamCutoverDone() === true; } catch (_) { return false; }
}
/** Resolves when no cutover holds unleased writes (at once when none does). */
function whenUnleasedSettled() { return unleased.hold ? unleased.hold.promise : Promise.resolve(); }

/** Hold new unleased writes. -> release() (idempotent). Holds nest. */
function holdUnleasedWrites() {
  if (!unleased.hold) {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    unleased.hold = { promise, resolve, count: 0 };
  }
  const h = unleased.hold;
  h.count += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    h.count -= 1;
    if (h.count <= 0 && unleased.hold === h) { unleased.hold = null; h.resolve(); }
  };
}

/** -> true once no counted unleased write runs, false after timeoutMs. */
function whenUnleasedWritesDrain(timeoutMs = 120000, timers = null) {
  if (unleased.inFlight === 0) return Promise.resolve(true);
  const st = (timers && timers.setTimeout) || setTimeout;
  const ct = (timers && timers.clearTimeout) || clearTimeout;
  return new Promise((resolve) => {
    let t = null;
    const waiter = () => { unleased.drainWaiters.delete(waiter); if (t) ct(t); resolve(true); };
    unleased.drainWaiters.add(waiter);
    if (Number.isFinite(timeoutMs) && timeoutMs >= 0) {
      t = st(() => { unleased.drainWaiters.delete(waiter); resolve(unleased.inFlight === 0); }, timeoutMs);
      if (t && typeof t.unref === 'function') t.unref();
    }
  });
}

function serviceShortLabel(service) { return SERVICE_SHORT[service] || String(service || 'this service'); }

/** PLAN §1.2 partition key, from U1's registry when present. */
function servicePartition(accountId, service) {
  try {
    const reg = require('../v2/sync/edition-tables');
    if (reg && typeof reg.servicePartition === 'function') return reg.servicePartition(accountId, service);
  } catch (_) { /* registry not loadable here: same shape below */ }
  return `artist:${accountId}:${service}`;
}

// ── Activity ─────────────────────────────────────────────────────────────────
//
// Real input in the page or panel view counts; focusing the window does not
// (focus produces no input-event). Pointer enter/leave are excluded because a
// window raised under a resting cursor synthesises them. A mouseMove counts
// only when the pointer actually moved.
const ACTIVITY_INPUT = new Set([
  'mouseDown', 'mouseUp', 'mouseWheel', 'mouseMove', 'contextMenu',
  'rawKeyDown', 'keyDown', 'keyUp', 'char',
  'gestureScrollBegin', 'gestureScrollUpdate', 'gestureScrollEnd', 'gestureFlingStart',
  'gesturePinchBegin', 'gesturePinchUpdate', 'gestureTap', 'gestureTapDown',
  'touchStart', 'touchMove', 'touchEnd',
]);

function isActivityInput(input) {
  if (!input || typeof input !== 'object') return false;
  const type = String(input.type || '');
  if (!ACTIVITY_INPUT.has(type)) return false;
  if (type === 'mouseMove') {
    const dx = Number(input.movementX); const dy = Number(input.movementY);
    if (Number.isFinite(dx) && Number.isFinite(dy) && dx === 0 && dy === 0) return false;
  }
  return true;
}

// ── Plain sentences ──────────────────────────────────────────────────────────

function _clock(ms) {
  if (!Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch (_) { return null; }
}

/**
 * Release 18 sync-wire: the words for a capture (or any team-locked write)
 * refused because the team has not switched to shared streaming history yet
 * (E_LEASE_PRE_CUTOVER, v2/sync/capture-gate.js). Calm, no code, names who
 * unblocks it.
 *   self  this Mac is the team's main computer (it publishes the history)
 *   by    the main computer's person ("Alec"), else "the team owner"
 * Mirrored in renderer/social/adapters/team-capture-adapter.js preCutoverReason.
 */
function preCutoverMessage(service, { self = false, by = null } = {}) {
  const who = typeof by === 'string' && by.trim() ? by.trim().slice(0, 60) : 'the team owner';
  const what = service === PITCH_SERVICE ? 'Pitch work shared with the team starts' : 'Streaming captures start';
  if (self === true) return `${what} after you publish the team\u2019s streaming history (Settings \u203a Team \u203a Streaming history).`;
  return `${what} after ${who} publishes the team\u2019s streaming history.`;
}

/** The refusal shown when a streaming capture cannot get its lease. */
function leaseRefusalMessage(service, res) {
  const label = serviceShortLabel(service);
  const pitches = service === PITCH_SERVICE;
  const doing = pitches ? 'working on pitches' : `capturing ${label}`;
  const login = pitches ? 'the pitching logins' : `the ${label} login`;
  const code = res && res.code;
  if (code === 'E_LEASE_HELD') {
    const h = (res && res.holder) || {};
    const who = h.user || 'Someone on your team';
    const forArtist = h.artist ? ` for ${h.artist}` : '';
    const since = _clock(h.startedAt);
    const sinceText = since ? ` (since ${since})` : '';
    // §5.3b: the owner moving artists' numbers holds every login it touches.
    if (h.kind === 'reorganise') return `${who} is reorganising ${h.artist || 'an artist'} right now${sinceText}. ${label === 'pitching' ? 'Pitch work' : `${label} captures`} wait until it is shared with the team (a few minutes at most).`;
    return `${who} is ${doing}${forArtist} right now${sinceText}. Only one person can use ${login} at a time, so try again when they finish.`;
  }
  if (code === 'E_LEASE_OFFLINE') {
    if (res && (res.reason === 'signed_out' || res.reason === 'no_org' || res.reason === 'no_install')) {
      return `Sign in to your team to start a ${label} capture. The team checks that nobody else is using ${login} first.`;
    }
    return `Needs a connection. Before a ${label} capture starts, the team checks that nobody else is using ${login}, and this computer can't reach the team right now.`;
  }
  if (code === 'E_LEASE_PRE_CUTOVER') return preCutoverMessage(service, res || {});
  if (code === 'E_LEASE_BUSY') return 'A capture is already running on this computer. Finish or close it first.';
  if (code === 'E_LEASE_NOT_PERMITTED') return `Your role in this team can't capture ${label}. Owners, admins and managers can.`;
  if (code === 'E_SERVICE_NO_ARTIST') return `This artist isn't shared with your team yet, so a ${label} capture can't start. Try again after the next team update.`;
  return `The ${label} capture could not start: the team lock did not answer (${code || 'unknown'}). Try again in a moment.`;
}

/** Why a run ended without saving, in words. */
function endMessage(service, reason) {
  const label = serviceShortLabel(service);
  const tail = 'Anything not yet saved was discarded.';
  switch (reason) {
    case 'idle': return `The ${label} capture closed after 5 minutes without activity. ${tail}`;
    case 'cap': return `The ${label} capture reached its 40-minute limit and closed. ${tail}`;
    case 'force_expired': return `A team admin ended this ${label} capture. ${tail}`;
    case 'revoked': return `This computer no longer has capture access in your team, so the ${label} capture stopped. ${tail}`;
    case 'no_heartbeat': return `This computer lost its connection to the team for 5 minutes, so the ${label} capture stopped. ${tail}`;
    case 'hard_cap': return `The ${label} capture ran past its time limit and stopped. ${tail}`;
    case 'fence': return `Another computer took over the ${label} login while this one was asleep or offline, so this capture stopped. ${tail}`;
    default: return `The ${label} capture stopped. ${tail}`;
  }
}

/**
 * Review F1: a leased write the team server never got is undone on this
 * computer (left there, the next catch-up would delete it), so the only
 * thing to say is that nothing was saved. The reason goes to the log.
 */
const NOT_SAVED_MESSAGE = 'Couldn\u2019t reach the team server \u2014 nothing was saved. Try again.';
function shareFailureMessage() {
  return NOT_SAVED_MESSAGE;
}

/**
 * r11: an owner's reorganisation that holds an artist on this computer, in
 * words with the artist's NAME (never an id) and an honest next step.
 *   err.stuck  the receiver proved no update exists yet that would release it;
 *              err.message then already says what happened and what to do.
 * `what` begins the sentence ("The Spotify capture could not start").
 */
function reorganisationHeldWords(what, artistName, err) {
  const artist = typeof artistName === 'string' && artistName.trim() ? artistName.trim().slice(0, 80) : 'this artist';
  if (err && err.stuck === true && typeof err.message === 'string' && err.message) return `${what}. ${err.message}`;
  return `${what}: the rest of an owner\u2019s update to ${artist} hasn\u2019t arrived on this computer yet, so nothing was saved. It applies here on its own when it arrives; try again after that.`;
}

/** runCommit refusals, in words. */
function commitRefusalMessage(service, code) {
  const label = serviceShortLabel(service);
  switch (code) {
    case 'E_LEASE_CAP': return `The ${label} capture reached its 40-minute limit, so no new import can start.`;
    case 'E_LEASE_ENDING': return `This ${label} capture is closing, so no new import can start.`;
    case 'E_LEASE_LOST': return `This computer no longer holds the ${label} lock, so the import was not saved.`;
    case 'E_LEASE_NONE': return `This computer does not hold the ${label} lock, so the import was not saved.`;
    default: return `The ${label} import did not finish (${code || 'unknown'}).`;
  }
}

// ── Theme hint for the overlay (same rule as the panel's applyThemeMode) ────
function themeModeOf(vars) {
  const v = String((vars && (vars['--bg'] || vars['--surface'])) || '').trim();
  if (!v) return null;
  let m = /^oklch\(\s*([\d.]+)%/i.exec(v);
  if (m) return Number(m[1]) / 100 < 0.5 ? 'dark' : 'light';
  m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  let l = null;
  if (m) {
    const hex = m[1].length === 3 ? m[1].replace(/(.)/g, '$1$1') : m[1];
    l = (0.2126 * parseInt(hex.slice(0, 2), 16) + 0.7152 * parseInt(hex.slice(2, 4), 16) + 0.0722 * parseInt(hex.slice(4, 6), 16)) / 255;
  } else {
    m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(v);
    if (m) l = (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255;
  }
  if (l === null || !Number.isFinite(l)) return null;
  return l < 0.5 ? 'dark' : 'light';
}

// ── Quit: drive U5's attachQuitRelease from main.js's own before-quit chain ──
//
// main.js already prevents the first quit, runs its cleanup and calls
// app.quit() itself. A second before-quit handler that re-quits on its own
// would cut that cleanup short, so U5's handler is attached to an adapter
// instead: releaseForQuit() fires it and resolves when it would have quit.
let quitHooks = null;

function _quitAdapter() {
  if (quitHooks) return quitHooks;
  const handlers = [];
  let resolveQuit = null;
  const adapter = {
    on: (ev, h) => { if (ev === 'before-quit' && typeof h === 'function') handlers.push(h); },
    removeListener: (ev, h) => { const i = handlers.indexOf(h); if (i >= 0) handlers.splice(i, 1); },
    quit: () => { if (resolveQuit) { const r = resolveQuit; resolveQuit = null; r(); } },
  };
  const leaseProxy = {
    current: () => (state.lease && typeof state.lease.current === 'function' ? state.lease.current() : null),
    releaseOnQuit: () => (state.lease ? state.lease.releaseOnQuit() : Promise.resolve({ ok: true, already: true })),
    settled: () => (state.lease && typeof state.lease.settled === 'function' ? state.lease.settled() : Promise.resolve()),
  };
  quitHooks = { adapter, handlers, leaseProxy, wait: () => new Promise((resolve) => { resolveQuit = resolve; }) };
  return quitHooks;
}

/**
 * Called once at boot (main.js). `attachQuitRelease` is U5's function; it is
 * passed in so this module needs no require of electron/team at load time.
 */
function installQuitRelease(attachQuitRelease, opts = {}) {
  const q = _quitAdapter();
  if (q.detach) return q.detach;
  q.detach = attachQuitRelease(q.adapter, q.leaseProxy, opts);
  return q.detach;
}

/**
 * main.js's before-quit chain awaits this before closing SQLite. Resolves at
 * once when no lease is held; otherwise when U5's handler has let an in-flight
 * commit finish (bounded) and the release was sent (bounded, 3 s).
 */
const QUIT_CEILING_MS = 2 * 60 * 1000 + 5 * 1000; // U5's commit ceiling + release timeout

function releaseForQuit({ ceilingMs = QUIT_CEILING_MS, setTimeout: setT = globalThis.setTimeout } = {}) {
  const q = _quitAdapter();
  if (q.pending) return q.pending;
  if (!q.handlers.length || !q.leaseProxy.current()) return Promise.resolve(false);
  const waiting = q.wait();
  const event = { preventDefault() {} };
  for (const h of [...q.handlers]) { try { h(event); } catch (_) { /* best effort */ } }
  // Never hold quit forever, even if the handler declined to run.
  let t = null;
  const ceiling = new Promise((resolve) => { t = setT(() => resolve(false), ceilingMs); });
  q.pending = Promise.race([waiting.then(() => true), ceiling]).finally(() => { if (t && typeof clearTimeout === 'function') clearTimeout(t); });
  return q.pending;
}

/**
 * main.js, once at boot. A no-op (returns false) with the flag off, so the
 * flag-off app does exactly what it did before. `attachQuitRelease` is U5's.
 */
function installTeamCapture({ powerSaveBlocker = null, log = null, attachQuitRelease = null } = {}) {
  if (!state.enabled) return false;
  runtime.powerSaveBlocker = powerSaveBlocker;
  runtime.log = log;
  try {
    if (log && typeof log.info === 'function') log.info(`[team-capture] streaming captures on (${teamFlags.teamSyncFlags().source === 'env' ? 'environment' : 'settings.teamCapture'})`);
  } catch (_) { /* logging only */ }
  if (typeof attachQuitRelease === 'function') installQuitRelease(attachQuitRelease);
  runtime.installed = true;
  return true;
}

/**
 * Called once by the owner of the shared cloud session with the edition relay
 * (relay.rpc seam) and a getContext() => { signedIn, orgId, installId }. Builds
 * the U5 lease manager (or takes `manager` ready-made) and hands it over.
 * Returns the manager, or null with the flag off.
 */
function connectLeaseRelay({ relay = null, transport = null, getContext = null, manager = null, servicePublisher, catchUp, resolveArtistId, bundle, gate = null } = {}) {
  if (!state.enabled) return null;
  if (!state.lease) {
    let mgr = manager;
    if (!mgr) {
      const { createCaptureLeaseManager } = require('../team/capture-lease');
      mgr = createCaptureLeaseManager({
        relay, transport, getContext,
        powerSaveBlocker: runtime.powerSaveBlocker,
        log: runtime.log || undefined,
        // Release 18 sync-wire: the pre-cutover gate (v2/sync/capture-gate.js).
        ...(typeof gate === 'function' ? { gate } : {}),
      });
    }
    state.lease = mgr;
    try { require('../ipc/team-capture-handlers').setTeamCaptureLeaseManager(mgr); } catch (_) { /* U8 not present */ }
  }
  configureTeamCapture({
    ...(servicePublisher !== undefined ? { servicePublisher } : {}),
    ...(catchUp !== undefined ? { catchUp } : {}),
    ...(resolveArtistId !== undefined ? { resolveArtistId } : {}),
    ...(bundle !== undefined ? { bundle } : {}),
  });
  return state.lease;
}

/**
 * The reverse of connectLeaseRelay (sign-out, sharing off, the edition service
 * stopping). A capture still running ends first through `endRun` (capture-host
 * ends it the normal way: an import in flight lands, then the window closes and
 * the lease is released); then the manager is disposed (bounded release) and
 * every seam is cleared, so a later sign-in builds a fresh manager. Never
 * throws. Resolves true when something was connected.
 */
async function disconnectLeaseRelay({ endRun = null, disposeTimeoutMs = 5000, setTimeout: setT = globalThis.setTimeout } = {}) {
  const mgr = state.lease;
  if (typeof endRun === 'function') {
    try { await endRun(); } catch (_) { /* best effort: the dispose below still releases */ }
  }
  state.lease = null;
  state.servicePublisher = null;
  state.catchUp = null;
  state.resolveArtistId = null;
  state.bundle = null;
  try { require('../ipc/team-capture-handlers').setTeamCaptureLeaseManager(null); } catch (_) { /* U8 not present */ }
  if (!mgr) return false;
  if (typeof mgr.dispose === 'function') {
    let t = null;
    try {
      await Promise.race([
        Promise.resolve().then(() => mgr.dispose()).catch(() => {}),
        new Promise((resolve) => { t = setT(resolve, disposeTimeoutMs); if (t && typeof t.unref === 'function') t.unref(); }),
      ]);
    } finally {
      if (t && typeof clearTimeout === 'function') clearTimeout(t);
    }
  }
  return true;
}

function _resetForTests() {
  runtime.installed = false;
  runtime.powerSaveBlocker = null;
  runtime.log = null;
  _enabledOverride = null;
  state.lease = null;
  state.servicePublisher = null;
  state.catchUp = null;
  state.resolveArtistId = null;
  state.getDb = null;
  state.publishRetryMs = null;
  state.bundle = null;
  state.journal = null;
  quitHooks = null;
  unleased.inFlight = 0;
  if (unleased.hold) { try { unleased.hold.resolve(); } catch (_) { /* ignore */ } }
  unleased.hold = null;
  unleased.drainWaiters.clear();
}

module.exports = {
  reorganisationHeldWords,
  FLAG_ENV,
  SERVICE_FLAG_ENV,
  teamCaptureFlags,
  disconnectLeaseRelay,
  STREAMING_SERVICES,
  PITCH_SERVICE,
  PITCH_PORTALS,
  leaseServiceFor,
  configureTeamCapture,
  teamConfig,
  teamLockApplies,
  unleasedReason,
  beginUnleasedWrite,
  runUnleasedWrite,
  unleasedWritesInFlight,
  unleasedWriteSerial,
  unleasedHeld,
  whenUnleasedSettled,
  cutoverRecorded,
  holdUnleasedWrites,
  whenUnleasedWritesDrain,
  serviceShortLabel,
  servicePartition,
  isActivityInput,
  leaseRefusalMessage,
  preCutoverMessage,
  endMessage,
  shareFailureMessage,
  NOT_SAVED_MESSAGE,
  commitRefusalMessage,
  themeModeOf,
  installQuitRelease,
  installTeamCapture,
  connectLeaseRelay,
  releaseForQuit,
  _resetForTests,
};
