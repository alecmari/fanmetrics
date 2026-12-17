// renderer/social/data/us-states.js — US state identity + a coarse bounding box.
//
// 2026-09-24 optimize-16 (U1 item 42). The GeoNames gazetteer carries a city's
// country but not its state, so "Anderson" captured under South Carolina was
// resolved to Anderson, Indiana (the larger one) and "Lawrence, Kansas" to
// Lawrence, Massachusetts. The platforms DO capture the state — Spotify as a
// two-letter code ("KS"), Apple as either the code or the full name ("Kansas",
// "Washington, D.C.") — so the resolver narrows a US city to the candidates that
// fall inside that state's box before it picks the most populous one.
//
// A box is a RECTANGLE around the state, padded, so it is a filter and not a
// boundary: it can admit a same-named town just over a border, never exclude
// one inside. A state whose box holds no candidate is a refusal (null), not a
// fallback to the national winner.
//
// Box: [southLat, northLat, westLon, eastLon], in degrees.

export const US_STATE_BOXES = Object.freeze({
  AL: [30.1, 35.1, -88.5, -84.8], AK: [51, 72, -180, -129], AZ: [31.3, 37.1, -114.9, -109],
  AR: [33, 36.5, -94.7, -89.6], CA: [32.5, 42.1, -124.5, -114.1], CO: [36.9, 41.1, -109.1, -102],
  CT: [40.9, 42.1, -73.8, -71.8], DE: [38.4, 39.9, -75.8, -75], DC: [38.79, 39.0, -77.12, -76.9],
  FL: [24.4, 31.1, -87.7, -80], GA: [30.3, 35.1, -85.7, -80.8], HI: [18.9, 22.3, -160.3, -154.8],
  ID: [42, 49.1, -117.3, -111], IL: [36.9, 42.6, -91.6, -87.0], IN: [37.7, 41.8, -88.1, -84.7],
  IA: [40.3, 43.6, -96.7, -90.1], KS: [36.9, 40.1, -102.1, -94.5], KY: [36.4, 39.2, -89.6, -81.9],
  LA: [28.9, 33.1, -94.1, -88.8], ME: [42.9, 47.5, -71.1, -66.9], MD: [37.9, 39.8, -79.5, -75.0],
  MA: [41.2, 42.9, -73.6, -69.9], MI: [41.6, 48.3, -90.5, -82.1], MN: [43.4, 49.4, -97.3, -89.4],
  MS: [30.1, 35.0, -91.7, -88.0], MO: [35.9, 40.7, -95.8, -89.1], MT: [44.3, 49.1, -116.1, -104],
  NE: [39.9, 43.1, -104.1, -95.3], NV: [35, 42.1, -120.1, -114], NH: [42.6, 45.4, -72.6, -70.6],
  NJ: [38.9, 41.4, -75.6, -73.9], NM: [31.3, 37.1, -109.1, -103], NY: [40.4, 45.1, -79.8, -71.8],
  NC: [33.8, 36.6, -84.4, -75.4], ND: [45.9, 49.1, -104.1, -96.5], OH: [38.4, 42.0, -84.9, -80.5],
  OK: [33.6, 37.1, -103.1, -94.4], OR: [41.9, 46.3, -124.6, -116.4], PA: [39.7, 42.3, -80.6, -74.7],
  RI: [41.1, 42.1, -71.9, -71.1], SC: [32.0, 35.3, -83.4, -78.5], SD: [42.4, 46.0, -104.1, -96.4],
  TN: [34.9, 36.7, -90.4, -81.6], TX: [25.8, 36.6, -106.7, -93.5], UT: [36.9, 42.1, -114.1, -109],
  VT: [42.7, 45.1, -73.5, -71.4], VA: [36.5, 39.5, -83.7, -75.2], WA: [45.5, 49.1, -124.8, -116.9],
  WV: [37.2, 40.7, -82.7, -77.7], WI: [42.4, 47.1, -92.9, -86.8], WY: [40.9, 45.1, -111.1, -104],
});

const STATE_NAMES = Object.freeze({
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO',
  connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', 'washington d c': 'DC',
  'washington dc': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME',
  maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS',
  missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH',
  'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC',
  'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA',
  'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN',
  texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA',
  'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
});

/**
 * usStateOf('KS') / usStateOf('Kansas') / usStateOf('Washington, D.C.') → 'KS' | 'DC',
 * or null for anything that is not a US state (an English county, a Japanese
 * prefecture, a Philippine region number).
 */
export function usStateOf(region) {
  const raw = String(region == null ? '' : region).trim();
  if (!raw) return null;
  const up = raw.toUpperCase();
  if (/^[A-Z]{2}$/.test(up) && US_STATE_BOXES[up]) return up;
  const k = raw.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
  return STATE_NAMES[k] || null;
}

/** Does `[lat, lon]` fall inside the (padded) box of state `st`? */
export function inUsState(st, lat, lon, pad = 0.15) {
  const b = US_STATE_BOXES[st];
  if (!b || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return lat >= b[0] - pad && lat <= b[1] + pad && lon >= b[2] - pad && lon <= b[3] + pad;
}
