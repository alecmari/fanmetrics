'use strict';

/**
 * Packaged-engine determinism smoke.
 *
 * The engine's whole contract is that its output is a function of its input and
 * of nothing else. Under R16 a device that produces a different root from the
 * same U does not look like a buggy device to its peers -- it looks like a
 * tampered one, and the incident it raises is a PEER INTEGRITY INCIDENT rather
 * than a bug report. So the packaged tree needs its own standing proof that a
 * second evaluation of the same fixture reproduces the first exactly, without
 * reference to the lab tree.
 *
 * The shape of the check mirrors `ops/explore-engine-lab/backtest/run.mjs`
 * (the two-replay byte comparison around lines 272-290 / 351-376): TWO complete
 * runs from TWO FRESH stores, byte-compared on the exact serialisation, with
 * the first divergence offset reported. Anything weaker -- comparing counts, or
 * evaluating one store twice -- would pass on a run that is not actually
 * deterministic, which is the only way this check earns its place. Evaluating
 * one store twice in particular would prove only that the store's view memo
 * works.
 *
 * This file is a smoke test, deliberately: the exhaustive determinism argument
 * lives in the lab's own suite, and the lab-vs-packaged equivalence gate in
 * tests/engine-lab-equivalence.test.js carries it across to this tree. What is
 * proven HERE is that the packaged tree, loaded as CommonJS out of this repo's
 * own module graph, is self-consistent.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const PKG_SRC = path.join(__dirname, '..', 'electron', 'v2', 'engine');

const { createStore } = require(path.join(PKG_SRC, 'store.js'));
const { evaluate, evaluateToConvergence } = require(path.join(PKG_SRC, 'engine.js'));
const { rowId: canonicalRowId } = require(path.join(PKG_SRC, 'canonical.js'));

const PARAMS = Object.freeze({ clampSlackDays: 2, maxRowsPerEntityDay: 50 });

const MICROS = 1000000n;
const LAST_DAY = 40;

function day(i) {
  return new Date(Date.UTC(2026, 5, 1) + i * 86400000).toISOString().slice(0, 10);
}

function obs(o) {
  return {
    entity: o.entity,
    metric: o.metric,
    valueMicros: o.valueMicros,
    eventTime: o.eventTime,
    capturedAt: `${o.eventTime}T12:00:00Z`,
    windowType: o.windowType,
    source: o.source,
  };
}

/**
 * A small fixture: one counter crossing a ladder rung, one gauge with a rate
 * break, and one row that quarantines -- enough that the serialisation being
 * compared is not trivially short.
 */
function buildRows() {
  const rows = [];
  for (let i = 0; i <= LAST_DAY; i += 1) {
    rows.push(
      obs({
        entity: 'artist:alpha',
        metric: 'followers',
        windowType: 'counter',
        valueMicros: ((24800n + BigInt(i) * 20n) * MICROS).toString(),
        eventTime: day(i),
        source: 'spotify',
      })
    );
  }
  for (let i = 0; i <= LAST_DAY; i += 1) {
    rows.push(
      obs({
        entity: 'artist:beta',
        metric: 'listeners',
        windowType: 'gauge',
        valueMicros: ((50000n + BigInt(i) * 10n + (i >= 38 ? 9000n : 0n)) * MICROS).toString(),
        eventTime: day(i),
        source: 'apple',
      })
    );
  }
  rows.push(
    obs({
      entity: 'artist:beta',
      metric: 'listeners',
      windowType: 'gauge',
      valueMicros: '007',
      eventTime: day(3),
      source: 'apple',
    })
  );
  return rows;
}

function cmpHex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A fresh store, seeded from the given rows in two sessions. */
function freshStore(rows) {
  const store = createStore();
  const half = Math.floor(rows.length / 2);
  const chunks = [rows.slice(0, half), rows.slice(half)];
  for (let s = 0; s < chunks.length; s += 1) {
    const outcome = store.applySession({
      manifest: {
        deviceId: 'device-determinism',
        bootEpoch: 1,
        deviceSeq: s + 1,
        rowIds: chunks[s].map((r) => canonicalRowId(r)).sort(cmpHex),
        semanticFp: 'fp-determinism-v1',
      },
      rows: chunks[s],
    });
    assert.equal(outcome.applied, true, `session ${s + 1} must apply (${outcome.reason})`);
  }
  return store;
}

/**
 * The exact bytes compared. BigInts are written as decimal strings so the
 * serialiser cannot throw on one, and the key order is the engine's own -- this
 * is a byte comparison of one program's output against itself, not a canonical
 * form, so insertion order is content here.
 */
function serialize(result) {
  return `${JSON.stringify(result, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)}\n`;
}

/** Report the first differing offset the way the lab's backtest does. */
function firstDivergence(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) i += 1;
  return { offset: i, a: a.slice(i, i + 120), b: b.slice(i, i + 120) };
}

test('two fresh stores over one fixture produce byte-identical evaluations', (t) => {
  const rows = buildRows();

  const storeA = freshStore(rows);
  const bytesA = serialize(evaluate(storeA, PARAMS));

  const storeB = freshStore(rows);
  const bytesB = serialize(evaluate(storeB, PARAMS));

  t.diagnostic(`serialised bytes  ${Buffer.byteLength(bytesA, 'utf8')}`);

  if (bytesA !== bytesB) {
    const d = firstDivergence(bytesA, bytesB);
    assert.fail(
      `packaged engine is not deterministic: first divergence at offset ${d.offset}\n` +
        `  A: ${d.a}\n` +
        `  B: ${d.b}`
    );
  }

  // The comparison must not be trivially satisfied by an empty or refused pass.
  const out = evaluate(storeA, PARAMS);
  t.diagnostic(`status ${out.status} / roster ${out.roster.length}`);
  t.diagnostic(`findingsRoot ${out.findingsRoot.root} (count ${out.findingsRoot.count})`);
  t.diagnostic(`admittedRoot ${out.admittedRoot.root} (count ${out.admittedRoot.count})`);
  assert.equal(out.status, 'ok');
  assert.ok(out.roster.length > 0, 'the fixture must produce at least one finding');
});

test('two fresh stores agree under evaluateToConvergence', () => {
  const rows = buildRows();
  const a = serialize(evaluateToConvergence(freshStore(rows), PARAMS));
  const b = serialize(evaluateToConvergence(freshStore(rows), PARAMS));
  if (a !== b) {
    const d = firstDivergence(a, b);
    assert.fail(
      `packaged evaluateToConvergence is not deterministic: first divergence at offset ${d.offset}\n` +
        `  A: ${d.a}\n` +
        `  B: ${d.b}`
    );
  }
});

test('committedGeneration advances once per applied session and fences the pass', () => {
  const rows = buildRows();

  const store = createStore();
  assert.equal(store.committedGeneration(), 0, 'a fresh store is at generation 0');

  const first = rows.slice(0, 20);
  assert.equal(
    store.applySession({
      manifest: {
        deviceId: 'device-determinism',
        bootEpoch: 1,
        deviceSeq: 1,
        rowIds: first.map((r) => canonicalRowId(r)).sort(cmpHex),
        semanticFp: 'fp-determinism-v1',
      },
      rows: first,
    }).applied,
    true
  );
  const afterFirst = store.committedGeneration();
  assert.ok(afterFirst > 0, 'an applied session must move the committed generation');
  assert.equal(evaluate(store, PARAMS).generation, afterFirst, 'the pass is fenced by the generation it read');

  const second = rows.slice(20);
  assert.equal(
    store.applySession({
      manifest: {
        deviceId: 'device-determinism',
        bootEpoch: 1,
        deviceSeq: 2,
        rowIds: second.map((r) => canonicalRowId(r)).sort(cmpHex),
        semanticFp: 'fp-determinism-v1',
      },
      rows: second,
    }).applied,
    true
  );
  const afterSecond = store.committedGeneration();
  assert.ok(afterSecond > afterFirst, 'the second applied session must move it again');

  const converged = evaluateToConvergence(store, PARAMS);
  assert.equal(converged.generation, store.committedGeneration(), 'convergence lands on the committed generation');

  // The same two sessions in the same order on a second fresh store must land
  // on the same generation, or generation itself is not a function of input.
  const twin = freshStore(rows);
  assert.equal(twin.committedGeneration(), afterSecond, 'generation advancement is reproducible');
});
