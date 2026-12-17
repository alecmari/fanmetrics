// components/figure-kit.js — THE FIGURE KIT: compact, glanceable primitives.
// 2026-09-27 optimize-16 figure-kit.
//
// Owner (2026-09-27, looking at the bell): "a lot of sections are too wordy.
// we need to show things easier and more graphically. speed of getting info
// matters just as much." This kit is the answer, shared app-wide from now on:
// a figure the eye reads in one fixation, with the full honest sentence one
// ⓘ (or one click) away. Nothing here computes a number — every primitive
// draws a value the read model already measured.
//
// ── HONESTY RULES (every primitive keeps them) ─────────────────────────────
//   · Absent ≠ 0. A missing value draws "—" (or nothing), never 0.
//   · ≈ when rounded. A figure the source rounded carries "≈" in front.
//   · Windows live in the ⓘ. A chip never states a window it cannot show;
//     the infoTip carries the full sentence with its dates.
//   · No cross-platform sums. The kit takes ONE value per chip; it has no
//     "add these up" helper on purpose.
//   · No causal words. Titles are 2–5 word NAMES ("Age & gender",
//     "Amber Signal"), never "because"/"drove"/"caused".
//   · Tone is direction, not alarm: good / bad / neutral. A normal loss is
//     `bad`-ink at most, never amber (amber is reserved for staleness).
//
// ── TYPE + TOKENS ──────────────────────────────────────────────────────────
//   Token-only CSS (styles/05-figure-kit.css), 12px floor (--fs-label), sentence
//   case. Figures use --font-num with tabular numerals.
//
// ── API ────────────────────────────────────────────────────────────────────
//   statPill({ icon, value, label, tone })          → icon + the kit stat (K13)
//   deltaChip(value, { rounded, tone, unit, compact, title })
//                                                    → "↑ 8,851" / "↓ ≈ 1.2K" / "—"
//   multiplierBar(ratio, { usual, unit, tone })      → "136×" + bar with the usual as a sliver
//   ageChip(days, { freshDays, staleDays, left })    → "73 d" beside the kit age meter (K14)
//                                                      (left:true → "3 d left", a deadline)
//   sourceDot(platform, state)                       → platform logo + state dot
//                                                      (state: ok | aging | stale | off)
//   platformLogo(platform, size)                     → the app's real brand mark
//   accountLabel(platform, handle)                   → logo + "@handle" (owner rule: an
//                                                      account is always named by handle)
//   milestoneBadge(value, { rounded })               → "1K ✓"
//   artistAvatar(name, size)                         → initials chip in the artist's hue
//   avatarStack(names, size)                         → overlapping artistAvatar row
//   relDay(day, today)                               → "today" / "6 d ago" / "Aug 31"
//   infoTip(sentence, { label })                     → ⓘ that opens the shared popover
//                                                      (components/popover.js) with the
//                                                      full sentence; keyboard reachable
//   compactRow({ lead, title, figure, avatars, meta, tip, action, unseen, open, label })
//                                                    → one glanceable row: lead glyph,
//                                                      2–5 word title, right-side figure,
//                                                      avatars, meta, ⓘ, optional action.
//                                                      `open` = { action, data } makes the
//                                                      row body one button; `action` =
//                                                      { label, action, data } a trailing pill.
//
// Every string argument is PLAIN TEXT and escaped here. `lead`, `figure`,
// `avatars` and `meta` in compactRow are HTML produced by THIS kit (or the
// platform/icon helpers) — callers never pass user text through them raw.

import { escapeHtml, getInitials } from '../lib.js';
import { fmtCount, fmtCompact, fmtDay, daysApart, fmtDayOffset } from '../lib/passport-format.js';
import { platformMark } from './platform.js';
import { avatar } from './ui.js';
import { registerPopKeys, popBody } from './popover-content.js';
import { popPressAttrs } from './kit/source-card.js';
import { stat as kitStat } from './kit/stat.js';
import { ageMeter, ageState } from './kit/age.js';

const APPROX = '≈';
const THIN = ' ';

// ── ⓘ popover key ─────────────────────────────────────────────────────────
// `fk:<sentence>`: the rest of the key IS the sentence (plain text, escaped by
// popBody). Registered once at import — registry population only, no DOM.
export const FK_POP_PREFIX = 'fk:';
try {
  registerPopKeys({ [FK_POP_PREFIX]: (rest) => (rest && rest.trim() ? popBody(rest) : '') });
} catch (_) { /* already registered (a test re-import) — the builder is identical */ }

function _num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function _tone(t) {
  return t === 'good' || t === 'bad' || t === 'warn' ? t : 'neutral';
}

function _attrs(data) {
  if (!data || typeof data !== 'object') return '';
  let out = '';
  for (const [k, v] of Object.entries(data)) {
    if (!/^[a-z0-9-]+$/.test(k) || v === null || v === undefined || v === '') continue;
    out += ` data-${k}="${escapeHtml(String(v))}"`;
  }
  return out;
}

/**
 * statPill({ icon, value, label, tone }) — icon + number + 1–2 word label.
 * 1.9 Plan B Task 14: a wrapper over the kit stat (K13, components/kit/stat.js).
 * `value` arrives already formatted ("312K"), so it is shown as given; an
 * absent value is the kit's gap mark ("—", named "No reading"), never 0.
 * `icon` and `tone` stay on the outer .fk-stat node. It never throws (R55).
 */
export function statPill({ icon = '', value = null, label = '', tone = 'neutral' } = {}) {
  let shown = null;
  try {
    shown = value === null || value === undefined || value === '' ? null : String(value);
  } catch (_) { shown = null; }
  let body;
  try {
    body = kitStat({ label, value: shown, format: (v) => v });
  } catch (_) {
    body = `<span class="fk-stat-n">${escapeHtml(shown === null ? '—' : shown)}</span>`;
  }
  return `<div class="fk-stat fk-tone-${_tone(tone)}">`
    + (icon ? `<span class="fk-stat-ic" aria-hidden="true">${icon}</span>` : '')
    + body
    + `</div>`;
}

/**
 * deltaChip(value, { rounded, tone, unit, compact, title }) — a signed change
 * with its direction glyph. Tone defaults from the sign (up → good, down →
 * bad, 0 → neutral); pass `tone:'neutral'` when direction is not good/bad.
 * Absent → "—" (absent ≠ 0).
 */
export function deltaChip(value, { rounded = false, tone = null, unit = '', compact = false, title = '' } = {}) {
  const n = _num(value);
  // r18 QA (axe aria-prohibited-attr): a bare span may not carry aria-label,
  // so the spoken words are a visually hidden child and the glyphs are hidden.
  if (n === null) return `<span class="fk-chip fk-delta fk-tone-neutral"><span aria-hidden="true">—</span><span class="pp-vh">No change measured</span></span>`;
  const t = tone ? _tone(tone) : (n > 0 ? 'good' : (n < 0 ? 'bad' : 'neutral'));
  const glyph = n > 0 ? '↑' : (n < 0 ? '↓' : '→');
  const mag = compact ? fmtCompact(Math.abs(n)) : fmtCount(Math.abs(n));
  const text = `${rounded ? APPROX + THIN : ''}${mag}${unit ? ' ' + unit : ''}`;
  const sr = `${n > 0 ? 'up' : (n < 0 ? 'down' : 'no change')} ${rounded ? 'about ' : ''}${fmtCount(Math.abs(n))}${unit ? ' ' + unit : ''}`;
  return `<span class="fk-chip fk-delta fk-tone-${t}"${title ? ` title="${escapeHtml(title)}"` : ''}>`
    + `<span class="fk-glyph" aria-hidden="true">${glyph}</span><span aria-hidden="true">${escapeHtml(text)}</span>`
    + `<span class="pp-vh">${escapeHtml(sr)}</span></span>`;
}

/**
 * multiplierBar(ratio, { usual, unit, tone }) — "136×" with a short bar where
 * the full width is this figure and the USUAL is a sliver at 1/ratio. A ratio
 * under 1 draws the bar the other way round (this figure is the sliver).
 */
export function multiplierBar(ratio, { usual = null, unit = '', tone = 'good' } = {}) {
  const r = _num(ratio);
  if (r === null || r <= 0) return '';
  const shown = r >= 10 ? String(Math.round(r)) : String(Math.round(r * 10) / 10);
  const sliver = r >= 1 ? Math.max(4, Math.round(100 / r)) : 100;
  const self = r >= 1 ? 100 : Math.max(4, Math.round(r * 100));
  const u = _num(usual);
  const tip = u !== null ? `usual ≈ ${fmtCount(u)}${unit ? ' ' + unit : ''}` : 'against its usual';
  return `<span class="fk-mult fk-tone-${_tone(tone)}" title="${escapeHtml(tip)}">`
    + `<span class="pp-vh">${escapeHtml(`${shown} times ${tip}`)}</span>`
    + `<span class="fk-mult-n" aria-hidden="true">${escapeHtml(shown)}×</span>`
    + `<span class="fk-mult-track" aria-hidden="true"><span class="fk-mult-self" style="--fk-w:${self}%"></span>`
    + `<span class="fk-mult-usual" style="--fk-w:${sliver}%"></span></span></span>`;
}

/**
 * ageChip(days, { freshDays, staleDays, left }) — "73 d" beside the kit age
 * meter (K14, components/kit/age.js; 1.9 Plan B Task 14), spoken as "73 days
 * old". The state is the kit's ageState (ruling R75: `days <= freshDays` is
 * current, `days <= staleDays` due, else late). `left:true` reads it as a
 * deadline ("3 d left", 3 days or fewer is bad): that is not the age of data,
 * so it keeps its own chip. Absent days draw nothing. It never throws (R55).
 */
export function ageChip(days, { freshDays = 7, staleDays = 21, left = false } = {}) {
  const d = _num(days);
  if (d === null) return '';
  const n = Math.max(0, Math.round(d));
  const sr = `${n} ${n === 1 ? 'day' : 'days'} ${left ? 'left' : 'old'}`;
  if (left) {
    const state = n <= 3 ? 'stale' : (n <= 7 ? 'aging' : 'fresh');
    return `<span class="fk-chip fk-age fk-age-${state}" aria-label="${escapeHtml(sr)}"><span aria-hidden="true">${escapeHtml(`${n} d left`)}</span></span>`;
  }
  try {
    return ageMeter({ state: ageState(n, { freshDays, staleDays }), label: `${n} d`, spoken: sr });
  } catch (_) {
    return `<span class="fk-chip fk-age" aria-label="${escapeHtml(sr)}"><span aria-hidden="true">${escapeHtml(`${n} d`)}</span></span>`;
  }
}

function _pkey(platform) {
  const raw = String(platform || '').toLowerCase().replace(/_\d+$/, '');
  if (raw === 'apple_music' || raw === 'applemusic') return 'apple';
  return raw.replace(/_/g, '');
}

/** platformLogo(platform, size) — the app's real brand mark (platform.js). */
export function platformLogo(platform, size = 16) {
  if (!platform) return '';
  return `<span class="fk-logo">${platformMark(_pkey(platform), size)}</span>`;
}

/** sourceDot(platform, state) — platform logo with a small state dot. */
export function sourceDot(platform, state = 'ok') {
  const s = ['ok', 'aging', 'stale', 'off'].includes(state) ? state : 'ok';
  return `<span class="fk-src">${platformLogo(platform, 16)}<span class="fk-src-dot fk-src-${s}" aria-hidden="true"></span></span>`;
}

/**
 * accountLabel(platform, handle) — logo + "@handle". Owner rule 2026-09-27: a
 * row about an ACCOUNT names it by handle, never by platform alone (an artist
 * can hold two accounts on one platform). No handle → the logo alone.
 */
export function accountLabel(platform, handle) {
  const h = typeof handle === 'string' ? handle.trim() : '';
  const shown = h ? (h.startsWith('@') ? h : '@' + h) : '';
  return `<span class="fk-acct">${platformLogo(platform, 14)}`
    + (shown ? `<span class="fk-acct-h">${escapeHtml(shown)}</span>` : '')
    + `</span>`;
}

/** milestoneBadge(value, { rounded }) — "1K ✓". */
export function milestoneBadge(value, { rounded = false } = {}) {
  const n = _num(value);
  if (n === null) return '';
  const text = `${rounded ? APPROX + THIN : ''}${fmtCompact(n)}`;
  return `<span class="fk-chip fk-mile" aria-label="${escapeHtml(`crossed ${fmtCount(n)}`)}">`
    + `<span aria-hidden="true">${escapeHtml(text)}</span><span class="fk-glyph" aria-hidden="true">✓</span></span>`;
}

/**
 * artistAvatar(name, size) — the artist's disc in its one colour, the name as
 * the title. Same signature; drawn by the kit through ui.js avatar() (K15,
 * components/kit/tile.js; 1.9 Plan B Task 15).
 */
export function artistAvatar(name, size = 18) {
  const who = String(name || '').trim();
  if (!who) return '';
  return `<span class="fk-av" title="${escapeHtml(who)}">${avatar(who, size).trim()}</span>`;
}

/** avatarStack(names, size) — overlapping kit discs (through ui.js avatar()); the names are the title. */
export function avatarStack(names, size = 18) {
  const list = (Array.isArray(names) ? names : []).map((n) => String(n || '').trim()).filter(Boolean);
  if (!list.length) return '';
  return `<span class="fk-avs" title="${escapeHtml(list.join(', '))}" role="img" aria-label="${escapeHtml(list.join(' and '))}">`
    + list.map((n) => avatar(n, size).trim()).join('') + `</span>`;
}

/**
 * relDay(day, today) — "today", "yesterday", "6 days ago" (under two weeks), else
 * the kernel day ("Aug 31"). `today` is passed in (the kit reads no clock).
 */
export function relDay(day, today) {
  if (!day) return '';
  const d = today ? daysApart(day, today) : null;
  // release-18: the one Intl day ladder ("today", "yesterday", "6 days ago").
  if (Number.isInteger(d) && d >= 0 && d < 14) return fmtDayOffset(-d);
  const out = fmtDay(day, { absent: null });
  return typeof out === 'string' ? out : '';
}

/**
 * infoTip(sentence, { label }) — the ⓘ. Opens on a press or the I key, never
 * on hover; Esc closes it and focus returns here (components/popover.js and
 * the focus stack own all of it; ruling R68). A wrapper over the kit's
 * popPressAttrs (K6, components/kit/source-card.js): it carries data-pop,
 * data-pop-press, aria-haspopup="dialog" and aria-expanded, and never
 * data-tip (a card on press, not a name on hover). The sentence is the full
 * honest wording with its windows; empty sentence → no ⓘ (never an empty
 * box). It never throws (ruling R55).
 */
export function infoTip(sentence, { label = 'Details' } = {}) {
  const s = typeof sentence === 'string' ? sentence.trim() : '';
  if (!s) return '';
  let attrs;
  try {
    attrs = popPressAttrs({ pop: FK_POP_PREFIX + s });
  } catch (_) {
    attrs = ` data-pop="${escapeHtml(FK_POP_PREFIX + s)}"`;
  }
  return `<button type="button" class="fk-tip"${attrs}`
    + ` aria-label="${escapeHtml(`${label}: ${s}`)}">`
    + `<span aria-hidden="true">ⓘ</span></button>`;
}

/**
 * compactRow({ lead, title, figure, avatars, meta, tip, action, unseen, open, label })
 *   lead    — HTML: a platform logo / accountLabel / icon (kit-made).
 *   title   — plain text, 2–5 words.
 *   figure  — HTML: a chip from this kit (right side).
 *   avatars — HTML: artistAvatar / avatarStack.
 *   meta    — plain text: a relative date or 1–2 words.
 *   tip     — plain text: the full sentence for the ⓘ (and the row's name).
 *   open    — { action, data }: the row body becomes ONE button.
 *   action  — { label, action, data }: a trailing pill button.
 *   unseen  — draws the unread dot.
 *   label   — the accessible name for the row body (defaults to tip, then title).
 */
export function compactRow({ lead = '', title = '', figure = '', avatars = '', meta = '', tip = '', action = null, unseen = false, open = null, label = '' } = {}) {
  const name = String(label || tip || title || '');
  const body = (unseen ? '<span class="fk-new" aria-hidden="true"></span>' : '')
    + `<span class="fk-row-lead" aria-hidden="true">${lead}</span>`
    + `<span class="fk-row-title">${escapeHtml(title)}</span>`
    + (figure ? `<span class="fk-row-fig">${figure}</span>` : '')
    + (avatars ? `<span class="fk-row-av">${avatars}</span>` : '')
    + (meta ? `<span class="fk-row-meta">${escapeHtml(meta)}</span>` : '')
    + (unseen ? '<span class="fk-sr">New. </span>' : '')
    + (name && name !== title ? `<span class="fk-sr">${escapeHtml(name)}</span>` : '');
  const main = open && open.action
    ? `<button type="button" class="fk-row-main" data-action="${escapeHtml(open.action)}"${_attrs(open.data)}>${body}</button>`
    : `<div class="fk-row-main">${body}</div>`;
  const act = action && action.action && action.label
    ? `<button type="button" class="fk-row-act" data-action="${escapeHtml(action.action)}"${_attrs(action.data)}`
      + (action.title ? ` title="${escapeHtml(action.title)}"` : '') + `>${escapeHtml(action.label)}</button>`
    : '';
  return `<div class="fk-row${unseen ? ' is-new' : ''}" role="listitem">${main}${infoTip(tip)}${act}</div>`;
}

// Kept for callers that need the initials without the chip (e.g. aria text).
export { getInitials };
