// screens/today/widgets/tasks.js — "Tasks" (2026-09-27 optimize-16 widgets-7).
//
// TASKS — the 6th of the 7 owner-approved kinds, rebuilt on wk-anatomy. This
// REPLACES the old device-local `today.tasks.v1` list this file used to read
// (see git history) with the JOURNAL's own open tasks
// (screens/journal/adapter.js loadOpenTasks) — the store the Journal screen
// itself writes, and the one `moveTodayTasks` already folds the old device
// list into, one time, the first time a workspace's Journal is read. No new
// IPC: `loadOpenTasks` is a thin wrapper around the same `api.list` the
// Journal screen calls.
//
// THIS CARD IS READ-ONLY. Editing a task (typing one, checking it done,
// deleting it) happens in the Journal, which owns the write flow, the undo
// affordance and the composer; duplicating that here would be a second task
// editor with its own bugs. The whole card is a DOOR to the Journal
// (board.js's SOURCES map — the same click-away pattern every other read-only
// card in this band uses), which is a more honest affordance than a
// half-working inline checkbox.
//
//   S  open-task count
//   M  + the next 1–2 open tasks, oldest due first
//   L  + up to 5, with their due day
//
// No severity pip, no alarm tint, no dataset stamp: this reports what the
// owner typed, and stamping it "as of <capture date>" would claim a capture
// provenance a task never had.

import { registerWidget } from '../board.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { fmtDay } from '../../../lib/passport-format.js';
import { loadOpenTasks } from '../../journal/adapter.js';
import { KIND_SIZES, bodyHTML, emptyHTML } from './wk-anatomy.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

// Module cache — the same reason every other seam'd template keeps one:
// `kicker()`/`note()` are synchronous and never see `load()`'s resolved value.
let CACHE = { wsId: null, read: false, tasks: [] };
function dataFor() {
  return CACHE.wsId === (activeWorkspaceId() || null) ? CACHE : null;
}
function counts(tasks) {
  const done = tasks.filter((t) => t.doneAt).length;
  return { total: tasks.length, done, open: tasks.length - done };
}

registerWidget('tasks', {
  title: 'Tasks',
  tray: 'Tasks',
  cat: 'Actions',
  desc: 'Your open Journal tasks, oldest due first — a door to the Journal, not a second editor.',
  kicker() {
    const d = dataFor();
    if (!d || !d.read) return 'journal · not read yet';
    const c = counts(d.tasks);
    return !c.total ? 'nothing on your list'
      : !c.open ? 'all ' + c.done + ' done'
        : c.open + ' open' + (c.done ? ' · ' + c.done + ' done' : '');
  },
  stamp: '',
  note() {
    const d = dataFor();
    if (!d || !d.read) {
      return 'This card reads the Journal’s own open tasks and has not read them yet, so there is '
        + 'nothing to describe.';
    }
    return 'These are the JOURNAL’s own tasks — the same store the Journal screen writes, not the old '
      + 'device-local list this card used to keep. The whole card is a door to the Journal: open it to '
      + 'add, check off or delete a task. No severity pip, no alarm tint and no dataset stamp: this '
      + 'reports what you typed, not a capture, and nothing here is a finding.';
  },
  sizes: KIND_SIZES.slice(),
  defaultSize: '2x1',

  load(cfg, api) {
    const wsId = (api && (api.accountId || api.workspaceId)) || null;
    return loadOpenTasks(wsId).then((res) => {
      CACHE = { wsId, read: res.read, tasks: res.tasks };
      return CACHE;
    });
  },

  render(cfg, item, data) {
    const size = (item && item.size) || '2x1';
    const d = data || dataFor();
    if (!d || !d.read) {
      return emptyHTML(size, ws(), d && d.read === false
        ? 'The Journal could not be read right now.'
        : 'This card has not read its tasks yet.');
    }
    const tasks = d.tasks || [];
    const c = counts(tasks);
    if (!tasks.length) {
      return emptyHTML(size, ws(), 'Nothing here yet. Open the Journal to add a task.');
    }
    const open = tasks.filter((t) => !t.doneAt);
    if (!open.length) {
      return bodyHTML({ size, win: ws(), hero: 'All done', sup: c.done + ' task' + (c.done === 1 ? '' : 's') + ' completed' });
    }
    const hero = String(c.open);
    const unit = c.open === 1 ? 'open task' : 'open tasks';
    const first = open[0];
    const sup = first.body.slice(0, 80) + (first.due ? ' · due ' + fmtDay(first.due) : '');
    if (size === '1x1') return bodyHTML({ size, win: ws(), hero, heroUnit: unit, sup });
    const cap = size === '2x2' ? 5 : 2;
    const list = size !== '2x1' ? open.slice(0, cap).map((t) => ({
      label: t.body.slice(0, 60),
      sub: t.due ? 'due ' + fmtDay(t.due) : 'no due day',
      value: '',
    })) : null;
    return bodyHTML({ size, win: ws(), hero, heroUnit: unit, sup, list });
  },
});
