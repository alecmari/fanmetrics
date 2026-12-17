// r18 live QA: the Ask answer sheet stayed open across route changes. The
// router runs onRouteLeave hooks before a navigation to a different route, and
// the answer sheet registers one that closes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { navigateTo, onRouteLeave } from '../renderer/social/router/index.js';
import '../renderer/social/components/answer-sheet.js';
import { state as appState } from '../renderer/social/state/index.js';

const noop = async () => {};

test('navigating to another route closes the answer sheet', async () => {
  const state = appState;
  state.route = 'today';
  state.answerSheet = { seq: 1, family: 'growth', params: {} };
  await navigateTo(state, 'releases', { rerenderWithLoad: noop, pushHistory: false });
  assert.equal(state.answerSheet, null);
});

test('onRouteLeave runs only when the route changes, and unsubscribes', async () => {
  const seen = [];
  const off = onRouteLeave((_s, from, to) => seen.push(`${from}>${to}`));
  const state = appState;
  state.route = 'today';
  await navigateTo(state, 'today', { rerenderWithLoad: noop, pushHistory: false });
  assert.deepEqual(seen, []);
  await navigateTo(state, 'audience', { rerenderWithLoad: noop, pushHistory: false });
  assert.deepEqual(seen, ['today>audience']);
  off();
  await navigateTo(state, 'today', { rerenderWithLoad: noop, pushHistory: false });
  assert.deepEqual(seen, ['today>audience']);
});

test('a throwing hook never blocks navigation', async () => {
  const off = onRouteLeave(() => { throw new Error('boom'); });
  const state = appState;
  state.route = 'today';
  await navigateTo(state, 'releases', { rerenderWithLoad: noop, pushHistory: false });
  assert.equal(state.route, 'releases');
  off();
});
