'use strict';

// tests/r19-kit-empty.test.js — K17, the empty state and the skeleton (1.9
// Plan B, Task 18). components/kit/empty.js draws one empty-state design
// (age meter, one line, an optional note, at most one button) and a static
// skeleton that shows only after a short hold. The four older helpers
// (absence.js noData and absenceSkeleton, section-grammar.js guidedEmpty,
// chart-core.js emptyState, skeleton.js routeSkeleton) draw with it and keep
// their outer roots.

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
test.before(async () => { mod = await import(url('components', 'kit', 'empty.js')); });

// ── the three standard kit tests ────────────────────────────────────────────
test('empty: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
  assert.ok(Object.isFrozen(mod.STATES) && Object.isFrozen(mod.SPECIMENS));
});
test('empty: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-empty.css'), []));
test('empty: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/empty.js'), []));

test('empty: the states are the brief\'s, one skeleton per kind, and the button with focus', () => {
  assert.deepEqual([...mod.STATES], [
    'never-captured', 'nothing-matches', 'not-connected', 'line-only', 'with-note', 'action-focus',
    'skeleton-rows', 'skeleton-stat', 'skeleton-chart', 'skeleton-tile',
  ]);
  assert.deepEqual([...mod.SKELETON_KINDS], ['rows', 'stat', 'chart', 'tile']);
});

// ── the brief's own assertions ──────────────────────────────────────────────
test('emptyState with two actions throws', () => {
  const a = { label: 'Capture now', action: 'cap' };
  assert.throws(() => mod.emptyState({ line: 'x', action: [a, a] }), /one action/);
  assert.throws(() => mod.emptyState({ line: 'x', action: a, actions: [a] }), /one action/);
  assert.throws(() => mod.emptyState({ line: 'x', actions: [a] }), /one action/);
});

test('emptyState draws no <img>, and no <svg> other than the age meter and the button icon', () => {
  const ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3.5v9"/></svg>';
  for (const s of mod.SPECIMENS.filter((x) => !x.state.startsWith('skeleton'))) {
    assert.doesNotMatch(s.html, /<img\b/, s.state);
    assert.doesNotMatch(s.html, /<svg\b/, `${s.state}: no illustration or icon tile`);
  }
  const html = mod.emptyState({ age: { state: 'never' }, line: 'x', action: { label: 'Go', action: 'go', icon: ICON } });
  const svgs = html.match(/<svg\b/g) || [];
  assert.equal(svgs.length, 1, 'the one svg is the button icon');
  assert.ok(html.indexOf('<svg') > html.indexOf('kit-btn__icon'), 'and it sits inside the button');
  assert.match(html, /class="kit-age kit-age--never"/, 'the meter is the K14 age meter');
  assert.doesNotMatch(html, /<img\b/);
});

test('the skeleton rule has the 300 ms delay (one rule, one-shot, forwards) and is switched off under Reduce Motion', () => {
  const sheet = css('13-kit-empty.css');
  const rules = sheet.split('}').filter((b) => /animation/.test(b));
  assert.equal(rules.length, 1, 'one rule carries the animation');
  assert.match(rules[0], /\.kit-skel\s*\{/);
  assert.match(rules[0], /animation:\s*kit-skel-in var\(--dur-fast\) var\(--ease-fade\) var\(--kit-skel-hold\) forwards/);
  assert.doesNotMatch(sheet, /infinite|alternate|iteration-count/);
  // The hold is a sum of two speed tokens (the raw-values gate allows no raw
  // time, not even in a custom property); on Standard it is 180 + 120 = 300 ms.
  const hold = sheet.match(/--kit-skel-hold:\s*calc\(var\(--(dur[\w-]*)\) \+ var\(--(dur[\w-]*)\)\)/);
  assert.ok(hold, 'the hold is calc(var(--dur…) + var(--dur…))');
  const base = fs.readFileSync(path.join(SOCIAL, 'styles', '00-base.css'), 'utf8');
  const root = base.slice(base.indexOf(':root {'), base.indexOf('}', base.indexOf(':root {')));
  const ms = (name) => { const m = root.match(new RegExp(`--${name}:\\s*([\\d.]+)s;`)); return Math.round(Number(m[1]) * 1000); };
  assert.equal(ms(hold[1]) + ms(hold[2]), 300);
  assert.match(sheet, /@keyframes kit-skel-in\s*\{\s*from\s*\{\s*opacity:\s*0;?\s*\}\s*to\s*\{\s*opacity:\s*1;?\s*\}\s*\}/);
  // Switched off: Reduce Motion, Fades only and Instant show it at once.
  const motion = css('25-shell-motion.css');
  // Only the inside of the Reduce Motion blocks counts: each slice ends at its
  // block's own closing brace, so the html[data-motion] twin cannot stand in.
  const rmBlocks = [];
  for (let at = motion.indexOf('@media (prefers-reduced-motion: reduce)'); at !== -1;
    at = motion.indexOf('@media (prefers-reduced-motion: reduce)', at + 1)) {
    let depth = 0; let i = motion.indexOf('{', at);
    for (; i < motion.length; i++) { if (motion[i] === '{') depth++; else if (motion[i] === '}' && --depth === 0) break; }
    rmBlocks.push(motion.slice(at, i + 1));
  }
  const rm = rmBlocks.join('\n');
  assert.doesNotMatch(rm, /html\[data-motion/, 'the slice stays inside the media blocks');
  assert.match(rm, /\.kit-skel\s*\{\s*animation:\s*none !important;\s*opacity:\s*1 !important;\s*\}/);
  assert.match(motion, /html\[data-motion="reduced"\] \.kit-skel,\s*html\[data-motion="instant"\] \.kit-skel\s*\{\s*animation:\s*none !important;\s*opacity:\s*1 !important;\s*\}/);
});

// ── the dispatch's decisions ────────────────────────────────────────────────
test('line is required; age, note and action are optional; text is escaped', () => {
  assert.throws(() => mod.emptyState({}), /line/);
  assert.throws(() => mod.emptyState({ line: '   ' }), /line/);
  const bare = mod.emptyState({ line: 'Nothing <here>' });
  assert.equal(bare, '<div class="kit-empty"><p class="kit-empty__line">Nothing &lt;here&gt;</p></div>');
  const noted = mod.emptyState({ line: 'a', note: 'b & c' });
  assert.match(noted, /<p class="kit-empty__note">b &amp; c<\/p>/);
  assert.doesNotMatch(mod.emptyState({ line: 'a', age: null }), /kit-age/, 'no age, no meter (an unknown age is not "never")');
  // A1 M2: an age with a state the kit does not know draws no meter and no box.
  for (const age of [{ state: undefined }, { state: 'party' }, {}]) {
    const html = mod.emptyState({ line: 'a', age });
    assert.doesNotMatch(html, /kit-age|kit-empty__age|Never captured/, JSON.stringify(age));
  }
});

test('one action is one kit button (plain unless primary), with its data attributes', () => {
  const html = mod.emptyState({ line: 'a', action: { label: 'Open', action: 'route', dataAttrs: { route: 'connections' } } });
  assert.match(html, /<div class="kit-empty__act"><button type="button" class="kit-btn kit-btn--plain kit-btn--sm" data-action="route" data-route="connections">/);
  assert.match(mod.emptyState({ line: 'a', action: { label: 'Go', action: 'g', kind: 'primary' } }), /kit-btn--primary/);
  assert.equal((html.match(/<button\b/g) || []).length, 1);
});

test('the empty state announces itself only when asked', () => {
  assert.doesNotMatch(mod.emptyState({ line: 'a' }), /role=/);
  assert.match(mod.emptyState({ line: 'a', live: true }), /^<div class="kit-empty" role="status">/);
});

test('the focus specimen forces the class the live :focus-visible matches', () => {
  const s = mod.SPECIMENS.find((x) => x.state === 'action-focus');
  assert.match(s.html, /class="kit-btn is-focus kit-btn--plain/);
  assert.match(css('13-kit-button.css'), /\.kit-btn\.is-focus/);
});

test('skeleton: one wrapper per kind, data-skel-delay and aria-hidden, no live region; unknown kinds throw', () => {
  for (const kind of mod.SKELETON_KINDS) {
    const html = mod.skeleton({ kind });
    assert.match(html, new RegExp(`^<div class="kit-skel kit-skel--${kind}" data-skel-delay aria-hidden="true">`));
    assert.doesNotMatch(html, /role=|aria-live/);
  }
  assert.throws(() => mod.skeleton({ kind: 'shimmer' }), /kind/);
  assert.equal((mod.skeleton({ kind: 'rows', rows: 5 }).match(/kit-skel__row"/g) || []).length, 5);
  assert.equal((mod.skeleton({ kind: 'rows', rows: 99 }).match(/kit-skel__row"/g) || []).length, 12);
  assert.equal((mod.skeleton({ kind: 'rows' }).match(/kit-skel__row"/g) || []).length, 3);
  assert.equal((mod.skeleton({ kind: 'tile' }).match(/kit-skel__tile"/g) || []).length, 6);
  assert.equal((mod.skeleton({ kind: 'stat', rows: 2 }).match(/kit-skel__stat"/g) || []).length, 2);
  assert.equal((mod.skeleton({ kind: 'chart', rows: 4 }).match(/kit-skel__plot"/g) || []).length, 1);
});

test('the skeleton is static: no keyframe other than the one-shot fade, nothing loops', () => {
  const sheet = css('13-kit-empty.css');
  assert.deepEqual(sheet.match(/@keyframes\s+[\w-]+/g), ['@keyframes kit-skel-in']);
  assert.doesNotMatch(sheet, /shimmer|pulse|breath/i);
});

test('the empty state\'s ink: line in --text-2, note in --text-3 at the 12 px floor; no red', () => {
  const sheet = css('13-kit-empty.css');
  assert.match(sheet, /\.kit-empty__line\s*\{[^}]*color:\s*var\(--text-2\)/);
  assert.match(sheet, /\.kit-empty__note\s*\{[^}]*font-size:\s*var\(--fs-meta\)[^}]*color:\s*var\(--text-3\)/);
  assert.doesNotMatch(sheet, /--bad\b|--font-display/);
});

// ── the four wrappers keep their roots and draw with the kit ────────────────
test('noData: the .nodata root (and .ndc when tight) around the kit; the tight size drops the note', async () => {
  const A = await import(url('components', 'absence.js'));
  const full = A.noData('No posts yet.', 'Each capture adds them.', {});
  assert.equal(full, '<div class="nodata"><div class="kit-empty"><p class="kit-empty__line">No posts yet.</p><p class="kit-empty__note">Each capture adds them.</p></div></div>');
  const tight = A.noData('No posts yet.', 'Each capture adds them.', { size: '2x1' });
  assert.equal(tight, '<div class="nodata ndc"><div class="kit-empty"><p class="kit-empty__line">No posts yet.</p></div></div>');
  // Dates in the face prose still never wrap (A29): non-breaking spaces, no markup.
  assert.match(A.noData('Nothing since Nov 9, 2026.', ''), /Nov\u00a09,\u00a02026/);
  assert.match(A.noData('Nothing <b>', ''), /Nothing &lt;b&gt;/);
  // A wrapper never throws on a live screen (R55): an empty statement draws nothing new.
  assert.doesNotThrow(() => A.noData('', ''));
  assert.doesNotThrow(() => A.noData(null, undefined));
  // No statement but a note: the note becomes the line (as guidedEmpty and the
  // chart empty state do), and that body still folds into Today's quiet row.
  const noteOnly = A.noData('', 'Each capture adds them.');
  assert.equal(noteOnly, '<div class="nodata"><div class="kit-empty"><p class="kit-empty__line">Each capture adds them.</p></div></div>');
  const B = await import(url('screens', 'today', 'board.js'));
  assert.equal(B.quietStatementOf(noteOnly), 'Each capture adds them.');
  assert.equal(A.noData('', ''), '<div class="nodata"></div>');
  const ws = A.absentHere('posts', 'Nothing was captured.', { workspace: 'Juniper Vale' });
  assert.match(ws, /^<div class="nodata"><div class="kit-empty"><p class="kit-empty__line">No posts for Juniper Vale in this dataset\.<\/p>/);
});

test('absenceSkeleton: the .absence-skel root (aria-hidden) around a kit rows skeleton, 1 to 6 rows', async () => {
  const A = await import(url('components', 'absence.js'));
  const html = A.absenceSkeleton(4);
  assert.match(html, /^<div class="absence-skel" aria-hidden="true"><div class="kit-skel kit-skel--rows" data-skel-delay aria-hidden="true">/);
  assert.equal((html.match(/kit-skel__row"/g) || []).length, 4);
  assert.equal((A.absenceSkeleton(40).match(/kit-skel__row"/g) || []).length, 6);
  assert.equal((A.absenceSkeleton().match(/kit-skel__row"/g) || []).length, 3);
});

test('guidedEmpty: the .sg-guided root with role=status; title, body and the CTA (data-route kept); no icon', async () => {
  const SG = await import(url('components', 'section-grammar.js'));
  const html = SG.guidedEmpty({ iconName: 'users', title: 'No personas yet', body: 'Create one.', ctaLabel: 'Open Connections', ctaAction: 'route', ctaRoute: 'connections' });
  assert.match(html.trim(), /^<div class="sg-guided" role="status"><div class="kit-empty">/);
  assert.match(html, /<p class="kit-empty__line">No personas yet<\/p><p class="kit-empty__note">Create one\.<\/p>/);
  assert.match(html, /<button type="button" class="kit-btn kit-btn--primary kit-btn--sm" data-action="route" data-route="connections">/);
  assert.doesNotMatch(html, /<svg|sg-guided-ic/);
  assert.doesNotMatch(SG.guidedEmpty({ title: 'a', body: 'b' }), /<button/);
  assert.doesNotThrow(() => SG.guidedEmpty({}));
});

test('chart emptyState: the .chart-empty root, data-empty-reason, role=status and the old height; no icon tile', async () => {
  const C = await import(url('components', 'chart-core.js'));
  const html = C.emptyState({ reason: 'no-history', height: 240, ctaLabel: 'Capture now', ctaAction: 'cap' });
  assert.match(html, /^<div class="chart-empty" data-empty-reason="no-history" role="status" style="min-height:240px"><div class="kit-empty">/);
  assert.match(html, /<p class="kit-empty__line">Not enough history yet<\/p><p class="kit-empty__note">Each sweep adds a point to this chart\.<\/p>/);
  assert.match(html, /data-action="cap"/);
  assert.doesNotMatch(html, /<svg|accent-tint|t-title/);
  const block = C.emptyState({ variant: 'block', headline: 'Nothing', sub: 'Yet', className: 'sm', actionsHtml: '<a data-action="x">x</a>', iconHtml: '<svg></svg>' });
  assert.match(block, /^<div class="empty-state sm" role="status"><div class="kit-empty"><p class="kit-empty__line">Nothing<\/p><p class="kit-empty__note">Yet<\/p><\/div><a data-action="x">x<\/a><\/div>$/);
  assert.doesNotThrow(() => C.emptyState({ variant: 'block' }));
});

test('routeSkeleton: the .sk-route root (role=status, Loading) with the kit kinds per archetype', async () => {
  const S = await import(url('components', 'skeleton.js'));
  const kinds = (html) => [...html.matchAll(/kit-skel kit-skel--(\w+)/g)].map((m) => m[1]);
  for (const [archetype, want] of [['kpi-chart', ['stat', 'chart']], ['list-rows', ['rows']], ['catalog-grid', ['tile']], [undefined, ['rows']], ['nope', ['rows']]]) {
    const html = S.routeSkeleton(archetype ? { archetype } : undefined);
    assert.match(html.trim(), /^<div class="sk-route" role="status" aria-label="Loading">/, String(archetype));
    assert.deepEqual(kinds(html), want, String(archetype));
  }
});

// ── fix round 1: the absence tone ink reaches the kit line ──────────────────
test('typed absences keep their tone class around a kit line, and the tone ink keys on that line', async () => {
  const A = await import(url('components', 'absence.js'));
  const cases = [['fatalErrorState', 'bad'], ['staleDelayedState', 'warn'], ['sectionErrorState', 'warn'], ['loadingState', 'quiet'], ['refreshingState', 'quiet']];
  for (const [fn, tone] of cases) {
    const html = A[fn]({ what: 'posts' });
    assert.match(html, new RegExp(`^<div class="absence absence--[\\w-]+ absence-tone--${tone}"`), fn);
    assert.match(html, /<div class="nodata(?: ndc)?"><div class="kit-empty"><p class="kit-empty__line">/, `${fn} draws its statement on the kit line`);
  }
  const sheet = css('11-absence.css');
  assert.match(sheet, /\.absence-tone--quiet \.nodata :is\(\.nt, \.kit-empty__line\)\s*\{\s*color:\s*var\(--text-3\);?\s*\}/);
  assert.match(sheet, /\.absence-tone--warn \.nodata :is\(\.nt, \.kit-empty__line\)\s*\{\s*color:\s*var\(--warn-ink\);?\s*\}/);
  assert.match(sheet, /\.absence-tone--bad \.nodata :is\(\.nt, \.kit-empty__line\)\s*\{\s*color:\s*var\(--bad-ink\);?\s*\}/);
  // The tone rule must outrank the kit's own line colour (0,1,0): it is (0,3,0).
  assert.match(fs.readFileSync(path.join(SOCIAL, 'styles.css'), 'utf8'), /\.absence-tone--bad \.nodata :is\(\.nt, \.kit-empty__line\)/, 'the built bundle carries the rule');
});
