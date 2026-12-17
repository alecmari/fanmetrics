'use strict';

// electron/v2/read-models/status-read-model.js — "Is everything working?"
// (1.6 B5, 2026-09-30). The machine-form health of THIS Mac, one row per area.
//
// WHAT IT IS. Pure builders over facts the app already records. Nothing here
// reads the database, the disk or the updater itself: electron/status-service.js
// gathers those facts (each read isolated, so one broken source makes one row
// "unknown", never a failed screen) and hands them to `buildStatus`.
//
// MACHINE FORM. Every row is `{ key, state, reason, problem, …figure }`:
//   state   'ok' | 'warn' | 'bad' | 'unknown' | 'off'
//           ok       working
//           warn     needs a look
//           bad      not working (the only state that raises a Mac notification)
//           unknown  the fact could not be read; the view draws "—" and says why
//           off      deliberately not running (switch off, not set up)
//   reason  a short code the renderer adapter turns into words (no sentences
//           for the renderer to parse; the sentence the owner sees lives in
//           renderer/social/adapters/status-adapter.js)
//   problem null, or { key, line } on a `bad` row: the stable identity the
//           once-a-day notification throttle keys on, and the one short line a
//           Mac notification says.
// Rendering decisions (words, dots, fix labels) live in the adapter and view.
//
// MISSING IS NEVER ZERO. An unreadable fact is null with state 'unknown', never
// 0 or "green".
//
// NOT HERE (yet): Team sync. The renderer adapter
// (adapters/status-sync-adapter.js) answers that row; editions are built
// elsewhere and a later unit wires them in.
//
// No network. No writes.

const GB = 1024 * 1024 * 1024;
const DAY_MS = 86400000;

const THRESHOLDS = Object.freeze({
  // Free space on the volume that holds the app's data (README proposal).
  DISK_WARN_BYTES: 20 * GB,
  DISK_BAD_BYTES: 5 * GB,
  // Nightly backups (owner decision 2026-09-30, electron/backup-service.js):
  // amber when the newest nightly copy is older than 36 h while the switch is
  // on, red past 4 days or when the last run failed.
  NIGHTLY_WARN_MS: 36 * 60 * 60 * 1000,
  NIGHTLY_BAD_MS: 4 * DAY_MS,
  // A configured, auto-syncing sheet whose last good push is older than this.
  SHEETS_STALE_DAYS: 7,
  // A scheduled run is "late" this long after the configured hour with none today.
  SCHEDULE_LATE_MS: 3 * 60 * 60 * 1000,
  // Runs closer together than this are one sweep (the strip draws sweeps).
  SWEEP_GAP_MS: 45 * 60 * 1000,
});

// The optional 'calendar' row (only once a calendar is connected) sits between sheets and backups; see buildStatus.
const ROW_ORDER = Object.freeze(['captures', 'schedule', 'sheets', 'backups', 'disk', 'app']);

// Rows that only exist on a Mac that captures (hidden for a reader).
const WRITER_ONLY_ROWS = Object.freeze(['captures', 'schedule']);

// ── small helpers ───────────────────────────────────────────────────────────

function _ms(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v instanceof Date) { const t = v.getTime(); return Number.isFinite(t) ? t : null; }
  if (typeof v === 'string' && v) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
}
function _iso(ms) { return ms === null || ms === undefined ? null : new Date(ms).toISOString(); }
function _num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function _str(v, max = 200) { return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null; }

/** { day:'YYYY-MM-DD', minutes } of an instant on the wall clock of `tz` (local when invalid/absent). */
function tzParts(ms, tz) {
  const d = new Date(ms);
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(d);
      const get = (t) => parts.find((p) => p.type === t);
      const y = get('year'); const m = get('month'); const da = get('day'); const h = get('hour'); const mi = get('minute');
      if (y && m && da && h && mi) {
        return { day: `${y.value}-${m.value}-${da.value}`, minutes: (Number(h.value) % 24) * 60 + Number(mi.value) };
      }
    } catch (_) { /* invalid tz: fall through to local */ }
  }
  const pad = (n) => String(n).padStart(2, '0');
  return { day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, minutes: d.getHours() * 60 + d.getMinutes() };
}

function _row(key, state, reason, extra = {}, problem = null) {
  return { key, state, reason: reason || null, problem: state === 'bad' ? (problem || null) : null, ...extra };
}

// ── captures & sign-ins ─────────────────────────────────────────────────────
// Summarised from the collection read model Connections already reads
// (presentation/collection/collector-status.js `loadCollectorStatus`). One
// line per account holder, each platform carrying one state. Never a
// per-platform freshness bar: that is Connections' job.

const AUTO_LANES = new Set(['auto', 'team']);

function _connState(c) {
  const run = c && c.latestRun ? c.latestRun : null;
  const signIn = !!(run && run.outcome === 'failed' && run.cause && run.cause.fix === 'sign_in');
  if (c.grade === 'missing') return { state: 'bad', signIn, due: false };
  if (signIn) return { state: 'warn', signIn, due: false };
  if (c.grade === 'incomplete') return { state: 'warn', signIn, due: true };
  if (c.grade === 'current') return { state: 'ok', signIn, due: false };
  return { state: 'off', signIn, due: false }; // stopped: neutral
}

function buildCapturesRow(collector) {
  const artists = collector && Array.isArray(collector.artists) ? collector.artists : null;
  if (!artists) return _row('captures', 'unknown', 'unreadable', { accounts: [] });
  const accounts = [];
  let signInCount = 0; let dueCount = 0; let missingCount = 0; let live = 0; let lastRunAt = null;
  let siteChangeCount = 0;
  for (const a of artists) {
    // Open capture site changes (collector-status health.siteChanges): a platform
    // changed how it serves the numbers. Counted per event, never per finding.
    const sc = a && a.health && Array.isArray(a.health.siteChanges) ? a.health.siteChanges : [];
    for (const x of sc) if (x && x.state === 'open') siteChangeCount += 1;
    const conns = [];
    for (const c of Array.isArray(a.connections) ? a.connections : []) {
      if (!c || !c.platformKey || c.enabled === false || !AUTO_LANES.has(c.lane)) continue;
      const s = _connState(c);
      live += 1;
      if (s.signIn) signInCount += 1;
      if (s.due) dueCount += 1;
      if (s.state === 'bad') missingCount += 1;
      const at = c.lastCollected && c.lastCollected.at ? _ms(c.lastCollected.at) : null;
      if (at !== null && (lastRunAt === null || at > lastRunAt)) lastRunAt = at;
      conns.push({
        key: String(c.key || `${c.lane}:${c.platformKey}`),
        platformKey: String(c.platformKey),
        base: typeof c.base === 'string' ? c.base : String(c.platformKey),
        handle: _str(c.handle, 80),
        persona: c.persona && c.persona.name ? { name: String(c.persona.name), primary: c.persona.primary === true } : null,
        state: s.state,
        signIn: s.signIn,
      });
    }
    if (conns.length) accounts.push({ accountId: String(a.accountId), name: String(a.name || ''), connections: conns });
  }
  const figure = { accounts, signInCount, dueCount, missingCount, siteChangeCount, lastRunAt: _iso(lastRunAt) };
  if (!live) return _row('captures', 'unknown', 'no_accounts', figure);
  if (missingCount > 0) {
    return _row('captures', 'bad', 'missing', figure, {
      key: 'captures:missing',
      line: missingCount === 1 ? 'An account has stopped collecting' : `${missingCount} accounts have stopped collecting`,
    });
  }
  if (signInCount > 0 || dueCount > 0) return _row('captures', 'warn', signInCount > 0 ? 'sign_in' : 'due', figure);
  if (siteChangeCount > 0) return _row('captures', 'warn', 'site_changed', figure);
  return _row('captures', 'ok', null, figure);
}

// ── schedule ────────────────────────────────────────────────────────────────
// `scheduledRuns` are scrape_runs rows of run_type 'scheduled' started in the
// last ~36 hours ({ startedAt, status }); they are collapsed into sweeps and
// placed on today's strip in the schedule's own timezone. The next run is the
// scheduler's stored instant (scheduler-state.json), only while the switch is on.

// 1.8.4 (owner ruling 2026-11-20, collector mode). With `collectorFacts`
// (electron/status-service.js readCollectorFacts) the row also answers "is
// sweeping healthy on the team's collector Mac?":
//   not_collector        off   this Mac does not sweep (calm; the collector does)
//   restart_pending      warn  the Collector switch changed; applies after a restart
//   collector_not_writer bad   switched to collector, but not the confirmed writer
//   collector_switch_off warn  the collector's "Automatic collection" is off
//   collector_manual     warn  the collector's schedule is set to manual
//   collector_role_stale bad   switched to collector; its 'writer' role was last
//                              confirmed by the server over 10 days ago
//   waiting_offline      warn  a sweep is owed and waits for the network
//   failed               bad   today's sweep failed (the state file says so)
//   missed               bad   the scheduled time passed by SCHEDULE_LATE_MS, no sweep
//   owed                 warn  this period's sweep ran, but an artist is still owed a
//                              successful sweep (e.g. an expired sign-in)
//   period_stale         warn  nothing is owed, yet the period started more than
//                              one cadence ago (the period arithmetic is off)
//   period_unconfirmed   warn  nothing is owed, but no sweep of this Mac started
//                              in this period (e.g. the clock was briefly ahead)
//   artist_excluded      warn  an artist is left out of the sweep
// Without `collectorFacts` the row is exactly what it was before.
const SKIP_CAUSES = Object.freeze({
  E_SCHED_OFFLINE: 'offline',
  E_SCHED_BUSY: 'busy',
  E_RESTORE_IN_PROGRESS: 'restoring',
  E_SCHED_NOT_WRITER: 'not_writer',
  E_SCHED_COLLECTOR_NOT_WRITER: 'not_writer',
  E_SCHED_COLLECTOR_ROLE_STALE: 'not_writer',
  E_SCHED_READER: 'not_writer',
});

function _collectorFigure(cf, schedulerState, nowMs, tz) {
  const st = schedulerState && typeof schedulerState === 'object' ? schedulerState : {};
  const today = tzParts(nowMs, tz).day;
  const last = st.lastAutoScrape && typeof st.lastAutoScrape === 'object' ? st.lastAutoScrape : null;
  const skip = st.lastSkippedRun && typeof st.lastSkippedRun === 'object' ? st.lastSkippedRun : null;
  // Round 5: a success recorded after a network failure or a skip (Run sweep
  // now, or a later sweep) means the Mac is no longer waiting for the network.
  const okTimes = [
    last && last.status === 'completed' ? _ms(st.lastRunMs) : null,
    st.lastManualSweep && st.lastManualSweep.status === 'completed' && st.lastManualSweep.network !== true ? _ms(st.lastManualSweep.at) : null,
    cf.sweepNow && typeof cf.sweepNow === 'object' ? _ms(cf.sweepNow.lastOkAt) : null,
    ...(Array.isArray(cf.artists) ? cf.artists.map((a) => _ms(a && a.lastOkAt)) : []),
  ].filter((v) => v !== null);
  const latestOk = okTimes.length ? Math.max(...okTimes) : null;
  const okAfter = (ms) => ms !== null && latestOk !== null && latestOk > ms;
  const lastFailure = last && last.status === 'failed'
    ? { at: _iso(_ms(last.failedAtMs)), network: last.network === true,
      today: (last.date === today || (_ms(last.failedAtMs) !== null && tzParts(_ms(last.failedAtMs), tz).day === today))
        && !(last.network === true && okAfter(_ms(last.failedAtMs))) }
    : null;
  // Round 5: `skip.date` is the Mac's local date; judged by its time in the
  // schedule's zone too (as lastFailure is), so a workspace zone a day apart
  // from the Mac no longer hides an offline skip.
  const skipToday = skip && (skip.date === today || (_ms(skip.at) !== null && tzParts(_ms(skip.at), tz).day === today));
  const skipCause = skip && skip.code && skipToday && !okAfter(_ms(skip.at)) ? (SKIP_CAUSES[skip.code] || 'other') : null;
  const artists = (Array.isArray(cf.artists) ? cf.artists : []).slice(0, 50).map((a) => ({
    name: _str(a && a.name, 80) || 'Unnamed artist',
    included: !(a && a.included === false),
    lastOkAt: _iso(_ms(a && a.lastOkAt)),
  }));
  return {
    source: cf.source === 'env' || cf.source === 'setting' ? cf.source : 'off',
    savedOn: cf.savedOn === true,
    writerRole: cf.writerRole === 'writer' || cf.writerRole === 'reader' ? cf.writerRole : null,
    roleStale: cf.roleStale === true,
    lastOkAt: _iso(_ms(st.lastRunMs && last && last.status === 'completed' ? st.lastRunMs : null)),
    lastFailure,
    skipCause,
    running: !!(last && last.status === 'running'),
    artists,
    sweepNow: cf.sweepNow && typeof cf.sweepNow === 'object'
      ? { allowed: cf.sweepNow.allowed === true, owed: (cf.sweepNow.owed || []).map((n) => _str(n, 80)).filter(Boolean), owedJustBefore: (Array.isArray(cf.sweepNow.owedJustBefore) ? cf.sweepNow.owedJustBefore : []).map((n) => _str(n, 80)).filter(Boolean), periodSwept: cf.sweepNow.periodSwept === true, periodStartAt: _iso(_ms(cf.sweepNow.periodStartAt)), lastOkAt: _iso(_ms(cf.sweepNow.lastOkAt)) }
      : null,
  };
}

function buildScheduleRow({ settings, schedulerState, scheduledRuns, nowMs, collectorFacts = null }) {
  const s = settings && typeof settings === 'object' ? settings : null;
  if (!s) return _row('schedule', 'unknown', 'unreadable', { runs: [] });
  const tz = _str(s.workspaceTimezone, 64) || _str(schedulerState && schedulerState.timezone, 64) || null;
  const enabled = s.autoScrapeEnabled === true;
  const hour = Number.isFinite(Number(s.autoScrapeHour)) ? Number(s.autoScrapeHour) : null;
  const now = tzParts(nowMs, tz);
  const starts = (Array.isArray(scheduledRuns) ? scheduledRuns : [])
    .map((r) => ({ ms: _ms(r && r.startedAt), ok: r && r.status !== 'failed' && r.status !== 'cancelled' }))
    .filter((r) => r.ms !== null && tzParts(r.ms, tz).day === now.day)
    .sort((a, b) => a.ms - b.ms);
  const sweeps = [];
  for (const r of starts) {
    const last = sweeps[sweeps.length - 1];
    if (last && r.ms - last.lastMs <= THRESHOLDS.SWEEP_GAP_MS) { last.lastMs = r.ms; last.ok = last.ok && r.ok; }
    else sweeps.push({ firstMs: r.ms, lastMs: r.ms, ok: r.ok });
  }
  const runs = sweeps.map((w) => ({ minutes: tzParts(w.firstMs, tz).minutes, ok: w.ok }));
  const nextMs = enabled && schedulerState && Number.isFinite(Number(schedulerState.nextScheduledAtMs))
    ? Number(schedulerState.nextScheduledAtMs) : null;
  const next = nextMs === null ? null : tzParts(nextMs, tz);
  const figure = {
    enabled, hour, timezone: tz, runs,
    nowMinutes: now.minutes,
    nextAt: _iso(nextMs),
    nextMinutes: next ? next.minutes : null,
    nextIsToday: next ? next.day === now.day : false,
  };
  const cf = collectorFacts && typeof collectorFacts === 'object' ? collectorFacts : null;
  if (cf) {
    const c = _collectorFigure(cf, schedulerState, nowMs, tz);
    figure.collector = c;
    const runsHere = c.source !== 'off';
    // A saved switch that differs from what this launch runs (env override aside).
    if (c.source !== 'env' && c.savedOn !== (c.source === 'setting')) {
      return _row('schedule', 'warn', 'restart_pending', figure);
    }
    if (!runsHere) return _row('schedule', 'off', 'not_collector', figure);
    // On the team's collector (the persisted switch, not the dev override) a
    // stopped schedule is a warning, never a calm grey "Off": after handoff
    // nobody else will notice that sweeps stopped.
    if (!enabled) return _row('schedule', c.source === 'setting' ? 'warn' : 'off', c.source === 'setting' ? 'collector_switch_off' : 'switch_off', figure);
    if (c.source === 'setting' && s.scrapingFrequency === 'manual') return _row('schedule', 'warn', 'collector_manual', figure);
    if (c.source === 'setting' && c.writerRole !== 'writer') {
      return _row('schedule', 'bad', c.roleStale ? 'collector_role_stale' : 'collector_not_writer', figure, { key: 'schedule:not_writer', line: 'Scheduled sweeps are not running on this Mac' });
    }
    if (!c.running && ((c.lastFailure && c.lastFailure.today && c.lastFailure.network) || c.skipCause === 'offline')) {
      return _row('schedule', 'warn', 'waiting_offline', figure);
    }
    if (runs.length && runs.every((r) => !r.ok)) {
      return _row('schedule', 'bad', 'failed', figure, { key: 'schedule:failed', line: 'Today’s scheduled collection failed' });
    }
    if (!c.running && c.lastFailure && c.lastFailure.today) {
      return _row('schedule', 'bad', 'failed', figure, { key: 'schedule:failed', line: 'Today’s scheduled collection failed' });
    }
    if (!c.running && nextMs !== null && nowMs > nextMs + THRESHOLDS.SCHEDULE_LATE_MS) {
      return _row('schedule', 'bad', 'missed', figure, { key: 'schedule:missed', line: 'A scheduled sweep was missed' });
    }
    // Defence in depth (1.8.4 fix): this period's scheduled time passed, no sweep
    // ran in it, an artist is still owed, yet the target already points at a
    // later time — the period was dropped (the old empty-sweep close did this).
    // A Mac that never swept is a first enable, not a miss. Round 4: "ever
    // swept" also reads the latest recorded success — the run ledger's per
    // artist (c.artists[].lastOkAt) and main's merged per-platform record
    // (sweepNow.lastOkAt) — when the state file has no lastRunMs: a lost or
    // reset scheduler-state.json otherwise hid a missed period.
    const periodStart = c.sweepNow ? _ms(c.sweepNow.periodStartAt) : null;
    const ledgerLast = [...c.artists.map((a) => a.lastOkAt), c.sweepNow ? c.sweepNow.lastOkAt : null]
      .reduce((m, x) => { const v = _ms(x); return v !== null && (m === null || v > m) ? v : m; }, null);
    const stateLast = _ms(schedulerState && schedulerState.lastRunMs);
    const everSwept = stateLast !== null || ledgerLast !== null;
    if (!c.running && everSwept && c.sweepNow && !c.sweepNow.periodSwept && c.sweepNow.owed.length
      && periodStart !== null && nowMs > periodStart + THRESHOLDS.SCHEDULE_LATE_MS && (nextMs === null || nextMs > nowMs)) {
      return _row('schedule', 'bad', 'missed', figure, { key: 'schedule:missed', line: 'A scheduled sweep was missed' });
    }
    // Defence in depth (round 3): "nothing owed" read against a period that
    // started more than one full cadence ago means the period arithmetic is
    // wrong (a time-zone fault once did this) and a day may have been skipped
    // silently. Never calm then.
    const cadenceMs = s.scrapingFrequency === 'weekly' ? 7 * 86400000 : (s.scrapingFrequency === 'daily' ? 86400000 : null);
    if (!c.running && cadenceMs !== null && c.sweepNow && c.sweepNow.owed.length === 0
      && periodStart !== null && nowMs - periodStart > cadenceMs + 2 * 3600000) {
      return _row('schedule', 'warn', 'period_stale', figure, { key: 'schedule:period_stale', line: 'The schedule may have skipped a sweep' });
    }
    // Round 4: nothing is owed, yet no sweep of this Mac started in this period
    // (neither the schedule's nor Run sweep now) well after it began. The only
    // record of the period's success is one this Mac did not make in it — a
    // clock that was briefly ahead leaves exactly this. The scheduler does not
    // sweep again (never over-collect); Status says so instead of reading OK.
    const lastTry = stateLast !== null ? stateLast : ledgerLast;
    if (!c.running && everSwept && c.sweepNow && c.sweepNow.owed.length === 0 && !c.sweepNow.periodSwept
      && periodStart !== null && nowMs > periodStart + THRESHOLDS.SCHEDULE_LATE_MS && !(lastTry !== null && lastTry >= periodStart)) {
      return _row('schedule', 'warn', 'period_unconfirmed', figure, { key: 'schedule:period_unconfirmed', line: 'No sweep is recorded on this Mac for this period' });
    }
    if (c.sweepNow && c.sweepNow.periodSwept && c.sweepNow.owed.length && !c.running) {
      return _row('schedule', 'warn', 'owed', figure);
    }
    if (runs.some((r) => !r.ok)) return _row('schedule', 'warn', 'partial', figure);
    if (c.artists.some((a) => !a.included)) return _row('schedule', 'warn', 'artist_excluded', figure);
    return _row('schedule', 'ok', null, figure);
  }
  if (!enabled) return _row('schedule', 'off', 'switch_off', figure);
  if (runs.length && runs.every((r) => !r.ok)) {
    return _row('schedule', 'bad', 'failed', figure, { key: 'schedule:failed', line: 'Today’s scheduled collection failed' });
  }
  if (runs.some((r) => !r.ok)) return _row('schedule', 'warn', 'partial', figure);
  if (!runs.length && hour !== null && now.minutes >= hour * 60 + THRESHOLDS.SCHEDULE_LATE_MS / 60000) {
    return _row('schedule', 'warn', 'late', figure);
  }
  return _row('schedule', 'ok', null, figure);
}

// ── Google Sheets mirror ────────────────────────────────────────────────────
// The last push result and time from sheets-sync-state.json (recorded after
// every real auto/manual sync). No per-day history is recorded today, so none
// is drawn.

function buildSheetsRow({ settings, last, nowMs }) {
  const s = settings && typeof settings === 'object' ? settings : null;
  if (!s) return _row('sheets', 'unknown', 'unreadable', { configured: null, autoSync: null, last: null });
  const configured = !!(_str(s.sheetsServiceAccountJsonPath) && _str(s.sheetsSpreadsheetId));
  const autoSync = s.sheetsAutoSyncEnabled === true;
  const l = last && typeof last === 'object' && _ms(last.at) !== null
    ? {
      at: _iso(_ms(last.at)), ok: last.ok === true,
      failedCount: Number.isFinite(Number(last.failedCount)) ? Number(last.failedCount) : 0,
      error: _str(last.error, 160),
    }
    : null;
  const figure = { configured, autoSync, last: l };
  if (!configured) return _row('sheets', 'off', 'not_connected', figure);
  if (!l) return _row('sheets', 'unknown', 'never_synced', figure);
  if (!l.ok) return _row('sheets', 'bad', 'failed', figure, { key: 'sheets:failed', line: 'Google Sheets stopped updating' });
  if (autoSync && nowMs - _ms(l.at) > THRESHOLDS.SHEETS_STALE_DAYS * DAY_MS) return _row('sheets', 'warn', 'stale', figure);
  return _row('sheets', 'ok', null, figure);
}

// ── backups ─────────────────────────────────────────────────────────────────
// `backups` = { newest: { name, at, bytes, tag }|null, count,
//   nightly: { enabled, lastAt, count, totalBytes, lastResult, lastAttemptAt }|null }|null
// (null when the directory could not be read). The job itself lives in the
// main process (electron/backup-service.js); this only reads its outcome.

function buildBackupsRow({ backups, nowMs }) {
  if (!backups || typeof backups !== 'object') return _row('backups', 'unknown', 'unreadable', { newest: null, count: null, nightly: null });
  const n = backups.newest && _ms(backups.newest.at) !== null ? backups.newest : null;
  const newest = n ? { at: _iso(_ms(n.at)), bytes: _num(n.bytes), tag: _str(n.tag, 40) } : null;
  const ns = backups.nightly && typeof backups.nightly === 'object' ? backups.nightly : null;
  const nightly = ns ? {
    enabled: ns.enabled !== false,
    lastAt: _iso(_ms(ns.lastAt)),
    count: _num(ns.count) === null ? 0 : ns.count,
    totalBytes: _num(ns.totalBytes),
    lastResult: ['ok', 'failed', 'skipped_low_disk'].includes(ns.lastResult) ? ns.lastResult : null,
  } : null;
  const figure = { newest, count: Number.isFinite(Number(backups.count)) ? Number(backups.count) : 0, nightly };
  const badProblem = { key: 'backups:nightly', line: 'Nightly backups have stopped' };
  if (nightly && nightly.enabled) {
    const age = nightly.lastAt ? nowMs - _ms(nightly.lastAt) : null;
    if (nightly.lastResult === 'failed') return _row('backups', 'bad', 'nightly_failed', figure, badProblem);
    if (age !== null && age > THRESHOLDS.NIGHTLY_BAD_MS) return _row('backups', 'bad', 'nightly_old', figure, badProblem);
    if (age !== null && age > THRESHOLDS.NIGHTLY_WARN_MS) return _row('backups', 'warn', 'nightly_late', figure);
    if (nightly.lastResult === 'skipped_low_disk') return _row('backups', 'warn', 'low_disk', figure);
    if (age === null) return _row('backups', 'warn', newest ? 'nightly_pending' : 'none', figure);
    return _row('backups', 'ok', null, figure);
  }
  if (!newest) return _row('backups', nightly ? 'off' : 'warn', nightly ? 'nightly_off' : 'none', figure);
  if (nightly && !nightly.enabled) return _row('backups', 'off', 'nightly_off', figure);
  return _row('backups', 'ok', null, figure);
}

// ── disk ────────────────────────────────────────────────────────────────────
// `disk` = { freeBytes, totalBytes, appDataBytes }, each null when unreadable.

function buildDiskRow({ disk }) {
  const d = disk && typeof disk === 'object' ? disk : {};
  const freeBytes = _num(d.freeBytes);
  const totalBytes = _num(d.totalBytes);
  // appDataTruncated: the size walk hit its entry budget, so the figure is a floor (shown with ≈).
  const figure = { freeBytes, totalBytes, appDataBytes: _num(d.appDataBytes), appDataTruncated: d.appDataTruncated === true };
  if (freeBytes === null) return _row('disk', 'unknown', 'unreadable', figure);
  if (freeBytes < THRESHOLDS.DISK_BAD_BYTES) {
    return _row('disk', 'bad', 'very_low', figure, { key: 'disk:low', line: 'This Mac is almost out of disk space' });
  }
  if (freeBytes < THRESHOLDS.DISK_WARN_BYTES) return _row('disk', 'warn', 'low', figure);
  return _row('disk', 'ok', null, figure);
}

// ── Google Calendar ─────────────────────────────────────────────────────────
// `calendar` = calendarStatus() ({ available, connected, sources[], needsReauth,
// lastReadAt }). The row exists only once a calendar is connected: a Mac that
// never connected one has nothing to report (buildStatus omits it, so the
// default row list is unchanged). A sign-in Google refused is amber, not red:
// it never raises a Mac notification, the Status row and the Calendar header ask.

const CALENDAR_STALE_MS = 2 * 24 * 3600 * 1000;

function buildCalendarRow({ calendar, nowMs }) {
  const c = calendar && typeof calendar === 'object' ? calendar : null;
  if (!c || c.available === false || c.connected !== true) return null;
  const srcs = Array.isArray(c.sources) ? c.sources.filter((x) => x && x.enabled) : [];
  const figure = { lastReadAt: _iso(_ms(c.lastReadAt)), calendars: srcs.length };
  if (typeof c.configured === 'boolean') figure.configured = c.configured;
  // calendarStatus().needsReauth counts ticked sources only: the same answer the Calendar header
  // and Settings give (an unticked source is never read again, so its old flag is stale).
  if (c.needsReauth === true) return _row('calendar', 'warn', 'needs_reauth', figure);
  if (srcs.length === 0) return _row('calendar', 'ok', 'none_ticked', figure);
  if (srcs.some((x) => x.lastError)) return _row('calendar', 'warn', 'read_failed', figure);
  const now = _ms(nowMs);
  const last = _ms(c.lastReadAt);
  if (last === null) return _row('calendar', 'ok', 'not_read_yet', figure);
  // Calendar reads only when opened, so an old read is neutral, not a fault.
  if (now !== null && now - last > CALENDAR_STALE_MS) return _row('calendar', 'ok', 'stale', figure);
  return _row('calendar', 'ok', null, figure);
}

// ── app version & updates ───────────────────────────────────────────────────
// `updater` = getUpdaterStatusSnapshot() ({ updatesDisabled, state,
// latestVersion, currentVersion, mode }).

function buildAppRow({ updater, version }) {
  const u = updater && typeof updater === 'object' ? updater : null;
  const current = _str(u && u.currentVersion, 40) || _str(version, 40);
  if (!current) return _row('app', 'unknown', 'unreadable', { version: null, latestVersion: null, updater: null });
  const state = u ? String(u.state || 'idle') : 'idle';
  const latest = _str(u && u.latestVersion, 40);
  const figure = { version: current, latestVersion: latest, updater: u ? state : null };
  if (!u) return _row('app', 'unknown', 'updater_unreadable', figure);
  if (u.updatesDisabled === true || state === 'disabled') return _row('app', 'off', 'updates_off', figure);
  if (state === 'downloaded') return _row('app', 'warn', 'update_ready', figure);
  if (state === 'available') return _row('app', 'warn', 'update_available', figure);
  if (state === 'error') return _row('app', 'warn', 'check_failed', figure);
  if (state === 'downloading') return _row('app', 'ok', 'downloading', figure);
  if (state === 'checking') return _row('app', 'ok', 'checking', figure);
  return _row('app', 'ok', null, figure);
}

// ── assemble ────────────────────────────────────────────────────────────────

/**
 * buildStatus(facts) → { generatedAt, rows[] } in ROW_ORDER (the optional calendar row sits between sheets and backups).
 * facts: { nowMs, settings, collector, schedulerState, scheduledRuns,
 *          sheetsLast, calendar, backups, disk, updater, version }
 */
function buildStatus(facts = {}) {
  const nowMs = _ms(facts.nowMs) !== null ? _ms(facts.nowMs) : Date.now();
  const rows = [
    buildCapturesRow(facts.collector),
    buildScheduleRow({ settings: facts.settings, schedulerState: facts.schedulerState, scheduledRuns: facts.scheduledRuns, nowMs, collectorFacts: facts.collectorFacts || null }),
    buildSheetsRow({ settings: facts.settings, last: facts.sheetsLast, nowMs }),
    buildCalendarRow({ calendar: facts.calendar, nowMs }),
    buildBackupsRow({ backups: facts.backups, nowMs }),
    buildDiskRow({ disk: facts.disk }),
    buildAppRow({ updater: facts.updater, version: facts.version }),
  ].filter(Boolean);
  return { generatedAt: _iso(nowMs), rows };
}

/** The red rows' problems, minus rows a reader Mac does not have. */
function problemsOf(status, { role = 'writer' } = {}) {
  const rows = status && Array.isArray(status.rows) ? status.rows : [];
  const out = [];
  for (const r of rows) {
    if (!r || r.state !== 'bad' || !r.problem || !r.problem.key) continue;
    if (role === 'reader' && WRITER_ONLY_ROWS.includes(r.key)) continue;
    out.push({ rowKey: r.key, key: r.problem.key, line: r.problem.line });
  }
  return out;
}

module.exports = {
  buildStatus,
  buildCapturesRow,
  buildScheduleRow,
  buildSheetsRow,
  buildBackupsRow,
  buildDiskRow,
  buildCalendarRow,
  buildAppRow,
  problemsOf,
  tzParts,
  THRESHOLDS,
  ROW_ORDER,
  WRITER_ONLY_ROWS,
};
