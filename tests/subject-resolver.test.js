'use strict';

// ---------------------------------------------------------------------------
// OS-P4.5 (B) — electron/v2/sync/subject-resolver.js.
//
// Driven against a REAL migrated SQLite database seeded with real account rows
// and the REAL `identity-census.js` derivation. Nothing about identity is
// faked, because a faked derivation would prove nothing about the inverse.
//
// Coverage map:
//   happy         a resolved `acct:` ref maps back to {subject_id, platform_key}
//   unresolvable  a ref this device knows nothing about answers null
//   foreign local a `local:` ref minted on ANOTHER device answers null —
//                 quarantining it is CORRECT, guessing would be an over-merge
//   own local     a `local:` ref THIS device derives does resolve
//   ambiguous     one ref, two accounts (or two slots) → null, never a vote
//   read-only     resolving writes nothing
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const {
  buildSubjectIndex,
  makeSubjectResolver,
  resolveFromIndex,
} = require('../electron/v2/sync/subject-resolver');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'subject-resolver-'));
let dbCounter = 0;
const NOW = '2026-08-04T12:00:00Z';

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `subject-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

function addAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
    .run(id, name, NOW, NOW);
}

function addSlot(db, accountId, platformKey, basePlatform, fields = {}) {
  db.prepare(
    'INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, page_id, external_id, profile_url, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    accountId, platformKey, basePlatform,
    fields.enabled === undefined ? 1 : fields.enabled,
    fields.username || null, fields.pageId || null, fields.externalId || null, fields.profileUrl || null,
    NOW, NOW,
  );
}

/**
 * The device the happy-path tests resolve against:
 *   acct-local-1  instagram_2  username 'greendoor'   → acct:instagram:user:greendoor
 *   acct-local-2  spotify_1    externalId           → acct:spotify:artist:...
 *   acct-local-3  facebook_1   (no external-key rule for facebook) → local:acct-local-3
 */
function seedDevice(db) {
  addAccount(db, 'acct-local-1', 'Green Door');
  addSlot(db, 'acct-local-1', 'instagram_2', 'instagram', { username: 'greendoor' });
  addAccount(db, 'acct-local-2', 'Other Artist');
  addSlot(db, 'acct-local-2', 'spotify_1', 'spotify', { externalId: 'IDzCQJsYaxsrOJvY2TKvxn' });
  addAccount(db, 'acct-local-3', 'Facebook Only');
  addSlot(db, 'acct-local-3', 'facebook_1', 'facebook', { username: 'greendoorpage', pageId: '123' });
}

/** A cloud row carries `subject_kind` + `subject_ref` and nothing device-local. */
function cloudRow(subjectRef, over = {}) {
  return { subject_kind: 'platform_account', subject_ref: subjectRef, ...over };
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

test('a resolved acct: ref maps back to this device subject_id and platform_key', () => {
  const db = freshDb();
  seedDevice(db);
  const resolveSubject = makeSubjectResolver({ db });

  assert.deepEqual(
    resolveSubject(cloudRow('acct:instagram:user:greendoor')),
    { subjectId: 'acct-local-1', platformKey: 'instagram_2' },
  );
  assert.deepEqual(
    resolveSubject(cloudRow('acct:spotify:artist:IDzCQJsYaxsrOJvY2TKvxn')),
    { subjectId: 'acct-local-2', platformKey: 'spotify_1' },
  );
  db.close();
});

test('OS-P5-F1: the transport camelCase SNAPSHOT resolves, not just the snake_case cloud row', () => {
  // THE PRODUCTION SHAPE. `pull-transport.js` calls this seam with its own
  // frozen row snapshot (`subjectRef`), never with the raw cloud row. Reading
  // only `subject_ref` made the composition root answer null for EVERY row and
  // quarantine E_PULL_SUBJECT_UNRESOLVED on a device that resolves it fine —
  // a defect neither this suite nor the pull-transport suite could see alone,
  // because each drove its own side of the seam with its own shape.
  const db = freshDb();
  seedDevice(db);
  const resolveSubject = makeSubjectResolver({ db });

  const expected = { subjectId: 'acct-local-1', platformKey: 'instagram_2' };
  // The transport's snapshot shape — frozen, camelCase, exactly as built.
  assert.deepEqual(
    resolveSubject(Object.freeze({ subjectRef: 'acct:instagram:user:greendoor', subjectType: 'platform_account' })),
    expected,
  );
  // The snake_case cloud shape still works, unchanged.
  assert.deepEqual(resolveSubject(cloudRow('acct:instagram:user:greendoor')), expected);
  db.close();
});

test('OS-P5-F1: both spellings refuse together — the bridge widens no other answer', () => {
  const db = freshDb();
  seedDevice(db);
  const resolveSubject = makeSubjectResolver({ db });

  // A foreign local: ref stays unresolvable under the camelCase spelling too.
  assert.equal(resolveSubject({ subjectRef: 'local:acct-on-another-mac-0001' }), null);
  assert.equal(resolveSubject({ subjectRef: 'acct:instagram:user:somebodyelse' }), null);
  // A row carrying neither spelling is still nothing to resolve.
  assert.equal(resolveSubject({ subjectKind: 'platform_account' }), null);
  assert.equal(resolveSubject({ subjectRef: '' }), null);
  // What happens when a row carries BOTH spellings is its own rule, and it is
  // pinned by the two tests below rather than as an aside here.
  db.close();
});

test('F3: two spellings that AGREE resolve, and an empty alias never blocks the other', () => {
  const db = freshDb();
  seedDevice(db);
  const resolveSubject = makeSubjectResolver({ db });
  const expected = { subjectId: 'acct-local-1', platformKey: 'instagram_2' };

  // Both present and identical: the aliases agree, so there is no conflict to
  // refuse — this must keep resolving.
  assert.deepEqual(
    resolveSubject({ subjectRef: 'acct:instagram:user:greendoor', subject_ref: 'acct:instagram:user:greendoor' }),
    expected,
  );
  // One side present, the other empty/absent/whitespace — still the ordinary
  // single-sided case, in BOTH directions. An empty string is not a competing
  // value, and treating it as one would break the two real callers.
  assert.deepEqual(resolveSubject({ subjectRef: 'acct:instagram:user:greendoor', subject_ref: '' }), expected);
  assert.deepEqual(resolveSubject({ subjectRef: '   ', subject_ref: 'acct:instagram:user:greendoor' }), expected);
  assert.deepEqual(resolveSubject({ subject_ref: 'acct:instagram:user:greendoor' }), expected);
  db.close();
});

test('F3: two spellings that CONTRADICT resolve to null — an over-merge is never a coin flip', () => {
  // THE FINDING. `camel || snake` answered a row that names two different
  // subjects by silently picking one, attaching that subject's metrics to one
  // of two candidate accounts with nothing recorded about the other. Both of
  // the refs below resolve perfectly well ON THEIR OWN against this device, so
  // the null is a REFUSAL of the contradiction and not a failure to resolve —
  // which is exactly the asymmetry identity-census.js states: an under-merge is
  // always acceptable, an over-merge never is.
  const db = freshDb();
  seedDevice(db);
  const resolveSubject = makeSubjectResolver({ db });

  const IG = 'acct:instagram:user:greendoor';
  const SPOTIFY = 'acct:spotify:artist:IDzCQJsYaxsrOJvY2TKvxn';
  assert.deepEqual(resolveSubject({ subjectRef: IG }), { subjectId: 'acct-local-1', platformKey: 'instagram_2' });
  assert.deepEqual(resolveSubject({ subject_ref: SPOTIFY }), { subjectId: 'acct-local-2', platformKey: 'spotify_1' });

  assert.equal(
    resolveSubject({ subjectRef: IG, subject_ref: SPOTIFY }), null,
    'neither alias wins; the row is refused so the transport can quarantine it for adjudication',
  );
  assert.equal(
    resolveSubject({ subjectRef: SPOTIFY, subject_ref: IG }), null,
    'and the refusal is symmetric — swapping the spellings changes nothing',
  );
  db.close();
});

test('the answer carries no subjectType, so the cloud subject_kind stands', () => {
  const db = freshDb();
  seedDevice(db);
  const answer = makeSubjectResolver({ db })(cloudRow('acct:instagram:user:greendoor'));
  assert.equal(answer.subjectType, undefined);
  db.close();
});

test('the SAME account under a differently-numbered slot still resolves to that slot', () => {
  // The whole reason platform_key cannot cross the wire: this device calls the
  // account instagram_7, another device calls it instagram_2.
  const db = freshDb();
  addAccount(db, 'acct-local-9', 'Green Door');
  addSlot(db, 'acct-local-9', 'instagram_7', 'instagram', { username: 'greendoor' });
  assert.deepEqual(
    makeSubjectResolver({ db })(cloudRow('acct:instagram:user:greendoor')),
    { subjectId: 'acct-local-9', platformKey: 'instagram_7' },
  );
  db.close();
});

test('a disabled slot still identifies its account', () => {
  const db = freshDb();
  addAccount(db, 'acct-local-8', 'Paused');
  addSlot(db, 'acct-local-8', 'tiktok_1', 'tiktok', { username: '@greendoor', enabled: 0 });
  assert.deepEqual(
    makeSubjectResolver({ db })(cloudRow('acct:tiktok:user:greendoor')),
    { subjectId: 'acct-local-8', platformKey: 'tiktok_1' },
  );
  db.close();
});

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

test('a ref this device knows nothing about resolves to null', () => {
  const db = freshDb();
  seedDevice(db);
  const resolveSubject = makeSubjectResolver({ db });
  assert.equal(resolveSubject(cloudRow('acct:instagram:user:somebodyelse')), null);
  assert.equal(resolveSubject(cloudRow('acct:youtube:channel:UCxxxxxxxxxxxxxxxxxxxxxx')), null);
  db.close();
});

test("a 'local:' ref minted on ANOTHER device is unresolvable here — quarantining it is correct", () => {
  const db = freshDb();
  seedDevice(db);
  const resolveSubject = makeSubjectResolver({ db });

  // `local:<uuid>` is the other Mac's own accounts.json id. This device has
  // never seen it and there is no evidence anywhere on this machine that maps
  // it to a local account. ANY non-null answer here is a guess.
  assert.equal(resolveSubject(cloudRow('local:acct-on-another-mac-0001')), null);
  assert.equal(resolveSubject(cloudRow('local:f47ac10b-58cc-4372-a567-0e02b2c3d479')), null);

  // Not even when exactly one local account exists to guess at.
  const lonely = freshDb();
  addAccount(lonely, 'acct-only-one', 'The Only Artist');
  addSlot(lonely, 'acct-only-one', 'instagram_1', 'instagram', { username: 'greendoor' });
  assert.equal(
    makeSubjectResolver({ db: lonely })(cloudRow('local:acct-on-another-mac-0001')),
    null,
    'a foreign local: ref must never be attached to the only local account',
  );
  lonely.close();
  db.close();
});

test("a 'local:' ref THIS device derives does resolve — the asymmetry is deliberate", () => {
  const db = freshDb();
  seedDevice(db);
  // facebook has no external-key rule, so this device's own derivation for
  // acct-local-3 is `local:acct-local-3`. Resolving it is resolving a fact.
  assert.deepEqual(
    makeSubjectResolver({ db })(cloudRow('local:acct-local-3')),
    { subjectId: 'acct-local-3', platformKey: 'facebook_1' },
  );
  db.close();
});

test('one ref answering to TWO accounts refuses rather than votes', () => {
  const db = freshDb();
  addAccount(db, 'acct-dupe-a', 'Green Door');
  addSlot(db, 'acct-dupe-a', 'instagram_1', 'instagram', { username: 'greendoor' });
  addAccount(db, 'acct-dupe-b', 'Green Door (duplicate)');
  addSlot(db, 'acct-dupe-b', 'instagram_1', 'instagram', { username: 'GreenDoor' });

  assert.equal(
    makeSubjectResolver({ db })(cloudRow('acct:instagram:user:greendoor')),
    null,
    'an over-merge is never acceptable; an under-merge always is',
  );
  db.close();
});

test('one ref answering to TWO slots of ONE account refuses — platform_key is undetermined', () => {
  const db = freshDb();
  addAccount(db, 'acct-two-slots', 'Green Door');
  addSlot(db, 'acct-two-slots', 'instagram_1', 'instagram', { username: 'greendoor' });
  addSlot(db, 'acct-two-slots', 'instagram_2', 'instagram', { username: 'greendoor' });
  assert.equal(makeSubjectResolver({ db })(cloudRow('acct:instagram:user:greendoor')), null);
  db.close();
});

test('a row that is not an object, or carries no subject_ref, resolves to null', () => {
  const db = freshDb();
  seedDevice(db);
  const resolveSubject = makeSubjectResolver({ db });
  for (const bad of [null, undefined, 'acct:instagram:user:greendoor', 42, {}, { subject_ref: '' }, { subject_ref: '   ' }, { subject_ref: 7 }]) {
    assert.equal(resolveSubject(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
  db.close();
});

test('an empty device resolves nothing and throws nothing', () => {
  const db = freshDb();
  assert.equal(makeSubjectResolver({ db })(cloudRow('acct:instagram:user:greendoor')), null);
  db.close();
});

// ---------------------------------------------------------------------------
// Index + read-only posture
// ---------------------------------------------------------------------------

test('buildSubjectIndex derives one entry per (account, slot) pair', () => {
  const db = freshDb();
  seedDevice(db);
  const index = buildSubjectIndex(db);
  assert.deepEqual(index.get('acct:instagram:user:greendoor'), [{ accountId: 'acct-local-1', platformKey: 'instagram_2' }]);
  assert.deepEqual(index.get('local:acct-local-3'), [{ accountId: 'acct-local-3', platformKey: 'facebook_1' }]);
  assert.equal(index.get('acct:instagram:user:nobody'), undefined);
  db.close();
});

test('resolveFromIndex refuses a non-index, an empty ref and an ambiguous bucket', () => {
  assert.equal(resolveFromIndex(null, 'acct:instagram:user:greendoor'), null);
  assert.equal(resolveFromIndex(new Map(), ''), null);
  const ambiguous = new Map([['r', [{ accountId: 'a', platformKey: 'p1' }, { accountId: 'b', platformKey: 'p2' }]]]);
  assert.equal(resolveFromIndex(ambiguous, 'r'), null);
});

test('resolving writes nothing to the database', () => {
  const db = freshDb();
  seedDevice(db);
  const before = db.prepare(
    'SELECT (SELECT COUNT(*) FROM accounts) AS a, (SELECT COUNT(*) FROM account_platforms) AS p, ' +
    '(SELECT COUNT(*) FROM observations) AS o',
  ).get();

  const resolveSubject = makeSubjectResolver({ db });
  resolveSubject(cloudRow('acct:instagram:user:greendoor'));
  resolveSubject(cloudRow('local:acct-on-another-mac-0001'));
  resolveSubject(cloudRow('acct:instagram:user:nobody'));

  const after = db.prepare(
    'SELECT (SELECT COUNT(*) FROM accounts) AS a, (SELECT COUNT(*) FROM account_platforms) AS p, ' +
    '(SELECT COUNT(*) FROM observations) AS o',
  ).get();
  assert.deepEqual(after, before);
  db.close();
});

test('a resolver without a database handle is a programmer error, not a null answer', () => {
  assert.throws(() => makeSubjectResolver({}), (error) => error.code === 'E_SUBJECT_DB_UNAVAILABLE');
  assert.throws(() => makeSubjectResolver({ db: {} }), (error) => error.code === 'E_SUBJECT_DB_UNAVAILABLE');
});
