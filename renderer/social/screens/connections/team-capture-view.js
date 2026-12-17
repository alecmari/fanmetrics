// screens/connections/team-capture-view.js — PLAN-TEAM-SYNC U8 (§5.5): the
// calm "who is running what" surface.
//
// Two renders, ONE row anatomy (owner 2026-10-01: state in words, one row
// anatomy, labeled counts, no icon walls, no status dots):
//
//   service name │ the state in words            │ Start
//                │ the last run, in words         │ why not, under the button
//
//   renderTeamCapturePage(vm, ctx) — the whole Connections route for a
//     streaming capturer (captureScope 'streaming' or a confirmed-less 'none'
//     on a writer-role Mac): the streaming lane and the team's updates, and
//     nothing else. No sweep, no social lane, no schedule, no API keys.
//   renderTeamCaptureStrip(vm) — the same rows, without Start, as one plate on
//     the owner's full Connections screen (the owner has the platform tiles).
//
// The VM comes from adapters/team-capture-adapter.js buildTeamCaptureVM (pure,
// unescaped); every string is escaped HERE. Re-renders every 30 s while
// watched: nothing animates in on a re-render (no column flicker), and the only
// motion is the button's own press feedback.

import { escapeHtml as e } from '../../lib.js';
import { platformLogo } from '../../components/figure-kit.js';

function _figs(counts) {
  const c = counts || { running: 0, free: 0 };
  const fig = (n, label) => `<span class="tcap-fig"><b class="tcap-fig__n">${e(String(n))}</b><span class="tcap-fig__l">${e(label)}</span></span>`;
  return `<div class="tcap-figs" aria-label="${e(`${c.running} running, ${c.free} free`)}">`
    + fig(c.running, 'running') + fig(c.free, 'free') + '</div>';
}

function _row(r, { withStart }) {
  let act = '';
  if (withStart) {
    const btn = r.canStart
      ? `<button type="button" class="btn primary tcap-start" data-action="team-capture-start" data-service="${e(r.service)}" aria-label="${e(r.startLabel)}">Start</button>`
      : `<button type="button" class="btn tcap-start" disabled aria-disabled="true" aria-describedby="tcap-why-${e(r.service)}">Start</button>`;
    act = '<div class="tcap-row__act">' + btn
      + (r.reason ? `<p class="tcap-row__why" id="tcap-why-${e(r.service)}">${e(r.reason)}</p>` : '')
      + '</div>';
  }
  return `<li class="tcap-row" data-state="${e(r.state)}" data-service="${e(r.service)}">`
    + `<div class="tcap-row__svc">${platformLogo(r.service, 16)}<span class="tcap-row__name">${e(r.label)}</span></div>`
    + '<div class="tcap-row__txt">'
    + `<p class="tcap-row__line">${e(r.line)}</p>`
    + (r.sub ? `<p class="tcap-row__sub">${e(r.sub)}</p>` : '')
    + '</div>'
    + act
    + '</li>';
}

function _skeleton() {
  return '<ul class="tcap-rows" aria-hidden="true">'
    + Array.from({ length: 4 }, () => '<li class="tcap-row tcap-row--sk"><span class="cx-sk" style="--w:22%"></span><span class="cx-sk" style="--w:60%"></span></li>').join('')
    + '</ul>';
}

function _plate(vm, { withStart, id }) {
  const head = '<header class="cx-ph">'
    + `<div class="cx-ph__txt"><h2 class="cx-ph__t" id="${e(id)}">Who’s running what</h2>`
    + '<p class="cx-ph__sub">One person at a time per service, for any artist.</p></div>'
    + (vm ? `<div class="cx-ph__r">${_figs(vm.counts)}</div>` : '')
    + '</header>';
  // U7's last word on a capture (nothing saved / why it ended), escaped.
  const notice = vm && vm.notice && vm.notice.text
    ? `<p class="tcap-notice" role="status" data-tone="${e(vm.notice.tone === 'warn' ? 'warn' : 'info')}">${e(vm.notice.text)}</p>`
    : '';
  // Release 18 sync-wire: before the team switches to shared streaming
  // history no capture can start here; one calm line says who unblocks it.
  const waiting = vm && vm.waiting && vm.waiting.text
    ? `<p class="tcap-notice" role="status" data-tone="info" data-wait="cutover">${e(vm.waiting.text)}</p>`
    : '';
  const body = vm ? `${waiting}${notice}<ul class="tcap-rows">${vm.rows.map((r) => _row(r, { withStart })).join('')}</ul>` : _skeleton();
  return `<section class="cx-plate tcap-plate" aria-labelledby="${e(id)}"${vm ? '' : ' aria-busy="true"'}>${head}${body}</section>`;
}

function _syncPlate(vm) {
  const s = vm && vm.sync ? vm.sync : { available: false, rows: [] };
  const head = '<header class="cx-ph"><div class="cx-ph__txt"><h2 class="cx-ph__t" id="tcap-s-h">Team updates</h2>'
    + '<p class="cx-ph__sub">Streaming numbers this Mac received from teammates.</p></div></header>';
  let body;
  if (!s.available) body = '<p class="tcap-empty">Updates from teammates will appear here once this Mac receives them.</p>';
  else if (!s.rows.length) body = '<p class="tcap-empty">Nothing received yet.</p>';
  else {
    body = '<ul class="tcap-rows">' + s.rows.map((r) => `<li class="tcap-row tcap-row--sync" data-state="${e(r.state)}">`
      + `<div class="tcap-row__svc"><span class="tcap-row__name">${e(r.title)}</span></div>`
      + `<div class="tcap-row__txt"><p class="tcap-row__line">${e(r.line)}</p></div></li>`).join('') + '</ul>';
  }
  return `<section class="cx-plate tcap-plate" aria-labelledby="tcap-s-h">${head}${body}</section>`;
}

// PLAN-TEAM-SYNC §5.3b: the owner's reorganisation on this Mac, as ONE plain
// row in words ("Sharing Alec’s reorganisation of Elias…", "Couldn’t confirm —
// checking when back online", "Shared", "Not shared — nothing changed"). No
// buttons: it settles on its own. '' when there is nothing to say.
function _reorganisePlate(vm) {
  const s = vm && vm.reorganise ? vm.reorganise : null;
  if (!s) return '';
  const id = 'tcap-x-h';
  const head = `<header class="cx-ph"><div class="cx-ph__txt"><h2 class="cx-ph__t" id="${id}">Reorganising artists</h2></div></header>`;
  const live = s.state === 'sharing' || s.state === 'unknown' ? ' role="status" aria-live="polite"' : '';
  return `<section class="cx-plate tcap-plate tcap-struct" aria-labelledby="${id}">${head}<ul class="tcap-rows">`
    + `<li class="tcap-row tcap-row--struct" data-state="${e(s.state)}"${live}>`
    + `<div class="tcap-row__svc"><span class="tcap-row__name">${e(s.title)}</span></div>`
    + `<div class="tcap-row__txt"><p class="tcap-row__line">${e(s.line)}</p>`
    + (s.sub ? `<p class="tcap-row__sub">${e(s.sub)}</p>` : '')
    + '</div></li></ul></section>';
}

/** The Connections route for a streaming capturer. `vm` null while loading. */
export function renderTeamCapturePage(vm, ctx = {}) {
  const who = ctx && ctx.artistName ? String(ctx.artistName) : null;
  const lede = who
    ? `Capture streaming numbers for ${who}. What you capture is shared with the team.`
    : 'Capture streaming numbers for your artists. What you capture is shared with the team.';
  return '<div class="cx16 tcap" data-scroll-edge="hard" data-cx-state="' + (vm ? 'ready' : 'loading') + '">'
    + '<header class="cx-head"><div class="cx-head__main"><h1 class="cx-title">Streaming captures</h1>'
    + `<p class="tcap-lede">${e(lede)}</p></div></header>`
    + _plate(vm, { withStart: true, id: 'tcap-h' })
    + _reorganisePlate(vm)
    + _syncPlate(vm)
    + '</div>';
}

/** The owner's read-only plate on the full Connections screen ('' when off). */
export function renderTeamCaptureStrip(vm) {
  if (!vm || !vm.enabled) return '';
  return _plate(vm, { withStart: false, id: 'tcap-o-h' }) + _reorganisePlate(vm);
}
