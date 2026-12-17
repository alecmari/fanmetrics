'use strict';

// fix16 secrets-r1-1: a GitHub personal access token once shipped hardcoded
// (v1.0.3, setFeedURL). The update token is now supplied at runtime
// (FANMETRICS_UPDATE_TOKEN / the secret store). This test fails if any
// TRACKED file in the repo contains a GitHub token pattern again.
//
// Revoking the historic token is an owner action; history is not rewritten.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// Classic tokens: gh{p,o,u,s,r}_ + 36 base62 chars. Fine-grained tokens:
// github_pat_ + 22 base62 + '_' + 59 base62 (matched loosely: 50+ chars).
const TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,})\b/;

function findTokens(text) {
  const m = TOKEN_RE.exec(text);
  return m ? m[0] : null;
}

function trackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return out.split('\0').filter(Boolean);
  } catch (_) {
    return null;
  }
}

test('fix16 secret scan: the pattern catches real-shaped tokens and spares dummies', () => {
  // Built at runtime so this file itself never contains a token.
  const classic = 'ghp' + '_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  const fine = 'github' + '_pat_' + '11ABCDEFG0123456789abc' + '_' + 'x'.repeat(59);
  assert.equal(findTokens(`token: '${classic}'`), classic);
  assert.ok(findTokens(`Authorization: token ${fine}`));
  assert.equal(findTokens("export FANMETRICS_UPDATE_TOKEN='ghp_PROOF_DUMMY_NOT_A_REAL_TOKEN_000000'"), null,
    'documented dummy placeholders stay allowed');
});

test('fix16 secret scan: no tracked file contains a GitHub token', (t) => {
  const files = trackedFiles();
  if (!files) { t.skip('git not available'); return; }
  const hits = [];
  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch (_) { continue; } // deleted in working tree
    if (!st.isFile()) continue;
    const text = fs.readFileSync(abs).toString('latin1');
    if (!/gh[pousr]_|github_pat_/.test(text)) continue;
    const hit = findTokens(text);
    if (hit) hits.push(`${rel}: ${hit.slice(0, 8)}…`);
  }
  assert.deepEqual(hits, [], `GitHub token pattern found in tracked files — remove it and revoke the token:\n${hits.join('\n')}`);
});
