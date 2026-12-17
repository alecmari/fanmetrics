// components/answer-sheet.js — THE ANSWER SHEET (unit 2.7 "Ask as an action",
// optimize-16 w2c, 2026-09-27; DESIGN-1.6 §5.6, §3.2 "Palette and sheets",
// §3.4 Reduce Motion, §7 keyboard).
//
// Owner ruling 2026-09-27: "Ask becomes an action, not a place." Typing a
// question into ⌘K (or the toolbar search, which opens the same palette) and
// pressing Return opens THIS sheet over whatever screen is showing:
//
//   the question (third person) · the answer sentence and its figure ·
//   the evidence it was drawn from · how it was answered and as of when ·
//   Pin to report · Add note · Open full answer · Done
//
// A question Ask cannot answer gets the honest fallback instead: nothing is
// guessed, and the nearest question families are listed to pick from.
//
// WHERE IT LIVES. Like the palette (components/palette-mount.js) the sheet
// mounts OUTSIDE `#app`, into its own `#answer-sheet-root` on <body>, so the
// app's wholesale repaints never rebuild it and a repaint of the sheet never
// costs a whole-app render. Its interactions still route through app.js's ONE
// delegated `data-action` dispatcher on `document` (registered below), so no
// app.js change is needed. The sheet is opaque (`--sf-overlay`): it carries a
// chart/table, and content is never glass (tests/no-content-glass.test.js).
// The dimming scrim is a SIBLING of the sheet, never its ancestor.
//
// KEYBOARD (§7). While open: focus is inside the sheet (the question heading
// on open), Tab and ⇧Tab cycle inside it, Escape closes it and returns focus
// to the control that opened it. ⌘K still opens the palette over the sheet,
// and the sheet's own keys stand aside while the palette is open.
//
// MOTION (§3.2). Opens on the sheet spring (--spring-sheet-dur, --spring),
// grown from the top of the content area; closes with a 150ms fade. Reduce
// Motion: a 150ms opacity fade both ways (§3.4). Numbers never tween.

import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { registerActions } from '../core/events.js';
import { showToast } from '../core/toast.js';
import { navigateTo, onRouteLeave } from '../router/index.js';
import { focusablesIn } from './dialog-focus.js';
import { topLayer, watchLayer } from '../core/focus-layers.js';
import { fmtDay } from '../lib/passport-format.js';
import { renderChart, renderIntervalBars } from './chart-kernel.js';
import { accountLabel, platformLogo, multiplierBar, infoTip } from './figure-kit.js';
import { fmtCount, fmtCompact, fmtPct } from '../lib/passport-format.js';
import { outliersVM } from '../screens/explore/families/outliers.js';
import { pitchingVM } from '../screens/explore/families/pitching.js';
import { geoVM } from '../screens/explore/families/geo.js';
import { timingVM, timingFocusPlan } from '../screens/explore/families/timing.js';
import { openJournalFor } from '../screens/journal/adapter.js';
import {
  thirdPerson, sheetAnswer, evidenceFor, fallbackGroups, teaserText, pinDiff, sheetFigure, niceQuestion, joinFigure,
} from '../screens/explore/ask-sheet-model.js';
import {
  askCacheOf, cachedFamily, cachedAnswer, ensureAskFamily, ensureAskCache, askLists,
} from '../screens/explore/ask-cache.js';
import {
  addAnswerPin, removeAnswerPin, findAnswerPin,
} from '../screens/explore/ask-pins.js';
import { answerFigureText } from '../screens/explore/answer-register.js';
import { paramsForFamily } from '../screens/explore/answer.js';
import { defaultParams, familyById, isFamily } from '../screens/explore/families.js';
import { cleanParams } from '../screens/explore/ask.js';
import { growthVM } from '../screens/explore/families/growth.js';
import { timingFocusedAnswer, timingOwnRise } from '../screens/explore/families/timing.js';
// 2026-09-27 optimize-16 — the Questions library's stored-data questions.
import { questionById, isQuestion } from '../screens/explore/questions/catalog.js';
import { cachedQuestion, ensureQuestion } from '../screens/explore/questions/loaders.js';

export const SHEET_ROOT_ID = 'answer-sheet-root';
const SHEET_SEL = '.ask-sheet';
const CLOSE_MS = 150;

let _seq = 0;
let _state = null; // the ONE shared state object (the dispatcher's ctx)
let _opener = null; // selector of the control that opened the sheet
let _closeTimer = null;

// ── state helpers (pure) ────────────────────────────────────────────────────

function _artistName(state) {
  if (!state) return null;
  if (state.artistName) return String(state.artistName);
  const list = state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists : [];
  const hit = list.find((a) => a && a.id === state.activeArtistId);
  return hit && hit.name ? String(hit.name) : null;
}

/** The sheet's slice, repaired (the view never trusts a stored shape). */
export function sheetSlice(state) {
  const s = state && state.answerSheet;
  if (!s || typeof s !== 'object') return null;
  const family = isFamily(s.family) ? s.family : null;
  const qid = !family && isQuestion(s.qid) ? String(s.qid) : null;
  return {
    seq: Number(s.seq) || 0,
    mode: family ? 'answer' : (qid ? 'question' : 'fallback'),
    qid,
    family,
    params: family ? cleanParams(family, s.params || {}) : {},
    focus: s.focus && s.focus.title ? { kind: s.focus.kind || 'release', title: String(s.focus.title) } : null,
    q: typeof s.q === 'string' ? s.q : '',
    text: typeof s.text === 'string' ? s.text : '',
  };
}

/** The answer the sheet shows, or `undefined` while its reads are in flight. */
export function sheetAnswerOf(state, sh) {
  if (!sh || !sh.family) return undefined;
  const raw = cachedFamily(state, sh.family);
  if (raw === undefined) return undefined;
  if (sh.family === 'timing' && sh.focus) {
    const c = askCacheOf(state);
    if (!c || !c.findings) return undefined;
    const full = paramsForFamily('timing', sh.params);
    return timingFocusedAnswer(raw, full, sh.focus, timingOwnRise(sh.focus, c.findings), { artist: _artistName(state) });
  }
  return sheetAnswer(sh.family, raw, sh.params);
}

// ── HTML (pure strings) ─────────────────────────────────────────────────────

function _evidenceTable(ev) {
  const head = ev.cols.map((c) => `<th scope="col"${c.num ? ' class="num"' : ''}>${escapeHtml(c.label)}</th>`).join('');
  const body = ev.rows.map((r) => '<tr>' + r.map((cell, i) => (i === 0
    ? `<th scope="row">${escapeHtml(cell)}</th>`
    : `<td${ev.cols[i] && ev.cols[i].num ? ' class="num n"' : ''}>${escapeHtml(cell)}</td>`)).join('') + '</tr>').join('');
  return '<figure class="ask-sheet-ev">'
    + `<figcaption class="ask-sheet-ev-cap">${escapeHtml(ev.caption)}</figcaption>`
    + '<div class="ask-sheet-ev-scroll"><table class="ask-sheet-table">'
    + `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></figure>`;
}

function _loadingBody(artist) {
  return '<div class="ask-sheet-loading" role="status">'
    + `<p class="ask-sheet-wait">Reading ${escapeHtml(artist || 'this artist')}’s captures on this Mac…</p>`
    + '<span class="ask-sheet-skel ask-sheet-skel--lede" aria-hidden="true"></span>'
    + '<span class="ask-sheet-skel ask-sheet-skel--fig" aria-hidden="true"></span>'
    + '<span class="ask-sheet-skel ask-sheet-skel--ev" aria-hidden="true"></span>'
    + '</div>';
}

function _focusLine(state, sh) {
  if (!sh.focus || sh.family !== 'growth') return '';
  const raw = cachedFamily(state, 'growth');
  if (!raw || raw.unread) return '';
  const g = growthVM(raw, paramsForFamily('growth', sh.params));
  const want = String(sh.focus.title).toLowerCase();
  const at = g.rows.findIndex((r) => String(r.title || '').toLowerCase() === want);
  const line = at >= 0
    ? `${sh.focus.title} is #${at + 1} of ${g.rows.length} releases that grew in this window.`
    : `${sh.focus.title} has no measured gain in this window, so it is not in this ranking.`;
  return `<p class="ask-sheet-note">${escapeHtml(line)}</p>`;
}

// ── 2026-09-27 optimize-16 cmdk · FIGURE FIRST ─────────────────────────────
// Owner bar: the answer reads as a figure, then a picture, then ONE plain
// sentence; the method sits behind ⓘ. Every graphic below is drawn from the
// family's own VM (the same rows its full page draws); services and accounts
// are never added together (streams across services are, as one combined
// figure with its breakdown), and timing is never read as cause.

const _clip = (t, n) => { const x = String(t == null ? '' : t).replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };

/** A horizontal bar list (each row: lead · label · bar · figure). Pure. */
function _barList(rows, { caption = '' } = {}) {
  const list = rows.filter((r) => r && Number.isFinite(r.v) && r.v > 0);
  if (!list.length) return '';
  const max = Math.max(...list.map((r) => r.v));
  return '<figure class="ask-bars">'
    + (caption ? `<figcaption class="ask-bars-cap">${escapeHtml(caption)}</figcaption>` : '')
    + '<ol class="ask-bars-list">'
    + list.map((r) => `<li class="ask-bar">`
      + `<span class="ask-bar-lead">${r.lead || ''}<span class="ask-bar-t">${escapeHtml(r.label)}</span></span>`
      + `<span class="ask-bar-track" aria-hidden="true"><span class="ask-bar-fill" style="--ask-w:${Math.max(3, Math.round((r.v / max) * 100))}%"></span></span>`
      + `<span class="ask-bar-n n">${escapeHtml(r.fig)}</span></li>`).join('')
    + '</ol></figure>';
}

/** The timing strip: the rise window as a band on a date axis, its events as dots. */
function _timingStrip(rise, metricNoun) {
  const day = (iso) => { const t = Date.parse(String(iso || '').slice(0, 10)); return Number.isFinite(t) ? t : null; };
  const a = day(rise.windowStart); const b = day(rise.windowEnd);
  if (a === null || b === null) return '';
  const evs = (rise.candidates || []).slice(0, 5).map((c) => ({ c, t: day(c.at) })).filter((e) => e.t !== null);
  const lo = Math.min(a, ...evs.map((e) => e.t)); const hi = Math.max(b, ...evs.map((e) => e.t));
  const span = Math.max(1, hi - lo);
  const at = (t) => 6 + ((t - lo) / span) * 88;
  const css = (n) => `${n.toFixed(2)}${'%'}`; // a CSS position, not a displayed percent
  return `<figure class="ask-strip" aria-label="${escapeHtml(`The ${metricNoun} rise between ${fmtDay(rise.windowStart)} and ${fmtDay(rise.windowEnd)}, and ${evs.length} events around it`)}">`
    + '<div class="ask-strip-track" aria-hidden="true">'
    + `<span class="ask-strip-band" style="left:${css(at(a))};width:${css(Math.max(1.5, at(b) - at(a)))}"></span>`
    + evs.map((e, i) => `<span class="ask-strip-dot${e.c.relation === 'co-occurred' ? ' is-co' : ''}" style="left:${css(at(e.t))}" title="${escapeHtml(`${_clip(e.c.title, 60)} · ${fmtDay(e.c.at)}`)}"><span class="ask-strip-i">${i + 1}</span></span>`).join('')
    + '</div>'
    + `<div class="ask-strip-axis" aria-hidden="true"><span>${escapeHtml(fmtDay(new Date(lo).toISOString().slice(0, 10)))}</span><span>${escapeHtml(fmtDay(new Date(hi).toISOString().slice(0, 10)))}</span></div>`
    + '<ol class="ask-strip-legend">' + evs.map((e, i) => `<li><span class="ask-strip-i" aria-hidden="true">${i + 1}</span>`
      + `<span class="ask-strip-t">${escapeHtml(_clip(e.c.title, 56))}</span>`
      + `<span class="ask-strip-w">${escapeHtml(fmtDay(e.c.at))} · ${e.c.relation === 'co-occurred' ? 'around the same time' : 'before the rise'}</span></li>`).join('')
    + '</ol></figure>';
}

/**
 * _graphic(state, sh, ans) → { win, subject, chart } for a value answer.
 *   win     — the window the figure covers, named in words
 *   subject — kit HTML naming the account/service the figure is about
 *   chart   — the picture (kernel chart or kit bars), '' when there is none
 */
export function answerGraphic(state, sh, ans) {
  const out = { win: '', subject: '', chart: '', approx: false };
  const raw = cachedFamily(state, sh.family);
  if (!raw || raw.unread) return out;
  const p = paramsForFamily(sh.family, sh.params);
  try {
    if (sh.family === 'lift') {
      out.win = 'Daily streams either side of the release';
      if (Array.isArray(ans.series) && ans.series.length >= 2) {
        out.chart = '<div class="ask-sheet-chart">' + renderChart({
          id: 'ask-lift', label: 'Daily streams', noun: 'streams', metricKind: 'delta', points: ans.series.map(([t, v]) => ({ t, v })),
        }, { width: 640, height: 150, legend: false }) + '</div>';
      }
    } else if (sh.family === 'growth') {
      const g = growthVM(raw, p);
      out.win = `Streams gained · ${g.winLabel}`;
      const top = g.rows[0];
      // numbers-17 U5: the figure is the COMBINED gain; the subject names what it covers.
      if (top && top.coverage) out.subject = `<span class="ask-subj"><span>${escapeHtml(top.coverage.replace(/^across /, '') + (top.span ? ' · ' + top.span : ''))}</span></span>`;
      const byPct = g.rank === 'pct';
      out.chart = _barList(g.rows.slice(0, 5).map((r) => ({
        lead: '',
        label: _clip(r.title || 'Untitled release', 34),
        v: byPct ? Number(r.pct) : Number(r.gained),
        fig: byPct ? fmtPct(r.pct, { signed: true, absent: '—' }) : `+${fmtCompact(r.gained)}`,
      })), { caption: `Each release's combined gain across services, each service over its own dates` });
    } else if (sh.family === 'outliers') {
      const o = outliersVM(raw, p);
      const dots = o.dots.slice().sort((a, b) => (o.dir === 'below' ? a.ratio - b.ratio : b.ratio - a.ratio)).slice(0, 4);
      out.win = o.dir === 'below' ? 'Posts furthest below their account’s usual' : 'Posts furthest above their account’s usual';
      const lead = dots[0];
      if (lead) out.subject = `<span class="ask-subj">${accountLabel(lead.basePlatform || lead.platformKey, lead.handle)}</span>`;
      if (dots.length) {
        out.chart = '<figure class="ask-bars ask-bars--mult"><figcaption class="ask-bars-cap">Each post against its own account’s median · accounts are never compared to each other</figcaption><ol class="ask-bars-list">'
          + dots.map((d) => {
            const lane = (o.lanes || []).find((l) => l.platformKey === d.platformKey && l.handle === d.handle);
            return '<li class="ask-bar ask-bar--mult">'
              + `<span class="ask-bar-lead">${accountLabel(d.basePlatform || d.platformKey, d.handle)}<span class="ask-bar-t">${escapeHtml(_clip(d.caption || 'Untitled post', 44))}</span></span>`
              + multiplierBar(d.ratio, { usual: lane ? lane.median : null, unit: d.metric || '', tone: o.dir === 'below' ? 'bad' : 'good' })
              + `<span class="ask-bar-n n">${escapeHtml(d.value == null ? '—' : `${fmtCompact(d.value)} ${d.metric || ''}`.trim())}</span></li>`;
          }).join('') + '</ol></figure>';
      }
    } else if (sh.family === 'timing') {
      const v = timingVM(raw, p);
      const c = askCacheOf(state);
      const own = sh.focus && c && c.findings ? timingOwnRise(sh.focus, c.findings) : null;
      const rise = own ? timingFocusPlan(v, own).primary : v.topRise;
      if (rise) {
        out.win = `${fmtDay(rise.windowStart)} – ${fmtDay(rise.windowEnd)}`;
        const isGauge = v.metric === 'listeners';
        // Streams: each detected rise is a real per-window amount → interval
        // bars. Monthly listeners is a ROLLING gauge: a difference of two
        // rolling windows is not an amount (K18), so no bars — the window strip only.
        if (!isGauge && v.rises.length >= 2) {
          out.chart += '<div class="ask-sheet-chart">' + renderIntervalBars({
            id: 'ask-rises', label: `Rises in ${v.metricNoun}`, noun: v.metricUnit || 'streams', metricKind: 'delta',
            intervals: v.rises.map((r) => ({ from: r.windowStart, to: r.windowEnd, v: r.delta })),
          }, { width: 640, height: 130 }) + '</div>';
        }
        out.chart += _timingStrip(rise, v.metricNoun);
      }
    } else if (sh.family === 'pitching') {
      const v = pitchingVM(raw, p);
      if (v.view === 'concentration' && v.concentration && v.concentration.top.length) {
        out.win = 'Accepted pitches, all time';
        out.chart = _barList(v.concentration.top.slice(0, 5).map((t) => ({
          lead: '', label: _clip(t.name || 'Unnamed curator', 34), v: Number(t.accepted), fig: fmtCount(t.accepted),
        })), { caption: `Of ${fmtCount(v.concentration.totalAccepted)} accepted pitches` });
      }
    } else if (sh.family === 'geo') {
      const g = geoVM(raw, p);
      if (g.available && Array.isArray(g.countries) && g.countries.length) {
        out.win = g.capturedAt ? `Captured ${fmtDay(g.capturedAt)}` : '';
        if (g.platform) out.subject = `<span class="ask-subj">${platformLogo(g.platform, 14)}</span>`;
        out.chart = _barList(g.countries.slice(0, 6).map((c) => ({
          lead: '', label: _clip(c.name || c.code || 'Unnamed', 28), v: Number(c.value),
          fig: g.total > 0 ? fmtPct((Number(c.value) / g.total) * 100) : fmtCompact(c.value),
        })), { caption: `Share of ${g.selected ? g.selected.title : 'this song'}’s captured ${g.unitWord || 'plays'}` });
      }
    }
  } catch (_) { /* a graphic never breaks the answer */ }
  return out;
}

/** A stored-data question's body: figure, picture, one sentence, method behind ⓘ. */
function _questionBody(state, sh, ans, artist) {
  if (ans === undefined) return _loadingBody(artist);
  const method = [ans && ans.method, `Read from ${artist || 'this artist'}’s captures on this Mac; nothing is sent anywhere.`].filter(Boolean).join(' ');
  if (!ans || ans.status !== 'ok') {
    return `<p class="ask-sheet-lede">${escapeHtml((ans && ans.empty) || 'This question has no answer for this artist yet.')}${method ? infoTip(method, { label: 'How this is worked out' }) : ''}</p>`
      + '<p class="ask-sheet-why">Nothing is filled in: a missing reading is shown as missing, never as 0.</p>';
  }
  const parts = [];
  parts.push('<div class="ask-hero">'
    + `<p class="ask-hero-fig"><span class="ask-hero-n n">${ans.approx ? '≈&#8201;' : ''}${escapeHtml(ans.fig)}</span>`
    + (ans.unit ? `<span class="ask-hero-u">${escapeHtml(ans.unit)}</span>` : '') + '</p>'
    + ((ans.subject || ans.win) ? `<p class="ask-hero-win">${ans.subject ? `<span class="ask-subj"><span>${escapeHtml(ans.subject)}</span></span>` : ''}${ans.win ? `<span>${escapeHtml(ans.win)}</span>` : ''}</p>` : '')
    + '</div>');
  let line = '';
  if (Array.isArray(ans.series) && ans.series.length >= 2) {
    try {
      line = '<div class="ask-sheet-chart">' + renderChart({
        id: 'ask-q-' + sh.qid, label: ans.unit || 'Value', noun: ans.unit || 'value', metricKind: 'rolling:28d', points: ans.series.map((p) => ({ t: p.t, v: p.v })),
      }, { width: 640, height: 150, legend: false }) + '</div>';
    } catch (_) { line = ''; }
  }
  if (line) parts.push(line);
  else if (Array.isArray(ans.bars) && ans.bars.length) {
    parts.push(_barList(ans.bars.map((b) => ({ lead: '', label: b.sub ? `${b.label} · ${b.sub}` : b.label, v: Number(b.v) || 0, fig: b.fig })), { caption: ans.win || '' }));
  }
  parts.push(`<p class="ask-sheet-lede ask-sheet-lede--after">${escapeHtml(ans.sentence)}${infoTip(method, { label: 'How this is worked out' })}</p>`);
  return parts.join('');
}

function _answerBody(state, sh, ans, artist) {
  if (ans === undefined) return _loadingBody(artist);
  const parts = [];
  const method = [ans.prov && ans.prov !== ans.why ? ans.prov : '', ans.asOf ? `As of ${fmtDay(ans.asOf)}.` : '',
    `Read from ${artist || 'this artist'}’s captures on this Mac; nothing is sent anywhere.`].filter(Boolean).join(' ');
  if (ans.kind === 'value') {
    const gr = answerGraphic(state, sh, ans);
    const fig = answerFigureText(ans);
    let unit = String(ans.unit || '').split(' · ')[0];
    let figText = fig;
    if (figText !== null && sh.family === 'pitching' && cleanParams('pitching', sh.params || {}).view !== 'concentration') figText += '%';
    if (figText !== null && unit.startsWith('%')) { figText += '%'; unit = unit.slice(1).trim(); }
    const rounded = !!(ans.rounded || ans.approx || gr.approx);
    parts.push('<div class="ask-hero">'
      + (figText !== null ? `<p class="ask-hero-fig"><span class="ask-hero-n n">${rounded ? '≈&#8201;' : ''}${escapeHtml(figText)}</span>`
        + (unit ? `<span class="ask-hero-u">${escapeHtml(unit)}</span>` : '') + '</p>' : '')
      + ((gr.win || gr.subject) ? `<p class="ask-hero-win">${gr.subject}${gr.win ? `<span>${escapeHtml(gr.win)}</span>` : ''}</p>` : '')
      + '</div>');
    if (gr.chart) parts.push(gr.chart);
    else {
      const c = askCacheOf(state);
      const own = sh.family === 'timing' && sh.focus && c && c.findings ? timingOwnRise(sh.focus, c.findings) : null;
      const ev = evidenceFor(sh.family, cachedFamily(state, sh.family), sh.params, { own });
      if (ev && ev.rows.length) parts.push(_evidenceTable(ev));
    }
    parts.push(`<p class="ask-sheet-lede ask-sheet-lede--after">${escapeHtml(_oneSentence(ans.sentence))}${infoTip(method, { label: 'How this was answered' })}</p>`);
  } else {
    parts.push(`<p class="ask-sheet-lede">${escapeHtml(_oneSentence(ans.sentence))}${infoTip(method, { label: 'How this was answered' })}</p>`);
    if (ans.why) parts.push(`<p class="ask-sheet-why">${escapeHtml(ans.why)}</p>`);
  }
  parts.push(_focusLine(state, sh));
  const pin = findAnswerPin(state.activeArtistId, sh.family, sh.params, sh.focus);
  const moved = pinDiff(pin, ans);
  if (moved) parts.push(`<p class="ask-sheet-moved" role="status">${escapeHtml(moved)}</p>`);
  return parts.join('');
}

/** Words that end in a full stop without ending a sentence ("September
 *  (feat. X)" must not be cut at "feat."). Lower-cased, without the stop. */
const _ABBREV = new Set(['feat', 'ft', 'vs', 'e.g', 'i.e', 'approx', 'no', 'st', 'mr', 'mrs', 'dr', 'etc', 'vol']);
const _OPEN = { '(': ')', '[': ']', '“': '”', '‘': '’' };

/** The first sentence only, closed with a full stop (the rest lives behind ⓘ).
 *  A stop does not end the sentence when it closes a common abbreviation or
 *  sits inside unclosed brackets or quotes. Exported for tests. */
export function oneSentence(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const stack = [];
  let dq = false; // straight double quotes toggle
  let end = -1;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (_OPEN[ch]) { stack.push(_OPEN[ch]); continue; }
    if (stack.length && ch === stack[stack.length - 1]) { stack.pop(); continue; }
    if (ch === '"') { dq = !dq; continue; }
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    // The terminator run ends at the next space (or the end), allowing
    // closing quotes/brackets right after the stop: 'he said "hi."'.
    let j = i + 1;
    while (j < t.length && /[.!?”’")\]]/.test(t[j])) {
      if (t[j] === '"') dq = !dq;
      else if (stack.length && t[j] === stack[stack.length - 1]) stack.pop();
      j++;
    }
    i = j - 1;
    if (j < t.length && t[j] !== ' ') continue;
    // Inside unclosed brackets or quotes the stop does not end the sentence.
    if (stack.length || dq) continue;
    // A lower-case word next means the sentence runs on ('"Go." today').
    if (j < t.length && /[a-z]/.test(t[j + 1] || '')) continue;
    if (ch === '.') {
      const word = (/([A-Za-z.]+)$/.exec(t.slice(0, i)) || [])[1] || '';
      if (_ABBREV.has(word.toLowerCase())) continue;
    }
    end = j;
    break;
  }
  const first = end > 0 ? t.slice(0, end) : t;
  return /[.!?][”’")\]]*$/.test(first) ? first : first + '.';
}
const _oneSentence = oneSentence;

function _fallbackBody(state, sh, artist) {
  const lists = askLists(state);
  const groups = fallbackGroups(sh.text, { ...lists, artist });
  const near = groups.filter((g) => g.near);
  const show = near.length ? near.slice(0, 3) : groups.map((g) => ({ ...g, items: g.items.slice(0, 1) }));
  const rows = show.map((g) => '<section class="ask-sheet-group" aria-label="' + escapeHtml(g.label) + '">'
    + `<h3 class="ask-sheet-gh">${escapeHtml(g.label)}</h3><ul class="ask-sheet-glist">`
    + g.items.map((it) => {
      const ans = cachedAnswer(state, it.family, it.params);
      const t = ans === undefined ? '' : teaserText(ans, it.family);
      return '<li><button type="button" class="ask-sheet-gq" data-action="ask-sheet-ask"'
        + ` data-family="${escapeHtml(it.family)}" data-params="${escapeHtml(JSON.stringify(it.params || {}))}"`
        + ` data-q="${escapeHtml(it.q)}">`
        + `<span class="ask-sheet-gq-q">${escapeHtml(it.q)}</span>`
        + (t ? `<span class="ask-sheet-gq-t">${escapeHtml(t)}</span>` : '')
        + '</button></li>';
    }).join('') + '</ul></section>').join('');
  return `<p class="ask-sheet-lede">No question Ask can answer matches “${escapeHtml(sh.text)}”.</p>`
    + '<p class="ask-sheet-why">Nothing is guessed: Ask only answers questions it can compute from '
    + `${escapeHtml(artist || 'this artist')}’s captures. ${near.length ? 'The nearest ones:' : 'These are the questions it can answer:'}</p>`
    + `<div class="ask-sheet-groups">${rows}</div>`;
}

function _foot(state, sh, ans) {
  if (sh.mode === 'question') {
    return `<button type="button" class="ask-sheet-btn" data-action="ask-sheet-note" data-fkey="note">${icon('note', { size: 13 })} Add note…</button>`
      + '<button type="button" class="ask-sheet-btn" data-action="questions-open" data-fkey="all">All questions</button>'
      + '<span class="ask-sheet-sp"></span>'
      + '<button type="button" class="ask-sheet-btn ask-sheet-btn--primary" data-action="ask-sheet-close" data-fkey="done">Done</button>';
  }
  if (sh.mode === 'fallback') {
    return '<button type="button" class="ask-sheet-btn" data-action="ask-sheet-all" data-fkey="all">All questions</button>'
      + '<span class="ask-sheet-sp"></span>'
      + '<button type="button" class="ask-sheet-btn ask-sheet-btn--primary" data-action="ask-sheet-close" data-fkey="done">Done</button>';
  }
  const pin = findAnswerPin(state.activeArtistId, sh.family, sh.params, sh.focus);
  const canPin = !!(ans && ans.kind === 'value');
  const pinBtn = pin
    ? `<button type="button" class="ask-sheet-btn ask-sheet-btn--on" data-action="ask-sheet-pin" data-fkey="pin" aria-pressed="true" title="Pinned on this Mac. Click to unpin.">${icon('check', { size: 13 })} Pinned</button>`
    : `<button type="button" class="ask-sheet-btn" data-action="ask-sheet-pin" data-fkey="pin" aria-pressed="false"${canPin ? '' : ' disabled aria-disabled="true" title="Only an answer with a figure can be pinned."'}>${icon('pin', { size: 13 })} Pin to report</button>`;
  return pinBtn
    + `<button type="button" class="ask-sheet-btn" data-action="ask-sheet-note" data-fkey="note">${icon('note', { size: 13 })} Add note…</button>`
    + '<span class="ask-sheet-sp"></span>'
    + `<button type="button" class="ask-sheet-btn" data-action="ask-sheet-full" data-fkey="full">Open full answer ${icon('chevron-right', { size: 12 })}</button>`
    + '<button type="button" class="ask-sheet-btn ask-sheet-btn--primary" data-action="ask-sheet-close" data-fkey="done">Done</button>';
}

/** The body and footer, the two regions a repaint patches. */
export function answerSheetRegions(state) {
  const sh = sheetSlice(state);
  if (!sh) return null;
  const artist = _artistName(state);
  const ans = sh.mode === 'answer' ? sheetAnswerOf(state, sh) : (sh.mode === 'question' ? cachedQuestion(state, sh.qid) : null);
  const body = sh.mode === 'answer' ? _answerBody(state, sh, ans, artist)
    : (sh.mode === 'question' ? _questionBody(state, sh, ans, artist) : _fallbackBody(state, sh, artist));
  return { sh, body, foot: _foot(state, sh, ans) };
}

/**
 * answerSheetHtml(state) → HTML string ('' when closed). Pure.
 * `enter` adds the opening motion class (first mount only).
 */
export function answerSheetHtml(state, { enter = false } = {}) {
  const r = answerSheetRegions(state);
  if (!r) return '';
  const { sh, body, foot } = r;
  const artist = _artistName(state);
  const q = sh.mode === 'fallback' ? `“${sh.text}”` : sh.mode === 'question' ? (sh.q || thirdPerson(questionById(sh.qid).q, artist)) : (sh.q || thirdPerson(niceQuestion(sh.family, sh.params, askLists(state)), artist));
  return `<div class="ask-sheet-layer${enter ? ' is-entering' : ''}" data-sheet-layer>`
    + '<div class="ask-sheet-scrim" data-action="ask-sheet-close" aria-hidden="true"></div>'
    + `<section class="ask-sheet" role="dialog" aria-modal="true" aria-labelledby="ask-sheet-q" data-sheet-seq="${escapeHtml(String(sh.seq))}">`
    + '<header class="ask-sheet-head">'
    + `<p class="ask-sheet-kicker">${icon('sparkles', { size: 13 })}<span>Ask${artist ? ' · ' + escapeHtml(artist) : ''}</span></p>`
    + `<h2 class="ask-sheet-q" id="ask-sheet-q" tabindex="-1">${escapeHtml(q)}</h2>`
    + '</header>'
    + `<div class="ask-sheet-body" data-scroll-preserve="ask-sheet">${body}</div>`
    + `<footer class="ask-sheet-foot">${foot}</footer>`
    + '</section></div>';
}

// ── the mount (DOM; a no-op without a document) ─────────────────────────────

function _root() {
  if (typeof document === 'undefined' || !document.body) return null;
  let root = document.getElementById(SHEET_ROOT_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = SHEET_ROOT_ID;
    document.body.appendChild(root);
  }
  return root;
}

/** The close fade's length: the `--dur-fast` speed (the fade speed, 120ms under Reduce Motion), so the Motion setting governs it; Instant's 0.001ms reads as 0. */
function _closeMs() {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return 0;
  try {
    const raw = String(getComputedStyle(document.documentElement).getPropertyValue('--dur-fast') || '').trim();
    const n = parseFloat(raw);
    if (!Number.isFinite(n)) return CLOSE_MS;
    const ms = /ms\s*$/i.test(raw) ? n : n * 1000;
    return ms < 1 ? 0 : ms;
  } catch (_) { return CLOSE_MS; }
}

/**
 * paintAnswerSheet(state) — mount, patch or clear the sheet. A repaint of an
 * already-open sheet patches its body and footer only (the dialog, its motion
 * and the focused control survive by node identity; a replaced control gets
 * focus back through its `data-fkey`).
 */
export function paintAnswerSheet(state) {
  const root = _root();
  if (!root) return;
  if (rearmForArtist(state)) return; // re-opened (and painted) for the new artist
  const sh = sheetSlice(state);
  if (!sh) return;
  if (_closeTimer) { clearTimeout(_closeTimer); _closeTimer = null; }
  const live = root.querySelector(`${SHEET_SEL}[data-sheet-seq="${sh.seq}"]`);
  if (live) {
    const r = answerSheetRegions(state);
    const active = document.activeElement;
    const fkey = active && live.contains(active) && active.getAttribute ? active.getAttribute('data-fkey') : null;
    const body = live.querySelector('.ask-sheet-body');
    const foot = live.querySelector('.ask-sheet-foot');
    if (body) body.innerHTML = r.body;
    if (foot) foot.innerHTML = r.foot;
    if (fkey) {
      const again = live.querySelector(`[data-fkey="${fkey}"]`);
      if (again && typeof again.focus === 'function') again.focus();
    }
    return;
  }
  // The opening motion runs once, on this mount: later repaints patch the
  // body and footer inside the same section node, so it never replays.
  root.innerHTML = answerSheetHtml(state, { enter: true });
  _focusTitle();
}

function _focusTitle() {
  const apply = () => {
    const h = document.getElementById('ask-sheet-q');
    if (h && typeof h.focus === 'function') h.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(apply));
  else apply();
}

function _openerSelector() {
  if (typeof document === 'undefined') return null;
  const a = document.activeElement;
  const inPalette = a && a.closest && a.closest('#palette-root');
  if (a && !inPalette && a !== document.body && a.id) return '#' + a.id;
  if (a && !inPalette && a.getAttribute && a.getAttribute('data-action')) {
    return `[data-action="${a.getAttribute('data-action')}"]`;
  }
  // Opened from the palette: its home is the toolbar search capsule.
  return '[data-action="palette-open"]';
}

/**
 * openAnswerSheet(state, { family, params, focus, q, text }) — open the sheet
 * (or replace what it shows) and fire the one read it needs, if any.
 * `family` null opens the honest fallback for `text`.
 */
export function openAnswerSheet(state, { family = null, params = {}, focus = null, q = '', text = '', qid = null } = {}) {
  if (!state) return false;
  _state = state;
  const wasOpen = !!state.answerSheet;
  if (!wasOpen) _opener = _openerSelector();
  _seq += 1;
  const fam = isFamily(family) && !(familyById(family) || {}).retired ? family : null;
  state.answerSheet = {
    seq: _seq, accountId: state.activeArtistId || null, family: fam, params: fam ? cleanParams(fam, params) : {}, focus: focus || null, q: String(q || ''), text: String(text || q || ''),
    qid: !fam && isQuestion(qid) ? String(qid) : null,
  };
  paintAnswerSheet(state);
  const seq = _seq;
  const repaint = () => { if (state.answerSheet && state.answerSheet.seq === seq) paintAnswerSheet(state); };
  const jobs = [ensureAskCache(state).catch(() => {})];
  if (fam) jobs.push(ensureAskFamily(state, fam).catch(() => false));
  if (state.answerSheet.qid) jobs.push(ensureQuestion(state, state.answerSheet.qid).catch(() => false));
  if (fam && focus && fam !== 'growth') jobs.push(ensureAskFamily(state, 'growth').catch(() => false));
  if (fam === 'growth' && focus) jobs.push(ensureAskFamily(state, 'growth').catch(() => false));
  for (const j of jobs) Promise.resolve(j).then(repaint, repaint);
  return true;
}

/**
 * rearmForArtist(state) → true when the artist changed under an open sheet and
 * the sheet was re-read for the new one (or closed when no artist is left).
 * A question keeps its family and chips; anything that named the previous
 * artist's catalog (a release or song chip, a focused release) is dropped, so
 * the sheet never shows one artist's answer under another's name, and never
 * sits on "Reading…" for reads that were dropped with the old artist's cache.
 */
export function rearmForArtist(state) {
  const cur = state && state.answerSheet;
  if (!cur || (cur.accountId || null) === (state.activeArtistId || null)) return false;
  if (!state.activeArtistId) { closeAnswerSheet(state); return true; }
  const params = { ...(cur.params || {}) };
  delete params.release;
  delete params.song;
  openAnswerSheet(state, { family: cur.family || null, params, focus: null, q: '', text: cur.text || '', qid: cur.qid || null });
  return true;
}

function _checkArtistSoon() {
  if (!_state || !_state.answerSheet) return;
  const st = _state;
  setTimeout(() => { if (st.answerSheet) rearmForArtist(st); }, 0);
}

/** closeAnswerSheet(state) — 150ms fade (instant under Reduce Motion), then focus goes home. */
export function closeAnswerSheet(state, { restoreFocus = true } = {}) {
  if (!state || !state.answerSheet) return;
  state.answerSheet = null;
  const root = _root();
  const opener = _opener;
  _opener = null;
  if (root) {
    const layer = root.querySelector('[data-sheet-layer]');
    const ms = _closeMs();
    if (layer && ms > 0) {
      layer.classList.remove('is-entering');
      layer.classList.add('is-closing');
      _closeTimer = setTimeout(() => { _closeTimer = null; if (!state.answerSheet) root.innerHTML = ''; }, ms);
    } else {
      root.innerHTML = '';
    }
  }
  if (restoreFocus && opener && typeof document !== 'undefined') {
    const el = document.querySelector(opener);
    if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
  }
}

// r18 QA: the sheet answers a question about the screen it was opened on, so
// leaving that route closes it (focus stays with the new route).
onRouteLeave((state) => { if (state && state.answerSheet) closeAnswerSheet(state, { restoreFocus: false }); });

// ── keys: Escape closes, Tab stays inside, focus never leaks behind ─────────

function _paletteOpen() {
  return !!(_state && _state.palette && _state.palette.open);
}

function _sheetEl() {
  return typeof document !== 'undefined' ? document.querySelector(`#${SHEET_ROOT_ID} ${SHEET_SEL}`) : null;
}

let _keysBound = false;
export function installAnswerSheetKeys() {
  if (_keysBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  _keysBound = true;
  // The sheet is a layer on the one focus stack (core/focus-layers.js; 1.9
  // Task 10): present while it is open and the palette is not over it, so
  // the stack's capture-phase listener closes it on Escape (and only it: the
  // app's keyboard floor never also closes what sits behind) and keeps Tab
  // inside, the question heading first. closeAnswerSheet returns focus home.
  watchLayer({
    present: () => !!(_state && _state.answerSheet && !_paletteOpen() && _sheetEl()),
    root: _sheetEl,
    onClose: () => { closeAnswerSheet(_state); },
    ring: (sheet) => {
      const nodes = focusablesIn(sheet);
      const title = document.getElementById('ask-sheet-q');
      return title ? [title, ...nodes.filter((n) => n !== title)] : nodes;
    },
  });
  // A modal sheet owns focus: anything that moves it behind the sheet (the
  // palette's close handing focus back to the search capsule, a late
  // restore) is pulled back to the question heading. Focus landing in a
  // layer pushed above the sheet (a confirm opened from it) is left there.
  document.addEventListener('focusin', (event) => {
    if (!_state || !_state.answerSheet || _paletteOpen()) return;
    const sheet = _sheetEl();
    if (!sheet || sheet.contains(event.target)) return;
    const top = topLayer();
    if (top && top.root && top.root !== sheet && typeof top.root.contains === 'function' && top.root.contains(event.target)) return;
    const h = document.getElementById('ask-sheet-q');
    if (h && typeof h.focus === 'function') h.focus({ preventScroll: true });
  });
}

installAnswerSheetKeys();

// An artist switch while the sheet is open (a keyboard shortcut, the native
// menu's "open artist" command) re-reads the sheet for the new artist. Checked
// right after the gestures that can switch artists — never on a timer.
let _artistWatchBound = false;
function installArtistWatch() {
  if (_artistWatchBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  _artistWatchBound = true;
  window.addEventListener('keydown', _checkArtistSoon);
  window.addEventListener('click', _checkArtistSoon);
  window.addEventListener('sa:open-artist-at', _checkArtistSoon);
}
installArtistWatch();

// ── actions (delegated through app.js's one dispatcher) ─────────────────────

function _parseParams(raw) {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) { return {}; }
}

async function _goExplore(ctx, seed) {
  await navigateTo(ctx, 'explore', {
    afterClear: () => {
      ctx.exploreSeg = 'investigations';
      if (seed.family) {
        ctx.exploreFamily = seed.family;
        const p = defaultParams();
        p[seed.family] = { ...p[seed.family], ...(seed.params || {}) };
        ctx.exploreParams = p;
      }
      ctx.exploreAsk = {
        view: seed.family ? 'answer' : 'home',
        family: seed.family || ctx.exploreFamily || null,
        text: '', interp: null, focus: seed.focus || null,
        sel: { kind: null, ids: [], labels: {} }, redirectedFrom: null,
      };
    },
    rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined),
  });
}

registerActions({
  'ask-sheet-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    closeAnswerSheet(ctx);
  },

  // The Questions library's stored-data rows (screens/explore/questions/).
  'ask-sheet-question': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const qid = target && target.dataset ? target.dataset.qid : null;
    if (!isQuestion(qid)) return;
    openAnswerSheet(ctx, { qid });
  },

  'ask-sheet-ask': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const ds = (target && target.dataset) || {};
    if (!isFamily(ds.family)) return;
    openAnswerSheet(ctx, { family: ds.family, params: _parseParams(ds.params), q: ds.q || '' });
  },

  // The Ask gallery's "Unpin" on a pinned answer (screens/explore/ask-view.js).
  'ask-pin-remove': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset && target.dataset.id;
    if (!id || !removeAnswerPin(id)) return;
    showToast('info', 'Unpinned.');
    if (typeof ctx._render === 'function') ctx._render();
  },

  'ask-sheet-pin': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const sh = sheetSlice(ctx);
    if (!sh || !sh.family || !ctx.activeArtistId) return;
    const existing = findAnswerPin(ctx.activeArtistId, sh.family, sh.params, sh.focus);
    if (existing) {
      removeAnswerPin(existing.id);
      showToast('info', 'Unpinned.');
      paintAnswerSheet(ctx);
      return;
    }
    const ans = sheetAnswerOf(ctx, sh);
    if (!ans || ans.kind !== 'value') return;
    const q = sh.q || thirdPerson(niceQuestion(sh.family, sh.params, askLists(ctx)), _artistName(ctx));
    const res = addAnswerPin({
      accountId: ctx.activeArtistId, family: sh.family, params: sh.params, focus: sh.focus, q,
      sentence: ans.sentence, fig: answerFigureText(ans), unit: ans.unit, asOf: ans.asOf || null,
    });
    if (!res) { showToast('error', 'Couldn’t pin that on this Mac.'); return; }
    showToast('success', 'Pinned with today’s figures · on this Mac.', {
      duration: 10000,
      action: { label: 'Undo', onClick: () => { removeAnswerPin(res.pin.id); if (ctx.answerSheet) paintAnswerSheet(ctx); } },
    });
    paintAnswerSheet(ctx);
  },

  'ask-sheet-note': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const sh = sheetSlice(ctx);
    if (!sh) return;
    if (sh.mode === 'question') {
      const qa = cachedQuestion(ctx, sh.qid);
      const qq = sh.q || thirdPerson(questionById(sh.qid).q, _artistName(ctx));
      closeAnswerSheet(ctx, { restoreFocus: false });
      openJournalFor({ kind: 'note' }, ctx);
      const dq = ctx.journalDraft;
      if (dq && typeof dq === 'object' && !String(dq.body || '').trim()) {
        dq.body = `${qq}\n${qa && qa.status === 'ok' ? qa.sentence : ''}`.trim();
        if (typeof ctx._render === 'function') ctx._render();
      }
      return;
    }
    const ans = sh.family ? sheetAnswerOf(ctx, sh) : null;
    const q = sh.q || thirdPerson(niceQuestion(sh.family, sh.params, askLists(ctx)), _artistName(ctx));
    closeAnswerSheet(ctx, { restoreFocus: false });
    openJournalFor({ kind: 'note' }, ctx);
    // Seed an empty draft with the question and its answer, as the answer read
    // when the note was started (the reader edits it from there).
    const d = ctx.journalDraft;
    if (d && typeof d === 'object' && !String(d.body || '').trim()) {
      const figLine = ans && ans.kind === 'value' && answerFigureText(ans) !== null
        ? ` (${answerFigureText(ans)}${ans.unit ? ' ' + ans.unit : ''}${ans.asOf ? ', as of ' + fmtDay(ans.asOf) : ''})` : '';
      d.body = `${q}\n${ans && ans.sentence ? ans.sentence + figLine : ''}`.trim();
      if (typeof ctx._render === 'function') ctx._render();
    }
  },

  'ask-sheet-full': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const sh = sheetSlice(ctx);
    if (!sh || !sh.family) return;
    closeAnswerSheet(ctx, { restoreFocus: false });
    await _goExplore(ctx, { family: sh.family, params: sh.params, focus: sh.focus });
  },

  // The toolbar's Questions button, Go › All questions, ⇧⌘K and the
  // palette's last row: open the Questions library (Explore's Ask seat, home).
  'questions-open': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (ctx.answerSheet) closeAnswerSheet(ctx, { restoreFocus: false });
    await _goExplore(ctx, { family: null });
  },

  'ask-sheet-all': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    closeAnswerSheet(ctx, { restoreFocus: false });
    await _goExplore(ctx, { family: null });
  },
});
