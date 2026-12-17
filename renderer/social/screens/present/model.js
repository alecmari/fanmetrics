// screens/present/model.js — the running order of a presentation (pure).
//
// 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7). No DOM, no window.api,
// no clock. Turns one deck (this artist) or several (roster mode) into the
// flat list the stage steps through, with chapter positions for the controls
// pill ("Elias Thorne 3/8 · 5/18").
//
// ROSTER MODE: an Overview slide (one row per artist, fixed order), then per
// artist a CHAPTER DIVIDER that REPLACES that artist's Cover (in the deck's
// own theme, no inversion), then the artist's slides. An artist whose deck
// could not be prepared keeps its chapter: divider plus a typed state slide
// (refused / error), never a silent skip.
//
// THE COUNT COVERS RENDERED SLIDES ONLY: the deck already dropped empty slides
// (electron/v2/report/deck.js), and nothing here pads the list.

import { weeklyComparison, wDay, wCount, wSigned } from '../../adapters/_shared/usual.js';

// ── the roster overview (§5.7 Roster mode; §4.3 shared base) ────────────────
//
// 2026-09-25 optimize-16 w2b2 (u28 fix round). Cross-artist surfaces use ONE
// shared base date per metric family: "the latest date on or before the
// window start for which every artist has a reading" (§4.3). No single
// compose call sees every artist, so each deck carries the STORED readings
// behind its three tiles (deck.roster.series, electron/v2/report/deck.js) and
// this function applies the truth layer's own rule to them —
// adapters/_shared/usual.js sharedBaseDate + weeklyComparison, the renderer
// mirror of electron/v2/read-models/presentation/usual.js (parity-tested).
// Nothing here invents a figure: every value is a stored reading, every
// change is one source against itself.

const FAMILY_ORDER = Object.freeze(['spotify_monthly_listeners', 'apple_plays_28d', 'followers']);

function _pct(p, rounded) {
  if (typeof p !== 'number' || !Number.isFinite(p)) return null;
  const a = Math.abs(p);
  if (rounded) return (a < 0.5 ? 'under 1' : String(Math.round(a))) + '%';
  if (a < 0.05) return 'under 0.1%';
  return a.toFixed(1) + '%';
}

function _dayWord(n) { return n + (n === 1 ? ' day' : ' days'); }

/**
 * rosterTile(series, baseDate, ref) → one overview tile (pure; exported for tests).
 *   { label, platform, dir, pctText, underTenth, valueText, subText, noteText, state }
 * state: 'ok' | 'not-comparable' | 'no-history' | 'missing'.
 */
export function rosterTile(series, baseDate, ref = null) {
  if (!series) return { state: 'missing', label: '', pctText: null, subText: null, noteText: null, dir: null };
  const opts = { ...(series.opts || {}) };
  if (baseDate) opts.baseDate = baseDate;
  const c = weeklyComparison(series.points || [], opts);
  const approx = c.rounded ? '\u2248\u2009' : '';
  const value = c.new ? approx + wCount(c.new.value) : null;
  const base = { label: series.label || '', platform: series.platform || '', valueText: value };
  if (!c.new) return { ...base, state: 'no-history', dir: null, pctText: null, subText: 'No reading yet', noteText: null };
  if (!c.ok) {
    if (c.switch) {
      // 2026-09-27 optimize-16 W2 integration (u28): one short line at the
      // 4.6% size, the reading beneath it. The old tile printed "Not
      // comparable" plus a third line ("−2 since Sep 21 (first reading as
      // followers)") that wrapped out of the bottom safe area and read as a
      // change measured against the switch itself.
      return {
        ...base,
        state: 'not-comparable',
        dir: null,
        pctText: 'Measure changed ' + wDay(c.switch.date, ref),
        subText: [value, 'not compared across the change'].filter(Boolean).join(' \u00b7 '),
        noteText: null,
      };
    }
    return { ...base, state: 'no-history', dir: null, pctText: 'Not enough history', subText: value, noteText: null };
  }
  const pt = c.smallBase ? null : _pct(c.pct, c.rounded);
  const d = Math.round(c.change);
  const dir = d > 0 ? 'up' : (d < 0 ? 'down' : 'flat');
  const under = pt === 'under 0.1%';
  const sign = dir === 'up' ? '+' : (dir === 'down' ? '\u2212' : '');
  const vs = 'vs ' + wDay(c.base.date, ref) + ' \u00b7 ' + _dayWord(c.days) + (c.gap ? ' (gap)' : '');
  return {
    ...base,
    state: 'ok',
    dir,
    underTenth: under,
    // A change under 0.05% prints "under 0.1%" at the smaller size with the
    // count on the sub-line (§5.7); a small base prints the count itself.
    pctText: dir === 'flat' ? '0%' : (pt ? (under ? pt : sign + (c.rounded ? '\u2248' : '') + pt) : wSigned(d)),
    subText: [value, (under || !pt) && dir !== 'flat' ? wSigned(d) : null, vs].filter(Boolean).join(' \u00b7 '),
    noteText: null,
    baseDate: c.base.date,
    newDate: c.new.date,
  };
}

/**
 * ownTile(roster, series, fallbackLabel, ref) → one overview tile that says
 * EXACTLY what the artist's own week slide says (deck-17 P2: one window per
 * measure across the deck). The change, its direction, its value and its
 * window are the deck's tile fields (deck.roster.tiles, written from the same
 * passport as The week and the drill-downs); only when a deck carries stored
 * readings but no tile does this fall back to the truth layer's own latest
 * comparison over them (weeklyComparison, no shared base date).
 *   → { state, label, platform, dir, pctText, underTenth, valueText, windowText,
 *       marker, subText, noteText }
 */
export function ownTile(tile, series, ref = null) {
  if (tile) {
    const dir = tile.dir === 'up' || tile.dir === 'down' || tile.dir === 'flat' ? tile.dir : null;
    const pct = (tile.pctText && !/^[+\u2212-]$/.test(tile.pctText) ? tile.pctText : null) || (dir && tile.deltaHead ? tile.deltaHead.replace(/^(Up|Down) /, dir === 'up' ? '+' : '\u2212') : null);
    return {
      state: dir ? 'ok' : 'not-comparable',
      role: tile.role || null,
      label: tile.label || '',
      platform: tile.platform || '',
      dir,
      pctText: dir ? pct : (tile.deltaText || 'Not enough history yet'),
      underTenth: !!tile.underTenth,
      valueText: tile.valueText || null,
      windowText: dir ? (tile.windowText || (tile.days != null ? tile.days + (tile.days === 1 ? ' day' : ' days') : null)) : null,
      marker: dir ? tile.marker || null : null,
      subText: tile.valueText || null,
      deltaText: tile.deltaText || null,
      noteText: null,
    };
  }
  if (!series) return { state: 'missing', label: '', platform: '', pctText: null, subText: null, noteText: null, dir: null, marker: null, windowText: null };
  const t = rosterTile(series, null, ref);
  return {
    ...t,
    role: series.role || null,
    marker: null,
    windowText: t.state === 'ok' && t.subText ? ((/(\d+ days?)/.exec(t.subText) || [])[1] || null) : null,
    subText: t.valueText || null,
  };
}

/**
 * rosterOverview(rows) → { rows:[{ artistId, name, weekText, tiles, closing, why }],
 *   families:[{ family, label, platform, members }], spansLine, windowStart }
 * rows: buildRunningOrder's roster rows ({ artistId, name, weekText, roster }).
 * Each artist's tile is its OWN latest comparison over its own window, the same
 * one its week slide prints (deck-17 P2). `spansLine` is only for the info mark.
 */
export function rosterOverview(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const starts = list.map((r) => r && r.roster && r.roster.week ? r.roster.week.from : null).filter(Boolean).sort();
  const windowStart = starts.length ? starts[0] : null;
  const ends = list.map((r) => r && r.roster && r.roster.week ? r.roster.week.to : null).filter(Boolean).sort();
  const ref = ends.length ? Number(String(ends[ends.length - 1]).slice(0, 4)) : null;
  const FAMILY_ROLE = { spotify_monthly_listeners: 'listeners', apple_plays_28d: 'streams28', followers: 'social' };
  const pick = (r, fam) => {
    const roster = r && r.roster ? r.roster : null;
    const series = roster && Array.isArray(roster.series) ? roster.series.find((x) => x && x.family === fam) : null;
    const tiles = roster && Array.isArray(roster.tiles) ? roster.tiles : [];
    const tile = tiles.find((t) => t && t.role === FAMILY_ROLE[fam] && (!series || !t.label || t.label === series.label)) || null;
    return { tile, series };
  };
  const families = [];
  for (const fam of FAMILY_ORDER) {
    const picked = list.map((r) => pick(r, fam)).filter((p) => p.tile || p.series);
    if (!picked.length) continue;
    const first = picked[0].tile || picked[0].series;
    families.push({ family: fam, label: first.label || '', platform: first.platform || '', members: picked.length });
  }
  const out = list.map((r) => {
    const tiles = families.map((f) => {
      const { tile, series } = pick(r, f.family);
      if (!tile && !series) {
        // A measure this artist lacks: a quiet tile with the same logo and name.
        return { state: 'missing', role: null, label: f.label, platform: f.platform, pctText: null, subText: 'Not captured', noteText: null, dir: null, marker: null, windowText: null };
      }
      return ownTile(tile, series, ref);
    });
    return { artistId: r.artistId, name: r.name, weekText: r.weekText, tiles, closing: r.roster ? r.roster.closing || null : null, unusualChip: r.roster ? r.roster.unusualChip || null : null, coverageChip: r.roster ? r.roster.coverageChip || null : null, why: r.why || null };
  });
  // "A line where spans differ" (§5.7): each artist's week is its own newest
  // capture's week, so name them when they are not the same.
  const weeks = out.filter((r) => r.weekText).map((r) => r.name + ' ' + r.weekText);
  const distinct = new Set(out.map((r) => r.weekText).filter(Boolean));
  const spansLine = distinct.size > 1
    ? 'Weeks differ: ' + weeks.join(' \u00b7 ') + '. Each tile compares one source with its own earlier reading, over the window shown on it.'
    : null;
  return { rows: out, families, spansLine, windowStart };
}

// Artists to present first, in order ({ id, name }). Empty: decks keep their input order.
export const MEETING_ARTIST_ORDER = [];

/** meetingSort(decks) → decks with Elias Thorne first, Delia Marsh second, then the rest in input order. Matches by id, falls back to name. */
export function meetingSort(decks) {
  const list = Array.isArray(decks) ? decks.filter(Boolean) : [];
  const rank = (d) => {
    const name = String((d.result && d.result.deck && d.result.deck.artistName) || d.name || '').trim().toLowerCase();
    let i = MEETING_ARTIST_ORDER.findIndex((m) => m.id === d.artistId);
    if (i < 0) i = MEETING_ARTIST_ORDER.findIndex((m) => m.name.toLowerCase() === name);
    return i < 0 ? MEETING_ARTIST_ORDER.length : i;
  };
  return list.map((d, i) => ({ d, i, r: rank(d) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.d);
}

/**
 * buildRunningOrder({ mode, decks }) → { slides, chapters, total }
 *   mode  'single' | 'roster'
 *   decks [{ artistId, name, result }] where result is the adapter's typed
 *         state ({ state:'ok', deck } | { state:'refused'|'error'|'empty', why })
 * slides: [{ key, artistId, artistName, chapter, posInChapter, chapterLen, slide }]
 */
export function buildRunningOrder({ mode = 'single', decks = [] } = {}) {
  let list = Array.isArray(decks) ? decks.filter(Boolean) : [];
  const out = [];
  const chapters = [];
  if (mode !== 'roster') {
    const d = list[0];
    const res = d && d.result;
    if (!res || res.state !== 'ok') {
      out.push({
        key: 'state', artistId: d ? d.artistId : null, artistName: d ? d.name : '',
        chapter: 0, posInChapter: 1, chapterLen: 1,
        slide: { key: 'state', kind: 'state', state: res ? res.state : 'error', why: res ? res.why : 'Nothing to present.', title: 'Present' },
      });
      return { slides: out, chapters: [], total: out.length };
    }
    const slides = res.deck.slides;
    const weekText = res.deck.week ? res.deck.week.text || '' : '';
    slides.forEach((s, i) => out.push({
      key: s.key, artistId: d.artistId, artistName: res.deck.artistName || d.name, weekText,
      chapter: 0, posInChapter: i + 1, chapterLen: slides.length, slide: s,
    }));
    return { slides: out, chapters: [], total: out.length };
  }

  // Roster: overview first. Artists run in the meeting order (Elias, Delia, rest).
  list = meetingSort(list);
  const rows = list.map((d) => {
    const res = d.result;
    const deck = res && res.state === 'ok' ? res.deck : null;
    return {
      artistId: d.artistId,
      name: (deck && deck.artistName) || d.name,
      weekText: deck && deck.week ? deck.week.text : null,
      roster: deck ? deck.roster : null,
      why: deck ? null : (res && res.why) || 'No slides for this artist this week.',
    };
  });
  out.push({
    key: 'roster-overview', artistId: null, artistName: '', chapter: -1, posInChapter: 1, chapterLen: 1,
    slide: { key: 'roster-overview', kind: 'roster', title: 'All artists', rows, overview: rosterOverview(rows) },
  });
  list.forEach((d, ci) => {
    const res = d.result;
    const deck = res && res.state === 'ok' ? res.deck : null;
    const body = deck ? deck.slides.filter((s) => s.kind !== 'cover') : [];
    const chapterLen = 1 + (deck ? body.length : 1);
    const start = out.length;
    const name = (deck && deck.artistName) || d.name;
    out.push({
      key: 'divider:' + d.artistId, artistId: d.artistId, artistName: name,
      chapter: ci, posInChapter: 1, chapterLen,
      slide: {
        key: 'divider:' + d.artistId, kind: 'divider', title: name,
        index: ci + 1, total: list.length, name,
        weekText: deck && deck.week ? deck.week.text : null,
        slideCount: chapterLen,
        sourcesLine: deck ? ((deck.slides.find((s) => s.kind === 'cover') || {}).sourcesLine || null) : null,
      },
    });
    if (deck) {
      const weekText = deck.week ? deck.week.text || '' : '';
      body.forEach((s, i) => out.push({
        key: d.artistId + ':' + s.key, artistId: d.artistId, artistName: name, weekText,
        chapter: ci, posInChapter: i + 2, chapterLen, slide: s,
      }));
    } else {
      out.push({
        key: d.artistId + ':state', artistId: d.artistId, artistName: name,
        chapter: ci, posInChapter: 2, chapterLen,
        slide: { key: 'state', kind: 'state', state: res ? res.state : 'error', why: res ? res.why : 'Nothing to present.', title: name },
      });
    }
    chapters.push({ artistId: d.artistId, name, start, count: chapterLen });
  });
  return { slides: out, chapters, total: out.length };
}

/** clampIndex(i, total) → a valid 0-based index. */
export function clampIndex(i, total) {
  const n = Math.round(Number(i));
  if (!Number.isFinite(n) || total < 1) return 0;
  return Math.min(Math.max(0, n), total - 1);
}

/** chapterStep(order, index, dir) → the index of the next/previous chapter's first slide. */
export function chapterStep(order, index, dir) {
  const ch = order && Array.isArray(order.chapters) ? order.chapters : [];
  if (!ch.length) return index;
  if (dir > 0) {
    const next = ch.find((c) => c.start > index);
    return next ? next.start : index;
  }
  // Back: to the start of the current chapter first (Keynote habit), then to
  // the previous chapter's start, then to the overview (index 0).
  const cur = ch.slice().reverse().find((c) => c.start <= index);
  if (cur && index > cur.start) return cur.start;
  const prev = ch.slice().reverse().find((c) => c.start < (cur ? cur.start : index));
  return prev ? prev.start : 0;
}

/** pillPosition(order, index) → "Elias Thorne 3/8 · 5/18" (roster) or "5 / 10". */
export function pillPosition(order, index) {
  const s = order && order.slides ? order.slides[index] : null;
  if (!s) return '';
  const pos = (index + 1) + ' / ' + order.total;
  if (!order.chapters || !order.chapters.length || s.chapter < 0) return pos;
  return s.artistName + ' ' + s.posInChapter + '/' + s.chapterLen + ' · ' + (index + 1) + '/' + order.total;
}

/** hasBuild(slide) → does this slide carry the one build (trend, followers)? */
export function hasBuild(slide) {
  if (!slide) return false;
  if (slide.kind === 'trend') return Number.isInteger(slide.buildFrom);
  if (slide.kind === 'followers') return !!(slide.hero && Array.isArray(slide.hero.points) && slide.hero.points.length >= 2);
  return false;
}
