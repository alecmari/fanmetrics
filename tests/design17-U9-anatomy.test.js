'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'renderer', 'social');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('U9 calendar: header + layers share one band; no not-connected figure; counts not dots', () => {
  const v = read('screens/event-calendar/view.js');
  const m = read('screens/event-calendar/month.js');
  assert.ok(v.includes('class="cal-band"'));
  assert.ok(m.includes("if (x.nc) return '';"));
  assert.ok(!m.includes("'<i></i>'.repeat(cell.posts)"));
  assert.equal((m.match(/infoTip\(/g) || []).length >= 1, true);
});
test('U9 files: no kicker, header Add hidden when empty', () => {
  const v = read('screens/files/view.js');
  assert.ok(!v.includes('fl-kicker'));
  assert.ok(v.includes("vm.mode === 'deleted' || vm.empty"));
});
