// adapters/organization-adapter.js — thin wrapper over window.api.v2.org.*
// (S8 D2, docs/v5-redesign/S8-ADMIN-DECISIONS.md; DESIGN-SPEC §4.8).
//
// Backs Settings → Organization (screens/settings/organization.js). GET is
// open to any role; SET/avatarPick are admin-gated server-side
// (_requireAdminOrForbidden) — this adapter never re-implements that gate,
// it only shapes the read model's response for the view.
//
// Read model returns: { ok: true, org: { id, name, avatarPath, accent } | null }
// The {org: null} branch is the HONEST "no organization exists on this
// device yet" pre-mesh state (org-identity-read-model.js's documented
// resolution order) — never fabricated, passed straight through as null.
import { escapeHtml } from '../lib.js';

// View-model shape: { id, name, avatarPath, accent } | null. `name` is left
// as the raw string here (views escape at render time via escapeHtml, per
// house convention — adapters shape data, views are the escaping boundary)
// except this adapter also exports a defensively-trimmed variant for any
// non-rendering caller (e.g. a future page-title use) that might otherwise
// forget to escape; escapeHtml is imported here ONLY for that safety net,
// not applied to the VM's own `name` field.
export async function loadOrganizationVM() {
  const api = globalThis.window?.api;
  if (!api?.v2?.org?.identityGet) return null;
  try {
    const res = await api.v2.org.identityGet();
    if (!res || res.error) return null;
    if (!res.org) return null;
    return {
      id: res.org.id || null,
      name: typeof res.org.name === 'string' ? res.org.name : '',
      avatarPath: res.org.avatarPath || null,
      accent: res.org.accent || null,
    };
  } catch (_error) {
    return null;
  }
}

// Safety-net helper for any future non-view consumer that needs a
// pre-escaped display name (e.g. a native OS notification body) — views
// themselves must still call escapeHtml() at their own render site per
// house convention; this does not replace that.
export function escapedOrgName(org) {
  return escapeHtml((org && org.name) || 'Organization');
}
