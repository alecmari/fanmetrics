'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// spotify-parsers.js — shared pure parsers extracted from the deprecated
// extension/collectors/spotify.js (ESM) for use in the CJS electron tier.
//
// Exports:
//   _parseDemographicsJson(genderData, genderByAge) → { gender, age }
//   _parseLocationJson(locData, cityData) → { countries, cities }
//
// These functions are behavior-identical to the originals; only the module
// format changed (ESM → CJS). DOM fallback branches are preserved but will
// quietly no-op in the Electron main process (no document global).
// ─────────────────────────────────────────────────────────────────────────────

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Convert a short-form number string like "2.8K", "19K" to a Number.
 * @param {string|null|undefined} raw
 * @returns {number|null}
 */
function _parseShortNum(raw) {
  if (raw == null) return null;
  const s = String(raw).replace(/,/g, '').trim();
  const m = s.match(/^([\d.]+)([KkMmBb]?)$/);
  if (!m) {
    const n = parseFloat(s);
    return isNaN(n) ? null : n;
  }
  const base   = parseFloat(m[1]);
  const suffix = m[2].toUpperCase();
  if (suffix === 'K') return Math.round(base * 1_000);
  if (suffix === 'M') return Math.round(base * 1_000_000);
  if (suffix === 'B') return Math.round(base * 1_000_000_000);
  return Math.round(base);
}

/**
 * Extract a numeric field from a JSON blob, searching candidate key paths.
 * @param {any} obj
 * @param {...string} paths
 * @returns {number|null}
 */
function _dig(obj, ...paths) {
  for (const path of paths) {
    try {
      const parts = path.split('.');
      let cur = obj;
      for (const p of parts) {
        if (cur == null) break;
        cur = cur[p];
      }
      if (typeof cur === 'number' && !isNaN(cur)) return cur;
      if (typeof cur === 'string') {
        const n = parseFloat(cur.replace(/,/g, ''));
        if (!isNaN(n)) return n;
      }
    } catch (_) {/* skip */}
  }
  return null;
}

// ---------------------------------------------------------------------------
// Exported parsers
// ---------------------------------------------------------------------------

/**
 * Parse audience-engagement-view/v1/artist/<id>/gender and gender-by-age responses
 * into the contract Demographics shape.
 *
 * Gender real shape (2026-06-09):
 *   { female: string, male: string, nonbinary: string, unknown: string }
 *   Values are listener counts (string numbers), not percentages.
 *
 * Gender-by-age real shape (2026-06-09):
 *   { age_0_17: string, age_18_24: string, ..., age_65: string,
 *     age_0_17_gender: {female, male, nonbinary, unknown}, ... }
 *   Top-level age_* keys are string counts of that age band overall.
 *
 * Also handles legacy s4x-insights-api array shapes as fallback.
 *
 * @param {any|null} genderData    - Response from /gender endpoint (or legacy demographic)
 * @param {any|null} genderByAge   - Response from /gender-by-age endpoint (optional)
 * @returns {{ gender: { male, female, nonBinary, unspecified }, age: Object }}
 */
function _parseDemographicsJson(genderData, genderByAge) {
  let gender = { male: null, female: null, nonBinary: null, unspecified: null };
  let age    = {
    '<18': null, '18-24': null, '25-34': null,
    '35-44': null, '45-54': null, '55-64': null, '65+': null,
  };

  if (genderData) {
    // audience-engagement-view/v1 /gender shape: flat object {female, male, nonbinary, unknown}
    // Values are LISTENER COUNTS (string numbers like "1128"), not percentages.
    // Contract requires percentages (0-100): normalize by dividing by total count.
    if (genderData.male != null || genderData.female != null) {
      const rawMale        = genderData.male        != null ? parseFloat(genderData.male)        : 0;
      const rawFemale      = genderData.female      != null ? parseFloat(genderData.female)      : 0;
      const rawNonBinary   = genderData.nonbinary   != null ? parseFloat(genderData.nonbinary)   : 0;
      const rawUnspecified = genderData.unknown      != null ? parseFloat(genderData.unknown)     : 0;
      const gTotal = rawMale + rawFemale + rawNonBinary + rawUnspecified;

      if (gTotal > 0) {
        // Convert to percentages (0-100), round to 1 decimal
        gender.male        = !isNaN(rawMale)        ? Math.round((rawMale / gTotal) * 1000) / 10 : null;
        gender.female      = !isNaN(rawFemale)      ? Math.round((rawFemale / gTotal) * 1000) / 10 : null;
        gender.nonBinary   = !isNaN(rawNonBinary)   ? Math.round((rawNonBinary / gTotal) * 1000) / 10 : null;
        gender.unspecified = !isNaN(rawUnspecified) ? Math.round((rawUnspecified / gTotal) * 1000) / 10 : null;
      }
    } else {
      // Legacy s4x-insights-api array shape
      const genders = genderData.gender || genderData.genderBreakdown || [];
      if (Array.isArray(genders)) {
        for (const g of genders) {
          const name = (g.name || g.label || '').toLowerCase();
          const pct  = typeof g.percentage === 'number' ? g.percentage
                     : typeof g.value      === 'number' ? g.value
                     : parseFloat(g.percentage ?? g.value ?? 'NaN');
          const val  = isNaN(pct) ? null : pct;
          if (name === 'male')                                       gender.male        = val;
          else if (name === 'female')                                gender.female      = val;
          else if (name.includes('non'))                             gender.nonBinary   = val;
          else if (name.includes('not') || name.includes('unspec')) gender.unspecified = val;
        }
      }
    }
  }

  if (genderByAge) {
    // audience-engagement-view/v1 /gender-by-age shape:
    // top-level age_* keys are LISTENER COUNTS (string numbers), not percentages.
    // Contract requires percentages (0-100): normalize by dividing by total.
    const ageBandDefs = [
      { key: '<18',   raw: genderByAge.age_0_17  },
      { key: '18-24', raw: genderByAge.age_18_24 },
      { key: '25-34', raw: genderByAge.age_25_34 },
      { key: '35-44', raw: genderByAge.age_35_44 },
      { key: '45-54', raw: genderByAge.age_45_54 },
      { key: '55-64', raw: genderByAge.age_55_64 },
      { key: '65+',   raw: genderByAge.age_65    },
    ];
    const ageCounts = ageBandDefs.map(b => ({ ...b, n: b.raw != null ? parseFloat(b.raw) : NaN }));
    const ageTotal = ageCounts.reduce((sum, b) => sum + (isNaN(b.n) ? 0 : b.n), 0);

    if (ageTotal > 0) {
      for (const b of ageCounts) {
        if (!isNaN(b.n)) {
          age[b.key] = Math.round((b.n / ageTotal) * 1000) / 10;
        }
      }
    }
  } else if (genderData) {
    // Legacy s4x-insights-api age array fallback (when only one data blob provided)
    const ages = genderData.age || genderData.ageBreakdown || [];
    if (Array.isArray(ages)) {
      for (const a of ages) {
        const range = (a.range || a.label || a.name || '').trim();
        const pct   = typeof a.percentage === 'number' ? a.percentage
                    : typeof a.value      === 'number' ? a.value
                    : parseFloat(a.percentage ?? a.value ?? 'NaN');
        const val   = isNaN(pct) ? null : pct;
        if (range in age) age[range] = val;
      }
    }
  }

  // DOM fallback for gender (no-ops in Electron main process).
  if (gender.male == null) {
    try {
      const candidates = document.querySelectorAll('[aria-label]');
      for (const el of candidates) {
        const label = (el.getAttribute('aria-label') || '').trim();
        const m = label.match(/^([\d.]+)%\s+(.+)$/);
        if (!m) continue;
        const pct  = parseFloat(m[1]);
        const name = m[2].toLowerCase();
        if (isNaN(pct)) continue;
        if (name === 'male')                                         gender.male        = pct;
        else if (name === 'female')                                  gender.female      = pct;
        else if (name.includes('non'))                               gender.nonBinary   = pct;
        else if (name.includes('not') || name.includes('unspec'))   gender.unspecified = pct;
      }
    } catch (_) {/* ignore */}
  }

  // DOM fallback for age (no-ops in Electron main process).
  if (age['18-24'] == null) {
    try {
      const candidates = document.querySelectorAll('[aria-label]');
      for (const el of candidates) {
        const label = (el.getAttribute('aria-label') || '').trim();
        for (const band of Object.keys(age)) {
          if (label.includes(band)) {
            const m = label.match(/([\d.]+)%/);
            if (m) {
              const pct = parseFloat(m[1]);
              if (!isNaN(pct)) age[band] = pct;
            }
          }
        }
      }
    } catch (_) {/* ignore */}
  }

  return { gender, age };
}

/**
 * Parse audience-engagement-view/v1/artist/<id>/locations and top-cities responses.
 *
 * Locations real shape (2026-06-09):
 *   { geography: [{ name: string, num: number, activeListeners: number,
 *                   pctActiveListeners: number, pctMonthlyListeners: number }] }
 *   (geography is an array of country objects — no code field; name = country name)
 *
 * Top-cities real shape (2026-06-09):
 *   { geography: [{ name: string, num: number, region: string, country: string }] }
 *   (country = ISO code or country name from the API)
 *
 * Also handles legacy s4x-insights-api shapes (countries/cities arrays) as fallback.
 *
 * @param {any|null} locData   - Response from /locations endpoint
 * @param {any|null} cityData  - Response from /top-cities endpoint (optional)
 * @returns {{ countries: Array, cities: Array }}
 */
function _parseLocationJson(locData, cityData) {
  const countries = [];
  const cities    = [];

  if (locData) {
    // audience-engagement-view/v1 shape: geography array of country objects
    const geoArr = locData.geography;
    if (Array.isArray(geoArr)) {
      for (const c of geoArr) {
        // num, activeListeners, pctActiveListeners may be strings ("97", "53") or numbers
        const numVal        = c.num        != null ? parseFloat(c.num)        : null;
        const activeVal     = c.activeListeners != null ? parseFloat(c.activeListeners) : null;
        const pctActiveVal  = c.pctActiveListeners != null ? parseFloat(c.pctActiveListeners) : null;
        const pctMonthlyVal = c.pctMonthlyListeners != null ? parseFloat(c.pctMonthlyListeners) : null;

        countries.push({
          code:            c.code || c.countryCode || null,
          name:            c.name || null,
          // num = total listener count (may be string)
          listeners:       !isNaN(numVal) ? numVal : _dig(c, 'listeners', 'totalListeners'),
          activeListeners: !isNaN(activeVal) ? activeVal : _dig(c, 'activeListeners', 'active_listeners'),
          // pctActiveListeners is 0-100 from the API (may be string)
          activePct:       !isNaN(pctActiveVal) ? pctActiveVal
                             : (!isNaN(pctMonthlyVal) ? pctMonthlyVal
                               : _dig(c, 'activePct', 'active_pct', 'activeFraction')),
        });
      }
    } else {
      // Legacy s4x-insights-api shape: countries array
      const raw = locData.countries || (locData.data && locData.data.countries) || [];
      for (const c of raw) {
        const frac = _dig(c, 'activePct', 'active_pct', 'activeFraction');
        countries.push({
          code:            c.code || c.countryCode || null,
          name:            c.name || c.country || null,
          listeners:       _dig(c, 'listeners', 'totalListeners'),
          activeListeners: _dig(c, 'activeListeners', 'active_listeners'),
          activePct:       frac != null ? (frac > 1 ? frac : frac * 100) : null,
        });
      }

      // Legacy: cities embedded in location response
      const rawCities = locData.cities || (locData.data && locData.data.cities) || [];
      for (const c of rawCities) {
        cities.push({
          name:      c.name || c.city || null,
          region:    c.region || c.state || null,
          country:   c.countryCode || c.country || null,
          listeners: _dig(c, 'listeners', 'totalListeners'),
        });
      }
    }
  }

  // Parse top-cities from dedicated endpoint (audience-engagement-view/v1)
  if (cityData) {
    const cityArr = cityData.geography;
    if (Array.isArray(cityArr)) {
      for (const c of cityArr) {
        // num may be a string number
        const numVal = c.num != null ? parseFloat(c.num) : null;
        cities.push({
          name:      c.name || null,
          region:    c.region || null,
          country:   c.country || null,
          listeners: !isNaN(numVal) ? numVal : _dig(c, 'listeners', 'totalListeners'),
        });
      }
    } else {
      // Legacy: cities embedded in a cities/data object
      const rawCities = cityData.cities || (cityData.data && cityData.data.cities) || [];
      for (const c of rawCities) {
        cities.push({
          name:      c.name || c.city || null,
          region:    c.region || c.state || null,
          country:   c.countryCode || c.country || null,
          listeners: _dig(c, 'listeners', 'totalListeners'),
        });
      }
    }
  }

  return { countries, cities };
}

// ---------------------------------------------------------------------------
// Source-of-streams passive capture helpers (relocated from extension)
// ---------------------------------------------------------------------------

/** URL fragments plausibly carrying source-of-streams data (case-insensitive check). */
const SOURCE_URL_PATTERNS = [
  'stream-source', 'streams-by-source', 'source-breakdown',
  'discovery-breakdown', 'streams-discovery', 'song-view',
  'music-view', 'track-source', 'audience-engagement-view',
];

function _isSourceUrl(url) {
  if (!url) return false;
  const lo = url.toLowerCase();
  if (!lo.includes('source') && !lo.includes('discovery')) return false;
  return SOURCE_URL_PATTERNS.some(p => lo.includes(p));
}

const _sourceCaptured = [];
const SOURCE_CAP_COUNT = 10;
const SOURCE_CAP_BYTES = 64 * 1024;

function _storeSourceCapture(url, json) {
  if (_sourceCaptured.length >= SOURCE_CAP_COUNT) return;
  try {
    const s = JSON.stringify(json);
    if (s.length > SOURCE_CAP_BYTES) return;
    _sourceCaptured.push({ url, json });
  } catch (_) {/* ignore */}
}

function _getSourceCaptures() { return _sourceCaptured.slice(); }
function _clearSourceCaptures() { _sourceCaptured.length = 0; }

function _normalizeSourceArray(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const rows = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const name = item.sourceName || item.source || item.name || null;
    if (!name) continue;
    const rawPct   = item.percentage !== undefined ? item.percentage
                   : item.pct        !== undefined ? item.pct
                   : item.share      !== undefined ? item.share : null;
    const rawCount = item.streams !== undefined ? item.streams
                   : item.count   !== undefined ? item.count
                   : item.plays   !== undefined ? item.plays : null;
    if (rawPct !== null) {
      const pct = parseFloat(rawPct);
      if (!isNaN(pct)) {
        const norm = pct <= 1.0 && pct >= 0 ? pct * 100 : pct;
        rows.push({ source: String(name), percentage: Math.round(norm * 10) / 10 });
      }
    } else if (rawCount !== null) {
      const n = parseFloat(rawCount);
      if (!isNaN(n)) rows.push({ source: String(name), _count: n });
    }
  }
  if (rows.length === 0) return null;
  if (rows.some(r => '_count' in r)) {
    const total = rows.reduce((s, r) => s + (r._count || 0), 0);
    if (total <= 0) return null;
    return rows.map(r => ({
      source: r.source,
      percentage: Math.round((r._count / total) * 1000) / 10,
      streamsRaw: r._count,
    }));
  }
  return rows;
}

function _normalizeSourceMap(obj) {
  const rows = [];
  for (const [key, val] of Object.entries(obj)) {
    if (!val || typeof val !== 'object') {
      const n = parseFloat(val);
      if (!isNaN(n)) {
        const norm = n <= 1.0 && n >= 0 ? n * 100 : n;
        rows.push({ source: key, percentage: Math.round(norm * 10) / 10 });
      }
      continue;
    }
    const rawPct   = val.percentage !== undefined ? val.percentage
                   : val.pct        !== undefined ? val.pct
                   : val.share      !== undefined ? val.share : null;
    const rawCount = val.streams !== undefined ? val.streams
                   : val.count   !== undefined ? val.count : null;
    if (rawPct !== null) {
      const pct = parseFloat(rawPct);
      if (!isNaN(pct)) {
        const norm = pct <= 1.0 && pct >= 0 ? pct * 100 : pct;
        rows.push({ source: key, percentage: Math.round(norm * 10) / 10 });
      }
    } else if (rawCount !== null) {
      const n = parseFloat(rawCount);
      if (!isNaN(n)) rows.push({ source: key, _count: n });
    }
  }
  if (rows.length === 0) return null;
  if (rows.some(r => '_count' in r)) {
    const total = rows.reduce((s, r) => s + (r._count || 0), 0);
    if (total <= 0) return null;
    return rows.map(r => ({
      source: r.source,
      percentage: Math.round((r._count / total) * 1000) / 10,
      streamsRaw: r._count,
    }));
  }
  return rows;
}

/**
 * Map a passively captured response to canonical streamSources shape.
 * Returns null for unrecognized shapes.
 *
 * Recognized:
 *   A: {sources:[{sourceName|source|name, percentage|pct|share}]}  — percentage array
 *   B: {sources:[{sourceName|source|name, streams|count|plays}]}   — count array
 *   C: {chartData|breakdown|sourceBreakdown:{<name>:{pct|streams}}} — object map
 *   D: {discovery:[{source, streams|percentage}]}                   — discovery array
 *   E: {streamSources:[{source|name, percentage|streams}]}          — contract shape
 *
 * @param {any} json
 * @returns {Array|null}
 */
function _parseStreamSources(json) {
  if (!json || typeof json !== 'object') return null;
  if (Array.isArray(json.streamSources)) return _normalizeSourceArray(json.streamSources);
  if (Array.isArray(json.sources))       return _normalizeSourceArray(json.sources);
  if (Array.isArray(json.discovery))     return _normalizeSourceArray(json.discovery);
  for (const key of ['chartData', 'breakdown', 'sourceBreakdown', 'data']) {
    if (json[key] && typeof json[key] === 'object' && !Array.isArray(json[key])) {
      const r = _normalizeSourceMap(json[key]);
      if (r !== null) return r;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Per-song surfaces (NC-1..5) — parser-honesty rules CAP-21..33 apply to every
// function below:
//   • no Math.round of a fraction (a rate is a rate; rounding it invents data);
//   • no renormalisation (percentages are reported as the API reported them);
//   • no fabricated dates and no fabricated zeroes — a missing value is null;
//   • a body matching no known shape yields null and the caller counts a parse
//     issue, exactly as the artist-level parsers already do.
// S4A sends numbers as JSON STRINGS on these endpoints, so `_strictNum` is the
// single coercion point: it accepts a finite number or a numeric string and
// returns null for anything else — including the empty string S4A uses for
// "no value" in `period_change`.
// ---------------------------------------------------------------------------

function _strictNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function _str(v) { return typeof v === 'string' && v !== '' ? v : null; }

/**
 * Per-song COUNTRY aggregate —
 * song-stats-view/v1/artist/<id>/recording/<rid>/streams/country/aggregate.
 * Live shape: { geography: [{ name: "US", num: "1312", localized_country: "…" }] }
 * `name` is the ISO code; `localized_country` is the display name (may be absent).
 * @returns {Array<{code, name, streams}>|null} null when the shape is unknown.
 */
function _parseSongCountryAggregate(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.geography)) return null;
  const rows = [];
  for (const g of json.geography) {
    if (!g || typeof g !== 'object') continue;
    const code = _str(g.name) || _str(g.code) || _str(g.country_code);
    if (!code) continue; // no identity → dropped, never keyed on a guess
    rows.push({
      code,
      // Honest null when the API sent no display name — never echo the code as
      // if it were a name.
      name: _str(g.localized_country) || _str(g.localizedCountry) || null,
      streams: _strictNum(g.num),
    });
  }
  return rows.length ? rows : null;
}

/**
 * Per-song CITY aggregate — …/recording/<rid>/streams/city/aggregate.
 * Live shape: { geography: [{ name: "Chicago", num: "103", region: "IL", country: "US" }] }
 * @returns {Array<{name, region, country, streams}>|null}
 */
function _parseSongCityAggregate(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.geography)) return null;
  const rows = [];
  for (const g of json.geography) {
    if (!g || typeof g !== 'object') continue;
    const name = _str(g.name);
    if (!name) continue;
    rows.push({
      name,
      region: _str(g.region),
      country: _str(g.country),
      streams: _strictNum(g.num),
    });
  }
  return rows.length ? rows : null;
}

/**
 * Per-song COUNTRY timeline — …/recording/<rid>/streams/country/timeline
 * (with and without an explicit `countries=` filter).
 * Live shape: { countryTimelines: [{ countryCode, timelinePoint: [{ date, num }] }] }
 * Dates come from the response and are NEVER synthesised: a point with no date
 * is dropped rather than being given one.
 * @returns {Array<{countryCode, points:Array<{date, streams}>}>|null}
 */
function _parseSongCountryTimeline(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.countryTimelines)) return null;
  const rows = [];
  for (const t of json.countryTimelines) {
    if (!t || typeof t !== 'object') continue;
    const countryCode = _str(t.countryCode) || _str(t.country_code) || _str(t.name);
    if (!countryCode) continue;
    const raw = Array.isArray(t.timelinePoint) ? t.timelinePoint
      : (Array.isArray(t.timelinePoints) ? t.timelinePoints : []);
    const points = [];
    for (const p of raw) {
      if (!p || typeof p !== 'object') continue;
      const date = _str(p.date) || _str(p.x);
      if (!date) continue; // no date ⇒ no point (never fabricate one)
      points.push({ date, streams: _strictNum(p.num != null ? p.num : p.y) });
    }
    rows.push({ countryCode, points });
  }
  return rows.length ? rows : null;
}

// The metric blocks S4A returns on the per-song /stats endpoint. Every one is
// carried through; `streams_per_listener` is a RATE and is never rounded.
const SONG_STAT_METRICS = ['streams', 'listeners', 'streams_per_listener', 'playlist_adds', 'saves'];

/**
 * Per-song windowed stats — song-stats-view/v1/…/recording/<rid>/stats
 *   ?country&fromDate&toDate  (NC-4, CAP-30)
 *
 * Live shape per metric:
 *   { current_period_timeseries: [{ x: "<date>", y: "<value>" }],
 *     current_period_agg: "2814", previous_period_agg: "3338",
 *     period_change: "", period_change_pct: -15.698… }
 *
 * CAP-24/25: `previous_period_agg` and `period_change_pct` describe the period
 * BEFORE the requested window. They are emitted inside the same window-tagged
 * object as the current value so they can never be read as belonging to another
 * window — and `period_change`'s empty string becomes null, not 0.
 * @returns {Object|null} { [metric]: { current, previous, changePct, series } }
 */
function _parseSongStats(json) {
  if (!json || typeof json !== 'object') return null;
  const out = {};
  for (const key of SONG_STAT_METRICS) {
    const block = json[key];
    if (!block || typeof block !== 'object') continue;
    const rawSeries = Array.isArray(block.current_period_timeseries) ? block.current_period_timeseries : [];
    const series = [];
    for (const pt of rawSeries) {
      if (!pt || typeof pt !== 'object') continue;
      const date = _str(pt.x) || _str(pt.date);
      if (!date) continue;
      series.push({ date, value: _strictNum(pt.y != null ? pt.y : pt.value) });
    }
    out[key] = {
      current: _strictNum(block.current_period_agg),
      previous: _strictNum(block.previous_period_agg),
      // Reported as the API reported it — not re-derived from current/previous.
      changePct: _strictNum(block.period_change_pct),
      change: _strictNum(block.period_change),
      series,
    };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Per-song lifetime + metadata — song-stats-view/v2/…/recording/<rid>/info (NC-5).
 * `total_stream_count` is a TRUE lifetime figure, independent of any
 * `time-filter`; it is the one per-song number that carries no window claim.
 * @returns {{trackId, title, releaseDate, imageUrl, lifetimeStreams}|null}
 */
function _parseSongInfo(json) {
  if (!json || typeof json !== 'object') return null;
  const meta = (json.metadata && typeof json.metadata === 'object') ? json.metadata : {};
  const lifetime = _strictNum(json.total_stream_count != null ? json.total_stream_count : json.totalStreamCount);
  const trackId = _str(meta.id);
  if (lifetime == null && !trackId) return null;
  return {
    trackId,
    title: _str(meta.name),
    releaseDate: _str(meta.release_date),
    imageUrl: _str(meta.image_url),
    lifetimeStreams: lifetime,
  };
}

module.exports = {
  _parseDemographicsJson,
  _parseLocationJson,
  _parseStreamSources,
  _storeSourceCapture,
  _getSourceCaptures,
  _clearSourceCaptures,
  // Per-song surfaces (wave B)
  _strictNum,
  _parseSongCountryAggregate,
  _parseSongCityAggregate,
  _parseSongCountryTimeline,
  _parseSongStats,
  _parseSongInfo,
  SONG_STAT_METRICS,
};
