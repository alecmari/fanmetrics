'use strict';

// Verifies that when the underlying scraper throws a cancellation-shaped
// error (AbortError / code=CANCELLED / signal.aborted), runCommentsScrape
// finalizes the scrape_runs row as STATUS.cancelled rather than failed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-runner-cancel-'));

// Stub electron BEFORE any electron-dependent modules load.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

// Stub ./store — comments-runner requires it at module load time.
const storePath = path.resolve(__dirname, '..', 'electron', 'store.js');
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: {
    loadAccounts: () => ({
      accounts: [{
        id: 'acc-cancel',
        name: 'Cancel Test',
        platforms: { instagram: { enabled: true, username: 'handle1' } },
      }],
    }),
    getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
    loadLatestData: () => ({}),
    saveCommentData: async () => {},
  },
};

// Stub the IG comments scraper — throw a cancellation-shaped error.
const igCommentsPath = path.resolve(__dirname, '..', 'src', 'scrapers', 'instagram-comments.js');
require.cache[igCommentsPath] = {
  id: igCommentsPath,
  filename: igCommentsPath,
  loaded: true,
  exports: {
    scrapeComments: async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    },
  },
};

// Bootstrap the SQLite DB so mirror.insertRun / finishRun land in a real row.
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'comments-runner-cancel.sqlite'));
const { upsertAccount } = require('../electron/v2/write-models/accounts');
upsertAccount({ id: 'acc-cancel', name: 'Cancel Test' });

const { runCommentsScrape } = require('../electron/comments-runner');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function clearRuns() {
  getDb().prepare('DELETE FROM scrape_runs').run();
}

function latestCommentsRow() {
  // rowid is monotonic within a connection; started_at can collide at ms
  // resolution when tests run in quick succession.
  return getDb().prepare(
    "SELECT status, error_message FROM scrape_runs WHERE run_type = 'comments' ORDER BY rowid DESC LIMIT 1"
  ).get();
}

test('runCommentsScrape finalizes AbortError runs as cancelled, not failed', async () => {
  clearRuns();
  await assert.rejects(
    runCommentsScrape('acc-cancel', 'instagram', null, { parentRunId: null }),
    /aborted/,
  );
  const row = latestCommentsRow();
  assert.ok(row, 'expected a comments run row');
  assert.equal(row.status, 'cancelled');
  assert.equal(row.error_message, 'cancelled');
});

test('runCommentsScrape finalizes a pre-aborted signal as cancelled even on generic error', async () => {
  clearRuns();
  require.cache[igCommentsPath].exports.scrapeComments = async () => {
    throw new Error('generic failure');
  };
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(
    runCommentsScrape('acc-cancel', 'instagram', null, { parentRunId: null, signal: ctrl.signal }),
    /generic failure/,
  );
  const row = latestCommentsRow();
  assert.equal(row.status, 'cancelled', 'signal.aborted should mark the run cancelled');
});

test('runCommentsScrape finalizes unrelated failures as failed', async () => {
  clearRuns();
  require.cache[igCommentsPath].exports.scrapeComments = async () => {
    throw new Error('something actually broke');
  };
  await assert.rejects(
    runCommentsScrape('acc-cancel', 'instagram', null, { parentRunId: null }),
    /something actually broke/,
  );
  const row = latestCommentsRow();
  assert.equal(row.status, 'failed');
  assert.equal(row.error_message, 'something actually broke');
});

// ─────────────────────────────────────────────────────────────────────────────
// S2-P8-P2 — the activity broadcast is ONE implementation
// (COLLECTOR-CONTRACT-v1.md §15 wave P2: "extract the duplicated
// _broadcastActivityUpdate twin").
//
// Until this wave, scraper-runner.js:64-77 and comments-runner.js:43-56 each
// carried a byte-for-byte copy. Two copies of a fan-out is two chances for the
// runners to disagree — a fix applied to one and not the other would silently
// make the other runner's runs invisible in a second window.
// ─────────────────────────────────────────────────────────────────────────────

const { broadcastActivityUpdate } = require('../electron/shared/activity-broadcast');
const { CHANNELS: ACTIVITY_CHANNELS } = require('../electron/ipc-contract');

// The stubbed electron module object is shared by every module that destructured
// BrowserWindow from it, so swapping getAllWindows here is what the helper sees.
const _electronStub = require('electron');

function withWindows(wins, fn) {
  const original = _electronStub.BrowserWindow.getAllWindows;
  _electronStub.BrowserWindow.getAllWindows = () => wins;
  try { return fn(); } finally { _electronStub.BrowserWindow.getAllWindows = original; }
}

function fakeWindow({ destroyed = false, throwOnSend = false } = {}) {
  const sent = [];
  return {
    sent,
    isDestroyed: () => destroyed,
    webContents: {
      send: (channel, payload) => {
        if (throwOnSend) throw new Error('window torn down mid-broadcast');
        sent.push({ channel, payload });
      },
    },
  };
}

test('shared broadcast: pings every live window on the activity channel', () => {
  const a = fakeWindow();
  const b = fakeWindow();
  withWindows([a, b], () => broadcastActivityUpdate('finish', 'run-xyz'));
  for (const w of [a, b]) {
    assert.equal(w.sent.length, 1, 'each live window receives exactly one ping');
    assert.equal(w.sent[0].channel, ACTIVITY_CHANNELS.ACTIVITY.UPDATE);
    assert.equal(w.sent[0].payload.reason, 'finish');
    assert.equal(w.sent[0].payload.runId, 'run-xyz');
    assert.ok(w.sent[0].payload.at, 'the ping is timestamped');
  }
});

test('shared broadcast: a destroyed or throwing window never starves the others', () => {
  const dead = fakeWindow({ destroyed: true });
  const hostile = fakeWindow({ throwOnSend: true });
  const live = fakeWindow();
  withWindows([dead, hostile, live], () => broadcastActivityUpdate('start', null));
  assert.equal(dead.sent.length, 0, 'a destroyed window is skipped');
  assert.equal(hostile.sent.length, 0, 'a window that throws mid-send delivers nothing');
  assert.equal(live.sent.length, 1, 'the window AFTER the throw is still notified');
  assert.equal(live.sent[0].payload.runId, null, 'a null runId is normalised, not dropped');
});

test('shared broadcast: never throws when there is no window layer at all', () => {
  const original = _electronStub.BrowserWindow.getAllWindows;
  _electronStub.BrowserWindow.getAllWindows = () => { throw new Error('no BrowserWindow here'); };
  try {
    assert.doesNotThrow(() => broadcastActivityUpdate('finish', 'run-1'),
      'a broadcast failure must never abort the run that triggered it');
  } finally {
    _electronStub.BrowserWindow.getAllWindows = original;
  }
});

test('shared broadcast: neither runner keeps a private copy of the implementation', () => {
  const runners = ['scraper-runner.js', 'comments-runner.js'];
  for (const file of runners) {
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'electron', file), 'utf8');
    assert.ok(
      !/function\s+_broadcastActivityUpdate\s*\(/.test(src),
      `${file} must not declare its own _broadcastActivityUpdate — the twin is the defect`,
    );
    assert.ok(
      /require\(['"]\.\/shared\/activity-broadcast['"]\)/.test(src),
      `${file} must reach the broadcast through the shared module`,
    );
  }
});
