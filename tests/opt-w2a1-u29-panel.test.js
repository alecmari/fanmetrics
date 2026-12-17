'use strict';

// tests/opt-w2a1-u29-panel.test.js — optimize-16 w2a1, unit 2.9, 2026-09-25.
// DESIGN-1.6 §5.8 "Capture walkthrough", as the capture window shows it.
// Presentation only: none of this changes which pages are read, what is kept
// or when Finish & import is allowed (canImport is the session's own).
//
// Pinned:
//   · one progress model: "Step N of M" over the whole main sequence, the
//     section head's "N of M done" agreeing; a done step shows no fraction;
//   · every step says "Unlocks: Screen › Section" or "Not shown in this
//     version, skip";
//   · "Last time you skipped: Gender, Age (Sep 21)" from status.lastSkipped,
//     in owner words (feature-detected: absent → nothing);
//   · G-APPLE: status.requiredByAge marks the Apple Gender/Age step "needed,
//     older than 14 days", never gating Finish & import;
//   · the Next capture card after import from status.nextCapture;
//   · escaping of all of the above.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DIR = path.join(__dirname, '..', 'renderer', 'social', 'capture-panel');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const { SPECS } = require('../electron/internal-tier/observer/checklist-spec.js');

const win = {};
const ctx = vm.createContext({ URL, console, window: win });
vm.runInContext(read('guide-map.js'), ctx);
vm.runInContext(read('walkthrough.js'), ctx);
vm.runInContext(`${read('panel.js')}
;globalThis.__p = { buildWalkthrough, walkthroughDefs, renderSkeleton, renderStep };`, ctx);
const P = ctx.__p;

function specStatus(platform, states = {}, over = {}) {
  const steps = SPECS[platform].items.map((it) => {
    const st = it.blocked ? 'blocked' : (states[it.role] || 'missing');
    return {
      role: it.role, label: it.label, required: it.required,
      done: st === 'satisfied', hint: st === 'satisfied' ? null : it.hint,
      state: st, observed: null, expected: null, source: null, blocked: it.blocked,
      unknownDenominator: false, coverageFraction: st === 'satisfied' ? 1 : 0,
      satisfy: { kind: 'presence', parts: null, denominatorFrom: null },
    };
  });
  return Object.assign({
    platform, platformLabel: platform, state: 'running', kind: 'streaming',
    canImport: false, complete: false, steps, counts: {}, creds: {}, pageToken: null,
  }, over);
}
const requiredSatisfied = (platform) => Object.fromEntries(
  SPECS[platform].items.filter((i) => i.required).map((i) => [i.role, 'satisfied']));

test('one progress model: every main step reads "Step N of M" and the head agrees', () => {
  const st = specStatus('apple', { 'kpi:l28': 'satisfied', playlists: 'satisfied', regions: 'satisfied' });
  const html = P.renderSkeleton(st);
  const m = P.buildWalkthrough(st, win.CAPTURE_WALKTHROUGH, null);
  const M = m.requiredSteps.length + m.recommendedSteps.length;
  const kickers = [...html.matchAll(/<span class="wsk">([^<]+)<\/span>/g)].map((x) => x[1]).filter((k) => !/^Extra/.test(k));
  assert.ok(kickers.length >= M);
  for (const k of kickers.slice(0, M)) assert.match(k, new RegExp(`(Next · step|Step) \\d+ of ${M}`));
  const done = m.requiredSteps.concat(m.recommendedSteps).filter((s) => s.state === 'done').length;
  assert.match(html, new RegExp(`<span class="s2">${done} of ${M} done</span>`));
  // a done step: tick, no fraction
  const first = html.slice(html.indexOf('data-step="trends"'), html.indexOf('</li>', html.indexOf('data-step="trends"')));
  assert.match(first, /Step 1 of \d+ · done/);
  assert.doesNotMatch(first, /class="wsc mono"/);
});

test('every step says what it unlocks, or that it can be skipped', () => {
  const st = specStatus('spotify');
  const m = P.buildWalkthrough(st, win.CAPTURE_WALKTHROUGH, null);
  for (const s of m.steps.filter((x) => !x.other)) {
    const h = P.renderStep(s, false, 5);
    assert.ok(/<p class="wsu">Unlocks: <b>[^<]+ › [^<]+<\/b>/.test(h) || /<p class="wsu skip">Not shown in this version, skip<\/p>/.test(h), s.id);
  }
  const home = m.steps.find((s) => s.id === 'home');
  assert.match(P.renderStep(home, false, 5), /Not shown in this version, skip/);
});

test('"Last time you skipped" prints owner words and the day; absent when the session does not send it', () => {
  const with1 = P.renderSkeleton(specStatus('apple', {}, { lastSkipped: { roles: ['gender', 'age', 'stations'], day: '2026-09-21' } }));
  assert.match(with1, /<p class="glast"[^>]*>Last time you skipped: Gender, Age, Radio station spins \(Sep 21\)<\/p>/);
  const without = P.renderSkeleton(specStatus('apple'));
  assert.doesNotMatch(without, /Last time you skipped/);
  const unknownOnly = P.renderSkeleton(specStatus('apple', {}, { lastSkipped: { roles: ['not-a-role'], day: '2026-09-21' } }));
  assert.doesNotMatch(unknownOnly, /Last time you skipped/, 'a role id is never printed');
});

test('G-APPLE: Gender and Age older than 14 days read "needed" and never gate Finish & import', () => {
  const base = specStatus('apple', requiredSatisfied('apple'), { canImport: true, complete: true,
    completeness: { percent: 100, requiredTotal: 4, requiredSatisfied: 4, requiredPartial: 0 } });
  const st = { ...base, requiredByAge: ['gender', 'age'] };
  const m = P.buildWalkthrough(st, win.CAPTURE_WALKTHROUGH, null);
  const demo = m.steps.find((s) => s.id === 'demographics');
  assert.equal(demo.needed, true);
  assert.equal(demo.required, false, 'needed is a display tier, never the checklist gate');
  assert.equal(m.finish, 'ready', 'finish is unchanged by the needed tier');
  const html = P.renderSkeleton(st);
  assert.match(html, /step \d+ of \d+ · needed, older than 14 days/);
  assert.match(html, /tier-needed/);
  assert.match(html, /data-action="import"(?![^>]*disabled)/, 'Finish & import stays enabled');
});

test('the Next capture card appears after import, only when the session names one', () => {
  const imported = { state: 'imported', importResult: { ok: true, imported: 3 } };
  const html = P.renderSkeleton(specStatus('apple', requiredSatisfied('apple'), { ...imported,
    nextCapture: { gesture: 'Open the Daily Playlists dashboard', artist: 'Elias Thorne', reason: 'Last captured Jul 16' } }));
  assert.match(html, /<div id="gnext"><div class="n1">Next capture<\/div><div class="n2">Open the Daily Playlists dashboard<\/div><div class="n3">Elias Thorne · Last captured Jul 16<\/div><\/div>/);
  assert.doesNotMatch(P.renderSkeleton(specStatus('apple', {}, { nextCapture: { gesture: 'x' } })), /id="gnext"/, 'not before import');
});

test('everything new is escaped', () => {
  const html = P.renderSkeleton(specStatus('apple', {}, {
    state: 'imported', importResult: { ok: true },
    nextCapture: { gesture: '<img src=x onerror=alert(1)>', artist: '<b>a</b>' },
    lastSkipped: { roles: ['gender'], day: '<script>' },
  }));
  assert.doesNotMatch(html, /<img src=x|<b>a<\/b>|<script>/);
});
