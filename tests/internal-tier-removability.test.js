'use strict';

// WU-A0 — removability invariant (TRACK-A §6.6, §8.1 #2).
//
// The gate module must be trivially removable: deleting electron/internal-tier.js
// (plus the tier dir + build stamp) removes the tier with ZERO changes to the
// shippable core. The precondition this test enforces is that the gate module
// itself pulls in NOTHING from the codebase — every `require()` in its source is a
// node builtin. If it imported electron/** or src/**, deleting it could orphan or
// entangle a core module.
//
// Two independent checks:
//   1. Static source scan — no relative/absolute project require() strings.
//   2. Runtime require-graph — the module's children are only builtins (or, in a
//      packaged tree, the optional internal-tier dir under electron/, never core).
//
// Pure / offline: reads its own source file, requires its own module. No network.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const MODULE_PATH = path.join(__dirname, '..', 'electron', 'internal-tier.js');

test('the gate module exists at the documented removable path', () => {
  assert.ok(fs.existsSync(MODULE_PATH), 'electron/internal-tier.js must exist');
});

test('source has NO require() of any project module — only node builtins', () => {
  const src = fs.readFileSync(MODULE_PATH, 'utf8');

  // Collect every require('...') / require("...") argument literal.
  const re = /require\(\s*(['"])([^'"]+)\1\s*\)/g;
  const specifiers = [];
  let m;
  while ((m = re.exec(src)) !== null) specifiers.push(m[2]);

  assert.ok(specifiers.length > 0, 'expected at least one require (fs/path)');

  for (const spec of specifiers) {
    // A relative/absolute path import is a project import — forbidden.
    assert.ok(
      !spec.startsWith('.') && !spec.startsWith('/'),
      `require('${spec}') is a path import; the gate must not import project files`
    );
    // Anything that is not a path must be a node builtin (no third-party deps).
    assert.ok(
      Module.builtinModules.includes(spec) || spec.startsWith('node:'),
      `require('${spec}') is not a node builtin; the gate must be dependency-light`
    );
  }
});

test('source does not reference electron/** or src/** paths', () => {
  const src = fs.readFileSync(MODULE_PATH, 'utf8');
  // No require/import that climbs into a sibling core dir.
  assert.ok(!/require\(\s*['"]\.\.?\/(?:electron|src|renderer)\//.test(src),
    'must not require electron/ src/ or renderer/ files');
});

test('runtime require-graph contains no shippable-core module', () => {
  // Load the module in isolation and inspect its direct children. Each child must
  // be a node builtin OR (in the packaged tree) a file under electron/internal-tier/
  // — never a core file outside the tier. Since WU-A0 ships no tier dir yet, the
  // children are expected to be builtins only.
  delete require.cache[require.resolve('../electron/internal-tier')];
  require('../electron/internal-tier');
  const resolved = require.resolve('../electron/internal-tier');
  const entry = require.cache[resolved];
  assert.ok(entry, 'module must be in the require cache after loading');

  const tierDir = path.join(__dirname, '..', 'electron', 'internal-tier') + path.sep;
  for (const child of entry.children) {
    const id = child.id;
    // Builtins do not appear as file children; any file child must live in the
    // tier dir, never elsewhere in electron/ or in src/.
    const inTierDir = id.startsWith(tierDir);
    const inCore = /\/(electron|src|renderer)\//.test(id) && !inTierDir;
    assert.ok(!inCore, `gate must not require core file: ${id}`);
  }
});

test('module is loadable in isolation (no side-effect coupling to core)', () => {
  // Clearing the cache and requiring fresh must not throw — proving it has no
  // implicit dependency on app bootstrap / electron runtime objects.
  delete require.cache[require.resolve('../electron/internal-tier')];
  assert.doesNotThrow(() => {
    const fresh = require('../electron/internal-tier');
    assert.equal(typeof fresh.internalTierEnabled, 'function');
  });
});

// ── TTC-PROV-1 ───────────────────────────────────────────────────────────────
// "scraper is the single marked active exception; removing the tier re-blocks it
// (gate revert)" — PARITY-CRITERIA §14 TTC-PROV-1.
//
// Two assertions:
//   A) The TIER_EXCEPTIONS constant in the gate source marks tiktok/comments as
//      the ONE context-specific (driven-navigation) exception (D2). Any future
//      accidental addition of a second context-specific exception would fail here.
//   B) With the tier gate OFF (default, and what "tier removal" reverts to), the
//      comments scraper for tiktok is blocked — proving the gate revert (deleting
//      or reverting internal-tier.js back to bare assertCollectionAllowed) re-blocks
//      D2. Simulated offline via the module's own internalTierAllows predicate.

test('TTC-PROV-1 (A): tiktok/comments is the ONLY context-specific (driven-nav) exception in TIER_EXCEPTIONS', () => {
  // Static: read the source and count how many TIER_EXCEPTIONS entries have a
  // non-null context. There must be exactly one, and it must name 'tiktok' +
  // context 'comments'. This enforces DECISIONS.md D2: "the ONLY such exception,
  // clearly marked, and trivially removable."
  const src = fs.readFileSync(MODULE_PATH, 'utf8');

  // Extract the TIER_EXCEPTIONS array literal from source as a text block.
  // We look for the documented structure: { platform: '...', context: ... }
  const entryRe = /\{\s*platform\s*:\s*'([^']+)'\s*,\s*context\s*:\s*([^}]+?)\s*\}/g;
  const entries = [];
  let m;
  while ((m = entryRe.exec(src)) !== null) {
    const platform = m[1];
    const rawCtx = m[2].trim();
    // context is either null or a quoted string literal
    const isNull = rawCtx === 'null';
    const ctxValue = isNull ? null : rawCtx.replace(/^['"]|['"]$/g, '');
    entries.push({ platform, context: ctxValue });
  }

  assert.ok(entries.length >= 1, 'expected at least one TIER_EXCEPTIONS entry');

  // Count context-specific (driven-navigation) entries — those with context !== null.
  const drivenNavEntries = entries.filter(e => e.context !== null);

  assert.equal(
    drivenNavEntries.length, 1,
    `expected exactly 1 context-specific (driven-nav) TIER_EXCEPTION but found ${drivenNavEntries.length}: ` +
    JSON.stringify(drivenNavEntries)
  );

  const d2 = drivenNavEntries[0];
  assert.equal(
    d2.platform, 'tiktok',
    `the single driven-nav exception must be 'tiktok', got '${d2.platform}'`
  );
  assert.equal(
    d2.context, 'comments',
    `D2 exception context must be 'comments', got '${d2.context}'`
  );
});

test('TTC-PROV-1 (B): tier OFF → tiktok comments path is blocked (gate-revert invariant)', () => {
  // Runtime: with NO tier env vars set (the default and the post-removal state),
  // internalTierAllows('tiktok', 'comments') must return false — proving that
  // reverting the comments-runner gate to bare assertCollectionAllowed (§6.6 edit
  // site #3) would re-block D2. This is the removability guarantee from the human
  // side: zero code changes needed to the scraper itself; just the tier module.
  const tier = require('../electron/internal-tier');

  const savedKeys = ['SA_INTERNAL_TIER', 'INTERNAL_TIER', 'SA_INTERNAL_TIER_TEST_BUILD'];
  const saved = {};
  for (const k of savedKeys) saved[k] = process.env[k];
  // Simulate tier absence: clear all tier env vars.
  for (const k of savedKeys) delete process.env[k];

  try {
    assert.equal(
      tier.internalTierAllows('tiktok', 'comments'), false,
      'tier OFF must block tiktok/comments (gate-revert invariant: removing the tier re-blocks D2)'
    );
    // Also assert the OTHER driven-platform (instagram) is blocked — confirming
    // the predicate never permits context='comments' for any platform when off.
    assert.equal(
      tier.internalTierAllows('instagram', 'comments'), false,
      'tier OFF must block instagram/comments'
    );
    assert.equal(
      tier.internalTierAllows('facebook', 'comments'), false,
      'tier OFF must block facebook/comments'
    );
  } finally {
    for (const k of savedKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
