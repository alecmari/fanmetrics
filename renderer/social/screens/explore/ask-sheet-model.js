// screens/explore/ask-sheet-model.js — ASK AS AN ACTION: the pure half.
// (unit 2.7, optimize-16 w2c, 2026-09-27; DESIGN-1.6 §5.6 as reshaped by the
// owner: "Ask becomes an action, not a place".)
//
// Typing a question into ⌘K (or the toolbar search, which opens the same
// palette) lists the questions that match it, each with its computed teaser,
// and Return opens an answer sheet over whatever screen is showing. This
// module is everything that decision needs that is not DOM:
//
//   · questionEntries()  the palette rows for a typed query;
//   · teaserText()       one short line from a family's OWN answer;
//   · fallbackGroups()   the honest "no question matches" list;
//   · evidenceFor()      the compact evidence under an answer, read from the
//                        family's own VM (never a figure composed here);
//   · thirdPerson()      questions are asked about the artist, not "me".
//
// PURE: no DOM, no `window.api`, no wall clock, no module state. Every figure
// comes from a family derivation (answer.js → families/*.js) or that family's
// VM, so a teaser can never disagree with the sheet it opens, and the sheet can
// never disagree with the full-page answer.

import { fmtCount, fmtSigned, fmtDay, fmtRatio } from '../../lib/passport-format.js';
import { ASK_GROUPS, browseGroups, matchIntent, normalizeText } from './ask.js';
import { investigationAnswer, questionSentence, paramsForFamily } from './answer.js';
import { answerFigureText } from './answer-register.js';
import { cleanParams } from './ask.js';
import { geoQuestionUnit } from './families.js';
import { growthVM } from './families/growth.js';
import { outliersVM } from './families/outliers.js';
import { pitchingVM } from './families/pitching.js';
import { geoVM } from './families/geo.js';
import { timingVM, timingFocusPlan } from './families/timing.js';

// ── third person ────────────────────────────────────────────────────────────

/**
 * thirdPerson(q, artist) → the question asked ABOUT the artist (§5.6
 * "Questions use third person"). "my streams" → "Elias Thorne’s streams". With
 * no artist name the text is returned unchanged rather than guessed.
 */
export function thirdPerson(q, artist) {
  const text = String(q == null ? '' : q);
  const name = String(artist || '').trim();
  if (!name) return text;
  const poss = name + '’s';
  // The first "my" names the artist; any later one reads "their", so a
  // question never says the name twice ("Did Elias Thorne’s latest release lift
  // their streams…").
  let n = 0;
  return text.replace(/\b[Mm]y\b/g, () => (n++ === 0 ? poss : 'their'));
}

/**
 * niceQuestion(family, params, lists) → the plain question for a family and
 * its chips: the catalog's own wording when a catalog question has exactly
 * these chips, else the family's template sentence (capitalised). Never a
 * question the family cannot answer.
 */
export function niceQuestion(family, params, { releases = [], songs = [] } = {}) {
  const want = JSON.stringify(cleanParams(family, params || {}));
  for (const g of browseGroups({ releases, songs })) {
    for (const it of g.items) {
      if (it.family === family && JSON.stringify(cleanParams(family, it.params || {})) === want) return it.q;
    }
  }
  const p = cleanParams(family, params || {});
  if (family === 'pitching') {
    return p.view === 'concentration' ? 'Which curators accepted the most of my pitches?' : 'Did pitching pay off overall?';
  }
  if (family === 'timing') {
    return p.metric === 'streams' ? 'What might explain a rise in my streams?' : 'What might explain a rise in Spotify monthly listeners?';
  }
  if (family === 'geo' && p.song) {
    const hit = (songs || []).find((x) => String(x.id) === String(p.song));
    if (hit && hit.title) return `Where did ${hit.title}’s ${geoQuestionUnit(songs, hit.id)} come from?`;
  }
  const t = questionSentence(family, params, { songs, releases }) || '';
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

// ── is this a question? ─────────────────────────────────────────────────────

const Q_WORDS = /^(why|what|which|where|when|who|how|did|does|do|is|are|was|were|has|have|can|show|compare)\b/;

/** A query reads as a question: a question word first, a "?", or 3+ words. */
export function looksLikeQuestion(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return false;
  if (t.endsWith('?')) return true;
  if (Q_WORDS.test(t)) return true;
  return t.split(/\s+/).filter(Boolean).length >= 3;
}

// ── matching a typed query against the question catalog ─────────────────────

const STOP = new Set([
  'a', 'an', 'the', 'my', 'me', 'i', 'of', 'in', 'on', 'for', 'to', 'and', 'or', 'did', 'do', 'does',
  'is', 'are', 'was', 'were', 'which', 'what', 'why', 'how', 'where', 'who', 'when', 'it', 'its',
  'this', 'that', 'than', 'their', 'there', 'by', 'with', 'from', 'most', 'more', 'last', 'over',
]);

/** Extra words a family answers to, beyond its question text. */
const FAMILY_WORDS = Object.freeze({
  growth: 'growth grow grew growing gained gain streams releases release songs top best fastest',
  timing: 'why explain rise rose jump spike drivers driver listeners streams went up',
  outliers: 'posts post best worst viral outlier usual baseline videos reels content',
  trajectories: 'posts first week behave trajectory early',
  pitching: 'pitch pitches pitching playlists playlist curators curator approved accepted submissions',
  geo: 'where country countries city cities geography map listeners fans',
  lift: 'lift release launch after release first weeks',
  launch: 'launch starting start new release latest',
  surges: 'surge surges spike',
});

function _tokens(text) {
  return normalizeText(text).split(' ').filter((w) => w && !STOP.has(w));
}

function _score(queryToks, hayToks) {
  let hit = 0;
  for (const q of queryToks) {
    if (hayToks.some((h) => h === q || (q.length >= 3 && h.startsWith(q)) || (h.length >= 4 && q.startsWith(h)))) hit += 1;
  }
  return hit;
}

function _key(family, params) {
  return family + '|' + JSON.stringify(cleanParams(family, params || {}));
}

/**
 * teaserText(ans, family) → a short line for a palette row, or '' when the
 * answer has not been read. The family's OWN words: a growth or geography
 * answer leads with its figure and unit; every other family's sentence
 * already carries its figure in plain words.
 */
export function teaserText(ans, family) {
  if (!ans || typeof ans !== 'object') return '';
  if (ans.kind !== 'value') return String(ans.sentence || '');
  if (family === 'growth' || family === 'geo' || family === 'lift' || family === 'launch') {
    const fig = answerFigureText(ans);
    if (fig !== null) return joinFigure(fig, ans.unit);
  }
  return String(ans.sentence || '');
}

/** "+27" + "% growth · X" → "+27% growth · X"; otherwise figure, space, unit. */
export function joinFigure(fig, unit) {
  const u = String(unit || '');
  if (!u) return fig;
  return u.startsWith('%') ? fig + u : fig + ' ' + u;
}

/**
 * questionEntries(query, { releases, songs, artist, answerOf, limit }) →
 *   palette rows `{ kind:'question', id, family, params, focus, text, label, sublabel }`.
 *
 * `answerOf(family, params)` returns the family's answer from the already-read
 * payloads, `undefined` while that payload has not been read. Rows come from:
 *   1 · the typed text's own interpretation (ask.js matchIntent — local,
 *       deterministic, the same one the Ask page uses);
 *   2 · every question in the catalog (browseGroups) whose words match.
 * When the query reads as a question and nothing matches, ONE row offers the
 * honest fallback ("No question matches … · see the nearest"), family null.
 */
export function questionEntries(query, {
  releases = [], songs = [], artist = null, answerOf = null, limit = 4,
} = {}) {
  const raw = String(query || '').trim();
  if (raw.length < 3) return [];
  const qToks = _tokens(raw);
  const out = [];
  const seen = new Set();
  const teaser = (family, params) => {
    if (typeof answerOf !== 'function') return '';
    const ans = answerOf(family, params);
    if (ans === undefined) return 'Reading…';
    if (ans === null) return '';
    return teaserText(ans, family);
  };
  const push = (family, params, text, focus, from) => {
    const key = _key(family, params) + (focus ? '|' + focus.title : '');
    if (seen.has(key)) return;
    seen.add(key);
    const label = thirdPerson(text, artist);
    out.push({
      kind: 'question', id: 'q:' + key, family, params: cleanParams(family, params || {}),
      focus: focus || null, text: raw, from, label, sublabel: teaser(family, params),
    });
  };

  const m = matchIntent(raw, { releases, songs });
  if (m && m.ok && m.family) {
    const text = m.focus && m.focus.title && (m.family === 'timing')
      ? `Why did ${m.focus.title} rise?`
      : (niceQuestion(m.family, m.params, { songs, releases }) || raw);
    push(m.family, m.params, text, m.focus || null, 'typed');
  }
  if (qToks.length) {
    const scored = [];
    for (const g of browseGroups({ releases, songs })) {
      for (const it of g.items) {
        const hay = _tokens(it.q + ' ' + g.label + ' ' + (FAMILY_WORDS[it.family] || ''));
        const s = _score(qToks, hay);
        // At least half of the meaningful words must land, so one shared word
        // ("streams") does not list every question.
        if (s > 0 && s * 2 >= qToks.length) scored.push({ it, s });
      }
    }
    scored.sort((a, b) => b.s - a.s);
    for (const { it } of scored) push(it.family, it.params, it.q, null, 'catalog');
  }
  if (!out.length && looksLikeQuestion(raw)) {
    out.push({
      kind: 'question', id: 'q:none:' + normalizeText(raw), family: null, params: {}, focus: null,
      text: raw, from: 'none', label: `Ask “${raw}”`,
      sublabel: 'No question matches this yet · see the nearest ones',
    });
  }
  return out.slice(0, limit);
}

// ── the honest fallback ─────────────────────────────────────────────────────

/**
 * fallbackGroups(text, { releases, songs, artist }) → `[{ id, label, items:[{ family, params, q }] }]`.
 * The families nearest the typed words first (by the same word match the
 * palette uses), then the rest; at most two questions per group. Nothing is
 * answered here: this is the list a reader picks from.
 */
export function fallbackGroups(text, { releases = [], songs = [], artist = null } = {}) {
  const qToks = _tokens(text);
  const groups = browseGroups({ releases, songs }).map((g) => {
    const items = g.items.map((it) => ({
      ...it,
      q: thirdPerson(it.q, artist),
      s: _score(qToks, _tokens(it.q + ' ' + g.label + ' ' + (FAMILY_WORDS[it.family] || ''))),
    })).sort((a, b) => b.s - a.s);
    return { id: g.id, label: g.label, score: items.length ? items[0].s : 0, items: items.slice(0, 2) };
  });
  const order = ASK_GROUPS.map((g) => g.id);
  groups.sort((a, b) => (b.score - a.score) || (order.indexOf(a.id) - order.indexOf(b.id)));
  return groups.map(({ id, label, score, items }) => ({
    id, label, near: score > 0, items: items.map(({ family, params, q }) => ({ family, params, q })),
  }));
}

// ── the answer, as the sheet shows it ───────────────────────────────────────

/**
 * sheetAnswer(family, raw, params) → the answer shape, or null while unread.
 * `raw === undefined` means the family payload has not been read yet.
 */
export function sheetAnswer(family, raw, params) {
  if (raw === undefined) return null;
  return investigationAnswer(family, raw, params);
}

function _clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/**
 * evidenceFor(family, raw, params) → `{ caption, cols:[{label, num}], rows:[[cell…]] }` | null.
 *
 * A compact, real table under the answer: the rows the answer sentence was
 * drawn from, read off the family's own VM (the same one its full page draws).
 * Every cell is a string already formatted by lib/passport-format.js; an
 * absent value prints "—", never 0. `null` when the family has nothing
 * tabular to show (the sheet then shows the answer and the door only).
 */
export function evidenceFor(family, raw, params, { own = null } = {}) {
  if (!raw || raw.unread) return null;
  const p = paramsForFamily(family, params);
  const dash = '—';
  try {
    if (family === 'growth') {
      const g = growthVM(raw, p);
      if (!g.rows.length) return null;
      const byPct = g.rank === 'pct';
      const top = g.rows.slice(0, 5);
      // numbers-17 U5 (owner ruling 2026-10-12): the Gained cell is the COMBINED
      // gain (each service over its own dates, added by the read model); the
      // last column is the per-service breakdown behind it, always shown.
      const cols = [{ label: 'Release' }, { label: 'Services' }, { label: 'Gained, combined', num: true }];
      if (byPct) cols.push({ label: 'Growth', num: true });
      // One pair of readings for every row → said once, in the caption.
      const spans = Array.from(new Set(top.map((r) => (r.from && r.to ? `${fmtDay(r.from)} → ${fmtDay(r.to)}` : ''))));
      const oneSpan = spans.length === 1 && spans[0] ? spans[0] : null;
      if (!oneSpan) cols.push({ label: 'Between readings' });
      cols.push({ label: 'By service' });
      return {
        caption: `Releases ranked by ${byPct ? '% growth' : 'streams gained'}, combined across services · `
          + `${oneSpan || g.winLabel} · each service over its own readings, shown below`,
        cols,
        rows: top.map((r) => {
          const row = [_clip(r.title || 'Untitled release', 40), r.coverage ? r.coverage.replace(/^across /, '') : dash, fmtSigned(r.gained, { absent: dash })];
          if (byPct) row.push(r.pct == null ? dash : `${fmtSigned(Math.round(r.pct))}%`);
          if (!oneSpan) row.push(r.from && r.to ? `${fmtDay(r.from)} → ${fmtDay(r.to)}` : dash);
          const parts = (r.others || []).map((o) => `${o.label} ${fmtSigned(o.abs)}`);
          const left = (r.services || []).filter((x) => !x.included).map((x) => `${x.label} not counted`);
          row.push(parts.concat(left).concat([r.span || '', r.tracks || '']).filter(Boolean).join(' · ') || dash);
          return row;
        }),
      };
    }
    if (family === 'outliers') {
      const o = outliersVM(raw, p);
      if (!o.dots.length) return null;
      const dots = o.dots.slice().sort((a, b) => (o.dir === 'below' ? a.ratio - b.ratio : b.ratio - a.ratio));
      return {
        caption: `Posts ${o.dir === 'below' ? 'furthest below' : 'furthest above'} their own account’s usual · each account measured against itself`,
        cols: [{ label: 'Post' }, { label: 'Posted' }, { label: 'Figure', num: true }, { label: 'vs its account median', num: true }],
        rows: dots.slice(0, 5).map((d) => [
          _clip(d.caption || 'Untitled post', 54) + (d.handle ? ` · @${d.handle}` : ''),
          d.publishedAt ? fmtDay(d.publishedAt) : dash,
          d.value == null ? dash : `${fmtCount(d.value)} ${d.metric || ''}`.trim(),
          fmtRatio(d.ratio, { absent: dash }),
        ]),
      };
    }
    if (family === 'pitching') {
      const v = pitchingVM(raw, p);
      if (v.unread || !v.submitted) return null;
      if (v.view === 'concentration' && v.concentration && v.concentration.top.length) {
        return {
          caption: `Curators ranked by accepted pitches · of ${fmtCount(v.concentration.totalAccepted)} accepted`,
          cols: [{ label: 'Curator' }, { label: 'Accepted', num: true }, { label: 'Share', num: true }],
          rows: v.concentration.top.map((t) => [
            _clip(t.name || 'Unnamed curator', 40), fmtCount(t.accepted), `${Number(t.share).toFixed(1)}%`,
          ]),
        };
      }
      // Payoff: the answer's own provenance line already states every count
      // (submitted, resolved, pending, cost), so a table would say it twice.
      return null;
    }
    if (family === 'geo') {
      const g = geoVM(raw, p);
      if (!g.available || !Array.isArray(g.countries) || !g.countries.length) return null;
      const unit = g.unitWord || 'plays';
      return {
        caption: `Where ${g.selected ? g.selected.title : 'this song'}’s captured ${unit} came from`
          + (g.capturedAt ? ` · captured ${fmtDay(g.capturedAt)}` : ''),
        cols: [{ label: 'Country' }, { label: unit.charAt(0).toUpperCase() + unit.slice(1), num: true }, { label: 'Share of captured', num: true }],
        rows: g.countries.slice(0, 5).map((c) => [
          _clip(c.name || c.code || 'Unnamed', 32),
          fmtCount(c.value, { absent: dash }),
          g.total > 0 && Number.isFinite(Number(c.value)) ? `${Math.round((Number(c.value) / g.total) * 100)}%` : dash,
        ]),
      };
    }
    if (family === 'timing') {
      const v = timingVM(raw, p);
      // A "why did X rise" answer is led by the catalog rise overlapping X's
      // own window (timingFocusedAnswer); its evidence is THAT rise's events.
      const rise = own ? timingFocusPlan(v, own).primary : (v && v.topRise);
      const cands = rise && Array.isArray(rise.candidates) ? rise.candidates : [];
      if (!cands.length) return null;
      return {
        caption: `What came around the ${v.metricNoun} rise of ${fmtDay(rise.windowStart)} – ${fmtDay(rise.windowEnd)} · timing only, never a cause`,
        cols: [{ label: 'Event' }, { label: 'Date' }, { label: 'Timing' }],
        rows: cands.slice(0, 5).map((c) => [
          _clip(c.title || 'Untitled', 52) + (c.postType ? ` · ${c.postType}` : (c.releaseType ? ` · ${c.releaseType}` : '')),
          c.at ? fmtDay(c.at) : dash,
          c.relation === 'co-occurred' ? 'around the same time' : 'before the rise',
        ]),
      };
    }
  } catch (_) {
    return null;
  }
  return null;
}

/**
 * pinDiff(pin, ans) → `null` when nothing moved, else the sentence that says
 * what changed since the pin was made (§5.6 "numbers changed since pinned").
 */
export function pinDiff(pin, ans) {
  if (!pin || !ans) return null;
  const fig = ans.kind === 'value' ? answerFigureText(ans) : null;
  const sameFig = String(pin.fig == null ? '' : pin.fig) === String(fig == null ? '' : fig);
  const sameSentence = String(pin.sentence || '') === String(ans.sentence || '');
  if (sameFig && sameSentence) return null;
  const then = String(pin.sentence || '');
  const bare = pin.fig != null ? String(pin.fig).replace(/^[+\u2212±]/, '') : '';
  const extra = bare && !then.includes(bare) ? ` (${pin.fig}${pin.unit ? ' ' + pin.unit : ''})` : '';
  return `Numbers changed since pinned on ${fmtDay(pin.pinnedAt)}. Then: ${then}${extra}.`;
}

/**
 * sheetFigure(family, params, ans) → the figure line's text, or null when the
 * answer sentence already states it (one fact is printed once per surface).
 * A payoff rate is a percent, and says so.
 */
export function sheetFigure(family, params, ans) {
  if (!ans || ans.kind !== 'value') return null;
  let fig = answerFigureText(ans);
  if (fig === null) return null;
  const bare = fig.replace(/^[+\u2212±]/, '');
  if (String(ans.sentence || '').includes(bare)) return null;
  if (family === 'pitching' && cleanParams('pitching', params || {}).view !== 'concentration') fig += '%';
  return fig;
}
