#!/usr/bin/env node
/**
 * Headless round-trip for the setup-profile bundle:
 *   1. buildBundle() from the real user store (read-only)
 *   2. writeBundleToPath() to a temp file
 *   3. re-read and applyBundle() into an isolated userData directory
 *   4. verify accounts + schedule settings landed correctly and NO secrets leaked
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');

// Stub electron.app before any store code loads. We point the SOURCE store at
// the real user dir for the export, then flip it to a clean temp dir for the
// import so the two never touch each other's files.
const Module = require('module');
const originalResolve = Module._resolveFilename;
const stubState = { userDataPath: null };
const stubModulePath = path.join(__dirname, '_electron-stub.js');
fs.writeFileSync(
  stubModulePath,
  `const state = require(${JSON.stringify(path.join(__dirname, '_stub-state.js'))});
   module.exports = {
     app: { getPath: () => state.userDataPath },
     BrowserWindow: { getAllWindows: () => [] },
     ipcMain: { handle: () => {} },
     dialog: {},
     shell: { openExternal: () => {} },
   };\n`
);
fs.writeFileSync(
  path.join(__dirname, '_stub-state.js'),
  'module.exports = { userDataPath: null };'
);
const stubState2 = require('./_stub-state.js');
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === 'electron') return stubModulePath;
  return originalResolve.call(this, request, parent, ...rest);
};

(async () => {
  const realUserData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-setup-roundtrip-'));
  console.log('[setup] real userData:', realUserData);
  console.log('[setup] temp userData:', tempUserData);

  // ---- EXPORT from real ----
  stubState2.userDataPath = realUserData;
  // Force re-require of store with this stub state
  delete require.cache[require.resolve('../electron/store')];
  delete require.cache[require.resolve('../electron/setup-profile')];
  delete require.cache[require.resolve('../electron/store/shared/paths')];
  const setupProfile1 = require('../electron/setup-profile');

  const bundle = setupProfile1.buildBundle();
  console.log(`[export] bundle: schema=${bundle.schema} v=${bundle.version} accounts=${bundle.accounts.length}`);

  // Secrets check: walk the bundle JSON and confirm no api-token-like keys
  const bundleJson = JSON.stringify(bundle);
  for (const forbidden of ['apifyToken', 'youtubeApiKey', 'sessionid', 'msToken', 'c_user']) {
    if (bundleJson.includes(forbidden)) {
      console.error('[safety] LEAK: bundle contains', forbidden);
      process.exit(2);
    }
  }
  console.log('[safety] no token/session/cookie substrings found in bundle');

  const bundlePath = path.join(tempUserData, 'setup-bundle.json');
  setupProfile1.writeBundleToPath(bundlePath, bundle);
  console.log('[export] wrote', bundlePath, 'size=', fs.statSync(bundlePath).size);

  // ---- IMPORT into empty temp userData ----
  stubState2.userDataPath = tempUserData;
  // Start the destination clean (no accounts.json, no settings.json)
  for (const k of Object.keys(require.cache)) {
    if (k.includes('/electron/store') || k.includes('/electron/setup-profile')) delete require.cache[k];
  }
  const setupProfile2 = require('../electron/setup-profile');
  const store2 = require('../electron/store');

  const importedBundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  const result = await setupProfile2.applyBundle(importedBundle);
  console.log('[import] result:', JSON.stringify(result, null, 2));

  // ---- VERIFY ----
  const destAccounts = store2.loadAccounts();
  console.log(`[verify] dest accounts: ${destAccounts.accounts.length}`);

  const expectedNames = new Set(bundle.accounts.map((a) => a.name.toLowerCase()));
  const actualNames = new Set(destAccounts.accounts.map((a) => a.name.toLowerCase()));

  let ok = true;
  for (const n of expectedNames) {
    if (!actualNames.has(n)) {
      console.error('[verify] missing account:', n);
      ok = false;
    }
  }
  if (destAccounts.accounts.length !== bundle.accounts.length) {
    console.error(`[verify] count mismatch: exported ${bundle.accounts.length}, imported ${destAccounts.accounts.length}`);
    ok = false;
  }

  // Validate that per-artist schedule map was remapped to new account ids
  const destSettings = store2.loadSettings();
  const perArtist = destSettings.autoScrapePerArtist || {};
  const newAccountIds = new Set(destAccounts.accounts.map((a) => a.id));
  for (const id of Object.keys(perArtist)) {
    if (!newAccountIds.has(id)) {
      console.error('[verify] perArtist key not mapped to a dest account id:', id);
      ok = false;
    }
  }
  console.log(`[verify] perArtist entries after remap: ${Object.keys(perArtist).length}`);

  // Confirm no secrets were leaked into the dest settings
  if (destSettings.apifyToken) { console.error('[safety] dest settings.apifyToken set — leak!'); ok = false; }
  if (destSettings.youtubeApiKey) { console.error('[safety] dest settings.youtubeApiKey set — leak!'); ok = false; }

  // Confirm platform sub-shapes survived (usernames/urls)
  for (const src of bundle.accounts) {
    const dst = destAccounts.accounts.find((a) => a.name.toLowerCase() === src.name.toLowerCase());
    if (!dst) continue;
    for (const k of Object.keys(src.platforms)) {
      const a = src.platforms[k];
      const b = dst.platforms[k];
      if (!b) { console.error('[verify] dst missing platform', src.name, k); ok = false; continue; }
      if (!!a.enabled !== !!b.enabled) { console.error('[verify] enabled mismatch', src.name, k); ok = false; }
      if ((a.username || '') !== (b.username || '')) { console.error('[verify] username mismatch', src.name, k, a.username, 'vs', b.username); ok = false; }
      if ((a.url || '') !== (b.url || '')) { console.error('[verify] url mismatch', src.name, k); ok = false; }
    }
  }

  fs.rmSync(tempUserData, { recursive: true, force: true });
  fs.rmSync(stubModulePath, { force: true });
  fs.rmSync(path.join(__dirname, '_stub-state.js'), { force: true });
  console.log(ok ? '[round-trip] OK' : '[round-trip] FAILED');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
