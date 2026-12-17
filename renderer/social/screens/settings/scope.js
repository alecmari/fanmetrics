// screens/settings/scope.js — who a Settings row is for.
//
// Owner ruling 2026-09-01 (collection architecture): owner, admin and manager
// are WRITERS (they see and run collection controls); artist, viewer and
// signed-out teammates are READERS, and writer-only controls are REMOVED for
// them, not disabled (DESIGN-1.6 §5 "writerOnly controls are removed for
// readers").
//
// Settings reads the role it already has: the cloud membership role when this
// Mac is signed in (identity:memberships, threaded as ctx.cloudMemberships),
// otherwise the workspace's local advisory role (the chassis spine's `role`,
// 'admin' | 'member'). A role that has not loaded is not a role that said no:
// with nothing on record this Mac is treated as the owner's own (a solo
// install is signed out and admin by construction).
//
// TODO(1.1a/1.9): the app-wide `collectionRole(ctx)` helper the audit asks for
// belongs in adapters/; when it lands this file should delegate to it.

const WRITER_ROLES = Object.freeze(['owner', 'admin', 'manager']);

export function isWriterMac(vm, ctx) {
  const c = ctx || {};
  const memberships = Array.isArray(c.cloudMemberships) ? c.cloudMemberships : null;
  const cloudRoles = memberships
    ? memberships.map((m) => (m && typeof m.role === 'string' ? m.role.toLowerCase() : null)).filter(Boolean)
    : [];
  if (cloudRoles.length) return cloudRoles.some((r) => WRITER_ROLES.includes(r));
  const local = vm && typeof vm.role === 'string' ? vm.role.toLowerCase() : null;
  if (local === 'member') return false;
  return true;
}
