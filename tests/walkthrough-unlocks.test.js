'use strict';

// tests/walkthrough-unlocks.test.js — optimize-16 w2a1 (unit 2.9), 2026-09-25.
// DESIGN-1.6 §5.8 "Capture walkthrough", DATA-BLUEPRINT §6.4.
//
// Every walkthrough step says what it unlocks ("Unlocks: Screen › Section"),
// or says it is not shown in this version and can be skipped. Pinned here:
//   · each step carries exactly one of `unlocks` (non-empty, well-formed) or
//     `skip: true`;
//   · a skip step is never queued: no capture-queue gesture points at one;
//   · a skip step never holds a REQUIRED checklist role (it would contradict
//     Finish & import);
//   · a queued gesture's "Unlocks" agrees with its walkthrough step's;
//   · every checklist role has owner words (CAPTURE_ROLE_WORDS), so "Last
//     time you skipped" never prints a role id;
//   · the file stays presentation-only: it publishes two globals and makes no
//     request.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const WALK_SRC = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'capture-panel', 'walkthrough.js'), 'utf8');
const { SPECS } = require('../electron/internal-tier/observer/checklist-spec.js');
const queue = require('../electron/v2/read-models/presentation/collection/capture-queue.js');

const win = {};
vm.runInNewContext(WALK_SRC, { window: win });
const WALK = win.CAPTURE_WALKTHROUGH;
const WORDS = win.CAPTURE_ROLE_WORDS;

// The screens a step may name (the 1.6 sidebar, §5.1) and their sections.
const SCREENS = new Set(['Today', 'Roster', 'Content', 'Music', 'Audience', 'Ask', 'Reports']);

test('every step carries exactly one of unlocks or skip', () => {
  let steps = 0;
  for (const [platform, list] of Object.entries(WALK)) {
    for (const s of list) {
      steps += 1;
      const hasU = Array.isArray(s.unlocks) && s.unlocks.length > 0;
      const hasSkip = s.skip === true;
      assert.ok(hasU !== hasSkip, `${platform}.${s.id}: exactly one of unlocks / skip`);
      if (hasU) {
        for (const u of s.unlocks) {
          assert.ok(SCREENS.has(u.screen), `${platform}.${s.id}: unknown screen ${u.screen}`);
          assert.equal(typeof u.section, 'string');
          assert.ok(u.section.length > 0, `${platform}.${s.id}: a section is named`);
        }
      }
    }
  }
  assert.ok(steps >= 40, 'every platform walkthrough was read');
});

test('a skip step is never queued', () => {
  const { GESTURES } = queue.CONSTANTS;
  for (const [key, g] of Object.entries(GESTURES)) {
    const step = (WALK[g.step.platform] || []).find((s) => s.id === g.step.id);
    assert.ok(step, `${key}: its walkthrough step exists`);
    assert.notEqual(step.skip, true, `${key} is queued, so its step must have a reader`);
  }
});

test('a queued gesture unlocks the same screen and section as its step', () => {
  const { GESTURES } = queue.CONSTANTS;
  for (const [key, g] of Object.entries(GESTURES)) {
    const step = (WALK[g.step.platform] || []).find((s) => s.id === g.step.id);
    const q = g.unlocks.map((u) => `${u.screen} › ${u.section}`).sort();
    const w = step.unlocks.map((u) => `${u.screen} › ${u.section}`).sort();
    assert.deepEqual(JSON.parse(JSON.stringify(w)), q, `${key}: the queue and the walkthrough say the same thing`);
  }
});

test('a skip step holds no required checklist role', () => {
  for (const [platform, list] of Object.entries(WALK)) {
    const required = new Set(SPECS[platform].items.filter((i) => i.required).map((i) => i.role));
    for (const s of list.filter((x) => x.skip)) {
      for (const r of s.roles) assert.ok(!required.has(r), `${platform}.${s.id}: ${r} is required, so the step cannot say skip`);
    }
  }
});

test('every checklist role has owner words', () => {
  for (const [platform, spec] of Object.entries(SPECS)) {
    for (const item of spec.items) {
      const w = WORDS[platform] && WORDS[platform][item.role];
      assert.ok(typeof w === 'string' && w.length > 1, `${platform}:${item.role} has words`);
      assert.ok(!/[:_]/.test(w), `${platform}:${item.role} words are not an id ("${w}")`);
    }
  }
});

test('the runbook stays presentation-only: four globals, no requests', () => {
  // 2026-09-25 optimize-16 w2a1i: the one progress model adds the shared
  // numbering function and the required-roles mirror (both pure data/logic).
  assert.deepEqual(Object.keys(win).sort(), ['CAPTURE_NUMBER_STEPS', 'CAPTURE_REQUIRED_ROLES', 'CAPTURE_ROLE_WORDS', 'CAPTURE_WALKTHROUGH']);
  assert.ok(!/\b(fetch|XMLHttpRequest|ipcRenderer|require\(|import\s)/.test(WALK_SRC.replace(/\/\/.*$/gm, '')),
    'walkthrough.js makes no request and loads nothing');
});
