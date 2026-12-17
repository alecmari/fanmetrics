// screens/kit/index.js — K20, the kit page (1.9 Plan B, Task 6).
//
// Every kit item in every state, on one dev-only page. It draws whatever
// components/kit/index.js's KIT holds, in array order: per entry one tray
// titled with the item, and inside it one card per specimen with the state
// name under it. A later kit task adds its module to KIT and appears here with
// no change to this file.
//
// REACHABILITY (the same posture as screens/onboarding/'s two dev screens):
// no NAV_ITEMS entry, so never in the sidebar or ⌘K; listed in
// core/dev-switch.js's DEV_SCREENS and state/index.js's DEV_ONLY_ROUTES, so it
// is never restored from or written to `sa_route`. The one way in is
// localStorage `sa_dev_screen = 'kit'` (or `?screen=kit`) and a reload.
//
// Each tray sits in a wrapper carrying `data-kit-id="<id>"`, the stable hook
// tests/kit-shots.cjs uses to photograph one entry.
//
// ctxKeys: [] — the page reads nothing from ctx or state.

import { registerScreen } from '../../core/screens.js';
import { escapeHtml } from '../../lib.js';
import { KIT, tray, card, isCard } from '../../components/kit/index.js';
import { ICON_NAMES, icon } from '../../icons.js';
import { platformRecord } from '../../components/post-tile.js';
// The live row, "Try it" (Task 19L): working specimens on the real engines,
// and the page's one lifecycle (it also stops the K4 filter demo, which it
// imports, ./filter-demo.js).
import { liveTrayHtml, startLive } from './live.js';
import { resetFilterDemo } from './filter-demo.js';

// What the page passes to an entry that takes outside data (Task 15): the
// app's icon set, for K15's icon-set specimen, and the real platform records
// for its tiles (a kit module may not import icons.js or the brand table). An
// entry that exports specimens(inputs) is drawn from it.
//
// PAGE_PLATFORMS: the platforms K15's `colour` and `quiet` tiles show, from
// the same records the live post tile passes the kit (components/post-tile.js).
export const PAGE_PLATFORMS = Object.freeze(['instagram', 'tiktok', 'youtube', 'spotify', 'applemusic', 'facebook']);
const PAGE_INPUTS = Object.freeze({
  icons: ICON_NAMES.map((name) => ({ name, svg: icon(name, { size: 16 }) })),
  platforms: PAGE_PLATFORMS.map(platformRecord).filter(Boolean),
});

/** specimensOf(entry) -> the specimens the page draws for one KIT entry. */
export function specimensOf(entry) {
  return typeof entry.module.specimens === 'function' ? entry.module.specimens(PAGE_INPUTS) : entry.module.SPECIMENS;
}

// A specimen that is itself a card (the tray item's own two planes) is shown
// as that card; anything else is set on a card.
function specimenHtml(s) {
  const shown = isCard(s.html) ? s.html : card({ body: s.html, cls: 'kitp-stage' });
  return `<figure class="kitp-spec">${shown}`
    + `<figcaption class="kitp-cap"><span class="kitp-state">${escapeHtml(s.state)}</span>`
    // The caption is cut to one line; its full words are its title (page only).
    + `<span class="kitp-label" title="${escapeHtml(s.label)}">${escapeHtml(s.label)}</span></figcaption></figure>`;
}

// An entry's optional `cols` (1 or 2) gives its specimens one or two wide
// columns instead of the auto-fill grid; anything else is a mistake.
function colsClass(entry) {
  if (entry.cols == null) return '';
  if (entry.cols === 1 || entry.cols === 2) return ` kitp-specs--c${entry.cols}`;
  throw new Error(`kit page: ${entry.id} has cols ${String(entry.cols)}; use 1, 2 or none`);
}

function entryHtml(entry) {
  const specs = specimensOf(entry);
  const meta = `<span class="kitp-meta">K${escapeHtml(entry.k)} · ${specs.length} ${specs.length === 1 ? 'state' : 'states'}</span>`;
  const body = `<div class="kitp-specs${colsClass(entry)}">${specs.map(specimenHtml).join('')}</div>`;
  return `<div class="kitp-entry" data-kit-id="${escapeHtml(entry.id)}">`
    + tray({ id: `kit-${entry.id}`, label: entry.title, actions: meta, body })
    + '</div>';
}

/**
 * renderKitPage(entries = KIT) -> the whole page as one HTML string.
 * `entries` defaults to KIT; tests pass their own list. Throws on a bad `cols`.
 */
export function renderKitPage(entries = KIT) {
  return '<div class="page kitp" data-kit-page>'
    + '<header class="kitp-head"><h1 class="kitp-title">Kit</h1>'
    + '<p class="kitp-lede">Every kit item in every state. A developer page: it is never in the sidebar.</p></header>'
    + `<div class="kitp-list">${liveTrayHtml()}${entries.map(entryHtml).join('')}</div>`
    + '</div>';
}

registerScreen('kit', {
  // The page is about to be on screen: start its live row (idempotent; it
  // stops itself when the page leaves, screens/kit/live.js).
  // Every render draws the filter specimens fresh, so the K4 demo's models go
  // with them (Task 19 fix round 1): leaving and coming back starts clean.
  render: () => { resetFilterDemo(); startLive(); return renderKitPage(); },
  ctxKeys: [],
});
