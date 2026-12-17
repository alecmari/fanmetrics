// adapters/event-calendar-adapter.js — the 1.7 Calendar's pure shaping layer
// (UI-17-BUILD-PLAN §2 U5). No DOM, no IPC, no clock: `today` and `nowMs` are
// passed in, so every rule here is unit-testable.
//
// Input: the `calendar:load` answer (event-calendar-read-model.loadEventCalendar):
//   { available, from, to, countFrom, countTo,
//     layers: [{ key, on, count, inReports, connected, detail }],
//     windows: [{ id, accountId, releaseRef, title, startDay, endDay, releaseDay }],
//     days: { 'YYYY-MM-DD': { events: [view], releases: [mark], windows, posts: { count, byAccount } } } }
// Output: view models the screen draws as HTML strings.
//
// Honesty rules kept here (mocks/17 README, Calendar §1):
//   · nothing after today carries a number or a post dot;
//   · a kind says "not connected" only when its count is 0 AND it has no source
//     (layers[].connected false); otherwise the number, never a made-up 0;
//   · a Google hold (view.tentative) draws dashed and is never counted;
//   · counts are for the range on screen (countFrom..countTo), never the grid;
//   · artists are never added together (per-artist figures stay per artist).

import { fmtRelative, JUST_NOW, fmtDayOffset } from '../lib/passport-format.js';
import { artistHue } from '../components/kit/tile.js';

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_DAY = 86400000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON3 = MONTHS.map((m) => m.slice(0, 3));
const DOW3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Event kind per calendar layer (read model layerOf). Colour is reserved:
// releases violet, shows teal, press amber, the rest neutral.
export const KINDS = Object.freeze({
  shows: { cls: 'ev-show', label: 'Show', icon: 'mic' },
  press: { cls: 'ev-press', label: 'Press, radio, TV', icon: 'message-square' },
  other: { cls: 'ev-camp', label: 'Event', icon: 'zap' },
  releases: { cls: 'ev-relm', label: 'Release', icon: 'disc' },
  travel: { cls: 'ev-trav', label: 'Travel', icon: 'globe' },
  personal: { cls: 'ev-pers', label: 'Personal', icon: 'user' },
});

// ── days ────────────────────────────────────────────────────────────────────
const _d = (day) => new Date(`${day}T00:00:00Z`);
export function addDays(day, n) {
  const d = _d(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function dayOfWeek(day) { return _d(day).getUTCDay(); }
export function daysBetween(a, b) { return Math.round((_d(b) - _d(a)) / MS_DAY); }
export function dateNum(day) { return _d(day).getUTCDate(); }
export function monthShort(day) { return MON3[_d(day).getUTCMonth()]; }
export function shortDay(day) { return DAY_RE.test(String(day || '')) ? `${monthShort(day)} ${dateNum(day)}` : ''; }
export function dowShort(day) { return DOW3[dayOfWeek(day)]; }
export function longDay(day) { return `${DOW_LONG[dayOfWeek(day)]}, ${MONTHS[_d(day).getUTCMonth()]} ${dateNum(day)}`; }
export function monthLong(day) { return MONTHS[_d(day).getUTCMonth()]; }

/** Today as a Central day (D13: every calendar day is a Central day). */
export function centralToday(nowMs = Date.now()) {
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
    if (DAY_RE.test(p)) return p;
  } catch (_) { /* fall through */ }
  return new Date(nowMs).toISOString().slice(0, 10);
}
/** Minutes past Central midnight now (the week view's red line). */
export function centralMinutes(nowMs = Date.now()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(nowMs));
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    const m = Number(parts.find((p) => p.type === 'minute')?.value);
    if (Number.isFinite(h) && Number.isFinite(m)) return (h % 24) * 60 + m;
  } catch (_) { /* fall through */ }
  return null;
}
/** A clock time in Central ('8:00 PM'), or '' when the instant can't be read. */
export function centralClock(iso) {
  const ms = Date.parse(String(iso || ''));
  if (Number.isNaN(ms)) return '';
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }).format(new Date(ms)).replace(/\s/g, ' ');
  } catch (_) { return ''; }
}
/**
 * A post stamped with a date and no clock: a bare 'YYYY-MM-DD', a midnight
 * with no time precision, or (how date-only posts are stored) the exact
 * Central midnight to the millisecond ('2026-09-04T05:00:00.000Z'). A real
 * stamp carries seconds. Its time is unknown, so it is never drawn ("12:00 AM"
 * would be a made-up value).
 */
export function isDateOnlyStamp(stamp) {
  const s = String(stamp || '');
  if (DAY_RE.test(s) || /T00:00(:00(\.0+)?)?$/.test(s)) return true;
  const ms = Date.parse(s);
  return !Number.isNaN(ms) && ms % 60000 === 0 && centralMinutes(ms) === 0;
}

// ── ranges ──────────────────────────────────────────────────────────────────
/** The month holding `cursor`: its own days (counted) and the Sunday-first grid. */
export function monthRange(cursor) {
  const c = DAY_RE.test(String(cursor || '')) ? cursor : '1970-01-01';
  const first = `${c.slice(0, 8)}01`;
  const next = (() => { const d = _d(first); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); })();
  const last = addDays(next, -1);
  const from = addDays(first, -dayOfWeek(first));
  const to = addDays(last, 6 - dayOfWeek(last));
  return {
    kind: 'month', from, to, countFrom: first, countTo: last,
    weeks: Math.round((daysBetween(from, to) + 1) / 7), month: _d(first).getUTCMonth(),
    title: monthLong(first), kicker: String(_d(first).getUTCFullYear()), label: monthLong(first),
  };
}
/** The Sunday-first week holding `cursor`. */
export function weekRange(cursor) {
  const c = DAY_RE.test(String(cursor || '')) ? cursor : '1970-01-01';
  const from = addDays(c, -dayOfWeek(c));
  const to = addDays(from, 6);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  // ISO-ish week number of the Thursday in this week (a label, not a key).
  const thu = _d(addDays(from, 4));
  const jan1 = Date.UTC(thu.getUTCFullYear(), 0, 1);
  const wk = Math.floor((thu - jan1) / MS_DAY / 7) + 1;
  return {
    kind: 'week', from, to, countFrom: from, countTo: to, weeks: 1, month: _d(c).getUTCMonth(),
    title: sameMonth ? `${monthShort(from)} ${dateNum(from)} – ${dateNum(to)}` : `${shortDay(from)} – ${shortDay(to)}`,
    kicker: `Week ${wk} · ${thu.getUTCFullYear()}`, label: 'This week',
  };
}
export function rangeFor(view, cursor) { return view === 'week' ? weekRange(cursor) : monthRange(cursor); }
/** Prev / next: one month or one week. A month step lands on the 1st. */
export function shiftCursor(view, cursor, dir) {
  const c = DAY_RE.test(String(cursor || '')) ? cursor : '1970-01-01';
  const s = dir < 0 ? -1 : 1;
  if (view === 'week') return addDays(c, 7 * s);
  const d = _d(`${c.slice(0, 8)}01`);
  d.setUTCMonth(d.getUTCMonth() + s);
  return d.toISOString().slice(0, 10);
}

// ── layers ──────────────────────────────────────────────────────────────────
// Kind toggles (artists are separate: one switch per artist, like calendars).
export const KIND_TOGGLES = Object.freeze(['show', 'press', 'releases', 'posts', 'travel', 'personal']);
const READ_LAYER = { show: 'shows', press: 'press', releases: 'releases', posts: 'posts', travel: 'travel', personal: 'personal' };
export const DEFAULT_KIND_LAYERS = Object.freeze({ show: true, press: true, releases: true, posts: true, travel: true, personal: false });

/**
 * One layer state: { artists: {id:bool}, show, press, releases, posts, travel, personal }.
 * An artist missing from the stored map is on. Personal is never remembered on
 * (`remembered` true = the value came from storage): it starts off every time.
 */
export function normalizeLayers(raw, artists = [], { remembered = false } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = { artists: {} };
  for (const k of KIND_TOGGLES) out[k] = typeof r[k] === 'boolean' ? r[k] : DEFAULT_KIND_LAYERS[k];
  if (remembered) out.personal = false;
  const ra = r.artists && typeof r.artists === 'object' ? r.artists : {};
  for (const a of artists) if (a && a.id) out.artists[a.id] = ra[a.id] !== false;
  return out;
}
/** What may be remembered per Mac: never Personal on. */
export function layersToRemember(layers) {
  const L = normalizeLayers(layers, Object.keys((layers && layers.artists) || {}).map((id) => ({ id })));
  return { ...L, personal: false };
}
/** Toggle one layer; ⌥-click (solo) shows only that kind (artists untouched). */
export function toggleLayer(layers, key, { solo = false } = {}) {
  const L = { ...layers, artists: { ...(layers.artists || {}) } };
  if (key.startsWith('artist:')) {
    const id = key.slice(7);
    if (!(id in L.artists)) return L;
    if (solo) { for (const k of Object.keys(L.artists)) L.artists[k] = k === id; return L; }
    L.artists[id] = !L.artists[id];
    return L;
  }
  if (!KIND_TOGGLES.includes(key)) return L;
  if (solo) { for (const k of KIND_TOGGLES) L[k] = k === key; return L; }
  L[key] = !L[key];
  return L;
}
/** calendar:load args for a range + layer state. Org events always come back. */
export function loadArgs(layers, range, artists = []) {
  const L = layers || normalizeLayers(null, artists);
  const ids = artists.filter((a) => a && a.id && (L.artists || {})[a.id] !== false).map((a) => a.id);
  const keys = ['other'];
  for (const k of KIND_TOGGLES) if (L[k]) keys.push(READ_LAYER[k]);
  return {
    from: range.from, to: range.to, countFrom: range.countFrom, countTo: range.countTo,
    // Every artist on = no filter (also picks up artists added since).
    accountIds: ids.length === artists.length ? undefined : ids,
    layers: keys,
  };
}

// ── shared bits ─────────────────────────────────────────────────────────────
function _hue(name) {
  // The kit's one artist hue (K15, ruling R79): an artist's dot matches its avatar.
  return artistHue(name);
}
export function artistIndex(artists = []) {
  const byId = {};
  for (const a of artists) if (a && a.id) byId[a.id] = { id: a.id, name: a.name || 'Artist', hue: _hue(a.name || ''), first: String(a.name || 'Artist').split(' ')[0] };
  return byId;
}
const _layerRow = (raw, key) => (raw && Array.isArray(raw.layers) ? raw.layers.find((l) => l && l.key === key) : null) || null;
const _num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const _plural = (n, one, many) => (n === 1 ? one : many);

/** One event chip from a read-model event view. */
export function chipVM(v, { byId = {}, showArtist = true, today = null } = {}) {
  const layer = v.calendarLayer || 'other';
  const kind = KINDS[layer] || KINDS.other;
  const a = v.accountId ? byId[v.accountId] || null : null;
  // central.time is 'HH:MM' (24 h); timeLabel is '8:00 PM CDT'. Chips show '8:00 PM'.
  const hhmm = v.allDay ? '' : (v.central && v.central.time ? String(v.central.time) : '');
  const tl = v.allDay ? '' : (v.central && v.central.timeLabel ? String(v.central.timeLabel) : '');
  const m12 = /^(\d{1,2}:\d{2}\s?[AP]M)/i.exec(tl);
  const time = m12 ? m12[1].replace(/\s/g, ' ') : tl;
  const s = Date.parse(v.startsAt || '');
  const en = Date.parse(v.endsAt || '');
  const durMin = Number.isNaN(s) || Number.isNaN(en) || en <= s ? null : Math.round((en - s) / 60000);
  // The end, in Central, only for a timed event shorter than a day.
  const endTime = !v.allDay && time && durMin != null && durMin < 24 * 60 ? centralClock(v.endsAt) : '';
  return {
    id: String(v.id || ''), groupId: String(v.groupId || v.id || ''), title: String(v.title || 'Untitled event'),
    layer, cls: kind.cls, kindLabel: kind.label, icon: kind.icon,
    time, timeLabel: tl || time, durMin, endTime,
    // '8:00 PM – 11:00 PM CT' (the page's zone is always written CT, never CDT/CST).
    whenCT: time ? `${time}${endTime ? ` – ${endTime}` : ''} CT` : '',
    local: v.local && v.local.label ? String(v.local.label) : '',
    allDay: !!v.allDay, hold: v.tentative === true, personal: layer === 'personal', private: v.neverInReports === true,
    org: !v.accountId, artist: a, showArtist: !v.accountId || showArtist,
    venue: v.venue || '', city: v.city || '', source: v.source || '', day: v.centralDay || null,
    past: today ? (v.centralEndDay || v.centralDay) < today : false,
    minutes: _minutes(hhmm),
  };
}
function _minutes(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''));
  return m ? (Number(m[1]) % 24) * 60 + Number(m[2]) : null;
}
const _byTime = (x, y) => (x.allDay === y.allDay ? (x.minutes ?? -1) - (y.minutes ?? -1) || x.title.localeCompare(y.title) : x.allDay ? -1 : 1);

// ── release lanes ───────────────────────────────────────────────────────────
// One lane per release that touches a week. A release's lane order is stable
// across the whole range (so a window reads as one band); each week compacts
// to the lanes that touch it. A release day sits inside its own window's lane.
export function releaseItems(raw, byId = {}) {
  const items = [];
  const wins = Array.isArray(raw && raw.windows) ? raw.windows : [];
  const used = new Set();
  const releases = [];
  for (const [day, d] of Object.entries((raw && raw.days) || {})) {
    for (const r of (d && d.releases) || []) releases.push({ ...r, day: r.day || day });
  }
  for (const w of wins) {
    if (!w || !DAY_RE.test(String(w.startDay)) || !DAY_RE.test(String(w.endDay))) continue;
    const rel = releases.find((r) => !used.has(r.id) && ((w.releaseRef && r.id === w.releaseRef)
      || (r.accountId === w.accountId && r.title === w.title && r.day >= w.startDay && r.day <= w.endDay)));
    if (rel) used.add(rel.id);
    const out = rel ? rel.day : (DAY_RE.test(String(w.releaseDay || '')) ? w.releaseDay : null);
    items.push({ key: `w:${w.id}`, title: String(w.title || (rel && rel.title) || 'Release'), accountId: w.accountId || null,
      artist: byId[w.accountId] || null, win: [w.startDay, w.endDay], out, releaseId: rel ? rel.id : (w.releaseRef || null) });
  }
  for (const r of releases) {
    if (used.has(r.id)) continue;
    used.add(r.id);
    items.push({ key: `r:${r.id}`, title: String(r.title || 'Release'), accountId: r.accountId || null, artist: byId[r.accountId] || null,
      win: null, out: r.day, releaseId: r.id });
  }
  items.sort((x, y) => ((x.win ? x.win[0] : x.out) || '').localeCompare((y.win ? y.win[0] : y.out) || '') || x.title.localeCompare(y.title));
  items.forEach((it, i) => { it.order = i; });
  return items;
}
/** The lanes of one week [ws..we]: compacted, in the range's stable order. */
export function weekLanes(items, ws, we, today) {
  const lanes = [];
  for (const it of items) {
    const a = it.win ? it.win[0] : it.out;
    const b = it.win ? it.win[1] : it.out;
    if (!a || b < ws || a > we) continue;
    const lane = lanes.length + 1;
    const c0 = Math.max(0, daysBetween(ws, a));
    const c1 = Math.min(6, daysBetween(ws, b));
    const outCol = it.out && it.out >= ws && it.out <= we ? daysBetween(ws, it.out) : -1;
    const seg = { lane, item: it, c0, c1, outCol, contL: a < ws, contR: b > we, win: null };
    if (it.win) {
      const n = c1 - c0 + 1;
      const tc = today && today >= ws && today <= we && today >= a && today <= b ? daysBetween(ws, today) : -1;
      // share of this segment already gone: all of it before today's week, none after
      const p = !today ? 0 : today > we ? 100 : today < ws ? 0
        : Math.max(0, Math.min(100, ((daysBetween(ws, today) - c0 + 0.5) / n) * 100));
      seg.win = {
        p: Math.round(p * 100) / 100,
        // Not on the window's own name: when today is the label's column the
        // darker "gone" fill already ends at today, so the tick is left out.
        tick: tc >= 0 && tc !== outCol && !(outCol !== c0 && tc === c0) ? Math.round(((tc - c0 + 0.5) / n) * 10000) / 100 : null,
        capStart: a >= ws, capEnd: b <= we,
        label: outCol !== c0, // a release pill at the segment start carries the name
        state: windowState(it, today),
      };
    }
    lanes.push(seg);
  }
  return lanes;
}
/** "day 7 of 29 · out in 8 days" / "opens in 15 days" (words for title / aria). */
export function windowState(it, today) {
  if (!it || !it.win || !today) return '';
  const [s, e] = it.win;
  if (today < s) return `opens in ${daysBetween(today, s)} ${_plural(daysBetween(today, s), 'day', 'days')}`;
  if (today > e) return 'closed';
  const out = it.out && today < it.out ? ` · out in ${daysBetween(today, it.out)} ${_plural(daysBetween(today, it.out), 'day', 'days')}` : '';
  return `day ${daysBetween(s, today) + 1} of ${daysBetween(s, e) + 1}${out}`;
}

// ── figures ─────────────────────────────────────────────────────────────────
/**
 * The range in three figures (releases out · shows · press). A kind with no
 * source and nothing in range says "not connected"; one with real hand-entered
 * events but no calendar shows its number with an ⓘ.
 */
export function figuresVM(raw, { calendarConnected = true } = {}) {
  const f = (key, toggle, one, many) => {
    const row = _layerRow(raw, key);
    const n = row ? _num(row.count) : null;
    const nc = key !== 'releases' && row && row.connected === false && !n;
    return { key, toggle, n, nc, label: n == null ? many : _plural(n, one, many),
      handOnly: key !== 'releases' && !calendarConnected && !nc && n != null,
      holds: row && row.detail && _num(row.detail.holds) ? row.detail.holds : 0 };
  };
  return [
    f('releases', 'releases', 'release out', 'releases out'),
    f('shows', 'show', 'show', 'shows'),
    f('press', 'press', 'press, radio, TV', 'press, radio, TV'),
  ];
}
/** Per-layer "not connected" flags for the toggles (MI9). */
export function toggleStates(raw, kindsTicked = []) {
  const nc = (key) => { const r = _layerRow(raw, key); return !!(r && r.connected === false && !_num(r.count)); };
  return {
    show: { nc: nc('shows') }, press: { nc: nc('press') },
    // Travel appears only when a calendar of the Travel kind is ticked.
    travel: { visible: Array.isArray(kindsTicked) && kindsTicked.includes('travel') },
  };
}

// ── month grid ──────────────────────────────────────────────────────────────
/**
 * Week rows for the month (or the one week). Every chip is listed; the view's
 * fit pass decides which show and writes "+N more" (never a silent clip).
 */
export function gridVM(raw, range, { today, artists = [], layers = null, popId = null } = {}) {
  const byId = artistIndex(artists);
  const L = layers || normalizeLayers(null, artists);
  const onArtists = artists.filter((a) => (L.artists || {})[a.id] !== false);
  const showArtist = onArtists.length !== 1;
  const items = L.releases ? releaseItems(raw, byId) : [];
  const days = (raw && raw.days) || {};
  const weeks = [];
  for (let w = 0; w < range.weeks; w += 1) {
    const ws = addDays(range.from, w * 7);
    const we = addDays(ws, 6);
    const cells = [];
    for (let i = 0; i < 7; i += 1) {
      const day = addDays(ws, i);
      const d = days[day] || null;
      const chips = ((d && d.events) || [])
        .filter((v) => !(v.calendarLayer === 'releases'))
        .map((v) => chipVM(v, { byId, showArtist, today }))
        .sort(_byTime);
      // The future has no data: no post dot after today, whatever the model sent.
      const postCount = L.posts && d && d.posts && today && day <= today ? (_num(d.posts.count) || 0) : 0;
      cells.push({
        day, num: dateNum(day), monthMark: dateNum(day) === 1 ? monthShort(day) : '',
        out: range.kind === 'month' && _d(day).getUTCMonth() !== range.month,
        today: day === today, future: !!today && day > today, weekend: i === 0 || i === 6,
        chips: chips.map((c) => ({ ...c, open: popId != null && c.id === popId })),
        posts: Math.min(3, postCount), postCount,
      });
    }
    weeks.push({ ws, we, cells, lanes: weekLanes(items, ws, we, today) });
  }
  return { weeks, showArtist, items };
}

// ── popovers / lists ────────────────────────────────────────────────────────
/** Find one event view (any day) by id. */
export function findEvent(raw, id) {
  for (const d of Object.values((raw && raw.days) || {})) {
    for (const v of (d && d.events) || []) if (String(v.id) === String(id)) return v;
  }
  return null;
}
export function relDays(day, today) {
  if (!day || !today) return '';
  const n = daysBetween(today, day);
  // release-18: the one Intl day ladder.
  return fmtDayOffset(n) || '';
}
/** The day list ("+N more", kind dots): releases first, events by time, then posts. */
export function dayListVM(raw, day, { today, artists = [], layers = null } = {}) {
  const byId = artistIndex(artists);
  const L = layers || normalizeLayers(null, artists);
  const d = ((raw && raw.days) || {})[day] || {};
  const items = L.releases ? releaseItems(raw, byId) : [];
  const rels = items.filter((it) => (it.win && day >= it.win[0] && day <= it.win[1]) || it.out === day).map((it) => {
    const out = it.out === day;
    const state = out ? 'Release day' : it.out && day < it.out ? `Window · out in ${daysBetween(day, it.out)} days`
      : it.out ? `Window · ${daysBetween(it.out, day)} days after release` : 'Window';
    return { title: it.title, artist: it.artist, out, state, releaseId: it.releaseId };
  });
  const chips = ((d.events) || []).filter((v) => v.calendarLayer !== 'releases')
    .map((v) => chipVM(v, { byId, showArtist: true, today })).sort(_byTime);
  const posts = L.posts && today && day <= today && d.posts ? (_num(d.posts.count) || 0) : 0;
  return { day, num: dateNum(day), title: `${DOW_LONG[dayOfWeek(day)]} · ${monthLong(day)}`, label: longDay(day), rels, chips, posts };
}
/** The posts list from calendar:day-posts. Handle only when 2+ accounts share a platform. */
export function postsListVM(res, { artists = [], accountLabels = {} } = {}) {
  const byId = artistIndex(artists);
  const posts = Array.isArray(res && res.posts) ? res.posts : [];
  return {
    day: res && res.day, more: !!(res && res.more), count: posts.length,
    rows: posts.map((p) => ({
      id: String(p.id || ''), platform: p.platform || p.basePlatform || '', artist: byId[p.accountId] || null,
      line: p.firstLine ? String(p.firstLine) : '',
      // No made-up clock on a date-only post.
      time: p.centralTime && !isDateOnlyStamp(p.publishedAt) ? String(p.centralTime) : '',
      // The @handle only when the artist has 2+ accounts on that platform, and
      // only when the read gives one: never the platform name (the logo says it).
      handle: accountLabels[`${p.accountId}|${p.platform}`] && typeof p.handle === 'string' && p.handle.trim()
        ? `@${p.handle.trim().replace(/^@+/, '')}` : '',
      cover: typeof p.coverUrl === 'string' ? p.coverUrl : '',
    })),
  };
}
/**
 * accountLabels: `${artistId}|${platformKey}` -> a label, only for an artist
 * holding 2+ accounts on one base platform (workspace audience rows).
 */
export function accountLabelsFrom(artists = [], labelFn = null) {
  const out = {};
  for (const a of artists) {
    const rows = Array.isArray(a && a.audience) ? a.audience : [];
    const byBase = {};
    for (const r of rows) {
      const base = r.basePlatform || String(r.platformKey || '').replace(/_\d+$/, '');
      (byBase[base] = byBase[base] || []).push(r);
    }
    for (const list of Object.values(byBase)) {
      if (list.length < 2) continue;
      for (const r of list) out[`${a.id}|${r.platformKey}`] = typeof labelFn === 'function' ? labelFn(r) : String(r.platformKey);
    }
  }
  return out;
}

// ── wide side column ────────────────────────────────────────────────────────
/** Next release from today (countdown), or null. */
export function nextReleaseVM(raw, { today, artists = [] } = {}) {
  if (!today) return null;
  const items = releaseItems(raw, artistIndex(artists)).filter((it) => it.out && it.out >= today);
  items.sort((x, y) => x.out.localeCompare(y.out));
  const it = items[0];
  return it ? { title: it.title, artist: it.artist, out: it.out, days: daysBetween(today, it.out), outLabel: `${dowShort(it.out)} ${shortDay(it.out)}`, releaseId: it.releaseId } : null;
}
/** Upcoming events grouped This week / Next week / Later in <month> / <next month>. */
export function comingUpVM(raw, { today, artists = [], startNextWeek = false } = {}) {
  if (!today) return { groups: [], total: 0 };
  const byId = artistIndex(artists);
  const seen = new Set();
  const all = [];
  const days = Object.keys((raw && raw.days) || {}).sort();
  for (const day of days) {
    for (const v of raw.days[day].events || []) {
      if (seen.has(v.id) || v.calendarLayer === 'releases') continue;
      seen.add(v.id);
      if (v.centralDay < today) continue;
      all.push({ ...chipVM(v, { byId, showArtist: true, today }), dow: dowShort(v.centralDay) });
    }
  }
  all.sort((x, y) => (x.day || '').localeCompare(y.day || '') || _byTime(x, y));
  const thisWeekEnd = addDays(today, 6 - dayOfWeek(today));
  const nextWeekEnd = addDays(thisWeekEnd, 7);
  const monthEnd = monthRange(today).countTo;
  const start = startNextWeek ? addDays(thisWeekEnd, 1) : today;
  const groups = [
    { label: 'This week', to: thisWeekEnd },
    { label: 'Next week', to: nextWeekEnd },
    { label: `Later in ${monthLong(today)}`, to: monthEnd },
    { label: monthLong(addDays(monthEnd, 1)), to: monthRange(addDays(monthEnd, 1)).countTo },
  ];
  let from = start;
  const out = [];
  for (const g of groups) {
    if (g.to < from) continue;
    const rows = all.filter((c) => c.day >= from && c.day <= g.to);
    from = addDays(g.to, 1);
    if (rows.length) out.push({ label: g.label, rows });
  }
  return { groups: out, total: out.reduce((n, g) => n + g.rows.length, 0) };
}
/** Each artist's own figures for the range: never one total across artists. */
export function perArtistVM(raw, range, { artists = [], layers = null } = {}) {
  const L = layers || normalizeLayers(null, artists);
  const byId = artistIndex(artists);
  const items = releaseItems(raw, byId);
  const seen = new Set();
  const counts = {};
  for (const [day, d] of Object.entries((raw && raw.days) || {})) {
    for (const v of (d && d.events) || []) {
      if (seen.has(v.id) || v.tentative || !v.accountId) continue;
      if (v.centralDay < range.countFrom || v.centralDay > range.countTo) continue;
      seen.add(v.id);
      const c = counts[v.accountId] || (counts[v.accountId] = { shows: 0, press: 0 });
      if (v.calendarLayer === 'shows') c.shows += 1;
      if (v.calendarLayer === 'press') c.press += 1;
    }
    void day;
  }
  return artists.filter((a) => (L.artists || {})[a.id] !== false).map((a) => ({
    artist: byId[a.id],
    releases: items.filter((it) => it.accountId === a.id && it.out && it.out >= range.countFrom && it.out <= range.countTo).length,
    // Shows / press are counted only while their layer is on (a switched-off
    // layer's events are not loaded per day), else null: "—", never 0.
    shows: L.show ? (counts[a.id] || { shows: 0 }).shows : null,
    press: L.press ? (counts[a.id] || { press: 0 }).press : null,
  }));
}
/** Release windows as bars against a span (wide ≥3200). */
export function windowTimelineVM(raw, { today, artists = [], span = null } = {}) {
  const items = releaseItems(raw, artistIndex(artists));
  if (!items.length) return { rows: [], from: null, to: null };
  const from = span ? span[0] : items.reduce((m, it) => ((it.win ? it.win[0] : it.out) < m ? (it.win ? it.win[0] : it.out) : m), '9999-12-31');
  const to = span ? span[1] : items.reduce((m, it) => ((it.win ? it.win[1] : it.out) > m ? (it.win ? it.win[1] : it.out) : m), '0000-01-01');
  const len = Math.max(1, daysBetween(from, to));
  const x = (d) => Math.max(0, Math.min(100, (daysBetween(from, d) / len) * 100));
  return {
    from, to, mid: addDays(from, Math.round(len / 2)), now: today && today >= from && today <= to ? x(today) : null,
    rows: items.map((it) => ({
      title: it.title, artist: it.artist, releaseId: it.releaseId,
      sub: it.win ? `${shortDay(it.win[0])} – ${shortDay(it.win[1])}` : `Out ${shortDay(it.out)}`,
      state: !it.win ? 'window not set' : windowState(it, today) || '',
      win: it.win ? { left: x(it.win[0]), width: Math.max(0.5, x(it.win[1]) - x(it.win[0])) } : null,
      out: it.out ? x(it.out) : null,
    })),
  };
}

// ── read status (calendar:status) ───────────────────────────────────────────
/**
 * 'none' (nothing connected: no read line), 'reauth' (sign-in lapsed),
 * 'reading', or 'ok' with "Read 3 h ago" / "Last read yesterday, 9:12 AM".
 */
export function readStatusVM(status, { nowMs = Date.now(), reading = false } = {}) {
  const st = status && typeof status === 'object' ? status : {};
  const connected = st.connected === true;
  const at = st.lastReadAt ? Date.parse(st.lastReadAt) : NaN;
  const ago = Number.isNaN(at) ? '' : _ago(at, nowMs);
  if (st.needsReauth) {
    return { state: 'reauth', connected, configured: st.configured === true, label: Number.isNaN(at) ? 'Not read yet' : `Last read ${_when(at, nowMs)}`, since: Number.isNaN(at) ? '' : _when(at, nowMs) };
  }
  if (!connected) return { state: 'none', connected: false, configured: st.configured === true, label: '' };
  if (reading) return { state: 'reading', connected, configured: true, label: 'Reading · showing last known' };
  return { state: 'ok', connected, configured: st.configured === true, label: ago ? `Read ${ago}` : 'Not read yet' };
}
// release-18: the shared Intl ladder (lib/passport-format.js fmtRelative).
function _ago(at, nowMs) {
  if (!(nowMs - at >= 0)) return '';
  return fmtRelative(new Date(at).toISOString(), { now: nowMs, maxDays: Infinity }) || JUST_NOW;
}
function _when(at, nowMs) {
  const t = new Date(at);
  let time = '';
  try { time = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }).format(t).replace(/\s/g, ' '); } catch (_) { time = ''; }
  const dayA = centralToday(at);
  const dayN = centralToday(nowMs);
  const gap = daysBetween(dayA, dayN);
  const lead = gap === 0 ? 'today' : gap === 1 ? 'yesterday' : shortDay(dayA);
  return time ? `${lead}, ${time}` : lead;
}

/**
 * The event popover's extra lines from events:get ({ event: { contacts,
 * provider } }): the first linked contact and the Google calendar it came
 * from. Missing stays '' (the line is left out), never a guess.
 */
export function eventDetailVM(res) {
  const ev = res && res.ok !== false && res.event && typeof res.event === 'object' ? res.event : null;
  if (!ev) return { contact: '', calendar: '' };
  const c = Array.isArray(ev.contacts) ? ev.contacts.find((x) => x && typeof x.name === 'string' && x.name.trim()) : null;
  const contact = c ? `${c.name.trim()}${typeof c.org === 'string' && c.org.trim() ? ` · ${c.org.trim()}` : ''}` : '';
  const p = ev.provider && typeof ev.provider === 'object' ? ev.provider : null;
  const calendar = p && typeof p.calendarName === 'string' && p.calendarName.trim() ? p.calendarName.trim() : '';
  return { contact, calendar };
}

// ── follower numbers (event popover, week strips) ───────────────────────────
// Source: the existing trends read path (v2:trendsHub:load ->
// metrics.followers.perPlatform[{ platformKey, basePlatform, username,
// points[{date,value}] }]), one artist per call. Rules (mocks/17 Calendar §1):
// one account at a time, never summed; a day without a capture stays null
// ("not captured") and lifts the pen; nothing is drawn after today; the
// y domain spans at least 12.5 % of the start value so a small change looks
// small; a change is written as a figure, ≈ on the rounded percent.

const SOCIAL_ORDER = ['instagram', 'tiktok', 'youtube', 'facebook', 'twitter', 'x', 'threads'];
const PLATFORM_LABEL = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', twitter: 'X', x: 'X', threads: 'Threads' };
const _base = (p) => String((p && (p.basePlatform || p.platformKey)) || '').replace(/_\d+$/, '');
const _fmtN = (n) => (n < 0 ? '−' : '') + Math.abs(Math.round(n)).toLocaleString('en-US');
const _signed = (n) => (n > 0 ? `+${_fmtN(n)}` : n < 0 ? _fmtN(n) : '0');

/** The social follower accounts in a trendsHub answer, ordered (Instagram first; primary before _2). */
export function followerAccounts(trend) {
  const f = trend && trend.metrics && trend.metrics.followers;
  const list = f && Array.isArray(f.perPlatform) ? f.perPlatform : [];
  const social = list.filter((p) => p && SOCIAL_ORDER.includes(_base(p)) && Array.isArray(p.points));
  const rank = (p) => SOCIAL_ORDER.indexOf(_base(p)) * 10 + (/_\d+$/.test(String(p.platformKey || '')) ? Number(/_(\d+)$/.exec(p.platformKey)[1]) : 0);
  const counts = {};
  for (const p of social) counts[_base(p)] = (counts[_base(p)] || 0) + 1;
  return social.slice().sort((a, b) => rank(a) - rank(b)).map((p) => {
    const base = _base(p);
    const user = typeof p.username === 'string' ? p.username.trim() : '';
    return {
      platformKey: String(p.platformKey || base), base, platformLabel: PLATFORM_LABEL[base] || base,
      // The handle only when the artist has 2+ accounts on that platform.
      handle: counts[base] > 1 && user && !/[/\s]/.test(user) ? `@${user.replace(/^@/, '')}` : '',
      points: p.points,
    };
  });
}

/**
 * One account's daily values over [from, to]: { days[{ day, v|null, future }] }.
 * A day after `today` is future (never a value); a past day without a point is null.
 */
export function dailyValues(acct, from, to, today) {
  const by = {};
  for (const pt of (acct && Array.isArray(acct.points) ? acct.points : [])) {
    const v = _num(pt && pt.value);
    if (pt && DAY_RE.test(String(pt.date || '')) && v != null) by[pt.date] = v;
  }
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const future = !!today && d > today;
    days.push({ day: d, v: future ? null : (by[d] ?? null), future });
    if (days.length > 400) break;
  }
  return days;
}

/** The popover's window for an event day: day ±7, or the last 14 days when the event is further ahead. */
export function popoverWindow(day, today) {
  if (!DAY_RE.test(String(day || '')) || !DAY_RE.test(String(today || ''))) return null;
  if (addDays(day, -7) > today) return { from: addDays(today, -13), to: today, mark: null };
  return { from: addDays(day, -7), to: addDays(day, 7), mark: day };
}

/** y domain: at least 12.5 % of the start value (and never under 20), centred on the data. */
export function honestDomain(values, start) {
  const fin = values.filter((v) => v != null);
  if (!fin.length) return null;
  let lo = Math.min(...fin);
  let hi = Math.max(...fin);
  const need = Math.max(Math.abs(start ?? fin[0]) * 0.125, 20);
  if (hi - lo < need) { const mid = (hi + lo) / 2; lo = mid - need / 2; hi = mid + need / 2; }
  if (lo < 0 && Math.min(...fin) >= 0) { hi -= lo; lo = 0; }
  return { lo, hi };
}

function _lastBefore(acct, day) {
  let best = null;
  for (const pt of (acct && Array.isArray(acct.points) ? acct.points : [])) {
    const v = _num(pt && pt.value);
    const d = pt ? String(pt.date || '') : '';
    if (v == null || !DAY_RE.test(d) || d >= day) continue;
    if (!best || d > best.day) best = { day: d, v };
  }
  return best ? { value: _fmtN(best.v), day: shortDay(best.day) } : null;
}

/**
 * The event popover's number block. trend = trendsHub answer for the event's
 * artist; chip = chipVM. Returns null when there is no account to show.
 */
export function popoverNumbersVM(trend, chip, { today } = {}) {
  if (!chip || !chip.artist || !today) return null;
  const acct = followerAccounts(trend)[0];
  if (!acct) return null;
  const win = popoverWindow(chip.day, today);
  if (!win) return null;
  const days = dailyValues(acct, win.from, win.to, today);
  const past = days.filter((d) => !d.future);
  const caps = past.filter((d) => d.v != null);
  const first = caps[0] || null;
  const last = caps[caps.length - 1] || null;
  const missing = past.filter((d) => d.v == null).length;
  const change = first && last && first !== last ? last.v - first.v : null;
  const pct = change != null && first.v > 0 ? (change / first.v) * 100 : null;
  const n = days.length;
  const x = (i) => (n > 1 ? (i / (n - 1)) * 100 : 50);
  const dom = honestDomain(caps.map((d) => d.v), first ? first.v : null);
  const y = (v) => (dom ? 100 - ((v - dom.lo) / (dom.hi - dom.lo)) * 100 : 50);
  // Segments break at every null (never bridged).
  const segs = [];
  let cur = [];
  days.forEach((d, i) => { if (d.v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push([x(i), y(d.v)]); });
  if (cur.length) segs.push(cur);
  const iToday = days.findIndex((d) => d.day === today);
  const iMark = win.mark ? days.findIndex((d) => d.day === win.mark) : -1;
  const iFut = days.findIndex((d) => d.future);
  // Runs of past days without a capture: [x0, x1] (one quiet dashed rule per run).
  const gaps = [];
  const half = n > 1 ? 50 / (n - 1) : 0;
  days.forEach((d, i) => {
    if (d.future || d.v != null) return;
    const g = gaps[gaps.length - 1];
    if (g && g.i === i - 1) { g.x1 = Math.min(100, x(i) + half); g.i = i; } else gaps.push({ i, x0: Math.max(0, x(i) - half), x1: Math.min(100, x(i) + half) });
  });
  const r1 = (v) => Math.round(v * 10) / 10;
  return {
    platform: acct.base, platformLabel: acct.platformLabel, handle: acct.handle,
    range: `${shortDay(win.from)} – ${shortDay(win.to)}`, fromLabel: shortDay(win.from),
    value: last ? _fmtN(last.v) : null, valueDay: last ? (last.day === today ? 'today' : shortDay(last.day)) : '',
    change: change != null ? `${_signed(change)} since ${shortDay(first.day)}` : '',
    // Under 0.1 % is said as such, never rounded up to 0.1 %.
    pct: pct == null ? '' : pct !== 0 && Math.abs(pct) < 0.1 ? `${pct < 0 ? '−' : '+'}< 0.1%` : `≈ ${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(Math.round(pct * 10) / 10)}%`,
    // No capture in the window: the newest capture before it, in quiet type, with no change.
    lastKnown: last ? null : _lastBefore(acct, win.from),
    missing, ahead: iFut >= 0,
    segs: segs.map((s) => s.map(([a, b]) => [r1(a), r1(b)])),
    dots: segs.filter((s) => s.length === 1).map((s) => [r1(s[0][0]), r1(s[0][1])]),
    end: last ? [r1(x(days.indexOf(last))), r1(y(last.v))] : null,
    base: first && dom ? r1(y(first.v)) : null,
    gaps: gaps.map((g) => [r1(g.x0), r1(g.x1)]),
    todayX: iToday >= 0 ? r1(x(iToday)) : null,
    markX: iMark >= 0 ? r1(x(iMark)) : null, markLabel: win.mark ? dowShort(win.mark) : '', markLegend: chip.layer === 'shows' ? 'Show date' : 'Event date',
    futX: iFut >= 0 ? r1(x(iFut) - (n > 1 ? 50 / (n - 1) : 0)) : null,
  };
}

/**
 * The week's per-account strips: one row per account, never summed. Each
 * past day is a capture (value) or null ("not captured"); the value is
 * written once (the last capture); every other capture shows its change since
 * the previous capture ("+2 · 2 days" when it spans a gap). Future: blank.
 */
export function weekStripVM(acct, days, { today } = {}) {
  const cells = [];
  let prev = null;
  let lastIdx = -1;
  days.forEach((d, i) => { if (d.v != null) lastIdx = i; });
  days.forEach((d, i) => {
    if (d.future || d.day > today) { cells.push({ day: d.day, state: 'future' }); return; }
    // Today without a capture yet is not a lapse: the day is not over.
    if (d.v == null && d.day === today) { cells.push({ day: d.day, state: 'pending' }); return; }
    if (d.v == null) { cells.push({ day: d.day, state: 'gap' }); return; }
    const gapDays = prev ? daysBetween(prev.day, d.day) : 0;
    const ch = prev ? d.v - prev.v : null;
    const changeText = ch == null ? '' : `${_signed(ch)}${gapDays > 1 ? ` · ${gapDays} days` : ''}`;
    cells.push({ day: d.day, state: 'cap', last: i === lastIdx, value: i === lastIdx ? _fmtN(d.v) : '', change: changeText });
    prev = d;
  });
  const caps = days.filter((d) => d.v != null);
  const since = caps.length > 1 ? caps[caps.length - 1].v - caps[0].v : null;
  return {
    platform: acct.base, platformLabel: acct.platformLabel, handle: acct.handle, cells,
    value: caps.length ? _fmtN(caps[caps.length - 1].v) : null,
    since: since != null ? _signed(since) : '',
    sinceDay: caps.length > 1 ? shortDay(caps[0].day) : '',
    // No capture in the shown week (yet): the newest one before it, in quiet type, no change.
    lastKnown: caps.length ? null : _lastBefore(acct, days.length ? days[0].day : ''),
  };
}
