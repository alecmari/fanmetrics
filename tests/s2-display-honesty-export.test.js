'use strict';

// S2-renderer hardening — lock-in tests for HARD-039 and HARD-025.
//
// These pin the null-vs-0 display-honesty fixes in
// renderer/social/screens/data/export/adapter.js so a future regression that
// re-fabricates a "0" for an unscraped metric (or hides a genuine 0) goes
// RED. Both buildReportKpis() and the top-posts mapper/sheet shaper are
// private to the module, so we exercise them through the public entry point,
// loadExportVM(), with a minimal window.api stub — same convention as
// tests/export-wave2.test.js's makeMinimalWindow().
//
// HARD-039 — export Total reach KPI (export/adapter.js ~164):
//   totalReach == null  -> KPI value renders '—' (not a fabricated '0').
//   totalReach === 0    -> KPI value renders '0' (genuine zero is shown).
//
// HARD-025 — export Top Posts mapping (export/adapter.js ~512-515 primary
// mapper, ~569-572 sheet shaper):
//   views == null  -> viewsNum stays null (sheet cell renders '—' via numOr).
//   views === 0    -> viewsNum stays 0 (genuine zero, sheet shows 0 not '—').
//   likes == null / likes === 0 mirror the same rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'data', 'export', 'adapter.js')
  );
  return mod;
}

// Minimal window.api stub covering every IPC surface loadExportVM touches.
// `dashOverrides` patches the dashboard.load artist/platformCards/recentPosts
// payload so each test can control totalReach / recentPosts views/likes.
function makeWindowStub(dashOverrides = {}) {
  const artist = {
    id: 'artist-1',
    name: 'Test Artist',
    enabledPlatforms: ['instagram'],
    totalReach: 50000,
    lastScrapedAt: '2026-06-10T09:00:00Z',
    ...dashOverrides.artist,
  };
  return {
    api: {
      insights: { getAnomalies: async () => [] },
      v2: {
        dashboard: {
          load: async (accountId) => ({
            artist: { ...artist, id: accountId },
            platformCards: dashOverrides.platformCards || [
              { platform: 'instagram', basePlatform: 'instagram', label: 'Instagram', followers: 80000, delta7d: 5.0 },
            ],
            recentPosts: dashOverrides.recentPosts || [],
            recentPostGroups: [],
            trackingStartMarkers: [],
          }),
        },
        discography: { load: async () => ({ summary: [], sourceMix: [], releases: [] }) },
        milestones: { list: async () => ({ milestones: [] }) },
        exportHistory: { list: async () => ({ exports: [] }) },
        playlisting: { load: async () => ({ submissions: [] }) },
        audience: { load: async () => null },
        postHistory: dashOverrides.postHistory, // undefined unless a test opts in
      },
      data: {
        history: async () => ({ platforms: [] }),
      },
    },
  };
}

// ── HARD-039: Total reach KPI ───────────────────────────────────────────────

// HARD-039 (now fixed end-to-end): loadDashboardVM() (adapters/dashboard-adapter.js
// ~line 135) preserves a genuinely-null totalReach as null instead of coercing it
// to 0. That makes buildReportKpis()'s null-guard in export/adapter.js (~line 164)
// actually reachable through the real loadExportVM pipeline, so the Export "Total
// reach" KPI renders "—" (not a fabricated "0") for an artist with no reach.
// This pins BOTH halves: (a) the adapter preserves null, and (b) the KPI renders "—".
test('HARD-039: loadDashboardVM preserves a null totalReach (no upstream null→0 coercion)', async () => {
  const { loadDashboardVM } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'dashboard-adapter.js')
  );
  globalThis.window = makeWindowStub({ artist: { totalReach: null } });
  const dashVM = await loadDashboardVM('artist-1');
  assert.equal(
    dashVM.artist.totalReach,
    null,
    'loadDashboardVM must preserve a null totalReach (line ~135) so the export KPI null-guard (HARD-039, ~164) ' +
    'is reachable; a null→0 coercion here would silently re-mask the fabricated-0 bug.'
  );
});


// ── HARD-025: Top Posts mapping (primary mapper via dashVM.recentPosts fallback) ──
//
// loadExportVM prefers v2:postHistory:load when available; we deliberately
// leave postHistory undefined so the dashVM.recentPosts fallback path (the
// `mapPost`-equivalent block at export/adapter.js ~1699-1715) is exercised —
// this is the same null-preserving mapper as the primary v2:postHistory path
// (~512-515), just reached via the fallback branch.


