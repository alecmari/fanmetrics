'use strict';

// read-models/fan-places-read-model.js — X4, where fans ask for you (1.9 Plan
// F, task 4).
//
// Comments this Mac holds that name a place, counted by distinct commenter,
// beside each platform's listeners for that place (side by side, never added)
// and the last show there. The catalog of places is built from rows the app
// already stores: audience_geo (each platform's latest capture per scope),
// release_geo, and the cities of this artist's and all-artists events. A name
// that could be something else ("Reading", two Parises) is never counted by
// guess: it waits in toConfirm until the person answers once (Task 3).
//
//   loadFanPlaces(db, { accountId, days = null, now, wordListPath })
//     → { available, reason, places, toConfirm, heldHere, sourceFacts, window }
//     reason: 'no-comments-held' when this Mac holds no comment for the artist, else null.
//
// Read-only: reads no platform, writes nothing.

const P = require('./presentation/places');
const { heldHere } = require('./presentation/held-here');
const { sourceFactsForComments, sourceFactsForAudienceWindow } = require('./presentation/source-facts');
const { streamingPlatformLabel } = require('./presentation/platform-registry');
const { _artistHandles, _handleKey } = require('./comment-intel-read-model');
const { listEvents } = require('./events-read-model');
const { readPlaceAnswers } = require('../write-models/place-answers');
const { audienceNoun, audienceKind } = require('./presentation/audience-noun');
const { centralDayKey, centralTodayKey } = require('./_date-utils');

const NOT_IN_TOP_TEXT = "Not in this platform's top cities";
const NOT_IN_TOP_COUNTRY_TEXT = "Not in this platform's top countries";
const NO_SHOW_TEXT = 'No show on record';
// In the platform's list, but the row holds no figure: not a gap in the list
// and never 0. The noun is the platform's own (presentation/audience-noun.js):
// "follower" on Instagram, "listener" on a streaming service.
function noFigureText(platformKey) {
  return `Listed, with no ${audienceNoun(platformKey, 1)} figure`;
}
const HELD_TABLES = Object.freeze(['comments', 'events', 'place_name_answers']);
const EARLIEST_DAY = '1970-01-01';
const LATEST_DAY = '9999-12-31';

function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function _code(c) { return c == null ? '' : String(c).trim().toUpperCase(); }

function _payload(s) {
  try { const p = JSON.parse(s || '{}'); return p && typeof p === 'object' ? p : {}; } catch (_) { return {}; }
}

// A capture's day: its Central day (an instant) or its written day (a bare date).
function _periodCaptureDay(at) {
  return centralDayKey(at) || (at == null ? '' : String(at).slice(0, 10));
}

/**
 * compareCaptures(a, b) — the one order of captures (captured_at values)
 * X4, the place page and Next up share, oldest first: the Central day, then
 * the stored captured_at. A bare day '2026-11-10' is newer than the instant
 * '2026-11-10T03:00:00.000Z' (Nov 9 Central), whatever the string order.
 * newestCapture(ats) — the last of a list by that order (null when empty).
 */
function compareCaptures(a, b) {
  return String(_periodCaptureDay(a)).localeCompare(String(_periodCaptureDay(b)))
    || String(a == null ? '' : a).localeCompare(String(b == null ? '' : b));
}
function newestCapture(ats) {
  let out = null;
  for (const at of ats || []) if (out == null || compareCaptures(at, out) > 0) out = at;
  return out;
}

/**
 * pickNowPeriod(groups) — the one rule X4, the place page (X2) and Next up
 * (X3) use to choose the period a platform's "now" figure is read from, so
 * the three never show different figures for one city.
 *   groups: [{ period, latest, n, ... }] — one per stored period of one
 *   platform and scope: `latest` its newest capture by compareCaptures
 *   (newestCapture), `n` its number of distinct captures.
 * The period of the newest capture (compareCaptures); ties go to the period
 * with the most captures, then the period name. A null period and '' stay
 * apart. → the chosen group, or null.
 */
function pickNowPeriod(groups) {
  if (!Array.isArray(groups) || !groups.length) return null;
  return groups.slice().sort((x, y) => compareCaptures(y.latest, x.latest)
    || (y.n - x.n)
    || String(x.period == null ? '' : x.period).localeCompare(String(y.period == null ? '' : y.period)))[0];
}

/**
 * Every row of one capture shares one exact captured_at: each writer
 * (sync-import, youtube analytics-client, instagram-demographics) stamps all
 * rows of one call with one capturedAt, so grouping by it is grouping by
 * capture.
 *
 * Per platform and scope, the period pickNowPeriod chooses, and that
 * period's newest capture. One list per platform and scope, so a place is
 * never counted twice on one platform.
 * → Map<'platform\0scope', { platformKey, scope, capturedAt, period, rows[] }>
 */
function _latestGeoLists(db, accountId) {
  const out = new Map();
  if (!_hasTable(db, 'audience_geo')) return out;
  const caps = db.prepare(`
    SELECT platform_key, scope, period, captured_at
      FROM audience_geo
     WHERE account_id = ? AND scope IN ('city', 'country')
     GROUP BY platform_key, scope, period, captured_at
  `).all(accountId);
  const groups = new Map(); // 'platform\0scope' → [{ platform_key, scope, period, latest, n }]
  const byPeriod = new Map();
  for (const c of caps) {
    const k = `${c.platform_key}\0${c.scope}`;
    const pk = `${k}\0${c.period == null ? '\0null' : `=${c.period}`}`;
    if (!byPeriod.has(pk)) {
      const g = { platform_key: c.platform_key, scope: c.scope, period: c.period, ats: [] };
      byPeriod.set(pk, g);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(g);
    }
    byPeriod.get(pk).ats.push(c.captured_at);
  }
  for (const g of byPeriod.values()) { g.latest = newestCapture(g.ats); g.n = g.ats.length; }
  const rowsOf = db.prepare(`
    SELECT platform_key, scope, code, name, region, period, listeners, active_listeners, source, payload_json, captured_at
      FROM audience_geo
     WHERE account_id = ? AND platform_key = ? AND scope = ? AND period IS ? AND captured_at = ?
  `);
  for (const [k, list] of groups) {
    const g = pickNowPeriod(list);
    const rows = rowsOf.all(accountId, g.platform_key, g.scope, g.period, g.latest);
    // The stored period as it is (a stored '' stays ''), as the place page and Next up return it.
    out.set(k, { platformKey: g.platform_key, scope: g.scope, capturedAt: g.latest, period: g.period, rows: rankRows(rows) });
  }
  return out;
}

/**
 * rankRows(rows) — one capture's list, each row given `rank` and
 * `rankBasis`: a positive whole `rank` stored in the payload wins ('stored'),
 * else the place in the stored list by listeners, most first
 * ('position-in-list'; the list may be one page of a longer one, so a screen
 * words it as a place in this list). A row with no figure and no stored rank
 * has neither (null).
 */
function rankRows(rows) {
  const sorted = rows.slice().sort((a, b) => ((b.listeners == null ? -1 : Number(b.listeners)) - (a.listeners == null ? -1 : Number(a.listeners)))
    || String(a.name).localeCompare(String(b.name)));
  return sorted.map((r, i) => {
    const stored = Number(_payload(r.payload_json).rank);
    if (Number.isInteger(stored) && stored > 0) return { ...r, rank: stored, rankBasis: 'stored' };
    if (r.listeners == null) return { ...r, rank: null, rankBasis: null };
    return { ...r, rank: i + 1, rankBasis: 'position-in-list' };
  });
}

/**
 * True when a geo-style row ({ scope, name, code }) is this catalog place. A
 * city row with no code (Instagram stores every city so) is a coded place
 * only when that place is the one coded city of its name (joinsCodeless, set
 * by buildPlaceCatalog, the rule show cities follow); with two it is neither.
 */
function rowIsPlace(row, place) {
  if (!row || !place || row.scope !== place.scope) return false;
  if (place.scope === 'country') return _code(row.code) === _code(place.code);
  if (P.foldPlace(row.name) !== place.folded) return false;
  const rc = _code(row.code);
  const pc = _code(place.code);
  if (rc === pc) return true;
  return !rc && !!pc && place.joinsCodeless === true;
}

/**
 * The places this artist's stored rows name: every stored audience_geo and
 * release_geo capture (not only the latest, so a city that fell out of this
 * week's list keeps its page and its comments) and every show city. Event
 * cities come through splitEventCity; with no country code they join the one
 * coded city of that name (buildPlaceCatalog). What a platform lists "now" is
 * read separately from its latest capture (_latestGeoLists).
 */
function placeCatalog(db, accountId) {
  const rows = [];
  // Newest first across both tables together, so a place's name and region
  // come from its latest reading wherever it was read (captured_at is a day
  // in one table and an instant in the other; both sort as text).
  const read = [];
  for (const table of ['audience_geo', 'release_geo']) {
    if (!_hasTable(db, table)) continue;
    for (const r of db.prepare(`SELECT scope, name, code, region, MAX(captured_at) AS at FROM ${table}
                                 WHERE account_id = ? AND scope IN ('city', 'country')
                                 GROUP BY scope, name, code, region`).all(accountId)) {
      read.push({ scope: r.scope, name: r.name, code: r.code, region: r.region, from: table, at: String(r.at || '') });
    }
  }
  read.sort((a, b) => b.at.localeCompare(a.at) || String(a.name).localeCompare(String(b.name)) || a.from.localeCompare(b.from));
  for (const { at: _at, ...r } of read) rows.push(r);
  for (const ev of _shows(db, accountId, EARLIEST_DAY, LATEST_DAY)) {
    const { name, hint } = P.splitEventCity(ev.city);
    if (name) rows.push({ scope: 'city', name, code: '', region: hint, from: 'events' });
  }
  // An answered name is a place even when no capture lists it any more. Its
  // row comes last, so a stored reading's own name wins.
  const answers = readPlaceAnswers(db, accountId);
  for (const a of answers.values()) {
    const row = a.answer === 'place' ? _rowForKey(a.placeKey) : null;
    if (row) rows.push(row);
  }
  const catalog = P.buildPlaceCatalog(rows);
  // A name answered as a place is looked for in comments under that name too
  // ("Paname" answered as Paris), unless it already names catalog places.
  for (const [folded, a] of answers) {
    if (a.answer === 'place' && catalog.byKey.has(a.placeKey) && !catalog.byFolded.has(folded)) catalog.byFolded.set(folded, [a.placeKey]);
  }
  return catalog;
}

// 'city:lyon|FR' → { scope: 'city', name: 'Lyon', code: 'FR' }; 'country:FR' → a country row named by its code.
function _rowForKey(key) {
  const m = /^(city|country):(.*)$/.exec(String(key || ''));
  if (!m) return null;
  if (m[1] === 'country') return m[2] ? { scope: 'country', name: m[2], code: m[2], region: null, from: 'place_name_answers' } : null;
  const bar = m[2].lastIndexOf('|');
  const folded = bar < 0 ? m[2] : m[2].slice(0, bar);
  const code = bar < 0 ? '' : m[2].slice(bar + 1);
  if (!folded) return null;
  const name = folded.replace(/(^|\s)(\p{L})/gu, (_, sp, ch) => sp + ch.toUpperCase());
  return { scope: 'city', name, code, region: null, from: 'place_name_answers' };
}

/** Shows (type show, shown, confirmed, main layer, not a hold) between two days, for this artist and all artists. */
function _shows(db, accountId, from, to) {
  if (!_hasTable(db, 'events')) return [];
  const r = listEvents({ from, to, accountIds: [accountId], types: ['show'], layers: ['main'], holds: false }, { db });
  return r && Array.isArray(r.events) ? r.events : [];
}

/**
 * True when a show's city is this place: its name folds to the place's name,
 * and the catalog sends that name to this place (one place of the name, or a
 * region hint that matches this place's region or code).
 */
function showIsPlace(ev, place, catalog) {
  if (!place || place.scope !== 'city') return false;
  const { name, hint } = P.splitEventCity(ev && ev.city);
  if (!name || P.foldPlace(name) !== place.folded) return false;
  const keys = catalog.byFolded.get(place.folded) || [];
  if (keys.length === 1) return keys[0] === place.key;
  const h = P.foldPlace(hint);
  if (!h) return place.code == null;
  return h === P.foldPlace(place.region) || h === P.foldPlace(place.code);
}

/**
 * True when this Mac holds any comment for the artist. 0 fans is a real count
 * only once comments were read; with none held a count is null and the reason
 * is 'no-comments-held' (the rule Next up's fansAsking follows).
 */
function commentsHeld(db, accountId) {
  if (!_hasTable(db, 'comments')) return false;
  return db.prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?').get(accountId).n > 0;
}
const NO_COMMENTS_HELD = 'no-comments-held';

function _commentRows(db, accountId, days, nowMs) {
  const rows = db.prepare(`SELECT id, author_name, text, posted_at, captured_at FROM comments
                            WHERE account_id = ? AND text IS NOT NULL ORDER BY id`).all(accountId);
  if (days == null) return { rows, fromIso: null };
  const fromMs = nowMs - Number(days) * 86400e3;
  const fromIso = new Date(fromMs).toISOString();
  return {
    rows: rows.filter((r) => {
      // posted_at when it parses to an instant; a page's relative text ("2 days
      // ago", Facebook) does not, and a comment is posted on or before it is
      // read, so captured_at keeps it in the window.
      const posted = r.posted_at == null ? NaN : Date.parse(r.posted_at);
      const t = Number.isFinite(posted) ? posted : Date.parse(r.captured_at);
      return Number.isFinite(t) && t >= fromMs;
    }),
    fromIso,
  };
}

function _textSets(db, accountId) {
  const releaseTitles = new Set();
  const artistNames = new Set();
  try {
    for (const r of db.prepare('SELECT title FROM releases WHERE account_id = ?').all(accountId)) if (r.title) releaseTitles.add(r.title);
  } catch (_) { /* no releases table */ }
  try {
    for (const r of db.prepare('SELECT name FROM accounts WHERE archived_at IS NULL').all()) if (r.name) artistNames.add(r.name);
  } catch (_) { /* no accounts table */ }
  return { releaseTitles, artistNames };
}

/**
 * fanCounts(db, { accountId, days, now, wordListPath, catalog })
 * → { byKey: Map<placeKey, { authors:Set, ids:number[] }>, waiting: Map<folded, {...}>, newestCapturedAt, fromIso }
 * The shared counting step of X4 and the place page. The artist's own
 * comments are left out; a comment counts once per name it holds.
 */
function fanCounts(db, { accountId, days = null, now, wordListPath, catalog }) {
  const nowMs = Date.parse(now) || Date.now();
  const handles = _artistHandles(db, accountId);
  const answers = readPlaceAnswers(db, accountId);
  const words = P.loadWordList(wordListPath);
  const { releaseTitles, artistNames } = _textSets(db, accountId);
  const { rows, fromIso } = _commentRows(db, accountId, days, nowMs);
  const byKey = new Map();
  const waiting = new Map();
  const ambOf = new Map();
  let newestCapturedAt = null;
  const bump = (map, k, init, author, id) => {
    if (!map.has(k)) map.set(k, { ...init, authors: new Set(), ids: [] });
    const e = map.get(k);
    if (author) e.authors.add(author);
    if (!e.ids.includes(id)) e.ids.push(id);
  };
  for (const c of rows) {
    const author = _handleKey(c.author_name);
    if (author && handles.has(author)) continue;
    if (c.captured_at && (!newestCapturedAt || String(c.captured_at) > newestCapturedAt)) newestCapturedAt = String(c.captured_at);
    const seen = new Set();
    for (const m of P.findPlaceMentions(c.text, catalog)) {
      if (seen.has(m.folded)) continue;
      seen.add(m.folded);
      const answer = answers.get(m.folded);
      if (answer && answer.answer === 'not-place') continue;
      if (answer && answer.answer === 'place' && catalog.byKey.has(answer.placeKey)) {
        bump(byKey, answer.placeKey, {}, author, c.id);
        continue;
      }
      // An answer whose key the catalog cannot hold falls through to the
      // usual path below: counted or asked about, never dropped.
      if (!ambOf.has(m.folded)) ambOf.set(m.folded, P.ambiguity(m.folded, { catalog, words, releaseTitles, artistNames }));
      const amb = ambOf.get(m.folded);
      const keys = catalog.byFolded.get(m.folded) || [];
      if (amb == null && keys.length === 1) bump(byKey, keys[0], {}, author, c.id);
      else bump(waiting, m.folded, { ambiguity: amb || 'several-places', candidates: keys.slice().sort() }, author, c.id);
    }
  }
  return { byKey, waiting, newestCapturedAt, fromIso };
}

function _listenerEntries(place, geoLists) {
  const out = [];
  for (const l of geoLists.values()) {
    if (l.scope !== place.scope) continue;
    const hit = l.rows.find((r) => rowIsPlace(r, place));
    const facts = sourceFactsForAudienceWindow({ ...(hit || l.rows[0]), platform_key: l.platformKey });
    const listed = hit && hit.listeners != null;
    out.push({
      platformKey: l.platformKey,
      label: streamingPlatformLabel(l.platformKey) || l.platformKey,
      audience: audienceKind(l.platformKey),
      // The window this figure counts: the period pickNowPeriod chooses (the
      // rule the place page and Next up share), read at that period's newest capture.
      period: l.period,
      listeners: listed ? Number(hit.listeners) : null,
      rank: hit ? hit.rank : null,
      rankBasis: hit ? hit.rankBasis : null,
      capturedAt: l.capturedAt,
      status: listed ? 'listed' : (hit ? 'no-figure' : 'not-in-top'),
      statusText: listed ? null : (hit ? noFigureText(l.platformKey) : (place.scope === 'country' ? NOT_IN_TOP_COUNTRY_TEXT : NOT_IN_TOP_TEXT)),
      sourceFacts: facts,
    });
  }
  return out.sort((a, b) => a.platformKey.localeCompare(b.platformKey));
}

function loadFanPlaces(db, { accountId, days = null, now, wordListPath } = {}) {
  const nowMs = Date.parse(now) || Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const window = { days: days == null ? null : Number(days), from: null, to: nowIso };
  const empty = { available: false, places: [], toConfirm: [], heldHere: heldHere(HELD_TABLES), sourceFacts: sourceFactsForComments({}), window };
  if (!db || typeof accountId !== 'string' || !accountId || !_hasTable(db, 'comments')) return empty;
  if (days != null && !(Number(days) > 0)) return empty;

  const geoLists = _latestGeoLists(db, accountId);
  const catalog = placeCatalog(db, accountId);
  const counts = fanCounts(db, { accountId, days, now: nowIso, wordListPath, catalog });
  window.from = counts.fromIso;

  const today = centralTodayKey(nowMs); // the Central day, as events nextUp and show echo
  const pastShows = _shows(db, accountId, EARLIEST_DAY, today)
    .filter((ev) => ev.centralDay <= today)
    .sort((a, b) => b.centralDay.localeCompare(a.centralDay));

  const places = [];
  for (const [key, e] of counts.byKey) {
    const place = catalog.byKey.get(key);
    const show = pastShows.find((ev) => showIsPlace(ev, place, catalog)) || null;
    places.push({
      placeKey: key,
      name: place.name,
      region: place.region,
      countryCode: place.code,
      fans: e.authors.size,
      comments: e.ids.length,
      commentIds: e.ids.slice().sort((a, b) => a - b),
      listeners: _listenerEntries(place, geoLists),
      lastShow: show ? { day: show.centralDay, eventId: show.groupId || show.id, venue: show.venue || null } : null,
      lastShowText: show ? null : NO_SHOW_TEXT,
    });
  }
  places.sort((a, b) => (b.fans - a.fans) || (b.comments - a.comments) || a.name.localeCompare(b.name));

  const toConfirm = [];
  for (const [folded, e] of counts.waiting) {
    const first = catalog.byKey.get(e.candidates[0]);
    toConfirm.push({
      name: first ? first.name : folded,
      folded,
      ambiguity: e.ambiguity,
      text: P.AMBIGUITY_TEXT[e.ambiguity] || null,
      candidates: e.candidates,
      fans: e.authors.size,
      commentIds: e.ids.slice().sort((a, b) => a - b),
    });
  }
  toConfirm.sort((a, b) => (b.fans - a.fans) || a.folded.localeCompare(b.folded));

  return {
    available: true,
    // Says whether no comment was read, or comments were read and none named a place.
    reason: commentsHeld(db, accountId) ? null : NO_COMMENTS_HELD,
    places,
    toConfirm,
    heldHere: heldHere(HELD_TABLES),
    sourceFacts: sourceFactsForComments({ newestCapturedAt: counts.newestCapturedAt }),
    window,
  };
}

module.exports = {
  loadFanPlaces,
  placeCatalog,
  fanCounts,
  commentsHeld,
  NO_COMMENTS_HELD,
  rankRows,
  compareCaptures,
  newestCapture,
  pickNowPeriod,
  rowIsPlace,
  showIsPlace,
  NOT_IN_TOP_TEXT,
  NO_SHOW_TEXT,
  noFigureText,
  _latestGeoLists,
  _shows,
};
