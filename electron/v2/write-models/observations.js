'use strict';

// ---------------------------------------------------------------------------
// observations write model — the ONE owner of insertion, supersession and
// tombstoning for migration 042's `observations` table (breakdown v1.3 §2.6
// step 8).
//
// =====================================================================
// CANDIDATE — NOT AN ACCEPTED WRITE PATH.
// =====================================================================
// ALIGN-1 is UNSETTLED and is the Stage D entry blocker. This module is written
// against the lane's PROVISIONAL working assumption PR-1 (ALIGN-1 Option A plus
// four riders, `docs/alpha/verification/stage2/S2-P0-PROVISIONAL-RULINGS.md`).
// It is wired to NOTHING at the commit that introduces it: the only module in
// the repository that requires it is its own test file. Nothing here may be
// described as owner-ratified.
//
// WHAT THIS MODULE DELIBERATELY DOES NOT DO
//   * It does NOT compute `dedup_key`. The key arrives as an OPAQUE input,
//     computed upstream by a future seam-isolated derivation that does not
//     exist yet. No F-SEP separator is pinned, no digest recipe is baked, and
//     the `obs1:` prefix is neither asserted nor checked. Which fields compose
//     the key is exactly what ALIGN-1 has to rule.
//   * It does NOT derive `period_bucket`. Described-period (v1.3 §2.6 step 5)
//     vs capture-day (contract §7.1 / PR-1 Rider 4) is register M6 and is open.
//     The bucket arrives as an input or stays NULL.
//   * It does NOT assume `subject_type` is the contract's `SubjectKind`
//     (PR-1 Rider 2 is a proposed ruling, not a fact) and validates no domain
//     for it.
//   * It does NOT implement re-import own-cell semantics. A re-import lands
//     wherever its supplied `dedup_key` puts it; this module adds no locator to
//     the cell and no special re-import branch.
//   * It does NOT break an equal-quality tie by recency. OC-1 (contract §8.2's
//     recency branch vs v1.3's subordinate-insert fail-safe) is an OPEN
//     AUTHORITY CONFLICT; v1.3's fail-safe is the standing default and it
//     consults no clock. See BRANCH 6.
//   * It creates no cloud mirror, no outbox row, and no sync coupling.
//
// QUALITY RANKING HAS EXACTLY ONE SOURCE: `compareQuality` from
// src/shared/observation-quality.js (the §2.7 kernel). There is deliberately no
// second ranking table in this file — a duplicate rank copy is the defect §2.7
// exists to remove.
// ---------------------------------------------------------------------------

const crypto = require('crypto');

const { getDbSafe } = require('../db/helpers/db-safe');
const {
  compareQuality,
  isCollectorKind,
  isSuppressedByTombstone,
  isTimezoneAnchoredInstant,
  qualityRank,
  supersedesTombstone,
} = require('../../../src/shared/observation-quality');
const { enqueueOperation } = require('../sync/outbox');

// ---------------------------------------------------------------------------
// STAGE 2.11 — outbox enqueue (`docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md`).
//
// Every WRITTEN branch of `_acceptOnce` enqueues the outbox operation(s) that
// describe the mutation it just made, inside the SAME `BEGIN IMMEDIATE`
// transaction `acceptObservation` already manages (contract rule 1) — no
// second transaction is opened here. A branch that writes NOTHING (branch 1
// suppressed-by-tombstone, branch 3 identical replay) enqueues nothing: there
// is no local mutation to publish.
//
// Two op kinds are enqueued, matching exactly the two kinds of DB mutation
// `_insertRow` / `_supersede` ever make:
//   'insert'                — a new observations row, in its FINAL state.
//   'update_superseded_by'  — the pre-existing live row whose superseded_by
//                             now points at the new row (only when a live
//                             incumbent existed and was superseded).
// The insert op is always enqueued first, so it always receives the lower
// `seq` — the update op's `parentOperationId` names it, and drain order
// (ascending seq) therefore never applies the child before the parent.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// OWNER RULING §1.3 — SCRAPER-ORIGIN-ONLY PUBLISH.
//
// Only scraper-collected evidence is publishable. A CSV import or a manual
// entry stays on the device that made it: its row is stamped
// `sync_eligibility = 'local_only'` at build time and NO outbox operation is
// enqueued for it — neither the insert nor the superseded_by update the
// supersession path would otherwise append.
//
// LOCAL FROZEN PAIR, not an import. The authoritative list is
// `CSV_MANUAL_COLLECTOR_KINDS` in electron/v2/sync/outbox-preflight.js (which
// reads it from 042's own collector vocabulary); a two-element constant is
// restated here rather than pulling that 1300-line preflight module into every
// observation write. The pair is also the same one 0004's
// `sync_authz.is_declared_evidence` names, so three places agree — and
// tests/observations-042.test.js pins this constant against the preflight's
// export so a drift is a test failure rather than a silent divergence.
// ---------------------------------------------------------------------------
const CSV_MANUAL_COLLECTOR_KINDS = Object.freeze(['csv_export', 'manual']);
const SYNC_ELIGIBILITY_LOCAL_ONLY = 'local_only';

/** True when this row is declared (CSV or manual) evidence and must not publish. */
function _isLocalOnlyEvidence(row) {
  return CSV_MANUAL_COLLECTOR_KINDS.includes(row && row.collector_kind);
}

function _enqueueInsert(db, row, options) {
  // Rule 9: cloud-origin rows never enqueue — skip the call entirely rather
  // than rely solely on `enqueueOperation`'s own origin check.
  if (!db || options.origin === 'cloud') return null;
  // Owner ruling §1.3: declared evidence is local-only and never enqueues.
  // Returning null is correct for the caller too — a dependent
  // `update_superseded_by` is skipped by the same rule, so no child is ever
  // left naming a parent that does not exist.
  if (_isLocalOnlyEvidence(row)) return null;
  const result = enqueueOperation(db, {
    tableName: 'observations',
    rowId: row.id,
    opKind: 'insert',
    payload: row,
    identityParts: ['observations', 'insert', row.dedup_key, String(row.capture_seq)],
    origin: options.origin || 'local',
    now: options.receivedAt,
  });
  // Round-2 ruling A5 (combined fix): return operationId unconditionally,
  // whether this call newly inserted the row or `INSERT OR IGNORE` absorbed
  // it as a legitimate crash-replay duplicate — the parent row exists
  // either way, so a dependent child's parentOperationId must still name it.
  // Returning null on the absorbed branch would enqueue the child with a
  // NULL parent even though a real parent exists, and once
  // `parent_operation_id` joins outbox.js's identity-collision comparison
  // (A5), a later replay of that child in this exact shape would newly
  // throw E_OUTBOX_IDENTITY_COLLISION instead of the correct silent
  // enqueued:false.
  return result.operationId;
}

function _enqueueSupersededByUpdate(db, { liveId, newRow, parentOperationId }, options) {
  if (!db || options.origin === 'cloud') return null;
  // Owner ruling §1.3, the second half: the update op exists only because
  // `newRow` was written, so a local-only `newRow` suppresses it too. The
  // incumbent it would have repointed keeps whatever cloud state it already
  // has — which is correct, because the row superseding it never leaves this
  // device.
  if (_isLocalOnlyEvidence(newRow)) return null;
  enqueueOperation(db, {
    tableName: 'observations',
    rowId: liveId,
    opKind: 'update_superseded_by',
    payload: { id: liveId, superseded_by: newRow.id },
    identityParts: ['observations', 'update_superseded_by', liveId, newRow.dedup_key, String(newRow.capture_seq)],
    parentOperationId: parentOperationId || null,
    origin: options.origin || 'local',
    now: options.receivedAt,
  });
}

// The columns an INSERT writes, in bind order. Every one of them is WRITE-ONCE
// per the append-only doctrine in 042's header comment; `superseded_by`,
// `sync_eligibility` and `synced_at` are the only columns this module ever
// UPDATEs, and only through the supersession / sync-envelope paths.
const INSERT_COLUMNS = Object.freeze([
  'id',
  'dedup_key',
  'capture_seq',
  'org_id',
  'subject_type',
  'subject_id',
  'subject_ref',
  'platform_key',
  'metric_key',
  'period_kind',
  'period_bucket',
  'value',
  'value_kind',
  'absent_reason',
  'captured_at',
  'received_at',
  'collector_kind',
  'collector_id',
  'quality_kind',
  'quality_claimed',
  'quality_detail',
  'confidence',
  'import_run_id',
  'source_row_ref',
  'superseded_by',
  'supersedes_tombstone',
  'sync_eligibility',
  'synced_at',
  'created_at',
]);

// A draft may not carry these: they are RECEIVER-owned, and a payload that
// asserts one is asserting authority it does not have. `received_at` is the D4
// fix in particular — it comes from the caller-supplied receiver clock and
// NEVER from the payload's own clock. Reject-on-presence, not strip-and-stamp:
// a silent strip hides the defect (contract §7.1's rule for reserved fields).
const RESERVED_DRAFT_FIELDS = Object.freeze([
  'received_at',
  'capture_seq',
  'superseded_by',
  'supersedes_tombstone',
  'created_at',
]);

// The tuple compared for "identical value AND provenance — a replay"
// (v1.3 §2.6 step 5 row 3; contract §8.2 row 1).
//
// `captured_at` is ABSENT on purpose: D4 is ratified — `captured_at` is an
// attribute, not identity — so the same value from the same collector twelve
// hours later is a replay, not a new fact. `import_run_id` is absent for the
// same class of reason: contract §8.3 defines a RETRY (a different run) that
// re-collects one cell as a duplicate, so keying replay on the run would make
// every retry a new row.
//
// `source_row_ref` IS present. Under PR-1 Rider 1 the locator is demoted out of
// identity, so a re-import that changes only the locator lands in the SAME cell
// — and including it here routes that row to the conflict table (equal quality
// ⇒ subordinate insert) instead of discarding it as a duplicate. That is the
// conservative direction: append-only never drops evidence. Excluding it would
// silently drop a row whose provenance genuinely differs.
const REPLAY_TUPLE = Object.freeze([
  'value',
  'value_kind',
  'absent_reason',
  'collector_kind',
  'collector_id',
  'quality_kind',
  'quality_claimed',
  'quality_detail',
  'confidence',
  'source_row_ref',
]);

function _err(code, message) {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  return error;
}

function _requireInstant(value, label) {
  if (!isTimezoneAnchoredInstant(value)) {
    throw _err(
      'E_INSTANT_INVALID',
      `${label}=${String(value)} is not a timezone-anchored instant ` +
        '(required form: YYYY-MM-DDTHH:MM:SS[.fff] followed by Z or ±HH:MM)',
    );
  }
  return value;
}

function _nullable(value) {
  return value === undefined || value === '' ? null : value;
}

// node:sqlite throws on `undefined` and on booleans; normalize both.
function _bindable(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function _sameProvenance(incoming, live) {
  for (const field of REPLAY_TUPLE) {
    const a = _nullable(incoming[field]);
    const b = live[field] === undefined ? null : live[field];
    if (a === null && b === null) continue;
    if (a === null || b === null) return false;
    // Numeric columns come back as numbers; compare loosely across the
    // string/number boundary a caller may cross, strictly otherwise.
    if (typeof a === 'number' || typeof b === 'number') {
      if (Number(a) !== Number(b)) return false;
      continue;
    }
    if (a !== b) return false;
  }
  return true;
}

function _validateDraft(draft) {
  if (!draft || typeof draft !== 'object') {
    throw _err('E_OBS_DRAFT_INVALID', 'draft must be an object');
  }
  for (const field of RESERVED_DRAFT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(draft, field) && draft[field] !== undefined) {
      throw _err(
        'E_OBS_RESERVED_FIELD',
        `draft may not assert receiver-owned field "${field}"`,
      );
    }
  }
  for (const field of ['dedup_key', 'subject_type', 'subject_id', 'subject_ref',
    'platform_key', 'metric_key', 'source_row_ref']) {
    if (typeof draft[field] !== 'string' || draft[field] === '') {
      throw _err('E_OBS_DRAFT_INVALID', `${field} must be a non-empty string`);
    }
  }
  // captured_at must be a timezone-anchored instant. Every D10 decision below
  // is a comparison against it, and an instant whose meaning depends on the
  // host's TZ would make suppression host-dependent (S2-P7-R1-F1).
  _requireInstant(draft.captured_at, 'captured_at');
  // Enum validation goes through the kernel, never through a local copy.
  qualityRank(draft.quality_kind);
  if (!isCollectorKind(draft.collector_kind)) {
    throw _err('E_COLLECTOR_KIND_INVALID', String(draft.collector_kind));
  }
  if (draft.quality_claimed !== undefined && draft.quality_claimed !== null) {
    qualityRank(draft.quality_claimed);
  }
  if (draft.value !== undefined && draft.value !== null && !Number.isInteger(draft.value)) {
    throw _err('E_OBS_VALUE_INVALID', 'value must be an integer or null (contract §7.1)');
  }
}

function _insertRow(db, row) {
  const placeholders = INSERT_COLUMNS.map(() => '?').join(', ');
  db.prepare(
    `INSERT INTO observations (${INSERT_COLUMNS.join(', ')}) VALUES (${placeholders})`,
  ).run(...INSERT_COLUMNS.map((column) => _bindable(row[column])));
}

function _buildRow(draft, context) {
  return {
    id: context.id,
    dedup_key: draft.dedup_key,
    capture_seq: context.captureSeq,
    org_id: _nullable(draft.org_id),
    subject_type: draft.subject_type,
    subject_id: draft.subject_id,
    subject_ref: draft.subject_ref,
    platform_key: draft.platform_key,
    metric_key: draft.metric_key,
    period_kind: _nullable(draft.period_kind),
    period_bucket: _nullable(draft.period_bucket),
    value: draft.value === undefined ? null : draft.value,
    value_kind: _nullable(draft.value_kind),
    absent_reason: _nullable(draft.absent_reason),
    captured_at: draft.captured_at,
    received_at: context.receivedAt,
    collector_kind: draft.collector_kind,
    collector_id: _nullable(draft.collector_id),
    quality_kind: draft.quality_kind,
    quality_claimed: _nullable(draft.quality_claimed),
    quality_detail: _nullable(draft.quality_detail),
    confidence: draft.confidence === undefined ? null : draft.confidence,
    import_run_id: _nullable(draft.import_run_id),
    source_row_ref: draft.source_row_ref,
    superseded_by: context.supersededBy,
    supersedes_tombstone: context.supersedesTombstone,
    // Owner ruling §1.3: a CSV or manual capture is local-only, and the row
    // says so at BUILD time rather than only at enqueue time. Stamping it here
    // means the fact is durable in the row itself — a later reader, a later
    // transport, and the cloud's own `sync_eligibility = 'eligible'` CHECK all
    // see the same answer, instead of the suppression living only in a branch
    // of the enqueue path.
    sync_eligibility: CSV_MANUAL_COLLECTOR_KINDS.includes(draft.collector_kind)
      ? SYNC_ELIGIBILITY_LOCAL_ONLY
      : _nullable(draft.sync_eligibility),
    synced_at: null,
    created_at: context.receivedAt,
  };
}

/**
 * SUPERSEDE PATH — statement order is LOAD-BEARING.
 *
 * v1.3 §2.6 step 5, verbatim: "insert the new row already pointing at the
 * incumbent, repoint the incumbent at the new row, then clear the new row's
 * `superseded_by` — so exactly one live row exists at every uniqueness check."
 * Contract §8.5 step 3 states the same three statements and the same reason.
 *
 * Live-row count after each statement, under
 * `UNIQUE(dedup_key) WHERE superseded_by IS NULL`:
 *   (a) INSERT new WITH superseded_by = live.id  → 1 live (the incumbent)
 *   (b) UPDATE live SET superseded_by = new.id   → 0 live
 *   (c) UPDATE new  SET superseded_by = NULL     → 1 live (the new row)
 * Never 2. Any other order trips the partial index or the FK.
 */
function _supersede(db, row, liveId) {
  _insertRow(db, { ...row, superseded_by: liveId });                                    // (a)
  db.prepare('UPDATE observations SET superseded_by = ? WHERE id = ?').run(row.id, liveId); // (b)
  db.prepare('UPDATE observations SET superseded_by = NULL WHERE id = ?').run(row.id);      // (c)
}

function _readLive(db, dedupKey) {
  return db.prepare(
    'SELECT * FROM observations WHERE dedup_key = ? AND superseded_by IS NULL LIMIT 1',
  ).get(dedupKey) || null;
}

/**
 * The newest tombstone for a subject, ranked by INSTANT — never by string order.
 *
 * S2-P6-R1-F2. `tombstone_at` is stored VERBATIM as evidence, and the kernel's
 * validator accepts offset-bearing instants as readily as `Z` ones, so a TEXT
 * `ORDER BY tombstone_at DESC` is a lexicographic sort over strings that do not
 * sort in instant order: '2026-07-30T23:00:00+14:00' (= 09:00Z) collates ABOVE
 * '2026-07-30T10:00:00Z' and hands D10 a boundary two hours too early, which
 * accepts a 09:30Z capture the real newest tombstone suppresses.
 *
 * The candidate set is therefore read in a stable order and reduced with the
 * SAME kernel predicate the branches below are decided by: `supersedesTombstone`
 * IS "strictly later instant than". Nothing is normalized, no stored byte is
 * rewritten, and no second epoch recipe is introduced — the ranking authority
 * stays single, exactly as it does for quality. The reduction is
 * newer-OR-EQUAL-wins over ascending ids, which reproduces the intended
 * `ORDER BY <instant> DESC, id DESC` deterministically: two tombstones naming
 * the SAME instant in different text decide every branch identically, and the
 * higher id is reported.
 *
 * Cost: the read is covered by `idx_subject_tombstones_ref` and the row count is
 * the number of times ONE subject has been deleted — bounded and tiny.
 */
function _newestTombstone(db, subjectRef) {
  const candidates = db.prepare(
    'SELECT id, subject_ref, tombstone_at FROM subject_tombstones ' +
    'WHERE subject_ref = ? ORDER BY id ASC',
  ).all(subjectRef);
  let newest = null;
  for (const candidate of candidates) {
    // Replace when the candidate is NOT strictly older than the incumbent.
    if (newest === null || !supersedesTombstone(newest.tombstone_at, candidate.tombstone_at)) {
      newest = candidate;
    }
  }
  return newest;
}

/**
 * Has this cell's chain ALREADY acknowledged this tombstone?
 *
 * S2-P6-R1-F1. §2.6 step 7's tombstone branch is the ONE-TIME transition across
 * a deletion: the first capture strictly newer than `tombstone_at` links back
 * through `supersedes_tombstone` and becomes the live row. Once that has landed,
 * the cell has a LIVE, non-tombstoned incumbent again, and every later draft is
 * an ordinary conflict against THAT incumbent — replay, higher, lower or equal
 * quality (branches 3-6). Leaving the tombstone branch armed made the branch
 * absorb every subsequent capture: an identical replay was written a second
 * time, and quality disposition was bypassed entirely.
 *
 * The question is asked of the WHOLE cell chain, not of the live row alone.
 * Rows are append-only, so the acknowledgement is permanent once written — and
 * it must be, because a later higher-quality capture supersedes the linking row
 * through branch 4 and the new live row carries no link of its own. Asking only
 * the live row would re-arm the branch behind that supersession.
 *
 * S2-P6-R2-F1 — THE QUESTION IS ASKED BY INSTANT, NEVER BY `id`. Round 1 asked
 * "is THIS tombstone id already linked", which made the acknowledgement as
 * fine-grained as the tombstone TABLE rather than as the DELETION it records.
 * `tombstone_at` is stored verbatim, so the same instant is legally spelled more
 * than once ('10:00:00Z', '12:00:00+02:00', '10:00:00+00:00'), and
 * `_newestTombstone`'s newer-OR-EQUAL reduction hands back the highest id of the
 * winning equivalence class. A second spelling of an ALREADY-CROSSED deletion is
 * therefore a new id, was read as unacknowledged, and re-armed the one-time
 * transition: an identical replay became branch 2 again and multiplied rows.
 *
 * A deletion is an INSTANT, so acknowledgement is an INSTANT-equivalence class:
 * the chain has acknowledged this tombstone iff it already links some tombstone
 * of the same subject whose instant this one is NOT STRICTLY LATER than. Only a
 * strictly later instant is a NEW deletion, and only it re-arms the transition —
 * exactly once, which is the correct D10 / §2.6 step 7 reading. The test uses
 * the kernel's `supersedesTombstone` ("strictly later instant than"), the same
 * single temporal authority every other branch is decided by: no epoch recipe is
 * added here, and no stored byte is rewritten.
 *
 * Scoped to the tombstone's own `subject_ref` as well as the cell, because an
 * acknowledgement of a DIFFERENT subject's deletion answers a different
 * question. Both legs are index-covered and the row counts are tiny (links in
 * one cell × deletions of one subject).
 */
function _tombstoneAlreadyAcknowledged(db, dedupKey, tombstone) {
  const acknowledged = db.prepare(
    'SELECT t.tombstone_at AS tombstone_at FROM observations AS o ' +
    'JOIN subject_tombstones AS t ON t.id = o.supersedes_tombstone ' +
    'WHERE o.dedup_key = ? AND t.subject_ref = ?',
  ).all(dedupKey, tombstone.subject_ref);
  for (const row of acknowledged) {
    // Equal-or-earlier instant than something already crossed ⇒ acknowledged.
    if (!supersedesTombstone(tombstone.tombstone_at, row.tombstone_at)) return true;
  }
  return false;
}

function _nextCaptureSeq(db, dedupKey) {
  // Contract §8.5 step 2: MAX over the WHOLE chain, not the live row's seq —
  // reading the live row repeats values once subordinate rows exist.
  const row = db.prepare(
    'SELECT COALESCE(MAX(capture_seq), 0) AS seq FROM observations WHERE dedup_key = ?',
  ).get(dedupKey);
  return (row ? row.seq : 0) + 1;
}

function _acceptOnce(db, draft, context) {
  // ---- §8.5 step 2: read the live row AND the newest tombstone, apply the
  // tombstone rule FIRST, then decide per the conflict table. -------------
  const tombstone = _newestTombstone(db, draft.subject_ref);
  const live = _readLive(db, draft.dedup_key);

  // =====================================================================
  // BRANCH 1 — v1.3 §2.6 step 5, table row 1.
  //   "the live row is tombstoned (step 7) and `captured_at <= tombstone_at`
  //    | none — suppressed, accounted, never silent | unchanged"
  // Decided SOLELY by captured_at vs tombstone_at (§2.6 step 7 / §8.4);
  // quality rank does not enter, and the equal-quality fail-safe does not
  // apply. The boundary is INCLUSIVE — flipping it to `<` resurrects a capture
  // taken in the same instant as the deletion.
  //
  // The tombstone is keyed on `subject_ref`, so under the PR-1 Option A posture
  // this branch is reached whether or not a live row exists at the incoming
  // `dedup_key`: contract §8.5 step 2 applies §8.4 first, unconditionally. That
  // is the strictly safer reading — the alternative silently accepts a capture
  // of a subject the owner deleted whenever the cell happens to be empty.
  // =====================================================================
  if (tombstone && isSuppressedByTombstone(draft.captured_at, tombstone.tombstone_at)) {
    return {
      ok: true,
      written: 0,
      branch: 1,
      disposition: 'suppressed_by_tombstone',
      reason: 'tombstoned_older_or_equal',
      code: 'E_SUBJECT_TOMBSTONED',      // accounted, never silent
      observation_id: null,
      live_observation_id: live ? live.id : null,
      capture_seq: null,
      supersedes_tombstone: tombstone.id,
      tombstone_id: tombstone.id,
    };
  }

  const captureSeq = _nextCaptureSeq(db, draft.dedup_key);

  // =====================================================================
  // BRANCH 2 — v1.3 §2.6 step 5, table row 2.
  //   "the live row is tombstoned (step 7) and the capture is strictly newer
  //    than `tombstone_at` | INSERT carrying `supersedes_tombstone`, then the
  //    ordinary supersession statement order below | the incoming row"
  // §2.6 step 7 is explicit that QUALITY RANK DOES NOT ENTER THIS BRANCH and
  // the equal-quality fail-safe does not apply to it, so this branch is taken
  // ahead of the replay/quality rows of the table. The table is ordered and the
  // tombstone branch is evaluated first ("the tombstone branch is evaluated
  // first, and it is the first row of the table below").
  // No resurrection: the new row is DISTINCT and merely links back.
  //
  // APPLICABILITY (S2-P6-R1-F1) — the branch is the TRANSITION across a
  // deletion, and a transition happens ONCE per (cell, tombstone). §2.6 step 7's
  // live-slot interaction is that the linking capture "supersedes the tombstoned
  // incumbent via the ordinary transaction": after it commits the cell holds a
  // live, non-tombstoned incumbent, so the next draft is an ORDINARY conflict
  // and must be disposed by branches 3-6 against that incumbent. Without this
  // guard an identical replay was written again, and quality disposition —
  // including the equal-quality fail-safe — was bypassed for every later capture
  // of a subject that had ever been deleted. S2-P6-R2-F1: the acknowledgement is
  // asked by INSTANT-equivalence class, never by tombstone id — see
  // `_tombstoneAlreadyAcknowledged`.
  // =====================================================================
  if (tombstone
    && supersedesTombstone(draft.captured_at, tombstone.tombstone_at)
    && !_tombstoneAlreadyAcknowledged(db, draft.dedup_key, tombstone)) {
    const row = _buildRow(draft, {
      id: context.id,
      captureSeq,
      receivedAt: context.receivedAt,
      supersededBy: null,
      supersedesTombstone: tombstone.id,
    });
    const enqueueOptions = { origin: context.origin, receivedAt: context.receivedAt };
    if (live) {
      _supersede(db, row, live.id);
      const parentOpId = _enqueueInsert(db, row, enqueueOptions);
      _enqueueSupersededByUpdate(db, { liveId: live.id, newRow: row, parentOperationId: parentOpId }, enqueueOptions);
    } else {
      _insertRow(db, row);
      _enqueueInsert(db, row, enqueueOptions);
    }
    return {
      ok: true,
      written: 1,
      branch: 2,
      disposition: live ? 'superseded' : 'inserted_live',
      reason: 'tombstoned_strictly_newer',
      code: null,
      observation_id: row.id,
      live_observation_id: row.id,
      capture_seq: captureSeq,
      supersedes_tombstone: tombstone.id,
      tombstone_id: tombstone.id,
      superseded_observation_id: live ? live.id : null,
    };
  }

  // ---- No incumbent: not a row of the conflict table at all. The table
  // compares "Incoming vs the live row", and there is no live row. -------
  if (!live) {
    const row = _buildRow(draft, {
      id: context.id,
      captureSeq,
      receivedAt: context.receivedAt,
      supersededBy: null,
      supersedesTombstone: null,
    });
    _insertRow(db, row);
    _enqueueInsert(db, row, { origin: context.origin, receivedAt: context.receivedAt });
    return {
      ok: true,
      written: 1,
      branch: 0,
      disposition: 'inserted_live',
      reason: 'no_incumbent',
      code: null,
      observation_id: row.id,
      live_observation_id: row.id,
      capture_seq: captureSeq,
      supersedes_tombstone: null,
      tombstone_id: tombstone ? tombstone.id : null,
    };
  }

  // =====================================================================
  // BRANCH 3 — table row 3.
  //   "identical value and provenance — a replay | none | unchanged; answer
  //    the caller with the existing row's ID"
  // An identical replay writes NOTHING AT ALL.
  // =====================================================================
  if (_sameProvenance(draft, live)) {
    return {
      ok: true,
      written: 0,
      branch: 3,
      disposition: 'duplicate',
      reason: 'replay_identical_value_and_provenance',
      code: null,
      observation_id: live.id,           // the caller gets the EXISTING row's id
      live_observation_id: live.id,
      capture_seq: live.capture_seq,
      supersedes_tombstone: null,
      tombstone_id: tombstone ? tombstone.id : null,
    };
  }

  // Quality comparison — the ONE ranking authority (§2.7 kernel).
  const cmp = compareQuality(draft.quality_kind, live.quality_kind);

  const row = _buildRow(draft, {
    id: context.id,
    captureSeq,
    receivedAt: context.receivedAt,
    supersededBy: null,
    supersedesTombstone: null,
  });

  // =====================================================================
  // BRANCH 4 — table row 4.
  //   "strictly higher quality rank | INSERT, then `live.superseded_by = new`
  //    | the incoming row"
  // Quality beats recency. No clock is consulted.
  // =====================================================================
  if (cmp > 0) {
    _supersede(db, row, live.id);
    const enqueueOptions4 = { origin: context.origin, receivedAt: context.receivedAt };
    const parentOpId4 = _enqueueInsert(db, row, enqueueOptions4);
    _enqueueSupersededByUpdate(db, { liveId: live.id, newRow: row, parentOperationId: parentOpId4 }, enqueueOptions4);
    return {
      ok: true,
      written: 1,
      branch: 4,
      disposition: 'superseded',
      reason: 'strictly_higher_quality',
      code: null,
      observation_id: row.id,
      live_observation_id: row.id,
      capture_seq: captureSeq,
      supersedes_tombstone: null,
      tombstone_id: tombstone ? tombstone.id : null,
      superseded_observation_id: live.id,
    };
  }

  // =====================================================================
  // BRANCH 5 — table row 5.
  //   "strictly lower quality rank | INSERT with `new.superseded_by = live`
  //    (subordinate) | the incumbent"
  // The earlier capture stays readable; the losing row is durably stored.
  //
  // BRANCH 6 — table row 6.
  //   "equal quality rank, differing value | INSERT with
  //    `new.superseded_by = live` (subordinate) — fail-safe default"
  // OC-1 IS OPEN: contract §8.2 would promote the newer capture at equal
  // quality; v1.3 §2.6 step 5 binds the opposite and says, verbatim, "do not
  // implement an automatic tie-break". This module implements NO tie-break and
  // CONSULTS NO CLOCK here — the incumbent stays live and the competitor is
  // stored subordinate. It is reversible the moment the owner rules, because
  // every losing row is still present, in `capture_seq` order.
  // The two branches share one statement (the subordinate insert) and are
  // reported apart so the fail-safe is observable.
  // =====================================================================
  const subordinateRow = { ...row, superseded_by: live.id };
  _insertRow(db, subordinateRow);
  _enqueueInsert(db, subordinateRow, { origin: context.origin, receivedAt: context.receivedAt });
  return {
    ok: true,
    written: 1,
    branch: cmp === 0 ? 6 : 5,
    disposition: 'stored_subordinate',
    reason: cmp === 0 ? 'equal_quality_fail_safe' : 'strictly_lower_quality',
    code: null,
    observation_id: row.id,
    live_observation_id: live.id,        // the incumbent stays live
    capture_seq: captureSeq,
    supersedes_tombstone: null,
    tombstone_id: tombstone ? tombstone.id : null,
  };
}

/**
 * Accept one observation draft, taking exactly one branch of breakdown v1.3
 * §2.6 step 5's conflict table.
 *
 * @param {object} draft
 *   Required: `dedup_key` (OPAQUE — computed upstream, never here),
 *   `subject_type`, `subject_id`, `subject_ref`, `platform_key`, `metric_key`,
 *   `source_row_ref`, `captured_at` (timezone-anchored), `collector_kind`,
 *   `quality_kind`.
 *   Optional: `org_id`, `period_kind`, `period_bucket`, `value` (integer|null),
 *   `value_kind`, `absent_reason`, `collector_id`, `quality_claimed`,
 *   `quality_detail`, `confidence`, `import_run_id`, `sync_eligibility`.
 *   REJECTED on presence: `received_at`, `capture_seq`, `superseded_by`,
 *   `supersedes_tombstone`, `created_at`.
 *
 * @param {object} options
 *   `receivedAt`  REQUIRED — the RECEIVER clock, supplied by the caller. This
 *                 is the D4 fix: the payload's own clock is never used for it,
 *                 and a draft that tries to assert it is rejected.
 *   `db`          optional injected DatabaseSync (defaults to getDbSafe()).
 *   `newId`       optional id minter (defaults to crypto.randomUUID).
 *   `manageTransaction` default true — set false when the caller already owns
 *                 a transaction.
 *
 * STAGE 2.11 round-2 ruling A2: `origin` is NOT an accepted option on this
 * public mutation path. Echo suppression (a row applied locally because it
 * arrived FROM the cloud must not generate an outbox operation that would
 * publish it right back — the seam 2.13 depends on) is a TRUSTED capability,
 * not something an ordinary caller can opt itself into by passing a string.
 * Use `applyCloudObservation` (below) — the DISTINCT seam reserved for the
 * cloud-apply path — instead.
 *
 * @returns {object|null} the branch result, or null when SQLite is unavailable.
 */
function acceptObservation(draft, options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'origin')) {
    throw _err(
      'E_OBS_ORIGIN_NOT_SUPPORTED',
      'options.origin is not accepted by acceptObservation — an ordinary mutation caller ' +
        'may not opt itself out of publication; use applyCloudObservation for the trusted ' +
        'cloud-apply seam',
    );
  }
  return _acceptObservationImpl(draft, options, 'local');
}

/**
 * The TRUSTED cloud-apply seam (STAGE 2.11 round-2 ruling A2). Performs the
 * exact same local mutation as `acceptObservation`, but with the outbox
 * enqueue suppressed (rule 9 echo suppression) — reserved for the future
 * Stage 2.13 cloud-apply path, which is the ONLY caller entitled to assert
 * "this row arrived from the cloud, do not publish it back". An ordinary
 * mutation caller has no way to reach this suppression through the public
 * `acceptObservation` entry point.
 *
 * @param {object} draft   same shape as `acceptObservation`'s `draft`.
 * @param {object} options same shape as `acceptObservation`'s `options`
 *                 (`receivedAt`, `db`, `newId`, `manageTransaction`) — no
 *                 `origin` option here either; the cloud origin is implicit
 *                 to this seam, not caller-asserted.
 * @returns {object|null} the branch result, or null when SQLite is unavailable.
 */
function applyCloudObservation(draft, options = {}) {
  return _acceptObservationImpl(draft, options, 'cloud');
}

function _acceptObservationImpl(draft, options, origin) {
  const db = options.db || getDbSafe();
  if (!db) return null;

  if (options.receivedAt === undefined || options.receivedAt === null) {
    throw _err(
      'E_RECEIVER_CLOCK_REQUIRED',
      'options.receivedAt is required — received_at is the receiver clock (D4) ' +
        'and is never taken from the payload',
    );
  }
  _requireInstant(options.receivedAt, 'receivedAt');
  _validateDraft(draft);

  const context = {
    id: typeof options.newId === 'function' ? options.newId() : crypto.randomUUID(),
    receivedAt: options.receivedAt,
    origin,
  };
  const manage = options.manageTransaction !== false;

  // Round-2 ruling R4: fail closed. `manageTransaction: false` asserts the
  // caller already owns an open transaction — this function never opens or
  // commits its own in that mode. If no transaction is actually active,
  // SQLite would autocommit each statement individually the moment work
  // starts (observed: the supersession's writes commit standalone, then the
  // outbox enqueue throws, leaving the mutation half-applied with no
  // transaction left to roll it back). Refuse BEFORE any work, not after.
  // `db.isTransaction` is node:sqlite's own accurate signal for this.
  if (!manage && !db.isTransaction) {
    throw _err(
      'E_OBS_TRANSACTION_REQUIRED',
      'options.manageTransaction is false but no transaction is active (db.isTransaction is false) — ' +
        'the caller must open its own transaction before calling acceptObservation with manageTransaction: false',
    );
  }

  // Contract §8.5 step 5: on SQLITE_BUSY or a unique-constraint race, roll back,
  // re-read the live row and retry ONCE; a second failure fails the accept with
  // a typed error — never a silent drop, never a partial chain.
  //
  // `BEGIN IMMEDIATE` acquires the RESERVED lock, so it is the statement MOST
  // likely to meet a competing writer — it must sit INSIDE the guard, not in
  // front of it (S2-P6-R1-F3). Outside, the ordinary concurrent-writer
  // SQLITE_BUSY escaped raw, before the rollback/retry this comment promises and
  // without the typed `E_OBS_WRITE_CONTENTION` a caller distinguishes contention
  // by. `began` tracks whether there is a transaction to roll back: when BEGIN
  // itself is what failed there is none, and issuing ROLLBACK would raise a
  // second, misleading error over the first.
  let attempt = 0;
  for (;;) {
    let began = false;
    try {
      if (manage) {
        db.exec('BEGIN IMMEDIATE');
        began = true;
      }
      const result = _acceptOnce(db, draft, {
        ...context,
        // A retry mints a fresh id so a partially-visible first attempt can
        // never collide with the retry on the PRIMARY KEY.
        id: attempt === 0
          ? context.id
          : (typeof options.newId === 'function' ? options.newId() : crypto.randomUUID()),
      });
      if (manage) db.exec('COMMIT');
      return result;
    } catch (err) {
      if (manage && began) {
        try { db.exec('ROLLBACK'); } catch (_) { /* SQLite may have aborted it already */ }
      }
      const message = String((err && err.message) || '');
      // Retry only when THIS call owns the transaction. When the caller owns it
      // the rollback was not ours to issue, so a retry would run inside an
      // aborted transaction and is refused rather than faked.
      const retryable = manage
        && /SQLITE_BUSY|database is locked|UNIQUE constraint failed/i.test(message);
      if (retryable && attempt === 0) {
        attempt += 1;
        continue;
      }
      if (retryable) {
        throw _err('E_OBS_WRITE_CONTENTION', message);
      }
      throw err;
    }
  }
}

/**
 * Record a subject tombstone (v1.3 §2.6 step 7 / contract §8.4). `tombstoneAt`
 * is the RECEIVER clock at tombstone time, supplied by the caller for the same
 * reason `receivedAt` is.
 *
 * Idempotent on `(subject_ref, tombstone_at)`: re-recording the same deletion
 * returns the existing row rather than minting a second one.
 */
function recordSubjectTombstone(input = {}, options = {}) {
  const db = options.db || getDbSafe();
  if (!db) return null;

  const subjectRef = input.subject_ref;
  const accountId = input.account_id;
  if (typeof subjectRef !== 'string' || subjectRef === '') {
    throw _err('E_TOMBSTONE_INVALID', 'subject_ref must be a non-empty string');
  }
  if (typeof accountId !== 'string' || accountId === '') {
    throw _err('E_TOMBSTONE_INVALID', 'account_id must be a non-empty string');
  }
  if (options.tombstoneAt === undefined || options.tombstoneAt === null) {
    throw _err('E_RECEIVER_CLOCK_REQUIRED', 'options.tombstoneAt is required (receiver clock)');
  }
  _requireInstant(options.tombstoneAt, 'tombstoneAt');

  const existing = db.prepare(
    'SELECT id FROM subject_tombstones WHERE subject_ref = ? AND tombstone_at = ? LIMIT 1',
  ).get(subjectRef, options.tombstoneAt);
  if (existing) {
    return { ok: true, id: existing.id, inserted: false };
  }

  db.prepare(
    'INSERT INTO subject_tombstones (subject_ref, tombstone_at, account_id, reason, created_at) ' +
    'VALUES (?, ?, ?, ?, ?)',
  ).run(subjectRef, options.tombstoneAt, accountId, _bindable(_nullable(input.reason)), options.tombstoneAt);

  const row = db.prepare(
    'SELECT id FROM subject_tombstones WHERE subject_ref = ? AND tombstone_at = ? LIMIT 1',
  ).get(subjectRef, options.tombstoneAt);
  return { ok: true, id: row.id, inserted: true };
}

/**
 * Open an import-run ledger row. `startedAt` is the receiver clock.
 */
function startImportRun(input = {}, options = {}) {
  const db = options.db || getDbSafe();
  if (!db) return null;
  if (options.startedAt === undefined || options.startedAt === null) {
    throw _err('E_RECEIVER_CLOCK_REQUIRED', 'options.startedAt is required (receiver clock)');
  }
  _requireInstant(options.startedAt, 'startedAt');
  if (typeof input.source_kind !== 'string' || input.source_kind === '') {
    throw _err('E_IMPORT_RUN_INVALID', 'source_kind must be a non-empty string');
  }

  const id = input.id || (typeof options.newId === 'function' ? options.newId() : crypto.randomUUID());
  db.prepare(`
    INSERT INTO import_runs
      (id, org_id, started_at, finished_at, status, source_kind, source_ref,
       source_hash, agent, device_id, stats_json, facets_json, created_at)
    VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    _bindable(_nullable(input.org_id)),
    options.startedAt,
    input.status || 'running',
    input.source_kind,
    _bindable(_nullable(input.source_ref)),
    _bindable(_nullable(input.source_hash)),
    _bindable(_nullable(input.agent)),
    _bindable(_nullable(input.device_id)),
    typeof input.stats_json === 'string' ? input.stats_json : JSON.stringify(input.stats || {}),
    typeof input.facets_json === 'string' ? input.facets_json : JSON.stringify(input.facets || {}),
    options.startedAt,
  );
  return { ok: true, id };
}

/**
 * Close an import-run ledger row. `finishedAt` is the receiver clock.
 * import_runs is a LEDGER, not evidence — its status/stats are mutable by
 * design, and the append-only doctrine of `observations` does not extend to it.
 */
function finishImportRun(input = {}, options = {}) {
  const db = options.db || getDbSafe();
  if (!db) return null;
  if (typeof input.id !== 'string' || input.id === '') {
    throw _err('E_IMPORT_RUN_INVALID', 'id must be a non-empty string');
  }
  if (options.finishedAt === undefined || options.finishedAt === null) {
    throw _err('E_RECEIVER_CLOCK_REQUIRED', 'options.finishedAt is required (receiver clock)');
  }
  _requireInstant(options.finishedAt, 'finishedAt');

  const info = db.prepare(`
    UPDATE import_runs
       SET finished_at = ?, status = ?, stats_json = COALESCE(?, stats_json),
           facets_json = COALESCE(?, facets_json)
     WHERE id = ?
  `).run(
    options.finishedAt,
    input.status || 'succeeded',
    input.stats ? JSON.stringify(input.stats) : null,
    input.facets ? JSON.stringify(input.facets) : null,
    input.id,
  );
  return { ok: true, changed: Number(info.changes) };
}

module.exports = {
  acceptObservation,
  applyCloudObservation,
  recordSubjectTombstone,
  startImportRun,
  finishImportRun,
  INSERT_COLUMNS,
  REPLAY_TUPLE,
  RESERVED_DRAFT_FIELDS,
};
