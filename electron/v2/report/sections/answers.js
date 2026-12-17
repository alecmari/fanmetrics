'use strict';

// SECTION: Investigations · Question answers (multi-pick).
//
// THE ONE SECTION WHOSE ANSWER IS NOT COMPUTED IN MAIN. The question grammar and
// its five family derivations live in the renderer (screens/explore/families.js
// + answer.js), and E-9 says a second door is a second RENDER of the same read,
// never a second derivation. Re-implementing a family derivation here so the
// backend could print a figure would fork the number: two implementations of
// "which releases grew the most" drift, and the report is the surface where a
// drifted number cannot be corrected.
//
// So this serializer ships the QUESTIONS — family, chips, and the scope each was
// saved under (047's whole point) — each marked `rerunRequired: true`. The
// document renderer re-runs them through the same answer.js the canvas uses and
// fills in the sentence, figure and chart at export time. That is the same
// contract 047 already prints Today's pinned answers under, and it is why no
// stored figure appears anywhere in this path.
//
// PERSONA SCOPE TRAVELS WITH EACH QUESTION, and it OVERRIDES the composer-global
// scope for this section only (§2.5's one deliberate exception). A saved question
// asked under one persona must re-run under that persona, and print that scope
// line — widening it to the composer's scope would answer a different question
// than the one the analyst saved. `personaMissing` is passed through untouched:
// a question whose persona was deleted prints as scope-removed, never silently
// re-scoped to the whole artist.

const { okSection, emptySection, block } = require('../section');
const { makeHonesty, scopeLine, limit, windowLimit } = require('../honesty');

const MAX_ANSWERS = 12;

function serializeAnswers(entry, ctx) {
  const { loadSavedInvestigations } = require('../../read-models/saved-investigations-read-model');

  const vm = loadSavedInvestigations(ctx.accountId) || {};
  const all = Array.isArray(vm.investigations) ? vm.investigations : [];

  const wanted = Array.isArray(ctx.params && ctx.params.investigationIds)
    ? ctx.params.investigationIds.filter((id) => typeof id === 'string' && id) : [];
  const chosen = wanted.length
    ? wanted.map((id) => all.find((i) => i.id === id)).filter(Boolean)
    : all;

  const honesty = {
    // w0-4: nothing here is a figure until the renderer re-runs each answer, so
    // this section reads no capture and claims no as-of (it used to print the
    // read's build stamp, which is the wall clock).
    asOf: null,
    scope: scopeLine(ctx),
    sources: [],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Each answer is re-run against the current captures when the report is made. No answer is stored, so no printed figure can be older than the report itself.',
      'Every question prints the scope it was asked under, which may differ from the report’s scope.',
    ],
  };

  // NOT WINDOW-CAPABLE, AND DELIBERATELY SO — the same exception §2.5 already
  // grants this section for persona. A saved question carries the window it was
  // ASKED under in its own chips; re-running it under the report's period would
  // answer a different question from the one the analyst saved, and print that
  // different answer under the saved question's name.
  const noWindow = windowLimit(ctx,
    'Each question is re-run under the window it was saved with, so the report’s period does not narrow these answers.');
  if (noWindow) honesty.limits.push(noWindow);

  if (!vm.generatedAt) {
    return emptySection(entry, ctx,
      'This artist’s saved questions could not be read, so no answers can be printed.',
      { ...honesty, asOf: null });
  }
  if (!chosen.length) {
    return emptySection(entry, ctx,
      wanted.length
        ? 'The questions chosen for this section are no longer saved, so there is nothing to answer.'
        : 'No questions have been saved for this artist yet.',
      honesty);
  }

  const capped = chosen.slice(0, MAX_ANSWERS);
  if (capped.length < chosen.length) {
    honesty.limits.push(limit('questions', capped.length, chosen.length,
      'A report prints a bounded number of answers; the rest stay in the app.'));
  }

  const missingScope = capped.filter((q) => q.personaMissing);
  for (const q of missingScope) {
    honesty.stale.push({
      what: `“${q.name}”`,
      why: `The persona this question was asked under (${q.personaName || 'a persona'}) no longer exists, so its answer cannot be re-run under the scope it was saved with.`,
    });
  }

  const blocks = capped.map((q) => block({
    kind: 'answer',
    title: q.name,
    caption: q.question || '',
    // The scope line is per-question here, not the composer's — see the header.
    provenance: q.personaMissing
      ? 'Scope removed: the persona this question was asked under no longer exists.'
      : (q.personaName ? `Asked for ${q.personaName}.` : 'Asked for the whole artist.'),
    data: {
      investigationId: q.id,
      family: q.family,
      params: q.params,
      segment: q.segment,
      personaId: q.personaId,
      personaName: q.personaName,
      personaMissing: q.personaMissing,
      hiddenPlatforms: q.hiddenPlatforms,
      // THE CONTRACT WITH THE DOCUMENT RENDERER: it must re-run this question
      // through answer.js and fill in sentence/figure/chart before printing. A
      // renderer that prints this block without re-running it prints a question
      // with no answer, which is a visible failure rather than a silent one —
      // deliberately, so it can never degrade into a stale stored figure.
      rerunRequired: true,
    },
  }));

  return okSection(entry, ctx, {
    headline: {
      sentence: capped.length === 1
        ? 'One saved question is answered below, re-run against the latest captures.'
        : `${capped.length} saved questions are answered below, re-run against the latest captures.`,
      figure: capped.length,
      unit: 'saved questions',
      basis: 'count',
    },
    blocks,
    // Saved questions are not ABOUT a shared entity id — a family plus chips is
    // not a release or a place — so this section contributes no bridge subject.
    // Silence over filler (§2.5b).
    entities: {},
    honesty: makeHonesty(honesty),
  });
}

module.exports = { serializeAnswers };
