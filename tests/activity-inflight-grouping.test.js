'use strict';

// Activity pill must count LOGICAL top-level jobs. A bulk scrape spawns
// per-platform child runs (parentRunId set) and each of those may spawn a
// comments child run — without lineage filtering these would triple-count.
//
// We verify loadActivity().inFlight only surfaces rows where meta_json has
// no parentRunId.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-inflight-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { insertRun, RUN_TYPE } = require('../electron/v2/write-models/scrape-runs');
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

test('loadActivity.inFlight omits runs that carry a parentRunId', () => {
  freshDb();
  upsertAccount({ id: 'acc-a1', name: 'Parent Counter' });

  // One top-level bulk run
  insertRun({
    id: 'run-bulk-parent',
    accountId: 'acc-a1',
    platformKey: 'bulk',
    basePlatform: 'bulk',
    runType: RUN_TYPE.bulk,
    startedAt: new Date().toISOString(),
  });
  // Two platform-level child runs spawned under the bulk
  insertRun({
    id: 'run-ig-child',
    accountId: 'acc-a1',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString(),
    meta: { parentRunId: 'run-bulk-parent' },
  });
  insertRun({
    id: 'run-tt-child',
    accountId: 'acc-a1',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString(),
    meta: { parentRunId: 'run-bulk-parent' },
  });
  // A grandchild comments run under one of those children
  insertRun({
    id: 'run-ig-comments',
    accountId: 'acc-a1',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    runType: RUN_TYPE.comments,
    startedAt: new Date().toISOString(),
    meta: { parentRunId: 'run-ig-child' },
  });

  const activity = loadActivity();
  const ids = activity.inFlight.map((r) => r.id);
  assert.deepEqual(ids, ['run-bulk-parent'], 'only the lineage root should count');
  assert.equal(activity.inFlight.length, 1);
  // `runs` list is unfiltered — all four still appear there for debugging
  assert.equal(activity.runs.length, 4);
});

test('loadActivity.inFlight surfaces multiple independent top-level runs', () => {
  freshDb();
  upsertAccount({ id: 'acc-a2', name: 'Two Parents' });
  insertRun({
    id: 'run-top-A',
    accountId: 'acc-a2',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString(),
  });
  insertRun({
    id: 'run-top-B',
    accountId: 'acc-a2',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    runType: RUN_TYPE.dashboard,
    startedAt: new Date().toISOString(),
  });
  const activity = loadActivity();
  const ids = activity.inFlight.map((r) => r.id).sort();
  assert.deepEqual(ids, ['run-top-A', 'run-top-B']);
});
