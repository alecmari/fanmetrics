'use strict';

/**
 * capture-replay-harness.test.js — the gate that keeps the recorded capture
 * corpus (tests/fixtures/capture-replay/**) loadable, well-formed, and safe to
 * feed to a shaper.
 *
 * Lives at the top level of tests/ on purpose: package.json runs
 * `node --test tests/*.test.js`, which is NOT recursive.
 *
 * WHAT THIS FILE DOES
 *   1. every fixture parses and its envelope schema holds
 *   2. the trim rule actually held in the written bodies
 *   3. smoke: the CURRENT shapers survive every fixture through their
 *      match/extract entry points (matches → shape → buildPayload) without
 *      throwing. This is a crash gate, not a correctness gate.
 *
 * WHAT THIS FILE DELIBERATELY DOES NOT DO
 *   Per-fixture EXPECTED-VALUE assertions ("this 28d Amazon bag must yield
 *   14,207 streams") are the wave-B/C builders' job: they encode the
 *   census-verified truths alongside the shaper they are rewriting, in their
 *   own test files, importing tests/helpers/capture-replay-fixtures.js. Adding
 *   them here would couple the corpus gate to shaper semantics still in flux.
 *
 * IMPORTING THE CORPUS: require('./helpers/capture-replay-fixtures.js') — do
 * NOT require this test file, or its cases run twice.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

const {
  FIXTURE_ROOT,
  PLATFORMS,
  NETWORK_PLATFORMS,
  fixtureDir,
  replayFixtures,
  allReplayFixtures,
  toShaperEvent,
  validateEnvelope,
  validateTrim,
} = require('./helpers/capture-replay-fixtures.js');

const { getShaper } = require('../electron/capture/shapers/index.js');

test('capture-replay corpus root exists', () => {
  assert.ok(fs.existsSync(FIXTURE_ROOT), `missing corpus root ${FIXTURE_ROOT}`);
});

test('every declared platform has at least one fixture', () => {
  const empty = PLATFORMS.filter((p) => replayFixtures(p).length === 0);
  assert.deepStrictEqual(empty, [], `platforms with no fixtures: ${empty.join(', ')}`);
});

test('no stray directories or non-JSON files in the corpus', () => {
  const strays = [];
  for (const entry of fs.readdirSync(FIXTURE_ROOT, { withFileTypes: true })) {
    if (entry.isFile()) {
      if (entry.name !== 'README.md') strays.push(entry.name);
      continue;
    }
    if (!PLATFORMS.includes(entry.name)) { strays.push(`${entry.name}/`); continue; }
    for (const f of fs.readdirSync(fixtureDir(entry.name))) {
      if (!f.endsWith('.json')) strays.push(`${entry.name}/${f}`);
    }
  }
  assert.deepStrictEqual(strays, [], `unexpected entries under the corpus: ${strays.join(', ')}`);
});

test('the corpus README is present (provenance + append-only rule)', () => {
  assert.ok(fs.existsSync(`${FIXTURE_ROOT}/README.md`), 'tests/fixtures/capture-replay/README.md is missing');
});

for (const platform of PLATFORMS) {
  test(`${platform}: every fixture parses and its envelope schema holds`, () => {
    const fixtures = replayFixtures(platform);
    assert.ok(fixtures.length > 0, `no fixtures for ${platform}`);
    const problems = [];
    for (const { name, envelope } of fixtures) {
      problems.push(...validateEnvelope(envelope, `${platform}/${name}`));
      if (envelope.platform !== platform) {
        problems.push(`${platform}/${name}: envelope.platform is ${envelope.platform} but it lives in ${platform}/`);
      }
    }
    assert.deepStrictEqual(problems, [], problems.join('\n'));
  });

  test(`${platform}: the array trim rule held in every written body`, () => {
    const problems = [];
    for (const { name, envelope } of replayFixtures(platform)) {
      problems.push(...validateTrim(envelope, `${platform}/${name}`));
    }
    assert.deepStrictEqual(problems, [], problems.join('\n'));
  });

  test(`${platform}: fixtureId matches the file it lives in`, () => {
    for (const { name, envelope } of replayFixtures(platform)) {
      assert.strictEqual(
        envelope.fixtureId,
        `${platform}/${name.replace(/\.json$/, '')}`,
        `fixtureId drift in ${platform}/${name}`,
      );
    }
  });
}

test('fixtureIds are globally unique', () => {
  const seen = new Map();
  const dupes = [];
  for (const { envelope, file } of allReplayFixtures()) {
    if (seen.has(envelope.fixtureId)) dupes.push(`${envelope.fixtureId} (${seen.get(envelope.fixtureId)} and ${file})`);
    else seen.set(envelope.fixtureId, file);
  }
  assert.deepStrictEqual(dupes, [], dupes.join('\n'));
});

test('recorded roles still agree with the shipping matchers', () => {
  // A fixture carrying role !== null was selected BY the shaper's own
  // matches(). If a matcher is later narrowed, this drift is a decision to
  // make deliberately (re-run the extractor / retire the fixture), not a
  // silent corpus rot.
  const drift = [];
  for (const platform of NETWORK_PLATFORMS) {
    const shaper = getShaper(platform);
    assert.ok(shaper, `no shaper registered for ${platform}`);
    for (const { name, envelope } of replayFixtures(platform)) {
      if (envelope.role === null) continue;
      const actual = shaper.matches(envelope.request.url);
      if (actual !== envelope.role) {
        drift.push(`${platform}/${name}: recorded role "${envelope.role}", matches() now says "${actual}"`);
      }
    }
  }
  assert.deepStrictEqual(drift, [], drift.join('\n'));
});

for (const platform of PLATFORMS) {
  test(`${platform}: shapers survive every fixture (matches → shape → buildPayload)`, () => {
    const shaper = getShaper(platform);
    assert.ok(shaper, `no shaper registered for ${platform}`);
    assert.strictEqual(typeof shaper.matches, 'function', `${platform} shaper has no matches()`);
    assert.strictEqual(typeof shaper.shape, 'function', `${platform} shaper has no shape()`);
    assert.strictEqual(typeof shaper.createState, 'function', `${platform} shaper has no createState()`);
    assert.strictEqual(typeof shaper.buildPayload, 'function', `${platform} shaper has no buildPayload()`);

    const state = shaper.createState();
    for (const { name, envelope } of replayFixtures(platform)) {
      const evt = toShaperEvent(envelope);
      try {
        shaper.matches(evt.url);
      } catch (err) {
        assert.fail(`${platform}/${name}: matches() threw — ${err && err.stack}`);
      }
      try {
        shaper.shape(evt, state);
      } catch (err) {
        assert.fail(`${platform}/${name}: shape() threw — ${err && err.stack}`);
      }
    }
    try {
      shaper.buildPayload(state);
    } catch (err) {
      assert.fail(`${platform}: buildPayload() threw after replaying the whole corpus — ${err && err.stack}`);
    }
  });

  test(`${platform}: replay is order-independent (reverse order also survives)`, () => {
    const shaper = getShaper(platform);
    const state = shaper.createState();
    for (const { name, envelope } of replayFixtures(platform).slice().reverse()) {
      try {
        shaper.shape(toShaperEvent(envelope), state);
      } catch (err) {
        assert.fail(`${platform}/${name}: shape() threw in reverse replay — ${err && err.stack}`);
      }
    }
    assert.doesNotThrow(() => shaper.buildPayload(state));
  });
}

test('SubmitHub replay coverage is honestly bounded', () => {
  // SubmitHub moves its pitch data over a WebSocket/SockJS transport, so the
  // HTTP recording holds almost no JSON. The corpus records what WAS observed;
  // real SubmitHub replay depends on the wave-A WS observer. If this count ever
  // grows, the README's SubmitHub section needs updating with it.
  const fixtures = replayFixtures('submithub');
  assert.ok(fixtures.length >= 1, 'expected at least the observed SubmitHub JSON endpoints');
  assert.ok(
    fixtures.length <= 4,
    `SubmitHub fixture count grew to ${fixtures.length}; update the README's SubmitHub note`,
  );
});
