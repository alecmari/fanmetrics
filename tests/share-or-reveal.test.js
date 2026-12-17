'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { shareOrReveal } = require('../electron/shared/share-or-reveal');

test('darwin: opens the ShareMenu', () => {
  let popped = null;
  class ShareMenu { constructor(o) { this.o = o; } popup(a) { popped = { o: this.o, a }; } }
  const r = shareOrReveal('/x/r.pdf', { platform: 'darwin', electron: { ShareMenu, shell: {} }, win: 'W' });
  assert.deepEqual(r, { success: true, filePath: '/x/r.pdf', shared: true });
  assert.deepEqual(popped.o.filePaths, ['/x/r.pdf']);
});

test('win32: reveals in folder, success not error', () => {
  let shown = null;
  const r = shareOrReveal('C:\\r.pdf', { platform: 'win32', electron: { shell: { showItemInFolder: (p) => { shown = p; } } } });
  assert.equal(r.success, true);
  assert.equal(r.shared, false);
  assert.equal(r.revealed, true);
  assert.equal(r.error, undefined);
  assert.equal(shown, 'C:\\r.pdf');
});

test('win32: reveal failure still reports the saved file', () => {
  const r = shareOrReveal('C:\\r.pdf', { platform: 'win32', electron: { shell: { showItemInFolder() { throw new Error('boom'); } } } });
  assert.equal(r.success, true);
  assert.match(r.error, /boom/);
});
