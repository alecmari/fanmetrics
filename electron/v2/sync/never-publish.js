'use strict';

// ---------------------------------------------------------------------------
// never-publish.js — the enumerated table permit list for the sync outbox
// (Stage 2.11, `docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md` rule 8).
//
// A standalone module, deliberately: 2.12 (cloud ingestion) and 2.13 (pull
// cursor) consult the SAME list without importing drain logic from
// `outbox.js`.
//
// FAIL-CLOSED, TWO-SIDED: a table is publishable only when it is BOTH (a) on
// the explicit permit allowlist and (b) NOT on the explicit never-publish
// denylist. "A table not explicitly permitted is not publishable" (contract
// rule 8) — the allowlist is the default-deny half of that; the denylist
// exists so a future accidental widening of the allowlist cannot silently
// re-permit a table this module has already named as forbidden.
//
// This module never required the legacy mesh allowlist module. ADR-001 marks
// `electron/mesh/**` do-not-reuse as Alpha transport, and that prohibition is
// on IMPORTING FROM it, not merely on the shape of its data — so the
// denylist below is this module's OWN enumeration, independently declared,
// even though its membership overlaps the legacy mesh denylist (both lists
// describe the same real-world sensitive tables).
// ---------------------------------------------------------------------------

/**
 * Tables that must NEVER be published to the cloud sync target, under any
 * circumstance. Enumerated explicitly rather than inferred.
 */
const NEVER_PUBLISH_TABLES = Object.freeze([
  'account_platforms',
  'accounts',
  'comments',
  'creative_analysis',
  'creative_asset_annotations',
  'export_history',
  'health_events',
  'post_visual_assets',
  'raw_scrape_results',
  'scrape_runs',
  // sync-machinery tables are themselves never publish candidates.
  'sync_outbox',
  'sync_outbox_watermark',
]);

/**
 * Tables explicitly permitted to enqueue outbox operations. Stage 2.11's
 * first cut wires exactly one write-model (`observations.js`); widening this
 * list is a separately reviewed follow-up, per the contract's file allowlist
 * note on scope.
 */
const PUBLISHABLE_TABLES = Object.freeze([
  'observations',
]);

class NeverPublishError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'NeverPublishError';
    this.code = code;
  }
}

const CODES = Object.freeze({
  TABLE_INVALID: 'E_OUTBOX_TABLE_INVALID',
  NEVER_PUBLISH: 'E_OUTBOX_NEVER_PUBLISH_TABLE',
  NOT_PERMITTED: 'E_OUTBOX_TABLE_NOT_PERMITTED',
});

/**
 * True only when `tableName` is on the permit allowlist AND absent from the
 * never-publish denylist. Never throws.
 */
function isPublishable(tableName) {
  return typeof tableName === 'string'
    && tableName.length > 0
    && PUBLISHABLE_TABLES.includes(tableName)
    && !NEVER_PUBLISH_TABLES.includes(tableName);
}

/**
 * FAIL-CLOSED assertion. Throws a typed `NeverPublishError` for anything not
 * explicitly permitted — including a table absent from BOTH lists entirely.
 *
 * @param {*} tableName
 * @returns {true}
 */
function assertPublishable(tableName) {
  if (typeof tableName !== 'string' || tableName.length === 0) {
    throw new NeverPublishError(CODES.TABLE_INVALID, 'table name must be a non-empty string');
  }
  if (NEVER_PUBLISH_TABLES.includes(tableName)) {
    throw new NeverPublishError(
      CODES.NEVER_PUBLISH,
      `table "${tableName}" is on the never-publish list and may never be enqueued`,
    );
  }
  if (!PUBLISHABLE_TABLES.includes(tableName)) {
    throw new NeverPublishError(
      CODES.NOT_PERMITTED,
      `table "${tableName}" is not on the outbox permit allowlist (fail-closed default deny); ` +
        `permitted tables are exactly [${PUBLISHABLE_TABLES.join(', ')}]`,
    );
  }
  return true;
}

module.exports = {
  CODES,
  NEVER_PUBLISH_TABLES,
  PUBLISHABLE_TABLES,
  NeverPublishError,
  isPublishable,
  assertPublishable,
};
