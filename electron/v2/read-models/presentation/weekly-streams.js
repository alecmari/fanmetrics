'use strict';

// Weekly streams change — THE one definition (1.6 AUDIT-PLAN theme A,
// optimize-16 wave 0 unit 0.1). Pure: no DB, no wall clock. The discography
// read model builds "lanes" from release_metric_points and attaches what this
// module returns; the renderer, the menu bar, Sheets and the Report only
// format it.
//
// A LANE is one cumulative stream counter: one release on one platform (an
// album's lanes are its member releases × platforms). Each lane carries its
// real readings only (a null `streams` reading is "no reading", never 0), one
// per UTC day, each stamped with a basis segment `seg`.
//
// CANONICAL STREAMING DEFINITION (owner ruling 2026-10-12, numbers-17 U1:
// "it didn't do cumulative and instead depended on the spotify 7 day
// streaming numbers"):
//   1. The HEADLINE figure per release/track × platform is CUMULATIVE LIFETIME
//      streams: that platform's newest non-null lifetime reading, labelled
//      with its data-through day (perPlatform[].lifetime / .dataThrough).
//   2. "Went up" per release × platform = newest lifetime reading − the
//      same-basis reading nearest to 7 days before it, with EACH PLATFORM'S
//      OWN newest reading as the window end (never one artist-wide end day).
//      The real span is always carried (spanDays), with a per-7-day rate
//      (perWeek) when it is not 7. No prior reading → no gain (a named
//      marker), never 0.
//   3. Spotify's own 7-day figure (payload last7dStreams /
//      streamsByWindow['7d']) is a CROSS-CHECK only (perPlatform[].spotifyOwn7d),
//      never the primary number and never used to rank.
//   4. COMBINED + BREAKDOWN (owner ruling 2026-10-12, second message: "gains
//      should be added and shown as a cumulative 'this is how many streams we
//      got' and then also showing us the breakdown per platform"). The
//      headline gain is ONE combined figure (`combined.gain`) = the sum of each
//      platform's gain, each over its OWN window (rule 2), always shipped with
//      its per-platform breakdown (`combined.breakdown`), the services it
//      covers (`coverage` "4 of 5 services", `includedPlatforms`), the
//      platforms left out and why (`excludedPlatforms`: no prior reading, a
//      basis change, an unconfirmed drop, or not read inside the window) and
//      the span range ("over 7-9 days"; `everySpanIsWindow` is the only
//      licence to say "this week"). The lifetime has the same shape
//      (`combined.lifetime` = lifetimeTotal). Spotify's own 7-day figure is
//      never part of any sum. The old ambiguous top-level abs/current/prior/
//      pct/windowStart/windowEnd are gone.
//   5. Group figures carry tracks { read, measured, total } ("N of M tracks").
//   6. apple ≡ applemusic; youtube (video) ≠ youtubemusic — the shared
//      registry (presentation/platform-registry.js) folds keys.
//
// Markers, never gains: a lane with no same-basis reading at least
// MIN_SPAN_DAYS older is `joined` ('first-reading' | 'too-recent'); a lane
// whose earlier readings are all on another basis segment is `basisChanged`;
// a lane whose latest reading is an unconfirmed Apple drop is `unconfirmed`.
// Apple drops are classified ONCE per artist capture day by appleDropVerdicts
// (restated / bad reading / pending), from the readings immediately after the
// drop only, so a verdict never flips when a song later passes its old peak.

const { getBasePlatform } = require('../../db/helpers/platform');
const {
  foldStreamingPlatform, baseStreamingPlatform, streamingPlatformLabel, streamingPlatformOrder, isRoundedService,
} = require('./platform-registry');
const { weakestBasis } = require('./data-through');
// 1.9 Plan E task 7 (B9): each reading carries its source facts; a service
// row hands on its newest reading's.
const { sourceFactsForReading, newestFacts } = require('./source-facts');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_DAYS = 7;
// A prior reading must be at least this many days older than the latest one;
// closer readings are too short to state a week (a 1-day gain × 7 is not a week).
const MIN_SPAN_DAYS = 4;
// A prior reading more than MAX_SPAN_FACTOR × windowDays older than the latest
// one is too old to be a "went up" figure (a 4-month gain is not a week): the
// lane is excluded and named ('prior-too-old'), never folded into a headline.
// 3× (21 days for a week) keeps real sparse cadences measured — Delia Marsh's
// Apple Music spans 15 days and Elias Thorne's 14 (fixture-20261012).
const MAX_SPAN_FACTOR = 3;

// Platforms whose lifetime counter is split by basis instead of clamped to a
// running maximum. Apple Music for Artists restates its lifetime plays (both
// artists' readings dropped between Aug 29/Sep 6 and Sep 12, 2026, and stayed
// down), so keeping the old maximum hid a 20,841-stream gap for Delia Marsh
// and froze Apple's weekly change at 0. See appleDropVerdicts for how a drop
// is told apart from a bad reading.
const BASIS_SPLIT_PLATFORMS = new Set(['applemusic', 'apple']);

function _num(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// 'YYYY-MM-DD' from an ISO date or timestamp; null when unparseable.
function dayOf(iso) {
  const s = String(iso == null ? '' : iso);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

function _dayNum(day) {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / DAY_MS) : null;
}

function _numToDay(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

function _parsePayload(row) {
  if (!row) return {};
  if (row.payload && typeof row.payload === 'object') return row.payload;
  if (typeof row.payload_json !== 'string' || !row.payload_json) return {};
  try { return JSON.parse(row.payload_json) || {}; } catch (_) { return {}; }
}

function isBasisSplitPlatform(platformKey) {
  if (!platformKey) return false;
  return BASIS_SPLIT_PLATFORMS.has(getBasePlatform(String(platformKey)));
}

/**
 * streamBasisKey(row) → string
 *
 * The basis a cumulative reading was taken on: (row source, payload source,
 * capture period, streamsBasis). Readings with different keys are never
 * differenced against each other. `signals.period` is deliberately NOT part
 * of the key: it describes the `plays` signal shown beside the lifetime
 * column, not the streams column itself (Delia's l28-tagged Sep 12 readings
 * agree with her Sep 19 ltd readings to within a few streams per song).
 */
function streamBasisKey(row) {
  const p = _parsePayload(row);
  return [
    row && row.source ? String(row.source) : '',
    p.source != null ? String(p.source) : '',
    p.period != null ? String(p.period) : '',
    p.streamsBasis != null ? String(p.streamsBasis) : '',
  ].join('|');
}

// One step of the Apple basis state machine, shared by the verdict pass
// (appleDropVerdicts) and the apply pass (normalizeCumulativeStreams) so both
// see the same running maximum. `state` = { runMax, lastKey }. Returns the
// outcome kind; a drop's outcome is the verdict of its capture day.
function _appleStep(state, s, key, verdict) {
  let kind;
  if (state.runMax == null) { kind = 'first'; state.runMax = s; }
  else if (key !== state.lastKey) { kind = 'source'; state.runMax = s; }
  else if (s >= state.runMax) { kind = 'up'; state.runMax = s; }
  else if (verdict === 'restated') { kind = 'restated'; state.runMax = s; }
  else if (verdict === 'pending') { kind = 'pending'; }
  else { kind = 'clamp'; }
  state.lastKey = key;
  return kind;
}

/**
 * appleDropVerdicts(points) → Map<'YYYY-MM-DD', 'restated' | 'bad' | 'pending'>
 *
 * Classifies every capture DAY on which at least one Apple lane read LOWER
 * than its running maximum on the same basis key. Lanes are
 * (release_id, platform_key); pass every Apple point of ONE artist so the
 * verdict is artist-wide (Apple restates a whole catalog on one day).
 *
 * The verdict is FINAL once any dropped lane has its next reading, and it
 * never looks further ahead than that one next reading, so a song whose new
 * basis later overtakes its old peak is never reclassified (the defect that
 * froze Apple's weekly change at 0 again):
 *   • each dropped lane with a next reading votes RECOVERED (next ≥ the old
 *     maximum) or NOT RECOVERED;
 *   • more NOT RECOVERED than RECOVERED → 'restated': every drop that day
 *     starts a new basis (Elias and Delia, Sep 12 2026 — 10/11 and 84/85 lanes
 *     dropped and stayed down; Elias's 'September' 519 → 462 → 521 is part of
 *     that restatement, so its week is +59 on the new basis);
 *   • otherwise 'bad': the drops are bad readings and are clamped (Elias,
 *     Jun 9 2026: every imported reading fell ~95% and the next capture was
 *     back above the old level);
 *   • no dropped lane has a next reading yet → 'pending' (unconfirmed: the
 *     lifetime is held at the confirmed level, and the weekly figure names
 *     the drop instead of measuring from it).
 */
function appleDropVerdicts(points) {
  const lanes = new Map();
  for (const p of (points || [])) {
    if (!p || !isBasisSplitPlatform(p.platform_key)) continue;
    const v = _num(p.streams);
    const day = dayOf(p.captured_at);
    if (v == null || !day) continue;
    const id = `${p.release_id != null ? p.release_id : ''}\u0000${p.platform_key}`;
    if (!lanes.has(id)) lanes.set(id, []);
    lanes.get(id).push({ at: String(p.captured_at), day, value: v, key: streamBasisKey(p) });
  }
  const byDay = new Map(); // day -> [{ lane, idx }]
  const laneList = [];
  for (const raw of lanes.values()) {
    raw.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const rs = [];
    for (const r of raw) {
      if (rs.length && rs[rs.length - 1].day === r.day) rs[rs.length - 1] = r;
      else rs.push(r);
    }
    const lane = { rs, state: { runMax: null, lastKey: null } };
    laneList.push(lane);
    rs.forEach((r, idx) => {
      if (!byDay.has(r.day)) byDay.set(r.day, []);
      byDay.get(r.day).push({ lane, idx });
    });
  }
  const verdicts = new Map();
  for (const day of Array.from(byDay.keys()).sort()) {
    const entries = byDay.get(day);
    let recovered = 0;
    let notRecovered = 0;
    let drops = 0;
    for (const { lane, idx } of entries) {
      const r = lane.rs[idx];
      const st = lane.state;
      if (st.runMax == null || r.key !== st.lastKey || r.value >= st.runMax) continue;
      drops += 1;
      const next = lane.rs[idx + 1];
      if (!next) continue;
      if (next.value >= st.runMax) recovered += 1; else notRecovered += 1;
    }
    let verdict = null;
    if (drops > 0) {
      verdict = recovered + notRecovered === 0 ? 'pending'
        : (notRecovered > recovered ? 'restated' : 'bad');
      verdicts.set(day, verdict);
    }
    for (const { lane, idx } of entries) {
      const r = lane.rs[idx];
      _appleStep(lane.state, r.value, r.key, verdict);
    }
  }
  return verdicts;
}

// ONE running-max counter lane (every platform except Apple), judged from the
// readings on the next capture days only, so a verdict is final once those
// readings exist and never flips when the song later passes an old peak.
// 2026-09-27 optimize-16 W2 integration (u211 parity): the plain running
// maximum froze a song at one bad HIGH reading until it grew past it —
// Elias Thorne's Amazon "Marlow" 507 → 609 (May 25) → 511 → … → 534 was held at
// 609 for four months, so its real Sep 13 → Sep 20 week (531 → 534) counted 0.
//   • SPIKE: a reading above the confirmed level whose next TWO capture days
//     both read lower than it, yet no lower than the confirmed level, is an
//     outlier. It is excluded: held at the confirmed level and flagged
//     `spikeFrom` (the raw reading); the song resumes from the persistent
//     level (Marlow: 507 → [609 excluded] → 511 → … → 534; its SoundCloud
//     141 → 145 → 141, Spotify 22,096 → 22,997 → 22,213).
//   • BAD LOW READING: a reading below the confirmed level whose next capture
//     day is back at or above it is clamped to the level (`clampedFrom`), as
//     before (Pandora's Jun 1 2026 partial scrape of every song).
//   • RESET: a reading below the confirmed level whose next capture day is
//     ALSO below it (the lower level persists, and it is below the level the
//     song held before any spike) starts a new basis segment, exactly like an
//     Apple restatement but with reason 'reset': the lifetime is the latest
//     reading, the earlier level is disclosed, and no gain or loss is counted
//     across the break (Elias Thorne's Amazon "September" 24 on Aug 30 → 3, 4, 6).
//   • A lower NEWEST reading (no next capture yet) is clamped, as before.
function _normalizeCounterLane(points, idxs, out) {
  const rs = [];
  for (const i of idxs) {
    const s = _num(points[i].streams);
    if (s != null) rs.push({ i, s, day: dayOf(points[i].captured_at), at: String(points[i].captured_at) });
  }
  // Judged in capture order even when a caller interleaves two provenances
  // of one lane (loadStreamsByService aliases youtubemusic → youtube after
  // ordering by the raw key); stable, so same-instant rows keep their order.
  rs.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  // The last reading of each capture day, in order, and each reading's day slot.
  const days = [];
  const slot = [];
  for (const r of rs) {
    if (!days.length || days[days.length - 1].day !== r.day) days.push({ day: r.day, s: r.s });
    else days[days.length - 1].s = r.s;
    slot.push(days.length - 1);
  }
  let lvl = null;
  let seg = 0;
  let lastAt = null;
  for (let k = 0; k < rs.length; k++) {
    const { i, s } = rs[k];
    const p = points[i];
    const n1 = days[slot[k] + 1] ? days[slot[k] + 1].s : null;
    const n2 = days[slot[k] + 2] ? days[slot[k] + 2].s : null;
    const stamp = (row) => (seg > 0 ? { ...row, basisSeg: seg } : row);
    let row = p;
    if (lvl == null) {
      lvl = s;
      row = stamp(p);
    } else if (s > lvl) {
      if (n1 != null && n2 != null && n1 < s && n2 < s && n1 >= lvl && n2 >= lvl) {
        row = stamp({ ...p, streams: lvl, spikeFrom: s });
      } else {
        lvl = s;
        row = stamp(p);
      }
    } else if (s === lvl) {
      row = stamp(p);
    } else if (n1 == null || n1 >= lvl) {
      row = stamp({ ...p, streams: lvl, clampedFrom: s });
    } else {
      const previous = lvl;
      seg += 1;
      lvl = s;
      row = { ...p, basisSeg: seg, basisChange: { reason: 'reset', previous, previousAt: lastAt } };
    }
    if (row !== p) out[i] = row;
    lastAt = p.captured_at;
  }
}

/**
 * normalizeCumulativeStreams(points, { appleVerdicts }?) → points (same length and order)
 *
 * `points` MUST be ASC by captured_at. Null readings pass through untouched.
 *   • Most platforms: the running-maximum clamp, judged by the next capture
 *     days (_normalizeCounterLane): a lower reading that recovers is a bad
 *     reading and is clamped (`clampedFrom`); an isolated HIGH reading the
 *     next two captures fall back from is an excluded spike (`spikeFrom`,
 *     held at the confirmed level); a lower level that persists is a counter
 *     reset (a new `basisSeg`, `basisChange.reason === 'reset'`).
 *   • Apple (BASIS_SPLIT_PLATFORMS): split into basis segments instead.
 *       - a change of streamBasisKey starts a new segment (`basisChange`
 *         reason 'source');
 *       - a lower reading takes its capture day's verdict from
 *         appleDropVerdicts (the artist-wide map in `opts.appleVerdicts` when
 *         given, else computed from these points): 'restated' starts a new
 *         segment (the latest reading is the lifetime figure, the earlier
 *         higher one is disclosed as `basisChange`); 'bad' is clamped
 *         (`clampedFrom`); 'pending' is held at the confirmed level and marked
 *         `unconfirmedDrop: { value, held }`.
 *     Every Apple reading carries `basisSeg` (0-based per platform).
 */
function normalizeCumulativeStreams(points, opts) {
  if (!Array.isArray(points) || points.length === 0) return Array.isArray(points) ? points : [];
  const out = points.slice();
  const idxByPlatform = new Map();
  for (let i = 0; i < points.length; i++) {
    const pk = points[i] && points[i].platform_key;
    if (!idxByPlatform.has(pk)) idxByPlatform.set(pk, []);
    idxByPlatform.get(pk).push(i);
  }
  let localVerdicts = null;
  const given = opts && opts.appleVerdicts instanceof Map ? opts.appleVerdicts : null;
  for (const [pk, idxs] of idxByPlatform.entries()) {
    if (!isBasisSplitPlatform(pk)) {
      _normalizeCounterLane(points, idxs, out);
      continue;
    }
    if (!localVerdicts) localVerdicts = appleDropVerdicts(points);
    const state = { runMax: null, lastKey: null };
    let seg = 0;
    let lastVal = null;
    let lastAt = null;
    for (const i of idxs) {
      const p = points[i];
      const s = _num(p.streams);
      if (s == null) continue;
      const day = dayOf(p.captured_at);
      // An artist-wide verdict wins; a same-day wobble the day-level pass
      // never saw is a bad reading.
      const verdict = (given && given.get(day)) || localVerdicts.get(day) || 'bad';
      const held = state.runMax;
      const kind = _appleStep(state, s, streamBasisKey(p), verdict);
      let row;
      if (kind === 'first' || kind === 'up') row = { ...p, basisSeg: seg };
      else if (kind === 'source') {
        seg += 1;
        row = { ...p, basisSeg: seg, basisChange: { reason: 'source', previous: lastVal, previousAt: lastAt } };
      } else if (kind === 'restated') {
        seg += 1;
        row = { ...p, basisSeg: seg, basisChange: { reason: 'restated', previous: held, previousAt: lastAt } };
      } else if (kind === 'pending') {
        row = { ...p, streams: held, basisSeg: seg, clampedFrom: s, unconfirmedDrop: { value: s, held } };
      } else {
        row = { ...p, streams: held, basisSeg: seg, clampedFrom: s };
      }
      out[i] = row;
      lastVal = _num(row.streams);
      lastAt = p.captured_at;
    }
  }
  return out;
}

/**
 * lanesFromPoints(points, owner?, { peerLabel }?) → [{ id, owner, platform, readings }]
 *
 * One lane per STREAMING PLATFORM over already-normalized points (ASC):
 * `platform` is the registry's canonical key (platform-registry.js:
 * `apple` → `applemusic`; `youtube` and `youtubemusic` stay separate).
 * readings = [{ day, at, value, seg, pending?, raw?, own7d? }], real readings
 * only, one per UTC day (the last reading of a day wins). `pending` marks an
 * unconfirmed Apple drop (value = the held confirmed level, raw = the lower
 * reading). `own7d` is Spotify's OWN 7-day figure from the payload
 * (last7dStreams / streamsByWindow['7d']) — a cross-check only, never used for
 * a gain or a rank. `owner` (e.g. a release id) keeps two releases on one
 * platform apart when lanes are pooled for an album or the catalog. Each
 * reading carries `sourceFacts` (source-facts.js); peerLabel names the Mac
 * that read it.
 */
function lanesFromPoints(points, owner, { peerLabel } = {}) {
  const byPk = new Map();
  const rawKeys = new Map(); // lane -> Map<reading, raw platform_key> (local: never kept on the lane)
  for (const p of (points || [])) {
    if (!p) continue;
    const v = _num(p.streams);
    if (v == null) continue;
    const day = dayOf(p.captured_at);
    if (!day) continue;
    const pk = foldStreamingPlatform(p.platform_key);
    let lane = byPk.get(pk);
    if (!lane) {
      lane = { id: owner != null ? `${owner}|${pk}` : String(pk), owner: owner != null ? owner : null, platform: pk, readings: [] };
      byPk.set(pk, lane);
    }
    const r = { day, at: p.captured_at, value: v, seg: Number.isInteger(p.basisSeg) ? p.basisSeg : 0 };
    // 1.9 N2: how this reading's day was set ('reported' | 'assumed' | 'read-day' | null).
    r.sourceFacts = sourceFactsForReading(p, { peerLabel });
    r.basis = r.sourceFacts.dataThroughBasis;
    const rawKey = String(p.platform_key == null ? '' : p.platform_key).trim().toLowerCase();
    if (!rawKeys.has(lane)) rawKeys.set(lane, new Map());
    rawKeys.get(lane).set(r, rawKey);
    if (p.unconfirmedDrop) { r.pending = true; r.raw = _num(p.unconfirmedDrop.value); }
    if (baseStreamingPlatform(pk) === 'spotify') {
      const own = _spotifyOwn7d(p);
      if (own != null) r.own7d = own;
    }
    const last = lane.readings[lane.readings.length - 1];
    if (last && last.day === day) lane.readings[lane.readings.length - 1] = r;
    else lane.readings.push(r);
  }
  // normalizeCumulativeStreams numbers basis segments per RAW platform_key, so
  // a lane that folded two raw keys (`apple` + `applemusic`) has two
  // independent seg numberings: when either restated (seg ≠ 0), tag each seg
  // with its raw key so a gain is never differenced across the two.
  const lanes = Array.from(byPk.values());
  for (const lane of lanes) {
    const keys = rawKeys.get(lane);
    const distinct = new Set(lane.readings.map((r) => keys.get(r)));
    if (distinct.size > 1 && lane.readings.some((r) => r.seg !== 0)) {
      lane.readings = lane.readings.map((r) => ({ ...r, seg: `${keys.get(r)}#${r.seg}` }));
    }
  }
  return lanes;
}

// Spotify's own 7-day figure from a point's payload (cross-check only).
function _spotifyOwn7d(point) {
  const pl = _parsePayload(point);
  const direct = _num(pl.last7dStreams);
  if (direct != null) return direct;
  const sig = pl.signals && typeof pl.signals === 'object' ? pl.signals : {};
  const byWin = (sig.streamsByWindow && typeof sig.streamsByWindow === 'object') ? sig.streamsByWindow
    : (pl.streamsByWindow && typeof pl.streamsByWindow === 'object' ? pl.streamsByWindow : null);
  return byWin ? _num(byWin['7d']) : null;
}

// Newest reading day across lanes.
function newestDay(lanes) {
  let end = null;
  for (const lane of (lanes || [])) {
    const rs = lane && lane.readings;
    if (!rs || !rs.length) continue;
    const d = rs[rs.length - 1].day;
    if (!end || d > end) end = d;
  }
  return end;
}

// The weakest data-through basis among the lanes whose newest reading is on
// newestDay(lanes) (order reported, assumed, read-day, null; a reading that
// carries no basis is null). null when there is no reading.
function newestDayBasis(lanes) {
  const end = newestDay(lanes);
  if (!end) return null;
  const list = [];
  for (const lane of (lanes || [])) {
    const rs = lane && lane.readings;
    if (!rs || !rs.length) continue;
    const last = rs[rs.length - 1];
    if (last.day === end) list.push(last.basis == null ? null : last.basis);
  }
  return weakestBasis(list);
}

function _round1Pct(abs, prior) {
  return prior > 0 ? Math.round((abs / prior) * 1000) / 10 : null;
}

function _round1(n) {
  return Math.round(n * 10) / 10;
}

// A gain over `span` days as a per-`windowDays` rate (exact when span equals
// the window; rounded to one decimal otherwise — a surface prints it with ≈).
function _perWeek(gain, span, windowDays) {
  if (gain == null || !(span > 0)) return null;
  return span === windowDays ? gain : (gain * windowDays) / span;
}

function _windowDaysOf(opts) {
  return opts && Number.isInteger(opts.windowDays) && opts.windowDays > 0
    ? opts.windowDays : DEFAULT_WINDOW_DAYS;
}

// Lanes grouped by canonical platform, readings capped at `capDn` (inclusive),
// two lanes of ONE owner on ONE canonical platform (a caller that kept `apple`
// and `applemusic` apart) merged into one counter (last reading of a day wins).
// Each source lane's basis segments were numbered independently, so when any
// of them has a restatement (seg ≠ 0) the merged segs are tagged with their
// source lane (`<id>#<seg>`): a gain is never differenced across two counters'
// independent segment numbering.
// → Map<platform, [{ owner, id, ownerKey, readings }]>
function _foldLanes(lanes, capDn) {
  const byPlatform = new Map();
  for (const lane of (lanes || [])) {
    if (!lane || !Array.isArray(lane.readings)) continue;
    const pk = foldStreamingPlatform(lane.platform);
    if (!pk) continue;
    const rs = lane.readings.filter((r) => r && r.day && (capDn == null || _dayNum(r.day) <= capDn));
    if (!rs.length) continue;
    if (!byPlatform.has(pk)) byPlatform.set(pk, new Map());
    const byOwner = byPlatform.get(pk);
    // Lanes without an owner are one release (lanesFromPoints(points) with no
    // owner): they share one owner key, so its tracks total is 1.
    const ownerKey = lane.owner != null ? `o:${lane.owner}` : 'o:';
    if (!byOwner.has(ownerKey)) byOwner.set(ownerKey, { owner: lane.owner != null ? lane.owner : null, id: lane.id, ownerKey, sources: [] });
    byOwner.get(ownerKey).sources.push({ id: lane.id != null ? String(lane.id) : String(byOwner.get(ownerKey).sources.length), rs });
  }
  const result = new Map();
  for (const [pk, byOwner] of byPlatform) {
    const out = [];
    for (const g of byOwner.values()) {
      let readings;
      if (g.sources.length === 1) readings = g.sources[0].rs.slice();
      else {
        const tag = g.sources.some((src) => src.rs.some((r) => r.seg !== 0));
        const merged = [];
        g.sources.forEach((src, k) => {
          for (const r of src.rs) merged.push(tag ? { ...r, seg: `${k}:${src.id}#${r.seg}` } : r);
        });
        merged.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1
          : (String(a.at) < String(b.at) ? -1 : String(a.at) > String(b.at) ? 1 : 0)));
        readings = [];
        for (const r of merged) {
          if (readings.length && readings[readings.length - 1].day === r.day) readings[readings.length - 1] = r;
          else readings.push(r);
        }
      }
      out.push({ owner: g.owner, id: g.id, ownerKey: g.ownerKey, readings });
    }
    result.set(pk, out);
  }
  return result;
}

const _sortByPlatform = (a, b) => (a.platform < b.platform ? -1 : a.platform > b.platform ? 1 : 0);
const _byDateThenPlatform = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : _sortByPlatform(a, b));

/**
 * _laneWeek(readings, windowDays) — one lane's gain, ending on its OWN newest
 * reading. The prior is the same-basis reading NEAREST to (latest − windowDays)
 * among readings at least MIN_SPAN_DAYS older than the latest (a tie goes to
 * the older reading, so a span is never shorter than it needs to be).
 *   { kind: 'gain', latest, prior, gain, span }
 *   { kind: 'unconfirmed', latest }               (newest is an unconfirmed Apple drop)
 *   { kind: 'basisChanged', latest, segStart, previous }  (no same-basis prior)
 *   { kind: 'joined', latest, first, reason }     ('first-reading' | 'too-recent')
 *   { kind: 'tooOld', latest, prior, span }       (only same-basis prior is > MAX_SPAN_FACTOR × window old)
 */
function _laneWeek(rs, windowDays) {
  const latest = rs[rs.length - 1];
  if (latest.pending) return { kind: 'unconfirmed', latest };
  const L = _dayNum(latest.day);
  const target = L - windowDays;
  const maxSpan = MAX_SPAN_FACTOR * windowDays;
  let best = null;
  let bestDn = null;
  let tooOld = null;
  for (let i = rs.length - 2; i >= 0; i--) {
    const r = rs[i];
    const dn = _dayNum(r.day);
    if (dn == null || L - dn < MIN_SPAN_DAYS) continue;
    if (r.seg !== latest.seg) continue;
    if (r.pending) continue;
    if (L - dn > maxSpan) {
      if (!tooOld) tooOld = r; // newest same-basis reading beyond the cap
      continue;
    }
    const dist = Math.abs(dn - target);
    const bestDist = best ? Math.abs(bestDn - target) : Infinity;
    if (dist < bestDist || (dist === bestDist && dn < bestDn)) { best = r; bestDn = dn; }
  }
  if (best) return { kind: 'gain', latest, prior: best, gain: latest.value - best.value, span: L - bestDn };
  if (tooOld) return { kind: 'tooOld', latest, prior: tooOld, span: L - _dayNum(tooOld.day) };
  const segIdx = rs.findIndex((r) => r.seg === latest.seg);
  if (segIdx > 0) return { kind: 'basisChanged', latest, segStart: rs[segIdx], previous: rs[segIdx - 1] };
  return { kind: 'joined', latest, first: rs[0], reason: rs.length === 1 ? 'first-reading' : 'too-recent' };
}

const NO_GAIN_REASON_ORDER = Object.freeze(['unconfirmed-drop', 'basis-changed', 'prior-too-old', 'first-reading', 'too-recent']);

const EMPTY_COMBINED = Object.freeze({
  gain: null,
  perWeek: null,
  priorLifetime: null,
  pct: null,
  fromDate: null,
  toDate: null,
  rangeDays: null,
  spanRange: null,
  everySpanIsWindow: false,
  dataThroughRange: null,
  includedPlatforms: Object.freeze([]),
  excludedPlatforms: Object.freeze([]),
  coverage: Object.freeze({ n: 0, of: 0 }),
  tracks: null,
  breakdown: Object.freeze([]),
  lifetime: null,
});

const EMPTY_WEEKLY = Object.freeze({
  windowDays: DEFAULT_WINDOW_DAYS,
  artistEnd: null,
  combined: EMPTY_COMBINED,
  perPlatform: Object.freeze([]),
  notCaptured: Object.freeze([]),
  joined: Object.freeze([]),
  basisChanged: Object.freeze([]),
  unconfirmed: Object.freeze([]),
  priorTooOld: Object.freeze([]),
  lifetimeTotal: null,
  tracks: Object.freeze({ withReading: 0, measured: 0, total: 0 }),
});

/**
 * combineWeekly(perPlatform, lifetimeTotal, windowDays) -> Combined
 *
 * Rule 4: ONE combined gain built from the per-platform results, never from
 * raw lanes, so the breakdown always adds up to the headline.
 *   Combined = {
 *     gain,                 // sum of perPlatform[i].gain over includedPlatforms (null when none, never 0)
 *     perWeek,              // sum of per-platform per-7-day rates (= gain when everySpanIsWindow)
 *     priorLifetime, pct,   // sum of the included platforms' priors; gain / priorLifetime
 *     fromDate, toDate,     // earliest prior day, newest reading day among included
 *     rangeDays,            // toDate − fromDate (≥ spanRange.max when lanes end on different days)
 *     spanRange: { min, max } | null,   // "over 7-9 days" (min === max -> "over 7 days")
 *     everySpanIsWindow,    // true only when every included span is exactly windowDays ("this week")
 *     dataThroughRange: { from, to } | null, // included platforms' own window ends
 *     includedPlatforms: [platform],
 *     excludedPlatforms: [{ platform, label, reason, dataThrough }],
 *        // reason: 'not-read-recently' (stale) | 'unconfirmed-drop' | 'basis-changed'
 *        //         | 'prior-too-old' (only prior > MAX_SPAN_FACTOR × window back)
 *        //         | 'first-reading' | 'too-recent' (no usable prior reading)
 *     coverage: { n, of },  // "n of `of` services" (of = every platform with a reading)
 *     tracks: { measured, total, perService: { min, max } | null, complete } | null,
 *                           // rule 5: measured = tracks with a gain on ≥ 1 included service;
 *                           // perService = fewest/most tracks one included service measured;
 *                           // complete = every included service measured every track
 *     breakdown: [{ platform, label, gain, perWeek, spanDays, spanMinDays,
 *                   spanMaxDays, fromDate, toDate, rangeDays, dataThrough,
 *                   lifetime, lifetimeFrom, tracks: { read, fresh, measured, total },
 *                   included, excludedReason }],  // included first (gain desc), then excluded
 *     lifetime,             // lifetimeTotal (all-services cumulative + its coverage) | null
 *   }
 */
function combineWeekly(perPlatform, lifetimeTotal, windowDays) {
  const list = Array.isArray(perPlatform) ? perPlatform : [];
  const wd = Number.isInteger(windowDays) && windowDays > 0 ? windowDays : DEFAULT_WINDOW_DAYS;
  const included = [];
  const excluded = [];
  for (const p of list) {
    let reason = null;
    if (p.stale) reason = 'not-read-recently';
    else if (p.gain == null) reason = p.noGainReason || 'first-reading';
    // Interim (2026-11-09): a service that rounds its counts at the source
    // (YouTube Music "13K" → "14K") can jump a whole display step in one
    // week, so its weekly change is not measurable. Its lifetime still shows.
    else if (isRoundedService(p.platform)) reason = 'rounded-counts';
    if (reason) excluded.push({ p, reason });
    else included.push(p);
  }
  const has = included.length > 0;
  let gain = 0;
  let prior = 0;
  let perWeekSum = 0;
  let min = null;
  let max = null;
  let fromDate = null;
  let toDate = null;
  let dtFrom = null;
  let dtTo = null;
  for (const p of included) {
    gain += p.gain;
    prior += p.priorLifetime || 0;
    perWeekSum += p.perWeek != null ? p.perWeek : 0;
    min = min == null ? p.spanMinDays : Math.min(min, p.spanMinDays);
    max = max == null ? p.spanMaxDays : Math.max(max, p.spanMaxDays);
    if (!fromDate || p.fromDate < fromDate) fromDate = p.fromDate;
    if (!toDate || p.toDate > toDate) toDate = p.toDate;
    if (!dtFrom || p.dataThrough < dtFrom) dtFrom = p.dataThrough;
    if (!dtTo || p.dataThrough > dtTo) dtTo = p.dataThrough;
  }
  const everySpanIsWindow = has && min === wd && max === wd;
  // Rule 5 for the combined gain: which tracks it covers. `measured` = tracks
  // with a gain on at least one included service; `perService` = the fewest
  // and most tracks any one included service measured ("5–11 of 11 tracks").
  const measuredOwners = new Set();
  let tMin = null;
  let tMax = null;
  let tTotal = 0;
  for (const p of included) {
    for (const l of (p.lanes || [])) if (l.gain != null) measuredOwners.add(l.owner == null ? '' : String(l.owner));
    const m = p.tracks ? p.tracks.measured : null;
    if (Number.isInteger(m)) {
      tMin = tMin == null ? m : Math.min(tMin, m);
      tMax = tMax == null ? m : Math.max(tMax, m);
    }
    if (p.tracks && Number.isInteger(p.tracks.total)) tTotal = Math.max(tTotal, p.tracks.total);
  }
  const tracks = has ? {
    measured: measuredOwners.size,
    total: tTotal,
    perService: tMin == null ? null : { min: tMin, max: tMax },
    complete: tMin != null && tMin >= tTotal,
  } : null;
  const row = (p, inc, reason) => ({
    platform: p.platform,
    label: p.label,
    gain: inc ? p.gain : null,
    perWeek: inc ? p.perWeek : null,
    spanDays: inc ? p.spanDays : null,
    spanMinDays: inc ? p.spanMinDays : null,
    spanMaxDays: inc ? p.spanMaxDays : null,
    fromDate: inc ? p.fromDate : null,
    toDate: inc ? p.toDate : null,
    rangeDays: inc ? p.rangeDays : null,
    dataThrough: p.dataThrough,
    dataThroughBasis: p.dataThroughBasis != null ? p.dataThroughBasis : null,
    lifetime: p.lifetime,
    lifetimeFrom: p.lifetimeFrom != null ? p.lifetimeFrom : null,
    tracks: p.tracks || null,
    included: inc,
    excludedReason: inc ? null : reason,
  });
  const breakdown = included.slice()
    .sort((a, b) => b.gain - a.gain || streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform) || _sortByPlatform(a, b))
    .map((p) => row(p, true, null))
    .concat(excluded.map(({ p, reason }) => row(p, false, reason)));
  return {
    gain: has ? gain : null,
    perWeek: !has ? null : (everySpanIsWindow ? gain : _round1(perWeekSum)),
    priorLifetime: has ? prior : null,
    pct: has ? _round1Pct(gain, prior) : null,
    fromDate: has ? fromDate : null,
    toDate: has ? toDate : null,
    rangeDays: has ? _dayNum(toDate) - _dayNum(fromDate) : null,
    spanRange: has ? { min, max } : null,
    everySpanIsWindow,
    dataThroughRange: has ? { from: dtFrom, to: dtTo } : null,
    includedPlatforms: included.map((p) => p.platform),
    excludedPlatforms: excluded.map(({ p, reason }) => ({ platform: p.platform, label: p.label, reason, dataThrough: p.dataThrough, dataThroughBasis: p.dataThroughBasis != null ? p.dataThroughBasis : null })),
    coverage: { n: included.length, of: list.length },
    tracks,
    breakdown,
    lifetime: lifetimeTotal || null,
  };
}

/**
 * weeklyStreamsChange(lanes, { windowDays = 7, endDay, owners }?) →
 *   { windowDays, artistEnd,
 *     combined: Combined,   // HEADLINE gain = sum of per-platform gains + breakdown (combineWeekly)
 *     perPlatform: [PlatformWeek], notCaptured: [{ platform, lastCapture }],
 *     joined: [{ platform, owner, date, at, baseline, reason }],
 *     basisChanged: [{ platform, owner, date, value, previous, previousDate }],
 *     unconfirmed: [{ platform, owner, date, value, held }],
 *     priorTooOld: [{ platform, owner, date, priorDate, spanDays }],
 *     lifetimeTotal: { value, services, platforms, dataThroughFrom, dataThroughTo,
 *                      coverage: { n, of },
 *                      lifetimeFrom,   // oldest newest-reading of any lane in the total
 *                      dataThroughByPlatform: [{ platform, label, dataThrough, lifetimeFrom, tracksRead, tracksBehind }],
 *                      tracks: { withReading, total } } | null,
 *     tracks: { withReading, measured, total } }   // N of M tracks
 *
 * CANONICAL STREAMING DEFINITION (owner ruling 2026-10-12; numbers-17 U1).
 * Everything is computed PER PLATFORM (canonical registry key) with EACH
 * platform's own newest reading as its window end — never one artist-wide end
 * day. The combined headline (`combined`) is built FROM these per-platform
 * results (rule 4); there is no top-level abs/current/prior/pct any more:
 *
 * PlatformWeek = {
 *   platform, label,
 *   dataThrough,          // this platform's newest reading day (its window end)
 *   dataThroughBasis,     // how that day was set, weakest among the lanes read on it (newestDayBasis)
 *   lifetime,             // HEADLINE: Σ every lane's newest lifetime reading (rule 1)
 *   lifetimeFrom,         // oldest of those readings (< dataThrough when a lane is stale)
 *   tracks: { read, fresh, measured, total }, // "N of M tracks" (read = lanes in lifetime,
 *                         // fresh = read inside this platform's window, measured = with a gain)
 *   stale,                // true when dataThrough ≤ artistEnd − windowDays (also in notCaptured)
 *   gain,                 // Σ same-basis lane gains (null when no lane measured — never 0)
 *   priorLifetime, pct,   // Σ the priors of the measured lanes; gain / priorLifetime
 *   fromDate, toDate,     // the dates the gain covers (union over lanes)
 *   rangeDays,            // toDate − fromDate: print fromDate–toDate only beside this, not spanDays
 *   spanDays,             // the span in days (null when lanes' spans differ)
 *   spanMinDays, spanMaxDays,
 *   perWeek,              // gain per windowDays (= gain when every span equals the window; else rounded to 0.1 → print with ≈)
 *   noGainReason,         // null | 'unconfirmed-drop' | 'basis-changed' | 'prior-too-old' | 'first-reading' | 'too-recent'
 *                         //   | 'rounded-counts' (D14: the service rounds its counts; gain/perWeek/dates null, lifetime kept)
 *   spotifyOwn7d,         // Spotify only, CROSS-CHECK ONLY (never a gain, never a rank) | null:
 *                         //   { value, day, fromDay, sameDay, lanes, perLane: [{ owner, day, value }],
 *                         //     label: "Spotify's own 7-day figure" } — each lane's newest reading in
 *                         //   the window that carries the figure; day/fromDay = newest/oldest of them
 *   staleLanes: [{ owner, lastCapture, value }], // lanes not read inside this platform's window (in lifetime, not in gain)
 *   lanes: [{ owner, latestDay, latest, priorDay, prior, gain, spanDays }],
 * }
 *
 * Lane rule (_laneWeek): gain = newest reading − the same-basis reading
 * nearest to 7 days before it (at least MIN_SPAN_DAYS and at most
 * MAX_SPAN_FACTOR × windowDays older; an older-only prior is a `priorTooOld`
 * marker). A lane with no
 * such reading is a `joined` marker ('first-reading' / 'too-recent'); a lane
 * whose earlier readings are all on another basis is a `basisChanged`
 * marker; an unconfirmed Apple drop is an `unconfirmed` marker. Markers are
 * never a gain and never a 0.
 *
 * `endDay` (optional) is an AS-OF cap: readings after it are ignored; it is
 * never a shared window end. `owners` (array or count) is the number of
 * tracks a group is expected to have, so a track with no lanes at all still
 * counts in "N of M"; default = the distinct owners among `lanes`.
 * `artistEnd` is the newest reading across platforms, used ONLY to flag a
 * platform as stale. perPlatform is ordered by lifetime (largest first).
 * `lifetimeTotal` (= combined.lifetime) is the cross-service lifetime sum:
 * print it only with its service count ("across 4 services"); its parts are
 * perPlatform[].lifetime, each with its own dataThrough.
 */
function weeklyStreamsChange(lanes, opts) {
  const windowDays = _windowDaysOf(opts);
  const capDay = opts && dayOf(opts.endDay);
  const capDn = capDay ? _dayNum(capDay) : null;
  const groups = _foldLanes(lanes, capDn);
  if (!groups.size) return { ...EMPTY_WEEKLY, windowDays };

  const ownerKeys = new Set();
  for (const ls of groups.values()) for (const l of ls) ownerKeys.add(l.ownerKey);
  const ownersOpt = opts && opts.owners;
  const tracksTotal = Array.isArray(ownersOpt) ? new Set(ownersOpt.map(String)).size
    : (Number.isInteger(ownersOpt) && ownersOpt >= 0 ? ownersOpt : ownerKeys.size);

  let artistEnd = null;
  for (const ls of groups.values()) {
    const e = newestDay(ls);
    if (e && (!artistEnd || e > artistEnd)) artistEnd = e;
  }
  const artistEndDn = _dayNum(artistEnd);

  const behindByPlatform = new Map(); // platform → Set of tracks (owners) whose newest reading is ≥ 7 days older than the artist's newest
  const readOwnersByPlatform = new Map(); // platform → Set of tracks (owners) with a reading
  const perPlatform = [];
  const notCaptured = [];
  const joined = [];
  const basisChanged = [];
  const unconfirmed = [];
  const priorTooOld = [];
  const ownersWithReading = new Set();
  const ownersMeasured = new Set();

  for (const [pk, ls] of groups) {
    const dataThrough = newestDay(ls);
    const dataThroughBasis = newestDayBasis(ls);
    const E = _dayNum(dataThrough);
    const stale = E <= artistEndDn - windowDays;
    if (stale) notCaptured.push({ platform: pk, lastCapture: dataThrough });
    let lifetime = 0;
    let read = 0;
    let measured = 0;
    let gain = 0;
    let priorLifetime = 0;
    let perWeekSum = 0;
    let fromDate = null;
    let toDate = null;
    let spanMin = null;
    let spanMax = null;
    let own = null;
    let fresh = 0;
    let lifetimeFrom = null;
    const reasons = new Set();
    const staleLanes = [];
    const laneRows = [];
    for (const lane of ls) {
      const rs = lane.readings;
      const latest = rs[rs.length - 1];
      // Rule 1: the lifetime headline is every lane's latest reading, however
      // old (a track last read May 25 still has those streams). A lane not
      // read inside this platform's window is named in staleLanes and left out
      // of the GAIN only (its window is a different week).
      read += 1;
      lifetime += latest.value;
      if (!readOwnersByPlatform.has(pk)) readOwnersByPlatform.set(pk, new Set());
      readOwnersByPlatform.get(pk).add(lane.ownerKey);
      if (_dayNum(latest.day) <= artistEndDn - 7) {
        if (!behindByPlatform.has(pk)) behindByPlatform.set(pk, new Set());
        behindByPlatform.get(pk).add(lane.ownerKey);
      }
      ownersWithReading.add(lane.ownerKey);
      if (!lifetimeFrom || latest.day < lifetimeFrom) lifetimeFrom = latest.day;
      if (_dayNum(latest.day) <= E - windowDays) {
        staleLanes.push({ owner: lane.owner, lastCapture: latest.day, value: latest.value });
        continue;
      }
      fresh += 1;
      // Cross-check only: the lane's newest reading INSIDE this platform's
      // window that carries Spotify's own 7-day figure (the newest capture may
      // not carry one — Oct 4 2026 had none, Oct 3 had 79). Each lane states
      // its own day; `sameDay` is false when the summed figures are from
      // different days.
      for (let i = rs.length - 1; i >= 0 && _dayNum(rs[i].day) > E - windowDays; i--) {
        const r = rs[i];
        if (r.own7d == null) continue;
        if (!own) own = { value: 0, day: r.day, fromDay: r.day, sameDay: true, lanes: 0, perLane: [], label: "Spotify's own 7-day figure" };
        own.value += r.own7d;
        own.lanes += 1;
        own.perLane.push({ owner: lane.owner, day: r.day, value: r.own7d });
        if (r.day > own.day) own.day = r.day;
        if (r.day < own.fromDay) own.fromDay = r.day;
        own.sameDay = own.day === own.fromDay;
        break;
      }
      const res = _laneWeek(rs, windowDays);
      const row = { owner: lane.owner, latestDay: latest.day, latest: latest.value, priorDay: null, prior: null, gain: null, spanDays: null };
      if (res.kind === 'gain') {
        measured += 1;
        if (!stale) ownersMeasured.add(lane.ownerKey);
        gain += res.gain;
        priorLifetime += res.prior.value;
        perWeekSum += _perWeek(res.gain, res.span, windowDays);
        if (!fromDate || res.prior.day < fromDate) fromDate = res.prior.day;
        if (!toDate || latest.day > toDate) toDate = latest.day;
        spanMin = spanMin == null ? res.span : Math.min(spanMin, res.span);
        spanMax = spanMax == null ? res.span : Math.max(spanMax, res.span);
        row.priorDay = res.prior.day;
        row.prior = res.prior.value;
        row.gain = res.gain;
        row.spanDays = res.span;
      } else if (res.kind === 'tooOld') {
        reasons.add('prior-too-old');
        priorTooOld.push({ platform: pk, owner: lane.owner, date: latest.day, priorDate: res.prior.day, spanDays: res.span });
      } else if (res.kind === 'unconfirmed') {
        reasons.add('unconfirmed-drop');
        unconfirmed.push({ platform: pk, owner: lane.owner, date: latest.day, value: latest.raw, held: latest.value });
      } else if (res.kind === 'basisChanged') {
        reasons.add('basis-changed');
        basisChanged.push({
          platform: pk, owner: lane.owner, date: res.segStart.day,
          value: latest.value, previous: res.previous.value, previousDate: res.previous.day,
        });
      } else {
        reasons.add(res.reason);
        joined.push({ platform: pk, owner: lane.owner, date: res.first.day, at: res.first.at, baseline: latest.value, reason: res.reason });
      }
      laneRows.push(row);
    }
    // D14 at the source: a service that rounds its counts has no weekly change
    // even when one is computable, so every reader of perPlatform inherits the
    // rule. An entry with no gain keeps its own reason; a stale one still
    // reports 'not-read-recently' through combineWeekly (stale wins).
    const roundedOut = measured > 0 && isRoundedService(pk);
    const hasGain = measured > 0 && !roundedOut;
    const noGainReason = hasGain ? null
      : (roundedOut ? 'rounded-counts' : (NO_GAIN_REASON_ORDER.find((r) => reasons.has(r)) || null));
    perPlatform.push({
      platform: pk,
      label: streamingPlatformLabel(pk),
      dataThrough,
      dataThroughBasis,
      lifetime: read > 0 ? lifetime : null,
      lifetimeFrom,
      tracks: { read, fresh, measured, total: tracksTotal },
      stale,
      gain: hasGain ? gain : null,
      priorLifetime: hasGain ? priorLifetime : null,
      pct: hasGain ? _round1Pct(gain, priorLifetime) : null,
      fromDate: hasGain ? fromDate : null,
      toDate: hasGain ? toDate : null,
      rangeDays: hasGain ? _dayNum(toDate) - _dayNum(fromDate) : null,
      spanDays: hasGain && spanMin === spanMax ? spanMin : null,
      spanMinDays: hasGain ? spanMin : null,
      spanMaxDays: hasGain ? spanMax : null,
      perWeek: !hasGain ? null : (spanMin === windowDays && spanMax === windowDays ? gain : _round1(perWeekSum)),
      noGainReason,
      spotifyOwn7d: own,
      staleLanes: staleLanes.sort((a, b) => (String(a.owner) < String(b.owner) ? -1 : 1)),
      lanes: laneRows,
      // B9: the facts of the newest reading behind this row (null when the
      // lanes were built without them).
      sourceFacts: newestFacts(ls.map((lane) => lane.readings[lane.readings.length - 1].sourceFacts || null)),
    });
  }

  perPlatform.sort((a, b) => (b.lifetime || 0) - (a.lifetime || 0)
    || streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform) || _sortByPlatform(a, b));
  notCaptured.sort(_sortByPlatform);
  joined.sort(_byDateThenPlatform);
  basisChanged.sort(_byDateThenPlatform);
  unconfirmed.sort(_byDateThenPlatform);
  priorTooOld.sort(_byDateThenPlatform);

  const withLifetime = perPlatform.filter((p) => p.lifetime != null);
  const lifetimeTotal = withLifetime.length ? {
    value: withLifetime.reduce((a, p) => a + p.lifetime, 0),
    services: withLifetime.length,
    platforms: withLifetime.map((p) => p.platform),
    dataThroughFrom: withLifetime.reduce((m, p) => (!m || p.dataThrough < m ? p.dataThrough : m), null),
    dataThroughTo: withLifetime.reduce((m, p) => (!m || p.dataThrough > m ? p.dataThrough : m), null),
    // 1.9 N2: the weakest basis among the services read on dataThroughTo.
    dataThroughToBasis: (() => {
      const to = withLifetime.reduce((m, p) => (!m || p.dataThrough > m ? p.dataThrough : m), null);
      return weakestBasis(withLifetime.filter((p) => p.dataThrough === to).map((p) => p.dataThroughBasis));
    })(),
    coverage: { n: withLifetime.length, of: perPlatform.length },
    // Rule 1: each part's own data-through day (newest first), so a surface
    // can say "through Oct 4; YouTube through May 25".
    // The oldest newest-reading of any lane in the total, so a service read
    // recently overall can still be named for the tracks it left behind
    // (tracksBehind of tracksRead last read on lifetimeFrom or earlier).
    lifetimeFrom: withLifetime.reduce((m, p) => (p.lifetimeFrom && (!m || p.lifetimeFrom < m) ? p.lifetimeFrom : m), null),
    dataThroughByPlatform: withLifetime
      .map((p) => ({
        platform: p.platform, label: p.label, dataThrough: p.dataThrough,
        dataThroughBasis: p.dataThroughBasis != null ? p.dataThroughBasis : null, lifetimeFrom: p.lifetimeFrom,
        tracksRead: (readOwnersByPlatform.get(p.platform) || { size: p.tracks.read }).size,
        tracksBehind: (behindByPlatform.get(p.platform) || { size: 0 }).size,
      }))
      .sort((a, b) => (a.dataThrough > b.dataThrough ? -1 : a.dataThrough < b.dataThrough ? 1
        : streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform))),
    // "N of M tracks": tracks with at least one lifetime reading on any service.
    tracks: { withReading: ownersWithReading.size, total: tracksTotal },
  } : null;

  return {
    windowDays,
    artistEnd,
    combined: combineWeekly(perPlatform, lifetimeTotal, windowDays),
    perPlatform,
    notCaptured,
    joined,
    basisChanged,
    unconfirmed,
    priorTooOld,
    lifetimeTotal,
    tracks: { withReading: ownersWithReading.size, measured: ownersMeasured.size, total: tracksTotal },
  };
}

/**
 * platformWeek(weekly, platform) → the PlatformWeek for one platform (any
 * alias: 'apple' finds 'applemusic') or null.
 */
function platformWeek(weekly, platform) {
  const pk = foldStreamingPlatform(platform);
  const list = weekly && Array.isArray(weekly.perPlatform) ? weekly.perPlatform : [];
  return list.find((p) => p.platform === pk) || null;
}

// One history bucket's combined gain (rule 4): the sum of per-platform gains,
// with the platforms it covers, the ones not read in this bucket, and the
// span range.
// A platform whose own grid ends a full window before the newest platform's
// (stale; YouTube video last read May 25) is excluded from every bucket's
// combined gain on grid 'platform', exactly as weeklyStreamsChange excludes it:
// its bucket b is a different calendar week. On grid 'artist' `stale` is empty
// (every bucket is one calendar week for every platform).
function _combineBucket(row, windowDays, stale) {
  const all = row.perPlatform;
  // A rounded service is left out exactly as combineWeekly leaves it out, so
  // bucket 0 still equals the headline. Stale wins over rounded (same order).
  const perPlatform = all.filter((p) => !stale.has(p.platform) && !isRoundedService(p.platform));
  const has = perPlatform.length > 0;
  let gain = 0;
  let pw = 0;
  let min = null;
  let max = null;
  for (const p of perPlatform) {
    gain += p.gain;
    pw += p.perWeek != null ? p.perWeek : 0;
    min = min == null ? p.spanMinDays : Math.min(min, p.spanMinDays);
    max = max == null ? p.spanMaxDays : Math.max(max, p.spanMaxDays);
  }
  const every = has && min === windowDays && max === windowDays;
  // Every platform that is not in the sum is named, exactly as combineWeekly
  // names them: stale, read here with no gain (its markers say why), or not
  // read in this bucket at all.
  const excluded = [];
  const named = new Set(perPlatform.map((p) => p.platform));
  const lastRead = new Map();
  for (const m of [...row.joined, ...row.basisChanged, ...row.unconfirmed]) {
    if (!lastRead.has(m.platform) || m.date > lastRead.get(m.platform)) lastRead.set(m.platform, m.date);
  }
  for (const p of all) if (!named.has(p.platform)) lastRead.set(p.platform, p.toDate);
  const reasonsOf = (pk) => {
    const rs = new Set();
    if (row.unconfirmed.some((m) => m.platform === pk)) rs.add('unconfirmed-drop');
    if (row.basisChanged.some((m) => m.platform === pk)) rs.add('basis-changed');
    for (const m of row.joined) if (m.platform === pk) rs.add(m.reason || 'first-reading');
    return NO_GAIN_REASON_ORDER.find((r) => rs.has(r)) || 'first-reading';
  };
  const readHere = Array.from(row.readPlatforms).filter((pk) => !named.has(pk))
    .sort((x, y) => streamingPlatformOrder(x) - streamingPlatformOrder(y) || (x < y ? -1 : x > y ? 1 : 0));
  for (const pk of readHere) {
    named.add(pk);
    excluded.push({
      platform: pk, label: streamingPlatformLabel(pk),
      reason: stale.has(pk) ? 'not-read-recently'
        : isRoundedService(pk) && all.some((p) => p.platform === pk) ? 'rounded-counts' : reasonsOf(pk),
      lastCapture: lastRead.get(pk) || (row.windows[pk] && row.windows[pk].windowEnd) || null,
    });
  }
  for (const x of row.notCaptured) {
    if (named.has(x.platform)) continue;
    named.add(x.platform);
    excluded.push({
      platform: x.platform, label: streamingPlatformLabel(x.platform),
      reason: stale.has(x.platform) ? 'not-read-recently' : 'not-read-in-bucket',
      lastCapture: x.lastCapture,
    });
  }
  return {
    gain: has ? gain : null,
    perWeek: !has ? null : (every ? gain : _round1(pw)),
    spanRange: has ? { min, max } : null,
    everySpanIsWindow: every,
    includedPlatforms: perPlatform.map((p) => p.platform),
    excludedPlatforms: excluded,
    coverage: { n: perPlatform.length, of: perPlatform.length + excluded.length },
  };
}

// Deprecated read-only aliases on a history perPlatform entry (abs = gain,
// from = fromDate, to = toDate), non-enumerable so deepEqual / JSON / spread
// see only the canonical names. Kept for ledger callers (electron/sheets-sync.js
// buildStreamsRows, discography _weeklyHistory) until numbers-17 U2 moves them.
function _withDeprecatedAliases(entry) {
  return Object.defineProperties(entry, {
    abs: { get() { return this.gain; }, enumerable: false },
    from: { get() { return this.fromDate; }, enumerable: false },
    to: { get() { return this.toDate; }, enumerable: false },
  });
}

/**
 * weeklyGainHistory(lanes, { windowDays = 7, endDay, grid = 'artist' }?) →
 *   Map<bucketIndex, { grid, fromDate, toDate,
 *     windowStart, windowEnd,          // grid 'artist': the bucket's calendar week; 'platform': null
 *     perPlatform: [{ platform, fromDate, toDate, gain, weeks, spanDays, spanMinDays,
 *                     spanMaxDays, perWeek, windowStart, windowEnd }],
 *        // D14: a service that rounds its counts keeps its entry with
 *        // gain: null, perWeek: null, noGainReason: 'rounded-counts'
 *        // deprecated read-only aliases (non-enumerable, for ledger callers
 *        // during numbers-17 U2): abs = gain, from = fromDate, to = toDate
 *     windows: { [platform]: { windowStart, windowEnd } },
 *     notCaptured: [{ platform, lastCapture, nextCapture, windowStart, windowEnd }],
 *     combined: { gain, perWeek, spanRange, everySpanIsWindow, includedPlatforms,
 *                 excludedPlatforms: [{ platform, label, reason, lastCapture }],
 *                 coverage: { n, of } },  // sum of perPlatform[].gain (rule 4)
 *        // reason: 'not-read-recently' (grid 'platform' only) | 'unconfirmed-drop'
 *        //         | 'basis-changed' | 'first-reading' | 'too-recent' | 'not-read-in-bucket';
 *        // every platform with a reading in or before the bucket is either
 *        // included or excluded (coverage.of counts both)
 *     partial, joined: […], basisChanged: […], unconfirmed: […] }>
 *
 * Two bucket grids:
 *   • grid 'artist' (default — a LEDGER: the Sheets "Streams" tab, the
 *     discography week list): ONE calendar grid for every platform, counted
 *     back from `endDay` (else the newest reading of any platform). Bucket b
 *     is (end − (b+1)·windowDays, end − b·windowDays] for every platform, so a
 *     row labelled "week ending X" holds only that week's readings. A
 *     lagging platform's gain lands in the week it was read.
 *   • grid 'platform': buckets are counted back PER PLATFORM from that
 *     platform's own newest reading, so bucket 0 matches weeklyStreamsChange's
 *     headline (each platform's own window, rule 2). A platform whose grid
 *     ends a full window before the newest platform's (stale) is excluded from
 *     every bucket's combined gain as 'not-read-recently', exactly as the
 *     headline excludes it. Rows of this grid mix calendar weeks: label them
 *     from `windows[platform]`, never from one artist-wide date.
 * Each entry states its own windowStart/windowEnd either way.
 *
 * The bucket's combined gain is `combined.gain` (sum of perPlatform[].gain,
 * with coverage); there is no bare row-level `gain`. In each bucket a lane is
 * credited its LIKE-FOR-LIKE gain: its last reading in the bucket minus its
 * last reading in an earlier bucket, on the same basis; spanDays/perWeek state
 * the real span. The history is a ledger (its rows add up across time), so a
 * multi-week step is credited, not capped, and disclosed by `weeks`. A lane's
 * first reading is a `joined` marker (baseline, never a gain); a basis break
 * is a `basisChanged` marker; an unconfirmed Apple drop is an `unconfirmed`
 * marker. `endDay` is an as-of cap (and, on the artist grid, its anchor).
 *
 * Coverage is stated, never implied: `notCaptured` names every platform that
 * was already read in an earlier bucket but had NO lane read in this one
 * (`nextCapture` = where its streams surface; null = stopped). `partial` is
 * true when such a platform IS read again later. `perPlatform[].weeks` is how
 * many buckets the gain spans (> 1 = a multi-week gain landing in one row).
 * On grid 'platform', bucket 0 matches weeklyStreamsChange whenever captures
 * fall on the weekly grid; weeklyStreamsChange picks the prior NEAREST to 7
 * days back, this picks the bucket boundary, so with an irregular cadence the
 * two can differ by one reading — each states its span.
 */
function weeklyGainHistory(lanes, opts) {
  const windowDays = _windowDaysOf(opts);
  const capDay = opts && dayOf(opts.endDay);
  const gridMode = opts && opts.grid === 'platform' ? 'platform' : 'artist';
  const groups = _foldLanes(lanes, capDay ? _dayNum(capDay) : null);
  const buckets = new Map();
  if (!groups.size) return buckets;
  let artistE = capDay ? _dayNum(capDay) : null;
  if (artistE == null) for (const ls of groups.values()) { const e = _dayNum(newestDay(ls)); if (artistE == null || e > artistE) artistE = e; }
  const get = (b) => {
    let row = buckets.get(b);
    if (!row) {
      row = {
        grid: gridMode,
        fromDate: null, toDate: null,
        windowStart: gridMode === 'artist' ? _numToDay(artistE - (b + 1) * windowDays) : null,
        windowEnd: gridMode === 'artist' ? _numToDay(artistE - b * windowDays) : null,
        perPlatform: new Map(), windows: {}, readPlatforms: new Set(),
        joined: [], basisChanged: [], unconfirmed: [],
      };
      buckets.set(b, row);
    }
    return row;
  };
  // Credit one like-for-like step (from → to) to a bucket's platform row.
  const credit = (row, pk, from, to, weeks, win) => {
    const g = to.value - from.value;
    const span = _dayNum(to.day) - _dayNum(from.day);
    if (!row.fromDate || from.day < row.fromDate) row.fromDate = from.day;
    if (!row.toDate || to.day > row.toDate) row.toDate = to.day;
    let acc = row.perPlatform.get(pk);
    if (!acc) {
      acc = { platform: pk, fromDate: from.day, toDate: to.day, gain: 0, weeks: 0, spanMinDays: span, spanMaxDays: span, _perWeek: 0, ...win };
      row.perPlatform.set(pk, acc);
    }
    acc.gain += g;
    acc._perWeek += _perWeek(g, span, windowDays);
    if (from.day < acc.fromDate) acc.fromDate = from.day;
    if (to.day > acc.toDate) acc.toDate = to.day;
    acc.spanMinDays = Math.min(acc.spanMinDays, span);
    acc.spanMaxDays = Math.max(acc.spanMaxDays, span);
    acc.weeks = Math.max(acc.weeks, weeks);
  };
  const grids = new Map(); // platform -> { E, ownE, winOf, reads: [{ bucket, day }] }
  for (const [pk, ls] of groups) {
    const ownE = _dayNum(newestDay(ls));
    const E = gridMode === 'artist' ? artistE : ownE;
    const bucketOf = (day) => Math.floor((E - _dayNum(day)) / windowDays);
    const winOf = (b) => ({ windowStart: _numToDay(E - (b + 1) * windowDays), windowEnd: _numToDay(E - b * windowDays) });
    const grid = { E, ownE, winOf, reads: [] };
    grids.set(pk, grid);
    for (const lane of ls) {
      const lastByBucket = new Map();
      const firstByBucket = new Map();
      const firstSegByBucket = new Map();
      for (const r of lane.readings) {
        const b = bucketOf(r.day);
        if (b < 0) continue;
        lastByBucket.set(b, r);
        if (!firstByBucket.has(b)) firstByBucket.set(b, r);
        if (!firstSegByBucket.has(b)) firstSegByBucket.set(b, new Map());
        const segs = firstSegByBucket.get(b);
        if (!segs.has(r.seg)) segs.set(r.seg, r);
      }
      const ordered = Array.from(lastByBucket.entries()).sort((a, b) => b[0] - a[0]);
      let prev = null;
      let prevBucket = null;
      for (const [b, r] of ordered) {
        const row = get(b);
        row.readPlatforms.add(pk);
        row.windows[pk] = winOf(b);
        grid.reads.push({ bucket: b, day: r.day });
        if (r.pending) {
          row.unconfirmed.push({ platform: pk, owner: lane.owner, date: r.day, value: r.raw, held: r.value });
          continue;
        }
        // A lane's first bucket: when its first same-basis reading in the
        // bucket is at least MIN_SPAN_DAYS before the bucket's last one, that
        // span is a measured gain (weeklyStreamsChange measures it the same
        // way); otherwise the lane joined (baseline, never a gain).
        let base = prev;
        if (!prev) {
          const first = firstByBucket.get(b) || r;
          const segFirst = (firstSegByBucket.get(b) && firstSegByBucket.get(b).get(r.seg)) || r;
          if (first === segFirst && !segFirst.pending && _dayNum(r.day) - _dayNum(segFirst.day) >= MIN_SPAN_DAYS) {
            base = segFirst;
          } else {
            // 'too-recent' (two same-basis readings, under MIN_SPAN_DAYS apart)
            // matches weeklyStreamsChange's reason for the same lane.
            const reason = first !== r && first === segFirst ? 'too-recent' : 'first-reading';
            row.joined.push({ platform: pk, owner: lane.owner, date: first.day, at: first.at, baseline: r.value, reason });
            prev = r;
            prevBucket = b;
            continue;
          }
        }
        if (base !== prev) {
          // Gain inside the lane's first bucket (weeks = 1).
          credit(row, pk, base, r, 1, winOf(b));
        } else if (prev.seg !== r.seg) {
          const segStart = (firstSegByBucket.get(b) && firstSegByBucket.get(b).get(r.seg)) || r;
          row.basisChanged.push({
            platform: pk, owner: lane.owner, date: segStart.day,
            value: r.value, previous: prev.value, previousDate: prev.day,
          });
        } else {
          credit(row, pk, prev, r, prevBucket - b, winOf(b));
        }
        prev = r;
        prevBucket = b;
      }
    }
  }
  let newestE = null;
  for (const g of grids.values()) if (newestE == null || g.ownE > newestE) newestE = g.ownE;
  const stalePlatforms = new Set();
  if (gridMode === 'platform') for (const [pk, g] of grids) if (g.ownE <= newestE - windowDays) stalePlatforms.add(pk);
  const allBuckets = Array.from(buckets.keys());
  const maxBucket = allBuckets.length ? Math.max(...allBuckets) : -1;
  for (let b = maxBucket; b >= 0; b--) {
    const row = get(b); // a bucket with no reading at all still states its coverage
    const notCaptured = [];
    for (const [pk, grid] of grids) {
      if (row.readPlatforms.has(pk)) continue;
      let last = null;
      let next = null;
      for (const x of grid.reads) {
        if (x.bucket > b && (!last || x.day > last)) last = x.day;
        if (x.bucket < b && (!next || x.day < next)) next = x.day;
      }
      if (last) {
        const win = grid.winOf(b);
        row.windows[pk] = win;
        notCaptured.push({ platform: pk, lastCapture: last, nextCapture: next, ...win });
      }
    }
    notCaptured.sort(_sortByPlatform);
    row.notCaptured = notCaptured;
    row.partial = notCaptured.some((x) => x.nextCapture != null);
    // D14 at the source: a rounded service's entry stays (it was read here)
    // but carries no gain and no per-week rate, with its reason.
    row.perPlatform = Array.from(row.perPlatform.values())
      .map(({ _perWeek: pw, ...acc }) => _withDeprecatedAliases(isRoundedService(acc.platform) ? {
        ...acc,
        gain: null,
        spanDays: acc.spanMinDays === acc.spanMaxDays ? acc.spanMinDays : null,
        perWeek: null,
        noGainReason: 'rounded-counts',
      } : {
        ...acc,
        spanDays: acc.spanMinDays === acc.spanMaxDays ? acc.spanMinDays : null,
        perWeek: acc.spanMinDays === windowDays && acc.spanMaxDays === windowDays ? acc.gain : _round1(pw),
      }))
      .sort((x, y) => (x.gain == null) - (y.gain == null) || (y.gain || 0) - (x.gain || 0) || _sortByPlatform(x, y));
    row.combined = _combineBucket(row, windowDays, stalePlatforms);
    row.joined.sort(_byDateThenPlatform);
    row.basisChanged.sort(_byDateThenPlatform);
    row.unconfirmed.sort(_byDateThenPlatform);
    delete row.readPlatforms;
  }
  return buckets;
}

/**
 * measuredGainSpark(lanes, instants, endTotal) →
 *   { values: number[], dates: string[],
 *     joined: [{ date, index, lanes, baseline }],
 *     basisChanged: [{ date, index, lanes, before, after }] }
 *
 * A cumulative spark over `instants` (ASC capture instants or days) built
 * from each lane's LIKE-FOR-LIKE gains only, ending exactly on `endTotal`
 * (the lifetime figure the card prints):
 *   values[i] = endTotal − Σ (every same-basis step gain read AFTER day i).
 * A lane's first reading is a `joined` marker, never a step up (Delia's
 * YouTube Music first captured Jun 2 2026 used to lift the catalog spark by
 * 142,000 in one point); a basis break (Apple's Sep 12 2026 restatement) is a
 * `basisChanged` marker, never a step down. Both markers carry the index of
 * the first spark point on or after their day (null when it falls after the
 * last instant). r1 2026-09-25 optimize-16.
 */
function measuredGainSpark(lanes, instants, endTotal) {
  const list = Array.isArray(instants) ? instants : [];
  const dates = list.map((c) => dayOf(c));
  const steps = []; // { dn, gain }
  const joinedByDay = new Map();
  const basisByDay = new Map();
  for (const lane of (lanes || [])) {
    const rs = lane && lane.readings ? lane.readings : [];
    if (!rs.length) continue;
    const j = joinedByDay.get(rs[0].day) || { lanes: 0, baseline: 0 };
    j.lanes += 1;
    j.baseline += rs[0].value;
    joinedByDay.set(rs[0].day, j);
    for (let k = 1; k < rs.length; k++) {
      if (rs[k].seg !== rs[k - 1].seg) {
        const bc = basisByDay.get(rs[k].day) || { lanes: 0, before: 0, after: 0 };
        bc.lanes += 1;
        bc.before += rs[k - 1].value;
        bc.after += rs[k].value;
        basisByDay.set(rs[k].day, bc);
        continue;
      }
      const g = rs[k].value - rs[k - 1].value;
      if (g !== 0) steps.push({ dn: _dayNum(rs[k].day), gain: g });
    }
  }
  steps.sort((a, b) => a.dn - b.dn);
  let after = 0;
  for (const st of steps) after += st.gain;
  const base = _num(endTotal);
  const values = [];
  let k = 0;
  for (const d of dates) {
    const dn = d ? _dayNum(d) : null;
    while (dn != null && k < steps.length && steps[k].dn <= dn) { after -= steps[k].gain; k += 1; }
    values.push(base == null ? null : base - after);
  }
  const indexOf = (day) => {
    for (let i = 0; i < dates.length; i++) if (dates[i] && dates[i] >= day) return i;
    return null;
  };
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const joined = Array.from(joinedByDay.entries())
    .map(([date, j]) => ({ date, index: indexOf(date), lanes: j.lanes, baseline: j.baseline }))
    .sort(byDate);
  const basisChanged = Array.from(basisByDay.entries())
    .map(([date, b]) => ({ date, index: indexOf(date), lanes: b.lanes, before: b.before, after: b.after }))
    .sort(byDate);
  return { values, dates, joined, basisChanged };
}

/**
 * appleRestatements(points) → [{ date, platform, lanes, before, after, previousDate }]
 *
 * Catalog-level disclosure of every Apple restatement in already-NORMALIZED
 * points (rows carrying `basisChange.reason === 'restated'`, any number of
 * releases): one entry per (capture day, platform). `before` is the sum of
 * the restated lanes' confirmed level just before the restatement, `after`
 * the sum of the readings that replaced it, `previousDate` the newest earlier
 * reading among them. The lifetime figure uses `after`; a surface states
 * `before` beside it ("Apple restated its counts on Sep 12: 283,848 → 262,514").
 * Only restatements that went DOWN are listed. [] when none.
 */
function appleRestatements(points) {
  const byKey = new Map();
  for (const p of (points || [])) {
    const bc = p && p.basisChange;
    if (!bc || bc.reason !== 'restated') continue;
    const after = _num(p.streams);
    const before = _num(bc.previous);
    const date = dayOf(p.captured_at);
    if (after == null || before == null || !date || !(before > after)) continue;
    const platform = getBasePlatform(String(p.platform_key));
    const k = `${date}\u0000${platform}`;
    let e = byKey.get(k);
    if (!e) { e = { date, platform, lanes: 0, before: 0, after: 0, previousDate: null }; byKey.set(k, e); }
    e.lanes += 1;
    e.before += before;
    e.after += after;
    const prevDay = dayOf(bc.previousAt);
    if (prevDay && (!e.previousDate || prevDay > e.previousDate)) e.previousDate = prevDay;
  }
  return Array.from(byKey.values())
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.platform < b.platform ? -1 : 1)));
}

module.exports = {
  DEFAULT_WINDOW_DAYS,
  MIN_SPAN_DAYS,
  MAX_SPAN_FACTOR,
  BASIS_SPLIT_PLATFORMS,
  EMPTY_WEEKLY,
  EMPTY_COMBINED,
  dayOf,
  isBasisSplitPlatform,
  streamBasisKey,
  appleDropVerdicts,
  normalizeCumulativeStreams,
  lanesFromPoints,
  newestDay,
  newestDayBasis,
  weeklyStreamsChange,
  combineWeekly,
  platformWeek,
  weeklyGainHistory,
  measuredGainSpark,
  appleRestatements,
};
