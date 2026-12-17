import { formatFullNumber, getPlatformMeta } from '../lib.js';
import { fmtPct } from '../lib/passport-format.js';
import { niceAxis } from '../components/charts.js';
// D-48: one canonical base-platform strip (was an inline replace(/_\d+$/,'')).
import { basePlatform } from './accounts-adapter.js';
// Country identity canonicalization (ISO-2 merge + map-matching display names).
import { canonicalizeCountries } from './country-codes.js';
// numbers-17: the one wording of the combined gain / combined lifetime.
import { combinedLine, lifetimeLineRead, sourceIsCapture, isRoundedService, APPROX_LEAD } from './_shared/platform-registry.js';
// S7-A3: the CC-7 over-time delta/sparkline import (deltaChip/buildBucketSeries/
// bucketPicker/geoRankShift/segmentPicker from ./audience-over-time.js) is
// retired along with _buildAudienceTrends/loadAudienceForDiscographyVM — see
// the retirement note further down this file for the full deletion rationale.

// Discography adapter — ARTIST-LEVEL. Never pass personaId; streaming is not
// persona-scoped. Reshapes the discography read model (numbers + structural
// keys) into the view-model the discography/release-detail views render
// (formatted strings + chart geometry inputs).

const DAY_MS = 24 * 60 * 60 * 1000;

function signed(n) {
  if (n == null || !Number.isFinite(Number(n))) return null;
  const v = Number(n);
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${sign}${formatFullNumber(Math.abs(v))}`;
}

function _finite(v) {
  return v != null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)) ? Number(v) : null;
}

/**
 * shapeStreams(src) → the explicit combined-streams fields of a release, album
 * or catalog row (numbers-17, owner ruling 2026-10-12). Every caller reads
 * THESE instead of summing weekAbs / platform lanes itself.
 *   combinedGain       the read model's object (or null)
 *   gain               combinedGain.gain — Σ each platform's gain over its OWN window (null = no gain, never 0)
 *   gainPct            combinedGain.pct (null when guarded)
 *   gainLine           "+3,210 streams across 4 of 5 services, over 7–9 days" | null
 *   combinedLifetime   the read model's object (or null)
 *   lifetime           combinedLifetime.value (null = no lifetime reading, never 0)
 *   lifetimeLine       "381,774 streams across 7 services, 10 of 11 tracks, through Oct 4" | null
 *   lifetimeByPlatform [{ platform, label, lifetime, dataThrough, gain, spanDays, perWeek, fromDate, toDate, included, excludedReason, ... }]
 *   tracksCoverage     { n, of } | null
 */
export function shapeStreams(src) {
  const s = src && typeof src === 'object' ? src : {};
  const g = s.combinedGain && typeof s.combinedGain === 'object' ? s.combinedGain : null;
  const lt = s.combinedLifetime && typeof s.combinedLifetime === 'object' ? s.combinedLifetime : null;
  const tc = s.tracksCoverage && typeof s.tracksCoverage === 'object'
    ? { n: _finite(s.tracksCoverage.n) || 0, of: _finite(s.tracksCoverage.of) || 0 } : null;
  return {
    combinedGain: g,
    gain: g ? _finite(g.gain) : null,
    gainPct: g ? _finite(g.pct) : null,
    gainLine: g ? combinedLine(g) : null,
    combinedLifetime: lt,
    lifetime: lt ? _finite(lt.value) : null,
    lifetimeLine: lt ? lifetimeLineRead(lt) : null,
    lifetimeByPlatform: Array.isArray(s.lifetimeByPlatform) ? s.lifetimeByPlatform : [],
    tracksCoverage: tc,
  };
}

function pctLabel(pct) {
  if (pct == null || !Number.isFinite(Number(pct))) return null;
  return fmtPct(Number(pct), { signed: true });
}

function platformName(platformKey) {
  return getPlatformMeta(platformKey).name;
}

// Format a release date string (ISO date or ISO datetime) as "Mon D, YYYY"
// using UTC so full ISO timestamps like "2026-12-05T00:00:00.000Z" render
// as "Dec 5, 2026" rather than the raw ISO string. Returns null when the
// date is absent or unparseable so callers can omit the chip/field honestly.
function formatReleaseDate(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function mapSummaryCard(c) {
  // Streams cards carry numeric value; "Top/Fastest" carry value + title.
  let value;
  if (c.label === 'Top release') {
    value = c.value != null && c.title ? `${c.title} · ${formatFullNumber(c.value)}` : (c.title || '—');
  } else if (c.label === 'Fastest this week') {
    value = c.value != null && c.title ? `${c.title} · ${signed(c.value)}` : (c.title || '—');
  } else {
    value = c.value != null ? `${_lifetimeLead(c)}${formatFullNumber(c.value)}` : '—';
  }
  let delta = null;
  if (c.delta != null) {
    const pct = pctLabel(c.deltaPct);
    // numbers-17: a combined gain is the sum of each service's gain over its
    // OWN window, so the wording comes from combinedGain (span range, N of M
    // services, ≈). Only a card without combinedGain falls back to the anchor
    // span helper ("this week" only for exactly 7 days).
    const w = _cardDeltaWords(c, c.latestCaptureDate);
    delta = pct ? `${w.abs} ${w.suffix} (${pct})` : `${w.abs} ${w.suffix}`;
  }
  return {
    label: c.label,
    value,
    delta,
    deltaTone: c.delta == null ? null : (Number(c.delta) < 0 ? 'neg' : 'pos'),
    spark: Array.isArray(c.spark) ? c.spark.map(Number) : [],
    releaseId: c.releaseId || null,
    // 2026-09-25 optimize-16 w0i (r1): the catalog card's spark basis
    // ('measured-gain': the total back-cast by like-for-like gains, so a
    // service or track joining never reads as growth), one capture day per
    // point, its join/basis-change markers and the Apple restatements —
    // passed through untouched for the hero caption and the Wave 2 markers.
    // Only a card that carries a basis gets these keys.
    ...(typeof c.sparkBasis === 'string' ? {
      sparkBasis: c.sparkBasis,
      sparkDates: Array.isArray(c.sparkDates) ? c.sparkDates.slice() : [],
      sparkMarkers: {
        joined: c.sparkMarkers && Array.isArray(c.sparkMarkers.joined) ? c.sparkMarkers.joined.slice() : [],
        basisChanged: c.sparkMarkers && Array.isArray(c.sparkMarkers.basisChanged) ? c.sparkMarkers.basisChanged.slice() : [],
      },
      appleRestatements: Array.isArray(c.appleRestatements) ? c.appleRestatements.slice() : [],
    } : {}),
  };
}

// WU-B6: map a release_metric_points.source value to a short badge label.
// Used in the list-view release card to show data origin per platform.
// (Distinct from sourceToLabel below, which produces the longer provenance
// display strings for release-detail tables.)
function sourceToBadgeLabel(src, platformKey, label) {
  // YouTube Music and SoundCloud are browser scrapes the ledger stamps 'api':
  // they were captured, not fetched from an API.
  if (sourceIsCapture(platformKey, src, label)) return 'From capture';
  switch (src) {
    case 'imported': return 'From CSV';
    case 'api':      return 'From API';
    case 'manual':   return 'Manual';
    case 'passive':  return 'From capture';
    default:         return src ? String(src) : null;
  }
}

// Display label for a release_type ('single'|'album'|'ep'|'track'|… from the DB
// or write model). Title-cases ALL types so a lowercase DB value like "single"
// never renders verbatim beside a title-cased "Album"/"EP" (the singles in the
// catalog table stored "single" lower-case while grouped albums got a hard-coded
// "Album"). Returns '' for an empty/null type so callers can filter it out.
function releaseTypeLabel(releaseType) {
  const key = String(releaseType || '').toLowerCase().trim();
  if (!key) return '';
  if (key === 'ep') return 'EP';
  return key.charAt(0).toUpperCase() + key.slice(1);
}

// Item 23 (2026-09-24 optimize-16): 11 releases carry an EMPTY release_type.
// The group rows fell back to 'Album' while the Releases KPI counted the same
// kind of row as a single — two answers for one absence. One rule now serves
// every place: the stored type when there is one; else the type the title's
// Apple suffix states ("X - Single" → single, "X - EP" → ep); else null, which
// every label site renders as the neutral "Release" (never a guessed "Album").
const TITLE_TYPE_SUFFIX_RE = /\s+-\s+(single|ep)\s*$/i;
export function effectiveReleaseType(releaseType, title) {
  const stored = String(releaseType || '').trim();
  if (stored) return stored;
  const m = TITLE_TYPE_SUFFIX_RE.exec(String(title || ''));
  return m ? m[1].toLowerCase() : null;
}
export function releaseTypeLabelOrNeutral(releaseType, title) {
  return releaseTypeLabel(effectiveReleaseType(releaseType, title)) || 'Release';
}

// P4-1: shape a release's raw platformTotals ([{platformKey,total,capturedAt,
// provenance}] from the read model — see discography-read-model.js's
// _buildPlatformTotals) into share-based split-bar segments: real percentages
// (largest-remainder rounding so they sum to exactly 100, same algorithm the
// catalog-level sourceMix already uses above — independent Math.round can
// drift to 99/101 and leave the bar visibly mis-filled), plus the per-segment
// display fields (formatted total, name, hue) the Lens needs to be
// inspectable without the view re-deriving anything. Returns [] when the
// release carries no platformTotals — the view falls back to the honest
// presence bar in that case (never renders a fabricated share).
function _buildShareSegments(rawTotals) {
  const list = Array.isArray(rawTotals) ? rawTotals : [];
  if (!list.length) return [];
  const grandTotal = list.reduce((sum, p) => sum + Number(p.total || 0), 0);
  const exact = list.map((p) => (grandTotal > 0 ? (Number(p.total || 0) / grandTotal) * 100 : 0));
  const floors = exact.map((v) => Math.floor(v));
  let remainder = Math.round(exact.reduce((s, v) => s + v, 0)) - floors.reduce((s, v) => s + v, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  const pcts = floors.slice();
  for (let k = 0; k < order.length && remainder > 0; k++) { pcts[order[k].i] += 1; remainder--; }
  return list.map((p, idx) => ({
    platformKey: p.platformKey,
    name: platformName(p.platformKey),
    hue: getPlatformMeta(p.platformKey).hue,
    total: Number(p.total || 0),
    totalFormatted: formatFullNumber(Number(p.total || 0)),
    pct: pcts[idx],
    capturedAt: p.capturedAt || null,
    provenance: p.provenance || null,
  }));
}

// The catalog read model files YouTube Music's scraped readings under the bare
// `youtube` key (catalog/adapter.js SERVICE_NAMES), so a list-card badge for
// that key passes the label the detail table already carries; the two surfaces
// then both say "From capture".
function _badgeLabel(pk) {
  return String(pk || '').toLowerCase().replace(/_\d+$/, '') === 'youtube' ? 'YouTube Music' : undefined;
}

function mapRelease(r) {
  // WU-B6: derive a per-platform source badge map from latestSources.
  // latestSources: {platformKey: 'imported'|'api'|...} from the read model.
  // Map each source to a human label so the view can badge without calling
  // string-manipulation functions at render time.
  const latestSources = r.latestSources && typeof r.latestSources === 'object'
    ? r.latestSources
    : {};
  const sourceBadges = Object.fromEntries(
    Object.entries(latestSources).map(([pk, src]) => [pk, sourceToBadgeLabel(src, pk, _badgeLabel(pk))])
  );
  // Derive a single representative badge when all platforms share the same origin
  // (the common case: all CSV or all API). null when mixed or no data.
  const distinctLabels = [...new Set(Object.values(sourceBadges).filter(Boolean))];
  const sharedSourceBadge = distinctLabels.length === 1 ? distinctLabels[0] : null;

  // albumName: non-null when platform metadata (YouTube album field, Pandora
  // Release Title) places this track inside a named EP/album. The view renders
  // a muted "from <Album>" sub-label beneath the title. Omitted when null or
  // when the album name equals the track title (self-titled single — the read
  // model already strips those, but belt-and-suspenders here too).
  const albumName = (r.albumName && typeof r.albumName === 'string'
    && r.albumName.toLowerCase().trim() !== (r.title || '').toLowerCase().trim())
    ? r.albumName
    : null;

  const streams = shapeStreams(r);
  // The gain / percent come from combinedGain; a legacy payload that still
  // carries weekAbs / weekDelta is read only when combinedGain is absent.
  const weekAbs = streams.combinedGain ? streams.gain : _finite(r.weekAbs);
  const weekPct = streams.combinedGain ? streams.gainPct : _finite(r.weekDelta);

  const base = {
    id: r.id,
    title: r.title || 'Untitled release',
    // Item 23: stored type, else the title-suffix type, else null (see
    // effectiveReleaseType). typeLabel is the display form, "Release" when unknown.
    releaseType: effectiveReleaseType(r.releaseType, r.title),
    typeLabel: releaseTypeLabelOrNeutral(r.releaseType, r.title),
    releaseDate: r.releaseDate || null,
    artworkUrl: r.artworkUrl || null,
    meta: [releaseTypeLabel(effectiveReleaseType(r.releaseType, r.title)), r.releaseDate ? new Date(r.releaseDate).getFullYear() : null]
      .filter(Boolean).join(' · ') || '—',
    // albumName: the EP/album this track belongs to (null for standalone singles).
    // Used by the view to render a muted "from <Album>" sub-label. Never the
    // track's own title (the read model strips self-titled entries; adapter
    // double-checks above).
    albumName,
    // numbers-17: lifetime = combinedLifetime.value; null = no lifetime reading
    // (shown as —, never a fabricated 0). `streams` carries the explicit
    // combined fields; weekAbs / week below are DERIVED from combinedGain.
    total: r.total != null ? formatFullNumber(r.total) : '—',
    totalNum: _finite(r.total),
    streams,
    combinedGain: streams.combinedGain,
    combinedLifetime: streams.combinedLifetime,
    lifetimeByPlatform: streams.lifetimeByPlatform,
    tracksCoverage: streams.tracksCoverage,
    gainLine: streams.gainLine,
    lifetimeLine: streams.lifetimeLine,
    week: pctLabel(weekPct),
    weekTone: weekPct == null ? null : (Number(weekPct) < 0 ? 'neg' : (Number(weekPct) === 0 ? 'neutral' : 'pos')),
    // Fix 2: anchor date for "vs Jun 2" tooltip on delta cells (ISO or null).
    weekAnchorDate: r.weekAnchorDate || (streams.combinedGain && streams.combinedGain.toDate) || null,
    // Numeric window gain (absolute streams). Powers the export's sort-by-growth
    // option and the numeric Δ column in spreadsheet exports. null = no prior
    // anchor inside the window (honest, never a fabricated 0).
    // = combinedGain.gain (the read model no longer sends weekAbs).
    weekAbs,
    // BUILD 2: signed absolute delta formatted for display (+700 / −120).
    // null when no prior anchor (honest — never a fabricated 0).
    weekAbsFormatted: weekAbs != null ? signed(weekAbs) : null,
    fastest: !!r.fastest,
    // FIX-10: forward trackingStarted from the read model so the view can render
    // "tracking began {date}" badges on rows whose first capture started mid-window.
    trackingStarted: Array.isArray(r.trackingStarted) ? r.trackingStarted : [],
    sources: Array.isArray(r.sources) ? r.sources : [],
    latestSources,
    // WU-B6: per-platform source badge labels + a shared badge for the common case.
    sourceBadges,
    sharedSourceBadge,
    spark: Array.isArray(r.spark) ? r.spark.map(Number) : [],
    // P4-1: real per-platform stream-SHARE segments (Music catalog split bar).
    // [] when the release carries no platformTotals — the view falls back to
    // the honest presence bar (equal-width "these platforms contributed"
    // segments derived from `sources` above), never a fabricated share.
    platformShares: _buildShareSegments(r.platformTotals),
  };
  if (r.isGroup !== true) return base;

  // Manual album/EP group: cumulative rollup row. Members are mapped with the
  // SAME shape (so nested rows render through the same cell renderers) and the
  // meta line becomes "<Type> · N songs" per the at-a-glance ask. Non-group
  // rows are returned above UNCHANGED — no new keys.
  const members = Array.isArray(r.members)
    ? r.members.map((m) => ({ ...mapRelease(m), groupId: r.id }))
    : [];
  const memberCount = Number(r.memberCount != null ? r.memberCount : members.length) || 0;
  const typeLabel = releaseTypeLabelOrNeutral(r.releaseType, r.title);
  return {
    ...base,
    isGroup: true,
    memberCount,
    typeLabel,
    meta: `${typeLabel} · ${memberCount} song${memberCount === 1 ? '' : 's'}`,
    members,
    // 10.6c.6(a): a manual grouping container carries no release date of its
    // own; the read model inherits the EARLIEST member's and states where it
    // came from. Forwarded verbatim (never flattened into `releaseDate` alone)
    // so a view can say "inherited from <member>" instead of presenting it as
    // the album's own recorded date. null when the parent has its own date, or
    // when no member has one either.
    releaseDateInherited: (r.releaseDateInherited && r.releaseDateInherited.date)
      ? {
        date: r.releaseDateInherited.date,
        fromTitle: r.releaseDateInherited.fromTitle || null,
      }
      : null,
  };
}

// W4: opts.asOfDate caps metric points to that date so the export report's
// Releases section reflects the selected week, not today's catalog.
// personaId is never passed — streaming is artist-level (see CLAUDE.md).
// IMPORTANT: only pass opts to the IPC call when there is an actual value —
// the dashboard-interactions test pins the no-opts call shape (rest = []).
export async function loadDiscographyVM(accountId, opts) {
  if (!accountId) return null;
  if (!window.api?.v2?.discography?.load) return null;
  const asOfDate = opts && opts.asOfDate && typeof opts.asOfDate === 'string' ? opts.asOfDate : null;
  // Export window filter: delta window in days (7 = default weekly; 0 = all-time).
  // Only forwarded when explicitly set so the no-opts call shape stays pinned.
  const windowDays = opts && Number.isInteger(opts.windowDays) && opts.windowDays >= 0 && opts.windowDays !== 7
    ? opts.windowDays
    : null;
  // summaryOnly: forward to the read model so the dashboard can avoid paying for
  // the full releases list when it only needs the 4 summary KPI cards.
  const summaryOnly = !!(opts && opts.summaryOnly);
  const ipcOpts = {};
  if (asOfDate) ipcOpts.asOfDate = asOfDate;
  if (windowDays != null) ipcOpts.windowDays = windowDays;
  if (summaryOnly) ipcOpts.summaryOnly = true;
  const raw = Object.keys(ipcOpts).length
    ? await window.api.v2.discography.load(accountId, ipcOpts)
    : await window.api.v2.discography.load(accountId);
  if (!raw) return null;
  const summary = Array.isArray(raw.summary) ? raw.summary.map(mapSummaryCard) : [];
  const rawMix = (raw.sourceMix || []);
  const mixTotal = rawMix.reduce((sum, m) => sum + Number(m.total || 0), 0);
  // Largest-remainder rounding so the displayed percentages sum to exactly 100
  // (independent Math.round can drift to 99 or 101 and leave the bar mis-filled).
  const exact = rawMix.map((m) => (mixTotal > 0 ? (Number(m.total || 0) / mixTotal) * 100 : 0));
  const floors = exact.map((v) => Math.floor(v));
  let remainder = Math.round(exact.reduce((s, v) => s + v, 0)) - floors.reduce((s, v) => s + v, 0);
  // Hand the leftover points to the entries with the largest fractional parts.
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  const pcts = floors.slice();
  for (let k = 0; k < order.length && remainder > 0; k++) { pcts[order[k].i] += 1; remainder--; }
  const sourceMix = rawMix.map((m, idx) => ({
    platformKey: m.platformKey,
    name: platformName(m.platformKey),
    hue: getPlatformMeta(m.platformKey).hue,
    total: Number(m.total || 0),
    pct: pcts[idx],
  }));

  // R2-10: the "Releases" KPI card gains a sub-line "across N platforms".
  // Fix 9: also build a "N songs · N albums" breakdown sub-label for the card.
  const platformCount = new Set(sourceMix.map((m) => basePlatform(m.platformKey))).size;

  // Compute release-type breakdown from raw releases (non-group entries only).
  const rawReleases = Array.isArray(raw.releases) ? raw.releases : [];
  let singlesCount = 0;
  let albumsCount  = 0;
  let epsCount     = 0;
  let otherCount   = 0;
  for (const r of rawReleases) {
    // Group parents are excluded (isGroup flag or memberCount > 0).
    // Item 23: the SAME effective type the labels use — an untyped row is
    // counted as "other", never silently as a single (nor labelled an album).
    const type = String(effectiveReleaseType(r.releaseType, r.title) || '').toLowerCase();
    if (r.memberCount > 0) {
      if (type === 'album') albumsCount++;
      else if (type === 'ep') epsCount++;
      else otherCount++;
      continue;
    }
    if (type === 'album')       albumsCount++;
    else if (type === 'ep')     epsCount++;
    else if (!type)             otherCount++;
    else                        singlesCount++; // single and track count as songs
  }
  // Build "81 songs · 10 albums" style compound label for the Releases KPI.
  function _releasesCompound() {
    const parts = [];
    if (singlesCount > 0) parts.push(`${singlesCount} ${singlesCount === 1 ? 'song' : 'songs'}`);
    if (epsCount     > 0) parts.push(`${epsCount} ${epsCount === 1 ? 'EP' : 'EPs'}`);
    if (albumsCount  > 0) parts.push(`${albumsCount} ${albumsCount === 1 ? 'album' : 'albums'}`);
    if (otherCount   > 0) parts.push(`${otherCount} other`);
    return parts.length ? parts.join(' · ') : null;
  }
  const releasesCompound = _releasesCompound();

  // A188 (DATA-HONESTY). The "Releases" KPI and the catalog rail state two
  // different catalog sizes on one screen — 11 beside "7 releases", "VIEW ALL
  // 7", a 7-card grid and "Showing 7 releases" — with nothing on screen
  // explaining the difference.
  //
  // Neither number is wrong and neither may be changed. The read model is
  // explicit that this KPI is the honest SONG count — every real release with
  // album/EP MEMBERS INCLUDED, minus the synthetic group parent and the hidden
  // orphan husks — and that flipping it to the visible row count "would
  // re-break the §7 DISP-2 fix" (electron/v2/read-models/discography-read-model.js
  // :979-1006). That same comment says the fix belongs HERE: "the adapter
  // contextualizes the number for album-heavy catalogs." It never did; the
  // `releasesCompound` string built just above was attached to the card and
  // rendered by nothing (`grep -rn releasesCompound renderer/` matched only
  // this file).
  //
  // So the subline NAMES BOTH DENOMINATORS, and only when they actually differ
  // — a catalog with no albums has one number, and adding a reconciliation
  // clause to it would be noise. `entryCount` is the top-level catalog entry
  // count: exactly what the rail counts, what the card grid renders and what
  // the compact table's note reports.
  const entryCount = rawReleases.length;
  const summaryWithSub = summary.map((c) => {
    if (String(c.label || '').trim().toLowerCase() === 'releases') {
      const platformPart = platformCount > 0 ? `across ${platformCount} platform${platformCount === 1 ? '' : 's'}` : null;
      const songCount = Number(c.value);
      const needsReconcile = Number.isFinite(songCount) && entryCount > 0 && songCount !== entryCount;
      const reconcilePart = needsReconcile
        ? `songs — album tracks counted individually · ${entryCount} catalog ${entryCount === 1 ? 'entry' : 'entries'}`
        : null;
      const subline = [reconcilePart, platformPart].filter(Boolean).join(' · ') || null;
      return { ...c, subline, releasesCompound, entryCount };
    }
    return c;
  });

  return {
    summary: summaryWithSub,
    sourceMix,
    releases: Array.isArray(raw.releases) ? raw.releases.map(mapRelease) : [],
    // ACC-1: top-3 of the top-level catalog, shaped like release rows so the
    // Dashboard "Top releases" section renders without the full list (present in
    // both the summaryOnly and full read-model responses).
    topReleases: Array.isArray(raw.topReleases) ? raw.topReleases.map(mapRelease) : [],
    // Item 22: Apple "X - Single"/"X - EP" duplicate rows the read model folded
    // into "X" (their platform presence merged, never double counted). 0 = none.
    foldedDuplicates: Number.isFinite(Number(raw.foldedDuplicates)) ? Number(raw.foldedDuplicates) : 0,
  };
}

// §3.3: format the release-detail summary cards like the discography summary
// cards. The read model returns { label, value:number, delta:number, deltaPct }.
// value → formatFullNumber (was raw String(74217)); delta → a signed "+1,883 this
// week (+0.6%)" string via signed()/pctLabel; deltaTone from the sign (was always
// green). null value → "—"; null delta → no delta line (honest, never a bare dash).
function mapDetailSummary(c, latestCaptureIso) {
  const value = c.value != null && Number.isFinite(Number(c.value))
    ? `${_lifetimeLead(c)}${formatFullNumber(Number(c.value))}`
    : (c.value != null ? String(c.value) : '—');
  let delta = null;
  if (c.delta != null) {
    const pct = pctLabel(c.deltaPct);
    // numbers-17: combined gain wording from combinedGain (see mapSummaryCard);
    // the anchor-span helper is only the fallback for a card without it.
    const w = _cardDeltaWords(c, latestCaptureIso);
    delta = pct ? `${w.abs} ${w.suffix} (${pct})` : `${w.abs} ${w.suffix}`;
  }
  return {
    label: c.label,
    value,
    delta,
    deltaTone: c.delta == null ? null : (Number(c.delta) < 0 ? 'neg' : 'pos'),
    // §2: a card whose value is absent (null → "—") is hideable. The view drops
    // these so the row never shows an em-dash KPI; when only "Total streams"
    // survives the view promotes it to a wide hero card spanning the row.
    isEmpty: c.value == null || value === '—',
  };
}

function cell(v) {
  if (v == null || v === '') return '—';
  return typeof v === 'number' ? formatFullNumber(v) : String(v);
}

// ── CONTRACT 1-VM: demographics/geo/signals VM builders ─────────────────────
// Transforms the new fields returned by the updated loadReleaseDetail read-model
// (demographics|null, geo|null, signals[], availability) into formatted view-model
// keys. All number→string formatting lives here; the view only renders.
// ARTIST-LEVEL — these are account-scoped, never release-scoped.

// Per-bucket gender hue (oklch chroma axis): male=250, female=340, nonbinary=150,
// anything else → 'var(--text-3)' sentinel so the view can paint a grey swatch.
const GENDER_HUES = {
  male: 250,
  female: 340,
  nonbinary: 150,
  'non-binary': 150,
};

function genderHue(bucket) {
  const key = String(bucket || '').toLowerCase().trim();
  return Object.prototype.hasOwnProperty.call(GENDER_HUES, key) ? GENDER_HUES[key] : 'var(--text-3)';
}

// Map raw DB bucket strings (camelCase / lowercase / hyphenated) to presentable
// display labels. The DB stores whatever the platform reported; this is the
// single canonical mapping for the renderer.
const GENDER_LABELS = {
  male:        'Male',
  female:      'Female',
  nonbinary:   'Non-binary',
  'non-binary':'Non-binary',
  nonBinary:   'Non-binary',
  other:       'Other',
  unspecified: 'Unspecified',
  unknown:     'Unspecified',
  '':          'Unspecified',
};

function genderLabel(bucket) {
  const raw = String(bucket || '');
  if (Object.prototype.hasOwnProperty.call(GENDER_LABELS, raw)) return GENDER_LABELS[raw];
  // Also check lowercased in case of unknown casing variants.
  const lo = raw.toLowerCase().trim();
  if (Object.prototype.hasOwnProperty.call(GENDER_LABELS, lo)) return GENDER_LABELS[lo];
  // Title-case as last resort (never expose raw camelCase tokens).
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

// Static platform capability matrix (streaming-data-matrix.md, single source of truth
// for adapter logic). `true` = provides, `false` = doesn't provide, 'partial'/'us-only'
// = partial/conditional.
const CAPABILITY = {
  spotify:     { demographics: true,  geoCountry: true,       geoCity: true,        note: null },
  apple:       { demographics: true,  geoCountry: true,       geoCity: true,        note: null },
  applemusic:  { demographics: true,  geoCountry: true,       geoCity: true,        note: null },
  amazon:      { demographics: false, geoCountry: true,       geoCity: 'partial',   note: "Amazon doesn't provide demographics" },
  pandora:     { demographics: true,  geoCountry: 'us-only',  geoCity: 'us-only',   note: 'Pandora is US-only' },
  youtube:     { demographics: true,  geoCountry: true,       geoCity: false,       note: null },
  youtubemusic:{ demographics: true,  geoCountry: true,       geoCity: false,       note: null },
};

function getCap(platformKey) {
  const base = basePlatform(platformKey);
  return CAPABILITY[base] || { demographics: true, geoCountry: true, geoCity: true, note: null };
}

// Known signal key → {label, tone} map from the contract.
const SIGNAL_KEY_MAP = {
  saves:           { label: 'Saves',                      tone: null },
  saves28d:        { label: 'Saves (28d)',                tone: null },
  listeners28d:    { label: 'Listeners (28d)',            tone: null },
  interactivePlays:{ label: 'Interactive plays',          tone: null },
  playlistAdds:    { label: 'Playlist adds',              tone: null },
  superListeners:  { label: 'Super listeners',            tone: null },
  sourceActivePct: { label: 'Source · active',            tone: null, suffix: '%' },
  shazams:         { label: 'Shazams',                    tone: null },
  radioSpins:      { label: 'Radio spins',                tone: null },
  purchases:       { label: 'Purchases (iTunes)',         tone: null },
  videoViews:      { label: 'Video views',                tone: null },
  canvasViews:     { label: 'Canvas views',               tone: null },
  voiceRequests:   { label: 'Alexa voice requests',       tone: null },
  dailyVoiceIndex: { label: 'Daily Voice Index',          tone: 'good' },
  fans:            { label: 'Fans',                       tone: null },
  superfans:       { label: 'Superfans',                  tone: null },
  thumbsUp:        { label: 'Thumbs up',                  tone: 'good' },
  thumbsDown:      { label: 'Thumbs down',                tone: 'bad' },
  stationAdds:     { label: 'Station adds',               tone: null },
};

function titleCase(s) {
  return String(s || '').replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim()
    .replace(/_/g, ' ');
}

function signalMeta(key) {
  if (Object.prototype.hasOwnProperty.call(SIGNAL_KEY_MAP, key)) return SIGNAL_KEY_MAP[key];
  return { label: titleCase(key), tone: null };
}

function formatSignalValue(value, key) {
  if (value == null) return null;
  const v = String(value);
  // Numeric values get formatted; short strings (e.g. "On Fire") pass through.
  const n = Number(value);
  if (Number.isFinite(n)) {
    if (SIGNAL_KEY_MAP[key] && SIGNAL_KEY_MAP[key].suffix === '%') return fmtPct(n);
    return formatFullNumber(n);
  }
  return v;
}

// Normalize an array of gender buckets so their `pct` values sum to 100 for the
// stacked bar fill — rounding errors (e.g. 64+35=99) leave a visible gap at the
// right end. `normFrac` carries the normalized 0..1 fraction for the bar track
// width while `pctLabel` keeps the TRUE reported percentage so the printed label
// is honest and never rounds up to fill. Suppressed buckets (pct:null) carry
// normFrac:null and are rendered as 0-width segments, visually distinct (no fill).
function _normalizeGenderPcts(genderRaw) {
  const nonNull = genderRaw.filter((g) => g.pct != null);
  const sum = nonNull.reduce((s, g) => s + Number(g.pct), 0);
  return genderRaw.map((g) => {
    if (g.pct == null) return { ...g, normFrac: null };
    // Normalize each bucket's fraction against the real sum (not 100) so the bar
    // always fills the track. A sum of 0 (degenerate/all-zero non-null) → equal
    // fractions across non-null buckets so the bar fills rather than stays empty.
    const frac = sum > 0 ? Number(g.pct) / sum : (nonNull.length > 0 ? 1 / nonNull.length : 0);
    return { ...g, normFrac: frac };
  });
}

// 2026-09-24 optimize-16 (Small L item 1) — canonical youngest→oldest age-
// bucket order. The read model orders age buckets by a numeric-prefix sort
// (electron/v2/read-models/discography-read-model.js `_ageSortKey`) that
// doesn't recognize '<18' / 'under 18' (no leading digit → falls to the
// "unparsed" rank), so that bucket used to land AFTER '18-24' etc. This is
// the renderer's own defensive sort so the display order is correct even if
// upstream ordering regresses. Robust to '-', en dash '–', em dash '—' as the
// range separator (we only look for the first digit run, not the separator),
// and to '45+' / '65+' open-ended top buckets. 'unknown' / 'not specified'
// buckets always sort last; never inserted, never fabricated — only reordered.
const _AGE_UNKNOWN_RANK = 1e6;
const _AGE_FALLBACK_RANK = 1e5; // no digits and not flagged unknown — keep near the end, before "unknown"
function _ageSortKey(rawLabel) {
  const s = String(rawLabel || '').trim().toLowerCase();
  if (!s) return _AGE_FALLBACK_RANK;
  if (/unknown|not specified|not-specified|n\/a/.test(s)) return _AGE_UNKNOWN_RANK;
  if (/^(under|<)\s*\d+/.test(s)) return -1; // "<18" / "under 18" sorts first
  const m = s.match(/\d+/);
  return m ? Number(m[0]) : _AGE_FALLBACK_RANK;
}
export function sortAgeBuckets(rows) {
  if (!Array.isArray(rows)) return rows;
  return rows.slice().sort((a, b) => {
    const al = a && a.bucket != null ? a.bucket : (a && a.label);
    const bl = b && b.bucket != null ? b.bucket : (b && b.label);
    const ak = _ageSortKey(al);
    const bk = _ageSortKey(bl);
    return ak !== bk ? ak - bk : String(al || '').localeCompare(String(bl || ''));
  });
}

// Pick the age-bar axis ceiling: the smallest of the coarse, familiar scales
// (0–25 / 0–50 / 0–100) that fits the largest bucket. The bar width then IS the
// true percentage on that labeled scale — a 26% bucket draws at 26/50 of the
// track. Bars are never stretched relative to the max bucket: the user
// explicitly rejected that ("I don't want it to read 100% cuz it's NOT 100% —
// the percentage needs to match what the bar looks like").
function _ageAxisMax(maxPct) {
  if (maxPct <= 25) return 25;
  if (maxPct <= 50) return 50;
  return 100;
}

// FIX 2 + FIX 3: shape an audience-change bucket array (Spotify 28-day listener
// movement) into the VM rows the view renders. Used for BOTH the merged slice
// and each per-platform slice so the view's audience-change block can follow the
// active tab. Buckets are COUNTS (pct null by contract) → formatted listener
// strings; null counts → '—'. FIX 3: buckets are sorted into the canonical
// dashboard order (Reactivated / New active / New listeners); unknown buckets
// fall after the known ones, preserving their relative (stable) order. A
// null/empty input → [] (the view then renders nothing — honest empty).
const CHANGE_BUCKET_ORDER = ['Reactivated', 'New active', 'New listeners'];
function _shapeAudienceChange(rawChange) {
  if (!Array.isArray(rawChange) || !rawChange.length) return [];
  const rank = (label) => {
    const idx = CHANGE_BUCKET_ORDER.indexOf(String(label || ''));
    return idx === -1 ? CHANGE_BUCKET_ORDER.length : idx;
  };
  return rawChange
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      const rd = rank(a.c.bucket) - rank(b.c.bucket);
      return rd !== 0 ? rd : a.i - b.i; // stable for ties / unknown buckets
    })
    .map(({ c }) => ({
      label: String(c.bucket || ''),
      listeners: c.listeners != null ? formatFullNumber(c.listeners) : '—',
      listenersRaw: c.listeners != null ? Number(c.listeners) : null,
    }));
}

// Build the demographics VM from the read-model demographics object.
// Returns null when demographics is null (honest empty).
function mapDemographicsVM(demographics, availability) {
  if (!demographics) return null;

  // Gender: map each bucket to {label, pct, pctLabel, normFrac, hue}
  // pct:null means platform-suppressed — must NOT be coerced to 0.
  // normFrac is the bar-fill fraction normalized to sum to 1.0 across non-null
  // buckets so the stacked bar always spans the full track width.
  const genderRawMerged = Array.isArray(demographics.gender) ? demographics.gender : [];
  const gender = _normalizeGenderPcts(genderRawMerged).map((g) => ({
    label: genderLabel(g.bucket),
    pct: g.pct != null ? Number(g.pct) : null,
    pctLabel: g.pct != null ? fmtPct(Number(g.pct)) : '—',
    normFrac: g.normFrac,
    hue: genderHue(g.bucket),
    listeners: g.listeners != null ? formatFullNumber(g.listeners) : null,
  }));

  // Age: bar width = TRUE percentage on a coarse labeled axis (0–25/0–50/0–100
  // via _ageAxisMax) — the fill matches the printed % so the chart reads
  // honestly. ageScaleMax is surfaced so the view captions the scale.
  // pct:null means platform-suppressed — must NOT be coerced to 0.
  const ageRaw = sortAgeBuckets(Array.isArray(demographics.age) ? demographics.age : []);
  const mergedMaxPct = ageRaw.reduce((m, a) => Math.max(m, a.pct != null ? Number(a.pct) : 0), 0) || 1;

  // Fix 4: compute a SHARED age axis across ALL platform tabs so that bars on
  // "Spotify" and "Apple" tabs use the same scale as the merged view.
  // Pick the largest max across merged + per-platform age arrays.
  const allPlatformAges = Array.isArray(demographics.platforms)
    ? demographics.platforms.map((p) => Array.isArray(p.age) ? p.age : [])
    : [];
  const globalAgeMax = allPlatformAges.reduce((m, pAge) =>
    Math.max(m, pAge.reduce((mm, a) => Math.max(mm, a.pct != null ? Number(a.pct) : 0), 0)),
    mergedMaxPct
  );
  const ageScaleMax = _ageAxisMax(globalAgeMax);
  const age = ageRaw.map((a) => ({
    label: String(a.bucket || ''),
    // Always show the true audience %. The listener count is preserved on
    // `listeners` for secondary display.
    pctLabel: a.pct != null ? fmtPct(Number(a.pct)) : '—',
    listeners: a.listeners != null ? formatFullNumber(a.listeners) : null,
    fillPct: a.pct != null ? Math.round((Number(a.pct) / ageScaleMax) * 100) : 0,
    isMax: a.pct != null && Number(a.pct) === mergedMaxPct,
  }));

  // Source glyphs: base keys that provided demographics
  const sourceGlyphs = Array.isArray(demographics.sources) ? demographics.sources : [];

  // Availability note: "From <glyphs> · <Platform> doesn't provide demographics."
  const missing = availability && Array.isArray(availability.demographics?.missing)
    ? availability.demographics.missing
    : [];
  let note = '';
  if (missing.length) {
    const missingNames = missing.map((k) => getPlatformMeta(k).name).join(', ');
    note = `${missingNames} ${missing.length === 1 ? "doesn't" : "don't"} provide demographics.`;
  }

  // §2: which "Not provided" demographic cards to surface — ONLY the platforms
  // actually in the artist's catalog that can't report demographics. The read
  // model's availability.demographics.missing IS that catalog-scoped set (it's
  // capability × catalog platforms with a metric point). The view's not-provided
  // cards (Amazon/Pandora) render only when their base key is in this list, so a
  // catalog without Amazon never shows a phantom "Amazon doesn't provide" card.
  const notProvided = missing.map((k) => basePlatform(k));

  // Audience segments: shape raw [{bucket, pct}] into [{label, pct, pctLabel, normFrac, color}]
  // segments are compositions — sum to 100% — so normFrac is computed the same way as gender.
  // Canonical segment colors: Monthly active = chart-1, Previously active = chart-3, Programmed = chart-5.
  const SEGMENT_COLORS = {
    'monthly active':    'var(--chart-1)',
    'previously active': 'var(--chart-3)',
    'programmed':        'var(--chart-5)',
    // Amazon fan tiers (see release-detail view: Super fans = chart-2, Fans (other) = chart-4)
    'super fans':        'var(--chart-2)',
    'fans (other)':      'var(--chart-4)',
  };
  function segmentColor(bucket) {
    const key = String(bucket || '').toLowerCase().trim();
    return SEGMENT_COLORS[key] || 'var(--bg-3)';
  }
  function _normalizeSegmentPcts(segsRaw) {
    // Same normalization logic as _normalizeGenderPcts: fill track even when pcts
    // don't sum to exactly 100 due to rounding.
    const nonNull = segsRaw.filter((s) => s.pct != null);
    const sum = nonNull.reduce((acc, s) => acc + Number(s.pct), 0);
    return segsRaw.map((s) => {
      if (s.pct == null) return { ...s, normFrac: null };
      const frac = sum > 0 ? Number(s.pct) / sum : (nonNull.length > 0 ? 1 / nonNull.length : 0);
      return { ...s, normFrac: frac };
    });
  }
  const segmentsRawMerged = Array.isArray(demographics.segments) ? demographics.segments : [];
  // segmentsListenerTotal: sum of all .listeners values when the buckets carry raw
  // listener counts (Amazon fan-tier segments). Used for the donut center label.
  // null when none of the buckets carry listener data (Spotify pct-only segments).
  function _segListenerTotal(rawSegs) {
    const withL = rawSegs.filter((s) => s.listeners != null);
    if (withL.length === 0) return null;
    const total = withL.reduce((acc, s) => acc + Number(s.listeners), 0);
    return total > 0 ? total : null;
  }
  const segments = _normalizeSegmentPcts(segmentsRawMerged).map((s) => ({
    label: String(s.bucket || ''),
    pct: s.pct != null ? Number(s.pct) : null,
    pctLabel: s.pct != null ? fmtPct(Number(s.pct)) : '—',
    normFrac: s.normFrac,
    color: segmentColor(s.bucket),
    listeners: s.listeners != null ? Number(s.listeners) : null,
  }));
  const segmentsListenerTotal = _segListenerTotal(segmentsRawMerged);

  // Per-platform breakdowns: shape each platform's own gender/age/segments arrays.
  // Fix 4: use the shared ageScaleMax so all tabs align on the same coarse axis.
  const platformsVM = Array.isArray(demographics.platforms)
    ? demographics.platforms.map((p) => {
        const pAge = sortAgeBuckets(Array.isArray(p.age) ? p.age : []);
        // pMaxPct is still needed for isMax marking, but axis is shared.
        const pMaxPct = pAge.reduce((m, a) => Math.max(m, a.pct != null ? Number(a.pct) : 0), 0) || 1;
        const pAgeScaleMax = ageScaleMax; // Fix 4: shared axis
        const pGenderRaw = Array.isArray(p.gender) ? p.gender : [];
        const pSegmentsRaw = Array.isArray(p.segments) ? p.segments : [];
        const pSegments = _normalizeSegmentPcts(pSegmentsRaw).map((s) => ({
          label: String(s.bucket || ''),
          pct: s.pct != null ? Number(s.pct) : null,
          pctLabel: s.pct != null ? fmtPct(Number(s.pct)) : '—',
          normFrac: s.normFrac,
          color: segmentColor(s.bucket),
          listeners: s.listeners != null ? Number(s.listeners) : null,
        }));
        const pSegListenerTotal = _segListenerTotal(pSegmentsRaw);
        return {
          platformKey: p.platformKey,
          gender: _normalizeGenderPcts(pGenderRaw).map((g) => ({
            label: genderLabel(g.bucket),
            pct: g.pct != null ? Number(g.pct) : null,
            pctLabel: g.pct != null ? fmtPct(Number(g.pct)) : '—',
            normFrac: g.normFrac,
            hue: genderHue(g.bucket),
            listeners: g.listeners != null ? formatFullNumber(g.listeners) : null,
          })),
          age: pAge.map((a) => ({
            label: String(a.bucket || ''),
            // Always show true audience % as the label (not listener count).
            pctLabel: a.pct != null ? fmtPct(Number(a.pct)) : '—',
            listeners: a.listeners != null ? formatFullNumber(a.listeners) : null,
            // Honest width: true pct on the coarse labeled axis (see _ageAxisMax).
            fillPct: a.pct != null ? Math.round((Number(a.pct) / pAgeScaleMax) * 100) : 0,
            isMax: a.pct != null && Number(a.pct) === pMaxPct,
          })),
          segments: pSegments,
          segmentsListenerTotal: pSegListenerTotal,
          ageScaleMax: pAgeScaleMax,
          capturedAt: p.capturedAt || null,
        };
      })
    : [];

  // Fix 3: caption when merged across multiple platforms.
  const platformCount = Array.isArray(demographics.platforms) ? demographics.platforms.length : 0;
  const weightedNote = platformCount > 1 ? 'Weighted across platforms by listeners' : null;

  // Audience change (Spotify, 28-day): listener-movement COUNTS. pct is null by
  // contract, so the VM carries ONLY formatted counts — the view renders honest
  // numbers, never percentage bars. A bucket with a null listener count → '—'.
  // FIX 3: the audience read model returns these buckets ALPHABETICALLY (New
  // active, New listeners, Reactivated). _shapeAudienceChange sorts them into the
  // canonical dashboard order — Reactivated, New active, New listeners — so the
  // display matches the dashboard. Unknown buckets fall after the known ones,
  // preserving their relative (stable) order. [] when no platform reported it.
  const audienceChange = _shapeAudienceChange(demographics.audienceChange);

  // FIX 2: attach the per-platform audienceChange to EACH platform slice so the
  // view's audience-change block can follow the active platform tab instead of
  // always showing the merged (top-level) value. The per-platform raw counts ride
  // on demographics.platforms[].audienceChange, sourced directly from the
  // release-detail read model's own raw per-platform shape (this function's
  // sole remaining caller as of S7-A3 — the retired loadAudienceForDiscographyVM
  // used to feed this same field via _audiencePlatformToDemoFormat's
  // translation, now deleted); a non-Spotify platform with no audience-change
  // yields [], and the view's block already gates on ≥1 non-null count, so it
  // renders nothing for that tab.
  const platformsVMWithChange = platformsVM.map((pvm) => {
    const srcPlat = Array.isArray(demographics.platforms)
      ? demographics.platforms.find((p) => p.platformKey === pvm.platformKey)
      : null;
    return { ...pvm, audienceChange: _shapeAudienceChange(srcPlat ? srcPlat.audienceChange : null) };
  });

  return { gender, age, ageScaleMax, sourceGlyphs, note, notProvided, platforms: platformsVMWithChange, segments, segmentsListenerTotal, weightedNote, audienceChange };
}

// Build the geo VM from the read-model geo object.
// Returns null when geo is null.
// ASYNC: awaits the map instrument's gazetteer (components/geo-map.js
// `whenCityIndexReady`/`cityCountry`) to attribute each city to its ISO-2
// country; it runs at adapter time so the VM carries countryCode
// on each city and the view can filter synchronously (no post-render re-render
// needed). Falls back gracefully when the import fails (tests / SSR).
async function mapGeoVM(geo, availability) {
  if (!geo) return null;

  // Canonicalize FIRST: platforms disagree about country identity (Amazon
  // writes ISO-2-as-name, Apple ISO-3 + full name, Spotify proper names), so
  // the raw rows contain the same country several times with split counts
  // ("US 1,602" + "United States 1,200"). canonicalizeCountries merges by
  // ISO-2, sums listeners, recomputes share %, and resolves display names that
  // match the world map's data-name keys.
  // Pandora ZIP3 sub-regional rows (name like "ZIP3-660") are US postal-prefix
  // aggregates, not countries — the release-detail read model filtered them but
  // the discography audience path loads geo through a different channel, so the
  // guard must live here too (it leaked "ZIP3-660 · 3.2%" into the country list
  // and skewed every share).
  const rawCountries = (Array.isArray(geo.countries) ? geo.countries : [])
    .filter((c) => !(c && typeof c.name === 'string' && /^ZIP3-/i.test(c.name)));
  const canonical = canonicalizeCountries(rawCountries);
  // FIX-4: compute TRUE share as the denominator (honest-bar rule). Previously
  // bars were scaled to the top country (stretch-to-max), violating the house
  // rule that bars must represent true %. Now barPct = listeners / totalListeners
  // so the bar width matches the pctLabel beside it.
  const totalListeners = canonical.reduce((s, c) => s + (c.listeners != null ? Number(c.listeners) : 0), 0);
  const countries = canonical.map((c) => ({
    name: String(c.name || ''),
    // iso2: the canonical ISO-2 code for this country (from canonicalizeCountries).
    // Exposed in the VM so renderGeoSidePanel can match city.countryCode against
    // the selected country without calling iso2Of() in view code.
    iso2: c.code || null,
    listeners: c.listeners != null ? formatFullNumber(c.listeners) : '—',
    listenersRaw: c.listeners != null ? Number(c.listeners) : 0,
    // Share of the merged listener total ("58.9%") — the side list's right column.
    pctLabel: c.sharePct != null ? fmtPct(c.sharePct) : '—',
    // True % share for the bar width — honest-bar rule: denominator is total
    // listeners across all rendered countries. Small floor (0.5) so a nonzero
    // share is always at least minimally visible.
    barPct: totalListeners > 0 && c.listeners != null
      ? Math.max(0.5, (Number(c.listeners) / totalListeners) * 100)
      : 0,
    activePctLabel: c.activePct != null ? fmtPct(Number(c.activePct)) : '—',
    activeListeners: c.activeListeners != null ? formatFullNumber(c.activeListeners) : '—',
    // Avg Daily Listeners (Apple, rides free) — a muted secondary "~N/day" chip.
    // null (no chip) when absent; never fabricated. Spotify rows lack it → no chip.
    adl: c.activeListeners != null ? formatFullNumber(c.activeListeners) : null,
    adlRaw: c.activeListeners != null ? Number(c.activeListeners) : null,
  }));

  // Build the raw city list first (for pin data and fallback).
  const rawCities = Array.isArray(geo.cities) ? geo.cities.map((c) => ({
    name: String(c.name || ''),
    region: c.region ? String(c.region) : '',
    listeners: c.listeners != null ? formatFullNumber(c.listeners) : '—',
    listenersRaw: c.listeners != null ? Number(c.listeners) : 0,
    // countryCode defaults to null; enriched below via the gazetteer (cityCountry).
    countryCode: null,
    // Per-city ADL (Apple) — muted "~N/day" chip; null when absent.
    adl: c.activeListeners != null ? formatFullNumber(c.activeListeners) : null,
    adlRaw: c.activeListeners != null ? Number(c.activeListeners) : null,
  })) : [];

  // Attribute each city to its ISO-2 country through the map instrument's own
  // resolver (components/geo-map.js `cityCountry`, over the GeoNames gazetteer
  // via resolve-city.js — the one city dataset), so city→country attribution
  // matches the map pins. 2026-09-24 optimize-16 C2: replaces the retired
  // data/world-cities.js + matchCities path; per-row (a US and a UK "Portland"
  // no longer share one answer) and a cross-country name tie stays null.
  let cities = rawCities;
  if (rawCities.length) {
    try {
      const { whenCityIndexReady, cityCountry } = await import('../components/geo-map.js');
      try { await whenCityIndexReady(); } catch (_) { /* captured codes/states still answer */ }
      const src = Array.isArray(geo.cities) ? geo.cities : [];
      cities = rawCities.map((c, i) => {
        const raw = src[i] || {};
        const code = raw.code || raw.countryCode || null;
        return { ...c, countryCode: cityCountry({ name: c.name, code, region: c.region }) };
      });
    } catch (_) {
      // gazetteer unavailable (tests / SSR) — cities keep countryCode: null.
      // The side panel shows the honest "no city data" empty state for any
      // selected country, which is correct behavior for the fallback path.
    }
  }

  // §3.5: forward the per-platform source base keys the read model computes
  // (geo.countrySources / geo.citySources — see discography-read-model.js:683)
  // so the view can show source glyphs next to the geo section title. These are
  // base platform keys (e.g. 'spotify', 'apple'); [] when absent (honest empty).
  const sources = Array.isArray(geo.countrySources) ? geo.countrySources : [];
  const citySources = Array.isArray(geo.citySources) ? geo.citySources : [];

  // City-level availability note
  let note = '';
  if (availability && availability.geoCity) {
    const { missing = [], partial = [] } = availability.geoCity;
    const parts = [];
    if (partial.length) {
      const partialNotes = partial.map((k) => {
        const cap = getCap(k);
        return cap.note || `${getPlatformMeta(k).name} partial`;
      });
      parts.push(...partialNotes);
    }
    if (missing.length) {
      const missingNames = missing.map((k) => getPlatformMeta(k).name).join(', ');
      parts.push(`${missingNames} ${missing.length === 1 ? "doesn't" : "don't"} provide city data.`);
    }
    if (parts.length) note = parts.join(' \u00B7 ');
  }

  // Fix 6: surface Pandora ZIP3 rows as "US metros (Pandora)" sub-list.
  // The metro name lookup is synchronous (the map is bundled inline).
  let zip3Metros = null;
  if (Array.isArray(geo.zip3Metros) && geo.zip3Metros.length) {
    try {
      const { zip3ToMetro } = await import('../data/pandora-zip3-metros.js');
      const topZip3 = geo.zip3Metros[0]?.listeners || 0;
      zip3Metros = geo.zip3Metros.map((z) => {
        const { metro, zip3 } = zip3ToMetro(z.name);
        return {
          zip3,
          metro,
          listeners: z.listeners != null ? formatFullNumber(z.listeners) : '—',
          listenersRaw: z.listeners || 0,
          barFrac: topZip3 > 0 && z.listeners != null ? Math.max(0.02, z.listeners / topZip3) : 0,
        };
      });
    } catch (_) {
      // pandora-zip3-metros.js unavailable in test/SSR contexts — omit sub-list.
    }
  }

  return { countries, cities, note, sources, citySources, zip3Metros };
}

// Build the signals VM from the read-model signals array.
// Returns [] when signals is empty or absent.
function mapSignalsVM(signals) {
  if (!Array.isArray(signals) || !signals.length) return [];
  return signals
    .map((sig) => {
      const platformKey = String(sig.platformKey || '');
      const name = getPlatformMeta(platformKey).name;
      const metrics = Array.isArray(sig.metrics) ? sig.metrics
        .map((m) => {
          const meta = signalMeta(m.key);
          const value = formatSignalValue(m.value, m.key);
          if (value == null) return null;
          return { label: m.label || meta.label, value, tone: m.tone || meta.tone || null };
        })
        .filter(Boolean) : [];
      if (!metrics.length) return null;
      return { platformKey, name, metrics, note: sig.note || null };
    })
    .filter(Boolean);
}

// Platform display labels for the discovery VM.
const SOURCE_PLATFORM_LABELS = {
  spotify:     'Spotify',
  apple:       'Apple Music',
  applemusic:  'Apple Music',
  amazon:      'Amazon Music',
  pandora:     'Pandora',
};

function sourcePlatformLabel(platformKey) {
  const base = basePlatform(platformKey);
  return SOURCE_PLATFORM_LABELS[base] || getPlatformMeta(platformKey).name || platformKey;
}

// §3.7: humanize the release-detail table `source` column. The read model's
// `source` is the release_metric_points provenance — a bare token ('imported' |
// 'api' | 'manual' | 'scrape' | 'csv') OR an already-friendly composite string
// (e.g. "CSV · 2d ago" from a richer provenance writer). Bare tokens get a
// title-cased human label; anything that already reads as a sentence (contains a
// space or a separator) passes through untouched. null/'' → '—' (honest empty).
const SOURCE_PROVENANCE_LABELS = {
  imported: 'Imported CSV',
  csv: 'Imported CSV',
  api: 'Official API',
  manual: 'Manual entry',
  scrape: 'Captured',
  scraped: 'Captured',
  passive: 'Passive capture',
  // 'extension' is the legacy NULL sentinel written by migration 009 for rows
  // that pre-date the source_origin column. Map it to a user-facing label rather
  // than title-casing the raw token ("Extension") which has no meaning to users.
  extension: 'Capture sync',
  capture: 'Capture sync',
};
function sourceToLabel(source, platformKey, label) {
  if (source == null) return '—';
  const raw = String(source).trim();
  if (!raw) return '—';
  if (sourceIsCapture(platformKey, raw, label)) return SOURCE_PROVENANCE_LABELS.capture;
  // Composite/already-humanized strings (have a space or a separator) pass through.
  if (/[\s·•|/-]/.test(raw)) return raw;
  const key = raw.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(SOURCE_PROVENANCE_LABELS, key)) {
    return SOURCE_PROVENANCE_LABELS[key];
  }
  // Unknown single token → title-case it (e.g. "spotify" → "Spotify").
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/**
 * shapeDiscovery(sourcesVM) → discovery VM contract
 *
 * Shapes the raw { platforms } response from loadSources into the `discovery`
 * VM consumed by the release-detail view (INT-3).
 *
 * Contract:
 *   { platforms: [{ platformKey, label, available, note, segments }] }
 *
 * Pandora → available:false, note:'Pandora source is per-track only'
 * No rows for a platform → honest empty (available:false, note:'needs a few more days')
 * Empty sourcesVM / null → { platforms: [] }
 */
export function shapeDiscovery(sourcesVM) {
  if (!sourcesVM || !Array.isArray(sourcesVM.platforms)) return { platforms: [] };

  return {
    platforms: sourcesVM.platforms.map((p) => {
      const base = basePlatform(p.platformKey);
      if (base === 'pandora') {
        return {
          platformKey: p.platformKey,
          label: sourcePlatformLabel(p.platformKey),
          available: false,
          note: 'Pandora source is per-track only',
          segments: [],
        };
      }
      const hasSegments = Array.isArray(p.segments) && p.segments.length > 0;
      // Normalize segment pcts to sum to 100 so the stacked bar always fills
      // the full track width. Labels continue to carry the TRUE source % so the
      // user sees the honest share. Rounding errors (segments summing to 98 or
      // 102 from the read model) are absorbed here in the adapter, not the view.
      let normalizedSegments = [];
      if (hasSegments) {
        const rawSegs = p.segments.filter((s) => s.pct != null);
        const pctSum = rawSegs.reduce((sum, s) => sum + Math.max(0, Number(s.pct) || 0), 0);
        normalizedSegments = p.segments.map((s) => {
          const rawPct = Math.max(0, Number(s.pct) || 0);
          // normPct: segment's share of the bar track (0-100, scaled so segments
          // sum to exactly 100). Honest null/0 segments stay 0.
          const normPct = pctSum > 0 ? (rawPct / pctSum) * 100 : 0;
          return { source: s.source, pct: rawPct, normPct };
        });
      }
      return {
        platformKey: p.platformKey,
        label: sourcePlatformLabel(p.platformKey),
        available: hasSegments,
        note: hasSegments ? null : 'needs a few more days',
        segments: normalizedSegments,
      };
    }),
  };
}

// §3.4: format an ISO weekly-history instant to "Jun 10" (year appended only when
// the capture's year ≠ the current year, e.g. "Jun 10, 2025"). A non-ISO / already
// pre-formatted label (e.g. "As of May 18") passes through untouched so a string
// label isn't mangled. UTC framing matches the read model's capture instants.
function historyWeekLabel(week) {
  if (week == null) return '—';
  const raw = String(week);
  const d = new Date(raw.length <= 10 ? `${raw}T00:00:00Z` : raw);
  if (Number.isNaN(d.getTime())) return raw;
  const opts = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (d.getUTCFullYear() !== new Date().getUTCFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
}

// §3.8: weekly-delta anomaly guard. A weekly cumulative delta that is impossible
// against the lifetime total — total === 0 with a negative week, or |week| > total
// (a snapshot/recount correction where the latest sync re-baselined lower) — is
// suppressed: the chip shows '—' with a "Recount correction in latest sync" title
// instead of a misleading red drop. Otherwise the week renders as a signed string
// with a sign-derived tone. Accepts numeric (read-model) or pre-formatted-string
// week values; non-numeric strings pass through with a sign-leading tone.
// Fix 2: anchorDateIso optional — formats as "vs Jun 2" tooltip when provided.
function _anchorLabel(isoStr) {
  if (!isoStr) return null;
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return null;
    return 'vs ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch (_) {
    return null;
  }
}

// Parse an ISO date / datetime to UTC ms (YYYY-MM-DD gets a midnight-Z frame so a
// bare date isn't shifted by the local zone). Returns NaN when unparseable.
function _isoMs(isoStr) {
  if (!isoStr) return NaN;
  const s = String(isoStr).length <= 10 ? `${isoStr}T00:00:00Z` : String(isoStr);
  const t = new Date(s).getTime();
  return Number.isNaN(t) ? NaN : t;
}

// Task #7 / numbers-17 F-U4 (fallback when no combinedGain): derive the VISIBLE delta-suffix from the real
// span between the two readings, never a hardcoded "this week":
//   • span of exactly 7 days → "this week"
//   • any other known span   → "since {Mon D}" (the anchor date, in words)
//   • no anchor / no latest  → "since the earlier reading" (a span we cannot
//                              state is not called a week)
function _deltaSpanSuffix(anchorIso, latestIso) {
  const a = _isoMs(anchorIso);
  const l = _isoMs(latestIso);
  if (!Number.isFinite(a) || !Number.isFinite(l) || l < a) return 'since the earlier reading';
  const days = Math.round((l - a) / DAY_MS);
  if (days === 7) return 'this week';
  const md = new Date(a).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `since ${md}`;
}

// numbers-17 F-U4 r2: the card delta's wording. With a combinedGain the span is
// the range of each included service's OWN span ("over 7–9 days"; "this week"
// only when every span is the window), partial coverage says "N of M services",
// and a rounded service (YouTube Music) makes the sum "≈". Without one, the
// anchor-span fallback applies.
function _cardDeltaWords(c, latestIso) {
  const g = c && c.combinedGain && typeof c.combinedGain === 'object' ? c.combinedGain : null;
  const hasGain = g && typeof g.gain === 'number' && Number.isFinite(g.gain);
  if (!hasGain) return { abs: signed(c.delta), suffix: _deltaSpanSuffix(c.anchorDate, latestIso) };
  const cov = g.coverage;
  const partial = cov && Number.isInteger(cov.n) && Number.isInteger(cov.of) && cov.n < cov.of;
  const r = g.spanRange;
  let span;
  if (g.everySpanIsWindow) span = 'this week';
  else if (r && Number.isFinite(r.min) && Number.isFinite(r.max)) {
    span = r.min === r.max ? `over ${r.min} ${r.min === 1 ? 'day' : 'days'}` : `over ${r.min}\u2013${r.max} days`;
  } else span = _deltaSpanSuffix(c.anchorDate, latestIso);
  const lead = _roundedLead(g.includedPlatforms);
  const tracks = _cardTracksPhrase(g.tracks);
  const suffix = `${partial ? `across ${cov.n} of ${cov.of} services, ` : ''}${span}${tracks}`;
  return { abs: `${lead}${signed(g.gain)}`, suffix };
}

// ≈ (thin-spaced) when any listed service is a rounded one (YouTube Music).
function _roundedLead(list) {
  return Array.isArray(list) && list.some((k) => isRoundedService(k && typeof k === 'object' ? k.platform : k))
    ? APPROX_LEAD : '';
}

// A streams card's value is the combined lifetime: ≈ when it includes YouTube Music.
function _lifetimeLead(c) {
  const cl = c && c.combinedLifetime && typeof c.combinedLifetime === 'object' ? c.combinedLifetime : null;
  return cl ? _roundedLead(cl.platforms) : '';
}

// Rule 5 on a card: ", 3 of 4 tracks" whenever a track has no reading.
function _cardTracksPhrase(t) {
  if (!t || !Number.isInteger(t.total) || t.total <= 0 || t.complete === true) return '';
  const r = t.perService;
  if (r && Number.isInteger(r.min) && r.min < t.total) {
    return r.min === r.max || !Number.isInteger(r.max)
      ? `, ${r.min} of ${t.total} tracks`
      : `, ${r.min}\u2013${r.max} of ${t.total} tracks per service`;
  }
  if (Number.isInteger(t.withReading) && t.withReading < t.total) return `, ${t.withReading} of ${t.total} tracks`;
  return '';
}

function weeklyDeltaGuard(total, week, anchorDateIso) {
  const NONE = { week: '—', weekTone: 'pos', weekTitle: null };
  if (week == null || week === '') return NONE;
  if (typeof week === 'number') {
    if (!Number.isFinite(week)) return NONE;
    const t = Number(total);
    const anomaly = (t === 0 && week < 0) || (Number.isFinite(t) && Math.abs(week) > Math.abs(t) && t >= 0 && week < 0);
    if (anomaly) {
      return { week: '—', weekTone: 'pos', weekTitle: 'Recount correction in latest sync' };
    }
    // Fix 2: zero delta is 'neutral' (not falsely 'pos').
    const tone = week < 0 ? 'neg' : (week === 0 ? 'neutral' : 'pos');
    return { week: signed(week), weekTone: tone, weekTitle: _anchorLabel(anchorDateIso) };
  }
  // Pre-formatted string week — tone from a leading minus sign.
  const s = String(week);
  const tone2 = /^[−-]/.test(s) ? 'neg' : 'pos';
  return { week: s, weekTone: tone2, weekTitle: _anchorLabel(anchorDateIso) };
}

// ── S7-A3: Audience adapter for the Discography overview screen — RETIRED ──
// loadAudienceForDiscographyVM (the account-scoped demographics/geo/discovery
// loader that used to feed Music/Catalog's collapsed "Audience — moving to
// the Audience surface" card) and its private helpers
// (_audiencePlatformToDemoFormat, _adaptAudienceDemographics, _adaptAudienceGeo,
// _isZip3Name, _buildAudienceTrends) are DELETED per docs/v5-redesign/
// S7-AUDIENCE-DECISIONS.md D1/D3: the pooling math they duplicated is now
// server-side (electron/v2/read-models/audience-read-model.js's loadPooled),
// consumed by the real Audience surface (screens/audience/**,
// adapters/audience-adapter.js). The deletion license is
// tests/audience-pooled-equivalence.test.js (pins loadPooled's own pooling
// behavior against frozen fixture expectations — the byte-equivalence
// comparison against these now-deleted functions already went green before
// they were removed). The Music/Catalog TEMP card itself (view.js's
// _renderAudienceCard, ctx.catalogAudienceOpen, state.discographyAudience)
// is removed in the same wave — see screens/music/catalog/{view,handlers,adapter}.js
// and screens/music/{index,handlers}.js.
//
// mapDemographicsVM/mapGeoVM/shapeDiscovery/CAPABILITY/getCap/mapSignalsVM
// (defined ABOVE this comment) are NOT part of this deletion — they are also
// called directly by loadReleaseDetailVM (below) for the per-release
// demographics/geo/signals sections, a genuinely different, still-live
// feature (release-scoped, not the artist-level pooled card).
//
// Song-level geo (the former geo.songIndex/geo.bySong per-Apple-song map
// slice, fed by window.api.v2.audience.releaseGeo) is retired-with-reason,
// not refit: it has no Audience-surface equivalent because loadPooled pools
// ACROSS platforms at the artist level and has no per-song/per-release
// slicing concept — Audience's whole design is artist-level cross-platform
// pooling, never release-scoped. A future release-level geo breakdown would
// need its own read-model contract, out of scope for this refit.


export async function loadReleaseDetailVM(accountId, releaseId) {
  if (!accountId || !releaseId) return null;
  if (!window.api?.v2?.discography?.releaseDetail) return null;
  const raw = await window.api.v2.discography.releaseDetail(accountId, releaseId);
  if (!raw || !raw.id) return null;

  const series = Array.isArray(raw.chart?.series)
    ? raw.chart.series
        .filter((s) => Array.isArray(s.points) && s.points.length)
        .map((s) => ({
          platformKey: s.platformKey,
          name: platformName(s.platformKey),
          hue: getPlatformMeta(s.platformKey).hue,
          // MUS-38 (adapter re-fabrication): the read model already documents a
          // point before a platform's first real reading as `null` (never a
          // fabricated 0 — see discography-read-model.js's `seriesPoints.push`
          // comment). `Number(null) === 0`, so a bare `.map(Number)` here was
          // silently re-coercing every one of those honest nulls back into a
          // literal 0 at the UI boundary, undoing that read-model fix before it
          // ever reached the chart. Pass null straight through: chart-lines.js
          // documents null as "lift the pen" (no line drawn, no dot rendered)
          // rather than a claim the platform had zero streams at that instant.
          points: s.points.map((p) => (p == null ? null : Number(p))),
          // Forward-fill honesty: measured[k] === true where THIS platform had a
          // real (non-null) reading at capture k; false where the value was
          // carried forward. Index-aligned with points (and with chart.xLabels)
          // so the chart can mark carried-forward runs distinctly. Additive —
          // an absent measured array (legacy read model) maps to [] (a no-op the
          // chart treats as "all real").
          measured: Array.isArray(s.measured) ? s.measured.map(Boolean) : [],
        }))
    : [];
  const chartMax = series.reduce((m, s) => Math.max(m, ...s.points), 0);
  const axis = niceAxis(chartMax, 5);
  const xLabelsRaw = Array.isArray(raw.chart?.xLabels) ? raw.chart.xLabels : [];
  // Sparse ISO capture labels → short month/day; thin to ~7 if many.
  const xLabels = xLabelsRaw.map((iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  });
  // Raw ISO capture instants (index-aligned with every series' points), preserved
  // alongside the formatted xLabels so the per-screen adapter can window the chart
  // by a date range and re-frame labels for long windows (the release-detail
  // screen's range filter — mirrors how trends carries dates through to its
  // adapter). The base view ignores `dates`; only the screen adapter reads it.
  const dates = xLabelsRaw.slice();

  // Fix 2: anchor date from the summary row (shared across all platform rows).
  const sharedAnchorDate = raw.total?.weekAnchorDate || null;

  const table = Array.isArray(raw.table) ? raw.table.map((row) => {
    const guard = weeklyDeltaGuard(row.total, row.week, sharedAnchorDate);
    return {
      platformKey: row.platformKey,
      name: platformName(row.platformKey),
      hue: getPlatformMeta(row.platformKey).hue,
      total: cell(row.total),
      week: guard.week,
      weekTone: guard.weekTone,
      weekTitle: guard.weekTitle,
      saves: cell(row.saves),
      playlists: cell(row.playlists),
      shazams: cell(row.shazams),
      purchases: cell(row.purchases),
      // §3.7: humanize the provenance token (was the raw "imported"/"api"/etc.).
      source: sourceToLabel(row.source, row.platformKey, row.label),
    };
  }) : [];

  const totalGuard = raw.total ? weeklyDeltaGuard(raw.total.total, raw.total.week, sharedAnchorDate) : null;
  const totalRow = raw.total && Object.keys(raw.total).length ? {
    total: cell(raw.total.total),
    week: totalGuard.week,
    weekTone: totalGuard.weekTone,
    weekTitle: totalGuard.weekTitle,
    saves: cell(raw.total.saves),
    playlists: cell(raw.total.playlists),
    shazams: cell(raw.total.shazams),
    purchases: cell(raw.total.purchases),
    source: sourceToLabel(raw.total.source),
  } : null;

  // §2: per-column presence flags so the view drops a metric column when EVERY
  // row (and the TOTAL) is null for it. Computed from the RAW (pre-format) values
  // — once `cell()` turns null into '—' the null-ness is lost. A column is shown
  // when at least one row has a real (non-null) value; mixed columns keep '—' per
  // cell. `total`/`week`/`source` are always present (the table's spine).
  const rawTableRows = Array.isArray(raw.table) ? raw.table : [];
  const rawTotal = raw.total && Object.keys(raw.total).length ? raw.total : null;
  const colHasData = (key) =>
    rawTableRows.some((r) => r[key] != null) || (rawTotal != null && rawTotal[key] != null);
  const columns = {
    saves: colHasData('saves'),
    playlists: colHasData('playlists'),
    shazams: colHasData('shazams'),
    purchases: colHasData('purchases'),
  };

  // CONTRACT 1-VM: demographics/geo/signals — artist-level, always returned.
  // The read model supplies these on the base loadReleaseDetail response (see
  // CONTRACT 1 for the exact shapes). The screen adapter (screens/release-detail/
  // adapter.js) spreads `...base`, so these new keys flow through automatically.
  const demographics = mapDemographicsVM(raw.demographics || null, raw.availability || null);
  const geo = await mapGeoVM(raw.geo || null, raw.availability || null);
  const signals = mapSignalsVM(raw.signals || []);

  // Manual album/EP group detail: format the per-song member breakdown the
  // group page renders above the usual sections. Keys are ONLY attached on
  // group responses so non-group detail VMs stay byte-identical.
  const isGroup = raw.isGroup === true;
  const groupExtras = isGroup ? {
    isGroup: true,
    memberCount: Number(raw.memberCount != null ? raw.memberCount : 0) || 0,
    typeLabel: releaseTypeLabelOrNeutral(raw.releaseType, raw.title),
    members: Array.isArray(raw.members) ? raw.members.map((m) => {
      const ms = shapeStreams(m);
      const gain = ms.combinedGain ? ms.gain : _finite(m.weekAbs);
      const pct = ms.combinedGain ? ms.gainPct : _finite(m.weekDelta);
      return {
        id: m.id,
        title: m.title || 'Untitled release',
        // null total = no lifetime reading for this track (—, never 0).
        total: m.total != null ? formatFullNumber(m.total) : '—',
        totalNum: _finite(m.total),
        week: gain != null ? signed(gain) : '—',
        weekAbs: gain,
        weekPct: pctLabel(pct),
        weekTone: gain == null ? null : (Number(gain) < 0 ? 'neg' : (Number(gain) === 0 ? 'neutral' : 'pos')),
        combinedGain: ms.combinedGain,
        combinedLifetime: ms.combinedLifetime,
        lifetimeByPlatform: ms.lifetimeByPlatform,
        tracksCoverage: ms.tracksCoverage,
        sources: Array.isArray(m.sources) ? m.sources : [],
      };
    }) : [],
  } : {};

  return {
    ...groupExtras,
    // 1.6 · U22 — Apple/Spotify data the passive capture already received,
    // now stored (capture-extras read model) for the release's Discovery section.
    captureDiscovery: raw.discovery || null,
    // 1.6 B6 #26 — the same-age rank (Spotify streams in week K of life);
    // only a real rank (>= 3 comparables) is forwarded, never a partial one.
    sameAge: raw.sameAge && raw.sameAge.ok ? raw.sameAge : null,
    id: raw.id,
    title: raw.title || 'Untitled release',
    // §3.2: forward releaseType + releaseDate so the header chips come alive
    // (the view's renderHeaderChips reads these; null → chip omitted honestly).
    releaseType: releaseTypeLabel(effectiveReleaseType(raw.releaseType, raw.title)) || null,
    releaseDate: raw.releaseDate || null,
    // FIX 1: forward the Spotify Web-API ISRC (e.g. 'USABC2600123') so the view
    // can render an ISRC chip. The return object explicitly picks fields (no
    // `...raw` spread), so this MUST be added by hand. null → chip omitted.
    isrc: raw.isrc ?? null,
    artworkUrl: raw.artworkUrl || null,
    // 2026-09-27 optimize-16: passthrough for the release page's ••• cover
    // affordances (page.js) — honest null when the read model has nothing on
    // file for this release's automatic-cover state.
    artworkSource: raw.artworkSource || null,
    artworkSuggestion: raw.artworkSuggestion || null,
    meta: isGroup
      ? [
          `${releaseTypeLabelOrNeutral(raw.releaseType, raw.title)} · ${groupExtras.memberCount} song${groupExtras.memberCount === 1 ? '' : 's'}`,
          formatReleaseDate(raw.releaseDate),
        ].filter(Boolean).join(' · ')
      : ([releaseTypeLabel(effectiveReleaseType(raw.releaseType, raw.title)), formatReleaseDate(raw.releaseDate)].filter(Boolean).join(' · ') || '—'),
    // latestCaptureIso = the most-recent capture instant (last in the union); the
    // summary delta-suffix is derived from the anchor→latest span (Task #7).
    summary: Array.isArray(raw.summary)
      ? raw.summary.map((c) => mapDetailSummary(c, xLabelsRaw.length ? xLabelsRaw[xLabelsRaw.length - 1] : null))
      : [],
    chart: { xLabels, dates, series, yMax: axis.yMax, yTicks: axis.yTicks, hasData: series.length > 0 },
    table,
    total: totalRow,
    // §2: which metric columns have real data (the view drops all-null columns).
    columns,
    // §3.4: weekly-history week labels. The read model's `week` is an ISO capture
    // instant; format it to "Jun 10" (with the year only when ≠ the current year,
    // so a multi-year backlog disambiguates). A non-ISO label (e.g. a pre-formatted
    // "As of May 18") passes through untouched. The raw instant is preserved on
    // `weekDate` so the SCREEN adapter can still window history by the chart range
    // (it must window on the raw ISO, not the formatted "Jun 10" label).
    history: Array.isArray(raw.history) ? raw.history.map((h) => ({
      week: historyWeekLabel(h.week),
      weekDate: h.week != null ? String(h.week) : null,
      value: h.value != null ? formatFullNumber(h.value) : '—',
      // Forward-fill honesty: measured === false means the whole 7-day window only
      // carried prior values forward (no platform refreshed) — a STALE week the
      // view mutes. A legacy read model without the flag is treated as measured
      // (measured !== false → true), so old responses render exactly as before.
      measured: h.measured !== false,
      // Signed change vs the next-older row (formatted). null delta → null (the
      // oldest row has no prior to difference against — never a fabricated +0).
      // An unchanged carried week is delta === 0 → "+0" so it visibly reads flat
      // instead of masquerading as fresh growth (signed(0) is bare "0", so the
      // zero case is forced to a leading "+" to make the no-change explicit).
      delta: (h.delta != null && Number.isFinite(Number(h.delta)))
        ? (Number(h.delta) === 0 ? '+0' : signed(Number(h.delta)))
        : null,
    })) : [],
    // CONTRACT 1-VM additions (artist-level audience data):
    demographics,
    geo,
    signals,
    // Spotify per-release insights (migration 018): per-song playlists, source-of-
    // streams bars, and first-28-day release engagement. Forwarded VERBATIM from the
    // read model (already honest-empty `{ available:false, playlists:[], sources:[],
    // engagement:null }` for non-Spotify / no-insight releases). The screen adapter
    // spreads `...base`, so this flows through to the view untouched. The view gates
    // each section on `insights.available` + the specific array/object being non-empty.
    insights: raw.insights && typeof raw.insights === 'object'
      ? raw.insights
      : { available: false, playlists: [], playlistPeriod: null, playlistTotal: null, sources: [], engagement: null },
    // Pandora per-track Source Breakdown (migration 022). Forwarded VERBATIM from
    // the read model (honest-empty `{ available:false, categories:[], topSources:[] }`
    // for non-Pandora / unopened tracks). The screen adapter spreads `...base`, so
    // this flows to the view untouched; the view gates on `releaseSources.available`.
    releaseSources: raw.releaseSources && typeof raw.releaseSources === 'object'
      ? raw.releaseSources
      : { available: false, period: null, categories: [], topSources: [] },
    // 2026-09-27 optimize-16 w2c (unit 2.3): the release page's per-service
    // lanes read the read model's ONE weekly-change definition (presentation/
    // weekly-streams.js) as numbers, never the formatted strings above:
    //   lanesWeekly — raw.weekly ({ perPlatform[], notCaptured[], joined[],
    //                 basisChanged[], unconfirmed[] }); its cross-service
    //                 `abs`/`current`/`prior` are never printed (no totals).
    //   lanesTable  — per platform: numeric total, basisChange, weekStatus.
    lanesWeekly: raw.weekly && typeof raw.weekly === 'object' ? raw.weekly : null,
    // numbers-17 (owner ruling 2026-10-12): the release page's hero reads these
    // explicit combined fields (combined gain over each platform's own window,
    // combined lifetime, per-platform breakdown, "N of M tracks"), never a sum
    // it makes itself.
    ...(() => {
      const st = shapeStreams(raw);
      return {
        combinedGain: st.combinedGain,
        combinedLifetime: st.combinedLifetime,
        lifetimeByPlatform: st.lifetimeByPlatform,
        tracksCoverage: st.tracksCoverage,
        historyMayDifferFromHeadline: raw.historyMayDifferFromHeadline === true,
      };
    })(),
    lanesTable: rawTableRows.map((r) => ({
      platformKey: r.platformKey || null,
      total: r.total != null && Number.isFinite(Number(r.total)) ? Number(r.total) : null,
      basisChange: r.basisChange || null,
      weekStatus: r.weekStatus || null,
      source: r.source || null,
      saves: r.saves != null && Number.isFinite(Number(r.saves)) ? Number(r.saves) : null,
    })),
  };
}
