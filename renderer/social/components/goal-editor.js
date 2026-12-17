// components/goal-editor.js — create, edit and archive a goal from ANY door
// (DESIGN-1.6 §4.7 "Doors", decision 18; unit 1.5, optimize-16 w1e
// 2026-09-25).
//
// TWO PIECES.
//   1. goalFormHTML(form, capturable) — the goal field set. MOVED here from
//      screens/today/goal-form.js (which re-exports it, so Today's own
//      new-goal sheet keeps its `goal-form-*` actions unchanged). `form.actions`
//      renames the three verbs for a different owner (the editor below).
//   2. The goal editor sheet — one self-mounted sheet that any screen can
//      open, outside `#app` (like the palette and the toasts), so no screen's
//      re-render can close it mid-typing:
//        · the palette's "New goal…"             → action 'goal-new'
//        · Today's goal card ••• Edit            → 'goal-edit'  data-goal-id
//        · the release page ••• Goal (unit 2.3)  → 'goal-new'   data-goal-type="placement_target"
//      Doors emit `goalDoorAttrs({ type })` / `goalEditAttrs(goalId)` or call
//      `openGoalEditor({ accountId, goalId?, type? })` from their handlers.
//
// EDIT IS ARCHIVE + RECREATE, and the sheet says so. The goals contract has
// no update channel on purpose (electron/ipc-contract.js GOALS: "change a
// target by archive + recreate (keeps the baseline contract honest)"), so
// Save on an existing goal archives it and starts the edited goal from
// today's reading. If the new goal cannot be created, the old one is
// recreated with its own settings and the owner is told. "Archive goal" is
// the delete verb: the goal leaves the Today list and stays in the archive.
//
// PACE. An existing goal shows its live pace from the goals read model
// (goalCardVM: status, "N of M", the window) — the same words its card uses.
//
// Where it lives: every goal carries the where-this-lives chip.
//
// Vanilla ESM, HTML strings, escapeHtml on every interpolation, delegated
// data-action. The only DOM this module touches is its own host.

import { escapeHtml, getPlatformMeta } from '../lib.js';
import { registerActions } from '../core/events.js';
import { showToast } from '../core/toast.js';
import { whereThisLives } from './where-this-lives.js';
import { watchLayer } from '../core/focus-layers.js';
import { createGoal, archiveGoal, loadGoalsVM, goalCardVM } from '../adapters/goals-adapter.js';

const GOAL_TYPE_OPTIONS = [
  { value: 'content_cadence', label: 'Posting cadence' },
  { value: 'placement_target', label: 'Playlist placements' },
  { value: 'metric_target', label: 'Follower / listener growth' },
];
const METRIC_OPTIONS = [
  { value: 'followers', label: 'Followers' },
  { value: 'monthly_listeners', label: 'Monthly listeners' },
];
const CADENCE_WINDOW_OPTIONS = [
  { value: 'week', label: 'per week' },
  { value: 'month', label: 'per month (28 days)' },
];
const TODAY_ACTIONS = Object.freeze({ field: 'goal-form-field', submit: 'goal-form-submit', cancel: 'goal-create-cancel' });
const EDITOR_ACTIONS = Object.freeze({ field: 'goal-editor-field', submit: 'goal-editor-save', cancel: 'goal-editor-cancel' });
const ENTER_MS = 520;

function optionTags(options, current) {
  return options.map((o) => '<option value="' + escapeHtml(o.value) + '"'
    + (o.value === current ? ' selected' : '') + '>' + escapeHtml(o.label) + '</option>').join('');
}

function field(label, control, opt) {
  return '<label class="goal-field"><span class="goal-field-label">' + escapeHtml(label)
    + (opt ? ' <span class="goal-field-opt">(optional)</span>' : '') + '</span>' + control + '</label>';
}

/** The platforms any captured series names, for the cadence goal's optional scope. */
function cadencePlatforms(capturable) {
  const seen = new Set();
  const out = [];
  for (const k of Object.keys(capturable || {})) {
    const pool = Array.isArray(capturable[k]) ? capturable[k] : [];
    for (const c of pool) {
      const key = c && c.platformKey ? String(c.platformKey) : '';
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ value: key, label: getPlatformMeta(key).name || key });
    }
  }
  return out;
}

/**
 * goalFormHTML(form, capturable) — the fields. `form` is
 * `{ type, draft, error, busy, mode?, actions? }`; `capturable` is the goals
 * read's `{ followers: [{ platformKey, ageDays, stale }], monthly_listeners: [...] }`.
 * `mode: 'edit'` labels the submit "Save changes"; `actions` renames the verbs.
 */
export function goalFormHTML(form, capturable) {
  const acts = form && form.actions ? { ...TODAY_ACTIONS, ...form.actions } : TODAY_ACTIONS;
  const editing = form.mode === 'edit';
  const type = form.type || 'content_cadence';
  const draft = form.draft || {};
  const val = (k) => escapeHtml(draft[k] != null ? String(draft[k]) : '');
  const input = (k, t, extra) => '<input class="goal-input' + (t === 'number' ? ' num' : '') + '" type="' + t
    + '" data-action="' + acts.field + '" data-field="' + k + '" name="' + k + '" value="' + val(k) + '"'
    + (extra || '') + ' />';
  const select = (k, opts, cur, extra) => '<select class="goal-input" data-action="' + acts.field + '" data-field="'
    + k + '" name="' + k + '"' + (extra || '') + '>' + optionTags(opts, cur) + '</select>';

  let targetLabel = 'Target';
  let typeFields = '';
  if (type === 'content_cadence') {
    targetLabel = 'Posts per period';
    const opts = [{ value: '', label: 'All platforms' }].concat(cadencePlatforms(capturable));
    typeFields = field('Cadence', select('windowUnit', CADENCE_WINDOW_OPTIONS, draft.windowUnit || 'week'))
      + field('Platform', select('platform', opts, draft.platform || ''), true)
      + field('Hashtag', input('marker', 'text', ' placeholder="#campaigntag"'), true);
  } else if (type === 'placement_target') {
    targetLabel = 'Number of placements';
    typeFields = field('Deadline', input('deadline', 'date'));
  } else if (type === 'metric_target') {
    targetLabel = 'Target level';
    const metricKey = draft.metricKey || '';
    const pool = (capturable && Array.isArray(capturable[metricKey])) ? capturable[metricKey] : [];
    const platformOpts = pool.map((c) => ({
      value: String(c.platformKey), label: getPlatformMeta(c.platformKey).name || String(c.platformKey),
    }));
    const chosen = pool.find((c) => c && c.platformKey === draft.platform);
    const staleWarn = (chosen && chosen.stale)
      ? '<p class="goal-form-warn" role="status">' + escapeHtml('This platform’s latest capture is '
        + Number(chosen.ageDays) + ' days old. The goal says so until it is captured again.') + '</p>'
      : '';
    const platformField = (metricKey && !pool.length)
      ? '<div class="goal-field"><span class="goal-field-label">Platform</span>'
        + '<p class="goal-form-warn" role="status">' + escapeHtml('No captured '
          + (metricKey === 'monthly_listeners' ? 'listener' : 'follower') + ' data yet. Capture a platform first.')
        + '</p></div>'
      : field('Platform', select('platform', [{ value: '', label: 'Choose platform…' }].concat(platformOpts),
        draft.platform || '', pool.length ? '' : ' disabled'));
    typeFields = field('Metric', select('metricKey', [{ value: '', label: 'Choose metric…' }].concat(METRIC_OPTIONS), metricKey))
      + platformField + staleWarn
      + field('Deadline', input('deadline', 'date'));
  }

  const error = form.error
    ? '<p class="goal-form-error" role="alert">' + escapeHtml(form.error) + '</p>'
    : '';
  const submitLabel = form.busy ? 'Saving…' : (editing ? 'Save changes' : 'Create goal');
  return '<div class="goal-form" role="group" aria-label="' + (editing ? 'Goal fields' : 'New goal fields') + '">'
    // An edit keeps its kind (the archive + recreate keeps the same type).
    + field('Goal type', select('type', GOAL_TYPE_OPTIONS, type, editing ? ' disabled' : ''))
    + field('Title', input('title', 'text', ' placeholder="' + escapeHtml(draft._titleHint || 'e.g. Post 3×/week on TikTok') + '"'))
    + field(targetLabel, input('target', 'number', ' min="1" step="1"'))
    + typeFields
    + error
    + '<div class="goal-form-actions">'
      + '<button type="button" class="btn ghost" data-action="' + acts.cancel + '">Cancel</button>'
      + '<button type="button" class="btn primary" data-action="' + acts.submit + '"'
        + (form.busy ? ' disabled' : '') + '>' + submitLabel + '</button>'
    + '</div></div>';
}

// ── payload (same rules as screens/today/handlers.js _buildGoalPayload) ─────

function _todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * buildGoalPayload(type, draft) → { payload } | { error }. The same rules as
 * Today's write flow (tests/validate-goal.test.js pins those); a cadence goal
 * starts today.
 */
export function buildGoalPayload(type, draft, { today = null } = {}) {
  const d = draft || {};
  const title = String(d.title || '').trim();
  const target = Number(d.target);
  if (!title) return { error: 'Give the goal a title.' };
  if (!Number.isInteger(target) || target < 1) return { error: 'Target must be a whole number above 0.' };
  if (type === 'content_cadence') {
    const windowUnit = d.windowUnit === 'month' ? 'month' : 'week';
    return { payload: {
      type, title, target, windowUnit, windowAnchor: today || _todayLocal(),
      platform: String(d.platform || '').trim(), marker: String(d.marker || '').trim(),
    } };
  }
  if (type === 'placement_target') {
    if (!d.deadline) return { error: 'Pick a deadline date.' };
    return { payload: { type, title, target, windowUnit: 'deadline', windowAnchor: d.deadline } };
  }
  if (type === 'metric_target') {
    if (!d.platform) return { error: 'Pick a platform.' };
    if (!d.metricKey) return { error: 'Pick a metric.' };
    if (!d.deadline) return { error: 'Pick a deadline date.' };
    return { payload: {
      type, title, target, windowUnit: 'deadline', windowAnchor: d.deadline,
      platform: d.platform, metricKey: d.metricKey,
    } };
  }
  return { error: 'Unknown goal type.' };
}

/** draftFromGoal(goal) → the editor draft for an existing goal. */
export function draftFromGoal(goal) {
  const g = goal || {};
  const draft = { title: g.title || '', target: g.target != null ? String(g.target) : '' };
  if (g.type === 'content_cadence') {
    draft.windowUnit = g.windowUnit === 'month' ? 'month' : 'week';
    draft.platform = g.platform || '';
    draft.marker = g.marker || '';
  } else {
    draft.deadline = g.windowAnchor || '';
    if (g.type === 'metric_target') { draft.platform = g.platform || ''; draft.metricKey = g.metricKey || ''; }
  }
  return draft;
}

/** The recreate payload for a goal we archived, used only if the edit fails. */
function _payloadFromGoal(goal) {
  const g = goal || {};
  const p = { type: g.type, title: g.title, target: Number(g.target), windowUnit: g.windowUnit, windowAnchor: g.windowAnchor };
  if (g.type === 'content_cadence') { p.platform = g.platform || ''; p.marker = g.marker || ''; }
  if (g.type === 'metric_target') { p.platform = g.platform || ''; p.metricKey = g.metricKey || ''; }
  return p;
}

// ── the door attributes (for other screens) ────────────────────────────────

/** goalDoorAttrs({ type }) → ' data-action="goal-new" …' for a "Set a goal" button. */
export function goalDoorAttrs({ type = null } = {}) {
  return ' data-action="goal-new"' + (type ? ' data-goal-type="' + escapeHtml(type) + '"' : '');
}

/** goalEditAttrs(goalId) → ' data-action="goal-edit" data-goal-id="…"'. */
export function goalEditAttrs(goalId) {
  return ' data-action="goal-edit" data-goal-id="' + escapeHtml(String(goalId)) + '"';
}

// ── the editor sheet ───────────────────────────────────────────────────────

let _ge = null; // { accountId, mode, goal, type, draft, error, busy, capturable, openedAt, origin, trigger }
let _ctx = null;
let _keyBound = false;

export function goalEditorState() { return _ge; }

function _host() {
  if (typeof document === 'undefined' || !document.body) return null;
  let host = document.getElementById('goal-editor-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'goal-editor-host';
    document.body.appendChild(host);
  }
  return host;
}

function _originStyle(ge, now) {
  const t = (typeof now === 'number' ? now : Date.now()) - Number(ge.openedAt || 0);
  if (!(t >= 0 && t < ENTER_MS)) return '';
  const o = ge.origin && Number.isFinite(ge.origin.x) ? `--ge-ox:${Math.round(ge.origin.x)}px;--ge-oy:${Math.round(ge.origin.y)}px;` : '';
  return ` data-enter="1" style="--ge-elapsed:-${Math.round(t)}ms;${o}"`;
}

function _paceBlock(goal) {
  if (!goal) return '';
  const vm = goalCardVM(goal);
  const lines = [vm.countLabel, vm.windowLabel].filter(Boolean).join(' · ');
  const note = vm.caveat || vm.stateNote || '';
  return '<div class="ge-pace" role="group" aria-label="Pace so far">'
    + '<span class="ge-pace__s" data-tone="' + escapeHtml(vm.statusTone || 'muted') + '">' + escapeHtml(vm.statusLabel || '') + '</span>'
    + (lines ? '<span class="ge-pace__l">' + escapeHtml(lines) + '</span>' : '')
    + (note ? '<p class="ge-pace__n">' + escapeHtml(note) + '</p>' : '')
    + '</div>';
}

/** renderGoalEditor(ge) → the sheet markup ('' when closed). Pure. */
export function renderGoalEditor(ge, { now = null } = {}) {
  if (!ge) return '';
  const editing = ge.mode === 'edit';
  const title = editing ? 'Edit goal' : 'New goal';
  const lede = editing
    ? 'Saving starts the edited goal again from today’s reading; the goal as it was stays in archived goals.'
    : 'A target you set. It is paced against your own captures and is never a finding.';
  const form = goalFormHTML({
    type: ge.type || 'content_cadence',
    draft: ge.draft || {},
    error: ge.error || '',
    busy: ge.busy === true,
    mode: ge.mode,
    actions: EDITOR_ACTIONS,
  }, ge.capturable || {});
  return '<div class="ge-overlay"' + _originStyle(ge, now) + '>'
    + '<div class="ge-scrim" data-action="goal-editor-cancel" aria-hidden="true"></div>'
    + '<section class="ge-sheet lg lg--overlay" data-glass role="dialog" aria-modal="true" aria-labelledby="ge-title" aria-describedby="ge-lede">'
    + '<div class="lg__content ge-sheet__content">'
    + '<header class="ge-head"><h2 class="ge-title" id="ge-title">' + escapeHtml(title) + '</h2>'
    + '<p class="ge-lede" id="ge-lede">' + escapeHtml(lede) + '</p>'
    + whereThisLives('goal') + '</header>'
    + (editing ? _paceBlock(ge.goal) : '')
    + form
    + (editing ? '<div class="ge-foot"><button type="button" class="ah-remove" data-action="goal-editor-archive"'
      + (ge.busy ? ' disabled' : '') + '>Archive goal…</button></div>' : '')
    + '</div></section></div>';
}

function _paint() {
  const host = _host();
  if (!host) return;
  host.innerHTML = renderGoalEditor(_ge);
  if (_ge) {
    try {
      // The host lives outside #app, so the app's post-render glass scan never
      // sees it (the toast pattern): scan once it is connected.
      import('./glass.js').then((g) => { if (typeof g.glassScan === 'function') g.glassScan(); }).catch(() => {});
    } catch (_) { /* opaque fallback stays */ }
  }
}

function _bindKeys() {
  if (_keyBound || typeof document === 'undefined') return;
  _keyBound = true;
  // The editor is a layer on the one focus stack (core/focus-layers.js; 1.9
  // Task 10), present while it is open: Escape closes it (consumed there, so
  // nothing behind it also closes) and Tab wraps inside its sheet.
  watchLayer({
    present: () => !!_ge,
    root: () => document.querySelector('#goal-editor-host .ge-sheet'),
    onClose: () => { closeGoalEditor(); },
    ring: (root) => Array.from(root.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled])'))
      .filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0),
  });
}

function _focusFirst() {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    const el = document.querySelector('#goal-editor-host .goal-input[data-field="title"]')
      || document.querySelector('#goal-editor-host .goal-input');
    if (el) el.focus();
  });
}

function _originOf(trigger) {
  try {
    const r = trigger && typeof trigger.getBoundingClientRect === 'function' ? trigger.getBoundingClientRect() : null;
    return r && (r.width || r.height) ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  } catch (_) { return null; }
}

/**
 * openGoalEditor({ accountId, goalId?, type?, trigger?, ctx? }) → Promise<boolean>.
 * With `goalId` it edits that goal (read fresh from the goals read model);
 * without, it creates one (`type` preselects the kind). false when there is
 * no artist or the goal is gone.
 */
export async function openGoalEditor({ accountId, goalId = null, type = null, trigger = null, ctx = null } = {}) {
  if (!accountId) { showToast('info', 'Pick an artist first, then set a goal.'); return false; }
  _ctx = ctx || _ctx;
  _bindKeys();
  const vm = await loadGoalsVM(accountId);
  let goal = null;
  if (goalId != null) {
    goal = (vm.goals || []).find((g) => g && String(g.id) === String(goalId)) || null;
    if (!goal) { showToast('error', 'That goal is no longer there. It may have been archived.'); return false; }
  }
  const t = goal ? goal.type : (GOAL_TYPE_OPTIONS.some((o) => o.value === type) ? type : 'content_cadence');
  _ge = {
    accountId,
    mode: goal ? 'edit' : 'create',
    goal,
    type: t,
    draft: goal ? draftFromGoal(goal) : {},
    error: '',
    busy: false,
    capturable: vm.capturable || {},
    openedAt: Date.now(),
    origin: _originOf(trigger),
    trigger,
  };
  _paint();
  _focusFirst();
  return true;
}

export function closeGoalEditor() {
  const trigger = _ge && _ge.trigger;
  _ge = null;
  _paint();
  try { if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) trigger.focus(); } catch (_) { /* focus is best-effort */ }
}

function _afterWrite() {
  const ctx = _ctx;
  if (!ctx) return;
  // The goal card and the brief read goals fresh on the next load.
  try {
    import('../screens/today/handlers.js').then((b) => {
      if (typeof b.invalidateWidgetsByTemplate === 'function') b.invalidateWidgetsByTemplate(['goal-tracker', 'goal']);
    }).catch(() => {});
  } catch (_) { /* Today may be retired; the reload still runs */ }
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

async function _save() {
  const ge = _ge;
  if (!ge || ge.busy) return;
  const built = buildGoalPayload(ge.type, ge.draft);
  if (built.error) { ge.error = built.error; _paint(); return; }
  ge.busy = true; ge.error = ''; _paint();
  if (ge.mode === 'edit' && ge.goal) {
    const archived = await archiveGoal(ge.accountId, ge.goal.id);
    if (!archived.ok) { ge.busy = false; ge.error = archived.error || 'Couldn’t change that goal.'; _paint(); return; }
    const created = await createGoal(ge.accountId, built.payload);
    if (!created.ok) {
      const restored = await createGoal(ge.accountId, _payloadFromGoal(ge.goal));
      ge.busy = false;
      ge.error = restored.ok
        ? `Couldn’t save the change (${created.error}). The goal was put back as it was, starting from today’s reading.`
        : `Couldn’t save the change (${created.error}). The old goal is in archived goals.`;
      _paint();
      _afterWrite();
      return;
    }
    closeGoalEditor();
    showToast('success', `Saved “${built.payload.title}”. It starts again from today.`);
    _afterWrite();
    return;
  }
  const created = await createGoal(ge.accountId, built.payload);
  if (!created.ok) { ge.busy = false; ge.error = created.error || 'Couldn’t create that goal.'; _paint(); return; }
  closeGoalEditor();
  showToast('success', `Set “${built.payload.title}”.`);
  _afterWrite();
}

export const goalEditorActions = {
  'goal-new': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const type = target && target.dataset ? target.dataset.goalType || null : null;
    await openGoalEditor({ accountId: ctx && ctx.activeArtistId, type, trigger: target && target.nodeType === 1 ? target : null, ctx });
  },
  'goal-edit': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const goalId = target && target.dataset ? target.dataset.goalId : null;
    if (!goalId) return;
    await openGoalEditor({ accountId: ctx && ctx.activeArtistId, goalId, trigger: target && target.nodeType === 1 ? target : null, ctx });
  },
  'goal-editor-field': (target, _ctx2, eventType) => {
    const ge = _ge;
    if (!ge || !target) return;
    if (target.tagName === 'SELECT' && eventType !== 'change') return;
    const name = target.name || (target.dataset && target.dataset.field) || '';
    if (!name) return;
    const value = target.value != null ? target.value : '';
    ge.error = '';
    if (name === 'type') {
      if (ge.mode === 'edit') return; // an edit keeps its kind
      ge.type = value; ge.draft = {}; _paint(); return;
    }
    ge.draft[name] = value;
    if (name === 'metricKey' || name === 'platform') _paint();
  },
  'goal-editor-save': async (target, _ctx2, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _save();
  },
  'goal-editor-cancel': (target, _ctx2, eventType) => {
    if (eventType && eventType !== 'click') return;
    closeGoalEditor();
  },
  'goal-editor-archive': async (target, _ctx2, eventType) => {
    if (eventType && eventType !== 'click') return;
    const ge = _ge;
    if (!ge || !ge.goal || ge.busy) return;
    const { confirmModal } = await import('../core/toast.js');
    const ok = await confirmModal({
      title: `Archive “${ge.goal.title}”?`,
      message: 'It leaves the goals list and stays in archived goals. No reading changes.',
      confirmLabel: 'Archive goal',
      cancelLabel: 'Cancel',
      tone: 'danger',
    });
    if (!ok || _ge !== ge) return;
    ge.busy = true; _paint();
    const res = await archiveGoal(ge.accountId, ge.goal.id);
    if (!res.ok) { ge.busy = false; ge.error = res.error || 'Couldn’t archive that goal.'; _paint(); return; }
    const title = ge.goal.title;
    closeGoalEditor();
    showToast('success', `Archived “${title}”.`);
    _afterWrite();
  },
};

registerActions(goalEditorActions);
