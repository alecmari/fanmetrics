// components/provenance-badge.js — the shared "source of truth" pill
// (DESIGN-SPEC §2: KPI chips suffix the glyph; a surface-level "Data honesty"
// popover explains the legend everywhere it appears).
//
// Renderer law: vanilla JS/ESM, HTML-string rendering, escapeHtml() every
// interpolated string. Glyphs are shape-only + color-neutral (D-2.2-4): the
// badge inherits whatever ink var(--text-3) (or a caller override) provides —
// color never encodes provenance so there's no collision with --good/--bad
// up/down semantics.
import { escapeHtml } from '../lib.js';
import { normalizeProvenance } from '../adapters/provenance-map.js';

/**
 * provenanceBadge(rawSource, { size, showLabel }) → HTML string
 *
 * rawSource  — any raw provenance/source enum value (see provenance-map.js).
 * size       — 'sm' | 'md' (default 'md'); maps to --prov-glyph-sm/md.
 * showLabel  — when true, appends the escaped label text next to the glyph.
 */
export function provenanceBadge(rawSource, { size = 'md', showLabel = false } = {}) {
  const { key, label } = normalizeProvenance(rawSource);
  const sizeClass = size === 'sm' ? ' sm' : '';
  const glyph = `<span class="prov-glyph ${escapeHtml(key)}${sizeClass}" aria-hidden="true"></span>`;
  const labelHtml = showLabel ? `<span class="prov-label">${escapeHtml(label)}</span>` : '';
  const ariaLabel = escapeHtml(`Source: ${label}`);
  return `<span class="prov-badge" role="img" aria-label="${ariaLabel}">${glyph}${labelHtml}</span>`;
}
