'use strict';

// Release 18 sync safety net (HF open item a): the preload bridge forwards the
// cross-check's { force } to main as a plain boolean (sync-health-handlers runs
// it now only for force === true), and nothing else crosses.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const calls = [];
let api = null;
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'api') api = value; } },
    ipcRenderer: {
      invoke: (channel, payload) => { calls.push([channel, payload]); return Promise.resolve({ ok: true }); },
      on: () => {}, removeListener: () => {}, removeAllListeners: () => {}, send: () => {},
    },
    webUtils: { getPathForFile: () => '' },
  },
};
require(path.join(__dirname, '..', 'electron', 'preload.js'));

test('sync.crosscheck forwards { force } as a boolean; sync.flags sends nothing', async () => {
  assert.ok(api && api.sync && typeof api.sync.crosscheck === 'function');
  calls.length = 0;
  await api.sync.crosscheck();
  await api.sync.crosscheck({ force: true });
  await api.sync.crosscheck({ force: 'yes', extra: 'dropped' });
  await api.sync.crosscheck({ force: 0 });
  await api.sync.flags();
  assert.deepEqual(calls, [
    ['sync:crosscheck', { force: false }],
    ['sync:crosscheck', { force: true }],
    ['sync:crosscheck', { force: true }],
    ['sync:crosscheck', { force: false }],
    ['sync:flags', undefined],
  ]);
});
