'use strict';
// optimize-16 w2a1i (2026-09-25), unit u2a1-integrate — ONE progress model
// across Connections and the capture window (DESIGN-1.6 §5.8 "one progress
// model", "Connections and runbooks render the same step list"), and the
// capture window's three context fields from stored history.
//
// Reverify u29: Connections numbered every step a screen reads ("Step 6 of 6"
// for Apple's song page) while the capture window numbered required +
// recommended only (the song page was an "Extra"). Both now number through
// walkthrough.js CAPTURE_NUMBER_STEPS, and Connections marks required steps
// from CAPTURE_REQUIRED_ROLES, a mirror of the checklist spec pinned here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'renderer', 'social', 'capture-panel');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const { SPECS } = require('../electron/internal-tier/observer/checklist-spec.js');

// The capture window, as its own window loads it (plain scripts).
const pwin = {};
const pctx = vm.createContext({ URL, console, window: pwin });
vm.runInContext(read('guide-map.js'), pctx);
vm.runInContext(read('walkthrough.js'), pctx);
vm.runInContext(`${read('panel.js')}\n;globalThis.__p = { buildWalkthrough, renderStep };`, pctx);
const P = pctx.__p;

function specStatus(platform, extra = {}) {
  const steps = SPECS[platform].items.map((it) => ({
    role: it.role, label: it.label, required: it.required, done: false, hint: it.hint,
    state: it.blocked ? 'blocked' : 'missing', observed: null, expected: null, source: null,
    blocked: it.blocked, unknownDenominator: false, coverageFraction: 0,
    satisfy: { kind: 'presence', parts: null, denominatorFrom: null },
  }));
  return { platform, platformLabel: platform, state: 'running', kind: 'streaming', canImport: false, complete: false, steps, counts: {}, creds: {}, pageToken: null, ...extra };
}

// Connections, as the renderer loads it.
globalThis.window = globalThis.window || {};
const cxUrl = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'connections', 'cx-walkthrough.js');

test('CAPTURE_REQUIRED_ROLES mirrors the checklist spec exactly (required, not blocked)', () => {
  const mirror = JSON.parse(JSON.stringify(pwin.CAPTURE_REQUIRED_ROLES)); // out of the vm realm
  assert.ok(mirror);
  for (const [platform, spec] of Object.entries(SPECS)) {
    const want = spec.items.filter((i) => i.required && !i.blocked).map((i) => i.role).sort();
    assert.deepEqual((mirror[platform] || []).slice().sort(), want, platform);
  }
  assert.deepEqual(Object.keys(mirror).sort(), Object.keys(SPECS).sort());
});

test('the capture window and Connections number every platform\'s steps identically', async () => {
  const W = await import(cxUrl);
  for (const platform of Object.keys(pwin.CAPTURE_WALKTHROUGH)) {
    if (!SPECS[platform]) continue;
    const panel = P.buildWalkthrough(specStatus(platform), pwin.CAPTURE_WALKTHROUGH, null);
    const panelN = {};
    for (const s of panel.steps) if (s.id !== 'other') panelN[s.id] = s.n;
    const cx = W.walkModel(platform);
    assert.ok(cx, platform);
    const cxN = {};
    for (const s of cx.steps) cxN[s.id] = s.n;
    for (const id of Object.keys(panelN)) assert.equal(cxN[id], panelN[id], `${platform}:${id}`);
    assert.equal(cx.total, panel.requiredSteps.length + panel.recommendedSteps.length, `${platform} total`);
  }
});

test('the queue items apple:song-geo and pandora:track-sources point at the same labelled step on both surfaces', async () => {
  const W = await import(cxUrl);
  for (const [platform, id] of [['apple', 'song-page'], ['pandora', 'track-page'], ['spotify', 'song-pages']]) {
    const panel = P.buildWalkthrough(specStatus(platform), pwin.CAPTURE_WALKTHROUGH, null);
    const ps = panel.steps.find((s) => s.id === id);
    const cs = W.walkModel(platform, { focus: id }).steps.find((s) => s.id === id);
    assert.ok(ps && cs, `${platform}:${id}`);
    assert.equal(cs.n, ps.n, `${platform}:${id} number`);
    const total = panel.requiredSteps.length + panel.recommendedSteps.length;
    const panelKicker = P.renderStep(ps, false, total);
    const cxHtml = W.renderWalkPreview({ step: { platform, id }, artists: [], tier: 'overdue' }, { id: 'x' });
    if (ps.n == null) {
      assert.match(panelKicker, /class="wsk">Extra</);
      assert.match(cxHtml, /is-focus[^>]*><p class="cx-walk__k">Extra<\/p>/);
    } else {
      assert.match(panelKicker, new RegExp(`Step ${ps.n} of ${total}`));
      assert.match(cxHtml, new RegExp(`is-focus[^>]*><p class="cx-walk__k">Step ${ps.n} of ${total}`));
    }
  }
  // Apple's song page is an extra on both (it was "Step 6 of 6" in Connections).
  const apple = W.walkModel('apple', { focus: 'song-page' });
  assert.equal(apple.steps.find((s) => s.id === 'song-page').n, null);
});

test('G-APPLE: "needed" promotes the same step to the same number on both surfaces', async () => {
  const W = await import(cxUrl);
  const panel = P.buildWalkthrough(specStatus('apple', { requiredByAge: ['age', 'gender'] }), pwin.CAPTURE_WALKTHROUGH, null);
  const ps = panel.steps.find((s) => s.id === 'demographics');
  const cs = W.walkModel('apple', { focus: 'demographics', needed: true }).steps.find((s) => s.id === 'demographics');
  assert.equal(ps.needed, true);
  assert.equal(cs.needed, true);
  assert.equal(cs.n, ps.n);
});

test('capture-history-context: the three status fields come from stored history only (pure pickers)', () => {
  const H = require('../electron/capture/capture-history-context.js');
  const status = { artists: [{ accountId: 'a1', name: 'Elias', connections: [
    { lane: 'auto', platformKey: 'apple', lastCapture: { day: '2026-09-20', skipped: ['x'] } },
    { lane: 'team', platformKey: 'apple', lastCapture: { day: '2026-09-21', skipped: ['gender', 'age'] } },
  ] }] };
  assert.deepEqual(H.lastSkippedFrom(status, 'a1', 'apple'), { roles: ['gender', 'age'], day: '2026-09-21' });
  assert.equal(H.lastSkippedFrom(status, 'a2', 'apple'), null);
  assert.equal(H.lastSkippedFrom({ artists: [{ accountId: 'a1', connections: [{ lane: 'team', platformKey: 'apple', lastCapture: { day: '2026-09-21', skipped: [] } }] }] }, 'a1', 'apple'), null, 'nothing skipped: no line');
  const queue = { items: [
    { tier: 'closing_window', gesture: 'Walk the Spotify for Artists capture', reason: 'r1', step: { platform: 'spotify' }, artists: [{ accountId: 'a2', name: 'Delia' }] },
    { tier: 'required_missing', gesture: 'Pick every Gender value', reason: 'r2', kinds: ['age', 'gender'], step: { platform: 'apple', id: 'demographics' }, artists: [{ accountId: 'a1', name: 'Elias' }] },
  ] };
  assert.deepEqual(H.requiredByAgeFrom(queue, 'a1', 'apple'), ['age', 'gender']);
  assert.equal(H.requiredByAgeFrom(queue, 'a1', 'spotify'), null);
  assert.equal(H.requiredByAgeFrom(queue, 'a2', 'apple'), null);
  assert.deepEqual(H.nextCaptureFrom(queue, 'a1'), { gesture: 'Pick every Gender value', artist: 'Elias', reason: 'r2' });
  assert.deepEqual(H.nextCaptureFrom(queue, 'a2'), { gesture: 'Walk the Spotify for Artists capture', artist: 'Delia', reason: 'r1' });
  assert.equal(H.nextCaptureFrom(queue, 'zz'), null);
});

test('capture-history-context adds no request: SELECT-only read models, no network, no capture contract', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/capture/capture-history-context.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /\b(fetch|net\.request|https?\.|webContents|loadURL|contract|tos-guard|INSERT|UPDATE|DELETE)\b/);
  const host = fs.readFileSync(path.join(ROOT, 'electron/capture/capture-host.js'), 'utf8');
  assert.match(host, /lastSkipped: current\.history \? current\.history\.lastSkipped : null/);
  assert.match(host, /requiredByAge: current\.history \? current\.history\.requiredByAge : null/);
  assert.match(host, /nextCapture: current\.nextCapture \|\| null/);
});
