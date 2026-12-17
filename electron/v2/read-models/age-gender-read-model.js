'use strict';

// read-models/age-gender-read-model.js — Z2, age by gender (1.9 Plan F,
// task 10).
//
//   loadAgeGender(db, { accountId })
//     → { available, platforms: [{ platformKey, period, capturedAt, bands, total, sourceFacts }] }
//
// audience_age_gender (migration 061) holds the listener counts per age band
// and gender a capture already carried (only Spotify writes it today). Each
// entry is the newest capture per (platform_key, period). bands[] is
// { ageBand, cells: { female, male, non_binary, unknown } }; a cell is
// { listeners, share } or null when that cell was not stored (never 0).
// share = listeners / total, where total is the sum of that one capture's
// stored cells: shares are never computed across platforms or captures.
// Bands sort by their first number; a band with no number sorts last.
// Read-only. Returns no colour.

const { sourceFactsForAudienceWindow, peerLabels } = require('./presentation/source-facts');
const { streamingPlatformOrder } = require('./presentation/platform-registry');

const GENDERS = Object.freeze(['female', 'male', 'non_binary', 'unknown']);

function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}
function _num(v) { return v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v); }
function _day(v) { return v == null ? null : String(v).slice(0, 10); }

// [first number, under-first] — '<18' sorts before '18-22'; no number is last.
function _bandKey(band) {
  const s = String(band == null ? '' : band);
  const m = /\d+/.exec(s);
  if (!m) return [Infinity, 1];
  return [Number(m[0]), /^\s*(<|under\b)/i.test(s) ? 0 : 1];
}
function _bandCmp(a, b) {
  const x = _bandKey(a);
  const y = _bandKey(b);
  return (x[0] === y[0] ? 0 : (x[0] < y[0] ? -1 : 1)) || x[1] - y[1] || String(a).localeCompare(String(b));
}

function loadAgeGender(db, { accountId } = {}) {
  const none = { available: false, platforms: [] };
  if (!db || typeof accountId !== 'string' || !accountId || !_hasTable(db, 'audience_age_gender')) return none;
  // The newest capture day per (platform_key, period), and only its rows.
  const rows = db.prepare(`
    SELECT a.platform_key, a.captured_at, a.period, a.age_band, a.gender, a.listeners, a.source_origin, a.payload_json
      FROM audience_age_gender a
      JOIN (SELECT platform_key, period, MAX(captured_at) AS newest
              FROM audience_age_gender WHERE account_id = ?
             GROUP BY platform_key, period) n
        ON n.platform_key = a.platform_key AND n.period = a.period AND n.newest = a.captured_at
     WHERE a.account_id = ?
     ORDER BY a.platform_key, a.period, a.age_band, a.gender`).all(accountId, accountId);
  if (!rows.length) return none;
  const peerLabel = peerLabels(db);

  const groups = new Map();
  for (const r of rows) {
    const k = `${r.platform_key}\u0000${r.period}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }

  const platforms = [];
  for (const list of groups.values()) {
    const first = list[0];
    const byBand = new Map();
    let total = 0;
    for (const r of list) {
      const n = _num(r.listeners);
      if (n == null || !GENDERS.includes(r.gender)) continue;
      if (!byBand.has(r.age_band)) byBand.set(r.age_band, new Map());
      byBand.get(r.age_band).set(r.gender, n);
      total += n;
    }
    const bands = [...byBand.keys()].sort(_bandCmp).map((ageBand) => {
      const stored = byBand.get(ageBand);
      const cells = {};
      for (const g of GENDERS) {
        cells[g] = stored.has(g) ? { listeners: stored.get(g), share: total > 0 ? stored.get(g) / total : null } : null;
      }
      return { ageBand, cells };
    });
    platforms.push({
      platformKey: first.platform_key,
      period: first.period,
      capturedAt: _day(first.captured_at),
      bands,
      total: bands.length ? total : null,
      sourceFacts: sourceFactsForAudienceWindow(first, { peerLabel }),
    });
  }
  platforms.sort((a, b) => streamingPlatformOrder(a.platformKey) - streamingPlatformOrder(b.platformKey)
    || a.platformKey.localeCompare(b.platformKey) || String(a.period).localeCompare(String(b.period)));
  return { available: true, platforms };
}

module.exports = { loadAgeGender, GENDERS };
