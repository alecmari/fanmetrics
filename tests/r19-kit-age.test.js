'use strict';

// tests/r19-kit-age.test.js — K14, the age meter and the data-through chip
// (1.9 Plan B, Task 14). The meter is three segments: the number lit tells the
// state (three current, two due, one late, none never; hatched when the
// source is not connected), and colour only supports it. ageChip() in
// components/figure-kit.js draws the meter, except its deadline form.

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
let ageMeter;
let ageState;
let dataThroughChip;
test.before(async () => {
  mod = await import(url('components', 'kit', 'age.js'));
  ({ ageMeter, ageState, dataThroughChip } = mod);
});

const litSegments = (state) => (ageMeter({ state }).match(/class="kit-age__seg is-lit"/g) || []).length;
const NOW = { now: '2026-11-12T12:00:00Z' };

// ── the three standard kit tests ────────────────────────────────────────────
test('age: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('age: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-age.css'), []));
test('age: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/age.js'), []));

// ── the brief's own ─────────────────────────────────────────────────────────
test('the age meter is told by shape: each state lights a different number of segments', () => {
  assert.deepEqual(['current', 'due', 'late', 'never'].map(litSegments), [3, 2, 1, 0]);
  assert.match(ageMeter({ state: 'unreadable' }), /kit-age--hatched/);
});
test('the meter never reuses a source glyph class', () => assert.doesNotMatch(ageMeter({ state: 'due' }), /source-glyph|pp-glyph/));

// ── ageState ────────────────────────────────────────────────────────────────
test('ageState: inclusive thresholds, never before current, unreadable first', () => {
  const t = { freshDays: 7, staleDays: 14 };
  assert.equal(ageState(0, t), 'current');
  assert.equal(ageState(7, t), 'current');
  assert.equal(ageState(8, t), 'due');
  assert.equal(ageState(14, t), 'due');
  assert.equal(ageState(15, t), 'late');
  assert.equal(ageState(null, t), 'never');
  assert.equal(ageState(undefined, t), 'never');
  assert.equal(ageState(3, { ...t, connected: false }), 'unreadable');
  assert.equal(ageState(null, { ...t, connected: false }), 'unreadable');
  assert.equal(ageState(3, { ...t, connected: true }), 'current');
  assert.equal(ageState('abc', t), 'never', 'an unreadable count is not a reading');
  assert.equal(ageState(10), 'due', 'defaults: the mockup legend, 7 and 14 days');
  assert.equal(ageState(15), 'late');
});

// ── the meter ───────────────────────────────────────────────────────────────
test('AGE_LABELS and STATES', () => {
  assert.deepEqual({ ...mod.AGE_LABELS }, { current: 'Current', due: 'Due', late: 'Late', never: 'Never captured', unreadable: 'Not connected' });
  assert.ok(Object.isFrozen(mod.AGE_LABELS));
  assert.deepEqual([...mod.AGE_STATES], ['current', 'due', 'late', 'never', 'unreadable']);
  assert.deepEqual([...mod.STATES], ['current', 'due', 'late', 'never', 'unreadable', 'chip-hover', 'chip-pressed', 'chip-focus']);
  assert.ok(Object.isFrozen(mod.STATES));
  for (const s of mod.SPECIMENS) assert.match(s.label, /^[A-Z][^A-Z]*$/, `${s.state}: sentence case`);
});

test('the meter is one image named by its label; three segments; the label beside it', () => {
  const html = ageMeter({ state: 'due' });
  assert.match(html, /^<span class="kit-age kit-age--due" role="img" aria-label="Due" data-age="due">/);
  assert.equal((html.match(/class="kit-age__seg/g) || []).length, 3);
  assert.match(html, /<span class="kit-age__label">Due<\/span>/);
  assert.doesNotMatch(html, /prov-glyph/);
  const named = ageMeter({ state: 'late', label: '73 d', spoken: '73 days old' });
  assert.match(named, /aria-label="73 days old"/);
  assert.match(named, />73 d</);
});

test('basis adds Plan A\'s words after the label', async () => {
  const { BASIS_WORDS } = await import(url('components', 'kit', 'source-card.js'));
  const cal = ageMeter({ state: 'current', basis: 'calendar' });
  assert.match(cal, new RegExp(`<span class="kit-age__basis">${BASIS_WORDS.calendar}</span>`));
  assert.match(cal, new RegExp(`aria-label="Current, ${BASIS_WORDS.calendar}"`));
  assert.match(ageMeter({ state: 'due', basis: 'since-last-capture' }), /since the last capture/);
  assert.doesNotMatch(ageMeter({ state: 'due', basis: 'weekly' }), /kit-age__basis/);
});

test('an unknown or missing state draws no meter (never "Never captured", A1 M2); values are escaped', () => {
  assert.equal(ageMeter({ state: 'party' }), '');
  assert.equal(ageMeter({ state: undefined }), '');
  assert.equal(ageMeter(), '');
  assert.doesNotMatch(ageMeter({ state: 'due', label: '<b>x</b>' }), /<b>/);
});

test('colour supports the count: good for three, warn for two and one, hatched rule for unreadable, never red', () => {
  const sheet = css('13-kit-age.css');
  assert.match(sheet, /\.kit-age--current\s+\.kit-age__seg\.is-lit\s*\{[^}]*var\(--good\)/);
  assert.match(sheet, /\.kit-age--due\s+\.kit-age__seg\.is-lit[^{]*\{[^}]*var\(--warn\)|:is\(\.kit-age--due, \.kit-age--late\)\s+\.kit-age__seg\.is-lit\s*\{[^}]*var\(--warn\)/);
  assert.match(sheet, /\.kit-age--hatched[^{]*\{[^}]*repeating-linear-gradient/);
  assert.doesNotMatch(sheet, /--bad\b|--bad-/);
});

// ── the data-through chip ───────────────────────────────────────────────────
test('the chip reads "Data through Nov 9 · 3 days old", the age in its own span', () => {
  // 3 days is current by the kit's own rule (fix round 1: it said "due").
  const html = dataThroughChip({ date: '2026-11-09', ageDays: 3, state: 'current', ...NOW });
  assert.match(html, /^<span class="kit-through kit-through--current">/);
  assert.match(html, /Data through Nov 9<span class="kit-through__age"> · 3 days old<\/span>/);
  assert.match(html, /class="kit-age__meter" aria-hidden="true"/);
  assert.match(html, /<span class="kit-vh">, Current<\/span>/);
});

test('0 days reads today, 1 reads 1 day old, unknown age has no age part', () => {
  assert.match(dataThroughChip({ date: '2026-11-12', ageDays: 0, ...NOW }), / · today</);
  assert.match(dataThroughChip({ date: '2026-11-11', ageDays: 1, ...NOW }), / · 1 day old</);
  const unk = dataThroughChip({ date: '2026-11-09', ...NOW });
  assert.match(unk, /Data through Nov 9/);
  assert.doesNotMatch(unk, /kit-through__age/);
});

test('with no state the chip works it out from the age; with no date it reads "No data yet" with the never meter', () => {
  assert.match(dataThroughChip({ date: '2026-11-09', ageDays: 3, ...NOW }), /kit-through--current/);
  assert.match(dataThroughChip({ date: '2026-10-01', ageDays: 42, ...NOW }), /kit-through--late/);
  const none = dataThroughChip({ ageDays: 3 });
  assert.match(none, /No data yet/);
  assert.match(none, /kit-through--never/);
  assert.equal((none.match(/is-lit/g) || []).length, 0);
  assert.match(dataThroughChip({ date: 'not a date' }), /No data yet/);
});

test('with an action the chip is a button with data-action; without, a span', () => {
  const b = dataThroughChip({ date: '2026-11-09', ageDays: 3, action: 'open-freshness', ...NOW });
  assert.match(b, /^<button type="button" class="kit-through kit-through--current kit-through--btn" data-action="open-freshness">/);
  assert.match(b, /<\/button>$/);
  assert.match(dataThroughChip({ date: '2026-11-09', action: '"><x' }), /data-action="&quot;&gt;&lt;x"/);
  const sheet = css('13-kit-age.css');
  assert.match(sheet, /\.kit-through--btn:is\(:focus-visible, \.is-focus\)\s*\{[^}]*outline:\s*var\(--focus-w\) solid var\(--interact\)/);
  assert.match(sheet, /\.kit-through--btn:is\(:hover, \.is-hover\)/);
});

test('the chip never throws', () => {
  assert.doesNotThrow(() => dataThroughChip());
  assert.doesNotThrow(() => dataThroughChip({ date: {}, ageDays: 'x', state: 'odd' }));
});

// ── the wrapper ─────────────────────────────────────────────────────────────
test('ageChip draws the kit meter, the short text as its label and the days in words as its name', async () => {
  const k = await import(url('components', 'figure-kit.js'));
  const late = k.ageChip(41);
  assert.match(late, /class="kit-age kit-age--late"/);
  assert.match(late, /aria-label="41 days old"/);
  assert.match(late, /<span class="kit-age__label">41 d<\/span>/);
  assert.match(k.ageChip(10), /kit-age--due/);
  assert.match(k.ageChip(1), /aria-label="1 day old"/);
  assert.equal(k.ageChip(null), '', 'absent age draws nothing, never "0 d"');
  assert.equal(k.ageChip(undefined), '');
});

test('ageChip: the boundary is the kit\'s (R75): the fresh day itself is current', async () => {
  const k = await import(url('components', 'figure-kit.js'));
  assert.match(k.ageChip(7), /kit-age--current/, 'was aging under the old days < freshDays rule');
  assert.match(k.ageChip(21), /kit-age--due/, 'was stale under the old days < staleDays rule');
  assert.match(k.ageChip(22), /kit-age--late/);
  assert.match(k.ageChip(5, { freshDays: 5, staleDays: 9 }), /kit-age--current/);
});

test('ageChip left:true keeps today\'s deadline markup exactly', async () => {
  const k = await import(url('components', 'figure-kit.js'));
  assert.equal(k.ageChip(3, { left: true }),
    '<span class="fk-chip fk-age fk-age-stale" aria-label="3 days left"><span aria-hidden="true">3 d left</span></span>');
  assert.equal(k.ageChip(5, { left: true }),
    '<span class="fk-chip fk-age fk-age-aging" aria-label="5 days left"><span aria-hidden="true">5 d left</span></span>');
  assert.equal(k.ageChip(9, { left: true }),
    '<span class="fk-chip fk-age fk-age-fresh" aria-label="9 days left"><span aria-hidden="true">9 d left</span></span>');
  assert.doesNotThrow(() => k.ageChip('x'));
});

// ── fix round 1 ─────────────────────────────────────────────────────────────
test('R108: a date with no age and no state claims no state (an unknown age is not "never")', () => {
  const html = dataThroughChip({ date: '2026-11-09', ...NOW });
  assert.equal(html, '<span class="kit-through"><span class="kit-through__text">Data through Nov 9</span></span>');
  assert.doesNotMatch(html, /Never captured|kit-age|kit-through--|kit-vh|is-lit/);
  const btn = dataThroughChip({ date: '2026-11-09', action: 'open-freshness', ...NOW });
  assert.doesNotMatch(btn, /Never captured|kit-age|kit-through--(?!btn)/);
});

test('R108: with a state and no age the meter and the state word are drawn, and no age part', () => {
  const html = dataThroughChip({ date: '2026-11-09', state: 'due', ...NOW });
  assert.match(html, /^<span class="kit-through kit-through--due">/);
  assert.equal((html.match(/is-lit/g) || []).length, 2);
  assert.match(html, /<span class="kit-vh">, Due<\/span>/);
  assert.doesNotMatch(html, /kit-through__age|days old|today/);
});

test('every specimen is true: its words, its age and its meter agree with ageState', () => {
  let checked = 0;
  for (const s of mod.SPECIMENS) {
    const age = /· (\d+) days? old|· (today)/.exec(s.html);
    const cls = /class="kit-through[^"]*kit-through--(current|due|late|never|unreadable)/.exec(s.html);
    if (!cls || !age || cls[1] === 'unreadable') continue; // not connected is not told by age
    const days = age[2] ? 0 : Number(age[1]);
    assert.equal(cls[1], ageState(days), `${s.state}: "${age[0]}" draws ${cls[1]}`);
    checked += 1;
  }
  assert.ok(checked >= 6, `checked ${checked} specimens`);
  const by = Object.fromEntries(mod.SPECIMENS.map((s) => [s.state, s.html]));
  assert.match(by['chip-pressed'], /class="kit-through [^"]*\bis-pressed\b/);
  assert.match(by['chip-hover'], /\bis-hover\b/);
  assert.match(by['chip-focus'], /\bis-focus\b/);
  assert.equal(new Set(Object.values(by)).size, mod.STATES.length, 'no two specimens are the same markup');
});

test('ageState: a threshold that is not a finite number uses its default', () => {
  assert.equal(ageState(5, { freshDays: undefined }), 'current');
  assert.equal(ageState(5, { freshDays: null }), 'current', 'null is not 0');
  assert.equal(ageState(5, { freshDays: 'abc' }), 'current');
  assert.equal(ageState(5, { freshDays: Number.NaN }), 'current');
  assert.equal(ageState(10, { staleDays: Number.POSITIVE_INFINITY }), 'due', 'Infinity is not finite: default 14');
  assert.equal(ageState(20, { staleDays: 'x' }), 'late');
  assert.equal(ageState(3, { freshDays: 2, staleDays: null }), 'due');
});

test('chip options (R123, R125): noneWords is the visible no-data text; splitLead wraps the lead; both off by default', () => {
  const NOW_ = { now: '2026-11-12T18:00:00Z' };
  const never = dataThroughChip({ date: null, noneWords: 'Never captured', ...NOW_ });
  assert.match(never, /<span class="kit-through__text">Never captured<\/span>/);
  assert.match(dataThroughChip({ date: null, ...NOW_ }), /<span class="kit-through__text">No data yet<\/span>/, 'default unchanged');
  assert.match(dataThroughChip({ date: null, noneWords: '<b>', ...NOW_ }), /&lt;b&gt;/, 'escaped');
  const split = dataThroughChip({ date: '2026-11-09', ageDays: 3, splitLead: true, ...NOW_ });
  assert.match(split, /<span class="kit-through__text"><span class="kit-through__lead">Data through <\/span>Nov 9<span class="kit-through__age"> · 3 days old<\/span><\/span>/);
  assert.match(dataThroughChip({ date: '2026-11-09', ageDays: 3, ...NOW_ }), /<span class="kit-through__text">Data through Nov 9</, 'default unchanged');
});
