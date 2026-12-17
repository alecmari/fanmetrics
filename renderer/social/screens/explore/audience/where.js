// screens/explore/audience/where.js — §5.5 item 5, "Where"
// (optimize-16 w2a1, unit u26, 2026-09-25).
//
// ONE service at a time (a pop-up button), because every service counts its
// own thing (Spotify and Amazon: listeners; Apple: plays) and places are
// never added across services. Two views (a trailing segmented control):
//   Countries & cities — the map and the two ranked lists, following ONE
//     capture picked on the scrubber (knobs labelled with capture dates; the
//     lists re-render from the same stop, components/geo-map.js dispatches
//     `wscrub:change`). Units and windows live in the table heads. A "Compare
//     to" capture adds a column; a place missing from it prints "—", never 0.
//     Bars are scaled to the LARGEST NON-LEADING value, so one dominant
//     country does not flatten the rest; the leader's bar is capped and says
//     so.
//   By song — one song's countries (per-song geography), from its fullest
//     recent capture, named with its date and why.
// Pandora's US ZIP areas are their own card (plays by area, all time), never
// mixed with Pandora's 365-day captures.
import { worldMapHTML, geoPointsFromRows, isoOf } from '../../../components/geo-map.js';
import { sourceGlyph } from '../../../components/passport.js';
import { geoUnitWord, geoBarScale, geoWindowWords } from '../../../adapters/explore-audience-adapter.js';
import { fmtDay, fmtCount } from '../../../lib/passport-format.js';
import { escapeHtml } from '../../../lib.js';
import {
  sectionFrame, sectionError, quietLine, popupMenu, pName, plural, infoDisclosure, CHEVRON_SVG,
} from './common.js';

const e = escapeHtml;
const pfoot = (html) => (html ? `<div class="aud-pfoot">${html}</div>` : '');
const emptyCard = (text) => `<div class="aud-card aud-empty">${quietLine(text)}</div>`;

export const MAP_ID = 'explore-audience-geo';
export const GEO_INST = 'xa-geo';
const HEAD_ROWS = 10;

/**
 * geoRowKey(r, kind, isZip) — the map↔list link key for one ranked row. It
 * must be byte-identical to the key geo-map derives for the same row: an ISO
 * code (lower-cased) for a country, the city's own name for a city, "zip3 nnn"
 * for a Pandora prefix.
 */
export function geoRowKey(r, kind, isZip) {
  if (isZip) {
    const z = String(r.code || r.name || '').replace(/^ZIP3-/i, '');
    return `zip3 ${z}`.trim().toLowerCase();
  }
  if (kind === 'city') return String(r.name || '').trim().toLowerCase();
  return String(isoOf(r.name, r.code) || r.name || '').trim().toLowerCase();
}

function compareKey(r, kind) {
  if (kind === 'city') return [r.name, r.region].filter(Boolean).map((s) => String(s).trim().toLowerCase()).join('|');
  return String(isoOf(r.name, r.code) || r.code || r.name || '').trim().toLowerCase();
}

/** "last 28 days to Sep 20" · "all time to Sep 20" · "captured Sep 20". */
export function windowPhrase(period, capturedAt, o) {
  const w = geoWindowWords(period);
  const d = fmtDay(capturedAt, o);
  if (!w) return `captured ${d}`;
  return /days$/.test(w) ? `last ${w} to ${d}` : `${w} to ${d}`;
}

function unitLabel(p) {
  const u = geoUnitWord(p.platformKey);
  return `${pName(p.platformKey)} ${u}`;
}

function bar(value, scale, isLeader, capped) {
  const w = Math.max(0, Math.min(1, value / (scale || 1)));
  if (w <= 0) return '<span class="aud-gbarcell" aria-hidden="true"></span>';
  const cap = isLeader && capped ? ' is-capped' : '';
  return `<span class="aud-gbarcell${cap}" aria-hidden="true"><span class="aud-gbarcell__b" style="--w:${String(Math.round(w * 10000) / 10000)}"></span></span>`;
}

function geoTable({ rows, kind, isZip = false, title, unitHead, curDate, cmpDate, cmpRows, o, capNote = true, foot = '' }) {
  const { scale, capped } = geoBarScale(rows);
  const cmpBy = cmpRows ? new Map(cmpRows.map((r) => [compareKey(r, kind), r])) : null;
  const row = (r, i) => {
    const c = cmpBy ? cmpBy.get(compareKey(r, kind)) : undefined;
    // A region code with no letters ("00") names nothing; the country does.
    const reg = kind === 'city' ? ((/[a-z]/i.test(String(r.region || '')) ? r.region : '') || r.countryName || '') : '';
    return `<tr class="aud-geo-r" data-geo-row="${e(geoRowKey(r, kind, isZip))}">`
      + `<th scope="row" class="aud-geo-n"><span class="aud-geo-nm">${e(isZip ? `${String(r.code || r.name).replace(/^ZIP3-/i, '')}xx` : (r.name || r.code || ''))}</span>`
      + (reg ? `<span class="aud-geo-reg">${e(reg)}</span>` : '') + '</th>'
      + `<td class="aud-geo-b">${bar(r.value, scale, i === 0, capped)}</td>`
      + `<td class="aud-geo-v r n">${e(fmtCount(r.value))}</td>`
      + (cmpBy ? `<td class="aud-geo-c r n"${c ? '' : ' title="Not in that capture’s list"'}>${e(c ? fmtCount(c.value) : '—')}</td>` : '')
      + '</tr>';
  };
  const head = `<thead><tr><th scope="col" class="aud-geo-hn"><span class="pp-vh">${e(title)}</span></th><th scope="col" class="aud-geo-hb"><span class="pp-vh">Bar</span></th>`
    + `<th scope="col" class="aud-geo-hv r n">${e(fmtDay(curDate, o))}</th>`
    + (cmpBy ? `<th scope="col" class="aud-geo-hc r n">${e(fmtDay(cmpDate, o))}</th>` : '')
    + '</tr></thead>';
  const top = rows.slice(0, HEAD_ROWS).map(row).join('');
  const tail = rows.length > HEAD_ROWS
    ? `<tbody class="aud-geo-tail"><tr><td colspan="${cmpBy ? 4 : 3}"><details class="aud-geo-more"><summary>${e(`Show all ${rows.length}`)}</summary>`
      + `<table class="aud-geo-t aud-geo-t--tail"><tbody>${rows.slice(HEAD_ROWS).map((r, i) => row(r, i + HEAD_ROWS)).join('')}</tbody></table></details></td></tr></tbody>`
    : '';
  const note = capNote && capped && rows.length > 1
    ? e(`${rows[0].name || rows[0].code}'s bar is capped: bars are scaled to the second-largest place so the rest stay readable.`)
    : '';
  return `<div class="aud-geo-col aud-card-col"><header class="aud-card__hd"><h3 class="aud-card__t">${e(title)}</h3>${unitHead ? `<span class="aud-card__s">${e(unitHead)}</span>` : ''}</header>`
    + `<table class="aud-geo-t">${head}<tbody>${top}</tbody>${tail}</table>${pfoot([note, e(foot)].filter(Boolean).join(' '))}</div>`;
}

/** The stops of the chosen service's timeline, oldest first. */
function stopsOf(cur) {
  const tl = cur && cur.timeline;
  return tl && Array.isArray(tl.stops) ? tl.stops : [];
}

/**
 * The lists for ONE stop (the scrubber's). Exported so audience.js can
 * re-render them in place when the scrubber moves (`wscrub:change`).
 */
export function whereLists(cur, stopIdx, cmpIdx, o) {
  const stops = stopsOf(cur);
  const s = stops[stopIdx] || null;
  const isZip = false;
  if (!s) {
    // No dated series: the latest window as read.
    const cRows = cur.countries.rows;
    const tRows = cur.cities.rows;
    return listsHtml(cur, { countries: cRows, cities: tRows, date: cur.capturedAt }, null, isZip, o);
  }
  const cmp = cmpIdx != null && cmpIdx >= 0 && cmpIdx !== stopIdx ? stops[cmpIdx] || null : null;
  return listsHtml(cur, { countries: s.countries, cities: s.cities, date: s.capturedAt }, cmp, isZip, o);
}

function listsHtml(cur, stop, cmp, isZip, o) {
  const unit = unitLabel(cur);
  const cols = [];
  let countryHead = null;
  const cPer = cur.countries.period || (cur.timeline && cur.timeline.countryPeriod);
  const tPer = cur.cities.period || (cur.timeline && cur.timeline.cityPeriod);
  if (stop.countries && stop.countries.length) {
    countryHead = `${unit} · ${windowPhrase(cPer, stop.date, o)}${cur.countryPartial ? ' · only some countries' : ''}`;
    cols.push(geoTable({
      rows: stop.countries, kind: 'country', isZip, title: 'Country',
      unitHead: countryHead,
      curDate: stop.date, cmpDate: cmp && cmp.capturedAt, cmpRows: cmp ? (cmp.countries || []) : null, o,
    }));
  } else if (cur.timeline && cur.timeline.hasCountry) {
    cols.push(emptyCard(`No countries captured on ${fmtDay(stop.date, o)}.`));
  }
  if (stop.cities && stop.cities.length) {
    cols.push(geoTable({
      rows: stop.cities, kind: 'city', title: 'City',
      unitHead: ((h) => (h === countryHead ? '' : h))(`${unit} · ${windowPhrase(tPer, stop.date, o)}${cur.cityPartial ? ' · only some cities' : ''}`),
      curDate: stop.date, cmpDate: cmp && cmp.capturedAt, cmpRows: cmp ? (cmp.cities || []) : null, o,
    }));
  } else if (cur.timeline && cur.timeline.hasCity) {
    cols.push(emptyCard(`No cities captured on ${fmtDay(stop.date, o)}.`));
  }
  return `<div class="aud-geo-lists" data-aud-geo-lists>${cols.join('') || emptyCard('No places in this capture.')}</div>`;
}

function timelineOpts(cur, o) {
  const tl = cur.timeline;
  if (!tl || !Array.isArray(tl.stops) || !tl.stops.length) return null;
  const unit = geoUnitWord(cur.platformKey);
  return {
    key: tl.key,
    platformLabel: '',
    listsFollow: true,
    stops: tl.stops.map((s) => ({
      capturedAt: s.capturedAt,
      date: fmtDay(s.capturedAt, o),
      lead: 'Showing the capture of',
      missing: [
        tl.hasCountry && !s.countries ? 'countries not captured on this date' : '',
        tl.hasCity && !s.cities ? 'cities not captured on this date' : '',
      ].filter(Boolean).join(', '),
      points: geoPointsFromRows({
        top_countries: (s.countries || []).map((r) => ({ name: r.name, code: r.code, value: r.value })),
        top_cities: (s.cities || []).map((r) => ({ name: r.name, code: r.code, region: r.region, value: r.value })),
      }, { unitWord: unit, countryPeriod: tl.countryPeriod, cityPeriod: tl.cityPeriod }),
    })),
  };
}

function zipCard(aud, o) {
  const r = aud && aud.readings;
  const zips = r && Array.isArray(r.zip) ? r.zip : [];
  if (!zips.length) {
    // 2026-09-27 round 4: an artist with a Pandora account and no ZIP capture
    // gets the card's empty state (a fact, not an error), never a blank.
    const hasPandora = !!(r && Array.isArray(r.accounts)
      && r.accounts.some((a) => /^pandora/i.test(String(a.basePlatform || a.platformKey || ''))));
    if (!hasPandora) return '';
    return '<article class="aud-card aud-zip is-empty">'
      + `<header class="aud-card__hd">${sourceGlyph('pandora', { size: 'row' })}<h3 class="aud-card__t">Pandora · US ZIP areas</h3>`
      + '<span class="aud-card__s">plays by area, all time</span>'
      + '<span class="aud-chip aud-card__chip">no ZIP capture yet</span></header></article>';
  }
  const all = zips.find((z) => /^(lifetime|ltd|all_?time)$/i.test(String(z.period || '')));
  const main = all || zips.slice().sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : -1))[0];
  const others = zips.filter((z) => z !== main && z.capturedAt > main.capturedAt);
  const { scale, capped } = geoBarScale(main.areas.map((a) => ({ value: a.value })));
  const rows = main.areas.slice(0, 8).map((a, i) => `<tr class="aud-geo-r" data-geo-row="${e(`zip3 ${a.zip}`)}">`
    + `<th scope="row" class="aud-geo-n"><span class="aud-geo-nm">${e(`ZIP ${a.zip}xx`)}</span></th>`
    + `<td class="aud-geo-b">${bar(a.value, scale, i === 0, capped)}</td>`
    + `<td class="aud-geo-v r n">${e(fmtCount(a.value))}</td></tr>`).join('');
  const later = others.map((z) => {
    const w = geoWindowWords(z.period);
    const top = z.areas.slice(0, 3).map((a) => `${a.zip}xx ${fmtCount(a.value)}`).join(', ');
    return `The newer ${w ? `${w} ` : ''}captures (latest ${fmtDay(z.capturedAt, o)}) list ${plural(z.areas.length, 'area', 'areas')}${top ? ` (${top})` : ''}.`;
  }).join(' ');
  return '<article class="aud-card aud-zip">'
    + `<header class="aud-card__hd">${sourceGlyph('pandora', { size: 'row' })}<h3 class="aud-card__t">Pandora · US ZIP areas</h3>`
    + `<span class="aud-card__s">${e(`plays, ${windowPhrase(main.period, main.capturedAt, o)} · ${plural(main.areas.length, 'area', 'areas')}`)}</span></header>`
    + `<table class="aud-geo-t"><thead><tr><th scope="col">Area</th><th scope="col"><span class="pp-vh">Bar</span></th><th scope="col" class="r">${e('Plays')}</th></tr></thead><tbody>${rows}</tbody></table>`
    + pfoot(`${e('Each window is listed on its own; the windows are never mixed.')}${infoDisclosure('About ZIP areas', `<p>${e(`${later ? `${later} ` : ''}A ZIP area is a US postal prefix, so these are plays by area, not listeners.`)}</p>`)}`)
    + '</article>';
}

function songView(aud, songId, o) {
  const r = aud && aud.readings;
  const songs = r && Array.isArray(r.songs) ? r.songs : [];
  if (!songs.length) return emptyCard('No per-song geography has been captured yet.');
  const cur = songs.find((s) => `${s.releaseId}|${s.platformKey}|${s.period || ''}` === songId) || songs[0];
  const items = songs.map((s) => ({
    value: `${s.releaseId}|${s.platformKey}|${s.period || ''}`,
    label: s.title || 'Untitled',
    sub: `${pName(s.platformKey)} · ${plural(s.shown.rows.length, 'country', 'countries')}`,
  }));
  const picker = popupMenu({
    label: 'Song', value: `${cur.releaseId}|${cur.platformKey}|${cur.period || ''}`, items, action: 'aud:where-song', id: 'where-song',
  });
  const unit = `${pName(cur.platformKey)} ${geoUnitWord(cur.platformKey)}`;
  const moved = cur.latest && cur.shown.capturedAt !== cur.latest.capturedAt
    ? `Captures after ${fmtDay(cur.shown.capturedAt, o)} list only ${plural(cur.latest.countries, 'country', 'countries')}; showing ${fmtDay(cur.shown.capturedAt, o)}, the last capture with a full list.`
    : '';
  return `<div class="aud-song"><div class="aud-song__bar">${picker}</div>`
    + '<div class="aud-geo-lists">'
    + geoTable({
      rows: cur.shown.rows, kind: 'country', title: 'Country',
      unitHead: `${unit} · ${windowPhrase(cur.period, cur.shown.capturedAt, o)} · ${cur.title || 'this song'}`,
      curDate: cur.shown.capturedAt, cmpRows: null, o, foot: moved,
    })
    + '</div></div>';
}

// ── services with no places (D-03 / D-05, carried over from the U-53 page) ──
// The read model's capability vocabulary is exactly three words
// ('not-provided-by-platform' | 'not-captured-yet' | 'available'); anything
// else is UNKNOWN and says so. Country and city are separate capabilities: a
// mixed row names each scope rather than one verdict that is wrong about half
// of it. A service that reports places is never listed here.
const GEO_CAP_WORDS = new Set(['not-provided-by-platform', 'not-captured-yet', 'available']);
const GEO_SCOPE_RANK = { 'not-captured-yet': 0, 'not-provided-by-platform': 1, unknown: 2 };
const GEO_STATE_WHY = Object.freeze({
  'not-provided-by-platform': 'A fact about the platform: nothing could be captured.',
  'not-captured-yet': 'The platform does expose this; it has not been captured yet.',
  'capability-unknown': 'Whether this platform exposes places is UNKNOWN here: neither “not exposed” nor “captured nothing” is claimed.',
  mixed: 'Country and city are separate capabilities on this platform, and they are not in the same state.',
});

function geoScopeWord(v) { return GEO_CAP_WORDS.has(v) ? v : 'unknown'; }

function geoScopePhrase(scope, word) {
  if (word === 'not-captured-yet') return `no ${scope} rows stored`;
  if (word === 'not-provided-by-platform') return `${scope} is not exposed`;
  return `${scope} capability not reported`;
}

/** geoNoState(capabilityRow) → { state, why } (exported for tests). */
export function geoNoState(c) {
  const co = geoScopeWord(c.geoCountry);
  const ci = geoScopeWord(c.geoCity);
  if (co === ci) {
    if (co === 'not-provided-by-platform') return { state: co, why: 'not exposed by this platform' };
    if (co === 'not-captured-yet') return { state: co, why: 'no geography rows stored' };
    return { state: 'capability-unknown', why: 'geography capability not reported' };
  }
  const parts = [['country', co], ['city', ci]]
    .sort((a, b) => GEO_SCOPE_RANK[a[1]] - GEO_SCOPE_RANK[b[1]])
    .map(([scope, word]) => geoScopePhrase(scope, word));
  return { state: 'mixed', why: parts.join('; ') };
}

function noPlaces(aud) {
  const rows = (aud.capability || []).filter((c) => c.geoCountry !== 'available' && c.geoCity !== 'available');
  if (!rows.length) return '';
  const items = rows.map((c) => {
    const { state, why } = geoNoState(c);
    return `<li class="aud-nogeo" data-state="${e(state)}"><span class="aud-nogeo__n">${e(pName(c.platformKey))}</span>`
      + ` <span class="aud-nogeo__w">${e(why)}</span><span class="aud-nogeo__x">${e(GEO_STATE_WHY[state] || '')}</span></li>`;
  }).join('');
  return `<div class="aud-card aud-nogeos-card"><details class="aud-why aud-nogeos"><summary>${e(`Services with no places (${rows.length})`)}${CHEVRON_SVG}</summary><ul>${items}</ul></details></div>`;
}

/**
 * renderWhere(aud, view, { o, now }) — `view` is audience.js's per-screen
 * state: { geoPlat, mode: 'places'|'song', stopKey, stopAt, cmpAt, song }.
 */
export function renderWhere(aud, view = {}, { o = {} } = {}) {
  if (!aud || aud.unread) {
    return sectionFrame({ id: 'where', title: 'Where', body: sectionError('the geography record') });
  }
  const plats = (aud.geo || []).filter((p) => (p.countries.rows.length || p.cities.rows.length)
    || (p.timeline && p.timeline.stops && p.timeline.stops.length));
  const hasZip = !!(aud.readings && aud.readings.zip && aud.readings.zip.length);
  const hasSongs = !!(aud.readings && aud.readings.songs && aud.readings.songs.length);
  if (!plats.length && !hasZip && !hasSongs) {
    return sectionFrame({ id: 'where', title: 'Where', body: emptyCard('No geography rows captured yet.') + noPlaces(aud) });
  }
  const cur = plats.find((p) => p.platformKey === view.geoPlat)
    || plats.find((p) => p.platformKey === 'spotify') || plats[0] || null;
  const mode = view.mode === 'song' && hasSongs ? 'song' : 'places';
  const svcMenu = cur ? popupMenu({
    label: 'Service',
    value: cur.platformKey,
    items: plats.map((p) => ({ value: p.platformKey, label: unitLabel(p), short: unitLabel(p) })),
    action: 'a-geo',
    id: 'where-service',
  }) : '';
  const seg = hasSongs
    ? `<div class="aud-seg" role="group" aria-label="View">`
      + `<button type="button" class="aud-seg__b${mode === 'places' ? ' is-on' : ''}" data-action="aud:where-view" data-v="places" aria-pressed="${mode === 'places'}">Countries &amp; cities</button>`
      + `<button type="button" class="aud-seg__b${mode === 'song' ? ' is-on' : ''}" data-action="aud:where-view" data-v="song" aria-pressed="${mode === 'song'}">By song</button></div>`
    : '';
  let body = '';
  let cmpMenu = '';
  if (mode === 'song') {
    body = songView(aud, view.song, o);
  } else if (cur) {
    const stops = stopsOf(cur);
    let idx = stops.length ? stops.length - 1 : -1;
    if (view.stopKey && cur.timeline && view.stopKey === cur.timeline.key && view.stopAt) {
      const i = stops.findIndex((s) => s.capturedAt === view.stopAt);
      if (i >= 0) idx = i;
    }
    // Compare to: a chosen capture, else the first capture in the Window.
    let cmpIdx = -1;
    if (stops.length > 1) {
      if (view.cmpAt === 'none') cmpIdx = -1;
      else if (view.cmpAt) cmpIdx = stops.findIndex((s) => s.capturedAt === view.cmpAt);
      else {
        const from = view.rangeFrom || null;
        cmpIdx = stops.findIndex((s) => !from || String(s.capturedAt).slice(0, 10) >= from);
      }
      if (cmpIdx === idx) cmpIdx = -1;
      cmpMenu = popupMenu({
        label: 'Compare to',
        value: cmpIdx >= 0 ? stops[cmpIdx].capturedAt : 'none',
        items: [{ value: 'none', label: 'No comparison' }].concat(stops.slice().reverse()
          .map((s) => ({ value: s.capturedAt, label: fmtDay(s.capturedAt, o), sub: 'capture' }))),
        action: 'aud:where-compare',
        id: 'where-compare',
      });
    }
    const tl = timelineOpts(cur, o);
    const map = worldMapHTML(geoPointsFromRows({
      top_countries: cur.countries.rows.map((r) => ({ name: r.name, code: r.code, value: r.value })),
      top_cities: cur.cities.rows.map((r) => ({ name: r.name, code: r.code, region: r.region, value: r.value })),
    }, { unitWord: geoUnitWord(cur.platformKey), countryPeriod: cur.countries.period, cityPeriod: cur.cities.period }), {
      id: MAP_ID, color: 'var(--chart-1)', cluster: 4, note: '', timeline: tl,
    });
    body = `<div class="aud-where" data-geo-instrument="${GEO_INST}" data-aud-where="${e(cur.platformKey)}"`
      + ` data-aud-cmp="${e(cmpIdx >= 0 ? stops[cmpIdx].capturedAt : '')}">`
      + `<div class="aud-where__map"><header class="aud-card__hd"><h3 class="aud-card__t">Map</h3></header>${map || quietLine('No place in this capture could be put on the map.')}</div>`
      + whereLists(cur, idx, cmpIdx, o)
      + '</div>';
  }
  const shared = mode === 'song' ? ['per song'] : [];
  return sectionFrame({
    id: 'where',
    title: 'Where',
    shared,
    right: [mode === 'places' ? svcMenu : '', seg, mode === 'places' ? cmpMenu : ''].filter(Boolean).join(''),
    body: body + zipCard(aud, o) + noPlaces(aud),
    // release-18 insights: the newest capture of the service on the map.
    updated: mode === 'places' && cur ? (stopsOf(cur).map((s) => s && s.capturedAt).filter(Boolean).sort().pop() || null) : null,
  });
}
