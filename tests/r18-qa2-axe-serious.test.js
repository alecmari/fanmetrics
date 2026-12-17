// r18 live QA (axe "serious"): no aria-label on bare spans
// (aria-prohibited-attr), and the content "since posted" plot is a group, not
// an img wrapping focusable capture stops (nested-interactive).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deltaChip, multiplierBar, avatarStack } from '../renderer/social/components/figure-kit.js';

const bareSpanLabel = /<span(?![^>]*\brole=)[^>]*\baria-label=/;

test('figure-kit chips carry no aria-label on a role-less span', () => {
  for (const html of [deltaChip(null), deltaChip(12), deltaChip(-3, { title: 't' }), multiplierBar(12, { usual: 40 })]) {
    assert.doesNotMatch(html, bareSpanLabel, html);
  }
  assert.match(deltaChip(null), /<span class="pp-vh">No change measured<\/span>/);
  assert.match(deltaChip(12), /<span class="pp-vh">up 12<\/span>/);
  assert.match(multiplierBar(12, { usual: 40 }), /<span class="pp-vh">12 times usual ≈ 40<\/span>/);
});

test('avatar stack is a labelled image', () => {
  assert.match(avatarStack(['A', 'B']), /^<span class="fk-avs" title="A, B" role="img" aria-label="A and B">/);
});

test('since-posted plot svg is a labelled group, not an img', () => {
  const src = readFileSync(new URL('../renderer/social/screens/content/post-since.js', import.meta.url), 'utf8');
  assert.match(src, /class="ctnt-since__svg"[^`]*role="group" aria-label=/);
  assert.doesNotMatch(src, /class="ctnt-since__svg"[^`]*role="img"/);
});
