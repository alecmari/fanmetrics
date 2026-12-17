// adapters/country-codes.js — canonical country identity for geo data.
//
// WHY: platforms disagree about country identity. Amazon writes the ISO-2 code
// as BOTH code and name (code='US', name='US'); Apple writes ISO-3 codes with
// full names (code='USA', name='United States'); Spotify writes proper names.
// Grouping by raw name/code therefore splits the same country into multiple
// rows ("US 1,602" + "United States 1,200") with broken share percentages.
//
// This module is the single renderer-side source of truth:
//   • iso2Of(entry)            → canonical ISO-2 code (or null when unknown)
//   • displayName(iso2, fallback) → display name matching the world map's
//     data-name keys (components/geo-world-paths.js — short modern names:
//     "Czechia", "South Korea", "Taiwan")
//   • canonicalizeCountries(rows) → merged rows, summed listeners, recomputed
//     share pct — one row per country, sorted by listeners DESC.
//
// Unknown codes/names pass through honestly (keyed by normalized name) rather
// than being dropped or guessed.

export const ISO3_TO_ISO2 = Object.freeze({
  USA: 'US', GBR: 'GB', DEU: 'DE', FRA: 'FR', AUS: 'AU', CAN: 'CA',
  JPN: 'JP', BRA: 'BR', MEX: 'MX', NLD: 'NL', SWE: 'SE', NOR: 'NO',
  DNK: 'DK', FIN: 'FI', POL: 'PL', ITA: 'IT', ESP: 'ES', CHE: 'CH',
  AUT: 'AT', BEL: 'BE', NZL: 'NZ', IRL: 'IE', PRT: 'PT', ZAF: 'ZA',
  IND: 'IN', CHN: 'CN', KOR: 'KR', IDN: 'ID', TUR: 'TR', ARG: 'AR',
  CHL: 'CL', COL: 'CO', PHL: 'PH', VNM: 'VN', THA: 'TH', MYS: 'MY',
  SGP: 'SG', ISR: 'IL', ARE: 'AE', SAU: 'SA', NGA: 'NG', KEN: 'KE',
  GHA: 'GH', EGY: 'EG', RUS: 'RU', UKR: 'UA', CZE: 'CZ', HUN: 'HU',
  ROU: 'RO', HRV: 'HR', GRC: 'GR', SVK: 'SK', BGR: 'BG', SRB: 'RS',
  PER: 'PE', VEN: 'VE', ECU: 'EC', GTM: 'GT', PAN: 'PA', CRI: 'CR',
  TWN: 'TW', HKG: 'HK', BOL: 'BO', LVA: 'LV', MLT: 'MT', LTU: 'LT',
  EST: 'EE', SVN: 'SI', ISL: 'IS', LUX: 'LU', MAR: 'MA', TUN: 'TN',
  DZA: 'DZ', PAK: 'PK', BGD: 'BD', LKA: 'LK', NPL: 'NP', KAZ: 'KZ',
  URY: 'UY', PRY: 'PY', DOM: 'DO', JAM: 'JM', TTO: 'TT', HND: 'HN',
  SLV: 'SV', NIC: 'NI', CUB: 'CU', PRI: 'PR', ALB: 'AL', BIH: 'BA',
  MKD: 'MK', MNE: 'ME', MDA: 'MD', BLR: 'BY', GEO: 'GE', ARM: 'AM',
  AZE: 'AZ', CYP: 'CY', MAC: 'MO', MNG: 'MN', KHM: 'KH', LAO: 'LA',
  MMR: 'MM', BRN: 'BN', FJI: 'FJ', PNG: 'PG', QAT: 'QA', KWT: 'KW',
  BHR: 'BH', OMN: 'OM', JOR: 'JO', LBN: 'LB', IRQ: 'IQ', ETH: 'ET',
  TZA: 'TZ', UGA: 'UG', ZWE: 'ZW', ZMB: 'ZM', MOZ: 'MZ', AGO: 'AO',
  SEN: 'SN', CIV: 'CI', CMR: 'CM',
  // 2026-09-24 optimize-16 (U1 item 44): the REST of ISO 3166-1, plus XKX —
  // the user-assigned code Apple writes for Kosovo. Before this, 25 ISO-3
  // codes Apple really emits (AIA, ATG, BHS, BMU, BRB, BWA, CYM, MUS, VGB …)
  // resolved to nothing and those countries fell off the map.
  AFG: 'AF', ALA: 'AX', ASM: 'AS', AND: 'AD', AIA: 'AI', ATA: 'AQ',
  ATG: 'AG', ABW: 'AW', BHS: 'BS', BRB: 'BB', BLZ: 'BZ', BEN: 'BJ',
  BMU: 'BM', BTN: 'BT', BES: 'BQ', BWA: 'BW', BVT: 'BV', IOT: 'IO',
  BFA: 'BF', BDI: 'BI', CPV: 'CV', CYM: 'KY', CAF: 'CF', TCD: 'TD',
  CXR: 'CX', CCK: 'CC', COM: 'KM', COG: 'CG', COD: 'CD', COK: 'CK',
  CUW: 'CW', DJI: 'DJ', DMA: 'DM', GNQ: 'GQ', ERI: 'ER', SWZ: 'SZ',
  FLK: 'FK', FRO: 'FO', GUF: 'GF', PYF: 'PF', ATF: 'TF', GAB: 'GA',
  GMB: 'GM', GIB: 'GI', GRL: 'GL', GRD: 'GD', GLP: 'GP', GUM: 'GU',
  GGY: 'GG', GIN: 'GN', GNB: 'GW', GUY: 'GY', HTI: 'HT', HMD: 'HM',
  VAT: 'VA', IRN: 'IR', IMN: 'IM', JEY: 'JE', KIR: 'KI', PRK: 'KP',
  KGZ: 'KG', LSO: 'LS', LBR: 'LR', LBY: 'LY', LIE: 'LI', MDG: 'MG',
  MWI: 'MW', MDV: 'MV', MLI: 'ML', MHL: 'MH', MTQ: 'MQ', MRT: 'MR',
  MUS: 'MU', MYT: 'YT', FSM: 'FM', MCO: 'MC', MSR: 'MS', NAM: 'NA',
  NRU: 'NR', NCL: 'NC', NER: 'NE', NIU: 'NU', NFK: 'NF', MNP: 'MP',
  PLW: 'PW', PSE: 'PS', PCN: 'PN', REU: 'RE', RWA: 'RW', BLM: 'BL',
  SHN: 'SH', KNA: 'KN', LCA: 'LC', MAF: 'MF', SPM: 'PM', VCT: 'VC',
  WSM: 'WS', SMR: 'SM', STP: 'ST', SYC: 'SC', SLE: 'SL', SXM: 'SX',
  SLB: 'SB', SOM: 'SO', SGS: 'GS', SSD: 'SS', SDN: 'SD', SUR: 'SR',
  SJM: 'SJ', SYR: 'SY', TJK: 'TJ', TLS: 'TL', TGO: 'TG', TKL: 'TK',
  TON: 'TO', TKM: 'TM', TCA: 'TC', TUV: 'TV', UMI: 'UM', UZB: 'UZ',
  VUT: 'VU', VGB: 'VG', VIR: 'VI', WLF: 'WF', ESH: 'EH', YEM: 'YE',
  XKX: 'XK',
});

// ISO-2 → display name. Names deliberately match the world map's data-name
// keys (geo-world-paths.js uses Natural Earth short names: "Czechia",
// "South Korea", "Taiwan") so canonical rows light up their map shapes.
export const ISO2_TO_NAME = Object.freeze({
  US: 'United States', GB: 'United Kingdom', DE: 'Germany', FR: 'France',
  AU: 'Australia', CA: 'Canada', JP: 'Japan', BR: 'Brazil', MX: 'Mexico',
  NL: 'Netherlands', SE: 'Sweden', NO: 'Norway', DK: 'Denmark', FI: 'Finland',
  PL: 'Poland', IT: 'Italy', ES: 'Spain', CH: 'Switzerland', AT: 'Austria',
  BE: 'Belgium', NZ: 'New Zealand', IE: 'Ireland', PT: 'Portugal',
  ZA: 'South Africa', IN: 'India', CN: 'China', KR: 'South Korea',
  ID: 'Indonesia', TR: 'Turkey', AR: 'Argentina', CL: 'Chile', CO: 'Colombia',
  PH: 'Philippines', VN: 'Vietnam', TH: 'Thailand', MY: 'Malaysia',
  SG: 'Singapore', IL: 'Israel', AE: 'United Arab Emirates', SA: 'Saudi Arabia',
  NG: 'Nigeria', KE: 'Kenya', GH: 'Ghana', EG: 'Egypt', RU: 'Russia',
  UA: 'Ukraine', CZ: 'Czechia', HU: 'Hungary', RO: 'Romania',
  HR: 'Croatia', GR: 'Greece', SK: 'Slovakia', BG: 'Bulgaria', RS: 'Serbia',
  PE: 'Peru', VE: 'Venezuela', EC: 'Ecuador', GT: 'Guatemala', PA: 'Panama',
  CR: 'Costa Rica', TW: 'Taiwan', HK: 'Hong Kong', BO: 'Bolivia',
  LV: 'Latvia', MT: 'Malta', LT: 'Lithuania', EE: 'Estonia', SI: 'Slovenia',
  IS: 'Iceland', LU: 'Luxembourg', MA: 'Morocco', TN: 'Tunisia',
  DZ: 'Algeria', PK: 'Pakistan', BD: 'Bangladesh', LK: 'Sri Lanka',
  NP: 'Nepal', KZ: 'Kazakhstan', UY: 'Uruguay', PY: 'Paraguay',
  DO: 'Dominican Republic', JM: 'Jamaica', TT: 'Trinidad and Tobago',
  HN: 'Honduras', SV: 'El Salvador', NI: 'Nicaragua', CU: 'Cuba',
  PR: 'Puerto Rico', AL: 'Albania', BA: 'Bosnia and Herzegovina',
  MK: 'North Macedonia', ME: 'Montenegro', MD: 'Moldova', BY: 'Belarus',
  GE: 'Georgia', AM: 'Armenia', AZ: 'Azerbaijan', CY: 'Cyprus', MO: 'Macao',
  MN: 'Mongolia', KH: 'Cambodia', LA: 'Laos', MM: 'Myanmar', BN: 'Brunei',
  FJ: 'Fiji', PG: 'Papua New Guinea', QA: 'Qatar', KW: 'Kuwait',
  BH: 'Bahrain', OM: 'Oman', JO: 'Jordan', LB: 'Lebanon', IQ: 'Iraq',
  ET: 'Ethiopia', TZ: 'Tanzania', UG: 'Uganda', ZW: 'Zimbabwe',
  ZM: 'Zambia', MZ: 'Mozambique', AO: 'Angola', SN: 'Senegal',
  CI: 'Ivory Coast', CM: 'Cameroon',
  // 2026-09-24 optimize-16 (U1 item 44): every other ISO-2, named as the
  // Natural Earth atlas the map is drawn from names it
  // (data/world-map-paths.js WORLD_COUNTRY_NAMES) so a canonical row lights
  // its own shape. Codes the atlas does not draw carry their common short name.
  AF: 'Afghanistan', AX: 'Åland', AS: 'American Samoa',
  AD: 'Andorra', AI: 'Anguilla', AQ: 'Antarctica',
  AG: 'Antigua and Barbuda', AW: 'Aruba', BS: 'Bahamas',
  BB: 'Barbados', BZ: 'Belize', BJ: 'Benin',
  BM: 'Bermuda', BT: 'Bhutan', BQ: 'Caribbean Netherlands',
  BW: 'Botswana', BV: 'Bouvet Island', IO: 'British Indian Ocean Territory',
  BF: 'Burkina Faso', BI: 'Burundi', CV: 'Cape Verde',
  KY: 'Cayman Islands', CF: 'Central African Republic', TD: 'Chad',
  CX: 'Christmas Island', CC: 'Cocos (Keeling) Islands', KM: 'Comoros',
  CG: 'Congo', CD: 'DR Congo', CK: 'Cook Islands',
  CW: 'Curaçao', DJ: 'Djibouti', DM: 'Dominica',
  GQ: 'Equatorial Guinea', ER: 'Eritrea', SZ: 'Eswatini',
  FK: 'Falkland Islands', FO: 'Faroe Islands', GF: 'French Guiana',
  PF: 'French Polynesia', TF: 'French Southern Territories', GA: 'Gabon',
  GM: 'Gambia', GI: 'Gibraltar', GL: 'Greenland',
  GD: 'Grenada', GP: 'Guadeloupe', GU: 'Guam',
  GG: 'Guernsey', GN: 'Guinea', GW: 'Guinea-Bissau',
  GY: 'Guyana', HT: 'Haiti', HM: 'Heard Island and McDonald Islands',
  VA: 'Vatican City', IR: 'Iran', IM: 'Isle of Man',
  JE: 'Jersey', KI: 'Kiribati', KP: 'North Korea',
  KG: 'Kyrgyzstan', LS: 'Lesotho', LR: 'Liberia',
  LY: 'Libya', LI: 'Liechtenstein', MG: 'Madagascar',
  MW: 'Malawi', MV: 'Maldives', ML: 'Mali',
  MH: 'Marshall Islands', MQ: 'Martinique', MR: 'Mauritania',
  MU: 'Mauritius', YT: 'Mayotte', FM: 'Micronesia',
  MC: 'Monaco', MS: 'Montserrat', NA: 'Namibia',
  NR: 'Nauru', NC: 'New Caledonia', NE: 'Niger',
  NU: 'Niue', NF: 'Norfolk Island', MP: 'Northern Mariana Islands',
  PW: 'Palau', PS: 'Palestine', PN: 'Pitcairn Islands',
  RE: 'Réunion', RW: 'Rwanda', BL: 'Saint Barthélemy',
  SH: 'Saint Helena', KN: 'Saint Kitts and Nevis', LC: 'Saint Lucia',
  MF: 'Saint Martin', PM: 'Saint Pierre and Miquelon', VC: 'Saint Vincent and the Grenadines',
  WS: 'Samoa', SM: 'San Marino', ST: 'São Tomé and Príncipe',
  SC: 'Seychelles', SL: 'Sierra Leone', SX: 'Sint Maarten',
  SB: 'Solomon Islands', SO: 'Somalia', GS: 'South Georgia and the South Sandwich Islands',
  SS: 'South Sudan', SD: 'Sudan', SR: 'Suriname',
  SJ: 'Svalbard and Jan Mayen', SY: 'Syria', TJ: 'Tajikistan',
  TL: 'Timor-Leste', TG: 'Togo', TK: 'Tokelau',
  TO: 'Tonga', TM: 'Turkmenistan', TC: 'Turks and Caicos Islands',
  TV: 'Tuvalu', UM: 'U.S. Minor Outlying Islands', UZ: 'Uzbekistan',
  VU: 'Vanuatu', VG: 'British Virgin Islands', VI: 'U.S. Virgin Islands',
  WF: 'Wallis and Futuna', EH: 'Western Sahara', YE: 'Yemen',
  XK: 'Kosovo',
});

// 2026-09-24 optimize-16 (U1 item 44): names are compared FOLDED, because the
// platforms spell one country several ways — "St. Kitts & Nevis" and "Saint
// Kitts and Nevis", "Turks & Caicos Islands" and "Turks and Caicos", "Türkiye"
// and "Turkey". Before, each spelling was a different country and the shares
// split. Diacritics off, curly quotes straightened, "&" → "and", a leading
// "St."/"St" → "saint", other punctuation to a space, whitespace collapsed.
function foldCountryName(s) {
  return String(s == null ? '' : s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/^st\.?\s+/, 'saint ')
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Reverse lookup: folded display name → ISO-2 (covers Spotify's
// proper-name-only rows and the long/short forms the platforms use).
const NAME_TO_ISO2 = (() => {
  const m = new Map();
  for (const [code, name] of Object.entries(ISO2_TO_NAME)) m.set(foldCountryName(name), code);
  // Aliases seen in platform data / Natural Earth variants.
  const aliases = [
    ['united states of america', 'US'], ['usa', 'US'], ['uk', 'GB'], ['great britain', 'GB'],
    ['czech republic', 'CZ'], ['republic of korea', 'KR'], ['korea, republic of', 'KR'],
    ['viet nam', 'VN'], ['russian federation', 'RU'], ["côte d'ivoire", 'CI'],
    ['macedonia', 'MK'], ['burma', 'MM'],
    ['china mainland', 'CN'], ['mainland china', 'CN'], ['hong kong sar china', 'HK'],
    ['hong kong sar', 'HK'], ['macao sar china', 'MO'], ['macau', 'MO'],
    ['macau sar china', 'MO'], ['türkiye', 'TR'], ['the bahamas', 'BS'],
    ['bahamas, the', 'BS'], ['the gambia', 'GM'], ['gambia, the', 'GM'],
    ['cabo verde', 'CV'], ['swaziland', 'SZ'], ['east timor', 'TL'], ['holy see', 'VA'],
    ['vatican', 'VA'], ['democratic republic of the congo', 'CD'],
    ['congo, democratic republic of the', 'CD'], ['congo (kinshasa)', 'CD'],
    ['republic of the congo', 'CG'], ['congo (brazzaville)', 'CG'],
    ["korea, democratic people's republic of", 'KP'], ['iran, islamic republic of', 'IR'],
    ['syrian arab republic', 'SY'], ['bolivia, plurinational state of', 'BO'],
    ['venezuela, bolivarian republic of', 'VE'], ['moldova, republic of', 'MD'],
    ['tanzania, united republic of', 'TZ'], ["lao people's democratic republic", 'LA'],
    ['palestine, state of', 'PS'], ['palestinian territories', 'PS'],
    ['virgin islands, british', 'VG'], ['virgin islands, u.s.', 'VI'],
    ['us virgin islands', 'VI'], ['turks and caicos', 'TC'],
    ['saint vincent and grenadines', 'VC'], ['brunei darussalam', 'BN'],
    ['micronesia, federated states of', 'FM'], ['taiwan, province of china', 'TW'],
    ['curacao', 'CW'], ['reunion', 'RE'], ['aland islands', 'AX'],
  ];
  for (const [alias, code] of aliases) m.set(foldCountryName(alias), code);
  return m;
})();

/**
 * Canonical ISO-2 for a geo entry ({ code?, name? }). Order: 2-letter code →
 * 3-letter code lookup → name-is-ISO2 (Amazon) → display-name lookup. null
 * when nothing resolves (caller keeps the row keyed by name — honest, never
 * dropped).
 */
export function iso2Of(entry) {
  if (!entry) return null;
  const raw = String(entry.code || '').trim().toUpperCase();
  if (raw.length === 2 && ISO2_TO_NAME[raw]) return raw;
  if (raw.length === 3 && ISO3_TO_ISO2[raw]) return ISO3_TO_ISO2[raw];
  const name = String(entry.name || '').trim();
  const nameUp = name.toUpperCase();
  if (nameUp.length === 2 && ISO2_TO_NAME[nameUp]) return nameUp;
  if (nameUp.length === 3 && ISO3_TO_ISO2[nameUp]) return ISO3_TO_ISO2[nameUp];
  const byName = NAME_TO_ISO2.get(foldCountryName(name));
  return byName || null;
}

/** Display name for an ISO-2 code; `fallback` when unknown. */
export function displayName(iso2, fallback) {
  return (iso2 && ISO2_TO_NAME[iso2]) || fallback || (iso2 || '');
}

/**
 * Merge raw country rows ({ code?, name, listeners?, activeListeners? }) into
 * one canonical row per country:
 *   [{ code, name, listeners, activeListeners, activePct, sharePct }]
 * listeners/activeListeners are summed across variants; sharePct is each
 * country's % of the merged listener total (1 decimal); activePct is
 * recomputed from the summed values (null when either side is missing).
 * Rows that resolve to no ISO-2 are kept, keyed by normalized name.
 * Sorted by listeners DESC (null-listener rows last).
 */
export function canonicalizeCountries(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const merged = new Map();
  for (const r of rows) {
    if (!r) continue;
    const code = iso2Of(r);
    const key = code || `name:${String(r.name || '').trim().toLowerCase()}`;
    if (!key || key === 'name:') continue;
    let e = merged.get(key);
    if (!e) {
      e = { code: code || null, name: displayName(code, String(r.name || '').trim()), listeners: null, activeListeners: null };
      merged.set(key, e);
    }
    if (r.listeners != null && Number.isFinite(Number(r.listeners))) {
      e.listeners = (e.listeners || 0) + Number(r.listeners);
    }
    if (r.activeListeners != null && Number.isFinite(Number(r.activeListeners))) {
      e.activeListeners = (e.activeListeners || 0) + Number(r.activeListeners);
    }
  }
  const out = Array.from(merged.values());
  const total = out.reduce((s, e) => s + (e.listeners || 0), 0);
  for (const e of out) {
    e.sharePct = total > 0 && e.listeners != null
      ? Math.round((e.listeners / total) * 1000) / 10
      : null;
    e.activePct = (e.listeners != null && e.listeners > 0 && e.activeListeners != null)
      ? Math.round((e.activeListeners / e.listeners) * 1000) / 10
      : null;
  }
  out.sort((a, b) => (b.listeners != null ? b.listeners : -1) - (a.listeners != null ? a.listeners : -1));
  return out;
}
