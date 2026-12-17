'use strict';

// Pin the preload's hand-duplicated C table against electron/ipc-contract.js.
//
// electron/preload.js runs in a sandbox and cannot require('./ipc-contract'),
// so it carries its own copy of the channel string table. The two MUST stay
// in lockstep — when they drift, the renderer ends up calling
// ipcRenderer.invoke(undefined) which surfaces in Electron 41 as the
// cryptic "Error processing argument at index 1, conversion failure from
// undefined" rather than a useful "channel not registered" error.
//
// This test extracts every "namespace:action" string literal from both
// files and asserts every contract channel is present in preload, and
// every preload channel is present in the contract. Hand-curated rather
// than dynamic to keep the failure message obvious.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function _extractChannelStrings(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  // Match 'namespace:action' or 'namespace:nested:action' — colon-separated
  // strings inside single or double quotes. Excludes comments by relying on
  // the literal not appearing in JSDoc summaries (it does in a couple of
  // places inside JSDoc, but those overlap exactly with declarations).
  const re = /['"]([a-z][a-z0-9-]*:[a-z0-9:_-]+)['"]/gi;
  const out = new Set();
  let m;
  while ((m = re.exec(src)) !== null) {
    const channel = m[1];
    // Filter out URL-ish strings ("http://...") — none should appear in
    // these files but be defensive in case copy/paste of a docstring URL.
    if (/^https?:/i.test(channel)) continue;
    out.add(channel);
  }
  return out;
}

const REPO_ROOT = path.resolve(__dirname, '..');
const CONTRACT_PATH = path.join(REPO_ROOT, 'electron', 'ipc-contract.js');
const PRELOAD_PATH = path.join(REPO_ROOT, 'electron', 'preload.js');

test('every CHANNELS string in ipc-contract.js is mirrored in preload.js', () => {
  const contract = _extractChannelStrings(CONTRACT_PATH);
  const preload = _extractChannelStrings(PRELOAD_PATH);

  // Channels that are defined in the contract but legitimately not used
  // by the renderer (e.g. internal main-side channels). Empty by default;
  // grow only with a documented justification.
  const PRELOAD_EXEMPT = new Set([]);

  const missing = [...contract].filter((ch) => !preload.has(ch) && !PRELOAD_EXEMPT.has(ch));
  assert.deepStrictEqual(
    missing,
    [],
    `\n\n❌ Channels declared in electron/ipc-contract.js but missing from electron/preload.js:\n` +
    `   ${missing.join(', ')}\n\n` +
    `   The preload runs in a sandbox and cannot require() the contract, so its local C\n` +
    `   table must mirror the contract by hand. Add the missing channels to the matching\n` +
    `   namespace block in preload.js.\n`,
  );
});

test('every channel referenced in preload.js is declared in ipc-contract.js', () => {
  const contract = _extractChannelStrings(CONTRACT_PATH);
  const preload = _extractChannelStrings(PRELOAD_PATH);

  const undeclared = [...preload].filter((ch) => !contract.has(ch));
  assert.deepStrictEqual(
    undeclared,
    [],
    `\n\n❌ Channels in electron/preload.js that are not declared in electron/ipc-contract.js:\n` +
    `   ${undeclared.join(', ')}\n\n` +
    `   Either remove the orphan from preload, or add the channel to the contract\n` +
    `   (the contract is the canonical source of truth).\n`,
  );
});

test('regression pin: the five Step-3 MODEL_ channels are present in both files', () => {
  const contract = _extractChannelStrings(CONTRACT_PATH);
  const preload = _extractChannelStrings(PRELOAD_PATH);
  for (const ch of [
    'creative:model:status',
    'creative:model:install',
    'creative:model:cancel',
    'creative:model:uninstall',
    'creative:model:progress',
  ]) {
    assert.ok(contract.has(ch), `contract missing ${ch}`);
    assert.ok(preload.has(ch), `preload missing ${ch}`);
  }
});
