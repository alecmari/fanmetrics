'use strict';
// S-01 / P0-03 — manual macOS install path must fail closed in EVERY updater
// mode. Every gate below is driven through the injectable kernels in
// electron/updater-logic.js, which is the same code electron/main.js runs.
//
// Scope: these tests prove what the INSTALL path refuses to do with a local
// file. They say nothing about where that file came from — feed origin and the
// credential model are P0-04 and remain open.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const L = require('../electron/updater-logic');
const {
  ABORT_CODES,
  DEV_CACHE_SCAN_ENV,
  planManualInstall,
  resolveInstallRoute,
  parseLatestMacYml,
  selectExpectedSha512,
  resolveInstallZip,
  parseCodesignInfo,
  findAppBundle,
  buildSwapScript,
} = L;

// Every updater mode that can reach the manual installer, plus signed-auto —
// which routes to Squirrel in practice but must be gated identically if it ever
// reaches this code.
const ALL_MODES = ['signed-auto', 'private-auto-manual', 'unsigned-manual'];
const MANUAL_MODES = ['private-auto-manual', 'unsigned-manual'];

const TEAM = 'AB12CD34EF';
const OTHER_TEAM = 'ZZ99YY88XX';
const SHA_A = 'A'.repeat(86) + '==';
const SHA_B = 'B'.repeat(86) + '==';

const ZIP_NAME = 'Fanmetrics-3.1.0-mac.zip';
const CACHE_DIR = '/Users/tester/Library/Caches/fanmetrics-updater/pending';
const ZIP_PATH = path.join(CACHE_DIR, ZIP_NAME);
const YML_PATH = path.join(CACHE_DIR, 'latest-mac.yml');
const HOST_APP = '/Applications/Fanmetrics.app';
const TEMP_DIR = '/tmp/fanmetrics-update-deadbeef';
const STAGED_APP = path.join(TEMP_DIR, 'Fanmetrics.app');

function ymlFor(name, sha) {
  return [
    'version: 3.1.0',
    'files:',
    `  - url: ${name}`,
    `    sha512: ${sha}`,
    '    size: 123456789',
    `path: ${name}`,
    `sha512: ${sha}`,
    "releaseDate: '2026-07-27T00:00:00.000Z'",
  ].join('\n');
}

function codesignText({ teamId = TEAM, devId = true, adhoc = false } = {}) {
  const lines = [
    'Executable=/Applications/Fanmetrics.app/Contents/MacOS/Fanmetrics',
    'Identifier=com.fanmetrics.app',
    'Format=app bundle with Mach-O thin (arm64)',
  ];
  if (adhoc) lines.push('Signature=adhoc');
  else lines.push('Signature size=9000');
  if (devId) {
    lines.push('Authority=Developer ID Application: Fanmetrics LLC (' + teamId + ')');
    lines.push('Authority=Developer ID Certification Authority');
    lines.push('Authority=Apple Root CA');
  } else {
    lines.push('Authority=Apple Development: someone@example.com (XXXXXXXXXX)');
  }
  if (teamId) lines.push(`TeamIdentifier=${teamId}`);
  else lines.push('TeamIdentifier=not set');
  return lines.join('\n');
}

// Builds a fully-injected planManualInstall invocation whose happy path passes
// every gate. Each option below breaks exactly one gate.
function plan(o = {}) {
  const calls = { extract: 0, newestZip: 0, exec: [], reads: [] };

  const fileTable = Object.assign(
    {
      [ZIP_PATH]: 'zip-bytes',
      [YML_PATH]: ymlFor(o.ymlName || ZIP_NAME, o.ymlSha || SHA_A),
      [CACHE_DIR]: 'dir',
      [HOST_APP]: 'dir',
    },
    o.files || {}
  );
  for (const gone of o.absent || []) delete fileTable[gone];

  const deps = {
    exists: (p) => Object.prototype.hasOwnProperty.call(fileTable, p),
    readText: (p) => {
      calls.reads.push(p);
      if (o.readThrows && o.readThrows === p) throw new Error('EACCES: permission denied');
      return fileTable[p];
    },
    computeSha512: () => (o.actualSha || SHA_A),
    selectNewestZip: (dir) => {
      calls.newestZip += 1;
      return dir === CACHE_DIR ? ZIP_PATH : null;
    },
    exec: (cmd, args) => {
      calls.exec.push([cmd, ...args].join(' '));
      if (args[0] === '--verify') {
        return o.verifyFails
          ? { status: 1, stdout: '', stderr: 'code object is not signed at all' }
          : { status: 0, stdout: '', stderr: `${args[args.length - 1]}: valid on disk` };
      }
      if (args[0] === '-dv') {
        const target = args[args.length - 1];
        if (target === HOST_APP) {
          if (o.hostUnsigned) {
            return { status: 1, stdout: '', stderr: `${HOST_APP}: code object is not signed at all` };
          }
          return { status: 0, stdout: '', stderr: codesignText({ teamId: o.hostTeam || TEAM }) };
        }
        return {
          status: 0,
          stdout: '',
          stderr: codesignText({
            teamId: o.updateTeam === null ? '' : (o.updateTeam || TEAM),
            devId: o.updateDevId !== false,
            adhoc: o.updateAdhoc === true,
          }),
        };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    extractZip: () => {
      calls.extract += 1;
      return o.extractFails ? { ok: false, detail: 'ditto exited 2' } : { ok: true };
    },
    findAppBundle: () => (o.noBundle ? null : STAGED_APP),
  };

  const result = planManualInstall({
    mode: o.mode || 'private-auto-manual',
    platform: o.platform || 'darwin',
    isPackaged: o.isPackaged !== undefined ? o.isPackaged : true,
    env: o.env || {},
    buildInfo: o.buildInfo || {},
    downloadedZipPath: o.downloadedZipPath !== undefined ? o.downloadedZipPath : ZIP_PATH,
    feedSha512: o.feedSha512 !== undefined ? o.feedSha512 : null,
    cacheDirs: o.cacheDirs || [CACHE_DIR],
    appPath: HOST_APP,
    tempDir: TEMP_DIR,
    appPid: 4242,
    deps,
  });
  return { result, calls };
}

// ── Route table ─────────────────────────────────────────────────────────────

test('route: signed-auto uses Squirrel; both other modes use the gated manual swap', () => {
  assert.equal(resolveInstallRoute('signed-auto'), 'squirrel');
  assert.equal(resolveInstallRoute('private-auto-manual'), 'manual');
  assert.equal(resolveInstallRoute('unsigned-manual'), 'manual');
  // Unknown/unset mode must not fall through to a laxer route.
  assert.equal(resolveInstallRoute(null), 'manual');
  assert.equal(resolveInstallRoute('something-new'), 'manual');
});

// ── Happy path (the control) ────────────────────────────────────────────────

for (const mode of ALL_MODES) {
  test(`[${mode}] all gates satisfied → install is planned`, () => {
    const { result } = plan({ mode });
    assert.equal(result.ok, true, `expected ok, got ${result.code}: ${result.error}`);
    assert.equal(result.mode, mode);
    assert.equal(result.zipPath, ZIP_PATH);
    assert.equal(result.source, 'updater-download');
    assert.equal(result.bundlePath, STAGED_APP);
    assert.equal(result.teamId, TEAM);
    assert.equal(result.signerSource, 'host-bundle');
    assert.equal(typeof result.script, 'string');
  });
}

// ── Per-mode abort matrix ───────────────────────────────────────────────────
// The updater MODE selects a route, never a level of checking. Every abort
// below must fire identically in all three modes.

const ABORT_MATRIX = [
  ['missing latest-mac.yml',        { absent: [YML_PATH] },                       ABORT_CODES.METADATA_MISSING],
  ['unreadable latest-mac.yml',     { readThrows: YML_PATH },                     ABORT_CODES.METADATA_UNREADABLE],
  ['empty latest-mac.yml',          { files: { [YML_PATH]: '   \n' } },           ABORT_CODES.METADATA_MALFORMED],
  ['yml with no sha512 at all',     { files: { [YML_PATH]: 'version: 3.1.0\npath: x.zip\n' } }, ABORT_CODES.METADATA_MALFORMED],
  ['yml with truncated sha512',     { ymlSha: 'deadbeef' },                       ABORT_CODES.METADATA_MALFORMED],
  ['yml binds hash to another file', { ymlName: 'Some-Other-Build-mac.zip' },      ABORT_CODES.METADATA_NO_ENTRY],
  ['yml disagrees with the feed',   { feedSha512: SHA_B },                        ABORT_CODES.METADATA_FEED_MISMATCH],
  ['file does not match the hash',  { actualSha: SHA_B },                         ABORT_CODES.SHA512_MISMATCH],
  ['no expected signer resolvable', { hostUnsigned: true },                       ABORT_CODES.NO_EXPECTED_SIGNER],
  ['archive will not expand',       { extractFails: true },                       ABORT_CODES.EXTRACT_FAILED],
  ['archive holds no .app',         { noBundle: true },                           ABORT_CODES.NO_APP_BUNDLE],
  ['codesign --verify fails',       { verifyFails: true },                        ABORT_CODES.CODESIGN_VERIFY_FAILED],
  ['bundle signed by another team', { updateTeam: OTHER_TEAM },                   ABORT_CODES.SIGNER_MISMATCH],
  ['bundle is ad-hoc signed',       { updateAdhoc: true },                        ABORT_CODES.SIGNER_MISMATCH],
  ['bundle has no Developer ID',    { updateDevId: false, updateTeam: TEAM },     ABORT_CODES.SIGNER_MISMATCH],
];

for (const mode of ALL_MODES) {
  for (const [label, opts, expectedCode] of ABORT_MATRIX) {
    test(`[${mode}] ${label} → no install (${expectedCode})`, () => {
      const { result } = plan({ ...opts, mode });
      assert.equal(result.ok, false, `expected refusal for: ${label}`);
      assert.equal(result.code, expectedCode);
      assert.equal(result.mode, mode);
      // Every refusal must carry text a user can act on.
      assert.equal(typeof result.error, 'string');
      assert.ok(result.error.length > 30, 'abort message must be actionable, not a code');
      assert.ok(
        /nothing was installed/i.test(result.error),
        `abort message must state that nothing was installed: ${result.error}`
      );
      // And it must never imply the update was checked out fine.
      assert.ok(!/\b(safe|trusted|verified and)\b/i.test(result.error));
    });
  }
}

// ── Ordering: nothing is written before the proofs pass ─────────────────────

for (const mode of ALL_MODES) {
  test(`[${mode}] hash mismatch aborts before the archive is expanded`, () => {
    const { result, calls } = plan({ mode, actualSha: SHA_B });
    assert.equal(result.code, ABORT_CODES.SHA512_MISMATCH);
    assert.equal(calls.extract, 0, 'nothing may be written to disk before the hash matches');
  });

  test(`[${mode}] unresolvable signer aborts before the archive is expanded`, () => {
    const { result, calls } = plan({ mode, hostUnsigned: true });
    assert.equal(result.code, ABORT_CODES.NO_EXPECTED_SIGNER);
    assert.equal(calls.extract, 0);
  });

  test(`[${mode}] signature failure yields no script to run`, () => {
    const { result } = plan({ mode, verifyFails: true });
    assert.equal(result.ok, false);
    assert.equal(result.script, undefined, 'a refused install must not hand back a swap script');
  });
}

// ── Install source: packaged builds never install from a bare cache scan ────

for (const mode of ALL_MODES) {
  test(`[${mode}] packaged + no completed download → refused even with the dev env var set`, () => {
    const { result, calls } = plan({
      mode,
      isPackaged: true,
      downloadedZipPath: null,
      env: { [DEV_CACHE_SCAN_ENV]: '1' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, ABORT_CODES.NO_VERIFIED_SOURCE);
    assert.equal(calls.newestZip, 0, 'a packaged build must not even scan the cache dirs');
    assert.equal(calls.extract, 0);
  });

  test(`[${mode}] packaged + stale zip present in cache → refused`, () => {
    const { result, calls } = plan({
      mode,
      isPackaged: true,
      downloadedZipPath: null,
      env: {},
      cacheDirs: [CACHE_DIR],
    });
    assert.equal(result.code, ABORT_CODES.NO_VERIFIED_SOURCE);
    assert.equal(calls.newestZip, 0);
  });

  test(`[${mode}] unpackaged without the env var → refused`, () => {
    const { result, calls } = plan({ mode, isPackaged: false, downloadedZipPath: null, env: {} });
    assert.equal(result.code, ABORT_CODES.NO_VERIFIED_SOURCE);
    assert.equal(calls.newestZip, 0);
  });

  test(`[${mode}] unpackaged WITH the env var → cache scan allowed, gates still run`, () => {
    const { result, calls } = plan({
      mode,
      isPackaged: false,
      downloadedZipPath: null,
      env: { [DEV_CACHE_SCAN_ENV]: '1' },
    });
    assert.equal(result.ok, true, `dev escape should reach the gates: ${result.code}`);
    assert.equal(result.source, 'dev-cache-scan');
    assert.equal(calls.newestZip, 1);
  });

  test(`[${mode}] dev cache scan still fails closed on a bad hash`, () => {
    const { result } = plan({
      mode,
      isPackaged: false,
      downloadedZipPath: null,
      env: { [DEV_CACHE_SCAN_ENV]: '1' },
      actualSha: SHA_B,
    });
    assert.equal(result.code, ABORT_CODES.SHA512_MISMATCH);
  });
}

test('cache scan honours only the exact "1" opt-in value', () => {
  for (const v of ['0', 'true', 'yes', '', undefined]) {
    const { result } = plan({ isPackaged: false, downloadedZipPath: null, env: { [DEV_CACHE_SCAN_ENV]: v } });
    assert.equal(result.code, ABORT_CODES.NO_VERIFIED_SOURCE, `env value ${JSON.stringify(v)} must not enable the scan`);
  }
});

test('resolveInstallZip: a downloaded file that no longer exists is not silently replaced by a cache scan', () => {
  const res = resolveInstallZip({
    isPackaged: true,
    env: { [DEV_CACHE_SCAN_ENV]: '1' },
    downloadedZipPath: '/gone/update.zip',
    cacheDirs: [CACHE_DIR],
    deps: { exists: () => false, selectNewestZip: () => ZIP_PATH },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, ABORT_CODES.NO_VERIFIED_SOURCE);
});

// ── Platform ────────────────────────────────────────────────────────────────

for (const mode of ALL_MODES) {
  test(`[${mode}] non-darwin platform installs nothing`, () => {
    const { result, calls } = plan({ mode, platform: 'win32' });
    assert.equal(result.code, ABORT_CODES.UNSUPPORTED_PLATFORM);
    assert.equal(calls.extract, 0);
  });
}

// ── Expected-signer resolution ──────────────────────────────────────────────

test('signer: a Team ID stamped into build-info wins over the host bundle', () => {
  const { result } = plan({
    buildInfo: { expectedTeamId: OTHER_TEAM },
    updateTeam: OTHER_TEAM,
    hostTeam: TEAM,
  });
  assert.equal(result.ok, true);
  assert.equal(result.teamId, OTHER_TEAM);
  assert.equal(result.signerSource, 'build-info');
});

test('signer: a stamped Team ID that the update does not carry still aborts', () => {
  const { result } = plan({ buildInfo: { expectedTeamId: OTHER_TEAM }, updateTeam: TEAM });
  assert.equal(result.code, ABORT_CODES.SIGNER_MISMATCH);
});

test('signer: a malformed stamped Team ID is ignored, not trusted', () => {
  const { result } = plan({ buildInfo: { expectedTeamId: 'nope' }, hostTeam: TEAM });
  assert.equal(result.ok, true);
  assert.equal(result.signerSource, 'host-bundle', 'a bad stamp must fall through to the host bundle, not pass');
  assert.equal(result.teamId, TEAM);
});

test('signer: an unsigned running app can name no expected signer → refuses', () => {
  // This is the shipped `--config.mac.identity=null` case. The refusal is the
  // intended outcome, not a degraded mode.
  const { result } = plan({ mode: 'private-auto-manual', hostUnsigned: true });
  assert.equal(result.code, ABORT_CODES.NO_EXPECTED_SIGNER);
});

test('signer: an ad-hoc signed running app can name no expected signer → refuses', () => {
  const res = L.resolveExpectedSigner({
    buildInfo: {},
    hostBundlePath: HOST_APP,
    deps: { exec: () => ({ status: 0, stdout: '', stderr: codesignText({ adhoc: true, devId: false, teamId: '' }) }) },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, ABORT_CODES.NO_EXPECTED_SIGNER);
});

// ── codesign output parsing ─────────────────────────────────────────────────

test('parseCodesignInfo reads team, authority chain and ad-hoc state', () => {
  const info = parseCodesignInfo(codesignText({ teamId: TEAM }));
  assert.equal(info.teamId, TEAM);
  assert.equal(info.adhoc, false);
  assert.equal(info.hasDeveloperIdAuthority, true);
  assert.equal(info.identifier, 'com.fanmetrics.app');
});

test('parseCodesignInfo treats "TeamIdentifier=not set" as no team', () => {
  const info = parseCodesignInfo(codesignText({ teamId: '', devId: false }));
  assert.equal(info.teamId, null);
  assert.equal(info.hasDeveloperIdAuthority, false);
});

test('verifyBundleSignature refuses when codesign itself cannot run', () => {
  const res = L.verifyBundleSignature({
    bundlePath: STAGED_APP,
    expectedTeamId: TEAM,
    deps: { exec: () => { throw new Error('ENOENT'); } },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, ABORT_CODES.CODESIGN_UNAVAILABLE);
});

test('verifyBundleSignature runs --verify --deep --strict', () => {
  const seen = [];
  L.verifyBundleSignature({
    bundlePath: STAGED_APP,
    expectedTeamId: TEAM,
    deps: {
      exec: (cmd, args) => {
        seen.push(args);
        return args[0] === '--verify'
          ? { status: 0, stdout: '', stderr: '' }
          : { status: 0, stdout: '', stderr: codesignText({ teamId: TEAM }) };
      },
    },
  });
  const verifyArgs = seen.find(a => a[0] === '--verify');
  assert.ok(verifyArgs.includes('--deep'), '--deep is required');
  assert.ok(verifyArgs.includes('--strict'), '--strict is required');
});

// ── codesign is never resolved through $PATH ────────────────────────────────
//
// F-S01: a bare `codesign` would be looked up in $PATH by spawn, so anything
// able to prepend a directory to the launch environment could substitute a
// binary that reports a forged pass. Both call sites must name the absolute
// system path.

test('codesign is invoked by absolute path at both call sites', () => {
  assert.equal(L.CODESIGN_BIN, '/usr/bin/codesign');

  const cmds = [];
  const spy = (cmd, args) => {
    cmds.push(cmd);
    return args[0] === '--verify'
      ? { status: 0, stdout: '', stderr: '' }
      : { status: 0, stdout: '', stderr: codesignText({ teamId: TEAM }) };
  };

  L.verifyBundleSignature({ bundlePath: STAGED_APP, expectedTeamId: TEAM, deps: { exec: spy } });
  L.resolveExpectedSigner({ buildInfo: {}, hostBundlePath: HOST_APP, deps: { exec: spy } });

  assert.ok(cmds.length >= 3, 'both --verify and -dv reads must have run');
  for (const cmd of cmds) assert.equal(cmd, '/usr/bin/codesign');
});

test('a PATH-shadowing fake codesign is never consulted', { skip: process.platform !== 'darwin' ? 'macOS only' : false }, () => {
  // Plant a forging `codesign` first on $PATH. It records that it ran and, if
  // consulted, would report a clean Developer ID signature for the expected
  // team — i.e. it would turn Gate 3 green for an attacker-supplied bundle.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-path-shadow-'));
  const marker = path.join(dir, 'FAKE-WAS-RUN');
  const fake = path.join(dir, 'codesign');
  fs.writeFileSync(fake, [
    '#!/bin/sh',
    `touch ${JSON.stringify(marker)}`,
    'echo "Identifier=com.fanmetrics.app" 1>&2',
    `echo "TeamIdentifier=${TEAM}" 1>&2`,
    'echo "Authority=Developer ID Application: Forged (XXXXXXXXXX)" 1>&2',
    'exit 0',
  ].join('\n'));
  fs.chmodSync(fake, 0o755);

  // A real bundle path that exists but is not Developer ID signed, so the
  // genuine /usr/bin/codesign must refuse it.
  const bundle = path.join(dir, 'Not An App.app');
  fs.mkdirSync(bundle);

  const prevPath = process.env.PATH;
  process.env.PATH = dir;
  let res;
  let fakeRan;
  try {
    res = L.verifyBundleSignature({
      bundlePath: bundle,
      expectedTeamId: TEAM,
      // Same shape as electron/main.js's _execSync.
      deps: { exec: (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) },
    });
    fakeRan = fs.existsSync(marker);
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(fakeRan, false, 'the PATH-planted codesign must never be executed');
  assert.equal(res.ok, false, 'an unsigned bundle must still be refused');
});

// ── latest-mac.yml parsing ──────────────────────────────────────────────────

test('parseLatestMacYml reads the electron-builder shape', () => {
  const p = parseLatestMacYml(ymlFor(ZIP_NAME, SHA_A));
  assert.equal(p.ok, true);
  assert.equal(p.version, '3.1.0');
  assert.equal(p.path, ZIP_NAME);
  assert.equal(p.sha512, SHA_A);
  assert.equal(p.files.length, 1);
  assert.equal(p.files[0].sha512, SHA_A);
});

test('parseLatestMacYml rejects a document with no hash', () => {
  assert.equal(parseLatestMacYml('version: 1.0.0\npath: a.zip\n').ok, false);
});

test('parseLatestMacYml rejects a wrong-shape hash rather than accepting it', () => {
  const p = parseLatestMacYml(`version: 1\npath: a.zip\nsha512: notarealhash\n`);
  assert.equal(p.ok, false);
  assert.equal(p.reason, 'bad-sha512-shape');
});

test('parseLatestMacYml does not let a nested key masquerade as the top-level hash', () => {
  // A nested sha512 under a files entry must not become the document hash.
  const p = parseLatestMacYml([
    'version: 1.0.0',
    'files:',
    `  - url: a.zip`,
    `    sha512: ${SHA_A}`,
    'path: b.zip',
  ].join('\n'));
  assert.equal(p.ok, true);
  assert.equal(p.sha512, null, 'top-level sha512 was absent and must stay absent');
  const picked = selectExpectedSha512({ parsed: p, zipBasename: 'b.zip' });
  assert.equal(picked.ok, false, 'b.zip has no bound hash and must not borrow a.zip\'s');
});

test('selectExpectedSha512 binds the hash to the exact file name', () => {
  const p = parseLatestMacYml(ymlFor(ZIP_NAME, SHA_A));
  assert.deepEqual(selectExpectedSha512({ parsed: p, zipBasename: ZIP_NAME }), { ok: true, sha512: SHA_A });
  assert.equal(selectExpectedSha512({ parsed: p, zipBasename: 'other.zip' }).ok, false);
});

test('selectExpectedSha512 handles percent-encoded urls', () => {
  const p = parseLatestMacYml(ymlFor('Fanmetrics%2D3.1.0-mac.zip', SHA_A));
  assert.deepEqual(selectExpectedSha512({ parsed: p, zipBasename: ZIP_NAME }), { ok: true, sha512: SHA_A });
});

test('selectExpectedSha512 accepts an electron-updater UpdateInfo object unchanged', () => {
  const info = { version: '3.1.0', path: ZIP_NAME, sha512: SHA_A, files: [{ url: ZIP_NAME, sha512: SHA_A }] };
  assert.deepEqual(selectExpectedSha512({ parsed: info, zipBasename: ZIP_NAME }), { ok: true, sha512: SHA_A });
});

// ── Bundle discovery ────────────────────────────────────────────────────────

function fakeFs(tree) {
  return {
    readdirSync: (d) => {
      if (!(d in tree)) throw new Error('ENOENT');
      return tree[d].map(name => ({ name, isDirectory: () => true }));
    },
  };
}

test('findAppBundle finds the single bundle at the archive root', () => {
  const fsLike = fakeFs({ '/x': ['Fanmetrics.app'], '/x/Fanmetrics.app': [] });
  assert.equal(findAppBundle('/x', fsLike), path.join('/x', 'Fanmetrics.app'));
});

test('findAppBundle finds a bundle one level down', () => {
  const fsLike = fakeFs({ '/x': ['inner'], '/x/inner': ['Fanmetrics.app'] });
  assert.equal(findAppBundle('/x', fsLike), path.join('/x', 'inner', 'Fanmetrics.app'));
});

test('findAppBundle refuses to pick when the archive holds two bundles', () => {
  const fsLike = fakeFs({ '/x': ['A.app', 'B.app'], '/x/A.app': [], '/x/B.app': [] });
  assert.equal(findAppBundle('/x', fsLike), null, 'ambiguous archives must not resolve to "the first one found"');
});

test('findAppBundle returns null for an empty archive', () => {
  assert.equal(findAppBundle('/x', fakeFs({ '/x': [] })), null);
});

// ── The generated script STRING — what would actually ship ──────────────────
// These assertions run against the script text the planner hands to main.js,
// not against the source of this repo.

function shippedScript(mode) {
  const { result } = plan({ mode });
  assert.equal(result.ok, true);
  return result.script;
}

for (const mode of MANUAL_MODES) {
  test(`[${mode}] generated script contains no quarantine stripping`, () => {
    const s = shippedScript(mode);
    assert.ok(!/quarantine/i.test(s), 'the generated script must never mention quarantine');
    assert.ok(!/\bxattr\b/.test(s), 'the generated script must never invoke xattr');
  });

  test(`[${mode}] generated script neither expands nor chooses an archive`, () => {
    const s = shippedScript(mode);
    assert.ok(!/\bunzip\b/.test(s), 'expansion happens in-process, under the gates — not in the detached script');
    assert.ok(!/\bditto\b/.test(s));
    assert.ok(!/\bfind .*-name .*\.app/.test(s), 'the script must not search for a bundle to install');
    assert.ok(!s.includes(ZIP_PATH), 'the script must not reference the archive at all');
  });

  test(`[${mode}] generated script re-checks the signature immediately before the swap`, () => {
    const s = shippedScript(mode);
    // Anchored to line start and to the `if !` failure form. A bare substring
    // search passes for `echo /usr/bin/codesign --verify ...` too, so it cannot
    // tell an invocation from a mention.
    assert.ok(
      /^if ! \/usr\/bin\/codesign --verify --deep --strict '/m.test(s),
      'the structural re-check must be a real invocation whose failure is handled',
    );
    const codesignAt = s.search(/^if ! \/usr\/bin\/codesign --verify --deep --strict '/m);
    const swapAt = s.indexOf(`mv '${HOST_APP}'`);
    assert.ok(swapAt > -1);
    assert.ok(codesignAt < swapAt, 'the re-check must precede the swap');
  });

  test(`[${mode}] generated script re-checks the SIGNER, not just the signature`, () => {
    const s = shippedScript(mode);
    // --verify proves the signature is intact; it accepts any Developer ID.
    // Without an identity comparison a bundle swapped into the staging dir
    // during the quit wait installs.
    assert.ok(
      s.includes(`EXPECTED_TEAM='${TEAM}'`),
      'the expected Developer ID Team must be baked into the script',
    );
    const readAt = s.search(/^if ! SIG_INFO=\$\(\/usr\/bin\/codesign -dv --verbose=4 '/m);
    assert.ok(readAt > -1, 'the script must read the staged bundle signing info');
    assert.ok(
      /^if ! SIG_INFO=\$\(\/usr\/bin\/codesign -dv --verbose=4 '[^\n]*' 2>&1\)/m.test(s),
      'codesign -dv writes to stderr — the redirect must be inside the substitution',
    );
    const compareAt = s.indexOf('if [ "$ACTUAL_TEAM" != "$EXPECTED_TEAM" ]');
    assert.ok(compareAt > -1, 'the script must compare the actual team to the expected team');
    const swapAt = s.indexOf(`mv '${HOST_APP}'`);
    assert.ok(readAt < swapAt && compareAt < swapAt, 'the identity check must precede the swap');
    // A pipe would run the loop in a subshell and lose ACTUAL_TEAM, which would
    // abort every legitimate install while looking green in a string test.
    assert.ok(s.includes('done <<< "$SIG_INFO"'), 'extraction must not run in a subshell');
    assert.ok(s.includes('ACTUAL_TEAM=""'), 'ACTUAL_TEAM must be initialised — the script runs under set -u');
  });

  test(`[${mode}] generated script never resolves codesign through PATH`, () => {
    const s = shippedScript(mode);
    const calls = s.match(/^if ! .*codesign[^\n]*$/gm) || [];
    assert.equal(calls.length, 2, 'exactly two codesign invocations: structural, then identity');
    // Exact argument lists, not `includes`. An extra bundle path would satisfy
    // a containment check while letting the FIRST TeamIdentifier in the output
    // come from a different bundle than the one being installed.
    assert.deepEqual(calls, [
      `if ! /usr/bin/codesign --verify --deep --strict '${STAGED_APP}'; then`,
      `if ! SIG_INFO=$(/usr/bin/codesign -dv --verbose=4 '${STAGED_APP}' 2>&1); then`,
    ], 'each codesign call must name the staged bundle and nothing else');
  });

  test(`[${mode}] a signer mismatch ABORTS the script, it does not just get noticed`, () => {
    const s = shippedScript(mode);
    // Proving a comparison exists says nothing about what happens when it fails.
    // Pin the whole branch: mismatch -> clean up -> exit non-zero, before any mv.
    const start = s.indexOf('if [ "$ACTUAL_TEAM" != "$EXPECTED_TEAM" ]');
    assert.ok(start > -1, 'the mismatch comparison must exist');
    const branch = s.slice(start, s.indexOf('\nfi', start));
    assert.ok(/exit 1/.test(branch), 'a signer mismatch must exit non-zero');
    assert.ok(/rm -rf /.test(branch), 'a signer mismatch must discard the staged tree');
    assert.ok(!/\bmv\b/.test(branch), 'nothing may be moved on the mismatch path');
    assert.ok(s.indexOf('exit 1', start) < s.indexOf(`mv '${HOST_APP}'`), 'the abort precedes any swap');

    // Same for the empty-team guard and the unreadable-signature path.
    for (const guard of ['if [ -z "$EXPECTED_TEAM" ]', 'if ! SIG_INFO=$(']) {
      const at = s.indexOf(guard);
      assert.ok(at > -1, `guard must exist: ${guard}`);
      const block = s.slice(at, s.indexOf('\nfi', at));
      assert.ok(/exit 1/.test(block), `guard must abort: ${guard}`);
    }
  });

  test(`[${mode}] generated script installs exactly the bundle that was verified`, () => {
    const s = shippedScript(mode);
    assert.ok(s.includes(`'${STAGED_APP}'`), 'script must name the verified bundle path literally');
  });

  test(`[${mode}] generated script restores the previous app on failure`, () => {
    const s = shippedScript(mode);
    assert.ok(s.includes(`mv '${HOST_APP}.bak' '${HOST_APP}'`), 'a failed swap must restore the backup');
    // The backup is only discarded after the swapped bundle looks like an app.
    const plistCheck = s.indexOf('Contents/Info.plist');
    const backupRemoval = s.lastIndexOf(`rm -rf '${HOST_APP}.bak'`);
    assert.ok(plistCheck > -1, 'script must sanity-check the swapped bundle');
    assert.ok(plistCheck < backupRemoval, 'the backup must survive until the swapped bundle is checked');
  });

  test(`[${mode}] generated script waits for the app pid before touching anything`, () => {
    const s = shippedScript(mode);
    assert.ok(s.includes('APP_PID=4242'));
    const wait = s.indexOf('kill -0');
    assert.ok(wait > -1 && wait < s.indexOf(`mv '${HOST_APP}'`));
  });
}

test('buildSwapScript shell-quotes paths containing quotes and spaces', () => {
  const nasty = "/Applications/It's a Trap.app";
  const s = buildSwapScript({
    appPid: 1,
    stagedBundlePath: "/tmp/x/It's a Trap.app",
    expectedTeamId: TEAM,
    appPath: nasty,
    tempDir: '/tmp/x',
  });
  assert.ok(s.includes(`'/Applications/It'\\''s a Trap.app'`), 'single quotes must be escaped, not dropped');
  assert.ok(!/[^\\]'s a Trap\.app[^']/.test(s.replace(/'\\''/g, '__ESC__')));
});

test('buildSwapScript coerces the pid to a number (no shell injection via pid)', () => {
  const s = buildSwapScript({
    appPid: '1; rm -rf /',
    stagedBundlePath: '/tmp/x/A.app',
    expectedTeamId: TEAM,
    appPath: '/Applications/A.app',
    tempDir: '/tmp/x',
  });
  assert.ok(!s.includes('rm -rf /\n'), 'a non-numeric pid must not reach the script body');
  assert.ok(/APP_PID=(1|NaN)\b/.test(s));
});

test('buildSwapScript refuses the swap when no expected team is supplied', () => {
  const s = buildSwapScript({
    appPid: 1,
    stagedBundlePath: '/tmp/x/A.app',
    appPath: '/Applications/A.app',
    tempDir: '/tmp/x',
  });
  // Fail closed, not skip-the-check: an absent team must abort, never wave through.
  assert.ok(s.includes("EXPECTED_TEAM=''"), 'an absent team must render as the empty value');
  const guardAt = s.indexOf('if [ -z "$EXPECTED_TEAM" ]');
  assert.ok(guardAt > -1, 'the script must guard on the empty team');
  assert.ok(guardAt < s.indexOf("mv '/Applications/A.app'"), 'the guard must precede the swap');
});

for (const bad of ['nope', '', 'ab12cd34ef', "AB12CD34EF'; rm -rf /", 'AB12CD34EFG', null, undefined, 42]) {
  test(`buildSwapScript refuses a malformed team id rather than interpolating it (${JSON.stringify(bad)})`, () => {
    const s = buildSwapScript({
      appPid: 1,
      stagedBundlePath: '/tmp/x/A.app',
      expectedTeamId: bad,
      appPath: '/Applications/A.app',
      tempDir: '/tmp/x',
    });
    assert.ok(s.includes("EXPECTED_TEAM=''"), 'a malformed team must degrade to the empty value');
    if (typeof bad === 'string' && bad !== '') {
      assert.ok(!s.includes(`EXPECTED_TEAM='${bad}'`), 'a malformed team must never be interpolated');
    }
    assert.ok(!s.includes('rm -rf /\n'), 'no injected command may reach the script body');
  });
}

test('the generated identity check actually extracts a TeamIdentifier from real codesign output', () => {
  // A string assertion cannot prove the bash parses. Run the extraction the
  // script uses against this machine's own codesign, on a real bundle.
  const s = buildSwapScript({
    appPid: 1,
    stagedBundlePath: '/tmp/x/A.app',
    expectedTeamId: TEAM,
    appPath: '/Applications/A.app',
    tempDir: '/tmp/x',
  });
  const block = s.slice(s.indexOf('ACTUAL_TEAM=""'), s.indexOf('if [ "$ACTUAL_TEAM"'));
  assert.ok(block.includes('TeamIdentifier=*)'), 'sanity: extraction block located');

  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-extract-'));
  try {
    const probe = path.join(probeDir, 'probe.sh');
    fs.writeFileSync(probe, [
      'set -u',
      'if ! SIG_INFO=$(/usr/bin/codesign -dv --verbose=4 "$1" 2>&1); then echo "READ-FAIL"; exit 1; fi',
      block,
      'echo "TEAM=[$ACTUAL_TEAM]"',
    ].join('\n'));

    // Preflight the ENVIRONMENT separately, so that "codesign is unavailable"
    // is the only thing that can skip this test. Previously any non-zero exit
    // was treated as unavailability, which meant a syntax error in the
    // generated block (a deleted `esac`, say) reported success.
    const BUNDLE = '/System/Applications/Calculator.app';
    if (!fs.existsSync('/usr/bin/codesign') || !fs.existsSync(BUNDLE)) return;
    const available = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', BUNDLE], { encoding: 'utf8' });
    if (available.status !== 0) return; // genuinely no usable codesign here

    // From here the probe MUST succeed — its failure is the repo's bug, not the host's.
    const syntax = spawnSync('bash', ['-n', probe], { encoding: 'utf8' });
    assert.strictEqual(syntax.status, 0, `the generated block must be valid bash: ${syntax.stderr}`);

    // Calculator.app is signed by Apple with TeamIdentifier=not set. The value
    // is two words; a naive word-split would truncate it, and it must never
    // compare equal to a 10-character team id.
    const r = spawnSync('bash', [probe, BUNDLE], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `the extraction probe must run cleanly: ${r.stderr}`);
    assert.ok(!/READ-FAIL/.test(r.stdout), 'codesign was available in preflight; the probe must not fail to read');
    assert.match(r.stdout, /TEAM=\[not set\]/, 'the whole TeamIdentifier value must be captured, spaces included');
    assert.ok(!/^TEAM=\[[A-Z0-9]{10}\]$/m.test(r.stdout), 'a team-less bundle must not yield a team id');
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
});

// ── Source-level reintroduction guard ───────────────────────────────────────
// The string assertions above are the real gate (they test what would ship).
// This one only stops the removed line from creeping back into the updater
// sources during a future edit.

test('no updater source reintroduces a quarantine strip', () => {
  const fs = require('fs');
  for (const rel of ['../electron/updater-logic.js', '../electron/main.js']) {
    const src = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    assert.ok(!/com\.apple\.quarantine/.test(src), `${rel} must not reference the quarantine attribute`);
    assert.ok(!/\bxattr\b/.test(src), `${rel} must not invoke xattr`);
  }
});

// ── Regression guard: the pre-S-01 fail-open behaviours ─────────────────────

test('regression: a missing yml no longer means "install anyway"', () => {
  // Before S-01 the entire hash check sat behind `if (fs.existsSync(ymlPath))`.
  for (const mode of ALL_MODES) {
    const { result, calls } = plan({ mode, absent: [YML_PATH] });
    assert.equal(result.ok, false);
    assert.equal(result.code, ABORT_CODES.METADATA_MISSING);
    assert.equal(calls.extract, 0);
  }
});

test('regression: an unreadable yml no longer means "install anyway"', () => {
  // Before S-01 the read/parse failure was caught and explicitly non-fatal.
  for (const mode of ALL_MODES) {
    const { result } = plan({ mode, readThrows: YML_PATH });
    assert.equal(result.code, ABORT_CODES.METADATA_UNREADABLE);
  }
});

test('regression: a planted newest-by-mtime cache zip cannot be selected by a packaged app', () => {
  for (const mode of ALL_MODES) {
    const { result, calls } = plan({
      mode,
      isPackaged: true,
      downloadedZipPath: null,
      env: { [DEV_CACHE_SCAN_ENV]: '1', SOME_OTHER_VAR: '1' },
    });
    assert.equal(result.code, ABORT_CODES.NO_VERIFIED_SOURCE);
    assert.equal(calls.newestZip, 0);
  }
});

test('regression: a matching planted yml is still refused without a signature match', () => {
  // The classic bypass: attacker writes both the zip AND a yml whose sha512
  // matches it. The hash gate passes; the signer gate must not.
  const { result } = plan({
    mode: 'private-auto-manual',
    isPackaged: false,
    downloadedZipPath: null,
    env: { [DEV_CACHE_SCAN_ENV]: '1' },
    updateTeam: OTHER_TEAM,
  });
  assert.equal(result.code, ABORT_CODES.SIGNER_MISMATCH);
});
