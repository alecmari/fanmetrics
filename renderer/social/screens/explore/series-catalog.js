// screens/explore/series-catalog.js — the shared metric catalog + series-ref
// grammar + follower-LEVEL sum.
//
// S9 · U1 (excision). docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3 rules
// hub.js (1,205) and series-model.js (349) DELETED: the metric CATALOG as a
// browsable, chart-configuring experience is exactly the anti-pattern E-1
// removes, and the comparison-builder state machine it drove has no renderer
// left. The delete cannot be total, though — three of their exports have live
// consumers OUTSIDE Explore, and re-deriving any of them elsewhere would be a
// duplicate of shared math (CLAUDE.md: never duplicate):
//
//   HUB_METRICS         → screens/today/handlers.js (widget metric → series-ref
//                         mapping; the Today board's saved-question cards)
//   makeRef / parseRef  → screens/today/handlers.js (the same mapping's ref
//                         grammar — `makeRef(id,'*')` for a perPlatform metric)
//   sumLevelPerPlatform → adapters/audience-adapter.js (the honest
//                         forward-filled follower total; see LF-2 below — the
//                         leading-placeholder-zero trim is the whole reason
//                         this is shared and not re-summed). Was also
//                         adapters/timeline-adapter.js's import until S9 U7's
//                         fossil sweep deleted that orphaned re-export shim.
//
// So the two big modules go and this small one carries their genuinely-shared
// surface forward, with the same import surface for those live consumers.
// Everything else those files held — composeHubVM, expandSeriesRefs, the
// overlay/classic geometry, the preset + saved-comparison CRUD, the layout
// decision, the event-zoom math — died with the series builder.
//
// Pure data — no DOM, no fetching, no imports from views.

// ── The metric catalog ───────────────────────────────────────────────────────
//
// `dataKind` is the honesty axis, not a display hint:
//   'level' — a standing quantity (followers, monthly listeners). Last-vs-first
//             is a real change.
//   'flow'  — a per-bucket accrual (engagement, post views, stream deltas per
//             bucket, pitches sent/accepted): last-vs-first shows "−100%
//             because the last partial bucket is near-zero", so a consumer
//             must read the WINDOW TOTAL instead.
export const HUB_METRICS = [
  { id: 'followers', label: 'Followers', shortLabel: 'Followers', group: 'Social', unit: 'followers', kind: 'perPlatform', dataKind: 'level', hubKey: 'followers', classic: true },
  { id: 'engagement', label: 'Engagement', shortLabel: 'Engagement', group: 'Social', unit: 'interactions', kind: 'aggregate', dataKind: 'flow', hubKey: 'engagement' },
  { id: 'postViews', label: 'Post views', shortLabel: 'Views', group: 'Social', unit: 'views', kind: 'aggregate', dataKind: 'flow', hubKey: 'postViews' },
  { id: 'posts', label: 'Content', shortLabel: 'Content', group: 'Social', unit: 'posts', kind: 'aggregate', dataKind: 'flow', hubKey: 'postsPublished', classic: true },
  { id: 'streamsTotal', label: 'Catalog streams', shortLabel: 'Streams', group: 'Streaming', unit: 'streams', kind: 'single', dataKind: 'flow', hubKey: 'streamsTotal' },
  { id: 'streams', label: 'Streams by service', shortLabel: 'Streams', group: 'Streaming', unit: 'streams', kind: 'perPlatform', dataKind: 'flow', hubKey: 'streamsPerPlatform', classic: true },
  { id: 'listeners', label: 'Monthly listeners', shortLabel: 'Listeners', group: 'Streaming', unit: 'listeners', kind: 'perPlatform', dataKind: 'level', hubKey: 'monthlyListeners', classic: true },
  { id: 'pitchesSent', label: 'Pitches sent', shortLabel: 'Pitches', group: 'Playlisting', unit: 'pitches', kind: 'single', dataKind: 'flow', hubKey: 'pitchesSent' },
  { id: 'pitchesAccepted', label: 'Acceptances', shortLabel: 'Acceptances', group: 'Playlisting', unit: 'pitches', kind: 'single', dataKind: 'flow', hubKey: 'pitchesAccepted' },
];

const BY_ID = new Map(HUB_METRICS.map((m) => [m.id, m]));
export function hubMetricById(id) { return BY_ID.get(id) || null; }

// ── The series-ref grammar ───────────────────────────────────────────────────
//
//   'engagement' / 'streamsTotal' / 'pitchesSent' …  — aggregate/single metric
//   'followers:instagram' / 'listeners:spotify'      — one account of a
//                                                      per-platform metric
//   'followers:*'                                    — every account of a
//                                                      per-platform metric

export function parseRef(ref) {
  const s = String(ref || '');
  const i = s.indexOf(':');
  if (i === -1) return { metricId: s, platformKey: null };
  return { metricId: s.slice(0, i), platformKey: s.slice(i + 1) || null };
}

export function makeRef(metricId, platformKey = null) {
  return platformKey ? `${metricId}:${platformKey}` : String(metricId);
}

// ── The follower-LEVEL sum ───────────────────────────────────────────────────

// LF-2 (owner live finding): before a platform's scraper actually captures
// its real follower count, some connections leave behind a LEADING RUN of
// literal `value:0` snapshot rows instead of no row at all (e.g. a Spotify
// artist-followers column defaulted to 0 for ~11 months before the field was
// wired up — verified against a real workspace DB: 2024-01-01..2024-11-19 is
// 0 every single day, then 2024-11-20 the real climb begins). Those zeros
// pass every existing "is this a real point" filter (mapPoints only drops
// null/non-finite) because 0 IS a finite number — so the pooled sum used to
// render a long near-invisible flat era before a "cliff" up to the real
// total once the honestly-late platforms joined. A dead account can also be
// legitimately 0 forever, so this only trims a LEADING run that is followed
// by a genuine non-zero value — an all-zero series is left untouched (we
// have no way to tell "really zero" from "not recorded yet" without a
// non-zero point to anchor on, so we don't guess).
function _trimLeadingPlaceholderZeros(points) {
  if (!points.length) return points;
  const sorted = [...points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const firstRealIdx = sorted.findIndex((pt) => Number(pt.value) !== 0);
  if (firstRealIdx <= 0) return points; // no leading zero run, or never becomes non-zero
  const cutoffDate = sorted[firstRealIdx].date;
  return points.filter((pt) => pt.date >= cutoffDate);
}

/**
 * sumLevelPerPlatform(entries) → [{ date, value, measured }]
 *
 * Forward-filled LEVEL sum across per-platform entries: at each union date,
 * every platform contributes its last-known value (only after its own first
 * REAL capture — no back-fill, no fabricated history, and — LF-2 — no leading
 * placeholder-zero era counted as a real capture either).
 *
 * Shared (S3 F1b) so every consumer of a follower-LEVEL total (the Timeline
 * overlay, the Audience pooled followers chart) reuses this exact
 * carry-forward + trim logic instead of re-summing raw per-platform points,
 * which produces false crashes on days a platform simply has no capture (or a
 * fabricated flat-zero lead-in — LF-2).
 */
export function sumLevelPerPlatform(entries) {
  const trimmedEntries = entries.map((e) => ({ ...e, points: _trimLeadingPlaceholderZeros(e.points) }));
  const dateSet = new Set();
  for (const e of trimmedEntries) for (const pt of e.points) dateSet.add(pt.date);
  const dates = Array.from(dateSet).sort();
  if (!dates.length) return [];
  const state = trimmedEntries.map((e) => {
    const byDate = new Map();
    for (const pt of e.points) byDate.set(pt.date, Number(pt.value));
    return { byDate, firstDate: e.points.length ? e.points[0].date : null, last: null };
  });
  const out = [];
  for (const d of dates) {
    let sum = 0;
    let any = false;
    // W6-FIX B-2: `measured` is true only when EVERY platform already
    // contributing to the sum (past its own firstDate) published a fresh
    // reading on `d` — one carried-forward addend makes the WHOLE summed
    // total a carried figure for that date. Mirrors the identical rule
    // audience-adapter.js's `_deriveFollowerMeasured` already applies to this
    // same sum (S7-FIX-2 bug 3); computed here so every caller of this shared
    // function gets the flag for free instead of re-deriving it.
    let measured = true;
    for (const s of state) {
      const contributing = s.firstDate != null && d >= s.firstDate;
      if (contributing && !s.byDate.has(d)) measured = false;
      if (s.byDate.has(d)) s.last = s.byDate.get(d);
      if (contributing && s.last != null) { sum += s.last; any = true; }
    }
    if (any) out.push({ date: d, value: sum, measured });
  }
  return out;
}
