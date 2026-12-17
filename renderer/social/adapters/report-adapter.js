// adapters/report-adapter.js — the async boundary for Explore › Report
// (window.api.v2.reportCompositions.*, migration 048; S9 §2.5/§2.5b, unit U10).
//
// A saved COMPOSITION is a document RECIPE, never a document:
//   { id, accountId, name, sections, preset, personaId, personaName,
//     personaMissing, window, scopeLine, createdAt, updatedAt }
//
// Every figure is RE-RUN by `compose()` at the moment the document is drawn or
// exported. Nothing in this file computes, caches or transports a figure — that
// is what makes an exported PDF honest: it carries an as-of date it actually
// earned, and a recipe saved in June cannot print June's numbers in August.
//
// THE READS ARE THREE-STATE, and the three are never merged:
//   { …, read: true  } with rows  — the store answered, N records
//   { …, read: true  } empty      — the store answered, none saved
//   { …, read: false } empty      — the store could NOT be read
// Collapsing the third into the second would print "none saved" over a failed
// read, which is the fabricated-empty failure the absence engine exists to
// prevent.
//
// COMPOSE HAS A FOURTH STATE ON TOP OF THOSE: a typed REFUSAL. The
// composed-never-ragged law (§2.5b) lives at the data level in
// electron/v2/report/compose.js — a composition that yields nothing printable
// refuses in owner language rather than wrapping a cover and a colophon around
// nothing. This adapter passes that refusal through UNALTERED and never
// substitutes an empty document for it: "there is nothing to report" and "the
// read failed" are different sentences and the composer prints them
// differently.
//
// THE CATALOG CHANNEL RUNS NO READ (contract: `catalog() → { sections }`, "data
// only"). So catalog rows arrive with NO availability on them, and §2.5's live
// catalog claim — a section that cannot render shows DISABLED with its reason —
// is satisfied by `annotateCatalog()` below, which folds the per-section
// `status`/`reason` from the LAST compose over the static vocabulary. That is
// the honest reconciliation: the reason a section is unavailable is a fact the
// compose engine computed, not one this adapter invented, and a section the
// engine has not yet spoken about reports 'unknown' rather than a guess.
//
// Adapter rule: imports nothing (no lib.js need, no view, no DOM). Views never
// await; every window.api call the Report segment makes lives here.

/** The frozen "the read did not land" shapes, one per channel. */
const UNREAD_CATALOG = Object.freeze({ sections: Object.freeze([]), read: false });
const UNREAD_COMPOSITIONS = Object.freeze({
  compositions: Object.freeze([]), read: false, generatedAt: null,
});

function _api() {
  if (typeof window === 'undefined' || !window.api) return null;
  const v2 = window.api.v2;
  return (v2 && v2.reportCompositions) || null;
}

function _str(v) { return typeof v === 'string' ? v : ''; }
function _arr(v) { return Array.isArray(v) ? v : []; }

// ── The catalog ──────────────────────────────────────────────────────────────

/**
 * normalizeCatalogSection(row) → CatalogSection.
 *
 * Defensive shaping only. `unit` is clamped to the two the paginator knows,
 * because an unrecognised unit would make a page's packing arithmetic silently
 * wrong rather than loudly wrong.
 */
export function normalizeCatalogSection(row) {
  const r = row && typeof row === 'object' ? row : {};
  return {
    id: _str(r.id),
    arc: _str(r.arc) || 'data',
    group: _str(r.group) || 'data',
    label: _str(r.label) || 'Unnamed section',
    unit: r.unit === 'half' ? 'half' : 'full',
    multiPick: r.multiPick === true,
    mandatory: r.mandatory === true,
    reads: _arr(r.reads).map(String),
  };
}

/** loadReportCatalogVM() → { sections, read }. Never throws. */
export async function loadReportCatalogVM() {
  const api = _api();
  if (!api || typeof api.catalog !== 'function') return UNREAD_CATALOG;
  try {
    const result = await api.catalog();
    const rows = _arr(result && result.sections);
    if (!rows.length) return UNREAD_CATALOG;
    return { sections: rows.map(normalizeCatalogSection), read: true };
  } catch (_) {
    return UNREAD_CATALOG;
  }
}

/**
 * annotateCatalog(sections, doc) → the same rows, each carrying the live
 * availability the LAST compose computed for it.
 *
 * Each row gains:
 *   status  'ok' | 'empty' | 'unavailable' | 'unknown'
 *   reason  the engine's owner-language `why`, or '' when it never spoke
 *   picked  is this section in the current composition
 *
 * 'unknown' is load-bearing and is NOT rendered as available-and-fine: a
 * section the engine has never been asked about has no claim behind it either
 * way, so the catalog offers it without asserting anything about its contents.
 * Only 'empty'/'unavailable' disable a row, and only those carry a reason.
 */
export function annotateCatalog(sections, doc, pickedIds = []) {
  const byId = new Map();
  for (const s of _arr(doc && doc.sections)) {
    if (s && s.sectionId) byId.set(s.sectionId, s);
  }
  const picked = new Set(_arr(pickedIds).map(String));
  return _arr(sections).map((row) => {
    const seen = byId.get(row.id) || null;
    const status = seen ? _str(seen.status) || 'unknown' : 'unknown';
    return {
      ...row,
      status,
      reason: (seen && seen.reason && _str(seen.reason.why)) || '',
      picked: row.mandatory || picked.has(row.id),
    };
  });
}

// ── Saved compositions ───────────────────────────────────────────────────────

/**
 * normalizeComposition(row) → SavedComposition.
 *
 * `sections` is the RECIPE — either bare id strings or `{ sectionId, params }`
 * picks. Both forms are preserved as the engine documents them (compose.js's
 * `_dedupePicks` accepts either); this file does not flatten one into the
 * other, because a pick's `params` is what makes "Release detail" mean THOSE
 * releases and dropping it would silently print a different section.
 */
export function normalizeComposition(row) {
  const r = row && typeof row === 'object' ? row : {};
  return {
    id: _str(r.id),
    accountId: r.accountId == null ? null : r.accountId,
    name: _str(r.name) || 'Untitled report',
    sections: _arr(r.sections).map(normalizePick).filter((p) => p.sectionId),
    preset: _str(r.preset),
    personaId: r.personaId == null ? null : r.personaId,
    personaName: _str(r.personaName),
    personaMissing: r.personaMissing === true,
    window: (r.window && typeof r.window === 'object' && !Array.isArray(r.window))
      ? { ...r.window } : null,
    scopeLine: _str(r.scopeLine),
    createdAt: r.createdAt || null,
    updatedAt: r.updatedAt || null,
  };
}

/** normalizePick(pick) → { sectionId, params }. Accepts a bare id string. */
export function normalizePick(pick) {
  if (typeof pick === 'string') return { sectionId: pick, params: {} };
  const p = pick && typeof pick === 'object' ? pick : {};
  return {
    sectionId: _str(p.sectionId),
    params: (p.params && typeof p.params === 'object' && !Array.isArray(p.params))
      ? { ...p.params } : {},
  };
}

/** loadCompositionsVM(accountId) → { compositions, read, generatedAt }. Never throws. */
export async function loadCompositionsVM(accountId) {
  if (!accountId) return UNREAD_COMPOSITIONS;
  const api = _api();
  if (!api || typeof api.list !== 'function') return UNREAD_COMPOSITIONS;
  try {
    const result = await api.list(accountId);
    // `generatedAt` is the read model's own "the read ran" marker: the frozen
    // EMPTY spread carries null, a real (even empty) read carries an ISO stamp.
    const read = !!(result && result.generatedAt);
    return {
      compositions: read ? _arr(result.compositions).map(normalizeComposition) : [],
      read,
      generatedAt: (result && result.generatedAt) || null,
    };
  } catch (_) {
    return UNREAD_COMPOSITIONS;
  }
}

/** saveComposition(accountId, payload) → { ok, composition } | { ok:false, error }. */
export async function saveComposition(accountId, payload = {}) {
  if (!accountId) return { ok: false, error: 'No active artist' };
  const api = _api();
  if (!api || typeof api.save !== 'function') {
    return { ok: false, error: 'Saving reports is not available in this build' };
  }
  try {
    const result = await api.save(accountId, payload);
    if (result && result.ok) return { ok: true, composition: normalizeComposition(result.composition) };
    return { ok: false, error: (result && result.error) || 'Could not save this report' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not save this report' };
  }
}

/** updateComposition(accountId, id, patch) → { ok, composition } | { ok:false, error }. */
export async function updateComposition(accountId, id, patch = {}) {
  if (!accountId || !id) return { ok: false, error: 'accountId and id are required' };
  const api = _api();
  if (!api || typeof api.update !== 'function') {
    return { ok: false, error: 'Updating reports is not available in this build' };
  }
  try {
    const result = await api.update(accountId, id, patch);
    if (result && result.ok) return { ok: true, composition: normalizeComposition(result.composition) };
    return { ok: false, error: (result && result.error) || 'Could not update this report' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not update this report' };
  }
}

/** renameComposition(accountId, id, name) → { ok, composition } | { ok:false, error }. */
export async function renameComposition(accountId, id, name) {
  if (!accountId || !id) return { ok: false, error: 'accountId and id are required' };
  const api = _api();
  if (!api || typeof api.rename !== 'function') {
    return { ok: false, error: 'Renaming reports is not available in this build' };
  }
  try {
    const result = await api.rename(accountId, id, name);
    if (result && result.ok) return { ok: true, composition: normalizeComposition(result.composition) };
    return { ok: false, error: (result && result.error) || 'Could not rename this report' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not rename this report' };
  }
}

/** deleteComposition(accountId, id) → { ok, removed } | { ok:false, error }. */
export async function deleteComposition(accountId, id) {
  if (!accountId || !id) return { ok: false, error: 'accountId and id are required' };
  const api = _api();
  if (!api || typeof api.delete !== 'function') {
    return { ok: false, error: 'Deleting reports is not available in this build' };
  }
  try {
    const result = await api.delete(accountId, id);
    if (result && result.ok) return { ok: true, removed: result.removed || 0 };
    return { ok: false, error: (result && result.error) || 'Could not delete this report' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not delete this report' };
  }
}

// ── Recent exports (the export-history ledger) ───────────────────────────────
//
// CARRIED OVER FROM THE RETIRED WORKBENCH, DELIBERATELY. §2.5b retires the
// legacy export SURFACE and keeps its machinery, on the stated condition that
// "no capability is lost, only the second surface". The workbench's "Recent
// exports" list — and the `export.open` door onto a past artifact it offered —
// was the ONLY reader of that ledger for a human (the milestones adapter reads
// it for a different purpose entirely), so retiring the view without this would
// have silently dropped a capability rather than relocating it.
//
// Read-only over `v2.exportHistory.list`; the shaping mirrors what the
// workbench adapter's `buildRecentExports` did, so a row reads the same in the
// new door as it did in the old one.

const UNREAD_RECENT = Object.freeze({ exports: Object.freeze([]), read: false });

/** loadRecentExportsVM(accountId) → { exports, read }. Never throws. */
export async function loadRecentExportsVM(accountId) {
  if (typeof window === 'undefined' || !window.api) return UNREAD_RECENT;
  const v2 = window.api.v2;
  const fn = v2 && v2.exportHistory && v2.exportHistory.list;
  if (typeof fn !== 'function') return UNREAD_RECENT;
  try {
    const raw = await fn(accountId ? { accountId } : null);
    const rows = _arr(raw && raw.exports);
    return {
      read: true,
      exports: rows.map((e) => ({
        id: _str(e && e.id),
        kind: _str(e && e.kind),
        format: _str(e && e.format),
        rangeLabel: (e && e.rangeLabel) || null,
        filePath: (e && e.filePath) || null,
        createdAt: (e && e.createdAt) || null,
        // 2026-09-27 optimize-16 W2 integration (u28): whether the file is
        // still on disk (null = not reported, never assumed) and whether it
        // was written to a temporary folder.
        exists: e && typeof e.exists === 'boolean' ? e.exists : null,
        temporary: !!(e && e.temporary === true),
      })).filter((e) => e.id),
    };
  } catch (_) {
    return UNREAD_RECENT;
  }
}

/** openExport(id) → { ok } | { ok:false, error }. Hands the opaque ledger id to
 *  the SAME `export.open` channel the workbench used; the main process still
 *  validates the path against the user file roots before opening it. */
export async function openExport(id) {
  if (!id) return { ok: false, error: 'No export to open' };
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  const fn = api && api.export && api.export.open;
  if (typeof fn !== 'function') return { ok: false, error: 'Opening exports is not available in this build' };
  try {
    const result = await fn(id);
    if (result && result.success === false) {
      return { ok: false, error: _str(result.error) || 'That export could not be opened' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'That export could not be opened' };
  }
}

// ── Compose ──────────────────────────────────────────────────────────────────

/**
 * composeDocument(accountId, request) → one of THREE shapes, never merged:
 *
 *   { ok:true,  cover, atAGlance, sections, colophon, stats, generatedAt }
 *   { ok:false, refusal: { reason, why, sections } }     — the typed refusal
 *   { ok:false, error: <owner language> }                — the read failed
 *
 * `request` is `{ compositionId }` OR `{ sections, personaId?, window?, name?,
 * preset? }` per the IPC contract. Passed through as given: this adapter does
 * not decide what a composition contains.
 *
 * NOT NORMALIZED, DELIBERATELY. The document body — cover, sections, blocks,
 * honesty — is the compose engine's own documented shape (electron/v2/report/
 * compose.js's header) and the document renderer consumes it directly. Reshaping
 * it here would put a second interpretation of the contract in the tree, and the
 * two would drift. What this function DOES own is the three-way state, so no
 * caller can mistake a refusal for an empty document or a failure for a refusal.
 */
export async function composeDocument(accountId, request) {
  if (!accountId) return { ok: false, error: 'No active artist' };
  const api = _api();
  if (!api || typeof api.compose !== 'function') {
    return { ok: false, error: 'Reports are not available in this build' };
  }
  try {
    const result = await api.compose(accountId, request || null);
    if (!result || typeof result !== 'object') {
      return { ok: false, error: 'The report could not be composed' };
    }
    if (result.ok === true) return result;
    if (result.refusal && typeof result.refusal === 'object') {
      return { ok: false, refusal: result.refusal };
    }
    return { ok: false, error: _str(result.error) || 'The report could not be composed' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'The report could not be composed' };
  }
}
