// screens/explore/families/timing.js — REBUILT 2026-08-27.
//
//   OLD QUESTION  "Did Spotify listeners move within {3|7|14 days} of {the
//                  biggest | baseline-beating} posts?"
//   NEW QUESTION  "What might explain a rise in {listeners|streams}?"
//
// ── WHY THE FAMILY WAS REBUILT RATHER THAN TUNED ────────────────────────────
// Owner directive, HANDOFF-INTERNAL-ALPHA-20260827 §10.6h: "…so that you can ask
// if any posts could potentially be attributed to a lift in listeners, not just
// the biggest ones. especially ones that were related to a release. … surface
// potential drivers without saying 'this directly caused it'. Do not make it
// overly sensitive, but also not overly unsensitive… give the user the ability
// to see those interesting correlations so they can make judgements themselves."
//
// The old question started from PRE-PICKED posts (top-view or outlier) and asked
// whether listeners moved afterwards. Structurally, that can only confirm or
// deny a guess the owner already made; the modest post that actually preceded a
// move could never appear, because the pool never contained it. No amount of
// chip-tuning fixes a question asked in the wrong direction.
//
// It also advertised something it could not compute. The old panel asked
// `v2:leadLag:compute` for `postViews` vs `monthlyListeners`, and the correlation
// engine's metric allowlist did not contain `monthlyListeners` — every call
// returned `{reason:'unknown-metric-key'}`, permanently. (The audit's finding A8;
// the key is accepted now, but the panel is gone regardless, because a lead-lag
// coefficient is not what the owner asked for.)
//
// ── THE FAMILY ID STAYS `timing` ────────────────────────────────────────────
// A DELIBERATE choice, not inertia. `answer.js`, `rerun.js`, `evidence.js`,
// `index.js` and every SAVED INVESTIGATION key on the string 'timing'. Renaming
// the id would orphan the owner's saved questions for a cosmetic gain. The
// question text, chips and body are all new; the id is a stable handle. Old
// saved params ({lag, src}) fall through this file's own guards to the new
// defaults rather than throwing — degrade, never break.
//
// ── COPY LAW (absolute, inherited from the read model) ──────────────────────
// A candidate PRECEDED a rise or CO-OCCURRED with it. Never drove, caused,
// triggered, or led to it. The read model's `relation` field is a closed
// two-value enum for exactly this reason and this file prints it verbatim; it
// never composes a verb of its own.
//
// ── AND THE RISE IS AN INTERVAL, NOT A DAY ──────────────────────────────────
// Every rise is stated as its capture window — "somewhere between P and C" —
// and every candidate's lag is stated as a RANGE spanning that uncertainty. No
// midpoint is ever shown, because a midpoint is a number this data does not
// contain.
//
// L2 — NO SYNTHESIS. Every rise is a real pair of captures, every candidate is a
// real post or release row, every evidence figure is computed by
// electron/v2/read-models/drivers-read-model.js and printed here unchanged.
// Nothing is drawn to fill a gap.
//
// CSS NOTE: this body is built ENTIRELY from class names that already exist in
// the compiled stylesheet (.xf-panel/.xf-phead/.xf-kicker/.xf-lift-fact*/
// .xf-mile-*/.xf-surge-*/.xf-note/.xf-badge). A `css:build` is deferred for this
// wave, so a new class would not reach the runtime sheet at all — reusing the
// existing grammar is the only honest option and, as it happens, keeps the
// family visually of a piece with surges and lift.

import { escapeHtml, formatCompactNumber, formatFullNumber, platformGlyph } from '../../../lib.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams } from '../families.js';
import { unanswerable, value, plural } from '../answer-shape.js';
import { renderAnswerRegister } from '../answer-register.js';
import { infoTip } from '../../../components/figure-kit.js';
// Called at render time only (the ask.js ↔ answer.js ↔ timing.js cycle is safe
// for hoisted function bindings; nothing here reads it at import time).
import { focusOwnRise } from '../ask.js';

// ── 0 · CONSTANTS ───────────────────────────────────────────────────────────

/** The two metrics a rise can be asked about, and what each maps to. */
export const TIMING_METRICS = Object.freeze(['listeners', 'streams']);
const METRIC_SPEC = Object.freeze({
  listeners: Object.freeze({
    metricKey: 'monthlyListeners', platform: 'spotify',
    noun: 'Spotify monthly listeners', unit: 'listeners',
  }),
  streams: Object.freeze({
    metricKey: 'streamsTotal', platform: null,
    noun: 'catalog streams', unit: 'streams',
  }),
});

/** The owner-visible sensitivity chip. Three named settings, no hidden knob. */
export const TIMING_SENSITIVITIES = Object.freeze(['strict', 'balanced', 'exploratory']);

const SENS_LABEL = Object.freeze({
  strict: 'only the strongest',
  balanced: 'the usual setting',
  exploratory: 'everything worth a look',
});

/** How many rises the body draws. The read returns up to 12. */
const MAX_RISES_SHOWN = 4;

const RANGE_DAYS = 365;

function pickMetric(v) {
  return TIMING_METRICS.indexOf(String(v)) >= 0 ? String(v) : TIMING_METRICS[0];
}
function pickSens(v) {
  return TIMING_SENSITIVITIES.indexOf(String(v)) >= 0 ? String(v) : 'balanced';
}

function fullDate(iso) {
  const t = Date.parse(`${String(iso || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return String(iso || '');
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}
function shortDate(iso) {
  const t = Date.parse(`${String(iso || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return String(iso || '').slice(0, 10);
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** Sentence-aware truncation — never mid-word. */
function condense(s, max) {
  const str = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (str.length <= max) return str;
  const cut = str.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${sp > max * 0.5 ? cut.slice(0, sp) : cut}…`;
}

/** "1–9 days" / "2 days" — a RANGE, never a midpoint. */
export function lagPhrase(range) {
  if (!Array.isArray(range) || range.length !== 2) return 'lag unknown';
  const [lo, hi] = range;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return 'lag unknown';
  if (lo === hi) return `${lo} ${plural(lo, 'day', 'days')} later`;
  return `${lo}–${hi} days later`;
}

// ── 1 · THE ⓘ BODIES ────────────────────────────────────────────────────────
//
// `xp:timing:` stays this family's prefix (see pop-keys.js's collision rule).

const POP_PREFIX = 'xp:timing:';
function popArg(v) { return encodeURIComponent(v == null ? '' : String(v)); }

export function timingPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
}

export function timingWhy(key, aria) {
  return (
    '<button type="button" class="whyq" data-action="pop"'
    + ` data-pop="${escapeHtml(key)}"`
    + ` aria-label="${escapeHtml(aria)}" aria-expanded="false">ⓘ</button>`
  );
}

function decodeKey(rest) {
  return String(rest || '').split(':').map((s) => {
    try { return decodeURIComponent(s); } catch (_) { return s; }
  });
}

registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const parts = decodeKey(rest);
    const kind = parts[0];

    if (kind === 'window') {
      return popKicker('why this is a window and not a day')
        + popBody('Captures here are taken by hand, not on a schedule. All this reading '
          + 'knows is what the number was at one capture and what it was at the next — so '
          + 'the rise happened somewhere inside that gap, and this screen says so rather '
          + 'than picking a day out of it.')
        + popMeta(`Window shown: ${parts[1] || ''} to ${parts[2] || ''}.`);
    }
    if (kind === 'unusual') {
      return popKicker('what "unusual" is measured against')
        + popBody('This rise is compared against this same metric’s OTHER capture '
          + 'intervals OF SIMILAR LENGTH — a one-day gap against other one-day gaps, a '
          + 'twelve-day gap against other twelve-day gaps. Comparing across lengths would '
          + 'call every long gap a surge.')
        + popMeta(`Gap group: ${parts[1] || '?'} · ${parts[2] || '0'} comparable intervals. `
          + 'Fewer than eight and no claim is made at all.');
    }
    if (kind === 'sens') {
      return popKicker('what this control changes')
        + popBody('It moves the bar for what counts as a rise and how far back candidates '
          + 'may sit — nothing else. A candidate’s own confidence is measured the same '
          + 'way at every setting, so widening the net shows you more, it does not make '
          + 'anything look stronger than it is.')
        + popMeta('Candidates just under the bar are still listed, separately, so you can '
          + 'look at them and decide for yourself.');
    }
    if (kind === 'confidence') {
      return popKicker('what this score is, and is not')
        + popBody('It is a weighted reading of five things: how close the event sat to the '
          + 'rise window, how unusual the rise itself was, whether events of this kind sit '
          + 'near rises more often than chance, whether the event names a release, and '
          + 'whether other services moved at the same time.')
        + popMeta('It is NOT a probability that this caused anything. Evidence that could '
          + 'not be computed counts as zero and still costs its full share — a candidate '
          + 'with one usable signal can never score like one with five.');
    }
    if (kind === 'relation') {
      return popKicker('preceded, or co-occurred')
        + popBody('"Preceded" means the event happened before the capture window the rise '
          + 'sits in. "Co-occurred" means it happened inside that window. Neither word '
          + 'says anything caused anything.')
        + popMeta('The lag is shown as a range because the exact moment of the rise is not '
          + 'in the data.');
    }
    if (kind === 'recurrence') {
      return popKicker('how often this kind of thing sits near a rise')
        + popBody('Compared against how often it WOULD by coincidence, given how much of the '
          + 'timeline these windows cover. A number above 1× means more often than chance; '
          + '1× means exactly what coincidence predicts and counts for nothing.')
        + popMeta('Below five comparable events there is no rate to state, and none is shown.');
    }
    if (kind === 'release') {
      return popKicker('how a post is linked to a release')
        + popBody('There are no recorded post-to-release links in this database yet, so this '
          + 'match is made on the release title appearing in the post’s own text. Short '
          + 'or generic titles are not matched at all — a caption containing the word "home" '
          + 'is not evidence.')
        + popMeta(parts[1] ? `Basis here: ${parts[1]}.` : '');
    }
    if (kind === 'corroboration') {
      return popKicker('did anything else move too')
        + popBody('Other captured services are checked for a faster-than-usual interval '
          + 'overlapping the same window. This is evidence about the RISE, not about any one '
          + 'candidate: a move that shows up everywhere is more likely to be real, and '
          + 'correspondingly less likely to be one post’s doing.')
        + popMeta('');
    }
    if (kind === 'context') {
      return popKicker('why an import is listed but not ranked')
        + popBody('An import is when DATA arrived, not when something happened. A rise that '
          + 'coincides with one is often the import filling in history that was always there.')
        + popMeta('It is shown so you can spot that, and it is never scored as a candidate.');
    }
    return '';
  },
});

// ── 2 · THE LOADER ───────────────────────────────────────────────────────────

/**
 * loadTimingFamilyVM(accountId, { personaId }) →
 *   { unread, byMetric: { listeners: DriversRead|null, streams: DriversRead|null } } | null
 *
 * ONE READ PER METRIC, EVERY SENSITIVITY IN EACH. The family contract is "the
 * loader fetches the whole space, the chip re-derives" — and the sensitivity
 * chip changes what the ENGINE computes, not merely what is shown, so the whole
 * space has to contain all three settings. `profile:'all'` makes the read model
 * run them over a single series build rather than three round-trips.
 *
 * `personaId` scopes the POST candidates only. The metric series and the release
 * candidates are streaming/artist-level and are never persona-scoped, matching
 * the rest of this codebase.
 */
export async function loadTimingFamilyVM(accountId, { personaId = null } = {}) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const fn = api && api.v2 && api.v2.correlation && api.v2.correlation.drivers;
  if (typeof fn !== 'function') return { unread: true, byMetric: {} };

  const byMetric = {};
  let anyRead = false;
  for (const m of TIMING_METRICS) {
    const spec = METRIC_SPEC[m];
    let res = null;
    try {
      res = await fn(accountId, {
        metricKey: spec.metricKey,
        platform: spec.platform,
        profile: 'all',
        personaId: personaId || null,
        windowDays: RANGE_DAYS,
      });
    } catch (_) {
      res = null;
    }
    const vm = res && res.ok === true && res.data ? res.data : res;
    if (vm && typeof vm === 'object' && !vm.error) {
      byMetric[m] = vm;
      anyRead = true;
    } else {
      byMetric[m] = null;
    }
  }
  return { unread: !anyRead, byMetric };
}

// ── 3 · THE DERIVATION (pure) ───────────────────────────────────────────────

/**
 * timingVM(raw, params) →
 * ```
 * {
 *   unread, metric, metricNoun, metricUnit, sens, sensLabel,
 *   profile,                 // the read model's own profile record
 *   unavailable,             // typed refusal reason, or null
 *   intervalsExamined,
 *   rises: [...],            // capped at MAX_RISES_SHOWN
 *   risesTotal, topRise, topCandidate,
 * }
 * ```
 * Pure: no I/O, no clock. The chip selection is the only thing it decides.
 */
export function timingVM(raw, params) {
  const p = (params && params.timing) || defaultParams().timing;
  const metric = pickMetric(p.metric);
  const sens = pickSens(p.sens);
  const spec = METRIC_SPEC[metric];

  const out = {
    unread: !!(raw && raw.unread),
    metric,
    metricNoun: spec.noun,
    metricUnit: spec.unit,
    sens,
    sensLabel: SENS_LABEL[sens],
    profile: null,
    unavailable: null,
    intervalsExamined: 0,
    rises: [],
    allRises: [],
    risesTotal: 0,
    topRise: null,
    topCandidate: null,
  };
  if (!raw || raw.unread) return out;

  const read = raw.byMetric ? raw.byMetric[metric] : null;
  if (!read) {
    out.unavailable = 'unread';
    return out;
  }
  out.profile = (read.profiles && read.profiles[sens]) || read.profile || null;

  // A read that refused BEFORE any sensitivity applied (no data, too little
  // history) carries its reason at the top level and applies to every setting.
  if (read.unavailable && !read.byProfile) {
    out.unavailable = read.unavailable.reason || 'unavailable';
    out.intervalsExamined = read.intervalsExamined || 0;
    return out;
  }

  const slice = read.byProfile ? read.byProfile[sens] : read;
  if (!slice) {
    out.unavailable = 'unavailable';
    return out;
  }
  out.intervalsExamined = slice.intervalsExamined || 0;
  if (slice.unavailable) {
    out.unavailable = slice.unavailable.reason || 'unavailable';
    return out;
  }

  const rises = Array.isArray(slice.rises) ? slice.rises : [];
  out.risesTotal = rises.length;
  out.allRises = rises;
  out.rises = rises.slice(0, MAX_RISES_SHOWN);
  out.topRise = out.rises[0] || null;
  for (const rise of out.rises) {
    const c = (rise.candidates || [])[0];
    if (c && (!out.topCandidate || c.confidence > out.topCandidate.confidence)) {
      out.topCandidate = c;
    }
  }
  return out;
}

// ── 4 · THE ANSWER (pure) ───────────────────────────────────────────────────

/**
 * timingAnswer(raw, params) → the E-2 answer shape.
 *
 * The headline names the RISE and its window, and the register figure is the
 * number of candidates that cleared the bar — never a confidence dressed up as
 * a percentage, and never a causal sentence.
 */
export function timingAnswer(raw, params) {
  const v = timingVM(raw, params);

  if (v.unread) {
    return unanswerable('Potential drivers could not be read.',
      'This is an unreadable read, not an empty one — nothing is named rather than a list '
      + 'that might be missing candidates in a way this screen cannot see.');
  }

  if (v.unavailable) {
    return unanswerable(...refusalCopy(v));
  }

  // No separate "zero rises" guard here: `runProfile` (drivers-read-model.js)
  // NEVER returns an empty `rises` array without also setting
  // `unavailable: { reason: 'no-rise-cleared-this-sensitivity' }` on that same
  // slice — see its `if (!detected.rises.length)` branch. So by the time
  // `v.unavailable` above is falsy, `v.rises` is guaranteed non-empty and
  // `v.topRise` is never null. A prior version of this function carried a
  // dead `if (!v.rises.length)` branch below this comment that could never
  // run for exactly that reason; it was removed rather than kept unreachable.
  const rise = v.topRise;
  const n = rise.candidates.length;
  const top = rise.candidates[0] || null;

  if (!n) {
    return unanswerable(
      `A rise in ${v.metricNoun} between ${fullDate(rise.windowStart)} and ${fullDate(rise.windowEnd)} has no candidate above this bar.`,
      `${formatFullNumber(rise.candidatesConsidered)} ${plural(rise.candidatesConsidered, 'event was', 'events were')} `
      + `enumerated in the ${rise.lookbackDays} days before it and ranked; `
      + `${rise.borderline.length ? `${formatFullNumber(rise.borderline.length)} sit just under the bar and are listed below` : 'none came close enough to list'}. `
      + 'The rise is real; what preceded it is not something this data can single out.');
  }

  return value({
    sentence: `${formatFullNumber(n)} ${plural(n, 'event', 'events')} preceded a rise of `
      + `${formatCompactNumber(Math.abs(rise.delta)) ?? '—'} ${v.metricUnit} `
      + `between ${fullDate(rise.windowStart)} and ${fullDate(rise.windowEnd)}`,
    val: n,
    signed: false,
    unit: plural(n, 'candidate', 'candidates'),
    asOf: rise.windowEnd,
    series: [],
    prov: `Ranked by co-occurrence evidence, not by outcome. The rise happened somewhere `
      + `inside a ${rise.days}-day capture window, so every lag below is a range. `
      + (top
        ? `The closest match, "${condense(top.title, 48)}", ${top.relation} it (${lagPhrase(top.possibleLagDays)}). `
        : '')
      + 'None of this is a claim about cause.',
  });
}

// ── 4b · THE FOCUSED ANSWER (a question that named a release) ──────────────
// Fix-loop A (2026-09-24 optimize-16): "why did Amber Signal go up" used to
// headline the catalog's LARGEST rise (a February window) while the focus
// panel talked about Amber Signal's own August rise. When the question names
// an entity, the answer now leads with the catalog rise that overlaps THAT
// entity's own measured window; every other rise sits below it as "Other
// rises in your catalog". No overlap, or no rise on record, is said plainly.

function overlapsOwn(r, own) {
  return !!(r && own && r.windowStart && r.windowEnd
    && String(r.windowStart).slice(0, 10) <= own.end
    && String(r.windowEnd).slice(0, 10) >= own.start);
}

/** The ask focus, only while the answer frame is showing one. */
export function timingFocusOf(ctx) {
  const a = ctx && ctx.exploreAsk;
  return a && a.view === 'answer' && a.focus && typeof a.focus === 'object' && a.focus.title
    ? a.focus : null;
}

/**
 * timingFocusPlan(v, own) → `{ primary, others }`.
 * `primary` is the overlapping catalog rise (the largest, when several overlap)
 * searched across EVERY rise the read returned, not just the four drawn;
 * `others` are the drawn rises minus it.
 */
export function timingFocusPlan(v, own) {
  const hits = own ? (v.allRises || []).filter((r) => overlapsOwn(r, own)) : [];
  const primary = hits.length
    ? hits.slice().sort((a, b) => Math.abs(b.delta || 0) - Math.abs(a.delta || 0))[0]
    : null;
  return { primary, others: (v.rises || []).filter((r) => r !== primary) };
}

function ownPhrase(own) {
  const verb = own.kind === 'rise' ? 'rose' : 'crossed a milestone';
  const rate = own.weekly != null
    ? ` (about ${formatFullNumber(Math.round(own.weekly))} a week${own.platformLabel ? ` on ${own.platformLabel}` : ''})`
    : (own.platformLabel ? ` on ${own.platformLabel}` : '');
  return `${own.title} ${verb} between ${shortDate(own.start)} and ${fullDate(own.end)}${rate}`;
}

/**
 * timingFocusedAnswer(raw, params, focus, own) → the E-2 answer shape, led by
 * the named entity. `own` is `focusOwnRise(...)` (ask.js) or null.
 */
export function timingFocusedAnswer(raw, params, focus, own, { artist = null } = {}) {
  const v = timingVM(raw, params);
  // 2026-09-27 optimize-16 w2c: third person — the artist's catalog, never "your".
  const who = artist ? String(artist) : 'this artist';
  if (v.unread || v.unavailable) return timingAnswer(raw, params);
  const name = String(focus.title);
  const scopeWhy = `Potential drivers are read for ${who}’s ${v.metricNoun} as a whole; `
    + `${name} is part of that total, so a catalog rise may or may not be its rise.`;

  if (!own) {
    return unanswerable(
      `No measured rise for ${name} is on record, so the rises below are across ${who}’s whole catalog, not its own.`,
      scopeWhy);
  }
  const { primary } = timingFocusPlan(v, own);
  if (!primary) {
    return unanswerable(
      `${ownPhrase(own)}, but `
      + (v.risesTotal === 1
        ? `the only rise found in ${who}’s ${v.metricNoun} does not overlap it.`
        : `none of the ${formatFullNumber(v.risesTotal)} rises found in ${who}’s ${v.metricNoun} overlaps it.`),
      `${scopeWhy} Its own rise did not register as a catalog rise, so this data cannot single out what came before it.`);
  }
  const cands = primary.candidates || [];
  const n = cands.length;
  const catalogLine = `${who.charAt(0).toUpperCase() + who.slice(1)}’s catalog rose ${formatCompactNumber(Math.abs(primary.delta)) ?? '—'} ${v.metricUnit} `
    + `between ${fullDate(primary.windowStart)} and ${fullDate(primary.windowEnd)}, overlapping it. `;
  if (!n) {
    return unanswerable(
      `${ownPhrase(own)} — no event cleared this bar just before it.`,
      `${catalogLine}${formatFullNumber(primary.candidatesConsidered || 0)} `
      + `${plural(primary.candidatesConsidered || 0, 'event was', 'events were')} enumerated before that rise; `
      + `none ranked. ${scopeWhy}`);
  }
  const alongside = cands.some((c) => c.relation === 'co-occurred');
  const top = cands[0];
  return value({
    sentence: `${ownPhrase(own)} — ${formatFullNumber(n)} ${plural(n, 'event', 'events')} `
      + (alongside ? 'came just before or alongside it' : 'came just before'),
    val: n,
    signed: false,
    unit: plural(n, 'candidate', 'candidates'),
    asOf: own.end,
    series: [],
    prov: `${catalogLine}${scopeWhy} `
      + `The closest match, "${condense(top.title, 48)}", ${top.relation} it (${lagPhrase(top.possibleLagDays)}). `
      + 'None of this is a claim about cause.',
  });
}

/**
 * timingWindowLabel(raw, params, own) → the scope row's period, or null only
 * when the read has not landed. Focused: the entity's own window. Otherwise
 * the headline rise's window, else the span the read covers.
 */
export function timingWindowLabel(raw, params, own) {
  if (!raw || raw.unread) return null;
  if (own) return `${shortDate(own.start)} – ${fullDate(own.end)} · ${own.title}’s ${own.kind === 'rise' ? 'rise' : 'crossing'}`;
  const v = timingVM(raw, params);
  if (v.topRise && v.topRise.windowStart && v.topRise.windowEnd) {
    return `Rise of ${shortDate(v.topRise.windowStart)} – ${fullDate(v.topRise.windowEnd)}`;
  }
  return `Last ${RANGE_DAYS} days of captures`;
}

/** `focusOwnRise` re-exported for the answer frame's scope row. */
export function timingOwnRise(focus, findings) {
  return focus ? focusOwnRise(focus, findings) : null;
}

// Typed refusals, each naming what is actually missing rather than shrugging.
function refusalCopy(v) {
  const reason = v.unavailable;
  if (reason === 'no-metric-data') {
    return [
      `No ${v.metricNoun} have been captured for this artist.`,
      'The question needs a metric series to find a rise in. Run a capture (or import a '
      + 'CSV for streams) and it becomes answerable.',
    ];
  }
  if (reason === 'insufficient-interval-history') {
    return [
      `${v.metricNoun} have not been captured enough times to tell a rise from ordinary movement.`,
      `${formatFullNumber(v.intervalsExamined)} capture ${plural(v.intervalsExamined, 'interval exists', 'intervals exist')}. `
      + 'Judging whether one interval is unusual needs at least eight others of similar '
      + 'length to compare it against — otherwise "unusual" is just the only reading there is.',
    ];
  }
  if (reason === 'no-comparable-baseline-for-any-interval') {
    return [
      `No capture interval for ${v.metricNoun} has enough same-length neighbours to be judged.`,
      'Captures here are irregular, and an interval can only be called unusual against other '
      + 'intervals of about its own length. None of the length groups has enough members yet.',
    ];
  }
  if (reason === 'no-rise-cleared-this-sensitivity') {
    return [
      (v.unavailable && v.unavailable.message) || `No rise in ${v.metricNoun} cleared this sensitivity.`,
      'Widening the sensitivity will show more candidates.',
    ];
  }
  if (reason === 'unknown-account' || reason === 'no-database-or-account') {
    return ['No artist is selected.', 'Pick an artist and this question becomes answerable.'];
  }
  return [
    `Potential drivers for ${v.metricNoun} are not available.`,
    `The read returned "${String(reason)}". Nothing is drawn to stand in for it.`,
  ];
}

// ── 5 · THE RENDER ──────────────────────────────────────────────────────────

function fact(k, v, na) {
  return '<div class="xf-lift-fact">'
    + `<span class="xf-lift-k">${escapeHtml(k)}</span>`
    + `<span class="${na ? 'xf-lift-v xf-lift-na' : 'xf-lift-v'}">${escapeHtml(v)}</span>`
    + '</div>';
}

function riskHeader(rise, v) {
  const win = `${shortDate(rise.windowStart)} → ${shortDate(rise.windowEnd)}`;
  return '<header class="xf-phead">'
    + '<span class="xf-kicker">'
    + escapeHtml(`rise · somewhere between ${win}`)
    + timingWhy(timingPopKey('window', rise.windowStart, rise.windowEnd),
      'Why this is a window and not a day')
    + '</span>'
    + '</header>';
}

function riseFacts(rise, v) {
  const parts = [];
  parts.push(fact('size', `${rise.delta > 0 ? '+' : ''}${formatFullNumber(rise.delta)} ${v.metricUnit}`));
  parts.push(fact('observed over', `${rise.days} ${plural(rise.days, 'day', 'days')}`));
  parts.push(fact('per day', `${formatCompactNumber(rise.ratePerDay) ?? '—'} ${v.metricUnit}/day`));

  const b = rise.baseline || {};
  if (b.unavailable) {
    parts.push(fact('vs its own gap group', 'baseline unavailable', true));
  } else {
    parts.push(fact('vs its own gap group', `${rise.residual}× the usual spread`));
  }

  const c = rise.corroboration || {};
  if (c.unavailable) {
    parts.push(fact('other services', 'not checkable', true));
  } else if (!c.count) {
    parts.push(fact('other services', `none of ${formatFullNumber(c.checked || 0)} moved`, true));
  } else {
    parts.push(fact('other services', `${c.services.join(', ')} moved too`));
  }
  return '<div class="xf-lift-facts">' + parts.join('') + '</div>';
}

function evidenceLine(c) {
  const e = c.evidence || {};
  const bits = [];
  bits.push(`closeness ${e.proximity && e.proximity.value != null ? e.proximity.value : '—'}`);

  const rec = e.recurrence || {};
  if (rec.lift == null) {
    bits.push(`recurrence n/a (${formatFullNumber(rec.comparableEvents || 0)} comparable)`);
  } else {
    bits.push(`this kind sits near a rise ${rec.lift}× as often as chance `
      + `(${formatFullNumber(rec.hits)} of ${formatFullNumber(rec.comparableEvents)})`);
  }

  const rel = e.releaseRelatedness;
  bits.push(rel
    ? `release link: ${rel.basis} (${rel.confidence} confidence)`
    : 'release link: none found');

  const corr = e.crossServiceCorroboration || {};
  bits.push(corr.unavailable
    ? 'cross-service: not checkable'
    : `cross-service: ${formatFullNumber(corr.count || 0)} of ${formatFullNumber(corr.checked || 0)}`);

  const missing = Array.isArray(e.missingFacets) ? e.missingFacets : [];
  const tail = missing.length
    ? ` · missing evidence lowered this: ${missing.join(', ')}`
    : '';
  return bits.join(' · ') + tail;
}

// B4 (live-qa send-back, owner audit 2026-08-27): this row used to hand its
// three lines (title, relation+lag, evidence) to `.xf-mile-label` — a shared
// span with no layout of its own beyond the flex-item sizing `.xf-mile-row`
// gives it. Its OTHER two callers never exposed the gap: milestones.js pours
// in flat text (one line, nothing to run on), and this file's own
// `contextRow` only pairs a title with one note. This row pairs a title with
// TWO more lines, so the missing layout became three phrases mashed onto one
// visual line with no separator. `.xf-drv-label` (22-explore-fam2.css) is the
// dedicated, deferred CSS pass: a proper three-line stack, added as a
// modifier alongside `.xf-mile-label` rather than changed on it, so the two
// simpler callers keep the exact layout they already had.
function candidateRow(c) {
  const glyph = c.basePlatform ? platformGlyph(c.basePlatform, 14) : '';
  const kind = c.kind === 'release'
    ? (c.releaseType ? `${c.releaseType} release` : 'release')
    : `${c.basePlatform || 'post'}${c.postType ? ' ' + c.postType : ''}`;
  return '<div class="xf-mile-row">'
    + `<span class="xf-mile-date">${escapeHtml(shortDate(c.at))}</span>`
    + '<span class="xf-mile-label xf-drv-label">'
    + '<span class="xf-drv-title-line">'
    + (glyph ? `<span class="xf-surge-glyph">${glyph}</span>` : '')
    + `<span class="xf-surge-title">${escapeHtml(condense(c.title, 78))}</span>`
    + '</span>'
    // U13: the evidence prose sits behind the relation line's ⓘ — one meta line.
    + `<span class="xf-subrow"><span class="xf-sub xf-drv-rel">${escapeHtml(`${c.relation} · ${lagPhrase(c.possibleLagDays)}`)}</span>`
    + infoTip(evidenceLine(c), { label: 'Evidence for this candidate' }) + '</span>'
    + '</span>'
    + `<span class="xf-surge-kind">${escapeHtml(kind)}</span>`
    + `<span class="xf-badge">${escapeHtml(c.confidenceTier)} ${escapeHtml(String(c.confidence))}</span>`
    + '</div>';
}

function contextRow(m) {
  return '<div class="xf-mile-row">'
    + `<span class="xf-mile-date">${escapeHtml(shortDate(m.at))}</span>`
    + '<span class="xf-mile-label">'
    + `<span class="xf-surge-title">${escapeHtml(condense(m.title, 78))}</span>`
    + `<span class="xf-note">${escapeHtml(m.why)}</span>`
    + '</span>'
    + '<span class="xf-surge-kind">measurement context</span>'
    + '</div>';
}

function risePanel(rise, v) {
  const ranked = rise.candidates || [];
  const borderline = rise.borderline || [];
  const ctx = rise.measurementContext || [];

  let body = '';
  if (ranked.length) {
    body += '<div class="xf-mile-list">' + ranked.map(candidateRow).join('') + '</div>';
  } else {
    body += `<p class="xf-note">${escapeHtml(
      `${formatFullNumber(rise.candidatesConsidered)} ${plural(rise.candidatesConsidered, 'event was', 'events were')} `
      + `enumerated in the ${rise.lookbackDays} days before this window; none cleared this sensitivity.`,
    )}</p>`;
  }

  if (borderline.length) {
    body += '<p class="xf-kicker">'
      + escapeHtml(`just under the bar · ${formatFullNumber(borderline.length)} more, shown so you can judge`)
      + timingWhy(timingPopKey('sens'), 'What the sensitivity control changes')
      + '</p>'
      + '<div class="xf-mile-list">' + borderline.map(candidateRow).join('') + '</div>';
  }

  if (ctx.length) {
    body += '<p class="xf-kicker">'
      + escapeHtml('measurement context · never ranked as a candidate')
      + timingWhy(timingPopKey('context'), 'Why an import is listed but not ranked')
      + '</p>'
      + '<div class="xf-mile-list">' + ctx.map(contextRow).join('') + '</div>';
  }

  return '<section class="xf-panel" aria-label="Potential drivers for one rise">'
    + riskHeader(rise, v)
    + riseFacts(rise, v)
    + body
    + '</section>';
}

// U13: the reading's scope is the answer band's grounding line, not a panel
// of its own. The disclaimer and the confidence note each sit behind their ⓘ,
// separated by text so they never form an adjacent pair.
function scopeMeta(v) {
  return escapeHtml(`${v.risesTotal} ${plural(v.risesTotal, 'rise', 'rises')} found · showing ${v.rises.length}`)
    + infoTip(
      `Every event in the window before each rise was enumerated and ranked — no post was `
      + `pre-selected for being big. Candidates PRECEDED or CO-OCCURRED with a rise; nothing here `
      + `is a claim about cause. ${formatFullNumber(v.intervalsExamined)} capture `
      + `${plural(v.intervalsExamined, 'interval was', 'intervals were')} examined.`,
      { label: 'How this reading was made' },
    )
    + escapeHtml(` · sensitivity: ${v.sensLabel}`)
    + timingWhy(timingPopKey('confidence'), 'What the confidence score is, and is not');
}

export function renderTimingBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.timing : undefined;
  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'Potential drivers have not been read for this screen yet.',
      'Nothing is drawn until the read lands.',
    ));
  }
  const v = timingVM(raw, params);
  const focus = timingFocusOf(ctx);
  if (focus) {
    const own = timingOwnRise(focus, vm && vm.findings);
    const artist = (ctx && ((ctx.exploreScope && ctx.exploreScope.artistName) || ctx.artistName)) || null;
    const who = artist || 'this artist';
    const fans = timingFocusedAnswer(raw, params, focus, own, { artist });
    if (v.unread || v.unavailable) return renderAnswerRegister(fans);
    const { primary, others } = timingFocusPlan(v, own);
    return renderAnswerRegister(fans, { meta: scopeMeta(v) })
      + (primary ? risePanel(primary, v) : '')
      + (others.length
        ? `<h3 class="xask-h">${escapeHtml(primary ? `Other rises in ${who}’s catalog` : `Rises in ${who}’s catalog`)}</h3>`
          + others.map((rise) => risePanel(rise, v)).join('')
        : '');
  }
  const ans = timingAnswer(raw, params);
  if (ans.kind === 'unanswerable') return renderAnswerRegister(ans);
  return renderAnswerRegister(ans, { meta: scopeMeta(v) })
    + v.rises.map((rise) => risePanel(rise, v)).join('');
}

registerFamilyBody('timing', renderTimingBody);
