'use strict';

// tests/sync-screen-redesign.test.js — Sync screen table-card redesign fidelity.
//
// Mirrors the conventions of tests/sync-screen-pairing.test.js /
// tests/capture-sync-screen.test.js: node:test + node:assert/strict, ESM
// dynamic import via file:// URL, pure HTML-string assertions, no DOM.
//
// Pins the redesign laws:
//   1. PAGE ORDER: masthead → scard KPI row → capture table (hero) →
//      import-history table. (The pairing card was removed 2026-06-11 —
//      its absence is pinned in tests/sync-screen-pairing.test.js.)
//   2. BUTTON HIERARCHY: masthead "Import CSV" = .btn ghost (renamed from the
//      lying "Sync all" primary); per-row capture action = .btn sm (secondary);
//      live "Import now" = .btn sm primary; history per-row "Import CSV" = .btn sm ghost.
//   3. Catalog scard is the canonical clickable scard (.scard-link + chevron),
//      replacing the old .sync-scard-catalog/.sync-catalog-link construction.
//   4. Identity tiles: brand SVG when registered, monogram-initials chip for
//      groover/submithub/dailyplaylists (never '?', never a bare dot).
//   5. Hide-unavailable: rows-landed cell renders EMPTY when rowCount is null
//      (no em-dash); scard sub-lines only when honest copy exists.
//   6. Imported state: icon check + "Imported" (no raw '✓' glyph), disabled.
//   7. Both data-scroll-preserve keys kept on the new table cards.
//   8. CSS hygiene: promoted primitives live in 00-base.css only; the sync
//      partial borrows no scrapers-scoped classes.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// ── 8. CSS hygiene / promotions ───────────────────────────────────────────────


test('redesign: 20-sync.css borrows no scrapers-scoped classes', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '20-sync.css'), 'utf8');
  // Strip comments — only real selectors/declarations count as borrowing.
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!css.includes('.scr-'), 'no .scr-* selectors in the sync partial');
  assert.ok(!css.includes('.st-accent-t'), 'live phrase is the local .cap-live-t clone');
});

test('redesign: platformMark falls back to the monogram chip; platformBrandGlyph renders pitch-platform SVGs', async () => {
  const mod = await import('file://' + path.join(ROOT, 'renderer', 'social', 'components', 'platform.js'));
  // Registered brand mark → SVG from platformMark.
  assert.match(mod.platformMark('spotify', 28), /^<svg /, 'spotify → brand SVG');
  // Pitch platforms: platformMark keeps the monogram chip (GR/SH/DP) — the Sync
  // table identity-tile law is preserved (BRAND_PATHS unchanged for these keys).
  for (const [key, initials] of [['groover', 'GR'], ['submithub', 'SH'], ['dailyplaylists', 'DP']]) {
    const mark = mod.platformMark(key, 28);
    assert.ok(mark.includes(`>${initials}<`), `platformMark(${key}) → ${initials} monogram`);
    assert.ok(!mark.includes('platform-dot'), `platformMark(${key}) does not degrade to a bare dot`);
  }
  // platformBrandGlyph now returns a polished brand SVG for all three pitch
  // platforms (used by the playlisting submissions table) — no longer a bare dot.
  for (const key of ['groover', 'submithub', 'dailyplaylists']) {
    const glyph = mod.platformBrandGlyph(key, 18);
    assert.ok(glyph.startsWith('<svg '), `platformBrandGlyph(${key}) returns an SVG`);
    assert.ok(!glyph.includes('platform-dot'), `platformBrandGlyph(${key}) does not fall back to a dot`);
  }
  // Truly unknown platforms still fall back to a dot (the general fallback path).
  assert.ok(mod.platformBrandGlyph('__unknown_platform__', 18).includes('platform-dot'),
    'platformBrandGlyph dot fallback still active for unregistered platforms');
});
