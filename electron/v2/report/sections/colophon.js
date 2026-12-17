'use strict';

// SECTION: Appendix · About these numbers — THE MANDATORY PROVENANCE COLOPHON.
//
// This is the only section with a different signature: it takes the sections
// that were already composed, because it is ABOUT them. It gathers every
// section's honesty payload into one page — sources with capture dates and
// tiers, stale flags, counted limits, labelled orientation totals, methods — and
// adds the artist-level source mix (loadSources, the Sources screen's read).
//
// IT CANNOT BE OMITTED. compose.js appends it unconditionally, after ordering,
// and there is no parameter, catalog flag or composition field that removes it
// (a test pins this). E-8's reason: a report is the one surface the app cannot
// re-run. Every other section can be argued out of a document; the page that
// says where the numbers came from cannot, or the document stops being
// checkable by the person holding it.
//
// IT NEVER RESTATES A FIGURE. The colophon carries sources, dates, tiers, limits
// and methods — never a number from a section above it. A restated figure is a
// second copy that can disagree with the first.
//
// DE-DUPLICATION IS BY IDENTITY, NOT BY SIMILARITY: two sources merge only when
// their label, tier and captured-at all match. Two captures of the same platform
// on different days are two entries, because collapsing them would print one
// as-of date over data that has two.

const { okSection, block } = require('../section');
const { makeHonesty, scopeLine } = require('../honesty');

function _key(s) { return `${s.label}\u0000${s.tier}\u0000${s.capturedAt || ''}`; }

/**
 * serializeColophon(entry, ctx, sections) — `sections` is every section already
 * composed for this document, in print order, INCLUDING empty and unavailable
 * ones (their honesty is still honesty: an unavailable section's scope and
 * reason belong on the evidence page).
 */
function serializeColophon(entry, ctx, sections = []) {
  const { loadSources } = require('../../read-models/sources-read-model');

  const sourceMap = new Map();
  const stale = [];
  const limits = [];
  const orientationTotals = [];
  const methods = [];
  const scopes = [];
  const unavailable = [];
  let latestAsOf = null;

  for (const s of (Array.isArray(sections) ? sections : [])) {
    if (!s || !s.honesty) continue;
    const h = s.honesty;
    for (const src of h.sources) {
      const k = _key(src);
      if (!sourceMap.has(k)) sourceMap.set(k, src);
    }
    for (const f of h.stale) stale.push({ ...f, section: s.label });
    for (const l of h.limits) limits.push({ ...l, section: s.label });
    for (const o of h.orientationTotals) orientationTotals.push({ ...o, section: s.label });
    for (const m of h.methods) if (methods.indexOf(m) < 0) methods.push(m);
    if (h.scope && scopes.indexOf(h.scope) < 0) scopes.push(h.scope);
    if (h.asOf && (latestAsOf == null || h.asOf > latestAsOf)) latestAsOf = h.asOf;
    if (s.status === 'unavailable' || s.status === 'empty') {
      unavailable.push({ section: s.label, status: s.status, why: (s.reason && s.reason.why) || '' });
    }
  }

  // 2026-09-25 optimize-16 w0-4: THE COLOPHON'S AS-OF IS A CAPTURE DATE. It is
  // the latest date any section read, compared day to day, and it may never run
  // past the artist's newest capture (ctx.captureClock, from ../capture-clock):
  // a section that reports an import instant or a build stamp later than the
  // newest capture row is not evidence that captures run that far.
  if (latestAsOf) latestAsOf = String(latestAsOf).slice(0, 10);
  if (latestAsOf && ctx && ctx.captureClock && latestAsOf > ctx.captureClock) latestAsOf = ctx.captureClock;

  const mix = loadSources(ctx.accountId) || {};
  const mixPlatforms = Array.isArray(mix.platforms) ? mix.platforms : [];

  const sources = Array.from(sourceMap.values());

  const honesty = makeHonesty({
    asOf: latestAsOf,
    scope: scopeLine(ctx),
    sources,
    stale,
    limits,
    orientationTotals,
    methods,
  });

  return okSection(entry, ctx, {
    headline: { sentence: 'About these numbers.', figure: null },
    blocks: [
      block({
        kind: 'colophon-sources',
        title: 'Sources',
        caption: 'Every capture behind this document, with its date and how exact it is.',
        provenance: '',
        data: { sources, sourceMix: mixPlatforms, scopes },
      }),
      block({
        kind: 'colophon-methods',
        title: 'Methods & limits',
        caption: 'How the figures above were derived, and what was left out of them.',
        provenance: '',
        data: { methods, limits, stale, orientationTotals, unavailable },
      }),
    ],
    entities: { platformKeys: mixPlatforms.map((p) => p && p.platformKey).filter(Boolean) },
    honesty,
  });
}

module.exports = { serializeColophon };
