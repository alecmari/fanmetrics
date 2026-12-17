// screens/explore/families/pitching.js — S9 · U4, family: PITCHING ROI.
//
// THE QUESTIONS (S9-EXPLORE-REDESIGN.md §2.7, "widened by the audit"): "Did
// pitching pay off?" and "Where do accepted placements concentrate?" — ONE
// family behind a `view` chip (`roi` / `concentration`).
//
// 1.6 B6 (2026-09-30, owner-approved cut): the "how fast do pitches resolve"
// LATENCY view is deleted — its family view, chip option, panel and tests.
// date_resolved is mostly the import date, so the view could only ever say it
// could not answer. A saved question still naming view 'latency' opens on
// 'roi' (pitchingVM's own fallback).
//
// THE READ: `window.api.v2.pitchRoi.load` — ARTIST-LEVEL (never
// persona-scoped, per the read model's own header and CLAUDE.md: pitching is
// neither social nor streaming, it has no platform-account concept at all).
//
// `concentration` IS answerable from the existing `curators` array (accepted
// counts per curator) and is implemented in full.

import { escapeHtml, formatFullNumber } from '../../../lib.js';
import { hBarChart } from '../../../components/chart-bars.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams, paramLabel } from '../families.js';
import { unanswerable, value } from '../answer-shape.js';
import { renderAnswerRegister } from '../answer-register.js';
import { famWhy } from './growth.js';

// ── 0 · CONSTANTS ───────────────────────────────────────────────────────────

export const PITCHING_VIEWS = Object.freeze(['roi', 'concentration']);
const VIEW_LABELS = Object.freeze({
  roi: 'did it pay off, overall',
  concentration: 'where do accepted placements concentrate',
});
// How many top curators the concentration view names before folding the rest
// into "everyone else".
const TOP_CURATORS = 3;

// ── 1 · THE ⓘ BODIES ────────────────────────────────────────────────────────

const POP_PREFIX = 'xp:pitching:'; // S9 U7 consolidated `xp:` ⓘ idiom
function popArg(v) { return encodeURIComponent(v == null ? '' : String(v)); }
export function pitchingPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
}
function decodeKey(rest) {
  return String(rest || '').split(':').map((s) => { try { return decodeURIComponent(s); } catch (_) { return s; } });
}
registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const parts = decodeKey(rest);
    if (parts[0] === 'nullcredits') {
      return popKicker('why some costs read as blank, not zero')
        + popBody('A platform that never charges credits (a free service) reports no credits at '
          + 'all — that is recorded as absent, never coerced to a spend of 0.')
        + popMeta('A 0-credit spend and a not-applicable spend are different facts and are never '
          + 'merged into one number.');
    }
    return '';
  },
});

// ── 2 · THE LOADER ───────────────────────────────────────────────────────────

/**
 * loadPitchingFamilyVM(accountId) → { unread, funnel, costs, curators } | null
 *
 * `null` = no artist selected. No `personaId` — pitching has no persona
 * concept (CLAUDE.md: personas are a social-only layer over platform
 * accounts; pitching pitches songs, not accounts).
 */
export async function loadPitchingFamilyVM(accountId) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const load = api && api.v2 && api.v2.pitchRoi && api.v2.pitchRoi.load;
  if (typeof load !== 'function') return { unread: true, funnel: null, costs: null, curators: [] };
  try {
    const raw = await load(accountId);
    if (!raw || typeof raw !== 'object' || !raw.funnel) {
      return { unread: true, funnel: null, costs: null, curators: [] };
    }
    return {
      unread: false,
      funnel: raw.funnel,
      costs: raw.costs || null,
      curators: Array.isArray(raw.curators) ? raw.curators : [],
      curatorTotals: raw.curatorTotals && typeof raw.curatorTotals === 'object' ? raw.curatorTotals : null,
    };
  } catch (_) {
    return { unread: true, funnel: null, costs: null, curators: [] };
  }
}

// ── 3 · THE DERIVATION (pure) ───────────────────────────────────────────────

/**
 * pitchingVM(raw, params) →
 * ```
 * {
 *   unread, view, viewLabel,
 *   submitted, resolved, accepted, rejected, acceptRatePct,
 *   creditsSpent, creditsRefunded, costPerAcceptance,
 *   concentration: { top: [{name,accepted,share}], othersAccepted, othersShare, totalAccepted,
 *                    curatorCount, otherCurators, unnamedAccepted, uncountedAccepted,
 *                    listedCurators, allCurators } | null,
 *     2026-09-24 optimize-16 (#31): shares are of EVERY acceptance
 *     (`totalAccepted` = the funnel's accepted count). The read model now
 *     ranks curators by acceptances before its 25-row cut and returns
 *     `curatorTotals` for the whole set, so "other curators" includes the
 *     curators beyond the list (counted, not named) and `unnamedAccepted` is
 *     acceptances with no curator recorded. `uncountedAccepted` is only
 *     non-zero against an older read without `curatorTotals`.
 * }
 * ```
 */
export function pitchingVM(raw, params) {
  const p = (params && params.pitching) || defaultParams().pitching;
  const view = PITCHING_VIEWS.indexOf(String(p.view)) >= 0 ? String(p.view) : PITCHING_VIEWS[0];
  const viewLabel = paramLabel('pitching', 'view', view) || VIEW_LABELS[view] || view;
  const base = {
    unread: !!(raw && raw.unread), view, viewLabel,
    submitted: 0, resolved: 0, accepted: 0, rejected: 0, acceptRatePct: null,
    creditsSpent: null, creditsRefunded: null, costPerAcceptance: null,
    concentration: null,
  };
  if (!raw || raw.unread || !raw.funnel) return base;
  base.submitted = Number(raw.funnel.submitted) || 0;
  base.accepted = Number(raw.funnel.accepted) || 0;
  base.rejected = Number(raw.funnel.rejected) || 0;
  base.resolved = base.accepted + base.rejected;
  base.acceptRatePct = raw.funnel.acceptRatePct == null ? null : Number(raw.funnel.acceptRatePct);
  if (raw.costs) {
    base.creditsSpent = raw.costs.creditsSpent == null ? null : Number(raw.costs.creditsSpent);
    base.creditsRefunded = raw.costs.creditsRefunded == null ? null : Number(raw.costs.creditsRefunded);
    base.costPerAcceptance = raw.costs.costPerAcceptance == null ? null : Number(raw.costs.costPerAcceptance);
  }
  const curators = Array.isArray(raw.curators) ? raw.curators : [];
  const totals = raw.curatorTotals && typeof raw.curatorTotals === 'object' ? raw.curatorTotals : null;
  const listedAccepted = curators.reduce((n, c) => n + (Number(c.accepted) || 0), 0);
  const ranked = curators.filter((c) => (Number(c.accepted) || 0) > 0)
    .slice().sort((a, b) => (Number(b.accepted) || 0) - (Number(a.accepted) || 0));
  // Every acceptance with a named curator — the whole set when the read
  // states it, else only what the list carried (older read shape).
  const namedAccepted = totals ? (Number(totals.accepted) || 0) : listedAccepted;
  const acceptingCurators = totals ? (Number(totals.acceptingCurators) || 0) : ranked.length;
  const unnamedAccepted = totals ? (Number(totals.unnamedAccepted) || 0) : 0;
  // The denominator: every acceptance on record. Against an older read the
  // remainder the list never carried is counted, not distributed (AB2-5).
  const uncountedAccepted = totals ? 0 : Math.max(0, base.accepted - listedAccepted);
  const totalAccepted = totals ? base.accepted : listedAccepted;
  if (namedAccepted > 0 && totalAccepted > 0) {
    const pct = (n) => Math.round((n / totalAccepted) * 1000) / 10;
    const top = ranked.slice(0, TOP_CURATORS).map((c) => ({
      name: c.name,
      accepted: Number(c.accepted) || 0,
      share: pct(Number(c.accepted) || 0),
    }));
    const topAccepted = top.reduce((n, c) => n + c.accepted, 0);
    const othersAccepted = Math.max(0, namedAccepted - topAccepted);
    base.concentration = {
      top,
      othersAccepted,
      othersShare: pct(othersAccepted),
      totalAccepted,
      curatorCount: acceptingCurators,
      otherCurators: Math.max(0, acceptingCurators - top.length),
      unnamedAccepted,
      unnamedShare: pct(unnamedAccepted),
      uncountedAccepted,
      listedCurators: totals ? (Number(totals.shown) || curators.length) : curators.length,
      allCurators: totals ? (Number(totals.curators) || 0) : curators.length,
    };
  }
  return base;
}

// ── 4 · THE ANSWER (pure) ───────────────────────────────────────────────────

export function pitchingAnswer(raw, params) {
  const v = pitchingVM(raw, params);
  if (v.unread) {
    return unanswerable('Pitching results could not be read.',
      'This is an unreadable read, not an empty one — no figure is stated rather than one that '
      + 'might be missing submissions in a way this screen cannot see.');
  }
  if (!v.submitted) {
    return unanswerable('No pitch has been submitted for this artist yet.',
      'There is nothing to score payoff or concentration against.');
  }
  if (v.view === 'concentration') {
    if (!v.concentration) {
      return unanswerable('No pitch has been accepted yet, so there is nothing to concentrate.',
        `${formatFullNumber(v.submitted)} pitch${v.submitted === 1 ? ' has' : 'es have'} been `
        + 'submitted, and none has an outcome of accepted.');
    }
    const c = v.concentration;
    const topNames = c.top.map((t) => t.name).join(', ');
    const topShare = c.top.reduce((n, t) => n + t.share, 0).toFixed(1);
    return value({
      sentence: `${c.top.length === 1 ? topNames : 'The top ' + c.top.length + ' curators'} account for `
        + `${topShare}% of `
        + (c.uncountedAccepted > 0 ? 'the accepted placements this read names' : 'accepted placements'),
      val: c.top.reduce((n, t) => n + t.accepted, 0),
      signed: false,
      unit: `accepted placements · of ${formatFullNumber(c.totalAccepted)} across `
        + `${formatFullNumber(c.curatorCount)} named curator${c.curatorCount === 1 ? '' : 's'}`,
      asOf: null,
      series: [],
      prov: `Ranked by accepted pitches per curator, across all ${formatFullNumber(c.allCurators)} curator`
        + `${c.allCurators === 1 ? '' : 's'} with a decision. `
        + (c.allCurators > c.listedCurators
          ? `The read lists the top ${formatFullNumber(c.listedCurators)}; the rest are counted in `
            + '“other curators”, not dropped. '
          : '')
        + (c.unnamedAccepted > 0
          ? `${formatFullNumber(c.unnamedAccepted)} acceptance${c.unnamedAccepted === 1 ? ' has' : 's have'} `
            + 'no curator recorded and '
            + `${c.unnamedAccepted === 1 ? 'is' : 'are'} shown on its own. `
          : '')
        + (c.uncountedAccepted > 0
          ? `Every share here is a share of the ${formatFullNumber(c.totalAccepted)} acceptance`
            + `${c.totalAccepted === 1 ? '' : 's'} the curator read returned, not of all `
            + `${formatFullNumber(v.accepted)}: ${formatFullNumber(c.uncountedAccepted)} acceptance`
            + `${c.uncountedAccepted === 1 ? ' sits' : 's sit'} with curators beyond the read’s own `
            + 'list cap and are counted, not distributed. '
          : '')
        + 'Artist-level — pitching has no persona scope.',
    });
  }
  // roi
  if (!v.resolved) {
    return unanswerable('No pitch has resolved yet, so payoff cannot be scored.',
      `${formatFullNumber(v.submitted)} pitch${v.submitted === 1 ? ' is' : 'es are'} submitted and `
      + 'still pending, so there is no accepted-or-rejected outcome to score against.');
  }
  const costLine = v.costPerAcceptance == null
    ? (v.accepted > 0 ? 'no cost figure is available for this run' : 'no acceptance to divide a cost by')
    : `${v.costPerAcceptance} credit${v.costPerAcceptance === 1 ? '' : 's'} per acceptance`;
  return value({
    sentence: `Pitching converted ${v.acceptRatePct == null ? 'an unmeasured share' : v.acceptRatePct + '%'} `
      + `of ${formatFullNumber(v.resolved)} resolved pitch${v.resolved === 1 ? '' : 'es'}`,
    val: v.acceptRatePct,
    signed: false,
    unit: `accept rate · ${formatFullNumber(v.accepted)} accepted of ${formatFullNumber(v.resolved)} resolved`,
    asOf: null,
    series: [],
    prov: `${formatFullNumber(v.submitted)} submitted, ${formatFullNumber(v.resolved)} resolved `
      + `(${formatFullNumber(v.submitted - v.resolved)} still pending). Cost: ${costLine}`
      + `${v.creditsRefunded ? `, ${v.creditsRefunded} credit${v.creditsRefunded === 1 ? '' : 's'} refunded` : ''}. `
      + 'A platform that never charges credits reports none, never a fabricated 0.',
  });
}

// ── 5 · THE RENDER ──────────────────────────────────────────────────────────

function roiPanel(v) {
  return '<section class="xf-panel" aria-label="Pitching funnel">'
    + '<div class="xf-lift-facts">'
    + '<div class="xf-lift-fact"><span class="xf-lift-k">submitted</span>'
    + '<span class="xf-lift-v">' + escapeHtml(String(v.submitted)) + '</span></div>'
    + '<div class="xf-lift-fact"><span class="xf-lift-k">accepted</span>'
    + '<span class="xf-lift-v">' + escapeHtml(String(v.accepted)) + '</span></div>'
    + '<div class="xf-lift-fact"><span class="xf-lift-k">rejected</span>'
    + '<span class="xf-lift-v">' + escapeHtml(String(v.rejected)) + '</span></div>'
    + '<div class="xf-lift-fact"><span class="xf-lift-k">credits spent</span>'
    + '<span class="xf-lift-v">' + escapeHtml(v.creditsSpent == null ? 'not tracked' : String(v.creditsSpent))
    + famWhy(pitchingPopKey('nullcredits'), 'Why some costs read as blank') + '</span></div>'
    + '</div></section>';
}

function concentrationPanel(v) {
  if (!v.concentration) return '';
  const c = v.concentration;
  const data = c.top.map((t) => ({ label: t.name, value: t.accepted, valueLabel: `${t.accepted} (${t.share}%)` }));
  if (c.othersAccepted > 0) {
    data.push({ label: `${c.otherCurators} other curator${c.otherCurators === 1 ? '' : 's'}`, value: c.othersAccepted, valueLabel: `${c.othersAccepted} (${c.othersShare}%)` });
  }
  // Acceptances with no curator recorded: their own bar, never folded into a
  // curator they may not belong to.
  if (c.unnamedAccepted > 0) {
    data.push({ label: 'no curator recorded', value: c.unnamedAccepted, valueLabel: `${c.unnamedAccepted} (${c.unnamedShare}%)` });
  }
  return '<section class="xf-panel" aria-label="Placement concentration">'
    + hBarChart({ data, width: 420, ariaLabel: 'Accepted placements by curator' })
    // AB2-5: the truncated remainder, counted on the canvas as well as in the
    // rail. Never folded into "other curators" — those are curators the read
    // DID return; these are acceptances whose curator never arrived.
    + (c.uncountedAccepted > 0
      ? '<p class="xf-excl">' + escapeHtml(String(c.uncountedAccepted))
        + (c.uncountedAccepted === 1 ? ' accepted placement is' : ' accepted placements are')
        + ' not in this breakdown — the curator read returns a capped list, and '
        + (c.uncountedAccepted === 1 ? 'this acceptance sits' : 'these acceptances sit')
        + ' with curators beyond it. Every share above is a share of the '
        + escapeHtml(String(c.totalAccepted)) + ' named here.</p>'
      : '')
    + '</section>';
}

export function renderPitchingBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.pitching : undefined;
  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'Pitching results have not been read for this screen yet.',
      'Nothing is drawn until the pitch-ROI read lands.',
    ));
  }
  const v = pitchingVM(raw, params);
  const ans = pitchingAnswer(raw, params);
  if (ans.kind === 'unanswerable') {
    return renderAnswerRegister(ans);
  }
  if (v.view === 'concentration') return renderAnswerRegister(ans) + concentrationPanel(v);
  return renderAnswerRegister(ans) + roiPanel(v);
}

registerFamilyBody('pitching', renderPitchingBody);
