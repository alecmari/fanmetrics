// screens/explore/audience/who.js — §5.5 item 4, "Who"
// (optimize-16 w2a1, unit u26, 2026-09-25).
//
// One service's own estimate of its listeners, over its stored capture
// windows (the service with the most captures — Spotify for both artists):
//   · a lead sentence built from the largest age group's share, now and at
//     the start of the Window;
//   · age-share lines for the three largest brackets and the listener
//     movement lines (Spotify's own groups, counts of people), both drawn by
//     the chart kernel on real capture dates, with the gaps named;
//   · gender as ONE full-width stacked bar with direct labels, each part's
//     range across the captures in its key;
//   · the overlap note (a 28-day window read every week overlaps its
//     neighbour) naming every gap between captures;
//   · a second service whose split is older than 14 days is ONE warning row
//     with the capture door (writers) or "ask your team" (readers).
// Shares are the service's own and are never pooled across services.
import { renderChart } from '../../../components/chart-kernel.js';
import { ownerDataOnly } from '../../../state/collect-role.js';
import { fmtDay, fmtWindow, fmtPct, fmtCount } from '../../../lib/passport-format.js';
import { escapeHtml } from '../../../lib.js';
import {
  sectionFrame, sectionError, quietLine, joinAnd, pName, WARN_SVG, infoDisclosure,
} from './common.js';

const e = escapeHtml;
const pfoot = (html) => (html ? `<div class="aud-pfoot">${html}</div>` : '');

/** An empty state lives inside its own card (anatomy §7), never bare on the page. */
function quietCard(text) {
  return `<div class="aud-card aud-empty">${quietLine(text)}</div>`;
}

const GENDER_WORDS = Object.freeze({
  female: 'Female', male: 'Male', nonBinary: 'Non-binary', unspecified: 'Not specified',
});
const GENDER_TONE = Object.freeze({ female: 1, male: 2, nonBinary: 3, unspecified: 0 });

function ageLabel(raw) {
  return String(raw || '').replace(/-/g, '–');
}

function pctText(v) {
  return fmtPct(v);
}

function leadHtml(w, o) {
  const top = w.ageLatest[0];
  if (!top) return '';
  const first = w.ageFirst[0];
  const then = first && first.date !== w.to ? ` (${pctText(first.pct)} on ${fmtDay(first.date, o)})` : '';
  const svc = pName(w.platformKey);
  const days = w.windowDays ? `the ${w.windowDays} days to ${fmtDay(w.to, o)}` : `the capture of ${fmtDay(w.to, o)}`;
  const rest = w.ageLatest.slice(1).map((a, i) => {
    const f = w.ageFirst[i + 1];
    return `${ageLabel(a.label)} ${pctText(a.pct)}${f && f.date !== w.to ? ` (${pctText(f.pct)})` : ''}`;
  });
  return `<p class="aud-lead">${e(`${ageLabel(top.label)} is the largest age group: ${pctText(top.pct)} of ${svc} listeners in ${days}${then}.`)}`
    + (rest.length ? ` ${e(`Next: ${joinAnd(rest)}.`)}` : '') + '</p>';
}

/**
 * Round 4 (2026-09-27, owner-approved mock): the figure-first hero card — the
 * largest age group as a big figure, the service named, the Window-start share
 * as "was …", the full lead sentence one ⓘ away — with the gender bar inside
 * the same card. The shares are the service's own; nothing is pooled.
 */
function heroCard(w, o, foot = '') {
  const top = w.ageLatest[0];
  const gender = genderBar(w, o, { inCard: true });
  if (!top && !gender) return foot ? `<div class="aud-hero aud-card">${pfoot(foot)}</div>` : '';
  const first = w.ageFirst[0];
  const was = first && first.date !== w.to
    ? `was ${pctText(first.pct)} on ${fmtDay(first.date, o)} · ${w.captures} capture${w.captures === 1 ? '' : 's'}` : `${w.captures} capture${w.captures === 1 ? '' : 's'}`;
  const lead = leadHtml(w, o);
  const fig = top
    ? '<div class="aud-hero__fig">'
      + `<div class="aud-hero__k">Largest age group · <span class="aud-nw">${e(pName(w.platformKey))}${lead ? infoDisclosure('The age groups in words', lead) : ''}</span></div>`
      + `<p class="aud-hero__v n">${e(ageLabel(top.label))} · ${e(pctText(top.pct))}</p>`
      + `<p class="aud-hero__s n">${e(was)}</p></div>`
    : '';
  return `<div class="aud-hero aud-card">${fig}${gender}${pfoot(foot)}</div>`;
}

function genderBar(w, o, { inCard = false } = {}) {
  const rows = w.gender.filter((g) => g.pct != null);
  if (!rows.length) return '';
  const sum = rows.reduce((n, g) => n + g.pct, 0);
  const scale = sum > 0 ? sum : 100;
  const segs = rows.map((g) => {
    const width = (g.pct / scale) * 100;
    const word = GENDER_WORDS[g.label] || g.label;
    return `<span class="aud-gbar__s" data-tone="${GENDER_TONE[g.label] != null ? GENDER_TONE[g.label] : 4}" style="--w:${String(Math.round(width * 100) / 10000)}" title="${e(word)}"></span>`;
  }).join('');
  const key = rows.map((g) => {
    const word = GENDER_WORDS[g.label] || g.label;
    const range = g.lo != null && g.hi != null && g.lo !== g.hi ? ` · ${pctText(g.lo)}–${pctText(g.hi)} across the window` : '';
    return `<li class="aud-gkey__i"><span class="aud-gkey__sw" data-tone="${GENDER_TONE[g.label] != null ? GENDER_TONE[g.label] : 4}" aria-hidden="true"></span>`
      + `<span>${e(word)}</span> <span class="n aud-gkey__v">${e(pctText(g.pct))}</span><span class="aud-gkey__r n">${e(range)}</span></li>`;
  }).join('');
  const cap = [`as of the ${fmtDay(w.to, o)} capture`, w.windowDays ? `last ${w.windowDays} days` : null].filter(Boolean).join(' · ');
  return `<div class="aud-gender${inCard ? ' aud-gender--in' : ''}">`
    + `<h3 class="aud-sub">Gender<span class="aud-sub__s">${e(cap)}</span></h3>`
    + `<div class="aud-gbar" role="img" aria-label="${e(rows.map((g) => `${GENDER_WORDS[g.label] || g.label} ${pctText(g.pct)}`).join(', '))}">${segs}</div>`
    + `<ul class="aud-gkey">${key}</ul></div>`;
}

function overlapNote(w, o) {
  const parts = [];
  if (w.windowDays === 28) {
    parts.push('Each capture covers the 28 days before it, so captures a week apart share 21 of their 28 days: read these as a drifting mix, not weekly additions.');
  } else if (w.windowDays) {
    parts.push(`Each capture covers the ${w.windowDays} days before it; neighbouring captures overlap.`);
  }
  if (w.gaps.length) {
    parts.push(`No capture ${joinAnd(w.gaps.map((g) => fmtWindow(g.from, g.to, o)))}.`);
  }
  return parts.length ? e(parts.join(' ')) : '';
}

function staleRows(w, o, ctx) {
  return w.stale.map((s) => {
    const name = pName(s.platformKey);
    const door = ownerDataOnly(ctx, `<button type="button" class="pp-link aud-warn__do" data-action="connections-open-capture" data-platform="${e(s.platformKey)}">${e(`Capture ${name}…`)}</button>`)
      || `<span class="aud-warn__ask">${e('Ask your team to capture it.')}</span>`;
    return `<p class="aud-warn aud-warn--in" role="note">${WARN_SVG}<span class="aud-warn__t">${e(`${name} age and gender last captured ${fmtDay(s.lastCaptured, o)}.`)}</span>`
      + ` <span class="aud-warn__s">${e(`${s.capturesSince} ${pName(w.platformKey)} capture${s.capturesSince === 1 ? '' : 's'} since, so ${name} is left out here.`)}</span> ${door}</p>`;
  }).join('');
}

function segmentsLine(w, o) {
  return (w.segments || []).map((s) => {
    const days = /(\d+)/.exec(String(s.period || ''));
    const win = days ? `last ${days[1]} days to ${fmtDay(s.capturedAt, o)}` : `as of ${fmtDay(s.capturedAt, o)}`;
    const items = s.rows.map((r) => `<span class="aud-kv__i"><span class="aud-kv__k">${e(r.label)}</span> <span class="aud-kv__v n">${e(r.listeners == null ? '—' : fmtCount(r.listeners))}</span></span>`).join('');
    return '<div class="aud-card aud-groups">'
      + `<header class="aud-card__hd"><h3 class="aud-card__t">${e(`${pName(s.platformKey)} listener groups`)}</h3><span class="aud-card__s">${e(win)}</span>${infoDisclosure('About these groups', '<p class="aud-rule">The service’s own groups; not pooled.</p>')}</header>`
      + `<p class="aud-kv">${items}</p></div>`;
  }).join('');
}

/**
 * The listener-movement KEY (§5.5 item 4; fix round 2026-09-25): each group
 * with its definition. Only "New listeners" has a definition this app can
 * state (a first listen inside the window, per the spec's key); the other
 * groups are named exactly as the service names them and the key says their
 * definitions are the service's and are not stored with the capture — a
 * definition is never invented here.
 */
const MOVE_DEFS = Object.freeze([
  [/^new listeners$/i, (days) => `listened for the first time in the ${days ? `${days}-day ` : ''}window`],
]);
function movementKey(move, w, windowWords) {
  const svc = pName(w.platformKey);
  const known = [];
  const own = [];
  for (const s of move) {
    const name = s.spotifyLabel || s.label;
    const def = MOVE_DEFS.find(([re]) => re.test(name));
    if (def) known.push(`${name} = ${def[1](w.windowDays)}`);
    else own.push(name);
  }
  const parts = known.slice();
  if (own.length) parts.push(`${joinAnd(own)} = ${svc}’s own ${own.length === 1 ? 'group' : 'groups'}, named as ${svc} names ${own.length === 1 ? 'it' : 'them'} (${svc}’s definitions; the capture does not store them)`);
  const tail = `Counts of people, ${windowWords}; never shares.`;
  return `<p class="aud-key"><span class="aud-key__h">Key</span> ${e(`${parts.join('. ')}. ${tail}`)}</p>`;
}

function charts(w, o, now, foot = '') {
  const range = { from: w.from, to: w.to };
  const age = w.ageSeries.filter((s) => s.points.length);
  const move = w.moveSeries.filter((s) => s.points.length);
  const ageChart = age.length
    ? renderChart(age.map((s) => ({ ...s, label: ageLabel(s.label) })), { width: 520, height: 150, window: range, table: true, footer: false, now })
    : '';
  const moveChart = move.length
    ? renderChart(move, { width: 520, height: 150, window: range, table: true, footer: false, now })
    : '';
  if (!ageChart && !moveChart) return '';
  const days = w.windowDays ? `last ${w.windowDays} days at each capture` : 'at each capture';
  return '<div class="aud-who-charts">'
    + (ageChart ? `<div class="aud-who-chart"><h3 class="aud-sub">Age<span class="aud-sub__s">${e(`share of listeners, ${days}`)}</span></h3>${ageChart}${pfoot(foot)}</div>` : '')
    + (moveChart ? `<div class="aud-who-chart"><h3 class="aud-sub">Listener movement<span class="aud-sub__s">${e(`people, ${days}`)}</span></h3>${moveChart}`
      + movementKey(move, w, days) + (ageChart ? '' : pfoot(foot)) + '</div>' : '')
    + '</div>';
}

/** The overlap note is the Age card's foot; with no chart it joins the hero card's foot. */
function whoBody(w, o, now, ctx) {
  const note = overlapNote(w, o);
  const ch = charts(w, o, now, note);
  const foot = staleRows(w, o, ctx) + (!ch && note ? `<p class="aud-foot-t">${note}</p>` : '');
  return heroCard(w, o, foot) + ch + segmentsLine(w, o);
}

export function renderWho(page, { now = null, o = {}, ctx = null } = {}) {
  const w = page.who;
  if (!w || w.state === 'unread') {
    return sectionFrame({ id: 'who', title: 'Who', body: sectionError('the demographics record') });
  }
  if (w.state === 'empty') {
    return sectionFrame({ id: 'who', title: 'Who', body: quietCard('No service has reported an age or gender split yet.') + segmentsLine(w, o) });
  }
  return sectionFrame({
    id: 'who',
    title: 'Who',
    shared: [pName(w.platformKey), `${w.captures} capture${w.captures === 1 ? '' : 's'}, ${fmtWindow(w.from, w.to, o)}`],
    updated: w.to || null,
    now,
    body: whoBody(w, o, now, ctx),
  });
}
