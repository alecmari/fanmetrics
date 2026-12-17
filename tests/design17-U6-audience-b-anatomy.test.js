// design-17 U6: Audience Who / Where / Arrive / Say keep notes, empty states
// and caveats inside their panels (SCREEN-ANATOMY-17 §3, §7).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'audience');
const src = (f) => fs.readFileSync(path.join(dir, f), 'utf8');

test('no loose aud-note paragraphs on the page in the four sections', () => {
  for (const f of ['who.js', 'where.js', 'arrive.js', 'say.js']) {
    const s = src(f);
    const loose = s.split('\n').filter((l) => /<p class="aud-note">/.test(l) && !/aud-mix--key|Changes are in percentage/.test(l));
    assert.deepStrictEqual(loose, [], `${f} has a loose aud-note`);
  }
});

test('empty states are drawn inside a card', () => {
  assert.match(src('arrive.js'), /aud-card aud-empty[^`]*quietLine\('No service has reported where/);
  assert.match(src('where.js'), /emptyCard\('No geography rows captured yet\.'\)/);
  assert.match(src('who.js'), /quietCard\('No service has reported an age or gender split yet\.'\)/);
});

test('the ⓘ is kept with its label and the caveat is printed once', () => {
  assert.match(src('who.js'), /aud-nw/);
  assert.match(src('say.js'), /const shared = !!qAll && qAll === rAll/);
});

test('U6 partial exists and is token-only', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'styles', '24-anat-aud-b.css'), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test('the hero label is not a p (a details inside a p is hoisted out by the parser)', () => {
  assert.doesNotMatch(src('who.js'), /<p class="aud-hero__k">/);
  assert.match(src('who.js'), /<div class="aud-hero__k">/);
});
