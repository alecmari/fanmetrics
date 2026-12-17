'use strict';
// numbers-17: every class the cumulative-streams partials emit must have a rule
// in the built bundle, and the bundle must be fresh.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
const bundle = stripComments(fs.readFileSync(path.join(ROOT, 'renderer/social/styles.css'), 'utf8'));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const MUST = [
  'rp-combined', 'rp-combined__gain', 'rp-combined__life', 'rp-combined-label', 'rp-combined-n', 'rp-combined-sub',
  // 1.9 Plan D Releases, Task 8: the breakdown and tracks are kit tables now;
  // their own classes are the Read column and the gain card's fact line.
  'rp-alltime', 'rp-lanes', 'rp-lane--excluded', 'rp-read', 'rp-read-day', 'rp-fact-line',
  'ck--weekly', 'ck-wk__lab--cur', 'ck-wk__lab--usual', 'ck-wk__head',
  'gx-gain', 'gx-chip', 'gx-tot', 'gx-tot-n',
];

// Static class tokens from class="..." attributes, including attributes that
// contain ${...} interpolations: the interpolation is cut out and any token it
// touches (e.g. "rp-lane--${status}") is dropped, the rest are kept.
function staticClassTokens(src, re) {
  const out = new Set();
  for (const m of src.matchAll(/class="([^"]*)"/g)) {
    const raw = m[1].replace(/\$\{[^}]*\}/g, '\u0000');
    for (const t of raw.split(/\s+/)) if (!t.includes('\u0000') && re.test(t)) out.add(t);
  }
  return out;
}

function hasRule(cls) {
  const esc = cls.replace(/[-_]/g, (m) => '\\' + m);
  return new RegExp('\\.' + cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])').test(bundle) || new RegExp('\\.' + esc + '(?![\\w-])').test(bundle);
}

test('bundle has rules for the new cumulative-streams classes', () => {
  for (const c of MUST) {
    if (c === 'ck--weekly') continue; // modifier hook only; styled via descendant selectors
    assert.ok(hasRule(c), 'missing rule for .' + c);
  }
  assert.match(bundle, /\.ck--weekly svg/);
});

test('breakdown placement: combined hero is larger than lifetime figure', () => {
  const gain = /\.rp-combined__gain \.rp-combined-n \{[^}]*font-size: (\d+)px/.exec(bundle);
  const life = /\.rp-combined__life \.rp-combined-n \{[^}]*font-size: (\d+)px/.exec(bundle);
  assert.ok(gain && life);
  assert.ok(Number(gain[1]) > Number(life[1]));
});

test('current-week label has a halo and the weekly svg is not clipped', () => {
  assert.match(bundle, /\.ck-wk__lab--cur[^{]*\{[^}]*paint-order: stroke fill/);
  // critic repro: the halo is the card plane, not the page base (dark-mode plate)
  const halo = /\.ck-wk__lab--cur[^{]*\{[^}]*stroke: ([^;]+);/.exec(bundle);
  assert.ok(halo && /--plane-content/.test(halo[1]) && !/--sf-base/.test(halo[1]), 'halo token: ' + (halo && halo[1]));
  assert.match(bundle, /\.ck--weekly svg \{ overflow: visible; \}/);
});

test('every rp-* class in the release page markup has a rule in the bundle', () => {
  const src = read('renderer/social/screens/music/release/page.js');
  const classes = new Set();
  for (const c of staticClassTokens(src, /^rp-[a-z0-9_-]+$/i)) classes.add(c);
  assert.ok(classes.size > 20);
  // classes that are state hooks styled only through attribute/ancestor selectors
  const missing = [...classes].filter((c) => !hasRule(c));
  assert.deepEqual(missing, [], 'classes without a rule: ' + missing.join(', '));
});

test('every ck-wk__ / ck--weekly class the kernel emits has a rule or is a documented svg hook', () => {
  const src = read('renderer/social/components/chart-kernel.js');
  const classes = new Set();
  for (const m of src.matchAll(/class="([^"$]*(?:ck-wk__|ck--weekly)[^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (/^(ck-wk__[a-z-]+|ck--weekly)$/.test(c)) classes.add(c);
  assert.ok(classes.size >= 5);
  const hooks = new Set(['ck--weekly', 'ck-wk__band', 'ck-wk__usual', 'ck-wk__switch', 'ck-wk__bar', 'ck-wk__bar--flat', 'ck-wk__break', 'ck-wk__gap', 'ck-wk__lab', 'ck-wk__lab--break']);
  const missing = [...classes].filter((c) => !hooks.has(c) && !hasRule(c));
  assert.deepEqual(missing, []);
});

test('guard ignores comments: a class that only appears in a comment has no rule', () => {
  const fake = stripComments('/* .rp-fake { } */ .rp-real { color: red; }');
  assert.ok(!/\.rp-fake/.test(fake));
  assert.ok(/\.rp-real/.test(fake));
  assert.ok(!/\/\*/.test(bundle), 'bundle comments were stripped');
});

test('interpolated class attributes still yield their static tokens', () => {
  const t = staticClassTokens('<tr class="rp-lane rp-lane--${s} rp-a${x}" class="rp-b ${y ? \'rp-c\' : \'\'}">', /^rp-/);
  assert.deepEqual([...t].sort(), ['rp-b', 'rp-lane']);
});

test('combined hero colour follows the figure: em-dash neutral, gain green, down red', () => {
  assert.doesNotMatch(bundle, /\.rp-combined__gain \.rp-combined-n \{[^}]*color:/);
  assert.match(bundle, /\.rp-combined__gain \.rp-combined-n\[data-testid\] \{ color: var\(--good-ink\)/);
  assert.match(bundle, /\.rp-combined-n\[data-dir="down"\] \{ color: var\(--bad-ink\)/);
});

test('narrow per-service table scrolls inside its own region (the kit table)', () => {
  // 1.9 Plan D Releases, Task 8: the per-service rows are a K12 kit table, whose
  // region scrolls sideways itself; the old .rp-breakdown block is gone.
  assert.match(bundle, /\.kit-table \{[^}]*overflow/);
});

test('weekly bars: current-week label starts past the last bar and inside the svg', async () => {
  const K = await import('file://' + path.join(ROOT, 'renderer/social/components/chart-kernel.js'));
  const pts = []; let v = 1000; const d0 = Date.UTC(2026, 5, 1);
  for (let i = 0; i <= 112; i += 7) { v += i === 112 ? 8851 : 20; pts.push({ date: new Date(d0 + i * 864e5).toISOString().slice(0, 10), value: v, source: null }); }
  const model = K.weeklyChange(pts, { platform: 'instagram', noun: 'followers', window: { from: '2026-06-01', to: pts[pts.length - 1].date } });
  for (const W of [760, 420]) {
    const html = K.renderWeeklyBars(model, { width: W });
    const lab = /<text class="ck-wk__lab ck-wk__lab--cur" x="([\d.]+)"/.exec(html);
    assert.ok(lab, 'gutter label drawn at width ' + W);
    const x = Number(lab[1]);
    const bars = [...html.matchAll(/<rect class="ck-wk__bar[^"]*" x="([\d.]+)" y="[\d.-]+" width="([\d.]+)"/g)].map((m) => Number(m[1]) + Number(m[2]));
    assert.ok(bars.length > 0, 'bars found');
    assert.ok(x > Math.max(...bars), `label x ${x} is past last bar edge ${Math.max(...bars)} at W=${W}`);
    assert.ok(x < W, 'label starts inside the svg');
  }
});
