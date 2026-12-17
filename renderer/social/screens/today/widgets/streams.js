// screens/today/widgets/streams.js — 2026-09-27 optimize-16 widgets; REWORKED
// 2026-10-12 numbers-17 U5 (owner ruling: "it didn't do cumulative and instead
// depended on the spotify 7 day streaming numbers"; second message: "gains
// should be added and shown as a cumulative 'this is how many streams we got'
// and then also showing us the breakdown per platform").
//
// HERO = ONE combined figure from the weekly brief's ledger row
// `streams_total`: the streams GAINED across services (each service's gain over
// ITS OWN dates, added by the read model, never here), with the combined
// LIFETIME ("381,774 streams in all, through Oct 12") under it. The PER-SERVICE
// BREAKDOWN (`cumulative:<platform>` rows: gain, span, dates, lifetime,
// data-through) always rides with it: the whole list at L, a one-line summary
// on the face at M, the same line in the title at S.
//   S  window line + hero + lifetime
//   M  + the breakdown in one line
//   L  + one row per service (gain, its own span and dates, streams so far)
//      + Spotify's own 7-day figure as a labelled CROSS-CHECK row
//
// Honesty: never "this week" (the window line says the real span range); a
// service with no earlier reading is named, not zero ("4 of 5 services");
// ≈ when any included service is a rounded one; with no gain at all the hero
// falls back to the combined lifetime and says why. Spotify's own 7-day figure
// is a cross-check row only: never the hero, never in the sum.
//
// VISUAL-FIRST-17 (2026-10-12, owner: "Don't over crowd with text. Use colors and
// logos"): the breakdown is DRAWN, not written. Hero + one stacked service bar
// (M) / a logo coverage row (S) / the bar + logo rows (L). The long clauses
// (gainTail, lifetimeSentence, left-out reasons, the Spotify cross-check) live
// in the one ⓘ and in each item's title / aria-label. Honesty is unchanged: a
// left-out service is a dimmed logo with its reason, ≈ stays, the cross-check
// stays labelled. See docs/v5-redesign/VISUAL-FIRST-17.md.
// No new IPC: the brief lane is shared with Release (adapters/today-widget-brief.js).

import { registerWidget } from '../board.js';
import { activeWorkspaceName } from '../workspace.js';
import { fmtDay, fmtCount, fmtSigned, APPROX, THIN } from '../../../lib/passport-format.js';
import { loadWidgetBrief, ledgerRow } from '../../../adapters/today-widget-brief.js';
import { KIND_SIZES, bodyHTML, emptyHTML } from './wk-anatomy.js';
import { escapeHtml } from '../../../lib.js';
import { serviceBar, coverageRow, serviceLogo, serviceChip, barSegments, commonSpan } from '../../../components/service-viz.js';
import { infoTip } from '../../../components/figure-kit.js';

function who() { return activeWorkspaceName() || 'This artist'; }

const ARROW = ' → ';
const isNum = (v) => v != null && v !== '' && Number.isFinite(Number(v));

function days(n) { return n + (n === 1 ? ' day' : ' days'); }

function spanText(min, max) {
  if (!isNum(min)) return '';
  const lo = Number(min);
  const hi = isNum(max) ? Number(max) : lo;
  return lo === hi ? days(lo) : lo + '–' + days(hi);
}

function servicesPhrase(cov) {
  const n = cov && Number.isInteger(cov.n) ? cov.n : 0;
  const of = cov && Number.isInteger(cov.of) ? cov.of : n;
  const noun = of === 1 ? 'service' : 'services';
  return n === of ? 'across ' + of + ' ' + noun : 'across ' + n + ' of ' + of + ' ' + noun;
}

function dayRange(from, to) {
  return from && to ? fmtDay(from) + ARROW + fmtDay(to) : '';
}

/** One service, from its `cumulative:<platform>` ledger row. */
function serviceFrom(row) {
  const g = row.gain || {};
  const included = isNum(g.value);
  return {
    platform: row.platform || null,
    label: String(row.label || row.platform || 'A service').replace(/ streams$/, ''),
    gain: included ? Number(g.value) : null,
    included,
    rounded: !!row.rounded,
    span: included ? spanText(g.spanMinDays != null ? g.spanMinDays : g.spanDays, g.spanMaxDays != null ? g.spanMaxDays : g.spanDays) : '',
    perWeekText: included && g.perWeekText ? String(g.perWeekText) : '',
    dates: included ? dayRange(g.fromDate, g.toDate) : '',
    lifetime: isNum(row.latest) ? Number(row.latest) : null,
    lifetimeText: row.latestText || (isNum(row.latest) ? fmtCount(row.latest) : null),
    through: row.asOf ? fmtDay(row.asOf) : (row.asOfText || ''),
    asOfRaw: row.asOf ? String(row.asOf) : '',
    why: included ? '' : String(g.noGainText || row.vsText || 'No earlier reading to compare yet'),
    tracksText: row.tracksText || '',
  };
}

/**
 * streamsModel(brief) → the combined streams model from the ledger, or null.
 *   { gain, rounded, hasGain, coverage, spanRange, spanText, datesText,
 *     lifetime, lifetimeText, through, noGainText, services[], cross }
 * Everything here is read off ledger rows; nothing is summed or re-derived.
 */
export function streamsModel(brief) {
  const tot = ledgerRow(brief, 'streams_total');
  if (!tot) return null;
  const g = tot.gain || {};
  const rows = (brief && Array.isArray(brief.ledger) ? brief.ledger : [])
    .filter((r) => r && r.kind === 'streams_platform');
  const services = rows.length
    ? rows.map(serviceFrom)
    : (Array.isArray(tot.breakdown) ? tot.breakdown : []).map((b) => serviceFrom({
      platform: b.platform, label: b.label, latest: b.lifetime, latestText: b.lifetimeText,
      asOf: b.dataThrough, rounded: b.rounded, tracksText: b.tracksText, vsText: b.noGainText,
      gain: { value: b.gain, spanMinDays: b.spanMinDays, spanMaxDays: b.spanMaxDays, spanDays: b.spanDays,
        perWeekText: b.perWeekText, fromDate: b.fromDate, toDate: b.toDate, noGainText: b.noGainText },
    }));
  const hasGain = isNum(g.value);
  const rounded = services.some((s) => s.included && s.rounded) || /^≈/.test(String(g.text || ''));
  const life = tot.lifetime || {};
  const cross = ledgerRow(brief, 'spotify_own_7d_check');
  const range = g.spanRange || null;
  return {
    hasGain,
    gain: hasGain ? Number(g.value) : null,
    rounded,
    coverage: g.coverage || null,
    coveragePhrase: g.coverage ? servicesPhrase(g.coverage) : '',
    spanText: range ? spanText(range.min, range.max) : '',
    datesText: g.datesText || '',
    gainLine: g.text || '',
    lifetime: isNum(tot.latest) ? Number(tot.latest) : (isNum(life.value) ? Number(life.value) : null),
    lifetimeRounded: /^≈/.test(String(tot.latestText || '')),
    lifetimeCoverage: life.coverage || null,
    lifetimeLine: life.text || '',
    through: tot.asOf ? fmtDay(tot.asOf) : (tot.asOfText || ''),
    asOfRaw: tot.asOf ? String(tot.asOf) : '',
    noGainText: String(g.noGainText || tot.vsText || 'No service has an earlier reading to compare yet'),
    services,
    cross: cross && isNum(cross.latest)
      ? { value: Number(cross.latest), through: cross.asOf ? fmtDay(cross.asOf) : (cross.asOfText || ''), label: "Spotify's own 7-day figure" }
      : null,
  };
}

function signedText(n, approx) { return (approx ? APPROX + THIN : '') + fmtSigned(n); }

/** A service's left-out reason as a lower-case clause ("not read in the latest window (last read Sep 1)"). */
function whyClause(s) {
  const w = String(s.why || 'no earlier reading');
  return w.charAt(0).toLowerCase() + w.slice(1);
}

/**
 * "Spotify +1,324 · Apple Music +410 · YouTube: not read in the latest window
 * (last read Sep 1)". `compact` (the 1x1 face) = the top service plus "+N more".
 */
export function shortBreakdownLine(m) {
  const inc = m.services.filter((s) => s.included);
  const out = m.services.length - inc.length;
  const parts = inc.slice(0, 3).map((s) => s.label + ' ' + signedText(s.gain, s.rounded));
  if (inc.length > 3) parts.push('+' + (inc.length - 3) + ' more');
  if (out > 0) parts.push(out + ' not compared');
  return parts.join(' \u00b7 ');
}

export function breakdownLine(m, { compact = false } = {}) {
  const one = (s) => (s.included ? s.label + ' ' + signedText(s.gain, s.rounded) : s.label + ': ' + whyClause(s));
  if (!compact) return m.services.map(one).join(' · ');
  if (!m.services.length) return '';
  const first = m.services.find((s) => s.included) || m.services[0];
  const more = m.services.length - 1;
  return one(first) + (more > 0 ? ' · +' + more + ' more' : '');
}

/** The read model's gain line without its leading figure: "across 4 of 5 services, over 7–9 days, 1 of 2 tracks". */
export function gainTail(model) {
  const line = String((model && model.gainLine) || '').replace(/^(?:\u2248\s*)?[+\u2212-]?[\d,]+ streams? /, '');
  if (line) return line;
  return model && model.coveragePhrase
    ? model.coveragePhrase + (model.spanText ? ', over ' + model.spanText : '') : '';
}

/**
 * The combined lifetime as a sentence. The read model's own line wins: it names
 * the service count, "N of M tracks" and the data-through day, and every service
 * whose newest reading is older ("... through Oct 12 (YouTube through May 25)").
 * Re-deriving it here would claim the newest service's day for all of them.
 */
export function lifetimeSentence(model) {
  if (!model || model.lifetime == null) return '';
  const apx = model.lifetimeRounded ? APPROX + THIN : '';
  if (model.lifetimeLine) return /^\u2248/.test(model.lifetimeLine) ? model.lifetimeLine : apx + model.lifetimeLine;
  return apx + fmtCount(model.lifetime) + ' streams'
    + (model.lifetimeCoverage ? ' ' + servicesPhrase(model.lifetimeCoverage) : ' in all')
    + (model.through ? ', through ' + model.through : '');
}

export function streamsFace(model) {
  if (!model) return null;
  const apx = model.lifetimeRounded ? APPROX + THIN : '';
  const lifetimeLine = lifetimeSentence(model);
  if (model.hasGain) {
    // The window line stays short (who and dates). The coverage caveat (services,
    // span, tracks per service) rides in `tail`, shown on hover and in the list at L.
    const win = [who(), model.datesText].filter(Boolean).join(' \u00b7 ');
    return { win, tail: gainTail(model), hero: signedText(model.gain, model.rounded), unit: 'streams gained', sup: lifetimeLine || 'Streams so far not held' };
  }
  if (model.lifetime == null) return null;
  return {
    win: who() + ' \u00b7 all services' + (model.through ? ', through ' + model.through : ''),
    hero: apx + fmtCount(model.lifetime),
    unit: 'streams so far',
    sup: model.noGainText,
  };
}

/** One service's full sentence (title / aria / row text): figure, span, dates, rate, lifetime, tracks. */
function itemTitle(s) {
  if (!s.included) {
    return s.label + ': ' + whyClause(s)
      + (s.lifetimeText ? ' \u00b7 ' + s.lifetimeText + ' so far' + (s.through ? ', through ' + s.through : '') : '');
  }
  return [
    s.label + ' ' + signedText(s.gain, s.rounded),
    [s.span, s.dates].filter(Boolean).join(', '),
    s.perWeekText,
    s.lifetimeText ? s.lifetimeText + ' so far' + (s.through ? ', through ' + s.through : '') : '',
    s.tracksText,
  ].filter(Boolean).join(' \u00b7 ');
}

const LAG_DAYS = 7; // a service read this much earlier than the newest one is "behind"
const dayMs = (v) => {
  const t = Date.parse(String(v || '').slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(t) ? t : null;
};

/**
 * The service-viz item for one service. Only a REAL exception is marked, so a
 * ring still means something: 'stale' = not read (left out for an old reading);
 * 'behind' = read, but a week or more older than the newest service, or fewer
 * than half of its tracks measured; otherwise 'current' (no ring, no dim).
 */
function vizItem(s, m) {
  const a = dayMs(s.asOfRaw);
  const b = dayMs(m.asOfRaw);
  const lagged = a != null && b != null && b - a >= LAG_DAYS * 86400000;
  const tr = /(\d+) of (\d+) tracks/.exec(s.tracksText || '');
  const thin = !!tr && Number(tr[2]) > 0 && Number(tr[1]) / Number(tr[2]) < 0.5;
  let state = 'current';
  if (!s.included && (lagged || /not read/i.test(s.why || ''))) state = 'stale';
  else if (s.included && (lagged || thin)) state = 'behind';
  // WHY a ring is drawn, in the few words the row can print: a lagging service says the
  // day it is read through; a thin one says how many tracks were measured.
  let cause = '';
  if (state === 'behind') cause = lagged ? (s.through ? 'through ' + s.through : 'behind') : (tr ? tr[1] + '/' + tr[2] + ' tracks' : 'thin');
  return {
    platform: s.platform, label: s.label, gain: s.gain, rounded: s.rounded, span: s.span,
    included: s.included, reason: s.included ? '' : whyClause(s), state, title: itemTitle(s), cause,
  };
}

/** The one ⓘ sentence: the clauses the face no longer prints. */
function widgetTip(model, items = []) {
  const bits = [];
  if (model.hasGain) {
    bits.push('Streams gained ' + gainTail(model) + '.');
    bits.push('Each service\u2019s gain is over its own dates, added together.');
  } else {
    bits.push(model.noGainText + '.');
  }
  const life = lifetimeSentence(model);
  if (life) bits.push('Total so far: ' + life + '.');
  const out = model.services.filter((s) => !s.included);
  if (out.length) bits.push('Left out of the gain: ' + out.map((s) => s.label + ' (' + whyClause(s) + ')').join('; ') + '.');
  const part = items.filter((it) => it.state === 'behind' && it.cause);
  if (part.length) bits.push('Ringed (partly measured or read earlier): ' + part.map((it) => it.label + ' (' + it.cause + ')').join('; ') + '.');
  if (model.cross) {
    bits.push(model.cross.label + ': ' + fmtCount(model.cross.value)
      + ' (cross-check, not in the total' + (model.cross.through ? ', through ' + model.cross.through : '') + ').');
  }
  return bits.join(' ');
}

const vhSpan = (t) => '<span class="pp-vh">' + escapeHtml(t) + '</span>';
const swatch = (color) => '<i class="vf-sw" style="--sv-c:' + escapeHtml(color) + '" aria-hidden="true"></i>';

/** Bar order first (largest gain), then everything with no bar segment. */
function barOrder(items) {
  const segs = barSegments(items).map((x) => x.item);
  return [...segs, ...items.filter((it) => !segs.includes(it))];
}

/** A window is printed whenever it differs from the shared one; with no shared one (a tie) every window is printed. */
const showSpan = (it, common) => !!(it && it.included !== false && it.span && it.span !== common);

const hasFigure = (it) => it.included !== false && it.gain != null && Number(it.gain) > 0;

/** The tiny muted tail beside a figure-less logo: only a window that differs from the common one. */
function tailLogos(tail, common, size, colorOf) {
  return '<span class="vf-tail">' + tail.map((it) => '<span class="vf-tl">'
    + (colorOf && colorOf(it, true) ? swatch(colorOf(it, true)) : '')
    + serviceLogo(it.platform, { size, label: it.label, dim: it.included === false || it.state === 'stale', state: it.state, title: it.title })
    + (showSpan(it, common) ? '<span class="sv-chip-s">' + escapeHtml(it.span) + '</span>' : '')
    + '</span>').join('') + '</span>';
}

/**
 * L rows: the top three gains are logo + one number, in the bar's order; every other
 * service (small, zero, left out) is a small logo on one tail row, dimmed when left
 * out. The service name, dates, rate and tracks ride in the row's visually hidden
 * title; the visible label is only the exception (a span that differs, why a ring is
 * drawn). Five rows at most, so the card never clips one.
 */
function listRows(model, items, colorOf) {
  const common = commonSpan(items);
  const ord = barOrder(items);
  const pairs = ord.filter(hasFigure).slice(0, 3);
  const tail = ord.filter((it) => !pairs.includes(it));
  const rows = pairs.map((it) => {
    const s = model.services[items.indexOf(it)];
    const lead = swatch(colorOf(it))
      + serviceLogo(s.platform, { size: 18, label: s.label, dim: it.state === 'stale', state: it.state, title: it.title }) + vhSpan(it.title);
    let label = '';
    if (it.state !== 'current' && it.cause) label = it.cause;
    else if (showSpan(it, common)) label = s.span;
    return { lead, label, sub: '', value: signedText(s.gain, s.rounded) };
  });
  if (tail.length) rows.push({ lead: swatch('transparent') + tailLogos(tail, common, 16, colorOf) + vhSpan(tail.map((it) => it.title).join('; ')), label: '', sub: '', value: '' });
  if (model.cross) {
    rows.push({
      lead: swatch('transparent') + serviceLogo('spotify', { size: 18, label: 'Spotify', title: model.cross.label }) + vhSpan(model.cross.label + ', cross-check, not in the total' + (model.cross.through ? ', through ' + model.cross.through : '')),
      label: 'own 7 days · cross-check',
      sub: '',
      value: fmtCount(model.cross.value),
    });
  }
  return rows;
}

/** M legend: top three gains as colour key + logo + number, the rest small logos, then the ⓘ. */
function legendRow(items, tip, colorOf) {
  const common = commonSpan(items);
  const ord = barOrder(items);
  const pairs = ord.filter(hasFigure).slice(0, 3);
  const tail = ord.filter((it) => !pairs.includes(it));
  const chips = pairs.map((it) => '<span class="vf-k">' + swatch(colorOf(it))
    + serviceChip(it, { size: 14, suffix: showSpan(it, common) ? it.span : '' }) + '</span>').join('')
    + (tail.length ? tailLogos(tail, common, 14, colorOf) : '');
  return '<span class="vf-legrow"><span class="sv-legend" aria-hidden="true">' + chips + '</span>' + infoTip(tip, { label: 'About this breakdown' }) + '</span>';
}

registerWidget('streams', {
  title: 'Streams',
  tray: 'Streams',
  cat: 'Catalog',
  desc: 'Streams gained across all services, the total so far, and the breakdown by service.',
  kicker: 'cumulative · all services added · each service over its own dates',
  note: 'The big figure is the streams gained across services: each service’s own latest lifetime '
    + 'reading minus its reading about a week earlier, over that service’s own dates, added together. '
    + 'Below it is the total so far across the same services. The breakdown by service is always shown with '
    + 'it, with each service’s span, dates and data-through day. A service with no earlier reading is '
    + 'named and left out of the sum, never counted as zero. Spotify’s own “last 7 days” figure '
    + 'is a cross-check only: it is not the headline and is not part of the sum.',
  sizes: KIND_SIZES.slice(),
  defaultSize: '2x1',
  load(cfg, api) { return loadWidgetBrief(api && api.accountId); },
  render(cfg, item, brief) {
    const size = (item && item.size) || '2x1';
    const model = streamsModel(brief);
    const face = streamsFace(model);
    if (!face) {
      return emptyHTML(size, who(), brief
        ? 'No stream totals captured yet, so there is nothing to add up.'
        : 'The weekly brief could not be read.');
    }
    const items = model.services.map((x) => vizItem(x, model));
    const colors = new Map(barSegments(items).map((x) => [x.item, x.color]));
    const colorOf = (it, strict) => colors.get(it) || (strict ? '' : 'var(--text-3)');
    const tip = widgetTip(model, items);
    const full = breakdownLine(model);
    const apx = model.lifetimeRounded ? APPROX + THIN : '';
    const hasTotal = model.hasGain && model.lifetime != null;
    const total = hasTotal ? apx + fmtCount(model.lifetime) : '';
    const S = size === '1x1';
    const L = size === '2x2';
    const wrap = (inner) => '<div class="wk-bk wk-vf" title="' + escapeHtml(full) + '">' + inner + '</div>';

    // M: the total is one quiet figure at the hero's right; S drops it (it is in
    // the ⓘ); L keeps it as the line under the hero.
    const media = !S && !L && hasTotal
      ? '<div class="vf-total" title="' + escapeHtml(lifetimeSentence(model)) + '">' + escapeHtml(total) + '<small>in total</small></div>'
      : '';
    // No gain to draw (M): the coverage logos sit at the hero's right, not below.
    const noGainCov = !S && !L && !model.hasGain && items.length
      ? wrap(coverageRow(items, { tip, size: 14, label: 'Services counted' })) : '';
    const html = bodyHTML({
      size, win: face.win, winTitle: [face.win, face.tail].filter(Boolean).join(' \u00b7 '),
      hero: face.hero, heroUnit: face.unit,
      sup: S ? '' : (L ? (hasTotal ? total + ' in total' : face.sup) : (model.hasGain ? '' : face.sup)),
      media: media || noGainCov,
      list: L ? listRows(model, items, colorOf) : null,
    });
    if (!items.length || noGainCov) return html;

    if (S) return html.slice(0, html.lastIndexOf('</div>'))
      + wrap(coverageRow(items, { tip, size: 16, label: 'Services counted' })) + '</div>';
    if (!model.hasGain) {
      // L, no gain: the coverage logos between the hero block and the rows.
      const li = html.indexOf('<ol class="wk-list">');
      const v = wrap(coverageRow(items, { tip, size: 14, label: 'Services counted' }));
      return li < 0 ? html.slice(0, html.lastIndexOf('</div>')) + v + '</div>' : html.slice(0, li) + v + html.slice(li);
    }
    const bar = serviceBar(items, { label: 'Streams gained by service', tip: false, legend: false, size: 14 });
    if (L) {
      // L: the bar (with the single ⓘ) sits between the hero block and the rows.
      const li = html.indexOf('<ol class="wk-list">');
      const v = wrap('<span class="vf-barrow">' + bar + infoTip(tip, { label: 'About this breakdown' }) + '</span>');
      return li < 0 ? html.slice(0, html.lastIndexOf('</div>')) + v + '</div>' : html.slice(0, li) + v + html.slice(li);
    }
    // M: bar, then the colour-keyed logo legend with the ⓘ at its end.
    return html.slice(0, html.lastIndexOf('</div>')) + wrap(bar + legendRow(items, tip, colorOf)) + '</div>';
  },
});
