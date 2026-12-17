'use strict';

// Release 18 sync safety net (wave 0): electron/v2/sync/sync-words.js — every
// sharing code a person can meet has a plain-English sentence, and the
// sentences carry no engineering jargon.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { WORDS, WORDS_WARN, GENERIC, wordsFor, hasWords } = require('../electron/v2/sync/sync-words');

const REPO = path.resolve(__dirname, '..');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); } else if (/\.(js|sql)$/.test(e.name)) out.push(p);
  }
  return out;
}

const NEW_CODES = ['E_EDITION_VERIFY', 'E_EDITION_SHRINK', 'E_EDITION_SHRINK_LOCAL', 'E_EDITION_DECLINED', 'E_SNAPSHOT_SKIPPED', 'E_HEALTH_THROTTLED'];

test('every E_EDITION_* / E_IDENTITY_* / E_DEVICE_* code in electron/ and supabase/ has words', () => {
  const found = new Set();
  for (const root of ['electron', 'supabase']) {
    const dir = path.join(REPO, root);
    if (!fs.existsSync(dir)) continue;
    for (const f of walk(dir)) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/'(E_(?:EDITION|IDENTITY|DEVICE)_[A-Z_]+)'/g)) found.add(m[1]);
    }
  }
  // the words module itself names every code; ignore that file's own literals
  const missing = [...found].filter((c) => !hasWords(c)).sort();
  assert.deepEqual(missing, [], `codes with no words: ${missing.join(', ')}`);
  assert.ok(found.size > 40, `expected many codes, found ${found.size}`);
});

test('the safety-net codes have words', () => {
  for (const c of NEW_CODES) assert.ok(hasWords(c), c);
});

// Integrator: every E_DIAG_* / E_HEALTH_* / E_XCHECK_* / E_FLAGS_* code that
// migration 0015 can raise or the diagnostics handlers can answer has words.
test('every server safety-net code (0015) and diagnostics code has words', () => {
  const files = [
    path.join(REPO, 'supabase', 'platform-migrations', '0015_sync_safety.sql'),
    path.join(REPO, 'electron', 'ipc', 'sync-debug-handlers.js'),
    path.join(REPO, 'electron', 'v2', 'sync', 'sync-debug.js'),
    path.join(REPO, 'electron', 'diagnostics-export.js'),
  ];
  const found = new Set();
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\b(E_(?:DIAG|HEALTH|XCHECK|FLAGS)_[A-Z][A-Z_]*)\b/g)) found.add(m[1]);
  }
  for (const c of ['E_DIAG_NOT_ALLOWED', 'E_HEALTH_THROTTLED', 'E_XCHECK_TOO_MANY', 'E_FLAGS_NOT_ADMIN']) assert.ok(found.has(c), `scan found ${c}`);
  const missing = [...found].filter((c) => !hasWords(c)).sort();
  assert.deepEqual(missing, [], `codes with no words: ${missing.join(', ')}`);
});

test('one shrink mapping: the writer shares less (E_EDITION_SHRINK_LOCAL), the reader receives less (E_EDITION_SHRINK)', () => {
  assert.equal(require('../electron/v2/sync/edition-publisher').SHRINK_CODE, 'E_EDITION_SHRINK_LOCAL');
  assert.match(WORDS.E_EDITION_SHRINK_LOCAL, /sharing/i);
  assert.match(WORDS.E_EDITION_SHRINK, /team's update/);
  assert.match(WORDS.E_EDITION_VERIFY, /team's update/);
});

test('words are plain sentences without jargon', () => {
  const JARGON = /\b(partition|partitions|edition|editions|hash|hashes|manifest|schema|seq|sqlite|database|row|rows|table|tables|payload|rpc|rls|token|tokens|null|undefined|sidecar|sha|fk|org|E_[A-Z_]+)\b/i;
  for (const [code, words] of Object.entries(WORDS)) {
    assert.match(code, /^E_[A-Z_]+$/);
    assert.equal(typeof words, 'string', code);
    assert.ok(words.length >= 15 && words.length <= 160, `${code}: length ${words.length}`);
    assert.match(words, /^[A-Z]/, `${code}: starts with a capital`);
    assert.match(words, /[.!]$/, `${code}: ends a sentence`);
    assert.doesNotMatch(words, JARGON, `${code}: "${words}"`);
  }
  assert.doesNotMatch(GENERIC, JARGON);
});

test('wordsFor answers the generic sentence for an unknown code', () => {
  assert.equal(wordsFor('E_EDITION_SHRINK'), WORDS.E_EDITION_SHRINK);
  assert.equal(wordsFor('E_NOPE'), GENERIC);
  assert.equal(wordsFor(undefined), GENERIC);
  assert.equal(wordsFor('constructor'), GENERIC);
  assert.equal(hasWords('toString'), false);
  assert.ok(Object.isFrozen(WORDS));
});

// Verifier D5 (1.8.5): in warn mode the check let the update (or the share)
// through, so the sentence must not say it was "not used" / "held back".
test('warn-mode words: the three safety-net checks say what went through', () => {
  const JARGON = /\b(partition|partitions|edition|editions|hash|hashes|manifest|schema|seq|sqlite|database|row|rows|table|tables|payload|rpc|rls|token|tokens|null|undefined|sidecar|sha|fk|org|E_[A-Z_]+)\b/i;
  assert.deepEqual(Object.keys(WORDS_WARN).sort(), ['E_EDITION_SHRINK', 'E_EDITION_SHRINK_LOCAL', 'E_EDITION_VERIFY']);
  assert.ok(Object.isFrozen(WORDS_WARN));
  for (const [code, words] of Object.entries(WORDS_WARN)) {
    assert.ok(words.length >= 15 && words.length <= 160, `${code}: length ${words.length}`);
    assert.match(words, /^[A-Z]/);
    assert.match(words, /[.!]$/);
    assert.doesNotMatch(words, JARGON, `${code}: "${words}"`);
    assert.doesNotMatch(words, /not used|held back|wasn't kept|was not kept/i, `${code}: warn words never say it was stopped`);
    assert.equal(wordsFor(code, { mode: 'warn' }), words);
    assert.equal(wordsFor(code, { mode: 'enforce' }), WORDS[code], 'enforce: the default sentence');
    assert.equal(wordsFor(code), WORDS[code], 'no mode: the default sentence');
  }
  assert.match(WORDS_WARN.E_EDITION_SHRINK, /was used/);
  assert.match(WORDS_WARN.E_EDITION_VERIFY, /was saved/);
  assert.match(WORDS_WARN.E_EDITION_SHRINK_LOCAL, /shared anyway/);
  assert.equal(wordsFor('E_EDITION_HASH', { mode: 'warn' }), WORDS.E_EDITION_HASH, 'other codes ignore the mode');
  assert.equal(wordsFor('E_NOPE', { mode: 'warn' }), GENERIC);
});
