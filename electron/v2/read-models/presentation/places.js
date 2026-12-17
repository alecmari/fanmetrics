'use strict';

// presentation/places.js — place names: fold, catalog, find in text, judge
// when to ask (1.9 Plan F, task 2).
//
// Pure: no db, no network, no model. The catalog is built from rows the app
// already stores (audience_geo, release_geo, events). A name that could be
// something other than the place ("Reading", a song title, two Parises) is
// never matched by guess: ambiguity() names why, and the person is asked once
// (Plan F tasks 3 and 4).

const fs = require('fs');

// Letters NFD does not split into a base letter and a mark ("Łódź" would
// otherwise fold to "łodz" and never meet a comment that writes "Lodz").
const PLAIN_LETTERS = Object.freeze({ 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'þ': 'th', 'ı': 'i' });
const PLAIN_RE = new RegExp(`[${Object.keys(PLAIN_LETTERS).join('')}]`, 'g');

/** foldPlace('São  Paulo!') → 'sao paulo': accents off, lower case, one space between words. */
function foldPlace(s) {
  if (s == null) return '';
  return String(s)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(PLAIN_RE, (ch) => PLAIN_LETTERS[ch])
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function _code(code) {
  return code == null ? '' : String(code).trim().toUpperCase();
}

/** placeKey({ scope, name, code }) → 'city:<folded>|<CODE>' or 'country:<CODE>'. */
function placeKey({ scope, name, code } = {}) {
  if (scope === 'country') return `country:${_code(code)}`;
  return `city:${foldPlace(name)}|${_code(code)}`;
}

/** splitEventCity('Denver, CO') → { name: 'Denver', hint: 'CO' }; no comma → hint null. */
function splitEventCity(s) {
  const str = s == null ? '' : String(s).trim();
  const i = str.indexOf(',');
  if (i < 0) return { name: str || null, hint: null };
  const name = str.slice(0, i).trim();
  const hint = str.slice(i + 1).trim();
  return { name: name || null, hint: hint || null };
}

/**
 * buildPlaceCatalog(rows) — rows { scope, name, code, region, from } where
 * from is 'audience_geo' | 'release_geo' | 'events'.
 * → { byKey: Map<placeKey, place>, byFolded: Map<folded, placeKey[]> }
 * place: { key, scope, name, folded, code, region, from: string[] }. The first
 * row seen for a key gives its name and region (a later row fills a missing
 * region); `from` collects every table it was seen in.
 *
 * A city with no country code (an event city: "Denver, CO" gives a region
 * hint, not a code) joins the one coded city with the same folded name when
 * exactly one exists. With two or more coded cities of that name it stays its
 * own entry, so the name is still asked about; with none it stays as it is.
 * Coded rows are read first, so the order of the rows does not change this.
 * Such a coded place carries joinsCodeless: true, so a platform row with no
 * code (Instagram) is read as it too; with two coded places of the name
 * neither carries it, and a codeless row is neither.
 */
function buildPlaceCatalog(rows) {
  const byKey = new Map();
  const byFolded = new Map();
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && (r.scope === 'city' || r.scope === 'country'));
  const codeless = (r) => r.scope === 'city' && !_code(r.code);
  const add = (r, key) => {
    const folded = foldPlace(r.name);
    let place = byKey.get(key);
    if (!place) {
      place = { key, scope: r.scope, name: String(r.name).trim(), folded, code: _code(r.code) || null, region: r.region || null, from: [] };
      byKey.set(key, place);
    } else if (!place.region && r.region) {
      place.region = r.region;
    }
    if (r.from && !place.from.includes(r.from)) place.from.push(r.from);
    const keys = byFolded.get(folded) || [];
    if (!keys.includes(key)) keys.push(key);
    byFolded.set(folded, keys);
  };
  for (const r of list) {
    if (codeless(r) || !foldPlace(r.name)) continue;
    if (r.scope === 'country' && !_code(r.code)) continue;
    add(r, placeKey(r));
  }
  for (const r of list) {
    if (!codeless(r)) continue;
    const folded = foldPlace(r.name);
    if (!folded) continue;
    const coded = (byFolded.get(folded) || []).filter((k) => k.startsWith('city:') && !k.endsWith('|'));
    add(r, coded.length === 1 ? coded[0] : placeKey(r));
  }
  // The same rule for a platform's own codeless city row (Instagram stores
  // every city with no code): it is a coded place only when that place is the
  // one coded city of its name. rowIsPlace (fan-places) reads this flag.
  for (const keys of byFolded.values()) {
    const coded = keys.filter((k) => k.startsWith('city:') && !k.endsWith('|'));
    if (coded.length === 1) byKey.get(coded[0]).joinsCodeless = true;
  }
  return { byKey, byFolded };
}

/**
 * findPlaceMentions(text, catalog, { minChars = 3 }) → [{ folded, start, end }]
 * start / end are offsets into foldPlace(text). Three-word windows are tried
 * first, then two, then one: the longest match wins and its words are not
 * matched again ("new york" never also yields "york"). A name shorter than
 * minChars never matches ("la", "ny").
 */
function findPlaceMentions(text, catalog, { minChars = 3 } = {}) {
  const folded = foldPlace(text);
  if (!folded || !catalog || !catalog.byFolded) return [];
  const words = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(folded))) words.push({ w: m[0], start: m.index, end: m.index + m[0].length });
  const out = [];
  let i = 0;
  while (i < words.length) {
    let hit = 0;
    for (let len = Math.min(3, words.length - i); len >= 1; len -= 1) {
      const cand = words.slice(i, i + len).map((x) => x.w).join(' ');
      if (cand.length >= minChars && catalog.byFolded.has(cand)) {
        out.push({ folded: cand, start: words[i].start, end: words[i + len - 1].end });
        hit = len;
        break;
      }
    }
    i += hit || 1;
  }
  return out;
}

/**
 * loadWordList(path) → Set of the lower-case entries of a word list, or null
 * when it cannot be read. A capitalised entry is a proper noun ("Denver") and
 * is skipped: only ordinary words make a name ambiguous.
 */
function loadWordList(path = '/usr/share/dict/words') {
  let raw;
  try { raw = fs.readFileSync(path, 'utf8'); } catch (_) { return null; }
  const out = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const w = line.trim();
    if (w && w === w.toLowerCase()) out.add(w);
  }
  return out;
}

function _has(set, folded) {
  if (!set || typeof set.has !== 'function') return false;
  if (set.has(folded)) return true;
  for (const v of set) if (foldPlace(v) === folded) return true;
  return false;
}

/**
 * ambiguity(folded, { catalog, words, releaseTitles, artistNames })
 * → null | 'release-title' | 'artist-name' | 'several-places' | 'ordinary-word' | 'no-word-list'
 * Checked in that order. 'ordinary-word' and 'no-word-list' apply to one-word
 * names only: with no word list (words null) every one-word name is asked
 * about once.
 */
function ambiguity(folded, { catalog = null, words = null, releaseTitles = null, artistNames = null } = {}) {
  const f = foldPlace(folded);
  if (_has(releaseTitles, f)) return 'release-title';
  if (_has(artistNames, f)) return 'artist-name';
  const keys = catalog && catalog.byFolded ? catalog.byFolded.get(f) : null;
  if (keys && keys.length > 1) return 'several-places';
  if (!f.includes(' ')) {
    if (words == null) return 'no-word-list';
    if (words.has(f)) return 'ordinary-word';
  }
  return null;
}

const AMBIGUITY_TEXT = Object.freeze({
  'ordinary-word': 'This is also an ordinary word. Is it the place?',
  'several-places': 'More than one place has this name. Which one?',
  'release-title': 'This is also one of your song titles.',
  'artist-name': 'This is also an artist\'s name.',
  'no-word-list': 'This Mac has no word list, so one-word names are asked about once.',
});

module.exports = {
  foldPlace,
  placeKey,
  splitEventCity,
  buildPlaceCatalog,
  findPlaceMentions,
  loadWordList,
  ambiguity,
  AMBIGUITY_TEXT,
};
