import { getPlatformMeta, platformAccountLabel } from '../lib.js';

function mapRun(run) {
  const platform = run.platformKey || null;
  const meta = platform ? getPlatformMeta(platform) : null;
  const label = platform
    ? platformAccountLabel({
        platformKey: platform,
        basePlatform: run.basePlatform,
        label: run.platformLabel,
        username: run.platformUsername,
      })
    : null;
  return {
    id: run.id,
    accountId: run.accountId || null,
    accountName: run.accountName || null,
    platform,
    platformLabel: label,
    // Raw scraped @handle (account_platforms.username) so screens can build a
    // uniform handle-first label themselves (B7) instead of re-deriving it from
    // the compound platformLabel. null when the run has no platform (sweeps).
    platformUsername: run.platformUsername || null,
    platformHue: meta ? meta.hue : null,
    runType: run.runType || 'scrape',
    status: run.status || 'unknown',
    startedAt: run.startedAt || null,
    finishedAt: run.finishedAt || null,
    durationMs: run.durationMs == null ? null : Number(run.durationMs),
    errorMessage: run.errorMessage || null,
    // Migration 012 — non-null ISO timestamp when the user dismissed this
    // (failed) run. The panel renders acknowledged failures muted; the
    // failedLast24h rollup already excludes them backend-side.
    acknowledgedAt: run.acknowledgedAt || null,
  };
}

export async function loadActivityVM(opts = {}) {
  if (!window.api?.activity?.load) {
    return { runs: [], inFlight: [], commentsInFlight: [], platformsInFlight: [], failedLast24h: 0, successLast24h: 0, generatedAt: null };
  }
  const raw = await window.api.activity.load(opts).catch(() => null);
  if (!raw) {
    return { runs: [], inFlight: [], commentsInFlight: [], platformsInFlight: [], failedLast24h: 0, successLast24h: 0, generatedAt: null };
  }
  return {
    runs: Array.isArray(raw.runs) ? raw.runs.map(mapRun) : [],
    inFlight: Array.isArray(raw.inFlight) ? raw.inFlight.map(mapRun) : [],
    commentsInFlight: Array.isArray(raw.commentsInFlight) ? raw.commentsInFlight.map(mapRun) : [],
    platformsInFlight: Array.isArray(raw.platformsInFlight) ? raw.platformsInFlight.map(mapRun) : [],
    failedLast24h: Number(raw.failedLast24h || 0),
    successLast24h: Number(raw.successLast24h || 0),
    generatedAt: raw.generatedAt || null,
  };
}
