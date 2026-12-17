// screens/journal/handlers.js — the Journal dock's delegated actions.
//
// ctx === state (the shared app state object, passed by app.js's central
// dispatch). Re-render via ctx._render() — the scroll-preserving, render-only
// sibling of _rerenderWithLoad: nothing here needs the route reload.
//
// optimize-16 U10 (2026-09-24): the Journal keeps real notes. w1a unit 1.4
// (2026-09-25, DESIGN-1.6 §5.11): notes AND tasks — a Note | Task switch, the
// "About" scope chips (Artist · Release · Post · Date), a due day, the done
// toggle, the kind and scope filters, and the `journal-open-for` door other
// screens emit (view.js journalDoorAttrs → adapter.js openJournalFor).
//
// Drafts live in memory only (ctx.journalDraft / ctx.journalEditDraft /
// ctx.journalEditDueDraft — never persisted); every write goes through
// adapter.js → window.api.v2.journal.* and re-reads the list afterwards, so
// the dock shows what the store holds.
//
// Typing never re-renders: the `*-input` actions only record the draft.
// Structural changes (kind, scope, edit mode, confirm, filters) re-render.
import {
  composerModel,
  scopeFromKey,
  createJournalNote,
  updateJournalNote,
  deleteJournalNote,
  refreshJournal,
  openJournalFor,
  BODY_MAX,
  FILTER_KINDS,
} from './adapter.js';

function rerender(ctx) {
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

// Put the caret in the composer once the render that shows it has landed.
// A handler may touch the DOM (a view may not); guarded for node:test.
function focusComposer(ctx) {
  ctx.journalFocusComposer = false;
  if (typeof document === 'undefined') return;
  const go = () => {
    const el = document.getElementById('jr-composer-input');
    if (el && typeof el.focus === 'function') el.focus();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
  else go();
}

// After a Note|Task or All|Notes|Tasks pick re-renders the dock, put focus
// back on the option now selected, so a keyboard user who pressed
// Enter/Space (or arrowed across) is not dropped to <body> (2026-09-25
// optimize-16 w1a fix round, §7 keyboard).
function focusSegment(action, kind) {
  if (typeof document === 'undefined') return;
  const go = () => {
    const el = document.querySelector(`.jr-seg-btn[data-action="${action}"][data-kind="${kind}"]`);
    if (el && typeof el.focus === 'function') el.focus();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
  else go();
}

function _heldFocus(target) {
  // Enter/Space on a focused option leaves it focused; so does a pointer
  // click in Chromium. Either way the option held focus when it was picked,
  // and it should hold it again after the re-render.
  return typeof document !== 'undefined' && !!target && document.activeElement === target;
}

// The draft is stamped with the artist it was typed for (composerModel drops
// a draft that belongs to a different artist).
function _draft(ctx) {
  const d = ctx.journalDraft && typeof ctx.journalDraft === 'object' ? ctx.journalDraft : {};
  const accountId = ctx.activeArtistId || null;
  return d.accountId && d.accountId !== accountId ? { accountId } : { ...d, accountId };
}

function _noteId(target) {
  return target && target.dataset ? target.dataset.noteId || null : null;
}

async function _run(ctx, work) {
  if (ctx.journalBusy) return undefined;
  ctx.journalBusy = true;
  ctx.journalNotice = null;
  rerender(ctx);
  let res;
  try {
    res = await work();
  } finally {
    ctx.journalBusy = false;
  }
  if (res && res.error) ctx.journalNotice = res.error;
  rerender(ctx);
  return res;
}

const _isClick = (eventType) => !eventType || eventType === 'click';

export const actions = {
  // The header close X. The toolbar button (`journal-toggle`, app.js), the
  // sheet scrim and Escape (app.js's keydown block) are the other exits — all
  // land on the same flag, so the dock can never be half-closed.
  'journal-close': (target, ctx) => {
    ctx.journalOpen = false;
    return rerender(ctx);
  },

  'journal-retry': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    return refreshJournal(ctx);
  },

  // The header's New button and the empty state's "New note".
  'journal-new': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    ctx.journalOpen = true;
    ctx.journalComposerOpen = true;
    ctx.journalNotice = null;
    rerender(ctx);
    return focusComposer(ctx);
  },

  // The door wave-2 screens emit: view.js journalDoorAttrs(scope).
  'journal-open-for': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const ds = (target && target.dataset) || {};
    const ok = openJournalFor({
      type: ds.journalScope,
      ref: ds.journalRef,
      label: ds.journalLabel,
      kind: ds.journalKind,
    }, ctx);
    return ok ? focusComposer(ctx) : undefined;
  },

  // ── composer ──────────────────────────────────────────────────────────
  'journal-draft-input': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return undefined;
    ctx.journalDraft = { ..._draft(ctx), body: String((target && target.value) || '') };
    return undefined;
  },

  'journal-draft-kind': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const kind = target && target.dataset && target.dataset.kind === 'task' ? 'task' : 'note';
    ctx.journalDraft = { ..._draft(ctx), kind };
    const refocus = _heldFocus(target);
    const out = rerender(ctx);
    if (refocus) focusSegment('journal-draft-kind', kind);
    return out;
  },

  // A scope chip (Artist · Post · Date). The Release chip is a menu, below.
  'journal-draft-scope': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const key = String((target && target.dataset && target.dataset.scopeKey) || 'artist');
    const prev = _draft(ctx);
    const next = { ...prev, scopeKey: key };
    // A post chip keeps the label it was offered with (the composer cannot
    // look a post title up on its own).
    if (key.startsWith('post:')) {
      const comp = composerModel(ctx);
      const chip = comp.chips.find((c) => c.key === key);
      if (chip) next.scopeLabel = chip.label;
    }
    ctx.journalDraft = next;
    return rerender(ctx);
  },

  'journal-draft-release': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change') return undefined;
    const key = String((target && target.value) || '');
    ctx.journalDraft = { ..._draft(ctx), scopeKey: key || 'artist' };
    return rerender(ctx);
  },

  // The Post menu (Artist · Release · Post · Date on every screen, §5.11).
  // The draft keeps the chosen post's label so the composer can still name
  // it if the menu's list is re-read without it.
  'journal-draft-post': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change') return undefined;
    const key = String((target && target.value) || '');
    const next = { ..._draft(ctx), scopeKey: key && key.startsWith('post:') ? key : 'artist' };
    if (next.scopeKey !== 'artist') {
      const comp = composerModel(ctx);
      const hit = (comp.posts || []).find((p) => p.key === key);
      if (hit) next.scopeLabel = hit.label;
    }
    ctx.journalDraft = next;
    return rerender(ctx);
  },

  'journal-draft-date': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change' && eventType !== 'input') return undefined;
    ctx.journalDraft = { ..._draft(ctx), date: String((target && target.value) || '') };
    return undefined;
  },

  'journal-draft-due': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change' && eventType !== 'input') return undefined;
    ctx.journalDraft = { ..._draft(ctx), due: String((target && target.value) || '') };
    return undefined;
  },

  'journal-composer-cancel': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    // Cancel closes the composer and drops the text; the chosen kind and
    // scope stay for the next entry.
    ctx.journalDraft = { ..._draft(ctx), body: '' };
    ctx.journalComposerOpen = false;
    ctx.journalNotice = null;
    return rerender(ctx);
  },

  'journal-create': async (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const comp = composerModel(ctx);
    const body = comp.body.trim();
    const noun = comp.kind === 'task' ? 'task' : 'note';
    if (!body) {
      ctx.journalNotice = 'Write something first.';
      return rerender(ctx);
    }
    if (Array.from(body).length > BODY_MAX) {
      ctx.journalNotice = `A ${noun} can be at most ${BODY_MAX} characters.`;
      return rerender(ctx);
    }
    const scope = scopeFromKey(comp.scopeKey, comp.date);
    if (scope.scopeType === 'date' && !scope.scopeRef) {
      ctx.journalNotice = `Pick a date for this ${noun}.`;
      return rerender(ctx);
    }
    const payload = scope.scopeType === 'artist' ? { body } : { body, scopeType: scope.scopeType, scopeRef: scope.scopeRef };
    if (comp.kind === 'task') {
      payload.kind = 'task';
      if (comp.due) payload.due = comp.due;
    }
    const res = await _run(ctx, () => createJournalNote(ctx, payload));
    if (res && res.ok) {
      // Keep the chosen kind and scope for the next entry; clear the text and
      // the due day, and fold the composer away.
      ctx.journalDraft = { ..._draft(ctx), body: '', due: '' };
      ctx.journalComposerOpen = false;
      return rerender(ctx);
    }
    return undefined;
  },

  // ── filters ───────────────────────────────────────────────────────────
  'journal-filter-kind': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const kind = target && target.dataset ? target.dataset.kind : 'all';
    ctx.journalFilterKind = FILTER_KINDS.includes(kind) ? kind : 'all';
    const refocus = _heldFocus(target);
    const out = rerender(ctx);
    if (refocus) focusSegment('journal-filter-kind', ctx.journalFilterKind);
    return out;
  },

  'journal-filter-scope': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change') return undefined;
    ctx.journalFilterScope = String((target && target.value) || 'all');
    return rerender(ctx);
  },

  'journal-filter-reset': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    ctx.journalFilterKind = 'all';
    ctx.journalFilterScope = 'all';
    return rerender(ctx);
  },

  'journal-toggle-done': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    ctx.journalShowDone = !ctx.journalShowDone;
    return rerender(ctx);
  },

  // ── per-entry actions ─────────────────────────────────────────────────
  // The check circle. Its own aria-checked is the current state.
  'journal-task-toggle': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const id = _noteId(target);
    if (!id) return undefined;
    const done = target.getAttribute && target.getAttribute('aria-checked') === 'true';
    return _run(ctx, () => updateJournalNote(ctx, id, { done: !done }));
  },

  'journal-pin': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const id = _noteId(target);
    if (!id) return undefined;
    const pinned = target.getAttribute && target.getAttribute('aria-pressed') === 'true';
    return _run(ctx, () => updateJournalNote(ctx, id, { pinned: !pinned }));
  },

  'journal-edit': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const id = _noteId(target);
    if (!id) return undefined;
    ctx.journalEditingId = id;
    ctx.journalEditDraft = null; // the view seeds the textarea from the entry
    ctx.journalEditDueDraft = null;
    ctx.journalConfirmDeleteId = null;
    ctx.journalNotice = null;
    return rerender(ctx);
  },

  'journal-edit-input': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return undefined;
    ctx.journalEditDraft = String((target && target.value) || '');
    return undefined;
  },

  'journal-edit-due': (target, ctx, eventType) => {
    if (eventType && eventType !== 'change' && eventType !== 'input') return undefined;
    ctx.journalEditDueDraft = String((target && target.value) || '');
    return undefined;
  },

  'journal-edit-cancel': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    ctx.journalEditingId = null;
    ctx.journalEditDraft = null;
    ctx.journalEditDueDraft = null;
    ctx.journalNotice = null;
    return rerender(ctx);
  },

  'journal-edit-save': async (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const id = _noteId(target);
    if (!id || ctx.journalEditingId !== id) return undefined;
    const patch = {};
    if (typeof ctx.journalEditDraft === 'string') {
      const body = ctx.journalEditDraft.trim();
      if (!body) {
        ctx.journalNotice = 'An entry needs some text. Delete it instead.';
        return rerender(ctx);
      }
      patch.body = body;
    }
    if (typeof ctx.journalEditDueDraft === 'string') patch.due = ctx.journalEditDueDraft || null;
    // An untouched edit has no draft: nothing changed, nothing to write.
    if (!Object.keys(patch).length) {
      ctx.journalEditingId = null;
      return rerender(ctx);
    }
    const res = await _run(ctx, () => updateJournalNote(ctx, id, patch));
    if (res && res.ok) {
      ctx.journalEditingId = null;
      ctx.journalEditDraft = null;
      ctx.journalEditDueDraft = null;
      return rerender(ctx);
    }
    return undefined;
  },

  // Delete is two clicks: the first asks inline, the second deletes.
  'journal-delete': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const id = _noteId(target);
    if (!id) return undefined;
    ctx.journalConfirmDeleteId = id;
    return rerender(ctx);
  },

  'journal-delete-cancel': (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    ctx.journalConfirmDeleteId = null;
    return rerender(ctx);
  },

  'journal-delete-confirm': async (target, ctx, eventType) => {
    if (!_isClick(eventType)) return undefined;
    const id = _noteId(target);
    if (!id || ctx.journalConfirmDeleteId !== id) return undefined;
    ctx.journalConfirmDeleteId = null;
    return _run(ctx, () => deleteJournalNote(ctx, id));
  },
};

export { focusComposer };
