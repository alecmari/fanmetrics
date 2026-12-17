'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadBoundaries() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'activity-refresh-boundaries.js')
  );
  return mod.activityRefreshBoundaries;
}

function platformRun(accountId, id = `platform-${accountId}`) {
  return { id, accountId, runType: 'dashboard', platform: 'instagram' };
}

function commentRun(accountId, id = `comments-${accountId}`) {
  return { id, accountId, runType: 'comments', platform: 'instagram' };
}

test('active artist platform boundary fires even while another artist still has platforms running', async () => {
  const boundaries = await loadBoundaries();
  const result = boundaries({
    activeArtistId: 'artist-a',
    priorActivity: {
      platformsInFlight: [
        platformRun('artist-a', 'platform-a'),
        platformRun('artist-b', 'platform-b'),
      ],
    },
    nextActivity: {
      platformsInFlight: [
        platformRun('artist-b', 'platform-b'),
      ],
    },
  });

  assert.equal(result.platformsDoneBoundary, true);
  assert.equal(result.shouldReloadRouteData, true);
  assert.equal(result.scrapeEnded, false);
});

test('active artist comments boundary fires even while another artist still has comments running', async () => {
  const boundaries = await loadBoundaries();
  const result = boundaries({
    activeArtistId: 'artist-a',
    priorActivity: {
      commentsInFlight: [
        commentRun('artist-a', 'comments-a'),
        commentRun('artist-b', 'comments-b'),
      ],
    },
    nextActivity: {
      commentsInFlight: [
        commentRun('artist-b', 'comments-b'),
      ],
    },
  });

  assert.equal(result.commentsDoneBoundary, true);
  assert.equal(result.shouldReloadRouteData, true);
  assert.equal(result.scrapeEnded, false);
});

test('another artist finishing does not trigger the active artist route reload boundary', async () => {
  const boundaries = await loadBoundaries();
  const result = boundaries({
    activeArtistId: 'artist-a',
    priorActivity: {
      platformsInFlight: [
        platformRun('artist-b', 'platform-b'),
      ],
    },
    nextActivity: {
      platformsInFlight: [],
      inFlight: [{ id: 'global-scheduled', accountId: null, runType: 'scheduled' }],
    },
  });

  assert.equal(result.platformsDoneBoundary, false);
  assert.equal(result.commentsDoneBoundary, false);
  assert.equal(result.shouldReloadRouteData, false);
  assert.equal(result.scrapeEnded, false);
});

test('active history-style run ending still reloads even without platform or comment rows', async () => {
  const boundaries = await loadBoundaries();
  const result = boundaries({
    activeArtistId: 'artist-a',
    priorActivity: {
      inFlight: [{ id: 'history-a', accountId: 'artist-a', runType: 'history' }],
    },
    nextActivity: {
      inFlight: [],
      platformsInFlight: [],
      commentsInFlight: [],
    },
  });

  assert.equal(result.activeScrapeEnded, true);
  assert.equal(result.shouldReloadRouteData, true);
  assert.equal(result.scrapeEnded, true);
});
