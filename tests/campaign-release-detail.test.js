'use strict';

// Campaign mode (LEAN) — release-detail's Start/End campaign control
// (renderer/social/screens/release-detail/{view,handlers}.js). Mirrors
// tests/release-detail-interactions.test.js's idiom.
//
// Coverage:
//   - view: "Start campaign" renders when no campaign is active for this
//     release; the active-state chip + End/Export actions render when
//     ctx.campaign.releaseId matches this release; a DIFFERENT active
//     campaign still shows "Start campaign" here (only one campaign per
//     workspace).
//   - handlers: campaign-start calls startCampaign with the release's
//     EXISTING per-release Attribution marker (not a second, competing
//     marker field), applies the mode override hook, and reloads.
//   - handlers: campaign-end-release-detail is confirm-gated (no-DOM →
//     confirmModal resolves false → no state mutation).
//   - escaping: a malicious title/marker never executes.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}
async function loadHandlers() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'handlers.js')
  );
}

function baseVm(overrides = {}) {
  return {
    id: 'ambersignal',
    title: 'Ambersignal',
    releaseType: 'Single',
    releaseDate: '2024-03-03',
    artworkUrl: null,
    meta: 'Single · 2024',
    summary: [],
    chart: { hasData: false },
    history: [],
    table: [],
    total: null,
    placements: [],
    attribution: null,
    ...overrides,
  };
}

// 2026-09-27 optimize-16 w2c (unit 2.3): Campaign mode is replaced by the
// release window (unit 1.5, components/release-window.js, which offers
// "Convert to release window" for a campaign that already ran). The release
// page's Start/End campaign control and its two actions are REMOVED, so the
// pins that protected them are inverted: the control must not come back on
// either the legacy dossier or the release page, whatever ctx.campaign says.

test('release-detail view: no Campaign control renders, with or without an active campaign', async () => {
  const render = await loadView();
  for (const campaign of [null, { releaseId: 'other-release', dayN: 3, lengthDays: 21 }, { releaseId: 'ambersignal', dayN: 5, lengthDays: 21 }]) {
    const html = render(baseVm(), { campaign });
    assert.doesNotMatch(html, /data-action="campaign-start"/);
    assert.doesNotMatch(html, /data-action="campaign-end-release-detail"/);
    assert.doesNotMatch(html, /Campaign active/);
  }
});

test('release page: no Campaign control, and the release window is the door instead', async () => {
  const { renderReleasePage } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'page.js')
  );
  const html = renderReleasePage(baseVm(), { campaign: { releaseId: 'ambersignal', dayN: 5, lengthDays: 21 } });
  assert.doesNotMatch(html, /campaign-start|campaign-end-release-detail|Start campaign/);
});

test('release-detail handlers: the campaign actions are no longer registered', async () => {
  const { actions } = await loadHandlers();
  assert.equal(actions['campaign-start'], undefined);
  assert.equal(actions['campaign-end-release-detail'], undefined);
});
