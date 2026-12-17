'use strict';

// Groover import hardening (release 3.6 — 2026-07-02):
//   Fix 1: loud catch — transaction failure is logged (not silently swallowed)
//   Fix 2: bind sanitizer — undefined/boolean params coerced before .run()
//   Fix 4: campaigns role — only satisfied by campaigns-page pathname
//
// Tests use the temp-DB fixture pattern from sync-import-groover-attribution.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-groover-harden-'));

// Stub electron so modules can require('electron-log') in a test environment.
const logMessages = [];
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Intercept electron-log to capture warn/error lines emitted during tests.
// We probe the require cache AFTER the electron stub is in place.
const electronLogPath = require.resolve('electron-log');
const _origLog = require.cache[electronLogPath];
const capturedLog = { warns: [], errors: [] };
require.cache[electronLogPath] = {
  id: electronLogPath, filename: electronLogPath, loaded: true,
  exports: {
    warn:  (...args) => capturedLog.warns.push(args.join(' ')),
    error: (...args) => capturedLog.errors.push(args.join(' ')),
    info:  () => {},
  },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const groover = require('../electron/capture/shapers/groover');
const { sanitizeBindParams } = require('../electron/v2/write-models/bind-sanitizer');

let _counter = 0;
function freshDb() {
  closeDatabase();
  capturedLog.warns.length = 0;
  capturedLog.errors.length = 0;
  _counter++;
  return bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ACCOUNT_ID = 'a622d8bb-0000-0000-0000-000000000099';

// ── Helper: build a minimal groover payload with a given state ───────────────

function buildGrooverPayload(patches = {}) {
  const state = groover.createState();
  groover.shapeDom({
    bandStats: { feedbacks: 2, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Amber Signal' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-04-01' }],
    cards: [
      { curatorName: "Don's Tunes", rawStatus: 'Feedback', body: 'Nice track.', dateRaw: 'May 10', playlistUrl: null },
    ],
    submissionId: null, submissionDetail: null, trackView: null,
    paginationTotal: 1, pathname: '/en/band/dashboard/', bandName: 'Test Artist',
    ...patches,
  }, state);
  return groover.buildPayload(state);
}

// ── Fix 2 — sanitizer unit tests ────────────────────────────────────────────

test('sanitizeBindParams: passes through safe values unchanged', () => {
  const input = { a: 'hello', b: 42, c: null, d: { nested: true } };
  const out = sanitizeBindParams(input, 'test');
  assert.deepEqual(out, input);
  assert.equal(capturedLog.warns.filter((w) => w.includes('coerced')).length, 0);
});

test('sanitizeBindParams: coerces undefined to null', () => {
  const input = { name: 'Alice', missing: undefined };
  const out = sanitizeBindParams(input, 'testFn');
  assert.equal(out.name, 'Alice');
  assert.equal(out.missing, null);
});

test('sanitizeBindParams: coerces boolean true to 1, false to 0', () => {
  const input = { active: true, paused: false, count: 5 };
  const out = sanitizeBindParams(input, 'testFn');
  assert.equal(out.active, 1);
  assert.equal(out.paused, 0);
  assert.equal(out.count, 5);
});

test('sanitizeBindParams: emits one named warn listing coerced fields', () => {
  capturedLog.warns.length = 0;
  sanitizeBindParams({ credits: undefined, paused: true, name: 'ok' }, 'upsertFoo');
  const warns = capturedLog.warns.filter((w) => w.includes('coerced'));
  assert.equal(warns.length, 1, 'exactly one warn per call');
  assert.match(warns[0], /credits\(undefined\)/, 'undefined field named');
  assert.match(warns[0], /paused\(boolean\)/, 'boolean field named');
  assert.match(warns[0], /upsertFoo/, 'label included in warn');
});

test('sanitizeBindParams: no warn when nothing is coerced', () => {
  capturedLog.warns.length = 0;
  sanitizeBindParams({ a: 'x', b: 0, c: null }, 'cleanFn');
  assert.equal(capturedLog.warns.filter((w) => w.includes('coerced')).length, 0);
});

// ── Fix 2 — commit succeeds when payload smuggles undefined/boolean ──────────

test('Fix 2: commit with boolean fields succeeds and warns about coercion', () => {
  freshDb();
  upsertAccount({ id: ACCOUNT_ID, name: 'Test Artist', platform: 'groover', username: 'testartist' });

  const payload = buildGrooverPayload();
  // Inject a boolean value into the submission to simulate a field the call
  // site passes through without || null protection. The sync-import path does
  // `feedback: s.feedback || null` which keeps `true` as-is (truthy boolean).
  // Previously this caused a SQLite TypeError; now the sanitizer coerces to 1.
  payload.submissions = payload.submissions.map((s) => ({
    ...s,
    feedback: true,   // truthy boolean — `true || null` stays `true` at call site
  }));

  const preview = buildSyncPreview(ACCOUNT_ID, payload);
  assert.ok(!preview.error, `preview should not error: ${preview.error}`);
  assert.ok(preview.token, 'token issued');

  capturedLog.warns.length = 0;
  const commit = commitSyncImport(ACCOUNT_ID, preview.token);
  assert.ok(commit.ok, `commit should succeed; errors: ${JSON.stringify(commit.errors)}`);
  assert.ok(commit.imported >= 1, 'at least one row imported');

  const coercedWarns = capturedLog.warns.filter((w) => w.includes('coerced'));
  assert.ok(coercedWarns.length > 0, 'at least one coercion warning emitted');
  const warn = coercedWarns[0];
  assert.match(warn, /feedback\(boolean\)/, 'feedback(boolean) named in warn');
  assert.match(warn, /upsertPitchSubmission/, 'label present in warn');
});

// ── Fix 1 — catch logging: transaction failure is logged loudly ──────────────

test('Fix 1: commitSyncImport returns ok:false and logs loudly when transaction throws', () => {
  freshDb();
  upsertAccount({ id: ACCOUNT_ID, name: 'Test Artist', platform: 'groover', username: 'testartist' });

  const payload = buildGrooverPayload();
  const preview = buildSyncPreview(ACCOUNT_ID, payload);
  assert.ok(preview.token, 'precondition: token issued');

  // Force a genuine SQLite throw by dropping the target table before commit.
  // withTransaction wraps the whole commit; when the INSERT fails it rolls back
  // and the exception propagates to the catch block that Fix 1 now logs loudly.
  const { getDbSafe } = require('../electron/v2/db/helpers/db-safe');
  const db = getDbSafe();
  db.exec('DROP TABLE IF EXISTS pitch_submissions');

  capturedLog.errors.length = 0;
  const commit = commitSyncImport(ACCOUNT_ID, preview.token);

  assert.ok(commit && !commit.ok, 'commit returns ok:false when transaction throws');
  assert.ok(commit.errors && commit.errors.length > 0, 'errors array is populated');
  assert.match(commit.errors[0], /Transaction failed/, 'error message in errors array');

  const errorLines = capturedLog.errors.filter((e) => e.includes('[sync-import] commit transaction FAILED'));
  assert.ok(errorLines.length > 0, 'loud error logged (Fix 1)');
  assert.match(errorLines[0], /no such table/, 'original SQLite error message present in log');
});

// ── Fix 4 — campaigns role ───────────────────────────────────────────────────

test('Fix 4: campaigns role NOT satisfied by dashboard NUXT (pathname /en/band/dashboard/)', () => {
  const state = groover.createState();
  const r = groover.shapeDom({
    bandStats: { feedbacks: 3, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Amber Signal' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-04-01' }],
    cards: [],
    pathname: '/en/band/dashboard/',
    bandName: 'Test Artist',
  }, state);

  assert.ok(!r.roles.includes('campaigns'), 'campaigns role not pushed for dashboard pathname');
  assert.ok(state.campaigns.length > 0, 'campaigns data stored in state (for fallback linkage)');
});

test('Fix 4: campaigns role IS satisfied when on the campaigns page', () => {
  const state = groover.createState();
  const r = groover.shapeDom({
    bandStats: { feedbacks: 3, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Amber Signal' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-04-01' }],
    cards: [],
    pathname: '/en/band/campaigns/',
    bandName: 'Test Artist',
  }, state);

  assert.ok(r.roles.includes('campaigns'), 'campaigns role satisfied on /en/band/campaigns/');
});

test('Fix 4: campaigns role NOT satisfied when array is empty (regardless of pathname)', () => {
  const state = groover.createState();
  const r = groover.shapeDom({
    bandStats: { feedbacks: 0, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [],
    campaigns: [],
    cards: [],
    pathname: '/en/band/campaigns/',
    bandName: 'Test Artist',
  }, state);
  assert.ok(!r.roles.includes('campaigns'), 'empty campaigns array → role not satisfied even on campaigns page');
});

test('Fix 4: _hasCampaigns flag false when state has no campaigns', () => {
  const state = groover.createState();
  // No campaigns — don't add any
  groover.shapeDom({
    bandStats: { feedbacks: 1, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Amber Signal' }],
    campaigns: [],
    cards: [
      { curatorName: 'Test Curator', rawStatus: 'Feedback', body: 'Good.', dateRaw: 'May 1', playlistUrl: null },
    ],
    pathname: '/en/band/dashboard/', bandName: 'Test Artist',
  }, state);
  const payload = groover.buildPayload(state);
  assert.equal(payload._hasCampaigns, false, '_hasCampaigns is false when no campaigns captured');
});

test('Fix 4: _hasCampaigns flag true when campaigns are in state', () => {
  const state = groover.createState();
  groover.shapeDom({
    bandStats: { feedbacks: 1, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Amber Signal' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-04-01' }],
    cards: [],
    pathname: '/en/band/dashboard/', bandName: 'Test Artist',
  }, state);
  const payload = groover.buildPayload(state);
  assert.equal(payload._hasCampaigns, true, '_hasCampaigns is true when campaigns in state');
});

// Fix 4: G5 warning in sync-import when pitches land without campaign linkage
test('Fix 4: G5 warning emitted when pitches imported with no campaigns captured', () => {
  freshDb();
  upsertAccount({ id: ACCOUNT_ID, name: 'Test Artist', platform: 'groover', username: 'testartist' });

  const state = groover.createState();
  groover.shapeDom({
    bandStats: { feedbacks: 1, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Amber Signal' }],
    campaigns: [],  // no campaigns
    cards: [
      { curatorName: 'Solo Curator', rawStatus: 'Feedback', body: 'Nice!', dateRaw: 'May 5', playlistUrl: null },
    ],
    pathname: '/en/band/dashboard/', bandName: 'Test Artist',
  }, state);
  const payload = groover.buildPayload(state);
  assert.equal(payload._hasCampaigns, false, 'precondition: no campaigns in payload');

  const preview = buildSyncPreview(ACCOUNT_ID, payload);
  assert.ok(preview.token, 'token issued');

  capturedLog.warns.length = 0;
  const commit = commitSyncImport(ACCOUNT_ID, preview.token);
  assert.ok(commit.ok, 'commit succeeds');
  assert.ok(commit.imported >= 1, 'rows imported');
  const g5Warns = capturedLog.warns.filter((w) => w.includes('without track links'));
  assert.ok(g5Warns.length > 0, 'G5 warning emitted when no campaigns');
  assert.match(g5Warns[0], /Campaigns page/, 'G5 warning mentions Campaigns page');
});

test('Fix 4: no G5 warning when campaigns were captured', () => {
  freshDb();
  upsertAccount({ id: ACCOUNT_ID, name: 'Test Artist', platform: 'groover', username: 'testartist' });

  // Use dashboard pathname — campaigns data in state, _hasCampaigns=true
  const payload = buildGrooverPayload({ pathname: '/en/band/dashboard/' });
  assert.equal(payload._hasCampaigns, true, 'precondition: campaigns captured');

  const preview = buildSyncPreview(ACCOUNT_ID, payload);
  assert.ok(preview.token, 'token issued');

  capturedLog.warns.length = 0;
  const commit = commitSyncImport(ACCOUNT_ID, preview.token);
  assert.ok(commit.ok, 'commit succeeds');
  const g5Warns = capturedLog.warns.filter((w) => w.includes('without track links'));
  assert.equal(g5Warns.length, 0, 'no G5 warning when campaigns were available');
});

// ── Panel failure state (Fix 3) ──────────────────────────────────────────────
// capture-host.js runs in the Electron main process and wires IPC / panelView /
// WebContentsView — none of which are available in a plain node:test environment.
// The markImported() change (capture-session.js) is unit-testable; the IPC wiring
// that calls it is not (no headless Electron harness). Verified manually against
// the live panel: the error banner ("Import FAILED — nothing was saved: ...") now
// appears when commitSyncImport returns ok:false.
test('Fix 3 (note): capture-session markImported called for ok:false result — panel renders error banner', () => {
  // CaptureRun.markImported already exists; we confirm it stores ok:false results
  // correctly (lifecycle stays 'running', _importResult has the error field).
  const { CaptureRun } = require('../electron/capture/capture-session');
  const run = new CaptureRun('groover', { accountId: ACCOUNT_ID, runId: 'test-run' });
  const fakeFailResult = {
    ok: false,
    error: 'Import FAILED — nothing was saved: Transaction failed: test error. You can retry Finish & Import.',
    imported: 0, updated: 0, skipped: 0, errors: ['Transaction failed: test error'],
  };
  run.markImported(fakeFailResult);
  const status = run.getStatus();
  assert.equal(status.state, 'running', 'lifecycle stays running after ok:false');
  assert.equal(status.importResult && status.importResult.ok, false, 'importResult.ok is false');
  assert.match(status.importResult.error, /Import FAILED/, 'error message in importResult');
});
