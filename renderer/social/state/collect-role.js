// state/collect-role.js — who runs collection on this Mac (DESIGN-1.6 §5,
// §1.7 "Reader access"; owner decision 4, 2026-09-25 optimize-16 w1d).
//
// ONE derivation, app-wide: `collectRole` is 'writer' or 'reader'.
//   · writer — owner, admin or manager: sees and runs collection controls
//     (Connections, capture buttons, create buttons);
//   · reader — artist, viewer or member: those controls are REMOVED, not
//     disabled, with a one-line explanation where they would have been.
//
// It reads the role data the app already has, in this order:
//   1. the cloud membership roles (identity:memberships) when this Mac is
//      signed in and the read answered;
//   2. when signed in but the read did NOT answer (offline), the LAST
//      CONFIRMED role — being offline must never strip capture from a
//      writer's Mac (decision 4), nor hand controls to a reader;
//   3. otherwise the workspace's local advisory role ('member' → reader);
//   4. with nothing on record, a writer: a solo install is signed out and the
//      owner's own by construction (screens/settings/scope.js said the same).
//
// Pure except for the two tiny storage helpers at the bottom. No IPC here.

export const WRITER_ROLES = Object.freeze(['owner', 'admin', 'manager']);
export const COLLECT_ROLE_KEY = 'sa_collect_role';

function _norm(role) {
  return typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : null;
}

// The stored answer: { role, account, orgId } (a bare 'writer'/'reader' string
// from before fix16 reads as { role, account: null, orgId: null }).
function _lastConfirmedOf(v) {
  if (v === 'writer' || v === 'reader') return { role: v, account: null, orgId: null };
  if (v && typeof v === 'object' && (v.role === 'writer' || v.role === 'reader')) {
    return { role: v.role, account: typeof v.account === 'string' ? v.account : null, orgId: typeof v.orgId === 'string' ? v.orgId : null };
  }
  return null;
}

function _writerAcrossOrgs(memberships, perOrg) {
  const byOrg = new Map();
  for (const m of memberships) {
    const r = _norm(m && m.role);
    if (!r) continue;
    const k = m && typeof m.orgId === 'string' ? m.orgId : '';
    byOrg.set(k, (byOrg.get(k) || false) || WRITER_ROLES.includes(r));
  }
  const verdicts = [...byOrg.values()];
  return perOrg && byOrg.size > 1 ? verdicts.every(Boolean) : verdicts.some(Boolean);
}

/**
 * deriveCollectRole({ signedIn, memberships, workspaceRole, lastConfirmed, orgId, account })
 *   memberships   — an array (the read answered), or null/undefined (no read,
 *                   or it failed).
 *   workspaceRole — 'admin' | 'member' | null (the workspace read model).
 *   lastConfirmed — 'writer' | 'reader' | { role, account, orgId } | null (from storage).
 *   orgId         — the org this Mac is established in (identity:describe), or null.
 *   account       — the signed-in account (uid or email), or null.
 *   boot          — true only for app.js seedRoleForBoot (no IPC yet, never saved).
 * → { role: 'writer'|'reader', source: 'cloud'|'last-confirmed'|'local'|'default', confirmed: boolean, forget?: true }
 *
 * `confirmed` is true only when a live read decided the role; the caller
 * persists only confirmed answers, so an offline fallback can never overwrite
 * the last real one.
 *
 * fix16 sync-role (roles-welcome-r1-5):
 *   · with an orgId, only the membership in THAT org decides (a test org where
 *     the boss is owner never makes the team's reader Mac a writer);
 *   · a signed-in read that answered with no membership (in this org) is a
 *     reader — never the default writer, and never a local writer role
 *     (FU-BOOT rev2: an empty org_members reads as admin on any new Mac);
 *   · signed in with no orgId and no membership answer is a reader, and a
 *     writer answer is saved and trusted only with its orgId (FU-BOOT rev2);
 *   · a remembered answer for another account or org is ignored;
 *   · signed out, the remembered answer is not used and is forgotten.
 */
export function deriveCollectRole({ signedIn = false, memberships = null, workspaceRole = null, lastConfirmed = null, orgId = null, account = null, boot = false } = {}) {
  const local = _norm(workspaceRole);
  const localRole = (local === 'member' || local === 'viewer' || local === 'artist') ? 'reader'
    : (local && WRITER_ROLES.includes(local) ? 'writer' : null);
  let last = _lastConfirmedOf(lastConfirmed);
  let foreign = false;
  if (last && account && last.account && last.account !== account) { last = null; foreign = true; }
  if (last && orgId && last.orgId && last.orgId !== orgId) { last = null; foreign = true; }
  // FU-BOOT (roles-welcome-r1-5): signed in, but the caller cannot name the
  // account. A writer answer saved for a named account cannot be checked
  // against whoever is signed in now, so it is not trusted (fail safe); a
  // remembered reader answer still is.
  if (last && signedIn && !account && last.account && last.role === 'writer') { last = null; foreign = true; }
  // FU-BOOT rev1 (critic C3): signed in, no membership answer, and no
  // account to check anything against (identity:describe failed). Nothing
  // here can say this Mac is a writer: not the local workspace role (it names
  // the DB's owner, not who is signed in), not an unbound remembered 'writer'
  // and not the solo default. Only a remembered reader answer is kept. The
  // boot seed (boot: true) is exempt: it is never saved and the live read
  // replaces it before or just after first paint.
  if (signedIn && !account && !Array.isArray(memberships) && !boot) {
    if (last && last.role === 'reader') return { role: 'reader', source: 'last-confirmed', confirmed: false };
    return { role: 'reader', source: 'default', confirmed: false };
  }
  // FU-BOOT rev2 (critic N2): a remembered writer answer must name the org it
  // was given in. One saved with no org can't be checked against this Mac's
  // org, so it is not used (a remembered reader answer still is: fail safe).
  if (signedIn && !boot && last && last.role === 'writer' && !last.orgId) { last = null; foreign = true; }
  // FU-BOOT rev2 (critic N2): signed in, not yet in an org (mid-Welcome), and
  // no membership answer. Nothing can name this Mac a writer: not the local
  // workspace role (an empty org_members reads as admin on every new reader
  // Mac) and not a remembered writer (it can't be tied to an org). Reader
  // until the membership read answers.
  if (signedIn && !orgId && !Array.isArray(memberships) && !boot) {
    if (last && last.role === 'reader') return { role: 'reader', source: 'last-confirmed', confirmed: false };
    return { role: 'reader', source: 'default', confirmed: false };
  }
  if (Array.isArray(memberships)) {
    const mine = orgId ? memberships.filter((m) => m && m.orgId === orgId) : memberships;
    const roles = mine.map((m) => _norm(m && m.role)).filter(Boolean);
    if (roles.length) {
      // fix16 mop-up (roles-welcome-r1-5): with the org known, any writer
      // membership in it decides. Without it, memberships in SEVERAL orgs
      // cannot say which one this Mac belongs to, so it fails closed: a writer
      // only when every one of those orgs makes this account a writer (a
      // viewer of the team who owns a test org stays a reader).
      // FU-BOOT: without the org, a membership row that names no org can't be
      // told apart from another org's, so every role must be a writer role.
      const writer = orgId ? _writerAcrossOrgs(mine, false)
        : (roles.length === mine.length && roles.every((r) => WRITER_ROLES.includes(r)) && _writerAcrossOrgs(mine, true));
      return { role: writer ? 'writer' : 'reader', source: 'cloud', confirmed: true };
    }
    // FU-BOOT rev2 (critic N2): the read answered with no membership (in
    // this org). A local writer role here says only that org_members is
    // empty, which is true of every reader Mac before its first org edition,
    // so it never makes a writer. A local reader role is kept (it is real).
    if (signedIn) return { role: 'reader', source: localRole === 'reader' ? 'local' : 'cloud', confirmed: true };
  }
  if (signedIn && !Array.isArray(memberships) && last) {
    return { role: last.role, source: 'last-confirmed', confirmed: false };
  }
  // fix16 mop-up C6: signed in, the membership read failed, and the remembered
  // answer is another account's or org's. This Mac's local workspace role says
  // who the owner of the DB is, not who just signed in, so it cannot decide
  // either (and a confirmed answer would be saved under the new account).
  if (signedIn && foreign && !Array.isArray(memberships)) return { role: 'reader', source: 'default', confirmed: false };
  const forget = (!signedIn && _lastConfirmedOf(lastConfirmed)) ? { forget: true } : {};
  // FU-BOOT rev2 (critic N2): signed in with no membership answer, the local
  // role is an offline fallback, not a live answer: it is never confirmed, so
  // it is never saved and never trusted later under another org.
  if (localRole) return { role: localRole, source: 'local', confirmed: !signedIn, ...forget };
  if (signedIn && last) {
    return { role: last.role, source: 'last-confirmed', confirmed: false };
  }
  // fix16 mop-up (roles-welcome-r1-5): signed in, no answer, and the only
  // remembered role belongs to another account or org: someone else used this
  // Mac. Their writer answer is not ours, and neither is the solo default.
  if (signedIn && foreign) return { role: 'reader', source: 'default', confirmed: false };
  return { role: 'writer', source: 'default', confirmed: false, ...forget };
}

/** The one reader-facing explanation, said once where the controls would be. */
export const READER_EXPLANATION = 'Captures run on a writer’s Mac.';

// ── writerOnly plumbing (DESIGN-1.6 §5: "writerOnly controls are removed for
// readers, not disabled") ─────────────────────────────────────────────────
// Three layers, one rule:
//   1. RENDER — a screen wraps a writer-only control in writerOnly(ctx, html)
//      so a reader's markup never contains it;
//   2. MARK — a control that cannot be wrapped carries `data-writer-only`;
//      html[data-collect-role="reader"] hides it (02-shell-topbar.css);
//   3. REFUSE — app.js's dispatcher never runs a writer-only action for a
//      reader (a stale node, a synthetic click, a palette entry).
//
// The list is the collection-and-creation controls a reader must not see or
// run (2026-09-25 optimize-16 w1d fix round: the first cut listed only the two
// artist-window openers). Grouped by what they do:
//   · capture / collection — anything that starts or reaches a capture;
//   · import — anything that writes captured files or a workspace into the DB;
//   · create / edit artists — the artist window and its account controls.
// Deliberately NOT here: read-only toggles that merely expand captured stats
// (e.g. pitchdesk-capture-toggle opens the Pitch Desk's captured totals), and
// editorial writes every member makes (notes, tasks, goals). Post groups,
// release links and covers travel in the edition: see OWNER_DATA_WRITE_ACTIONS.
// 02-shell-topbar.css hides exactly this set for readers (layer 2), pinned
// equal by tests/opt-w1d-u11-role.test.js.
export const WRITER_ONLY_ACTIONS = Object.freeze([
  // capture / collection
  'capture',
  'connections-open-capture',
  'connections-connect',
  'content-post-refresh',
  'artist-session-login',
  'artist-drawer-toggle-auto-scrape',
  // import
  'open-import',
  'settings-import-workspace',
  // create / edit artists
  'open-add-artist',
  'open-edit-artist',
  'artist-drawer-add-compound',
  'artist-drawer-submit',
  'wsadd',
]);

// ── When the role is re-read (2026-09-25 optimize-16 w1d integration) ──────
// Boot reads the role once (bounded). It is read again after anything that can
// change WHO this Mac is: a workspace refresh (app.js refreshWorkspace), and
// these delegated actions once they settle — cloud sign-in / sign-out,
// redeeming an invite (joining a team), choosing or creating the org, the
// identity refresh, and the writer designation. Each exists as a registered
// action in screens/settings/account.js (the older team-relay sign-in / join
// approval actions went with the retired Data screen).
// (tests/opt-w1d-integrate-role.test.js pins that every name is live).
// fix16 sync-role (roles-welcome-r1-4): the Welcome's own sign-in, invite,
// org choice and exits re-read the role too, so a Mac that joined as a reader
// never keeps the writer default until some later refresh.
export const ROLE_REFRESH_ACTIONS = Object.freeze([
  'welcome-signin-submit',
  'welcome-invite-redeem',
  'welcome-use-org',
  'welcome-finish',
  'welcome-skip',
  'identity-signin-submit',
  'identity-signout',
  'identity-invite-redeem',
  'identity-org-choose',
  'identity-bootstrap',
  'identity-bootstrap-new',
  'identity-refresh',
  'identity-writer-toggle',
]);

/** True when this delegated action can change who this Mac is. */
export function refreshesRole(action) {
  return typeof action === 'string' && ROLE_REFRESH_ACTIONS.includes(action);
}

/** The role a ctx (or a bare role string) names; anything unknown is a writer. */
export function roleOf(ctxOrRole) {
  const r = typeof ctxOrRole === 'string' ? ctxOrRole : (ctxOrRole && ctxOrRole.collectRole);
  return r === 'reader' ? 'reader' : 'writer';
}

/** `html` for a writer, '' for a reader — removed, never disabled. */
export function writerOnly(ctxOrRole, html) {
  return roleOf(ctxOrRole) === 'reader' ? '' : String(html == null ? '' : html);
}

// ── Owner-data writes (PLAN-SYNC-1.7 §9 / U9, 2026-09-30) ──────────────────
// With published editions the boss's Mac is a READ-ONLY copy of the owner's
// data: every travelling table is overwritten by the next edition, so an edit
// made on a reader Mac would silently vanish. These controls are therefore
// REMOVED for a reader (same three layers as WRITER_ONLY_ACTIONS: render via
// ownerDataOnly(ctx, html), CSS hide in 02-shell-topbar.css, dispatcher refusal
// via isRefusedForReader). A reader KEEPS his own local things: pins, Today
// layout, saved answers, notifications seen, Journal / goals / tasks, reports,
// Present and export — none of those are listed here.
export const OWNER_DATA_WRITE_ACTIONS = Object.freeze([
  // releases + covers
  'release-delete',
  'rw-edit',
  'rw-save',
  'rw-clear',
  'rw-convert',
  'upload-release-cover',
  'release-cover-reject',
  'release-cover-apply-suggested',
  'release-cover-find-now',
  // pitches
  'playlisting-log-pitch',
  'playlisting-log-pitch-submit',
  'pitch-status-update',
  'pitch-row-delete',
  'pitch-row-reassign',
  'pitch-rows-reassign',
  // 1.6 B5 correct a number (About card)
  'pp-correct-open',
  'pp-correct-save',
  'pp-correct-cancel',
  'pp-correct-undo',
  // 1.6 B5 merge duplicate artists / move an account (artist window)
  'ah-move-artist',
  'ah-merge-artist',
  'ah-tool-undo',
  'ah-keep-apply', // the merge sheet's "Merge artists" (keep the target's readings)
  // imports (CSV / capture / workspace)
  'import',
  'import-pick',
  'import-commit-all',
  'import-commit-file',
  // corrections / hidden spans / account + artist edits (artist window)
  'ah-hide-span',
  'ah-show-span',
  'ah-delete-history',
  'ah-edit-handle',
  'ah-remove-typed',
  'ah-stop-tracking',
  'ah-keep-tracking',
  'ah-move-persona',
  'ah-persona-rename',
  'ah-persona-new',
  'ah-persona-save',
  'ah-add-open',
  'artist-drawer-remove',
  'artist-drawer-remove-confirm',
  'artist-drawer-remove-platform',
  'persona-create-open',
  'persona-create-save',
  'persona-rename-open',
  'persona-rename-save',
  'persona-delete',
  'persona-account-remove',
  'persona-assign-platform',
  'persona-merge',
  'persona-assign-unassigned',
  // fix16 w-ui (roles-welcome-r1-2): post grouping and post→release links
  // travel in the edition (post_group_overrides, post_release_links), so a
  // reader's regroup or link would be replaced by the next update. Main
  // refuses POST_GROUPS and ATTRIBUTION writes on a reader as well.
  'content-merge',
  'content-notsame',
  'content-split',
  'content-ungroup',
  // 1.9 D Content Task 9 (C10 ride): select posts, group or ungroup them
  // from the selection bar or G.
  'content-select',
  'content-group-selected',
  'content-ungroup-selected',
  'content-select-clear',
  'content-groupwith-open',
  'content-groupwith',
  'content-rel-link',
  'attribution-tag-post',
  'attribution-undo-link',
  // the release page's campaign-hashtag scan links posts too (ATTRIBUTION.SCAN)
  'attribution-marker-input',
  'attribution-scan',
  'attribution-rescan',
  // fix16 w-ui (roles-welcome-r1-7): "Import setup…" creates artists; main
  // refuses SETUP.IMPORT on a reader before the file dialog opens.
  'settings-import-setup',
  // "Import workspace…" replaces the workspace; main refuses
  // WORKSPACE_TRANSFER.IMPORT on an edition reader too.
  'settings-import-workspace',
  // fix16 w-ui: main refuses the capture window on an edition reader too
  // (ipc-guard), so the capture doors go wherever owner data is read-only.
  'capture',
  'connections-open-capture',
  // 1.7 U0 (owner override 2026-10-01): history imports land in the writer's
  // own readings, so they are writer-only. Files, drops and events are NOT
  // listed: each Mac keeps its own (LOCAL_ONLY), readers included.
  'import-history-open',
  'import-history-commit',
  'import-history-undo',
]);

/**
 * canWriteOwnerData(ctx) — THE one gate for owner-data writes.
 * False when this Mac is a reader by membership (ctx.collectRole) OR by the
 * edition service (ctx.editionRole === 'reader': signed in, not the writer).
 */
export function canWriteOwnerData(ctx) {
  if (!ctx || typeof ctx !== 'object') return roleOf(ctx) !== 'reader';
  if (roleOf(ctx) === 'reader') return false;
  return ctx.editionRole !== 'reader';
}

/** `html` when this Mac may write owner data, '' otherwise — removed, never disabled. */
export function ownerDataOnly(ctx, html) {
  return canWriteOwnerData(ctx) ? String(html == null ? '' : html) : '';
}

/** True when a reader must not run this delegated target. */
export function isRefusedForReader(role, target) {
  if (roleOf(role) !== 'reader' || !target) return false;
  const action = target.dataset ? target.dataset.action : null;
  if (action && WRITER_ONLY_ACTIONS.includes(action)) return true;
  if (action && OWNER_DATA_WRITE_ACTIONS.includes(action)) return true;
  try {
    return !!(typeof target.closest === 'function' && target.closest('[data-writer-only]'));
  } catch (_) {
    return false;
  }
}

/**
 * True when this delegated target writes owner data and this Mac may not
 * (canWriteOwnerData(ctx) is false: a membership reader, or a manager who is
 * an edition reader). The dispatcher calls this beside isRefusedForReader so
 * a stale node or a synthetic click is refused on the edition reader too
 * (fix16 roles-welcome-r2-*: the safety net used to read collectRole only).
 */
export function isRefusedForOwnerData(ctx, target) {
  if (!target || canWriteOwnerData(ctx)) return false;
  const action = target.dataset ? target.dataset.action : null;
  if (action && OWNER_DATA_WRITE_ACTIONS.includes(action)) return true;
  try {
    return !!(typeof target.closest === 'function' && target.closest('[data-owner-write]'));
  } catch (_) {
    return false;
  }
}

/** Stamp the role on <html> so the CSS layer (2) can act. */
export function applyCollectRoleAttr(role, doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || !doc.documentElement) return;
  doc.documentElement.dataset.collectRole = roleOf(role);
}

/**
 * The remembered answer. A bare string when it carries no account or org (and
 * always for the pre-fix16 format); otherwise { role, account, orgId }.
 * deriveCollectRole accepts both.
 */
export function loadLastConfirmedRole() {
  try {
    const v = globalThis.localStorage && globalThis.localStorage.getItem(COLLECT_ROLE_KEY);
    if (v === 'writer' || v === 'reader') return v;
    if (typeof v !== 'string' || v.charAt(0) !== '{') return null;
    const o = _lastConfirmedOf(JSON.parse(v));
    return o ? (o.account || o.orgId ? o : o.role) : null;
  } catch (_) {
    return null;
  }
}

/** Persist a confirmed answer (bound to `account` / `orgId` when given); forget on sign-out. */
export function saveConfirmedRole(result, { account = null, orgId = null } = {}) {
  if (result && result.forget) { clearConfirmedRole(); return; }
  if (!result || !result.confirmed) return;
  // FU-BOOT rev2 (critic N2): a writer answer is saved only with the org it
  // was given in, so it can never be trusted later under another org.
  if (result.role === 'writer' && !orgId) return;
  try {
    if (!globalThis.localStorage) return;
    const value = (account || orgId) ? JSON.stringify({ role: result.role, account: account || null, orgId: orgId || null }) : result.role;
    globalThis.localStorage.setItem(COLLECT_ROLE_KEY, value);
  } catch (_) { /* storage may be unavailable; the role still applies this session */ }
}

export function clearConfirmedRole() {
  try {
    if (globalThis.localStorage) globalThis.localStorage.removeItem(COLLECT_ROLE_KEY);
  } catch (_) { /* ignore */ }
}

// ── PLAN-TEAM-SYNC U8: the streaming capturer (captureScope 'streaming') ────
// A teammate whose org role is admin or manager, on a Mac that is not the
// writer, captures streaming (for-Artists) numbers only. Every social sweep,
// social refresh, scheduler and API-connections control is REMOVED for them,
// never disabled (owner ruling R2), in the same three layers as above:
//   1. RENDER — Connections draws only the streaming lane, Settings drops
//      "Connections & keys", the palette's capture verb goes to that lane;
//   2. MARK — html[data-capture-scope="streaming"] hides this set
//      (02-shell-topbar.css, pinned equal by tests/team-sync-u8-role.test.js);
//   3. REFUSE — app.js's dispatcher never runs one of these for that scope.
// The derivation lives in adapters/team-capture-adapter.js (deriveCaptureScope).
// With the team-capture flag off the scope is never 'streaming', so nothing
// here applies and the app is unchanged.
export const STREAMING_REMOVED_ACTIONS = Object.freeze([
  // social capture doors (the streaming lane has its own Start: team-capture-start)
  'capture',
  'connections-open-capture',
  // social refresh
  'content-post-refresh',
  'artist-session-login',
  // scheduler
  'artist-drawer-toggle-auto-scrape',
  // API connections and their keys
  'connections-connect',
  'connections-disconnect',
  'connections-client-save',
  'connections-meta-save',
  'connections-meta-oauth-start',
  'connections-meta-oauth-save',
  'connections-meta-oauth-cancel',
  'connections-tiktok-oauth-start',
  'connections-tiktok-oauth-cancel',
]);

/** Settings sections a streaming capturer never sees. */
export const STREAMING_HIDDEN_SETTINGS = Object.freeze(['connections-keys']);

/** 'full' | 'streaming' | 'none' from a ctx (or a bare string); unknown is 'full'. */
export function captureScopeOf(ctxOrScope) {
  const s = typeof ctxOrScope === 'string' ? ctxOrScope : (ctxOrScope && ctxOrScope.captureScope);
  return s === 'streaming' || s === 'none' ? s : 'full';
}

/** `html` unless this Mac is a streaming capturer — removed, never disabled. */
export function socialCaptureOnly(ctxOrScope, html) {
  return captureScopeOf(ctxOrScope) === 'streaming' ? '' : String(html == null ? '' : html);
}

/** True when a streaming capturer must not run this delegated target. */
export function isRefusedForCaptureScope(scope, target) {
  if (captureScopeOf(scope) !== 'streaming' || !target) return false;
  const action = target.dataset ? target.dataset.action : null;
  if (action && STREAMING_REMOVED_ACTIONS.includes(action)) return true;
  try {
    return !!(typeof target.closest === 'function' && target.closest('[data-social-capture]'));
  } catch (_) {
    return false;
  }
}

/** Stamp the scope on <html> so the CSS layer (2) can act. 'full' clears it. */
export function applyCaptureScopeAttr(scope, doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || !doc.documentElement) return;
  const s = captureScopeOf(scope);
  if (s === 'full') delete doc.documentElement.dataset.captureScope;
  else doc.documentElement.dataset.captureScope = s;
}
