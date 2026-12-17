#!/usr/bin/env node
'use strict';

// tests/fixtures/fabricate-qa-datasets.cjs — deterministic QA dataset fabricator.
//
//   node tests/fixtures/fabricate-qa-datasets.cjs <name> <targetDir>
//   name ∈ empty | indie | mid | agency | edge      (or `all` with a parent dir)
//
// Builds a complete Electron **userData** directory (fanmetrics.sqlite +
// accounts.json + settings.json) so the smoke harness can walk the whole app
// against it:
//
//   SMOKE_USER_DATA_DIR=<targetDir> npm run smoke
//
// WHY A USERDATA DIR AND NOT JUST A DB
//   The v5 shell reads its artist roster from SQLite (workspace-read-model
//   loadWorkspace → accounts/account_platforms/daily_snapshots), but the
//   Connections/Data screens read RAW editable accounts from accounts.json
//   (electron/store/accounts-store.js is the source of truth there; SQLite is a
//   mirror). A dataset that only seeds SQLite
//   renders a populated shell with an empty Connections screen. So both are
//   written here, and they are written to AGREE.
//
// HOW IT WRITES
//   Same require.cache electron-mock + bootstrap-per-dir pattern as
//   scripts/seed-smoke-data.cjs, then the real electron/v2/write-models/* are
//   the only writers, so schema drift can never silently desync this fixture.
//   Two exceptions, both deliberate and documented at the call site:
//     (a) mesh control tables (mesh_org / sync_local_identity / sync_peers) have
//         no write-model — their only writer is electron/team/controller.js,
//         which needs OS-keychain device keys we cannot fabricate. Seeded with
//         direct INSERTs mirroring 032_mesh_meta.sql.
//     (b) health_events.occurred_at and pitch_status_events.occurred_at are
//         stamped nowIso() INSIDE their write-models. We call the write-model
//         (so the row shape stays authoritative) and then re-stamp that one
//         column to the anchored clock, which is what makes the dataset
//         reproducible.
//   electron/** is READ-ONLY to this file. It never writes outside <targetDir>.
//
// DETERMINISM CONTRACT
//   Same command → byte-identical visible data, every run:
//     * every date/timestamp derives from ANCHOR (a fixed literal, overridable
//       with QA_ANCHOR_DATE), never from Date.now();
//     * every "random-looking" number comes from a seeded mulberry32 PRNG keyed
//       on the dataset name;
//     * every uuid is minted deterministically from a stable label string.
//   NOT deterministic (and deliberately so, because none of it is ever
//   rendered): the auto-minted row ids inside health_events / pitch_status_events
//   / stream_imports, and the created_at/updated_at of rows whose write-model
//   hardcodes nowIso() without a caller override.
//
//   ANCHOR is a *fixed* date rather than "today" so screenshots are comparable
//   across runs. It is set one day behind the audit date so freshness surfaces
//   ("last captured", stale pills) read as a live workspace rather than a
//   uniformly-abandoned one. Bump the literal, never call Date.now().
//
// THE FIVE DATASETS (charter: docs/v5-redesign/OVERNIGHT-SHELL-REDESIGN/VISUAL-QA-KICKOFF.md)
//   empty  — bootstrap only; true first run.
//   indie  — 1 artist, IG + Spotify, 8 weeks SPARSE with real capture gaps,
//            small honest numbers, 1 release, 3 posts, 1 pending pitch.
//   mid    — 2 artists, 5 platforms, 6 months of moderate history.
//   agency — 10 artists × 4–6 connections, 5 staff peers, ~21 months dense
//            history, millions of followers, 9-figure catalog streams, 45
//            releases, 450 posts, the full pitching funnel, health failures.
//   edge   — hostile-but-legal: emoji/RTL/CJK, XSS-shaped strings the app must
//            ESCAPE, 300-char titles, 0 / 1 / negative deltas / 9,999,999,999,
//            single-capture and all-gap series, duplicate artist names, a
//            future-dated release, DST-boundary timestamps.

const fs = require('fs');
const path = require('path');

const DATASETS = ['empty', 'indie', 'mid', 'agency', 'edge'];

const name = process.argv[2];
const targetDirArg = process.argv[3];

if (!name || !targetDirArg) {
  console.error('usage: node tests/fixtures/fabricate-qa-datasets.cjs <empty|indie|mid|agency|edge|all> <targetDir>');
  process.exit(2);
}
if (name !== 'all' && !DATASETS.includes(name)) {
  console.error(`unknown dataset "${name}" — expected one of ${DATASETS.join(', ')} (or "all")`);
  process.exit(2);
}

// `all` re-execs this script once per dataset so each gets a pristine module
// registry (the db module is a singleton; one process can only bootstrap once).
if (name === 'all') {
  const { spawnSync } = require('child_process');
  for (const ds of DATASETS) {
    const r = spawnSync(process.execPath, [__filename, ds, path.join(targetDirArg, ds)], { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status || 1);
  }
  process.exit(0);
}

const TARGET = path.resolve(targetDirArg);

// ── fresh target dir every run ──────────────────────────────────────────────
// Guard-railed: refuse to rm anything that isn't clearly a dataset dir, so a
// fat-fingered argument can never delete a real workspace.
if (TARGET === '/' || TARGET.split(path.sep).filter(Boolean).length < 2) {
  console.error(`refusing to wipe suspicious target dir: ${TARGET}`);
  process.exit(2);
}
fs.rmSync(TARGET, { recursive: true, force: true });
fs.mkdirSync(TARGET, { recursive: true });

// ── mock electron so the db module derives <TARGET>/fanmetrics.sqlite ──
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TARGET } },
};

const ROOT = path.resolve(__dirname, '..', '..');
const W = (m) => require(path.join(ROOT, 'electron/v2/write-models', m));

const { bootstrap, getDb, checkpointDatabase, closeDatabase, withTransaction } = require(path.join(ROOT, 'electron/v2/db/index'));
const { upsertAccount, upsertPlatform } = W('accounts');
const { upsertPersona, assignPlatformToPersona } = W('personas');
const { upsertDailySnapshot } = W('snapshots');
const { upsertPost, upsertMetricPoint } = W('posts');
const {
  upsertRelease, upsertReleaseMetricPoint, upsertReleaseTrack, upsertReleaseSource,
  upsertReleaseGeo, upsertReleaseInsight, setReleaseArtwork, insertStreamImport,
} = W('releases');
const {
  upsertPitchSubmission, upsertPitchBandStats, upsertPitchSongStats,
  upsertPitchArtistStats, recordPitchStatusEvent,
} = W('pitches');
const { upsertPlaylistFollowerSnapshot } = W('playlist-followers');
const { upsertAudienceDemographic, upsertAudienceGeo, upsertAudienceSource } = W('audience');
const { recordHealthEvent } = W('health-events');
const { insertRun, finishRun, insertRawResult } = W('scrape-runs');
const { recordConnectionCapture } = W('connection-freshness');
const { createMilestone } = W('milestones');
const { createGoal } = W('goals');
const { recordExport } = W('export-history');
const { setMemberRole } = W('orgs');
const { linkPostToRelease } = W('post-release-links');
const { upsertComments } = W('comments');

// ═══════════════════════════════════════════════════════════════════════════
// Deterministic primitives
// ═══════════════════════════════════════════════════════════════════════════

// Fixed "today". Every date in every dataset is an offset from this.
const ANCHOR = process.env.QA_ANCHOR_DATE || '2026-07-24';
const [AY, AM, AD] = ANCHOR.split('-').map(Number);
// Noon UTC: far enough from either midnight that no local-timezone render can
// slide a date key onto the neighbouring day.
const ANCHOR_MS = Date.UTC(AY, AM - 1, AD, 12, 0, 0, 0);
const DAY_MS = 86400000;

/** 'YYYY-MM-DD' for ANCHOR + offset days. */
function day(offset) {
  return new Date(ANCHOR_MS + offset * DAY_MS).toISOString().slice(0, 10);
}
/** Full ISO-UTC timestamp for ANCHOR + offset days at hh:mm. */
function iso(offset, hh = 10, mm = 5) {
  const d = new Date(ANCHOR_MS + offset * DAY_MS);
  d.setUTCHours(hh, mm, 0, 0);
  return d.toISOString();
}

function fnv1a(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One PRNG per dataset — the stream is a pure function of the dataset name.
const rand = mulberry32(fnv1a('fanmetrics/qa/' + name));
/** Integer in [lo, hi]. */
const ri = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
/** Float in [lo, hi] rounded to `dp`. */
const rf = (lo, hi, dp = 2) => Number((lo + rand() * (hi - lo)).toFixed(dp));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

/** Deterministic RFC-4122-shaped uuid from a stable label (matches UUID_RE). */
function uuid(label) {
  const r = mulberry32(fnv1a('uuid/' + name + '/' + label));
  let hex = '';
  for (let i = 0; i < 32; i++) hex += Math.floor(r() * 16).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const db = () => getDb();

// ═══════════════════════════════════════════════════════════════════════════
// Shared seeding helpers
// ═══════════════════════════════════════════════════════════════════════════

const SOCIAL_BASES = new Set(['instagram', 'tiktok', 'youtube', 'facebook', 'twitter', 'soundcloud', 'bluesky', 'twitch']);
const STREAMING_BASES = new Set(['spotify', 'youtubemusic']);

/** All artists seeded this run, in roster order — drives accounts.json. */
const roster = [];

/**
 * Create an artist: accounts row + primary persona + account_platforms rows,
 * every platform assigned to the persona (matching what
 * _assignNewPlatformsToPrimary does on the real add-account path, without which
 * the Personas screen and persona-scoped views hide the connections).
 */
function seedArtist({ key, displayName, orgId = null, platforms, createdOffset = -700 }) {
  const id = uuid('account:' + key);
  upsertAccount({
    id, organizationId: orgId, name: displayName,
    createdAt: iso(createdOffset, 9, 0), updatedAt: iso(0, 9, 0),
  });
  const personaId = uuid('persona:' + key);
  upsertPersona({
    id: personaId, accountId: id, name: displayName, isPrimary: true,
    createdAt: iso(createdOffset, 9, 0), updatedAt: iso(0, 9, 0),
  });
  for (const p of platforms) {
    upsertPlatform({
      accountId: id,
      platformKey: p.key,
      enabled: p.enabled === false ? 0 : 1,
      label: p.label || null,
      username: p.username || null,
      pageId: p.pageId || null,
      externalId: p.externalId || null,
      profileUrl: p.url || null,
      config: { enabled: p.enabled !== false, username: p.username || '', url: p.url || '' },
    });
    assignPlatformToPersona({ accountId: id, platformKey: p.key, personaId });
  }
  const artist = { id, key, name: displayName, personaId, platforms };
  roster.push(artist);
  return artist;
}

/**
 * Write one daily_snapshots row. `shape` decides which columns carry the
 * audience number, matching reach.js: streaming bases report monthly_listeners,
 * social bases report followers (a streaming row that fills `followers` is what
 * produced the historical V-graph undercount, so we never do it).
 */
function snapshot({ accountId, platformKey, offset, followers = null, monthlyListeners = null,
  listeners = null, following = null, totalPosts = null, engagementRate = null,
  avgLikes = null, avgComments = null, avgViews = null, sampled = null,
  followersSource = 'exact', scrapedAt = null, snapshotDate = null }) {
  const base = platformKey.replace(/_\d+$/, '');
  upsertDailySnapshot({
    accountId,
    platformKey,
    basePlatform: base,
    snapshotDate: snapshotDate || day(offset),
    scrapedAt: scrapedAt || iso(offset, 10, 12),
    snapshot: {
      followers, following, total_posts: totalPosts,
      monthly_listeners: monthlyListeners, listeners,
      engagement_rate: engagementRate,
      avg_likes: avgLikes, avg_comments: avgComments, avg_views: avgViews,
      recent_posts_sampled: sampled,
      followers_source: followersSource,
    },
  });
}

/** Post + its metric points. Returns posts.id (integer PK). */
function seedPost({ accountId, platformKey, extId, type, caption, title = null, url = null,
  cover = null, publishedOffset, publishedAt = null, points }) {
  const base = platformKey.replace(/_\d+$/, '');
  const pubIso = publishedAt !== null ? publishedAt
    : (publishedOffset === null ? null : iso(publishedOffset, 18, 30));
  const res = upsertPost({
    accountId, platformKey, basePlatform: base,
    post: {
      id: extId, type, caption, title,
      url: url || `https://example.invalid/${base}/${encodeURIComponent(extId)}`,
      ...(cover ? { cover } : {}),
      date: pubIso,
    },
    indexedAt: iso(0, 6, 0),
  });
  const postId = res && res.id;
  if (postId && Array.isArray(points)) {
    for (const pt of points) {
      upsertMetricPoint({
        postId, accountId,
        capturedAt: pt.capturedAt || iso(pt.offset, 11, 0),
        likes: pt.likes ?? null, comments: pt.comments ?? null, views: pt.views ?? null,
        shares: pt.shares ?? null, saves: pt.saves ?? null,
        engagementRate: pt.engagementRate ?? null,
      });
    }
  }
  return postId;
}

/**
 * Health event with an anchored occurred_at.
 * recordHealthEvent() stamps occurred_at = nowIso() and dedup-throttles on a
 * 6-hour window, so we re-stamp immediately after each insert: that both makes
 * the row deterministic AND moves it out of the dedup window so the next event
 * with the same signature still lands.
 */
function healthEvent({ source, errorCode, accountId = null, platformKey = null, message = null,
  detail = {}, offset, hh = 8, mm = 40, acknowledged = false }) {
  const res = recordHealthEvent({ source, errorCode, accountId, platformKey, message, detail });
  if (!res || !res.ok || !res.id) return null;
  db().prepare('UPDATE health_events SET occurred_at = ?, acknowledged_at = ? WHERE id = ?')
    .run(iso(offset, hh, mm), acknowledged ? iso(offset + 1, 9, 0) : null, res.id);
  return res.id;
}

/** Pitch status event with an anchored occurred_at (same re-stamp rationale). */
function pitchEvent(opts) {
  const { offset, hh = 12, mm = 0, seen = 0, ...rest } = opts;
  const res = recordPitchStatusEvent(rest);
  if (!res || !res.ok) return null;
  db().prepare('UPDATE pitch_status_events SET occurred_at = ?, seen = ? WHERE id = ?')
    .run(iso(offset, hh, mm), seen, res.id);
  return res.id;
}

/** scrape_runs row, opened and closed at anchored timestamps. */
function scrapeRun({ accountId, platformKey, runType = 'dashboard', status = 'success',
  offset, hh = 10, durationMs = 4200, errorMessage = null, errorCode = null, meta = {} }) {
  const id = uuid(`run:${accountId}:${platformKey}:${offset}:${hh}:${status}`);
  insertRun({
    id, accountId, platformKey, runType,
    status: 'running', startedAt: iso(offset, hh, 0), meta,
  });
  if (status !== 'running') {
    finishRun({
      id, status, finishedAt: iso(offset, hh, Math.min(59, Math.round(durationMs / 1000))),
      durationMs, errorMessage, errorCode,
    });
  }
  return id;
}

/** connection_freshness heartbeat, optionally attributed to a teammate peer. */
function freshness({ accountId, platformKey, personaId, offset, hh = 10, tier, origin = 'scrape',
  outcome = 'ok', rowCount = 0, peerId = null, runId = null }) {
  recordConnectionCapture({
    accountId, platformKey, personaId,
    sourceTier: tier, sourceOrigin: origin, captureOutcome: outcome,
    rowCount, peerId, runId, nowSyncedIso: iso(offset, hh, 15),
  });
}

/** organizations row (no write-model exists for creation; 001_init.sql shape). */
function seedOrg({ id, orgName, slug }) {
  db().prepare(`
    INSERT INTO organizations (id, name, slug, created_at, updated_at, avatar_path, accent)
    VALUES (?, ?, ?, ?, ?, NULL, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, slug = excluded.slug, updated_at = excluded.updated_at
  `).run(id, orgName, slug, iso(-700, 9, 0), iso(0, 9, 0), '#3b6ef5');
  return id;
}

/**
 * Mesh control tables: the ONLY writer in production is
 * electron/team/controller.js, which mints device keys through the OS keychain
 * — unfabricatable here. These direct INSERTs mirror 032_mesh_meta.sql exactly
 * so the Team/Devices roster, the Coordination & Freshness board and
 * resolveLocalRole() all have real rows to read. `paired` still reports false
 * (it needs the device-key + secret-store session), which is itself an honest
 * state worth screenshotting.
 */
function seedMeshPeers({ orgId, selfPeerId, peers }) {
  const d = db();
  d.prepare(`
    INSERT INTO mesh_org (org_id, owner_peer_id, epoch, created_at, updated_at, payload_json)
    VALUES (?, ?, 1, ?, ?, ?)
    ON CONFLICT(org_id) DO UPDATE SET owner_peer_id = excluded.owner_peer_id, updated_at = excluded.updated_at
  `).run(orgId, selfPeerId, iso(-700, 9, 0), iso(0, 9, 0), JSON.stringify({ orgName: 'Northline Artist Management' }));

  d.prepare(`
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, schema_version, paired_at, payload_json)
    VALUES ('self', ?, ?, ?, 41, ?, '{}')
    ON CONFLICT(id) DO UPDATE SET peer_id = excluded.peer_id, org_id = excluded.org_id
  `).run(selfPeerId, orgId, peers[0].label, iso(-700, 9, 5));

  const insPeer = d.prepare(`
    INSERT INTO sync_peers
      (peer_id, org_id, device_label, schema_version, last_seen_at, first_seen_at, is_current_member, revoked_at, payload_json)
    VALUES (?, ?, ?, 41, ?, ?, ?, ?, ?)
    ON CONFLICT(peer_id) DO UPDATE SET
      device_label = excluded.device_label, last_seen_at = excluded.last_seen_at,
      is_current_member = excluded.is_current_member, revoked_at = excluded.revoked_at
  `);
  for (const p of peers) {
    insPeer.run(
      p.id, orgId, p.label, iso(p.lastSeenOffset, p.lastSeenHour ?? 9, 30),
      iso(p.firstSeenOffset ?? -640, 9, 0),
      p.revoked ? 0 : 1,
      p.revoked ? iso(p.revokedOffset ?? -30, 9, 0) : null,
      JSON.stringify({ role: p.role, person: p.person }),
    );
    setMemberRole({ orgId, peerId: p.id, role: p.role === 'admin' ? 'admin' : 'member', addedAt: iso(p.firstSeenOffset ?? -640, 9, 0) });
  }
}

// ── userData JSON stores ────────────────────────────────────────────────────

/**
 * accounts.json — the source of truth for the RAW editable roster the
 * Connections/Data screens read via accounts:list. Kept in lockstep with the
 * SQLite rows seeded above (same ids, same platform keys, same handles).
 */
function writeAccountsJson() {
  const data = {
    revision: 11,
    accounts: roster.map((a) => ({
      id: a.id,
      name: a.name,
      platforms: Object.fromEntries(a.platforms.map((p) => [p.key, {
        enabled: p.enabled !== false,
        username: p.username || '',
        url: p.url || '',
        ...(p.pageId ? { pageId: p.pageId } : {}),
      }])),
    })),
  };
  fs.writeFileSync(path.join(TARGET, 'accounts.json'), JSON.stringify(data, null, 2));
}

/**
 * settings.json — written with schemaVersion 4 + the default uiTheme so
 * migrateSettingsToV4() is a no-op at boot and no settings rewrite/corrupt
 * banner can contaminate a QA screenshot.
 */
function writeSettingsJson(extra = {}) {
  const settings = {
    schemaVersion: 4,
    _revision: 5,
    uiTheme: { mode: 'system', preset: 'indigo', customHue: null, customChroma: null, cardStyle: 'outlined' },
    ...extra,
  };
  fs.writeFileSync(path.join(TARGET, 'settings.json'), JSON.stringify(settings, null, 2));
}

// ═══════════════════════════════════════════════════════════════════════════
// Dataset: empty — bootstrap only, true first run
// ═══════════════════════════════════════════════════════════════════════════

function buildEmpty() {
  // Nothing. Migrations have run; every table is empty; no accounts.json and no
  // settings.json exist, which is exactly what a never-configured install looks
  // like. Every route must teach setup from here.
}

// ═══════════════════════════════════════════════════════════════════════════
// Dataset: indie — 1 artist, IG + Spotify, 8 sparse weeks, small honest numbers
// ═══════════════════════════════════════════════════════════════════════════

function buildIndie() {
  const artist = seedArtist({
    key: 'marisol',
    displayName: 'Marisol Vega',
    createdOffset: -70,
    platforms: [
      { key: 'instagram', username: 'marisolvega.music', url: 'https://instagram.com/marisolvega.music' },
      { key: 'spotify', username: '3kQmVbNq0Xr7', url: 'https://open.spotify.com/artist/3kQmVbNq0Xr7' },
    ],
  });

  // 8 weeks (56 days) of SPARSE capture with real, uneven gaps — the longest is
  // 9 days. This is the Honest-Gap fixture: charts must show a break, never
  // interpolate across it.
  const IG_DAYS = [-56, -55, -52, -46, -45, -38, -31, -30, -23, -16, -15, -9, -4, -1];
  const SP_DAYS = [-56, -49, -45, -31, -30, -16, -9, -2];

  // Small, honest numbers with one genuine down-week (followers CAN fall).
  const igFollowers = { '-56': 812, '-55': 814, '-52': 823, '-46': 841, '-45': 844, '-38': 869, '-31': 902, '-30': 899, '-23': 918, '-16': 947, '-15': 951, '-9': 978, '-4': 1019, '-1': 1047 };
  const igPosts = { '-56': 41, '-55': 41, '-52': 42, '-46': 43, '-45': 43, '-38': 45, '-31': 46, '-30': 46, '-23': 47, '-16': 49, '-15': 49, '-9': 50, '-4': 52, '-1': 53 };
  for (const off of IG_DAYS) {
    snapshot({
      accountId: artist.id, platformKey: 'instagram', offset: off,
      followers: igFollowers[String(off)], following: 388, totalPosts: igPosts[String(off)],
      engagementRate: rf(3.1, 6.4), avgLikes: ri(54, 118), avgComments: ri(2, 11), sampled: 12,
      // One capture is a rounded profile read (12 followers is not a real
      // precision) — exercises the provenance glyph on a sparse series.
      followersSource: off === -38 ? 'rounded' : 'exact',
    });
  }
  const spMl = { '-56': 143, '-49': 168, '-45': 171, '-31': 209, '-30': 214, '-16': 288, '-9': 331, '-2': 388 };
  for (const off of SP_DAYS) {
    snapshot({
      accountId: artist.id, platformKey: 'spotify', offset: off,
      monthlyListeners: spMl[String(off)], listeners: spMl[String(off)],
      followers: null, followersSource: 'exact',
    });
  }

  // 1 release, cumulative streams only ever growing.
  const relId = uuid('release:paper-boats');
  upsertRelease({
    id: relId, accountId: artist.id, personaId: artist.personaId,
    title: 'Paper Boats', releaseType: 'Single', releaseDate: day(-21),
    canonicalKey: 'isrc:QZZZ99360812', isrc: 'QZZZ99360812',
    payload: { label: 'self-released', artworkUrl: null },
    createdAt: iso(-24, 9, 0), updatedAt: iso(-2, 9, 0),
  });
  upsertReleaseTrack({ id: uuid('track:paper-boats'), releaseId: relId, title: 'Paper Boats', isrc: 'QZZZ99360812', trackNumber: 1, createdAt: iso(-24, 9, 0), updatedAt: iso(-2, 9, 0) });
  const streamsBy = [[-20, 96], [-16, 411], [-9, 1284], [-2, 2903]];
  for (const [off, streams] of streamsBy) {
    upsertReleaseMetricPoint({
      releaseId: relId, platformKey: 'spotify', capturedAt: iso(off, 11, 0),
      streams, saves: Math.round(streams * 0.07), playlistAdds: off === -2 ? 3 : 1,
      listeners: Math.round(streams * 0.62), source: 'passive',
    });
  }

  // 3 posts.
  const posts = [
    { extId: 'ig_paperboats_teaser', type: 'reel', caption: 'Paper Boats is out Friday 🚣 #newmusic', off: -24, likes: [61, 88, 97], comments: [4, 7, 8], views: [1204, 1988, 2110] },
    { extId: 'ig_paperboats_out', type: 'post', caption: 'Paper Boats is OUT. Thank you for every single stream.', off: -21, likes: [143, 190, 201], comments: [12, 18, 19], views: [null, null, null] },
    { extId: 'ig_studio_day', type: 'reel', caption: 'demo #2 — half a chorus and a lot of coffee ☕', off: -6, likes: [77, 104, 112], comments: [3, 6, 6], views: [1490, 2402, 2688] },
  ];
  const postIds = [];
  for (const p of posts) {
    const captureOffsets = [p.off + 1, p.off + 4, -1];
    const id = seedPost({
      accountId: artist.id, platformKey: 'instagram', extId: p.extId, type: p.type,
      caption: p.caption, publishedOffset: p.off,
      ...(p.extId === 'ig_studio_day' ? { cover: `https://example.invalid/covers/${name}/${p.extId}.jpg` } : {}),
      // engagement_rate is PERCENTAGE POINTS of (likes+comments)/views — the
      // same definition the post list derives and the post detail now renders.
      // It used to be seeded as `(likes+comments)/1000`, which produced 0.1%
      // on a post the library table correctly showed as 4.4%: a contradiction
      // manufactured by the fixture, not by the app. A views-less capture has
      // no denominator, so it honestly carries no rate.
      points: captureOffsets.map((o, i) => ({
        offset: o, likes: p.likes[i], comments: p.comments[i], views: p.views[i],
        engagementRate: p.views[i] > 0
          ? Number((((p.likes[i] + p.comments[i]) * 100) / p.views[i]).toFixed(2))
          : null,
      })),
    });
    postIds.push(id);
  }
  if (postIds[1]) {
    linkPostToRelease({
      accountId: artist.id, postId: postIds[1], releaseId: relId,
      matchType: 'exact', marker: 'Paper Boats', linkedAt: iso(-20, 9, 0),
      payload: { source: 'caption' },
    });
  }

  // Exactly one pending pitch — the smallest possible pitching surface.
  upsertPitchSubmission({
    accountId: artist.id, releaseId: relId, platformKey: 'submithub', status: 'pending',
    curatorName: 'Hollow Coast Radio', playlistName: 'Slow Sunday Folk',
    playlistUrl: 'https://open.spotify.com/playlist/1qaSlowSundayFolk',
    trackTitle: 'Paper Boats', datePitched: day(-12), credits: 1,
    pitchType: 'standard', source: 'passive',
  });

  // Two clean captures + one heartbeat per connection.
  scrapeRun({ accountId: artist.id, platformKey: 'instagram', offset: -1, hh: 10, durationMs: 5100 });
  scrapeRun({ accountId: artist.id, platformKey: 'spotify', offset: -2, hh: 11, durationMs: 2600 });
  freshness({ accountId: artist.id, platformKey: 'instagram', personaId: artist.personaId, offset: -1, hh: 10, tier: 'social', rowCount: 3 });
  freshness({ accountId: artist.id, platformKey: 'spotify', personaId: artist.personaId, offset: -2, hh: 11, tier: 'streaming', rowCount: 1 });

  createMilestone({ id: uuid('ms:paper-boats'), accountId: artist.id, date: day(-21), label: 'Paper Boats released', createdAt: iso(-21, 9, 0) });

  writeAccountsJson();
  writeSettingsJson({ userName: 'Marisol', workspaceName: 'Marisol Vega', organizationMode: false });
}

// ═══════════════════════════════════════════════════════════════════════════
// Dataset: mid — 2 artists, 5 platforms, 6 months of moderate history
// ═══════════════════════════════════════════════════════════════════════════

function buildMid() {
  const orgId = uuid('org:mid');
  seedOrg({ id: orgId, orgName: 'Two Rivers Music', slug: 'two-rivers' });

  const a = seedArtist({
    key: 'kestrel', displayName: 'Kestrel Lane', orgId, createdOffset: -240,
    platforms: [
      { key: 'instagram', username: 'kestrellane', url: 'https://instagram.com/kestrellane' },
      { key: 'tiktok', username: 'kestrellane', url: 'https://tiktok.com/@kestrellane' },
      { key: 'spotify', username: '5xTkestrel', url: 'https://open.spotify.com/artist/5xTkestrel' },
    ],
  });
  const b = seedArtist({
    key: 'novaline', displayName: 'NOVALINE', orgId, createdOffset: -240,
    platforms: [
      { key: 'youtube', username: '@novalineofficial', url: 'https://youtube.com/@novalineofficial' },
      { key: 'facebook', username: 'novalineband', pageId: 'novalineband', url: 'https://facebook.com/novalineband' },
      { key: 'spotify', username: '2bNovaline', url: 'https://open.spotify.com/artist/2bNovaline' },
    ],
  });

  // ~6 months, captured every 3 days, with two real outage gaps.
  const OFFSETS = [];
  for (let off = -183; off <= 0; off += 3) {
    if (off >= -96 && off <= -84) continue;   // 12-day scraper outage
    if (off >= -39 && off <= -33) continue;   // 6-day session expiry
    OFFSETS.push(off);
  }

  const series = (from, to, jitter) => (off) => {
    const t = (off + 183) / 183;
    return Math.round(from + (to - from) * t + (rand() - 0.5) * jitter);
  };

  const igF = series(11840, 24610, 220);
  const ttF = series(31220, 88400, 900);
  const spA = series(9120, 27350, 460);
  const ytF = series(48300, 61200, 380);
  const fbF = series(21400, 23180, 140);
  const spB = series(38200, 52900, 700);

  withTransaction(() => {
    for (const off of OFFSETS) {
      snapshot({ accountId: a.id, platformKey: 'instagram', offset: off, followers: igF(off), following: 612, totalPosts: 180 + Math.round((off + 183) / 6), engagementRate: rf(2.2, 4.8), avgLikes: ri(410, 1180), avgComments: ri(9, 61), sampled: 12, followersSource: off % 9 === 0 ? 'rounded' : 'exact' });
      snapshot({ accountId: a.id, platformKey: 'tiktok', offset: off, followers: ttF(off), following: 118, totalPosts: 96 + Math.round((off + 183) / 9), engagementRate: rf(4.4, 9.1), avgLikes: ri(2100, 9800), avgComments: ri(30, 210), avgViews: ri(24000, 190000), sampled: 12 });
      snapshot({ accountId: a.id, platformKey: 'spotify', offset: off, monthlyListeners: spA(off), listeners: spA(off), followers: null });
      snapshot({ accountId: b.id, platformKey: 'youtube', offset: off, followers: ytF(off), totalPosts: 71 + Math.round((off + 183) / 24), engagementRate: rf(1.4, 3.2), avgLikes: ri(600, 2400), avgComments: ri(20, 140), avgViews: ri(9000, 74000), sampled: 12 });
      snapshot({ accountId: b.id, platformKey: 'facebook', offset: off, followers: fbF(off), totalPosts: 240 + Math.round((off + 183) / 12), engagementRate: rf(0.6, 1.9), avgLikes: ri(80, 460), avgComments: ri(3, 38), avgViews: ri(1200, 14000), sampled: 12, followersSource: 'og_likes' });
      snapshot({ accountId: b.id, platformKey: 'spotify', offset: off, monthlyListeners: spB(off), listeners: spB(off), followers: null });
    }
  });

  // 8 releases across the two artists, cumulative streams on 2–3 platforms.
  const RELEASES = [
    { key: 'r1', artist: a, title: 'Hollow Season', type: 'EP', dateOff: -166, peak: 412000 },
    { key: 'r2', artist: a, title: 'Bright Ledge', type: 'Single', dateOff: -134, peak: 188400 },
    { key: 'r3', artist: a, title: 'Cinder', type: 'Single', dateOff: -88, peak: 96300 },
    { key: 'r4', artist: a, title: 'Undertow (feat. Ilse Rook)', type: 'Single', dateOff: -37, peak: 51200 },
    { key: 'r5', artist: b, title: 'Signal Fires', type: 'Album', dateOff: -172, peak: 903000 },
    { key: 'r6', artist: b, title: 'Neon Vernacular', type: 'Single', dateOff: -121, peak: 264000 },
    { key: 'r7', artist: b, title: 'Low Orbit', type: 'Single', dateOff: -62, peak: 141900 },
    { key: 'r8', artist: b, title: 'Quiet Machines', type: 'EP', dateOff: -14, peak: 22800 },
  ];
  const relIds = {};
  for (const r of RELEASES) {
    const id = uuid('release:' + r.key);
    relIds[r.key] = id;
    upsertRelease({
      id, accountId: r.artist.id, personaId: r.artist.personaId,
      title: r.title, releaseType: r.type, releaseDate: day(r.dateOff),
      canonicalKey: `upc:${190000000000 + (fnv1a(r.key) % 9000000000)}`,
      upc: String(190000000000 + (fnv1a(r.key) % 9000000000)),
      payload: { artworkUrl: null, label: 'Two Rivers Music' },
      createdAt: iso(r.dateOff - 3, 9, 0), updatedAt: iso(-1, 9, 0),
    });
    upsertReleaseTrack({ id: uuid('track:' + r.key), releaseId: id, title: r.title.replace(/ \(feat\..*$/, ''), isrc: `QZ${(fnv1a(r.key) % 100000000).toString().padStart(8, '0')}`, trackNumber: 1, createdAt: iso(r.dateOff, 9, 0), updatedAt: iso(-1, 9, 0) });

    const platformSplit = [['spotify', 0.62], ['apple', 0.23], ['youtube', 0.15]];
    const capOffsets = [];
    for (let off = r.dateOff; off <= 0; off += 7) capOffsets.push(off);
    for (const [pk, share] of platformSplit) {
      let carried = 0;
      for (const off of capOffsets) {
        const t = (off - r.dateOff) / Math.max(1, (0 - r.dateOff));
        // Log-ish decay curve, forced monotonic (cumulative streams never drop).
        const target = Math.round(r.peak * share * (1 - Math.exp(-3.1 * t)));
        carried = Math.max(carried, target);
        upsertReleaseMetricPoint({
          releaseId: id, platformKey: pk, capturedAt: iso(off, 12, 0),
          streams: carried, saves: Math.round(carried * 0.045),
          playlistAdds: Math.round(carried / 12000), listeners: Math.round(carried * 0.41),
          source: 'imported',
        });
      }
    }
  }
  setReleaseArtwork({ accountId: b.id, releaseId: relIds.r5, artworkUrl: 'https://example.invalid/art/signal-fires.jpg' });

  // Spotify per-release insights + geo on the two flagship releases.
  for (const [relKey, art] of [['r5', b], ['r1', a]]) {
    for (const [i, pl] of [['Fresh Finds: Indie', 41200], ['Chill Static', 18900], ['New Music Friday DE', 9400]].entries()) {
      upsertReleaseInsight({
        accountId: art.id, releaseId: relIds[relKey], platformKey: 'spotify',
        capturedAt: iso(-2, 12, 0), period: '28day', kind: 'playlist',
        label: pl[0], valueNum: pl[1], rank: i + 1, source: 'passive',
      });
    }
    for (const [code, cname, listeners] of [['US', 'United States', 41200], ['DE', 'Germany', 18400], ['GB', 'United Kingdom', 12900], ['BR', 'Brazil', 8800], ['JP', 'Japan', 4100]]) {
      upsertReleaseGeo({
        accountId: art.id, releaseId: relIds[relKey], platformKey: 'spotify',
        capturedAt: iso(-2, 12, 0), period: '28day', scope: 'country',
        code, name: cname, listeners, activeListeners: Math.round(listeners * 0.62), activePct: 62, source: 'passive',
      });
    }
  }

  // Audience: demographics / geo / sources for both artists.
  for (const art of [a, b]) {
    for (const capOff of [-62, -30, -2]) {
      const capturedAt = iso(capOff, 12, 0);
      const ages = [['18-22', 18.4], ['23-27', 27.1], ['28-34', 22.6], ['35-44', 17.2], ['45-59', 9.8], ['60+', 4.9]];
      for (const [bucket, pct] of ages) {
        upsertAudienceDemographic({ accountId: art.id, platformKey: 'spotify', capturedAt, period: '28day', dimension: 'age', bucket, pct: Number((pct + rf(-1.2, 1.2)).toFixed(1)), source: 'passive' });
      }
      for (const [bucket, pct] of [['female', 52.4], ['male', 44.1], ['non-binary', 2.1], ['not-specified', 1.4]]) {
        upsertAudienceDemographic({ accountId: art.id, platformKey: 'spotify', capturedAt, period: '28day', dimension: 'gender', bucket, pct, source: 'passive' });
      }
      for (const [code, cname, listeners] of [['US', 'United States', ri(6000, 14000)], ['GB', 'United Kingdom', ri(1800, 4200)], ['DE', 'Germany', ri(1400, 3800)], ['CA', 'Canada', ri(900, 2100)], ['AU', 'Australia', ri(600, 1500)]]) {
        upsertAudienceGeo({ accountId: art.id, platformKey: 'spotify', capturedAt, period: '28day', scope: 'country', code, name: cname, listeners, activeListeners: Math.round(listeners * 0.58), activePct: 58, source: 'passive' });
      }
      for (const [city, listeners] of [['London', ri(700, 1800)], ['Berlin', ri(600, 1500)], ['Los Angeles', ri(800, 1900)], ['São Paulo', ri(400, 1200)]]) {
        upsertAudienceGeo({ accountId: art.id, platformKey: 'spotify', capturedAt, period: '28day', scope: 'city', code: null, name: city, listeners, source: 'passive' });
      }
      for (const [src, pct] of [['Playlist', 38.2], ['Artist profile', 21.4], ['Album', 17.9], ['Search', 12.6], ['Radio', 6.1], ['Other', 3.8]]) {
        upsertAudienceSource({ accountId: art.id, platformKey: 'spotify', capturedAt, source: src, percentage: pct, sourceOrigin: 'passive' });
      }
    }
  }

  // ~44 posts across four social connections.
  const CAPTIONS = [
    'rehearsal room, take 14', 'new one coming', 'thank you {{city}} 🖤', 'behind the desk today',
    'we tracked this in one pass', 'tour dates in bio', 'this chorus took three months',
    'first listen 🎧', 'sound check', 'demo dump', 'the string session', 'album art reveal',
  ];
  const CITIES = ['Manchester', 'Leipzig', 'Portland', 'Utrecht', 'Glasgow', 'Ghent'];
  const POST_PLATFORMS = [[a, 'instagram', 'post'], [a, 'tiktok', 'reel'], [b, 'youtube', 'video'], [b, 'facebook', 'post']];
  let seq = 0;
  const midPostIds = [];
  for (const [art, pk, defType] of POST_PLATFORMS) {
    for (let n = 0; n < 11; n++) {
      seq++;
      const off = -176 + n * 16 + ri(0, 3);
      const likes = pk === 'tiktok' ? ri(1800, 24000) : ri(120, 2600);
      const id = seedPost({
        accountId: art.id, platformKey: pk, extId: `${pk}_mid_${seq}`,
        type: n % 4 === 0 ? defType : pick(['post', 'reel', 'video', 'carousel']),
        caption: pick(CAPTIONS).replace('{{city}}', pick(CITIES)),
        title: pk === 'youtube' ? `${art.name} — session ${n + 1}` : null,
        ...(pk === 'instagram' && n === 10 ? { cover: `https://example.invalid/covers/${name}/${pk}_mid_${seq}.jpg` } : {}),
        publishedOffset: off,
        points: [
          { offset: off + 1, likes: Math.round(likes * 0.55), comments: ri(2, 40), views: pk === 'facebook' ? ri(900, 9000) : ri(2000, 90000), shares: ri(0, 60), saves: ri(0, 140), engagementRate: rf(0.8, 7.4) },
          { offset: off + 7, likes: Math.round(likes * 0.86), comments: ri(4, 70), views: pk === 'facebook' ? ri(1400, 14000) : ri(4000, 160000), shares: ri(1, 90), saves: ri(2, 210), engagementRate: rf(0.8, 7.4) },
          { offset: Math.min(0, off + 21), likes, comments: ri(6, 96), views: pk === 'facebook' ? ri(1800, 19000) : ri(6000, 220000), shares: ri(2, 120), saves: ri(4, 280), engagementRate: rf(0.8, 7.4) },
        ],
      });
      if (id) midPostIds.push([art, id]);
    }
  }
  // A handful of release-linked posts so the Trace/marker surface has real edges.
  const firstFor = (art) => (midPostIds.find(([owner]) => owner.id === art.id) || [])[1];
  const aPostId = firstFor(a);
  const bPostId = firstFor(b);
  if (aPostId) linkPostToRelease({ accountId: a.id, postId: aPostId, releaseId: relIds.r1, matchType: 'exact', marker: 'Hollow Season', linkedAt: iso(-160, 9, 0) });
  if (bPostId) linkPostToRelease({ accountId: b.id, postId: bPostId, releaseId: relIds.r5, matchType: 'fuzzy', marker: 'Signal Fires', confidence: 0.5, linkedAt: iso(-150, 9, 0) });

  // Comments on two posts (comment-intelligence surface).
  upsertComments({
    accountId: a.id, platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: iso(-3, 12, 0),
    comments: [{
      id: 'ig_mid_1',
      comments: [
        { id: 'c1', user: 'ilse.rook', text: 'this bridge lives in my head rent free', date: iso(-5, 14, 0), likes: 41, replies: 2 },
        { id: 'c2', user: 'thequietmachine', text: 'when are you playing Utrecht?', date: iso(-4, 9, 0), likes: 6, replies: 1 },
        { id: 'c3', user: 'anon_listener', text: '🔥🔥🔥', date: iso(-3, 8, 0), likes: 2, replies: 0 },
      ],
    }],
    resolvePostId: () => aPostId ?? null,
  });

  // Pitching: two platforms, mixed statuses, some resolved.
  const PITCHES = [
    ['groover', 'accepted', 'Lantern Sessions', 'Indie Folk Sunrise', 'Hollow Season', -140, -132],
    ['groover', 'rejected', 'Beat Cartel', 'Nightdrive', 'Bright Ledge', -128, -120],
    ['groover', 'pending', 'Halcyon Notes', 'Slow Burn', 'Cinder', -30, null],
    ['groover', 'accepted', 'Waveform Weekly', 'Waveform Picks', 'Low Orbit', -55, -49],
    ['submithub', 'accepted', 'Static & Signal', 'Static Picks', 'Signal Fires', -160, -151],
    ['submithub', 'rejected', 'Paper Radio', 'Paper Radio Weekly', 'Neon Vernacular', -110, -104],
    ['submithub', 'pending', 'Deep Cuts Daily', 'Deep Cuts', 'Quiet Machines', -9, null],
    ['submithub', 'pending', 'Fjord FM', 'Fjord Mornings', 'Undertow (feat. Ilse Rook)', -21, null],
  ];
  for (const [pk, status, curator, playlist, track, pitchedOff, resolvedOff] of PITCHES) {
    const art = ['Hollow Season', 'Bright Ledge', 'Cinder', 'Undertow (feat. Ilse Rook)'].includes(track) ? a : b;
    upsertPitchSubmission({
      accountId: art.id, platformKey: pk, status,
      curatorName: curator, playlistName: playlist,
      playlistUrl: `https://open.spotify.com/playlist/${fnv1a(playlist).toString(16)}`,
      playlistSaves: ri(1800, 84000),
      trackTitle: track, datePitched: day(pitchedOff),
      dateResolved: resolvedOff == null ? null : day(resolvedOff),
      credits: pk === 'groover' ? 2 : 1, pitchType: 'standard', source: 'passive',
      feedback: status === 'rejected' ? 'Great production, not the right fit for this list right now.' : null,
    });
    if (status !== 'pending') {
      pitchEvent({
        accountId: art.id, platformKey: pk, trackTitle: track, playlistName: playlist,
        curatorName: curator, oldStatus: 'pending', newStatus: status,
        offset: resolvedOff, seen: 1, payload: { playlistUrl: `https://open.spotify.com/playlist/${fnv1a(playlist).toString(16)}` },
      });
    }
  }
  upsertPitchBandStats({ accountId: a.id, platformKey: 'groover', capturedAt: day(-2), feedbacks: 34, shared: 9, sharePromise: 4, contacted: 21, groovizBalance: 120, source: 'passive', payload: { responseFeed: { total: 34, captured: 34, complete: true } } });
  upsertPitchArtistStats({ accountId: b.id, platformKey: 'submithub', artistName: 'NOVALINE', songs: 6, approved: 2, approvalPct: 33.3, spentPremium: 84, spentStandard: 26, capturedAt: day(-2) });
  upsertPitchSongStats({ accountId: b.id, platformKey: 'submithub', slug: 'signal-fires', trackTitle: 'Signal Fires', artistName: 'NOVALINE', popularityScore: 62, approvedCount: 2, approvalPct: 40, capturedAt: day(-2) });
  upsertPlaylistFollowerSnapshot({ accountId: b.id, playlistUrl: 'https://open.spotify.com/playlist/staticpicks', playlistId: 'staticpicks', playlistName: 'Static Picks', followers: 84210, capturedAt: day(-30) });
  upsertPlaylistFollowerSnapshot({ accountId: b.id, playlistUrl: 'https://open.spotify.com/playlist/staticpicks', playlistId: 'staticpicks', playlistName: 'Static Picks', followers: 88940, capturedAt: day(-2) });

  // Runs + freshness + a single benign failure.
  for (const art of [a, b]) {
    for (const p of art.platforms) {
      scrapeRun({ accountId: art.id, platformKey: p.key, offset: -1, hh: 9 + (seq % 6), durationMs: ri(1800, 9400) });
      freshness({
        accountId: art.id, platformKey: p.key, personaId: art.personaId, offset: -1, hh: 9,
        tier: STREAMING_BASES.has(p.key) ? 'streaming' : 'social', rowCount: ri(1, 24),
      });
    }
  }
  scrapeRun({ accountId: a.id, platformKey: 'tiktok', offset: -4, hh: 3, status: 'failed', durationMs: 61000, errorMessage: 'Navigation timeout of 60000 ms exceeded', errorCode: 'TIMEOUT' });
  healthEvent({ source: 'scraper', errorCode: 'TIMEOUT', accountId: a.id, platformKey: 'tiktok', message: 'TikTok dashboard scrape timed out after 60s', offset: -4, hh: 3 });

  createMilestone({ id: uuid('ms:mid1'), accountId: b.id, date: day(-172), label: 'Signal Fires album release', createdAt: iso(-172, 9, 0) });
  createMilestone({ id: uuid('ms:mid2'), accountId: a.id, date: day(-88), label: 'Cinder on Fresh Finds', createdAt: iso(-88, 9, 0) });
  createMilestone({ id: uuid('ms:mid3'), accountId: a.id, date: day(-14), label: 'European support run announced', createdAt: iso(-14, 9, 0) });

  createGoal({ accountId: a.id, type: 'content_cadence', title: 'Post 3× a week', target: 3, windowUnit: 'week', windowAnchor: day(-7), platform: 'instagram', createdAt: iso(-30, 9, 0) });
  createGoal({ accountId: b.id, type: 'placement_target', title: '5 playlist placements this quarter', target: 5, windowUnit: 'month', windowAnchor: day(-30), createdAt: iso(-30, 9, 0) });

  recordExport({ id: uuid('exp:mid1'), accountId: a.id, kind: 'spreadsheet', format: 'csv', rangeLabel: 'Last 90 days', filePath: '/Users/qa/Downloads/kestrel-posts.csv', createdAt: iso(-6, 15, 0) });
  insertStreamImport({ accountId: b.id, service: 'spotify', fileHash: 'mid-spotify-1', rowCount: 812, sourceOrigin: 'imported', sourceFile: 'spotify-streams-2026-07.csv', payload: { kind: 'streams' }, createdAt: iso(-8, 15, 0) });

  writeAccountsJson();
  writeSettingsJson({ userName: 'Sam', workspaceName: 'Two Rivers Music', organizationMode: false, workspaceTimezone: 'Europe/Amsterdam' });
}

// ═══════════════════════════════════════════════════════════════════════════
// Dataset: agency — 10 artists, 5 staff, ~21 months dense, high performers
// ═══════════════════════════════════════════════════════════════════════════

const AGENCY_ARTISTS = [
  { key: 'aurelia', name: 'Aurelia Voss', tier: 0, platforms: ['instagram', 'tiktok', 'youtube', 'spotify', 'facebook', 'twitter'] },
  { key: 'blackmoth', name: 'Black Moth Assembly', tier: 0, platforms: ['instagram', 'youtube', 'spotify', 'twitter', 'soundcloud'] },
  { key: 'kaito', name: 'KAITO', tier: 0, platforms: ['instagram', 'tiktok', 'spotify', 'youtube'] },
  { key: 'marlowe', name: 'Marlowe Fen', tier: 1, platforms: ['instagram', 'tiktok', 'spotify', 'facebook', 'youtube'] },
  { key: 'sable', name: 'Sable & The Hours', tier: 1, platforms: ['instagram', 'facebook', 'spotify', 'youtube'] },
  { key: 'okapi', name: 'OKAPI', tier: 1, platforms: ['tiktok', 'instagram', 'spotify', 'soundcloud', 'twitch'] },
  { key: 'lira', name: 'Lira Sun', tier: 1, platforms: ['instagram', 'tiktok', 'spotify', 'youtube', 'twitter', 'bluesky'] },
  { key: 'northfen', name: 'North Fen', tier: 2, platforms: ['instagram', 'spotify', 'facebook', 'youtube'] },
  { key: 'cassia', name: 'Cassia Rey', tier: 2, platforms: ['instagram', 'tiktok', 'spotify', 'youtube'] },
  { key: 'vantablue', name: 'Vantablue', tier: 2, platforms: ['instagram', 'spotify', 'soundcloud', 'youtube', 'twitter'] },
];

// Peak audience by tier — tier 0 artists are genuine millions.
const TIER_PEAK = {
  0: { instagram: 8_420_000, tiktok: 12_100_000, youtube: 3_940_000, facebook: 2_180_000, twitter: 1_460_000, soundcloud: 612_000, bluesky: 184_000, twitch: 296_000, spotify: 6_280_000 },
  1: { instagram: 1_310_000, tiktok: 2_740_000, youtube: 684_000, facebook: 412_000, twitter: 268_000, soundcloud: 141_000, bluesky: 42_000, twitch: 71_000, spotify: 1_120_000 },
  2: { instagram: 214_000, tiktok: 388_000, youtube: 96_400, facebook: 71_800, twitter: 44_200, soundcloud: 28_900, bluesky: 9_400, twitch: 12_600, spotify: 176_000 },
};

const STAFF = [
  { id: 'peer_owner_hallam', label: "Rowan's MacBook Pro", person: 'Rowan Hallam', role: 'admin', lastSeenOffset: 0, lastSeenHour: 8, firstSeenOffset: -700 },
  { id: 'peer_ade_ferreira', label: "Ade's iMac", person: 'Ade Ferreira', role: 'member', lastSeenOffset: 0, lastSeenHour: 7, firstSeenOffset: -640 },
  { id: 'peer_juno_park', label: "Juno's Studio Mac mini", person: 'Juno Park', role: 'member', lastSeenOffset: -1, lastSeenHour: 21, firstSeenOffset: -540 },
  { id: 'peer_tess_okoro', label: "Tess's MacBook Air", person: 'Tess Okoro', role: 'member', lastSeenOffset: -3, lastSeenHour: 16, firstSeenOffset: -410 },
  { id: 'peer_milo_grant', label: "Milo's ThinkPad", person: 'Milo Grant', role: 'member', lastSeenOffset: -26, lastSeenHour: 11, firstSeenOffset: -300, revoked: true, revokedOffset: -24 },
];

function buildAgency() {
  const orgId = uuid('org:agency');
  seedOrg({ id: orgId, orgName: 'Northline Artist Management', slug: 'northline' });
  seedMeshPeers({ orgId, selfPeerId: STAFF[0].id, peers: STAFF });

  const artists = AGENCY_ARTISTS.map((spec) => seedArtist({
    key: spec.key, displayName: spec.name, orgId, createdOffset: -700,
    platforms: spec.platforms.map((k) => ({
      key: k,
      username: spec.key + (k === 'youtube' ? 'official' : ''),
      url: `https://${k}.invalid/${spec.key}`,
    })),
  }));
  const specByKey = Object.fromEntries(AGENCY_ARTISTS.map((s) => [s.key, s]));

  // ~21 months of history: every 2 days for the older 400 days, DAILY for the
  // most recent 240. Dense enough to strain every chart and every table.
  const OFFSETS = [];
  for (let off = -640; off < -240; off += 2) OFFSETS.push(off);
  for (let off = -240; off <= 0; off += 1) OFFSETS.push(off);

  // Deterministic per-connection growth curve: S-shaped rise to the tier peak,
  // with a small wobble and one real 5-day outage per artist.
  withTransaction(() => {
    for (const art of artists) {
      const spec = specByKey[art.key];
      const peaks = TIER_PEAK[spec.tier];
      const outageStart = -420 - (fnv1a(art.key) % 120);
      for (const p of art.platforms) {
        const base = p.key;
        const peak = peaks[base] || 50_000;
        const start = Math.round(peak * 0.34);
        const wobbleSeed = mulberry32(fnv1a('wobble/' + art.key + '/' + base));
        for (const off of OFFSETS) {
          if (off >= outageStart && off < outageStart + 5) continue; // real gap
          const t = (off + 640) / 640;
          const s = 1 / (1 + Math.exp(-6.2 * (t - 0.46)));
          const target = Math.round(start + (peak - start) * s);
          // Bounded wobble: audience can dip, but never by an implausible amount.
          const wobble = Math.round((wobbleSeed() - 0.46) * peak * 0.0016);
          const value = Math.max(1, target + wobble);
          if (STREAMING_BASES.has(base)) {
            snapshot({
              accountId: art.id, platformKey: p.key, offset: off,
              monthlyListeners: value, listeners: Math.round(value * 0.86), followers: null,
              followersSource: 'exact',
            });
          } else {
            snapshot({
              accountId: art.id, platformKey: p.key, offset: off,
              followers: value,
              following: 200 + (fnv1a(art.key + base) % 1800),
              totalPosts: 300 + Math.round((off + 640) / 4),
              engagementRate: Number((1.2 + (wobbleSeed() * 5.4)).toFixed(2)),
              avgLikes: Math.round(value * 0.021),
              avgComments: Math.round(value * 0.0007),
              avgViews: base === 'bluesky' ? null : Math.round(value * 0.34),
              sampled: 12,
              followersSource: base === 'facebook' ? 'og_likes' : (off % 37 === 0 ? 'rounded' : 'exact'),
            });
          }
        }
      }
    }
  });

  // ── Discography: 45 releases, 9-figure catalog streams ────────────────────
  const RELEASE_TITLES = [
    'Ivory Static', 'Long Weather', 'Cathedral Mouth', 'Blue Interval', 'Salt & Signal',
    'Halogen', 'The Undertow Sessions', 'Nightjar', 'Ferrous', 'Paper Cathedral',
    'Slow Combustion', 'Antenna', 'Marrow', 'Glasshouse', 'Continental Drift',
    'Low Ceiling', 'Radiant Debris', 'Tessellate', 'Wintering', 'Copper Wire',
    'Bright Arrears', 'Hollow Point', 'Semaphore', 'Tidewater', 'Grain',
    'Vermilion', 'The Quiet Part', 'Sixteen Hours', 'Cold Open', 'Pale Machine',
    'Ash Cartography', 'Neon Pastoral', 'Dead Reckoning', 'Static Bloom', 'Silt',
    'Understudy', 'Fathom', 'Aperture', 'Kindling', 'Threadbare',
    'Nocturne for Two Radios', 'Signal Decay', 'Bower', 'Anemone', 'Last Light',
  ];
  const RELEASE_PEAK_BY_TIER = { 0: [18_000_000, 62_000_000], 1: [3_400_000, 14_000_000], 2: [420_000, 2_600_000] };
  const STREAM_PLATFORMS = [['spotify', 0.58], ['apple', 0.19], ['youtube', 0.14], ['amazon', 0.06], ['pandora', 0.03]];

  const agencyReleases = [];
  let titleIdx = 0;
  for (const art of artists) {
    const spec = specByKey[art.key];
    const count = spec.tier === 0 ? 6 : (spec.tier === 1 ? 5 : 4);
    for (let n = 0; n < count; n++) {
      const title = RELEASE_TITLES[titleIdx % RELEASE_TITLES.length];
      titleIdx++;
      const key = `${art.key}:${n}`;
      const id = uuid('release:' + key);
      const dateOff = -620 + n * Math.floor(600 / count) + (fnv1a(key) % 21);
      const [lo, hi] = RELEASE_PEAK_BY_TIER[spec.tier];
      const peak = lo + (fnv1a(key) % (hi - lo));
      const type = n === 0 ? 'Album' : (n % 3 === 0 ? 'EP' : 'Single');
      upsertRelease({
        id, accountId: art.id, personaId: art.personaId,
        title, releaseType: type, releaseDate: day(dateOff),
        canonicalKey: `upc:${(fnv1a(key) % 900000000000 + 100000000000)}`,
        upc: String(fnv1a(key) % 900000000000 + 100000000000),
        payload: { label: 'Northline', artworkUrl: null },
        createdAt: iso(dateOff - 4, 9, 0), updatedAt: iso(-1, 9, 0),
      });
      agencyReleases.push({ id, key, art, title, dateOff, peak, type });
    }
  }

  withTransaction(() => {
    for (const r of agencyReleases) {
      // Weekly cumulative captures from release date to now, monotonic per platform.
      const capOffsets = [];
      for (let off = r.dateOff; off <= 0; off += 7) capOffsets.push(off);
      const span = Math.max(1, 0 - r.dateOff);
      for (const [pk, share] of STREAM_PLATFORMS) {
        let carried = 0;
        for (const off of capOffsets) {
          const t = (off - r.dateOff) / span;
          const target = Math.round(r.peak * share * (1 - Math.exp(-2.7 * t)));
          carried = Math.max(carried, target);
          upsertReleaseMetricPoint({
            releaseId: r.id, platformKey: pk, capturedAt: iso(off, 12, 0),
            streams: carried,
            saves: Math.round(carried * 0.038),
            playlistAdds: Math.round(carried / 22000),
            listeners: Math.round(carried * 0.44),
            shazams: pk === 'spotify' ? Math.round(carried / 900) : null,
            source: 'imported',
          });
        }
      }
      upsertReleaseTrack({
        id: uuid('track:' + r.key), releaseId: r.id, title: r.title,
        isrc: `US${(fnv1a(r.key) % 100000000).toString().padStart(8, '0')}`,
        trackNumber: 1, createdAt: iso(r.dateOff, 9, 0), updatedAt: iso(-1, 9, 0),
      });
    }
  });

  // Pandora source-breakdown on three flagship releases (the integrated surface).
  for (const r of agencyReleases.slice(0, 3)) {
    const common = { accountId: r.art.id, releaseId: r.id, platformKey: 'pandora', capturedAt: day(-2), period: 'lifetime', source: 'passive' };
    upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:ORGANIC', name: 'ORGANIC', category: 'ORGANIC', pct: 58.4, streams: Math.round(r.peak * 0.03 * 0.584) });
    upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:ALGORITHMIC', name: 'ALGORITHMIC', category: 'ALGORITHMIC', pct: 39.1, streams: Math.round(r.peak * 0.03 * 0.391) });
    upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:EDITORIAL', name: 'EDITORIAL', category: 'EDITORIAL', pct: 2.5, streams: Math.round(r.peak * 0.03 * 0.025) });
    upsertReleaseSource({ ...common, kind: 'source', ref: 'src:PL:88|User Playlist|ORGANIC', name: 'Late Night Drive', sourceType: 'User Playlist', category: 'ORGANIC', streams: ri(4000, 41000), pandoraId: 'PL:88' });
    upsertReleaseSource({ ...common, kind: 'source', ref: 'src:TR:1201|Song Station|ALGORITHMIC', name: r.title, sourceType: 'Song Station', category: 'ALGORITHMIC', streams: ri(9000, 88000), pandoraId: 'TR:1201' });
  }

  // Spotify per-release insights + geo for the tier-0 catalog.
  for (const r of agencyReleases.filter((x) => specByKey[x.art.key].tier === 0).slice(0, 8)) {
    const lists = [['Today’s Top Hits', ri(180000, 940000)], ['New Music Friday', ri(90000, 420000)], ['Pop Rising', ri(40000, 210000)], ['Hot Hits UK', ri(20000, 140000)]];
    lists.forEach(([label, v], i) => upsertReleaseInsight({
      accountId: r.art.id, releaseId: r.id, platformKey: 'spotify', capturedAt: iso(-2, 12, 0),
      period: '28day', kind: 'playlist', label, valueNum: v, rank: i + 1, source: 'passive',
    }));
    for (const [code, cname] of [['US', 'United States'], ['GB', 'United Kingdom'], ['DE', 'Germany'], ['BR', 'Brazil'], ['MX', 'Mexico'], ['JP', 'Japan'], ['AU', 'Australia'], ['CA', 'Canada']]) {
      const l = ri(40000, 940000);
      upsertReleaseGeo({ accountId: r.art.id, releaseId: r.id, platformKey: 'spotify', capturedAt: iso(-2, 12, 0), period: '28day', scope: 'country', code, name: cname, listeners: l, activeListeners: Math.round(l * 0.6), activePct: 60, source: 'passive' });
    }
  }

  // ── Audience: demographics / geo / sources for every artist ───────────────
  withTransaction(() => {
    for (const art of artists) {
      for (const capOff of [-180, -90, -30, -2]) {
        const capturedAt = iso(capOff, 12, 0);
        for (const [bucket, pct] of [['18-22', 21.4], ['23-27', 26.8], ['28-34', 21.1], ['35-44', 16.4], ['45-59', 9.7], ['60+', 4.6]]) {
          upsertAudienceDemographic({ accountId: art.id, platformKey: 'spotify', capturedAt, period: '28day', dimension: 'age', bucket, pct: Number((pct + rf(-1.6, 1.6)).toFixed(1)), source: 'passive' });
        }
        for (const [bucket, pct] of [['female', 49.8], ['male', 46.6], ['non-binary', 2.2], ['not-specified', 1.4]]) {
          upsertAudienceDemographic({ accountId: art.id, platformKey: 'spotify', capturedAt, period: '28day', dimension: 'gender', bucket, pct, source: 'passive' });
        }
        for (const [code, cname] of [['US', 'United States'], ['GB', 'United Kingdom'], ['DE', 'Germany'], ['BR', 'Brazil'], ['MX', 'Mexico'], ['JP', 'Japan'], ['AU', 'Australia'], ['CA', 'Canada'], ['FR', 'France'], ['NL', 'Netherlands']]) {
          const l = ri(9000, 780000);
          upsertAudienceGeo({ accountId: art.id, platformKey: 'spotify', capturedAt, period: '28day', scope: 'country', code, name: cname, listeners: l, activeListeners: Math.round(l * 0.57), activePct: 57, source: 'passive' });
        }
        for (const city of ['London', 'Los Angeles', 'Mexico City', 'São Paulo', 'Berlin', 'Sydney']) {
          upsertAudienceGeo({ accountId: art.id, platformKey: 'spotify', capturedAt, period: '28day', scope: 'city', code: null, name: city, listeners: ri(4000, 240000), source: 'passive' });
        }
        for (const [src, pct] of [['Playlist', 41.6], ['Artist profile', 19.2], ['Album', 16.4], ['Search', 12.1], ['Radio', 6.9], ['Other', 3.8]]) {
          upsertAudienceSource({ accountId: art.id, platformKey: 'spotify', capturedAt, source: src, percentage: pct, sourceOrigin: 'passive' });
        }
      }
    }
  });

  // ── Posts: 45 per artist = 450, three metric captures each ────────────────
  const AG_CAPTIONS = [
    'new single out now', 'studio diary {{n}}', 'tour announce 🖤', 'we made this at 4am',
    'thank you for 1M', 'listen with headphones', 'the one about leaving', 'live from the rehearsal room',
    'album two is finished', 'ticket link in bio', 'behind the video', 'a cappella take',
  ];
  const agencyPostIds = [];
  withTransaction(() => {
    let n = 0;
    for (const art of artists) {
      const socialKeys = art.platforms.map((p) => p.key).filter((k) => SOCIAL_BASES.has(k));
      for (let i = 0; i < 45; i++) {
        n++;
        const pk = socialKeys[i % socialKeys.length];
        const off = -630 + Math.floor(i * (620 / 45)) + (fnv1a(art.key + i) % 5);
        const tier = specByKey[art.key].tier;
        const scale = tier === 0 ? 1 : (tier === 1 ? 0.22 : 0.05);
        const likes = Math.round(ri(9000, 420000) * scale);
        const id = seedPost({
          accountId: art.id, platformKey: pk,
          extId: `${pk}_ag_${art.key}_${i}`,
          type: pk === 'tiktok' ? 'reel' : (pk === 'youtube' ? 'video' : pick(['post', 'reel', 'carousel', 'image'])),
          caption: AG_CAPTIONS[i % AG_CAPTIONS.length].replace('{{n}}', String(i + 1)),
          title: pk === 'youtube' ? `${art.name} — ${RELEASE_TITLES[i % RELEASE_TITLES.length]} (Official Video)` : null,
          ...(art.id === artists[0].id && i === 44 ? { cover: `https://example.invalid/covers/${name}/${pk}_ag_${art.key}_${i}.jpg` } : {}),
          publishedOffset: off,
          points: [
            { offset: off + 1, likes: Math.round(likes * 0.48), comments: Math.round(likes * 0.008), views: Math.round(likes * 9.4), shares: Math.round(likes * 0.012), saves: Math.round(likes * 0.03), engagementRate: rf(0.9, 8.2) },
            { offset: off + 7, likes: Math.round(likes * 0.82), comments: Math.round(likes * 0.013), views: Math.round(likes * 16.1), shares: Math.round(likes * 0.019), saves: Math.round(likes * 0.05), engagementRate: rf(0.9, 8.2) },
            { offset: Math.min(0, off + 30), likes, comments: Math.round(likes * 0.017), views: Math.round(likes * 21.6), shares: Math.round(likes * 0.024), saves: Math.round(likes * 0.062), engagementRate: rf(0.9, 8.2) },
          ],
        });
        if (id && i === 0) agencyPostIds.push({ art, id, i });
      }
      void n;
    }
  });
  // Link one post per artist to that artist's first release.
  for (const { art, id } of agencyPostIds) {
    const rel = agencyReleases.find((r) => r.art.id === art.id);
    if (rel) linkPostToRelease({ accountId: art.id, postId: id, releaseId: rel.id, matchType: 'exact', marker: rel.title, linkedAt: iso(-90, 9, 0) });
  }

  // ── Pitching: the full funnel, incl. rejections and aging pendings ────────
  const CURATORS = ['Static & Signal', 'Lantern Sessions', 'Waveform Weekly', 'Paper Radio', 'Deep Cuts Daily', 'Fjord FM', 'Nightdrive Collective', 'Halcyon Notes', 'The Quiet Hour', 'Beat Cartel', 'Vinyl Moon', 'Slow Radio', 'Cassette Futurism', 'Bright Arrears FM', 'Nocturne List'];
  const PLAYLISTS = ['Indie Folk Sunrise', 'Nightdrive', 'Waveform Picks', 'Paper Radio Weekly', 'Deep Cuts', 'Fjord Mornings', 'Slow Burn', 'Late Night Drive', 'Bedroom Pop Blueprint', 'Cinematic Ambient', 'New Alt Now', 'Chill Static'];
  const PITCH_PLATFORMS = ['groover', 'submithub', 'dailyplaylists'];

  withTransaction(() => {
    for (const art of artists) {
      const rels = agencyReleases.filter((r) => r.art.id === art.id);
      for (let i = 0; i < 30; i++) {
        const pk = PITCH_PLATFORMS[i % 3];
        const rel = rels[i % rels.length];
        const seed = fnv1a(art.key + ':pitch:' + i);
        // Funnel: ~30% accepted, ~40% rejected, ~30% still pending (a third of
        // those aged past 60 days — the "waiting too long" state).
        const bucket = seed % 10;
        const status = bucket < 3 ? 'accepted' : (bucket < 7 ? 'rejected' : 'pending');
        const pitchedOff = status === 'pending'
          ? (bucket === 9 ? -(90 + (seed % 210)) : -(3 + (seed % 40)))
          : -(40 + (seed % 500));
        const resolvedOff = status === 'pending' ? null : pitchedOff + 4 + (seed % 21);
        const curator = CURATORS[seed % CURATORS.length];
        // PD-36: `>>>`, not `>>`. `fnv1a` returns a uint32; JS `>>` coerces to
        // int32 FIRST, so any seed >= 2^31 went negative, the arithmetic shift
        // kept it negative, the modulo returned a negative index, and the lookup
        // was `undefined` — which the template below glued into
        // "undefined · 49". On the agency dataset that poisoned 127 of 300
        // `pitch_submissions` rows (42%) and 24 of 70 `pitch_status_events`,
        // and the literal string "undefined · 18" is printed in the
        // artist-facing digest draft. A defect in the evidence base, not in
        // product code — but every Pitch Desk pixel baseline inherits it, so it
        // has to be fixed BEFORE the Phase D rebuild takes its first baseline.
        // This is the only `>>` applied to fnv1a output in this file (the others
        // at :170-184 are inside fnv1a/mulberry themselves and are already
        // `>>>`).
        const playlist = PLAYLISTS[(seed >>> 3) % PLAYLISTS.length];
        upsertPitchSubmission({
          accountId: art.id, releaseId: rel.id, platformKey: pk, status,
          curatorName: curator, playlistName: `${playlist} · ${(seed % 90) + 10}`,
          playlistUrl: `https://open.spotify.com/playlist/${seed.toString(16)}`,
          playlistSaves: 1200 + (seed % 940000),
          curatorEmail: null,
          trackTitle: rel.title, datePitched: day(pitchedOff),
          dateResolved: resolvedOff == null ? null : day(resolvedOff),
          credits: pk === 'groover' ? 2 : 1, pitchType: pk === 'submithub' ? 'premium' : 'standard',
          feedback: status === 'rejected' ? 'Strong writing — not a fit for the current rotation.' : null,
          source: 'passive',
        });
        if (status !== 'pending' && i % 3 === 0) {
          pitchEvent({
            accountId: art.id, platformKey: pk, trackTitle: rel.title,
            playlistName: `${playlist} · ${(seed % 90) + 10}`, curatorName: curator,
            oldStatus: 'pending', newStatus: status, offset: resolvedOff,
            seen: resolvedOff < -14 ? 1 : 0,
            payload: { playlistUrl: `https://open.spotify.com/playlist/${seed.toString(16)}` },
          });
        }
      }
    }
  });

  for (const art of artists.slice(0, 6)) {
    upsertPitchBandStats({
      accountId: art.id, platformKey: 'groover', capturedAt: day(-2),
      feedbacks: ri(60, 480), shared: ri(12, 140), sharePromise: ri(4, 60), contacted: ri(40, 320),
      groovizBalance: ri(0, 900), source: 'passive',
      payload: { responseFeed: { total: ri(60, 480), captured: ri(40, 480), complete: art.key !== 'okapi' } },
    });
    upsertPitchArtistStats({ accountId: art.id, platformKey: 'submithub', artistName: art.name, songs: ri(6, 40), approved: ri(2, 22), approvalPct: rf(9, 61, 1), spentPremium: ri(40, 900), spentStandard: ri(10, 340), capturedAt: day(-2) });
  }
  for (const r of agencyReleases.slice(0, 14)) {
    upsertPitchSongStats({ accountId: r.art.id, platformKey: 'submithub', slug: r.key.replace(/[:]/g, '-'), trackTitle: r.title, artistName: r.art.name, popularityScore: ri(18, 94), approvedCount: ri(0, 18), approvalPct: rf(0, 72, 1), capturedAt: day(-2) });
  }
  for (const [i, art] of artists.slice(0, 5).entries()) {
    const url = `https://open.spotify.com/playlist/agency${i}`;
    for (const off of [-90, -60, -30, -14, -2]) {
      upsertPlaylistFollowerSnapshot({
        accountId: art.id, playlistUrl: url, playlistId: `agency${i}`,
        playlistName: PLAYLISTS[i], followers: 120000 + i * 40000 + (90 + off) * 320, capturedAt: day(off),
      });
    }
  }

  // ── Capture health: runs, failures, health events, teammate heartbeats ────
  const FAILURES = [
    { key: 'okapi', platform: 'twitch', code: 'AUTH_EXPIRED', msg: 'Twitch session expired — re-authenticate to resume capture', off: -6, hh: 4 },
    { key: 'kaito', platform: 'tiktok', code: 'TIMEOUT', msg: 'Navigation timeout of 60000 ms exceeded', off: -3, hh: 3 },
    { key: 'lira', platform: 'instagram', code: 'RATE_LIMITED', msg: 'Instagram returned 429 after 3 retries', off: -2, hh: 5 },
    { key: 'aurelia', platform: 'facebook', code: 'SELECTOR_DRIFT', msg: 'Follower selector no longer matches the page structure', off: -9, hh: 2 },
    { key: 'northfen', platform: 'youtube', code: 'NETWORK', msg: 'getaddrinfo ENOTFOUND studio.youtube.com', off: -12, hh: 6 },
    { key: 'vantablue', platform: 'soundcloud', code: 'AUTH_EXPIRED', msg: 'SoundCloud login required', off: -18, hh: 3 },
  ];
  const byKey = Object.fromEntries(artists.map((a) => [a.key, a]));

  // ORDER MATTERS: the successful runs are seeded FIRST, the failures after.
  // finishRun()'s AUTO-CALM acknowledges older unacknowledged failures (and
  // their health_events) for the same exact account+platform whenever a later
  // success lands — so seeding successes last would silently calm every failure
  // this fixture exists to show, and would stamp acknowledged_at with a
  // wall-clock nowIso() the fabricator cannot control.
  //
  // Successful runs + heartbeats, ATTRIBUTED ACROSS THE 5 STAFF PEERS so the
  // Coordination & Freshness board shows a real multi-teammate capture fleet.
  const activeStaff = STAFF.filter((s) => !s.revoked);
  let peerCursor = 0;
  let firstRunId = null;
  let firstRunArtist = null;
  for (const art of artists) {
    for (const p of art.platforms) {
      const staff = activeStaff[peerCursor % activeStaff.length];
      peerCursor++;
      const off = -(fnv1a(art.key + p.key) % 4);
      const runId = scrapeRun({ accountId: art.id, platformKey: p.key, offset: off, hh: 6 + (peerCursor % 12), durationMs: ri(1400, 22000) });
      if (!firstRunId) { firstRunId = runId; firstRunArtist = { art, platformKey: p.key, off }; }
      freshness({
        accountId: art.id, platformKey: p.key, personaId: art.personaId,
        offset: off, hh: 6 + (peerCursor % 12),
        tier: STREAMING_BASES.has(p.key) ? 'streaming' : 'social',
        rowCount: ri(1, 45), peerId: staff.id, runId,
      });
    }
  }
  // The revoked teammate's last heartbeats are still on the board (history is
  // never deleted) — a state the freshness lanes must render honestly.
  freshness({ accountId: byKey.vantablue.id, platformKey: 'soundcloud', personaId: byKey.vantablue.personaId, offset: -26, hh: 11, tier: 'social', rowCount: 4, peerId: STAFF[4].id, outcome: 'empty' });

  if (firstRunId && firstRunArtist) {
    insertRawResult({
      runId: firstRunId,
      accountId: firstRunArtist.art.id, platformKey: firstRunArtist.platformKey,
      rawJson: { followers: 8420001, sampled: 12, capturedBy: STAFF[0].label },
      normalizedJson: { followers: 8420001 },
      capturedAt: iso(firstRunArtist.off, 6, 30),
    });
  }

  // Failures LAST (see the AUTO-CALM note above) so they stay live on Health.
  for (const f of FAILURES) {
    const art = byKey[f.key];
    if (!art) continue;
    scrapeRun({ accountId: art.id, platformKey: f.platform, offset: f.off, hh: f.hh, status: 'failed', durationMs: ri(9000, 61000), errorMessage: f.msg, errorCode: f.code });
    healthEvent({ source: 'scraper', errorCode: f.code, accountId: art.id, platformKey: f.platform, message: f.msg, offset: f.off, hh: f.hh, acknowledged: f.off < -10, detail: { retries: 3 } });
  }
  healthEvent({ source: 'sync', errorCode: 'RELAY_UNREACHABLE', message: 'Relay unreachable for 4 consecutive attempts', offset: -5, hh: 7 });
  healthEvent({ source: 'import', errorCode: 'PARSE_FAILED', accountId: byKey.sable.id, message: 'Apple Music CSV row 412: unparseable date "31/02/2026"', offset: -21, hh: 13, acknowledged: true });

  // Milestones + goals + exports.
  const MILESTONES = [
    ['aurelia', -520, 'Signed to Northline'], ['aurelia', -310, '1M Spotify monthly listeners'],
    ['aurelia', -96, 'Festival main-stage announce'], ['blackmoth', -430, 'Album two announced'],
    ['blackmoth', -180, 'Sync placement — Netflix trailer'], ['kaito', -390, 'First arena support slot'],
    ['kaito', -120, '10M TikTok followers'], ['marlowe', -260, 'BBC Radio 1 playlist add'],
    ['sable', -340, 'European headline run'], ['okapi', -150, 'Twitch partner status'],
    ['lira', -220, 'Signed publishing deal'], ['northfen', -60, 'First 100k monthly listeners'],
    ['cassia', -45, 'Debut EP out'], ['vantablue', -30, 'Remix package released'],
  ];
  for (const [k, off, label] of MILESTONES) {
    if (!byKey[k]) continue;
    createMilestone({ id: uuid('ms:' + k + off), accountId: byKey[k].id, date: day(off), label, createdAt: iso(off, 9, 0) });
  }
  for (const art of artists.slice(0, 8)) {
    createGoal({ accountId: art.id, type: 'content_cadence', title: 'Post 4× a week', target: 4, windowUnit: 'week', windowAnchor: day(-7), platform: 'instagram', createdAt: iso(-60, 9, 0) });
  }
  for (const art of artists.slice(0, 4)) {
    createGoal({ accountId: art.id, type: 'placement_target', title: '10 placements this quarter', target: 10, windowUnit: 'month', windowAnchor: day(-30), createdAt: iso(-40, 9, 0) });
  }
  for (const [i, art] of artists.slice(0, 6).entries()) {
    recordExport({ id: uuid('exp:ag' + i), accountId: art.id, kind: i % 2 ? 'report' : 'spreadsheet', format: i % 3 ? 'csv' : 'pdf', rangeLabel: 'Last 12 months', filePath: `/Users/qa/Downloads/${art.key}-export.csv`, createdAt: iso(-i - 1, 15, 0) });
    insertStreamImport({ accountId: art.id, service: i % 2 ? 'apple' : 'spotify', fileHash: `agency-${art.key}-${i}`, rowCount: ri(200, 4200), sourceOrigin: 'imported', sourceFile: `${art.key}-streams.csv`, payload: { kind: 'streams' }, createdAt: iso(-i - 2, 15, 0) });
  }

  writeAccountsJson();
  writeSettingsJson({
    userName: 'Rowan Hallam',
    workspaceName: 'Northline Artist Management',
    organizationMode: true,
    workspaceTimezone: 'America/New_York',
    teamSyncEnabled: true,
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// Dataset: edge — hostile-but-legal strings, extreme values, degenerate series
// ═══════════════════════════════════════════════════════════════════════════

// The app must ESCAPE these, not execute or strip them. A rendered `<script>`
// tag, a broken layout, or a visibly-swallowed string is the defect.
const XSS_CURATOR = '<script>alert(1)</script>';
const XSS_PLAYLIST = '"><img src=x onerror=alert(1)>';
const XSS_CAPTION = "</p><script>alert('xss')</script><p onmouseover=\"alert(2)\">hover me";
const XSS_LABEL = '<iframe src="javascript:alert(3)"></iframe>';
const T300 = ('Ceremonial Reconstruction of a Winter Broadcast, Part Two: The Very Long Subtitle That Refuses To End And Keeps Going Past Every Reasonable Column Width Until Something In The Layout Has To Give — Extended Deluxe Anniversary Remaster Edition (Bonus Tracks)').padEnd(300, '·').slice(0, 300);
const RTL_NAME = 'محمد الشامي — عربي';
const CJK_NAME = '山田太郎とバンド';
const EMOJI_NAME = 'Zoë 🌙 Ashwood 🎧🎛️';

// DST boundaries, all in the PAST relative to ANCHOR:
//   2026-03-08 — US spring-forward (02:00→03:00 local; 02:30 does not exist)
//   2025-11-02 — US fall-back (01:00→01:00 local; 01:30 happens TWICE)
//   2026-03-29 — EU spring-forward
const DST_US_SPRING = '2026-03-08';
const DST_US_FALL = '2025-11-02';
const DST_EU_SPRING = '2026-03-29';

function buildEdge() {
  const emoji = seedArtist({
    key: 'emoji', displayName: EMOJI_NAME, createdOffset: -200,
    platforms: [
      { key: 'instagram', username: 'zoe.ashwood', url: 'https://instagram.com/zoe.ashwood' },
      { key: 'spotify', username: '0edgeZoe', url: 'https://open.spotify.com/artist/0edgeZoe' },
    ],
  });
  const rtl = seedArtist({
    key: 'rtl', displayName: RTL_NAME, createdOffset: -200,
    platforms: [
      // instagram is deliberately an ALL-GAP connection: configured, enabled,
      // never captured. Must render "never captured", not "0 followers".
      { key: 'instagram', username: 'alshami.music', url: 'https://instagram.com/alshami.music' },
      { key: 'youtube', username: '@alshami', url: 'https://youtube.com/@alshami' },
    ],
  });
  const cjk = seedArtist({
    key: 'cjk', displayName: CJK_NAME, createdOffset: -200,
    platforms: [
      { key: 'tiktok', username: 'yamadataro', url: 'https://tiktok.com/@yamadataro' },
      { key: 'spotify', username: '9edgeYamada', url: 'https://open.spotify.com/artist/9edgeYamada' },
    ],
  });
  // Two artists with the SAME display name and different ids — every switcher,
  // legend, tooltip and comparison label must disambiguate them.
  const dupA = seedArtist({
    key: 'dup-a', displayName: 'Duplicate Name', createdOffset: -200,
    platforms: [{ key: 'instagram', username: 'duplicate.a', url: 'https://instagram.com/duplicate.a' }],
  });
  const dupB = seedArtist({
    key: 'dup-b', displayName: 'Duplicate Name', createdOffset: -200,
    platforms: [{ key: 'spotify', username: 'duplicateB', url: 'https://open.spotify.com/artist/duplicateB' }],
  });

  // ── Degenerate series ────────────────────────────────────────────────────

  // (1) SINGLE-CAPTURE series: one point. No delta is computable — the UI must
  //     say so rather than render a 0% change or a one-pixel line.
  snapshot({ accountId: emoji.id, platformKey: 'instagram', offset: -14, followers: 4213, following: 301, totalPosts: 88, engagementRate: 3.4, avgLikes: 141, avgComments: 9, sampled: 12 });

  // (2) EXTREME values on one series: 0 → 1 → 9,999,999,999.
  snapshot({ accountId: emoji.id, platformKey: 'spotify', offset: -60, monthlyListeners: 0, listeners: 0, followers: null, followersSource: 'exact' });
  snapshot({ accountId: emoji.id, platformKey: 'spotify', offset: -30, monthlyListeners: 1, listeners: 1, followers: null, followersSource: 'exact' });
  snapshot({ accountId: emoji.id, platformKey: 'spotify', offset: -1, monthlyListeners: 9999999999, listeners: 9999999999, followers: null, followersSource: 'exact' });

  // (3) ALL-GAP series: rtl/instagram gets ZERO snapshots (see seedArtist above).

  // (4) NEGATIVE deltas: a genuine, sustained decline.
  const declines = [[-90, 51240], [-75, 49880], [-60, 47120], [-45, 42660], [-30, 38010], [-15, 33940], [-3, 31025]];
  for (const [off, followers] of declines) {
    snapshot({ accountId: rtl.id, platformKey: 'youtube', offset: off, followers, totalPosts: 214, engagementRate: 0.4, avgLikes: 61, avgComments: 4, avgViews: 3120, sampled: 12, followersSource: 'exact' });
  }

  // (5) DST-boundary captures. snapshot_date is the local calendar day; the
  //     scraped_at instants straddle the transition.
  snapshot({ accountId: cjk.id, platformKey: 'tiktok', snapshotDate: DST_US_SPRING, scrapedAt: `${DST_US_SPRING}T06:30:00.000Z`, offset: 0, followers: 120400, totalPosts: 310, engagementRate: 7.2, avgLikes: 8800, avgComments: 240, avgViews: 410000, sampled: 12 });
  snapshot({ accountId: cjk.id, platformKey: 'tiktok', snapshotDate: DST_US_SPRING, scrapedAt: `${DST_US_SPRING}T08:30:00.000Z`, offset: 0, followers: 120480, totalPosts: 310, engagementRate: 7.2, avgLikes: 8810, avgComments: 241, avgViews: 410900, sampled: 12 });
  snapshot({ accountId: cjk.id, platformKey: 'tiktok', snapshotDate: DST_US_FALL, scrapedAt: `${DST_US_FALL}T05:30:00.000Z`, offset: 0, followers: 96110, totalPosts: 288, engagementRate: 6.9, avgLikes: 7400, avgComments: 190, avgViews: 361000, sampled: 12 });
  snapshot({ accountId: cjk.id, platformKey: 'tiktok', snapshotDate: DST_EU_SPRING, scrapedAt: `${DST_EU_SPRING}T00:30:00.000Z`, offset: 0, followers: 128900, totalPosts: 318, engagementRate: 7.4, avgLikes: 9100, avgComments: 251, avgViews: 428000, sampled: 12 });
  // CJK Spotify: a normal-looking short series so the artist isn't all-degenerate.
  for (const [off, ml] of [[-45, 214000], [-30, 231400], [-14, 226900], [-2, 244100]]) {
    snapshot({ accountId: cjk.id, platformKey: 'spotify', offset: off, monthlyListeners: ml, listeners: ml, followers: null });
  }

  // (6) The duplicate-name pair, with values close enough to be confusable.
  for (const [off, f] of [[-30, 12040], [-14, 12310], [-2, 12588]]) {
    snapshot({ accountId: dupA.id, platformKey: 'instagram', offset: off, followers: f, totalPosts: 140, engagementRate: 2.1, avgLikes: 260, avgComments: 14, sampled: 12 });
  }
  for (const [off, ml] of [[-30, 12041], [-14, 12309], [-2, 12590]]) {
    snapshot({ accountId: dupB.id, platformKey: 'spotify', offset: off, monthlyListeners: ml, listeners: ml, followers: null });
  }

  // ── Releases: 300-char title, future-dated, and an untyped/undated one ────
  const relLong = uuid('release:long');
  upsertRelease({
    id: relLong, accountId: emoji.id, personaId: emoji.personaId,
    title: T300, releaseType: 'Album', releaseDate: day(-120),
    canonicalKey: 'isrc:XXEDGE0000001', isrc: 'XXEDGE0000001',
    payload: { label: '🌙 self-released 🌙' },
    createdAt: iso(-124, 9, 0), updatedAt: iso(-2, 9, 0),
  });
  // 0 → 1 → 9,999,999,999 cumulative streams: compact formatting under stress.
  for (const [off, streams] of [[-118, 0], [-60, 1], [-2, 9999999999]]) {
    upsertReleaseMetricPoint({ releaseId: relLong, platformKey: 'spotify', capturedAt: iso(off, 12, 0), streams, saves: streams === 0 ? 0 : Math.min(999999999, Math.round(streams * 0.02)), playlistAdds: 0, listeners: streams === 0 ? 0 : 1, source: 'imported' });
  }
  upsertReleaseTrack({ id: uuid('track:long'), releaseId: relLong, title: T300, isrc: 'XXEDGE0000001', trackNumber: 1, createdAt: iso(-124, 9, 0), updatedAt: iso(-2, 9, 0) });

  // Future-dated release: released in 45 days, zero metric points yet.
  const relFuture = uuid('release:future');
  upsertRelease({
    id: relFuture, accountId: cjk.id, personaId: cjk.personaId,
    title: '幽霊船 / Ghost Ship (先行配信)', releaseType: 'Single', releaseDate: day(45),
    canonicalKey: 'isrc:JPEDGE0000002', isrc: 'JPEDGE0000002',
    payload: { label: 'pre-save live' }, createdAt: iso(-9, 9, 0), updatedAt: iso(-1, 9, 0),
  });

  // Untyped, undated release (both nullable columns genuinely NULL).
  const relNull = uuid('release:null');
  upsertRelease({
    id: relNull, accountId: rtl.id, personaId: rtl.personaId,
    title: 'أغنية بلا تاريخ', releaseType: null, releaseDate: null,
    canonicalKey: 'title:untitled-edge-null',
    payload: {}, createdAt: iso(-300, 9, 0), updatedAt: iso(-300, 9, 0),
  });
  upsertReleaseMetricPoint({ releaseId: relNull, platformKey: 'apple', capturedAt: iso(-30, 12, 0), streams: 1, listeners: 1, source: 'imported' });

  // ── Posts: XSS-shaped, emoji, RTL, 300-char, null date, zero + huge metrics ──
  seedPost({
    accountId: emoji.id, platformKey: 'instagram', extId: 'edge_xss_caption', type: 'post',
    caption: XSS_CAPTION, title: XSS_LABEL, publishedOffset: -12,
    points: [{ offset: -11, likes: 0, comments: 0, views: 0, shares: 0, saves: 0, engagementRate: 0 }],
  });
  seedPost({
    accountId: emoji.id, platformKey: 'instagram', extId: 'edge_huge_metrics', type: 'reel',
    caption: '🎉🎊✨🔥💯🙌🎧🎸🥁🎹🎺🎻📀💿🎼🎤 all of the emoji 𝕒𝕟𝕕 𝕤𝕠𝕞𝕖 𝕞𝕒𝕥𝕙 𝕓𝕠𝕝𝕕',
    cover: `https://example.invalid/covers/${name}/edge_huge_metrics.jpg`,
    publishedOffset: -8,
    points: [{ offset: -7, likes: 9999999999, comments: 9999999999, views: 9999999999, shares: 1, saves: 0, engagementRate: 999.99 }],
  });
  seedPost({
    accountId: rtl.id, platformKey: 'youtube', extId: 'edge_rtl_caption', type: 'video',
    caption: 'هذا نص عربي طويل يُستخدم لاختبار اتجاه النص من اليمين إلى اليسار داخل الواجهة.',
    title: 'فيديو كليب رسمي — الأغنية الجديدة', publishedOffset: -20,
    points: [{ offset: -19, likes: 1, comments: 0, views: 1, engagementRate: 0.001 }],
  });
  seedPost({
    accountId: cjk.id, platformKey: 'tiktok', extId: 'edge_cjk_long', type: 'reel',
    caption: T300, publishedOffset: -16,
    points: [{ offset: -15, likes: 41200, comments: 812, views: 1904000, engagementRate: 4.2 }],
  });
  // No published_at at all — the "unknown date" bucket.
  seedPost({
    accountId: cjk.id, platformKey: 'tiktok', extId: 'edge_no_date', type: 'reel',
    caption: 'no date on this one', publishedOffset: null, publishedAt: null,
    points: [{ offset: -5, likes: 12, comments: 0, views: 480, engagementRate: 2.5 }],
  });
  // DST fall-back: the SAME local wall-clock 01:30 twice, two real instants.
  seedPost({
    accountId: cjk.id, platformKey: 'tiktok', extId: 'edge_dst_fall_1', type: 'reel',
    caption: 'posted at 01:30 (first pass, EDT)', publishedOffset: null,
    publishedAt: `${DST_US_FALL}T01:30:00.000-04:00`,
    points: [{ capturedAt: `${DST_US_FALL}T06:00:00.000Z`, likes: 220, comments: 4, views: 9100 }],
  });
  seedPost({
    accountId: cjk.id, platformKey: 'tiktok', extId: 'edge_dst_fall_2', type: 'reel',
    caption: 'posted at 01:30 (second pass, EST)', publishedOffset: null,
    publishedAt: `${DST_US_FALL}T01:30:00.000-05:00`,
    points: [{ capturedAt: `${DST_US_FALL}T07:00:00.000Z`, likes: 231, comments: 5, views: 9400 }],
  });
  // The local time that never existed (US spring-forward 02:30).
  seedPost({
    accountId: cjk.id, platformKey: 'tiktok', extId: 'edge_dst_spring', type: 'reel',
    caption: 'stamped 02:30 on spring-forward day', publishedOffset: null,
    publishedAt: `${DST_US_SPRING}T02:30:00.000-05:00`,
    points: [{ capturedAt: `${DST_US_SPRING}T09:00:00.000Z`, likes: 188, comments: 3, views: 7700 }],
  });
  // Duplicate-name artists each get a post so post lists must disambiguate too.
  seedPost({ accountId: dupA.id, platformKey: 'instagram', extId: 'edge_dup_a', type: 'post', caption: 'from the first Duplicate Name', publishedOffset: -4, points: [{ offset: -3, likes: 310, comments: 12, views: null }] });
  seedPost({ accountId: dupB.id, platformKey: 'spotify', extId: 'edge_dup_b', type: 'post', caption: 'from the second Duplicate Name', publishedOffset: -4, points: [{ offset: -3, likes: 309, comments: 12, views: null }] });

  // ── Pitching: the escaping test lives here ───────────────────────────────
  upsertPitchSubmission({
    accountId: emoji.id, releaseId: relLong, platformKey: 'submithub', status: 'accepted',
    curatorName: XSS_CURATOR, playlistName: XSS_PLAYLIST,
    playlistUrl: 'https://open.spotify.com/playlist/edgexss',
    playlistSaves: 9999999999,
    trackTitle: T300, datePitched: day(-40), dateResolved: day(-33),
    credits: 1, pitchType: 'standard', source: 'passive',
    feedback: '<b>bold feedback</b> & "quoted" \'single\' <img src=x onerror=alert(9)>',
  });
  upsertPitchSubmission({
    accountId: emoji.id, releaseId: relLong, platformKey: 'submithub', status: 'rejected',
    curatorName: RTL_NAME, playlistName: 'قائمة تشغيل عربية طويلة جدا لاختبار عرض النص',
    trackTitle: T300, datePitched: day(-38), dateResolved: day(-31),
    playlistSaves: 0, credits: 1, source: 'passive',
    feedback: 'لا يناسب القائمة حالياً.',
  });
  // Extreme aging: still pending after 400 days.
  upsertPitchSubmission({
    accountId: cjk.id, platformKey: 'groover', status: 'pending',
    curatorName: CJK_NAME, playlistName: T300,
    trackTitle: '幽霊船 / Ghost Ship (先行配信)', datePitched: day(-400),
    playlistSaves: 1, credits: 2, source: 'passive',
  });
  // Pitched today, zero saves, no playlist name at all.
  upsertPitchSubmission({
    accountId: dupA.id, platformKey: 'dailyplaylists', status: 'pending',
    curatorName: null, playlistName: null, trackTitle: 'from the first Duplicate Name',
    datePitched: day(0), playlistSaves: 0, credits: 0, source: 'passive',
  });
  pitchEvent({
    accountId: emoji.id, platformKey: 'submithub', trackTitle: T300,
    playlistName: XSS_PLAYLIST, curatorName: XSS_CURATOR,
    oldStatus: 'pending', newStatus: 'accepted', offset: -33, seen: 0,
    payload: { playlistUrl: 'https://open.spotify.com/playlist/edgexss' },
  });
  upsertPitchBandStats({ accountId: emoji.id, platformKey: 'groover', capturedAt: day(-2), feedbacks: 0, shared: 0, sharePromise: 0, contacted: 0, groovizBalance: 0, source: 'passive', payload: { responseFeed: { total: 0, captured: 0, complete: true } } });
  upsertPitchArtistStats({ accountId: emoji.id, platformKey: 'submithub', artistName: EMOJI_NAME, songs: 1, approved: 1, approvalPct: 100, spentPremium: 0, spentStandard: 0, capturedAt: day(-2) });
  upsertPlaylistFollowerSnapshot({ accountId: emoji.id, playlistUrl: 'https://open.spotify.com/playlist/edgexss', playlistId: 'edgexss', playlistName: XSS_PLAYLIST, followers: 9999999999, capturedAt: day(-2) });

  // ── Milestones / goals / health / runs with hostile strings ──────────────
  createMilestone({ id: uuid('ms:edge1'), accountId: emoji.id, date: day(-120), label: XSS_LABEL, createdAt: iso(-120, 9, 0) });
  createMilestone({ id: uuid('ms:edge2'), accountId: cjk.id, date: day(45), label: '幽霊船 リリース 🎏 (future-dated milestone)', createdAt: iso(-9, 9, 0) });
  createMilestone({ id: uuid('ms:edge3'), accountId: rtl.id, date: day(-90), label: T300, createdAt: iso(-90, 9, 0) });

  createGoal({ accountId: emoji.id, type: 'content_cadence', title: 'Post 1× a week', target: 1, windowUnit: 'week', windowAnchor: day(-7), platform: 'instagram', createdAt: iso(-20, 9, 0) });
  createGoal({ accountId: cjk.id, type: 'placement_target', title: XSS_LABEL, target: 999999, windowUnit: 'month', windowAnchor: day(-30), createdAt: iso(-20, 9, 0) });

  // ANSI escapes in a health message — stripAnsi must eat them, and the residual
  // markup must still render escaped.
  healthEvent({
    source: 'scraper', errorCode: 'SELECTOR_DRIFT', accountId: rtl.id, platformKey: 'instagram',
    message: '\u001b[31mERROR\u001b[0m selector `<div class="x">` no longer matches <script>alert(4)</script>',
    offset: -2, hh: 4, detail: { selector: '<div class="x">' },
  });
  healthEvent({ source: 'import', errorCode: 'PARSE_FAILED', accountId: emoji.id, message: T300, offset: -6, hh: 9 });
  healthEvent({ source: 'sync', errorCode: 'RELAY_UNREACHABLE', message: null, offset: -11, hh: 22, acknowledged: true });

  scrapeRun({ accountId: rtl.id, platformKey: 'instagram', offset: -2, hh: 4, status: 'failed', durationMs: 61000, errorMessage: '<script>alert(5)</script> timed out', errorCode: 'SELECTOR_DRIFT' });
  scrapeRun({ accountId: emoji.id, platformKey: 'spotify', offset: -1, hh: 11, status: 'success', durationMs: 0 });
  scrapeRun({ accountId: cjk.id, platformKey: 'tiktok', offset: -1, hh: 2, status: 'cancelled', durationMs: 12000 });
  // A run left RUNNING — the in-flight state, which must not read as complete.
  insertRun({ id: uuid('run:edge:stuck'), accountId: dupB.id, platformKey: 'spotify', runType: 'history', status: 'running', startedAt: iso(-1, 23, 45), meta: { note: 'left in flight on purpose' } });

  freshness({ accountId: emoji.id, platformKey: 'spotify', personaId: emoji.personaId, offset: -1, hh: 11, tier: 'streaming', rowCount: 0, outcome: 'empty' });
  freshness({ accountId: rtl.id, platformKey: 'youtube', personaId: rtl.personaId, offset: -3, hh: 9, tier: 'social', rowCount: 1 });
  freshness({ accountId: cjk.id, platformKey: 'tiktok', personaId: cjk.personaId, offset: -1, hh: 2, tier: 'social', rowCount: 0, outcome: 'error' });
  // rtl/instagram deliberately gets NO heartbeat — the never-captured lane.

  recordExport({ id: uuid('exp:edge'), accountId: emoji.id, kind: 'spreadsheet', format: 'csv', rangeLabel: XSS_LABEL, filePath: '/Users/qa/Downloads/<script>alert(6)</script>.csv', createdAt: iso(-2, 15, 0) });

  writeAccountsJson();
  writeSettingsJson({ userName: EMOJI_NAME, workspaceName: '𝔈𝔡𝔤𝔢 🧪 Workspace <b>', organizationMode: false });
}

// ═══════════════════════════════════════════════════════════════════════════
// Run
// ═══════════════════════════════════════════════════════════════════════════

const BUILDERS = { empty: buildEmpty, indie: buildIndie, mid: buildMid, agency: buildAgency, edge: buildEdge };

/**
 * Determinism safety net for the two acknowledgement clocks the write-models
 * stamp themselves.
 *
 * finishRun()'s AUTO-CALM path sets scrape_runs.acknowledged_at and
 * health_events.acknowledged_at from the run's own finished_at / nowIso()
 * whenever a success supersedes an earlier failure. The dataset builders are
 * ordered so that path is not exercised, but a future edit could reintroduce it
 * and the drift would be invisible (a differing timestamp inside an otherwise
 * identical dataset). Re-derive every non-null acknowledgement from the row's
 * own anchored event time instead: acknowledged one day after it happened.
 */
function normalizeAckClocks() {
  const d = db();
  const plusOneDay = (isoStr) => {
    const t = Date.parse(isoStr);
    return Number.isFinite(t) ? new Date(t + DAY_MS).toISOString() : iso(0, 9, 0);
  };
  for (const row of d.prepare('SELECT id, occurred_at FROM health_events WHERE acknowledged_at IS NOT NULL').all()) {
    d.prepare('UPDATE health_events SET acknowledged_at = ? WHERE id = ?').run(plusOneDay(row.occurred_at), row.id);
  }
  for (const row of d.prepare('SELECT id, started_at, finished_at FROM scrape_runs WHERE acknowledged_at IS NOT NULL').all()) {
    d.prepare('UPDATE scrape_runs SET acknowledged_at = ? WHERE id = ?').run(plusOneDay(row.finished_at || row.started_at), row.id);
  }
}

const started = process.hrtime.bigint();
bootstrap(); // → <TARGET>/fanmetrics.sqlite, all migrations applied
BUILDERS[name]();
normalizeAckClocks();

// Row-count census over every non-empty table + the SQLite integrity check.
const quick = db().prepare('PRAGMA quick_check').get();
const integrity = quick ? (quick.quick_check || Object.values(quick)[0]) : 'unknown';
const tables = db().prepare(
  "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
).all().map((r) => r.name);
const counts = {};
let totalRows = 0;
for (const t of tables) {
  const row = db().prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get();
  const n = Number(row && row.n) || 0;
  totalRows += n;
  if (n > 0) counts[t] = n;
}
const coveredPosts = db().prepare(`
  SELECT COUNT(*) AS n
  FROM posts
  WHERE json_extract(payload_json, '$.cover') IS NOT NULL
    AND json_extract(payload_json, '$.cover') <> ''
`).get().n;

checkpointDatabase('TRUNCATE'); // fold the WAL so the dir is one self-contained file
closeDatabase();

const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
const dbPath = path.join(TARGET, 'fanmetrics.sqlite');
const summary = {
  dataset: name,
  dir: TARGET,
  anchor: ANCHOR,
  integrity,
  artists: roster.length,
  tablesWithRows: Object.keys(counts).length,
  totalRows,
  coveredPosts,
  dbBytes: fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0,
  elapsedMs: Math.round(elapsedMs),
  counts,
};
console.log('FABRICATE_OK ' + JSON.stringify(summary));
