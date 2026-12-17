'use strict';

// REL-4 — build/notarize.js used to silently `return` when no notarization
// credentials were present, with nothing distinguishing "unsigned dev build,
// nothing to notarize" from "Developer-ID-signed distribution build with
// missing/misconfigured secrets". The latter must be a hard failure: a
// signed-but-unnotarized .app is rejected by Gatekeeper on every machine but
// the one that built it, and must never reach `npm run publish:signed`.
//
// The fix splits the decision into a pure function so it is testable without
// a real signed .app bundle or shelling out to codesign. These tests exercise
// that pure function plus the real (non-throwing) signature-shape predicate,
// and one full end-to-end run of the exported hook against a fake, unsigned
// app bundle so the "nothing to notarize" path is proven live too.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const notarize = require('../build/notarize.js');

test('decideCredentialFailure: credentials present (either mode) always proceeds', () => {
  assert.strictEqual(
    notarize._decideCredentialFailure({ distributionTrack: true, keychainProfile: 'profile', hasIdTriplet: false }),
    null,
  );
  assert.strictEqual(
    notarize._decideCredentialFailure({ distributionTrack: true, keychainProfile: null, hasIdTriplet: true }),
    null,
  );
  assert.strictEqual(
    notarize._decideCredentialFailure({ distributionTrack: false, keychainProfile: 'profile', hasIdTriplet: false }),
    null,
  );
});

test('decideCredentialFailure: no credentials + not distribution-track => skip, not an error', () => {
  const out = notarize._decideCredentialFailure({
    distributionTrack: false, keychainProfile: undefined, hasIdTriplet: false,
  });
  assert.deepStrictEqual(out, { skip: true });
});

test('REL-4: no credentials + Developer-ID-signed (distribution track) => throw, never silent', () => {
  const out = notarize._decideCredentialFailure({
    distributionTrack: true, keychainProfile: undefined, hasIdTriplet: false,
  });
  assert.ok(out && out.skip === false, 'must not be treated as skippable');
  assert.ok(out.error instanceof Error);
  assert.match(out.error.message, /Refusing to continue/i);
  assert.match(out.error.message, /Developer ID Application/i);
  assert.match(out.error.message, /notarization credentials/i);
});

test('isDeveloperIdSigned: recognizes a real Developer ID signature', () => {
  const sample =
    'Executable=/Applications/Fanmetrics.app/Contents/MacOS/Fanmetrics\n' +
    'Identifier=com.fanmetrics.desktop\n' +
    'Authority=Developer ID Application: Some Developer (TEAMID1234)\n' +
    'Authority=Developer ID Certification Authority\n' +
    'Authority=Apple Root CA\n' +
    'TeamIdentifier=TEAMID1234\n';
  assert.strictEqual(notarize._isDeveloperIdSigned(sample), true);
});

test('isDeveloperIdSigned: rejects adhoc signatures even if the string "Developer ID" appears elsewhere', () => {
  const adhoc =
    'Executable=/tmp/Fanmetrics.app/Contents/MacOS/Fanmetrics\n' +
    'Identifier=com.fanmetrics.desktop\n' +
    'Signature=adhoc\n' +
    // A stray mention must not fool the predicate into treating this as
    // distribution-track.
    '# built without Developer ID Application cert\n';
  assert.strictEqual(notarize._isDeveloperIdSigned(adhoc), false);
});

test('isDeveloperIdSigned: rejects an unsigned bundle (codesign error text, no Authority line)', () => {
  const unsigned = 'code object is not signed at all\n';
  assert.strictEqual(notarize._isDeveloperIdSigned(unsigned), false);
});

test('inspectSignature: does not throw for a non-existent app path (survives codesign failing)', () => {
  const bogus = path.join(os.tmpdir(), `notarize-test-missing-${process.pid}-${Date.now()}.app`);
  assert.doesNotThrow(() => {
    const out = notarize._inspectSignature(bogus);
    assert.strictEqual(typeof out, 'string');
  });
});

// ---------------------------------------------------------------------------
// End-to-end: the exported hook itself, against a fake unsigned .app bundle
// and no notarization credentials in the environment. Must resolve (skip),
// never throw and never shell out to notarytool. This is the "dev build,
// nothing to notarize" branch working end to end, not just the pure decision.
// ---------------------------------------------------------------------------

test('notarize(): non-darwin platform is a no-op', async () => {
  await assert.doesNotReject(() => notarize.default({ electronPlatformName: 'win32' }));
});

test('notarize(): unsigned fake .app bundle + no credentials => resolves without throwing', async (t) => {
  const savedEnv = {};
  for (const k of ['APPLE_KEYCHAIN_PROFILE', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  t.after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarize-test-'));
  const appName = 'Fanmetrics';
  // A directory that merely has the right extension is NOT code-signed —
  // codesign will report it as unsigned, which is exactly the "nothing to
  // notarize" case this test proves resolves cleanly.
  fs.mkdirSync(path.join(outDir, `${appName}.app`), { recursive: true });

  const context = {
    electronPlatformName: 'darwin',
    appOutDir: outDir,
    packager: { appInfo: { productFilename: appName, id: 'com.fanmetrics.desktop' } },
  };

  await assert.doesNotReject(() => notarize.default(context));

  fs.rmSync(outDir, { recursive: true, force: true });
});
