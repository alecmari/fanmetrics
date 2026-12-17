'use strict';

// opt-w0bi-sweep-ratchet.test.js — optimize-16 wave 0b integration (w0bi,
// 2026-09-25): the minus-glyph sweep. The format kernel prints U+2212 for
// every minus; screens that built percents and signs by hand printed an ASCII
// hyphen beside kernel counts ("−1,246 · -0.1%"). Those display sites moved to
// fmtPct / fmtSigned / fmtCount. This ratchet keeps the remaining sites (CSS
// widths/offsets, colour-mix weights, non-negative counts, the classic-script
// capture panel, a Wave 1a file) from growing back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');

test('w0bi u06 · minus-glyph sweep ratchet: hand-built percents and bare toLocaleString only in CSS / non-negative sites', () => {
  const walk = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p, out);
      else if (ent.name.endsWith('.js')) out.push(p);
    }
    return out;
  };
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  const PCT = [/\.toFixed\(\s*\d\s*\)\s*\}?\s*\+?\s*['"`]?%/g, /\$\{[^}]*(?:pct|Pct|percent|Percent)[^}]*\}%/g];
  const LOC = /\.toLocaleString\(\s*(?:EN_US|['"]en-US['"])?\s*\)/g;
  let pct = 0;
  let loc = 0;
  for (const f of walk(ROOT)) {
    if (f.endsWith(path.join('lib', 'passport-format.js'))) continue;
    const src = strip(fs.readFileSync(f, 'utf8'));
    for (const re of PCT) { re.lastIndex = 0; pct += (src.match(re) || []).length; }
    LOC.lastIndex = 0;
    loc += (src.match(LOC) || []).length;
  }
  // 2026-09-25 w0bi: 136 → 48 percent sites and 36 → 14 counts; every one left
  // is a CSS width/offset, a colour-mix weight, a non-negative count, a
  // classic script (capture-panel) or a Wave 1a file (materialize.js).
  // 2026-10-12 visual-first-17: +1 CSS width — the stacked service bar's
  // segment width (--sv-w in components/service-viz.js), never a printed figure.
  // 2026-10-12 integrate-17 (deck-17 merge): +6 CSS geometry — the Present
  // streaming slides' band/median/bar/fill/tick positions (slides/streaming.js)
  // and the best-post bar width (slides/figures.js); every printed figure there
  // comes from the deck serializer's own text fields.
  assert.ok(pct <= 55, `hand-built percent sites grew back: ${pct} (ceiling 55)`);
  assert.ok(loc <= 14, `bare toLocaleString count sites grew back: ${loc} (ceiling 14)`);
});
