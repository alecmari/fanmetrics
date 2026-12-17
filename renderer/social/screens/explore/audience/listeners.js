// screens/explore/audience/listeners.js — §5.5 item 2, "Listeners"
// (optimize-16 w2a1, unit u26, 2026-09-25).
//
// Rolling listener gauges, each over its own STORED window, in their own strip
// (they are not audience size, never added together and never "growth"):
//   · windowed readings only — a reading with no stored window_label is left
//     out and said so behind "Why some readings are left out";
//   · the comparison is "vs {v} on {d}" with the overlap stated, never a
//     percent and never a materiality tag (§5.5, §4.4: rolling gauges are
//     never tinted);
//   · Pandora carries a data check instead of a comparison when its stored
//     window cannot be trusted (explore-audience-adapter.js pandoraCheck);
//   · a gauge whose last capture is long past (the spreadsheet era's Apple
//     Music and SoundCloud listeners) is restored as a muted STALE tile.
import { sourceGlyph, passportNumber, periodPill, asOfStamp } from '../../../components/passport.js';
import { renderSpark } from '../../../components/chart-kernel.js';
import { fmtDay, fmtCount, fmtWindow } from '../../../lib/passport-format.js';
import { escapeHtml } from '../../../lib.js';
import { infoTip } from '../../../components/figure-kit.js';
import {
  sectionFrame, sectionError, quietLine, joinAnd,
} from './common.js';

const e = escapeHtml;

const CHEV = '<svg class="aud-chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const SPARK_W = 112;
const SPARK_H = 36;

function word(n) {
  return ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][n] || String(n);
}

function compareLine(t, o) {
  const c = t.passport.compare;
  if (t.check) return '';
  if (!c || !c.from || !c.sameSource) {
    return `<p class="aud-tile__cmp">${e(c && c.usualText ? c.usualText.replace(/\.$/, '') : 'One windowed reading so far')}</p>`;
  }
  const days = t.window ? t.window.days : null;
  const overlap = days && c.days != null && c.days < days
    ? `the two ${days}-day windows overlap, so the difference is not new listeners`
    : (days ? `two separate ${days}-day windows; the difference is not new listeners` : 'a rolling window, so the difference is not new listeners');
  // Round 4 (2026-09-27): the comparison is the figure; the overlap is a
  // quiet chip whose full sentence stays in its title (and for AT).
  const chipWord = days && c.days != null && c.days < days ? `windows overlap ${days - c.days} d` : 'no overlap';
  return `<p class="aud-tile__cmp"><span class="n">vs ${e(fmtCount(c.from.n))} on ${e(fmtDay(c.from.date, o))}</span> `
    + `<span class="aud-chip" title="${e(overlap)}">${e(chipWord)}</span><span class="pp-vh">${e(overlap)}</span></p>`
    + (c.ladder ? `<p class="aud-tile__usual">${e(String(c.ladder).replace(/\.$/, ''))}</p>` : '');
}

function leftOutText(t, o) {
  const l = t.leftOut;
  if (!l) return '';
  const odd = l.odd
    ? `, including ${word(l.odd.n)} that read ${fmtCount(l.odd.lo)}${l.odd.hi !== l.odd.lo ? `–${fmtCount(l.odd.hi)}` : ''}`
    : '';
  return `Only readings with a recorded window (from ${fmtDay(l.from, o)}) are drawn. ${fmtCount(l.n)} earlier reading${l.n === 1 ? ' has' : 's have'} no recorded window and ${l.n === 1 ? 'is' : 'are'} left out${odd}.`;
}

/** One shared disclosure for every tile that left readings out (panel foot). */
function leftOutShared(tiles, o) {
  const rows = tiles.filter((t) => t.leftOut).map((t) => `<li><b>${e(t.name)}</b> ${e(leftOutText(t, o))}</li>`);
  if (!rows.length) return '';
  return `<details class="aud-why aud-why--shared"><summary>${CHEV}Why some readings are left out</summary><ul>${rows.join('')}</ul></details>`;
}

function checkText(t) {
  const k = t.check;
  if (!k) return '';
  const zip = k.zipPlays != null
    ? ` The same capture lists ${fmtCount(k.zipPlays)} plays across ${k.zipAreas} ZIP area${k.zipAreas === 1 ? '' : 's'}.` : '';
  return `Data check: this reading (${fmtCount(k.reading)}) is stored with a 365-day window, but this app reads Pandora’s listener figure from its 28-day view, so the window label may be wrong.${zip} Shown as captured, with no comparison.`;
}

function liveTile(t, o, now) {
  const p = t.passport;
  const spark = t.spark
    ? renderSpark(t.spark, { window: t.sparkWindow, value: p.value ? p.value.n : undefined, width: SPARK_W, height: SPARK_H })
    : '';
  const readings = t.points.length;
  return `<article class="aud-tile${t.check ? ' has-check' : ''}" data-aud-tile="${e(t.platformKey)}">`
    + `<div class="aud-tile__top">${sourceGlyph(p.whose && p.whose.platform, { size: 'tile', label: false })}`
    // w2a1i (2026-09-25): a reading the data check disputes HAS a stored
    // window (Pandora's 'l365'); the pill says it is in doubt, never that none
    // was recorded (the banner below names the stored window).
    + `<h3 class="aud-tile__name">${e(t.name)}</h3>${t.check ? infoTip(checkText(t), { label: 'Data check' }) : ''}</div>`
    + `<div class="aud-tile__win">${t.check ? '<span class="pp-pill pp-pill--unrecorded">Window in doubt</span>' : periodPill(p.period)}</div>`
    + `<div class="aud-tile__mid"><div class="aud-tile__val">${passportNumber(p, { size: 'tile' })}</div></div>`
    + compareLine(t, o)
    // The 12-week spark sits at the tile's bottom-right (§5.5 item 2), on the
    // as-of line, so the value keeps the top of the tile to itself.
    + `<div class="aud-tile__foot">${asOfStamp(p, { now })}`
    + (spark ? `<div class="aud-tile__spark" title="${e(`${readings} windowed reading${readings === 1 ? '' : 's'}, ${fmtWindow(t.sparkWindow.from, t.sparkWindow.to, o)}`)}">${spark}</div>` : '')
    + '</div>'
    + '</article>';
}

function staleTile(t, o) {
  const p = t.passport;
  const how = t.origin === 'workbook-backfill' ? 'spreadsheet' : 'no capture since';
  return `<article class="aud-tile is-stale" data-aud-tile="${e(t.platformKey)}">`
    + `<div class="aud-tile__top">${sourceGlyph(p.whose && p.whose.platform, { size: 'tile', label: false })}`
    + `<h3 class="aud-tile__name">${e(t.name)}</h3></div>`
    + `<div class="aud-tile__win">${periodPill(p.period)}<span class="aud-chip aud-chip--stale">${e(`last read ${fmtDay(t.lastCaptured, o)}`)}</span></div>`
    + `<div class="aud-tile__mid"><div class="aud-tile__val">${passportNumber(p, { size: 'tile' })}</div></div>`
    + `<p class="aud-tile__cmp">${e(`Last captured ${fmtDay(t.lastCaptured, o)}${how === 'spreadsheet' ? ' (spreadsheet)' : ''}. Not collected since, so there is no current reading.`)}</p>`
    + '</article>';
}

export function renderListeners(page, { now = null, o = {} } = {}) {
  const m = page.listeners;
  if (!m || m.state === 'unread') {
    return sectionFrame({ id: 'listeners', title: 'Listeners', body: sectionError('the listener readings') });
  }
  if (m.state === 'empty') {
    return sectionFrame({ id: 'listeners', title: 'Listeners', body: quietLine('No listener gauge with a recorded window has been captured yet.') });
  }
  const live = m.tiles.filter((t) => !t.stale);
  const stale = m.tiles.filter((t) => t.stale);
  return sectionFrame({
    id: 'listeners',
    title: 'Listeners',
    shared: ['each over its own window', 'never added together'],
    body: '<div class="aud-pnl">'
      + `<div class="aud-tiles">${live.map((t) => liveTile(t, o, now)).join('')}${stale.map((t) => staleTile(t, o)).join('')}</div>`
      + (stale.length || live.some((t) => t.leftOut)
        ? '<div class="aud-pnl__foot">'
          + (stale.length ? `<p class="aud-pnl__note">${e(`${joinAnd(stale.map((t) => t.name))} ${stale.length === 1 ? 'is' : 'are'} shown as last captured; ${stale.length === 1 ? 'it has' : 'they have'} no windowed reading.`)}</p>` : '')
          + leftOutShared(live, o)
          + '</div>' : '')
      + '</div>',
  });
}
