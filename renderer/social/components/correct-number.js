// components/correct-number.js — 1.6 B5 "Correct a number" inside the About
// card (owner answer #10, 2026-09-27): anyone on the writer Mac may correct a
// number; every correction shows "corrected by …", keeps the original, and
// can be undone. Backend: the v2 tools bridge (D18 ledger, migration 063).
//
// Pure string renderers + one pure resolver; the DOM controller lives in
// components/about-card.js. Every interpolation is escaped. Delegated
// data-action only ("pp-correct-open|save|cancel|undo"), all listed in
// state/collect-role.js OWNER_DATA_WRITE_ACTIONS so a reader never sees them.
import { escapeHtml } from '../lib.js';
import { fmtCount, fmtDay } from '../lib/passport-format.js';

const e = escapeHtml;

/** Passport metric kind → the daily_snapshots column a correction overrides. */
export const KIND_TO_METRIC = Object.freeze({
  followers: 'followers',
  subscribers: 'followers',
  fans: 'followers',
  monthly_listeners: 'monthly_listeners',
});

const DAY_RE = /^\d{4}-\d{2}-\d{2}/;

/**
 * correctableCell(p, { artistId, artistName }) → { accountId, platformKey,
 * metric, subjectDate, value } | null. One platform account, one day, one
 * stored column — never a cross-platform sum, never a window or a ratio. A
 * passport naming a different artist is not correctable from here.
 */
export function correctableCell(p, { artistId = null, artistName = null } = {}) {
  if (!p || !artistId) return null;
  const w = p.whose || {};
  if (w.scope && w.scope !== 'account') return null;
  const metric = KIND_TO_METRIC[p.metric && p.metric.kind];
  if (!metric) return null;
  if (p.period && p.period.kind === 'window') return null;
  const platformKey = w.platformKey ? String(w.platformKey) : null;
  if (!platformKey || !/^[a-z][a-z0-9_]{0,63}$/.test(platformKey)) return null;
  // The owning account: an explicit accountId (a passport for another artist,
  // e.g. a Roster row), else a UUID accountKey, else the artist on screen.
  const UUID = /^[0-9a-f-]{36}$/i;
  const accountId = w.accountId && UUID.test(w.accountId) ? w.accountId
    : (w.accountKey && UUID.test(w.accountKey) ? w.accountKey : artistId);
  if (!w.accountId && w.artist && artistName && w.artist !== artistName && accountId === artistId) return null;
  const d = p.asOf && p.asOf.dataDate ? String(p.asOf.dataDate) : '';
  if (!DAY_RE.test(d)) return null;
  const value = p.value && Number.isFinite(Number(p.value.n)) ? Number(p.value.n) : null;
  return { accountId, platformKey, metric, subjectDate: d.slice(0, 10), value };
}

/** correctionsForCell(rows, cell) → the rows about exactly this cell, newest first. */
export function correctionsForCell(rows, cell) {
  if (!cell || !Array.isArray(rows)) return [];
  return rows.filter((r) => r && r.platformKey === cell.platformKey && r.metric === cell.metric
    && r.subjectDate === cell.subjectDate);
}

/** activeCorrection(rows, cell) → the one active correction of this cell, or null. */
export function activeCorrection(rows, cell) {
  return correctionsForCell(rows, cell).find((r) => r.active) || null;
}

/** isCorrectedPassport(p) → true when the read model flagged this single-cell value as corrected. */
export function isCorrectedPassport(p) {
  return !!(p && p.corrected === true);
}

/** correctedMark({ compact }) → the small "corrected" mark (SVG pencil + word; compact = pencil only). */
export function correctedMark({ compact = false } = {}) {
  if (compact) {
    return '<span class="pp-corr pp-corr--c" role="img" aria-label="Corrected" title="Corrected">'
      + '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">'
      + '<path d="M1.5 8.5 2 6.6 6.9 1.7a.9.9 0 0 1 1.3 0l.1.1a.9.9 0 0 1 0 1.3L3.4 8 1.5 8.5z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>'
      + '</svg></span>';
  }
  return '<span class="pp-corr" title="Corrected">'
    + '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">'
    + '<path d="M1.5 8.5 2 6.6 6.9 1.7a.9.9 0 0 1 1.3 0l.1.1a.9.9 0 0 1 0 1.3L3.4 8 1.5 8.5z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>'
    + '</svg><span class="pp-corr__w">corrected</span></span>';
}

/**
 * renderCorrectionEntries(list, { canWrite, now }) → the About card's
 * "Corrections" definition-row body: who, when, why, the original, Undo.
 */
export function renderCorrectionEntries(list, { canWrite = false, now = null } = {}) {
  const o = now ? { now } : {};
  const all = Array.isArray(list) ? list : [];
  return all.slice(0, 6).map((r) => {
    const was = r.originalValue == null ? 'nothing recorded' : fmtCount(r.originalValue);
    // fix16 corrections-r1-6: an inactive row names who undid it and when
    // (revertedBy / revertedAt), not the corrector's name and date. A row
    // whose reverted_at is a newer row's created_at (same cell) was replaced
    // by that correction, not undone.
    let head = 'Corrected by ' + (r.actor || 'owner') + ' · ' + fmtDay(r.createdAt, o);
    if (!r.active) {
      const replaced = !!r.revertedAt && all.some((x) => x && x !== r && x.createdAt === r.revertedAt);
      head += ' · ' + (replaced ? 'replaced' : 'undone')
        + (replaced ? '' : ' by ' + (r.revertedBy || r.actor || 'owner'))
        + (r.revertedAt ? ' · ' + fmtDay(r.revertedAt, o) : '');
    }
    // fix16 corrections-r1-5: a reading captured after this correction.
    const nr = r.active && r.newerReading && Number.isFinite(Number(r.newerReading.value)) ? r.newerReading : null;
    const newer = nr
      ? '<br><span class="pp-corr-entry__newer">A newer reading (<span class="n">' + e(fmtCount(nr.value)) + '</span>) was captured after this correction'
        + (nr.capturedAt ? ' on ' + e(fmtDay(nr.capturedAt, o)) : '') + '.</span>'
      : '';
    const undo = r.active && canWrite
      ? ' <button type="button" class="pp-link" data-action="pp-correct-undo" data-correction-id="' + e(String(r.id)) + '">Undo</button>'
      : '';
    return '<span class="pp-corr-entry' + (r.active ? '' : ' is-undone') + '">'
      + '<span class="n">' + e(fmtCount(r.correctedValue)) + '</span> '
      + '<span class="pp-corr-entry__was">was <span class="n">' + e(was) + '</span></span><br>'
      + '<span class="pp-corr-entry__who">' + e(head) + (r.reason ? ' · ' + e(r.reason) : '') + '</span>'
      + newer + undo + '</span>';
  }).join('');
}

/** renderCorrectForm(cell, { artistName, error }) → the inline form. */
export function renderCorrectForm(cell, { artistName = null, error = null } = {}) {
  if (!cell) return '';
  const who = [artistName, cell.platformKey, cell.subjectDate].filter(Boolean).join(' · ');
  return '<div class="pp-correct" role="group" aria-label="Correct this number" data-pp-correct>'
    + '<p class="pp-correct__who">' + e(who) + '</p>'
    + '<label class="pp-correct__f"><span>Correct value</span>'
    + '<input type="number" inputmode="numeric" min="0" step="1" name="value" class="n" required'
    + (cell.value != null ? ' placeholder="' + e(String(cell.value)) + '"' : '') + '></label>'
    + '<label class="pp-correct__f"><span>Why (optional)</span>'
    + '<input type="text" name="reason" maxlength="500"></label>'
    + (error ? '<p class="pp-correct__err" role="alert">' + e(error) + '</p>' : '')
    + '<div class="pp-correct__act">'
    + '<button type="button" class="pp-btn" data-action="pp-correct-cancel">Cancel</button>'
    + '<button type="button" class="pp-btn pp-btn--primary" data-action="pp-correct-save">Save</button>'
    + '</div><p class="pp-correct__note">The original stays. A backup is taken first.</p></div>';
}
