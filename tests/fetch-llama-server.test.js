'use strict';

// Unit tests for build/fetch-llama-server.js. We don't actually hit the
// network here — the goal is to pin the small bits of logic that are easy
// to break in a future refactor: flag parsing, target detection, and the
// shape of the public API.

const test = require('node:test');
const assert = require('node:assert/strict');
const fetcher = require('../build/fetch-llama-server.js');

test('TARGETS exposes mac-arm64 with the expected upstream asset suffix', () => {
  assert.ok(fetcher.TARGETS['mac-arm64']);
  assert.strictEqual(fetcher.TARGETS['mac-arm64'].nodePlatform, 'darwin');
  assert.strictEqual(fetcher.TARGETS['mac-arm64'].nodeArch, 'arm64');
  assert.match(fetcher.TARGETS['mac-arm64'].upstreamAssetSuffix, /macos-arm64/);
  assert.deepStrictEqual(fetcher.TARGETS['mac-arm64'].binaryNames, ['llama-server']);
});

test('DEFAULT_TAG is a non-empty string (so the fetcher always has a fallback tag)', () => {
  assert.strictEqual(typeof fetcher.DEFAULT_TAG, 'string');
  assert.ok(fetcher.DEFAULT_TAG.length > 0);
});

test('_parseFlags collects --key=value pairs and bare boolean flags', () => {
  const parsed = fetcher._parseFlags(['--tag=b1234', '--target=mac-arm64', '--force']);
  assert.deepStrictEqual(parsed, { tag: 'b1234', target: 'mac-arm64', force: true });
});

test('_parseFlags ignores positional non-flag arguments', () => {
  const parsed = fetcher._parseFlags(['extra', '--tag=b1', 'positional']);
  assert.deepStrictEqual(parsed, { tag: 'b1' });
});

test('_detectTargetKey returns mac-arm64 when running on Apple Silicon, null otherwise', () => {
  const detected = fetcher._detectTargetKey();
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    assert.strictEqual(detected, 'mac-arm64');
  } else {
    // Future cross-platform additions to TARGETS will land here; for now
    // the only supported target is mac-arm64.
    assert.strictEqual(detected, null);
  }
});

test('fetchLlamaServer rejects with a clear error for an unknown targetKey', async () => {
  await assert.rejects(
    () => fetcher.fetchLlamaServer({ tag: 'b1234', targetKey: 'foo-bar' }),
    (err) => /Unknown target/i.test(err.message),
  );
});
