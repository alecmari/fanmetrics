// adapters/followups-rule.js — ESM twin of electron/shared/followups.js (1.7
// U11a, plan D19): THE pitch follow-up rule, shared by the Pitching screen and
// the Friday digest in main. The renderer cannot load the CJS file, so this
// mirror carries the same code; tests/v17-followups-parity.test.js runs both
// over the same inputs. Change one, change the other.

import { fmtUnitOffset } from '../lib/passport-format.js';

export const FOLLOW_UP_AFTER_DAYS = 30;

export const BAND_MIN_DAYS = Object.freeze({ over_90: 91, '60_90': 60, '30_60': 30, under_30: 0, date_future: null, date_unknown: null });

export function followUpDue(days) {
  return typeof days === 'number' && Number.isFinite(days) && days >= FOLLOW_UP_AFTER_DAYS;
}

export function bandIsDue(key) {
  const min = Object.prototype.hasOwnProperty.call(BAND_MIN_DAYS, key) ? BAND_MIN_DAYS[key] : null;
  return followUpDue(min);
}

export function pitchAgeBand(days) {
  if (days == null) return null;
  // release-18: the one Intl ladder (fmtUnitOffset) — "Pitched 3 days ago",
  // "Pitched 5 weeks ago", "Pitched 4 months ago".
  if (days < 14) return 'Pitched ' + fmtUnitOffset(-Math.max(0, Math.round(days)), 'day');
  const w = Math.floor(days / 7);
  if (days < 120) return 'Pitched ' + fmtUnitOffset(-w, 'week');
  const m = Math.floor(days / 30.44);
  return 'Pitched ' + fmtUnitOffset(-m, 'month');
}

export function dueFromBands(bands) {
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
