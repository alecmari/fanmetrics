'use strict';

// Sync-import orchestrator (3.5 — Dashboard Sync S4).
//
// Ingests the normalized bring-your-own-session payload (see
// docs/release-3.5/sync-extension-framework.md §C) produced by the Chrome-extension
// collectors (or the spotify-capture bookmarklet) and writes it through the same
// preview->commit + idempotency machinery as the CSV importer, REUSING the release /
// audience / pitch write-models.
//
//   buildSyncPreview(accountId, payload, opts?):
//     Hashes the payload, diffs against existing DB state, stages a token. Returns
//     { ok:true, detected:{platform, kind}, preview:{...counts}, token } or { error }.
//     If this EXACT payload was already imported (by content hash) the counts land in
//     noops and token === null (commit would be a no-op).
//
//   commitSyncImport(accountId, token, opts?):
//     Applies a staged token. Called from ipc-handlers inside withLock(LOCK_RELEASES).
//     Returns { ok:true, imported, updated, skipped, errors } or { ok:false, errors }.
//
// Provenance is 'extension'. Idempotent: stream_imports.file_hash (content hash) +
// insert-only release_metric_points + latest-wins audience/pitch upserts mean
// re-importing the same payload never duplicates rows.

const crypto = require('crypto');

const {
  upsertRelease,
  upsertReleaseMetricPoint,
  insertStreamImport,
  findStreamImportByHash,
  buildReleaseKey,
  isReleaseTombstoned,
  addReleaseAdamIds,
  upsertReleaseGeo,
  upsertReleaseInsight,
  upsertReleaseSource,
} = require('../v2/write-models/releases');
const { upsertAudienceDemographic, upsertAudienceGeo, upsertAudienceSource } = require('../v2/write-models/audience');
const { upsertPitchSubmission, recordPitchStatusEvent, countExistingPitches, upsertPitchSongStats, upsertPitchArtistStats, upsertPitchBandStats, findPitchTwinTarget } = require('../v2/write-models/pitches');
const { upsertAmazonAlbumPitch } = require('../v2/write-models/amazon-pitches');
const { getDbSafe } = require('../v2/db/helpers/db-safe');
const { artistBelongsToAccount } = require('../shared/artist-match');
const { withTransaction } = require('../v2/db');
const { recordConnectionCapture } = require('../v2/write-models/connection-freshness');
const { upsertDailySnapshot } = require('../v2/write-models/snapshots');
// optimize-16 U22: tagged-only capture data (Apple milestones / placements /
// Shazam / albums; Spotify per-song geo / stats / lifetime) → migration 057.
// optimize-16 D6 (2026-09-27, migration 061): figures captures already carry
// that the import used to drop — account windows, age×gender, Amazon source
// window, per-song 28-day saves, Daily Playlists playlist sizes.
const {
  persistCaptureExtras, captureExtrasCounts, hasCaptureExtras, taggedWindowMap,
  persistHeldFigures, heldFiguresCounts, amazonSourcesWindow, persistDpPlaylistSizes,
} = require('./capture-extras');
const { upsertReleaseSaves28d } = require('../v2/write-models/held-capture-figures');
const { normalizeQuality } = require('../capture/run-quality');

// ---- Token store (in-process, per-session) — mirrors csv-import ------------
const PENDING = new Map();
const TOKEN_TTL_MS = 60 * 60 * 1000;

function storeToken(payload) {
  const token = crypto.randomUUID();
  PENDING.set(token, { ...payload, expiresAt: Date.now() + TOKEN_TTL_MS });
  return token;
}
function resolveToken(token) {
  if (!token) return null;
  const entry = PENDING.get(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) { PENDING.delete(token); return null; }
  return entry;
}

// ---- Helpers ---------------------------------------------------------------

function numOrNull(v) { return (v === null || v === undefined || v === '') ? null : Number(v); }

// Stable stringify (sorted keys, recursive) so the content hash is deterministic
// regardless of key insertion order — that hash is the re-import idempotency key.
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
// C12 (1.9): a capture's run quality rides on the payload as `quality` and is
// stored on the ledger row, but it is NOT captured data: it carries the run's
// clock, so hashing it would give the same captured data a new hash on every
// run and break re-import idempotency. The top-level `quality` key is left out
// WITHOUT reading its value (a malformed one may be cyclic, huge or throw), so
// the same data has exactly the hash it had on 1.8.3.
// The copy has no prototype and every key is defined, not assigned, so an own
// "__proto__" key (JSON.parse makes one) is copied as a key, exactly as
// stableStringify sees it on the original (Object.keys + value[k]).
function withoutRunQuality(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  if (!Object.prototype.hasOwnProperty.call(payload, 'quality')) return payload;
  const out = Object.create(null);
  for (const k of Object.keys(payload)) {
    if (k !== 'quality') Object.defineProperty(out, k, { value: payload[k], enumerable: true, writable: true, configurable: true });
  }
  return out;
}
function hashPayload(payload) {
  return crypto.createHash('sha256').update(stableStringify(withoutRunQuality(payload))).digest('hex');
}

// C12: the run quality to store on the ledger row, read through the guard
// (electron/capture/run-quality.js normalizeQuality): anything that is not an
// object with v === 1 is stored as null. `undefined` when the payload has no
// `quality` key at all (an extension or older payload), so its row is written
// exactly as before. Never throws.
function stagedRunQuality(data) {
  try {
    if (!data || typeof data !== 'object' || !Object.prototype.hasOwnProperty.call(data, 'quality')) return undefined;
    return normalizeQuality(data.quality);
  } catch (_) {
    return null;
  }
}

function detectKind(payload) {
  if (payload && payload.kind) return payload.kind;
  if (payload && Array.isArray(payload.submissions)) return 'pitching';
  return 'streaming';
}

function _freshnessOrigin(data) {
  const raw = String(data && (data.source_origin || data.sourceOrigin) || '').toLowerCase();
  if (raw === 'api' || raw === 'passive') return raw;
  return 'imported';
}

function _recordCommitFreshness({ accountId, kind, platform, data, imported, updated, skipped, errors, capturedAtIso = null }) {
  const sourceTier = kind === 'pitching' ? 'pitching' : 'streaming';
  const rowCount = Number(imported || 0) + Number(updated || 0);
  const captureOutcome = errors && errors.length && rowCount === 0
    ? 'error'
    : (rowCount > 0 ? 'ok' : 'empty');
  recordConnectionCapture({
    accountId,
    platformKey: platform,
    basePlatform: platform,
    sourceTier,
    sourceOrigin: _freshnessOrigin(data),
    captureOutcome,
    // rowCount must equal the imported+updated count the outcome was derived
    // from: an 'empty' beat always carries rowCount 0. Do NOT fall back to
    // `skipped` — a skipped-all import is 'empty', not a positive capture.
    rowCount,
    // 1.9 C7: a held run saved later is stamped with when it was captured.
    // Absent: the write model's synced clock, exactly as before.
    ...(capturedAtIso ? { nowSyncedIso: capturedAtIso } : {}),
  });
}

// U13a (2026-09-24) — PROV-2 warning hygiene only (no write is affected).
// True when release `r` is an Apple-style collection title ("Song - Single",
// "Song - EP") with no plays, whose base title is ALSO a release in the same
// payload. Such a row is the album/single wrapper, not a windowed song.
const _COLLECTION_SUFFIX = /\s+-\s+(single|ep)\s*$/i;
function _isCollectionSuffixDuplicate(r, releases) {
  const title = r && typeof r.title === 'string' ? r.title : '';
  if (!_COLLECTION_SUFFIX.test(title)) return false;
  const plays = r.signals && r.signals.plays;
  if (plays != null) return false;
  const base = title.replace(_COLLECTION_SUFFIX, '').trim().toLowerCase();
  if (!base) return false;
  return Array.isArray(releases) && releases.some((o) => o && o !== r
    && typeof o.title === 'string' && o.title.trim().toLowerCase() === base);
}

// demographics { gender:{male:55,...}, age:{'18-24':24,...} } -> flat rows.
// Each bucket value may be a number (pct) or an object { pct, listeners }.
function demographicRows(demographics) {
  const rows = [];
  if (!demographics || typeof demographics !== 'object') return rows;
  for (const dimension of Object.keys(demographics)) {
    const buckets = demographics[dimension];
    if (!buckets || typeof buckets !== 'object') continue;
    for (const bucket of Object.keys(buckets)) {
      const v = buckets[bucket];
      if (v && typeof v === 'object') {
        rows.push({ dimension, bucket, pct: numOrNull(v.pct), listeners: numOrNull(v.listeners) });
      } else {
        rows.push({ dimension, bucket, pct: numOrNull(v), listeners: null });
      }
    }
  }
  return rows;
}
function sourceRows(sources) {
  const rows = [];
  if (!sources || typeof sources !== 'object') return rows;
  for (const s of (sources.streamSources || [])) {
    if (!s) continue;
    // Canonical shape is {source, percentage} (capture shapers, manual entry)
    // matching the audience_sources columns `source` (TEXT) / `percentage`
    // (REAL). The legacy {name, streams} shape (old extension collectors) is
    // still tolerated: `name` maps to `source`, but `streams` is an absolute
    // count, not a percentage, so percentage stays null for those rows.
    const sourceName = s.source || s.name || null;
    if (!sourceName) continue;
    const pct = s.percentage !== undefined ? numOrNull(s.percentage) : null;
    rows.push({ source: sourceName, percentage: pct });
  }
  return rows;
}
// Flatten a Pandora per-track source breakdown (releases[].signals.sourceBreakdown,
// keyed by window → { categories[], topSources[] }) into release_sources rows.
// TWO kinds: 'category' (the ALGORITHMIC/EDITORIAL/ORGANIC donut slice, carrying
// pct) and 'source' (a named top source within a category). `ref` is the
// within-(release,period) UNIQUE discriminator — name alone is not unique (the
// same artist station appears as My Artist Station / All Tracks / Top Tracks).
// Pandora-only; no-op for every other platform (which never set sourceBreakdown).
function releaseSourceRows(sourceBreakdown) {
  const rows = [];
  if (!sourceBreakdown || typeof sourceBreakdown !== 'object') return rows;
  for (const period of Object.keys(sourceBreakdown)) {
    const win = sourceBreakdown[period];
    if (!win || typeof win !== 'object') continue;
    for (const c of (Array.isArray(win.categories) ? win.categories : [])) {
      const category = c && typeof c.category === 'string' ? c.category : null;
      if (!category) continue;
      rows.push({
        period, kind: 'category', ref: `cat:${category}`, name: category, category,
        sourceType: null, pct: numOrNull(c.percentage), streams: numOrNull(c.spins),
        thumbs: numOrNull(c.thumbsUp), listeners: numOrNull(c.uniqueListeners), pandoraId: null,
        payload: {},
      });
    }
    for (const s of (Array.isArray(win.topSources) ? win.topSources : [])) {
      const name = s && typeof s.name === 'string' ? s.name : null;
      if (!name) continue;
      const sourceType = s.uiSourceType || s.sourceType || null;
      const pid = s.pandoraId || null;
      rows.push({
        // category IS part of the discriminator: the same source can appear under
        // more than one category (algorithmic vs organic) and must not collide.
        period, kind: 'source', ref: `src:${pid || name}|${sourceType || ''}|${s.category || ''}`, name,
        category: s.category || null, sourceType, pct: null, streams: numOrNull(s.spins),
        thumbs: numOrNull(s.thumbsUp), listeners: numOrNull(s.uniqueListeners), pandoraId: pid,
        payload: s.shareableUrl ? { shareableUrl: s.shareableUrl } : {},
      });
    }
  }
  return rows;
}
function geoRows(geo) {
  const rows = [];
  if (!geo || typeof geo !== 'object') return rows;
  for (const c of (geo.countries || [])) {
    // Pandora ZIP3 rows carry the platform-wide denominator (pandoraZip3Total) that
    // the over/under-index colouring needs — preserve it in payload_json (the
    // audience_geo columns have no slot for it). Undefined for every other platform.
    const pz = (c.signals && c.signals.pandoraZip3Total != null) ? c.signals.pandoraZip3Total : undefined;
    rows.push({ scope: 'country', code: c.code || null, name: c.name, region: null,
      listeners: numOrNull(c.listeners), activeListeners: numOrNull(c.activeListeners), activePct: numOrNull(c.activePct),
      payload: pz !== undefined ? { pandoraZip3Total: pz } : undefined });
  }
  for (const c of (geo.cities || [])) {
    // CityGeo contract (contract.js §CityGeo) uses `country` for the ISO-2 code,
    // NOT `code`. Accept both: `c.code` (alternative/legacy shape) and `c.country`
    // (the real collector output from _parseLocationJson/top-cities geography[]).
    // Without this fallback the city ISO-2 is silently dropped (S4A-VAL-2).
    rows.push({ scope: 'city', code: c.code || c.country || null, name: c.name, region: c.region || null,
      listeners: numOrNull(c.listeners), activeListeners: numOrNull(c.activeListeners), activePct: numOrNull(c.activePct) });
  }
  return rows.filter(r => r.name); // name is required by upsertAudienceGeo
}
// HARD-011: group geo rows by their OWN capture window when the shaper
// provided a per-window bucket (payload.signals.tagged.geoByWindow —
// currently Amazon only, keyed by window label -> {countries, cities});
// otherwise fall back to the flat legacy `geo` blob under ONE label
// (`fallbackPeriod`, the caller's top-level period — unchanged behavior for
// every platform that doesn't emit a per-window map). Used by both the
// preview counters and the commit writer so their counts never diverge.
//
// Without this, every windowed geo block collapses into a single untagged
// bucket stamped with the ACCOUNT SCALAR's window — the confirmed bug: a
// last_7_days-labelled audience_geo row summed 534 listeners (the true
// lifetime country list) while the true last_7_days account scalar for that
// same account/date was 19. audience_geo's UNIQUE key already includes
// `period` (migration 052 — ST-21), so distinct real windows coexist as
// distinct rows with no schema change required here.
//
// U21 (2026-09-24 optimize-16): per-SCOPE window tags. The Apple shaper picks
// countries and cities from independently chosen windows (countries prefer
// `ltd`, COUNTRY_WINDOW_PREF) and says which in
// signals.tagged.countriesWindow / citiesWindow. When either tag is present
// the flat `geo` blob is split by scope and each scope is stamped with ITS
// window; an untagged scope keeps the caller's `fallbackPeriod` (the old
// behaviour). `windowFromTag` tells the commit writer which groups fell back
// so it can log it. Before this, all 1,053 Apple country rows were stamped
// with the account block's window (`l28`).
function _taggedWindow(tagged, key) {
  const v = tagged && typeof tagged === 'object' ? tagged[key] : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  // Store G (2026-09-24 optimize-16): a tag whose value is literally 'unknown'
  // is not a window label — treat it exactly like a missing tag so the row
  // falls back to the account's window instead of being stamped 'unknown'.
  if (!s || s.toLowerCase() === 'unknown') return null;
  return /^[A-Za-z0-9_-]{1,32}$/.test(s) ? s : null;
}
function geoRowGroups(data, fallbackPeriod) {
  const tagged = data && data.signals && data.signals.tagged;
  const byWindow = tagged && tagged.geoByWindow;
  if (byWindow && typeof byWindow === 'object' && Object.keys(byWindow).length) {
    return Object.keys(byWindow).map((label) => ({ period: label, rows: geoRows(byWindow[label]), windowFromTag: true }));
  }
  const flat = geoRows(data && data.geo);
  const countriesWin = _taggedWindow(tagged, 'countriesWindow');
  const citiesWin = _taggedWindow(tagged, 'citiesWindow');
  if (!countriesWin && !citiesWin) {
    return [{ period: fallbackPeriod, rows: flat, windowFromTag: false }];
  }
  return [
    { period: countriesWin || fallbackPeriod, rows: flat.filter((r) => r.scope === 'country'), windowFromTag: !!countriesWin },
    { period: citiesWin || fallbackPeriod, rows: flat.filter((r) => r.scope !== 'country'), windowFromTag: !!citiesWin },
  ];
}
// Flatten the per-song geo payload (payload.releaseGeo.byAdamId) into named
// country/city rows, for preview counts + the empty-harvest guard. Mirrors
// geoRows' name-required filter (release_geo.name is NOT NULL).
function songGeoRows(releaseGeo) {
  const rows = [];
  const byAdamId = releaseGeo && typeof releaseGeo === 'object' ? releaseGeo.byAdamId : null;
  if (!byAdamId || typeof byAdamId !== 'object') return rows;
  for (const adamId of Object.keys(byAdamId)) {
    const perPeriod = byAdamId[adamId] || {};
    for (const period of Object.keys(perPeriod)) {
      const slice = perPeriod[period] || {};
      for (const c of (slice.countries || [])) if (c && c.name) rows.push({ adamId, period, scope: 'country', ...c });
      for (const c of (slice.cities || [])) if (c && c.name) rows.push({ adamId, period, scope: 'city', ...c });
    }
  }
  return rows;
}

// Flatten the per-release insight rows (release_insights, migration 018) that the
// Spotify capture attaches to each release entry: playlist placements (per window),
// per-song source-of-streams, and per-release engagement metrics. Used for preview
// counts; mirrors the commit loop's enumeration so preview/commit counts align.
// Spotify-only — other platforms never carry these fields, so this is a no-op.
function releaseInsightRows(releases, platform) {
  const rows = [];
  if (platform !== 'spotify' || !Array.isArray(releases)) return rows;
  for (const r of releases) {
    const plByWindow = r && r.playlistsByWindow;
    if (plByWindow && typeof plByWindow === 'object') {
      for (const per of Object.keys(plByWindow)) {
        for (const p of ((plByWindow[per] && plByWindow[per].playlists) || [])) {
          if (p && p.name) rows.push({ kind: 'playlist', label: p.name, period: per });
        }
      }
    }
    for (const s of ((r && r.sourceOfStreams) || [])) {
      if (s && s.source) rows.push({ kind: 'source', label: s.source });
    }
    const eng = r && r.engagement;
    if (eng) {
      if (eng.mal != null) rows.push({ kind: 'engagement', label: 'mal' });
      if (eng.intentional != null) rows.push({ kind: 'engagement', label: 'intentional' });
      if (eng.intentionalPct != null) rows.push({ kind: 'engagement', label: 'intentionalPct' });
    }
  }
  return rows;
}

// AMAZON-ONLY: editorial album-pitch rows from signals.pitchAlbums that carry an
// album identity (ASIN or title). Mirrors the amazon-pitches write-model identity
// guard so preview counts match commit. Returns [] for non-amazon payloads or when
// no pitch ledger was captured.
function amazonPitchRows(payload) {
  if (!payload || payload.platform !== 'amazon') return [];
  const list = (payload.signals && Array.isArray(payload.signals.pitchAlbums)) ? payload.signals.pitchAlbums : [];
  return list.filter((p) => p && (
    (p.albumAsin != null && String(p.albumAsin).trim() !== '') ||
    (p.albumTitle != null && String(p.albumTitle).trim() !== '')
  ));
}

function validate(accountId, payload) {
  if (!accountId) return 'accountId required';
  if (!payload || typeof payload !== 'object') return 'payload must be an object';
  if (!payload.platform) return 'payload.platform required';
  if (!payload.capturedAt) return 'payload.capturedAt required (idempotency key)';
  return null;
}

function buildSyncPreview(accountId, payload, _opts) {
  const err = validate(accountId, payload);
  if (err) return { error: err };

  const kind = detectKind(payload);

  // Empty-harvest guard: reject payloads that captured nothing useful.
  // No stream_imports row is written and no token is issued for an empty harvest.
  if (kind === 'pitching') {
    const subs = payload.submissions || [];
    if (subs.length === 0) {
      return { error: 'Empty harvest — nothing was captured from the dashboard. Keep the tab open and visible, then retry.' };
    }
  } else {
    // Streaming: reject when ALL of releases, demographics, geo, sources (and, for
    // amazon, the album-pitch ledger) are empty. amazonPitchRows() returns [] for
    // every non-amazon payload, so this never changes other platforms' behavior —
    // it just stops a pitch-bearing amazon capture from being mislabeled "empty".
    const hasReleases      = Array.isArray(payload.releases) && payload.releases.length > 0;
    const hasDemographics  = demographicRows(payload.demographics).length > 0;
    // geoRowGroups (not the flat geoRows) so a capture whose ONLY country
    // data landed under a per-window bucket (geoByWindow) — e.g. the primary
    // window itself never observed a topCountries block — is not mistaken
    // for an empty harvest.
    const hasGeo           = geoRowGroups(payload, null).some((g) => g.rows.length > 0);
    const hasSources       = sourceRows(payload.sources).length > 0;
    const hasSongGeo       = songGeoRows(payload.releaseGeo).length > 0;
    const hasAmazonPitches = amazonPitchRows(payload).length > 0;
    // U22: a capture whose only readings were milestone cards, radio spins,
    // Shazam counts or a song page's own stats is not an empty harvest.
    const hasExtras        = hasCaptureExtras(payload, payload.platform);
    if (!hasReleases && !hasDemographics && !hasGeo && !hasSources && !hasSongGeo && !hasAmazonPitches && !hasExtras) {
      return { error: 'Empty harvest — nothing was captured from the dashboard. Keep the tab open and visible, then retry.' };
    }
  }

  const platform = payload.platform;
  const capturedAt = payload.capturedAt;
  const period = (payload.period && payload.period.label) || (typeof payload.period === 'string' ? payload.period : null);
  const fileHash = hashPayload(payload);

  // ATTRIBUTION GUARD (3.6): a capture carries the dashboard's own artist
  // identity (payload.artistRef.name / payload.artistName). When it names a
  // DIFFERENT artist than the target account, importing it would silently
  // attribute someone else's catalog/pitches to this artist — the exact bug
  // that filled Elias's playlisting with other artists' songs. Block the whole
  // payload with an explanation; per-row filtering below handles multi-artist
  // pitching dashboards whose rows are individually tagged.
  const previewWarnings = [];
  {
    const payloadArtist = (payload.artistRef && payload.artistRef.name) || payload.artistName || null;
    const gdb = getDbSafe();
    if (payloadArtist && gdb && !artistBelongsToAccount(gdb, accountId, payloadArtist)) {
      const acc = gdb.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId);
      return {
        error: `This capture belongs to "${payloadArtist}" — the active artist is ` +
               `"${(acc && acc.name) || accountId}". Switch artists (or open the right ` +
               `dashboard profile) and collect again. Nothing was imported.`,
        attributionMismatch: { payloadArtist, accountId },
      };
    }
    // G2: _artistUnverified (band name couldn't be read) is no longer a hard block.
    // Proceed with import but carry a prominent warning so the user can verify.
    if (payload._artistUnverified && (payload.platform === 'groover')) {
      const gdb2 = gdb || getDbSafe();
      const acc = gdb2 && gdb2.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId);
      const warn = `Band name couldn't be read from Groover — imported into "${(acc && acc.name) || accountId}". Double-check the numbers belong to this artist.`;
      previewWarnings.push(warn);
      try { require('electron-log').warn('[sync-import] groover _artistUnverified — proceeding with warning:', warn, { accountId }); } catch (_) {}
    }
  }

  // File-level idempotency: an already-imported exact payload -> all noops, no token.
  if (findStreamImportByHash({ accountId, fileHash })) {
    return {
      ok: true, detected: { platform, kind },
      preview: { alreadyImported: true, newReleases: 0, newPoints: 0, newDemographics: 0, newGeo: 0, newSources: 0, newPitches: 0, noops: 1, errors: [] },
      token: null,
    };
  }

  const db = getDbSafe();
  const preview = { alreadyImported: false, newReleases: 0, newPoints: 0, newDemographics: 0, newGeo: 0, newSources: 0, newPitches: 0, noops: 0, errors: [] };

  if (kind === 'pitching') {
    const subs = payload.submissions || [];
    if (db) {
      const existsStmt = db.prepare(
        `SELECT 1 FROM pitch_submissions WHERE account_id=? AND platform_key=?
           AND IFNULL(curator_name,'')=IFNULL(?, '')
           AND IFNULL(playlist_name,'')=IFNULL(?, '')
           AND IFNULL(track_title,'')=IFNULL(?, '')
           AND IFNULL(date_pitched,'')=IFNULL(?, '')`);
      for (const s of subs) {
        // Per-row attribution: multi-artist dashboards (SubmitHub) tag each row
        // with its artist. Rows for OTHER artists are skipped, never imported.
        const rowArtist = s.artist || s.artistName || null;
        if (rowArtist && !artistBelongsToAccount(db, accountId, rowArtist)) {
          preview.otherArtistSkipped = (preview.otherArtistSkipped || 0) + 1;
          continue;
        }
        const hit = existsStmt.get(accountId, platform, s.curatorName || null, s.playlistName || null, s.trackTitle || null, s.datePitched || null);
        // D5 prevention (2026-09-27 optimize-16 held-writes): a re-capture that
        // commit will FOLD into its stored twin is not a new pitch either.
        const twin = hit ? null : findPitchTwinTarget(db, {
          account_id: accountId, platform_key: platform,
          curator_name: s.curatorName || '', playlist_name: s.playlistName || '',
          track_title: s.trackTitle || '', date_pitched: s.datePitched || '',
          date_resolved: s.dateResolved || null, status: s.status || 'pending',
          feedback: s.feedback || null, release_id: null, payload_json: '{}',
        });
        if (hit || twin) preview.noops++; else preview.newPitches++;
      }
    } else {
      preview.newPitches = subs.length;
    }
    // G4: surface skipped foreign-artist rows as a user-visible warning.
    if (preview.otherArtistSkipped > 0) {
      const n = preview.otherArtistSkipped;
      previewWarnings.push(`${n} pitch row${n !== 1 ? 's were' : ' was'} skipped — belonging to a different artist on this multi-artist dashboard.`);
    }
  } else {
    const releases = payload.releases || [];
    preview.newDemographics = demographicRows(payload.demographics).length;
    // Must mirror the commit writer's row count exactly (see geoRowGroups) —
    // otherwise a per-window Amazon capture would preview fewer geo rows than
    // it actually commits.
    preview.newGeo = geoRowGroups(payload, period).reduce((n, g) => n + g.rows.length, 0);
    preview.newSources = sourceRows(payload.sources).length;
    preview.newReleaseGeo = songGeoRows(payload.releaseGeo).length;
    preview.newReleaseInsights = releaseInsightRows(payload.releases, platform).length;
    // Amazon-only editorial album-pitch ledger (latest-wins; counted for preview).
    const amazonPitches = amazonPitchRows(payload);
    if (amazonPitches.length) preview.newAmazonPitches = amazonPitches.length;
    // U22: the tagged-only extras commit will now persist (counts only).
    const extrasCounts = captureExtrasCounts(payload, platform);
    if (Object.values(extrasCounts).some((n) => n > 0)) preview.newCaptureExtras = extrasCounts;
    // D6: held account-level figures (counts only; commit writes exactly these).
    const heldCounts = heldFiguresCounts(payload, platform);
    if (Object.keys(heldCounts).length) preview.newHeldFigures = heldCounts;
    // Preview duplicate-check uses the same normalized key as commit so counts
    // are accurate: 'apple' extension data will land as 'applemusic'.
    const previewMetricKey = platform === 'apple' ? 'applemusic' : platform;
    if (db) {
      const relStmt = db.prepare('SELECT id FROM releases WHERE account_id=? AND canonical_key=?');
      const ptStmt = db.prepare('SELECT 1 FROM release_metric_points WHERE release_id=? AND platform_key=? AND captured_at=?');
      for (const r of releases) {
        if (isUnresolvedAsinTitle(r.title)) { preview.unresolvedSkipped = (preview.unresolvedSkipped || 0) + 1; continue; }
        // Resurrection guard: a title the user deleted via the Health data-fix
        // flow is tombstoned (deleted_releases). Skip it so the preview honestly
        // reflects that re-syncing the same dashboard will NOT bring it back.
        if (isReleaseTombstoned({ accountId, title: r.title, platformKey: previewMetricKey })) {
          preview.tombstoneSkipped = (preview.tombstoneSkipped || 0) + 1;
          continue;
        }
        // A capture may pin its own canonical key (Pandora uses a TR-stable key
        // for same-title/different-album tracks that title-keying would collapse).
        const key = r.canonicalKey || buildReleaseKey({ isrc: r.isrc, title: r.title });
        const existing = relStmt.get(accountId, key);
        if (!existing) { preview.newReleases++; preview.newPoints++; continue; }
        if (ptStmt.get(existing.id, previewMetricKey, capturedAt)) preview.noops++; else preview.newPoints++;
      }
    } else {
      preview.newReleases = releases.length;
      preview.newPoints = releases.length;
    }
  }

  const token = storeToken({ accountId, kind, platform, capturedAt, period, fileHash, data: payload });
  return { ok: true, detected: { platform, kind }, preview, token, ...(previewWarnings.length ? { warnings: previewWarnings } : {}) };
}

// U-17: an Amazon row whose "title" is a bare ASIN (B0 + 8 uppercase
// alphanumerics) is an UNRESOLVED catalog id, not a release title — the
// collector failed to read the human-readable title for that row. Importing it
// creates a husk release literally named "B0EARRT2C6" in the discography.
// Such rows are SKIPPED (they import cleanly on a later run once the collector
// resolves the title; canonical_key is title-based, so no dup results) and the
// count is surfaced in preview/commit results.
const ASIN_PATTERN = /^B0[A-Z0-9]{8}$/;
function isUnresolvedAsinTitle(title) {
  return typeof title === 'string' && ASIN_PATTERN.test(title.trim());
}

// fix16 w-capture (merge-move-r2-1): an import into a tombstoned artist id
// lands under an archived artist no screen shows, and a merge Undo over it
// then fails for good. Refuse it in plain words, naming the artist the id was
// merged into when there is one. Returns the refusal sentence, or null.
// Never remaps: a for-Artists capture belongs to the identity it was opened for.
function tombstonedImportRefusal(accountId) {
  if (!accountId) return null;
  let accountsStore;
  try { accountsStore = require('../store/accounts-store'); } catch (_) { return null; }
  let tombstoned = false;
  try { tombstoned = accountsStore.isTombstoned(accountId) === true; } catch (_) { tombstoned = false; }
  if (!tombstoned) return null;
  let survivorName = null;
  try {
    const survivor = accountsStore.resolveMergedAccountId(accountId);
    if (survivor && survivor !== accountId) {
      const gdb = getDbSafe();
      const row = gdb && gdb.prepare('SELECT name FROM accounts WHERE id = ?').get(survivor);
      survivorName = (row && row.name) || null;
    }
  } catch (_) { survivorName = null; }
  return survivorName
    ? `This artist was merged into "${survivorName}". Nothing was imported; reopen the capture for "${survivorName}".`
    : 'This artist was removed. Nothing was imported.';
}

// The warnings a commit returns, in order. Pure apart from reading `detail`
// and the staged payload: no log, no write. Each entry is { text, log, meta };
// `log` is the electron-log prefix the caller writes after the commit (null
// for the G2 warning, which is logged where it is found).
//
// PROV-1: detect when a nominally-complete streaming capture produced zero
// parseable release rows (no release metric points written). This can happen
// when the capture window captured audience data but no per-song rows (e.g.
// the song tab was not open). Surface it as a warning in the result so the
// caller / Sync screen can show an informative notice. The import is still
// marked ok:true — the data that WAS captured (demographics, geo, sources)
// is valid; only the per-song streams are missing.
function commitWarningEntries({ grooverUnverifiedWarn, detail, kind, platform, data, accountId, capturedAt }) {
  const out = [];
  // G2: groover unverified-name warning (collected before the main write loop).
  if (grooverUnverifiedWarn) out.push({ text: grooverUnverifiedWarn, log: null });
  // G4: skipped foreign-artist rows warning (pitching dashboards with mixed rosters).
  const _totalSkipped = (detail.otherArtistSkipped || 0);
  if (_totalSkipped > 0) {
    const _sw = `${_totalSkipped} pitch row${_totalSkipped !== 1 ? 's were' : ' was'} skipped — belonging to a different artist on this multi-artist dashboard.`;
    out.push({ text: _sw, log: '[sync-import] otherArtistSkipped:', meta: { platform, accountId, count: _totalSkipped } });
  }
  // G5: warn when groover pitches were imported without campaign-to-track linkage.
  // _hasCampaigns is set EXPLICITLY to false by the groover shaper when state.campaigns
  // was empty; we check === false (not !data._hasCampaigns) so older payloads and
  // manually-constructed test payloads that never set the field are not flagged.
  if (platform === 'groover' && kind === 'pitching' && detail.submissions > 0 && data._hasCampaigns === false) {
    const _n = detail.submissions;
    const _g5w = `${_n} pitch${_n !== 1 ? 'es' : ''} imported without track links — capture your Campaigns page to link them.`;
    out.push({ text: _g5w, log: '[sync-import] G5 no-campaign linkage:', meta: { accountId, count: _n } });
  }
  if (kind !== 'pitching') {
    // A windowed-only capture (dashboard on "Last 28 days") writes a point whose
    // cumulative streams column is NULL — the "filter set improperly" case. These
    // counters split the captured points into "carried a lifetime total" vs
    // "windowed-only (null)" so we can give the user an actionable fix.
    const nullStreams = detail.metricPointsNullStreams || 0;
    const withStreams = detail.metricPointsWithStreams || 0;
    if (withStreams === 0 && nullStreams > 0) {
      // PROV-2: the song list WAS captured, but EVERY release showed a limited
      // time range with no lifetime total, so no cumulative streams were recorded.
      const warn = 'No total stream counts were recorded because the dashboard was showing a limited time range (e.g. "Last 28 days"). Switch the time filter to "Lifetime" / "All time" and capture again to record cumulative streams.';
      out.push({ text: warn, log: '[sync-import] PROV-2 windowed-filter:', meta: { platform, capturedAt, nullStreams } });
    } else if (withStreams > 0 && nullStreams > 0) {
      // PROV-2 (partial): some releases had lifetime totals, others were
      // windowed-only. Nudge the user to re-capture in Lifetime to fill the rest.
      const warn = `${nullStreams} release${nullStreams === 1 ? ' was' : 's were'} showing a limited time range (e.g. "Last 28 days") so ${nullStreams === 1 ? 'its total stream count was' : 'their total stream counts were'} not recorded. Switch the time filter to "Lifetime" / "All time" and capture again to fill ${nullStreams === 1 ? 'it' : 'them'} in.`;
      out.push({ text: warn, log: '[sync-import] PROV-2 partial-windowed:', meta: { platform, capturedAt, nullStreams } });
    } else if (detail.metricPoints === 0) {
      // PROV-1: a nominally-complete capture produced zero metric points at all —
      // typically the song tab was not loaded.
      const hadReleasesInPayload = Array.isArray(data.releases) && data.releases.length > 0;
      // If the payload had releases but none produced metric points it means
      // they were all tombstoned or ASIN-skipped — not a data-missing scenario.
      const allSkipped = hadReleasesInPayload && detail.releases === 0;
      if (!allSkipped) {
        const warn = 'No per-song stream counts were imported. The capture may have been taken while the song list was not loaded. Re-open the dashboard songs tab and capture again to collect stream data.';
        out.push({ text: warn, log: '[sync-import] PROV-1:', meta: { platform, capturedAt } });
      }
    }
  }
  return out;
}

// 1.9 C7: opts.capturedAt (optional) is the instant a held capture run was
// taken. It stamps the columns that are read as "when the capture ran"
// (daily_snapshots.scraped_at, stream_imports.created_at,
// connection_freshness.last_captured_synced_at, and the readAt stamped in
// release_metric_points.payload_json).
// Absent, unreadable, or later than now plus five minutes: the commit behaves
// exactly as before (the clock now).
const CAPTURE_INSTANT_SKEW_MS = 5 * 60 * 1000;
function _captureInstantIso(opts) {
  const raw = opts && opts.capturedAt;
  if (raw == null) return null;
  const ms = typeof raw === 'number' ? raw : Date.parse(String(raw));
  if (!Number.isFinite(ms) || ms > Date.now() + CAPTURE_INSTANT_SKEW_MS) return null;
  return new Date(ms).toISOString();
}

function commitSyncImport(accountId, token, _opts) {
  if (!token) return { ok: true, imported: 0, updated: 0, skipped: 0, errors: [] };
  const staged = resolveToken(token);
  if (!staged) return { ok: false, imported: 0, updated: 0, skipped: 0, errors: ['Sync import token expired or not found.'] };
  if (staged.accountId !== accountId) return { ok: false, imported: 0, updated: 0, skipped: 0, errors: ['Token account mismatch'] };
  {
    const refusal = tombstonedImportRefusal(accountId);
    if (refusal) return { ok: false, code: 'E_IMPORT_TOMBSTONED', imported: 0, updated: 0, skipped: 0, errors: [refusal] };
  }
  {
    const gdb = getDbSafe();
    const stagedArtist = (staged.data && ((staged.data.artistRef && staged.data.artistRef.name) || staged.data.artistName)) || null;
    if (stagedArtist && gdb && !artistBelongsToAccount(gdb, accountId, stagedArtist)) {
      return { ok: false, imported: 0, updated: 0, skipped: 0, errors: [`Capture belongs to "${stagedArtist}" — not this artist. Nothing imported.`] };
    }
    // G2: _artistUnverified is no longer a hard block — proceed with a warning.
  }

  // G2: collect the unverified-band warning early so it can be appended to the
  // final warnings array at the end of the commit (after all writes).
  let _grooverUnverifiedWarn = null;
  if (staged.data && staged.data._artistUnverified && staged.data.platform === 'groover') {
    const _gdb2 = getDbSafe();
    const _acc = _gdb2 && _gdb2.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId);
    _grooverUnverifiedWarn = `Band name couldn't be read from Groover — imported into "${(_acc && _acc.name) || accountId}". Double-check the numbers belong to this artist.`;
    try { require('electron-log').warn('[sync-import] groover _artistUnverified commit — proceeding with warning:', _grooverUnverifiedWarn, { accountId }); } catch (_) {}
  }

  const { kind, platform, capturedAt, period, fileHash, data } = staged;
  PENDING.delete(token);
  const captureInstantIso = _captureInstantIso(_opts);
  // C12: read once, before any write, through the guard.
  const runQuality = stagedRunQuality(data);

  // Normalize the platform key used for release_metric_points so extension
  // data (service='apple') merges with the CSV importer's historical lineage
  // (platform_key='applemusic'). ONLY applied to release_metric_points —
  // audience_* tables consistently use 'apple' and their read models expect it.
  // All other services are unchanged.
  const metricPlatformKey = platform === 'apple' ? 'applemusic' : platform;

  const db = getDbSafe();
  if (!db) return { ok: false, imported: 0, updated: 0, skipped: 0, errors: ['Database not available'] };

  // Ledger idempotency — exact payload already committed -> skip the whole commit.
  if (findStreamImportByHash({ accountId, fileHash })) {
    return { ok: true, imported: 0, updated: 0, skipped: 0, errors: [], alreadyImported: true };
  }

  let imported = 0, updated = 0, skipped = 0;
  const errors = [];
  let commitWarnings = [];

  // Detail counters — track how many rows of each type were actually written.
  const detail = { metricPoints: 0, demographics: 0, geo: 0, sources: 0, releases: 0, submissions: 0, pitchEvents: 0, releaseInsights: 0, dailySnapshots: 0 };

  try {
    withTransaction(() => {
      if (kind === 'pitching') {
        // For the first-sync suppression rule: count existing rows PER PLATFORM
        // once before the loop (cheap; the table may be empty on first-ever-sync).
        // Cache by platform to avoid re-querying for every submission row.
        const _priorCountByPlatform = {};
        const _getPriorCount = (plt) => {
          if (!(_priorCountByPlatform[plt] !== undefined)) {
            _priorCountByPlatform[plt] = countExistingPitches({ accountId, platformKey: plt });
          }
          return _priorCountByPlatform[plt];
        };
        // Pre-count BEFORE any upserts so "first-sync suppression" reflects the
        // DB state at the START of this commit, not mid-transaction.
        for (const s of (data.submissions || [])) {
          const plt = platform;
          if (!(_priorCountByPlatform[plt] !== undefined)) {
            _priorCountByPlatform[plt] = countExistingPitches({ accountId, platformKey: plt });
          }
        }

        for (const s of (data.submissions || [])) {
          // Per-row attribution (see buildSyncPreview): rows tagged with another
          // artist's name never land under this account.
          const rowArtist = s.artist || s.artistName || null;
          if (rowArtist && !artistBelongsToAccount(db, accountId, rowArtist)) {
            skipped++;
            detail.otherArtistSkipped = (detail.otherArtistSkipped || 0) + 1;
            continue;
          }
          const incomingStatus = s.status || 'pending';
          // W7 addition 1: upsertPitchSubmission's PL-2 self-heal path can
          // THROW a SQLITE_CONSTRAINT UNIQUE violation when a pre-existing
          // duplicate cluster occupies both the stale NULL-keyed row AND the
          // ''-sentinel key it would migrate onto (more than one historical
          // duplicate under the same logical row — the self-heal only
          // resolves one stale row at a time, see pitches.js PL-2 comment).
          // This call runs inside the SAME withTransaction(...) as every
          // other write in this commit, so an uncaught throw here would roll
          // back releases, snapshots, and every other already-parsed row —
          // one poisoned pitch row would sink the entire import. A write
          // model must never be able to take down a whole commit, so this is
          // the defence-in-depth half (independent of, and required
          // regardless of, any hardening inside pitches.js itself): catch the
          // throw, record it as a per-row error, skip ONLY this row, and let
          // the rest of the commit proceed.
          let res;
          try {
            res = upsertPitchSubmission({
              accountId, platformKey: platform,
              // D6 (2026-09-27 optimize-16 held-writes): Daily Playlists is a
              // free platform whose capture never reports a credit cost — an
              // absent cost is NULL ("not recorded"), never a made-up 0.
              // Every other platform keeps its existing behaviour.
              pitchType: s.pitchType || null,
              credits: platform === 'dailyplaylists' ? numOrNull(s.credits) : (numOrNull(s.credits) || 0),
              curatorName: s.curatorName || null, curatorEmail: s.curatorEmail || null,
              playlistName: s.playlistName || null, playlistUrl: s.playlistUrl || null,
              playlistSaves: numOrNull(s.playlistSaves),
              trackTitle: s.trackTitle || null, datePitched: s.datePitched || null,
              dateResolved: s.dateResolved || null, status: incomingStatus,
              feedback: s.feedback || null, commentLink: s.commentLink || null,
              // Persist the row's artist tag so attribution stays auditable.
              // DP-only: the "Songs" column (playlist track-count) has no dedicated
              // column in pitch_submissions (migration 007), so preserve the
              // captured value in payload_json rather than silently drop it.
              // D5 prevention: a re-capture updates its stored twin (same
              // identity as read time) instead of inserting a second row.
              foldTwins: true,
              source: 'extension', payload: Object.assign(
                {}, s.raw || {}, rowArtist ? { artist: rowArtist } : {},
                (platform === 'dailyplaylists' && s.playlistTrackCount != null)
                  ? { playlistTrackCount: s.playlistTrackCount }
                  : {}
              ),
            });
          } catch (err) {
            skipped++;
            detail.pitchUpsertFailed = (detail.pitchUpsertFailed || 0) + 1;
            errors.push(`Failed to upsert pitch submission for curator "${s.curatorName || '(unknown)'}" / playlist "${s.playlistName || '(unknown)'}": ${(err && err.message) || err}`);
            continue;
          }
          if (res && res.ok) {
            imported++;
            detail.submissions++;
            // ── Status-event detection ─────────────────────────────────────────
            // (a) TRANSITION: existing row whose status flipped to accepted/rejected.
            // (b) NEW + RESOLVED: brand-new row already accepted/rejected, but ONLY
            //     when the account had prior pitches for this platform (suppresses
            //     first-ever-sync historical spam).
            const resolvedStatus = incomingStatus === 'accepted' || incomingStatus === 'rejected';
            if (resolvedStatus) {
              // A fold that kept a higher stored decision (res.appliedStatus
              // differs) records no event: nothing changed.
              const isTransition = !res.inserted && res.previousStatus !== incomingStatus
                && (res.appliedStatus == null || res.appliedStatus === incomingStatus);
              const isNewResolved = res.inserted && _getPriorCount(platform) > 0;
              if (isTransition || isNewResolved) {
                const eventPayload = {};
                if (s.feedback) eventPayload.feedback = s.feedback;
                if (s.playlistUrl) eventPayload.playlistUrl = s.playlistUrl;
                if (s.dateResolved) eventPayload.dateResolved = s.dateResolved;
                const evRes = recordPitchStatusEvent({
                  accountId,
                  platformKey: platform,
                  trackTitle: s.trackTitle || null,
                  playlistName: s.playlistName || null,
                  curatorName: s.curatorName || null,
                  oldStatus: res.inserted ? null : res.previousStatus,
                  newStatus: incomingStatus,
                  payload: eventPayload,
                });
                // W7 addition 2: recordPitchStatusEvent returns
                // { ok:true, deduped:true } (ST-20, pitches.js ~427) when this
                // exact status-flip event already exists and the UNIQUE-index
                // hit was treated as a benign no-op rather than a genuine new
                // event. Counting THAT as a newly-recorded pitchEvent
                // overstates what this import actually did — the event was
                // already on record before this commit ran. Only a truly new
                // row (ok:true, no deduped flag) increments the user-visible
                // pitchEvents count; a deduped hit gets its own tally so the
                // distinction stays visible without inflating the headline number.
                if (evRes && evRes.ok && !evRes.deduped) detail.pitchEvents++;
                else if (evRes && evRes.deduped) detail.pitchEventsDeduped = (detail.pitchEventsDeduped || 0) + 1;
              }
            }
          } else skipped++;
        }

        // ── SubmitHub per-song / per-artist stat stores (migration 021) ──────
        // Pitching aggregates that have no place on a per-(curator,track) pitch
        // row: Spotify Popularity Score, per-song credits/refunds/approval-rate/
        // genres, the song-list counts, and the My Artists roll-ups. Each row
        // carries its own artist tag; rows for a foreign artist are skipped
        // (same multi-artist rule as the submissions loop). SubmitHub-only path —
        // other pitching payloads never set these fields, so it's a no-op there.
        // SubmitHub stats are a passive-capture-only surface; default to 'passive'
        // to match the migration-021 column default and the write-model defaults.
        const statsSource = (typeof data.source_origin === 'string' && data.source_origin) ? data.source_origin : 'passive';
        for (const ss of (Array.isArray(data.submithubSongStats) ? data.submithubSongStats : [])) {
          if (!ss || !ss.slug) continue;
          const rowArtist = ss.artist || ss.artistName || null;
          if (rowArtist && !artistBelongsToAccount(db, accountId, rowArtist)) {
            detail.songStatsSkipped = (detail.songStatsSkipped || 0) + 1;
            continue;
          }
          const res = upsertPitchSongStats({
            accountId, platformKey: platform, slug: ss.slug,
            trackTitle: ss.trackTitle || null, artistName: rowArtist,
            popularityScore: numOrNull(ss.popularityScore),
            popularityThreshold: numOrNull(ss.popularityThreshold),
            totalCredits: numOrNull(ss.totalCredits),
            refundedCredits: numOrNull(ss.refundedCredits),
            approvedCount: numOrNull(ss.approvedCount),
            approvalPct: numOrNull(ss.approvalPct),
            recipients: numOrNull(ss.recipients),
            responses: numOrNull(ss.responses),
            shared: numOrNull(ss.shared),
            genres: Array.isArray(ss.genres) ? ss.genres : null,
            capturedAt, source: statsSource,
          });
          if (res && res.ok) detail.songStats = (detail.songStats || 0) + 1;
        }
        for (const as of (Array.isArray(data.submithubArtistStats) ? data.submithubArtistStats : [])) {
          const rowArtist = as && as.artistName ? as.artistName : null;
          if (!rowArtist) continue;
          if (!artistBelongsToAccount(db, accountId, rowArtist)) {
            detail.artistStatsSkipped = (detail.artistStatsSkipped || 0) + 1;
            continue;
          }
          const res = upsertPitchArtistStats({
            accountId, platformKey: platform, artistName: rowArtist,
            songs: numOrNull(as.songs), approved: numOrNull(as.approved),
            approvalPct: numOrNull(as.approvalPct),
            spentPremium: numOrNull(as.spentPremium),
            spentStandard: numOrNull(as.spentStandard),
            capturedAt, source: statsSource,
          });
          if (res && res.ok) detail.artistStats = (detail.artistStats || 0) + 1;
        }

        // ── Groover band-dashboard headline KPIs (GAP-1) ──────────────────────
        // The Groover shaper attaches the four lifetime counters (and an optional
        // Grooviz balance) to payload._bandStats. Gated on platform==='groover'
        // (defence in depth) so a future shaper that emits _bandStats can never
        // route foreign KPIs into this groover-oriented table. Persists to the
        // pitch_band_stats snapshot (migration 019) keyed by captured_at,
        // latest-wins on a same-day re-import. The scroll-completeness signal
        // (_responseFeed, GAP-4) rides the row's payload_json so it too is stored
        // rather than dropped. Previously _bandStats was dropped entirely.
        if (platform === 'groover' && data._bandStats && typeof data._bandStats === 'object') {
          const bs = data._bandStats;
          const bsRes = upsertPitchBandStats({
            accountId, platformKey: platform, capturedAt,
            feedbacks:      bs.feedbacks,
            shared:         bs.shared,
            sharePromise:   bs.share_promise,
            contacted:      bs.contacted,
            groovizBalance: bs.groovizBalance != null ? bs.groovizBalance : null,
            source: 'extension',
            payload: (data._responseFeed && typeof data._responseFeed === 'object')
              ? { responseFeed: data._responseFeed }
              : {},
          });
          if (bsRes && bsRes.ok) {
            detail.bandStats = 1;
            try { require('electron-log').info('[sync-import] groover band_stats upserted', { accountId, capturedAt, feedbacks: bs.feedbacks }); } catch (_) {}
          } else {
            try { require('electron-log').warn('[sync-import] groover band_stats upsert returned no result', { accountId, capturedAt }); } catch (_) {}
          }
        } else if (platform === 'groover') {
          try { require('electron-log').info('[sync-import] groover: no _bandStats in payload (skipped band_stats upsert)', { accountId, capturedAt }); } catch (_) {}
        }
      } else {
        // STREAMING — releases + per-release metric points + audience demographics/geo.
        // HARD-013/HARD-030: persist the account-level streaming snapshot (monthly
        // listeners / followers + period stream totals) into daily_snapshots, keyed
        // by the capture's OWN date so a re-import upserts in place (idempotent). The
        // dashboard's monthly-listeners line + streaming KPIs read from this row;
        // period metrics with no dedicated column (streams/saves/playlistAdds) ride
        // payload_json (HARD-030).
        const acct = data.account;
        if (acct && typeof acct === 'object') {
          const snapDate = data.capturedAt || null;
          const mlist = numOrNull(acct.monthlyListeners ?? acct.monthly_listeners);
          // IMP-13: daily_snapshots.upsertDailySnapshot's ON CONFLICT DO UPDATE
          // sets the SOCIAL columns (following, total_posts, engagement_rate,
          // avg_likes, avg_comments, avg_views, recent_posts_sampled)
          // unconditionally from `excluded.*` — correct for the social-scraper
          // mirror (electron/v2/ingest/snapshots-mirror.js), which always
          // supplies them, but this STREAMING branch never has social data to
          // supply, so on a same-day conflict every one of those columns
          // silently went to NULL, clobbering whatever the social scrape
          // already wrote for that day. Fix from this call site (the
          // write-model itself is a shared choke point out of this unit's
          // scope): read the existing row's social columns first and thread
          // them straight through, so `excluded.*` equals the prior value
          // (a no-op) instead of NULL when this branch has nothing new to say
          // about them. A genuine social scrape on the SAME day still wins
          // normally — this only protects columns THIS branch never supplies.
          let _priorSocial = null;
          try {
            _priorSocial = db.prepare(
              `SELECT following, total_posts, engagement_rate, avg_likes,
                      avg_comments, avg_views, recent_posts_sampled
                 FROM daily_snapshots
                WHERE account_id = ? AND platform_key = ? AND snapshot_date = ?`
            ).get(accountId, platform, snapDate);
          } catch (_) { /* best-effort preserve; absence just means a fresh row */ }
          const snapRes = upsertDailySnapshot({
            accountId,
            platformKey: platform,
            snapshotDate: snapDate,
            // IMP-16: scraped_at must record WHEN this capture actually ran,
            // not the data's own data-through date (snapDate is a bare
            // YYYY-MM-DD, the same value snapshot_date already carries) — the
            // social-scraper mirror (snapshots-mirror.js:23) always stamps a
            // real instant here. Reusing snapDate made every streaming row
            // look stale-by-construction and indistinguishable from the day
            // it represents.
            scrapedAt: captureInstantIso || new Date().toISOString(),
            snapshot: {
              followers: numOrNull(acct.followers),
              monthly_listeners: mlist,
              listeners: mlist,
              following: _priorSocial ? _priorSocial.following : null,
              total_posts: _priorSocial ? _priorSocial.total_posts : null,
              engagement_rate: _priorSocial ? _priorSocial.engagement_rate : null,
              avg_likes: _priorSocial ? _priorSocial.avg_likes : null,
              avg_comments: _priorSocial ? _priorSocial.avg_comments : null,
              avg_views: _priorSocial ? _priorSocial.avg_views : null,
              recent_posts_sampled: _priorSocial ? _priorSocial.recent_posts_sampled : null,
              monthly_active_listeners: numOrNull(acct.monthlyActiveListeners ?? acct.monthly_active_listeners),
              streams: numOrNull(acct.streams),
              saves: numOrNull(acct.saves),
              playlist_adds: numOrNull(acct.playlistAdds ?? acct.playlist_adds),
              streams_per_listener: numOrNull(acct.streamsPerListener ?? acct.streams_per_listener),
              // S9 B4 micro-fix: the Spotify shaper already COMPUTES superListeners
              // (electron/capture/shapers/spotify.js buildPayload → account.superListeners,
              // from parsers._parseSegmentsJson) but the live path dropped it here, so
              // daily_snapshots.payload_json.super_listeners was only ever written by the
              // CSV import path (electron/csv-import/parsers/spotify.js). The super-listeners
              // read model (v2/read-models/spotify-super-listeners-read-model.js) reads
              // payload_json.super_listeners, so live captures were invisible to it.
              //
              // Nothing new is collected: this threads an ALREADY-PARSED value from the
              // payload we already hold into the row we already write. numOrNull keeps an
              // absent value NULL — the read model treats null/undefined as a GAP and never
              // as a zero (H-2/H-3), so absence must never become 0 here.
              super_listeners: numOrNull(acct.superListeners ?? acct.super_listeners),
              // CAP-1: `period` (the payload's own period.label — e.g. Amazon's
              // last_7_days vs last_28_days vs lifetime, or Apple's l28/l7/l84/
              // ltd) was computed above (line ~311) for the pitching/source-row
              // branches but never carried into the account-level snapshot row,
              // so once mirrored into SQLite there was no way to tell which
              // window a stored streams/monthly_listeners figure came from — the
              // exact disambiguation the shaper worked to compute. It rides in
              // payload_json like every other key here (upsertDailySnapshot
              // JSON-stringifies the whole `snapshot` object), matching the
              // "period metrics ride payload_json" convention already
              // documented above (HARD-030).
              window_label: period || null,
            },
          });
          if (snapRes && snapRes.ok) detail.dailySnapshots = (detail.dailySnapshots || 0) + 1;
        }
        for (const r of (data.releases || [])) {
          if (isUnresolvedAsinTitle(r.title)) {
            skipped++;
            detail.unresolvedSkipped = (detail.unresolvedSkipped || 0) + 1;
            continue;
          }
          // Resurrection guard: never re-create a release the user deleted via the
          // Health data-fix flow (deleted_releases tombstone keyed by normalized
          // title + canonical platform key). This is what makes the deletion of a
          // mis-attributed Apple Music / Pandora title actually stick across syncs.
          if (isReleaseTombstoned({ accountId, title: r.title, platformKey: metricPlatformKey })) {
            skipped++;
            detail.tombstoneSkipped = (detail.tombstoneSkipped || 0) + 1;
            continue;
          }
          const rel = upsertRelease({
            accountId, title: r.title, isrc: r.isrc || null,
            canonicalKey: r.canonicalKey || undefined,
            releaseType: r.releaseType || null, releaseDate: r.releaseDate || null,
            payload: {
              source: 'extension',
              // Spotify ISRC + track id ride on the release record for display and
              // future cross-platform matching. ISRC is deliberately NOT passed as the
              // top-level `isrc` arg (which feeds buildReleaseKey and would re-key an
              // already title-keyed release, spawning a duplicate) — re-keying is a
              // cross-platform concern out of this spotify-only scope.
              ...(platform === 'spotify' && r.isrcCode ? { isrc: r.isrcCode } : {}),
              ...(platform === 'spotify' && r.spotifyId ? { spotifyTrackId: r.spotifyId } : {}),
            },
          });
          if (!rel || !rel.ok) { errors.push(`Failed to upsert release "${r.title}"`); continue; }
          detail.releases++;
          // Store the Apple adamId(s) on the release (set-union) so per-song geo
          // joins by EXACT numeric id below — never lossy title matching. Apple
          // only; harmless no-op for platforms that don't carry adamIds.
          const relAdamIds = Array.isArray(r.adamIds) ? r.adamIds
            : (r.adamId != null ? [r.adamId] : null);
          if (relAdamIds && relAdamIds.length) {
            addReleaseAdamIds({ accountId, releaseId: rel.id, adamIds: relAdamIds });
          }
          const before = db.prepare(
            'SELECT 1 FROM release_metric_points WHERE release_id=? AND platform_key=? AND captured_at=?'
          ).get(rel.id, metricPlatformKey, capturedAt);
          const lifetimeStreams = numOrNull(r.allTimeStreams);
          const last7dStreams   = numOrNull(r.last7dStreams);
          // The `streams` column is the CUMULATIVE lifetime total — the read
          // model monotonic-clamps and differences it for weekly deltas. A
          // 7-day windowed count is a DIFFERENT metric and must never land in
          // the cumulative column (it would corrupt the series and pollute
          // deltas); it is preserved in payload_json.last7dStreams instead.
          const streamsValue = lifetimeStreams;
          const streamsBasis = lifetimeStreams != null ? 'lifetime' : null;
          // HARD-031: per-track listeners (Amazon/Pandora unique listeners) land in
          // the dedicated release_metric_points.listeners column, not just payload.
          const releaseListeners = numOrNull(
            r.listeners ?? (r.signals && (r.signals.listeners ?? r.signals.listeners28d)),
          );
          upsertReleaseMetricPoint({
            releaseId: rel.id, platformKey: metricPlatformKey, capturedAt,
            streams: streamsValue,
            listeners: releaseListeners,
            // Stamp the real provenance (Capture Window payloads pass
            // source_origin='passive'). DB-AUDIT C5/D3 (2026-07-06): this
            // fallback used to be 'extension', but release_metric_points.source
            // enum law (009_provenance_origins.sql:17-18) is
            // imported|api|manual|passive — 'extension' is not a legal member
            // for THIS table (unlike release_geo/audience_sources, which
            // legitimately keep 'extension' as their legacy sentinel). Every
            // caller into this ingest path is passive/browser-capture in
            // origin, so 'passive' is the correct fallback, not a guess —
            // it is the same tier the Capture Window shapers already stamp
            // explicitly. Migration 039 recodes the 404 rows this fallback
            // already wrote as 'extension' before this fix.
            source: (typeof data.source_origin === 'string' && data.source_origin) ? data.source_origin : 'passive',
            payload: {
              period,
              last7dStreams,
              signals: r.signals || {},
              ...(streamsBasis != null ? { streamsBasis } : {}),
            },
            mode: 'replace',
            // 1.9: a reading saved later from a held run was read when the
            // run was captured, so readAt takes the capture instant.
            now: captureInstantIso,
          });
          detail.metricPoints++;
          // D6 (2026-09-27): Spotify's songs-list "saves, last 28 days" gets its
          // OWN 28-day slot (release_window_stats last_28_days/saves) — never
          // the lifetime `saves` column above. The shaper nulls the all-time
          // window's fake 0 (HARD-018), so a value here is a real 28-day figure.
          if (platform === 'spotify' && r.signals && r.signals.saves28d != null) {
            const s28 = upsertReleaseSaves28d({
              accountId, releaseId: rel.id, platformKey: metricPlatformKey, capturedAt,
              value: r.signals.saves28d,
              sourceOrigin: (typeof data.source_origin === 'string' && data.source_origin) ? data.source_origin : 'passive',
            });
            if (s28 && s28.ok) detail.saves28d = (detail.saves28d || 0) + 1;
          }
          // A windowed-only capture (the dashboard showing "Last 28 days" instead
          // of "Lifetime"/"All time") has NO cumulative total, so this point's
          // streams column is NULL. The row is still written — it honestly records
          // the capture and preserves last7dStreams/signals in payload — and replace
          // mode is now COALESCE-guarded (write-models/releases.js) so a NULL can
          // never clobber a good same-day value. Track the split so PROV can tell
          // the user to switch to the Lifetime view when a capture yielded no
          // cumulative streams (the "filter set improperly" case).
          // U13a (2026-09-24): an Apple collection row ("X - Single" / "Y - EP")
          // that rode in beside the song "X" is not a song captured in a short
          // range — it has no plays measure at all. Counting it made PROV-2 tell
          // the owner to switch to Lifetime on a capture that WAS Lifetime.
          // Count it separately; the warning below ignores it. (The shaper no
          // longer emits these rows; this guards payloads from older builds.)
          if (streamsValue == null && _isCollectionSuffixDuplicate(r, data.releases)) {
            detail.metricPointsCollectionRows = (detail.metricPointsCollectionRows || 0) + 1;
          } else if (streamsValue == null) detail.metricPointsNullStreams = (detail.metricPointsNullStreams || 0) + 1;
          else detail.metricPointsWithStreams = (detail.metricPointsWithStreams || 0) + 1;
          if (before) updated++; else imported++;

          // PER-RELEASE INSIGHTS (Spotify, migration 018 release_insights):
          // playlist placements (per window) · per-song source-of-streams · per-release
          // engagement. The shaper attached these to this release entry (joined by
          // spotify track id / title). Release-scoped → platform_key = metricPlatformKey
          // (spotify is NOT remapped). Idempotent latest-wins upserts — a same-day
          // re-capture updates in place, never duplicates.
          if (platform === 'spotify') {
            const plByWindow = r.playlistsByWindow;
            if (plByWindow && typeof plByWindow === 'object') {
              for (const per of Object.keys(plByWindow)) {
                const slice = plByWindow[per] || {};
                const total = numOrNull(slice.total);
                for (const p of (slice.playlists || [])) {
                  if (!p || !p.name) continue;
                  const res = upsertReleaseInsight({
                    accountId, releaseId: rel.id, platformKey: metricPlatformKey, capturedAt,
                    period: per, kind: 'playlist', label: p.name,
                    valueNum: numOrNull(p.streams), valuePct: null, rank: numOrNull(p.position),
                    payload: { curator: p.curator || null, dateAdded: p.dateAdded || null, total },
                    source: 'extension',
                  });
                  if (res && res.ok) { imported++; detail.releaseInsights++; }
                }
              }
            }
            for (const s of (r.sourceOfStreams || [])) {
              if (!s || !s.source) continue;
              const res = upsertReleaseInsight({
                accountId, releaseId: rel.id, platformKey: metricPlatformKey, capturedAt,
                period: period || 'last_28_days', kind: 'source', label: s.source,
                valueNum: null, valuePct: numOrNull(s.percentage), source: 'extension',
              });
              if (res && res.ok) { imported++; detail.releaseInsights++; }
            }
            const eng = r.engagement;
            if (eng) {
              const engRows = [
                ['mal', numOrNull(eng.mal), null],
                ['intentional', numOrNull(eng.intentional), null],
                ['intentionalPct', null, numOrNull(eng.intentionalPct)],
              ];
              for (const [label, vn, vp] of engRows) {
                if (vn == null && vp == null) continue;
                const res = upsertReleaseInsight({
                  accountId, releaseId: rel.id, platformKey: metricPlatformKey, capturedAt,
                  period: 'last_28_days', kind: 'engagement', label, valueNum: vn, valuePct: vp,
                  source: 'extension',
                });
                if (res && res.ok) { imported++; detail.releaseInsights++; }
              }
            }
          }

          // PANDORA per-track Source Breakdown (release_sources, migration 022) —
          // the Pandora-exclusive Algorithmic/Editorial/Organic split + named Top
          // Sources. Release-scoped, so platform_key = metricPlatformKey
          // ('pandora'). Only present for tracks the user opened (per-entity), so
          // this loop is empty for unopened tracks and for every other platform.
          if (platform === 'pandora' && r.signals && r.signals.sourceBreakdown) {
            for (const sr of releaseSourceRows(r.signals.sourceBreakdown)) {
              const res = upsertReleaseSource({
                accountId, releaseId: rel.id, platformKey: metricPlatformKey, capturedAt,
                period: sr.period, kind: sr.kind, ref: sr.ref, name: sr.name,
                category: sr.category, sourceType: sr.sourceType, pct: sr.pct,
                streams: sr.streams, thumbs: sr.thumbs, listeners: sr.listeners,
                pandoraId: sr.pandoraId, source: 'extension', payload: sr.payload,
              });
              if (res && res.ok) detail.releaseSources = (detail.releaseSources || 0) + 1;
            }
          }
        }
        // U21 (2026-09-24 optimize-16): demographics carry the window the
        // shaper actually read them from (signals.tagged.demographicsWindow —
        // Apple takes them from whatever range the owner was on), not the
        // account block's window. Untagged → the old behaviour, logged for Apple.
        const _tagged = data.signals && data.signals.tagged;
        const _demoRows = demographicRows(data.demographics);
        const _demoWin = _taggedWindow(_tagged, 'demographicsWindow');
        const demoPeriod = _demoWin || period;
        if (!_demoWin && platform === 'apple' && _demoRows.length) {
          try { require('electron-log').warn('[sync-import] apple demographics carry no demographicsWindow tag — stored under the account window', { accountId, capturedAt, period }); } catch (_) {}
        }
        for (const d of _demoRows) {
          const res = upsertAudienceDemographic({
            accountId, platformKey: platform, capturedAt, period: demoPeriod,
            dimension: d.dimension, bucket: d.bucket, pct: d.pct, listeners: d.listeners,
            source: 'extension',
          });
          if (res && res.ok) { imported++; detail.demographics++; } else skipped++;
        }
        // HARD-011: write one audience_geo row set PER capture window, each
        // stamped with ITS OWN window label — never the account scalar's
        // `period` — when the shaper provided a per-window bucket
        // (signals.tagged.geoByWindow, currently Amazon only). Falls back to
        // the single flat `data.geo` blob under the top-level `period` for
        // every other platform (byte-identical to the prior behavior).
        // Observability: count geo entries dropped for a missing name (audience_geo
        // requires a non-null name) instead of letting them vanish silently. The
        // kept rows still come from geoRows so preview/commit counts stay aligned.
        const geoGroups = geoRowGroups(data, period);
        const geoKeptCount = geoGroups.reduce((n, g) => n + g.rows.length, 0);
        const geoByWindowTagged = data.signals && data.signals.tagged && data.signals.tagged.geoByWindow;
        const geoIncoming = geoByWindowTagged && typeof geoByWindowTagged === 'object' && Object.keys(geoByWindowTagged).length
          ? Object.values(geoByWindowTagged).reduce((n, slice) => n
              + (slice && Array.isArray(slice.countries) ? slice.countries.length : 0)
              + (slice && Array.isArray(slice.cities) ? slice.cities.length : 0), 0)
          : ((data.geo && typeof data.geo === 'object')
              ? ((Array.isArray(data.geo.countries) ? data.geo.countries.length : 0)
                + (Array.isArray(data.geo.cities) ? data.geo.cities.length : 0))
              : 0);
        if (geoIncoming > geoKeptCount) detail.geoUnnamedDropped = geoIncoming - geoKeptCount;
        if (platform === 'apple' && geoGroups.some((g) => !g.windowFromTag && g.rows.length)) {
          try { require('electron-log').warn('[sync-import] apple geo scope carries no countriesWindow/citiesWindow tag — stored under the account window', { accountId, capturedAt, period }); } catch (_) {}
        }
        for (const grp of geoGroups) {
          for (const g of grp.rows) {
            const res = upsertAudienceGeo({
              accountId, platformKey: platform, capturedAt, period: grp.period,
              scope: g.scope, code: g.code, name: g.name, region: g.region,
              listeners: g.listeners, activeListeners: g.activeListeners, activePct: g.activePct,
              source: 'extension', payload: g.payload || {},
            });
            if (res && res.ok) { imported++; detail.geo++; } else skipped++;
          }
        }
        // PER-SONG GEO (release_geo, migration 024). Maps each adamId → releases.id
        // (via payload_json.adamIds, falling back to the canonical title key from
        // releaseGeo.titles), then upserts country + city rows. Release-scoped →
        // platform_key = metricPlatformKey ('applemusic'), NOT raw 'apple'. Never
        // writes an orphan: an adamId that resolves to no release is counted
        // (songGeoUnresolved) and skipped — the NOT NULL FK would reject it anyway.
        if (data.releaseGeo && data.releaseGeo.byAdamId && typeof data.releaseGeo.byAdamId === 'object') {
          const byAdamId = data.releaseGeo.byAdamId;
          const titles = (data.releaseGeo.titles && typeof data.releaseGeo.titles === 'object') ? data.releaseGeo.titles : {};
          const resolveAdam = db.prepare(`
            SELECT id FROM releases r WHERE r.account_id = ?
              AND EXISTS (SELECT 1 FROM json_each(json_extract(r.payload_json,'$.adamIds'))
                           WHERE json_each.value = ?) LIMIT 1`);
          const resolveTitle = db.prepare('SELECT id FROM releases WHERE account_id=? AND canonical_key=?');
          for (const adamId of Object.keys(byAdamId)) {
            let rel = resolveAdam.get(accountId, String(adamId));
            if ((!rel || !rel.id) && titles[adamId]) {
              rel = resolveTitle.get(accountId, buildReleaseKey({ title: titles[adamId] }));
            }
            if (!rel || !rel.id) { detail.songGeoUnresolved = (detail.songGeoUnresolved || 0) + 1; continue; }
            const perPeriod = byAdamId[adamId] || {};
            for (const per of Object.keys(perPeriod)) {
              const slice = perPeriod[per] || {};
              for (const c of (slice.countries || [])) {
                if (!c || !c.name) { detail.songGeoUnnamedDropped = (detail.songGeoUnnamedDropped || 0) + 1; continue; }
                const res = upsertReleaseGeo({
                  accountId, releaseId: rel.id, platformKey: metricPlatformKey, capturedAt,
                  period: per, scope: 'country', code: c.code || null, name: c.name, region: null,
                  listeners: numOrNull(c.listeners),
                  activeListeners: numOrNull(c.avgDailyListeners != null ? c.avgDailyListeners : c.activeListeners),
                  activePct: numOrNull(c.activePct), source: 'extension',
                });
                if (res && res.ok) { imported++; detail.releaseGeo = (detail.releaseGeo || 0) + 1; } else skipped++;
              }
              for (const c of (slice.cities || [])) {
                if (!c || !c.name) { detail.songGeoUnnamedDropped = (detail.songGeoUnnamedDropped || 0) + 1; continue; }
                const res = upsertReleaseGeo({
                  accountId, releaseId: rel.id, platformKey: metricPlatformKey, capturedAt,
                  period: per, scope: 'city', code: c.code || c.country || null, name: c.name,
                  region: c.region || null, listeners: numOrNull(c.listeners),
                  activeListeners: numOrNull(c.avgDailyListeners != null ? c.avgDailyListeners : c.activeListeners),
                  activePct: numOrNull(c.activePct), source: 'extension',
                });
                if (res && res.ok) { imported++; detail.releaseGeo = (detail.releaseGeo || 0) + 1; } else skipped++;
              }
            }
          }
        }
        // U22 (2026-09-24 optimize-16): data the shapers already parsed into
        // signals.tagged but nothing persisted — Apple milestones, radio /
        // playlist placements, Shazam counts, album figures; Spotify per-song
        // geography (release_geo, platform 'spotify'), per-song windowed stats
        // and lifetime totals. Every write is idempotent on its UNIQUE key.
        {
          const ex = persistCaptureExtras({ db, accountId, platform, metricPlatformKey, capturedAt, data });
          imported += ex.written;
          skipped += ex.skipped;
          for (const [k, v] of Object.entries(ex.detail)) detail[k] = (detail[k] || 0) + v;
        }
        // D6 (2026-09-27): account-level window figures (Spotify 7d/28d/12mo,
        // Apple avg daily listeners / radio spins / purchases, Pandora per
        // window) and Spotify age×gender — migration 061.
        {
          const held = persistHeldFigures({ accountId, platform, capturedAt, data });
          imported += held.written;
          skipped += held.skipped;
          for (const [k, v] of Object.entries(held.detail)) detail[k] = (detail[k] || 0) + v;
        }
        // PROV-2: pass source_origin so audience_sources rows written by the passive
        // capture window are tagged 'passive' (not left NULL, which the read-model
        // already defaults to 'extension' — a legacy sentinel that mislabels them).
        // data.source_origin is set to 'passive' by the capture window shapers;
        // extension/CSV payloads leave it absent, so those rows correctly stay NULL
        // (read as 'extension' by sources-read-model.js — backward-compatible).
        const audienceSourceOrigin = (typeof data.source_origin === 'string' && data.source_origin)
          ? data.source_origin
          : null;
        // D6 (2026-09-27): Amazon's source mix now carries the window it was
        // read under (payload_json.window). Rows written before this stay
        // "window not recorded" (no key); an unprovable window stays absent.
        const sourcesWindow = amazonSourcesWindow(data);
        for (const s of sourceRows(data.sources)) {
          const res = upsertAudienceSource({
            accountId, platformKey: platform, capturedAt,
            source: s.source, percentage: s.percentage,
            sourceOrigin: audienceSourceOrigin,
            ...(sourcesWindow ? { payload: { window: sourcesWindow } } : {}),
          });
          if (res && res.ok) { imported++; detail.sources++; } else skipped++;
        }
        // AMAZON-ONLY: editorial album-pitch ledger (signals.pitchAlbums) →
        // amazon_album_pitches (migration 020). Kept entirely separate from the
        // curator-pitch pitch_submissions path (different domain, status vocab,
        // and identity); latest-wins upsert keyed by (account, album, pitch_date).
        // Provenance follows the envelope: 'passive' for Capture Window payloads.
        for (const ap of amazonPitchRows(data)) {
          const res = upsertAmazonAlbumPitch({
            accountId,
            albumAsin: ap.albumAsin || null,
            albumTitle: ap.albumTitle || null,
            status: ap.status || null,
            statusRaw: ap.statusRaw || null,
            pitchDate: ap.pitchDate || null,
            editorialNotes: ap.notes || null,
            capturedAt,
            source: (typeof data.source_origin === 'string' && data.source_origin) ? data.source_origin : 'extension',
            payload: (ap.raw && typeof ap.raw === 'object') ? ap.raw : {},
          });
          if (res && res.ok) { imported++; detail.amazonPitches = (detail.amazonPitches || 0) + 1; }
          else skipped++;
        }
      }

      // D6 (2026-09-27, migration 061): a Daily Playlists capture's playlist
      // sizes become one DATED reading per playlist (playlist_follower_snapshots,
      // source 'capture'), beside the undated pitch-row figure. Same per-row
      // artist filter as the pitch import. Separate from the pitching branch.
      if (kind === 'pitching' && platform === 'dailyplaylists') {
        const dp = persistDpPlaylistSizes({
          accountId, capturedAt, data,
          keep: (s) => {
            const rowArtist = s.artist || s.artistName || null;
            return !rowArtist || artistBelongsToAccount(db, accountId, rowArtist);
          },
        });
        if (dp.written) detail.playlistSizes = dp.written;
      }

      // Provenance: store incompleteSteps and capturedAtSource if the extension
      // provided them (parallel agent adds these; tolerate their absence).
      // source_origin (3.6): the in-app Capture Window tags its payloads
      // 'passive' — recorded here so the ledger distinguishes capture-window
      // imports from extension ones. Absent for extension payloads.
      const provenancePayload = {
        kind,
        source: 'extension',
        ...(typeof data.source_origin === 'string' && data.source_origin
          ? { source_origin: data.source_origin }
          : {}),
        ...(data.incompleteSteps && data.incompleteSteps.length > 0
          ? { incompleteSteps: data.incompleteSteps }
          : {}),
        ...(data.capturedAtSource === 'fallback'
          ? { capturedAtSource: 'fallback' }
          : {}),
        // U22 (U21's suggestion): the window each payload section was read
        // under, per the shaper's own tags, so a later repair can PROVE which
        // window a stored row belongs to. Streaming captures only; absent when
        // the payload carried no tags.
        ...(kind !== 'pitching' && taggedWindowMap(data)
          ? { taggedWindows: taggedWindowMap(data) }
          : {}),
        // Daily Playlists forensic blocks (shaper buildPayload). The dashboard
        // KPI totals, per-song aggregate counts, and parse-quality counters are
        // visible on load but have no per-row home; persist them on the ledger so
        // the account-level numbers the user saw are stored even when only some
        // cards were expanded into detail rows. DP-scoped — absent for others.
        ...(platform === 'dailyplaylists' && data._headerStats
          ? { dpHeaderStats: data._headerStats }
          : {}),
        ...(platform === 'dailyplaylists' && Array.isArray(data._songSummaries) && data._songSummaries.length > 0
          ? { dpSongSummaries: data._songSummaries }
          : {}),
        ...(platform === 'dailyplaylists' && data._honesty
          ? { dpHonesty: data._honesty }
          : {}),
      };
      // C12: the run's quality, with the commit's warnings. The warnings are
      // worked out here, before the ledger row is written, so the row is
      // written once, whole; they are logged and returned after the commit
      // exactly as before. A capture payload with no usable record stores
      // quality: null; a payload with no `quality` key stores none.
      commitWarnings = commitWarningEntries({ grooverUnverifiedWarn: _grooverUnverifiedWarn, detail, kind, platform, data, accountId, capturedAt });
      if (runQuality !== undefined) {
        provenancePayload.quality = runQuality
          ? { ...runQuality, warnings: commitWarnings.map((w) => w.text) }
          : null;
      }

      // IMP-14 (revised): the ledger row and the fileHash dedup key answer two
      // different questions and must not be conflated. "Did an import happen,
      // and what landed?" is the ledger row — it should exist for EVERY commit
      // that reaches this point, clean or partial, because rows genuinely
      // committed even when errors.length > 0 (e.g. a release failed to
      // upsert at :741), and error_count exists precisely to record that.
      // Without a row here, a partial import leaves committed data with no
      // provenance and is invisible to read models that enumerate
      // stream_imports (e.g. drivers-read-model.js) as measurement context.
      //
      // "May an identical retry be short-circuited?" is the fileHash dedup
      // key that findStreamImportByHash matches on at the TOP of this
      // function (line ~477). THAT is the property that must stay gated on a
      // clean run: stamping a hash on a partial commit would make the exact
      // same bytes permanently unretryable, even though the failed rows never
      // landed. So the ledger row is always written, but its file_hash is
      // only ever the real hash on a clean run (errors.length === 0) —
      // otherwise it is written as null, which the UNIQUE index
      // (idx_stream_imports_account_hash, migration 038) explicitly excludes
      // from matching (`WHERE file_hash IS NOT NULL`), so a null-hash row can
      // never satisfy findStreamImportByHash and a retry of the identical
      // payload re-runs every write. Every write in this commit is already
      // idempotent (ON CONFLICT upserts, COALESCE-guarded replace mode), so
      // re-running them on retry duplicates nothing.
      insertStreamImport({
        accountId, service: platform, sourceFile: null,
        fileHash: errors.length === 0 ? fileHash : null,
        rowCount: imported + updated + skipped, errorCount: errors.length,
        // Dedicated ledger column (schema has source_origin since 005):
        // 'passive' for Capture Window payloads, null for extension ones.
        sourceOrigin: (typeof data.source_origin === 'string' && data.source_origin) ? data.source_origin : null,
        payload: provenancePayload,
        // 1.9 C7: the ledger's created_at is read as the capture instant
        // (coverage, last collection, Daily Playlists history); a held run
        // saved later keeps its own. Absent: the write model's clock, as before.
        ...(captureInstantIso ? { createdAt: captureInstantIso } : {}),
      });
    });
  } catch (e) {
    try { require('electron-log').error('[sync-import] commit transaction FAILED:', e.message, e.stack); } catch (_) {}
    errors.push(`Transaction failed: ${e.message}`);
    return { ok: false, imported, updated, skipped, errors };
  }

  // The commit's warnings (G2, G4, G5, PROV-1, PROV-2) were worked out inside
  // the transaction, just before the ledger row (commitWarningEntries); they are
  // logged here, after the commit, in the same order and words as before.
  const warnings = [];
  for (const w of commitWarnings) {
    warnings.push(w.text);
    if (w.log) {
      try { require('electron-log').warn(w.log, w.text, w.meta); } catch (_) { /* a log fault never fails the import */ }
    }
  }

  _recordCommitFreshness({ accountId, kind, platform, data, imported, updated, skipped, errors, capturedAtIso: captureInstantIso });

  return { ok: true, imported, updated, skipped, errors, detail, ...(warnings.length ? { warnings } : {}) };
}

// 1.9 C7 (R85): the content hash the file-level idempotency check above uses
// (hashPayload), read-only, so the held-run list can ask the ledger the same
// question buildSyncPreview asks without staging a token.
module.exports = { buildSyncPreview, commitSyncImport, tombstonedImportRefusal, payloadFileHash: hashPayload, __test: { hashPayload, demographicRows, geoRows, sourceRows, releaseSourceRows, _recordCommitFreshness, _isCollectionSuffixDuplicate, _taggedWindow } };
