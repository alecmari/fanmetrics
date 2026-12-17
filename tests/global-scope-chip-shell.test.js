'use strict';

// tests/global-scope-chip-shell.test.js — W-INTERACT-FIX-2 (send-back Bug 4,
// docs/v5-redesign/INTERACTION-SPEC.md §2 VERB 4 SCOPE).
//
// Protects: a set scope is visible and can be cleared.
//
// 1.9 Plan D Task 8a rewrote this file to the new markup: the shell's old
// in-<main> chip (.gscope-chip, "Scoped to …", a × button) is gone. A set
// scope now shows once, in the top bar's scope bar (its marked range tab and
// data-scope-words), with a Clear button (scope-clear, the ALREADY-REGISTERED
// global action) whose accessible name says what it clears.
//
// Coverage:
//   - no globalScope (default null, or explicit null) → no chip and no Clear.
//   - a set scope (custom dates) → the bar marks Custom and a Clear names the
//     dates through components/time-scope.js's REAL windowLabel() dates.
//   - a preset scope → the bar carries its words and the Clear says them.
//   - the scope shows in the top bar, before <main>, never inside it.
//   - distinct from the UNRELATED pre-existing .scope-banner (persona-empty
//     warning) — never collides with it.
//   - a malformed scope never throws.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

let renderShell;
let Y; // the current Central year, so the short (no-year) words stay what is pinned (SHARED-F I-3)
test.before(async () => {
  const mod = await import(rendererUrl('layout/shell.js'));
  renderShell = mod.renderShell;
  const SS = await import(rendererUrl('core/scope-state.js'));
  Y = Number(SS.scopeToday(Date.now()).slice(0, 4));
});

function baseShellArgs(overrides = {}) {
  return {
    workspace: { artists: [] },
    route: 'explore',
    activeArtistId: null,
    bodyHtml: '<div>body</div>',
    themeMode: 'dark',
    theme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    ...overrides,
  };
}

// ── default (no scope) ───────────────────────────────────────────────────────

test('renderShell with no globalScope arg: no chip, no Clear', () => {
  const html = renderShell(baseShellArgs());
  assert.doesNotMatch(html, /gscope-chip/);
  assert.doesNotMatch(html, /Scoped to/);
  assert.doesNotMatch(html, /data-action="scope-clear"/);
});

test('renderShell with globalScope explicitly null: identical to the no-args case', () => {
  const html = renderShell(baseShellArgs({ globalScope: null }));
  assert.doesNotMatch(html, /gscope-chip/);
  assert.doesNotMatch(html, /data-action="scope-clear"/);
});

// ── a set scope ──────────────────────────────────────────────────────────────

function fullScope(overrides = {}) {
  return {
    startMs: Date.UTC(Y, 3, 7), // Apr 7 of the current Central year
    endMs: Date.UTC(Y, 6, 6),   // Jul 6 of the current Central year
    preset: null,
    ...overrides,
  };
}

test('renderShell with a set globalScope: the scope bar marks it and a Clear names its dates', () => {
  const html = renderShell(baseShellArgs({ globalScope: fullScope() }));
  assert.doesNotMatch(html, /gscope-chip/, 'the old in-<main> chip is gone');
  assert.match(html, /aria-selected="true"[^>]*data-value="custom"|data-value="custom"[^>]*aria-selected="true"/, 'the bar marks the Custom tab');
  assert.match(html, /data-action="scope-clear"/, 'the Clear dispatches the ALREADY-REGISTERED scope-clear global action, not a new handler');
  assert.match(html, /aria-label="Clear the time range, Apr 7 to Jul 6"/, 'the REAL windowLabel() dates, said in words');
});

test('renderShell with a preset globalScope: the Clear says the preset in words', () => {
  const html = renderShell(baseShellArgs({ globalScope: fullScope({ preset: '90d' }) }));
  assert.match(html, /data-scope-words="Last 90 days"/);
  assert.match(html, /aria-label="Clear the time range, Last 90 days"/);
});

test('renderShell: the scope and its Clear sit in the top bar, before <main>, never inside it', () => {
  const html = renderShell(baseShellArgs({ globalScope: fullScope(), bodyHtml: '<div class="MARKER-BODY">body</div>' }));
  const mainIdx = html.indexOf('<main ');
  const clearIdx = html.indexOf('data-action="scope-clear"');
  assert.ok(mainIdx > -1 && clearIdx > -1 && clearIdx < mainIdx, 'the Clear renders in the top bar, as shell chrome');
  const main = html.slice(mainIdx, html.indexOf('</main>'));
  assert.doesNotMatch(main, /scope-clear/);
});

test('renderShell: the scope Clear is distinct from the UNRELATED pre-existing .scope-banner (persona-empty warning) — no naming collision', () => {
  const html = renderShell(baseShellArgs({
    globalScope: fullScope(),
    personaOptions: [{ value: 'p1', label: 'Empty Persona · no platforms', empty: true }],
    selectedPersonaId: 'p1',
  }));
  // Both can legitimately render at once (they are unrelated concerns).
  assert.match(html, /data-action="scope-clear"/);
  assert.match(html, /class="reset-banner warn scope-banner"/);
  const banner = html.slice(html.indexOf('class="reset-banner warn scope-banner"'));
  assert.doesNotMatch(banner.slice(0, banner.indexOf('</div>')), /scope-clear/);
});

// ── malformed input ──────────────────────────────────────────────────────────

test('renderShell: a globalScope with non-numeric/malicious startMs/endMs never throws and degrades to an honest label rather than executing anything', () => {
  let html = '';
  assert.doesNotThrow(() => {
    html = renderShell(baseShellArgs({ globalScope: { startMs: '<script>alert(1)</script>', endMs: NaN, preset: null } }));
  });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /aria-label="Clear the time range"/);
});
