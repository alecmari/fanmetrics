// components/run-rail.js — U-62 · the 30-day run rail, as a SHARED primitive.
//
// Survey a5dec7876cae1a80e.md §3(d): *"the rail is a reusable primitive (a
// 30-day event-dot axis) — worth extracting."* This is that extraction. It
// knows about runs, a window, and a second capture lane. It knows nothing about
// Connections, cards, lanes, dispositions or platforms — the Connections
// binding is `screens/connections/rail.js`, and every number it draws is
// computed in `adapters/connections-runs-adapter.js`.
//
// Contract: CONNECTIONS-REFINED.html `rail(c, i, ground)` :1035 (axis, week
// gridlines :1041, run dots, the earlier badge, the capture tick, the end
// labels) and `railFoot(c)` :1065.
//
// THE SIX DRAWN ELEMENTS (the density floor, and none of them is optional):
//   1. `.axis`      — the 30-day line itself
//   2. `.wk` ×3     — week gridlines at 7d / 14d / 21d
//   3. `.rdot`      — one dot per run INSIDE the window, positioned by its own
//                     timestamp. THREE DISTINCT TREATMENTS: success is filled
//                     accent, failed is filled red, cancelled is HOLLOW with a
//                     faint border — explicitly neither of the other two.
//   4. `.early`     — "◀ N earlier" for runs older than the window. A run that
//                     falls outside is COUNTED, never dropped; past the
//                     hundred-row horizon the badge renders in its
//                     count-unknown form (§4 D-05).
//   5. `.cap`       — the capture tick. A DIFFERENT LANE from the dots, read
//                     from a capture date, not a run row; `.capearly` when it
//                     predates the window.
//   6. `.ends`      — the window's start and end labels.
//
// NAMING. The artifact's own top-level class is `.rail`, which is ALREADY TAKEN
// app-wide (`styles/20-today.css:716` declares `.rail { display: grid }`). This
// primitive therefore owns `.runrail` / `.runrail-foot` and declares every
// inner element ONLY as a descendant of one of those two — U-10's `#pop .ph/.pl`
// precedent. The inner names (`.axis`, `.wk`, `.rdot`, `.early`, `.cap`,
// `.capearly`, `.ends`, `.bad`, `.none`) are the artifact's, unchanged.
//
// NO INLINE HANDLERS, no `data-action`: the rail is a read-only instrument.
// Every fact a hover would reveal is in a `title`, exactly as the artifact has
// it, so it is reachable without a JS layer.
import { escapeHtml } from '../lib.js';
import { RUN_STATUSES } from '../adapters/connections-runs-adapter.js';

/** Percentages are printed at the artifact's own 2dp. `null` → no placement. */
function pctStr(value) {
  return Number.isFinite(value) ? value.toFixed(2) : null;
}

/**
 * The dot's status class. One of the three contract treatments, or — for a
 * status the contract does not name (a `running` row, a future value) — the
 * neutral `unknown` treatment. A fourth status is NEVER re-labelled as one of
 * the three, because a `running` dot painted green is a lie about an outcome
 * that has not happened yet.
 */
function statusClass(status) {
  return RUN_STATUSES.includes(status) ? String(status) : 'unknown';
}

/**
 * renderRunRail(vm, opts) → HTML string.
 *
 * `vm` is `buildRunRailVM()`'s output. `opts.ground` is the background colour
 * the "◀ N earlier" badge sits on so it can knock out the axis behind it (the
 * artifact's `ground` parameter); it must be a bare CSS custom-property
 * reference chosen by the CALLER from a fixed set — never user data — and is
 * validated below rather than trusted.
 */
export function renderRunRail(vm, opts = {}) {
  if (!vm || typeof vm !== 'object') return '';

  // The window could not be computed. Say so; do not draw an empty 30-day axis,
  // which would read as "thirty days, nothing happened".
  if (vm.drawn === false) {
    return (
      '<div class="runrail runrail-absent">'
      + '<span class="none">' + escapeHtml('◇ no window') + '</span>'
      + '<span class="why" title="' + escapeHtml(String(vm.absentReason || '')) + '">'
      + escapeHtml(String(vm.absentReason || '')) + '</span>'
      + '</div>'
    );
  }

  const ground = _ground(opts.ground);
  const idx = Number.isFinite(Number(vm.index)) ? Number(vm.index) : 0;

  const axis = '<span class="axis"></span>';

  const weeks = (vm.weeks || []).map((w) => {
    const left = pctStr(w && w.pct);
    return left === null ? '' : '<span class="wk" style="left:' + left + '%"></span>';
  }).join('');

  const early = vm.early
    ? '<span class="early" style="background:' + ground + '"'
      + ' title="' + escapeHtml(String(vm.early.tooltip || '')) + '">'
      + escapeHtml(String(vm.early.label || '')) + '</span>'
    : '';

  let cap = '';
  if (vm.capture && vm.capture.inWindow) {
    const left = pctStr(vm.capture.pct);
    cap = left === null ? '' : '<span class="cap" style="left:' + left + '%"'
      + ' title="' + escapeHtml(String(vm.capture.tooltip || '')) + '"></span>';
  } else if (vm.capture) {
    cap = '<span class="capearly" title="' + escapeHtml(String(vm.capture.tooltip || '')) + '">'
      + escapeHtml(String(vm.capture.label || '')) + '</span>';
  }

  const dots = (vm.dots || []).map((d) => {
    const left = pctStr(d && d.pct);
    if (left === null) return '';
    return '<span class="rdot ' + escapeHtml(statusClass(d.status)) + '"'
      + ' style="left:' + left + '%;--j:' + String(Number(d.j) || 0) + '"'
      + ' data-run-status="' + escapeHtml(String(d.status == null ? '' : d.status)) + '"'
      + ' title="' + escapeHtml(String(d.tooltip || '')) + '"></span>';
  }).join('');

  const ends = '<span class="ends">'
    + '<span>' + escapeHtml(String(vm.ends && vm.ends.start ? vm.ends.start : '')) + '</span>'
    + '<span>' + escapeHtml(String(vm.ends && vm.ends.end ? vm.ends.end : '')) + '</span>'
    + '</span>';

  return '<div class="runrail" style="--i:' + idx + '">'
    + axis + weeks + early + cap + dots + ends
    + '</div>';
}

/**
 * renderRunRailFoot(vm) → HTML string.
 *
 * One data line. The clause explaining WHY the two lanes disagree is the row's
 * `title`, not a third printed sentence (the artifact's own choice at :1065).
 */
export function renderRunRailFoot(vm) {
  if (!vm || typeof vm !== 'object') return '';

  if (vm.kind === 'none') {
    return '<div class="runrail-foot" title="' + escapeHtml(String(vm.tooltip || '')) + '">'
      + '<span class="none">' + escapeHtml(String(vm.line || '')) + '</span>'
      + '</div>';
  }

  let line = escapeHtml(String(vm.total)) + ' runs · newest <b>' + escapeHtml(String(vm.newest)) + '</b>'
    + (vm.newestAge === null ? '' : ' ' + escapeHtml(String(vm.newestAge)) + 'd')
    + ' · oldest ' + escapeHtml(String(vm.oldest));

  if (vm.failed) {
    // The code list is printed when the codes are known. When they are NOT —
    // the activity row carries a message, not the stored code — the count still
    // prints and the reason rides the row title. A blank where a code belongs
    // is never filled with the message text pretending to be a code.
    const codeText = vm.codes && vm.codes.length ? ' ' + vm.codes.join(', ') : '';
    line += ' · <span class="bad">' + escapeHtml(String(vm.failed)) + ' failed'
      + escapeHtml(codeText) + '</span>';
    if (vm.codesUnknown) {
      line += '<span class="none"> · codes not carried</span>';
    }
    if (vm.noSuccessInWindow) {
      line += '<span class="bad"> · no success in window</span>';
    }
  } else {
    line += ' · 0 failed';
  }

  if (vm.cancelled) {
    line += ' · ' + escapeHtml(String(vm.cancelled)) + ' cancelled';
  }

  return '<div class="runrail-foot" title="' + escapeHtml(String(vm.tooltip || '')) + '">'
    + line + '</div>';
}

/**
 * The `ground` parameter, validated. The artifact passes a CSS colour straight
 * into a `style=` attribute; here only a bare `var(--token)` reference from the
 * caller is accepted, and anything else falls back to the surface token. That
 * closes the attribute-injection door the artifact leaves open without changing
 * what it draws.
 */
function _ground(value) {
  const v = String(value == null ? '' : value).trim();
  return /^var\(--[a-z0-9-]+\)$/i.test(v) ? v : 'var(--sf-raised)';
}
