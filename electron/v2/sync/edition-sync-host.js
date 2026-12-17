'use strict';

// PLAN-SYNC-1.7: the HOST that owns the edition sync service's lifecycle in the
// main process. It is the only place that decides WHETHER the service exists.
//
//   reconcile()  run at boot, on a settings change and on a sign-in / sign-out
//                event. The service is built and started ONLY when
//                  settings.editionSync === true
//                  AND the relay config is OK
//                  AND there is a cloud session.
//                Otherwise nothing is constructed: no relay, no timers, no
//                network. A running service is stopped the moment any of the
//                three goes away.
//
// Everything impure (settings, relay config, session, the service factory, the
// window broadcast) is injected, so tests prove the off-state with fakes.

function createEditionSyncHost(deps = {}) {
  const loadSettings = typeof deps.loadSettings === 'function' ? deps.loadSettings : () => ({});
  const describeRelayConfig = typeof deps.describeRelayConfig === 'function' ? deps.describeRelayConfig : () => ({ ok: false });
  const hasSession = typeof deps.hasSession === 'function' ? deps.hasSession : () => false;
  const buildService = deps.buildService;
  const broadcast = typeof deps.broadcast === 'function' ? deps.broadcast : () => {};
  // The app's existing "reload your data" push (ACTIVITY.UPDATE in the app), so
  // screens re-read after a reader applies an edition.
  const broadcastDataChanged = typeof deps.broadcastDataChanged === 'function' ? deps.broadcastDataChanged : () => {};
  const log = deps.log || { info() {}, warn() {}, error() {} };
  // Optional: () => truthy while a sweep (or another data write) runs. The
  // release and reset choices replace local rows, so they wait for it.
  const isBusy = typeof deps.isBusy === 'function' ? deps.isBusy : () => false;
  function busyNow() { try { return !!isBusy(); } catch (_) { return true; } }

  let service = null;
  let reconciling = Promise.resolve();

  function emitChanged() {
    try { broadcast(); } catch (_) { /* a window refresh never breaks the host */ }
  }

  async function shouldRun() {
    let settings = null;
    try { settings = loadSettings(); } catch (_) { settings = null; }
    if (!settings || settings.editionSync !== true) return false;
    let cfg = null;
    try { cfg = describeRelayConfig(); } catch (_) { cfg = null; }
    if (!cfg || cfg.ok !== true) return false;
    try { return (await hasSession()) === true; } catch (_) { return false; }
  }

  async function _reconcile() {
    const want = await shouldRun();
    if (want && !service) {
      try {
        service = buildService({
          onApplied: () => {
            try { broadcastDataChanged(); } catch (_) { /* a window refresh never breaks the host */ }
            emitChanged();
          },
          onHeartbeat: emitChanged,
          onPublished: emitChanged,
        });
        await service.start();
        log.info('[edition-sync] started');
      } catch (err) {
        log.warn('[edition-sync] start failed:', err && err.message);
        try { if (service) service.stop(); } catch (_) { /* already down */ }
        service = null;
      }
      emitChanged();
    } else if (!want && service) {
      const old = service;
      service = null;
      // edition-read-r2-3: wait for an in-flight receive to wind down before a
      // new service (maybe for another org) can be built over the same files.
      await settleStop(old);
      log.info('[edition-sync] stopped');
      emitChanged();
    }
    return service !== null;
  }

  // Serialised: two quick settings writes never build two services.
  function reconcile() {
    reconciling = reconciling.then(_reconcile, _reconcile);
    return reconciling;
  }

  // service.stop() returns a promise for a receive in flight; bounded so a hung
  // download never wedges the host.
  const STOP_SETTLE_MS = Number.isFinite(deps.stopSettleMs) ? deps.stopSettleMs : 60 * 1000;
  async function settleStop(svc) {
    let done = null;
    try { done = svc.stop(); } catch (_) { done = null; }
    if (!done || typeof done.then !== 'function') return;
    let t = null;
    await Promise.race([
      Promise.resolve(done).catch(() => {}),
      new Promise((r) => { t = setTimeout(r, STOP_SETTLE_MS); if (t && typeof t.unref === 'function') t.unref(); }),
    ]);
    if (t) clearTimeout(t);
  }

  function stop() {
    if (!service) return Promise.resolve();
    const old = service;
    service = null;
    return settleStop(old);
  }

  /** After a writer change (IDENTITY.WRITER_SET / TEAM_CLOUD.DEVICE_SET_WRITER): re-ask the server now. */
  async function refreshRole() {
    if (!service || typeof service.refreshRole !== 'function') return null;
    try { return await service.refreshRole(); } finally { emitChanged(); }
  }

  /** Before handing the writer role to another Mac: publish what this Mac holds. */
  async function publishBeforeHandoff() {
    if (!service) return { status: 'skipped', reason: 'edition_sync_off' };
    try {
      if ((await service.role()) !== 'writer') return { status: 'skipped', reason: 'not_writer' };
      return await publishNow();
    } catch (err) {
      log.warn('[edition-sync] publish before handoff failed:', err && err.message);
      return { status: 'error', code: (err && err.code) || 'E_EDITION_PUBLISH' };
    }
  }

  /** IDENTITY.WRITER_SET / TEAM_CLOUD.DEVICE_SET_WRITER afterWriterChange hook. */
  function afterWriterChange() { return refreshRole(); }

  /**
   * The reader chose the team's data over its unpublished local rows (backup kept).
   * -> { ok, error, backupPath } (plus the service's released / reason).
   */
  async function releaseDemotionHold() {
    if (!service || typeof service.releaseDemotionHold !== 'function') return { ok: false, error: 'edition_sync_off', reason: 'edition_sync_off', backupPath: null };
    if (busyNow()) return { ok: false, error: 'E_SYNC_BUSY', reason: 'E_SYNC_BUSY', backupPath: null };
    try {
      const r = service.releaseDemotionHold() || {};
      return { error: null, backupPath: null, ...r };
    } finally { emitChanged(); }
  }

  /**
   * edition-read-r1-3: "Replace this Mac's data with the team's" for one
   * partition (E_EDITION_COLLISION). Backup first; -> { ok, error, backupPath }.
   */
  async function resetPartitionFromTeam(partition) {
    if (!service || typeof service.resetPartitionFromTeam !== 'function') return { ok: false, error: 'edition_sync_off', backupPath: null };
    if (busyNow()) return { ok: false, error: 'E_SYNC_BUSY', backupPath: null };
    try {
      const r = await service.resetPartitionFromTeam(partition);
      return { error: null, backupPath: null, ...(r || { ok: false, error: 'E_EDITION_APPLY' }) };
    } catch (err) {
      log.warn('[edition-sync] reset from the team failed:', err && err.message);
      return { ok: false, error: (err && err.code) || 'E_EDITION_APPLY', backupPath: null };
    } finally { emitChanged(); }
  }

  /**
   * PLAN-TEAM-SYNC U9: Settings > Team "Publish streaming history to the team".
   *   mode 'plan'     (default) the dry run: what would be published, nothing sent
   *   mode 'run'      publish the missing partitions (refused while a sweep runs)
   *   mode 'progress' the running (or last) run's progress
   * Never throws. Ids of server artists and partitions never leave main.
   */
  async function seedServiceHistory({ mode = 'plan' } = {}) {
    const { refusalWords } = require('./service-seed');
    const se = service && service.serviceEditions;
    if (!service) return { ok: false, code: 'E_SEED_SYNC_OFF', message: refusalWords('E_SEED_SYNC_OFF') };
    if (!se || typeof se.seedPlan !== 'function') return { ok: false, code: 'E_SEED_FLAGS_OFF', message: refusalWords('E_SEED_FLAGS_OFF') };
    try {
      if (mode === 'progress') return { ok: true, progress: se.seedProgress() };
      if (mode === 'plan') return publicPlan(await se.seedPlan());
      if (mode !== 'run') return { ok: false, code: 'E_SEED_ARGS', message: 'Unknown request.' };
      if (busyNow()) return { ok: false, code: 'E_SYNC_BUSY', message: 'A sweep or a restore is running. Run this when it has finished.' };
      const r = await se.seedRun({ onProgress: () => emitChanged() });
      return publicRun(r);
    } catch (err) {
      log.warn('[edition-sync] publishing streaming history failed:', err && err.message);
      return { ok: false, code: (err && err.code) || 'E_SEED_FAILED', message: refusalWords('E_SEED_FAILED') };
    } finally { if (mode === 'run') emitChanged(); }
  }
  function publicItem(i) {
    return { accountId: i.accountId, artist: i.artist, service: i.service, rows: i.rows, state: i.state };
  }
  function publicPlan(p) {
    if (!p || !p.ok) return { ok: false, code: (p && p.code) || 'E_SEED_FAILED', message: (p && p.message) || null };
    return {
      ok: true, items: (p.items || []).map(publicItem), missing: p.missing, changed: p.changed || 0, shared: p.shared,
      noArtist: p.noArtist, unreadable: p.unreadable || 0, rows: p.rows,
      // Fix round 2: whether the team already switched (the panel asks before the run that switches it).
      cutoverDone: p.cutoverDone === true,
    };
  }
  function publicRun(r) {
    if (!r) return { ok: false, code: 'E_SEED_FAILED', message: null };
    const { cutoverText } = require('./service-seed');
    const c = r.cutover && typeof r.cutover === 'object' ? r.cutover : null;
    const out = {
      ok: !!r.ok, code: r.code || null, message: r.message || null, text: r.text || r.message || null,
      published: r.published || 0, updated: r.updated || 0, already: r.already || 0, empty: r.empty || 0,
      failed: Array.isArray(r.failed) ? r.failed.map((f) => ({ artist: f.artist, service: f.service, code: f.code || null, reason: f.reason || null })) : [],
      stopped: !!r.stopped,
      // Release 18 sync-wire: whether the team switched to shared streaming
      // history after this run, and the sentence that says so.
      cutover: c ? { done: c.done === true, already: c.already === true, reason: typeof c.reason === 'string' ? c.reason : null } : null,
      cutoverText: cutoverText(c),
    };
    return out;
  }

  function notifyDataChanged() {
    if (!service) return;
    try { service.notifyDataChanged(); } catch (_) { /* never poisons a completion path */ }
  }

  function status() {
    if (!service) return { role: 'off', publisher: null, receiver: null, heartbeat: null };
    return service.status();
  }

  async function publishNow() {
    if (!service) return { status: 'skipped', reason: 'edition_sync_off' };
    const res = await service.publishNow();
    emitChanged();
    return res;
  }

  async function checkNow() {
    if (!service) return { status: 'skipped', reason: 'edition_sync_off' };
    const res = await service.checkNow();
    emitChanged();
    return res;
  }

  /** The Settings "Sync now" press: writer publishes, reader checks. */
  async function syncNow() {
    if (!service) return null;
    const role = await service.role();
    return role === 'reader' ? checkNow() : publishNow();
  }

  return {
    reconcile,
    stop,
    notifyDataChanged,
    status,
    publishNow,
    checkNow,
    syncNow,
    refreshRole,
    publishBeforeHandoff,
    afterWriterChange,
    releaseDemotionHold,
    resetPartitionFromTeam,
    seedServiceHistory,
    isRunning: () => service !== null,
  };
}

module.exports = { createEditionSyncHost };
