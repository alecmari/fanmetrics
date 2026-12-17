// adapters/table-sort.js — shared decorate-sort-restore for sortable tables.
//
// Consolidates the hand-rolled stable sorts that lived in
// screens/playlisting/view.js (applyFilter) and screens/discography/view.js
// (sortReleases). Pure — no DOM, no imports — so any screen adapter can use it.
//
// stableSort(rows, keyFn, dir, opts) → NEW sorted array (input never mutated).
//
//   keyFn(row) → a scalar sort key, or an ARRAY of keys compared element-wise
//                (first difference wins) for composite sorts like the
//                discography "This week" column (weekAbs, then total streams).
//   dir        → 'asc' | 'desc' (default 'desc').
//
// Options:
//   missingSinks (default true) — rows MISSING the active sort value (null /
//     undefined / '' / '—' / NaN) always sink to the BOTTOM regardless of
//     direction. U-1: the adapter placeholder '—' (U+2014) compares above any
//     date/name string, which used to float curator-less pending husks to the
//     top of the default date-desc playlisting table.
//   localeCompare (default false) — compare string keys with localeCompare
//     (locale-aware A–Z, used by the discography title sort) instead of raw
//     code-unit < / > (the playlisting semantics, where callers pass
//     pre-lowercased keys).
//
// Stability: ties (and every pair the comparator can't separate) keep their
// input order via the decorated original index — behavior does not depend on
// the engine's Array.prototype.sort stability.
export function stableSort(rows, keyFn, dir = 'desc', { missingSinks = true, localeCompare = false } = {}) {
  const d = dir === 'asc' ? 1 : -1;
  const isMissing = (v) => v == null || v === '' || v === '—' || (typeof v === 'number' && Number.isNaN(v));
  const compareScalar = (ka, kb) => {
    const ma = isMissing(ka);
    const mb = isMissing(kb);
    if (ma || mb) {
      if (ma === mb) return 0;
      return missingSinks ? (ma ? 1 : -1) : (ma ? -d : d);
    }
    if (localeCompare && typeof ka === 'string' && typeof kb === 'string') {
      return ka.localeCompare(kb) * d;
    }
    if (ka < kb) return -d;
    if (ka > kb) return d;
    return 0;
  };
  return (rows || [])
    .map((row, i) => ({ row, i, k: keyFn(row) }))
    .sort((a, b) => {
      const kas = Array.isArray(a.k) ? a.k : [a.k];
      const kbs = Array.isArray(b.k) ? b.k : [b.k];
      const len = Math.max(kas.length, kbs.length);
      for (let j = 0; j < len; j += 1) {
        const c = compareScalar(kas[j], kbs[j]);
        if (c !== 0) return c;
      }
      return a.i - b.i;
    })
    .map((x) => x.row);
}
