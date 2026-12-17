// Pandora ZIP3 prefix → the principal city of that postal area, for display.
// Pandora reports US postal-code-prefix audience data as "ZIP3-NNN" rows.
//
// 2026-09-24 optimize-16 (U1 item 43): this module used to carry its own
// ~150-entry hand map, and a fair share of it named the wrong place (982 as
// Tacoma, 983 as Olympia, 893 as Las Vegas, 917 as Alhambra …). There is now
// ONE table — data/us-zip3.js, which also carries the coordinates the map draws
// with — so the label a list prints and the place a map marks can never
// disagree. See that file's header for how it was built and what it omits.
//
// This is an APPROXIMATION: a ZIP3 is an area, and the label is its principal
// city ("Norwood, MA"), not an official metro boundary.

import { US_ZIP3, zip3Key } from './us-zip3.js';

/** @type {Readonly<Record<string, string>>} prefix → 'City, ST' */
export const ZIP3_METRO_MAP = Object.freeze(
  Object.fromEntries(Object.entries(US_ZIP3).map(([z, row]) => [z, row[2]])),
);

/**
 * Map a Pandora ZIP3 row name (e.g. "ZIP3-660") to a human-readable label.
 * Returns the label if known, or the (zero-padded) raw name as fallback.
 *
 * Short prefixes are ZERO-PADDED: the store writes "ZIP3-20" for the 020 area,
 * and reading it as "20" matched nothing (or, worse, would read as 200).
 *
 * @param {string} zip3Name - raw Pandora row name like "ZIP3-660" or "ZIP3-20"
 * @returns {{ metro: string, zip3: string }}
 */
export function zip3ToMetro(zip3Name) {
  const match = String(zip3Name || '').match(/^ZIP3-(\d{1,3})$/i);
  if (!match) return { metro: zip3Name, zip3: zip3Name };
  const prefix = zip3Key(match[1]);
  return {
    metro: ZIP3_METRO_MAP[prefix] || `ZIP3-${prefix}`,
    zip3: `ZIP3-${prefix}`,
  };
}
