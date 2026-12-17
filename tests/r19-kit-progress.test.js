'use strict';

// tests/r19-kit-progress.test.js — K9, the progress ring, the bar and the step
// tracker (1.9 Plan B, Task 16). components/kit/progress.js draws all three;
// styles/13-kit-progress.css styles them. The ring's arc is a dash on a
// circle that moves over --dur-chart; it turns only while the total is not
// stated, and that loop is the one `infinite` in the K9, K18 and K21 partials,
// stopped under Fades only, Instant and macOS Reduce Motion.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const css = (name) => fs.readFileSync(path.join(SOCIAL, 'styles', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

let mod;
test.before(async () => { mod = await import(url('components', 'kit', 'progress.js')); });

// Visible text: tags dropped, visually hidden text dropped, spaces folded.
const visible = (html) => html
  .replace(/<span class="kit-vh">[\s\S]*?<\/span>/g, '')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
const rootTag = (html) => html.slice(0, html.indexOf('>') + 1);

// Every innermost rule of a stylesheet as { selector, body, media }.
function rulesOf(text) {
  const out = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '{') { stack.push({ prelude: text.slice(start, i).trim(), at: i + 1 }); start = i + 1; }
    else if (text[i] === '}') {
      const open = stack.pop();
      if (!open) continue;
      const body = text.slice(open.at, i);
      if (!body.includes('{')) out.push({ selector: open.prelude, body, media: stack.map((s) => s.prelude).join(' ') });
      start = i + 1;
    }
  }
  return out;
}

// ── the three standard kit tests ────────────────────────────────────────────
test('progress: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('progress: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-progress.css'), []));
test('progress: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/progress.js'), []));

test('progress: the states are the brief\'s', () => {
  assert.deepEqual([...mod.STATES], ['ring-empty', 'ring-part', 'ring-full', 'ring-unknown-total', 'bar-empty', 'bar-part', 'bar-full', 'bar-unknown-total', 'steps-mixed']);
});

// ── the ring ────────────────────────────────────────────────────────────────
test('ring 12 of 19: a progressbar with its numbers and the text "12 / 19"', () => {
  const html = mod.progressRing({ value: 12, total: 19, label: 'This week’s capture' });
  const root = rootTag(html);
  assert.match(root, /role="progressbar"/);
  assert.match(root, /aria-valuemin="0"/);
  assert.match(root, /aria-valuenow="12"/);
  assert.match(root, /aria-valuemax="19"/);
  assert.match(root, /aria-label="This week’s capture"/);
  assert.equal(visible(html), '12 / 19');
  assert.doesNotMatch(html, /%/, 'no percentage');
  // The arc: 12 of 19 of a 100-long path.
  assert.match(html, /class="kit-ring__arc"[^>]*style="--ring-p: 63\.16"/);
});

test('ring with total null: an unknown arc, "total not stated", no valuenow, no valuemax, no percentage', () => {
  const html = mod.progressRing({ value: 7, total: null, label: 'Import' });
  const root = rootTag(html);
  assert.match(root, /role="progressbar"/);
  assert.doesNotMatch(root, /aria-valuemax/);
  assert.doesNotMatch(root, /aria-valuenow/);
  assert.doesNotMatch(html, /%/);
  assert.match(visible(html), /total not stated/);
  assert.match(html, /kit-ring__svg is-unknown/);
});

test('R116: a stated total of 0 is a total (ring and bar): "0 / 0", empty, no turning arc', () => {
  const parts = mod.progressParts({ value: 0, total: 0 });
  assert.equal(parts.known, true);
  assert.equal(parts.total, 0);
  assert.equal(parts.p, 0);
  const ring = mod.progressRing({ value: 0, total: 0 });
  assert.equal(visible(ring), '0 / 0');
  assert.match(ring, /kit-ring__svg is-empty/);
  assert.doesNotMatch(ring, /is-unknown|total not stated/);
  assert.match(rootTag(ring), /aria-valuenow="0" aria-valuemax="0"/);
  assert.match(rootTag(ring), /aria-valuetext="0 of 0"/);
  const bar = mod.progressBar({ value: 0, total: 0, label: 'Backup' });
  assert.match(visible(bar), /0 \/ 0/);
  assert.doesNotMatch(bar, /kit-bar--unknown|total not stated/);
  assert.match(bar, /--bar-f: 0"/);
  assert.match(rootTag(bar), /aria-valuemax="0"/);
});

test('R116: only a missing or non-numeric total is "not stated" (ring and bar)', () => {
  for (const total of [null, undefined, NaN, '', 'abc']) {
    assert.equal(mod.progressParts({ value: 7, total }).known, false, String(total));
    const ring = mod.progressRing({ value: 7, total, size: 40 });
    assert.match(ring, /is-unknown/, String(total));
    assert.doesNotMatch(rootTag(ring), /aria-valuemax/, String(total));
    const bar = mod.progressBar({ value: 7, total });
    assert.match(bar, /kit-bar--unknown/, String(total));
  }
});

test('4e: beside a small ring and on the bar it says "7 done, total not stated"; inside the 104 ring the 7 sits over "total not stated"', () => {
  for (const size of [18, 40]) assert.equal(visible(mod.progressRing({ value: 7, total: null, size })), '7 done, total not stated', String(size));
  assert.equal(visible(mod.progressBar({ value: 7, total: null, label: 'Import' })), 'Import7 done, total not stated');
  assert.equal(visible(mod.progressRing({ value: 7, total: null, size: 104 })), '7 total not stated');
});

test('ring: a value above its total clamps the arc and still prints the true numbers', () => {
  const html = mod.progressRing({ value: 21, total: 19 });
  assert.equal(visible(html), '21 / 19');
  assert.match(html, /style="--ring-p: 100"/);
  assert.match(rootTag(html), /aria-valuenow="19"/);
  assert.match(rootTag(html), /aria-valuetext="21 of 19"/);
});

test('ring: zero is drawn empty, not missing; a missing value is the gap mark', () => {
  assert.match(mod.progressRing({ value: 0, total: 19 }), /kit-ring__svg is-empty/);
  assert.equal(visible(mod.progressRing({ value: 0, total: 19 })), '0 / 19');
  const gap = mod.progressRing({ value: null, total: 19 });
  assert.match(gap, /class="kit-gap"/);
  assert.doesNotMatch(rootTag(gap), /aria-valuenow/);
});

test('ring: sizes come from a short list; anything else throws', () => {
  assert.deepEqual([...mod.RING_SIZES], [18, 40, 104]);
  for (const size of mod.RING_SIZES) assert.match(mod.progressRing({ value: 1, total: 2, size }), new RegExp(`kit-ring--${size}`));
  assert.throws(() => mod.progressRing({ value: 1, total: 2, size: 50 }), /size/);
  // The big ring holds its numbers; the small ones print them beside the ring.
  assert.match(mod.progressRing({ value: 1, total: 2, size: 104 }), /kit-ring--in/);
  assert.doesNotMatch(mod.progressRing({ value: 1, total: 2, size: 40 }), /kit-ring--in/);
});

test('ring: the label is escaped', () => {
  const html = mod.progressRing({ value: 1, total: 2, label: '<b>x</b>' });
  assert.ok(!html.includes('<b>x</b>'));
  assert.ok(html.includes('&lt;b&gt;'));
});

test('progressArc: the bare arc for a capsule, hidden from assistive tech, on the 16 grid', () => {
  const html = mod.progressArc({ value: 3, total: 19 });
  assert.match(html, /^<svg class="kit-ring__svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">/);
  assert.match(html, /--ring-p: 15\.79/);
  assert.match(mod.progressArc(null), /is-unknown/);
  assert.match(mod.progressArc({ value: 3, total: null }), /is-unknown/);
});

// ── the bar ─────────────────────────────────────────────────────────────────
test('bar: a progressbar whose fill is a scaleX, with the next step under it', () => {
  const html = mod.progressBar({ value: 3, total: 4, label: 'Backup', next: 'Next: copying covers' });
  const root = rootTag(html);
  assert.match(root, /role="progressbar"/);
  assert.match(root, /aria-valuenow="3"/);
  assert.match(root, /aria-valuemax="4"/);
  assert.match(html, /class="kit-bar__fill" style="--bar-f: 0\.75"/);
  assert.match(html, /<p class="kit-bar__next">Next: copying covers<\/p>/);
  // The partial moves the fill by transform and never animates width.
  const bar = css('13-kit-progress.css');
  const fill = rulesOf(bar).find((r) => r.selector === '.kit-bar__fill');
  assert.ok(fill, 'the fill rule exists');
  assert.match(fill.body, /transform:\s*scaleX\(var\(--bar-f/);
  assert.match(fill.body, /transition:\s*transform var\(--dur-chart\)/);
  assert.doesNotMatch(bar, /transition:[^;]*\bwidth\b/);
});

test('bar: with total null, no valuemax and the words "total not stated"', () => {
  const html = mod.progressBar({ value: 3, total: null, label: 'Import' });
  assert.doesNotMatch(rootTag(html), /aria-valuemax|aria-valuenow/);
  assert.match(visible(html), /total not stated/);
  assert.doesNotMatch(html, /%/);
});

// ── the step tracker ────────────────────────────────────────────────────────
test('steps: an ordered list; each state has its own shape; the current step is aria-current', () => {
  const html = mod.stepTracker({
    steps: [{ label: 'Spotify', state: 'done' }, { label: 'TikTok', state: 'skipped' }, { label: 'Apple Music', state: 'now' }, { label: 'YouTube', state: 'todo' }],
    current: 2,
  });
  assert.match(html, /^<ol class="kit-steps"/);
  const items = [...html.matchAll(/<li class="kit-step kit-step--(\w+)"([^>]*)>([\s\S]*?)<\/li>/g)];
  assert.deepEqual(items.map((m) => m[1]), ['done', 'skipped', 'now', 'todo']);
  assert.match(items[0][3], /<svg/, 'done is a tick');
  assert.match(items[1][3], /kit-step__dash/, 'skipped is a dash');
  assert.match(items[2][3], /kit-step__dot--now/, 'now is a filled dot with its ring');
  assert.match(items[3][3], /kit-step__dot--todo/, 'todo is a hollow dot');
  assert.deepEqual(items.map((m) => /aria-current="step"/.test(m[2])), [false, false, true, false]);
  assert.match(items[1][3], /<span class="kit-vh">, skipped<\/span>/);
});

test('steps: an unknown state throws; with no current, the "now" step is current', () => {
  assert.throws(() => mod.stepTracker({ steps: [{ label: 'x', state: 'maybe' }] }), /state/);
  const html = mod.stepTracker({ steps: [{ label: 'a', state: 'done' }, { label: 'b', state: 'now' }] });
  assert.match(html, /kit-step--now" aria-current="step"/);
});

// ── the one loop ────────────────────────────────────────────────────────────
test('the unknown-total arc is the one infinite loop in K9, K18 and K21, and it stops on Fades only, Instant and Reduce Motion', () => {
  const loops = [];
  for (const f of ['13-kit-progress.css', '13-kit-capsule.css', '13-kit-sync-dot.css']) {
    for (const r of rulesOf(css(f))) if (/infinite/.test(r.body)) loops.push(`${f}|${r.selector}`);
  }
  assert.deepEqual(loops, ['13-kit-progress.css|.kit-ring__svg.is-unknown .kit-ring__arc']);
  const shell = rulesOf(css('25-shell-motion.css'));
  const stops = (pred) => shell.some((r) => pred(r) && /\.kit-ring__svg\.is-unknown \.kit-ring__arc/.test(r.selector) && /animation:\s*none !important/.test(r.body));
  assert.ok(stops((r) => /prefers-reduced-motion:\s*reduce/.test(r.media)), 'stopped under Reduce Motion');
  assert.ok(stops((r) => !r.media && /html\[data-motion="reduced"\]/.test(r.selector)), 'stopped on Fades only');
  assert.ok(stops((r) => !r.media && /html\[data-motion="instant"\]/.test(r.selector)), 'stopped on Instant');
});

test('the arc moves over --dur-chart on a token curve', () => {
  const arc = rulesOf(css('13-kit-progress.css')).find((r) => r.selector === '.kit-ring__arc');
  assert.ok(arc);
  assert.match(arc.body, /stroke-dashoffset:\s*calc\(100 - var\(--ring-p/);
  assert.match(arc.body, /transition:\s*stroke-dashoffset var\(--dur-chart\) var\(--ease-standard\)/);
});

test('progress: the specimens draw what their labels say', () => {
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  assert.match(by['ring-empty'], /is-empty/);
  assert.match(by['ring-full'], /--ring-p: 100"/);
  assert.match(by['ring-unknown-total'], /total not stated/);
  assert.match(by['bar-full'], /--bar-f: 1"/);
  assert.match(by['bar-empty'], /^<div class="kit-bar" role="progressbar"[^>]*aria-valuenow="0"/);
  assert.match(by['bar-empty'], /--bar-f: 0"/);
  assert.match(by['bar-unknown-total'], /^<div class="kit-bar kit-bar--unknown"/);
  assert.match(by['bar-unknown-total'], /total not stated/);
  assert.doesNotMatch(by['bar-unknown-total'], /aria-valuenow/);
  assert.match(by['steps-mixed'], /kit-step--skipped/);
});
