'use strict';

// Phase 2 — Goals handler state transitions. Handlers mutate the shared
// state object (passed as ctx) and call ctx._render() (UI-only) or
// ctx._rerenderWithLoad() (load-scoped). createGoal/archiveGoal hit
// window.api.v2.goals.* (stubbed here).
//
// S4-U2 (THE HOME SWAP): the goal-* actions relocated verbatim from
// screens/dashboard/handlers.js to screens/today/handlers.js — Today is now
// their only consumer (alongside its own today-open-mover/today-open-pin).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadActions() {
  const mod = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'today', 'handlers.js'));
  return mod.actions;
}

// A fake ctx (=== shared state in the real dispatch) with spy rerender hooks.
function makeCtx(over = {}) {
  const calls = { render: 0, reload: 0 };
  const ctx = {
    activeArtistId: 'acct-1',
    goalFormOpen: false, goalFormType: 'content_cadence', goalFormDraft: {}, goalFormBusy: false, goalFormError: '',
    _render() { calls.render += 1; },
    _rerenderWithLoad() { calls.reload += 1; },
    ...over,
  };
  return { ctx, calls };
}

function stubGoals(impl) { globalThis.window = { api: { v2: { goals: impl } } }; }

test('goal-create-open opens the form (render-only)', async () => {
  const actions = await loadActions();
  const { ctx, calls } = makeCtx();
  actions['goal-create-open']({}, ctx);
  assert.equal(ctx.goalFormOpen, true);
  assert.equal(ctx.goalFormType, 'content_cadence');
  assert.equal(calls.render, 1);
  assert.equal(calls.reload, 0, 'opening the form does NOT reload (pure UI state)');
});

test('goal-create-cancel closes + clears the form (render-only)', async () => {
  const actions = await loadActions();
  const { ctx, calls } = makeCtx({ goalFormOpen: true, goalFormDraft: { title: 'x' }, goalFormError: 'oops' });
  actions['goal-create-cancel']({}, ctx);
  assert.equal(ctx.goalFormOpen, false);
  assert.deepEqual(ctx.goalFormDraft, {});
  assert.equal(ctx.goalFormError, '');
  assert.equal(calls.render, 1);
});

test('goal-form-field: type switch resets draft + re-renders; text field stores silently', async () => {
  const actions = await loadActions();
  const { ctx, calls } = makeCtx({ goalFormDraft: { title: 'old' } });
  // Switching type re-renders (field set changes) and clears the draft.
  actions['goal-form-field']({ name: 'type', value: 'metric_target' }, ctx);
  assert.equal(ctx.goalFormType, 'metric_target');
  assert.deepEqual(ctx.goalFormDraft, {});
  assert.equal(calls.render, 1, 'type change re-renders to swap the field set');

  // A text field updates the draft WITHOUT a re-render (no focus loss mid-edit).
  actions['goal-form-field']({ dataset: { field: 'title' }, value: 'My goal' }, ctx);
  assert.equal(ctx.goalFormDraft.title, 'My goal');
  assert.equal(calls.render, 1, 'text field does not trigger a re-render');

  // A dependent select (platform/metricKey) re-renders for the stale hint.
  actions['goal-form-field']({ name: 'metricKey', value: 'followers' }, ctx);
  assert.equal(ctx.goalFormDraft.metricKey, 'followers');
  assert.equal(calls.render, 2);
});

test('goal-form-submit (cadence) success: createGoal → close + reload', async () => {
  const actions = await loadActions();
  let received = null;
  stubGoals({ create: async (acct, payload) => { received = { acct, payload }; return { ok: true, goal: { id: 1 } }; } });
  const { ctx, calls } = makeCtx({ goalFormOpen: true, goalFormType: 'content_cadence', goalFormDraft: { title: 'Post 3x', target: '3', windowUnit: 'week', platform: 'tiktok' } });
  await actions['goal-form-submit']({}, ctx);
  assert.equal(received.acct, 'acct-1');
  assert.equal(received.payload.type, 'content_cadence');
  assert.equal(received.payload.target, 3, 'target coerced to integer');
  assert.equal(received.payload.windowUnit, 'week');
  assert.match(received.payload.windowAnchor, /^\d{4}-\d{2}-\d{2}$/, 'cadence anchor = today');
  assert.equal(ctx.goalFormOpen, false, 'form closes on success');
  assert.equal(ctx.goalFormBusy, false);
  assert.equal(calls.reload, 1, 'load-scoped widget → _rerenderWithLoad, not render-only');
});

test('goal-form-submit (metric) builds the deadline payload with platform + metric', async () => {
  const actions = await loadActions();
  let received = null;
  stubGoals({ create: async (acct, payload) => { received = payload; return { ok: true, goal: { id: 2 } }; } });
  const { ctx } = makeCtx({ goalFormType: 'metric_target', goalFormDraft: { title: 'Grow', target: '3000', platform: 'spotify', metricKey: 'monthly_listeners', deadline: '2026-09-01' } });
  await actions['goal-form-submit']({}, ctx);
  assert.deepEqual(received, { type: 'metric_target', title: 'Grow', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-09-01', platform: 'spotify', metricKey: 'monthly_listeners' });
});

test('goal-form-submit: client-side validation gaps keep the form open with a message', async () => {
  const actions = await loadActions();
  let called = false;
  stubGoals({ create: async () => { called = true; return { ok: true }; } });
  // missing title
  const { ctx, calls } = makeCtx({ goalFormOpen: true, goalFormType: 'content_cadence', goalFormDraft: { target: '3', windowUnit: 'week' } });
  await actions['goal-form-submit']({}, ctx);
  assert.equal(called, false, 'no IPC call when the form is incomplete');
  assert.match(ctx.goalFormError, /title/i);
  assert.equal(ctx.goalFormOpen, true, 'form stays open on a validation gap');
  assert.equal(calls.reload, 0);

  // bad target
  ctx.goalFormDraft = { title: 'x', target: '0', windowUnit: 'week' };
  await actions['goal-form-submit']({}, ctx);
  assert.match(ctx.goalFormError, /whole number/i);

  // metric missing deadline
  ctx.goalFormType = 'metric_target';
  ctx.goalFormDraft = { title: 'g', target: '3000', platform: 'spotify', metricKey: 'followers' };
  await actions['goal-form-submit']({}, ctx);
  assert.match(ctx.goalFormError, /deadline/i);
});

test('goal-form-submit: server error keeps the form open with the message', async () => {
  const actions = await loadActions();
  stubGoals({ create: async () => ({ error: 'A goal with the same target already exists.' }) });
  const { ctx, calls } = makeCtx({ goalFormOpen: true, goalFormType: 'content_cadence', goalFormDraft: { title: 'dup', target: '3', windowUnit: 'week' } });
  await actions['goal-form-submit']({}, ctx);
  assert.equal(ctx.goalFormOpen, true, 'stays open so the user can fix it');
  assert.equal(ctx.goalFormBusy, false);
  assert.match(ctx.goalFormError, /already exists/);
  assert.equal(calls.reload, 0, 'no reload on failure');
});



// ── coverage gaps (UI-review) ────────────────────────────────────────────────

test('goal-form-submit (placement) builds the deadline payload; missing deadline blocks', async () => {
  const actions = await loadActions();
  let received = null;
  stubGoals({ create: async (acct, payload) => { received = payload; return { ok: true, goal: { id: 3 } }; } });
  const ok = makeCtx({ goalFormType: 'placement_target', goalFormDraft: { title: 'Land 3', target: '3', deadline: '2026-09-01' } });
  await actions['goal-form-submit']({}, ok.ctx);
  assert.deepEqual(received, { type: 'placement_target', title: 'Land 3', target: 3, windowUnit: 'deadline', windowAnchor: '2026-09-01' });

  received = null;
  const bad = makeCtx({ goalFormOpen: true, goalFormType: 'placement_target', goalFormDraft: { title: 'Land 3', target: '3' } });
  await actions['goal-form-submit']({}, bad.ctx);
  assert.equal(received, null, 'no IPC without a deadline');
  assert.match(bad.ctx.goalFormError, /deadline/i);
});

test('goal-form-field: an "input" event on a SELECT is ignored (no double-fire)', async () => {
  const actions = await loadActions();
  const { ctx, calls } = makeCtx({ goalFormDraft: { title: 'keep' } });
  // Simulate the spurious 'input' a <select> fires alongside 'change' in Chromium.
  actions['goal-form-field']({ tagName: 'SELECT', name: 'type', value: 'metric_target' }, ctx, 'input');
  assert.equal(ctx.goalFormType, 'content_cadence', 'input on a select is a no-op');
  assert.equal(calls.render, 0, 'no double re-render');
  // The real 'change' event does the work.
  actions['goal-form-field']({ tagName: 'SELECT', name: 'type', value: 'metric_target' }, ctx, 'change');
  assert.equal(ctx.goalFormType, 'metric_target');
  assert.equal(calls.render, 1);
});

test('goal-form-submit: a second concurrent submit is dropped (busy guard)', async () => {
  const actions = await loadActions();
  let calls = 0;
  stubGoals({ create: async () => { calls += 1; return { ok: true, goal: { id: 1 } }; } });
  const { ctx } = makeCtx({ goalFormBusy: true, goalFormType: 'content_cadence', goalFormDraft: { title: 'x', target: '3', windowUnit: 'week' } });
  await actions['goal-form-submit']({}, ctx);
  assert.equal(calls, 0, 'busy guard drops the concurrent submit');
});


test('goal-archive: the dead Today handler is gone (no emitter; goal-editor owns archive)', async () => {
  const actions = await loadActions();
  assert.equal(actions['goal-archive'], undefined);
});
