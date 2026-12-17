// adapters/streaming-freshness.js — shared helper for streaming data-age chips.
//
// Computes per-platform freshness (capture age + stale flag) from the sync
// read model's lastSyncedAt timestamps. Used by the dashboard (KPI chips)
// and discography (header freshness line) to surface "how old is this number".
//
// Design rules:
//   - STALE threshold: >8 days wall-clock (weekly-cadence streaming data).
//     The sync read model uses a 7-day RELATIVE anchor (service vs. global
//     max) to suppress false-stale on accounts that haven't imported recently;
//     this helper uses WALL-CLOCK age because the chip is answering a user
//     question ("is this number current?") relative to today.
//   - Aggregate card spanning multiple platforms: report the OLDEST contributing
//     platform so the chip is honest about the weakest link.
//   - Never-captured: return { ageLabel: 'not captured yet', isStale: false,
//     platformKey: null, sourceLabel: null } so view can handle it distinctly.
//   - sourceLabel: 'capture' for all streaming imports (CDP-passive or CSV
//     the user is shown "capture" in the UI — no internal jargon).

// Wall-clock stale threshold: 8 days (in ms).
import { fmtAgoWords } from '../lib/passport-format.js';

export const STREAMING_STALE_MS = 8 * 24 * 60 * 60 * 1000;

// Canonical streaming platform keys used for aggregate ("Catalog streams") age.
const STREAMING_PLATFORM_KEYS = ['spotify', 'apple', 'amazon', 'pandora', 'youtube'];

// Compute the wall-clock age label from an ISO timestamp ("5 minutes ago",
// "3 hours ago", "12 days ago" — release-18: the one Intl ladder,
// lib/passport-format.js fmtAgoWords, so these chips read like every other
// age in the app). Falls through to null for falsy/unparseable input and for
// a future instant.
function ageLabel(iso, nowMs = Date.now()) {
  if (!iso) return null;
  const diffMs = nowMs - new Date(iso).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return null;
  return fmtAgoWords(iso, { now: nowMs });
}

// isStale: true when the ISO timestamp is older than STREAMING_STALE_MS
// wall-clock. false for never-captured (the chip says "not captured yet"
// instead of an amber tint — a different kind of honest).
function isStale(iso) {
  if (!iso) return false;
  const diffMs = Date.now() - new Date(iso).getTime();
  return Number.isFinite(diffMs) && diffMs > STREAMING_STALE_MS;
}

/**
 * freshnessFromTimestamp(iso) → { ageLabel, isStale, sourceLabel }
 *
 * DASH-FRESH-1: shape a freshness chip directly from an arbitrary capture
 * timestamp (e.g. a platform card's snapshot scrapedAt) rather than from the
 * sync read model's lastSyncedAt. This lets a KPI whose VALUE comes from a
 * snapshot (Monthly listeners ← daily_snapshots) report the age of THAT
 * snapshot, so the chip can never claim "fresh" while the displayed number is
 * days old. Mirrors the spotify/aggregate chip shape exactly:
 *   - ageLabel null + isStale false + sourceLabel null when iso is falsy /
 *     unparseable ("not captured yet").
 *   - sourceLabel 'capture' for any real timestamp (UI-facing, no jargon).
 */
export function freshnessFromTimestamp(iso) {
  const age = ageLabel(iso);
  return age
    ? { ageLabel: age, isStale: isStale(iso), sourceLabel: 'capture' }
    : { ageLabel: null, isStale: false, sourceLabel: null };
}

/**
 * buildStreamingFreshness(syncRaw) → {
 *   // Single-platform (Spotify → Monthly listeners):
 *   spotify: { ageLabel, isStale, sourceLabel },
 *
 *   // Aggregate across streaming platforms (Catalog streams):
 *   aggregate: { ageLabel, isStale, sourceLabel, platformKey }
 *   //   ageLabel: the OLDEST contributing platform's age (honest weakest link)
 *   //   platformKey: which platform was the oldest (for labelling)
 * }
 *
 * syncRaw: the raw result from window.api.v2.sync.load(accountId) — an object
 * with { platforms: [{ platformKey, lastSyncedAt, sourceOrigin }] }.
 * Accepts null/undefined safely (all chips show "not captured yet").
 */
export function buildStreamingFreshness(syncRaw) {
  const platforms = (syncRaw && Array.isArray(syncRaw.platforms)) ? syncRaw.platforms : [];

  // Build a lookup by platformKey.
  const byKey = new Map();
  for (const p of platforms) {
    if (p && p.platformKey) byKey.set(String(p.platformKey).toLowerCase(), p);
  }

  // ── Spotify chip (Monthly listeners KPI) ─────────────────────────────────
  const spotifyEntry = byKey.get('spotify') || null;
  const spotifyAge = spotifyEntry ? ageLabel(spotifyEntry.lastSyncedAt) : null;
  const spotifyResult = spotifyAge
    ? { ageLabel: spotifyAge, isStale: isStale(spotifyEntry.lastSyncedAt), sourceLabel: 'capture' }
    : { ageLabel: null, isStale: false, sourceLabel: null };

  // ── Aggregate chip (Catalog streams KPI) ─────────────────────────────────
  // Find the OLDEST contributing platform so the chip is the weakest link.
  let oldestMs = null;
  let oldestKey = null;
  let oldestIso = null;

  for (const key of STREAMING_PLATFORM_KEYS) {
    const entry = byKey.get(key);
    if (!entry || !entry.lastSyncedAt) continue;
    const ms = Date.now() - new Date(entry.lastSyncedAt).getTime();
    if (!Number.isFinite(ms)) continue;
    if (oldestMs === null || ms > oldestMs) {
      oldestMs = ms;
      oldestKey = key;
      oldestIso = entry.lastSyncedAt;
    }
  }

  const aggregateAge = oldestIso ? ageLabel(oldestIso) : null;
  const aggregateResult = aggregateAge
    ? {
        ageLabel: aggregateAge,
        isStale: isStale(oldestIso),
        sourceLabel: 'capture',
        platformKey: oldestKey,
      }
    : { ageLabel: null, isStale: false, sourceLabel: null, platformKey: null };

  return {
    spotify: spotifyResult,
    aggregate: aggregateResult,
  };
}
