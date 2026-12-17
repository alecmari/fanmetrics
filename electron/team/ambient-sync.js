'use strict';

// Ambient background team-sync trigger for the main process.
//
// Fires syncNow() on a conservative schedule (boot delay + repeating interval)
// and in response to local captures (debounced). All timers are .unref()'d so
// they never prevent the process from exiting cleanly.
//
// Guards:
//   - controller.getStatus() must report enabled:true AND authState:'signed-in'
//   - teamAutoSyncEnabled !== false (absent/undefined counts as ON)
//   - single in-flight with one trailing coalesce (never two concurrent calls)
//   - terminal truth codes suspend automatic work for one identity generation
//   - a watchdog releases a hung local latch without spawning a trailing call

const SWALLOWED_CODES = new Set([
  'E_TEAM_NOT_PAIRED',
  'E_TEAM_OFFLINE',
  'E_TEAM_EPOCH_STALE',
]);

const TERMINAL_CODES = new Set([
  'E_SYNC_LEGACY_PROTOCOL',
  'E_TEAM_IDENTITY_UNRESOLVED',
  'E_TEAM_REVOKED',
]);

function noop() {}

function createAmbientSync(opts = {}) {
  const {
    controller,
    bootDelayMs = 60_000,
    intervalMs = 30 * 60_000,
    captureDebounceMs = 20_000,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout,
    setIntervalFn = globalThis.setInterval,
    clearIntervalFn = globalThis.clearInterval,
    requestTimeoutMs = Math.min(5 * 60_000, Math.max(1, intervalMs)),
    getSettings = null,
    logger = null,
  } = opts;

  const log = logger || { debug: noop, info: noop, warn: noop, error: noop };

  let _bootTimer = null;
  let _intervalTimer = null;
  let _captureTimer = null;
  let _watchdogTimer = null;
  let _inFlight = null;
  let _trailingRequested = false;
  let _started = false;
  let _terminalLatch = null;
  let _activeAmbientCalls = 0;
  let _unsubscribe = null;

  function _generationOf(status) {
    if (status
      && status.identityGeneration != null
      && Object.prototype.hasOwnProperty.call(status, 'identityGeneration')) {
      return `generation:${typeof status.identityGeneration}:${String(status.identityGeneration)}`;
    }
    // Production getStatus() has no synthetic generation counter. Its stable
    // identity is the tuple that actually selects/decrypts relay work. JSON
    // encoding keeps embedded delimiters in ids from creating collisions.
    return JSON.stringify([
      status && status.orgId != null ? String(status.orgId) : null,
      status && status.deviceId != null ? String(status.deviceId) : null,
      status && status.epoch != null ? String(status.epoch) : null,
    ]);
  }

  function _releaseForIdentityChange(status) {
    if (!_terminalLatch) return;
    if (_generationOf(status) !== _terminalLatch.generation) _terminalLatch = null;
  }

  function _listenForManualSuccess() {
    if (_unsubscribe || !controller || typeof controller.onEvent !== 'function') return;
    _unsubscribe = controller.onEvent((event) => {
      // syncNow emits `sync` before its promise resolves. During an ambient call
      // that is not a manual retry and must not release a prior terminal latch.
      if (event && event.type === 'sync' && _activeAmbientCalls === 0) {
        _terminalLatch = null;
      }
    });
  }

  function _shouldSync() {
    try {
      const status = controller.getStatus();
      _releaseForIdentityChange(status);
      if (_terminalLatch) return false;
      if (!status.enabled) return false;
      if (status.authState !== 'signed-in') return false;
    } catch (_) {
      return false;
    }

    // Kill switch: teamAutoSyncEnabled === false blocks sync.
    // Absent/undefined is treated as ON for legacy paired orgs.
    if (typeof getSettings === 'function') {
      try {
        const settings = getSettings();
        if (settings && settings.teamAutoSyncEnabled === false) return false;
        // PLAN-SYNC-1.7 (owner 2026-09-30): an editions org does not drain
        // observations unless the owner turns the old path back on.
        if (!require('../v2/sync/edition-sync-service').observationDrainEnabled(settings)) return false;
      } catch (_) {
        // settings read failure → treat as OFF (sync verifier 2026-09-30): an
        // unreadable settings file must never turn the opt-in drain back on.
        return false;
      }
    }

    return true;
  }

  async function _requestSync() {
    if (!_started) return;
    if (!_shouldSync()) return;

    if (_inFlight) {
      _trailingRequested = true;
      return;
    }

    const status = controller.getStatus();
    const abortController = typeof globalThis.AbortController === 'function'
      ? new globalThis.AbortController()
      : null;
    let rejectWatchdog = null;
    const attempt = {
      abortController,
      rejectWatchdog: null,
      transportComplete: false,
    };
    _inFlight = attempt;
    _trailingRequested = false;

    const watchdog = new Promise((_resolve, reject) => {
      rejectWatchdog = reject;
      attempt.rejectWatchdog = reject;
    });
    const timeout = setTimeoutFn(() => {
      if (_inFlight !== attempt || attempt.transportComplete) return;
      _inFlight = null;
      _trailingRequested = false;
      _watchdogTimer = null;
      if (abortController) abortController.abort();
      const err = new Error('Automatic team sync attempt exceeded its deadline.');
      err.code = 'E_TEAM_SYNC_ATTEMPT_TIMEOUT';
      rejectWatchdog(err);
      log.warn('[ambient-sync] syncNow watchdog released a hung automatic attempt');
    }, requestTimeoutMs);
    if (timeout && typeof timeout.unref === 'function') timeout.unref();
    _watchdogTimer = timeout;

    const onTransportComplete = () => {
      // Once relay work and the best-effort heartbeat are complete, the only
      // remaining operation is the FIFO settings commit. It is atomic from the
      // controller's perspective: disarm the transport watchdog and keep this
      // attempt as the owner until that commit resolves.
      if (_inFlight !== attempt) return false;
      attempt.transportComplete = true;
      if (_watchdogTimer === timeout) _watchdogTimer = null;
      clearTimeoutFn(timeout);
      return true;
    };

    try {
      _activeAmbientCalls += 1;
      const syncWork = controller.syncNow({
        ...(abortController ? { signal: abortController.signal } : {}),
        onTransportComplete,
      });
      // Preserve the original one-microtask completion contract for ordinary
      // successful controllers. Promise.race adds an extra reaction turn; clear
      // the local slot from the work promise itself so the next interval and a
      // queued trailing request are admitted at the same point as before.
      Promise.resolve(syncWork).then(() => {
        if (_inFlight !== attempt) return;
        _inFlight = null;
        if (_watchdogTimer === timeout) _watchdogTimer = null;
        clearTimeoutFn(timeout);
        if (_started && _trailingRequested) {
          _trailingRequested = false;
          Promise.resolve().then(() => _requestSync()).catch(noop);
        } else if (!_started) {
          _trailingRequested = false;
        }
      }, noop).catch(noop);
      // The local deadline must unwind this await even for injected/future
      // controllers that ignore AbortSignal. Promise.race installs rejection
      // observers on both branches, so a stale underlying settlement cannot
      // become an unhandled rejection.
      await Promise.race([syncWork, watchdog]);
    } catch (err) {
      // Once the watchdog releases this token, its eventual settlement is
      // stale. Observe it here so it cannot become an unhandled rejection, but
      // do not let it overwrite a newer attempt's latch or emit a duplicate.
      if (_inFlight !== attempt) return;
      const code = err && err.code;
      if (TERMINAL_CODES.has(code)) {
        _terminalLatch = { code, generation: _generationOf(status) };
        log.warn('[ambient-sync] automatic sync suspended on terminal code:', code);
      } else if (!SWALLOWED_CODES.has(code)) {
        log.info('[ambient-sync] syncNow error:', code || err && err.message || String(err));
      }
    } finally {
      _activeAmbientCalls = Math.max(0, _activeAmbientCalls - 1);
      if (_watchdogTimer === timeout) _watchdogTimer = null;
      if (timeout !== null) clearTimeoutFn(timeout);
      // A watchdog may have released this attempt and a later interval may
      // already own the slot. A late settlement must not clear that newer work
      // or manufacture a trailing duplicate.
      if (_inFlight === attempt) {
        _inFlight = null;
        if (_started && _trailingRequested) {
          _trailingRequested = false;
          // Run the trailing sync asynchronously so stack doesn't grow.
          Promise.resolve().then(() => _requestSync()).catch(noop);
        } else if (!_started) {
          _trailingRequested = false;
        }
      }
    }
  }

  function start() {
    if (_started) return;
    _started = true;
    _listenForManualSuccess();

    const bootTimer = setTimeoutFn(() => {
      _requestSync().catch(noop);
    }, bootDelayMs);
    if (bootTimer && typeof bootTimer.unref === 'function') bootTimer.unref();
    _bootTimer = bootTimer;

    const intTimer = setIntervalFn(() => {
      _requestSync().catch(noop);
    }, intervalMs);
    if (intTimer && typeof intTimer.unref === 'function') intTimer.unref();
    _intervalTimer = intTimer;
  }

  function stop() {
    _started = false;
    if (_bootTimer !== null) { clearTimeoutFn(_bootTimer); _bootTimer = null; }
    if (_intervalTimer !== null) { clearIntervalFn(_intervalTimer); _intervalTimer = null; }
    if (_captureTimer !== null) { clearTimeoutFn(_captureTimer); _captureTimer = null; }
    if (_watchdogTimer !== null) { clearTimeoutFn(_watchdogTimer); _watchdogTimer = null; }
    if (_inFlight) {
      const attempt = _inFlight;
      // Relay work is still abandonable. Once the transport-complete seam has
      // fired, however, the controller owns an atomic FIFO settings commit;
      // stopping ambient scheduling must not interrupt that commit tail.
      if (!attempt.transportComplete) {
        _inFlight = null;
        if (attempt.abortController) attempt.abortController.abort();
        if (attempt.rejectWatchdog) {
          const err = new Error('Automatic team sync stopped before completion.');
          err.code = 'E_TEAM_SYNC_ATTEMPT_TIMEOUT';
          attempt.rejectWatchdog(err);
        }
      }
    }
    if (_unsubscribe) { _unsubscribe(); _unsubscribe = null; }
    _trailingRequested = false;
  }

  function notifyCapture() {
    if (_captureTimer !== null) { clearTimeoutFn(_captureTimer); _captureTimer = null; }
    const t = setTimeoutFn(() => {
      _captureTimer = null;
      _requestSync().catch(noop);
    }, captureDebounceMs);
    if (t && typeof t.unref === 'function') t.unref();
    _captureTimer = t;
  }

  return { start, stop, notifyCapture };
}

module.exports = { createAmbientSync };
