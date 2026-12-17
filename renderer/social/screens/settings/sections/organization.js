// screens/settings/sections/organization.js — U-71 · SETTINGS §1, ORGANIZATION.
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     secOrganization()  :479-522 — the tenant-identity strip + FIVE rows
//     .orgstrip / .av / .on1 / .on2   :205-208 — the strip's own grammar
//     .swatches / .sw / .sw.none      :209-213 — the accent picker
//     head(title, sub, stamp, tip)    :516-521 — verbatim copy
//
// ── L6 · ORG IDENTITY LIVES HERE AND NOWHERE ELSE ──────────────────────────
// The tenant name the artifact draws in this strip is a TENANT NAME. It reaches
// this file only as a value read out of `window.api.v2.org.identityGet()` —
// there is NO tenant-name literal anywhere in this source (a `grep -ri` for the
// first tenant's name over `renderer/social/` returns nothing), and it never
// renders as product brand (A31). The one product-brand
// string on this surface is the read-only `Product name` row, and it reads
// `Fanmetrics`. A second tenant added tomorrow renders its own name,
// avatar and accent in exactly the three fields above it; the product name is
// not one of them.
//
// ── ADMIN GATE (advisory, exactly as the artifact draws it) ────────────────
// The real boundary is server-side `_requireAdminOrForbidden` on every mutating
// `org:*` channel. This surface's gate only decides whether a control is drawn;
// a client tricked into posting the action still gets `{ error }` back. The
// role comes from the chassis spine (`adapters/settings-adapter.js` → the
// workspace read model's `resolveLocalRole`) and is NEVER defaulted to 'admin':
// an unknown role draws the read-only surface.
//
// ── DATA SOURCES (every displayed value, named) ────────────────────────────
//   org name / avatar / accent   window.api.v2.org.identityGet()  (this file's
//                                own `load()`, through the adapter)
//   your role                    the chassis spine's `role`
//   product name                 A BUILD CONSTANT (package.json
//                                `build.productName`), mirrored below because
//                                `renderer/social/constants.js` is W0-frozen
//                                and not on this unit's writable list.
// Nothing else on this section is data, and nothing here has a fallback value.

import { escapeHtml, getInitials } from '../../../lib.js';
import { pr } from '../../../adapters/_shared/format.js';
import { registerRouteActions } from '../../../core/events.js';
import { loadOrganizationVM } from '../../../adapters/organization-adapter.js';
import { neverConfiguredState } from '../../../components/absence.js';
import {
  row, panel, btn, txtf, SCOPE_TEAM,
} from '../row.js';

/**
 * THE PRODUCT NAME. A build constant, not a datum — it is the same string in
 * every tenant, every workspace and every install, so it is a static literal
 * (exempt from escaping by the surface's own escaping contract) rather than a
 * read. It mirrors `package.json` → `build.productName`.
 */
export const PRODUCT_NAME = 'Fanmetrics';

/**
 * The tenant accent presets. HEX literals, because the org accent field is a
 * plain hex string server-side (`validate.js`'s `HEX_COLOR_RE`) — deliberately
 * NOT theme.js's oklch machinery, which belongs to §3 Appearance and is
 * device-local. Same six the artifact draws, in its order, plus the leading
 * "not set" swatch which clears rather than sets.
 * SETTINGS-REFINED.html:497-505.
 */
export const ORG_ACCENT_PRESETS = Object.freeze([
  Object.freeze({ hex: '#4F7CFF', name: 'Indigo' }),
  Object.freeze({ hex: '#12B76A', name: 'Emerald' }),
  Object.freeze({ hex: '#F5A524', name: 'Amber' }),
  Object.freeze({ hex: '#E0459C', name: 'Magenta' }),
  Object.freeze({ hex: '#1FA9C6', name: 'Cyan' }),
  Object.freeze({ hex: '#6B7280', name: 'Slate' }),
]);

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * The avatar path SCHEME GATE. `avatarPath` crosses IPC, so it is a string this
 * renderer does not control, and it lands in an `src` attribute — the one place
 * where escaping alone is not enough, because `javascript:` survives escaping
 * intact. Only the two schemes the real channel can produce are let through
 * (`ORG.AVATAR_PICK` returns a `data:` URL; a legacy row may carry a `file:`
 * path or a bare relative path). Anything else draws the monogram, which is the
 * honest fallback rather than a broken image. Same gate S8-B3 established for
 * the roster's org avatar.
 */
function safeAvatarSrc(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) return null;
  if (/^data:image\//i.test(s)) return s;
  if (/^file:\/\//i.test(s)) return s;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) return s; // a relative path, no scheme
  return null;
}

/** `●` when a stored value exists, `◌` when the field was never configured. */
function stateOf(value) {
  return (typeof value === 'string' && value.trim() !== '') ? 'on' : 'unset';
}

/**
 * The tenant-identity strip. SETTINGS-REFINED.html:481-488.
 *
 * The monogram is a FALLBACK, not a stored asset, and the second line says
 * which of the two you are looking at. `on2` carries the role as the artifact
 * draws it ("tenant · you are admin") — and when the role is not on the record
 * it says exactly that instead of guessing a role.
 */
function orgStrip(org, role) {
  const name = (org && typeof org.name === 'string' && org.name.trim()) ? org.name.trim() : null;
  const src = safeAvatarSrc(org && org.avatarPath);
  const av = src
    ? `<img class="sn-avimg" src="${escapeHtml(src)}" alt="">`
    : escapeHtml(getInitials(name || 'Organization'));
  // 1.6: plain words (§5.1 org line), not "tenant · you are admin".
  const roleLine = role === 'admin'
    ? 'You’re the admin'
    : (role ? `Your role: ${role}` : 'Your role isn’t on record on this Mac');
  return '<div class="sn-orgstrip">'
    + `<div class="sn-av" aria-hidden="${src ? 'false' : 'true'}">${av}</div>`
    + '<div>'
    + `<div class="sn-on1">${pr(name || 'Organization')}</div>`
    + `<div class="sn-on2">${pr(roleLine)}</div>`
    + '</div>'
    + '</div>';
}

/**
 * The accent swatch rail. Built here rather than through a chassis primitive
 * because it is a colour picker, not a segment: each swatch carries its own
 * hex in `data-accent` and reuses the EXISTING, already-registered global
 * actions `org-set-accent` / `org-clear-accent` (screens/settings/
 * organization.js) — no second copy of the identitySet write.
 *
 * The leading `.sn-sw.sn-none` swatch is the artifact's own "not set" chip and
 * it CLEARS. It is drawn as pressed when nothing is stored, so "never
 * configured" is a visible state of the control and not merely the absence of a
 * highlight.
 */
function accentSwatches(current, disabled) {
  const cur = (typeof current === 'string' && HEX_RE.test(current)) ? current.toLowerCase() : null;
  const dis = disabled ? ' disabled' : '';
  const none = `<button class="sn-sw sn-none${cur ? '' : ' sn-on'}" type="button"`
    + ' data-action="org-clear-accent" title="Not set — no tenant accent"'
    + ` aria-label="No accent" aria-pressed="${cur ? 'false' : 'true'}"${dis}></button>`;
  const rest = ORG_ACCENT_PRESETS.map((p) => {
    const on = cur === p.hex.toLowerCase();
    return `<button class="sn-sw${on ? ' sn-on' : ''}" type="button"`
      + ' data-action="org-set-accent"'
      + ` data-accent="${escapeHtml(p.hex)}"`
      + ` style="background:${escapeHtml(p.hex)}"`
      + ` title="${escapeHtml(p.name)}" aria-label="${escapeHtml(p.name)} accent"`
      + ` aria-pressed="${on ? 'true' : 'false'}"${dis}></button>`;
  }).join('');
  return `<div class="sn-swatches" role="group" aria-label="Organization accent">${none}${rest}</div>`;
}

/**
 * THE FIVE ROWS. SETTINGS-REFINED.html:489-514, help and helpTip copy verbatim.
 *
 * `admin` gates the CONTROL slot only. A member sees the same five rows, the
 * same five glyphs and the same five help lines — with values instead of
 * controls. Hiding the rows would hide the facts too, which is a different and
 * worse claim than "you may not change this".
 */
function identityRows(org, role, admin) {
  const name = (org && typeof org.name === 'string') ? org.name : '';
  const accent = (org && typeof org.accent === 'string') ? org.accent : null;
  const avatar = safeAvatarSrc(org && org.avatarPath);

  const nameRow = row({
    id: 'org-name',
    state: stateOf(name),
    label: 'Organization name',
    ctl: admin
      ? txtf({
        action: 'sn-org-name',
        value: name,
        placeholder: 'Organization',
        ariaLabel: 'Organization name',
      })
      : null,
    val: admin ? null : (name || null),
    help: 'Org chip, switcher, report covers.',
    helpTip: 'Renders wherever ORG identity appears — the org chip, the switcher, exported report '
      + 'covers. It never replaces the product name.',
  });

  const avatarRow = row({
    id: 'org-avatar',
    state: avatar ? 'on' : 'unset',
    label: 'Organization avatar',
    ctl: admin
      ? btn({ action: 'org-avatar-pick', tone: 'ghost', label: avatar ? 'Replace image…' : 'Choose image…' })
      : null,
    val: admin ? null : (avatar ? 'stored' : null),
    help: avatar
      ? 'An image is stored for this organization.'
      : 'No image — the monogram is the fallback.',
    helpTip: 'The monogram above is a fallback, not a stored asset. Choosing one uses a local file '
      + 'picker: image extensions only, 3 MB cap, stored as a data: URL. Never a remote fetch.',
    prov: 'Chosen from a file on this Mac and stored with the organization',
  });

  const accentRow = row({
    id: 'org-accent',
    state: accent ? 'on' : 'unset',
    label: 'Organization accent',
    valHtml: accentSwatches(accent, !admin),
    help: accent ? 'Shared with everyone in the organization.' : 'Not set. When set, everyone in the organization sees it.',
    helpTip: 'Tenant branding is a plain hex field synced per-org — separate from your personal '
      + 'oklch accent in Appearance, which is device-local and never leaves this Mac.',
  });

  const productRow = row({
    id: 'org-product',
    state: 'na',
    label: 'Product name',
    val: PRODUCT_NAME,
    help: 'Fixed — org identity decorates the product, never replaces it.',
    helpTip: 'A second tenant added tomorrow renders its own name and avatar in exactly these three '
      + 'fields. The product name is not one of them.',
  });

  // THE ROLE ROW IS NOT DEFAULTED. `role` is `null` when the read model did not
  // name one, and the row then renders its typed-absent glyph and no value —
  // never `admin`, which would be a permission claim invented by a renderer.
  const roleRow = row({
    id: 'org-role',
    state: role ? 'on' : 'unset',
    label: 'Your role in this organization',
    val: role,
    help: role
      ? 'Your team’s cloud account checks this role; this Mac only shows it.'
      : 'Not on the record for this device — the controls above are drawn read-only.',
    helpTip: 'The role gate you see on this screen only hides controls. The real boundary is '
      + 'server-side on every mutating channel, so a client tricked into posting the action still '
      + 'gets an error back.',
    prov: 'Only an owner or admin of this organization can change it',
  });

  return nameRow + avatarRow + accentRow + productRow + roleRow;
}

/**
 * render(vm, ctx) — the section body.
 *
 * `vm` is the chassis spine (`adapters/settings-adapter.js`); `ctx.organization`
 * is what this section's own `load()` fetched. `undefined` and `null` are
 * DIFFERENT here and both are honest: `undefined` means the fetch has not run
 * on this pass, `null` is the read model's documented pre-mesh branch ("no
 * organization exists on this device yet"). Neither fabricates an org.
 */
/**
 * The organization panel (Team page): name, avatar and accent — editable by
 * an admin. 1.6 (2026-09-25 optimize-16 w1a): the Organization page (old id
 * `organization`, an alias of `team` now) is retired as a page; this is its
 * one panel, and it declares no badge (an unset avatar is not a fault).
 */
export function renderOrganizationPanel(vm, ctx) {
  const c = ctx || {};
  const role = (vm && typeof vm.role === 'string' && vm.role) ? vm.role : null;
  const admin = role === 'admin';
  const org = c.organization === undefined ? undefined : c.organization;
  const base = {
    id: 'org-identity',
    title: 'Organization',
    sub: 'What is your organization called, and how does it look to the team?',
    scope: SCOPE_TEAM,
  };

  if (!org) {
    return panel({
      ...base,
      body: neverConfiguredState({
        statement: 'No organization exists on this Mac yet.',
        explanation: 'One is created when this Mac joins or starts a team.',
        stampIso: null,
      }),
    });
  }

  const notice = c.orgNotice && c.orgNotice.text
    ? String(c.orgNotice.text)
    : null;

  return panel({
    ...base,
    body: orgStrip(org, role) + identityRows(org, role, admin && !c.orgBusy),
    foot: notice || (admin
      ? null
      : 'Only an organization admin can edit the name, avatar, or accent.'),
  });
}

/** Historical name (the organization suites address it here). */
export function renderOrganizationSection(vm, ctx) {
  return renderOrganizationPanel(vm, ctx);
}

/**
 * load(state) — THE DATA DOOR. Always re-fetch on section entry, never
 * "only if null": an admin who edited the identity, navigated away and came
 * back must see the saved value rather than a cached copy of the old one.
 */
export async function loadOrganizationSection(state) {
  state.organization = await loadOrganizationVM();
}

/**
 * The one control this section adds to the tree, and the reason it is new
 * rather than reused.
 *
 * The live five-section body reaches org identity through an EDIT-MODE form
 * (`org-edit-start` → `org-name-input` → `org-save`). The artifact draws no
 * edit mode: it draws a text field that is simply the field. So this is a
 * commit-on-`change` control — `input` stores nothing and re-renders nothing
 * (a re-render on every keystroke destroys the field under the caret), `change`
 * writes. `org-avatar-pick`, `org-set-accent` and `org-clear-accent` are the
 * EXISTING global handlers, unmodified and uncopied.
 *
 * ROUTE-SCOPED (`registerRouteActions('settings', …)`) rather than global,
 * following the ratified rule for a verb whose dataset contract belongs to one
 * screen.
 */
export const organizationSectionActions = {
  'sn-org-name': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const raw = (target && typeof target.value === 'string') ? target.value : '';
    const trimmed = raw.trim();
    const current = (ctx.organization && typeof ctx.organization.name === 'string')
      ? ctx.organization.name : '';
    if (trimmed === current.trim()) return;
    if (!trimmed) {
      ctx.orgNotice = { kind: 'error', text: 'Organization name is required.' };
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    if (trimmed.length > 200) {
      ctx.orgNotice = { kind: 'error', text: 'Name must be 200 characters or fewer.' };
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
    if (!api || !api.v2 || !api.v2.org || typeof api.v2.org.identitySet !== 'function') {
      ctx.orgNotice = { kind: 'error', text: 'Organization identity API is not available in this build.' };
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    ctx.orgBusy = true;
    if (typeof ctx._render === 'function') ctx._render();
    try {
      const res = await api.v2.org.identitySet({ name: trimmed });
      if (res && res.error) throw new Error(res.error);
      ctx.organization = (res && res.org) ? res.org : { ...ctx.organization, name: trimmed };
      ctx.orgNotice = { kind: 'success', text: 'Organization name saved.' };
    } catch (err) {
      ctx.orgNotice = { kind: 'error', text: (err && err.message) || 'Could not save the organization name.' };
    } finally {
      ctx.orgBusy = false;
    }
    if (typeof ctx._render === 'function') ctx._render();
  },
};

registerRouteActions('settings', organizationSectionActions);
