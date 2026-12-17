// screens/settings/rail.js — the Settings navigation: the section table, the
// alias table, and the list drawn inside the ONE app sidebar.
//
// ── 1.6 SETTINGS IA (DESIGN-1.6 §5.9 / §1.7, 2026-09-25 optimize-16 w1a) ────
// Settings used to be thirteen sections grouped by "who does this apply to"
// (Tenant / This device / Shared with the team / System). The owner arrives
// with a JOB instead — change how the app looks, fix a connection, manage the
// artists or the team, check alerts, back up — so the sections are now the
// seven jobs, in the order the spec draws them:
//
//     General · Connections & keys · Artists · Team · Alerts & insights ·
//     Data & backups · More › Advanced
//
// "Who does this apply to" did not disappear: every page states it in words on
// a scope line ("Saved on this Mac only" / "Shared with your team"), per row
// where it differs, instead of encoding it in the grouping.
//
// ── THE ALIAS TABLE ────────────────────────────────────────────────────────
// Every retired section id resolves to its new home through SETTINGS_ALIASES,
// in ONE place, so a saved `sa_settings_section`, a deep link
// (`data-route="settings" data-section="account"`), an app-menu item or a test
// that names an old id lands on the page that now holds that job — never on a
// blank pane and never on whichever section happened to be open last.
//
// ── WHY THE BADGES ARE NOT IN THIS FILE ────────────────────────────────────
// A badge is declared by the page that owns the fact (view.js
// `registerSettingsSection(id, { badge })`), and 1.6 narrows the rule: a badge
// may only mark something that can be FIXED on that page (spec §5.9 "Badges
// only mark fixable items"). A page with nothing to fix declares nothing.

import { escapeHtml } from '../../lib.js';
import { pr } from '../../adapters/_shared/format.js';
import { liquidReadyAttr } from '../../components/liquid-indicator.js';
import { icon } from '../../icons.js';
import { SETTINGS_ALIASES } from './alias.js';

/**
 * THE EIGHT SECTIONS (1.7 added Calendars). `id` is the canonical section key; `label` is the
 * sidebar's own words. The first group draws no caption (the "‹ Settings"
 * header already names it); the second is the "More" group, holding Advanced.
 */
export const SETTINGS_RAIL = Object.freeze([
  Object.freeze({
    group: 'Settings',
    caption: false,
    items: Object.freeze([
      Object.freeze({ id: 'general', label: 'General', iconName: 'palette' }),
      Object.freeze({ id: 'connections-keys', label: 'Connections & keys', iconName: 'key' }),
      // 1.7 U0: Google Calendar account, which calendars are read, title
      // rules, listing pages (U7 builds the page).
      Object.freeze({ id: 'calendars', label: 'Calendars', iconName: 'calendar' }),
      Object.freeze({ id: 'artists', label: 'Artists', iconName: 'mic' }),
      Object.freeze({ id: 'team', label: 'Team', iconName: 'users' }),
      Object.freeze({ id: 'alerts', label: 'Alerts & insights', iconName: 'bell' }),
      Object.freeze({ id: 'data', label: 'Data & backups', iconName: 'inbox' }),
    ]),
  }),
  Object.freeze({
    group: 'More',
    caption: true,
    items: Object.freeze([
      Object.freeze({ id: 'advanced', label: 'Advanced', iconName: 'settings' }),
    ]),
  }),
]);

/** The eight section ids, flat, in sidebar order. */
export const SETTINGS_SECTION_IDS = Object.freeze(
  SETTINGS_RAIL.reduce((acc, g) => acc.concat(g.items.map((i) => i.id)), []),
);

/** The sidebar's own labels, keyed by section id — the one place they live. */
export const SETTINGS_SECTION_LABELS = Object.freeze(
  SETTINGS_RAIL.reduce((acc, g) => {
    g.items.forEach((i) => { acc[i.id] = i.label; });
    return acc;
  }, {}),
);

export { SETTINGS_ALIASES } from './alias.js';

/** Where a bare Settings visit lands: General (not the admin-only org page). */
export const SETTINGS_DEFAULT_SECTION = 'general';

const _has = (obj, id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(obj, id);

/** Whether `id` is one of the eight canonical section ids. */
export function isCanonicalSettingsSection(id) {
  return _has(SETTINGS_SECTION_LABELS, id);
}

/**
 * resolveSettingsSection(id) → the canonical id `id` names (itself, or its
 * alias target), or `null` for an id Settings does not know.
 */
export function resolveSettingsSection(id) {
  if (isCanonicalSettingsSection(id)) return id;
  if (_has(SETTINGS_ALIASES, id)) return SETTINGS_ALIASES[id];
  return null;
}

/**
 * Whether `id` names a Settings section — canonical OR retired. A retired id
 * is a real address (it resolves), so a deep-link writer that guards on this
 * predicate (app.js, layout/shell.js) keeps honouring old links; every reader
 * of `settingsSectionId` resolves it through `resolveSettingsSection`.
 */
export function isSettingsSection(id) {
  return resolveSettingsSection(id) !== null;
}

/**
 * The canonical section a stored or linked id should open: its home when it
 * resolves, General when it does not (never "whatever was open last").
 */
export function settingsSectionOrDefault(id) {
  return resolveSettingsSection(id) || SETTINGS_DEFAULT_SECTION;
}

/**
 * The sidebar badge for one item: a small count capsule marking something that
 * can be fixed on that page. `count` null prints the dot alone.
 */
function railBadge(badge) {
  if (!badge || !badge.state) return '';
  const count = Number.isFinite(badge.count) ? String(badge.count) : '';
  return `<span class="sn-badge sn-badge--${escapeHtml(String(badge.state))}">`
    + '<span class="sn-bdot" aria-hidden="true"></span>'
    + (count ? `<span class="sn-bcount">${escapeHtml(count)}</span>` : '')
    + '</span>';
}

/**
 * renderSettingsSidebar({ activeId, badges }) → the Settings navigation, drawn
 * INSIDE the one app sidebar (layout/shell.js) while the route is Settings.
 *
 * Every section is a real `<button data-action="rail" data-id="…">` with
 * `aria-current="page"` on the selected one and one roving tab stop. The rows
 * speak the sidebar's own vocabulary (`.tab`, `.sb-ic`, `.sb-label`, inside
 * `#tabs`), so the liquid indicator, the collapsed icon rail and its tooltips
 * all apply without a second copy.
 */
export function renderSettingsSidebar(o = {}) {
  const activeId = settingsSectionOrDefault(o.activeId);
  const badges = (o.badges && typeof o.badges === 'object') ? o.badges : {};
  // PLAN-TEAM-SYNC U8: sections removed for this Mac (a streaming capturer's
  // Connections & keys). Absent, the rail is unchanged.
  const hidden = Array.isArray(o.hidden) ? o.hidden : [];

  const groups = SETTINGS_RAIL.map((g) => {
    const items = g.items.filter((it) => !hidden.includes(it.id)).map((it) => {
      const on = it.id === activeId;
      const badge = badges[it.id];
      const more = it.id === 'advanced'
        ? `<span class="sb-chev" aria-hidden="true">${icon('chevron-right', { size: 12 })}</span>`
        : '';
      return `<button class="tab" type="button" data-action="rail"`
        + ` data-id="${escapeHtml(it.id)}" data-nav-id="settings-${escapeHtml(it.id)}"`
        + (on ? ' aria-current="page"' : '')
        + ` tabindex="${on ? '0' : '-1'}"`
        + (badge && badge.help ? ` title="${escapeHtml(String(badge.help))}"` : '')
        // The badge's meaning is part of the row's name (the visible count is
        // aria-hidden behind the label).
        + ` aria-label="${escapeHtml(badge && badge.help ? `${it.label}, ${badge.help}` : it.label)}">`
        + `<span class="sb-ic" aria-hidden="true">${icon(it.iconName, { size: 16 })}</span>`
        + `<span class="sb-label">${pr(it.label)}</span>${railBadge(badge)}${more}</button>`;
    }).join('');
    // A captionless group still names itself to assistive tech.
    const caption = g.caption
      ? `<div class="sb-glabel" aria-hidden="true">${pr(g.group)}</div>`
      : '';
    return `<div class="sb-sgroup" role="group" aria-label="${escapeHtml(g.group)}">`
      + `${caption}${items}</div>`;
  }).join('');

  const head = '<div class="sb-sethead">'
    + '<button class="tab sb-back" type="button" data-action="sidebar-settings-back"'
    + ' aria-label="Leave Settings">'
    + `<span class="sb-ic" aria-hidden="true">${icon('chevron-left', { size: 16 })}</span>`
    + '<span class="sb-label">Settings</span></button>'
    + '</div>';

  return head
    + `<nav id="tabs" aria-label="Settings sections"${liquidReadyAttr()}>`
    + '<span class="tab-liquid" aria-hidden="true"></span>'
    + `${groups}</nav>`;
}
