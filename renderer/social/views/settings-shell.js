import { escapeHtml } from '../lib.js';

// Shared chrome for the Settings sections.
//
// OVERNIGHT-SHELL-REDESIGN unit 8 REDO (owner pixel-reject, 2026-07-24 —
// route-settings-light.png showed "a boxed white local-nav card with the
// LEGACY section list"): the local `.set-subnav` nav rail this file used to
// render is DELETED outright, along with the SUBNAV_GROUPS list it walked.
// Settings' section switch now lives in the topbar SUBBAR (Zone 2) — the
// same generic `registerScreen(route, { subbar(ctx) {...} })` +
// `subbar-select` route action Timeline/Music/Data (overnight-shell units
// 2/3/4/7) already established and proved reusable (see
// screens/settings/index.js's own `subbar(ctx)` + screens/settings/
// handlers.js's `routeActions['subbar-select']`). A flat list of settings
// mini-routes was never a genuine local hierarchy in the sense DESIGN-SYSTEM
// §7 zone 2 reserves a local rail for (Explore's `.expl-rail` is the one
// sanctioned exception — a builder rail with its own metric catalog/filters,
// not "pick which screen sub-view") — this shell mis-applied that exception
// from unit 8 onward; this pass corrects it.
//
// settingsShell() is now a BARE content wrapper: no nav markup, no aside, no
// second column. Its only remaining job is the `.page` wrapper every other
// V5 screen supplies around its own content (mirrors screens/data/view.js's
// `renderDataView` — a `.page <screen>-page` div with the active section's
// HTML dropped straight inside, no chrome of its own). Each section's own
// render(state, ctx) is UNCHANGED — it still returns only its inner HTML;
// this function does not know or care which section is active.
export function settingsShell(content) {
  return `<div class="page set-page">${content}</div>`;
}

// `label` carries the setting's name (e.g. "Automatic refresh") — required so
// the rendered <button role="switch"> always has a real accessible name (axe
// button-name). The visible label text lives in a SIBLING <span> at every
// call site (`<div class="set-row"><span>Label</span>${settingToggle(...)}`)
// which is NOT programmatically associated with this button (no <label>/
// aria-labelledby wrapping it), so the switch itself needs its own name.
// Mirrors the Audience capability matrix's "name + current state" aria-label
// convention (screens/audience/view.js, S7): state is appended so a screen
// reader announces both what the control is AND whether it's on/off, not
// just the setting name alone. Callers that ALSO pass an explicit
// `aria-label="..."` in `dataAttrs` (a few sites already did, pre-dating this
// fix) win via HTML's last-attribute-wins rule — dataAttrs renders after this
// generated aria-label in the tag, so an existing custom label (e.g. one
// naming a specific artist) is preserved rather than overridden generically.
export function settingToggle(on, action, label, dataAttrs = '') {
  const stateWord = on ? 'on' : 'off';
  const autoLabel = label ? `${escapeHtml(label)}, ${stateWord}` : (on ? 'On' : 'Off');
  return `<button class="toggle ${on ? 'on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${autoLabel}" data-action="${escapeHtml(action)}" ${dataAttrs}><span class="knob"></span></button>`;
}
