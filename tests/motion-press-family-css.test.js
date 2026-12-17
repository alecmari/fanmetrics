'use strict';

// motion-press-family-css.test.js — the guard for styles/26-press-family.css.
//
// That partial is a cross-cutting LAW layer: it applies MOTION-SPEC v2 §1.1's
// Compression gesture (recipe `control.press`, behavior class Acquire) to the
// screen-authored controls the shared kit never reached, from a late position
// in the build concat so it wins without `!important`. Two things can rot it,
// and neither is visible in a screenshot:
//
//  1. A DEAD SELECTOR. A screen renames `.expl-pill` and the press rule keeps
//     compiling, keeps passing every other gate, and silently stops applying —
//     the exact failure mode QA-AUDIT-REPORT §6.2 recorded for `.btn-ghost`
//     ("a view emits a class nobody ever styled", here inverted: a stylesheet
//     styles a class nobody emits). So every selector must resolve to a rule
//     that exists SOMEWHERE ELSE in the partial set.
//
//  2. SCOPE CREEP. The partial's value is that its exclusions are law-cited:
//     surfaces (§1.1 "never makes the surrounding container bounce" / §18
//     Structure), data marks (§13.2 — a mark's position IS its value), text
//     links (§18 Text/content gets focus/link state only), and menu rows
//     (§9 menu.open: the active item is "ready immediately"). The moment a card
//     or a datum is added "for consistency", the file stops being a statement
//     about controls and becomes a global scale-on-click. This test names the
//     banned families so that edit fails.
//
// It also pins the tokens-only rule: no literal scale, duration or easing may
// appear in the press blocks — the whole point is that Calm/Lively/Instant
// resolve the same rule three different ways.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const STYLES_DIR = path.join(ROOT, 'renderer', 'social', 'styles');
const PARTIAL = path.join(STYLES_DIR, '26-press-family.css');
const BUNDLE = path.join(ROOT, 'renderer', 'social', 'styles.css');

// Open `/*` to the FIRST `*/` — this file's target partial spends 80 lines
// NAMING the classes it excludes, and a naive comment-tolerant scan would read
// those prose mentions as live selectors and pass on its own documentation.
function stripComments(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

const RULE_RE = /([^{}]+)\{([^{}]*)\}/g;

function rulesOf(css) {
  const out = [];
  const stripped = stripComments(css);
  let m;
  RULE_RE.lastIndex = 0;
  while ((m = RULE_RE.exec(stripped))) out.push({ sel: m[1].trim(), body: m[2] });
  return out;
}

// The leaf class of a selector — `.ctnt-chassis .ctnt-menu:active` → `.ctnt-menu`.
function leafClass(sel) {
  const last = sel.trim().split(/\s+/).pop();
  const m = /\.([\w-]+)/g;
  let hit = null;
  let g;
  while ((g = m.exec(last))) hit = `.${g[1]}`;
  return hit;
}

function partialSelectors() {
  const set = new Set();
  for (const { sel } of rulesOf(fs.readFileSync(PARTIAL, 'utf8'))) {
    for (const s of sel.split(',')) {
      const t = s.trim();
      if (t) set.add(t);
    }
  }
  return [...set];
}

test('26-press-family.css exists and is picked up by the build concat', () => {
  assert.ok(fs.existsSync(PARTIAL), 'styles/26-press-family.css must exist');
  // scripts/build-css.mjs sorts filenames lexicographically with no manifest.
  // 26- must land AFTER every screen partial that owns these classes and
  // BEFORE 30-/95-, or the rules lose the cascade and the whole file is inert.
  const names = fs.readdirSync(STYLES_DIR).filter((n) => n.endsWith('.css')).sort();
  const idx = names.indexOf('26-press-family.css');
  assert.ok(idx > names.indexOf('20-today.css'), 'must sort after the 20- screen tier');
  assert.ok(idx > names.indexOf('21-controls-rail.css'), 'must sort after 21-controls-rail.css');
  assert.ok(idx < names.indexOf('30-artist-modal.css'), 'must sort before the 30- tier');

  // 2026-09-24 optimize-16 (C1): the bundle is comment-stripped, so the
  // partial's filename (which only ever appeared in its header comment) is no
  // longer in it. Prove inclusion by content instead: the partial's own
  // comment-free text must appear verbatim in the bundle.
  const bundle = fs.readFileSync(BUNDLE, 'utf8');
  const lean = fs.readFileSync(PARTIAL, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').map((l) => l.replace(/\s+$/, '')).filter(Boolean).join('\n');
  assert.ok(lean.length > 0 && bundle.includes(lean),
    'the generated bundle must contain the partial (run `npm run build:css`)');
});

test('every selector in the press family resolves to a real rule elsewhere', () => {
  const others = new Set();
  for (const name of fs.readdirSync(STYLES_DIR)) {
    if (!name.endsWith('.css') || name === '26-press-family.css') continue;
    for (const { sel } of rulesOf(fs.readFileSync(path.join(STYLES_DIR, name), 'utf8'))) {
      for (const s of sel.split(',')) {
        const leaf = leafClass(s);
        if (leaf) others.add(leaf);
      }
    }
  }
  const dead = [];
  for (const sel of partialSelectors()) {
    const leaf = leafClass(sel);
    if (!leaf) continue;
    if (!others.has(leaf)) dead.push(`${sel} — no rule for ${leaf} exists in any other partial`);
  }
  assert.deepEqual(dead, [],
    'a press rule for a class nobody styles is a rule for a class nobody emits — it compiles,\n'
    + `passes every other gate, and does nothing:\n${dead.join('\n')}`);
});

test('the press family excludes surfaces, data marks, text links and menu rows', () => {
  // Each entry cites the law that keeps it out. This list is the file's design
  // statement; adding any of these is a law change, not a consistency fix.
  const BANNED = [
    // §1.1 "never makes the surrounding container bounce" / §18 Structure
    '.scard', '.kpi-card', '.summary-card', '.post-card', '.roster-card',
    '.transport-card', '.shared-card', '.row-clickable', '.expl-starter-card',
    '.recent-export-row', '.disc-row', '.posts-row', '.tm-ledger-row',
    '.tm-conflict-row', '.jr-row', '.cmi-card-drillable', '.pd-k-card',
    '.song-card', '.rel-member-row', '.aud-geo-country-row', '.act-row-link',
    '.trends-tile', '.metric-tile', '.mc-card', '.org-artist-row', '.ct-row',
    // §13.2 — motion must never move a datum
    '.scatter-dot', '.lane-event', '.corr-cell', '.aud-cap-cell', '.countrybar',
    '.tl-cal-cell', '.tl-day-event', '.cal-post', '.hr-bar', '.scr-band',
    // §18 Text/content — focus/link state only
    '.tdy-why', '.expl-foot-link', '.expl-pop-link', '.tl-foot-link',
    '.tdy-foot-link', '.back-link', '.scard-link', '.btn-accent-text',
    // ('.sa-toast-action' is gone: the toast's action is the kit button since
    // 1.9 Task 13; it stays listed so the old text link never comes back.)
    '.pd-sc-mail', '.playlist-link', '.sa-toast-action',
    // §9 menu.open — the active item is ready immediately, not animated
    '.sa-dd-item', '.pal-item',
    // §11 direct manipulation is 1:1 and never eased; a native select opens an
    // OS popup this stylesheet does not own
    '.sa-select', '.hue-slider',
  ];
  const present = new Set(partialSelectors().map(leafClass).filter(Boolean));
  const creep = BANNED.filter((b) => present.has(b));
  assert.deepEqual(creep, [],
    'these families are excluded by MOTION-SPEC, not by oversight — see the partial\'s header\n'
    + `for the law behind each:\n${creep.join('\n')}`);
});

test('the press family is tokens-only — no literal scale, duration or easing', () => {
  const css = stripComments(fs.readFileSync(PARTIAL, 'utf8'));
  const offenders = [];
  // A bare number inside scale() (var(--…) is the only legal argument).
  const SCALE_RE = /scale\(\s*(?!var\()[^)]*\)/g;
  let m;
  while ((m = SCALE_RE.exec(css))) offenders.push(`literal scale: ${m[0]}`);
  // A raw time on any transition/animation leg.
  const TIME_RE = /(?:transition|animation)[^;}]*?\b\d*\.?\d+m?s\b/g;
  TIME_RE.lastIndex = 0;
  while ((m = TIME_RE.exec(css))) offenders.push(`literal duration: ${m[0].trim()}`);
  // A raw cubic-bezier — every curve must come through --ease-*.
  const EASE_RE = /cubic-bezier\(/g;
  EASE_RE.lastIndex = 0;
  while ((m = EASE_RE.exec(css))) offenders.push('literal cubic-bezier()');
  assert.deepEqual(offenders, [],
    'a literal here would resolve the same in Calm, Lively and Instant, which is exactly the\n'
    + `"numerically different, perceptibly identical" failure Q29 rejects:\n${offenders.join('\n')}`);
});

test('every standard-press selector has a matching :active rule, and vice versa', () => {
  // Compared by LEAF CLASS, not by full selector: a control that carries a rest
  // transform (.pd-cover-play's centring translate, .pin-btn's translateY) needs
  // its compression restated on a MORE QUALIFIED selector so the scale composes
  // onto the translate instead of replacing it. `.posts-row-wrap > .pin-btn:active`
  // is that restatement, and its release transition legitimately comes from the
  // plain `.pin-btn` entry in the base list.
  const base = new Set();
  const active = new Set();
  for (const sel of partialSelectors()) {
    if (sel.endsWith(':active')) active.add(leafClass(sel));
    else base.add(leafClass(sel));
  }
  const noPress = [...base].filter((s) => s && !active.has(s));
  const noRelease = [...active].filter((s) => s && !base.has(s));
  assert.deepEqual(noPress, [],
    `these carry the release transition but never compress — the gesture is half-wired:\n${noPress.join('\n')}`);
  assert.deepEqual(noRelease, [],
    'these compress but have no transition declaration, so the release SNAPS back instead of\n'
    + `returning through rest (§1.1: "returns through rest without leaving a decorative wake"):\n${noRelease.join('\n')}`);
});
