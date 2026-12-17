// adapters/music-adapter.js — the Music CATALOG RAIL view-model (port unit U-40).
//
// Contract: MUSIC-CATALOG-REFINED.html:283-291 (#rail), :345-418 (renderRail /
// emptyRow / #railfoot), :784-791 (svcStatus).
//
// WHAT THIS MODULE IS. A pure-ish adapter: one optional IPC read
// (window.api.v2.sync.load, for real per-platform last-capture dates) plus a
// pure transform over the ALREADY-LOADED discography VM
// (adapters/discography-adapter.js → window.api.v2.discography.load()). It
// never re-fetches the catalog — screens/music/handlers.js's load() already
// holds it, and a second discography round trip on every Music visit would be
// a real cost for zero new information.
//
// EVERY DISPLAYED VALUE'S SOURCE, per the port map's data-source line:
//   title / releaseType / releaseDate / total / weekAbs / spark / isGroup /
//   members / artworkUrl / sources   ← window.api.v2.discography.load()
//                                      (release rows, via discography-adapter)
//   per-platform last capture + staleness ← window.api.v2.sync.load()
//   "today"                          ← the U-08 dataset clock, seeded from the
//                                      newest REAL capture date seen above
// Nothing here invents a point, a count, a date or a zero (L2).
//
// ── THE TWO ARTIFACT DEFECTS THIS PORT DOES NOT INHERIT (port map §U-40) ────
// 1. The artifact hardcodes today = '2026-08-13' and hardcodes
//    STALE = ['youtube','soundcloud'] with the literal copy "last captured
//    2026-05-25". A genuinely fresh capture on those platforms could not clear
//    the stale flag without a code edit. HERE: staleness is DERIVED, per
//    platform, from that platform's own lastSyncedAt against the dataset
//    clock. There is no stale list and no literal date anywhere in this file.
//    RECORDED DEVIATION (L1) — a correctness fix the honesty laws require
//    (H-1/H-3), not a redesign.
// 2. The artifact defines svcStatus() (complete ≤7d / lagging ≤30d /
//    failing >30d) and never calls it — dead code. HERE the classifier is
//    ported AND is the only thing that decides a platform's staleness.
//
// ── DENOMINATORS (register W3, restated so a reader never has to guess) ─────
//   momentum badge  = the release's combined gain (combinedGain.gain = weekAbs:
//                     Σ each platform's gain over its OWN window), never on a
//                     wall clock. null = no prior anchor inside the window →
//                     NO BADGE (never a fabricated "→ 0").
//   momentum bands  = > 300 surge · > 50 rise · else flat (the artifact's own
//                     thresholds, verbatim).
//   sparkline       = the last 16 INTERVALS of this release's own cumulative
//                     series, differenced. SEE RECORDED DEVIATION D-U40-1
//                     below: release_metric_points are captured per capture
//                     INSTANT, not per calendar week, so this port does not
//                     relabel them "weeks".
//   catalog lifetime= the sum of live releases' lifetime totals. A27/H-10: an
//                     explicitly-labelled ORIENTATION total, carrying the ⓘ
//                     that says the captures are not simultaneous.
//
// D-U40-1 (recorded deviation, L1). The artifact's rail sparkline is 16 WEEKLY
// deltas because its demo payload is a weekly series (`weekly_cum`). The real
// read model's per-release `spark` is the release total at each CAPTURE
// INSTANT — captures are irregular. Differencing them is the same statistic
// the artifact draws (interval-over-interval gain), but calling it "16 weeks"
// would be a claim about a cadence the data does not have (H-3). The geometry
// is identical; only the (never-printed) unit differs, and the row's title
// attribute says what the marks actually are.

import {
  observeCaptureDateForArtist,
  claimDatasetClockForPage,
  newestDate,
  datasetDate,
  daysBetween,
  toIsoDate,
} from './_shared/dataset-clock.js';
import { finiteNum } from '../lib/typed-null.js';

/** Rail cap before "VIEW ALL N →" (contract: TOPN = 8). */
export const RAIL_TOP_N = 8;

/** Momentum band thresholds (contract: d>300 surge, d>50 rise, else flat). */
export const MOMENTUM_SURGE = 300;
export const MOMENTUM_RISE = 50;

/** Sparkline window: the last N intervals of the release's own series. */
export const RAIL_SPARK_POINTS = 16;

/** svcStatus day bands (contract MUSIC-CATALOG-REFINED.html:784-791). */
export const SVC_COMPLETE_DAYS = 7;
export const SVC_LAGGING_DAYS = 30;

/** More than TWO empty releases collapse into one summary row (contract: `<=2` inline). */
export const EMPTY_GROUP_AT = 2;

export function perSevenGain(g) {
  const v = finiteNum(g.gain);
  const r = g.spanRange;
  if (v === null || !r || r.min == null || r.max == null) return v;
  const mid = (Number(r.min) + Number(r.max)) / 2;
  return mid > 0 && !(r.min === 7 && r.max === 7) ? Math.round((v / mid) * 7) : v;
}

/**
 * momentumBand(delta) → 'surge' | 'rise' | 'flat', or null when the delta is
 * not a number.
 *
 * null is NOT 'flat'. A release with no prior anchor inside the window has an
 * UNKNOWN weekly movement; painting it flat would state that it did not move.
 */
export function momentumBand(delta) {
  const d = finiteNum(delta);
  if (d === null) return null;
  if (d > MOMENTUM_SURGE) return 'surge';
  if (d > MOMENTUM_RISE) return 'rise';
  return 'flat';
}

/** The band's glyph, contract-verbatim. */
export function momentumGlyph(band) {
  if (band === 'surge') return '↑';
  if (band === 'rise') return '↗';
  if (band === 'flat') return '→';
  return '';
}

/**
 * svcStatus(lastIso, todayIso) — the artifact's day-band classifier, ported
 * AND used (defect 2). Returns null when either date is missing: an unknown
 * age is not a "failing" one.
 *
 *   ≤ 7 days   → complete
 *   ≤ 30 days  → lagging
 *   > 30 days  → failing
 */
export function svcStatus(lastIso, todayIso) {
  const last = toIsoDate(lastIso);
  const today = toIsoDate(todayIso);
  if (!last || !today) return null;
  const days = daysBetween(last, today);
  if (days === null) return null;
  if (days <= SVC_COMPLETE_DAYS) return { cls: 'ok', word: 'complete', days };
  if (days <= SVC_LAGGING_DAYS) return { cls: 'lag', word: 'lagging', days };
  return { cls: 'bad', word: 'failing', days };
}

// A195. An ALBUM/EP parent row is a synthetic container the discography read
// model assembles from its member tracks; the container carries no artwork of
// its own, so `release.artworkUrl` is null on EVERY group parent and the rail
// printed the `no art` placeholder for 100% of album rows across both artists —
// a per-TYPE pattern, not per-release absence. The cover the album is actually
// released under is on its members. Inherit the first member that HAS one.
// This resolves a real captured cover onto the row that stands for those
// tracks; it never fabricates one — a group whose members all lack artwork
// still renders the honest `no art` placeholder.
function _groupArtwork(release) {
  const members = Array.isArray(release && release.members) ? release.members : [];
  for (const m of members) {
    if (m && typeof m.artworkUrl === 'string' && m.artworkUrl) return m.artworkUrl;
  }
  return null;
}

// ── 2026-09-25 optimize-16 w2a1 (u24): THE 1.6 RAIL (DESIGN-1.6 §5.4 "Rail") ──
// Two-line rows under the column header "7 days | all time":
//   line 1  title · Spotify's own 7-day figure (the catalog report's `week`)
//   line 2  "Type · year" / "Album · 12 tracks · year" / "date not on file" ·
//           "N all time" (Spotify's all-time counter, never a cross-service sum)
// A release with no 7-day figure on the report's day stays a clickable row,
// under a divider that says why ("none on Sep 20"); an album whose tracks did
// not all report prints "5 of 12 tracks on Sep 20"; an upcoming release gets
// its "in 49 days" pill. The rail no longer carries the momentum badge, the
// cross-service "Catalog lifetime" orientation total or the top-8 cap: the
// figure IS the ranking now, and every release is listed.
function _typeWord(release) {
  const t = String((release && (release.typeLabel || release.releaseType)) || '').trim();
  if (!t) return 'Release';
  if (t.toLowerCase() === 'ep') return 'EP';
  return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
}

function _line2(release, row) {
  const year = row && row.releaseDay ? row.releaseDay.slice(0, 4) : (toIsoDate(release.releaseDate) || '').slice(0, 4);
  const type = _typeWord(release);
  const parts = [type];
  if (release.isGroup) {
    const n = Array.isArray(release.members) ? release.members.length : finiteNum(release.memberCount);
    if (n) parts.push(`${n} tracks`);
  }
  parts.push(year || 'date not on file');
  return parts.join(' · ');
}

/**
 * buildMusicRailVM(discographyVm, syncRaw, accountId) → the rail view-model.
 *
 * PURE over the catalog VM (its `report`, from screens/music/catalog/
 * report-model.js) and the sync payload. Nothing is invented: a release with
 * no reading prints its reason.
 * {
 *   rows:  [railRow] releases WITH a 7-day figure on endDay
 *   empty: [railRow] releases without one (listed under the divider)
 *   all:   [railRow] every release (the rail sorts this list)
 *   endDay, reportState, counts, platforms, stalePlatforms, today
 * }
 * railRow = { id, title, line2, week:{n, partial}|null, allTime|null,
 *   upcoming:{ days, day }|null, reason, isGroup, trackCount, releaseDay,
 *   artworkUrl }
 */
// Until the per-song Spotify read is loaded (report null), a single
// release's all-time line reads Spotify's OWN lifetime count from the catalog
// read (platformShares, one service, its own reading day) — never the
// cross-service `total`. Album rows are left blank: their per-service figure
// is a sum over tracks the catalog read does not say were all reported.
function _spotifyShare(r) {
  if (!r || r.isGroup === true) return null;
  const list = Array.isArray(r.platformShares) ? r.platformShares : [];
  return list.find((s) => s && /^spotify/i.test(String(s.platformKey || '')) && Number.isFinite(Number(s.total)) && Number(s.total) > 0) || null;
}
function _spotifyTotal(r) {
  const s = _spotifyShare(r);
  return s ? Number(s.total) : null;
}
function _spotifyTotalDay(r) {
  const s = _spotifyShare(r);
  return s && s.capturedAt ? toIsoDate(s.capturedAt) : null;
}

// Releases dated after `today` ('YYYY-MM-DD'), as { id, releaseDay, daysTo }.
function _upcomingFromDates(releases, today) {
  const t = toIsoDate(today);
  if (!t || !Array.isArray(releases)) return [];
  const utc = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  const out = [];
  for (const r of releases) {
    const raw = r && typeof r.releaseDate === 'string' ? r.releaseDate.trim() : '';
    const d = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
    if (!r || !r.id || !d || d <= t) continue;
    out.push({ id: String(r.id), releaseDay: d, daysTo: Math.round((utc(d) - utc(t)) / 86400000) });
  }
  return out;
}

export function buildMusicRailVM(discographyVm, syncRaw, accountId) {
  if (!discographyVm || !Array.isArray(discographyVm.releases)) return null;
  const today = accountId ? datasetDate(accountId) : datasetDate();
  const report = discographyVm.report && discographyVm.report.ok ? discographyVm.report : null;
  const byId = new Map(report ? report.rows.map((r) => [r.id, r]) : []);
  // w2a1i (2026-09-25): the "in 49 days" pill must not depend on the Spotify
  // read. The report's own `upcoming` is used when it has one (it is built
  // even when there are no readings); otherwise it is derived here from the
  // release dates against the same dataset day the report would use.
  const repUp = discographyVm.report && Array.isArray(discographyVm.report.upcoming) ? discographyVm.report.upcoming : null;
  const upBy = new Map((repUp || _upcomingFromDates(discographyVm.releases, today)).map((u) => [u.id, u]));
  const all = [];
  for (const r of discographyVm.releases) {
    if (!r || !r.id) continue;
    const row = byId.get(String(r.id)) || null;
    const up = upBy.get(String(r.id)) || null;
    const members = Array.isArray(r.members) ? r.members : [];
    all.push({
      id: String(r.id),
      title: r.title || 'Untitled release',
      line2: _line2(r, row),
      week: row && row.week ? { n: row.week.n, partial: row.week.partial || null, day: row.week.day } : null,
      allTime: row && row.allTime ? row.allTime.n : (report ? null : _spotifyTotal(r)),
      allTimeDay: row && row.allTime ? row.allTime.day : (report ? null : _spotifyTotalDay(r)),
      upcoming: up ? { days: up.daysTo, day: up.releaseDay } : null,
      reason: row ? (row.week ? null : row.weekReason) : (report ? 'not_on_spotify' : 'not_loaded'),
      isGroup: r.isGroup === true,
      trackCount: r.isGroup === true ? (members.length || finiteNum(r.memberCount) || null) : null,
      releaseDay: row ? row.releaseDay : (toIsoDate(r.releaseDate) || null),
      artworkUrl: r.artworkUrl || (r.isGroup === true ? _groupArtwork(r) : null),
      // Kept for the release-scoped callers that still read them.
      total: finiteNum(r.totalNum),
      // numbers-17: the rail's momentum number IS the combined gain (Σ each
      // platform's gain over its OWN window); weekAbs mirrors it so no caller
      // sums lanes itself. `gainLine` carries the honest wording (services
      // covered, span range, N of M tracks) and `combinedLifetime` the
      // all-services total with its breakdown.
      weekAbs: r.combinedGain && typeof r.combinedGain === 'object' ? finiteNum(r.combinedGain.gain) : finiteNum(r.weekAbs),
      combinedGain: r.combinedGain || null,
      combinedLifetime: r.combinedLifetime || null,
      lifetimeByPlatform: Array.isArray(r.lifetimeByPlatform) ? r.lifetimeByPlatform : [],
      tracksCoverage: r.tracksCoverage || null,
      gainLine: r.gainLine || null,
      lifetimeLine: r.lifetimeLine || null,
      // The band thresholds were set on one 7-day delta: rescale a
      // multi-span sum to its per-7-day rate before banding.
      band: momentumBand(r.combinedGain && typeof r.combinedGain === 'object' ? perSevenGain(r.combinedGain) : r.weekAbs),
    });
  }
  const rows = all.filter((x) => x.week);
  const empty = all.filter((x) => !x.week);

  const platforms = [];
  const stalePlatforms = [];
  const rawPlatforms = (syncRaw && Array.isArray(syncRaw.platforms)) ? syncRaw.platforms : [];
  for (const p of rawPlatforms) {
    if (!p || !p.platformKey) continue;
    const status = svcStatus(p.lastSyncedAt, today);
    platforms.push({ platformKey: String(p.platformKey), lastSyncedAt: toIsoDate(p.lastSyncedAt), status });
    if (status && status.cls !== 'ok') stalePlatforms.push(String(p.platformKey));
  }

  return {
    rows,
    empty,
    all,
    endDay: report ? report.endDay : null,
    reportState: discographyVm.reportState || (report ? 'ok' : 'unavailable'),
    counts: { releases: all.length, live: rows.length, empty: empty.length },
    platforms,
    stalePlatforms,
    today,
  };
}

/**
 * defaultRailReleaseId(railVm) → the release the Streaming mode OPENS on.
 *
 * OSB-1 (owner send-back, 2026-08-18: "initial music screen still opens the
 * old view"). MUSIC-CATALOG-REFINED.html boots with the top-momentum release
 * already selected — `selId = byMomentum[0].id` (:899), where `byMomentum` is
 * the LIVE releases sorted by weekly delta (:329), i.e. exactly this VM's
 * `rows` (buildMusicRailVM sorts `live` by the same key). The contract draws
 * NO catalog-overview centre pane at any point, so this pick is what makes the
 * first paint the ported release surface rather than the pre-port Discography
 * page body.
 *
 * PURE, and it invents nothing: it returns an id that is already in the rail,
 * or null. The fallback to `empty[0]` (a release with no series yet) is the
 * artifact's own D7-B branch — the release renders its calm typed-empty
 * dossier — and only ever fires for a catalog with zero live releases, where
 * the alternative is no selection at all.
 */
export function defaultRailReleaseId(railVm) {
  if (!railVm) return null;
  // u24 (2026-09-25): the release with the largest Spotify 7-day figure.
  const rows = (Array.isArray(railVm.rows) ? railVm.rows : []).filter((r) => r && r.id);
  if (rows.length) {
    return rows.slice().sort((a, b) => ((b.week ? b.week.n : -Infinity) - (a.week ? a.week.n : -Infinity)))[0].id;
  }
  // No 7-day figures loaded: the largest measured weekly gain (the read
  // model's own weekAbs), then the largest total, else catalog order.
  const empty = (Array.isArray(railVm.empty) ? railVm.empty : []).filter((r) => r && r.id);
  const n = (v) => (Number.isFinite(v) ? v : -Infinity);
  const ranked = empty.slice().sort((a, b) => (n(b.weekAbs) - n(a.weekAbs)) || (n(b.total) - n(a.total)));
  return ranked.length ? ranked[0].id : null;
}

/**
 * loadMusicRailVM(accountId, discographyVm) — the one async door.
 *
 * Reads window.api.v2.sync.load for real per-platform capture dates, seeds the
 * U-08 dataset clock from the NEWEST of them (monotonic; never a wall clock,
 * never a literal — see the clock's own handoff note), then builds the VM.
 * A missing/rejecting sync channel is not an error: the rail still renders
 * from the catalog, and every staleness claim renders absent instead of
 * guessing.
 */
export async function loadMusicRailVM(accountId, discographyVm) {
  if (!accountId || !discographyVm) return null;
  // 2026-09-25 optimize-16 w0i (r2 verifier): KEYED. This load claims the
  // clock's page scope as it STARTS and, when its sync read lands, records
  // the date for THIS artist only. It used to feed the unkeyed page date, so
  // a rail read still running when the user switched artists overwrote the
  // new artist's page date when it landed. Now the newest-started load owns
  // the scope and a late landing only updates its own artist's date.
  claimDatasetClockForPage(accountId);
  let syncRaw = null;
  if (typeof window !== 'undefined' && typeof window.api?.v2?.sync?.load === 'function') {
    try { syncRaw = await window.api.v2.sync.load(accountId); }
    catch (_) { syncRaw = null; }
  }
  const dates = ((syncRaw && Array.isArray(syncRaw.platforms)) ? syncRaw.platforms : [])
    .map((p) => (p && p.lastSyncedAt) || null);
  observeCaptureDateForArtist(accountId, newestDate(dates));
  return buildMusicRailVM(discographyVm, syncRaw, accountId);
}
