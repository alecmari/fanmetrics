// screens/today/brief-view.js — Today's page head and the one block of the
// old brief that has no desk tile yet (1.9 Plan D, Task 13).
//
// The brief band (Masthead stat cards, Coverage, What changed, Needs you, the
// "Both artists" ledger) left Today: each lives in a desk tile now
// (widgets/desk-*.js). What stays here, pure render functions of (vm, ctx):
//   · todayHeadHTML: the ONE pageHead. Day and ISO week in mono first (the
//     day is passed in by the route's load; this reads no clock), then the
//     week the figures are read through, its age and the since-last-seen
//     chip, with the one info tip. Actions: Edit widgets (or, while
//     editing, Restore defaults and Done) and Present.
//   · editHintHTML: the keyboard line under the head while editing.
//   · missingBlockHTML: the "What's missing" lines. No tile draws them and the
//     Connections coverage map does not read them, so this one block stays
//     above the board (the Coverage tile counts them, it does not list them).
// Nothing here computes a number the read model did not already hand back.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { writerOnly } from '../../state/collect-role.js';
import { exact } from '../../adapters/_shared/format.js';
import { infoTip, artistAvatar, platformLogo } from '../../components/figure-kit.js';
import { pageHead } from '../../components/page-anatomy.js';

// ── 1 · Page head ────────────────────────────────────────────────────────────

const _DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const _MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** dayWeekChip('2026-11-12') -> "Thu, Nov 12 · week 46" (ISO week); '' for anything else. Pure. */
export function dayWeekChip(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return '';
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return '';
  // ISO week: the week holds its Thursday.
  const dow = (d.getUTCDay() + 6) % 7; // Mon = 0
  const thu = new Date(t + (3 - dow) * 86400000);
  const jan1 = Date.UTC(thu.getUTCFullYear(), 0, 1);
  const week = Math.floor((thu.getTime() - jan1) / 86400000 / 7) + 1;
  return _DAYS[d.getUTCDay()] + ', ' + _MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ' · week ' + week;
}

// The week chip carries the read model's own week line verbatim.
function _weekChip(m) {
  return { label: '', value: String(m.endLabel || m.line || '').trim() };
}

export const WIDGETS_BAND_HEAD_ID = 'widgets-band-head';
export const EDIT_HINT_ID = 'tb-edit-hint';

/**
 * editControlsHTML(editing) — the board's edit verbs, in the page head's
 * action slot. Viewing: Edit widgets (writers and readers alike; the board is
 * per Mac). Editing: Restore defaults and Done. One node with a stable id so
 * `rerenderBandHead` (handlers.js) can swap it in place.
 */
export function editControlsHTML(editing) {
  if (!editing) {
    return '<span class="tb-edit-ctl" id="' + WIDGETS_BAND_HEAD_ID + '">'
      + '<button class="btn sm" id="editbtn" type="button" data-action="edit" aria-pressed="false">Edit widgets</button>'
      + '</span>';
  }
  return '<span class="tb-edit-ctl tb-edit-ctl--editing" id="' + WIDGETS_BAND_HEAD_ID + '">'
    + '<button class="btn sm" type="button" data-action="reset">Restore defaults</button>'
    + '<button class="btn sm primary" id="editbtn" type="button" data-action="edit" aria-pressed="true">Done</button>'
    + '</span>';
}

/** editHintHTML(editing) — one quiet line under the head while editing; an empty node otherwise. */
export function editHintHTML(editing) {
  if (!editing) return '<div class="tb-edit-hint" id="' + EDIT_HINT_ID + '" hidden></div>';
  return '<div class="tb-edit-hint wbh-kbd" id="' + EDIT_HINT_ID + '">Editing. Drag to move, or <kbd>Tab</kbd> to a widget’s handle, '
    // Live look: the same key every handle's label names (board.js wgrab).
    + '<kbd>Enter</kbd> to pick up, arrow keys to place, <kbd>Enter</kbd> to drop, '
    + '<kbd>Esc</kbd> to cancel.</div>';
}

/**
 * todayHeadHTML(vm, ctx, { editing }) — the one page head. `vm` is the brief VM
 * (may be null: the head still says the day and still has its actions);
 * `ctx.today` is the Central day, read once by the route's load.
 */
export function todayHeadHTML(vm, ctx = {}, { editing = false, withEdit = true } = {}) {
  const m = vm && vm.masthead;
  const chips = [];
  const day = dayWeekChip(ctx && ctx.today);
  if (day) chips.push({ label: '', value: day });
  const tipParts = [];
  if (m && m.line) {
    chips.push(_weekChip(m));
    if (m.endLabel && m.ageText) chips.push({ label: '', value: m.ageText });
    const since = m.sinceLastSeen && m.sinceLastSeen.text ? String(m.sinceLastSeen.text) : '';
    if (since) {
      if (since.length <= 36) chips.push({ label: '', value: since, tone: 'good' });
      else tipParts.push(since);
    }
    if (m.endsOnNote) tipParts.push(m.endsOnNote);
    if (m.weeksDiffer && m.otherWeeksNote) tipParts.push(m.otherWeeksNote);
  } else if (m && m.firstRun) {
    tipParts.push(String(m.firstRun));
  }
  const present = '<button type="button" class="btn primary tb-present" data-action="route" data-route="present">'
    + icon('monitor', { size: 16 }) + '<span>Present this week</span></button>';
  return pageHead({ title: 'Today', chips, tip: tipParts.join(' '), actions: (withEdit ? editControlsHTML(editing) : '') + present })
    + (withEdit ? editHintHTML(editing) : '');
}

// ── 2 · What's missing ───────────────────────────────────────────────────────

// p14: "What's missing" row — a glyph tile with a status dot (amber = a gap,
// grey = a basis change), a specific 2–5 word name taken from the read
// model's own sentence (adapter `missingLabel`), the sentence itself behind
// ⓘ, the owning artist's avatar and the line's one action.
function _missingRowHTML(line) {
  const title = line.label || 'Needs a look';
  const act = line.action && writerOnly({ collectRole: null }, '1') && line.action.route
    ? '<button type="button" class="btn sm tb-miss-act" data-action="route" data-route="' + escapeHtml(line.action.route) + '"'
      + Object.entries(line.action.params || {}).filter(([k, v]) => /^[a-z0-9-]+$/i.test(k) && v != null && typeof v !== 'object')
        .map(([k, v]) => ' data-' + escapeHtml(k.toLowerCase()) + '="' + escapeHtml(String(v)) + '"').join('')
      + '>' + escapeHtml(line.action.label || 'Open') + '</button>'
    : '';
  const dot = line.kind === 'source_switch' ? 'basis' : 'gap';
  return '<div class="tb-miss" role="listitem">'
    + '<span class="tb-glyph" data-dot="' + dot + '" aria-hidden="true">' + platformLogo(line.platform, 16) + '</span>'
    + '<span class="tb-miss-title">' + escapeHtml(title) + infoTip(line.text || '', { label: title }) + '</span>'
    + (line.artistName ? artistAvatar(line.artistName, 22) : '')
    + act
    + '</div>';
}

/** missingBlockHTML(vm) — the What's missing card; '' when the read model has no lines. */
export function missingBlockHTML(vm) {
  const missing = (vm && vm.missing) || [];
  if (!missing.length) return '';
  return '<section class="tb-panel tb-missing" aria-label="What’s missing">'
    + '<div class="tb-panel-head"><h2 class="tb-h3">What’s missing</h2>'
    + '<span class="tb-panel-count">' + exact(missing.length) + '</span></div>'
    + '<div class="tb-missing2" role="list">' + missing.map(_missingRowHTML).join('') + '</div>'
    + '</section>';
}
