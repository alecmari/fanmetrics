// electron/ipc-contract.js
//
// Single source of truth for IPC channel names. Imported by:
//   - electron/ipc-handlers.js
//   - (electron/ai/** removed 2026-08-31 — see the AI tombstone below)
//   - electron/preload.js
//
// The renderer does NOT import this; it talks through window.api.*.
//
// Adding a channel = add the const here FIRST, then wire it up in the
// corresponding handler file and (optionally) the preload namespaced surface.
// Renaming a channel is a breaking change; never change a string value here
// without also updating every consumer (main + renderer) in the same commit.
//
// Request/response shapes are documented as one-line JSDoc comments — no Zod /
// runtime validation. Validation lives in electron/shared/validate.js and is
// called at the top of each handler.

const CHANNELS = Object.freeze({
  // ---------------------------------------------------------------------------
  // APP — lifecycle, version, updater status
  // ---------------------------------------------------------------------------
  APP: Object.freeze({
    VERSION:              'app:version',              // () → string (semver)
    BUILD_IDENTITY:       'app:build-identity',       // () → { version, shortSha|null, generation, packaged, legacyProfileNotice|null, automatedScrapingEnabled, collectionSource:'env'|'setting'|'off', manualCaptureWindowAvailable } — 1.8.4: automated scraping runs only on the team's collector Mac (settings.collectorMode + writer designation; electron/collection-switch.js), while the owner-driven For-Artists capture window remains available everywhere
    CHANGELOG:            'app:changelog',            // () → { entries: [{ version, date|null, notes: string[] }] } — the BUNDLED config/changelog.json, read-only. Always an object with an entries array; an unreadable/malformed file yields { entries: [] } rather than an error, because a missing changelog must never be able to break boot. Feeds the "What's new" modal

    CHECK_UPDATE:         'app:check-update',         // () → { ok, mode } — kicks off an update poll
    INSTALL_UPDATE:       'app:install-update',       // () → { ok } — quit + apply pending update
    UPDATER_STATUS:       'app:updater-status',       // () → { status, mode, info?, error? }
    SAVE_UPDATE_TOKEN:    'app:save-update-token',    // (token: string) → { success } | { success: false, error }
    CLEAR_UPDATE_TOKEN:   'app:clear-update-token',   // () → { success } | { success: false, error }
    LOGIN_ITEM_GET:       'app:login-item:get',       // () → { supported, enabled, reason? } — 1.7 M4. supported:false + reason:'dev-build' on an unpackaged build (nothing is ever registered there)
    LOGIN_ITEM_SET:       'app:login-item:set',       // (on: boolean) → { ok, supported, enabled, reason? } | { ok:false, error } — app.setLoginItemSettings({ openAtLogin }); persists settings.openAtLogin
    KEEP_AWAKE_GET:       'app:keep-awake:get',       // () → { supported, enabled, active } — powerSaveBlocker 'prevent-app-suspension'
    KEEP_AWAKE_SET:       'app:keep-awake:set',       // (on: boolean) → { ok, supported, enabled, active } | { ok:false, error } — persists settings.keepAwake; started again at boot when on
    RELAUNCH:             'app:relaunch',             // () → { ok:true, relaunching:true } — release 18: restart to apply a launch-time setting (settings.teamCapture). app.relaunch() then app.quit(), so before-quit cleanup (lease release, SQLite close) runs
  }),

  // ---------------------------------------------------------------------------
  // UPDATE — main → renderer status events
  // ---------------------------------------------------------------------------
  UPDATE: Object.freeze({
    STATUS:           'update:status',       // main → renderer: { status, mode, ... }
  }),

  // ---------------------------------------------------------------------------
  // STORE — corrupt-file warning queue
  // ---------------------------------------------------------------------------
  STORE: Object.freeze({
    GET_CORRUPT_WARNINGS: 'store:get-corrupt-warnings', // () → CorruptWarning[]
    ACKNOWLEDGE_CORRUPT:  'store:acknowledge-corrupt',  // (filePath) → { ok }
  }),

  // ---------------------------------------------------------------------------
  // STATUS — "Is everything working?" (1.6 B5). One read channel returning the
  // machine-form health of THIS Mac (electron/v2/read-models/status-read-model.js,
  // gathered by electron/status-service.js); rendering decisions live in
  // renderer/social/adapters/status-adapter.js. Two explicit actions beside it.
  // ---------------------------------------------------------------------------
  STATUS: Object.freeze({
    // ({ role?: 'writer'|'reader', light?: boolean }?) → { generatedAt, rows: [{ key, state: 'ok'|'warn'|'bad'|'unknown'|'off',
    //   reason, problem: { key, line }|null, …figure }], notify: { enabled, nextReminderAt|null } } | { error }
    // `light` skips the app-data size walk (the sidebar dot's poll).
    // Rows: captures, schedule, sheets, calendar (only once a Google Calendar is connected), backups, disk, app (Team sync is answered renderer-side for now).
    LOAD:         'status:load',
    // () → { ok:true, at } | { ok:false, code } — the existing manual backup (electron/v2/db/backup.js).
    // The nightly job (keep 14) runs in the main process: electron/backup-service.js.
    BACKUP_NOW:   'status:backup-now',
    // () → { ok } | { ok:false, error } — opens the app data folder in Finder (shell.openPath)
    SHOW_STORAGE: 'status:show-storage',
  }),

  // ---------------------------------------------------------------------------
  // BACKUP — the Status screen's Backups sheet (1.6 B5, owner 2026-09-30):
  // list the copies in the app's own backups folder and restore one.
  // electron/backup-service.js owns both; every copy is opened read-only.
  // ---------------------------------------------------------------------------
  BACKUP: Object.freeze({
    // () → { ok:true, appHead, nightly:{ enabled }, backups:[{ name, kind, at, bytes, dataThrough|null, newer }] }
    //      | { ok:false, error }
    LIST:    'backup:list',
    // ({ name, confirm:true }) → { ok:true, safetyName, relaunching:true } | { ok:false, code, error, relaunching? }
    // `name` must be a bare backup filename inside the app's backups folder
    // (no separators, no traversal). A pre-restore safety copy is made first;
    // a copy from a newer schema is refused. The app relaunches on success.
    RESTORE: 'backup:restore',
  }),

  // ---------------------------------------------------------------------------
  // DIAGNOSTICS — Status › "Diagnostics · Export…" (1.6 B5, 2026-10-01).
  // electron/diagnostics-export.js builds a redacted bundle of THIS Mac's facts
  // (app/OS, schema ledger, row counts, last 2,000 log lines, sync heads,
  // backups list, settings minus secrets). Never a database, captured content
  // or any token/key/password/cookie.
  // ---------------------------------------------------------------------------
  DIAGNOSTICS: Object.freeze({
    // () → { ok:true, fileName, totalBytes, clean, leaks:string[] (gate rule names), excerpt:string[] (newest
    //   redacted log lines), removedKeys:string[] (names only), sections:[{ key, label, file, count|null, detail, ok, bytes }] }
    //      | { ok:false, code }
    PREVIEW: 'diagnostics:preview',
    // () → { ok:true, path, bytes } | { ok:false, canceled:true } | { ok:false, code: 'leak-blocked'|'write-failed'|'collect-failed' }
    // Main shows the save dialog (sa-diag-<device>-<stamp>.zip) and zips with ditto.
    EXPORT:  'diagnostics:export',
    // Sync safety net (release 18, electron/ipc/sync-debug-handlers.js).
    // ({ note?: string (≤ 500 chars, upload only), upload?: boolean })
    //   → { ok:true, fileName, bytes, uploaded:boolean, uploadBytes?, code?: 'E_DIAG_*', message }
    //   | { ok:false, uploaded:false, code: 'leak-blocked'|'write-failed'|'no-desktop'|'collect-failed'|'E_RESTORE_IN_PROGRESS', message }
    // ALWAYS writes the redacted zip to the Desktop first (no dialog) and main
    // shows it in Finder: only the file NAME crosses the bridge, never a path.
    // With upload:true it also sends a small subset (never the log or settings)
    // to the team owner (diag_bundle_put); a server refusal (E_DIAG_NOT_ALLOWED:
    // the owner has not turned uploads on) still answers ok:true, uploaded:false.
    // The person presses Send; nothing is sent on its own.
    SEND:    'diagnostics:send',
  }),

  // ---------------------------------------------------------------------------
  // CLEANUP — Status › "Storage" (1.6 B5, 2026-10-01). electron/storage-cleanup.js.
  // Per-Mac housekeeping (every role). Paths never cross the bridge: the
  // renderer names a plan id and category keys; main re-checks every entry and
  // moves it to the macOS Trash (shell.trashItem). The database, non-nightly
  // backups, the 14 newest nightly copies and userData/files are never touched.
  // ---------------------------------------------------------------------------
  CLEANUP: Object.freeze({
    // ({ fresh?: boolean, cached?: boolean }?) — cached: the last answer only,
    //   never walks ({ ok:false, code:'not-measured' } when none); fresh: a new walk.
    //   → { ok:true, at, planId, totalBytes, truncated,
    //   categories:[{ key:'database'|'backups'|'covers'|'logs'|'debug'|'editions'|'other', bytes, files,
    //   cleanable: { count, bytes, items:[{ name, bytes }], more } | null }] }
    //   | { ok:false, code: 'invalid'|'busy'|'not-measured'|'no-data-folder'|'scan-failed' }
    SCAN: 'cleanup:scan',
    // ({ planId, categories: string[] }) → { ok:true, trashed:{ count, bytes }, skipped, failed }
    //      | { ok:false, code: 'invalid'|'stale-plan'|'busy' }
    RUN:  'cleanup:run',
  }),

  // ---------------------------------------------------------------------------
  // STORAGE — disk health events (main → renderer)
  // ---------------------------------------------------------------------------
  STORAGE: Object.freeze({
    HEALTH:           'storage:health',      // main → renderer: { freeBytes, usedBytes, status }
    // On-demand census of the userData dir (NEVER on the boot path — it walks
    // a multi-GB tree). Symlinks are never followed; depth/entry caps set
    // `truncated` rather than hanging.
    // (opts?) → { ok, root, generatedAt, elapsedMs, truncated, limits:{ maxDepth, maxEntries },
    //             totalBytes, totalFiles,
    //             categories: [{ key, label, bytes, files, managedByApp, prunable, truncated,
    //                            preMigrationCount?, entries?: [{ name, bytes, mtime,
    //                            isDirectory, isSymlink, notManagedByApp:true }] }] }
    //           | { error }
    CENSUS:           'storage:census',
    // Apply the EXISTING pre-migration backup retention on demand (keeps the
    // newest 3 `<stamp>-pre-migration.sqlite` snapshots). Pattern-scoped and
    // symlink-safe — it is the same seam the migration path uses, no new policy.
    // () → { ok, scanned, kept, deleted, failed, invalid, skipped } | { error }
    PRUNE_BACKUPS:    'storage:pruneBackups',
    // 1.9 manual trim of the run log (D16; nothing is trimmed by default).
    // Touches health_events and scrape_runs only, never younger than 30 days,
    // and keeps every run that still holds raw results (no reading is removed),
    // every run another table names, each connection's newest run and newest
    // successful run, and every run another run names as its parent.
    // ({ olderThanDays }) → { ok, olderThanDays, cutoff,
    //                         tables:[{ table:'scrape_runs', rows }, { table:'health_events', rows }],
    //                         expected:{ scrape_runs, health_events }, digest,
    //                         kept:[{ table:'scrape_runs', rows,
    //                                 reason:'has-results'|'referenced'|'newest-run'|'newest-success'|'parent-run' }] }
    //                     | { error, code }
    TRIM_PREVIEW:     'storage:trimPreview',
    // Takes the preview's own cutoff, expected counts and digest back and
    // removes the very rows it listed. Backs the database up first; removes
    // nothing on any refusal.
    // ({ olderThanDays, cutoff, expected, digest }) → { ok:true, removed:{ scrape_runs, health_events }, backupPath }
    //   | { ok:false, reason:'not-previewed'|'cutoff-too-recent'|'changed'|'backup-failed'|'trim-failed' }
    //   | { error, code }
    TRIM_RUN:         'storage:trimRun',
  }),

  // ---------------------------------------------------------------------------
  // IMPORT — Stage 2A JSON→SQLite backfill start/finish (main → renderer push).
  // ONB-12. See V2.IMPORT_BOOTSTRAP_STATUS below for the synchronous read.
  // ---------------------------------------------------------------------------
  IMPORT: Object.freeze({
    BOOTSTRAP_UPDATE: 'import:bootstrap:update', // main → renderer: { reason:'start'|'finish', running, startedAt, finishedAt }
  }),

  // ---------------------------------------------------------------------------
  // SETTINGS — user preferences, API keys
  // ---------------------------------------------------------------------------
  SETTINGS: Object.freeze({
    // LOAD removed — returns unredacted secrets, zero legit renderer consumers; preload maps settings.load → LOAD_SAFE
    LOAD_SAFE:        'settings:load-safe',  // () → Settings-without-secrets (renderer-facing)
    SAVE:             'settings:save',       // (data) → { success, revision } | { success: false, error, code? }
    PATCH:            'settings:patch',      // ({ patch, expectedRevision }) → { success, revision } | { success: false, error, code? }
  }),

  // ---------------------------------------------------------------------------
  // ACCOUNTS — artist account CRUD
  // ---------------------------------------------------------------------------
  ACCOUNTS: Object.freeze({
    LIST:             'accounts:list',       // () → Account[]
    ADD:              'accounts:add',        // (account) → { ok, account } | { error }
    REMOVE:           'accounts:remove',     // (id) → { ok }
    UPDATE:           'accounts:update',     // (account) → { ok } | { error }
    DELETE_PLATFORM:  'accounts:delete-platform', // (accountId, platformKey) → { ok, removed, purge } | { error }
    // optimize-16 w0-11 (additive, READ-ONLY): the dry run behind the
    // Remove-artist confirmation. Counts exactly what REMOVE would erase from
    // this Mac (same ACCOUNT_PURGE_PLAN as the purge); writes nothing.
    // summary = { posts, dailyReadings, releases, notes, goals, comments,
    //   savedQuestions, pitchRows, platforms } — each a count or null (null =
    //   couldn't count; never read as 0). span = { firstCapture, lastCapture }
    //   from daily_snapshots, or null. counted:false when SQLite was unavailable.
    REMOVAL_PREVIEW:  'accounts:removal-preview', // (id) → { ok, accountId, name, counted, summary|null, span|null, tables|null, dataFolder: bool|null, permanent: true } | { error }
    // 2026-09-25 optimize-16 w1e (unit 1.5, additive, READ-ONLY): what each of
    // an artist's accounts holds on this Mac, for the Accounts & history sheet
    // (electron/v2/read-models/account-history-read-model.js). Counts existing
    // rows only; writes nothing. history = { firstDay, firstImported,
    // firstLiveDay, lastDay } | null; accounts[] = { platformKey, handle,
    // personaId, personaName, history, readings, posts|null, postsNoun,
    // collectedBy: { lane, method, words }, flags[] } where a flag is
    // { code: 'copied_history', span: { fromDay, toDay }, matchesPlatformKey,
    // sameDates, sharedDates, hiddenSpanId|null } or { code:
    // 'identity_unverified', since, line }.
    HISTORY_SUMMARY:  'accounts:history-summary', // (id) → { ok, accountId, name, generatedAt, history, personas[], accounts[], wholeArtist[], hiddenSpans[], flags[] } | { error }
  }),

  // ---------------------------------------------------------------------------
  // SCRAPE — invocation, cancellation, history rebuild, progress events
  // ---------------------------------------------------------------------------
  SCRAPE: Object.freeze({
    // RUN removed — no renderer caller in renderer/social/**
    REFRESH:          'scrape:refresh',          // (accountId, platform, { maxPosts? }) → { ok, runId, data } | { error }
    RUN_ALL:          'scrape:run-all',          // (accountId) → { ok, results } | { error }
    // 1.8.4 collector mode: "Run sweep now" — the scheduled sweep, now, on the collector Mac only.
    RUN_SWEEP_NOW:    'scrape:run-sweep-now',    // () → { ok:true, started:true } | { ok:false, code, error }
    // RUN_ALL_ACCOUNTS removed — no renderer caller
  // CANCEL_ALL removed (2026-08-31 IPC reaping) — census-verified zero renderer callers.
    CANCEL_ACCOUNT:   'scrape:cancel-account',   // (accountId) → { ok, canceled: number }
  // CANCEL_PLATFORM removed (2026-08-31 IPC reaping) — census-verified zero renderer callers.
    // HISTORY removed — no renderer caller
    PROGRESS:         'scrape:progress',         // main → renderer: { runId?, accountId, platform, message, ... }
  // HISTORY_PROGRESS removed (2026-08-31 IPC reaping) — census-verified zero renderer callers. Push channel with zero emitters as well as zero subscribers.
  }),

  // ---------------------------------------------------------------------------
  // AUTO_SCRAPE — scheduler completion notification
  // ---------------------------------------------------------------------------
  AUTO_SCRAPE: Object.freeze({
    DONE:             'auto-scrape:done',    // main → renderer: { date }
  }),

  // ---------------------------------------------------------------------------
  // DATA — snapshots, history, CSV export
  // ---------------------------------------------------------------------------
  DATA: Object.freeze({
    // LOAD removed — superseded by v2 read models (no renderer caller)
    HISTORY:          'data:history',        // (accountId, { rangeDays? } | null) → TrendsVM (see electron/v2/read-models/trends-read-model.js)
    // EXPORT_CSV removed — superseded by export:save (no renderer caller)
  }),

  // CALENDAR.LOAD removed — superseded by v2:calendar:load (no renderer caller)

  // POST_INDEX.LOAD removed — no renderer caller
  // POST_INDEX.REFRESH (post:refresh) removed — no renderer caller

  // ---------------------------------------------------------------------------
  // COMMENTS — load + scrape + progress
  // ---------------------------------------------------------------------------
  COMMENTS: Object.freeze({
    // LOAD (full-account) removed — no renderer caller
    LOAD_PLATFORM:    'comments:load-platform', // (accountId, platform) → CommentSnapshot
    // SCRAPE removed — no renderer caller
    PROGRESS:         'comments:progress',      // main → renderer: { accountId, platform, message }
  }),

  // ---------------------------------------------------------------------------
  // INSTAGRAM — Playwright-session auth
  // ---------------------------------------------------------------------------
  INSTAGRAM: Object.freeze({
    LOGIN:            'instagram:login',         // (username) → { ok } | { error }
    CHECK_SESSION:    'instagram:check-session', // (username) → { ok, valid: bool }
    // IG-3: sessions are platform-scoped — the ONE saved login is shared by
    // every artist. LOGOUT refuses to clear it unless opts.confirmShared is
    // true, returning { success:false, shared:true, message } instead.
    LOGOUT:           'instagram:logout',        // (username, opts?) → { success } | { success:false, shared:true, message }
  }),

  // ---------------------------------------------------------------------------
  // FACEBOOK — Playwright-session auth
  // ---------------------------------------------------------------------------
  FACEBOOK: Object.freeze({
    LOGIN:            'facebook:login',         // (pageId) → { ok } | { error }
    CHECK_SESSION:    'facebook:check-session', // (pageId) → { ok, valid: bool }
    // IG-3 parity — see INSTAGRAM.LOGOUT above.
    LOGOUT:           'facebook:logout',        // (pageId, opts?) → { success } | { success:false, shared:true, message }
  }),

  // ---------------------------------------------------------------------------
  // TIKTOK — Playwright-session auth (additive: electron/tiktok-browser
  // already owns the disk layout; this exposes it to the renderer so the
  // Browser-sessions surface in Usage & Debug can manage TikTok alongside
  // Instagram and Facebook).
  // ---------------------------------------------------------------------------
  TIKTOK: Object.freeze({
    LOGIN:            'tiktok:login',         // (username) → { success, reason? }
    CHECK_SESSION:    'tiktok:check-session', // (username) → { valid: bool }
    // IG-3 parity — see INSTAGRAM.LOGOUT above.
    LOGOUT:           'tiktok:logout',        // (username, opts?) → { success } | { success:false, shared:true, message }
  }),

  // ---------------------------------------------------------------------------
  // SESSIONS — read-only inventory of saved browser sessions on disk
  // (Instagram/Facebook/TikTok). Per-platform login/check/logout stays in
  // each platform's namespace above.
  // ---------------------------------------------------------------------------
  SESSIONS: Object.freeze({
    LIST:             'sessions:list',         // () → { sessions: Array<{platform, handle, lastSavedAt, sizeBytes, hasStorage}> }
  }),

  // USAGE removed — no renderer callers; internal accounting uses usage-tracker.js directly

  // ---------------------------------------------------------------------------
  // SHELL — external-URL opener (http/https only)
  // ---------------------------------------------------------------------------
  SHELL: Object.freeze({
    OPEN_EXTERNAL:    'open-external',       // (url) → { ok } | { error }
    OPEN_MAIL:        'open-mail',           // (mailtoUrl) → { ok } | { ok:false, code } — artist-update draft only
    // BOOTSTRAP removed — no renderer caller
  }),

  // DASHBOARD.LOAD removed — superseded by v2:dashboard:load

  // ---------------------------------------------------------------------------
  // V2 — SQLite-backed read models (new surface; legacy channels unchanged)
  // ---------------------------------------------------------------------------
  V2: Object.freeze({
    WORKSPACE_LOAD:    'v2:workspace:load',    // ({ roster? })              → WorkspaceVM (+ roster block when asked)
    DASHBOARD_LOAD:    'v2:dashboard:load',    // (accountId)                → DashboardVM
    // CALENDAR_LOAD removed (P6-Z) — Calendar screen retired at S3-T4 (Timeline replaced it);
    // zero renderer callers remained (renderer/social/adapters/calendar-adapter.js was the only
    // caller and is now deleted). electron/v2/read-models/calendar-read-model.js STAYS — its
    // loadCalendar() is still exercised directly by read-model unit tests (DST/TZ/persona
    // bucketing) and documents the shared UTC-day-bucketing convention other read models mirror.
    POST_HISTORY_LOAD: 'v2:postHistory:load',  // (accountId, opts?)         → PostHistoryVM
    POST_DETAIL_LOAD:  'v2:postDetail:load',   // (accountId, postId, opts?) → PostDetailVM (per-post metric series + comments; honest-empty chart < 2 points). opts.commentSort ∈ {'top','newest'} (CMT-02, additive; default 'newest')
    POST_DETAIL_REFRESH: 'v2:postDetail:refresh', // (accountId, postId) → { ok: true, metrics: {likes,comments,views,shares,saves,capturedAt} } | { ok: true, skipped: true, hint } | { error }. Single-post metrics-only refresh (P4-3) — reuses src/scrapers/post-refresh.js + the runner's per-base withSharedSession lock (browser platforms) and a per-(account,platform) debounce Set (mirrors scrape:refresh's _refreshDebounce). Supported: youtube, instagram, tiktok, twitter. Facebook is an honest soft-skip (skipped:true + hint, never an error). Any other base → { error }.
    COHORT_TRAJECTORIES_LOAD: 'v2:content:cohortTrajectories', // (accountId, opts?) → CohortTrajectoriesVM (S6-C1, S6-CONTENT-DECISIONS D2 / INTERACTION-SPEC G4). Library's "cohorts" view mode: posts grouped into publish-window buckets (opts.groupBy: 'week'|'month', default 'week'), each member post carrying its OWN gap-honest (daysSincePublish, engagementRate) series from post_metric_points — never a fabricated/interpolated curve. opts = { range?: number (days lookback, all-time if omitted), groupBy?, personaId? }. Cohorts under MIN_COHORT_POSTS (3) are suppressed from the list (suppressedCohortCount says how many); posts under MIN_POINTS_FOR_TRAJECTORY (2) capture rows still appear with `thin:true`. Honest empty ({ cohorts: [] }) on no DB / missing account / no eligible posts.
    SAME_POST_TRAJECTORIES_LOAD: 'v2:content:samePostTrajectories', // (accountId, postId) → SamePostTrajectoriesVM (owner ruling 2026-07-13: post-detail "this post across platforms" lens — the same post reposted on other platforms, compared at a glance). Matching = Compare's caption-core key (_captionCore, hashtags stripped, CORE_FLOOR_CHARS=8 floor) so this lens and the Compare screen share ONE definition of "the same post". One representative per platform_key (closest publish time to the focal; compound keys like instagram_2 stay distinct); the focal's own platform_key is excluded from mates. Each instance carries the SAME gap-honest trajectory shape as COHORT_TRAJECTORIES_LOAD's posts (shared _buildPostEntry). status: 'ready' (posts = focal FIRST, then mates A→Z) | 'unmatchable' (core under floor — hashtag/emoji-only or bare-short caption) | 'no-match' (no cross-platform copy; also the honest shape for missing account/post/publish date or no DB). spanDays = whole-day publish gap across the group (confidence display). Never throws.
    ACTIVITY_LOAD:     'v2:activity:load',     // ({ limit?, accountId?, includeAcknowledged? }) → ActivityVM
    ACTIVITY_ACK:      'v2:activity:ack',      // ({ runIds: string[] })     → { ok, changed } | { error } — dismiss specific (failed) runs; idempotent
    ACTIVITY_ACK_ALL_FAILED: 'v2:activity:ackAllFailed', // ({ accountId?, before? }) → { ok, changed } | { error } — dismiss every unacknowledged failed run
    // ONB-12 — synchronous read of the Stage 2A JSON→SQLite backfill's
    // in-memory status, for a renderer that boots (or re-focuses) mid-backfill
    // before any IMPORT.BOOTSTRAP_UPDATE push has reached it. Mirrors
    // bootstrap-import.js's `getBootstrapStatus()` verbatim — never throws.
    IMPORT_BOOTSTRAP_STATUS: 'v2:import:bootstrapStatus', // () → { running, startedAt, finishedAt }
    PLAYLISTING_LOAD:  'v2:playlisting:load',  // (accountId, opts?)         → PlaylistingVM (pitch_submissions: summary + submissions + filters; honest empty on no rows)
    PLAYLISTING_UPDATE_STATUS: 'v2:playlisting:updateStatus', // ({ accountId, pitchId, status, dateResolved?, feedback? }) → { ok } | { ok:false, code }
    PLAYLISTING_ADD_PITCH:     'v2:playlisting:addPitch',     // ({ accountId, platformKey, trackTitle?, playlistName?, curatorName?, datePitched?, status?, credits?, notes? }) → { ok, inserted } | { ok:false, code }
    // Playlist follower-count tracking (migration 041). Weekly dated snapshots of
    // the followers.total of the Spotify playlists an artist's pitches were
    // ACCEPTED onto, fetched via the Spotify Web API. Artist-level, read-only list.
    PLAYLIST_FOLLOWERS_REFRESH: 'pitchdesk:playlist-followers:refresh', // (accountId) → { ok:true, total, refreshed, failed, skipped } | { ok:false, error } (honest 'spotify_not_configured' early-out when creds absent; per-playlist failures tolerated)
    PLAYLIST_FOLLOWERS_LIST:    'pitchdesk:playlist-followers:list',    // (accountId) → { playlists: [{ playlistUrl, playlistId, playlistName, platformKey, latest, latestAt, previous, delta, singlePoint, series:[{capturedAt,followers}] }] }; honest empty on no snapshots
    SYNC_STATUS_LOAD:  'v2:sync:load',         // (accountId)                → SyncVM (per-platform last-sync from stream_imports; synced/stale/never)
    COVERAGE_LOAD:     'v2:coverage:load',     // (accountId?, opts?)        → CoverageVM (per-platform trailing-window gap stats + History Vault; first-seen-guarded, DB-AUDIT §3 C1). opts = { windowDays? } — accountId omitted scopes across every enabled connection workspace-wide.
    SOURCES_LOAD:      'v2:sources:load',      // (accountId, opts?)         → SourcesVM (audience_sources: platforms[{platformKey,segments}]; honest empty on no rows)
    AUDIENCE_LOAD:     'v2:audience:load',     // (accountId, opts?)         → AudienceVM (demographics + geo: platforms, countries, cities; honest empty on no rows). opts.pooled===true additionally attaches `pooled: PooledAudienceVM` (S7 D1 loadPooled — cross-platform pooled demographics/geo/discovery + D5 three-state capability map: available/not-provided-by-platform/not-captured-yet). Omitting opts.pooled is byte-identical to pre-S7.
    AUDIENCE_RELEASE_GEO_LOAD: 'v2:audience:releaseGeoLoad', // (accountId, releaseId?, opts?) → ReleaseGeoVM (one release) when releaseId given, else { songs:[{releaseId,title,plays,geo}] } (all per-song geo); honest empty on no rows / non-Apple. SEPARATE from AUDIENCE_LOAD so empty sessions pay nothing.
    // S9 backend units B4 / B2 (2026-08-26 data audit) — two SINGLE-SERVICE
    // reads that type a metric already sitting unread inside payload JSON. No
    // migration for either: the rows exist, only the read was missing.
    //
    // Both are deliberately shaped so cross-platform pooling is AWKWARD, not
    // merely discouraged: the platform is baked into the channel name and the
    // read-model function name, `platform` is a literal on the VM rather than a
    // key of a map, and no point carries a platform field to be concatenated on.
    // Compound connections ('spotify_2', 'twitch_2') are separate audiences and
    // are never summed — one is read at a time, the rest are named.
    SPOTIFY_SUPER_LISTENERS_LOAD: 'v2:spotifySuperListeners:load', // (accountId, opts?) → SpotifySuperListenersVM { platform:'spotify', metric:'superListeners', connected, connectionKey, otherConnectionKeys, points:[{date,value,capturedAt,source}], gaps:[{afterDate,beforeDate,missingDays}], gapsTruncated, latest, coverage:{firstDate,lastDate,observedDays,spanDays,malformedRows}, generatedAt }. Reads daily_snapshots.payload_json.super_listeners (Nov 2023→now). Missing days are GAPS, never zeros (H-2/H-3); malformed rows are skipped and counted. opts = { rangeDays?, connectionKey? }. Three-state empty: generatedAt null = read could not run; connected:false = Spotify not connected; points:[] = connected, nothing captured.
    TWITCH_PRESENCE_LOAD:         'v2:twitchPresence:load',        // (accountId, opts?) → TwitchPresenceVM { platform:'twitch', connected, connectionKey, otherConnectionKeys, current:{lane,capturedAt,isLive,viewers}, viewerPoints:[{capturedAt,viewers,isLive}], liveDays:[{date,isLive,viewers,capturedAt}], counts, basis:{services:1,benchmarkable:false,reason}, generatedAt }. Promotes the COLLECTED-but-unreadable Twitch data (raw_scrape_results.normalized_json viewers/is_live captures + daily_snapshots.payload_json.is_live day flags). Per S9 §8 the 55 single-service captures support current-state + raw dated points ONLY — this read computes no averages, trends or benchmarks, and says so in `basis`. An offline capture is viewers:null (absence), never 0. opts = { connectionKey? }. Same three-state empty as its B4 sibling.
    SURGE_LOAD:        'v2:surge:load',        // (accountId, opts?)         → SurgeVM ({ items: SurgeItem[] }) — deterministic, SQL-first, no-LLM anomaly engine (problem sheet §5.1). opts = { personaId? } — scopes POSTS surge only; releases stay artist-level. Honest empty ({ items: [] }) when nothing survives the honesty gates.
    TRENDS_HUB_LOAD:   'v2:trendsHub:load',    // (accountId, opts?)         → TrendsHubVM (cross-domain bucketed series: followers/engagement/views/streams/listeners/pitches + release/milestone markers + module payloads; per-metric honest empties). opts = { personaId?, rangeDays?, group?, endIso? } — personaId scopes SOCIAL metrics only; endIso (S3 F1) optionally anchors the window end (e.g. a Timeline window) instead of MAX(snapshot_date), clamped to never exceed real data.
    SINCE_LAST_LOAD:   'v2:sinceLast:load',    // (accountId, opts?)         → SinceLast { ok:true, accountId, since, sinceBasis:'last-seen'|'last-capture', fromDate, toDate, newCaptures, stats:[{key:'followers'|'streams'|'listeners', from, to, change, platforms, byPlatform:[{platformKey, from, to, change}]}], leftOut:[{platformKey, reason:'rounded-counts'|'one-side-only'|'counter-reset', stat, songs?}], text } | { ok:false, reason:'no-earlier-capture'|'unknown-artist'|'no-account' } | { error, code }. Read-only (1.9 E Task 8; days and sides 1.9 D Task 14). opts = { since? } — YYYY-MM-DD or an ISO instant; omitted = this artist's capture before the newest one. A day (or an exact UTC midnight, which ctDay reads as a day) starts at its Central midnight. fromDate = the Central day of since; toDate = the Central day of the newest capture after since, or null. byPlatform lists only platforms read on both sides; from/to/change are their sums, never one figure to show across platforms. A side with no reading is null, never 0.
    // 1.9 F cross-data — the first-row read models (and one local write). Every
    // channel takes (accountId, …) and resolves to the model's answer unchanged,
    // or { error, code } on bad input / an unknown or removed artist; never
    // rejects. Read-only except FAN_PLACES_ANSWER, which writes only
    // place_name_answers (LOCAL_ONLY, stays on this Mac; not a travel write).
    WHAT_ELSE_LOAD:            'v2:whatElse:load',            // (accountId, { from, to, seriesKey? }) → loadWhatElse (read-models/what-else-read-model.js). from/to YYYY-MM-DD, from ≤ to, span ≤ 120 days.
    PLACES_LIST:               'v2:places:list',              // (accountId) → listPlaces (read-models/places-read-model.js).
    PLACES_LOAD:               'v2:places:load',              // (accountId, placeKey) → loadPlace. placeKey starts city: or country:, ≤ 200 chars.
    SHOW_ECHO_LOAD:            'v2:showEcho:load',            // (accountId, eventId) → loadShowEcho (read-models/show-echo-read-model.js). eventId a string ≤ 80.
    SHOW_ECHO_NEXT_UP:         'v2:showEcho:nextUp',          // (accountId) → nextUpStanding | null.
    FAN_PLACES_LOAD:           'v2:fanPlaces:load',           // (accountId, { days? }) → loadFanPlaces (read-models/fan-places-read-model.js). days a whole number 1–3650; omitted = all comments.
    FAN_PLACES_ANSWER:         'v2:fanPlaces:answer',         // (accountId, { name, answer, placeKey? }) → answerPlaceName (write-models/place-answers.js) { ok, folded, answer }. name ≤ 80; answer 'place' (placeKey starting city: or country: required) | 'not-place' | null (takes it back).
    COMMENTS_VIEW_LOAD:        'v2:comments:view',            // (accountId) → loadCommentsView (read-models/comments-view-read-model.js).
    ACCOUNT_WINDOW_STATS_LOAD: 'v2:accountWindowStats:load',  // (accountId, { platformKey?, history? }) → loadAccountWindowStats (read-models/account-window-stats-read-model.js).
    AGE_GENDER_LOAD:           'v2:ageGender:load',           // (accountId) → loadAgeGender (read-models/age-gender-read-model.js).
    // U7 (2026-08-27) — the explore-engine finding roster reaches the renderer.
    // Read-only. Migrations 045/046, account-scoped by 051: a roster belongs to
    // exactly ONE account and there is no device-wide read, so `accountId` is
    // required and the 051 unattributed-rows sentinel is refused outright. (That
    // sentinel's literal value is deliberately NOT quoted here: it is
    // colon-separated, and tests/preload-channels-mirror.test.js extracts every
    // quoted colon-separated string in this file as a CHANNEL. It is named in
    // full, once, where it is defined — electron/v2/write-models/findings.js's
    // FINDINGS_UNATTRIBUTED_ACCOUNT_ID.)
    FINDINGS_LOAD:     'v2:findings:load',     // (accountId)                → FindingsVM { accountId, read, reason, generation, findingsRoot, findings: [{ identityFp, tier (ENGINE, hashed), status, presentedTier (NOTIFY LANE's decision, null when undecided), demotionReason, firstNotifiedGeneration, detectorId, entity, platform, metric, direction, qualifier, window:{start,end}|null, evidence:[{k,vMicros}], rankScoreMicros, orderKey, evidenceUnit, firstSeenGeneration, generation, findingsRoot, seenAt, suppressedUntil }], counts:{notify,badge,log,undecided}, passRan, publishedAt, publishedCount }. Rows arrive in PUBLISHED ROSTER ORDER and are never re-sorted. Micros are decimal STRINGS (they exceed IEEE-double exactness) — never Number() one. THREE distinct empties: read:false = the store could not be read (passRan:null — nothing may be claimed); read:true + passRan:true + findings:[] = a pass RAN and published nothing, which is a real answer (migration 053's durable publication record); read:true + passRan:false = no publication is on record for this account.
    // OBS-RM (2026-08-27) — the FIRST consumer of migration 042's `observations`
    // table. Read-only. `PUBLISHABLE_TABLES` is exactly ['observations'] and the
    // pull transport applies crossed rows into it, but nothing read it: a
    // pull-only device was a write-only sink. This channel is what makes
    // received evidence visible on the device that received it.
    //
    // accountId is OPTIONAL (same posture as COVERAGE_LOAD / HEALTH_LOAD):
    // omitted reads the WHOLE device, which is what the Settings › Sync surface
    // wants — "did anything cross" is a device question, not an artist one.
    //
    // THE READ IS PER-CELL `MAX(capture_seq)`, NEVER `superseded_by IS NULL`:
    // the equal-quality fail-safe (write-model branch 6) keeps the INCUMBENT in
    // the uniqueness slot and stores the newer capture subordinate, so the live
    // slot is a write-path fact and not the newest evidence. See the read
    // model's header.
    OBSERVATIONS_LOAD: 'v2:observations:load', // (accountId|null, opts?) → ObservationsEvidenceVM { accountId, read, reason, totals:{cells,rows,supersededRows,subjects}, phases:{snapshots,postMetrics,comments}:{phase,cells,rows,latestCapturedAt,latestReceivedAt}, lanes:[{lane:'received'|'local',cells,phases,collectorIds,latestCapturedAt,latestReceivedAt}], devices:[{deviceId|null,basis:'import-run'|'not-recorded',lane,cells,latestReceivedAt}], subjects:[{subjectRef,subjectId,platformKey,lane,cells,phases,latestCapturedAt,latestReceivedAt}], subjectsTruncated, latestArrival:{receivedAt,capturedAt,lane}|null, quarantine:{rows,latestAt,reasons:[{code,count}]}|null }. opts = { subjectLimit? }. `observations` carries NO origin-device column — the LANE is derived from this workspace's own authorship ledgers (sync_outbox + the local_only stamp) and `deviceId` only exists where an import run recorded one. TWO distinct empties: read:false = the store could not be read; read:true + totals.cells:0 = readable and genuinely holding nothing (the COMMON state today).
    // Manual album/EP grouping (discography rollups). CREATE makes a synthetic
    // parent release (payload {grouping:'manual'}) + one release_tracks row per
    // member; DISSOLVE deletes the parent + membership, members untouched.
    // Guards (no nesting, no second parent) live in the write model.
    RELEASE_GROUP_CREATE:   'v2:releaseGroup:create',   // (accountId, { title, releaseType:'album'|'ep', releaseDate?, memberReleaseIds }) → { ok, group:{ id, memberCount } } | { error }
    RELEASE_GROUP_DISSOLVE: 'v2:releaseGroup:dissolve', // (accountId, groupId) → { ok, removed } | { error }
    // Automatic release cover-art chain (owner approval 2026-09-27, "approve
    // B"). manual > capture > lookup priority chain; see electron/covers/
    // auto-cover.js. FIND_NOW runs one iTunes lookup immediately (writer Macs
    // only — refused on a reader Mac). REJECT/APPLY_SUGGESTED are cover-menu
    // actions. LIST_AUTO feeds the Settings › Data "Automatic covers" list.
    COVER_FIND_NOW:        'v2:cover:findNow',        // (accountId, releaseId) → { ok, applied } | { error }
    COVER_REJECT:          'v2:cover:reject',          // (accountId, releaseId) → { ok, applied } | { error }
    COVER_APPLY_SUGGESTED: 'v2:cover:applySuggested', // (accountId, releaseId) → { ok, applied } | { error }
    COVER_LIST_AUTO:       'v2:cover:listAuto',        // (accountId?) → { rows:[{releaseId,title,artworkSource,artworkAt}] }
    // Health screen (release 3.6, migration 013). See HEALTH namespace above for
    // full per-channel documentation.
    HEALTH_LOAD:            'v2:health:load',            // ({ accountId?, filter?, limit? }) → HealthVM
    // Restored 2026-09-30: Connections "Dismiss" on a Site changed row (capture-drift health event).
    HEALTH_ACK_EVENTS:      'v2:health:ackEvents',       // ({ ids: string[] }) → { ok, changed } | { error }
  // HEALTH_ACK_ALL removed (2026-09-24 optimize-16 C2) — zero renderer callers.
    // Sync outbox dead-letter READ surface (Stage 2.11, migration 043). See
    // the OUTBOX namespace below for full documentation. Modeled on the
    // V2.HEALTH_ACK_EVENTS cluster.
  // OUTBOX_DEAD_LETTERS removed (2026-08-31 IPC reaping) — census-verified zero renderer callers.
    // Sync engine control surface (OS-P4.5, migrations 042/043/044 + cloud
    // 0005). Same shape as the V2.HEALTH_ACK_EVENTS cluster.
    SYNC_STATUS:            'v2:sync:status',            // () → SyncStatus | { error }   READ-ONLY
    SYNC_RUN_ONCE:          'v2:sync:runOnce',           // () → SyncRunSummary | { error } — one push + one pull
    // Destructive data-fix mutations (quiesced + backup + write-model). Cap 100.
    FIXES_DELETE_RELEASES:  'v2:fixes:deleteReleases',  // ({ accountId, releaseIds }) → { ok, ... } | { error }
    FIXES_DELETE_PITCH_ROWS: 'v2:fixes:deletePitchRows', // ({ accountId, pitchIds }) → { ok, removed } | { error }
    FIXES_REASSIGN_PITCH_ROWS: 'v2:fixes:reassignPitchRows', // ({ fromAccountId, toAccountId, pitchIds }) → { ok, moved } | { error }
    FIXES_RESTORE_PITCH_ROWS: 'v2:fixes:restorePitchRows', // ({ undoToken }) → { ok, restored } | { ok:false, code } | { error } — 1.6 B5 pitch-delete Undo
    // 1.6 B5 Tools — correct a number (D18 corrections ledger, 063). Writer-only in the renderer.
    TOOLS_CORRECT_NUMBER:   'v2:tools:correctNumber',   // ({ accountId, platformKey, metric, subjectDate, correctedValue, actor?, reason? }) → { ok, id, originalValue } | { ok:false, code } | { error }
    TOOLS_UNDO_CORRECTION:  'v2:tools:undoCorrection',  // ({ id, actor? }) → { ok, id } | { ok:false, code } | { error }
    TOOLS_LIST_CORRECTIONS: 'v2:tools:listCorrections', // ({ accountId }) → { ok, rows } | { error }   READ-ONLY
    // 1.6 B5 Tools — merge duplicate artists / move one platform account. Writer-only in the renderer.
    TOOLS_PREVIEW_MERGE:    'v2:tools:previewMerge',    // ({ fromId, toId }) → { ok, tables, summary, planKey } | { ok:false, code, error }   READ-ONLY
    TOOLS_MERGE_ARTISTS:    'v2:tools:mergeArtists',    // ({ fromId, toId, planKey? }) → { ok, undoToken, tables, summary } | { ok:false, code } | { error }
    TOOLS_PREVIEW_MOVE:     'v2:tools:previewMoveAccount', // ({ fromId, toId, platformKey }) → { ok, tables, summary, newPlatformKey, planKey } | { ok:false, code, error }   READ-ONLY
    TOOLS_MOVE_ACCOUNT:     'v2:tools:moveAccount',     // ({ fromId, toId, platformKey, planKey? }) → { ok, undoToken, newPlatformKey } | { ok:false, code } | { error }
    TOOLS_UNDO_ARTIST_TOOL: 'v2:tools:undoArtistTool',  // ({ undoToken }) → { ok, kind } | { ok:false, code } | { error }
    TOOLS_ARTIST_TOOL_HISTORY: 'v2:tools:artistToolHistory', // ({ accountId }) → { ok, rows } | { error }   READ-ONLY
    // Pitch status notifications (migration 015). Pitch-level accepted/rejected
    // transition events recorded during sync-import.
    NOTIFICATIONS_LIST:           'v2:notifications:list',           // (accountId, opts?) → { events: NotificationEvent[], unseenCount: number }
  // NOTIFICATIONS_MARK_SEEN removed (2026-08-31 IPC reaping) — census-verified zero renderer callers.
    // Callout acknowledgement (migration 017). Dismissed callouts persist across restarts.
    NOTIFICATIONS_LOAD_CALLOUTS:  'v2:notifications:loadCallouts',  // (accountId) → { events: NotificationEvent[], total: number }
    NOTIFICATIONS_ACK:            'v2:notifications:ack',            // ({ ids: string[] }) → { ok, changed } | { error }
    NOTIFICATIONS_ACK_ALL:        'v2:notifications:ackAll',         // ({ accountId: string }) → { ok, changed } | { error }
    // Correlation read model (Phase 2.5, DESIGN-SPEC §5 row 1) — the
    // cross-platform correlation surface for Timeline/Today/Explore.
    // IMPACT_COMPUTE: (accountId, { event:{type,id?,date}, metricKey,
    //   windowDays?, now? }) → { anchorDate, preWindow, postWindow, baseline,
    //   lift, liftPct, significance, notComputable } — event-study pre/post
    //   window vs a projected baseline. notComputable (never a fabricated 0
    //   baseline) on a thin pre-window (B8 honesty law) or unresolvable event.
    //   1.6 B6 batch form: (accountId, { batch:[{event, windowDays?}] (≤64),
    //   metricKey, platform?, now? }) → { results: [ …one per item, in order ] }.
    IMPACT_COMPUTE:  'v2:impact:compute',
    // LEADLAG_COMPUTE removed (2026-08-31 IPC reaping) — census-verified zero
    //   renderer callers. It backed the explore "timing" family's correlation
    //   panel, which was itself retired earlier (see the post-mortem comment in
    //   renderer/social/screens/explore/families/timing.js); the only surviving
    //   references to the channel name are that file's historical commentary.
    // Potential-drivers read model (owner directive §10.6h, 2026-08-27) — the
    // INVERTED timing question. DRIVERS_COMPUTE: (accountId, { metricKey?,
    //   platform?, profile?, personaId?, windowDays?, now? }) →
    //   { metricKey, platform, profile, rises: [{ windowStart, windowEnd, days,
    //     delta, ratePerDay, residual, baseline, corroboration, candidates,
    //     borderline, measurementContext, candidatesConsidered }],
    //     unavailable, timeBasis }
    //   — starts from detected RISES (interval-censored: the rise happened
    //   somewhere in (windowStart, windowEnd]) and ranks EVERY candidate event
    //   in the preceding window by co-occurrence evidence. Candidates 'preceded'
    //   or 'co-occurred'; never a causal claim. Imports appear as measurement
    //   context with causalEligible:false. See
    //   electron/v2/read-models/drivers-read-model.js.
    DRIVERS_COMPUTE: 'v2:drivers:compute',
    // BRIEFING_LOAD removed (2026-09-24 optimize-16 C2) — zero renderer callers; the briefing read
    // model stays (report sections/period.js composes it in-process).
    // Comment-intelligence read model (DESIGN-SPEC §4.5, §5 row 4) — cross-post
    // comment analytics for an artist. See
    // electron/v2/read-models/comment-intel-read-model.js.
    // COMMENTS_INTEL: (accountId, { postId?, windowDays?, now?, depth? }) →
    //   { volume:[{date,count}], topComments:[{id,postId,externalPostId,
    //       platform,author,text,likes,replies,postedAt}] (≤20, likes DESC,
    //       NULL likes ranked last), repeatCommenters:[{author,count,
    //       platforms,lastSeen}] (≤10, min 2 comments), replyStats:
    //       {withReplies,totalWithReplyData,note}, perPost (when postId):
    //       {count,topComments,likesTotal,firstAt,lastAt}, totals:
    //       {comments,postsWithComments} }
    //   — opts.depth === true additionally returns depthByPlatform:
    //       [{ platform, dateBasis: 'posted'|'captured-fallback',
    //          weeks: [{ weekStart, comments, withLikes, likedShare,
    //            withReplies, repliedShare }] }] (S9 U6 B; absent otherwise,
    //       base shape byte-identical without the flag).
    COMMENTS_INTEL: 'v2:comments:intel',
    // Pitch-ROI read model (DESIGN-SPEC §4.4 Pitching tab, §5 row 5; ledger
    // A2 + Curator CRM board A6). Composes pitch_submissions/pitch_song_stats
    // (pitch_status_events/pitch_artist_stats/pitch_band_stats are not new
    // SQL sources here — see electron/v2/read-models/pitch-roi-read-model.js
    // header for the full per-table rationale).
    // PITCH_ROI: (accountId, { now? }) →
    //   { funnel: { submitted, pending, accepted, rejected, acceptRatePct,
    //       perPlatform: [{platformKey,label,submitted,pending,accepted,
    //       rejected,acceptRatePct}] },
    //     costs: { creditsSpent, creditsRefunded, costPerAcceptance } —
    //       costPerAcceptance is null (never Infinity/0) at 0 acceptances;
    //       creditsSpent applies the no-double-count rule (SubmitHub's spend
    //       comes from pitch_song_stats.total_credits, not pitch_submissions
    //       .credits, since both measure the same spend at different
    //       granularities — see the read model's file header),
    //     curators: up to 25 [{name,pitches,accepted,rejected,pending,
    //       acceptRatePct,lastOutcomeAt,platforms}] grouped by curator_name,
    //       excludes null/empty names, requires >=1 resolved outcome,
    //     aging: pending pitches [{trackTitle,curator,platform,datePitched,
    //       ageDays}] sorted oldest-first,
    //     bySong: pitch_song_stats reshaped incl. the dormant `shared` count
    //       and popularity_score/popularity_threshold (DATA-INVENTORY flags
    //       these as under-surfaced) }
    PITCH_ROI: 'v2:pitchRoi:load',
    // Timeline read model (S3-T0, DESIGN-SPEC §4.2 data contract; §5 row
    // "timeline composition — thin"). PURE COMPOSITION of posts/releases/
    // pitch_submissions+pitch_status_events/milestones/stream_imports+
    // scrape_runs/goals — no new tables. See
    // electron/v2/read-models/timeline-read-model.js.
    // TIMELINE_LOAD: (accountId, { startIso, endIso, now? }) →
    //   { window: {startIso,endIso},
    //     lanes: { posts:[{id,externalPostId,platform,basePlatform,date,
    //         title,views,postType}],
    //       releases:[{id,title,date,releaseType}],
    //       pitching:[{id,kind:'submitted'|'accepted'|'rejected'|'status',
    //         date,platform,trackTitle,curator}],
    //       milestones:[{id,date,label}],
    //       imports:[{id,date,kind:'csv'|'scrape',service|platform,provenance}],
    //       goals:[{id,date,title,type,status}] },
    //     eventsByDay: { 'YYYY-MM-DD': { counts:{posts,releases,pitching,
    //       milestones,imports,goals}, engagementTotal|null } },
    //     honesty: { basedOn:[...lane names with data], windowClamped } }
    //   WINDOWED (D1): every lane/eventsByDay entry is clipped to
    //   [startIso, endIso] ONLY — the caller loads ±1 window of buffer, this
    //   read model just honors whatever window it's given. startIso/endIso
    //   are REQUIRED. Raw text (post title/label/curator etc.) is NOT
    //   escaped — the renderer escapes at render time.
    TIMELINE_LOAD: 'v2:timeline:load',
  }),

  // ---------------------------------------------------------------------------
  // PERSONAS — social-only subdivision of an artist (3.5 rewrite, Stage 2).
  // Personas LAYER OVER the compound-account model (account_platforms.persona_id);
  // streaming/releases stay artist-level. SQLite-native (no JSON source of truth).
  // Reuses window.api.v2.personas.* on the renderer. All take a valid accountId.
  // ---------------------------------------------------------------------------
  PERSONAS: Object.freeze({
    LIST:            'personas:list',            // (accountId) → { personas: Persona[] } (frozen EMPTY on no-DB)
    CREATE:          'personas:create',          // (accountId, { name, isPrimary?, payload? }) → { ok, persona } | { error }
    UPDATE:          'personas:update',          // (accountId, personaId, { name?, isPrimary?, payload? }) → { ok, persona } | { error }
    DELETE:          'personas:delete',          // (accountId, personaId) → { ok, removed } | { error }
    ASSIGN_PLATFORM: 'personas:assign-platform', // (accountId, { platformKey, personaId|null }) → { ok, changed } | { error }
  }),

  // ---------------------------------------------------------------------------
  // DISCOGRAPHY / RELEASES — artist-level catalog reads (3.5 rewrite, Stage 2
  // wires the channel; Stage 3 fleshes out the read model). SQLite-native.
  // ---------------------------------------------------------------------------
  DISCOGRAPHY: Object.freeze({
    LOAD:           'discography:load',           // (accountId, opts?) → { summary, sourceMix, releases } (frozen EMPTY until Stage 3)
    RELEASE_DETAIL: 'discography:release-detail',  // (accountId, releaseId) → { id, title, meta, summary, chart, table, total, history } (frozen EMPTY until Stage 3)
    UPLOAD_ARTWORK: 'discography:upload-artwork',  // (accountId, releaseId) → opens image dialog, stores cover; { ok, artworkUrl } | { ok, canceled } | { error }
    STREAMS:        'discography:streams',         // (accountId, opts?) → { artist, platforms:[{platformKey, points:[{date,value}], ...}] } — artist-level streams-by-service time series for the Trends "Streams" metric (ARTIST-LEVEL; personaId ignored)
    // w2a1i (2026-09-25): READ-ONLY per-song Spotify readings for the Catalog
    // report + rail (DESIGN-1.6 §5.4). Adds no request, poll or collection.
    SPOTIFY_READINGS: 'discography:spotify-readings', // (accountId) → { ok, accountId, readings:[{ releaseId, at, streams|null, own7d|null, source }] } | { ok:false, reason }
  }),

  // ---------------------------------------------------------------------------
  // ORG — org identity (name/avatar/accent), DESIGN-SPEC §4.8 Settings →
  // Organization mini-route (S8 D2). Reads are open to any role; SET/PICK are
  // ADMIN-ONLY — every mutating handler re-checks resolveLocalRole(db) itself
  // (electron/team/ipc-handlers.js's _requireAdminOrForbidden) and returns
  // { error: 'forbidden' } for a 'member' caller, matching the TEAM.ADMIN_*
  // enforcement pattern exactly. Avatar upload mirrors the DISCOGRAPHY.
  // UPLOAD_ARTWORK precedent (dialog + image filters + 3MB cap + data: URL) —
  // NOT the MEDIA remote-fetch proxy. Writes go through the shipped
  // v2/write-models/orgs.js setOrgIdentity.
  // ---------------------------------------------------------------------------
  ORG: Object.freeze({
    IDENTITY_GET:  'org:identity:get',  // () → { ok, org: { id, name, avatarPath, accent } | null } — null org when no org row exists yet (pre-mesh single-user mode)
    IDENTITY_SET:  'org:identity:set',  // ({ name?, accent? }) → { ok, org } | { error } | { error:'forbidden' } — admin-only; avatarPath is never settable here (use AVATAR_PICK)
    AVATAR_PICK:   'org:avatar:pick',   // () → opens image dialog, stores avatar; { ok, avatarPath } | { ok, canceled } | { error } | { error:'forbidden' } — admin-only
  }),

  // ---------------------------------------------------------------------------
  // IDENTITY — the in-app CLOUD identity (U1). Sign in, discover or bootstrap an
  // org, enrol this device, and designate the evidence writer. Distinct from ORG
  // (local org DISPLAY identity) and from TEAM (the legacy mesh pairing surface).
  //
  // TOKEN-FREE DTOs, exactly like TEAM. Nothing here ever returns an access
  // token, a refresh token, a device private key or a raw secret-store payload.
  // The persisted identity entry is itself token-free by construction —
  // electron/identity/identity-store.js REFUSES a credential-shaped key on every
  // write — so there is no shape a handler could forward by accident.
  //
  // THE INSTALL ID AND THE WRITER DESIGNATION ARE NOT SETTINGS. `syncInstallId`
  // and `syncAdminWriterDeviceId` are deliberately absent from
  // `ALLOWED_SETTINGS_KEYS`, so the settings patch channel cannot reach them: a
  // renderer may not name its own install identity or promote itself to evidence
  // writer. These channels are the only way either value moves, and WRITER_SET
  // validates its target against the cloud devices roster before the role-gated
  // cloud update. That absence is a privilege boundary, not an oversight.
  //
  // Handlers live in electron/ipc-handlers.js and follow the ORG handler house
  // pattern: validateSender(event) first line, payload validation in a try/catch
  // returning { error, code }, lazy require of the orchestrator, fresh read model
  // returned.
  // ---------------------------------------------------------------------------
  IDENTITY: Object.freeze({
    DESCRIBE:       'identity:describe',       // () → { ok, identity: CloudIdentityVM } | { error, code } — CloudIdentityVM = { signedIn, email, uid, established, orgId, deviceRowId, installId, deviceId, adminWriterDeviceId, isWriter, legacySessionPresent, encryptionAvailable, config:{ok,reason,projectRef}, wiring, schemaVersion }
    SIGN_IN:        'identity:signin',         // ({ email, password }) → { ok, identity } | { error, code } — routes through the sanctioned controller.signIn chain; the credential is never stored here, never echoed, never logged
    SIGN_OUT:       'identity:signout',        // () → { ok, identity } | { error, code } — clears the identity entry and the derived designation, then the auth entry through the cloud session's own chain
    MEMBERSHIPS:    'identity:memberships',    // () → { ok, memberships:[{ orgId, role, status, joinedAt, orgName, orgSlug }] } | { error, code }
    ESTABLISH:      'identity:establish',      // ({ orgId?, orgName?, orgSlug?, deviceLabel?, createNew? }) → { ok, changed, reason, identity, device, legacy, wiring } | { error, code } — bootstraps when the account has NO membership, OR when `createNew:true` (strict boolean, absent ⇒ false) states the explicit "create a new organization" intent. `createNew` REQUIRES `orgName` and is contradictory with `orgId`; either violation is E_IDENTITY_INVALID_REQUEST before any network call, and the server's org_bootstrap GATE 4 still refuses a duplicate with E_ORG_ALREADY_BOOTSTRAPPED. This deliberately supersedes the older "bootstraps ONLY when the account has no membership" rule. Already-established is a strict no-op EXCEPT under `createNew`/`force`; NEVER deletes the legacy pairing entry (`legacy` REPORTS it — deletion belongs to MIGRATE)
    DEVICES:        'identity:devices',        // () → { ok, devices:[{ deviceRowId, installId, deviceLabel, platform, lastSeenAt, revokedAt, isWriter }] } | { error, code }
    WRITER_SET:     'identity:writer:set',     // ({ deviceRowId, on }) → { ok, changed, isWriter, adminWriterDeviceId, devices, wiring } | { error, code } — OWNER-ONLY, and the DATABASE enforces it (0007's devices_update_owner_only policy + the designation guard) on both arms. `on:true` DESIGNATES through 0008's public.device_set_writer, which clears the incumbent and sets the target in ONE transaction and answers with typed refusals (E_WRITER_FORBIDDEN / E_DEVICE_NOT_ACTIVE / E_ORG_UNPROVISIONED); `on:false` CLEARS through the 0003 column-level grant, because 0008 has no clear-only RPC. Refreshes the local derived cache from the cloud after either
    WRITER_REFRESH: 'identity:writer:refresh', // () → { ok, changed, isWriter, adminWriterDeviceId, devices, wiring } | { error, code } — re-reads the CLOUD roster; the cloud is the single writer authority
    MIGRATE:        'identity:migrate',        // () → { ok, legacyPresent, legacyDeleted, verified, reason, syncReasons } | { error, code } — deletes the legacy pairing entry ONLY against the last v2:sync:runOnce summary this MAIN process recorded, judged green by the R15 rule (the three typed skips disqualify it); takes no arguments so a renderer can never supply its own evidence; NEVER clears mesh key material
  }),

  // ---------------------------------------------------------------------------
  // TEAM_CLOUD — the CLOUD team lifecycle (FU-SY-8). Invite a teammate, accept
  // an invitation on their Mac, enrol that Mac as a device, and move or retire
  // writer/device/member standing. These are the seven channels the 1.0.2 sync
  // diagnosis §6.6 names TEAM_INVITE_ISSUE / TEAM_INVITE_ACCEPT /
  // TEAM_INVITE_REVOKE / TEAM_DEVICE_ENROLL / TEAM_DEVICE_SET_WRITER /
  // TEAM_DEVICE_REVOKE / TEAM_MEMBER_REVOKE.
  //
  // WHY A NEW NAMESPACE RATHER THAN `TEAM`. `TEAM` is the RETIRED mesh relay
  // surface and it already owns `INVITE_CREATE` and `MEMBER_REVOKE`; folding
  // these in would collide on the second name and, worse, would put a live
  // cloud lifecycle and a disabled pairing ceremony behind one frozen object
  // where a caller could not tell which one it had reached. The channel
  // STRINGS are namespaced `team:cloud:*` for the same reason.
  //
  // NOTHING FROM THE RETIRED CEREMONY RETURNS (SD-52). There is no pairBegin,
  // no SAS comparison, no encrypted-DEK exchange, and no join-request polling
  // anywhere in this namespace. An invitation is a server-minted, hashed-at-
  // rest token; acceptance is an authenticated call the DATABASE binds to the
  // caller's own confirmed Auth email.
  //
  // SIX OF THE SEVEN FRONT SECURITY DEFINER RPCs FROM MIGRATION 0008
  // (invitation_issue / invitation_accept / invitation_revoke /
  // device_set_writer / device_revoke / member_revoke). DEVICE_ENROLL fronts
  // the EXISTING `public.device_enroll` from 0006, through the identity
  // orchestrator's establish path, so a teammate's Mac ends up with the same
  // coherent local wiring (identity entry + derived settings cache) an owner's
  // Mac gets — an enrolment that wrote a cloud row and no local identity would
  // be a device the app cannot see.
  //
  // TOKEN LAW (§6.5). `INVITE_ISSUE` is the ONLY channel in this app that ever
  // returns a bearer secret, it returns it EXACTLY ONCE (the database stores a
  // SHA-256 hash and cannot re-issue it), and it is never logged on either side
  // of this boundary, never persisted renderer-side beyond the modal that shows
  // it, and never echoed back by `INVITE_ACCEPT`. SD-33 is why the token exists
  // at all: Supabase Auth's Site-URL configuration is broken for email links on
  // this project, so the app does NOT claim to deliver invitations by email —
  // the owner conveys the token out of band.
  //
  // TOKEN-FREE OTHERWISE, exactly like IDENTITY and TEAM. No project URL, no
  // anon key, no access or refresh token, and no raw PostgREST body crosses
  // this boundary; a service error becomes a typed code plus canonical prose
  // (electron/v2/team/errors.js), and the raw body stays main-process-side.
  //
  // Handlers live in electron/ipc-handlers.js over electron/v2/team/**, gated
  // behind the SAME `inappSyncEnabled` master switch as the nine IDENTITY
  // channels and refusing at the same chokepoint, before any orchestrator is
  // built.
  // ---------------------------------------------------------------------------
  TEAM_CLOUD: Object.freeze({
    INVITE_ISSUE:      'team:cloud:invite:issue',       // ({ email, role, ttlHours? }) → { ok, invitation: { invitationId, token, expiresAt, email, role, reinvite, existingRole } } | { error, code } — `token` crosses ONCE, for the copy ceremony; owner/admin only (the DATABASE decides), role may never be 'owner', ttl 1–168 hours (default 24); a LIVE duplicate for the same address answers E_INVITE_ACTIVE_EXISTS rather than silently replacing it. `reinvite:true` means the address ALREADY belongs to a member and redeeming this token will CHANGE their role (deviation D-o, which is why re-invitation is owner-only); `existingRole` names the role it would change from when the server reports one
    INVITE_ACCEPT:     'team:cloud:invite:accept',      // ({ token }) → { ok, orgId, role, status, admitVerified, seatId } | { error, code } — the caller's confirmed Auth email must match the invitation's; a replayed token answers E_INVITE_USED; the token is never echoed back. `admitVerified` is SYNC-21's in-transaction read-back of the membership through sync_authz.is_entitled; `seatId` names the seat the admission consumed
    INVITE_REVOKE:     'team:cloud:invite:revoke',      // ({ invitationId }) → { ok, invitationId, revoked, wasAccepted } | { error, code } — idempotent; `revoked:false` with `wasAccepted:true` is the honest "they already joined, there was nothing to revoke" answer, not a failure
    DEVICE_ENROLL:     'team:cloud:device:enroll',      // ({ orgId?, deviceLabel? }) → { ok, changed, reason, device, wiring } | { error, code } — enrols THIS Mac into an org the account is already a member of (0006 device_enroll, idempotent per install id); never enrols a device on someone else's behalf
    DEVICE_SET_WRITER: 'team:cloud:device:set-writer',  // ({ deviceRowId }) → { ok, deviceRowId, installId, evidenceWriter, clearedDesignations, isWriter, adminWriterDeviceId, devices, rosterError } | { error, code } — OWNER-ONLY (SD-60, and the DATABASE enforces it via sync_authz.is_org_owner); single-writer inside one server transaction; the local derived cache is re-read from the cloud afterwards
    DEVICE_REVOKE:     'team:cloud:device:revoke',      // ({ deviceRowId }) → { ok, deviceRowId, wasEvidenceWriter, replacementWriterDeviceId, writerElectionSkipped, writerElectionSkippedReason, adminWriterDeviceId, devices, rosterError } | { error, code } — the server hands the designation on ONLY to an active owner's device; `writerElectionSkipped:true` means the org is now WRITERLESS and nothing is being published, and `writerElectionSkippedReason` is the server's own TEXT naming which ('caller_not_owner' | 'no_eligible_owner_device' | null) — 0008 declares that field text, never boolean
    MEMBER_REVOKE:     'team:cloud:member:revoke',      // ({ userId }) → { ok, userId, replayed, devicesRevoked, seatsReleased, replacementWriterDeviceId, writerElectionSkipped, writerElectionSkippedReason, adminWriterDeviceId, devices, rosterError } | { error, code } — suspends the membership, revokes that member's devices and releases their seat in one server transaction; idempotent (`replayed:true` reports the ORIGINAL outcome and does no new work)
  }),

  // ---------------------------------------------------------------------------
  // CSV_IMPORT — per-service stream-data import behind a file dialog (3.5
  // rewrite, Stage 2 wires the dialog + channel; Stage 4 fleshes out the
  // parser/orchestrator). Preview-before-commit: PICK_AND_PREVIEW / PREVIEW_PATH
  // return a preview + token; COMMIT applies the previewed token. Provenance is
  // 'imported'; idempotent via stream_imports.file_hash + insert-only points.
  // ---------------------------------------------------------------------------
  CSV_IMPORT: Object.freeze({
    PICK_AND_PREVIEW: 'csv:pick-and-preview', // (accountId, opts?) → { ok, detected, preview, token } | { ok:false, canceled } | { error }
    PREVIEW_PATH:     'csv:preview-path',     // (accountId, filePath, opts?) → { ok, detected, preview, token } | { error }
    COMMIT:           'csv:commit',           // (accountId, token, opts?) → { ok, imported, skipped, errors } | { error }
  }),

  // SYNC_IMPORT (sync:preview / sync:commit) removed (2026-09-24 optimize-16 C2) — zero renderer
  // callers. The electron/sync-import module stays: CAPTURE.IMPORT uses it.

  // ---------------------------------------------------------------------------
  // CAPTURE — in-app Capture Window (release 3.6). Replaces the Chrome
  // extension as the PRIMARY collection path for the 7 dashboard platforms
  // (spotify/apple/amazon/pandora streaming + groover/submithub/dailyplaylists
  // pitching). One window at a time; the page view rides the shared
  // 'persist:capture' session and is observed PASSIVELY (CDP Network reads;
  // read-only DOM polls for pitching). Import lands through the sync-import
  // module's machinery with source_origin='passive'.
  //
  // CaptureStatus DTO (STATUS push + STATUS_GET):
  //   { runId, accountId, platform, platformLabel, kind, state, startedAt,
  //     percent, stepsDone, stepsTotal, canImport,
  //     steps: [{ role, label, required, done, hint }],
  //     instruction, counts: { responses, domReads }, importing,
  //     creds: { available, saved, username, onLoginPage, offerPending },
  //     importResult, updatedAt, parts, save, canSave, complete,
  //     dayClosed, dayClosedMessage }
  //   state: 'running' | 'imported' | 'closed'
  //   dayClosed: true once the local day the run started on has ended; the
  //   run then takes no new parts and dayClosedMessage says what to do.
  //
  // Held runs (1.9 C7): a run not yet saved is kept in
  // <userData>/capture-held/<accountId>--<platform>.json until it is saved or
  // discarded. OPEN with a held run and no { resume: true } opens nothing and
  // answers { ok:false, code, error, held? } with code 'E_HELD_EXISTS' (with
  // held, the run's row), 'E_HELD_BUSY' (a save in flight, or the file cannot
  // be read right now) or 'E_HELD_MISMATCH' (the file was set aside). OPEN
  // with { resume: true } can also answer E_HELD_NONE, E_HELD_OTHER_DAY,
  // E_HELD_BAD_TIME, E_HELD_MAYBE_SAVED, E_HELD_CANT_CONFIRM or
  // E_HELD_SAVED_WITH_ERRORS (and E_HELD_MISMATCH when the run's pages show
  // another artist).
  // HeldRun: { accountId, platform, localDay, updatedAt,
  //            save: { parts, total } | null, canSave, canResume, open,
  //            problem: null | 'bad-time' | 'unavailable', reason,
  //            busy, maybeSaved }
  //   An 'unavailable' row (the file is there but cannot be read right now)
  //   comes from the file name: localDay, updatedAt and save are null. busy:
  //   a save of this artist and site is in flight (canSave/canResume false).
  //   maybeSaved: a clean local ledger row matches the run on a service that
  //   needs the team lease; Save checks with the team (canResume false). Also
  //   true on the pitch portals for a run that can't be confirmed and for a
  //   run saved with errors (then canSave false too; reason says which).
  // Held codes:
  //   E_HELD_EXISTS       a held run (or the window's own) is there; nothing opened
  //   E_HELD_OTHER_DAY    started on another local day; save or discard only
  //   E_HELD_NOT_COMPLETE Save as is refused: parts Save needs are missing; kept
  //   E_HELD_BUSY         a save of this artist and site is in flight, the window
  //                       has the run open, or the file cannot be read right now
  //                       (or could not be set aside); kept
  //   E_HELD_NONE         no held run for this artist and site
  //   E_HELD_MISMATCH     the file was set aside (damaged, edited, another
  //                       artist or site), or the run's pages show another artist
  //   E_HELD_BAD_TIME     the run's times are out of range for this Mac's clock; kept
  //   E_HELD_MAYBE_SAVED  resume refused: the run may already be saved (maybeSaved)
  //   E_HELD_SAVE_FAILED  the database or the lease failed; nothing saved; kept
  //   E_HELD_CANT_CONFIRM on a site whose ledger row lives outside the team
  //                       partition that holds its data (the pitch portals), a
  //                       saved signal (the run's ledger row or the import's
  //                       content hash) that cannot prove the run is saved, lease
  //                       or not: Save as is and resume refused; nothing saved;
  //                       kept (maybeSaved, canResume false; discard works)
  //   E_HELD_SAVED_WITH_ERRORS on those same sites, the run was saved with
  //                       errors (its ledger row has file_hash NULL): it is
  //                       never saved again from its file. Save as is and
  //                       resume refused; nothing saved; kept (maybeSaved,
  //                       canSave false, canResume false; discard works)
  // A held save that commits with errors answers { ok: true, savedWithErrors:
  // true, message, shared? }: plain words, no errors, no counts; kept.
  //
  // CREDS_* never return or accept a password ACROSS THIS BOUNDARY except
  // CREDS_SAVE's explicit payload (renderer-initiated manual save); status
  // exposes only { saved, username }. Storage is safeStorage-encrypted under
  // secret-store capture:<platform> namespaces.
  // ---------------------------------------------------------------------------
  CAPTURE: Object.freeze({
    OPEN:         'capture:open',         // (accountId, platform, themeVars?, { resume }?) → { ok, runId, resumed? } | { ok:false, code, error, held? } | { error }
    CLOSE:        'capture:close',        // () → { ok }
    STATUS_GET:   'capture:status:get',   // () → CaptureStatus | null
    IMPORT:       'capture:import',       // ({ runId }) → { ok, imported, updated, skipped, errors, alreadyImported? } | { error }
    STATUS:       'capture:status',       // main → renderer: CaptureStatus (push; also { state:'closed' } on teardown)
    CREDS_SAVE:   'capture:creds:save',   // ({ platform, username, password }) → { ok } | { error, code? }
    CREDS_CLEAR:  'capture:creds:clear',  // (platform) → { ok } | { error }
    CREDS_STATUS: 'capture:creds:status', // (platform) → { available, saved, username }
    HELD_LIST:    'capture:held:list',    // () → HeldRun[] (newest first; writes no row; may remove a saved run's file and set damaged files aside)
    HELD_SAVE:    'capture:held:save',    // ({ accountId, platform }) → { ok, imported, updated, skipped, errors, shared? } | { ok:true, savedWithErrors:true, message, shared? } | { ok:false, code?, error, held? }
    HELD_DISCARD: 'capture:held:discard', // ({ accountId, platform }) → { ok, removed } | { ok:false, code, error }
  }),

  // ---------------------------------------------------------------------------
  // MEDIA — main-process image proxy. TikTok/Instagram CDN covers block
  // hotlinking from the renderer, so main fetches the remote image, caches a
  // downscaled variant on disk (sha1(url) keyed) as an addressable
  // `sa-cover://<sha1>` resource for painting, and also returns a
  // self-contained base64 data URL for callers that need the bytes inline
  // (e.g. export/report). Fetch failures never throw to the renderer — they
  // come back as { error }.
  // ---------------------------------------------------------------------------
  MEDIA: Object.freeze({
    COVER:            'media:cover',         // (url) → { key, coverUrl?: 'sa-cover://<sha1>', dataUrl } | { error }
  }),

  // ---------------------------------------------------------------------------
  // MILESTONES — per-account user-created timeline events (3.5 rewrite, W3).
  // SQLite-native (no JSON source of truth). Artist-scoped (account_id FK,
  // ON DELETE CASCADE). NOT persona-scoped. createMilestone is not idempotent —
  // each call mints a new row. Expose as window.api.v2.milestones.*.
  // ---------------------------------------------------------------------------
  MILESTONES: Object.freeze({
    LIST:   'milestones:list',   // (accountId, opts?) → { milestones: Milestone[] }
    CREATE: 'milestones:create', // (accountId, { date, label }) → { ok, milestone } | { error }
    DELETE: 'milestones:delete', // (accountId, id) → { ok, removed } | { error }
  }),

  // ---------------------------------------------------------------------------
  // GOALS — per-account artist goals (3.6 §2 flagship). SQLite-native (migration
  // 029). Artist-scoped (account_id FK CASCADE), NEVER persona-scoped. LIST returns
  // each active/achieved goal enriched with LIVE progress (computeGoalProgress).
  // No UPDATE channel in v1 — change a target by archive + recreate (keeps the
  // baseline contract honest). Expose as window.api.v2.goals.*.
  // ---------------------------------------------------------------------------
  GOALS: Object.freeze({
    LIST:    'goals:list',    // (accountId, opts?) → { goals: GoalProgressResult[], capturable, generatedAt }
    CREATE:  'goals:create',  // (accountId, payload) → { ok, goal } | { error }
    ARCHIVE: 'goals:archive', // (accountId, id) → { ok, archived } | { error }
  }),

  // ---------------------------------------------------------------------------
  // INVESTIGATIONS — saved Explore questions (migration 047). SQLite-native, no
  // JSON source of truth. Artist-scoped (account_id FK CASCADE).
  //
  // A saved investigation is a QUESTION, never an answer: the question-grammar
  // family plus the chip values plus the scope it was asked under (persona,
  // muted platforms, segment). The answer is RE-RUN against the current captures
  // every time the record is opened — that is why the stored record carries no
  // figure, and why the pinned answer on Today is safe to print.
  //
  // The renderer owns the question grammar (screens/explore/families.js); these
  // handlers validate SHAPE only (slug-shaped family, flat string params map),
  // so shipping a sixth family needs no contract or schema change.
  //
  // Expose as window.api.v2.investigations.*.
  // ---------------------------------------------------------------------------
  INVESTIGATIONS: Object.freeze({
    LIST:   'investigations:list',   // (accountId) → { investigations: SavedInvestigation[], generatedAt } (frozen EMPTY on no-DB) — SavedInvestigation = { id, accountId, name, family, params, segment, personaId, personaName, personaMissing, hiddenPlatforms, createdAt, updatedAt }
    SAVE:   'investigations:save',   // (accountId, { name, family, params?, segment?, personaId?, personaName?, hiddenPlatforms?, question? }) → { ok, investigation } | { error }
    RENAME: 'investigations:rename', // (accountId, id, name) → { ok, investigation } | { error }
    DELETE: 'investigations:delete', // (accountId, id) → { ok, removed } | { error }
  }),

  // ---------------------------------------------------------------------------
  // REPORT_COMPOSITIONS — saved Explore › Report compositions (migration 048).
  // SQLite-native, no JSON source of truth. Artist-scoped (account_id FK CASCADE).
  //
  // A saved composition is a DOCUMENT RECIPE, never a document: the picked
  // sections, their per-section parameters, and the composer scope (persona +
  // as-of window). Every figure is RE-RUN at compose/export time — that is why
  // no channel here returns or accepts a stored number, and why an exported PDF
  // can carry an as-of date it actually earned.
  //
  // COMPOSE is the read that turns a recipe into the ordered, bridged,
  // honesty-laden section data the print renderer consumes (canonical arc order,
  // mandatory provenance colophon, typed refusal when nothing is printable). It
  // is NOT an export channel: the finished HTML still goes through the existing
  // EXPORT.SAVE / EXPORT.COPY_LINK machinery, which owns the dialogs, the PDF
  // generator, the SpreadsheetML writer and the export ledger.
  //
  // Expose as window.api.v2.reportCompositions.*.
  // ---------------------------------------------------------------------------
  REPORT_COMPOSITIONS: Object.freeze({
    LIST:    'report-compositions:list',    // (accountId) → { compositions: SavedComposition[], generatedAt } (frozen EMPTY on no-DB) — SavedComposition = { id, accountId, name, sections, preset, personaId, personaName, personaMissing, window, scopeLine, createdAt, updatedAt }
    SAVE:    'report-compositions:save',    // (accountId, { name, sections?, preset?, personaId?, personaName?, window?, scopeLine? }) → { ok, composition } | { error }
    UPDATE:  'report-compositions:update',  // (accountId, id, patch) → { ok, composition } | { error }
    RENAME:  'report-compositions:rename',  // (accountId, id, name) → { ok, composition } | { error }
    DELETE:  'report-compositions:delete',  // (accountId, id) → { ok, removed } | { error }
    CATALOG: 'report-compositions:catalog', // () → { sections: CatalogSection[] } — data only, runs no read
    COMPOSE: 'report-compositions:compose', // (accountId, { compositionId } | { sections, personaId?, window?, name?, preset? }) → { ok, cover, atAGlance, sections, colophon, stats, generatedAt } | { ok:false, refusal } | { error }
  }),

  // ---------------------------------------------------------------------------
  // JOURNAL — the docked Journal panel's notes (migration 056, optimize-16 U10).
  // SQLite-native, no JSON source of truth. Artist-scoped (account_id FK
  // CASCADE), never mixed across artists. A note is the owner's own plain text
  // (≤ 4000 chars) scoped to the artist, a release, a post or a date; it is
  // never a figure. DELETE is a soft delete (deleted_at) — reads exclude it.
  // Validators live in electron/v2/write-models/journal.js.
  //
  // JournalNote = { id, accountId, scopeType: 'artist'|'release'|'post'|'date',
  //   scopeRef: string|null, scopeLabel, scopeMissing, body, pinned, createdAt, updatedAt }
  //
  // Expose as window.api.v2.journal.*.
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // RELEASE_WINDOWS — the owner's own per-release period (migration 059,
  // DESIGN-1.6 decision 19; optimize-16 w1e unit 1.5). SQLite-native,
  // artist-scoped (account_id FK CASCADE), LOCAL-ONLY. A window is a first and
  // a last calendar day plus an optional hashtag; its state (upcoming /
  // running / ended) is derived at read time — it ends itself. SET upserts the
  // release's one live window; CLEAR is a soft clear. Nothing is written on the
  // owner's behalf: the "first 28 days" suggestion is returned by GET and is
  // saved only through SET. Validators: electron/v2/write-models/release-windows.js.
  //
  // ReleaseWindow = { id, releaseRef, releaseTitle, titleWhenSet, releaseFound,
  //   releaseDay, startDay, endDay, hashtag, source, state, days, dayN,
  //   daysLeft, startsInDays, endedDaysAgo, createdAt, updatedAt }
  //
  // Expose as window.api.v2.releaseWindows.*.
  // ---------------------------------------------------------------------------
  RELEASE_WINDOWS: Object.freeze({
    LIST:  'release-windows:list',  // (accountId) → { ok, available, windows: ReleaseWindow[], trackingBegan, today, generatedAt } | { error }
    GET:   'release-windows:get',   // (accountId, releaseRef) → { ok, available, release, window|null, trackingBegan, beforeTracking, suggestion|null, today } | { error }
    SET:   'release-windows:set',   // (accountId, { releaseRef, startDay, endDay, hashtag?, source? }) → { ok, window } | { error }
    CLEAR: 'release-windows:clear', // (accountId, releaseRef) → { ok, cleared } | { error }
  }),

  // ---------------------------------------------------------------------------
  // HIDDEN_SPANS — owner gate G-FB: "Hide {span} on charts" for an account
  // whose early history looks copied (migration 059 chart_hidden_spans).
  // DISPLAY-ONLY: no channel here deletes or writes a reading. HIDE accepts a
  // span only when it equals the copied-history detector's current span for
  // that account (read-models/account-history-read-model.js), and retires
  // (soft) any older live hide of that same account in the same transaction,
  // so one account has at most one live hide; SHOW is a soft un-hide. Stored
  // per workspace (this database), so the workspace export carries it.
  // Expose as window.api.v2.hiddenSpans.*.
  //
  // RELEASE_WINDOWS + HIDDEN_SPANS never throw on a malformed argument (audit
  // fix 2026-09-25): a bad artist id or payload returns { error, code:
  // 'E_INVALID' }. Only a foreign sender frame throws.
  // ---------------------------------------------------------------------------
  HIDDEN_SPANS: Object.freeze({
    LIST: 'hidden-spans:list', // (accountId) → { ok, spans: [{ id, platformKey, fromDay, toDay, reason, detail, hiddenAt }] } | { error }
    HIDE: 'hidden-spans:hide', // (accountId, { platformKey, fromDay, toDay }) → { ok, id, created } | { error }
    SHOW: 'hidden-spans:show', // (accountId, id) → { ok, shown } | { error }
  }),

  JOURNAL: Object.freeze({
    LIST:   'journal:list',   // (accountId, { scopeType?, scopeRef?, from?, to? }?) → { notes: JournalNote[], truncated, generatedAt } (frozen EMPTY on no-DB) | { error }
    CREATE: 'journal:create', // (accountId, { body, scopeType?, scopeRef?, pinned? }) → { ok, note } | { error }
    UPDATE: 'journal:update', // (accountId, id, { body?, pinned?, scopeType?, scopeRef? }) → { ok, note } | { error }
    DELETE: 'journal:delete', // (accountId, id) → { ok, removed } | { error }
  }),

  // ---------------------------------------------------------------------------
  // POST_GROUPS — "which placements are the same creative" (optimize-16 w0-7).
  // Storage is post_group_overrides (migration 055): SQLite-native, LOCAL-ONLY,
  // artist-scoped (account_id FK CASCADE). One live row pins one post to a group;
  // 'solo:<posts.id>' forces a post to stand alone; undo sets undone_at and never
  // deletes. Writes hold LOCK_POST_GROUPS(accountId). Payload validators live in
  // electron/v2/write-models/post-group-overrides.js.
  //
  // SUGGEST is read-only: the ONE shared matcher (electron/v2/read-models/
  // _same-post-match.js — Compare's caption core plus looser suggestion tiers)
  // over the artist's posts that have no live override. A suggestion is never
  // applied until the owner confirms it through CREATE (source
  // 'suggestion-accepted', rulesVersion from SUGGEST).
  //
  // CreativeSuggestion = { suggestionId, postIds, kind: 'same-caption'|
  //   'caption-start'|'similar-caption', confidence: 'high'|'medium'|'review',
  //   spanDays, wasTruncated, reason, platforms, members: [{ postId, platform,
  //   basePlatform, postType, publishedAt, caption, handle, url, coverUrl, views,
  //   likes, comments, capturedAt }] } — each member's own figures, never summed.
  //
  // Write errors are { error, code } with code from the write model's CODES
  // (E_POST_GROUP_*), e.g. E_POST_GROUP_POST_WRONG_ACCOUNT.
  //
  // Expose as window.api.v2.postGroups.*.
  // ---------------------------------------------------------------------------
  POST_GROUPS: Object.freeze({
    SUGGEST: 'post-groups:suggest', // (accountId, { personaId?, postId? }?) → { ok, accountId, rulesVersion, groups: CreativeSuggestion[], manualGroups: [{ groupId, postIds, source }] } | { error }
    CREATE:  'post-groups:create',  // (accountId, { postIds: number[2..50], groupId?, source?: 'manual'|'suggestion-accepted', reason?, rulesVersion? }) → { ok, groupId, postIds, written, unchanged } | { error, code }
    SPLIT:   'post-groups:split',   // (accountId, { postId, reason? }) → { ok, groupId: 'solo:<postId>', postIds, written, unchanged } | { error, code }
    UNDO:    'post-groups:undo',    // (accountId, { postIds: number[1..50] }) → { ok, undone, undoneAt: string|null } | { error, code } — back to automatic grouping; never deletes
    // 1.9 D Content Task 8 (owner approval 2026-11-16): undo an ungroup. Puts back
    // exactly the rows one UNDO set aside (same artist, same group, undone_at =
    // updated_at = undoneAt); clears undone_at and bumps updated_at only. Refused
    // with { ok:false, restored:0, code, error } (plain words, nothing written)
    // when those rows changed since, belong to another artist or were not set
    // aside together (a 'solo:' row is never swept in).
    RESTORE: 'post-groups:restore', // (accountId, { postIds: number[1..50], undoneAt }) → { ok:true, restored } | { ok:false, restored:0, code, error } | { error, code }
  }),

  // ---------------------------------------------------------------------------
  // ATTRIBUTION — release-promo attribution v1 (migration 028,
  // ATTRIBUTION-SPEC.md). SQLite-native, artist-scoped (account_id FK CASCADE),
  // NEVER persona-scoped. Exact word-bounded auto-link + undo toast; manual tag
  // always available; fuzzy review chip is v1.1 (NOT built here — matchType
  // 'fuzzy' is schema-reserved only). Expose as window.api.v2.attribution.*.
  // ---------------------------------------------------------------------------
  ATTRIBUTION: Object.freeze({
    LINKED_POSTS: 'attribution:linked-posts', // (accountId, releaseId) → { links: LinkedPost[] }
    READOUT:      'attribution:readout',      // (accountId, releaseId) → AttributionReadout
    OVERLAY:      'attribution:overlay',      // (accountId, releaseId, { windowStart, windowEnd }) → { overlay: OverlayDot[] }
    PROMO_PILLS:  'attribution:promo-pills',  // (accountId, postIds: number[]) → { pills: { [postId]: PromoPill } }
    SCAN:         'attribution:scan',         // (accountId, { releaseId, marker }) → { ok, linked, matches } | { error }
    LINK:         'attribution:link',         // (accountId, { postId, releaseId }) → { ok, id } | { error }  (manual tag)
    UNDO:         'attribution:undo',         // (accountId, { id }) → { ok, undone } | { error }
  // RELINK removed (2026-08-31 IPC reaping) — census-verified zero renderer callers.
  }),

  // ---------------------------------------------------------------------------
  // COMPARE — on-the-fly cross-post / hashtag-cohort comparison. Read-only, no
  // migration. v1 supports two splits: 'same-post' (cross-platform event matching)
  // and 'hashtag' (cohort A vs B). All matching is done in JS on pre-fetched rows;
  // sort/exclusive/combinePlatforms/overrides are applied client-side in the adapter.
  // Expose as window.api.compare.load(accountId, opts).
  // ---------------------------------------------------------------------------
  COMPARE: Object.freeze({
    LOAD: 'compare:load',          // (accountId, opts?) → { ok:true, data: CompareVM } | { ok:false, error, code }
  }),

  // ---------------------------------------------------------------------------
  // EXPORT_HISTORY — append-only ledger of completed exports (W3). SQLite-native.
  // account_id is nullable (null = workspace-wide export). W5 records exports
  // server-side via recordExport(); the renderer reads via exportHistory.list /
  // exportHistory.get. Expose as window.api.v2.exportHistory.*.
  // ---------------------------------------------------------------------------
  EXPORT_HISTORY: Object.freeze({
    LIST: 'exportHistory:list', // ({ accountId?, limit? }) → { exports: ExportRecord[] }
    GET:  'exportHistory:get',  // (id) → { export: ExportRecord } | { error }
  }),

  // ---------------------------------------------------------------------------
  // EXPORT — real file-generation for the Export screen "Download" buttons (W5).
  //
  // SAVE:      (accountId|null, { kind, format, filename, html?, sheets?, rangeLabel? })
  //            → { success, filePath }  | { success:false, reason:'canceled' } | { error }
  //   kind     : 'report' | 'spreadsheet'
  //   format   : 'pdf'|'web' (report) or 'csv'|'excel'|'google-sheets' (spreadsheet)
  //   filename : safe basename (no path seps); .ext auto-appended
  //   html     : full self-contained HTML doc (required for pdf/web formats)
  //   sheets   : [{ name:string, rows:[[cell,...]] }] (required for csv/excel)
  //   rangeLabel: human-readable date range for the export-history ledger
  //
  // COPY_LINK: (accountId|null, { kind, format, filename, html?, sheets?, rangeLabel? })
  //            → { success, value }  — generates artifact and copies file:// path to clipboard
  //
  // OPEN:      (id) → { success } | { error }  — shell.openPath a recorded export path
  // ---------------------------------------------------------------------------
  EXPORT: Object.freeze({
    SAVE:      'export:save',       // (accountId|null, payload) → { success, filePath } | { success:false, reason:'canceled' } | { error }
    COPY_LINK: 'export:copy-link',  // (accountId|null, payload) → { success, value } | { error }
    OPEN:      'export:open',       // (id) → { success } | { error }
  // ICAL removed (2026-08-31 IPC reaping) — census-verified zero renderer callers.
  }),

  // ---------------------------------------------------------------------------
  // HELP (1.6 B5) — the built-in guide's "Save guide as PDF". The renderer
  // builds the print-layout HTML from its bundled articles; main validates it
  // (electron/help-guide-pdf.js), asks for a destination through the normal save
  // sheet, and renders it with the same offscreen printToPDF path Reports uses.
  // Nothing is recorded in the export ledger: the guide is not a report.
  //   SAVE_GUIDE_PDF: ({ html }) → { success, filePath } | { success:false, reason:'canceled' } | { error }
  // ---------------------------------------------------------------------------
  HELP: Object.freeze({
    SAVE_GUIDE_PDF: 'help:save-guide-pdf',
  }),

  // ---------------------------------------------------------------------------
  // TEXT_SIZE (1.6 B4) — the Customizer's Text size. The window's zoom factor is
  // main-owned (electron/app-menu.js: View menu steps, remembered per display in
  // settings.textZoomByDisplay). The Customizer reads and sets the SAME value:
  //   GET: ()             → { factor, displayId }
  //   SET: ({ factor })   → { success, factor } | { success:false, error }
  //        factor is snapped to the menu's ladder in main. The renderer learns
  //        which display it is on from a window event main dispatches
  //        (sa:display-changed) — that is not a channel.
  // ---------------------------------------------------------------------------
  TEXT_SIZE: Object.freeze({
    GET: 'text-size:get',
    SET: 'text-size:set',
  }),

  // ---------------------------------------------------------------------------
  // INTEGRATIONS — keyless per-release enrichment (3.6 §2). Both store their
  // result in the release's payload_json and return the parsed fields. Odesli is
  // keyless (10 req/min); MusicBrainz requires a User-Agent + a serial 1-req/sec
  // queue (handled in the integration modules). Expose as window.api.v2.integrations.*.
  // ---------------------------------------------------------------------------
  // INTEGRATIONS namespace REMOVED WHOLESALE (2026-08-31 IPC reaping) — its only
  // members (ODESLI_ENRICH + MB_ENRICH) were census-verified to have zero
  // renderer callers, leaving the namespace empty.

  // ---------------------------------------------------------------------------
  // SETUP — shareable workspace setup bundle (accounts + non-secret schedule
  // settings). Intentionally excludes tokens, cookies, and analytics data so a
  // bundle is safe to pass to a coworker.
  // ---------------------------------------------------------------------------
  SETUP: Object.freeze({
    EXPORT:           'setup:export',  // ({ path? }) → { ok, path, accounts } | { error, canceled? }
    IMPORT:           'setup:import',  // ({ path? }) → { ok, created, skipped, settingsPatched } | { error, canceled? }
  }),

  // ---------------------------------------------------------------------------
  // WORKSPACE_TRANSFER — full-workspace backup/restore bundle (zip).
  //
  // Distinct from SETUP.* — which is a lightweight shareable roster. This
  // surface transfers the historical analytics workspace + setup state between
  // machines. Import REPLACES the current workspace (after explicit user
  // confirmation) and intentionally excludes browser sessions, API secrets,
  // AI/cache artifacts, and the local usage-debug log. Browser sessions on
  // the destination machine are preserved across import.
  // ---------------------------------------------------------------------------
  WORKSPACE_TRANSFER: Object.freeze({
    // 2026-09-25 optimize-16 w1e (decision 18, export fidelity): EXPORT takes an
    // optional `{ board }` — the renderer's per-Mac Today layout and pins
    // (localStorage), validated in main and written as board.json. IMPORT
    // returns that board (unknown keys dropped) for the renderer to restore.
    // Audit fixes 2026-09-25: a board that fails its check never blocks the
    // export (boardSkipped names why; the database still exports). IMPORT
    // takes an optional `{ board }` too — THIS Mac's board, written into the
    // optional safety backup so undoing the import brings the layout back.
    EXPORT: 'workspaceTransfer:export', // ({ board? }?) → { ok, path, counts, manifest, boardSkipped: string|null } | { error, canceled? }
    IMPORT: 'workspaceTransfer:import', // ({ board? }?) → { ok, reloadRequired, backupPath?, counts, board: object|null } | { error, canceled? }
  }),

  // ---------------------------------------------------------------------------
  // ACTIVITY — main → renderer push when any scrape run starts/finishes
  // ---------------------------------------------------------------------------
  ACTIVITY: Object.freeze({
    UPDATE:           'activity:update',       // main → renderer: { reason, runId?, at }
  }),

  // ---------------------------------------------------------------------------
  // HEALTH — collection & system health screen (release 3.6, migration 013).
  //
  // V2.HEALTH_LOAD:
  //   ({ accountId?, filter?, limit? }) → HealthVM (full data contract per
  //   HEALTH-SCREEN-DESIGN.md; sessions + connections injected live by handler).
  //   filter: 'all'|'failures'|'imports'|'system'. limit: 1–500 (default 100).
  //
  // HEALTH_CHECK_RUN:
  //   () → { startedAt, finishedAt, probes: ProbeResult[] }
  //   Runs all 15 diagnostics probes (file reads only; nothing scraped).
  //   ProbeResult: { id, label, status:'pass'|'warn'|'fail'|'skip', codes, message, detailJson }
  //
  // V2.HEALTH_ACK_EVENTS:
  //   ({ ids: string[] }) → { ok, changed } | { error }
  //   Acknowledges specific health_events rows. ids cap 200.
  //
  // V2.OUTBOX_DEAD_LETTERS:
  //   ({ limit? }) → { rows: DeadLetterRow[] } | { error }
  //   Stage 2.11 (`docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md` rule 6): the
  //   sync outbox's dead-letter READ surface. Enumerates operations that
  //   exhausted their bounded retry (`electron/v2/sync/outbox.js`), newest
  //   first. limit: 1-500 (default 100). DeadLetterRow: { operationId,
  //   tableName, rowId, opKind, attemptCount, lastError, firstAttemptAt,
  //   lastAttemptAt, deadLetteredAt, createdAt, recoveryCount }. recoveryCount
  //   (Round-2 ruling N2) is the additive count of crash-recovery redeliveries
  //   this operation went through — separate from attemptCount, which counts
  //   only actual delivery attempts. Read-only — this stage adds no
  //   acknowledge/retry mutation channel; dead-lettered rows are never
  //   deleted.
  //
  // V2.SYNC_STATUS:
  //   () → SyncStatus | { error }
  //   OS-P4.5: the sync engine's state, READ-ONLY. Takes NO arguments — the
  //   handler refuses any, fail-closed, because there is nothing a renderer
  //   could legitimately parameterize about a device's own engine state and an
  //   accepted-but-ignored argument is how a future caller learns a wrong
  //   contract. SyncStatus: { role:'admin-writer'|'pull-only', deviceId,
  //   adminWriterDeviceId, orgId, outbox:{ pending, in_flight, acked,
  //   dead_letter }, deadLetters, watermark, pullCursor, receipts, quarantined,
  //   lastRun: SyncRunSummary|null, error: {code,detail}|null }. `lastRun` is
  //   in-memory only and resets with the main process.
  //
  // V2.SYNC_RUN_ONCE:
  //   () → SyncRunSummary | { error }
  //   Triggers exactly ONE cycle on the main-process driver singleton: one push
  //   half then one pull half. Takes NO arguments — in particular NO renderer-
  //   supplied endpoint, key, token, org or device identity. The driver is
  //   built in the main process from the app's own database, relay config and
  //   cloud session; a renderer that could name any of those could point the
  //   device's publications at a cloud of its choosing.
  //   SyncRunSummary: { startedAt, finishedAt, role, deviceId, orgId,
  //     push: <drain summary> | { outcome:'skipped', skipped: CODE, detail }
  //                           | { outcome:'failed',  failed:  CODE, detail },
  //     pull: <pull summary>  | (same two marker shapes) }
  //   READ `outcome` FIRST, never `skipped`: a drain summary carries its OWN
  //   numeric `skipped` (rows refused locally before the network), so only
  //   `outcome === undefined` means "this half ran".
  //   A pull-only device SKIPS the push half (typed `E_SYNC_DEVICE_PULL_ONLY`)
  //   and still pulls — that is the §D device-role model, not a degradation. A
  //   device with no live cloud session skips BOTH halves with
  //   `E_SYNC_NO_SESSION`; that is a summary, never an exception. NO cadence is
  //   implied: the driver holds no timer and the caller decides when to run.
  //
  // V2.FIXES_DELETE_RELEASES:
  //   ({ accountId, releaseIds: string[] }) → { ok, removedReleases, removedPoints } | { error }
  //   Destructive — quiesced via withAccountQuiesced. Requires backup. Cap 100.
  //
  // V2.FIXES_DELETE_PITCH_ROWS:
  //   ({ accountId, pitchIds: number[] }) → { ok, removed } | { error }
  //   Destructive — quiesced via withAccountQuiesced. Requires backup. Cap 100.
  //
  // V2.FIXES_REASSIGN_PITCH_ROWS:
  //   ({ fromAccountId, toAccountId, pitchIds: number[] }) → { ok, moved } | { error }
  //   Destructive — both accounts quiesced under the owner-tool mutex (team/owner-tool-lock). Requires backup. Cap 100.
  // ---------------------------------------------------------------------------
  // HEALTH — KEPT at the 2026-08-31 reaping. CHECK_RUN has no renderer CALLER
  // today, but that is a deliberate, documented deferral rather than death: the
  // 15-probe engine (electron/health/diagnostics.js) is live, and the Settings
  // diagnostics panel explains at length (SD-U73-2, see
  // renderer/social/screens/settings/sections/diagnostics.js) that the "Run
  // diagnostics" button is intentionally not drawn until the four-band routing
  // contract is decided. Reaping it would delete a working capability with an
  // open plan, so it stays.
  HEALTH: Object.freeze({
    CHECK_RUN: 'health:check:run', // () → { startedAt, finishedAt, probes }
  }),

  // ---------------------------------------------------------------------------
  // SHEETS — Google Sheets sync (Bug 6.6). Idempotent upserts of the
  // dashboard snapshot into a service-account-authenticated spreadsheet.
  // ---------------------------------------------------------------------------
  SHEETS: Object.freeze({
    LOAD_CONFIG:      'sheets:load-config',     // () → { serviceAccountJsonPath, spreadsheetId, autoSyncEnabled, autoSync (alias for renderer) }
    SAVE_CONFIG:      'sheets:save-config',     // (cfg) → { ok } | { error }
    TEST_CONNECTION:  'sheets:test-connection', // () → { ok, title, tabs, serviceAccountEmail } | { error }
    SYNC:             'sheets:sync',            // (accountId | null) → { ok, results } | { error }
    AUTO_SYNC_TOGGLE: 'sheets:auto-sync-toggle',// (enabled: bool) → { ok } | { error }
    // 2026-09-25 optimize-16 w1e (additive, READ-ONLY): the first-sync dry run
    // (electron/sheets-sync.js previewSheetsSync). Builds exactly what SYNC
    // would write and returns only counts — no network, no writer, no rows
    // written. Settings › "Sync now" shows it in the confirm before any write.
    PREVIEW:          'sheets:preview',         // (accountId | null) → { ok, tabs: [{ name, rowCount, blankRows }], postViews: [{ name, tables, posts }], problems[], warnings[], generatedAt } | { error }
  }),

  // ---------------------------------------------------------------------------
  // CREATIVE — local-lab video / creative analysis of individual posts.
  //   * POST_GET returns the merged analysis + latest job state for a post
  //   * POST_ENQUEUE queues a new analysis (ignored if one is already in flight)
  //   * JOB_CANCEL aborts a running/queued job
  //   * JOBS_LIST returns recent jobs for an account (UI history)
  //   * PROGRESS fires main → renderer on every state change of any job
  // Raw downloaded videos are NEVER persisted — only JSON analysis payloads.
  // ---------------------------------------------------------------------------
  CREATIVE: Object.freeze({
    POST_GET:         'creative:post:get',       // ({ postId }) → { analysis, activeJob, lastJob } | { error }
    POST_ENQUEUE:     'creative:post:enqueue',   // ({ postId | canonicalKey | accountId,platformKey,externalPostId }, overrides?) → { ok, jobId, reused? } | { error, code? }
    JOB_CANCEL:       'creative:job:cancel',     // ({ jobId }) → { ok }
  // JOBS_LIST removed (2026-08-31 IPC reaping) — census-verified zero renderer callers. The rest of the CREATIVE namespace stays live.
    PROGRESS:         'creative:progress',       // main → renderer: { type, jobId, postId, accountId, status, stage?, percent?, message?, at }
    // Embedded model management (Gemma 4 E4B GGUF + vision projector). The
    // creative pipeline cannot run until the user accepts and installs this
    // bundle; the renderer surfaces the prompt the first time analyze is
    // requested.
    MODEL_STATUS:     'creative:model:status',     // () → { installed, status, weightsBytes, mmprojBytes, totalBytes, errorMessage? }
    MODEL_INSTALL:    'creative:model:install',    // () → { ok } | { error }
    MODEL_CANCEL:     'creative:model:cancel',     // () → { ok } | { error }
    MODEL_UNINSTALL:  'creative:model:uninstall',  // () → { ok } | { error }
    MODEL_PROGRESS:   'creative:model:progress',   // main → renderer: full status object on every state change
  }),

  // ---------------------------------------------------------------------------
  // AI — REMOVED 2026-08-31 (owner ruling: "by AI, I mean LLM").
  //
  // The entire local-LLM subsystem (electron/ai/**, ~5,562 LOC: llama-cpp
  // engine, chat, model pull/delete/unload, LoRA adapters, report specs,
  // prompt templates, guardrails, response cache) was deleted, along with all
  // 32 `ai:*` channels and their preload mirrors. It will be rebuilt from
  // scratch at the planned intelligence wave; the `ai:` namespace is
  // deliberately left EMPTY so that rebuild starts clean.
  //
  // One capability survived the removal because it was never LLM work:
  // statistical anomaly detection (z-score / percent-change over the owner's
  // own scraped snapshots). It moved to INSIGHTS below.
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // INSIGHTS — statistical (NON-LLM) signal detection
  //
  // GET_ANOMALIES was `ai:get-anomalies` until the 2026-08-31 LLM removal. The
  // math never involved a language model: z-score flagging (threshold 2.0), a
  // flat-baseline percent-jump fallback, and follower-provenance regression
  // detection, computed in electron/insights/anomaly-detection.js from the
  // account's own snapshot history. It was renamed out of the `ai:` namespace
  // so the name stops implying an LLM produced it.
  //
  // Suppressed (returns []) when settings.scrapingAlertDrop === false.
  // ---------------------------------------------------------------------------
  INSIGHTS: Object.freeze({
    GET_ANOMALIES:       'insights:get-anomalies',     // (accountId) → Anomaly[]
  }),

  // ---------------------------------------------------------------------------
  // ANALYTICS — scraping accuracy review queue (W2, flag-rounded toggle)
  //
  // LIST_ROUNDED returns unconfirmed entries where followers_source is
  //   'rounded' or 'og_likes', cross-referenced against settings.roundedConfirmed.
  //   Shape: { items: Array<{ accountId, platform, followers, followers_source, scraped_at }> }
  //
  // CONFIRM_ROUNDED marks an entry confirmed (writes only the roundedConfirmed
  //   sub-key via store.savePartialSettings — atomic, does not clobber concurrent
  //   writes to other settings keys). Takes { accountId, platform }.
  //   Shape: { ok: boolean } | { error: string }
  // ---------------------------------------------------------------------------
  // KEPT at the 2026-08-31 reaping. Neither channel has a renderer CALLER yet,
  // but the feature they serve is live and user-visible: Settings → Collector
  // exposes the `scrapingFlagRounded` toggle
  // (renderer/social/screens/settings/sections/collector.js:449,749), and these
  // two channels are that toggle's ONLY consumers. Reaping them would leave the
  // owner a switch that does nothing — the dead-affordance failure this
  // codebase explicitly forbids.
  ANALYTICS: Object.freeze({
    LIST_ROUNDED:    'analytics:list-rounded',    // (accountId) → { items: RoundedItem[] }
    CONFIRM_ROUNDED: 'analytics:confirm-rounded', // ({ accountId, platform }) → { ok } | { error }
  }),

  // ---------------------------------------------------------------------------
  // CONNECTIONS — OAuth connector status + management (WU-B11, TRACK-B §5).
  //
  // ConnectionStatus DTO (the ONLY shape that crosses IPC — NO raw secrets):
  //   { platform, accountId, connected: bool, expiresAt: number|null,
  //     lastError: string|null, scopes: string[], lastPolledAt: number|null }
  //
  // CRITICAL: no accessToken / refreshToken / systemUserToken / clientSecret
  //   field ever appears in any response from these channels. That masking
  //   guarantee is enforced by the DTO shape, NOT by a redact allowlist
  //   (TRACK-B §2.2; §8 shared criterion 9).
  //
  //   lastError is ALWAYS a typed code string (e.g. 'meta_token_invalid',
  //   'yt_reauth_required') — never raw provider text / WWW-Authenticate headers
  //   (some 401 bodies echo the submitted token; TRACK-B §2.4 S4).
  // ---------------------------------------------------------------------------
  CONNECTIONS: Object.freeze({
    LIST:       'connections:list',       // ()                           → ConnectionStatus[]
    STATUS:     'connections:status',     // (platform, accountId)        → ConnectionStatus
    CONNECT:    'connections:connect',    // (platform, accountId)        → { started: true } | { error }
    RECONNECT:  'connections:reconnect',  // (platform, accountId)        → { started: true } | { error }
    DISCONNECT: 'connections:disconnect', // (platform, accountId)        → ConnectionStatus
    META_SAVE:    'connections:meta:save',    // ({ assetId, token, igUserId?, pageId? }) → ConnectionStatus | { error }
    CLIENT_SAVE:  'connections:client:save',  // ({ platform, clientId, clientSecret }) → ConnectionStatus | { error }
    // Phase C — Meta OAuth (loopback + PKCE, system browser, token-free IPC)
    META_OAUTH_START:  'connections:meta:oauth:start',  // ({ platform, accountId }) → { flowId } | { error }
    META_OAUTH_PAGES:  'connections:meta:oauth:pages',  // ({ flowId }) → { pages:[{pageId,name,hasIg,igUsername}] } | { error }
    META_OAUTH_SAVE:   'connections:meta:oauth:save',   // ({ flowId, pageId, accountId }) → ConnectionStatus | { error }
    META_OAUTH_CANCEL: 'connections:meta:oauth:cancel', // ({ flowId }) → { ok: true }
    // TikTok Login Kit OAuth (loopback + PKCE, system browser, single-step)
    TIKTOK_OAUTH_START:    'connections:tiktok:oauth:start',    // ({ accountId, fixedPort?, platformKey? }) → { flowId } | { error } — platformKey ('tiktok' | 'tiktok_<n>') names the artist's platform row being connected, so a second persona keeps its own open_id (2026-09-01)
    TIKTOK_OAUTH_COMPLETE: 'connections:tiktok:oauth:complete', // ({ flowId }) → { openId } | { error }
    TIKTOK_OAUTH_CANCEL:   'connections:tiktok:oauth:cancel',   // ({ flowId }) → { ok: true }
  }),

  // SYNC (1.7 edition sync) -- the edition service's renderer surface. Distinct
  // from the retired v2:sync:* observation drain. All three invokes answer a
  // typed result and never reject; with settings.editionSync off they answer
  // the honest "off" shape / { status:'skipped', reason:'edition_sync_off' }.
  SYNC: Object.freeze({
    EDITION_STATUS:  'sync:edition-status',  // () → { role, publisher, receiver, heartbeat } (service.status() verbatim; role:'off' + null halves when the service is not running)
    PUBLISH_NOW:     'sync:publish-now',     // () → publisher result { status, ... } (writer only; the service refuses otherwise with a typed result)
    CHECK_NOW:       'sync:check-now',       // () → receiver result { status, ... } (reader only)
    EDITION_CHANGED: 'sync:edition-changed', // main → renderer: sent after an apply, a publish or a state change; payload is { at }
    // fix16 w-ipc: the reader's two recovery choices. Both refuse while a sweep
    // or an apply runs, keep a backup first, and answer { ok, error, backupPath }.
    RELEASE_DEMOTION_HOLD: 'sync:release-demotion-hold', // () → { ok, error, backupPath } — "Use the team's data": drop the held local rows (backup kept) and receive the team's editions
    RESET_PARTITION:       'sync:reset-partition',       // ({ partition: 'org' | 'artist:<uuid>' }) → { ok, error, backupPath } — "Replace this Mac's data with the team's" for one partition
    // PLAN-TEAM-SYNC U9 (owner's Mac only, Settings › Team): publish this Mac's
    // history as the first shared copy of every artist × service the team server
    // has none of. ({ mode: 'plan' | 'run' | 'progress' }) →
    //   plan:     { ok, items:[{ accountId, artist, service, rows, state:'missing'|'shared'|'no_artist' }], missing, shared, rows } — dry run, nothing sent
    //   run:      { ok, text, published, already, empty, failed:[{ artist, service, code, reason }], stopped,
    //               cutover:{ done, already, reason }|null, cutoverText } — idempotent (a second run publishes nothing);
    //               release 18: the team cutover is recorded only after a run with zero failed partitions
    //               (cutover.reason: refused | incomplete | not_saved | write_active | changed | unverified)
    //   progress: { ok, progress:{ state, done, total, current:{ artist, service, label }|null, result } }
    // Refusals { ok:false, code, message }: E_SEED_SYNC_OFF, E_SEED_FLAGS_OFF, E_SEED_NOT_CONNECTED, E_SEED_SIGNED_OUT,
    // E_SEED_NOT_WRITER, E_SEED_SERVER_NOT_READY (0012/0013 absent), E_SEED_OFFLINE, E_SEED_BUSY, E_SYNC_BUSY,
    // E_SEED_WRITE_ACTIVE (an unleased sweep, write or capture window of this Mac is still running).
    SEED_SERVICE_HISTORY:  'sync:seed-service-history',
    // ---- Sync safety net (release 18, wave 0: channels reserved; the handlers in
    // electron/ipc/sync-{debug,health,restore,flags}-handlers.js answer
    // { ok:false, code:'E_NOT_READY', message } until the later waves land).
    // Every one validates the sender, never throws across the bridge, and
    // answers a typed { ok, code?, message? } result. No path, token or key
    // ever crosses the bridge in either direction.
    //
    // () → { ok:true, at, role, heartbeat, appVersion, leases:{ mine, team },
    //        partitions:[{ partition, kind:'org'|'base'|'service',
    //                      published:{ seq, contentHash, at, serverSeq, lastError }|null,
    //                      received:{ seq, appliedAt, lastError }|null }],
    //        pending:{ publisher, servicePublisher, bundleJournal },
    //        holds, shrinkWarnings, verifyFailures, declined, preApply, flags (each null when unknown),
    //        errors:[{ at, kind, code, partition, seq, detail, words }] (newest last, at most 50),
    //        journal (the same list), unavailable:[source names] }
    //      | { ok:false, code }   READ-ONLY (sync-debug-handlers -> v2/sync/sync-debug.js).
    //      Partition keys are the only identifiers; no id, label, path or key.
    DEBUG_SNAPSHOT:  'sync:debug-snapshot',
    // ({ partition }) → { ok:true, partition, seq, checking:true } | { ok:false, code:'E_NOT_FOUND'|'E_BAD_ARGUMENT'|'E_NO_SYNC'|..., message }
    // Reader: take the team's smaller update that the shrink check set aside
    // (E_EDITION_SHRINK); a check starts at once and applies it (pre-apply copy first).
    SHRINK_ACCEPT:   'sync:shrink-accept',
    // ({ partition }) → { ok:true, partition, kept:true } | { ok:false, code, message }
    // Reader: keep this Mac's current numbers; the smaller team update stays set aside.
    SHRINK_KEEP:     'sync:shrink-keep',
    // ({ partition }) → { ok:true, partition, queued:true } | { ok:false, code, message }
    // Writer: share a partition (or 'bundle:<change id>') the shrink check held back
    // (E_EDITION_SHRINK_LOCAL) once; a share starts at once and records the choice
    // in the signed fingerprint (shrink_ack).
    PUBLISH_ANYWAY:  'sync:publish-anyway',
    // ({ partition } | { serverKey }) → { ok:true, partition, cleared, checking } | { ok:false, code, message }
    // Reader: apply after all an update this Mac set aside after a restore of a
    // "Before team update" copy (E_EDITION_DECLINED): the declined head is
    // forgotten and a check starts at once (a new pre-apply copy first).
    APPLY_DECLINED:  'sync:apply-declined',
    // ({ force? }) → { ok:true, at, day, verdict:'count_drift'|'hash_drift'|'missing'|'behind'|'local_change'|'match'|null,
    //      posted:{ ok, rows, at?|code? }, role, unmatched, skipped, worker:{ threadId }, cached?:true,
    //      partitions:[{ partition, serverKey, verdict, agree:boolean,
    //        writer:{ deviceLabel, role, seq, headSeq, rows, fingerprint }|null,
    //        readers:[{ deviceLabel, seq, verdict, rows, fingerprint }],
    //        local:{ role, seq, rows, fingerprint }|null, team:{ rows, fingerprint }|null }] }
    //      | { ok:false, code, message }   (E_NOT_READY, E_IDENTITY_NO_SESSION, E_XCHECK_*)
    // The daily cross-check of this Mac's counts with the team's (sync-health-handlers,
    // v2/sync/crosscheck). Without force: the cached answer of today's run
    // (E_XCHECK_NOT_RUN before it ran); { force:true } runs it now (posts this Mac's counts).
    CROSSCHECK:      'sync:crosscheck',
    // () → { ok:true, source, fetchedAt, updatedAt, lastError, flags:{ ...the team's switches }, active:[names],
    //      paused:{ code, reason }|null, shrinkMode:'warn'|'enforce', verifyMode:'warn'|'enforce',
    //      capturePaused:boolean, autoUpdatePaused:boolean, diagUploadAllowed:boolean,
    //      appVersion, minAppVersion, versionBehind:boolean, crosscheck:true, journal:true, team }
    //      | { ok:false, code, message }   (E_NOT_READY, E_FLAGS_SNAPSHOT)
    // READ-ONLY: the team's reduce-only safety switches as main resolved them
    // (sync-flags-handlers, v2/sync/org-flags snapshot()).
    FLAGS:           'sync:flags',
  }),

  // TEAM_CAPTURE (PLAN-TEAM-SYNC U8) — the renderer's READ of who is running
  // which streaming capture (§5.5). Read-only: starting a capture stays
  // CAPTURE.OPEN. Default OFF (SA_TEAM_CAPTURE=1): off, STATUS answers
  // { ok:true, enabled:false } and the UI is unchanged. DTOs carry display
  // names, device labels, artist names and times only (no lease id, no fence).
  TEAM_CAPTURE: Object.freeze({
    STATUS:     'team-capture:status',     // ({ refresh? }) → { ok, enabled, available, services:{ spotify|apple|amazon|pandora: { holder:{ user, device, artist, startedAt, lastBeatAt, isMe, reorganising }|null, lastRun:{ user, artist, endedAt }|null } }, fetchedAt, error, mine }
    WATCH:      'team-capture:watch',      // ({ watching }) → { ok, watching } — refresh every 30 s while a surface is visible
    PARTITIONS: 'team-capture:partitions', // () → { ok, enabled, available, partitions:[{ artistId, artist, service, from, at, state, wait:'bundle'|null, waitBy, note }], reorganise:{ changeId, label, state:'sharing'|'unknown'|'shared'|'not_shared', words, detail, artistIds, since }|{ corrupt:true }|null } — U6 receiver's per-partition state ([] until wired) + §5.3b the owner's bundle on this Mac, in words
    CHANGED:    'team-capture:changed',    // main → renderer: { at } after a lease status change
  }),

  // ---------------------------------------------------------------------------
  // TEAM — Team & Devices multi-writer relay sync.
  //
  // Not "sync": sync:* is the CSV/import capture surface. This namespace returns
  // token-free DTOs only; Supabase tokens, DEKs, and private device keys never
  // cross IPC.
  // ---------------------------------------------------------------------------
  TEAM: Object.freeze({
    STATUS:           'team:status',           // () → TeamStatus
    ENABLE:           'team:enable',           // () → { ok, status } | { error, code }
    DISABLE:          'team:disable',          // () → { ok, status } | { error, code }
    SIGN_IN:          'team:signin',           // ({ email, password }) → { ok, status } | { error, code }
    SIGN_OUT:         'team:signout',          // () → { ok, status } | { error, code }
    PAIR_BEGIN:       'team:pair:begin',       // ({ email, mode? }) → { ok, mode, challengeId } | { error, code }
  // PAIR_COMPLETE removed (2026-08-31 IPC reaping) — census-verified zero renderer callers.
    PAIR_SAS_CONFIRM: 'team:pair:sas:confirm', // ({ challengeId, match }) → { ok, status } | { error, code }
    INVITE_CREATE:    'team:invite:create',    // () → { ok, result:{ inviteCode, expiresAt } } | { error, code }
    JOIN_REQUESTS:    'team:join:requests',    // () → { ok, result:[{ joinRequestId, deviceLabel, sas }] } | { error, code }
    JOIN_APPROVE:     'team:join:approve',     // ({ joinRequestId }) → { ok, status } | { error, code }
    JOIN_POLL:        'team:join:poll',        // () → { ok, result:{ paired, waiting, status } } | { error, code }
    UNPAIR:           'team:unpair',           // () → { ok } | { error, code }
    MEMBERS_LIST:     'team:members:list',     // () → { members: TeamMember[] }
    MEMBER_REVOKE:    'team:member:revoke',    // ({ deviceId }) → { ok, members, epoch } | { error, code }
    SYNC_NOW:         'team:sync:now',         // (opts?) → { ok, result } | { error, code }
    COORD_LOAD:       'team:coord:load',       // (opts?) → { freshness, generatedAt, conflicts, basis }
    HEALTH_GET:       'team:health:get',       // () → MeshHealthVM
    // KEPT at the 2026-08-31 reaping. The census listed this as emitter-less,
    // but that was wrong: electron/team/ipc-handlers.js:54 fans every
    // teamController event out to all live windows over this channel (written
    // `C.EVENT`, which is why a `TEAM.EVENT` grep missed it).
    EVENT:            'team:event',            // main → renderer: TeamEvent

    // --- Admin/diagnostics (DESIGN-SPEC §4.9 data side; READ-ONLY v1) -------
    // ADMIN-ONLY. Every handler re-checks resolveLocalRole(db) server-side and
    // returns { error: 'forbidden' } for a 'member' caller — this IS the
    // enforcement boundary (see electron/v2/read-models/_org-role.js header).
    // READ-ONLY v1 LAW: this surface may only VIEW fleet/roster state and
    // REQUEST diagnostic bundles. It must NEVER mutate a remote device's
    // settings and must NEVER trigger remote code execution — a "request diag
    // bundle" round-trip only ever causes the PEER to run its own local,
    // read-only buildDiagBundle() and upload the result.
    ADMIN_FLEET:  'team:admin:fleet',  // () → { ok, devices:[{peerId,label,lastSeen,status,schemaVersion,platformCoverage}] } | { error }
    DIAG_LOCAL:   'team:diag:local',   // () → { ok, bundle: DiagBundle } | { error }  — builds+returns THIS device's own bundle
    DIAG_REQUEST: 'team:diag:request', // ({ peerId }) → { ok, requestId } | { error } | { error:'relay-transport-pending' } — admin asks a peer to upload a bundle (remote transport deferred, see diag-bundle.js header)
    DIAG_LIST:    'team:diag:list',    // () → { ok, bundles:[{ requestId, peerId, generatedAt, status }] } | { error } — received bundles (remote transport deferred)
    DIAG_GET:     'team:diag:get',     // ({ requestId }) → { ok, bundle: DiagBundle } | { error } — received bundle detail (remote transport deferred)
  }),

  // ---------------------------------------------------------------------------
  // 1.6 WAVE-1 READS (optimize-16 w1c, unit 1.9, 2026-09-25; DESIGN-1.6 §8).
  //
  // Every channel below is READ-ONLY: it runs SELECTs on the local database
  // (and, for cover:wells, reads one already-cached local image). None of them
  // writes, fetches, schedules, collects or starts a run. Each handler checks
  // the sender, validates its arguments (an account id must name a live artist
  // in THIS workspace's database; options are bounded, unknown option keys are
  // ignored) and answers { error, code } on any failure — nothing is thrown
  // across the bridge. Codes: E_SENDER (not the app's own window), E_INVALID
  // (malformed argument), E_UNKNOWN_ACCOUNT (well-formed id, no live artist),
  // E_UNKNOWN_RELEASE, E_NO_DB (SQLite unavailable), E_READ (the read model
  // failed). The clock is the main process's wall clock; the renderer cannot
  // move it. Expose as window.api.{briefing, collection, posts, theme, cover}.
  // ---------------------------------------------------------------------------

  // Today's answer-first weekly brief for ONE artist
  // (electron/v2/read-models/weekly-brief-read-model.js, unit 2.1a).
  //   opts = { lastSeen?: ISO instant (the per-artist "last looked"; without it
  //            nothing is marked new), role?: 'writer'|'reader' (presentation
  //            only: a reader gets the one-sentence capture line and no Start
  //            actions; it grants nothing) }
  BRIEFING: Object.freeze({
    WEEKLY: 'briefing:weekly', // (accountId, opts?) → WeeklyBrief ({ ok, reason, accountId, artist, now, nowBasis, week, masthead, coverage, missing[], whatChanged, cards[], alsoUnusual[], moreUnusual, postedThisWeek, steady, needsYou, ledger[], notesGoals }) | { error, code }
  }),

  // Collection truth (electron/v2/read-models/presentation/collection/*, unit
  // 0.13). accountId null/absent = every live artist; a string must name one.
  // Settings (only autoScrapeEnabled, autoScrapeHour, autoScrapePerArtist,
  // teamSyncEnabled, workspaceTimezone) and scheduler-state.json are read in
  // main; no secret crosses.
  COLLECTION: Object.freeze({
    STATUS:   'collection:status',   // (accountId|null, opts?) → { now, nowBasis, artists: [{ accountId, name, cadence, connections[], counts, flags[], health }] } | { error, code }. opts = { appleDemographicsRequired?: boolean (G-APPLE; default true) }
    QUEUE:    'collection:queue',    // (accountId|null, opts?) → { now, nowBasis, items[], … , captureSessions[] } | { error, code }. opts as STATUS
    COVERAGE: 'collection:coverage', // (accountId|null, opts?) → { now, nowBasis, weeks[], caption, dayBasis, artists[] } | { error, code }. opts = { weeks?: 1..26 } | { width?: 320..10000 css px (weeks = floor((w−380)/44), ≤26) }
    LEDGER:   'collection:ledger',   // (accountId|null, opts?) → { now, nowBasis, window: { from, to, weeks }, artists[], umbrella[], signIns[] } | { error, code }. opts = { weeks?: 1..52, from?: 'YYYY-MM-DD', to?: 'YYYY-MM-DD' } (from ≤ to, ≤ 366 days apart; to ≤ today's Central day: one day ahead is clamped to today, later is E_INVALID)
    SCHEDULE: 'collection:schedule', // (accountId|null) → { now, nowBasis, artists[] (outcome sentences from scrape_runs.run_type), warnings[], devices, … } | { error, code }
  }),

  // The one post "vs usual" rule (presentation/post-performance.js, unit 0.14)
  // for the artist's own uploads. Streaming-catalog rows are never judged.
  //   opts = { postIds?: posts.id[1..200] } — those uploads;
  //        | { groups?: posts.id[][] (≤100 groups of 1..50, ≤500 ids) } — each
  //          group also answers groupPerformance (lead, best, first,
  //          needsAttention);
  //        | { recent?: 1..200 } — the N most recently published uploads
  //          (default 30 when neither postIds nor groups is given);
  //   plus platform?: string[≤24] (narrows which uploads are JUDGED, never the
  //   peers) and asOf?: 'YYYY-MM-DD' | ISO instant (no capture after it).
  //   `missing` lists requested ids that are not this artist's live uploads
  //   (another artist's, deleted, unknown, or a streaming-catalog row), and
  //   `missingReasons` says why for each ({ postId, reason: 'not found for this
  //   artist' | 'deleted' | 'not a live upload' | 'not on the requested
  //   platforms' }): absent, never a zero, never silently dropped.
  POSTS: Object.freeze({
    PERFORMANCE: 'posts:performance', // (accountId, opts?) → { ok, accountId, rule, asOf, results[], groups: GroupPerformance[]|null, missing: number[], missingReasons: [{ postId, reason }] } | { error, code }
  }),

  // G-RT (adopted): macOS Reduce Transparency / Increase Contrast from
  // Electron nativeTheme (prefersReducedTransparency,
  // shouldUseHighContrastColors). A value the OS does not report is null,
  // never false. The push fires on nativeTheme 'updated' only when one of the
  // two values actually changed. `reduceTransparency` / `increaseContrast` are
  // the same two values under the names renderer/social/theme.js reads.
  THEME: Object.freeze({
    A11Y:         'theme:a11y',         // () → { reducedTransparency: boolean|null, increasedContrast: boolean|null, reduceTransparency, increaseContrast }
    A11Y_CHANGED: 'theme:a11y:changed', // main → renderer: the same object (push-only)
  }),

  // G-AMB (adopted): two dominant OKLab hue wells of ONE release's cover, read
  // from the already-cached small cover (userData/cover-cache-small/<sha1>),
  // DESIGN-1.6 §2.3 (SP/design/glass/wells.py): 48×48, discard C<.04, L<.25,
  // L>.95, 24 chroma-weighted 15° hue bins, top two ≥45° apart; a well's hue is
  // its bin's chroma-weighted mean, its chroma the bin's median. NEVER fetches:
  // a cover not yet cached answers wells:null, reason 'no_cached_cover'. Hue
  // hygiene is the renderer resolver's (components/ambient.js), so the raw
  // wells come back, then the next non-empty bins as `candidates` (in weight
  // order, wells first, at most 8). Decoded results (wells or 'no_colour') are
  // cached in memory by cover sha1; 'no_cached_cover' and 'undecodable' never are.
  COVER: Object.freeze({
    WELLS: 'cover:wells', // (releaseId) → { ok, releaseId, key|null, wells: [{ h, c, share }]|null, candidates: [{ h, c, share }], reason: null|'no_artwork'|'no_cached_cover'|'undecodable'|'no_colour' } | { error, code }
  }),

  // w2b2 u211 (2026-09-25): notification / menu-bar click-through. main →
  // renderer PUSH-ONLY (no handler): electron/menubar/index.js sends
  // { artistId: string|null, route: string } when a Mac notification or a
  // menu-bar artist row is clicked; the renderer forwards it to the window
  // sa:open-artist-at event (app.js openArtistAtTarget: switch artist with
  // the per-artist reset, then navigate; a reader never lands on a
  // writer-only screen).
  NAV: Object.freeze({
    OPEN_ARTIST_AT: 'nav:open-artist-at', // main → renderer: { artistId, route } (push-only)
    // 2026-09-27 optimize-16 w2c: native application menu (electron/app-menu.js)
    // commands with no navigation shape. main → renderer PUSH-ONLY (no
    // handler): { command: 'room-view' | 'shortcuts' | 'questions' }. Go › items reuse
    // OPEN_ARTIST_AT above ({ artistId: null, route, seg?, section? }).
    MENU_COMMAND: 'nav:menu-command', // main → renderer: { command } (push-only)
  }),

  // ── 1.7 UI (UI-17-BUILD-PLAN §1, unit U0b) ─────────────────────────────────
  // Handlers live in per-domain modules under electron/ipc/ (calendar, files,
  // history, digest), registered from ipc-handlers.js. Every handler validates
  // the sender, validates its args and never throws across IPC: an engine
  // fail(msg, code) answers { ok:false, error, code, ...extra }. A channel
  // answers { ok:false, code:'E_NOT_READY' } only while the engine it needs is
  // not initialised (e.g. before the DB opens). Events, calendar, tasks and files are
  // LOCAL_ONLY (each Mac keeps its own) and allowed on reader Macs; only the
  // history import writes refuse on a reader.

  // Calendar (U1): the cross-artist event calendar, Google Calendar read-only.
  CALENDAR: Object.freeze({
    LOAD:              'calendar:load',              // ({ from, to, accountIds?, layers?, countFrom?, countTo? }) → loadEventCalendar shape { layers[{key,on,count,inReports,connected,detail}], windows[], days{} }
    DAY_POSTS:         'calendar:day-posts',         // ({ day, accountIds? }) → { available, day, posts[], more }
    STATUS:            'calendar:status',            // () → { available, connected, sources[], needsReauth, kindsTicked, lastReadAt, configured }
    READ:              'calendar:read',              // ({ force? }) → { ok, skipped?: 'fresh'|'not-connected'|'not-configured', results[], candidates }
    CONNECT:           'calendar:connect',           // () → { ok, accountEmail, sources } | { ok:false, code: 'gcal_not_configured'|'gcal_scope_mismatch'|'gcal_no_refresh_token'|timeout }
    DISCONNECT:        'calendar:disconnect',        // ({ accountEmail }) → { ok } (forgets the refresh token; sources stay, unticked)
    SOURCE_SET:        'calendar:source-set',        // ({ sourceId, enabled?, kind?, accountId?, timeZone?, displayName? }) → { ok, source, remapped }
    TITLE_RULES:       'calendar:title-rules',       // () → { rules:[{ phrase, accountId }] }
    TITLE_RULES_SET:   'calendar:title-rules-set',   // ({ rules:[{ phrase, accountId }] }) → { ok, remapped }
    LISTING_PAGES:     'calendar:listing-pages',     // () → { pages, billedAs }
    LISTING_PAGES_SET: 'calendar:listing-pages-set', // ({ pages:{ [accountId]:{ songkick?, bandsintown?, allevents? } }, billedAs:{ [label]: accountId } }) → { ok, pages, billedAs } (plan §1.1 lists { pages, billedAs }; ok added so a refusal has the same shape)
  }),

  // Events (U1): shows, milestones, holds; owner rows and Google rows.
  EVENTS: Object.freeze({
    LIST:               'events:list',               // ({ from, to, accountIds?, layers?, types?, holds? }) → { available, events[view] }
    GET:                'events:get',                // ({ id }) → view + { links, listings, contacts, provider, providers, members, mergedNotes }
    CREATE:             'events:create',             // (draft) → { ok, event, candidates }
    UPDATE:             'events:update',             // ({ id, ...patch }) → { ok, event } (time/status stay Google's)
    HIDE:               'events:hide',               // ({ id }) → { ok }
    RESTORE:            'events:restore',            // ({ id }) → { ok }
    DELETED:            'events:deleted',            // ({ accountIds? }) → { available, events[] }
    CANCEL:             'events:cancel',             // ({ id }) → { ok } | { ok:false, code:'E_PROVIDER_STATUS' } (manual rows only)
    UNCANCEL:           'events:uncancel',           // ({ id }) → { ok } | { ok:false, code:'E_PROVIDER_STATUS' }
    PENDING_DUPLICATES: 'events:pending-duplicates', // ({ from, to, accountIds? }) → { available, pairs[{ day, reason, a, b }] }
    DEDUPE_CANDIDATES:  'events:dedupe-candidates',  // ({ id }) → [{ id, title, venue, centralDay, accountId, reason }]
    MERGE:              'events:merge',              // ({ keepId, dropId, picks? }) → { ok, keepId } | { ok:false, code:'E_PROVIDER_TIME' }
    UNMERGE:            'events:unmerge',            // ({ dropId }) → { ok, keepId, dropId } | { ok:false, code:'E_UNDO_ORDER', undoFirst }
    KEEP_BOTH:          'events:keep-both',          // ({ aId, bId }) → { ok }
    UNDO_KEEP_BOTH:     'events:undo-keep-both',     // ({ aId, bId }) → { ok }
    SET_LISTING:        'events:set-listing',        // ({ eventId, site, done }) → { ok }
    NEXT_UP:            'events:next-up',            // ({ accountId? }) → { available, event } (holds and travel/personal never)
    CHART_MARKERS:      'events:chart-markers',      // ({ accountId, from, to }) → { available, markers[{ day, label, eventId, type }] }
    CONTACTS:           'events:contacts',           // ({ q, limit? }) → { contacts[{ id, name, email, org }] }
    CONTACT_UPSERT:     'events:contact-upsert',     // ({ name, email?, org?, phone? }) → { ok, contact, existing }
    LINK:               'events:link',               // ({ eventId, targetType, targetId, role? }) → { ok }
    UNLINK:             'events:unlink',             // ({ eventId, targetType, targetId, role? }) → { ok }
  }),

  // Tasks (U1): event-linked task metadata over journal notes (kind 'task').
  // Create / edit / done / delete reuse journal:create|update|delete.
  TASKS: Object.freeze({
    TEMPLATES:       'tasks:templates',       // ({ scope, eventId?, eventDay?, releaseDay? }) → [{ id, name, offsetDays, dueDay, alreadyOn, coveredBy }]
    APPLY_TEMPLATES: 'tasks:apply-templates', // ({ eventId, templateIds }) → { ok, created[noteId] }
    FOR_EVENT:       'tasks:for-event',       // ({ eventId }) → { tasks[] }
    OPEN:            'tasks:open',            // ({ accountId?, fromDay?, throughDay?, limit? }) → { tasks[] }
    FLAGGED:         'tasks:flagged',         // ({ accountId? }) → { tasks[] }
    SET_META:        'tasks:set-meta',        // ({ noteId, assigneeRole?, assigneeLabel?, recurrence?, eventId?, offsetDays? }) → { ok, meta } | { ok:false, code:'E_TASK_REPEATS'|'E_TASK_EXISTS' }
    END_SERIES:      'tasks:end-series',      // ({ seriesNoteId, untilDay? }) → { ok }
  }),

  // Files (U2): the files library, intake (drop) and Quick Look. Main
  // re-validates every path; the renderer never reads a file.
  FILES: Object.freeze({
    LIST:              'files:list',              // ({ view, accountId?, includeOrg?, family?, releaseId?, eventId?, type?, collectionId?, cursor?, limit? }) → { ok, items[], total, truncated, sizeBytesSum, nextCursor }
    FACETS:            'files:facets',            // ({ accountId?, includeOrg? }) → { byFamily, needsAttentionByReason, recentlyDeleted, total, org }
    SEARCH:            'files:search',            // ({ q, accountId?, includeOrg?, collectionId?, limit? }) → { name[], text[], tags[], deletedCount, total }
    CARD:              'files:card',              // ({ owner:'release'|'event'|'journal', id }) → { count, byType, byFamily, needsAttention, items }
    COLLECTIONS:       'files:collections',       // (opts) → listCollections shape
    TAGS:              'files:tags',              // (opts) → listTags shape
    VERSIONS:          'files:versions',          // ({ id }) → listVersions shape
    SIMILAR_LIVE:      'files:similar-live',      // (opts) → similarLive shape
    STORAGE:           'files:storage',           // () → storage() + { thumbBytes, thumbs }
    THUMBS:            'files:thumbs',            // ({ ids ≤48 }) → { [id]: dataUrl|null }
    QUICKLOOK:         'files:quicklook',         // ({ id } | { ids:[a,b] }) → { ok } | { ok:false, code }
    OPEN:              'files:open',              // ({ id }) → { ok }
    REVEAL:            'files:reveal',            // ({ id }) → { ok }
    START_DRAG:        'files:start-drag',        // renderer → main SEND (ipcMain.on, no reply): { id }
    GRANT:             'files:grant',             // renderer → main SEND (ipcMain.on, no reply): { path }. Sent only by preload's files.pathOf when webUtils gives a dropped File a path; adds it to this window's dropped set (never exposed as a generic grant)
    EXPAND:            'files:expand',            // ({ paths }) → { files, refused, skipped, tooDeep, truncated }
    STAGE_ALL:         'files:stage-all',         // ({ paths, dropTarget? }) → { ok, staged[], refused[] } | { ok:false, code:'no-space' }
    PROGRESS:          'files:progress',          // main → renderer push-only: { done, total, path? } (stage-all progress; sendFilesProgress in ipc/files-handlers.js)
    STAGE:             'files:stage',             // ({ path, dropTarget?, contractOk? }) → stage result (contract-suspected + by, willRestore, duplicateOf, retargeted, children[])
    WAITING:           'files:waiting',           // () → rows with willRestore
    INTAKE:            'files:intake',            // ({ queueId }) → engine.preview row
    ADD:               'files:add',               // ({ queueId, choice }) → { ok, kind, itemId, undo, branchChanged? }
    ADD_ALL:           'files:add-all',           // ({ ids?, choices }) → { ok, added, failed }
    DISCARD:           'files:discard',           // ({ queueId }) → { ok }
    UNDO_ADD:          'files:undo-add',          // ({ undo }) → { ok } | { ok:false, code:'expired' }
    CORRECT:           'files:correct',           // ({ id, type?, accountId?, ownerScope?, releaseId?, eventId?, displayName? }) → { ok, item }
    ATTACH:            'files:attach',            // ({ id, accountId?, releaseId?, eventId?, ownerScope?, journalDay? }) → { ok }
    DETACH:            'files:detach',            // ({ id, from }) → { ok }
    MOVE:              'files:move',              // ({ ids, accountId }) → { ok, undo }
    UNDO_MOVE:         'files:undo-move',         // ({ undo }) → { ok }
    DELETE:            'files:delete',            // ({ ids }) → { ok }
    RESTORE:           'files:restore',           // ({ ids }) → { ok }
    PURGE_NOW:         'files:purge-now',         // ({ ids, confirm: 2 }) → { ok, purgedVersions }
    REPLACE:           'files:replace',           // ({ itemId, path }) → { ok, versionId }
    COLLECTION_CREATE: 'files:collection-create', // ({ name, parentId? }) → { ok, collection }
    COLLECTION_RENAME: 'files:collection-rename', // ({ id, name }) → { ok }
    COLLECTION_MOVE:   'files:collection-move',   // ({ id, parentId? }) → { ok }
    COLLECTION_DELETE: 'files:collection-delete', // ({ id }) → { ok }
    COLLECTION_RESTORE:'files:collection-restore',// ({ id }) → { ok }
    COLLECTION_ADD:    'files:collection-add',    // ({ collectionId, itemIds }) → { ok }
    COLLECTION_REMOVE: 'files:collection-remove', // ({ collectionId, itemIds }) → { ok }
    TAG:               'files:tag',               // ({ itemId, name }) → { ok, tag }
    UNTAG:             'files:untag',             // ({ itemId, tagId }) → { ok }
    TAG_RENAME:        'files:tag-rename',        // ({ tagId, name }) → { ok }
    TAG_DELETE:        'files:tag-delete',        // ({ tagId }) → { ok }
    PICK:              'files:pick',              // () → { paths } (dialog.showOpenDialog in main)
  }),

  // History import (U3): a spreadsheet of past numbers for one account. ctx
  // (role, writer name) is built in main, never taken from the renderer.
  // commit / undo refuse on a reader Mac ('reader-mac' with the writer's name).
  HISTORY: Object.freeze({
    INSPECT:      'history:inspect',      // ({ path, sheet?, separator? }) → { columns[{ suggested, confidence, why }], remembered, suggestedAccount, signature, fileSha }
    PREVIEW:      'history:preview',      // ({ path, accountId, platformKey, mapping, options? }) → { existing, batch?, counts, planHash, from, to, blankRanges, rowsSample, series, summary }
    COMMIT:       'history:commit',       // ({ path, accountId, platformKey, mapping, options?, planHash }) → { ok, importId, added } | { ok:false, code:'already-imported'|'reader-mac'|'role-unknown'|'nothing-to-import'|'plan-changed' }
    UNDO_PREVIEW: 'history:undo-preview', // ({ importId }) → { plan:{ removed, keptEdited, notesStay, blockedBy? } } (read-only)
    UNDO:         'history:undo',         // ({ importId }) → undoBatch result | { ok:false, code:'undo-partial'|... }
    LIST:         'history:list',         // ({ accountId?, platformKey? }) → { imports[], writerName, canImport }
  }),

  // Friday digest (U11a): frozen weekly snapshots as sent.
  DIGEST: Object.freeze({
    LOAD:         'digest:load',         // ({ digestId? }) → frozen DigestVM
    LIST:         'digest:list',         // () → [{ digestId, sentAt, quiet, count }]
    MARK_SEEN:    'digest:mark-seen',    // ({ digestId, lineIndex }) → { ok }
    SETTINGS:     'digest:settings',     // () → { enabled, day, time }
    SETTINGS_SET: 'digest:settings-set', // ({ enabled, day, time }) → { enabled, day, time }
    OPEN:         'digest:open',         // main → renderer: { digestId } on a notification click (push-only)
  }),
});

module.exports = { CHANNELS };
