'use strict';

// ---------------------------------------------------------------------------
// 1.7 U11a — the Friday digest timer.
//
// Once a week, on the set day at the set time (Settings › Alerts & insights:
// digestEnabled / digestDay / digestTime; default on, Friday, 09:00 local), it
// composes the digest (digest-read-model.composeDigest), freezes it in the
// digest store AS SENT, and posts ONE macOS notification through the menu
// bar's existing postNotification({ title, subtitle, body, route, digestId })
// with route 'today' (a route the renderer knows) and the digest id beside it:
// the menu bar delivers the route, then pushes digest:open { digestId } (critic
// C1: a `today?digest=` route string reached state.route and was persisted).
//
// SAME DAY ONLY: a check runs every minute and on powerMonitor 'resume'. A Mac
// asleep at 9:00 posts once when it wakes, the same local day; a whole missed
// day is skipped (a Saturday banner about "Friday" would be stale news). The
// store's sentDay makes it once: a second check, a second wake, or a relaunch
// the same day posts nothing.
//
// NEVER: no collection, no network, no write but the digest store. It reads
// stored readings only.
// ---------------------------------------------------------------------------

const { notificationOf } = require('../v2/read-models/digest-read-model');
const { saveDigest, sentOn, localDay } = require('./digest-store');

const CHECK_MS = 60 * 1000;
// Failed attempts allowed per local day before the timer rests until tomorrow
// (critic F4): a compose that keeps failing is not re-run every minute all day.
// A store that cannot be written rests at once (composing again cannot fix it).
const MAX_FAILS_PER_DAY = 5;
// Same as the menu bar's FIRST_REFRESH_DELAY_MS: nothing on the window-creation
// critical path (critic F5). A plain number keeps fake-timer tests simple.
const FIRST_CHECK_DELAY_MS = 8 * 1000;
const DEFAULTS = Object.freeze({ enabled: true, day: 5, time: '09:00' });
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
// The route the banner click opens; the digest id travels beside it, never in it.
const DIGEST_ROUTE = 'today';

/** digestSettingsOf(settings) → { enabled, day (0 = Sunday … 6), time 'HH:MM' } with defaults. */
function digestSettingsOf(settings) {
  const s = settings || {};
  return {
    enabled: s.digestEnabled !== false,
    day: Number.isInteger(s.digestDay) && s.digestDay >= 0 && s.digestDay <= 6 ? s.digestDay : DEFAULTS.day,
    time: typeof s.digestTime === 'string' && TIME_RE.test(s.digestTime) ? s.digestTime : DEFAULTS.time,
  };
}

/** isDue(nowMs, cfg) → true when the local clock is on the set day, at or after the set time. */
function isDue(nowMs, cfg) {
  if (!cfg || !cfg.enabled) return false;
  const d = new Date(nowMs);
  if (d.getDay() !== cfg.day) return false;
  const m = TIME_RE.exec(cfg.time);
  if (!m) return false;
  return d.getHours() * 60 + d.getMinutes() >= Number(m[1]) * 60 + Number(m[2]);
}

/**
 * createDigestTimer(deps)
 * @param {()=>object}   deps.loadSettings
 * @param {(o:{now:string})=>object} deps.compose   → composeDigest VM
 * @param {string}       deps.storePath             friday-digests.json
 * @param {(n:{title,subtitle,body,route})=>void} deps.post
 * @param {()=>number}   [deps.nowMs]
 * @param {object}       [deps.timers]              { setInterval, clearInterval }
 * @param {object}       [deps.powerMonitor]        electron powerMonitor (on/removeListener)
 * @param {object}       [deps.log]
 * @param {Function}     [deps.writer]              atomic-write seam
 * @param {()=>Promise}  [deps.prepare]             awaited before compose (the menu
 *                                                  bar resolves the Mac's role here)
 * @param {number}       [deps.firstDelayMs]        the first check waits this long
 *                                                  (default FIRST_CHECK_DELAY_MS), so
 *                                                  composing never runs on the boot path
 */
function createDigestTimer(deps) {
  const log = deps.log || { info() {}, warn() {} };
  const timers = deps.timers || { setInterval, clearInterval, setTimeout, clearTimeout };
  const nowMs = deps.nowMs || (() => Date.now());
  const firstDelay = Number.isFinite(deps.firstDelayMs) && deps.firstDelayMs >= 0 ? deps.firstDelayMs : FIRST_CHECK_DELAY_MS;
  const st = { timer: null, first: null, busy: false, last: null, failDay: null, fails: 0, sentDay: null };
  function _fail(day, why, rest) {
    if (st.failDay !== day) { st.failDay = day; st.fails = 0; }
    st.fails = rest ? MAX_FAILS_PER_DAY : st.fails + 1;
    return (st.last = { posted: false, why });
  }

  // The cheap gates (settings, day, already sent) run synchronously. When it
  // is due and deps.prepare exists, compose waits for it (a Promise is
  // returned); `busy` holds across the wait so ticks and wakes never overlap.
  function check(reason = 'tick') {
    if (st.busy) return null;
    st.busy = true;
    let async = false;
    try {
      const t = nowMs();
      const cfg = digestSettingsOf(deps.loadSettings ? deps.loadSettings() : {});
      if (!isDue(t, cfg)) return (st.last = { posted: false, why: 'not-due' });
      const day = localDay(t);
      // The sent day is kept in memory once known (critic C6): the store file
      // is not re-read every minute for the rest of the digest day.
      if (st.sentDay === day) return (st.last = { posted: false, why: 'sent' });
      if (sentOn(deps.storePath, day)) { st.sentDay = day; return (st.last = { posted: false, why: 'sent' }); }
      if (st.failDay === day && st.fails >= MAX_FAILS_PER_DAY) return (st.last = { posted: false, why: 'resting' });
      if (typeof deps.prepare === 'function') {
        async = true;
        return Promise.resolve()
          .then(() => deps.prepare())
          .catch((e) => { log.warn('[digest] prepare failed:', e && e.message); })
          .then(() => {
            if (sentOn(deps.storePath, day)) { st.sentDay = day; return (st.last = { posted: false, why: 'sent' }); }
            return _send(t, reason, day);
          })
          .catch((e) => { log.warn('[digest] check failed:', e && e.message); return (st.last = { posted: false, why: 'error' }); })
          .finally(() => { st.busy = false; });
      }
      return _send(t, reason, day);
    } catch (e) {
      log.warn('[digest] check failed:', e && e.message);
      return (st.last = { posted: false, why: 'error' });
    } finally {
      if (!async) st.busy = false;
    }
  }

  function _send(t, reason, day) {
    let vm = null;
    // Compose is synchronous SQLite on main, once a week (critic C1-F6): its
    // wall time is logged so a slow compose on a real library is visible.
    const t0 = process.hrtime.bigint();
    try { vm = deps.compose({ now: new Date(t).toISOString() }); } catch (e) { vm = null; log.warn('[digest] compose failed:', e && e.message); }
    const composeMs = Number(process.hrtime.bigint() - t0) / 1e6;
    st.composeMs = Math.round(composeMs * 10) / 10;
    if (!vm || vm.ok !== true) return _fail(day, (vm && vm.reason) || 'unreadable', false); // retried next minute, up to MAX_FAILS_PER_DAY
    // A digest with no banner (nothing read, nothing to say) is not saved
    // (critic C2): saving it would mark the day sent and leave an empty digest
    // as the newest. It is retried like an unreadable compose, then rests.
    const n = notificationOf(vm);
    if (!n) return _fail(day, 'nothing', false);
    let rec;
    try { rec = saveDigest(deps.storePath, vm, { nowMs: t, writer: deps.writer }); } catch (e) {
      log.warn('[digest] store write failed; resting until tomorrow:', e && e.message);
      return _fail(day, 'store-error', true);
    }
    st.sentDay = day;
    try {
      deps.post({ title: n.title, subtitle: n.subtitle, body: n.body, route: DIGEST_ROUTE, digestId: rec.digestId });
    } catch (e) { log.warn('[digest] post failed:', e && e.message); } // stored: never retry-spam
    log.info(`[digest] sent ${rec.digestId} (${reason}) · compose ${st.composeMs} ms`);
    if (st.composeMs > 100) log.warn(`[digest] compose took ${st.composeMs} ms on the main thread (target ≤ 100 ms)`);
    return (st.last = { posted: true, digestId: rec.digestId, composeMs: st.composeMs });
  }

  const onResume = () => { check('resume'); };

  function start() {
    stop();
    st.timer = timers.setInterval(() => { check('tick'); }, CHECK_MS);
    try { if (deps.powerMonitor && deps.powerMonitor.on) deps.powerMonitor.on('resume', onResume); } catch (_) { /* */ }
    // Never on the boot path: the first check is deferred like the menu bar's
    // own first read (no compose, no synchronous SQLite inside initMenuBar).
    if (typeof timers.setTimeout === 'function') st.first = timers.setTimeout(() => { st.first = null; check('start'); }, firstDelay);
    return controller;
  }

  function stop() {
    if (st.timer) { try { timers.clearInterval(st.timer); } catch (_) { /* */ } }
    st.timer = null;
    if (st.first && typeof timers.clearTimeout === 'function') { try { timers.clearTimeout(st.first); } catch (_) { /* */ } }
    st.first = null;
    try { if (deps.powerMonitor && deps.powerMonitor.removeListener) deps.powerMonitor.removeListener('resume', onResume); } catch (_) { /* */ }
  }

  const controller = { start, stop, check, _state: st };
  return controller;
}

module.exports = { MAX_FAILS_PER_DAY, createDigestTimer, digestSettingsOf, isDue, DIGEST_DEFAULTS: DEFAULTS, DIGEST_CHECK_MS: CHECK_MS, DIGEST_FIRST_CHECK_DELAY_MS: FIRST_CHECK_DELAY_MS, DIGEST_TIME_RE: TIME_RE, DIGEST_ROUTE };
