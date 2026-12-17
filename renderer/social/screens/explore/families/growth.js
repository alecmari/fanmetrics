// screens/explore/families/growth.js — U-51, family A1: RELEASE GROWTH.
//
// CONTRACT: EXPLORE-REFINED.html
//   :461-490  the honest-ratio helpers (`finiteNum`/`relWhy`/`relPct`/
//             `sharePct`/`geomPct`/`signedFmt`) — the map names them under
//             U-51's contract, so they are OWNED and exported here and the
//             other family modules import them from this file rather than
//             re-deriving a second copy of the same math.
//   :596-609  `cumAt()` / `growthRows()`
//   :616-653  `cGrowth()` — headline, subline, the `.grow-row` list, the
//             `NO PRIOR TOTAL` chip and its hint, the %-rank fallback line,
//             the legend note.
//   :653-661  `sparkline()`  (ported onto U-13's `sparkline()` primitive)
//
// SHAPE OF THIS FILE (the same three layers in all three U-51 modules):
//   1. an ASYNC LOADER — the one `window.api` call this family needs;
//   2. a PURE DERIVATION — raw payload + chip params → a display model;
//   3. a PURE RENDER — display model → HTML string, self-registered into
//      view.js's family-body registry at import time.
// Layers 2 and 3 never await, never touch the DOM, never read a wall clock.
// Layer 1 is the only async boundary and it is the only thing that knows a
// channel name. This split is what lets the chip params re-derive on a plain
// repaint: `chipset` (handlers.js) calls repaint(), NOT a route reload, so a
// family that could only answer by re-fetching would be dead on every chip
// change. Hence the loader fetches ALL FOUR windows once (see its header).
//
// L2 — NO SYNTHESIS. Every number below comes from
// `window.api.v2.discography.load`. There is no seeded row, no sample release,
// no placeholder spark, and no fabricated zero: a release whose gain cannot be
// measured inside the window is EXCLUDED FROM THE RANKING AND COUNTED, with
// its reason stated on the surface, rather than being ranked at a made-up 0.
//
// L1 deviations recorded in this file: D-U51-1 (unmeasurable gain excluded and
// stated, not treated as lifetime), D-U51-4 (hint keys). D-U51-2 (artwork) is
// CLOSED as of F-3 — see the note above `registerFamilyBody` at the foot of
// this file.

import { escapeHtml, formatFullNumber, formatCompactNumber, shortDateLabel, resolveArtworkUrl } from '../../../lib.js';
import { coverSlot } from '../../../cover-slots.js';
import { sparkline } from '../../../components/chart-lines.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams, paramLabel } from '../families.js';
// S9 · U3 (E-2, one-answer register). The family owns its own derivation and
// answer.js AGGREGATES it — see answer-shape.js's header for why the edge points
// this way and not the other.
import { unanswerable, value, plural, platformName } from '../answer-shape.js';
import { fmtDay } from '../../../lib/passport-format.js';
import { coverageWords, spanWords, excludedWords, trackWords } from '../combined-gain-words.js';
import { renderAnswerRegister } from '../answer-register.js';
import { selToggle } from '../ask-select.js';
import { infoTip } from '../../../components/figure-kit.js';
import { isRoundedService } from '../../../adapters/_shared/platform-registry.js';
// W6-FIX B-1 (A6/A5): `finiteNum`/`relWhy`/`relPct`/`sharePct`/`geomPct` used to
// be defined locally in this file — a second, byte-for-byte implementation of
// `lib/typed-null.js`'s honest-ratio engine, which is exactly the "two
// implementations of one principle" A6 unified everything else to forbid (the
// register names this surface by name). Every sibling family module
// (outliers.js, geo.js, timing.js, crossplat.js) imports its copy of these FROM
// THIS FILE, so the fix is to import the ONE engine here and re-export it,
// rather than relocate the duplication to a different file. `signedFmt` below
// still needs `finiteNum` in local scope, hence the `import` (a bare
// `export {...} from` does not bind a local name).
import { finiteNum, relWhy, relPct, sharePct, geomPct } from '../../../lib/typed-null.js';

export { finiteNum, relWhy, relPct, sharePct, geomPct };

// The investigation canvas is transparent by design. Only route-level family
// absences use this home; panel-internal notes remain inside their own raised
// `.xf-panel` and are deliberately not wrapped.
// ── 0 · THE HONEST-RATIO HELPERS (EXPLORE-REFINED.html:461-490) ──────────────
//
// Ported with their reasoning intact: "A zero or absent denominator is a DATA
// STATE, not an error — these return null so the caller is forced to render a
// typed reason, and they can never return Infinity or NaN, so no number sink
// can ever print one." The two reasons are TYPED AND NOT MERGED: 'zero' (a
// capture that recorded 0) reads differently from 'missing' (nothing was
// captured), and A5 forbids collapsing them into one sentence. (The five
// functions themselves now live in `lib/typed-null.js`, imported above.)

/** Signed absolute delta, formatted — the fallback whenever a percent is undefined. */
export function signedFmt(d) {
  const n = finiteNum(d);
  if (n === null) return '—';
  const sign = n > 0 ? '+' : n < 0 ? '−' : '±';
  return sign + formatFullNumber(Math.abs(n));
}

// ── 1 · THE ⓘ BODIES ────────────────────────────────────────────────────────
//
// EXPLORE-REFINED.html's `hint(reason, detail)` is an inline popover carrying a
// SENTENCE BUILT FROM THIS ROW'S OWN NUMBERS. U-10's registry resolves a
// popover by KEY, and a key is a static string — so the row's variable parts
// ride in the key itself, after a PREFIX builder (`popover-content.js`'s own
// documented `key.endsWith(':')` prefix table). Every segment is
// encodeURIComponent'd on the way in and decoded here, so a release title
// containing `:` or a quote can never break the key or the attribute.
//
// D-U51-4: the artifact's hint is anonymous inline text; the port routes it
// through the shared registry because this renderer has exactly one popover
// engine and a second, hand-rolled one would be a redesign.

// `xp:fam-a:` — shared across this ORIGINAL 5-family group's three screens
// that carry their own ⓘ (growth.js, outliers.js, crossplat.js — milestones.js
// has none of its own bodies here); one member of the S9 U7 consolidated
// `xp:` ⓘ idiom (see screens/explore/pop-keys.js's header).
const POP_PREFIX = 'xp:fam-a:';

function popArg(v) {
  return encodeURIComponent(v == null ? '' : String(v));
}

/** `xp:fam-a:<kind>:<arg>:<arg>…` — the trigger key for a row-specific ⓘ. */
export function famPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
}

/** The ⓘ trigger button. `data-action="pop"` is U-10's own delegated action. */
export function famWhy(key, aria) {
  return (
    '<button type="button" class="whyq" data-action="pop"'
    + ' data-pop="' + escapeHtml(key) + '"'
    + ' aria-label="' + escapeHtml(aria) + '" aria-expanded="false">ⓘ</button>'
  );
}

function decodeKey(rest) {
  // `rest` is everything after the prefix. Split on ':' then decode — the
  // encode step above guarantees no argument can contain a bare ':'.
  return String(rest || '').split(':').map((s) => {
    try { return decodeURIComponent(s); } catch (_) { return s; }
  });
}

// The bodies. Each is the artifact's own sentence with its numbers restored.
// Registered at import time, exactly as U-10's contract requires.
registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const parts = decodeKey(rest);
    const kind = parts[0];
    if (kind === 'noprior') {
      const winLab = parts[1] || 'window';
      const gain = parts[2] || '';
      return popKicker('no prior total')
        + popBody('This release had no cumulative streams at the start of the ' + winLab
          + ' window, so a percent lift cannot be computed — there is nothing to divide by. '
          + 'A zero starting total is a data state, not an error.')
        + popMeta('The +' + gain + ' gain beside it is the absolute number and is exact.');
    }
    if (kind === 'young') {
      const winLab = parts[1] || 'window';
      const relDate = parts[2] || '';
      return popKicker('released within this window')
        + popBody('This release' + (relDate ? ' came out on ' + relDate + ',' : '')
          + ' too recently for the ' + winLab + ' window to hold a comparable prior period — the window '
          + 'divides by a "before" that barely existed, so the percent it would produce is arithmetically '
          + 'correct and analytically meaningless.')
        + popMeta('The absolute gain beside it is real and is exact. No percent is shown rather than one '
          + 'that answers a question this release cannot yet be asked.');
    }
    if (kind === 'pctfallback') {
      return popKicker('ranking fell back')
        + popBody('Ranking is set to % growth, but no release in this window has a comparable '
          + 'percent — some have no non-zero cumulative total at the window’s start, others were '
          + 'released too recently for this window to hold a comparable prior period — so no '
          + 'percentage can be ranked for any of them.')
        + popMeta('The ranking falls back to absolute gain and says so rather than printing a '
          + 'percent that does not exist.');
    }
    if (kind === 'unmeasured') {
      const n = parts[1] || '0';
      const winLab = parts[2] || 'window';
      return popKicker('not ranked')
        + popBody(n + ' release(s) have no capture from before the ' + winLab
          + ' window opened, so the streams they gained INSIDE the window cannot be separated '
          + 'from the streams they already had.')
        + popMeta('They are left out of the ranking rather than ranked at a gain of zero. '
          + 'This is an absent measurement, not a zero.');
    }
    // ── outliers.js (family A2) ──
    if (kind === 'logscale') {
      return popKicker('log scale')
        + popBody('Each dot sits at how many times its own account’s median it reached. '
          + 'The rail is logarithmic, so ×10 and ×100 are the same distance apart as ×1 and ×10.')
        + popMeta('A dot is only ever compared to the median of the account it was posted to. '
          + 'Nothing on this rail compares one account to another.');
    }
    // ── crossplat.js (family A3) ──
    if (kind === 'denominator') {
      return popKicker('the denominator')
        + popBody('The denominator is the matchups that platform actually entered — the same '
          + 'video was not posted everywhere, so the win counts do not share one base.')
        + popMeta('Wins ÷ matchups entered, never wins ÷ all matchups.');
    }
    if (kind === 'bars') {
      const metric = parts[1] || 'the metric';
      return popKicker('what the bars show')
        + popBody('Bars show ' + metric + ' at the latest capture, scaled within each matchup.')
        + popMeta('A bar compares platforms inside one row, never across rows.');
    }
    if (kind === 'nocapture') {
      const plat = parts[1] || 'this platform';
      return popKicker('no capture')
        + popBody(plat + ' carries this video, but no metric point has been captured for it, '
          + 'so there is no number to put in the bar.')
        + popMeta('This is an absent capture, not a zero. It is left out of the comparison '
          + 'rather than drawn at the floor.');
    }
    if (kind === 'noreport') {
      const plat = parts[1] || 'this platform';
      const metric = parts[2] || 'this metric';
      return popKicker('not reported')
        + popBody(plat + ' does not report ' + metric + ' at all, so it cannot enter a '
          + metric + ' comparison.')
        + popMeta('This is a capability of the platform, not a gap in the record — a different '
          + 'fact from a missing capture, and it is not merged with one.');
    }
    if (kind === 'barlen') {
      const winLab = parts[1] || 'window';
      return popKicker('bar length')
        + popBody('Each bar is that release’s share of the largest ' + winLab + ' gain in this list.')
        + popMeta('A bar compares releases inside this list only. It is geometry, not a reported number.');
    }
    return '';
  },
});

// ── 2 · THE LOADER ──────────────────────────────────────────────────────────

export const GROWTH_WINDOWS = Object.freeze(['30', '90', '180', '365']);

/**
 * loadGrowthFamilyVM(accountId) → `{ unread, byWindow }` | null
 *
 * `null` = no artist selected. `unread: true` = the catalog could not be read
 * (no channel, a throw) — which is NOT the same as an empty catalog, and the
 * two print different sentences.
 *
 * WHY ALL FOUR WINDOWS AT ONCE. `window.api.v2.discography.load` takes
 * `opts.windowDays` (0..365, validated at the IPC boundary) and returns each
 * release's gain/percent AGAINST THAT WINDOW. The window chip is a `chipset`
 * action, and `chipset` calls repaint() — not a route reload — so a family that
 * fetched only the selected window would render stale numbers under a new
 * label the moment the user moved the chip. Four reads at route load, zero
 * reads per chip change, and every one of the family's eight variants is
 * answered from real data. (perf U2 r1: the four reads run in parallel. A
 * single null-window read sliced renderer-side is not possible — the read model
 * computes each window from per-day lanes the payload does not carry.)
 *
 * STREAMING IS ARTIST-LEVEL: no `personaId` is passed and none may be. Personas
 * are a social-only layer (CLAUDE.md), and the read model ignores the option
 * anyway — passing it would state a scoping that does not exist.
 */
export async function loadGrowthFamilyVM(accountId) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const load = api && api.v2 && api.v2.discography && api.v2.discography.load;
  if (typeof load !== 'function') return { unread: true, byWindow: null };
  // perf U2 r1: the four window reads go out TOGETHER (one round-trip of
  // latency instead of four serial ones). Same answer as the serial loop: any
  // one failing read, or a payload without a releases list, makes the whole
  // family `unread` — never a partial set of windows.
  let raws;
  try {
    raws = await Promise.all(GROWTH_WINDOWS.map((win) => load(accountId, { windowDays: Number(win) })));
  } catch (_) {
    return { unread: true, byWindow: null };
  }
  const byWindow = {};
  for (let i = 0; i < GROWTH_WINDOWS.length; i += 1) {
    const raw = raws[i];
    const releases = raw && Array.isArray(raw.releases) ? raw.releases : null;
    if (!releases) return { unread: true, byWindow: null };
    byWindow[GROWTH_WINDOWS[i]] = releases.map(normalizeRelease);
  }
  return { unread: false, byWindow };
}

/**
 * One release, reduced to the fields this family reads. Nothing is defaulted to
 * zero: a missing number stays null so the derivation can type its absence.
 *
 * `weekAbs` is the read model's absolute gain across `windowDays`, and
 * `weekAnchorDate` is the capture it was measured against. Both are null when
 * no capture exists from before the window opened.
 */
function normalizeRelease(r) {
  const rel = r || {};
  // `Number(null)` is 0, so the null-guard has to come BEFORE the coercion:
  // without it an unmeasured gain silently becomes a measured zero, which is
  // precisely the fabricated zero L2 forbids and the reason this family
  // excludes-and-counts instead of ranking.
  const total = rel.total == null ? null : finiteNum(Number(rel.total));
  // numbers-17 U5: the release's gain is the COMBINED gain (each service over
  // its own dates, added by the read model: `combinedGain.gain`); `weekAbs` is
  // the same number on a payload that predates the field.
  const cg = rel.combinedGain && typeof rel.combinedGain === 'object' ? rel.combinedGain : null;
  const gainRaw = cg && cg.gain != null ? cg.gain : rel.weekAbs;
  const gained = gainRaw == null ? null : finiteNum(Number(gainRaw));
  return {
    id: rel.id == null ? null : String(rel.id),
    title: typeof rel.title === 'string' ? rel.title : '',
    type: rel.releaseType == null ? null : String(rel.releaseType),
    date: rel.releaseDate == null ? null : String(rel.releaseDate),
    lifetime: total,
    gained,
    // S6 (owner ruling 10.6d): the read model's own young-subject age guard
    // (discography-read-model.js `_guardYoungPct`) — 'young' when THIS
    // release's own lifetime (its release date) started less than ~2x this
    // window before its own latest capture, so the window's percent divides
    // by a prior period that barely existed. Carried through as a plain
    // boolean; the derivation below (growthVM) is the one place that decides
    // what to do with it, matching every other typed reason in this file.
    youngGuard: rel.weekDeltaReason === 'young' || !!(cg && cg.pctReason === 'young'),
    anchorDate: rel.weekAnchorDate == null ? null : String(rel.weekAnchorDate),
    spark: Array.isArray(rel.spark) ? rel.spark.filter((v) => Number.isFinite(Number(v))).map(Number) : [],
    isGroup: rel.isGroup === true,
    // F-3: the read model's own field (discography-read-model.js's toPublic,
    // `artworkUrl`) — carried through untouched so the render layer can warm
    // it through the SAME media:cover proxy the Music rail uses (rail.js's
    // `_art()`). Left null rather than coerced to '' so resolveArtworkUrl's
    // falsy check (lib.js) treats "no artwork on record" and "artwork present
    // but not yet resolved" as the two different states they are.
    artworkUrl: typeof rel.artworkUrl === 'string' && rel.artworkUrl ? rel.artworkUrl : null,
    // 2026-09-24 optimize-16 (U17) — the release's NEWEST capture day, from
    // the read model's own per-platform `platformTotals[].capturedAt`. The
    // window is anchored there, not at today, so after a collection lapse
    // "the last 90 days" would be untrue; the answer names this date instead
    // (the audit's growth-label truth fix). null when no capture is dated.
    latestAt: latestCaptureDay(rel.platformTotals),
    // numbers-17 U5 (owner ruling 2026-10-12): ONE combined gain per release
    // with the per-service breakdown beside it. Nothing is added here: the
    // read model's `combinedGain` / `combinedLifetime` / `lifetimeByPlatform`
    // are carried as they come.
    combined: combinedOf(rel, cg),
    services: servicesOf(rel),
  };
}

/**
 * The release's per-service breakdown, as the read model supplies it:
 * `lifetimeByPlatform` (each service: lifetime, data-through, its gain over its
 * own dates, or the reason it is left out). Falls back to the new-shape
 * `weekly.perPlatform`. Every service is kept, measured or not, so the surface
 * can name what the combined figure does and does not cover.
 */
function servicesOf(rel) {
  const by = Array.isArray(rel && rel.lifetimeByPlatform) ? rel.lifetimeByPlatform
    : (rel && rel.weekly && Array.isArray(rel.weekly.perPlatform) ? rel.weekly.perPlatform : []);
  const out = [];
  for (const w of by) {
    if (!w || !w.platform) continue;
    const gain = w.included === false ? null : (w.gain == null ? null : finiteNum(Number(w.gain)));
    out.push({
      platform: String(w.platform),
      label: typeof w.label === 'string' && w.label ? w.label : null,
      gain,
      included: gain !== null,
      lifetime: w.lifetime == null ? null : finiteNum(Number(w.lifetime)),
      dataThrough: typeof w.dataThrough === 'string' ? w.dataThrough.slice(0, 10) : null,
      spanMin: w.spanMinDays == null ? (w.spanDays == null ? null : finiteNum(Number(w.spanDays))) : finiteNum(Number(w.spanMinDays)),
      spanMax: w.spanMaxDays == null ? (w.spanDays == null ? null : finiteNum(Number(w.spanDays))) : finiteNum(Number(w.spanMaxDays)),
      perWeek: w.perWeek == null ? null : finiteNum(Number(w.perWeek)),
      from: typeof w.fromDate === 'string' ? w.fromDate.slice(0, 10) : null,
      to: typeof w.toDate === 'string' ? w.toDate.slice(0, 10) : null,
      why: gain === null ? (w.excludedReason || w.noGainReason || 'first-reading') : null,
    });
  }
  return out;
}

/** The combined figures of a release row, or null when the payload has none. */
function combinedOf(rel, cg) {
  if (!cg && !(rel && rel.combinedLifetime)) return null;
  const cl = rel.combinedLifetime && typeof rel.combinedLifetime === 'object' ? rel.combinedLifetime : null;
  const cov = cg && cg.coverage && typeof cg.coverage === 'object' ? cg.coverage : null;
  const rng = cg && cg.spanRange && typeof cg.spanRange === 'object' ? cg.spanRange : null;
  return {
    gain: cg && cg.gain != null ? finiteNum(Number(cg.gain)) : null,
    pct: cg && cg.pct != null ? finiteNum(Number(cg.pct)) : null,
    priorLifetime: cg && cg.priorLifetime != null ? finiteNum(Number(cg.priorLifetime)) : null,
    // The LIFETIME's own coverage and data-through range (it counts every
    // service with a reading, which can be more than the services in the gain).
    lifeN: cl && cl.coverage && Number.isInteger(cl.coverage.n) ? cl.coverage.n : null,
    lifeOf: cl && cl.coverage && Number.isInteger(cl.coverage.of) ? cl.coverage.of : null,
    lifeFrom: cl && typeof cl.dataThroughFrom === 'string' ? cl.dataThroughFrom.slice(0, 10) : null,
    lifeTo: cl && typeof cl.dataThroughTo === 'string' ? cl.dataThroughTo.slice(0, 10) : null,
    // The services the LIFETIME holds (rule c: ≈ when one rounds its counts).
    lifePlatforms: cl && Array.isArray(cl.platforms)
      ? cl.platforms.map((k) => (k && typeof k === 'object' ? k.platform : k)).filter((k) => typeof k === 'string') : null,
    lifetime: cl && cl.value != null ? finiteNum(Number(cl.value)) : (rel.total == null ? null : finiteNum(Number(rel.total))),
    coverageN: cov && Number.isInteger(cov.n) ? cov.n : null,
    coverageOf: cov && Number.isInteger(cov.of) ? cov.of : null,
    spanMin: rng && rng.min != null ? finiteNum(Number(rng.min)) : null,
    spanMax: rng && rng.max != null ? finiteNum(Number(rng.max)) : null,
    from: cg && typeof cg.fromDate === 'string' ? cg.fromDate.slice(0, 10) : null,
    to: cg && typeof cg.toDate === 'string' ? cg.toDate.slice(0, 10) : null,
    tracksOf: cg && cg.tracks && Number.isInteger(cg.tracks.total) ? cg.tracks : null,
  };
}

/** "across 4 of 5 services" for the LIFETIME (its own coverage), or ''. */
export function lifetimeCoveragePhrase(c) {
  if (!c || c.lifeN == null) return '';
  const of = c.lifeOf == null ? c.lifeN : c.lifeOf;
  const noun = of === 1 ? 'service' : 'services';
  return c.lifeN === of ? `across ${of} ${noun}` : `across ${c.lifeN} of ${of} ${noun}`;
}

/** "through Oct 12" / "through Oct 9\u2013Oct 12" from the lifetime's data-through range, or ''. */
export function lifetimeThroughPhrase(c) {
  if (!c || !c.lifeTo) return '';
  return c.lifeFrom && c.lifeFrom !== c.lifeTo
    ? `through ${fmtDay(c.lifeFrom)}\u2013${fmtDay(c.lifeTo)}` : `through ${fmtDay(c.lifeTo)}`;
}

/** "1 of 2 tracks" when the combined gain does not cover every track (rule 5), else ''. */
export function tracksPhrase(c) {
  return trackWords(c && c.tracksOf);
}

// Wording shared with the Ask questions: combined-gain-words.js.
export function excludedWhy(reason, through) {
  return excludedWords(reason, through);
}

/** "across 4 of 5 services" / "across 5 services" from a combined block. */
export function coveragePhrase(c) {
  if (!c || c.coverageN == null) return '';
  return coverageWords(c.coverageN, c.coverageOf);
}

/** "over 7 days" / "over 7\u20139 days" from a min/max span; '' when unknown. */
export function spanPhrase(min, max) {
  return spanWords(min, max);
}

// Release streams are streaming-service lanes. numbers-17 U1/U2: `youtube`
// (the video platform) and `youtubemusic` are separate services (shared
// registry); the read model's own `label` is used first, this is the fallback.
const STREAMING_NAMES = Object.freeze({
  youtube: 'YouTube', youtubemusic: 'YouTube Music', apple: 'Apple Music', applemusic: 'Apple Music',
  amazon: 'Amazon Music', spotify: 'Spotify', pandora: 'Pandora', soundcloud: 'SoundCloud',
});

/** "Spotify" from a streaming platform key. */
export function serviceLabel(platform) {
  const base = String(platform || '').replace(/_\d+$/, '');
  return STREAMING_NAMES[base] || platformName(base);
}

/** "Sep 12 → Sep 20" — a comparison between two readings (§4.2 fmtCompare's arrow). */
export function serviceSpan(from, to) {
  return from && to ? `${fmtDay(from)} → ${fmtDay(to)}` : (to ? `to ${fmtDay(to)}` : '');
}

/** The newest `capturedAt` day across a release's platform totals, or null. */
function latestCaptureDay(totals) {
  let best = null;
  for (const t of (Array.isArray(totals) ? totals : [])) {
    const d = t && typeof t.capturedAt === 'string' ? t.capturedAt.slice(0, 10) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && (best === null || d > best)) best = d;
  }
  return best;
}

/**
 * "to Sep 21" — the phrase that makes a window claim true after a lapse. Empty
 * when the capture day is unknown, and the caller then says "before its latest
 * capture" rather than inventing a date.
 */
export function windowEndPhrase(latestAt) {
  return latestAt ? 'to ' + shortDateLabel(latestAt, false) : 'before its latest capture';
}

// ── 3 · THE DERIVATION (pure) ───────────────────────────────────────────────

/**
 * growthVM(raw, params) → the display model.
 *
 * ```
 * {
 *   unread: boolean,          // the catalog could not be read at all
 *   win: '30'|'90'|'180'|'365',
 *   winLabel: string,         // the LIVE chip label, never a baked string
 *   rank: 'gained'|'pct',
 *   rankFellBack: boolean,    // rank='pct' but no row has a computable %
 *   rows: [{
 *     id, title, type, date,
 *     lifetime,               // COMBINED lifetime streams across services (combinedLifetime)
 *     gained,                 // COMBINED gain across services (combinedGain.gain), always finite on a row
 *     coverage, span,         // 'across 4 of 5 services' / 'over 7–9 days' (the words, never 'this week')
 *     services: [{ platform, label, gain|null, included, lifetime, dataThrough, spanMin, spanMax,
 *                  from, to, why }],   // the per-service breakdown, in the read model's order
 *     pct,                    // number | null  (null ⇒ NO PRIOR TOTAL)
 *     why,                    // 'zero' | 'missing' | null — the typed reason
 *     spark: number[],        // LIFETIME cumulative total per capture (the read
 *                             // model's undated `spark`), thinned to ≤26 points
 *     barFrac                 // 0..1 geometry only
 *   }],
 *   unmeasured: number,       // releases with no prior capture in the window
 *   catalogSize: number       // releases the read model returned at all
 * }
 * ```
 *
 * D-U51-1 (recorded deviation). The artifact computes `prior = cumAt(wc,start)`
 * which returns **0** when the release has no capture at or before the window's
 * start, so `gained` becomes the whole lifetime total and the release is ranked
 * on it. That is a claim the capture record does not support: a release first
 * captured inside the window may have accrued most of that total before we ever
 * looked. The port keeps the artifact's `NO PRIOR TOTAL` state for the case the
 * artifact actually means (a prior total that was measured and was zero) and
 * EXCLUDES the unmeasurable case from the ranking, counting it and stating it
 * on the surface. Ranking a release on an unmeasured gain is exactly the "fake
 * number that ships" L2 forbids.
 */
export function growthVM(raw, params) {
  const p = (params && params.growth) || defaultParams().growth;
  const win = GROWTH_WINDOWS.indexOf(String(p.win)) >= 0 ? String(p.win) : '90';
  const rank = p.rank === 'pct' ? 'pct' : 'gained';
  const winLabel = paramLabel('growth', 'win', win) || (win + ' days');
  const base = {
    unread: !!(raw && raw.unread), win, winLabel, rank,
    rankFellBack: false, rows: [], unmeasured: 0, catalogSize: 0,
  };
  if (!raw || raw.unread || !raw.byWindow) return base;
  const releases = Array.isArray(raw.byWindow[win]) ? raw.byWindow[win] : [];
  base.catalogSize = releases.length;

  const rows = [];
  let unmeasured = 0;
  for (const r of releases) {
    // numbers-17 U5 (owner ruling 2026-10-12): a release is ranked by its
    // COMBINED gain (each service over its own dates, added by the read model),
    // with the per-service breakdown carried on the row. No measured gain in
    // the window -> not ranked, and counted.
    if (r.gained === null) {
      if (r.lifetime !== null || (r.services && r.services.length)) unmeasured += 1;
      continue;
    }
    // A service entry in the older `{ abs, current, prior }` shape is read as
    // a measured service (gain = abs); the read model no longer emits it.
    const svc = (Array.isArray(r.services) ? r.services : []).map((x) => (x && x.gain === undefined && x.abs !== undefined
      ? { ...x, gain: x.abs, included: true, lifetime: x.current === undefined ? null : x.current } : x)).filter(Boolean);
    // Nothing is added here: with the read model's combined figures the prior
    // is its own `priorLifetime` (the like-for-like total of the services
    // inside the gain) and the current total is that plus the gain; a payload
    // without them falls back to lifetime minus gain.
    const cmb = r.combined || null;
    const prior = cmb ? cmb.priorLifetime
      : (r.lifetime != null ? r.lifetime - r.gained : null);
    const cur = cmb ? (prior != null ? prior + r.gained : null) : r.lifetime;
    const rawPct = cmb && cmb.pct != null ? cmb.pct : (cmb && cmb.priorLifetime == null ? null : relPct(cur, prior));
    // S6: the age guard only OVERRIDES a percent that would otherwise render.
    // With the read model's combined figures it has ALREADY nulled the percent
    // (pctReason 'young'), so the guard is the typed reason itself.
    const youngGuard = !!r.youngGuard && (rawPct != null || !!cmb);
    const c = cmb;
    svc.sort((a, b) => ((b.gain === null ? -Infinity : b.gain) - (a.gain === null ? -Infinity : a.gain))
      || (a.platform < b.platform ? -1 : 1));
    rows.push({
      id: r.id,
      title: r.title,
      type: r.type,
      date: r.date,
      lifetime: c && c.lifetime != null ? c.lifetime : r.lifetime,
      gained: r.gained,
      combined: c,
      coverage: c ? coveragePhrase(c) : '',
      tracks: c ? tracksPhrase(c) : '',
      span: c ? spanPhrase(c.spanMin, c.spanMax) : '',
      from: c ? c.from : null,
      to: c ? c.to : null,
      services: svc.map((x) => ({ ...x, label: x.label || serviceLabel(x.platform) })),
      // Compatibility for the Ask surfaces (ask-view / ask-sheet-model /
      // answer-sheet), which still read these names: the "service" of a
      // combined row is the set of services behind it, and `others` is the
      // by-service breakdown (included services, `abs` = their own gain).
      service: null,
      serviceLabel: c && c.coverageN != null
        ? (c.coverageN === c.coverageOf ? 'all ' + c.coverageOf + (c.coverageOf === 1 ? ' service' : ' services')
          : c.coverageN + ' of ' + c.coverageOf + ' services')
        : 'all services',
      others: svc.filter((x) => x.included).map((x) => ({ ...x, label: x.label || serviceLabel(x.platform), abs: x.gain })),
      pct: youngGuard ? null : rawPct,
      why: relWhy(cur, prior),
      youngGuard,
      spark: thinSpark(r.spark),
      barFrac: 0,
      artworkUrl: r.artworkUrl,
      latestAt: (c && c.to) || r.latestAt || null,
    });
  }
  base.unmeasured = unmeasured;

  // The artifact's own filter: this question is "which releases GREW", so a
  // release that did not grow is not an answer to it.
  const grew = rows.filter((r) => r.gained > 0);
  grew.sort((a, b) => (rank === 'pct'
    ? (((b.pct == null ? -1 : b.pct) - (a.pct == null ? -1 : a.pct)) || (b.gained - a.gained))
    : (b.gained - a.gained)));

  const maxG = grew.reduce((m, r) => (r.gained > m ? r.gained : m), 0) || 1;
  for (const r of grew) r.barFrac = Math.max(0.03, geomPct(r.gained, maxG, 3) / 100);

  base.rows = grew;
  base.rankFellBack = rank === 'pct' && grew.length > 0 && grew.every((r) => r.pct == null);
  return base;
}

// ── 3b · THE ANSWER (pure — E-2's one derivation for this family) ───────────

/**
 * growthAnswer(raw, params) → the answer shape (answer-shape.js).
 *
 * ONE derivation, two callers: this family's canvas headline
 * (`renderAnswerRegister` below) and Today's Explore-pin card, through
 * answer.js's `investigationAnswer`. A pinned card can never print a number the
 * canvas disagrees with because there is no second sentence to disagree with.
 *
 * The three sentence branches are the ones the body used to compose for itself
 * — including the %-rank FALLBACK, which the earlier answer derivation did not
 * carry: ranking by % when no release has a computable prior total falls back
 * to raw gain, and the sentence says so rather than printing a gain under a
 * "grew the fastest" claim it cannot support.
 */
export function growthAnswer(raw, params) {
  const g = growthVM(raw, params);
  if (g.unread) {
    return unanswerable('The release catalog could not be read.',
      'This is an unreadable store, not an empty one — no ranking is drawn rather than a '
      + 'ranking that might be missing releases in a way we cannot see.');
  }
  if (!g.rows.length) {
    return unanswerable(`No release gained streams in its latest ${g.winLabel}.`,
      `${g.catalogSize} ${plural(g.catalogSize, 'release was', 'releases were')} read and none `
      + 'has a measured gain in this window. That is a recorded absence, not a zero.');
  }
  const top = g.rows[0];
  const title = top.title || 'Untitled release';
  const byPct = g.rank === 'pct' && top.pct != null;
  // 2026-09-24 optimize-16 (U17) — each window is anchored at the release's
  // newest capture ("in the 90 days to Sep 21"), never at today.
  // numbers-17 U5 (owner ruling 2026-10-12) — the figure is the COMBINED gain
  // across services (each over its own two readings, added by the read model)
  // and the sentence names how many services it covers; the by-service
  // breakdown is on the row and in the provenance line.
  const span = `the ${g.winLabel} ${windowEndPhrase(top.latestAt)}`;
  const sentence = byPct
    ? `${title} grew the fastest ${top.coverage || 'across services'} over ${span}`
    : (g.rank === 'pct'
      ? `${title} gained the most streams ${top.coverage || 'across services'} in ${span} — no release in this window `
        + 'has a comparable percent to rank by'
      : `${title} gained the most streams ${top.coverage || 'across services'} in ${span}`);
  const dates = serviceSpan(top.from, top.to);
  return value({
    sentence,
    val: byPct ? Math.round(top.pct) : top.gained,
    signed: true,
    unit: (byPct ? '% growth' : 'streams') + ` · ${top.coverage || 'services not stated'} · ${title}`
      + (top.span ? ` · ${top.span}` : '') + (top.tracks ? ` · ${top.tracks}` : '') + (dates ? ` · ${dates}` : ''),
    asOf: top.to || null,
    prov: `Each release is ranked by its streams gained across services (${g.rank === 'pct' ? '% growth' : 'streams gained'}): `
      + 'each service\u2019s gain over its own two readings, added; the by-service breakdown is printed on each row. '
      + `${g.rows.length} measured ${plural(g.rows.length, 'release', 'releases')} of ${g.catalogSize} read.`
      + (g.unmeasured > 0
        ? ` ${g.unmeasured} more ${plural(g.unmeasured, 'release has', 'releases have')} no service read on both sides `
          + 'of the window, so no gain can be measured for them.'
        : ''),
  });
}

/** EXPLORE-REFINED.html:606 — ≤26 spark points, evenly sampled. */
function thinSpark(vals) {
  const v = Array.isArray(vals) ? vals : [];
  if (v.length <= 26) return v.slice();
  const step = Math.ceil(v.length / 26);
  return v.filter((_, i) => i % step === 0);
}

// ── 4 · THE RENDER (pure string) ────────────────────────────────────────────

// F-3: release artwork, resolved through the SAME media-cache path the Music
// catalog rail uses (rail.js's `_art()`) — data: URLs (manual uploads) render
// inline, http(s) covers only once app.js's `_currentRouteCoverUrls()` 'explore'
// branch has warmed them through the media:cover proxy. Scheme-gated before it
// reaches an attribute so a hostile payload URL can never become a
// `javascript:` src. No cover resolves (not yet warmed, warm failed, or the
// release genuinely has none) → EXPLORE-REFINED.html:630's own fallback,
// `${ART[r.id]?'<img class="art" src="...">':'<div class="art"></div>'}` —
// an empty plate, never a fabricated tile (L2).
//
// B266 (POLISH ITER-1, L11) — AN EMPTY ELEMENT IS NOT AN ABSENCE STATE.
// MEASURED DEFECT: this fallback was `<span class="xf-art" aria-hidden="true">
// </span>` — a plain white rounded square in light mode and a plain dark one in
// dark, with nothing on it. The Daydreamer's row drew one; the reader could
// not tell whether the cover was never stored, still loading, or had failed.
// DESIGN-STANDARD §7 ("empty states are designed and honest — never a blank
// field") and §10 (typed absence with the reason visible).
//
// The three states are the SAME three the Music rail already distinguishes
// (screens/music/rail.js `_art`, FR-P2 / A145-COVERS) and are drawn the same
// way here so one release cannot be typed two ways on two screens: real
// artwork · a neutral in-flight tile carrying NO claim · a typed plate with a
// mono note glyph and its own reason. `'error'` is TERMINAL and never borrows
// the loading wording.
// 154-6 A1: `sa-cover:` joins the gate — the app's OWN read-only cover
// resource scheme (electron/cover-protocol.js), served from the local cache.
const SAFE_IMG_SCHEME = /^(data:image\/|file:|https?:|sa-cover:)/i;
const ART_NEVER_REASON = 'No cover image is stored for this release.';
const ART_FAILED_REASON = 'A cover image is on record for this release, but the local proxy could not fetch it. '
  + 'This is not the same as no cover having been stored.';
// 154-6 A1: a cover SLOT — one root element per branch, so a resolving cover
// repaints this tile instead of the whole app.
function art(row, ctx) {
  const cache = (ctx && ctx.mediaCache) || {};
  const raw = typeof row.artworkUrl === 'string' ? row.artworkUrl : '';
  return coverSlot(raw, () => artTile(row, cache), cache);
}
function artTile(row, cacheArg) {
  const cache = cacheArg || {};
  const raw = typeof row.artworkUrl === 'string' ? row.artworkUrl : '';
  const resolved = resolveArtworkUrl(raw, cache);
  if (resolved && SAFE_IMG_SCHEME.test(resolved)) {
    return '<img class="xf-art" src="' + escapeHtml(resolved) + '" alt="" loading="lazy">';
  }
  if (!raw) {
    return '<span class="xf-art xf-art--none" role="img" aria-label="' + escapeHtml(ART_NEVER_REASON) + '"'
      + ' title="' + escapeHtml(ART_NEVER_REASON) + '"><span aria-hidden="true">♪</span></span>';
  }
  const state = raw.startsWith('data:') ? 'error' : cache[raw];
  if (state === 'error') {
    return '<span class="xf-art xf-art--failed" role="img" aria-label="' + escapeHtml(ART_FAILED_REASON) + '"'
      + ' title="' + escapeHtml(ART_FAILED_REASON) + '"><span aria-hidden="true">◌</span></span>';
  }
  return '<span class="xf-art xf-art--loading" aria-hidden="true" aria-busy="true"'
    + ' title="Cover image is loading."></span>';
}

function badge(row, winLabel) {
  if (row.youngGuard) {
    // S6 (owner ruling 10.6d): the typed refusal for a release too young for
    // this window — see the 'young' popover body above for the full sentence.
    // Styled identically to NO PRIOR TOTAL (same `new` tone): both are "no
    // percent, typed reason" states and neither earns more visual weight than
    // the other.
    const key = famPopKey('young', winLabel, row.date || '');
    return '<span class="xf-badge new">Released in window'
      + famWhy(key, 'Why there is no percent for ' + row.title) + '</span>';
  }
  if (row.pct == null) {
    // The artifact's `NO PRIOR TOTAL` chip. It is reached ONLY through
    // why === 'zero' here (a measured zero baseline); 'missing' rows never make
    // it this far — they are the excluded set counted above.
    const key = famPopKey('noprior', winLabel, formatFullNumber(row.gained));
    return '<span class="xf-badge new">No prior total'
      + famWhy(key, 'Why there is no percent for ' + row.title) + '</span>';
  }
  // S6 / design law B-2 (delta-framing: equal, not amplified, visual weight):
  // the old 30%/10% three-tier split painted a bigger, bolder, double-arrowed
  // top-tier badge above 30% — an amplified badge B-2 forbids for exactly the
  // reason a young release could hit it on a real but meaningless percent
  // (the "September" case). Every grown row now gets the SAME tone, the SAME
  // single glyph, and the SAME weight; the number itself already carries the
  // magnitude honestly, without shouting.
  return '<span class="xf-badge rise">▲ +' + escapeHtml(String(row.pct)) + '%</span>';
}

// YouTube Music's counter is display-rounded: a gain that includes it is approximate.
const isRoundedRow = (x) => !!x && x.included !== false && isRoundedService(x.platform);
const roundedGain = (row) => (row.services || []).some(isRoundedRow);
const gainFigure = (row) => (roundedGain(row) ? '\u2248\u2009' : '') + signedFmt(row.gained);
// Rule (c): the combined lifetime holds a rounded service's lifetime (the same
// test deck.js uses for its lifetime total), so its figure carries ≈ — compact
// figures included. Without the lifetime's own service list, any service with
// a lifetime reading counts.
const roundedLifetime = (row) => {
  const ps = row.combined && Array.isArray(row.combined.lifePlatforms) ? row.combined.lifePlatforms
    : (row.services || []).filter((x) => x && x.lifetime != null).map((x) => x.platform);
  return ps.some((k) => isRoundedService(k));
};

function serviceLine(x) {
  if (!x.included) return x.label + ': ' + excludedWhy(x.why, x.dataThrough);
  const span = x.spanMin == null ? '' : ' ' + spanPhrase(x.spanMin, x.spanMax);
  return x.label + ' ' + (isRoundedRow(x) ? '\u2248\u2009' : '') + signedFmt(x.gain) + span
    + (x.dataThrough ? ', through ' + fmtDay(x.dataThrough) : '');
}

function growRow(row, i, winLabel, ctx, commonCov) {
  // numbers-17 U5: the lifetime is the COMBINED lifetime across services; the
  // by-service breakdown (each service's gain, span and data-through day) is
  // its own line, always printed with the combined figure.
  const lifeN = formatCompactNumber(row.lifetime);
  const life = lifeN == null ? null : (roundedLifetime(row) ? '\u2248\u2009' : '') + lifeN;
  // U13: the meta line is type · date · lifetime. The lifetime's coverage and
  // data-through range ride behind the ⓘ with the by-service breakdown.
  const sub = [
    row.type || 'release',
    row.date ? shortDateLabel(row.date, false) : null,
    life == null ? null : life + ' lifetime',
  ].filter(Boolean).join(' · ');
  const lifeNote = life == null ? '' : [life + ' lifetime', row.combined ? lifetimeCoveragePhrase(row.combined) : 'across services',
    row.combined ? lifetimeThroughPhrase(row.combined) : ''].filter(Boolean).join(' ');
  const others = (row.services || []).map(serviceLine);
  // U-13's sparkline returns '' for <2 points — a one-point series is not a
  // shape and the artifact draws nothing for it either. No baseline stand-in
  // here: an empty cell says "no shape to draw", a dashed rule would imply flat.
  const spark = sparkline(row.spark, { w: 120, h: 30, ariaHidden: true, name: row.title });
  // U17 — COMPARE AS AN ACTION: the art cell carries the row's select toggle
  // (one grid item, so the five-track subgrid is untouched). The ask slice is
  // read off ctx; a ctx with none (Today's pin, a test) simply shows the
  // unpressed toggle, which still works when clicked on Explore.
  const ask = ctx && ctx.exploreAsk ? ctx.exploreAsk : null;
  const pick = selToggle({ kind: 'releases', id: row.id, label: row.title, sel: ask && ask.sel });
  return '<div class="xf-grow-row">'
    + '<span class="xf-vbar" style="--w:' + row.barFrac.toFixed(3) + '" aria-hidden="true"></span>'
    + '<span class="xask-pickcell">' + art(row, ctx) + pick + '</span>'
    + '<span class="xf-ttl-wrap"><span class="xf-ttl">' + escapeHtml(row.title) + '</span>'
    // U13: ONE meta line per row; the by-service breakdown sits behind its ⓘ.
    + '<span class="xf-subrow"><span class="xf-sub">' + escapeHtml(sub) + '</span>'
    + ((others.length || lifeNote) ? infoTip([lifeNote].concat(others.length ? ['By service: ' + others.join(' · ')] : []).filter(Boolean).join('. '), { label: 'Coverage and by-service breakdown' }) : '') + '</span>'
    + '</span>'
    + '<span class="xf-spark">' + (spark || '') + '</span>'
    + '<span class="xf-num-wrap"><span class="xf-num">' + escapeHtml(gainFigure(row)) + '</span>'
    // U13: the window and the usual coverage are in the panel head; a row
    // names its coverage only where it differs from the rest.
    + '<span class="xf-numsub">' + escapeHtml('streams'
      + ((row.coverage || 'across services') !== commonCov ? ' ' + (row.coverage || 'across services') : '')
      + (row.tracks ? ' · ' + row.tracks : '')) + '</span></span>'
    + badge(row, winLabel)
    + '</div>';
}

/**
 * renderGrowthBody(vm, ctx) → HTML string.
 *
 * `vm` is `state.explore`. The family's own payload rides at
 * `vm.families.growth` (see this file's HANDOFF block at the bottom). While
 * nothing writes it, the body renders U-09's typed-absent block naming exactly
 * what is missing — never a blank pane, never a chart with no data behind it.
 */
export function renderGrowthBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.growth : undefined;

  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'The release catalog has not been read for this screen yet.',
      'This question is answered from the streaming catalog. Nothing is drawn until that read lands.',
    ));
  }
  const g = growthVM(raw, params);
  if (g.unread) {
    return routeAbsence(noData(
      'The streaming catalog could not be read.',
      'This is an unreadable catalog, not an empty one — no release list is being shown rather than an empty one that would read as "nothing released".',
    ));
  }
  if (!g.catalogSize) {
    return routeAbsence(noData(
      'No releases are recorded for this workspace.',
      'Release growth is measured over the streaming catalog. There is nothing in it yet.',
    ));
  }

  const winLab = g.winLabel;
  const excluded = g.unmeasured > 0
    ? '<p class="xf-excl">' + escapeHtml(String(g.unmeasured))
      + (g.unmeasured === 1 ? ' release is' : ' releases are')
      + ' not ranked — no capture exists from before this window opened, so their gain inside it cannot be measured.'
      + famWhy(famPopKey('unmeasured', String(g.unmeasured), winLab), 'Why some releases are not ranked')
      + '</p>'
    : '';

  if (!g.rows.length) {
    // The contract's verbatim empty state (:618), plus the exclusion line —
    // "nothing gained" and "nothing measurable" are different facts.
    return routeAbsence(noData(
      'No release gained streams in this window.',
      'Every release in the catalog was measured across its own latest ' + winLab + ' (to its newest capture) and none of them gained.',
    ) + excluded);
  }

  const top = g.rows[0];
  const covCount = new Map();
  for (const r of g.rows) { const c = r.coverage || 'across services'; covCount.set(c, (covCount.get(c) || 0) + 1); }
  const commonCov = [...covCount.entries()].sort((a, b) => b[1] - a[1])[0][0];
  // E-2 — the headline IS `growthAnswer`'s sentence, painted by the shared
  // register. The three hand-composed headline variants that used to live here
  // moved INTO that derivation (above), so the canvas and Today's pin card read
  // from one function rather than two that happened to agree.
  // numbers-17 U5: "Blue Skies · +6,100 streams across 4 of 5 services, over
  // 7–9 days, Sep 12 → Sep 20" — the combined gain, what it covers, its real
  // span, then the by-service breakdown on the rows below.
  const span = serviceSpan(top.from, top.to);
  // U13: the figure line already names the release, what the gain covers, its
  // span and dates. The band meta carries ONLY what that line lacks: the lift
  // relative to the prior total (or why there is none) and its ⓘ.
  const lift = top.pct != null
    ? 'A ' + escapeHtml(String(top.pct)) + '% lift on those services’ prior total.'
    : (top.youngGuard ? 'Released within this window, so there is no comparable prior period.' : '');
  const whyTip = g.rankFellBack
    ? famWhy(famPopKey('pctfallback'), 'Why the ranking fell back to absolute gain')
    : (top.youngGuard ? famWhy(famPopKey('young', winLab, top.date || ''), 'Why there is no percent for ' + top.title) : '');
  const subline = (lift || whyTip) ? lift + whyTip : '';

  return renderAnswerRegister(growthAnswer(raw, params), { meta: subline })
    + '<section class="xf-panel" aria-label="Releases ranked by growth">'
    // B275 — the second kicker ("weekly shape in window") used to be a plain
    // flex sibling, pushed to the header's far right by `justify-content:
    // space-between` while the sparkline column it names sits mid-row (161px
    // off at 1440). A first attempt shared the LITERAL column template
    // (`34px minmax(0,1fr) 120px auto auto`) between the header and each row
    // independently — but the header has no content in the trailing `auto`
    // columns, so those tracks collapsed to 0 and the `1fr` column absorbed
    // their space, landing the label even further off (861px vs the row's
    // 679px, i.e. WORSE). `.xf-grow-grid` is the real fix: ONE grid defines
    // the five tracks once, and the header plus every row are `subgrid`
    // children of it, so all three genuinely share the same computed column
    // widths — not three independent guesses at the same template.
    + '<div class="xf-grow-grid">'
    + '<header class="xf-phead xf-phead--dual">'
    + '<span class="xf-kicker">Ranked by ' + escapeHtml(g.rank === 'pct' ? '% growth' : 'gain')
    + ' · ' + escapeHtml(winLab)
    + infoTip('Gain is added across services, each over its own two readings and dates.', { label: 'How gain is measured' })
    + '</span>'
    // 2026-09-24 optimize-16 (item 49): the spark is the read model's undated
    // lifetime cumulative series (one catalog total per capture since release),
    // NOT weekly gains inside the chosen window — the VM carries no capture
    // dates to window it honestly, so the kicker says what is drawn.
    + '<span class="xf-kicker xf-kicker--spark">Lifetime shape</span>'
    + '</header>'
    + '<div class="xf-grow-list" data-scroll-preserve="explore-growth-rows">'
    + g.rows.map((r, i) => growRow(r, i, winLab, ctx, commonCov)).join('')
    + '</div>'
    + '</div>'
    + '<p class="xf-note">bar length = share of the largest ' + escapeHtml(winLab)
    + ' gain' + famWhy(famPopKey('barlen', winLab), 'What the bar length means')
    + ' · badge = gain relative to the release’s own prior total, equal weight at every magnitude'
    // S6 / B-2: the old ">=30%"/">=10%" tier legend (with its stacked double-
    // arrow glyph on the top tier) is gone along with the amplified badge it
    // explained — every grown row now carries the same single-arrow glyph
    // regardless of how large the percent is.
    + ' · RELEASED IN WINDOW = too recently released for this window to have a comparable prior period</p>'
    + excluded
    + '</section>';
}

// F-3 (closes D-U51-2). The artifact renders `ART[r.id]` from a baked
// per-release cover map (EXPLORE-REFINED.html:630); this port instead reads
// `loadDiscography`'s own `artworkUrl` field per release and resolves it
// through the shared media:cover proxy (`art()` above, same pattern as the
// Music catalog rail's `_art()`) — a release with a real cover shows it, a
// release with none still gets the artifact's own empty `.xf-art` plate,
// never a fabricated tile.

// ── SELF-REGISTRATION ───────────────────────────────────────────────────────
// U-50's registry contract, at import time. U-90 adds the one import line to
// screens/explore/index.js; nothing else binds this module.
registerFamilyBody('growth', renderGrowthBody);
