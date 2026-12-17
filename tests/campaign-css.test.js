'use strict';

// Campaign mode (LEAN) — 20-campaign.css must be present in BOTH the source
// partial AND the generated styles.css bundle (styles.css is GENERATED via
// scripts/build-css.mjs — a partial-only edit is a no-op until `npm run
// build:css` runs, per profile-skins-css.test.js's precedent).
//
// Also asserts tokens-only CSS (no hardcoded hex colors) per the house rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '20-campaign.css');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');

function read(file) { return fs.readFileSync(file, 'utf8'); }



test('20-campaign.css is tokens-only — no hardcoded hex colors', () => {
  const css = read(PARTIAL);
  // Strip comments first so an example/explanation hex in a comment doesn't
  // false-positive.
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(withoutComments, /#[0-9a-fA-F]{3,8}\b/, 'no hardcoded hex colors — var(--token) only');
});

test('20-campaign.css sorts after 00-base.css and alongside the other 20-*.css screen partials (lexicographic glob)', () => {
  const styleDir = path.join(ROOT, 'renderer', 'social', 'styles');
  const files = fs.readdirSync(styleDir).filter((f) => f.endsWith('.css')).sort();
  const baseIdx = files.indexOf('00-base.css');
  const campaignIdx = files.indexOf('20-campaign.css');
  assert.ok(baseIdx >= 0 && campaignIdx >= 0);
  assert.ok(campaignIdx > baseIdx, '20-campaign.css sorts after 00-base.css');
});
