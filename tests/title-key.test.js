'use strict';

// tests/title-key.test.js — unit tests for the canonical track-title helper.
//
// Tests cover both the CJS version (electron/shared/title-key.js) and the ESM
// mirror (renderer/social/adapters/title-key.js) to guarantee they are
// functionally identical.
//
// Rule coverage:
//   1. Lowercase
//   2. NFKD + strip combining diacritics
//   3. Strip qualifier parentheticals: cover, feat, ft, featuring, remix, prod
//   4. Collapse non-[a-z0-9] runs to single space
//   5. Trim
//
// Deliberate non-strips:
//   - "(Live)" — version distinction
//   - "(Acoustic)" — not in qualifier set
//   - "(Part 2)" / "Amber Signal 2" — sequel/version numbers kept
//   - bare "with" in title ("Deal With It")
//   - "(Original Mix)" — not in qualifier set

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// Load both implementations and run every assertion against both.
async function loadBoth() {
  // CJS
  const cjs = require(path.join(ROOT, 'electron', 'shared', 'title-key.js'));
  // ESM
  const esm = await import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'title-key.js'));
  return [
    { label: 'CJS', trackKey: cjs.trackKey },
    { label: 'ESM', trackKey: esm.trackKey },
  ];
}

// ── Null / empty ──────────────────────────────────────────────────────────────

test('trackKey: null → empty string', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey(null), '', label);
    assert.equal(trackKey(undefined), '', label);
  }
});

test('trackKey: empty string → empty string', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey(''), '', label);
    assert.equal(trackKey('   '), '', label);
  }
});

// ── Rule 1: Lowercase ─────────────────────────────────────────────────────────

test('trackKey: lowercases ASCII', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Paper Lanterns'), 'paper lanterns', label);
    assert.equal(trackKey('NEON NIGHTS'), 'neon nights', label);
  }
});

// ── Rule 2: Diacritics ────────────────────────────────────────────────────────

test('trackKey: combining diacritics stripped so accented ≡ plain', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    // Characters that decompose under NFKD: combining accent stripped → plain base.
    assert.equal(trackKey('Café'), trackKey('Cafe'), `Café ≡ Cafe (${label})`);
    assert.equal(trackKey('Björk'), trackKey('Bjork'), `Björk ≡ Bjork (${label})`);
    assert.equal(trackKey('Noël'), trackKey('Noel'), `Noël ≡ Noel (${label})`);
    assert.equal(trackKey('naïve'), trackKey('naive'), `naïve ≡ naive (${label})`);
    // Precomposed ligature (U+0153 "œ") does NOT decompose under NFKD — that's
    // expected. trackKey("Cœur") and trackKey("Coeur") will NOT be equal; the
    // rule is about COMBINING diacritics only (NFKD strip rule 2).
  }
});

// ── Rule 3: Qualifier parentheticals ─────────────────────────────────────────

test('trackKey: strips (Cover of …)', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Paper Lanterns (Cover of Old Band)'), 'paper lanterns', label);
    assert.equal(trackKey('Paper Lanterns [Cover of Old Band]'), 'paper lanterns', label);
  }
});

test('trackKey: strips (Covers …)', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Song (Covers XYZ)'), 'song', label);
  }
});

test('trackKey: strips (feat. …)', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('September (feat. Ava Lindqvist)'), 'september', label);
    assert.equal(trackKey('September [feat. Ava Lindqvist]'), 'september', label);
  }
});

test('trackKey: strips (ft. …)', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('My Song (ft. Artist)'), 'my song', label);
  }
});

test('trackKey: strips (featuring …)', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('My Song (featuring Artist)'), 'my song', label);
  }
});

test('trackKey: strips (remix) and (Remix by …)', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Track (remix)'), 'track', label);
    assert.equal(trackKey('Track [Remix]'), 'track', label);
  }
});

test('trackKey: strips (prod. …)', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Track (prod. Knxwledge)'), 'track', label);
  }
});

// ── Trailing-qualifier forms (PL-BYSONG-COVER-FRAGMENT regression) ────────────
// The qualifier word can appear at the END of the parenthetical, not just the
// lead. "(Old Band Cover)" / "(Artist Cover)" used to slip through because
// only the FIRST word was tested, fragmenting one cover into separate song
// cards on the by-song view. The strip must match a qualifier word anywhere.

test('trackKey: strips trailing "(… Cover)" so covers do not fragment', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    // The user-reported case: artist-name-then-"Cover" must collapse to base.
    assert.equal(trackKey('Paper Lanterns (Old Band Cover)'), 'paper lanterns', label);
    assert.equal(trackKey('Paper Lanterns [Old Band Cover]'), 'paper lanterns', label);
    assert.equal(trackKey('Some Song (Artist Cover)'), 'some song', label);
    // Both forms ("Cover of X" lead AND "X Cover" trailing) must share one key.
    assert.equal(
      trackKey('Paper Lanterns (Old Band Cover)'),
      trackKey('Paper Lanterns (Cover of Old Band)'),
      `lead-cover and trailing-cover collapse together (${label})`,
    );
    assert.equal(
      trackKey('Paper Lanterns (Old Band Cover)'),
      trackKey('Paper Lanterns'),
      `trailing-cover collapses to the bare title (${label})`,
    );
  }
});

test('trackKey: strips trailing "(… Remix)" — qualifier word at the end', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Track (DJ XYZ Remix)'), 'track', label);
    assert.equal(trackKey('Track [DJ XYZ Remix]'), 'track', label);
  }
});

test('trackKey: strips "(produced by …)" phrase', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Track (produced by Knxwledge)'), 'track', label);
  }
});

test('trackKey: "(Original Mix)" still NOT stripped — "mix" ≠ "remix"', async () => {
  // Guards the trailing-qualifier widening from over-matching: "mix" is not a
  // qualifier word, so "(Original Mix)" must survive even though "Remix" does not.
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Track (Original Mix)'), 'track original mix', label);
    assert.notEqual(trackKey('Track (Original Mix)'), trackKey('Track'), label);
  }
});

// ── Whitespace variants collapse to same key ──────────────────────────────────

test('trackKey: whitespace variants are equivalent', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    // The user-reported trio that sparked this work.
    assert.equal(trackKey('Paper Lanterns (Cover of Old Band)'), trackKey('paper lanterns'), label);
    assert.equal(trackKey('paper lanterns'), trackKey(' Paper  Lanterns '), label);
    assert.equal(trackKey('  Neon Nights  '), trackKey('Neon Nights'), label);
  }
});

// ── Deliberate NON-strips ─────────────────────────────────────────────────────

test('trackKey: "(Live)" is NOT stripped — version distinction', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    const k = trackKey('My Song (Live)');
    assert.equal(k, 'my song live', label);
    assert.notEqual(k, trackKey('My Song'), label);
  }
});

test('trackKey: "(Acoustic)" is NOT stripped — not in qualifier set', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    const k = trackKey('My Song (Acoustic)');
    assert.equal(k, 'my song acoustic', label);
    assert.notEqual(k, trackKey('My Song'), label);
  }
});

test('trackKey: "Amber Signal 2" NOT ≡ "Amber Signal" — sequel number kept', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.notEqual(trackKey('Amber Signal 2'), trackKey('Amber Signal'), label);
    assert.equal(trackKey('Amber Signal 2'), 'amber signal 2', label);
  }
});

test('trackKey: "(Part 2)" parenthetical is NOT stripped', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    const k = trackKey('My Song (Part 2)');
    assert.equal(k, 'my song part 2', label);
    assert.notEqual(k, trackKey('My Song'), label);
  }
});

test('trackKey: "Deal With It" — bare "with" inside a title is not affected', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Deal With It'), 'deal with it', label);
  }
});

test('trackKey: "(Original Mix)" is NOT stripped', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    const k = trackKey('Track (Original Mix)');
    assert.equal(k, 'track original mix', label);
  }
});

// ── Rule 4/5: Collapse and trim ───────────────────────────────────────────────

test('trackKey: non-alphanum runs collapse to single space', async () => {
  for (const { label, trackKey } of await loadBoth()) {
    assert.equal(trackKey('Hello---World'), 'hello world', label);
    assert.equal(trackKey('A  B'), 'a b', label);
  }
});

// ── CJS vs ESM identity ───────────────────────────────────────────────────────

test('CJS and ESM implementations produce identical output on the same input', async () => {
  const impls = await loadBoth();
  const cjsFn = impls[0].trackKey;
  const esmFn = impls[1].trackKey;
  const samples = [
    'Paper Lanterns (Cover of Old Band)',
    'paper lanterns',
    ' Paper  Lanterns ',
    'September (feat. Ava Lindqvist)',
    'Amber Signal 2',
    'Amber Signal',
    'Track (remix)',
    'Deal With It',
    'Björk — Jóga',
    '',
    null,
    undefined,
  ];
  for (const s of samples) {
    assert.equal(cjsFn(s), esmFn(s), `mismatch for input: ${JSON.stringify(s)}`);
  }
});
