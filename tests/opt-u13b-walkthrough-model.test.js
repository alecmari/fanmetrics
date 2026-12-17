'use strict';

// optimize-16 U13b (2026-09-24) — the capture panel's WALKTHROUGH redesign.
//
// Pinned here:
//   · the coverage contract between capture-panel/walkthrough.js and the
//     checklist spec: every capturable role of every platform sits in exactly
//     one step, and the walkthrough names no role the spec does not have;
//   · the pure step model (buildWalkthrough): current step, step states,
//     progress counts, the Still-missing list, the finish states — every one
//     derived from live role states, never from a click or from the defs;
//   · honesty edges: blocked roles are outside every count, partial is never
//     captured, an unplaced role is never hidden, the Apple demographics step
//     cannot read as plainly done from one signal;
//   · escaping of every dynamic string the walkthrough renders;
//   · the Connections Spotify procedure text agrees with the walkthrough.
//
// Same seam as the other panel suites: the SHIPPED panel.js is evaluated in a
// node:vm context (no document, so the bootstrap is skipped) with guide-map.js
// and walkthrough.js loaded first, exactly as panel.html orders them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const PANEL_DIR = path.join(ROOT, 'renderer', 'social', 'capture-panel');
const read = (f) => fs.readFileSync(path.join(PANEL_DIR, f), 'utf8');
const PANEL_JS = read('panel.js');
const WALK_JS = read('walkthrough.js');
const GUIDE_JS = read('guide-map.js');
const PANEL_HTML = read('panel.html');
const PANEL_CSS = read('panel.css');
const { SPECS } = require('../electron/internal-tier/observer/checklist-spec.js');

function makePanel({ walk = true, map = true } = {}) {
  const win = {};
  const ctx = vm.createContext({ URL, console, window: win });
  if (map) vm.runInContext(GUIDE_JS, ctx, { filename: 'guide-map.js' });
  if (walk) vm.runInContext(WALK_JS, ctx, { filename: 'walkthrough.js' });
  vm.runInContext(`${PANEL_JS}
;globalThis.__p = {
  buildWalkthrough, walkthroughDefs, renderSkeleton, renderStep, renderKind, renderFinish,
  renderTally, kindWord, guideMap, groupView,
  setOpenSteps: (o) => { openSteps = o; },
  setExtrasOpen: (b) => { extrasOpen = !!b; },
};`, ctx, { filename: 'panel.js' });
  return { P: ctx.__p, win };
}

const { P, win } = makePanel();
const BARE = makePanel({ walk: false, map: false }).P;
const DEFS = win.CAPTURE_WALKTHROUGH;
const plain = (v) => JSON.parse(JSON.stringify(v));

// A status whose steps are the REAL spec items for a platform, with the given
// role → state overrides. Satisfied roles carry hint:null, exactly as the
// capture session emits them.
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

const allSatisfied = (platform) => Object.fromEntries(SPECS[platform].items.map((i) => [i.role, 'satisfied']));
const requiredSatisfied = (platform) => Object.fromEntries(
  SPECS[platform].items.filter((i) => i.required).map((i) => [i.role, 'satisfied']));

// ── Coverage contract ────────────────────────────────────────────────────────

test('every capture platform with a checklist has a walkthrough', () => {
  for (const platform of Object.keys(SPECS)) {
    assert.ok(Array.isArray(DEFS[platform]) && DEFS[platform].length, `${platform} has steps`);
  }
});

test('every capturable spec role sits in exactly one walkthrough step; no invented roles', () => {
  for (const [platform, spec] of Object.entries(SPECS)) {
    const placed = DEFS[platform].flatMap((s) => s.roles);
    const specRoles = spec.items.map((i) => i.role);
    const capturable = spec.items.filter((i) => !i.blocked).map((i) => i.role);
    for (const r of capturable) {
      assert.equal(placed.filter((x) => x === r).length, 1, `${platform}:${r} placed exactly once`);
    }
    for (const r of placed) assert.ok(specRoles.includes(r), `${platform}:${r} exists in the spec`);
    for (const i of spec.items.filter((x) => x.blocked)) {
      assert.ok(!placed.includes(i.role), `${platform}:${i.role} is blocked and never asked for`);
    }
  }
});

test('every required role lands in a step that the model marks required, in walkthrough order', () => {
  for (const platform of Object.keys(SPECS)) {
    const m = P.buildWalkthrough(specStatus(platform), DEFS, null);
    const reqRoles = SPECS[platform].items.filter((i) => i.required && !i.blocked).map((i) => i.role);
    const inReqSteps = m.requiredSteps.flatMap((s) => s.kinds.map((k) => k.role));
    for (const r of reqRoles) assert.ok(inReqSteps.includes(r), `${platform}:${r} is in a required step`);
    assert.deepEqual(plain(m.requiredSteps.map((s) => s.n)), plain(m.requiredSteps.map((_, i) => i + 1)));
    assert.equal(m.steps.some((s) => s.other), false, `${platform}: nothing falls through to "Other"`);
  }
});

test('every step has a one-line title and a plain detail; ids are unique per platform', () => {
  for (const [platform, steps] of Object.entries(DEFS)) {
    const ids = steps.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length, `${platform} ids unique`);
    for (const s of steps) {
      assert.ok(s.title && !/\n/.test(s.title) && s.title.length <= 90, `${platform}:${s.id} title is one short line`);
      assert.ok(s.detail && s.detail.length > 10, `${platform}:${s.id} has a detail`);
    }
  }
});

// ── The step model ───────────────────────────────────────────────────────────

test('a fresh Spotify run: step 1 is current, nothing is ticked, finish = missing', () => {
  const m = P.buildWalkthrough(specStatus('spotify'), DEFS, null);
  assert.equal(m.current.id, 'overview');
  assert.equal(m.steps.every((s) => s.state === 'todo'), true);
  assert.equal(m.finish, 'missing');
  // 2026-09-24 optimize-16 Walk S: song-pages (song-stats/song-info/song-geo)
  // is now a recommended step (it feeds the release page's Discovery section
  // and Geography's Spotify source) — progress reports it as its own tier,
  // never merged into required or optional.
  assert.deepEqual(plain(m.progress), {
    captured: 0, total: 17, requiredCaptured: 0, requiredTotal: 6,
    recommendedCaptured: 0, recommendedTotal: 3, stepsDone: 0, stepsTotal: 4,
  });
});

test('a step is ticked only by live role states, and the current step moves on', () => {
  const m = P.buildWalkthrough(specStatus('spotify', { 'stats:28d': 'satisfied', gender: 'satisfied' }), DEFS, null);
  const by = Object.fromEntries(m.steps.map((s) => [s.id, s]));
  assert.equal(by.overview.state, 'done', 'annotations is optional — it never holds the step open');
  assert.equal(by.demographics.state, 'partial', 'one of two required roles is not done');
  assert.equal(m.current.id, 'demographics');
});

test('partial is never captured: a partial role leaves its step open and is listed as missing', () => {
  const m = P.buildWalkthrough(specStatus('spotify', {
    'stats:28d': 'satisfied', gender: 'satisfied', 'gender-by-age': 'satisfied', locations: 'partial',
  }), DEFS, null);
  const loc = m.steps.find((s) => s.id === 'location');
  assert.equal(loc.state, 'partial');
  assert.equal(loc.got, 0, 'a partial role is not counted as got');
  assert.equal(m.current.id, 'location');
  assert.deepEqual(plain(m.missing.map((x) => [x.role, x.state, x.stepN])),
    [['locations', 'partial', 3], ['top-cities', 'missing', 3], ['catalog-view', 'missing', 4]]);
  assert.equal(m.progress.requiredCaptured, 3);
});

test('once every required step is done, finish = ready and the next step is the recommended one', () => {
  // 2026-09-24 optimize-16 Walk S: with song-pages promoted to recommended,
  // the walkthrough moves the owner there next — recommended steps sit in the
  // main sequence ahead of plain optional extras, and still never gate finish.
  const m = P.buildWalkthrough(specStatus('spotify', requiredSatisfied('spotify')), DEFS, null);
  assert.equal(m.finish, 'ready');
  assert.equal(m.missing.length, 0);
  assert.equal(m.current.required, false);
  assert.equal(m.current.recommended, true);
  assert.equal(m.current.id, 'song-pages');
  assert.notEqual(m.current.state, 'done', 'the current recommended step is one not yet done');
  assert.ok(m.recommendedSteps.includes(m.current));
  assert.ok(!m.extraSteps.includes(m.current), 'recommended steps are never extras');
});

test('everything captured: no current step; saved only once the run says imported', () => {
  const all = specStatus('spotify', allSatisfied('spotify'));
  assert.equal(P.buildWalkthrough(all, DEFS, null).current, null);
  assert.equal(P.buildWalkthrough(all, DEFS, null).finish, 'ready');
  const saved = specStatus('spotify', allSatisfied('spotify'), {
    state: 'imported', importResult: { ok: true, imported: 3, updated: 0 },
  });
  assert.equal(P.buildWalkthrough(saved, DEFS, null).finish, 'saved');
  const failed = specStatus('spotify', allSatisfied('spotify'), {
    state: 'imported', importResult: { ok: false, error: 'x' },
  });
  assert.notEqual(P.buildWalkthrough(failed, DEFS, null).finish, 'saved', 'a failed import is never "saved"');
});

test('blocked roles are outside every count and never become a step', () => {
  const m = P.buildWalkthrough(specStatus('spotify', allSatisfied('spotify')), DEFS, null);
  assert.equal(m.progress.total, 17, '19 spec roles minus the 2 blocked');
  assert.equal(m.progress.captured, 17);
  assert.deepEqual(plain(m.blocked.map((b) => b.role)), ['stream-sources', 'song-sources']);
  assert.equal(m.steps.some((s) => s.kinds.some((k) => k.blocked)), false);
});

test('an empty checklist is its own typed finish state', () => {
  const m = P.buildWalkthrough({ platform: 'spotify', steps: [] }, DEFS, null);
  assert.equal(m.finish, 'empty');
  assert.equal(m.current, null);
  assert.equal(P.renderTally(m), '', 'no 0-of-0 tally is drawn');
});

test('a role the run reports but the walkthrough does not place gets the "Other" step — never hidden', () => {
  const st = specStatus('amazon');
  st.steps.push({ role: 'brandNew', label: 'Brand-new kind', required: true, hint: 'Open the new tab', state: 'missing', done: false });
  const m = P.buildWalkthrough(st, DEFS, null);
  const other = m.steps.find((s) => s.other);
  assert.ok(other, 'catch-all step exists');
  assert.deepEqual(plain(other.kinds.map((k) => k.role)), ['brandNew']);
  assert.equal(other.required, true, 'and a required unplaced role still gates finishing');
  assert.match(P.renderStep(other, false, 3), /<span class="wkh">Open the new tab<\/span>/);
});

test('a walkthrough role the run does not report is dropped — never shown as captured or missing', () => {
  const st = specStatus('pandora');
  st.steps = st.steps.filter((s) => s.role !== 'events');
  const m = P.buildWalkthrough(st, DEFS, null);
  assert.equal(m.steps.some((s) => s.kinds.some((k) => k.role === 'events')), false);
  assert.equal(m.progress.total, st.steps.length);
});

test('no walkthrough for a platform: one step per role, titled by its label and directed by its hint', () => {
  const m = BARE.buildWalkthrough(specStatus('groover'), null, null);
  assert.equal(m.grouped, false);
  assert.equal(m.steps.length, SPECS.groover.items.filter((i) => !i.blocked).length);
  assert.equal(m.steps[0].title, SPECS.groover.items[0].label);
  assert.equal(m.steps[0].detail, SPECS.groover.items[0].hint);
});

test('the guide map marks "You’re on this page now" only on steps whose roles the page proves', () => {
  const token = 'https://artists.spotify.com/c/artist/abc/audience/location';
  const st = specStatus('spotify', {}, { pageToken: token });
  const here = P.groupView(st, P.guideMap()).here;
  const m = P.buildWalkthrough(st, DEFS, here);
  const on = m.steps.filter((s) => s.onPage).map((s) => s.id);
  assert.ok(on.includes('location'));
  assert.ok(!on.includes('songs'));
  assert.equal(P.buildWalkthrough(st, DEFS, null).steps.some((s) => s.onPage), false, 'no page → no claim');
});

// ── Apple demographics: one signal, many picks ───────────────────────────────

test('Apple Gender/Age: the step instructs every value, and a read never reads as plainly captured', () => {
  const step = DEFS.apple.find((s) => s.roles.includes('gender'));
  assert.deepEqual(plain(step.roles.slice().sort()), ['age', 'gender']);
  assert.match(step.title, /every value in Gender.*every band in Age/);
  assert.match(step.detail, /Male, Female, Unknown/);
  assert.ok(step.caution, 'the step carries a caution');

  const m = P.buildWalkthrough(specStatus('apple', { ...requiredSatisfied('apple'), gender: 'satisfied', age: 'satisfied' }), DEFS, null);
  const demo = m.steps.find((s) => s.id === 'demographics');
  assert.equal(demo.state, 'done');
  // 2026-09-25 optimize-16 w2a1: one progress model — the step is numbered in
  // the main sequence (required + recommended), so pass that sequence's length.
  const html = P.renderStep(demo, false, m.requiredSteps.length + m.recommendedSteps.length);
  // 2026-09-24 optimize-16 Walk S: this step is now the recommended tier (the
  // owner flagged it as under-collected while buried in Optional extras), so
  // it carries the tier-recommended class and a "Recommended" kicker prefix
  // instead of "Step N" — still amber, still never plainly "Captured".
  assert.match(html, /class="ws st-done caution tier-recommended"/);
  // 2026-09-25 optimize-16 w2a1: "Step N of M · recommended" (one progress model).
  assert.match(html, /Step \d+ of \d+ · recommended · read — check every value was picked/);
  assert.match(html, /Read — check every value</);
  assert.doesNotMatch(html, />Captured</, 'never the plain "Captured" for a many-pick role');
  assert.match(PANEL_CSS, /\.ws\.st-done\.caution \.wsn \{ background: var\(--warn\)/, 'amber, not green');
});

test('the checklist spec no longer tells the owner Apple Gender/Age can stay unchecked', () => {
  const apple = SPECS.apple.items;
  for (const role of ['gender', 'age']) {
    const it = apple.find((i) => i.role === role);
    assert.doesNotMatch(it.hint, /legitimately stay unchecked|no .* response came back/);
    assert.match(it.hint, /pick every/);
    assert.equal(it.required, false, 'guidance text only — required-ness unchanged');
  }
});

// ── Words on a data-kind line ────────────────────────────────────────────────

test('kind words are honest in every state', () => {
  const k = (o) => Object.assign({ role: 'r', label: 'R', required: true, state: 'missing' }, o);
  assert.equal(P.kindWord(k({ state: 'satisfied', done: true })), 'Captured');
  assert.equal(P.kindWord(k({ state: 'partial', observed: 3, expected: 73 })), '3 of 73');
  assert.equal(P.kindWord(k({ state: 'partial', observed: 61, unknownDenominator: true })), '61 read · total unknown');
  assert.equal(P.kindWord(k({ state: 'partial' })), 'Partly captured');
  assert.equal(P.kindWord(k({ state: 'capturing' })), 'Reading…');
  assert.equal(P.kindWord(k({})), 'Not yet');
  assert.equal(P.kindWord(k({ required: false })), 'Not yet · optional');
  assert.equal(P.kindWord(k({ state: 'partial', done: 'empty' })), 'Nothing there for this account');
});

// ── Rendering ────────────────────────────────────────────────────────────────

test('the rail: current step open and highlighted, done steps ticked, tally counts role states', () => {
  const st = specStatus('spotify', { 'stats:28d': 'satisfied', annotations: 'satisfied' },
    { canImport: false, completeness: { percent: 17, requiredTotal: 6, requiredSatisfied: 1, requiredPartial: 0 } });
  const html = P.renderSkeleton(st);
  assert.match(html, /<li class="ws st-done" data-step="overview">/);
  assert.match(html, /<li class="ws st-todo now open" data-step="demographics"><div class="wsh">/);
  // 2026-09-25 optimize-16 w2a1: one progress model — M counts the whole main
  // sequence (4 required + the recommended song-pages step), as the section
  // head's "N of 5 done" does.
  assert.match(html, /Next · step 2 of 5/);
  assert.match(html, /<span class="s2">1 of 5 done<\/span>/);
  assert.match(html, /<span class="wstt">Open Audience › Demographics<\/span>/);
  assert.match(html, /<span class="mono">2 of 17<\/span> data kinds captured · <span class="mono">1 of 6<\/span> required/);
  assert.match(html, /<div class="wbar" data-cov="17"><i><\/i><\/div>/);
  assert.match(html, /<div id="gfinish" class="f-missing"><div class="f1">Still missing<\/div>/);
  assert.match(html, /Step 2: Open Audience › Demographics/);
  assert.doesNotMatch(html, /\sstyle="|<style/, 'CSP: no inline style');
});

test('optional extras are collapsed until a genuine extra is the current step', () => {
  P.setExtrasOpen(false);
  const early = P.renderSkeleton(specStatus('spotify'));
  assert.match(early, /<div id="gextras-body" hidden>/);
  // 2026-09-24 optimize-16 Walk S: once every required step is done, the next
  // current step is now song-pages (recommended) — it lives in the main
  // "Steps" list, always open there, so it never forces Optional extras open
  // on its own. The extras section stays collapsed until a plain optional
  // step (neither required nor recommended) becomes current.
  const late = P.renderSkeleton(specStatus('spotify', requiredSatisfied('spotify'), { complete: true, canImport: true,
    completeness: { percent: 100, requiredTotal: 6, requiredSatisfied: 6, requiredPartial: 0 } }));
  assert.match(late, /<div id="gextras-body" hidden>/, 'a recommended current step never forces extras open');
  // 2026-09-25 optimize-16 w2a1: one progress model — "step 5 of 5 · recommended".
  assert.match(late, /Next · step 5 of 5 · recommended/);
  assert.match(late, /Everything required is captured/);
  assert.match(late, /Closing the window without it saves nothing\./);
  assert.doesNotMatch(late, /id="gfinish"/, 'the ceremony carries the finish state');

  const reqAndRec = { ...requiredSatisfied('spotify'), 'song-stats': 'satisfied', 'song-info': 'satisfied', 'song-geo': 'satisfied' };
  const allDone = P.renderSkeleton(specStatus('spotify', reqAndRec, { complete: true, canImport: true,
    completeness: { percent: 100, requiredTotal: 6, requiredSatisfied: 6, requiredPartial: 0 } }));
  // With required AND recommended both satisfied, current falls through to
  // the first genuine optional extra, and only then does the section open.
  assert.match(allDone, /<div id="gextras-body">/, 'forced open once a genuine extra is current');
  assert.match(allDone, /Next · optional extra/);
});

test('stated limits render as notes, never as claims', () => {
  // 2026-09-24 optimize-16 fix-loop B: song pages are now shown in the app (Discovery + Geography),
  // so the stated-limit note is pinned on Home, which still carries it.
  const song = DEFS.spotify.find((s) => s.id === 'home');
  assert.ok(song.note);
  const m = P.buildWalkthrough(specStatus('spotify'), DEFS, null);
  const html = P.renderStep(m.steps.find((s) => s.id === 'home'), false, 4);
  assert.match(html, /<p class="wsnote">The capture keeps these, but the app does not show them yet/);
});

test('every dynamic string the walkthrough renders is escaped', () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const { P: Q, win: w } = makePanel();
  w.CAPTURE_WALKTHROUGH = { spotify: [{ id: nasty, title: nasty, detail: nasty, note: nasty, caution: nasty, roles: [nasty] }] };
  const st = {
    platform: 'spotify', platformLabel: nasty, state: 'running', canImport: true, complete: false,
    pageToken: null, creds: {}, counts: {},
    steps: [
      { role: nasty, label: nasty, required: true, hint: nasty, state: 'partial', observed: 1, expected: 2 },
      { role: 'x', label: nasty, required: true, hint: nasty, state: 'missing' },
    ],
  };
  const html = Q.renderSkeleton(st);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /data-step="&lt;img src=x onerror=alert\(1\)&gt;"/, 'the step id is escaped in attributes');
});

test('panel.html loads walkthrough.js before panel.js, with the strict CSP untouched', () => {
  const g = PANEL_HTML.indexOf('src="./guide-map.js"');
  const w = PANEL_HTML.indexOf('src="./walkthrough.js"');
  const p = PANEL_HTML.indexOf('src="./panel.js"');
  assert.ok(g > -1 && w > g && p > w);
  assert.match(PANEL_HTML, /default-src 'none'; script-src 'self'; style-src 'self';/);
});

test('walkthrough.js is inert data: no network, no Node, no bridge', () => {
  const code = WALK_JS.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /fetch\(|XMLHttpRequest|require\(|module\.exports|process\.|capturePanel|ipcRenderer/);
});

test('the panel adds no bridge call — the window.capturePanel contract is unchanged', () => {
  const calls = [...new Set([...PANEL_JS.matchAll(/capturePanel\.(\w+)\(/g)].map((m) => m[1]))].sort();
  // autofillShared + credsArm: owner-approved autofill discoverability (2026-09-27).
  assert.deepEqual(calls, ['autofill', 'autofillShared', 'closePanel', 'credsArm', 'credsDismiss', 'credsForget', 'credsSave',
    'importNow', 'onStatus', 'onTheme', 'ready', 'resume', 'screenshot']);
});

// ── Connections: the Spotify procedure agrees with the walkthrough ───────────

test('the Connections Spotify procedure names the required pages and no uncapturable panel', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/connections/procedure.js')).href);
  const g = mod.SPOTIFY_STEPS('Elias Thorne');
  assert.equal(g.steps.length, 7, 'still seven steps');
  const text = g.steps.map((s) => `${s.l} ${s.d}`).join(' ');
  assert.doesNotMatch(text, /Source of streams/, 'no page serves it — the checklist marks it not capturable');
  for (const page of [/Audience → Overview/, /Audience → Demographics/, /Audience → Location/, /Music → Songs/]) {
    assert.match(text, page);
  }
  assert.match(text, /Closing the window\s+without Finish & import saves nothing/);
  assert.match(g.steps[1].d, /<b>Elias Thorne<\/b>/, 'the artist name is still escaped into step 2');
});
