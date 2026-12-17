// design17 U13 — Ask answer header band, foot folding, home panel (SCREEN-ANATOMY-17).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const esm = (...p) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', ...p));

test('renderAnswerRegister wraps headline + figure + meta in one band', async () => {
  const { renderAnswerRegister } = await esm('screens', 'explore', 'answer-register.js');
  const html = renderAnswerRegister({ kind: 'value', sentence: 'S', val: 5, signed: true, unit: 'streams' }, { meta: 'grounding <b>x</b>' });
  assert.match(html, /^<header class="xf-band"><h2 class="xf-headline">S<\/h2><p class="xf-figure">/);
  assert.match(html, /<p class="xf-band-meta">grounding <b>x<\/b><\/p><\/header>$/);
  const no = renderAnswerRegister({ kind: 'unanswerable', sentence: 'S', why: 'W' });
  assert.doesNotMatch(no, /xf-band/, 'the unanswerable hero stays flat for the centred-card rule');
});

test('withFoot folds notes into the panel, or gives them a panel', async () => {
  const { withFoot } = await esm('screens', 'explore', 'answer-register.js');
  assert.equal(withFoot('<section class="xf-panel">a</section>', ''), '<section class="xf-panel">a</section>');
  assert.equal(withFoot('<section class="xf-panel">a</section>', '<p>n</p>'),
    '<section class="xf-panel">a<div class="xf-foot"><p>n</p></div></section>');
  assert.match(withFoot('', '<p>n</p>'), /^<section class="xf-panel xf-panel--notes"[^>]*><div class="xf-foot"><p>n<\/p><\/div><\/section>$/);
});
