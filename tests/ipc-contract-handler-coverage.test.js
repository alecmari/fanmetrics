'use strict';

// Iteration 12 (deep audit, Doc vs reality): pin every CHANNELS entry in
// electron/ipc-contract.js against the registered ipcMain.handle(...) calls
// across the electron/ tree. The preload-channels-mirror test already
// covers contract ↔ preload sync; this complements it with contract ↔
// handler sync so a freshly-declared channel that nobody actually
// registered surfaces at CI time rather than as a cryptic "no handler
// registered" runtime error in production.
//
// Push-only channels (main → renderer events) are excluded — they have
// no handler by design. The list is hand-maintained next to the contract
// for clarity; add to it explicitly when introducing a new push channel.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { CHANNELS } = require('../electron/ipc-contract');

// Hand-maintained list of push-only channels (main → renderer). Keep this
// in sync with the JSDoc comments in ipc-contract.js — if you add a new
// push channel there, add the literal here too.
const PUSH_ONLY_CHANNELS = new Set([
  'update:status',
  'storage:health',
  'auto-scrape:done',
  'scrape:progress',
  'comments:progress',
  'activity:update',
  'import:bootstrap:update',
  'capture:status',
  'creative:progress',
  'creative:model:progress',
  'team:event',
  // 1.7 edition sync: main -> renderer push after an apply, a publish or a state change.
  'sync:edition-changed',
  // 2026-09-25 optimize-16 w1c (unit 1.9, G-RT): nativeTheme a11y push.
  'theme:a11y:changed',
  // 2026-09-25 optimize-16 w2b2 (u211): notification / menu-bar click-through
  // push (electron/menubar/index.js openArtistAt → preload nav.onOpenArtistAt).
  'nav:open-artist-at',
  // 2026-09-27 optimize-16 w2c: native application menu commands
  // (electron/app-menu.js menuCommand → preload nav.onMenuCommand).
  'nav:menu-command',
  // 2026-10-01 1.7 UI (U0b): files stage-all progress and the digest
  // notification click-through (electron/ipc/files-handlers.js, digest-handlers.js).
  'files:progress',
  'digest:open',
  // PLAN-TEAM-SYNC U8: lease status changed (electron/ipc/team-capture-handlers.js
  // broadcast → preload teamCapture.onChanged).
  'team-capture:changed',
]);

function _walkJs(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) _walkJs(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function _allDeclared() {
  const out = new Set();
  for (const [, group] of Object.entries(CHANNELS)) {
    for (const [, v] of Object.entries(group)) out.add(v);
  }
  return out;
}

function _allHandled() {
  const out = new Set();
  // Allow digits in namespace keys (e.g. V2).
  // 1.7 U0b: a renderer → main fire-and-forget channel (files:start-drag) is
  // registered with ipcMain.on; it counts as handled too.
  const re = /ipcMain\.(?:handle|on)\(\s*CHANNELS\.([A-Z][A-Z0-9_]*)\.([A-Z][A-Z0-9_]*)/g;
  const strLitRe = /ipcMain\.handle\(\s*['"]([a-z][a-z0-9:_-]+)['"]/gi;
  const repoElectron = path.resolve(__dirname, '..', 'electron');
  for (const f of _walkJs(repoElectron)) {
    const src = fs.readFileSync(f, 'utf8');
    let m;
    while ((m = re.exec(src)) !== null) {
      const ns = m[1], k = m[2];
      if (CHANNELS[ns] && CHANNELS[ns][k]) out.add(CHANNELS[ns][k]);
    }
    while ((m = strLitRe.exec(src)) !== null) {
      out.add(m[1]);
    }
  }
  return out;
}

test('every request-shaped CHANNELS entry has a registered ipcMain.handle', () => {
  const declared = _allDeclared();
  const handled = _allHandled();
  const missing = [...declared].filter((c) => !handled.has(c) && !PUSH_ONLY_CHANNELS.has(c));
  assert.deepStrictEqual(
    missing,
    [],
    `\n\n❌ Channels declared in electron/ipc-contract.js with no registered handler:\n` +
    `   ${missing.join(', ')}\n\n` +
    `   Either register an ipcMain.handle in electron/ or add the channel to\n` +
    `   the PUSH_ONLY_CHANNELS list in this test (with a code comment in the\n` +
    `   contract marking it main → renderer push-only).\n`,
  );
});

test('every string-literal ipcMain.handle is declared in CHANNELS', () => {
  const declared = _allDeclared();
  // String-literal handlers (those that don't use the CHANNELS table) should
  // be empty in this codebase — the contract is the single source of truth.
  const handled = _allHandled();
  // We can't tell which entries came from string literals vs CHANNELS at this
  // point, so just assert every handled string is declared.
  const orphans = [...handled].filter((c) => !declared.has(c));
  assert.deepStrictEqual(
    orphans,
    [],
    `\n\n❌ Handlers registered for channels not declared in electron/ipc-contract.js:\n` +
    `   ${orphans.join(', ')}\n\n` +
    `   The contract is the single source of truth. Add the channel to the\n` +
    `   contract or remove the orphan handler.\n`,
  );
});

test('PUSH_ONLY_CHANNELS list only contains channels that ARE declared', () => {
  const declared = _allDeclared();
  const stale = [...PUSH_ONLY_CHANNELS].filter((c) => !declared.has(c));
  assert.deepStrictEqual(
    stale,
    [],
    `\n\n❌ The PUSH_ONLY_CHANNELS exemption list contains stale entries:\n` +
    `   ${stale.join(', ')}\n\n` +
    `   Remove them from this test's PUSH_ONLY_CHANNELS set.\n`,
  );
});
