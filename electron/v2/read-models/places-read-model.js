'use strict';

// read-models/places-read-model.js — X2, a page for each place, and the
// places list ⌘K searches (1.9 Plan F, task 5).
//
//   listPlaces(db, { accountId }) → [{ placeKey, name, region, countryCode, scope, from }]
//     every place in the artist's catalog (fan-places placeCatalog), by name.
//     ⌘K matches on foldPlace(name).
//   loadPlace(db, { accountId, placeKey, now, wordListPath })
//     → { available, place, platforms, stations, shows, comments, venues, contacts, songs, heldHere, sourceFacts }
//     an unknown key → { available: false, reason: 'unknown-place' }.
//
// A week a city fell out of a platform's list is a point with listeners null
// and status 'not-in-top', never 0. Platforms sit side by side and are never
// added. Read-only.

const P = require('./presentation/places');
const { heldHere } = require('./presentation/held-here');
const { sourceFactsForAudienceWindow, newestFacts } = require('./presentation/source-facts');
const { streamingPlatformLabel, foldStreamingPlatform } = require('./presentation/platform-registry');
const { audienceKind } = require('./presentation/audience-noun');
const { _foldPlacements } = require('./capture-extras-read-model');
const { getEvent } = require('./events-read-model');
const FP = require('./fan-places-read-model');
const { centralDayKey, centralTodayKey } = require('./_date-utils');

const NO_LIST_TEXT = Object.freeze({ city: 'This platform gives no city list', country: 'This platform gives no country list' });
const NOT_IN_TOP = Object.freeze({ city: FP.NOT_IN_TOP_TEXT, country: "Not in this platform's top countries" });
const HELD_TABLES = Object.freeze(['events', 'event_contacts', 'event_links', 'comments', 'place_name_answers']);

function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}
function _code(c) { return c == null ? '' : String(c).trim().toUpperCase(); }
function _day(v) { return v == null ? null : String(v).slice(0, 10); }
// A capture's day on the Central calendar, the day show echo puts it on.
function _captureDay(at) { return centralDayKey(at) || _day(at); }
function _num(v) { return v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v); }

function _placeOut(p) {
  return { placeKey: p.key, name: p.name, region: p.region, countryCode: p.code, scope: p.scope, from: p.from.slice() };
}

function listPlaces(db, { accountId } = {}) {
  if (!db || typeof accountId !== 'string' || !accountId) return [];
  const catalog = FP.placeCatalog(db, accountId);
  return [...catalog.byKey.values()].map(_placeOut)
    .sort((a, b) => a.name.localeCompare(b.name) || a.placeKey.localeCompare(b.placeKey));
}

// Per platform with any audience_geo row: the period FP.pickNowPeriod
// chooses for the place's scope (the rule X4 and Next up share, so the line
// ends on the figure they show), every capture of it, and this place's
// reading in each.
function _platforms(db, accountId, place) {
  if (!_hasTable(db, 'audience_geo')) return [];
  const keys = db.prepare('SELECT DISTINCT platform_key FROM audience_geo WHERE account_id = ? ORDER BY platform_key')
    .all(accountId).map((r) => r.platform_key);
  const out = [];
  for (const platformKey of keys) {
    const label = streamingPlatformLabel(platformKey) || platformKey;
    const audience = audienceKind(platformKey);
    const perPeriod = new Map();
    for (const c of db.prepare(`SELECT period, captured_at FROM audience_geo
                                 WHERE account_id = ? AND platform_key = ? AND scope = ?
                                 GROUP BY period, captured_at`).all(accountId, platformKey, place.scope)) {
      const pk = c.period == null ? '\0null' : `=${c.period}`;
      if (!perPeriod.has(pk)) perPeriod.set(pk, { period: c.period, ats: [] });
      perPeriod.get(pk).ats.push(c.captured_at);
    }
    const chosen = FP.pickNowPeriod([...perPeriod.values()]
      .map((g) => ({ period: g.period, latest: FP.newestCapture(g.ats), n: g.ats.length })));
    if (!chosen) {
      out.push({ platformKey, label, audience, period: null, status: `no-${place.scope}-list`, statusText: NO_LIST_TEXT[place.scope], points: [] });
      continue;
    }
    const period = chosen.period;
    const rows = db.prepare(`SELECT platform_key, scope, code, name, region, period, listeners, active_listeners, source,
                                    payload_json, captured_at
                               FROM audience_geo
                              WHERE account_id = ? AND platform_key = ? AND scope = ? AND period IS ?
                              ORDER BY captured_at`).all(accountId, platformKey, place.scope, period);
    // One capture is one captured_at: every writer stamps all rows of a
    // capture with one capturedAt (see fan-places _latestGeoLists).
    const byCapture = new Map();
    for (const r of rows) {
      if (!byCapture.has(r.captured_at)) byCapture.set(r.captured_at, []);
      byCapture.get(r.captured_at).push(r);
    }
    // Oldest first by the shared capture order, so the line ends on the
    // capture X4 and Next up read.
    const points = [];
    for (const [capturedAt, list] of [...byCapture].sort((a, b) => FP.compareCaptures(a[0], b[0]))) {
      const ranked = FP.rankRows(list);
      const hit = ranked.find((r) => FP.rowIsPlace(r, place));
      const listed = hit && hit.listeners != null;
      points.push({
        day: _captureDay(capturedAt),
        listeners: listed ? Number(hit.listeners) : null,
        activeListeners: listed ? _num(hit.active_listeners) : null,
        rank: hit ? hit.rank : null,
        rankBasis: hit ? hit.rankBasis : null,
        status: listed ? 'listed' : (hit ? 'no-figure' : 'not-in-top'),
        statusText: listed ? null : (hit ? FP.noFigureText(platformKey) : NOT_IN_TOP[place.scope]),
        sourceFacts: sourceFactsForAudienceWindow(hit || ranked[0]),
      });
    }
    const any = points.some((p) => p.status === 'listed' || p.status === 'no-figure');
    out.push({ platformKey, label, audience, period, status: any ? 'listed' : 'not-in-top', statusText: any ? null : NOT_IN_TOP[place.scope], points });
  }
  return out;
}

function _stationIsPlace(r, place) {
  if (place.scope === 'country') return _code(r.country_code) === _code(place.code);
  if (P.foldPlace(r.city) !== place.folded) return false;
  return !_code(r.country_code) || !_code(place.code) || _code(r.country_code) === _code(place.code);
}

function _stations(db, accountId, place) {
  if (!_hasTable(db, 'platform_placements')) return [];
  const rows = db.prepare(`SELECT platform_key, subject_key, kind, external_id, name, metric, value_num, city, region,
                                  country_code, period, window_start, window_end, captured_at, source_origin
                             FROM platform_placements WHERE account_id = ? AND kind = 'radio'`).all(accountId)
    .filter((r) => _stationIsPlace(r, place));
  const latest = new Map();
  for (const r of rows) {
    const k = [r.platform_key, r.subject_key, r.kind, r.external_id || r.name, r.period].join('|');
    const had = latest.get(k);
    if (!had || r.captured_at > had.captured_at) latest.set(k, r);
  }
  return _foldPlacements(rows, () => null).map((it) => {
    const r = latest.get(it.key) || {};
    return {
      name: it.name,
      platformKey: it.platformKey,
      firstSeen: _captureDay(it.firstSeen),
      lastSeen: _captureDay(it.lastSeen),
      spins: it.value,
      sourceFacts: sourceFactsForAudienceWindow({ platform_key: r.platform_key, captured_at: r.captured_at, period: r.period, source_origin: r.source_origin }),
    };
  });
}

// A period label's length in days, to pick the longest window: 'ltd' /
// 'lifetime' is longest; 'l28', 'last_28_days', 'l12m' read as days; a label
// this does not know is 0.
function _periodDays(v) {
  const k = String(v == null ? '' : v).toLowerCase().replace(/[\s-]+/g, '_');
  if (['ltd', 'lifetime', 'all', 'all_time'].includes(k)) return Infinity;
  if (k === 'ytd') return 366;
  const m = /^(?:last_)?l?(\d{1,4})(?:_?(d|days?|w|weeks?|m|months?))?$/.exec(k);
  if (!m) return 0;
  const unit = !m[2] || m[2].startsWith('d') ? 1 : m[2].startsWith('w') ? 7 : 30;
  return Number(m[1]) * unit;
}

// What a release_geo figure counts: the row's payload says so when the
// writer stamped it (Spotify's per-song geography is streams); otherwise
// Spotify is streams and Apple (024_release_geo.sql) is plays.
function _measure(r, platform) {
  const m = _payloadOf(r).measure;
  if (m === 'streams' || m === 'plays') return m;
  return platform === 'spotify' ? 'streams' : 'plays';
}

function _payloadOf(r) {
  try { const p = JSON.parse(r.payload_json || '{}'); return p && typeof p === 'object' ? p : {}; } catch (_) { return {}; }
}

// Each release's newest capture of the place's scope, per platform (Apple's
// city and territory breakouts are separate reads, so they land at different
// instants). When two periods share that capture: the period this page's
// line for that platform uses, else the longest. One entry per song, its
// platforms side by side and never added; songs ordered by their largest
// single platform value.
function _songs(db, accountId, place, platforms) {
  if (!_hasTable(db, 'release_geo')) return [];
  const rows = db.prepare(`
    SELECT g.release_id, r.title, g.platform_key, g.scope, g.code, g.name, g.listeners, g.captured_at, g.period, g.source, g.payload_json
      FROM release_geo g
      JOIN (SELECT release_id, platform_key, MAX(captured_at) AS latest_at FROM release_geo
             WHERE account_id = ? AND scope = ? GROUP BY release_id, platform_key) l
        ON l.release_id = g.release_id AND l.platform_key = g.platform_key AND l.latest_at = g.captured_at
      LEFT JOIN releases r ON r.id = g.release_id
     WHERE g.account_id = ? AND g.scope = ?`).all(accountId, place.scope, accountId, place.scope)
    .filter((r) => FP.rowIsPlace(r, place));
  // The two tables spell one platform apart (Apple's audience_geo is 'apple',
  // its release_geo 'applemusic'): both are folded through the registry.
  const pk = (k) => foldStreamingPlatform(k) || k;
  const pagePeriod = new Map(platforms.filter((p) => p.period != null).map((p) => [pk(p.platformKey), p.period]));
  const byReleasePlatform = new Map();
  for (const r of rows) {
    const k = `${r.release_id}\0${pk(r.platform_key)}`;
    if (!byReleasePlatform.has(k)) byReleasePlatform.set(k, []);
    byReleasePlatform.get(k).push(r);
  }
  const songs = new Map();
  for (const list of byReleasePlatform.values()) {
    // Newest capture first (two spellings of one platform may both hold rows).
    const newest = list.reduce((m, x) => (x.captured_at > m ? x.captured_at : m), list[0].captured_at);
    const at = list.filter((x) => x.captured_at === newest);
    const platform = pk(at[0].platform_key);
    const want = pagePeriod.get(platform);
    const r = at.find((x) => want != null && x.period === want)
      || at.slice().sort((x, y) => (_periodDays(y.period) - _periodDays(x.period)) || String(x.period).localeCompare(String(y.period)))[0];
    if (!songs.has(r.release_id)) songs.set(r.release_id, { releaseId: r.release_id, title: r.title || null, platforms: [] });
    songs.get(r.release_id).platforms.push({
      platformKey: r.platform_key,
      label: streamingPlatformLabel(r.platform_key) || r.platform_key,
      audience: audienceKind(r.platform_key),
      measure: _measure(r, platform),
      value: _num(r.listeners),
      period: r.period || null,
      capturedAt: r.captured_at,
      sourceFacts: sourceFactsForAudienceWindow(r), // the seven keys; the platform is named beside it
    });
  }
  const top = (s) => s.platforms.reduce((m, q) => (q.value != null && q.value > m ? q.value : m), -1);
  return [...songs.values()].map((s) => ({ ...s, platforms: s.platforms.sort((a, b) => a.platformKey.localeCompare(b.platformKey)) }))
    .sort((a, b) => (top(b) - top(a)) || String(a.title).localeCompare(String(b.title)));
}

function loadPlace(db, { accountId, placeKey, now, wordListPath } = {}) {
  if (!db || typeof accountId !== 'string' || !accountId) return { available: false, reason: 'unknown-place' };
  const catalog = FP.placeCatalog(db, accountId);
  const place = catalog.byKey.get(String(placeKey || ''));
  if (!place) return { available: false, reason: 'unknown-place' };
  const nowMs = Date.parse(now) || Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const today = centralTodayKey(nowMs); // the Central day, as events nextUp and show echo

  const platforms = _platforms(db, accountId, place);
  const stations = _stations(db, accountId, place);
  const songs = _songs(db, accountId, place, platforms);

  const shows = FP._shows(db, accountId, '1970-01-01', '9999-12-31').filter((ev) => FP.showIsPlace(ev, place, catalog));
  const view = (ev) => ({ eventId: ev.groupId || ev.id, day: ev.centralDay, venue: ev.venue || null, title: ev.title });
  const past = shows.filter((ev) => ev.centralDay <= today).sort((a, b) => b.centralDay.localeCompare(a.centralDay)).map(view);
  const coming = shows.filter((ev) => ev.centralDay > today).sort((a, b) => a.centralDay.localeCompare(b.centralDay)).map(view);

  const venues = [];
  for (const s of [...coming, ...past]) if (s.venue && !venues.includes(s.venue)) venues.push(s.venue);
  const contacts = [];
  const seenContact = new Set();
  for (const s of [...coming, ...past]) {
    const r = getEvent({ id: s.eventId }, { db });
    for (const c of (r && r.event && r.event.contacts) || []) {
      if (seenContact.has(c.id)) continue;
      seenContact.add(c.id);
      contacts.push({ id: c.id, name: c.name, email: c.email || null, org: c.org || null, phone: c.phone || null });
    }
  }

  // Missing is never zero: with no comment held for the artist the counts are
  // null with a reason (Next up's rule); 0 only once comments were read.
  let comments = { count: null, fans: null, commentIds: [], reason: FP.NO_COMMENTS_HELD };
  if (FP.commentsHeld(db, accountId)) {
    comments = { count: 0, fans: 0, commentIds: [], reason: null };
    const counts = FP.fanCounts(db, { accountId, days: null, now: nowIso, wordListPath, catalog });
    const e = counts.byKey.get(place.key);
    if (e) comments = { count: e.ids.length, fans: e.authors.size, commentIds: e.ids.slice().sort((a, b) => a - b), reason: null };
  }

  const facts = [
    ...platforms.flatMap((p) => p.points.filter((pt) => pt.listeners != null).map((pt) => pt.sourceFacts)),
    ...stations.map((s) => s.sourceFacts),
    ...songs.flatMap((s) => s.platforms.map((q) => q.sourceFacts)),
  ];

  return {
    available: true,
    place: _placeOut(place),
    platforms,
    stations,
    shows: { past, coming },
    comments,
    venues,
    contacts,
    songs,
    heldHere: heldHere(HELD_TABLES),
    sourceFacts: newestFacts(facts),
  };
}

module.exports = { listPlaces, loadPlace, NO_LIST_TEXT };
