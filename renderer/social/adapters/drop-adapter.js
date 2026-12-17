// adapters/drop-adapter.js — the 1.7 drop overlay + drop sheet view models (U9).
//
// Pure: no DOM, no IPC. overlays/drop/** renders these; every count the sheet
// shows comes from ONE rows array (counts()), so the header figure "N to add"
// and the button "Add N" can never disagree, and a row with no artist starts
// unticked (it is not counted until someone ticks it).
//
// PUBLIC
//   kindOfMime(type)                 'images'|'pdf'|'documents'|'email'|'calendar'|'spreadsheets'
//                                    |'archive'|'audio'|'video'|null (null = unknown type)
//   dragVM(types, { reader, canImport, targetLabel })   the overlay while something is dragged
//   isSpreadsheetPath(p), baseName(p)
//   refusalCopy(code, reason)        { line, icon, tone, tip, fix }
//   buildRows({ expand, staged, spreadsheets, noPath, canImport, dropTarget, artists })
//   rowFromStage(result, { path, depth, parent, dropTarget, artists })
//   counts(rows)                     { toAdd, imports, already, notAdded, dropped, attachments, junk }
//   visibleRows(rows, filter)
//   choiceFor(row)                   the files:add choice
//   belongsValue(row) / decodeBelongs(value)
//   belongsOptions(row, labels)      the Belongs-to menu
//   belongsLabel(row, labels)        '<release or event> · <artist>' (F2: whose it is)
//   belongsArtist(row, labels)       the artist (or org) name the avatar draws
//   reasonChips(row, labels)         why the guess ("Dropped on Blue Skies", "From the file name")
//   importDoor({ inspect, csvPreview, canImport })   D18: 'reader' | 'platform' | 'history' | 'error'
//   KNOWN_EXPORT_FORMATS
//   noSpaceVM(res, addedCount)       the out-of-space banner

import { TYPE_LABELS, badgeOf, fmtBytes, dayLabel } from './files/library-adapter.js';

const _str = (v) => (typeof v === 'string' ? v : '');
const _num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const KIND_CHIPS = Object.freeze([
  { key: 'images', label: 'Images' },
  { key: 'pdf', label: 'PDF' },
  { key: 'documents', label: 'Documents' },
  { key: 'email', label: 'Email' },
  { key: 'calendar', label: 'Calendar' },
  { key: 'spreadsheets', label: 'Spreadsheets' },
]);

const SHEET_MIMES = new Set([
  'text/csv', 'text/tab-separated-values', 'application/csv', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.apple.numbers',
]);
const ARCHIVE_MIMES = new Set([
  'application/zip', 'application/x-zip-compressed', 'application/x-rar-compressed', 'application/vnd.rar',
  'application/x-7z-compressed', 'application/gzip', 'application/x-gzip', 'application/x-tar',
  'application/x-bzip2', 'application/x-xz', 'application/x-apple-diskimage',
]);
const DOC_MIMES = new Set([
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/rtf', 'text/rtf', 'text/plain', 'text/markdown', 'application/vnd.apple.pages',
  'application/vnd.apple.keynote', 'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

/** What a dragged item is, from its type alone (names and sizes are not known during dragover). */
export function kindOfMime(type) {
  const t = _str(type).toLowerCase().trim();
  if (!t) return null;
  if (t.startsWith('image/')) return 'images';
  if (t === 'application/pdf') return 'pdf';
  if (SHEET_MIMES.has(t)) return 'spreadsheets';
  if (t === 'message/rfc822') return 'email';
  if (t === 'text/calendar') return 'calendar';
  if (ARCHIVE_MIMES.has(t)) return 'archive';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('video/')) return 'video';
  if (DOC_MIMES.has(t)) return 'documents';
  return null;
}

const NOUN = Object.freeze({
  archive: ['An archive', 'archives', 'an archive'],
  audio: ['An audio file', 'audio files', 'an audio file'],
  video: ['A video', 'videos', 'a video'],
});

function _nounList(counts) {
  const parts = [];
  for (const k of ['archive', 'audio', 'video']) {
    const n = counts[k] || 0;
    if (!n) continue;
    const [first, many, rest] = NOUN[k];
    parts.push(n === 1 ? (parts.length ? rest : first) : `${n} ${many}`);
  }
  if (!parts.length) return '';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * The overlay while files are dragged over the window.
 * MI11: refusals are predicted only when EVERY dragged type is known; one
 * unknown type and the overlay predicts nothing until the drop.
 */
export function dragVM(types, { reader = false, canImport = null, targetLabel = '', historyReady = true } = {}) {
  const list = Array.isArray(types) ? types : [];
  const kinds = list.map(kindOfMime);
  const allKnown = list.length > 0 && kinds.every((k) => k != null);
  const lit = new Set(kinds.filter(Boolean));
  const chips = KIND_CHIPS.map((c) => ({ ...c, on: lit.has(c.key) }));
  const counts = { archive: 0, audio: 0, video: 0 };
  if (allKnown) for (const k of kinds) if (k in counts) counts[k] += 1;
  const refusedN = counts.archive + counts.audio + counts.video;
  const prediction = allKnown && refusedN ? `${_nounList(counts)} won’t be added` : '';
  const csvOnly = allKnown && kinds.every((k) => k === 'spreadsheets');
  if (targetLabel) {
    return { mode: 'target', title: `Add to ${targetLabel}`, chips: [], prediction: '', sub: '', tip: '' };
  }
  if (csvOnly && canImport === false) {
    return {
      mode: 'reader-csv', title: 'History is imported on the sending Mac', chips: [], prediction: '',
      sub: 'Imported history reaches this Mac with the next update',
      tip: 'History imports change the shared numbers, so they run on the Mac that sends updates. Files you drop here still stay on this Mac.',
    };
  }
  if (csvOnly) {
    return {
      mode: 'csv', title: 'Drop to import history', chips: chips.map((c) => ({ ...c, on: c.key === 'spreadsheets' })),
      prediction: '',
      // The preview promise holds only where a door can open it (U10's history
      // import registers itself; platform exports always open the Import overlay).
      sub: historyReady ? 'Opens a preview first · nothing changes until you press Import' : 'Platform exports open a preview first',
      tip: historyReady ? '' : 'Spotify, Apple Music and other platform exports open in Import. Other spreadsheets can’t be imported in this build yet.',
    };
  }
  return {
    mode: 'files', title: 'Drop to add to Fanmetrics', chips, prediction,
    predictionTip: prediction ? 'Size, passwords and contracts are checked after the drop.' : '',
    sub: reader ? 'Up to 50 MB each · files stay on this Mac' : 'Up to 50 MB each · stays on this Mac',
    tip: reader ? 'Files aren’t shared between Macs. Each Mac keeps its own files.' : '',
  };
}

export function baseName(p) {
  const parts = _str(p).split(/[\\/]/);
  return parts[parts.length - 1] || _str(p);
}

export function isSpreadsheetPath(p) {
  return /\.(csv|tsv|xlsx)$/i.test(_str(p));
}

/** The words a refused row shows (plan U9: rows map 1:1 to engine codes). */
export function refusalCopy(code, reason = '') {
  const r = _str(reason);
  switch (code) {
    case 'archive': return { line: 'Archive · open it, then drop the files', icon: 'x', tone: 'bad', tip: r };
    case 'not-downloaded': return { line: 'In iCloud, not downloaded', icon: 'download', tone: 'bad', tip: r || 'Download it in Finder first, then drop it again.' };
    case 'audio-video': return { line: 'Audio and video aren’t kept here', icon: 'x', tone: 'bad', tip: r };
    case 'too-big': return { line: 'Over 50 MB', icon: 'x', tone: 'bad', tip: 'Files over 50 MB can’t be added. Save a smaller copy, then drop that.' };
    case 'password': return { line: 'Password-protected', icon: 'key', tone: 'bad', tip: r || 'Remove the password, then drop it again.' };
    case 'encrypted': return { line: 'Encrypted', icon: 'key', tone: 'bad', tip: r };
    case 'changed': return { line: 'Changed while it was being added', icon: 'refresh', tone: 'bad', tip: r, fix: { action: 'drop-retry', label: 'Retry' } };
    // D10: soft wording while the name rule can misfire; never an absolute promise.
    case 'contract-suspected': return { line: 'Looks like a contract', icon: 'alert-triangle', tone: 'warn', tip: 'Contracts and legal agreements aren’t kept in Fanmetrics. If this isn’t one, add it anyway.', fix: { action: 'drop-add-anyway', label: 'Add anyway' } };
    case 'contract': return { line: 'Contracts aren’t kept here', icon: 'x', tone: 'bad', tip: r };
    case 'folder': return { line: 'Folder · open it and drop the files inside', icon: 'x', tone: 'bad', tip: r };
    case 'symlink': return { line: 'Alias · drop the original file', icon: 'x', tone: 'bad', tip: r };
    case 'empty': return { line: 'Empty file', icon: 'x', tone: 'bad', tip: '' };
    case 'unreadable': return { line: 'Can’t be read', icon: 'x', tone: 'bad', tip: r };
    case 'not-found': return { line: 'No longer there', icon: 'x', tone: 'bad', tip: r };
    case 'app': return { line: 'Apps and scripts aren’t kept here', icon: 'x', tone: 'bad', tip: '' };
    case 'damaged': return { line: 'Looks damaged', icon: 'x', tone: 'bad', tip: r };
    case 'unsupported': return { line: 'Not a kind of file kept here', icon: 'x', tone: 'bad', tip: r };
    case 'no-path': return { line: 'Its location couldn’t be read', icon: 'x', tone: 'bad', tip: 'Save it to your Mac first, then drop it again.' };
    case 'history-reader': return { line: 'History is imported on the sending Mac', icon: 'info', tone: 'warn', tip: 'History imports change the shared numbers, so they run on the Mac that sends updates.' };
    case 'too-deep': return { line: 'Too many folders deep', icon: 'x', tone: 'bad', tip: 'Drop the files from inside the folder instead.' };
    default: return { line: 'Couldn’t be added', icon: 'x', tone: 'bad', tip: r };
  }
}

function _artistName(id, artists) {
  const a = (Array.isArray(artists) ? artists : []).find((x) => x && String(x.id) === String(id));
  return a && a.name ? String(a.name) : '';
}

function _subLine(res, name) {
  const sn = res.sniff || {};
  const f = res.facts || {};
  if (res.email) {
    const n = Array.isArray(res.children) ? res.children.length : 0;
    return ['Email', _str(res.email.from), n ? `${n} ${n === 1 ? 'attachment' : 'attachments'}` : ''].filter(Boolean).join(' · ');
  }
  const dims = _num(f.width) && _num(f.height) ? `${f.width} × ${f.height}` : '';
  const pages = _num(f.pages) ? `${f.pages} ${f.pages === 1 ? 'page' : 'pages'}` : '';
  const kind = badgeOf(name, sn.mime).label;
  return [dims || kind, pages, fmtBytes(res.sizeBytes) === '—' ? '' : fmtBytes(res.sizeBytes)].filter(Boolean).join(' · ');
}

/** One add row from a stage() success (or a child of an email). */
export function rowFromStage(res, { path = '', depth = 0, parent = null, dropTarget = null, artists = [] } = {}) {
  const g = res.guess || {};
  const name = _str(res.name) || _str(res.originalName) || baseName(path);
  const accountId = g.account && g.account.value != null ? String(g.account.value) : null;
  const releaseId = g.release && g.release.value != null ? String(g.release.value) : null;
  const eventId = g.event && g.event.value != null ? String(g.event.value) : null;
  const orgDrop = dropTarget && dropTarget.kind === 'library';
  const existing = Array.isArray(res.existing) ? res.existing.filter((e) => e && e.id) : [];
  const row = {
    id: String(res.queueId), queueId: String(res.queueId), kind: 'add', depth, parent,
    path, name, sub: depth ? 'From the email' : _subLine(res, name), badge: badgeOf(name, res.sniff && res.sniff.mime),
    family: res.sniff ? _str(res.sniff.family) : '',
    type: g.type && g.type.value ? String(g.type.value) : 'other',
    accountId, releaseId, eventId, ownerScope: 'artist',
    guess: { typeSource: g.type ? _str(g.type.source) : '', accountSource: g.account ? _str(g.account.source) : '', confidence: _num(g.confidence) },
    existing, willRestore: res.willRestore || null, retargeted: !!res.retargeted,
    status: null, statusTip: '', ticked: true, note: '',
  };
  if (existing.length) {
    const e = existing[0];
    const where = _str(e.eventTitle) || _str(e.releaseTitle) || _str(e.accountName) || 'Files';
    row.status = 'already';
    row.statusLabel = `Already on ${where}`;
    row.statusTip = 'The same file is already in the library. Tick it to also file it under what you pick here.';
    row.ticked = false;
  } else if (row.willRestore) {
    row.status = 'restores';
    row.statusLabel = 'Restores';
    row.statusTip = 'This file is in Recently deleted. Adding it brings that copy back instead of making a second one.';
  }
  if (!accountId && !orgDrop && row.status !== 'already') {
    row.status = 'no-artist';
    row.statusLabel = 'No artist';
    row.statusTip = 'Pick an artist. Ticking it anyway sends it to Needs attention in Files.';
    row.ticked = false;
  }
  if (orgDrop && !accountId) row.ownerScope = 'org';
  if (row.retargeted) row.note = 'Already waiting; moved to this page';
  if (accountId && !_artistName(accountId, artists) && artists && artists.length) row.accountUnknown = true;
  return row;
}

function _noRow({ path = '', name = '', code = '', reason = '', depth = 0, parent = null, idx = 0, sizeBytes = null }) {
  const copy = refusalCopy(code, reason);
  const nm = _str(name) || baseName(path);
  // Fixes need a real path (a child of an email has none).
  const fix = copy.fix && path && depth === 0 ? copy.fix : null;
  return {
    id: `no:${idx}:${nm}`, kind: 'no', depth, parent, path, name: nm, code,
    sub: depth ? 'From the email' : (code === 'not-downloaded' ? 'in iCloud' : (fmtBytes(sizeBytes) === '—' ? '' : fmtBytes(sizeBytes))),
    badge: badgeOf(nm, ''), line: copy.line, icon: copy.icon, tone: copy.tone, tip: copy.tip, fix, ticked: false,
  };
}

/**
 * Every row of one drop, in the order the sheet lists them: add rows (an email
 * followed by its attachments), spreadsheet rows ("Check next"), then refused.
 */
export function buildRows({ expand = null, staged = null, spreadsheets = [], noPath = [], canImport = null, dropTarget = null, artists = [] } = {}) {
  const rows = [];
  const no = [];
  let junk = 0;
  const junkNames = [];
  let idx = 0;
  const st = staged && typeof staged === 'object' ? staged : {};
  // Byte-identical files under two names stage as ONE queue entry; one row each
  // queue id, or a tick on one would flip its twin and the count would double.
  const seenQ = new Set();
  for (const s of Array.isArray(st.staged) ? st.staged : []) {
    if (!s || !s.queueId || seenQ.has(String(s.queueId))) continue;
    seenQ.add(String(s.queueId));
    const top = rowFromStage(s, { path: _str(s.path), dropTarget, artists });
    rows.push(top);
    for (const c of Array.isArray(s.children) ? s.children : []) {
      if (c && c.ok !== false && c.queueId) {
        const kid = rowFromStage(c, { depth: 1, parent: top.id, dropTarget, artists });
        // An attachment the guess left without an artist files where its email does.
        if (!kid.accountId && top.accountId && kid.status === 'no-artist') {
          Object.assign(kid, { accountId: top.accountId, releaseId: top.releaseId, eventId: top.eventId, status: null, statusLabel: '', statusTip: '', ticked: top.ticked });
          kid.guess = { ...kid.guess, accountSource: 'email' };
        }
        rows.push(kid);
      }
      else if (c) no.push(_noRow({ name: c.name, code: c.code, reason: c.reason, depth: 1, parent: top.id, idx: idx++ }));
    }
  }
  for (const p of Array.isArray(spreadsheets) ? spreadsheets : []) {
    const path = typeof p === 'string' ? p : _str(p && p.path);
    if (!path) continue;
    if (canImport === false) { no.push(_noRow({ path, code: 'history-reader', idx: idx++ })); continue; }
    rows.push({
      id: `csv:${path}`, kind: 'csv', depth: 0, parent: null, path, name: baseName(path), sub: 'History import',
      badge: badgeOf(baseName(path), ''), type: 'spreadsheet', ticked: true,
      status: 'check-next', statusLabel: 'Check next',
      statusTip: 'After Add, the import opens with a preview. Nothing changes until you press Import.',
    });
  }
  const refused = [
    ...(expand && Array.isArray(expand.refused) ? expand.refused : []),
    ...(Array.isArray(st.refused) ? st.refused : []),
  ];
  for (const r of refused) {
    if (!r) continue;
    if (r.code === 'junk' || r.skipped) {
      junk += 1;
      const nm = baseName(_str(r.path) || _str(r.name));
      if (nm && !junkNames.includes(nm)) junkNames.push(nm);
      continue;
    }
    no.push(_noRow({ path: _str(r.path), code: r.code, reason: r.reason || r.error, idx: idx++, sizeBytes: r.sizeBytes }));
  }
  if (expand && _num(expand.skipped)) junk += expand.skipped;
  if (expand && _num(expand.tooDeep)) no.push(_noRow({ name: `${expand.tooDeep} ${expand.tooDeep === 1 ? 'folder' : 'folders'}`, code: 'too-deep', idx: idx++ }));
  for (const n of Array.isArray(noPath) ? noPath : []) no.push(_noRow({ name: _str(n) || 'A file', code: 'no-path', idx: idx++ }));
  const out = rows.concat(no);
  out.junk = junk;
  out.junkNames = junkNames;
  return out;
}

/** Every figure the sheet shows, from the same rows. */
export function counts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    toAdd: list.filter((r) => r.kind === 'add' && r.ticked).length,
    imports: list.filter((r) => r.kind === 'csv' && r.ticked).length,
    already: list.filter((r) => r.kind === 'add' && r.status === 'already').length,
    notAdded: list.filter((r) => r.kind === 'no').length,
    dropped: list.filter((r) => r.depth === 0).length,
    attachments: list.filter((r) => r.depth === 1).length,
    junk: _num(list.junk) || 0,
    junkNames: Array.isArray(list.junkNames) ? list.junkNames.slice(0, 3) : [],
  };
}

export function visibleRows(rows, filter) {
  const list = Array.isArray(rows) ? rows : [];
  switch (filter) {
    case 'add': return list.filter((r) => r.kind === 'add' && r.ticked);
    case 'csv': return list.filter((r) => r.kind === 'csv');
    case 'already': return list.filter((r) => r.kind === 'add' && r.status === 'already');
    case 'no': return list.filter((r) => r.kind === 'no');
    default: return list;
  }
}

// Belongs-to values: '' (none) | 'org' | 'a:<acct>' | 'r:<acct>:<release>' | 'e:<acct>:<event>'.
export function belongsValue(row) {
  const r = row || {};
  if (r.eventId) return `e:${r.accountId || ''}:${r.eventId}`;
  if (r.releaseId) return `r:${r.accountId || ''}:${r.releaseId}`;
  if (r.accountId) return `a:${r.accountId}`;
  if (r.ownerScope === 'org') return 'org';
  return '';
}

export function decodeBelongs(value) {
  const v = _str(value);
  if (v === 'org') return { accountId: null, releaseId: null, eventId: null, ownerScope: 'org' };
  const m = /^([are]):([^:]*)(?::(.+))?$/.exec(v);
  if (!m) return { accountId: null, releaseId: null, eventId: null, ownerScope: 'artist' };
  const acct = m[2] || null;
  if (m[1] === 'a') return { accountId: acct, releaseId: null, eventId: null, ownerScope: 'artist' };
  if (m[1] === 'r') return { accountId: acct, releaseId: m[3] || null, eventId: null, ownerScope: 'artist' };
  return { accountId: acct, releaseId: null, eventId: m[3] || null, ownerScope: 'artist' };
}

/** files:add choice for one row (exactly the fields the sheet shows). */
export function choiceFor(row) {
  const r = row || {};
  const out = { type: r.type || 'other', accountId: r.accountId || null, releaseId: r.releaseId || null, eventId: r.eventId || null };
  if (r.ownerScope === 'org' && !r.accountId) out.ownerScope = 'org';
  return out;
}

/**
 * labels = { artists:[{id,name}], orgName, releases:{ [id]: { title, accountId } },
 *            events:{ [id]: { title, day, accountId } }, byArtist:{ [acct]: { releases:[id], events:[id] } } }
 */
export function belongsLabel(row, labels = {}) {
  const r = row || {};
  const L = labels || {};
  // F2: a release or a show name alone doesn't say whose it is; with two
  // artists in the roster the label carries the artist too.
  const who = r.accountId ? _artistName(r.accountId, L.artists) : '';
  if (r.eventId) {
    const e = (L.events || {})[r.eventId];
    return [e ? _str(e.title) || 'An event' : 'An event', e ? dayLabel(e.day) : '', who].filter(Boolean).join(' · ');
  }
  if (r.releaseId) {
    const rel = (L.releases || {})[r.releaseId];
    return [rel && rel.title ? String(rel.title) : 'A release', who].filter(Boolean).join(' · ');
  }
  if (r.accountId) return _artistName(r.accountId, L.artists) || 'An artist';
  if (r.ownerScope === 'org') return L.orgName ? `Shared · ${L.orgName}` : 'Shared';
  return '';
}

/** The name the Belongs-to avatar draws: the artist, the org for Shared, '' for none. */
export function belongsArtist(row, labels = {}) {
  const r = row || {};
  const L = labels || {};
  if (r.accountId) return _artistName(r.accountId, L.artists);
  if (r.ownerScope === 'org') return _str(L.orgName);
  return '';
}

export function belongsOptions(row, labels = {}) {
  const r = row || {};
  const L = labels || {};
  const artists = Array.isArray(L.artists) ? L.artists : [];
  const opts = [];
  const seen = new Set();
  const push = (value, label) => { if (!seen.has(value)) { seen.add(value); opts.push({ value, label }); } };
  const cur = belongsValue(r);
  if (!cur) push('', 'Choose an artist');
  if (cur && cur !== 'org' && !cur.startsWith('a:')) push(cur, belongsLabel(r, L));
  const acct = r.accountId;
  if (acct) {
    const name = _artistName(acct, artists);
    const by = (L.byArtist || {})[acct] || {};
    for (const id of by.events || []) push(`e:${acct}:${id}`, belongsLabel({ eventId: id, accountId: acct }, L));
    for (const id of by.releases || []) push(`r:${acct}:${id}`, belongsLabel({ releaseId: id, accountId: acct }, L));
    if (name) push(`a:${acct}`, name);
  }
  for (const a of artists) if (a && a.id != null) push(`a:${a.id}`, String(a.name || 'Artist'));
  push('org', L.orgName ? `Shared · ${L.orgName}` : 'Shared');
  return opts;
}

export function typeOptions() {
  return Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label }));
}

const SOURCE_WORDS = Object.freeze({
  name: 'From the file name', text: 'From the first page', exif: 'From the photo’s date',
  learned: 'Like your earlier choice', kind: 'From the kind of file', email: 'Same as its email',
});

/** Why the guess, as short chips (the sentence sits behind ⓘ). */
export function reasonChips(row, { targetLabel = '' } = {}) {
  const r = row || {};
  const g = r.guess || {};
  const out = [];
  for (const src of [g.accountSource, g.typeSource]) {
    if (!src || src === 'none') continue;
    const words = src === 'drop' ? (targetLabel ? `Dropped on ${targetLabel}` : 'Where it was dropped') : SOURCE_WORDS[src];
    if (words && !out.includes(words)) out.push(words);
  }
  return out;
}

export function typeLabelOf(type) {
  return TYPE_LABELS[type] || 'Other';
}

/** The format ids the existing Import-CSV overlay knows (electron/csv-import detected.format). */
export const KNOWN_EXPORT_FORMATS = Object.freeze(['audience-timeline', 'songs-alltime', 'songs-28day', 'songs']);

/**
 * D18: one import door. history:inspect is asked first; a file the existing
 * platform-export importer recognises goes to that overlay; anything else to
 * the history import sheet.
 */
export function importDoor({ inspect = null, csvPreview = null, canImport = null } = {}) {
  if (canImport === false) return { door: 'reader' };
  if (csvPreview && !csvPreview.error && KNOWN_EXPORT_FORMATS.includes(csvPreview.formatId)) return { door: 'platform' };
  if (inspect && inspect.ok !== false) return { door: 'history' };
  return { door: 'error', error: _str(inspect && inspect.error) || 'That spreadsheet couldn’t be read.' };
}

/** The out-of-space banner (stage-all or add-all answered no-space; nothing was half-added). */
export function noSpaceVM(res, addedCount = 0) {
  const need = fmtBytes(_num(res && res.needBytes));
  const free = fmtBytes(_num(res && res.freeBytes));
  const head = addedCount > 0
    ? `This Mac ran out of space after adding ${addedCount} ${addedCount === 1 ? 'file' : 'files'}`
    : 'Not enough space on this Mac';
  const parts = [];
  if (need && need !== '—') parts.push(`These need ${need}`);
  if (free && free !== '—') parts.push(`this Mac has ${free} to spare`);
  const line = `${parts.length ? `${parts.join(' and ')}. ` : ''}Nothing was half-added.`;
  return { head, line };
}
