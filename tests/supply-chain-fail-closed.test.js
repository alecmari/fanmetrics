'use strict';

// S-02 / P0-09 + N-05 — the build-time artifact supply chain must fail CLOSED.
//
// Acceptance is behavioral, not grep-able: the CLI entrypoints must exit
// NON-ZERO on the distribution path when a hash is blank, missing, or
// malformed, and the developer escape hatch must be REFUSED there.
//
// Every case below is hermetic. Pins are resolved BEFORE any network I/O, so a
// refusal happens without a single byte being fetched; the positive cases only
// exercise the preflight function, never a download.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const REPO_ROOT = path.resolve(__dirname, '..');

const mediaTools = require('../build/fetch-media-tools.js');
const llamaFetcher = require('../build/fetch-llama-server.js');
const labVendor = require('../build/fetch-lab-vendor.js');
const supplyChain = require('../build/supply-chain.js');

// Run a fetcher CLI with a scrubbed environment so an ambient pin or escape var
// on the developer's machine can never make a negative test pass.
const SCRUBBED = [
  'FANMETRICS_DISTRIBUTION_BUILD',
  'MEDIA_TOOLS_SHA256_FFMPEG', 'MEDIA_TOOLS_SHA256_FFPROBE', 'MEDIA_TOOLS_ALLOW_UNPINNED',
  'MEDIA_TOOLS_VERSION',
  'LLAMA_SERVER_SHA256', 'LLAMA_SERVER_ALLOW_UNPINNED', 'LLAMA_SERVER_TAG',
  'YT_DLP_VERSION', 'LAB_VENDOR_ALLOW_UNPINNED',
];

function runCli(script, args, env = {}) {
  const childEnv = { ...process.env };
  for (const k of SCRUBBED) delete childEnv[k];
  Object.assign(childEnv, env);
  return spawnSync(process.execPath, [path.join(REPO_ROOT, 'build', script), ...args], {
    env: childEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

// In-process env juggling for the preflight-function tests.
function withEnv(overrides, fn) {
  const saved = {};
  for (const k of SCRUBBED) { saved[k] = process.env[k]; delete process.env[k]; }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(overrides)) delete process.env[k];
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

// ---------------------------------------------------------------------------
// NEGATIVE BUILD TEST — media tools (an unpinned version such as 0.0.0 must fail closed)
// ---------------------------------------------------------------------------

test('NEGATIVE BUILD: media-tools CLI exits non-zero on the distribution path with no pin', () => {
  const res = runCli('fetch-media-tools.js', ['--target=mac-arm64', '--version=0.0.0', '--distribution']);
  assert.notStrictEqual(res.status, 0, 'unpinned distribution fetch must exit non-zero');
  assert.match(res.stderr, /DISTRIBUTION build/i);
  assert.match(res.stderr, /no SHA256 pin/i);
  // Fail-closed BEFORE the network: nothing was downloaded.
  assert.doesNotMatch(res.stdout, /downloading https/i);
});

test('NEGATIVE BUILD: a BLANK hash is treated as missing, not as a pass', () => {
  const res = runCli('fetch-media-tools.js', ['--target=mac-arm64', '--version=0.0.0', '--distribution'], {
    MEDIA_TOOLS_SHA256_FFMPEG: '   ',
    MEDIA_TOOLS_SHA256_FFPROBE: '',
  });
  assert.notStrictEqual(res.status, 0, 'blank hash must not satisfy the pin requirement');
  assert.match(res.stderr, /no SHA256 pin/i);
});

test('NEGATIVE BUILD: a MALFORMED hash is refused outright (never downgraded to "unpinned")', () => {
  const res = runCli('fetch-media-tools.js', ['--target=mac-arm64', '--version=0.0.0'], {
    MEDIA_TOOLS_SHA256_FFMPEG: 'deadbeef',
    MEDIA_TOOLS_ALLOW_UNPINNED: '1', // dev opt-in must NOT rescue a bad pin
  });
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /Malformed SHA256 pin/i);
});

test('NEGATIVE BUILD: the dev escape hatch is REFUSED when packaging', () => {
  const res = runCli('fetch-media-tools.js', ['--target=mac-arm64', '--version=0.0.0', '--distribution'], {
    MEDIA_TOOLS_ALLOW_UNPINNED: '1',
  });
  assert.notStrictEqual(res.status, 0, 'escape hatch must not unlock a distribution build');
  assert.match(res.stderr, /MEDIA_TOOLS_ALLOW_UNPINNED is set, but this is a DISTRIBUTION build/i);
});

test('the dev escape hatch is also refused when distribution comes from the ENV, not the flag', () => {
  const res = runCli('fetch-media-tools.js', ['--target=mac-arm64', '--version=0.0.0'], {
    FANMETRICS_DISTRIBUTION_BUILD: '1',
    MEDIA_TOOLS_ALLOW_UNPINNED: '1',
  });
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /DISTRIBUTION build/i);
});

test('media-tools: developer trees fail closed by default and only proceed on explicit opt-in', () => {
  withEnv({}, () => {
    assert.throws(
      () => mediaTools.assertMediaToolPins({ version: '0.0.0', targetKey: 'mac-arm64', distribution: false }),
      /no SHA256 pin is configured/i,
      'dev path must fail closed without an explicit opt-in',
    );
  });
  withEnv({ MEDIA_TOOLS_ALLOW_UNPINNED: '1' }, () => {
    const out = mediaTools.assertMediaToolPins({ version: '0.0.0', targetKey: 'mac-arm64', distribution: false });
    assert.strictEqual(out.distribution, false);
    assert.strictEqual(out.pins.ffmpeg, null, 'an opted-in dev fetch carries no enforceable pin');
  });
});

test('media-tools: a well-formed env pin satisfies the distribution path', () => {
  const hex = 'a'.repeat(64);
  withEnv({ MEDIA_TOOLS_SHA256_FFMPEG: `sha256:${hex.toUpperCase()}`, MEDIA_TOOLS_SHA256_FFPROBE: hex }, () => {
    const out = mediaTools.assertMediaToolPins({ version: '0.0.0', targetKey: 'mac-arm64', distribution: true });
    assert.strictEqual(out.distribution, true);
    assert.strictEqual(out.pins.ffmpeg, hex, 'sha256: prefix and case are normalized');
    assert.strictEqual(out.pins.ffprobe, hex);
  });
});

test('media-tools: EXPECTED_SHA256 holds the published ffmpeg-static b6.1.1 release digests (no self-minted pins)', () => {
  const t = mediaTools.EXPECTED_SHA256['6.1.1'];
  assert.strictEqual(mediaTools.DEFAULT_VERSION, '6.1.1');
  assert.deepStrictEqual(t['mac-arm64'], {
    ffmpeg: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
    ffprobe: 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be',
  });
  assert.deepStrictEqual(t['mac-x64'], {
    ffmpeg: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
    ffprobe: 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186',
  });
  assert.strictEqual(
    mediaTools._assetUrl('6.1.1', 'ffmpeg', 'arm64'),
    'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64.gz',
  );
});

test('media-tools: the pinned version satisfies the distribution path with no env override', () => {
  withEnv({}, () => {
    const out = mediaTools.assertMediaToolPins({ version: '6.1.1', targetKey: 'mac-arm64', distribution: true });
    assert.strictEqual(out.pins.ffmpeg, mediaTools.EXPECTED_SHA256['6.1.1']['mac-arm64'].ffmpeg);
    assert.strictEqual(out.pins.ffprobe, mediaTools.EXPECTED_SHA256['6.1.1']['mac-arm64'].ffprobe);
  });
});

// ---------------------------------------------------------------------------
// NEGATIVE BUILD TEST — llama-server
// ---------------------------------------------------------------------------

test('NEGATIVE BUILD: llama-server CLI exits non-zero for an unpinned tag on the distribution path', () => {
  const res = runCli('fetch-llama-server.js', ['--target=mac-arm64', '--tag=b0000', '--distribution']);
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /no SHA256 pin/i);
  assert.doesNotMatch(res.stdout, /downloading https/i, 'must refuse before the download');
});

test('NEGATIVE BUILD: llama-server refuses the dev escape hatch when packaging', () => {
  const res = runCli('fetch-llama-server.js', ['--target=mac-arm64', '--distribution'], {
    LLAMA_SERVER_ALLOW_UNPINNED: '1',
  });
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /LLAMA_SERVER_ALLOW_UNPINNED is set, but this is a DISTRIBUTION build/i);
  assert.doesNotMatch(res.stdout, /downloading https/i);
});

test('llama-server: the shipped tag IS pinned, so the distribution preflight passes', () => {
  withEnv({}, () => {
    const out = llamaFetcher.assertLlamaServerPin({
      tag: llamaFetcher.DEFAULT_TAG, targetKey: 'mac-arm64', distribution: true,
    });
    assert.strictEqual(out.assetName, `llama-${llamaFetcher.DEFAULT_TAG}-bin-macos-arm64.tar.gz`);
    assert.match(out.pin, /^[0-9a-f]{64}$/);
  });
});

test('llama-server: every pinned digest is a well-formed sha256', () => {
  const table = llamaFetcher.EXPECTED_SHA256;
  const tags = Object.keys(table);
  assert.ok(tags.length > 0, 'the pin table must not be empty');
  assert.ok(tags.includes(llamaFetcher.DEFAULT_TAG), 'DEFAULT_TAG must be pinned');
  for (const tag of tags) {
    for (const [asset, digest] of Object.entries(table[tag])) {
      assert.match(digest, /^[0-9a-f]{64}$/, `${tag}/${asset} is not a sha256`);
    }
  }
});

// ---------------------------------------------------------------------------
// NEGATIVE BUILD TEST — lab vendor (yt-dlp)
// ---------------------------------------------------------------------------

test('NEGATIVE BUILD: lab-vendor refuses `latest` (an unpinned resolve cannot be hashed)', () => {
  const res = runCli('fetch-lab-vendor.js', ['--version=latest']);
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /refusing to install yt-dlp at "latest"/i);
});

test('NEGATIVE BUILD: lab-vendor refuses a version with no pinned PyPI digests', () => {
  const res = runCli('fetch-lab-vendor.js', ['--version=2000.1.1', '--distribution']);
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /no SHA256 pin/i);
});

test('NEGATIVE BUILD: lab-vendor refuses a non-exact specifier', () => {
  const res = runCli('fetch-lab-vendor.js', ['--version=>=2025.1.15']);
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /not an exact release version/i);
});

test('NEGATIVE BUILD: lab-vendor refuses the dev escape hatch when packaging', () => {
  const res = runCli('fetch-lab-vendor.js', ['--version=2000.1.1', '--distribution'], {
    LAB_VENDOR_ALLOW_UNPINNED: '1',
  });
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /LAB_VENDOR_ALLOW_UNPINNED is set, but this is a DISTRIBUTION build/i);
});

test('lab-vendor: the default version is exact and hash-pinned', () => {
  assert.notStrictEqual(labVendor.DEFAULT_YT_DLP_VERSION, 'latest');
  assert.match(labVendor.DEFAULT_YT_DLP_VERSION, /^\d{4}\.\d{1,2}\.\d{1,2}$/);
  withEnv({}, () => {
    const out = labVendor.assertLabVendorPins({ distribution: true });
    assert.strictEqual(out.version, labVendor.DEFAULT_YT_DLP_VERSION);
    assert.ok(Array.isArray(out.hashes) && out.hashes.length >= 1);
    for (const h of out.hashes) assert.match(h, /^sha256:[0-9a-f]{64}$/);
  });
});

test('lab-vendor: the generated requirements file pins the version AND every digest', () => {
  const version = labVendor.DEFAULT_YT_DLP_VERSION;
  const hashes = labVendor.YT_DLP_HASHES[version];
  const rendered = labVendor._renderRequirements(version, hashes);
  assert.match(rendered, new RegExp(`^yt-dlp==${version.replace(/\./g, '\\.')} \\\\$`, 'm'));
  for (const h of hashes) assert.ok(rendered.includes(`--hash=${h}`), `missing ${h}`);
  // Line continuations must be well-formed or pip parses the file wrong.
  const lines = rendered.trimEnd().split('\n');
  assert.ok(!lines[lines.length - 1].endsWith('\\'), 'the last hash line must not dangle a continuation');
});

test('lab-vendor: the hash-pinned pip argv actually carries --require-hashes', () => {
  // Behavioural, not a source grep. The previous form asserted that the string
  // "'--require-hashes'" appeared somewhere in the file, which stayed green
  // both when the flag was deleted from the argv (surviving only in a comment)
  // and when the whole hash-pinned branch was disabled.
  const hashes = labVendor.YT_DLP_HASHES[labVendor.DEFAULT_YT_DLP_VERSION];
  const argv = labVendor._buildPipArgs({ hashes, reqPath: '/tmp/req.txt' });
  assert.ok(Array.isArray(argv), 'the argv builder must return an array');
  const flagAt = argv.indexOf('--require-hashes');
  assert.ok(flagAt > -1, 'the hash-pinned pip path must pass --require-hashes');

  // -r must name the generated requirements file, and it must follow the flag:
  // pip applies --require-hashes to the requirements it is given.
  const rAt = argv.indexOf('-r');
  assert.ok(rAt > flagAt, '--require-hashes must precede the -r it governs');
  assert.strictEqual(argv[rAt + 1], '/tmp/req.txt', '-r must name the generated requirements file');
  assert.ok(argv.includes('--no-compile'), '.pyc generation stays off so the vendored tree is reproducible');

  // THE mutation this must catch: neutering the caller's `if (hashes)` branch
  // leaves reqPath null while digests are still pinned. That must THROW, not
  // silently degrade to an unpinned install.
  assert.throws(
    () => labVendor._buildPipArgs({ hashes, reqPath: null, spec: 'yt-dlp==2025.1.1' }),
    /refusing to build an unpinned pip invocation/,
    'pinned digests + no requirements file must fail closed',
  );

  // The dev branch is the ONLY one allowed to omit the flag, and it must never
  // smuggle in a requirements file.
  const devArgv = labVendor._buildPipArgs({ hashes: null, spec: 'yt-dlp==2025.1.1' });
  assert.ok(!devArgv.includes('--require-hashes'), 'the dev branch is the unpinned one by definition');
  assert.ok(!devArgv.includes('-r'), 'the dev branch must not reference a requirements file');
  assert.ok(devArgv.includes('yt-dlp==2025.1.1'), 'the dev branch installs the requested spec');

  // Neither branch may fall through to an unpinned, unversioned install.
  assert.throws(() => labVendor._buildPipArgs({}), /unpinned install still requires an exact spec/);
  for (const argvSet of [argv, devArgv]) {
    assert.ok(!argvSet.includes('latest'), 'no `latest` may reach the pip argv');
    assert.ok(!argvSet.includes('yt-dlp'), 'a bare unversioned package name must never be installed');
  }
});

test('lab-vendor: the production path hands `hashes` to the argv builder, not a pre-made choice', () => {
  // Sol finding: testing the helper in isolation proved nothing about whether
  // production reaches it. The builder now takes `hashes` itself, so there is
  // exactly one call site and it must forward the digests.
  const src = fs.readFileSync(path.join(REPO_ROOT, 'build', 'fetch-lab-vendor.js'), 'utf8');
  const callSites = src
    .split('\n')
    .filter((l) => l.includes('_buildPipArgs({'))
    .filter((l) => !/^\s*(function|\/\/|\*)/.test(l)); // drop the definition and comments
  assert.strictEqual(callSites.length, 1, `exactly one production call site, got: ${JSON.stringify(callSites)}`);
  assert.ok(
    /_buildPipArgs\(\{\s*hashes\s*,/.test(callSites[0]),
    'the call site must forward `hashes` so the pin requirement cannot be dropped upstream',
  );
});

// ---------------------------------------------------------------------------
// Shared policy primitives
// ---------------------------------------------------------------------------

test('parseDigest: null for missing/blank, normalized for good, throws for garbage', () => {
  assert.strictEqual(supplyChain.parseDigest(undefined, 'x'), null);
  assert.strictEqual(supplyChain.parseDigest('', 'x'), null);
  assert.strictEqual(supplyChain.parseDigest('   ', 'x'), null);
  const hex = 'b'.repeat(64);
  assert.strictEqual(supplyChain.parseDigest(hex.toUpperCase(), 'x'), hex);
  assert.strictEqual(supplyChain.parseDigest(`sha256:${hex}`, 'x'), hex);
  assert.throws(() => supplyChain.parseDigest('not-a-hash', 'x'), /Malformed SHA256 pin/);
  assert.throws(() => supplyChain.parseDigest('a'.repeat(63), 'x'), /Malformed SHA256 pin/);
  assert.throws(() => supplyChain.parseDigest('TODO', 'x'), /Malformed SHA256 pin/);
});

test('isDistributionBuild: explicit caller flag beats the environment', () => {
  withEnv({ FANMETRICS_DISTRIBUTION_BUILD: '1' }, () => {
    assert.strictEqual(supplyChain.isDistributionBuild({}), true);
    assert.strictEqual(supplyChain.isDistributionBuild({ distribution: false }), false);
  });
  withEnv({}, () => {
    assert.strictEqual(supplyChain.isDistributionBuild({}), false);
    assert.strictEqual(supplyChain.isDistributionBuild({ distribution: true }), true);
  });
});

test('verifyDownload deletes the artifact and throws when the digest does not match', async () => {
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-verify-'));
  const file = path.join(dir, 'artifact.bin');
  fs.writeFileSync(file, 'tampered payload');
  await assert.rejects(
    () => supplyChain.verifyDownload({
      filePath: file, expected: 'c'.repeat(64), label: 'artifact.bin', subsystem: 'test',
    }),
    (err) => err.code === 'SUPPLY_CHAIN_DIGEST_MISMATCH' && /integrity check FAILED/i.test(err.message),
  );
  assert.strictEqual(fs.existsSync(file), false, 'a rejected artifact must not be left on disk');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// sha256Tree — the staged-tree digest
//
// A pin describes the DOWNLOADED ARCHIVE, and the archive is deleted once it
// has been extracted. So the pin can never be compared against the staged tree,
// and before this existed a marker whose archive digest matched the pin was
// treated as proof about bytes nobody had hashed. These tests assert the digest
// actually detects the tampering it exists for — each one is an attack, not a
// property check.
// ---------------------------------------------------------------------------

function _tree(spec) {
  const os = require('os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-tree-'));
  for (const [rel, value] of Object.entries(spec)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (value && value.symlink) fs.symlinkSync(value.symlink, abs);
    else fs.writeFileSync(abs, value);
  }
  return root;
}

test('sha256Tree: identical trees digest identically; any content change does not', async () => {
  const a = _tree({ 'bin/tool': 'AAAA', 'lib/x.dylib': 'BBBB', 'LICENSE': 'MIT' });
  const b = _tree({ 'bin/tool': 'AAAA', 'lib/x.dylib': 'BBBB', 'LICENSE': 'MIT' });
  const c = _tree({ 'bin/tool': 'EVIL', 'lib/x.dylib': 'BBBB', 'LICENSE': 'MIT' });

  const da = await supplyChain.sha256Tree(a);
  assert.match(da, /^[0-9a-f]{64}$/, 'digest must be lowercase hex sha256');
  assert.strictEqual(da, await supplyChain.sha256Tree(b), 'identical trees must agree');
  assert.notStrictEqual(da, await supplyChain.sha256Tree(c), 'a changed byte must change the digest');

  // THE attack this exists for: swap a staged binary in place, change nothing else.
  fs.writeFileSync(path.join(a, 'bin', 'tool'), 'EVIL');
  assert.notStrictEqual(da, await supplyChain.sha256Tree(a), 'in-place tampering must be detected');

  for (const d of [a, b, c]) fs.rmSync(d, { recursive: true, force: true });
});

test('sha256Tree: detects added, removed, renamed and re-typed entries', async () => {
  const base = { 'bin/tool': 'AAAA', 'lib/x.dylib': 'BBBB' };
  const root = _tree(base);
  const original = await supplyChain.sha256Tree(root);

  fs.writeFileSync(path.join(root, 'bin', 'extra'), 'CCCC');
  assert.notStrictEqual(original, await supplyChain.sha256Tree(root), 'an added file must change the digest');
  fs.rmSync(path.join(root, 'bin', 'extra'));
  assert.strictEqual(original, await supplyChain.sha256Tree(root), 'removing it again must restore the digest');

  fs.rmSync(path.join(root, 'lib', 'x.dylib'));
  assert.notStrictEqual(original, await supplyChain.sha256Tree(root), 'a removed file must change the digest');

  // A rename moves identical bytes to a new path: the path is folded in, so the
  // digest must still change.
  const renamed = _tree({ 'bin/tool': 'AAAA', 'lib/renamed.dylib': 'BBBB' });
  assert.notStrictEqual(original, await supplyChain.sha256Tree(renamed), 'a rename must change the digest');

  // A symlink must not be interchangeable with a regular file holding the
  // link's target path as its content.
  const asLink = _tree({ 'bin/tool': 'AAAA', 'lib/x.dylib': { symlink: 'real.dylib' } });
  const asFile = _tree({ 'bin/tool': 'AAAA', 'lib/x.dylib': 'real.dylib' });
  assert.notStrictEqual(
    await supplyChain.sha256Tree(asLink),
    await supplyChain.sha256Tree(asFile),
    'a symlink and a file with the same content must not collide',
  );

  for (const d of [root, renamed, asLink, asFile]) fs.rmSync(d, { recursive: true, force: true });
});

test('sha256Tree: folds in the executable bit and the symlink target', async () => {
  const root = _tree({ 'bin/tool': 'AAAA' });
  const exe = path.join(root, 'bin', 'tool');
  fs.chmodSync(exe, 0o644);
  const notExec = await supplyChain.sha256Tree(root);
  fs.chmodSync(exe, 0o755);
  assert.notStrictEqual(notExec, await supplyChain.sha256Tree(root), 'chmod +x is a real change to a staged binary');

  // Retargeting a symlink changes nothing about file contents.
  const l1 = _tree({ 'lib/link': { symlink: 'a.dylib' } });
  const l2 = _tree({ 'lib/link': { symlink: 'b.dylib' } });
  assert.notStrictEqual(
    await supplyChain.sha256Tree(l1),
    await supplyChain.sha256Tree(l2),
    'a retargeted symlink must change the digest',
  );

  for (const d of [root, l1, l2]) fs.rmSync(d, { recursive: true, force: true });
});

test('sha256Tree: the encoding is injective — delimiters in names cannot forge a match', async () => {
  // A delimiter-terminated fold is not injective when the fields are arbitrary
  // byte strings. With newline framing these two DIFFERENT trees folded to the
  // same bytes: symlinks a->"x\nb", c->"d"  vs  a->"x", "b\nc"->"d".
  const a = _tree({ a: { symlink: 'x\nb' }, c: { symlink: 'd' } });
  const b = _tree({ a: { symlink: 'x' }, 'b\nc': { symlink: 'd' } });
  assert.notStrictEqual(
    await supplyChain.sha256Tree(a), await supplyChain.sha256Tree(b),
    'a newline in a symlink target must not be able to impersonate a record boundary',
  );

  // Same attack through a FILE NAME rather than a link target.
  const c = _tree({ 'x\ny': 'A', z: 'B' });
  const d = _tree({ x: 'A', 'y\nz': 'B' });
  assert.notStrictEqual(await supplyChain.sha256Tree(c), await supplyChain.sha256Tree(d));

  for (const t of [a, b, c, d]) fs.rmSync(t, { recursive: true, force: true });
});

test('sha256Tree: directory structure is part of the digest', async () => {
  // Traversing a directory without folding it in means adding or removing an
  // empty one is invisible, and two structurally different trees collide.
  const flat = _tree({ 'f.txt': 'x' });
  const nested = _tree({ 'f.txt': 'x' });
  fs.mkdirSync(path.join(nested, 'empty'));
  assert.notStrictEqual(
    await supplyChain.sha256Tree(flat), await supplyChain.sha256Tree(nested),
    'an added empty directory must change the digest',
  );
  for (const t of [flat, nested]) fs.rmSync(t, { recursive: true, force: true });
});

test('sha256Tree: refuses a symlinked root instead of hashing through it', async () => {
  const os = require('os');
  const real = _tree({ f: 'x' });
  const link = path.join(os.tmpdir(), `sc-tree-link-${process.pid}-${Date.now()}`);
  fs.rmSync(link, { force: true });
  fs.symlinkSync(real, link);
  // Hashing through the link would attest to bytes at a path the digest does
  // not name — the whole point of the primitive is that it never follows links.
  await assert.rejects(
    () => supplyChain.sha256Tree(link),
    (err) => err.code === 'SUPPLY_CHAIN_TREE_ROOT_SYMLINK',
  );
  fs.rmSync(link, { force: true });
  fs.rmSync(real, { recursive: true, force: true });
});

test('sha256Tree: refuses an unsupported entry type rather than ignoring it', async () => {
  const { execFileSync } = require('child_process');
  const root = _tree({ 'f.txt': 'x' });
  try {
    execFileSync('mkfifo', [path.join(root, 'pipe')]);
  } catch (_) {
    fs.rmSync(root, { recursive: true, force: true });
    return; // no mkfifo on this host
  }
  // Ignoring a FIFO/socket/device would let one appear in a staged tree WITHOUT
  // changing the digest — the opposite of fail-closed.
  await assert.rejects(
    () => supplyChain.sha256Tree(root),
    (err) => err.code === 'SUPPLY_CHAIN_TREE_UNSUPPORTED_ENTRY',
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test('sha256Tree: honours skip, and returns null for a missing tree', async () => {
  const root = _tree({
    'bin/tool': 'AAAA',
    '.fetch-marker.json': '{"stagedDigest":"x"}',
    'pkg/__pycache__/mod.cpython-311.pyc': 'BYTECODE',
    'pkg/mod.pyc': 'BYTECODE',
  });
  const skip = (rel, dirent) => (
    rel === supplyChain.STAGE_MARKER
    || (dirent.isDirectory() && dirent.name === '__pycache__')
    || rel.endsWith('.pyc')
  );
  const withSkip = await supplyChain.sha256Tree(root, { skip });

  // Rewriting a skipped entry must not move the digest — otherwise writing the
  // marker would invalidate the digest the marker records, and running the lab
  // (which emits .pyc into the vendored tree) would look like tampering.
  fs.writeFileSync(path.join(root, '.fetch-marker.json'), '{"stagedDigest":"totally-different"}');
  fs.writeFileSync(path.join(root, 'pkg', '__pycache__', 'mod.cpython-311.pyc'), 'RECOMPILED');
  assert.strictEqual(withSkip, await supplyChain.sha256Tree(root, { skip }), 'skipped entries must not affect the digest');

  // But a skip must not blind the digest to real files beside them.
  fs.writeFileSync(path.join(root, 'pkg', 'real.py'), 'code');
  assert.notStrictEqual(withSkip, await supplyChain.sha256Tree(root, { skip }), 'a real file must still be seen');

  assert.strictEqual(await supplyChain.sha256Tree(path.join(root, 'nope')), null, 'a missing tree is null, not a throw');
  fs.rmSync(root, { recursive: true, force: true });
});

test('every fetcher records a staged digest and re-checks it before reuse', () => {
  // The three fetchers cannot be run here (they hit the network), so assert the
  // wiring: each must WRITE stagedDigest into its marker and READ it back on
  // the reuse path. A fetcher that only writes it has recorded evidence nobody
  // ever checks.
  for (const f of ['fetch-llama-server.js', 'fetch-media-tools.js', 'fetch-lab-vendor.js']) {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'build', f), 'utf8');
    assert.ok(/stagedDigest:[^\n]*sha256Tree\(/.test(src), `${f} must record a staged-tree digest`);
    assert.ok(/=== marker\.stagedDigest/.test(src), `${f} must compare the staged digest before reuse`);
    assert.ok(/stagedIntact === true/.test(src), `${f} must require the staged digest to match on the distribution path`);
  }
});

test('lab-vendor prunes Python bytecode rather than excluding it from the digest', () => {
  // An earlier version skipped __pycache__/*.pyc so a developer running the lab
  // would not trigger a re-install loop. That was a hole: .pyc files are
  // executable import inputs and ARE packaged, so anything the digest skipped
  // could be swapped for malicious bytecode with the tree still counting as
  // intact. They must be pruned (regenerable, so deletion is always safe), never
  // skipped.
  const src = fs.readFileSync(path.join(REPO_ROOT, 'build', 'fetch-lab-vendor.js'), 'utf8');
  const skipDef = /const _skipVendorNoise = [^\n]*\n/.exec(src);
  assert.ok(skipDef, 'the skip predicate must exist');
  assert.ok(
    !/__pycache__|\.pyc/.test(skipDef[0]),
    'the digest skip predicate must NOT exclude bytecode — that is the hole',
  );
  assert.ok(/function _pruneBytecode\(/.test(src), 'bytecode must be pruned');
  // Pruned on BOTH paths: before the reuse comparison and before the digest is
  // recorded. Pruning only one leaves the other able to disagree.
  const pruneCalls = (src.match(/_pruneBytecode\(VENDOR_DIR\)/g) || []).length;
  assert.strictEqual(pruneCalls, 2, 'prune before the reuse check AND before recording the digest');
});

// ---------------------------------------------------------------------------
// beforeBuild wiring — packaging is ALWAYS the distribution path
// ---------------------------------------------------------------------------

test('beforeBuild marks every fetch as a distribution build', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'build', 'beforeBuild.js'), 'utf8');
  const calls = src.match(/await fetch(LlamaServer|MediaTools|LabVendor)\(\{[^}]*\}\)/g) || [];
  assert.strictEqual(calls.length, 3, 'expected exactly three artifact fetches in beforeBuild');
  for (const call of calls) {
    assert.match(call, /distribution:\s*true/, `packaging fetch is not on the distribution path: ${call}`);
  }
});

// ---------------------------------------------------------------------------
// N-05 — the release gate must run on a Node that can load node:sqlite
// ---------------------------------------------------------------------------

// Strict x.y.z. Number.parseInt() is NOT a semver parser — it reads "24x.0.0"
// as 24 — so a numeric-prefix typo would otherwise clear the >= 24 floor below
// while installing nothing that exists.
const N05_STRICT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// ---------------------------------------------------------------------------
// N-05 reads the PARSED workflow, not its text
// ---------------------------------------------------------------------------
//
// YAML spells the same step many ways: block or flow style, quoted or bare
// mapping keys, values behind anchors and aliases. Every raw-text scanner is
// written for one of those spellings, so each one leaves the others open — a
// later step written `"uses": actions/setup-node@v4` with
// `"with": { "node-version": "23.9.9" }` parses as a real setup-node step that
// replaces the certified runtime, while a `^\s*uses:` / `^\s*node-version:`
// scanner stays green and the release gate is silently vacuous again. Widening
// the regex only moves the hole, so the guard instead parses the workflow with
// the repo's js-yaml and asserts on the parsed structure: EVERY
// `jobs.*.steps[*]` whose `uses` resolves to `actions/setup-node` is
// enumerated and checked, however the step was written.
//
// RESIDUAL LIMITS — stated so the guarantee is scoped best-effort, not assumed
// total. This block proves things about the static, literal contents of
// `.github/workflows/release.yml` and `.github/workflows/ci.yml`. It does NOT
// prove:
//   L1. Dynamic values: `node-version: ${{ matrix.node }}` / `${{ vars.X }}` /
//       `${{ inputs.X }}` cannot be resolved here. Such a value fails the
//       strict-semver assertion (fail-closed — an expression can never be
//       ACCEPTED), but the guard cannot say which Node would actually install.
//   L2. Node installed by anything other than actions/setup-node: a composite
//       or local action, a third-party action bundling a Node install, a `run:`
//       step invoking nvm/asdf/volta/apt, a `container:` image with its own
//       Node, or a self-hosted runner's preinstalled Node.
//   L3. Node used by a CALLED reusable workflow (`jobs.<id>.uses:`), whose
//       steps live in another file. The non-vacuity assertion below (at least
//       one setup-node step per guarded file) is what stops the release job
//       from being moved out of this guard's reach without going red.
//   L4. Workflows other than the two named above (`tests/node-baseline-pin.test.js`
//       carries the equivalent structural guard for all three).

function n05IsPlainMapping(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function n05IsSetupNodeRef(uses) {
  if (typeof uses !== 'string') return false;
  const ref = uses.trim().toLowerCase();
  return ref === 'actions/setup-node' || ref.startsWith('actions/setup-node@');
}

function n05ReadWorkflow(file) {
  return fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', file), 'utf8');
}

function n05ParseWorkflow(yml, file) {
  const doc = yaml.load(yml);
  assert.ok(n05IsPlainMapping(doc), `${file} must parse as a YAML mapping`);
  assert.ok(n05IsPlainMapping(doc.jobs), `${file} must declare a "jobs:" mapping`);
  return doc;
}

// Every setup-node step across every job, with quoting/flow-style/anchors
// already resolved by the parser.
function n05SetupNodeSteps(doc, file) {
  const steps = [];
  for (const [jobId, job] of Object.entries(doc.jobs)) {
    if (!n05IsPlainMapping(job) || !Array.isArray(job.steps)) continue;
    job.steps.forEach((step, index) => {
      if (!n05IsPlainMapping(step) || !n05IsSetupNodeRef(step.uses)) return;
      steps.push({ where: `${file} jobs.${jobId}.steps[${index}]`, step });
    });
  }
  return steps;
}

// YAML resolves an unquoted `24` to the NUMBER 24 and a bare `node-version:` to
// null. Normalise so a non-string scalar fails the strict-semver assertion
// instead of throwing or disappearing from the check.
function n05Scalar(value) {
  return typeof value === 'string' ? value : String(value);
}

// Every mapping anywhere in the document that owns a `node-version` key,
// collected by identity so an alias to a guarded `with:` block is recognised as
// that same block and a recursive anchor cannot loop.
function n05NodeVersionOwners(node, seen = new Set(), owners = []) {
  if (!node || typeof node !== 'object') return owners;
  if (seen.has(node)) return owners;
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) n05NodeVersionOwners(item, seen, owners);
    return owners;
  }

  if (Object.prototype.hasOwnProperty.call(node, 'node-version')) owners.push(node);
  for (const value of Object.values(node)) n05NodeVersionOwners(value, seen, owners);
  return owners;
}

// Collect the node-version input of every setup-node step in `file`, proving
// along the way that (a) at least one such step exists, (b) each one really
// receives the input, and (c) no node-version key is parked anywhere else in
// the document, where it would be inert or a second disagreeing pin.
function n05CollectPins(file) {
  const doc = n05ParseWorkflow(n05ReadWorkflow(file), file);
  const steps = n05SetupNodeSteps(doc, file);
  assert.ok(
    steps.length > 0,
    `${file} must pass a node-version input to actions/setup-node`,
  );

  const guardedWith = new Set();
  const pins = [];
  for (const { where, step } of steps) {
    assert.ok(
      n05IsPlainMapping(step.with),
      `${where} — the actions/setup-node step has no "with:" mapping, so it receives no node-version input`,
    );
    guardedWith.add(step.with);
    assert.ok(
      Object.prototype.hasOwnProperty.call(step.with, 'node-version'),
      `${where} — actions/setup-node must receive a node-version input`,
    );
    pins.push(n05Scalar(step.with['node-version']));
  }

  for (const owner of n05NodeVersionOwners(doc)) {
    assert.ok(
      guardedWith.has(owner),
      `${file} declares node-version ("${n05Scalar(
        owner['node-version'],
      )}") outside an actions/setup-node "with:" mapping, where it has no effect`,
    );
  }

  return pins;
}

test('release.yml pins Node 24 so its npm test gate is not vacuous', () => {
  const versions = n05CollectPins('release.yml');
  // .nvmrc is the single source of truth for the certified toolchain. Every
  // release pin must (a) parse as a real semantic version, (b) still satisfy
  // the node:sqlite floor on its own and (c) match .nvmrc exactly, so the gate
  // can never drift below Node 24 nor silently run a different Node than the
  // one developers certify against.
  const nvmrc = fs.readFileSync(path.join(REPO_ROOT, '.nvmrc'), 'utf8').trim();
  assert.ok(
    N05_STRICT_SEMVER.test(nvmrc),
    `.nvmrc ("${nvmrc}") is not a strict x.y.z semantic version`,
  );
  for (const v of versions) {
    const parsed = N05_STRICT_SEMVER.exec(v);
    assert.ok(
      parsed,
      `release.yml pins node-version "${v}", which is not a strict x.y.z semantic version`,
    );
    assert.ok(
      Number(parsed[1]) >= 24,
      `release.yml still pins Node ${v}; node:sqlite needs >= 24`,
    );
    assert.strictEqual(v, nvmrc, `release.yml pins Node ${v} but .nvmrc pins ${nvmrc}`);
  }
  assert.match(
    n05ReadWorkflow('release.yml'),
    /node:sqlite/,
    'the Node pin needs the node:sqlite rationale comment',
  );
});

test('ci.yml and release.yml agree on the Node version', () => {
  // Same structural collector for both files: a pin in either one cannot
  // disagree by being spelled in a way the guard does not read.
  assert.deepStrictEqual(
    [...new Set(n05CollectPins('release.yml'))],
    [...new Set(n05CollectPins('ci.yml'))],
  );
});
