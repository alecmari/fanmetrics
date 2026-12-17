'use strict';

// Migration 012 — renderer fidelity for the dismissible-failed-runs QoL fix.
//
// Renders the Activity panel (layout/activity-panel.js) from realistic VMs
// and asserts:
//   - unacknowledged FAILED rows carry the dismiss (×) affordance
//     (data-action="activity-ack" data-run-id)
//   - failed rows route to Connections (data-action="route"
//     data-route="connections") — "reconnect it in Connections" is a real click
//   - acknowledged rows stay in the feed but render muted with an
//     "Acknowledged" state and NO dismiss button
//   - "Dismiss all failed" appears in the panel meta strip only when
//     failedLast24h > 0, pinned to the rendered snapshot via data-before
//   - success rows get none of the failure affordances
//
// U4.3/U1.1b: the sibling "Scrapers screen feed" coverage that used to sit
// below the panel tests is RETIRED WITH THE TREE — see the note at its old
// location, just above where the panel tests end.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadPanel() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'layout', 'activity-panel.js')
  );
  return mod.renderActivityPanel;
}

// A finished run in the post-adapter shape the panel consumes.
function run(overrides = {}) {
  return {
    id: 'run_11111111-aaaa-bbbb-cccc-000000000001',
    accountId: 'artist-1',
    accountName: 'Elias Thorne III',
    platform: 'tiktok',
    platformLabel: 'TikTok · @mrsynthman',
    platformUsername: '@mrsynthman',
    runType: 'dashboard',
    status: 'failed',
    startedAt: '2026-06-11T09:00:00.000Z',
    finishedAt: '2026-06-11T09:01:00.000Z',
    durationMs: 60000,
    errorMessage: 'TIKTOK_LOGGED_OUT',
    acknowledgedAt: null,
    ...overrides,
  };
}

function activityVm(overrides = {}) {
  return {
    runs: [],
    inFlight: [],
    commentsInFlight: [],
    platformsInFlight: [],
    failedLast24h: 0,
    successLast24h: 3,
    generatedAt: '2026-06-11T10:00:00.000Z',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Activity panel
// ---------------------------------------------------------------------------

test('panel: unacknowledged failed row has dismiss (×) + routes to the fix', async () => {
  const renderActivityPanel = await loadPanel();
  const html = renderActivityPanel(activityVm({ runs: [run()], failedLast24h: 1 }));
  assert.match(
    html,
    /data-action="activity-ack"[^>]*data-run-id="run_11111111-aaaa-bbbb-cccc-000000000001"/,
    'failed row carries the per-run dismiss action',
  );
  // U3.5: a failed row goes to CONNECTIONS whatever went wrong — that screen
  // carries the session state, the last result and the reconnect affordance.
  assert.match(
    html,
    /class="activity-row failed"[^>]*data-action="route"[^>]*data-route="connections"/,
    'failed row routes to the Connections route',
  );
  assert.doesNotMatch(html, /data-section="(?:health|connections)"/, 'no stale Settings sub-section id');
  assert.match(html, /aria-label="Dismiss failed run"/, 'dismiss is screen-reader labelled');
});

// U3.5 (audit F-14 deep-link lane) REPLACES this test's subject. It pinned the
// non-credential branch to `data-section="health"` — an id the deep-link guard
// never accepted, so the click had always landed on Settings' default section
// while the tooltip named a screen the product deleted. Both branches now go to
// Connections, and the assertion is that the row names no retired surface.
test('panel: a non-credential failed row goes to Connections too, and names no retired surface', async () => {
  const renderActivityPanel = await loadPanel();
  const html = renderActivityPanel(activityVm({
    runs: [run({ errorMessage: 'E_SCRAPE_TIMEOUT: Scrape took longer than 5 minutes' })],
    failedLast24h: 1,
  }));
  assert.match(
    html,
    /class="activity-row failed"[^>]*data-action="route"[^>]*data-route="connections"[^>]*title="Open Connections"/,
    'non-credential failed row routes to Connections and says so',
  );
  assert.doesNotMatch(html, /Health/, 'the row names no retired Health surface');
});

test('panel: acknowledged failed row renders muted "Acknowledged" with NO dismiss', async () => {
  const renderActivityPanel = await loadPanel();
  const html = renderActivityPanel(activityVm({
    runs: [run({ acknowledgedAt: '2026-06-11T09:30:00.000Z' })],
    failedLast24h: 0, // backend already excludes it from the rollup
  }));
  assert.match(html, /class="activity-row failed acknowledged"/, 'row carries the acknowledged class');
  assert.match(html, /activity-status acknowledged[^>]*>Acknowledged</, 'status pill reads Acknowledged');
  assert.doesNotMatch(html, /data-action="activity-ack"/, 'no dismiss button on an acknowledged row');
  assert.match(html, /data-action="route" data-route="connections"/, 'acknowledged failures still route to Connections');
});

test('panel: success/cancelled rows get no failure affordances', async () => {
  const renderActivityPanel = await loadPanel();
  const html = renderActivityPanel(activityVm({
    runs: [run({ status: 'success', errorMessage: null }), run({ id: 'run_2', status: 'cancelled', errorMessage: null })],
  }));
  assert.doesNotMatch(html, /data-action="activity-ack"/);
  assert.doesNotMatch(html, /data-route="connections"/);
});

test('panel: "Dismiss all failed" shows only when failedLast24h > 0, pinned to the snapshot', async () => {
  const renderActivityPanel = await loadPanel();

  const withFailures = renderActivityPanel(activityVm({ runs: [run()], failedLast24h: 2 }));
  assert.match(
    withFailures,
    /data-action="activity-ack-all-failed"[^>]*data-before="2026-06-11T10:00:00\.000Z"/,
    'dismiss-all is pinned to generatedAt via data-before',
  );
  assert.match(withFailures, /Dismiss all failed/);

  const calm = renderActivityPanel(activityVm({ runs: [run({ status: 'success', errorMessage: null })], failedLast24h: 0 }));
  assert.doesNotMatch(calm, /activity-ack-all-failed/, 'no dismiss-all when nothing failed');
});

// ---------------------------------------------------------------------------
// Scrapers screen feed — RETIRED WITH THE TREE (U4.3/U1.1b)
//
// The six tests that used to live here exercised
// screens/data/scrapers/view.js's renderScrapersView, deleted outright by
// U1.1b (R3; Collect/Scrapers was never one of the KEEP-DORMANT
// sync/team/export trees). They pinned: the dismiss (×) affordance on an
// unacknowledged failed feed row, the muted "Acknowledged" no-dismiss state,
// every failure routing to Connections, the credential-failure Reconnect
// chip, and running/successful rows getting no dismiss affordance. No
// surviving screen renders this feed shape, so there is nothing to repoint
// to. The sibling Activity-panel coverage above (loadPanel(), unaffected —
// layout/activity-panel.js is untouched) still proves the shared
// dismiss/acknowledge mechanics this file exists to pin.
