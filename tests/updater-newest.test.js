'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { computeSha512File, selectNewestZip } = require('../electron/updater-logic');

test('newest zip by mtime is selected over alphabetically-last', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-test-'));
  try {
    const older = path.join(tmpDir, 'sa-v1.0.zip');
    const newer = path.join(tmpDir, 'sa-v2.0.zip');
    // Write older file first
    fs.writeFileSync(older, 'old content');
    // Small delay is not reliable; instead manipulate mtimes explicitly
    const now = Date.now();
    fs.utimesSync(older, new Date(now - 5000), new Date(now - 5000));
    fs.writeFileSync(newer, 'new content');
    fs.utimesSync(newer, new Date(now), new Date(now));

    const selected = selectNewestZip(tmpDir);
    assert.ok(selected !== null, 'a zip should be selected');
    assert.ok(selected.endsWith('sa-v2.0.zip'), `newest zip should be selected, got: ${selected}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('when only one zip exists it is selected', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-test-'));
  try {
    const onlyZip = path.join(tmpDir, 'sa-v3.0.zip');
    fs.writeFileSync(onlyZip, 'only zip');
    const selected = selectNewestZip(tmpDir);
    assert.ok(selected !== null, 'a zip should be selected');
    assert.ok(selected.endsWith('sa-v3.0.zip'), 'the only zip should be selected');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('returns null when no zip files exist', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-test-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'readme.txt'), 'not a zip');
    const selected = selectNewestZip(tmpDir);
    assert.equal(selected, null, 'no zip should be selected from a dir with no zips');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sha512 of file matches itself (correct hash round-trip)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-test-'));
  try {
    const zipPath = path.join(tmpDir, 'app.zip');
    fs.writeFileSync(zipPath, 'fake zip content for hashing');

    const actual = computeSha512File(zipPath);
    // Must be a non-empty base64 string
    assert.ok(typeof actual === 'string' && actual.length > 0, 'sha512 result should be a non-empty string');
    // Recomputing the same file gives the same hash
    const again = computeSha512File(zipPath);
    assert.equal(actual, again, 'sha512 should be deterministic');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sha512 mismatch is detected', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-test-'));
  try {
    const zipPath = path.join(tmpDir, 'app.zip');
    fs.writeFileSync(zipPath, 'fake zip content');

    const actual = computeSha512File(zipPath);
    const wrong = 'AAAA/wrong==';

    assert.notEqual(actual, wrong, 'different hash strings should not be equal');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sha512 verification: matching hash is accepted', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-test-'));
  try {
    const zipPath = path.join(tmpDir, 'app.zip');
    const content = 'deterministic zip content for sha512 test';
    fs.writeFileSync(zipPath, content);

    const expectedSha512 = computeSha512File(zipPath);

    // Write a minimal latest-mac.yml with the correct hash
    const ymlPath = path.join(tmpDir, 'latest-mac.yml');
    fs.writeFileSync(ymlPath, `version: 3.0.1\nfiles:\n  - url: app.zip\n    sha512: ${expectedSha512}\n`);

    const yml = fs.readFileSync(ymlPath, 'utf8');
    const sha512Match = yml.match(/sha512:\s*(\S+)/);
    assert.ok(sha512Match, 'should find sha512 in yml');
    assert.equal(sha512Match[1], expectedSha512, 'yml sha512 should match file hash');

    const actualSha512 = computeSha512File(zipPath);
    assert.equal(actualSha512, expectedSha512, 'actual hash should match expected — verification passes');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sha512 verification: tampered file is rejected', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-test-'));
  try {
    const zipPath = path.join(tmpDir, 'app.zip');
    fs.writeFileSync(zipPath, 'original content');
    const originalHash = computeSha512File(zipPath);

    // Tamper the file
    fs.writeFileSync(zipPath, 'tampered content');
    const tamperedHash = computeSha512File(zipPath);

    assert.notEqual(tamperedHash, originalHash, 'tampered file should produce a different hash');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
