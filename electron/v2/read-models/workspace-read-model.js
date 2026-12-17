'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — MAX(snapshot_date) subquery; memo fingerprint (count + newest scraped_at) (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

const { snapshotsFrom, correctedCol, isCorrected } = require('./_effective-snapshots'); // 1.6 B5 corrections seam

const { tryDb } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { reachReading } = require('./reach');
const { resolveLocalRole } = require('./_org-role');
// FU-IMPORT F2/F3 (rev 1): a row the history import wrote is not a capture — it
// never moves lastScrapedAt — and a metric the file only knew as a K/M figure is
// marked ≈ (approxSeamSql, read on the same alias as snapshotsFrom, so a corrected
// cell is never ≈).
const { IMPORT_PROVENANCE } = require('../import/history/preview');


function _settingsCtx(injected) {
  if (injected) return injected;
  try {
    const raw = require('../../store').loadSettings();
    const orgMode = raw.organizationMode === true;
    // workspaceName: surface a non-empty string that isn't "fanmetrics"
    // (case-insensitive). Empty string or default-looking name → null so the
    // renderer falls back to its own "Workspace" label.
    const rawName = typeof raw.workspaceName === 'string' ? raw.workspaceName.trim() : '';
    const workspaceName = (rawName && rawName.toLowerCase() !== 'fanmetrics') ? rawName : null;
    // workspaceTimezone: surface IANA string if present and non-empty; else null
    // (renderer uses host local time).
    const workspaceTimezone = (typeof raw.workspaceTimezone === 'string' && raw.workspaceTimezone.trim())
      ? raw.workspaceTimezone.trim()
      : null;
    return {
      user: { name: raw.userName || raw.name || 'You', role: orgMode ? 'Org Admin' : 'Admin' },
      orgMode,
      aiEnabled: raw.aiEnabled === true,
      workspaceName,
      workspaceTimezone,
    };
  } catch (_) {
    return { user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false, workspaceName: null, workspaceTimezone: null };
  }
}

// loadWorkspace({ settings? })
// settings: pre-built { user, orgMode, aiEnabled } for testing without hitting JSON stores.
//
// D1 (S8-ADMIN-DECISIONS.md): every return branch carries a machine-readable
// `role: resolveLocalRole(db)`. This is the SAME advisory local-role signal
// documented in _org-role.js's header — UI-gating only. The server-side
// enforcement boundary remains _requireAdminOrForbidden at the IPC handler
// layer (electron/team/ipc-handlers.js); this field must never be treated as
// a security check by itself. resolveLocalRole(null) already returns 'admin'
// (the single-user rule's defensive branch), so the no-DB branch below calls
// it explicitly rather than hardcoding a literal — one source of truth.
function loadWorkspace(opts) {
  const { settings } = opts || {};
  const s = _settingsCtx(settings);
  const db = tryDb();

  const withRoster = _wantsRoster(opts);
  if (!db) {
    const empty = { artists: [], activeArtistId: null, user: s.user, orgMode: s.orgMode, aiEnabled: s.aiEnabled, name: s.workspaceName ?? null, timezone: s.workspaceTimezone ?? null, role: resolveLocalRole(db), generatedAt: nowIso() };
    if (withRoster) empty.roster = _emptyRoster('no_db', empty.generatedAt);
    return empty;
  }

  const role = resolveLocalRole(db);

  const accountRows = db.prepare(
    'SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY name'
  ).all();

  if (accountRows.length === 0) {
    const empty = { artists: [], activeArtistId: null, user: s.user, orgMode: s.orgMode, aiEnabled: s.aiEnabled, name: s.workspaceName ?? null, timezone: s.workspaceTimezone ?? null, role, generatedAt: nowIso() };
    if (withRoster) empty.roster = _emptyRoster('no_artists', empty.generatedAt);
    return empty;
  }

  // Enabled platform keys per account
  const platformRows = db.prepare(
    'SELECT account_id, platform_key FROM account_platforms WHERE enabled = 1'
  ).all();
  const platformsByAccount = {};
  for (const r of platformRows) {
    if (!platformsByAccount[r.account_id]) platformsByAccount[r.account_id] = [];
    platformsByAccount[r.account_id].push(r.platform_key);
  }

  // Latest daily_snapshot per (account, platform_key) — follower + scraped_at
  const snapRows = db.prepare(`
    SELECT s.account_id, s.platform_key, s.base_platform, s.snapshot_date,
           s.followers, s.monthly_listeners, s.listeners, s.scraped_at,
           ${correctedCol(db, 's')} AS corrected_metrics,
           ${IMPORT_PROVENANCE.approxSeamSql(db, 's')} AS approx_metrics,
           ${IMPORT_PROVENANCE.importedSql('s')} AS imported
    FROM ${snapshotsFrom(db, 's')}
    JOIN (
      SELECT account_id, platform_key, MAX(snapshot_date) AS d
      FROM daily_snapshots GROUP BY account_id, platform_key
    ) m ON m.account_id = s.account_id
       AND m.platform_key = s.platform_key
       AND m.d = s.snapshot_date
  `).all();
  const snapsByAccount = {};
  for (const r of snapRows) {
    if (!snapsByAccount[r.account_id]) snapsByAccount[r.account_id] = [];
    snapsByAccount[r.account_id].push(r);
  }

  // Post counts per account
  const postCountRows = db.prepare(
    'SELECT account_id, COUNT(*) AS n FROM posts WHERE deleted_at IS NULL GROUP BY account_id'
  ).all();
  const postCountByAccount = {};
  for (const r of postCountRows) postCountByAccount[r.account_id] = r.n;

  const artists = accountRows.map(account => {
    const enabledPlatforms = platformsByAccount[account.id] || [];
    const snaps = snapsByAccount[account.id] || [];
    // optimize-16 w0-3 (2026-09-25), owner decision 10: NO cross-platform
    // "reach" sum. The old totalReach added Instagram followers to TikTok
    // followers to Spotify monthly listeners (Elias Thorne: 1,392,377 — a number
    // that measures nothing). Each account's latest reading is listed on its
    // own, with its named measure and capture date; nothing is totalled.
    const audience = [];
    let lastScrapedAt = null;
    for (const r of snaps) {
      const reading = reachReading(r.base_platform, r.followers, r.monthly_listeners, r.listeners);
      if (reading) {
        const col = reading.measure === 'monthly_listeners' ? 'monthly_listeners' : reading.measure === 'listeners' ? 'listeners' : 'followers';
        const approx = !!r.imported && typeof r.approx_metrics === 'string' && r.approx_metrics.split(',').includes(col);
        audience.push({
          platformKey: r.platform_key,
          basePlatform: r.base_platform || null,
          measure: reading.measure,
          value: reading.value,
          date: r.snapshot_date || null,
          ...(isCorrected(r, col) ? { corrected: true } : {}),
          ...(r.imported ? { imported: true } : {}),
          ...(approx ? { approx: true } : {}),
        });
      }
      if (!r.imported && r.scraped_at && (!lastScrapedAt || r.scraped_at > lastScrapedAt)) {
        lastScrapedAt = r.scraped_at;
      }
    }
    audience.sort((x, y) => (x.platformKey < y.platformKey ? -1 : x.platformKey > y.platformKey ? 1 : 0));
    return {
      id: account.id,
      name: account.name,
      enabledPlatforms,
      platformCount: enabledPlatforms.length,
      audience,
      hasAudienceData: audience.length > 0,
      postCount: postCountByAccount[account.id] || 0,
      lastScrapedAt,
    };
  });

  // Order without a summed reach: artists with any captured data first, then
  // by captured post count, then by name (deterministic).
  artists.sort((a, b) => {
    const da = (a.hasAudienceData || a.postCount > 0) ? 1 : 0;
    const dbb = (b.hasAudienceData || b.postCount > 0) ? 1 : 0;
    if (dbb !== da) return dbb - da;
    if (b.postCount !== a.postCount) return b.postCount - a.postCount;
    return a.name.localeCompare(b.name);
  });

  const generatedAt = nowIso();
  const out = {
    artists,
    activeArtistId: artists[0]?.id ?? null,
    user: s.user,
    orgMode: s.orgMode,
    aiEnabled: s.aiEnabled,
    name: s.workspaceName ?? null,
    timezone: s.workspaceTimezone ?? null,
    role,
    generatedAt,
  };
  // 2026-09-25 optimize-16 w2b1 (u210): the Roster block rides the existing
  // workspace channel (no new IPC). It is built only when asked for (see
  // _wantsRoster), and memoised on a data fingerprint, so repeat loads between
  // captures cost two small reads.
  if (withRoster) out.roster = rosterFor(db, { now: (opts && opts.now) || generatedAt });
  return out;
}

// Who pays for the Roster block (fix round, 2026-09-25 optimize-16 w2b1):
//   { roster: true }   → built (the Roster screen asks for it);
//   { roster: false }  → skipped;
//   anything else      → skipped, including no argument at all: the menu
//                        bar's loadWorkspace({ settings }), tests, boot and
//                        every other plain workspace.load. The IPC handler
//                        forwards only the renderer's `{ roster: true }`
//                        (2026-09-27 optimize-16 W2 integration).
function _wantsRoster(opts) {
  return !!(opts && typeof opts === 'object' && opts.roster === true);
}

// ═══════════════════════════════════════════════════════════════════════════
// ROSTER — the weekly check across artists (DESIGN-1.6 §5.10; optimize-16
// wave 2b-1, unit 2.10, 2026-09-25).
//
// loadRoster(db, { now }) → {
//   ok, reason, now,
//   windows: { followers, spotify }   each { ok, reason, from, to, days, excluded[] }
//   artists: [{ id, name, names, accounts, up, asOf, newest, newer,
//               followers: { ok, reason, rows[], narrow[], wide[] },
//               listeners, streams, topPost, postsThisWeek, errors }],
// }
//
// THE WINDOW (§4.3 Rule W, cross-artist form). One shared pair of days per
// metric family, the same for every artist:
//   end  = the newest day on which EVERY artist has a reading of the family;
//   base = the newest such day on or before end − 7.
// Followers (the social accounts) and Spotify (monthly listeners and the
// "streams, last 28 days" total, both from Spotify for Artists) are two
// families: Spotify publishes on its own days. Elias Thorne and Delia Marsh on
// the clone: followers Mon Sep 14 → Mon Sep 21; Spotify Sep 12 → Sep 20.
// Delia's newer readings (Sep 22–24) are not used here and are named.
//   Each account then compares its newest reading on or before `end` with its
// newest same-source reading on or before `base` (usual.js weeklyComparison
// with baseDate + endDate). A source switch inside the window is "Not
// comparable" (a switch row, no delta), never growth.
//
// NEVER HERE: a total across accounts, platforms or artists (decision 10), a
// 0 for a missing reading, a change across a source switch, a causal verb, a
// hand-typed figure. Every sentence-grade word comes from the presentation
// modules (usual-words, timing-context, post-performance); the renderer formats
// the dates and numbers (lib/passport-format.js).
//
// Read-only: every statement is a SELECT on the handle it is given.
// ═══════════════════════════════════════════════════════════════════════════

const ROSTER_RULES = Object.freeze({
  WINDOW_DAYS: 7,
  LOOKBACK_DAYS: 200,
  SPARK_DAYS: 84,          // 12 weeks, ending on the window end
  SHOWN: 6,                // follower rows at 1280–2199
  SHOWN_WIDE: 10,          // follower rows at ≥ 2200
  SWITCH_RESERVE: 2,       // in-window switches always keep a visible row
  CAPTION_MAX: 90,
  MEMO_TTL_MS: 60 * 1000,
  SPOTIFY_WINDOW_DAYS: 28,
});

// The same series choices Today's brief makes (weekly-brief-read-model.js
// SOCIAL_ORDER / AUDIENCE_ROUNDING / ROUNDING_INFERRED), so a follower change
// reads the same on both screens.
const ROSTER_SOCIAL = Object.freeze(['instagram', 'tiktok', 'youtube', 'facebook', 'twitch', 'soundcloud', 'youtubemusic']);
const ROSTER_ROUNDING = Object.freeze({ youtube: 'sig3', youtubemusic: 'k_display' });
const ROSTER_INFERRED = Object.freeze({ youtube: true, youtubemusic: true });
const ROSTER_AT_HANDLES = new Set(['instagram', 'tiktok', 'twitch', 'youtube']);
// What a switched-away source measured (usual.js sourceFamily keys).
const SOURCE_NOUNS = Object.freeze({ og_likes: 'page likes', unknown: 'imported readings', rounded: 'rounded readings' });

let _U = null; let _W = null; let _T = null; let _PP = null;
function _mods() {
  if (!_U) {
    _U = require('./presentation/usual');
    _W = require('./presentation/usual-words');
    _T = require('./presentation/timing-context');
    _PP = require('./presentation/post-performance');
  }
  return { U: _U, W: _W, T: _T, PP: _PP };
}

function _rAll(db, sql, ...params) {
  try { return db.prepare(sql).all(...params); } catch (_) { return []; }
}
function _rGet(db, sql, ...params) {
  try { return db.prepare(sql).get(...params) || null; } catch (_) { return null; }
}
function _rNum(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function _rJson(s) {
  try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; }
}
const _RDAY = 86400000;
function _dn(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(day)) return null;
  const t = Date.parse(day.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.round(t / _RDAY) : null;
}
function _ds(n) { return new Date(n * _RDAY).toISOString().slice(0, 10); }
function _addDays(day, k) { const n = _dn(day); return n == null ? null : _ds(n + k); }
function _diff(a, b) { const x = _dn(a); const y = _dn(b); return x == null || y == null ? null : y - x; }
function _stripKey(k) { return String(k || '').toLowerCase().replace(/_\d+$/, ''); }
// The page chrome a scraped Facebook caption ends with when the page folded
// it ("… See more"; 83 posts on the clone). The fold itself is kept as one
// honest ellipsis: the caption WAS cut there, by the platform.
const _FOLD_TAIL = /\s*(?:\.{3}|…)\s*see more\s*$/i;
function _unfold(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return _FOLD_TAIL.test(s) ? `${s.replace(_FOLD_TAIL, '').trimEnd()}…` : s;
}
function _clip(text, max) {
  const s = _unfold(text);
  if (!s || s === '…') return null;
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
}

// ── the shared window (§4.3) ─────────────────────────────────────────────────

/**
 * sharedWindow(daysByArtist) → { ok, reason, from, to, days, members, excluded }
 * daysByArtist: Map(artistId → Set('YYYY-MM-DD')) — the days on which that
 * artist has any reading of the family. An artist with none is excluded
 * (its cells say so), never allowed to push the others off their days.
 */
function sharedWindow(daysByArtist) {
  const out = { ok: false, reason: null, from: null, to: null, days: null, members: [], excluded: [] };
  let common = null;
  for (const [id, set] of daysByArtist) {
    if (!set || !set.size) { out.excluded.push({ artistId: id, reason: 'no_readings' }); continue; }
    out.members.push(id);
    common = common == null ? new Set(set) : new Set(Array.from(common).filter((d) => set.has(d)));
  }
  if (!out.members.length) { out.reason = 'no_readings'; return out; }
  if (!common || !common.size) { out.reason = 'no_common_date'; return out; }
  const days = Array.from(common).sort();
  const to = days[days.length - 1];
  const start = _addDays(to, -ROSTER_RULES.WINDOW_DAYS);
  let from = null;
  for (const d of days) if (d <= start) from = d;
  out.to = to;
  if (!from) { out.reason = 'too_little_history'; return out; }
  out.ok = true;
  out.from = from;
  out.days = _diff(from, to);
  return out;
}

// ── readers ──────────────────────────────────────────────────────────────────

function _rosterAccounts(db, accountId) {
  const personas = new Map(_rAll(db, 'SELECT id, name, is_primary FROM personas WHERE account_id = ?', accountId)
    .map((p) => [p.id, { name: p.name, primary: !!p.is_primary }]));
  const rows = _rAll(db, `SELECT platform_key, base_platform, username, persona_id
                            FROM account_platforms WHERE account_id = ? AND enabled = 1
                           ORDER BY platform_key`, accountId);
  return {
    personaCount: personas.size,
    list: rows.map((r) => {
      const base = _stripKey(r.base_platform || r.platform_key);
      const raw = r.username == null ? null : String(r.username).trim();
      const handle = raw && !/[/:]/.test(raw) ? raw : null; // a URL is not a handle
      const persona = personas.get(r.persona_id) || null;
      return {
        platformKey: r.platform_key,
        base,
        handle,
        handleText: handle ? (ROSTER_AT_HANDLES.has(base) ? `@${handle}` : handle) : null,
        persona: persona ? persona.name : null,
        primary: persona ? persona.primary : true,
      };
    }),
  };
}

function _followerSeries(db, accountId, platformKey, since) {
  return _rAll(db, `SELECT snapshot_date AS d, scraped_at AS a, followers AS v, followers_source AS s,
                           ${correctedCol(db)} AS cm
                      FROM ${snapshotsFrom(db)}
                     WHERE account_id = ? AND platform_key = ? AND snapshot_date >= ?
                     ORDER BY snapshot_date`, accountId, platformKey, since)
    .map((r) => ({ date: r.d, at: r.a, value: r.v, source: r.s, ...(isCorrected({ corrected_metrics: r.cm }, 'followers') ? { corrected: true } : {}) }));
}

// Spotify for Artists rows: monthly listeners (a rolling gauge; Spotify's own
// 28 days) and `streams` in the payload, recorded with window_label
// 'last_28_days'. Only a row that stores the label may say 28 days (§10).
function _spotifySeries(db, accountId, platformKey, since) {
  const ml = [];
  const st = [];
  for (const r of _rAll(db, `SELECT snapshot_date AS d, scraped_at AS a, monthly_listeners AS v, payload_json AS p,
                                    ${correctedCol(db)} AS cm
                               FROM ${snapshotsFrom(db)}
                              WHERE account_id = ? AND platform_key = ? AND snapshot_date >= ?
                              ORDER BY snapshot_date`, accountId, platformKey, since)) {
    const p = _rJson(r.p);
    const recorded = p.window_label === 'last_28_days';
    ml.push({ date: r.d, at: r.a, value: r.v, recorded, ...(isCorrected({ corrected_metrics: r.cm }, 'monthly_listeners') ? { corrected: true } : {}) });
    if (recorded && _rNum(p.streams) != null) st.push({ date: r.d, at: r.a, value: _rNum(p.streams), window: '28d' });
  }
  return { ml, st };
}

function _rosterPosts(db, accountId, since) {
  return _rAll(db, `SELECT id, platform_key, base_platform, post_type, caption, title, url, published_at,
                           json_extract(payload_json, '$.cover') AS cover
                      FROM posts
                     WHERE account_id = ? AND deleted_at IS NULL AND published_at >= ?`, accountId, since);
}

// ── passports (§4.1) ─────────────────────────────────────────────────────────

function _rPassport(o) {
  return {
    metric: { kind: o.kind, noun: o.noun, label: o.label || null },
    ...(o.corrected ? { corrected: true } : {}),
    whose: {
      platform: o.platform || null,
      platformKey: o.platformKey || null,
      ...(o.accountId ? { accountId: o.accountId } : {}),
      accountKey: o.accountKey || null,
      handle: o.handle || null,
      persona: o.persona || null,
      artist: o.artist || null,
      scope: o.scope || 'account',
    },
    value: { n: o.n == null ? null : o.n, display: null },
    period: o.period || { kind: 'point', label: null, from: null, to: null, days: null, recorded: true },
    asOf: {
      basis: o.asOfBasis || 'moment',
      dataDate: o.dataDate || null,
      capturedAt: o.capturedAt || null,
      grade: null,
      expectedDays: null,
      lagNormalDays: null,
    },
    exact: o.exact || { mark: null, inferred: false, step: 0, sample: null, precisionRecorded: true },
    compare: o.compare || null,
    collector: null,
    absent: o.absent || null,
    context: null,
    corrections: [],
    refresh: null,
    links: o.links || null,
  };
}

function _rExact(reading, platform) {
  const step = reading && reading.step ? reading.step : 0;
  const src = reading ? reading.source : null;
  return {
    mark: step > 0 ? 'rounded' : null,
    inferred: step > 0 && !!ROSTER_INFERRED[_stripKey(platform)],
    step,
    sample: null,
    // §10: 'unknown', null or 'og_likes' is not recorded precision.
    precisionRecorded: src === 'exact' || src === 'rounded',
  };
}

// The passport `compare` block from one jumpCheck (usual.js comparePassport's
// fields, plus the Rule-W flags the deltaChip reads: over, gap, rounded).
function _rCompare(jc, seriesKind) {
  const c = jc.comparison;
  const u = jc.usual;
  const ss = c.switch && c.switch.sinceSwitch;
  return {
    from: c.base ? { n: c.base.value, date: c.base.date } : null,
    to: c.new ? { n: c.new.value, date: c.new.date } : null,
    sameSource: c.ok,
    reason: c.ok ? (c.withinRounding ? 'within_rounding' : null) : (c.reason === 'no_readings' ? 'too_little_history' : c.reason),
    basis: c.basis,
    delta: c.change,
    pct: c.pct,
    perWeek: c.perWeek,
    days: c.days,
    basisLabel: null,
    over: !!c.over,
    gap: !!c.gap,
    gapDays: c.gapDays,
    rounded: !!c.rounded,
    unusual: jc.judgement.known ? jc.judgement.unusual : null,
    usual: {
      median: u.ok ? u.median : null, lo: u.lo, hi: u.hi, k: u.k, from: u.from, to: u.to, stepAware: u.stepAware,
    },
    stepShare: jc.share,
    jump: !!jc.isJump,
    switchDate: c.switch ? c.switch.date : null,
    switch: c.switch ? {
      date: c.switch.date,
      reason: c.switch.reason,
      sinceSwitch: ss ? { from: { n: ss.from.value, date: ss.from.date }, to: { n: ss.to.value, date: ss.to.date }, delta: ss.change, days: ss.days } : null,
    } : null,
    seriesKind,
  };
}

// ── one follower account ─────────────────────────────────────────────────────

function _followerRow(acc, points, win, ctx) {
  const { U, T, W } = _mods();
  const rounding = ROSTER_ROUNDING[acc.base] || null;
  const noun = acc.base === 'youtube' || acc.base === 'youtubemusic' ? 'subscribers' : 'followers';
  const opts = { kind: 'audience', rounding, endDate: win.to };
  if (win.ok) opts.baseDate = win.from;
  const jc = U.jumpCheck(points, opts);
  const c = jc.comparison;
  const row = {
    key: acc.platformKey,
    platformKey: acc.platformKey,
    platform: acc.base,
    handleText: acc.handleText,
    persona: acc.persona,
    primary: acc.primary,
    noun,
    state: 'absent',
    change: null,
    passport: null,
    jump: null,
    switch: null,
    spark: null,
    notReadSince: null,
  };
  if (!c.new) {
    row.passport = _rPassport({
      kind: noun, noun, platform: acc.base, platformKey: acc.platformKey, accountKey: acc.platformKey,
      accountId: ctx.artist.id,
      handle: acc.handle, persona: acc.persona, artist: ctx.artist.name,
      absent: { reason: 'not_captured_yet', detail: null },
    });
    return row;
  }
  const compare = _rCompare(jc, 'audience');
  row.passport = _rPassport({
    kind: noun, noun, platform: acc.base, platformKey: acc.platformKey, accountKey: acc.platformKey,
    accountId: ctx.artist.id, corrected: !!(points.find((p) => p.date === c.new.date) || {}).corrected,
    handle: acc.handle, persona: acc.persona, artist: ctx.artist.name,
    n: c.new.value, dataDate: c.new.date, capturedAt: c.new.at, exact: _rExact(c.new, acc.base),
    compare, links: { home: 'audience' },
  });
  // A reading older than the window's base day was not read this week.
  if (win.ok && c.new.date <= win.from) {
    row.state = 'not_read';
    row.notReadSince = c.new.date;
    row.passport.compare = null;
    return row;
  }
  if (c.ok) {
    row.state = c.withinRounding ? 'unmeasurable' : (c.change === 0 ? 'same' : 'change');
    row.change = c.change;
  } else if (c.reason === 'source_changed' || c.reason === 'method_seam' || c.reason === 'window_changed') {
    row.state = 'switch';
    const fromSource = c.base ? (c.base.family || c.base.source) : null;
    row.switch = {
      date: c.switch ? c.switch.date : null,
      reason: c.reason,
      fromNoun: fromSource && SOURCE_NOUNS[fromSource] ? SOURCE_NOUNS[fromSource] : null,
      toNoun: noun,
      inWindow: !!(c.switch && win.ok && c.switch.date > win.from),
    };
  } else {
    row.state = 'too_new';
  }
  // ⚑ the size flag (§4.5): one unusual hop that carries the 90-day change.
  if (jc.isJump && c.ok) {
    const iv = T.postsInInterval(ctx.postsByKey.get(acc.platformKey) || [], c.base, c.new);
    const u = jc.usual;
    row.jump = {
      pct: c.pct,
      days: c.days,
      usualPerWeek: u.ok ? u.median : null,
      usualPct: u.ok && c.base && c.base.value > 0 ? (Math.abs(u.median) / c.base.value) * 100 : null,
      postsBetween: iv.posts.length,
      postIds: iv.posts.map((p) => p.id),
      interval: { from: c.base.date, to: c.new.date, precisionDays: T.timingPrecisionDays(c.base, c.new) },
      headline: (T.jumpWords(jc, { platform: acc.base, refYear: Number(c.new.date.slice(0, 4)) }) || {}).headline || null,
    };
    // 2026-09-27 optimize-16 W2 integration (for u210 / integrator B): the
    // jump card's timing lead and 12-week base rate (K23, timing only — never
    // a cause) and the "share of the 90-day change" sentence.
    const tn = T.timingNote(points, ctx.postsByKey.get(acc.platformKey) || [], jc, opts);
    row.jump.timing = tn.ok ? { lead: tn.lead, baseRateText: tn.baseRateText } : null;
    row.jump.shareText = (T.jumpWords(jc, { platform: acc.base, refYear: Number(c.new.date.slice(0, 4)) }) || {}).shareText || null;
  }
  // The 12-week same-source sparkline: the current measure's readings only
  // (the renderer drops the owner's hidden spans and samples weekly through
  // the chart kernel; K15: its last point is the printed value).
  const { list } = U.prepareReadings(points, opts);
  const sparkFrom = _addDays(win.to || c.new.date, -(ROSTER_RULES.SPARK_DAYS - 1));
  const fam = list.length ? list[list.length - 1].family : null;
  row.spark = {
    from: sparkFrom,
    to: win.to || c.new.date,
    points: list.filter((r) => r.family === fam && r.date >= sparkFrom)
      .map((r) => ({ date: r.date, value: r.value, source: r.family, step: r.step || 0 })),
  };
  row.usualText = jc.usual && jc.usual.ok && c.ok ? W.ladderPhrase(c, jc.usual, jc.judgement, { refYear: Number(c.new.date.slice(0, 4)) }) : null;
  return row;
}

// Which rows show: the largest same-source changes first, and every switch
// that happened inside the window keeps a row (it is this week's event).
function _pickRows(rows, n) {
  const changes = rows.filter((r) => r.state === 'change' || r.state === 'same' || r.state === 'unmeasurable');
  const switches = rows.filter((r) => r.state === 'switch' && r.switch && r.switch.inWindow);
  const reserve = switches.slice(0, ROSTER_RULES.SWITCH_RESERVE);
  const picked = new Set(changes.slice(0, Math.max(0, n - reserve.length)).map((r) => r.key));
  for (const r of reserve) picked.add(r.key);
  for (const r of rows) { if (picked.size >= n) break; picked.add(r.key); }
  return rows.filter((r) => picked.has(r.key)).map((r) => r.key);
}

const ROW_ORDER = Object.freeze({ change: 0, same: 1, unmeasurable: 1, switch: 2, too_new: 3, not_read: 4, absent: 5 });
function _rowSort(a, b) {
  const oa = ROW_ORDER[a.state] ?? 9;
  const ob = ROW_ORDER[b.state] ?? 9;
  if (oa !== ob) return oa - ob;
  if (oa === 2) return Number(!!(b.switch && b.switch.inWindow)) - Number(!!(a.switch && a.switch.inWindow)) || a.key.localeCompare(b.key);
  const da = a.change == null ? -1 : Math.abs(a.change);
  const dbb = b.change == null ? -1 : Math.abs(b.change);
  if (dbb !== da) return dbb - da;
  return a.key.localeCompare(b.key);
}

// ── Spotify: monthly listeners and streams, last 28 days ─────────────────────

function _spotifyCell(kind, points, win, ctx) {
  const { U, W } = _mods();
  const isML = kind === 'listeners';
  const opts = { kind: 'rolling', window: '28d', endDate: win.to };
  if (win.ok) opts.baseDate = win.from;
  const jc = U.jumpCheck(isML ? points.map((p) => ({ date: p.date, at: p.at, value: p.value })) : points, opts);
  const c = jc.comparison;
  const newest = c.new ? points.find((p) => p.date === c.new.date) : null;
  const recorded = isML ? !!(newest && newest.recorded) : true;
  const metricKind = isML ? (recorded ? 'monthly_listeners_28d' : 'monthly_listeners') : 'streams';
  const noun = isML ? 'monthly listeners' : 'streams, last 28 days';
  const period = c.new
    ? (recorded
      ? { kind: 'window', label: 'last 28 days', from: _addDays(c.new.date, -(ROSTER_RULES.SPOTIFY_WINDOW_DAYS - 1)), to: c.new.date, days: ROSTER_RULES.SPOTIFY_WINDOW_DAYS, recorded: true }
      : { kind: 'window', label: null, from: null, to: c.new.date, days: null, recorded: false })
    : undefined;
  const passport = _rPassport({
    kind: metricKind, noun, label: isML ? 'Spotify monthly listeners' : 'Spotify streams, last 28 days',
    platform: 'spotify', platformKey: ctx.spotifyKey, accountKey: ctx.spotifyKey, artist: ctx.artist.name, scope: 'artist',
    n: c.new ? c.new.value : null, period,
    corrected: !!(isML && newest && newest.corrected),
    asOfBasis: recorded ? 'through' : 'moment', dataDate: c.new ? c.new.date : null, capturedAt: c.new ? c.new.at : null,
    compare: c.new ? _rCompare(jc, 'rolling') : null,
    absent: c.new ? null : { reason: 'not_captured_yet', detail: null },
    links: { home: isML ? 'audience' : 'music' },
  });
  let state = 'absent';
  if (c.new) {
    if (win.ok && c.new.date <= win.from) { state = 'not_read'; passport.compare = null; } else state = c.ok ? 'change' : 'too_new';
  }
  return {
    state,
    passport,
    swingText: c.ok && jc.usual && jc.usual.ok ? W.ladderPhrase(c, jc.usual, jc.judgement) : null,
    notReadSince: state === 'not_read' ? c.new.date : null,
  };
}

// ── top post and posts this week ─────────────────────────────────────────────

function _topPost(db, artistId, win, posts, accounts, rows) {
  const { PP } = _mods();
  if (!win.ok) return { state: 'no_window', post: null };
  const inWeek = posts.filter((p) => {
    const info = PP.publishInfo(p.published_at);
    return info && info.day > win.from && info.day <= win.to;
  });
  if (!inWeek.length) return { state: 'none', post: null };
  const res = PP.loadPostPerformance(db, artistId, {
    postIds: inWeek.map((p) => Number(p.id)), asOf: win.to, refYear: Number(win.to.slice(0, 4)),
  });
  const withFigure = (res.results || []).filter((r) => r.figure);
  if (!withFigure.length) return { state: 'no_figures', post: null, count: inWeek.length };
  withFigure.sort((a, b) => PP.compareByUsual(a, b) || (b.figure.value - a.figure.value) || (Number(a.postId) - Number(b.postId)));
  const r = withFigure[0];
  const p = inWeek.find((x) => Number(x.id) === Number(r.postId)) || {};
  const acc = accounts.find((a) => a.platformKey === r.platform) || null;
  const age = r.figure.age || null;
  // Timing (§4.5): named only when the post sits inside the interval of that
  // account's unusual jump — "around the same time", never why.
  const jumpRow = rows.find((x) => x.platformKey === r.platform && x.jump && x.jump.postIds.includes(Number(r.postId)));
  return {
    state: 'ok',
    post: {
      postId: Number(r.postId),
      platform: r.basePlatform,
      platformKey: r.platform,
      handleText: acc ? acc.handleText : null,
      typeWord: r.typeWord,
      publishDay: r.publish ? r.publish.day : null,
      publishPrecision: r.publish ? r.publish.precision : null,
      caption: _clip(p.caption || p.title, ROSTER_RULES.CAPTION_MAX),
      cover: typeof p.cover === 'string' && /^https?:\/\//.test(p.cover) ? p.cover : null,
      url: typeof p.url === 'string' && /^https?:\/\//.test(p.url) ? p.url : null,
      figure: {
        value: r.figure.value,
        noun: r.metric ? r.metric.noun : null,
        metricKey: r.metric ? r.metric.key : null,
        metricLabel: r.metric ? r.metric.label : null,
        date: r.figure.date || null,
        ageDays: age && Number.isFinite(age.days) ? Math.round(age.days) : null,
      },
      basis: r.basis,
      ratio: r.ratio,
      words: r.words ? { display: r.words.display, badge: r.words.badge, usual: r.words.usual, compact: r.words.compact } : null,
      reasonText: r.reasonText || (r.words ? r.words.reasonText : null) || null,
      timing: jumpRow ? { accountKey: jumpRow.platformKey, handleText: jumpRow.handleText, ...jumpRow.jump.interval } : null,
      asOf: win.to,
    },
    count: inWeek.length,
  };
}

function _postsThisWeek(posts, win) {
  const { PP } = _mods();
  if (!win.ok) return { state: 'no_window', from: null, to: null, perPlatform: [] };
  const from = _addDays(win.from, 1);
  const by = new Map();
  for (const p of posts) {
    const info = PP.publishInfo(p.published_at);
    if (!info || info.day <= win.from || info.day > win.to) continue;
    const base = _stripKey(p.base_platform || p.platform_key);
    if (base === 'spotify' || base === 'youtubemusic') continue; // releases, not posts
    by.set(base, (by.get(base) || 0) + 1);
  }
  const perPlatform = Array.from(by.entries()).map(([platform, count]) => ({ platform, count }))
    .sort((a, b) => (b.count - a.count) || a.platform.localeCompare(b.platform));
  return { state: perPlatform.length ? 'ok' : 'none', from, to: win.to, perPlatform };
}

// ── the block ────────────────────────────────────────────────────────────────

function _emptyRoster(reason, now) {
  return { ok: false, reason, now: now || null, windows: { followers: null, spotify: null }, artists: [] };
}

/** loadRoster(db, { now }) — see the section header. */
function loadRoster(db, opts = {}) {
  const now = opts && opts.now ? String(opts.now) : nowIso();
  if (!db) return _emptyRoster('no_db', now);
  const artists = _rAll(db, 'SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY name');
  if (!artists.length) return _emptyRoster('no_artists', now);

  const nowDay = now.slice(0, 10);
  const since = _addDays(nowDay, -ROSTER_RULES.LOOKBACK_DAYS) || '1970-01-01';
  const socialDays = new Map();
  const spotifyDays = new Map();
  const per = artists.map((a) => {
    const accounts = _rosterAccounts(db, a.id);
    const social = accounts.list.filter((x) => ROSTER_SOCIAL.includes(x.base));
    const series = new Map();
    const sd = new Set();
    for (const acc of social) {
      const pts = _followerSeries(db, a.id, acc.platformKey, since);
      series.set(acc.platformKey, pts);
      for (const p of pts) if (_rNum(p.value) != null) sd.add(String(p.date).slice(0, 10));
    }
    socialDays.set(a.id, sd);
    const spotifyAcc = accounts.list.find((x) => x.base === 'spotify') || null;
    const sp = spotifyAcc ? _spotifySeries(db, a.id, spotifyAcc.platformKey, since) : { ml: [], st: [] };
    const spd = new Set();
    for (const p of sp.ml) if (_rNum(p.value) != null && _rNum(p.value) > 0) spd.add(String(p.date).slice(0, 10));
    spotifyDays.set(a.id, spd);
    const newest = Array.from(sd).concat(Array.from(spd)).sort().pop() || null;
    return { artist: a, accounts, social, series, spotifyAcc, sp, newest };
  });

  const wF = sharedWindow(socialDays);
  const wS = sharedWindow(spotifyDays);
  // When no shared pair of days exists the window falls back to each
  // account's own week (Rule W, basis 'weekly'), ending on its newest reading.
  const winF = wF.ok ? wF : { ...wF, to: wF.to || null };
  const winS = wS.ok ? wS : { ...wS, to: wS.to || null };

  const out = {
    ok: true,
    reason: null,
    now,
    windows: {
      followers: { ok: wF.ok, reason: wF.reason, from: wF.from, to: wF.to, days: wF.days, excluded: wF.excluded },
      spotify: { ok: wS.ok, reason: wS.reason, from: wS.from, to: wS.to, days: wS.days, excluded: wS.excluded },
    },
    artists: [],
  };

  for (const x of per) {
    const a = { id: x.artist.id, name: x.artist.name };
    const errors = {};
    // 12 weeks before the window plus a week of slack, so the jump card's
    // base rate (timingNote) sees every weekly interval it counts.
    const postSince = _addDays(winF.from || nowDay, -91) || since;
    const posts = _rosterPosts(db, a.id, postSince);
    const postsByKey = new Map();
    for (const p of posts) {
      if (!postsByKey.has(p.platform_key)) postsByKey.set(p.platform_key, []);
      postsByKey.get(p.platform_key).push({ id: Number(p.id), publishedAt: p.published_at, type: p.post_type, caption: p.caption });
    }
    const ctx = { artist: a, postsByKey, spotifyKey: x.spotifyAcc ? x.spotifyAcc.platformKey : null };

    let followers;
    try {
      const fw = wF.ok ? wF : { ok: false, to: x.newest };
      const rows = x.social.filter((acc) => (x.series.get(acc.platformKey) || []).some((p) => _rNum(p.value) != null))
        .map((acc) => _followerRow(acc, x.series.get(acc.platformKey), fw, ctx))
        .sort(_rowSort);
      const comparable = rows.filter((r) => r.state === 'change' || r.state === 'same' || r.state === 'unmeasurable');
      followers = {
        ok: rows.length > 0,
        reason: rows.length ? null : (x.social.length ? 'no_readings' : 'no_accounts'),
        rows,
        narrow: _pickRows(rows, ROSTER_RULES.SHOWN),
        wide: _pickRows(rows, ROSTER_RULES.SHOWN_WIDE),
        up: comparable.length ? { up: comparable.filter((r) => r.state === 'change' && r.change > 0).length, of: comparable.length } : null,
      };
    } catch (err) {
      errors.followers = 'read_failed';
      followers = { ok: false, reason: 'error', rows: [], narrow: [], wide: [], up: null };
    }

    let listeners;
    let streams;
    try {
      const sw = wS.ok ? wS : { ok: false, to: null };
      listeners = x.spotifyAcc && x.sp.ml.some((p) => _rNum(p.value) != null)
        ? _spotifyCell('listeners', x.sp.ml, sw, ctx)
        : { state: 'absent', passport: null, reason: x.spotifyAcc ? 'not_captured_yet' : 'not_collected' };
      streams = x.spotifyAcc && x.sp.st.length
        ? _spotifyCell('streams', x.sp.st, sw, ctx)
        : { state: 'absent', passport: null, reason: x.spotifyAcc ? 'not_captured_yet' : 'not_collected' };
    } catch (err) {
      errors.spotify = 'read_failed';
      listeners = { state: 'error', passport: null };
      streams = { state: 'error', passport: null };
    }

    let topPost;
    let postsThisWeek;
    try {
      topPost = _topPost(db, a.id, wF, posts, x.accounts.list, followers.rows || []);
      postsThisWeek = _postsThisWeek(posts, wF);
    } catch (err) {
      errors.posts = 'read_failed';
      topPost = { state: 'error', post: null };
      postsThisWeek = { state: 'error', perPlatform: [] };
    }

    out.artists.push({
      id: a.id,
      name: a.name,
      names: x.accounts.personaCount,
      accounts: x.accounts.list.length,
      up: followers.up,
      asOf: wF.ok ? wF.to : x.newest,
      newest: x.newest,
      newer: wF.ok && x.newest && x.newest > wF.to ? x.newest : null,
      followers,
      listeners,
      streams,
      topPost,
      postsThisWeek,
      errors,
    });
  }
  if (!out.artists.some((a) => a.followers.ok || a.listeners.state !== 'absent')) out.reason = 'no_readings';
  return out;
}

// ── memo: the block is recomputed when the data or the day changes ──────────

let _rosterMemo = null;
function _fingerprint(db) {
  const r = _rGet(db, `SELECT
      (SELECT COUNT(*) || ':' || IFNULL(MAX(scraped_at), '') FROM daily_snapshots) AS s,
      (SELECT COUNT(*) || ':' || IFNULL(MAX(captured_at), '') FROM post_metric_points) AS m,
      (SELECT COUNT(*) || ':' || IFNULL(MAX(id), 0) FROM posts WHERE deleted_at IS NULL) AS p,
      (SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at), '') FROM account_platforms) AS a,
      (SELECT COUNT(*) || ':' || IFNULL(GROUP_CONCAT(id || name), '') FROM accounts WHERE archived_at IS NULL) AS n`);
  if (!r) return null;
  // fix16 corrections-r1-8 / r2-5: a Correct or Undo (or an edition apply
  // that only changes corrections) leaves every term above unchanged, so the
  // roster kept printing the superseded number for up to MEMO_TTL_MS. Any
  // new, reverted or replaced ledger row changes this term. Separate query:
  // a pre-063 database has no corrections table and must still memoise.
  const c = _rGet(db, `SELECT COUNT(*) || ':' || IFNULL(MAX(id), 0) || ':' || COUNT(reverted_at) || ':'
      || IFNULL(MAX(COALESCE(reverted_at, created_at)), '') AS c FROM corrections`);
  return [r.s, r.m, r.p, r.a, r.n, c ? c.c : '-'].join('|');
}

/** rosterFor(db, { now }) → loadRoster, memoised per data fingerprint and day. */
function rosterFor(db, { now } = {}) {
  try {
    if (!db) return _emptyRoster('no_db', now);
    const fp = _fingerprint(db);
    const day = String(now || '').slice(0, 10);
    const t = Date.now();
    if (fp && _rosterMemo && _rosterMemo.db === db && _rosterMemo.fp === fp && _rosterMemo.day === day
      && t - _rosterMemo.at < ROSTER_RULES.MEMO_TTL_MS) {
      return _rosterMemo.value;
    }
    const value = loadRoster(db, { now });
    if (fp) _rosterMemo = { db, fp, day, at: t, value };
    return value;
  } catch (err) {
    return _emptyRoster('error', now);
  }
}

module.exports = { loadWorkspace, loadRoster, rosterFor, sharedWindow, ROSTER_RULES, _unfold };
