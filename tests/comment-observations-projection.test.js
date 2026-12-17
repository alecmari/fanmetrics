'use strict';

// ---------------------------------------------------------------------------
// PHASE 3 — the comments→observations projection
// (electron/v2/ingest/comment-observations.js).
//
// What is pinned here:
//
//   1. WRITER GATE — a pull-only device mints 0 rows and enqueues 0 outbox ops;
//      an unresolvable wiring and an empty org both refuse.
//   2. HAPPY PATH — one observation per comment, `value = 1`,
//      `value_kind = 'presence'`, `quality_detail` parses to EXACTLY
//      {k,a,t,p,ts} with no likes/replies key, and every `dedup_key` equals an
//      INDEPENDENTLY computed `deriveDedupKey`.
//   3. UNSTABLE IDS — a `syn:`-prefixed comment id mints nothing and is counted
//      in `skippedUnstableIds` (the capture clock is inside the id).
//   3b. POST REFERENCE — the post id in the payload, the `metric_key` and the
//      `source_row_ref` is the PLATFORM's `posts.external_post_id`, resolved
//      through the JOIN, never `comments.external_post_id` (a device-local
//      rowid); an unresolvable post mints nothing and is counted in
//      `skippedUnresolvedPosts`.
//   4. REPLAY — a second identical call writes nothing and enqueues nothing.
//   5. TRUNCATION — a >500-character comment stores exactly 500 chars + tr:true.
//   6. MINT CAP — enforced, reported as `capped`, and still `ok: true`.
//   7. TWO TIMESTAMPS — `captured_at` is the comment snapshot's `saved_at`, and
//      rows from any other `captured_at` are not projected.
//   8. DEGENERATE INPUT / UNRESOLVED SUBJECT / THROWING WRITE MODEL.
//   9. RUNNER LEVEL — a throwing projection leaves the run successful, leaves
//      `meta.commentsFailed` untouched, and still calls `mirrorFinishRun`.
//  10. STORE CONTRACT — `saveCommentData` returns `{ filePath, snapshot }` with
//      a Z-anchored `saved_at`.
//
// All offline. No network, no Electron runtime, no browser.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { deriveDedupKey, derivePeriodBucket } = require('../src/shared/dedup-key');
const { deriveIdentity } = require('../src/shared/identity-census');
const {
  projectCommentObservations,
  MINT_CAP_PER_RUN,
  MAX_TEXT_CHARS,
  COLLECTOR_ID,
} = require('../electron/v2/ingest/comment-observations');

// ── Harness (tests/post-metric-observations-projection.test.js:47-63) ─────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-observations-'));
let dbCounter = 0;

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `proj-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  seedAccount(db);
  return db;
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const ACCOUNT_ID = 'acc-p3-0001';
const SLOT = 'instagram_2';
const BASE = 'instagram';
const HANDLE = 'greendoor';
const ORG_ID = 'org-p3-0001';
const DEVICE_ID = 'device-p3-writer';
// The COMMENT snapshot's clock (`saved_at`), which is what this lane keys on.
const SAVED_AT = '2026-08-03T12:00:07.412Z';
// The POST snapshot's clock — deliberately different, and never used here.
const SCRAPED_AT = '2026-08-03T12:00:00.000Z';
const OTHER_SAVED_AT = '2026-08-01T09:00:00.000Z';
const PERIOD_BUCKET = derivePeriodBucket(SAVED_AT);

const ACCOUNT = Object.freeze({
  id: ACCOUNT_ID,
  name: 'Green Door Artists',
  platforms: { [SLOT]: { enabled: true, username: HANDLE } },
});

const SUBJECT_REF = deriveIdentity(ACCOUNT_ID, ACCOUNT.name, SLOT, ACCOUNT.platforms[SLOT]).subject_ref;

const POST_A = 'ig-post-a';
const POST_B = 'ig-post-b';

function seedAccount(db) {
  db.prepare(
    'INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)',
  ).run(ACCOUNT_ID, ACCOUNT.name, SAVED_AT, SAVED_AT);
}

/** Insert (or find) the `posts` row that carries the PLATFORM's post id. */
function seedPost(db, externalPostId) {
  const existing = db.prepare(
    'SELECT id FROM posts WHERE account_id = ? AND platform_key = ? AND external_post_id = ?',
  ).get(ACCOUNT_ID, SLOT, externalPostId);
  if (existing) return existing.id;
  db.prepare(`
    INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(ACCOUNT_ID, SLOT, BASE, externalPostId, `${SLOT}:${externalPostId}`, SAVED_AT);
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

/**
 * Insert one comment the way `mirrorComments` → `upsertComments` really does:
 * `post_id` is the RESOLVED posts rowid, and `comments.external_post_id` is the
 * write model's dedup reference — `String(rowid)`, i.e. a DEVICE-LOCAL value,
 * which is exactly why the projection must resolve the platform id through the
 * JOIN instead of reading that column.
 *
 * `over.postId === null` reproduces an unresolved comment (the mirror's
 * resolver found no post row): `post_id` NULL and the scraper's wrapper id left
 * in `external_post_id`.
 */
function seedComment(db, externalPostId, externalCommentId, over = {}) {
  const resolvedPostId = 'postId' in over ? over.postId : seedPost(db, externalPostId);
  const dedupRef = resolvedPostId != null ? String(resolvedPostId) : (externalPostId || '');
  db.prepare(`
    INSERT INTO comments
      (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id,
       author_name, text, posted_at, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    over.accountId || ACCOUNT_ID,
    over.platformKey || SLOT,
    BASE,
    resolvedPostId,
    externalCommentId,
    'dedupRef' in over ? over.dedupRef : dedupRef,
    'author' in over ? over.author : `fan-${externalCommentId}`,
    'text' in over ? over.text : `nice track ${externalCommentId}`,
    'postedAt' in over ? over.postedAt : '2026-08-02T18:30:00.000Z',
    over.capturedAt || SAVED_AT,
  );
  return resolvedPostId;
}

/** Three comments across two posts, all from THIS capture. */
function seedDefaultCapture(db) {
  seedComment(db, POST_A, 'c-a1');
  seedComment(db, POST_A, 'c-a2');
  seedComment(db, POST_B, 'c-b1');
}

const EXPECTED_KEYS = [
  `comment:${POST_A}:c-a1`,
  `comment:${POST_A}:c-a2`,
  `comment:${POST_B}:c-b1`,
].sort();

function commentsSnapshot(over = {}) {
  return { saved_at: SAVED_AT, ...over };
}

function writerWiring() {
  return () => ({
    settings: {},
    orgId: ORG_ID,
    deviceId: DEVICE_ID,
    installId: DEVICE_ID,
    adminWriterDeviceId: DEVICE_ID,
  });
}

function pullOnlyWiring() {
  return () => ({
    settings: {},
    orgId: ORG_ID,
    deviceId: DEVICE_ID,
    installId: DEVICE_ID,
    // No designation: absent promotes nobody.
    adminWriterDeviceId: null,
  });
}

function project(db, opts = {}, inputOver = {}) {
  return projectCommentObservations({
    accountId: ACCOUNT_ID,
    platform: SLOT,
    basePlatform: BASE,
    account: ACCOUNT,
    commentsSnapshot: commentsSnapshot(),
    runId: 'run-p3-0001',
    ...inputOver,
  }, { db, _resolveWiring: writerWiring(), ...opts });
}

function counts(db) {
  return {
    observations: db.prepare('SELECT COUNT(*) AS n FROM observations').get().n,
    outbox: db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n,
  };
}

function silenceWarn(fn) {
  const log = require('electron-log');
  const origWarn = log.warn;
  log.warn = () => {};
  try { return fn(); } finally { log.warn = origWarn; }
}

// ── 1. Writer gate ────────────────────────────────────────────────────────────

test('P3 gate: a pull-only device mints 0 observations and 0 outbox operations', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const res = project(db, { _resolveWiring: pullOnlyWiring() });

  assert.equal(res.ok, true, 'a refusal is a no-op, not a failure');
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'E_PROJ_NOT_WRITER');
  assert.equal(res.minted, 0);
  assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
  db.close();
});

test('P3 gate: an unresolvable wiring and an empty org both refuse', () => {
  for (const wiring of [() => null, () => ({ orgId: '', deviceId: DEVICE_ID, adminWriterDeviceId: DEVICE_ID })]) {
    const db = freshDb();
    seedDefaultCapture(db);
    const res = project(db, { _resolveWiring: wiring });
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'E_PROJ_NOT_WRITER');
    assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
    db.close();
  }
});

// ── 2. Happy path + the ruled payload ─────────────────────────────────────────

test('P3 happy path: one presence observation per comment, keys re-derive independently', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const res = project(db);

  assert.equal(res.ok, true);
  assert.equal(res.minted, EXPECTED_KEYS.length);
  assert.equal(res.duplicate, 0);
  assert.equal(res.skippedSubjects, 0);
  assert.equal(res.skippedUnstableIds, 0);
  assert.equal(res.skippedUnresolvedPosts, 0);
  assert.equal(res.truncated, 0);
  assert.equal(res.capped, 0);
  assert.equal(res.failed, 0);

  const rows = db.prepare('SELECT * FROM observations ORDER BY metric_key').all();
  assert.deepEqual(rows.map(r => r.metric_key), EXPECTED_KEYS);

  for (const row of rows) {
    // Recomputed from the six Option-A components with no reference to what the
    // module produced.
    const expectedKey = deriveDedupKey({
      subject_kind: 'platform_account',
      subject_ref: SUBJECT_REF,
      metric: row.metric_key,
      period_kind: 'day',
      period_bucket: PERIOD_BUCKET,
      collector_id: COLLECTOR_ID,
    });
    assert.equal(row.dedup_key, expectedKey, `${row.metric_key} dedup_key must match the independent derivation`);
    assert.equal(row.period_bucket, PERIOD_BUCKET);
    assert.equal(row.period_kind, 'day');
    assert.equal(row.subject_type, 'platform_account');
    assert.equal(row.subject_id, ACCOUNT_ID);
    assert.equal(row.subject_ref, SUBJECT_REF, 'the subject is the ACCOUNT ref, never a per-comment subject');
    assert.ok(SUBJECT_REF.startsWith('acct:'), 'the account ref is the resolved acct: form');
    assert.equal(row.platform_key, SLOT, 'platform_key is the SLOT, not the base platform');
    assert.equal(row.org_id, ORG_ID);
    assert.equal(row.value, 1, 'a comment row asserts presence, not a magnitude');
    assert.equal(row.value_kind, 'presence');
    assert.equal(row.collector_id, COLLECTOR_ID);
    assert.equal(row.collector_kind, 'dom_scrape');
    assert.equal(row.quality_kind, 'rounded');
    assert.equal(row.captured_at, SAVED_AT, 'captured_at is the COMMENT snapshot clock');
    assert.notEqual(row.captured_at, SCRAPED_AT, 'and never the post snapshot clock');
    assert.equal(row.absent_reason, null, 'Phase 3 mints no absent_reason rows');
    assert.equal(row.sync_eligibility, 'eligible');

    const [, externalPostId, externalCommentId] = row.metric_key.split(':');
    assert.equal(
      row.source_row_ref,
      `comments:${ACCOUNT_ID}:${SLOT}:${externalPostId}:${externalCommentId}:utcday:${PERIOD_BUCKET}`,
    );

    // The OWNER-RULED payload: exactly {k,a,t,p,ts} and nothing else.
    const payload = JSON.parse(row.quality_detail);
    assert.deepEqual(Object.keys(payload), ['k', 'a', 't', 'p', 'ts'],
      'exactly the five ruled keys, in the ruled order, with no tr on an untruncated payload');
    assert.equal(payload.k, 'comment');
    assert.equal(payload.a, `fan-${externalCommentId}`);
    assert.equal(payload.t, `nice track ${externalCommentId}`);
    assert.equal(payload.p, externalPostId);
    assert.equal(payload.ts, '2026-08-02T18:30:00.000Z');
    for (const forbidden of ['likes', 'replies', 'like_count', 'diggCount', 'user', 'url', 'id']) {
      assert.ok(!(forbidden in payload), `the payload carries no "${forbidden}" key`);
    }
  }

  // Every minted row produced exactly one outbox insert operation.
  assert.equal(counts(db).outbox, EXPECTED_KEYS.length);
  db.close();
});

test('P3 payload: a null author / null text / null posted_at survive as JSON null', () => {
  const db = freshDb();
  seedComment(db, POST_A, 'c-a1', { author: null, text: null, postedAt: null });
  const res = project(db);

  assert.equal(res.minted, 1);
  const payload = JSON.parse(
    db.prepare('SELECT quality_detail FROM observations').get().quality_detail,
  );
  assert.deepEqual(payload, { k: 'comment', a: null, t: null, p: POST_A, ts: null });
  db.close();
});

// ── 3. Unstable (synthesized) ids ─────────────────────────────────────────────

test('P3: a syn:-prefixed comment id mints nothing and is counted', () => {
  const db = freshDb();
  seedComment(db, POST_A, 'c-a1');
  // Exactly what synthesize-comment-id.js mints when a scraper gave no id: the
  // CAPTURE CLOCK is inside the identity, so it can never dedup.
  seedComment(db, POST_A, `syn:${POST_A}:0:${SAVED_AT}`);

  const res = project(db);
  assert.equal(res.ok, true);
  assert.equal(res.minted, 1, 'only the comment with a platform-stable id');
  assert.equal(res.skippedUnstableIds, 1);

  const keys = db.prepare('SELECT metric_key FROM observations').all().map(r => r.metric_key);
  assert.deepEqual(keys, [`comment:${POST_A}:c-a1`]);
  assert.ok(!keys.some(k => k.includes('syn:')), 'no synthesized id ever reaches a metric_key');
  assert.equal(counts(db).outbox, 1, 'and no outbox operation is minted for it either');
  db.close();
});

// ── 3b. The post reference is the PLATFORM's post id ──────────────────────────

test('P3: a comment whose post_id is NULL mints nothing and is counted as unresolved', () => {
  const db = freshDb();
  seedComment(db, POST_A, 'c-a1');
  // The mirror's resolver found no `posts` row for this comment's wrapper id,
  // so `post_id` is NULL and only the scraper's wrapper id survives in the
  // dedup column. There is no platform post id to publish.
  seedComment(db, POST_B, 'c-orphan', { postId: null });

  const res = silenceWarn(() => project(db));
  assert.equal(res.ok, true);
  assert.equal(res.minted, 1, 'only the comment whose post resolved');
  assert.equal(res.skippedUnresolvedPosts, 1);
  assert.equal(res.skippedUnstableIds, 0);

  const keys = db.prepare('SELECT metric_key FROM observations').all().map(r => r.metric_key);
  assert.deepEqual(keys, [`comment:${POST_A}:c-a1`]);
  assert.equal(counts(db).outbox, 1, 'and no outbox operation is minted for the orphan either');
  db.close();
});

test('P3: comments.external_post_id holds a rowid, but the JOIN publishes the PLATFORM id', () => {
  const db = freshDb();
  const rowid = seedComment(db, POST_A, 'c-a1');

  // Precondition: the comments table really does carry the device-local rowid
  // in its own external_post_id column — the value this lane must NOT publish.
  const stored = db.prepare('SELECT external_post_id, post_id FROM comments').get();
  assert.equal(stored.external_post_id, String(rowid));
  assert.equal(stored.post_id, rowid);
  assert.notEqual(stored.external_post_id, POST_A, 'the fixture is only meaningful if the two differ');

  const res = project(db);
  assert.equal(res.minted, 1);

  const row = db.prepare('SELECT metric_key, source_row_ref, quality_detail FROM observations').get();
  assert.equal(row.metric_key, `comment:${POST_A}:c-a1`, 'metric_key carries the PLATFORM post id');
  assert.equal(
    row.source_row_ref,
    `comments:${ACCOUNT_ID}:${SLOT}:${POST_A}:c-a1:utcday:${PERIOD_BUCKET}`,
    'source_row_ref carries the PLATFORM post id',
  );
  assert.equal(JSON.parse(row.quality_detail).p, POST_A, 'the payload p carries the PLATFORM post id');

  // No device-local rowid leaks into any published identity field.
  for (const field of [row.metric_key, row.source_row_ref, row.quality_detail]) {
    assert.ok(!field.includes(`:${String(rowid)}:`), 'no rowid appears in a published identity');
  }
  db.close();
});

// ── 4. Replay ─────────────────────────────────────────────────────────────────

test('P3 replay: a second identical projection writes nothing and enqueues nothing', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const first = project(db);
  assert.equal(first.minted, EXPECTED_KEYS.length);
  const after = counts(db);

  const second = project(db);
  assert.equal(second.ok, true);
  assert.equal(second.minted, 0, 'a replay mints nothing');
  assert.equal(second.duplicate, EXPECTED_KEYS.length, 'a replay takes the duplicate branch');
  assert.deepEqual(counts(db), after, 'observations and sync_outbox are both unchanged');
  db.close();
});

// ── 5. Truncation ─────────────────────────────────────────────────────────────

test('P3 truncation: a >500-character comment stores exactly 500 chars and says so', () => {
  const db = freshDb();
  const long = 'x'.repeat(MAX_TEXT_CHARS + 137);
  seedComment(db, POST_A, 'c-a1', { text: long });
  seedComment(db, POST_B, 'c-b1', { text: 'y'.repeat(MAX_TEXT_CHARS) });

  const res = project(db);
  assert.equal(res.ok, true);
  assert.equal(res.minted, 2);
  assert.equal(res.truncated, 1, 'exactly the over-length comment is counted');
  assert.equal(MAX_TEXT_CHARS, 500);

  const cut = JSON.parse(
    db.prepare('SELECT quality_detail FROM observations WHERE metric_key = ?')
      .get(`comment:${POST_A}:c-a1`).quality_detail,
  );
  assert.equal(cut.t.length, 500);
  assert.equal(cut.tr, true);
  assert.deepEqual(Object.keys(cut), ['k', 'a', 't', 'p', 'ts', 'tr'], 'tr is appended LAST');

  // Exactly 500 characters is NOT truncation, so it carries no tr claim.
  const exact = JSON.parse(
    db.prepare('SELECT quality_detail FROM observations WHERE metric_key = ?')
      .get(`comment:${POST_B}:c-b1`).quality_detail,
  );
  assert.equal(exact.t.length, 500);
  assert.ok(!('tr' in exact), 'a text that exactly fits is not marked truncated');
  db.close();
});

// ── 6. Mint cap ───────────────────────────────────────────────────────────────

test('P3: the mint cap is its own constant, enforced, and reported', () => {
  // 300 is a per-run BUDGET, not a size rescue: the worst legitimate case is
  // ~20 chased posts × ~200 comments = ~4000 rows, and a 500-character row is
  // orders of magnitude under the sync envelope's per-operation
  // MAX_PAYLOAD_BYTES. See "THE CAP IS A BUDGET" in comment-observations.js.
  assert.equal(MINT_CAP_PER_RUN, 300, 'Phase 3 carries its OWN per-run budget');
  const phase1 = require('../electron/v2/ingest/scrape-observations');
  const phase2 = require('../electron/v2/ingest/post-metric-observations');
  assert.notEqual(MINT_CAP_PER_RUN, phase1.MINT_CAP_PER_RUN, 'the three lanes are tuned independently');
  assert.notEqual(MINT_CAP_PER_RUN, phase2.MINT_CAP_PER_RUN, 'the three lanes are tuned independently');

  const db = freshDb();
  seedDefaultCapture(db);
  const res = silenceWarn(() => project(db, { _cap: 2 }));

  assert.equal(res.ok, true, 'reaching the budget is not a failure');
  assert.equal(res.minted, 2);
  assert.equal(res.capped, EXPECTED_KEYS.length - 2);
  assert.equal(counts(db).observations, 2);

  // Cap-survivor identity is deterministic, not incidental: COMMENT_ROWS_SQL
  // orders by the JOINED `posts.external_post_id`, then `external_comment_id`,
  // (never the comments table's own rowid-bearing column) so the survivors of a
  // cap:2 run are always POST_A's two comments — recomputed here independently
  // of the module, so a change to the ordering breaks this assertion instead of
  // passing by coincidence.
  const survivingKeys = db.prepare('SELECT metric_key FROM observations ORDER BY metric_key').all()
    .map(r => r.metric_key);
  assert.deepEqual(survivingKeys, [`comment:${POST_A}:c-a1`, `comment:${POST_A}:c-a2`]);
  db.close();
});

// ── 7. Two timestamps per run ─────────────────────────────────────────────────

test('P3 two clocks: rows from another captured_at are not projected, and scraped_at selects nothing', () => {
  const db = freshDb();
  seedComment(db, POST_A, 'c-a1');
  // The SAME comment ids from an EARLIER capture, with text that would be
  // obvious if it leaked.
  seedComment(db, POST_A, 'c-old', { text: 'LEAKED FROM AN EARLIER CAPTURE', capturedAt: OTHER_SAVED_AT });

  const res = project(db);
  assert.equal(res.minted, 1, 'only THIS capture\'s comment');
  const rows = db.prepare('SELECT metric_key, captured_at, quality_detail FROM observations').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].captured_at, SAVED_AT);
  assert.ok(!rows[0].quality_detail.includes('LEAKED'), 'the earlier capture was never projected');

  // The post snapshot's clock names no comment rows at all: conflating the two
  // timestamps produces an empty projection, not a wrong one.
  const wrongClock = project(db, {}, { commentsSnapshot: { saved_at: SCRAPED_AT } });
  assert.equal(wrongClock.ok, true);
  assert.equal(wrongClock.skipped, true);
  assert.equal(wrongClock.reason, 'no_comments');
  db.close();
});

// ── 8. Unresolved subject / throwing accept / degenerate input ────────────────

test('P3: an unresolved subject mints nothing and logs exactly once', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const warnings = [];
  const log = require('electron-log');
  const origWarn = log.warn;
  log.warn = (...args) => { warnings.push(args); };
  try {
    const res = project(db, {}, {
      // No username, no externalId, no URL: nothing to derive an identity from.
      account: { id: ACCOUNT_ID, name: 'Green Door Artists', platforms: { [SLOT]: { enabled: true } } },
    });

    assert.equal(res.ok, true);
    assert.equal(res.minted, 0);
    assert.equal(res.skippedSubjects, 1);
    assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
    assert.equal(warnings.length, 1, 'exactly one structured warn per call, not one per comment');
    assert.equal(warnings[0][1].accountId, ACCOUNT_ID);
    assert.equal(warnings[0][1].platformKey, SLOT);
    assert.equal(typeof warnings[0][1].unresolved_reason, 'string');
    assert.ok(Array.isArray(warnings[0][1].candidate_fields));
  } finally {
    log.warn = origWarn;
    db.close();
  }
});

test('P3: a throwing acceptObservation yields a non-throwing ok:false envelope', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const res = silenceWarn(() => project(db, {
    _acceptObservation: () => { throw new Error('Simulated write-model failure'); },
  }));

  assert.equal(res.ok, false);
  assert.equal(res.reason, 'E_PROJ_ACCEPT_FAILED');
  assert.equal(res.minted, 0);
  assert.equal(res.failed, EXPECTED_KEYS.length, 'every attempted comment failed');
  assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
  db.close();
});

test('P3 envelope: a mid-loop failure is reported, not swallowed', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const { acceptObservation } = require('../electron/v2/write-models/observations');
  let calls = 0;
  const res = silenceWarn(() => project(db, {
    _acceptObservation: (draft, options) => {
      calls += 1;
      if (calls === 2) throw new Error('Simulated mid-loop write-model failure');
      return acceptObservation(draft, options);
    },
  }));

  assert.equal(res.ok, false);
  assert.equal(res.failed, 1, 'exactly the one throwing comment is counted');
  assert.equal(res.minted, EXPECTED_KEYS.length - 1, 'the surviving comments still minted');
  db.close();
});

test('P3: degenerate inputs no-op rather than throw', () => {
  for (const snapshot of [undefined, null, {}]) {
    const res = projectCommentObservations({
      accountId: ACCOUNT_ID,
      platform: SLOT,
      account: ACCOUNT,
      commentsSnapshot: snapshot,
    }, { _resolveWiring: writerWiring() });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);
    assert.equal(res.minted, 0);
  }
  assert.doesNotThrow(() => projectCommentObservations(undefined));
  assert.doesNotThrow(() => projectCommentObservations({}, {}));

  // A capture with no comment rows at all is a skip, not a failure.
  const db = freshDb();
  const res = project(db);
  assert.equal(res.ok, true);
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'no_comments');
  db.close();
});

// ── 10. Store contract ────────────────────────────────────────────────────────
// `saveCommentData` must hand back the persisted snapshot, because its
// `saved_at` is the only key that isolates this capture's `comments` rows.

test('P3 store contract: saveCommentData returns { filePath, snapshot } with a Z-anchored saved_at', async () => {
  const userData = fs.mkdtempSync(path.join(TEST_BASE, 'userdata-'));
  const origResolve = Module._resolveFilename;
  const origLoad = Module._load;
  const electronStub = { app: { getPath: () => userData } };
  Module._resolveFilename = function patched(request, parent, ...rest) {
    if (request === 'electron') return request;
    return origResolve.call(this, request, parent, ...rest);
  };
  Module._load = function patched(request, parent, ...rest) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, ...rest);
  };

  const stub = (relative, exports) => {
    const resolved = require.resolve(path.join('..', relative));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
    return resolved;
  };

  const touched = [];
  let mirroredSnapshot = null;
  touched.push(stub('electron/store/accounts-store', { isTombstoned: () => false }));
  touched.push(stub('electron/v2/ingest/comments-mirror', {
    mirrorComments: (_accountId, _platform, snapshot) => { mirroredSnapshot = snapshot; },
  }));

  const storePath = require.resolve('../electron/store/comments-store');
  delete require.cache[storePath];
  try {
    const { saveCommentData } = require('../electron/store/comments-store');
    const receipt = await saveCommentData(ACCOUNT_ID, SLOT, { posts: [], totalComments: 0 });

    assert.ok(receipt && typeof receipt === 'object', 'the receipt is an object, not a bare path');
    assert.equal(typeof receipt.filePath, 'string');
    assert.ok(receipt.filePath.endsWith('.json'));
    assert.ok(fs.existsSync(receipt.filePath), 'the file was still written');
    assert.ok(receipt.snapshot && typeof receipt.snapshot === 'object');
    assert.equal(typeof receipt.snapshot.saved_at, 'string');
    assert.ok(receipt.snapshot.saved_at.endsWith('Z'), 'saved_at is a Z-anchored instant');
    assert.equal(
      receipt.snapshot.saved_at,
      mirroredSnapshot && mirroredSnapshot.saved_at,
      'the receipt carries the SAME instant that was mirrored into comments.captured_at',
    );
    assert.equal(JSON.parse(fs.readFileSync(receipt.filePath, 'utf8')).saved_at, receipt.snapshot.saved_at);
  } finally {
    for (const resolved of touched) delete require.cache[resolved];
    delete require.cache[storePath];
    Module._resolveFilename = origResolve;
    Module._load = origLoad;
  }
});

// ── 9. Runner-level failure tolerance ─────────────────────────────────────────
// Style: tests/post-metric-observations-projection.test.js:491 — stub the ingest
// module to throw and assert the run still RESOLVES. This one additionally pins
// that `mirrorFinishRun` is still called, with status success and NO
// `meta.commentsFailed` (a projection is not a collection outcome).

test('P3 runner-level: a throwing projection leaves the run successful and commentsFailed untouched', async () => {
  const origResolve = Module._resolveFilename;
  const origLoad = Module._load;
  const electronStub = {
    app: { getPath: () => os.tmpdir() },
    BrowserWindow: { getAllWindows: () => [] },
  };
  Module._resolveFilename = function patched(request, parent, ...rest) {
    if (request === 'electron') return request;
    return origResolve.call(this, request, parent, ...rest);
  };
  Module._load = function patched(request, parent, ...rest) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, ...rest);
  };

  const stub = (relative, exports) => {
    const resolved = require.resolve(path.join('..', relative));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
    return resolved;
  };

  const order = [];
  const finishes = [];
  let commentProjectionCalled = null;
  const touched = [];
  touched.push(stub('electron/store', {
    isTombstoned: () => false,
    loadSettings: () => ({}),
    loadAccounts: () => ({ accounts: [{ ...ACCOUNT }] }),
    saveAnalyticsData: async () => ({
      filePath: '/tmp/does-not-matter.json',
      entry: { scraped_at: SCRAPED_AT, followers: 45230 },
    }),
    loadLatestData: () => null,
    updateAccount: async () => {},
  }));
  touched.push(stub('electron/usage-tracker', {
    COST_ESTIMATES: { instagram: { total: 0 } },
    logScrapeRun: () => {},
  }));
  touched.push(stub('electron/v2/ingest/scrape-runs-mirror', {
    mirrorInsertRun: () => {},
    mirrorFinishRun: (payload) => { order.push('finish'); finishes.push(payload); },
    mirrorInsertRawResult: () => {},
    RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
    STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
  }));
  // The chase succeeds and hands back the Phase 3 receipt the runner reads.
  touched.push(stub('electron/comments-runner', {
    runCommentsScrape: async () => {
      order.push('chase');
      return { platform: BASE, posts: [], commentsSaved: { saved_at: SAVED_AT } };
    },
  }));
  touched.push(stub('electron/v2/ingest/scrape-observations', {
    projectScrapeObservations: () => ({ ok: true, minted: 0, duplicate: 0 }),
    MINT_CAP_PER_RUN: 200,
    COLLECTOR_ID: 'scrape',
  }));
  touched.push(stub('electron/v2/ingest/post-metric-observations', {
    projectPostMetricObservations: () => ({ ok: true, minted: 0, duplicate: 0 }),
    MINT_CAP_PER_RUN: 1000,
    COLLECTOR_ID: 'scrape',
  }));
  touched.push(stub('electron/v2/ingest/comment-observations', {
    projectCommentObservations: (input) => {
      order.push('comment-projection');
      commentProjectionCalled = input;
      throw new Error('Simulated comment projection failure');
    },
    MINT_CAP_PER_RUN: 300,
    MAX_TEXT_CHARS: 500,
    COLLECTOR_ID: 'scrape',
  }));
  touched.push(stub('electron/v2/findings/runner', {
    runFindingsEvaluation: () => ({ ok: true }),
    ENGINE_PARAMS: {},
  }));
  touched.push(stub('src/scrapers/instagram.js', {
    scrape: async () => ({
      platform: 'Instagram', followers: 45230, following: 0, total_posts: 312, recent_posts: [],
    }),
  }));

  const sessionsResolved = require.resolve(path.join('..', 'electron', 'sessions'));
  const realSessions = require(sessionsResolved);
  const marker = path.join(TEST_BASE, 'sessions-marker.json');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, '{}');
  require.cache[sessionsResolved] = {
    id: sessionsResolved,
    filename: sessionsResolved,
    loaded: true,
    exports: { ...realSessions, sharedSessionStoragePath: () => marker },
  };
  touched.push(sessionsResolved);

  delete require.cache[require.resolve('../electron/scraper-runner')];
  const runner = require('../electron/scraper-runner');

  let threw = null;
  try {
    await silenceWarn(async () => runner.runScraper(ACCOUNT_ID, SLOT, null, { maxPosts: 5 }));
  } catch (err) {
    threw = err;
  } finally {
    for (const resolved of touched) delete require.cache[resolved];
    delete require.cache[require.resolve('../electron/scraper-runner')];
    Module._resolveFilename = origResolve;
    Module._load = origLoad;
  }

  assert.equal(threw, null, 'a comment projection failure must never fail the scrape');
  assert.deepEqual(order, ['chase', 'comment-projection', 'finish'],
    'the projection sits between the comments chase and mirrorFinishRun');
  assert.ok(commentProjectionCalled, 'the runner passed the chase receipt through');
  assert.deepEqual(commentProjectionCalled.commentsSnapshot, { saved_at: SAVED_AT },
    'the projection receives the COMMENT snapshot clock, not the post snapshot clock');

  const finish = finishes[finishes.length - 1];
  assert.equal(finish.status, 'success', 'the run still finishes successfully');
  assert.ok(!('commentsFailed' in finish.meta),
    'a projection failure is not a collection failure and never sets meta.commentsFailed');
});
