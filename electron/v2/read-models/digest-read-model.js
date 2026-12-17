'use strict';

// digest-read-model.js — the Friday digest (1.7 U11a; mocks/17 README
// "Friday digest" §3, plan §1.4 / D19 / D26).
//
// COMPOSED, DECIDES NOTHING THE SOURCES ALREADY DECIDE:
//   unusual    weekly-brief-read-model cards[] per artist (usual.js judge,
//              ranking by distance from usual, folds → `same`);
//   soon       events-soon.eventsSoon (D26) — shows, press, radio/TV — and
//              release days from `releases` inside the same 7 days. The quiet
//              check reads every main event type (types: null) on every
//              account, the set events:next-up (rm.nextUp) can name; events
//              that block quiet but are not lines are counted in `more`;
//   needs you  an account with no reading (brief coverage grade 'missing'),
//              pitches due a follow-up (brief pitchesWaiting bands through the
//              shared rule electron/shared/followups.js: D19), open tasks due
//              by the end of the window or late (tasks-recurrence.listOpenTasks).
//
// HONESTY: one window label from the newest reading ("7 days to Sep 30"),
// never the wall clock; a line from an artist whose newest reading is older
// prints its own window. No cross-platform totals: a number line is one
// account. A rounded figure is flagged (`rounded`) and printed with ≈. An
// event sits beside a number only as "Same week" (never "because"). An account
// with no reading (or an incomplete one, or an artist whose brief cannot be
// read) is a Needs-you line, never quiet. `quiet` is a checked fact: no lines,
// at least one account read, nothing needing a capture, and no main event of
// any type in the 7 days. With 2+ accounts on a platform a number line carries the
// handle in its text and banner. Event lines are kind 'show' | 'press' |
// 'radio' (eventType = the stored type); an org-wide event leads with "Team".
//
// The cap is 5 lines (ranked: unusual by distance, then soon by date, then
// needs-you by age); the rest are counted in `more`, never dropped silently.
// Every line's `notifyText` is ≤ 48 characters (the macOS banner truncates)
// and starts with the artist's first name, so the sheet and the notification
// never disagree.
//
// composeDigest({ artists, now?, role? }, ctx = { db }) →
//   { ok, reason, windowLabel, windowTo, quiet, total, lines[], more, coverage, events, week7 }
//
// FROZEN DETAIL (rev 2, critic C1-F1): everything the wide-screen panes draw
// is captured here, at send time, so a past digest never reads live data:
//   unusual line  .detail { change, usual{median,lo,hi}, prevHigh{value,weeksAgo},
//                 total{value,unit}, series12[{weekTo,value|null}], usualBand }
//   event line    .detail { day, centralLabel, time, venue, city, tasks[{body,due,done}]|null }
//   root          .week7 [{ day, label, events[], eventKinds[], releaseTitles[], due|null }]
//   coverage      .byArtist[].accounts[{ platform, handle, judged, usualReason,
//                 usualLow, usualHigh, mid, perWeek, last7, weekRangeLow, weekRangeHigh,
//                 weekLow, weekHigh }]
// Missing stays null, never 0. A "usual" band is frozen only when the judge
// itself called the week usual (rev 3, critic C2-F1), and it always holds
// that week's dot; the raw past-weeks range is weekRangeLow/High, never shaded
// as "usual".
// The digest store (electron/menubar/digest-store.js) freezes it with
// digestId / sentAt; seenAt / prevId / nextId are the store's.
//
// READ-ONLY apart from tasks-recurrence's own self-heal, which runs inside
// listOpenTasks (the one read path every task list uses) and inside
// listEventTasks (reconcileEventTasks for each soon event's task list, critic
// C2-F4). No network, no collection.

const { loadWeeklyBrief, fmtSigned, fmtCount } = require('./weekly-brief-read-model');
const { eventsSoon, SOON_TYPES } = require('./events-soon');
// The Calendar's day rule (event-calendar-read-model), so a release lands on
// the same Central day in the digest and on the Calendar (critic C4).
const { centralDayKey } = require('./_date-utils');
const { dayLabel } = require('./events-read-model');
const { dueFromBands } = require('../../shared/followups');

const CAP = 5;
const NOTIFY_MAX = 48;
const EVENT_KIND = Object.freeze({ show: 'show', press: 'press', radio_tv_sync: 'radio' });
const TEAM_PREFIX = 'Team'; // an org-wide event (no artist) still leads with a name
const APPROX = '≈';
const DAY_MS = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function _shortDay(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : null;
}
function _dayDiff(a, b) {
  const x = Date.parse(`${a}T00:00:00Z`);
  const y = Date.parse(`${b}T00:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / DAY_MS) : null;
}
function _safe(fn) { try { return fn(); } catch (_) { return null; } }
function _first(name) {
  const s = String(name || '').trim();
  return s ? s.split(/\s+/)[0] : '';
}
function _plural(n, one, many) { return `${fmtCount(n)} ${n === 1 ? one : many}`; }

// Grapheme-safe prefix (critic C1-F3): the longest run of whole graphemes
// (emoji, flags, ZWJ sequences, combining marks) whose UTF-16 length is ≤ max,
// so a cut never leaves a lone surrogate in the banner or the frozen VM.
const _SEG = (() => { try { return new Intl.Segmenter(undefined, { granularity: 'grapheme' }); } catch (_) { return null; } })();
function _graphemes(s) {
  return _SEG ? Array.from(_SEG.segment(s), (x) => x.segment) : Array.from(s);
}
function _take(text, max) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return s;
  let out = '';
  for (const g of _graphemes(s)) {
    if (out.length + g.length > max) break;
    out += g;
  }
  return out;
}

/** clipNotify(text) → at most 48 characters, cut on a word with "…", never inside a grapheme. */
function clipNotify(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (s.length <= NOTIFY_MAX) return s;
  const cut = _take(s, NOTIFY_MAX - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 24 ? cut.slice(0, sp) : cut).replace(/[\s·,:;-]+$/, '')}…`;
}
function _notify(artistName, text) {
  const f = _first(artistName);
  return clipNotify(f ? `${f}: ${text}` : text);
}

function windowLabelOf(to) {
  const d = _shortDay(to);
  return d ? `7 days to ${d}` : null;
}

// ── unusual (brief cards) ──────────────────────────────────────────────────

function _unusualLine(card, brief, artist, dupPlatforms) {
  const k = card.kicker || {};
  const pname = k.platformName || card.platform || '';
  const handle = k.account || null;
  // 2+ accounts on one platform: the handle is part of the line, in the sheet
  // AND the banner (the banner never shows `account`), so two Instagram lines
  // can never read the same (critic F4; README: Elias's two Instagram accounts).
  const named = !!(handle && dupPlatforms && dupPlatforms.has(k.platform || card.platform));
  let figure;
  let text;
  let short = null; // the banner's shorter wording when the handle has to fit
  if (card.change && typeof card.change.value === 'number' && Number.isFinite(card.change.value)) {
    const rounded = !!card.change.rounded;
    const usual = card.passport && card.passport.compare && card.passport.compare.usual
      && typeof card.passport.compare.usual.median === 'number' ? card.passport.compare.usual.median : null;
    // A release's passport noun is "plays of <song>"; the line already names
    // the song, so its noun is plain "plays" (critic F2: no repeated title).
    const isRelease = card.kind === 'release' && !!card.releaseTitle;
    const noun = isRelease ? 'plays'
      : ((card.passport && card.passport.noun) || (card.kind === 'audience' ? 'followers' : 'plays'));
    figure = { value: card.change.value, rounded, unit: noun, usual };
    const shown = `${rounded ? `${APPROX} ` : ''}${fmtSigned(card.change.value)}`;
    if (isRelease) {
      text = `“${card.releaseTitle}” ${pname} ${noun} ${shown}`;
      // The banner keeps the figure: the title shrinks to fit, never the number.
      short = _fitTitle(card.releaseTitle, ` ${shown} ${noun}`, _first(artist.name));
    } else {
      text = named ? `${pname} ${handle} ${noun} ${shown}` : `${pname} ${noun} ${shown}`;
      // Figure before noun in the banner, so a long noun is what gets clipped.
      short = named ? `${handle} ${shown} ${noun}` : `${pname} ${shown} ${noun}`;
    }
  } else if (card.kind === 'post' && card.post && typeof card.post.ratio === 'number' && Number.isFinite(card.post.ratio)) {
    figure = { value: card.post.ratio, rounded: true, unit: '× usual', usual: null };
    const word = card.post.typeWord || 'post';
    const ratio = `${APPROX} ${fmtRatio(card.post.ratio)}× usual`;
    text = named ? `${pname} ${handle} ${word} ${ratio}` : `${pname} ${word} ${ratio}`;
    if (named) short = `${handle} ${word} ${ratio}`;
  } else {
    return null; // no figure: never a 0, never a line
  }
  const f = card.folded;
  const same = f && f.publishedDay
    ? { day: f.publishedDay, label: `${_shortDay(f.publishedDay)} · ${f.typeWord || 'Post'} posted` }
    : null;
  const door = card.door || {};
  return {
    kind: 'unusual',
    section: 'unusual',
    artistId: artist.id,
    artistName: artist.name,
    figure,
    text,
    notifyText: _notify(artist.name, short || text),
    window: brief.week && brief.week.to ? brief.week.to : null, // resolved against the digest label below
    seenAt: null,
    account: card.kind === 'release' || card.kind === 'streams' ? null : { platform: card.platform || null, handle },
    same,
    route: { name: door.route || 'today', params: door.params || {} },
    note: card.usualLine || card.headline || card.sub || card.sentence || null,
    detail: _safe(() => _unusualDetail(card, figure)),
    _rank: typeof card.distance === 'number' && Number.isFinite(card.distance) ? card.distance : 0,
  };
}

// ── frozen detail (critic C1-F1) ────────────────────────────────────────────
// What the wide-screen panes draw, captured AT SEND TIME so a past digest
// never reads live data. Missing stays null, never 0. Bounded: 12 weeks,
// 12 tasks, 7 days, one row per account.

const SERIES_WEEKS = 12;
const DETAIL_TASKS = 12;

function _addDays(day, n) {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) ? new Date(t + n * DAY_MS).toISOString().slice(0, 10) : null;
}
function _num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function _signedText(v, rounded) { return v == null ? null : `${rounded ? `${APPROX} ` : ''}${fmtSigned(v)}`; }
function _countText(v, rounded) { return v == null ? null : `${rounded ? `${APPROX} ` : ''}${fmtCount(v)}`; }

/**
 * _series12(points, end, last) → 12 weekly changes ending on `end` (the
 * comparison's newest reading), oldest first: [{ weekTo, value|null, rounded }].
 * A week's change is the newest reading inside it minus the newest reading
 * inside the week before; either missing → null (a gap, never 0). The final
 * week is the card's own judged comparison (`last`), so the tall bar and the
 * change tile can never disagree.
 */
function _series12(points, end, last) {
  // `last.days` (critic C2-F2): the judged change may span more than 7 days
  // ("over 10 days"); the bar says so (days / over) so it is never read as one
  // ordinary week on the shared scale.
  if (!end) return null;
  const list = (Array.isArray(points) ? points : [])
    .filter((p) => p && typeof p.date === 'string' && _num(p.value) != null)
    .slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const level = (to) => {
    const from = _addDays(to, -6);
    let pick = null;
    for (const p of list) if (p.date >= from && p.date <= to) pick = p;
    return pick;
  };
  const out = [];
  for (let k = SERIES_WEEKS - 1; k >= 0; k -= 1) {
    const weekTo = _addDays(end, -7 * k);
    if (k === 0 && last && _num(last.value) != null) {
      const days = _num(last.days);
      out.push({ weekTo, value: last.value, rounded: !!last.rounded, from: last.from || null, days, over: days != null && days !== 7 });
      continue;
    }
    const a = level(_addDays(weekTo, -7));
    const b = level(weekTo);
    out.push(a && b
      ? { weekTo, value: b.value - a.value, rounded: (a.step || 0) > 0 || (b.step || 0) > 0 }
      : { weekTo, value: null, rounded: false });
  }
  return out;
}

function _unusualDetail(card, figure) {
  const compare = card.passport && card.passport.compare ? card.passport.compare : null;
  const u = compare && compare.usual ? compare.usual : null;
  const usual = u && _num(u.median) != null
    ? { median: u.median, lo: _num(u.lo), hi: _num(u.hi), approx: true, text: `${APPROX} ${fmtSigned(u.median)}` }
    : null;
  if (!figure || figure.unit === '× usual') {
    return { kind: 'unusual', change: null, usual, prevHigh: null, total: null, series12: null, usualBand: usual ? { lo: usual.lo, hi: usual.hi, median: usual.median, basis: 'past_weeks_range' } : null };
  }
  const rd = card.readings || null;
  const end = (rd && rd.new && rd.new.date) || (compare && compare.to && compare.to.date) || null;
  const series12 = card.evidence && Array.isArray(card.evidence.points)
    ? _series12(card.evidence.points, end, { value: figure.value, rounded: figure.rounded, from: rd && rd.base ? rd.base.date : null, days: rd ? rd.days : null })
    : null;
  let prevHigh = null;
  if (series12) {
    const prior = series12.slice(0, -1);
    let idx = -1;
    for (let i = 0; i < prior.length; i += 1) if (prior[i].value != null && (idx < 0 || prior[i].value > prior[idx].value)) idx = i;
    if (idx >= 0) {
      const weeksAgo = prior.length - idx;
      prevHigh = { value: prior[idx].value, rounded: !!prior[idx].rounded, weekTo: prior[idx].weekTo, weeksAgo, known: prior.filter((x) => x.value != null).length, text: _signedText(prior[idx].value, prior[idx].rounded) };
    }
  }
  const totalN = rd && rd.new && _num(rd.new.value) != null ? rd.new.value : (compare && compare.to ? _num(compare.to.n) : null);
  const totalRounded = !!(rd && rd.new && (rd.new.step || 0) > 0);
  const totalUnit = card.kind === 'release' || card.kind === 'streams' ? 'plays to date' : figure.unit;
  const total = totalN == null ? null
    : { value: totalN, rounded: totalRounded, unit: totalUnit, date: end, text: _countText(totalN, totalRounded) };
  return {
    kind: 'unusual',
    change: { value: figure.value, rounded: figure.rounded, unit: figure.unit, text: _signedText(figure.value, figure.rounded), from: rd && rd.base ? rd.base.date : null, to: end, days: rd ? _num(rd.days) : null },
    usual,
    prevHigh,
    total,
    series12,
    usualBand: usual ? { lo: usual.lo, hi: usual.hi, median: usual.median, basis: 'past_weeks_range' } : null,
  };
}

/** fmtRatio(r) → one decimal under 10× ("2.4"), whole numbers from 10× ("12") (critic F3). */
function fmtRatio(r) {
  if (!(typeof r === 'number' && Number.isFinite(r))) return '';
  if (Math.abs(r) >= 10) return fmtCount(Math.round(r));
  const s = (Math.round(r * 10) / 10).toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

// The release banner: “Title” + tail, with the title cut (…) so that the whole
// tail (the figure) fits in NOTIFY_MAX after "<First>: ".
function _fitTitle(title, tail, first) {
  const lead = first ? first.length + 2 : 0;
  const room = NOTIFY_MAX - lead - tail.length - 2; // 2 = the quotes
  const t = String(title || '').trim();
  if (room <= 1) return tail.trim();
  const fit = t.length <= room ? t : `${_take(t, room - 1).trimEnd()}…`;
  return `“${fit}”${tail}`;
}

// The soon banner (critic C3): "<First>: <head><tail>" where the tail is the
// day (" · Sat, Oct 3" / " out Mon, Oct 5"), the fact the line exists for.
// The head (title / venue) is cut with "…" so the tail always survives whole.
function _fitHead(name, head, tail) {
  const f = _first(name);
  const lead = f ? f.length + 2 : 0;
  const room = NOTIFY_MAX - lead - tail.length;
  const h = String(head || '').replace(/\s+/g, ' ').trim();
  const fit = h.length <= room ? h : (room > 1 ? `${_take(h, room - 1).trimEnd()}…` : '');
  return _notify(name, `${fit}${tail}`.trim());
}

// ── soon (events + releases) ───────────────────────────────────────────────

// The show pane's tasks, read-only and frozen: every task tied to the event
// (done ones included, so the pane can show progress). null = could not be
// read (before 069, a test DB), never an invented empty list.
function _eventDetail(v, when, eventTasks) {
  let tasks = null;
  let tasksMore = 0;
  const id = v.groupId || v.id;
  if (typeof eventTasks === 'function') {
    const all = _safe(() => eventTasks(id));
    if (Array.isArray(all)) {
      tasks = all.slice(0, DETAIL_TASKS).map((t) => ({ noteId: t.noteId || null, body: _take(String(t.body || ''), 160), due: t.due || null, done: !!t.done }));
      tasksMore = Math.max(0, all.length - DETAIL_TASKS);
    }
  }
  return {
    kind: 'event',
    day: v.centralDay || null,
    centralLabel: when || null,
    time: v.central && v.central.time ? v.central.time : null,
    allDay: !!v.allDay,
    title: v.title || null,
    venue: v.venue || null,
    city: v.city || null,
    tasks,
    tasksMore,
  };
}

function _eventLine(v, artistById, today, eventTasks) {
  const artist = (v.accountId && artistById.get(v.accountId)) || null;
  const away = _dayDiff(today, v.centralDay);
  const what = v.type === 'show' ? (v.venue || v.title) : v.title;
  const when = v.central && v.central.time ? v.central.label : dayLabel(v.centralDay);
  const text = `${what}${v.type === 'show' && v.city ? `, ${v.city}` : ''}`;
  return {
    kind: EVENT_KIND[v.type] || 'show',
    eventType: v.type,
    section: 'soon',
    artistId: artist ? artist.id : null,
    artistName: artist ? artist.name : null,
    figure: { value: away, rounded: false, unit: away === 1 ? 'day' : 'days', usual: null, day: v.centralDay },
    text,
    notifyText: _fitHead(artist ? artist.name : TEAM_PREFIX, what, ` · ${dayLabel(v.centralDay)}`),
    window: null,
    seenAt: null,
    account: null,
    same: null,
    route: { name: 'event-calendar', params: { event: v.groupId || v.id } },
    note: when,
    eventId: v.groupId || v.id,
    detail: _safe(() => _eventDetail(v, when, eventTasks)),
    _rank: v.centralDay,
  };
}

function _releaseLines(db, artists, today, to) {
  if (!artists.length) return [];
  let rows = [];
  try {
    rows = db.prepare(`SELECT id, account_id, title, release_date FROM releases WHERE account_id IN (${artists.map(() => '?').join(',')})`)
      .all(...artists.map((a) => a.id));
  } catch (_) { return []; }
  const byId = new Map(artists.map((a) => [a.id, a]));
  const out = [];
  for (const r of rows) {
    const day = centralDayKey(r.release_date);
    if (!day || day < today || day > to) continue;
    const a = byId.get(r.account_id);
    const away = _dayDiff(today, day);
    const title = String(r.title || 'A release');
    out.push({
      kind: 'release',
      section: 'soon',
      artistId: a.id,
      artistName: a.name,
      figure: { value: away, rounded: false, unit: away === 1 ? 'day' : 'days', usual: null, day },
      text: `${title} out ${dayLabel(day)}`,
      notifyText: _fitHead(a.name, title, ` out ${dayLabel(day)}`),
      window: null,
      seenAt: null,
      account: null,
      same: null,
      route: { name: 'music', params: { section: 'release', releaseId: r.id } },
      note: null,
      releaseTitle: title,
      _rank: day,
    });
  }
  return out;
}

// ── needs you ──────────────────────────────────────────────────────────────

// `tasks` is the artist's open tasks through the window, or null when they
// could not be read (before 069, or no task tables): no line, never "0 tasks".
function _taskLine(artist, today, to, tasks) {
  if (!Array.isArray(tasks)) return null;
  const due = tasks.filter((t) => t && t.due && t.due <= to);
  if (!due.length) return null;
  due.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
  const head = due[0];
  const late = _dayDiff(head.due, today);
  const when = late > 0 ? `${late} ${late === 1 ? 'day' : 'days'} late` : (late === 0 ? 'due today' : `due ${_shortDay(head.due)}`);
  const events = new Set(due.map((t) => t.eventTitle).filter(Boolean));
  const show = events.size === 1 ? [...events][0] : null;
  const text = due.length === 1
    ? `${_take(String(head.body || 'Task').split('\n')[0], 80)} · ${when}`
    : `${_plural(due.length, 'task', 'tasks')} due${show ? ` · ${show}` : ''} · first ${when}`;
  return {
    kind: 'tasks',
    section: 'needs',
    artistId: artist.id,
    artistName: artist.name,
    figure: { value: due.length, rounded: false, unit: due.length === 1 ? 'task' : 'tasks', usual: null },
    text,
    notifyText: _notify(artist.name, text),
    window: null,
    seenAt: null,
    account: null,
    same: null,
    route: head.eventId ? { name: 'event-calendar', params: { event: head.eventId } } : { name: 'journal', params: { kind: 'task' } },
    note: show ? `For ${show}` : null,
    tasks: due.slice(0, 8).map((t) => ({ noteId: t.noteId, body: _take(String(t.body || ''), 160), due: t.due, eventTitle: t.eventTitle || null })),
    _rank: -(late == null ? 0 : late),
  };
}

function _pitchLine(brief, artist) {
  const pw = brief.needsYou && brief.needsYou.pitchesWaiting;
  if (!pw) return null;
  const { due, oldestLabel } = dueFromBands(pw.bands);
  if (!due) return null;
  const text = `${_plural(due, 'pitch', 'pitches')} waiting 30+ days`;
  return {
    kind: 'pitches',
    section: 'needs',
    artistId: artist.id,
    artistName: artist.name,
    figure: { value: due, rounded: false, unit: due === 1 ? 'pitch' : 'pitches', usual: null },
    text,
    notifyText: _notify(artist.name, text),
    window: null,
    seenAt: null,
    account: null,
    same: null,
    route: { name: 'music', params: { section: 'pitching' } },
    note: oldestLabel ? `Oldest: ${oldestLabel.toLowerCase()}` : null,
    _rank: -30,
  };
}

// Coverage, with the brief's own "need a capture" rule (weekly-brief
// _coverage: need = incomplete + missing). An INCOMPLETE source was not fully
// read, so it is a Needs-you line and blocks "quiet" exactly like a missing
// one (critic F3); only 'current' counts as read. 'stopped' is a deliberate
// stop the owner chose and is neither read nor needed.
const NEED_GRADES = new Set(['missing', 'incomplete']);
function _coverageOf(brief) {
  const chips = (brief.coverage && Array.isArray(brief.coverage.all) ? brief.coverage.all : []).filter((c) => c.lane !== 'import');
  const read = chips.filter((c) => c.grade === 'current').reduce((n, c) => n + (c.accounts || 1), 0);
  const missing = chips.filter((c) => NEED_GRADES.has(c.grade));
  const perPlatform = new Map();
  for (const c of chips) perPlatform.set(c.platform, (perPlatform.get(c.platform) || 0) + (c.accounts || 1));
  return {
    read,
    missingCount: missing.reduce((n, c) => n + (c.accounts || 1), 0),
    missing,
    dupPlatforms: new Set([...perPlatform].filter(([, n]) => n > 1).map(([p]) => p)),
    platforms: chips.map((c) => ({ platform: c.platform, name: c.name, grade: c.grade, accounts: c.accounts || 1, date: c.date || null })),
  };
}

/**
 * _accountsOf(brief) → one row per social account for the quiet sheet, frozen:
 * [{ platform, handle|null, label, judged, usualReason, usualLow, usualHigh,
 *    bandWidened, mid, perWeek, last7, days, rounded, weekRangeLow,
 *    weekRangeHigh, k, weekLow, weekHigh, asOf, small }] from the brief's
 * ledger (the same usual.js verdict the brief judged with).
 *
 * THE BAND IS THE JUDGE'S (rev 3, critic C2-F1). usual.js lo / hi are the raw
 * smallest and largest past week, filled even with too little history, and
 * the judge decides on median ± MAD, not on them, so a week it calls usual can
 * sit outside [lo, hi]. So:
 *   judged      the judge's own verdict: true (unusual) / false (usual) /
 *               null (not judged: too little history, source changed …).
 *   usualLow/High  set ONLY when judged === false and the usual is known
 *               (median non-null): the past weeks' range, widened to take in
 *               this week's per-week rate (bandWidened says it was). It always
 *               holds the dot, so it never contradicts "Everything within usual".
 *   mid         the judge's median, null unless the usual is known; never for a
 *               rolling gauge (its median is an absolute swing, not a tick).
 *   perWeek     this comparison's per-week rate: the dot, in the band's units.
 *   last7       the raw change over `days` (may be "over 10 days").
 *   weekRangeLow/High  the raw past-weeks range (k weeks), never "usual".
 * An account under the ledger floor keeps its row with null figures (missing
 * is never 0).
 */
function _accountsOf(brief) {
  const out = [];
  for (const r of Array.isArray(brief.ledger) ? brief.ledger : []) {
    if (!r) continue;
    if (r.kind === 'footer' && Array.isArray(r.small)) {
      for (const x of r.small) {
        out.push({ platform: _platformOfKey(x.platformKey), handle: null, label: x.label || null, judged: null, usualReason: 'small', usualLow: null, usualHigh: null, bandWidened: false, mid: null, perWeek: null, last7: null, days: null, rounded: false, weekRangeLow: null, weekRangeHigh: null, k: null, weekLow: null, weekHigh: null, asOf: null, small: true });
      }
      continue;
    }
    if (!r.accountKey || !r.passport) continue;
    const cp = r.passport.compare || {};
    const u = cp.usual || {};
    const spark = Array.isArray(r.spark) ? r.spark : [];
    const weekly = [];
    for (let i = 1; i < spark.length; i += 1) {
      const a = _num(spark[i - 1] && spark[i - 1].value);
      const b = _num(spark[i] && spark[i].value);
      if (a != null && b != null) weekly.push(b - a);
    }
    const last7 = _num(cp.delta);
    const days = _num(cp.days);
    const perWeek = _num(cp.perWeek) != null ? cp.perWeek
      : (last7 != null && days != null && days > 0 ? (days === 7 ? last7 : last7 * 7 / days) : null);
    const judged = cp.unusual === true ? true : (cp.unusual === false ? false : null);
    const rolling = r.kind === 'gauge';
    const median = rolling ? null : _num(u.median);
    const rangeLo = _num(u.lo);
    const rangeHi = _num(u.hi);
    let usualLow = null;
    let usualHigh = null;
    let bandWidened = false;
    if (judged === false && median != null && rangeLo != null && rangeHi != null && perWeek != null) {
      usualLow = Math.min(rangeLo, perWeek);
      usualHigh = Math.max(rangeHi, perWeek);
      bandWidened = usualLow < rangeLo || usualHigh > rangeHi;
    }
    const usualReason = judged !== null ? null
      : (cp.reason && cp.reason !== 'within_rounding' ? cp.reason : (_num(u.median) == null ? 'too_little_history' : 'not_judged'));
    const all = [...weekly, ...(last7 != null ? [last7] : [])];
    out.push({
      platform: r.platform || null,
      handle: (r.passport.whose && r.passport.whose.handle) || null,
      label: r.label || null,
      judged,
      usualReason,
      usualLow,
      usualHigh,
      bandWidened,
      mid: judged === null ? null : median,
      perWeek,
      last7,
      days,
      rounded: !!(r.passport.exact && r.passport.exact.mark === 'rounded'),
      weekRangeLow: rangeLo,
      weekRangeHigh: rangeHi,
      k: _num(u.k),
      weekLow: all.length ? Math.min(...all) : null,
      weekHigh: all.length ? Math.max(...all) : null,
      asOf: r.asOf || null,
      small: false,
    });
  }
  return out;
}
function _platformOfKey(k) { return k ? String(k).split(/[:_]/)[0] || null : null; }

/** Platforms where the brief's cards name 2+ different handles. */
function _cardDupPlatforms(cards) {
  const handles = new Map();
  for (const c of cards || []) {
    const k = (c && c.kicker) || {};
    const p = k.platform || (c && c.platform);
    if (!p || !k.account) continue;
    if (!handles.has(p)) handles.set(p, new Set());
    handles.get(p).add(k.account);
  }
  return new Set([...handles].filter(([, s]) => s.size > 1).map(([p]) => p));
}

function _missingLine(chip, artist, today, handles) {
  const ago = chip.date ? _dayDiff(chip.date, today) : null;
  const n = chip.accounts || 1;
  // The handles only when they name exactly the accounts this chip counts
  // (critic C1-F4); otherwise the count alone, never a guess.
  const named = Array.isArray(handles) && handles.length === n && n > 1 ? handles : null;
  const who = n > 1 ? `${chip.name} (${named ? named.join(', ') : `${fmtCount(n)} accounts`})` : chip.name;
  const day = chip.date ? _shortDay(chip.date) : null;
  const text = chip.grade === 'incomplete'
    ? `${who} reading incomplete${day ? ` · ${day}` : ''}`
    : (day ? `No ${who} reading since ${day}` : `No ${who} reading yet`);
  // The banner leads with the date (the fact the line exists for), then the
  // account count, so the clip never eats "since Sep 3".
  const accts = n > 1 ? ` · ${fmtCount(n)} accts` : '';
  const short = chip.grade === 'incomplete'
    ? `${chip.name} reading incomplete${day ? ` · ${day}` : ''}${accts}`
    : (day ? `No ${chip.name} since ${day}${accts}` : `No ${chip.name} reading yet${accts}`);
  return {
    kind: 'missing',
    grade: chip.grade === 'incomplete' ? 'incomplete' : 'missing',
    section: 'needs',
    artistId: artist.id,
    artistName: artist.name,
    figure: ago == null ? { value: null, rounded: false, unit: 'not read', usual: null } : { value: ago, rounded: false, unit: ago === 1 ? 'day' : 'days', usual: null },
    text,
    notifyText: _notify(artist.name, short),
    window: null,
    seenAt: null,
    account: { platform: chip.platform || null, handle: n === 1 && Array.isArray(handles) && handles.length === 1 ? handles[0] : null, accounts: n, handles: named },
    same: null,
    route: { name: 'status', params: {} },
    note: chip.ageText || null,
    _rank: -(ago == null ? 1e6 : ago),
  };
}

// An artist whose brief could not be read at all: never silently quiet.
function _unreadableLine(artist) {
  const text = 'Not read this week';
  return {
    kind: 'missing',
    grade: 'unreadable',
    section: 'needs',
    artistId: artist.id,
    artistName: artist.name,
    figure: { value: null, rounded: false, unit: 'not read', usual: null },
    text,
    notifyText: _notify(artist.name, text),
    window: null,
    seenAt: null,
    account: null,
    same: null,
    route: { name: 'status', params: {} },
    note: 'This artist’s readings could not be loaded when the digest was made.',
    _rank: -1e6,
  };
}

// ── compose ────────────────────────────────────────────────────────────────

function composeDigest({ artists = null, now = null, role = 'writer' } = {}, ctx = {}) {
  const db = ctx && ctx.db;
  if (!db) return { ok: false, reason: 'no_db', windowLabel: null, windowTo: null, quiet: false, total: 0, lines: [], more: { count: 0, note: null, lines: 0, events: 0 }, coverage: { accountsRead: 0, accountsMissing: 0, byArtist: [] }, events: null };
  const nowIso = new Date(now == null ? Date.now() : (now instanceof Date ? now.getTime() : Date.parse(String(now)))).toISOString();
  let list = Array.isArray(artists) ? artists.filter((a) => a && typeof a.id === 'string') : null;
  if (!list) {
    try { list = db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY name').all(); } catch (_) { list = []; }
  }
  // No artist to read is not a digest (critic C2): an empty one would use up
  // the week with no banner. ok:false lets the timer retry, then rest.
  if (!list.length) return { ok: false, reason: 'no_artists', windowLabel: null, windowTo: null, quiet: false, total: 0, lines: [], more: { count: 0, note: null, lines: 0, events: 0 }, coverage: { accountsRead: 0, accountsMissing: 0, byArtist: [] }, events: null };
  const listOpenTasks = (ctx && ctx.listOpenTasks) || require('../write-models/tasks-recurrence').listOpenTasks;
  const loadBrief = (ctx && ctx.loadBrief) || loadWeeklyBrief;
  const artistById = new Map(list.map((a) => [a.id, a]));

  // D26. Lines: the SOON_TYPES set (shows, press, radio/TV). Quiet: EVERY
  // main, non-hold event in the same 7 days, any type, any account (archived
  // ones too), the set the events:next-up IPC (events-read-model.nextUp) can
  // name. So a quiet digest never sits beside a Next-up event, whatever its
  // type; an event that blocks quiet but is not a line is counted in `more`.
  const soon = eventsSoon({ accountIds: null, now: nowIso }, { db }) || { available: false, today: null, to: null, events: [], then: null };
  const soonAll = soon.available ? (eventsSoon({ accountIds: null, now: nowIso, types: null }, { db }) || null) : null;
  const today = soon.today;
  const to = soon.to;

  const unusual = [];
  const needs = [];
  const byArtist = [];
  let newest = null;
  let accountsRead = 0;
  let accountsMissing = 0;
  let unreadable = 0;
  let unusualUncounted = 0; // unusual moves with no figure to print: counted in `more`
  const listEventTasks = (ctx && ctx.listEventTasks) || ((id) => require('../write-models/tasks-recurrence').listEventTasks({ eventId: id }, { db }));
  for (const a of list) {
    let brief = null;
    try { brief = loadBrief(db, { accountId: a.id, now: nowIso, role: role === 'reader' ? 'reader' : 'writer' }); } catch (_) { brief = null; }
    if (!brief || !brief.ok) {
      byArtist.push({ artistId: a.id, name: a.name, read: 0, missing: 0, platforms: [], accounts: null, unreadable: true });
      needs.push(_unreadableLine(a));
      unreadable += 1;
      continue;
    }
    if (brief.week && brief.week.to && (!newest || brief.week.to > newest)) newest = brief.week.to;
    const cov = _coverageOf(brief);
    const dup = new Set([...cov.dupPlatforms, ..._cardDupPlatforms(brief.cards)]);
    for (const card of brief.cards || []) {
      const l = _unusualLine(card, brief, a, dup);
      if (l) unusual.push(l);
    }
    // Past the brief's 4 cards (critic F1): ranks 5-8 (alsoUnusual) and the
    // rest (moreUnusualList) are lines too, ranked after every carded move in
    // their brief order. A row without a figure (a post row carries none) is
    // still counted (`more.unusual`), never dropped silently.
    const extra = [...(Array.isArray(brief.alsoUnusual) ? brief.alsoUnusual : []),
      ...(Array.isArray(brief.moreUnusualList) ? brief.moreUnusualList : [])];
    for (const row of extra) {
      const l = _unusualLine(row, brief, a, dup);
      if (l) { l._rank = -(Number(row.rank) || 999); unusual.push(l); } else unusualUncounted += 1;
    }
    // A brief that gives only a count past the list still counts.
    const listed = Array.isArray(brief.moreUnusualList) ? brief.moreUnusualList.length : 0;
    if (Number.isInteger(brief.moreUnusual) && brief.moreUnusual > listed) unusualUncounted += brief.moreUnusual - listed;
    accountsRead += cov.read;
    accountsMissing += cov.missingCount;
    const accounts = _safe(() => _accountsOf(brief)) || [];
    byArtist.push({ artistId: a.id, name: a.name, read: cov.read, missing: cov.missingCount, platforms: cov.platforms, accounts });
    for (const chip of cov.missing) {
      const handles = accounts.filter((x) => x.platform === chip.platform && x.handle).map((x) => x.handle);
      needs.push(_missingLine(chip, a, today, handles));
    }
    const p = _pitchLine(brief, a);
    if (p) needs.push(p);
    if (today && to) {
      const tasks = _safe(() => listOpenTasks({ accountId: a.id, throughDay: to, limit: 200 }, { db }) || []);
      const t = _taskLine(a, today, to, tasks);
      if (t) needs.push(t);
    }
  }

  // week7's tasks due per day (critic C2-F3): ONE read across the org (no
  // accountId), so a Team task (no artist) counts beside the Team show it
  // belongs to. Only tasks of an artist in this digest, or of no artist, count.
  // Unreadable, or possibly cut off at the read limit → null (never a partial
  // count printed as a true one).
  let dueByDay = null;
  if (today && to) {
    const all = _safe(() => listOpenTasks({ fromDay: today, throughDay: to, limit: WEEK7_TASK_LIMIT }, { db }));
    if (Array.isArray(all) && all.length < WEEK7_TASK_LIMIT) {
      dueByDay = new Map();
      for (const t of all) {
        if (!t || !t.due || t.due < today || t.due > to) continue;
        if (t.accountId && !artistById.has(t.accountId)) continue;
        dueByDay.set(t.due, (dueByDay.get(t.due) || 0) + 1);
      }
    }
  }

  const windowTo = newest;
  const windowLabel = windowLabelOf(newest);
  for (const l of unusual) l.window = l.window && l.window !== newest ? windowLabelOf(l.window) : null;

  const soonLines = [];
  const listedIds = new Set();
  if (soon.available) {
    // eventsSoon already holds only SOON_TYPES (the one type rule, shared with
    // Today's Next-up), so every event it returns is a line here.
    for (const v of soon.events) if (!v.accountId || artistById.has(v.accountId)) { soonLines.push(_eventLine(v, artistById, today, listEventTasks)); listedIds.add(_evKey(v)); }
  }
  // Main events in the window that are not lines (campaign / release-milestone
  // / "other" types, or an account outside the artist list): never dropped
  // silently, they block quiet and are counted in `more` ("on Calendar").
  const unlistedEvents = soonAll && soonAll.available
    ? new Set(soonAll.events.map(_evKey).filter((k) => !listedIds.has(k))).size : 0;
  if (today && to) soonLines.push(..._releaseLines(db, list, today, to));

  unusual.sort((x, y) => y._rank - x._rank || String(x.text).localeCompare(String(y.text)));
  soonLines.sort((x, y) => (x._rank < y._rank ? -1 : x._rank > y._rank ? 1 : 0) || String(x.text).localeCompare(String(y.text)));
  needs.sort((x, y) => x._rank - y._rank || String(x.text).localeCompare(String(y.text)));
  const all = [...unusual, ...soonLines, ...needs].map((l) => { const { _rank, ...rest } = l; return rest; });
  const lines = all.slice(0, CAP);
  const overflow = all.length - lines.length;
  const onToday = overflow + unusualUncounted;
  const moreCount = onToday + unlistedEvents;
  const moreNote = [onToday > 0 ? `+${fmtCount(onToday)} more on Today` : null,
    unlistedEvents > 0 ? `+${fmtCount(unlistedEvents)} more on Calendar` : null].filter(Boolean).join(' · ') || null;
  const week7 = _safe(() => _week7(today, to, soonAll && soonAll.available ? soonAll.events : (soon.available ? soon.events : null), soonLines, dueByDay));
  return {
    ok: true,
    reason: null,
    now: nowIso,
    today,
    windowLabel,
    windowTo,
    // A checked fact: nothing to say, at least one account read, every artist
    // readable, no account needing a capture, and no main event of ANY type on
    // ANY account in the 7 days (so Today's Next-up can never name an event
    // beside "quiet").
    quiet: all.length === 0 && unlistedEvents === 0 && unusualUncounted === 0 && accountsRead > 0 && accountsMissing === 0 && unreadable === 0
      && (!soon.available || (soon.events.length === 0 && (!soonAll || !soonAll.available || soonAll.events.length === 0))),
    // Every Today-bound item: lines plus unusual moves with no figure to print.
    total: all.length + unusualUncounted,
    lines,
    more: { count: moreCount, note: moreNote, lines: overflow, unusual: unusualUncounted, events: unlistedEvents },
    coverage: { accountsRead, accountsMissing, unreadable, byArtist },
    week7,
    events: { available: !!soon.available, from: soon.from || null, to: soon.to || null, types: [...SOON_TYPES], count: soonLines.filter((l) => l.eventType).length, unlisted: unlistedEvents, byKind: _countKinds(soonLines), then: soon.then ? { id: soon.then.groupId || soon.then.id, day: soon.then.centralDay, title: soon.then.title, type: soon.then.type } : null },
  };
}

function _evKey(v) { return String(v.groupId || v.id); }

/**
 * _week7(today, to, events, soonLines, dueByDay) → the next 7 Central days,
 * frozen: [{ day, label, events:[{ id, type, kind, title }], eventKinds[],
 * releaseTitles[], due|null }]. `events` is every main event in the window
 * (any type, the quiet set); null when events could not be read. `due` is
 * null when tasks could not be read (never 0 for unknown).
 */
const WEEK7_TASK_LIMIT = 2000;

function _week7(today, to, events, soonLines, dueByDay) {
  if (!today || !to) return null;
  const out = [];
  for (let d = today, i = 0; d && d <= to && i < 31; d = _addDays(d, 1), i += 1) {
    const evs = Array.isArray(events) ? events.filter((v) => v.centralDay === d) : null;
    const seen = new Set();
    const list = evs ? evs.filter((v) => { const k = _evKey(v); if (seen.has(k)) return false; seen.add(k); return true; })
      .map((v) => ({ id: _evKey(v), type: v.type || null, kind: EVENT_KIND[v.type] || null, title: v.title || null })) : null;
    out.push({
      day: d,
      label: dayLabel(d),
      events: list,
      eventKinds: list ? [...new Set(list.map((x) => x.kind || x.type).filter(Boolean))] : null,
      releaseTitles: soonLines.filter((l) => l.kind === 'release' && l.figure && l.figure.day === d).map((l) => l.releaseTitle || l.text),
      due: dueByDay ? (dueByDay.get(d) || 0) : null,
    });
  }
  return out;
}

function _countKinds(lines) {
  const out = { show: 0, press: 0, radio: 0 };
  for (const l of lines) if (l.eventType && l.kind in out) out[l.kind] += 1;
  return out;
}

/** notificationOf(vm) → { title, subtitle, body } for the macOS banner. */
function notificationOf(vm) {
  const lines = (vm && Array.isArray(vm.lines)) ? vm.lines : [];
  const sub = (vm && vm.windowLabel) || '';
  if (vm && vm.quiet) return { title: 'Friday digest', subtitle: sub, body: 'Quiet week: everything within usual.' };
  const evMore = vm && vm.more && Number.isInteger(vm.more.events) ? vm.more.events : 0;
  // Only events that are not lines (a campaign, an archived account's show):
  // not quiet, so say where they are rather than nothing.
  if (!lines.length && evMore > 0) return { title: 'Friday digest', subtitle: sub, body: clipNotify(`${_plural(evMore, 'event', 'events')} in 7 days · on Calendar`) };
  const unMore = vm && vm.more && Number.isInteger(vm.more.unusual) ? vm.more.unusual : 0;
  if (!lines.length && unMore > 0) return { title: 'Friday digest', subtitle: sub, body: clipNotify(`${_plural(unMore, 'unusual move', 'unusual moves')} · on Today`) };
  if (!lines.length) return null; // nothing read and nothing to say: no banner
  const total = vm.total || lines.length;
  const title = total > lines.length ? `Friday digest · top ${lines.length} of ${total}` : `Friday digest · ${_plural(total, 'line', 'lines')}`;
  return { title, subtitle: sub, body: lines.map((l) => clipNotify(l.notifyText)).join('\n') };
}

module.exports = { composeDigest, notificationOf, clipNotify, windowLabelOf, DIGEST_CAP: CAP, NOTIFY_MAX };
