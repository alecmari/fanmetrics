'use strict';

// tests/ai-1-accent-tint-ink-sweep.test.js — AI-1 pin.
//
// BRIEF: a Phase agent's chip finding — the SECOND flavor of the anti-pattern
// OE-U3 (commit 19847ff) fixed. OE-U3 closed `color: var(--good|--warn|--bad|
// --info)` read directly against that token's OWN `color-mix(..., N%,
// transparent)` tint background, and separately minted `--accent-tint-ink`
// (both light/dark theme.js branches + the 00-base.css :root fallback) while
// flagging — but deliberately NOT fixing — a much larger sibling pattern:
// `color: var(--accent)` (or the wrong-geometry sibling `var(--accent-ink)`,
// which targets a SOLID --accent fill, not a translucent tint) paired with
// the literal `background: var(--accent-tint)` custom property (not a
// color-mix() expression) on the same selector. That sibling pattern is this
// unit's scope — ~45 selectors app-wide, the app's standard "active/
// selected/on" treatment (.btn.active, .pill.on, .chip.on-shaped controls,
// tab/nav-active states, service-picker bubbles, pinned/toggled icons).
//
// METHODOLOGY: per OE-U3's own recorded finding, hand-rolled OKLCH/luminance
// contrast math is UNRELIABLE for `color-mix(..., transparent)` tint
// pairings (three hand models disagreed with real Electron
// getComputedStyle + Porter-Duff-over output). This test therefore pins
// SOURCE VALUES (every fixed rule now reads --accent-tint-ink, not raw
// --accent/--accent-ink) rather than re-deriving contrast ratios by hand —
// live verification is a separate phase, matching the OE-U3 precedent
// (`tests/oe-u3-tint-ink-contrast.test.js`'s own header note).
//
// Sweep method: a brace-depth CSS parser (not a naive regex that can cross
// rule boundaries) walked every renderer/social/styles/*.css partial for
// rules containing BOTH `color: var(--accent)` (or `var(--accent-ink)`) AND
// `background: var(--accent-tint)` (or `--accent-tint-2`) in the same rule
// body, cross-checked in both directions (started from color:accent rules,
// separately started from background:accent-tint rules). 48 confirmed hits,
// all fixed to `color: var(--accent-tint-ink)`.
//
// Three sites were investigated and DELIBERATELY EXCLUDED (do not "fix"
// these — see the exclusion tests below for why):
//   - .chip.on / .chip.active (00-base.css) — base rule already uses the
//     hue-robust --accent-2; the dark-mode-only override to plain --accent
//     is a DOCUMENTED, live-hue-swept (custom-hue 312) verified-correct
//     exception (>=6.18:1 across the full hue wheel + mono preset).
//   - .cal-cell.selected .cal-day (00-base.css) — dead CSS, no live call
//     site (the Calendar screen was retired at S3-T4; the renderer's
//     Timeline screen uses .tl-cal-cell instead). No fake caller invented.
//   - .expl-metric-row.active / .expl-pill.active (20-explore.css) — the
//     brief named these but they read `color: var(--text)`, not
//     --accent/--accent-ink — not an instance of this anti-pattern at all.
//     Both rules were later deleted outright at S9 U7 (fossil sweep): the
//     ~540-line pre-S9 Explore builder-rail/canvas vocabulary they belonged
//     to had zero live emitter (census-verified), so this exclusion's own
//     test below is retired with them rather than asserting a rule that no
//     longer exists.
//
// See also [[oe-u3-tint-ink-sweep-and-compositing-trap]] (the token this
// unit reuses and the "OE-U3-ACCENT-TINT follow-up" this unit closes).

const test = require('node:test');
const assert = require('node:assert/strict');

// KICKOFF §4.2 TOKEN MIGRATION (2026-07-23, overnight V5 unit 0): the accent
// default moved 240/0.176 -> 234/0.15, so this token's literal moved with it.
// The invariant is NOT the literal — it is that --accent-tint-ink keeps the
// derivation "accent hue, accent chroma x 0.4, L 20%" (the swept, hue-robust
// dark-ink formula). Derive both numbers from the live --accent so a future
// accent ruling cannot leave this assertion pinned to a dead value.
function accentTintInkPattern(baseCssText) {
  const m = baseCssText.match(/--accent:\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/);
  if (!m) throw new Error('could not read --accent from 00-base.css :root');
  const chroma = Number(m[2]);
  const hue = Number(m[3]);
  const inkChroma = Number((chroma * 0.4).toFixed(4)).toString().replace(/\.?0+$/, '');
  return new RegExp(`--accent-tint-ink:\\s*oklch\\(20%\\s+${inkChroma.replace('.', '\\.')}\\s+${hue}\\)`);
}
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CSS_DIR = path.join(ROOT, 'renderer', 'social', 'styles');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');

function read(file) { return fs.readFileSync(file, 'utf8'); }
function readPartial(name) { return read(path.join(CSS_DIR, name)); }

// ── Part 1: source pins on a representative sample across multiple files ───

test('00-base.css: .btn.active / .pill.on use --accent-tint-ink, not raw --accent', () => {
  const css = readPartial('00-base.css');
  assert.match(css, /\.btn\.active\s*\{\s*background:\s*var\(--accent-tint\);\s*color:\s*var\(--accent-tint-ink\);/);
  assert.match(css, /\.pill\.on\s*\{\s*background:\s*var\(--accent-tint\);\s*border-color:\s*var\(--accent\);\s*color:\s*var\(--accent-tint-ink\);/);
});



// 20-scrapers.css: .health-accent test removed (P6-Z) — the rule itself was
// deleted as proven-orphan CSS (zero live JS reference; the scrapers screen
// that owned it retired at S1-U4, and the current Data-screen health section
// uses an entirely different class family: .health-row-glyph, .health-hero-card,
// .health-accent-card, etc. — see 20-health.css).

// S9 · U1 (excision): styles/20-compare.css is DELETED with the Compare canvas
// (docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3). The `.cmp-chip`/`.cmp-toggle`
// rules this case guards were NOT deleted with it — they are live primitives
// emitted by screens/music/comparable-overlay-view.js and
// screens/roster/compare.js, lifted verbatim into
// styles/21-compare-primitives.css. So the assertion is RETARGETED, not
// retired: the same two selectors, the same token, the new home. Coverage of
// the tint-ink rule for these two states is unchanged in strength.
test('21-compare-primitives.css: .cmp-chip.is-active / .cmp-toggle.is-on use --accent-tint-ink', () => {
  const css = readPartial('21-compare-primitives.css');
  assert.match(css, /\.cmp-chip\.is-active\s*\{[^}]*color:\s*var\(--accent-tint-ink\)/);
  assert.match(css, /\.cmp-toggle\.is-on\s*\{[^}]*color:\s*var\(--accent-tint-ink\)/);
});


test('30-artist-modal.css: .am-pill.busy uses --accent-tint-ink', () => {
  const css = readPartial('30-artist-modal.css');
  assert.match(css, /\.am-pill\.busy\s*\{\s*background:\s*var\(--accent-tint\);\s*color:\s*var\(--accent-tint-ink\);\s*\}/);
});




test('20-release-detail.css: .ov-toggle.on uses --accent-tint-ink', () => {
  const css = readPartial('20-release-detail.css');
  assert.match(css, /\.ov-toggle\.on\s*\{[^}]*color:\s*var\(--accent-tint-ink\)/);
  // .geo-zoom-btn:hover assertion removed (P6-Z) — .geo-zoom-btn(s) deleted
  // as proven-orphan CSS (zero live JS reference; the geo-zoom controls were
  // part of the release-detail "cities" geo panel, retired along with
  // .discovery-section/.demo-*/.citybar — see creative-render-escaping.test.js's
  // "retired Discovery/Demographics section markup must never render" guards).
});

test('12-dropdown.css: .sa-dd-item hover/focused/aria-selected states use --accent-tint-ink', () => {
  const css = readPartial('12-dropdown.css');
  assert.match(css, /\.sa-dd-item:hover,\s*\n?\.sa-dd-item\.sa-dd-focused\s*\{[^}]*color:\s*var\(--accent-tint-ink\)/);
  assert.match(css, /\.sa-dd-item\[aria-selected="true"\]\s*\{[^}]*color:\s*var\(--accent-tint-ink\)/);
});

// ── Part 2: full-sweep completeness — zero remaining raw pairings anywhere ──

test('no renderer/social/styles/*.css partial pairs color:var(--accent) with background:var(--accent-tint) on the same rule (dead-CSS/documented exceptions excluded)', () => {
  const files = fs.readdirSync(CSS_DIR).filter((f) => f.endsWith('.css'));

  function parseRules(css) {
    const noComments = css.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
    const rules = [];
    let i = 0;
    const n = noComments.length;
    while (i < n) {
      const braceStart = noComments.indexOf('{', i);
      if (braceStart === -1) break;
      const selectorStart = noComments.lastIndexOf(';', braceStart);
      const prevBrace = Math.max(noComments.lastIndexOf('{', braceStart - 1), noComments.lastIndexOf('}', braceStart - 1));
      const selFrom = Math.max(selectorStart, prevBrace) + 1;
      const selector = noComments.slice(selFrom, braceStart).trim();
      let depth = 1;
      let j = braceStart + 1;
      while (j < n && depth > 0) {
        if (noComments[j] === '{') depth++;
        else if (noComments[j] === '}') depth--;
        j++;
      }
      const body = noComments.slice(braceStart + 1, j - 1);
      if (selector && !selector.startsWith('@') && !selector.includes('{')) rules.push({ selector, body });
      i = j;
    }
    return rules;
  }

  // Documented, live-verified exceptions — DO NOT add to this list without
  // the same live-hue-sweep rigor .chip.on/.chip.active already went
  // through; see the exclusion tests below for the paper trail on each.
  const EXCLUDED = new Set([
    'html[data-mode="dark"] .chip.on',
    'html[data-mode="dark"] .chip.active',
    '.cal-cell.selected .cal-day', // dead CSS, no live call site
  ]);

  const offenders = [];
  for (const f of files) {
    const css = read(path.join(CSS_DIR, f));
    for (const { selector, body } of parseRules(css)) {
      if (EXCLUDED.has(selector)) continue;
      const colorMatch = body.match(/(?<![-\w])color\s*:\s*var\(\s*(--accent(?:-ink)?)\s*[),]/);
      const hasTintBg = /background(?:-color)?\s*:\s*var\(\s*--accent-tint(?:-2)?\s*[),]/.test(body);
      if (colorMatch && hasTintBg) offenders.push(`${f} :: ${selector} [${colorMatch[1]}]`);
    }
  }
  assert.deepEqual(offenders, [], `found un-fixed accent-on-tint pairings:\n${offenders.join('\n')}`);
});

// ── Part 3: deliberate exclusions stay exactly as they were (paper trail) ──

test('EXCLUSION: .chip.on / .chip.active dark-mode override keeps plain --accent (documented, live-hue-swept, verified >=6.18:1)', () => {
  const css = readPartial('00-base.css');
  assert.match(css, /\.chip\.on\s*\{\s*background:\s*var\(--accent-tint\);\s*border-color:\s*var\(--accent\);\s*color:\s*var\(--accent-2\);\s*\}\s*\nhtml\[data-mode="dark"\]\s*\.chip\.on\s*\{\s*color:\s*var\(--accent\);\s*\}/);
  assert.match(css, /\.chip\.active\s*\{\s*background:\s*var\(--accent-tint\);\s*border-color:\s*var\(--accent\);\s*color:\s*var\(--accent-2\);\s*\}\s*\nhtml\[data-mode="dark"\]\s*\.chip\.active\s*\{\s*color:\s*var\(--accent\);\s*\}/);
});

// EXCLUSION test for .expl-metric-row.active / .expl-pill.active REMOVED
// (S9 U7, fossil sweep) — both rules were deleted from 20-explore.css along
// with the rest of the zero-emitter pre-S9 Explore builder-rail/canvas
// vocabulary (see the header note above).


// ── Part 4: nothing regressed the pre-existing --accent-tint-ink token itself ──

test('--accent-tint-ink is still defined in theme.js (both branches) and the 00-base.css :root fallback (OE-U3 token, reused not re-derived)', () => {
  const themeJs = read(path.join(ROOT, 'renderer', 'social', 'theme.js'));
  assert.match(themeJs, /vars\['--accent-tint-ink'\]\s*=.*oklch\(20%/, 'light branch');
  assert.match(themeJs, /vars\['--accent-tint-ink'\]\s*=.*oklch\(84%/, 'dark branch');
  const baseCss = readPartial('00-base.css');
  assert.match(baseCss, accentTintInkPattern(baseCss), ':root pre-paint fallback');
});

// ── Part 5: the fixes reached the GENERATED bundle (build:css was run) ──────

