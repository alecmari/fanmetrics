'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// PART-NEEDS — the parts of a capture run that need another part of the same
// run (1.9 Plan C, Task 3 / C2).
//
// A part needs another when its rows do not land until that other part is
// read in the same run, WHATEVER the account's database already holds. The
// run cannot see the database, and the import looks a song up among the
// releases the account already has as well as in the run (Spotify:
// capture-extras byTrackId and the title index; Apple: resolveAdam). So a part
// whose rows only need its songs to be saved somewhere is NOT listed: on an
// account that already has its songs, its rows land without the other part.
//
// Every entry is proven in tests/r19-c-save-parts.test.js, on a fresh
// database and on databases that already hold an earlier day's run of the
// site: a run that has the part but not its need writes exactly the rows the
// same run without the part writes, in every table, and with the need in the
// run the part does add rows. The same test searches every ordered pair of
// each site's recorded parts and finds exactly these entries. Nothing is
// listed on a reading of the code.
//
//   PART_NEEDS[platform][role] -> the roles it needs
//
// What it changes: a part whose need is not in reads 'waiting' in the live
// status (CaptureRun.getStatus().parts), captured or not. The stored record
// (payload.quality) says 'waiting' only for a part that was captured while
// its need was not in; a part not captured is stored 'not-yet'. No reason
// text goes with 'waiting' yet (run-quality.js partReason gives none).
//
// Accepted consequence (R48): Spotify song-geo, song-info and song-stats and
// Apple song-geo are not listed, because they land on an account that already
// has their songs. On an account with none of its songs saved yet, such a
// part saved without catalog-view / details:songs writes no row, yet it is
// stored 'got', exactly as eb49c067 (1.8.3) stored it. That save is only
// possible through the import channel or the team Submit, which do not check
// the required parts, as on 1.8.3. Whether a part's rows landed is known only
// to the import, which this pass does not change.
//
// Save itself is not changed by this file: it follows the 1.8.3 rule (every
// required part observed; CaptureSession._allRequiredSatisfied).
//
// Pure: no Electron, no database, no clock. The observer's CaptureSession,
// the capture run and run-quality.js read it.
// ─────────────────────────────────────────────────────────────────────────────

const ROLE_SATISFIED = 'satisfied';
const ROLE_PARTIAL = 'partial';
const ROLE_BLOCKED = 'blocked';

function deepFreeze(map) {
  for (const site of Object.values(map)) {
    for (const list of Object.values(site)) Object.freeze(list);
    Object.freeze(site);
  }
  return Object.freeze(map);
}

const PART_NEEDS = deepFreeze({
  // The shaper builds the release rows from the catalog of the same run; a
  // track's details and its sources are carried on those rows only.
  pandora: {
    'track-detail': ['catalog'],
    'track-sources': ['catalog'],
  },
  // The shaper attaches a song's playlists to the catalog-view entries of the
  // same run, and to nothing else.
  spotify: {
    'song-playlists': ['catalog-view'],
  },
});

/**
 * The needs of one part. A fresh array; [] for an unknown site or part.
 * @param {string} platform
 * @param {string} role
 * @returns {string[]}
 */
function needsOf(platform, role) {
  const key = String(platform || '').toLowerCase();
  const site = Object.prototype.hasOwnProperty.call(PART_NEEDS, key) ? PART_NEEDS[key] : null;
  return site && Object.prototype.hasOwnProperty.call(site, role) ? [...site[role]] : [];
}

const isBlocked = (item) => !!item && (item.state === ROLE_BLOCKED || !!item.blocked);

/**
 * A part is in when its data is in the run: satisfied or partly read, and not
 * only the "observed but empty" sentinel (an empty list brings nothing to
 * join onto).
 */
function isIn(item) {
  return !!item && !isBlocked(item)
    && (item.state === ROLE_SATISFIED || item.state === ROLE_PARTIAL)
    && item.satisfied !== 'empty';
}

/**
 * The non-blocked parts with a need that is not in, whether or not the part
 * itself has been captured yet.
 *
 * @param {string} platform
 * @param {{role:string, state:string, satisfied?:any, blocked?:any}[]} items
 *   the observer's checklist items (CaptureSession.getState().items)
 * @returns {Set<string>}
 */
function unmetNeeds(platform, items) {
  const list = Array.isArray(items) ? items.filter((i) => i && typeof i.role === 'string') : [];
  const byRole = new Map(list.map((i) => [i.role, i]));
  const waiting = new Set();
  for (const item of list) {
    if (isBlocked(item)) continue;
    if (needsOf(platform, item.role).some((n) => !isIn(byRole.get(n)))) waiting.add(item.role);
  }
  return waiting;
}

/**
 * THE count of parts a Save holds, from parts in the stored record's states
 * ('got', 'some', 'not-yet', 'not-offered', 'site-changed', 'waiting'):
 * `parts` are the parts 'got' or 'some'; `total` the parts the site offers
 * (not 'not-offered'). A part the run did not ask for (notAsked) is left out
 * of both, so the count can never pass the total.
 *
 * Every count of a Save comes from here: the live summary
 * (capture-session.js saveSummary), the observer's saveCount below and the
 * stored record's saved / total (run-quality.js). notAsked is handled here
 * and only here; today no part sets it. A later task that sets it gives each
 * part its notAsked flag (the observer item and the stored part too) and this
 * function leaves it out everywhere at once.
 *
 * @param {{ state: string, notAsked?: boolean }[]} parts
 * @returns {{ parts: number, total: number }}
 */
function countSave(parts) {
  const asked = (Array.isArray(parts) ? parts : []).filter((p) => p && !p.notAsked);
  return {
    parts: asked.filter((p) => p.state === 'got' || p.state === 'some').length,
    total: asked.filter((p) => p.state !== 'not-offered').length,
  };
}

/**
 * The observer's count (getState().saveCount): its checklist items in the
 * stored record's states (blocked is 'not-offered', a need not in is
 * 'waiting', satisfied 'got', partial 'some', else 'not-yet'), counted by
 * countSave.
 *
 * @returns {{ parts: number, total: number }}
 */
function saveCount(platform, items) {
  const list = Array.isArray(items) ? items.filter((i) => i && typeof i.role === 'string') : [];
  const waiting = unmetNeeds(platform, list);
  return countSave(list.map((i) => {
    let state = 'not-yet';
    if (isBlocked(i)) state = 'not-offered';
    else if (waiting.has(i.role)) state = 'waiting';
    else if (i.state === ROLE_SATISFIED) state = 'got';
    else if (i.state === ROLE_PARTIAL) state = 'some';
    return { state, notAsked: !!i.notAsked };
  }));
}

module.exports = {
  PART_NEEDS,
  needsOf,
  unmetNeeds,
  countSave,
  saveCount,
};
