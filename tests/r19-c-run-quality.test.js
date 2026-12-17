'use strict';

/**
 * r19-c-run-quality.test.js — Plan C Task 2 (C12): each capture run's quality
 * (which parts it got, which it missed) is stored with its import, on the
 * stream_imports row as payload_json.quality.
 *
 * HIGH RISK: the import writes the owner's real data. Besides the brief's
 * tests, this file proves that no `quality` value, however malformed, makes
 * an import fail, import twice or lose rows, and that `quality` never changes
 * the idempotency hash.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

// The replay helper installs the electron stub; require it first.
const {
  replayRun, importReplay, fixtureRoleMap, ACCOUNT_ID, FIXED_NOW, BASELINE_PATH, BASELINE_PAYLOADS_PATH,
} = require('./helpers/capture-replay-run.js');
const { replayFixtures } = require('./helpers/capture-replay-fixtures.js');
const { __test } = require('../electron/sync-import/index.js');
const { insertStreamImport } = require('../electron/v2/write-models/releases');

// Required lazily so each test fails for its own reason before the modules exist.
const runQuality = () => require('../electron/capture/run-quality.js');
const readModel = () => require('../electron/v2/read-models/run-quality-read-model.js');

const ACCOUNT = ACCOUNT_ID;
const BASELINE = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
const SPOTIFY_ROWS = BASELINE.rowCounts.spotify;

/** Every role the recorded Spotify fixtures map to, except `skip`. */
function SPOTIFY_ALL_BUT(skip) {
  const roles = new Set(fixtureRoleMap('spotify', replayFixtures('spotify')).flat());
  roles.delete(skip);
  return [...roles].sort();
}

/** The stored payload_json of the account's newest stream_imports row for a service. */
function latestLedger(db, service) {
  const row = db.prepare(
    'SELECT id, payload_json FROM stream_imports WHERE account_id = ? AND service = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
  ).get(ACCOUNT, service);
  return row ? { id: row.id, payload: JSON.parse(row.payload_json) } : null;
}

function ledgerCount(db, service) {
  return db.prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE account_id = ? AND service = ?').get(ACCOUNT, service).n;
}

const FROZEN_ISO = new Date(FIXED_NOW).toISOString();

// A status as CaptureRun.getStatus() shapes it: every part got, plus one the
// site does not offer (blocked by the census).
const STATUS_ALL_GOT_PLUS_BLOCKED = {
  startedAt: FROZEN_ISO,
  steps: [
    { role: 'stats:28d', label: 'Overview — 1 row read', baseLabel: 'Overview', required: true, done: true, state: 'satisfied', observed: 1, expected: null, blocked: null },
    { role: 'gender', label: 'Demographics', baseLabel: 'Demographics', required: true, done: true, state: 'satisfied', observed: null, expected: null, blocked: null },
    { role: 'stream-sources', label: 'Sources', baseLabel: 'Sources', required: false, done: false, state: 'blocked', observed: null, expected: null, blocked: 'no endpoint observed' },
  ],
};

// ── The brief's tests ───────────────────────────────────────────────────────

test('a run that missed a required part is stored as gaps, with the part named', async () => {
  const { latestRunQuality } = readModel();
  const { result, db } = await importReplay('spotify', { onlyRoles: SPOTIFY_ALL_BUT('locations') });
  assert.equal(result.ok, true);
  const q = latestRunQuality(ACCOUNT, 'spotify', { db });
  assert.equal(q.v, 1);
  assert.equal(q.outcome, 'gaps');
  const part = q.parts.find((p) => p.role === 'locations');
  assert.deepEqual(part.state, 'not-yet');
  assert.equal(part.required, true);
  assert.equal(part.label, 'Audience · country geography', 'the part is named in plain words, without a count suffix');
  assert.equal(part.reason, null);
  // Every other required part arrived, so locations is the only required gap.
  assert.deepEqual(q.parts.filter((p) => p.required && p.state !== 'got' && p.state !== 'not-offered').map((p) => p.role), ['locations']);
  // The clock is the run's own (frozen in the replay), never an extra wall-clock read.
  assert.equal(q.startedAt, FROZEN_ISO);
  assert.equal(q.savedAt, FROZEN_ISO);
});

test('a full run is stored as complete', async () => {
  const { latestRunQuality } = readModel();
  const { result, db, rowCounts } = await importReplay('spotify');
  assert.equal(result.ok, true);
  assert.deepEqual(rowCounts, SPOTIFY_ROWS, 'the same rows land as on 1.8.3');
  const q = latestRunQuality(ACCOUNT, 'spotify', { db });
  assert.equal(q.outcome, 'complete');
  for (const p of q.parts.filter((x) => x.required)) assert.equal(p.state, 'got', `${p.role} is got`);
  assert.deepEqual(q.parts.filter((p) => p.state === 'not-offered').map((p) => p.role).sort(), ['song-sources', 'stream-sources']);
  assert.equal(q.saved, q.parts.filter((p) => p.state === 'got' || p.state === 'some').length);
  assert.equal(q.total, q.parts.filter((p) => p.state !== 'not-offered').length);
  assert.ok(q.saved < q.total, 'two optional parts (releases-v2, release-engagement) were not read');
  assert.deepEqual(q.warnings, []);
});

test('a site that does not offer a part never counts against the run', () => {
  const { buildRunQuality } = runQuality();
  const q = buildRunQuality(STATUS_ALL_GOT_PLUS_BLOCKED);
  assert.equal(q.outcome, 'complete');
  assert.equal(q.parts.find((p) => p.role === 'stream-sources').state, 'not-offered');
  assert.equal(q.total, 2, 'a part the site does not offer is not in the total');
  assert.equal(q.saved, 2);
  assert.equal(q.parts[0].label, 'Overview', 'the plain label, not the label with a count');

  // A required part the site does not offer is still not a gap.
  const requiredBlocked = { steps: STATUS_ALL_GOT_PLUS_BLOCKED.steps.map((s) => ({ ...s, required: true })) };
  assert.equal(buildRunQuality(requiredBlocked).outcome, 'complete');

  // A missing or partial required part is a gap; a missing optional one is not.
  const withState = (state) => ({ steps: [{ ...STATUS_ALL_GOT_PLUS_BLOCKED.steps[0], state, done: false }, STATUS_ALL_GOT_PLUS_BLOCKED.steps[2]] });
  assert.equal(buildRunQuality(withState('missing')).outcome, 'gaps');
  assert.equal(buildRunQuality(withState('partial')).outcome, 'gaps');
  const optionalMissing = { steps: [STATUS_ALL_GOT_PLUS_BLOCKED.steps[0], { ...STATUS_ALL_GOT_PLUS_BLOCKED.steps[1], required: false, state: 'missing', done: false }] };
  assert.equal(buildRunQuality(optionalMissing).outcome, 'complete');
  // No parts at all is never "complete".
  assert.equal(buildRunQuality({ steps: [] }).outcome, 'gaps');
  assert.equal(buildRunQuality(null).outcome, 'gaps');
});

test('partState follows the brief\'s order', () => {
  const { partState } = runQuality();
  const step = (state, extra = {}) => ({ role: 'r', state, blocked: state === 'blocked' ? 'no endpoint' : null, ...extra });
  assert.equal(partState(step('blocked'), { siteChanged: true, needsUnmet: true }), 'not-offered');
  assert.equal(partState(step('satisfied'), { siteChanged: true, needsUnmet: true }), 'site-changed');
  assert.equal(partState(step('satisfied'), { needsUnmet: true }), 'waiting');
  assert.equal(partState(step('satisfied')), 'got');
  assert.equal(partState(step('partial')), 'some');
  assert.equal(partState(step('missing')), 'not-yet');
  assert.equal(partState({}), 'not-yet');
  assert.equal(partState(null), 'not-yet');
  // The inputs may name roles instead of being plain flags.
  assert.equal(partState(step('satisfied'), { siteChanged: new Set(['r']) }), 'site-changed');
  assert.equal(partState(step('satisfied'), { siteChanged: ['other'] }), 'got');
  assert.equal(partState(step('satisfied'), { needsUnmet: { r: ['stats:28d'] } }), 'waiting');
  assert.equal(partState(step('satisfied'), { needsUnmet: { r: [] } }), 'got');
  // A part reason is one of today's run tokens, or null.
  const { buildRunQuality } = runQuality();
  const q = buildRunQuality({ steps: [
    step('partial', { required: true, label: 'A' }),
    { ...step('partial', { required: true, label: 'B' }), role: 'u', unknownDenominator: true },
    { ...step('missing', { required: false, label: 'C' }), role: 'm' },
  ] });
  assert.deepEqual(q.parts.map((p) => p.reason), ['partial-roles', 'denominator-unknown', null]);
});

test('the commit warnings are stored with the run', async () => {
  const { latestRunQuality } = readModel();
  // A windowed-only Spotify capture: the 28-day song list and the 28-day stats.
  const fixtures = replayFixtures('spotify').filter((e) => /songs-time-filter-28day|stats-from-date-2026-07-19/.test(e.name));
  assert.equal(fixtures.length, 2);
  const { result, db } = await importReplay('spotify', { fixtures });
  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 1);
  const q = latestRunQuality(ACCOUNT, 'spotify', { db });
  assert.equal(q.warnings.length, 1);
  assert.deepEqual(q.warnings, result.warnings);
  assert.equal(q.outcome, 'gaps');
});

test('quality does not change the idempotency hash', () => {
  const { buildRunQuality } = runQuality();
  const { payload, status } = replayRun('spotify');
  const P = { ...payload };
  delete P.quality;
  const Q1 = buildRunQuality(status, { startedAt: FROZEN_ISO, now: FIXED_NOW });
  const Q2 = { ...Q1, outcome: 'gaps', savedAt: '2027-01-01T00:00:00.000Z', parts: [] };
  assert.equal(__test.hashPayload({ ...P, quality: Q1 }), __test.hashPayload({ ...P, quality: Q2 }));
  assert.equal(__test.hashPayload({ ...P, quality: Q1 }), __test.hashPayload(P));
  assert.equal(__test.hashPayload({ ...P, quality: null }), __test.hashPayload(P));
  assert.equal(__test.hashPayload({ ...P, quality: undefined }), __test.hashPayload(P));
  // A cyclic quality cannot hang or throw the hash.
  const cyclic = { v: 1 };
  cyclic.self = cyclic;
  assert.equal(__test.hashPayload({ ...P, quality: cyclic }), __test.hashPayload(P));
  // Only the top-level key is ignored: real data still changes the hash.
  assert.notEqual(__test.hashPayload({ ...P, capturedAt: 'x' }), __test.hashPayload(P));
});

test('an import from before 1.9 reads as not recorded, not as complete', async () => {
  const { runQualityForImport, latestRunQuality } = readModel();
  const { db } = await importReplay('spotify');
  const NEW_IMPORT_ID = latestLedger(db, 'spotify').id;
  assert.notEqual(runQualityForImport(NEW_IMPORT_ID, { db }), null, 'a 1.9 import has its quality');

  // A ledger row as 1.8.3 wrote it: provenance only, no quality key.
  const OLD_IMPORT_ID = insertStreamImport({
    accountId: ACCOUNT, service: 'spotify', fileHash: 'pre-1.9-hash', rowCount: 3,
    sourceOrigin: 'passive', payload: { kind: 'streaming', source: 'extension', source_origin: 'passive', incompleteSteps: ['locations'] },
  }).id;
  assert.equal(runQualityForImport(OLD_IMPORT_ID, { db }), null);
  // It is now the newest import, so the latest run reads as not recorded too.
  assert.equal(latestRunQuality(ACCOUNT, 'spotify', { db }), null);

  // Unknown ids, other services, unreadable and future-version rows are null too.
  assert.equal(runQualityForImport('no-such-import', { db }), null);
  assert.equal(latestRunQuality(ACCOUNT, 'pandora', { db }), null);
  db.prepare("INSERT INTO stream_imports (id, account_id, service, payload_json, created_at) VALUES ('bad-json', ?, 'spotify', '{not json', '2026-01-01T00:00:00.000Z')").run(ACCOUNT);
  assert.equal(runQualityForImport('bad-json', { db }), null);
  db.prepare("INSERT INTO stream_imports (id, account_id, service, payload_json, created_at) VALUES ('v2', ?, 'spotify', ?, '2026-01-01T00:00:00.000Z')")
    .run(ACCOUNT, JSON.stringify({ kind: 'streaming', quality: { v: 2, outcome: 'complete', parts: [] } }));
  assert.equal(runQualityForImport('v2', { db }), null);
});

test('a quality record that fails to build never blocks the import', async () => {
  const { latestRunQuality } = readModel();
  const rq = runQuality();
  const real = rq.buildRunQuality;
  rq.buildRunQuality = () => { throw new Error('boom'); };
  let out;
  try {
    out = await importReplay('spotify');
  } finally {
    rq.buildRunQuality = real;
  }
  assert.equal(out.result.ok, true);
  assert.deepEqual(out.rowCounts, SPOTIFY_ROWS, 'every row still lands');
  const ledger = latestLedger(out.db, 'spotify');
  assert.ok(Object.prototype.hasOwnProperty.call(ledger.payload, 'quality'));
  assert.equal(ledger.payload.quality, null);
  assert.equal(latestRunQuality(ACCOUNT, 'spotify', { db: out.db }), null);
});

// ── Re-capture and malformed records ────────────────────────────────────────

test('an identical re-capture is a no-op: the first run\'s quality stands', async () => {
  const { latestRunQuality } = readModel();
  const first = await importReplay('spotify');
  const before = latestRunQuality(ACCOUNT, 'spotify', { db: first.db });
  // The same captured data an hour later: a different quality (other clock),
  // the same hash.
  const later = FIXED_NOW + 60 * 60 * 1000;
  const second = await importReplay('spotify', { db: first.db, now: later });
  assert.equal(second.preview.preview.alreadyImported, true);
  assert.equal(second.result, null, 'no token, nothing committed');
  assert.deepEqual(second.rowCounts, {}, 'nothing was written');
  assert.equal(ledgerCount(first.db, 'spotify'), 1);
  const after = latestRunQuality(ACCOUNT, 'spotify', { db: first.db });
  assert.deepEqual(after, before);
  assert.equal(after.savedAt, FROZEN_ISO, 'the first run\'s record, not the second');
});

function cyclicQuality() {
  const q = { v: 1, outcome: 'complete', startedAt: FROZEN_ISO, savedAt: FROZEN_ISO, parts: [], saved: 0, total: 0, warnings: [] };
  q.parts.push({ role: 'a', label: 'A', required: true, state: 'got', observed: null, expected: null, reason: null, back: q });
  q.self = q;
  return q;
}
function hugeQuality() {
  const big = 'x'.repeat(1024 * 1024);
  const parts = [];
  for (let i = 0; i < 50000; i++) parts.push({ role: `r${i}`, label: big, required: true, state: 'got', observed: 1, expected: 1, reason: big });
  return { v: 1, outcome: 'complete', startedAt: big, savedAt: big, parts, saved: 1e9, total: -4, warnings: [big, big] };
}
function throwingGetter() {
  const q = { v: 1, outcome: 'complete' };
  Object.defineProperty(q, 'parts', { enumerable: true, get() { throw new Error('getter boom'); } });
  return q;
}
const throwingProxy = () => new Proxy({}, { get() { throw new Error('proxy boom'); }, ownKeys() { throw new Error('proxy boom'); }, has() { throw new Error('proxy boom'); } });

const MALFORMED = [
  ['null', () => null],
  ['a string', () => 'complete'],
  ['a number', () => 1],
  ['an array', () => [{ v: 1 }]],
  ['a wrong version', () => ({ v: 2, outcome: 'complete', parts: [] })],
  ['a version string', () => ({ v: '1', outcome: 'complete', parts: [] })],
  ['an unknown outcome', () => ({ v: 1, outcome: 'great', parts: [] })],
  ['parts that are not a list', () => ({ v: 1, outcome: 'complete', parts: 'all' })],
  ['a cyclic record', cyclicQuality],
  ['a BigInt inside', () => ({ v: 1, outcome: 'gaps', parts: [{ role: 'a', label: 'A', required: true, state: 'got', observed: 10n, expected: 1n, reason: null }] })],
  ['a getter that throws', throwingGetter],
  ['a proxy that throws', throwingProxy],
  ['a huge record', hugeQuality],
];

for (const [name, make] of MALFORMED) {
  test(`a malformed quality (${name}) never fails, double-imports or drops rows`, async () => {
    const { latestRunQuality } = readModel();
    const first = await importReplay('spotify', { editPayload: (p) => { p.quality = make(); } });
    assert.equal(first.result.ok, true, JSON.stringify(first.result && first.result.errors));
    assert.deepEqual(first.rowCounts, SPOTIFY_ROWS);
    const raw = first.db.prepare('SELECT payload_json FROM stream_imports WHERE account_id = ? AND service = ?').get(ACCOUNT, 'spotify').payload_json;
    assert.ok(raw.length < 256 * 1024, `the ledger row stays small (${raw.length} chars)`);
    const q = latestRunQuality(ACCOUNT, 'spotify', { db: first.db });
    if (name === 'a cyclic record' || name === 'a BigInt inside') {
      // Only the known, well-typed fields of each part are kept: the cycle is
      // dropped and a count that is not a plain number reads as unknown.
      assert.equal(q.v, 1);
      assert.deepEqual(q.parts, [{ role: 'a', label: 'A', required: true, state: 'got', observed: null, expected: null, reason: null }]);
    } else {
      assert.equal(q, null);
    }
    // A second import of the same data, with another bad record, is a no-op.
    const second = await importReplay('spotify', { db: first.db, editPayload: (p) => { p.quality = throwingProxy(); } });
    assert.equal(second.preview.preview.alreadyImported, true);
    assert.deepEqual(second.rowCounts, {});
    assert.equal(ledgerCount(first.db, 'spotify'), 1);
  });
}

// ── Fix round 1 (fresh-context verifier and reviewer findings) ──────────────

// Finding 1: a field read twice could pass the check and then hand the copy a
// different, unserialisable value. Each repro must import whole.
function changingGetter(target, key, first, later) {
  let n = 0;
  return Object.defineProperty(target, key, { enumerable: true, configurable: true, get() { return n++ === 0 ? first : later(); } });
}
const cyclicValue = () => { const o = {}; o.self = o; return o; };
const FIELD_READ_TWICE = [
  ['outcome is "complete", then a BigInt', () => changingGetter({ v: 1, parts: [] }, 'outcome', 'complete', () => 10n)],
  ['outcome is "complete", then a cyclic object', () => changingGetter({ v: 1, parts: [] }, 'outcome', 'complete', cyclicValue)],
  ['a part state is "got", then an object whose toJSON throws', () => ({
    v: 1, outcome: 'complete',
    parts: [changingGetter({ role: 'a' }, 'state', 'got', () => ({ toJSON() { throw new Error('later'); } }))],
  })],
];
for (const [name, make] of FIELD_READ_TWICE) {
  test(`a quality field that changes between reads (${name}) never fails the import`, async () => {
    const out = await importReplay('spotify', { editPayload: (p) => { p.quality = make(); } });
    assert.equal(out.result.ok, true, JSON.stringify(out.result && out.result.errors));
    assert.deepEqual(out.rowCounts, SPOTIFY_ROWS);
    assert.equal(ledgerCount(out.db, 'spotify'), 1);
  });
}

test('normalizeQuality reads each field once and returns only plain values', () => {
  const { normalizeQuality } = runQuality();
  const reads = {};
  const counted = (obj) => new Proxy(obj, { get(t, k, r) { reads[k] = (reads[k] || 0) + 1; return Reflect.get(t, k, r); } });
  const part = counted({ role: 'a', label: 'A', required: true, state: 'got', observed: 1, expected: 2, reason: null });
  const q = normalizeQuality(counted({ v: 1, outcome: 'complete', startedAt: FROZEN_ISO, savedAt: FROZEN_ISO, parts: [part], warnings: ['w'] }));
  for (const k of ['v', 'outcome', 'startedAt', 'savedAt', 'parts', 'warnings', 'role', 'label', 'required', 'state', 'observed', 'expected', 'reason']) {
    assert.equal(reads[k], 1, `${k} is read once`);
  }
  assert.equal(Object.getPrototypeOf(q), Object.prototype);
  assert.equal(Object.getPrototypeOf(q.parts[0]), Object.prototype);
  assert.ok(Array.isArray(q.parts) && Array.isArray(q.warnings));
  assert.doesNotThrow(() => JSON.stringify(q));
  // A String object, a Number object or a Date is not a plain value: not kept.
  // eslint-disable-next-line no-new-wrappers
  const boxed = normalizeQuality({ v: 1, outcome: 'complete', startedAt: new Date(FIXED_NOW), parts: [{ role: new String('a'), state: 'got' }, { role: 'b', state: 'got', label: new String('B'), observed: new Number(3) }] });
  assert.equal(boxed, null, 'a part with no plain role is dropped, so the record is not kept');
});

// Finding 2: an own "__proto__" key (JSON.parse makes one) must stay in the
// hash whether or not the payload carries quality.
test('an own __proto__ key stays in the hash with or without quality', () => {
  const base = '{"kind":"streaming","platform":"spotify","releases":[],"__proto__":{"a":1}}';
  const other = '{"kind":"streaming","platform":"spotify","releases":[],"__proto__":{"a":2}}';
  const withQuality = (json) => { const p = JSON.parse(json); p.quality = { v: 1 }; return p; };
  assert.equal(__test.hashPayload(withQuality(base)), __test.hashPayload(JSON.parse(base)));
  assert.notEqual(__test.hashPayload(withQuality(base)), __test.hashPayload(withQuality(other)));
  assert.notEqual(__test.hashPayload(JSON.parse(base)), __test.hashPayload(JSON.parse(other)));
});

// The 1.8.3 hash, copied verbatim from electron/sync-import/index.js at 15a754cc.
function hash183(payload) {
  const stable = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  };
  return require('crypto').createHash('sha256').update(stable(payload)).digest('hex');
}

test('every baseline payload keeps its 1.8.3 hash, with and without quality', () => {
  const { buildRunQuality } = runQuality();
  const payloads = JSON.parse(fs.readFileSync(BASELINE_PAYLOADS_PATH, 'utf8'));
  for (const [platform, payload] of Object.entries(payloads)) {
    const old = hash183(payload);
    assert.equal(__test.hashPayload(payload), old, `${platform} without quality`);
    const q = buildRunQuality(replayRun(platform).status, { startedAt: FROZEN_ISO, now: FIXED_NOW });
    assert.equal(__test.hashPayload({ ...payload, quality: q }), old, `${platform} with quality`);
  }
});

// Finding 3: the stored outcome always agrees with the parts it keeps.
test('the stored outcome is worked out again from the parts that are kept', async () => {
  const { normalizeQuality } = runQuality();
  const got = (role, required = true) => ({ role, label: role, required, state: 'got', observed: null, expected: null, reason: null });
  // No parts is never complete.
  assert.equal(normalizeQuality({ v: 1, outcome: 'complete', parts: [] }).outcome, 'gaps');
  // "complete" with a kept required part that is not yet read is a gap.
  const notYet = normalizeQuality({ v: 1, outcome: 'complete', parts: [got('a'), { ...got('b'), state: 'not-yet' }] });
  assert.equal(notYet.outcome, 'gaps');
  assert.deepEqual(notYet.parts.filter((p) => p.state === 'not-yet').map((p) => p.role), ['b']);
  // "gaps" for "complete" parts reads complete.
  assert.equal(normalizeQuality({ v: 1, outcome: 'gaps', parts: [got('a')] }).outcome, 'complete');
  // A record that lost a part (its only gap, in an unknown state) is not kept:
  // it could not name its gap.
  assert.equal(normalizeQuality({ v: 1, outcome: 'gaps', parts: [got('a'), { ...got('b'), state: 'a-newer-state' }] }), null);
  assert.equal(normalizeQuality({ v: 1, outcome: 'gaps', parts: [got('a'), null] }), null);
  assert.equal(normalizeQuality({ v: 1, outcome: 'gaps', parts: [got('a'), { ...got('b'), role: '' }] }), null);
  // A list over the cap is cut, so it is not kept either.
  assert.equal(normalizeQuality({ v: 1, outcome: 'complete', parts: Array.from({ length: 201 }, (_, i) => got(`r${i}`)) }), null);
  assert.equal(normalizeQuality({ v: 1, outcome: 'complete', parts: Array.from({ length: 200 }, (_, i) => got(`r${i}`)) }).outcome, 'complete');

  // The same through the import and through a row from another Mac.
  const { latestRunQuality, runQualityForImport } = readModel();
  const out = await importReplay('spotify', { editPayload: (p) => { p.quality = { v: 1, outcome: 'complete', parts: [] }; } });
  assert.equal(out.result.ok, true);
  assert.equal(latestRunQuality(ACCOUNT, 'spotify', { db: out.db }).outcome, 'gaps');
  out.db.prepare("INSERT INTO stream_imports (id, account_id, service, payload_json, created_at) VALUES ('from-another-mac', ?, 'spotify', ?, '2026-01-01T00:00:00.000Z')")
    .run(ACCOUNT, JSON.stringify({ kind: 'streaming', quality: { v: 1, outcome: 'complete', parts: [{ ...got('locations'), state: 'not-yet' }] } }));
  assert.equal(runQualityForImport('from-another-mac', { db: out.db }).outcome, 'gaps');
});

test('a payload with no quality key (an extension import) stores none', async () => {
  const { db, result, rowCounts } = await importReplay('spotify', { editPayload: (p) => { delete p.quality; } });
  assert.equal(result.ok, true);
  assert.deepEqual(rowCounts, SPOTIFY_ROWS);
  assert.equal(Object.prototype.hasOwnProperty.call(latestLedger(db, 'spotify').payload, 'quality'), false);
});

test('the replay helper refuses an onlyRoles list that selects nothing', () => {
  assert.throws(() => replayRun('spotify', { onlyRoles: ['locatoins'] }), /selected no spotify fixture/);
  // An explicit empty list still means "replay nothing".
  const { status } = replayRun('spotify', { onlyRoles: [] });
  assert.equal(status.counts.responses, 0);
});
