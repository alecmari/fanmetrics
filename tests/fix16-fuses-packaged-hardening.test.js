'use strict';

// 1.6 FUSES FIX (break-it findings ipc-surface-r1-2 and ipc-surface-r2-4).
//
// The packaged app shipped with every Electron fuse at its default:
// RunAsNode, NODE_OPTIONS and --inspect on, no asar integrity. Its main-app
// entitlements also allowed DYLD_* env vars and disabled library validation.
// Together that let any same-user process run code under the app's identity
// (and its Keychain "Safe Storage" ACL) with ELECTRON_RUN_AS_NODE=1,
// NODE_OPTIONS=--require, --inspect, or DYLD_INSERT_LIBRARIES.
//
// What stays ON, and why:
// - grantFileProtocolExtraPrivileges: the renderer is loaded with
//   mainWindow.loadFile() and imports its ES modules over file://. Without
//   the extra privileges Chromium refuses module scripts from a null origin.
// - runAsNode: electron/browser-launch.js ensureChromium() installs Playwright's
//   Chromium with playwright-core's installBrowsersForNpmInstall, which
//   downloads in a child_process.fork(oopDownloadBrowserMain.js). Electron
//   implements a main-process fork() by re-running its Helper with
//   ELECTRON_RUN_AS_NODE=1, so with the fuse off every Chromium install fails
//   (fresh machine, cleared playwright-browsers, any playwright-core bump) and
//   the IG/TT/FB login windows and the Facebook scraper go down. The fuse can
//   only go off once that install runs through utilityProcess (owner of
//   browser-launch.js). The guard below fails if someone turns it off while a
//   known main-process fork user remains. Note that grepping for the literal
//   env var name does not find this dependency: it is implicit in fork().
// NODE_OPTIONS and --inspect have no runtime user and stay off.
//
// app-builder-lib and @electron/fuses are electron-builder's own transitive
// packages; they are resolved through electron-builder (build/builder-deps.js)
// rather than declared, so the tests read the exact versions the build uses.
//
// These tests read the build config statically; they never run
// electron-builder. The packaged proof is `npx @electron/fuses read --app`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const os = require('os');
const crypto = require('crypto');
const { builderRequire } = require('../build/builder-deps.js');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const build = pkg.build;

function readPlist(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
    // Ignore commentary so a key named in an explanation does not count.
    .replace(/<!--[\s\S]*?-->/g, '');
}

function walkJs(dirs, visit) {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.endsWith('-bins') || entry.name === 'lab-vendor') continue;
        walk(abs);
      } else if (/\.(c|m)?js$/.test(entry.name)) {
        visit(path.relative(ROOT, abs), fs.readFileSync(abs, 'utf8'));
      }
    }
  };
  for (const dir of dirs) walk(path.join(ROOT, dir));
}

function entitlementKeys(rel) {
  return [...readPlist(rel).matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]);
}

test('electronFuses: NODE_OPTIONS and --inspect are turned off', () => {
  const fuses = build.electronFuses;
  assert.ok(fuses && typeof fuses === 'object', 'package.json build.electronFuses must exist');
  assert.equal(fuses.enableNodeOptionsEnvironmentVariable, false);
  assert.equal(fuses.enableNodeCliInspectArguments, false);
});

test('electronFuses: asar integrity and asar-only loading are on, and the app is packed as asar', () => {
  const fuses = build.electronFuses;
  assert.notEqual(build.asar, false, 'OnlyLoadAppFromAsar requires an asar-packed app');
  assert.equal(fuses.enableEmbeddedAsarIntegrityValidation, true);
  assert.equal(fuses.onlyLoadAppFromAsar, true);
});

test('electronFuses: file:// keeps its privileges (renderer loads ES modules from file://)', () => {
  assert.equal(build.electronFuses.grantFileProtocolExtraPrivileges, true);
});

test('electronFuses: ad-hoc signature is reset after flipping so unsigned arm64 builds still launch', () => {
  assert.equal(build.electronFuses.resetAdHocDarwinSignature, true);
});

test('electronFuses: electron-builder maps the config onto the real fuse wire', () => {
  const { PlatformPackager } = builderRequire('app-builder-lib');
  const { FuseV1Options, FuseVersion } = builderRequire('@electron/fuses');
  const wire = PlatformPackager.prototype.generateFuseConfig.call({}, build.electronFuses);
  assert.equal(wire.version, FuseVersion.V1);
  assert.equal(wire[FuseV1Options.RunAsNode], true, 'kept on for the Playwright Chromium install fork');
  assert.equal(wire[FuseV1Options.EnableNodeOptionsEnvironmentVariable], false);
  assert.equal(wire[FuseV1Options.EnableNodeCliInspectArguments], false);
  assert.equal(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], true);
  assert.equal(wire[FuseV1Options.OnlyLoadAppFromAsar], true);
  assert.equal(wire[FuseV1Options.GrantFileProtocolExtraPrivileges], true);
  // Cookie encryption is left untouched on purpose: flipping it changes how
  // existing capture-session cookies are stored.
  assert.equal(wire[FuseV1Options.EnableCookieEncryption], undefined);
});

test('entitlements: main app allows no DYLD env vars and keeps library validation', () => {
  const keys = entitlementKeys(build.mac.entitlements);
  assert.ok(!keys.includes('com.apple.security.cs.allow-dyld-environment-variables'), keys.join(','));
  assert.ok(!keys.includes('com.apple.security.cs.disable-library-validation'), keys.join(','));
  assert.ok(!keys.includes('com.apple.security.cs.allow-unsigned-executable-memory'), keys.join(','));
  assert.ok(keys.includes('com.apple.security.cs.allow-jit'), 'V8 still needs JIT');
});

test('entitlements: helpers allow no DYLD env vars', () => {
  const keys = entitlementKeys(build.mac.entitlementsInherit);
  assert.ok(!keys.includes('com.apple.security.cs.allow-dyld-environment-variables'), keys.join(','));
  assert.ok(keys.includes('com.apple.security.cs.allow-jit'));
  // llama-server (inherit plist) still runs llama.cpp code that needs it; the
  // main process only downloads models and does not.
  assert.ok(keys.includes('com.apple.security.cs.allow-unsigned-executable-memory'), keys.join(','));
  assert.equal(build.mac.hardenedRuntime, true);
});

test('runtime code never sets ELECTRON_RUN_AS_NODE, NODE_OPTIONS or --inspect explicitly', () => {
  const hits = [];
  walkJs(['electron', 'src'], (rel, text) => {
    if (/ELECTRON_RUN_AS_NODE|NODE_OPTIONS|--inspect\b/.test(text)) hits.push(rel);
  });
  assert.deepEqual(hits, [], 'NODE_OPTIONS / inspect are fused off and RunAsNode is reserved for fork()');
});

// Main-process child_process.fork() users. Electron runs every one of them as
// ELECTRON_RUN_AS_NODE=1 on its Helper, so each needs the RunAsNode fuse.
function mainProcessForkUsers() {
  const users = [];
  walkJs(['electron', 'src'], (rel, text) => {
    if (/\b(child_process|childProcess|cp)\.fork\(|\bfork\(\s*(require\.resolve|path\.|__dirname)/.test(text)) users.push(rel);
  });
  const launcher = fs.readFileSync(path.join(ROOT, 'electron', 'browser-launch.js'), 'utf8');
  const fetcher = path.join(ROOT, 'node_modules', 'playwright-core', 'lib', 'server', 'registry', 'browserFetcher.js');
  if (/installBrowsersForNpmInstall/.test(launcher)
    && fs.existsSync(fetcher)
    && /childProcess\.fork\(/.test(fs.readFileSync(fetcher, 'utf8'))) {
    users.push('electron/browser-launch.js -> playwright-core browserFetcher childProcess.fork');
  }
  return users;
}

test('RunAsNode stays on while the main process still forks (Playwright Chromium install)', () => {
  const users = mainProcessForkUsers();
  if (build.electronFuses.runAsNode === false) {
    assert.deepEqual(users, [], 'runAsNode:false breaks these main-process fork() users; move them to utilityProcess first');
  } else {
    assert.equal(build.electronFuses.runAsNode, true);
    assert.ok(users.length > 0, 'no main-process fork user left: turn the runAsNode fuse off and update this test');
  }
});

test('repro: Electron implements main-process fork() with ELECTRON_RUN_AS_NODE on its Helper', (t) => {
  const fw = path.join(ROOT, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'Frameworks',
    'Electron Framework.framework', 'Electron Framework');
  if (!fs.existsSync(fw)) return t.skip('Electron Framework binary not installed');
  const buf = fs.readFileSync(fw);
  const at = buf.indexOf('ELECTRON_RUN_AS_NODE="1"');
  assert.ok(at > 0, 'fork shim not found in Electron Framework');
  const window = buf.subarray(Math.max(0, at - 400), at + 400).toString('latin1');
  assert.match(window, /fork=/);
  assert.match(window, /helperExecPath/);
});

const LLAMA = 'Contents/Resources/app.asar.unpacked/electron/creative-analysis/llama-server-bins/mac-arm64/llama-server';
const HELPER_APPS = ['Fanmetrics Helper.app', 'Fanmetrics Helper (GPU).app',
  'Fanmetrics Helper (Plugin).app', 'Fanmetrics Helper (Renderer).app'];

function goodPackaged(expected) {
  const helpers = {};
  for (const h of HELPER_APPS) helpers[h] = expected.helperEntitlements;
  return {
    fuses: { ...expected.fuses, EnableCookieEncryption: 'Disabled' },
    asar: { plistHash: 'ab'.repeat(32), headerHash: 'ab'.repeat(32) },
    adhoc: false,
    mainEntitlements: expected.mainEntitlements,
    helpers,
    thirdParty: {
      [LLAMA]: expected.thirdPartyEntitlements,
      'Contents/Resources/app.asar.unpacked/electron/creative-analysis/llama-server-bins/mac-arm64/libggml.dylib': null,
      'Contents/Resources/ffmpeg/ffmpeg': expected.thirdPartyEntitlements,
    },
  };
}

test('build/verify-hardening.js maps the config and flags drift', () => {
  const v = require('../build/verify-hardening.js');
  const expected = v.expectedFromBuildConfig(build);
  assert.deepEqual(expected.fuses, {
    RunAsNode: 'Enabled',
    EnableNodeOptionsEnvironmentVariable: 'Disabled',
    EnableNodeCliInspectArguments: 'Disabled',
    EnableEmbeddedAsarIntegrityValidation: 'Enabled',
    OnlyLoadAppFromAsar: 'Enabled',
    GrantFileProtocolExtraPrivileges: 'Enabled',
  });
  assert.deepEqual(expected.mainEntitlements, ['com.apple.security.cs.allow-jit']);
  const good = goodPackaged(expected);
  assert.deepEqual(v.compareHardening({ expected, actual: good }).problems, []);
  // electron-builder bump silently drops the fuses: every default comes back.
  const drifted = { ...good, fuses: { ...good.fuses, EnableNodeOptionsEnvironmentVariable: 'Enabled', EnableNodeCliInspectArguments: 'Enabled' } };
  assert.equal(v.compareHardening({ expected, actual: drifted }).problems.length, 2);
  assert.match(v.compareHardening({ expected, actual: { ...good, asar: { plistHash: null, headerHash: 'ab'.repeat(32) } } }).problems[0], /ElectronAsarIntegrity/);
  const dyld = { ...good, mainEntitlements: [...good.mainEntitlements, 'com.apple.security.cs.allow-dyld-environment-variables'] };
  assert.match(v.compareHardening({ expected, actual: dyld }).problems[0], /allow-dyld-environment-variables/);
  // build:dev: only the fuse-reset ad-hoc signature, no entitlements at all.
  const bare = { ...good, adhoc: true, mainEntitlements: null, helpers: {}, thirdParty: {} };
  assert.deepEqual(v.compareHardening({ expected, actual: bare }).problems, []);
  assert.equal(v.compareHardening({ expected, actual: bare, requireSigned: true }).problems.length, 2);
  // Explicit ad-hoc identity runs build/sign.js: entitlements are checked in full.
  const adhocSigned = { ...good, adhoc: true };
  assert.deepEqual(v.compareHardening({ expected, actual: adhocSigned }).problems, []);
  // A bundle without llama-server (MEDIA/LLM tools omitted) is a note, not a failure.
  const noLlama = { ...good, thirdParty: {} };
  assert.deepEqual(v.compareHardening({ expected, actual: noLlama }).problems, []);
  assert.ok(v.compareHardening({ expected, actual: noLlama }).notes.some((n) => /llama-server/.test(n)));
});

// Critic C2-2: every Electron helper is checked, not just the plain Helper.app.
test('verify-hardening: disable-library-validation on any Electron helper fails (Renderer, GPU, Plugin)', () => {
  const v = require('../build/verify-hardening.js');
  const expected = v.expectedFromBuildConfig(build);
  const good = goodPackaged(expected);
  for (const h of HELPER_APPS) {
    const bad = { ...good, helpers: { ...good.helpers, [h]: [...expected.helperEntitlements, DLV] } };
    const { problems } = v.compareHardening({ expected, actual: bad });
    assert.equal(problems.length, 1, h);
    assert.ok(problems[0].includes(h) && problems[0].includes(DLV), problems[0]);
  }
  assert.match(v.compareHardening({ expected, actual: { ...good, helpers: {} } }).problems[0], /no Electron Helper/);
});

test('verify-hardening: bundled Mach-O beyond llama-server may carry at most the inherit plist', () => {
  const v = require('../build/verify-hardening.js');
  const expected = v.expectedFromBuildConfig(build);
  const good = goodPackaged(expected);
  const dyld = 'com.apple.security.cs.allow-dyld-environment-variables';
  const bad = { ...good, thirdParty: { ...good.thirdParty, 'Contents/Resources/ffmpeg/ffprobe': [...expected.thirdPartyEntitlements, dyld] } };
  const { problems } = v.compareHardening({ expected, actual: bad });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /ffprobe.*allow-dyld-environment-variables/);
  // llama-server must match the inherit plist exactly (it needs DLV for its dylibs).
  const llamaNoDlv = { ...good, thirdParty: { ...good.thirdParty, [LLAMA]: expected.thirdPartyEntitlements.filter((k) => k !== DLV) } };
  assert.match(v.compareHardening({ expected, actual: llamaNoDlv }).problems[0], /llama-server entitlements missing/);
});

// Excellence item: an afterPack hook that rewrites app.asar after electron-builder
// hashed it would make the packaged app abort on boot. Caught statically.
test('verify-hardening: app.asar header hash is checked against Info.plist ElectronAsarIntegrity', async () => {
  const v = require('../build/verify-hardening.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-fuses-asar-'));
  try {
    const header = JSON.stringify({ files: { 'index.js': { size: 2, offset: '0' } } });
    const str = Buffer.from(header, 'utf8');
    const padded = Math.ceil(str.length / 4) * 4;
    const pickle = Buffer.alloc(8 + padded);
    pickle.writeUInt32LE(4 + padded, 0);
    pickle.writeUInt32LE(str.length, 4);
    str.copy(pickle, 8);
    const sizePickle = Buffer.alloc(8);
    sizePickle.writeUInt32LE(4, 0);
    sizePickle.writeUInt32LE(pickle.length, 4);
    const asar = path.join(dir, 'app.asar');
    fs.writeFileSync(asar, Buffer.concat([sizePickle, pickle, Buffer.from('{}')]));
    const ours = v.asarHeaderHash(asar);
    // Same value electron-builder writes into Info.plist.
    const { readAsarHeader } = builderRequire('app-builder-lib/out/asar/asar');
    const theirs = crypto.createHash('sha256').update((await readAsarHeader(asar)).header).digest('hex');
    assert.equal(ours, theirs);
    const plist = `<key>ElectronAsarIntegrity</key>\n<dict>\n<key>Resources/app.asar</key>\n<dict>\n<key>algorithm</key>\n<string>SHA256</string>\n<key>hash</key>\n<string>${theirs}</string>\n</dict>\n</dict>`;
    assert.equal(v.plistAsarHash(plist), theirs);
    assert.equal(v.plistAsarHash('<key>CFBundleName</key>'), null);
    const expected = v.expectedFromBuildConfig(build);
    const good = goodPackaged(expected);
    const rewritten = { ...good, asar: { plistHash: theirs, headerHash: 'cd'.repeat(32) } };
    assert.match(v.compareHardening({ expected, actual: rewritten }).problems[0], /does not match Info\.plist/);
    assert.match(v.compareHardening({ expected, actual: { ...good, asar: { plistHash: theirs, headerHash: null } } }).problems[0], /app\.asar is missing/);
    assert.equal(v.asarHeaderHash(path.join(dir, 'nope.asar')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verify-hardening: Mach-O detection', (t) => {
  const v = require('../build/verify-hardening.js');
  assert.equal(v.isMachO(path.join(ROOT, 'package.json')), false);
  const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
  if (!fs.existsSync(exe)) return t.skip('Electron binary not installed');
  assert.equal(v.isMachO(exe), true);
});

// Excellence item: disable-library-validation scoped to the bundled
// third-party binaries, not every Electron Helper.
const DLV = 'com.apple.security.cs.disable-library-validation';

test('sign hook: Electron Helper apps get a plist without disable-library-validation', () => {
  assert.equal(build.mac.sign, 'build/sign.js');
  const sign = require('../build/sign.js');
  const helperKeys = entitlementKeys(path.relative(ROOT, sign.HELPER_ENTITLEMENTS));
  assert.ok(!helperKeys.includes(DLV), helperKeys.join(','));
  assert.ok(!helperKeys.includes('com.apple.security.cs.allow-dyld-environment-variables'), helperKeys.join(','));
  assert.ok(helperKeys.includes('com.apple.security.cs.allow-jit'));
  // Third-party helper binaries keep it via the inherit plist.
  assert.ok(entitlementKeys(build.mac.entitlementsInherit).includes(DLV));

  const app = '/x/dist/mac-arm64/Fanmetrics.app';
  const inherit = path.join(ROOT, build.mac.entitlementsInherit);
  const builderOptions = (file) => ({ entitlements: file === app ? 'main' : inherit, hardenedRuntime: true });
  const scoped = sign.scopeOptionsForFile(builderOptions);
  for (const suffix of ['', ' (Renderer)', ' (GPU)', ' (Plugin)']) {
    const helper = `${app}/Contents/Frameworks/Fanmetrics Helper${suffix}.app`;
    assert.equal(sign.isElectronHelper(helper), true, helper);
    assert.deepEqual(scoped(helper), { entitlements: sign.HELPER_ENTITLEMENTS, hardenedRuntime: true });
  }
  const llama = `${app}/Contents/Resources/app.asar.unpacked/electron/creative-analysis/llama-server-bins/mac-arm64/llama-server`;
  for (const other of [llama, `${app}/Contents/Frameworks/Electron Framework.framework`,
    `${app}/Contents/Frameworks/Fanmetrics Helper.app/Contents/MacOS/Fanmetrics Helper`]) {
    assert.equal(sign.isElectronHelper(other), false, other);
    assert.equal(scoped(other).entitlements, inherit, other);
  }
  assert.equal(scoped(app).entitlements, 'main');
});

test('sign hook: delegates to electron-builder\'s own signer with the scoped options', async () => {
  const real = builderRequire('app-builder-lib/out/codeSign/macCodeSign');
  const original = real.sign;
  let seen = null;
  real.sign = async (opts) => { seen = opts; return 'signed'; };
  try {
    const sign = require('../build/sign.js');
    const verified = [];
    const hook = sign.createSign({ verify: async (app, identity) => { verified.push([app, identity]); } });
    const app = '/x/A.app';
    const out = await hook({ app, identity: '-', platform: 'darwin', optionsForFile: () => ({ entitlements: 'inherit' }) });
    assert.equal(out, 'signed');
    // The packaged hardening check runs on every signed bundle.
    assert.deepEqual(verified, [[app, '-']]);
    assert.equal(seen.app, app);
    assert.equal(seen.identity, '-');
    assert.equal(seen.optionsForFile(`${app}/Contents/Frameworks/A Helper (GPU).app`).entitlements, sign.HELPER_ENTITLEMENTS);
    assert.equal(seen.optionsForFile(`${app}/Contents/Resources/x/llama-server`).entitlements, 'inherit');
  } finally {
    real.sign = original;
  }
});

// Critic C2-1: a custom mac.sign hook turns off electron-builder's own
// no-identity fallback (macPackager: noIdentity = !options.sign && ...), so
// the hook must do it itself or every certificate-free Mac fails to build.
test('sign hook: no identity mirrors electron-builder (arm64 ad-hoc, x64 skip, forceCodeSigning throws)', async () => {
  const sign = require('../build/sign.js');
  assert.equal(sign.noIdentityPlan({ forceCodeSigning: false, archs: ['arm64'] }), 'adhoc');
  assert.equal(sign.noIdentityPlan({ forceCodeSigning: false, archs: ['x86_64', 'arm64'] }), 'adhoc');
  assert.equal(sign.noIdentityPlan({ forceCodeSigning: false, archs: ['x86_64'] }), 'skip');
  assert.equal(sign.noIdentityPlan({ forceCodeSigning: true, archs: ['arm64'] }), 'throw');
  assert.equal(sign.noIdentityPlan({ forceCodeSigning: false, archs: null }), 'adhoc');

  const calls = [];
  const verified = [];
  const make = (archs) => sign.createSign({
    builderSign: async (o) => { calls.push(o.identity); return 'signed'; },
    archsOf: () => archs,
    verify: async (app, identity) => { verified.push(identity); },
  });
  assert.equal(await make(['arm64'])({ app: '/x/mac-arm64/A.app', identity: undefined }, { forceCodeSigning: false }), 'signed');
  assert.deepEqual(calls, ['-']);
  assert.deepEqual(verified, ['-']);
  assert.equal(await make(['x86_64'])({ app: '/x/mac/A.app', identity: undefined }, { forceCodeSigning: false }), undefined);
  assert.deepEqual(calls, ['-'], 'x64 without identity is left unsigned, like electron-builder reportError');
  await assert.rejects(make(['arm64'])({ app: '/x/A.app', identity: undefined }, { forceCodeSigning: true }), /forceCodeSigning/);
  // A real identity passes straight through and is verified with --require-signed semantics.
  await make(['arm64'])({ app: '/x/A.app', identity: 'ABCDEF0123' }, {});
  assert.deepEqual(calls, ['-', 'ABCDEF0123']);
  assert.deepEqual(verified, ['-', 'ABCDEF0123']);
});

test('sign hook: appArchs falls back to the output directory name', () => {
  const sign = require('../build/sign.js');
  assert.deepEqual(sign.appArchs('/nope/dist/mac-arm64/A.app'), ['arm64']);
  assert.deepEqual(sign.appArchs('/nope/dist/mac-universal/A.app'), ['x86_64', 'arm64']);
  assert.deepEqual(sign.appArchs('/nope/dist/mac/A.app'), ['x86_64']);
  assert.equal(sign.appArchs('/x/A.app'), null);
});

// The critic's repro, against the real MacPackager.prototype.sign with
// findIdentity stubbed to return null (a Mac with no certificates).
test('repro C2-1: real MacPackager.sign with no identity on arm64 hands the signer an ad-hoc identity', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const { MacPackager } = builderRequire('app-builder-lib/out/macPackager');
  const mcs = builderRequire('app-builder-lib/out/codeSign/macCodeSign');
  const { Arch } = builderRequire('builder-util');
  const saved = { isSignAllowed: mcs.isSignAllowed, findIdentity: mcs.findIdentity, reportError: mcs.reportError, sign: mcs.sign };
  let seen;
  mcs.isSignAllowed = () => true;
  mcs.findIdentity = async () => null;
  mcs.reportError = async () => { throw new Error('reportError should not be reached on arm64'); };
  mcs.sign = async (o) => { seen = o; };
  try {
    const hook = require('../build/sign.js').createSign({ verify: async () => {} });
    const pso = { entitlements: build.mac.entitlements, entitlementsInherit: build.mac.entitlementsInherit, hardenedRuntime: true, sign: hook };
    const self = Object.create(MacPackager.prototype, {
      platformSpecificBuildOptions: { value: pso },
      forceCodeSigning: { value: false },
      codeSigningInfo: { value: { value: Promise.resolve({ keychainFile: null }) } },
      config: { value: {} },
      resourceList: { value: Promise.resolve([]) },
      appInfo: { value: { type: undefined } },
      info: { value: { framework: { name: 'electron' } } },
    });
    const res = await MacPackager.prototype.sign.call(self, '/x/A.app', '/x', null, Arch.arm64);
    assert.equal(res, true);
    assert.ok(seen, 'electron-builder signer was called');
    assert.equal(seen.identity, '-');
    assert.equal(seen.optionsForFile('/x/A.app/Contents/Frameworks/A Helper (Renderer).app').entitlements, require('../build/sign.js').HELPER_ENTITLEMENTS);
  } finally {
    Object.assign(mcs, saved);
  }
});
