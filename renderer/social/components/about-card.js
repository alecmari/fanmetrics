// components/about-card.js — ABOUT THIS NUMBER (DESIGN-1.6 §4.7, §1.1;
// optimize-16 wave 1b, unit 1.8, 2026-09-25).
//
// The one provenance door for every passport number. Opened by click, Return,
// Space or ⌘I on a `.pp-num` (components/passport.js). It replaces the
// per-widget ⓘ popovers.
//
//   Surface  opaque anchored popover: --sf-overlay, 1px --rule, radius 14,
//            width 520, max-height 70vh. Header, hero and lede stay pinned;
//            the definition rows scroll. A 14px nub carries the --rule edge,
//            and the anchor keeps its accent ring while the card is open.
//            Never glass (§2.1).
//   Order    header (glyph, noun title, "@handle · artist") · hero
//            value (34/600) · one deterministic lede · rows: What it is, As of,
//            How exact, Compared with, Around then, Collected by, Scope,
//            Corrections, To refresh · footer doors + a ••• menu with
//            "Report a problem…".
//   Close    NO × button: Esc or a click outside. Below 900px wide it docks
//            as a bottom sheet with a Close button.
//   Keys     click / Return / Space / ⌘I open; focus goes to the title; Tab is
//            trapped; Esc returns focus to the number; ⌘C copies the sentence
//            passport; ←/→ re-anchor to the neighbouring number in the block
//            (`[data-pp-block]`, else the document).
//   States   loading: the DOM payload plus a static "Reading run record…" line;
//            error: "— couldn't read the run record · Retry".
//   Copy     DB-verified only. Every sentence comes from a passport field; the
//            "two reads that day" line prints only when both reads exist in the
//            passport (`exact.reads`, read from the DB). The "reads agree"
//            sentence is banned.
//
// Two halves: `renderAboutCard(p, opts)` is a pure string renderer (tests call
// it directly); `installAboutCard(opts)` is the one DOM controller, installed
// once by the shell. Delegated events only — no inline handlers.
import { escapeHtml } from '../lib.js';
import {
  fmtCount, fmtDay, fmtMoment, fmtAgeWords, parseWhen, DAY_BASIS_NOTE, ABSENT,
} from '../lib/passport-format.js';
import {
  whatText, COLLECTOR_LANES, COLLECTOR_METHODS, GRADE_WORDS, platformName, hasNumber,
  valueText, unitWord, windowText, changeParts, isMaterial, sentencePassport, aboutLede,
  compareSentence, precisionGap,
} from '../adapters/_shared/passport.js';
import { sourceGlyph, collectorMark, exactMark, periodPill, deltaChip } from './passport.js';
import {
  correctableCell, correctionsForCell, activeCorrection, correctedMark, isCorrectedPassport, renderCorrectionEntries, renderCorrectForm,
} from './correct-number.js';
import { pushLayer, popLayer } from '../core/focus-layers.js';

const e = escapeHtml;

/** Viewport width below which the card docks as a bottom sheet. */
export const SHEET_BELOW_PX = 900;

function _time(input) {
  const w = parseWhen(input);
  if (!w || w.dayOnly) return null;
  const h12 = w.hh % 12 === 0 ? 12 : w.hh % 12;
  return h12 + ':' + String(w.mm).padStart(2, '0') + ' ' + (w.hh < 12 ? 'AM' : 'PM');
}

function _joinAnd(items) {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

function _row(label, main, sub = '', { key = '' } = {}) {
  if (!main) return '';
  return '<dt' + (key ? ' data-row="' + e(key) + '"' : '') + '>' + e(label) + '</dt>'
    + '<dd>' + main + (sub ? '<span class="pp-about__sub">' + sub + '</span>' : '') + '</dd>';
}

// ── rows ────────────────────────────────────────────────────────────────────

// fix16 corrections-r2-4: a corrected number was typed by a person, not shown
// by the platform. corr → { active entry or null } when the value printed is
// a correction (the read model's flag, or the ledger's active row), else null.
function _correction(p, tools) {
  const entry = tools && Array.isArray(tools.entries) ? tools.entries.find((r) => r && r.active) || null : null;
  if (!isCorrectedPassport(p) && !(tools && tools.active)) return null;
  return { entry };
}

function _correctedLede(p, corr, o) {
  const noun = unitWord(p);
  const r = corr.entry;
  const forDay = p.asOf && parseWhen(p.asOf.dataDate) ? ' for ' + fmtDay(p.asOf.dataDate, o) : '';
  const by = r ? (r.actor || 'the team') : 'the team';
  const on = r && parseWhen(r.createdAt) ? ' on ' + fmtDay(r.createdAt, o) : '';
  return 'A correction: ' + valueText(p) + (noun ? ' ' + noun : '') + forDay + ', entered by ' + by + on + '.';
}


function _whatRow(p, o) {
  const what = whatText(p);
  if (!what) return '';
  let sub = '';
  if (p.period && p.period.kind === 'window') {
    const w = windowText(p, o);
    sub = p.period.recorded && w
      ? e('Covers ' + w + ' (' + String(p.period.label || '').toLowerCase() + ', as the platform labels it).')
      : e('Window not recorded for this reading.');
  }
  return _row('What it is', e(what), sub, { key: 'what' });
}

function _asOfRow(p, o, corr = null) {
  const a = p.asOf;
  if (!a || !parseWhen(a.dataDate)) return '';
  let main;
  if (corr) {
    // The capture moment belongs to the reading the correction replaced.
    const r = corr.entry;
    return _row('As of', e(fmtDay(a.dataDate, o)),
      e('corrected' + (r && parseWhen(r.createdAt) ? ' ' + fmtDay(r.createdAt, o) : '') + (r && r.actor ? ' by ' + r.actor : '')), { key: 'asof' });
  }
  if (a.basis === 'through') {
    main = 'through ' + fmtDay(a.dataDate, o);
    if (a.capturedAt && parseWhen(a.capturedAt)) main += ' · read ' + fmtMoment(a.capturedAt, { ...o, zone: true });
  } else if (a.capturedAt && parseWhen(a.capturedAt) && fmtDay(a.capturedAt, o) !== fmtDay(a.dataDate, o)) {
    // Captured on another day than the reading's own date (a backfill): the
    // date is the reading's, and the capture moment is said as such (w1bi).
    main = fmtDay(a.dataDate, o) + ' · read ' + fmtMoment(a.capturedAt, { ...o, zone: true });
  } else {
    main = fmtMoment(a.capturedAt && parseWhen(a.capturedAt) ? a.capturedAt : a.dataDate, { ...o, zone: true });
  }
  const bits = [];
  const age = o.now ? fmtAgeWords(a.dataDate, o) : null;
  if (age) bits.push(age);
  if (a.grade === 'stopped') {
    bits.push('collection stopped' + (a.stoppedDate ? ' ' + fmtDay(a.stoppedDate, o) : '')
      + (a.stoppedCause ? ' (' + a.stoppedCause + ')' : ''));
  } else if (a.grade) {
    bits.push(GRADE_WORDS[a.grade].toLowerCase()
      + (a.expectedDays ? ' (collected about every ' + a.expectedDays + (a.expectedDays === 1 ? ' day)' : ' days)') : ''));
  }
  return _row('As of', e(main), e(bits.join(' · ')), { key: 'asof' });
}

function _exactRow(p, o, corr = null) {
  if (!hasNumber(p)) return '';
  if (corr) return _row('How exact', e('Exact, as the team entered it.'), '', { key: 'exact' });
  const x = p.exact || {};
  const plat = platformName(p.whose && p.whose.platform) || 'The platform';
  let main;
  if (x.mark === 'rounded') {
    main = x.inferred
      ? 'Looks rounded' + (x.step ? ' (to the nearest ' + fmtCount(x.step) + ')' : '') + '. ' + plat + ' does not say.'
      : plat + ' rounds this number' + (x.step ? ' to the nearest ' + fmtCount(x.step) : '') + '.';
  } else if (x.mark === 'partial') {
    const s = x.sample || {};
    main = 'A partial sample' + (s.n != null && s.of != null ? ': ' + fmtCount(s.n) + ' of ' + fmtCount(s.of) : '') + '.';
  } else if (x.mark === 'standin') {
    main = 'A stand-in, not the platform’s own figure.';
  } else if (x.precisionRecorded) {
    main = x.source === 'manual' ? 'Exact, as the team entered it.' : 'Exact, as ' + plat + ' showed it.';
  } else {
    // §1.1: unknown precision is never "exact". The date bound is printed
    // only when it is true for this reading (precisionGap).
    const g = precisionGap(p);
    main = 'Precision not recorded' + (g && g.bound ? ' before ' + fmtDay(g.bound, o) : '') + '.';
  }
  const subs = [];
  const reads = Array.isArray(x.reads) ? x.reads : [];
  if (reads.length >= 2) {
    const count = reads.length === 2 ? 'Two' : String(reads.length);
    const list = reads.map((r) => fmtCount(r.n) + (_time(r.at) ? ' at ' + _time(r.at) : ''));
    subs.push(count + ' reads that day: ' + _joinAnd(list) + '. The ' + (reads.length === 2 ? 'later' : 'latest') + ' one is kept.');
  }
  // The value may be exact while the reading it is compared with is not.
  const c = p.compare;
  if (x.precisionRecorded && c && c.fromPrecision === false && c.from && precisionGap(p)) {
    subs.push('The ' + fmtDay(c.from.date, o) + ' reading it is compared with has no recorded precision.');
  }
  const mark = x.mark ? exactMark(x, { size: 'card', where: 'pre' }) : '';
  return _row('How exact', mark + e(main), e(subs.join(' ')), { key: 'exact' });
}

function _cell(n, date, at, o) {
  const w = at ? parseWhen(at) : null;
  const when = w && !w.dayOnly && fmtDay(at, o) === fmtDay(date, o) ? fmtMoment(at, o) : fmtDay(date, o);
  return '<span class="pp-about__cell"><span class="pp-about__cell-d">' + e(when) + '</span>'
    + '<span class="pp-about__cell-v n">' + e(fmtCount(n)) + '</span></span>';
}

function _compareRow(p, o) {
  const c = p.compare;
  if (!c) return '';
  const ch = changeParts(p, o);
  if (!ch) return '';
  if (ch.kind === 'not_comparable' || ch.kind === 'too_new') {
    const subs = [];
    if (ch.since) subs.push(ch.since + '.');
    if (c.otherBase) {
      const was = c.otherBase.noun && c.otherBase.noun !== (p.metric && p.metric.noun)
        ? 'Until ' + fmtDay(c.otherBase.date, o) + ' this account was read as ' + c.otherBase.noun + ' (' + fmtCount(c.otherBase.n) + ').'
        : 'The last reading of the earlier measure was ' + fmtCount(c.otherBase.n) + ' on ' + fmtDay(c.otherBase.date, o) + '.';
      subs.push(was + ' The two are different measures, so the gap is not growth.');
    }
    return _row('Compared with', e(ch.words + '.'), e(subs.join(' ')), { key: 'compare' });
  }
  const cells = c.from && c.to
    ? '<span class="pp-about__cmp">' + _cell(c.from.n, c.from.date, c.fromAt, o)
      + deltaChip(p, { basis: false, flag: false, over: false, now: o.now }) + _cell(c.to.n, c.to.date, c.toAt, o) + '</span>'
    : e(ch.words);
  const subs = [];
  // The lede is one sentence (§4.7); the change against the base reading is
  // stated here, where the two readings are shown.
  const said = compareSentence(p, o);
  if (said) subs.push(said);
  if (c.days != null) subs.push('Same source, ' + (c.days === 1 ? '1 day' : c.days + ' days') + ' apart' + (c.gap ? ' (gap)' : '') + '.');
  if (ch.overLead) subs.push(ch.overLead + '.');
  if (c.usualText) subs.push(c.usualText + '.');
  if (c.unusual === true && isMaterial(p)) subs.push('Unusual for this account.');
  return _row('Compared with', cells, e(subs.join(' ')), { key: 'compare' });
}

function _aroundRow(p) {
  const ctx = p.context;
  if (!ctx || !ctx.lead) return '';
  return _row('Around then', e(ctx.lead), ctx.baseRateText ? e(ctx.baseRateText) : '', { key: 'around' });
}

function _collectedRow(p, o, state, detail, collectorLabel = null) {
  const col = p.collector || {};
  // PLAN-SYNC U9 relabel: the data says "this Mac" (parity with the writer);
  // on a reader Mac the words name the writer instead.
  const device = col.device && collectorLabel && /^this mac$/i.test(String(col.device)) ? collectorLabel : col.device;
  if (!col.lane && !col.method) return '';
  const lane = col.lane ? COLLECTOR_LANES[col.lane].words : null;
  const how = [lane, col.method ? COLLECTOR_METHODS[col.method] : null].filter(Boolean).join(', ');
  const main = (col.lane ? collectorMark(col.lane, { words: false }) : '')
    + '<span>' + e(how + (device ? ' on ' + device : '') + '.') + '</span>';
  let sub = '';
  const run = (detail && detail.lastRun) || col.lastRun;
  if (state === 'loading') sub = e('Reading run record…');
  else if (state === 'error') {
    sub = e(ABSENT + ' couldn’t read the run record') + ' <span class="pp-sep" aria-hidden="true">·</span> '
      + '<button type="button" class="pp-link" data-action="passport:retry">Retry</button>';
  } else if (run && run.at) {
    sub = e('Last run ' + fmtDay(run.at, o) + (run.outcome ? ': ' + run.outcome : '') + (run.detail ? '. ' + run.detail : '') + '.');
  }
  return _row('Collected by', main, sub, { key: 'collector' });
}

function _scopeRow(p) {
  const w = p.whose || {};
  let text = null;
  if (w.scope === 'persona' && w.persona) text = 'Accounts under the name ' + w.persona + '.';
  else if (w.scope === 'artist' && w.artist) text = 'Every account of ' + w.artist + '.';
  // fix16 corrections-r1-2: a playlist's own size (Playlists ladder) is not
  // an artist account's number.
  else if (w.scope === 'playlist' && w.handle) text = 'This playlist only (' + w.handle + ').';
  else if (w.handle) text = 'This account only (' + w.handle + ').';
  return text ? _row('Scope', e(text), '', { key: 'scope' }) : '';
}

function _correctionsRow(p, o, tools) {
  // 1.6 B5: ledger corrections of this exact cell (who, when, why, original, Undo).
  if (tools && Array.isArray(tools.entries) && tools.entries.length) {
    return _row('Corrections', renderCorrectionEntries(tools.entries, { canWrite: !!tools.canWrite, now: o.now || null }), '', { key: 'corrections' });
  }
  const list = Array.isArray(p.corrections) ? p.corrections.filter((c) => c && c.text) : [];
  if (!list.length) return '';
  const main = list.map((c) => e(c.text + (c.date ? ' (' + fmtDay(c.date, o) + ')' : ''))).join('<br>');
  return _row('Corrections', main, '', { key: 'corrections' });
}

function _refreshRow(p, writer) {
  if (!writer) return _row('To refresh', e('Your team refreshes this.'), '', { key: 'refresh' });
  const r = p.refresh;
  const path = r && Array.isArray(r.path) ? r.path.filter(Boolean).map(String) : [];
  if (!path.length) return '';
  return _row('To refresh',
    '<button type="button" class="pp-link" data-action="passport:refresh">' + e(path.join(' › ')) + '</button>',
    '', { key: 'refresh' });
}

// ── render ──────────────────────────────────────────────────────────────────

/**
 * renderAboutCard(p, { now, writer, state, detail, sheet, canReport, id })
 * → the card's HTML (the `<section class="pp-about">` element).
 *   state   'ready' (default) · 'loading' · 'error'
 *   detail  { lastRun } read from the run record, once loaded
 *   sheet   true → the bottom-sheet form (with a Close button)
 *   writer  true → exact live refresh link; false → "Your team refreshes this"
 *   canReport true → the ••• "Report a problem…" item (only when wired)
 */
export function renderAboutCard(p, {
  now = null, writer = false, state = 'ready', detail = null, sheet = false, canReport = false, id = 'pp-about',
  collectorLabel = null, tools = null,
} = {}) {
  if (!p) return '';
  const o = now ? { now } : {};
  const plat = platformName(p.whose && p.whose.platform);
  const noun = (p.metric && p.metric.noun) || '';
  const title = [plat, noun].filter(Boolean).join(' ') || 'This number';
  // §4.7 header: "@handle · artist". The persona name is not printed here
  // (a listed defect, §9); a persona-scoped value says so in the Scope row.
  const who = [p.whose && p.whose.handle, p.whose && p.whose.artist]
    .filter(Boolean).filter((x, i, a) => a.indexOf(x) === i);
  const titleId = id + '-t';

  const hero = hasNumber(p)
    ? '<p class="pp-about__hero n">'
      + (p.exact && p.exact.mark === 'rounded' ? exactMark(p.exact, { size: 'card', where: 'pre' }) : '')
      + '<span class="pp-about__v">' + e(valueText(p)) + '</span>'
      + (p.exact && p.exact.mark && p.exact.mark !== 'rounded' ? exactMark(p.exact, { size: 'card' }) : '')
      + '<span class="pp-about__unit">' + e(unitWord(p) || '') + '</span>'
      + periodPill(p.period) + ((tools && tools.active) || isCorrectedPassport(p) ? correctedMark() : '') + '</p>'
    : '<p class="pp-about__hero pp-about__hero--absent"><span class="pp-ab__dash">' + ABSENT + '</span></p>';

  const corr = hasNumber(p) ? _correction(p, tools) : null;
  const rows = [
    _whatRow(p, o),
    _asOfRow(p, o, corr),
    _exactRow(p, o, corr),
    _compareRow(p, o),
    _aroundRow(p),
    _collectedRow(p, o, state, detail, collectorLabel),
    _scopeRow(p),
    _correctionsRow(p, o, tools),
    _refreshRow(p, writer),
  ].join('');

  const links = p.links || {};
  const doors = [];
  if (links.home && links.home.label) {
    doors.push('<button type="button" class="pp-btn pp-btn--primary" data-action="passport:door" data-door="home">'
      + e('Open in ' + links.home.label) + '</button>');
  }
  if (links.coverage) doors.push('<button type="button" class="pp-btn" data-action="passport:door" data-door="coverage">Coverage map</button>');
  if (links.table) doors.push('<button type="button" class="pp-btn" data-action="passport:door" data-door="table">Readings as table</button>');
  const more = canReport
    ? '<details class="pp-about__more"><summary class="pp-btn pp-btn--icon" aria-label="More">'
      + '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><circle cx="3" cy="7" r="1.2" fill="currentColor"/><circle cx="7" cy="7" r="1.2" fill="currentColor"/><circle cx="11" cy="7" r="1.2" fill="currentColor"/></svg>'
      + '</summary><div class="pp-menu" role="menu">'
      + '<button type="button" role="menuitem" class="pp-menu__item" data-action="passport:report">'
      + '<span class="pp-menu__t">Report a problem…</span>'
      + '<span class="pp-menu__s">Leaves a note for the team; doesn’t change the data</span></button>'
      + '</div></details>'
    : '';
  const close = sheet ? '<button type="button" class="pp-btn" data-action="passport:close">Close</button>' : '';
  if (tools && tools.cell && tools.canWrite && !tools.editing) {
    doors.push('<button type="button" class="pp-btn" data-action="pp-correct-open">Correct…</button>');
  }
  const form = tools && tools.cell && tools.canWrite && tools.editing
    ? renderCorrectForm(tools.cell, { artistName: tools.artistName || null, error: tools.error || null }) : '';

  return '<section class="pp-about' + (sheet ? ' pp-about--sheet' : '') + '" id="' + e(id) + '" role="dialog"'
    + ' aria-modal="false" aria-labelledby="' + e(titleId) + '" data-state="' + e(state) + '">'
    + (sheet ? '' : '<span class="pp-about__nub" aria-hidden="true"></span>')
    + '<div class="pp-about__pin">'
    + '<header class="pp-about__hd">' + sourceGlyph(p.whose && p.whose.platform, { size: 'card', label: false })
    + '<div class="pp-about__ht"><h2 class="pp-about__t" id="' + e(titleId) + '" tabindex="-1">' + e(title) + '</h2>'
    + (who.length ? '<p class="pp-about__s">' + e(who.join(' · ')) + '</p>' : '') + '</div></header>'
    + hero
    + '<p class="pp-about__lede">' + e(corr ? _correctedLede(p, corr, o) : aboutLede(p, o)) + '</p>'
    + '</div>'
    + (rows ? '<dl class="pp-about__dl">' + rows + '</dl>' : '')
    + form
    + '<footer class="pp-about__ft">'
    + '<div class="pp-about__doors">' + doors.join('') + more + close + '</div>'
    + '<p class="pp-about__cap">' + e(DAY_BASIS_NOTE) + '</p>'
    + '<span class="pp-vh" role="status" aria-live="polite" data-pp-live></span>'
    + '</footer></section>';
}

// ── the controller ──────────────────────────────────────────────────────────

/** decodePassport(el) → the passport on a `.pp-num`, or null. */
export function decodePassport(el) {
  const raw = el && el.getAttribute ? el.getAttribute('data-pp') : null;
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/** neighbourNumber(anchor, dir) → the previous/next `.pp-num` in its block, or null. */
export function neighbourNumber(anchor, dir) {
  if (!anchor || !anchor.closest) return null;
  const block = anchor.closest('[data-pp-block]') || anchor.ownerDocument;
  const list = Array.from(block.querySelectorAll('.pp-num[data-pp]'));
  const i = list.indexOf(anchor);
  if (i < 0) return null;
  const j = i + (dir < 0 ? -1 : 1);
  return j >= 0 && j < list.length ? list[j] : null;
}

// The card's Tab stops (it holds a <summary>, which the stack's default set
// leaves out); the card states them to its layer.
const FOCUSABLE = 'button:not([disabled]), [href], summary, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * coverageFocusFor(p) → { accountId, connectionKey, rowKey } — where the
 * "Coverage map" door lands (DESIGN-1.6 §5.8 "Every passport dot deep-links
 * here, scrolled to its row with the current week focused"; w2a1i
 * 2026-09-25). A caller may pass links.coverage = { accountId, connectionKey,
 * rowKey }; otherwise the row is the passport's own account row on the map
 * (`<connection key>:account`) for the artist on screen (accountId null).
 */
export function coverageFocusFor(p) {
  const c = p && p.links && p.links.coverage && typeof p.links.coverage === 'object' ? p.links.coverage : {};
  const whose = (p && p.whose) || {};
  const connectionKey = c.connectionKey || whose.platformKey || null;
  return {
    accountId: c.accountId || null,
    connectionKey: connectionKey ? String(connectionKey) : null,
    rowKey: c.rowKey ? String(c.rowKey) : (connectionKey ? `${connectionKey}:account` : null),
  };
}

// The coverage door: hand the focus to Connections (screens/connections/
// cx-handlers.js listens for sa:conn-focus), then open Connections through
// the shell's one open-at door (sa:open-artist-at → openArtistAtTarget, which
// sends a reader to Today with the reader toast). Returns false with no window.
function _openCoverage(p, win) {
  if (!win || typeof win.dispatchEvent !== 'function' || typeof win.CustomEvent !== 'function') return false;
  const focus = coverageFocusFor(p);
  win.dispatchEvent(new win.CustomEvent('sa:conn-focus', { detail: focus }));
  win.dispatchEvent(new win.CustomEvent('sa:open-artist-at', { detail: { artistId: focus.accountId, route: 'connections' } }));
  return true;
}

/**
 * installAboutCard({ root, now, writer, canReport, loadDetail, onAction })
 * → { open(anchor), close(), isOpen(), destroy() }
 *
 *   root        where `.pp-num` buttons live (default: document)
 *   now         () => ISO string | null — the capture-derived "now" for ages
 *   writer      boolean | () => boolean — writer view shows the live refresh link
 *   canReport   boolean — show "Report a problem…" (only when onAction handles it)
 *   loadDetail  async (passport) => { lastRun } — the run record; while it
 *               loads the card shows the static "Reading run record…" line
 *   onAction    (action, passport, el, { close }) => void — doors, refresh, report
 */
export function installAboutCard({
  root = null, now = null, writer = false, canReport = false, loadDetail = null, onAction = null,
  collectorLabel = null, correct = null,
} = {}) {
  const doc = (root && (root.ownerDocument || root)) || (typeof document !== 'undefined' ? document : null);
  if (!doc) return { open() {}, close() {}, isOpen: () => false, destroy() {} };
  const win = doc.defaultView;
  const scope = root || doc;
  const st = { anchor: null, layer: null, card: null, p: null, rendered: null, detail: null, state: 'ready', token: 0, closing: null, focusLayer: null };
  const nowIso = () => (typeof now === 'function' ? now() : now);
  const isWriter = () => (typeof writer === 'function' ? !!writer() : !!writer);
  const sheetMode = () => !!(win && win.innerWidth < SHEET_BELOW_PX);

  // 1.6 B5 correct-a-number. `correct` = { artistId(), artistName(), canWrite(),
  // api(), onChanged(), toast(kind, text, opts) }; absent → the card is unchanged.
  const corr = { artistId: null, rows: [], editing: false, error: null, busy: false };
  const _cf = (k) => (correct && typeof correct[k] === 'function' ? correct[k]() : null);
  function corrCell() {
    if (!correct || !st.p) return null;
    return correctableCell(st.p, { artistId: _cf('artistId'), artistName: _cf('artistName') });
  }
  function corrTools() {
    const cell = corrCell();
    if (!cell) return null;
    const rows = corr.artistId === cell.accountId ? corr.rows : [];
    return {
      cell, entries: correctionsForCell(rows, cell), active: !!activeCorrection(rows, cell),
      canWrite: !!_cf('canWrite'), editing: corr.editing, error: corr.error, artistName: _cf('artistName'),
    };
  }
  async function corrLoad(force = false) {
    const cell = corrCell();
    const api = _cf('api');
    if (!cell || !api || typeof api.listCorrections !== 'function') return;
    if (!force && corr.artistId === cell.accountId) return;
    try {
      const res = await api.listCorrections({ accountId: cell.accountId });
      corr.artistId = cell.accountId;
      corr.rows = res && Array.isArray(res.rows) ? res.rows : [];
      if (st.card) render();
    } catch { /* the card still works without the ledger */ }
  }
  async function corrSave() {
    const cell = corrCell();
    const api = _cf('api');
    if (!cell || !api || corr.busy || !_cf('canWrite')) return;
    const inp = st.card && st.card.querySelector('[data-pp-correct] input[name="value"]');
    const why = st.card && st.card.querySelector('[data-pp-correct] input[name="reason"]');
    const raw = inp ? String(inp.value || '').trim() : '';
    const n = raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(n) || n < 0) { corr.error = 'Enter a number.'; render(); return; }
    corr.busy = true;
    let res;
    try {
      res = await api.correctNumber({ ...cell, value: undefined, correctedValue: n, reason: why ? why.value : null });
    } catch (err) { res = { error: err && err.message ? err.message : 'failed' }; }
    corr.busy = false;
    if (!res || !res.ok) {
      corr.error = (res && (res.code === 'unchanged' ? 'That is already the stored value.' : res.error)) || 'Could not save.';
      render();
      return;
    }
    corr.editing = false; corr.error = null;
    await corrLoad(true);
    if (typeof correct.onChanged === 'function') correct.onChanged();
    if (typeof correct.toast === 'function') {
      correct.toast('success', 'Number corrected.', { duration: 10000, action: { label: 'Undo', onClick: () => corrUndo(res.id) } });
    }
  }
  async function corrUndo(id) {
    const api = _cf('api');
    if (!api || typeof api.undoCorrection !== 'function' || !_cf('canWrite')) return;
    let res;
    try { res = await api.undoCorrection({ id: Number(id) }); } catch { res = null; }
    if (res && res.ok) {
      await corrLoad(true);
      if (typeof correct.onChanged === 'function') correct.onChanged();
      if (typeof correct.toast === 'function') correct.toast('success', 'Correction undone.');
    } else if (typeof correct.toast === 'function') {
      correct.toast('error', 'Could not undo the correction.');
    }
  }

  function render() {
    // Re-rendering replaces the card: keep keyboard focus where it was (the
    // title, or the control that had it) so ←/→, Tab and Esc keep working.
    const hadFocus = !!(st.card && st.card.contains(doc.activeElement));
    const focusedAction = hadFocus && doc.activeElement.getAttribute
      ? doc.activeElement.getAttribute('data-action') : null;
    // The rows scroll inside the card (max-height 70vh). A re-render of the
    // SAME passport (the run record arriving, a resize) keeps their scroll
    // position; a re-anchor (←/→) is a new number and starts at the top.
    const dl0 = st.card && st.card.querySelector('.pp-about__dl');
    const keepScroll = dl0 && st.rendered === st.p ? dl0.scrollTop : 0;
    const sheet = sheetMode();
    st.layer.className = 'pp-about-layer' + (sheet ? ' pp-about-layer--sheet' : '');
    const prevState = st.card ? st.card.getAttribute('data-motion') : null;
    st.layer.innerHTML = renderAboutCard(st.p, {
      now: nowIso(), writer: isWriter(), state: st.state, detail: st.detail, sheet, canReport,
      collectorLabel: typeof collectorLabel === 'function' ? collectorLabel() : collectorLabel,
      tools: corrTools(),
    });
    st.card = st.layer.firstElementChild;
    st.rendered = st.p;
    if (keepScroll) {
      const dl1 = st.card.querySelector('.pp-about__dl');
      if (dl1) dl1.scrollTop = keepScroll;
    }
    if (prevState) st.card.setAttribute('data-motion', prevState);
    position();
    if (hadFocus) {
      const same = focusedAction ? st.card.querySelector('[data-action="' + focusedAction + '"]') : null;
      if (same) same.focus({ preventScroll: true }); else focusTitle();
    }
  }

  function position() {
    if (!st.card || !st.anchor || !win) return;
    const card = st.card;
    if (sheetMode()) {
      card.style.left = ''; card.style.top = ''; card.style.transformOrigin = '50% 100%';
      return;
    }
    // The card sits beside the number's container (tile, row, card) so it
    // never covers the value's own context; the nub points at the number.
    const r0 = st.anchor.getBoundingClientRect();
    const host = st.anchor.closest('[data-pp-anchor], .pp-tile, .pp-row, .pp-jump') || st.anchor;
    const hr = host.getBoundingClientRect();
    const r = { left: hr.left, right: hr.right, top: r0.top, bottom: r0.bottom, width: hr.width, height: r0.height };
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const gap = 14;
    const margin = 16;
    let side = 'right';
    let left = r.right + gap;
    if (left + w > vw - margin) {
      if (r.left - gap - w >= margin) { side = 'left'; left = r.left - gap - w; } else side = 'below';
    }
    let top;
    let nub;
    if (side === 'below') {
      top = r0.bottom + gap;
      if (top + h > vh - margin && r0.top - gap - h >= margin) { side = 'above'; top = r0.top - gap - h; }
      left = Math.min(Math.max(margin, r0.left + r0.width / 2 - w / 2), vw - margin - w);
      nub = Math.min(Math.max(20, r0.left + r0.width / 2 - left), w - 20);
      top = Math.max(margin, Math.min(top, vh - margin - h));
    } else {
      const cy = r.top + r.height / 2;
      top = Math.max(margin, Math.min(cy - 44, vh - margin - h));
      nub = Math.min(Math.max(20, cy - top), h - 20);
    }
    card.setAttribute('data-side', side);
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
    card.style.setProperty('--pp-nub', Math.round(nub) + 'px');
    card.style.transformOrigin = side === 'right' ? '0 ' + Math.round(nub) + 'px'
      : side === 'left' ? '100% ' + Math.round(nub) + 'px'
        : side === 'below' ? Math.round(nub) + 'px 0' : Math.round(nub) + 'px 100%';
  }

  function load() {
    if (typeof loadDetail !== 'function') return;
    const token = ++st.token;
    st.state = 'loading';
    render();
    Promise.resolve().then(() => loadDetail(st.p)).then((d) => {
      if (token !== st.token || !st.card) return;
      st.detail = d || null;
      st.state = 'ready';
      render();
      st.card.setAttribute('data-motion', 'open');
    }, () => {
      if (token !== st.token || !st.card) return;
      st.state = 'error';
      render();
      st.card.setAttribute('data-motion', 'open');
    });
  }

  function focusTitle() {
    const t = st.card && st.card.querySelector('.pp-about__t');
    if (t) t.focus({ preventScroll: true });
  }

  function setAnchor(el) {
    if (st.anchor && st.anchor !== el) {
      st.anchor.classList.remove('is-anchored');
      st.anchor.removeAttribute('aria-expanded');
    }
    st.anchor = el;
    el.classList.add('is-anchored');
    el.setAttribute('aria-expanded', 'true');
    el.setAttribute('aria-controls', 'pp-about');
  }

  function open(el) {
    const p = decodePassport(el);
    if (!p) return;
    if (st.closing) { win.clearTimeout(st.closing); st.closing = null; }
    const fresh = !st.layer;
    if (fresh) {
      st.layer = doc.createElement('div');
      doc.body.appendChild(st.layer);
      // The card is a layer on the one focus stack (core/focus-layers.js; 1.9
      // Task 10): Escape closes it (close() puts focus back on the number),
      // and Tab stays inside it, entering from the number at the first stop.
      st.focusLayer = pushLayer({
        root: () => st.card,
        onClose: () => { close(); },
        ring: (card) => {
          const active = doc.activeElement;
          const items = Array.from(card.querySelectorAll(FOCUSABLE)).filter((x) => x.offsetParent !== null || x === active);
          if (items.length) return items;
          const t = card.querySelector('.pp-about__t');
          return t ? [t] : [];
        },
        doc,
      });
    }
    setAnchor(el);
    st.p = p;
    st.detail = null;
    st.state = 'ready';
    corr.editing = false; corr.error = null;
    render();
    corrLoad();
    if (fresh) {
      st.card.setAttribute('data-motion', 'enter');
      // One frame at the start pose, then the materialise transition.
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
        if (st.card) st.card.setAttribute('data-motion', 'open');
      }));
    } else {
      st.card.setAttribute('data-motion', 'open');
    }
    load();
    focusTitle();
  }

  function close({ restoreFocus = true } = {}) {
    if (!st.layer) return;
    const layer = st.layer;
    const card = st.card;
    const anchor = st.anchor;
    st.token += 1;
    st.layer = null; st.card = null; st.p = null; st.anchor = null;
    if (st.focusLayer != null) { popLayer(st.focusLayer, { restoreFocus: false }); st.focusLayer = null; }
    if (anchor) {
      anchor.classList.remove('is-anchored');
      anchor.removeAttribute('aria-expanded');
      if (restoreFocus) anchor.focus({ preventScroll: true });
    }
    if (card) card.setAttribute('data-motion', 'exit');
    // Exits are opacity-led, 150ms (--ease-exit at --dur-fast).
    st.closing = win.setTimeout(() => { layer.remove(); st.closing = null; }, 160);
  }

  function reanchor(dir) {
    const next = neighbourNumber(st.anchor, dir);
    if (!next) return false;
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    next.focus({ preventScroll: true });
    open(next);
    return true;
  }

  function copy() {
    if (!st.p) return;
    const text = sentencePassport(st.p);
    const live = st.card && st.card.querySelector('[data-pp-live]');
    const done = () => { if (live) live.textContent = 'Copied this number’s passport.'; };
    try {
      const clip = win.navigator && win.navigator.clipboard;
      if (clip && clip.writeText) clip.writeText(text).then(done, () => {});
    } catch { /* clipboard unavailable: nothing is claimed */ }
  }

  function onClick(ev) {
    const t = ev.target;
    if (!t || !t.closest) return;
    const inCard = st.card && st.card.contains(t);
    if (inCard) {
      const a = t.closest('[data-action]');
      if (!a) return;
      const action = a.getAttribute('data-action');
      if (action === 'passport:close') { ev.preventDefault(); close(); return; }
      if (action === 'passport:retry') { ev.preventDefault(); load(); return; }
      if (action === 'pp-correct-open' && _cf('canWrite')) {
        ev.preventDefault(); corr.editing = true; corr.error = null; render();
        const f = st.card && st.card.querySelector('[data-pp-correct] input[name="value"]');
        if (f) f.focus({ preventScroll: true });
        return;
      }
      if (action === 'pp-correct-cancel') { ev.preventDefault(); corr.editing = false; corr.error = null; render(); return; }
      if (action === 'pp-correct-save') { ev.preventDefault(); corrSave(); return; }
      if (action === 'pp-correct-undo') { ev.preventDefault(); corrUndo(a.getAttribute('data-correction-id')); return; }
      // w2a1i: the Coverage map door always deep-links to its row.
      if (action === 'passport:door' && a.getAttribute('data-door') === 'coverage' && _openCoverage(st.p, win)) {
        ev.preventDefault();
        close({ restoreFocus: false });
        return;
      }
      if (typeof onAction === 'function' && action && action.indexOf('passport:') === 0) {
        ev.preventDefault();
        onAction(action, st.p, a, { close, door: a.getAttribute('data-door') });
      }
      return;
    }
    const num = t.closest('.pp-num[data-action="passport:open"]');
    if (num && (scope === doc || scope.contains(num))) {
      ev.preventDefault();
      if (st.anchor === num && st.layer) close();
      else open(num);
      return;
    }
    if (st.layer) close({ restoreFocus: false });
  }

  function onKey(ev) {
    const active = doc.activeElement;
    const meta = ev.metaKey || ev.ctrlKey;
    if (!st.layer) {
      if (meta && !ev.altKey && (ev.key === 'i' || ev.key === 'I') && active && active.matches
          && active.matches('.pp-num[data-pp]')) {
        ev.preventDefault();
        open(active);
      }
      return;
    }
    const inCard = st.card && st.card.contains(active);
    const onAnchor = active === st.anchor;
    // Escape and Tab are the card's layer on the focus stack (open()).
    if ((inCard || onAnchor) && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && !meta && !ev.altKey) {
      const tag = active && active.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (reanchor(ev.key === 'ArrowLeft' ? -1 : 1)) ev.preventDefault();
      return;
    }
    if (meta && (ev.key === 'c' || ev.key === 'C') && (inCard || onAnchor)) {
      const sel = win.getSelection && win.getSelection();
      if (sel && String(sel).length) return; // a real selection copies itself
      ev.preventDefault();
      copy();
      return;
    }
  }

  let raf = 0;
  function onViewport() {
    if (!st.layer || raf) return;
    raf = win.requestAnimationFrame(() => {
      raf = 0;
      if (!st.anchor || !st.anchor.isConnected) { close({ restoreFocus: false }); return; }
      const wasSheet = st.layer.classList.contains('pp-about-layer--sheet');
      if (wasSheet !== sheetMode()) { render(); st.card.setAttribute('data-motion', 'open'); } else position();
    });
  }

  // One delegated listener on the document: anchors are matched inside
  // `scope`, and a click anywhere else closes the card.
  doc.addEventListener('click', onClick);
  doc.addEventListener('keydown', onKey);
  win.addEventListener('resize', onViewport);
  win.addEventListener('scroll', onViewport, true);

  return {
    open,
    close,
    isOpen: () => !!st.layer,
    current: () => st.anchor,
    destroy() {
      close({ restoreFocus: false });
      doc.removeEventListener('click', onClick);
      doc.removeEventListener('keydown', onKey);
      win.removeEventListener('resize', onViewport);
      win.removeEventListener('scroll', onViewport, true);
    },
  };
}
