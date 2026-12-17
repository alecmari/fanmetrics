// adapters/provenance-map.js — the ONE provenance enum mapping module
// (DESIGN-SPEC §2 table, ranks pinned to 009_provenance_origins.sql:14-15).
//
// This module owns the mapping from every raw provenance/source vocabulary
// used across the schema (followers_source, release_metric_points.source,
// audience_demographics.source, audience_geo.source, pitch_submissions.source,
// audience_sources.source_origin, stream_imports.source_origin) to ONE
// normalized {key, rank, label} shape. Every other renderer module (the
// provenance-badge component, chart per-point prov glyphs, capability cells)
// consumes THIS mapping rather than re-deriving it, so the enum vocabulary
// only needs to be reconciled in one place.
//
// Renderer law: vanilla JS/ESM, pure function, no DOM/fetch.
//
// PROV_RANK — pinned exactly to the 009 migration's comment-law (line 14-15):
//   graph:4  exact:4  manual:3  og_likes:2  rounded:1  unknown:0
// imported/csv and passive/extension are NOT part of the followers_source rank
// ladder (they belong to the other source vocabularies in the 009 table), so
// they're assigned ranks that preserve the same ORDERING intent (exact fidelity
// highest, unknown lowest) without colliding with the pinned followers_source
// numbers above.
export const PROV_RANK = Object.freeze({
  exact: 4,
  manual: 3,
  imported: 2,
  rounded: 1,
  passive: 1,
  unknown: 0,
});

const _LABEL = Object.freeze({
  exact: 'Exact',
  rounded: 'Rounded',
  manual: 'Manual',
  imported: 'Imported',
  passive: 'Passive',
  unknown: 'Unknown',
});

// Raw vocabulary → normalized key. Covers every enum string across the six
// source columns cited above (DESIGN-SPEC §2 table + 009 migration comment).
const _RAW_TO_KEY = Object.freeze({
  // exact / API / graph fidelity
  graph: 'exact',
  exact: 'exact',
  api: 'exact',
  // rounded / approximate
  og_likes: 'rounded',
  rounded: 'rounded',
  // manual entry
  manual: 'manual',
  // imported (CSV)
  imported: 'imported',
  csv: 'imported',
  // passive capture (extension, legacy-implicit)
  passive: 'passive',
  extension: 'passive',
});

/**
 * normalizeProvenance(raw) → { key, rank, label }
 *
 * raw   — any of the enum vocabularies above (string), or nullish/unrecognized.
 * key   — one of 'exact'|'rounded'|'manual'|'imported'|'passive'|'unknown'.
 * rank  — PROV_RANK[key] (009-pinned for followers_source; ordering-preserving
 *         for the other vocabularies).
 * label — display label (Title Case).
 *
 * Unrecognized/nullish input → { key:'unknown', rank:0, label:'Unknown' }, so
 * every caller has a safe, renderable fallback rather than needing its own
 * default branch.
 */
export function normalizeProvenance(raw) {
  const norm = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const key = _RAW_TO_KEY[norm] || 'unknown';
  return { key, rank: PROV_RANK[key], label: _LABEL[key] };
}
