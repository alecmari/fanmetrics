'use strict';

// The activity read model surfaces in-flight COMMENT scrapes separately from
// top-level platform runs. Comment runs are child runs (parentRunId set) and
// are intentionally excluded from `inFlight` (so the activity-pill count stays
// honest — see activity-inflight-grouping.test.js); they must instead appear in
// `commentsInFlight` so the UI can show a distinct "scraping comments" phase and
// refresh the dashboard a second time when the comment pass lands.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-comments-inflight-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { insertRun, finishRun, RUN_TYPE, STATUS } = require('../electron/v2/write-models/scrape-runs');
const { loadActivity } = require('../electron/v2/read-models/activity-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('a running comments run surfaces in commentsInFlight, not inFlight', () => {
  freshDb();
  upsertAccount({ id: 'acc-c1', name: 'Comment Phase' });

  // Top-level platform run (no parentRunId) — the post/profile scrape.
  insertRun({
    id: 'run-ig-post',
    accountId: 'acc-c1',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString(),
  });
  // Child comments run spawned under the post run.
  insertRun({
    id: 'run-ig-comments',
    accountId: 'acc-c1',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    runType: RUN_TYPE.comments,
    startedAt: new Date().toISOString(),
    meta: { parentRunId: 'run-ig-post' },
  });

  const activity = loadActivity();
  const inFlightIds = activity.inFlight.map((r) => r.id);
  const commentIds = activity.commentsInFlight.map((r) => r.id);

  // The platform post run is the only top-level in-flight job.
  assert.deepEqual(inFlightIds, ['run-ig-post']);
  // The comment run is surfaced separately and NOT double-counted in inFlight.
  assert.deepEqual(commentIds, ['run-ig-comments']);
  assert.ok(!inFlightIds.includes('run-ig-comments'), 'comment run must not appear in inFlight');

  // The comments entry carries enough to scope it to the artist in the renderer.
  const comment = activity.commentsInFlight[0];
  assert.equal(comment.accountId, 'acc-c1');
  assert.equal(comment.runType, RUN_TYPE.comments);
  assert.equal(comment.basePlatform, 'instagram');
});

test('the comments-only phase: platform run finished, comment run still running', () => {
  freshDb();
  upsertAccount({ id: 'acc-c2', name: 'Trailing Comments' });

  insertRun({
    id: 'run-tt-post',
    accountId: 'acc-c2',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString(),
  });
  insertRun({
    id: 'run-tt-comments',
    accountId: 'acc-c2',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    runType: RUN_TYPE.comments,
    startedAt: new Date().toISOString(),
    meta: { parentRunId: 'run-tt-post' },
  });
  // Post phase completes; comments keep running (the observed "long tail").
  finishRun({ id: 'run-tt-post', status: STATUS.success, finishedAt: new Date().toISOString() });

  const activity = loadActivity();
  // No top-level platform job is in flight anymore...
  assert.deepEqual(activity.inFlight.map((r) => r.id), []);
  // ...but the comment pass is still in flight — this is what keeps the UI from
  // looking "idle"/"done" during the trailing comment scrape.
  assert.deepEqual(activity.commentsInFlight.map((r) => r.id), ['run-tt-comments']);
});

test('a finished comments run drops out of commentsInFlight', () => {
  freshDb();
  upsertAccount({ id: 'acc-c3', name: 'Comments Done' });

  insertRun({
    id: 'run-fb-comments',
    accountId: 'acc-c3',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    runType: RUN_TYPE.comments,
    startedAt: new Date().toISOString(),
    meta: { parentRunId: 'run-fb-post' },
  });
  let activity = loadActivity();
  assert.deepEqual(activity.commentsInFlight.map((r) => r.id), ['run-fb-comments']);

  // Once the comment pass completes, it leaves commentsInFlight — this edge is
  // exactly what triggers the renderer's second dashboard refresh.
  finishRun({ id: 'run-fb-comments', status: STATUS.success, finishedAt: new Date().toISOString() });
  activity = loadActivity();
  assert.deepEqual(activity.commentsInFlight.map((r) => r.id), []);
});

test('platformsInFlight contains running per-platform post scrapes, not the umbrella or comments', () => {
  freshDb();
  upsertAccount({ id: 'acc-p1', name: 'Platform Phase' });

  // Bulk umbrella run — top-level, NO platform_key. It lingers in 'running'
  // through the whole fan-out (including comments) and must NOT count as a
  // platform scrape, or the comments-only phase could never be detected.
  insertRun({
    id: 'run-bulk', accountId: 'acc-p1', platformKey: null, basePlatform: null,
    runType: RUN_TYPE.bulk, startedAt: new Date().toISOString(),
  });
  // A per-platform post scrape (child of the bulk) — still running.
  insertRun({
    id: 'run-ig-post', accountId: 'acc-p1', platformKey: 'instagram', basePlatform: 'instagram',
    runType: RUN_TYPE.dashboard, startedAt: new Date().toISOString(), meta: { parentRunId: 'run-bulk' },
  });
  // Its comment child — must not count as a platform scrape.
  insertRun({
    id: 'run-ig-comments', accountId: 'acc-p1', platformKey: 'instagram', basePlatform: 'instagram',
    runType: RUN_TYPE.comments, startedAt: new Date().toISOString(), meta: { parentRunId: 'run-ig-post' },
  });

  let activity = loadActivity();
  assert.deepEqual(activity.platformsInFlight.map((r) => r.id), ['run-ig-post'],
    'only the per-platform post scrape counts as a platform-in-flight');

  // Post scrape finishes; the bulk umbrella + the comment run keep running.
  finishRun({ id: 'run-ig-post', status: STATUS.success, finishedAt: new Date().toISOString() });
  activity = loadActivity();
  // The platform phase is now empty even though the bulk run is still 'running'.
  assert.deepEqual(activity.platformsInFlight.map((r) => r.id), [],
    'a finished platform scrape leaves platformsInFlight (bulk umbrella does not keep it alive)');
  assert.deepEqual(activity.commentsInFlight.map((r) => r.id), ['run-ig-comments']);
  // Bulk umbrella is still the only top-level in-flight job.
  assert.deepEqual(activity.inFlight.map((r) => r.id), ['run-bulk']);
});

test('empty database returns empty commentsInFlight and platformsInFlight arrays', () => {
  freshDb();
  const activity = loadActivity();
  assert.ok(Array.isArray(activity.commentsInFlight));
  assert.equal(activity.commentsInFlight.length, 0);
  assert.ok(Array.isArray(activity.platformsInFlight));
  assert.equal(activity.platformsInFlight.length, 0);
  assert.deepEqual(activity.inFlight, []);
});
