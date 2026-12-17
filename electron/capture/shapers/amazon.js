'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture shaper — Amazon Music for Artists (PASSIVE, release 3.6).
//
// Parsing salvaged from extension/collectors/amazon.js (auth model + response
// shapes live-verified 2026-06-10). The AMA SPA POSTs "report bags" to
// reporting.artists.amazon.com/V1/web/report/- as the user walks the tabs
// (Overview → Songs → Fans → Voice → Programming); one response can contain
// several named *Info blocks, so a single observed response may satisfy
// several checklist roles at once. Track names are joined from the catalog
// hydrate endpoint. PASSIVE ONLY — we never replay or shift windows; the
// per-window series contains exactly the windows the dashboard itself loaded.
//
// URL surface:
//   POST reporting.artists.amazon.com/V1/web/report/-     (report bag)
//   POST catalog.artists.amazon.com/V1/web/hydrate/titleSetTrack (track names)
//
// artistAsin comes from the request body (cdp-observer forwards postData).
// ─────────────────────────────────────────────────────────────────────────────

const { createStreamingPayload } = require('../contract');

const PLATFORM = 'amazon';

const MATCHERS = [
  { id: 'report',  test: (u) => /reporting\.artists\.amazon\.com.*\/report\//.test(u) },
  { id: 'hydrate', test: (u) => /catalog\.artists\.amazon\.com.*\/hydrate\//.test(u) },
  // Album-pitch submission history. The AMA SPA POSTs this to a THIRD host
  // (control.artists.amazon.com) during a normal dashboard walk; it carries the
  // artist's editorial album-pitch ledger (status / album ASIN / pitch date /
  // notes). PASSIVE read only — the observer reads the response body the page's
  // own XHR already produced; we never issue the request. The response SHAPE is
  // NOT live-verified (no Pitch tab is exposed in the dashboard UI, so it fires
  // as a background request and is empty for artists with no submissions), hence
  // the _extractPitchRecords parser below is deliberately tolerant + raw-preserving.
  { id: 'pitch',   test: (u) => /control\.artists\.amazon\.com.*\/artist\/pitch\//.test(u) },
];

function matches(url) {
  const u = String(url || '');
  for (const m of MATCHERS) {
    if (m.test(u)) return m.id;
  }
  return null;
}

function _sum(list) {
  if (!Array.isArray(list) || list.length === 0) return 0;
  return list.reduce((acc, pt) => acc + (Number(pt.value) || 0), 0);
}

function _yesterday() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Classify a request span → window label.
//
// TIME-ZONE HONESTY (spec §2.6). `timeZone` varies between UTC and a local zone
// across bags, so day-span arithmetic is not tz-stable. When the bag NAMES its
// own zone the span is stable and we classify on the exact (ceiled) span; when
// it does not, we keep the TOLERANT rounded span rather than guessing which
// zone produced the endpoints. Widening, never guessing.
function _labelFromSpan(startTime, endTime, timeZone) {
  const ms = new Date(endTime) - new Date(startTime);
  if (!Number.isFinite(ms)) return null;
  const exact = ms / 86400000;
  const days = timeZone ? Math.ceil(exact) : Math.round(exact);
  if (!Number.isFinite(days)) return null;
  if (days <= 2) return 'last_24h';
  if (days <= 9) return 'last_7_days';
  if (days <= 29) return 'last_28_days';
  if (days <= 45) return 'last_30_days';
  if (days <= 120) return 'last_90_days';
  if (days <= 400) return 'last_365_days';
  return 'lifetime';
}

// Classify one query object ({ startTime, endTime, … }) → window label.
//
// CAP-1(2): 15 of 24 observed query objects carry `endTime` with NO `startTime`
// — that is Amazon's ALL-TIME form. The both-required check used to return null
// for those, so genuine lifetime totals inherited the bag label (which defaulted
// to last_28_days). The lifetime branch runs FIRST, before the both-required
// check, exactly as the spec requires.
function _windowLabelFromQuery(q) {
  try {
    if (!q || typeof q !== 'object') return null;
    const hasStart = q.startTime != null && q.startTime !== '';
    const hasEnd = q.endTime != null && q.endTime !== '';
    if (hasEnd && !hasStart) return 'lifetime';
    if (hasStart && hasEnd) return _labelFromSpan(q.startTime, q.endTime, q.timeZone);
  } catch (_) { /* fall through */ }
  return null;
}

// Resolve the query objects in a report bag whose KEY starts with `prefix`.
//
// CAP-1(1): the shaper used to look up exact names (`fanTiersQueryV2`,
// `topCountriesQueryV2`) that the live SPA does not send. The live names are
// `fanTiersQuery`, `topCountriesForArtistListenersQuery` and
// `topCountriesForEntityStreamsQuery`. Matching by PREFIX tolerates the `V2`
// and bare spellings and both `topCountriesFor…` names. A prefix that resolves
// to MORE THAN ONE key is an error condition (recorded, window degraded to
// 'unknown'), never a silent first-wins.
function _bagQueriesByPrefix(reqBody, prefix) {
  const out = [];
  if (!reqBody || typeof reqBody !== 'object') return out;
  for (const [k, v] of Object.entries(reqBody)) {
    if (typeof k === 'string' && k.startsWith(prefix) && v && typeof v === 'object' && !Array.isArray(v)) {
      out.push({ key: k, query: v });
    }
  }
  return out;
}

// True when a query object is scoped to a single song/album rather than the
// artist (NC-23) — those rows must not land in artist-level geo.
function _entityScopeOf(q) {
  if (!q || typeof q !== 'object') return null;
  if (q.entityType != null && q.entityId != null) {
    return { type: String(q.entityType), id: String(q.entityId) };
  }
  if (q.trackAsin != null) return { type: 'TRACK', id: String(q.trackAsin) };
  if (q.albumAsin != null) return { type: 'ALBUM', id: String(q.albumAsin) };
  return null;
}

// NUMBERS-17: identity of ONE top-tracks row. Amazon can return two rows that
// share a `globalAsin` (the recording) but carry different `asin`s (e.g. the
// single and an album version). Keyed by globalAsin alone, the second row
// silently overwrote the first — a 2-stream album-version count replaced a
// 45-stream lifetime total. The row id keeps both; release joins still use
// the globalAsin.
function _trackRowId(t) {
  if (!t || typeof t !== 'object') return null;
  const g = t.globalAsin != null ? String(t.globalAsin) : null;
  const a = t.asin != null ? String(t.asin) : null;
  if (g == null && a == null) return null;
  return `${g || ''}|${a || ''}`;
}

// Classify a request window from the body's startTime/endTime (first query).
// Bag-level fallback only — one report bag can carry SEVERAL named queries
// with DIFFERENT windows, so per-block classification (matching each *Info
// block to its own *QueryV2) is preferred in shape().
function _windowLabelFromBody(reqBody) {
  try {
    if (!reqBody || typeof reqBody !== 'object') return null;
    for (const v of Object.values(reqBody)) {
      const label = _windowLabelFromQuery(v);
      if (label) return label;
    }
  } catch (_) { /* fall through */ }
  return null;
}

// ── Album-pitch parsing (tolerant; response shape NOT live-verified) ──────────
// Amazon's editorial album-pitch vocabulary isn't documented; map the plausible
// raw tokens onto the canonical pending|accepted|rejected the rest of the app
// uses, while ALSO preserving the raw token so nothing is lost on drift.
function _normalizePitchStatus(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return null;
  // Check rejections + NEGATED positives FIRST, so a negated/embedded form
  // ("not selected", "unselected", "deselected", "disapproved", "not live")
  // can NEVER be mistaken for an acceptance — the dangerous honesty failure.
  // Tokens are leading-word-anchored (\b) so embeds like the "select" inside
  // "unselected" or "preselected" don't false-match the acceptance branch.
  if (/\b(?:decline|reject|denied|disapprov|unselect|deselect|pass|ineligib|withdraw|expire)/.test(s)
      || /\bnot[_\s-]?(?:select|live|placed|publish|approv|accept|(?:in[_\s-]?)?program)/.test(s)) {
    return 'rejected';
  }
  // Positive acceptances (word-anchored; only reached when NOT negated above).
  if (/\b(?:accept|approv|select|live|placed|publish|in[_\s-]?program)/.test(s)) {
    return 'accepted';
  }
  return 'pending'; // submitted / pending_review / in_review / unknown → pending
}

const _firstField = (obj, keys) => {
  for (const k of keys) {
    if (obj && obj[k] != null && obj[k] !== '') return obj[k];
  }
  return null;
};

// Pull pitch records out of an unverified response body. We probe the common
// container shapes (top-level array, keyed-map under data, or a named list) and
// resolve each record's fields by alias. A record is only kept when it carries
// an album identity (ASIN or title) — never fabricate. Returns [] on any shape
// we don't recognise, so an unknown payload is an honest no-op (not a crash, not
// a husk row). The whole record is preserved as `raw` for later shape-confirmation.
function _extractPitchRecords(json) {
  if (json == null || typeof json !== 'object') return [];
  let list = null;
  if (Array.isArray(json)) {
    list = json;
  } else {
    const named =
      (json.pitchAlbumsInfo && json.pitchAlbumsInfo.pitchList) ||
      json.albums || json.pitches || json.pitchList || json.pitchAlbums ||
      json.items || json.results || json.submissions || null;
    if (Array.isArray(named)) {
      list = named;
    } else if (Array.isArray(json.data)) {
      list = json.data;
    } else if (json.data && typeof json.data === 'object') {
      list = Object.values(json.data); // keyed map { [asin]: {…} } (hydrate-style)
    }
  }
  if (!Array.isArray(list)) return [];

  const out = [];
  for (const rec of list) {
    if (!rec || typeof rec !== 'object') continue;
    const asin  = _firstField(rec, ['albumAsin', 'asin', 'globalAsin', 'albumGlobalAsin']);
    const title = _firstField(rec, ['albumTitle', 'title', 'albumName', 'name']);
    if (asin == null && title == null) continue; // no album identity → skip honestly
    const statusRaw = _firstField(rec, ['status', 'pitchStatus', 'state', 'reviewStatus', 'pitchState']);
    const pitchDate = _firstField(rec, ['pitchDate', 'submittedAt', 'submittedDate', 'createdAt', 'date', 'submissionDate']);
    const notes     = _firstField(rec, ['editorialNotes', 'notes', 'note', 'comment', 'message', 'feedback']);
    out.push({
      albumAsin: asin != null ? String(asin) : null,
      albumTitle: title != null ? String(title) : null,
      status: _normalizePitchStatus(statusRaw),
      statusRaw: statusRaw != null ? String(statusRaw) : null,
      pitchDate: pitchDate != null ? String(pitchDate) : null,
      notes: notes != null ? String(notes) : null,
      raw: rec,
    });
  }
  return out;
}

function createState() {
  return {
    artistAsin: null,
    artistName: null,
    trackNames: {},          // asin → { title, album }
    // per-window scalars: label → { streams, listeners }
    windowData: {},
    // single-capture blocks (latest wins; the dashboard refetches per window)
    fans: null,
    superFans: null,
    countries: [],
    // HARD-011: countries keyed by their OWN capture window, alongside the
    // legacy `countries` latest-wins field above. `countries` (and every
    // consumer that reads it directly) is untouched — this is purely
    // additive bookkeeping so buildPayload can stop mixing two dashboard
    // windows' country lists into one untagged bucket.
    countriesByWindow: {},
    voiceIndexPct: null,
    voiceRequests: null,
    voiceActions: [],
    topTracksByWindow: {},   // label → trackInfoList
    streamSources: [],
    playlists: [],
    // ── Window/provenance-tagged extension state (spec §7 dual-emit) ──────────
    // Everything above keeps its legacy shape and semantics; the blocks below
    // are the honestly-tagged siblings Wave-5 will promote. They never change
    // what the legacy fields carry — only what we can SAY about it.
    albumsByWindow: {},        // label → albumInfoList (NC-22; was parsed nowhere)
    streamSourcesByWindow: {}, // label → [{source, percentage}] (NC-20)
    entityGeo: {},             // 'TRACK:B0…' → { entityType, entityId, window, countries } (NC-23)
    entityTopTracks: {},       // 'ALBUM:B0…' → { entityType, entityId, window, tracks } (NUMBERS-17)
    windowMeta: {},            // label → { granularity, timeZone, startTime, endTime } (NC-24)
    blockWindows: {},          // '<Info block>' → { window, source: 'query'|'bag'|'ambiguous', key }
    _parseIssues: [],          // { type, … } — never a thrown error, always visible
    _unknownWindows: [],       // block names whose window could not be determined
    // album-pitch ledger (control.artists.amazon.com/.../artist/pitch/albums).
    // pitchAlbums: parsed records keyed by ASIN||title + date (latest wins).
    // pitchResponsesSeen: count of matched pitch responses — lets the app tell
    // "no pitches" (seen, empty) apart from "pitch tab never loaded" (0 seen).
    pitchAlbums: {},
    pitchResponsesSeen: 0,
    seenRoles: new Set(),
  };
}

/**
 * Feed one observed response. evt = { url, json, postData } where postData is
 * the raw POST body string (cdp-observer forwards Network.requestWillBeSent
 * postData for report/hydrate calls).
 */
function shape(evt, state) {
  const url = String((evt && evt.url) || '');
  const json = evt ? evt.json : null;
  const role = matches(url);
  if (!role || json == null) return null;

  let reqBody = null;
  if (evt.postData) {
    try { reqBody = JSON.parse(evt.postData); } catch (_) { reqBody = null; }
  }
  if (reqBody && reqBody.artistAsin && !state.artistAsin) {
    state.artistAsin = reqBody.artistAsin;
  }
  if (reqBody && !state.artistName) {
    const nm = reqBody.artistName || reqBody.artistDisplayName || (reqBody.artist && reqBody.artist.name) || null;
    if (nm && typeof nm === 'string' && nm.trim()) state.artistName = nm.trim();
  }

  if (role === 'hydrate') {
    // Hydrate response shape: { data: { [asin]: { title, album, … } } }
    if (json.data && typeof json.data === 'object') {
      for (const [asin, info] of Object.entries(json.data)) {
        if (asin && info && typeof info === 'object') {
          state.trackNames[asin] = {
            title: info.title != null ? info.title : null,
            album: typeof info.album === 'string'
              ? info.album
              : (info.album && (info.album.title || info.album.albumTitle)) || null,
          };
        }
      }
    }
    return { roles: [] };
  }

  if (role === 'pitch') {
    // Album-pitch ledger. Tolerant parse (shape unverified); merge by album
    // identity + date so a re-load of the same pitch list doesn't duplicate.
    state.pitchResponsesSeen += 1;
    const records = _extractPitchRecords(json);
    for (const rec of records) {
      const idPart = rec.albumAsin != null
        ? `asin:${rec.albumAsin}`
        : `title:${String(rec.albumTitle).trim().toLowerCase().replace(/\s+/g, ' ')}`;
      const key = `${idPart}|${rec.pitchDate || ''}`;
      state.pitchAlbums[key] = rec; // latest observation wins
    }
    // Only claim the checklist role when we actually parsed pitch rows — an empty
    // (or unrecognised) pitch response leaves pitchAlbums optional + unsatisfied.
    if (records.length) state.seenRoles.add('pitchAlbums');
    return { roles: records.length ? ['pitchAlbums'] : [] };
  }

  // role === 'report' — classify by which *Info keys are present.
  // Window labels are PER-BLOCK: a single report bag can carry several named
  // queries with different windows (Bug C — the old bag-level label could file
  // a 7-day top-tracks list under another query's window, or vice versa). Each
  // *Info block is classified by its own *QueryV2 when present; the bag-level
  // first-query label is only the fallback.
  const roles = [];
  const coverage = {};
  const degraded = new Set();
  // NEVER default to last_28_days (CAP-1). An unknown window is honest; a wrong
  // window is not. 'unknown' propagates into the tagged extension block and
  // raises the `unknown-window` degraded reason for the run.
  const bagLabel = _windowLabelFromBody(reqBody) || 'unknown';

  // Resolve one *Info block's window from ITS OWN query bag, by prefix.
  // Returns { label, source, key, query }. `source`:
  //   'query'     — the block's own bag key carried the window (authoritative)
  //   'bag'       — no bag key for this block; inherited the bag-level label
  //   'ambiguous' — the prefix matched several keys; window is NOT guessed
  const winInfoFor = (prefix, blockName) => {
    const hits = _bagQueriesByPrefix(reqBody, prefix);
    let out;
    if (hits.length > 1) {
      state._parseIssues.push({
        type: 'amazon_ambiguous_bag_key', block: blockName, prefix,
        keys: hits.map((h) => h.key),
      });
      out = { label: 'unknown', source: 'ambiguous', key: null, query: null };
    } else if (hits.length === 0) {
      out = { label: bagLabel, source: 'bag', key: null, query: null };
    } else {
      const label = _windowLabelFromQuery(hits[0].query);
      out = label
        ? { label, source: 'query', key: hits[0].key, query: hits[0].query }
        : { label: bagLabel, source: 'bag', key: hits[0].key, query: hits[0].query };
    }
    if (out.label === 'unknown') {
      degraded.add('unknown-window');
      if (!state._unknownWindows.includes(blockName)) state._unknownWindows.push(blockName);
    }
    state.blockWindows[blockName] = { window: out.label, source: out.source, key: out.key };
    if (out.query) _noteWindowMeta(state, out.label, out.query);
    return out;
  };
  const winFor = (prefix, blockName) => winInfoFor(prefix, blockName).label;
  const winData = (label) => {
    if (!state.windowData[label]) state.windowData[label] = { streams: null, listeners: null };
    return state.windowData[label];
  };
  // Amazon's every-scalar-role "both windows" requirement (§4). A label of
  // 'unknown' contributes NO part — an unknown window can satisfy neither.
  const noteWindowPart = (role, label) => {
    if (label === 'unknown') return;
    coverage[role] = coverage[role] || { source: 'api', parts: [] };
    const part = label === 'lifetime' ? 'lifetime' : 'windowed';
    if (!coverage[role].parts.includes(part)) coverage[role].parts.push(part);
  };

  const sInfo = json.trackStreamsInfo;
  if (sInfo) {
    const w = winFor('trackStreams', 'trackStreamsInfo');
    winData(w).streams = sInfo.totalCount != null
      ? sInfo.totalCount
      : (Array.isArray(sInfo.dataPointList) ? _sum(sInfo.dataPointList) : null);
    roles.push('streams');
    noteWindowPart('streams', w);
  }

  const lInfo = json.trackListenersInfo;
  if (lInfo) {
    const w = winFor('trackListeners', 'trackListenersInfo');
    winData(w).listeners = lInfo.totalCount != null
      ? lInfo.totalCount
      : (Array.isArray(lInfo.dataPointList) ? _sum(lInfo.dataPointList) : null);
    roles.push('listeners');
    noteWindowPart('listeners', w);
  }

  if (json.topTracksInfo && Array.isArray(json.topTracksInfo.trackInfoList)) {
    // ACCUMULATE same-window track lists by ASIN rather than replacing: two
    // bags classified under the same window (e.g. a paged/refreshed top-tracks
    // block) must union, not clobber. Later entries win per ASIN; ASIN-less
    // rows append (they can't be identified across bags).
    const ttInfo = winInfoFor('topTracks', 'topTracksInfo');
    const winLabel = ttInfo.label;
    const ttScope = _entityScopeOf(ttInfo.query);
    const nextList = json.topTracksInfo.trackInfoList;
    if (ttScope) {
      // NUMBERS-17: an album-/song-scoped top-tracks list (the album page sends
      // topTracksQueryV2 with `albumAsin` and NO startTime, so it classifies
      // 'lifetime') counts only that album's slice of each track. It must
      // NEVER merge into the artist-level per-window lists — under the old
      // latest-wins union it overwrote the artist lifetime total per ASIN.
      state.entityTopTracks[`${ttScope.type}:${ttScope.id}`] = {
        entityType: ttScope.type, entityId: ttScope.id, window: winLabel, tracks: nextList,
      };
      // No checklist role: the artist-level topTracks item is not satisfied by
      // an album page (the role registry lives in checklist-spec.js).
    } else {
      const prevList = state.topTracksByWindow[winLabel];
      if (Array.isArray(prevList) && prevList.length) {
        // Re-observations of the SAME row (same asin + globalAsin) collapse,
        // later wins. Two DIFFERENT rows sharing a globalAsin (e.g. single and
        // album versions of one recording) both survive — buildPayload decides
        // how to combine them; the union must not silently drop one.
        const byRow = new Map();
        const keyless = [];
        for (const t of [...prevList, ...nextList]) {
          const rid = _trackRowId(t);
          if (rid != null) byRow.set(rid, t);
          else keyless.push(t);
        }
        state.topTracksByWindow[winLabel] = [...byRow.values(), ...keyless];
      } else {
        state.topTracksByWindow[winLabel] = nextList;
      }
      roles.push('topTracks');
      noteWindowPart('topTracks', winLabel);
    }
  }

  // NC-22: topAlbumsInfo.albumInfoList[] is present on the overview shape and
  // was never read. Window-keyed like topTracks; the legacy payload is
  // untouched (albums ride only in the tagged extension block).
  if (json.topAlbumsInfo && Array.isArray(json.topAlbumsInfo.albumInfoList)) {
    const albWin = winFor('topAlbums', 'topAlbumsInfo');
    const prevAlb = state.albumsByWindow[albWin];
    const nextAlb = json.topAlbumsInfo.albumInfoList;
    if (Array.isArray(prevAlb) && prevAlb.length) {
      const byAsin = new Map();
      const keyless = [];
      for (const a of [...prevAlb, ...nextAlb]) {
        const asin = a && (a.globalAsin != null ? a.globalAsin : a.asin);
        if (asin != null) byAsin.set(String(asin), a); else keyless.push(a);
      }
      state.albumsByWindow[albWin] = [...byAsin.values(), ...keyless];
    } else {
      state.albumsByWindow[albWin] = nextAlb;
    }
    roles.push('topAlbums');
  }

  if (json.fanTiersInfo && Array.isArray(json.fanTiersInfo.fansInfoList)) {
    // Fan counts are NOT available in the 24-hour window — the API returns an
    // empty fansInfoList for that window. Emit the :empty sentinel so the
    // checklist item shows the "seen but unavailable" state and the user is
    // guided to switch to a longer window (Item 6b).
    if (winFor('fanTiers', 'fanTiersInfo') === 'last_24h') {
      roles.push('fanTiers:empty');
    } else {
      for (const tier of json.fanTiersInfo.fansInfoList) {
        if (tier.type === 'FAN')       state.fans = tier.latestCount != null ? tier.latestCount : null;
        if (tier.type === 'SUPER_FAN') state.superFans = tier.latestCount != null ? tier.latestCount : null;
      }
      roles.push('fanTiers');
    }
  }

  if (json.topCountriesInfo && Array.isArray(json.topCountriesInfo.countryInfoList)) {
    // The live bag names are topCountriesForArtistListenersQuery and
    // topCountriesForEntityStreamsQuery — neither is `topCountriesQueryV2`.
    const cInfo = winInfoFor('topCountries', 'topCountriesInfo');
    const scope = _entityScopeOf(cInfo.query);
    const rows = json.topCountriesInfo.countryInfoList.map((c) => ({
      code: c.countryCode != null ? c.countryCode : null,
      name: c.countryCode != null ? c.countryCode : null, // API has no display name
      listeners: c.listeners != null ? c.listeners : null,
      activeListeners: null,
      activePct: null,
    }));
    if (scope) {
      // NC-23: song-/album-scoped countries are per-release geo. They must NEVER
      // land in the artist-level geo block — that is the per-song-into-artist
      // merge the census indicted.
      state.entityGeo[`${scope.type}:${scope.id}`] = {
        entityType: scope.type, entityId: scope.id, window: cInfo.label, countries: rows,
      };
      roles.push('entityGeo');
    } else if (cInfo.label === 'last_24h') {
      // Top-countries data is absent in the 24-hour window (same constraint as fans).
      roles.push('topCountries:empty');
    } else {
      state.countries = rows;
      // HARD-011: key the SAME rows by their own resolved window. The legacy
      // `state.countries` above stays a plain latest-wins bucket (whichever
      // topCountries bag arrived last silently won) — buildPayload below
      // reads from countriesByWindow instead so the account-level `geo`
      // field it emits can never be a DIFFERENT window than the account
      // scalar it rides alongside.
      state.countriesByWindow[cInfo.label] = rows;
      roles.push('topCountries');
      noteWindowPart('topCountries', cInfo.label);
    }
  }

  if (json.streamSourcesInfo && Array.isArray(json.streamSourcesInfo.streamSourcesInfoList)) {
    // {source, percentage} — the shape sync-import's sourceRows and the
    // audience_sources write-model expect. (The old {name, streams} shape made
    // sync-import treat the value as an absolute count and left percentage NULL.)
    const srcWin = winFor('streamSources', 'streamSourcesInfo');
    const srcRows = json.streamSourcesInfo.streamSourcesInfoList.map((s) => ({
      source: s.source != null ? s.source : null,
      percentage: s.percentage != null ? s.percentage : null, // Amazon exposes percentage
    }));
    // LEGACY (byte-compatible): a single untagged latest-wins list.
    state.streamSources = srcRows;
    // NC-20: the live streamSources query IS windowed — key the rows by window
    // in the extension block so a lifetime breakdown and a 7-day breakdown stop
    // overwriting each other silently.
    state.streamSourcesByWindow[srcWin] = srcRows;
    roles.push('streamSources');
    noteWindowPart('streamSources', srcWin);
  }

  if (json.alexaIndexInfo) {
    state.voiceIndexPct = json.alexaIndexInfo.percentage != null ? json.alexaIndexInfo.percentage : null;
    roles.push('alexaIndex');
  }

  if (json.totalVoiceRequestsInfo) {
    const vr = json.totalVoiceRequestsInfo;
    state.voiceRequests = vr.totalCount != null ? vr.totalCount : _sum(vr.dataPointList);
    roles.push('voiceRequests');
  }

  if (json.alexaStreamingDetailsInfo && Array.isArray(json.alexaStreamingDetailsInfo.alexaStreamDetailsInfoList)) {
    state.voiceActions = json.alexaStreamingDetailsInfo.alexaStreamDetailsInfoList.map((a) => ({
      action: a.action,
      count: a.count != null ? a.count : null,
    }));
    // The per-type Alexa breakdown (Artist/Album/Song/Lyric request counts) was
    // parsed into state.voiceActions but never claimed a checklist role, so it
    // silently dropped off the panel. Claim it now (optional role) so the Voice
    // tab's full detail is accounted for. Co-arrives with voiceRequests/alexaIndex.
    roles.push('voiceActions');
  }

  const pList = json.featuredPlaylistsInfo && json.featuredPlaylistsInfo.programmingInfoList;
  const stList = json.featuredStationsInfo && json.featuredStationsInfo.programmingInfoList;
  if (Array.isArray(pList) || Array.isArray(stList)) {
    state.playlists = [...(pList || []), ...(stList || [])].map((p) => ({
      name: p.playlistName != null ? p.playlistName : (p.stationName != null ? p.stationName : (p.name != null ? p.name : null)),
      streams: p.streams != null ? p.streams : null,
    }));
    roles.push('featuredPlaylists');
  }

  for (const r of roles) state.seenRoles.add(r);
  const out = { roles };
  if (Object.keys(coverage).length) out.coverage = coverage;
  if (degraded.size) out.degraded = [...degraded];
  return out;
}

// NC-24: carry granularity (HOUR/DAY/WEEK) + the bag's own timeZone and span
// into the window series. First observation per window wins so a later bag
// cannot silently relabel an already-classified window.
function _noteWindowMeta(state, label, q) {
  if (!label || !q) return;
  if (state.windowMeta[label]) return;
  state.windowMeta[label] = {
    granularity: q.granularity != null ? String(q.granularity) : null,
    timeZone: q.timeZone != null ? String(q.timeZone) : null,
    startTime: q.startTime != null ? String(q.startTime) : null,
    endTime: q.endTime != null ? String(q.endTime) : null,
  };
}

// CAP-1: fixed precedence for the account-level "primary" window — NEVER
// "whichever window the dashboard happened to load first". `Object.keys`
// insertion order on `state.windowData` follows network response arrival, so
// the old fallback made captures taken seconds apart on the same page
// alternate between 7-day/28-day/lifetime account scalars purely on request
// timing (measured: "Amazon account scalars on a different dashboard window
// than their own history"). This list is the SAME window ordering documented
// above for the release-level merge (lifetime, then 7-day, then the rest).
const PRIMARY_WINDOW_PREF = ['last_7_days', 'last_28_days', 'last_24h', 'lifetime'];

function _finiteOrNull(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && /^-?\d+(?:\.\d+)?$/.test(v.replace(/,/g, '').trim())) {
    return Number(v.replace(/,/g, '').trim());
  }
  return null;
}

function _maxOrNull(values) {
  let best = null;
  for (const v of values) if (v != null && (best == null || v > best)) best = v;
  return best;
}

// NUMBERS-17: the release's lifetime streams, read ONLY from the lifetime
// window. Several rows for one recording (single + album version sharing a
// globalAsin) combine by MAX — a sibling row's smaller slice can never replace
// the total. A lifetime reading below any windowed reading of the same track in
// the same capture is impossible, so it is refused (null + reason) rather than
// stored as a cumulative total.
function _resolveLifetime(rowsByWindow, lifetimeObserved) {
  const lifeRows = rowsByWindow.lifetime || [];
  if (!lifeRows.length) {
    return {
      value: null,
      reason: lifetimeObserved ? 'track_absent_from_lifetime_list' : 'lifetime_window_not_observed',
    };
  }
  const value = _maxOrNull(lifeRows.map((r) => r.streams));
  if (value == null) return { value: null, reason: 'lifetime_cell_empty' };
  let windowedMax = null;
  for (const [label, rows] of Object.entries(rowsByWindow)) {
    if (label === 'lifetime' || label === 'unknown') continue;
    const m = _maxOrNull(rows.map((r) => r.streams));
    if (m != null && (windowedMax == null || m > windowedMax)) windowedMax = m;
  }
  if (windowedMax != null && value < windowedMax) {
    return { value: null, reason: 'lifetime_below_windowed_reading' };
  }
  return { value, reason: null };
}

function buildPayload(state) {
  // Primary window: prefer last_7_days (the extension's primary), else the
  // fixed CAP-1 precedence above. ONLY scopes the account-level scalar block
  // below — release rows read each metric from its OWN window.
  const winLabels = Object.keys(state.windowData);
  const primaryLabel = PRIMARY_WINDOW_PREF.find((w) => winLabels.includes(w))
    // A window label PRIMARY_WINDOW_PREF doesn't know about: pick
    // deterministically (alphabetical), never by load-order timing.
    || winLabels.slice().sort()[0]
    || 'last_7_days';
  const primary = state.windowData[primaryLabel] || {};

  // Releases: merge EVERY observed top-tracks window by ASIN so the lifetime
  // totals and the 7-day counts land independently — a capture taken on
  // "Last 3 Years" (classified lifetime) must not discard its per-track totals
  // just because the dashboard also loaded a 7-day widget, and vice versa.
  // allTimeStreams comes only from the lifetime window, last7dStreams only from
  // last_7_days; a window that wasn't observed leaves an honest null. Release
  // order follows the lifetime ranking when present, then 7-day, then the rest.
  const trackWindows = Object.keys(state.topTracksByWindow);
  const orderedWindows = [
    ...trackWindows.filter((w) => w === 'lifetime'),
    ...trackWindows.filter((w) => w === 'last_7_days'),
    ...trackWindows.filter((w) => w !== 'lifetime' && w !== 'last_7_days'),
  ];
  const byTrack = new Map();
  for (const label of orderedWindows) {
    const list = state.topTracksByWindow[label] || [];
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t || typeof t !== 'object') continue;
      const asin = t.globalAsin != null ? t.globalAsin : (t.asin != null ? t.asin : null);
      // ASIN-less rows can't be joined across windows; keep them as standalone
      // rows (per-window key) rather than dropping them.
      const key = asin != null ? `asin:${asin}` : `row:${label}:${i}`;
      let entry = byTrack.get(key);
      if (!entry) {
        entry = { asin, listeners: null, delta: null, rowsByWindow: {}, windows: [] };
        byTrack.set(key, entry);
      }
      (entry.rowsByWindow[label] = entry.rowsByWindow[label] || []).push({
        asin: t.asin != null ? t.asin : null,
        streams: _finiteOrNull(t.streams),
      });
      // listeners/delta: first window in precedence order wins (lifetime first).
      if (entry.listeners == null && t.listeners != null) entry.listeners = t.listeners;
      if (entry.delta == null && t.delta != null) entry.delta = t.delta;
      entry.windows.push(label);
    }
  }
  const lifetimeObserved = Object.prototype.hasOwnProperty.call(state.topTracksByWindow, 'lifetime');
  const releases = [...byTrack.values()].map((e) => {
    const nameEntry = e.asin ? (state.trackNames[e.asin] || null) : null;
    const life = _resolveLifetime(e.rowsByWindow, lifetimeObserved);
    const last7Rows = e.rowsByWindow.last_7_days || [];
    const last7dStreams = _maxOrNull(last7Rows.map((r) => r.streams));
    const lifeRows = e.rowsByWindow.lifetime || [];
    return {
      title: (nameEntry && nameEntry.title) != null ? nameEntry.title : (e.asin != null ? e.asin : null),
      isrc: null,
      allTimeStreams: life.value,
      last7dStreams,
      signals: {
        asin: e.asin,
        listeners: e.listeners,
        delta: e.delta,
        album: nameEntry && nameEntry.album != null ? nameEntry.album : null,
        windows: e.windows,
        // NUMBERS-17: why the lifetime total is null — never another window's
        // figure standing in for it.
        ...(life.reason ? { allTimeStreamsNullReason: life.reason } : {}),
        // Several rows shared this recording's globalAsin: keep every row's
        // reading so nothing is lost when they are combined.
        ...(lifeRows.length > 1 ? { lifetimeRows: lifeRows } : {}),
        ...(last7Rows.length > 1 ? { last7dRows: last7Rows } : {}),
      },
    };
  });

  const windowSeries = winLabels.map((label) => {
    const meta = state.windowMeta[label] || null;
    return {
      window: label,
      streams: state.windowData[label] && state.windowData[label].streams != null ? state.windowData[label].streams : null,
      listeners: state.windowData[label] && state.windowData[label].listeners != null ? state.windowData[label].listeners : null,
      voiceRequests: label === primaryLabel ? state.voiceRequests : null,
      // NC-24 — additive; existing consumers read window/streams/listeners only.
      granularity: meta ? meta.granularity : null,
      timeZone: meta ? meta.timeZone : null,
    };
  });

  // Album-pitch ledger → flat array for the payload signals. Resolve the human
  // album title from the catalog hydrate map (state.trackNames keyed by ASIN)
  // when the pitch record only carried an ASIN; stays honest-null if unresolved.
  const pitchAlbums = Object.values(state.pitchAlbums || {}).map((p) => {
    const hydrated = p.albumAsin ? (state.trackNames[p.albumAsin] || null) : null;
    const albumTitle = p.albumTitle != null
      ? p.albumTitle
      : (hydrated && hydrated.title != null ? hydrated.title : null);
    return {
      albumAsin: p.albumAsin,
      albumTitle,
      status: p.status,
      statusRaw: p.statusRaw,
      pitchDate: p.pitchDate,
      notes: p.notes,
      raw: p.raw,
    };
  });

  return createStreamingPayload({
    platform: PLATFORM,
    artistRef: {
      id: state.artistAsin,
      url: 'https://artists.amazon.com/reports/overview',
      name: state.artistName != null ? state.artistName : null,
    },
    capturedAt: _yesterday(),
    period: { start: null, end: _yesterday(), label: primaryLabel },
    account: {
      followers: state.fans,                 // Amazon "Fans" = cumulative; closest to followers
      monthlyListeners: primary.listeners != null ? primary.listeners : null,
      monthlyActiveListeners: null,
      newActiveListeners: null,
      superListeners: state.superFans,
      streams: primary.streams != null ? primary.streams : null,
      saves: null,
      playlistAdds: null,
      streamsPerListener: null,
    },
    // demographics block: Amazon doesn't expose gender/age, but DOES expose fan tiers
    // (Fans + Super Fans). When both counts are non-null we emit them as a
    // dimension='segments' composition so the renderer can render an audience-segments
    // donut alongside Spotify's Monthly-active/Previously-active/Programmed donut.
    // Composition semantics: Super Fans ⊂ Fans, so:
    //   Super fans  = superFans
    //   Fans (other) = fans - superFans  (the non-super portion of the fan base)
    // Counts AND percentages are emitted (demographicRows accepts both shapes).
    // Honest null when either count is missing (fanTiers tab not visited).
    ...(state.fans != null && state.superFans != null ? {
      demographics: (() => {
        const total = state.fans;
        const superFanCount = state.superFans;
        const otherFanCount = Math.max(0, total - superFanCount);
        // Percentages derived from total fan count (the donut composition).
        const superPct = total > 0 ? Math.round((superFanCount / total) * 100) : 0;
        const otherPct = total > 0 ? 100 - superPct : 0;
        return {
          segments: {
            'Super fans': { pct: superPct, listeners: superFanCount },
            'Fans (other)': { pct: otherPct, listeners: otherFanCount },
          },
        };
      })(),
    } : {}),
    // HARD-011: the account-level scalar block above (monthlyListeners,
    // streams, …) is scoped to `primaryLabel`. `geo`/`sources.streamSources`
    // must ride the SAME window, or a geography card can show a listener sum
    // from one window (e.g. lifetime) stamped with a different window's label
    // (last_7_days) next to a platform tile from the true 7-day scalar — the
    // 28x DB-evidenced mismatch (534 vs 19 listeners, same account/date).
    // `state.countries/state.streamSources` (arrival-order latest-wins) are
    // NOT used here anymore; when the primary window never observed its own
    // countries/sources block the honest answer is empty, not another
    // window's data wearing the wrong label — the full per-window truth still
    // rides in signals.tagged.{geoByWindow,streamSourcesByWindow} below.
    geo: { countries: state.countriesByWindow[primaryLabel] || [], cities: [] },
    releases,
    sources: {
      playlists: state.playlists,
      streamSources: state.streamSourcesByWindow[primaryLabel] || state.streamSources,
    },
    signals: {
      fans: state.fans,
      superFans: state.superFans,
      voiceIndexPct: state.voiceIndexPct,
      voiceRequests: state.voiceRequests,
      voiceActions: state.voiceActions,
      artistAsin: state.artistAsin,
      windowSeries,
      // Album-pitch ledger → sync-import persists these into amazon_album_pitches
      // (migration 020). Resolve the human album title from the catalog hydrate
      // map when the pitch record only carried an ASIN; honest null otherwise.
      pitchAlbums: pitchAlbums,
      ...(state.pitchResponsesSeen > 0 ? { pitchResponsesSeen: state.pitchResponsesSeen } : {}),
      // ── §7 dual-emit extension ───────────────────────────────────────────
      // Every legacy field above keeps its shape; the honest window/provenance
      // record rides here, in a sibling key today's sync-import ignores.
      tagged: {
        blockWindows: state.blockWindows,
        windowMeta: state.windowMeta,
        topTracksByWindow: state.topTracksByWindow,
        topAlbumsByWindow: state.albumsByWindow,
        streamSourcesByWindow: state.streamSourcesByWindow,
        // HARD-011: every observed topCountries window, each under its own
        // true label ({ [window]: { countries, cities: [] } }) — sync-import
        // consumes this to write one audience_geo row set PER window (each
        // stamped with ITS OWN period) instead of collapsing every window
        // into the single primaryLabel-stamped `geo` field above.
        geoByWindow: Object.fromEntries(
          Object.keys(state.countriesByWindow).map((label) => (
            [label, { countries: state.countriesByWindow[label], cities: [] }]
          ))
        ),
        entityGeo: state.entityGeo,
        entityTopTracks: state.entityTopTracks,
        unknownWindows: state._unknownWindows,
        parseIssues: state._parseIssues,
      },
    },
  });
}

module.exports = {
  platform: PLATFORM,
  kind: 'streaming',
  matchers: MATCHERS,
  matches,
  createState,
  shape,
  buildPayload,
  // exported for tests
  _windowLabelFromBody,
  _windowLabelFromQuery,
  _labelFromSpan,
  _bagQueriesByPrefix,
  _entityScopeOf,
};
