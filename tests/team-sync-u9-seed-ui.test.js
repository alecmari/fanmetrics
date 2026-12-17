'use strict';

// PLAN-TEAM-SYNC U9: Settings › Team "Publish streaming history to the team".
//   * drawn ONLY on the writer Mac with team streaming sync on (never a teammate);
//   * the press runs the dry run first, asks with words that say it runs once
//     and what goes, and runs only on yes;
//   * refusals and the result are main's own words, never a raw code;
//   * progress line while it runs; sentence case; no secrets or ids in the markup.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'settings', 'sections', p);
let seed;
let team;

test.before(async () => {
  seed = await import(url('team-seed.js'));
  team = await import(url('team.js'));
});

const PLAN = {
  ok: true, missing: 2, shared: 1, rows: 1210,
  items: [
    { accountId: 'acc-1', artist: 'Elias', service: 'spotify', rows: 1204, state: 'missing' },
    { accountId: 'acc-1', artist: 'Elias', service: 'pitches', rows: 6, state: 'missing' },
    { accountId: 'acc-2', artist: 'Delia', service: 'apple', rows: 40, state: 'shared' },
  ],
};

function fakeApi({ plan = PLAN, run = null, status = { role: 'writer', serviceEditions: {} } } = {}) {
  const calls = [];
  globalThis.window = {
    api: {
      sync: {
        editionStatus: async () => status,
        seedServiceHistory: async (mode) => {
          calls.push(mode);
          if (mode === 'plan') return plan;
          if (mode === 'progress') return { ok: true, progress: { state: 'running', done: 1, total: 2, current: { artist: 'Elias', service: 'pitches', label: 'Pitches' } } };
          return run || { ok: true, published: 2, already: 1, failed: [], stopped: false, text: 'Published 2 histories to the team (one per artist and service). 1 already had history on the team and was left alone.' };
        },
      },
    },
  };
  return calls;
}

function ctxWith(teamSeed) {
  const ctx = { settingsChassis: { teamSeed }, renders: 0 };
  ctx._render = () => { ctx.renders += 1; };
  return ctx;
}

test('drawn only on the writer Mac with team streaming sync on', async () => {
  assert.equal(seed.renderSeedPanel({}), '');
  assert.equal(seed.renderSeedPanel({ teamSeed: { role: 'reader', serviceOn: true } }), '');
  assert.equal(seed.renderSeedPanel({ teamSeed: { role: 'writer', serviceOn: false } }), '');
  const html = seed.renderSeedPanel({ teamSeed: { role: 'writer', serviceOn: true } });
  assert.match(html, /Publish streaming history to the team/);
  assert.match(html, /data-action="sn-team-seed"/);
  assert.match(html, />Streaming history</, 'sentence case title');
  assert.match(html, />Publish…</);

  for (const [status, visible] of [
    [{ role: 'writer', serviceEditions: {} }, true],
    [{ role: 'writer' }, false],
    [{ role: 'reader', serviceEditions: {} }, false],
    [{ role: 'off' }, false],
  ]) {
    fakeApi({ status });
    const state = { settingsChassis: { other: 1 } };
    await seed.loadSeedSection(state);
    assert.equal(seed.seedVisible(state.settingsChassis), visible, JSON.stringify(status));
    assert.equal(state.settingsChassis.other, 1, 'other chassis keys kept');
  }

  // The Team section draws it in its connected state.
  const vm = {
    team: { identity: { available: true, enabled: true, signedIn: true, established: true, loadError: null }, draft: { email: '', role: '' } },
    teamSeed: { role: 'writer', serviceOn: true },
  };
  assert.match(team.renderTeamSection(vm, {}), /data-panel="tm-seed"/);
  assert.doesNotMatch(team.renderTeamSection({ ...vm, teamSeed: { role: 'reader', serviceOn: true } }, {}), /tm-seed/);
});

test('press: dry run, then a confirmation that says it runs once and what goes; yes runs it and shows main’s sentence', async () => {
  const calls = fakeApi();
  const asked = [];
  seed._setConfirmForTests(async (o) => { asked.push(o); return true; });
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  try {
    const ctx = ctxWith({ role: 'writer', serviceOn: true });
    await seed.teamSeedActions['sn-team-seed'](null, ctx, 'click');
    assert.equal(calls[0], 'plan');
    assert.equal(calls[calls.length - 1], 'run');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].title, 'Publish streaming history to the team?');
    assert.match(asked[0].message, /It runs once\. Running it again later only sends what is still missing/);
    assert.match(asked[0].message, /2 artist and service pairs \(1,210 rows\)/);
    assert.match(asked[0].message, /The team already has 1 more; it stays as it is\./);
    assert.match(asked[0].message, /Elias · Spotify · 1,204 rows\nElias · Pitches · 6 rows/);
    assert.match(asked[0].message, /Every computer on the team should have this version of the app first/);
    assert.equal(asked[0].confirmLabel, 'Publish history');
    const s = ctx.settingsChassis.teamSeed;
    assert.equal(s.busy, null);
    assert.equal(s.notice.kind, 'success');
    assert.match(seed.renderSeedPanel(ctx.settingsChassis), /Published 2 histories to the team/);
    assert.deepEqual(toasts.map((t) => t.kind), ['success']);
  } finally {
    seed._setConfirmForTests(null);
    delete globalThis.__SA_TOAST_SPY__;
  }
});

test('fix round 2: the confirmation names the permanent switch until main says the team switched; changed pairs go too', async () => {
  const before = seed.confirmMessage(PLAN);
  assert.ok(before.endsWith(`\n\n${seed.CUTOVER_CONFIRM_WORDS}`), before);
  assert.match(seed.CUTOVER_CONFIRM_WORDS, /can’t be undone/);
  assert.match(seed.CUTOVER_CONFIRM_WORDS, /every Mac, this one included, needs the team lock/);
  const after = seed.confirmMessage({ ...PLAN, cutoverDone: true });
  assert.equal(after.includes(seed.CUTOVER_CONFIRM_WORDS), false, 'already switched: nothing to warn about');
  const changed = seed.confirmMessage({
    ok: true, missing: 1, changed: 1, shared: 0, rows: 10, cutoverDone: false,
    items: [
      { artist: 'Elias', service: 'spotify', rows: 10, state: 'missing' },
      { artist: 'Delia', service: 'apple', rows: 50, state: 'changed' },
    ],
  });
  assert.match(changed, /2 artist and service pairs \(60 rows\)/);
  assert.match(changed, /Delia · Apple Music · 50 rows · newer than the team’s copy/);

  // A plan with only changed pairs asks (and runs) as a send, not a bare switch.
  const calls = fakeApi({ plan: { ok: true, missing: 0, changed: 1, shared: 0, rows: 0, cutoverDone: true, items: [{ artist: 'Delia', service: 'apple', rows: 50, state: 'changed' }] } });
  const asked = [];
  seed._setConfirmForTests(async (o) => { asked.push(o); return true; });
  try {
    const ctx = ctxWith({ role: 'writer', serviceOn: true });
    await seed.teamSeedActions['sn-team-seed'](null, ctx, 'click');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].confirmLabel, 'Publish history');
    assert.equal(calls[calls.length - 1], 'run');
  } finally { seed._setConfirmForTests(null); }
});

test('no on the confirmation sends nothing; nothing missing asks only while the run could switch the team; a refusal prints main’s words', async () => {
  let calls = fakeApi();
  seed._setConfirmForTests(async () => false);
  try {
    const ctx = ctxWith({ role: 'writer', serviceOn: true });
    await seed.teamSeedActions['sn-team-seed'](null, ctx, 'click');
    assert.deepEqual(calls, ['plan'], 'declined: no run');
    assert.equal(ctx.settingsChassis.teamSeed.notice, null);

    // Sync-wire fix round 1: nothing missing still RUNS: that run is what
    // records the switch after a lost or unsaved record. Main's own sentence
    // is shown. Fix round 2: the switch is permanent, so while main says the
    // team has not switched (no plan.cutoverDone) the question is asked, and
    // it names the switch.
    let asked = 0;
    const msgs = [];
    seed._setConfirmForTests(async (o) => { asked += 1; msgs.push(o); return true; });
    const already = 'Nothing to publish: 5 already had history on the team and were left alone.';
    calls = fakeApi({
      plan: { ok: true, missing: 0, shared: 5, rows: 0, items: [] },
      run: { ok: true, published: 0, already: 5, failed: [], stopped: false, text: already, cutover: { done: true, already: false }, cutoverText: 'Team switched to shared streaming history. Teammates can start streaming captures once their Macs receive the next team update.' },
    });
    const toasts = [];
    globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
    const ctx2 = ctxWith({ role: 'writer', serviceOn: true, cutoverLost: true });
    assert.match(seed.renderSeedPanel(ctx2.settingsChassis), /data-row="tm-seed-lost"/);
    await seed.teamSeedActions['sn-team-seed'](null, ctx2, 'click');
    delete globalThis.__SA_TOAST_SPY__;
    assert.deepEqual(calls, ['plan', 'run']);
    assert.equal(asked, 1, 'the run that can switch the team asks first, even with nothing to send');
    assert.match(msgs[0].message, /^The team server already has all the history this Mac holds, so nothing is sent\./);
    assert.ok(msgs[0].message.includes(seed.CUTOVER_CONFIRM_WORDS), msgs[0].message);
    assert.equal(msgs[0].confirmLabel, 'Switch the team');
    assert.equal(ctx2.settingsChassis.teamSeed.notice.kind, 'success');
    assert.match(ctx2.settingsChassis.teamSeed.notice.text, /^Nothing to publish: 5 already had history on the team and were left alone\. Team switched to shared streaming history\./);
    assert.deepEqual(toasts.map((t) => t.text), [seed.CUTOVER_TOAST]);
    assert.equal(ctx2.settingsChassis.teamSeed.cutoverLost, false, 'recorded again: the warning goes');
    assert.doesNotMatch(seed.renderSeedPanel(ctx2.settingsChassis), /tm-seed-lost/);
    // Already switched: a calm info line.
    calls = fakeApi({
      plan: { ok: true, missing: 0, shared: 5, rows: 0, items: [], cutoverDone: true },
      run: { ok: true, published: 0, already: 5, failed: [], stopped: false, text: already, cutover: { done: true, already: true }, cutoverText: 'The team already uses shared streaming history.' },
    });
    const ctx2b = ctxWith({ role: 'writer', serviceOn: true });
    await seed.teamSeedActions['sn-team-seed'](null, ctx2b, 'click');
    assert.deepEqual(calls, ['plan', 'run']);
    assert.equal(asked, 1, 'already switched and nothing to send: no question');
    assert.equal(ctx2b.settingsChassis.teamSeed.notice.kind, 'info');
    assert.equal(ctx2b.settingsChassis.teamSeed.notice.text, `${already} The team already uses shared streaming history.`);

    // Declining the switch with nothing to send: no run, nothing recorded.
    seed._setConfirmForTests(async () => false);
    calls = fakeApi({ plan: { ok: true, missing: 0, shared: 5, rows: 0, items: [] } });
    const ctx2c = ctxWith({ role: 'writer', serviceOn: true });
    await seed.teamSeedActions['sn-team-seed'](null, ctx2c, 'click');
    assert.deepEqual(calls, ['plan'], 'declined: no run, so no cutover');

    const words = 'Only the team’s main computer (the one that runs the social sweeps) can publish its streaming history. Nothing was sent from this Mac.';
    calls = fakeApi({ plan: { ok: false, code: 'E_SEED_NOT_WRITER', message: words } });
    const ctx3 = ctxWith({ role: 'writer', serviceOn: true });
    await seed.teamSeedActions['sn-team-seed'](null, ctx3, 'click');
    assert.deepEqual(calls, ['plan']);
    const html = seed.renderSeedPanel(ctx3.settingsChassis);
    assert.ok(html.includes('Only the team’s main computer'), html);
    assert.equal(/E_SEED_/.test(html), false, 'never a raw code');
  } finally { seed._setConfirmForTests(null); }
});

test('fix round 1: the lost-record warning comes from main’s status; the panel says to re-run after an artist leaves the archive', async () => {
  for (const [status, lost] of [
    [{ role: 'writer', serviceEditions: { cutoverLost: true } }, true],
    [{ role: 'writer', serviceEditions: { cutoverLost: false } }, false],
    [{ role: 'writer', serviceEditions: {} }, false],
    [{ role: 'writer', cutoverLost: true }, false],
  ]) {
    fakeApi({ status });
    const state = { settingsChassis: {} };
    await seed.loadSeedSection(state);
    assert.equal(state.settingsChassis.teamSeed.cutoverLost, lost, JSON.stringify(status));
  }
  const html = seed.renderSeedPanel({ teamSeed: { role: 'writer', serviceOn: true, cutoverLost: true } });
  assert.ok(html.includes(seed.CUTOVER_LOST_LABEL) && html.includes('Press Publish… above to record it again; nothing is sent twice.'), html);
  assert.equal(seed.renderSeedPanel({ teamSeed: { role: 'writer', serviceOn: true, cutoverLost: true, busy: 'running' } }).includes('tm-seed-lost'), false, 'not while it runs');
  assert.ok(seed.renderSeedPanel({ teamSeed: { role: 'writer', serviceOn: true } }).includes('Bring an artist back from the archive? Run this again'));
});

test('a partial run keeps main’s sentence and warns; the progress line reads like a sentence', async () => {
  fakeApi({ run: { ok: true, published: 1, already: 0, failed: [{ artist: 'Elias', service: 'spotify', reason: 'Al is using that login right now' }], stopped: false, text: 'Published 1 history to the team (one per artist and service). 1 wasn’t published: Elias · Spotify (Al is using that login right now). Run this again later; it only sends what is still missing.' } });
  seed._setConfirmForTests(async () => true);
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  try {
    const ctx = ctxWith({ role: 'writer', serviceOn: true });
    await seed.teamSeedActions['sn-team-seed'](null, ctx, 'click');
    assert.equal(ctx.settingsChassis.teamSeed.notice.kind, 'error');
    assert.match(seed.renderSeedPanel(ctx.settingsChassis), /Al is using that login right now/);
    assert.deepEqual(toasts.map((t) => t.kind), ['warn']);
  } finally {
    seed._setConfirmForTests(null);
    delete globalThis.__SA_TOAST_SPY__;
  }
  const running = seed.renderSeedPanel({ teamSeed: { role: 'writer', serviceOn: true, busy: 'running', progress: { state: 'running', done: 2, total: 14, current: { artist: 'Elias', service: 'spotify', label: 'Spotify' } } } });
  assert.match(running, /Publishing 3 of 14 · Elias · Spotify/);
  assert.match(running, /Publishing…/);
  assert.match(running, / disabled/);
});
