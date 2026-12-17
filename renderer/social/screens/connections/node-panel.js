// screens/connections/node-panel.js — U-63 · THE COLLECTOR-NODE PANEL.
//
// CONTRACT: CONNECTIONS-REFINED.html (run-start SHA, read-only in the owner's
// checkout). Anchors ported here: `nodePanel()` :1292 · the `cover` chips
// :1300-1307 · `failCard` :1332-1343 · `rest` :1347-1358 · the panel body
// :1369-1397.
//
// WHAT THIS PANEL IS. A READ-ONLY MIRROR. Social capture runs on ONE machine
// and every other device — including this one — receives the result by sync.
// There is no enable, no retry, no credential field and no schedule anywhere
// below, because those controls do not exist on this device. The panel says so
// in its own lede rather than rendering disabled buttons that imply the
// capability is merely switched off.
//
// ── L2 · WHAT THE ARTIFACT HARDCODES AND THIS PORT DOES NOT ─────────────────
// The mockup's `INTEGRITY.devices` is a three-device fixture, and `nodePanel()`
// reads the collector's NAME, its `meta`, its `chip` and its `sync` age
// straight out of it. In this build NO CHANNEL RECORDS WHICH DEVICE HOLDS THE
// COLLECTOR ROLE (`adapters/settings-device-adapter.js` · DEVICE_GAPS
// .collectorDesignation, RUL-10) and none publishes a findings-hash agreement
// (DEVICE_GAPS.findingsHash). So every one of those values is rendered from the
// integrity VM where it exists and as a TYPED ABSENT STATE where it does not —
// the panel never names a machine the record does not name. Recorded deviation
// (L1), driven by L2.
//
// THE TWO NAMED FAILURES ARE DERIVED, NOT KEYED. The artifact reaches into its
// fixture by uid (`byUid['Elias Thorne·applemusic']`, `byUid['Elias Thorne·
// instagram_2']`). Hard-coding either uid would put a fixture's identity into
// the product. The port renders EVERY node-lane connection at `error` as a full
// failure card, in the artifact's own anatomy, and everything else as the
// compact row list — so the legacy-key case and the auth-failure case appear
// exactly when the ledger actually reports them, and the panel states the
// honest absence when it reports none.
//
// A30/B3 — A RAW PLATFORM KEY NEVER REACHES THE UI AS A LABEL. Rows name the
// platform through CONNECTION_NAMES and the account through its persona name;
// the stored key appears only inside the `key <…>` run, where it is labelled as
// a key.
//
// PURE STRING RENDERING. No DOM, no await, no window.api, no wall clock, no
// inline on* handler.

import { escapeHtml, platformGlyph, cleanHandle, cleanUrl } from '../../lib.js';
import { finiteNum } from '../../lib/typed-null.js';
import { fmtDayOffset } from '../../lib/passport-format.js';
import { pr, nw } from '../../adapters/_shared/format.js';
import {
  NODE_SURFACES,
  CONNECTION_NAMES,
  connectionPasses,
} from '../../adapters/connections-adapter.js';
import { renderConnectionChips } from './card.js';
import { renderConnectionRail, renderConnectionRailFoot } from './rail.js';
import { renderDispositionBlock, renderDispositionRowLine } from './dispositions.js';

/** The board's own view state, read the way U-60's chassis reads it. */
function _view(ctx) {
  return {
    lane: (ctx && ctx.connLane) || 'all',
    att: !!(ctx && ctx.connAtt),
  };
}

/** A stored username as a label: an @handle, else a readable URL noun, else ''. */
function _acct(u) {
  return u ? (cleanHandle(u) || cleanUrl(u)) : '';
}

/** The human name for a platform. Never the key (A30/B3). */
function _platformName(base) {
  const k = String(base || '');
  return CONNECTION_NAMES[k] || null;
}

/** The name that identifies a connection's scope: persona, else account. */
function _scopeName(conn) {
  if (!conn) return null;
  if (typeof conn.personaName === 'string' && conn.personaName.trim() !== '') return conn.personaName;
  if (typeof conn.accountName === 'string' && conn.accountName.trim() !== '') return conn.accountName;
  return null;
}

/**
 * The integrity VM's collector device, or `null`.
 *
 * `right-pane.js` builds this record; it is threaded on ctx so the two surfaces
 * that speak about the same machine cannot disagree about it.
 */
function _collector(ctx) {
  const integ = (ctx && ctx.connIntegrity) || null;
  if (!integ || !integ.collector) return null;
  return integ.collector;
}

// ── the coverage chips (:1300-1307) ─────────────────────────────────────────

/**
 * One chip per social platform this node covers, with a health-coloured
 * underline taken from the WORST reading among that platform's connections.
 *
 * A platform with no connection row at all draws NO chip — its absence is
 * stated by the panel's own count line, not by a chip claiming a zero.
 * A platform whose rows are all ungraded draws the chip with an UNGRADED
 * underline: the node covers it, and nothing has graded it.
 */
export function renderNodeCoverage(nodeConnections) {
  const all = Array.isArray(nodeConnections) ? nodeConnections : [];
  const chips = NODE_SURFACES.map((k, n) => {
    const set = all.filter((c) => c && c.basePlatform === k);
    if (!set.length) return '';
    const worst = set.some((c) => c.health === 'error')
      ? 'error'
      : (set.some((c) => c.health === 'warn')
        ? 'warn'
        : (set.some((c) => c.health === 'ok') ? 'ok' : 'ungraded'));
    const name = _platformName(k);
    const label = name
      ? escapeHtml(name)
      : '<span class="na">◇ unnamed platform</span>';
    const tip = (name || 'This platform')
      + ' — ' + set.length + (set.length === 1 ? ' connection' : ' connections')
      + ' mirrored from the owner’s Mac. The underline carries the worst health reading among them'
      + (worst === 'ungraded'
        ? ', and nothing in this ledger grades any of them.'
        : ': ' + worst + '.');
    return (
      '<span class="covchip hz" style="--k:' + n + '" title="' + escapeHtml(tip) + '">'
      + '<span class="plogo" aria-hidden="true">' + platformGlyph(k, 18) + '</span>'
      + label + ' <b>' + nw(String(set.length)) + '</b>'
      + '<span class="cw ' + worst + '" aria-hidden="true"></span>'
      + '</span>'
    );
  }).join('');
  return chips;
}

// ── the failure card (`failCard` :1332-1343) ────────────────────────────────

/**
 * The `why` line — ONE data line per failure, computed from the rows this
 * device actually holds. The paragraph that argues the case is the card's
 * title, exactly as the artifact does it.
 *
 * Two shapes, and which one is drawn is decided by the DATA, never by the uid:
 *   • runs present  → "N/N runs <codes> · first→last · last capture …"
 *   • no runs at all → "Nd since <date> · ◇ no run rows" — nothing failed here,
 *     nothing was attempted, and that is ◇ not captured, not 0.
 */
export function nodeFailureLine(conn) {
  const runs = (conn && Array.isArray(conn.runs)) ? conn.runs : [];
  const gap = finiteNum(conn && conn.gapDays);
  const date = (conn && conn.lastCaptureDate) || null;

  if (!runs.length) {
    const head = gap === null
      ? '<span class="em">◇ never captured</span>'
      : '<span class="em">' + nw(gap + 'd') + '</span> since ' + (date ? '<b>' + nw(date) + '</b>' : '<span class="na">◇ no capture date</span>');
    const tip = (date
      ? 'Nothing has landed under this key since ' + date + (gap === null ? '' : ' — ' + gap + ' days.')
      : 'No capture date exists for this connection at all.')
      + ' This device holds no scrape-run rows for it either — so nothing failed here, nothing was attempted. '
      + 'That is ◇ not captured, not 0.'
      + (conn && conn.captureDateSource
        ? ' The date shown, where there is one, comes from ' + conn.captureDateSource + ' rather than from a capture entry.'
        : '');
    return {
      html: head + ' · ◇ no run rows'
        + (conn && conn.freshness ? '' : ' · ◇ no freshness row')
        + (conn && conn.captureDateSource ? ' · date from ' + escapeHtml(String(conn.captureDateSource)) : ''),
      tip,
    };
  }

  // D-U60-5 — `scrape_runs.error_code` does not reach the renderer; the run row
  // carries `errorMessage`. Whatever typed field the row actually carries is
  // what is counted, and the sentence names which one it read.
  const failed = runs.filter((r) => r && r.status && String(r.status) !== 'success');
  const codes = [...new Set(runs
    .map((r) => (r && (r.errorCode || r.errorMessage)) || null)
    .filter(Boolean)
    .map((s) => String(s)))];
  const first = runs[runs.length - 1] || null;
  const last = runs[0] || null;
  const span = (first && last && first.date && last.date)
    ? nw(String(first.date).slice(0, 10)) + '→' + nw(String(last.date).slice(0, 10))
    : '<span class="na">◇ no dated run rows</span>';

  // optimize-16 (item 55) — with no failed run there is no failure to find a
  // reason for; "◇ no failure reason recorded" read as an unexplained error.
  const codeRun = codes.length
    ? '<b>' + escapeHtml(codes.join(', ')) + '</b>'
    : (failed.length ? '<span class="na">◇ no failure reason recorded</span>' : 'none failed');

  const tip = failed.length + ' of the ' + runs.length + ' stored runs did not succeed'
    + (codes.length
      ? ', carrying ' + codes.join(', ') + '.'
      : ', and none of them records a reason this device can read — nothing is classified from a reason that is not there.')
    + (first && last && first.date && last.date
      ? ' The run window runs from ' + String(first.date).slice(0, 10) + ' through ' + String(last.date).slice(0, 10) + '.'
      : '')
    + (date
      ? ' The last capture that actually landed was ' + date + (gap === null ? '.' : ' — ' + fmtDayOffset(-Math.round(gap)) + '.')
      : ' No capture has landed for this connection at all.')
    + ' Runs older than the window this device holds are not claimed here.';

  return {
    html: (failed.length
      ? '<span class="em">' + nw(failed.length + '/' + runs.length) + '</span> runs failed · ' + codeRun
      : nw(runs.length + (runs.length === 1 ? ' run' : ' runs')) + ' · ' + codeRun)
      + ' · ' + span + ' · last capture '
      + (date ? '<b>' + nw(date) + '</b>' : '<span class="na">◇ never</span>')
      + (gap === null ? '' : ' ' + nw(gap + 'd')),
    tip,
  };
}

/**
 * The full failure card. Its tone is read from the STORED health, never
 * hand-assigned per card: two connections classified the same must never render
 * in two colours.
 */
export function renderNodeFailureCard(conn, i, ctx) {
  if (!conn) return '';
  const why = nodeFailureLine(conn);
  const name = _platformName(conn.basePlatform);
  const scope = _scopeName(conn);
  // optimize-16 (item 55) — the DISPLAY grade: a connection that is only
  // overdue (no failed run) never reads ERROR.
  const health = conn.healthWord || conn.health || 'ungraded';
  const words = { error: 'failing', stale: 'overdue', warn: 'due soon', ok: 'current', ungraded: 'not graded' };

  const title = name
    // optimize-16 (U8 handoff) — never '@' + a raw URL.
    ? escapeHtml(name) + (_acct(conn.username) ? ' · ' + escapeHtml(_acct(conn.username)) : '')
    : '<span class="na">◇ unnamed platform</span>';

  const meta = (scope ? escapeHtml(scope) : '<span class="na">◇ no account name</span>')
    + ' · key ' + escapeHtml(String(conn.platformKey || ''));

  return (
    '<div class="nodecard' + (health === 'warn' ? ' ambertone' : '') + '" style="--i:' + i + '"'
    + ' data-conn-node-fail="' + escapeHtml(String(conn.uid || '')) + '">'
    + '<div class="nhead">'
    + '<span class="plogo" aria-hidden="true">' + platformGlyph(String(conn.basePlatform || ''), 22) + '</span>'
    + '<span class="nn">' + title + '</span>'
    + '<span class="nm">' + meta + '</span>'
    + '<span class="nh"><span class="pip ' + escapeHtml(health) + '" aria-hidden="true"></span>'
    + escapeHtml(words[health] || health) + '</span>'
    + '</div>'
    + '<div class="why hz" title="' + escapeHtml(why.tip) + '">' + why.html + '</div>'
    + renderConnectionRail(conn, i, ctx)
    + renderConnectionRailFoot(conn, i, ctx)
    + renderConnectionChips(conn)
    + renderDispositionBlock(conn, i, ctx)
    + '</div>'
  );
}

// ── the compact row list (`rest` :1347-1358) ────────────────────────────────

export function renderNodeRow(conn, ctx) {
  if (!conn) return '';
  const name = _platformName(conn.basePlatform);
  const scope = _scopeName(conn);
  const gap = finiteNum(conn.gapDays);
  const health = conn.health || 'ungraded';
  const thr = conn.healthThresholds;

  return (
    '<div class="noderow" data-conn-node-row="' + escapeHtml(String(conn.uid || '')) + '">'
    + '<span class="plogo" aria-hidden="true">' + platformGlyph(String(conn.basePlatform || ''), 18) + '</span>'
    + '<span class="nw">'
    + (name ? '<b>' + escapeHtml(name) + '</b>' : '<span class="na">◇ unnamed platform</span>')
    + ' · ' + (scope ? escapeHtml(scope) : '<span class="na">◇ no account name</span>')
    + '</span>'
    + '<span class="nu">' + (_acct(conn.username) ? escapeHtml(_acct(conn.username)) : 'no handle') + '</span>'
    + '<span class="ng ' + escapeHtml(health) + '">'
    + (gap === null ? '<span class="na">◇</span>' : nw(gap + 'd')) + '</span>'
    + '<span class="nd">'
    + (conn.lastCaptureDate ? 'last ' + nw(String(conn.lastCaptureDate)) : '<span class="na">◇ never captured</span>')
    + ' · ' + (thr ? 'err ≥' + nw(thr.errorDays + 'd') : '<span class="na">◇ no threshold</span>')
    + '</span>'
    + renderDispositionRowLine(conn, ctx)
    + '</div>'
  );
}

// ── THE PANEL ───────────────────────────────────────────────────────────────

/**
 * renderCollectorNodePanel(vm, ctx) → the INNER html of the `<section class=
 * "node">` U-60's canvas emits (`view.js` :1567). Returning the inner content,
 * rather than the section, is what lets the chassis own the lane's reachability
 * and its count while this unit owns the mirror.
 */
export function renderCollectorNodePanel(vm, ctx = {}) {
  const view = _view(ctx);
  const all = (vm && Array.isArray(vm.connections) ? vm.connections : []).filter((c) => c && c.lane === 'node');
  const shown = all.filter((c) => connectionPasses(c, view));
  const hidden = all.length - shown.length;

  const social = new Set(NODE_SURFACES);
  const legacy = all.filter((c) => !social.has(c.basePlatform));

  // The failures the node reports, drawn from the rows that are actually in
  // view. `error` is the artifact's own threshold for a failure card.
  const fails = shown.filter((c) => c.health === 'error');
  const rest = shown.filter((c) => c.health !== 'error')
    .slice()
    .sort((a, b) => {
      const rank = { error: 0, warn: 1, ok: 2, ungraded: 3 };
      const ra = rank[a.health || 'ungraded'];
      const rb = rank[b.health || 'ungraded'];
      if (ra !== rb) return ra - rb;
      const ga = finiteNum(a.gapDays);
      const gb = finiteNum(b.gapDays);
      if (ga === null && gb === null) return 0;
      if (ga === null) return 1;
      if (gb === null) return -1;
      return gb - ga;
    });

  const dev = _collector(ctx);

  const ledeTip =
    'The social platforms above are swept on ONE machine — the owner’s Mac — and every other device, '
    + 'including this one, receives the result by sync. The passive constraint is unchanged on that machine too: '
    + 'it only reads pages a person navigated to. Nothing on this panel is a control. There is no enable, no '
    + 'retry, no credential field and no schedule here, because those do not exist on this device.';

  const footTip =
    'What this device holds is the synced ledger — capture dates, gaps, health, run status and whatever failure '
    + 'reason the run rows carry. Run logs, session state, page-level errors and the capture windows themselves '
    + 'stay on the owner’s Mac and are not mirrored. A device that has been offline can legitimately show '
    + 'an older last-capture date than the owner’s Mac has — that is sync lag, not divergence.';

  // RUL-10 — which device holds the collector role is not on the record in this
  // build, so the panel does not name one. It says the role exists and that the
  // assignment is not stored, which is the true statement.
  const title = dev && dev.name
    ? 'Social sweeps run on <b>' + escapeHtml(String(dev.name)) + '</b>'
    : 'Social sweeps run on the owner’s Mac';
  const chipbar = dev
    ? '<span class="nchip"><span class="pipd ' + (dev.online === true ? 'up' : (dev.online === false ? 'off' : 'unknown'))
      + '" aria-hidden="true"></span><b>' + escapeHtml(String(dev.name || 'this device')) + '</b></span>'
      + '<span class="nchip">' + (dev.meta ? escapeHtml(String(dev.meta)) : '<span class="na">◇ no build reported</span>') + '</span>'
      + '<span class="nchip">' + (dev.lastSeenIso ? 'last seen ' + nw(String(dev.lastSeenIso)) : '<span class="na">◇ no heartbeat recorded</span>') + '</span>'
      + '<span class="nchip">' + nw(String(all.length)) + ' mirrored</span>'
    : '<span class="nchip na hz" title="' + escapeHtml(
      'Exactly one device is the owner’s Mac at a time, by deliberate assignment. No channel in this build '
      + 'stores that assignment, so no device is named here and no control claims to move the role.')
      + '">◇ the owner’s Mac is not on the record</span>'
      + '<span class="nchip">' + nw(String(all.length)) + ' mirrored</span>';

  // A233 fix — this coverage strip used to read off `all` (every node-lane
  // connection, unfiltered), so it kept naming all 5 platforms even with the
  // attention filter on and every row/failure card below it correctly
  // narrowed to nothing: the fbar claimed "16 filtered out" while this strip
  // alone stayed at full width. Reading off `shown` (the SAME att+lane
  // filtered set `fails`/`rest` already use) makes the claim and this panel's
  // own coverage strip agree.
  const cover = renderNodeCoverage(shown);
  const coverBlock = cover
    ? '<div class="ncover">' + cover + '</div>'
    : '<div class="nlede na">' + pr(all.length
      ? 'Every platform this lane covers is hidden by the current filter. That is ⊘ filtered out — it is not a '
        + 'count of zero platforms.'
      : 'No connection in this ledger is attributed to the social sweep lane, so this panel names no platform it '
        + 'covers. That is ◇ not captured — it is not a count of zero platforms.') + '</div>';

  const legacyLine = legacy.length
    ? '<div class="nlede hz" title="' + escapeHtml(
      'The owner’s Mac holds ' + legacy.length + ' row' + (legacy.length === 1 ? '' : 's')
      + ' under a stored key that is not one of the social platforms this lane covers. A legacy key and the '
      + 'current key for the same service are two stored keys, not one connection counted twice.')
      + '">+ <b>' + nw(String(legacy.length)) + '</b> row' + (legacy.length === 1 ? '' : 's')
      + ' under a legacy stored key — separate keys, not one connection counted twice</div>'
    : '';

  const failBlock = fails.length
    ? fails.map((c, k) => renderNodeFailureCard(c, k + 1, ctx)).join('')
    : '<div class="nlede na">' + pr(all.length
      ? 'No connection in this lane is graded at error right now — that is a counted 0, not ◇ not-captured.'
      : 'This ledger holds no connection in the social sweep lane, so nothing here is graded at all.') + '</div>';

  const restBlock = rest.length
    ? rest.map((c) => renderNodeRow(c, ctx)).join('')
    : '<div class="nlede na">' + pr(all.length
      ? 'Nothing else in view under the current filter.'
      : 'No further rows exist in this lane.') + '</div>';

  const filt = hidden > 0
    ? '<div class="filtnote hz" title="' + escapeHtml(
      'Filtered out of the current view — hidden, not missing, and not zero. Clear the filter to bring them back.')
      + '"><span class="gl" aria-hidden="true">⊘</span> ' + nw(hidden + '/' + all.length) + ' filtered out</div>'
    : '';

  return (
    '<div class="ntag">owner’s Mac · read-only on this device</div>'
    + '<div class="ntitle">' + title + '</div>'
    + '<div class="nlede hz" title="' + escapeHtml(ledeTip) + '">'
    + nw(String(NODE_SURFACES.length)) + ' social platforms · swept there · <b>received here by sync</b> · '
    + 'no controls on this device</div>'
    + '<div class="nchipbar">' + chipbar + '</div>'

    + '<div class="nsect">platforms the owner’s Mac sweeps</div>'
    + coverBlock
    + legacyLine

    + '<div class="nsect">current failures reported by the owner’s Mac</div>'
    + failBlock

    + '<div class="nsect">everything else the owner’s Mac reports · ' + nw(String(rest.length))
    + (rest.length === 1 ? ' connection' : ' connections') + '</div>'
    + restBlock

    + filt

    + '<div class="nfoot hz" title="' + escapeHtml(footTip) + '">'
    + 'synced ledger only · run logs + session state stay on the owner’s Mac'
    + (dev && dev.lastSeenIso ? ' · last seen <b>' + nw(String(dev.lastSeenIso)) + '</b>' : '')
    + '</div>'
  );
}
