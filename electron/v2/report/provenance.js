'use strict';

// "WHERE THESE NUMBERS COME FROM" — the report cover's provenance table.
// 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7 cover sheet).
//
// One row per service: Source · Data through · Captured · How.
//   Data through  ALWAYS a date ("Sep 19 (about 2 days behind)") or "unknown",
//                 from the capture clock's per-service dates (capture-clock.js).
//   Captured      the newest capture instant's day, from connection_freshness.
//   How           FROM STORED PROVENANCE, never guessed: connection_freshness.
//                 source_origin (the spec's "mode") read into words —
//                   scrape   → "automatic, signed-in browser"
//                   api      → "official API"
//                   passive  → "captured by the team"
//                   imported → "imported file"
//                 plus the named device that produced the capture (sync_peers.
//                 device_label, ".local" dropped) — never "this Mac".
// A service with no freshness row prints "not recorded" for How and Captured;
// nothing is inferred from the platform name.

const W = require('../read-models/presentation/usual-words');
// numbers-17: one registry decides which keys are the same counter
// (apple ≡ applemusic; youtube ≠ youtubemusic).
const { baseStreamingPlatform, streamingPlatformLabel } = require('../read-models/presentation/platform-registry');

/**
 * The name a stream figure prints under. The catalog read models fold the
 * imported `youtube` readings and the API `youtubemusic` readings into ONE
 * counter keyed `youtube` (discography-read-model METRIC_PLATFORM_ALIASES), so
 * a streams figure under that key IS YouTube Music; the registry's bare
 * "YouTube" would relabel the same number the menu bar calls YouTube Music.
 */
function streamServiceLabel(key) {
  const k = String(key || '').toLowerCase();
  return k === 'youtube' ? 'YouTube Music' : streamingPlatformLabel(k);
}

const HOW_WORDS = Object.freeze({
  scrape: 'automatic, signed-in browser',
  api: 'official API',
  passive: 'captured by the team',
  imported: 'imported file',
});

function _day(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}

function _base(pk) {
  return baseStreamingPlatform(pk);
}

function deviceName(label) {
  const s = String(label || '').trim().replace(/\.local$/i, '');
  return s || null;
}

/**
 * loadCoverProvenance(db, accountId, sourcesThrough, refDay) → rows[]
 *   [{ platformKey, label, lifetime, lifetimeText, throughDay, throughText, behindDays, capturedDay,
 *      capturedText, how, device, howText }]
 * `sourcesThrough` is compose's capture clock list ({ platformKey, label,
 * through, behindDays }), which fixes the row set and order.
 */
function loadCoverProvenance(db, accountId, sourcesThrough, refDay) {
  const list = Array.isArray(sourcesThrough) ? sourcesThrough : [];
  if (!list.length) return [];
  const ry = refDay ? Number(String(refDay).slice(0, 4)) : null;
  let fresh = [];
  let peers = new Map();
  if (db && accountId) {
    try {
      fresh = db.prepare(`SELECT platform_key, base_platform, peer_id, last_captured_synced_at AS at, source_origin AS origin
        FROM connection_freshness WHERE account_id = ?`).all(accountId);
    } catch (_) { fresh = []; }
    try {
      peers = new Map(db.prepare('SELECT peer_id, device_label FROM sync_peers').all().map((r) => [r.peer_id, r.device_label]));
    } catch (_) { peers = new Map(); }
  }
  // Newest freshness row per base service.
  const byBase = new Map();
  for (const f of fresh) {
    const k = _base(f.base_platform || f.platform_key);
    const cur = byBase.get(k);
    if (!cur || String(f.at) > String(cur.at)) byBase.set(k, f);
  }
  return list.map((s) => {
    const k = _base(s.platformKey);
    const f = byBase.get(k) || null;
    const throughDay = _day(s.through);
    const behind = Number.isInteger(s.behindDays) ? s.behindDays : null;
    const throughText = throughDay
      ? W.wDay(throughDay, ry) + (behind && behind > 0 ? ` (about ${behind} ${behind === 1 ? 'day' : 'days'} behind)` : '')
      : 'unknown';
    // The newest capture we know of: the freshness heartbeat, or a later
    // capture the clock saw (a heartbeat can lag a capture made elsewhere);
    // never a date later than a real capture.
    const fDay = f ? _day(f.at) : null;
    const capturedDay = [fDay, throughDay].filter(Boolean).sort().pop() || null;
    const how = f ? (HOW_WORDS[f.origin] || null) : null;
    const device = f ? deviceName(peers.get(f.peer_id)) : null;
    // Optional cumulative lifetime for a streaming service (the capture clock
    // does not carry one; a caller that has it passes `lifetime`): printed
    // with its own data-through day, never without one.
    const life = Number.isFinite(s.lifetime) ? s.lifetime : null;
    return {
      platformKey: s.platformKey,
      label: s.label,
      lifetime: life,
      lifetimeText: life != null ? W.wCount(life) + ' streams' + (throughDay ? ', through ' + W.wDay(throughDay, ry) : '') : null,
      throughDay,
      throughText,
      behindDays: behind,
      capturedDay,
      capturedText: capturedDay ? W.wDay(capturedDay, ry) : 'not recorded',
      how,
      device,
      howText: how ? how + (device ? ' on ' + device : '') : 'not recorded',
    };
  });
}

module.exports = { streamServiceLabel, loadCoverProvenance, HOW_WORDS, deviceName };
