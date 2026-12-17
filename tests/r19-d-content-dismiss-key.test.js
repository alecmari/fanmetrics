'use strict';

// tests/r19-d-content-dismiss-key.test.js — 1.9 Plan D, Content: the Undo for
// "Not related" (Task 13) writes through adapters/content-dismiss-adapter.js,
// while the suggestion itself is read by the frozen adapters/content-adapter.js.
// Both name the same localStorage key in their own source. If either changes
// alone, an undone "Not related" would write where the suggestion never reads,
// so this pins the two strings equal, read from source (the frozen adapter
// does not export its constant).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADAPTERS = path.join(__dirname, '..', 'renderer', 'social', 'adapters');
const keyIn = (file) => {
  const src = fs.readFileSync(path.join(ADAPTERS, file), 'utf8');
  const all = [...src.matchAll(/(?:export\s+)?const\s+REL_DISMISS_KEY\s*=\s*'([^']+)'/g)].map((m) => m[1]);
  assert.equal(all.length, 1, `${file} declares REL_DISMISS_KEY once`);
  return all[0];
};

test('the Not related key in content-dismiss-adapter equals the one content-adapter reads', () => {
  const dismiss = keyIn('content-dismiss-adapter.js');
  const content = keyIn('content-adapter.js');
  assert.equal(dismiss, content);
  assert.equal(dismiss, 'content.releaseSuggest.notRelated.v1');
});

test('content-adapter reads and writes "Not related" only through that one key', () => {
  const src = fs.readFileSync(path.join(ADAPTERS, 'content-adapter.js'), 'utf8');
  assert.doesNotMatch(src, /'content\.releaseSuggest\.notRelated\.v(?!1')/, 'no second version of the key');
  const uses = src.match(/\b(?:getItem|setItem|removeItem)\(\s*([A-Z_]+|'[^']*')/g) || [];
  const notRelated = uses.filter((u) => /notRelated|REL_DISMISS_KEY/.test(u));
  assert.ok(notRelated.length >= 1, 'the suggestion reads the key');
  for (const u of notRelated) assert.match(u, /REL_DISMISS_KEY/);
});
