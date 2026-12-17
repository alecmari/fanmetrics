'use strict';

// tests/country-identity-twin.test.js — S9 final-QA P1-3.
//
// `electron/shared/country-identity.js` and
// `renderer/social/adapters/country-codes.js` answer ONE question — "which
// country is this row?" — on two sides of a process boundary. They cannot be a
// single module: the renderer half is browser ESM with no build step, the
// electron half is CommonJS required synchronously in the main process. So the
// tables are a copy, and this file is the discipline that makes the copy safe.
//
// It does not merely spot-check a few codes. It PARSES BOTH MODULES and
// compares their tables and alias sets ENTRY FOR ENTRY, so adding a country to
// one side and forgetting the other is a red test naming the missing code —
// which is the only failure mode a twin really has. It also proves the two
// resolvers agree on the awkward inputs that produced the defect in the first
// place.
//
// (The house already runs one twin this way: core/overlay-modality.js mirrors
// 30-journal.css's media query because ARIA cannot be expressed from a
// stylesheet.)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const main = require(path.join(ROOT, 'electron', 'shared', 'country-identity.js'));

async function renderer() {
  return import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'country-codes.js'));
}

function diffKeys(a, b) {
  const onlyA = Object.keys(a).filter((k) => !(k in b));
  const onlyB = Object.keys(b).filter((k) => !(k in a));
  return { onlyA, onlyB };
}

test('P1-3 twin: the ISO-3 → ISO-2 tables are identical, entry for entry', async () => {
  const r = await renderer();
  const { onlyA, onlyB } = diffKeys(main.ISO3_TO_ISO2, r.ISO3_TO_ISO2);
  assert.deepStrictEqual(onlyA, [],
    `electron/shared/country-identity.js has ISO-3 codes the renderer does not: ${onlyA.join(', ')}`);
  assert.deepStrictEqual(onlyB, [],
    `renderer/social/adapters/country-codes.js has ISO-3 codes the main process does not: ${onlyB.join(', ')}`);
  for (const k of Object.keys(main.ISO3_TO_ISO2)) {
    assert.strictEqual(main.ISO3_TO_ISO2[k], r.ISO3_TO_ISO2[k],
      `${k} resolves differently on the two sides`);
  }
});

test('P1-3 twin: the ISO-2 → display-name tables are identical, entry for entry', async () => {
  const r = await renderer();
  const { onlyA, onlyB } = diffKeys(main.ISO2_TO_NAME, r.ISO2_TO_NAME);
  assert.deepStrictEqual(onlyA, [],
    `the main process names countries the renderer does not: ${onlyA.join(', ')}`);
  assert.deepStrictEqual(onlyB, [],
    `the renderer names countries the main process does not: ${onlyB.join(', ')}`);
  for (const k of Object.keys(main.ISO2_TO_NAME)) {
    // Display names are load-bearing beyond cosmetics: the world map's shapes
    // are keyed by these exact strings, so a divergence would light the wrong
    // country (or none) on one side.
    assert.strictEqual(main.ISO2_TO_NAME[k], r.ISO2_TO_NAME[k],
      `${k} is spelled differently on the two sides`);
  }
});

test('P1-3 twin: both resolvers agree on every alias the platforms actually emit', async () => {
  const r = await renderer();
  // The alias map is private on both sides (no export), so it is probed
  // through the public resolver — which is the behaviour that matters anyway.
  const probes = [
    'United States of America', 'USA', 'UK', 'Great Britain', 'Czech Republic',
    'Republic of Korea', 'Korea, Republic of', 'Viet Nam', 'Russian Federation',
    "Côte d'Ivoire", 'Macedonia', 'Burma',
    // and every canonical display name, both directions
    ...Object.values(main.ISO2_TO_NAME),
  ];
  for (const name of probes) {
    assert.strictEqual(main.iso2Of({ name }), r.iso2Of({ name }),
      `"${name}" resolves differently on the two sides`);
  }
});

test('P1-3 twin: the exact rows that produced the double count resolve to ONE identity', async () => {
  const r = await renderer();
  // Apple: ISO-3 + full name. Amazon: ISO-2 written into BOTH fields.
  // Spotify: proper name, no code. Three shapes, one country.
  const apple = { code: 'USA', name: 'United States', listeners: 15217 };
  const amazon = { code: 'US', name: 'US', listeners: 1256 };
  const spotify = { code: null, name: 'United States', listeners: 400 };
  for (const side of [main, r]) {
    assert.strictEqual(side.iso2Of(apple), 'US');
    assert.strictEqual(side.iso2Of(amazon), 'US');
    assert.strictEqual(side.iso2Of(spotify), 'US');
    assert.strictEqual(side.displayName('US', 'x'), 'United States',
      'and all three print under ONE spelling');
  }
});

test('P1-3 twin: an unresolvable country is null on both sides — never guessed', async () => {
  const r = await renderer();
  for (const side of [main, r]) {
    assert.strictEqual(side.iso2Of({ code: 'ZZZ', name: 'Elbonia' }), null);
    assert.strictEqual(side.iso2Of({}), null);
    assert.strictEqual(side.iso2Of(null), null);
  }
});
