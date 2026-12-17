'use strict';

// ═══════════════════════════════════════════════════════════════════════════
// THE DOCUMENT COMPOSITION ENGINE — data level.
//
// composeReport(composition) turns a saved (or in-flight) COMPOSITION into the
// ordered, bridged, honesty-laden section data the print renderer consumes. It
// decides WHAT the document says and IN WHAT ORDER. It decides nothing about how
// the page looks: no CSS, no page boxes, no measurement, no pagination. Those
// are U10's, renderer-side.
//
// ───────────────────────────────────────────────────────────────────────────
// THE CONTRACT WITH THE DOCUMENT RENDERER (U10) — read this before consuming.
//
// composeReport(composition) → ReportDocument | Refusal
//
//   Refusal = {
//     ok: false,
//     refusal: { reason: 'nothing-to-compose', why: <owner language>, sections },
//   }
//     The composed-never-ragged law at the data level: a composition that yields
//     no printable section refuses, in the register of an unanswerable answer,
//     and names what it tried (`sections`, each with its own status and reason).
//     It NEVER returns a document with a cover and a colophon wrapped around
//     nothing.
//
//   ReportDocument = {
//     ok: true,
//     cover:      { artistName, orgId, personaName, personaMissing, periodLabel,
//                   windowDays, windowStart, windowEnd, datasetClock,
//                   compositionName, preset, figures, withheldFigures,
//                   sourcesThrough },
//                   // periodLabel is the reader's chosen SPAN anchored on the
//                   // artist's NEWEST CAPTURE ("last 90 days · to 2026-09-21"),
//                   // never on the wall clock; windowDays is 0 for "all
//                   // captures". datasetClock is that capture date (w0-4).
//                   // figures: up to COVER_FIGURE_CAP headlines that BELONG TO
//                   // THE REPORT PERIOD (_coverVerdict): basis 'period' with a
//                   // window equal to the report's (days, start, end); under
//                   // "all captures", lifetime figures with their "all-time"
//                   // caption only — { sectionId, label, sentence, figure,
//                   // unit, basis, window, platform, caption, sources,
//                   // sourcesBehind, sourceNote }. The renderer prints THESE,
//                   // with `caption` and `sourceNote` (the per-figure "Data
//                   // through: Spotify 2026-09-20" line, '' when every source
//                   // reaches the cover's date), and never re-derives them.
//                   // Anything else is REFUSED and listed in withheldFigures
//                   // ({ sectionId, label, basis, window, caption, reason }),
//                   // and figureNotes (plain sentences) says why, for the cover.
//                   // sourcesThrough: [{ platformKey, label, through,
//                   // behindDays }] — how far each service's captures run.
//     atAGlance:  { entries: [{ sectionId, label, sentence, figure, unit,
//                   basis, window, platform, caption, headline }] } | null,
//                   // `figure` is set only for a figure over the report's own
//                   // period (the cover's rule; none under "all captures"); `headline`
//                   // carries the full labelled headline for a surface that
//                   // prints a lifetime figure WITH its "all-time" caption.
//                   // auto-included at >= 4 printable sections, omitted below
//                   // that (§2.5b). null means "omit the page", not "empty page".
//     sections:   SectionVM[],   // CANONICAL ARC order, colophon last, always
//     colophon:   SectionVM,     // also the last entry of `sections`, by
//                                // reference — one object, two doors, so the two
//                                // can never disagree
//     stats:      { picked, printable, empty, unavailable, bridges },
//     generatedAt: ISO instant this composition ran
//   }
//
//   SectionVM (see ./section.js) = {
//     sectionId, group, arc, label, unit, mandatory, params,
//     status: 'ok' | 'empty' | 'unavailable',
//     headline: { sentence, figure, unit, basis, window, platform, caption }
//               | null,   // see section.js's HEADLINE CONTRACT
//     blocks: [{ kind, title, caption, provenance, data }],   // ATOMIC — a
//              chart, its caption and its provenance line are ONE block and may
//              never be split across a page
//     entities: { releaseIds, platformKeys, placeIds, postIds },
//     reason: { why } | null,
//     honesty: { asOf, scope, sources, stale, limits, orientationTotals, methods },
//     bridgeBefore: Bridge | null,
//   }
//
//   Bridge = { kind: 'release'|'platform'|'place'|'post', sharedIds: string[],
//              line: <factual, name-free sentence> }
//     Emitted ONLY between two adjacent printable sections that share actual
//     entity ids. `line` names no entity, because the engine holds ids and the
//     renderer holds display names; the renderer may substitute a named sentence
//     using `sharedIds`. No shared id → no bridge → no line. Silence over filler.
//
// WHAT THE RENDERER MUST DO AND THIS ENGINE WILL NOT DO FOR IT:
//   * paginate, and enforce the no-orphan rules using `unit` and block atomicity;
//   * re-run every `answers.investigations` block through answer.js — those
//     blocks carry `rerunRequired: true` and no figure, by design;
//   * print the honesty payload. Every section has one, including empty and
//     unavailable ones. Dropping it "to keep the report clean" is the exact move
//     E-8 forbids.
//
// EXPORT PATH — REUSED, NOT FORKED. There is no new export pipeline here. The
// renderer builds this document into HTML and hands it to the EXISTING
// export:save / export.copyLink channels (electron/ipc-handlers.js), which own
// the save dialog, the offscreen-PDF generation, the SpreadsheetML writer and
// the export-history ledger. This engine produces data; that machinery produces
// files.
// ═══════════════════════════════════════════════════════════════════════════

const { tryDb } = require('../db/helpers/db-safe');
const { getSection, arcIndex, catalogIndex, COLOPHON_ID, SECTIONS } = require('./catalog');
const { SERIALIZERS } = require('./sections');
const { emptySection, unavailableSection, isRenderable } = require('./section');
const { makeHonesty, scopeLine, periodLabel, periodWindow } = require('./honesty');
const { loadCaptureClock } = require('./capture-clock');
const { REPORT_PRESETS, DEFAULT_REPORT_PRESET, PICKER_PRESET_IDS } = require('./presets');

/** Most period figures the cover carries; the rest live in their sections.
 *  2026-09-25 optimize-16 w2b2 (u28): the cover is a 2×2 grid (§5.7). */
const COVER_FIGURE_CAP = 4;

const AT_A_GLANCE_MIN_SECTIONS = 4;

const REFUSAL_WHY =
  'Nothing you picked has anything to report for this artist and period, so there is no document to make. '
  + 'Widen the period, or pick a section with captures behind it.';

// A section id the catalog does not know — a composition saved by a newer build,
// opened on an older one. It prints its reason in place rather than vanishing.
function _unknownEntry(sectionId) {
  return {
    id: sectionId, arc: 'data', group: 'data',
    label: 'Unrecognised section', unit: 'half', multiPick: false, mandatory: false, reads: [],
  };
}

/**
 * Identity lookup, not a metric read. The artist and persona NAMES are what the
 * cover and every scope line print; they are columns, not derivations, so a
 * direct read is not an E-9 second door.
 */
function _identity(accountId, personaId) {
  const db = tryDb();
  if (!db) return { artistName: '', personaName: '', personaMissing: !!personaId };
  let artistName = '';
  try {
    const row = db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId);
    artistName = (row && row.name) || '';
  } catch (_) { artistName = ''; }
  if (!personaId) return { artistName, personaName: '', personaMissing: false };
  let personaName = '';
  try {
    const row = db.prepare('SELECT name FROM personas WHERE id = ? AND account_id = ?').get(personaId, accountId);
    personaName = (row && row.name) || '';
  } catch (_) { personaName = ''; }
  return { artistName, personaName, personaMissing: !personaName };
}

/**
 * _normalizeWindow(raw) → `{ days, start, end, label, preset }` with `days` a
 * non-negative integer (0 = all captures).
 *
 * Defensive only. The IPC validator already bounds these, but a composition
 * saved by an older build has no `days` at all and must not become NaN halfway
 * down a serializer — an unreadable span reads as "all captures", which is the
 * document's own honest default, never a guessed number of days.
 */
function _normalizeWindow(raw) {
  const w = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const out = { ...w };
  out.days = (Number.isInteger(w.days) && w.days > 0) ? w.days : 0;
  return out;
}

/**
 * _coverPeriod(win, datasetClock) → the cover's period sentence.
 *
 * TWO FACTS, ONE LINE: the SPAN the reader chose ("last 90 days") and the DATE
 * it runs to. The anchor is the DATASET CLOCK — the latest as-of any section
 * actually earned — never the wall clock and never a date this engine
 * fabricated, for exactly the reason the `datasetClock` field itself exists: a
 * cover dated today over captures that end last month is the report telling its
 * first lie on page one. With no clock the span prints alone rather than
 * borrowing today's date to look complete.
 */
function _coverPeriod(win, datasetClock) {
  const label = periodLabel(win);
  const anchored = (Number.isInteger(win && win.days) && win.days > 0) && datasetClock;
  return anchored ? `${label} · to ${String(datasetClock).slice(0, 10)}` : label;
}

/**
 * _coverVerdict(headline, win, coverWindow) → { ok, reason }.
 *
 * 2026-09-25 optimize-16 w0r (r4-report). THE ONE RULE for which headline
 * figures may stand under the report's name (the cover, and the bare figure on
 * the at-a-glance page). Checking the basis alone let a 7-day catalog momentum
 * (1,881, "last 7 days") onto a "last 90 days" cover, and let 7-day figures
 * onto an "all captures" cover. A figure qualifies only when:
 *   - it has a unit (the cover refuses a number that does not say what it is);
 *   - under a PERIOD report: basis 'period' AND its window is the report's
 *     window — same number of days, and the same capture-anchored start and
 *     end (a missing date on either side counts as a mismatch, never a pass);
 *   - under "all captures" (days 0): basis 'lifetime' with its "all-time"
 *     caption — a lifetime figure is the only kind that belongs to every
 *     capture, and it may stand there only labelled as such.
 * reason ∈ 'no-unit' | 'orientation' | 'basis' | 'window' | 'unlabelled'.
 */
function _coverVerdict(h, win, coverWindow) {
  if (!h || h.figure == null) return { ok: false, reason: 'basis' };
  if (!h.unit) return { ok: false, reason: 'no-unit' };
  // 2026-09-25 optimize-16 w2b2 (u28 fix round): a figure that adds platforms
  // or accounts together is an orientation total, never a cover figure (the
  // deck's standing line: "Figures from different platforms are never added
  // together"). It stays in its own section, labelled as such.
  if (h.orientation === true || /\badded together\b/i.test(String(h.unit || ''))) {
    return { ok: false, reason: 'orientation' };
  }
  const days = (win && Number.isInteger(win.days)) ? win.days : 0;
  if (!days) {
    if (h.basis !== 'lifetime') return { ok: false, reason: 'basis' };
    if (!/\ball-time\b/.test(String(h.caption || ''))) return { ok: false, reason: 'unlabelled' };
    return { ok: true, reason: null };
  }
  if (h.basis !== 'period') return { ok: false, reason: 'basis' };
  const w = h.window;
  if (!w || w.days !== days) return { ok: false, reason: 'window' };
  const cw = coverWindow || {};
  if ((w.start || null) !== (cw.start || null) || (w.end || null) !== (cw.end || null)) {
    return { ok: false, reason: 'window' };
  }
  return { ok: true, reason: null };
}

/**
 * _coverNotes(win, figures, withheld, refDay) → string[] (0–3 plain sentences).
 * States the cover's rule in owner language, only when it actually held a
 * figure back (or, under "all captures", when all-time figures are shown).
 */
function _coverNotes(win, figures, withheld, refDay) {
  const days = (win && Number.isInteger(win.days)) ? win.days : 0;
  const notes = [];
  // r4 fix round: one cover note when any figure's sources end before the
  // cover's date (each figure names its own dates on its own line).
  const { wDay } = require('../read-models/presentation/usual-words');
  const refD = refDay ? String(refDay).slice(0, 10) : null;
  const behindNote = refDay && figures.some((f) => f && (f.sourceNote
    || (f.basis === 'reading' && f.window && f.window.end && String(f.window.end).slice(0, 10) < refD)))
    ? `Some sources end before ${wDay(String(refDay).slice(0, 10), Number(String(refDay).slice(0, 4)))}; each figure above states how far its data runs.`
    : '';
  if (!days) {
    if (figures.length) notes.push('This report covers every capture, so the cover shows all-time figures only.');
    if (behindNote) notes.push(behindNote);
    return notes;
  }
  if (behindNote) notes.push(behindNote);
  if (withheld.some((w) => w.basis === 'lifetime')) {
    notes.push('All-time totals are not on this cover. They print in their own sections, labelled all-time.');
  }
  const summed = withheld.filter((w) => w.reason === 'orientation').map((w) => w.label).filter(Boolean);
  if (summed.length) {
    const names = summed.length === 1 ? summed[0] : summed.slice(0, -1).join(', ') + ' and ' + summed[summed.length - 1];
    notes.push(summed.length === 1
      ? `${names} adds different platforms together, so it is not on this cover; its section says what it adds up.`
      : `${names} add different platforms together, so they are not on this cover; each section says what it adds up.`);
  }
  const other = withheld.filter((w) => w.reason === 'window').map((w) => w.label).filter(Boolean);
  if (other.length) {
    notes.push(`${other.join(', ')} ${other.length === 1 ? 'is' : 'are'} measured over a different span from this report, so ${other.length === 1 ? 'it stays' : 'they stay'} in ${other.length === 1 ? 'its section' : 'their sections'}.`);
  }
  return notes;
}

/**
 * _figureSources(h, section, clockSources) → [{ label, through }].
 *
 * 2026-09-25 optimize-16 w0r (r4-report fix round; DESIGN §5.7 "source dates
 * that differ from the week are stated per figure"). The services a cover
 * figure is read from and how far each one's captures run. The serializer's
 * own `headline.sources` wins (e.g. catalog momentum: the leading release's
 * per-service capture dates); otherwise the capture clock's per-service dates
 * for the figure's `platform`, or else for the section's platforms.
 */
function _figureSources(h, section, clockSources) {
  if (h && Array.isArray(h.sources) && h.sources.length) return h.sources.slice();
  const clock = Array.isArray(clockSources) ? clockSources : [];
  if (!clock.length) return [];
  const { reportPlatformLabel } = require('./platform-labels');
  const keys = h && h.platform
    ? [h.platform]
    : ((section && section.entities && Array.isArray(section.entities.platformKeys)) ? section.entities.platformKeys : []);
  const labels = new Set(keys.filter(Boolean).map((k) => reportPlatformLabel(k)));
  return clock
    .filter((c) => c && labels.has(c.label) && c.through)
    .map((c) => ({ label: c.label, through: String(c.through).slice(0, 10) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * _sourceNote(sources, refDay, startDay) → { behind, note }. `behind` lists the services
 * whose captures end BEFORE the day the cover is dated to; `note` is the plain
 * per-figure line ("Data through: Spotify 2026-09-20, Apple Music 2026-09-19"),
 * or '' when every source reaches that day (or the day is unknown).
 */
function _sourceNote(sources, refDay, startDay) {
  const ref = refDay ? String(refDay).slice(0, 10) : null;
  if (!ref) return { behind: [], note: '' };
  const start = startDay ? String(startDay).slice(0, 10) : null;
  const behind = (Array.isArray(sources) ? sources : []).filter((s) => s && s.through && s.through < ref);
  if (!behind.length) return { behind: [], note: '' };
  // A service whose captures stop BEFORE the period starts contributes nothing
  // to a period figure; it is named as such rather than given a date that
  // reads as if it were inside the figure.
  const inside = start ? behind.filter((s) => s.through >= start) : behind;
  const outside = start ? behind.filter((s) => s.through < start) : [];
  // 2026-09-25 optimize-16 w2b2 (u28): dates in words ("Spotify Sep 20"),
  // never ISO in copy (§4.2 lint).
  const { wDay } = require('../read-models/presentation/usual-words');
  const ry = Number(ref.slice(0, 4));
  const parts = [];
  if (inside.length) parts.push(`Data through: ${inside.map((s) => `${s.label} ${wDay(s.through, ry)}`).join(', ')}`);
  if (outside.length) {
    parts.push(`${outside.map((s) => s.label).join(', ')} not captured in this period (last ${outside.map((s) => wDay(s.through, ry)).join(', ')})`);
  }
  return { behind, note: parts.join(' · ') };
}

/**
 * Dedupe picks by section id, keeping the FIRST occurrence. A section checked
 * twice is one section in the document — printing it twice would be the ragged
 * output §2.5b forbids, and silently merging two different param sets would
 * print a section under parameters the analyst never chose.
 */
function _dedupePicks(picks) {
  const seen = new Set();
  const out = [];
  for (const p of (Array.isArray(picks) ? picks : [])) {
    if (!p) continue;
    const sectionId = typeof p === 'string' ? p : (typeof p.sectionId === 'string' ? p.sectionId : '');
    if (!sectionId || seen.has(sectionId)) continue;
    // The colophon is appended unconditionally at the end; a pick of it is
    // redundant, never a second copy.
    if (sectionId === COLOPHON_ID) continue;
    seen.add(sectionId);
    out.push({
      sectionId,
      params: (p && p.params && typeof p.params === 'object' && !Array.isArray(p.params)) ? p.params : {},
    });
  }
  return out;
}

const _BRIDGE_KINDS = Object.freeze([
  { key: 'releaseIds', kind: 'release', one: 'A release above is detailed here as well.', many: 'Releases above are detailed here as well.' },
  { key: 'placeIds', kind: 'place', one: 'A place above appears here as well.', many: 'Places above appear here as well.' },
  { key: 'platformKeys', kind: 'platform', one: 'The same service is behind both of these.', many: 'The same services are behind both of these.' },
  { key: 'postIds', kind: 'post', one: 'A post above appears here as well.', many: 'Posts above appear here as well.' },
]);

/**
 * A bridge between two adjacent printable sections, or null.
 *
 * DERIVED FROM IDS, NEVER FROM PROSE. Titles and labels are not evidence of a
 * shared subject: two sections can both say "Autumn" and be about different
 * things. Only an id intersection is a fact the document can stand behind, and
 * when there is none the engine emits nothing rather than a connective that
 * sounds right. One bridge per pair, at the strongest available kind (a shared
 * release outranks a merely shared platform, which two unrelated sections will
 * often share by coincidence).
 */
function _bridge(prev, next) {
  if (!isRenderable(prev) || !isRenderable(next)) return null;
  for (const spec of _BRIDGE_KINDS) {
    const a = new Set(prev.entities[spec.key] || []);
    if (!a.size) continue;
    const shared = (next.entities[spec.key] || []).filter((id) => a.has(id));
    if (!shared.length) continue;
    const unique = Array.from(new Set(shared));
    return {
      kind: spec.kind,
      sharedIds: unique,
      line: unique.length === 1 ? spec.one : spec.many,
    };
  }
  return null;
}

/**
 * composeReport(composition) — see the contract at the top of this file.
 *
 * @param {object}   composition
 * @param {string}   composition.accountId
 * @param {object[]} composition.sections     [{ sectionId, params }] in PICK order
 * @param {string}   [composition.personaId]
 * @param {object}   [composition.window]     { preset, start, end, label }
 * @param {string}   [composition.name]
 * @param {string}   [composition.preset]
 */
function composeReport(composition = {}) {
  const accountId = composition.accountId;
  const personaId = composition.personaId || null;
  // THE PERIOD IS THE WINDOW SENT, NOTHING ELSE (w0-4 fix round, 2026-09-25).
  // A preset's own period (./presets, exposed as reportCatalog().presets[].
  // windowDays) is applied by the COMPOSER, which writes it into
  // `window.days` when the preset is picked. The engine does not infer it:
  // validateComposeRequest (electron/shared/validate.js) turns an absent window
  // into `{}`, and a saved composition stores `{}` for "all captures", so by
  // the time a composition reaches this function "no window" and "the reader
  // chose all captures" are the same value. Filling `{}` from the preset would
  // overrule a real choice; filling only `null` was a branch the IPC path can
  // never reach. An absent span reads as all captures, the honest default.
  const win = _normalizeWindow(composition.window);
  const identity = _identity(accountId, personaId);
  // THE CAPTURE CLOCK (w0-4): the artist's newest capture date, read once, from
  // capture rows only. Every period window in this document ends on it, and the
  // cover is dated by it. Never the wall clock.
  const clock = loadCaptureClock(accountId);

  const ctx = {
    accountId,
    personaId,
    personaName: identity.personaName,
    artistName: identity.artistName,
    window: win,
    captureClock: clock.asOf,
    captureSources: clock.sources,
    params: {},
  };

  const picks = _dedupePicks(composition.sections);

  // 1 · SERIALIZE. Each pick gets its own ctx (its params, everything else
  //     shared) so a serializer cannot see another section's parameters.
  const composed = picks.map((pick, i) => {
    const entry = getSection(pick.sectionId);
    const sectionCtx = { ...ctx, params: pick.params };
    if (!entry) {
      const fake = _unknownEntry(pick.sectionId);
      return {
        pickIndex: i,
        vm: unavailableSection(fake, sectionCtx,
          'This section is not part of this build, so it cannot be printed.',
          makeHonesty({ asOf: win.end || null, scope: scopeLine(sectionCtx) })),
        entry: fake,
      };
    }
    const serialize = SERIALIZERS[entry.id];
    let vm;
    try {
      vm = serialize(entry, sectionCtx);
    } catch (err) {
      // A read that throws is a section that could not be composed — reported in
      // the document, never swallowed and never allowed to take the whole
      // document down with it.
      vm = emptySection(entry, sectionCtx,
        'This section could not be read for this artist, so it was left out rather than guessed at.',
        makeHonesty({ asOf: win.end || null, scope: scopeLine(sectionCtx), methods: [String(err && err.message || '')] }));
    }
    return { pickIndex: i, vm, entry };
  });

  // 2 · CANONICAL ARC ORDER, NEVER PICK ORDER (§2.5b). Arc bucket first, then
  //     catalog order inside a bucket, then pick order as the final tiebreak so
  //     the sort is total and stable for two entries at the same catalog index
  //     (only reachable for unknown ids).
  composed.sort((a, b) => {
    const arcDiff = arcIndex(a.entry.arc) - arcIndex(b.entry.arc);
    if (arcDiff !== 0) return arcDiff;
    const catDiff = catalogIndex(a.entry.id) - catalogIndex(b.entry.id);
    if (catDiff !== 0) return catDiff;
    return a.pickIndex - b.pickIndex;
  });

  const sections = composed.map((c) => c.vm);
  const printable = sections.filter(isRenderable);

  // 3 · THE COMPOSED-NEVER-RAGGED LAW, at the data level. No printable section
  //     means no document — a cover and a colophon around nothing is precisely
  //     the ragged emission the law forbids. Refuse, with the reason, and hand
  //     back what was attempted so the composer can disable the right rows.
  if (!printable.length) {
    return {
      ok: false,
      refusal: {
        reason: 'nothing-to-compose',
        why: REFUSAL_WHY,
        sections: sections.map((s) => ({
          sectionId: s.sectionId, label: s.label, status: s.status,
          why: (s.reason && s.reason.why) || '',
        })),
      },
    };
  }

  // 4 · BRIDGES between adjacent printable sections.
  let bridges = 0;
  for (let i = 0; i < sections.length; i += 1) {
    const prevPrintable = (() => {
      for (let j = i - 1; j >= 0; j -= 1) if (isRenderable(sections[j])) return sections[j];
      return null;
    })();
    const b = prevPrintable ? _bridge(prevPrintable, sections[i]) : null;
    sections[i].bridgeBefore = b;
    if (b) bridges += 1;
  }

  // 5 · THE COLOPHON, APPENDED UNCONDITIONALLY. There is no branch here and no
  //     parameter that skips it (E-8; tested).
  const colophonEntry = getSection(COLOPHON_ID);
  const colophon = SERIALIZERS[COLOPHON_ID](colophonEntry, ctx, sections);
  colophon.bridgeBefore = null;
  sections.push(colophon);

  // The cover's clock is the CAPTURE clock. Only when the artist has no capture
  // row at all does it fall back to what the sections earned (still capped by
  // the colophon at capture dates), and with neither it is null.
  const datasetClock = clock.asOf || colophon.honesty.asOf || null;
  const coverWindow = periodWindow({ ...ctx, captureClock: datasetClock }, win.days);

  // 6 · AT-A-GLANCE, at >= 4 printable sections. Below that a report opens
  //     straight into its first section rather than summarizing two things.
  //     w0-4: an entry's bare `figure` is set only when the figure belongs to
  //     THIS report's period (the same rule as the cover, _coverVerdict) — the
  //     page sits under the period's name, so a lifetime total, a plain count
  //     or a 7-day change inside a 90-day report printed there as a bare
  //     number reads as the period's. The full labelled headline rides along
  //     for a surface that prints it with its caption.
  const atAGlance = printable.length >= AT_A_GLANCE_MIN_SECTIONS
    ? {
      entries: printable.map((s) => {
        const h = s.headline || null;
        const own = !!(h && h.figure != null && win.days > 0
          && _coverVerdict(h, win, coverWindow).ok);
        return {
          sectionId: s.sectionId,
          label: s.label,
          sentence: (h && h.sentence) || '',
          figure: own ? h.figure : null,
          unit: own ? h.unit : null,
          basis: own ? h.basis : null,
          window: own ? h.window : null,
          platform: own ? h.platform : null,
          caption: own ? h.caption : '',
          headline: h,
        };
      }),
    }
    : null;

  // 7 · THE COVER'S FIGURES (w0-4, repaired r4 2026-09-25). The cover sits
  //     under the period's name, so it carries only figures whose WINDOW IS the
  //     report period — same span, same capture-anchored start and end — never
  //     a figure that merely has a 'period' basis over some other span (a
  //     7-day catalog momentum inside a 90-day report). An "all captures"
  //     report has no period to belong to: its cover carries lifetime figures
  //     only, each with its "all-time" caption. Everything else is refused by
  //     name with the reason, never silently dropped.
  const coverFigures = [];
  const withheldFigures = [];
  // The day the cover is dated to: the period's end, or (all captures) the
  // dataset clock. A figure whose sources stop earlier says so on the cover.
  const coverRefDay = (coverWindow && coverWindow.end) || datasetClock || null;
  for (const s of printable) {
    const h = s.headline;
    if (!h || h.figure == null) continue;
    const verdict = _coverVerdict(h, win, coverWindow);
    if (!verdict.ok) {
      withheldFigures.push({
        sectionId: s.sectionId, label: s.label, basis: h.basis, window: h.window,
        caption: h.caption, reason: verdict.reason,
      });
      continue;
    }
    if (coverFigures.length >= COVER_FIGURE_CAP) continue;
    const figSources = _figureSources(h, s, clock.sources);
    const figNote = _sourceNote(figSources, coverRefDay, h.basis === 'period' && h.window ? h.window.start : null);
    coverFigures.push({
      sectionId: s.sectionId,
      label: s.label,
      sentence: h.sentence,
      figure: h.figure,
      unit: h.unit,
      basis: h.basis,
      window: h.window,
      platform: h.platform,
      caption: h.caption,
      // r4 fix round: each service the figure is read from and how far its
      // captures run; `sourceNote` names the ones that end before the cover's
      // date, so no figure borrows a date its data does not reach.
      sources: figSources,
      sourcesBehind: figNote.behind,
      sourceNote: figNote.note,
    });
  }

  // 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7): the cover's brief
  // sentence with its caveat inline, the "Where these numbers come from"
  // table from stored provenance, and the footer — all serializer fields, so
  // the document, the PDF and the Present cover print the same words.
  const db = tryDb();
  const { loadCoverProvenance } = require('./provenance');
  const coverProvenance = loadCoverProvenance(db, accountId, clock.sources, coverRefDay);
  const { wDay } = require('../read-models/presentation/usual-words');
  const footerDay = datasetClock ? String(datasetClock).slice(0, 10) : null;
  const coverFooter = 'Fanmetrics'
    + (footerDay ? ' \u00b7 from captures through ' + wDay(footerDay, 0) : '')
    + ' \u00b7 days are Central time';

  // THE PRESENT DECK (§1.4 Q7): built only for the Weekly document, which is
  // the deck. The stage renders these fields and computes nothing.
  // The weekly brief (the same object Today prints) is read ONCE and shared
  // by the deck and the cover sentence.
  let deck = null;
  let coverBrief = null;
  const wantDeck = composition.preset === 'weekly';
  if (db && (wantDeck || win.days === 7)) {
    let brief = null;
    try {
      const { loadWeeklyBrief } = require('../read-models/weekly-brief-read-model');
      brief = loadWeeklyBrief(db, { accountId, now: new Date().toISOString() });
    } catch (_) { brief = null; }
    // 1.6 B7: ONE weekly source for the report cover and the Present deck.
    let weekSlide = null;
    try { weekSlide = require('./deck').weekSlideFor(brief); } catch (_) { weekSlide = null; }
    if (win.days === 7) {
      try { coverBrief = _coverBrief(brief); } catch (_) { coverBrief = null; }
      // 2026-09-25 optimize-16 w2b2 (u28 fix round): the week's three fixed
      // readings (the Present deck's tiles) lead the 2×2 — each one source,
      // its unit, its as-of date and its same-source comparison — and the
      // period figures that passed _coverVerdict fill the fourth slot.
      if (brief && brief.ok !== false) {
        try {
          const { coverTiles } = require('./deck');
          const tiles = coverTiles(brief, weekSlide).slice(0, COVER_FIGURE_CAP);
          const rest = coverFigures.slice(0, Math.max(0, COVER_FIGURE_CAP - tiles.length));
          coverFigures.splice(0, coverFigures.length, ...tiles, ...rest);
        } catch (_) { /* the period figures stand alone */ }
      }
    }
    if (wantDeck && brief && brief.ok !== false) {
      try {
        const { buildDeck } = require('./deck');
        deck = buildDeck(db, { ok: true, cover: { sourcesThrough: clock.sources }, sections }, {
          accountId, artistName: identity.artistName, brief, weekSlide,
        });
        if (deck && deck.ok === false) deck = null;
      } catch (_) { deck = null; }
    }
  }

  return {
    ok: true,
    cover: {
      artistName: identity.artistName,
      personaName: identity.personaName,
      // A persona that no longer exists must be visible on the cover, not
      // quietly widened to the whole artist (the 047 lesson, printed).
      personaMissing: identity.personaMissing,
      // Anchored on the artist's newest capture (w0-4), never on the wall
      // clock: "last 90 days · to 2026-09-21" for Elias Thorne, whose captures
      // end on Sep 21, even when the report is made on Sep 25.
      periodLabel: _coverPeriod(win, datasetClock),
      windowDays: win.days,
      windowStart: win.start || (coverWindow && coverWindow.start) || null,
      windowEnd: win.end || (coverWindow && coverWindow.end) || null,
      // The DATASET clock — the artist's newest capture date. A cover dated
      // today over captures that end last month is the report telling its
      // first lie on page one.
      datasetClock,
      compositionName: composition.name || '',
      preset: composition.preset || '',
      figures: coverFigures,
      withheldFigures,
      // Plain sentences for the cover's italic note line(s) (r4): why a figure
      // the reader may expect is not on the cover. Built here so every surface
      // that prints a cover (document, Present) says it the same way.
      figureNotes: _coverNotes(win, coverFigures, withheldFigures, coverRefDay),
      // Per-source freshness: which services are behind the newest capture.
      sourcesThrough: clock.sources,
      // w2b2 (u28): "Where these numbers come from" — Source · Data through ·
      // Captured · How (connection_freshness.source_origin + named device).
      provenance: coverProvenance,
      // w2b2 (u28): one sentence with its caveat inline (weekly only), or null.
      brief: coverBrief,
      footer: coverFooter,
    },
    deck,
    atAGlance,
    sections,
    colophon,
    stats: {
      picked: picks.length,
      printable: printable.length,
      empty: sections.filter((s) => s.status === 'empty').length,
      unavailable: sections.filter((s) => s.status === 'unavailable').length,
      bridges,
    },
    // WHEN THE DOCUMENT WAS BUILT — a build stamp, never a data date. Nothing
    // prints this as "captures through"; that is `cover.datasetClock`.
    generatedAt: new Date().toISOString(),
  };
}

/**
 * _coverBrief(brief) → { sentence, caveat, source } | null.
 *
 * 2026-09-25 optimize-16 w2b2 (u28, §5.7): the cover's one sentence, WITH ITS
 * CAVEAT INLINE — "…rose +8,851, from 27,951 on Sep 14 to 36,802 on Sep 21
 * (+31.7%), around the same time as the Sep 15 reel and the Sep 17 photo
 * (timing only; readings are a week apart)." Built from the weekly brief's
 * first card that carries a timing note (the same object Today prints), else
 * its first card's headline, else its steady line. Never a causal verb: the
 * timing phrase is timing-context's own.
 */
function _coverBrief(brief) {
  if (!brief || brief.ok === false) return null;
  const cards = Array.isArray(brief.cards) ? brief.cards : [];
  const timed = cards.find((c) => c && c.kind !== 'post' && c.headline && c.timing && c.timing.parts && c.timing.parts.sameTime);
  if (timed) {
    const head = String(timed.headline).replace(/\.\s*$/, '');
    const parts = timed.timing.parts;
    return {
      sentence: head + ', ' + parts.sameTime + (parts.caveat ? ' (' + parts.caveat + ')' : '') + '.',
      caveat: parts.caveat || null,
      source: timed.id || null,
    };
  }
  const first = cards.find((c) => c && c.headline);
  if (first) return { sentence: String(first.headline), caveat: null, source: first.id || null };
  const steady = brief.steady && brief.steady.headline ? String(brief.steady.headline) : null;
  return steady ? { sentence: steady, caveat: null, source: 'steady' } : null;
}

/** The catalog, shaped for the composer rail. Data only — no reads run. */
function reportCatalog() {
  return {
    sections: SECTIONS.map((s) => ({
      id: s.id, group: s.group, arc: s.arc, label: s.label,
      unit: s.unit, multiPick: s.multiPick, mandatory: s.mandatory,
    })),
    // w0-4: presets carry their own period; one definition for the composer.
    presets: REPORT_PRESETS.map((p) => ({
      id: p.id, label: p.label, blurb: p.blurb, windowDays: p.windowDays, sections: p.sections.slice(),
    })),
    defaultPreset: DEFAULT_REPORT_PRESET,
    pickerPresets: PICKER_PRESET_IDS.slice(),
  };
}

module.exports = {
  composeReport, reportCatalog, AT_A_GLANCE_MIN_SECTIONS, REFUSAL_WHY, COVER_FIGURE_CAP,
};
