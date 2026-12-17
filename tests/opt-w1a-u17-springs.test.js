'use strict';

// optimize-16 w1a · unit 1.7 (u17-motion) — DESIGN-1.6 §3.1 spring tokens and
// the four motion profiles, recomputed from the spec rather than copied.
//
//   1.9 Plan B F3 updated this file on purpose: the spring durations and
//   --spring are retired for five speeds; --spring-press is the one spring.
//   1  --spring-press is the spec's linear() curve, byte for byte.
//   2  the press curve is the conversion formula's d 0.30s / bounce .15
//      spring (mass 1, stiffness (2π/d)², damping (1−bounce)·4π/d, ~0.63%
//      overshoot); no --spring-*-dur token remains.
//   3  settings: Flowing ×1.2, Standard ×1, Calm ×0.8, Instant 0.001ms — for
//      each of the five speeds; no setting redefines the press curve.
//   4  the --ease-spring-press and --ease-press-up aliases are gone.
//   5  the sampled bounce-0 curve and materialize.js's analytic spring agree.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const BASE = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/00-base.css'), 'utf8');
const SKINS = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/00-skins.css'), 'utf8');

const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function rootDecls() {
  const css = strip(BASE);
  const start = css.indexOf(':root {');
  const end = css.indexOf('\n}', start);
  const out = new Map();
  for (const m of css.slice(start, end).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim());
  return out;
}

// Every block whose selector list names html[data-motion="<id>"], merged in
// source order (later wins, as in the cascade).
function profileDecls(id) {
  const css = strip(SKINS);
  const out = new Map();
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const sels = m[1].split(',').map((x) => x.trim());
    if (!sels.includes(`html[data-motion="${id}"]`)) continue;
    for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(d[1], d[2].trim());
  }
  return out;
}

const ms = (v) => {
  const m = /^([\d.]+)(ms|s)$/.exec(String(v).trim());
  if (!m) return null;
  return m[2] === 's' ? parseFloat(m[1]) * 1000 : parseFloat(m[1]);
};

// The spec's reference model (design/glass/springs.mjs), restated.
function springModel(d, bounce) {
  const w0 = (2 * Math.PI) / d;
  const z = 1 - bounce;
  const x = (t) => {
    if (z < 1) {
      const wd = w0 * Math.sqrt(1 - z * z);
      return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t));
    }
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  };
  let T = 0;
  for (let t = 0; t < 5 * d; t += 0.001) if (Math.abs(1 - x(t)) > 0.002) T = t;
  T = Math.ceil(T * 100) / 100;
  let peak = 0;
  for (let t = 0; t < T; t += 0.001) peak = Math.max(peak, x(t));
  return { stiffness: w0 * w0, damping: 2 * z * w0, cssMs: Math.round(T * 1000), overshootPct: (peak - 1) * 100, x, T };
}

const SPRINGS = {
  snappy: [0.25, 0, 340],
  smooth: [0.35, 0, 480],
  sheet: [0.45, 0, 610],
  glide: [0.55, 0, 750],
  press: [0.30, 0.15, 390],
};

const SPEC_SPRING = 'linear(0, 0.017 2.3%, 0.07 5%, 0.198 9.5%, 0.459 18%, 0.601 23.5%, 0.712 29%, 0.803 35%, 0.876 42%, 0.932 50.7%, 0.971 62.7%, 0.994 83%, 1)';
const SPEC_PRESS = 'linear(0, 0.015 2.3%, 0.066 5%, 0.178 9%, 0.517 19.5%, 0.666 25%, 0.777 30.3%, 0.863 35.8%, 0.928 42%, 0.974 49.8%, 1 60.5%, 1.005 84.8%, 1)';

// 1.9 Plan B F3 (docs/PLAN-1.9.md §5.4): five speeds, one spring. --spring
// and every --spring-*-dur are retired; --spring-press stays, byte for byte,
// for a toggle's thumb and a pressed control's return, over --dur-slow.
test('u17 · --spring-press is the DESIGN-1.6 §3.1 press curve; --spring is retired', () => {
  const root = rootDecls();
  assert.equal(root.get('--spring-press'), SPEC_PRESS);
  assert.equal(root.has('--spring'), false, '--spring is retired (1.9 F3)');
});

test('u17 · the press curve is the d 0.30s / bounce .15 spring; no spring duration token remains', () => {
  const root = rootDecls();
  const [d, bounce, specMs] = SPRINGS.press;
  const model = springModel(d, bounce);
  assert.equal(model.cssMs, specMs, `press: the model settles in ${specMs}ms (the curve's own shape)`);
  assert.ok(Math.abs(model.stiffness - (2 * Math.PI / d) ** 2) < 1e-9);
  assert.ok(Math.abs(model.damping - ((1 - bounce) * 4 * Math.PI) / d) < 1e-9);
  assert.ok(model.overshootPct > 0.5 && model.overshootPct < 0.75, `press overshoots ~0.63% (${model.overshootPct})`);
  const snappy = springModel(0.25, 0);
  assert.ok(snappy.overshootPct <= 0, 'a bounce-0 spring never overshoots');
  for (const name of Object.keys(SPRINGS)) {
    assert.equal(root.has(`--spring-${name}-dur`), false, `--spring-${name}-dur is retired (1.9 F3)`);
  }
  assert.equal(ms(root.get('--dur-slow')), 280, 'the press curve now runs over --dur-slow');
});

test('u17 · --spring samples the smooth spring (every stop within 0.005 of the model)', () => {
  const smooth = springModel(0.35, 0);
  const stops = [...SPEC_SPRING.matchAll(/([\d.]+) ([\d.]+)%/g)].map((m) => [parseFloat(m[1]), parseFloat(m[2]) / 100]);
  assert.ok(stops.length >= 10);
  for (const [v, t] of stops) {
    assert.ok(Math.abs(smooth.x(t * smooth.T) - v) < 0.005, `stop ${v} at ${t}`);
  }
});

test('u17 · materialize.js\'s analytic spring matches the sampled --spring within 0.02', async () => {
  const { springAt } = await import('../renderer/social/components/materialize.js');
  const stops = [...SPEC_SPRING.matchAll(/([\d.]+) ([\d.]+)%/g)].map((m) => [parseFloat(m[1]), parseFloat(m[2]) / 100]);
  for (const [v, t] of stops) {
    assert.ok(Math.abs(springAt(t) - v) < 0.02, `springAt(${t}) = ${springAt(t)} vs ${v}`);
  }
  assert.equal(springAt(0), 0);
  assert.equal(springAt(1), 1);
  for (let p = 0; p <= 1; p += 0.01) assert.ok(springAt(p) <= 1 + 1e-12, 'never overshoots');
});

const SCALES = { flowing: 1.2, standard: 1, calm: 0.8 };
const FIVE = { '--dur-micro': 90, '--dur-fast': 120, '--dur': 180, '--dur-slow': 280, '--dur-chart': 600 };

test('u17 · settings scale the five speeds: Flowing ×1.2, Standard ×1, Calm ×0.8, Instant 0.001ms', () => {
  for (const [profile, k] of Object.entries(SCALES)) {
    const decls = profileDecls(profile);
    for (const [name, baseMs] of Object.entries(FIVE)) {
      const got = ms(decls.get(name));
      assert.ok(got != null, `${profile} states ${name}`);
      assert.ok(Math.abs(got - baseMs * k) <= 0.5, `${profile} ${name} = ${got} (want ${baseMs * k})`);
    }
    for (const name of Object.keys(SPRINGS)) assert.equal(decls.has(`--spring-${name}-dur`), false, `${profile} states no spring duration`);
  }
  const instant = profileDecls('instant');
  for (const name of Object.keys(FIVE)) assert.equal(instant.get(name), '0.001ms', `Instant ${name} is 0.001ms`);
});

test('u17 · no setting redefines the press curve: every setting releases on --spring-press', () => {
  for (const p of ['calm', 'standard', 'flowing', 'instant', 'reduced']) {
    const d = profileDecls(p);
    assert.equal(d.has('--spring-press'), false, `${p} keeps the one press curve`);
    assert.equal(d.has('--ease-press-up'), false, `${p} has no press-curve alias`);
  }
  assert.equal(rootDecls().has('--ease-press-up'), false, 'the --ease-press-up alias is retired (1.9 F3)');
});

test('u17 · press timing follows the scale; depth is the §3.2 constant', () => {
  const root = rootDecls();
  // :root carries the Standard resolution (1.9 F3, D25).
  assert.equal(ms(root.get('--dur-micro')), 90, 'press down is --dur-micro');
  assert.equal(ms(root.get('--dur-slow')), 280, 'press return is --dur-slow');
  const std = profileDecls('standard');
  const flo = profileDecls('flowing');
  const calm = profileDecls('calm');
  assert.equal(ms(std.get('--dur-slow')), 280);
  assert.equal(ms(flo.get('--dur-slow')), 336);
  assert.equal(ms(calm.get('--dur-slow')), 224);
  assert.equal(ms(std.get('--dur-micro')), 90);
  assert.equal(ms(flo.get('--dur-micro')), 108);
  for (const d of [root, std, flo, calm]) {
    assert.equal(parseFloat(d.get('--scale-press')), 0.96);
    assert.equal(parseFloat(d.get('--scale-press-icon')), 0.92);
  }
  assert.equal(parseFloat(profileDecls('instant').get('--scale-press')), 1, 'Instant removes the compression');
});

test('u17 · menus open on --dur-fast (§5.4: popover and menu grow in 120ms)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/components/materialize.js'), 'utf8');
  assert.match(src, /snappy:\s*'--dur-fast'/, 'materialize.js opens a menu on --dur-fast');
  assert.equal(rootDecls().has('--dur-menu-open'), false, '--dur-menu-open is retired (1.9 F3)');
});

test('u17 · closes and the Reduce Motion fade ride --dur-fast', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/components/materialize.js'), 'utf8');
  assert.match(src, /o\.durVar \|\| '--dur-fast'/, 'a close defaults to --dur-fast');
  assert.match(src, /readDurMs\(surface, '--dur-fast'\)/, 'the Reduce Motion fade reads --dur-fast');
  assert.equal(ms(rootDecls().get('--dur-fast')), 120);
  for (const t of ['--dur-overlay-close', '--dur-rm-fade']) assert.equal(rootDecls().has(t), false, `${t} is retired`);
});

test('u17 · the --ease-spring-press alias is gone', () => {
  assert.equal(rootDecls().has('--ease-spring-press'), false);
  assert.doesNotMatch(strip(BASE), /--ease-spring-press/);
});

test('u17 · Reduce Motion removes the press compression in every profile', () => {
  const css = strip(SKINS);
  const m = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(m, '00-skins.css carries a reduced-motion block');
  assert.match(m[1], /html\[data-motion\]/, 'it matches every profile attribute');
  assert.match(m[1], /--scale-press:\s*1;/);
  assert.match(m[1], /--scale-press-icon:\s*1;/);
  // Later in the file than every profile block, so it wins at equal specificity.
  assert.ok(css.lastIndexOf('@media (prefers-reduced-motion: reduce)') > css.lastIndexOf('html[data-motion="instant"]'));
});
