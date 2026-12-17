const { contextBridge, ipcRenderer, webUtils } = require('electron');

// NOTE: Sandboxed preloads cannot `require()` sibling files. The CHANNELS
// table below MUST stay in sync with electron/ipc-contract.js — if you add
// or rename a channel there, mirror the change here. Keep the structure
// identical (namespace keys + string values) so the rest of this file that
// reads C.NAMESPACE.CHANNEL keeps working unchanged.
const C = Object.freeze({
  APP: Object.freeze({
    VERSION: 'app:version',
    BUILD_IDENTITY: 'app:build-identity',
    CHANGELOG: 'app:changelog',
    CHECK_UPDATE: 'app:check-update',
    INSTALL_UPDATE: 'app:install-update',
    UPDATER_STATUS: 'app:updater-status',
    SAVE_UPDATE_TOKEN: 'app:save-update-token',
    CLEAR_UPDATE_TOKEN: 'app:clear-update-token',
    LOGIN_ITEM_GET: 'app:login-item:get',
    LOGIN_ITEM_SET: 'app:login-item:set',
    KEEP_AWAKE_GET: 'app:keep-awake:get',
    KEEP_AWAKE_SET: 'app:keep-awake:set',
    RELAUNCH: 'app:relaunch',
  }),
  UPDATE: Object.freeze({
    STATUS: 'update:status',
  }),
  STORE: Object.freeze({
    GET_CORRUPT_WARNINGS: 'store:get-corrupt-warnings',
    ACKNOWLEDGE_CORRUPT: 'store:acknowledge-corrupt',
  }),
  STATUS: Object.freeze({
    LOAD: 'status:load',
    BACKUP_NOW: 'status:backup-now',
    SHOW_STORAGE: 'status:show-storage',
  }),
  BACKUP: Object.freeze({
    LIST: 'backup:list',
    RESTORE: 'backup:restore',
  }),
  DIAGNOSTICS: Object.freeze({
    PREVIEW: 'diagnostics:preview',
    EXPORT: 'diagnostics:export',
    SEND: 'diagnostics:send',
  }),
  CLEANUP: Object.freeze({
    SCAN: 'cleanup:scan',
    RUN: 'cleanup:run',
  }),
  STORAGE: Object.freeze({
    HEALTH: 'storage:health',
    CENSUS: 'storage:census',
    PRUNE_BACKUPS: 'storage:pruneBackups',
    TRIM_PREVIEW: 'storage:trimPreview',
    TRIM_RUN: 'storage:trimRun',
  }),
  // ONB-12 — mirror electron/ipc-contract.js IMPORT namespace exactly.
  IMPORT: Object.freeze({
    BOOTSTRAP_UPDATE: 'import:bootstrap:update',
  }),
  SETTINGS: Object.freeze({
    // LOAD removed — no renderer caller; preload maps settings.load → LOAD_SAFE
    LOAD_SAFE: 'settings:load-safe',
    SAVE: 'settings:save',
    PATCH: 'settings:patch',
  }),
  ACCOUNTS: Object.freeze({
    LIST: 'accounts:list',
    ADD: 'accounts:add',
    REMOVE: 'accounts:remove',
    UPDATE: 'accounts:update',
    DELETE_PLATFORM: 'accounts:delete-platform',
    REMOVAL_PREVIEW: 'accounts:removal-preview',
    HISTORY_SUMMARY: 'accounts:history-summary',
  }),
  SCRAPE: Object.freeze({
    // RUN removed — no renderer caller
    REFRESH: 'scrape:refresh',
    RUN_ALL: 'scrape:run-all',
    RUN_SWEEP_NOW: 'scrape:run-sweep-now',
    // RUN_ALL_ACCOUNTS removed — no renderer caller
    CANCEL_ACCOUNT: 'scrape:cancel-account',
    // HISTORY removed — no renderer caller
    PROGRESS: 'scrape:progress',
  }),
  AUTO_SCRAPE: Object.freeze({
    DONE: 'auto-scrape:done',
  }),
  DATA: Object.freeze({
    // LOAD removed — no renderer caller
    HISTORY: 'data:history',
    // EXPORT_CSV removed — superseded by export:save
  }),
  // CALENDAR.LOAD removed — superseded by v2:calendar:load, itself removed (P6-Z, Calendar screen retired)
  // POST_INDEX.LOAD and .REFRESH removed — no renderer callers
  COMMENTS: Object.freeze({
    // LOAD (full-account) removed — no renderer caller
    LOAD_PLATFORM: 'comments:load-platform',
    // SCRAPE removed — no renderer caller
    PROGRESS: 'comments:progress',
  }),
  INSTAGRAM: Object.freeze({
    LOGIN: 'instagram:login',
    CHECK_SESSION: 'instagram:check-session',
    LOGOUT: 'instagram:logout',
  }),
  FACEBOOK: Object.freeze({
    LOGIN: 'facebook:login',
    CHECK_SESSION: 'facebook:check-session',
    LOGOUT: 'facebook:logout',
  }),
  TIKTOK: Object.freeze({
    LOGIN: 'tiktok:login',
    CHECK_SESSION: 'tiktok:check-session',
    LOGOUT: 'tiktok:logout',
  }),
  SESSIONS: Object.freeze({
    LIST: 'sessions:list',
  }),
  MEDIA: Object.freeze({
    COVER: 'media:cover',
  }),
  SETUP: Object.freeze({
    EXPORT: 'setup:export',
    IMPORT: 'setup:import',
  }),
  WORKSPACE_TRANSFER: Object.freeze({
    EXPORT: 'workspaceTransfer:export',
    IMPORT: 'workspaceTransfer:import',
  }),
  // USAGE removed — no renderer callers
  SHELL: Object.freeze({
    OPEN_EXTERNAL: 'open-external',
    OPEN_MAIL: 'open-mail',
    // BOOTSTRAP removed — no renderer caller
  }),
  // DASHBOARD.LOAD removed — superseded by v2:dashboard:load
  V2: Object.freeze({
    WORKSPACE_LOAD:    'v2:workspace:load',
    DASHBOARD_LOAD:    'v2:dashboard:load',
    // CALENDAR_LOAD removed (P6-Z) — no renderer caller (Calendar screen retired at S3-T4)
    POST_HISTORY_LOAD: 'v2:postHistory:load',
    POST_DETAIL_LOAD:  'v2:postDetail:load',
    POST_DETAIL_REFRESH: 'v2:postDetail:refresh',
    COHORT_TRAJECTORIES_LOAD: 'v2:content:cohortTrajectories',
    SAME_POST_TRAJECTORIES_LOAD: 'v2:content:samePostTrajectories',
    ACTIVITY_LOAD:     'v2:activity:load',
    ACTIVITY_ACK:      'v2:activity:ack',
    ACTIVITY_ACK_ALL_FAILED: 'v2:activity:ackAllFailed',
    // ONB-12 synchronous backfill-status read — mirror electron/ipc-contract.js exactly.
    IMPORT_BOOTSTRAP_STATUS: 'v2:import:bootstrapStatus',
    PLAYLISTING_LOAD:          'v2:playlisting:load',
    PLAYLISTING_UPDATE_STATUS: 'v2:playlisting:updateStatus',
    PLAYLISTING_ADD_PITCH:     'v2:playlisting:addPitch',
    PLAYLIST_FOLLOWERS_REFRESH: 'pitchdesk:playlist-followers:refresh',
    PLAYLIST_FOLLOWERS_LIST:    'pitchdesk:playlist-followers:list',
    SYNC_STATUS_LOAD:  'v2:sync:load',
    COVERAGE_LOAD:     'v2:coverage:load',
    SOURCES_LOAD:      'v2:sources:load',
    AUDIENCE_LOAD:     'v2:audience:load',
    AUDIENCE_RELEASE_GEO_LOAD: 'v2:audience:releaseGeoLoad',
    // S9 B4 / B2 single-service reads — mirror electron/ipc-contract.js exactly.
    SPOTIFY_SUPER_LISTENERS_LOAD: 'v2:spotifySuperListeners:load',
    TWITCH_PRESENCE_LOAD:         'v2:twitchPresence:load',
    SURGE_LOAD:        'v2:surge:load',
    TRENDS_HUB_LOAD:   'v2:trendsHub:load',
    SINCE_LAST_LOAD:   'v2:sinceLast:load',
    // 1.9 F cross-data — mirror electron/ipc-contract.js exactly.
    WHAT_ELSE_LOAD:            'v2:whatElse:load',
    PLACES_LIST:               'v2:places:list',
    PLACES_LOAD:               'v2:places:load',
    SHOW_ECHO_LOAD:            'v2:showEcho:load',
    SHOW_ECHO_NEXT_UP:         'v2:showEcho:nextUp',
    FAN_PLACES_LOAD:           'v2:fanPlaces:load',
    FAN_PLACES_ANSWER:         'v2:fanPlaces:answer',
    COMMENTS_VIEW_LOAD:        'v2:comments:view',
    ACCOUNT_WINDOW_STATS_LOAD: 'v2:accountWindowStats:load',
    AGE_GENDER_LOAD:           'v2:ageGender:load',
    // U7 findings roster read — mirror electron/ipc-contract.js exactly.
    FINDINGS_LOAD:     'v2:findings:load',
    // OBS-RM received-evidence read — mirror electron/ipc-contract.js exactly.
    OBSERVATIONS_LOAD: 'v2:observations:load',
    // Manual album/EP grouping — mirror electron/ipc-contract.js exactly.
    RELEASE_GROUP_CREATE:   'v2:releaseGroup:create',
    RELEASE_GROUP_DISSOLVE: 'v2:releaseGroup:dissolve',
    // Automatic cover-art chain — mirror electron/ipc-contract.js exactly.
    COVER_FIND_NOW:        'v2:cover:findNow',
    COVER_REJECT:          'v2:cover:reject',
    COVER_APPLY_SUGGESTED: 'v2:cover:applySuggested',
    COVER_LIST_AUTO:       'v2:cover:listAuto',
    // Health screen (release 3.6) — mirror electron/ipc-contract.js exactly.
    HEALTH_LOAD:            'v2:health:load',
    HEALTH_ACK_EVENTS:      'v2:health:ackEvents',
    // Sync outbox dead-letter read surface (Stage 2.11) — mirror ipc-contract.js exactly.
    // Sync engine control surface (OS-P4.5) — mirror ipc-contract.js exactly.
    SYNC_STATUS:            'v2:sync:status',
    SYNC_RUN_ONCE:          'v2:sync:runOnce',
    // Data-fix mutations — mirror electron/ipc-contract.js exactly.
    FIXES_DELETE_RELEASES:      'v2:fixes:deleteReleases',
    FIXES_DELETE_PITCH_ROWS:    'v2:fixes:deletePitchRows',
    FIXES_REASSIGN_PITCH_ROWS:  'v2:fixes:reassignPitchRows',
    FIXES_RESTORE_PITCH_ROWS:   'v2:fixes:restorePitchRows',
    TOOLS_CORRECT_NUMBER:       'v2:tools:correctNumber',
    TOOLS_UNDO_CORRECTION:      'v2:tools:undoCorrection',
    TOOLS_LIST_CORRECTIONS:     'v2:tools:listCorrections',
    TOOLS_PREVIEW_MERGE:        'v2:tools:previewMerge',
    TOOLS_MERGE_ARTISTS:        'v2:tools:mergeArtists',
    TOOLS_PREVIEW_MOVE:         'v2:tools:previewMoveAccount',
    TOOLS_MOVE_ACCOUNT:         'v2:tools:moveAccount',
    TOOLS_UNDO_ARTIST_TOOL:     'v2:tools:undoArtistTool',
    TOOLS_ARTIST_TOOL_HISTORY:  'v2:tools:artistToolHistory',
    // Pitch status notifications — mirror electron/ipc-contract.js exactly.
    NOTIFICATIONS_LIST:          'v2:notifications:list',
    // Callout acknowledgement (migration 017) — mirror ipc-contract.js exactly.
    NOTIFICATIONS_LOAD_CALLOUTS: 'v2:notifications:loadCallouts',
    NOTIFICATIONS_ACK:           'v2:notifications:ack',
    NOTIFICATIONS_ACK_ALL:       'v2:notifications:ackAll',
    // Correlation read model — mirror electron/ipc-contract.js exactly.
    IMPACT_COMPUTE:  'v2:impact:compute',
    DRIVERS_COMPUTE: 'v2:drivers:compute',
    // Briefing read model — mirror electron/ipc-contract.js exactly.
    // Comment-intelligence read model — mirror electron/ipc-contract.js exactly.
    COMMENTS_INTEL: 'v2:comments:intel',
    // Pitch-ROI read model — mirror electron/ipc-contract.js exactly.
    PITCH_ROI: 'v2:pitchRoi:load',
    // Timeline read model — mirror electron/ipc-contract.js exactly.
    TIMELINE_LOAD: 'v2:timeline:load',
  }),
  // W3 additions — MILESTONES + EXPORT_HISTORY. Mirror electron/ipc-contract.js exactly.
  MILESTONES: Object.freeze({
    LIST:   'milestones:list',
    CREATE: 'milestones:create',
    DELETE: 'milestones:delete',
  }),
  // §2 flagship — goals (mirror electron/ipc-contract.js exactly).
  GOALS: Object.freeze({
    LIST:    'goals:list',
    CREATE:  'goals:create',
    ARCHIVE: 'goals:archive',
  }),
  // Saved Explore questions, migration 047 (mirror electron/ipc-contract.js exactly).
  INVESTIGATIONS: Object.freeze({
    LIST:   'investigations:list',
    SAVE:   'investigations:save',
    RENAME: 'investigations:rename',
    DELETE: 'investigations:delete',
  }),
  // Saved Report compositions, migration 048 (mirror electron/ipc-contract.js exactly).
  REPORT_COMPOSITIONS: Object.freeze({
    LIST:    'report-compositions:list',
    SAVE:    'report-compositions:save',
    UPDATE:  'report-compositions:update',
    RENAME:  'report-compositions:rename',
    DELETE:  'report-compositions:delete',
    CATALOG: 'report-compositions:catalog',
    COMPOSE: 'report-compositions:compose',
  }),
  // Release windows + chart hidden spans, migration 059 (mirror electron/ipc-contract.js exactly).
  RELEASE_WINDOWS: Object.freeze({
    LIST:  'release-windows:list',
    GET:   'release-windows:get',
    SET:   'release-windows:set',
    CLEAR: 'release-windows:clear',
  }),
  HIDDEN_SPANS: Object.freeze({
    LIST: 'hidden-spans:list',
    HIDE: 'hidden-spans:hide',
    SHOW: 'hidden-spans:show',
  }),
  // Journal notes, migration 056 (mirror electron/ipc-contract.js exactly).
  JOURNAL: Object.freeze({
    LIST:   'journal:list',
    CREATE: 'journal:create',
    UPDATE: 'journal:update',
    DELETE: 'journal:delete',
  }),
  // Creative grouping overrides, migration 055 (mirror electron/ipc-contract.js exactly).
  POST_GROUPS: Object.freeze({
    SUGGEST: 'post-groups:suggest',
    CREATE:  'post-groups:create',
    SPLIT:   'post-groups:split',
    UNDO:    'post-groups:undo',
    RESTORE: 'post-groups:restore',
  }),
  // Attribution v1 (mirror electron/ipc-contract.js exactly).
  ATTRIBUTION: Object.freeze({
    LINKED_POSTS: 'attribution:linked-posts',
    READOUT:      'attribution:readout',
    OVERLAY:      'attribution:overlay',
    PROMO_PILLS:  'attribution:promo-pills',
    SCAN:         'attribution:scan',
    LINK:         'attribution:link',
    UNDO:         'attribution:undo',
  }),
  // Compare — on-the-fly cross-post / hashtag-cohort comparison (mirror ipc-contract.js).
  COMPARE: Object.freeze({
    LOAD: 'compare:load',
  }),
  EXPORT_HISTORY: Object.freeze({
    LIST: 'exportHistory:list',
    GET:  'exportHistory:get',
  }),
  // W5 — real file-generation for the Export screen "Download" buttons.
  EXPORT: Object.freeze({
    SAVE:      'export:save',
    COPY_LINK: 'export:copy-link',
    OPEN:      'export:open',
  }),
  // 1.6 B5 — built-in Help: "Save guide as PDF" (mirror electron/ipc-contract.js).
  HELP: Object.freeze({
    SAVE_GUIDE_PDF: 'help:save-guide-pdf',
  }),
  // 1.6 B4 — the Customizer's Text size (mirror electron/ipc-contract.js).
  TEXT_SIZE: Object.freeze({
    GET: 'text-size:get',
    SET: 'text-size:set',
  }),
  // §2 keyless integrations — per-release enrichment (mirror ipc-contract.js).
  // INTEGRATIONS namespace removed 2026-08-31 (IPC reaping) — both members dead.
  // Stage-2 (3.5 rewrite) additions — mirror electron/ipc-contract.js exactly.
  PERSONAS: Object.freeze({
    LIST:            'personas:list',
    CREATE:          'personas:create',
    UPDATE:          'personas:update',
    DELETE:          'personas:delete',
    ASSIGN_PLATFORM: 'personas:assign-platform',
  }),
  DISCOGRAPHY: Object.freeze({
    LOAD:           'discography:load',
    RELEASE_DETAIL: 'discography:release-detail',
    UPLOAD_ARTWORK: 'discography:upload-artwork',
    STREAMS:        'discography:streams',
    SPOTIFY_READINGS: 'discography:spotify-readings',
  }),
  ORG: Object.freeze({
    IDENTITY_GET: 'org:identity:get',
    IDENTITY_SET: 'org:identity:set',
    AVATAR_PICK:  'org:avatar:pick',
  }),
  IDENTITY: Object.freeze({
    DESCRIBE:       'identity:describe',
    SIGN_IN:        'identity:signin',
    SIGN_OUT:       'identity:signout',
    MEMBERSHIPS:    'identity:memberships',
    ESTABLISH:      'identity:establish',
    DEVICES:        'identity:devices',
    WRITER_SET:     'identity:writer:set',
    WRITER_REFRESH: 'identity:writer:refresh',
    MIGRATE:        'identity:migrate',
  }),
  // FU-SY-8 — the CLOUD team lifecycle. Mirror ipc-contract.js TEAM_CLOUD.
  // Deliberately NOT folded into the retired-mesh `TEAM` table below: that one
  // already owns INVITE_CREATE and MEMBER_REVOKE, and a live cloud channel
  // sharing a frozen object with a disabled pairing ceremony is exactly the
  // ambiguity this namespace exists to remove.
  TEAM_CLOUD: Object.freeze({
    INVITE_ISSUE:      'team:cloud:invite:issue',
    INVITE_ACCEPT:     'team:cloud:invite:accept',
    INVITE_REVOKE:     'team:cloud:invite:revoke',
    DEVICE_ENROLL:     'team:cloud:device:enroll',
    DEVICE_SET_WRITER: 'team:cloud:device:set-writer',
    DEVICE_REVOKE:     'team:cloud:device:revoke',
    MEMBER_REVOKE:     'team:cloud:member:revoke',
  }),
  CSV_IMPORT: Object.freeze({
    PICK_AND_PREVIEW: 'csv:pick-and-preview',
    PREVIEW_PATH:     'csv:preview-path',
    COMMIT:           'csv:commit',
  }),
  // CAPTURE — in-app Capture Window (3.6). Mirror electron/ipc-contract.js
  // CAPTURE namespace exactly.
  CAPTURE: Object.freeze({
    OPEN:         'capture:open',
    CLOSE:        'capture:close',
    STATUS_GET:   'capture:status:get',
    IMPORT:       'capture:import',
    STATUS:       'capture:status',
    CREDS_SAVE:   'capture:creds:save',
    CREDS_CLEAR:  'capture:creds:clear',
    CREDS_STATUS: 'capture:creds:status',
    HELD_LIST:    'capture:held:list',
    HELD_SAVE:    'capture:held:save',
    HELD_DISCARD: 'capture:held:discard',
  }),
  ACTIVITY: Object.freeze({
    UPDATE: 'activity:update',
  }),
  // HEALTH — collection & system health screen (release 3.6, migration 013).
  // Mirror electron/ipc-contract.js HEALTH + V2 health/fixes entries exactly.
  HEALTH: Object.freeze({
    CHECK_RUN: 'health:check:run',
  }),
  SHEETS: Object.freeze({
    LOAD_CONFIG:      'sheets:load-config',
    SAVE_CONFIG:      'sheets:save-config',
    TEST_CONNECTION:  'sheets:test-connection',
    SYNC:             'sheets:sync',
    AUTO_SYNC_TOGGLE: 'sheets:auto-sync-toggle',
    PREVIEW:          'sheets:preview',
  }),
  CREATIVE: Object.freeze({
    POST_GET:        'creative:post:get',
    POST_ENQUEUE:    'creative:post:enqueue',
    JOB_CANCEL:      'creative:job:cancel',
    PROGRESS:        'creative:progress',
    // Step-3 additions: embedded model lifecycle channels. These must mirror
    // electron/ipc-contract.js exactly. The preload runs in a sandbox and
    // can't require the contract module, so the table is hand-duplicated.
    MODEL_STATUS:    'creative:model:status',
    MODEL_INSTALL:   'creative:model:install',
    MODEL_CANCEL:    'creative:model:cancel',
    MODEL_UNINSTALL: 'creative:model:uninstall',
    MODEL_PROGRESS:  'creative:model:progress',
  }),
  // AI namespace REMOVED 2026-08-31 (owner ruling: "by AI, I mean LLM"). All
  // 32 `ai:*` channels and electron/ai/** are gone, rebuilt at the intelligence
  // wave. Statistical (non-LLM) anomaly detection survived, as INSIGHTS.
  INSIGHTS: Object.freeze({
    GET_ANOMALIES: 'insights:get-anomalies',
  }),
  // W2 — scraping accuracy review queue (flag-rounded toggle).
  // Mirror electron/ipc-contract.js ANALYTICS namespace exactly.
  ANALYTICS: Object.freeze({
    LIST_ROUNDED:    'analytics:list-rounded',
    CONFIRM_ROUNDED: 'analytics:confirm-rounded',
  }),
  // CONNECTIONS — OAuth connector status + management (WU-B11, TRACK-B §5).
  // Mirror electron/ipc-contract.js CONNECTIONS namespace exactly.
  CONNECTIONS: Object.freeze({
    LIST:         'connections:list',
    STATUS:       'connections:status',
    CONNECT:      'connections:connect',
    RECONNECT:    'connections:reconnect',
    DISCONNECT:   'connections:disconnect',
    META_SAVE:    'connections:meta:save',
    CLIENT_SAVE:  'connections:client:save',
    META_OAUTH_START:  'connections:meta:oauth:start',
    META_OAUTH_PAGES:  'connections:meta:oauth:pages',
    META_OAUTH_SAVE:   'connections:meta:oauth:save',
    META_OAUTH_CANCEL: 'connections:meta:oauth:cancel',
    TIKTOK_OAUTH_START:    'connections:tiktok:oauth:start',
    TIKTOK_OAUTH_COMPLETE: 'connections:tiktok:oauth:complete',
    TIKTOK_OAUTH_CANCEL:   'connections:tiktok:oauth:cancel',
  }),
  // SYNC (1.7 edition sync). Mirror ipc-contract.js.
  SYNC: Object.freeze({
    EDITION_STATUS:  'sync:edition-status',
    PUBLISH_NOW:     'sync:publish-now',
    CHECK_NOW:       'sync:check-now',
    EDITION_CHANGED: 'sync:edition-changed',
    RELEASE_DEMOTION_HOLD: 'sync:release-demotion-hold',
    RESET_PARTITION:       'sync:reset-partition',
    SEED_SERVICE_HISTORY:  'sync:seed-service-history',
    // Sync safety net (release 18 wave 0). Mirror ipc-contract.js.
    DEBUG_SNAPSHOT:  'sync:debug-snapshot',
    SHRINK_ACCEPT:   'sync:shrink-accept',
    SHRINK_KEEP:     'sync:shrink-keep',
    PUBLISH_ANYWAY:  'sync:publish-anyway',
    APPLY_DECLINED:  'sync:apply-declined',
    CROSSCHECK:      'sync:crosscheck',
    FLAGS:           'sync:flags',
  }),
  // TEAM_CAPTURE (PLAN-TEAM-SYNC U8). Mirror ipc-contract.js.
  TEAM_CAPTURE: Object.freeze({
    STATUS:     'team-capture:status',
    WATCH:      'team-capture:watch',
    PARTITIONS: 'team-capture:partitions',
    CHANGED:    'team-capture:changed',
  }),
  // TEAM — Team & Devices multi-writer relay sync. Mirror ipc-contract.js.
  TEAM: Object.freeze({
    STATUS:           'team:status',
    ENABLE:           'team:enable',
    DISABLE:          'team:disable',
    SIGN_IN:          'team:signin',
    SIGN_OUT:         'team:signout',
    PAIR_BEGIN:       'team:pair:begin',
    PAIR_SAS_CONFIRM: 'team:pair:sas:confirm',
    INVITE_CREATE:    'team:invite:create',
    JOIN_REQUESTS:    'team:join:requests',
    JOIN_APPROVE:     'team:join:approve',
    JOIN_POLL:        'team:join:poll',
    UNPAIR:           'team:unpair',
    MEMBERS_LIST:     'team:members:list',
    MEMBER_REVOKE:    'team:member:revoke',
    SYNC_NOW:         'team:sync:now',
    COORD_LOAD:       'team:coord:load',
    HEALTH_GET:       'team:health:get',
    EVENT:            'team:event',
    ADMIN_FLEET:  'team:admin:fleet',
    DIAG_LOCAL:   'team:diag:local',
    DIAG_REQUEST: 'team:diag:request',
    DIAG_LIST:    'team:diag:list',
    DIAG_GET:     'team:diag:get',
  }),
  // 1.6 wave-1 reads (optimize-16 w1c, unit 1.9). Mirror ipc-contract.js exactly.
  BRIEFING: Object.freeze({
    WEEKLY: 'briefing:weekly',
  }),
  COLLECTION: Object.freeze({
    STATUS:   'collection:status',
    QUEUE:    'collection:queue',
    COVERAGE: 'collection:coverage',
    LEDGER:   'collection:ledger',
    SCHEDULE: 'collection:schedule',
  }),
  POSTS: Object.freeze({
    PERFORMANCE: 'posts:performance',
  }),
  THEME: Object.freeze({
    A11Y:         'theme:a11y',
    A11Y_CHANGED: 'theme:a11y:changed',
  }),
  COVER: Object.freeze({
    WELLS: 'cover:wells',
  }),
  NAV: Object.freeze({
    OPEN_ARTIST_AT: 'nav:open-artist-at',
    MENU_COMMAND: 'nav:menu-command',
  }),
  // 1.7 UI (UI-17-BUILD-PLAN §1, unit U0b): mirrors the six contract blocks.
  CALENDAR: Object.freeze({
    LOAD: 'calendar:load',
    DAY_POSTS: 'calendar:day-posts',
    STATUS: 'calendar:status',
    READ: 'calendar:read',
    CONNECT: 'calendar:connect',
    DISCONNECT: 'calendar:disconnect',
    SOURCE_SET: 'calendar:source-set',
    TITLE_RULES: 'calendar:title-rules',
    TITLE_RULES_SET: 'calendar:title-rules-set',
    LISTING_PAGES: 'calendar:listing-pages',
    LISTING_PAGES_SET: 'calendar:listing-pages-set',
  }),
  EVENTS: Object.freeze({
    LIST: 'events:list',
    GET: 'events:get',
    CREATE: 'events:create',
    UPDATE: 'events:update',
    HIDE: 'events:hide',
    RESTORE: 'events:restore',
    DELETED: 'events:deleted',
    CANCEL: 'events:cancel',
    UNCANCEL: 'events:uncancel',
    PENDING_DUPLICATES: 'events:pending-duplicates',
    DEDUPE_CANDIDATES: 'events:dedupe-candidates',
    MERGE: 'events:merge',
    UNMERGE: 'events:unmerge',
    KEEP_BOTH: 'events:keep-both',
    UNDO_KEEP_BOTH: 'events:undo-keep-both',
    SET_LISTING: 'events:set-listing',
    NEXT_UP: 'events:next-up',
    CHART_MARKERS: 'events:chart-markers',
    CONTACTS: 'events:contacts',
    CONTACT_UPSERT: 'events:contact-upsert',
    LINK: 'events:link',
    UNLINK: 'events:unlink',
  }),
  TASKS: Object.freeze({
    TEMPLATES: 'tasks:templates',
    APPLY_TEMPLATES: 'tasks:apply-templates',
    FOR_EVENT: 'tasks:for-event',
    OPEN: 'tasks:open',
    FLAGGED: 'tasks:flagged',
    SET_META: 'tasks:set-meta',
    END_SERIES: 'tasks:end-series',
  }),
  FILES: Object.freeze({
    LIST: 'files:list',
    FACETS: 'files:facets',
    SEARCH: 'files:search',
    CARD: 'files:card',
    COLLECTIONS: 'files:collections',
    TAGS: 'files:tags',
    VERSIONS: 'files:versions',
    SIMILAR_LIVE: 'files:similar-live',
    STORAGE: 'files:storage',
    THUMBS: 'files:thumbs',
    QUICKLOOK: 'files:quicklook',
    OPEN: 'files:open',
    REVEAL: 'files:reveal',
    START_DRAG: 'files:start-drag',
    GRANT: 'files:grant',
    EXPAND: 'files:expand',
    STAGE_ALL: 'files:stage-all',
    PROGRESS: 'files:progress',
    STAGE: 'files:stage',
    WAITING: 'files:waiting',
    INTAKE: 'files:intake',
    ADD: 'files:add',
    ADD_ALL: 'files:add-all',
    DISCARD: 'files:discard',
    UNDO_ADD: 'files:undo-add',
    CORRECT: 'files:correct',
    ATTACH: 'files:attach',
    DETACH: 'files:detach',
    MOVE: 'files:move',
    UNDO_MOVE: 'files:undo-move',
    DELETE: 'files:delete',
    RESTORE: 'files:restore',
    PURGE_NOW: 'files:purge-now',
    REPLACE: 'files:replace',
    COLLECTION_CREATE: 'files:collection-create',
    COLLECTION_RENAME: 'files:collection-rename',
    COLLECTION_MOVE: 'files:collection-move',
    COLLECTION_DELETE: 'files:collection-delete',
    COLLECTION_RESTORE: 'files:collection-restore',
    COLLECTION_ADD: 'files:collection-add',
    COLLECTION_REMOVE: 'files:collection-remove',
    TAG: 'files:tag',
    UNTAG: 'files:untag',
    TAG_RENAME: 'files:tag-rename',
    TAG_DELETE: 'files:tag-delete',
    PICK: 'files:pick',
  }),
  HISTORY: Object.freeze({
    INSPECT: 'history:inspect',
    PREVIEW: 'history:preview',
    COMMIT: 'history:commit',
    UNDO_PREVIEW: 'history:undo-preview',
    UNDO: 'history:undo',
    LIST: 'history:list',
  }),
  DIGEST: Object.freeze({
    LOAD: 'digest:load',
    LIST: 'digest:list',
    MARK_SEEN: 'digest:mark-seen',
    SETTINGS: 'digest:settings',
    SETTINGS_SET: 'digest:settings-set',
    OPEN: 'digest:open',
  }),
});

// -----------------------------------------------------------------------------
// Generic subscribe/unsubscribe helpers for main→renderer events.
// Returns an unsubscribe function so callers don't have to thread IDs.
// -----------------------------------------------------------------------------
function _subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const wrapper = (_e, data) => {
    try { cb(data); } catch (err) { console.error(`[preload] ${channel} subscriber threw:`, err); }
  };
  ipcRenderer.on(channel, wrapper);
  return () => ipcRenderer.removeListener(channel, wrapper);
}
// 2026-09-24 optimize-16 C2: _removeAll + every removeAll*Listeners helper removed — no renderer
// caller; each _subscribe() returns its own unsubscribe.

// -----------------------------------------------------------------------------
// Scrape progress dispatcher (Stream 2C)
// -----------------------------------------------------------------------------
// One long-lived main→renderer listener fans out to subscribers keyed by runId.
// Prior behavior: every overlay called removeProgressListeners() which nuked
// *all* subscribers — parallel scrapes lost their UI. Stream 2B will start
// stamping a runId on each payload; until then, legacy (unstamped) payloads
// land in the '*' bucket so existing consumers keep working.
const _progressSubs = new Map(); // Map<runId | '*', Set<cb>>

function _dispatchProgress(payload) {
  const key = (payload && typeof payload.runId === 'string' && payload.runId) || '*';
  const targets = [];
  const exact = _progressSubs.get(key);
  if (exact) targets.push(...exact);
  if (key !== '*') {
    // Legacy subscribers get everything — they predate runId stamping.
    const wildcard = _progressSubs.get('*');
    if (wildcard) targets.push(...wildcard);
  }
  for (const cb of targets) {
    try { cb(payload); } catch (err) { /* swallow per-sub failures */ console.error('[preload] scrape:progress subscriber threw:', err); }
  }
}

function _subscribeProgress(runId, cb) {
  const key = (typeof runId === 'string' && runId) ? runId : '*';
  if (typeof cb !== 'function') return () => {};
  let set = _progressSubs.get(key);
  if (!set) { set = new Set(); _progressSubs.set(key, set); }
  set.add(cb);
  return () => _unsubscribeProgress(key, cb);
}

function _unsubscribeProgress(runId, cb) {
  const key = (typeof runId === 'string' && runId) ? runId : '*';
  const set = _progressSubs.get(key);
  if (!set) return;
  set.delete(cb);
  if (set.size === 0) _progressSubs.delete(key);
}

ipcRenderer.on(C.SCRAPE.PROGRESS, (_e, payload) => _dispatchProgress(payload));

contextBridge.exposeInMainWorld('api', {
  // ---------------------------------------------------------------------------
  // LEGACY FLAT SHIM REMOVED 2026-08-31.
  //
  // 68 flat entries (`api.aiChat`, `api.listAccounts`, `api.onAiStream`, ...)
  // predating the namespaced surface below. Every one was verified to have ZERO
  // callers in renderer/** before deletion — the Stream 3C migration the old
  // note here was waiting on had already completed. The namespaced API below is
  // now the only renderer-facing surface.
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // Stream 3D — namespaced surface (additive; flat shim above still works).
  //
  // Every channel in electron/ipc-contract.js is reachable from here grouped by
  // domain. Stream 3C will migrate renderer call sites off the flat shim and
  // onto this namespaced API. Do NOT remove flat-shim entries until that
  // migration lands.
  // ---------------------------------------------------------------------------
  app: {
    version:          () => ipcRenderer.invoke(C.APP.VERSION),
    buildIdentity:    () => ipcRenderer.invoke(C.APP.BUILD_IDENTITY),
    changelog:        () => ipcRenderer.invoke(C.APP.CHANGELOG),
    checkUpdate:      () => ipcRenderer.invoke(C.APP.CHECK_UPDATE),
    installUpdate:    () => ipcRenderer.invoke(C.APP.INSTALL_UPDATE),
    updaterStatus:    () => ipcRenderer.invoke(C.APP.UPDATER_STATUS),
    saveUpdateToken:  (token) => ipcRenderer.invoke(C.APP.SAVE_UPDATE_TOKEN, token),
    clearUpdateToken: () => ipcRenderer.invoke(C.APP.CLEAR_UPDATE_TOKEN),
    loginItemGet:     () => ipcRenderer.invoke(C.APP.LOGIN_ITEM_GET),
    loginItemSet:     (on) => ipcRenderer.invoke(C.APP.LOGIN_ITEM_SET, on),
    keepAwakeGet:     () => ipcRenderer.invoke(C.APP.KEEP_AWAKE_GET),
    keepAwakeSet:     (on) => ipcRenderer.invoke(C.APP.KEEP_AWAKE_SET, on),
    relaunch:         () => ipcRenderer.invoke(C.APP.RELAUNCH),
  },

  update: {
    onStatus:       (cb) => _subscribe(C.UPDATE.STATUS, cb),
  },

  store: {
    getCorruptWarnings: () => ipcRenderer.invoke(C.STORE.GET_CORRUPT_WARNINGS),
    acknowledgeCorrupt: (filePath) => ipcRenderer.invoke(C.STORE.ACKNOWLEDGE_CORRUPT, filePath),
  },

  // 1.6 B5 — "Is everything working?". load() is the one read; backupNow() and
  // showStorage() are the two explicit actions (the nightly job runs in main).
  status: {
    load:        (opts) => ipcRenderer.invoke(C.STATUS.LOAD, opts),
    backupNow:   () => ipcRenderer.invoke(C.STATUS.BACKUP_NOW),
    showStorage: () => ipcRenderer.invoke(C.STATUS.SHOW_STORAGE),
  },

  // 1.6 B5 — the Backups sheet: list the copies, restore one (relaunches).
  backup: {
    list:    () => ipcRenderer.invoke(C.BACKUP.LIST),
    restore: (opts) => ipcRenderer.invoke(C.BACKUP.RESTORE, opts),
  },

  // 1.6 B5 — Status › Diagnostics · Export…: preview what is inside, then save
  // (main shows the save dialog). Redacted; never a database or a secret.
  diagnostics: {
    preview: () => ipcRenderer.invoke(C.DIAGNOSTICS.PREVIEW),
    export:  () => ipcRenderer.invoke(C.DIAGNOSTICS.EXPORT),
    // Release 18 sync safety net: send the redacted bundle to the team owner.
    // → { ok, fileName, bytes, uploaded, code?, message? } (the file NAME only).
    send:    (opts) => ipcRenderer.invoke(C.DIAGNOSTICS.SEND, { note: opts && typeof opts.note === 'string' ? opts.note : '', upload: !!(opts && opts.upload) }),
  },

  // 1.6 B5 — Status › Storage: the breakdown + cleanup plan, and the Trash-only run.
  cleanup: {
    scan: (opts) => ipcRenderer.invoke(C.CLEANUP.SCAN, opts),
    run:  (opts) => ipcRenderer.invoke(C.CLEANUP.RUN, opts),
  },

  storage: {
    onHealth:       (cb) => _subscribe(C.STORAGE.HEALTH, cb),
    // On-demand only — walks the whole userData tree. Never call on first paint.
    census:         (opts) => ipcRenderer.invoke(C.STORAGE.CENSUS, opts),
    // Applies the existing pre-migration retention (newest 3 kept). Touches
    // nothing else — models/browsers/partitions and the owner's loose files
    // are reported by census() but are never managed by the app.
    pruneBackups:   () => ipcRenderer.invoke(C.STORAGE.PRUNE_BACKUPS),
    // Manual trim of the run log: preview first, then run with the preview's
    // { olderThanDays, cutoff, expected, digest } (backs up first).
    trimPreview:    (opts) => ipcRenderer.invoke(C.STORAGE.TRIM_PREVIEW, opts),
    trimRun:        (opts) => ipcRenderer.invoke(C.STORAGE.TRIM_RUN, opts),
  },

  // ONB-12 — main → renderer push whenever the Stage 2A JSON→SQLite backfill
  // starts or finishes: { reason:'start'|'finish', running, startedAt,
  // finishedAt }. See v2.import.bootstrapStatus (below) for the synchronous
  // read used on first paint.
  importBootstrap: {
    onUpdate:     (cb) => _subscribe(C.IMPORT.BOOTSTRAP_UPDATE, cb),
  },

  settings: {
    load:  () => ipcRenderer.invoke(C.SETTINGS.LOAD_SAFE),
    save:  (data) => ipcRenderer.invoke(C.SETTINGS.SAVE, data),
    patch: (patch, expectedRevision) => ipcRenderer.invoke(C.SETTINGS.PATCH, { patch, expectedRevision }),
  },

  accounts: {
    list:   () => ipcRenderer.invoke(C.ACCOUNTS.LIST),
    add:    (account) => ipcRenderer.invoke(C.ACCOUNTS.ADD, account),
    remove: (id) => ipcRenderer.invoke(C.ACCOUNTS.REMOVE, id),
    update: (account) => ipcRenderer.invoke(C.ACCOUNTS.UPDATE, account),
    // Hard-delete a single platform account + ALL its history (D11). Removes the
    // platform from accounts.json (the mirror drops the account_platforms row)
    // and purges the SQLite time-series keyed to (accountId, platformKey).
    deletePlatform: (accountId, platformKey) => ipcRenderer.invoke(C.ACCOUNTS.DELETE_PLATFORM, accountId, platformKey),
    // Read-only dry run for the Remove-artist confirmation (what REMOVE would erase).
    removalPreview: (id) => ipcRenderer.invoke(C.ACCOUNTS.REMOVAL_PREVIEW, id),
    // Read-only: what each account holds on this Mac (Accounts & history sheet).
    historySummary: (id) => ipcRenderer.invoke(C.ACCOUNTS.HISTORY_SUMMARY, id),
  },

  scrape: {
    // Phase 2 per-runId progress dispatcher (kept verbatim).
    onProgress:  (runId, cb) => _subscribeProgress(runId, cb),
    offProgress: (runId, cb) => _unsubscribeProgress(runId, cb),
    // Stream 3D invocation wrappers.
    // run removed — no renderer/social caller
    refresh:         (accountId, platform, opts) => ipcRenderer.invoke(C.SCRAPE.REFRESH, accountId, platform, opts || null),
    runAll:          (accountId) => ipcRenderer.invoke(C.SCRAPE.RUN_ALL, accountId),
    // 1.8.4: the scheduled sweep, now (collector Mac only; main refuses elsewhere).
    runSweepNow:     () => ipcRenderer.invoke(C.SCRAPE.RUN_SWEEP_NOW),
    // runAllAccounts removed — no renderer/social caller
    // history removed — no renderer/social caller
    cancelAccount:   (accountId) => ipcRenderer.invoke(C.SCRAPE.CANCEL_ACCOUNT, accountId),
  },

  // autoScrape.onDone removed (2026-09-24 optimize-16 C2) — no renderer subscriber; main still
  // sends auto-scrape:done (contract keeps the channel).

  data: {
    // load removed — no renderer/social caller
    history:   (accountId, opts) => ipcRenderer.invoke(C.DATA.HISTORY, accountId, opts || null),
    // exportCsv removed — superseded by export:save
  },

  // calendar.load removed — superseded by v2.calendar.load, itself removed (P6-Z, no renderer caller)

  // postIndex.load and .refresh removed — no renderer/social callers

  comments: {
    // load (full-account) removed — no renderer/social caller
    loadPlatform: (accountId, platform) => ipcRenderer.invoke(C.COMMENTS.LOAD_PLATFORM, accountId, platform),
    // scrape removed — no renderer/social caller
    onProgress:   (cb) => _subscribe(C.COMMENTS.PROGRESS, cb),
  },

  instagram: {
    login:        (username) => ipcRenderer.invoke(C.INSTAGRAM.LOGIN, username),
    checkSession: (username) => ipcRenderer.invoke(C.INSTAGRAM.CHECK_SESSION, username),
    logout:       (username, opts) => ipcRenderer.invoke(C.INSTAGRAM.LOGOUT, username, opts || null),
  },

  facebook: {
    login:        (pageId) => ipcRenderer.invoke(C.FACEBOOK.LOGIN, pageId),
    checkSession: (pageId) => ipcRenderer.invoke(C.FACEBOOK.CHECK_SESSION, pageId),
    logout:       (pageId, opts) => ipcRenderer.invoke(C.FACEBOOK.LOGOUT, pageId, opts || null),
  },

  tiktok: {
    login:        (username) => ipcRenderer.invoke(C.TIKTOK.LOGIN, username),
    checkSession: (username) => ipcRenderer.invoke(C.TIKTOK.CHECK_SESSION, username),
    logout:       (username, opts) => ipcRenderer.invoke(C.TIKTOK.LOGOUT, username, opts || null),
  },

  sessions: {
    list:         () => ipcRenderer.invoke(C.SESSIONS.LIST),
  },

  setup: {
    exportProfile: () => ipcRenderer.invoke(C.SETUP.EXPORT),
    importProfile: () => ipcRenderer.invoke(C.SETUP.IMPORT),
  },

  // Full workspace migration (.zip). Intentionally separate from `setup.*`:
  // this transfers history + workspace state and REPLACES the destination
  // workspace on import. Browser sessions, API secrets, AI cache, and the
  // local usage-debug log are excluded by design.
  workspaceTransfer: {
    // opts (optional): { board } — the per-Mac Today layout and pins, written as board.json.
    export: (opts) => (opts ? ipcRenderer.invoke(C.WORKSPACE_TRANSFER.EXPORT, opts) : ipcRenderer.invoke(C.WORKSPACE_TRANSFER.EXPORT)),
    // opts (optional): { board } — this Mac's Today layout and pins, kept in the safety backup.
    import: (opts) => (opts ? ipcRenderer.invoke(C.WORKSPACE_TRANSFER.IMPORT, opts) : ipcRenderer.invoke(C.WORKSPACE_TRANSFER.IMPORT)),
  },

  // W5: real file-export surface. kind='report'|'spreadsheet';
  // format='pdf'|'web'|'excel'|'csv'|'google-sheets'.
  // accountId may be null for workspace-wide exports.
  export: {
    save:     (accountId, payload) => ipcRenderer.invoke(C.EXPORT.SAVE, accountId, payload),
    copyLink: (accountId, payload) => ipcRenderer.invoke(C.EXPORT.COPY_LINK, accountId, payload),
    open:     (id)                 => ipcRenderer.invoke(C.EXPORT.OPEN, id),
    // §2 — "Add to Calendar (.ics)": writes a VCALENDAR of the artist's dated releases.
  },
  // 1.6 B5: the Help sheet's "Save guide as PDF" — { html } → { success, filePath } | { error }.
  help: {
    saveGuidePdf: (payload) => ipcRenderer.invoke(C.HELP.SAVE_GUIDE_PDF, payload),
  },
  // 1.6 B4: the Customizer's Text size — the window zoom main already owns.
  textSize: {
    get: () => ipcRenderer.invoke(C.TEXT_SIZE.GET),
    set: (factor) => ipcRenderer.invoke(C.TEXT_SIZE.SET, { factor }),
  },


  // usage.report and usage.log removed — no renderer/social callers

  shell: {
    openExternal: (url) => ipcRenderer.invoke(C.SHELL.OPEN_EXTERNAL, url),
    openMail: (url) => ipcRenderer.invoke(C.SHELL.OPEN_MAIL, url),
    // bootstrap removed — no renderer/social caller
  },

  // dashboard.load removed — superseded by v2.dashboard.load

  // Main-process image proxy: fetches a remote post-cover (CDN covers block
  // renderer hotlinking), caches a downscaled variant on disk as an
  // addressable `sa-cover://<sha1>` resource for painting, and also returns a
  // self-contained base64 data URL for callers that need the bytes inline.
  // Failures resolve to { error }.
  media: {
    cover: (url) => ipcRenderer.invoke(C.MEDIA.COVER, url),
  },

  v2: {
    workspace:   { load: (opts)                        => (opts && opts.roster === true ? ipcRenderer.invoke(C.V2.WORKSPACE_LOAD, { roster: true }) : ipcRenderer.invoke(C.V2.WORKSPACE_LOAD)) },
    // opts (optional): { personaId } — null/absent = "All personas" = artist
    // total. We only append the opts arg when the caller actually passes one, so
    // a no-opts call sends [channel, id] (not a trailing undefined). The handlers
    // read opts?.personaId defensively; the wiring pin in v2-ipc-wiring.test.js
    // asserts the no-opts call shape stays unchanged.
    dashboard:   { load: (accountId, opts) => opts === undefined
                     ? ipcRenderer.invoke(C.V2.DASHBOARD_LOAD, accountId)
                     : ipcRenderer.invoke(C.V2.DASHBOARD_LOAD, accountId, opts) },
    // v2.calendar.load removed (P6-Z) — no renderer caller (Calendar screen retired at S3-T4)
    postHistory: { load: (accountId, opts) => ipcRenderer.invoke(C.V2.POST_HISTORY_LOAD, accountId, opts) },
    // Per-post metric series + comments for the full-screen post-detail page (D3).
    // opts is OPTIONAL (CMT-02, additive) — { commentSort?: 'top'|'newest' }. Only
    // invoked with the 3rd arg when the caller passes one, so the no-opts call
    // shape (accountId, postId) stays byte-identical for existing callers/tests.
    postDetail:  { load: (accountId, postId, opts) => opts === undefined
                     ? ipcRenderer.invoke(C.V2.POST_DETAIL_LOAD, accountId, postId)
                     : ipcRenderer.invoke(C.V2.POST_DETAIL_LOAD, accountId, postId, opts),
                   // P4-3: single-post metrics-only refresh. See ipc-contract.js
                   // POST_DETAIL_REFRESH for the full return-shape contract.
                   refresh: (accountId, postId) => ipcRenderer.invoke(C.V2.POST_DETAIL_REFRESH, accountId, postId) },
    // S6-C1: Library "cohorts" view mode — per-post engagement-over-post-age
    // trajectories grouped into publish-window cohorts. opts is OPTIONAL
    // ({ range?, groupBy?, personaId? }) and always forwarded (mirrors
    // postHistory.load — the handler defaults opts to {}).
    cohortTrajectories: { load: (accountId, opts) => ipcRenderer.invoke(C.V2.COHORT_TRAJECTORIES_LOAD, accountId, opts) },
    // Post-detail "this post across platforms" lens (owner ruling 2026-07-13):
    // the SAME post cross-posted on other platforms, each instance with its own
    // trajectory series. samePost is the noun here (not a cohort bucket).
    samePostTrajectories: { load: (accountId, postId) => ipcRenderer.invoke(C.V2.SAME_POST_TRAJECTORIES_LOAD, accountId, postId) },
    activity:    {
      load:         (opts)   => ipcRenderer.invoke(C.V2.ACTIVITY_LOAD, opts),
      ack:          (runIds) => ipcRenderer.invoke(C.V2.ACTIVITY_ACK, { runIds }),
      ackAllFailed: (opts)   => ipcRenderer.invoke(C.V2.ACTIVITY_ACK_ALL_FAILED, opts || null),
    },
    // Stage-2 (3.5): personas CRUD + discography reads. Streaming/releases stay
    // artist-level; personas are a social-only layer over compound accounts.
    personas: {
      list:           (accountId)              => ipcRenderer.invoke(C.PERSONAS.LIST, accountId),
      create:         (accountId, data)        => ipcRenderer.invoke(C.PERSONAS.CREATE, accountId, data),
      update:         (accountId, personaId, patch) => ipcRenderer.invoke(C.PERSONAS.UPDATE, accountId, personaId, patch),
      delete:         (accountId, personaId)   => ipcRenderer.invoke(C.PERSONAS.DELETE, accountId, personaId),
      assignPlatform: (accountId, data)        => ipcRenderer.invoke(C.PERSONAS.ASSIGN_PLATFORM, accountId, data),
    },
    discography: {
      load:          (accountId, opts)         => ipcRenderer.invoke(C.DISCOGRAPHY.LOAD, accountId, opts || null),
      releaseDetail: (accountId, releaseId)    => ipcRenderer.invoke(C.DISCOGRAPHY.RELEASE_DETAIL, accountId, releaseId),
      uploadArtwork: (accountId, releaseId)    => ipcRenderer.invoke(C.DISCOGRAPHY.UPLOAD_ARTWORK, accountId, releaseId),
      streams:       (accountId, opts)         => ipcRenderer.invoke(C.DISCOGRAPHY.STREAMS, accountId, opts || null),
      // w2a1i: read-only per-song Spotify readings (Catalog report + rail).
      spotifyReadings: (accountId)             => ipcRenderer.invoke(C.DISCOGRAPHY.SPOTIFY_READINGS, accountId),
    },
    // Org identity (S8 D2, DESIGN-SPEC §4.8 Settings → Organization). GET is
    // open to any role; SET/AVATAR_PICK are admin-gated server-side.
    org: {
      identityGet: ()       => ipcRenderer.invoke(C.ORG.IDENTITY_GET),
      identitySet: (patch)  => ipcRenderer.invoke(C.ORG.IDENTITY_SET, patch),
      avatarPick:  ()       => ipcRenderer.invoke(C.ORG.AVATAR_PICK),
    },
    // U1 — the in-app CLOUD identity. Every DTO is token-free; the credential
    // handed to signIn goes straight to the sanctioned main-process chain and is
    // never retained, echoed or logged on either side of this boundary. There is
    // deliberately NO bridge that writes syncInstallId or syncAdminWriterDeviceId
    // as settings — writerSet is the only designation path and the cloud gates it
    // by role.
    identity: {
      describe:      ()        => ipcRenderer.invoke(C.IDENTITY.DESCRIBE),
      signIn:        (creds)   => ipcRenderer.invoke(C.IDENTITY.SIGN_IN, creds),
      signOut:       ()        => ipcRenderer.invoke(C.IDENTITY.SIGN_OUT),
      memberships:   ()        => ipcRenderer.invoke(C.IDENTITY.MEMBERSHIPS),
      // `opts` passes straight through: { orgId?, orgName?, orgSlug?, deviceLabel?,
      // createNew? }. `createNew:true` (with an orgName, and WITHOUT an orgId) is
      // the explicit "create a new organization" intent — it is strict-boolean
      // validated in main, so a truthy string is refused rather than coerced.
      establish:     (opts)    => ipcRenderer.invoke(C.IDENTITY.ESTABLISH, opts || null),
      devices:       ()        => ipcRenderer.invoke(C.IDENTITY.DEVICES),
      writerSet:     (payload) => ipcRenderer.invoke(C.IDENTITY.WRITER_SET, payload),
      writerRefresh: ()        => ipcRenderer.invoke(C.IDENTITY.WRITER_REFRESH),
      migrate:       ()        => ipcRenderer.invoke(C.IDENTITY.MIGRATE),
    },
    // FU-SY-8 — the CLOUD team lifecycle, exposed at `window.api.v2.team`
    // BESIDE `window.api.v2.identity` and deliberately NOT on the top-level
    // `window.api.team`, which is the retired mesh surface. The renderer
    // adapter reads this EXACT dotted path and a preload-shape pin test
    // (tests/fu-sy-8-team-channels.test.js) holds the two together — the
    // FU-SY-6 lesson, where a preload that said `v2.identity` and an adapter
    // that read `api.identity` produced a permanently dead surface that no
    // stub-shaped test could see.
    //
    // TOKEN LAW: `inviteIssue` is the only bridge in this file whose RESULT
    // carries a bearer secret. It crosses once, for the copy ceremony, and
    // nothing here logs, stores or re-reads it. `inviteAccept` SENDS one and
    // gets none back.
    team: {
      inviteIssue:     (payload) => ipcRenderer.invoke(C.TEAM_CLOUD.INVITE_ISSUE, payload),
      inviteAccept:    (payload) => ipcRenderer.invoke(C.TEAM_CLOUD.INVITE_ACCEPT, payload),
      inviteRevoke:    (payload) => ipcRenderer.invoke(C.TEAM_CLOUD.INVITE_REVOKE, payload),
      deviceEnroll:    (payload) => ipcRenderer.invoke(C.TEAM_CLOUD.DEVICE_ENROLL, payload || null),
      deviceSetWriter: (payload) => ipcRenderer.invoke(C.TEAM_CLOUD.DEVICE_SET_WRITER, payload),
      deviceRevoke:    (payload) => ipcRenderer.invoke(C.TEAM_CLOUD.DEVICE_REVOKE, payload),
      memberRevoke:    (payload) => ipcRenderer.invoke(C.TEAM_CLOUD.MEMBER_REVOKE, payload),
    },
    // Manual album/EP grouping over the discography. create makes the synthetic
    // parent release + membership; dissolve removes them (members untouched).
    releaseGroups: {
      create:   (accountId, data)    => ipcRenderer.invoke(C.V2.RELEASE_GROUP_CREATE, accountId, data),
      dissolve: (accountId, groupId) => ipcRenderer.invoke(C.V2.RELEASE_GROUP_DISSOLVE, accountId, groupId),
    },
    // Automatic release cover-art chain (owner approval 2026-09-27).
    covers: {
      findNow:        (accountId, releaseId) => ipcRenderer.invoke(C.V2.COVER_FIND_NOW, accountId, releaseId),
      reject:         (accountId, releaseId) => ipcRenderer.invoke(C.V2.COVER_REJECT, accountId, releaseId),
      applySuggested: (accountId, releaseId) => ipcRenderer.invoke(C.V2.COVER_APPLY_SUGGESTED, accountId, releaseId),
      listAuto:       (accountId)            => ipcRenderer.invoke(C.V2.COVER_LIST_AUTO, accountId),
    },
    // W3: artist-scoped timeline events.
    milestones: {
      list:   (accountId, opts)   => ipcRenderer.invoke(C.MILESTONES.LIST, accountId, opts || null),
      create: (accountId, data)   => ipcRenderer.invoke(C.MILESTONES.CREATE, accountId, data),
      delete: (accountId, id)     => ipcRenderer.invoke(C.MILESTONES.DELETE, accountId, id),
    },
    // §2 flagship — artist goals with live progress.
    goals: {
      list:    (accountId, opts) => ipcRenderer.invoke(C.GOALS.LIST, accountId, opts || null),
      create:  (accountId, data) => ipcRenderer.invoke(C.GOALS.CREATE, accountId, data),
      archive: (accountId, id)   => ipcRenderer.invoke(C.GOALS.ARCHIVE, accountId, id),
    },
    // Saved Explore questions — the QUESTION is stored, the answer is re-run.
    investigations: {
      list:   (accountId)           => ipcRenderer.invoke(C.INVESTIGATIONS.LIST, accountId),
      save:   (accountId, data)     => ipcRenderer.invoke(C.INVESTIGATIONS.SAVE, accountId, data),
      rename: (accountId, id, name) => ipcRenderer.invoke(C.INVESTIGATIONS.RENAME, accountId, id, name),
      delete: (accountId, id)       => ipcRenderer.invoke(C.INVESTIGATIONS.DELETE, accountId, id),
    },
    // Saved Report compositions — the RECIPE is stored, every figure is re-run
    // by compose() at export time. compose() returns document DATA; the file
    // itself still goes out through the existing export.* channels.
    reportCompositions: {
      list:    (accountId)             => ipcRenderer.invoke(C.REPORT_COMPOSITIONS.LIST, accountId),
      save:    (accountId, data)       => ipcRenderer.invoke(C.REPORT_COMPOSITIONS.SAVE, accountId, data),
      update:  (accountId, id, patch)  => ipcRenderer.invoke(C.REPORT_COMPOSITIONS.UPDATE, accountId, id, patch),
      rename:  (accountId, id, name)   => ipcRenderer.invoke(C.REPORT_COMPOSITIONS.RENAME, accountId, id, name),
      delete:  (accountId, id)         => ipcRenderer.invoke(C.REPORT_COMPOSITIONS.DELETE, accountId, id),
      catalog: ()                      => ipcRenderer.invoke(C.REPORT_COMPOSITIONS.CATALOG),
      compose: (accountId, request)    => ipcRenderer.invoke(C.REPORT_COMPOSITIONS.COMPOSE, accountId, request),
    },
    // Release windows (migration 059) — the owner's own per-release period.
    releaseWindows: {
      list:  (accountId)             => ipcRenderer.invoke(C.RELEASE_WINDOWS.LIST, accountId),
      get:   (accountId, releaseRef) => ipcRenderer.invoke(C.RELEASE_WINDOWS.GET, accountId, releaseRef),
      set:   (accountId, data)       => ipcRenderer.invoke(C.RELEASE_WINDOWS.SET, accountId, data),
      clear: (accountId, releaseRef) => ipcRenderer.invoke(C.RELEASE_WINDOWS.CLEAR, accountId, releaseRef),
    },
    // G-FB hidden chart spans (migration 059) — display-only, never deletes a reading.
    hiddenSpans: {
      list: (accountId)       => ipcRenderer.invoke(C.HIDDEN_SPANS.LIST, accountId),
      hide: (accountId, data) => ipcRenderer.invoke(C.HIDDEN_SPANS.HIDE, accountId, data),
      show: (accountId, id)   => ipcRenderer.invoke(C.HIDDEN_SPANS.SHOW, accountId, id),
    },
    // Journal notes — the owner's own plain-text notes per artist (migration 056).
    journal: {
      list:   (accountId, opts)       => ipcRenderer.invoke(C.JOURNAL.LIST, accountId, opts || null),
      create: (accountId, data)       => ipcRenderer.invoke(C.JOURNAL.CREATE, accountId, data),
      update: (accountId, id, patch)  => ipcRenderer.invoke(C.JOURNAL.UPDATE, accountId, id, patch),
      delete: (accountId, id)         => ipcRenderer.invoke(C.JOURNAL.DELETE, accountId, id),
    },
    // "Same creative" grouping (migration 055): suggest is read-only; create /
    // split / undo write the owner's decision to post_group_overrides.
    postGroups: {
      suggest: (accountId, opts)  => ipcRenderer.invoke(C.POST_GROUPS.SUGGEST, accountId, opts || null),
      create:  (accountId, data)  => ipcRenderer.invoke(C.POST_GROUPS.CREATE, accountId, data),
      split:   (accountId, data)  => ipcRenderer.invoke(C.POST_GROUPS.SPLIT, accountId, data),
      undo:    (accountId, data)  => ipcRenderer.invoke(C.POST_GROUPS.UNDO, accountId, data),
      restore: (accountId, data)  => ipcRenderer.invoke(C.POST_GROUPS.RESTORE, accountId, data),
    },
    // Attribution v1 — release-promo attribution (marker scan, manual tag, undo).
    attribution: {
      linkedPosts: (accountId, releaseId)        => ipcRenderer.invoke(C.ATTRIBUTION.LINKED_POSTS, accountId, releaseId),
      readout:     (accountId, releaseId)        => ipcRenderer.invoke(C.ATTRIBUTION.READOUT, accountId, releaseId),
      overlay:     (accountId, releaseId, opts)  => ipcRenderer.invoke(C.ATTRIBUTION.OVERLAY, accountId, releaseId, opts || null),
      promoPills:  (accountId, postIds)          => ipcRenderer.invoke(C.ATTRIBUTION.PROMO_PILLS, accountId, postIds || []),
      scan:        (accountId, data)             => ipcRenderer.invoke(C.ATTRIBUTION.SCAN, accountId, data),
      link:        (accountId, data)             => ipcRenderer.invoke(C.ATTRIBUTION.LINK, accountId, data),
      undo:        (accountId, id)               => ipcRenderer.invoke(C.ATTRIBUTION.UNDO, accountId, id),
    },
    // integrations (odesliEnrich/mbEnrich) removed 2026-08-31 — consumer-less.
    // W3: append-only export ledger reads. recordExport is server-side (W5).
    exportHistory: {
      list: (opts)  => ipcRenderer.invoke(C.EXPORT_HISTORY.LIST, opts || null),
      get:  (id)    => ipcRenderer.invoke(C.EXPORT_HISTORY.GET, id),
    },
    // S6: pitch-results read over pitch_submissions (artist-level).
    playlisting: {
      load:         (accountId, opts) => ipcRenderer.invoke(C.V2.PLAYLISTING_LOAD, accountId, opts || null),
      updateStatus: (payload)         => ipcRenderer.invoke(C.V2.PLAYLISTING_UPDATE_STATUS, payload),
      addPitch:     (payload)         => ipcRenderer.invoke(C.V2.PLAYLISTING_ADD_PITCH, payload),
    },
    // Playlist follower-count tracking (migration 041): weekly dated snapshots of
    // the accepted-pitch Spotify playlists' followers, fetched via the Spotify
    // Web API. refresh fetches + upserts; list returns the per-playlist series.
    playlistFollowers: {
      refresh: (accountId) => ipcRenderer.invoke(C.V2.PLAYLIST_FOLLOWERS_REFRESH, accountId),
      list:    (accountId) => ipcRenderer.invoke(C.V2.PLAYLIST_FOLLOWERS_LIST, accountId),
    },
    // S6: per-platform last-sync status from the stream_imports ledger.
    sync: {
      load: (accountId) => ipcRenderer.invoke(C.V2.SYNC_STATUS_LOAD, accountId),
    },
    // Phase 2.5: per-platform trailing-window coverage (gap stats) + History
    // Vault (oldest data vs retention). accountId omitted scopes across every
    // enabled connection workspace-wide. opts = { windowDays? }.
    coverage: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.COVERAGE_LOAD, accountId || null, opts || null),
    },
    // Phase D: stream-source mix from audience_sources (artist-level).
    sources: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.SOURCES_LOAD, accountId, opts || null),
    },
    // Migration 007: demographics + geo read model (artist-level).
    audience: {
      // S7 D1: pass { pooled: true } (optionally combined with includeWindows)
      // to additionally receive `pooled: PooledAudienceVM` on the response —
      // cross-platform pooled demographics/geo/discovery + the D5 capability
      // map. Existing channel, richer VM; default call shape is unchanged.
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.AUDIENCE_LOAD, accountId, opts || null),
      // Migration 024: per-song geo (release_geo). releaseId omitted → all songs.
      releaseGeo: (accountId, releaseId, opts) => ipcRenderer.invoke(C.V2.AUDIENCE_RELEASE_GEO_LOAD, accountId, releaseId || null, opts || null),
    },
    // S9 B4 — Spotify super listeners (single-platform dated series typed out of
    // daily_snapshots.payload_json). Gaps are gaps, never zeros.
    // opts = { rangeDays?, connectionKey? }.
    spotifySuperListeners: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.SPOTIFY_SUPER_LISTENERS_LOAD, accountId, opts || null),
    },
    // S9 B2 — Twitch current state + raw dated viewer captures / daily live
    // flags. Point-wise only: no averages, trends or benchmarks (S9 §8).
    // opts = { connectionKey? }.
    twitchPresence: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.TWITCH_PRESENCE_LOAD, accountId, opts || null),
    },
    // "Surging Now" (problem sheet §5.1) — deterministic, SQL-first, no-LLM
    // anomaly engine. opts = { personaId? } scopes the POSTS half only.
    surge: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.SURGE_LOAD, accountId, opts || null),
    },
    // U7 — the explore-engine finding roster for ONE account (migrations
    // 045/046/051). Read-only; the renderer shapes it in
    // adapters/findings-adapter.js and never re-ranks it.
    findings: {
      load: (accountId) => ipcRenderer.invoke(C.V2.FINDINGS_LOAD, accountId),
    },
    // OBS-RM — the evidence this device currently holds in `observations`
    // (migration 042), per projection phase, per origin lane, per subject. The
    // renderer shapes it in adapters/observations-adapter.js.
    //
    // `accountId` is OPTIONAL: pass null (or nothing) for the whole device,
    // which is what the Settings › Sync "Received evidence" panel reads.
    observations: {
      load: (accountId, opts) => ipcRenderer.invoke(
        C.V2.OBSERVATIONS_LOAD, accountId || null, opts || null,
      ),
    },
    // ONB-12 — synchronous read of the Stage 2A JSON→SQLite backfill's
    // in-memory status. Adapters use this for the first paint (before any
    // IMPORT.BOOTSTRAP_UPDATE push arrives); api.importBootstrap.onUpdate
    // below is the live push for everything after.
    import: {
      bootstrapStatus: () => ipcRenderer.invoke(C.V2.IMPORT_BOOTSTRAP_STATUS),
    },
    // 3.6: cross-domain Trends hub — bucketed series for every comparable
    // metric + event markers + module payloads. opts = { personaId?, rangeDays?,
    // group? }; personaId scopes SOCIAL metrics only (streaming/playlisting stay
    // artist-level).
    trendsHub: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.TRENDS_HUB_LOAD, accountId, opts || null),
    },
    // 1.9 E Task 8: one since-last-time answer every screen can ask for.
    // Read-only. opts = { since?: 'YYYY-MM-DD' | ISO instant }; omitted = the
    // artist's capture before the newest one. Resolves to { error, code } on
    // bad input, never rejects.
    sinceLast: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.SINCE_LAST_LOAD, accountId, opts || null),
    },
    // 1.9 F cross-data: the first-row read models. Each resolves to the model's
    // answer, or { error, code } on bad input; never rejects. fanPlaces.answer
    // is the one write, and it stays on this Mac.
    crossData: {
      whatElse: {
        load: (accountId, opts) => ipcRenderer.invoke(C.V2.WHAT_ELSE_LOAD, accountId, opts || null),
      },
      places: {
        list: (accountId) => ipcRenderer.invoke(C.V2.PLACES_LIST, accountId),
        load: (accountId, placeKey) => ipcRenderer.invoke(C.V2.PLACES_LOAD, accountId, placeKey),
      },
      showEcho: {
        load: (accountId, eventId) => ipcRenderer.invoke(C.V2.SHOW_ECHO_LOAD, accountId, eventId),
        nextUp: (accountId) => ipcRenderer.invoke(C.V2.SHOW_ECHO_NEXT_UP, accountId),
      },
      fanPlaces: {
        load: (accountId, opts) => ipcRenderer.invoke(C.V2.FAN_PLACES_LOAD, accountId, opts || null),
        answer: (accountId, answer) => ipcRenderer.invoke(C.V2.FAN_PLACES_ANSWER, accountId, answer),
      },
      comments: {
        view: (accountId) => ipcRenderer.invoke(C.V2.COMMENTS_VIEW_LOAD, accountId),
      },
      accountWindowStats: {
        load: (accountId, opts) => ipcRenderer.invoke(C.V2.ACCOUNT_WINDOW_STATS_LOAD, accountId, opts || null),
      },
      ageGender: {
        load: (accountId) => ipcRenderer.invoke(C.V2.AGE_GENDER_LOAD, accountId),
      },
    },
    // Phase 2.5 (DESIGN-SPEC §5 row 1): the cross-platform correlation
    // surface for Timeline/Today/Explore.
    // impactWindow(accountId, { event, metricKey, windowDays?, now? }) →
    //   { anchorDate, preWindow, postWindow, baseline, lift, liftPct,
    //     significance, notComputable }
    correlation: {
      impactWindow: (accountId, opts) => ipcRenderer.invoke(C.V2.IMPACT_COMPUTE, accountId, opts || null),
      drivers:      (accountId, opts) => ipcRenderer.invoke(C.V2.DRIVERS_COMPUTE, accountId, opts || null),
    },
    // briefing.load removed (2026-09-24 optimize-16 C2) — no renderer caller.
    // DESIGN-SPEC §4.5, §5 row 4: cross-post comment intelligence — volume,
    // top-by-likes, repeat commenters, honest reply coverage. opts = { postId?,
    // windowDays?, now? }; postId additionally scopes a `perPost` block.
    commentsIntel: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.COMMENTS_INTEL, accountId, opts || null),
    },
    // DESIGN-SPEC §4.4 Pitching tab, §5 row 5: pitch-ROI ledger (funnel, cost-
    // per-outcome honesty, curator scorecards, aging board). opts = { now? }.
    pitchRoi: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.PITCH_ROI, accountId, opts || null),
    },
    // S3-T0 (DESIGN-SPEC §4.2 / §5 "timeline composition — thin"): windowed
    // six-lane timeline composition + eventsByDay heat feed for the month
    // grid. opts = { startIso, endIso, now? } — startIso/endIso are REQUIRED.
    timeline: {
      load: (accountId, opts) => ipcRenderer.invoke(C.V2.TIMELINE_LOAD, accountId, opts || null),
    },
    // 3.6: Health screen — collection & system health (migration 013).
    // load() opts: { accountId?, filter?, limit? } — all optional.
    // health.ackAll removed (2026-09-24 optimize-16 C2) — no renderer caller.
    health: {
      load:      (opts)    => ipcRenderer.invoke(C.V2.HEALTH_LOAD, opts || null),
      // ackEvents({ ids }) — dismiss specific health_events rows (Site changes row).
      ackEvents: (payload) => ipcRenderer.invoke(C.V2.HEALTH_ACK_EVENTS, payload),
    },
    // v2.outbox removed 2026-08-31 — deadLetters was its only member and was
    // consumer-less.
    // OS-P4.5: the sync engine control surface.
    // status()  → SyncStatus | { error }        READ-ONLY
    // runOnce() → SyncRunSummary | { error }    one push half + one pull half
    // BOTH TAKE NO ARGUMENTS, and these bridges forward none. The main process
    // builds the driver from the app's own database, relay config and cloud
    // session; a renderer-supplied endpoint, key or identity is exactly what
    // must never be possible, so there is no parameter to supply one through.
    syncEngine: {
      status:  () => ipcRenderer.invoke(C.V2.SYNC_STATUS),
      runOnce: () => ipcRenderer.invoke(C.V2.SYNC_RUN_ONCE),
    },
    // 3.6: Destructive data-fix mutations. All require backup + scrape-gate quiesce.
    // deleteReleases({ accountId, releaseIds })          → { ok, removedReleases, removedPoints } | { error }
    // deletePitchRows({ accountId, pitchIds })           → { ok, removed } | { error }
    // reassignPitchRows({ fromAccountId, toAccountId, pitchIds }) → { ok, moved } | { error }
    fixes: {
      deleteReleases:     (payload) => ipcRenderer.invoke(C.V2.FIXES_DELETE_RELEASES, payload),
      deletePitchRows:    (payload) => ipcRenderer.invoke(C.V2.FIXES_DELETE_PITCH_ROWS, payload),
      reassignPitchRows:  (payload) => ipcRenderer.invoke(C.V2.FIXES_REASSIGN_PITCH_ROWS, payload),
      // restorePitchRows({ undoToken }) → { ok, restored } — 1.6 B5 Undo for deletePitchRows
      restorePitchRows:   (payload) => ipcRenderer.invoke(C.V2.FIXES_RESTORE_PITCH_ROWS, payload),
    },
    // 1.6 B5 Tools: correct a number (corrections ledger 063), with Undo.
    // correctNumber({ accountId, platformKey, metric, subjectDate, correctedValue, actor?, reason? }) → { ok, id, originalValue }
    // undoCorrection({ id, actor? }) → { ok, id }
    // listCorrections({ accountId }) → { ok, rows }   READ-ONLY
    tools: {
      correctNumber:   (payload) => ipcRenderer.invoke(C.V2.TOOLS_CORRECT_NUMBER, payload),
      undoCorrection:  (payload) => ipcRenderer.invoke(C.V2.TOOLS_UNDO_CORRECTION, payload),
      listCorrections: (payload) => ipcRenderer.invoke(C.V2.TOOLS_LIST_CORRECTIONS, payload),
      // Merge duplicate artists / move one account (preview first; Undo by token).
      // previewMerge({ fromId, toId }) / mergeArtists({ fromId, toId, planKey })
      // previewMoveAccount({ fromId, toId, platformKey }) / moveAccount({ …, planKey })
      // undoArtistTool({ undoToken }) / artistToolHistory({ accountId })   (READ-ONLY)
      previewMerge:       (payload) => ipcRenderer.invoke(C.V2.TOOLS_PREVIEW_MERGE, payload),
      mergeArtists:       (payload) => ipcRenderer.invoke(C.V2.TOOLS_MERGE_ARTISTS, payload),
      previewMoveAccount: (payload) => ipcRenderer.invoke(C.V2.TOOLS_PREVIEW_MOVE, payload),
      moveAccount:        (payload) => ipcRenderer.invoke(C.V2.TOOLS_MOVE_ACCOUNT, payload),
      undoArtistTool:     (payload) => ipcRenderer.invoke(C.V2.TOOLS_UNDO_ARTIST_TOOL, payload),
      artistToolHistory:  (payload) => ipcRenderer.invoke(C.V2.TOOLS_ARTIST_TOOL_HISTORY, payload),
    },
    // Pitch status notifications (migration 015).
    // list(accountId, opts?) → { events, unseenCount }
    // Callout acknowledgement (migration 017).
    // loadCallouts(accountId) → { events: NotificationEvent[], total }
    // ack({ ids }) → { ok, changed }
    // ackAll({ accountId }) → { ok, changed }
    notifications: {
      list:         (accountId, opts) => ipcRenderer.invoke(C.V2.NOTIFICATIONS_LIST, accountId, opts || null),
      loadCallouts: (accountId)       => ipcRenderer.invoke(C.V2.NOTIFICATIONS_LOAD_CALLOUTS, accountId),
      ack:          (payload)         => ipcRenderer.invoke(C.V2.NOTIFICATIONS_ACK, payload),
      ackAll:       (payload)         => ipcRenderer.invoke(C.V2.NOTIFICATIONS_ACK_ALL, payload),
    },
    // ── 1.7 UI (UI-17-BUILD-PLAN §1, unit U0b) ───────────────────────────────
    // Every method takes ONE payload object (or nothing) and answers the shape
    // the contract comment names; nothing throws across IPC. A call answers
    // { ok:false, code:'E_NOT_READY' } only while its engine is not initialised.
    calendar: {
      load:            (payload) => ipcRenderer.invoke(C.CALENDAR.LOAD, payload || null),
      dayPosts:        (payload) => ipcRenderer.invoke(C.CALENDAR.DAY_POSTS, payload || null),
      status:          ()        => ipcRenderer.invoke(C.CALENDAR.STATUS),
      read:            (payload) => ipcRenderer.invoke(C.CALENDAR.READ, payload || null),
      connect:         ()        => ipcRenderer.invoke(C.CALENDAR.CONNECT),
      disconnect:      (payload) => ipcRenderer.invoke(C.CALENDAR.DISCONNECT, payload || null),
      sourceSet:       (payload) => ipcRenderer.invoke(C.CALENDAR.SOURCE_SET, payload || null),
      titleRules:      ()        => ipcRenderer.invoke(C.CALENDAR.TITLE_RULES),
      titleRulesSet:   (payload) => ipcRenderer.invoke(C.CALENDAR.TITLE_RULES_SET, payload || null),
      listingPages:    ()        => ipcRenderer.invoke(C.CALENDAR.LISTING_PAGES),
      listingPagesSet: (payload) => ipcRenderer.invoke(C.CALENDAR.LISTING_PAGES_SET, payload || null),
    },
    events: {
      list:              (payload) => ipcRenderer.invoke(C.EVENTS.LIST, payload || null),
      get:               (payload) => ipcRenderer.invoke(C.EVENTS.GET, payload || null),
      create:            (payload) => ipcRenderer.invoke(C.EVENTS.CREATE, payload || null),
      update:            (payload) => ipcRenderer.invoke(C.EVENTS.UPDATE, payload || null),
      hide:              (payload) => ipcRenderer.invoke(C.EVENTS.HIDE, payload || null),
      restore:           (payload) => ipcRenderer.invoke(C.EVENTS.RESTORE, payload || null),
      deleted:           (payload) => ipcRenderer.invoke(C.EVENTS.DELETED, payload || null),
      cancel:            (payload) => ipcRenderer.invoke(C.EVENTS.CANCEL, payload || null),
      uncancel:          (payload) => ipcRenderer.invoke(C.EVENTS.UNCANCEL, payload || null),
      pendingDuplicates: (payload) => ipcRenderer.invoke(C.EVENTS.PENDING_DUPLICATES, payload || null),
      dedupeCandidates:  (payload) => ipcRenderer.invoke(C.EVENTS.DEDUPE_CANDIDATES, payload || null),
      merge:             (payload) => ipcRenderer.invoke(C.EVENTS.MERGE, payload || null),
      unmerge:           (payload) => ipcRenderer.invoke(C.EVENTS.UNMERGE, payload || null),
      keepBoth:          (payload) => ipcRenderer.invoke(C.EVENTS.KEEP_BOTH, payload || null),
      undoKeepBoth:      (payload) => ipcRenderer.invoke(C.EVENTS.UNDO_KEEP_BOTH, payload || null),
      setListing:        (payload) => ipcRenderer.invoke(C.EVENTS.SET_LISTING, payload || null),
      nextUp:            (payload) => ipcRenderer.invoke(C.EVENTS.NEXT_UP, payload || null),
      chartMarkers:      (payload) => ipcRenderer.invoke(C.EVENTS.CHART_MARKERS, payload || null),
      contacts:          (payload) => ipcRenderer.invoke(C.EVENTS.CONTACTS, payload || null),
      contactUpsert:     (payload) => ipcRenderer.invoke(C.EVENTS.CONTACT_UPSERT, payload || null),
      link:              (payload) => ipcRenderer.invoke(C.EVENTS.LINK, payload || null),
      unlink:            (payload) => ipcRenderer.invoke(C.EVENTS.UNLINK, payload || null),
    },
    tasks: {
      templates:      (payload) => ipcRenderer.invoke(C.TASKS.TEMPLATES, payload || null),
      applyTemplates: (payload) => ipcRenderer.invoke(C.TASKS.APPLY_TEMPLATES, payload || null),
      forEvent:       (payload) => ipcRenderer.invoke(C.TASKS.FOR_EVENT, payload || null),
      open:           (payload) => ipcRenderer.invoke(C.TASKS.OPEN, payload || null),
      flagged:        (payload) => ipcRenderer.invoke(C.TASKS.FLAGGED, payload || null),
      setMeta:        (payload) => ipcRenderer.invoke(C.TASKS.SET_META, payload || null),
      endSeries:      (payload) => ipcRenderer.invoke(C.TASKS.END_SERIES, payload || null),
    },
    files: {
      list:              (payload) => ipcRenderer.invoke(C.FILES.LIST, payload || null),
      facets:            (payload) => ipcRenderer.invoke(C.FILES.FACETS, payload || null),
      search:            (payload) => ipcRenderer.invoke(C.FILES.SEARCH, payload || null),
      card:              (payload) => ipcRenderer.invoke(C.FILES.CARD, payload || null),
      collections:       (payload) => ipcRenderer.invoke(C.FILES.COLLECTIONS, payload || null),
      tags:              (payload) => ipcRenderer.invoke(C.FILES.TAGS, payload || null),
      versions:          (payload) => ipcRenderer.invoke(C.FILES.VERSIONS, payload || null),
      similarLive:       (payload) => ipcRenderer.invoke(C.FILES.SIMILAR_LIVE, payload || null),
      storage:           ()        => ipcRenderer.invoke(C.FILES.STORAGE),
      thumbs:            (payload) => ipcRenderer.invoke(C.FILES.THUMBS, payload || null),
      quicklook:         (payload) => ipcRenderer.invoke(C.FILES.QUICKLOOK, payload || null),
      open:              (payload) => ipcRenderer.invoke(C.FILES.OPEN, payload || null),
      reveal:            (payload) => ipcRenderer.invoke(C.FILES.REVEAL, payload || null),
      // Fire-and-forget: main starts the OS drag from an exported copy.
      startDrag:         (payload) => ipcRenderer.send(C.FILES.START_DRAG, payload || null),
      expand:            (payload) => ipcRenderer.invoke(C.FILES.EXPAND, payload || null),
      stageAll:          (payload) => ipcRenderer.invoke(C.FILES.STAGE_ALL, payload || null),
      stage:             (payload) => ipcRenderer.invoke(C.FILES.STAGE, payload || null),
      waiting:           ()        => ipcRenderer.invoke(C.FILES.WAITING),
      intake:            (payload) => ipcRenderer.invoke(C.FILES.INTAKE, payload || null),
      add:               (payload) => ipcRenderer.invoke(C.FILES.ADD, payload || null),
      addAll:            (payload) => ipcRenderer.invoke(C.FILES.ADD_ALL, payload || null),
      discard:           (payload) => ipcRenderer.invoke(C.FILES.DISCARD, payload || null),
      undoAdd:           (payload) => ipcRenderer.invoke(C.FILES.UNDO_ADD, payload || null),
      correct:           (payload) => ipcRenderer.invoke(C.FILES.CORRECT, payload || null),
      attach:            (payload) => ipcRenderer.invoke(C.FILES.ATTACH, payload || null),
      detach:            (payload) => ipcRenderer.invoke(C.FILES.DETACH, payload || null),
      move:              (payload) => ipcRenderer.invoke(C.FILES.MOVE, payload || null),
      undoMove:          (payload) => ipcRenderer.invoke(C.FILES.UNDO_MOVE, payload || null),
      delete:            (payload) => ipcRenderer.invoke(C.FILES.DELETE, payload || null),
      restore:           (payload) => ipcRenderer.invoke(C.FILES.RESTORE, payload || null),
      purgeNow:          (payload) => ipcRenderer.invoke(C.FILES.PURGE_NOW, payload || null),
      replace:           (payload) => ipcRenderer.invoke(C.FILES.REPLACE, payload || null),
      collectionCreate:  (payload) => ipcRenderer.invoke(C.FILES.COLLECTION_CREATE, payload || null),
      collectionRename:  (payload) => ipcRenderer.invoke(C.FILES.COLLECTION_RENAME, payload || null),
      collectionMove:    (payload) => ipcRenderer.invoke(C.FILES.COLLECTION_MOVE, payload || null),
      collectionDelete:  (payload) => ipcRenderer.invoke(C.FILES.COLLECTION_DELETE, payload || null),
      collectionRestore: (payload) => ipcRenderer.invoke(C.FILES.COLLECTION_RESTORE, payload || null),
      collectionAdd:     (payload) => ipcRenderer.invoke(C.FILES.COLLECTION_ADD, payload || null),
      collectionRemove:  (payload) => ipcRenderer.invoke(C.FILES.COLLECTION_REMOVE, payload || null),
      tag:               (payload) => ipcRenderer.invoke(C.FILES.TAG, payload || null),
      untag:             (payload) => ipcRenderer.invoke(C.FILES.UNTAG, payload || null),
      tagRename:         (payload) => ipcRenderer.invoke(C.FILES.TAG_RENAME, payload || null),
      tagDelete:         (payload) => ipcRenderer.invoke(C.FILES.TAG_DELETE, payload || null),
      pick:              ()        => ipcRenderer.invoke(C.FILES.PICK),
      // The absolute path of a dropped File (webUtils; the renderer never reads
      // the file). '' when the File has no path (e.g. dragged from a browser).
      // A non-empty path is also granted to this window over FILES.GRANT, so the
      // drop's files:expand / files:stage accept it; '' sends nothing. There is
      // no generic grant(path) on window.api: only a real dropped File grants.
      pathOf:            (file) => {
        let p = '';
        try { p = webUtils.getPathForFile(file) || ''; } catch (_) { return ''; }
        if (typeof p !== 'string' || !p) return '';
        try { ipcRenderer.send(C.FILES.GRANT, { path: p }); } catch (_) { /* the stage answers E_BAD_PATH */ }
        return p;
      },
      // stage-all progress (push-only); returns its unsubscribe.
      onProgress:        (cb) => _subscribe(C.FILES.PROGRESS, cb),
    },
    history: {
      inspect:     (payload) => ipcRenderer.invoke(C.HISTORY.INSPECT, payload || null),
      preview:     (payload) => ipcRenderer.invoke(C.HISTORY.PREVIEW, payload || null),
      commit:      (payload) => ipcRenderer.invoke(C.HISTORY.COMMIT, payload || null),
      undoPreview: (payload) => ipcRenderer.invoke(C.HISTORY.UNDO_PREVIEW, payload || null),
      undo:        (payload) => ipcRenderer.invoke(C.HISTORY.UNDO, payload || null),
      list:        (payload) => ipcRenderer.invoke(C.HISTORY.LIST, payload || null),
    },
    digest: {
      load:        (payload) => ipcRenderer.invoke(C.DIGEST.LOAD, payload || null),
      list:        ()        => ipcRenderer.invoke(C.DIGEST.LIST),
      markSeen:    (payload) => ipcRenderer.invoke(C.DIGEST.MARK_SEEN, payload || null),
      settings:    ()        => ipcRenderer.invoke(C.DIGEST.SETTINGS),
      settingsSet: (payload) => ipcRenderer.invoke(C.DIGEST.SETTINGS_SET, payload || null),
      // Notification click → { digestId } (push-only); returns its unsubscribe.
      onOpen:      (cb) => _subscribe(C.DIGEST.OPEN, cb),
    },
  },

  // Compare — on-the-fly cross-post / hashtag-cohort comparison (read-only, no
  // migration). Spec §4 / reconciliation A3. channel: compare:load.
  compare: {
    load: (accountId, opts) => ipcRenderer.invoke(C.COMPARE.LOAD, accountId, opts || null),
  },

  // CSV import — per-service stream-data import behind a native file dialog.
  // pickAndPreview opens a dialog and returns a preview + token; previewPath
  // previews a known path (test/automation); commit applies the token.
  csvImport: {
    pickAndPreview: (accountId, opts)           => ipcRenderer.invoke(C.CSV_IMPORT.PICK_AND_PREVIEW, accountId, opts || null),
    previewPath:    (accountId, filePath, opts) => ipcRenderer.invoke(C.CSV_IMPORT.PREVIEW_PATH, accountId, filePath, opts || null),
    commit:         (accountId, token, opts)    => ipcRenderer.invoke(C.CSV_IMPORT.COMMIT, accountId, token, opts || null),
  },

  // syncImport.preview/commit removed (2026-09-24 optimize-16 C2) — no renderer caller; capture
  // imports go through capture.import.

  // Capture Window (3.6) — the in-app passive collection window. open()
  // spawns one window per session (shared 'persist:capture' login session);
  // onStatus streams CaptureStatus pushes (also fired with state:'closed' on
  // teardown). creds.status NEVER returns a password.
  capture: {
    open: (accountId, platform, themeVars, opts) => ipcRenderer.invoke(C.CAPTURE.OPEN, accountId, platform, themeVars || null, opts && opts.resume === true ? { resume: true } : null),
    // 1.9 C7: runs held until saved or discarded.
    heldList: () => ipcRenderer.invoke(C.CAPTURE.HELD_LIST),
    heldSave: (accountId, platform) => ipcRenderer.invoke(C.CAPTURE.HELD_SAVE, { accountId, platform }),
    heldDiscard: (accountId, platform) => ipcRenderer.invoke(C.CAPTURE.HELD_DISCARD, { accountId, platform }),
    close:      ()                    => ipcRenderer.invoke(C.CAPTURE.CLOSE),
    statusGet:  ()                    => ipcRenderer.invoke(C.CAPTURE.STATUS_GET),
    import:     (runId)               => ipcRenderer.invoke(C.CAPTURE.IMPORT, { runId }),
    onStatus:   (cb)                  => _subscribe(C.CAPTURE.STATUS, cb),
    creds: {
      save:   (payload)  => ipcRenderer.invoke(C.CAPTURE.CREDS_SAVE, payload),
      clear:  (platform) => ipcRenderer.invoke(C.CAPTURE.CREDS_CLEAR, platform),
      status: (platform) => ipcRenderer.invoke(C.CAPTURE.CREDS_STATUS, platform),
    },
  },

  activity: {
    load:         (opts)   => ipcRenderer.invoke(C.V2.ACTIVITY_LOAD, opts),
    // Migration 012 — dismiss failed runs from the activity surface.
    // ack: specific run ids; ackAllFailed: every unacknowledged failed run,
    // optionally scoped { accountId?, before? }. Both idempotent.
    ack:          (runIds) => ipcRenderer.invoke(C.V2.ACTIVITY_ACK, { runIds }),
    ackAllFailed: (opts)   => ipcRenderer.invoke(C.V2.ACTIVITY_ACK_ALL_FAILED, opts || null),
    onUpdate:     (cb)   => _subscribe(C.ACTIVITY.UPDATE, cb),
  },

  // window.api.health — diagnostics runner (no account scope).
  // runCheck() → full 15-probe result (see HEALTH-SCREEN-DESIGN.md).
  health: {
    runCheck: () => ipcRenderer.invoke(C.HEALTH.CHECK_RUN),
  },

  // window.api.v2.health and window.api.v2.fixes are added inside the v2 object
  // below (see the v2: { … } block).

  sheets: {
    loadConfig:      () => ipcRenderer.invoke(C.SHEETS.LOAD_CONFIG),
    saveConfig:      (cfg) => ipcRenderer.invoke(C.SHEETS.SAVE_CONFIG, cfg),
    testConnection:  () => ipcRenderer.invoke(C.SHEETS.TEST_CONNECTION),
    sync:            (accountId) => ipcRenderer.invoke(C.SHEETS.SYNC, accountId || null),
    autoSyncToggle:  (enabled) => ipcRenderer.invoke(C.SHEETS.AUTO_SYNC_TOGGLE, !!enabled),
    // Read-only first-sync dry run: row counts only, nothing written.
    preview:         (accountId) => ipcRenderer.invoke(C.SHEETS.PREVIEW, accountId || null),
  },

  creative: {
    getForPost:   (postId) => ipcRenderer.invoke(C.CREATIVE.POST_GET, { postId }),
    enqueue:      (ref, overrides) => ipcRenderer.invoke(C.CREATIVE.POST_ENQUEUE, { ref, overrides: overrides || null }),
    cancelJob:    (jobId) => ipcRenderer.invoke(C.CREATIVE.JOB_CANCEL, { jobId }),
    onProgress:   (cb) => _subscribe(C.CREATIVE.PROGRESS, cb),
    model: {
      status:     () => ipcRenderer.invoke(C.CREATIVE.MODEL_STATUS),
      install:    () => ipcRenderer.invoke(C.CREATIVE.MODEL_INSTALL),
      cancel:     () => ipcRenderer.invoke(C.CREATIVE.MODEL_CANCEL),
      uninstall:  () => ipcRenderer.invoke(C.CREATIVE.MODEL_UNINSTALL),
      onProgress: (cb) => _subscribe(C.CREATIVE.MODEL_PROGRESS, cb),
    },
  },

  // The `ai` bridge was REMOVED 2026-08-31 with electron/ai/**. The single
  // non-LLM capability it carried (statistical anomaly detection) lives here.
  insights: {
    getAnomalies:   (accountId) => ipcRenderer.invoke(C.INSIGHTS.GET_ANOMALIES, accountId),
  },
  // W2 — scraping accuracy review queue (flag-rounded toggle).
  analytics: {
    listRounded:    (accountId) => ipcRenderer.invoke(C.ANALYTICS.LIST_ROUNDED, accountId),
    confirmRounded: (payload)   => ipcRenderer.invoke(C.ANALYTICS.CONFIRM_ROUNDED, payload),
  },

  // CONNECTIONS — OAuth connector status + management (WU-B11, TRACK-B §5).
  // Returns ONLY ConnectionStatus DTOs — no raw tokens cross the IPC boundary.
  // ConnectionStatus: { platform, accountId, connected, expiresAt|null,
  //                     lastError|null (typed code only), scopes[], lastPolledAt|null }
  connections: {
    list:        ()                               => ipcRenderer.invoke(C.CONNECTIONS.LIST),
    status:      (platform, accountId)            => ipcRenderer.invoke(C.CONNECTIONS.STATUS, platform, accountId),
    connect:     (platform, accountId)            => ipcRenderer.invoke(C.CONNECTIONS.CONNECT, platform, accountId),
    reconnect:   (platform, accountId)            => ipcRenderer.invoke(C.CONNECTIONS.RECONNECT, platform, accountId),
    disconnect:  (platform, accountId)            => ipcRenderer.invoke(C.CONNECTIONS.DISCONNECT, platform, accountId),
    metaSave:         (payload) => ipcRenderer.invoke(C.CONNECTIONS.META_SAVE, payload),
    clientSave:       (payload) => ipcRenderer.invoke(C.CONNECTIONS.CLIENT_SAVE, payload),
    metaOauthStart:   (payload) => ipcRenderer.invoke(C.CONNECTIONS.META_OAUTH_START, payload),
    metaOauthPages:   (payload) => ipcRenderer.invoke(C.CONNECTIONS.META_OAUTH_PAGES, payload),
    metaOauthSave:    (payload) => ipcRenderer.invoke(C.CONNECTIONS.META_OAUTH_SAVE, payload),
    metaOauthCancel:  (payload) => ipcRenderer.invoke(C.CONNECTIONS.META_OAUTH_CANCEL, payload),
    tiktokOauthStart:    (payload) => ipcRenderer.invoke(C.CONNECTIONS.TIKTOK_OAUTH_START, payload),
    tiktokOauthComplete: (payload) => ipcRenderer.invoke(C.CONNECTIONS.TIKTOK_OAUTH_COMPLETE, payload),
    tiktokOauthCancel:   (payload) => ipcRenderer.invoke(C.CONNECTIONS.TIKTOK_OAUTH_CANCEL, payload),
  },

  // TEAM — token-free Team & Devices IPC surface. Raw relay tokens, DEKs, and
  // private device keys never cross this boundary.
  team: {
    status:        ()        => ipcRenderer.invoke(C.TEAM.STATUS),
    enable:        ()        => ipcRenderer.invoke(C.TEAM.ENABLE),
    disable:       ()        => ipcRenderer.invoke(C.TEAM.DISABLE),
    signIn:        (payload) => ipcRenderer.invoke(C.TEAM.SIGN_IN, payload),
    signOut:       ()        => ipcRenderer.invoke(C.TEAM.SIGN_OUT),
    pairBegin:     (payload) => ipcRenderer.invoke(C.TEAM.PAIR_BEGIN, payload),
    pairSasConfirm:(payload) => ipcRenderer.invoke(C.TEAM.PAIR_SAS_CONFIRM, payload),
    createInvite:  ()        => ipcRenderer.invoke(C.TEAM.INVITE_CREATE),
    joinRequests:  ()        => ipcRenderer.invoke(C.TEAM.JOIN_REQUESTS),
    approveJoin:   (payload) => ipcRenderer.invoke(C.TEAM.JOIN_APPROVE, payload),
    pollJoin:      ()        => ipcRenderer.invoke(C.TEAM.JOIN_POLL),
    unpair:        ()        => ipcRenderer.invoke(C.TEAM.UNPAIR),
    members: {
      list:        ()        => ipcRenderer.invoke(C.TEAM.MEMBERS_LIST),
      revoke:      (payload) => ipcRenderer.invoke(C.TEAM.MEMBER_REVOKE, payload),
    },
    syncNow:       (opts)    => ipcRenderer.invoke(C.TEAM.SYNC_NOW, opts || null),
    coordLoad:     (opts)    => ipcRenderer.invoke(C.TEAM.COORD_LOAD, opts || null),
    health:        ()        => ipcRenderer.invoke(C.TEAM.HEALTH_GET),
    onEvent:       (cb)      => _subscribe(C.TEAM.EVENT, cb),
    // Admin/diagnostics (READ-ONLY v1 — view + request diag bundles only; no
    // remote settings mutation, no remote execution). Admin-gated server-side.
    adminFleet:    ()        => ipcRenderer.invoke(C.TEAM.ADMIN_FLEET),
    diag: {
      local:       ()        => ipcRenderer.invoke(C.TEAM.DIAG_LOCAL),
      request:     (payload) => ipcRenderer.invoke(C.TEAM.DIAG_REQUEST, payload),
      list:        ()        => ipcRenderer.invoke(C.TEAM.DIAG_LIST),
      get:         (payload) => ipcRenderer.invoke(C.TEAM.DIAG_GET, payload),
    },
  },

  // 1.7 edition sync. No arguments: the main process owns config, session and role.
  sync: {
    editionStatus:    ()   => ipcRenderer.invoke(C.SYNC.EDITION_STATUS),
    publishNow:       ()   => ipcRenderer.invoke(C.SYNC.PUBLISH_NOW),
    checkNow:         ()   => ipcRenderer.invoke(C.SYNC.CHECK_NOW),
    releaseDemotionHold:    ()          => ipcRenderer.invoke(C.SYNC.RELEASE_DEMOTION_HOLD),
    resetPartitionFromTeam: (partition) => ipcRenderer.invoke(C.SYNC.RESET_PARTITION, { partition }),
    // PLAN-TEAM-SYNC U9: mode 'plan' (dry run) | 'run' | 'progress'.
    seedServiceHistory:     (mode)      => ipcRenderer.invoke(C.SYNC.SEED_SERVICE_HISTORY, { mode }),
    // Release 18 sync safety net. Main answers E_NOT_READY / E_NO_SYNC only while team sharing is not running on this Mac.
    debugSnapshot:          ()          => ipcRenderer.invoke(C.SYNC.DEBUG_SNAPSHOT),
    shrinkAccept:           (partition) => ipcRenderer.invoke(C.SYNC.SHRINK_ACCEPT, { partition }),
    shrinkKeep:             (partition) => ipcRenderer.invoke(C.SYNC.SHRINK_KEEP, { partition }),
    publishAnyway:          (partition) => ipcRenderer.invoke(C.SYNC.PUBLISH_ANYWAY, { partition }),
    applyDeclined:          (partition, seq) => ipcRenderer.invoke(C.SYNC.APPLY_DECLINED, { partition, seq }),
    crosscheck:             (opts)      => ipcRenderer.invoke(C.SYNC.CROSSCHECK, { force: !!(opts && opts.force) }),
    flags:                  ()          => ipcRenderer.invoke(C.SYNC.FLAGS),
    onEditionChanged: (cb) => _subscribe(C.SYNC.EDITION_CHANGED, cb),
  },

  // PLAN-TEAM-SYNC U8: who is running which streaming capture. Read-only.
  teamCapture: {
    status:     (opts) => ipcRenderer.invoke(C.TEAM_CAPTURE.STATUS, { refresh: !!(opts && opts.refresh === true) }),
    watch:      (watching) => ipcRenderer.invoke(C.TEAM_CAPTURE.WATCH, { watching: watching === true }),
    partitions: ()     => ipcRenderer.invoke(C.TEAM_CAPTURE.PARTITIONS),
    onChanged:  (cb)   => _subscribe(C.TEAM_CAPTURE.CHANGED, cb),
  },

  // ---------------------------------------------------------------------------
  // 1.6 wave-1 reads (optimize-16 w1c, unit 1.9). READ-ONLY: nothing here
  // writes, fetches or collects. Every call resolves to its read model or to
  // { error, code }; none rejects on bad input.
  // ---------------------------------------------------------------------------
  // Today's weekly brief. opts: { lastSeen?: ISO, role?: 'writer'|'reader' }.
  briefing: {
    weekly:   (accountId, opts)  => ipcRenderer.invoke(C.BRIEFING.WEEKLY, accountId, opts || null),
  },
  // Collection truth. accountId null = every live artist.
  collection: {
    status:   (accountId, opts)  => ipcRenderer.invoke(C.COLLECTION.STATUS, accountId ?? null, opts || null),
    queue:    (accountId, opts)  => ipcRenderer.invoke(C.COLLECTION.QUEUE, accountId ?? null, opts || null),
    coverage: (accountId, opts)  => ipcRenderer.invoke(C.COLLECTION.COVERAGE, accountId ?? null, opts || null),
    ledger:   (accountId, opts)  => ipcRenderer.invoke(C.COLLECTION.LEDGER, accountId ?? null, opts || null),
    schedule: (accountId)        => ipcRenderer.invoke(C.COLLECTION.SCHEDULE, accountId ?? null),
  },
  // The one post "vs usual" rule. opts: { postIds? | groups? | recent?, platform?, asOf? }.
  posts: {
    performance: (accountId, opts) => ipcRenderer.invoke(C.POSTS.PERFORMANCE, accountId, opts || null),
  },
  // G-RT: macOS Reduce Transparency / Increase Contrast (nativeTheme).
  // a11y() pulls; onA11y(cb) pushes on change and returns its unsubscribe.
  theme: {
    a11y:     ()   => ipcRenderer.invoke(C.THEME.A11Y),
    onA11y:   (cb) => _subscribe(C.THEME.A11Y_CHANGED, cb),
  },
  // G-AMB: a release cover's two dominant hue wells, from the local cache only.
  cover: {
    wells:    (releaseId) => ipcRenderer.invoke(C.COVER.WELLS, releaseId),
  },
  // w2b2 u211: notification / menu-bar click-through (push-only). cb receives
  // { artistId, route }; returns its unsubscribe.
  nav: {
    onOpenArtistAt: (cb) => _subscribe(C.NAV.OPEN_ARTIST_AT, cb),
    // 2026-09-27 optimize-16 w2c: native menu commands (push-only). cb
    // receives { command: 'room-view' | 'shortcuts' }; returns its unsubscribe.
    onMenuCommand: (cb) => _subscribe(C.NAV.MENU_COMMAND, cb),
  },
});
