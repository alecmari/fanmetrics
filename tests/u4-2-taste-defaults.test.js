'use strict';

// tests/u4-2-taste-defaults.test.js — U4.2 role-token FOLLOW-UP: the four
// accent-taste DEFAULTS (director rulings under the owner's autonomous-run
// directive, 2026-08-23). U4.2 built the role-token layer (--sel/--interact/
// --cta/--series-1) as a pure no-op alias onto --accent, deferring "what each
// role should actually look like" to a four-item taste sheet. This file pins
// the four defaults landed for that sheet:
//
//   (a) chart primary series keeps the accent HUE, drops the chroma
//   (b) CTA is asserted as the SOLID accent fill (no-op here; --cta already
//       resolves solid)
//   (c) .scard's family-identity stripe is asserted UNCHANGED (no-op,
//       evidenced KEEP per U4.1a's 13/13 census)
//   (d) the focus ring's color moves app-wide from var(--accent) to
//       var(--interact) (no-op paint: --interact aliases --accent today)
//
// Every item here is flagged for final owner review at package time — see
// the matching 'director default under owner autonomous-run directive
// 2026-08-23' comment beside each rule in renderer/social/styles/00-base.css
// and renderer/social/styles/10-charts.css.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CSS_DIR = path.join(ROOT, 'renderer', 'social', 'styles');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');

const read = (f) => fs.readFileSync(f, 'utf8');
const readPartial = (n) => read(path.join(CSS_DIR, n));

// ── (a) CHART PRIMARY SERIES — hue kept, chroma cut ─────────────────────────

test('(a) 00-base.css: --series-1 diverges from --chart-1 by chroma only, hue/lightness untouched', () => {
  const css = readPartial('00-base.css');
  // Must no longer be a plain alias onto --chart-1.
  assert.ok(!/--series-1:\s*var\(--chart-1\);/.test(css),
    '--series-1 must no longer be a bare alias onto --chart-1 (that was the U4.2 no-op state)');
  // Must be a relative-color derivation of --chart-1 that only touches `c`
  // (chroma) and leaves `l` (lightness) and `h` (hue) as-is.
  const m = css.match(/--series-1:\s*oklch\(from var\(--chart-1\)\s+l\s+calc\(c\s*\*\s*([\d.]+)\)\s+h\);/);
  assert.ok(m, '--series-1 must be `oklch(from var(--chart-1) l calc(c * <multiplier>) h)`');
  const multiplier = Number(m[1]);
  assert.ok(multiplier > 0.5 && multiplier < 0.8,
    `chosen multiplier ${multiplier} should land in the director-specified ~0.6-0.7 chroma-reduction band`);
});

test('(a) generated bundle reflects the --series-1 chroma-reduction edit (run css:build)', () => {
  const gen = read(GENERATED);
  assert.match(gen, /--series-1:\s*oklch\(from var\(--chart-1\)\s+l\s+calc\(c\s*\*\s*[\d.]+\)\s+h\);/,
    'styles.css (generated) must carry the same --series-1 rule as the 00-base.css partial');
});

test('(a) --series-1 stays the ONLY role token touched by this rule — nav/CTA aliases are untouched', () => {
  const css = readPartial('00-base.css');
  // --sel / --interact / --cta must still be plain --accent aliases: the
  // chroma-reduction lever must not have leaked onto nav or CTA.
  assert.match(css, /--sel:\s*var\(--accent\);/);
  assert.match(css, /--interact:\s*var\(--accent\);/);
  assert.match(css, /--cta:\s*var\(--accent\);/);
});

// ── (b) CTA vs SELECTION — CTA is the solid fill (asserted, not changed) ───

test('(b) .btn.primary: the one selector-identifiable CTA is already the solid accent fill', () => {
  const css = readPartial('00-base.css');
  const rule = css.match(/\.btn\.primary\s*\{[^}]*\}/);
  assert.ok(rule, '.btn.primary rule must exist');
  assert.match(rule[0], /background:\s*var\(--cta\);/);
  assert.match(rule[0], /color:\s*var\(--cta-ink\);/);
  // --cta must resolve to --accent (a solid oklch fill, never a translucent
  // tint) and --cta-ink to --accent-ink (the solved ink for that solid fill).
  assert.match(css, /--cta:\s*var\(--accent\);/);
  assert.match(css, /--cta-ink:\s*var\(--accent-ink\);/);
});


// ── (c) .scard STRIPE — evidenced KEEP, no code change ──────────────────────

test('(c) .scard stripe stays on raw --accent (family identity, U4.1a KEEP) and records the ruling in-code', () => {
  const css = readPartial('00-base.css');
  const rule = css.match(/\.scard\s*\{[\s\S]*?\n\}/);
  assert.ok(rule, '.scard rule must exist');
  assert.match(rule[0], /box-shadow:\s*inset 2px 0 0 var\(--accent\),\s*var\(--card-shadow\);/,
    '.scard stripe must still paint raw --accent — F-19/U4.1a evidenced KEEP, not a role token');
  assert.match(rule[0], /U4\.2-TASTE\(c\)/,
    'the classification ruling must be recorded in-code beside the rule so F-19 stays closed');
});

// ── (d) FOCUS RING — ring color moves to --interact app-wide ────────────────

test('(d) the global keyboard-focus ring (E-20) reads --interact, not raw --accent', () => {
  const css = readPartial('00-base.css');
  const rule = css.match(/button:focus-visible,[\s\S]*?textarea:focus-visible\s*\{[^}]*\}/);
  assert.ok(rule, 'the E-20 consistent-focus-ring rule must exist');
  assert.match(rule[0], /outline:\s*2px solid var\(--interact\);/);
  assert.ok(!/outline:\s*2px solid var\(--accent\);/.test(rule[0]),
    'the E-20 ring must not regress to raw --accent');
});


test('(d) --interact still aliases --accent today, so the ring rename is a zero-visual-change default', () => {
  const css = readPartial('00-base.css');
  assert.match(css, /--interact:\s*var\(--accent\);/,
    '--interact must still be a plain --accent alias — the (d) rename only opens a future divergence, it does not itself repaint anything');
});

test('(d) no :focus-visible rule in renderer/social/styles/** still declares an outline on raw --accent', () => {
  const files = fs.readdirSync(CSS_DIR).filter((f) => f.endsWith('.css'));
  const offenders = [];
  for (const f of files) {
    const css = readPartial(f);
    const re = /((?:[^{}]*:focus-visible[^{}]*))\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(css))) {
      const selector = m[1].split('*/').pop().trim();
      if (!selector.includes(':focus-visible')) continue;
      const body = m[2];
      const bad = body
        .split('\n')
        .some((line) => /outline\s*:/.test(line) && /var\(--accent\)/.test(line));
      if (bad) offenders.push(`${f} :: ${selector.slice(0, 60)}`);
    }
  }
  assert.deepEqual(offenders, [],
    `every :focus-visible outline must read --interact, not raw --accent: ${offenders.join(', ')}`);
});

test('generated bundle reflects the focus-ring token edits (run css:build)', () => {
  const gen = read(GENERATED);
  assert.match(gen, /outline:\s*2px solid var\(--interact\);/,
    'styles.css (generated) must carry the --interact focus-ring rewrite');
  assert.ok(!/\.sec-inspect:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\);/.test(gen),
    '.sec-inspect focus ring must not regress to raw --accent in the generated bundle');
});
