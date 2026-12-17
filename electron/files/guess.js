'use strict';

// What a dropped file is and what it belongs to (PLAN-1.7 §4.2 "Guessing
// what a file is", §11.1). 1.7 Files engine 2026-10-01.
//
// guess({ name, sniff, image?, text?, exifDate?, dropTarget? }, ctx)
//   -> { type, account, release, event, date: { value, confidence, source },
//        signature, confidence, ambiguous?, disputed? }
//   each of type/account/release/event = { value, confidence (0..1), source }
//   source: drop | name | text | exif | kind | learned | none
// learn({ signature, guessed, chosen }, ctx) -> { ok, recorded }
//   chosen = { type?, accountId?, releaseId?, eventId? } as the person set them.
// signatureOf({ name, kind, dropKind, entities }) -> string
//
// RULES
//   * Where it was dropped is the strongest hint (0.95), then the name, then
//     the first-page text. A file naming two artists gets NO artist (§11.1:
//     the Artist field stays empty until chosen).
//   * A correction teaches: fix a guess once and the next file with the same
//     signature (real type + drop kind + name pattern, with artist / release /
//     event names and digits folded) goes the same way (source learned). The
//     confidence is earned by agreement: 0.6 after one correction, 0.75 after
//     two that agree, 0.9 after three, scaled by the share of the last 10 that
//     agree. When the latest correction disagrees with the rest, or under 3 in
//     4 agree, nothing is learned (an artist conflict leaves the field empty,
//     listed in `ambiguous`; every disputed field is listed in `disputed`).
//   * A learned artist / release / event only fills a field the drop or the
//     file name did not settle: it never overrides a direct name hit (a
//     correction on "Elias Fry press shot" must not send "Zoe Lane press shot"
//     to the corrected artist), and with two named artists it can only pick
//     one of them.
//   * A disputed field or an artist choice caps the overall confidence below
//     LOW_CONFIDENCE (the item is flagged, never shown as settled).
//   * Cover art needs a square image of 600 px or more (gate 2); a smaller or
//     non-square "cover" is offered as Photo.
//   * Never guesses an archived artist, or a release / event across artists.

const W = require('../v2/write-models/files');

const LEARNED = 0.9; // the most a learned value can reach (3+ agreeing corrections)
const LEARN_WINDOW = 10;
const SPREADSHEET_KINDS = new Set(['xlsx', 'xls', 'numbers', 'csv', 'tsv']);
const DOC_KINDS = new Set(['pdf', 'docx', 'doc', 'pages', 'rtf', 'txt', 'md', 'pptx', 'ppt', 'key']);

function norm(s) {
  return String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}
function stem(name) { return String(name || '').replace(/\.[A-Za-z0-9]{1,8}$/, ''); }

function _hasTable(db, t) { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t); }
function _cols(db, t) { return new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)); }

function _candidates(db) {
  const out = { accounts: [], releases: [], events: [] };
  if (_hasTable(db, 'accounts')) {
    const c = _cols(db, 'accounts');
    out.accounts = db.prepare(`SELECT id, name FROM accounts ${c.has('archived_at') ? 'WHERE archived_at IS NULL' : ''}`).all()
      .map((r) => ({ id: r.id, accountId: r.id, n: norm(r.name) }));
  }
  const live = new Set(out.accounts.map((a) => a.id));
  if (_hasTable(db, 'releases')) {
    const c = _cols(db, 'releases');
    const where = ['deleted_at', 'archived_at'].filter((k) => c.has(k)).map((k) => `${k} IS NULL`).join(' AND ');
    out.releases = db.prepare(`SELECT id, title, account_id FROM releases ${where ? `WHERE ${where}` : ''}`).all()
      .filter((r) => r.account_id == null || live.has(r.account_id))
      .map((r) => ({ id: r.id, accountId: r.account_id ?? null, n: norm(r.title) }));
  }
  if (_hasTable(db, 'events')) {
    const c = _cols(db, 'events');
    const where = ['deleted_at', 'cancelled_at'].filter((k) => c.has(k)).map((k) => `${k} IS NULL`).join(' AND ');
    out.events = db.prepare(`SELECT id, title, account_id, ${c.has('start_day') ? 'start_day' : 'NULL AS start_day'} FROM events ${where ? `WHERE ${where}` : ''}`).all()
      .filter((r) => r.account_id == null || live.has(r.account_id))
      .map((r) => ({ id: r.id, accountId: r.account_id ?? null, n: norm(r.title), day: r.start_day }));
  }
  return out;
}

// Whole-word match of a candidate name in a normalised haystack (or, for
// names of 6+ letters, in the haystack with spaces removed: "BlueSkies_v2").
function _in(hay, n) {
  if (!n || n.length < 3 || !hay) return false;
  if (` ${hay} `.includes(` ${n} `)) return true;
  const compact = n.replace(/ /g, '');
  return compact.length >= 6 && hay.replace(/ /g, '').includes(compact);
}

const NONE = Object.freeze({ value: null, confidence: 0, source: 'none' });
const pick = (value, confidence, source) => ({ value, confidence, source });

function _dateFromName(n) {
  const m = /(?:^|\D)(20\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?:\D|$)/.exec(String(n || ''));
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  return new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
}
const dayGap = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400e3;

/** The similarity key: real type + where it was dropped + the name with entities and digits folded. */
function signatureOf({ name, kind, dropKind, entities = [] } = {}) {
  let p = ` ${norm(stem(name))} `;
  for (const [token, n] of entities) if (n && n.length >= 3) p = p.split(` ${n} `).join(` ${token} `);
  p = p.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 150);
  return `${kind || 'unknown'}|${dropKind || 'none'}|${p || '-'}`.slice(0, 200);
}

// A vector mark (.svg / .eps / .ai, or SVG markup) is a logo. Intake refuses
// markup today (sniff ALLOWED_KINDS), so this only decides a name the engine
// already has (a re-guess) or a future allowed vector kind.
const VECTOR_EXT = /\.(svg|svgz|eps|ai)$/i;

// Types decided by the NAME only. The first-page text pass never yields
// these: a venue advance asking for "logo on all posters", a settlement
// listing poster merch or an EPK that mentions a biography is not a flyer,
// logo or bio (critic F2), and a text hit would sit above LOW_CONFIDENCE.
const NAME_ONLY = new Set(['flyer', 'logo', 'bio']);

function _typeGuess({ kind, family, hay, text, image, name }) {
  if (kind === 'ics') return pick('ics', 0.95, 'kind');
  if (kind === 'eml') return pick('email', 0.95, 'kind');
  if (SPREADSHEET_KINDS.has(kind)) return pick('spreadsheet', 0.9, 'kind');
  const square600 = image && image.width >= 600 && image.width === image.height;
  // Order matters: "press bio" is a Bio, not Press, so bio is tried first.
  const rules = [
    [/\bone ?sheet\b|\bonesheet\b/, 'one_sheet', 0.85],
    [/\b(tech(nical)? )?rider\b|\bhospitality\b|\bstage plot\b|\binput list\b/, 'rider', 0.85],
    [/\bbio(graphy|graphies|s)?\b|\bartist bio\b|\bpress bio\b/, 'bio', 0.85],
    [/\bflyers?\b|\bflier\b|\bposters?\b|\bgig poster\b/, 'flyer', 0.85],
    [/\blogos?\b|\blogotype\b|\bwordmark\b/, 'logo', 0.85],
    [/\bpress (release|kit)\b|\bepk\b|\bpress\b/, 'press', 0.8],
  ];
  // A vector mark (.svg / .eps / .ai, or SVG markup) is a logo, unless its
  // name already says what it is ("Elias Flyer.ai" is a flyer: critic F3).
  const nameRule = rules.find(([re]) => re.test(hay));
  const vectorName = VECTOR_EXT.test(String(name || ''));
  // With no name rule the format alone is only a hint ("Track 01.eps",
  // "setlist.ai"): it stays below LOW_CONFIDENCE so the type is reviewed (R2-4).
  if (!nameRule && (vectorName || (kind === 'markup' && /^\s*(<\?xml[^>]*>\s*)?<svg\b/i.test(String(text || ''))))) {
    return pick('logo', 0.55, 'kind');
  }
  // Flyers and logos are images first: their name beats the square-cover fallback.
  const IMAGE_FIRST = new Set(['flyer', 'logo']);
  if (family === 'image') {
    const coverWord = /\b(cover|artwork|album art|single art|art)\b/.test(hay);
    // A strong cover word on a square image of 600px or more is cover art,
    // even when the song title says poster, flyer or logo ("Poster Child
    // single art.jpg"). When the name also carries a flyer or logo word the
    // guess stays below LOW_CONFIDENCE so it is reviewed (R2-2). Off the
    // square, "gig poster art" is a flyer and "logo artwork" a logo.
    const strongCover = /\b(cover|artwork|album art|single art)\b/.test(hay);
    const imageFirst = rules.find(([re, t]) => IMAGE_FIRST.has(t) && re.test(hay));
    if (strongCover && square600) return imageFirst ? pick('cover', 0.55, 'name') : pick('cover', 0.9, 'name');
    if (imageFirst && !/\bcover\b/.test(hay)) return pick(imageFirst[1], imageFirst[2], 'name');
    if (coverWord && square600) return pick('cover', 0.9, 'name');
    if (square600) return pick('cover', 0.6, 'kind');
    // A "bio photo" is a photo: Bio is a text document (critic F3).
    for (const [re, t, c] of rules) if (t !== 'bio' && re.test(hay)) return pick(t, c - 0.1, 'name');
    return pick('photo', coverWord ? 0.7 : 0.75, coverWord ? 'name' : 'kind');
  }
  if (nameRule) return pick(nameRule[1], nameRule[2], 'name');
  const t = norm(text).slice(0, 600);
  // In prose a bio / biography still reads as press material, as before 090.
  const textRules = rules.filter(([, ty]) => !NAME_ONLY.has(ty))
    .concat([[/\bbio(graphy)?\b/, 'press', 0.8]]);
  for (const [re, ty, c] of textRules) if (re.test(t)) return pick(ty, c - 0.2, 'text');
  if (DOC_KINDS.has(kind)) return pick('doc', 0.5, 'kind');
  return pick('other', 0.3, 'kind');
}

/**
 * What the corrections for (signature, field) agree on: { value, confidence },
 * { conflict: [values] } when they disagree, or null with none.
 */
function _learnedValue(db, signature, field) {
  const rows = W.recentCorrections({ signature, field, limit: LEARN_WINDOW }, { db });
  if (!rows.length) return null;
  const counts = new Map();
  for (const v of rows) counts.set(v, (counts.get(v) || 0) + 1);
  let top = rows[0];
  for (const [v, n] of counts) if (n > counts.get(top)) top = v; // ties go to the newest
  const n = counts.get(top);
  const share = n / rows.length;
  if (rows[0] !== top || share < 0.75) return { conflict: [...new Set(rows.filter((v) => v != null))] };
  if (top == null) return null; // the person cleared the field: nothing to suggest
  const base = n >= 3 ? LEARNED : n === 2 ? 0.75 : 0.6;
  return { value: top, confidence: Math.round(base * share * 100) / 100 };
}

function _owner(list, id) { const r = list.find((x) => x.id === id); return r ? r.accountId : undefined; }

/**
 * The guess for one file. `text` is the cheap first-page / head text (may be
 * ''), `image` the pixel size when known, `exifDate` from meta.exifDate,
 * `dropTarget` = { kind: 'artist'|'release'|'event'|'journal'|'library', id }.
 */
function guess(input = {}, ctx = {}) {
  const db = ctx.db || require('../v2/write-models/_local-tx').resolveDb(ctx);
  const sn = input.sniff || { kind: 'unknown', family: 'unknown' };
  const drop = input.dropTarget && typeof input.dropTarget === 'object' ? input.dropTarget : {};
  const c = _candidates(db);
  const nameHay = norm(stem(input.name));
  const textHay = norm(String(input.text || '').slice(0, 4000));

  // Date: EXIF beats a date in the name.
  let date = NONE;
  if (input.exifDate && input.exifDate.date) date = pick(input.exifDate.date, input.exifDate.tag === 'DateTime' ? 0.5 : 0.8, 'exif');
  else if (_dateFromName(input.name)) date = pick(_dateFromName(input.name), 0.6, 'name');

  const hits = (list, hay) => list.filter((x) => _in(hay, x.n));
  let account = NONE;
  let release = NONE;
  let event = NONE;
  let ambiguous = null;

  // 1) Where it was dropped.
  if (drop.kind === 'artist' && c.accounts.some((a) => a.id === drop.id)) account = pick(drop.id, 0.95, 'drop');
  if (drop.kind === 'release' && c.releases.some((r) => r.id === drop.id)) {
    release = pick(drop.id, 0.95, 'drop');
    const o = _owner(c.releases, drop.id);
    if (o) account = pick(o, 0.95, 'drop');
  }
  if (drop.kind === 'event' && c.events.some((e) => e.id === drop.id)) {
    event = pick(drop.id, 0.95, 'drop');
    const o = _owner(c.events, drop.id);
    if (o) account = pick(o, 0.95, 'drop');
  }

  // 2) Names in the file name, then the text.
  if (account.source !== 'drop') {
    const byName = new Set(hits(c.accounts, nameHay).map((a) => a.id));
    const byText = new Set(hits(c.accounts, textHay).map((a) => a.id));
    const relByName = hits(c.releases, nameHay).filter((r) => r.accountId);
    if (byName.size > 1 || (!byName.size && byText.size > 1)) {
      ambiguous = [...(byName.size > 1 ? byName : byText)];
    } else if (byName.size === 1) {
      const id = [...byName][0];
      account = pick(id, byText.has(id) ? 0.85 : 0.75, 'name');
    } else if (relByName.length && new Set(relByName.map((r) => r.accountId)).size === 1) {
      account = pick(relByName[0].accountId, 0.75, 'name');
    } else if (byText.size === 1) {
      account = pick([...byText][0], 0.6, 'text');
    }
  }
  const fits = (x) => !account.value || !x.accountId || x.accountId === account.value;
  if (release.source !== 'drop') {
    const byName = hits(c.releases, nameHay).filter(fits);
    const byText = hits(c.releases, textHay).filter(fits);
    if (byName.length === 1) release = pick(byName[0].id, 0.75, 'name');
    else if (!byName.length && byText.length === 1) release = pick(byText[0].id, 0.55, 'text');
  }
  if (event.source !== 'drop') {
    const titled = hits(c.events, nameHay).concat(hits(c.events, textHay)).filter(fits);
    const uniq = [...new Map(titled.map((e) => [e.id, e])).values()];
    const near = date.value ? uniq.filter((e) => e.day && dayGap(e.day, date.value) <= 3) : [];
    if (near.length === 1) event = pick(near[0].id, 0.8, date.source);
    else if (uniq.length === 1) event = pick(uniq[0].id, 0.6, hits(c.events, nameHay).length ? 'name' : 'text');
    else if (!uniq.length && date.value && account.value) {
      const same = c.events.filter((e) => e.accountId === account.value && e.day && dayGap(e.day, date.value) <= 1);
      if (same.length === 1) event = pick(same[0].id, 0.45, date.source);
    }
  }

  let type = _typeGuess({ kind: sn.kind, family: sn.family, hay: nameHay, text: input.text, image: input.image, name: input.name });

  // 3) Learned corrections.
  const entities = [
    ...c.accounts.map((a) => ['{artist}', a.n]), ...c.releases.map((r) => ['{release}', r.n]), ...c.events.map((e) => ['{event}', e.n]),
  ].sort((a, b) => b[1].length - a[1].length);
  const signature = signatureOf({ name: input.name, kind: sn.kind, dropKind: drop.kind, entities });
  const learned = (field) => _learnedValue(db, signature, field);
  const disputed = [];
  const lt = learned('type');
  if (lt && lt.conflict) disputed.push('type');
  else if (lt && W.ITEM_TYPES.includes(lt.value)) type = pick(lt.value, lt.confidence, 'learned');
  // Never over the drop or a direct name hit; only to fill an empty / weaker field.
  const settled = (g) => g.source === 'drop' || g.source === 'name';
  if (!settled(account)) {
    const la = learned('account');
    const live = (id) => c.accounts.some((a) => a.id === id);
    if (la && la.conflict) {
      disputed.push('account');
      const opts = la.conflict.filter(live);
      if (!account.value && !ambiguous && opts.length > 1) ambiguous = opts;
    } else if (la && live(la.value) && (!ambiguous || ambiguous.includes(la.value))
      && (!account.value || la.confidence > account.confidence)) {
      account = pick(la.value, la.confidence, 'learned');
      ambiguous = null;
    }
  }
  // A guessed release / event must still belong to the (possibly learned) artist.
  for (const [field, list, get, set] of [['release', c.releases, () => release, (v) => { release = v; }], ['event', c.events, () => event, (v) => { event = v; }]]) {
    if (!settled(get())) {
      const lv = learned(field);
      if (lv && lv.conflict) disputed.push(field);
      const row = lv && !lv.conflict && list.find((x) => x.id === lv.value);
      if (row && fits(row) && (!get().value || lv.confidence > get().confidence)) set(pick(lv.value, lv.confidence, 'learned'));
    }
    const cur = list.find((x) => x.id === get().value);
    if (cur && !fits(cur)) set(NONE);
  }

  // A release / event of a known artist, with no artist guessed yet: adopt it (the write model does too).
  if (!account.value && !ambiguous) {
    const via = [release, event].find((g, i) => g.value && _owner(i === 0 ? c.releases : c.events, g.value));
    if (via) account = pick(_owner(via === release ? c.releases : c.events, via.value), via.confidence, via.source);
  }

  let confidence = Math.min(type.confidence, account.value ? account.confidence : 1);
  // A disputed field or a choice between artists is not settled: keep the
  // overall confidence under LOW_CONFIDENCE, so an item added this way gets
  // the 'low-confidence' attention flag instead of looking filed.
  if (disputed.length || ambiguous) confidence = Math.min(confidence, Math.round((W.LOW_CONFIDENCE - 0.05) * 100) / 100);
  const out = { type, account, release, event, date, signature, confidence };
  if (ambiguous) out.ambiguous = ambiguous;
  if (disputed.length) out.disputed = disputed;
  return out;
}

const FIELDS = Object.freeze([['type', 'type'], ['account', 'accountId'], ['release', 'releaseId'], ['event', 'eventId']]);

/**
 * Remember what the person set, so the next file with this signature goes
 * their way. A changed field is recorded as a correction. A kept value (any
 * source, not only a learned one) is recorded too once that signature and
 * field already have rows: it is a vote in the window _learnedValue reads,
 * agreeing with earlier rows or disputing them. So guess_corrections holds
 * confirmations (guessed_value = corrected_value) as well as corrections.
 */
function learn({ signature, guessed = {}, chosen = {} } = {}, ctx = {}) {
  let recorded = 0;
  if (!signature) return { ok: false, recorded };
  for (const [field, key] of FIELDS) {
    if (!Object.hasOwn(chosen, key)) continue;
    const was = guessed[field] && Object.hasOwn(guessed[field], 'value') ? guessed[field].value : guessed[field] ?? null;
    const now = chosen[key] ?? null;
    // A kept value with no history is not news; with history it is a vote.
    if (was === now && !W.recentCorrections({ signature, field, limit: 1 }, ctx).length) continue;
    W.recordCorrection({ signature, field, guessedValue: was, correctedValue: now }, ctx);
    recorded += 1;
  }
  return { ok: true, recorded };
}

module.exports = { guess, learn, signatureOf, norm, LEARNED, candidates: _candidates };
