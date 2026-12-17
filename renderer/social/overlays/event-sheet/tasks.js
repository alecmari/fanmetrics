// overlays/event-sheet/tasks.js — the sheet's Tasks block (UI-17-BUILD-PLAN §2 U6).
// The event's tasks, then the suggestions. A suggestion is never added without
// a click (event-task-suggest); a click leaves "Added · Undo" in its slot.
// HTML strings only; every value escaped.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip } from '../../components/figure-kit.js';

const e = escapeHtml;

function _task(t) {
  const due = `<span class="evs-due${t.dueVM.tone ? ` is-${e(t.dueVM.tone)}` : ''}">${e(t.dueVM.label)}</span>`;
  if (t.pending) {
    return `<li class="evs-task is-pending"><span class="evs-check" aria-hidden="true"></span><span class="evs-task-t">${e(t.body)}</span>${due}</li>`;
  }
  return `<li class="evs-task${t.done ? ' is-done' : ''}">`
    + `<label class="evs-check-l"><input type="checkbox" class="evs-check-in" data-action="event-task-done" data-note-id="${e(t.noteId)}"${t.done ? ' checked' : ''}>`
    + `<span class="evs-task-t">${e(t.body)}</span></label>`
    + `<label class="evs-due-l" title="Change the date"><span class="sr-only">Due date for ${e(t.body)}</span>`
    + `<input type="date" class="evs-due-in" data-action="event-task-due" data-note-id="${e(t.noteId)}" value="${e(t.due || '')}">${due}</label></li>`;
}

function _suggestion(s, { blocked = false } = {}) {
  if (s.added) {
    return `<li class="evs-sugg is-added"><span class="evs-sugg-ok">${icon('check', { size: 14 })}Added</span><span class="x-sp"></span>`
      + `<button type="button" class="evs-link" data-action="event-task-undo" data-template-id="${e(s.id)}">Undo</button></li>`;
  }
  return `<li class="evs-sugg"><button type="button" class="evs-sugg-b" data-action="event-task-suggest" data-template-id="${e(s.id)}"${blocked ? ' disabled' : ''} title="${e(s.offset)}">`
    + `<span class="evs-plus">${icon('plus', { size: 12 })}</span><span class="evs-task-t">${e(s.name)}</span>`
    + `<span class="evs-sugg-d">${e(s.dueLabel)}</span></button></li>`;
}

/** The Tasks section. vm = tasksVM(); adding = the "+ Add task" field is open. */
export function tasksBlock(vm, { adding = false, isNew = false } = {}) {
  const fill = vm.total ? Math.round((vm.done / vm.total) * 100) : 0;
  const head = `<div class="evs-sec-h"><h3 class="evs-h3">Tasks</h3>${vm.head ? `<span class="evs-n">${e(vm.head)}</span>` : ''}</div>`
    + (vm.total && vm.done ? `<div class="evs-prog" role="img" aria-label="${e(`${vm.done} of ${vm.total} tasks done`)}"><i style="width:${fill}%"></i></div>` : '');
  const list = vm.list.length ? `<ul class="evs-tasks" role="list">${vm.list.map(_task).join('')}</ul>` : '';
  const add = isNew ? '' : (adding
    ? `<div class="evs-addtask"><input class="evs-in" name="body" maxlength="200" placeholder="New task" aria-label="New task" autocomplete="off">`
      + `<input class="evs-in evs-in--date" type="date" name="due" aria-label="Due date"><button type="button" class="btn sm primary" data-action="event-task-add">Add</button>`
      + `<button type="button" class="btn sm ghost" data-action="event-task-add-cancel">Cancel</button></div>`
    : `<button type="button" class="evs-ghost" data-action="event-task-add-open"${vm.blocked ? ' disabled' : ''}>${icon('plus', { size: 13 })}Add task</button>`);
  const also = !isNew && vm.total ? `<p class="evs-quiet">${icon('list', { size: 13 })}Also in Today and the Friday digest</p>` : '';
  let sugg = '';
  if (vm.holdNote) sugg = `<p class="evs-quiet">${e(vm.holdNote)}</p>`;
  else if (vm.suggestions.length) {
    const tip = infoTip('Dates count back from the event day. Nothing is added until you click it. Suggestions whose date has passed are not offered.');
    sugg = `<div class="evs-sec-h evs-sec-h--sub"><span class="evs-h4">${e(vm.suggestTitle)}</span>${tip}</div>`
      + (vm.blocked ? `<p class="evs-quiet evs-warn-l">${e(vm.blocked)}</p>` : '')
      + `<ul class="evs-suggs" role="list">${vm.suggestions.map((s) => _suggestion(s, { blocked: !!vm.blocked })).join('')}</ul>`;
  }
  return `<section class="evs-sec evs-sec--tasks" aria-label="Tasks">${head}${list}${add}${also}${sugg}</section>`;
}
