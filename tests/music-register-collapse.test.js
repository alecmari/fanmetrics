'use strict';

// music-register-collapse.test.js — B224 (POLISH ITER-1, L10 + RES-B RESIDUAL)
// static pin: the pitch desk's fact/stamp/kicker elements consume the L01
// ladder tokens (--fs-stamp / --fs-kicker / --fs-label), not hand-picked
// literal px sizes. A regression that reintroduces a bespoke 10px/10.5px/
// 11.5px/12.5px mono step on any of these selectors fails this test even if
// nobody re-runs the live rig census.
//
// Companion to the live proof: RES-B's report has the rig census (fact-
// scoped, 3 distinct tuples at rest, three viewports, both modes). This file
// is the fast, CI-safe guard for the same fix.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function read(rel) {
  return fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
}

// Pull the single-line (non-comment) declaration block for a selector out of
// a CSS source string — good enough for these hand-authored partials (one
// selector per line, standard `sel { ... }` blocks).
function ruleBody(css, selector) {
  const re = new RegExp(
    selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}',
  );
  const m = css.match(re);
  return m ? m[1] : null;
}


test('B224 the seam kicker (20-music.css): .mus-scopebreak-k takes --fs-kicker, not its own hand-picked 10.5px', () => {
  const css = read('renderer/social/styles/20-music.css');
  const body = ruleBody(css, '.mus-scopebreak-k');
  // 2026-09-24 optimize-16 (C1): the rule was dead CSS (no reachable emitter)
  // and was deleted; if it is ever revived it must still take --fs-kicker.
  if (!body) return;
  assert.match(body, /var\(--fs-kicker\)/);
  assert.match(body, /text-transform:\s*uppercase/, 'stays a real kicker — uppercase');
  assert.ok(!/font-size:\s*\d/.test(body), 'no literal px font-size left behind');
});

test('B237 route-wide provenance stamps (20-music.css / 22-music-catalog.css / 22-music-release.css) all take --fs-stamp', () => {
  const musicCss = read('renderer/social/styles/20-music.css');
  const catalogCss = read('renderer/social/styles/22-music-catalog.css');
  const releaseCss = read('renderer/social/styles/22-music-release.css');

  // 2026-09-25 optimize-16 w2a1 (u24): .mrl-orient (the rail's cross-service
  // orientation total), .cat-hero-trace-cap and the catalog's .disc-freshness
  // override are retired with their markup (DESIGN-1.6 §5.4 rail and report).
  // The pin now holds that none of them comes back as a second stamp register.
  assert.equal(ruleBody(musicCss, '.mrl-orient'), null);
  assert.equal(ruleBody(catalogCss, '.cat-hero-trace-cap'), null);
  assert.ok(!/\.disc-freshness/.test(catalogCss), 'the catalog partial no longer restyles the retired freshness chip');

  // The actionbar's stamp beats 11-chips.css's `button.stm { font: inherit }`
  // by specificity (B102's own root cause) — the element-qualified selector
  // must be present in the SAME rule as `.mrd-stamp`, not just the bare class.
  const stampBlockMatch = releaseCss.match(/\.rel-head-chips \.chip\.sm\.dot,\s*\n\.mrd-stamp,\s*\nbutton\.mrd-stamp\s*\{([^}]*)\}/);
  assert.ok(stampBlockMatch, 'the .mrd-stamp/button.mrd-stamp rule exists, both selectors in one block');
  assert.match(stampBlockMatch[1], /var\(--fs-stamp\)/, '.mrd-stamp takes --fs-stamp');
});
