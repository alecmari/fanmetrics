'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — coverage: import payload source, series payload keys, copied-history detection (compares STORED readings on purpose); the per-account stats read goes through the seam (FU-IMPORT: rounded imports) (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

// Account history read model — what each of an artist's accounts holds on this
// Mac (DESIGN-1.6 §5.10 "Accounts & history sheet"; unit 1.5, optimize-16 w1e
// 2026-09-25). READ-ONLY: it writes nothing and computes no new figure — it
// counts rows this database already holds and states where they came from.
//
// It answers, per account:
//   · the persona it sits under (as text; "Move to…" is the sheet's own verb);
//   · History on this Mac: first → last reading day, and when part of that
//     history arrived by import rather than capture, the last imported day and
//     where it came from ("team spreadsheet", "spreadsheet & CSV imports");
//   · Readings (daily_snapshots rows) and Posts (posts rows; music services
//     count TRACKS, never "posts");
//   · Collected by, from the collection read model's own lane and method
//     (presentation/collection/collector-status.js) — never guessed here;
//   · flags: a copied history (G-FB) and an unverified channel identity.
//
// and, for the artist, the honest header line: "history from Jan 1, 2024
// (imported) · on this Mac since Apr 19, 2026" — the first reading of any kind,
// whether that first reading was imported, and the first reading this Mac
// captured itself.
//
// COPIED HISTORY (G-FB). An account's readings that predate the day it was
// added to the app were back-filled. When, before that day, its follower
// counts equal a SIBLING account's (same base platform, added no later) on at
// least COPY_MIN_SAME dates and at least COPY_MIN_SHARE of the shared dates,
// the history "looks copied": Elias Thorne's facebook_2 (added Apr 21, 2026)
// matches facebook · eliasthornemusic exactly on 27 of 53 dates. The flag names
// the span a chart may hide — first reading → the day before it was added —
// and whether the owner has hidden it (chart_hidden_spans, migration 059).
// Hiding is display-only; nothing here or there deletes a reading.
//
// House conventions: tryDb() → null on a missing DB, synchronous parameterized
// SQL, a missing table reads as "not recorded" (null), never 0.

const { tryDb } = require('../db/helpers/db-safe');
// FU-IMPORT F3: how many imported readings were only a K/M figure (≈), counted
// through the corrections seam (a corrected cell is a typed exact value, never ≈).
const { snapshotsFrom } = require('./_effective-snapshots');
const { IMPORT_PROVENANCE } = require('../import/history/preview');

const IMPORT_SOURCES = Object.freeze({
  backfill: 'team spreadsheet',
  'workbook-backfill': 'team spreadsheet',
  imported: 'spreadsheet & CSV imports',
});
// Streaming services whose `posts` rows are tracks, not posts.
const TRACK_BASES = new Set(['spotify', 'youtubemusic', 'soundcloud', 'apple', 'applemusic', 'amazon', 'pandora']);
// Streaming services that count for the whole artist and have no account row.
const WHOLE_ARTIST_BASES = new Set(['apple', 'applemusic', 'amazon', 'pandora', 'deezer', 'tidal']);
const COPY_MIN_SAME = 10;
const COPY_MIN_SHARE = 0.25;
const DAY_MS = 86400000;
const CT = 'America/Chicago';
const _ctFmt = new Intl.DateTimeFormat('en-CA', { timeZone: CT, year: 'numeric', month: '2-digit', day: '2-digit' });

const EMPTY = Object.freeze({ ok: false, accountId: null, name: null, generatedAt: null, history: null, accounts: [], wholeArtist: [], personas: [], hiddenSpans: [], flags: [] });

const BASE_ALIAS = Object.freeze({ applemusic: 'apple' });
function _base(pk) {
  const b = String(pk || '').toLowerCase().replace(/_\d+$/, '');
  return BASE_ALIAS[b] || b;
}

function _ctDay(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  if (/T00:00(:00(\.0+)?)?Z$/.test(s)) return s.slice(0, 10);
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? _ctFmt.format(new Date(ms)) : null;
}

function _addDays(day, n) {
  const t = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t + n * DAY_MS).toISOString().slice(0, 10);
}

function _has(db, table) {
  try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table); } catch (_) { return false; }
}

function _json(s, fallback) {
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : fallback; } catch (_) { return fallback; }
}

const IMPORT_SQL_LIST = Object.keys(IMPORT_SOURCES).map((s) => `'${s}'`).join(', ');

function _snapshotStats(db, accountId) {
  const rows = db.prepare(`
    SELECT platform_key,
           MIN(snapshot_date) AS first_day,
           MAX(snapshot_date) AS last_day,
           COUNT(*) AS readings,
           SUM(CASE WHEN json_valid(payload_json) AND json_extract(payload_json, '$.source') IN (${IMPORT_SQL_LIST}) THEN 1 ELSE 0 END) AS imported,
           MAX(CASE WHEN json_valid(payload_json) AND json_extract(payload_json, '$.source') IN (${IMPORT_SQL_LIST}) THEN snapshot_date END) AS imported_through,
           MIN(CASE WHEN json_valid(payload_json) AND json_extract(payload_json, '$.source') IN (${IMPORT_SQL_LIST}) THEN snapshot_date END) AS imported_from,
           MIN(CASE WHEN NOT (json_valid(payload_json) AND COALESCE(json_extract(payload_json, '$.source'), '') IN (${IMPORT_SQL_LIST})) THEN scraped_at END) AS first_live_at,
           SUM(CASE WHEN ${IMPORT_PROVENANCE.approxSeamSql(db, 'daily_snapshots')} IS NOT NULL THEN 1 ELSE 0 END) AS imported_rounded
      FROM ${snapshotsFrom(db)}
     WHERE account_id = ?
     GROUP BY platform_key`).all(accountId);
  const sources = db.prepare(`
    SELECT platform_key, json_extract(payload_json, '$.source') AS src, COUNT(*) AS n
      FROM daily_snapshots
     WHERE account_id = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.source') IN (${IMPORT_SQL_LIST})
     GROUP BY platform_key, src`).all(accountId);
  const byKey = new Map();
  for (const r of rows) {
    byKey.set(r.platform_key, {
      firstDay: r.first_day || null,
      lastDay: r.last_day || null,
      readings: Number(r.readings) || 0,
      imported: Number(r.imported) || 0,
      importedRounded: Number(r.imported_rounded) || 0,
      importedFrom: r.imported_from || null,
      importedThrough: r.imported_through || null,
      firstLiveDay: _ctDay(r.first_live_at),
      importWords: [],
    });
  }
  for (const s of sources) {
    const e = byKey.get(s.platform_key);
    const w = IMPORT_SOURCES[s.src];
    if (e && w && !e.importWords.includes(w)) e.importWords.push(w);
  }
  return byKey;
}

// Which measures a whole-artist series actually carries (non-null payload
// keys), so two rows for one service — e.g. Elias's 'apple' (captured streams)
// and 'applemusic' (imported monthly listeners) — say what each one counts
// instead of both reading "Apple Music" (fix round 2026-09-25 w1e).
const META_KEYS = new Set(['source', 'window_label', 'windowLabel', 'captured_at', 'capturedAt', 'note']);

function _seriesMetrics(db, accountId, platformKey) {
  try {
    const rows = db.prepare(`
      SELECT j.key AS k, COUNT(*) AS n
        FROM daily_snapshots d, json_each(d.payload_json) j
       WHERE d.account_id = ? AND d.platform_key = ? AND json_valid(d.payload_json)
         AND j.type NOT IN ('null', 'object', 'array')
       GROUP BY j.key
       ORDER BY n DESC, j.key`).all(accountId, platformKey);
    return rows.map((r) => r.k).filter((k) => typeof k === 'string' && !META_KEYS.has(k)).slice(0, 6);
  } catch (_) {
    return [];
  }
}

function _postCounts(db, accountId) {
  const out = new Map();
  if (!_has(db, 'posts')) return null;
  for (const r of db.prepare('SELECT platform_key, COUNT(*) AS n FROM posts WHERE account_id = ? GROUP BY platform_key').all(accountId)) {
    out.set(r.platform_key, Number(r.n) || 0);
  }
  return out;
}

/**
 * detectCopiedHistory(db, accountId, platforms) → Map(platformKey → flag).
 * `platforms` = [{ platformKey, addedOn }]. See the header for the rule.
 */
function detectCopiedHistory(db, accountId, platforms) {
  const out = new Map();
  const list = Array.isArray(platforms) ? platforms : [];
  const stmt = db.prepare(`
    SELECT COUNT(*) AS shared,
           SUM(CASE WHEN a.followers = b.followers THEN 1 ELSE 0 END) AS same,
           MIN(a.snapshot_date) AS first_shared
      FROM daily_snapshots a
      JOIN daily_snapshots b
        ON b.account_id = a.account_id AND b.snapshot_date = a.snapshot_date AND b.platform_key = ?
     WHERE a.account_id = ? AND a.platform_key = ? AND a.snapshot_date < ?
       AND a.followers IS NOT NULL AND b.followers IS NOT NULL`);
  const spanStmt = db.prepare(
    'SELECT MIN(snapshot_date) AS first_day, MAX(snapshot_date) AS last_day, COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = ? AND snapshot_date < ?',
  );
  for (const p of list) {
    if (!p.addedOn) continue;
    const pre = spanStmt.get(accountId, p.platformKey, p.addedOn);
    if (!pre || !pre.n) continue;
    let best = null;
    for (const s of list) {
      if (s.platformKey === p.platformKey || _base(s.platformKey) !== _base(p.platformKey)) continue;
      // The copy is the account added LATER: a sibling added after this one
      // cannot be the source this one's history was copied from.
      if (!s.addedOn || s.addedOn > p.addedOn) continue;
      const r = stmt.get(s.platformKey, accountId, p.platformKey, p.addedOn);
      const shared = Number(r && r.shared) || 0;
      const same = Number(r && r.same) || 0;
      if (same >= COPY_MIN_SAME && shared > 0 && same / shared >= COPY_MIN_SHARE) {
        if (!best || same > best.sameDates) {
          best = { matchesPlatformKey: s.platformKey, matchesHandle: s.handle || null, sameDates: same, sharedDates: shared };
        }
      }
    }
    if (best) {
      out.set(p.platformKey, {
        code: 'copied_history',
        platformKey: p.platformKey,
        addedOn: p.addedOn,
        ...best,
        span: { fromDay: pre.first_day, toDay: _addDays(p.addedOn, -1) },
      });
    }
  }
  return out;
}

function _hiddenSpans(db, accountId) {
  if (!_has(db, 'chart_hidden_spans')) return [];
  return db.prepare(`
    SELECT id, platform_key, from_day, to_day, reason, detail_json, created_at
      FROM chart_hidden_spans
     WHERE account_id = ? AND shown_at IS NULL
     ORDER BY platform_key, from_day`).all(accountId).map((r) => ({
    id: r.id,
    platformKey: r.platform_key,
    fromDay: r.from_day,
    toDay: r.to_day,
    reason: r.reason,
    detail: _json(r.detail_json, {}),
    hiddenAt: r.created_at,
  }));
}

function _collectors(db, accountId, now) {
  try {
    const cs = require('./presentation/collection/collector-status.js');
    const r = cs.loadCollectorStatus({ db, accountId, now: now || undefined });
    const artist = (r && Array.isArray(r.artists) ? r.artists : []).find((a) => a.accountId === accountId);
    return artist ? artist.connections : [];
  } catch (_) {
    return null; // couldn't read: "Collected by" prints as not recorded, never guessed
  }
}

const METHOD_WORDS = Object.freeze({
  browser: 'Automatic (sign-in)',
  api: 'Automatic (official)',
  public: 'Automatic (public page)',
});

function _collectedBy(platformKey, connections, st = null) {
  // Every reading arrived by import: say so, whatever collects the service now.
  if (st && st.readings > 0 && st.imported === st.readings) return { lane: 'import', method: 'spreadsheet', words: 'Imported' };
  if (connections === null) return { lane: null, method: null, words: null };
  const base = _base(platformKey);
  const team = connections.find((c) => c.lane === 'team' && _base(c.platformKey || c.service) === base && c.method === 'for_artists');
  if (team) return { lane: 'team', method: 'for_artists', words: 'Team captures' };
  const auto = connections.find((c) => c.lane === 'auto' && c.platformKey === platformKey);
  if (auto && METHOD_WORDS[auto.method]) return { lane: 'auto', method: auto.method, words: METHOD_WORDS[auto.method] };
  return { lane: null, method: null, words: null };
}

function _identityFlags(connections) {
  const out = new Map();
  for (const c of Array.isArray(connections) ? connections : []) {
    for (const f of Array.isArray(c.standingFacts) ? c.standingFacts : []) {
      if (f && f.code === 'identity_unverified') {
        out.set(f.platformKey, { code: 'identity_unverified', platformKey: f.platformKey, since: f.since, line: f.line });
      }
    }
  }
  return out;
}

/**
 * loadAccountHistory(accountId, { db?, now? })
 * → { ok, accountId, name, generatedAt, history, personas[], accounts[], wholeArtist[], hiddenSpans[], flags[] }
 */
function loadAccountHistory(accountId, opts = {}) {
  const db = opts.db || tryDb();
  if (!db || !accountId) return { ...EMPTY, accountId: accountId || null };
  const account = db.prepare('SELECT id, name FROM accounts WHERE id = ?').get(accountId);
  if (!account) return { ...EMPTY, accountId, error: 'not_found' };

  const personas = _has(db, 'personas')
    ? db.prepare('SELECT id, name, is_primary FROM personas WHERE account_id = ? ORDER BY is_primary DESC, name').all(accountId)
      .map((p) => ({ id: p.id, name: p.name, isPrimary: p.is_primary === 1 }))
    : [];
  const personaById = new Map(personas.map((p) => [p.id, p]));
  const platformRows = db.prepare(`
    SELECT platform_key, base_platform, enabled, username, page_id, external_id, profile_url, created_at, persona_id
      FROM account_platforms WHERE account_id = ? ORDER BY platform_key`).all(accountId);
  const stats = _has(db, 'daily_snapshots') ? _snapshotStats(db, accountId) : new Map();
  const posts = _postCounts(db, accountId);
  // `collectors: false` skips the collection read (the hidden-span check only
  // needs the copied-history flags); Collected by then reads as not recorded.
  const connections = opts.collectors === false ? null : _collectors(db, accountId, opts.now || null);
  const identity = _identityFlags(connections);
  const platforms = platformRows.map((r) => ({
    platformKey: r.platform_key,
    handle: r.username || r.page_id || r.external_id || null,
    addedOn: _ctDay(r.created_at),
  }));
  const copied = _has(db, 'daily_snapshots') ? detectCopiedHistory(db, accountId, platforms) : new Map();
  const hiddenSpans = _hiddenSpans(db, accountId);

  const accounts = platformRows.map((r) => {
    const st = stats.get(r.platform_key) || null;
    const base = r.base_platform || _base(r.platform_key);
    const persona = r.persona_id ? personaById.get(r.persona_id) || null : null;
    const flags = [];
    const cp = copied.get(r.platform_key);
    if (cp) {
      const hidden = hiddenSpans.find((h) => h.platformKey === r.platform_key && h.fromDay === cp.span.fromDay && h.toDay === cp.span.toDay) || null;
      const sib = platformRows.find((x) => x.platform_key === cp.matchesPlatformKey);
      flags.push({ ...cp, matchesHandle: sib ? (sib.username || sib.page_id || null) : cp.matchesHandle, hiddenSpanId: hidden ? hidden.id : null });
    }
    const idf = identity.get(r.platform_key);
    if (idf) flags.push(idf);
    const postN = posts ? (posts.get(r.platform_key) || 0) : null;
    return {
      platformKey: r.platform_key,
      basePlatform: base,
      handle: r.username || r.page_id || r.external_id || null,
      profileUrl: r.profile_url || null,
      enabled: r.enabled !== 0,
      addedOn: _ctDay(r.created_at),
      personaId: r.persona_id || null,
      personaName: persona ? persona.name : null,
      personaPrimary: persona ? persona.isPrimary : false,
      history: st ? {
        firstDay: st.firstDay,
        lastDay: st.lastDay,
        importedFrom: st.importedFrom,
        importedThrough: st.importedThrough,
        importWords: st.importWords,
        firstLiveDay: st.firstLiveDay,
      } : null,
      readings: st ? st.readings : 0,
      importedReadings: st ? st.imported : 0,
      // F3: imported readings holding a K/M (≈) figure; the sheet marks them ≈.
      importedRoundedReadings: st ? st.importedRounded : 0,
      posts: postN,
      postsNoun: TRACK_BASES.has(base) ? 'tracks' : 'posts',
      collectedBy: _collectedBy(r.platform_key, connections, st),
      flags,
    };
  });

  const known = new Set(platformRows.map((r) => r.platform_key));
  const wholeArtist = [];
  for (const [pk, st] of stats) {
    if (known.has(pk)) continue;
    const base = _base(pk);
    wholeArtist.push({
      platformKey: pk,
      basePlatform: base,
      streaming: WHOLE_ARTIST_BASES.has(base),
      history: { firstDay: st.firstDay, lastDay: st.lastDay, importedFrom: st.importedFrom, importedThrough: st.importedThrough, importWords: st.importWords, firstLiveDay: st.firstLiveDay },
      readings: st.readings,
      importedReadings: st.imported,
      importedRoundedReadings: st.importedRounded,
      metrics: _seriesMetrics(db, accountId, pk),
      collectedBy: _collectedBy(pk, connections, st),
    });
  }
  wholeArtist.sort((a, b) => a.platformKey.localeCompare(b.platformKey));

  // The artist-level header line.
  let firstDay = null; let firstImported = false; let firstLive = null; let lastDay = null;
  for (const st of stats.values()) {
    if (st.firstDay && (!firstDay || st.firstDay < firstDay)) {
      firstDay = st.firstDay;
      firstImported = !!(st.importedFrom && st.importedFrom === st.firstDay);
    } else if (st.firstDay && st.firstDay === firstDay && st.importedFrom === st.firstDay) {
      firstImported = true;
    }
    if (st.firstLiveDay && (!firstLive || st.firstLiveDay < firstLive)) firstLive = st.firstLiveDay;
    if (st.lastDay && (!lastDay || st.lastDay > lastDay)) lastDay = st.lastDay;
  }
  const flags = [];
  for (const a of accounts) for (const f of a.flags) flags.push(f);

  return {
    ok: true,
    accountId,
    name: account.name,
    generatedAt: new Date().toISOString(),
    history: firstDay ? { firstDay, firstImported, firstLiveDay: firstLive, lastDay } : null,
    personas,
    accounts,
    wholeArtist,
    hiddenSpans,
    flags,
    collectorsRead: connections !== null,
  };
}

/** loadHiddenSpans(accountId, { db? }) → { ok, spans[] } — the live G-FB hides only. */
function loadHiddenSpans(accountId, opts = {}) {
  const db = opts.db || tryDb();
  if (!db || !accountId) return { ok: false, spans: [] };
  return { ok: true, spans: _hiddenSpans(db, accountId) };
}

module.exports = {
  loadAccountHistory,
  loadHiddenSpans,
  detectCopiedHistory,
  IMPORT_SOURCES,
  COPY_MIN_SAME,
  COPY_MIN_SHARE,
};
