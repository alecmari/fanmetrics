'use strict';

// PLAN-SYNC-1.7 U1: the edition table registry. Every table created by
// electron/v2/db/schema/** is in exactly one class:
//   TRAVEL_ARTIST  travels inside a per-artist partition (partition rule gives the account_id)
//   TRAVEL_ORG     travels inside the org partition (display-only org rows)
//   LOCAL_ONLY     stays on each Mac
// tests/edition-tables.test.js builds a fresh DB and fails on an unclassified,
// doubly-classified or unknown table, and runs every partition rule as a query.
//
// Owner decision 2026-09-30: journal, goals and tasks are LOCAL_ONLY in v1.
// Not to be confused with NEVER_PUBLISH_TABLES (never-publish.js), which governs the
// plaintext observation relay and is unchanged. Editions are private-storage + RLS.

// ---- partition rules -------------------------------------------------------
// Each rule carries `sql`: a SELECT returning (row_id, account_id) for every row of
// the table, so the builder can group rows per artist. Direct rules read a column of
// the table; parent rules join the owning parent row.
const direct = (table, column = 'account_id') => ({
  scope: 'artist',
  kind: 'direct',
  column,
  sql: `SELECT t.rowid AS row_id, t.${column} AS account_id FROM ${table} t`,
});
const viaParent = (table, fk, parent, { own = null } = {}) => ({
  scope: 'artist',
  kind: 'parent',
  parent,
  fk,
  ...(own ? { column: own } : {}),
  sql: own
    ? `SELECT t.rowid AS row_id, COALESCE(t.${own}, p.account_id) AS account_id FROM ${table} t LEFT JOIN ${parent} p ON p.id = t.${fk}`
    : `SELECT t.rowid AS row_id, p.account_id AS account_id FROM ${table} t JOIN ${parent} p ON p.id = t.${fk}`,
});
const orgRule = (table, column) => ({
  scope: 'org',
  kind: 'direct',
  column,
  sql: `SELECT t.rowid AS row_id, t.${column} AS org_id FROM ${table} t`,
});

// table -> { rule, key }. `key` is the natural unique key (columns) used for future
// multi-writer re-keying; it is NOT the surrogate integer id.
const TRAVEL_ARTIST_SPEC = {
  // roster / identity (the SQLite mirror of accounts.json; allowed only inside an edition)
  accounts: { rule: direct('accounts', 'id'), key: ['id'] },
  account_platforms: { rule: direct('account_platforms'), key: ['account_id', 'platform_key'] },
  personas: { rule: direct('personas'), key: ['account_id', 'name'] },
  // social content
  posts: { rule: direct('posts'), key: ['account_id', 'platform_key', 'external_post_id'] },
  post_metric_points: { rule: viaParent('post_metric_points', 'post_id', 'posts', { own: 'account_id' }), key: ['post_id', 'captured_at'] },
  daily_snapshots: { rule: direct('daily_snapshots'), key: ['account_id', 'platform_key', 'snapshot_date'], service: { column: 'platform_key' } },
  post_group_overrides: { rule: direct('post_group_overrides'), key: ['post_id'] },
  post_release_links: { rule: direct('post_release_links'), key: ['post_id', 'release_id'] },
  milestones: { rule: direct('milestones'), key: ['id'] },
  corrections: { rule: { ...direct('corrections'), sql: 'SELECT t.rowid AS row_id, COALESCE(t.account_id, t.from_account_id) AS account_id FROM corrections t' }, key: ['id'] },
  connection_freshness: { rule: direct('connection_freshness'), key: ['account_id', 'platform_key', 'peer_id'], service: { column: 'platform_key' } },
  // (a) streaming captures
  stream_imports: { rule: direct('stream_imports'), key: ['account_id', 'file_hash'], service: { column: 'service' } },
  release_metric_points: { rule: viaParent('release_metric_points', 'release_id', 'releases', { own: 'account_id' }), key: ['release_id', 'platform_key', 'captured_at'], service: { column: 'platform_key' } },
  audience_geo: { rule: direct('audience_geo'), key: ['account_id', 'platform_key', 'captured_at', 'period', 'scope', 'code', 'name'], service: { column: 'platform_key' } },
  audience_demographics: { rule: direct('audience_demographics'), key: ['account_id', 'platform_key', 'captured_at', 'period', 'dimension', 'bucket'], service: { column: 'platform_key' } },
  audience_age_gender: { rule: direct('audience_age_gender'), key: ['account_id', 'platform_key', 'captured_at', 'period', 'age_band', 'gender'], service: { column: 'platform_key' } },
  audience_sources: { rule: direct('audience_sources'), key: ['account_id', 'platform_key', 'captured_at', 'source'], service: { column: 'platform_key' } },
  release_geo: { rule: direct('release_geo'), key: ['account_id', 'release_id', 'platform_key', 'captured_at', 'period', 'scope', 'code', 'name'], service: { column: 'platform_key' } },
  account_window_stats: { rule: direct('account_window_stats'), key: ['account_id', 'platform_key', 'period', 'metric', 'captured_at'], service: { column: 'platform_key' } },
  catalog_album_stats: { rule: direct('catalog_album_stats'), key: ['account_id', 'platform_key', 'album_id', 'period', 'metric', 'captured_at'], service: { column: 'platform_key' } },
  platform_milestones: { rule: direct('platform_milestones'), key: ['account_id', 'platform_key', 'insight_id'], service: { column: 'platform_key' } },
  platform_placements: { rule: direct('platform_placements'), key: ['account_id', 'platform_key', 'subject_key', 'kind', 'external_id', 'name', 'period', 'captured_at'], service: { column: 'platform_key' } },
  shazam_counts: { rule: direct('shazam_counts'), key: ['account_id', 'platform_key', 'subject_key', 'period', 'captured_at'], service: { column: 'platform_key' } },
  release_window_stats: { rule: direct('release_window_stats'), key: ['account_id', 'release_id', 'platform_key', 'period', 'metric', 'captured_at'], service: { column: 'platform_key' } },
  release_sources: { rule: direct('release_sources'), key: ['account_id', 'release_id', 'platform_key', 'captured_at', 'period', 'kind', 'ref'], service: { column: 'platform_key' } },
  release_insights: { rule: direct('release_insights'), key: ['account_id', 'release_id', 'platform_key', 'captured_at', 'period', 'kind', 'label'], service: { column: 'platform_key' } },
  // (b) releases + covers
  releases: { rule: direct('releases'), key: ['account_id', 'canonical_key'] },
  release_tracks: { rule: viaParent('release_tracks', 'release_id', 'releases'), key: ['release_id', 'isrc'] },
  release_windows: { rule: direct('release_windows'), key: ['account_id', 'release_ref'] },
  chart_hidden_spans: { rule: direct('chart_hidden_spans'), key: ['account_id', 'platform_key', 'from_day', 'to_day'] },
  deleted_releases: { rule: direct('deleted_releases'), key: ['account_id', 'normalized_title', 'platform_key'] },
  // (c) pitches + playlists
  // Owner ruling 2026-10-19: pitches are TEAM work. Every curator-pitch table
  // (and the dated playlist sizes the pitching screens read) is wholly owned by
  // the 'pitches' service: one per-artist partition 'artist:<id>:pitches',
  // guarded by one org-wide 'pitches' capture lease. Not per portal: a manual
  // pitch carries any platform key, and a submission and its status events
  // must travel together. pitch_twin_merge_log stays base (the owner's repair
  // ledger; repairs are owner-only tools).
  //
  // Pitch identity (team-sync review after N3, migration 091): a pitch is named
  // across Macs by pitch_uid (a UUID minted by the creating Mac, an ordinary
  // column, so it travels and is hashed). The integer id is local-only again:
  // catch-up runs per partition, so one org-wide lease cannot keep integer ids
  // unique (two Macs each add a pitch for different artists and hand out the
  // same ids in opposite order). pitch_twin_merge_log (base) names its pitches
  // by group_base_uid / original_uid; read-model ids and UI handles stay local.
  pitch_submissions: { rule: direct('pitch_submissions'), key: ['account_id', 'platform_key', 'curator_name', 'playlist_name', 'track_title', 'date_pitched'], service: { fixed: 'pitches' } },
  pitch_status_events: { rule: direct('pitch_status_events'), key: ['account_id', 'platform_key', 'track_title', 'playlist_name', 'curator_name', 'old_status', 'new_status', 'occurred_at'], service: { fixed: 'pitches' } },
  // PLAN-TEAM-SYNC U4 default decision: no platform column, written only by the
  // Amazon for-Artists capture (sync-import amazonPitchRows), so every row is
  // Amazon service-owned (`fixed`) and travels in 'artist:<id>:amazon'.
  amazon_album_pitches: { rule: direct('amazon_album_pitches'), key: ['account_id', 'album_key', 'pitch_date'], service: { fixed: 'amazon' } },
  pitch_song_stats: { rule: direct('pitch_song_stats'), key: ['account_id', 'platform_key', 'slug'], service: { fixed: 'pitches' } },
  pitch_artist_stats: { rule: direct('pitch_artist_stats'), key: ['account_id', 'platform_key', 'artist_name'], service: { fixed: 'pitches' } },
  pitch_band_stats: { rule: direct('pitch_band_stats'), key: ['account_id', 'platform_key', 'captured_at'], service: { fixed: 'pitches' } },
  playlist_follower_snapshots: { rule: direct('playlist_follower_snapshots'), key: ['account_id', 'playlist_url', 'captured_at'], service: { fixed: 'pitches' } },
  pitch_twin_merge_log: { rule: direct('pitch_twin_merge_log'), key: ['repair', 'original_id'] },
};

const TRAVEL_ORG_SPEC = {
  organizations: { rule: orgRule('organizations', 'id'), key: ['id'] },
  org_members: { rule: orgRule('org_members', 'org_id'), key: ['org_id', 'peer_id'] },
};

const D17_1 = 'D-17-1: per-Mac content; edition apply would wipe the boss\'s entries';

// LOCAL_ONLY, with the reason (short; most follow PLAN-SYNC-1.7 §4 "Stays on each Mac").
const LOCAL_ONLY_REASONS = {
  raw_scrape_results: 'raw scraper output, large, only this Mac collected it',
  scrape_runs: 'run log of this Mac\'s collection',
  comments: 'comment text is per-Mac evidence (plan §4)',
  comment_capture_outcomes: 'comment capture bookkeeping',
  health_events: 'this Mac\'s error log',
  creative_analysis_jobs: 'local LLM job queue',
  creative_post_analyses: 'local LLM analysis output (plan §4: creative_*)',
  post_visual_assets: 'image bytes, large (plan §4)',
  export_history: 'files exported on this Mac',
  journal_notes: 'owner decision 2026-09-30: journal and tasks local-only in v1',
  journal_notes_orphans_058: 'migration 058 quarantine of journal rows',
  goals: 'owner decision 2026-09-30: goals local-only in v1',
  findings: 'derived; the reader recomputes them (plan §4)',
  finding_notifications: 'reader-local notification state',
  findings_publications: 'derived publication ledger',
  saved_investigations: 'per-user saved views, not the owner\'s captured data',
  report_compositions: 'per-user report layouts, not the owner\'s captured data',
  observations: 'sync relay store; editions carry the materialised tables instead',
  import_runs: 'observation import bookkeeping',
  subject_tombstones: 'observation relay tombstones',
  mesh_org: 'legacy mesh metadata',
  sync_connection_freshness: 'legacy mesh freshness; connection_freshness travels instead',
  sync_applied_blobs: 'sync bookkeeping',
  sync_deferred_ops: 'sync bookkeeping',
  sync_local_identity: 'this device\'s identity',
  sync_local_receipts: 'sync bookkeeping',
  sync_oplog: 'sync bookkeeping',
  sync_outbox: 'sync bookkeeping',
  sync_outbox_watermark: 'sync bookkeeping',
  sync_peers: 'sync bookkeeping',
  sync_pull_cursor: 'sync bookkeeping',
  sync_pull_quarantine: 'sync bookkeeping',
  sync_tombstones: 'sync bookkeeping',
  sync_watermarks: 'sync bookkeeping',
  data_change_log: 'local audit of data fixes',
  data_repairs: 'local repair ledger',
  schema_migrations: 'each Mac\'s own migration ledger',
  edition_writer_state: 'what this Mac last built (064)',
  edition_reader_state: 'what this Mac last applied (064)',
  edition_collection_facts: 'the writer\'s collection status as received; written only by edition-apply (065)',
  // PLAN-TEAM-SYNC U4: created on first use by service-edition-apply.js (no schema file).
  edition_service_refs: 'release refs of the service editions this Mac applied; re-ensured before a base apply (PLAN-TEAM-SYNC §1.4)',
  // 1.9 Plan F task 3: created on first use by write-models/place-answers.js (no schema file).
  place_name_answers: 'A person\'s answer about a name in comments, which stay on this Mac.',
  // 1.7 data foundation (066-073). D-17-1: per-Mac content.
  events: D17_1,
  event_contacts: D17_1,
  event_links: D17_1,
  event_listings: D17_1,
  files: D17_1,
  file_items: D17_1,
  collections: D17_1,
  collection_items: D17_1,
  tags: D17_1,
  item_tags: D17_1,
  intake_queue: D17_1,
  guess_corrections: D17_1,
  calendar_sources: D17_1,
  calendar_sync_state: D17_1,
  calendar_raw_events: D17_1,
  task_templates: D17_1,
  journal_task_meta: D17_1,
  import_mappings: D17_1,
  import_batches: D17_1,
  import_batch_rows: D17_1,
  event_details: D17_1,
  event_dupe_dismissals: D17_1,
  task_template_details: D17_1,
  file_item_details: D17_1,
  file_facts: D17_1,
  file_text: D17_1,
  files_missing: D17_1,
};

// Reader-local COLUMNS of travelling tables (PLAN-SYNC-1.7 §9): the reader's own
// value survives every apply (matched by the row's primary key); a row the reader
// did not have yet arrives with the writer's value (edition-apply saveReaderLocal),
// so a first join does not flood the reader with items the owner already dealt with.
//
// pitch_status_events: acknowledged_at AND seen (fix16 ipc-guard note). Dismissing
// a callout sets both; with only acknowledged_at kept, every apply put the
// writer's seen = 0 back and the bell badge returned on the reader.
//
// pitch_submissions.date_resolved is deliberately NOT reader-local. The ack's
// _fillDateResolved (write-models/pitches.js) fills it from the event's own
// payload.dateResolved / occurred_at, never from the click, so the value is the
// one the writer computes when it acknowledges the same event: the team's
// figure, not a per-Mac state. A reader-local copy would let the reader's NULL
// (an event it never dismissed) overwrite the writer's filled date on every
// apply. On a reader the fill is therefore transient: the next edition shows the
// writer's value (NULL until the writer acknowledges too).
const READER_LOCAL_COLUMNS = Object.freeze({
  pitch_status_events: Object.freeze(['acknowledged_at', 'seen']), // dismissed / badge state is the reader's own
});

// Columns of travelling rows a READER may write itself (fix16 w-sync critic C1):
// the reader-local columns plus pitch_submissions.date_resolved, which the ack's
// _fillDateResolved fills on a reader (transient, see above). The demotion hold
// hashes these as NULL (edition-build hold_hash), so dismissing a callout on a
// former writer is never mistaken for a capture it never published. Trade-off:
// a capture whose ONLY change is a pitch's date_resolved is not held on its own.
const READER_WRITTEN_COLUMNS = Object.freeze({
  ...READER_LOCAL_COLUMNS,
  pitch_submissions: Object.freeze(['date_resolved']),
});

// Travelling tables whose rows the READER keeps (fix16 edition-write-r2-3, xss-b-r2-2):
// org_members still travels inside the org edition (its hash is checked), but the
// reader's own table decides this Mac's local role (_org-role.resolveLocalRole), so
// an org apply never deletes or replaces it.
const READER_KEEPS_TABLES = Object.freeze(['org_members']);

// LOCAL_ONLY rows that point at a travelling parent by its SURROGATE id (fix16
// edition-read-r1-4). An artist apply replaces the parent ids with the writer's,
// so edition-apply remaps each of these by the parent's natural key. kind 'fk' is
// a declared foreign key (a test pins this list against PRAGMA foreign_key_list);
// kind 'text' is an id held as text with no FK, scoped by `when` (journal notes).
// A child whose parent is gone: 'fk' nullable -> NULL, 'fk' NOT NULL -> deleted
// (derived rows: thumbnails, analyses), 'text' -> the note becomes artist-wide
// (the owner's words are never deleted).
const LOCAL_CHILD_REFS = Object.freeze([
  { table: 'comments', column: 'post_id', parent: 'posts', kind: 'fk' },
  { table: 'creative_analysis_jobs', column: 'post_id', parent: 'posts', kind: 'fk' },
  { table: 'creative_post_analyses', column: 'post_id', parent: 'posts', kind: 'fk' },
  { table: 'events', column: 'release_id', parent: 'releases', kind: 'fk' }, // 1.7 events (066): nullable, ON DELETE SET NULL
  { table: 'file_items', column: 'release_id', parent: 'releases', kind: 'fk' }, // 1.7 files (067): nullable, ON DELETE SET NULL
  { table: 'post_visual_assets', column: 'post_id', parent: 'posts', kind: 'fk' },
  { table: 'report_compositions', column: 'persona_id', parent: 'personas', kind: 'fk' },
  { table: 'saved_investigations', column: 'persona_id', parent: 'personas', kind: 'fk' },
  { table: 'journal_notes', column: 'scope_ref', parent: 'posts', kind: 'text', when: { column: 'scope_type', value: 'post' } },
  { table: 'journal_notes', column: 'scope_ref', parent: 'releases', kind: 'text', when: { column: 'scope_type', value: 'release' } },
].map((r) => Object.freeze(r)));

// ---- service partitions (PLAN-TEAM-SYNC §1.2-1.3, unit U1) ------------------
// A row is SERVICE-OWNED when its table carries `service: { column }` above and
// that column holds one of a service's platform keys. Service-owned rows will
// travel only in 'artist:<id>:<service>' partitions (U4/U6); every other row of
// the same table stays in the base partition.
//
// U1 is the registry only: nothing reads these exports yet, `rule.sql` is
// byte-identical to before (two columns), and EDITION_FORMAT stays 1, so the
// owner's whole-artist edition still carries every row. The third column lives
// in a separate `rule.svcSql` (row_id, account_id|org_id, svc) so no existing
// query changes; `svc` is NULL for base rows and for every non-split table.
//
// Keys are matched exactly (BINARY, no lower-casing, no `_2` multi-account
// suffix), identically in SQL (svcSql) and JS (serviceOf). An unmatched key
// stays in base, which is today's behaviour. Sources: capture platforms
// (capture/contract), the CSV detector (csv-import/detect.js), the apple ->
// applemusic metric remap (sync-import/index.js metricPlatformKey) and the
// streaming platform registry's aliases (read-models/presentation/platform-registry.js).
const SERVICE_PLATFORM_KEYS = Object.freeze({
  spotify: Object.freeze(['spotify']),
  apple: Object.freeze(['apple', 'applemusic']),
  amazon: Object.freeze(['amazon', 'amazonmusic']),
  pandora: Object.freeze(['pandora']),
  // No platform column routes a row here: every 'pitches' row comes from a
  // `fixed: 'pitches'` table (see TRAVEL_ARTIST_SPEC (c)).
  pitches: Object.freeze([]),
});
const SERVICES = Object.freeze(Object.keys(SERVICE_PLATFORM_KEYS));

const SERVICE_OF_KEY = Object.freeze(Object.entries(SERVICE_PLATFORM_KEYS).reduce((acc, [svc, keys]) => {
  for (const k of keys) acc[k] = svc;
  return acc;
}, {}));

// table -> platform column, for every service-split table.
const SERVICE_TABLES = Object.freeze(Object.fromEntries(Object.entries(TRAVEL_ARTIST_SPEC)
  .filter(([, spec]) => spec.service && spec.service.column)
  .map(([t, spec]) => [t, spec.service.column])
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));

// table -> service, for tables whose every row belongs to one service (no
// platform column). U4: amazon_album_pitches -> amazon.
const SERVICE_FIXED_TABLES = Object.freeze(Object.fromEntries(Object.entries(TRAVEL_ARTIST_SPEC)
  .filter(([, spec]) => spec.service && spec.service.fixed)
  .map(([t, spec]) => [t, spec.service.fixed])
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));

const sqlLit = (v) => `'${String(v).replace(/'/g, "''")}'`;
function svcExpr(column, fixed) {
  if (fixed) return sqlLit(fixed);
  if (!column) return 'NULL';
  const arms = SERVICES.filter((svc) => SERVICE_PLATFORM_KEYS[svc].length).map((svc) => `WHEN t.${column} IN (${SERVICE_PLATFORM_KEYS[svc].map(sqlLit).join(', ')}) THEN ${sqlLit(svc)}`);
  return `CASE ${arms.join(' ')} ELSE NULL END`;
}
// Every rule's sql is `SELECT <cols> FROM <table> t ...`; the svc column is
// added before the first FROM. qualifyRule (edition-build) still applies.
function withSvc(sql, column, fixed) {
  const at = sql.indexOf(' FROM ');
  if (at < 0) throw new Error(`edition-tables: partition rule has no FROM: ${sql}`);
  return `${sql.slice(0, at)}, ${svcExpr(column, fixed)} AS svc${sql.slice(at)}`;
}
for (const spec of [...Object.values(TRAVEL_ARTIST_SPEC), ...Object.values(TRAVEL_ORG_SPEC)]) {
  spec.rule.svcSql = withSvc(spec.rule.sql, spec.service ? spec.service.column : null, spec.service ? spec.service.fixed : null);
}

// The service a row belongs to ('spotify' | 'apple' | 'amazon' | 'pandora'),
// or null (base row, non-split table, unknown table). `row` holds the table's
// platform column. Same exact-match rule as svcSql.
function serviceOf(table, row) {
  if (Object.hasOwn(SERVICE_FIXED_TABLES, table)) return row && typeof row === 'object' ? SERVICE_FIXED_TABLES[table] : null;
  if (!Object.hasOwn(SERVICE_TABLES, table) || !row || typeof row !== 'object') return null;
  const v = row[SERVICE_TABLES[table]];
  return typeof v === 'string' && Object.hasOwn(SERVICE_OF_KEY, v) ? SERVICE_OF_KEY[v] : null;
}

// A table that holds service-owned rows: split by its platform column
// (SERVICE_TABLES) or wholly one service's (SERVICE_FIXED_TABLES).
function isServiceTable(table) {
  return Object.hasOwn(SERVICE_TABLES, table) || Object.hasOwn(SERVICE_FIXED_TABLES, table);
}

// Every table that can hold rows of `service`, sorted.
function serviceTablesFor(service) {
  if (!SERVICES.includes(service)) return [];
  return [...Object.keys(SERVICE_TABLES), ...Object.keys(SERVICE_FIXED_TABLES).filter((t) => SERVICE_FIXED_TABLES[t] === service)].sort();
}

// 'artist:<id>:<service>' (PLAN-TEAM-SYNC §1.2).
function servicePartition(accountId, service) {
  if (!accountId || !SERVICES.includes(service)) throw new Error(`edition-tables: bad service partition ${accountId}:${service}`);
  return `artist:${accountId}:${service}`;
}
// { accountId, service } for 'artist:<id>:<service>', else null.
function parseServicePartition(partition) {
  const m = /^artist:([^:]+):([a-z0-9_]{1,32})$/.exec(String(partition));
  return m && SERVICES.includes(m[2]) ? { accountId: m[1], service: m[2] } : null;
}

// The svc-aware partition rule SQL (row_id, account_id|org_id, svc), or null.
function partitionRuleSvcSql(table) {
  const rule = partitionRule(table);
  return rule ? rule.svcSql : null;
}

// LOCAL_ONLY tables classified ahead of the unit that creates them: a fresh DB
// does not have them yet (tests/edition-tables.test.js allows exactly these).
const PLANNED_TABLES = Object.freeze({
  edition_service_refs: 'PLAN-TEAM-SYNC U4: created lazily by service-edition-apply.js on the first service apply',
  place_name_answers: '1.9 Plan F task 3: created lazily by write-models/place-answers.js on the first answer',
});

const TRAVEL_ARTIST = Object.freeze(Object.keys(TRAVEL_ARTIST_SPEC).sort());
const TRAVEL_ORG = Object.freeze(Object.keys(TRAVEL_ORG_SPEC).sort());
const LOCAL_ONLY = Object.freeze(Object.keys(LOCAL_ONLY_REASONS).sort());

function classify(table) {
  if (Object.hasOwn(TRAVEL_ARTIST_SPEC, table)) return 'TRAVEL_ARTIST';
  if (Object.hasOwn(TRAVEL_ORG_SPEC, table)) return 'TRAVEL_ORG';
  if (Object.hasOwn(LOCAL_ONLY_REASONS, table)) return 'LOCAL_ONLY';
  return null;
}

// Partition rule for a travelling table, or null (LOCAL_ONLY / unknown).
function partitionRule(table) {
  const spec = TRAVEL_ARTIST_SPEC[table] || TRAVEL_ORG_SPEC[table];
  return spec && Object.hasOwn(spec, 'rule') ? spec.rule : null;
}

// Natural unique key columns of a travelling table, or null.
function naturalKey(table) {
  const spec = TRAVEL_ARTIST_SPEC[table] || TRAVEL_ORG_SPEC[table];
  return spec ? spec.key.slice() : null;
}

function readerLocalColumns(table) {
  return Object.hasOwn(READER_LOCAL_COLUMNS, table) ? READER_LOCAL_COLUMNS[table].slice() : [];
}

module.exports = {
  READER_LOCAL_COLUMNS,
  READER_WRITTEN_COLUMNS,
  READER_KEEPS_TABLES,
  LOCAL_CHILD_REFS,
  readerLocalColumns,
  TRAVEL_ARTIST,
  TRAVEL_ORG,
  LOCAL_ONLY,
  LOCAL_ONLY_REASONS,
  classify,
  partitionRule,
  naturalKey,
  // PLAN-TEAM-SYNC U1 (registry only; no consumer yet)
  SERVICE_PLATFORM_KEYS,
  SERVICES,
  SERVICE_TABLES,
  PLANNED_TABLES,
  serviceOf,
  isServiceTable,
  partitionRuleSvcSql,
  // PLAN-TEAM-SYNC U4
  SERVICE_FIXED_TABLES,
  serviceTablesFor,
  servicePartition,
  parseServicePartition,
};
