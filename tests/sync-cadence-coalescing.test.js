'use strict';

// tests/sync-cadence-coalescing.test.js — U2 (internal-alpha campaign
// §4-U2): the after-scrape sync cadence's coalescing contract.
//
// electron/sync-cadence.js's makeCoalescedTrigger() is dependency-free (no
// electron, no settings, no driver) by design — see that file's header —
// so this test drives it directly with a scripted, controllable `runFn`
// rather than mocking the whole Electron/IPC surface.
//
// The contract under test (campaign brief, U2 §2): "coalesced (a completion
// during a running or pending cycle schedules exactly one follow-up, never a
// queue), never concurrent with a running cycle."

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCoalescedTrigger } = require('../electron/sync-cadence');

// A controllable async runFn: each call parks on its own deferred promise
// until the test resolves it (via the returned `resolvers` array), so the
// test can assert exactly how many cycles have started at any point without
// a race.
function makeDeferredRunner() {
  const calls = [];
  const resolvers = [];
  function runFn() {
    calls.push(true);
    return new Promise((resolve) => { resolvers.push(resolve); });
  }
  return { runFn, calls, resolvers };
}

function microtaskFlush(times = 3) {
  let p = Promise.resolve();
  for (let i = 0; i < times; i += 1) p = p.then(() => {});
  return p;
}

test('a single trigger with nothing running starts exactly one cycle', async () => {
  const { runFn, calls } = makeDeferredRunner();
  const t = makeCoalescedTrigger(runFn);
  t.trigger();
  await microtaskFlush();
  assert.equal(calls.length, 1, 'exactly one cycle should have started');
  assert.equal(t.isRunning(), true);
  assert.equal(t.isPending(), false);
});

test('coalescing: a completion during a running cycle yields exactly one follow-up runOnce', async () => {
  const calls = [];
  const resolvers = [];
  function runFn() {
    return new Promise((resolve) => {
      calls.push(true);
      resolvers.push(resolve);
    });
  }
  const t = makeCoalescedTrigger(runFn);

  // First trigger starts cycle #1 immediately.
  t.trigger();
  await microtaskFlush();
  assert.equal(calls.length, 1, 'cycle #1 should have started');
  assert.equal(t.isRunning(), true);
  assert.equal(t.isPending(), false);

  // Multiple completions land WHILE cycle #1 is still running — every one of
  // them must coalesce into exactly ONE pending follow-up, never a queue.
  t.trigger();
  t.trigger();
  t.trigger();
  assert.equal(calls.length, 1, 'no new cycle may start while one is running');
  assert.equal(t.isPending(), true, 'a follow-up must be queued');

  // Finish cycle #1 — exactly one follow-up cycle (#2) must start, not three.
  resolvers[0]();
  await microtaskFlush();
  assert.equal(calls.length, 2, 'exactly one follow-up cycle must start after the running one finishes');
  assert.equal(t.isRunning(), true, 'the follow-up cycle is itself running');
  assert.equal(t.isPending(), false, 'the pending flag is consumed by the follow-up, not left set');

  // Finish cycle #2 — with no further trigger, the trigger goes idle. No
  // third cycle may start on its own.
  resolvers[1]();
  await microtaskFlush();
  assert.equal(calls.length, 2, 'no further cycle may start once the follow-up finishes with nothing pending');
  assert.equal(t.isRunning(), false);
  assert.equal(t.isPending(), false);
});

test('never concurrent: a trigger during the follow-up cycle queues its OWN single follow-up, not overlap', async () => {
  const calls = [];
  const resolvers = [];
  function runFn() {
    return new Promise((resolve) => {
      calls.push(true);
      resolvers.push(resolve);
    });
  }
  const t = makeCoalescedTrigger(runFn);

  t.trigger(); // cycle #1
  await microtaskFlush();
  t.trigger(); // queues follow-up
  resolvers[0](); // finish #1 -> starts #2 (the follow-up)
  await microtaskFlush();
  assert.equal(calls.length, 2);
  assert.equal(t.isRunning(), true, 'cycle #2 (the follow-up) is running');

  // A trigger landing DURING cycle #2 must coalesce again — never start a
  // THIRD cycle concurrently with #2.
  t.trigger();
  assert.equal(calls.length, 2, 'no concurrent third cycle while #2 is still running');
  assert.equal(t.isPending(), true);

  resolvers[1](); // finish #2 -> starts #3
  await microtaskFlush();
  assert.equal(calls.length, 3, 'exactly one more follow-up (#3) starts after #2 finishes');

  resolvers[2](); // finish #3, nothing pending
  await microtaskFlush();
  assert.equal(calls.length, 3, 'idle once nothing is pending');
  assert.equal(t.isRunning(), false);
});

test('a trigger with no runFn throws at construction, not at trigger time', () => {
  assert.throws(() => makeCoalescedTrigger(undefined), /runFn/);
  assert.throws(() => makeCoalescedTrigger(null), /runFn/);
  assert.throws(() => makeCoalescedTrigger('not a function'), /runFn/);
});

test('a rejecting runFn still clears the running flag (never stuck true)', async () => {
  let call = 0;
  function runFn() {
    call += 1;
    return Promise.reject(new Error('boom'));
  }
  const t = makeCoalescedTrigger(runFn);
  t.trigger();
  await microtaskFlush(5);
  // _loop's own unhandled rejection is expected here (documented in the
  // module header — callers are responsible for a safe runFn); this test
  // only asserts the coalescing bookkeeping itself never gets stuck.
  assert.equal(t.isRunning(), false, 'a thrown/rejected cycle must still release the running flag');
  assert.equal(call, 1);
});

// ───────────────────────────────────────────────────────────────────────────
// Luna round-1 finding 1 — the ONE shared in-flight gate.
//
// The gate used to cover only the CADENCE (`trigger()`); a manually-pressed
// "Sync now" called the cycle body directly, so the two could overlap. These
// tests drive both entries against one gate, in BOTH interleaving orders, and
// pin the invariant that a coalesced-away or joined call never invokes the
// cycle body (and therefore never records an outcome).
// ───────────────────────────────────────────────────────────────────────────

// A runFn whose calls park on their own deferred, and which also reports the
// value each cycle resolves with so a joining caller's answer is checkable.
function makeScriptedRunner() {
  const calls = [];
  const resolvers = [];
  function runFn() {
    const n = calls.length + 1;
    calls.push(n);
    return new Promise((resolve, reject) => { resolvers.push({ resolve, reject, n }); });
  }
  return { runFn, calls, resolvers };
}

test('manual FIRST, then cadence: the cadence coalesces behind the manual run — never concurrent', async () => {
  const { runFn, calls, resolvers } = makeScriptedRunner();
  const t = makeCoalescedTrigger(runFn);

  const manual = t.run();                     // manual "Sync now" starts cycle #1
  assert.equal(calls.length, 1, 'the manual press starts exactly one cycle');
  assert.equal(t.isRunning(), true, 'the shared gate must see the MANUAL run as in flight');

  // The scrape-completion cadence lands while the manual run is still in
  // flight. Pre-fix this started a SECOND, concurrent cycle.
  t.trigger();
  t.trigger();
  assert.equal(calls.length, 1, 'a cadence trigger may never run concurrently with a manual run');
  assert.equal(t.isPending(), true, 'the cadence coalesces to exactly one pending follow-up');

  resolvers[0].resolve('summary-1');
  assert.equal(await manual, 'summary-1', 'the manual caller gets its own cycle\'s summary');
  await microtaskFlush();
  assert.equal(calls.length, 2, 'exactly ONE follow-up cycle runs after the manual run finishes');

  resolvers[1].resolve('summary-2');
  await microtaskFlush();
  assert.equal(calls.length, 2, 'and nothing more once the follow-up drains');
  assert.equal(t.isRunning(), false);
});

test('cadence FIRST, then manual: the manual press JOINS the in-flight cycle, it does not start a second', async () => {
  const { runFn, calls, resolvers } = makeScriptedRunner();
  const t = makeCoalescedTrigger(runFn);

  t.trigger();                                 // cadence starts cycle #1
  assert.equal(calls.length, 1);
  assert.equal(t.isRunning(), true);

  const manualA = t.run();                     // "Sync now" pressed mid-cycle
  const manualB = t.run();                     // …and pressed again
  assert.equal(calls.length, 1, 'a manual press must never start a second, concurrent cycle');
  assert.equal(t.isPending(), false, 'joining is not the same as queueing a follow-up');

  resolvers[0].resolve('summary-1');
  assert.equal(await manualA, 'summary-1', 'the joining press is answered with the in-flight run\'s summary');
  assert.equal(await manualB, 'summary-1');
  await microtaskFlush();
  assert.equal(calls.length, 1, 'no follow-up: joins are not triggers');
  assert.equal(t.isRunning(), false);
});

test('the ATTEMPT count is the cycle-body count: coalesced and joined calls never run the body', async () => {
  const { runFn, calls, resolvers } = makeScriptedRunner();
  const t = makeCoalescedTrigger(runFn);

  t.trigger();          // ATTEMPT #1
  t.trigger();          // coalesced away
  t.trigger();          // coalesced away
  const joined = t.run(); // joined
  assert.equal(calls.length, 1, 'exactly one cycle body invocation so far');
  assert.deepEqual(
    { runs: t.stats().runs, joined: t.stats().joined },
    { runs: 1, joined: 1 },
    'the gate accounts for the join without counting it as a run'
  );

  resolvers[0].resolve('s1');
  await joined;
  await microtaskFlush();
  assert.equal(calls.length, 2, 'the single coalesced follow-up is ATTEMPT #2 — the other two never ran');
  assert.equal(t.stats().runs, 2, 'exactly two cycle bodies ran for four calls');
  assert.equal(t.stats().triggers, 3);

  resolvers[1].resolve('s2');
  await microtaskFlush();
  assert.equal(t.stats().runs, 2);
});

test('a rejected shared cycle reaches the awaited caller but never becomes an unhandled rejection for the cadence', async () => {
  let call = 0;
  const boom = new Error('cycle blew up');
  function runFn() { call += 1; return Promise.reject(boom); }
  const t = makeCoalescedTrigger(runFn);

  t.trigger();                       // fire-and-forget: must swallow
  await assert.rejects(() => t.run(), /cycle blew up/, 'the awaited caller asked for the result, so it gets the error');
  await microtaskFlush(5);
  assert.equal(t.isRunning(), false, 'a rejected cycle must still release the gate');
  assert.ok(call >= 1);
});

test('run() with nothing in flight starts a cycle and the gate reports it as running immediately', async () => {
  const { runFn, calls, resolvers } = makeScriptedRunner();
  const t = makeCoalescedTrigger(runFn);

  const p = t.run();
  assert.equal(calls.length, 1, 'run() starts the cycle synchronously, not a tick later');
  assert.equal(t.isRunning(), true, 'a manual run must be visible to the cadence as in-flight work');
  resolvers[0].resolve('ok');
  assert.equal(await p, 'ok');
});

// ───────────────────────────────────────────────────────────────────────────
// Luna round-2 finding — the SYNCHRONOUS re-entrancy window.
//
// The gate used to publish `inFlight` only AFTER `runFn()` had been invoked
// (the async IIFE body ran synchronously up to its first `await`). A caller
// reached synchronously from inside `runFn` therefore saw an idle gate and
// started a SECOND, concurrent cycle — the exact property this module exists
// to prevent. These tests pin the window shut from both sides: a re-entrant
// trigger must coalesce, and a synchronously-throwing runFn must not wedge
// the gate.
// ───────────────────────────────────────────────────────────────────────────

test('a trigger fired SYNCHRONOUSLY from inside runFn coalesces — it never starts a concurrent cycle', async () => {
  let gate;
  const calls = [];
  // What the gate looked like at the instant each cycle body was entered.
  const gateAtEntry = [];
  function runFn() {
    calls.push('run');
    gateAtEntry.push({ running: gate.isRunning(), pending: gate.isPending() });
    // The re-entrant caller: a trigger fired on a code path the cycle body
    // itself walks, before it has yielded to the microtask queue.
    if (calls.length === 1) gate.trigger();
    return Promise.resolve('ok');
  }
  gate = makeCoalescedTrigger(runFn);

  gate.trigger();

  // Pre-fix this was already 2 — the re-entrant trigger started a second cycle
  // while the first was still executing its own body.
  assert.equal(calls.length, 1, 'the re-entrant trigger must not start a concurrent cycle');
  assert.deepEqual(
    gateAtEntry[0],
    { running: true, pending: false },
    'the gate must already be marked in flight when the cycle body is entered'
  );
  assert.equal(gate.isPending(), true, 'the re-entrant trigger becomes the single pending follow-up');

  await microtaskFlush(5);

  // The follow-up is a real ATTEMPT — it runs, sequentially, after the first
  // cycle settles. Two attempts total, never two at once.
  assert.deepEqual(calls, ['run', 'run'], 'exactly one follow-up attempt runs after the first cycle settles');
  assert.deepEqual(
    gateAtEntry[1],
    { running: true, pending: false },
    'the follow-up is likewise in flight the moment its body starts'
  );
  assert.deepEqual(
    gate.stats(),
    { triggers: 2, runs: 2, joined: 0, coalesced: 0 },
    'two triggers, two sequential attempts, nothing joined or dropped'
  );
  assert.equal(gate.isRunning(), false, 'the gate drains to idle');
  assert.equal(gate.isPending(), false);
});

test('a run() called SYNCHRONOUSLY from inside runFn joins the in-flight cycle instead of starting a second', async () => {
  let gate;
  const calls = [];
  const joins = [];
  function runFn() {
    calls.push('run');
    if (calls.length === 1) joins.push(gate.run());
    return Promise.resolve(`summary-${calls.length}`);
  }
  gate = makeCoalescedTrigger(runFn);

  gate.trigger();
  assert.equal(calls.length, 1, 'the re-entrant run() must not start a concurrent cycle');
  assert.equal(gate.stats().joined, 1, 'it is accounted for as a join, not a run');

  assert.equal(await joins[0], 'summary-1', 'the joining caller gets the in-flight cycle\'s own result');
  await microtaskFlush(5);
  assert.equal(calls.length, 1, 'a join is not a trigger — no follow-up is owed');
  assert.equal(gate.stats().runs, 1);
  assert.equal(gate.isRunning(), false);
});

test('a runFn that throws SYNCHRONOUSLY does not wedge the gate — the next trigger still runs', async () => {
  const calls = [];
  const boom = new Error('sync boom');
  function runFn() {
    calls.push('run');
    if (calls.length === 1) throw boom;
    return Promise.resolve('ok');
  }
  const t = makeCoalescedTrigger(runFn);

  t.trigger(); // fire-and-forget: the synchronous throw must be contained here
  await microtaskFlush(5);
  assert.equal(calls.length, 1);
  assert.equal(t.isRunning(), false, 'a synchronously-thrown cycle must still release the gate');
  assert.equal(t.isPending(), false);

  // The gate is genuinely usable again, on both entries.
  t.trigger();
  await microtaskFlush(5);
  assert.equal(calls.length, 2, 'the next trigger still runs after a synchronous throw');
  assert.equal(await t.run(), 'ok', 'and an awaited run still works');
  assert.equal(t.stats().runs, 3);
  assert.equal(t.isRunning(), false);
});

test('a runFn that throws SYNCHRONOUSLY surfaces the error to an awaited run(), and its follow-up still runs', async () => {
  const calls = [];
  function runFn() {
    calls.push('run');
    if (calls.length === 1) throw new Error('sync boom');
    return Promise.resolve('ok');
  }
  const t = makeCoalescedTrigger(runFn);

  const awaited = t.run();          // starts cycle #1, which throws synchronously
  t.trigger();                      // lands while #1 is (briefly) in flight
  assert.equal(calls.length, 1, 'the trigger coalesced rather than running concurrently');

  await assert.rejects(() => awaited, /sync boom/, 'the awaited caller asked for the result, so it gets the error');
  await microtaskFlush(5);
  assert.equal(calls.length, 2, 'the coalesced follow-up still runs after a synchronous throw');
  assert.equal(t.isRunning(), false);
});
