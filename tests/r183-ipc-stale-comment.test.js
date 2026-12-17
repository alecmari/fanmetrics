'use strict';
// D7: the safety-net wording must not claim E_NOT_READY is the normal answer "for now".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
test('preload and sync-debug-handlers comments are not stale wave-0 wording', () => {
  for (const f of ['../electron/preload.js', '../electron/ipc/sync-debug-handlers.js']) {
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    assert.ok(!/E_NOT_READY[^\n]*for now/i.test(s), f);
    assert.ok(/team sharing (is )?not running/i.test(s), f);
  }
});
