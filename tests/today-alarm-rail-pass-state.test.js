'use strict';

// today-alarm-rail-pass-state.test.js — closes the false claim a cold
// walkthrough of the packaged 1.5.0 build read off the alarm rail: "The
// detector-pass read model that assigns notify / badge / digest tiers does
// not exist yet" (screens/today/alarm-rail.js). That model shipped in this
// campaign (electron/v2/read-models/findings-read-model.js, migrations
// 051/053, electron/v2/findings/boot-pass.js, adapters/findings-adapter.js,
// and adapters/today-adapter.js's loadFindings, which already composes the
// rail's real `vm.findings` contract with `tierGraded`/`passRan`).
//
// The rail's OWN guard used the stale "not-graded" branch for two different
// facts that today-adapter.js now tells apart:
//   tierGraded:false            the roster genuinely could not be read (no
//                               workspace, a rejected IPC call)
//   tierGraded:true, passRan:false
//                               the roster WAS read and says no detector
//                               pass has ever published for this account —
//                               a data fact, not a read failure
//   tierGraded:true, passRan:true
//                               a pass HAS published; `error` is a real,
//                               graded list and the guard judges it on the
//                               merits (silent when empty — a MEASURED
//                               all-clear, not an unmeasured one)
//
// This file pins that each of the three states renders its own honest
// sentence, and that the retired "does not exist yet" sentence is gone.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadRail() { return import(rendererUrl('screens/today/alarm-rail.js')); }

function plain(html) {
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const UNREADABLE_VM = { workspaceName: 'Elias Thorne III', findings: { tierGraded: false } };
const NO_PASS_VM = {
  workspaceName: 'Elias Thorne III',
  findings: { tierGraded: true, passRan: false, passFoundNothing: null, error: [], connections: null },
};
const GRADED_OPEN_ERROR_VM = {
  workspaceName: 'Elias Thorne III',
  findings: {
    tierGraded: true,
    passRan: true,
    passFoundNothing: false,
    error: [{ label: 'Mr. Synth Man', entity: 'acct-1', gapDays: 9 }],
    connections: null,
  },
};
const GRADED_CLEAN_VM = {
  workspaceName: 'Elias Thorne III',
  findings: { tierGraded: true, passRan: true, passFoundNothing: true, error: [], connections: null },
};

test('state a — tierGraded:true, passRan:true, open errors: the rail shows them, unchanged', async () => {
  const { renderRailHTML } = await loadRail();
  const html = renderRailHTML(GRADED_OPEN_ERROR_VM, []);
  const text = plain(html);
  assert.match(text, /collector error.*open for Elias Thorne III/i);
  assert.match(text, /no widget on this board shows/i);
  assert.doesNotMatch(text, /does not exist yet/i);
});

test('state b — tierGraded:true, passRan:false: names the unrun pass, not a read failure', async () => {
  const { renderRailHTML } = await loadRail();
  const html = renderRailHTML(NO_PASS_VM, []);
  const text = plain(html);
  assert.match(text, /no detector pass is on record for elias thorne iii yet/i);
  assert.match(text, /boot-time pass evaluates every account automatically the next time the app launches/i);
  assert.doesNotMatch(text, /does not exist yet/i);
  assert.doesNotMatch(text, /could not read the finding roster/i,
    'an unrun pass is a data fact, not the same sentence as a failed read');
});

test('state c — tierGraded:false: names an unreadable roster, never "the model does not exist"', async () => {
  const { renderRailHTML } = await loadRail();
  const html = renderRailHTML(UNREADABLE_VM, []);
  const text = plain(html);
  assert.match(text, /could not read the finding roster/i);
  assert.doesNotMatch(text, /does not exist yet/i);
  assert.doesNotMatch(text, /no detector pass is on record/i,
    'a failed read is not the same fact as a readable roster with no pass on record');
});

test('a pass that ran and found nothing is a measured all-clear: the rail stays silent', async () => {
  const { renderRailHTML } = await loadRail();
  assert.equal(renderRailHTML(GRADED_CLEAN_VM, []), '');
});

test('the retired "does not exist yet" sentence is absent from the module source', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'today', 'alarm-rail.js'),
    'utf8',
  );
  assert.doesNotMatch(src, /does not exist yet/i);
  assert.doesNotMatch(src, /detector-pass read model that assigns notify \/ badge \/ digest tiers/i);
});

test('the three states render three distinct sentences', async () => {
  const { renderRailHTML } = await loadRail();
  const seen = new Set([
    plain(renderRailHTML(UNREADABLE_VM, [])),
    plain(renderRailHTML(NO_PASS_VM, [])),
    plain(renderRailHTML(GRADED_OPEN_ERROR_VM, [])),
  ]);
  assert.equal(seen.size, 3, 'the three states must not collapse into the same sentence');
});
