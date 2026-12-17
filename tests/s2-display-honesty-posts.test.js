'use strict';

// S2-renderer hardening — lock-in tests for HARD-037.
//
// Pins the null-vs-0 display-honesty fix for per-post view/like labels in:
//   - renderer/social/adapters/dashboard-adapter.js (mapRecentPost ~60-62)
//
// S3-T4: the calendar half of this file (screens/calendar/adapter.js's
// mapDayPost/dayMetricRaw null-vs-0 day-detail meta string) is retired along
// with screens/calendar/** — Timeline (its replacement) has NO equivalent
// per-post "— views"/"0 views" meta string in its month-grid day-drill (the
// day-drill renders lane-typed EVENT rows — title/date/lane icon, see
// screens/timeline/month-view.js's renderDayDrill — never raw post view/like
// counts the way calendar's day-detail panel did), so there is no honest
// repoint target; this is a genuine feature retirement, not a rename. The
// dashboard half below (a fully independent adapter/fix) is untouched.
//
// Rule under test: a post whose views/likes were NEVER scraped (null) must
// render '— views'/'— likes' — never a fabricated '0 views'. A post whose
// views/likes are a GENUINE 0 (a real, measured zero) must render '0
// views'/'0 likes' — the real measurement must not be hidden behind a dash.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadDashboardAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'dashboard-adapter.js')
  );
  return mod.loadDashboardVM;
}

// ── Dashboard adapter: mapRecentPost (HARD-037 companion fix) ──────────────

function installDashboardApiStub(recentPosts) {
  globalThis.window = {
    api: {
      v2: {
        dashboard: {
          load: async (accountId) => ({
            artist: { id: accountId, name: 'Test Artist', enabledPlatforms: [], totalReach: 0, lastScrapedAt: null },
            platformCards: [],
            recentPosts,
            recentPostGroups: [],
          }),
        },
      },
      insights: { getAnomalies: async () => [] },
    },
  };
}

test('HARD-037 (dashboard mapRecentPost): views == null maps to null, not 0', async () => {
  const loadDashboardVM = await loadDashboardAdapter();
  installDashboardApiStub([
    { id: 'p1', externalPostId: 'ext1', platform: 'instagram', basePlatform: 'instagram', caption: 'Never-scraped post', publishedAt: '2026-06-05T10:00:00Z', views: null, likes: null, comments: null },
  ]);
  const vm = await loadDashboardVM('acc-1');
  assert.equal(vm.recentPosts.length, 1);
  assert.equal(vm.recentPosts[0].views, null, 'never-scraped views must stay null, not coerced to 0');
  assert.equal(vm.recentPosts[0].likes, null, 'never-scraped likes must stay null, not coerced to 0');
  assert.equal(vm.recentPosts[0].comments, null, 'never-scraped comments must stay null, not coerced to 0');
});

test('HARD-037 (dashboard mapRecentPost): views === 0 maps to 0 (genuine zero preserved)', async () => {
  const loadDashboardVM = await loadDashboardAdapter();
  installDashboardApiStub([
    { id: 'p2', externalPostId: 'ext2', platform: 'instagram', basePlatform: 'instagram', caption: 'Zero-view post', publishedAt: '2026-06-05T10:00:00Z', views: 0, likes: 0, comments: 0 },
  ]);
  const vm = await loadDashboardVM('acc-1');
  assert.equal(vm.recentPosts.length, 1);
  assert.equal(vm.recentPosts[0].views, 0, 'a genuine 0 views must be preserved as 0, not lost as null or fabricated elsewhere');
  assert.equal(vm.recentPosts[0].likes, 0, 'a genuine 0 likes must be preserved as 0');
  assert.equal(vm.recentPosts[0].comments, 0, 'a genuine 0 comments must be preserved as 0');
});
