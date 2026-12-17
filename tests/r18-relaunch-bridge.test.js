'use strict';

// Release 18 (sync-flags) fix round 1, critic finding 3: the Settings › Team
// and Welcome "Restart" needs an app.relaunch bridge.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// Fix round 1, finding 3: the Restart the brief asked for. A real bridge
// (contract + preload + handler), and it quits through before-quit so the team
// lease is released and SQLite closes (app.quit, never app.exit).
test('relaunch bridge: app:relaunch in the contract, mirrored in preload as api.app.relaunch, handled with relaunch + quit', () => {
  const fs = require('fs');
  const { CHANNELS } = require('../electron/ipc-contract');
  assert.equal(CHANNELS.APP.RELAUNCH, 'app:relaunch');
  const pre = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  assert.match(pre, /RELAUNCH: 'app:relaunch'/);
  assert.match(pre, /relaunch:\s+\(\) => ipcRenderer\.invoke\(C\.APP\.RELAUNCH\)/);
  const h = fs.readFileSync(path.join(ROOT, 'electron/ipc-handlers.js'), 'utf8');
  const at = h.indexOf('ipcMain.handle(CHANNELS.APP.RELAUNCH');
  assert.ok(at > 0, 'handler registered');
  const body = h.slice(at, h.indexOf('});', h.indexOf('return { ok: true, relaunching: true }', at)));
  assert.match(body, /validateSender\(event\)/);
  assert.match(body, /app\.relaunch\(\);\s*app\.quit\(\)/);
  assert.doesNotMatch(body, /app\.exit/);
});
