'use strict';

// release-18 · r18-motion — renderer/social/lib/physics.js, the shared drag
// physics (fluid-feel field guide, "Springs" and "Gestures"). Pure math plus
// the profile / Reduce Motion branches of the release driver.

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

let P;
before(async () => {
  P = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'lib', 'physics.js'));
});

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ''} expected ${b}±${eps}, got ${a}`);

// ── rubber band ─────────────────────────────────────────────────────────────

test('rubberBand: zero at zero, odd in x, ≈ c·x for small x, never reaches d', () => {
  assert.equal(P.rubberBand(0, 800), 0);
  near(P.rubberBand(1, 800), 0.55, 0.001, 'small x');
  assert.equal(P.rubberBand(-120, 800), -P.rubberBand(120, 800));
  // the closed form: x·d·c / (d + c·x)
  near(P.rubberBand(400, 800), (400 * 800 * 0.55) / (800 + 0.55 * 400), 1e-9);
  assert.ok(P.rubberBand(1e9, 800) < 800);
  assert.ok(P.rubberBand(200, 800) < 200 * 0.55, 'resistance grows with distance');
  // monotone
  assert.ok(P.rubberBand(300, 800) > P.rubberBand(200, 800));
});

test('rubberBand: custom c and degenerate inputs', () => {
  near(P.rubberBand(1, 1000, 1), 1, 0.002);
  assert.equal(P.rubberBand(50, 0), 0);
  assert.equal(P.rubberBand(NaN, 800), 0);
});

test('rubberBandClamp: 1:1 inside, stretched past either end', () => {
  assert.equal(P.rubberBandClamp(50, 0, 100, 800), 50);
  near(P.rubberBandClamp(140, 0, 100, 800), 100 + P.rubberBand(40, 800), 1e-9);
  near(P.rubberBandClamp(-40, 0, 100, 800), -P.rubberBand(40, 800), 1e-9);
  // inverted range collapses to min
  near(P.rubberBandClamp(10, 50, 20, 800), 50 + P.rubberBand(-40, 800), 1e-9);
});

// ── projection ──────────────────────────────────────────────────────────────

test('project: (v/1000)·r/(1−r) — 1000 px/s travels 499 px normal, 99 px paging', () => {
  near(P.project(1000), 499, 1e-6);
  near(P.project(1000, P.DECEL_FAST), 99, 1e-6);
  near(P.project(-500), -249.5, 1e-6);
  assert.equal(P.project(0), 0);
  assert.equal(P.project(1000, 1), 0, 'r must be in (0,1)');
});

// ── Apple's spring mapping ─────────────────────────────────────────────────

test('appleSpring(0.5, 0.3) matches Apple: stiffness 157.9, damping 17.6, mass 1', () => {
  const s = P.appleSpring(0.5, 0.3);
  near(s.stiffness, 157.9, 0.05);
  near(s.damping, 17.6, 0.05);
  assert.equal(s.mass, 1);
});

test('appleSpring: bounce 0 is critically damped; negative bounce is overdamped', () => {
  const crit = P.appleSpring(0.5, 0);
  near(crit.damping, 2 * Math.sqrt(crit.stiffness * crit.mass), 1e-9, 'ratio 1');
  const over = P.appleSpring(0.5, -0.5);
  near(over.damping / (2 * Math.sqrt(over.stiffness)), 2, 1e-9, 'ratio 1/(1+b)');
  assert.ok(over.damping > 0);
  // clamped bounce stays finite and positive
  assert.ok(P.appleSpring(0.5, 5).damping > 0);
  assert.ok(Number.isFinite(P.appleSpring(0.5, -5).damping));
});

// ── stepping ────────────────────────────────────────────────────────────────

function run(spring, from, to, v0, hz, seconds) {
  let st = { x: from, v: v0 };
  const dt = 1 / hz;
  const n = Math.round(seconds * hz);
  for (let i = 0; i < n; i += 1) st = P.stepSpring(st, to, spring, dt);
  return st;
}

test('stepSpring: converges to the target and is pure', () => {
  const s = P.appleSpring(0.4, 0);
  const st0 = { x: 0, v: 0 };
  const st1 = P.stepSpring(st0, 100, s, 1 / 60);
  assert.deepEqual(st0, { x: 0, v: 0 }, 'input untouched');
  assert.ok(st1.x > 0 && st1.v > 0);
  const end = run(s, 0, 100, 0, 60, 2);
  assert.ok(P.springSettled(end, 100), `settled: ${JSON.stringify(end)}`);
});

test('stepSpring: 60 Hz, 120 Hz and ragged frames trace the same path (rAF-timestamp safe)', () => {
  const s = P.appleSpring(0.38, 0.12);
  const a = run(s, 0, 300, 1500, 60, 0.25);
  const b = run(s, 0, 300, 1500, 120, 0.25);
  near(a.x, b.x, 0.5, 'position');
  near(a.v, b.v, 5, 'velocity');
  // ragged: alternate 4ms / 29ms gaps over the same 0.25s
  let st = { x: 0, v: 1500 };
  let t = 0;
  let i = 0;
  while (t < 0.25 - 1e-9) {
    const dt = Math.min(i++ % 2 ? 0.029 : 0.004, 0.25 - t);
    st = P.stepSpring(st, 300, s, dt);
    t += dt;
  }
  near(st.x, b.x, 0.5, 'ragged position');
});

test('stepSpring: a release velocity carries through — a critically damped spring still overshoots when flung past', () => {
  const s = P.appleSpring(0.5, 0);
  // at the target, flung away at 2000 px/s: it travels out, then returns
  let st = { x: 0, v: 2000 };
  let peak = 0;
  for (let i = 0; i < 240; i += 1) { st = P.stepSpring(st, 0, s, 1 / 120); peak = Math.max(peak, st.x); }
  assert.ok(peak > 20, `the finger's momentum moved it (${peak})`);
  assert.ok(P.springSettled(st, 0));
});

test('stepSpring: a long frame gap is capped, not teleported through', () => {
  const s = P.appleSpring(0.5, 0);
  const big = P.stepSpring({ x: 0, v: 0 }, 100, s, 5);
  assert.ok(big.x < 100 && big.x > 0, `one capped step only (${big.x})`);
});

// ── snapping and release decisions ─────────────────────────────────────────

test('snapTarget: nearest target to the PROJECTED position', () => {
  const ts = [0, 300, 600];
  assert.equal(P.snapTarget(100, 0, ts), 0, 'at rest: nearest to where it is');
  assert.equal(P.snapTarget(100, 1000, ts), 600, 'a flick carries it two detents');
  assert.equal(P.snapTarget(100, 1000, ts, P.DECEL_FAST), 300, 'paging rate travels less');
  assert.equal(P.snapTarget(100, 0, []), null);
});

test('decideRelease: dismiss by projection, else snap to a detent', () => {
  const o = { detents: [0, 400], dismissAt: 700 };
  assert.equal(P.decideRelease(200, 0, o).action, 'snap');
  assert.equal(P.decideRelease(200, 0, o).target, 0);
  const flick = P.decideRelease(300, 1200, o);
  assert.equal(flick.action, 'dismiss', 'a flick from above the threshold dismisses');
  const pulledBack = P.decideRelease(720, -800, o);
  assert.equal(pulledBack.action, 'snap', 'past the line but moving back: it stays');
  assert.equal(pulledBack.target, 400, 'projected to 321: the nearer detent');
});

// ── hysteresis and velocity ────────────────────────────────────────────────

test('pastSlop: a drag needs MORE than 10px of travel (euclidean)', () => {
  assert.equal(P.DRAG_SLOP_PX, 10);
  assert.equal(P.pastSlop(6, 6), false, '8.49px');
  assert.equal(P.pastSlop(10, 0), false, 'exactly 10 is not past');
  assert.equal(P.pastSlop(8, 7), true, '10.6px');
  assert.equal(P.pastSlop(0, -11), true);
});

test('velocity tracker: px/s over the last ~80ms only', () => {
  const tr = P.createVelocityTracker();
  // slow for a while, then fast for the last 80ms
  for (let t = 0; t <= 200; t += 8) tr.add(t * 0.1, 0, t);
  let x = 20;
  for (let t = 208; t <= 288; t += 8) { x += 16; tr.add(x, 0, t); }
  const v = tr.velocity(288);
  near(v.x, 2000, 1, 'fast tail, not the slow history');
  assert.equal(v.y, 0);
});

test('velocity tracker: a pause before release reads as zero (a stop is not a flick)', () => {
  const tr = P.createVelocityTracker();
  for (let t = 0; t <= 80; t += 8) tr.add(t * 3, 0, t);
  assert.ok(tr.velocity(80).x > 2000);
  assert.deepEqual(tr.velocity(300), { x: 0, y: 0 });
});

test('velocity tracker: expands getCoalescedEvents and ignores out-of-order samples', () => {
  const tr = P.createVelocityTracker();
  tr.addEvent({ clientX: 0, clientY: 0, timeStamp: 0 });
  tr.addEvent({
    clientX: 40, clientY: 20, timeStamp: 40,
    getCoalescedEvents: () => [
      { clientX: 10, clientY: 5, timeStamp: 10 },
      { clientX: 20, clientY: 10, timeStamp: 20 },
      { clientX: 30, clientY: 15, timeStamp: 30 },
      { clientX: 40, clientY: 20, timeStamp: 40 },
    ],
  });
  assert.equal(tr.size, 5);
  tr.add(999, 999, 5); // older than the last sample
  assert.equal(tr.size, 5);
  const v = tr.velocity(40);
  near(v.x, 1000, 1e-6);
  near(v.y, 500, 1e-6);
  tr.reset();
  assert.deepEqual(tr.velocity(40), { x: 0, y: 0 });
});

// ── profile / Reduce Motion branches ───────────────────────────────────────

function env({ reduce = false, motion = null, raf = null } = {}) {
  const root = { getAttribute: (n) => (n === 'data-motion' ? motion : null) };
  const window = {
    matchMedia: (q) => ({ matches: reduce && /prefers-reduced-motion/.test(q) }),
  };
  if (raf) {
    window.requestAnimationFrame = raf.request;
    window.cancelAnimationFrame = raf.cancel;
  }
  return { window, document: { documentElement: root } };
}

function fakeRaf() {
  let q = [];
  let id = 0;
  return {
    request(cb) { id += 1; q.push({ id, cb }); return id; },
    cancel(h) { q = q.filter((e) => e.id !== h); },
    flush(ts) { const cur = q; q = []; cur.forEach((e) => e.cb(ts)); },
    get pending() { return q.length; },
  };
}

test('physicsMode: Reduce Motion, Instant and Reduced snap; Calm/Flowing pass through; default Standard', () => {
  assert.equal(P.physicsMode(env({ reduce: true, motion: 'flowing' })), 'snap', 'media query wins');
  assert.equal(P.physicsMode(env({ motion: 'instant' })), 'snap');
  assert.equal(P.physicsMode(env({ motion: 'reduced' })), 'snap');
  assert.equal(P.physicsMode(env({ motion: 'calm' })), 'calm');
  assert.equal(P.physicsMode(env({ motion: 'flowing' })), 'flowing');
  assert.equal(P.physicsMode(env({ motion: 'standard' })), 'standard');
  assert.equal(P.physicsMode(env({})), 'standard');
});

test('releaseSpring: none under snap; Calm never bounces; Standard settles with a small bounce', () => {
  assert.equal(P.releaseSpring('snap'), null);
  const calm = P.releaseSpring('calm');
  near(calm.damping / (2 * Math.sqrt(calm.stiffness)), 1, 1e-9, 'calm is critically damped');
  const std = P.releaseSpring('standard');
  const ratio = std.damping / (2 * Math.sqrt(std.stiffness));
  assert.ok(ratio < 1 && ratio >= 0.8, `standard ratio ${ratio}`);
});

for (const [label, e] of [
  ['prefers-reduced-motion', { reduce: true }],
  ['the Instant profile', { motion: 'instant' }],
  ['the Reduced profile', { motion: 'reduced' }],
]) {
  test(`settleRelease under ${label}: lands synchronously, one frame at the target, no rAF`, () => {
    const raf = fakeRaf();
    const frames = [];
    let done = 0;
    const r = P.settleRelease({
      from: [0, 0], to: [120, 40], velocity: [3000, -900],
      onFrame: (p) => frames.push(p), onDone: () => { done += 1; },
      env: env({ ...e, raf }),
    });
    assert.equal(r.mode, 'snap');
    assert.deepEqual(frames, [[120, 40]]);
    assert.equal(done, 1);
    assert.equal(raf.pending, 0, 'no physics scheduled');
  });
}

test('settleRelease (standard): springs on rAF timestamps from the release velocity, lands exactly, once', () => {
  const raf = fakeRaf();
  const frames = [];
  let done = 0;
  const r = P.settleRelease({
    from: [0, 0], to: [100, 0], velocity: [-2000, 0],
    onFrame: (p) => frames.push(p), onDone: () => { done += 1; },
    env: env({ motion: 'standard', raf }),
  });
  assert.equal(r.mode, 'spring');
  assert.equal(r.profile, 'standard');
  assert.equal(done, 0, 'not synchronous');
  let ts = 1000;
  raf.flush(ts); // first frame records the clock, no step
  for (let i = 0; i < 400 && raf.pending; i += 1) { ts += 1000 / 120; raf.flush(ts); }
  assert.equal(done, 1);
  assert.deepEqual(frames[frames.length - 1], [100, 0], 'final frame is exactly the target');
  assert.ok(frames.slice(1, 4).some((p) => p[0] < 0), 'the handed-off velocity moved it away first');
});

test('animateSpring: finish() lands immediately; cancel() stops without onDone', () => {
  const raf = fakeRaf();
  const frames = [];
  let done = 0;
  const ctl = P.animateSpring({
    from: [0], to: [50], velocity: [0], spring: P.appleSpring(0.5, 0),
    onFrame: (p) => frames.push(p), onDone: () => { done += 1; }, env: env({ raf }),
  });
  raf.flush(0);
  raf.flush(16);
  ctl.finish();
  ctl.finish();
  assert.equal(done, 1);
  assert.deepEqual(frames[frames.length - 1], [50]);
  assert.equal(raf.pending, 0);

  let done2 = 0;
  const ctl2 = P.animateSpring({
    from: [0], to: [50], velocity: [0], spring: P.appleSpring(0.5, 0),
    onDone: () => { done2 += 1; }, env: env({ raf }),
  });
  ctl2.cancel();
  raf.flush(100);
  assert.equal(done2, 0);
});

test('animateSpring: calm spring with no velocity never overshoots the target', () => {
  const raf = fakeRaf();
  const xs = [];
  P.animateSpring({
    from: [0], to: [200], velocity: [0], spring: P.releaseSpring('calm'),
    onFrame: (p) => xs.push(p[0]), env: env({ raf }),
  });
  let ts = 0;
  for (let i = 0; i < 600 && raf.pending; i += 1) { raf.flush(ts); ts += 1000 / 60; }
  assert.ok(Math.max(...xs) <= 200 + 1e-9);
  assert.equal(xs[xs.length - 1], 200);
});
