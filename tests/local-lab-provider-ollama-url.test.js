'use strict';

// Step-7 wiring test: pin the contract between local-lab-provider and the
// embedded llama-server sidecar. Specifically, when the service hands a
// sidecar URL to runLabAnalysis as `ollamaUrl`, it MUST appear in the
// Python CLI's argv as `--ollama-url <url>` so the Python pipeline points
// at our bundled sidecar instead of falling back to its localhost:11434
// default. Without this, the inference path silently bypasses everything
// we built in steps 1-5.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Module = require('node:module');
const _origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') {
    return { app: { getPath: () => os.tmpdir() } };
  }
  return _origLoad.call(this, request, ...rest);
};

const provider = require('../electron/creative-analysis/local-lab-provider');

function _baseInvocationOpts() {
  // _buildInvocation creates the temp/output/cache dirs as a side-effect, so
  // we hand it a scratch userData root per test.
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-prov-test-'));
  return {
    postUrl: 'https://www.instagram.com/reel/abc/',
    postId: 99,
    jobId: 'job-test-1',
    provider: 'mock',
    maxDurationSec: 60,
    maxFileMb: 100,
    userDataDir,
  };
}

test('_buildInvocation appends --ollama-url <url> when ollamaUrl is provided', () => {
  const opts = _baseInvocationOpts();
  const invocation = provider._buildInvocation({
    ...opts,
    ollamaUrl: 'http://127.0.0.1:54392',
  });
  // Argv must contain the flag *paired* with the URL — `--ollama-url` then
  // the URL as the very next argument. argparse on the Python side requires
  // this exact ordering.
  const idx = invocation.args.indexOf('--ollama-url');
  assert.ok(idx >= 0, 'argv should contain --ollama-url');
  assert.equal(invocation.args[idx + 1], 'http://127.0.0.1:54392',
    'next argv slot after --ollama-url must be the URL');
});

test('_buildInvocation omits --ollama-url entirely when no sidecar URL is given', () => {
  const opts = _baseInvocationOpts();
  const invocation = provider._buildInvocation(opts);
  assert.equal(invocation.args.indexOf('--ollama-url'), -1,
    'argv must NOT carry --ollama-url when ollamaUrl is unset; the Python ' +
    'CLI default must be allowed to take over so dev runs against an ' +
    'externally-managed Ollama still work.');
});

test('_buildInvocation is robust to an empty-string ollamaUrl (treats as unset)', () => {
  const opts = _baseInvocationOpts();
  const invocation = provider._buildInvocation({ ...opts, ollamaUrl: '' });
  assert.equal(invocation.args.indexOf('--ollama-url'), -1,
    'empty-string ollamaUrl should be treated as "no sidecar URL"');
});

test('_buildInvocation preserves all other expected flags when ollamaUrl is added', () => {
  const opts = _baseInvocationOpts();
  const invocation = provider._buildInvocation({
    ...opts,
    ollamaUrl: 'http://127.0.0.1:9999',
  });
  // Spot-check that the existing argv shape isn't mangled by the new flag.
  for (const required of ['--url', '--analysis-preset', '--provider', '--model',
                          '--output-dir', '--temp-dir', '--frame-cache-dir',
                          '--max-duration-sec', '--max-file-mb', '--save-evidence']) {
    assert.ok(invocation.args.includes(required),
      `argv must still contain ${required}`);
  }
});
