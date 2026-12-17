'use strict';

// sync-import/capture-extras.js — optimize-16 U22 (owner decision 2026-09-24).
//
// Persists the parts of a passive capture payload that the shapers already
// parse into `payload.signals.tagged` but that sync-import used to ignore
// (U13a coverage matrix: "tagged-only — never persisted"):
//
//   Apple  : milestone cards · radio station / playlist breakouts (artist and
//            per song) · Shazam counts · album-grid figures
//   Spotify: per-song geography (→ release_geo, platform 'spotify') · per-song
//            windowed stats · per-song lifetime totals
//
// NOTHING NEW IS COLLECTED: every row is built from a response body the capture
// window already received. The row builders are PURE (no DB) so buildSyncPreview
// can count exactly what commit will write. Windows are the ones the REQUEST
// carried (the shaper's own tags), never the account block's window.

const { normalizeReleaseTitle } = require('../v2/db/helpers/release-title');

function _num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function _obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : null; }
function _tagged(data) {
  return _obj(data && data.signals && data.signals.tagged) || {};
}

// ── window labels ────────────────────────────────────────────────────────────

// Spotify's per-song request windows (shapers/spotify.js _windowFromSongDates)
// → the long spellings release_insights / audience_geo already use for Spotify.
// 'unknown' stays unknown and is NOT written (an unlabelled window is not data).
function spotifyPeriod(win) {
  const w = String(win || '').trim();
  if (w === '7d') return 'last_7_days';
  if (w === '28d') return 'last_28_days';
  if (w === '12mo') return 'last_12_months';
  const m = /^(\d+)d$/.exec(w);
  if (m) return `last_${m[1]}_days`;
  return null;
}

// Apple's milestone date line ("June 19, 2026") → YYYY-MM-DD. English month
// names only (the census requests carry locale=en-US); anything else → null and
// the verbatim text is kept alongside.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december'];
function parseAppleDateLine(text) {
  const m = /^\s*([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s*$/.exec(String(text || ''));
  if (!m) return null;
  const mi = MONTHS.indexOf(m[1].toLowerCase());
  const d = Number(m[2]);
  if (mi < 0 || d < 1 || d > 31) return null;
  const iso = `${m[3]}-${String(mi + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  // Reject impossible dates (Feb 30) instead of letting Date roll them over.
  const probe = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

function stripMarkup(s) {
  if (s == null) return null;
  const out = String(s).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  return out || null;
}

// ── Apple row builders (pure) ────────────────────────────────────────────────

// fix16 w-capture (xss-a-r2-1): the shaper passes Apple's `artwork` string
// through unchecked. Keep it only when it is a cover the app may store (the
// one rule lives in covers/auto-cover.js isSafeArtworkUrl); anything else is
// dropped here, before a milestone row or the cover chain sees it.
function _safeArtwork(value) {
  if (!value) return null;
  try {
    return require('../covers/auto-cover').isSafeArtworkUrl(value) ? value : null;
  } catch (_) {
    return null;
  }
}

function appleMilestoneRows(data) {
  const list = Array.isArray(_tagged(data).milestones) ? _tagged(data).milestones : [];
  const out = [];
  for (const m of list) {
    if (!m || !m.insightId) continue;
    // Only milestone cards. The same feed also carries CATALOG "Listen now"
    // promo cards (census events 356/480) — those are not milestones.
    if (!/MILESTONE/i.test(String(m.insightType || ''))) continue;
    const plain = stripMarkup(m.insightText);
    const label = stripMarkup(m.insightTextForCard) || plain;
    if (!label) continue;
    const rowsMatch = /[?&]rows=(\d+)/.exec(String(m.link || ''));
    out.push({
      insightId: String(m.insightId),
      insightType: m.insightType || null,
      dataSet: m.dataSet || null,
      milestoneDate: parseAppleDateLine(m.localizedTimestamp),
      dateText: m.localizedTimestamp || null,
      label,
      textPlain: plain,
      songName: m.songName || null,
      songAdamId: rowsMatch ? rowsMatch[1] : null,
      placeName: (m.geo && m.geo.name) || null,
      period: m.period || '',
      // Store-only cover-art harvest (A) — the shaper already emits this
      // field (shapers/apple.js:410 `artwork`); nothing here fetches it.
      // fix16 w-capture (xss-a-r2-1): only an https / sa-cover value is kept.
      artwork: _safeArtwork(m.artwork),
      payload: {
        link: m.link || null,
        cardColor: m.cardColor || null,
        geo: m.geo || null,
        query: m.query || null,
      },
    });
  }
  return out;
}

// Store G (2026-09-24 optimize-16): a placement window of 'unknown' or '' is
// not a real window — Apple's own shaper writes rows under it when it could
// not tell what date range it was reading. Spotify already drops rows with no
// window (spotifyPeriod returning null); placements now match that: rows
// under an unlabelled window are skipped and counted, never persisted under a
// fake 'unknown' period.
function _isUnknownWindowLabel(period) {
  const s = String(period == null ? '' : period).trim();
  return !s || s.toLowerCase() === 'unknown';
}

function _placementRowsFrom(byWindow, { subjectKey, songAdamId, kind, spans }) {
  const out = [];
  let skippedNoWindow = 0;
  for (const period of Object.keys(_obj(byWindow) || {})) {
    const rows = Array.isArray(byWindow[period]) ? byWindow[period] : [];
    if (_isUnknownWindowLabel(period)) { skippedNoWindow += rows.length; continue; }
    const span = _obj(spans && spans[period]) || {};
    for (const r of rows) {
      if (!r || !r.name) continue; // a nameless placement is never persisted
      out.push({
        subjectKey,
        songAdamId: songAdamId || null,
        kind,
        externalId: r.id != null ? String(r.id) : '',
        name: String(r.name),
        metric: r.feature || (kind === 'radio' ? 'spins' : 'plays'),
        value: _num(r.value),
        city: r.city || null,
        region: r.region || null,
        countryCode: r.countryCode || null,
        period,
        windowStart: span.startDate || null,
        windowEnd: span.endDate || null,
        payload: {
          band: r.band || null,
          frequency: r.frequency || null,
          ...(r.meta ? { meta: r.meta } : {}),
        },
      });
    }
  }
  return { rows: out, skippedNoWindow };
}

function applePlacementRows(data) {
  const t = _tagged(data);
  const spans = _obj(t.windowSpans) || {};
  const out = [];
  let skippedNoWindow = 0;
  const push = (res) => { out.push(...res.rows); skippedNoWindow += res.skippedNoWindow; };
  push(_placementRowsFrom(t.stationsByWindow, { subjectKey: 'artist', kind: 'radio', spans }));
  push(_placementRowsFrom(t.playlistsByWindow, { subjectKey: 'artist', kind: 'playlist', spans }));
  const songSt = _obj(t.songStationsByWindow) || {};
  for (const sid of Object.keys(songSt)) {
    push(_placementRowsFrom(songSt[sid], { subjectKey: `song:${sid}`, songAdamId: sid, kind: 'radio', spans }));
  }
  const songPl = _obj(t.songPlaylistsByWindow) || {};
  for (const sid of Object.keys(songPl)) {
    push(_placementRowsFrom(songPl[sid], { subjectKey: `song:${sid}`, songAdamId: sid, kind: 'playlist', spans }));
  }
  return { rows: out, skippedNoWindow };
}

function appleShazamRows(data) {
  const t = _tagged(data);
  const out = [];
  const total = _num(t.shazamTotal);
  if (total != null) {
    out.push({ subjectKey: 'artist', songAdamId: null, period: 'chart_total', value: total,
      payload: { source: 'charts/shazam total' } });
  }
  // The Trends "Shazams" tile per window (kpi feature=tags, clean artist total).
  const windows = _obj(data && data.signals && data.signals.windows) || {};
  for (const p of Object.keys(windows)) {
    const v = _num(windows[p] && windows[p].shazams);
    if (v == null) continue;
    out.push({ subjectKey: 'artist', songAdamId: null, period: p, value: v, payload: { source: 'trends kpi' } });
  }
  return out;
}

function appleAlbumRows(data) {
  const albums = _obj(_tagged(data).albumDetails) || {};
  const out = [];
  for (const period of Object.keys(albums)) {
    const rows = albums[period] && Array.isArray(albums[period].rows) ? albums[period].rows : [];
    for (const r of rows) {
      const id = r && (r.adamId != null ? r.adamId : r.playlistId);
      if (id == null || !r.name) continue;
      const v = _num(r.album_sales);
      if (v == null) continue;
      out.push({
        albumId: String(id), name: String(r.name),
        releaseDate: r.releaseDate ? String(r.releaseDate).slice(0, 10) : (r.release ? String(r.release).slice(0, 10) : null),
        period, metric: 'album_sales', value: v,
        payload: { amiId: r.amiId || null, traits: Array.isArray(r.traits) ? r.traits : null },
      });
    }
  }
  return out;
}

// ── Spotify row builders (pure; keyed by recording id) ──────────────────────

function spotifySongGeoRows(data) {
  const byRid = _obj(_tagged(data).songGeo) || {};
  const out = [];
  let unnamed = 0;
  let unlabelled = 0;
  for (const rid of Object.keys(byRid)) {
    const perWin = _obj(byRid[rid]) || {};
    for (const win of Object.keys(perWin)) {
      const period = spotifyPeriod(win);
      const slice = _obj(perWin[win]) || {};
      const n = (Array.isArray(slice.countries) ? slice.countries.length : 0)
        + (Array.isArray(slice.cities) ? slice.cities.length : 0);
      if (!period) { unlabelled += n; continue; }
      for (const c of (Array.isArray(slice.countries) ? slice.countries : [])) {
        // release_geo.name is NOT NULL and a code is not a name — a country row
        // Spotify sent without a display name is counted, never guessed.
        if (!c || !c.name) { unnamed++; continue; }
        out.push({ rid, period, scope: 'country', code: c.code || null, name: String(c.name), region: null,
          value: _num(c.streams), fromDate: slice.fromDate || null, toDate: slice.toDate || null });
      }
      for (const c of (Array.isArray(slice.cities) ? slice.cities : [])) {
        if (!c || !c.name) { unnamed++; continue; }
        out.push({ rid, period, scope: 'city', code: c.country || null, name: String(c.name),
          region: c.region || null, value: _num(c.streams), fromDate: slice.fromDate || null, toDate: slice.toDate || null });
      }
    }
  }
  return { rows: out, unnamed, unlabelled };
}

function spotifySongStatRows(data) {
  const byRid = _obj(_tagged(data).songStats) || {};
  const out = [];
  for (const rid of Object.keys(byRid)) {
    const perWin = _obj(byRid[rid]) || {};
    for (const win of Object.keys(perWin)) {
      const period = spotifyPeriod(win);
      if (!period) continue;
      const slice = _obj(perWin[win]) || {};
      const metrics = _obj(slice.metrics) || {};
      for (const metric of Object.keys(metrics)) {
        const m = _obj(metrics[metric]);
        if (!m) continue;
        if (m.current == null && m.previous == null && !(Array.isArray(m.series) && m.series.length)) continue;
        out.push({
          rid, period, metric, fromDate: slice.fromDate || null, toDate: slice.toDate || null,
          value: _num(m.current), previous: _num(m.previous), changePct: _num(m.changePct),
          series: (Array.isArray(m.series) ? m.series : [])
            .filter((p) => p && p.date)
            .map((p) => ({ date: String(p.date), value: _num(p.value) })),
        });
      }
    }
  }
  return out;
}

function spotifyLifetimeRows(data) {
  const byRid = _obj(_tagged(data).songInfo) || {};
  const out = [];
  for (const rid of Object.keys(byRid)) {
    const info = _obj(byRid[rid]);
    const v = info ? _num(info.lifetimeStreams) : null;
    if (v == null) continue;
    out.push({ rid, title: info.title || null, value: v });
  }
  return out;
}

// ── The window map the capture carried (U21 suggestion) ─────────────────────
// Small and provable: which window each payload section came from, per the
// shaper's own tags. Rides on the stream_imports ledger row so a later repair
// can prove what window a stored row was read under.
const WINDOW_TAG_KEYS = ['accountWindow', 'countriesWindow', 'citiesWindow', 'demographicsWindow',
  'observedPeriods', 'windowSpans', 'catalogWindows', 'statsWindows', 'unknownWindows'];
// Store G (2026-09-24 optimize-16): none of these sub-maps had a size limit —
// a pathological capture with many distinct window labels could grow the
// ledger's payload_json without bound. Cap each object-valued tag (and the
// derived geoWindows list) at a sane number of entries; a real capture never
// carries more than a handful of windows, so this never touches normal data.
const TAGGED_WINDOW_MAP_CAP = 64;
function _capMapEntries(obj, max) {
  const keys = Object.keys(obj);
  if (keys.length <= max) return obj;
  const capped = {};
  for (const k of keys.slice(0, max)) capped[k] = obj[k];
  return capped;
}
function taggedWindowMap(data) {
  const t = _tagged(data);
  const out = {};
  for (const k of WINDOW_TAG_KEYS) {
    if (t[k] === undefined || t[k] === null) continue;
    const v = t[k];
    out[k] = _obj(v) ? _capMapEntries(v, TAGGED_WINDOW_MAP_CAP) : v;
  }
  if (_obj(t.geoByWindow)) out.geoWindows = Object.keys(t.geoByWindow).slice(0, TAGGED_WINDOW_MAP_CAP);
  if (data && data.period && typeof data.period === 'object' && data.period.label) out.periodLabel = data.period.label;
  return Object.keys(out).length ? out : null;
}

/** Preview counts — must mirror what persistCaptureExtras writes. */
function captureExtrasCounts(data, platform) {
  if (platform === 'apple') {
    return {
      milestones: appleMilestoneRows(data).length,
      placements: applePlacementRows(data).rows.length,
      shazam: appleShazamRows(data).length,
      albums: appleAlbumRows(data).length,
    };
  }
  if (platform === 'spotify') {
    return {
      songGeo: spotifySongGeoRows(data).rows.length,
      songStats: spotifySongStatRows(data).length,
      lifetime: spotifyLifetimeRows(data).length,
    };
  }
  return {};
}

function hasCaptureExtras(data, platform) {
  const c = captureExtrasCounts(data, platform);
  // D6 (2026-09-27): account-level window figures / age×gender are readings too.
  const h = heldFiguresCounts(data, platform);
  return Object.values(c).some((n) => n > 0) || Object.values(h).some((n) => n > 0);
}

/**
 * persistCaptureExtras — called inside sync-import's commit transaction.
 * Returns { written, skipped, detail } — detail keys are merged into the
 * commit's own `detail` so the Sync screen / logs can see what landed.
 */
function persistCaptureExtras({ db, accountId, platform, metricPlatformKey, capturedAt, data, writers }) {
  const w = writers || require('../v2/write-models/capture-extras');
  const { upsertReleaseGeo } = require('../v2/write-models/releases');
  const origin = (typeof data.source_origin === 'string' && data.source_origin) ? data.source_origin : 'passive';
  const detail = {};
  let written = 0;
  let skipped = 0;
  const bump = (key, res) => {
    if (res && res.ok) { written++; detail[key] = (detail[key] || 0) + 1; } else skipped++;
  };

  if (platform === 'apple') {
    const milestoneRows = appleMilestoneRows(data);
    for (const m of milestoneRows) {
      bump('platformMilestones', w.upsertPlatformMilestone({
        accountId, platformKey: metricPlatformKey, capturedAt, sourceOrigin: origin, ...m,
      }));
    }
    // Cover-art harvest (A) — store-only, no new request. A milestone card
    // that names a song (adamId or title) and carries Apple's own `artwork`
    // URL feeds the release's priority chain as 'capture', never overwriting
    // a manual cover. Never blocks or fails the milestone write above.
    try {
      const { applyCaptureArtwork } = require('../covers/auto-cover');
      for (const m of milestoneRows) {
        if (!m.artwork) continue;
        let releaseId = null;
        if (m.songAdamId) {
          const hit = db.prepare(`
            SELECT id FROM releases WHERE account_id = ?
              AND EXISTS (SELECT 1 FROM json_each(json_extract(payload_json, '$.adamIds')) WHERE json_each.value = ?)
            LIMIT 1
          `).get(accountId, String(m.songAdamId));
          if (hit) releaseId = hit.id;
        }
        if (!releaseId && m.songName) {
          const key = normalizeReleaseTitle(m.songName);
          if (key) {
            const hit = db.prepare(
              "SELECT id FROM releases WHERE account_id = ? AND (canonical_key IS NULL OR canonical_key NOT LIKE 'group:%') AND title = ? LIMIT 1"
            ).get(accountId, m.songName) || db.prepare(
              "SELECT id FROM releases WHERE account_id = ? AND canonical_key = ?"
            ).get(accountId, `title:${key}`);
            if (hit) releaseId = hit.id;
          }
        }
        if (releaseId) applyCaptureArtwork({ accountId, releaseId, artworkUrl: m.artwork, db });
      }
    } catch (err) {
      try { require('electron-log').warn('[capture-extras] cover-art harvest failed (non-fatal):', err && err.message); } catch (_) { /* best-effort logging only */ }
    }
    const placementsRes = applePlacementRows(data);
    for (const p of placementsRes.rows) {
      bump('platformPlacements', w.upsertPlatformPlacement({
        accountId, platformKey: metricPlatformKey, capturedAt, sourceOrigin: origin, ...p,
      }));
    }
    if (placementsRes.skippedNoWindow) detail.placementsSkippedNoWindow = placementsRes.skippedNoWindow;
    for (const s of appleShazamRows(data)) {
      bump('shazamCounts', w.upsertShazamCount({
        accountId, platformKey: metricPlatformKey, capturedAt, sourceOrigin: origin, ...s,
      }));
    }
    for (const a of appleAlbumRows(data)) {
      bump('albumStats', w.upsertCatalogAlbumStat({
        accountId, platformKey: metricPlatformKey, capturedAt, sourceOrigin: origin, ...a,
      }));
    }
    return { written, skipped, detail };
  }

  if (platform !== 'spotify') return { written, skipped, detail };

  // Recording id → release id. The release upsert earlier in this commit stamps
  // payload_json.spotifyTrackId; a song seen only on its own page (song-info)
  // falls back to matching by normalized title. A recording that resolves to no
  // release is counted and skipped — never an orphan row.
  const byTrackId = db.prepare(
    "SELECT id FROM releases WHERE account_id = ? AND json_extract(payload_json, '$.spotifyTrackId') = ? LIMIT 1");
  const titleByRid = new Map();
  for (const r of (Array.isArray(data.releases) ? data.releases : [])) {
    if (r && r.spotifyId && r.title) titleByRid.set(String(r.spotifyId), String(r.title));
  }
  for (const l of spotifyLifetimeRows(data)) if (l.title && !titleByRid.has(l.rid)) titleByRid.set(l.rid, l.title);
  // Store G (2026-09-24 optimize-16): the old title fallback matched on
  // canonical_key === `title:<key>`, which misses releases keyed by ISRC (or
  // any other non-title key) that happen to share the same normalized title —
  // and would silently attach a recording to the WRONG release if two distinct
  // releases normalized to the same title. Build a normalized-title -> [ids]
  // index over every release of this account (by their own TITLE, not their
  // canonical_key) so ambiguity across differently-keyed releases is caught
  // too; a title match is used only when it names exactly one release.
  let _titleIndex = null;
  const titleIndexFor = () => {
    if (_titleIndex) return _titleIndex;
    _titleIndex = new Map();
    // 2026-09-25 optimize-16: album group parents (canonical_key 'group:…')
    // share their title with the title-track release; a song page belongs to
    // the track-level release, as the old `title:` key lookup resolved it.
    const rows = db.prepare("SELECT id, title FROM releases WHERE account_id = ? AND (canonical_key IS NULL OR canonical_key NOT LIKE 'group:%')").all(accountId);
    for (const row of rows) {
      const key = normalizeReleaseTitle(row.title);
      if (!key) continue;
      if (!_titleIndex.has(key)) _titleIndex.set(key, []);
      _titleIndex.get(key).push(row.id);
    }
    return _titleIndex;
  };
  const cache = new Map();
  const resolvedByRid = new Map();
  const ambiguousTitleRids = new Set();
  const resolve = (rid) => {
    if (cache.has(rid)) return cache.get(rid);
    let id = null;
    const hit = byTrackId.get(accountId, String(rid));
    if (hit && hit.id) {
      id = hit.id;
    } else if (titleByRid.get(rid)) {
      const key = normalizeReleaseTitle(titleByRid.get(rid));
      if (key) {
        const candidates = titleIndexFor().get(key) || [];
        if (candidates.length === 1) {
          id = candidates[0];
          resolvedByRid.set(rid, 'title');
        } else if (candidates.length > 1) {
          ambiguousTitleRids.add(rid);
        }
      }
    }
    cache.set(rid, id);
    return id;
  };
  const unresolved = new Set();

  const geo = spotifySongGeoRows(data);
  if (geo.unnamed) detail.spotifySongGeoUnnamedDropped = geo.unnamed;
  if (geo.unlabelled) detail.spotifySongGeoUnlabelledWindow = geo.unlabelled;
  for (const g of geo.rows) {
    const releaseId = resolve(g.rid);
    if (!releaseId) { unresolved.add(g.rid); skipped++; continue; }
    // release_geo.listeners holds the platform's per-place figure. For Spotify
    // that figure is STREAMS; payload.measure says so and the release geography
    // section labels it "Streams", never "Plays" or "Listeners".
    bump('releaseGeo', upsertReleaseGeo({
      accountId, releaseId, platformKey: metricPlatformKey, capturedAt, period: g.period,
      scope: g.scope, code: g.code, name: g.name, region: g.region,
      listeners: g.value, activeListeners: null, activePct: null, source: origin,
      payload: {
        measure: 'streams', fromDate: g.fromDate, toDate: g.toDate,
        ...(resolvedByRid.get(g.rid) === 'title' ? { resolvedBy: 'title' } : {}),
      },
    }));
  }
  for (const s of spotifySongStatRows(data)) {
    const releaseId = resolve(s.rid);
    if (!releaseId) { unresolved.add(s.rid); skipped++; continue; }
    bump('releaseWindowStats', w.upsertReleaseWindowStat({
      accountId, releaseId, platformKey: metricPlatformKey, capturedAt, sourceOrigin: origin,
      period: s.period, metric: s.metric, fromDate: s.fromDate, toDate: s.toDate,
      value: s.value, previous: s.previous, changePct: s.changePct, series: s.series,
      payload: {
        spotifyTrackId: s.rid,
        ...(resolvedByRid.get(s.rid) === 'title' ? { resolvedBy: 'title' } : {}),
      },
    }));
  }
  for (const l of spotifyLifetimeRows(data)) {
    const releaseId = resolve(l.rid);
    if (!releaseId) { unresolved.add(l.rid); skipped++; continue; }
    bump('releaseLifetimeTotals', w.upsertReleaseWindowStat({
      accountId, releaseId, platformKey: metricPlatformKey, capturedAt, sourceOrigin: origin,
      period: 'lifetime', metric: 'streams', value: l.value,
      payload: {
        spotifyTrackId: l.rid, source: 'song page',
        ...(resolvedByRid.get(l.rid) === 'title' ? { resolvedBy: 'title' } : {}),
      },
    }));
  }
  if (unresolved.size) detail.spotifySongUnresolved = unresolved.size;
  if (ambiguousTitleRids.size) detail.spotifySongTitleAmbiguous = ambiguousTitleRids.size;
  return { written, skipped, detail };
}

// ── D6 held figures (2026-09-27 optimize-16, migration 061) ─────────────────
// Figures the capture shapers ALREADY emit that the import used to drop. Pure
// row builders (preview counts == commit writes) + one persist entry point.
// Nothing here adds a request: every input is a field of the payload in hand.

function _isRealWindow(label) {
  const s = String(label == null ? '' : label).trim().toLowerCase();
  return !!s && s !== 'unknown' && s !== 'unwindowed';
}

// Spotify account stats per window (payload.signals.windows — an ARRAY of
// { window:'7d'|'28d'|'12mo', fromDate, toDate, …stats }, shapers/spotify.js).
// The 28-day block ALSO feeds daily_snapshots (unchanged); here every window
// the capture carried lands as one series so 7-day and 12-month stop vanishing.
const SPOTIFY_ACCOUNT_METRICS = [
  ['streams', 'streams'],
  ['monthlyListeners', 'listeners'],
  ['monthlyActiveListeners', 'monthly_active_listeners'],
  ['streamsPerListener', 'streams_per_listener'],
  ['saves', 'saves'],
  ['playlistAdds', 'playlist_adds'],
  ['followers', 'followers'],
];
function spotifyAccountWindowRows(data) {
  const list = Array.isArray(data && data.signals && data.signals.windows) ? data.signals.windows : [];
  const out = [];
  for (const w of list) {
    if (!w || typeof w !== 'object') continue;
    const period = spotifyPeriod(w.window);
    if (!period) continue; // an unlabelled window is not data
    for (const [field, metric] of SPOTIFY_ACCOUNT_METRICS) {
      const v = _num(w[field]);
      if (v == null) continue;
      out.push({ period, metric, value: v, fromDate: w.fromDate || null, toDate: w.toDate || null });
    }
  }
  return out;
}

// Apple artist figures per window (payload.signals.windows — an OBJECT keyed
// by Apple's own window label, shapers/apple.js _normalizeWindow). Only the
// three approved figures; streams keep their existing home.
const APPLE_ACCOUNT_METRICS = [
  ['avgDailyListeners', 'avg_daily_listeners'],
  ['radioSpins', 'radio_spins'],
  ['purchases', 'purchases'],
];
function appleAccountWindowRows(data) {
  const windows = _obj(data && data.signals && data.signals.windows) || {};
  const spans = _obj(_tagged(data).windowSpans) || {};
  const out = [];
  for (const period of Object.keys(windows)) {
    if (!_isRealWindow(period)) continue;
    const w = _obj(windows[period]);
    if (!w) continue;
    const span = _obj(spans[period]) || {};
    for (const [field, metric] of APPLE_ACCOUNT_METRICS) {
      const v = _num(w[field]);
      if (v == null) continue;
      out.push({ period, metric, value: v, fromDate: span.startDate || null, toDate: span.endDate || null });
    }
  }
  return out;
}

// Pandora per-window artist figures (payload.signals.byWindow, shapers/
// pandora.js). previous / change only where Pandora sent them (streams,
// listeners); the daily series rides with the metric it belongs to.
function pandoraAccountWindowRows(data) {
  const byWindow = _obj(data && data.signals && data.signals.byWindow) || {};
  const out = [];
  for (const period of Object.keys(byWindow)) {
    if (!_isRealWindow(period)) continue;
    const w = _obj(byWindow[period]);
    if (!w) continue;
    const series = _obj(w.dailySeries) || {};
    const defs = [
      ['streams', 'streams', w.streamsPreviousTotal, w.streamsPercentChange, series.streams],
      ['listeners', 'listeners', w.listenersPreviousTotal, w.listenersPercentChange, series.listeners],
      ['thumbs', 'thumbs', null, null, series.thumbs],
      ['stationAdds', 'station_adds', null, null, series.stationAdds],
    ];
    for (const [field, metric, prev, pct, pts] of defs) {
      const v = _num(w[field]);
      const p = _num(prev);
      const s = Array.isArray(pts) ? pts.filter((x) => x && x.date) : [];
      if (v == null && p == null && s.length === 0) continue;
      out.push({ period, metric, value: v, previous: p, changePct: _num(pct), series: s });
    }
  }
  return out;
}

function accountWindowRows(data, platform) {
  if (platform === 'spotify') return spotifyAccountWindowRows(data);
  if (platform === 'apple') return appleAccountWindowRows(data);
  if (platform === 'pandora') return pandoraAccountWindowRows(data);
  return [];
}

// Spotify gender within each age band (payload.signals.tagged.ageGender, the
// shaper's emit of the /gender-by-age response it already parsed). Counts.
function spotifyAgeGenderRows(data) {
  const t = _tagged(data);
  const byBand = _obj(t.ageGender) || {};
  const period = t.ageGenderWindow ? spotifyPeriod(t.ageGenderWindow) : null;
  const out = [];
  for (const band of Object.keys(byBand)) {
    const cell = _obj(byBand[band]) || {};
    for (const gender of ['female', 'male', 'non_binary', 'unknown']) {
      const v = _num(cell[gender]);
      if (v == null) continue;
      out.push({ ageBand: band, gender, listeners: v, period: period || '' });
    }
  }
  return out;
}

// Amazon source mix: which window the stored `sources.streamSources` list was
// read under (shapers/amazon.js buildPayload). It is the primary window's list
// when that window has one; otherwise the latest-arriving list — provable only
// when a single labelled window was seen. Anything else → null ("window not
// recorded"), never a guess.
function amazonSourcesWindow(data) {
  if (!data || data.platform !== 'amazon') return null;
  const byWin = _obj(_tagged(data).streamSourcesByWindow) || {};
  const label = (data.period && typeof data.period === 'object') ? data.period.label : null;
  if (label && _isRealWindow(label) && Array.isArray(byWin[label]) && byWin[label].length) return label;
  const keys = Object.keys(byWin).filter((k) => Array.isArray(byWin[k]) && byWin[k].length);
  if (keys.length === 1 && _isRealWindow(keys[0])) return keys[0];
  return null;
}

// Daily Playlists playlist sizes: one reading per distinct playlist in this
// capture (its submissions carry playlistUrl + playlistSaves). `keep(row)` lets
// the caller apply the same per-row artist filter the pitch import applies.
function dpPlaylistSizeRows(data, keep) {
  if (!data || data.platform !== 'dailyplaylists') return [];
  const { normalizePlaylistUrl } = require('../v2/write-models/held-capture-figures');
  const subs = Array.isArray(data.submissions) ? data.submissions : [];
  const byUrl = new Map();
  for (const s of subs) {
    if (!s || (keep && !keep(s))) continue;
    const url = normalizePlaylistUrl(s.playlistUrl);
    const v = _num(s.playlistSaves);
    if (!url || v == null) continue;
    if (!byUrl.has(url)) byUrl.set(url, { playlistUrl: url, playlistName: s.playlistName || null, followers: v });
  }
  return [...byUrl.values()];
}

/** Preview counts for the D6 held figures (streaming captures). */
function heldFiguresCounts(data, platform) {
  const out = {};
  const aw = accountWindowRows(data, platform).length;
  if (aw) out.accountWindowStats = aw;
  if (platform === 'spotify') {
    const ag = spotifyAgeGenderRows(data).length;
    if (ag) out.ageGender = ag;
  }
  return out;
}

/**
 * persistHeldFigures — D6 account-level figures, called inside sync-import's
 * streaming commit transaction. Returns { written, skipped, detail }.
 */
function persistHeldFigures({ accountId, platform, capturedAt, data, writers }) {
  const w = writers || require('../v2/write-models/held-capture-figures');
  const origin = (typeof data.source_origin === 'string' && data.source_origin) ? data.source_origin : 'passive';
  const detail = {};
  let written = 0;
  let skipped = 0;
  for (const r of accountWindowRows(data, platform)) {
    const res = w.upsertAccountWindowStat({
      accountId, platformKey: platform, capturedAt, sourceOrigin: origin,
      period: r.period, metric: r.metric, fromDate: r.fromDate || null, toDate: r.toDate || null,
      value: r.value, previous: r.previous == null ? null : r.previous,
      changePct: r.changePct == null ? null : r.changePct, series: r.series || [],
    });
    if (res && res.ok) { written++; detail.accountWindowStats = (detail.accountWindowStats || 0) + 1; } else skipped++;
  }
  if (platform === 'spotify') {
    for (const r of spotifyAgeGenderRows(data)) {
      const res = w.upsertAudienceAgeGender({
        accountId, platformKey: platform, capturedAt, sourceOrigin: origin,
        period: r.period, ageBand: r.ageBand, gender: r.gender, listeners: r.listeners,
      });
      if (res && res.ok) { written++; detail.ageGender = (detail.ageGender || 0) + 1; } else skipped++;
    }
  }
  return { written, skipped, detail };
}

/**
 * persistDpPlaylistSizes — D6 dated playlist sizes for a Daily Playlists
 * capture, called inside sync-import's commit transaction (pitching kind).
 */
function persistDpPlaylistSizes({ accountId, capturedAt, data, keep, writers }) {
  const w = writers || require('../v2/write-models/held-capture-figures');
  let written = 0;
  for (const r of dpPlaylistSizeRows(data, keep)) {
    const res = w.upsertCapturePlaylistSize({ accountId, capturedAt, ...r });
    if (res && res.ok) written++;
  }
  return { written };
}

module.exports = {
  // D6 held figures (migration 061)
  persistHeldFigures,
  persistDpPlaylistSizes,
  heldFiguresCounts,
  accountWindowRows,
  spotifyAccountWindowRows,
  appleAccountWindowRows,
  pandoraAccountWindowRows,
  spotifyAgeGenderRows,
  amazonSourcesWindow,
  dpPlaylistSizeRows,
  persistCaptureExtras,
  captureExtrasCounts,
  hasCaptureExtras,
  taggedWindowMap,
  // pure builders, exported for tests
  appleMilestoneRows,
  applePlacementRows,
  appleShazamRows,
  appleAlbumRows,
  spotifySongGeoRows,
  spotifySongStatRows,
  spotifyLifetimeRows,
  spotifyPeriod,
  parseAppleDateLine,
};
