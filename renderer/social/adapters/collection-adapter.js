// adapters/collection-adapter.js — the Connections screen's one read seam
// (DESIGN-1.6 §5.8, §1.7; optimize-16 w2a1, unit 2.9, 2026-09-25).
//
// DATA. Five read-only channels, window.api.collection.{status, queue,
// coverage, ledger, schedule} (unit 1.9), over the wave-0 read models in
// electron/v2/read-models/presentation/collection/*.js. Every figure, date
// and sentence on the screen comes from those models; this file only picks,
// filters and arranges. Nothing here fetches, polls, writes or starts a run.
//
// FEATURE-DETECTED. A build without a channel gets a typed 'unavailable'
// plate for that one section, never a thrown route. A channel that answers
// { error, code } gets a typed 'error' plate with Retry. The five legs are
// independent: one failure never blanks the other four.
//
// SHAPING (pure, exported for tests):
//   artistsOf        the artists the models name, with the short names the
//                    segments print ("Elias", "Delia")
//   queueView        the queue for one artist segment: items keep their read-
//                    model rank; sub-rows narrow to the segment; the Groover
//                    ownership flag and the up-to-date fold follow it
//   coverageView     one artist's map: lanes, rows, week columns counted back
//                    from this week (the CSS hides the oldest first)
//   legendView       the legend for the weeks in view: each entry carries
//                    the newest week it appears in, so the CSS that hides a
//                    week hides its legend entries too
//   sourcesView      the Sources plate: groups by how each source is read,
//                    exceptions first, "Show all N"
//   historyView      the run history: outages and quiet spans, outcome-first
//                    titles, each placed on the map's week columns
//   scheduleView     "When collection runs": each artist's outcome line and
//                    the setting-versus-behaviour warnings
//   windowsView      "Windows & sign-ins"
//   weeksForWidth    DESIGN §5.8: floor((w − 250 − 130) / 44), capped at 26
//
// Honesty: absent is never 0 (a missing count prints nothing, not "0"); no
// figure is summed across platforms or artists; no cause is guessed (the
// ledger's own cause words, or none); every date comes from the model.

import { fmtDay, fmtAxis, fmtWindow, fmtDayOffset, fmtUnitOffset } from '../lib/passport-format.js';
import { capFirst } from '../lib/text-case.js';

export const COLLECTION_CHANNELS = Object.freeze(['queue', 'schedule', 'coverage', 'ledger', 'status']);
/** The most weeks the map ever draws (coverage-map MAX_WEEKS, the IPC cap). */
export const MAX_WEEKS = 26;
/** The fewest weeks the map keeps at any width (below 1280 it shows fewer weeks, never smaller cells). */
export const MIN_WEEKS = 4;
export const MAP_LABEL_PX = 250;
export const MAP_NOW_PX = 130;
export const MAP_STEP_PX = 44; // --cov-cell 40 + --cov-gap 4

/** DESIGN-1.6 §5.8: weeks = floor((w − 250 − 130) / 44), capped at 26. */
export function weeksForWidth(width) {
  const w = Number(width);
  if (!Number.isFinite(w) || w <= 0) return MIN_WEEKS;
  const n = Math.floor((w - MAP_LABEL_PX - MAP_NOW_PX) / MAP_STEP_PX);
  return Math.max(MIN_WEEKS, Math.min(MAX_WEEKS, n));
}

// ── the bridge ──────────────────────────────────────────────────────────────

export function collectionApi(win = (typeof window !== 'undefined' ? window : null)) {
  const api = win && win.api && win.api.collection;
  return api && typeof api === 'object' ? api : null;
}

const UNAVAILABLE_WORDS = Object.freeze({
  queue: 'The capture queue is not available in this build.',
  schedule: 'The schedule record is not available in this build.',
  coverage: 'The coverage map is not available in this build.',
  ledger: 'The run history is not available in this build.',
  status: 'The source list is not available in this build.',
});
const ERROR_WORDS = Object.freeze({
  queue: 'Couldn’t read the capture queue.',
  schedule: 'Couldn’t read when collection runs.',
  coverage: 'Couldn’t read the coverage map.',
  ledger: 'Couldn’t read the run history.',
  status: 'Couldn’t read the sources.',
});

function _unavailable(name) {
  return { ok: false, kind: 'unavailable', code: 'E_UNAVAILABLE', message: UNAVAILABLE_WORDS[name] };
}
function _failed(name, code) {
  return { ok: false, kind: 'error', code: code || 'E_READ', message: ERROR_WORDS[name] };
}

async function _leg(api, name, args) {
  const fn = api && api[name];
  if (typeof fn !== 'function') return _unavailable(name);
  try {
    const res = await fn(...args);
    if (!res || typeof res !== 'object') return _failed(name, 'E_EMPTY');
    if (res.error) return _failed(name, res.code);
    return { ok: true, data: res };
  } catch (_err) {
    return _failed(name, 'E_THROWN');
  }
}

/**
 * loadCollectionVM({ weeks, only }) → { plates: { queue, schedule, coverage,
 * ledger, status }, loadedAt }. accountId null = every live artist (the queue
 * and map segments filter locally, so a segment switch never re-reads).
 * `only` re-reads a subset (Retry on one plate); the rest are carried by the
 * caller.
 */
export async function loadCollectionVM({ weeks = MAX_WEEKS, only = null, win } = {}) {
  const api = collectionApi(win);
  const names = Array.isArray(only) && only.length ? COLLECTION_CHANNELS.filter((n) => only.includes(n)) : COLLECTION_CHANNELS;
  const w = Math.max(1, Math.min(MAX_WEEKS, Number(weeks) || MAX_WEEKS));
  const args = {
    queue: [null, null],
    schedule: [null],
    coverage: [null, { weeks: w }],
    ledger: [null, { weeks: w }],
    status: [null, null],
  };
  const legs = await Promise.all(names.map((n) => (api ? _leg(api, n, args[n]) : Promise.resolve(_unavailable(n)))));
  const plates = {};
  names.forEach((n, i) => { plates[n] = legs[i]; });
  return { plates, weeks: w, loadedAt: Date.now() };
}

export function plateOf(vm, name) {
  return (vm && vm.plates && vm.plates[name]) || null;
}
export function dataOf(vm, name) {
  const p = plateOf(vm, name);
  return p && p.ok ? p.data : null;
}

// ── artists ─────────────────────────────────────────────────────────────────

function _short(name) {
  const s = String(name || '').trim();
  return s ? s.split(/\s+/)[0] : '';
}

/**
 * The artists the read models name, in the models' own order, deduplicated
 * by account id. Short names are the first word ("Elias Thorne" → "Elias"); a
 * clash falls back to the full name.
 */
export function artistsOf(vm) {
  const seen = new Map();
  const add = (id, name) => {
    if (!id || seen.has(id)) return;
    seen.set(id, { accountId: String(id), name: String(name || ''), short: _short(name) });
  };
  for (const n of ['status', 'coverage', 'schedule', 'ledger']) {
    const d = dataOf(vm, n);
    for (const a of (d && Array.isArray(d.artists) ? d.artists : [])) add(a.accountId, a.name);
  }
  const q = dataOf(vm, 'queue');
  for (const it of (q && Array.isArray(q.items) ? q.items : [])) for (const a of it.artists || []) add(a.accountId, a.name);
  const list = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  const shorts = new Map();
  for (const a of list) shorts.set(a.short, (shorts.get(a.short) || 0) + 1);
  for (const a of list) if (!a.short || shorts.get(a.short) > 1) a.short = a.name;
  return list;
}

/** Segment options: "Both" (or "All" past two artists), then each artist. */
export function segmentOptions(artists) {
  const list = Array.isArray(artists) ? artists : [];
  const all = { id: 'all', label: list.length === 2 ? 'Both' : 'All' };
  return list.length > 1 ? [all, ...list.map((a) => ({ id: a.accountId, label: a.short }))] : list.map((a) => ({ id: a.accountId, label: a.short }));
}

/** A segment value that names a live artist, else 'all' (or the only artist). */
export function normSegment(seg, artists) {
  const list = Array.isArray(artists) ? artists : [];
  if (list.length === 1) return list[0].accountId;
  if (seg && seg !== 'all' && list.some((a) => a.accountId === seg)) return seg;
  return 'all';
}

// ── the queue ───────────────────────────────────────────────────────────────

export const TIER_WORDS = Object.freeze({
  closing_window: 'Window closing',
  required_missing: 'Needed',
  overdue: 'Overdue',
  pitching: 'Pitching check-in',
});

/**
 * queueView(queue, seg) → { items, first, flags, fold, status, empty, emptyLine, total }
 * Items keep the read model's rank. A segment narrows each item's artist
 * sub-rows and drops items with none left; `single` is true when exactly
 * one artist row remains (the sub-row folds into the item). `first` is the
 * ONE tinted capture target: item 1, first artist.
 */
export function queueView(queue, seg = 'all') {
  const q = queue && typeof queue === 'object' ? queue : {};
  const bySeg = (id) => seg === 'all' || !seg || id === seg;
  const items = [];
  for (const it of Array.isArray(q.items) ? q.items : []) {
    const artists = (Array.isArray(it.artists) ? it.artists : []).filter((a) => bySeg(a.accountId));
    if (!artists.length) continue;
    items.push({
      ...it,
      artists,
      single: artists.length === 1,
      tierWords: TIER_WORDS[it.tier] || null,
    });
  }
  items.forEach((it, i) => { it.n = i + 1; });
  const first = items.length && items[0].step && items[0].step.platform
    ? { key: items[0].key, accountId: items[0].artists[0].accountId }
    : null;
  const flags = (Array.isArray(q.flags) ? q.flags : []).filter((f) => bySeg(f.accountId) || (f.ownerAccountIds || []).some(bySeg));
  const up = q.upToDate && typeof q.upToDate === 'object' ? q.upToDate : null;
  const upRows = up && Array.isArray(up.rows) ? up.rows.filter((r) => bySeg(r.accountId)) : [];
  const upServices = [];
  for (const r of upRows) if (!upServices.some((s) => s.service === r.service)) upServices.push({ service: r.service, label: r.label });
  const fold = up && upRows.length
    ? { line: seg === 'all' ? (up.line || null) : null, services: upServices, rows: upRows, nextDue: up.nextDue || null }
    : null;
  const st = q.status && typeof q.status === 'object' ? q.status : null;
  const windows = st && Array.isArray(st.windows) ? st.windows.filter((w) => bySeg(w.accountId)) : [];
  return {
    items,
    first,
    flags,
    fold,
    status: st ? { line: st.line || null, closingThisWeek: !!st.closingThisWeek, windows } : null,
    empty: items.length === 0,
    emptyLine: items.length === 0 ? (q.emptyLine || _emptyLine(up)) : null,
    total: items.length,
  };
}

function _emptyLine(up) {
  if (up && up.nextDue) return `Nothing to capture this week. Next due ${fmtWeekday(up.nextDue)}.`;
  return 'Nothing to capture this week.';
}

const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
/** "Mon Sep 28" for a stored day (YYYY-MM-DD). */
export function fmtWeekday(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return fmtDay(day);
  const wd = WEEKDAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()];
  return `${wd} ${fmtDay(day)}`;
}

/** The fold's service names, matching the glyphs it prints ("Spotify, Apple Music and Pandora"). */
export function joinWords(list) {
  const xs = (Array.isArray(list) ? list : []).filter(Boolean);
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

// ── schedule ────────────────────────────────────────────────────────────────

/**
 * scheduleView(schedule, seg) → { artists: [{ name, line, outcomeLine, behaviour }],
 * warnings, sharedClockLine, devicesLine, switchOn }
 * The lines are the read model's own (derived from scrape_runs.run_type and
 * scheduler-state.json). No catch-up or cause label is added here.
 */
export function scheduleView(schedule, seg = 'all') {
  const s = schedule && typeof schedule === 'object' ? schedule : {};
  const bySeg = (id) => seg === 'all' || !seg || id === seg;
  const artists = (Array.isArray(s.artists) ? s.artists : []).filter((a) => bySeg(a.accountId)).map((a) => ({
    accountId: a.accountId,
    name: a.name,
    behaviour: a.behaviour || null,
    line: a.line || null,
    outcomeLine: a.outcomeLine || null,
    warnings: (Array.isArray(a.warnings) ? a.warnings : []).map((w) => w.line).filter(Boolean),
  }));
  return {
    artists,
    warnings: (Array.isArray(s.warnings) ? s.warnings : []).map((w) => w.line).filter(Boolean),
    sharedClockLine: s.sharedClockLine || null,
    devicesLine: s.devices && s.devices.line ? s.devices.line : null,
    switchOn: s.switch ? !!s.switch.on : null,
  };
}

// ── windows & sign-ins ──────────────────────────────────────────────────────

const SIGN_IN_RE = /sign-in needed|signed out|log(?:ged)? ?in/i;

/**
 * windowsView({ queue, ledger }, seg) → { windows, signIn, session }
 *   windows  one per service window the queue names (Spotify: 28 days of
 *            daily figures): { label, days, daysLeft, deadline, dataThrough, who }
 *            — artists sharing one deadline print once, named together;
 *   signIn   { problems: [line…], last: title|null } from the ledger;
 *   session  the last capture session: { day, names } from the queue.
 */
export function windowsView({ queue, ledger } = {}, seg = 'all') {
  const bySeg = (id) => seg === 'all' || !seg || id === seg;
  const st = queue && queue.status && Array.isArray(queue.status.windows) ? queue.status.windows : [];
  const groups = new Map();
  for (const w of st) {
    if (!bySeg(w.accountId)) continue;
    const k = `${w.service}|${w.deadline}|${w.dataThrough}`;
    if (!groups.has(k)) groups.set(k, { ...w, names: [] });
    groups.get(k).names.push(w.name);
  }
  const windows = [...groups.values()].map((g) => ({
    service: g.service,
    label: g.service === 'spotify' ? 'Spotify' : String(g.service || ''),
    days: g.service === 'spotify' ? 28 : null,
    daysLeft: Number.isFinite(Number(g.daysLeft)) ? Number(g.daysLeft) : null,
    deadline: g.deadline || null,
    dataThrough: g.dataThrough || null,
    what: g.what || null,
    who: joinWords(g.names),
  }));

  const problems = [];
  const signIns = ledger && Array.isArray(ledger.signIns) ? ledger.signIns : [];
  for (const s of signIns) {
    if (!bySeg(s.accountId)) continue;
    const line = s.line || s.title;
    if (line) problems.push(line);
  }
  let last = null;
  for (const a of ledger && Array.isArray(ledger.artists) ? ledger.artists : []) {
    if (!bySeg(a.accountId)) continue;
    for (const o of a.outages || []) {
      const causes = (o.causes || []).map((c) => c.plain).join(' ');
      if (!SIGN_IN_RE.test(causes) && !SIGN_IN_RE.test(o.title || '')) continue;
      if (!last || String(o.to || o.from) > String(last.day)) last = { day: o.to || o.from, title: o.title, artist: a.name };
    }
  }
  const sessions = queue && Array.isArray(queue.captureSessions) ? queue.captureSessions.filter((s) => bySeg(s.accountId)) : [];
  let session = null;
  for (const s of sessions) {
    const day = (s.days || []).slice().sort().pop();
    if (!day) continue;
    if (!session || day > session.day) session = { day, names: [s.name] };
    else if (day === session.day) session.names.push(s.name);
  }
  if (session) {
    const up = queue && queue.upToDate && Array.isArray(queue.upToDate.rows) ? queue.upToDate.rows : [];
    session.services = [];
    for (const n of session.names) {
      const svc = up.filter((r) => r.name === n && r.lastCaptured === session.day).map((r) => r.label);
      if (svc.length) session.services.push({ name: n, list: joinWords(svc) });
    }
  }
  return { windows, signIn: { problems, last }, session };
}

// ── the coverage map ────────────────────────────────────────────────────────

export const FAMILY_OF = Object.freeze({
  measured: 'collected', no_new_posts: 'collected', imported: 'collected',
  partial: 'incomplete', zero_read: 'incomplete', skipped: 'incomplete', carried: 'incomplete',
  failed: 'missing', gap: 'missing', cancelled: 'missing', never: 'missing',
});
export const FAMILY_WORDS = Object.freeze({ collected: 'Collected', incomplete: 'Incomplete', missing: 'Missing' });
/** Fallback words for a state the model's legend does not list in view. */
export const STATE_WORDS = Object.freeze({
  measured: 'Collected', no_new_posts: 'Collected · no new posts', imported: 'Imported',
  partial: 'Part of the sample', zero_read: 'Reached the page, read nothing', skipped: 'Step skipped',
  carried: 'Older figures still showing', failed: 'Every run failed', gap: 'No capture',
  cancelled: 'Interrupted', never: 'Not collected yet',
});
export const GRADE_WORDS = Object.freeze({ current: 'Current', incomplete: 'Incomplete', missing: 'Missing', stopped: 'Stopped' });

/** "Sep 14"-style column labels; the month prints at a boundary and on the first column. */
export function weekLabels(weeks) {
  const list = Array.isArray(weeks) ? weeks : [];
  let prevMonth = null;
  return list.map((w, i) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(w || ''));
    if (!m) return { week: w, label: '', full: '' };
    const month = m[2];
    const day = String(Number(m[3]));
    const full = fmtDay(w);
    const label = (i === 0 || month !== prevMonth) ? full : day;
    prevMonth = month;
    return { week: w, label, full };
  });
}

function _cellWords(cell, legendWords) {
  const base = legendWords.get(cell.state) || STATE_WORDS[cell.state] || cell.state;
  const bits = [base];
  if (cell.count && cell.count.n != null && cell.count.of != null) bits.push(`${cell.count.n} of ${cell.count.of}`);
  for (const m of cell.marks || []) {
    if (m.type === 'switch') bits.push('the recorded measure changed');
    else if (m.type === 'seam') bits.push(`collection method changed (${m.from || 'before'} to ${m.to || 'after'})`);
    else if (m.type === 'canary' && m.line) bits.push(m.line);
  }
  return bits.join(' · ');
}

/**
 * coverageView(coverage, accountId) → null | { accountId, name, weeks, labels,
 * lanes: [{ lane, title, rows }], legend, moreStates, overlays, flags,
 * caption, dayBasis }
 * Each row: { key, service, label, sub, note, method, now: { grade, words,
 * day, line }, cells: [{ week, back, state, family, words, count, glyph,
 * overlays, marks, detail }] }. `back` counts weeks back from this week (0).
 */
export function coverageView(coverage, accountId) {
  const c = coverage && typeof coverage === 'object' ? coverage : null;
  if (!c) return null;
  const artists = Array.isArray(c.artists) ? c.artists : [];
  // A named artist the model does not carry is null ("no map yet"), never
  // another artist's map drawn under this one's name.
  const a = accountId ? (artists.find((x) => x.accountId === accountId) || null) : (artists[0] || null);
  if (!a) return null;
  const weeks = Array.isArray(c.weeks) ? c.weeks : [];
  const legendWords = new Map();
  for (const f of a.legend || []) for (const s of f.states || []) legendWords.set(s.state, s.words);
  const lanes = (a.lanes || []).map((l) => ({
    lane: l.lane,
    title: l.title,
    rows: (l.rows || []).map((r) => {
      const byWeek = new Map((r.cells || []).map((x) => [x.week, x]));
      const cells = weeks.map((w, i) => {
        const x = byWeek.get(w) || { week: w, state: 'never', overlays: [] };
        return {
          week: w,
          back: weeks.length - 1 - i,
          state: x.state,
          family: FAMILY_OF[x.state] || 'missing',
          words: _cellWords(x, legendWords),
          count: x.count || null,
          overlays: Array.isArray(x.overlays) ? x.overlays : [],
          marks: Array.isArray(x.marks) ? x.marks : [],
          detail: x.detail || null,
        };
      });
      const now = r.now || {};
      return {
        key: r.key,
        connectionKey: r.connectionKey || null,
        lane: r.lane,
        service: r.service,
        label: r.label,
        sub: r.sub || null,
        note: r.note || null,
        method: r.method || null,
        now: { grade: now.grade || null, words: GRADE_WORDS[now.grade] || now.grade || '', day: now.day || null, line: now.line || null },
        cells,
      };
    }),
  }));
  return {
    accountId: a.accountId,
    name: a.name,
    weeks,
    labels: weekLabels(weeks),
    lanes,
    legend: (a.legend || []).map((f) => ({ family: f.family, words: FAMILY_WORDS[f.family] || f.family, states: f.states || [] })),
    moreStates: (a.moreStates || []).map((s) => ({ state: s, words: STATE_WORDS[s] || s, family: FAMILY_OF[s] || 'missing' })),
    overlays: Array.isArray(a.overlaysInView) ? a.overlaysInView : [],
    flags: Array.isArray(a.flags) ? a.flags : [],
    caption: c.caption || null,
    dayBasis: c.dayBasis || null,
  };
}

/** Legend order: the model's own state order, family by family. */
const LEGEND_ORDER = Object.freeze(['measured', 'no_new_posts', 'imported', 'partial', 'zero_read', 'skipped', 'carried', 'failed', 'gap', 'cancelled', 'never']);
/**
 * Legend words. The family prints once as the group's name, so the plain
 * collected state names what it is ("Measured") instead of repeating the
 * family ("Collected: Collected"). Every other state uses the model's word.
 */
const LEGEND_WORDS = Object.freeze({ measured: 'Measured', no_new_posts: 'No new posts' });
const MARK_ORDER = Object.freeze(['switch', 'seam', 'canary']);

/**
 * legendView(view) → { families, marks, more }, the legend for the weeks IN
 * VIEW (DESIGN §5.8 "in-view states grouped by family; the rest behind More
 * states"). The map shows as many weeks as fit, hiding the oldest first by
 * container query on `data-back`; so each legend entry carries `back`, the
 * newest week (counted back from this week) where it appears on this map.
 * The same rule that hides week k hides every entry whose newest appearance
 * is week k, so the legend never names a state no square in view shows.
 * `more` lists every other state: `back: null` for states nowhere on the 26
 * weeks (always under More states), or the `back` at which an in-model state
 * falls out of view (shown under More states only while its week is hidden).
 */
export function legendView(view) {
  const minBack = new Map();
  const markBack = new Map();
  const note = (map, key, back) => {
    if (!map.has(key) || back < map.get(key)) map.set(key, back);
  };
  const lanes = view && Array.isArray(view.lanes) ? view.lanes : [];
  for (const l of lanes) for (const r of l.rows || []) for (const c of r.cells || []) {
    const back = Number.isFinite(c.back) ? c.back : 0;
    note(minBack, c.state, back);
    if ((c.overlays || []).includes('no_new_posts')) note(minBack, 'no_new_posts', back);
    for (const m of c.marks || []) if (m && m.type) note(markBack, m.type, back);
  }
  const modelWords = new Map();
  for (const f of (view && view.legend) || []) for (const s of f.states || []) modelWords.set(s.state, s.words);
  const wordsOf = (s) => LEGEND_WORDS[s] || modelWords.get(s) || STATE_WORDS[s] || s;
  const families = ['collected', 'incomplete', 'missing'].map((family) => {
    const states = LEGEND_ORDER.filter((s) => FAMILY_OF[s] === family && minBack.has(s))
      .map((s) => ({ state: s, words: wordsOf(s), back: minBack.get(s) }));
    return { family, words: FAMILY_WORDS[family], back: states.length ? Math.min(...states.map((s) => s.back)) : null, states };
  }).filter((f) => f.states.length);
  const marks = MARK_ORDER.filter((m) => markBack.has(m)).map((type) => ({ type, back: markBack.get(type) }));
  const more = LEGEND_ORDER.filter((s) => !minBack.has(s) || minBack.get(s) >= MIN_WEEKS)
    .map((s) => ({ state: s, family: FAMILY_OF[s], words: wordsOf(s), back: minBack.has(s) ? minBack.get(s) : null }));
  return { families, marks, more };
}

/** The row and cell a popover names, or null. */
export function findCell(view, rowKey, week) {
  if (!view || !rowKey) return null;
  for (const l of view.lanes) for (const r of l.rows) {
    if (r.key !== rowKey) continue;
    const cell = r.cells.find((x) => x.week === week) || null;
    return cell ? { row: r, cell } : null;
  }
  return null;
}

/**
 * The week's days for the cell popover: runs (outcome, plain cause when
 * recorded, the read's duration) and captures (skipped steps), newest first.
 * Words only from the model: a run with no recorded cause says nothing more.
 */
export function cellDays(cell, platformWords = null) {
  const d = cell && cell.detail ? cell.detail : {};
  const out = [];
  for (const r of d.runs || []) {
    const outcome = r.outcome === 'partial' && r.sample && r.sample.n != null && r.sample.of != null
      ? `Partial: ${r.sample.n} of ${r.sample.of}`
      : ({ full: 'Full read', partial: 'Partial read', failed: 'Failed', cancelled: 'Interrupted', no_posts_read: 'Reached the page, read no posts' }[r.outcome] || 'Ran');
    const kind = r.runType === 'scheduled' ? 'Scheduled run' : r.runType === 'dashboard' ? 'Started from the app' : 'Run';
    out.push({
      day: r.day,
      kind: 'run',
      title: `${kind} · ${outcome}`,
      detail: [r.cause && r.cause.plain ? r.cause.plain : null, r.duration && r.duration.line ? r.duration.line : null].filter(Boolean).join(' · ') || null,
    });
  }
  for (const cap of d.captures || []) {
    const skipped = Array.isArray(cap.skipped) ? cap.skipped : [];
    const words = skipped.map((s) => (platformWords && platformWords[s]) || null).filter(Boolean);
    out.push({
      day: cap.day,
      kind: 'capture',
      // w2a1i (2026-09-25): `skipped` lists data kinds (roles), not
      // walkthrough steps (Apple's 5 skipped kinds fall in 4 steps), so the
      // noun is the one the number counts.
      title: skipped.length ? `Capture · ${skipped.length} data kind${skipped.length === 1 ? '' : 's'} skipped` : 'Capture · nothing skipped',
      detail: words.length ? `Skipped: ${words.join(', ')}` : null,
    });
  }
  for (const im of d.imports || []) {
    const day = typeof im === 'string' ? im : (im && im.day) || null;
    out.push({ day, kind: 'import', title: 'Imported from a file', detail: null });
  }
  out.sort((a, b) => String(b.day || '').localeCompare(String(a.day || '')));
  return out;
}

// ── sources ─────────────────────────────────────────────────────────────────

export const SOURCE_GROUPS = Object.freeze([
  { id: 'browser', title: 'Automatic · uses a sign-in on this Mac' },
  { id: 'api', title: 'Automatic · official API' },
  { id: 'public', title: 'Automatic · public page' },
  { id: 'import', title: 'Imports' },
  { id: 'stopped', title: 'Not collecting' },
]);

function _groupOf(conn) {
  if (conn.grade === 'stopped') return 'stopped';
  if (conn.lane === 'import') return 'import';
  if (conn.lane !== 'auto') return null; // team lane: the queue and the map carry it
  if (conn.method === 'browser') return 'browser';
  if (conn.method === 'api') return 'api';
  if (conn.method === 'public') return 'public';
  return 'public';
}

function _handle(conn) {
  const h = conn.handle;
  // A URL or a display name ("Delia Marsh") is not a handle: no '@'.
  if (!h || /^https?:|\/|\s/.test(String(h))) return null;
  return String(h);
}

/**
 * sourcesView(status, seg) → { groups: [{ id, title, rows }], shown, total }
 * One row per source (platform) inside a group, naming the accounts it reads
 * per artist. A row is an EXCEPTION when it has something to say: a grade
 * other than Current, a short sample, a method seam, or a standing fact. The
 * plate shows exceptions; `all` rows are behind "Show all N". Spotify track
 * counts are never called posts (the noun is the model's).
 */
export function sourcesView(status, seg = 'all') {
  const s = status && typeof status === 'object' ? status : {};
  const bySeg = (id) => seg === 'all' || !seg || id === seg;
  const rows = new Map();
  for (const a of Array.isArray(s.artists) ? s.artists : []) {
    if (!bySeg(a.accountId)) continue;
    const standing = new Map();
    for (const f of (a.health && Array.isArray(a.health.standing) ? a.health.standing : [])) {
      if (f.connectionKey && f.line) standing.set(f.connectionKey, f.line);
    }
    for (const conn of Array.isArray(a.connections) ? a.connections : []) {
      const g = _groupOf(conn);
      if (!g) continue;
      const base = String(conn.base || conn.platformKey || conn.key || '');
      const key = `${g}|${base}`;
      if (!rows.has(key)) {
        rows.set(key, { group: g, base, label: conn.label || conn.service || base, accounts: [], exceptions: [], grades: new Set(), lastDay: null });
      }
      const row = rows.get(key);
      const handle = _handle(conn);
      row.accounts.push({ artist: _short(a.name) || a.name, handle });
      row.grades.add(conn.grade);
      const day = conn.lastCollected && conn.lastCollected.day;
      if (day && (!row.lastDay || day > row.lastDay)) row.lastDay = day;
      const who = `${_short(a.name) || a.name}${handle ? ` @${handle}` : ''}`;
      if (conn.grade && conn.grade !== 'current' && g !== 'import') row.exceptions.push(`${who}: ${conn.gradeLine || GRADE_WORDS[conn.grade] || conn.grade}`);
      if (g === 'import' && conn.gradeLine) row.exceptions.push(`${_short(a.name) || a.name}: ${conn.gradeLine}`);
      if (conn.sampleLine) row.exceptions.push(`${who}: ${conn.sampleLine}${conn.ceiling && conn.ceiling.line ? ` (${conn.ceiling.line})` : ''}`);
      for (const seam of Array.isArray(conn.seams) ? conn.seams : []) {
        if (seam && seam.day) row.exceptions.push(`${who}: ${_methodWord(seam.to)} since ${fmtDay(seam.day)}, ${_methodWord(seam.from)} before`);
      }
      if (standing.has(conn.key)) row.exceptions.push(`${_short(a.name) || a.name}: ${standing.get(conn.key)}`);
    }
  }
  const all = [...rows.values()].map((r) => ({
    ...r,
    grades: [...r.grades],
    exception: r.group !== 'import' ? r.exceptions.length > 0 : false,
    exceptions: [...new Set(r.exceptions)],
  }));
  const groups = SOURCE_GROUPS.map((g) => ({
    id: g.id,
    title: g.title,
    rows: all.filter((r) => r.group === g.id).sort((x, y) => x.label.localeCompare(y.label)),
  })).filter((g) => g.rows.length);
  const shown = all.filter((r) => r.exception).length;
  return { groups, shown, total: all.length };
}

function _methodWord(m) {
  return ({ api: 'official API', browser: 'the browser reader', public: 'the public page' }[m]) || String(m || 'another method');
}

// ── run history ─────────────────────────────────────────────────────────────

function _dayNum(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null;
}

/**
 * The week columns an interval covers: for each map week, the covered part
 * as fractions of the week [from, to] (0–1), or null. `to` is exclusive by
 * the ledger's own convention (recovery day); a same-day interval covers
 * that one day.
 */
export function spanOnWeeks(from, to, weeks) {
  const f = _dayNum(from);
  let t = _dayNum(to || from);
  if (f == null) return [];
  if (t == null || t <= f) t = f + 1;
  return (Array.isArray(weeks) ? weeks : []).map((w) => {
    const ws = _dayNum(w);
    if (ws == null) return null;
    const we = ws + 7;
    const a = Math.max(f, ws);
    const b = Math.min(t, we);
    if (b <= a) return null;
    return { from: (a - ws) / 7, to: (b - ws) / 7 };
  });
}

/**
 * historyView(ledger, seg, weeks) → { rows, total, all, umbrella }
 * Rows: outages and quiet spans, newest first, each { key, kind, title,
 * detail, from, to, days, ongoing, artist, span, dates }. Titles lead with
 * the outcome and are the ledger's own; no cause is guessed. `span` places
 * the interval on the map's week columns.
 */
export function historyView(ledger, seg = 'all', weeks = []) {
  const l = ledger && typeof ledger === 'object' ? ledger : {};
  const bySeg = (id) => seg === 'all' || !seg || id === seg;
  const rows = [];
  for (const a of Array.isArray(l.artists) ? l.artists : []) {
    if (!bySeg(a.accountId)) continue;
    (a.outages || []).forEach((o, i) => {
      rows.push({
        key: `${a.accountId}:o:${i}`,
        kind: o.stopped ? 'stopped' : 'outage',
        title: o.title || null,
        detail: o.detail || null,
        from: o.from,
        to: o.to || null,
        days: Number.isFinite(Number(o.days)) ? Number(o.days) : null,
        ongoing: !!o.ongoing || !!o.stopped,
        artist: a.name,
        accountId: a.accountId,
      });
    });
    (a.quietSpans || []).forEach((q, i) => {
      rows.push({
        key: `${a.accountId}:q:${i}`,
        kind: 'quiet',
        title: q.title || null,
        detail: null,
        from: q.from,
        to: q.to ? _nextDay(q.to) : null,
        days: Number.isFinite(Number(q.days)) ? Number(q.days) : null,
        ongoing: false,
        artist: a.name,
        accountId: a.accountId,
      });
    });
  }
  const end = l.window && l.window.to ? l.window.to : null;
  for (const r of rows) {
    r.span = spanOnWeeks(r.from, r.to || (r.ongoing ? _nextDay(end || r.from) : null), weeks);
    r.dates = r.to && r.to !== r.from ? fmtWindow(r.from, r.kind === 'quiet' ? _prevDay(r.to) : r.to) : fmtDay(r.from);
    r.daysWords = r.days == null ? null : r.days < 1 ? 'under a day' : `${r.days} day${r.days === 1 ? '' : 's'}`;
    if (r.ongoing && r.kind === 'stopped') r.daysWords = 'stopped';
  }
  rows.sort((x, y) => String(y.from).localeCompare(String(x.from)));
  const umbrella = (Array.isArray(l.umbrella) ? l.umbrella : []).map((u) => ({
    id: u.id, day: u.day, label: u.label, status: u.status,
    succeeded: Number.isFinite(Number(u.succeeded)) ? Number(u.succeeded) : null,
    total: Number.isFinite(Number(u.total)) ? Number(u.total) : null,
  }));
  return { rows, total: rows.length, umbrella };
}

/**
 * recentRows(rows, n) → at most n rows, newest first, shared fairly between
 * the artists in the list (w2a1i, 2026-09-25): the 'Both' filter used to keep
 * the n most recent rows, which on the clone were all Delia's, so Elias's
 * outages only showed behind "All runs". Outages and stops come before quiet
 * spans within each artist; the result is re-sorted newest first.
 */
export function recentRows(rows, n = 8) {
  const list = Array.isArray(rows) ? rows : [];
  const groups = new Map();
  for (const r of list) {
    const k = r && (r.accountId || r.artist || '');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const rank = (r) => (r.kind === 'quiet' ? 1 : 0);
  const queues = Array.from(groups.values()).map((g) => g.slice().sort((x, y) => (rank(x) - rank(y)) || String(y.from).localeCompare(String(x.from))));
  const out = [];
  let i = 0;
  while (out.length < n && queues.some((q) => i < q.length)) {
    for (const q of queues) if (i < q.length && out.length < n) out.push(q[i]);
    i += 1;
  }
  return out.sort((x, y) => String(y.from).localeCompare(String(x.from)));
}

function _nextDay(day) {
  const n = _dayNum(day);
  if (n == null) return null;
  return new Date((n + 1) * 86400000).toISOString().slice(0, 10);
}
function _prevDay(day) {
  const n = _dayNum(day);
  if (n == null) return null;
  return new Date((n - 1) * 86400000).toISOString().slice(0, 10);
}

// ── the coverage row a queue item fixes ─────────────────────────────────────

/**
 * The queue item that fixes a map row, or null: same service, and the row's
 * data kind among the item's kinds when the item names kinds (Apple "Who ·
 * age & gender" → apple:demographics). Account-figure rows map to the item
 * with no kinds for that service.
 */
export function queueItemForRow(queue, row, accountId) {
  const items = queue && Array.isArray(queue.items) ? queue.items : [];
  if (!row) return null;
  const svc = String(row.service || '').toLowerCase();
  const sub = String(row.sub || '').toLowerCase();
  const cands = items.filter((it) => it.step && String(it.step.platform) === svc
    && (it.artists || []).some((a) => a.accountId === accountId));
  if (!cands.length) return null;
  const hit = cands.find((it) => (it.kinds || []).some((k) => sub.includes(String(k).replace(/-/g, ' ')) || (k === 'age' && sub.includes('age')) || (k === 'song-geo' && sub.includes('geograph')) || (k === 'track-sources' && sub.includes('source'))));
  return hit || cands.find((it) => !(it.kinds && it.kinds.length)) || null;
}

export { fmtAxis };

// ── the platform tile map (2026-09-27 owner-approved Connections redesign) ──
//
// .sa-work/mocks/connections: one card per artist, tiles in three lanes
// (Social · For Artists · Pitching), a health bar over all of them. Every
// word and figure is the collector-status model's own (grade, gradeLine,
// ageDays, expectedDays, handle, persona) or the ledger's (signIns); this
// only sorts each connection into ONE tile status. Honesty rules kept:
//   · overdue is DUE, never broken: 'broken' is only a newest run that
//     failed (gradeReason 'failing') for a reason other than sign-in;
//   · a pitching source has no schedule: unless current it is 'unscheduled'
//     (the hollow dot), never a failure; a Stopped automatic collector is
//     neutral and joins it ("not running"), never red;
//   · absent is never 0: no cadence → no freshness bar, no age → no words.

// ── site changes (capture-drift health events, 2026-09-30) ─────────────────
// collector-status `artists[].health.siteChanges[]`, newest first:
// { id, day, at, platformKey, kind, message, findings[], runId, state }.
// Only an OPEN change is drawn (auto = a later run cleared it, dismissed = the
// owner did); open ones are already counted in health.attention. A site change
// is a different fact from an expired login: it never reads "sign in".

function _siteLabel(a, platformKey) {
  const k = String(platformKey || '');
  const c = (Array.isArray(a && a.connections) ? a.connections : [])
    .find((x) => x && (x.platformKey === k || x.base === k));
  if (c) return String((c.lane === 'auto' ? (c.service || c.label) : (c.label || c.service)) || k);
  return _cap(k.replace(/[_-]+/g, ' ')) || 'A platform';
}

/** The open site changes for a segment, newest first. */
export function siteChangesView(status, seg = 'all') {
  const s = status && typeof status === 'object' ? status : {};
  const rows = [];
  for (const a of Array.isArray(s.artists) ? s.artists : []) {
    if (!(seg === 'all' || !seg || a.accountId === seg)) continue;
    const list = a.health && Array.isArray(a.health.siteChanges) ? a.health.siteChanges : [];
    for (const x of list) {
      if (!x || x.state !== 'open' || !x.id) continue;
      rows.push({
        id: String(x.id),
        accountId: a.accountId,
        artist: a.name || '',
        platformKey: x.platformKey || null,
        label: _siteLabel(a, x.platformKey),
        day: x.day || null,
        at: x.at || null,
        kind: x.kind || null,
        message: x.message || 'This site changed how it serves the numbers.',
        findings: (Array.isArray(x.findings) ? x.findings : []).filter((f) => f && f.message),
        runId: x.runId || null,
      });
    }
  }
  rows.sort((p, q) => String(q.at || '').localeCompare(String(p.at || '')));
  return { rows, total: rows.length };
}

/** The ⓘ sentence: every finding, one per line. */
export function siteChangeTip(row) {
  const f = Array.isArray(row && row.findings) ? row.findings : [];
  return (f.length ? f.map((x) => x.message) : [row && row.message]).filter(Boolean).join(' · ');
}

/**
 * The plain-text "Copy report": platform, when, findings, app version. Nothing
 * from the owner's accounts (no handles, no numbers) rides along.
 */
export function siteChangeReport(row, { appVersion = null } = {}) {
  if (!row) return '';
  const findings = Array.isArray(row.findings) ? row.findings : [];
  const lines = [
    'Site change report',
    'Platform: ' + (row.label || row.platformKey || 'unknown'),
    'When: ' + (row.at || row.day || 'unknown'),
    'App version: ' + (appVersion || 'unknown'),
    'What changed: ' + (row.message || ''),
  ];
  if (findings.length) {
    lines.push('Findings:');
    for (const f of findings) lines.push('- ' + [f.role, f.kind].filter(Boolean).join(' / ') + (f.role || f.kind ? ': ' : '') + f.message);
  }
  if (row.runId) lines.push('Run: ' + row.runId);
  return lines.join('\n');
}

/** The site change a just-closed capture run recorded (by run id), or null. */
export function siteChangeForRun(status, runId) {
  if (!runId) return null;
  const s = status && typeof status === 'object' ? status : {};
  for (const a of Array.isArray(s.artists) ? s.artists : []) {
    const list = a.health && Array.isArray(a.health.siteChanges) ? a.health.siteChanges : [];
    const x = list.find((y) => y && y.runId === runId && y.message);
    if (x) return { id: String(x.id), platformKey: x.platformKey || null, label: _siteLabel(a, x.platformKey), message: x.message, runId };
  }
  return null;
}

export const TILE_STATUS_WORDS = Object.freeze({
  fine: 'Fine', due: 'Due', signin: 'Needs sign-in', broken: 'Broken', unscheduled: 'Not scheduled',
});
export const TILE_LANES = Object.freeze([
  { id: 'social', title: 'Social' },
  { id: 'artists', title: 'For Artists' },
  { id: 'pitching', title: 'Pitching' },
]);
// Automatic reads of a music service's own page sit with the For-Artists
// captures of the same service, not with the social accounts.
const MUSIC_AUTO_BASES = new Set(['youtubemusic', 'spotify']);

function _laneOf(conn) {
  if (conn.lane === 'team') return conn.pitching ? 'pitching' : 'artists';
  if (conn.lane === 'import') return 'artists';
  return MUSIC_AUTO_BASES.has(String(conn.base || '')) ? 'artists' : 'social';
}

/** One tile status for one connection (see the honesty rules above). */
export function tileStatus(conn, signIn = false) {
  if (!conn) return 'due';
  if (signIn) return 'signin';
  if (conn.grade === 'current') return 'fine';
  if (conn.lane === 'team' && conn.pitching) return 'unscheduled';
  if (conn.grade === 'stopped') return 'unscheduled';
  if (conn.grade === 'missing' && conn.gradeReason === 'failing') return 'broken';
  return 'due';
}

function _cap(s) {
  const t = String(s || '');
  return capFirst(t);
}

/**
 * The due tile's short line: what is missing, from the model's own grade
 * line (its "Incomplete · " / "Missing · " prefix dropped). An overdue
 * source says "Overdue" and its interval; the full sentence stays in the
 * tile's title and the detail sheet.
 */
export function tileWhy(conn, status) {
  if (!conn || status === 'fine') return null;
  if (status === 'unscheduled') return conn.grade === 'stopped' ? (conn.gradeLine || 'Stopped') : null;
  const line = String(conn.gradeLine || '');
  if (conn.gradeReason === 'overdue') return conn.expectedWords ? `Overdue · aim ${conn.expectedWords}` : 'Overdue';
  if (conn.gradeReason === 'never') return 'Never collected';
  const m = /^(?:Incomplete|Missing|Current) · (?:missing: )?(.*)$/.exec(line);
  return _cap(m ? m[1] : line) || null;
}

/** The part of the interval used: 0–1, or null when there is no interval. */
export function tileFill(conn) {
  const age = conn && Number.isFinite(Number(conn.ageDays)) && conn.ageDays !== null ? Number(conn.ageDays) : null;
  const exp = conn && Number.isFinite(Number(conn.expectedDays)) && conn.expectedDays !== null ? Number(conn.expectedDays) : null;
  if (age === null || exp === null || exp <= 0) return null;
  return Math.max(0, Math.min(1, age / exp));
}

/** "read today" · "read 6 days ago" · "read 11 weeks ago" (release-18: the
 *  one Intl ladder); null when never read. */
export function ageWordsShort(ageDays) {
  if (ageDays === null || ageDays === undefined || !Number.isFinite(Number(ageDays))) return null;
  const d = Math.max(0, Math.round(Number(ageDays)));
  if (d < 14) return 'read ' + fmtDayOffset(-d);
  return 'read ' + fmtUnitOffset(-Math.round(d / 7), 'week');
}

/**
 * tilesView(status, { ledger, seg }) → { artists, counts, total }
 *   artists  [{ accountId, name, short, total, due, lanes: [{ id, title, tiles }] }]
 *   tile     { key, accountId, artist, base, platformKey, label, handle,
 *              persona, lane, status, why, fill, ageWords, gradeLine,
 *              expectedWords, capture, method, conn }
 *   counts   { fine, due, signin, broken, unscheduled } over the segment.
 * Sign-in comes from the ledger's signIns (the newest run failed with a
 * sign-in fix), never guessed from words.
 */
export function tilesView(status, { ledger = null, seg = 'all' } = {}) {
  const s = status && typeof status === 'object' ? status : {};
  const bySeg = (id) => seg === 'all' || !seg || id === seg;
  const signIn = new Set((ledger && Array.isArray(ledger.signIns) ? ledger.signIns : [])
    .map((x) => `${x.accountId}|${x.connectionKey}`));
  const counts = { fine: 0, due: 0, signin: 0, broken: 0, unscheduled: 0 };
  const artists = [];
  for (const a of Array.isArray(s.artists) ? s.artists : []) {
    if (!bySeg(a.accountId)) continue;
    const openChanges = siteChangesView({ artists: [a] }).rows;
    const lanes = TILE_LANES.map((l) => ({ id: l.id, title: l.title, tiles: [] }));
    for (const conn of Array.isArray(a.connections) ? a.connections : []) {
      const st = tileStatus(conn, signIn.has(`${a.accountId}|${conn.key}`));
      const persona = conn.persona && !conn.persona.primary ? conn.persona.name : null;
      const tile = {
        key: conn.key,
        accountId: a.accountId,
        artist: a.name,
        base: conn.base || null,
        platformKey: conn.platformKey || null,
        label: conn.lane === 'auto' ? (conn.service || conn.label) : (conn.label || conn.service),
        handle: conn.lane === 'auto' ? _handle(conn) : null,
        persona,
        lane: _laneOf(conn),
        status: st,
        // Open site changes for this platform (a different fact from a login).
        siteChanges: openChanges.filter((r) => r.platformKey && (r.platformKey === conn.platformKey || r.platformKey === conn.base)).map((r) => r.id),
        why: tileWhy(conn, st),
        fill: st === 'unscheduled' ? null : tileFill(conn),
        ageWords: ageWordsShort(conn.ageDays),
        gradeLine: conn.gradeLine || null,
        expectedWords: conn.expectedWords || null,
        // A hand capture opens the existing capture window (capture contract
        // services only); an automatic source never gets a Capture door.
        capture: conn.lane === 'team' && conn.platformKey ? conn.platformKey : null,
        method: conn.method || null,
        conn,
      };
      counts[st] += 1;
      lanes.find((l) => l.id === tile.lane).tiles.push(tile);
    }
    const all = lanes.flatMap((l) => l.tiles);
    artists.push({
      accountId: a.accountId,
      name: a.name,
      short: _short(a.name) || a.name,
      total: all.length,
      due: all.filter((t) => t.status === 'due' || t.status === 'signin' || t.status === 'broken').length,
      lanes: lanes.filter((l) => l.tiles.length),
    });
  }
  artists.sort((x, y) => x.name.localeCompare(y.name));
  const total = Object.values(counts).reduce((n, v) => n + v, 0);
  return { artists, counts, total };
}

/** The one tile for (accountId, key), or null. */
export function findTile(status, ledger, accountId, key) {
  const v = tilesView(status, { ledger, seg: accountId || 'all' });
  for (const a of v.artists) for (const l of a.lanes) for (const t of l.tiles) if (t.key === key && t.accountId === accountId) return t;
  return null;
}

/**
 * tileDetail(vm-data, tile) → the detail sheet's facts, all from the models:
 *   weeks    the connection's newest 13 coverage weeks (its first map row),
 *            each { week, family, words }
 *   brings   the map rows' own names for what a read of it records
 *   unlocks  the queue's "Screen › Section" for this service (or none)
 *   notes    the Sources plate's exception lines for this connection
 *   errors   the ledger's outages for this connection, newest first (≤ 4)
 */
export function tileDetail({ coverage = null, queue = null, ledgerData = null } = {}, tile) {
  if (!tile) return null;
  const view = coverage ? coverageView(coverage, tile.accountId) : null;
  const rows = view ? view.lanes.flatMap((l) => l.rows).filter((r) => r.connectionKey === tile.key) : [];
  const first = rows[0] || null;
  const weeks = first ? first.cells.slice(-13).map((c) => ({ week: c.week, family: c.family, state: c.state, words: c.words })) : [];
  // A team row's sub names its data kind ("Who · age & gender"); an
  // automatic row's sub is its handle, so an automatic read says its sample.
  const cs = tile.conn || {};
  const brings = cs.lane === 'team'
    ? [...new Set(rows.map((r) => r.sub).filter(Boolean))]
    : (cs.sample && cs.sample.of != null ? [`Up to ${cs.sample.of} newest ${cs.sample.noun || 'items'}`] : []);
  const svc = String(tile.platformKey || tile.base || '');
  const items = queue && Array.isArray(queue.items) ? queue.items : [];
  const unlocks = [];
  for (const it of items) {
    if (!it.step || String(it.step.platform) !== svc) continue;
    for (const u of it.unlocks || []) {
      const k = `${u.screen} › ${u.section}`;
      if (!unlocks.includes(k)) unlocks.push(k);
    }
  }
  const c = tile.conn || {};
  const notes = [];
  if (c.gradeLine && c.grade !== 'current') notes.push(c.gradeLine);
  if (c.sampleLine) notes.push(c.sampleLine + (c.ceiling && c.ceiling.line ? ` (${c.ceiling.line})` : ''));
  for (const seam of Array.isArray(c.seams) ? c.seams : []) {
    if (seam && seam.day) notes.push(`${_cap(_methodWord(seam.to))} since ${fmtDay(seam.day)}, ${_methodWord(seam.from)} before`);
  }
  for (const f of Array.isArray(c.standingFacts) ? c.standingFacts : []) if (f && f.line) notes.push(f.line);
  const la = ledgerData && Array.isArray(ledgerData.artists) ? ledgerData.artists.find((a) => a.accountId === tile.accountId) : null;
  const errors = (la && Array.isArray(la.outages) ? la.outages : [])
    .filter((o) => o.connectionKey === tile.key || (Array.isArray(o.connections) && o.connections.includes(tile.key)))
    .slice()
    .sort((x, y) => String(y.from || '').localeCompare(String(x.from || '')))
    .slice(0, 4)
    .map((o) => ({
      from: o.from || null,
      to: o.to || null,
      ongoing: !!o.ongoing,
      title: o.title || null,
      cause: o.primaryCause && o.primaryCause.plain ? o.primaryCause.plain : null,
      failures: Number.isFinite(Number(o.failures)) ? Number(o.failures) : null,
      recovered: o.recovery && o.recovery.day ? o.recovery.day : null,
    }));
  return { weeks, brings, unlocks, notes: [...new Set(notes)], errors };
}

/**
 * runStripView({ schedule, queue }, seg) → { days: [{ day, weekday, date,
 * today, auto: [name…], team: bool }], from, to, warnings }
 * The seven days ending on the schedule model's own day: a dot per artist
 * the schedule record says ran automatically that day, a bar when the queue
 * records a team capture session. The warnings are the model's lines.
 */
export function runStripView({ schedule = null, queue = null } = {}, seg = 'all') {
  const s = schedule && typeof schedule === 'object' ? schedule : {};
  const bySeg = (id) => seg === 'all' || !seg || id === seg;
  const end = s.now || (queue && queue.now) || null;
  const endN = _dayNum(end);
  if (endN == null) return null;
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const day = new Date((endN - i) * 86400000).toISOString().slice(0, 10);
    const wd = WEEKDAYS[new Date((endN - i) * 86400000).getUTCDay()];
    const auto = (Array.isArray(s.artists) ? s.artists : [])
      .filter((a) => bySeg(a.accountId) && Array.isArray(a.scheduledDays) && a.scheduledDays.includes(day))
      .map((a) => a.name);
    const team = (queue && Array.isArray(queue.captureSessions) ? queue.captureSessions : [])
      .some((c) => bySeg(c.accountId) && Array.isArray(c.days) && c.days.includes(day));
    days.push({ day, weekday: wd, date: Number(day.slice(8)), today: i === 0, auto, team });
  }
  const warnings = (Array.isArray(s.warnings) ? s.warnings : []).filter((w) => w && w.line)
    .map((w) => ({ code: w.code || null, line: w.line }));
  return { days, from: days[0].day, to: days[6].day, warnings, switchOn: s.switch ? !!s.switch.on : null };
}

/** The sign-in outages behind the Sign-ins disclosure, newest first. */
export function signInHistory(ledger, seg = 'all') {
  const bySeg = (id) => seg === 'all' || !seg || id === seg;
  const out = [];
  for (const a of ledger && Array.isArray(ledger.artists) ? ledger.artists : []) {
    if (!bySeg(a.accountId)) continue;
    for (const o of a.outages || []) {
      const causes = (o.causes || []).map((c) => c.plain).join(' ');
      if (!SIGN_IN_RE.test(causes) && !SIGN_IN_RE.test(o.title || '')) continue;
      out.push({ day: o.to || o.from, from: o.from, title: o.title || '', artist: a.name, label: o.label || null });
    }
  }
  return out.sort((x, y) => String(y.day).localeCompare(String(x.day)));
}
