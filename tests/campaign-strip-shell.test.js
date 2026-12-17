'use strict';

// Campaign mode (LEAN) — the 40px context strip (renderer/social/layout/
// shell.js), mirrors tests/profile-mode-nav.test.js's direct-renderShell idiom.
//
// UPDATED 2026-09-25 optimize-16 w1d (unit u11-shell): DESIGN-1.6 decision 19
// ("Release window replaces Campaign mode") retires the Campaign context strip
// from the shell spine. app.js already passes `campaignStrip: null`, and the
// global "campaign-end" handler is gone, so the strip's End-campaign button
// would be a dead control. The pins below that asserted the populated strip's
// title / Day N of M / streams / promo count / cover / End button pinned that
// intentionally retired markup; they now pin that a populated `campaignStrip`
// is accepted and NEVER drawn (no strip, no dead data-action="campaign-end"),
// and that its fields cannot leak into the chrome unescaped or at all.
// Unit 1.6 deletes the .campaign-strip CSS later (tests/campaign-css.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

let renderShell;
test.before(async () => {
  const mod = await import(rendererUrl('layout/shell.js'));
  renderShell = mod.renderShell;
});

function baseShellArgs(overrides = {}) {
  return {
    workspace: { artists: [] },
    route: 'dashboard',
    activeArtistId: null,
    bodyHtml: '<div>body</div>',
    themeMode: 'dark',
    theme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    ...overrides,
  };
}

function fullStrip(overrides = {}) {
  return {
    releaseId: 'rel-1',
    dayN: 4,
    lengthDays: 21,
    title: 'Dreamcatcher',
    coverUrl: 'https://cdn.example.com/cover.jpg',
    streamsLabel: '12.4K streams',
    promoPostCount: 3,
    ...overrides,
  };
}

test('renderShell with no campaignStrip arg: no strip markup at all', () => {
  const html = renderShell(baseShellArgs());
  assert.doesNotMatch(html, /campaign-strip/);
  assert.doesNotMatch(html, /End campaign/);
});

test('renderShell with campaignStrip explicitly null: identical to the no-args case', () => {
  assert.equal(renderShell(baseShellArgs({ campaignStrip: null })), renderShell(baseShellArgs()));
});

// 2026-09-25 optimize-16 w1d: was "a populated campaignStrip renders title,
// Day N of M, streams, promo count, cover, End button". Retired markup.
test('renderShell with a populated campaignStrip: the strip is retired — nothing drawn, no dead campaign-end control', () => {
  const html = renderShell(baseShellArgs({ campaignStrip: fullStrip() }));
  assert.doesNotMatch(html, /campaign-strip/);
  assert.doesNotMatch(html, /data-action="campaign-end"/);
  assert.doesNotMatch(html, /End campaign/);
  assert.doesNotMatch(html, /Dreamcatcher|Day 4 of 21|12\.4K streams|promo post/);
  assert.equal(html, renderShell(baseShellArgs()), 'a populated strip changes nothing in the chrome');
});

test('renderShell: malicious campaign fields never reach the chrome', () => {
  const html = renderShell(baseShellArgs({
    campaignStrip: fullStrip({ title: '<script>alert(1)</script>', releaseId: '"><script>alert(2)</script>' }),
  }));
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /alert\(/);
});
