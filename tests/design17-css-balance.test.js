'use strict';
// Every stylesheet partial must be brace-balanced on its own. An unbalanced partial
// makes the browser swallow every rule after it (found 2026-10-12: two design-17 edits
// dropped a closing brace, which left whole screens unstyled while css:check stayed green).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'renderer', 'social', 'styles');

test('every renderer/social/styles partial has balanced braces and never closes below zero', () => {
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.css'))) {
    const t = fs.readFileSync(path.join(dir, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
    let depth = 0;
    for (const ch of t) {
      if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; assert.ok(depth >= 0, `${f}: closing brace with nothing open`); }
    }
    assert.equal(depth, 0, `${f}: unclosed block`);
  }
});
