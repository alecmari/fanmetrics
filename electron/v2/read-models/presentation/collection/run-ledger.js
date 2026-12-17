'use strict';

// presentation/collection/run-ledger.js — an honest run history (DESIGN-1.6
// §1.7 "Run history", §5.8; DATA-BLUEPRINT §6.7; unit 0.13, optimize-16 w1a,
// 2026-09-25).
//
// What it gives, per artist and connection:
//   - the LATEST run per connection, however old (Spotify's Jun 12 failure is
//     never beyond the horizon);
//   - OUTAGES: a run of failed attempts on one connection with no success in
//     between, from the first failure to the next success (the recovery).
//     Cancelled runs neither open nor close an outage ("interrupted: not a
//     failure, not a capture"). Titles lead with the outcome;
//   - QUIET SPANS: stretches with no run of any kind for the artist, longer
//     than twice the artist's usual interval ("No runs recorded Sep 15–20");
//   - ACKNOWLEDGEMENTS split three ways, never the bare word: cleared
//     automatically (acknowledged_at equals, within a minute, the finish of a
//     later success on the same exact connection: write-models/scrape-runs.js
//     AUTO-CALM), dismissed by you (any other acknowledgement), still open;
//   - UMBRELLA runs with no artist, labelled "Scheduled run (all included
//     artists)" with their child runs;
//   - RUN DETAIL on every graded run (collector-status gradeRun): its type,
//     commentsFailed, its duration with "close to the 5-minute limit" when
//     within 15%, and a browser read's step strip when it recorded one;
//   - HEALTH (§6.8, collector-status healthFacts): standing facts on their
//     connection, canary day marks, and an attention count that leaves out
//     events which cleared automatically.
//
// The real record this reproduces (clone, Elias Thorne · instagram_2, the
// MrSynthman account): failed Jul 20 – Aug 6 (3 with no recorded cause, then
// "sign-in needed" from Jul 27), no runs Aug 7–12, recovered Aug 13 with a full
// sample: one outage, Jul 20 – Aug 13, 24 days. It failed again on Aug 18
// (8 sign-in failures in 40 minutes) and recovered the same day. The
// "sign-in needed ×19, Jul 27 → Aug 18" figure is the cause count across both
// outages; the ledger never joins them across the Aug 13–14 successes.
//
// No guessed causes: a failure with no recorded code says "no cause recorded".
// No "you fixed it": nothing records who fixed a sign-in, only when a run
// succeeded again. Read-only; no IPC (unit 1.9 wires `collection:ledger`).

const cs = require('./collector-status.js');

const { ctDay, addDays, dayDiff, weekStart, fmtDay, fmtWindow, _all, _json, _dbOrDefault } = cs;

/** An acknowledgement this close to a later success's finish was that success's auto-calm. */
const AUTO_CLEAR_TOLERANCE_MS = 60 * 1000;
/** A gap between attempts inside an outage longer than this is named ("no runs Aug 7–12"). */
const NO_RUN_GAP_DAYS = 2;
const DEFAULT_WEEKS = 12;

function _ms(iso) { const t = Date.parse(String(iso || '')); return Number.isFinite(t) ? t : null; }

/** 'auto' | 'dismissed' | 'open' for one failed run. */
function ackKind(run, laterSuccesses) {
  if (!run || !run.acknowledged_at) return 'open';
  const ack = _ms(run.acknowledged_at);
  if (ack === null) return 'dismissed';
  for (const s of laterSuccesses) {
    const fin = _ms(s.finished_at);
    if (fin !== null && Math.abs(fin - ack) <= AUTO_CLEAR_TOLERANCE_MS) return 'auto';
  }
  return 'dismissed';
}

function connectionLabel(conn) {
  const svc = conn.base === 'spotify' && conn.label ? conn.label : cs.serviceLabel(conn.platformKey);
  if (conn.persona && !conn.persona.primary) return `${svc} (${conn.persona.name})`;
  return svc;
}

function _causeSummary(failures) {
  const m = new Map();
  for (const g of failures) {
    const plain = g.cause ? g.cause.plain : cs.CONSTANTS.NO_CAUSE;
    if (!m.has(plain)) m.set(plain, { plain, codes: new Set(), n: 0, from: g.day, to: g.day, recorded: !!(g.cause && g.cause.recorded) });
    const e = m.get(plain);
    e.n += 1;
    if (g.cause && g.cause.code) e.codes.add(g.cause.code);
    if (g.day < e.from) e.from = g.day;
    if (g.day > e.to) e.to = g.day;
  }
  return Array.from(m.values()).map((e) => ({ ...e, codes: Array.from(e.codes).sort() }))
    .sort((a, b) => b.n - a.n || String(b.to).localeCompare(String(a.to)));
}

/**
 * buildConnectionLedger({ runs, warningsByRun, metaByRun, now, label }) → { latest, lastSuccess, outages, cancelled, acks }
 * Pure over one connection's non-comment runs, oldest first. `metaByRun`
 * (collector-status runMetaByRun) adds each run's duration and browser step
 * strip to the run detail (DATA-BLUEPRINT §6.7).
 */
function buildConnectionLedger({ runs = [], warningsByRun = new Map(), metaByRun = new Map(), now = null, label = '' } = {}) {
  const sorted = runs.slice().sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
  const meta = (r) => (metaByRun && metaByRun.get(r.id)) || null;
  const graded = sorted.map((r) => ({ run: r, g: cs.gradeRun(r, warningsByRun.get(r.id) || [], meta(r)) }));
  const outages = [];
  let open = null;
  let cancelled = 0;
  for (const { run, g } of graded) {
    if (g.status === 'failed') {
      if (!open) open = { failures: [], runs: [], cancelledDuring: 0 };
      open.failures.push(g);
      open.runs.push(run);
    } else if (g.status === 'cancelled') {
      cancelled += 1;
      if (open) open.cancelledDuring += 1;
    } else if (g.status === 'success') {
      if (open) { outages.push({ ...open, recovery: g }); open = null; }
    }
  }
  if (open) outages.push({ ...open, recovery: null });

  const successes = sorted.filter((r) => r.status === 'success');
  const acks = { auto: 0, dismissed: 0, open: 0 };
  const shaped = outages.map((o) => {
    const first = o.failures[0];
    const last = o.failures[o.failures.length - 1];
    const from = first.day;
    const to = o.recovery ? o.recovery.day : null;
    const days = dayDiff(from, to || now);
    const causes = _causeSummary(o.failures);
    const recorded = causes.filter((c) => c.recorded);
    const primary = recorded.length ? recorded[0] : null;
    // gaps between consecutive attempts (and before the recovery)
    const attemptDays = o.failures.map((f) => f.day).concat(o.recovery ? [o.recovery.day] : []);
    const noRunGaps = [];
    for (let i = 1; i < attemptDays.length; i += 1) {
      const gap = dayDiff(attemptDays[i - 1], attemptDays[i]);
      if (gap !== null && gap - 1 >= NO_RUN_GAP_DAYS) {
        noRunGaps.push({ from: addDays(attemptDays[i - 1], 1), to: addDays(attemptDays[i], -1), days: gap - 1 });
      }
    }
    const oa = { auto: 0, dismissed: 0, open: 0 };
    for (const r of o.runs) {
      const later = successes.filter((s) => String(s.started_at) > String(r.started_at));
      const k = ackKind(r, later);
      oa[k] += 1;
      acks[k] += 1;
    }
    let recovery = null;
    if (o.recovery) {
      recovery = {
        day: o.recovery.day,
        at: o.recovery.at,
        runId: o.recovery.id,
        outcome: o.recovery.outcome,
        sample: o.recovery.sample,
        words: o.recovery.outcome === 'partial' && o.recovery.sample
          ? `recovered ${fmtDay(o.recovery.day, now)} with ${o.recovery.sample.n} of ${o.recovery.sample.of}`
          : (o.recovery.outcome === 'no_posts_read' ? `recovered ${fmtDay(o.recovery.day, now)} but read nothing` : 'recovered with a full sample'),
      };
    }
    const window = to ? fmtWindow(from, to, now) : null;
    const causeWords = primary ? primary.plain : cs.CONSTANTS.NO_CAUSE;
    let title;
    const stoppedAfter = !to && now && dayDiff(last.day, now) > cs.CONSTANTS.STOPPED_AFTER_DAYS;
    if (stoppedAfter) {
      title = `${label} stopped after a failed run on ${fmtDay(last.day, now)} · ${causeWords} · no runs since`;
    } else if (!to) {
      title = `${label} failing since ${fmtDay(from, now)} (${o.failures.length} failed ${o.failures.length === 1 ? 'attempt' : 'attempts'}) · ${causeWords}`;
    } else if (days === 0) {
      title = `${label} down under a day (${fmtDay(from, now)}, ${o.failures.length} failed ${o.failures.length === 1 ? 'attempt' : 'attempts'}) · ${causeWords} · ${recovery.outcome === 'full' ? 'recovered the same day' : recovery.words}`;
    } else {
      title = `${label} down ${days} ${days === 1 ? 'day' : 'days'} (${window}) · ${causeWords} · ${recovery.words}`;
    }
    const detailParts = [];
    if (to && last.day !== from) detailParts.push(`last failed attempt ${fmtDay(last.day, now)}`);
    for (const gap of noRunGaps) detailParts.push(`no runs ${fmtWindow(gap.from, gap.to, now)}`);
    if (o.cancelledDuring) detailParts.push(`${o.cancelledDuring} interrupted`);
    return {
      from,
      to,
      ongoing: !to,
      stopped: stoppedAfter,
      days,
      short: days === 0,
      // A one-day blip with one or two failures: kept for "All runs", not headlined.
      minor: !!to && days <= 1 && o.failures.length < 3,
      failures: o.failures.length,
      firstFailureAt: first.startedAt,
      lastAttemptDay: last.day,
      causes,
      primaryCause: primary ? { plain: primary.plain, codes: primary.codes } : null,
      noRunGaps,
      cancelledDuring: o.cancelledDuring,
      recovery,
      acks: oa,
      title,
      detail: detailParts.join('; ') || null,
    };
  });

  const latest = graded.length ? graded[graded.length - 1].g : null;
  const lastOk = successes.length ? successes[successes.length - 1] : null;
  const ls = lastOk ? cs.gradeRun(lastOk, warningsByRun.get(lastOk.id) || [], meta(lastOk)) : null;
  return { latest, lastSuccess: ls, outages: shaped, cancelled, acks };
}

/** Quiet spans: no run of any kind for longer than twice the usual interval (at least 3 days). */
function quietSpans(runDays, { from, to, expectedDays } = {}) {
  const days = Array.from(new Set(runDays.filter(Boolean))).sort();
  const minGap = Math.max(3, 2 * (Number.isFinite(expectedDays) ? expectedDays : 1));
  const out = [];
  for (let i = 1; i < days.length; i += 1) {
    const missing = dayDiff(days[i - 1], days[i]) - 1;
    if (missing < minGap) continue;
    const a = addDays(days[i - 1], 1);
    const b = addDays(days[i], -1);
    if (to && a > to) continue;
    if (from && b < from) continue;
    out.push({ from: a, to: b, days: missing });
  }
  return out;
}

function _joinNames(labels) {
  if (labels.length <= 1) return labels.join('');
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/**
 * The cause clause for a group of outages. One shared cause is said once;
 * different causes are each tied to the connections they belong to
 * ("Twitch: the Twitch app key is missing; YouTube and YouTube (MrSynthman):
 * no cause recorded").
 */
function _groupCauseWords(group) {
  const byCause = new Map();
  for (const g of group) {
    const plain = g.primaryCause ? g.primaryCause.plain : cs.CONSTANTS.NO_CAUSE;
    if (!byCause.has(plain)) byCause.set(plain, []);
    byCause.get(plain).push(g.label);
  }
  if (byCause.size === 1) return Array.from(byCause.keys())[0];
  return Array.from(byCause.entries()).map(([plain, labels]) => `${_joinNames(labels)}: ${plain}`).join('; ');
}

/**
 * Group outages of one artist that share the same window: "Instagram and
 * Facebook down 4 days …". Counts (failures, interrupted, acknowledgements)
 * are the members' sums; each member stays in `members` with its own cause.
 */
function groupOutages(list, now) {
  const m = new Map();
  for (const o of list) {
    const k = `${o.from}|${o.to || 'open'}`;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(o);
  }
  const out = [];
  for (const group of m.values()) {
    if (group.length === 1) { out.push({ ...group[0], connections: [group[0].connectionKey] }); continue; }
    const names = _joinNames(group.map((o) => o.label));
    const o = group[0];
    const causeWords = _groupCauseWords(group);
    let title;
    if (o.ongoing) title = `${names} failing since ${fmtDay(o.from, now)} · ${causeWords}`;
    else if (o.days === 0) title = `${names} down under a day (${fmtDay(o.from, now)}) · ${causeWords} · recovered the same day`;
    else title = `${names} down ${o.days} ${o.days === 1 ? 'day' : 'days'} (${fmtWindow(o.from, o.to, now)}) · ${causeWords} · recovered ${fmtDay(o.to, now)}`;
    const acks = { auto: 0, dismissed: 0, open: 0 };
    for (const g of group) for (const k of Object.keys(acks)) acks[k] += (g.acks && g.acks[k]) || 0;
    const shared = new Set(group.map((g) => (g.primaryCause ? g.primaryCause.plain : null)));
    out.push({
      ...o,
      title,
      label: names,
      minor: group.every((g) => g.minor),
      failures: group.reduce((n, g) => n + (g.failures || 0), 0),
      cancelledDuring: group.reduce((n, g) => n + (g.cancelledDuring || 0), 0),
      acks,
      // one primary cause only when every member shares it
      primaryCause: shared.size === 1 ? o.primaryCause : null,
      // the members' cause summaries, each tagged with its connection
      causes: group.flatMap((g) => (g.causes || []).map((c) => ({ ...c, connectionKey: g.connectionKey, label: g.label }))),
      stopped: group.every((g) => g.stopped),
      detail: group.map((g) => (g.detail ? `${g.label}: ${g.detail}` : null)).filter(Boolean).join('; ') || null,
      connections: group.map((g) => g.connectionKey),
      members: group,
    });
  }
  return out.sort((a, b) => String(b.from).localeCompare(String(a.from)));
}

/**
 * loadRunLedger({ db, now, accountId, weeks, from, to })
 * → { now, nowBasis, window, artists: [{ accountId, name, connections[], outages[], quietSpans[], acks, umbrella[] }], signIns[] }
 */
function loadRunLedger(opts = {}) {
  const db = _dbOrDefault(opts.db);
  if (!db) return { now: null, nowBasis: null, window: null, artists: [], signIns: [] };
  const clock = cs.resolveNow(db, opts.now);
  const now = clock.now;
  const weeks = Number.isFinite(opts.weeks) && opts.weeks > 0 ? Math.floor(opts.weeks) : DEFAULT_WEEKS;
  const to = cs.ctDay(opts.to) || now;
  const from = cs.ctDay(opts.from) || addDays(weekStart(to), -7 * (weeks - 1));
  const signIns = [];
  const artists = cs.liveArtists(db, opts.accountId || null).map((a) => {
    const facts = cs.readCollectionFacts(db, a.accountId, { now });
    const built = cs.buildArtistCollectors(facts, opts);
    const wmap = new Map();
    for (const w of facts.warnings) {
      if (!wmap.has(w.run_id)) wmap.set(w.run_id, []);
      wmap.get(w.run_id).push(w);
    }
    const mmap = cs.runMetaByRun(facts.methods);
    const acks = { auto: 0, dismissed: 0, open: 0 };
    const allOutages = [];
    const connections = built.connections.filter((c) => c.lane === 'auto').map((c) => {
      const label = connectionLabel(c);
      const led = buildConnectionLedger({ runs: facts.runs.filter((r) => r.platform_key === c.platformKey), warningsByRun: wmap, metaByRun: mmap, now, label });
      for (const k of Object.keys(acks)) acks[k] += led.acks[k];
      for (const o of led.outages) {
        if (o.to && o.to < from) continue;
        if (o.from > to) continue;
        allOutages.push({ ...o, connectionKey: c.key, platformKey: c.platformKey, label });
      }
      if (led.latest && led.latest.outcome === 'failed' && led.latest.cause && led.latest.cause.fix === 'sign_in') {
        const cur = led.outages.find((o) => o.ongoing);
        signIns.push({
          accountId: a.accountId,
          connectionKey: c.key,
          label,
          since: cur ? cur.from : led.latest.day,
          line: `Sign-in needed: ${a.name} · ${label}, failing since ${fmtDay(cur ? cur.from : led.latest.day, now)}`,
        });
      }
      return {
        key: c.key,
        platformKey: c.platformKey,
        label,
        // §6.8: the connection's standing facts (e.g. YouTube Music's
        // unverified channel identity), said once.
        standingFacts: c.standingFacts || [],
        latest: led.latest,
        lastSuccess: led.lastSuccess,
        outages: led.outages,
        cancelled: led.cancelled,
        acks: led.acks,
      };
    });
    const runDays = facts.runs.map((r) => ctDay(r.started_at));
    const quiet = quietSpans(runDays, { from, to, expectedDays: built.cadence.expectedDays })
      .map((q) => ({ ...q, title: `No runs recorded ${fmtWindow(q.from, q.to, now)}` }));
    return {
      accountId: a.accountId,
      name: a.name,
      connections,
      outages: groupOutages(allOutages, now),
      quietSpans: quiet,
      acks,
      acksLine: `${acks.auto} cleared automatically when a later run succeeded · ${acks.dismissed} dismissed by you · ${acks.open} still open`,
      // §6.8 health events: standing facts, canary day marks and the
      // attention count (which leaves out anything that cleared automatically).
      health: built.health,
    };
  });

  // umbrella runs (no artist): labelled, with their children
  const umbrella = _all(db, `SELECT id, run_type, status, started_at, finished_at, meta_json FROM scrape_runs
    WHERE account_id IS NULL AND run_type IN ('scheduled', 'bulk') AND started_at >= ? ORDER BY started_at DESC`, from + 'T00:00:00Z');
  const children = umbrella.length ? _all(db, `SELECT id, account_id, platform_key, run_type, status, started_at,
      json_extract(meta_json, '$.parentRunId') AS parent FROM scrape_runs
    WHERE started_at >= ? AND json_extract(meta_json, '$.parentRunId') IS NOT NULL`, from + 'T00:00:00Z') : [];
  const byParent = new Map();
  for (const ch of children) {
    if (!byParent.has(ch.parent)) byParent.set(ch.parent, []);
    byParent.get(ch.parent).push(ch);
  }
  const umbrellaRuns = umbrella.map((u) => {
    const meta = _json(u.meta_json, {});
    const kids = (byParent.get(u.id) || []).filter((k) => k.run_type !== 'comments');
    return {
      id: u.id,
      day: ctDay(u.started_at),
      at: u.started_at,
      status: u.status,
      label: u.run_type === 'scheduled' ? 'Scheduled run (all included artists)' : (meta.scope === 'all-accounts' ? 'Run for every artist' : 'Run (no artist recorded)'),
      children: kids.map((k) => ({ id: k.id, accountId: k.account_id, platformKey: k.platform_key, status: k.status })),
      succeeded: kids.filter((k) => k.status === 'success').length,
      total: kids.length,
    };
  });

  return { now, nowBasis: clock.basis, window: { from, to, weeks }, artists, umbrella: umbrellaRuns, signIns };
}

module.exports = {
  loadRunLedger,
  buildConnectionLedger,
  quietSpans,
  groupOutages,
  ackKind,
  connectionLabel,
  CONSTANTS: Object.freeze({ AUTO_CLEAR_TOLERANCE_MS, NO_RUN_GAP_DAYS, DEFAULT_WEEKS }),
};
