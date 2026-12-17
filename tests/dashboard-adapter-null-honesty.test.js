'use strict';

// D-37 (empty-state honesty): the dashboard base adapter (adapters/dashboard-
// adapter.js) must NOT coerce a never-scraped follower count / post count to 0.
// A platform whose latest snapshot never captured followers comes through the
// read model as null (presence-over-truthiness, see dashboard-reach-zero.test);
// mapPlatformCard must preserve that null so a consumer can render '—' (no data
// yet) distinctly from a genuine 0. These assertions must only get STRONGER —
// never relax them to accept a coerced 0.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'dashboard-adapter.js')
  );
  return mod.loadDashboardVM;
}

function installApiStub(platformCards) {
  globalThis.window = {
    api: {
      v2: {
        dashboard: {
          load: async (accountId) => ({
            artist: { id: accountId, name: 'Elias Thorne III', enabledPlatforms: [], totalReach: 0, lastScrapedAt: null },
            platformCards,
            recentPosts: [],
            recentPostGroups: [],
            postsIndexed: 0,
          }),
        },
      },
      insights: { getAnomalies: async () => [] },
    },
  };
}

test('D-37: a never-scraped follower count is preserved as null, a genuine 0 stays 0', async () => {
  const loadDashboardVM = await loadAdapter();
  installApiStub([
    // never scraped: read model emits null for an uncaptured follower count.
    { platform: 'tiktok', basePlatform: 'tiktok', label: 'TikTok', followers: null, postCount: null },
    // genuine zero: a real captured 0 (e.g. a brand-new account with 0 followers).
    { platform: 'spotify', basePlatform: 'spotify', label: 'Spotify', followers: 0, postCount: 0 },
    // real value.
    { platform: 'instagram', basePlatform: 'instagram', label: 'Instagram', followers: 362700, postCount: 88 },
  ]);
  const vm = await loadDashboardVM('acc-1');
  const byPlatform = Object.fromEntries(vm.platformCards.map((c) => [c.platform, c]));

  // Never-scraped → null (unknown), NOT 0.
  assert.equal(byPlatform.tiktok.followers, null, 'never-scraped followers stays null, not 0');
  assert.equal(byPlatform.tiktok.postCount, null, 'never-indexed postCount stays null, not 0');

  // Genuine 0 → 0 (a real value), NOT null.
  assert.equal(byPlatform.spotify.followers, 0, 'genuine 0 followers is preserved as 0');
  assert.equal(byPlatform.spotify.postCount, 0, 'genuine 0 postCount is preserved as 0');

  // Real value passes through.
  assert.equal(byPlatform.instagram.followers, 362700);
  assert.equal(byPlatform.instagram.postCount, 88);
});
