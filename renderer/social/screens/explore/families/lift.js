// screens/explore/families/lift.js — S9 · U3, family: RELEASE LIFT.
//
// ═══════════════════════════════════════════════════════════════════════════
// HOW TO ADD A FAMILY (the recipe — this file is the exemplar; U4 replicates
// it for surges · trajectories · milestones · pitching).
//
// FOUR EDITS, and no menu code is one of them:
//
//   1 · REGISTRY ENTRY — families.js. Add (a) a `DEFAULT_PARAMS.<id>` chip
//       slice, (b) a `CHIPS.<id>` block (one entry per chip: `opts`, `label`,
//       plus `dis`/`note` when an option can be honestly unavailable, or
//       `dynamic: '<source>'` when the option list comes from the workspace's
//       own record), (c) an `INV` entry with `id`/`k`/`group`/`tpl`/`s`, and
//       (d) a `FAMILY_PLATFORMS.<id>` scope declaration. The family MENU reads
//       `INV[].group` + `GROUP_ORDER`, so a family whose `group` is already in
//       that list needs ZERO menu edits, and `askableQuestions()` picks up its
//       variants automatically — that footer number is a live claim about the
//       build and must never be typed.
//
//   2 · BODY FILE — this file's three layers, in this order:
//         · an ASYNC LOADER (`load<Family>FamilyVM`) — the ONLY async boundary
//           and the only thing that knows a channel name. It fetches the WHOLE
//           space the family's chips derive over, because a chip change calls
//           repaint(), never a route reload: a family that could only answer by
//           re-fetching would print a stale number under a new label.
//         · a PURE DERIVATION (`<family>VM`) — raw payload + chips → display
//           model. Never awaits, never touches the DOM, never reads a clock.
//         · a PURE ANSWER (`<family>Answer`) — the E-2 sentence, built from the
//           display model. THE canvas headline AND Today's pin read this one
//           function, so they cannot disagree.
//         · a PURE RENDER (`render<Family>Body`) that opens with
//           `renderAnswerRegister(<family>Answer(raw, params))` and self-
//           registers via `registerFamilyBody(id, fn)` at import time.
//
//   3 · EVIDENCE BLOCK — evidence.js: `registerEvidenceBody(id, …)` returning
//       `shell(id, ev, facts, calc, exclusions, ctx)`. Sources · this
//       calculation · counted limits · saved investigations, in that order
//       (E-3/E-4). Every exclusion the derivation applied is COUNTED there.
//
//   4 · ANSWER CASE — answer.js: one line in `DERIVATIONS`, plus one line in
//       rerun.js's `FAMILY_LOADERS` (with the persona rule: STREAMING families
//       take no personaId; social families do). index.js adds the one
//       side-effect `import './families/<id>.js';`.
//
// That is the whole surface. Nothing else in the screen needs to know a new
// family exists.
// ═══════════════════════════════════════════════════════════════════════════
//
// THE QUESTION (§2.7): "Did {release} lift my streams within {14/28 days} of
// release?"
//
// THE READ: `window.api.v2.correlation.impactWindow` — the LIVE
// `v2:impact:compute` channel over electron/v2/read-models/correlation-read-
// model.js. It is an EVENT STUDY: the daily stream series in the window BEFORE
// the release sets a projected baseline, the window after is compared to it,
// and a MAD score says whether the difference clears the pre-window's own noise
// floor. That is a co-occurrence with a stated method — NOT a cause. V-1's
// causal-copy ban binds every string in this file, and the framing copy is on
// the surface, not buried in a ⓘ.
//
// V-8 (posts ↔ streaming on the TIME AXIS ONLY) holds by construction: this
// family reads ONE metric (`streamsTotal`) and never places a social number
// beside it.
//
// STREAMING IS ARTIST-LEVEL. No `personaId` is passed and none may be
// (CLAUDE.md) — personas are a social-only layer, and passing one would state a
// scoping that does not exist.
//
// WHAT THE CHIP CAN AND CANNOT KNOW (the honest split, and the reason the
// release chip's `ok` means what it means). A release is OFFERED when it has a
// release date on record — the anchor a window is measured from — and DISABLED
// with that reason when it does not. Whether the window is actually COMPUTABLE
// depends on how many days before the release carry a capture, and there is no
// way to know that without computing it. So the thin-pre-window case is not
// hidden in a greyed chip: it is answered, in the answer register, with the
// read model's own typed reason (E-7), and the number of releases that came
// back that way is COUNTED in the rail's limits block (E-3/E-4). A chip that
// claimed to know would be guessing.

import { escapeHtml, formatFullNumber, formatCompactNumber, shortDateLabel } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { lineChart } from '../../../components/chart-lines.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams, paramLabel } from '../families.js';
import { unanswerable, value, plural } from '../answer-shape.js';
import { renderAnswerRegister, withFoot } from '../answer-register.js';
import { famWhy, finiteNum } from './growth.js';
import { buildAxis, buildXLabels } from '../chart-axis.js';

// ── 0 · CONSTANTS ───────────────────────────────────────────────────────────

/** The window chip's options, in days (§2.7's own two). */
export const LIFT_WINDOWS = Object.freeze(['14', '28']);

/**
 * The ONE metric this family reads. `streamsTotal` is a FLOW in the read
 * model's own terms, so its baseline method is `pre-mean` (the pre-window's
 * daily mean projected across the post window) rather than the carry-forward a
 * level metric like followers would get. The rail states which one ran.
 */
export const LIFT_METRIC_KEY = 'streamsTotal';

/**
 * How many releases the loader will measure in one pass.
 *
 * Each measurement is one IPC round trip and the read model rebuilds a daily
 * series for it, so an unbounded catalog would make picking this family a
 * hundreds-of-calls event. The cap is applied NEWEST-FIRST and the releases it
 * leaves out are COUNTED and stated in the rail — never silently dropped, and
 * never reported as "not computable", which is a different fact.
 */
export const LIFT_RELEASE_CAP = 24;

/** The read model's own floor, restated so the copy can name it. */
const MIN_PRE_POINTS = 3;

// ── 1 · THE ⓘ BODIES ────────────────────────────────────────────────────────

const POP_PREFIX = 'xp:lift:'; // S9 U7 consolidated `xp:` ⓘ idiom

function popArg(v) {
  return encodeURIComponent(v == null ? '' : String(v));
}

/** `xp:lift:<kind>[:<arg>…]` — this family's own ⓘ namespace. */
export function liftPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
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
    if (kind === 'method') {
      const win = parts[1] || 'the window';
      return popKicker('an event study, not a cause')
        + popBody('The ' + win + ' days of stream captures BEFORE the release set a pace. That '
          + 'pace is projected across the ' + win + ' days after it, and the difference between '
          + 'what was captured and what the pace predicted is the figure above.')
        + popMeta('Streams also move with playlists, season, catalog age and anything else that '
          + 'happened in the same fortnight. This measures what happened AROUND a release date. '
          + 'It cannot say the release caused it, and nothing on this screen claims it did.');
    }
    if (kind === 'sig') {
      const score = parts[1] || '';
      return popKicker('is it bigger than the noise')
        + popBody('The pre-release days have a spread of their own. The score' + (score ? ' (' + score + ')' : '')
          + ' is how many of those robust deviations the difference is worth — at 1 or more it is '
          + 'outside the pace’s own everyday variation, below 1 it is not.')
        + popMeta('A score below 1 does not mean nothing happened. It means this window cannot '
          + 'tell the difference between what happened and an ordinary fortnight.');
    }
    if (kind === 'baseline') {
      const method = parts[1] || '';
      return popKicker('what the dashed line is')
        + popBody(method === 'carry-forward'
          ? 'The last captured value before the release, held flat across the window after it.'
          : 'The mean of the captured daily values before the release, held flat across the window '
            + 'after it.')
        + popMeta('It is a projection of the pace already on record, never a fitted trend and '
          + 'never a zero. When too few days before the release were captured, no baseline is '
          + 'drawn at all and the question is answered as unanswerable instead.');
    }
    if (kind === 'thin') {
      const n = parts[1] || '0';
      const win = parts[2] || 'this window';
      return popKicker('measured against nothing')
        + popBody(n + ' release(s) in the catalog have fewer than ' + MIN_PRE_POINTS
          + ' captured days in the ' + win + ' days before they came out, so there is no pace to '
          + 'compare the window after against.')
        + popMeta('They are left unanswered rather than measured against a baseline of zero. An '
          + 'absent capture is not a pace of nothing.');
    }
    if (kind === 'cap') {
      const n = parts[1] || '0';
      return popKicker('not measured in this pass')
        + popBody(n + ' older release(s) are outside the ' + LIFT_RELEASE_CAP
          + ' most recent this question measures in one pass.')
        + popMeta('This is a limit of the read, not a fact about those releases. They are counted '
          + 'here rather than reported as unmeasurable, which would be a different claim.');
    }
    return '';
  },
});

// ── 2 · THE LOADER (the one async boundary) ─────────────────────────────────

/**
 * loadLiftFamilyVM(accountId) →
 * ```
 * {
 *   unread: boolean,          // the catalog could not be read at all
 *   releases: [{ id, title, date, type }],   // newest first, capped
 *   catalogSize: number,      // releases the read model returned
 *   capped: number,           // releases beyond LIFT_RELEASE_CAP
 *   noDate: number,           // releases with no release date on record
 *   supported: boolean,       // the impact channel exists in this build
 *   byRelease: { [id]: { [win]: LiftResult } },
 * }
 * ```
 * `LiftResult` is `{ anchorDate, pre, post, baselineMethod, baselinePoints,
 * lift, liftPct, sigScore, sigSignificant, notComputable }` — the IPC payload
 * flattened and null-guarded, nothing invented.
 *
 * `null` = no artist selected.
 *
 * WHY BOTH WINDOWS AT ONCE: the window chip is a `chipset` action and `chipset`
 * calls repaint(), not a route reload. Fetching only the selected window would
 * render the previous window's numbers under the new label the instant the chip
 * moved. Two reads per release at route load, zero reads per chip change.
 */
export async function loadLiftFamilyVM(accountId) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const loadCatalog = api && api.v2 && api.v2.discography && api.v2.discography.load;
  const impact = api && api.v2 && api.v2.correlation && api.v2.correlation.impactWindow;
  if (typeof loadCatalog !== 'function') {
    return { unread: true, releases: [], catalogSize: 0, capped: 0, noDate: 0, supported: typeof impact === 'function', byRelease: {} };
  }
  let raw = null;
  try {
    raw = await loadCatalog(accountId);
  } catch (_) {
    return { unread: true, releases: [], catalogSize: 0, capped: 0, noDate: 0, supported: typeof impact === 'function', byRelease: {} };
  }
  const rows = raw && Array.isArray(raw.releases) ? raw.releases : null;
  if (!rows) {
    return { unread: true, releases: [], catalogSize: 0, capped: 0, noDate: 0, supported: typeof impact === 'function', byRelease: {} };
  }

  const dated = [];
  let noDate = 0;
  for (const r of rows) {
    const id = r && r.id != null ? String(r.id) : null;
    const title = r && typeof r.title === 'string' ? r.title : '';
    if (!id || !title) continue;
    const date = r.releaseDate == null ? null : String(r.releaseDate).slice(0, 10);
    if (!date) { noDate += 1; continue; }
    dated.push({ id, title, date, type: r.releaseType == null ? null : String(r.releaseType) });
  }
  dated.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const capped = Math.max(0, dated.length - LIFT_RELEASE_CAP);
  const releases = dated.slice(0, LIFT_RELEASE_CAP);
  const catalogSize = rows.length;

  if (typeof impact !== 'function') {
    // The channel is absent from this build. That is a CAPABILITY fact, not a
    // failed read, and the two never print the same sentence.
    return { unread: false, releases, catalogSize, capped, noDate, supported: false, byRelease: {} };
  }

  // 1.6 B6: ONE batched read for every release × window (was one IPC call
  // per pair — up to 48). The answer comes back in request order; a missing or
  // malformed answer leaves each pair unread (normalizeImpact(null)), never 0.
  const byRelease = {};
  const items = [];
  for (const rel of releases) {
    for (const win of LIFT_WINDOWS) items.push({ rel, win, event: { type: 'release', id: rel.id, date: rel.date }, windowDays: Number(win) });
  }
  let results = null;
  if (items.length) {
    try {
      const res = await impact(accountId, {
        batch: items.map((it) => ({ event: it.event, windowDays: it.windowDays })),
        metricKey: LIFT_METRIC_KEY,
      });
      results = res && Array.isArray(res.results) && res.results.length === items.length ? res.results : null;
    } catch (_) {
      results = null;
    }
  }
  items.forEach((it, i) => {
    if (!byRelease[it.rel.id]) byRelease[it.rel.id] = {};
    byRelease[it.rel.id][it.win] = normalizeImpact(results ? results[i] : null);
  });
  return { unread: false, releases, catalogSize, capped, noDate, supported: true, byRelease };
}

/** `[{date,value}]` from the read model, filtered to real finite pairs. */
function points(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const p of list) {
    if (!p || p.date == null || p.value == null) continue;
    const v = finiteNum(Number(p.value));
    if (v === null) continue;
    out.push({ date: String(p.date).slice(0, 10), value: v });
  }
  return out;
}

/**
 * One impact payload, flattened. A NULL/`{error}` envelope and a
 * `notComputable` result are DIFFERENT FACTS and stay different here: the first
 * is "the read did not answer", the second is "the read answered, and the
 * answer is that this cannot be measured". Merging them would print the read
 * model's honesty as a failure.
 */
export function normalizeImpact(res) {
  if (!res || typeof res !== 'object') {
    return { unread: true, notComputable: null };
  }
  if (res.error) {
    return { unread: true, notComputable: null };
  }
  if (res.notComputable) {
    const reason = res.notComputable.reason == null ? '' : String(res.notComputable.reason);
    return { unread: false, notComputable: { reason } };
  }
  const sig = res.significance && typeof res.significance === 'object' ? res.significance : null;
  // `score` can arrive as Infinity (a perfectly flat pre-window with a non-zero
  // lift — the read model's own documented degenerate case). It is kept as a
  // TYPED null with the flag intact rather than printed: there is no honest
  // rendering of "infinitely many deviations", and `significant` already
  // carries the finding.
  // AB2-10: an ABSENT score is not a zero score. `Number(null)` is 0 and
  // `Number(undefined)` is NaN, so a read that carried `significance` without a
  // `score` used to land on a real-looking 0 rather than the typed non-number
  // the null-shaping below expects.
  const rawScore = sig && sig.score != null ? Number(sig.score) : NaN;
  return {
    unread: false,
    notComputable: null,
    anchorDate: res.anchorDate == null ? null : String(res.anchorDate).slice(0, 10),
    pre: points(res.preWindow),
    post: points(res.postWindow),
    baselineMethod: res.baseline && res.baseline.method ? String(res.baseline.method) : null,
    baselinePoints: points(res.baseline && res.baseline.projected),
    lift: res.lift == null ? null : finiteNum(Number(res.lift)),
    liftPct: res.liftPct == null ? null : finiteNum(Number(res.liftPct)),
    sigScore: Number.isFinite(rawScore) ? rawScore : null,
    sigSignificant: !!(sig && sig.significant),
  };
}

// ── 3 · THE DERIVATION (pure) ───────────────────────────────────────────────

/**
 * liftVM(raw, params) → the display model.
 *
 * ```
 * {
 *   unread, supported,
 *   win: '14'|'28', winLabel,
 *   releaseId: string|null, release: {id,title,date,type}|null,
 *   catalogSize, capped, noDate,
 *   offered: number,          // releases with an anchor date, measured or not
 *   thin: number,             // releases the read model would not measure at
 *                             // this window (counted for the rail's limits)
 *   res: LiftResult|null,
 *   chart: { dates, values, anchorFrac, bandStart, bandEnd, baseline } | null
 * }
 * ```
 */
export function liftVM(raw, params) {
  const p = (params && params.lift) || defaultParams().lift;
  const win = LIFT_WINDOWS.indexOf(String(p.win)) >= 0 ? String(p.win) : LIFT_WINDOWS[0];
  const winLabel = paramLabel('lift', 'win', win) || (win + ' days');
  const base = {
    unread: !!(raw && raw.unread),
    supported: !raw || raw.supported !== false,
    win,
    winLabel,
    releaseId: p.release == null ? null : String(p.release),
    release: null,
    catalogSize: 0,
    capped: 0,
    noDate: 0,
    offered: 0,
    thin: 0,
    res: null,
    chart: null,
  };
  if (!raw || raw.unread) return base;
  const releases = Array.isArray(raw.releases) ? raw.releases : [];
  base.catalogSize = Number.isFinite(Number(raw.catalogSize)) ? Number(raw.catalogSize) : releases.length;
  base.capped = Number.isFinite(Number(raw.capped)) ? Number(raw.capped) : 0;
  base.noDate = Number.isFinite(Number(raw.noDate)) ? Number(raw.noDate) : 0;
  base.offered = releases.length;

  // The counted limit the chip deliberately cannot know (see this file's
  // header): how many of the measured releases the read model refused at THIS
  // window because too few days before them were captured.
  for (const rel of releases) {
    const r = raw.byRelease && raw.byRelease[rel.id] ? raw.byRelease[rel.id][win] : null;
    if (r && r.notComputable) base.thin += 1;
  }

  if (!base.releaseId) return base;
  const hit = releases.filter((r) => r.id === base.releaseId)[0] || null;
  base.release = hit;
  if (!hit) return base;
  const res = raw.byRelease && raw.byRelease[hit.id] ? raw.byRelease[hit.id][win] : null;
  base.res = res || null;
  if (!res || res.unread || res.notComputable) return base;
  base.chart = buildChart(res);
  return base;
}

/**
 * The chart geometry. One series — the captured daily stream totals across both
 * halves of the window — with the release day as the anchor line, the post
 * window as the shaded band, and the projected baseline as the dashed rule.
 *
 * `null` when fewer than two points exist: two points is the minimum for a
 * line, and a one-point "line" is a dot pretending to be a shape.
 */
function buildChart(res) {
  const all = res.pre.concat(res.post);
  if (all.length < 2) return null;
  const t = (iso) => Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z');
  const t0 = t(all[0].date);
  const t1 = t(all[all.length - 1].date);
  const span = Math.max(1, t1 - t0);
  const frac = (iso) => Math.max(0, Math.min(1, (t(iso) - t0) / span));
  const anchorFrac = res.anchorDate ? frac(res.anchorDate) : (res.post.length ? frac(res.post[0].date) : 1);
  return {
    dates: all.map((p) => p.date),
    values: all.map((p) => p.value),
    // True calendar positions, so a gap in the captures reads as a gap rather
    // than as evenly-spaced days that were never captured.
    xFracs: all.map((p) => frac(p.date)),
    anchorFrac,
    bandStart: anchorFrac,
    bandEnd: res.post.length ? frac(res.post[res.post.length - 1].date) : anchorFrac,
    baseline: res.baselinePoints.map((p) => ({ frac: frac(p.date), value: p.value })),
  };
}

// ── 4 · THE ANSWER (pure — E-2's one derivation for this family) ────────────

/**
 * The read model's typed refusal reasons, worded for a reader.
 *
 * E-7 bans engineering vocabulary from the surface, and every string the read
 * model emits is engineering vocabulary — `insufficient-pre-window-capture`,
 * `no-post-window-capture`, `event-date-not-resolvable`. The reason is never
 * DROPPED (a hedged "no" teaches the reader the screen is a demo); it is
 * translated, and the numbers inside it survive the translation.
 */
export function liftWhy(reason, title, winLabel) {
  const r = String(reason || '');
  const name = title || 'this release';
  const thin = /^insufficient-pre-window-capture\s*\((\d+)\s+of\s+(\d+)\s+days\)/.exec(r);
  if (thin) {
    const have = Number(thin[1]);
    const want = Number(thin[2]);
    return `Only ${have} of the ${want} days before ${name} came out carry a stream capture, and `
      + `at least ${MIN_PRE_POINTS} are needed to establish the pace it would be measured `
      + `against. Nothing is compared to a baseline of zero — an absent capture is not a pace of `
      + 'nothing.';
  }
  if (r.indexOf('no-post-window-capture') === 0) {
    return `No stream total was captured in the ${winLabel} after ${name} came out, so there is `
      + 'nothing to set beside the pace before it.';
  }
  if (r.indexOf('no-metric-data') === 0) {
    return 'No daily stream totals are captured for this artist yet, so there is no series to '
      + 'measure a release against.';
  }
  if (r.indexOf('event-date-not-resolvable') === 0) {
    return `No release date is on record for ${name}, so there is nothing for a window to be `
      + 'anchored to.';
  }
  if (r.indexOf('no-database-or-account') === 0) {
    return 'No workspace is open, so there is nothing to measure.';
  }
  if (r.indexOf('unknown-metric-key') === 0) {
    return 'Streams are not a measurable series in this workspace yet.';
  }
  return `${name} cannot be measured across the ${winLabel} around its release day from what has `
    + 'been captured so far.';
}

/**
 * liftAnswer(raw, params) → the answer shape (answer-shape.js).
 *
 * ONE derivation, two callers: this family's canvas headline and Today's
 * Explore-pin card (through answer.js's `investigationAnswer`).
 *
 * EVERY SENTENCE HERE IS A CO-OCCURRENCE. "was followed by" is the verb, never
 * "caused" / "drove" / "lifted by": V-1 bans causal copy on coincident events,
 * and the honest reading of an event study is that something happened around a
 * date, measured against the pace already on record.
 */
export function liftAnswer(raw, params) {
  const v = liftVM(raw, params);
  if (v.unread) {
    return unanswerable('The release catalog could not be read.',
      'This is an unreadable store, not an empty one — no release is measured rather than a '
      + 'measurement that might be missing releases in a way we cannot see.');
  }
  if (!v.supported) {
    return unanswerable('No release lift can be measured here yet.',
      'The stream-window comparison this question rests on is not part of this build, so nothing '
      + 'is measured rather than an estimate standing in for it.');
  }
  if (!v.offered) {
    return unanswerable('No release has a date to measure a window around.',
      v.catalogSize
        ? `${v.catalogSize} ${plural(v.catalogSize, 'release is', 'releases are')} on record and `
          + `${v.noDate} of them ${plural(v.noDate, 'carries', 'carry')} no release date, so there `
          + 'is nothing for a before-and-after window to be anchored to.'
        : 'No release is recorded for this workspace, so there is nothing to measure.');
  }
  if (!v.releaseId) {
    return unanswerable('Pick a release to measure the window around it.',
      `${v.offered} ${plural(v.offered, 'release has', 'releases have')} a release date to anchor `
      + 'a window to. A release is never chosen for you — answering for one that was not asked '
      + 'about would answer a different question.');
  }
  if (!v.release) {
    return unanswerable('The release this question names is no longer in the catalog.',
      'The question is kept as it was asked rather than quietly re-pointed at another release, '
      + 'which would answer something nobody asked.');
  }
  const title = v.release.title || 'Untitled release';
  if (!v.res || v.res.unread) {
    return unanswerable(`${title}’s release window could not be measured.`,
      'The comparison did not answer. Nothing is drawn rather than a figure that might rest on a '
      + 'partial read.');
  }
  if (v.res.notComputable) {
    return unanswerable(`${title} cannot be measured across ${v.winLabel} of release.`,
      liftWhy(v.res.notComputable.reason, title, v.winLabel));
  }
  // S9 · U5 (live-QA 4) — THE FIGURE IS A COUNT OF STREAMS, SO IT IS AN
  // INTEGER. `lift` is (captured streams − projected pace), and the pace half
  // is a MEAN, so the subtraction lands on a fraction: the register printed
  // "+5,066.33 streams against the projected pace". A third of a stream is not
  // a thing that was played. Rounded at the boundary between the calculation
  // and the register — the arithmetic above keeps full precision (the
  // significance test reads it), and only the figure the reader is shown is
  // rounded, which is the one place rounding cannot change a verdict.
  const liftRaw = v.res.lift;
  const lift = (liftRaw == null || !Number.isFinite(Number(liftRaw))) ? liftRaw : Math.round(Number(liftRaw));
  const sig = v.res.sigSignificant;
  const asOf = v.res.post.length ? v.res.post[v.res.post.length - 1].date : (v.res.anchorDate || null);
  // AB2-4: THE SUB-UNIT CASE. A difference of, say, 0.4 streams rounds to 0,
  // and the register prints a signed zero — `±0`, which its own doc comment
  // defines as "measured, and zero". Under a directional sentence ("more
  // streams than the pace projected") that is a contradiction the reader has
  // to resolve. The magnitude is therefore stated as sub-unit in BOTH the
  // sentence and the unit, so `±0` can only be read as the rounding it is.
  // (The register's figure formatter is numeric and lives outside this file,
  // so the sub-unit magnitude is carried by the words beside the figure.)
  const subUnit = liftRaw != null && Number.isFinite(Number(liftRaw))
    && Math.round(Number(liftRaw)) === 0 && Number(liftRaw) !== 0;
  const sentence = subUnit
    ? `${title}’s window differs from the pace before it by less than one stream`
    : (!sig
      ? `${title}’s window sits inside the everyday spread of the pace before it`
      : (liftRaw != null && liftRaw > 0
        ? `${title} was followed by more streams than the pace before it projected`
        : `${title} was followed by fewer streams than the pace before it projected`));
  return value({
    sentence,
    val: lift,
    signed: true,
    unit: (subUnit ? 'under one stream against the projected pace' : 'streams against the projected pace')
      + ` · ${v.winLabel} after release · ${title}`,
    asOf,
    series: v.res.pre.concat(v.res.post).map((p) => [p.date, p.value]),
    prov: `An event study, not a cause: the ${v.winLabel} of captures before ${title} set a pace `
      + `(${v.res.baselineMethod === 'carry-forward' ? 'the last captured value, held flat' : 'their daily mean, held flat'}), `
      + `and the ${v.winLabel} after it is compared to that projection. `
      + (sig
        ? 'The difference is at least one robust deviation outside the pace’s own variation.'
        : 'The difference is inside the pace’s own variation, so this window cannot tell it '
          + 'apart from an ordinary fortnight.')
      + ' Streams also move with playlists, season and catalog age; nothing here says the release '
      + 'moved them.',
  });
}

// ── 5 · THE RENDER (pure string) ────────────────────────────────────────────

function chartPanel(v) {
  const c = v.chart;
  const title = v.release ? v.release.title : '';
  if (!c) {
    return '<section class="xf-panel" aria-label="Stream captures around the release">'
      + '<header class="xf-phead"><span class="xf-kicker">daily streams around release day</span></header>'
      + noData(
        'Too few captured days to draw a line.',
        'A line needs at least two captured days across the window. The figure above rests on the '
        + 'captures that do exist; nothing is drawn to imply a shape they cannot show.',
      )
      + '</section>';
  }
  const axis = buildAxis(Math.min(...c.values), Math.max(...c.values));
  const { labels, fracs } = buildXLabels(c.dates, c.dates.length > 120);
  const liftTxt = v.res.lift == null ? '' : (v.res.lift > 0 ? '+' : v.res.lift < 0 ? '−' : '±')
    + (formatCompactNumber(Math.abs(v.res.lift)) ?? '—');
  const body = lineChart({
    series: [{ name: 'Daily streams', platformKey: 'streams', points: c.values, xFracs: c.xFracs }],
    xLabels: labels,
    xLabelFracs: fracs,
    pointLabels: c.dates.map((iso) => shortDateLabel(iso, false)),
    yMin: axis.min,
    yMax: axis.max,
    yTicks: axis.ticks,
    yFmt: (n) => formatCompactNumber(n),
    height: 240,
    ariaLabel: 'Daily captured streams from ' + (c.dates[0] || '') + ' to '
      + (c.dates[c.dates.length - 1] || '') + ', with the release day marked and the '
      + v.winLabel + ' after it shaded',
    tipFmt: (n) => formatFullNumber(n),
    impact: {
      startFrac: c.bandStart,
      endFrac: c.bandEnd,
      anchorFrac: c.anchorFrac,
      baselinePoints: c.baseline,
      liftLabel: liftTxt,
      significant: v.res.sigSignificant,
    },
  });
  return '<section class="xf-panel" aria-label="Stream captures around the release">'
    + '<header class="xf-phead xf-phead--dual">'
    + '<span class="xf-kicker">daily streams · ' + escapeHtml(v.winLabel) + ' either side of release day'
    + famWhy(liftPopKey('method', String(v.win)), 'What this window measures')
    + '</span>'
    + '<span class="xf-kicker">dashed = the pace before, projected'
    + famWhy(liftPopKey('baseline', v.res.baselineMethod || ''), 'What the dashed line is')
    + '</span>'
    + '</header>'
    + '<div class="xf-liftchart">' + body + '</div>'
    + '<p class="xf-note">shaded = the ' + escapeHtml(v.winLabel) + ' after '
    + escapeHtml(title || 'the release') + ' came out · the vertical rule is release day</p>'
    + '</section>';
}

/** The three facts that qualify the figure, as one readable line. */
function readoutPanel(v) {
  const res = v.res;
  const pct = res.liftPct == null
    ? '<span class="xf-lift-na">no percent — the projected pace totals zero</span>'
    : escapeHtml(fmtPct(res.liftPct, { signed: true }));
  const sig = res.sigSignificant
    ? 'outside the pace’s own variation'
    : 'inside the pace’s own variation';
  return '<section class="xf-panel" aria-label="How the lift was measured">'
    + '<div class="xf-lift-facts">'
    + '<div class="xf-lift-fact"><span class="xf-lift-k">against the pace</span>'
    + '<span class="xf-lift-v">' + pct + '</span></div>'
    + '<div class="xf-lift-fact"><span class="xf-lift-k">verdict</span>'
    + '<span class="xf-lift-v">' + escapeHtml(sig)
    + famWhy(liftPopKey('sig', res.sigScore == null ? '' : String(res.sigScore)),
      'How the verdict is decided') + '</span></div>'
    + '<div class="xf-lift-fact"><span class="xf-lift-k">days captured</span>'
    + '<span class="xf-lift-v">' + escapeHtml(String(res.pre.length)) + ' before · '
    + escapeHtml(String(res.post.length)) + ' after</span></div>'
    + '</div>'
    + '<p class="xf-note">A timing pattern, never proof. This measures what the captures show '
    + 'around a release date; it cannot say the release caused it.</p>'
    + '</section>';
}

/** The counted limits that belong on the canvas as well as in the rail. */
function limitNotes(v) {
  let out = '';
  if (v.thin > 0) {
    out += '<p class="xf-excl">' + escapeHtml(String(v.thin))
      + (v.thin === 1 ? ' release is' : ' releases are')
      + ' not measurable across ' + escapeHtml(v.winLabel)
      + ' — too few captured days before them to establish a pace.'
      + famWhy(liftPopKey('thin', String(v.thin), String(v.win)), 'Why some releases cannot be measured')
      + '</p>';
  }
  if (v.capped > 0) {
    out += '<p class="xf-excl">' + escapeHtml(String(v.capped))
      + (v.capped === 1 ? ' older release is' : ' older releases are')
      + ' outside the ' + escapeHtml(String(LIFT_RELEASE_CAP))
      + ' most recent this question measures in one pass.'
      + famWhy(liftPopKey('cap', String(v.capped)), 'Why some releases were not measured')
      + '</p>';
  }
  if (v.noDate > 0) {
    out += '<p class="xf-excl">' + escapeHtml(String(v.noDate))
      + (v.noDate === 1 ? ' release carries' : ' releases carry')
      + ' no release date, so no window can be anchored to '
      + (v.noDate === 1 ? 'it.' : 'them.') + '</p>';
  }
  return out;
}

/**
 * renderLiftBody(vm, ctx) → HTML string.
 *
 * `vm` is `state.explore`; this family's payload rides at `vm.families.lift`.
 */
export function renderLiftBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.lift : undefined;

  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'The release catalog has not been read for this screen yet.',
      'This question is answered from the streaming catalog and the stream captures around each '
      + 'release date. Nothing is drawn until those reads land.',
    ));
  }

  const v = liftVM(raw, params);
  const ans = liftAnswer(raw, params);
  // E-7 — an unanswerable question is answered at full dignity, in the same
  // register a settled one uses: the sentence, the typed reason, and the
  // counted limits that stand behind them. Never a blank canvas, and never a
  // chart implying a series that could not be measured.
  if (ans.kind === 'unanswerable') {
    return renderAnswerRegister(ans) + withFoot('', limitNotes(v));
  }
  return renderAnswerRegister(ans)
    + chartPanel(v)
    + withFoot(readoutPanel(v), limitNotes(v));
}

// ── SELF-REGISTRATION ───────────────────────────────────────────────────────
// The registry contract, at import time. index.js adds the one side-effect
// import line; nothing else binds this module.
registerFamilyBody('lift', renderLiftBody);
