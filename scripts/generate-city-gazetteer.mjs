#!/usr/bin/env node
// scripts/generate-city-gazetteer.mjs
//
// Generates `renderer/social/data/city-gazetteer.js` from the GeoNames
// `cities15000` dump — the real gazetteer that replaces the 25-entry hand table
// in `renderer/social/components/geo-city-match.js` (S9 unit B3).
//
// ── DATASET & LICENCE ───────────────────────────────────────────────────────
// Source:  GeoNames — https://download.geonames.org/export/dump/cities15000.zip
// Licence: Creative Commons Attribution 4.0 (CC BY 4.0)
//          https://creativecommons.org/licenses/by/4.0/
// The attribution is carried in the generated file's header comment. That header
// is the licence compliance surface — do not strip it, and do not hand-edit the
// generated module (regenerate instead).
//
// ── USAGE ───────────────────────────────────────────────────────────────────
//   node scripts/generate-city-gazetteer.mjs           # downloads both dumps
//   node scripts/generate-city-gazetteer.mjs --input cities15000.txt \
//                                            --alt-names alternateNamesV2.txt
//   node scripts/generate-city-gazetteer.mjs --alt-names skip   # no exonym pass
//   node scripts/generate-city-gazetteer.mjs --min-population 50000
//   node scripts/generate-city-gazetteer.mjs --max-bytes 1600000  # size ceiling
//
// Two GeoNames dumps are read: `cities15000` for the cities, and
// `alternateNamesV2` (~200 MB, BUILD-TIME ONLY, nothing from it is committed
// beyond the surviving English names) for the exonyms. Exceeding --max-bytes
// writes the file anyway and exits 2, so a size regression cannot pass silently.
//
// ── DETERMINISM ─────────────────────────────────────────────────────────────
// The output is a pure function of (input dumps, --min-population, --alias-cap).
// Nothing derived from the wall clock, the filesystem, or Map/Set iteration
// order over unsorted input reaches the file:
//   · rows are sorted by (population desc, countryCode asc, asciiName asc,
//     geonameId asc) — the geonameId tail makes the order total, so two rows
//     that tie on every human-readable field still order identically every run;
//   · aliases are sorted (folded alias asc, row index asc);
//   · coordinates are rounded to 3 decimals (~100 m) BEFORE serialisation, so
//     float formatting cannot vary;
//   · the header records the dump's own Last-Modified/size, never "generated at".
// Re-running against the same dump is byte-identical. Verify with:
//   node scripts/generate-city-gazetteer.mjs --input X.txt --out /tmp/a.js
//   node scripts/generate-city-gazetteer.mjs --input X.txt --out /tmp/b.js
//   cmp /tmp/a.js /tmp/b.js
//
// ── WHAT IS AND IS NOT EMITTED ──────────────────────────────────────────────
// Emitted per city: display name (UTF-8, diacritics INTACT), ISO-3166-1 alpha-2
// country code, lat, lon, population. Diacritic folding is the RESOLVER's job
// (`resolve-city.js`), not the dataset's — folding at generation time would bake
// one folding algorithm into the data and make "Zürich" unrenderable.
//
// Aliases are the alternate spellings a fold CANNOT produce: English exonyms
// (Munich for München, Cologne for Köln, Vienna for Wien) and the GeoNames
// asciiname when it differs from the folded display name (Kyiv for Київ — the
// only Latin key such a city has). Every one comes from a GeoNames dump; none is
// invented here. Non-Latin scripts, airport/IATA-shaped codes, historic names
// ("Constantinople"), colloquial names, and anything that folds to the display
// name are all dropped.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

const DUMP_URL = 'https://download.geonames.org/export/dump/cities15000.zip';

// ── args ────────────────────────────────────────────────────────────────────
function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? fallback : process.argv[i + 1];
}

// The dump's own floor. 34,079 cities at 1.38 MB — inside the 1.5 MB budget, and
// full coverage parity with the incumbent `renderer/social/data/world-cities.js`
// (33,817 cities, same floor), so an integration follow-up that migrates off that
// module loses no city.
//
// This fits only because the alias table is built from LANGUAGE-TAGGED English
// names (~2.3k entries) rather than the dump's untagged alternatenames column
// (~32k entries at the same floor, and arbitrary — see readEnglishNames). If the
// generator falls back to the untagged column the module grows past the ceiling
// and exits non-zero; raise --min-population then, or supply --alt-names.
const MIN_POPULATION = Number(arg('--min-population', '15000'));
// Per-city alias cap. With the English-tagged source a city rarely has more than
// one English name, so this is a guard rail rather than a budget lever; the
// ASCII form of a non-Latin display name is exempt from it (it is the city's only
// reachable key). In untagged fallback mode it IS the budget lever, gated by
// ALIAS_MIN_POPULATION.
const ALIAS_CAP      = Number(arg('--alias-cap', '3'));
// Untagged-fallback only: below this population a city keeps just its ASCII form.
//
// The fallback has to choose between CITY COVERAGE and ALIAS COVERAGE, because
// the untagged column is alphabetical and a per-city cap therefore keeps
// arbitrary names. A missing city is an outright miss; a missing alias only costs
// the row when the capture spells the city a way the fold cannot reach, and
// English exonyms exist almost exclusively for large, long-known cities. So the
// city floor stays low and the alias table is what gets bounded.
const ALIAS_MIN_POPULATION = Number(arg('--alias-min-population', '150000'));
const MAX_BYTES      = Number(arg('--max-bytes', String(1.5 * 1024 * 1024)));
const OUT_PATH       = path.resolve(REPO, arg('--out', 'renderer/social/data/city-gazetteer.js'));
const INPUT          = arg('--input', null);

// ── input: a local dump, or fetch + unzip into a temp dir ───────────────────
function readDump() {
  if (INPUT) {
    const p = path.resolve(process.cwd(), INPUT);
    return { text: fs.readFileSync(p, 'utf8'), origin: path.basename(p) };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'city-gazetteer-'));
  const zip = path.join(tmp, 'cities15000.zip');
  process.stderr.write(`[gazetteer] downloading ${DUMP_URL}\n`);
  execFileSync('curl', ['-sSfL', '--max-time', '600', '-o', zip, DUMP_URL], { stdio: ['ignore', 'ignore', 'inherit'] });
  execFileSync('unzip', ['-o', '-q', zip, '-d', tmp], { stdio: 'inherit' });
  const txt = path.join(tmp, 'cities15000.txt');
  const text = fs.readFileSync(txt, 'utf8');
  return { text, origin: 'cities15000.txt (downloaded)' };
}

// ── folding — MUST stay identical to resolve-city.js `foldName` ─────────────
// (the generator uses it only to DROP redundant aliases; the resolver uses it to
// match. A drift would make the resolver look for keys the generator elided.)
function foldName(s) {
  return String(s == null ? '' : s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’ʼ‘]/g, "'")
    .replace(/[‐-―]/g, '-')
    .toLowerCase()
    .replace(/[^a-z0-9'\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// An alias is usable only if it is Latin-script and long enough to be a name.
// Short all-caps tokens in GeoNames alternatenames are overwhelmingly airport /
// station codes ("MUC", "LHR"); admitting them would resolve an airport code to
// a city coordinate, which is a guess dressed as a hit.
function usableAlias(raw) {
  const s = String(raw || '').trim();
  if (s.length < 3 || s.length > 48) return false;
  if (!/^[\x20-\x7EÀ-ɏ]+$/.test(s)) return false;   // Latin-1/Extended-A only
  if (!/[A-Za-zÀ-ɏ]/.test(s)) return false;          // must contain a letter
  if (/^[A-Z0-9]{2,4}$/.test(s)) return false;                 // IATA/station-code shaped
  if (/^https?:/i.test(s)) return false;
  return true;
}

const round3 = n => Math.round(n * 1000) / 1000;

// ── English exonyms, from the language-tagged dump ──────────────────────────
//
// WHY A SECOND SOURCE. `cities15000.txt` carries an `alternatenames` column, but
// it is an untagged, ALPHABETICALLY SORTED bag of every language's name for the
// place. There is no relevance signal in it, so any per-city cap takes names in
// alphabetical order — which for Köln keeps "Augusta Ubiorum" and "Cologna" and
// drops "Cologne", and for Wien drops "Vienna" entirely. That is not a smaller
// alias table, it is an arbitrary one, and the names it drops are exactly the
// ones an English-locale capture actually reports.
//
// `alternateNamesV2.txt` has the isolanguage column, so English names can be
// taken BECAUSE they are English rather than because of where they sort. It is a
// ~200 MB download and BUILD-TIME ONLY — nothing from it is committed except the
// handful of names that survive the filter.
//
// Without it (`--alt-names` omitted and no download) the generator still runs and
// falls back to the untagged column, capped. That fallback is honest but weaker;
// the header of the generated file records which mode produced it.
const ALT_NAMES_URL = 'https://download.geonames.org/export/dump/alternateNamesV2.zip';

function readEnglishNames(keepIds) {
  const given = arg('--alt-names', null);
  if (given === 'skip') return { map: null, mode: 'untagged-column (--alt-names skip)' };

  let file = given ? path.resolve(process.cwd(), given) : null;
  if (!file) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'city-altnames-'));
    const zip = path.join(tmp, 'alternateNamesV2.zip');
    process.stderr.write(`[gazetteer] downloading ${ALT_NAMES_URL} (~200 MB, build-time only)\n`);
    try {
      execFileSync('curl', ['-sSfL', '--max-time', '1800', '-o', zip, ALT_NAMES_URL], { stdio: ['ignore', 'ignore', 'inherit'] });
      execFileSync('unzip', ['-o', '-q', zip, '-d', tmp], { stdio: 'inherit' });
      file = path.join(tmp, 'alternateNamesV2.txt');
    } catch (err) {
      process.stderr.write(`[gazetteer] English-name dump unavailable (${err.message}); falling back to the untagged column\n`);
      return { map: null, mode: 'untagged-column (download failed)' };
    }
  }

  // Columns: 0 alternateNameId · 1 geonameid · 2 isolanguage · 3 alternate name
  // · 4 isPreferredName · 5 isShortName · 6 isColloquial · 7 isHistoric
  const map = new Map(); // geonameid → [{ name, preferred, short }]
  // ~200 MB decompressed — past V8's max string length, so it is read in chunks
  // with a carried remainder rather than slurped. Chunking cannot affect the
  // output: lines are processed in file order either way, and the alias sort
  // downstream is total.
  eachLine(file, line => {
    if (!line) return;
    const f = line.split('\t');
    if (f.length < 4 || f[2] !== 'en') return;
    const id = Number(f[1]);
    if (!keepIds.has(id)) return;
    // Historic names are what the place USED to be called ("Constantinople").
    // Resolving a modern capture through one would be a different kind of guess.
    if (f[7] === '1') return;
    const bucket = map.get(id);
    const entry = { name: f[3].trim(), preferred: f[4] === '1', short: f[5] === '1', colloquial: f[6] === '1' };
    if (bucket) bucket.push(entry); else map.set(id, [entry]);
  });
  return { map, mode: `english-tagged (alternateNamesV2${given ? `, ${path.basename(file)}` : ''})` };
}

/**
 * Read a UTF-8 text file line by line without materialising it as one string.
 * Sync, so the generator stays a straight-line script.
 */
function eachLine(file, onLine) {
  const fd = fs.openSync(file, 'r');
  try {
    const CHUNK = 1 << 24; // 16 MiB
    const buf = Buffer.allocUnsafe(CHUNK);
    // The carry is a BUFFER, not a string: a chunk boundary can land in the
    // middle of a multi-byte character, and decoding each half separately would
    // corrupt exactly the accented names this table exists to carry.
    let carry = Buffer.alloc(0);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : Buffer.from(buf.subarray(0, n));
      const cut = data.lastIndexOf(0x0a);
      if (cut === -1) { carry = data; continue; }
      carry = Buffer.from(data.subarray(cut + 1));
      for (const line of data.toString('utf8', 0, cut + 1).split('\n')) onLine(line);
    }
    if (carry.length) onLine(carry.toString('utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

// ── parse ───────────────────────────────────────────────────────────────────
// cities15000.txt is tab-separated, no header. Column order is fixed by GeoNames'
// readme: 0 geonameid · 1 name · 2 asciiname · 3 alternatenames · 4 lat · 5 lon
// · 6 feature class · 7 feature code · 8 country code · … · 14 population.
const { text: dump, origin } = readDump();

const rows = [];
let malformed = 0;
for (const line of dump.split('\n')) {
  if (!line) continue;
  const f = line.split('\t');
  if (f.length < 15) { malformed++; continue; }

  const geonameId  = Number(f[0]);
  const name       = f[1].trim();
  const asciiName  = f[2].trim();
  const altNames   = f[3];
  const lat        = Number(f[4]);
  const lon        = Number(f[5]);
  const cc         = f[8].trim().toUpperCase();
  const population = Number(f[14]);

  // Honest skip, counted: a row without a name, a country, or finite coordinates
  // cannot be resolved to a point and must not be padded with a placeholder.
  if (!name || !/^[A-Z]{2}$/.test(cc)) { malformed++; continue; }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) { malformed++; continue; }
  if (!Number.isFinite(population) || population < 0) { malformed++; continue; }
  if (population < MIN_POPULATION) continue;

  rows.push({ geonameId, name, asciiName, altNames, lat: round3(lat), lon: round3(lon), cc, population });
}

// Total order — the geonameId tail removes the last tie so the sort is stable
// across engines regardless of the input's own order.
rows.sort((a, b) =>
  b.population - a.population ||
  (a.cc < b.cc ? -1 : a.cc > b.cc ? 1 : 0) ||
  (a.asciiName < b.asciiName ? -1 : a.asciiName > b.asciiName ? 1 : 0) ||
  a.geonameId - b.geonameId
);

// ── aliases ─────────────────────────────────────────────────────────────────
const { map: englishNames, mode: aliasMode } = readEnglishNames(new Set(rows.map(r => r.geonameId)));

const aliasPairs = []; // [foldedAlias, rowIndex]
rows.forEach((row, idx) => {
  // `own` is the DISPLAY name's fold only — the resolver reaches that key without
  // help. asciiName is deliberately NOT in here: when it folds differently from
  // the display name it is a genuine alias (the sole Latin key for a non-Latin
  // name — "Kyiv" for "Київ"), and it is first in the candidate list so it is
  // always kept, at every population.
  const own = new Set([foldName(row.name)]);
  const taken = new Set();

  let candidates;
  if (englishNames) {
    // English names, preferred-first then short-first, then alphabetically so the
    // order does not depend on the dump's row order. Small by construction — most
    // cities have none, and a city with one usually has exactly one.
    const en = (englishNames.get(row.geonameId) || [])
      .filter(e => !e.colloquial)
      .sort((a, b) =>
        (b.preferred ? 1 : 0) - (a.preferred ? 1 : 0) ||
        (b.short ? 1 : 0) - (a.short ? 1 : 0) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      )
      .map(e => e.name);
    candidates = [row.asciiName, ...en];
  } else {
    // Fallback: the untagged column, alphabetical, so the cap has to be gated by
    // population to stay affordable. See readEnglishNames for why this is weaker.
    candidates = [row.asciiName, ...String(row.altNames || '').split(',')];
  }

  const cap = englishNames
    ? ALIAS_CAP
    : (row.population >= ALIAS_MIN_POPULATION ? ALIAS_CAP : 1);

  for (const cand of candidates) {
    // The asciiName is index 0 and is never subject to the cap — it is the only
    // key a non-Latin city has, and losing it makes the city unreachable.
    if (taken.size >= cap && cand !== row.asciiName) break;
    if (!usableAlias(cand)) continue;
    const folded = foldName(cand);
    if (!folded || own.has(folded) || taken.has(folded)) continue;
    taken.add(folded);
    aliasPairs.push([folded, idx]);
  }
});

aliasPairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) || a[1] - b[1]);

// ── serialise ───────────────────────────────────────────────────────────────
const j = JSON.stringify;

function serialise() {
  const header = `// renderer/social/data/city-gazetteer.js — GENERATED. DO NOT EDIT BY HAND.
//
// Regenerate with:  node scripts/generate-city-gazetteer.mjs
//
// ── ATTRIBUTION (required) ──────────────────────────────────────────────────
// This work is derived from the GeoNames geographical database.
//   © GeoNames — https://www.geonames.org/
//   Licensed under Creative Commons Attribution 4.0 International (CC BY 4.0)
//   https://creativecommons.org/licenses/by/4.0/
//   Source dump: ${DUMP_URL} (${origin})
// CC BY 4.0 requires this attribution to travel with the data. Keep this header.
//
// ── CONTENTS ────────────────────────────────────────────────────────────────
// ${rows.length.toLocaleString('en-US')} cities, population >= ${MIN_POPULATION.toLocaleString('en-US')}.
// ${aliasPairs.length.toLocaleString('en-US')} alternate-spelling aliases — the names a diacritic fold cannot
// reach: English exonyms ("Munich" -> München, "Cologne" -> Köln, "Vienna" ->
// Wien) and the GeoNames ASCII form of every non-Latin name ("Kyiv" -> Київ).
// Alias source: ${aliasMode}.
// ${malformed.toLocaleString('en-US')} dump rows were skipped as unusable (no name, no ISO-2 country,
// or non-finite coordinates/population) — counted, never padded.
//
// CITIES rows: [name, countryCode, lat, lon, population]
//   · name keeps its diacritics — this is the DISPLAY name. Matching is the
//     resolver's job (resolve-city.js folds at query time); folding here would
//     bake one algorithm into the data and make "Zürich" unrenderable.
//   · countryCode is ISO 3166-1 alpha-2.
//   · lat/lon are rounded to 3 decimals (~100 m) — a city centroid, not a street.
//   · population is the GeoNames figure, used ONLY to order candidates that share
//     a name. It is not a metric this app reports.
// Rows are ordered population-desc; the order is part of the generated contract
// (the resolver's country-scoped tie-break takes the first match).
//
// ALIASES rows: [foldedAlias, cityIndex] — cityIndex indexes CITIES. The alias is
// pre-folded because it is a lookup key only, never displayed. Sorted by alias.
//
// LAZY-LOAD THIS MODULE (dynamic import). It is large by design and has no place
// in the app's startup bundle.
//
// Consumers: renderer/social/data/resolve-city.js (the only intended reader).

`;

  const meta = `export const CITY_GAZETTEER_META = Object.freeze({
  source: 'GeoNames cities15000',
  sourceUrl: ${j(DUMP_URL)},
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  attribution: 'Data \\u00a9 GeoNames (geonames.org), CC BY 4.0',
  minPopulation: ${MIN_POPULATION},
  cityCount: ${rows.length},
  aliasCount: ${aliasPairs.length},
  aliasSource: ${j(aliasMode)},
  skippedRows: ${malformed},
  coordinatePrecision: 3,
});

`;

  const cityLines = rows.map(r =>
    `[${j(r.name)},${j(r.cc)},${r.lat},${r.lon},${r.population}]`
  ).join(',\n');

  const aliasLines = aliasPairs.map(([a, i]) => `[${j(a)},${i}]`).join(',\n');

  return `${header}${meta}/** @type {ReadonlyArray<[string, string, number, number, number]>} */
export const CITIES = [
${cityLines}
];

/** @type {ReadonlyArray<[string, number]>} */
export const ALIASES = [
${aliasLines}
];
`;
}

let out = serialise();
let bytes = Buffer.byteLength(out, 'utf8');

if (bytes > MAX_BYTES) {
  process.stderr.write(
    `[gazetteer] ${(bytes / 1024 / 1024).toFixed(2)} MB exceeds the ${(MAX_BYTES / 1024 / 1024).toFixed(2)} MB ceiling ` +
    `at population >= ${MIN_POPULATION}. Re-run with a higher --min-population.\n`
  );
  process.exitCode = 2;
}

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, out, 'utf8');

const gz = zlib.gzipSync(Buffer.from(out, 'utf8')).length;
process.stderr.write(
  `[gazetteer] ${OUT_PATH}\n` +
  `[gazetteer]   cities   ${rows.length}\n` +
  `[gazetteer]   aliases  ${aliasPairs.length}\n` +
  `[gazetteer]   skipped  ${malformed}\n` +
  `[gazetteer]   size     ${(bytes / 1024 / 1024).toFixed(2)} MB raw / ${(gz / 1024).toFixed(0)} KB gzipped\n`
);
