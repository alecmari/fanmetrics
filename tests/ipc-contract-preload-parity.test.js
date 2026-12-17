'use strict';

// Pin the sandboxed preload's local channel table to the canonical contract.
// The preload cannot require electron/ipc-contract.js, so this test inspects
// both object literals directly and compares their channel strings.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const CONTRACT_PATH = path.join(REPO_ROOT, 'electron', 'ipc-contract.js');
const PRELOAD_PATH = path.join(REPO_ROOT, 'electron', 'preload.js');

function _extractObjectLiteral(source, declaration) {
  const marker = `const ${declaration} = Object.freeze({`;
  const markerStart = source.indexOf(marker);
  assert.notEqual(markerStart, -1, `could not find ${declaration} table`);

  const openBrace = markerStart + marker.length - 1;
  let depth = 0;

  for (let index = openBrace; index < source.length; index += 1) {
    const character = source[index];

    if (character === '/' && source[index + 1] === '/') {
      index = source.indexOf('\n', index + 2);
      if (index === -1) break;
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      index = source.indexOf('*/', index + 2);
      if (index === -1) break;
      index += 1;
      continue;
    }
    if (character === "'" || character === '"' || character === '`') {
      const quote = character;
      for (index += 1; index < source.length; index += 1) {
        if (source[index] === '\\') {
          index += 1;
          continue;
        }
        if (source[index] === quote) break;
      }
      continue;
    }

    if (character === '{') depth += 1;
    if (character === '}' && --depth === 0) return source.slice(openBrace, index + 1);
  }

  assert.fail(`${declaration} table is not a balanced object literal`);
}

function _extractQuotedLiterals(objectLiteral) {
  const literals = [];

  for (let index = 0; index < objectLiteral.length; index += 1) {
    const character = objectLiteral[index];

    if (character === '/' && objectLiteral[index + 1] === '/') {
      index = objectLiteral.indexOf('\n', index + 2);
      if (index === -1) break;
      continue;
    }
    if (character === '/' && objectLiteral[index + 1] === '*') {
      index = objectLiteral.indexOf('*/', index + 2);
      if (index === -1) break;
      index += 1;
      continue;
    }
    if (character !== "'" && character !== '"') continue;

    const quote = character;
    const start = index + 1;
    for (index += 1; index < objectLiteral.length; index += 1) {
      if (objectLiteral[index] === '\\') {
        index += 1;
        continue;
      }
      if (objectLiteral[index] === quote) {
        literals.push(objectLiteral.slice(start, index));
        break;
      }
    }
  }

  return literals;
}

function _readChannelTable(filePath, declaration) {
  const source = fs.readFileSync(filePath, 'utf8');
  const literals = _extractQuotedLiterals(_extractObjectLiteral(source, declaration));
  return { literals, channels: new Set(literals) };
}

test('ipc contract and sandboxed preload channel tables have byte-level set parity', () => {
  const contract = _readChannelTable(CONTRACT_PATH, 'CHANNELS');
  const preload = _readChannelTable(PRELOAD_PATH, 'C');
  const contractOnly = [...contract.channels].filter((channel) => !preload.channels.has(channel)).sort();
  const preloadOnly = [...preload.channels].filter((channel) => !contract.channels.has(channel)).sort();
  const duplicateContract = contract.literals.filter((channel, index) => contract.literals.indexOf(channel) !== index);
  const duplicatePreload = preload.literals.filter((channel, index) => preload.literals.indexOf(channel) !== index);

  assert.deepStrictEqual(
    { contractOnly, preloadOnly },
    { contractOnly: [], preloadOnly: [] },
    `channel parity diff\ncontract-only (missing from preload):\n${contractOnly.join('\n')}` +
    `\npreload-only (missing from contract):\n${preloadOnly.join('\n')}`,
  );
  assert.deepStrictEqual(duplicateContract, [], 'duplicate channel in contract table');
  assert.deepStrictEqual(duplicatePreload, [], 'duplicate channel in preload table');
});
