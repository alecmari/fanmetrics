// adapters/music-versions.js — remix and live versions folded under the
// original on the Releases screen (1.9 Plan D Releases, Task 6; Decision 2,
// controller ruling 7, design review S6).
//
// DISPLAY ONLY. Nothing is stored and nothing is summed: ingest keeps a
// "(Live)" or "(Remix)" release as its own row with no stored link to an
// original, so the fold is read from titles on each render. Every release
// stays reachable (a folded version is listed under its original, and the
// disclosure opens it), and every figure stays the release's own.
//
// Fold rule: a release folds under another only when both are top-level (no
// `groupId`, not a group row), the other's normalized title equals this one's
// stem (the whole tail a version marker), exactly one such candidate exists,
// of the same release type (or either type unknown), and it is not itself a
// version folded under something else. A version that outgains its original
// is never buried (ruling 7): under the 'week' or 'total' sort, when
// figureOf(version) is a number larger than figureOf(original) (or the
// original's is a gap), that pair is not folded.
//
// Renderer law: vanilla ESM, pure, no DOM, no fetch, no Node.

// A tail marks a version only when the tail AS A WHOLE is a version marker
// (R3 review M6): "(Live)", "(Live at KEXP)", "- Live", "(Cosmo Remix)",
// "- Cosmo Remix", "(Remixed by Kay)", "(Acoustic)", "(Acoustic Version)",
// "(Radio Edit)", "(Extended Mix)", "(Rework)". "- Live and Let Die" is a
// title, not a marker; a deluxe, expanded or anniversary edition is its own
// release. Each pattern names the kicker it gives.
const MARKERS = Object.freeze([
  [/^live(?: (?:at|from|in|on) .+| version| session)?$/, 'Live'],
  [/^(?:.+ )?(?:remix|remixed|mix)$/, 'Remix'],
  [/^(?:remix|remixed) by .+$/, 'Remix'],
  [/^acoustic(?: version| session)?$/, 'Acoustic'],
  [/^(?:.+ )?(?:rework|reworked)$/, 'Rework'],
  [/^(?:remix|rework|reworked) by .+$/, 'Rework'],
  [/^(?:.+ )?edit$/, 'Edit'],
  [/^(?:.+ )?version$/, 'Version'],
]);
const NOT_A_VERSION = /\b(?:deluxe|expanded|anniversary|remaster(?:ed)?|edition|bonus)\b/;
// A possessive tail ("(Taylor's Version)") is a re-recording, its own release (R5 m7).
const POSSESSIVE = /\S['\u2019]s version$/;

function _norm(title) {
  return String(title == null ? '' : title).replace(/\s+/g, ' ').trim().toLowerCase();
}

// The tail of a title that may name a version: one trailing (…) or […] group,
// or a " - …" tail. Returns { stem, tail } or null.
function _split(title) {
  const t = String(title == null ? '' : title).replace(/\s+/g, ' ').trim();
  if (!t) return null;
  let m = /^(.*\S)\s*[([]([^()[\]]*)[)\]]$/.exec(t);
  if (m) return { stem: m[1], tail: m[2] };
  m = /^(.*\S)\s+[-–]\s+(.+)$/.exec(t);
  if (m) return { stem: m[1], tail: m[2] };
  return null;
}

// The kicker a whole tail names, or null when the tail is not a marker.
function _marker(tail) {
  const t = String(tail || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t || NOT_A_VERSION.test(t) || POSSESSIVE.test(t)) return null;
  for (const [re, kind] of MARKERS) if (re.test(t)) return kind;
  return null;
}

/**
 * versionStem(title) -> string | null: the original's normalized title a
 * version names ('Home (Live at KEXP)' -> 'home'), or null when the title has
 * no version tail.
 */
export function versionStem(title) {
  const s = _split(title);
  if (!s || !_marker(s.tail)) return null;
  const stem = _norm(s.stem);
  return stem || null;
}

/**
 * versionKind(title) -> 'Live' | 'Remix' | 'Acoustic' | 'Rework' | 'Edit' |
 * 'Version' | null: the kicker for a version, from the word that matched.
 */
export function versionKind(title) {
  const s = _split(title);
  return s ? _marker(s.tail) : null;
}

// A version folds only under a release of the same type (a live single is
// not a version of an album); a missing type on either side does not block.
function _sameType(a, b) {
  const ta = String((a && a.releaseType) || '').trim().toLowerCase();
  const tb = String((b && b.releaseType) || '').trim().toLowerCase();
  return !ta || !tb || ta === tb;
}

function _topLevel(r) {
  return !!r && !r.isGroup && (r.groupId == null || r.groupId === '');
}

/**
 * foldVersions(releases, { sort, figureOf }) -> Array<{ release, versions }>
 * In the input order (the caller sorts first). `versions` keeps the input
 * order too. `figureOf(release)` is the figure the active sort ranks by under
 * the active service filter (null for a gap); it is read only for ruling 7.
 * Every input release appears exactly once, as an entry or as a version.
 */
export function foldVersions(releases, { sort = null, figureOf = null } = {}) {
  const list = Array.isArray(releases) ? releases.filter(Boolean) : [];
  const byTitle = new Map();
  for (const r of list) {
    if (!_topLevel(r)) continue;
    const k = _norm(r.title);
    if (!k) continue;
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(r);
  }
  const fig = (r) => {
    if (typeof figureOf !== 'function') return null;
    const v = figureOf(r);
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const ranked = sort === 'week' || sort === 'total';
  // Pass 1: each version's one candidate original.
  const parentOf = new Map();
  for (const r of list) {
    if (!_topLevel(r)) continue;
    const stem = versionStem(r.title);
    if (!stem) continue;
    const cands = (byTitle.get(stem) || []).filter((o) => o !== r);
    if (cands.length !== 1 || !_sameType(r, cands[0])) continue;
    parentOf.set(r, cands[0]);
  }
  // Pass 2: no chains (an original that is itself folded keeps its versions
  // top-level), and ruling 7 (a version that outgains its original stays).
  const folded = new Map();
  for (const [v, o] of parentOf) {
    if (parentOf.has(o)) continue;
    if (ranked) {
      const fv = fig(v);
      const fo = fig(o);
      if (fv != null && (fo == null || fv > fo)) continue;
    }
    folded.set(v, o);
  }
  const out = [];
  const entryOf = new Map();
  for (const r of list) {
    if (folded.has(r)) continue;
    const entry = { release: r, versions: [] };
    entryOf.set(r, entry);
    out.push(entry);
  }
  for (const r of list) {
    const o = folded.get(r);
    if (o && entryOf.has(o)) entryOf.get(o).versions.push(r);
  }
  return out;
}

/** foldedCount(entries) -> the number of releases listed under an original. */
export function foldedCount(entries) {
  return (Array.isArray(entries) ? entries : []).reduce((n, x) => n + (x && Array.isArray(x.versions) ? x.versions.length : 0), 0);
}

// Which originals have their versions open: per session, on this screen only
// (the same shape as the catalog rail's open flag in catalog/view.js; it is
// not shared state, so no other screen reads it and nothing is stored).
const _open = new Set();
export function versionsOpen(id) { return id != null && _open.has(String(id)); }
export function toggleVersionsOpen(id) {
  if (id == null || id === '') return false;
  const k = String(id);
  if (_open.has(k)) _open.delete(k); else _open.add(k);
  return _open.has(k);
}
export function clearVersionsOpen() { _open.clear(); }
