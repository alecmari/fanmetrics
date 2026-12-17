'use strict';

// events-soon.js — THE "what's coming in the next 7 days" events query
// (1.7 plan D26). The Friday digest (digest-read-model.js) draws its "soon"
// lines from eventsSoon() and checks "quiet" with eventsSoon({ types: null })
// over every account, the same rows the events:next-up IPC
// (events-read-model.nextUp, unfiltered by type) can name, so a quiet digest
// never sits beside a Next-up event inside 7 days.
// tests/v17-digest-read-model.test.js pins that against the registered
// events:next-up handler for every event type.
//
// READ-ONLY. One events-read-model.listEvents call over the Central days
// [today, today + days - 1], main layer, Google holds left out (holds: false),
// so travel / personal / tentative rows never count. A timed event that has
// already ended today is past, not "soon". `then` is the first such event
// after the window (Today's quiet line "Nothing in 7 days · Then: show Sat
// Oct 17"), read with the same filters.
//
// ONE TYPE RULE (U11a rev 1, critic F1): "soon" means a show, press or a
// radio/TV/sync slot (SOON_TYPES, mocks/17 README "show soon": kinds Show /
// Press / Radio). Campaign, release-milestone and "other" rows are planning
// marks, not dates someone has to turn up for, so they are filtered out HERE,
// before `events`, `next` and `then` are computed, and `then` is never a
// campaign. Pass `types: null` for every type (the digest's quiet check does).
//
// eventsSoon({ accountIds?, now?, days?, types? }, ctx?) →
//   null (no DB) | { available, today, from, to, days, events: [view], next: view|null, then: view|null }

const { listEvents, MAX_SPAN_DAYS } = require('./events-read-model');
const { todayCT } = require('./release-windows-read-model');

const SOON_DAYS = 7;
const SOON_TYPES = Object.freeze(['show', 'press', 'radio_tv_sync']);
const THEN_HORIZON_DAYS = 365;
const DAY_MS = 86400000;

function _addDays(day, n) {
  const t = Date.parse(`${day}T00:00:00Z`);
  return new Date(t + n * DAY_MS).toISOString().slice(0, 10);
}

function _nowMs(now) {
  const ms = now instanceof Date ? now.getTime() : (now == null ? Date.now() : Date.parse(String(now)));
  return Number.isFinite(ms) ? ms : Date.now();
}

function _notEnded(v, nowIso) {
  if (!v || v.allDay) return true; // an all-day event is "up" through its last day (the query bound)
  const end = v.endsAt || v.startsAt;
  return !end || end >= nowIso;
}

function eventsSoon({ accountIds = null, now = null, days = SOON_DAYS, types = SOON_TYPES } = {}, ctx = {}) {
  const nowMs = _nowMs(now);
  const nowIso = new Date(nowMs).toISOString();
  const today = todayCT(nowMs);
  const span = Number.isInteger(days) && days > 0 && days <= 31 ? days : SOON_DAYS;
  const to = _addDays(today, span - 1);
  const ids = Array.isArray(accountIds) && accountIds.length ? accountIds : null;
  const q = (from, until) => listEvents({ from, to: until, accountIds: ids, layers: ['main'], holds: false }, ctx);
  const keep = Array.isArray(types) ? new Set(types) : null;
  const typeOk = (v) => !keep || keep.has(v.type);
  const res = q(today, to);
  if (!res) return null;
  if (!res.available) return { available: false, today, from: today, to, days: span, types: keep ? [...keep] : null, events: [], next: null, then: null };
  const events = res.events.filter((v) => typeOk(v) && _notEnded(v, nowIso));
  let then = null;
  if (!events.length) {
    const later = q(_addDays(to, 1), _addDays(to, Math.min(THEN_HORIZON_DAYS, MAX_SPAN_DAYS)));
    then = later && later.available ? (later.events.find((v) => v.centralDay > to && typeOk(v)) || null) : null;
  }
  return { available: true, today, from: today, to, days: span, types: keep ? [...keep] : null, events, next: events[0] || null, then };
}

module.exports = { eventsSoon, SOON_DAYS, SOON_TYPES };
