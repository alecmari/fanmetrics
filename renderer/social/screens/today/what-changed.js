// screens/today/what-changed.js — the lead "What changed" strip
// (optimize-16, 2026-09-24).
//
// WHY. Today opened on a grid of equal-weight cards, so the one question an
// owner opens it to answer — "what moved?" — had no answer at the top. This
// strip leads the board with the largest MEASURED movement in each of up to
// three families, each stated with its figure, its window and (where a series
// exists) a small sparkline:
//
//   streams    the COMBINED streams gained across services (numbers-17 U5,
//              owner ruling 2026-10-12): each service's gain over its own
//              dates, added by the read model, from the weekly brief's
//              `streams_total` ledger row — with the per-service breakdown
//              and the combined lifetime beside it. Only when the brief is
//              not readable does it fall back to the one release that moved
//              most (its `combinedGain.gain`, else `weekAbs`), named as such.
//              Spotify's own 7-day figure is never used here.
//   followers  the account whose FOLLOWER count (the named follower series —
//              never a listener gauge) moved most between two captures from
//              the SAME source inside the last 30 days (the shared
//              audience-change primitive — a source switch is not growth).
//   risers     the sustained rise the detector pass measured furthest above
//              its own baseline (findings-adapter `riserRows`, the Risers card's
//              own read).
//
// ONE PER FAMILY, NEVER A CROSS-FAMILY RANK. Streams, followers and a weekly
// rate are different units; ranking a +1,200-stream week against a +40-follower
// month would be a comparison the numbers do not support. So each family
// offers its own largest movement and the strip lists them side by side.
//
// ABSENT IS NOT ZERO. A family with nothing measurable (no second capture, no
// like-for-like pair, no riser) is simply not listed; a family whose largest
// movement is exactly zero is not a "change" and is not listed either. When no
// family has anything, the strip says so in one line. Nothing is invented and
// nothing from another artist is shown.
//
// DATA. Every read goes through an EXISTING adapter (the renderer law keeps IPC
// in adapters/**). The catalogue lane and the findings read are single-flight
// and shared with the cards; the follower read is one `data.history` call.
// The strip lives OUTSIDE `#sa-board` in its own permanent slot (like the
// Start-here strip) so its async landing is a bounded leaf patch, never a
// board or route render.
//
// Everything interpolated is escaped. No inline handlers, no wall clock.

import { escapeHtml } from '../../lib.js';
import { exact, signed, dspRaw } from '../../adapters/_shared/format.js';
import { loadTrendsVM } from '../../adapters/trends-adapter.js';
import { loadFindingsVM, riserRows } from '../../adapters/findings-adapter.js';
import { loadCatalog } from './widgets/streaming-snapshot.js';
import { streamsModel, breakdownLine, gainTail, lifetimeSentence } from './widgets/streams.js';
import { loadWidgetBrief } from '../../adapters/today-widget-brief.js';
import { fmtSigned, APPROX, THIN } from '../../lib/passport-format.js';
import { platformAudienceChange, formatAudienceChange } from '../../adapters/_shared/audience-change.js';

export const WHAT_CHANGED_SLOT_ID = 'sa-what-changed';
const FOLLOWER_WINDOW_DAYS = 30;

const STATE = { accountId: null, phase: 'idle', items: [], token: 0 };

/** Test seam. */
export function _resetWhatChangedForTest() {
  STATE.accountId = null; STATE.phase = 'idle'; STATE.items = []; STATE.token = 0;
}
export function whatChangedState() { return STATE; }

// ── the three family pickers (pure) ─────────────────────────────────────────

/** A catalogue row's gain: the read model's combined field first, then weekAbs. */
function releaseGain(r) {
  if (!r) return null;
  const cg = r.combinedGain;
  const g = cg && typeof cg === 'object' ? cg.gain : cg;
  if (g != null && Number.isFinite(Number(g))) return Number(g);
  return (r.weekAbs != null && Number.isFinite(Number(r.weekAbs))) ? Number(r.weekAbs) : null;
}

/**
 * The streams movement, or null.
 *   · with the weekly brief (`brief`): the COMBINED gain across services, its
 *     per-service breakdown and the combined lifetime. A brief with no gain
 *     (no service has an earlier reading) or a zero gain lists nothing.
 *   · without it: the single release that moved most, stated as that release
 *     (never presented as the whole catalogue).
 */
export function pickStreams(vm, brief) {
  const m = brief ? streamsModel(brief) : null;
  if (m) {
    if (!m.hasGain || m.gain === 0) return null;
    const apx = m.rounded ? APPROX + THIN : '';
    const life = lifetimeSentence(m);
    return {
      kind: 'streams',
      what: 'All services',
      change: m.gain,
      fig: apx + fmtSigned(m.gain),
      unit: 'streams',
      window: [m.datesText, gainTail(m)].filter(Boolean).join(' \u00b7 '),
      note: [breakdownLine(m), life].filter(Boolean).join(' \u00b7 '),
      spark: [],
      route: 'music',
    };
  }
  const list = (vm && Array.isArray(vm.releases)) ? vm.releases : [];
  let best = null;
  for (const r of list) {
    const v = releaseGain(r);
    if (v == null || v === 0) continue;
    if (!best || Math.abs(v) > Math.abs(best.change)) {
      const cg = r.combinedGain && typeof r.combinedGain === 'object' ? r.combinedGain : null;
      const rng = cg && cg.spanRange ? cg.spanRange : null;
      best = {
        kind: 'streams',
        what: String(r.title || 'Untitled release'),
        change: v,
        unit: 'streams',
        window: rng
          ? 'over ' + (rng.min === rng.max ? rng.min + ' days' : rng.min + '\u2013' + rng.max + ' days')
          : (r.weekAnchorDate ? 'since ' + dspRaw(String(r.weekAnchorDate)) : 'over the latest week'),
        spark: Array.isArray(r.spark) ? r.spark.map(Number).filter((x) => Number.isFinite(x)) : [],
        route: 'music',
      };
    }
  }
  return best;
}

/**
 * The account with the largest like-for-like FOLLOWER change, or null.
 *
 * optimize-16 w0-3 repair (2026-09-25): the change is read from each
 * platform's NAMED follower series through the one audience-change primitive
 * (`platformAudienceChange`), never by differencing the untyped primary
 * `points`. On a streaming base that primary series is the monthly-listener
 * gauge: Delia Marsh's Spotify 12,504 → 12,814 is "+310 monthly listeners",
 * and it was shipping here as "+310 followers". Her Spotify FOLLOWERS moved
 * 4,699 → 4,716 (+17) — that is what this family states. YouTube / YouTube
 * Music subscribers and every listener gauge are other measures and are not
 * candidates for the "Followers" item (a listener family is Wave 2's call).
 */
export function pickFollowers(vm) {
  const list = (vm && Array.isArray(vm.platforms)) ? vm.platforms : [];
  let best = null;
  for (const p of list) {
    if (!p) continue;
    const ch = platformAudienceChange(p, { measure: 'followers' });
    if (ch.measure !== 'followers' || !ch.ok) continue;
    const v = Number(ch.change);
    if (!Number.isFinite(v) || v === 0) continue;
    if (!best || Math.abs(v) > Math.abs(best.change)) {
      const f = formatAudienceChange(ch);
      // A flagged step says how much of the change one week carried, dated by
      // the capture it ended on (the full "between … and …" rides in `step`).
      const stepNote = ch.step
        ? signed(ch.step.change) + ' of it in the week to ' + dspRaw(String(ch.step.toDate))
        : '';
      best = {
        kind: 'followers',
        measure: ch.measure,
        what: String(p.label || p.platformKey || 'An account'),
        change: v,
        fig: f.value,
        approx: f.approx,
        unit: f.noun,
        window: f.window,
        spark: ch.points.map((x) => Number(x.value)).filter((x) => Number.isFinite(x)),
        step: f.step,
        note: [f.note, stepNote].filter(Boolean).join(' · '),
        route: 'explore',
      };
    }
  }
  return best;
}

/** The riser furthest above its own baseline, or null. */
export function pickRiser(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let best = null;
  for (const r of list) {
    if (!r || !Number.isFinite(r.now) || !Number.isFinite(r.base)) continue;
    const lift = r.now - r.base;
    if (!(lift > 0)) continue;
    if (!best || lift > best.lift) {
      best = {
        kind: 'riser',
        what: String(r.t) + (r.platform ? ' · ' + r.platform : ''),
        change: r.now,
        lift,
        unit: '/wk',
        window: r.window
          ? (r.window.start === r.window.end ? 'on ' + dspRaw(r.window.start)
            : dspRaw(r.window.start) + ' → ' + dspRaw(r.window.end))
          : 'window not recorded',
        baseline: r.base,
        spark: [],
        route: 'explore',
      };
    }
  }
  return best;
}

// ── the load ────────────────────────────────────────────────────────────────

/**
 * beginWhatChanged(accountId, onLanded) — kicks the three reads off and calls
 * `onLanded()` once they have all settled. A reading for a previous artist is
 * dropped on the floor (token check), never painted under the new name. The
 * last answer for the SAME artist stays on screen while it re-reads.
 */
export function beginWhatChanged(accountId, onLanded) {
  const id = accountId ? String(accountId) : null;
  STATE.token += 1;
  const token = STATE.token;
  if (STATE.accountId !== id) { STATE.items = []; STATE.phase = 'idle'; }
  STATE.accountId = id;
  if (!id) { STATE.phase = 'ready'; STATE.items = []; return Promise.resolve(); }
  if (STATE.phase !== 'ready') STATE.phase = 'loading';
  const safe = (p) => Promise.resolve().then(() => p()).catch(() => null);
  return Promise.all([
    safe(() => loadCatalog(id)),
    safe(() => loadTrendsVM(id, { rangeDays: FOLLOWER_WINDOW_DAYS })),
    safe(() => loadFindingsVM(id)),
    safe(() => loadWidgetBrief(id)),
  ]).then(([catalog, trends, findings, brief]) => {
    if (token !== STATE.token || STATE.accountId !== id) return;
    const items = [
      pickStreams(catalog, brief),
      pickFollowers(trends),
      pickRiser(riserRows(findings)),
    ].filter(Boolean);
    STATE.items = items;
    STATE.phase = (catalog || trends || brief || (findings && findings.read)) ? 'ready' : 'error';
    if (typeof onLanded === 'function') onLanded();
  });
}

// ── the markup ──────────────────────────────────────────────────────────────

/** A tiny inline sparkline over a plain value series; '' below two points. */
export function sparkSVG(values) {
  const v = (Array.isArray(values) ? values : []).filter((x) => Number.isFinite(x));
  if (v.length < 2) return '';
  const w = 64;
  const h = 18;
  const lo = Math.min.apply(null, v);
  const hi = Math.max.apply(null, v);
  const span = (hi - lo) || 1;
  const pts = v.map((y, i) => {
    const px = (i / (v.length - 1)) * (w - 2) + 1;
    const py = (h - 2) - ((y - lo) / span) * (h - 4) - 1;
    return px.toFixed(1) + ',' + py.toFixed(1);
  }).join(' ');
  // optimize-16 · U14: the eye lands on the latest value — an endpoint dot.
  const end = pts.slice(pts.lastIndexOf(' ') + 1).split(',');
  return '<svg class="wchg-spark" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h
    + '" aria-hidden="true" focusable="false"><polyline points="' + pts + '"/>'
    + '<circle class="wchg-end" cx="' + end[0] + '" cy="' + end[1] + '" r="2"/></svg>';
}

function itemHTML(it) {
  const tone = it.change > 0 ? 'up' : it.change < 0 ? 'dn' : 'flat';
  const fig = it.kind === 'riser'
    ? exact(Math.round(it.change)) + '/wk'
    : (it.fig ? it.fig : signed(it.change)) + ' ' + it.unit;
  const sub = it.kind === 'riser'
    ? 'vs ' + exact(Math.round(it.baseline)) + '/wk baseline · ' + it.window
    : it.window + (it.note ? ' · ' + it.note : '');
  const label = it.kind === 'streams' ? 'Streams' : it.kind === 'followers' ? 'Followers' : 'Rising';
  return '<li class="wchg-item" data-kind="' + escapeHtml(it.kind) + '">'
    + '<button type="button" class="wchg-btn" data-action="route" data-route="' + escapeHtml(it.route) + '"'
    + ' aria-label="' + escapeHtml(label + ': ' + it.what + ', ' + fig + ', ' + sub) + '">'
    + '<span class="wchg-k">' + escapeHtml(label) + '</span>'
    + '<span class="wchg-fig ' + tone + '">' + escapeHtml(fig) + '</span>'
    + '<span class="wchg-what">' + escapeHtml(it.what) + '</span>'
    + '<span class="wchg-sub">' + escapeHtml(sub) + '</span>'
    + sparkSVG(it.spark)
    + '</button></li>';
}

/** whatChangedHTML(editing) — the strip, or '' in edit mode. */
export function whatChangedHTML(editing, state = STATE) {
  if (editing) return '';
  const head = '<span class="wchg-label">What changed</span>';
  let body;
  if (state.items && state.items.length) {
    body = '<ul class="wchg-list">' + state.items.map(itemHTML).join('') + '</ul>';
  } else if (state.phase === 'loading' || state.phase === 'idle') {
    body = '<span class="wchg-none">Reading the latest captures…</span>';
  } else if (state.phase === 'error') {
    body = '<span class="wchg-none">Movement could not be read on this board.</span>';
  } else {
    body = '<span class="wchg-none">No measured movement in the latest captures.</span>';
  }
  return '<section class="wchg" aria-label="What changed">' + head + body + '</section>';
}

/** The permanent, addressable slot (patched in place when the reads land). */
export function whatChangedSlotHTML(editing) {
  return '<div id="' + WHAT_CHANGED_SLOT_ID + '">' + whatChangedHTML(editing) + '</div>';
}
