'use strict';

// tests/cover-protocol.test.js — 154-6 A1 (covers-as-resources), main-process half.
//
// electron/cover-protocol.js turns a post/release cover into an addressable
// READ-ONLY resource (`sa-cover://<sha1>`) served from a downscaled on-disk
// variant, instead of a full-resolution base64 data URI inlined into every
// render's HTML. Two properties have to hold, and both are pinned here:
//
//   (c) the reader refuses anything that is not a bare, hash-shaped name —
//       `../`, absolute paths, path components, query/fragment smuggling, and
//       non-hex names are all rejected BEFORE a path exists, and the built
//       path is containment-checked afterwards regardless;
//   (d) the downscale honours its long-edge budget AND its byte cap — an
//       encode that would blow the cap is re-encoded, never served oversized.
//
// Plain node: every function under test is pure and takes its Electron
// dependency (nativeImage) by injection, so nothing here boots Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cp = require('../electron/cover-protocol');

const KEY = 'a'.repeat(40);

// ── (c) the protocol refuses everything that is not a bare hash ─────────────

test('cover-protocol: a bare sha1 name parses; the key IS sha1(url)', () => {
  const url = 'https://cdn.example/cover.jpg';
  const key = cp.coverKey(url);
  assert.match(key, /^[0-9a-f]{40}$/);
  assert.equal(cp.coverUrlFor(key), `sa-cover://${key}`);
  assert.equal(cp.parseCoverRequest(`sa-cover://${key}`), key);
  assert.equal(cp.parseCoverRequest(`sa-cover://${key}/`), key, 'a bare trailing slash is still the same name');
});

test('cover-protocol: traversal, absolute paths and non-hash names are refused', () => {
  const refusals = [
    'sa-cover://../../etc/passwd',
    'sa-cover://..',
    'sa-cover://%2e%2e%2f%2e%2e%2fetc%2fpasswd',
    'sa-cover:///etc/passwd',
    'sa-cover://' + KEY + '/../../../etc/passwd',
    'sa-cover://' + KEY + '/other',
    'sa-cover://' + KEY + '?x=../../etc/passwd',
    'sa-cover://' + KEY + '#../../etc',
    'sa-cover://' + KEY.toUpperCase(),
    'sa-cover://not-a-hash',
    'sa-cover://' + 'a'.repeat(39),
    'sa-cover://' + 'a'.repeat(41),
    'sa-cover://',
    'file:///etc/passwd',
    'https://cdn.example/cover.jpg',
    '',
    null,
    undefined,
    42,
  ];
  for (const bad of refusals) {
    assert.equal(cp.parseCoverRequest(bad), null, `refused: ${String(bad)}`);
  }
});

test('cover-protocol: isSafeCoverKey accepts only 40 lowercase hex characters', () => {
  assert.equal(cp.isSafeCoverKey(KEY), true);
  for (const bad of ['', '../' + KEY, KEY + '.jpg', KEY.toUpperCase(), 'z'.repeat(40), null, {}]) {
    assert.equal(cp.isSafeCoverKey(bad), false, `refused: ${String(bad)}`);
  }
});

test('cover-protocol: resolveCoverFile resolves ONLY inside the small-cover dir', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cover-'));
  try {
    const smallDir = cp.smallCoverDir(base);
    fs.mkdirSync(smallDir, { recursive: true });
    fs.writeFileSync(path.join(smallDir, `${KEY}.jpg`), Buffer.from([1, 2, 3]));
    // A file the protocol must never be able to name, one level up.
    fs.writeFileSync(path.join(base, 'secret.txt'), 'not yours');

    const hit = cp.resolveCoverFile(cp.coverUrlFor(KEY), base);
    assert.ok(hit, 'the cached small variant resolves');
    assert.equal(hit.file, path.join(smallDir, `${KEY}.jpg`));
    assert.equal(hit.contentType, 'image/jpeg');
    assert.ok(hit.file.startsWith(path.resolve(smallDir) + path.sep), 'inside the small-cover dir');

    for (const bad of [
      'sa-cover://../secret.txt',
      'sa-cover://../../etc/passwd',
      `sa-cover://${KEY}/../secret.txt`,
      'sa-cover://secret.txt',
    ]) {
      assert.equal(cp.resolveCoverFile(bad, base), null, `refused: ${bad}`);
    }
    // A well-formed name with nothing cached is a miss, not a path escape.
    assert.equal(cp.resolveCoverFile(cp.coverUrlFor('b'.repeat(40)), base), null);
    // No userData dir → nothing resolves.
    assert.equal(cp.resolveCoverFile(cp.coverUrlFor(KEY), ''), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('cover-protocol: a PNG variant resolves with its own content-type', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cover-'));
  try {
    fs.mkdirSync(cp.smallCoverDir(base), { recursive: true });
    fs.writeFileSync(path.join(cp.smallCoverDir(base), `${KEY}.png`), Buffer.from([1]));
    const hit = cp.resolveCoverFile(cp.coverUrlFor(KEY), base);
    assert.equal(hit.contentType, 'image/png');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ── (d) the downscale honours the long-edge budget and the byte cap ─────────

// A stand-in for Electron's nativeImage: records what it was asked to do and
// answers with buffers of a size the test chooses.
function fakeNativeImage({ width, height, jpegSizes = [64], pngSize = 64 }) {
  const calls = { resize: [], toJPEG: [], toPNG: 0 };
  let jpegCall = 0;
  const make = (w, h) => ({
    isEmpty: () => false,
    getSize: () => ({ width: w, height: h }),
    resize: (spec) => { calls.resize.push(spec); return make(spec.width || w, spec.height || h); },
    toJPEG: (q) => {
      calls.toJPEG.push(q);
      const size = jpegSizes[Math.min(jpegCall, jpegSizes.length - 1)];
      jpegCall += 1;
      return Buffer.alloc(size, 1);
    },
    toPNG: () => { calls.toPNG += 1; return Buffer.alloc(pngSize, 2); },
  });
  return { calls, nativeImage: { createFromBuffer: () => make(width, height) } };
}

test('cover-protocol: an oversized image is resized to the long-edge budget', () => {
  const { calls, nativeImage } = fakeNativeImage({ width: 3000, height: 2000 });
  const out = cp.downscaleCoverBuffer(Buffer.from([1, 2, 3]), 'image/jpeg', { nativeImage });
  assert.ok(out, 'a small variant was produced');
  assert.equal(calls.resize.length, 1, 'resized exactly once');
  assert.equal(calls.resize[0].width, cp.COVER_MAX_EDGE, 'the LONG edge is the one clamped');
  assert.equal(cp.COVER_MAX_EDGE, 640);
  assert.equal(out.width, 640);
  assert.equal(out.height, 427, 'aspect ratio preserved');
  assert.equal(out.contentType, 'image/jpeg');
});

test('cover-protocol: a portrait image clamps its height, not its width', () => {
  const rec = fakeNativeImage({ width: 800, height: 4000 });
  const out = cp.downscaleCoverBuffer(Buffer.from([1]), 'image/jpeg', { nativeImage: rec.nativeImage });
  assert.equal(rec.calls.resize.length, 1);
  assert.equal(rec.calls.resize[0].height, cp.COVER_MAX_EDGE);
  assert.equal(rec.calls.resize[0].width, undefined);
  assert.equal(out.height, 640);
  assert.equal(out.width, 128);
});

test('cover-protocol: an image already inside the budget is never resized', () => {
  const rec = fakeNativeImage({ width: 400, height: 300 });
  const out = cp.downscaleCoverBuffer(Buffer.from([1]), 'image/jpeg', { nativeImage: rec.nativeImage });
  assert.equal(rec.calls.resize.length, 0);
  assert.equal(out.width, 400);
  assert.equal(out.height, 300);
});

test('cover-protocol: the byte cap is honoured by RE-ENCODING, never by serving oversized bytes', () => {
  // First encode blows the cap; the retry fits.
  const rec = fakeNativeImage({ width: 3000, height: 3000, jpegSizes: [5 * 1024 * 1024, 900] });
  const out = cp.downscaleCoverBuffer(Buffer.from([1]), 'image/jpeg', { nativeImage: rec.nativeImage, maxBytes: 1024 });
  assert.ok(out);
  assert.ok(out.buffer.length <= 1024, 'never over the cap');
  assert.deepEqual(rec.calls.toJPEG, [80, 55], 'quality was lowered rather than the cap ignored');
});

test('cover-protocol: a PNG over the cap falls back to JPEG', () => {
  const rec = fakeNativeImage({ width: 800, height: 800, pngSize: 4096, jpegSizes: [100] });
  const out = cp.downscaleCoverBuffer(Buffer.from([1]), 'image/png', { nativeImage: rec.nativeImage, maxBytes: 1024 });
  assert.ok(out);
  assert.equal(out.contentType, 'image/jpeg');
  assert.ok(out.buffer.length <= 1024);
});

test('cover-protocol: bytes that cannot fit the cap at all produce NO small variant', () => {
  const rec = fakeNativeImage({ width: 3000, height: 3000, jpegSizes: [5 * 1024 * 1024, 4 * 1024 * 1024] });
  assert.equal(
    cp.downscaleCoverBuffer(Buffer.from([1]), 'image/jpeg', { nativeImage: rec.nativeImage, maxBytes: 1024 }),
    null,
  );
});

test('cover-protocol: undecodable bytes / no nativeImage are a null answer, never a throw', () => {
  assert.equal(cp.downscaleCoverBuffer(Buffer.from([1]), 'image/jpeg', { nativeImage: null }), null);
  assert.equal(cp.downscaleCoverBuffer(null, 'image/jpeg', {}), null);
  const empty = { createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }) };
  assert.equal(cp.downscaleCoverBuffer(Buffer.from([1]), 'image/jpeg', { nativeImage: empty }), null);
  const thrower = { createFromBuffer: () => { throw new Error('nope'); } };
  assert.equal(cp.downscaleCoverBuffer(Buffer.from([1]), 'image/jpeg', { nativeImage: thrower }), null);
});

test('cover-protocol: writeSmallCover only ever writes inside the small-cover dir, and never for a bad key', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cover-'));
  try {
    const written = cp.writeSmallCover(base, KEY, { buffer: Buffer.from([9]), contentType: 'image/jpeg' });
    assert.equal(written, path.join(cp.smallCoverDir(base), `${KEY}.jpg`));
    assert.ok(fs.existsSync(written));
    assert.equal(cp.writeSmallCover(base, '../escape', { buffer: Buffer.from([9]) }), null);
    assert.equal(cp.writeSmallCover(base, KEY, null), null);
    // The ORIGINAL cache is a different directory and is left alone.
    assert.notEqual(cp.originalCoverPath(base, KEY), written);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ── the wiring is registered outside the updater region ────────────────────

test('cover-protocol: main.js registers the scheme before ready and installs it after, outside the UPDATER REGION', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const lines = main.split('\n');
  const start = lines.findIndex((l) => l.includes('UPDATER REGION START'));
  const end = lines.findIndex((l) => l.includes('UPDATER REGION END'));
  assert.ok(start > 0 && end > start, 'the updater region markers are still there');
  const registerAt = lines.findIndex((l) => l.includes('coverProtocol.registerCoverScheme()'));
  const installAt = lines.findIndex((l) => l.includes('coverProtocol.installCoverProtocol('));
  assert.ok(registerAt > 0, 'the scheme is registered');
  assert.ok(installAt > 0, 'the protocol is installed');
  for (const at of [registerAt, installAt]) {
    assert.ok(at < start || at > end, 'the cover wiring lives outside the updater region');
  }
  const readyAt = lines.findIndex((l) => l.includes('app.whenReady()'));
  assert.ok(registerAt < readyAt, 'privileged registration happens before app ready');
  assert.ok(installAt > readyAt, 'protocol.handle happens after app ready');
});
