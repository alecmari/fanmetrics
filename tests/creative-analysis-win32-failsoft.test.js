'use strict';
// On win32 no llama-server/ffmpeg binaries ship: the creative-analysis modules
// must load without eagerly requiring node-llama-cpp and report
// UNSUPPORTED_PLATFORM instead of throwing at boot. Runs in a child process so
// the process.platform stub cannot leak into other tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const path = require('path');

test('win32: creative-analysis loads lazily and llama-server fails soft', () => {
  const script = `
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const Module = require('module'); const orig = Module._load;
    Module._load = function (r, ...a) { if (/node-llama-cpp/.test(r)) throw new Error('EAGER ' + r); return orig.call(this, r, ...a); };
    require('./electron/creative-analysis');
    require('./electron/creative-analysis/llama-server').ensureRunning()
      .then(() => console.log('RESULT:started'), (e) => console.log('RESULT:' + e.code));
  `;
  const r = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, SA_ENABLE_COLLECTION: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /RESULT:UNSUPPORTED_PLATFORM/);
});
