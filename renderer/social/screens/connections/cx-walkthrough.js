// screens/connections/cx-walkthrough.js — the capture walkthrough, as
// Connections shows it (DESIGN-1.6 §5.8 "Capture walkthrough"; DATA-BLUEPRINT
// §6.4; optimize-16 w2a1, unit 2.9, 2026-09-25).
//
// ONE STEP LIST. capture-panel/walkthrough.js is the only runbook: the capture
// window renders it, and this module renders the same steps, imported for the
// same side effect (a plain script that publishes window.CAPTURE_WALKTHROUGH
// and window.CAPTURE_ROLE_WORDS). If it is absent the preview is simply not
// drawn — never a stand-in list.
//
// What the preview says, all from data:
//   · "Step N of M" by the ONE progress model the capture window uses
//     (walkthrough.js CAPTURE_NUMBER_STEPS: required, then recommended or
//     needed, numbered; everything else an unnumbered "Extra");
//   · "Unlocks: Screen › Section", or "Not shown in this version, skip";
//   · "Last time you skipped: Gender, Age (Sep 21)" from the artist's last
//     capture record (collector-status lastCapture.skipped);
//   · Apple Gender and Age marked "Needed · older than 14 days" when the
//     queue raised them as required (G-APPLE). Never blocking: leaving the
//     step records a skip, and Finish & import is untouched.
// Presentation only: this never opens, drives or changes a capture.
import '../../capture-panel/walkthrough.js';
import { escapeHtml } from '../../lib.js';
import { fmtDay } from '../../lib/passport-format.js';

const e = escapeHtml;

function _defs() {
  const w = typeof window !== 'undefined' ? window : null;
  return {
    steps: (w && w.CAPTURE_WALKTHROUGH) || null,
    words: (w && w.CAPTURE_ROLE_WORDS) || null,
    required: (w && w.CAPTURE_REQUIRED_ROLES) || null,
    number: (w && typeof w.CAPTURE_NUMBER_STEPS === 'function') ? w.CAPTURE_NUMBER_STEPS : null,
  };
}

/** The platform's steps, or null when the runbook is not loaded. */
export function walkthroughSteps(platform) {
  const { steps } = _defs();
  const list = steps && platform && Array.isArray(steps[platform]) ? steps[platform] : null;
  return list ? list.slice() : null;
}

/** Owner words for a platform's data kinds (role id → words). */
export function roleWords(platform) {
  const { words } = _defs();
  return (words && platform && words[platform]) || null;
}

/**
 * The numbered model — the SAME rule the capture window uses (w2a1i,
 * 2026-09-25; the verifier found Apple's song page "Step 6 of 6" here and an
 * "Extra" there). A step is required when any of its roles is required in the
 * checklist spec (CAPTURE_REQUIRED_ROLES, the mirror walkthrough.js keeps);
 * recommended when the runbook says so or, for the queue item's own step, when
 * the queue raised it as needed (G-APPLE, older than 14 days). Numbering is
 * walkthrough.js CAPTURE_NUMBER_STEPS: required then recommended, 1..M; the
 * rest are unnumbered extras (skips among them). Order: main, then extras.
 */
export function walkModel(platform, { focus = null, needed = false } = {}) {
  const steps = walkthroughSteps(platform);
  const { required, number } = _defs();
  if (!steps || !number) return null;
  const req = new Set(required && Array.isArray(required[platform]) ? required[platform] : []);
  const shaped = steps.map((s) => {
    const isRequired = !s.skip && Array.isArray(s.roles) && s.roles.some((r) => req.has(r));
    const isNeeded = !!needed && s.id === focus && !isRequired && !s.skip;
    return {
      id: s.id,
      title: s.title,
      detail: s.detail || null,
      n: null,
      total: 0,
      unlocks: s.skip ? [] : (Array.isArray(s.unlocks) ? s.unlocks : []),
      skip: !!s.skip,
      focus: s.id === focus,
      required: isRequired,
      needed: isNeeded,
      recommended: !isRequired && (!!s.recommended || isNeeded),
    };
  });
  const numbered = number(shaped);
  return { platform, steps: numbered.main.concat(numbered.extras), total: numbered.total };
}

/** "Gender, Age" — owner words for skipped roles, first-letter capitalised, deduplicated. */
export function skippedWords(platform, roles) {
  const words = roleWords(platform) || {};
  const out = [];
  for (const r of Array.isArray(roles) ? roles : []) {
    const w = words[r];
    if (!w) continue;
    const cap = w.charAt(0).toUpperCase() + w.slice(1);
    if (!out.includes(cap)) out.push(cap);
  }
  return out;
}

/**
 * The "Last time you skipped" lines for the artists an item names, from the
 * collector-status record of the matching For-Artists / pitching connection.
 */
export function lastSkippedLines(status, platform, accountIds) {
  const out = [];
  const artists = status && Array.isArray(status.artists) ? status.artists : [];
  for (const id of Array.isArray(accountIds) ? accountIds : []) {
    const a = artists.find((x) => x.accountId === id);
    if (!a) continue;
    const conn = (a.connections || []).find((c) => c.lane === 'team' && (c.platformKey === platform || c.base === platform));
    const cap = conn && conn.lastCapture;
    if (!cap || !cap.day) continue;
    const words = skippedWords(platform, cap.skipped);
    if (!words.length) continue;
    out.push({ name: a.name, day: cap.day, words });
  }
  return out;
}

/** The preview HTML for one queue item. */
export function renderWalkPreview(item, { status = null, id = '' } = {}) {
  if (!item || !item.step || !item.step.platform) return '';
  const platform = item.step.platform;
  const model = walkModel(platform, { focus: item.step.id || null, needed: item.tier === 'required_missing' });
  if (!model) return '';
  const ids = (item.artists || []).map((a) => a.accountId);
  const skipped = lastSkippedLines(status, platform, ids);
  const many = skipped.length > 1;
  const lastLines = skipped.map((s) => '<p class="cx-walk__last">Last time you skipped'
    + (many ? ' (' + e(s.name) + ')' : '') + ': ' + e(s.words.join(', ')) + ' <span class="cx-walk__day n">(' + e(fmtDay(s.day)) + ')</span></p>').join('');
  const rows = model.steps.map((s) => {
    // Kickers in the capture window's words (panel.js renderStep).
    const kicker = s.n != null
      ? 'Step ' + s.n + ' of ' + s.total + (s.needed ? ' · needed, older than 14 days' : s.recommended ? ' · recommended' : '')
      : 'Extra';
    const unlock = s.skip
      ? '<p class="cx-walk__u is-skip">Not shown in this version, skip</p>'
      : (s.unlocks.length ? '<p class="cx-walk__u">Unlocks: ' + s.unlocks.map((u) => '<b>' + e(u.screen) + ' › ' + e(u.section) + '</b>').join(', ') + '</p>' : '');
    return '<li class="cx-walk__s' + (s.skip ? ' is-skip' : '') + (s.focus ? ' is-focus' : '') + (s.needed ? ' is-needed' : '') + '"'
      + (s.focus ? ' aria-current="step"' : '') + '>'
      + '<p class="cx-walk__k">' + e(kicker) + '</p>'
      + '<p class="cx-walk__t">' + e(s.title) + '</p>'
      + unlock
      + '</li>';
  }).join('');
  const needed = item.tier === 'required_missing' && platform === 'apple'
    ? '<p class="cx-walk__note">Needed once they are older than 14 days. Leaving the step early records a skip; it never stops Finish & import.</p>'
    : '';
  return '<div class="cx-walk" id="' + e(id) + '">'
    + lastLines + needed
    + '<ol class="cx-walk__list">' + rows + '</ol>'
    + '<p class="cx-walk__foot">The capture window shows the same steps and ticks each one from what it reads.</p>'
    + '</div>';
}
