// Named-lock helpers layered on top of electron/file-lock.js. Using these
// constants keeps all lock call sites using the same key strings — grep-able
// and audit-friendly.

const { withLock } = require('../file-lock');

const LOCK_ACCOUNTS = 'accounts.json';
const LOCK_SETTINGS = 'settings.json';
const LOCK_POST_INDEX = (accountId) => `post-index:${accountId}`;
const LOCK_HISTORY = (accountId, platform) => `history:${accountId}:${platform}`;
const LOCK_COMMENTS = (accountId, platform) => `comments:${accountId}:${platform}`;
const LOCK_TOMBSTONES = 'tombstones.json';
const LOCK_SNAPSHOT = (accountId, platform, date) => `snapshot:${accountId}:${platform}:${date}`;

// 3.5 rewrite — personas, discography/releases, and CSV-import are SQLite-native
// (no JSON source of truth). These locks serialize their write paths in-process
// so a create-release-then-write-stream-rows flow stays atomic. Per-account
// granularity keeps unrelated artists from contending.
const LOCK_PERSONAS = (accountId) => `personas:${accountId}`;
const LOCK_RELEASES = (accountId) => `releases:${accountId}`;
const LOCK_STREAM_IMPORTS = (accountId) => `stream-imports:${accountId}`;

// 3.5 rewrite — milestones and export_history are SQLite-native. Milestones
// are per-account (artist-level); export_history uses a single global lock
// because exports are infrequent and workspace-wide exports have no account.
const LOCK_MILESTONES = (accountId) => `milestones:${accountId}`;
const LOCK_EXPORT_HISTORY = 'export-history';

// 3.6 §2 — goals are SQLite-native, per-account (artist-level). This lock
// serializes create/archive (and the metric-baseline capture inside create).
const LOCK_GOALS = (accountId) => `goals:${accountId}`;

// Attribution v1 (migration 028) — post_release_links writes (link/undo/relink/
// scan) are SQLite-native, per-account (artist-level, never persona-scoped).
// This lock serializes the scan-and-upsert batch so a re-scan can't interleave
// with a concurrent manual link/undo on the same artist.
const LOCK_ATTRIBUTION = (accountId) => `attribution:${accountId}`;

// Creative grouping overrides (migration 055) — post_group_overrides writes
// (assign/solo/undo) are SQLite-native, per-account (artist-level). Serializes
// a multi-post regroup so two rapid group/ungroup actions on the same artist
// resolve in order instead of interleaving read-then-write decisions.
const LOCK_POST_GROUPS = (accountId) => `post-groups:${accountId}`;

// Saved Explore questions (migration 047) — SQLite-native, per-account
// (artist-level). Serializes save/rename/delete so two rapid saves of the same
// name resolve to one insert and one honest duplicate-name error.
const LOCK_INVESTIGATIONS = (accountId) => `investigations:${accountId}`;

// Saved report compositions (migration 048) — SQLite-native, per-account
// (artist-level). Serializes save/update/rename/delete so two rapid saves of the
// same name resolve to one insert and one honest duplicate-name error, and so a
// section edit cannot interleave with a rename on the same document.
const LOCK_REPORT_COMPOSITIONS = (accountId) => `report-compositions:${accountId}`;

// OAuth/credential secret store (electron/store/secret-store.js). A single
// global write lock serializes the read-modify-write of secrets.enc so two
// concurrent connect/disconnect flows can't clobber each other's namespace.
const LOCK_SECRETS = 'secrets.enc';

// Team/Devices mesh key store. Serializes read-modify-write updates to
// mesh-keys.enc so epoch DEKs and blob counters cannot clobber each other.
const LOCK_MESH_KEYS = 'mesh-keys.enc';

// S8 D2 — org identity (name/avatar/accent) is SQLite-native, LOCAL-ONLY
// (organizations.js's own header). A single global lock is enough: there is
// exactly one org per device today (the org-resolution helper in
// org-identity-read-model.js picks the one this device belongs to), and
// identity edits are rare admin-only actions, not a hot path.
const LOCK_ORG_IDENTITY = 'org-identity';

module.exports = {
  withLock,
  LOCK_ACCOUNTS,
  LOCK_SETTINGS,
  LOCK_POST_INDEX,
  LOCK_HISTORY,
  LOCK_COMMENTS,
  LOCK_TOMBSTONES,
  LOCK_SNAPSHOT,
  LOCK_PERSONAS,
  LOCK_RELEASES,
  LOCK_STREAM_IMPORTS,
  LOCK_MILESTONES,
  LOCK_EXPORT_HISTORY,
  LOCK_GOALS,
  LOCK_ATTRIBUTION,
  LOCK_POST_GROUPS,
  LOCK_INVESTIGATIONS,
  LOCK_REPORT_COMPOSITIONS,
  LOCK_SECRETS,
  LOCK_MESH_KEYS,
  LOCK_ORG_IDENTITY,
};
