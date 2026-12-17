'use strict';

// presentation/collection/capture-queue.js — "This week's captures"
// (DESIGN-1.6 §1.7 "Queue unit", "Ranking and empty rank", §5.8 Queue;
// DATA-BLUEPRINT §6.3; AUDIT-PLAN "Connections and capture"; unit 0.13,
// optimize-16 w1a, 2026-09-25).
//
// ONE ITEM PER GESTURE, with artist sub-rows. The gesture is the walkthrough
// step that fixes it (capture-panel/walkthrough.js: `step.platform` +
// `step.id`); its text here is the same instruction, shortened.
//
// RANK (tiers, then within a tier the earliest deadline, then the oldest data):
//   1 closing_window    a For-Artists data window closes within 7 days
//                       (Spotify keeps 28 days of daily figures: capture by
//                       data-through + 29 days to keep them continuous);
//   2 required_missing  a REQUIRED kind is stale (Apple age & gender once older
//                       than 14 days, G-APPLE; 1.9 C Task 10: Spotify countries
//                       and cities, and the Pandora map, once 28 days old);
//   3 overdue           a hand capture, or a kind a screen reads, is older than
//                       the platform's own cadence (collector-status
//                       handCadence: the median gap of its own capture days).
//                       A capture is overdue by collector-status isOverdue,
//                       the same rule its grade reads ("Incomplete · overdue"
//                       / Missing), never a second definition;
//   4 pitching          pitching check-ins (Daily Playlists, SubmitHub, Groover).
// Each item carries a one-line reason, what it unlocks (screen › section) and,
// when a window closes, its deadline date.
//
// NO INVENTED CHORES. Only services the artist has a history with appear (no
// "never captured" rows); a role no screen reads is never queued.
//
// GROOVER OWNERSHIP. Every Groover pitch filed under Delia Marsh is for "End of
// Beginning", a Elias Thorne release she does not have. collector-status sets
// the misfiled service aside (no grade, count or map row for Delia), and the
// queue does not turn it into a chore for either artist; it raises a flag instead
// ("The Jul 13 Groover capture was of Elias Thorne's song … filed under Delia
// Marsh · Reassign…"). Once reassigned, Elias has Groover history and the
// check-in appears on its own.
//
// G-CAP (checked at load, read-only). electron/capture/contract.js registers
// Spotify for Artists and Groover, but it defines NO capture roles: the Spotify
// song-page roles (song-geo, song-stats, song-playlists) live only in
// capture/shapers/spotify.js. The Spotify song-pages item is therefore left
// out, and `gates.gcap` says so. It appears automatically if the contract ever
// lists those roles for Spotify. Groover is in the contract (read-only
// pitching), so Groover items are allowed.
//
// Read-only; no IPC (unit 1.9 wires `collection:queue`). No Run-all.

const cs = require('./collector-status.js');

const { addDays, dayDiff, fmtDay, fmtWeekdayDay, ageWords, kindList, _dbOrDefault } = cs;

let CONTRACT = null;
try { CONTRACT = require('../../../../capture/contract.js'); } catch (_) { CONTRACT = null; }

/** Spotify for Artists keeps this many days of daily figures (renderer CAPTURE_WINDOWS.spotify.days). */
const CAPTURE_WINDOWS = Object.freeze({
  spotify: Object.freeze({ days: 28, what: 'daily figures' }),
});
/** A window that closes within this many days is tier 1 (AUDIT-PLAN: "7 days or fewer left"). */
const CLOSING_SOON_DAYS = 7;

const TIER_ORDER = Object.freeze(['closing_window', 'required_missing', 'overdue', 'pitching']);

const SONG_PAGE_ROLES = Object.freeze(['song-geo', 'song-stats', 'song-playlists']);

// Role → gesture, walkthrough step and what it unlocks. Only roles with a
// reader on screen are listed; anything else is never queued.
const GESTURES = Object.freeze({
  'apple:demographics': {
    service: 'apple',
    kinds: ['age', 'gender'],
    gesture: 'Pick every Gender value and every Age band in Apple Music Trends',
    where: 'Apple Music for Artists › Trends',
    step: { platform: 'apple', id: 'demographics' },
    unlocks: [{ screen: 'Audience', section: 'Who', what: 'Apple age & gender' }],
  },
  'apple:song-geo': {
    service: 'apple',
    kinds: ['song-geo'],
    gesture: 'Open each song in Apple Music (range on Lifetime)',
    where: 'Apple Music for Artists › Your Music › a song',
    step: { platform: 'apple', id: 'song-page' },
    unlocks: [{ screen: 'Music', section: 'Release › Who and where', what: 'where each song is played on Apple Music' }],
  },
  'pandora:track-sources': {
    service: 'pandora',
    kinds: ['track-sources'],
    gesture: 'Open each track from Catalog in Pandora AMP',
    where: 'Pandora AMP › Catalog › a track',
    step: { platform: 'pandora', id: 'track-page' },
    unlocks: [{ screen: 'Music', section: 'Release › Who and where', what: 'how listeners found each song on Pandora' }],
  },
  // 1.9 C Task 10: the slow parts' steps, queued once their kinds are due.
  'spotify:location': {
    service: 'spotify',
    kinds: ['country', 'city'],
    gesture: 'Open Audience › Location in Spotify for Artists',
    where: 'Spotify for Artists › Audience › Location',
    step: { platform: 'spotify', id: 'location' },
    unlocks: [{ screen: 'Audience', section: 'Where', what: 'Spotify countries & cities' }],
  },
  'pandora:map': {
    service: 'pandora',
    kinds: ['country'],
    gesture: 'Scroll Pandora AMP Insights down to the Audience Map',
    where: 'Pandora AMP › Insights › Audience Map',
    step: { platform: 'pandora', id: 'map' },
    unlocks: [{ screen: 'Audience', section: 'Where', what: 'the Pandora listener map by area' }],
  },
  'spotify:song-pages': {
    service: 'spotify',
    kinds: ['song-geo'],
    gesture: "Open each song's Stats, Location and Playlists tabs in Spotify for Artists",
    where: 'Spotify for Artists › Music › a song',
    step: { platform: 'spotify', id: 'song-pages' },
    unlocks: [{ screen: 'Music', section: 'Release › Who and where', what: 'where each song is played on Spotify' }],
  },
});

// Tier 2: the gesture that brings each service's required kinds, and the age
// (days) at which they are required.
const REQUIRED_GESTURE = Object.freeze({
  apple: 'apple:demographics',
  spotify: 'spotify:location',
  pandora: 'pandora:map',
});

const ACCOUNT_CAPTURE = Object.freeze({
  spotify: { gesture: 'Walk the Spotify for Artists capture', where: 'Spotify for Artists', step: { platform: 'spotify', id: null } },
  apple: { gesture: 'Walk the Apple Music for Artists capture', where: 'Apple Music for Artists', step: { platform: 'apple', id: null } },
  amazon: { gesture: 'Walk the Amazon Music for Artists capture', where: 'Amazon Music for Artists', step: { platform: 'amazon', id: null } },
  pandora: { gesture: 'Walk the Pandora AMP capture', where: 'Pandora AMP', step: { platform: 'pandora', id: null } },
});
const ACCOUNT_UNLOCKS = Object.freeze([
  { screen: 'Audience', section: 'Listeners', what: 'listener and follower figures' },
  { screen: 'Music', section: 'Catalog', what: 'song streams' },
]);

const PITCHING = Object.freeze({
  dailyplaylists: { gesture: 'Open the Daily Playlists dashboard and wait for it to load', where: 'Daily Playlists › Dashboard', step: { platform: 'dailyplaylists', id: 'dashboard' }, what: 'pitch statuses' },
  submithub: { gesture: 'Open My Songs › Songs in SubmitHub', where: 'SubmitHub › My Songs', step: { platform: 'submithub', id: 'songs' }, what: 'curator responses' },
  groover: { gesture: 'Open the Groover Band dashboard, then scroll All Responses', where: 'Groover › Band dashboard', step: { platform: 'groover', id: 'dashboard' }, what: 'curator responses' },
});
const PITCHING_UNLOCKS = (what) => [{ screen: 'Music', section: 'Pitching', what }];

// ── gates ───────────────────────────────────────────────────────────────────

/**
 * gcapCheck(contract) → { songPages: { included, reason }, groover: { included, reason } }
 * Reads the capture contract's exports only.
 */
function gcapCheck(contract = CONTRACT) {
  const platforms = contract && contract.PLATFORMS ? contract.PLATFORMS : null;
  const sp = platforms ? platforms.spotify : null;
  const roles = sp && Array.isArray(sp.roles) ? sp.roles : null;
  const songPages = !!(roles && SONG_PAGE_ROLES.every((r) => roles.includes(r)));
  const gr = platforms ? platforms.groover : null;
  return {
    songPages: {
      included: songPages,
      reason: songPages
        ? 'capture/contract.js lists the Spotify song-page roles.'
        : (sp
          ? 'capture/contract.js registers Spotify for Artists but lists no capture roles; the song-page roles (song-geo, song-stats, song-playlists) are defined only in capture/shapers/spotify.js, so the item is left out.'
          : 'capture/contract.js does not register Spotify for Artists, so the item is left out.'),
    },
    groover: {
      included: !!gr,
      reason: gr
        ? `capture/contract.js registers Groover (${gr.kind || 'pitching'}, ${gr.readOnly ? 'read-only' : 'writable'}).`
        : 'capture/contract.js does not register Groover, so Groover items are left out.',
    },
  };
}

/** Pitch ownership lives in collector-status (the artist's connections leave a misfiled service out). */
const pitchOwnership = cs.pitchOwnership;

// ── items ───────────────────────────────────────────────────────────────────

function _subRowKind(conn, group, now) {
  // R89 (M-1): a slow part's kind left out of a capture was not due then, so
  // it is never counted as skipped.
  const slow = conn.required && conn.required.gate === 'slow-part' ? conn.required.kinds : [];
  const skipped = group.kinds.map((k) => (!slow.includes(k) && conn.kindSkip && conn.kindSkip[k] ? conn.kindSkip[k].consecutive : 0));
  const n = Math.max(...skipped, 0);
  let status = `Last saved ${fmtDay(group.date, now)}`;
  if (n > 0) status += ` · skipped on the last ${n} ${n === 1 ? 'capture' : 'captures'}`;
  else status += ` · ${ageWords(group.ageDays)}`;
  return { lastSaved: group.date, ageDays: group.ageDays, skippedOnLast: n, status };
}

function _pushSub(items, key, base, sub) {
  if (!items.has(key)) items.set(key, { ...base, artists: [] });
  items.get(key).artists.push(sub);
}

/**
 * buildCaptureQueue({ now, artists: [{ accountId, name, connections }], flags, gates })
 * Pure over collector-status connections.
 */
function buildCaptureQueue({ now, artists = [], flags = [], gates = null } = {}) {
  const gc = gates || gcapCheck();
  const items = new Map();
  const windows = [];
  const upToDate = [];
  let nextDue = null;
  const misfiled = new Set(flags.filter((f) => f.code === 'pitch_misfiled').map((f) => `${f.accountId}:${f.service}`));

  for (const a of artists) {
    const who = { accountId: a.accountId, name: a.name };
    for (const c of a.connections) {
      if (c.lane !== 'team') continue;
      const svc = c.platformKey;

      // tier 1 / status line: data windows
      const win = CAPTURE_WINDOWS[svc];
      if (win && c.dataThrough) {
        const deadline = addDays(c.dataThrough, win.days + 1);
        const daysLeft = dayDiff(now, deadline);
        windows.push({ ...who, service: svc, dataThrough: c.dataThrough, deadline, daysLeft, what: win.what });
        if (daysLeft !== null && daysLeft <= CLOSING_SOON_DAYS) {
          const ac = ACCOUNT_CAPTURE[svc];
          _pushSub(items, `window:${svc}`, {
            key: `window:${svc}`,
            tier: 'closing_window',
            service: c.service,
            gesture: ac.gesture,
            where: ac.where,
            step: ac.step,
            unlocks: ACCOUNT_UNLOCKS,
            reasonCode: 'closing_window',
            deadline,
          }, { ...who, deadline, daysLeft, lastSaved: c.dataThrough, status: `Data through ${fmtDay(c.dataThrough, now)} · capture by ${fmtWeekdayDay(deadline, now)}` });
        }
      }

      // tier 2: required kinds
      if (c.required && c.required.stale && c.required.stale.length && REQUIRED_GESTURE[svc]) {
        const gk = REQUIRED_GESTURE[svc];
        const g = GESTURES[gk];
        for (const group of c.required.stale) {
          _pushSub(items, gk, {
            key: gk, tier: 'required_missing', service: c.service, gesture: g.gesture, where: g.where, step: g.step, unlocks: g.unlocks, reasonCode: 'required_kind', kinds: g.kinds, deadline: null,
          }, { ...who, ..._subRowKind(c, group, now) });
        }
      }

      // tier 3: recommended kinds a screen reads
      if (c.recommended && c.recommended.stale) {
        for (const group of c.recommended.stale) {
          for (const kind of group.kinds) {
            const gk = `${svc}:${kind}`;
            const g = GESTURES[gk];
            if (!g) continue;
            _pushSub(items, gk, {
              key: gk, tier: 'overdue', service: c.service, gesture: g.gesture, where: g.where, step: g.step, unlocks: g.unlocks, reasonCode: 'kind_overdue', kinds: g.kinds, deadline: null,
            }, { ...who, ..._subRowKind(c, { ...group, kinds: [kind] }, now) });
          }
        }
      }

      // tier 3: whole For-Artists capture overdue; else it is up to date.
      // "Overdue" is collector-status isOverdue — the SAME rule that grades
      // the connection "Incomplete · overdue" (or Missing past three
      // intervals), so a queued capture is never graded "Current".
      if (!c.pitching && ACCOUNT_CAPTURE[svc]) {
        if (cs.isOverdue(c)) {
          const ac = ACCOUNT_CAPTURE[svc];
          _pushSub(items, `account:${svc}`, {
            key: `account:${svc}`, tier: 'overdue', service: c.service, gesture: ac.gesture, where: ac.where, step: ac.step, unlocks: ACCOUNT_UNLOCKS, reasonCode: 'capture_overdue', deadline: null,
          }, { ...who, lastSaved: c.lastCollected ? c.lastCollected.day : null, ageDays: c.ageDays, expectedWords: c.expectedWords, status: `Last captured ${fmtDay(c.lastCollected.day, now)} · ${ageWords(c.ageDays)}; you aim for ${c.expectedWords}` });
        } else if (c.lastCollected) {
          upToDate.push({ ...who, service: svc, label: c.service, lastCaptured: c.lastCollected.day });
          const due = addDays(c.lastCollected.day, c.expectedDays);
          if (!nextDue || due < nextDue) nextDue = due;
        }
      }

      // tier 4: pitching check-ins
      if (c.pitching && PITCHING[svc] && cs.isOverdue(c)) {
        if (misfiled.has(`${a.accountId}:${svc}`)) continue; // the flag replaces the chore
        if (svc === 'groover' && !gc.groover.included) continue;
        const p = PITCHING[svc];
        _pushSub(items, `pitching:${svc}`, {
          key: `pitching:${svc}`, tier: 'pitching', service: c.service, gesture: p.gesture, where: p.where, step: p.step, unlocks: PITCHING_UNLOCKS(p.what), reasonCode: 'pitching_checkin', deadline: null,
        }, { ...who, lastSaved: c.lastCollected ? c.lastCollected.day : null, ageDays: c.ageDays, status: `Last captured ${fmtDay(c.lastCollected.day, now)} · ${ageWords(c.ageDays)}` });
      }
    }
  }

  // G-CAP: the Spotify song-pages item only when the contract lists its roles.
  // (Nothing to add today; kept as an explicit branch so the gate is visible.)
  if (gc.songPages.included) {
    for (const a of artists) {
      const sp = a.connections.find((c) => c.lane === 'team' && c.platformKey === 'spotify');
      if (!sp) continue;
      const g = GESTURES['spotify:song-pages'];
      const skipped = sp.lastCapture && sp.lastCapture.skipped.some((s) => SONG_PAGE_ROLES.includes(s));
      if (!skipped) continue;
      _pushSub(items, 'spotify:song-pages', {
        key: 'spotify:song-pages', tier: 'overdue', service: sp.service, gesture: g.gesture, where: g.where, step: g.step, unlocks: g.unlocks, reasonCode: 'kind_overdue', kinds: g.kinds, deadline: null,
      }, { accountId: a.accountId, name: a.name, lastSaved: null, status: `Skipped on the ${fmtDay(sp.lastCapture.day, now)} capture` });
    }
  }

  // reasons, ordering
  const list = Array.from(items.values()).map((it) => {
    it.artists.sort((x, y) => String(x.lastSaved || '').localeCompare(String(y.lastSaved || '')) || x.name.localeCompare(y.name));
    const oldest = it.artists[0];
    let reason;
    if (it.tier === 'closing_window') {
      const d = it.artists.map((s) => s.deadline).sort()[0];
      reason = `Spotify's daily figures run out: capture by ${fmtWeekdayDay(d, now)} to keep them continuous.`;
      it.deadline = d;
    } else if (it.tier === 'required_missing') {
      // G-APPLE: required once older than 14 days; a slow part once it is
      // 28 days old (1.9 C Task 10). Each artist's own date is named.
      const dated = it.artists.map((s) => `${fmtDay(s.lastSaved, now)} (${s.name})`);
      const list = dated.length <= 1 ? dated.join('') : `${dated.slice(0, -1).join(', ')} and ${dated[dated.length - 1]}`;
      const days = it.key === 'apple:demographics' ? 14 : cs.CONSTANTS.SLOW_PART_EVERY_DAYS;
      // R89 (M-2): the Pandora map is named as the person knows it.
      reason = it.key === 'pandora:map'
        ? `${it.service} listener map by area is needed once it is ${days} days old; the newest is from ${list}.`
        : `${it.service} ${kindList(it.kinds)} are needed once they are ${days} days old; the newest are from ${list}.`;
    } else if (it.reasonCode === 'kind_overdue') {
      reason = `${kindList(it.kinds)} not refreshed since ${fmtDay(oldest.lastSaved, now)}.`;
      reason = reason.charAt(0).toUpperCase() + reason.slice(1);
    } else if (it.reasonCode === 'capture_overdue') {
      reason = `Not captured since ${fmtDay(oldest.lastSaved, now)}; you aim for ${oldest.expectedWords || 'weekly'}.`;
    } else {
      const what = it.unlocks[0] && it.unlocks[0].what ? it.unlocks[0].what : 'statuses';
      reason = `${what.charAt(0).toUpperCase()}${what.slice(1)} can be no newer than the last capture (${fmtDay(oldest.lastSaved, now)}).`;
    }
    return { ...it, reason };
  });
  list.sort((x, y) => TIER_ORDER.indexOf(x.tier) - TIER_ORDER.indexOf(y.tier)
    || String(x.deadline || '9999').localeCompare(String(y.deadline || '9999'))
    || String(x.artists[0].lastSaved || '').localeCompare(String(y.artists[0].lastSaved || '')));
  list.forEach((it, i) => { it.rank = i + 1; });

  // status line: the nearest window when nothing closes this week
  let statusLine;
  const closing = windows.filter((w) => w.daysLeft !== null && w.daysLeft <= CLOSING_SOON_DAYS);
  const nearest = windows.slice().sort((x, y) => String(x.deadline).localeCompare(String(y.deadline)))[0] || null;
  if (closing.length) {
    statusLine = `A data window closes this week · ${closing.map((w) => `${w.name}: capture Spotify by ${fmtWeekdayDay(w.deadline, now)}`).join(' · ')}`;
  } else if (nearest) {
    // One unnamed clause only when every artist in view shares the window.
    const same = windows.length === artists.length
      && windows.every((w) => w.deadline === nearest.deadline && w.dataThrough === nearest.dataThrough);
    statusLine = same
      ? `No data window closes this week · Spotify: capture by ${fmtWeekdayDay(nearest.deadline, now)} to keep daily figures continuous (data through ${fmtDay(nearest.dataThrough, now)})`
      : `No data window closes this week · Spotify (${nearest.name}): capture by ${fmtWeekdayDay(nearest.deadline, now)} to keep daily figures continuous (data through ${fmtDay(nearest.dataThrough, now)})`;
  } else {
    statusLine = 'No data window closes this week';
  }

  // the fold: account figures up to date
  const svcNames = Array.from(new Set(upToDate.map((u) => u.label)));
  const shortName = (s) => s.replace(/ Music$/, '').replace(/ AMP$/, '');
  const foldNames = svcNames.map(shortName);
  const foldList = foldNames.length <= 1 ? foldNames.join('') : `${foldNames.slice(0, -1).join(', ')} and ${foldNames[foldNames.length - 1]}`;
  const fold = upToDate.length ? {
    services: svcNames,
    rows: upToDate,
    nextDue,
    line: `Account figures up to date for ${foldList} · next due ${fmtWeekdayDay(nextDue, now)}`,
  } : null;

  const empty = list.length === 0;
  return {
    now,
    items: list,
    empty,
    emptyLine: empty ? `Nothing to capture this week.${nextDue ? ` Next due ${fmtWeekdayDay(nextDue, now)}.` : ''}` : null,
    status: { line: statusLine, windows, closingThisWeek: closing.length > 0 },
    upToDate: fold,
    flags,
    gates: { gcap: gc },
  };
}

/** Capture sessions: distinct Central days with a hand capture, per artist, in the last `days`. */
function captureSessions(connections, now, days = 7) {
  const set = new Set();
  for (const c of connections) {
    if (c.lane !== 'team' || !Array.isArray(c.captureDays)) continue;
    for (const d of c.captureDays) if (dayDiff(d, now) <= days && dayDiff(d, now) >= 0) set.add(d);
  }
  return Array.from(set).sort();
}

/**
 * loadCaptureQueue({ db, now, accountId, appleDemographicsRequired, flags, status })
 *
 * `status` (perf U1): a loadCollectorStatus() result the caller already built
 * for the SAME db, now, accountId and settings, with these `flags` (pass both
 * or neither). The weekly brief reads status once and hands it in instead of
 * building it twice per click. Without it the status is built here as before.
 */
function loadCaptureQueue(opts = {}) {
  const db = _dbOrDefault(opts.db);
  if (!db) return buildCaptureQueue({ now: null });
  // Pitch ownership (Groover is the known case; the check runs for every
  // pitching service). The same flags set the misfiled service aside in
  // collector-status, so no chore can come from it.
  const clock = cs.resolveNow(db, opts.now);
  const given = Array.isArray(opts.flags) && opts.status && typeof opts.status === 'object'
    && Array.isArray(opts.status.artists);
  const flags = given ? opts.flags : cs.misfiledPitchFlags(db, { now: clock.now, accountId: opts.accountId || null });
  const status = given ? opts.status : cs.loadCollectorStatus({ ...opts, db, flags });
  const now = status.now;
  const gc = gcapCheck();
  const q = buildCaptureQueue({ now, artists: status.artists, flags, gates: gc });
  return {
    ...q,
    nowBasis: status.nowBasis,
    captureSessions: status.artists.map((a) => ({ accountId: a.accountId, name: a.name, days: captureSessions(a.connections, now) })),
  };
}

module.exports = {
  loadCaptureQueue,
  buildCaptureQueue,
  gcapCheck,
  pitchOwnership,
  captureSessions,
  CONSTANTS: Object.freeze({ CAPTURE_WINDOWS, CLOSING_SOON_DAYS, TIER_ORDER, GESTURES, SONG_PAGE_ROLES }),
};
