'use strict';
// 2026-09-25 optimize-16 fix D: Mac notifications age out like the Alerts card.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bellRows } = require('../electron/menubar/format.js');

const row = (id, end) => ({ identityFp: id, presentedTier: 'notify', status: 'live', window: end ? { start: end, end } : null });

test('bellRows drops notify rows whose window ended >30 days before the roster clock', () => {
  const vm = { read: true, findings: [row('new', '2026-09-20'), row('edge', '2026-08-21'), row('old', '2025-08-20'), row('nowin', null)] };
  assert.deepEqual(bellRows(vm).map((f) => f.identityFp), ['new', 'edge', 'nowin']);
});

test('bellRows keeps everything when no row carries a window', () => {
  const vm = { read: true, findings: [row('a', null), row('b', null)] };
  assert.equal(bellRows(vm).length, 2);
});
