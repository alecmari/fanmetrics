'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// 1.7 calendar / events / tasks: IPC argument validation (UI-17-BUILD-PLAN U1).
// ─────────────────────────────────────────────────────────────────────────────
//
// Kept apart from electron/shared/validate.js so the 1.7 IPC units stay on
// disjoint files. Each validator takes the raw renderer payload and returns a
// NEW object holding only the keys the engine may see (a renderer can never
// smuggle source: 'google', a sourceRef or a hold into a write). A bad
// argument throws invalid(msg) (code 'E_INVALID'); the handler answers
// { ok:false, error, code } and never calls the engine.
//
// The engines re-validate everything they store (text lengths, real days,
// known artists, zones); this layer bounds shapes and sizes at the boundary.

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;

const MAX_ID = 128;
const MAX_LIST = 50;
const MAX_RANGE_DAYS = 800;

function invalid(msg) {
  const e = new Error(msg);
  e.code = 'E_INVALID';
  return e;
}

function obj(p) {
  if (p == null) return {};
  if (typeof p !== 'object' || Array.isArray(p)) throw invalid('Invalid request.');
  return p;
}

function isRealDay(s) {
  const m = DAY_RE.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function id(v, label = 'id') {
  if (typeof v !== 'string' || !v || v.length > MAX_ID || CONTROL_RE.test(v)) throw invalid(`Invalid ${label}.`);
  return v;
}
function optId(v, label) {
  if (v == null || v === '') return null;
  return id(v, label);
}

function day(v, label = 'date') {
  if (!isRealDay(v)) throw invalid(`Invalid ${label}.`);
  return v;
}
function optDay(v, label) {
  if (v == null) return null;
  return day(v, label);
}

function _spanDays(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);
}

function range(p, { max = MAX_RANGE_DAYS } = {}) {
  const from = day(p.from, 'start date');
  const to = day(p.to, 'end date');
  if (to < from) throw invalid('The range ends before it starts.');
  if (_spanDays(from, to) > max) throw invalid('Pick a shorter range.');
  return { from, to };
}

function idList(v, label = 'artist') {
  if (v == null) return null;
  if (!Array.isArray(v) || v.length > MAX_LIST) throw invalid(`Invalid ${label} list.`);
  return v.map((x) => id(x, label));
}

function keyList(v, label, max = 20) {
  if (v == null) return null;
  if (!Array.isArray(v) || v.length > max) throw invalid(`Invalid ${label} list.`);
  return v.map((x) => {
    if (typeof x !== 'string' || !/^[a-z_]{1,40}$/.test(x)) throw invalid(`Invalid ${label}.`);
    return x;
  });
}

// Keys that would reach an object's prototype instead of being stored.
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function optBool(v, label) {
  if (v == null) return undefined;
  if (typeof v !== 'boolean') throw invalid(`Invalid ${label}.`);
  return v;
}

function optString(v, max, label) {
  if (v == null) return v; // null clears, undefined leaves alone
  if (typeof v !== 'string' || v.length > max) throw invalid(`Invalid ${label}.`);
  return v;
}

function optInt(v, label, lo, hi) {
  if (v == null) return v;
  if (!Number.isInteger(v) || v < lo || v > hi) throw invalid(`Invalid ${label}.`);
  return v;
}

// Copy only the listed keys the payload actually has (null kept: it clears).
function pick(p, keys) {
  const out = {};
  for (const k of keys) if (Object.hasOwn(p, k) && p[k] !== undefined) out[k] = p[k];
  return out;
}

// ── calendar ─────────────────────────────────────────────────────────────────

function calendarLoad(raw) {
  const p = obj(raw);
  const { from, to } = range(p, { max: 120 });
  const out = { from, to, accountIds: idList(p.accountIds), layers: keyList(p.layers, 'layer') };
  if (p.countFrom != null || p.countTo != null) {
    out.countFrom = day(p.countFrom, 'count start');
    out.countTo = day(p.countTo, 'count end');
    if (out.countTo < out.countFrom) throw invalid('The count range ends before it starts.');
    // The counts are taken from the loaded days, so the count range must sit
    // inside from..to (the read model answers bad-count-range otherwise).
    if (out.countFrom < from || out.countTo > to) throw invalid('The count range must sit inside the loaded range.');
  }
  return out;
}

function dayPosts(raw) {
  const p = obj(raw);
  return { day: day(p.day), accountIds: idList(p.accountIds) };
}

function calendarRead(raw) {
  const p = obj(raw);
  return { force: optBool(p.force, 'force') === true };
}

function email(v) {
  if (typeof v !== 'string' || v.length > 320 || !/^[^@\s]+@[^@\s]+$/.test(v)) throw invalid('Invalid account.');
  return v.toLowerCase();
}

function sourceSet(raw) {
  const p = obj(raw);
  const out = { sourceId: id(p.sourceId, 'calendar') };
  if (p.enabled !== undefined) out.enabled = optBool(p.enabled, 'tick') === true;
  if (p.kind !== undefined) {
    if (typeof p.kind !== 'string' || !/^[a-z_]{1,20}$/.test(p.kind)) throw invalid('Unknown calendar kind.');
    out.kind = p.kind;
  }
  if (p.accountId !== undefined) out.accountId = optId(p.accountId, 'artist');
  if (p.timeZone !== undefined) out.timeZone = optString(p.timeZone, 64, 'time zone');
  if (p.displayName !== undefined) out.displayName = optString(p.displayName, 200, 'calendar name');
  return out;
}

const MAX_RULES = 100;
function titleRules(raw) {
  const p = obj(raw);
  // rules:null drops the stored list and brings back the built-in defaults.
  if (p.rules === null) return { rules: null };
  if (!Array.isArray(p.rules) || p.rules.length > MAX_RULES) throw invalid('Invalid title rules.');
  return {
    rules: p.rules.map((r) => {
      const o = obj(r);
      const phrase = typeof o.phrase === 'string' ? o.phrase.trim() : '';
      if (!phrase || phrase.length > 120 || CONTROL_RE.test(phrase)) throw invalid('Each title rule needs a phrase.');
      return { phrase, accountId: id(o.accountId, 'artist') };
    }),
  };
}

const LISTING_SITES = Object.freeze({
  songkick: 'songkick.com',
  bandsintown: 'bandsintown.com',
  allevents: 'allevents.in',
});

// An https listing page on that site's own domain, no credentials, <= 500 chars.
function listingUrl(site, v, isAllowed) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || v.length > 500) throw invalid('Invalid listing page.');
  let u;
  try { u = new URL(v.trim()); } catch (_) { throw invalid('Invalid listing page.'); }
  const host = u.hostname.toLowerCase();
  const domain = LISTING_SITES[site];
  if (u.protocol !== 'https:' || u.username || u.password || !(host === domain || host.endsWith(`.${domain}`))) {
    throw invalid(`That is not a ${site === 'allevents' ? 'AllEvents' : site === 'bandsintown' ? 'Bandsintown' : 'Songkick'} page.`);
  }
  if (typeof isAllowed === 'function' && !isAllowed(u.toString())) throw invalid('Invalid listing page.');
  return u.toString();
}

function listingPages(raw, { isAllowedExternalUrl } = {}) {
  const p = obj(raw);
  const pagesIn = obj(p.pages);
  const billedIn = obj(p.billedAs);
  if (Object.keys(pagesIn).length > MAX_LIST || Object.keys(billedIn).length > MAX_RULES) throw invalid('Too many entries.');
  const pages = {};
  for (const [acc, sites] of Object.entries(pagesIn)) {
    if (RESERVED_KEYS.has(acc)) throw invalid('Invalid artist.');
    id(acc, 'artist');
    const s = obj(sites);
    const row = {};
    for (const k of Object.keys(s)) {
      if (!Object.hasOwn(LISTING_SITES, k)) throw invalid('Unknown listing site.');
      const url = listingUrl(k, s[k], isAllowedExternalUrl);
      if (url) row[k] = url;
    }
    if (Object.keys(row).length) pages[acc] = row;
  }
  const billedAs = {};
  for (const [label, acc] of Object.entries(billedIn)) {
    const l = label.trim();
    if (!l || l.length > 120 || CONTROL_RE.test(l) || RESERVED_KEYS.has(l)) throw invalid('Invalid billed-as name.');
    billedAs[l] = id(acc, 'artist');
  }
  return { pages, billedAs };
}

// ── events ───────────────────────────────────────────────────────────────────

function eventsList(raw) {
  const p = obj(raw);
  const { from, to } = range(p);
  const out = { from, to, accountIds: idList(p.accountIds), layers: keyList(p.layers, 'layer'), types: keyList(p.types, 'type') };
  const holds = optBool(p.holds, 'holds');
  if (holds !== undefined) out.holds = holds;
  return out;
}

function byId(raw, key = 'id', label = 'event') {
  const p = obj(raw);
  return { [key]: id(p[key], label) };
}

// What the event sheet may write. Never source / sourceRef / status / hold /
// artistReason: those belong to the provider reads.
const DRAFT_KEYS = Object.freeze(['accountId', 'type', 'title', 'venue', 'city', 'notes', 'releaseId', 'layer', 'tz',
  'allDay', 'startDay', 'endDay', 'localStart', 'localEnd', 'billedAs', 'milestone']);
// The draft keys that move an event in time. On a Google row they stay Google's.
const TIME_KEYS = Object.freeze(['tz', 'allDay', 'startDay', 'endDay', 'localStart', 'localEnd']);

function _draft(p) {
  const d = pick(p, DRAFT_KEYS);
  if (d.accountId !== undefined) d.accountId = optId(d.accountId, 'artist');
  if (d.releaseId !== undefined) d.releaseId = optId(d.releaseId, 'release');
  for (const k of ['type', 'layer', 'milestone']) {
    if (d[k] != null && (typeof d[k] !== 'string' || !/^[a-z_]{1,40}$/.test(d[k]))) throw invalid(`Invalid ${k}.`);
  }
  if (d.title !== undefined) optString(d.title, 300, 'title');
  if (d.venue !== undefined) optString(d.venue, 200, 'venue');
  if (d.city !== undefined) optString(d.city, 120, 'city');
  if (d.notes !== undefined) optString(d.notes, 4000, 'notes');
  if (d.billedAs !== undefined) optString(d.billedAs, 200, 'billed-as name');
  if (d.tz !== undefined && d.tz !== null) optString(d.tz, 64, 'time zone');
  if (d.allDay !== undefined && d.allDay !== null && typeof d.allDay !== 'boolean') throw invalid('Invalid all-day flag.');
  if (d.startDay != null) day(d.startDay, 'start day');
  if (d.endDay != null) day(d.endDay, 'end day');
  for (const k of ['localStart', 'localEnd']) {
    if (d[k] != null && (typeof d[k] !== 'string' || !WALL_RE.test(d[k]))) throw invalid('Invalid time.');
  }
  return d;
}

function eventCreate(raw) {
  return _draft(obj(raw));
}

function eventUpdate(raw) {
  const p = obj(raw);
  return { id: id(p.id, 'event'), ..._draft(p) };
}

function deletedList(raw) {
  const p = obj(raw);
  return { accountIds: idList(p.accountIds) };
}

function pendingDuplicates(raw) {
  const p = obj(raw);
  const { from, to } = range(p);
  return { from, to, accountIds: idList(p.accountIds) };
}

function merge(raw) {
  const p = obj(raw);
  const out = { keepId: id(p.keepId, 'event'), dropId: id(p.dropId, 'event') };
  if (out.keepId === out.dropId) throw invalid('Pick two different events.');
  if (p.picks != null) {
    const picks = obj(p.picks);
    if (Object.keys(picks).length > 8) throw invalid('Unknown merge choice.');
    out.picks = { ...picks };
  }
  return out;
}

function pair(raw) {
  const p = obj(raw);
  const out = { aId: id(p.aId, 'event'), bId: id(p.bId, 'event') };
  if (out.aId === out.bId) throw invalid('Pick two different events.');
  return out;
}

function setListing(raw) {
  const p = obj(raw);
  if (typeof p.site !== 'string' || !Object.hasOwn(LISTING_SITES, p.site)) throw invalid('Unknown listing site.');
  return { eventId: id(p.eventId, 'event'), site: p.site, done: optBool(p.done, 'done') !== false };
}

function nextUp(raw) {
  const p = obj(raw);
  return { accountId: optId(p.accountId, 'artist') };
}

function chartMarkers(raw) {
  const p = obj(raw);
  // No span cap: charts have an 'All readings' scope that can run for years
  // (history import), the query is index-bounded and markers are small. A cap
  // here would make markers vanish outside a silently clamped window.
  const { from, to } = range(p, { max: Infinity });
  return { accountId: optId(p.accountId, 'artist'), from, to };
}

function contacts(raw) {
  const p = obj(raw);
  const q = p.q == null ? '' : optString(p.q, 200, 'search');
  return { q, limit: optInt(p.limit, 'limit', 1, 50) ?? 8 };
}

function contactUpsert(raw) {
  const p = obj(raw);
  const out = pick(p, ['name', 'email', 'org', 'phone']);
  if (typeof out.name !== 'string' || !out.name.trim() || out.name.length > 200) throw invalid('A contact needs a name.');
  optString(out.email, 320, 'email');
  optString(out.org, 200, 'organisation');
  optString(out.phone, 64, 'phone');
  return out;
}

function link(raw) {
  const p = obj(raw);
  if (typeof p.targetType !== 'string' || !/^[a-z_]{1,20}$/.test(p.targetType)) throw invalid('Invalid link.');
  const out = { eventId: id(p.eventId, 'event'), targetType: p.targetType, targetId: id(p.targetId, 'link target') };
  if (p.role != null) out.role = optString(p.role, 60, 'role');
  return out;
}

// ── tasks ────────────────────────────────────────────────────────────────────

function templates(raw) {
  const p = obj(raw);
  const out = {};
  if (p.scope != null) {
    if (typeof p.scope !== 'string' || !/^[a-z_]{1,20}$/.test(p.scope)) throw invalid('Unknown template group.');
    out.scope = p.scope;
  }
  if (p.eventId != null) out.eventId = id(p.eventId, 'event');
  if (p.eventDay != null) out.eventDay = day(p.eventDay, 'event day');
  if (p.releaseDay != null) out.releaseDay = day(p.releaseDay, 'release day');
  return out;
}

function applyTemplates(raw) {
  const p = obj(raw);
  if (!Array.isArray(p.templateIds) || !p.templateIds.length || p.templateIds.length > MAX_LIST) throw invalid('Pick the tasks to add.');
  return { eventId: id(p.eventId, 'event'), templateIds: p.templateIds.map((x) => id(x, 'template')) };
}

function openTasks(raw) {
  const p = obj(raw);
  const out = { accountId: optId(p.accountId, 'artist'), fromDay: optDay(p.fromDay, 'start date'), throughDay: optDay(p.throughDay, 'end date') };
  if (out.fromDay && out.throughDay && out.throughDay < out.fromDay) throw invalid('The range ends before it starts.');
  const limit = optInt(p.limit, 'limit', 1, 2000);
  if (limit != null) out.limit = limit;
  return out;
}

function flagged(raw) {
  const p = obj(raw);
  return { accountId: optId(p.accountId, 'artist') };
}

function setMeta(raw) {
  const p = obj(raw);
  const out = { noteId: id(p.noteId, 'task'), ...pick(p, ['assigneeRole', 'assigneeLabel', 'recurrence', 'eventId', 'offsetDays']) };
  if (out.assigneeRole != null && (typeof out.assigneeRole !== 'string' || !/^[a-z_]{1,20}$/.test(out.assigneeRole))) throw invalid('Unknown role.');
  if (out.assigneeLabel !== undefined) optString(out.assigneeLabel, 80, 'assignee');
  if (out.eventId !== undefined) out.eventId = optId(out.eventId, 'event');
  if (out.offsetDays !== undefined) optInt(out.offsetDays, 'offset', -365, 365);
  if (out.recurrence != null) {
    const r = obj(out.recurrence);
    if (Object.keys(r).length > 6) throw invalid('Invalid repeat rule.');
    out.recurrence = { ...r };
  }
  return out;
}

function endSeries(raw) {
  const p = obj(raw);
  return { seriesNoteId: id(p.seriesNoteId, 'task'), untilDay: optDay(p.untilDay, 'end date') ?? undefined };
}

module.exports = {
  invalid, isRealDay, LISTING_SITES, DRAFT_KEYS, TIME_KEYS,
  calendarLoad, dayPosts, calendarRead, email, sourceSet, titleRules, listingPages, listingUrl,
  eventsList, byId, eventCreate, eventUpdate, deletedList, pendingDuplicates, merge, pair, setListing, nextUp, chartMarkers,
  contacts, contactUpsert, link,
  templates, applyTemplates, openTasks, flagged, setMeta, endSeries,
};
