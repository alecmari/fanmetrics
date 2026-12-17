'use strict';

/**
 * gate-parity.js — the run list and the record shape of the gate-parity check
 * in tests/r19-c-save-parts.test.js (1.9 Plan C, Task 3, R44 item 2).
 *
 * A site's "answers" are its recorded fixtures (replayFixtures, in order) and,
 * after them, the page reads in DOM_INPUTS (the sites whose data comes from
 * page reads). A run is a subset of the answers, written as the sorted list of
 * their indexes ('' for none). Every subset when there are at most
 * EXHAUSTIVE_MAX answers; otherwise none, all, each one alone, all but each
 * one, and RANDOM_SUBSETS seeded random subsets (each answer in with odds of
 * one half).
 *
 * record(status, payload) is what is compared between this code and the
 * 1.8.3 code (eb49c067); tests/fixtures/r19-baseline/gate-parity-eb49c067.json
 * holds the records eb49c067 gave for the same runs. Pure: no Electron, no
 * database, no clock.
 */

const crypto = require('crypto');

const EXHAUSTIVE_MAX = 10;
const RANDOM_SUBSETS = 100;

// Page reads, CONSTRUCTED from the shapes the shapers take (no page read is
// recorded). SubmitHub's are the ones its shaper tests use; Daily Playlists'
// are one of each kind of read it handles.
const DOM_INPUTS = Object.freeze({
  submithub: [
    {
      route: 'submissions',
      accountName: 'synthetic-login',
      songs: [{ artist: 'Sample Artist B', title: 'Synthetic Song 1', slug: 'synthetic-song-1', recipients: 30, responses: 12, approved: 5, shared: 3 }],
    },
    {
      route: 'activity',
      songCtx: { slug: 'synthetic-song-1', artistName: 'Sample Artist B', trackTitle: 'Synthetic Song 1' },
      responses: [{ curatorName: 'Synthetic Curator 1', curatorType: 'Spotify playlist', credits: 2, date: '2026-08-01', rawStatus: 'Declined', feedback: 'dom feedback', playlistName: null, playlistUrl: null, playlistSaves: null }],
    },
  ],
  dailyplaylists: [
    { artistName: 'Sample Artist A', hydrated: true, cardCount: 2, expandedCount: 1 },
    { headerStats: { songs: 2, submissions: 3, approved: 1, pending: 1 } },
    { cardStats: [{ trackTitle: 'Synthetic Song 1', submissions: 3, approved: 1, pending: 1 }] },
    { rows: [{ trackTitle: 'Synthetic Song 1', playlistUrl: 'https://open.spotify.com/playlist/synthetic1', playlistName: 'Synthetic List', cells: ['', 'Synthetic Song 1', 'Synthetic List', 'Synthetic Curator', '50', '1200', '01/08/2026', 'Accepted'] }] },
    { rows: [{ trackTitle: 'Synthetic Song 2', playlistName: 'Synthetic List 2', curatorName: 'Curator 2', rawDate: '02/08/2026', rawStatus: 'Pending', playlistTrackCount: 10, playlistSaves: 5 }] },
  ],
});

/** A small seeded generator (mulberry32), seeded from the site's name. */
function seeded(name) {
  let a = 0;
  for (const ch of String(name)) a = (Math.imul(a, 31) + ch.charCodeAt(0)) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The runs of one site, as keys ('' for none, else '0,3,7').
 * @param {number} n  how many answers the site has
 * @param {string} platform  seeds the random subsets
 * @returns {string[]}
 */
function subsetKeys(n, platform) {
  const all = [...Array(n).keys()];
  const keys = [];
  const seen = new Set();
  const add = (list) => {
    const key = [...list].sort((x, y) => x - y).join(',');
    if (!seen.has(key)) { seen.add(key); keys.push(key); }
  };
  if (n <= EXHAUSTIVE_MAX) {
    for (let mask = 0; mask < (1 << n); mask += 1) add(all.filter((i) => mask & (1 << i)));
    return keys;
  }
  add([]);
  add(all);
  for (const i of all) add([i]);
  for (const i of all) add(all.filter((j) => j !== i));
  const rand = seeded(platform);
  for (let k = 0; k < RANDOM_SUBSETS; k += 1) add(all.filter(() => rand() < 0.5));
  return keys;
}

const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value === undefined ? null : value)).digest('hex').slice(0, 16);

const STATE_LETTER = Object.freeze({
  got: 'g', some: 's', 'not-yet': 'n', 'not-offered': 'o', waiting: 'w', 'site-changed': 'x',
});

/**
 * What one run is compared on:
 *   c  canImport (the Save gate)
 *   p  a digest of the payload without its run-quality record (null: none)
 *   s  the stored record's part states, one letter per part, in step order
 *   q  a digest of the stored record
 */
function record(status, payload) {
  let p = null;
  let quality = null;
  if (payload) {
    const { quality: q, ...rest } = payload;
    p = digest(rest);
    quality = q === undefined ? null : q;
  }
  const s = quality && Array.isArray(quality.parts)
    ? quality.parts.map((part) => STATE_LETTER[part.state] || '?').join('')
    : null;
  return { c: !!status.canImport, p, s, q: quality ? digest(quality) : null };
}

module.exports = {
  EXHAUSTIVE_MAX, RANDOM_SUBSETS, DOM_INPUTS, STATE_LETTER, subsetKeys, record, digest,
};
