'use strict';

/**
 * electron/internal-tier/observer/shapers/spotify.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Track A — passive capture shaper for Spotify for Artists (S4A).
 *
 * This module contains the PURE parsing logic salvaged from
 * extension/collectors/spotify.js.  All fetch/XHR interception, Bearer/
 * client-token capture, replay request code, _waitForAuthHeader, plan(),
 * detectAuth(), and browser-control bits have been DROPPED — they are
 * dead in the passive CDP model where the cdp-observer feeds us the
 * already-decoded JSON body.
 *
 * Public API:
 *   shape(parsedJson, { window, urlParams })
 *     → { role, fields }   where `role` identifies which parsed fragment
 *                           this body represents, and `fields` is the
 *                           extracted result matching the old collector's
 *                           contract shape.
 *
 * Internal helpers (exported for testing under the _* convention):
 *   _parseStatsJson(statsData)
 *   _parseLocationJson(locData, cityData)
 *   _parseDemographicsJson(genderData, genderByAge)
 *   _parseSegmentsJson(segData)
 *   _parseReleasesJson(relData)
 *   _parseCapturedAt(metaData)
 *   _extractProfile(data)
 *   _parseShortNum(raw)
 *   _dig(obj, ...paths)
 *
 * Design refs:
 *   TRACK-A-PASSIVE-CAPTURE.md §2.2 step 3, §7 Step 0b class 1
 *   PARITY-CRITERIA.md §9  S4A-*
 * ─────────────────────────────────────────────────────────────────────────────
 */

// ─────────────────────────────────────────────────────────────────────────────
// Internal numeric helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Strip IEEE-754 multiplication noise WITHOUT inventing or destroying precision.
 * 1.2 * 1000 is 1200.0000000000002 in binary floating point; 15 significant
 * digits is more than any platform-reported metric carries, so re-rounding
 * there removes only the artefact.
 * @param {number} n
 * @returns {number|null}
 */
function _defuzz(n) {
  if (!Number.isFinite(n)) return null;
  const fixed = Number(n.toPrecision(15));
  return Object.is(fixed, -0) ? 0 : fixed;
}

/**
 * Convert a short-form number string like "2.8K", "19K" to a Number.
 *
 * PARSER-HONESTY (CAP-21, spec §2.4) — 2026-08-17
 * ─────────────────────────────────────────────────────────────────────────
 * This function used to `Math.round()` EVERY result, including the no-suffix
 * branch. That integer-truncated every fractional metric at the parse
 * boundary: `streams_per_listener` "1.91" became 2, an `activePct` of 0.69
 * became 1, and a "1.25K" became 1250 only by luck (a "1.2345K" became 1235).
 * Rounding a rate is fabricated precision in the §2.4 sense — the platform
 * reported a fraction and we published an integer it never sent.
 *
 * The value the platform sent is now preserved verbatim:
 *   - no suffix  → the parsed float, unrounded ("1.91" → 1.91, "5362" → 5362)
 *   - K/M/B      → base × multiplier, de-fuzzed only (see `_defuzz`)
 * Thousands separators are still stripped first, so "1,399" → 1399 (CAP-29).
 *
 * @param {string|number|null|undefined} raw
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
  const base = parseFloat(m[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = m[2].toUpperCase();
  // CAP-21: never round. The suffix multiply is exact for every value Spotify
  // renders; _defuzz only removes the binary-float artefact of the multiply.
  if (suffix === 'K') return _defuzz(base * 1_000);
  if (suffix === 'M') return _defuzz(base * 1_000_000);
  if (suffix === 'B') return _defuzz(base * 1_000_000_000);
  return base;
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

// ─────────────────────────────────────────────────────────────────────────────
// Internal: profile feed parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Read a field that must be a human-readable string, or null.
 * A non-string (object/array) is NOT stringified — `String({})` is the
 * "[object Object]" fabrication CAP-25 is about, and `nm.trim()` in the outer
 * shaper would throw on it.
 * @param {any} v
 * @returns {string|null}
 */
function _stringField(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/**
 * Extract followers and monthly listeners from artist-identity-view profile JSON.
 *
 * CAP-22 STATUS (2026-08-17): the catalogued premise — "the documented shape
 * requires dotted `followers.totalCount`" — is REFUTED (see
 * docs/alpha/1.0.2-BUG-CATALOG/KILLED.md). The recorded live profile bodies
 * (tests/fixtures/capture-replay/spotify/profile--*.json) carry `name` and
 * verification flags only; there is no followers field, nested or flat. The
 * dotted candidates below are therefore added as tolerance, not as a fix for a
 * defect that was ever fired.
 *
 * Two REAL honesty defects in this function are fixed:
 *   - `monthlyListenersFormatted` was fed to `_dig`, whose `parseFloat` turns a
 *     rendered "1.2K" into 1.2 — a 1200-listener artist recorded as 1. Formatted
 *     candidates now go through `_parseShortNum`, and only after the numeric
 *     candidates have failed.
 *   - a non-string `name` was passed through, and the outer shaper
 *     (electron/capture/shapers/spotify.js:749) calls `.trim()` on it. It now
 *     degrades to null.
 *
 * @param {any} data
 * @returns {{ followers: number|null, monthlyListeners: number|null, name: string|null }}
 */
function _extractProfile(data) {
  const followers = _dig(
    data,
    'followers', 'followers.totalCount', 'followers.count', 'followers.total',
    'totalCount', 'count', 'stats.followers',
  );
  let monthlyListeners = _dig(
    data,
    'monthlyListeners', 'monthly_listeners',
    'monthlyListeners.total', 'stats.monthlyListeners',
  );
  if (monthlyListeners == null) {
    // Rendered/abbreviated forms — parsed with the short-number reader, never
    // with a bare parseFloat (which silently drops the K/M suffix).
    const formatted = _stringField(data?.monthlyListenersFormatted)
                   ?? _stringField(data?.monthly_listeners_formatted);
    if (formatted != null) monthlyListeners = _parseShortNum(formatted);
  }
  return {
    followers,
    monthlyListeners,
    name: _stringField(data?.name)
       ?? _stringField(data?.artistName)
       ?? _stringField(data?.displayName),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: audience stats parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse an audience-engagement-view/v1/artist/<id>/stats JSON response into
 * account metrics.
 *
 * Real shape (2026-06-09, audience-engagement-view/v1):
 *   { streams, listeners, streams_per_listener, playlist_adds, saves, followers,
 *     monthly_active_listeners }
 *   Each top-level key is an object with current_period_agg (string number).
 *   EXCEPT monthly_active_listeners which has a nested structure.
 *
 * @param {any|null} statsData
 * @returns {{ monthlyActiveListeners, streams, streamsPerListener, saves, playlistAdds, followers, monthlyListeners }}
 */
function _parseStatsJson(statsData) {
  const out = {
    monthlyActiveListeners: null,
    monthlyListeners:       null,
    streams:                null,
    streamsPerListener:     null,
    saves:                  null,
    playlistAdds:           null,
    followers:              null,
  };

  if (statsData) {
    const s = statsData;

    if (s.streams?.current_period_agg != null) {
      out.streams = _parseShortNum(String(s.streams.current_period_agg));
    }
    if (s.streams_per_listener?.current_period_agg != null) {
      out.streamsPerListener = _parseShortNum(String(s.streams_per_listener.current_period_agg));
    }
    if (s.saves?.current_period_agg != null) {
      out.saves = _parseShortNum(String(s.saves.current_period_agg));
    }
    if (s.playlist_adds?.current_period_agg != null) {
      out.playlistAdds = _parseShortNum(String(s.playlist_adds.current_period_agg));
    }
    if (s.followers?.current_period_agg != null) {
      out.followers = _parseShortNum(String(s.followers.current_period_agg));
    }
    if (s.listeners?.current_period_agg != null) {
      out.monthlyListeners = _parseShortNum(String(s.listeners.current_period_agg));
    }

    const mal = s.monthly_active_listeners;
    if (mal) {
      if (mal.monthlyActiveListeners?.currentPeriodAgg != null) {
        out.monthlyActiveListeners = _parseShortNum(String(mal.monthlyActiveListeners.currentPeriodAgg));
      } else if (mal.monthlyActiveListeners != null && typeof mal.monthlyActiveListeners !== 'object') {
        out.monthlyActiveListeners = _parseShortNum(String(mal.monthlyActiveListeners));
      }
      if (out.monthlyListeners == null && mal.monthlyListeners?.currentPeriodAgg != null) {
        out.monthlyListeners = _parseShortNum(String(mal.monthlyListeners.currentPeriodAgg));
      }
    }

    // Legacy s4x-insights-api shape fallback (array of metrics)
    if (out.streams == null) {
      const metrics = statsData.metrics || statsData.data;
      if (Array.isArray(metrics)) {
        for (const m of metrics) {
          const name  = (m.name || m.metricName || '').toLowerCase();
          const value = m.value ?? m.count ?? m.total ?? null;
          const n     = typeof value === 'number' ? value : _parseShortNum(String(value ?? ''));
          if (name.includes('monthly active') || name.includes('monthly_active')) {
            out.monthlyActiveListeners = n;
          } else if (name === 'streams' || name === 'total_streams') {
            out.streams = n;
          } else if (name.includes('streams') && name.includes('listener')) {
            out.streamsPerListener = n;
          } else if (name === 'saves' || name === 'track_saves') {
            out.saves = n;
          } else if (name.includes('playlist') && name.includes('add')) {
            out.playlistAdds = n;
          }
        }
      }
    }
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: location parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse audience-engagement-view/v1/artist/<id>/locations and top-cities
 * responses into the geo shape.
 *
 * Locations real shape (2026-06-09):
 *   { geography: [{ name: string, num: number|string, activeListeners: number|string,
 *                   pctActiveListeners: number|string, pctMonthlyListeners: number|string }] }
 *   (geography is an array of country objects — NO code field; name = country name only)
 *
 * Top-cities real shape (2026-06-09):
 *   { geography: [{ name: string, num: number|string, region: string, country: string }] }
 *   (country = ISO-2 code from the API)
 *
 * KEY PARITY CONTRACT (S4A-VAL-1):
 *   countries[].code === null  (Spotify locations has name only; no ISO code available)
 *
 * KEY PARITY CONTRACT (S4A-VAL-2):
 *   cities[].country === ISO-2 string (e.g. 'GB')  in audience_geo.code field
 *
 * @param {any|null} locData   - Response from /locations endpoint
 * @param {any|null} cityData  - Response from /top-cities endpoint (optional)
 * @returns {{ countries: Array, cities: Array }}
 */
function _parseLocationJson(locData, cityData) {
  const countries = [];
  const cities    = [];

  if (locData) {
    const geoArr = locData.geography;
    if (Array.isArray(geoArr)) {
      for (const c of geoArr) {
        // CAP-29: `parseFloat('1,399')` is 1 — it stops at the separator, so a
        // four-figure country silently became a single-digit one. The module's
        // own `_parseShortNum` strips separators (and, since CAP-21, no longer
        // rounds), so it is the reader for every geo scalar.
        const numVal        = _parseShortNum(c.num);
        const activeVal     = _parseShortNum(c.activeListeners);
        const pctActiveVal  = _parseShortNum(c.pctActiveListeners);
        const pctMonthlyVal = _parseShortNum(c.pctMonthlyListeners);

        countries.push({
          // S4A-VAL-1: Spotify /locations has NO code field — always null
          code:            c.code || c.countryCode || null,
          name:            c.name || null,
          // CAP-29: the old guard was `!isNaN(numVal)`, and `isNaN(null)` is
          // false — so an ABSENT `num` short-circuited to a null listener count
          // and the `_dig` fallback below was never reached.
          listeners:       numVal    != null ? numVal    : _dig(c, 'listeners', 'totalListeners'),
          activeListeners: activeVal != null ? activeVal : _dig(c, 'activeListeners', 'active_listeners'),
          activePct:       pctActiveVal  != null ? pctActiveVal
                             : (pctMonthlyVal != null ? pctMonthlyVal
                               : _dig(c, 'activePct', 'active_pct', 'activeFraction')),
        });
      }
    } else {
      // Legacy s4x-insights-api shape: countries array
      const raw = locData.countries || locData.data?.countries || [];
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
      const rawCities = locData.cities || locData.data?.cities || [];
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
        // S4A-VAL-2: city.country is ISO-2 from the API → stored in audience_geo.code
        // CAP-29: same separator-safe reader and same corrected null guard as
        // the country branch above.
        const numVal = _parseShortNum(c.num);
        cities.push({
          name:      c.name || null,
          region:    c.region || null,
          country:   c.country || null,
          listeners: numVal != null ? numVal : _dig(c, 'listeners', 'totalListeners'),
        });
      }
    } else {
      const rawCities = cityData.cities || cityData.data?.cities || [];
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

// ─────────────────────────────────────────────────────────────────────────────
// Internal: demographics parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse audience-engagement-view/v1/artist/<id>/gender and gender-by-age
 * responses into the Demographics shape.
 *
 * Gender real shape (2026-06-09):
 *   { female: string, male: string, nonbinary: string, unknown: string }
 *   Values are LISTENER COUNTS (e.g. "1128") — NOT percentages.
 *   Contract requires percentages (0-100): divide by total × 100, 1-decimal.
 *
 * Gender-by-age real shape (2026-06-09):
 *   { age_0_17: string, age_18_24: string, ..., age_65: string, ... }
 *   Top-level age_* keys are LISTENER COUNTS — normalize same way.
 *
 * KEY PARITY CONTRACT (S4A-VAL-3):
 *   Gender/age values are percentages (0–100), 1-decimal, computed as
 *   raw count ÷ total × 100.
 *
 * PARSER-HONESTY (CAP-26, spec §2.4 / §7 dual-emit) — 2026-08-17
 * ─────────────────────────────────────────────────────────────────────────
 * The percentage maps above are a DERIVED view. Deriving them here loses the
 * platform's own numbers and the denominator they were divided by, which is
 * exactly the precision-fabrication §2.4 forbids. `sync-import`'s
 * `demographicRows()` turns EVERY enumerable key of this return value into an
 * `audience_demographics` dimension, so the honest data cannot ride as a plain
 * sibling key without inventing DB dimensions. It is therefore attached as a
 * NON-ENUMERABLE `rawCounts` property: object spread, `Object.values`,
 * `JSON.stringify` and `demographicRows` all skip it, so the legacy payload
 * stays byte-compatible, while tests and a future Wave-5 read model can read:
 *
 *   rawCounts = {
 *     gender: { male, female, nonBinary, unspecified },   // platform COUNTS
 *     genderTotal,                  // observed denominator (never assumed)
 *     age: { '<18', '18-24', … },   // platform COUNTS per recognised band
 *     ageTotal,                     // denominator INCLUDING unrecognised bands
 *     ageExtraBands,                // { rawKey: count } bands we have no label for
 *     ageDenominatorComplete,       // false when unrecognised bands exist
 *     source: 'counts' | 'percentages' | 'none',
 *   }
 *
 * Two behaviour fixes ride here, both invisible to the pinned fixtures:
 *   - An ABSENT gender key no longer defaults to a fabricated `0` count; it
 *     stays `null` in both the count and the percentage map. A real `"0"` in
 *     the body still parses to a real zero.
 *   - The age denominator is the sum of EVERY scalar `age_*` band in the body,
 *     not only the seven we happen to have labels for (CAP-26). Previously an
 *     added/renamed band was dropped from the denominator and the survivors
 *     were inflated to sum to 100.
 *
 * @param {any|null} genderData   - Response from /gender endpoint
 * @param {any|null} genderByAge  - Response from /gender-by-age endpoint (optional)
 * @returns {{ gender: object, age: object }} plus non-enumerable `rawCounts`
 */
function _parseDemographicsJson(genderData, genderByAge) {
  let gender = { male: null, female: null, nonBinary: null, unspecified: null };
  let age    = {
    '<18': null, '18-24': null, '25-34': null,
    '35-44': null, '45-54': null, '55-64': null, '65+': null,
  };

  // Honest companion record — attached non-enumerably at the end (see jsdoc).
  const rawCounts = {
    gender: { male: null, female: null, nonBinary: null, unspecified: null },
    genderTotal: null,
    age: {
      '<18': null, '18-24': null, '25-34': null,
      '35-44': null, '45-54': null, '55-64': null, '65+': null,
    },
    ageTotal: null,
    ageExtraBands: {},
    ageDenominatorComplete: true,
    source: 'none',
  };

  // Parse a body value into a finite count, or null. Never coerces absence to 0.
  const _strictCount = (v) => {
    if (v == null) return null;
    if (typeof v === 'object') return null;
    const n = parseFloat(String(v).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  };

  if (genderData) {
    // audience-engagement-view/v1 /gender shape: flat object with LISTENER COUNTS
    if (genderData.male != null || genderData.female != null) {
      rawCounts.source = 'counts';
      const rawMale        = _strictCount(genderData.male);
      const rawFemale      = _strictCount(genderData.female);
      const rawNonBinary   = _strictCount(genderData.nonbinary);
      const rawUnspecified = _strictCount(genderData.unknown);
      rawCounts.gender = {
        male:        rawMale,
        female:      rawFemale,
        nonBinary:   rawNonBinary,
        unspecified: rawUnspecified,
      };
      // Denominator is the sum of the counts the platform actually sent.
      const present = [rawMale, rawFemale, rawNonBinary, rawUnspecified].filter((n) => n != null);
      const gTotal = present.reduce((s, n) => s + n, 0);
      rawCounts.genderTotal = present.length > 0 ? gTotal : null;

      if (gTotal > 0) {
        // S4A-VAL-3: convert to percentages (0-100), round to 1 decimal.
        // An absent key stays null — it is unknown, not zero.
        const pct = (n) => (n == null ? null : Math.round((n / gTotal) * 1000) / 10);
        gender.male        = pct(rawMale);
        gender.female      = pct(rawFemale);
        gender.nonBinary   = pct(rawNonBinary);
        gender.unspecified = pct(rawUnspecified);
      }
    } else {
      // Legacy s4x-insights-api array shape (values already percentages)
      const genders = genderData.gender || genderData.genderBreakdown || [];
      if (Array.isArray(genders) && genders.length > 0) rawCounts.source = 'percentages';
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
    // audience-engagement-view/v1 /gender-by-age: top-level age_* are LISTENER COUNTS.
    // The same body ALSO carries `age_<band>_gender` OBJECTS (live fixture
    // 2026-08-15) — those are nested breakdowns, never bands, and _strictCount
    // rejects them.
    const RECOGNISED = {
      age_0_17:  '<18',
      age_18_24: '18-24',
      age_25_34: '25-34',
      age_35_44: '35-44',
      age_45_54: '45-54',
      age_55_64: '55-64',
      age_65:    '65+',
    };
    if (Object.keys(RECOGNISED).some((k) => genderByAge[k] != null)) rawCounts.source = 'counts';

    // CAP-26: the denominator is EVERY scalar age_* band the body carries, not
    // just the seven we can label. An unrecognised band used to vanish from the
    // denominator, inflating the survivors to a fake 100%.
    let ageTotal = 0;
    let anyBand = false;
    for (const [k, v] of Object.entries(genderByAge)) {
      if (!/^age_/.test(k)) continue;
      const n = _strictCount(v);
      if (n == null) continue;           // nested *_gender objects land here
      anyBand = true;
      ageTotal += n;
      if (RECOGNISED[k]) rawCounts.age[RECOGNISED[k]] = n;
      else {
        rawCounts.ageExtraBands[k] = n;
        rawCounts.ageDenominatorComplete = false;
      }
    }
    rawCounts.ageTotal = anyBand ? ageTotal : null;

    if (ageTotal > 0) {
      for (const [k, label] of Object.entries(RECOGNISED)) {
        const n = rawCounts.age[label];
        if (n != null) age[label] = Math.round((n / ageTotal) * 1000) / 10;
        void k;
      }
    }
  } else if (genderData) {
    // Legacy s4x-insights-api age array fallback (values already percentages)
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
    if (Array.isArray(ages) && ages.length > 0 && rawCounts.source === 'none') {
      rawCounts.source = 'percentages';
    }
  }

  const out = { gender, age };
  // NON-ENUMERABLE on purpose — see the CAP-26 note in this function's jsdoc.
  // sync-import's demographicRows() enumerates this object's keys into DB
  // dimensions; an enumerable sibling would fabricate an `audience_demographics`
  // dimension whose "pct" column held raw listener counts.
  Object.defineProperty(out, 'rawCounts', {
    value: rawCounts, enumerable: false, writable: false, configurable: false,
  });
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: segments parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse a fanatic-audience-segments/v2/artist/<id>/segments JSON response.
 *
 * Real shape (2026-06-09):
 *   { artistId, mostRecentSegmentCounts: {
 *       date, listeners: { active: { total, super, moderate, light }, ... }
 *     } }
 *
 * @param {any|null} segData
 * @returns {{ superListeners: number|null, newActiveListeners: number|null }}
 */
function _parseSegmentsJson(segData) {
  let superListeners     = null;
  let newActiveListeners = null;

  if (segData) {
    const mrc = segData.mostRecentSegmentCounts;
    if (mrc) {
      const listeners = mrc.listeners;
      if (listeners) {
        if (listeners.active?.super != null) {
          superListeners = _parseShortNum(String(listeners.active.super));
        }
        if (listeners.newActive != null) {
          newActiveListeners = _parseShortNum(String(listeners.newActive));
        }
      }
    }

    // Legacy s4x-insights-api shape fallbacks
    if (superListeners == null) {
      superListeners = _dig(segData, 'superListeners', 'super_listeners', 'superfans',
                            'superListenerCount', 'super.count');
    }
    if (newActiveListeners == null) {
      newActiveListeners = _dig(segData, 'newActiveListeners', 'new_active_listeners',
                                'newActiveListenerCount');
    }
  }

  return { superListeners, newActiveListeners };
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: active-audience-headlines parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse a GET audience-engagement-view/v1/artist/<id>/active-audience-headlines
 * JSON response into audience-segment percentages and a total audience count.
 *
 * Shape is NOT yet live-confirmed (endpoint observed 2026-06-12 in the [capture][diag]
 * log but not yet decoded). We try two likely structures:
 *
 * Shape A (nested headline list — most likely):
 *   { headlines: [{ key: 'monthlyActive'|'previouslyActive'|'programmed'|…, value: number,
 *                   percentage: number, total: number }] }
 *
 * Shape B (flat object):
 *   { monthlyActiveListeners?: number, previouslyActive?: number, programmed?: number,
 *     totalAudience?: number }
 *
 * Shape C (S4A data-array fallback):
 *   { data: [{ type|key|segment, value|count|pct, percentage }] }
 *
 * When a shape is unrecognised, returns null for all fields (honest nothing).
 * The caller logs top-level key names so the next session reveals the real shape.
 *
 * SEGMENT CANONICAL LABELS (aligned with the S4A UI copy):
 *   'Monthly active'    — listeners who streamed in the last 28 days
 *   'Previously active' — listeners who were active but haven't streamed recently
 *   'Programmed'        — listeners who only encounter the artist via editorial/algorithmic
 *
 * @param {any|null} json
 * @returns {{ segments: {[label:string]: number}|null, totalAudience: number|null }}
 */
/**
 * Map a normalised (lowercased, underscore-stripped) segment key to one of the
 * three canonical labels, or null when it is not one of them.
 *
 * CAP-28: the old inline test was `key.includes('active') && !key.includes('previously')`,
 * which swallowed `newActive`, `newActiveListeners` and any other *-active key
 * into 'Monthly active'. New/reactivated listeners are a DIFFERENT measure (they
 * belong to the audience-CHANGE trio, see `_parseAudienceChange`) and folding
 * them in inflated the monthly-active bucket. They now classify to null and are
 * counted as unclassified rather than guessed.
 *
 * @param {string} key  normalised key
 * @returns {'Monthly active'|'Previously active'|'Programmed'|null}
 */
function _segmentLabel(key) {
  if (typeof key !== 'string' || key === '') return null;
  if (key.includes('previously'))                        return 'Previously active';
  if (key.includes('programmed') || key.includes('passive')) return 'Programmed';
  // CAP-28: new / reactivated are their own measures, never monthly-active.
  if (key.includes('new') || key.includes('reactiv'))    return null;
  if (key.includes('monthlyactive') || key.includes('active')) return 'Monthly active';
  return null;
}

/**
 * Attach the honest companion record to a headlines result.
 *
 * NON-ENUMERABLE for the same reason as `_parseDemographicsJson.rawCounts`:
 * `buildPayload` spreads the segments map into `payload.demographics` and
 * `sync-import`'s `demographicRows()` turns every enumerable key into a DB
 * bucket. `detail` carries the platform's own counts, the denominator we used,
 * and any keys we refused to classify.
 *
 * @returns {{segments: object|null, totalAudience: number|null}} + `detail`
 */
function _withSegmentDetail(result, counts, collisions, denominator) {
  Object.defineProperty(result, 'detail', {
    value: {
      counts: { ...counts },
      denominator,                       // 'reported-percentages'|'reported-total'|'sum-of-parts'|'none'
      unclassifiedKeys: collisions.slice(),
    },
    enumerable: false, writable: false, configurable: false,
  });
  return result;
}

function _parseActiveAudienceHeadlines(json) {
  if (!json || typeof json !== 'object') return { segments: null, totalAudience: null };

  // Shape A: { headlines: [{key, value, percentage, total}] }
  if (Array.isArray(json.headlines) && json.headlines.length > 0) {
    const segments = {};
    const counts   = {};
    const collisions = [];
    let totalAudience = null;
    for (const h of json.headlines) {
      if (!h || typeof h !== 'object') continue;
      // Try to extract total audience (might live on any headline)
      if (h.total != null && totalAudience == null) {
        const t = parseFloat(h.total);
        if (!isNaN(t) && t > 0) totalAudience = t;
      }
      const key = (h.key || h.type || h.segment || '').toLowerCase().replace(/_/g, '');
      const label = _segmentLabel(key);
      if (!label) continue;             // CAP-28: unclassified stays unclassified
      const rawPct = h.percentage !== undefined ? h.percentage : h.pct;
      const pct = rawPct != null ? parseFloat(rawPct) : null;
      if (pct != null && !isNaN(pct)) {
        // CAP-28: first classified headline wins. The old code ADDED into the
        // bucket, so two headlines mapping to one label inflated it.
        if (segments[label] !== undefined) { collisions.push(key); continue; }
        segments[label] = Math.round(pct * 10) / 10;
        continue;
      }
      // Fallback: count-based — derive pct later when we have the total
      if (h.value != null) {
        const count = parseFloat(h.value);
        if (!isNaN(count)) {
          if (counts[label] !== undefined) { collisions.push(key); continue; }
          counts[label] = count;
        }
      }
    }
    // Resolve count-based segments. CAP-27/§2.4: a percentage needs a real
    // denominator. With no reported total we may only fall back to the sum of
    // the parts when there are at least two parts — a lone count over its own
    // value is a fabricated 100%.
    const countLabels = Object.keys(counts);
    if (countLabels.length > 0) {
      const sumOfParts = countLabels.reduce((s, k) => s + counts[k], 0);
      const knownTotal = (totalAudience != null && totalAudience > 0) ? totalAudience
                       : (countLabels.length >= 2 && sumOfParts > 0 ? sumOfParts : null);
      if (knownTotal != null) {
        for (const label of countLabels) {
          if (segments[label] === undefined) {
            segments[label] = Math.round((counts[label] / knownTotal) * 1000) / 10;
          }
        }
      }
    }
    const denom = countLabels.length === 0 ? 'reported-percentages'
                : totalAudience != null    ? 'reported-total'
                : 'sum-of-parts';
    if (Object.keys(segments).length > 0) {
      return _withSegmentDetail({ segments, totalAudience }, counts, collisions, denom);
    }
    return _withSegmentDetail({ segments: null, totalAudience }, counts, collisions, 'none');
  }

  // Shape B: flat object with named keys
  {
    const segments = {};
    let flatCounts = {};
    let denominator = 'none';
    let totalAudience = null;
    const tryFlat = (candidate) => {
      if (!candidate || typeof candidate !== 'object') return false;
      const mal = candidate.monthlyActiveListeners ?? candidate.monthlyActive ?? candidate.monthly_active ?? null;
      const prev = candidate.previouslyActive ?? candidate.previously_active ?? null;
      const prog = candidate.programmed ?? null;
      const tot = candidate.totalAudience ?? candidate.total_audience ?? candidate.total ?? null;
      if (tot != null) { const t = parseFloat(tot); if (!isNaN(t)) totalAudience = t; }
      if (mal != null || prev != null || prog != null) {
        const counts = {};
        if (mal != null) { const n = parseFloat(mal); if (!isNaN(n)) counts['Monthly active'] = n; }
        if (prev != null) { const n = parseFloat(prev); if (!isNaN(n)) counts['Previously active'] = n; }
        if (prog != null) { const n = parseFloat(prog); if (!isNaN(n)) counts['Programmed'] = n; }
        if (Object.keys(counts).length === 0) return false;
        flatCounts = { ...counts };
        const allVals = Object.values(counts);
        const sum = allVals.reduce((a, b) => a + b, 0);
        // CAP-27: the old test was "largest value <= 100 ⇒ these are percentages",
        // which routed a small artist's genuine listener COUNTS straight into the
        // percentage field. Order of authority now:
        //   1. a reported total is the denominator (values are counts);
        //   2. otherwise values are percentages only if they actually look like a
        //      distribution — in range AND summing to ~100;
        //   3. otherwise they are counts over an unreported denominator, and we
        //      may only use the sum of the parts when there are >= 2 parts.
        //      One lone count over itself is a fabricated 100%.
        if (totalAudience != null && totalAudience > 0) {
          denominator = 'reported-total';
          for (const [k, v] of Object.entries(counts)) {
            segments[k] = Math.round((v / totalAudience) * 1000) / 10;
          }
        } else if (allVals.every(v => v >= 0 && v <= 100) && Math.abs(sum - 100) <= 1) {
          denominator = 'reported-percentages';
          for (const [k, v] of Object.entries(counts)) segments[k] = v;
        } else if (allVals.length >= 2 && sum > 0) {
          denominator = 'sum-of-parts';
          for (const [k, v] of Object.entries(counts)) {
            segments[k] = Math.round((v / sum) * 1000) / 10;
          }
        }
        // else: counts with no usable denominator — no percentage is invented.
        // The values survive on the non-enumerable `detail.counts`.
        return true;
      }
      return false;
    };
    // `json.headlines` as an OBJECT is the live 2026-08-15 shape (it carries
    // monthlyActiveListeners as a count with no audience total) — probed here so
    // the count is at least recorded; no denominator exists, so no pct is made up.
    if (tryFlat(json) || tryFlat(json.headlines) || tryFlat(json.data)
        || tryFlat(json.audience) || tryFlat(json.stats)) {
      return _withSegmentDetail(
        { segments: Object.keys(segments).length > 0 ? segments : null, totalAudience },
        flatCounts, [], denominator,
      );
    }
  }

  // Shape C: data array fallback
  if (Array.isArray(json.data) && json.data.length > 0) {
    const segments = {};
    const counts = {};
    const collisions = [];
    let totalAudience = null;
    for (const item of json.data) {
      if (!item || typeof item !== 'object') continue;
      const key = (item.type || item.key || item.segment || '').toLowerCase().replace(/_/g, '');
      const rawPct = item.percentage ?? item.pct ?? null;
      const rawCount = item.value ?? item.count ?? null;
      if (key.includes('total') || key.includes('audience')) {
        const n = parseFloat(rawCount ?? rawPct ?? 0);
        if (!isNaN(n) && n > 100) totalAudience = n;
        continue;
      }
      const label = _segmentLabel(key);   // CAP-28: newActive no longer folds in
      if (!label) continue;
      if (rawPct != null) {
        const p = parseFloat(rawPct);
        if (isNaN(p)) continue;
        if (segments[label] !== undefined) { collisions.push(key); continue; }
        segments[label] = Math.round(p * 10) / 10;
      } else if (rawCount != null) {
        const n = parseFloat(rawCount);
        if (isNaN(n)) continue;
        if (counts[label] !== undefined) { collisions.push(key); continue; }
        counts[label] = n;                // CAP-28: assign, never `+=`
      }
    }
    const countLabels = Object.keys(counts);
    if (countLabels.length > 0) {
      const sumOfParts = countLabels.reduce((s, k) => s + counts[k], 0);
      // CAP-27/§2.4: same denominator authority as Shape A — a lone count has no
      // denominator and must not become 100%.
      const knownTotal = (totalAudience != null && totalAudience > 0) ? totalAudience
                       : (countLabels.length >= 2 && sumOfParts > 0 ? sumOfParts : null);
      if (knownTotal != null) {
        for (const label of countLabels) {
          if (segments[label] === undefined) {
            segments[label] = Math.round((counts[label] / knownTotal) * 1000) / 10;
          }
        }
      }
    }
    const denom = countLabels.length === 0 ? 'reported-percentages'
                : totalAudience != null    ? 'reported-total'
                : 'sum-of-parts';
    if (Object.keys(segments).length > 0) {
      return _withSegmentDetail({ segments, totalAudience }, counts, collisions, denom);
    }
    if (countLabels.length > 0) {
      return _withSegmentDetail({ segments: null, totalAudience }, counts, collisions, 'none');
    }
  }

  return { segments: null, totalAudience: null };
}

/**
 * Parse a _next/data page-props JSON blob (artists.spotify.com NextJS page).
 * These carry pageProps → {audienceStats, sourceOfStreams, segmentsData, …}
 *
 * Shape is SPECULATIVE — not yet live-confirmed (observed in [capture][diag] log
 * 2026-06-12). We deep-search the pageProps subtree for:
 *   - audience segment structures (same shapes as _parseActiveAudienceHeadlines)
 *   - source-of-streams arrays (same shapes as _parseStreamSources)
 *
 * When nothing recognizable is found, returns { segments: null, totalAudience: null,
 * streamSources: null } and logs a note via unparsedKeys.
 *
 * @param {any|null} json
 * @returns {{ segments: {[label:string]: number}|null, totalAudience: number|null,
 *             streamSources: Array|null, unparsedKeys: string[]|null }}
 */
function _parseNextDataProps(json) {
  const empty = { segments: null, totalAudience: null, streamSources: null, unparsedKeys: null };
  if (!json || typeof json !== 'object') return empty;

  // Navigate into pageProps — NextJS always nests the real payload here.
  const props = json.pageProps || json;

  // Try stream sources first (we know the shape from _parseStreamSources).
  let streamSources = null;
  // Search well-known sub-keys
  for (const sub of [props, props.audienceStats, props.stats, props.data]) {
    if (!sub || typeof sub !== 'object') continue;
    const result = _parseStreamSources(sub);
    if (result !== null) { streamSources = result; break; }
  }

  // Try audience segments (same shapes as active-audience-headlines).
  let segments = null;
  let totalAudience = null;
  for (const sub of [props, props.audienceStats, props.audience, props.segmentsData, props.stats]) {
    if (!sub || typeof sub !== 'object') continue;
    const r = _parseActiveAudienceHeadlines(sub);
    if (r.segments !== null) { segments = r.segments; totalAudience = r.totalAudience; break; }
  }

  // If nothing found, record top-level pageProps key names for diagnostics.
  let unparsedKeys = null;
  if (segments === null && streamSources === null) {
    unparsedKeys = Object.keys(props).slice(0, 20);
  }

  return { segments, totalAudience, streamSources, unparsedKeys };
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: releases parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse a catalog-view/v1/artist/<id>/songs JSON response.
 *
 * Real shape (catalog-view/v1, 2026-06-09):
 *   { songs: [{ id, trackName, trackUri, releaseDate, imageUrl,
 *               numStreams: string, numListeners: string, numSavers: string }] }
 *
 * IMPORTANT — window semantics (S4A-VAL-4 / 3.6 capture-accuracy fix):
 *   numStreams is ALWAYS windowed (28-day by default, or whatever time-filter
 *   the request carried). It is NEVER an all-time total. The outer shaper
 *   (electron/capture/shapers/spotify.js) handles window classification via
 *   _windowFromSongsUrl() and assigns the count to the correct field:
 *     - 'all-time' window (not yet confirmed live) → allTimeStreams
 *     - all other windows (7d, 28d, unknown, …)   → NOT allTimeStreams
 *   This parser returns numStreams as allTimeStreams in the raw row because
 *   the outer shaper needs the parsed value regardless of which field it
 *   ultimately goes to. The outer shaper MUST NOT use allTimeStreams from this
 *   parser for windowed responses — it must reclassify into last7dStreams or
 *   discard it from the cumulative column.
 *
 * @param {any|null} relData
 * @returns {Array<{ title, isrc, allTimeStreams, last7dStreams, signals }>}
 */
function _parseReleasesJson(relData) {
  const releases = [];
  if (!relData) return releases;

  // catalog-view/v1 shape (current as of 2026-06-09)
  if (Array.isArray(relData.songs)) {
    for (const s of relData.songs) {
      // Canvas views — the Music/Songs "Canvas views" column (live-verified 2026-06-15
      // to be a DISTINCT column from Saves; it renders "—" for songs with no Canvas).
      // The JSON field name is not log-confirmed, so probe the plausible keys and keep
      // an HONEST null when absent — a 0 would falsely imply "zero Canvas views".
      const canvasRaw = s.numCanvasViews != null ? s.numCanvasViews
                      : s.canvasViews    != null ? s.canvasViews
                      : s.numCanvas      != null ? s.numCanvas
                      : (s.canvas_views  != null ? s.canvas_views : null);
      const canvas = canvasRaw != null ? _parseShortNum(String(canvasRaw)) : null;
      const signals = {
        listeners28d: s.numListeners != null ? _parseShortNum(String(s.numListeners)) : null,
        saves28d:     s.numSavers    != null ? _parseShortNum(String(s.numSavers))    : null,
      };
      // Only attach canvasViews when it is a real number. An OMITTED signal renders
      // as honest absence ("—"); a null/0 signal would imply a measured zero (false).
      if (canvas != null) signals.canvasViews = canvas;
      releases.push({
        title:         s.trackName || s.name || null,
        isrc:          s.isrc || null,
        // Spotify track id (catalog-view/v1 carries it as `s.id`). It is the join key
        // for per-song playlists / source-of-streams (those endpoints fire per track
        // id), and a stable handle stored on the release for traceability.
        spotifyId:     s.id || s.trackId || (typeof s.trackUri === 'string' ? s.trackUri.split(':').pop() : null) || null,
        // numStreams is the windowed count for whatever time-filter was requested.
        // The outer shaper (electron/capture/shapers/spotify.js buildPayload) is
        // responsible for deciding whether this value belongs in allTimeStreams
        // (only if the request was an all-time window) or in last7dStreams / signals.
        // We put it in allTimeStreams here so the caller receives a parsed number;
        // the caller MUST reclassify based on window context.
        allTimeStreams: s.numStreams != null ? _parseShortNum(String(s.numStreams)) : null,
        last7dStreams:  null,
        signals,
      });
    }
    return releases;
  }

  // Legacy s4x-insights-api music/releases shape fallback
  const items = relData.releases || relData.data?.releases || relData.tracks || relData.data || [];
  for (const r of (Array.isArray(items) ? items : [])) {
    releases.push({
      title:         r.name || r.title || null,
      isrc:          r.isrc || null,
      allTimeStreams: _dig(r, 'allTimeStreams', 'all_time_streams', 'streams'),
      last7dStreams:  _dig(r, 'last7dStreams', 'last7DStreams', 'recent_streams'),
      signals:       {},
    });
  }

  return releases;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: per-song playlists parser (Song → Playlists tab)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse a per-song PLAYLISTS response — the Song → Playlists tab, endpoints
 * song-stats-view/v2/.../recording/<id>/top-playlists & /recent-playlists. The
 * tab shows "Top N of M playlists", each row a playlist with its stream count and
 * the date the song was added (live-verified 2026-06-15: names include curator
 * attribution, e.g. "Funky,Jazzy, Soul Grooves ✦ by Don's Tunes").
 *
 * Shape is NOT log-confirmed — probe the plausible structures:
 *   A: { totalCount|total|count, playlists: [{ name|playlistName|title, streams|
 *        numStreams, dateAdded|addedAt, madeBy|owner|curator }] }
 *   B: { ..., data: [...same rows...] } · C: bare array of rows
 *
 * M (the "of M" full count) comes ONLY from a total field — it is NEVER fabricated
 * from the visible row count (the dashboard shows N<M). Returns
 *   { total: number|null, playlists: [{name, streams, dateAdded, curator, position}] }.
 * Honest empty: unrecognised shape → { total: null, playlists: [] }. Never throws.
 *
 * PARSER-HONESTY (CAP-25 / CAP-31, spec §2.4) — 2026-08-17
 * ─────────────────────────────────────────────────────────────────────────
 * CAP-25 — the curator chain was `p.madeBy || p.owner || p.curator || … ||
 * (p.owner && p.owner.name)`. A truthy owner OBJECT short-circuits the whole
 * chain BEFORE its own `.name` accessor is ever reached, and the result was
 * `String(obj)` — the literal string "[object Object]" persisted as a curator
 * name. Names now go through `_personName`, which reads a real name field out
 * of an object and returns null when there is none. A present-but-unnameable
 * curator is COUNTED on the non-enumerable `detail`, not silently dropped.
 *
 * CAP-31 — `dateAdded` was stored as whatever raw string the body carried
 * (PL-4's raw-date pattern in a second table). It is now normalised to a
 * YYYY-MM-DD day key by `_dayKey`. An UNPARSEABLE or ambiguous date (a
 * `06/07/2026` is not decidable between DD/MM and MM/DD for this source) yields
 * `dateAdded: null` plus a `dateAddedRaw` carrying the original verbatim — a
 * guessed day key would be a fabricated date. The live recorded body
 * (tests/fixtures/capture-replay/spotify/song-playlists--*.json) already sends
 * ISO `"2026-06-25"` or `""`, so this is a no-op there by construction.
 *
 * The companion `detail` is NON-ENUMERABLE for the same reason as
 * `_parseDemographicsJson.rawCounts`: this object is stored whole on the shaper
 * state and serialised at the sync boundary.
 *
 * @param {any|null} json
 * @returns {{ total: number|null, playlists: Array }} plus non-enumerable `detail`
 */

/**
 * Read a person/curator name out of a string OR an object that carries one.
 * Never `String()`s a non-string — that is the "[object Object]" fabrication.
 * @param {any} v
 * @returns {string|null}
 */
function _personName(v) {
  if (v == null) return null;
  if (typeof v === 'string') return _stringField(v);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'object' && !Array.isArray(v)) {
    for (const k of ['name', 'displayName', 'ownerName', 'fullName', 'title']) {
      const s = _stringField(v[k]);
      if (s != null) return s;
    }
  }
  return null;
}

/**
 * Normalise a platform-supplied date to a YYYY-MM-DD day key, or null.
 *
 * Deliberately CONSERVATIVE (CAP-31): only shapes whose meaning is unambiguous
 * are accepted — an ISO date or date-time prefix, or a 10/13-digit epoch. A
 * slash-separated date is refused because DD/MM/YYYY and MM/DD/YYYY are not
 * distinguishable for this source, and picking one would fabricate a date.
 *
 * @param {any} raw
 * @returns {string|null}
 */
function _dayKey(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    const d = new Date(raw > 1e11 ? raw : raw * 1000);   // ms vs seconds
    return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s === '') return null;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/);
  if (iso) {
    const [, y, mo, d] = iso;
    const mi = Number(mo);
    const di = Number(d);
    if (mi < 1 || mi > 12 || di < 1 || di > 31) return null;
    return `${y}-${mo}-${d}`;
  }
  if (/^\d{10}$|^\d{13}$/.test(s)) return _dayKey(Number(s));
  return null;
}

function _parseSongPlaylists(json) {
  const out = { total: null, playlists: [] };
  if (!json || typeof json !== 'object') {
    return _withPlaylistDetail(out, 0, 0);
  }

  // `playlistOverall` is the live 2026-08-15 spelling of the "of M" total (the
  // recorded body sends "307" alongside 9 visible rows). It was missing from
  // this probe list, so M read null while the platform had sent it — an honest
  // null, but a needlessly blind one.
  const totalRaw = json.totalCount != null ? json.totalCount
                 : json.total      != null ? json.total
                 : json.count      != null ? json.count
                 : json.playlistCount   != null ? json.playlistCount
                 : (json.playlistOverall != null ? json.playlistOverall : null);
  if (totalRaw != null) { const t = _parseShortNum(String(totalRaw)); if (t != null) out.total = t; }

  const arr = Array.isArray(json.playlists) ? json.playlists
            : Array.isArray(json.data)      ? json.data
            : Array.isArray(json.items)     ? json.items
            : Array.isArray(json)           ? json : null;
  if (!Array.isArray(arr)) return _withPlaylistDetail(out, 0, 0);

  let i = 0;
  let unresolvedCurators = 0;
  let unparseableDates   = 0;
  for (const p of arr) {
    if (!p || typeof p !== 'object') continue;
    // CAP-25: an object-valued title/name yields its own name field, never
    // "[object Object]".
    const name = _personName(p.name)
              ?? _personName(p.playlistName)
              ?? _personName(p.title)
              ?? _personName(p.playlist && (p.playlist.name || p.playlist.title));
    if (name == null) continue;
    const streamsRaw = p.streams     != null ? p.streams
                     : p.numStreams  != null ? p.numStreams
                     : p.streamCount != null ? p.streamCount : null;
    // The live body sends `dateAdded: ""` for algorithmic playlists, so an
    // empty string must not block the remaining candidates.
    let dateRaw = null;
    for (const cand of [p.dateAdded, p.addedAt, p.added_at, p.dateAddedAt,
      p.playlist && p.playlist.dateAdded, p.playlist && p.playlist.addedAt]) {
      if (cand == null) continue;
      if (typeof cand === 'string' && cand.trim() === '') continue;
      dateRaw = cand; break;
    }
    // CAP-25: probe each candidate through _personName in order; the first that
    // yields a real name wins. A candidate that is PRESENT but carries no name
    // is counted, not stringified.
    const curatorCandidates = [
      p.madeBy, p.owner, p.curator, p.ownerName, p.author,
      p.playlist && p.playlist.owner, p.playlist && p.playlist.madeBy,
    ];
    let curator = null;
    let sawCuratorCandidate = false;
    for (const cand of curatorCandidates) {
      if (cand == null || cand === '') continue;
      sawCuratorCandidate = true;
      const n = _personName(cand);
      if (n != null) { curator = n; break; }
    }
    if (curator == null && sawCuratorCandidate) unresolvedCurators++;

    // CAP-31: normalise to a day key; keep the raw verbatim when we cannot.
    const dayKey = _dayKey(dateRaw);
    const row = {
      name,
      streams:   streamsRaw != null ? _parseShortNum(String(streamsRaw)) : null,
      dateAdded: dayKey,
      curator,
      position:  ++i,
    };
    if (dayKey == null && dateRaw != null && String(dateRaw).trim() !== '') {
      unparseableDates++;
      row.dateAddedRaw = String(dateRaw);   // never discarded, never guessed
    }
    out.playlists.push(row);
  }
  return _withPlaylistDetail(out, unresolvedCurators, unparseableDates);
}

/**
 * Attach the honest companion record to a song-playlists result.
 * NON-ENUMERABLE — the result is stored whole on the shaper state
 * (electron/capture/shapers/spotify.js:668) and serialised at the sync
 * boundary; an enumerable sibling would leak into the persisted payload.
 */
function _withPlaylistDetail(result, unresolvedCurators, unparseableDates) {
  Object.defineProperty(result, 'detail', {
    value: { unresolvedCurators, unparseableDates },
    enumerable: false, writable: false, configurable: false,
  });
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: per-release engagement parser (Audience → Release engagement)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse a per-release ENGAGEMENT response — Audience → Release engagement,
 * endpoints fanatic-release-engagement/v2/.../release/<id> +
 * .../audience/release-engagement/<id>.json next-data page-props. The page reads
 * "Of your <MAL> monthly active listeners, <N> (<P%>) intentionally streamed this
 * release in the first 28 days." and names the release + its date (live-verified
 * 2026-06-15: the body carries the release NAME — the title join key).
 *
 * Shape is NOT log-confirmed — probe plausible structures and the NextJS pageProps
 * nesting. The % is COMPUTED from N/MAL (exact; sidesteps fraction-vs-percent
 * ambiguity), falling back to a reported field only when counts are absent.
 * Returns { title, mal, intentional, intentionalPct } (any field may be null).
 * Honest empty: nothing recognised → all null. Never throws.
 *
 * @param {any|null} json
 * @returns {{ title: string|null, mal: number|null, intentional: number|null, intentionalPct: number|null }}
 */
function _parseReleaseEngagement(json) {
  const out = { title: null, mal: null, intentional: null, intentionalPct: null };
  if (!json || typeof json !== 'object') return out;

  const candidates = [
    json, json.pageProps, json.data, json.release, json.releaseEngagement, json.engagement,
    json.pageProps && json.pageProps.release,
    json.pageProps && json.pageProps.releaseEngagement,
  ];
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    if (out.title == null) {
      out.title = c.releaseName || c.title || c.name
                || (c.release && (c.release.name || c.release.title)) || null;
    }
    const mal = c.monthlyActiveListeners ?? c.mal ?? c.totalMonthlyActiveListeners ?? c.malCount ?? null;
    const intentional = c.intentionalStreamers ?? c.intentional ?? c.intentionalListeners ?? c.intentionalCount ?? null;
    const pct = c.intentionalPercentage ?? c.intentionalPct ?? c.percentage ?? c.pct ?? null;
    if (out.mal == null && mal != null) { const n = _parseShortNum(String(mal)); if (n != null) out.mal = n; }
    if (out.intentional == null && intentional != null) { const n = _parseShortNum(String(intentional)); if (n != null) out.intentional = n; }
    if (out.intentionalPct == null && pct != null) {
      const p = parseFloat(pct);
      if (!isNaN(p)) out.intentionalPct = Math.round((p <= 1 ? p * 100 : p) * 10) / 10;
    }
  }
  // Prefer the EXACT % derived from the two counts (the dashboard's 10.9% = 168/1537).
  if (out.mal != null && out.mal > 0 && out.intentional != null) {
    out.intentionalPct = Math.round((out.intentional / out.mal) * 1000) / 10;
  }
  if (out.title != null) out.title = String(out.title);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: Web-API track ISRC parser (api.spotify.com/v1/tracks)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse api.spotify.com/v1/tracks/<id> (or /v1/tracks?ids=) into ISRC keyed by
 * track id. The Web API track object nests the ISRC under external_ids.isrc.
 * Tolerates a single track object or a { tracks: [...] } batch.
 * Returns a plain map { <trackId>: isrc }. Honest empty {} when nothing parseable.
 *
 * @param {any|null} json
 * @returns {Object.<string,string>}
 */
function _parseTrackIsrc(json) {
  const out = {};
  if (!json || typeof json !== 'object') return out;
  const list = Array.isArray(json.tracks) ? json.tracks : [json];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const id = t.id || (typeof t.uri === 'string' ? t.uri.split(':').pop() : null);
    const isrc = (t.external_ids && (t.external_ids.isrc || t.external_ids.ISRC)) || t.isrc || null;
    if (id && isrc) out[String(id)] = String(isrc);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: album-grouped releases parser (catalog-view/v2 — Music → Releases tab)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse catalog-view/v2/.../releases — the Music → Releases tab (album-grouped).
 * Provides, per album/release: its spotify release id, title, type (Single /
 * Album / EP), first-released date, its constituent song ids (the join from a
 * release-engagement album id → our title-keyed release), and the same windowed
 * metrics the Songs tab shows.
 *
 * Shape is NOT log-confirmed — probe plausible structures. Returns
 *   [{ albumId, title, releaseType, firstReleased, trackIds:[], streams,
 *      listeners, saves, canvasViews }]. Honest empty [] on unrecognised shape.
 *
 * @param {any|null} json
 * @returns {Array}
 */
function _parseReleasesV2(json) {
  const out = [];
  if (!json || typeof json !== 'object') return out;
  const arr = Array.isArray(json.releases) ? json.releases
            : Array.isArray(json.data)     ? json.data
            : Array.isArray(json.items)    ? json.items
            : Array.isArray(json)          ? json : null;
  if (!Array.isArray(arr)) return out;
  for (const r of arr) {
    if (!r || typeof r !== 'object') continue;
    const title = r.name || r.releaseName || r.title || null;
    if (!title) continue;
    const albumId = r.id || r.releaseId
                  || (typeof r.uri === 'string' ? r.uri.split(':').pop() : null) || null;
    const songs = Array.isArray(r.songs) ? r.songs : Array.isArray(r.tracks) ? r.tracks : [];
    const trackIds = songs
      .map(s => s && (s.id || s.trackId || (typeof s.trackUri === 'string' ? s.trackUri.split(':').pop() : null)))
      .filter(Boolean).map(String);
    const canvasRaw = r.numCanvasViews != null ? r.numCanvasViews
                    : (r.canvasViews != null ? r.canvasViews : (r.numCanvas != null ? r.numCanvas : null));
    out.push({
      albumId:       albumId != null ? String(albumId) : null,
      title:         String(title),
      releaseType:   r.releaseType || r.type || r.albumType || null,
      firstReleased: r.firstReleased || r.releaseDate || r.firstReleaseDate || null,
      trackIds,
      streams:       r.numStreams   != null ? _parseShortNum(String(r.numStreams))   : null,
      listeners:     r.numListeners != null ? _parseShortNum(String(r.numListeners)) : null,
      saves:         r.numSavers    != null ? _parseShortNum(String(r.numSavers))    : null,
      canvasViews:   canvasRaw      != null ? _parseShortNum(String(canvasRaw))      : null,
    });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: audience-change parser (Audience → Segments → "how it changed")
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parse the AUDIENCE-CHANGE trio — Audience → Segments → "How your total audience
 * has changed (28d)": Reactivated, New active, New listeners (listener COUNTS,
 * live-verified 2026-06-15: 579 / 263 / 1,357). Source is either the
 * active-audience-headlines response or the audience segments.json next-data
 * page-props. Probe plausible keys; return { reactivated, newActive, newListeners }
 * (counts; any may be null). Honest empty: nothing recognised → all null.
 *
 * @param {any|null} json
 * @returns {{ reactivated: number|null, newActive: number|null, newListeners: number|null }}
 */
function _parseAudienceChange(json) {
  const out = { reactivated: null, newActive: null, newListeners: null };
  if (!json || typeof json !== 'object') return out;
  const sources = [
    json, json.pageProps, json.data, json.audienceChange, json.totalAudienceChange,
    json.pageProps && json.pageProps.audienceChange,
    json.pageProps && json.pageProps.segments,
  ];
  const pick = (obj, keys) => {
    for (const k of keys) {
      if (obj && obj[k] != null) { const n = _parseShortNum(String(obj[k])); if (n != null) return n; }
    }
    return null;
  };
  for (const c of sources) {
    if (!c || typeof c !== 'object') continue;
    if (out.reactivated == null)  out.reactivated  = pick(c, ['reactivated', 'reactivatedListeners', 'reactivated_listeners']);
    if (out.newActive == null)    out.newActive    = pick(c, ['newActive', 'newActiveListeners', 'new_active_listeners']);
    if (out.newListeners == null) out.newListeners = pick(c, ['newListeners', 'new_listeners', 'newListenerCount']);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: source-of-streams parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * PARSER-HONESTY (CAP-23 / CAP-24, spec §2.4) — 2026-08-17
 * ─────────────────────────────────────────────────────────────────────────
 * CAP-23 — both normalizers decided "is this a 0-1 fraction or a 0-100
 * percentage?" PER ROW: `pct <= 1 ? pct * 100 : pct`. A genuine sub-1% share
 * therefore inflated 100× (a 0.62% row was published as 62%) while its
 * neighbours in the SAME array were left alone, producing a "distribution"
 * that summed to several hundred percent. A unit is a property of the
 * RESPONSE, not of an individual row, so the decision is now made once, at
 * array level, and only when the numbers actually form a distribution:
 *
 *   sum ≈ 100  → the values are already percentages; pass through verbatim
 *   sum ≈ 1    → the values are fractions; scale the WHOLE array by 100
 *   otherwise  → unrecognised. Return null.
 *
 * That null is the honest-null escape the docstring always promised and the
 * code never had: `_parseStreamSources` returning null makes the caller
 * (electron/capture/shapers/spotify.js:537) emit no `stream-sources` role at
 * all, which is the correct outcome for a body we cannot read.
 *
 * CAP-24 — a MIXED array (some rows percentage-bearing, some count-bearing)
 * used to take the count branch for every row, so the percentage rows read
 * `r._count === undefined` and published `NaN`. Mixed is now unrecognised. And
 * a row that carries a name but no readable value is no longer silently
 * dropped from a distribution whose denominator then no longer covers it — it
 * makes the whole array unrecognised.
 *
 * Tolerances are deliberately tight: these are the platform's own rendered
 * shares, which sum to 100 by construction.
 */
const _SOURCE_PCT_TOLERANCE  = 1;      // percentage points
const _SOURCE_FRAC_TOLERANCE = 0.01;   // same tolerance expressed as a fraction

function _round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Turn intermediate rows into the canonical [{source, percentage}], or null.
 * @param {Array<{source:string, kind:'pct'|'count', value:number}>} rows
 * @returns {Array<{source:string, percentage:number}>|null}
 */
function _finaliseSourceRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  if (rows.some((r) => !Number.isFinite(r.value) || r.value < 0)) return null;

  const kinds = new Set(rows.map((r) => r.kind));
  if (kinds.size !== 1) return null;              // CAP-24: mixed units

  const sum = rows.reduce((s, r) => s + r.value, 0);

  if (kinds.has('count')) {
    if (!(sum > 0)) return null;
    return rows.map((r) => ({ source: r.source, percentage: _round1((r.value / sum) * 100) }));
  }

  // CAP-23: ONE array-level unit decision, never a per-row guess.
  // The platform's own percentages pass through VERBATIM — re-rounding a value
  // the platform already published is the CAP-21 defect in another costume.
  // Only DERIVED percentages (from counts, or from fractions) get a precision.
  if (Math.abs(sum - 100) <= _SOURCE_PCT_TOLERANCE) {
    return rows.map((r) => ({ source: r.source, percentage: r.value }));
  }
  if (rows.every((r) => r.value <= 1) && Math.abs(sum - 1) <= _SOURCE_FRAC_TOLERANCE) {
    return rows.map((r) => ({ source: r.source, percentage: _defuzz(r.value * 100) }));
  }
  return null;                                    // honest null, never a guess
}

/** Read a source row's value + unit, or null when the row is unrecognised. */
function _sourceRowValue(item) {
  const rawPct   = item.percentage !== undefined ? item.percentage
                 : item.pct        !== undefined ? item.pct
                 : item.share      !== undefined ? item.share : null;
  const rawCount = item.streams !== undefined ? item.streams
                 : item.count   !== undefined ? item.count
                 : item.plays   !== undefined ? item.plays : null;
  if (rawPct !== null && rawPct !== undefined) {
    const n = _parseShortNum(rawPct);
    return n == null ? null : { kind: 'pct', value: n };
  }
  if (rawCount !== null && rawCount !== undefined) {
    const n = _parseShortNum(rawCount);
    return n == null ? null : { kind: 'count', value: n };
  }
  return null;
}

/**
 * Normalize an array of source entries to [{source, percentage}].
 * Handles percentage-first and count-first arrays; refuses mixed or
 * unrecognised ones (see the CAP-23/24 note above).
 *
 * @param {any[]} arr
 * @returns {Array<{source:string, percentage:number}>|null}
 */
function _normalizeSourceArray(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const rows = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const name = _stringField(item.sourceName)
              ?? _stringField(item.source)
              ?? _stringField(item.name);
    if (name == null) return null;
    const v = _sourceRowValue(item);
    if (v == null) return null;
    rows.push({ source: name, kind: v.kind, value: v.value });
  }
  return _finaliseSourceRows(rows);
}

/**
 * Normalize an object map of {sourceName: value|{pct|streams}} to
 * [{source, percentage}].  Returns null when empty or unrecognised.
 *
 * CAP-24: every entry must be readable as a source row. An object with a
 * numeric key we cannot classify is NOT a source breakdown, and inventing
 * rows from it is exactly the fabrication §2.4 forbids.
 *
 * @param {Object} obj
 * @returns {Array<{source:string, percentage:number}>|null}
 */
function _normalizeSourceMap(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const entries = Object.entries(obj);
  if (entries.length === 0) return null;
  const rows = [];
  for (const [key, val] of entries) {
    const name = _stringField(key);
    if (name == null) return null;
    if (val != null && typeof val === 'object' && !Array.isArray(val)) {
      const v = _sourceRowValue(val);
      if (v == null) return null;
      rows.push({ source: name, kind: v.kind, value: v.value });
      continue;
    }
    // Scalar map value — the loose form of shape C; read as a percentage.
    const n = _parseShortNum(val);
    if (n == null) return null;
    rows.push({ source: name, kind: 'pct', value: n });
  }
  return _finaliseSourceRows(rows);
}

/**
 * Parse any source-of-streams JSON response into [{source, percentage}].
 *
 * Recognised shapes:
 *   A: {sources:[{sourceName|source|name, percentage|pct|share}]}  — percentage array
 *   B: {sources:[{sourceName|source|name, streams|count|plays}]}   — count array
 *   C: {chartData|breakdown|sourceBreakdown:{<name>:{pct|streams}}} — object map
 *   D: {discovery:[{source, streams|percentage}]}                   — discovery array
 *   E: {streamSources:[{source|name, percentage|streams}]}          — contract shape
 *
 * Returns null for unrecognised shapes.
 *
 * @param {any} json
 * @returns {Array<{source:string, percentage:number}>|null}
 */
function _parseStreamSources(json) {
  if (!json || typeof json !== 'object') return null;
  if (Array.isArray(json.streamSources)) return _normalizeSourceArray(json.streamSources);
  if (Array.isArray(json.sources))       return _normalizeSourceArray(json.sources);
  if (Array.isArray(json.discovery))     return _normalizeSourceArray(json.discovery);
  // CAP-24: the generic `data` envelope used to be probed here, so ANY object
  // with numeric keys — a stats block, a totals bag, a NextJS page-props stub —
  // was turned into fabricated "source" rows named after its own fields. Only
  // keys that explicitly declare themselves a source breakdown are read.
  for (const key of ['chartData', 'breakdown', 'sourceBreakdown']) {
    if (json[key] && typeof json[key] === 'object' && !Array.isArray(json[key])) {
      const r = _normalizeSourceMap(json[key]);
      if (r !== null) return r;
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal: capturedAt parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Return the data freshness date from a meta/latest-date JSON response, or null.
 *
 * KEY PARITY CONTRACT (S4A-VAL-5):
 *   capturedAt = meta/latest-date value (NOT new Date())
 *
 * @param {any|null} metaData
 * @returns {{ date: string, source: 'meta'|'fallback' }}
 */
function _parseCapturedAt(metaData) {
  if (metaData) {
    try {
      const raw = metaData.latestDate || metaData.latest_date || metaData.date || null;
      if (raw) {
        const d = new Date(raw);
        if (!isNaN(d.getTime())) {
          return { date: d.toISOString().slice(0, 10), source: 'meta' };
        }
      }
    } catch (_) {/* fall through */}
  }
  return { date: new Date().toISOString().slice(0, 10), source: 'fallback' };
}

// ─────────────────────────────────────────────────────────────────────────────
// Public: shape()
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Route a decoded CDP response body to the appropriate parser.
 * Called by the cdp-observer once per captured response after JSON.parse.
 *
 * @param {any} parsedJson  - The decoded JSON body from CDP getResponseBody
 * @param {object} opts
 * @param {string} [opts.window]     - Window label: '7d'|'28d'|'12mo'|undefined
 * @param {string} [opts.urlParams]  - Full URL for role classification (optional)
 * @param {string} [opts.role]       - Pre-classified role (observer-supplied):
 *                                     'stats'|'locations'|'top-cities'|'gender'|
 *                                     'gender-by-age'|'segments'|'songs'|'meta'|
 *                                     'profile'
 * @returns {{ role: string, fields: any }}
 */
function shape(parsedJson, { window: win, urlParams, role } = {}) {
  // Role classification: the observer passes role after matching the URL table
  // (TRACK-A §2.5a). If not provided, attempt inference from urlParams.
  const effectiveRole = role || _inferRole(urlParams || '');

  switch (effectiveRole) {
    case 'stats':
      return { role: 'stats', fields: _parseStatsJson(parsedJson), window: win };

    case 'locations':
      // locData only — city data arrives on a separate request
      return { role: 'locations', fields: _parseLocationJson(parsedJson, null), window: win };

    case 'top-cities':
      // cityData only — countries portion is empty; merger is observer responsibility
      return { role: 'top-cities', fields: _parseLocationJson(null, parsedJson), window: win };

    case 'gender':
      // genderByAge not yet available — merged later when gender-by-age arrives
      return { role: 'gender', fields: _parseDemographicsJson(parsedJson, null), window: win };

    case 'gender-by-age':
      return { role: 'gender-by-age', fields: _parseDemographicsJson(null, parsedJson), window: win };

    case 'segments':
      return { role: 'segments', fields: _parseSegmentsJson(parsedJson), window: win };

    case 'songs':
      return { role: 'songs', fields: _parseReleasesJson(parsedJson), window: win };

    case 'meta':
      return { role: 'meta', fields: _parseCapturedAt(parsedJson), window: win };

    case 'profile':
      return { role: 'profile', fields: _extractProfile(parsedJson), window: win };

    default:
      return { role: 'unknown', fields: parsedJson, window: win };
  }
}

/**
 * Infer a role from a URL string when the observer does not supply one.
 * Matches the URL patterns from TRACK-A §2.5a.
 * @param {string} url
 * @returns {string}
 */
function _inferRole(url) {
  if (url.includes('/gender-by-age'))       return 'gender-by-age';
  if (url.includes('/gender'))              return 'gender';
  if (url.includes('/top-cities'))          return 'top-cities';
  if (url.includes('/locations'))           return 'locations';
  if (url.includes('/stats'))               return 'stats';
  if (url.includes('/segments'))            return 'segments';
  if (url.includes('catalog-view') && url.includes('/songs')) return 'songs';
  if (url.includes('meta/latest-date') || url.includes('/meta/')) return 'meta';
  if (url.includes('artist-identity-view') && url.includes('/profile')) return 'profile';
  return 'unknown';
}

module.exports = {
  shape,
  // Pure parsers exported for testing (S4A-COV-3, S4A-VAL-*, S4A-IDEM-*, S4A-PROV-*)
  _parseStatsJson,
  _parseLocationJson,
  _parseDemographicsJson,
  _parseSegmentsJson,
  _parseReleasesJson,
  _parseCapturedAt,
  _extractProfile,
  _parseShortNum,
  _dig,
  _parseStreamSources,
  _normalizeSourceArray,
  _normalizeSourceMap,
  _parseActiveAudienceHeadlines,
  _parseNextDataProps,
  // Parser-honesty helpers (CAP-27/28, 2026-08-17)
  _segmentLabel,
  // Parser-honesty helpers (CAP-21/23/24/25/31, 2026-08-17)
  _defuzz,
  _personName,
  _dayKey,
  _stringField,
  // Spotify hardening (2026-06-15): per-song playlists, per-release engagement,
  // Web-API ISRC, album-grouped releases, audience-change trio.
  _parseSongPlaylists,
  _parseReleaseEngagement,
  _parseTrackIsrc,
  _parseReleasesV2,
  _parseAudienceChange,
};
