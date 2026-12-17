// screens/explore/audience/growing.js — §5.5 item 1, "Growing?"
// (optimize-16 w2a1, unit u26, 2026-09-25).
//
// ONE table, one row per account, grouped by name (persona) and then the
// streaming services, which belong to the whole artist:
//   Account · This week · Compared with usual · Now · 90 days (the Window)
// "This week" is Rule W (§4.3) on each account's own readings, via the one
// comparison twin (adapters/_shared/usual.js through passport.js compareFor):
// the head prints the interval most rows share, and a row compared over other
// dates prints its own. "Compared with usual" is the §4.4 wording. Colour
// appears only on an UNUSUAL move (the deltaChip rule). A group row carries
// the LABELLED orientation total — followers + subscribers of one name, every
// member listed — and the streaming group carries none (§1.1, §5.5).
// Jump cards (§4.5, components/jump-card.js) follow the table: stacked below
// 1300px of content width, two-up above it, a rail beside the table at 2000+.
// Everything here is formatting; the model is explore-audience-adapter.js
// buildGrowing().
//
// 2026-09-27 round 4 (owner-approved, .sa-work/mocks/content-audience/
// audience-full.html): FIGURE-FIRST. The section now leads with the jump
// cards (a 40px delta, the usual range as a sliver, the 90-day share as a
// donut, the posts in an inset tagged "timing only"), then one compact row
// per other account with ANY unusual week in its 12-week strip, then "Within
// the usual range" — only accounts where EVERY judged week was usual — and a
// muted line naming what is left out (a change of measure, no readings).
// Unread weeks are gaps in the strip, never 0 and never "usual". The full
// table (orientation totals, "Not comparable", the usual in words) stays one
// click away under "Every account", unchanged.
import {
  deltaChip, passportNumber, asOfStamp,
} from '../../../components/passport.js';
import { serviceLogo, serviceBar, coverageRow } from '../../../components/service-viz.js';
import { renderSpark } from '../../../components/chart-kernel.js';
import {
  fmtDay, fmtCount, fmtSigned, fmtCompare, fmtWindow, fmtPct, APPROX, THIN,
} from '../../../lib/passport-format.js';
import { whereThisLives } from '../../../components/passport.js';
import { platformName } from '../../../adapters/_shared/passport.js';
import { escapeHtml } from '../../../lib.js';
import { coverSlot } from '../../../cover-slots.js';
import { platformLogo, infoTip } from '../../../components/figure-kit.js';
import { platformTile } from '../../../components/post-tile.js';
import { writerOnly, READER_EXPLANATION } from '../../../state/collect-role.js';
import {
  sectionFrame, sectionError, quietLine, joinAnd, plural, infoDisclosure, accountName, CHEVRON_SVG,
} from './common.js';

const e = escapeHtml;

const SPARK_W = 88;
const SPARK_H = 22;

function day(d, o) { return fmtDay(d, o); }

// VISUAL-FIRST-17 (vf-audience): a service is its brand logo, never its name.
// An ACCOUNT is still named by its handle (owner rule 2026-09-27); a row with
// no handle (a streaming service) keeps its name for assistive tech only.
const LOGO = 16;

/** The freshness ring state of a passport: only the exception is marked. */
function freshState(p) {
  const g = p && p.asOf ? p.asOf.grade : null;
  if (g === 'stale' || g === 'stopped') return 'stale';
  if (g === 'aging') return 'behind';
  return 'current';
}

/** A logo that names its service to assistive tech (three identical handles stay tellable). */
function namedLogo(html, name) {
  return name && html ? html.replace('<span class="sv-logo', `<span role="img" aria-label="${e(name)}" class="sv-logo`) : html;
}

/**
 * Logo for a row, ringed only for the exception: an aging/stale reading, the
 * latest week unread, or 3+ weeks unread. One missing week in twelve is the
 * normal case and stays unringed (its words stay in the title).
 */
function rowLogo(row, o) {
  const p = row.passport || {};
  const platform = p.whose && p.whose.platform ? p.whose.platform : row.platformKey;
  const name = row.platformName || platformName(platform) || '';
  const reading = freshState(p);
  let state = reading;
  const words = [];
  const weeks = Array.isArray(row.weeks) ? row.weeks : [];
  const unread = weeks.length ? weeks.filter((w) => !w.read).length : (row.unreadWeeks || 0);
  const latestUnread = weeks.length > 0 && !weeks[weeks.length - 1].read;
  if (state === 'current' && (latestUnread || unread >= 3)) state = 'behind';
  if (unread) words.push(`${unread} of ${weeks.length} weeks not read`);
  if (reading !== 'current' && p.asOf && p.asOf.dataDate) words.push(`last read ${day(p.asOf.dataDate, o)}`);
  const title = [name, ...words].filter(Boolean).join(' · ');
  return namedLogo(serviceLogo(platform, { size: LOGO, label: name, state, title }), name);
}

/** The visible name: a handle for an account, hidden text for a bare service. */
function rowName(row, cls) {
  const hasHandle = !!row.handle;
  return `<span class="${cls}${hasHandle ? '' : ' pp-vh'}">${e(accountName(row))}</span>`;
}

/**
 * A jump card's id names the account AND the interval, so a local note ("The
 * count looks right" / "Looks like a counting glitch", audience.js
 * 'jump:note') belongs to that one jump, never to the account's next one.
 */
export function jumpCardId(j) {
  const iv = j && j.interval ? j.interval : {};
  return `aud-jump-${String(j && j.platformKey ? j.platformKey : 'x')}-${String(iv.from || '')}-${String(iv.to || '')}`
    .replace(/[^A-Za-z0-9_-]/g, '-');
}

/** The head interval: "Sep 14 → Sep 21 · 7 days". */
function intervalText(iv, o) {
  if (!iv) return null;
  return fmtCompare(iv.from, iv.to, o);
}

/** A row compared over other dates prints its own interval (§5.5). */
function ownIntervalLine(row, o) {
  const c = row.passport.compare;
  if (!c || !c.from || !c.to) return '';
  const parts = [fmtCompare(c.from.date, c.to.date, o)];
  if (c.over && c.perWeek != null) parts.push(`${fmtSigned(Math.round(c.perWeek))} a week`);
  return `<span class="aud-own n">${e(parts.join(' · '))}</span>`;
}

function thisWeekCell(row, o, now) {
  const p = row.passport;
  const c = p.compare;
  if (row.kind === 'not_comparable' && row.switchText) {
    const s = row.switchText;
    const since = c && c.switch && c.switch.sinceSwitch
      ? `${fmtSigned(c.switch.sinceSwitch.delta)} vs ${day(c.switch.sinceSwitch.from.date, o)} (first reading as ${s.to})`
      : null;
    // w2a1i: one line each inside the fixed 44px row; the full words stay in
    // the title (and in the accessible text).
    const full = `Not comparable: ${s.noun} ${fmtCount(s.n)} (${day(s.date, o)}) → ${s.to}`;
    return `<span class="aud-nc" title="${e(since ? `${full} · ${since}` : full)}">`
      + `<span class="aud-nc__t">Not comparable: ${e(s.noun)} <span class="n">${e(fmtCount(s.n))}</span> (${e(day(s.date, o))}) → ${e(s.to)}</span>`
      + (since ? `<span class="aud-nc__s n">${e(since)}</span>` : '')
      + '</span>';
  }
  // w2a1i (2026-09-25, §4.4/§5.5 row states): no amber "Unusual" pill in
  // this table — an unusual change carries only the good/bad tint, and a jump
  // its tag in the delta hue; the "Compared with usual" column says it in words.
  const chip = deltaChip(p, { density: 'cell', basis: false, over: !row.ownInterval, flag: false, now });
  const tag = row.jump
    ? `<span class="aud-tag aud-tag--${row.kind === 'down' ? 'down' : 'up'}">Unusual jump</span>`
    : '';
  return `<span class="aud-tw">${chip}${tag}</span>${row.ownInterval ? ownIntervalLine(row, o) : ''}`;
}

function usualCell(row) {
  const c = row.passport.compare;
  if (!c) return '<span class="aud-usual aud-usual--none">No readings yet</span>';
  if (row.kind === 'not_comparable') {
    return '<span class="aud-usual aud-usual--none">No usual across a change of measure</span>';
  }
  // A row with NO change reads the usual week itself ("A usual week is about
  // +1"), never the ladder's ratio band: a zero against a usual +1 is not
  // "about 100% below a usual week" in any sense a reader needs (fix round
  // 2026-09-25 optimize-16 w2a1).
  const words = row.kind === 'same' && c.usualText ? c.usualText : (c.ladder || c.usualText || '');
  return `<span class="aud-usual">${e(String(words).replace(/\.$/, ''))}</span>`;
}

function nowCell(row, now) {
  const p = row.passport;
  const g = p.asOf && p.asOf.grade;
  // Stale dots in the Now cell (§5.5): the grade's own mark and word.
  const stale = g === 'aging' || g === 'stale' ? `<span class="aud-nowage pp-vh">${asOfStamp(p, { now })}</span>` : '';
  return passportNumber(p, { size: 'row' }) + stale;
}

function windowText(row, range, o) {
  const w = row.window;
  if (!w) return 'no readings yet';
  if (!w.ok) {
    if (w.sourceChanged && w.to) return `${row.noun} counted from ${day(w.to.date, o)} only`;
    if (w.reason === 'one-reading') return 'one reading in this window';
    return 'no reading far enough back';
  }
  const approx = w.rounded ? APPROX + THIN : '';
  const since = `since ${day(w.from.date, o)}`;
  if (w.change === 0) return w.rounded ? `no measurable change ${since}` : `no change ${since}`;
  return `${approx}${fmtSigned(w.change)} ${since}`;
}

function sparkCell(row, range) {
  if (!row.spark || !range || !range.from) return '';
  const p = row.passport;
  const svg = renderSpark(row.spark, {
    window: { from: range.from, to: range.to },
    value: p && p.value ? p.value.n : undefined,
    width: SPARK_W,
    height: SPARK_H,
  });
  return svg ? `<span class="aud-spark">${svg}</span>` : '<span class="aud-spark aud-spark--none" aria-hidden="true"></span>';
}

function accountCell(row, o) {
  return `<th scope="row" class="aud-acct"><span class="aud-acct__id">${rowLogo(row, o)}`
    + rowName(row, 'aud-acct__h')
    + `<span class="aud-acct__k">${e(row.handle ? row.noun : row.noun)}</span></span></th>`;
}

function rowHtml(row, range, o, now) {
  const cls = ['aud-row'];
  if (row.jump) cls.push('is-jump');
  if (row.kind === 'not_comparable') cls.push('is-switch');
  return `<tr class="${cls.join(' ')}" data-aud-row="${e(row.platformKey)}">`
    + accountCell(row, o)
    + `<td class="aud-c-tw">${thisWeekCell(row, o, now)}</td>`
    + `<td class="aud-c-usual">${usualCell(row)}</td>`
    + `<td class="aud-c-now r">${nowCell(row, now)}</td>`
    + `<td class="aud-c-win"><span class="aud-win">${sparkCell(row, range)}<span class="aud-win__t n" title="${e(windowText(row, range, o))}">${e(windowText(row, range, o))}</span></span></td>`
    + '</tr>';
}

function orientationHtml(g) {
  const t = g.orientation;
  if (!t) return '';
  const members = t.members.map((m) => `<li><span class="aud-om__n">${e(m.handle || m.platformName)}</span>`
    + ` <span class="aud-om__p">${serviceLogo(m.platformKey, { size: LOGO, label: m.platformName, title: m.platformName })}`
    + `<span class="pp-vh">${e(m.platformName)}</span></span>`
    + ` <span class="aud-om__v n">${e((m.rounded ? APPROX + THIN : '') + fmtCount(m.n))} ${e(m.noun)}</span></li>`).join('');
  const left = t.leftOut.length
    ? `<p>${e(`Left out, with no reading: ${joinAnd(t.leftOut.map((x) => x.label))}.`)}</p>` : '';
  const body = `<p>${e(`An orientation total, not a headcount: the same person following on two platforms counts twice. It adds the ${t.members.length} ${g.name} accounts below, each at its own latest reading.`)}</p>`
    + `<ul class="aud-om">${members}</ul>${left}`;
  const label = `${APPROX}${THIN}${fmtCount(t.n)} ${t.words}`;
  // The share of the orientation total each member account holds: one slim
  // bar in the brand paints. It draws each account's own latest reading (the
  // bar never adds anything the total does not), the legend is the ⓘ's list.
  const barItems = t.members.map((m) => ({
    platform: m.platformKey, label: m.handle || m.platformName, gain: m.n, rounded: m.rounded, included: true,
    title: `${m.handle || m.platformName} (${m.platformName}): ${m.rounded ? APPROX + THIN : ''}${fmtCount(m.n)} ${m.noun}`,
  }));
  const bar = serviceBar(barItems, { label: 'Share of the orientation total by account', tip: false, legend: false, cls: 'aud-orient__bar' });
  // Accounts with no reading stay drawn: a dimmed logo, `n/m`, the reason in aria and the ⓘ.
  const cover = t.leftOut.length
    ? coverageRow([
      ...t.members.map((m) => ({ platform: m.platformKey, label: m.handle || m.platformName, included: true })),
      ...t.leftOut.map((x) => ({ platform: x.platformKey, label: x.label, included: false, reason: 'no reading' })),
    ], {
      tip: `Left out, with no reading: ${joinAnd(t.leftOut.map((x) => x.label))}.`,
      label: 'Accounts in this total', size: LOGO,
    })
    : '';
  return `<span class="aud-orient"><span class="aud-orient__v n" aria-label="${e(`Orientation total, about ${fmtCount(t.n)} ${t.words.replace(/\+/g, 'plus')}, across ${t.members.length} accounts`)}">${e(label)}</span>`
    + bar + cover
    + infoDisclosure('What this total adds up', body, 'aud-info--right')
    + '</span>';
}

function groupHead(g) {
  const sub = g.kind === 'streaming'
    ? `whole artist · ${plural(g.count, 'service', 'services')}`
    : plural(g.count, 'account', 'accounts');
  return `<tr class="aud-grouprow"><th scope="rowgroup" colspan="5"><span class="aud-grouprow__in">`
    + `<span class="aud-grouprow__n">${e(g.name)}</span><span class="aud-grouprow__s">${e(sub)}</span>`
    + `<span class="aud-grouprow__sp"></span>${orientationHtml(g)}</span></th></tr>`;
}

/** A logo for the service, then the handle (an account) or hidden name (a bare service). */
function unusualWho(u) {
  const logo = namedLogo(serviceLogo(u.platformKey || u.platform, { size: LOGO, label: u.platformName, title: u.platformName }), u.platformName);
  return `<span class="aud-who">${logo}<span class="${u.handle ? 'aud-who__h' : 'pp-vh'}">${e(u.handle || u.platformName)}</span></span>`;
}

/** The lead sentence, built from counts (§5.5). */
function leadHtml(m, o) {
  const c = m.counts;
  const end = m.interval ? day(m.interval.to, o) : day(m.anchor, o);
  const moved = [];
  if (c.up) moved.push(`<b>${e(plural(c.up, 'account', 'accounts'))} up</b>`);
  if (c.down) moved.push(`${e(String(c.down))} down`);
  if (c.flat) moved.push(`${e(String(c.flat))} with no measurable change`);
  let s = `In the week to ${e(end)}: ${moved.length ? joinAnd(moved) : 'no account has a weekly change yet'}.`;
  if (c.notComparable) {
    const names = Array.from(new Set(m.notComparableNames));
    s += ` ${e(c.notComparable === 1 ? `${names[0]} changed what it counts` : `${c.notComparable} ${names.length === 1 ? `${names[0]} accounts` : 'accounts'} changed what they count`)}, so there is no weekly change for ${c.notComparable === 1 ? 'it' : 'them'} yet.`;
  }
  if (c.tooNew) s += ` ${e(`${plural(c.tooNew, 'account has', 'accounts have')} too little history to compare.`)}`;
  if (m.unusual.length) {
    const items = m.unusual.map((u) => `${unusualWho(u)} (<span class="n">${e((u.rounded ? APPROX + THIN : '') + fmtSigned(u.delta))}</span>)`);
    s += ` Unusual: ${joinAnd(items)}.`;
  } else {
    s += ' Nothing moved unusually.';
  }
  return `<p class="aud-lead">${s}</p>`;
}

function footHtml(m) {
  const parts = ['Followers and subscribers as each platform reports them'];
  const rounded = m.rows.filter((r) => r.passport.exact && r.passport.exact.mark === 'rounded');
  if (rounded.length) parts.push(`≈ ${joinAnd(Array.from(new Set(rounded.map((r) => r.platformName))))} round${rounded.length === 1 ? 's' : ''} for display`);
  parts.push('changes are between readings of the same kind only');
  return `<p class="aud-foot">${e(parts.join(' · '))}.</p>`;
}

/**
 * The empty state (§5.5 States): "No follower captures yet for {artist}",
 * with the one door that fits the reader — Capture for a writer (through
 * writerOnly, so a reader's markup never holds it), "Ask your team" for a
 * reader, whose captures run on a writer's Mac.
 */
function emptyHtml(ctx) {
  const artist = ctx && typeof ctx.artistName === 'string' && ctx.artistName.trim() ? ctx.artistName.trim() : null;
  const line = `No follower captures yet for ${artist || 'this artist'}.`;
  const door = writerOnly(ctx, '<button type="button" class="pp-btn aud-empty__do" data-action="route" data-route="connections">Capture…</button>')
    || `<span class="aud-empty__ask">${e(`Ask your team to capture ${artist || 'this artist'}. ${READER_EXPLANATION}`)}</span>`;
  return `<div class="aud-empty"><p class="aud-empty__t">${e(line)}</p>${door}</div>`;
}

// ── round 4: the figure-first pieces ────────────────────────────────────────

const DOTS_SVG = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><circle cx="3" cy="7" r="1.2" fill="currentColor"/><circle cx="7" cy="7" r="1.2" fill="currentColor"/><circle cx="11" cy="7" r="1.2" fill="currentColor"/></svg>';
const ARROW = { up: '↑', down: '↓' };

const TYPE_WORDS = Object.freeze({
  reel: 'Reel', photo: 'Photo', video: 'Video', carousel: 'Carousel', post: 'Post', story: 'Story',
  short: 'Short', live: 'Live', clip: 'Clip', track: 'Track', status: 'Status', link: 'Link', text: 'Text',
});
function typeWord(w) {
  if (w == null || w === '') return null;
  const k = String(w).toLowerCase();
  return Object.prototype.hasOwnProperty.call(TYPE_WORDS, k) ? TYPE_WORDS[k] : String(w);
}

/** The ••• notes menu (the same two local notes as the shared card). */
function notesMenu() {
  return '<details class="pp-jump__more aud-jc__more"><summary class="pp-btn pp-btn--icon" aria-label="Notes about this jump">'
    + DOTS_SVG + '</summary><div class="pp-menu" role="menu">'
    + '<button type="button" role="menuitem" class="pp-menu__item" data-action="jump:note" data-note="looks-right">'
    + '<span class="pp-menu__t">The count looks right</span></button>'
    + '<button type="button" role="menuitem" class="pp-menu__item" data-action="jump:note" data-note="counting-glitch">'
    + '<span class="pp-menu__t">Looks like a counting glitch</span></button>'
    + `<span class="pp-menu__foot">${whereThisLives('local')}</span>`
    + '</div></details>';
}

/**
 * The share of the 90-day change as a donut. The number printed is the
 * model's own words ("98%", "nearly all" when rounded); the arc only draws
 * a stated percent, and "nearly all" fills it to the 95% the words promise.
 */
function shareDonut(share) {
  if (!share) return '';
  const m = /(\d+)%/.exec(String(share));
  const f = m ? Math.max(0, Math.min(1, Number(m[1]) / 100)) : (/nearly all/.test(share) ? 0.95 : null);
  if (f == null) return '';
  const r = 15;
  const c = 2 * Math.PI * r;
  const arc = `<circle class="aud-donut__v" cx="20" cy="20" r="${r}" stroke-dasharray="${(f * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 20 20)"/>`;
  return '<span class="aud-jc__share">'
    + `<svg class="aud-donut" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true" focusable="false"><circle class="aud-donut__t" cx="20" cy="20" r="${r}"/>${arc}</svg>`
    + `<span class="aud-jc__sharet"><b class="n">${e(share)}</b><span>of 90-day change</span></span></span>`;
}

/** The usual range as a sliver against this week's bar (never a fake scale). */
function usualBar(c, platform) {
  const u = c && c.usual ? c.usual : null;
  const d = c && c.delta != null ? Math.abs(c.delta) : null;
  if (d == null) return '';
  // Under the rounding: the model's own words say so (usual.js usualText).
  const underRounding = !!(u && u.stepAware && /rounding/i.test(String(c.usualText || '')));
  const known = !!(u && u.lo != null && u.hi != null) && !underRounding;
  const aLo = known ? Math.abs(u.lo) : 0;
  const aHi = known ? Math.abs(u.hi) : 0;
  const sameSign = known && Math.sign(u.lo) === Math.sign(u.hi);
  const bandFrom = sameSign ? Math.min(aLo, aHi) : 0;
  const bandTo = Math.max(aLo, aHi);
  const scale = Math.max(d, bandTo, 1);
  // A CSS length (not a displayed figure): tenths of a percent of the track.
  const pct = (v) => `${Math.round(Math.max(0, Math.min(100, (v / scale) * 100)) * 10) / 10}%`;
  const band = known
    ? `<span class="aud-ubar__usual" style="left:${pct(bandFrom)};width:${pct(Math.max(bandTo - bandFrom, scale * 0.012))}"></span>`
    : (underRounding ? '<span class="aud-ubar__usual is-hatched" style="left:0;width:4%"></span>' : '');
  const usualWords = underRounding
    ? `usual: under ${platformName(platform) || 'the platform'}’s rounding`
    : (u && u.median != null ? `usual ≈ ${fmtSigned(Math.round(u.median))} / week` : 'no usual yet');
  return `<div class="aud-ubar" title="${e(c.usualText || usualWords)}"><span class="aud-ubar__track"><span class="aud-ubar__v aud-ubar__v--${c.delta < 0 ? 'down' : 'up'}" style="width:${pct(d)}"></span>${band}</span>`
    + `<span class="aud-ubar__l"><span>${e(usualWords)}</span><span>this week</span></span></div>`;
}

// The designed fallback tile (matches screens/content/post-nav.js's _tile):
// the lead platform's hue and its mark — never an error sentence in a small
// tile. Used only once a cover is confirmed absent or a fetch has failed.
function postTileFallback(p, platform) {
  return platformTile(platform, p.typeWord, { size: 20 });
}

function postTile(p, platform, o, mediaCache) {
  const tw = typeWord(p.typeWord);
  const cover = coverSlot(p.cover, () => (p.cover
    ? _coverImg(p.cover, mediaCache, () => postTileFallback(p, platform))
    : postTileFallback(p, platform)), mediaCache);
  const f = p.figure;
  const fig = f && f.n != null
    ? `<span class="aud-pt__fig"><b class="n">${e(fmtCount(f.n))}</b> ${e(f.noun || '')}</span>`
    : '<span class="aud-pt__fig aud-pt__fig--none">—</span>';
  const meta = [tw, p.date ? fmtDay(p.date, o) : null].filter(Boolean).join(' · ');
  return `<li class="aud-pt"${p.caption ? ` title="${e(p.caption)}"` : ''}><span class="aud-pt__cover">${cover}</span>${fig}<span class="aud-pt__m">${e(meta)}</span></li>`;
}

// A resolved cover (same convention as post-nav.js's _tile / content/table.js's
// _coverCell): mediaCache[url] is the resolved data: URL once the media:cover
// proxy has fetched it, 'pending' while in flight, 'error' on a terminal
// failure — the fallback tile covers both the not-yet-resolved and the
// failed cases, never an error sentence in a 112×140 tile.
function _coverImg(rawUrl, mediaCache, fallback) {
  const cached = (mediaCache || {})[rawUrl];
  if (cached && cached !== 'pending' && cached !== 'error') {
    return `<img class="aud-pt__img" src="${e(cached)}" alt="" loading="lazy" decoding="async">`;
  }
  return fallback();
}

// design-17 U4 (SCREEN-ANATOMY-17 §4): the window is printed once, in the
// section title. A card prints its own interval only when it differs, and its
// as-of stamp only when the reading is aging, stale or stopped (a fresh stamp
// would repeat the title's date).
function sameInterval(a, b) {
  return !!(a && b && a.from === b.from && a.to === b.to);
}
function freshnessStamp(p, now) {
  const g = p && p.asOf ? p.asOf.grade : null;
  return g === 'aging' || g === 'stale' || g === 'stopped' ? asOfStamp(p, { now }) : '';
}

/** One figure-first jump card (round 4). The id keys the local notes. */
export function renderJumpFigure(j, { now = null, o = {}, mediaCache = null, sharedInterval = null } = {}) {
  if (!j || !j.passport) return '';
  const p = j.passport;
  const c = p.compare || {};
  const acct = p.whose || {};
  const plat = acct.platformKey || acct.platform || j.platformKey;
  const who = acct.handle || acct.persona || platformName(acct.platform) || '';
  const noun = p.metric && p.metric.noun ? p.metric.noun : '';
  const iv = j.interval;
  const dir = c.delta != null && c.delta < 0 ? 'down' : 'up';
  const approx = c.rounded ? APPROX + THIN : '';
  const posts = Array.isArray(j.posts) ? j.posts : [];
  const pct = c.pct != null && Number.isFinite(c.pct) ? fmtPct(c.pct, { signed: true, rounded: !!c.rounded }) : null;
  const timing = j.timing
    ? infoDisclosure('About the timing', `<p>${e(j.timing.lead)}</p>${j.timing.baseRateText ? `<p>${e(j.timing.baseRateText)}</p>` : ''}`)
    : '';
  const inset = posts.length
    ? '<div class="aud-inset aud-jc__posts">'
      + `<div class="aud-inset__hd"><span>Posted in this window</span><span class="aud-chip aud-chip--dash">timing only${j.timing && iv && iv.days ? ` · ±${e(String(iv.days))} d` : ''}</span>${timing}`
      + '</div>'
      + `<ul class="aud-pts">${posts.slice(0, 6).map((x) => postTile(x, plat, o, mediaCache)).join('')}</ul></div>`
    : `<p class="aud-inset aud-jc__noposts">${e('No posts stored between these two readings.')}</p>`;
  return `<article class="aud-jc" data-pp-block id="${e(jumpCardId(j))}" aria-label="${e(j.headline || '')}">`
    + `<header class="aud-jc__hd">${serviceLogo(plat, { size: LOGO, label: platformName(acct.platform) || '', title: platformName(acct.platform) || '' })}<span class="aud-jc__who${acct.handle || acct.persona ? '' : ' pp-vh'}">${e(who)}</span>`
    + (noun ? `<span class="aud-jc__noun">${e(noun)}</span>` : '')
    + (iv && iv.from && iv.to && !sameInterval(iv, sharedInterval) ? `<span class="aud-chip n">${e(`${fmtDay(iv.from, o)} → ${fmtDay(iv.to, o)}`)}</span>` : '')
    + `<span class="aud-jc__sp"></span><span class="aud-badge aud-badge--${dir}">Unusual jump</span>${notesMenu()}</header>`
    + '<div class="aud-jc__hero">'
    + `<div class="aud-jc__fig"><span class="aud-jc__delta aud-jc__delta--${dir} n">${ARROW[dir]} ${e(approx + fmtSigned(c.delta))}</span>`
    + `<span class="aud-jc__sub n">${pct ? `${e(pct)} · ` : ''}now ${passportNumber(p, { size: 'row' })}</span></div>`
    + usualBar(c, plat)
    + shareDonut(j.share)
    + '</div>'
    + inset
    + '<footer class="aud-jc__ft">'
    + (posts.length
      ? `<button type="button" class="pp-btn aud-jc__door" data-action="jump:open-posts" data-account="${e(acct.accountKey || '')}" data-platform="${e(plat || '')}"`
        + ` data-from="${e(iv && iv.from ? iv.from : '')}" data-to="${e(iv && iv.to ? iv.to : '')}">Open these posts →</button>`
      : '')
    + `<span class="aud-jc__sp"></span>${freshnessStamp(p, now)}</footer></article>`;
}

/**
 * The 12-week strip: one bar per week-end, signed around a midline, each on
 * the row's own scale. Colour only on an unusual week; an unread week is a
 * dashed gap (never 0); a week across a change of measure has no bar.
 */
function weekStrip(row, o) {
  const weeks = Array.isArray(row.weeks) ? row.weeks : [];
  if (!weeks.length) return '<span class="aud-strip aud-strip--none" aria-hidden="true"></span>';
  const W = 132; const H = 26; const n = weeks.length; const gap = 2;
  const bw = (W - gap * (n - 1)) / n;
  const max = Math.max(1, ...weeks.filter((w) => w.delta != null).map((w) => Math.abs(w.delta)));
  const mid = H / 2;
  let bars = '';
  weeks.forEach((w, i) => {
    const x = (i * (bw + gap)).toFixed(1);
    if (!w.read) {
      bars += `<rect class="aud-strip__gap" x="${x}" y="1" width="${bw.toFixed(1)}" height="${H - 2}" rx="1.5"><title>${e(`Week to ${fmtDay(w.end, o)}: not read`)}</title></rect>`;
      return;
    }
    if (w.delta == null) return;
    const h = Math.max(1.5, (Math.abs(w.delta) / max) * (mid - 1));
    const y = w.delta >= 0 ? mid - h : mid;
    const cls = w.unusual === true ? ` is-unusual is-${w.delta < 0 ? 'down' : 'up'}` : '';
    bars += `<rect class="aud-strip__b${cls}" x="${x}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5"><title>${e(`Week to ${fmtDay(w.end, o)}: ${(w.rounded ? APPROX + THIN : '') + fmtSigned(w.delta)}${w.unusual === true ? ' (unusual)' : ''}`)}</title></rect>`;
  });
  const unread = weeks.filter((w) => !w.read).length;
  const label = `${n} weekly changes, weeks to ${fmtDay(weeks[0].end, o)} – ${fmtDay(weeks[n - 1].end, o)}`
    + `${row.unusualWeeks ? `; ${row.unusualWeeks} unusual` : ''}${unread ? `; ${unread} not read` : ''}`;
  return `<svg class="aud-strip" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${e(label)}">`
    + `<line class="aud-strip__mid" x1="0" x2="${W}" y1="${mid}" y2="${mid}"/>${bars}</svg>`;
}

function usualShort(row) {
  const c = row.passport.compare;
  const u = c && c.usual;
  if (!u) return '';
  if (u.stepAware && /rounding/i.test(String(c.usualText || ''))) return `under ${row.platformName}’s rounding`;
  if (u.median == null) return 'no usual yet';
  const spread = u.lo != null && u.hi != null ? Math.max(Math.abs(u.lo - u.median), Math.abs(u.hi - u.median)) : null;
  return `usual ${spread != null && spread > Math.abs(u.median) ? `± ${fmtCount(Math.round(spread))}` : `≈ ${fmtSigned(Math.round(u.median))}`}`;
}

function stripRow(row, o, now, { tag = false } = {}) {
  const c = row.passport.compare;
  const chip = deltaChip(row.passport, { density: 'cell', basis: false, over: true, flag: false, now });
  const usual = usualShort(row);
  const bare = !row.handle;
  return `<li class="aud-srow${tag ? ' is-unusual' : ''}${bare ? ' aud-srow--bare' : ''}" data-aud-srow="${e(row.platformKey)}">`
    + `<span class="aud-srow__id">${rowLogo(row, o)}${rowName(row, 'aud-srow__h')}${bare ? `<span class="aud-srow__kn">${e(row.noun)}</span>` : ''}</span>`
    + (bare ? '' : `<span class="aud-srow__k">${e(row.noun)}</span>`)
    + weekStrip(row, o)
    + `<span class="aud-srow__d">${chip || '<span class="aud-srow__none">—</span>'}</span>`
    + `<span class="aud-srow__u" title="${e(c && c.usualText ? c.usualText : '')}">${e(usual)}</span>`
    + (tag ? `<span class="aud-badge aud-badge--${c && c.delta < 0 ? 'down' : 'up'}">${e(row.unusualWeeks === 1 ? 'Unusual week' : `${row.unusualWeeks || 1} unusual weeks`)}</span>` : '<span></span>')
    + '</li>';
}

function leftOutLine(m, o) {
  const items = (m.leftOutRows || []).map(({ row, why }) => {
    const name = `${row.platformName} ${row.handle || ''}`.trim();
    if (why === 'basis' && row.switchText) return `${name} (basis changed after ${fmtDay(row.switchText.date, o)}: ${row.switchText.noun} → ${row.switchText.to})`;
    if (why === 'unread') return `${name} (no readings yet)`;
    return `${name} (too little history to judge a week)`;
  });
  const unread = (m.calmRows || []).filter((r) => r.unreadWeeks)
    .map((r) => `${r.platformName} ${r.handle || ''}`.trim() + ` ${r.unreadWeeks} of ${r.weeks.length} weeks not read`);
  const parts = [];
  if (items.length) parts.push(`Left out: ${items.join(' · ')}`);
  if (unread.length) parts.push(unread.join(' · '));
  // A labelled count with the list behind its ⓘ (SCREEN-ANATOMY-17 §3): never a
  // wrapping grey paragraph in the panel.
  const n = items.length + unread.length;
  return n
    ? '<div class="aud-leftout"><span class="aud-leftout__k">Not read</span>'
      + `<span class="aud-chip n">${e(plural(n, 'account', 'accounts'))}</span>`
      + `${infoTip(`${parts.join('. ')}.`, { label: 'Accounts not read' })}</div>`
    : '';
}

/**
 * renderGrowing(page, ctx) → the section HTML. `page.growing` is the model.
 */
export function renderGrowing(page, { now = null, o = {}, ctx = null } = {}) {
  const m = page.growing;
  if (!m || m.state === 'unread') {
    return sectionFrame({ id: 'growth', title: 'Growing?', body: sectionError('the follower readings', 'Nothing is compared until the readings land.') });
  }
  if (m.state === 'empty') {
    return sectionFrame({ id: 'growth', title: 'Growing?', body: emptyHtml(ctx) });
  }
  const range = m.range;
  const head = intervalText(m.interval, o);
  const winHead = range && range.from
    ? `${range.days == null ? 'All readings' : range.label} · ${fmtWindow(range.from, range.to, o)}` : range.label;
  const body = m.groups.map((g) => `<tbody class="aud-group" data-aud-group="${e(g.key)}">${groupHead(g)}`
    + g.rows.map((row) => rowHtml(row, range, o, now)).join('') + '</tbody>').join('');
  const table = '<div class="aud-tablewrap"><table class="aud-table">'
    + `<caption class="pp-vh">${e(`Followers and subscribers by account: the change in the week to ${day(m.anchor, o)}, compared with a usual week, the latest reading and the change over the window.`)}</caption>`
    + '<thead><tr>'
    + '<th scope="col" class="aud-h-acct">Account</th>'
    + `<th scope="col" class="aud-h-tw">This week${head ? `<span class="aud-th-sub n">${e(head)}</span>` : ''}</th>`
    + '<th scope="col" class="aud-h-usual">Compared with usual<span class="aud-th-sub">a usual week, last 8 weeks</span></th>'
    + '<th scope="col" class="aud-h-now r">Now<span class="aud-th-sub">latest reading</span></th>'
    + `<th scope="col" class="aud-h-win">${e(range && range.days === 90 ? '90 days' : (range ? range.label : 'Window'))}<span class="aud-th-sub n">${e(`${winHead ? `${fmtWindow(range.from, range.to, o)} · ` : ''}same source`)}</span></th>`
    + `</tr></thead>${body}</table></div>`;
  const jumps = m.jumps.length
    ? `<div class="aud-jumps" data-n="${m.jumps.length}">${m.jumps.map((j) => renderJumpFigure(j, { now, o, mediaCache: (ctx && ctx.mediaCache) || {}, sharedInterval: m.interval })).join('')}</div>`
    : '';
  const unusualRows = m.unusualRows || [];
  const calmRows = m.calmRows || [];
  const unusualList = unusualRows.length
    ? `<ul class="aud-card aud-srows aud-srows--unusual">${unusualRows.map((r) => stripRow(r, o, now, { tag: true })).join('')}</ul>` : '';
  const leftOut = leftOutLine(m, o);
  const calmHead = calmRows.length
    ? '<h3 class="aud-calm__t">Within the usual range'
      + `${infoTip('Every week in the window was usual. An account with any unusual week shows above.', { label: 'About this list' })}</h3>`
    : '';
  const nothing = !jumps && !unusualList && !calmRows.length ? quietLine('No account has a judged week yet.') : '';
  const all = '<details class="aud-all"><summary class="aud-all__s"><span class="aud-all__b">Every account</span>'
    + '<span class="aud-all__n">the usual in words · orientation totals</span>'
    + `<span class="aud-all__chev" aria-hidden="true">${CHEVRON_SVG}</span></summary>`
    + leadHtml(m, o)
    + `<div class="aud-grow">${table}</div>`
    + footHtml(m)
    + '</details>';
  const calm = '<div class="aud-calm aud-card">'
    + calmHead
    + (calmRows.length ? `<ul class="aud-srows">${calmRows.map((r) => stripRow(r, o, now)).join('')}</ul>` : '')
    + leftOut
    + all
    + '</div>';
  return sectionFrame({
    id: 'growth',
    title: 'Growing?',
    shared: [`week to ${day(m.interval ? m.interval.to : m.anchor, o)}`],
    updated: m.anchor || null,
    now,
    body: `<div class="aud-grow2${jumps ? ' has-jumps' : ''}">${jumps}${unusualList}${nothing}${calm}</div>`,
  });
}
