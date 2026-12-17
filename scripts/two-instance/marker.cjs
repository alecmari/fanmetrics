'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// scripts/two-instance/marker.cjs — THE ONE DERIVATION the two-instance proof
// shares between the instance runner and the convergence verifier.
//
// The proof turns on a single question: "is the row device B holds THE row
// device A wrote?". Answering it needs a value both halves can compute
// independently from one short string the operator types (`--marker`), and it
// needs them to compute it THE SAME WAY. Two copies of the rule would be two
// opinions about what convergence means, and the first time they drifted the
// verifier would report NOT-CONVERGED for a run that had actually converged
// (or, far worse, CONVERGED for one that had not).
//
// So this file is the derivation, once. `run-instance.cjs` uses it to build the
// observation; `verify-convergence.cjs` uses it to find that observation. It is
// PURE — no database, no clock, no network, no filesystem — which is what makes
// it cheap to unit-test and impossible to get subtly out of step.
//
// NOTHING HERE IS PRODUCT CODE. It builds an evidence fixture for a rehearsal,
// and it is deliberately confined to this directory.
// ---------------------------------------------------------------------------

const crypto = require('node:crypto');

const { deriveDedupKey, derivePeriodBucket } = require('../../src/shared/dedup-key');
const { deriveIdentity } = require('../../src/shared/identity-census');

/**
 * The account handle the proof's observation is about. It is a MARKER-SCOPED
 * fixture handle, not a real account: two-instance runs must never collide with
 * a real artist's evidence, and a handle carrying the marker makes every row
 * this harness ever wrote greppable and attributable.
 */
function markerHandle(marker) {
  return `two-instance-${_slug(marker)}`;
}

/** The platform slot each ROLE holds this account under. */
const SLOT_BY_ROLE = Object.freeze({ A: 'instagram_2', B: 'instagram_5' });

/**
 * The DEVICE-LOCAL account id for one role. Deliberately DIFFERENT per role:
 * `subject_id` and `platform_key` are device-local by nature (migration 0005
 * drops them on the way up), so B landing A's row under B's OWN ids is the
 * thing the subject-resolver seam exists to do, and a shared id would hide it.
 */
function markerAccountId(marker, role) {
  return `two-instance-${String(role).toLowerCase()}-${_slug(marker)}`;
}

/**
 * The normalized cross-device identity, derived with the ONE real derivation
 * (`identity-census.js`), never by string-building an `acct:` ref by hand.
 * Both roles derive the SAME ref because both hold the same handle.
 */
function markerSubjectRef(marker) {
  const handle = markerHandle(marker);
  const identity = deriveIdentity(
    markerAccountId(marker, 'A'),
    null,
    SLOT_BY_ROLE.A,
    { username: handle },
  );
  return identity && identity.subject_ref;
}

/** Every observation this harness writes is anchored to one fixed instant. */
const CAPTURED_AT = '2026-08-05T00:00:00Z';
const PERIOD_BUCKET = derivePeriodBucket(CAPTURED_AT);
const METRIC_KEY = 'followers';
const COLLECTOR_ID = 'two-instance.harness.v1';

/**
 * The distinctive metric value for a marker.
 *
 * Derived from a SHA-256 of the marker so two different markers cannot collide
 * by accident, and bounded into a band no real follower count occupies
 * (900,000,000 + 0..9,999,999) so a value found in a database is unmistakably
 * this harness's and never mistakable for evidence.
 */
function markerValue(marker) {
  const digest = crypto.createHash('sha256').update(_requireMarker(marker), 'utf8').digest();
  return 900000000 + (digest.readUInt32BE(0) % 10000000);
}

/**
 * The natural key (`dedup_key`) the marker's observation occupies, computed
 * with the REAL Option A derivation. The verifier finds the row by THIS, not by
 * scanning for a value, so a matching row is matching in identity and not only
 * in appearance.
 */
function markerDedupKey(marker) {
  return deriveDedupKey({
    subject_kind: 'platform_account',
    subject_ref: markerSubjectRef(marker),
    metric: METRIC_KEY,
    period_kind: 'day',
    period_bucket: PERIOD_BUCKET,
    collector_id: COLLECTOR_ID,
  });
}

/**
 * The scraper-origin draft device A accepts, in the shape a collector hands
 * `electron/v2/write-models/observations.js`.
 *
 * `collector_kind: 'dom_scrape'` is load-bearing and is NOT a decoration: owner
 * ruling §1.3 permits only scraper-origin rows to publish, and a `csv_export`
 * or `manual` row would be stamped local-only and never leave the device — so a
 * harness that used one would prove nothing about sync.
 */
function markerDraft(marker, role, orgId) {
  return {
    dedup_key: markerDedupKey(marker),
    subject_type: 'platform_account',
    subject_id: markerAccountId(marker, role),
    subject_ref: markerSubjectRef(marker),
    platform_key: SLOT_BY_ROLE[role],
    metric_key: METRIC_KEY,
    org_id: orgId,
    period_kind: 'day',
    period_bucket: PERIOD_BUCKET,
    value: markerValue(marker),
    value_kind: 'count',
    captured_at: CAPTURED_AT,
    collector_kind: 'dom_scrape',
    collector_id: COLLECTOR_ID,
    quality_kind: 'exact',
    source_row_ref: `two-instance:${_slug(marker)}`,
  };
}

/** Lower-case, dash-safe, and bounded — a marker is an operator's short string. */
function _slug(marker) {
  return _requireMarker(marker).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
}

function _requireMarker(marker) {
  if (typeof marker !== 'string' || marker.trim() === '') {
    throw new Error('E_TWO_INSTANCE_MARKER_REQUIRED: --marker must be a non-empty string');
  }
  return marker.trim();
}

module.exports = {
  CAPTURED_AT,
  PERIOD_BUCKET,
  METRIC_KEY,
  COLLECTOR_ID,
  SLOT_BY_ROLE,
  markerHandle,
  markerAccountId,
  markerSubjectRef,
  markerValue,
  markerDedupKey,
  markerDraft,
};
