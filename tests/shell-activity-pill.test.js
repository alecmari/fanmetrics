'use strict';

// Regression guard for the scrape-ownership bug: the top-right activity pill
// used to show a bare "1 running" with no artist identity, so a user watching
// a long-running scrape could not tell which artist owned it. The fix folded
// accountName (already available on the activity VM) into the pill label.
//
// UPDATED 2026-09-25 optimize-16 w1d (unit u11-shell): DESIGN-1.6 §5.1 / §1.7
// REMOVE the IDLE / running activity pill from the toolbar (with the gear,
// palette and doc buttons). The toolbar's trailing edge is now the Search
// capsule plus ONE shared group [Journal · Bell · Avatar]. The pill-label
// pins below (artist name, distinct-platform sweep count, "Idle", anonymous
// fallback) pinned intentionally retired markup, so they now pin its ABSENCE
// for every activity state. The Activity panel stays reachable through the
// ⌘K palette's "Show activity" entry (action `toggle-activity`), pinned last.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadShell() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'layout', 'shell.js')
  );
  return mod.renderShell;
}

function baseShellArgs(activity) {
  return {
    workspace: { artists: [], user: { name: 'Q', role: 'Admin' } },
    route: 'dashboard',
    activeArtistId: null,
    bodyHtml: '',
    themeMode: 'light',
    notice: null,
    activity,
  };
}

const ACTIVITY_STATES = {
  idle: { runs: [], inFlight: [], failedLast24h: 0, successLast24h: 0, generatedAt: null },
  oneNamed: {
    runs: [],
    inFlight: [{ id: 'r1', accountId: 'a1', accountName: 'Elias', runType: 'scrape', status: 'running' }],
    failedLast24h: 0, successLast24h: 0, generatedAt: null,
  },
  twoNamed: {
    runs: [],
    inFlight: [
      { id: 'r1', accountId: 'a1', accountName: 'Elias', runType: 'scrape', status: 'running' },
      { id: 'r2', accountId: 'a2', accountName: 'Aria', runType: 'scrape', status: 'running' },
    ],
    failedLast24h: 0, successLast24h: 0, generatedAt: null,
  },
  sweep: {
    runs: [],
    inFlight: [{ id: 'umbrella', accountId: 'a1', accountName: 'Elias', platform: null, runType: 'scrape-all', status: 'running' }],
    platformsInFlight: [
      { id: 'r1', accountId: 'a1', accountName: 'Elias', platform: 'tiktok', runType: 'scrape', status: 'running' },
      { id: 'r2', accountId: 'a1', accountName: 'Elias', platform: 'instagram', runType: 'scrape', status: 'running' },
    ],
    failedLast24h: 0, successLast24h: 0, generatedAt: null,
  },
  anonymous: {
    runs: [],
    inFlight: [{ id: 'r1', accountId: null, accountName: null, runType: 'scrape', status: 'running' }],
    failedLast24h: 1, successLast24h: 0, generatedAt: null,
  },
};

// TRANSCRIBED at W4 (U-91): the shell is the island chrome — `header.tb`
// carrying `id="chrome"`, with capsule groups. That identity is unchanged.
test('shell chrome: the shell is the island (header.tb#chrome) with a cx-r trailing group', async () => {
  const renderShell = await loadShell();
  const html = renderShell({
    ...baseShellArgs(ACTIVITY_STATES.idle),
    workspace: {
      artists: [{ id: 'artist-1', name: 'Elias Thorne', lastScrapedAt: '2026-05-30T12:00:00.000Z', enabledPlatforms: ['instagram'] }],
      user: { name: 'Q', role: 'Admin' },
    },
    activeArtistId: 'artist-1',
    theme: { mode: 'system' },
  });
  assert.match(html, /<header class="tb" id="chrome"/, 'shell root is header.tb#chrome — the island rail');
  assert.ok(!html.includes('class="sidebar"'), 'the old <aside class="sidebar"> is gone');
  assert.ok(!html.includes('class="brand-logo"'), 'no product wordmark in chrome — org identity only (CLAUDE.md non-negotiable)');
  assert.ok(!html.includes('class="tb-zone tb-zone-right"'), 'the retired flow-topbar track does not exist');
  assert.ok(html.indexOf('class="cx cx-r"') > -1, 'cx-r capsule group found — the trailing group in the island chrome');
});

// 2026-09-25 optimize-16 w1d: was "activity pill renders inside cx-r" and five
// pill-label pins. The pill is retired by DESIGN-1.6 §5.1; pin its absence in
// every state so it cannot silently return.
for (const [name, activity] of Object.entries(ACTIVITY_STATES)) {
  test(`activity pill is retired from the toolbar (${name} activity state)`, async () => {
    const renderShell = await loadShell();
    const html = renderShell(baseShellArgs(activity));
    assert.ok(!/class="[^"]*\bactivity-pill\b[^"]*"/.test(html), 'no activity pill in the toolbar');
    assert.ok(!/data-action="toggle-activity"/.test(html), 'no toolbar toggle-activity button');
    assert.ok(!/>\s*Idle\s*</.test(html), 'no IDLE label');
    assert.ok(!/undefined|NaN/.test(html), 'no undefined / NaN leaks');
  });
}

test('the Activity panel stays reachable: the ⌘K palette carries "Show activity" (toggle-activity)', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'nav-index.js'), 'utf8');
  assert.match(src, /label: 'Show activity', action: 'toggle-activity'/);
  const app = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'), 'utf8');
  assert.match(app, /action === 'toggle-activity'/, 'app.js still handles toggle-activity');
});
