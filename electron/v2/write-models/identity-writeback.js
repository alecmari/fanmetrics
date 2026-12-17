'use strict';

// ---------------------------------------------------------------------------
// OG-6 — THE IDENTITY WRITE-BACK.
//
// This is the first mechanism in the product by which a scrape result can
// change what an account row IS, rather than only what it measures. The owner
// gate approved it in ONE narrow shape and no other:
//
//   * write-ONCE, on first observation;
//   * a captured id that DISAGREES with a stored non-empty id is a TYPED
//     REFUSAL for owner adjudication — never a silent re-key;
//   * IDENTITY-AWARE never-clobber: a value from which a resolvable
//     `external_key` derives is never overwritten and never out-ranked;
//   * an OG-9(b) first-observed timestamp is recorded beside every captured id
//     (director amendment D-U3C-3: U3c owns this — nothing in the tree
//     implemented it before).
//
// WHERE THE WRITE LANDS, AND WHY IT CANNOT LAND ANYWHERE ELSE
// ----------------------------------------------------------
// `account_platforms` is a MIRROR, rebuilt from accounts.json on every save
// (electron/v2/write-models/accounts.js `mirrorAccountsData`). Two consequences
// bind this module absolutely:
//
//   (a) a direct SQLite `UPDATE account_platforms SET external_id = …` is
//       ERASED by the next mirror pass — so a SQLite-side backfill is not a
//       backfill, it is a delay;
//   (b) the mirror maps `pc.username`, `pc.pageId`, `pc.externalId` and
//       `pc.url || pc.profileUrl`, and NOTHING ELSE. There is no `pc.channelId`
//       mapping, so a value written there never reaches `external_id` at all.
//
// Therefore identity lands in accounts.json at `pc.externalId`, through the
// sanctioned `store.updateAccount` path, and the mirror carries it. This module
// computes the DECISION and mutates the in-memory platform config; the caller
// performs the single sanctioned write. (Director amendment D-U3C-2: the
// handoff's "additive migration backfilling stable IDs" wording is superseded
// by this code reality — the migration's SPIRIT, one-time and idempotent and
// provable, is preserved; its mechanism is the accounts store.)
//
// THE ASYMMETRY THAT GOVERNS EVERY BRANCH BELOW
// ---------------------------------------------
// OS-P4.5, applied one layer upstream of `subject-resolver.js:262-286`: both
// values present and equal → that value; exactly one present → that value; both
// present and different → refuse, quarantine, the owner adjudicates. An
// UNDER-merge (nothing written, owner asked) is always acceptable. An
// OVER-merge — attaching one artist's evidence to another — never is.
// ---------------------------------------------------------------------------

const {
  EXTERNAL_KEY_RULES,
  NON_DISCHARGEABLE_OBLIGATIONS,
  deriveIdentity,
  deriveExternalKeyFromValue,
} = require('../../../src/shared/identity-census');
const { getBasePlatform } = require('../db/helpers/platform');
const { recordHealthEvent } = require('./health-events');

// Which payload key carries the captured id for each base platform, and which
// key carries its provenance marker. Taken from the U3b emission sites, which
// are INPUT to this unit and are not edited here:
//   src/scrapers/twitch.js        external_id  / identity_source (Helix user id)
//   src/scrapers/youtube.js       channel_id   / identity_source
//   src/scrapers/youtubemusic.js  artist_id    / artist_id_source
//   src/scrapers/facebook.js      page_id      / page_id_source
//
// Provenance is VALUE-COUPLED across all four scrapers: the marker is non-null
// if and only if the id is non-null, and the key is always present so "this
// path ran and produced nothing" is stated rather than implied.
const CAPTURE_FIELDS = Object.freeze({
  twitch: Object.freeze({ id: 'external_id', source: 'identity_source' }),
  youtube: Object.freeze({ id: 'channel_id', source: 'identity_source' }),
  youtubemusic: Object.freeze({ id: 'artist_id', source: 'artist_id_source' }),
  facebook: Object.freeze({ id: 'page_id', source: 'page_id_source' }),
});

// Base platforms carrying an owner gate that NO evidence available to this
// campaign can discharge. Derived from the census module's own
// NON_DISCHARGEABLE_OBLIGATIONS so the two cannot drift: both of those
// obligations are facebook's (OG-4 Page-vs-personal-profile, undistinguished by
// the U3b probe, and the app-scoped-id hazard). While either is open, a
// facebook id must not be landed — a landed id would make `deriveIdentity`
// resolve the slot and the row would lift, which is a unit failure, not a
// bonus. The candidate is still COMPUTED and the refusal is still typed and
// surfaced, so the machinery is exercised end to end.
const OWNER_GATED_BASE_PLATFORMS = Object.freeze(
  NON_DISCHARGEABLE_OBLIGATIONS.some(o => o.startsWith('OG-4') || o.startsWith('FB-'))
    ? ['facebook']
    : []
);

const ACTION = Object.freeze({
  WRITE: 'write',
  NOOP: 'noop',
  REFUSE: 'refuse',
});

const REFUSAL = Object.freeze({
  DISAGREEMENT: 'E_IDENTITY_CAPTURE_DISAGREES_WITH_STORED',
  WOULD_REKEY: 'E_IDENTITY_WRITE_WOULD_REKEY_RESOLVABLE_SLOT',
  UNPARSEABLE: 'E_IDENTITY_CAPTURE_UNPARSEABLE',
  NO_PROVENANCE: 'E_IDENTITY_CAPTURE_WITHOUT_PROVENANCE',
  OWNER_GATE_OPEN: 'E_IDENTITY_WRITE_BLOCKED_BY_OPEN_OWNER_GATE',
});

const NOOP_REASON = Object.freeze({
  NO_RULE: 'no_rule_for_platform',
  NO_CAPTURE_PATH: 'no_capture_path_for_platform',
  NO_CAPTURED_ID: 'no_captured_id_in_payload',
  NO_PLATFORM_CONFIG: 'no_platform_config',
  ALREADY_RECORDED: 'already_recorded_identically',
});

// `''` and `null` are ONE fact (director amendment D-U3C-4). `youtubemusic`
// keeps emitting `artist_id: ''` in the nothing-captured case under the
// ratified additive-only law, while twitch / youtube / facebook emit `null`.
// Reading `''` as "captured but empty" would make youtubemusic look
// captured-but-blank on every run that captured nothing.
function presentString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Decide whether a scrape payload may write identity into a platform slot.
 *
 * PURE. It reads, it decides, it explains. It opens no database, touches no
 * file and mutates nothing — `applyIdentityWriteBack` performs the mutation and
 * the caller performs the single sanctioned `store.updateAccount`.
 *
 * @param {object}  args
 * @param {string}  args.platformKey     — e.g. `youtubemusic`, `facebook_2`
 * @param {object}  args.platformConfig  — the live `pc` object from accounts.json
 * @param {object}  args.payload         — the raw scraper result
 * @param {string}  args.now             — injected ISO timestamp (no clock here)
 * @returns {object} a decision: { action, reason|code, ... }
 */
function planIdentityWriteBack({ platformKey, platformConfig, payload, now }) {
  const basePlatform = getBasePlatform(platformKey);
  const base = { platform_key: platformKey, base_platform: basePlatform };

  if (!Object.prototype.hasOwnProperty.call(EXTERNAL_KEY_RULES, basePlatform)) {
    return { ...base, action: ACTION.NOOP, reason: NOOP_REASON.NO_RULE };
  }
  const fields = CAPTURE_FIELDS[basePlatform];
  if (!fields) return { ...base, action: ACTION.NOOP, reason: NOOP_REASON.NO_CAPTURE_PATH };
  if (!platformConfig || typeof platformConfig !== 'object') {
    return { ...base, action: ACTION.NOOP, reason: NOOP_REASON.NO_PLATFORM_CONFIG };
  }

  const capturedId = presentString(payload && payload[fields.id]);
  const capturedSource = presentString(payload && payload[fields.source]);
  if (!capturedId) {
    // Nothing was captured. This is the ordinary case for a run that could not
    // reach the identity path, and it is not a refusal — there is nothing to
    // disagree with.
    return { ...base, action: ACTION.NOOP, reason: NOOP_REASON.NO_CAPTURED_ID };
  }

  // A marker-less id is UNDISCHARGEABLE: the census cannot tell "the platform
  // confirmed this id" from "the operator typed it into a box", and facebook's
  // `pageId` field provably carries both kinds of value. Refusing here keeps a
  // value that can never satisfy a proof obligation out of the identity field
  // in the first place.
  if (!capturedSource) {
    return {
      ...base,
      action: ACTION.REFUSE,
      code: REFUSAL.NO_PROVENANCE,
      captured_id: capturedId,
      message: `a ${basePlatform} identity was captured with no provenance marker (${fields.source}); an id whose capture path is unnamed can never discharge a proof obligation, so it is not landed`,
    };
  }

  // The captured value must be a legal identity for this platform IN THE FIELD
  // IT WOULD LAND IN. `pc.externalId` is an OPAQUE_PLATFORM_ID field, so the
  // check is `deriveIdentity` over a slot carrying only that value — the same
  // single derivation the resolver re-runs, never a second parser.
  const candidate = deriveIdentity('candidate', '', platformKey, { externalId: capturedId });
  if (!candidate.resolved) {
    return {
      ...base,
      action: ACTION.REFUSE,
      code: REFUSAL.UNPARSEABLE,
      captured_id: capturedId,
      captured_source: capturedSource,
      message: `the captured ${basePlatform} id ${JSON.stringify(capturedId)} does not parse as an identity for this platform (${candidate.unresolved_reason}); it is refused rather than repaired into something that passes`,
    };
  }

  const storedId = presentString(platformConfig.externalId);

  // OS-P4.5 at the capture layer. Both present and DIFFERENT → refuse, leave
  // the stored value exactly as it was, and hand the contradiction to the
  // owner. Re-keying here would silently move every future observation of this
  // slot onto a different subject_ref — and subject_ref is also the tombstone
  // and dedup join key, so there is no repair path once cloud rows exist.
  if (storedId && storedId !== capturedId) {
    return {
      ...base,
      action: ACTION.REFUSE,
      code: REFUSAL.DISAGREEMENT,
      captured_id: capturedId,
      captured_source: capturedSource,
      stored_id: storedId,
      message: `captured ${basePlatform} id ${JSON.stringify(capturedId)} disagrees with the stored id ${JSON.stringify(storedId)}; the stored value is left untouched and the contradiction is raised for owner adjudication, never silently re-keyed`,
    };
  }

  // IDENTITY-AWARE NEVER-CLOBBER. The slot may already carry a resolvable
  // external_key in another field — the live shape proves it: both youtubemusic
  // rows hold `music.youtube.com/channel/UC…` in `username`. `externalId` is
  // FIRST in RAW_IDENTITY_FIELDS precedence, so landing a disagreeing id there
  // would out-rank and effectively erase that anchor without overwriting a
  // single byte of it. Same asymmetry, same answer: refuse.
  const conflicting = [];
  for (const field of ['username', 'url', 'profileUrl', 'pageId']) {
    const hit = deriveExternalKeyFromValue(basePlatform, platformConfig[field]);
    if (hit && hit.external_key !== candidate.external_key) {
      conflicting.push({ field, derives: hit.external_key });
    }
  }
  if (conflicting.length > 0) {
    return {
      ...base,
      action: ACTION.REFUSE,
      code: REFUSAL.WOULD_REKEY,
      captured_id: capturedId,
      captured_source: capturedSource,
      candidate_external_key: candidate.external_key,
      conflicting_fields: conflicting,
      message: `landing the captured ${basePlatform} id would out-rank an existing resolvable identity on this slot (${conflicting.map(c => `${c.field} → ${c.derives}`).join(', ')}); the write is refused and the disagreement is raised for owner adjudication`,
    };
  }

  // An owner gate that no evidence in this campaign can discharge blocks the
  // LANDING, not the machinery: the candidate above was computed, checked and
  // proven parseable, and it is reported — it is simply not written, because a
  // landed id would resolve the slot and lift a row the owner has not cleared.
  if (OWNER_GATED_BASE_PLATFORMS.includes(basePlatform)) {
    return {
      ...base,
      action: ACTION.REFUSE,
      code: REFUSAL.OWNER_GATE_OPEN,
      captured_id: capturedId,
      captured_source: capturedSource,
      candidate_external_key: candidate.external_key,
      open_owner_gates: NON_DISCHARGEABLE_OBLIGATIONS,
      message: `a ${basePlatform} identity candidate was derived (${candidate.external_key}) but is NOT landed: ${NON_DISCHARGEABLE_OBLIGATIONS.join(' and ')} are open owner items, and landing the id would resolve the slot and lift the row`,
    };
  }

  const storedFirstObserved = presentString(platformConfig.externalIdFirstObservedAt);
  if (storedId === capturedId && storedFirstObserved) {
    // Write-ONCE. The second run over the same slot changes nothing at all —
    // this is the branch that makes the backfill idempotent.
    return {
      ...base,
      action: ACTION.NOOP,
      reason: NOOP_REASON.ALREADY_RECORDED,
      captured_id: capturedId,
      stored_id: storedId,
      first_observed_at: storedFirstObserved,
    };
  }

  return {
    ...base,
    action: ACTION.WRITE,
    captured_id: capturedId,
    captured_source: capturedSource,
    external_key: candidate.external_key,
    subject_ref: candidate.subject_ref,
    // OG-9(b): the first observation is stamped ONCE and never restamped, so a
    // platform id reissued to a different entity after deletion is at least
    // DETECTABLE after the fact. No authoritative source was found, for any of
    // the four platforms, saying whether ids are reused — so the cheap
    // recording is taken now, while observations and tombstones are still 0.
    first_observed_at: storedFirstObserved || presentString(now),
    first_observation: !storedFirstObserved,
  };
}

/**
 * Persist a REFUSE decision as evidence for the owner.
 *
 * A typed identity refusal is not a log line that scrolls away: a captured id
 * disagreeing with a stored one, or one that would out-rank an existing
 * resolvable identity, is precisely the contradiction OS-P4.5 says a human must
 * adjudicate. It lands as a `health_event` — born classified with the refusal's
 * own code, deduped on (source, code, platform, account), never throwing — so
 * it survives the run and stays queryable.
 *
 * WHY THIS LIVES IN THE WRITE MODEL AND NOT IN THE RUNNER. The hardening guard
 * HLTH1-DUP (tests/scope-health-hardening.test.js) forbids
 * `electron/scraper-runner.js` from writing health_events at all, because a
 * SCRAPE FAILURE must not be mirrored into both the timeline and the health
 * table. That guard is left byte-for-byte alone. This write is a different
 * fact with a different source (`identity-writeback`) and a different code
 * vocabulary, and a write model is where a write belongs regardless.
 *
 * @returns {object|null} whatever the health-event write model returned
 */
function recordIdentityRefusal({ accountId, platformKey, decision }) {
  if (!decision || decision.action !== ACTION.REFUSE) return null;
  return recordHealthEvent({
    source: 'identity-writeback',
    errorCode: decision.code,
    accountId: accountId || null,
    platformKey: platformKey || null,
    message: decision.message,
    detail: {
      base_platform: decision.base_platform || null,
      captured_id: decision.captured_id || null,
      captured_source: decision.captured_source || null,
      stored_id: decision.stored_id || null,
      candidate_external_key: decision.candidate_external_key || null,
      conflicting_fields: decision.conflicting_fields || null,
      open_owner_gates: decision.open_owner_gates || null,
      adjudication: 'OWNER — the stored identity was left untouched; nothing was re-keyed',
    },
  });
}

/**
 * Apply a WRITE decision to the in-memory platform config. Returns true when
 * the config changed. Any other action is a no-op by construction, so a caller
 * that forgets to branch still cannot mutate identity.
 */
function applyIdentityWriteBack(platformConfig, decision) {
  if (!decision || decision.action !== ACTION.WRITE) return false;
  if (!platformConfig || typeof platformConfig !== 'object') return false;
  platformConfig.externalId = decision.captured_id;
  platformConfig.externalIdSource = decision.captured_source;
  platformConfig.externalIdFirstObservedAt = decision.first_observed_at;
  return true;
}

module.exports = {
  ACTION,
  REFUSAL,
  NOOP_REASON,
  CAPTURE_FIELDS,
  OWNER_GATED_BASE_PLATFORMS,
  planIdentityWriteBack,
  applyIdentityWriteBack,
  recordIdentityRefusal,
};
