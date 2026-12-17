'use strict';

// read-models/show-echo-read-model.js — X3, show echo, and the city's
// standing on Next up (1.9 Plan F, task 7).
//
//   loadShowEcho(db, { accountId, eventId, now, impact = computeImpactWindow })
//     → { available, reason, show, placeKey, platforms, artistWide, text, heldHere, sourceFacts }
//   nextUpStanding(db, { accountId, now })
//     → null | { eventId, day, placeKey, name, platforms, fansAsking, text, heldHere, sourceFacts }
//
// Per platform with a city list, the city's listeners in the last reading on
// or before the show day and in the first reading 7 to 35 days after it,
// beside the median change of the artist's other top cities over the same two
// readings. The two readings are chosen per platform and per period BEFORE any
// city is read, so a reading of another period is never a candidate. Captures
// after `now` are never read. Every null change carries a reason; a rounded
// service (YouTube Music) gets no change at all. Platforms sit side by side
// and are never added. Timing words only: "before", "after", "between these
// readings", never a cause.
//
// Read-only: reads no platform, writes nothing.

const P = require('./presentation/places');
const FP = require('./fan-places-read-model');
const { heldHere } = require('./presentation/held-here');
const { sourceFactsForAudienceWindow, newestFacts } = require('./presentation/source-facts');
const { streamingPlatformLabel, isRoundedService, APPROX_LEAD } = require('./presentation/platform-registry');
const { getEvent, nextUp } = require('./events-read-model');
const { centralDayKey, centralTodayKey } = require('./_date-utils');
const { computeImpactWindow } = require('./correlation-read-model');
const { audienceNoun, audienceKind } = require('./presentation/audience-noun');
const { causalVerbIn } = require('./presentation/timing-context');

const ECHO_RULES = Object.freeze({
  AFTER_MIN_DAYS: 7,
  AFTER_MAX_DAYS: 35,
  OTHERS_TOP: 20,
  OTHERS_MIN: 5,
  STANDING_WEEKS: 8,
  STANDING_SLACK_DAYS: 10,
  // Task 7 fix round 1: the before reading is taken no more than this many
  // days before the show, so a percent never spans months before it.
  beforeMaxDays: 35,
  // No percent is divided by a figure under this: the before figure of the
  // show city, of each other city in the median, and the earlier reading of
  // Next up's 8-week change. The after figure has no floor: 400 -> 15 is a
  // real fall, and leaving it out would pick the median by its outcome.
  minBase: 20,
});

const ECHO_HELD = Object.freeze(['events', 'place_name_answers']);
const STANDING_HELD = Object.freeze(['events', 'comments', 'place_name_answers']);

const NOT_AVAILABLE_TEXT = Object.freeze({
  'not-a-show': 'This is not a show on record',
  'not-yet': 'This show has not happened yet',
  'city-not-in-lists': "No platform lists this city among its top cities",
  'several-places': 'More than one place has this name, so no city list is read',
});
const MINUS = '−';
// Next up: a reading older than this is dated in the line ("as of Jan 10")
// and gives no 8-week change (Task 7 fix round 1).
const STANDING_MAX_AGE_DAYS = 14;

function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}
function _code(c) { return c == null ? '' : String(c).trim().toUpperCase(); }
function _num(v) { return v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v); }

function _addDays(day, n) {
  const t = Date.parse(`${day}T00:00:00Z`);
  return new Date(t + n * 86400e3).toISOString().slice(0, 10);
}
function _shortDay(day, withYearUnless = null) {
  const year = withYearUnless != null && String(day).slice(0, 4) !== String(withYearUnless).slice(0, 4);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) })
    .format(new Date(`${day}T12:00:00Z`));
}
function _pct(x) {
  const r = Math.round(x * 100);
  if (r === 0) return '0%';
  return r > 0 ? `+${r}%` : `${MINUS}${-r}%`;
}
function _ordinal(n) {
  const m100 = n % 100;
  if (m100 >= 11 && m100 <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
}
function _count(n) { return Number(n).toLocaleString('en-US'); }
function _median(xs) {
  const s = xs.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function _clock(now) {
  let nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) nowMs = Date.now();
  return { nowMs, nowIso: new Date(nowMs).toISOString(), today: centralTodayKey(nowMs) };
}

// A capture is on its Central day (an instant) or its written day (a bare
// date), the day basis events use. It is readable when it is not after now.
function _captureDay(at) {
  return centralDayKey(at) || (at == null ? null : String(at).slice(0, 10));
}
function _readable(at, clock) {
  const s = String(at == null ? '' : at).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s <= clock.today;
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return false;
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(zoned);
  return Number.isFinite(ms) && ms <= clock.nowMs;
}

/**
 * Every readable city capture of this artist, per platform and period:
 * Map<platformKey, Map<periodKey, { period, caps: [{ at, day }] }>>, caps
 * oldest first. One capture is one captured_at (fan-places _latestGeoLists).
 * A null period and '' are kept apart: two captures pair only when their
 * stored period is the same.
 */
function _capturesByPlatform(db, accountId, clock) {
  const out = new Map();
  if (!_hasTable(db, 'audience_geo')) return out;
  const rows = db.prepare(`SELECT platform_key, period, captured_at FROM audience_geo
                            WHERE account_id = ? AND scope = 'city'
                            GROUP BY platform_key, period, captured_at`).all(accountId);
  for (const r of rows) {
    if (!_readable(r.captured_at, clock)) continue;
    const day = _captureDay(r.captured_at);
    if (!day) continue;
    if (!out.has(r.platform_key)) out.set(r.platform_key, new Map());
    const per = out.get(r.platform_key);
    const pk = r.period == null ? '\0null' : `=${r.period}`;
    if (!per.has(pk)) per.set(pk, { period: r.period == null ? null : r.period, caps: [] });
    per.get(pk).caps.push({ at: r.captured_at, day });
  }
  for (const per of out.values()) {
    // The capture order X4 and the place page share (Central day, then captured_at).
    for (const p of per.values()) p.caps.sort((a, b) => FP.compareCaptures(a.at, b.at));
  }
  return out;
}

function _captureRows(db, accountId, platformKey, period, at) {
  return db.prepare(`SELECT platform_key, scope, code, name, region, period, listeners, active_listeners, source,
                            payload_json, captured_at
                       FROM audience_geo
                      WHERE account_id = ? AND platform_key = ? AND scope = 'city' AND period IS ? AND captured_at = ?`)
    .all(accountId, platformKey, period, at);
}

// One side of a comparison: this place's reading in one capture.
function _side(rows, cap, place) {
  const ranked = FP.rankRows(rows);
  const hit = ranked.find((r) => FP.rowIsPlace(r, place));
  const listed = !!hit && hit.listeners != null;
  return {
    day: cap.day,
    capturedAt: cap.at,
    listeners: listed ? Number(hit.listeners) : null,
    rank: hit ? hit.rank : null,
    rankBasis: hit ? hit.rankBasis : null,
    status: listed ? 'listed' : (hit ? 'no-figure' : 'not-in-top'),
    sourceFacts: sourceFactsForAudienceWindow(hit || ranked[0]),
  };
}

/**
 * The show's place among the catalog places a platform list names. A show
 * city that folds to two listed places without a hint that tells them apart
 * is never guessed ('several-places').
 * → { place, reason, any } — any: the one catalog place the show is, listed
 * or not (an event-only city), for counting fans.
 */
function _showPlace(ev, catalog) {
  const candidates = [...catalog.byKey.values()].filter((p) => p.scope === 'city' && FP.showIsPlace(ev, p, catalog));
  const listed = candidates.filter((p) => p.from.includes('audience_geo'));
  const any = candidates.length === 1 ? candidates[0] : (listed.length === 1 ? listed[0] : null);
  if (listed.length === 1) return { place: listed[0], reason: null, any };
  if (listed.length > 1) return { place: null, reason: 'several-places', any: null };
  const { name } = P.splitEventCity(ev && ev.city);
  const folded = P.foldPlace(name);
  const coded = (catalog.byFolded.get(folded) || []).filter((k) => {
    const p = catalog.byKey.get(k);
    return p && p.scope === 'city' && p.code && p.from.includes('audience_geo');
  });
  if (coded.length > 1) return { place: null, reason: 'several-places', any: null };
  return { place: null, reason: 'city-not-in-lists', any };
}

// The other cities over the same two readings: present with a figure in both,
// a before figure of at least minBase, never the show city (by name, whatever its
// code), never a name a capture holds twice. The top OTHERS_TOP by before
// listeners.
function _others(beforeRows, afterRows, place) {
  const index = (rows) => {
    const m = new Map();
    const dup = new Set();
    for (const r of rows) {
      const k = `${P.foldPlace(r.name)}|${_code(r.code)}`;
      if (m.has(k)) dup.add(k); else m.set(k, r);
    }
    for (const k of dup) m.delete(k);
    return m;
  };
  const b = index(beforeRows);
  const a = index(afterRows);
  const cand = [];
  let inBoth = 0; // with a figure on both sides, before the base floor
  for (const [k, rb] of b) {
    if (P.foldPlace(rb.name) === place.folded) continue;
    const ra = a.get(k);
    if (!ra) continue;
    const lb = _num(rb.listeners);
    const la = _num(ra.listeners);
    if (lb == null || la == null) continue;
    inBoth += 1;
    if (lb < ECHO_RULES.minBase) continue;
    cand.push({ name: rb.name, countryCode: _code(rb.code) || null, before: lb, after: la, change: (la - lb) / lb });
  }
  cand.sort((x, y) => (y.before - x.before) || x.name.localeCompare(y.name));
  const cities = cand.slice(0, ECHO_RULES.OTHERS_TOP);
  const n = cities.length;
  // Too few at all is 'too-few-cities'; enough in both readings but too few
  // with a base of minBase or more is 'too-few-large-enough'.
  if (n < ECHO_RULES.OTHERS_MIN) {
    const othersReason = inBoth >= ECHO_RULES.OTHERS_MIN ? 'too-few-large-enough' : 'too-few-cities';
    return { n, median: null, othersReason, cities };
  }
  return { n, median: _median(cities.map((c) => c.change)), othersReason: null, cities };
}

// The pair for one period, from capture days alone (no city read yet). A
// newest reading on or before the show day that is more than beforeMaxDays
// before it is no before reading (stale keeps it, to say so).
function _pairOf(caps, showDay, today) {
  const from = _addDays(showDay, ECHO_RULES.AFTER_MIN_DAYS);
  const to = _addDays(showDay, ECHO_RULES.AFTER_MAX_DAYS);
  const oldest = _addDays(showDay, -ECHO_RULES.beforeMaxDays);
  let last = null;
  for (const c of caps) if (c.day <= showDay) last = c;
  const before = last && last.day >= oldest ? last : null;
  const stale = last && !before ? last : null;
  const after = caps.find((c) => c.day >= from && c.day <= to) || null;
  return { before, stale, after, from, to, closed: today > to };
}

function _echoText(e, place) {
  if (e.change != null) {
    let t = `${place.name} ${_pct(e.change)}`;
    if (e.others.median != null) t += `; your other top ${e.others.n} cities ${_pct(e.others.median)}`;
    else if (e.others.othersReason === 'too-few-cities') t += '; too few of your other cities are in both readings to compare';
    else if (e.others.othersReason === 'too-few-large-enough') {
      t += `; too few of your other cities had ${ECHO_RULES.minBase} or more ${audienceNoun(e.platformKey)} before the show to compare`;
    }
    return t;
  }
  switch (e.changeReason) {
    case 'rounded-counts': return `${e.label} gives rounded counts, so no change is shown`;
    case 'no-reading-before': return 'No reading before the show';
    case 'no-recent-reading-before': return `No reading in the ${ECHO_RULES.beforeMaxDays} days before the show`;
    case 'not-in-top-before': return "Not in this platform's top cities before the show";
    case 'no-base': return e.before && e.before.listeners === 0
      ? `No ${audienceNoun(e.platformKey)} before the show to compare with`
      : `Listed before the show, with no ${audienceNoun(e.platformKey, 1)} figure`;
    case 'waiting-for-after': return `Waiting for a reading on or after ${_shortDay(e.afterFrom)}`;
    case 'no-after-in-window': return `No reading from ${_shortDay(e.afterFrom)} to ${_shortDay(e.afterTo)}`;
    case 'not-in-top-after': return "Not in this platform's top cities after the show";
    case 'small-base': return `${place.name}: ${_count(e.before.listeners)} ${audienceNoun(e.platformKey, e.before.listeners)} before the show, `
      + `${_count(e.after.listeners)} after; too few to give a percent`;
    case 'no-figure-after': return `Listed after the show, with no ${audienceNoun(e.platformKey, 1)} figure`;
    default: return null;
  }
}

// "Oct 10", "Oct 10 and Oct 12", "Oct 8, Oct 10 and Oct 12".
function _dayList(days) {
  const d = [...new Set(days)].map((x) => _shortDay(x)); // each day once
  return d.length < 2 ? d.join('') : `${d.slice(0, -1).join(', ')} and ${d[d.length - 1]}`;
}

// Other shows in this city on a day from the before reading to the after
// reading, both days included. The figure stays; a screen says they are there.
function _otherShowsText(list) {
  if (!list.length) return null;
  return list.length === 1
    ? `Another show here on ${_dayList(list.map((s) => s.day))} falls between these readings`
    : `Other shows here on ${_dayList(list.map((s) => s.day))} fall between these readings`;
}

function _echoPlatform(db, accountId, platformKey, per, showDay, place, clock, placeShows = []) {
  // The period is chosen from capture days alone: a full pair first, then a
  // reading before, then one after, then the most captures, then the name.
  // Only a recent before counts (beforeMaxDays), so a period with a recent
  // before and no after yet waits; an older pair elsewhere never stands in.
  const scored = [...per.values()].map((p) => ({ ...p, pair: _pairOf(p.caps, showDay, clock.today) }));
  const score = (p) => (p.pair.before && p.pair.after ? 4 : 0) + (p.pair.before ? 2 : 0) + (p.pair.after ? 1 : 0);
  scored.sort((x, y) => (score(y) - score(x)) || (y.caps.length - x.caps.length)
    || String(x.period == null ? '' : x.period).localeCompare(String(y.period == null ? '' : y.period)));
  const { period, pair } = scored[0];

  const label = streamingPlatformLabel(platformKey) || platformKey;
  const beforeRows = pair.before ? _captureRows(db, accountId, platformKey, period, pair.before.at) : [];
  const afterRows = pair.after ? _captureRows(db, accountId, platformKey, period, pair.after.at) : [];
  const before = pair.before ? _side(beforeRows, pair.before, place) : null;
  const after = pair.after ? _side(afterRows, pair.after, place) : null;
  const rounded = isRoundedService(platformKey);

  let changeReason = null;
  if (rounded) changeReason = 'rounded-counts';
  else if (!before) changeReason = pair.stale ? 'no-recent-reading-before' : 'no-reading-before';
  else if (before.status === 'not-in-top') changeReason = 'not-in-top-before';
  else if (!(before.listeners > 0)) changeReason = 'no-base';
  else if (!after) changeReason = pair.closed ? 'no-after-in-window' : 'waiting-for-after';
  else if (after.status === 'not-in-top') changeReason = 'not-in-top-after';
  else if (after.listeners == null) changeReason = 'no-figure-after';
  else if (before.listeners < ECHO_RULES.minBase) changeReason = 'small-base';
  const change = changeReason ? null : (after.listeners - before.listeners) / before.listeners;

  let others;
  if (rounded) others = { n: null, median: null, othersReason: 'rounded-counts', cities: [] };
  else if (!before) others = { n: null, median: null, othersReason: pair.stale ? 'no-recent-reading-before' : 'no-reading-before', cities: [] };
  else if (!after) others = { n: null, median: null, othersReason: pair.closed ? 'no-after-in-window' : 'waiting-for-after', cities: [] };
  else others = _others(beforeRows, afterRows, place);

  const otherShowsInSpan = before && after
    ? placeShows.filter((x) => x.day >= before.day && x.day <= after.day).map((x) => ({ eventId: x.eventId, day: x.day }))
    : [];
  const e = {
    platformKey,
    label,
    audience: audienceKind(platformKey),
    period,
    before,
    lastBeforeDay: pair.stale ? pair.stale.day : null,
    after,
    afterFrom: pair.from,
    afterTo: pair.to,
    change,
    changeReason,
    others,
    // A neutral line a screen can end on whichever way the change went.
    changeNote: change != null ? `Between the readings of ${_shortDay(before.day)} and ${_shortDay(after.day)}` : null,
    otherShowsInSpan,
    otherShowsText: _otherShowsText(otherShowsInSpan),
  };
  e.text = _echoText(e, place);
  e.changeReasonText = change == null ? e.text : null;
  return e;
}

function _showFor(db, accountId, eventId) {
  if (eventId == null || eventId === '' || !_hasTable(db, 'events')) return null;
  const r = getEvent({ id: String(eventId) }, { db });
  const ev = r && r.event;
  if (!ev || ev.deleted || !ev.centralDay) return null;
  // A show is what the place page and X4 call one: type show, confirmed,
  // main layer, not a hold, this artist's or all artists'.
  const id = ev.groupId || ev.id;
  return FP._shows(db, accountId, ev.centralDay, ev.centralDay).find((s) => (s.groupId || s.id) === id) || null;
}

function _showOut(s) {
  return { eventId: s.groupId || s.id, day: s.centralDay, title: s.title, venue: s.venue || null, city: s.city || null };
}

function loadShowEcho(db, { accountId, eventId, now, impact = computeImpactWindow } = {}) {
  const off = (reason, show = null, placeKey = null) => ({
    available: false,
    reason,
    show,
    placeKey,
    platforms: [],
    artistWide: null,
    text: NOT_AVAILABLE_TEXT[reason] || null,
    heldHere: heldHere(ECHO_HELD),
    sourceFacts: null,
  });
  if (!db || typeof accountId !== 'string' || !accountId) return off('not-a-show');
  const clock = _clock(now);
  const s = _showFor(db, accountId, eventId);
  if (!s) return off('not-a-show');
  const show = _showOut(s);
  if (show.day > clock.today) return off('not-yet', show);

  const catalog = FP.placeCatalog(db, accountId);
  const { place, reason } = _showPlace(s, catalog);
  if (!place) return off(reason, show);

  const placeShows = FP._shows(db, accountId, '1970-01-01', '9999-12-31')
    .filter((x) => (x.groupId || x.id) !== show.eventId && FP.showIsPlace(x, place, catalog))
    .map((x) => ({ eventId: x.groupId || x.id, day: x.centralDay }))
    .sort((a, b) => a.day.localeCompare(b.day) || String(a.eventId).localeCompare(String(b.eventId)));
  const caps = _capturesByPlatform(db, accountId, clock);
  const platforms = [...caps.keys()].sort()
    .map((k) => _echoPlatform(db, accountId, k, caps.get(k), show.day, place, clock, placeShows));

  let artistWide = null;
  try {
    const r = typeof impact === 'function'
      ? impact(accountId, { event: { type: 'event', id: show.eventId }, metricKey: 'monthlyListeners' })
      : null;
    artistWide = r && typeof r === 'object' && !r.notComputable ? r : null;
  } catch (_) {
    artistWide = null;
  }

  const sides = platforms.flatMap((p) => [p.before, p.after]).filter(Boolean);
  const facts = sides.filter((x) => x.listeners != null).map((x) => x.sourceFacts);
  return {
    available: true,
    reason: null,
    show,
    placeKey: place.key,
    platforms,
    artistWide,
    text: `Before and after the ${_shortDay(show.day)} show in ${place.name}`,
    heldHere: heldHere(ECHO_HELD),
    sourceFacts: newestFacts(facts.length ? facts : sides.map((x) => x.sourceFacts)),
  };
}

// --- Next up ---------------------------------------------------------------

function _change8wWords(c) {
  const r = Math.round(c * 100);
  if (r === 0) return `about the same as ${ECHO_RULES.STANDING_WEEKS} weeks before`;
  return r > 0 ? `up ${r}% in ${ECHO_RULES.STANDING_WEEKS} weeks` : `down ${-r}% in ${ECHO_RULES.STANDING_WEEKS} weeks`;
}

function _standingPlatform(db, accountId, platformKey, per, place, clock) {
  // The period of the newest reading (the standing now), by the rule X4 and
  // the place page share (FP.pickNowPeriod): ties go to the most captures,
  // then the period name.
  const { period, caps } = FP.pickNowPeriod([...per.values()]
    .map((p) => ({ ...p, latest: p.caps[p.caps.length - 1].at, n: p.caps.length })));
  const newest = caps[caps.length - 1];
  const side = _side(_captureRows(db, accountId, platformKey, period, newest.at), newest, place);

  const target = _addDays(newest.day, -7 * ECHO_RULES.STANDING_WEEKS);
  const lo = _addDays(target, -ECHO_RULES.STANDING_SLACK_DAYS);
  const hi = _addDays(target, ECHO_RULES.STANDING_SLACK_DAYS);
  const dist = (d) => Math.abs(Date.parse(`${d}T00:00:00Z`) - Date.parse(`${target}T00:00:00Z`));
  let partner = null;
  for (const c of caps) {
    if (c.day < lo || c.day > hi || c === newest) continue;
    if (!partner || dist(c.day) < dist(partner.day)) partner = c; // a tie keeps the earlier
  }

  const tooOld = side.day < _addDays(clock.today, -STANDING_MAX_AGE_DAYS);
  let reason = null;
  let then = null;
  if (isRoundedService(platformKey)) reason = 'rounded-counts';
  else if (tooOld) reason = 'reading-too-old';
  else if (side.status === 'not-in-top') reason = 'not-in-top';
  else if (side.status === 'no-figure') reason = 'no-figure';
  else if (!partner) reason = `no-reading-${ECHO_RULES.STANDING_WEEKS}-weeks-before`;
  else {
    then = _side(_captureRows(db, accountId, platformKey, period, partner.at), partner, place);
    if (then.status === 'not-in-top') reason = `not-in-top-${ECHO_RULES.STANDING_WEEKS}-weeks-before`;
    else if (!(then.listeners > 0)) reason = 'no-base';
    else if (then.listeners < ECHO_RULES.minBase) reason = 'small-base';
  }
  const change8w = reason ? null : (side.listeners - then.listeners) / then.listeners;
  return {
    platformKey,
    label: streamingPlatformLabel(platformKey) || platformKey,
    audience: audienceKind(platformKey),
    period,
    day: side.day,
    asOf: side.day,
    readingTooOld: tooOld,
    listeners: side.listeners,
    rank: side.rank,
    rankBasis: side.rankBasis,
    status: side.status,
    change8w,
    change8wReason: reason,
    change8wFrom: then ? then.day : null,
    change8wNote: change8w != null ? `Between the readings of ${_shortDay(then.day)} and ${_shortDay(side.day)}` : null,
    sourceFacts: side.sourceFacts,
  };
}

function nextUpStanding(db, { accountId, now } = {}) {
  if (!db || typeof accountId !== 'string' || !accountId || !_hasTable(db, 'events')) return null;
  const clock = _clock(now);
  const nu = nextUp({ accountId, now: clock.nowIso }, { db });
  const ev = nu && nu.event;
  if (!ev || ev.type !== 'show') return null;
  // A Google hold is not a show (the X2, X3 and X4 rule): no standing for it.
  if (ev.tentative) return null;

  const catalog = FP.placeCatalog(db, accountId);
  const { place, any } = _showPlace(ev, catalog);
  const counted = place || any;
  const name = counted ? counted.name : (P.splitEventCity(ev.city).name || ev.title);

  let platforms = [];
  if (place) {
    const caps = _capturesByPlatform(db, accountId, clock);
    platforms = [...caps.keys()].sort().map((k) => _standingPlatform(db, accountId, k, caps.get(k), place, clock));
  }

  // 0 is a real count once comments were read; with none held it is null.
  let fansAsking = null;
  if (counted && _hasTable(db, 'comments')
      && db.prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?').get(accountId).n > 0) {
    const counts = FP.fanCounts(db, { accountId, days: null, now: clock.nowIso, catalog });
    const e = counts.byKey.get(counted.key);
    fansAsking = e ? e.authors.size : 0;
  }

  // The line leads with the exact-count listener platform with the most
  // listeners in the city; then a rounded listener service; a follower or
  // other count leads only when no listener platform has a figure. Counts of
  // different kinds are never ranked against each other.
  const tier = (p) => (p.audience !== 'listeners' ? 2 : (isRoundedService(p.platformKey) ? 1 : 0));
  // A current reading (no older than STANDING_MAX_AGE_DAYS) leads before any
  // older one; the old one leads only when no current one exists.
  const lead = platforms.filter((p) => p.listeners != null).sort((a, b) =>
    (Number(a.readingTooOld) - Number(b.readingTooOld)) || (tier(a) - tier(b)) || (b.listeners - a.listeners) || a.platformKey.localeCompare(b.platformKey))[0] || null;

  const day = ev.centralDay;
  // The owner's own title or typed city comes back unchanged in `name`, but a
  // name holding a cause word is never put inside a built sentence
  // (what-else's _safe rule). A city that does reads as a show with no city
  // does: the title when it holds none, else "Next show", and no fans clause.
  const fromTitle = !counted && !P.splitEventCity(ev.city).name;
  const nameSafe = !causalVerbIn(String(name || ''));
  let lead0 = name;
  if (!nameSafe) lead0 = !fromTitle && ev.title && !causalVerbIn(String(ev.title)) ? ev.title : 'Next show';
  const parts = [`${lead0}, ${_shortDay(day)}`];
  if (lead) {
    const approx = isRoundedService(lead.platformKey) ? APPROX_LEAD : '';
    let seg = `${approx}${_count(lead.listeners)} ${lead.label} ${audienceNoun(lead.platformKey, lead.listeners)}`;
    if (lead.readingTooOld) seg += ` as of ${_shortDay(lead.day, clock.today)}`;
    // A rank among rounded values is partly alphabetical: left out of the
    // sentence on a rounded service (the rank data field stays).
    if (lead.rank != null && !isRoundedService(lead.platformKey)) seg += `, your ${_ordinal(lead.rank)} city`;
    if (lead.change8w != null) seg += `, ${_change8wWords(lead.change8w)}`;
    parts.push(seg);
  }
  if (fansAsking != null && nameSafe) parts.push(fansAsking === 0 ? `No fans asked for ${name}` : `${fansAsking} fan${fansAsking === 1 ? '' : 's'} asked for ${name}`);

  const facts = platforms.filter((p) => p.listeners != null).map((p) => p.sourceFacts);
  return {
    eventId: ev.groupId || ev.id,
    day,
    asOf: lead ? lead.day : null,
    placeKey: counted ? counted.key : null,
    name,
    platforms,
    fansAsking,
    text: parts.join(' · '),
    heldHere: heldHere(STANDING_HELD),
    sourceFacts: newestFacts(facts),
  };
}

module.exports = { loadShowEcho, nextUpStanding, ECHO_RULES, NOT_AVAILABLE_TEXT };
