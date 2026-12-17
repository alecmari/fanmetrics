// screens/files/index.js — the 1.7 Files library (route 'files', the sidebar
// footer's Files row). Unit U8 (.sa-work/UI-17-BUILD-PLAN.md §2).
//
// Owner override 2026-10-01: Files is NOT writer-only — a reader Mac keeps its
// own files (they never cross Macs), so the row, the page and the cards render
// on every Mac.
//
// State keys this screen owns (seeded once at boot by app.js's
// seedScreenStateInit):
//   filesScope 'artist' | 'all'   follows the switcher; widens to all
//   filesView  string             rail view: all, recent, attention, deleted,
//                                 by-release, by-type, by-date, col:<id>, and
//                                 rel:<id> / evt:<id> from a card's "Open in Files"
//   filesQuery string             the search box
//   filesChip  string | null      the kind chip (images, flyer, logo, documents, bio, imports)
//   filesZoom  0 | 1 | 2          the cover-size slider
//   filesLayout 'grid' | 'list'   covers or rows (the grid/list switch beside the slider)
//   filesSelectedId               the selected file (Quick Look target, inspector)
//   filesData                     the last read (handlers.js load)
//
// Keyboard (as Finder): Space = Quick Look on the focused file (never in an
// input), Enter / double-click = open, ⌘F = search, arrows move across the grid,
// Esc closes an open slot picker and returns focus to its chip.
// Dragging a file out hands the OS a named copy (files:start-drag).
import { registerScreen } from '../../core/screens.js';
import { registerActions } from '../../core/events.js';
import { filesPageVM } from '../../adapters/files/library-adapter.js';
import { allThumbs } from '../../adapters/files/card-adapter.js';
import { roleOf } from '../../state/collect-role.js';
import { renderFilesPage } from './view.js';
import { load, actions, quickLook, openFile, focusSearch, closeSlotPick } from './handlers.js';
import { layerAbove } from '../../core/focus-layers.js';

registerActions(actions);

export function buildFilesVM(state) {
  const org = state.organization || state.org || null;
  const vm = filesPageVM(state.filesData || { loading: true }, {
    scope: state.filesScope,
    view: state.filesView,
    query: state.filesQuery,
    chip: state.filesChip,
    zoom: state.filesZoom,
    selectedId: state.filesSelectedId,
    searchFrom: state.filesViewBeforeSearch || '',
    searchIn: state.filesSearchIn || 'all',
    artists: state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists : [],
    activeArtistId: state.activeArtistId,
    orgName: org && typeof org.name === 'string' ? org.name : '',
    thumbs: allThumbs(),
    role: roleOf(state.collectRole),
    nowMs: Date.now(),
  });
  vm.layout = state.filesLayout === 'list' ? 'list' : 'grid';
  return vm;
}

registerScreen('files', {
  render: (state, ctx) => {
    ctx.filesData = state.filesData || null;
    return renderFilesPage(buildFilesVM(state));
  },
  load,
  ctxKeys: ['filesData'],
  stateInit: {
    filesScope: 'artist',
    filesScopeBefore: null,
    filesView: 'all',
    filesQuery: '',
    filesChip: null,
    filesZoom: 1,
    filesLayout: 'grid',
    filesSelectedId: null,
    filesData: null,
  },
  perArtist: ['filesSelectedId'],
});

// ── keyboard, double-click, drag-out (installed once; active on Files and on any Files card) ──

function _inField(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}
function _onFilesRoute() {
  return typeof document !== 'undefined' && !!document.querySelector('.fl-page[data-screen="files"]');
}
function _fileEl(el) {
  return el && typeof el.closest === 'function' ? el.closest('[data-file-id][data-action="file-select"]') : null;
}

function _move(from, key) {
  const grid = from.closest('.fl-grid, .fc-imgs');
  const list = from.closest('.fl-main, .fc');
  if (!list) return;
  const all = [...list.querySelectorAll('[data-action="file-select"][data-file-id]')].filter((n) => n.offsetParent !== null);
  const i = all.indexOf(from);
  if (i < 0) return;
  let j = i;
  if (key === 'ArrowLeft') j = i - 1;
  else if (key === 'ArrowRight') j = i + 1;
  else {
    let cols = 1;
    if (grid) {
      const tpl = getComputedStyle(grid).gridTemplateColumns;
      cols = Math.max(1, tpl ? tpl.split(' ').filter(Boolean).length : 1);
    }
    j = key === 'ArrowDown' ? i + cols : i - cols;
  }
  const next = all[Math.max(0, Math.min(all.length - 1, j))];
  if (next && next !== from) { next.focus(); next.click(); }
}

export function onFilesKeydown(event) {
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && (event.key === 'f' || event.key === 'F') && _onFilesRoute()) {
    event.preventDefault();
    event.stopPropagation();
    focusSearch();
    return;
  }
  // The slot picker yields Escape to a layer on the focus stack above it
  // (ruling R71).
  if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey
    && !layerAbove(document.querySelector('.fc-pop')) && closeSlotPick()) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (_inField(el)) return;
  const f = _fileEl(el);
  if (!f) return;
  if (event.key === ' ' && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    event.stopPropagation();
    quickLook(f.dataset.fileId);
  } else if (event.key === 'Enter' && f.hasAttribute('data-file-open')) {
    event.preventDefault();
    event.stopPropagation();
    openFile(f.dataset.fileId);
  } else if (/^Arrow(Left|Right|Up|Down)$/.test(event.key) && !event.metaKey && !event.altKey) {
    event.preventDefault();
    _move(f, event.key);
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__saFilesKeysInstalled) {
  window.__saFilesKeysInstalled = true;
  // Capture: runs before the app's global Enter/Space activation.
  window.addEventListener('keydown', onFilesKeydown, true);
  document.addEventListener('dblclick', (event) => {
    const f = event.target && event.target.closest ? event.target.closest('[data-file-open][data-file-id]') : null;
    if (f) openFile(f.dataset.fileId);
  });
  document.addEventListener('dragstart', (event) => {
    const f = event.target && event.target.closest ? event.target.closest('[data-file-drag][data-file-id]') : null;
    if (!f) return;
    const api = window.api && window.api.v2 && window.api.v2.files;
    if (!api || typeof api.startDrag !== 'function') return;
    event.preventDefault(); // main starts the native drag of a named copy
    api.startDrag({ id: f.dataset.fileId });
  });
}

export { renderFilesPage, load };
