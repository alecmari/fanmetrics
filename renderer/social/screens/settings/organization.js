// screens/settings/organization.js — Settings · Organization (S8 D2,
// docs/v5-redesign/S8-ADMIN-DECISIONS.md; DESIGN-SPEC §4.8).
//
// Org identity (name/avatar/accent) is a TENANT concern, never the product
// brand (DESIGN-SPEC §0 law #8, CLAUDE.md) — this section is the ONE place
// (plus the workspace-header/org-switcher slots owned elsewhere) that renders
// it. Org name is user-controlled data end to end: it MUST be escaped at
// every render site in this file (the "You" identity strip below, the admin
// edit-form prefill, and the read-only display) — never trust a prior escape.
//
// D2: Admin-gated edit controls; members see READ-ONLY identity. Avatar via
// the DISCOGRAPHY.UPLOAD_ARTWORK precedent (dialog + image-extension filter +
// 3MB cap + data: URL — NOT the MEDIA remote-fetch proxy; see
// electron/ipc-handlers.js's ORG.AVATAR_PICK handler). Accent routes through
// the org's OWN hex-color field (window.api.v2.org — NOT theme.js's oklch
// accent slot: org accent is tenant branding data, persisted server-side per-org,
// distinct from the local user's personal oklch theme preference in
// Settings → Appearance). Role gating is ADVISORY here (UX only) — the real
// enforcement boundary is server-side _requireAdminOrForbidden on every
// mutating IPC handler (org:identity:set / org:avatar:pick); a member whose
// client is tricked into POSTing this action still gets `{ error }` back.
//
// {org: null} PRE-MESH STATE (org-identity-read-model.js's documented "no
// organization exists on this device yet" branch — see that file's header):
// rendered as an honest, designed empty state, never a blank/broken form. An
// admin in this state still gets no edit form (there is nothing to edit yet —
// org rows are only created by the pairing flow's _insertOrgRows), just the
// explanatory copy pointing at Data → Devices.
import { icon } from '../../icons.js';
import { escapeHtml, getInitials } from '../../lib.js';
import { section, guidedEmpty } from '../../components/section-grammar.js';

// A small fixed swatch row for the org accent — distinct from the personal
// theme's 7-preset THEME_PRESETS (theme.js): these are hex literals (the org
// accent field is a plain hex string per validate.js's HEX_COLOR_RE), not
// oklch preset ids. Presets chosen to span a similar hue range as the
// personal theme presets for visual family resemblance, without importing
// theme.js's oklch machinery into a hex-typed field.
const ORG_ACCENT_PRESETS = [
  { hex: '#4F7CFF', name: 'Indigo' },
  { hex: '#12B76A', name: 'Emerald' },
  { hex: '#F5A524', name: 'Amber' },
  { hex: '#E0459C', name: 'Magenta' },
  { hex: '#1FA9C6', name: 'Cyan' },
  { hex: '#6B7280', name: 'Slate' },
];

function isAdmin(state) {
  // Advisory local-role signal (D1, workspace-adapter.js's role passthrough).
  // Absent/unknown role defaults to NOT admin — the safer default for a UI
  // gate whose actual enforcement lives server-side anyway (never fail open
  // on a cosmetic gate either).
  const role = state && state.workspace && state.workspace.role;
  return role === 'admin';
}

// ── Read-only identity strip (both roles see this) ──────────────────────────
function identityStrip(org) {
  const initials = getInitials(org.name || 'Organization');
  const avatar = org.avatarPath
    ? `<img class="org-avatar-img" src="${escapeHtml(org.avatarPath)}" alt="${escapeHtml(org.name || 'Organization')} avatar" />`
    : `<span class="org-avatar-fallback">${escapeHtml(initials)}</span>`;
  const accentDot = org.accent
    ? `<span class="org-accent-dot" style="background:${escapeHtml(org.accent)}" title="Organization accent"></span>`
    : '';
  return `
    <div class="org-identity-row">
      <span class="org-avatar">${avatar}</span>
      <div class="org-identity-info">
        <div class="org-identity-name">${escapeHtml(org.name || 'Organization')}${accentDot}</div>
        <div class="muted sm">Organization</div>
      </div>
    </div>`;
}

// ── Admin edit form ──────────────────────────────────────────────────────────
//
// UNIT 8R (item D, the ratified "disclosure-not-captions" law): the avatar
// field's accepted-format / 3 MB constraint used to render as a caption
// paragraph in the retired card-subtitle class, hanging under the section
// title rather than next to the control it describes. It is genuine
// FIELD HELP (ORG.AVATAR_PICK enforces both the extension filter and the 3 MB
// cap server-side), so it is RELOCATED into the upload control's own row and
// bound to the button with aria-describedby — never deleted, never a caption.
function editForm(state, org) {
  const editing = !!state.orgEditing;
  const draftName = (editing && typeof state.orgEditing === 'object' && typeof state.orgEditing.name === 'string')
    ? state.orgEditing.name
    : (org.name || '');
  const error = state.orgEditError || null;
  const busy = !!state.orgBusy;

  if (!editing) {
    return `<div class="row-flex gap10 org-edit-trigger">
      <button class="btn sm" data-action="org-edit-start">${icon('pencil', { size: 13 })} Edit organization…</button>
    </div>`;
  }

  return `<div class="ws-field org-edit-form">
      <label for="org-name-input">Organization name</label>
      <div class="row-flex gap10">
        <input id="org-name-input" class="ws-rename-input" type="text" maxlength="200"
          data-action="org-name-input"
          value="${escapeHtml(draftName)}"
          autocomplete="off" ${busy ? 'disabled' : ''} />
        <button class="btn primary sm" data-action="org-save" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Save'}</button>
        <button class="btn sm" data-action="org-edit-cancel" ${busy ? 'disabled' : ''}>Cancel</button>
      </div>
      ${error ? `<div class="sm set-foot set-error-text">${escapeHtml(error)}</div>` : ''}
    </div>
    <div class="ws-field">
      <label>Avatar</label>
      <div class="row-flex gap10">
        <span class="org-avatar org-avatar-md">${org.avatarPath
          ? `<img class="org-avatar-img" src="${escapeHtml(org.avatarPath)}" alt="Organization avatar preview" />`
          : `<span class="org-avatar-fallback">${escapeHtml(getInitials(org.name || 'Organization'))}</span>`}</span>
        <button class="btn sm" data-action="org-avatar-pick" aria-describedby="org-avatar-help" ${busy ? 'disabled' : ''}>${icon('upload', { size: 13 })} ${org.avatarPath ? 'Replace avatar' : 'Upload avatar'}</button>
        <span class="muted sm" id="org-avatar-help">PNG, JPG, WEBP, or GIF · up to 3&nbsp;MB</span>
      </div>
    </div>
    <div class="ws-field">
      <label>Accent color</label>
      <div class="org-accent-grid">
        ${ORG_ACCENT_PRESETS.map((p) => `
          <button class="org-accent-swatch-btn ${org.accent === p.hex ? 'on' : ''}" data-action="org-set-accent" data-accent="${escapeHtml(p.hex)}" title="${escapeHtml(p.name)}" aria-label="${escapeHtml(p.name)} accent" ${busy ? 'disabled' : ''}>
            <span class="org-accent-swatch" style="background:${escapeHtml(p.hex)}"></span>
          </button>`).join('')}
        ${org.accent ? `<button class="btn-accent-text sm" data-action="org-clear-accent" ${busy ? 'disabled' : ''}>Clear</button>` : ''}
      </div>
    </div>`;
}

// _ctx unused: the render(state, ctx) signature is the fixed SECTIONS-map
// contract every section render fn shares (screens/settings/index.js) — this
// section reads only state (ctx===state today; see the D-06 note in
// workspace.js for why other sections read ctx-first instead), so the 2nd
// param is prefixed to satisfy the no-unused-vars convention without
// diverging from the shared call signature.
export function renderSettingsOrganization(state, _ctx = {}) {
  const org = state.organization !== undefined ? state.organization : null;
  const admin = isAdmin(state);

  // Honest {org: null} state (org-identity-read-model.js) — no fabricated org,
  // no dead edit form. The copy points at the ONLY path that produces an org
  // identity today: cloud sign-in on Settings › Account. It previously
  // instructed the owner to pair a second device from Data → Devices, which
  // named an excised pairing system and a route that no longer creates one.
  if (org === null) {
    return section({
      id: 'set-org',
      title: 'Organization',
      body: guidedEmpty({
        iconName: 'users',
        title: 'No organization yet',
        body: 'This Mac has no organization identity yet. Sign in to the cloud on the Account tab, then create or join an organization there — its name and avatar appear here once it exists.',
      }),
    });
  }

  const notice = state.orgNotice
    ? `<div class="sm set-foot ${state.orgNotice.kind === 'error' ? 'set-error-text' : ''}">${escapeHtml(state.orgNotice.text)}</div>`
    : '';

  return section({
    id: 'set-org',
    title: 'Organization',
    body: `
      ${identityStrip(org)}
      ${admin ? editForm(state, org) : '<p class="muted sm set-foot">Only an organization admin can edit the name, avatar, or accent.</p>'}
      ${notice}`,
  });
}

export const organizationActions = {
  'org-edit-start': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!ctx.organization) return;
    ctx.orgEditing = { name: ctx.organization.name || '' };
    ctx.orgEditError = null;
    if (typeof ctx._render === 'function') ctx._render();
  },

  'org-edit-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.orgEditing = false;
    ctx.orgEditError = null;
    if (typeof ctx._render === 'function') ctx._render();
  },

  'org-name-input': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    if (!ctx.orgEditing) return;
    const value = target && typeof target.value === 'string' ? target.value : '';
    ctx.orgEditing = { ...ctx.orgEditing, name: value };
  },

  'org-save': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const raw = (ctx.orgEditing && typeof ctx.orgEditing === 'object' && typeof ctx.orgEditing.name === 'string')
      ? ctx.orgEditing.name
      : '';
    const trimmed = raw.trim();
    if (!trimmed) {
      ctx.orgEditError = 'Organization name is required.';
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    if (trimmed.length > 200) {
      ctx.orgEditError = 'Name must be 200 characters or fewer.';
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    if (!window.api || !window.api.v2 || !window.api.v2.org || typeof window.api.v2.org.identitySet !== 'function') {
      ctx.orgEditError = 'Organization identity API is not available in this build.';
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    ctx.orgBusy = true;
    if (typeof ctx._render === 'function') ctx._render();
    try {
      const res = await window.api.v2.org.identitySet({ name: trimmed });
      if (res && res.error) throw new Error(res.error);
      ctx.organization = (res && res.org) ? res.org : ctx.organization;
      ctx.orgEditing = false;
      ctx.orgEditError = null;
      ctx.orgNotice = { kind: 'success', text: 'Organization name saved.' };
    } catch (err) {
      ctx.orgEditError = (err && err.message) || 'Could not save the organization name.';
    } finally {
      ctx.orgBusy = false;
    }
    if (typeof ctx._render === 'function') ctx._render();
  },

  'org-avatar-pick': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!window.api || !window.api.v2 || !window.api.v2.org || typeof window.api.v2.org.avatarPick !== 'function') {
      ctx.orgNotice = { kind: 'error', text: 'Organization avatar API is not available in this build.' };
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    ctx.orgBusy = true;
    if (typeof ctx._render === 'function') ctx._render();
    try {
      const res = await window.api.v2.org.avatarPick();
      if (res && res.canceled) {
        // Silent no-op — mirrors the release-cover-upload precedent exactly.
      } else if (res && res.ok && res.avatarPath) {
        ctx.organization = { ...ctx.organization, avatarPath: res.avatarPath };
        ctx.orgNotice = { kind: 'success', text: 'Avatar updated.' };
      } else if (res && res.error) {
        ctx.orgNotice = { kind: 'error', text: res.error };
      }
    } catch (err) {
      ctx.orgNotice = { kind: 'error', text: `Could not upload avatar: ${(err && err.message) || err}` };
    } finally {
      ctx.orgBusy = false;
    }
    if (typeof ctx._render === 'function') ctx._render();
  },

  'org-set-accent': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const hex = target && target.dataset ? target.dataset.accent : null;
    if (!hex || !/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(hex)) return;
    await _saveAccent(ctx, hex);
  },

  'org-clear-accent': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _saveAccent(ctx, null);
  },
};

async function _saveAccent(ctx, hex) {
  if (!window.api || !window.api.v2 || !window.api.v2.org || typeof window.api.v2.org.identitySet !== 'function') {
    ctx.orgNotice = { kind: 'error', text: 'Organization identity API is not available in this build.' };
    if (typeof ctx._render === 'function') ctx._render();
    return;
  }
  ctx.orgBusy = true;
  if (typeof ctx._render === 'function') ctx._render();
  try {
    const res = await window.api.v2.org.identitySet({ accent: hex });
    if (res && res.error) throw new Error(res.error);
    ctx.organization = (res && res.org) ? res.org : { ...ctx.organization, accent: hex };
    ctx.orgNotice = { kind: 'success', text: hex ? 'Accent updated.' : 'Accent cleared.' };
  } catch (err) {
    ctx.orgNotice = { kind: 'error', text: (err && err.message) || 'Could not update the accent.' };
  } finally {
    ctx.orgBusy = false;
  }
  if (typeof ctx._render === 'function') ctx._render();
}
