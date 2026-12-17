'use strict';

// electron/v2/read-models/health-read-model.js
//
// Health screen read model — migration 013.
//
// Returns the full data contract consumed by the Health screen and IPC handler.
// Never throws — returns a safe empty skeleton when DB is unavailable.
//
// buildHealthVM({ accountId, filter, limit }, live) → {
//   attention, timeline, counts,
//   sessions, connections, lastCollection
// }
//
// `live` is injected by the IPC handler:
//   live.sessions    — { checkedAt, platforms: [...] } | null
//   live.connections — { total, ok, worst } | null

const { tryDb } = require('../db/helpers/db-safe');
const { classifyError, resolveError } = require('../../shared/error-codes');
const { getBasePlatform } = require('../db/helpers/platform');

// ── Platform label helper ─────────────────────────────────────────────────────
// Mirrors how activity-read-model.js derives platform labels: the JOIN onto
// account_platforms.label is used when an accountId is in scope, otherwise we
// fall back to a capitalised base-platform name. For health_events that carry a
// platform_key but no account scope we use this fallback directly.

const PLATFORM_DISPLAY = {
  instagram:    'Instagram',
  tiktok:       'TikTok',
  youtube:      'YouTube',
  youtubemusic: 'YouTube Music',
  facebook:     'Facebook',
  twitter:      'Twitter',
  spotify:      'Spotify',
  soundcloud:   'SoundCloud',
  bluesky:      'Bluesky',
  twitch:       'Twitch',
};

function platformDisplayName(platformKey) {
  if (!platformKey) return null;
  const base = getBasePlatform(platformKey);
  return PLATFORM_DISPLAY[base] || (base.charAt(0).toUpperCase() + base.slice(1));
}

// ── DB safety ────────────────────────────────────────────────────────────────


// ── Time helpers ─────────────────────────────────────────────────────────────

function _iso7dAgo() {
  return new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
}

function _iso24hAgo() {
  return new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
}

// ── Resolve a code+message pair into taxonomy fields ──────────────────────────
// Handles both modern rows (error_code populated) and legacy rows (NULL code,
// classify from error_message at read time).

function _resolveRow(errorCode, errorMessage, platformKey) {
  // HS-1: a stored 'E_UNKNOWN' (or NULL) code is NON-AUTHORITATIVE. Older rows were
  // written before the classifier learned net::ERR_* (and other) families, so they
  // carry E_UNKNOWN even though the raw error_message now classifies cleanly. Treat
  // both NULL and a literal 'E_UNKNOWN' as "not yet classified" and re-run the
  // classifier at READ time against the stored message. A row that genuinely
  // resolves to E_UNKNOWN simply re-derives E_UNKNOWN (no change); a row whose
  // message now maps to a real code (e.g. net::ERR_NAME_NOT_RESOLVED →
  // E_CONNECTOR_NETWORK) gets its honest taxonomy instead of "Something went wrong".
  let code = errorCode;
  if (!code || code === 'E_UNKNOWN') {
    code = classifyError(errorMessage || '', { platformKey: platformKey || '' });
  }
  const label = platformDisplayName(platformKey);
  return { effectiveCode: code, ...resolveError(code, { platformLabel: label, rawMessage: errorMessage }) };
}

// ── Import sentence helper ────────────────────────────────────────────────────

function _importSentence(row) {
  // Use platformDisplayName so 'soundcloud' → 'SoundCloud', 'youtubemusic' →
  // 'YouTube Music', etc. — consistent with the scrape_runs label derivation.
  const service = platformDisplayName(row.service) || 'Unknown';
  const n = row.row_count || 0;
  const origin = row.source_origin || 'imported';
  let via;
  if (origin === 'passive') via = 'via capture';
  else if (origin === 'api') via = 'via API';
  else via = 'CSV import';
  return `Imported ${service} data · ${n} row${n === 1 ? '' : 's'} · ${via}`;
}

// ── FAILED-24H COUNT (shared between health read model and activity pill) ─────
//
// This is the canonical implementation.  It is also reproduced inside
// _buildCounts() below for the counts.failed24h field.  Both must stay in
// exact parity with loadActivity()'s failedLast24h rollup:
//   • 24h window anchored to Date.now()
//   • status = 'failed'
//   • acknowledged_at IS NULL  (dismissed runs calmed the pill — don't re-count)
//   • platform_key IS NOT NULL (exclude anonymous orchestrator rows)
//
// SCOPE-1: when accountId is provided the count is ARTIST-SCOPED so the Health
// scards agree with what the sidebar pill reports for that artist.  The Health
// screen itself always renders with an accountId when one is active, so the
// scard and pill will stay in lock-step.
//
// Export this function so external callers (tests, IPC handlers) can derive the
// same number without duplicating the SQL.

function countFailedLast24h(db, accountId = null) {
  if (!db) return 0;
  const cutoff = _iso24hAgo();
  const clauses = [
    'started_at >= ?',
    "status = 'failed'",
    'acknowledged_at IS NULL',
    'platform_key IS NOT NULL',
  ];
  const params = [cutoff];
  if (accountId) {
    clauses.push('account_id = ?');
    params.push(accountId);
  }
  const row = db.prepare(
    `SELECT COUNT(*) AS n FROM scrape_runs WHERE ${clauses.join(' AND ')}`
  ).get(...params);
  return row ? (row.n || 0) : 0;
}

// ── ATTENTION GROUPS ──────────────────────────────────────────────────────────
//
// Sources:
//   scrape_runs:  status='failed', acknowledged_at IS NULL, started_at >= 7d ago
//   health_events: acknowledged_at IS NULL, occurred_at >= 7d ago
//
// Group key: (platformKey||source, error_code).
// Each group has up to 5 tech entries (most recent first).
//
// When accountId is provided, _buildAttention returns ONLY that artist's items.
// _buildWorkspaceBand returns summarised items for all other artists and NULL-
// account scheduled runs so the user can see why the pill fired even when their
// own artist screen shows nothing.

function _buildAttention(db, accountId) {
  const window7d = _iso7dAgo();

  // --- scrape_runs failed rows (unacknowledged, last 7d) ---
  //
  // Exclude platform-less orchestrator rows (platformKey IS NULL). These are
  // parent/aggregate run rows written by runAllScrapers / runScheduledScrapes /
  // runAllAccounts for the batch itself. Their failed status only reflects that
  // one or more children failed — the individual child platform failures are
  // already captured as separate rows with their own platform_key and error
  // details. Surfacing the anonymous orchestrator row adds nothing useful and
  // produces an "E_UNKNOWN / Something went wrong that the app does not recognize
  // yet" entry in the Attention section with no platform label, no actionable
  // message, and no way for the user to fix anything. The child rows carry all
  // the signal; the orchestrator row is metadata only.
  const runClauses = [
    "r.status = 'failed'",
    'r.acknowledged_at IS NULL',
    'r.started_at >= ?',
    'r.platform_key IS NOT NULL',
  ];
  const runParams = [window7d];
  if (accountId) {
    runClauses.push('r.account_id = ?');
    runParams.push(accountId);
  }
  const runRows = db.prepare(`
    SELECT r.id, r.account_id, r.platform_key, r.error_code, r.error_message,
           r.error_detail, r.started_at, r.finished_at,
           a.name AS account_name,
           ap.label AS platform_label
    FROM scrape_runs r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN account_platforms ap
           ON ap.account_id = r.account_id AND ap.platform_key = r.platform_key
    WHERE ${runClauses.join(' AND ')}
    ORDER BY r.started_at DESC
  `).all(...runParams);

  // --- health_events unacknowledged, last 7d ---
  // system-wide events (NULL account_id) always included; when accountId provided
  // also include account-scoped events for that account.
  let evtClauses = ['he.acknowledged_at IS NULL', 'he.occurred_at >= ?'];
  const evtParams = [window7d];
  if (accountId) {
    evtClauses.push('(he.account_id IS NULL OR he.account_id = ?)');
    evtParams.push(accountId);
  }
  const evtRows = db.prepare(`
    SELECT he.id, he.occurred_at, he.source, he.error_code, he.account_id,
           he.platform_key, he.message, he.detail_json,
           a.name AS account_name
    FROM health_events he
    LEFT JOIN accounts a ON a.id = he.account_id
    WHERE ${evtClauses.join(' AND ')}
    ORDER BY he.occurred_at DESC
  `).all(...evtParams);

  // Build groups: Map<groupKey, group>
  const groups = new Map();

  for (const row of runRows) {
    const { effectiveCode, plainCause, suggestedAction, fix, transient } = _resolveRow(
      row.error_code, row.error_message, row.platform_key,
    );
    const pKey = row.platform_key || '';
    const groupKey = `scrape:${pKey}:${effectiveCode}`;

    if (!groups.has(groupKey)) {
      const label = row.platform_label || platformDisplayName(row.platform_key) || null;
      groups.set(groupKey, {
        key: groupKey,
        source: 'scrape',
        platformKey: row.platform_key || null,
        platformLabel: label,
        accountId: row.account_id || null,
        accountName: row.account_name || null,
        code: effectiveCode,
        plainCause,
        suggestedAction,
        fix,
        transient,
        count: 0,
        // lastAt/firstAt span the group so the UI can say honestly when the
        // SAME issue has been recurring for days ("5 failed runs since Jun 8").
        lastAt: null,
        firstAt: null,
        runIds: [],
        eventIds: [],
        tech: [],
      });
    }
    const g = groups.get(groupKey);
    g.count++;
    g.runIds.push(row.id);
    const ts = row.started_at;
    if (!g.lastAt || ts > g.lastAt) g.lastAt = ts;
    if (!g.firstAt || ts < g.firstAt) g.firstAt = ts;
    // cap tech at 5 most recent — rows are already ordered DESC
    if (g.tech.length < 5) {
      let detail = null;
      if (row.error_detail) {
        try { detail = JSON.parse(row.error_detail); } catch (_) {}
      }
      g.tech.push({
        runId: row.id,
        code: effectiveCode,
        raw: row.error_message || null,
        startedAt: row.started_at || null,
        finishedAt: row.finished_at || null,
        detail,
      });
    }
  }

  for (const row of evtRows) {
    const { effectiveCode, plainCause, suggestedAction, fix, transient } = _resolveRow(
      row.error_code, null, row.platform_key,
    );
    const pKey = row.platform_key || row.source || '';
    const groupKey = `system:${pKey}:${effectiveCode}`;

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        key: groupKey,
        source: 'system',
        platformKey: row.platform_key || null,
        platformLabel: platformDisplayName(row.platform_key),
        accountId: row.account_id || null,
        accountName: row.account_name || null,
        code: effectiveCode,
        plainCause,
        suggestedAction,
        fix,
        transient,
        count: 0,
        lastAt: null,
        firstAt: null,
        runIds: [],
        eventIds: [],
        tech: [],
      });
    }
    const g = groups.get(groupKey);
    g.count++;
    g.eventIds.push(row.id);
    const ts = row.occurred_at;
    if (!g.lastAt || ts > g.lastAt) g.lastAt = ts;
    if (!g.firstAt || ts < g.firstAt) g.firstAt = ts;
    if (g.tech.length < 5) {
      let detail = null;
      if (row.detail_json) {
        try { detail = JSON.parse(row.detail_json); } catch (_) {}
      }
      g.tech.push({
        eventId: row.id,
        code: effectiveCode,
        raw: row.message || null,
        startedAt: ts,
        finishedAt: null,
        detail,
      });
    }
  }

  // Sort groups: lastAt desc
  const sorted = Array.from(groups.values()).sort((a, b) => {
    if (a.lastAt > b.lastAt) return -1;
    if (a.lastAt < b.lastAt) return 1;
    return 0;
  });

  return sorted;
}

// ── WORKSPACE BAND ────────────────────────────────────────────────────────────
//
// When the Health screen is scoped to a specific artist (accountId), other
// artists' unacknowledged failures and NULL-account scheduled-run failures are
// invisible to _buildAttention(). A user clicking a red pill (which counts
// WORKSPACE-WIDE) can land on a screen that shows nothing actionable.
//
// _buildWorkspaceBand returns a compact summary array — one entry per
// (accountId|null, platformKey, code) triplet — for:
//
//   a) Runs with account_id != activeAccountId (other artists)
//   b) Runs with account_id IS NULL (scheduled umbrella runs that are
//      platform-less can't ever appear on any artist's screen — surface them
//      as workspace-level items)
//
// Each entry has a `workspaceBand: true` flag so the view can render a
// distinct "Other artists / Workspace" section. The `switchAction` field
// carries `select-artist` affordance data when accountName is known.

function _buildWorkspaceBand(db, activeAccountId) {
  const window7d = _iso7dAgo();

  // Query failed runs NOT belonging to the active artist (includes NULL account).
  const rows = db.prepare(`
    SELECT r.id, r.account_id, r.platform_key, r.error_code, r.error_message,
           r.started_at, r.finished_at,
           a.name AS account_name
    FROM scrape_runs r
    LEFT JOIN accounts a ON a.id = r.account_id
    WHERE r.status = 'failed'
      AND r.acknowledged_at IS NULL
      AND r.started_at >= ?
      AND (r.account_id != ? OR r.account_id IS NULL)
    ORDER BY r.started_at DESC
  `).all(window7d, activeAccountId || '');

  if (rows.length === 0) return [];

  // Group by (account_id, platform_key, effectiveCode).
  const groups = new Map();

  for (const row of rows) {
    const { effectiveCode, plainCause, suggestedAction, fix, transient } = _resolveRow(
      row.error_code, row.error_message, row.platform_key,
    );
    const isNullAccount = !row.account_id;
    const acctKey = row.account_id || '__null__';
    const pKey    = row.platform_key || '__none__';
    const groupKey = `ws:${acctKey}:${pKey}:${effectiveCode}`;

    if (!groups.has(groupKey)) {
      const label = platformDisplayName(row.platform_key);
      // NULL-account scheduled runs: shown as "Scheduled refresh failed" with
      // no switch-artist affordance (they belong to no specific artist).
      let displayCause;
      if (isNullAccount) {
        displayCause = row.platform_key
          ? `${label || 'Platform'}: ${plainCause}`
          : 'Scheduled refresh failed';
      } else {
        displayCause = row.account_name
          ? `${row.account_name}: ${plainCause}`
          : plainCause;
      }

      groups.set(groupKey, {
        key: groupKey,
        source: isNullAccount ? 'workspace-scheduled' : 'workspace',
        workspaceBand: true,
        platformKey: row.platform_key || null,
        platformLabel: label,
        accountId: row.account_id || null,
        accountName: row.account_name || null,
        code: effectiveCode,
        plainCause: displayCause,
        suggestedAction,
        fix,
        transient,
        count: 0,
        lastAt: null,
        firstAt: null,
        runIds: [],
        eventIds: [],
        tech: [],
        // Switch-artist affordance: populated for known-account items only.
        switchArtistId: (!isNullAccount && row.account_id) ? row.account_id : null,
      });
    }
    const g = groups.get(groupKey);
    g.count++;
    g.runIds.push(row.id);
    const ts = row.started_at;
    if (!g.lastAt || ts > g.lastAt) g.lastAt = ts;
    if (!g.firstAt || ts < g.firstAt) g.firstAt = ts;
    if (g.tech.length < 5) {
      g.tech.push({
        runId: row.id,
        raw: row.error_message || null,
        startedAt: row.started_at || null,
        finishedAt: row.finished_at || null,
      });
    }
  }

  return Array.from(groups.values()).sort((a, b) => {
    if (a.lastAt > b.lastAt) return -1;
    if (a.lastAt < b.lastAt) return 1;
    return 0;
  });
}

// ── TIMELINE ──────────────────────────────────────────────────────────────────
//
// Filters:
//   'all'      — scrape_runs (all statuses) + stream_imports + health_events
//   'failures' — scrape_runs status IN ('failed','cancelled') + ALL health_events
//   'imports'  — stream_imports only
//   'system'   — health_events only
//
// accountId scoping: runs+imports scoped to account; health_events with NULL
// account_id always included; account-scoped events included when account matches.
//
// Entries unified and sorted newest-first, then LIMIT applied.

function _buildTimeline(db, accountId, filter, limit) {
  const entries = [];

  // --- scrape_runs ---
  const includeRuns = filter === 'all' || filter === 'failures';
  if (includeRuns) {
    const runClauses = [];
    const runParams = [];
    if (filter === 'failures') {
      runClauses.push("r.status = 'failed'");
    }
    if (accountId) {
      runClauses.push('r.account_id = ?');
      runParams.push(accountId);
    }
    const where = runClauses.length ? `WHERE ${runClauses.join(' AND ')}` : '';
    const runRows = db.prepare(`
      SELECT r.id, r.account_id, r.platform_key, r.run_type, r.status,
             r.started_at, r.finished_at, r.error_code, r.error_message,
             r.error_detail, r.acknowledged_at,
             a.name AS account_name,
             ap.label AS platform_label
      FROM scrape_runs r
      LEFT JOIN accounts a ON a.id = r.account_id
      LEFT JOIN account_platforms ap
             ON ap.account_id = r.account_id AND ap.platform_key = r.platform_key
      ${where}
      ORDER BY COALESCE(r.finished_at, r.started_at) DESC
      LIMIT ?
    `).all(...runParams, limit);

    for (const row of runRows) {
      const at = row.finished_at || row.started_at;
      const label = row.platform_label || platformDisplayName(row.platform_key) || null;
      const runType = row.run_type || 'run';

      // Bulk/scheduled orchestrator rows have a NULL platform_key; derive a
      // meaningful sentence from the run_type + account name rather than
      // emitting "Unknown bulk completed" (H-8 event-label fix).
      const isBulkOrchestrator = !row.platform_key
        && (runType === 'bulk' || runType === 'scheduled' || runType === 'all');
      const accountClause = row.account_name ? ` · ${row.account_name}` : '';

      let sentence;
      let tech = null;
      if (row.status === 'success') {
        if (isBulkOrchestrator) {
          const typeWord = runType === 'scheduled' ? 'Scheduled refresh' : 'Bulk refresh';
          sentence = `${typeWord} completed${accountClause}`;
        } else {
          sentence = `${label || 'Unknown'} ${runType} completed`;
        }
      } else if (row.status === 'cancelled') {
        if (isBulkOrchestrator) {
          const typeWord = runType === 'scheduled' ? 'Scheduled refresh' : 'Bulk refresh';
          sentence = `${typeWord} cancelled${accountClause}`;
        } else {
          sentence = `${label || 'Unknown'} run cancelled`;
        }
      } else if (row.status === 'failed') {
        const { effectiveCode, plainCause } = _resolveRow(row.error_code, row.error_message, row.platform_key);
        // Include platform / account identifiers in the message when available
        // so "Something went wrong" entries are more actionable (H-8).
        if (plainCause && plainCause.includes('Something went wrong') && (label || row.account_name)) {
          const who = label ? `${label}${accountClause}` : row.account_name;
          sentence = `${who}: ${plainCause}`;
        } else {
          sentence = plainCause;
        }
        let detail = null;
        if (row.error_detail) {
          try { detail = JSON.parse(row.error_detail); } catch (_) {}
        }
        tech = {
          code: effectiveCode,
          runId: row.id,
          raw: row.error_message || null,
          startedAt: row.started_at || null,
          finishedAt: row.finished_at || null,
          detail,
        };
      } else {
        // running or unknown
        if (isBulkOrchestrator) {
          const typeWord = runType === 'scheduled' ? 'Scheduled refresh' : 'Bulk refresh';
          sentence = `${typeWord} in progress${accountClause}`;
        } else {
          sentence = `${label || 'Unknown'} ${runType} in progress`;
        }
      }

      entries.push({
        id: row.id,
        kind: 'scrape',
        at,
        accountId: row.account_id || null,
        accountName: row.account_name || null,
        platformKey: row.platform_key || null,
        platformLabel: label,
        runType: row.run_type || null,
        status: row.status,
        sentence,
        acknowledgedAt: row.acknowledged_at || null,
        tech,
      });
    }
  }

  // --- stream_imports ---
  const includeImports = filter === 'all' || filter === 'imports';
  if (includeImports) {
    const impClauses = [];
    const impParams = [];
    if (accountId) {
      impClauses.push('si.account_id = ?');
      impParams.push(accountId);
    }
    const where = impClauses.length ? `WHERE ${impClauses.join(' AND ')}` : '';
    const impRows = db.prepare(`
      SELECT si.id, si.account_id, si.service, si.row_count, si.source_origin,
             si.created_at,
             a.name AS account_name
      FROM stream_imports si
      LEFT JOIN accounts a ON a.id = si.account_id
      ${where}
      ORDER BY si.created_at DESC
      LIMIT ?
    `).all(...impParams, limit);

    for (const row of impRows) {
      entries.push({
        id: row.id,
        kind: 'import',
        at: row.created_at,
        accountId: row.account_id || null,
        accountName: row.account_name || null,
        platformKey: row.service || null,
        platformLabel: platformDisplayName(row.service) || null,
        runType: null,
        status: 'success',
        sentence: _importSentence(row),
        acknowledgedAt: null,
        tech: null,
      });
    }
  }

  // --- health_events ---
  const includeEvents = filter === 'all' || filter === 'failures' || filter === 'system';
  if (includeEvents) {
    let evtClauses = [];
    const evtParams = [];
    if (accountId) {
      evtClauses.push('(he.account_id IS NULL OR he.account_id = ?)');
      evtParams.push(accountId);
    }
    const where = evtClauses.length ? `WHERE ${evtClauses.join(' AND ')}` : '';
    const evtRows = db.prepare(`
      SELECT he.id, he.occurred_at, he.source, he.error_code, he.account_id,
             he.platform_key, he.message, he.detail_json, he.acknowledged_at,
             a.name AS account_name
      FROM health_events he
      LEFT JOIN accounts a ON a.id = he.account_id
      ${where}
      ORDER BY he.occurred_at DESC
      LIMIT ?
    `).all(...evtParams, limit);

    for (const row of evtRows) {
      const { effectiveCode, plainCause } = _resolveRow(row.error_code, null, row.platform_key);
      const sentence = row.message || plainCause;
      let detail = null;
      if (row.detail_json) {
        try { detail = JSON.parse(row.detail_json); } catch (_) {}
      }
      entries.push({
        id: row.id,
        kind: 'system',
        at: row.occurred_at,
        accountId: row.account_id || null,
        accountName: row.account_name || null,
        platformKey: row.platform_key || null,
        platformLabel: platformDisplayName(row.platform_key),
        runType: null,
        status: null,
        sentence,
        acknowledgedAt: row.acknowledged_at || null,
        tech: {
          code: effectiveCode,
          eventId: row.id,
          raw: row.message || null,
          startedAt: row.occurred_at,
          finishedAt: null,
          detail,
        },
      });
    }
  }

  // Sort unified list newest-first, then apply limit.
  entries.sort((a, b) => {
    if (a.at > b.at) return -1;
    if (a.at < b.at) return 1;
    return 0;
  });

  return entries.slice(0, limit);
}

// ── COUNTS ────────────────────────────────────────────────────────────────────
//
// failed24h:
//   Exact parity with loadActivity's failedLast24h:
//   SELECT COUNT(*) FROM scrape_runs WHERE started_at >= cutoff
//     AND status = 'failed' AND acknowledged_at IS NULL
//   (same cutoff: Date.now() - 24h; same ack exclusion)
//
// imports7d:  stream_imports created_at >= 7d ago (account-scoped when accountId)
// system7d:   health_events occurred_at >= 7d ago (always includes NULL-account)

function _buildCounts(db, accountId, attentionGroups) {
  const cutoff7d  = _iso7dAgo();

  // failed24h — delegates to countFailedLast24h for parity with the pill.
  // SCOPE-1: pass accountId so the scard agrees with what the pill shows for
  // this artist (both are now artist-scoped when an accountId is in scope).
  const failed24h = countFailedLast24h(db, accountId);

  // imports7d
  const impClauses = ['created_at >= ?'];
  const impParams = [cutoff7d];
  if (accountId) {
    impClauses.push('account_id = ?');
    impParams.push(accountId);
  }
  const i7Row = db.prepare(
    `SELECT COUNT(*) AS n FROM stream_imports WHERE ${impClauses.join(' AND ')}`
  ).get(...impParams);
  const imports7d = i7Row ? (i7Row.n || 0) : 0;

  // system7d
  let evtClauses = ['occurred_at >= ?'];
  const evtParams = [cutoff7d];
  if (accountId) {
    evtClauses.push('(account_id IS NULL OR account_id = ?)');
    evtParams.push(accountId);
  }
  const s7Row = db.prepare(
    `SELECT COUNT(*) AS n FROM health_events WHERE ${evtClauses.join(' AND ')}`
  ).get(...evtParams);
  const system7d = s7Row ? (s7Row.n || 0) : 0;

  return {
    attention: attentionGroups.length,
    failed24h,
    imports7d,
    system7d,
  };
}

// ── LAST COLLECTION ───────────────────────────────────────────────────────────
//
// Max of:
//   scrape_runs success finished_at  → via = 'scraper'
//   stream_imports created_at        → via = 'import' | 'capture' | 'api'
//       based on source_origin: 'passive' → 'capture', 'api' → 'api', else 'import'
// Returns { at, platformKey, via } or null.

function _buildLastCollection(db, accountId) {
  const runClauses = ["status = 'success'", 'finished_at IS NOT NULL'];
  const runParams = [];
  if (accountId) {
    runClauses.push('account_id = ?');
    runParams.push(accountId);
  }
  const latestRun = db.prepare(`
    SELECT finished_at, platform_key FROM scrape_runs
    WHERE ${runClauses.join(' AND ')}
    ORDER BY finished_at DESC LIMIT 1
  `).get(...runParams);

  const impClauses = ['created_at IS NOT NULL'];
  const impParams = [];
  if (accountId) {
    impClauses.push('account_id = ?');
    impParams.push(accountId);
  }
  const latestImp = db.prepare(`
    SELECT created_at, service, source_origin FROM stream_imports
    WHERE ${impClauses.join(' AND ')}
    ORDER BY created_at DESC LIMIT 1
  `).get(...impParams);

  let candidate = null;
  if (latestRun) {
    candidate = { at: latestRun.finished_at, platformKey: latestRun.platform_key || null, via: 'scraper' };
  }
  if (latestImp) {
    const impVia = latestImp.source_origin === 'passive' ? 'capture'
      : latestImp.source_origin === 'api' ? 'api'
      : 'import';
    const impCandidate = { at: latestImp.created_at, platformKey: latestImp.service || null, via: impVia };
    if (!candidate || impCandidate.at > candidate.at) {
      candidate = impCandidate;
    }
  }
  return candidate;
}

// ── EMPTY SKELETON ────────────────────────────────────────────────────────────

const EMPTY_VM = Object.freeze({
  attention: [],
  workspaceBand: [],
  timeline: [],
  counts: { attention: 0, failed24h: 0, imports7d: 0, system7d: 0 },
  sessions: null,
  connections: null,
  lastCollection: null,
});

// ── MAIN EXPORT ───────────────────────────────────────────────────────────────

/**
 * Build the Health screen view model.
 *
 * @param {{ accountId?: string|null, filter?: string, limit?: number }} opts
 * @param {{ sessions?: object|null, connections?: object|null }} live
 *   Injected by the IPC handler; not read from DB here.
 * @returns {object}  Full data contract per HEALTH-SCREEN-DESIGN.md
 */
function buildHealthVM(opts = {}, live = {}) {
  const db = tryDb();
  if (!db) {
    return {
      ...EMPTY_VM,
      sessions: live.sessions || null,
      connections: live.connections || null,
    };
  }

  const accountId = (typeof opts.accountId === 'string' && opts.accountId) ? opts.accountId : null;
  const filter    = ['all', 'failures', 'imports', 'system'].includes(opts.filter) ? opts.filter : 'all';
  const limit     = Math.min(500, Math.max(1, Number(opts.limit) || 100));

  const attention      = _buildAttention(db, accountId);
  const workspaceBand  = accountId ? _buildWorkspaceBand(db, accountId) : [];

  // H-9: synthesize attention items from live.sessions so platforms that need
  // a re-login appear in the Needs-attention hero card immediately — without
  // requiring the user to first trigger a separate health-check run. The Sessions
  // card already surfaces this data via the scard; the hero must agree with it.
  // We add a synthetic group for each failing session platform that isn't already
  // covered by a scrape_runs failure group (to avoid duplicates).
  if (live.sessions && Array.isArray(live.sessions.platforms)) {
    const existingPlatformKeys = new Set(attention.map((g) => g.platformKey || ''));
    for (const sp of live.sessions.platforms) {
      if (sp.ok) continue; // session healthy — no attention item needed
      const pKey = sp.platform || '';
      // Don't duplicate if scrape_runs already has a failure group for this platform.
      if (existingPlatformKeys.has(pKey)) continue;
      const label = platformDisplayName(pKey);
      attention.push({
        key: `session:${pKey}:E_AUTH_REQUIRED`,
        source: 'session',
        platformKey: pKey || null,
        platformLabel: label,
        accountId: null,
        accountName: null,
        code: 'E_AUTH_REQUIRED',
        plainCause: `${label || 'Platform'} session expired — re-login required`,
        suggestedAction: 'Click Re-login to reconnect the session from the app.',
        fix: 'relogin',
        transient: false,
        count: 1,
        lastAt: live.sessions.checkedAt || null,
        firstAt: live.sessions.checkedAt || null,
        runIds: [],
        eventIds: [],
        tech: [],
        // HARD-042: session groups are re-synthesized from live.sessions on every
        // load and carry no run/event IDs to ack, so a dismiss (×) could never
        // stick — the row would reappear instantly. Mark them non-dismissable so
        // the renderer hides the × and steers the user to the Re-login fix instead.
        dismissable: false,
      });
    }
  }

  const timeline       = _buildTimeline(db, accountId, filter, limit);
  const counts         = _buildCounts(db, accountId, attention);
  const lastCollection = _buildLastCollection(db, accountId);

  return {
    attention,
    workspaceBand,
    timeline,
    counts,
    sessions:       live.sessions    || null,
    connections:    live.connections || null,
    lastCollection,
  };
}

module.exports = { buildHealthVM, countFailedLast24h };
