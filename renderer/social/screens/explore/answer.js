// screens/explore/answer.js — THE ONE HEADLINE-ANSWER DERIVATION.
//
// A saved investigation stores a QUESTION. This module is the function that
// turns that question back into an ANSWER, and it is deliberately the only one:
// Explore's own rail and Today's Explore-pin card both call it, so a pinned card
// can never print a number the Explore canvas would disagree with.
//
// ── THE CONTRACT SENTENCE THE WHOLE FEATURE RESTS ON ────────────────────────
//
//   "The answer is RE-RUN, never stored."
//
// Nothing here reads a persisted figure and nothing here writes one. The inputs
// are (family, the family's freshly-read payload, the saved chip values) and
// NOTHING ELSE — no wall clock, no module state, no `window.api`, no DOM. That
// purity is the reproduce-fidelity guarantee in executable form: the same chips
// over the same captures return the same answer, so an answer that changed means
// THE CAPTURES CHANGED and nothing else. It is also what makes this testable
// without an Electron process.
//
// THE SCOPE INPUTS ARE NOT VISIBLE HERE, AND THAT IS THE POINT. Persona scope
// and the muted-platform set do not enter this function — they enter the READ
// that produced `raw`. That is why the saved record persists them as columns
// (migration 047) and why the caller must apply them before fetching the
// payload: an answer re-run under a different persona is a different answer to a
// question that looks identical on the page. The old app's saved-views defect
// was exactly this, one layer up.
//
// THE SHAPE, which screens/today/widgets/explore-pin.js's header documents as
// its required contract:
//   kind      'value' | 'unanswerable'
//   sentence  the ANSWER SENTENCE (the pin card's title; B13 exception)
//   why       when 'unanswerable', the reason — always present, never a shrug
//   val       the figure, when kind is 'value'
//   signed    whether a positive value prints its plus
//   unit      the unit line under the figure
//   asOf      the ISO capture date the answer rests on, or null when the
//             derivation carries none (the card then falls back to the dataset
//             clock rather than inventing a date)
//   series    `[[iso, n], …]` — the captures in the window, listed in the ⓘ
//   prov      the provenance sentence

// S9 · U3 (E-2, one-answer register). Each family now OWNS its derivation and
// this module aggregates them. Nothing moved conceptually — there is still one
// derivation per family and one place a sentence is composed — but the edge now
// points families → answer.js only, which is what lets a family body paint its
// own answer sentence as the canvas headline without closing an import cycle
// (see answer-shape.js's header for the full reasoning).
import { growthAnswer } from './families/growth.js';
import { outliersAnswer } from './families/outliers.js';
import { crossplatAnswer } from './families/crossplat.js';
import { timingAnswer } from './families/timing.js';
import { geoAnswer } from './families/geo.js';
import { liftAnswer } from './families/lift.js';
import { surgesAnswer } from './families/surges.js';
import { trajectoriesAnswer } from './families/trajectories.js';
import { pitchingAnswer } from './families/pitching.js';
import { launchAnswer } from './families/launch.js'; // U15
import {
  DEFAULT_SEGMENT, defaultParams, familyById, isFamily, isSegment, paramLabel,
  RETIRED_FAMILY_REDIRECTS,
} from './families.js';
import { unanswerable } from './answer-shape.js';

/**
 * `params` is the FULL per-family params map (the shape state.exploreParams
 * holds). A saved record stores only its own family's slice, so this merges that
 * slice onto the defaults before handing it to a family VM — which is the same
 * thing the live screen does, so a saved question and a hand-typed one take
 * identical paths.
 */
export function paramsForFamily(family, saved) {
  const base = defaultParams();
  if (!base[family]) return base;
  const slice = (saved && typeof saved === 'object' && !Array.isArray(saved)) ? saved : {};
  // Only keys the family actually declares survive: a stored key the grammar has
  // since dropped must not reach a VM that would not know what to do with it.
  const merged = { ...base[family] };
  for (const k of Object.keys(merged)) {
    if (Object.prototype.hasOwnProperty.call(slice, k)) merged[k] = slice[k];
  }
  base[family] = merged;
  return base;
}

// ── the roster's derivations, one per family ────────────────────────────────
//
// Adding a family means adding ONE line here and ONE `families.js` registry
// entry — see families/lift.js's header for the whole recipe.
const DERIVATIONS = {
  growth: growthAnswer,
  outliers: outliersAnswer,
  crossplat: crossplatAnswer,
  timing: timingAnswer,
  geo: geoAnswer,
  lift: liftAnswer,
  surges: surgesAnswer,
  trajectories: trajectoriesAnswer,
  pitching: pitchingAnswer,
  launch: launchAnswer, // U15
};

/**
 * investigationAnswer(family, raw, savedParams) → the answer shape above.
 *
 * `raw` is the family's freshly-read payload (whatever its own
 * load<Family>FamilyVM resolved). `savedParams` is the saved record's own
 * per-family chip slice.
 *
 * A family id the grammar no longer knows returns an 'unanswerable' that says
 * so — never a silent fallback to another family, which would answer a question
 * nobody asked.
 */
export function investigationAnswer(family, raw, savedParams) {
  const fam = familyById(family);
  const fn = DERIVATIONS[family];
  // 2026-09-24 optimize-16 (U17) — a CUT family (milestones) states why it is
  // gone and where the question lives now, rather than the generic sentence.
  const cut = RETIRED_FAMILY_REDIRECTS[family];
  if (!fam && cut) {
    return unanswerable('This saved question was retired.', cut.why);
  }
  if (!fam || !fn) {
    return unanswerable('This question is not one this build can ask.',
      `“${family}” is not a question family in this build. The saved record is kept so it can be `
      + 'renamed or removed, but nothing is re-run for it.');
  }
  return fn(raw, paramsForFamily(family, savedParams));
}

/**
 * chipSentence(family, savedParams, { songs }) → "90 days · streams gained".
 *
 * The chip set a question was asked with, in the grammar's OWN display words —
 * derived from the registry rather than from the stored raw values, so a chip
 * whose label changes reads correctly on an old record. A dimension whose value
 * has no label resolves to a stated gap, never to a raw registry key dressed up
 * as a word.
 */
export function chipSentence(family, savedParams, { songs = [], releases = [] } = {}) {
  const fam = familyById(family);
  if (!fam) return '';
  const merged = paramsForFamily(family, savedParams)[family] || {};
  const parts = [];
  for (const part of fam.tpl) {
    if (typeof part === 'string') continue;
    const label = paramLabel(family, part.p, merged[part.p], { songs, releases });
    parts.push(label === null ? `${part.p} not selectable` : label);
  }
  return parts.join(' · ');
}

/**
 * questionSentence(family, savedParams, { songs }) → the question as plain text.
 * The same template question-bar.js renders as chips, flattened — used where a
 * record's own stored sentence is missing (an older row, or one saved before a
 * chip label changed).
 */
export function questionSentence(family, savedParams, { songs = [], releases = [] } = {}) {
  const fam = familyById(family);
  if (!fam) return '';
  const merged = paramsForFamily(family, savedParams)[family] || {};
  return fam.tpl.map((part) => {
    if (typeof part === 'string') return part;
    const label = paramLabel(family, part.p, merged[part.p], { songs, releases });
    return label === null ? '—' : label;
  }).join('');
}

/**
 * investigationSeed(rec) → the ctx keys that reproduce this saved question.
 *
 * PURE (no ctx, no DOM, no IPC) so the two call sites cannot drift: screens/explore/handlers.js's
 * own apply spreads it onto ctx, and Today's pin hands it to drillTo() as
 * its navigation seed. One definition of "what reproducing a question means".
 *
 * Returns null for a family this build no longer has — the caller says so
 * rather than landing on some other family's canvas.
 */
export function investigationSeed(rec) {
  if (!rec) return null;
  // 2026-09-24 optimize-16 (U17) — a record naming a CUT family reopens on the
  // family it was folded into, with DEFAULT chips (the old chips belonged to a
  // different question). The caller states the redirect (`redirectedFrom`).
  const cut = RETIRED_FAMILY_REDIRECTS[rec.family];
  const family = cut && isFamily(cut.to) ? cut.to : rec.family;
  if (!isFamily(family)) return null;
  const params = defaultParams();
  const base = params[family] || {};
  const merged = { ...base };
  const saved = (!cut && rec.params && typeof rec.params === 'object') ? rec.params : {};
  // Only keys the grammar still declares are applied — a stored key the registry
  // has since dropped must not reach a chip that does not exist.
  for (const k of Object.keys(base)) {
    if (Object.prototype.hasOwnProperty.call(saved, k)) merged[k] = saved[k];
  }
  return {
    exploreSeg: isSegment(rec.segment) ? rec.segment : DEFAULT_SEGMENT,
    exploreFamily: family,
    exploreParams: { ...params, [family]: merged },
    // U17 — a saved question opens as an ANSWER, never on the Ask landing.
    // `family` is Ask's own record of the family it last showed (handlers.js's
    // ensureAskState compares it with exploreFamily to spot external writers).
    exploreAsk: {
      view: 'answer', family, text: '', interp: null, focus: null,
      sel: { kind: null, ids: [], labels: {} },
      redirectedFrom: cut ? rec.family : null,
    },
    exploreHiddenPlatforms: Array.isArray(rec.hiddenPlatforms) ? rec.hiddenPlatforms.slice() : [],
    // A record whose persona has been deleted is answered at ARTIST scope, and
    // the caller states that in a toast — never silently, which would answer a
    // different question under the saved name.
    selectedPersonaId: rec.personaMissing ? null : (rec.personaId || null),
    exploreMenuOpen: false,
    exploreChipParam: null,
  };
}

export { unanswerable as _unanswerable } from './answer-shape.js';
