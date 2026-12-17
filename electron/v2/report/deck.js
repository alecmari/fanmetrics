'use strict';

// ═══════════════════════════════════════════════════════════════════════════
// THE PRESENT DECK SERIALIZER — 2026-09-25 optimize-16 w2b2 (u28).
// DESIGN-1.6 §1.4 Q7 and §5.7 "Present".
//
// buildDeck(db, doc, { accountId, now, releaseWindowDays }) → Deck
//
// Present is ONE ReportDocument (compose.js, preset 'weekly') rendered on a
// 16:9 stage. The stage renderer (renderer/social/screens/present/**) maps each
// slide below to markup and NEVER computes a value: every figure, date, delta,
// ratio, base rate, coverage line, window and per-lane spacing it prints is a
// field of this object. Phrases this file writes are built from fields the
// truth layer already decided —
//   weekly-brief-read-model.js   the week, the ledger (Rule W passports),
//                                cards (usual, jumps, timing notes), coverage;
//   presentation/post-performance the one post "vs usual" rule (§4.6);
//   audience-read-model.js        per-service geography;
//   release_metric_points         a recent release's per-service readings;
//   the composed document         Top songs (catalog momentum), Coming up,
//                                 and every section's honesty payload.
// — and each has a DB-anchored test (tests/opt-w2-u28-deck.test.js).
//
// DECK ORDER (§5.7): cover · the week · release · streaming trend · top songs ·
// best post · followers (one slide per name) · geography · coming up · sources
// and limits. A slide with nothing honest to show is SKIPPED, and its reason
// is printed on the Sources and limits slide; `slides` holds rendered slides
// only, so the count on the stage is the count of slides that exist.
//
// STREAMS (numbers-17, owner ruling 2026-10-12): the streaming slides lead with
// ONE combined figure -- each service's gain over its own dates, added -- and
// the cumulative lifetime across services, each with the per-service breakdown
// (gain, span, data-through date, lifetime) beside it. Spotify's own 7-day
// figure appears only as a labelled cross-check.
//
// NEVER HERE: a change across a source switch, a causal verb, a 0 for a missing
// reading, a wall-clock "as of". Post references use only platform, type,
// date and a quoted caption.
// ═══════════════════════════════════════════════════════════════════════════

const W = require('../read-models/presentation/usual-words');
const U = require('../read-models/presentation/usual');
const { streamServiceLabel } = require('./provenance');
// numbers-17: the shared streaming registry (apple ≡ applemusic; youtube ≠
// youtubemusic) and its one wording of the combined / lifetime lines.
const {
  foldStreamingPlatform, streamingPlatformLabel, streamingPlatformOrder, combinedLine, lifetimeLine, isRoundedService,
} = require('../read-models/presentation/platform-registry');
// 1.6 corrections seam: every stored VALUE this deck draws reads through it.
const { snapshotsFrom, correctedCol, isCorrected } = require('../read-models/_effective-snapshots');

const DECK_VERSION = 1;
const RELEASE_WINDOW_DAYS = 56;          // "a release dated within the last 8 weeks"
const TOP_SONGS = 5;
const GEO_ROWS = 8;
const FOLLOWER_ROW_CAP = 4;              // other accounts in one row of up to 4
const GAP_DAYS = 10;                     // Rule W: readings further apart are a gap
const BARS_RATIO = 20;                   // two bars from zero above this ratio (§5.7)
const CAPTION_CHARS = 90;

const STANDING_LINES = Object.freeze([
  'Posts and streams are placed side by side by date only; nothing here says one caused the other.',
  'Streams add each service’s own gain over its own dates; every service is listed beside the total, and listeners and followers are never added across platforms.',
]);

const EXCLUDED_STATUS = Object.freeze({
  'not-read-recently': 'No recent reading',
  'unconfirmed-drop': 'Count changed; no comparison yet',
  'basis-changed': 'Count changed; no comparison yet',
  'prior-too-old': 'Earlier reading too old to compare',
  'rounded-counts': 'Rounded counts; no weekly change',
  'first-reading': 'First reading; no comparison yet',
  'too-recent': 'Earlier reading too recent to compare',
  'restated': 'Count restated; no comparison yet',
  'no-reading': 'No reading',
});

const MINUS = '−';
const THIN = ' ';
const EN = '–';

// ── small pure helpers ──────────────────────────────────────────────────────

function _day(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}
function _dn(day) {
  const t = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.round(t / 86400000) : null;
}
function _addDays(day, n) {
  const t = Date.parse(day + 'T12:00:00Z');
  return Number.isFinite(t) ? new Date(t + n * 86400000).toISOString().slice(0, 10) : null;
}
function _num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function _ref(day) { const d = _day(day); return d ? Number(d.slice(0, 4)) : null; }

/** "Sep 15–21" · "Aug 24 – Sep 20" (thin-spaced en dash across months). */
function windowText(from, to, refYear) {
  const a = _day(from); const b = _day(to);
  if (!a || !b) return null;
  if (a === b) return W.wDay(b, refYear);
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  const endYear = refYear != null && Number(b.slice(0, 4)) !== refYear ? ', ' + b.slice(0, 4) : '';
  if (!sameYear) return W.wDay(a, null) + ', ' + a.slice(0, 4) + THIN + EN + THIN + W.wDay(b, null) + endYear;
  if (a.slice(0, 7) === b.slice(0, 7)) return W.wDay(a, Number(a.slice(0, 4))) + EN + Number(b.slice(8, 10)) + endYear;
  return W.wDay(a, Number(a.slice(0, 4))) + THIN + EN + THIN + W.wDay(b, Number(b.slice(0, 4))) + endYear;
}

/** One decimal; "under 0.1%" below 0.05% (§4.2 fmtPct, stage wording). */
function pctText(p, { rounded = false } = {}) {
  const v = _num(p);
  if (v == null) return null;
  const a = Math.abs(v);
  if (rounded) return (a < 0.5 ? 'under 1' : String(Math.round(a))) + '%';
  if (a < 0.05) return 'under 0.1%';
  return a.toFixed(1) + '%';
}

function _count(n) { return W.wCount(n); }
function _abs(n) { const v = _num(n); return v == null ? null : W.wCount(Math.abs(v)); }

function _caption(s) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return t.length > CAPTION_CHARS ? t.slice(0, CAPTION_CHARS - 1).trimEnd() + '…' : t;
}

function _platformName(k) { return W.platformName(k) || String(k || ''); }
/** A stream figure's service name (the catalog's youtube counter is YouTube Music). */
function _streamName(k) { return streamServiceLabel(k) || _platformName(k); }

// ── Rule W passport → tile phrases ──────────────────────────────────────────

/**
 * exactWords(passport) → "exact" · "rounded by YouTube (nearest 10)" ·
 * "precision not recorded". §10: unknown precision never reads as exact.
 */
function exactWords(p) {
  const e = p && p.exact ? p.exact : {};
  if (e.mark === 'rounded') {
    return 'rounded by ' + _platformName(p.whose && p.whose.platform)
      + (e.step ? ' (nearest ' + _count(e.step) + ')' : '');
  }
  if (e.mark === 'partial') return 'partial sample';
  if (e.mark === 'standin') return 'stand-in';
  if (e.precisionRecorded === true) return 'exact';
  return 'precision not recorded';
}

/**
 * deltaFrom(passport) → { dir, text } for the stage's delta line:
 *   { dir:'up', text:'Up 362 (16.5%) since Sep 12 · 8 days earlier' }
 * dir ∈ up | down | flat | null (null = not comparable / no history).
 */
function deltaFrom(p, { vsText = null } = {}) {
  const c = p && p.compare ? p.compare : null;
  if (!c || !c.from || !c.to || c.delta == null) {
    const t = vsText || 'Not enough history yet';
    return { dir: null, text: t, head: t, basis: null, span: null, pct: null, fromDate: null, days: null };
  }
  if (c.reason) {
    const t = vsText || 'Not comparable';
    return { dir: null, text: t, head: t, basis: null, span: null, pct: null, fromDate: null, days: null };
  }
  const rounded = !!(p.exact && p.exact.mark === 'rounded');
  const ry = _ref(c.to.date);
  const dayWord = c.days + (c.days === 1 ? ' day' : ' days');
  const since = 'since ' + W.wDay(c.from.date, ry) + ' \u00b7 ' + dayWord + ' earlier';
  const span = 'over ' + dayWord;
  const d = Math.round(c.delta);
  if (d === 0 || (rounded && p.exact.step && Math.abs(d) < p.exact.step)) {
    const head = rounded ? 'No measurable change' : 'No change';
    return { dir: 'flat', text: head + ' ' + since, head, basis: since, span, pct: 0, fromDate: c.from.date, days: c.days };
  }
  const small = Math.abs(_num(c.from.n) || 0) < 100;
  const pt = small ? null : pctText(c.pct, { rounded });
  const approx = rounded ? '\u2248' + THIN : '';
  const pctPart = pt ? ' (' + (rounded ? '\u2248' + THIN : '') + pt + ')' : '';
  const head = (d > 0 ? 'Up ' : 'Down ') + approx + _abs(d) + pctPart;
  // `text` is the one-line form (§5.7: "▲ Up 362 (16.5%) since Sep 12 ·
  // 8 days earlier"); `head` + `basis` are the same words split for a narrow
  // tile, and `span` the basis once the date is already in the headline.
  return { dir: d > 0 ? 'up' : 'down', text: head + ' ' + since, head, basis: since, span, pct: _num(c.pct), fromDate: c.from.date, days: c.days };
}

/** "[what it counts] · [as of date] · [exact/rounded]" — one passport grammar. */
function passportLine(p) {
  const whose = p && p.whose ? p.whose : {};
  const noun = p && p.metric ? (p.metric.noun || p.metric.kind) : '';
  const who = whose.handle && whose.scope === 'account' ? ' on @' + String(whose.handle).replace(/^@/, '') : '';
  const what = _platformName(whose.platform) + ' ' + noun + who;
  const asOfDay = p && p.asOf ? _day(p.asOf.dataDate) : null;
  const asOf = asOfDay ? (p.period && p.period.kind === 'window' ? 'through ' : 'as of ') + W.wDay(asOfDay, _ref(asOfDay)) : 'date not recorded';
  return [what.trim(), asOf, exactWords(p)].join(' · ');
}

/**
 * usualMarker(passport) → where this week's change sits against the usual
 * week (deck-17 P2), as positions the stage only places:
 *   { fromPct, toPct, bands, zeroPct, atPct, verdict, verdictText, rangeText }
 * ONE RULE per measure: the verdict is the usual.js judge's own (passport
 * compare.unusual, the same judgement that picks the week's movers and sets
 * the Followers board chip), and the shaded band is the usual zone probed from
 * that same judge, so the dot sits outside every band exactly when the chip
 * says Above / Below usual. Every number is the passport's own.
 * null when the change is not comparable, there are too few weeks for a usual,
 * or the judge has no verdict (never invented).
 */
function usualMarker(p) {
  const c = p && p.compare ? p.compare : null;
  const u = c && c.usual ? c.usual : null;
  if (!c || c.reason === 'too_little_history' || (c.reason && c.reason !== 'within_rounding')) return null;
  if (!u || _num(u.median) == null || _num(u.lo) == null || _num(u.hi) == null || _num(c.perWeek) == null) return null;
  if (typeof c.unusual !== 'boolean') return null;
  const lo = Math.min(u.lo, u.hi);
  const hi = Math.max(u.lo, u.hi);
  const at = c.perWeek;
  const med = u.median;
  const min = Math.min(lo, at, 0, med);
  const max = Math.max(hi, at, 0, med);
  const pad = (max - min) * 0.1 || 1;
  const d0 = min - pad;
  const d1 = max + pad;
  const pos = (v) => Math.round(((Math.max(d0, Math.min(d1, v)) - d0) / (d1 - d0)) * 1000) / 10;
  const verdict = c.unusual ? (at > med ? 'above' : 'below') : 'within';
  // The usual zone: the stretches of the scale the judge reads as not unusual.
  let zones = [{ lo, hi }];
  if (_num(u.mad) != null) {
    const kind = u.kind || 'audience';
    const nv = c.to && _num(c.to.n) != null ? c.to.n : null;
    const step = (p.exact && _num(p.exact.step)) || 0;
    const usualIn = { ok: true, kind, median: med, mad: u.mad, step: _num(u.step) || 0 };
    const inside = (x) => {
      const j = U.judge({ ok: true, kind, perWeek: x, perWeekLo: x, perWeekHi: x, new: { value: nv, step } }, usualIn);
      return !(j && j.known && j.unusual);
    };
    const N = 200;
    zones = [];
    let s0 = null;
    for (let i = 0; i <= N; i += 1) {
      const x = d0 + (d1 - d0) * i / N;
      if (inside(x)) { if (s0 == null) s0 = x; } else if (s0 != null) { zones.push({ lo: s0, hi: d0 + (d1 - d0) * (i - 1) / N }); s0 = null; }
    }
    if (s0 != null) zones.push({ lo: s0, hi: d1 });
  }
  const bands = zones.map((z) => ({ fromPct: pos(z.lo), toPct: pos(z.hi) })).filter((b) => b.toPct - b.fromPct > 0.2);
  const rounded = !!(p.exact && p.exact.mark === 'rounded');
  const ap = rounded ? '\u2248' + THIN : '';
  return {
    fromPct: bands.length ? Math.min(...bands.map((b) => b.fromPct)) : pos(med),
    toPct: bands.length ? Math.max(...bands.map((b) => b.toPct)) : pos(med),
    bands,
    zeroPct: pos(0), atPct: pos(at),
    verdict,
    verdictText: verdict === 'above' ? 'Above usual' : verdict === 'below' ? 'Below usual' : 'Usual',
    // The Followers board's own words for the same usual (deck-followers usualText).
    rangeText: 'Usual week: ' + ap + W.wSigned(Math.round(med)) + ' (last ' + (_num(u.k) || 0) + ' weeks, '
      + ap + W.wSigned(Math.round(lo)) + ' to ' + ap + W.wSigned(Math.round(hi)) + ').',
  };
}

function tileFrom(row, { role }) {
  if (!row || !row.passport) return null;
  const p = row.passport;
  const delta = deltaFrom(p, { vsText: row.vsText });
  const rounded = !!(p.exact && p.exact.mark === 'rounded');
  const pr = delta.pct == null ? null : pctText(delta.pct, { rounded });
  return {
    role,
    key: row.key,
    label: row.label || null,
    value: _num(row.latest),
    noun: p.metric ? (p.metric.noun || p.metric.kind || null) : null,
    valueText: row.latestText || null,
    platform: p.whose ? p.whose.platform || null : null,
    passportLine: passportLine(p),
    delta,
    // Roster overview: % change with its value and basis (§5.7 Roster mode).
    pctText: delta.dir === 'up' || delta.dir === 'down'
      ? (delta.dir === 'up' ? '+' : MINUS) + (pr || '') : (delta.dir === 'flat' ? '0%' : null),
    underTenth: pr === 'under 0.1%',
    unusual: !!row.unusual,
    accountKey: (p.whose && p.whose.accountKey) || (typeof row.key === 'string' && row.key.startsWith('social:') ? row.key.slice(7) : null),
    rounded,
    step: p.exact && _num(p.exact.step) ? p.exact.step : 0,
    switchAt: p.compare && p.compare.switchDate ? _day(p.compare.switchDate) : null,
    asOf: _day(p.asOf && p.asOf.dataDate),
    readings: p.compare && p.compare.basisLabel ? p.compare.basisLabel : null,
    // deck-17 P2: the window the change is over ("7 days", "9 days"), the same
    // words on the week slide, the roster and every drill-down; and where it
    // sits against the usual range (a marker, not a paragraph).
    windowText: delta.days != null ? delta.days + (delta.days === 1 ? ' day' : ' days') : null,
    marker: usualMarker(p),
  };
}

// ── individual slides ───────────────────────────────────────────────────────

function _ledger(brief, key) {
  return (Array.isArray(brief && brief.ledger) ? brief.ledger : []).find((l) => l && l.key === key) || null;
}

function _socialRows(brief) {
  return (Array.isArray(brief && brief.ledger) ? brief.ledger : [])
    .filter((l) => l && typeof l.key === 'string' && l.key.startsWith('social:') && l.passport);
}

/** The lead social account: the largest audience under the primary name. */
function leadSocial(brief) {
  const rows = _socialRows(brief).filter((r) => r.primary !== false && _num(r.latest) != null);
  rows.sort((a, b) => (b.latest - a.latest) || a.key.localeCompare(b.key));
  return rows[0] || null;
}

/** The stored 28-day streams gauge (only a stored 28-day label may say 28 days). */
function streams28(brief) {
  return (Array.isArray(brief && brief.ledger) ? brief.ledger : []).find((l) => l && l.passport
    && l.passport.period && l.passport.period.kind === 'window' && l.passport.period.days === 28
    && l.passport.period.recorded === true) || null;
}

function _cardSubject(card, brief, { withHandle = false } = {}) {
  const k = card && card.kicker ? card.kicker : {};
  if (card.kind === 'post') {
    return 'a ' + (k.platformName || _platformName(card.platform)) + ' ' + ((card.post && card.post.typeWord) || 'post');
  }
  if (card.kind === 'release') {
    const m = /"([^"]+)"/.exec(String(card.headline || ''));
    return (m ? '\u201c' + m[1] + '\u201d' : 'a song') + ' on ' + (k.platformName || _platformName(card.platform));
  }
  const led = (Array.isArray(brief.ledger) ? brief.ledger : []).find((l) => l && l.key === 'social:' + card.accountKey);
  if (led && led.passport && led.passport.metric) {
    const whose = led.passport.whose || {};
    return _platformName(whose.platform) + ' ' + led.passport.metric.noun
      + (withHandle && whose.handle ? ' on @' + String(whose.handle).replace(/^@/, '') : '');
  }
  return (k.platformName || _platformName(card.platform)) + (k.account ? ' ' + k.account : '');
}

function _listWords(items) {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return items[0] + ' and ' + items[1];
  return items.slice(0, -1).join(', ') + ', and ' + items[items.length - 1];
}

const HEADLINE_NAMES = 3;

/** "Moved more than usual: …" — names the movers without restating tile
 *  figures; at most three names, the rest counted ("and 5 more"). A handle is
 *  added only when two named accounts share a platform and noun. */
function weekHeadline(brief) {
  const cards = Array.isArray(brief && brief.cards) ? brief.cards : [];
  if (!cards.length) return 'A steady week: nothing moved more than usual.';
  let names = cards.map((c) => _cardSubject(c, brief));
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  if (dup.length) names = cards.map((c, i) => (dup.includes(names[i]) ? _cardSubject(c, brief, { withHandle: true }) : names[i]));
  const total = Math.max(_num(brief.whatChanged && brief.whatChanged.total) || 0, cards.length);
  const shown = names.slice(0, HEADLINE_NAMES);
  const rest = total - shown.length;
  const list = rest > 0 ? shown.join(', ') + ' and ' + rest + ' more' : _listWords(shown);
  return 'Moved more than usual: ' + list + '.';
}

/** "Readings compared: social profiles Sep 14 → Sep 21 · 7 days; Spotify Sep 12 → Sep 20 · 8 days". */
function lanesLine(brief) {
  const lanes = [];
  const push = (label, row) => {
    const b = row && row.passport && row.passport.compare ? row.passport.compare.basisLabel : null;
    if (b && !lanes.some((l) => l.label === label)) lanes.push({ label, basis: b });
  };
  const social = _socialRows(brief).filter((r) => r.passport.compare && r.passport.compare.basisLabel);
  if (social.length) {
    const counts = new Map();
    for (const r of social) counts.set(r.passport.compare.basisLabel, (counts.get(r.passport.compare.basisLabel) || 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    lanes.push({ label: 'Social profiles', basis: top });
  }
  push('Spotify', _ledger(brief, 'spotify_ml'));
  push('Apple Music', _ledger(brief, 'apple_plays_28d'));
  if (!lanes.length) return { text: null, lanes: [] };
  return { text: 'Readings compared: ' + lanes.map((l) => l.label + ' ' + l.basis).join('; '), lanes };
}

function coverageLine(brief) {
  const s = brief && brief.coverage && brief.coverage.summary ? brief.coverage.summary : null;
  if (!s || !s.text) return null;
  const warn = (_num(s.needCapture) || 0) > 0 || (_num(s.stopped) || 0) > 0;
  // deck-17 P2: a few-word chip ("4 current · 14 need a capture") for the
  // stage; the full sentence (`text`) sits behind its info mark.
  const chip = [
    _num(s.current) != null ? s.current + ' current' : null,
    (_num(s.needCapture) || 0) > 0 ? s.needCapture + ' need a capture' : null,
    (_num(s.stopped) || 0) > 0 ? s.stopped + ' stopped' : null,
  ].filter(Boolean).join(' \u00b7 ');
  return { text: s.text, status: warn ? 'partial' : 'complete', chip: chip || (warn ? 'Partial coverage' : 'Full coverage') };
}

function slideCover(brief, ctx) {
  const m = brief.masthead || {};
  const through = brief.coverage && brief.coverage.summary ? brief.coverage.summary.through : null;
  const end = _day(m.endDate);
  const ry = _ref(end);
  const stale = _num(m.ageDays) != null && m.ageDays > 14;
  let line;
  if (stale && end) line = 'Last capture ' + W.wDay(end, ry) + ' · ' + (m.ageText || (m.ageDays + ' days ago'));
  else {
    const tw = through && through.from && through.to ? windowText(through.from, through.to, ry) : null;
    line = [tw ? 'Sources through ' + tw : null, end ? 'captured ' + W.wDay(end, ry) : null].filter(Boolean).join(' · ');
  }
  return {
    key: 'cover', kind: 'cover', title: 'Cover',
    kicker: 'Weekly sweep',
    artistName: m.artist || ctx.artistName || '',
    periodText: brief.week ? windowText(brief.week.from, brief.week.to, ry) : null,
    sourcesLine: line || null,
    stale,
  };
}

/** "+1,324" / "−40" for a gain (null stays null — absent is not zero). */
function _signed(n) { return _num(n) == null ? null : W.wSigned(n); }

/** "≈ +200" when the figure rests on a display-rounded service (YouTube Music), else "+200". */
function _signedApprox(n, rounded) {
  const t = _signed(n);
  return t != null && rounded ? '\u2248' + THIN + t : t;
}

/** A count with "≈" when it holds a rounded service's figure (a lifetime). */
function _countApprox(n, rounded) {
  const t = _num(n) != null ? _count(n) : null;
  return t != null && rounded ? '\u2248' + THIN + t : t;
}

/** "7 days" | "over 9 days" — the span a gain covers, always stated. */
function _spanText(days) {
  if (!Number.isInteger(days) || days <= 0) return null;
  return days === 7 ? '7 days' : 'over ' + days + (days === 1 ? ' day' : ' days');
}

/** "7 days" | "over 9 days" | "over 7–9 days" from a breakdown row's span fields. */
function _rowSpanText(b) {
  const lo = Number.isInteger(b.spanMinDays) ? b.spanMinDays : b.spanDays;
  const hi = Number.isInteger(b.spanMaxDays) ? b.spanMaxDays : b.spanDays;
  if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
  return lo === hi ? _spanText(lo) : 'over ' + lo + EN + hi + ' days';
}

/** "≈ +1,030 per 7 days" when any span is not 7 days (a rate, ours). */
function _perWeekText(gain, perWeek, lo, hi) {
  if ((lo === 7 && hi === 7) || _num(perWeek) == null || _num(gain) == null) return null;
  return '\u2248 ' + W.wSigned(Math.round(perWeek)) + ' per 7 days';
}

/** One service row from a combined.breakdown entry. */
function _serviceRow(b, ref) {
  const key = foldStreamingPlatform(b.platform);
  const name = _streamName(key);
  const included = b.included !== false && _num(b.gain) != null;
  const through = _day(b.dataThrough);
  const span = included ? _rowSpanText(b) : null;
  return {
    platform: key,
    name,
    included,
    valueText: included ? _signedApprox(b.gain, isRoundedService(key) || isRoundedService(b.platform)) : '—',
    gain: included ? b.gain : null,
    dir: !included ? 'none' : b.gain > 0 ? 'up' : b.gain < 0 ? 'down' : 'flat',
    spanDays: included && Number.isInteger(b.spanDays) ? b.spanDays : null,
    spanMinDays: included && Number.isInteger(b.spanMinDays) ? b.spanMinDays : null,
    spanMaxDays: included && Number.isInteger(b.spanMaxDays) ? b.spanMaxDays : null,
    spanText: span,
    perWeekText: included ? _perWeekText(b.gain, b.perWeek, Number.isInteger(b.spanMinDays) ? b.spanMinDays : b.spanDays, Number.isInteger(b.spanMaxDays) ? b.spanMaxDays : b.spanDays) : null,
    lifetime: _num(b.lifetime),
    // A rounded service (YouTube Music) has no weekly change (D14) but its
    // lifetime still shows, and it is a rounded figure: "≈ 1,200".
    lifetimeText: _countApprox(b.lifetime, isRoundedService(key) || isRoundedService(b.platform)),
    dataThrough: through,
    throughText: through ? 'through ' + W.wDay(through, ref) : null,
    basisText: included ? (windowText(_day(b.fromDate), _day(b.toDate), _ref(_day(b.toDate))) || '') : (through ? 'Last data ' + W.wDay(through, ref) : ''),
    statusText: included
      ? 'New ' + (key === 'applemusic' ? 'plays' : 'streams') + ' between readings'
      : (EXCLUDED_STATUS[b.excludedReason] || 'No comparison yet'),
  };
}

/** Spotify's own 7-day figure as a labelled cross-check (never a gain). */
function _spotifyCheck(weekly) {
  const p = ((weekly && weekly.perPlatform) || []).find((x) => x && x.spotifyOwn7d && _num(x.spotifyOwn7d.value) != null);
  if (!p) return null;
  const o = p.spotifyOwn7d;
  const day = _day(o.day);
  return {
    value: o.value,
    label: o.label || 'Spotify\u2019s own 7-day figure',
    text: (o.label || 'Spotify\u2019s own 7-day figure') + ': ' + _count(o.value) + (day ? ' (through ' + W.wDay(day, _ref(day)) + ')' : '')
      + ' \u2014 a cross-check, not part of the total above.',
  };
}

function slideStreaming(doc) {
  const sec = (doc.sections || []).find((s) => s.sectionId === 'streaming.catalog-momentum');
  const split = sec && (sec.blocks || []).find((b) => b.kind === 'catalog-platform-splits');
  const weekly = split && split.data && split.data.weekly;
  const c = weekly && weekly.combined;
  if (!c) return { skip: 'No comparable streaming readings by platform.' };
  const through = _day(c.dataThroughRange && c.dataThroughRange.to) || _day(c.lifetime && c.lifetime.dataThroughTo);
  const ref = _ref(through);
  const rows = (Array.isArray(c.breakdown) ? c.breakdown : []).map((b) => _serviceRow(b, ref));
  if (!rows.length) return { skip: 'No streaming readings by platform.' };
  const line = combinedLine(c);
  const lifeLine = lifetimeLine(c.lifetime);
  const gainFig = _num(c.gain);
  const perWeekText = gainFig != null && c.spanRange ? _perWeekText(c.gain, c.perWeek, c.spanRange.min, c.spanRange.max) : null;
  return {
    key: 'streaming-platforms', kind: 'streaming-platforms',
    title: 'Streaming across all platforms',
    headline: gainFig != null && line ? 'We got ' + line + (perWeekText ? ' (' + perWeekText + ')' : '') : 'Streaming across all platforms',
    // THE COMBINED FIGURE and THE CUMULATIVE TOTAL, each with its own wording.
    combined: {
      figure: gainFig,
      valueText: _signedApprox(gainFig, (Array.isArray(c.breakdown) ? c.breakdown : []).some((b) => b && b.included !== false && _num(b.gain) != null && isRoundedService(b.platform)) || /^\u2248/.test(line || '')),
      line: line || null,
      perWeekText,
      coverageText: c.coverage ? (c.coverage.n === c.coverage.of ? 'across ' + c.coverage.of + (c.coverage.of === 1 ? ' service' : ' services') : 'across ' + c.coverage.n + ' of ' + c.coverage.of + ' services') : null,
      spanText: c.spanRange ? (c.spanRange.min === c.spanRange.max ? _spanText(c.spanRange.min) : 'over ' + c.spanRange.min + EN + c.spanRange.max + ' days') : null,
      everySpanIsWindow: !!c.everySpanIsWindow,
      whyNone: gainFig == null ? 'No service has an earlier reading to compare with yet, so there is no gain to add up.' : null,
    },
    lifetime: c.lifetime && _num(c.lifetime.value) != null
      ? { figure: c.lifetime.value, valueText: _countApprox(c.lifetime.value, (Array.isArray(c.lifetime.platforms) ? c.lifetime.platforms : []).some((k) => isRoundedService(k && typeof k === 'object' ? k.platform : k))), line: lifeLine || null }
      : null,
    spotifyCheck: _spotifyCheck(weekly),
    rows,
    note: 'The total adds each service’s gain over its own dates; every service is listed with its span and the date its reading runs to.',
  };
}

function slidesTopSongs(doc) {
  const sec = (doc.sections || []).find((s) => s.sectionId === 'streaming.catalog-momentum');
  const table = sec && (sec.blocks || []).find((b) => b.kind === 'table');
  const items = table && Array.isArray(table.data) ? table.data : [];
  // A rounded service (YouTube Music) has no weekly change (D14): no ranking of its own.
  const keys = new Set(items.flatMap((r) => ((r.weekly && r.weekly.perPlatform) || []).map((p) => foldStreamingPlatform(p.platform)))
    .filter((k) => !isRoundedService(k)));
  // The combined ranking leads; each service's own ranking follows.
  const out = [slideTopSongs(doc, null)];
  // Registry order (Spotify first), so the deck's slide order never depends on
  // which service a read happened to list first.
  for (const key of [...keys].sort((a, b) => streamingPlatformOrder(a) - streamingPlatformOrder(b) || (a < b ? -1 : 1))) out.push(slideTopSongs(doc, key));
  return out.filter((s) => !s.skip);
}

function slideWeek(brief) {
  const ml = _ledger(brief, 'spotify_ml');
  const s28 = streams28(brief);
  const lead = leadSocial(brief);
  const tiles = [
    ml ? tileFrom(ml, { role: 'listeners' }) : null,
    s28 ? tileFrom(s28, { role: 'streams28' }) : null,
    lead ? tileFrom(lead, { role: 'social' }) : null,
  ].filter(Boolean);
  const lanes = lanesLine(brief);
  const cards = Array.isArray(brief && brief.cards) ? brief.cards : [];
  const MOVERS_SHOWN = 6;
  // Under "Moved more than usual" only a mover judged above or below its usual
  // range, with its own figure, is shown: a "Usual" one, one with no verdict,
  // or one with no figure (a song card) is not a mover on this slide.
  const movers = cards.map((c) => {
    const led = c && c.accountKey
      ? _socialRows(brief).find((l) => l.key === 'social:' + c.accountKey) : null;
    const t = led ? tileFrom(led, { role: 'social' }) : null;
    const comparable = t && (t.delta.dir === 'up' || t.delta.dir === 'down');
    return {
      platform: c.platform || (c.kicker && c.kicker.platform) || null,
      kind: c.kind || null,
      accountKey: c.kind === 'release' || c.kind === 'post' ? null : (c.accountKey || null),
      label: _cardSubject(c, brief),
      // The mover's own change, over its own window, and where it sits
      // against the usual range.
      pctText: comparable ? t.pctText : null,
      dir: comparable ? t.delta.dir : null,
      windowText: comparable ? t.windowText : null,
      verdict: t && t.marker ? t.marker.verdict : null,
      verdictText: t && t.marker ? t.marker.verdictText : null,
    };
  }).filter((m) => (m.verdict === 'above' || m.verdict === 'below') && m.pctText);
  return {
    key: 'week', kind: 'week', title: 'The week',
    // deck-17 P2: the stage headline is a few words; the long sentence
    // (`fullHeadline`) names the movers for the report and the info mark.
    headline: movers.length ? 'Moved more than usual' : 'A steady week',
    fullHeadline: weekHeadline(brief),
    // The movers as logos + a short name + figure each; the rest are counted.
    movers: movers.slice(0, MOVERS_SHOWN),
    moversMore: Math.max(0, movers.length - MOVERS_SHOWN),
    // Said on the stage when no mover qualifies.
    calmText: movers.length ? null : 'Nothing moved outside the usual range',
    lanesLine: lanes.text,
    coverage: coverageLine(brief),
    tiles,
    missingTiles: [
      ml ? null : 'Spotify monthly listeners: not captured for this artist.',
      s28 ? null : 'Streams, last 28 days: no 28-day streams figure is stored for this artist.',
      lead ? null : 'Followers: no social account has a reading this week.',
    ].filter(Boolean),
  };
}

/** Service name for a release slide: YouTube (video) only when YouTube Music is a separate row. */
function _nameIn(key, keys) {
  return key === 'youtube' && keys.has('youtubemusic') ? 'YouTube' : _streamName(key);
}

/** "+1 stream" / "+1,324 streams". */
function _streamsWord(n) { return Math.abs(Math.round(n)) === 1 ? 'stream' : 'streams'; }

/**
 * Release (conditional): the newest release dated within the last 8 weeks of
 * the week's end. The combined figure and every service's own window come from
 * the ONE shared definition (weekly-streams.weeklyStreamsChange over this
 * release's lanes, platform keys folded exactly as the catalog read model
 * folds them), so the slide, the catalog and the menu bar agree on what is
 * stale, restated or a first reading. The per-service weekly bars are drawn
 * from the same normalized readings. A lower reading (a restatement) is never
 * shown as a loss.
 */
function slideRelease(db, brief, ctx, opts) {
  const end = _day(brief.week && brief.week.to);
  if (!db || !end) return { skip: 'No capture date to measure a release against.' };
  const windowDays = Number.isInteger(opts.releaseWindowDays) ? opts.releaseWindowDays : RELEASE_WINDOW_DAYS;
  const from = _addDays(end, -windowDays);
  let rel = null;
  try {
    rel = db.prepare(`
      SELECT id, title, release_type, release_date FROM releases
       WHERE account_id = ? AND release_date IS NOT NULL
         AND substr(release_date, 1, 10) >= ? AND substr(release_date, 1, 10) <= ?
         AND title NOT LIKE '% - Single'
       ORDER BY release_date DESC, title ASC LIMIT 1`).get(ctx.accountId, from, end);
  } catch (_) { rel = null; }
  if (!rel) {
    let newest = null;
    try {
      newest = db.prepare(`SELECT title, release_date FROM releases WHERE account_id = ? AND release_date IS NOT NULL
        AND substr(release_date, 1, 10) <= ? ORDER BY release_date DESC LIMIT 1`).get(ctx.accountId, end);
    } catch (_) { newest = null; }
    const ry = _ref(end);
    return {
      skip: 'Release: nothing was released in the 8 weeks to ' + W.wDay(end, ry)
        + (newest ? ' (the newest is “' + newest.title + '”, ' + W.wDay(_day(newest.release_date), ry) + ')' : '') + '.',
    };
  }
  const relDay = _day(rel.release_date);
  const ry = _ref(end);
  const DRM = require('../read-models/discography-read-model');
  const WS = require('../read-models/presentation/weekly-streams');
  let rows = [];
  const sqlFull = `SELECT release_id, platform_key, captured_at, streams, source, payload_json
      FROM release_metric_points
      WHERE release_id = ? AND streams IS NOT NULL AND substr(captured_at, 1, 10) <= ?
      ORDER BY captured_at ASC`;
  try {
    rows = DRM._aliasMetricPlatformKeys(db.prepare(sqlFull).all(rel.id, end));
  } catch (_) {
    // A bare table without the provenance columns still carries the readings.
    try {
      rows = DRM._aliasMetricPlatformKeys(db.prepare(`SELECT release_id, platform_key, captured_at, streams
        FROM release_metric_points WHERE release_id = ? AND streams IS NOT NULL AND substr(captured_at, 1, 10) <= ?
        ORDER BY captured_at ASC`).all(rel.id, end));
    } catch (_e) { rows = []; }
  }
  let weekly = null;
  let lanes = [];
  try {
    const verdicts = DRM._accountAppleVerdicts(db, ctx.accountId, end);
    const points = DRM._normalizeStreams(rows, { appleVerdicts: verdicts });
    lanes = WS.lanesFromPoints(points, rel.id);
    weekly = WS.weeklyStreamsChange(lanes, { windowDays: 7, endDay: end, owners: [rel.id] });
  } catch (_) { weekly = null; }
  if (!weekly || !lanes.length) {
    return { skip: 'Release: “' + rel.title + '” has no per-service readings a week apart yet.' };
  }
  const E = _dn(end);
  const weeks = 8;
  const ppByKey = new Map((weekly.perPlatform || []).map((x) => [x.platform, x]));
  const keySet = new Set(lanes.map((l) => l.platform));
  const services = [];
  for (const lane of lanes) {
    const pk = lane.platform;
    if (isRoundedService(pk)) {
      // D14: a service that rounds its counts has no weekly change, so its
      // panel has no weekly bars and no weekly figure; it says why and keeps
      // its lifetime (≈, a rounded figure).
      const pp = ppByKey.get(pk) || {};
      if (services.some((s) => s.platform === pk)) continue;
      const life = _num(pp.lifetime);
      services.push({
        platform: pk,
        name: _nameIn(pk, keySet),
        lifetime: life,
        lifetimeThrough: pp.dataThrough || null,
        lastGain: null,
        lastSpanDays: null,
        bars: [],
        lastValueText: null,
        lastText: (life != null ? _countApprox(life, true) + ' ' + _streamsWord(life) + ' in total; ' : '')
          + 'the service rounds its counts, so a weekly change is not measurable',
        excludedReason: 'rounded-counts',
      });
      continue;
    }
    const dayMap = new Map(lane.readings.map((r) => [r.day, r.value]));
    const days = [...dayMap.keys()].sort();
    const anchor = (target) => {
      let best = null;
      for (const d of days) {
        const dist = Math.abs(_dn(d) - target);
        if (dist <= 3 && _dn(d) <= E && (!best || dist < best.dist || (dist === best.dist && d > best.day))) best = { day: d, dist };
      }
      return best ? best.day : null;
    };
    const anchors = [];
    for (let k = weeks; k >= 0; k -= 1) anchors.push(anchor(E - 7 * k));
    const bars = [];
    for (let i = 1; i < anchors.length; i += 1) {
      const a = anchors[i - 1]; const b = anchors[i];
      const weekEnd = _addDays(end, -7 * (anchors.length - 1 - i));
      if (!a || !b || a === b) { bars.push({ weekEnd, gain: null, from: a, to: b, reason: 'no_readings' }); continue; }
      const g = dayMap.get(b) - dayMap.get(a);
      bars.push(g < 0 ? { weekEnd, gain: null, from: a, to: b, reason: 'restated' } : { weekEnd, gain: g, from: a, to: b, reason: null });
    }
    if (!bars.some((x) => x.gain != null)) continue;
    const pp = ppByKey.get(pk) || {};
    const included = _num(pp.gain) != null && !pp.stale;
    const lo = Number.isInteger(pp.spanMinDays) ? pp.spanMinDays : pp.spanDays;
    const hi = Number.isInteger(pp.spanMaxDays) ? pp.spanMaxDays : pp.spanDays;
    const perWeekText = included ? _perWeekText(pp.gain, pp.perWeek, lo, hi) : null;
    services.push({
      platform: pk,
      name: _nameIn(pk, keySet),
      lifetime: _num(pp.lifetime),
      lifetimeThrough: pp.dataThrough || null,
      lastGain: included ? pp.gain : null,
      lastSpanDays: included && Number.isInteger(pp.spanDays) ? pp.spanDays : null,
      bars: bars.filter((x) => _dn(x.weekEnd) >= _dn(relDay)),
      lastValueText: included ? W.wSigned(pp.gain) : null,
      lastText: included
        ? W.wSigned(pp.gain) + ' ' + _streamsWord(pp.gain) + ', ' + W.wDay(_day(pp.fromDate), ry) + ' → ' + W.wDay(_day(pp.toDate), ry)
          + (perWeekText ? ' (' + perWeekText + ')' : '')
        : (pp.stale ? 'No reading in the latest week' : 'No comparable reading in the latest week'),
    });
  }
  services.sort((a, b) => a.name.localeCompare(b.name));
  if (!services.length) {
    return { skip: 'Release: “' + rel.title + '” has no per-service readings a week apart yet.' };
  }
  const since = E - _dn(relDay);
  // The combined figures are the shared definition's own object: gain (each
  // service over its own dates, a stale service left out and named), lifetime,
  // coverage and the span range.
  const c = weekly.combined || {};
  const lt = weekly.lifetimeTotal || c.lifetime || null;
  const hasGain = _num(c.gain) != null;
  const bd = (Array.isArray(c.breakdown) ? c.breakdown : []).map((x) => {
    const key = foldStreamingPlatform(x.platform);
    const inc = x.included !== false && _num(x.gain) != null;
    const lo = Number.isInteger(x.spanMinDays) ? x.spanMinDays : x.spanDays;
    const hi = Number.isInteger(x.spanMaxDays) ? x.spanMaxDays : x.spanDays;
    return {
      platform: key, name: _nameIn(key, keySet), gain: inc ? x.gain : null,
      spanDays: inc && Number.isInteger(x.spanDays) ? x.spanDays : null,
      perWeekText: inc ? _perWeekText(x.gain, x.perWeek, lo, hi) : null,
      included: inc, excludedReason: inc ? null : (x.excludedReason || null),
      lifetime: _num(x.lifetime), dataThrough: x.dataThrough || null,
    };
  }).sort((a, b) => streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform));
  const spanLo = c.spanRange ? c.spanRange.min : null;
  const spanHi = c.spanRange ? c.spanRange.max : null;
  const combined = {
    gain: hasGain ? c.gain : null,
    valueText: hasGain ? W.wSigned(c.gain) : null,
    line: hasGain ? combinedLine(c) : null,
    perWeekText: hasGain ? _perWeekText(c.gain, c.perWeek, spanLo, spanHi) : null,
    lifetime: lt && _num(lt.value) != null ? lt.value : null,
    lifetimeLine: lt && _num(lt.value) != null ? lifetimeLine(lt) : null,
    // Every service with a reading, named: its own gain (or why none), span,
    // lifetime and the day each runs to. Services with no bars still appear.
    breakdown: bd,
    spotifyCheck: _spotifyCheck(weekly),
  };
  return {
    key: 'release', kind: 'release', title: 'Release',
    releaseId: rel.id,
    name: rel.title,
    dateText: W.wDay(relDay, ry),
    daysSinceText: since + (since === 1 ? ' day' : ' days') + ' since release, to ' + W.wDay(end, ry),
    headline: '“' + rel.title + '”: ' + (combined.line ? 'we got ' + combined.line + (combined.perWeekText ? ' (' + combined.perWeekText + ')' : '') + '. ' : '') + 'Weekly gains, service by service',
    services,
    combined,
    weeksText: 'Weeks ending ' + windowText(_addDays(end, -7 * (weeks - 1)), end, ry),
    note: 'Each service is its own chart, listed under the combined total; a hatched week had no reading.',
  };
}

function slideTrend(brief, db = null, ctx = {}) {
  const ml = _ledger(brief, 'spotify_ml');
  const series = ml ? _seriesPoints(db, ctx, { platformKey: 'spotify', column: 'monthly_listeners', spark: ml.spark, asOf: ml.asOf }) : { points: [] };
  const spark = series.points;
  if (!ml || spark.length < 3) return { skip: 'Streaming trend: fewer than 3 Spotify monthly listener readings in 12 weeks.' };
  const p = ml.passport || {};
  const c = p.compare || {};
  const ry = _ref(ml.asOf);
  const delta = deltaFrom(p, { vsText: ml.vsText });
  const points = spark.slice();
  const first = points[0]; const last = points[points.length - 1];
  const vs = c.from && c.from.date ? ', vs ' + _count(c.from.n) + ' on ' + W.wDay(c.from.date, ry) : '';
  return {
    key: 'trend', kind: 'trend', title: 'Streaming trend',
    headline: 'Spotify monthly listeners: ' + (ml.latestText || _count(last.value)) + ' on ' + W.wDay(last.date, ry) + vs,
    gaps: _gaps(points).map((g) => ({ ...g, text: 'No reading ' + windowText(g.from, g.to, ry) })),
    valueText: ml.latestText || _count(last.value),
    unitLine: 'monthly listeners, Spotify · a rolling count Spotify reports · ' + exactWords(p),
    delta,
    points,
    // The one build: this week's segment (the last two readings) draws in.
    buildFrom: points.length - 2,
    endLabel: (ml.latestText || _count(last.value)) + ' · ' + W.wDay(last.date, ry),
    startLabel: _count(first.value) + ' \u00b7 ' + W.wDay(first.date, ry),
    rangeText: W.wDay(first.date, ry) + ' → ' + W.wDay(last.date, ry) + ' · ' + points.length + ' readings',
  };
}

function slideTopSongs(doc, requestedService = null) {
  const sec = (doc.sections || []).find((s) => s && s.sectionId === 'streaming.catalog-momentum');
  if (!sec || sec.status !== 'ok') return { skip: 'Top songs: the catalog could not be read for this week.' };
  const ranked = (sec.blocks || []).find((b) => b && b.kind === 'ranked-bars');
  const items = ranked && Array.isArray(ranked.data) ? ranked.data : [];
  const table = ((sec.blocks || []).find((b) => b && b.kind === 'table') || {}).data || [];
  const all = [];
  const seen = new Set();
  for (const it of items.concat(table)) {
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id);
    all.push(it);
  }

  // ── COMBINED (the default): each song's gain across its services, every
  // service over its own dates, with the breakdown on the row. A song with no
  // comparable service has no row (absent is not zero). Spotify's own 7-day
  // figure is never the rank key.
  if (!requestedService) {
    const rows = [];
    for (const it of all) {
      const c = it.weekly && it.weekly.combined;
      if (!c || _num(c.gain) == null) continue;
      const to = _day(c.dataThroughRange && c.dataThroughRange.to);
      rows.push({
        id: it.id, title: it.title, gain: c.gain, c, to,
      });
    }
    if (!rows.length) return { skip: 'Top songs: no song has an earlier reading to measure a gain against.' };
    if (rows.every((r) => r.gain === 0)) return { skip: 'Top songs: no song gained streams between readings, so there is nothing to rank.' };
    rows.sort((a, b) => (b.gain - a.gain) || String(a.title).localeCompare(String(b.title)));
    const top = rows.slice(0, TOP_SONGS);
    const ht = top.map((r) => r.to).filter(Boolean).sort().pop() || null;
    const ry = _ref(ht);
    return {
      key: 'top-songs', kind: 'top-songs', title: 'Top songs · all services',
      headline: 'Top songs by streams gained across services' + (ht ? ', through ' + W.wDay(ht, ry) : ''),
      mode: 'combined',
      platform: null,
      rows: top.map((r, i) => ({
        rank: i + 1,
        title: r.title,
        valueText: _signedApprox(r.gain, (r.c.breakdown || []).some((b) => b && b.included !== false && _num(b.gain) != null && isRoundedService(b.platform))),
        value: r.gain,
        // "+3,210 streams across 4 of 5 services, over 7–9 days" (and
        // "N of M tracks" for an album with an unread track).
        basisText: combinedLine(r.c),
        breakdown: (r.c.breakdown || []).filter((b) => b && b.included !== false && _num(b.gain) != null).map((b) => _serviceRow(b, ry)),
      })),
      noun: 'streams gained across services',
      note: 'Each service is measured over its own dates and added; the breakdown sits under every song.',
    };
  }

  // ── ONE SERVICE: each song's gain on that service between that service's
  // own two readings. A rounded service (YouTube Music) has no weekly change
  // (D14), so it has no ranking by gain.
  if (isRoundedService(requestedService)) {
    return { skip: 'Top songs on ' + _streamName(foldStreamingPlatform(requestedService)) + ': the service rounds its counts, so a weekly change is not measurable.' };
  }
  const byService = new Map();
  for (const it of all) {
    const per = it.weekly && Array.isArray(it.weekly.perPlatform) ? it.weekly.perPlatform : [];
    for (const x of per) {
      if (!x || !x.platform || _num(x.gain) == null) continue;
      const key = foldStreamingPlatform(x.platform);
      if (!byService.has(key)) byService.set(key, []);
      byService.get(key).push({ id: it.id, title: it.title, gain: x.gain, from: _day(x.fromDate), to: _day(x.toDate), spanDays: x.spanDays });
    }
  }
  const want = foldStreamingPlatform(requestedService);
  if (!byService.has(want)) return { skip: 'Top songs: no song has two readings a week apart on any one service.' };
  const rows = byService.get(want);
  if (rows.every((r) => r.gain === 0)) return { skip: 'Top songs: no song gained streams on ' + _streamName(want) + ' between readings, so there is nothing to rank.' };
  rows.sort((a, b) => (b.gain - a.gain) || String(a.title).localeCompare(String(b.title)));
  const top = rows.slice(0, TOP_SONGS);
  const basis = new Map();
  for (const r of top) { const k = r.from + '|' + r.to; basis.set(k, (basis.get(k) || 0) + 1); }
  const [headKey] = [...basis.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const [hf, ht] = headKey.split('|');
  const ry = _ref(ht);
  const headBasis = W.wDay(hf, ry) + ' → ' + W.wDay(ht, ry);
  const svc = _streamName(want);
  return {
    key: 'top-songs-' + want, kind: 'top-songs', title: 'Top songs · ' + svc,
    headline: 'Top songs on ' + svc + ': streams gained between readings, ' + headBasis,
    mode: 'same-source',
    platform: want,
    rows: top.map((r, i) => ({
      rank: i + 1,
      title: r.title,
      valueText: _signedApprox(r.gain, isRoundedService(want)),
      value: r.gain,
      basisText: (r.from + '|' + r.to) === headKey ? null : W.wDay(r.from, ry) + ' → ' + W.wDay(r.to, ry),
    })),
    noun: 'streams gained on ' + svc,
    note: null,
  };
}

function slideBestPost(db, brief, ctx) {
  const PP = require('../read-models/presentation/post-performance');
  const wk = brief.week || {};
  if (!db || !wk.from || !wk.to) return { skip: 'Best post: no week to read posts from.' };
  let res = null;
  try { res = PP.loadPostPerformance(db, ctx.accountId, { asOf: wk.to }); } catch (_) { res = null; }
  const inWeek = (res && Array.isArray(res.results) ? res.results : [])
    .filter((r) => r && r.publish && r.publish.day >= wk.from && r.publish.day <= wk.to);
  const best = PP.bestOf(inWeek);
  if (!best) {
    return {
      skip: inWeek.length
        ? 'Best post: none of this week’s ' + inWeek.length + ' posts has a same-age usual to compare with.'
        : 'Best post: nothing was posted in the week.',
    };
  }
  let caption = null;
  let captionLead = null;
  let postRow = null;
  try {
    const row = db.prepare("SELECT caption, post_type, json_extract(payload_json, '$.cover') AS cover_url FROM posts WHERE id = ?").get(best.postId);
    postRow = row || null;
    caption = _caption(row && row.caption);
  } catch (_) { caption = null; }
  const DP = require('./deck-posts');
  captionLead = (() => {
    const w = String((postRow && postRow.caption) || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    if (!w.length) return null;
    const t = w.slice(0, 4).join(' ');
    return t.length > 32 ? t.slice(0, 31).trimEnd() + '\u2026' : t + (w.length > 4 ? '\u2026' : '');
  })();
  const kind = DP.typeKind(postRow || { post_type: best.category });
  const ry = _ref(wk.to);
  const b = best.baseline || {};
  const words = best.words || {};
  const metricLabel = words.metricLabel || (best.metric && best.metric.noun) || 'views';
  const noun = best.metric && best.metric.noun ? best.metric.noun : 'views';
  const age = best.figure && best.figure.age ? best.figure.age : null;
  const ageDays = age ? Math.round(age.days) : null;
  const typePlural = PP.typeWord(best.basePlatform, best.category, 2);
  const ratio = best.ratio;
  const unitParts = [metricLabel];
  if (ageDays != null) unitParts.push('at ' + ageDays + (ageDays === 1 ? ' day' : ' days') + ' old');
  if (b.n) unitParts.push('compared with ' + b.n + ' earlier ' + _platformName(best.basePlatform) + ' ' + typePlural + ' at the same age');
  const publish = best.publish || {};
  const dayText = (publish.precision === 'estimated' ? '~' : '') + W.wDay(publish.day, ry);
  // deck-17 P2: figure-first. The thumbnail (a one-item `posts` list so the
  // adapter's cover warming finds it), the hero metric against the usual as one
  // bar pair, and every sentence of honesty as `info` (behind the info mark).
  const postVal = _num(best.figure && best.figure.value);
  const usualVal = _num(b.median);
  const rangeHi = b.range ? _num(b.range.hi) : null;
  const rangeLo = b.range ? _num(b.range.lo) : null;
  const barMax = Math.max(postVal || 0, usualVal || 0) || 1;
  const pc = (v) => Math.round(Math.max(0, Math.min(100, (v / barMax) * 100)) * 10) / 10;
  const typeLabel = best.typeWord || 'post';
  const cap1 = (t) => String(t).charAt(0).toUpperCase() + String(t).slice(1);
  const pair = postVal != null && usualVal != null ? {
    unit: noun,
    rows: [
      { key: 'usual', label: 'Usual ' + typeLabel, value: usualVal, valueText: _count(Math.round(usualVal)), pct: Math.max(0.6, pc(usualVal)) },
      { key: 'post', label: 'This ' + typeLabel, value: postVal, valueText: _count(postVal), pct: Math.max(0.6, pc(postVal)) },
    ],
    // The earlier posts' range is told in words behind the info mark; it is never drawn
    // as a bar (a range band behind the usual bar reads as a long usual bar).
    range: null,
  } : null;
  const thumbPost = {
    postId: best.postId, platform: best.platform, basePlatform: best.basePlatform,
    platformName: _platformName(best.basePlatform), typeKind: kind, typeWord: kind === 'reel' ? 'Reel' : (kind === 'video' ? 'Video' : (kind === 'photo' ? 'Photo' : '')),
    coverUrl: (postRow && postRow.cover_url) || null, captionLead,
  };
  const infoLines = [
    cap1(metricLabel) + (ageDays != null ? ' at ' + ageDays + (ageDays === 1 ? ' day' : ' days') + ' old' : '') + (b.n ? ', compared with ' + b.n + ' earlier ' + _platformName(best.basePlatform) + ' ' + typePlural + ' at the same age' : '') + '.',
    words.usual ? cap1(words.usual) + '.' : null,
    b.range ? 'Earlier ' + typePlural + ' ranged from ' + _count(b.range.lo) + ' to ' + _count(b.range.hi) + ' ' + noun + '.' : null,
    'Best post is the highest same-age ratio of the week (one rule, everywhere).',
  ].filter(Boolean);
  return {
    key: 'best-post', kind: 'best-post', title: 'Best post',
    headline: 'Best post',
    kickerText: _platformName(best.basePlatform) + ' ' + (best.typeWord || 'post') + ' \u00b7 ' + dayText,
    ageText: ageDays != null ? ageDays + (ageDays === 1 ? ' day old' : ' days old') : null,
    unitWord: noun,
    ratioBig: words.ratio || (ratio != null ? W.wRatio(ratio) : null),
    bars: pair,
    posts: [thumbPost],
    post: thumbPost,
    infoLines,
    postId: best.postId,
    platform: best.platform,
    platformName: _platformName(best.basePlatform),
    typeWord: best.typeWord,
    dayText,
    caption,
    reference: _platformName(best.basePlatform) + ' ' + (best.typeWord || 'post') + ', ' + dayText,
    heroText: _count(best.figure && best.figure.value),
    unitLine: unitParts.join(' · '),
    ratioText: words.ratio ? words.ratio + ' usual' : W.wRatio(ratio) + ' usual',
    baseText: words.usual || null,
    evidence: {
      // §5.7: two bars from zero above a ratio of 20; otherwise a dot per
      // earlier post (a dot-stack with 0 and max ticks, no track line). The
      // per-peer values need post-performance's baseline to list them
      // (`baseline.values`); until it does, the peers' range is drawn.
      mode: ratio > BARS_RATIO ? 'bars' : (Array.isArray(b.values) && b.values.length ? 'dots' : 'range'),
      values: Array.isArray(b.values) ? b.values.filter((v) => _num(v) != null) : null,
      // The max tick's label (the larger of this post and its highest peer).
      maxText: Array.isArray(b.values) && b.values.length
        ? _count(Math.max(_num(best.figure && best.figure.value) || 0, ...b.values.filter((v) => _num(v) != null))) : null,
      post: best.figure ? best.figure.value : null,
      usual: _num(b.median),
      lo: b.range ? _num(b.range.lo) : null,
      hi: b.range ? _num(b.range.hi) : null,
      postLabel: 'this ' + (best.typeWord || 'post') + ' ' + _count(best.figure && best.figure.value),
      usualLabel: 'usual ' + (best.typeWord || 'post') + ' ' + _count(Math.round(_num(b.median) || 0)),
      rangeText: b.range ? 'earlier ' + typePlural + ': ' + _count(b.range.lo) + EN + _count(b.range.hi) + ' ' + noun : null,
      // 2026-09-27 optimize-16 W2 integration (u28): without the peers' own
      // values no dot is drawn for them (none is invented); the band is their
      // lowest-to-highest range, and the slide says so in plain words.
      rangeNote: !(ratio > BARS_RATIO) && !(Array.isArray(b.values) && b.values.length) && b.range
        ? 'Each earlier ' + (best.typeWord || 'post') + '’s own figure isn’t listed, so the band shows their range, lowest to highest.'
        : null,
      rangeMaxText: b.range ? _count(Math.max(_num(best.figure && best.figure.value) || 0, _num(b.range.hi) || 0)) : null,
    },
    basisText: words.basisText || null,
    rule: 'Best post is the highest same-age ratio of the week (one rule, everywhere).',
  };
}

/**
 * _rawSeries(db, accountId, platformKey, column, from, to) → [{ date, value }]
 *
 * 2026-09-25 optimize-16 w2b2 (u28 fix round): the stage draws and dates gaps
 * from the STORED readings (daily_snapshots, one row per day), never from the
 * brief's weekly spark. The spark keeps only the last reading of each 7-day
 * bucket, so Instagram's Sep 8 reading fell into the "week ending Sep 14"
 * bucket behind Sep 14 and a real capture turned into a fabricated
 * "No capture Aug 31 – Sep 14". Read-only SELECT; `column` is whitelisted.
 */
const RAW_COLUMNS = Object.freeze({ followers: 'followers', monthly_listeners: 'monthly_listeners' });
function _rawSeries(db, accountId, platformKey, column, from, to) {
  const col = RAW_COLUMNS[column];
  if (!db || !accountId || !platformKey || !col || !from || !to) return null;
  try {
    // fix16 corrections: read through the corrections seam so a corrected
    // cell draws its corrected value (and the seam's 'manual' provenance), the
    // same number the headline and every other screen print. `corrected` marks
    // the point; it is only present (true) on an overridden cell.
    const src = col === 'followers' ? ', s.followers_source AS s' : '';
    return db.prepare(`SELECT s.snapshot_date AS d, s.${col} AS v${src}, ${correctedCol(db, 's')} AS corrected_metrics
       FROM ${snapshotsFrom(db, 's')}
       WHERE s.account_id = ? AND s.platform_key = ? AND s.snapshot_date >= ? AND s.snapshot_date <= ?
         AND s.${col} IS NOT NULL ORDER BY s.snapshot_date`).all(accountId, platformKey, from, to)
      .map((r) => {
        const pt = col === 'followers' ? { date: _day(r.d), value: r.v, source: r.s == null ? null : r.s } : { date: _day(r.d), value: r.v };
        if (isCorrected(r, col)) pt.corrected = true;
        return pt;
      })
      .filter((p) => p.date && _num(p.value) != null);
  } catch (_) {
    return null;
  }
}

/**
 * Apple Music "plays, last 28 days": only rows whose 28-day window is stored (§10).
 * Raw by design: payload_json streams are not a correctable column (the
 * corrections seam overrides followers/following/total_posts/listeners only).
 */
function _rawApple28(db, accountId, from, to) {
  if (!db || !accountId || !from || !to) return null;
  try {
    return db.prepare(`SELECT snapshot_date AS d, payload_json AS p FROM daily_snapshots
       WHERE account_id = ? AND platform_key = 'apple' AND snapshot_date >= ? AND snapshot_date <= ?
       ORDER BY snapshot_date`).all(accountId, from, to)
      .map((r) => {
        let p = {};
        try { p = JSON.parse(r.p || '{}') || {}; } catch (_) { p = {}; }
        // The window exactly as stored (usual.js drops an unlabelled rolling row).
        return { date: _day(r.d), value: _num(p.streams), window: p.window_label ? String(p.window_label) : null };
      })
      .filter((x) => x.date && x.value != null && x.window);
  } catch (_) {
    return null;
  }
}

/**
 * rosterSeries(db, ctx, brief, tiles) → the stored readings behind each tile
 * of The week, for the roster overview's ONE shared base date per metric
 * family (§4.3: "the latest date on or before the window start for which
 * every artist has a reading"). The cross-artist choice is made by the
 * Present model over these readings (screens/present/model.js
 * rosterOverview); this artist's side is exactly what the database holds.
 */
const ROSTER_LOOKBACK_DAYS = 56;
function rosterSeries(db, ctx, brief, tiles) {
  const wk = brief && brief.week ? brief.week : null;
  if (!wk || !wk.from || !wk.to) return [];
  const from = _addDays(_day(wk.from), -ROSTER_LOOKBACK_DAYS);
  const out = [];
  for (const t of tiles || []) {
    if (!t) continue;
    let points = null;
    let family = null;
    let accountKey = null;
    // `opts` are the options the weekly brief judged this series with, so the
    // shared-base comparison applies the SAME truth-layer rule (usual.js).
    let opts = null;
    if (t.role === 'listeners') {
      family = 'spotify_monthly_listeners';
      opts = { kind: 'rolling', window: '28d' };
      points = _rawSeries(db, ctx.accountId, 'spotify', 'monthly_listeners', from, _day(wk.to));
    } else if (t.role === 'streams28') {
      family = 'apple_plays_28d';
      opts = { kind: 'rolling' };
      points = _rawApple28(db, ctx.accountId, from, _day(wk.to));
    } else if (t.role === 'social') {
      family = 'followers';
      accountKey = t.accountKey || null;
      const base = String(t.platform || '');
      opts = { kind: 'audience', rounding: base === 'youtube' ? 'sig3' : (base === 'youtubemusic' ? 'k_display' : null) };
      points = accountKey ? _rawSeries(db, ctx.accountId, accountKey, 'followers', from, _day(wk.to)) : null;
    }
    if (!family || !Array.isArray(points)) continue;
    out.push({ role: t.role, family, label: t.label, platform: t.platform, accountKey, opts, points });
  }
  return out;
}

/** The chart window of a brief spark: the first bucket's start → the reading's day. */
function _sparkWindow(spark, asOf) {
  const list = Array.isArray(spark) ? spark : [];
  const first = list.find((s) => s && _day(s.weekEnding));
  const to = _day(asOf) || (list.length ? _day(list[list.length - 1].weekEnding) : null);
  return first && to ? { from: _addDays(_day(first.weekEnding), -6), to } : null;
}

/** Points for one series: stored readings when readable, else the spark's. */
function _seriesPoints(db, ctx, { platformKey, column, spark, asOf }) {
  const sparkPts = (Array.isArray(spark) ? spark : []).filter((s) => s && _num(s.value) != null && _day(s.date))
    .map((s) => ({ date: _day(s.date), value: s.value }));
  const win = _sparkWindow(spark, asOf);
  const raw = win ? _rawSeries(db, ctx && ctx.accountId, platformKey, column, win.from, win.to) : null;
  return raw && raw.length >= 2 ? { points: raw, source: 'readings' } : { points: sparkPts, source: 'weekly' };
}

function _gaps(points) {
  const out = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1].date; const b = points[i].date;
    const d = _dn(b) - _dn(a);
    if (d > GAP_DAYS) out.push({ from: a, to: b, days: d });
  }
  return out;
}

function slidesFollowers(brief, db = null, ctx = {}) {
  const rows = _socialRows(brief);
  const byName = new Map();
  for (const r of rows) {
    const name = (r.passport.whose && r.passport.whose.persona) || r.persona || 'this artist';
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(r);
  }
  const slides = [];
  const gapNotes = [];
  const names = [...byName.keys()].sort((a, b) => {
    const pa = byName.get(a).some((r) => r.primary !== false) ? 0 : 1;
    const pb = byName.get(b).some((r) => r.primary !== false) ? 0 : 1;
    return pa - pb || a.localeCompare(b);
  });
  for (const name of names) {
    const accs = byName.get(name).slice().sort((a, b) =>
      (Number(!!b.unusual) - Number(!!a.unusual)) || ((_num(b.latest) || 0) - (_num(a.latest) || 0)) || a.key.localeCompare(b.key));
    const accounts = accs.map((r) => {
      const p = r.passport;
      const whose = p.whose || {};
      const accountKey = whose.accountKey || String(r.key).replace(/^social:/, '');
      const pts = _seriesPoints(db, ctx, { platformKey: accountKey, column: 'followers', spark: r.spark, asOf: r.asOf }).points;
      const gaps = _gaps(pts);
      const ry = _ref(r.asOf);
      const handle = whose.handle ? '@' + String(whose.handle).replace(/^@/, '') : null;
      for (const g of gaps) {
        gapNotes.push({ from: g.from, to: g.to, days: g.days, ry, who: _platformName(whose.platform) + (handle ? ' ' + handle : '') });
      }
      return {
        key: r.key,
        accountKey,
        platform: whose.platform || null,
        platformName: _platformName(whose.platform),
        handle,
        noun: p.metric ? p.metric.noun : 'followers',
        valueText: r.latestText,
        rounded: !!(p.exact && p.exact.mark === 'rounded'),
        delta: deltaFrom(p, { vsText: r.vsText }),
        unusual: !!r.unusual,
        points: pts,
        gaps: gaps.map((g) => ({ ...g, text: 'No capture ' + windowText(g.from, g.to, ry) })),
        // ↻ A source switch (Facebook page likes → followers): the stage
        // never joins across it; the earlier segment is drawn muted.
        switchAt: p.compare && p.compare.switchDate ? _day(p.compare.switchDate) : null,
        switchText: p.compare && p.compare.switchDate ? '\u21bb measure changed ' + W.wDay(p.compare.switchDate, ry) : null,
        startLabel: pts.length ? (p.exact && p.exact.mark === 'rounded' ? '\u2248\u2009' : '') + _count(pts[0].value) + ' \u00b7 ' + W.wDay(pts[0].date, ry) : null,
        endLabel: pts.length ? r.latestText + ' \u00b7 ' + W.wDay(pts[pts.length - 1].date, ry) : null,
        asOfText: r.asOfText ? 'as of ' + r.asOfText : null,
        passportLine: passportLine(p),
      };
    });
    if (!accounts.length) continue;
    slides.push({
      key: 'followers:' + name, kind: 'followers', title: 'Followers · ' + name,
      name,
      headline: 'Accounts under the name ' + name,
      hero: accounts[0],
      others: accounts.slice(1, 1 + FOLLOWER_ROW_CAP),
      moreCount: Math.max(0, accounts.length - 1 - FOLLOWER_ROW_CAP),
      windowText: '12 weeks, each account on its own scale',
    });
  }
  // One line per gap span, naming every account it covers (§5.7: "gaps
  // labelled with dates"; the Sources slide lists each span once).
  const bySpan = new Map();
  for (const g of gapNotes) {
    const k = g.from + '|' + g.to;
    if (!bySpan.has(k)) bySpan.set(k, { ...g, who: [] });
    bySpan.get(k).who.push(g.who);
  }
  const gapLines = [...bySpan.values()].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
    .map((g) => 'No capture ' + windowText(g.from, g.to, g.ry) + ' (' + g.days + ' days): ' + g.who.join(', ') + '.');
  return { slides, gapNotes: gapLines };
}

const GEO_PERIOD_WORDS = Object.freeze({
  last_28_days: 'last 28 days', l28: 'last 28 days', last_7_days: 'last 7 days', l7: 'last 7 days',
  lifetime: 'all time', last_365_days: 'last 12 months',
});

function _countryName(e) {
  try {
    const { iso2Of, displayName } = require('../../shared/country-identity');
    const iso = iso2Of({ code: e.code, name: e.name });
    return displayName(iso, e.name || e.code || '') || String(e.name || e.code || '');
  } catch (_) {
    return String(e.name || e.code || '');
  }
}

function slideGeography(ctx) {
  let geo = null;
  try {
    const { loadAudienceGeo } = require('../read-models/audience-read-model');
    geo = loadAudienceGeo(ctx.accountId);
  } catch (_) { geo = null; }
  const platforms = geo && geo.available && Array.isArray(geo.platforms) ? geo.platforms : [];
  const pick = (pk) => {
    const p = platforms.find((x) => x && x.platformKey === pk);
    const sc = p && Array.isArray(p.scopes) ? p.scopes.find((s) => s && s.scope === 'country' && Array.isArray(s.entries) && s.entries.length) : null;
    return sc ? { p, sc } : null;
  };
  const hit = pick('spotify') || pick('apple') || pick('applemusic') || pick('amazon')
    || platforms.map((p) => pick(p.platformKey)).find(Boolean) || null;
  if (!hit) return { skip: 'Geography: no service has reported listeners by country for this artist.' };
  const { p, sc } = hit;
  const entries = sc.entries.filter((e) => e && _num(e.listeners) != null)
    .slice().sort((a, b) => (b.listeners - a.listeners) || String(a.name).localeCompare(String(b.name)));
  if (!entries.length) return { skip: 'Geography: the latest capture has no listener counts by country.' };
  const svc = _platformName(p.platformKey === 'applemusic' ? 'apple' : p.platformKey);
  const periodWord = GEO_PERIOD_WORDS[sc.period] || (sc.period ? String(sc.period).replace(/_/g, ' ') : 'window not recorded');
  const asOf = _day(p.capturedAt);
  const ry = _ref(asOf);
  return {
    key: 'geography', kind: 'geography', title: 'Geography',
    platform: p.platformKey,
    headline: 'Where ' + svc + ' listeners are, ' + periodWord,
    noun: 'listeners',
    windowText: periodWord,
    asOfText: asOf ? 'as of ' + W.wDay(asOf, ry) : null,
    rows: entries.slice(0, GEO_ROWS).map((e, i) => ({ rank: i + 1, name: _countryName(e), valueText: _count(e.listeners), value: e.listeners })),
    note: 'One service only; other services count listeners their own way and are never added in.',
  };
}

function slideComingUp(doc) {
  const sec = (doc.sections || []).find((s) => s && s.sectionId === 'period.coming-up');
  if (!sec) return { skip: 'Coming up: not part of this document.' };
  if (sec.status !== 'ok') return { skip: 'Coming up: ' + ((sec.reason && sec.reason.why) || 'nothing dated ahead.') };
  const list = (sec.blocks || []).find((b) => b && b.kind === 'dated-list');
  const rows = list && Array.isArray(list.data) ? list.data : [];
  if (!rows.length) return { skip: 'Coming up: nothing dated ahead.' };
  return {
    key: 'coming-up', kind: 'coming-up', title: 'Coming up',
    headline: 'Coming up',
    rows: rows.map((r) => ({ kind: r.kind, kindWord: r.kindWord, title: r.title, dayText: r.dayText, line: r.line })),
    caption: list.caption || null,
  };
}

/** Deduplicated honesty notes from EVERY section, the brief's own notes and the deck's. */
function honestyNotes(doc, brief, extra) {
  const seen = new Set();
  const out = [];
  const add = (s) => {
    const t = String(s == null ? '' : s).trim();
    if (!t || seen.has(t)) return;
    seen.add(t); out.push(t);
  };
  for (const m of (Array.isArray(brief.missing) ? brief.missing : [])) add(m && m.text);
  if (brief.steady && brief.steady.caveat) add(brief.steady.caveat.text);
  // Every section's STALE notes (what is behind, and why). A section's
  // `limits` are worded for its printed page ("printed below", "charted") and
  // stay in the PDF, where the page they describe is.
  for (const s of (doc.sections || [])) {
    const h = s && s.honesty ? s.honesty : {};
    for (const st of (h.stale || [])) add(st && st.what && st.why ? st.what + ': ' + st.why : st && st.why);
  }
  for (const e of (extra || [])) add(e);
  return out;
}

/** The speaker notes for one slide (auto-seeded; journal notes go on top in the renderer). */
function notesFor(slide, brief) {
  const n = [];
  const timingCard = (Array.isArray(brief.cards) ? brief.cards : []).find((c) => c && c.timing && c.timing.parts);
  const causeLine = timingCard
    ? 'Did the post cause it? The data can’t say. ' + timingCard.timing.lead + ' ' + (timingCard.timing.baseRateText || '')
    : 'Did a post cause it? The data can’t say: posts and readings are placed by date only.';
  switch (slide.kind) {
    case 'cover':
      n.push(slide.sourcesLine || '');
      if (brief.masthead && brief.masthead.endsOnNote) n.push(brief.masthead.endsOnNote);
      break;
    case 'week':
      for (const t of slide.tiles) n.push((t.label || '') + ': ' + (t.valueText || '') + ' (' + t.passportLine + '). ' + t.delta.text + '.');
      if (slide.lanesLine) n.push(slide.lanesLine + '.');
      if (slide.coverage) n.push(slide.coverage.text + '.');
      for (const c of (Array.isArray(brief.cards) ? brief.cards : [])) if (c && c.headline) n.push(c.headline);
      n.push(causeLine.trim());
      break;
    case 'streaming-platforms':
      if (slide.combined && slide.combined.line) n.push(slide.combined.line + '.');
      else if (slide.combined && slide.combined.whyNone) n.push(slide.combined.whyNone);
      if (slide.lifetime && slide.lifetime.line) n.push('All-time: ' + slide.lifetime.line + '.');
      for (const row of slide.rows) n.push(row.name + ': ' + row.valueText + (row.spanText ? ' ' + row.spanText : '') + (row.basisText ? ', ' + row.basisText : '') + (row.lifetimeText ? '; ' + row.lifetimeText + ' all-time' + (row.throughText ? ' ' + row.throughText : '') : '') + '. ' + row.statusText);
      if (slide.spotifyCheck) n.push(slide.spotifyCheck.text);
      n.push(slide.note);
      break;
    case 'trend':
      n.push(slide.headline + '. ' + slide.delta.text + '.');
      n.push(slide.unitLine + '.');
      break;
    case 'best-post':
      n.push(slide.reference + (slide.caption ? ': “' + slide.caption + '”' : '') + '.');
      n.push(slide.heroText + ' ' + slide.unitLine + '; ' + slide.ratioText + (slide.baseText ? ' (' + slide.baseText + ')' : '') + '.');
      if (slide.basisText) n.push(slide.basisText);
      n.push(slide.rule);
      break;
    case 'followers':
      for (const a of [slide.hero, ...slide.others]) n.push(a.platformName + ' ' + (a.handle || '') + ': ' + a.valueText + ' ' + a.noun + '. ' + a.delta.text + '.');
      n.push(causeLine.trim());
      break;
    case 'top-songs':
      n.push(slide.headline + '.');
      n.push('Ranked by ' + slide.noun + '.');
      break;
    case 'geography':
      n.push(slide.headline + (slide.asOfText ? ', ' + slide.asOfText : '') + '.');
      n.push(slide.note);
      break;
    case 'release':
      n.push(slide.headline + '. ' + slide.daysSinceText + '.');
      n.push(slide.note);
      break;
    case 'coming-up':
      for (const r of slide.rows) n.push(r.kindWord + ': ' + r.line + '.');
      break;
    case 'sources':
      n.push(...STANDING_LINES);
      break;
    default:
      break;
  }
  return n.filter((s) => s && String(s).trim());
}

/**
 * buildDeck(db, doc, ctx) → Deck | { ok:false, reason }
 *
 * ctx: { accountId, artistName, brief?, now?, releaseWindowDays? }. `brief`
 * is the weekly brief when the caller already read it (compose does); `now`
 * only feeds the brief's "N days ago" age words; every data date is the
 * dataset's.
 */
/**
 * MEETING_ORDER — the slide kinds in the team's meeting order, once per
 * artist: streaming, social posts, followers (docs/v5-redesign/DECK-MEETING-ORDER-17.md).
 * 'followers:*' stands for every per-name followers drill-down slide.
 */
const MEETING_ORDER = Object.freeze([
  'cover', 'stream-total', 'stream-cumulative', 'stream-weekly-spike', 'stream-songs',
  'trend', 'geography',
  'posts-recent', 'best-post', 'post-history', 'post-comments',
  'followers-board', 'followers:*',
  'coming-up', 'sources',
]);

// The week overview and the numbers-17 streaming slides keep a place (right
// after the cover / after stream-songs) so decks without the meeting builders
// stay whole.
// The week overview is a recap: it follows the meeting's three parts (Streaming,
// Social posts, Followers), never ahead of Streaming.
const _EXTRA_RANK = Object.freeze({ week: MEETING_ORDER.indexOf('followers:*') + 0.5, 'streaming-platforms': 1.5, release: 1.6, 'top-songs': 1.7 });

function meetingRank(kind) {
  const k = String(kind || '');
  const i = MEETING_ORDER.indexOf(k);
  if (i >= 0) return i;
  if (Object.prototype.hasOwnProperty.call(_EXTRA_RANK, k)) return _EXTRA_RANK[k];
  if (k === 'followers' || k.startsWith('followers:')) return MEETING_ORDER.indexOf('followers:*');
  return MEETING_ORDER.indexOf('coming-up') - 0.5;
}

function buildDeck(db, doc, ctx = {}) {
  if (!db || !doc || doc.ok !== true || !ctx.accountId) return { ok: false, reason: 'no-document' };
  let brief = ctx.brief || null;
  if (!brief) {
    const { loadWeeklyBrief } = require('../read-models/weekly-brief-read-model');
    try {
      brief = loadWeeklyBrief(db, { accountId: ctx.accountId, now: ctx.now || undefined });
    } catch (err) {
      return { ok: false, reason: 'brief-unreadable', why: String(err && err.message || err) };
    }
  }
  if (!brief || brief.ok === false) {
    return { ok: false, reason: (brief && brief.reason) || 'brief-unreadable' };
  }
  const opts = { releaseWindowDays: ctx.releaseWindowDays };
  const slides = [];
  const skipped = [];
  const take = (s, title) => {
    if (!s) return;
    if (s.skip) { skipped.push({ title, why: s.skip }); return; }
    slides.push(s);
  };
  take(slideCover(brief, ctx), 'Cover');
  // 1.6 B7: the week's tiles are the REPORT's — compose builds them once
  // (weekSlideFor) and hands the same object to the cover and to the deck,
  // so the two can never print different weekly numbers.
  take(ctx.weekSlide && ctx.weekSlide.kind === 'week' ? ctx.weekSlide : slideWeek(brief), 'The week');
  // 1.7 deck-17: the meeting order (MEETING_ORDER). Streaming, posts and
  // followers builders are tolerant: a missing module or a {skip} is listed
  // on Sources, never thrown.
  const meeting = (name, title) => {
    let mod = null;
    try { mod = require('./' + name); } catch (err) {
      if (!(err && err.code === 'MODULE_NOT_FOUND' && String(err.message).split('\n')[0].includes("'./" + name + "'"))) {
        skipped.push({ title, why: title + ': could not be built.' });
        return 0;
      }
      return 0;
    }
    if (!mod || typeof mod.build !== 'function') return 0;
    let r;
    try { r = mod.build(db, doc, brief, ctx); } catch (err) {
      skipped.push({ title, why: title + ': could not be built.' });
      return 0;
    }
    if (!r) return 0;
    if (r.skip) { skipped.push({ title, why: typeof r.skip === 'string' ? r.skip : title + ': nothing to show.' }); return 0; }
    const list = Array.isArray(r) ? r : [];
    for (const s of list) {
      if (s && s.skip) skipped.push({ title: s.title || title, why: s.skip });
      else if (s) slides.push(s);
    }
    return list.filter((s) => s && !s.skip).length;
  };
  const nStream = meeting('deck-streaming', 'Streaming');
  if (!nStream) {
    // Fallback: the numbers-17 slides stand in until the meeting builders exist.
    take(slideStreaming(doc), 'Streaming across all platforms');
    take(slideRelease(db, brief, ctx, opts), 'Release');
    const songSlides = slidesTopSongs(doc);
    if (songSlides.length) slides.push(...songSlides);
    else take(slideTopSongs(doc), 'Top songs');
  }
  take(slideTrend(brief, db, ctx), 'Streaming trend');
  take(slideGeography(ctx), 'Geography');
  meeting('deck-posts', 'Social posts');
  take(slideBestPost(db, brief, ctx), 'Best post');
  const nFol = meeting('deck-followers', 'Followers board');
  const fol = slidesFollowers(brief, db, ctx);
  if (fol.slides.length) slides.push(...fol.slides);
  else if (!nFol) skipped.push({ title: 'Followers', why: 'Followers: no social account has readings.' });
  take(slideComingUp(doc), 'Coming up');
  // Stable sort into the meeting order (builders may emit in any order).
  {
    const rank = (s) => meetingRank(s && s.kind);
    const keyed = slides.map((s, i) => ({ s, i, r: rank(s) }));
    keyed.sort((a, b) => a.r - b.r || a.i - b.i);
    slides.length = 0;
    for (const k of keyed) slides.push(k.s);
  }

  const week = slides.find((s) => s.kind === 'week');
  const coverage = week ? week.coverage : coverageLine(brief);
  const notes = honestyNotes(doc, brief, fol.gapNotes);
  const sources = {
    key: 'sources', kind: 'sources', title: 'Sources and limits',
    // The SAME coverage payload as The week (a test fails on disagreement).
    coverage,
    sourcesThrough: Array.isArray(doc.cover && doc.cover.sourcesThrough)
      ? doc.cover.sourcesThrough.map((s) => ({ label: s.label, throughText: W.wDay(s.through, _ref(s.through)), behindDays: s.behindDays }))
      : [],
    // The same dates, grouped: one line per "data through" day.
    throughGroups: (() => {
      const m = new Map();
      for (const r of (Array.isArray(doc.cover && doc.cover.sourcesThrough) ? doc.cover.sourcesThrough : [])) {
        const d = _day(r.through);
        if (!d) continue;
        if (!m.has(d)) m.set(d, []);
        m.get(d).push(r.label);
      }
      return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))
        .map(([d, labels]) => ({ day: d, throughText: 'through ' + W.wDay(d, _ref(d)), labels }));
    })(),
    notes,
    causation: STANDING_LINES[0],
    standing: STANDING_LINES.slice(),
    skipped: skipped.map((s) => s.why),
  };
  slides.push(sources);

  const noteMap = {};
  for (const s of slides) noteMap[s.key] = notesFor(s, brief);

  const tiles = week ? week.tiles : [];
  const lead = brief.masthead && brief.masthead.lead ? brief.masthead.lead : null;
  return {
    ok: true,
    version: DECK_VERSION,
    accountId: ctx.accountId,
    artistName: (brief.masthead && brief.masthead.artist) || ctx.artistName || '',
    week: brief.week ? { from: brief.week.from, to: brief.week.to, days: brief.week.days, text: windowText(brief.week.from, brief.week.to, _ref(brief.week.to)) } : null,
    slides,
    skipped,
    notes: noteMap,
    standing: STANDING_LINES.slice(),
    roster: {
      artistName: (brief.masthead && brief.masthead.artist) || ctx.artistName || '',
      // deck-17 P2: each tile carries the SAME window as the week slide and
      // the drill-downs (one window per measure): role, platform, days, marker.
      tiles: tiles.map((t) => ({
        role: t.role, platform: t.platform, label: t.label, pctText: t.pctText, underTenth: t.underTenth, valueText: t.valueText,
        dir: t.delta.dir, deltaText: t.delta.text, deltaHead: t.delta.head, readings: t.readings,
        days: t.delta.days, fromDate: t.delta.fromDate, windowText: t.windowText, marker: t.marker, unusual: t.unusual,
      })),
      readings: tiles.map((t) => t.readings).filter(Boolean),
      week: brief.week ? { from: _day(brief.week.from), to: _day(brief.week.to) } : null,
      // The stored readings behind each tile (roster overview shared base, §4.3).
      series: rosterSeries(db, ctx, brief, tiles),
      // deck-17 P2: the same closing as a few words for the stage chip.
      unusualChip: lead ? (lead.unusual ? lead.unusual + (lead.unusual === 1 ? ' unusual move' : ' unusual moves') : 'Nothing unusual') : null,
      coverageChip: coverage ? coverage.chip : null,
      // The closing sentence per artist (a serializer field, §5.7).
      closing: lead
        ? (lead.unusual ? lead.unusual + (lead.unusual === 1 ? ' unusual move' : ' unusual moves') : 'No unusual move')
          + ' this week' + (coverage ? '; ' + coverage.text : '') + '.'
        : (coverage ? coverage.text + '.' : null),
    },
  };
}

/**
 * coverTiles(brief) → the week's three fixed tiles as COVER figures (§5.7:
 * "2×2 figures, each with label, value, unit and window line"). Each is one
 * source's reading with its same-source comparison — never a total. The
 * caption is the delta line the stage prints; the window is base → new.
 */
function coverTiles(brief, weekSlide = null) {
  const wk = weekSlide && weekSlide.kind === 'week' ? weekSlide : slideWeek(brief || {});
  return (wk.tiles || []).filter((t) => t && t.value != null && t.noun).map((t) => ({
    sectionId: 'week.' + t.role,
    label: t.label,
    figure: t.value,
    valueText: t.valueText,
    unit: t.noun,
    basis: 'reading',
    platform: t.platform,
    caption: t.delta && t.delta.text ? t.delta.text : null,
    window: t.asOf ? { start: t.delta && t.delta.fromDate ? t.delta.fromDate : null, end: t.asOf, days: t.delta && t.delta.days != null ? t.delta.days : null } : null,
    passportLine: t.passportLine,
    sources: [],
    sourcesBehind: [],
    sourceNote: '',
  })).filter((f) => f.caption && f.window && f.window.end);
}

/**
 * weekSlideFor(brief) → THE week's figures (the deck's "The week" slide),
 * built once per composition. compose.js passes this one object to both
 * coverTiles (the report cover) and buildDeck (the Present deck).
 */
function weekSlideFor(brief) {
  return brief && brief.ok !== false ? slideWeek(brief) : null;
}

module.exports = {
  buildDeck, MEETING_ORDER, coverTiles, weekSlideFor, DECK_VERSION, STANDING_LINES, RELEASE_WINDOW_DAYS,
  // exported for the DB-anchored tests
  deltaFrom, passportLine, exactWords, windowText, pctText, weekHeadline, lanesLine, leadSocial, streams28,
  slideStreaming, slideRelease, slideTopSongs, slidesTopSongs,
  // deck-17 P2 (tests)
  tileFrom, usualMarker, slideWeek,
};
