'use strict';

// optimize-16 w1a · unit 1.7 (u17-motion) — DESIGN-1.6 §3.1: "Stored `lively`
// migrates to `flowing`, with a test that no saved value falls through."
//
// Two halves:
//   · the STYLESHEET half: since 1.9 F3 there is no lively block at all; the
//     Flowing block is the one definition (see below).
//   · the STORED-VALUE half (profile.js normalizeMotionId, outside this unit's
//     territory): every value a profile could have saved lands on one of the
//     four canonical ids, and `lively` lands on `flowing`. Both are enforced
//     (2026-09-25 w1ai-b: the profile.js change landed, the TODO is gone).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SKINS = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/00-skins.css'), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function blocksFor(id) {
  const out = new Map();
  for (const m of strip(SKINS).matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const sels = m[1].split(',').map((x) => x.trim());
    if (!sels.includes(`html[data-motion="${id}"]`)) continue;
    for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(d[1], d[2].trim());
  }
  return out;
}

// 1.9 Plan B F3 updated the stylesheet half on purpose: the legacy
// html[data-motion="lively"] blocks are removed. profile.js canonicalises a
// stored `lively` to `flowing` before it ever reaches the attribute, so the
// Flowing block is the one definition a former Lively user gets.
test('u17 · no stylesheet block is keyed on the retired value lively', () => {
  assert.equal(blocksFor('lively').size, 0, 'no html[data-motion="lively"] block');
  assert.doesNotMatch(strip(SKINS), /data-motion="lively"/);
});

test('u17 · Flowing, the setting a stored lively lands on, defines the five speeds', () => {
  const flowing = blocksFor('flowing');
  for (const t of ['--dur-micro', '--dur-fast', '--dur', '--dur-slow', '--dur-chart']) assert.ok(flowing.has(t), `Flowing states ${t}`);
  for (const t of ['--liquid-lead-k', '--liquid-trail-k', '--liquid-wake-opacity', '--liquid-wake-distance']) {
    assert.ok(flowing.has(t), `Flowing states its liquid indicator ${t}`);
  }
});

test('u17 · no saved motion value falls through: every stored id normalises to a canonical profile', async () => {
  const { normalizeMotionId, MOTION_IDS } = await import('../renderer/social/profile.js');
  const STORED = ['calm', 'standard', 'flowing', 'instant', 'lively', undefined, null, '', 'Lively', 'bouncy', 42, {}];
  for (const v of STORED) {
    const got = normalizeMotionId(v);
    assert.ok(MOTION_IDS.includes(got), `${JSON.stringify(v)} → ${got} is one of ${MOTION_IDS.join('/')}`);
  }
  for (const id of MOTION_IDS) assert.equal(normalizeMotionId(id), id, `${id} is kept as-is`);
});

test('u17 · a stored `lively` migrates to `flowing` (DESIGN-1.6 §3.1)', async () => {
  const { normalizeMotionId } = await import('../renderer/social/profile.js');
  assert.equal(normalizeMotionId('lively'), 'flowing');
});
