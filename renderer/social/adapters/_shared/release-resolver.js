// adapters/_shared/release-resolver.js — ONE pure release resolver.
//
// Unit w0-9 (optimize-16, Wave 0). Three findings drive this module:
//
//   ask-reports-latest-release-wrong    — "latest release" picked the first
//     dated row, which can be an unreleased future single (Elias's "Blue
//     Skies", release_date 2026-11-13, 0 streams across 7 pre-release
//     captures) or a release whose captures began years after it dropped
//     (Delia's newest releases, 2022-11-04, first capture 2026-05-31).
//
//   states-grouped-album-no-series      — a manually-grouped album (a
//     `releases` row whose payload carries grouping:'manual') holds zero
//     `release_metric_points` of its own; its numbers live on its member
//     tracks. Consumers must aggregate the members (or say the figures live
//     on the members), never report "no capture to report".
//
//   gap3-regroup-orphans                — a release id a pin/window/marker
//     points at can be folded (an Apple phantom duplicate merged into its
//     namesake) or deleted outright. Every reference site needs the same
//     answer: the surviving id to redirect to, or an honest "gone".
//
// THIS MODULE IS PURE: no DOM, no IPC, no Date.now()/wall-clock read. The
// "as of" date is a parameter from the dataset clock; when omitted it is
// derived from the capture dates in the input (never the wall clock).
//
// DATE FORMAT. Real `releases.release_date` values are
// 'YYYY-MM-DDT00:00:00Z' (every scraped row) or 'YYYY-MM-DD' (manual group
// rows); `captured_at` is 'YYYY-MM-DD'. Every comparison below runs on the
// date-only slice, so a release dated on the dataset date counts as released
// that day regardless of which format either side is in.
//
// Wave 2 screens (Ask, Today pinned-release/head-to-head, Journal, Compare,
// Report) import this instead of re-deriving any of these judgments. This
// unit does not wire them.

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

// 'YYYY-MM-DD' from any ISO-ish date/timestamp string, or null when the value
// is absent or not a date (never guessed).
export function dateOnly(value) {
  if (value == null) return null;
  const s = String(value);
  if (!DATE_RE.test(s)) return null;
  const d = s.slice(0, 10);
  return Number.isNaN(Date.parse(`${d}T00:00:00Z`)) ? null : d;
}

function addDays(day, n) {
  const t = Date.parse(`${day}T00:00:00Z`) + n * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

function maxDay(a, b) { return !a ? b : !b ? a : (a > b ? a : b); }
function minDay(a, b) { return !a ? b : !b ? a : (a < b ? a : b); }

// Dataset date implied by the input's own capture dates (latest one seen).
function impliedAsOf(list) {
  let asOf = null;
  for (const r of list) {
    if (!r) continue;
    asOf = maxDay(asOf, dateOnly(r.latestCaptureDate));
    asOf = maxDay(asOf, dateOnly(r.earliestCaptureDate));
  }
  return asOf;
}

// ── 1. "Latest released and measurable" release ────────────────────────────
//
// A release answers "did my latest release move the needle" only when:
//   released   — releaseDate (date-only) is on or before `asOf`. Blue Skies
//                (2026-11-13) against the 2026-09-24 dataset is upcoming, a
//                forward-looking item, never a "did it lift" subject.
//   measurable — captures cover its launch: the first capture is on or before
//                releaseDate + windowDays. Captures BEFORE the release date
//                are the best possible baseline and count (Blue Skies was
//                first captured 2026-07-25, Marlow 2024-12-12 for a
//                2025-02-28 release, Pantomime 2025-01-10). Delia's newest
//                releases (2022-11-04, first capture 2026-05-31) fail: no
//                launch-window question about them can ever be answered.
//                When the caller also passes `latestCaptureDate`, captures
//                must reach the release date (a pre-release-only history
//                whose collection stopped before launch is not measurable).
//
// `releases` — [{ id, title, releaseDate, earliestCaptureDate,
// latestCaptureDate? }], any order. A grouped album is passed as the output
// of aggregateGroupedRelease() (it carries the member-union capture dates).
// Rows whose earliestCaptureDate is absent have never been captured and are
// never measurable.
//
// Ties on release date (an Apple "X - Single" phantom shares X's date) go to
// the row whose captures started earliest, then to input order.
//
// Returns the qualifying release (the original object, unmodified) or null;
// latestMeasurableReleaseGap() then says why.
export function resolveLatestMeasurableRelease(releases, { asOf, windowDays = 30 } = {}) {
  const list = Array.isArray(releases) ? releases : [];
  const asOfDay = dateOnly(asOf) || impliedAsOf(list);
  if (!asOfDay) return null; // no dataset date and no captures: nothing can be measurable
  const window = Number.isFinite(windowDays) && windowDays >= 0 ? windowDays : 30;

  const candidates = list
    .map((r, i) => ({ r, i, rel: r && r.id != null ? dateOnly(r.releaseDate) : null }))
    .filter((c) => c.rel);
  candidates.sort((a, b) => {
    if (a.rel !== b.rel) return a.rel < b.rel ? 1 : -1; // newest first
    const ea = dateOnly(a.r.earliestCaptureDate) || '9999-99-99';
    const eb = dateOnly(b.r.earliestCaptureDate) || '9999-99-99';
    if (ea !== eb) return ea < eb ? -1 : 1;
    return a.i - b.i;
  });

  for (const { r, rel } of candidates) {
    if (_verdict(r, rel, asOfDay, window) === 'ok') return r;
  }
  return null;
}

function _verdict(r, rel, asOfDay, window) {
  if (rel > asOfDay) return 'upcoming';
  const first = dateOnly(r.earliestCaptureDate);
  if (!first) return 'no-captures';
  if (first > addDays(rel, window)) return 'too-late';
  const last = dateOnly(r.latestCaptureDate);
  if (r.latestCaptureDate != null && last && last < rel) return 'ended';
  return 'ok';
}

// Why resolveLatestMeasurableRelease returned null, for Browse's copy. Call
// with the same inputs after a null result:
//   'no-releases'       — nothing dated on record
//   'no-release-yet'    — everything on record is upcoming
//   'no-captures'       — released rows exist but none was ever captured
//   'captures-too-late' — captures began after every release's launch window
//                         ("No release since captures began")
//   'captures-ended'    — captured only before release; collection stopped
//                         before launch
// Returns null when a measurable release exists.
export function latestMeasurableReleaseGap(releases, { asOf, windowDays = 30 } = {}) {
  const list = Array.isArray(releases) ? releases : [];
  const dated = list.filter((r) => r && r.id != null && dateOnly(r.releaseDate));
  if (!dated.length) return 'no-releases';
  const asOfDay = dateOnly(asOf) || impliedAsOf(list);
  if (!asOfDay) return 'no-captures';
  const window = Number.isFinite(windowDays) && windowDays >= 0 ? windowDays : 30;
  const verdicts = dated.map((r) => _verdict(r, dateOnly(r.releaseDate), asOfDay, window));
  if (verdicts.includes('ok')) return null;
  const released = verdicts.filter((v) => v !== 'upcoming');
  if (!released.length) return 'no-release-yet';
  if (released.every((v) => v === 'no-captures')) return 'no-captures';
  if (released.includes('too-late')) return 'captures-too-late';
  return 'captures-ended';
}

// ── 2. Grouped-album aggregation ────────────────────────────────────────────
//
// aggregateGroupedRelease(group, members) rolls a manual group's MEMBER
// captures up into the group, with the same forward-fill sum the read model
// uses (_combineSeries in discography-read-model.js), so every consumer that
// holds member series gets the same album figure Music shows.
//
// `group`   — { id, title, releaseType?, releaseDate? } (the parent row; its
//             own release_date may be null).
// `members` — [{ id, title, releaseDate?, platforms: { [platformKey]:
//             [{ date, value }] } }], one per member release, in track order.
//
// Honesty rules applied here:
//   * never totals across platforms — output is PER platformKey; there is no
//     cross-platform headline number;
//   * same-source rule — members are summed only under an IDENTICAL
//     platformKey string; two keys are never merged or aliased here;
//   * absent is not zero — a null/non-finite point is skipped, a member with
//     no points on a platform is not counted as contributing 0, and a
//     platform nobody captured is simply not listed. Each series point says
//     how many members it sums (`memberCount`), and `completeFrom` is the
//     first date on which every member captured on that platform contributes;
//     earlier points are partial sums and must be labelled as such;
//   * never fabricate a date — an undated group inherits the EARLIEST member
//     date (ties by member id, as the read model does) and says so in
//     `releaseDateInherited`.
//
// Output feeds resolveLatestMeasurableRelease() directly (it carries id,
// title, releaseDate and the member-union earliest/latest capture dates) and
// classifyGroupedRelease().
export function aggregateGroupedRelease(group, members) {
  const g = group || {};
  const list = (Array.isArray(members) ? members : []).filter((m) => m && m.id != null);

  const ownDate = dateOnly(g.releaseDate);
  let inherited = null;
  if (!ownDate) {
    for (const m of list) {
      const d = dateOnly(m.releaseDate);
      if (!d) continue;
      if (!inherited || d < inherited.date || (d === inherited.date && String(m.id) < String(inherited.fromId))) {
        inherited = { date: d, fromId: m.id, fromTitle: m.title != null ? m.title : null };
      }
    }
  }

  // platformKey -> [{ memberId, points: [{date, value}] sorted }]
  const byPlatform = new Map();
  const coveredMembers = new Set();
  let earliestCaptureDate = null;
  let latestCaptureDate = null;
  for (const m of list) {
    const platforms = m.platforms && typeof m.platforms === 'object' ? m.platforms : {};
    for (const [platformKey, raw] of Object.entries(platforms)) {
      const points = (Array.isArray(raw) ? raw : [])
        .map((p) => ({ date: dateOnly(p && p.date), value: p ? p.value : null }))
        .filter((p) => p.date && typeof p.value === 'number' && Number.isFinite(p.value))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      if (!points.length) continue;
      coveredMembers.add(String(m.id));
      earliestCaptureDate = minDay(earliestCaptureDate, points[0].date);
      latestCaptureDate = maxDay(latestCaptureDate, points[points.length - 1].date);
      if (!byPlatform.has(platformKey)) byPlatform.set(platformKey, []);
      byPlatform.get(platformKey).push({ memberId: m.id, points });
    }
  }

  const platforms = Array.from(byPlatform.keys()).sort().map((platformKey) => {
    const entries = byPlatform.get(platformKey);
    const dates = Array.from(new Set(entries.flatMap((e) => e.points.map((p) => p.date)))).sort();
    const cursors = entries.map(() => ({ i: -1 }));
    const series = dates.map((date) => {
      let sum = 0;
      let n = 0;
      entries.forEach((e, k) => {
        const cur = cursors[k];
        while (cur.i + 1 < e.points.length && e.points[cur.i + 1].date <= date) cur.i += 1;
        if (cur.i >= 0) { sum += e.points[cur.i].value; n += 1; } // forward-fill; before first capture: absent
      });
      return { date, value: sum, memberCount: n };
    });
    const complete = series.find((p) => p.memberCount === entries.length);
    const latest = series.length ? series[series.length - 1] : null;
    return {
      platformKey,
      memberCount: entries.length,
      series,
      completeFrom: complete ? complete.date : null,
      latest: latest ? { date: latest.date, value: latest.value, complete: latest.memberCount === entries.length } : null,
    };
  });

  return {
    id: g.id != null ? g.id : null,
    title: g.title != null ? g.title : null,
    releaseType: g.releaseType != null ? g.releaseType : null,
    isGroup: true,
    releaseDate: ownDate || (inherited ? inherited.date : null),
    releaseDateInherited: inherited,
    memberCount: list.length,
    coveredMemberCount: coveredMembers.size,
    earliestCaptureDate,
    latestCaptureDate,
    platforms,
    members: list.map((m) => ({ id: m.id, title: m.title != null ? m.title : null })),
  };
}

// classifyGroupedRelease(release) — the ONE honest classification of a group
// row, whichever read-model shape a consumer holds:
//   * publicReleases row   { isGroup, memberCount, members, total:number, spark:[] }
//   * topReleases row      { isGroup, total:number, spark:[] }            (no memberCount)
//   * release-detail VM    { isGroup, memberCount, members, total:{ total, ... },
//                            chart:{ series:[{ platformKey, points:[] }] } } (no spark)
//   * aggregateGroupedRelease() output { isGroup, memberCount, coveredMemberCount, platforms }
//
//   'aggregated'  — member-derived coverage exists; show the numbers with the
//                   `note` ("Grouped from N releases").
//   'uncovered'   — a group whose members were never captured; say the
//                   figures live on its members and link them, never "no
//                   capture to report".
//   'not-grouped' — caller falls back to its single/EP treatment.
//
// memberCount is null when the shape does not carry membership (topReleases);
// the note then states no count rather than inventing one.
export function classifyGroupedRelease(release) {
  if (!release || !release.isGroup) return { kind: 'not-grouped' };

  let memberCount = null;
  if (Number.isFinite(release.memberCount)) memberCount = release.memberCount;
  else if (Array.isArray(release.members)) memberCount = release.members.length;

  const members = Array.isArray(release.members) ? release.members : [];
  const hasCoverage = _groupHasCoverage(release);
  const plural = (n) => (n === 1 ? '' : 's');

  if (hasCoverage) {
    return {
      kind: 'aggregated',
      memberCount,
      note: memberCount != null
        ? `Grouped from ${memberCount} release${plural(memberCount)}`
        : 'Grouped from its member releases',
    };
  }
  let note;
  if (memberCount == null) note = 'Grouped album: figures live on its member releases';
  else if (memberCount === 0) note = 'Grouped album: no member releases on record';
  else note = `Grouped album: figures live on its ${memberCount} member release${plural(memberCount)}`;
  return { kind: 'uncovered', memberCount, note, members };
}

function _groupHasCoverage(r) {
  if (Number.isFinite(r.coveredMemberCount)) return r.coveredMemberCount > 0;
  if (Array.isArray(r.platforms) && r.platforms.some((p) => p && Array.isArray(p.series) && p.series.length)) return true;
  if (Array.isArray(r.spark) && r.spark.length > 0) return true;
  const chartSeries = r.chart && Array.isArray(r.chart.series) ? r.chart.series : [];
  if (chartSeries.some((s) => s && Array.isArray(s.points) && s.points.some((v) => typeof v === 'number' && Number.isFinite(v)))) return true;
  const total = r.total && typeof r.total === 'object' ? r.total.total : r.total;
  // A captured group may legitimately total 0, but a bare 0 is also what the
  // read model emits for "no captures", so only a positive total counts here;
  // captured-at-zero groups are caught by spark/chart above.
  return typeof total === 'number' && Number.isFinite(total) && total > 0;
}

// ── 3. Folded-duplicate / deleted release reference resolution ─────────────
//
// A pin, campaign strip, hashtag marker, or Ask/Compare window can point at a
// release id that has since been folded into another release (an Apple
// phantom "X - Single" merged into "X") or deleted outright
// (v2.fixes.deleteReleases). Every reference site gets the ONE answer:
//
//   { status: 'ok', release }                 — the id still resolves
//   { status: 'redirected', release, fromId } — folded; use `release` (the
//                                                surviving id), note it moved
//   { status: 'gone', fromId }                — no surviving release; show the
//                                                Journal-style missing-scope
//                                                treatment ("This release is
//                                                no longer in the catalog",
//                                                with a re-pin action)
//
// `releases` — the current catalog (array of { id, ... }).
// `foldMap`  — optional Map/plain object { phantomId -> survivingId }. Chains
//              are followed (bounded, cycle-safe).
export function resolveReleaseReference(releaseId, { releases, foldMap } = {}) {
  const id = releaseId != null && releaseId !== '' ? String(releaseId) : null;
  if (!id) return { status: 'gone', fromId: null };
  const byId = new Map((Array.isArray(releases) ? releases : [])
    .filter((r) => r && r.id != null)
    .map((r) => [String(r.id), r]));

  const direct = byId.get(id);
  if (direct) return { status: 'ok', release: direct };

  const fold = foldMap instanceof Map ? foldMap : new Map(Object.entries(foldMap || {}));
  let cursor = id;
  const visited = new Set([id]);
  for (let hop = 0; hop < 8; hop += 1) {
    const next = fold.get(cursor);
    if (next == null || visited.has(String(next))) break;
    cursor = String(next);
    visited.add(cursor);
    const found = byId.get(cursor);
    if (found) return { status: 'redirected', release: found, fromId: id };
  }
  return { status: 'gone', fromId: id };
}
