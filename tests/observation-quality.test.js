'use strict';

// Contract tests for the §2.7 evidence quality/freshness/precedence kernel.
//
// Structure:
//   §1 characterization of the LIVE SOURCE_RANK (read-only import, no edit)
//   §2 mapping-table coverage — every §2.7 row, every legacy source value
//   §3 quality ordering, exact-DOM == exact-API
//   §4 equal-quality conflicts are UNDECIDED (PR-2/OQ-4, OC-1)
//   §5 quality clamping ("unless descriptor says otherwise")
//   §6 freshness — caller-supplied window, no kernel policy
//   §7 tombstones — D10 boundary
//   §8 the eight evidence states through evaluateRecord
//   §9 selectLive over multi-record cells
//   §10 EQUIVALENCE PROOF vs the live SOURCE_RANK
//   §11 candidate status + the (best-effort, limits stated) purity tripwire
//   §12 instants are timezone-ANCHORED — the same answer on every host
//
// The kernel is a candidate: nothing imports it in production at this commit.
// These tests are the only consumers, deliberately.

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const KERNEL_PATH = path.join(__dirname, '..', 'src', 'shared', 'observation-quality.js');

// LIVE constant + LIVE function, imported read-only. analytics-entry.js is
// hands-off in this unit; if these assertions ever fail, the legacy behavior
// moved and the equivalence proof in §10 must be re-derived, not patched.
const { SOURCE_RANK, followersQuality } = require('../electron/store/shared/analytics-entry');

const kernel = require('../src/shared/observation-quality');
const {
  COLLECTOR_KINDS,
  QUALITY_KINDS,
  QUALITY_RANK,
  PROVENANCE_ROWS,
  LEGACY_FALLBACK_QUALITY,
  TIE_BREAK,
  qualityRank,
  compareQuality,
  clampQuality,
  mapLegacySource,
  isStale,
  isSuppressedByTombstone,
  supersedesTombstone,
  evaluateRecord,
  comparePrecedence,
  resolvePrecedence,
  selectLive,
} = kernel;

const T0 = '2026-08-02T12:00:00.000Z';
const DAY_MS = 24 * 60 * 60 * 1000;

function obs(overrides = {}) {
  return Object.assign(
    {
      quality_kind: 'exact',
      collector_kind: 'api',
      value: 1000,
      captured_at: T0,
      superseded_by: null,
    },
    overrides,
  );
}

function sign(n) {
  if (n > 0) return 1;
  if (n < 0) return -1;
  return 0;
}

// ---------------------------------------------------------------------------
// §1 Characterization — freeze CURRENT behavior of the live SOURCE_RANK.
// ---------------------------------------------------------------------------

test('§1 live SOURCE_RANK has exactly the six legacy source labels', () => {
  assert.deepEqual(Object.keys(SOURCE_RANK).sort(), [
    'exact',
    'graph',
    'manual',
    'og_likes',
    'rounded',
    'unknown',
  ]);
});

test('§1 live SOURCE_RANK numeric values are frozen', () => {
  assert.deepEqual(SOURCE_RANK, {
    graph: 4,
    exact: 4,
    manual: 3,
    og_likes: 2,
    rounded: 1,
    unknown: 0,
  });
});

test('§1 live band order: graph == exact > manual > og_likes > rounded > unknown', () => {
  assert.equal(SOURCE_RANK.graph, SOURCE_RANK.exact);
  assert.ok(SOURCE_RANK.exact > SOURCE_RANK.manual);
  assert.ok(SOURCE_RANK.manual > SOURCE_RANK.og_likes);
  assert.ok(SOURCE_RANK.og_likes > SOURCE_RANK.rounded);
  assert.ok(SOURCE_RANK.rounded > SOURCE_RANK.unknown);
});

test('§1 live followersQuality: absent label falls back to rounded', () => {
  assert.equal(followersQuality({ followers: 100 }), SOURCE_RANK.rounded);
  assert.equal(followersQuality({ followers: 100, followers_source: null }), SOURCE_RANK.rounded);
});

test('§1 live followersQuality: unrecognized label falls back to rounded', () => {
  assert.equal(followersQuality({ followers_source: 'not_a_real_source' }), SOURCE_RANK.rounded);
});

// ---------------------------------------------------------------------------
// §2 Mapping-table coverage.
// ---------------------------------------------------------------------------

test('§2 pinned vocabulary matches COLLECTOR-CONTRACT-v1 §3 exactly', () => {
  assert.deepEqual(COLLECTOR_KINDS.slice(), ['api', 'dom_scrape', 'csv_export', 'manual']);
  assert.deepEqual(QUALITY_KINDS.slice(), ['exact', 'manual', 'proxy', 'rounded', 'unknown']);
  // passive_capture is reserved vocabulary only (OQ-5) — never a legal value.
  assert.ok(!COLLECTOR_KINDS.includes('passive_capture'));
  // CollectorKind has no 'unknown' member; the kernel must never mint one.
  assert.ok(!COLLECTOR_KINDS.includes('unknown'));
});

test('§2 the breakdown §2.7 table is reproduced row for row', () => {
  const rows = PROVENANCE_ROWS.map((r) => [r.provenance, r.legacy_source, r.collector_kind, r.quality_kind]);
  assert.deepEqual(rows, [
    ['Graph/API exact value', 'graph', 'api', 'exact'],
    ['Exact browser/DOM value', 'exact', 'dom_scrape', 'exact'],
    ['Manual override', 'manual', 'manual', 'manual'],
    ['og_likes proxy', 'og_likes', 'dom_scrape', 'proxy'],
    ['Rounded browser value', 'rounded', 'dom_scrape', 'rounded'],
    ['Missing/indeterminate', 'unknown', null, 'unknown'],
    ['CSV exact export', null, 'csv_export', 'exact'],
  ]);
});

test('§2 every table cell uses only pinned enum values', () => {
  for (const row of PROVENANCE_ROWS) {
    assert.ok(
      row.collector_kind === null || COLLECTOR_KINDS.includes(row.collector_kind),
      `collector_kind out of enum: ${row.collector_kind}`,
    );
    assert.ok(QUALITY_KINDS.includes(row.quality_kind), `quality_kind out of enum: ${row.quality_kind}`);
  }
});

test('§2 the table covers all four collector kinds and all five quality kinds', () => {
  const collectors = new Set(PROVENANCE_ROWS.map((r) => r.collector_kind).filter((k) => k !== null));
  assert.deepEqual([...collectors].sort(), COLLECTOR_KINDS.slice().sort());
  const qualities = new Set(PROVENANCE_ROWS.map((r) => r.quality_kind));
  assert.deepEqual([...qualities].sort(), QUALITY_KINDS.slice().sort());
});

test('§2 every LIVE SOURCE_RANK key has exactly one mapping row, and vice versa', () => {
  const legacyKeys = Object.keys(SOURCE_RANK).sort();
  const mapped = PROVENANCE_ROWS.map((r) => r.legacy_source).filter((s) => s !== null);
  assert.equal(mapped.length, new Set(mapped).size, 'duplicate legacy_source in the table');
  assert.deepEqual(mapped.slice().sort(), legacyKeys);
});

test('§2 CSV export is the one row with no legacy source value', () => {
  const noLegacy = PROVENANCE_ROWS.filter((r) => r.legacy_source === null);
  assert.equal(noLegacy.length, 1);
  assert.equal(noLegacy[0].collector_kind, 'csv_export');
});

test('§2 mapLegacySource maps every legacy value to its pinned pair', () => {
  const expected = {
    graph: ['api', 'exact'],
    exact: ['dom_scrape', 'exact'],
    manual: ['manual', 'manual'],
    og_likes: ['dom_scrape', 'proxy'],
    rounded: ['dom_scrape', 'rounded'],
    unknown: [null, 'unknown'],
  };
  for (const [source, [collector, quality]] of Object.entries(expected)) {
    const m = mapLegacySource(source);
    assert.equal(m.collector_kind, collector, `collector_kind for ${source}`);
    assert.equal(m.quality_kind, quality, `quality_kind for ${source}`);
    assert.equal(m.mapped_by, 'table');
    assert.equal(m.legacy_source, source);
  }
  // Coverage is total: no SOURCE_RANK key is left unasserted above.
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(SOURCE_RANK).sort());
});

test('§2 og_likes maps to a dom_scrape PROXY, not to exact and not to rounded', () => {
  const m = mapLegacySource('og_likes');
  assert.equal(m.collector_kind, 'dom_scrape');
  assert.equal(m.quality_kind, 'proxy');
  assert.ok(qualityRank('proxy') < qualityRank('manual'));
  assert.ok(qualityRank('proxy') > qualityRank('rounded'));
});

test('§2 "unknown" leaves collector_kind unresolved rather than inventing one', () => {
  const m = mapLegacySource('unknown');
  assert.equal(m.collector_kind, null);
  assert.equal(m.collector_kind_source, 'unresolved');
  assert.equal(m.quality_kind, 'unknown');
});

test('§2 the caller may supply the actual collector for an unresolved row only', () => {
  const filled = mapLegacySource('unknown', { collectorKind: 'dom_scrape' });
  assert.equal(filled.collector_kind, 'dom_scrape');
  assert.equal(filled.collector_kind_source, 'caller');
  assert.equal(filled.quality_kind, 'unknown', 'a supplied collector must not change quality');

  // A pinned row cannot be restated by the caller.
  assert.throws(() => mapLegacySource('graph', { collectorKind: 'dom_scrape' }), /E_COLLECTOR_KIND_PINNED/);
  // Agreeing with the pin is allowed and changes nothing.
  assert.equal(mapLegacySource('graph', { collectorKind: 'api' }).collector_kind_source, 'table');
  // Off-enum hints are rejected outright.
  assert.throws(() => mapLegacySource('unknown', { collectorKind: 'passive_capture' }), /E_COLLECTOR_KIND_INVALID/);
});

test('§2 absent and unrecognized legacy labels reproduce the live rounded fallback', () => {
  assert.equal(LEGACY_FALLBACK_QUALITY, 'rounded');
  for (const absent of [null, undefined, '']) {
    const m = mapLegacySource(absent);
    assert.equal(m.quality_kind, 'rounded');
    assert.equal(m.mapped_by, 'legacy_absent_fallback');
    assert.equal(m.collector_kind, null, 'an unlabeled legacy row is not evidence of a DOM scrape');
  }
  const junk = mapLegacySource('not_a_real_source');
  assert.equal(junk.quality_kind, 'rounded');
  assert.equal(junk.mapped_by, 'legacy_unrecognized_fallback');
});

// ---------------------------------------------------------------------------
// §3 Quality ordering.
// ---------------------------------------------------------------------------

test('§3 quality precedence is exact > manual > proxy > rounded > unknown', () => {
  const ordered = ['exact', 'manual', 'proxy', 'rounded', 'unknown'];
  for (let i = 0; i < ordered.length - 1; i += 1) {
    assert.ok(
      qualityRank(ordered[i]) > qualityRank(ordered[i + 1]),
      `${ordered[i]} must outrank ${ordered[i + 1]}`,
    );
    assert.equal(compareQuality(ordered[i], ordered[i + 1]), 1);
    assert.equal(compareQuality(ordered[i + 1], ordered[i]), -1);
  }
  assert.equal(new Set(Object.values(QUALITY_RANK)).size, 5, 'five distinct quality bands');
});

test('§3 manual strictly outranks proxy (the og_likes proxy never clobbers a human)', () => {
  assert.equal(compareQuality('manual', 'proxy'), 1);
  assert.equal(
    comparePrecedence(obs({ quality_kind: 'manual', collector_kind: 'manual' }), obs({ quality_kind: 'proxy', collector_kind: 'dom_scrape' })),
    1,
  );
});

test('§3 qualityRank throws on any value outside the pinned enum', () => {
  for (const bad of ['graph', 'og_likes', 'EXACT', '', null, undefined, 4]) {
    assert.throws(() => qualityRank(bad), /E_QUALITY_KIND_INVALID/, `should reject ${String(bad)}`);
  }
});

test('§3 ordering is a function of quality alone — collector kind never enters it', () => {
  for (const collector of COLLECTOR_KINDS) {
    assert.equal(qualityRank('exact'), 4);
    assert.equal(
      comparePrecedence(
        obs({ quality_kind: 'exact', collector_kind: collector }),
        obs({ quality_kind: 'rounded', collector_kind: 'dom_scrape' }),
      ),
      1,
    );
  }
});

test('§3 exact-DOM ranks EQUAL to exact-API (R10 — collapsing them is a defect)', () => {
  const dom = obs({ quality_kind: 'exact', collector_kind: 'dom_scrape' });
  const api = obs({ quality_kind: 'exact', collector_kind: 'api' });
  assert.equal(compareQuality(dom.quality_kind, api.quality_kind), 0);
  assert.equal(comparePrecedence(dom, api), null);
  assert.equal(comparePrecedence(api, dom), null);
  // and the mapping keeps the provenance split visible
  assert.equal(mapLegacySource('graph').collector_kind, 'api');
  assert.equal(mapLegacySource('exact').collector_kind, 'dom_scrape');
  assert.equal(mapLegacySource('graph').quality_kind, mapLegacySource('exact').quality_kind);
});

// ---------------------------------------------------------------------------
// §4 Equal quality is UNDECIDED — PR-2/OQ-4 (collector axis), OC-1 (recency).
// ---------------------------------------------------------------------------

test('§4 tie_break is null everywhere in v1', () => {
  assert.equal(TIE_BREAK, null);
  assert.equal(resolvePrecedence(obs(), obs()).tie_break, null);
  assert.equal(selectLive([], { now: T0, freshnessWindowMs: DAY_MS }).tie_break, null);
});

test('§4 comparePrecedence returns null (not 0) at equal quality', () => {
  const r = comparePrecedence(obs({ quality_kind: 'rounded' }), obs({ quality_kind: 'rounded' }));
  assert.equal(r, null);
  assert.notEqual(r, 0, 'a 0 would read as "equivalent, order freely" — it is UNDECIDED');
});

test('§4 no automatic collector-kind promotion at equal quality', () => {
  for (const a of COLLECTOR_KINDS) {
    for (const b of COLLECTOR_KINDS) {
      for (const quality of QUALITY_KINDS) {
        const res = resolvePrecedence(
          obs({ quality_kind: quality, collector_kind: a }),
          obs({ quality_kind: quality, collector_kind: b }),
        );
        assert.equal(res.winner, null, `${a} vs ${b} at ${quality} must be undecided`);
        assert.equal(res.reason, 'undecided_equal_quality');
      }
    }
  }
});

test('§4 api does not outrank dom_scrape at equal quality (the rejected OQ-4 branch)', () => {
  const res = resolvePrecedence(
    obs({ quality_kind: 'exact', collector_kind: 'api' }),
    obs({ quality_kind: 'exact', collector_kind: 'dom_scrape' }),
  );
  assert.equal(res.winner, null);
});

test('§4 recency does not break an equal-quality tie (OC-1 stays open)', () => {
  const older = obs({ quality_kind: 'exact', captured_at: '2026-08-01T00:00:00.000Z' });
  const newer = obs({ quality_kind: 'exact', captured_at: '2026-08-02T00:00:00.000Z' });
  assert.equal(comparePrecedence(newer, older), null);
  const picked = selectLive([older, newer], { now: T0, freshnessWindowMs: 30 * DAY_MS });
  assert.equal(picked.winner, null);
  assert.equal(picked.reason, 'undecided_equal_quality');
  assert.deepEqual(picked.tied_indexes, [0, 1]);
});

test('§4 a strictly higher quality still wins outright', () => {
  const res = resolvePrecedence(obs({ quality_kind: 'proxy' }), obs({ quality_kind: 'exact' }));
  assert.equal(res.winner, 'b');
  assert.equal(res.reason, 'quality');
});

// ---------------------------------------------------------------------------
// §5 Quality clamping — the "unless descriptor says otherwise" half.
// ---------------------------------------------------------------------------

test('§5 a ceiling may only LOWER a claim, never raise it', () => {
  assert.deepEqual(clampQuality('exact', ['rounded']), {
    quality_kind: 'rounded',
    quality_claimed: 'exact',
    clamped: true,
  });
  assert.deepEqual(clampQuality('rounded', ['exact']), {
    quality_kind: 'rounded',
    quality_claimed: 'rounded',
    clamped: false,
  });
});

test('§5 CSV export is exact unless a descriptor/binding ceiling says otherwise', () => {
  const csv = PROVENANCE_ROWS.find((r) => r.collector_kind === 'csv_export');
  assert.equal(csv.quality_kind, 'exact');
  assert.equal(clampQuality(csv.quality_kind, [null, undefined]).quality_kind, 'exact');
  assert.equal(clampQuality(csv.quality_kind, ['proxy', 'rounded']).quality_kind, 'rounded');
});

test('§5 clampQuality validates its inputs', () => {
  assert.throws(() => clampQuality('graph'), /E_QUALITY_KIND_INVALID/);
  assert.throws(() => clampQuality('exact', ['graph']), /E_QUALITY_KIND_INVALID/);
  assert.throws(() => clampQuality('exact', 'rounded'), /E_QUALITY_CEILINGS_INVALID/);
});

// ---------------------------------------------------------------------------
// §6 Freshness — the window is a parameter, never a kernel policy.
// ---------------------------------------------------------------------------

test('§6 staleness is computed against the caller-supplied window', () => {
  const record = obs({ captured_at: '2026-08-01T12:00:00.000Z' }); // exactly 1 day before T0
  assert.equal(isStale(record, { now: T0, freshnessWindowMs: 2 * DAY_MS }), false);
  assert.equal(isStale(record, { now: T0, freshnessWindowMs: DAY_MS }), false, 'edge is inclusive-fresh');
  assert.equal(isStale(record, { now: T0, freshnessWindowMs: DAY_MS - 1 }), true);
  assert.equal(isStale(record, { now: T0, freshnessWindowMs: 0 }), true);
});

test('§6 no default freshness window exists — omitting it throws', () => {
  const record = obs();
  assert.throws(() => isStale(record, { now: T0 }), /E_FRESHNESS_WINDOW_REQUIRED/);
  assert.throws(() => isStale(record, { now: T0, freshnessWindowMs: -1 }), /E_FRESHNESS_WINDOW_REQUIRED/);
  assert.throws(() => isStale(record, {}), /E_FRESHNESS_WINDOW_REQUIRED/);
});

test('§6 an unreadable captured_at throws instead of ranking last silently', () => {
  assert.throws(
    () => isStale(obs({ captured_at: 'not-a-date' }), { now: T0, freshnessWindowMs: DAY_MS }),
    /E_INSTANT_INVALID/,
  );
  assert.throws(() => isStale(obs({ captured_at: null }), { now: T0, freshnessWindowMs: DAY_MS }), /E_INSTANT_INVALID/);
});

test('§6 offset-bearing ISO instants compare by instant, not by string', () => {
  // 2026-08-02T08:00:00-04:00 === 2026-08-02T12:00:00Z
  const record = obs({ captured_at: '2026-08-02T08:00:00.000-04:00' });
  assert.equal(isStale(record, { now: T0, freshnessWindowMs: 0 }), false);
});

// ---------------------------------------------------------------------------
// §7 Tombstones — D10 boundary is <=, and it is inclusive on purpose.
// ---------------------------------------------------------------------------

test('§7 a capture at or before tombstone_at is suppressed', () => {
  const tombstoneAt = '2026-08-02T00:00:00.000Z';
  assert.equal(isSuppressedByTombstone('2026-08-01T23:59:59.999Z', tombstoneAt), true);
  assert.equal(isSuppressedByTombstone(tombstoneAt, tombstoneAt), true, 'the boundary is inclusive (D10 <=)');
  assert.equal(isSuppressedByTombstone('2026-08-02T00:00:00.001Z', tombstoneAt), false);
});

test('§7 only a strictly newer capture is supersedes_tombstone-eligible', () => {
  const tombstoneAt = '2026-08-02T00:00:00.000Z';
  assert.equal(supersedesTombstone(tombstoneAt, tombstoneAt), false);
  assert.equal(supersedesTombstone('2026-08-02T00:00:00.001Z', tombstoneAt), true);
  assert.equal(supersedesTombstone('2026-08-01T00:00:00.000Z', tombstoneAt), false);
});

test('§7 suppression and supersession are exhaustive and mutually exclusive', () => {
  const tombstoneAt = '2026-08-02T00:00:00.000Z';
  for (const captured of [
    '2026-08-01T00:00:00.000Z',
    tombstoneAt,
    '2026-08-02T00:00:00.001Z',
    '2026-09-01T00:00:00.000Z',
  ]) {
    const suppressed = isSuppressedByTombstone(captured, tombstoneAt);
    const supersedes = supersedesTombstone(captured, tombstoneAt);
    assert.notEqual(suppressed, supersedes, `exactly one branch must hold for ${captured}`);
  }
});

test('§7 with no tombstone, neither predicate fires', () => {
  assert.equal(isSuppressedByTombstone(T0, null), false);
  assert.equal(isSuppressedByTombstone(T0, undefined), false);
  assert.equal(supersedesTombstone(T0, null), false);
});

// ---------------------------------------------------------------------------
// §8 The evidence states.
// ---------------------------------------------------------------------------

const EVAL_OPTS = { now: T0, freshnessWindowMs: 7 * DAY_MS };

test('§8 all five quality bands are live candidates, ranked by quality', () => {
  const states = { exact: 4, manual: 3, proxy: 2, rounded: 1, unknown: 0 };
  for (const [quality, rank] of Object.entries(states)) {
    const e = evaluateRecord(obs({ quality_kind: quality, collector_kind: 'dom_scrape' }), EVAL_OPTS);
    assert.equal(e.disposition, 'live_candidate', quality);
    assert.equal(e.live_candidate, true);
    assert.equal(e.quality_rank, rank);
    assert.equal(e.stale, false);
  }
});

test('§8 stale — reported, never silently excluded', () => {
  const record = obs({ captured_at: '2026-06-01T00:00:00.000Z' });
  const e = evaluateRecord(record, EVAL_OPTS);
  assert.equal(e.stale, true);
  assert.equal(e.fresh, false);
  assert.equal(e.live_candidate, true, 'freshness policy belongs to the caller, not the kernel');
  assert.equal(e.disposition, 'live_candidate');
});

test('§8 partial — a null value with an absent_reason is evidence, not a value', () => {
  const e = evaluateRecord(obs({ value: null, absent_reason: 'metric_not_exposed' }), EVAL_OPTS);
  assert.equal(e.disposition, 'partial');
  assert.equal(e.live_candidate, false);
  assert.equal(e.value_absent, true);
  assert.equal(e.absent_reason, 'metric_not_exposed');
});

test('§8 absent — a null value with no reason is classified separately from partial', () => {
  const e = evaluateRecord(obs({ value: null }), EVAL_OPTS);
  assert.equal(e.disposition, 'absent');
  assert.equal(e.live_candidate, false);
  assert.equal(e.absent_reason, null);
});

test('§8 superseded — superseded_by set removes a record from live consideration', () => {
  const e = evaluateRecord(obs({ superseded_by: 'obs-42' }), EVAL_OPTS);
  assert.equal(e.disposition, 'superseded');
  assert.equal(e.superseded, true);
  assert.equal(e.live_candidate, false);
});

test('§8 tombstoned — suppression is evaluated before supersession', () => {
  const tombstoneAt = '2026-08-02T00:00:00.000Z';
  const suppressed = evaluateRecord(
    obs({ captured_at: '2026-08-01T00:00:00.000Z', superseded_by: 'obs-9' }),
    Object.assign({ tombstoneAt }, EVAL_OPTS),
  );
  assert.equal(suppressed.disposition, 'tombstone_suppressed');
  assert.equal(suppressed.tombstone_suppressed, true);
  assert.equal(suppressed.superseded, true, 'both facts are reported; only the disposition is ordered');
  assert.equal(suppressed.live_candidate, false);
});

test('§8 tombstoned — a strictly newer capture stays live and is link-eligible', () => {
  const tombstoneAt = '2026-08-02T00:00:00.000Z';
  const newer = evaluateRecord(
    obs({ captured_at: '2026-08-02T06:00:00.000Z' }),
    Object.assign({ tombstoneAt }, EVAL_OPTS),
  );
  assert.equal(newer.disposition, 'live_candidate');
  assert.equal(newer.tombstone_suppressed, false);
  assert.equal(newer.supersedes_tombstone_eligible, true, 'no resurrection — a distinct, linked row');
});

test('§8 evaluateRecord rejects off-enum quality and collector values', () => {
  assert.throws(() => evaluateRecord(obs({ quality_kind: 'graph' }), EVAL_OPTS), /E_QUALITY_KIND_INVALID/);
  assert.throws(() => evaluateRecord(obs({ collector_kind: 'scrape' }), EVAL_OPTS), /E_COLLECTOR_KIND_INVALID/);
  assert.throws(() => evaluateRecord(null, EVAL_OPTS), /E_RECORD_INVALID/);
});

// ---------------------------------------------------------------------------
// §9 selectLive.
// ---------------------------------------------------------------------------

test('§9 the strictly highest-quality live candidate wins', () => {
  const records = [
    obs({ quality_kind: 'rounded', collector_kind: 'dom_scrape' }),
    obs({ quality_kind: 'exact', collector_kind: 'api' }),
    obs({ quality_kind: 'proxy', collector_kind: 'dom_scrape' }),
  ];
  const res = selectLive(records, EVAL_OPTS);
  assert.equal(res.winner_index, 1);
  assert.equal(res.winner, records[1]);
  assert.equal(res.reason, 'quality');
});

test('§9 superseded, tombstoned and value-absent rows are excluded from candidacy', () => {
  const tombstoneAt = '2026-08-02T00:00:00.000Z';
  const records = [
    obs({ quality_kind: 'exact', superseded_by: 'obs-1' }),
    obs({ quality_kind: 'exact', captured_at: '2026-07-30T00:00:00.000Z' }), // tombstone-suppressed
    obs({ quality_kind: 'exact', value: null, absent_reason: 'metric_not_exposed', captured_at: '2026-08-02T06:00:00.000Z' }),
    obs({ quality_kind: 'rounded', captured_at: '2026-08-02T06:00:00.000Z' }),
  ];
  const res = selectLive(records, Object.assign({ tombstoneAt }, EVAL_OPTS));
  assert.deepEqual(res.candidate_indexes, [3]);
  assert.equal(res.winner_index, 3);
  assert.equal(res.reason, 'quality');
});

test('§9 requireFresh is opt-in and off by default', () => {
  const stale = obs({ quality_kind: 'exact', captured_at: '2026-06-01T00:00:00.000Z' });
  const fresh = obs({ quality_kind: 'rounded' });
  assert.equal(selectLive([stale, fresh], EVAL_OPTS).winner_index, 0);
  assert.equal(selectLive([stale, fresh], Object.assign({ requireFresh: true }, EVAL_OPTS)).winner_index, 1);
});

test('§9 an all-excluded cell reports no_live_candidate, not a fabricated winner', () => {
  const res = selectLive([obs({ superseded_by: 'x' }), obs({ value: null })], EVAL_OPTS);
  assert.equal(res.winner, null);
  assert.equal(res.reason, 'no_live_candidate');
  assert.deepEqual(res.candidate_indexes, []);
  assert.equal(selectLive([], EVAL_OPTS).reason, 'no_live_candidate');
});

test('§9 a top-quality tie is undecided and names the tied rows', () => {
  const records = [
    obs({ quality_kind: 'exact', collector_kind: 'api' }),
    obs({ quality_kind: 'rounded', collector_kind: 'dom_scrape' }),
    obs({ quality_kind: 'exact', collector_kind: 'dom_scrape' }),
  ];
  const res = selectLive(records, EVAL_OPTS);
  assert.equal(res.winner, null);
  assert.equal(res.reason, 'undecided_equal_quality');
  assert.deepEqual(res.tied_indexes, [0, 2]);
});

test('§9 selectLive validates its input shape', () => {
  assert.throws(() => selectLive(obs(), EVAL_OPTS), /E_RECORDS_INVALID/);
});

// ---------------------------------------------------------------------------
// §10 EQUIVALENCE PROOF.
//
// A future cutover from SOURCE_RANK to this kernel must not reorder anything.
// The proof is pairwise over EVERY legacy source value plus the unlabeled case:
// the sign of the live rank difference equals the sign of the kernel rank
// difference, for all ordered pairs. That is exactly "same relative order",
// including the graph == exact tie.
// ---------------------------------------------------------------------------

const LEGACY_CASES = [...Object.keys(SOURCE_RANK), '__absent__', '__unrecognized__'];

function liveRank(legacyCase) {
  if (legacyCase === '__absent__') return followersQuality({ followers: 100 });
  if (legacyCase === '__unrecognized__') return followersQuality({ followers_source: 'not_a_real_source' });
  return followersQuality({ followers_source: legacyCase });
}

function kernelRank(legacyCase) {
  if (legacyCase === '__absent__') return qualityRank(mapLegacySource(undefined).quality_kind);
  if (legacyCase === '__unrecognized__') return qualityRank(mapLegacySource('not_a_real_source').quality_kind);
  return qualityRank(mapLegacySource(legacyCase).quality_kind);
}

test('§10 the equivalence sweep covers every legacy source value', () => {
  assert.equal(LEGACY_CASES.length, Object.keys(SOURCE_RANK).length + 2);
  for (const key of Object.keys(SOURCE_RANK)) assert.ok(LEGACY_CASES.includes(key));
  assert.equal(LEGACY_CASES.length, 8);
});

test('§10 kernel ranks reproduce the LIVE relative order for every ordered pair', () => {
  let compared = 0;
  for (const a of LEGACY_CASES) {
    for (const b of LEGACY_CASES) {
      const live = sign(liveRank(a) - liveRank(b));
      const mapped = sign(kernelRank(a) - kernelRank(b));
      assert.equal(
        mapped,
        live,
        `relative order changed for (${a}, ${b}): live=${live} kernel=${mapped}`,
      );
      compared += 1;
    }
  }
  assert.equal(compared, LEGACY_CASES.length * LEGACY_CASES.length);
  assert.equal(compared, 64);
});

test('§10 graph and exact stay tied through the mapping (the provenance split is preserved)', () => {
  assert.equal(liveRank('graph'), liveRank('exact'));
  assert.equal(kernelRank('graph'), kernelRank('exact'));
  assert.notEqual(mapLegacySource('graph').collector_kind, mapLegacySource('exact').collector_kind);
});

test('§10 the kernel has the same number of distinct bands as the live rank', () => {
  const liveBands = new Set(LEGACY_CASES.map(liveRank));
  const kernelBands = new Set(LEGACY_CASES.map(kernelRank));
  assert.equal(liveBands.size, kernelBands.size);
  assert.equal(liveBands.size, 5);
});

test('§10 the full descending order matches, band for band', () => {
  // Array.prototype.sort is stable, so equal-rank entries keep their input
  // order — the comparison below is deterministic without a synthetic tiebreak.
  const byLive = LEGACY_CASES.slice().sort((a, b) => liveRank(b) - liveRank(a));
  const byKernel = LEGACY_CASES.slice().sort((a, b) => kernelRank(b) - kernelRank(a));
  assert.deepEqual(byKernel, byLive);
  assert.deepEqual(byLive, [
    'graph',
    'exact',
    'manual',
    'og_likes',
    'rounded',
    '__absent__',
    '__unrecognized__',
    'unknown',
  ]);
});

test('§10 comparePrecedence over mapped legacy pairs never contradicts the live rank', () => {
  for (const a of LEGACY_CASES) {
    for (const b of LEGACY_CASES) {
      const recA = obs({ quality_kind: mapLegacySourceQuality(a), collector_kind: 'dom_scrape' });
      const recB = obs({ quality_kind: mapLegacySourceQuality(b), collector_kind: 'dom_scrape' });
      const decision = comparePrecedence(recA, recB);
      const live = sign(liveRank(a) - liveRank(b));
      if (live === 0) {
        assert.equal(decision, null, `${a} vs ${b} ties live and must be UNDECIDED`);
      } else {
        assert.equal(decision, live, `${a} vs ${b}`);
      }
    }
  }
});

function mapLegacySourceQuality(legacyCase) {
  if (legacyCase === '__absent__') return mapLegacySource(undefined).quality_kind;
  if (legacyCase === '__unrecognized__') return mapLegacySource('not_a_real_source').quality_kind;
  return mapLegacySource(legacyCase).quality_kind;
}

// ---------------------------------------------------------------------------
// §11 Candidate status — this kernel is wired to nothing at this commit.
// ---------------------------------------------------------------------------

test('§11 lexical purity tripwire — best-effort, with its limits enumerated', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(KERNEL_PATH, 'utf8');

  // WHAT THIS TEST IS. A lexical scan of the kernel's own source text for the
  // DIRECT spellings of module loading and clock reads. It is a tripwire
  // against accident and drift. It is NOT a proof of purity, and it is NOT the
  // guarantee this unit rests on. (S2-P7-R1-F3 was right that the original
  // three-pattern version claimed more than a scan can deliver.)
  //
  // WHAT IT CANNOT DO — enumerated, not waved away. Every form below reaches a
  // module or the clock while matching none of the original patterns:
  //   - process.getBuiltinModule('node:fs')     ← named by S2-P7-R1-F3; now matched
  //   - Reflect.apply(Date.now, Date, [])       ← named by S2-P7-R1-F3; now matched
  //   - module.constructor._load('node:fs')
  //   - globalThis['Da' + 'te']['no' + 'w']()
  //   - new (Function('return Date'))()
  //   - eval / indirect eval of any of the above
  // The list is illustrative and CANNOT be completed: in a language with
  // computed member access and dynamic evaluation there is no closed set of
  // evasions, so no pattern set finishes the job. Adding one more pattern per
  // review round is the enumeration trap; the honest stopping point is the two
  // forms the review named plus the families they belong to, with the residual
  // limit written down here.
  //
  // WHERE THE GUARANTEE ACTUALLY LIVES — in behavior, asserted elsewhere in
  // this file: `now` and `freshnessWindowMs` have no defaults and throw when
  // omitted (§6), so a hidden clock would have nothing to feed; ranking is a
  // pure function of `quality_kind` (§3, §4); every instant must prove a
  // timezone anchor before it is compared (§12), so no answer can depend on the
  // host; and the evidence file's §3 shows the module has zero importers. Those
  // fail on real behavior change. This test only fails on the obvious spelling.
  const FORBIDDEN = [
    [/\brequire\s*\(/, 'the kernel must import nothing (require)'],
    [/\bprocess\.getBuiltinModule\s*\(/, 'the kernel must import nothing (process.getBuiltinModule)'],
    [/\bimport\s*\(/, 'the kernel must import nothing (dynamic import)'],
    [/\bDate\.now\s*\(/, 'the kernel must never read a clock (Date.now)'],
    [/\bReflect\.apply\s*\(\s*Date\.now\b/, 'the kernel must never read a clock (Reflect.apply(Date.now, ...))'],
    [/\bnew Date\s*\(/, 'the kernel must never mint an instant (new Date)'],
  ];
  for (const [pattern, why] of FORBIDDEN) {
    assert.ok(!pattern.test(src), `${why} — source matched ${pattern}`);
  }

  // A tripwire nobody proves is a tripwire nobody knows is broken: the original
  // patterns were never shown to fire. Each pattern is therefore matched
  // against a sample it MUST catch, in order.
  const SAMPLES = [
    "const fs = require('node:fs');",
    "const fs = process.getBuiltinModule('node:fs');",
    "const m = await import('node:fs');",
    'const t = Date.now();',
    'const t = Reflect.apply(Date.now, Date, []);',
    'const d = new Date();',
  ];
  assert.equal(SAMPLES.length, FORBIDDEN.length, 'every pattern needs a proving sample');
  for (let i = 0; i < FORBIDDEN.length; i += 1) {
    assert.ok(FORBIDDEN[i][0].test(SAMPLES[i]), `pattern ${i} (${FORBIDDEN[i][0]}) does not match its own sample`);
  }
});

test('§11 the legacy rank copy is untouched and still exported by its owner', () => {
  // §2.7 step 8: duplicate rank copies are removed only after all callers use
  // the shared kernel. That is §2.9's work; this unit must leave it in place.
  assert.equal(typeof SOURCE_RANK, 'object');
  assert.equal(SOURCE_RANK.og_likes, 2);
});

// ---------------------------------------------------------------------------
// §12 Instants are timezone-ANCHORED (S2-P7-R1-F1).
//
// The defect: `Date.parse('2026-08-02T00:30:00')` — no offset — is a LOCAL
// time per ECMA-262, so the epoch value depended on the host `TZ`. Against a
// `2026-08-02T03:00:00Z` tombstone the SAME capture was suppressed under
// TZ=UTC and eligible-to-supersede under TZ=America/Chicago. D10 suppression
// is not allowed to be a property of the machine.
//
// The guarantee is not observable in one process — a test run has exactly one
// host timezone — so it is proved by running one probe in CHILD PROCESSES
// under two different `TZ` values and requiring byte-identical results.
// ---------------------------------------------------------------------------

const TZ_ZONES = ['UTC', 'America/Chicago'];

// Deliberately the reviewer's own repro inputs, extended to cover every
// temporal entry point the kernel exposes (both instants of `isStale`, both of
// each tombstone predicate, and the two whole-record entry points that reach
// them). `attempt` records a throw as a code rather than letting it escape, so
// a throw and a value are equally comparable across zones.
const TZ_PROBE_SOURCE = `
'use strict';
const kernel = require(${JSON.stringify(KERNEL_PATH)});
const TOMB = '2026-08-02T03:00:00Z';
const WINDOW = { now: TOMB, freshnessWindowMs: 3600000 };
const attempt = (fn) => {
  try { return { ok: true, value: fn() }; }
  catch (err) { return { ok: false, code: String(err.message).split(':')[0] }; }
};
const rec = (capturedAt) => ({ quality_kind: 'exact', collector_kind: 'api', value: 1000, captured_at: capturedAt, superseded_by: null });
process.stdout.write(JSON.stringify({
  // (1) the exact S2-P7-R1-F1 repro: a timezone-LESS string
  naked_suppressed: attempt(() => kernel.isSuppressedByTombstone('2026-08-02T00:30:00', TOMB)),
  naked_eligible: attempt(() => kernel.supersedesTombstone('2026-08-02T00:30:00', TOMB)),
  naked_tombstone_arg: attempt(() => kernel.isSuppressedByTombstone('2026-08-02T00:30:00Z', '2026-08-02T03:00:00')),
  date_only: attempt(() => kernel.isSuppressedByTombstone('2026-08-02', TOMB)),
  // (2) the same reading, anchored — two spellings of two different instants
  utc_suppressed: attempt(() => kernel.isSuppressedByTombstone('2026-08-02T00:30:00Z', TOMB)),
  utc_eligible: attempt(() => kernel.supersedesTombstone('2026-08-02T00:30:00Z', TOMB)),
  offset_suppressed: attempt(() => kernel.isSuppressedByTombstone('2026-08-02T00:30:00-05:00', TOMB)),
  offset_eligible: attempt(() => kernel.supersedesTombstone('2026-08-02T00:30:00-05:00', TOMB)),
  // (3) epoch-millis numbers carry no timezone at all and are unaffected
  epoch_suppressed: attempt(() => kernel.isSuppressedByTombstone(1785639600000, 1785639600000)),
  epoch_eligible: attempt(() => kernel.supersedesTombstone(1785639600001, 1785639600000)),
  epoch_stale: attempt(() => kernel.isStale({ captured_at: 1785600000000 }, { now: 1785639600000, freshnessWindowMs: 3600000 })),
  // (4) freshness reads TWO instants; both are guarded
  naked_captured_at: attempt(() => kernel.isStale(rec('2026-08-02T00:30:00'), WINDOW)),
  naked_now: attempt(() => kernel.isStale(rec('2026-08-02T00:30:00Z'), { now: '2026-08-02T03:00:00', freshnessWindowMs: 3600000 })),
  anchored_stale: attempt(() => kernel.isStale(rec('2026-08-02T00:30:00Z'), WINDOW)),
  // (5) the whole-record entry points reach the same guard
  evaluate_naked: attempt(() => kernel.evaluateRecord(rec('2026-08-02T00:30:00'), WINDOW).disposition),
  evaluate_anchored: attempt(() => kernel.evaluateRecord(rec('2026-08-02T00:30:00Z'), Object.assign({ tombstoneAt: TOMB }, WINDOW)).disposition),
  select_naked: attempt(() => kernel.selectLive([rec('2026-08-02T00:30:00')], WINDOW).reason),
  select_anchored: attempt(() => kernel.selectLive([rec('2026-08-02T00:30:00Z')], WINDOW).reason),
}));
`;

let tzProbeCache = null;
function tzProbe() {
  if (tzProbeCache === null) {
    tzProbeCache = TZ_ZONES.map((zone) => ({
      zone,
      result: JSON.parse(
        execFileSync(process.execPath, ['-e', TZ_PROBE_SOURCE], {
          env: Object.assign({}, process.env, { TZ: zone }),
          encoding: 'utf8',
        }),
      ),
    }));
  }
  return tzProbeCache;
}

test('§12 the S2-P7-R1-F1 repro classifies IDENTICALLY under TZ=UTC and TZ=America/Chicago', () => {
  const [utc, chicago] = tzProbe();
  assert.equal(utc.zone, 'UTC');
  assert.equal(chicago.zone, 'America/Chicago');
  // The whole probe, not just the repro pair: any host-dependent answer
  // anywhere in the kernel's temporal surface fails this one assertion.
  assert.deepEqual(
    chicago.result,
    utc.result,
    'the kernel gave a different answer in a different host timezone',
  );
});

test('§12 a timezone-less instant is REJECTED, in both zones, at every entry point', () => {
  const rejected = [
    'naked_suppressed',
    'naked_eligible',
    'naked_tombstone_arg',
    'date_only',
    'naked_captured_at',
    'naked_now',
    'evaluate_naked',
    'select_naked',
  ];
  for (const { zone, result } of tzProbe()) {
    for (const key of rejected) {
      assert.equal(result[key].ok, false, `${key} must throw in ${zone}, got ${JSON.stringify(result[key])}`);
      assert.equal(result[key].code, 'E_INSTANT_INVALID', `${key} in ${zone}`);
    }
  }
});

test('§12 anchored strings and epoch millis still classify, and by instant not by text', () => {
  for (const { zone, result } of tzProbe()) {
    // 00:30Z is before the 03:00Z tombstone → suppressed, not eligible.
    assert.deepEqual(result.utc_suppressed, { ok: true, value: true }, zone);
    assert.deepEqual(result.utc_eligible, { ok: true, value: false }, zone);
    // 00:30-05:00 IS 05:30Z — after the tombstone, despite reading "earlier".
    assert.deepEqual(result.offset_suppressed, { ok: true, value: false }, zone);
    assert.deepEqual(result.offset_eligible, { ok: true, value: true }, zone);
    // Numbers are already epoch ms; they carry no zone to get wrong.
    assert.deepEqual(result.epoch_suppressed, { ok: true, value: true }, zone);
    assert.deepEqual(result.epoch_eligible, { ok: true, value: true }, zone);
    assert.deepEqual(result.epoch_stale, { ok: true, value: true }, zone);
    // 2.5 h old against a 1 h window.
    assert.deepEqual(result.anchored_stale, { ok: true, value: true }, zone);
    assert.deepEqual(result.evaluate_anchored, { ok: true, value: 'tombstone_suppressed' }, zone);
    assert.deepEqual(result.select_anchored, { ok: true, value: 'quality' }, zone);
  }
});

test('§12 isTimezoneAnchoredInstant accepts exactly the proven-absolute forms', () => {
  for (const good of [
    '2026-08-02T00:30:00Z',
    '2026-08-02T00:30:00.000Z',
    '2026-08-02T00:30:00.123456789Z',
    '2026-08-02T00:30:00+00:00',
    '2026-08-02T00:30:00-04:00',
    '2026-08-02T00:30:00.500+14:00',
    '2024-02-29T23:59:59Z', // a real leap day
    '2000-02-29T00:00:00Z', // century leap year
  ]) {
    assert.equal(kernel.isTimezoneAnchoredInstant(good), true, `should accept ${good}`);
  }
});

test('§12 isTimezoneAnchoredInstant rejects every ambiguous or malformed form', () => {
  for (const bad of [
    '2026-08-02T00:30:00', // THE defect: no offset at all
    '2026-08-02T00:30:00.000', // ditto, with millis
    '2026-08-02', // date only — midnight in which zone?
    '2026-08-02T00:30Z', // no seconds
    '2026-08-02T00:30:00+0200', // ISO basic-format offset
    '2026-08-02T00:30:00+02', // hour-only offset
    '2026-08-02t00:30:00z', // lowercase designators
    '2026-08-02 00:30:00Z', // space instead of T (SQL spelling)
    'Aug 2 2026 00:30:00 GMT', // engine-specific legacy shape
    '2026/08/02T00:30:00Z',
    '2026-02-30T00:00:00Z', // impossible date V8 rolls to March 2
    '2023-02-29T00:00:00Z', // 2023 is not a leap year
    '2026-13-02T00:00:00Z',
    '2026-08-32T00:00:00Z',
    '2026-08-02T24:00:00Z', // legal ISO end-of-day, but it names the NEXT date
    '2026-08-02T00:60:00Z',
    '2026-08-02T00:00:60Z',
    '2026-08-02T00:30:00+24:00',
    '2026-08-02T00:30:00+02:60',
    '  2026-08-02T00:30:00Z', // unanchored regex would have let this through
    '2026-08-02T00:30:00Z ',
    '',
    null,
    undefined,
    1785639600000, // a number is a valid INSTANT but not a valid STRING form
    new Date('2026-08-02T00:30:00Z'),
  ]) {
    assert.equal(kernel.isTimezoneAnchoredInstant(bad), false, `should reject ${String(bad)}`);
  }
});

test('§12 rejection is fail-closed everywhere: no coercion, no UTC default, no last-place ranking', () => {
  const naked = '2026-08-02T00:30:00';
  const anchored = '2026-08-02T00:30:00Z';
  const opts = { now: T0, freshnessWindowMs: DAY_MS };
  assert.throws(() => isStale(obs({ captured_at: naked }), opts), /E_INSTANT_INVALID/);
  assert.throws(() => isStale(obs(), { now: naked, freshnessWindowMs: DAY_MS }), /E_INSTANT_INVALID/);
  assert.throws(() => isSuppressedByTombstone(naked, T0), /E_INSTANT_INVALID/);
  assert.throws(() => isSuppressedByTombstone(anchored, naked), /E_INSTANT_INVALID/);
  assert.throws(() => supersedesTombstone(naked, T0), /E_INSTANT_INVALID/);
  assert.throws(() => supersedesTombstone(anchored, naked), /E_INSTANT_INVALID/);
  assert.throws(() => evaluateRecord(obs({ captured_at: naked }), opts), /E_INSTANT_INVALID/);
  assert.throws(() => selectLive([obs({ captured_at: naked })], opts), /E_INSTANT_INVALID/);
  // A rejected instant must never come back as `false`/`no_live_candidate` —
  // silently ranking an unreadable record last is the outcome this refuses.
  assert.throws(
    () => evaluateRecord(obs({ captured_at: naked }), Object.assign({ tombstoneAt: T0 }, opts)),
    /E_INSTANT_INVALID/,
  );
});

test('§12 Date objects and epoch numbers remain accepted (the guard is on STRINGS)', () => {
  const opts = { now: T0, freshnessWindowMs: DAY_MS };
  assert.equal(isStale(obs({ captured_at: new Date(T0) }), opts), false);
  assert.equal(isStale(obs({ captured_at: 0 }), { now: 0, freshnessWindowMs: 0 }), false);
  assert.equal(isSuppressedByTombstone(1000, 2000), true);
  assert.equal(supersedesTombstone(3000, 2000), true);
  assert.throws(() => isStale(obs({ captured_at: new Date('nope') }), opts), /E_INSTANT_INVALID/);
  assert.throws(() => isStale(obs({ captured_at: Number.NaN }), opts), /E_INSTANT_INVALID/);
});
