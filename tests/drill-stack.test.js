'use strict';

// tests/drill-stack.test.js — W-INT-1 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 2, §7 W-INT-1, §9 verification items 6/8/12).
//
// Proves core/drill-stack.js's pure state machine in isolation — no
// Electron/DOM required (pushFrame/popFrame/truncateTo/currentFrame/
// serializeStack/deserializeStack are plain data-in/data-out functions, same
// posture as core/scroll-keeper.js's _scrollByRoute Map, just exposed as
// explicit functions over a caller-owned array rather than module-level state).
//
// Covers:
//   1. Immutable-style push/pop/truncate (never mutates the input array —
//      house rule 3: "state.x = {...}", extended to array state here).
//   2. Honest-omission on malformed input (missing level/label/route never
//      throws, silently drops the frame — mirrors explore/handlers.js:652's
//      posture for its own malformed-input case).
//   3. Hash serialization determinism (§9 item 8: "the SAME stack always
//      serializes to the SAME string") — same input, same output, across
//      repeated calls and regardless of how the frame objects were built.
//   4. Round-trip fidelity (serialize → deserialize reproduces the original
//      frame data).
//   5. Never-throws on foreign/malformed serialized input.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadDrillStack() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'drill-stack.js')
  );
}

// ─── LEVELS / isValidLevel ───────────────────────────────────────────────────

test('drill-stack: LEVELS enumerates the five spec levels in order', async () => {
  const { LEVELS, isValidLevel } = await loadDrillStack();
  assert.deepEqual(LEVELS, ['total', 'platform', 'entity', 'event', 'point']);
  assert.equal(isValidLevel('total'), true);
  assert.equal(isValidLevel('platform'), true);
  assert.equal(isValidLevel('point'), true);
  assert.equal(isValidLevel('bogus'), false);
  assert.equal(isValidLevel(undefined), false);
});

// ─── pushFrame ───────────────────────────────────────────────────────────────

test('drill-stack: pushFrame appends a valid frame, never mutates the input array', async () => {
  const { pushFrame } = await loadDrillStack();
  const original = [];
  const next = pushFrame(original, { level: 'total', label: 'Reach', route: 'explore' });
  assert.equal(original.length, 0, 'input array must not be mutated');
  assert.equal(next.length, 1);
  assert.equal(next[0].level, 'total');
  assert.equal(next[0].label, 'Reach');
  assert.equal(next[0].route, 'explore');
  // Optional fields default to null/false when omitted.
  assert.equal(next[0].section, null);
  assert.equal(next[0].sectionKey, null);
  assert.equal(next[0].bypassNavigate, false);
  assert.equal(next[0].seed, null);
  assert.equal(next[0].anchorId, null);
});

test('drill-stack: pushFrame chains — each call returns a NEW array, prior arrays are untouched', async () => {
  const { pushFrame } = await loadDrillStack();
  const s0 = [];
  const s1 = pushFrame(s0, { level: 'total', label: 'A', route: 'explore' });
  const s2 = pushFrame(s1, { level: 'entity', label: 'B', route: 'music' });
  assert.equal(s0.length, 0);
  assert.equal(s1.length, 1);
  assert.equal(s2.length, 2);
  assert.equal(s2[0].label, 'A');
  assert.equal(s2[1].label, 'B');
});

test('drill-stack: pushFrame honors the full optional field set (section/sectionKey/bypassNavigate/seed/anchorId)', async () => {
  const { pushFrame } = await loadDrillStack();
  const seed = { currentReleaseId: 'rel-1' };
  const next = pushFrame([], {
    level: 'entity', label: 'Release', route: 'music',
    section: 'release', sectionKey: 'musicSection', bypassNavigate: true,
    seed, anchorId: 'rel-1',
  });
  assert.equal(next[0].section, 'release');
  assert.equal(next[0].sectionKey, 'musicSection');
  assert.equal(next[0].bypassNavigate, true);
  assert.deepEqual(next[0].seed, seed);
  // seed must be COPIED, not the same reference (immutable-style rule).
  assert.notEqual(next[0].seed, seed);
  assert.equal(next[0].anchorId, 'rel-1');
});

test('drill-stack: pushFrame silently drops a frame missing level/label/route (honest-omission, never throws)', async () => {
  const { pushFrame } = await loadDrillStack();
  const base = pushFrame([], { level: 'total', label: 'A', route: 'explore' });

  assert.doesNotThrow(() => pushFrame(base, {}));
  assert.equal(pushFrame(base, {}).length, 1, 'missing everything -> no-op');
  assert.equal(pushFrame(base, { label: 'X', route: 'explore' }).length, 1, 'missing level -> no-op');
  assert.equal(pushFrame(base, { level: 'total', route: 'explore' }).length, 1, 'missing label -> no-op');
  assert.equal(pushFrame(base, { level: 'total', label: 'X' }).length, 1, 'missing route -> no-op');
  assert.equal(pushFrame(base, { level: 'not-a-level', label: 'X', route: 'explore' }).length, 1, 'invalid level -> no-op');
  assert.doesNotThrow(() => pushFrame(base, null));
  assert.doesNotThrow(() => pushFrame(base, undefined));
  assert.equal(pushFrame(base, null).length, 1);
});

test('drill-stack: pushFrame treats a non-array stack input as an empty starting stack', async () => {
  const { pushFrame } = await loadDrillStack();
  const next = pushFrame(null, { level: 'total', label: 'A', route: 'explore' });
  assert.equal(next.length, 1);
  const next2 = pushFrame(undefined, { level: 'total', label: 'A', route: 'explore' });
  assert.equal(next2.length, 1);
});

// ─── popFrame / truncateTo / clearStack / currentFrame ──────────────────────

test('drill-stack: popFrame removes the last frame, never mutates input, no-ops on empty', async () => {
  const { pushFrame, popFrame } = await loadDrillStack();
  let s = pushFrame([], { level: 'total', label: 'A', route: 'explore' });
  s = pushFrame(s, { level: 'entity', label: 'B', route: 'music' });
  const popped = popFrame(s);
  assert.equal(s.length, 2, 'input untouched');
  assert.equal(popped.length, 1);
  assert.equal(popped[0].label, 'A');

  const empty = popFrame([]);
  assert.equal(empty.length, 0);
  assert.doesNotThrow(() => popFrame(null));
  assert.doesNotThrow(() => popFrame(undefined));
});

test('drill-stack: truncateTo keeps frames 0..index inclusive, clicking an earlier chip drops everything after it', async () => {
  const { pushFrame, truncateTo } = await loadDrillStack();
  let s = pushFrame([], { level: 'total', label: 'Total', route: 'explore' });
  s = pushFrame(s, { level: 'platform', label: 'Spotify', route: 'music' });
  s = pushFrame(s, { level: 'entity', label: 'Glass', route: 'music' });
  assert.equal(s.length, 3);

  const truncated = truncateTo(s, 1); // click "Spotify" (index 1)
  assert.equal(truncated.length, 2);
  assert.equal(truncated[0].label, 'Total');
  assert.equal(truncated[1].label, 'Spotify');
  assert.equal(s.length, 3, 'input untouched');
});

test('drill-stack: truncateTo is a safe no-op on out-of-range index (never throws)', async () => {
  const { pushFrame, truncateTo } = await loadDrillStack();
  const s = pushFrame([], { level: 'total', label: 'A', route: 'explore' });
  assert.deepEqual(truncateTo(s, -1), s);
  assert.deepEqual(truncateTo(s, 5), s);
  assert.deepEqual(truncateTo(s, 1.5), s);
  assert.deepEqual(truncateTo(s, NaN), s);
  assert.doesNotThrow(() => truncateTo(null, 0));
});

test('drill-stack: clearStack returns a fresh empty array', async () => {
  const { clearStack } = await loadDrillStack();
  const s1 = clearStack();
  const s2 = clearStack();
  assert.deepEqual(s1, []);
  assert.notEqual(s1, s2, 'each call returns a distinct array instance');
});

test('drill-stack: currentFrame returns the deepest frame, or null when empty', async () => {
  const { pushFrame, currentFrame } = await loadDrillStack();
  assert.equal(currentFrame([]), null);
  assert.equal(currentFrame(null), null);
  let s = pushFrame([], { level: 'total', label: 'A', route: 'explore' });
  assert.equal(currentFrame(s).label, 'A');
  s = pushFrame(s, { level: 'entity', label: 'B', route: 'music' });
  assert.equal(currentFrame(s).label, 'B');
});

// ─── serializeStack / deserializeStack (URL-hash deep links) ────────────────

test('drill-stack: serializeStack returns empty string for an empty/invalid stack', async () => {
  const { serializeStack } = await loadDrillStack();
  assert.equal(serializeStack([]), '');
  assert.equal(serializeStack(null), '');
  assert.equal(serializeStack(undefined), '');
});

test('drill-stack: serializeStack is deterministic — identical stacks ALWAYS produce identical strings (§9 item 8)', async () => {
  const { pushFrame, serializeStack } = await loadDrillStack();
  let s1 = pushFrame([], { level: 'total', label: 'Reach', route: 'explore', seed: { a: 1, b: 2 } });
  s1 = pushFrame(s1, { level: 'platform', label: 'Spotify', route: 'music', section: 'catalog' });

  let s2 = pushFrame([], { level: 'total', label: 'Reach', route: 'explore', seed: { a: 1, b: 2 } });
  s2 = pushFrame(s2, { level: 'platform', label: 'Spotify', route: 'music', section: 'catalog' });

  const h1 = serializeStack(s1);
  const h2 = serializeStack(s2);
  assert.equal(h1, h2, 'two independently-built, logically-identical stacks must hash identically');

  // Repeated calls on the SAME stack are stable across N invocations (R5-style
  // determinism check, mirrors islands.test.js's own R5 assertion).
  for (let i = 0; i < 5; i += 1) {
    assert.equal(serializeStack(s1), h1);
  }
});

test('drill-stack: serializeStack output differs when the stack differs', async () => {
  const { pushFrame, serializeStack } = await loadDrillStack();
  const s1 = pushFrame([], { level: 'total', label: 'Reach', route: 'explore' });
  const s2 = pushFrame([], { level: 'total', label: 'Engagement', route: 'explore' });
  assert.notEqual(serializeStack(s1), serializeStack(s2));
});

test('drill-stack: serializeStack + deserializeStack round-trip is lossless', async () => {
  const { pushFrame, serializeStack, deserializeStack } = await loadDrillStack();
  let s = pushFrame([], {
    level: 'total', label: 'Reach', route: 'explore',
    seed: { exploreConfig: { seriesRefs: ['followers'], rangeDays: 90 }, exploreMode: 'overlay' },
  });
  s = pushFrame(s, {
    level: 'entity', label: 'Release', route: 'music', section: 'release',
    sectionKey: 'musicSection', bypassNavigate: true, seed: { currentReleaseId: 'rel-9' },
    anchorId: 'rel-9',
  });

  const encoded = serializeStack(s);
  assert.ok(encoded.length > 0);
  const decoded = deserializeStack(encoded);
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0].label, 'Reach');
  assert.equal(decoded[0].route, 'explore');
  assert.deepEqual(decoded[0].seed, { exploreConfig: { seriesRefs: ['followers'], rangeDays: 90 }, exploreMode: 'overlay' });
  assert.equal(decoded[1].label, 'Release');
  assert.equal(decoded[1].section, 'release');
  assert.equal(decoded[1].sectionKey, 'musicSection');
  assert.equal(decoded[1].bypassNavigate, true);
  assert.equal(decoded[1].anchorId, 'rel-9');
});

test('drill-stack: deserializeStack accepts an ALREADY-decoded plain-JSON string (the real _applyHashParams call path)', async () => {
  // app.js's _parseHashParams already runs decodeURIComponent on every query
  // param value once (same as platform/sort/etc) — so by the time
  // deserializeStack sees params.drill, it is PLAIN JSON, not still
  // URI-encoded. This must work WITHOUT a second decode corrupting it.
  const { pushFrame, deserializeStack } = await loadDrillStack();
  const s = pushFrame([], { level: 'total', label: 'Reach % complete', route: 'explore' });
  const plainJson = JSON.stringify(s.map((f) => ({
    level: f.level, label: f.label, route: f.route, section: f.section,
    sectionKey: f.sectionKey, bypassNavigate: f.bypassNavigate, seed: f.seed, anchorId: f.anchorId,
  })));
  const decoded = deserializeStack(plainJson);
  assert.equal(decoded.length, 1);
  // The '%' in the label must survive untouched — a double-decode would
  // corrupt or throw on an unpaired '%' sequence.
  assert.equal(decoded[0].label, 'Reach % complete');
});

test('drill-stack: deserializeStack also accepts a raw, still-encodeURIComponent-encoded string', async () => {
  const { pushFrame, serializeStack, deserializeStack } = await loadDrillStack();
  const s = pushFrame([], { level: 'total', label: 'A&B=C', route: 'explore' });
  const encoded = serializeStack(s); // still URI-encoded, as a caller reading location.hash directly would have
  const decoded = deserializeStack(encoded);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].label, 'A&B=C');
});

test('drill-stack: deserializeStack never throws on malformed/foreign input — degrades to empty stack', async () => {
  const { deserializeStack } = await loadDrillStack();
  assert.deepEqual(deserializeStack(null), []);
  assert.deepEqual(deserializeStack(undefined), []);
  assert.deepEqual(deserializeStack(''), []);
  assert.deepEqual(deserializeStack('not json at all {{{'), []);
  assert.deepEqual(deserializeStack('{"not":"an array"}'), []);
  assert.deepEqual(deserializeStack('null'), []);
  assert.deepEqual(deserializeStack('42'), []);
  assert.deepEqual(deserializeStack('%'), []); // an unpaired % would throw decodeURIComponent otherwise
});

test('drill-stack: deserializeStack re-validates each frame through pushFrame (malformed frames inside a valid array are dropped, not fabricated)', async () => {
  const { deserializeStack } = await loadDrillStack();
  const raw = JSON.stringify([
    { level: 'total', label: 'Good', route: 'explore' },
    { level: 'bogus-level', label: 'Bad', route: 'explore' },
    { label: 'MissingLevel', route: 'explore' },
  ]);
  const decoded = deserializeStack(raw);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].label, 'Good');
});
