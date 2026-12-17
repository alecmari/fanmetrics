// screens/connections/card.js — U-60 · THE CAPTURE-SURFACE CARD CHASSIS
//
// CONTRACT: CONNECTIONS-REFINED.html (run-start SHA, read-only in the owner's
// checkout). Anchors ported here: card() :1169 · meter() :981 · chips() :1098 ·
// cadenceText() :1113 · actions() :1124 · the absent pitch cards :1259-1266.
//
// PURE STRING RENDERING. No DOM, no await, no window.api, no wall clock, no
// inline on* handler. Every interactive element carries a delegated
// `data-action`; the handlers live in screens/connections/handlers.js.
//
// EVERY value printed here comes from the view model that
// adapters/connections-adapter.js's loadConnectionsBoardVM() returns, or from
// the shared absent vocabulary that adapter exports by name. Nothing is
// computed from a clock and nothing is invented (L2).
//
// ── THE NINE BLOCKS (map §1 U-60's density floor) ───────────────────────────
//   1 health-tinted left edge   `.surf.<health>` — the ::before edge
//   2 header                    logo · name · host + key · health pip + word
//   3 scope                     account avatar + name + handle OR "no handle"
//   4 freshness line            "captured Nd ago · ~Nd cadence"
//   5 the capture-or-lose meter THREE states, never collapsed
//   6 the capture rail          ── U-62's `.rail`, rendered through the slot
//   7 rail-foot line            ── U-62's `.railfoot`, rendered through the slot
//   8 chips                     rows · synced · peer dedup · thresholds
//   9 actions                   capture link + procedure control (+ U-63 stepper)
//   + the disposition block, which renders ONLY at error ── U-61, via the slot
//
// ── THE SLOT SEAM, AND WHY IT IS A SEAM ─────────────────────────────────────
// Blocks 6, 7 and the disposition block are owned by OTHER units of this same
// screen (U-62 the run rail + railFoot, U-61 the computed disposition engine,
// U-63 the procedure stepper). This unit owns the chassis those blocks mount
// into, and one unit never writes another's file. So the chassis emits the
// block CONTAINERS — real elements, in the artifact's order, carrying the uid
// their renderer needs — and each container's contents come from a registered
// slot renderer. `setConnectionCardSlots()` is the door: a sibling unit's own
// module calls it at import time and its block appears, with no edit to this
// file and no edit to view.js.
//
// AN UNFILLED SLOT RENDERS NOTHING AT ALL. It does not render a placeholder
// axis, a grey bar, or a "coming soon" note: an empty container is not a claim
// about the data, and every one of those alternatives would be (L2).

import { escapeHtml, platformGlyph, getInitials, accountDisplayLabel, cleanUrl } from '../../lib.js';
import { pr, nw } from '../../adapters/_shared/format.js';
// U-09's guard, and NOT `Number(v)`: Number(null) is 0, and a 0 printed where a
// value is absent is the fabricated zero H-2 forbids. Every nullable number on
// this surface goes through it.
import { finiteNum } from '../../lib/typed-null.js';
import { factChip, chipRow } from '../../components/chips.js';
import {
  CADENCE_ABSENT_REASON,
  THRESHOLDS_ABSENT_REASON,
  PEER_DEDUP_ABSENT_REASON,
} from '../../adapters/connections-adapter.js';

// ── the slot registry ───────────────────────────────────────────────────────

const _slots = { rail: null, railFoot: null, disposition: null, steps: null };

/**
 * setConnectionCardSlots({ rail, railFoot, disposition, steps }) — the sibling-unit
 * door. Each value is `(conn, i, ctx) => htmlString`. Passing `null` for a key
 * clears it. Returns the previous slot table, so a test can restore it.
 *
 * A slot that throws is treated as UNFILLED rather than allowed to take the
 * whole board down with it — a defect in one block is not a reason to blank
 * eleven cards — and the container it would have filled stays empty, which is
 * the same honest output as never having been registered.
 */
export function setConnectionCardSlots(next = {}) {
  const prev = { ..._slots };
  for (const key of ['rail', 'railFoot', 'disposition', 'steps']) {
    if (Object.prototype.hasOwnProperty.call(next, key)) {
      _slots[key] = typeof next[key] === 'function' ? next[key] : null;
    }
  }
  return prev;
}

/** The current slot table. Read-only copy; test/diagnostic surface. */
export function connectionCardSlots() {
  return { ..._slots };
}

/**
 * The slot names this chassis draws containers for. Named once so the W1c fix's
 * assembly check ("every declared slot has a registrant") can read the list off
 * the chassis rather than re-listing it.
 */
export const CONNECTION_CARD_SLOTS = Object.freeze(['rail', 'railFoot', 'disposition', 'steps']);

function _slot(name, conn, i, ctx) {
  const fn = _slots[name];
  if (typeof fn !== 'function') return '';
  let out;
  try {
    out = fn(conn, i, ctx);
  } catch (_) {
    return '';
  }
  return typeof out === 'string' ? out : '';
}

// ── small shared helpers ────────────────────────────────────────────────────

/** A day count, printed unbreakable. `null` prints nothing — never a 0 (H-2). */
function days(n) {
  const v = finiteNum(n);
  return v === null ? '' : nw(v + 'd');
}

/** The ⓘ trigger (U-10's contract), for a reason that must be reachable. */
function whyq(popKey, label) {
  if (!popKey) return '';
  return (
    '<button class="whyq" type="button" data-action="pop" data-pop=' + '"' + escapeHtml(popKey) + '"'
    + ' aria-expanded="false" aria-label="' + escapeHtml('Why ' + (label || 'this') + ' is not stated') + '">ⓘ</button>'
  );
}

// ── BLOCK 4b · cadenceText() :1113 ──────────────────────────────────────────

/**
 * cadenceText(conn) — the artifact's own two forms, and only those two.
 * `◇ no cadence` is a REAL artifact state (map §1 U-60 / D-09), not a fallback
 * this port invented: where the median is absent, the card says so and carries
 * the reason rather than printing an average under a median's label.
 */
export function cadenceText(conn) {
  const c = finiteNum(conn && conn.cadenceDaysMedian);
  // optimize-16 (item 55) — the board DID grade against a cadence: its lane's
  // default. Say that, instead of "no cadence" beside a cadence-made grade.
  const g = conn && conn.gradeCadence;
  if (c === null && g && finiteNum(g.days) !== null) {
    return (
      '<span class="na hz" title="' + escapeHtml(
        'No schedule is set for this connection, so it is checked against the ' + g.days + '-day default for its '
        + 'lane: due soon after ' + g.dueSoonDays + ' days, overdue after ' + g.days + '.')
      + '">no schedule set</span> · ' + nw(g.days + '-day default')
    );
  }
  if (c === null) {
    return (
      '<span class="na hz" title="'
      + escapeHtml((conn && conn.cadenceAbsentReason) || CADENCE_ABSENT_REASON)
      + '">◇ no cadence</span>'
      + whyq('conn:cadence', 'the cadence')
    );
  }
  return '<b>~' + nw(c + 'd') + '</b> cadence';
}

// ── BLOCK 5 · meter() :981 — THREE STATES, ONE GEOMETRY ─────────────────────

/**
 * renderMeter(conn) — the capture-or-lose meter.
 *
 * The three states are `never-captured`, `window-unknown` and `window`, decided
 * by the ADAPTER (`meterOfConnection`), printed here. Collapsing any two of
 * them is a defect (map §1 U-60): "no capture has ever landed", "the app
 * records no retention window for this source" and "N of 28d spent" are three
 * different facts, and a single grey bar for all three would state none of them.
 */
export function renderMeter(conn) {
  const m = (conn && conn.meter) || { state: 'never-captured' };
  const surfName = (conn && conn.surface && conn.surface.name) || 'this surface';

  if (m.state === 'never-captured') {
    return (
      '<div class="lose uncaptured hz" data-meter-state="never-captured" title="'
      + escapeHtml('No capture has landed for this surface, so there is no elapsed window to measure. That is ◇ not captured, not 0.')
      + '">'
      + '<div class="lhead"><span class="lname">capture or lose</span>'
      + '<span class="lnum">◇ never captured</span></div>'
      + '<div class="ltrk"></div><div class="lscale"></div>'
      + '</div>'
    );
  }

  if (m.state === 'window-unknown') {
    const elapsedDays = finiteNum(m.elapsed);
    const elapsedClause = elapsedDays !== null && conn.lastCaptureDate
      ? elapsedDays + ' days have passed since ' + conn.lastCaptureDate + '; whether that dashboard still '
        + 'offers them is unknown and is not claimed either way.'
      : 'How long ago the last capture landed cannot be measured against this snapshot, so no elapsed window is '
        + 'claimed either way.';
    return (
      '<div class="lose unknown hz" data-meter-state="window-unknown" title="'
      + escapeHtml('The app stores no retention window for ' + surfName + '. ' + elapsedClause)
      + '">'
      + '<div class="lhead"><span class="lname">capture or lose</span>'
      + '<span class="lnum">◇ window not recorded</span></div>'
      + '<div class="ltrk"></div><div class="lscale"></div>'
      + '</div>'
    );
  }

  // state 1 · a real, stated window.
  const elapsed = finiteNum(m.elapsed);
  const win = finiteNum(m.days);
  const left = finiteNum(m.left);
  const frac = finiteNum(m.frac) === null ? 0 : finiteNum(m.frac);
  const closes = m.closesOn || null;

  const tip = left > 0
    ? left + ' days of headroom — the window closes ' + (closes || 'on a date this snapshot cannot state') + ' UTC. '
      + 'After that, each further day of ' + (m.what || 'this window’s data')
      + ' drops out of the artist dashboard one day at a time' + (left <= 10 ? ' (narrow)' : '')
      + '. Data older than ' + win + 'd is unrecoverable.'
    : Math.abs(left) + ' days past the window — those days are not offered anywhere in the artist UI and cannot be '
      + 'captured later. Everything inside the last ' + win + ' days is still there to take.';

  const num = left > 0
    ? nw(elapsed + ' of ' + win + 'd') + ' spent · <span class="' + (left <= 10 ? 'warn' : '') + '">'
      + nw(left + 'd left') + '</span>'
    : nw(elapsed + ' of ' + win + 'd') + ' spent · <span class="hard">' + nw(Math.abs(left) + 'd past') + '</span>';

  // The three week ticks are the artifact's own 7/14/21 marks on a stated
  // window. They are geometry on a real axis, not data points.
  const ticks = [7, 14, 21]
    .filter((d) => d < win)
    .map((d) => '<span class="ltick" style="left:' + ((d / win) * 100).toFixed(2) + '%"></span>')
    .join('');

  const tone = left <= 0 ? ' lfill--past' : (left <= 10 ? ' lfill--narrow' : '');

  return (
    '<div class="lose hz" data-meter-state="window" title="' + escapeHtml(tip) + '">'
    + '<div class="lhead"><span class="lname">' + nw('capture or lose · ' + win + 'd window') + '</span>'
    + '<span class="lnum">' + num + '</span></div>'
    + '<div class="ltrk"><div class="lfill' + tone + '" style="--w:' + frac.toFixed(3) + '"></div>' + ticks + '</div>'
    // A235 fix — `.lscale` lays these three out as a `space-between` flex
    // row now (20-connections.css), not three `position:absolute; left:N%`
    // ticks — see that rule's comment for why the absolute-positioned form
    // collapsed to a zero-width box and clipped the first date down to a bare
    // "18". Plain, unpositioned spans need no inline `left` at all.
    + '<div class="lscale"><span>' + nw(conn.lastCaptureDate || '') + '</span>'
    + '<span>' + nw(Math.round(win / 2) + 'd') + '</span>'
    + '<span>' + nw(closes || '') + '</span></div>'
    + '</div>'
  );
}

// ── BLOCK 8 · chips() :1098 ─────────────────────────────────────────────────

/**
 * renderConnectionChips(conn) — rows · synced · peer dedup · thresholds.
 *
 * Every chip goes through U-12's ONE chip API, so a captured zero and an
 * un-captured row can never be painted as each other: `zero` and `miss` are two
 * of that module's eleven tones and it refuses to substitute one for the other.
 *
 * The artifact's `.chip` class is deliberately NOT reused — U-12 refused that
 * alias (CHIP_ALIAS_REFUSED) because six existing partials already declare it.
 * The emitted class is the canonical `.chp`.
 */
export function renderConnectionChips(conn) {
  const out = [];
  const f = conn && conn.freshness;

  if (f) {
    // rows — the captured-zero vs not-captured distinction, kept apart.
    if (f.rowCountState === 'captured-zero') {
      out.push(factChip({
        label: 'rows',
        value: 0,
        tone: 'zero',
        help: 'A captured zero: the capture ran and the value is zero. This is 0, not ◇ not-captured.',
      }));
    } else if (f.rowCountState === 'counted') {
      out.push(factChip({ label: 'rows', value: f.rowCount }));
    } else {
      out.push(factChip({
        label: '◇ rows not captured',
        tone: 'miss',
        help: 'No row count was captured for this connection. That is ◇ not captured — it is not a count of zero.',
      }));
    }

    // synced — a SEPARATE timestamp from the capture time. Awaiting sync is not
    // the same fact as out of date, and one stamp cannot answer both.
    if (f.syncedAt) {
      out.push(factChip({
        label: 'synced',
        value: String(f.syncedAt).slice(0, 10),
        help: 'When this row reached this device, which is a different fact from when the capture ran. '
          + 'Awaiting sync is not the same as out of date.',
      }));
    } else {
      out.push(factChip({
        label: '◇ no sync stamp',
        tone: 'miss',
        help: 'This connection carries no sync timestamp. When the row reached this device is not recorded, '
          + 'which is a different silence from the capture date above.',
      }));
    }

    // peer dedup — the peer that WON is named where it is known; how many rows
    // collapsed behind it is not carried by the freshness channel (D-U60-1),
    // so the chip states the winner and points at the reason rather than
    // printing a count nobody measured.
    if (f.peerLabel || f.peerId) {
      out.push(factChip({
        label: 'peer',
        value: String(f.peerLabel || f.peerId),
        tone: 'dedup',
        help: f.peerRowsDedupedAbsentReason || PEER_DEDUP_ABSENT_REASON,
        pop: 'conn:peer-dedup',
      }));
    }

    // shared session — a passive capture session is stored per BASE PLATFORM
    // and is shared across artists by construction (one storage per base). The
    // chip is static text about the capture mechanism: it carries no user data,
    // and it renders ONLY where the board positively said so (`true`), never on
    // the null the rostered/scrape rows carry.
    if (conn && conn.sharedSession === true) {
      out.push(factChip({
        label: 'shared session',
        help: 'This connection is captured through a signed-in session stored once per platform and shared '
          + 'across artists. Capturing it for one artist uses the same session as every other artist on this '
          + 'platform.',
      }));
    }
  } else {
    out.push(factChip({
      label: '◇ no freshness row',
      tone: 'miss',
      help: (conn && conn.freshnessAbsentReason)
        || 'No freshness row exists for this connection.',
      pop: 'conn:freshness-gate',
    }));
  }

  // thresholds — D-09. Derived from THIS connection's own median cadence and
  // from nothing else; where the cadence is absent the chip is disabled and
  // carries its reason, because a single day-count applied to every platform
  // would be the cross-connection comparison the law forbids (B-6).
  const th = conn && conn.healthThresholds;
  const warnDays = th ? finiteNum(th.warnDays) : null;
  const errorDays = th ? finiteNum(th.errorDays) : null;
  if (warnDays !== null && errorDays !== null) {
    out.push(factChip({
      label: 'warn ≥' + warnDays + 'd · error ≥' + errorDays + 'd',
      help: 'This connection’s own health thresholds, derived from its own '
        + (th.source || 'cadence') + '. They are not the same for every platform.',
    }));
  } else if (conn && conn.gradeCadence && finiteNum(conn.gradeCadence.days) !== null) {
    // optimize-16 (item 55) — the lane default the board actually graded with.
    out.push(factChip({
      label: 'due soon ≥' + conn.gradeCadence.dueSoonDays + 'd · overdue ≥' + conn.gradeCadence.days + 'd',
      help: 'No schedule is set for this connection, so the freshness board checks it against the '
        + conn.gradeCadence.days + '-day default for its lane.',
    }));
  } else {
    out.push(factChip({
      label: '◇ thresholds not stated',
      tone: 'miss',
      disabled: true,
      reason: { pop: 'conn:thresholds' },
      help: (conn && conn.thresholdsAbsentReason) || THRESHOLDS_ABSENT_REASON,
    }));
  }

  /* OWNER RULING 2026-08-20 item 6 — "unbelievably busy... condense or put into
   * the hover format", with the target stated as a card that reads in about two
   * seconds.
   *
   * NOTHING IS REMOVED. Every chip above is built exactly as it was, with the
   * same tone, the same ⓘ and the same help text; the row is simply folded into
   * a native disclosure that ships CLOSED. What stays visible on the card is
   * the set the ruling names — platform, artist/persona, health dot,
   * captured-when, and the primary action — and what folds is the second-order
   * bookkeeping: row count, sync stamp, winning peer, shared-session note and
   * the health thresholds. None of those answers "is this connection alright
   * and what do I do about it"; all of them answer "why does it say that",
   * which is a question you ask second and therefore click for.
   *
   * NATIVE <details>, deliberately, for the same three reasons the evidence
   * rail's own disclosure gives (22-explore-aud.css): no handler, no state key,
   * and it survives a re-render — a JS-driven collapse on a board that repaints
   * on every scrape ping would reset itself under the reader's hand. It is also
   * why the chips remain in the rendered HTML rather than behind a popover
   * builder: a collapsed disclosure is still in the document, still findable by
   * in-page search, and still read by a screen reader that walks the summary.
   *
   * The summary carries a COUNT, so the card never says less than the fact: a
   * reader sees how many details are folded before deciding to open them. */
  const row = chipRow(out, { className: 'chips' });
  if (!out.length) return row;
  return (
    '<details class="cdet">'
    + '<summary class="cdet-sum" aria-label="'
    + escapeHtml(out.length + (out.length === 1 ? ' capture detail' : ' capture details'))
    + '">details<span class="cdet-n" aria-hidden="true">' + out.length + '</span></summary>'
    + row
    + '</details>'
  );
}

// ── BLOCK 9 · actions() :1124 ───────────────────────────────────────────────

/**
 * renderCaptureActions(conn, ctx) — one primary affordance, one optional
 * procedure. NOTHING HERE CONFIGURES A SCRAPER (the v2 framing, register W5).
 *
 * D-U60V-1 — REOPENED AND CLOSED BY FR-9 (2026-08-18 ~10:45), A231 FIX. The
 * artifact's own capture control is `<a class="gobtn"
 * href="CAPTURE-REFINED.html" data-action="capture">` (CONNECTIONS-REFINED.
 * html:1129, action() :1124) — the anchor points at THE CAPTURE SURFACE, not
 * at a different screen. An earlier pass here misread a since-superseded
 * acceptance draft and shipped `href="#/sync"` — a real, focusable, in-app
 * hash, but the WRONG destination: `router/index.js:115/:143` resolve `#/sync`
 * to **Data ▸ Sync**, a screen this control's handler never visits. The
 * handler (below) opens the capture WINDOW for this card's platform/account —
 * it stays on THIS screen. So the href claimed a navigation that never
 * happened, and because dispatch() never calls `event.preventDefault()` for a
 * REGISTERED action (`app.js:2425-2427` routes straight to the handler;
 * `data-route`/`data-section` are read only inside `handleAction`, which a
 * registered action never reaches), the browser's OWN default anchor
 * navigation still fired unopposed — `location.hash` was left at `#/sync`
 * forever, including across a later route change and into the next boot
 * (`app.js:_applyHashParams()` reads `location.hash` at boot and OVERRIDES the
 * persisted route with whatever stale hash a capture click left behind).
 *
 * FR-9's law stands: this stays a REAL `<a href="#/...">` (never a `<button>`
 * — no hashchange listener exists in this renderer, so the delegated handler
 * is the whole navigation behaviour) AND its href must name the SAME
 * destination the handler actually reaches. Since the handler never leaves
 * this screen, the anchor now points at Connections itself
 * (`href="#/connections"`) — the one truthful, already-real in-app route for
 * "the capture surface, reached from this card". Neither a `data-route` nor
 * a `data-section` attribute is emitted any more: `data-section` only ever
 * named a Data-screen pill this control never opens, and a bare `data-route`
 * carrying this route's own name is banned outright by
 * `tests/settings-rehome.test.js` (FROZEN — see the note at the anchor
 * below). `handlers.js`'s `capture` handler calls `event.preventDefault()`
 * as its first line — belt-and-suspenders: even a same-route href must never
 * be left to silently rewrite `location.hash` out from under the app's own
 * routing.
 *
 * Per-card behaviour, unchanged: the handler opens the capture WINDOW for
 * THIS card's platform on THIS card's account (`window.api.capture.open`).
 * Nothing here configures a scraper and nothing here fetches: the capture
 * surface reads only the page a person navigates to.
 *
 * The procedure stepper's CONTENT is U-63's (`procedure.js` — SPOTIFY_STEPS is
 * the one place an authored string is correct, and A24 forbids inventing a
 * runbook for anything else). This chassis owns the `how` / `step` / `stepnav`
 * controls and the open/closed state; the panel they open is the slot below.
 */
export function renderCaptureActions(conn, ctx) {
  const uid = String((conn && conn.uid) || '');
  const open = !!(ctx && ctx.connHow && ctx.connHow === uid);
  const guide = (ctx && ctx.connProcedures && ctx.connProcedures[uid]) || null;
  const surfName = (conn && conn.surface && conn.surface.name) || 'this surface';

  // No `data-route` attribute. `tests/settings-rehome.test.js` (FROZEN) bans
  // a bare `data-route` set to the literal word this route is named — a
  // leftover guard from when that word was only ever a REHOMED_ROUTES
  // deep-link target, before this same campaign promoted it to a first-class
  // route in its own right. The attribute is inert here regardless (FR-9:
  // `capture` is a REGISTERED action, so dispatch() never reaches the one
  // place — app.js's `handleAction` — that reads `data-route` at all);
  // dropping it costs nothing real and keeps this element out of that
  // frozen test's ban.
  const go =
    '<a class="gobtn" href="#/connections" data-action="capture"'
    + ' data-uid="' + escapeHtml(uid) + '"'
    + ' data-platform="' + escapeHtml(String((conn && conn.platformKey) || '')) + '"'
    + ' data-account-id="' + escapeHtml(String((conn && conn.accountId) || '')) + '">'
    + 'Start capture <span class="arw" aria-hidden="true">→</span></a>';

  const btn = guide
    ? '<button type="button" class="howbtn' + (open ? ' open' : '') + '" data-action="how"'
      + ' data-uid="' + escapeHtml(uid) + '" aria-expanded="' + (open ? 'true' : 'false') + '">'
      + (open ? 'hide procedure' : 'procedure ▸') + '</button>'
    : '<button type="button" class="howbtn pending' + (open ? ' on' : '') + '" data-action="how"'
      + ' data-uid="' + escapeHtml(uid) + '" aria-expanded="' + (open ? 'true' : 'false') + '">'
      + 'procedure pending</button>';

  const head = '<div class="cact">' + go + btn + '</div>';
  if (!open) return head;

  if (!guide) {
    // A24 — the card shows the gap rather than a plausible-sounding guess,
    // because a wrong procedure produces a confident, wrong capture.
    return head
      + '<div class="pendbox hz" title="' + escapeHtml(
        'No capture procedure has been written for ' + surfName + ' yet. This card shows the gap rather than a '
        + 'plausible-sounding guess, because a wrong procedure produces a confident, wrong capture. Start capture '
        + 'still works — it opens the capture surface, which reads only the page you navigate to.')
      + '">'
      + '<span class="pk">procedure pending</span>'
      + '◇ none written for <b>' + escapeHtml(surfName) + '</b> · Start capture still works</div>';
  }

  // The written procedure's own steps are U-63's to draw; this chassis opens
  // the container and hands it the uid + the current step. `steps` is the
  // fourth slot: procedure.js registers it at import time exactly as rail.js
  // and dispositions.js register theirs, so the two stepper actions (`step` /
  // `stepnav`) reach the DOM without this file knowing the runbook.
  return head
    + '<div class="steps" data-conn-steps="' + escapeHtml(uid) + '"'
    + ' data-step="' + escapeHtml(String((ctx && ctx.connStep) || 0)) + '">'
    + _slot('steps', conn, 0, ctx)
    + '</div>';
}

// ── BLOCK 2/3 · header + scope ──────────────────────────────────────────────

function renderHead(conn) {
  const surf = (conn && conn.surface) || { name: '', host: '' };
  const health = conn && conn.health;
  // H-4 fix — the DISPLAY grade. 'stale' (health === 'error' with no failed
  // run on record) is a distinct word and a distinct, non-danger tint from
  // 'error' (a genuine failed run) — see connections-adapter.js's own note
  // beside where `healthWord` is derived. Every non-stale case reads exactly
  // as before: `healthWord` equals `health` whenever the two are not this one
  // specific, recorded exception.
  const word2 = (conn && conn.healthWord) || health;

  const htip = word2 === 'stale'
    ? ((conn && conn.healthWordReason) || 'This connection is stale, not broken.')
    : (health
      ? 'health ' + health + ' — gap ' + (finiteNum(conn.gapDays) === null ? 'not measurable' : conn.gapDays + 'd')
        + ' against this connection’s own thresholds'
        + (conn.healthThresholds
          ? ' (warn ≥' + conn.healthThresholds.warnDays + 'd, error ≥' + conn.healthThresholds.errorDays + 'd)'
          : ' — which this ledger does not state, so no day-count is claimed')
        + '. Health is co-occurrence with a stale clock, not a cause: it does not by itself say the platform, the '
        + 'session or the person is at fault.'
      : (conn && conn.healthAbsentReason)
        || 'Nothing grades this connection, so it carries no health reading.');

  const word = word2
    ? escapeHtml(word2)
    : '◇ ungraded';

  return (
    '<div class="chead">'
    + '<span class="clogo" aria-hidden="true">' + platformGlyph(String((conn && conn.basePlatform) || ''), 28) + '</span>'
    + '<span class="cname">' + escapeHtml(surf.name || '') + '</span>'
    + '<span class="chost">' + escapeHtml(surf.host || '') + ' · key ' + escapeHtml(String((conn && conn.platformKey) || '')) + '</span>'
    + '<span class="chealth hz ' + escapeHtml(word2 || 'ungraded') + '" title="' + escapeHtml(htip) + '">'
    + '<span class="pip ' + escapeHtml(word2 || 'ungraded') + '" aria-hidden="true"></span>' + word + '</span>'
    + '</div>'
  );
}

// A236 fix — the '@' register is for HANDLES. `conn.username` sometimes
// stores a raw channel URL (YouTube) or the account's own display name
// (Spotify), and printing either one behind '@' manufactures a handle that
// was never captured: "@Delia Marsh" and "@music.youtube.com/channel/…?si=…"
// are not handles, they are a name repeated and a source URL wearing the
// handle's punctuation. Each stored shape gets its own honest register:
//   handle  — no whitespace, no path separator            → @handle, as before
//   url     — scheme:// or a '/' path                     → the URL itself,
//                                                             tracking query
//                                                             stripped, its
//                                                             own register
//   name    — contains whitespace (a display name)         → typed "no
//                                                             handle" absence
//                                                             (the name is
//                                                             already printed
//                                                             once, above)
function _handleShape(raw) {
  const v = String(raw == null ? '' : raw).trim();
  if (!v) return { kind: 'none' };
  if (/\s/.test(v)) return { kind: 'name' };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) || v.includes('/')) {
    // Strip a query string (e.g. YouTube's `?si=` share-tracking param)
    // before this value is ever printed — never carry a tracking parameter
    // into the UI, handle or not.
    return { kind: 'url', value: v.split('?')[0] };
  }
  return { kind: 'handle', value: v };
}

function renderScope(conn) {
  // A30/B3 — a raw platform key never reaches the UI as a label. The persona
  // name is what names a persona-scoped account; the key stays in the header's
  // own `key <…>` run, where it is labelled as a key.
  // A persona and the artist it belongs to are two naming systems; printing
  // only the persona let one read as the other's attribution. Persona first,
  // artist after it, so neither name stands in for the other.
  const personaName = (conn && conn.personaName) || null;
  const accountName = (conn && conn.accountName) || null;
  const name = personaName || accountName || null;
  const owner = (personaName && accountName && personaName !== accountName) ? accountName : null;
  const shape = _handleShape(conn && conn.username);

  const who = name
    ? '<span class="sav" aria-hidden="true">' + escapeHtml(getInitials(name)) + '</span><b>' + escapeHtml(name) + '</b>'
      + (owner
        ? '<span class="sowner hz" title="' + escapeHtml(
          'This connection is scoped to the persona ' + personaName + ', which belongs to the artist ' + accountName
          + '.') + '">· ' + escapeHtml(owner) + '</span>'
        : '')
    : '<span class="nohandle hz" title="' + escapeHtml(
      'This connection is not attributed to a named account in the data this board read. Nothing is claimed about '
      + 'whose surface it is.') + '">◇ no account name</span>';

  let hand;
  if (shape.kind === 'handle') {
    hand = '<span class="hand">@' + escapeHtml(shape.value) + '</span>';
  } else if (shape.kind === 'url') {
    // optimize-16 (U8 handoff) — a raw URL is never a visible label. The
    // shared lib helper gives a readable noun; the URL itself rides the title.
    // When the helper's text would only repeat the name printed just before
    // it, the host noun ("YouTube Music channel") is shown instead.
    const lbl = accountDisplayLabel(conn && conn.username, { platform: conn && conn.basePlatform, name });
    const text = (lbl.text && lbl.text !== name) ? lbl.text : (cleanUrl(conn && conn.username) || lbl.text);
    hand = '<span class="acct-src hz" title="' + escapeHtml(
      'This connection stores a source URL, not a handle: ' + (lbl.title || shape.value)) + '">'
      + escapeHtml(text) + '</span>';
  } else if (shape.kind === 'name') {
    hand = '<span class="nohandle hz" title="' + escapeHtml(
      'This connection stores no handle distinct from the account name above — the stored value repeats it, so '
      + 'it is not printed a second time behind an ‘@’.') + '">no handle</span>';
  } else {
    hand = '<span class="nohandle hz" title="' + escapeHtml(
      'This connection stores no handle — it is an account-level source.') + '">no handle</span>';
  }

  return '<div class="scope">' + who + hand + '</div>';
}

function renderFreshLine(conn) {
  const gap = finiteNum(conn && conn.gapDays);
  const cad = finiteNum(conn && conn.cadenceDaysMedian);
  const ftip = conn && conn.lastCaptureDate
    ? 'Last captured ' + conn.lastCaptureDate + ' UTC'
      + (gap === null ? '' : ', ' + gap + ' days before this snapshot')
      + (cad !== null
        ? '. Measured median cadence ~' + cad + ' days, from ' + (conn.cadenceSource || 'an unnamed source') + '.'
        : '. ' + (conn.cadenceAbsentReason || CADENCE_ABSENT_REASON))
    : 'No capture date exists for this connection in the data this board read. That is ◇ not captured, not 0.';

  const lead = gap !== null
    ? (gap <= 0 ? 'captured <b>today</b>' : 'captured <b>' + days(gap) + ' ago</b>')
    : '<span class="na">◇ never captured</span>';

  return '<div class="cfresh hz" title="' + escapeHtml(ftip) + '">' + lead + ' · ' + cadenceText(conn) + '</div>';
}

// ── THE CARD ────────────────────────────────────────────────────────────────

/**
 * renderConnectionCard(conn, i, ctx) → the `.surf` chassis, nine blocks plus
 * the error-only disposition, in the artifact's order.
 *
 * `i` is the entry index the artifact uses for its staggered reveal; it is
 * geometry, not data.
 */
export function renderConnectionCard(conn, i, ctx) {
  if (!conn) return '';
  const health = conn.health || 'ungraded';
  // H-4 fix — the CARD'S OWN edge tint reads the display grade, not the raw
  // grade: a card graded error purely because it is overdue (no failed run on
  // record) paints the neutral 'stale' tint, never the danger one. The
  // disposition slot below still gates on the raw `health === 'error'`
  // (unchanged) — a stale card still gets its full next-action explanation,
  // it just no longer LOOKS broken before that explanation is read.
  const tint = conn.healthWord || health;
  const idx = finiteNum(i) === null ? 0 : finiteNum(i);

  return (
    '<article class="surf ' + escapeHtml(tint) + '" style="--i:' + idx + '"'
    + ' data-conn-uid="' + escapeHtml(String(conn.uid || '')) + '"'
    + ' data-conn-lane="' + escapeHtml(String(conn.lane || '')) + '">'
    + renderHead(conn)
    + renderScope(conn)
    + renderFreshLine(conn)
    + renderMeter(conn)
    // Blocks 6 + 7 — U-62's run rail and rail foot. An unfilled slot renders
    // nothing; it never draws an axis for runs it has not read.
    + '<div class="crail-slot" data-conn-rail="' + escapeHtml(String(conn.uid || '')) + '">'
    + _slot('rail', conn, idx, ctx) + '</div>'
    + '<div class="crailfoot-slot" data-conn-railfoot="' + escapeHtml(String(conn.uid || '')) + '">'
    + _slot('railFoot', conn, idx, ctx) + '</div>'
    + renderConnectionChips(conn)
    + renderCaptureActions(conn, ctx)
    // A card at error does not end on a diagnosis — it ends on a disposition.
    // Cards at ok, warn and ungraded render nothing here, which is exactly
    // what U-61's dispositionOf() returns for them.
    + (health === 'error'
      ? '<div class="cdisp-slot" data-conn-disp="' + escapeHtml(String(conn.uid || '')) + '">'
        + _slot('disposition', conn, idx, ctx) + '</div>'
      : '')
    + '</article>'
  );
}

// ── THE ABSENT CARDS (:1259-1266) — MANDATORY ───────────────────────────────

/**
 * renderAbsentSurfaceCard(surface) — a pitch-surface platform that has NO
 * connection row at all under any account.
 *
 * The elevated sketch silently omits these platforms. The port draws them,
 * because a platform that is simply not in the ledger and a platform with
 * nothing pitched on it look identical when one of them is missing from the
 * page — and the second reading is the one a viewer will make.
 */
export function renderAbsentSurfaceCard(surface) {
  if (!surface || !surface.key) return '';
  const name = String(surface.name || surface.key);
  const tip = name + ' belongs to the pitching set, but this ledger holds no connection row for it under any '
    + 'account — no freshness row, no cadence, no runs. That is ◇ not captured, not 0, and not “no submissions”. '
    + 'Nothing is claimed about what has been pitched there.';

  return (
    '<div class="absent hz" data-absent-surface="' + escapeHtml(String(surface.key)) + '" title="' + escapeHtml(tip) + '">'
    + '<div class="ahead">'
    + '<span class="plogo" aria-hidden="true">' + platformGlyph(String(surface.key), 22) + '</span>'
    + '<span class="aname">' + escapeHtml(name) + '</span>'
    + '<span class="atag">' + escapeHtml(String(surface.tag || '◇ no connection row')) + '</span>'
    + '</div>'
    + '<div class="abody">' + pr(String(surface.body || '')) + '</div>'
    + '</div>'
  );
}
