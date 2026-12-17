'use strict';

// _pitch-dedupe.js — read-time pitch identity + twin folding (Decision D5,
// 2026-09-25 optimize-16 w2pre, unit u2d5).
//
// WHY: Daily Playlists is captured by two paths that spell the curator
// differently — the table path keeps the tier line ("Steve Marks Music\nStandard"),
// the API path does not ("Steve Marks Music"). pitch_submissions' UNIQUE key
// includes curator_name, so every DP pitch is stored twice ("twins"). On the
// clone DB that is Elias 392 rows for 216 pitches, Delia 173 for 116.
//
// This module is PURE (no DB, no I/O). Every loader that reads
// pitch_submissions runs its rows through dedupePitchRows() so every consumer
// (Pitching, Today's "Needs you", the report, Ask's teaser, release Placements,
// goals, the timeline, the weekly brief) sees one row per real pitch.
// It NEVER writes, deletes or merges stored rows — the D5 merge migration is a
// separate owner decision.
//
// IDENTITY KEY (DESIGN-1.6 §D5 read side + MORNING-DECISIONS D5's own query):
//   account_id | platform_key | curator | playlist | track | pitch day
//   - curator   = curator_name up to the first line break (drops the
//                 "\nStandard" / "\nPremium" tier line), trimmed, case-folded
//   - playlist  = playlist_name trimmed, case-folded, slug≡title (_ident)
//   - track     = track_title  trimmed, case-folded, slug≡title (_ident)
//   (curator is slug≡title folded too — see _ident, 2026-09-27)
//   - pitch day = date_pitched as a calendar day (parsePitchDate, so
//                 "Oct 03, 2025" and "2025-10-03" agree); text that is not a
//                 date is compared as trimmed lower-case text; NULL and '' are
//                 the same blank.
//   The pitch day is in the key because MORNING-DECISIONS D5 keyed on it and
//   because a re-pitch of the same song to the same playlist on a later date
//   is a separate pitch, not a twin. On the clone DB the two keys give the same
//   counts (no twin pair has two different pitch days): Elias DP 392 → 216,
//   Delia DP 173 → 116. "Earliest date_pitched" below therefore only chooses
//   between spellings of the same day (e.g. NULL vs '').
//
// ROWS WITH NO CURATOR AND NO PLAYLIST (fix round, 2026-09-25 optimize-16
// w2pre): pitchIdentityKey() returns null for them — absent is not "the same"
// curator. They fold ONLY as exact song-level copies, never across statuses:
//   account_id | platform_key | release_id | track | pitch day | status
// and only when release_id is present (a positive link to one release). This
// is SubmitHub's per-song summary row ("Paper Lanterns" is pending on
// SubmitHub), stored once by the legacy path (id 39, payload '{}', NULL
// blanks) and twice by the song_summary path (ids 336 + 337, identical in
// every content column). Those three say one thing, so they count once —
// Elias SubmitHub 70 rows → 55 pitches, 12 → 10 pending, as MORNING-DECISIONS
// D5's own query counts them. A group whose payload slugs disagree is not
// folded. Delia's 3 Groover rows (620 accepted, 621 + 622 rejected, blank
// curator, NO release_id) stay 3: three curators answered one campaign, and
// with no curator and no release there is nothing that makes 621 and 622 one
// pitch. (D5's SQL folds them to 1 because it groups blank with blank; that
// SQL was written for Daily Playlists, which has no such rows.)
//
// MERGE RULES for a group of twins:
//   - status priority accepted > rejected > pending (anything else ranks below)
//   - base row = the LATEST-inserted row (max id) carrying the winning status;
//     its fields (playlist_saves, feedback, credits, …) are kept as-is —
//     "later-inserted value wins", as the D5 merge proposes.
//   - date_pitched  = earliest date_pitched across all twins (parsed via
//                     _pitch-date; unparseable text never beats a real date)
//   - date_resolved = earliest date_resolved among the twins that carry the
//                     WINNING status
//   - id stays the base row's id (a real stored id), and twinIds lists EVERY
//     stored id in the group (ascending, including id). A single-row group
//     carries twinIds: [id].
//
// WRITE-SIDE CONTRACT (for unit 2.5 — Pitching + Playlists): any UI action on a
// deduped row (Log status, reassign, delete) must apply to ALL twinIds, not
// just id; otherwise the untouched twin resurfaces the old status on the next
// read (accepted > rejected > pending priority would still pick the stale
// twin if it ranks higher). The existing write paths already accept id lists:
// data-fixes deletePitchRows/reassignPitchRows take `ids[]`; the single-row
// status update (write-models/pitches.js setPitchStatus-style handlers) must
// be looped over twinIds by the caller.

const { parsePitchDate } = require('./_pitch-date');

const STATUS_RANK = Object.freeze({ accepted: 3, rejected: 2, pending: 1 });

function _norm(v) {
  return v == null ? '' : String(v).trim().toLowerCase();
}

// SLUG ≡ TITLE (W2 integrate, 2026-09-27 optimize-16): SubmitHub's feed route
// stores a curator as its URL slug ("the-wild-is-calling", "lost-panda",
// "jon-g") while the activity route stores the title ("The Wild Is Calling",
// "Lost Panda", "Jon G."). Same curator, same day, same decision — one pitch.
// The identity text is therefore: case-folded, apostrophes dropped
// ("Don's" ≡ "dons"), every other run of non-letters/non-digits (hyphens,
// underscores, dots, brackets, emoji) read as one space, trimmed. Nothing else
// changes: a numeric suffix SubmitHub adds to disambiguate a slug
// ("playlistsubs-2", "sugarcoat-1") is NOT stripped — that may be a different
// curator — and a name made only of symbols keeps its plain case-folded text
// rather than collapsing to blank (blank means "no curator"). Same fold as the
// renderer's curatorIdentityKey (adapters/curator-identity.js, unit 0.8), so
// the Curators table and the pitch count agree on who is one curator.
function _ident(v) {
  const plain = _norm(v);
  if (!plain) return '';
  const folded = plain
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['\u2018\u2019\u02bc`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return folded || plain;
}

/** Curator name minus its tier line ("\nStandard"/"\nPremium"), slug≡title folded (see _ident). */
function curatorKey(name) {
  if (name == null) return '';
  const s = String(name);
  const nl = s.search(/[\r\n]/);
  return _ident(nl >= 0 ? s.slice(0, nl) : s);
}

// Field accessors: loaders select snake_case columns, sometimes aliased. The
// optional `fields` map lets a loader name its own columns.
const DEFAULT_FIELDS = Object.freeze({
  id: 'id',
  accountId: 'account_id',
  platform: 'platform_key',
  curator: 'curator_name',
  playlist: 'playlist_name',
  track: 'track_title',
  status: 'status',
  datePitched: 'date_pitched',
  dateResolved: 'date_resolved',
  releaseId: 'release_id',
  payload: 'payload_json',
  feedback: 'feedback',
});

/**
 * pitchIdentityKey(row, fields?) → string | null
 * null = the row has no curator and no playlist, so it cannot be matched.
 */
function pitchIdentityKey(row, fields) {
  const f = fields ? { ...DEFAULT_FIELDS, ...fields } : DEFAULT_FIELDS;
  if (!row || typeof row !== 'object') return null;
  const cur = curatorKey(row[f.curator]);
  const pl = _ident(row[f.playlist]);
  if (!cur && !pl) return null;
  return [
    row[f.accountId] == null ? '' : String(row[f.accountId]),
    _norm(row[f.platform]),
    cur,
    pl,
    _ident(row[f.track]),
    _dayKey(row[f.datePitched]),
  ].join('\u0001');
}

/**
 * songLevelKey(row, fields?) → string | null
 * Only for rows with no curator and no playlist: the exact-copy key
 * (account, platform, release_id, track, pitch day, status). null when the row
 * has a curator or playlist (use pitchIdentityKey), or has no release_id.
 */
function songLevelKey(row, fields) {
  const f = fields ? { ...DEFAULT_FIELDS, ...fields } : DEFAULT_FIELDS;
  if (!row || typeof row !== 'object') return null;
  // Blank must be KNOWN blank: a loader that did not select curator/playlist
  // (or release_id) gets its rows back unfolded, never folded by song.
  if (!(f.curator in row) || !(f.playlist in row) || !(f.releaseId in row)) return null;
  if (curatorKey(row[f.curator]) || _ident(row[f.playlist])) return null;
  const rel = row[f.releaseId] == null ? '' : String(row[f.releaseId]).trim();
  if (!rel) return null;
  return [
    'song',
    row[f.accountId] == null ? '' : String(row[f.accountId]),
    _norm(row[f.platform]),
    rel,
    _ident(row[f.track]),
    _dayKey(row[f.datePitched]),
    _norm(row[f.status]),
  ].join('\u0001');
}

// payload slug (SubmitHub song_summary), '' when absent or unparseable.
function _slug(row, f) {
  let p = row[f.payload];
  if (p == null || p === '') return '';
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (_) { return ''; } }
  return p && typeof p === 'object' && p.slug != null ? _norm(p.slug) : '';
}

function _dayKey(v) {
  if (v == null) return '';
  return parsePitchDate(v) || _norm(v);
}

function _rank(status) {
  return STATUS_RANK[_norm(status)] || 0;
}

function _idNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Earliest by parsed calendar date; a parseable date always beats text that
// does not parse; ties keep the first seen. Returns the ORIGINAL stored value.
function _earliest(values) {
  let best = null; let bestIso = null; let seen = false;
  for (const v of values) {
    if (v == null || String(v).trim() === '') continue;
    const iso = parsePitchDate(v);
    if (!seen) { best = v; bestIso = iso; seen = true; continue; }
    if (iso && (!bestIso || iso < bestIso)) { best = v; bestIso = iso; }
  }
  return seen ? best : null;
}

// ── SUBMITHUB NO-SONG FOLD (owner-approved 2026-09-27 optimize-16 held-writes)
// SubmitHub's feed route stores a curator response with NO song (track_title
// blank) while the activity route stores the same response naming the song.
// The owner approved folding such a no-song row into its ONE matching row that
// names the song when curator, pitch day, decision and feedback are identical
// (about 11 of Elias's pitches on the clone). Rules, all required:
//   - platform is SubmitHub; both sides have a curator (after the slug≡title
//     fold) and the SAME curator key and SAME playlist text (blank = blank);
//   - the no-song side has a blank track, the other side names a track;
//   - same pitch day (date_pitched) AND same decision day (the group's
//     earliest date_resolved), both as calendar days — blank equals blank;
//   - same decision (each group's winning status);
//   - identical non-blank feedback (whitespace-collapsed, case-folded) on at
//     least one member of each side — a blank feedback proves nothing;
//   - UNIQUE both ways: the no-song group matches exactly one song group AND
//     that song group is matched by exactly one no-song group. Anything
//     ambiguous stays separate.
//   - only when the loader selected track, feedback and date_resolved (a
//     loader that did not select them cannot prove the match; it gets the
//     rows unfolded, never guessed).
// The merged row is the SONG-NAMED row (it keeps its id and fields); the
// no-song ids join twinIds. The D5 merge migration applies the SAME rule via
// planPitchTwinMerge (electron/v2/db/repairs/pitch-twin-merge.js).
const NO_SONG_FOLD_PLATFORMS = new Set(['submithub']);

function _feedbackKey(v) {
  return v == null ? '' : String(v).replace(/\s+/g, ' ').trim().toLowerCase();
}

function _canNoSongFold(members, f) {
  const m = members[0];
  return m && (f.track in m) && (f.feedback in m) && (f.dateResolved in m);
}

// Group-level descriptor for the no-song fold, or null when the group can
// never take part (wrong platform, no curator, fields not selected).
function _noSongDescriptor(members, f) {
  if (!_canNoSongFold(members, f)) return null;
  const m0 = members[0];
  if (!NO_SONG_FOLD_PLATFORMS.has(_norm(m0[f.platform]))) return null;
  const cur = curatorKey(m0[f.curator]);
  if (!cur) return null;
  let topRank = -1;
  for (const m of members) topRank = Math.max(topRank, _rank(m[f.status]));
  const winners = members.filter((m) => _rank(m[f.status]) === topRank);
  const resolved = _earliest(winners.map((m) => m[f.dateResolved]));
  const feedback = new Set(members.map((m) => _feedbackKey(m[f.feedback])).filter(Boolean));
  return {
    songless: _ident(m0[f.track]) === '',
    matchKey: [
      m0[f.accountId] == null ? '' : String(m0[f.accountId]),
      _norm(m0[f.platform]),
      cur,
      _ident(m0[f.playlist]),
      _dayKey(m0[f.datePitched]),
      _dayKey(resolved),
      String(topRank),
    ].join('\u0001'),
    feedback,
  };
}

/**
 * planNoSongFolds(groups, f) → Map<noSongKey, songKey>
 * groups: Map<key, { members }>. Returns the unique no-song → song pairs.
 */
function planNoSongFolds(groups, f) {
  const song = new Map(); const songless = [];
  for (const [key, g] of groups) {
    const d = _noSongDescriptor(g.members, f);
    if (!d || !d.feedback.size) continue;
    if (d.songless) songless.push({ key, d });
    else {
      if (!song.has(d.matchKey)) song.set(d.matchKey, []);
      song.get(d.matchKey).push({ key, d });
    }
  }
  const pairs = new Map();
  const takenBy = new Map();
  for (const n of songless) {
    const cands = (song.get(n.d.matchKey) || [])
      .filter((s) => [...n.d.feedback].some((fb) => s.d.feedback.has(fb)));
    if (cands.length !== 1) continue;
    const target = cands[0].key;
    takenBy.set(target, (takenBy.get(target) || 0) + 1);
    pairs.set(n.key, target);
  }
  for (const [nk, sk] of [...pairs]) if (takenBy.get(sk) !== 1) pairs.delete(nk);
  return pairs;
}

/**
 * dedupePitchRows(rows, opts?) → { rows, rawRows, uniqueRows, twinsFolded }
 *
 * rows: pitch_submissions rows (any column subset; the identity columns must be
 *   present for folding to happen — a loader without curator/playlist columns
 *   gets its rows back unfolded; rows with no curator and no playlist fold
 *   only when release_id is selected too, see songLevelKey).
 * opts.fields: column-name overrides (see DEFAULT_FIELDS).
 *
 * Output rows keep the INPUT ORDER of each group's first occurrence, are
 * shallow copies (input objects are never mutated) and each carries
 * `twinIds` (array of stored ids, ascending) and `twinCount`.
 */
function dedupePitchRows(rows, opts) {
  const list = Array.isArray(rows) ? rows : [];
  const f = opts && opts.fields ? { ...DEFAULT_FIELDS, ...opts.fields } : DEFAULT_FIELDS;
  const groups = new Map(); // key → { first: index, members: row[] }
  const order = [];         // array of { key } | { single: row }

  for (const r of list) {
    const key = pitchIdentityKey(r, f) ?? songLevelKey(r, f);
    if (key == null) { order.push({ single: r }); continue; }
    let g = groups.get(key);
    if (!g) { g = { members: [] }; groups.set(key, g); order.push({ key }); }
    g.members.push(r);
  }
  // A song-level group whose payload slugs name different songs is not one
  // pitch: return its rows unfolded (in input order).
  for (let i = order.length - 1; i >= 0; i--) {
    const slot = order[i];
    if (!slot.key || !slot.key.startsWith('song\u0001')) continue;
    const members = groups.get(slot.key).members;
    const slugs = new Set(members.map((m) => _slug(m, f)).filter(Boolean));
    if (slugs.size > 1) order.splice(i, 1, ...members.map((m) => ({ single: m })));
  }
  // SubmitHub no-song fold (see planNoSongFolds): move each uniquely matched
  // no-song group's rows into its song-named group and drop its slot.
  const live = new Map();
  for (const slot of order) if (slot.key) live.set(slot.key, groups.get(slot.key));
  const folds = planNoSongFolds(live, f);
  if (folds.size) {
    for (const [nk, sk] of folds) {
      const target = groups.get(sk);
      target.members.push(...groups.get(nk).members);
      target.noSongFolded = (target.noSongFolded || 0) + groups.get(nk).members.length;
    }
    for (let i = order.length - 1; i >= 0; i--) if (order[i].key && folds.has(order[i].key)) order.splice(i, 1);
  }

  const out = [];
  for (const slot of order) {
    if (slot.single) {
      const id = slot.single[f.id];
      out.push({ ...slot.single, twinIds: id == null ? [] : [id], twinCount: 1 });
      continue;
    }
    const group = groups.get(slot.key);
    const members = group.members;
    if (members.length === 1) {
      const id = members[0][f.id];
      out.push({ ...members[0], twinIds: id == null ? [] : [id], twinCount: 1 });
      continue;
    }
    // Winning status.
    let topRank = -1;
    for (const m of members) topRank = Math.max(topRank, _rank(m[f.status]));
    const winners = members.filter((m) => _rank(m[f.status]) === topRank);
    // Base = latest-inserted winner (max numeric id; falls back to last seen).
    // After a no-song fold the base must be a row that NAMES the song, so the
    // candidates narrow to the song-named winners (the song group's own rows).
    const named = group.noSongFolded ? winners.filter((m) => _ident(m[f.track]) !== '') : [];
    const pool = named.length ? named : winners;
    let base = pool[pool.length - 1];
    let baseId = _idNum(base[f.id]);
    for (const w of pool) {
      const n = _idNum(w[f.id]);
      if (n != null && (baseId == null || n > baseId)) { base = w; baseId = n; }
    }
    const merged = { ...base };
    if (f.datePitched in base || members.some((m) => f.datePitched in m)) {
      merged[f.datePitched] = _earliest(members.map((m) => m[f.datePitched]));
    }
    if (f.dateResolved in base || winners.some((m) => f.dateResolved in m)) {
      merged[f.dateResolved] = _earliest(winners.map((m) => m[f.dateResolved]));
    }
    const ids = members.map((m) => m[f.id]).filter((v) => v != null);
    ids.sort((a, b) => {
      const na = _idNum(a); const nb = _idNum(b);
      if (na != null && nb != null) return na - nb;
      return String(a).localeCompare(String(b));
    });
    merged.twinIds = ids;
    merged.twinCount = members.length;
    if (group.noSongFolded) merged.noSongFolded = group.noSongFolded;
    out.push(merged);
  }

  return {
    rows: out,
    rawRows: list.length,
    uniqueRows: out.length,
    twinsFolded: list.length - out.length,
  };
}

/**
 * dedupePitchEvents(events) → { events, rawEvents, uniqueEvents, twinsFolded }
 *
 * pitch_status_events are doubled the same way (one event per twin row: Elias
 * 224 events for 184 decisions on the clone DB). One DECISION =
 *   account_id | platform_key | curatorKey | playlist | track | new_status
 * Events with neither curator nor playlist are never folded. The kept event is
 * the EARLIEST occurred_at of the group (the first time the app saw the
 * decision; ties → lowest id); `seen` is 1 when ANY twin was seen and
 * `acknowledged_at` is the first acknowledgement of any twin — the owner saw
 * that decision once; a re-capture copy does not make it new. twinIds lists
 * every stored event id so mark-seen / acknowledge can apply to all of them.
 * Input order of each group's first occurrence is kept; inputs never mutated.
 */
function dedupePitchEvents(events) {
  const list = Array.isArray(events) ? events : [];
  const groups = new Map();
  const order = [];
  for (const e of list) {
    const base = pitchIdentityKey(e);
    if (base == null) { order.push({ single: e }); continue; }
    const key = `${base}\u0001${_norm(e.new_status)}`;
    let g = groups.get(key);
    if (!g) { g = []; groups.set(key, g); order.push({ key }); }
    g.push(e);
  }
  const out = [];
  for (const slot of order) {
    const members = slot.single ? [slot.single] : groups.get(slot.key);
    let keep = members[0];
    for (const m of members) {
      const a = String(m.occurred_at || ''); const b = String(keep.occurred_at || '');
      if ((a && (!b || a < b)) || (a === b && (_idNum(m.id) ?? Infinity) < (_idNum(keep.id) ?? Infinity))) keep = m;
    }
    const merged = { ...keep };
    if (members.length > 1) {
      if ('seen' in keep) merged.seen = members.some((m) => Number(m.seen) === 1 || m.seen === true) ? 1 : 0;
      if ('acknowledged_at' in keep) {
        const acks = members.map((m) => m.acknowledged_at).filter(Boolean).map(String).sort();
        merged.acknowledged_at = acks.length ? acks[0] : null;
      }
    }
    merged.twinIds = members.map((m) => m.id).filter((v) => v != null)
      .sort((a, b) => (_idNum(a) ?? 0) - (_idNum(b) ?? 0));
    merged.twinCount = members.length;
    out.push(merged);
  }
  return { events: out, rawEvents: list.length, uniqueEvents: out.length, twinsFolded: list.length - out.length };
}

/** Convenience: deduped rows only. */
function uniquePitchRows(rows, opts) {
  return dedupePitchRows(rows, opts).rows;
}

module.exports = {
  dedupePitchRows,
  dedupePitchEvents,
  uniquePitchRows,
  pitchIdentityKey,
  songLevelKey,
  curatorKey,
  planNoSongFolds,
  STATUS_RANK,
  DEFAULT_FIELDS,
};
