// adapters/files/library-adapter.js — the Files library view model (1.7 U8).
//
// Pure shaping, no DOM, no fetch except the thin `files*` loaders at the end
// (window.api.v2.files / history, each resolving, never throwing). The view
// only renders what this returns. House honesty rules (UI-17-BUILD-PLAN §2 U8,
// mocks/17 README "Files library"):
//   · sizes: a file's size, or the sum of a listed set, is an exact byte count
//     shown as a label with NO ≈ ("4.8 MB"); only the whole-library storage
//     estimate gets ≈. 0 bytes is never shown; a missing size is "—".
//   · days left come from the read model's purgeAt and today, never stored.
//   · a count the read could not produce is null (drawn as nothing), never 0.
//   · search counts only what it lists (name + text rows); deleted is its own
//     line; tags are the same files, said so.
//   · scope follows the artist switcher (that artist + org files) or widens to
//     All artists; the kicker names which.
// Names, tags, snippets are returned RAW; the view escapes at the render site.

export const TYPE_LABELS = Object.freeze({
  cover: 'Cover', photo: 'Photo', flyer: 'Flyer', logo: 'Logo', one_sheet: 'One-sheet', press: 'Press',
  bio: 'Bio', rider: 'Rider', doc: 'Document', email: 'Email', ics: 'Calendar', spreadsheet: 'Spreadsheet', other: 'Other',
});
/** The type picker: the four image types first, the rest behind ▾. */
export const TYPE_PICK_FIRST = Object.freeze(['cover', 'photo', 'flyer', 'logo']);
export const TYPE_PICK_REST = Object.freeze(['one_sheet', 'press', 'bio', 'rider', 'doc', 'email', 'ics', 'spreadsheet', 'other']);
/** A document leads with the document types; the image types sit behind ▾. */
export const TYPE_PICK_FIRST_DOC = Object.freeze(['one_sheet', 'press', 'bio', 'rider']);
export const TYPE_PICK_REST_DOC = Object.freeze(['cover', 'photo', 'flyer', 'logo', 'doc', 'email', 'ics', 'spreadsheet', 'other']);

/** Kind chips (one at a time). Each maps to files:list args. */
export const CHIPS = Object.freeze([
  { id: 'images', label: 'Covers & photos', short: 'Images', args: { family: 'image' } },
  { id: 'flyer', label: 'Flyers', args: { view: 'type', type: 'flyer' } },
  { id: 'logo', label: 'Logos', args: { view: 'type', type: 'logo' } },
  { id: 'documents', label: 'Documents', short: 'Docs', args: { family: 'document' } },
  { id: 'bio', label: 'Bios', args: { view: 'type', type: 'bio' } },
  { id: 'imports', label: 'Imports', args: { family: 'import' } },
]);

/** Rail views (id → files:list view). browse-* group the whole list client-side. */
export const RAIL_VIEWS = Object.freeze({
  all: { label: 'All files', icon: 'grid', view: 'all' },
  recent: { label: 'Recent', icon: 'clock', view: 'recent' },
  attention: { label: 'Needs attention', icon: 'alert-triangle', view: 'needs_attention' },
  deleted: { label: 'Recently deleted', icon: 'trash', view: 'recently_deleted' },
  'by-release': { label: 'Release', icon: 'disc', view: 'all', group: 'release' },
  'by-type': { label: 'Type', icon: 'list', view: 'all', group: 'type' },
  'by-date': { label: 'Date', icon: 'calendar', view: 'all', group: 'date' },
});

const DAY_MS = 86400e3;
const PURGE_DAYS = 30;
const SOON_DAYS = 3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const _num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const _str = (v) => (typeof v === 'string' ? v : '');

/** "4.8 MB" | "212 KB" | "—" (missing) | "" (0 bytes: never shown). Decimal units, as Finder. */
export function fmtBytes(n) {
  const b = _num(n);
  if (b == null || b < 0) return '—';
  if (b === 0) return '';
  if (b < 1000) return `${Math.round(b)} B`;
  if (b < 1e6) return `${Math.round(b / 1e3)} KB`;
  if (b < 1e9) return `${(b / 1e6) < 100 ? (b / 1e6).toFixed(1) : Math.round(b / 1e6)} MB`;
  return `${(b / 1e9) < 100 ? (b / 1e9).toFixed(1) : Math.round(b / 1e9)} GB`;
}

/** The storage estimate is the one ≈ ("≈1.2 GB"); null when unknown. */
export function fmtEstimate(n) {
  const s = fmtBytes(n);
  return s && s !== '—' ? `≈${s}` : null;
}

export function fmtCountWord(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Sep 29" from an ISO time or a YYYY-MM-DD day (local calendar). '' when unreadable. */
export function dayLabel(v) {
  const s = _str(v);
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** Days left from purgeAt and now (clamped 0..30). null without a purgeAt. */
export function daysLeftOf(purgeAt, nowMs = Date.now()) {
  const t = Date.parse(_str(purgeAt));
  if (!Number.isFinite(t)) return null;
  return Math.min(PURGE_DAYS, Math.max(0, Math.ceil((t - nowMs) / DAY_MS)));
}

const EXT_KIND = Object.freeze({
  pdf: 'pdf', jpg: 'jpg', jpeg: 'jpg', png: 'png', heic: 'heic', heif: 'heic', gif: 'png', webp: 'png', tif: 'png', tiff: 'png',
  doc: 'docx', docx: 'docx', pages: 'docx', rtf: 'docx', txt: 'txt', md: 'txt', eml: 'eml', msg: 'eml',
  csv: 'csv', tsv: 'csv', xls: 'xlsx', xlsx: 'xlsx', numbers: 'xlsx', ics: 'ics', key: 'key', ppt: 'key', pptx: 'key', svg: 'png',
});
const MIME_EXT = Object.freeze({
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'text/csv': 'csv',
  'message/rfc822': 'eml', 'text/calendar': 'ics', 'text/plain': 'txt',
});

/** The `.ft` badge: { label 'PDF', kind 'pdf' } from the name's extension, else the mime. */
export function badgeOf(name, mime) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(_str(name));
  let ext = m ? m[1].toLowerCase() : '';
  if (!ext || !EXT_KIND[ext]) ext = MIME_EXT[_str(mime)] || ext;
  const kind = EXT_KIND[ext] || 'other';
  const label = (ext || 'file').slice(0, 4).toUpperCase();
  return { label, kind };
}

export function typeLabel(type) {
  return TYPE_LABELS[type] || (type == null ? 'No type' : 'Other');
}

/** Who a file belongs to: { kind: 'artist'|'org'|'none'|'removed', name }. */
export function ownerOf(item, orgName = '') {
  const it = item || {};
  if (it.ownerScope === 'org' && it.accountId == null) return { kind: 'org', name: orgName || 'Shared' };
  if (it.accountId == null) return { kind: 'none', name: 'No artist' };
  const reasons = Array.isArray(it.needsAttention) ? it.needsAttention : [];
  if (reasons.includes('artist-missing')) return { kind: 'removed', name: 'Artist not on this Mac' };
  return { kind: reasons.includes('artist-removed') ? 'removed' : 'artist', name: _str(it.accountName) || 'Artist' };
}

/** Where a file is used: [{ kind: 'release'|'event', id, label }] (the inspector's Used on). */
export function usedOn(item) {
  const it = item || {};
  const out = [];
  if (it.releaseId && it.releaseTitle) out.push({ kind: 'release', id: it.releaseId, label: it.releaseTitle, meta: 'Release' });
  if (it.eventId && it.eventTitle) out.push({ kind: 'event', id: it.eventId, label: it.eventTitle, meta: dayLabel(it.eventDay) });
  return out;
}

/** "Late Night Requests" | "Halloween pianos · Oct 31" | the owner's name. */
export function belongsTo(item, orgName = '') {
  const it = item || {};
  if (it.eventTitle) return [it.eventTitle, dayLabel(it.eventDay)].filter(Boolean).join(' · ');
  if (it.releaseTitle) return it.releaseTitle;
  return ownerOf(it, orgName).name;
}

/** Files:list scope args from the switcher: an artist + org files, or the whole library. */
export function scopeArgs(scope, activeArtistId) {
  if (scope === 'all' || !activeArtistId) return {};
  return { accountId: String(activeArtistId), includeOrg: true };
}

const _noArtist = (it) => !!it && Array.isArray(it.needsAttention) && it.needsAttention.includes('no-artist');

/**
 * A file with no artist belongs to no scope, so an artist-scoped read never
 * returns it, yet it is exactly what the artist's page must offer to file
 * (mock: "3 files need attention" under Elias Thorne, with a Elias · Delia · All
 * picker). widenAttention adds the library's no-artist files to an
 * artist-scoped answer: the facet counts from the unscoped facets'
 * needsAttentionByReason['no-artist'], the items from an unscoped
 * needs_attention list filtered to no-artist. Never double counts: a scoped
 * read holds only files with this artist or the org, never a no-artist one.
 * Pure; with no unscoped answers (All artists scope) it returns its inputs.
 */
export function widenAttention({ facets = null, allFacets = null, list = null, allList = null } = {}) {
  let f = facets;
  if (f && f.ok !== false && allFacets && allFacets.ok !== false) {
    const extra = Number(allFacets.needsAttentionByReason && allFacets.needsAttentionByReason['no-artist']) || 0;
    if (extra > 0) {
      const byReason = { ...(f.needsAttentionByReason || {}) };
      byReason['no-artist'] = (Number(byReason['no-artist']) || 0) + extra;
      f = { ...f, needsAttention: (Number(f.needsAttention) || 0) + extra, needsAttentionByReason: byReason };
    }
  }
  let l = list;
  if (l && l.ok !== false && allList && allList.ok !== false && Array.isArray(allList.items)) {
    const have = new Set((l.items || []).map((it) => it && it.id));
    const add = allList.items.filter((it) => _noArtist(it) && !have.has(it.id));
    if (add.length) {
      const items = [...add, ...(l.items || [])];
      l = { ...l, items, total: (Number(l.total) || 0) + add.length };
    }
  }
  return { facets: f, list: l };
}

/** "113 files · Elias Thorne and shared" | "214 files · All artists" | "Nothing here yet". */
export function kicker({ total, scope, artistName, view, query }) {
  const who = scope === 'all' || !artistName ? 'All artists' : `${artistName} and shared`;
  if (query) return `Search · ${who}`;
  if (view === 'deleted') return 'Files';
  const n = _num(total);
  if (n == null) return who;
  if (n === 0) return 'Nothing here yet';
  return `${fmtCountWord(n, 'file', 'files')} · ${who}`;
}

// ── tiles, rows ─────────────────────────────────────────────────────────────

/** One file for any surface. thumbs: { [id]: dataUrl | null }. */
export function fileVM(item, { thumbs = {}, orgName = '', selectedId = null, nowMs = Date.now() } = {}) {
  const it = item || {};
  const name = _str(it.displayName) || 'Untitled';
  const isImage = it.family === 'image' || /^image\//.test(_str(it.mime));
  const thumb = isImage && typeof thumbs[it.id] === 'string' && /^data:image\//.test(thumbs[it.id]) ? thumbs[it.id] : null;
  const w = _num(it.width);
  const h = _num(it.height);
  const daysLeft = it.deletedAt ? daysLeftOf(it.purgeAt, nowMs) : null;
  return {
    id: String(it.id || ''),
    name,
    type: it.type ?? null,
    typeLabel: typeLabel(it.type),
    owner: ownerOf(it, orgName),
    belongsTo: belongsTo(it, orgName),
    isImage,
    thumb,
    badge: badgeOf(name, it.mime),
    size: fmtBytes(it.sizeBytes),
    added: dayLabel(it.createdAt),
    addedBy: _str(it.addedBy),
    tags: (Array.isArray(it.tags) ? it.tags : []).map((t) => _str(t && t.name)).filter(Boolean),
    // Only when the read carries them; an unknown list is left out, never drawn as none.
    collections: (Array.isArray(it.collections) ? it.collections : []).map((c) => _str(c && (c.name ?? c))).filter(Boolean),
    dims: w && h ? `${w.toLocaleString('en-US')} × ${h.toLocaleString('en-US')}` : '',
    // A square image under 600 px is not cover size (the empty library states the same rule).
    small: !!(w && h && w === h && w < 600),
    selected: selectedId != null && String(selectedId) === String(it.id),
    usedOn: usedOn(it),
    wasOn: it.wasOn && it.wasOn.label ? { label: it.wasOn.label, day: dayLabel(it.wasOn.day) } : null,
    deleted: dayLabel(it.deletedAt),
    deletedBy: _str(it.deletedBy),
    daysLeft,
    soon: daysLeft != null && daysLeft <= SOON_DAYS,
    purgeLabel: it.purgeAt ? `Removed after ${dayLabel(it.purgeAt)}` : '',
    reasons: Array.isArray(it.needsAttention) ? it.needsAttention.slice() : [],
    suggestion: it.suggestion && it.suggestion.accountId ? { accountId: String(it.suggestion.accountId), name: _str(it.suggestion.accountName), source: it.suggestion.source } : null,
    pages: _num(it.pages),
    hasText: !!it.hasText,
  };
}

// ── needs attention: grouped by reason, each with its own fix ───────────────

const REASON_ORDER = ['no-artist', 'no-type', 'artist-removed', 'artist-missing', 'missing-copy', 'release-missing', 'event-missing', 'low-confidence'];
const REASON_META = Object.freeze({
  'no-artist': { label: 'No artist', icon: 'user', fix: 'owner' },
  'no-type': { label: 'No type', icon: 'list', fix: 'type' },
  'artist-removed': { label: 'Artist removed', icon: 'user', fix: 'move' },
  'artist-missing': { label: 'Artist not on this Mac', icon: 'user', fix: 'move' },
  'missing-copy': { label: 'Stored copy missing', icon: 'alert-triangle', fix: 'explain' },
  'release-missing': { label: 'Release gone', icon: 'disc', fix: 'explain' },
  'event-missing': { label: 'Show gone', icon: 'calendar', fix: 'explain' },
  'low-confidence': { label: 'Check the guess', icon: 'eye', fix: 'type' },
});
export const REASON_WHY = Object.freeze({
  'missing-copy': 'The stored copy of this file is missing on this Mac. Nothing was deleted; add the file again to put it back.',
  'release-missing': 'The release it was on is no longer here. The file stays; attach it somewhere else.',
  'event-missing': 'The show it was on is no longer here. The file stays; attach it somewhere else.',
});

/**
 * attentionVM(items, { artists, orgName, thumbs, total, byReason })
 *   → { count, shown, groups[{ reason, label, icon, fix, count, items[], hidden }] }
 * A file sits in the group of EACH of its reasons (each group is one fix), so a
 * group's count is "files with this problem": facets.needsAttentionByReason
 * when the read has it (the strip lists only a few), else the listed ones.
 * hidden = files in that group the page did not list. Each item: the picker
 * buttons for its fix. A suggestion is marked, never picked.
 */
export function attentionVM(items, { artists = [], orgName = '', thumbs = {}, total = null, byReason = null } = {}) {
  const list = Array.isArray(items) ? items : [];
  const groups = new Map();
  const ids = new Set();
  for (const raw of list) {
    const f = fileVM(raw, { thumbs, orgName });
    const reasons = REASON_ORDER.filter((r) => f.reasons.includes(r));
    if (reasons.length) ids.add(f.id);
    for (const reason of reasons) {
      const meta = REASON_META[reason];
      if (!groups.has(reason)) groups.set(reason, { reason, ...meta, count: 0, items: [] });
      const g = groups.get(reason);
      g.count += 1;
      g.items.push(_attnItem(f, reason, meta, { artists, orgName }));
    }
  }
  const ordered = REASON_ORDER.filter((r) => groups.has(r)).map((r) => groups.get(r));
  for (const g of ordered) {
    const n = byReason && _num(byReason[g.reason]);
    if (n != null && n >= g.items.length) g.count = n;
    g.hidden = g.count - g.items.length;
  }
  const shown = ids.size;
  return { count: _num(total) != null ? total : shown, shown, groups: ordered };
}

function _attnItem(f, reason, meta, { artists, orgName }) {
  const sugg = f.suggestion;
  let picks = [];
  let more = [];
  if (meta.fix === 'owner' || meta.fix === 'move') {
    picks = artists.map((a) => ({ value: String(a.id), label: _firstName(a.name), full: _str(a.name), kind: 'artist', suggested: !!(sugg && sugg.accountId === String(a.id)) }));
    if (meta.fix === 'owner') picks.push({ value: 'org', label: 'All', full: orgName || 'Everyone', kind: 'org', suggested: false });
  } else if (meta.fix === 'type') {
    const guess = _nameTypeGuess(f.name, f.isImage);
    const first = f.isImage ? TYPE_PICK_FIRST : TYPE_PICK_FIRST_DOC;
    picks = first.map((t) => ({ value: t, label: TYPE_LABELS[t], kind: 'type', suggested: guess === t }));
    more = (f.isImage ? TYPE_PICK_REST : TYPE_PICK_REST_DOC).map((t) => ({ value: t, label: TYPE_LABELS[t] }));
  }
  const suggLine = sugg && meta.fix === 'owner'
    ? (sugg.source === 'text' ? `its text names ${sugg.name}` : `its name matches ${sugg.name}`)
    : (meta.fix === 'type' && picks.some((p) => p.suggested) ? `its name says “${TYPE_LABELS[picks.find((p) => p.suggested).value].toLowerCase()}”` : '');
  return { ...f, fix: meta.fix, reason, picks, more, suggLine, why: REASON_WHY[reason] || '',
    sub: [f.addedBy ? `From ${f.addedBy}` : '', f.added].filter(Boolean).join(' · ') };
}

function _firstName(name) {
  const s = _str(name).trim();
  return s.split(/\s+/)[0] || s;
}

// The file NAME alone, the way intake's guess reads it ("flyer_final_v3.png" → flyer).
// Drawn as a hint on the picker only; never picked for the owner. A document
// is only guessed among the document types (a PDF is never "a cover").
function _nameTypeGuess(name, isImage = true) {
  const n = _str(name).toLowerCase();
  if (!isImage) {
    if (/rider/.test(n)) return 'rider';
    if (/one[\s_-]?sheet/.test(n)) return 'one_sheet';
    if (/\bbio|biography/.test(n)) return 'bio';
    if (/press|epk/.test(n)) return 'press';
    return null;
  }
  if (/flyer|poster/.test(n)) return 'flyer';
  if (/logo/.test(n)) return 'logo';
  if (/cover|artwork/.test(n)) return 'cover';
  if (/photo|headshot|portrait/.test(n)) return 'photo';
  return null;
}

// ── rail ────────────────────────────────────────────────────────────────────

/** railVM(facets, { view, query, collections, tags, storage }). Counts are null when unknown or when the library is empty. */
export function railVM(facets, { view = 'all', query = '', collections = null, tags = null, storage = null } = {}) {
  const fx = facets && facets.ok ? facets : null;
  const empty = !!fx && fx.total === 0 && !fx.recentlyDeleted;
  const n = (v) => (fx && !empty && _num(v) != null ? v : null);
  const active = query ? null : view;
  const views = ['all', 'recent', 'attention', 'deleted'].map((id) => ({
    id, ...RAIL_VIEWS[id], on: active === id,
    count: id === 'all' ? n(fx && fx.total) : id === 'attention' ? (fx && fx.needsAttention > 0 ? n(fx.needsAttention) : null) : id === 'deleted' ? n(fx && fx.recentlyDeleted) : null,
    warn: id === 'attention' && !!fx && fx.needsAttention > 0,
  }));
  const browse = ['by-release', 'by-type', 'by-date'].map((id) => ({ id, ...RAIL_VIEWS[id], on: active === id, count: null }));
  const cols = collections && collections.ok && Array.isArray(collections.collections) ? collections.collections : null;
  const flat = [];
  for (const c of cols || []) {
    flat.push({ id: c.id, name: _str(c.name), count: _num(c.itemCount), sub: false, on: active === `col:${c.id}` });
    for (const k of Array.isArray(c.children) ? c.children : []) flat.push({ id: k.id, name: _str(k.name), count: _num(k.itemCount), sub: true, on: active === `col:${k.id}` });
  }
  const tagList = tags && tags.ok && Array.isArray(tags.tags) ? tags.tags.filter((t) => t && t.count > 0).map((t) => ({ id: t.id, name: _str(t.name), count: t.count })) : [];
  const st = storage && storage.ok !== false ? storage : null;
  const bytes = st ? (_num(st.blobBytes) || 0) + (_num(st.thumbBytes) || 0) : null;
  const items = st ? _num(st.items) : null;
  return {
    views, browse, collections: flat, collectionsKnown: !!cols, tags: tagList,
    store: items != null && items > 0 ? { files: items, estimate: fmtEstimate(bytes) } : null,
  };
}

// ── documents table + grouping ──────────────────────────────────────────────

/** importsBySha(history) → Map(sha → { platformKey, undone, undoneAt }) for the "Imported to …" cell. */
export function importsBySha(history) {
  const out = new Map();
  const list = history && Array.isArray(history.imports) ? history.imports : [];
  for (const b of list) if (b && b.fileSha && !out.has(b.fileSha)) out.set(b.fileSha, { platformKey: b.platformKey || null, undone: !!b.undone, undoneAt: dayLabel(b.undoneAt) });
  return out;
}

const PLATFORM_NAMES = Object.freeze({ tiktok: 'TikTok', instagram: 'Instagram', youtube: 'YouTube', spotify: 'Spotify', apple: 'Apple Music', apple_music: 'Apple Music', facebook: 'Facebook', twitter: 'X', x: 'X', soundcloud: 'SoundCloud', twitch: 'Twitch' });
export function platformName(key) {
  const k = _str(key).toLowerCase().replace(/_\d+$/, '');
  return PLATFORM_NAMES[k] || (k ? k[0].toUpperCase() + k.slice(1) : '');
}

/** One documents-table row: adds the import cell when the file is a history import. */
export function docRowVM(item, { thumbs, orgName, selectedId, imports } = {}) {
  const f = fileVM(item, { thumbs, orgName, selectedId });
  const imp = imports instanceof Map && item && item.sha256 ? imports.get(item.sha256) : null;
  if (imp && imp.platformKey) {
    f.importTo = { platformKey: imp.platformKey, label: imp.undone ? `Undone ${imp.undoneAt}`.trim() : `Imported to ${platformName(imp.platformKey)}`, undone: imp.undone };
  }
  return f;
}

/** Group a list for the Browse-by views: [{ key, label, items[] }] in a stable order. */
export function groupFiles(items, by) {
  const list = Array.isArray(items) ? items : [];
  const groups = new Map();
  for (const it of list) {
    let key;
    let label;
    if (by === 'release') { key = it.releaseId || ''; label = it.releaseTitle || 'Not on a release'; }
    else if (by === 'type') { key = it.type || ''; label = it.type ? typeLabel(it.type) : 'No type'; }
    else { key = _str(it.createdAt).slice(0, 7); const [y, m] = key.split('-'); label = y && m ? `${MONTHS[Number(m) - 1]} ${y}` : 'Unknown date'; }
    if (!groups.has(key)) groups.set(key, { key, label, items: [] });
    groups.get(key).items.push(it);
  }
  const out = [...groups.values()];
  // The "none" group last.
  out.sort((a, b) => (a.key === '' ? 1 : 0) - (b.key === '' ? 1 : 0));
  return out;
}

// ── search ──────────────────────────────────────────────────────────────────

/**
 * Split text into [{ text, hit }] from main's ranges ([[start, end]] or
 * [{ start, end }]). Overlapping / out-of-range ranges are clipped. The view
 * escapes every piece; nothing here builds HTML.
 */
export function splitRanges(text, ranges) {
  const s = _str(text);
  const rs = (Array.isArray(ranges) ? ranges : [])
    .map((r) => (Array.isArray(r) ? { start: r[0], end: r[1] } : r))
    .filter((r) => r && Number.isInteger(r.start) && Number.isInteger(r.end) && r.end > r.start)
    .map((r) => ({ start: Math.max(0, r.start), end: Math.min(s.length, r.end) }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const out = [];
  let at = 0;
  for (const r of rs) {
    if (r.start < at) { if (r.end <= at) continue; r.start = at; }
    if (r.start > at) out.push({ text: s.slice(at, r.start), hit: false });
    out.push({ text: s.slice(r.start, r.end), hit: true });
    at = r.end;
  }
  if (at < s.length) out.push({ text: s.slice(at), hit: false });
  return out.length ? out : [{ text: s, hit: false }];
}

/** Name ranges: a plain case-insensitive find of the query in the name (no HTML is built from either). */
export function nameRanges(name, q) {
  const n = _str(name).toLowerCase();
  const k = _str(q).trim().toLowerCase();
  if (!k) return [];
  const out = [];
  let i = n.indexOf(k);
  while (i >= 0 && out.length < 8) { out.push([i, i + k.length]); i = n.indexOf(k, i + k.length); }
  return out;
}

const _matched = (i) => (Array.isArray(i && i.matched) && i.matched.length ? i.matched : ['name']);

/**
 * searchVM(res, opts) → { ok, total, name[], tagged[], other[], text[], tags[], tagNote, deletedCount }.
 * The read model's name list holds every file whose name, tag, artist or
 * release matched (each says which in matched[]); each lands in ONE labelled
 * group: In the name (the name matched), Tagged (a tag, not the name), Artist
 * or release (only those). total = what is listed. A file in two lists shows once.
 * tagNote says how the tag matches relate to the name matches, computed.
 */
export function searchVM(res, { q = '', thumbs, orgName, selectedId } = {}) {
  const r = res && res.ok ? res : null;
  if (!r) return { ok: false, total: null, name: [], tagged: [], other: [], text: [], tags: [], tagNote: '', deletedCount: 0, error: res && res.error ? String(res.error) : '' };
  const all = Array.isArray(r.name) ? r.name : Array.isArray(r.items) ? r.items : [];
  const seen = new Set(all.map((i) => i.id));
  const vm = (i) => ({ ...fileVM(i, { thumbs, orgName, selectedId }), parts: splitRanges(i.displayName, nameRanges(i.displayName, q)), matched: _matched(i) });
  const name = all.filter((i) => _matched(i).includes('name')).map(vm);
  const tagged = all.filter((i) => !_matched(i).includes('name') && _matched(i).includes('tag')).map(vm);
  const other = all.filter((i) => !_matched(i).includes('name') && !_matched(i).includes('tag')).map((i) => {
    const f = vm(i);
    const via = _matched(i).includes('release') && i.releaseTitle ? _str(i.releaseTitle) : _str(i.accountName);
    return { ...f, via, viaParts: splitRanges(via, nameRanges(via, q)) };
  });
  const text = (Array.isArray(r.text) ? r.text : []).filter((i) => !seen.has(i.id)).map((i) => ({
    ...fileVM(i, { thumbs, orgName, selectedId }),
    snippet: splitRanges(i.snippet, i.ranges),
    firstPage: /pdf/.test(_str(i.mime)),
  }));
  const tags = (Array.isArray(r.tags) ? r.tags : []).map((t) => ({ id: t.id, name: _str(t.name), count: _num(t.count), parts: splitRanges(t.name, nameRanges(t.name, q)) }));
  return { ok: true, total: name.length + tagged.length + other.length + text.length, name, tagged, other, text, tags,
    tagNote: tags.length ? _tagNote(all) : '', deletedCount: _num(r.deletedCount) || 0 };
}

function _tagNote(all) {
  const byTag = all.filter((i) => _matched(i).includes('tag')).map((i) => i.id);
  if (!byTag.length) return '';
  const byName = new Set(all.filter((i) => _matched(i).includes('name')).map((i) => i.id));
  const only = byTag.filter((id) => !byName.has(id)).length;
  if (!only) return byTag.length === byName.size ? 'The same files as In the name' : 'Already listed in In the name';
  return `${fmtCountWord(only, 'file', 'files')} only by tag, under Tagged`;
}

// ── recently deleted ────────────────────────────────────────────────────────

/** deletedVM(list, opts) → { count, size (exact label, no ≈), rows[] soonest gone first }. */
export function deletedVM(list, { thumbs, orgName, selectedId, nowMs = Date.now() } = {}) {
  const r = list && list.ok ? list : null;
  if (!r) return { ok: false, count: null, size: '', rows: [] };
  const rows = (r.items || []).map((i) => fileVM(i, { thumbs, orgName, selectedId, nowMs }));
  rows.sort((a, b) => (a.daysLeft ?? 99) - (b.daysLeft ?? 99));
  return { ok: true, count: _num(r.total) ?? rows.length, size: fmtBytes(r.sizeBytesSum), rows };
}

// ── loaders (resolve, never throw) ──────────────────────────────────────────

function _api() {
  const v2 = typeof window !== 'undefined' && window.api && window.api.v2 ? window.api.v2 : null;
  return v2 && v2.files ? v2 : null;
}
async function _call(fn, ...args) {
  try {
    const r = await fn(...args);
    return r && typeof r === 'object' ? r : { ok: false, error: 'No answer.' };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : 'That didn’t work.' };
  }
}

export function filesApi() { return _api(); }

export async function callFiles(method, payload) {
  const api = _api();
  if (!api || typeof api.files[method] !== 'function') return { ok: false, code: 'E_NO_API', error: 'Files are not available here.' };
  return _call(api.files[method], payload);
}

export async function callHistoryList(payload) {
  const api = _api();
  if (!api || !api.history || typeof api.history.list !== 'function') return { imports: [] };
  try { const r = await api.history.list(payload || {}); return r && typeof r === 'object' ? r : { imports: [] }; } catch (_) { return { imports: [] }; }
}

// ── the whole page ──────────────────────────────────────────────────────────

/**
 * filesPageVM(data, ui) → everything view.js draws.
 *   data = state.filesData: { loading, error, facets, storage, collections, tags, history,
 *          attention, images, docs, list, search, similar }
 *   ui   = { scope, view, query, chip, zoom, selectedId, artists, activeArtistId, orgName, thumbs, nowMs }
 */
export function filesPageVM(data, ui = {}) {
  const d = data || {};
  const thumbs = ui.thumbs || {};
  const orgName = ui.orgName || '';
  const selectedId = ui.selectedId || null;
  const artists = (Array.isArray(ui.artists) ? ui.artists : []).filter((a) => a && a.id != null && a.name);
  const artist = artists.find((a) => String(a.id) === String(ui.activeArtistId || ''));
  const artistName = artist ? String(artist.name) : '';
  const scope = ui.scope === 'all' || !artistName ? 'all' : 'artist';
  const query = _str(ui.query).trim();
  const view = ui.view || 'all';
  const fx = d.facets && d.facets.ok ? d.facets : null;
  const imports = importsBySha(d.history);
  const opt = { thumbs, orgName, selectedId, nowMs: ui.nowMs };
  const vm = {
    loading: !!d.loading && !fx,
    error: d.error || '',
    scope, artistName, query, view, chip: ui.chip || null, zoom: [0, 1, 2].includes(ui.zoom) ? ui.zoom : 1,
    title: view === 'deleted' && !query ? 'Recently deleted' : 'Files',
    kicker: kicker({ total: fx ? fx.total : null, scope, artistName, view, query }),
    rail: railVM(d.facets, { view, query, collections: d.collections, tags: d.tags, storage: d.storage }),
    chips: CHIPS.map((c) => ({ id: c.id, label: c.label, short: c.short || '', on: ui.chip === c.id })),
    empty: !!fx && fx.total === 0 && !fx.recentlyDeleted && !query,
    mode: query ? 'search' : view === 'deleted' ? 'deleted' : view === 'attention' ? 'attention' : RAIL_VIEWS[view] && RAIL_VIEWS[view].group ? 'browse' : ui.chip || /^(col|rel|evt):/.test(view) || view === 'recent' ? 'list' : 'library',
  };
  const listItems = d.list && d.list.ok ? d.list.items || [] : [];
  if (vm.mode === 'search') vm.search = searchVM(d.search, { q: query, thumbs, orgName, selectedId });
  if (vm.mode === 'deleted') vm.deleted = deletedVM(d.list, opt);
  if (vm.mode === 'attention') vm.attention = attentionVM(listItems, { artists, orgName, thumbs, total: fx ? fx.needsAttention : null, byReason: fx ? fx.needsAttentionByReason : null });
  if (vm.mode === 'library') {
    vm.attention = d.attention && d.attention.ok ? attentionVM(d.attention.items, { artists, orgName, thumbs, total: fx ? fx.needsAttention : null, byReason: fx ? fx.needsAttentionByReason : null }) : null;
    vm.images = (d.images && d.images.ok ? d.images.items : []).map((i) => fileVM(i, opt));
    vm.imageCount = fx ? fx.byFamily.image : null;
    vm.docs = (d.docs && d.docs.ok ? d.docs.items : []).map((i) => docRowVM(i, { ...opt, imports }));
    vm.docCount = fx ? (fx.byFamily.document || 0) + (fx.byFamily.import || 0) : null;
  }
  if (vm.mode === 'list') {
    const rows = listItems.map((i) => docRowVM(i, { ...opt, imports }));
    vm.list = { title: _listTitle(view, ui.chip, d), images: rows.filter((f) => f.isImage), docs: rows.filter((f) => !f.isImage), total: d.list && d.list.ok ? d.list.total : null };
  }
  if (vm.mode === 'browse') {
    vm.groups = groupFiles(listItems, RAIL_VIEWS[view].group).map((g) => ({ ...g, items: g.items.map((i) => docRowVM(i, { ...opt, imports })) }));
  }
  // The inspector's selection: what was clicked, else the first file on the
  // page, marked `auto` so the page draws it as selected wherever the
  // inspector shows it (23-files.css: .is-auto only on a wide page). A
  // selection the page does not show is never acted on.
  const pool = [...(vm.images || []), ...(vm.docs || []), ...(vm.list ? [...vm.list.images, ...vm.list.docs] : []),
    ...(vm.search ? [...vm.search.name, ...vm.search.tagged, ...vm.search.other, ...vm.search.text] : []), ...(vm.deleted ? vm.deleted.rows : []),
    ...(vm.groups ? vm.groups.flatMap((g) => g.items) : [])];
  vm.selected = pool.find((f) => f.selected) || null;
  if (!vm.selected && ['library', 'deleted', 'search'].includes(vm.mode) && pool[0]) {
    vm.selected = pool[0];
    vm.selected.auto = true;
  }
  // Search scope: Everywhere, or the collection the search started from.
  const colId = typeof ui.searchFrom === 'string' && ui.searchFrom.startsWith('col:') ? ui.searchFrom.slice(4) : '';
  if (vm.mode === 'search' && colId) {
    const all = d.collections && Array.isArray(d.collections.collections) ? d.collections.collections.flatMap((c) => [c, ...(c.children || [])]) : [];
    const hit = all.find((c) => String(c.id) === colId);
    if (hit) vm.searchScope = { id: colId, name: _str(hit.name), on: ui.searchIn === 'col' };
  }
  vm.similar = vm.mode === 'deleted' && d.similar && d.similar.item && vm.selected && d.similar.forId === vm.selected.id ? fileVM(d.similar.item, opt) : null;
  vm.hasInspector = vm.mode !== 'attention' && !vm.empty;
  return vm;
}

function _listTitle(view, chip, d) {
  if (chip) { const c = CHIPS.find((x) => x.id === chip); return c ? c.label : 'Files'; }
  if (view === 'recent') return 'Recent';
  if (view.startsWith('col:')) {
    const id = view.slice(4);
    const all = d.collections && Array.isArray(d.collections.collections) ? d.collections.collections.flatMap((c) => [c, ...(c.children || [])]) : [];
    const hit = all.find((c) => String(c.id) === id);
    return hit ? _str(hit.name) : 'Collection';
  }
  const first = d.list && d.list.ok && d.list.items && d.list.items[0];
  if (view.startsWith('rel:')) return first && first.releaseTitle ? first.releaseTitle : 'Release';
  if (view.startsWith('evt:')) return first && first.eventTitle ? first.eventTitle : 'Show';
  return 'Files';
}
