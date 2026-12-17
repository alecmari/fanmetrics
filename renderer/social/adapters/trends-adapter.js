import { getPlatformMeta, platformAccountLabel } from '../lib.js';
// D-48: one canonical base-platform strip (was an inline replace(/_\d+$/,'')).
import { basePlatform } from './accounts-adapter.js';
import { audienceChange, measureFor, isStreamingBase } from './_shared/audience-change.js';
// w1f integration (2026-09-25): each named change carries its exactness.
import { markChangeExactness } from './_shared/passport.js';
import { sharedRead } from './_shared/read-dedupe.js';

// optimize-16 w0-3 (2026-09-25): absent is not 0. The read model never emits a
// null point, but the old `Number(x || 0)` would have turned one into a real
// reading of 0; a missing value now stays null and a missing point is dropped.
function numOrNull(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mapPoints(points, keepSource) {
  if (!Array.isArray(points)) return [];
  const out = [];
  for (const pt of points) {
    if (!pt || pt.date == null) continue;
    const value = numOrNull(pt.value);
    if (value == null) continue;
    const pushed = keepSource && Object.prototype.hasOwnProperty.call(pt, 'source')
      ? { date: pt.date, value, source: pt.source }
      : { date: pt.date, value };
    if (keepSource && pt.corrected === true) pushed.corrected = true; // D18: a person-typed exact cell
    out.push(pushed);
  }
  return out;
}

// Normalize an explicit metric series ({currentValue,firstValue,changePct,points}
// from the read model) into the renderer's numeric shape, or null when absent.
function mapSeries(s, metric) {
  if (!s) return null;
  return {
    // w0-3: every series names what it measures.
    metric,
    currentValue: numOrNull(s.currentValue),
    firstValue: numOrNull(s.firstValue),
    changePct: s.changePct == null ? null : Number(s.changePct),
    // `source` rides through when the read model sends it, so consumers can
    // refuse to difference readings taken from different follower sources
    // (e.g. Facebook og_likes -> exact read as +2,325 'growth').
    points: mapPoints(s.points, true),
    // w1f integration: the read model's exactness evidence from the FULL
    // stored series ({ offSteps }, passport.js approxEvidence), when it sends
    // one; otherwise the loaded points are the evidence.
    ...(s.evidence && Array.isArray(s.evidence.offSteps)
      ? { evidence: { offSteps: s.evidence.offSteps.map(Number).filter(Number.isFinite) } } : {}),
  };
}

// The like-for-like change of one named series, marked for exactness: an
// untagged end reading that looks display-rounded makes it `rounded` ("≈").
function namedChange(series, measure, platformKey) {
  if (!series) return null;
  return markChangeExactness(
    audienceChange(series.points, { measure, platformKey }),
    series.points,
    series.evidence,
  );
}

function mapPlatform(p) {
  const base = p.basePlatform || basePlatform(p.platformKey);
  const followerMetric = measureFor(base, 'follower');
  const followerSeries = mapSeries(p.followerSeries, followerMetric);
  const listenerSeries = mapSeries(p.listenerSeries, 'monthly_listeners');
  // What the untyped primary `points` measures: a streaming base's primary is
  // its listener gauge whenever it has one (the read model's _seriesValue);
  // otherwise the follower count.
  const metric = (isStreamingBase(base) && listenerSeries && listenerSeries.points.length)
    ? 'monthly_listeners'
    : followerMetric;
  return {
    platformKey: p.platformKey,
    basePlatform: base,
    label: platformAccountLabel({
      platformKey: p.platformKey,
      basePlatform: p.basePlatform,
      label: p.label,
      username: p.username,
    }),
    username: p.username || null,
    profileUrl: p.profileUrl || null,
    hue: getPlatformMeta(p.basePlatform || p.platformKey).hue,
    // The primary series is for DRAWING. Its measure is `metric`; a change is
    // never computed from it — use `audience` below or platformAudienceChange().
    metric,
    currentValue: numOrNull(p.currentValue),
    firstValue: numOrNull(p.firstValue),
    changePct: p.changePct == null ? null : Number(p.changePct),
    points: mapPoints(p.points, false),
    // Explicit per-metric series so the Trends screen can chart real followers
    // and real listeners separately (null when this platform has no such data).
    followerSeries,
    listenerSeries,
    // w0-3: the like-for-like change of each NAMED measure across the loaded
    // range (same-source baseline → newest reading), from the one shared
    // primitive. null when the platform has no such series.
    audience: {
      followers: namedChange(followerSeries, followerMetric, p.platformKey),
      monthlyListeners: namedChange(listenerSeries, 'monthly_listeners', p.platformKey),
    },
  };
}

export async function loadTrendsVM(accountId, opts = {}) {
  if (!accountId) return null;
  const payload = { rangeDays: opts.rangeDays != null ? opts.rangeDays : 90 };
  // Persona filter (social-only). null/'all' = artist total; omit the key
  // otherwise so the handler reads opts?.personaId defensively.
  if (opts.personaId && opts.personaId !== 'all') payload.personaId = opts.personaId;
  // W4: compare-to period. Omit when 'off'/null so the handler can skip the
  // window query entirely on the most common path.
  if (opts.comparePeriod && opts.comparePeriod !== 'off') {
    payload.comparePeriod = opts.comparePeriod;
  }
  // 2026-09-27 optimize-16 w2c perf: identical concurrent reads (Today's
  // widgets) share one IPC round-trip; the raw payload is only READ below —
  // every caller maps its own fresh VM from it.
  const vm = await sharedRead(`data.history|${accountId}|${JSON.stringify(payload)}`,
    () => window.api.data.history(accountId, payload));
  if (!vm || !vm.artist) return null;
  return {
    artist: { id: vm.artist.id, name: vm.artist.name || 'Untitled artist' },
    rangeStart: vm.rangeStart || null,
    rangeEnd: vm.rangeEnd || null,
    snapshotCount: Number(vm.snapshotCount || 0),
    earliestSnapshotDate: vm.earliestSnapshotDate || null,
    platforms: Array.isArray(vm.platforms) ? vm.platforms.map(mapPlatform) : [],
    // W4: compare-to series (null when no comparePeriod was requested or data
    // predates the earliest snapshot). The adapter passes null through; the
    // screen-level adapter overlays the compare series onto the chart.
    comparePlatforms: Array.isArray(vm.comparePlatforms)
      ? vm.comparePlatforms.map(mapPlatform)
      : null,
  };
}
