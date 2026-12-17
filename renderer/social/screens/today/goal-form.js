// screens/today/goal-form.js — Today's new-goal sheet (optimize-16, 2026-09-24).
//
// 2026-09-25 optimize-16 w1e (unit 1.5): the goal FIELD SET moved to
// components/goal-editor.js so every door (Today, the release page, the ⌘K
// palette) shares one form; `goalFormHTML` is re-exported from there so this
// file's callers are unchanged. The Today-only sheet wrapper stays here
// because it reads Today's goal card roster (widgets/goal-tracker.js) and
// drives Today's own `goal-create-open` / `-cancel` / `goal-form-field` /
// `goal-form-submit` write flow (handlers.js). Editing and archiving an
// existing goal open the shared editor sheet (`goal-edit`, `goal-new`).
//
// Every interpolated value is escaped. No inline handlers, no wall clock.

import { escapeHtml } from '../../lib.js';
import { goalRosterNow } from './widgets/goal-tracker.js';
import { goalFormHTML } from '../../components/goal-editor.js';

export { goalFormHTML };

/** goalSheetHTML(ctx) — the sheet when the write-flow is open, else ''. */
export function goalSheetHTML(ctx) {
  if (!ctx || ctx.goalFormOpen !== true) return '';
  const roster = goalRosterNow();
  const form = {
    type: ctx.goalFormType || 'content_cadence',
    draft: (ctx.goalFormDraft && typeof ctx.goalFormDraft === 'object') ? ctx.goalFormDraft : {},
    error: ctx.goalFormError || '',
    busy: ctx.goalFormBusy === true,
  };
  return '<section class="goal-sheet" role="dialog" aria-modal="false" aria-labelledby="goal-sheet-title">'
    + '<div class="goal-sheet-head"><h2 id="goal-sheet-title" class="goal-sheet-title">' + escapeHtml('New goal') + '</h2>'
    + '<p class="goal-sheet-sub">A target you set. It is paced against your own captures and is never a finding.</p></div>'
    + goalFormHTML(form, roster && roster.capturable)
    + '</section>';
}
