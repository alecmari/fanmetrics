'use strict';

// electron/shared/followups.js — THE pitch follow-up rule (1.7 U11a, plan D19).
//
// Pure, no I/O. Main (the Friday digest, electron/v2/read-models/
// digest-read-model.js) requires this file; the renderer cannot load CJS, so
// renderer/social/adapters/followups-rule.js is its ESM twin and the Pitching
// screen's followups-model.js imports the twin. tests/v17-followups-parity.test.js
// runs both over the same inputs: change one, change the other.
//
// The rule:
//   · only a PENDING pitch waits;
//   · an undated pitch has no age (never guessed) and is never "due";
//   · a pitch is due a follow-up at FOLLOW_UP_AFTER_DAYS (30) days or more
//     from its pitch date — the same 30-day line Today's "30–60 days" band
//     starts on (weekly-brief-read-model PENDING_BANDS);
//   · a pitch dated after today is not due.

const FOLLOW_UP_AFTER_DAYS = 30;

// The weekly brief's pending bands (weekly-brief-read-model PENDING_BANDS),
// by their lowest age in days. null = no age (undated) or a future date.
const BAND_MIN_DAYS = Object.freeze({ over_90: 91, '60_90': 60, '30_60': 30, under_30: 0, date_future: null, date_unknown: null });

/** followUpDue(days) → true when a pending pitch of that age is due a follow-up. */
function followUpDue(days) {
  return typeof days === 'number' && Number.isFinite(days) && days >= FOLLOW_UP_AFTER_DAYS;
}

/** bandIsDue(bandKey) → true when every pitch in that brief band is due. */
function bandIsDue(key) {
  const min = Object.prototype.hasOwnProperty.call(BAND_MIN_DAYS, key) ? BAND_MIN_DAYS[key] : null;
  return followUpDue(min);
}

/**
 * pitchAgeBand(days) → the Pitching screen's age words ("Pitched 3 weeks ago"),
 * or null with no age. Moved here unchanged from followups-model.js _ageBand.
 */
function pitchAgeBand(days) {
  if (days == null) return null;
  if (days < 14) return days <= 1 ? (days === 1 ? 'Pitched yesterday' : 'Pitched today') : `Pitched ${days} days ago`;
  const w = Math.floor(days / 7);
  if (days < 120) return `Pitched ${w} weeks ago`;
  const m = Math.floor(days / 30.44);
  return `Pitched ${m} months ago`;
}

/**
 * dueFromBands(bands) → { due, oldestLabel } over the weekly brief's
 * pitchesWaiting.bands (oldest first). Undated and future pitches never count.
 */
function dueFromBands(bands) {
  let due = 0;
  let oldestLabel = null;
  for (const b of Array.isArray(bands) ? bands : []) {
    if (!b || !bandIsDue(b.key)) continue;
    const n = Number(b.count);
    if (!Number.isFinite(n) || n <= 0) continue;
    due += n;
    if (oldestLabel == null) oldestLabel = typeof b.label === 'string' ? b.label : null;
  }
  return { due, oldestLabel };
}

module.exports = { FOLLOW_UP_AFTER_DAYS, BAND_MIN_DAYS, followUpDue, bandIsDue, pitchAgeBand, dueFromBands };
