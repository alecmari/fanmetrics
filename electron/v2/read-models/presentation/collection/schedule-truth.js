'use strict';

// presentation/collection/schedule-truth.js — "When collection runs", told
// from what happened (DESIGN-1.6 §1.7 "Schedule card", §5.8 side card;
// DATA-BLUEPRINT §6.6; unit 0.13, optimize-16 w1a, 2026-09-25).
//
// THE RULE. Each artist's schedule sentence is DERIVED from scrape_runs.run_type
// ('scheduled' child runs vs team-run sweeps), read together with the settings
// switches (autoScrapeEnabled, autoScrapeHour, autoScrapePerArtist) and
// scheduler-state.json. Never labelled by guesswork:
//   - no "catch-up", "boot" or other cause label: no run records why it started;
//   - when the setting and the behaviour disagree, that is a WARNING that states
//     both facts ("The main switch reads off, but scheduled runs happened on
//     Sep 21, 22, 23 and 24"), never an explanation;
//   - no roadmap copy.
//
// On the clone (2026-09-25): autoScrapeEnabled=false, Elias excluded
// (autoScrapePerArtist false), Delia included by default (no key), and
// scheduled runs for Delia on Sep 21, 22, 23 and 24 — so the card warns.
//
// Read-only. Settings and scheduler state are INJECTED (the IPC layer, unit
// 1.9, reads them from the store and userData); `readSchedulerStateFile` only
// reads a JSON file. Nothing here writes, schedules or starts anything.

const fs = require('node:fs');
const cs = require('./collector-status.js');

const { ctDay, ctClock, dayDiff, fmtDay, fmtDayList, cadenceWords, _all, _dbOrDefault } = cs;

/** Scheduled runs this recent count as "happening". */
const RECENT_DAYS = 7;
/** A start within this many minutes of the configured hour reads as "at {hour}". */
const ON_TIME_MINUTES = 30;
/** How many sweep days a by-hand sentence lists. */
const LIST_DAYS = 5;

/** Read scheduler-state.json read-only. null when absent or unreadable. */
function readSchedulerStateFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : null;
  } catch (_) {
    return null;
  }
}

/** "11:00 AM", "1:03 PM" from "HH:MM". */
function clock12(hm) {
  if (typeof hm !== 'string' || !/^\d{2}:\d{2}$/.test(hm)) return null;
  const h = Number(hm.slice(0, 2));
  const m = hm.slice(3);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${suffix}`;
}

function _minutes(hm) { return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3)); }

/** "Sep 21, 22, 23 and 24" — a list for a sentence. */
function _andList(days, refDay) {
  const s = fmtDayList(days, refDay);
  const i = s.lastIndexOf(', ');
  return i === -1 ? s : `${s.slice(0, i)} and ${s.slice(i + 2)}`;
}

function _includedBySetting(settings, accountId) {
  const per = settings && settings.autoScrapePerArtist && typeof settings.autoScrapePerArtist === 'object'
    ? settings.autoScrapePerArtist : null;
  if (per && Object.prototype.hasOwnProperty.call(per, accountId)) {
    return { included: !!per[accountId], basis: 'setting' };
  }
  // scraper-runner getAutoScrapeConfig: an artist with no entry is included.
  return settings ? { included: true, basis: 'default' } : { included: null, basis: null };
}

/**
 * buildArtistSchedule({ accountId, name, runs, connectionCount, now, settings, schedulerState })
 * Pure. `runs` are the artist's non-comment scrape_runs rows.
 */
function buildArtistSchedule({ accountId, name, runs = [], connectionCount = null, now, settings = null, schedulerState = null, warningsByRun = null }) {
  const setting = _includedBySetting(settings, accountId);
  const hour = settings && Number.isFinite(Number(settings.autoScrapeHour)) ? Number(settings.autoScrapeHour) : null;
  const scheduledRuns = runs.filter((r) => r.run_type === 'scheduled');
  const scheduledDays = Array.from(new Set(scheduledRuns.map((r) => ctDay(r.started_at)).filter(Boolean))).sort();
  const recentScheduled = scheduledDays.filter((d) => now && dayDiff(d, now) <= RECENT_DAYS);
  const cadence = cs.artistCadence(runs, { now, connectionCount });
  const manualSweeps = cadence.sweepDays.filter((d) => !scheduledDays.includes(d) && now && dayDiff(d, now) <= 90);

  // earliest scheduled start per day, Central clock
  const firstStart = new Map();
  for (const r of scheduledRuns) {
    const d = ctDay(r.started_at);
    if (!d || !recentScheduled.includes(d)) continue;
    const c = ctClock(r.started_at);
    if (c && (!firstStart.has(d) || c < firstStart.get(d))) firstStart.set(d, c);
  }
  const starts = Array.from(firstStart.values()).sort();
  let atWords = null;
  if (starts.length) {
    const onTime = hour !== null && starts.every((c) => Math.abs(_minutes(c) - hour * 60) <= ON_TIME_MINUTES);
    if (onTime) atWords = `at ${clock12(`${String(hour).padStart(2, '0')}:00`)} CT`;
    else if (starts.length === 1 || starts[0] === starts[starts.length - 1]) atWords = `at ${clock12(starts[0])} CT`;
    else atWords = `starting between ${clock12(starts[0])} and ${clock12(starts[starts.length - 1])} CT`;
  }

  // the newest scheduled day's outcome, per connection
  let lastScheduled = null;
  if (recentScheduled.length) {
    const day = recentScheduled[recentScheduled.length - 1];
    const dayRuns = scheduledRuns.filter((r) => ctDay(r.started_at) === day && r.platform_key);
    const graded = dayRuns.map((r) => cs.gradeRun(r, warningsByRun ? (warningsByRun.get(r.id) || []) : []));
    const succeeded = graded.filter((g) => g.status === 'success').length;
    lastScheduled = {
      day,
      total: graded.length,
      succeeded,
      failed: graded.filter((g) => g.outcome === 'failed').map((g) => ({ platformKey: g.platformKey, cause: g.cause })),
      partial: graded.filter((g) => g.outcome === 'partial').map((g) => ({ platformKey: g.platformKey, n: g.sample.n, of: g.sample.of })),
    };
  }

  const behaviour = recentScheduled.length ? 'scheduled' : (manualSweeps.length ? 'by_hand' : 'none');
  const expectedDays = cadence.expectedDays;

  let next = null;
  if (settings && settings.autoScrapeEnabled === true && setting.included && schedulerState
    && Number.isFinite(Number(schedulerState.nextScheduledAtMs))) {
    const at = new Date(Number(schedulerState.nextScheduledAtMs)).toISOString();
    next = { at, day: ctDay(at), clock: ctClock(at) };
  }

  // the sentence
  let line;
  if (behaviour === 'scheduled') {
    line = `${name}: collected automatically ${atWords || ''} (${fmtDayList(recentScheduled, now)})`.replace(/ +\(/, ' (');
    if (next) line += `; next ${next.day === now ? 'today' : fmtDay(next.day, now)} ${clock12(next.clock)}`;
    line += '.';
  } else if (behaviour === 'by_hand') {
    const shown = manualSweeps.slice(-LIST_DAYS);
    const how = cadenceWords(expectedDays);
    line = `${name}: ${setting.included === false ? 'not in scheduled collection; ' : ''}collected when the team runs it${how ? `, about ${how}` : ''} (${fmtDayList(shown, now)}).`;
  } else {
    line = `${name}: no collection runs recorded.`;
  }
  let outcomeLine = null;
  if (lastScheduled) {
    outcomeLine = `${fmtDay(lastScheduled.day, now)}: ${lastScheduled.succeeded} of ${lastScheduled.total} succeeded`;
    for (const p of lastScheduled.partial) outcomeLine += `; ${cs.serviceLabel(p.platformKey)} read ${p.n} of ${p.of} ${cs.CONSTANTS.SAMPLE_NOUN[cs.baseOf(p.platformKey)] || 'items'}`;
    for (const f of lastScheduled.failed) outcomeLine += `; ${cs.serviceLabel(f.platformKey)} failed (${f.cause ? f.cause.plain : cs.CONSTANTS.NO_CAUSE})`;
    outcomeLine += '.';
  }

  const warnings = [];
  if (setting.included === false && recentScheduled.length) {
    warnings.push({
      code: 'excluded_but_scheduled',
      line: `${name} is switched out of scheduled collection, but scheduled runs for ${name} happened on ${_andList(recentScheduled, now)}.`,
    });
  }
  if (settings && settings.autoScrapeEnabled === true && setting.included && !recentScheduled.length) {
    const lastDay = scheduledDays.length ? scheduledDays[scheduledDays.length - 1] : null;
    warnings.push({
      code: 'scheduled_but_no_runs',
      line: lastDay
        ? `Scheduled collection is on for ${name}, but no scheduled run has been recorded since ${fmtDay(lastDay, now)}.`
        : `Scheduled collection is on for ${name}, but no scheduled run has been recorded.`,
    });
  }

  return {
    accountId,
    name,
    includedBySetting: setting.included,
    includedBasis: setting.basis,
    behaviour,
    scheduledDays: recentScheduled,
    lastScheduledDay: scheduledDays.length ? scheduledDays[scheduledDays.length - 1] : null,
    startClocks: starts,
    atWords,
    manualDays: manualSweeps.slice(-LIST_DAYS),
    expectedDays,
    expectedWords: cadenceWords(expectedDays),
    lastScheduled,
    next,
    line,
    outcomeLine,
    warnings,
  };
}

/**
 * buildScheduleTruth({ now, settings, schedulerState, artists, umbrellaRuns, heartbeatPeers })
 * Pure. `artists` are buildArtistSchedule inputs.
 */
function buildScheduleTruth({ now, settings = null, schedulerState = null, artists = [], umbrellaRuns = [], devices = null } = {}) {
  const perArtist = artists.map((a) => buildArtistSchedule({ ...a, now, settings, schedulerState }));
  const switchOn = settings ? settings.autoScrapeEnabled === true : null;
  const hour = settings && Number.isFinite(Number(settings.autoScrapeHour)) ? Number(settings.autoScrapeHour) : null;
  const timezone = (settings && typeof settings.workspaceTimezone === 'string' && settings.workspaceTimezone)
    || (schedulerState && typeof schedulerState.timezone === 'string' && schedulerState.timezone) || null;

  const umbrellaDays = Array.from(new Set(umbrellaRuns.filter((r) => r.run_type === 'scheduled')
    .map((r) => ctDay(r.started_at)).filter(Boolean))).sort();
  const recentUmbrella = umbrellaDays.filter((d) => now && dayDiff(d, now) <= RECENT_DAYS);
  const recentAny = Array.from(new Set([...recentUmbrella, ...perArtist.flatMap((a) => a.scheduledDays)])).sort();

  const warnings = [];
  if (switchOn === false && recentAny.length) {
    warnings.push({
      code: 'switch_off_but_scheduled_runs',
      line: `The main switch reads off, but scheduled runs happened on ${_andList(recentAny, now)}. Check Settings › Schedule.`,
      days: recentAny,
    });
  }
  for (const a of perArtist) for (const w of a.warnings) warnings.push({ ...w, accountId: a.accountId });

  const lastState = schedulerState && schedulerState.lastAutoScrape && typeof schedulerState.lastAutoScrape === 'object'
    ? schedulerState.lastAutoScrape : null;
  const scheduler = schedulerState ? {
    lastRunDay: typeof schedulerState.lastRunDate === 'string' ? schedulerState.lastRunDate : null,
    lastRunAt: Number.isFinite(Number(schedulerState.lastRunMs)) ? new Date(Number(schedulerState.lastRunMs)).toISOString() : null,
    lastStatus: lastState && typeof lastState.status === 'string' ? lastState.status : null,
    nextAt: Number.isFinite(Number(schedulerState.nextScheduledAtMs)) ? new Date(Number(schedulerState.nextScheduledAtMs)).toISOString() : null,
    cadence: typeof schedulerState.cadence === 'string' ? schedulerState.cadence : null,
    timezone: typeof schedulerState.timezone === 'string' ? schedulerState.timezone : null,
    // The scheduler only fires while the switch is on; a stored next time is
    // not a promise when it is off.
    nextIsLive: switchOn === true,
  } : null;

  return {
    now,
    switch: { on: switchOn, hour, hourWords: hour !== null ? clock12(`${String(hour).padStart(2, '0')}:00`) : null, timezone },
    scheduler,
    sharedClock: true,
    sharedClockLine: 'All platforms share one daily clock.',
    devices,
    artists: perArtist,
    warnings,
  };
}

/**
 * loadScheduleTruth({ db, now, settings, schedulerState, schedulerStatePath, accountId })
 */
function loadScheduleTruth(opts = {}) {
  const db = _dbOrDefault(opts.db);
  if (!db) return buildScheduleTruth({ now: null });
  const clock = cs.resolveNow(db, opts.now);
  const schedulerState = opts.schedulerState || (opts.schedulerStatePath ? readSchedulerStateFile(opts.schedulerStatePath) : null);
  const settings = opts.settings && typeof opts.settings === 'object' ? opts.settings : null;
  const artists = cs.liveArtists(db, opts.accountId || null).map((a) => {
    const facts = cs.readCollectionFacts(db, a.accountId, { now: clock.now });
    const warningsByRun = new Map();
    for (const w of facts.warnings) {
      if (!warningsByRun.has(w.run_id)) warningsByRun.set(w.run_id, []);
      warningsByRun.get(w.run_id).push(w);
    }
    return {
      accountId: a.accountId,
      name: a.name,
      runs: facts.runs,
      connectionCount: facts.platforms.filter((p) => p.enabled !== 0).length,
      warningsByRun,
    };
  });
  const umbrellaRuns = _all(db, `SELECT id, run_type, status, started_at, finished_at, meta_json
    FROM scrape_runs WHERE account_id IS NULL AND run_type IN ('scheduled', 'bulk') ORDER BY started_at`);
  // Which devices produced the heartbeats: "this Mac is the only source" is a fact only when every heartbeat is local.
  const local = cs._get(db, "SELECT peer_id FROM sync_local_identity WHERE id = 'self'");
  const peers = _all(db, 'SELECT DISTINCT peer_id FROM connection_freshness');
  const localIds = new Set(['local-self', local ? local.peer_id : null].filter(Boolean));
  const others = peers.filter((p) => !localIds.has(p.peer_id)).length;
  const teamSync = settings ? settings.teamSyncEnabled === true : null;
  const devices = {
    teamSync,
    otherDevices: others,
    line: others === 0
      ? `${teamSync === false ? 'Team sync off · ' : ''}this Mac is the only source of these numbers.`
      : `${others} other ${others === 1 ? 'Mac has' : 'Macs have'} sent collection records here.`,
  };
  return { ...buildScheduleTruth({ now: clock.now, settings, schedulerState, artists, umbrellaRuns, devices }), nowBasis: clock.basis };
}

module.exports = {
  loadScheduleTruth,
  buildScheduleTruth,
  buildArtistSchedule,
  readSchedulerStateFile,
  clock12,
  CONSTANTS: Object.freeze({ RECENT_DAYS, ON_TIME_MINUTES, LIST_DAYS }),
};
