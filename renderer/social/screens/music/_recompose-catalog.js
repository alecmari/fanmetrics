// screens/music/_recompose-catalog.js — Catalog page slicing helper (S5-M1,
// D4; V5 rewrite, OVERNIGHT-SHELL-REDESIGN unit 3 TASK 3-CATALOG).
//
// WHY THIS EXISTS: screens/music/catalog/view.js exports ONLY its top-level
// renderDiscographyView(vm, ctx) — every inner section renderer (the Overview/
// Source-mix sections, the Releases table body, etc) is private to that
// module. The Catalog pill's "cards" view mode (D4-A, the default) keeps
// Catalog's own masthead/freshness-chip/coverage-strip/Overview/Source-mix
// chrome, but swaps its Releases TABLE for the momentum-card grid
// (catalog-cards.js) — everything else must stay byte-identical to what
// renderDiscographyView actually rendered. "Source screens' JS untouched from
// the CALLER's side" rules out screens/music/view.js reaching into
// catalog/view.js's private renderers directly — call the REAL exported
// renderDiscographyView(vm, ctx) exactly ONCE, then slice its returned HTML
// string into 2 verbatim pieces.
//
// V5 (unit 3, TASK 3-CATALOG): renderDiscographyView no longer emits a page
// wrapper or a `.card`-shelled releases table — Catalog is a flat section
// stack now (components/section-grammar.js), and EVERY section carries the
// exact same `class="sg-sec"` shell, so a class-name-based slice (the old
// `.disc-releases-card` / exact-`.card` matcher) can no longer tell the
// Releases section apart from Overview/Source-mix. catalog/view.js instead
// marks the Releases section's own wrapper with an explicit, stable
// attribute (`data-recompose="catalog-releases"`) — present in EVERY
// non-skeleton branch (populated table, zero-releases guided-empty, and the
// never-configured guided-empty all share this one wrapper), so the split
// never silently misses a branch the way a class-based guess could after a
// future edit to that file.
//
//   prefix   = masthead + freshness chip + coverage strip + Overview section
//              + Source-mix section (everything BEFORE the marker)
//   catalog  = the marker div itself (the Releases section, in whatever
//              state — populated table, empty, or never-configured)
//
// S7-A3: this helper used to ALSO slice out a third `audienceHtml` piece (the
// Discovery/Demographics/Geo/Segments block, `.disc-disc-demo-row` +
// trailing geo card) for Music/Catalog's collapsed "Audience — moving to the
// Audience surface" card. That card and its slicing logic are RETIRED —
// catalog/view.js no longer emits that block at all (the data now lives on
// the real Audience surface), so a third slice would always be empty.
// Simplified back down to the 2-piece split.
//
// Verified against catalog/view.js's own current source: the marker div is
// the LAST thing renderDiscographyView emits in every branch except the bare
// routeLoading skeleton (routeSkeleton() output carries no marker at all —
// the caller shows that skeleton verbatim rather than guessing at a split
// that doesn't apply, matching the pre-V5 fallback contract exactly).

// Depth-aware balanced-div scan (same technique the pre-V5 version of this
// file used, and _strip-chrome.js's own _firstDivSpan): finds the marker
// div's opening tag, then returns its span bounding ITS OWN balanced closing
// `</div>` (nested divs inside the Releases section — row wrappers, the
// group bar, etc — don't confuse it). Returns null when the marker isn't
// found or its div is unbalanced.
const MARKER_RE = /<div\b[^>]*\sdata-recompose="catalog-releases"[^>]*>/;

function _markerSpan(html) {
  const openMatch = MARKER_RE.exec(html);
  if (!openMatch) return null;
  const openStart = openMatch.index;
  const openEnd = openStart + openMatch[0].length;

  const tagRe = /<(\/?)div\b[^>]*>/g;
  tagRe.lastIndex = openEnd;
  let depth = 1;
  let m;
  while ((m = tagRe.exec(html))) {
    if (m[1] === '/') {
      depth -= 1;
      if (depth === 0) return { openStart, closeEnd: m.index + m[0].length };
    } else {
      depth += 1;
    }
  }
  return null; // unbalanced — caller falls back defensively
}

/**
 * recomposeCatalogPage(html) → { prefix, catalogHtml }
 *
 * html — the full return value of renderDiscographyView(vm, ctx).
 * Both fields are verbatim substrings of the input (never re-derived) —
 * prefix + catalogHtml, in that order, reconstruct the original output.
 * Falls back to `{ prefix: html, catalogHtml: '' }` when the marker can't be
 * found (e.g. discography rendered its `routeLoading` skeleton branch, which
 * carries no marker at all) — the caller then shows the whole (skeleton)
 * output as-is rather than guessing at a split that doesn't apply.
 */
export function recomposeCatalogPage(html) {
  if (typeof html !== 'string' || !html) return { prefix: '', catalogHtml: '' };

  const span = _markerSpan(html);
  if (!span) return { prefix: html, catalogHtml: '' };

  const prefix = html.slice(0, span.openStart);
  const catalogHtml = html.slice(span.openStart, span.closeEnd);

  return { prefix, catalogHtml };
}
