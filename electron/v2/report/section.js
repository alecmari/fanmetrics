'use strict';

// THE SECTION VM SHAPE — what every serializer in ./sections/*.js returns and
// what the print renderer (U10) consumes. One builder per state so no serializer
// can invent a fourth state or forget the honesty payload.
//
// THREE STATES, and they are different facts:
//   'ok'          — the read ran and there is something honest to print.
//   'empty'       — the read RAN and found nothing for this scope. A real
//                   answer ("no pitching activity in this window"), printed at
//                   full dignity with its reason (E-7).
//   'unavailable' — the section could NOT be composed: no capture supports it,
//                   or the surface it mirrors does not exist in this build. Also
//                   a real answer, never a placeholder, never fabricated rows.
// The distinction is load-bearing for §2.5's live catalog claim: a DISABLED
// catalog row states an 'empty'/'unavailable' reason, and a catalog that cannot
// tell the two apart would print "no data" over a capability gap.
//
// BLOCKS ARE ATOMIC (§2.5b). A chart, its caption and its provenance line are
// ONE block, never three siblings the paginator may split. That is why
// `blocks[].caption` and `blocks[].provenance` are fields of the block rather
// than separate entries in the array — the data shape enforces the layout law.
//
// ENTITIES ARE THE BRIDGE SUBSTRATE. `entities` carries the genuinely shared
// ids this section is ABOUT (release ids, platform keys, place ids, post ids).
// compose.js derives a bridge line between two adjacent sections ONLY from an
// intersection of these bags — never from titles, labels or prose — because a
// bridge asserted from a coincidental string match is a claim the document
// cannot back.

const { makeHonesty } = require('./honesty');

function _entities(input = {}) {
  const norm = (v) => (Array.isArray(v) ? v.filter((x) => x != null).map(String) : []);
  return {
    releaseIds: norm(input.releaseIds),
    platformKeys: norm(input.platformKeys),
    placeIds: norm(input.placeIds),
    postIds: norm(input.postIds),
  };
}

/**
 * A block the print renderer draws. `kind` names the treatment; `data` is the
 * read model's own shape, passed through unaltered (E-9: this composer adds no
 * derivations, only doors).
 */
function block({ kind, title = '', caption = '', provenance = '', data = null }) {
  return { kind, title, caption, provenance, data };
}

function _base(entry, ctx, extra) {
  return {
    sectionId: entry.id,
    group: entry.group,
    arc: entry.arc,
    label: entry.label,
    unit: entry.unit,
    mandatory: !!entry.mandatory,
    params: (ctx && ctx.params && typeof ctx.params === 'object') ? ctx.params : {},
    headline: null,
    blocks: [],
    entities: _entities(),
    reason: null,
    // Filled by compose.js once neighbours are known. Declared here so every
    // section has the key whether or not a bridge was derived.
    bridgeBefore: null,
    ...extra,
  };
}

// ── THE HEADLINE CONTRACT (2026-09-25 optimize-16 w0-4) ──────────────────────
//
// OWNER DEFECT (ask-reports-cover-lifetime-figure, data-truth-report-glance-
// unlabelled): the cover of a "last 90 days" report printed "Totals & trends
// 303,422" — Spotify's ALL-TIME catalog streams — beside "Catalog momentum
// 20,703" (streams gained in the period) and "Top posts 8" (a post count), all
// as bare numbers. A headline was `{ sentence, figure }`, so nothing downstream
// could tell a lifetime total from a period change.
//
// Every headline now says what its figure IS:
//   figure    the number, or null (absent is never 0)
//   unit      plural noun the figure counts ('streams', 'followers', 'posts',
//             'percent', 'connections' …), or null when there is no figure
//   basis     'period'   — measured inside the report's period (a change, or a
//                          count of things that happened in it)
//             'lifetime' — a running total with no period of its own
//             'latest'   — one capture's reading (a level, not a change)
//             'count'    — a count of things, not bound to the period
//   window    { days, start, end } for 'period' (capture-anchored dates, see
//             honesty.periodWindow), { end } for 'latest', null otherwise
//   platform  the service the figure belongs to, when it belongs to one
//   sources   [{ label, through }] — the capture date of each service the
//             figure is read from, when the serializer knows it (r4 fix
//             round). compose.js falls back to the capture clock's per-service
//             dates when a serializer does not say. [] when unknown.
//   caption   owner-language label built from the four fields above
//             ("Spotify streams · all-time"), so every surface prints the same
//             words instead of re-deriving them
// A figure with no declared basis gets basis null, and the cover (compose.js)
// refuses every figure whose basis is not 'period'.
const HEADLINE_BASES = Object.freeze(['period', 'lifetime', 'latest', 'count']);

function _day(v) {
  if (v == null) return null;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function _window(basis, raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (basis === 'period') {
    const days = Number.isInteger(raw.days) && raw.days > 0 ? raw.days : null;
    if (!days) return null;
    return { days, start: _day(raw.start), end: _day(raw.end) };
  }
  if (basis === 'latest') {
    const end = _day(raw.end);
    return end ? { end } : null;
  }
  return null;
}

function _periodPhrase(days) {
  if (days === 365) return 'last 12 months';
  return `last ${days} days`;
}

/**
 * headlineCaption(headline) → the label a surface prints beside the figure.
 * '' when there is no figure. Unit words are the serializer's; the basis phrase
 * is this file's, so "all-time" and "last 90 days" are spelled one way.
 */
function headlineCaption(h) {
  if (!h || h.figure == null) return '';
  const { reportPlatformLabel } = require('./platform-labels');
  const unit = h.unit ? String(h.unit) : '';
  const noun = [h.platform ? reportPlatformLabel(h.platform) : '', unit].filter(Boolean).join(' ');
  let tail = '';
  if (h.basis === 'period') tail = h.window && h.window.days ? _periodPhrase(h.window.days) : 'this period';
  else if (h.basis === 'lifetime') tail = 'all-time';
  else if (h.basis === 'latest') tail = h.window && h.window.end ? `latest capture, ${h.window.end}` : 'latest capture';
  return [noun, tail].filter(Boolean).join(' · ');
}

/**
 * _headlineSources(raw) → [{ label, through }], one per service, newest date
 * kept, sorted by label. Accepts { platformKey | platform | label, through |
 * capturedAt }; entries without a service or a YYYY-MM-DD day are dropped
 * (an unknown date is never printed as one).
 */
function _headlineSources(raw) {
  if (!Array.isArray(raw) || !raw.length) return [];
  const { reportPlatformLabel } = require('./platform-labels');
  const byLabel = new Map();
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const key = r.platformKey || r.platform || null;
    const label = key ? reportPlatformLabel(key) : (r.label ? String(r.label) : null);
    const through = _day(r.through != null ? r.through : r.capturedAt);
    if (!label || !through) continue;
    const cur = byLabel.get(label);
    if (!cur || through > cur.through) byLabel.set(label, { label, through });
  }
  return Array.from(byLabel.values()).sort((a, b) => a.label.localeCompare(b.label));
}

/** makeHeadline(input) → the normalized headline (see the contract above). */
function makeHeadline(input) {
  if (!input) return null;
  const figure = input.figure == null ? null : input.figure;
  const basis = figure != null && HEADLINE_BASES.includes(input.basis) ? input.basis : null;
  const h = {
    sentence: String(input.sentence || ''),
    figure,
    unit: figure != null && input.unit ? String(input.unit) : null,
    basis,
    window: figure != null ? _window(basis, input.window) : null,
    platform: figure != null && input.platform ? String(input.platform) : null,
    sources: figure != null ? _headlineSources(input.sources) : [],
  };
  h.caption = headlineCaption(h);
  // 2026-09-25 optimize-16 w2b2 (u28 fix round): a figure that adds platforms
  // or accounts together carries `orientation: true` (set only when true, so
  // every other headline keeps its exact shape). The cover refuses it.
  if (figure != null && input.orientation === true) h.orientation = true;
  return h;
}

/**
 * okSection(entry, ctx, { headline, blocks, entities, honesty })
 * `headline` is the answer-register line the section opener prints: a sentence
 * and, when there is one, its figure with its unit, basis and window (see the
 * contract above) — the SAME register as the screen (E-2).
 */
function okSection(entry, ctx, { headline = null, blocks = [], entities = {}, honesty = {} } = {}) {
  return _base(entry, ctx, {
    status: 'ok',
    headline: makeHeadline(headline),
    blocks: Array.isArray(blocks) ? blocks : [],
    entities: _entities(entities),
    honesty: makeHonesty(honesty),
  });
}

/**
 * emptySection(entry, ctx, why, honesty)
 * `why` is owner language: condition → consequence, no engineering vocabulary
 * (E-7's ban carries into print).
 */
function emptySection(entry, ctx, why, honesty = {}) {
  return _base(entry, ctx, {
    status: 'empty',
    reason: { why: String(why || '') },
    honesty: makeHonesty(honesty),
  });
}

/** unavailableSection(entry, ctx, why, honesty) — see the state note above. */
function unavailableSection(entry, ctx, why, honesty = {}) {
  return _base(entry, ctx, {
    status: 'unavailable',
    reason: { why: String(why || '') },
    honesty: makeHonesty(honesty),
  });
}

/** A section is renderable when it has content; empty/unavailable are printed
 *  as their reason, but they do not satisfy the composed-never-ragged law's
 *  "this document has something to say" test. */
function isRenderable(section) {
  return !!section && section.status === 'ok';
}

module.exports = {
  block, okSection, emptySection, unavailableSection, isRenderable,
  HEADLINE_BASES, makeHeadline, headlineCaption,
};
