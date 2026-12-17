// screens/connections/dispositions.js — U-61 · THE COMPUTED DISPOSITION ENGINE.
//
// CONTRACT: CONNECTIONS-REFINED.html (run-start SHA, read-only in the owner's
// checkout). Anchors ported here: `VERBS` :746 · `HAND_OWNER`/`NODE_OWNER`
// :756-757 · `gapClause` :765 · `OPEN_STEP` :771 · `dispositionOf(c)` :781
// (the applemusic branch :789-810, the node branches :812-856, the hand-lane
// branches :858-901) · `DGLYPH` :901 · `plain()` :907 · `dispBlock` :912 ·
// `dispRowLine` :931.
//
// WHAT THIS UNIT IS. A card at `health === 'error'` does not end on a
// diagnosis; it ends on a DISPOSITION: one of four fixed verbs, a named owner,
// an action a person performs at a machine today, and an argument that cites
// the rows it was computed from. `dispositionOf()` returns `null` for every
// other health reading, so the block exists only where there is something to
// close.
//
// THE PROSE IS GENERATED FROM DATA; IT IS NEVER A STORED STRING. Every count,
// date, code and day-number in `action` / `foot` / `why` is read off the
// connection and its run rows at render time. The elevated sketch's eight
// hand-authored `why` strings are the defect this unit exists to replace — and
// they cannot express the legacy-key case at all.
//
// NO SYNTHESIS (L2). There is no fallback threshold, no assumed cadence, no
// invented procedure and no invented failure classification anywhere below.
// Where an input is absent the sentence SAYS SO, in the artifact's own `◇`
// vocabulary, and the disposition still closes — it just closes on what is
// actually recorded. The three places this bites hardest are called out at
// their branch:
//
//   • THRESHOLDS (D-09). `gap_days` is compared against THIS connection's own
//     warn/error days, derived from ITS OWN median cadence and from nothing
//     else. No global constant exists in this file — grep it for a day-count
//     literal and there is none. Where the median is null the clause says
//     `◇ no cadence` and states no threshold, rather than borrowing one.
//   • THE FAILURE CLASSIFICATION (branch 2). `scrape_runs.error_code` does not
//     reach the renderer (U-60's D-U60-5): the activity row carries
//     `errorMessage`. The branch-2 regex therefore runs against whichever
//     typed field the row actually carries, and the disposition NAMES which
//     one it read. Where a failed run carries neither, nothing is classified
//     and the disposition falls through to RECAPTURE saying exactly that —
//     it never claims a session failure it cannot see.
//   • THE PROCEDURE (branches 4/5/6, A24). A written guide is read from the
//     procedure register U-63 publishes (`ctx.connProcedures[uid]`). Where
//     there is none, the card says "no written procedure" and gives the
//     generic open-and-capture instruction. A plausible-sounding invented
//     runbook produces a confident, wrong capture.
//
// PURE STRING RENDERING. No DOM, no await, no window.api, no wall clock, no
// inline on* handler, and NOTHING HERE WRITES. RETIRE is bookkeeping and it is
// bookkeeping the OWNER records: this module has no mutation of any kind
// (acceptance (d) — grep for a write call returns zero).

import { escapeHtml } from '../../lib.js';
import { finiteNum } from '../../lib/typed-null.js';
import { fmtDayOffset } from '../../lib/passport-format.js';
import {
  CONNECTION_NAMES,
  CAPTURE_WINDOWS,
  CAPTURE_FIRST_FRAMING,
  surfaceOfConnection,
  CADENCE_ABSENT_REASON,
} from '../../adapters/connections-adapter.js';
import { setConnectionCardSlots } from './card.js';

// ── the fixed vocabulary (VERBS :746) ───────────────────────────────────────

/**
 * Four verbs, deliberately not free text: two cards carrying the same verb
 * carry the same meaning. Ported verbatim, definitions included — they are the
 * verb pill's own title, so the vocabulary is reachable, not folklore.
 */
export const DISPOSITION_VERBS = Object.freeze({
  repair: Object.freeze({
    key: 'REPAIR',
    def: 'Something the app itself stores for this connection is wrong, and a person corrects it in the app. '
      + 'It does not mean the platform is down and it does not mean re-running anything.',
  }),
  reauthenticate: Object.freeze({
    key: 'REAUTHENTICATE',
    def: 'The platform session this connection depends on has lapsed. A person signs in again, on the machine '
      + 'that actually holds that session — not on any other device.',
  }),
  recapture: Object.freeze({
    key: 'RECAPTURE',
    def: 'Nothing failed. The surface is simply older than this connection’s own error threshold, and a person '
      + 'opens the platform and captures it again.',
  }),
  retire: Object.freeze({
    key: 'RETIRE',
    def: 'The stored key should stop being counted as a live capture surface. This is bookkeeping: captures '
      + 'already recorded under it stay on the record and stay readable. It is never data deletion, and it is '
      + 'never done without the owner.',
  }),
});

/** DGLYPH :901 — one mark per verb, so the compact form can name it once. */
export const DISPOSITION_GLYPHS = Object.freeze({
  repair: '⚙', reauthenticate: '⇄', recapture: '↻', retire: '⊖',
});

/**
 * The seven keys EVERY disposition object carries (map §1 U-61's density
 * floor). Exported as the shape's own documentation and as the thing a test
 * asserts against, so a branch that quietly drops `ownerShort` is a failure
 * rather than a shrug.
 */
export const DISPOSITION_KEYS = Object.freeze([
  'verb', 'state', 'owner', 'ownerShort', 'action', 'foot', 'why',
]);

/**
 * D-U61-1 · THE MACHINE NAME. The artifact's NODE_OWNER is the literal
 * "<b>Studio Mac mini</b> operator"; U-60 already carries the campaign's RUL-10
 * override — the writer is named as "the currently designated writer", never as
 * a machine — and the stack's verifier greps for the literal. The owner line is
 * therefore composed from `CAPTURE_FIRST_FRAMING.writer`, which is the same
 * datum the framing block prints, rather than from a second literal here.
 */
const NODE_OWNER_HTML = '<b>' + escapeHtml(CAPTURE_FIRST_FRAMING.writer)
  + '</b> — at the owner’s Mac itself, not from this device';
const NODE_OWNER_SHORT = 'Owner’s Mac';

/**
 * D-U61-2 · THE VIEWER DEVICES. The artifact names two viewer devices inline
 * ("This Mac", "Alec’s MacBook") because its fixture holds a device roster.
 * Naming them from this file would be two invented device records, so the
 * owner line names the ROLE and appends real device names only where the
 * caller actually carries them (`ctx.viewerDevices`, U-63's team block).
 */
const HAND_OWNER_SHORT = 'Person at a viewer device';

function handOwnerHtml(ctx) {
  const names = _viewerDeviceNames(ctx);
  if (!names.length) return HAND_OWNER_SHORT + ' — this device, or another viewer device';
  return HAND_OWNER_SHORT + ' — ' + names.map((n) => '<b>' + escapeHtml(n) + '</b>').join(' or ');
}

function _viewerDeviceNames(ctx) {
  const raw = (ctx && Array.isArray(ctx.viewerDevices)) ? ctx.viewerDevices : null;
  if (!raw) return [];
  return raw
    .map((d) => (typeof d === 'string' ? d : (d && d.label) || (d && d.name) || null))
    .filter((n) => typeof n === 'string' && n.trim() !== '');
}

/**
 * OPEN_STEP :771 — how a person opens each hand-run surface. Only surfaces this
 * ledger actually holds are named; anything else falls through to the host the
 * connection already stores, rather than to an invented procedure.
 */
const OPEN_STEP = Object.freeze({
  apple: (conn) => 'Open <b>artists.apple.com</b> in the app’s capture window, switch to the <b>'
    + escapeHtml(String(conn.accountName || 'this artist'))
    + '</b> profile, and let every panel finish rendering before you confirm the run.',
  dailyplaylists: (conn) => 'Open <b>dailyplaylists.com</b> in the app’s capture window, signed in as the account '
    + 'that holds <b>' + escapeHtml(String(conn.accountName || 'this artist')) + '</b>’s submissions, let the '
    + 'submissions list finish rendering, and confirm the run.',
  groover: (conn) => 'Open <b>groover.co</b> in the app’s capture window, signed in as the account that holds <b>'
    + escapeHtml(String(conn.accountName || 'this artist')) + '</b>’s campaigns, let the campaign list finish '
    + 'rendering, and confirm the run.',
});

// ── small pure helpers ──────────────────────────────────────────────────────

const DAY_MS = 86400000;

/** midnight-UTC ms for a YYYY-MM-DD or a full ISO stamp. `null` in, null out. */
function dayMs(value) {
  if (!value) return null;
  const ms = Date.parse(String(value).slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(ms) ? ms : null;
}

/** YYYY-MM-DD, `n` days after `dateStr`. Absent in, absent out. */
function addDays(dateStr, n) {
  const base = dayMs(dateStr);
  const k = finiteNum(n);
  if (base === null || k === null) return null;
  return new Date(base + k * DAY_MS).toISOString().slice(0, 10);
}

/** The run's instant. The FULL stamp wins; `date` is already day-truncated. */
function runStamp(run) {
  if (!run || typeof run !== 'object') return null;
  return run.startedAt || run.date || run.started_at || null;
}

/** ms for a run, or `null` when it carries no parseable instant. */
function runMs(run) {
  const s = runStamp(run);
  if (!s) return null;
  const raw = String(s);
  const ms = Date.parse(raw.length <= 10 ? raw + 'T00:00:00Z' : raw);
  return Number.isFinite(ms) ? ms : null;
}

/** The run's day, for the artifact's own `.slice(0,10)` date prose. */
function runDay(run) {
  const s = runStamp(run);
  return s ? String(s).slice(0, 10) : null;
}

function runsOf(conn) {
  return (conn && Array.isArray(conn.runs)) ? conn.runs.filter(Boolean) : [];
}

/**
 * Newest / oldest, computed rather than read positionally.
 *
 * The artifact reads `runs[0]` and `runs[runs.length-1]` with NO SORT ANYWHERE
 * — unguarded there, and U-62's adapter guarantees the order for the rail. This
 * engine does not depend on that guarantee holding for whatever list a caller
 * hands it: the extremes are derived from the parsed instants, and a run with
 * no instant is excluded from the extremes rather than silently becoming one.
 */
function extremes(runs) {
  let newest = null;
  let oldest = null;
  for (const r of runs) {
    const ms = runMs(r);
    if (ms === null) continue;
    if (newest === null || ms > newest.ms) newest = { ms, run: r };
    if (oldest === null || ms < oldest.ms) oldest = { ms, run: r };
  }
  return { newest: newest && newest.run, oldest: oldest && oldest.run };
}

/** The human name for a stored platform key. Never the raw key alone (A30). */
function platformName(base) {
  const b = String(base || '');
  return CONNECTION_NAMES[b] || b || 'this platform';
}

function surfaceOf(conn) {
  return surfaceOfConnection(conn && conn.basePlatform);
}

/**
 * The failure classification, and WHERE IT CAME FROM.
 *
 * `scrape_runs.error_code` does not reach the renderer (D-U60-5), so a failed
 * run may carry a stored code, a free-text message, or neither. Each failed run
 * contributes at most one token, and the SOURCE of every token is carried with
 * it so no sentence can print message prose under `error_code`'s name.
 *
 * `typed:false` means nothing on any failed row classifies it — which is a real
 * state, and the reason branch 2 must not fire on it.
 */
function classifyOneFailure(f) {
  if (!f || typeof f !== 'object') return null;
  const code = f.errorCode != null && String(f.errorCode) !== ''
    ? String(f.errorCode)
    : (f.error_code != null && String(f.error_code) !== '' ? String(f.error_code) : null);
  if (code !== null) return { token: code, source: 'error_code' };
  if (f.errorMessage != null && String(f.errorMessage).trim() !== '') {
    return { token: String(f.errorMessage).trim(), source: 'the run’s error message text' };
  }
  return null;
}

function classifyFailures(fails) {
  const classified = fails.map(classifyOneFailure).filter(Boolean);
  const tokens = classified.map((c) => c.token).filter((t, i, all) => all.indexOf(t) === i);
  const sources = classified.map((c) => c.source).filter((s, i, all) => all.indexOf(s) === i);
  return {
    tokens,
    sources,
    source: sources.length ? sources.join(' and ') : null,
    typed: tokens.length > 0,
    // The artifact's own regex, widened to case-insensitive for the one field
    // that is prose rather than a stored constant. The observed codes
    // (INSTAGRAM_AUTH_REQUIRED, …) are uppercase, so this changes nothing for
    // a real code and only lets a stored message be read at all.
    auth: tokens.some((t) => /AUTH|LOGIN|SESSION/i.test(t)),
  };
}

function joinTokens(tokens) {
  return tokens.join(', ');
}

/** How the capture date for this connection was recorded, named not implied. */
function captureSourceLabel(conn) {
  const s = conn && conn.captureDateSource;
  if (s === 'connection_freshness') return 'the capture freshness record';
  if (s === 'daily_snapshots') return 'the daily snapshot lane rather than from a capture entry';
  return null;
}

/**
 * gapClause :765 — the sentence every disposition repeats verbatim.
 *
 * D-09, in full. The threshold is THIS connection's own, derived from ITS OWN
 * median cadence; where the median is absent the clause states `◇ no cadence`
 * and asserts NO day-count. There is no global constant to fall back on and
 * none is introduced here.
 */
function gapClause(conn) {
  const date = conn && conn.lastCaptureDate;
  const gap = finiteNum(conn && conn.gapDays);
  const th = (conn && conn.healthThresholds) || null;
  const errDays = th ? finiteNum(th.errorDays) : null;
  const median = finiteNum(conn && conn.cadenceDaysMedian);

  if (!date) {
    return 'No capture has ever landed for this connection, so there is no last-capture date and no gap to '
      + 'state — that is ◇ not captured, not a gap of 0.';
  }

  const head = gap === null
    ? 'Last capture ' + date + ' UTC; the gap to this snapshot is not measurable here'
    : 'Last capture ' + date + ' UTC, ' + gap + 'd before this snapshot';

  if (errDays !== null) {
    const from = median !== null
      ? ', derived from this connection’s own median cadence of ~' + median + 'd'
        + (captureSourceLabel(conn) ? ' (' + captureSourceLabel(conn) + ')' : '')
      : ' (derived from this connection’s own cadence)';
    return head + ', against this connection’s own error threshold of ≥' + errDays + 'd' + from + '.';
  }
  // optimize-16 (item 55) — the board graded it against its lane's default;
  // say which, instead of "no cadence" beside a cadence-made grade.
  const g = (conn && conn.gradeCadence) || null;
  if (g && finiteNum(g.days) !== null) {
    return head + ', against the ' + g.days + '-day default for its lane (no schedule of its own is set).';
  }
  return head + '. ◇ no cadence is recorded for this connection, so it states no warn or error day-count and '
    + 'none is assumed: ' + CADENCE_ABSENT_REASON;
}

/** The compact threshold fact the foot line carries, or its honest absence. */
function gapFoot(conn) {
  const gap = finiteNum(conn && conn.gapDays);
  const th = (conn && conn.healthThresholds) || null;
  const errDays = th ? finiteNum(th.errorDays) : null;
  const g = (conn && conn.gradeCadence) || null;
  if (errDays === null && g && finiteNum(g.days) !== null) {
    return (gap === null ? '◇ no gap' : gap + 'd') + ' vs the ' + g.days + '-day default';
  }
  if (gap === null && errDays === null) return '◇ no gap · ◇ no cadence';
  if (errDays === null) return gap + 'd · ◇ no cadence, no threshold stated';
  if (gap === null) return '◇ no gap · error ≥' + errDays + 'd';
  return gap + 'd vs error ≥' + errDays + 'd';
}

/** The written procedure for this connection, from U-63's register. */
function guideFor(conn, ctx) {
  const uid = conn && conn.uid;
  const reg = ctx && ctx.connProcedures;
  if (!uid || !reg || typeof reg !== 'object') return null;
  const g = reg[uid];
  if (!g || typeof g !== 'object' || !Array.isArray(g.steps) || g.steps.length === 0) return null;
  return g;
}

/** Every connection on the board, keyed by uid — the branch-1 cross-lookup. */
function byUidFrom(ctx) {
  const board = (ctx && ctx.connectionsBoard) || ctx;
  const list = (board && Array.isArray(board.connections)) ? board.connections : [];
  const map = Object.create(null);
  for (const c of list) if (c && c.uid) map[c.uid] = c;
  return map;
}

// ── dispositionOf() :781 — the engine ───────────────────────────────────────

/**
 * dispositionOf(conn, ctx) → { verb, state, owner, ownerShort, action, foot, why } | null
 *
 * `null` unless `conn.health === 'error'` — the artifact's first line, and the
 * reason `ok`, `warn` and the port's fourth `ungraded` reading render nothing.
 * A connection that cannot be graded has not been found wanting; it has not
 * been graded, and closing it would be a claim.
 *
 * `owner` and `action` are composed HTML (values escaped at composition);
 * `why` and `state` are plain text and are escaped once by the renderer.
 */
export function dispositionOf(conn, ctx) {
  if (!conn || typeof conn !== 'object') return null;
  if (conn.health !== 'error') return null;

  const surf = surfaceOf(conn);
  const name = escapeHtml(String(conn.accountName || conn.accountId || 'this account'));

  // ── BRANCH 1 · the legacy `applemusic` key — bookkeeping, not capture ─────
  // The ledger still holds this key alongside a separate `apple` key. The
  // recommendation is RETIRE; the decision is the owner's and has not been
  // made. This block STATES a recommendation — it does not take it, and this
  // module has no control that could.
  if (conn.basePlatform === 'applemusic') {
    const live = byUidFrom(ctx)[String(conn.accountName || conn.accountId) + '·apple'] || null;
    let liveClause;
    if (live) {
      const liveGap = finiteNum(live.gapDays);
      const liveHealth = live.health || 'ungraded';
      liveClause = 'The <b>apple</b> key for this account was last captured <b>'
        + escapeHtml(String(live.lastCaptureDate || '◇ never')) + '</b> UTC'
        + (liveGap === null ? '' : ', ' + liveGap + 'd before this snapshot')
        + ', and is at <b>' + escapeHtml(liveHealth) + '</b>'
        + (liveHealth === 'ok'
          ? ' — it is the key actually carrying Apple Music here.'
          : ' — retiring the legacy key does not fix that; it stops a second, dead key being counted as a '
            + 'surface awaiting capture.');
    } else {
      liveClause = 'No <b>apple</b> key is stored for this account in this ledger, so nothing is claimed about '
        + 'what supersedes this one.';
    }
    const src = captureSourceLabel(conn);
    return {
      verb: 'retire',
      state: 'recommended · awaiting owner confirmation',
      owner: '<b>Owner ruling</b> — no device action <span class="na">(this device holds no retire control)</span>',
      ownerShort: 'Owner ruling',
      action: 'Confirm that <b>apple</b> is the live Apple Music surface for <b>' + name + '</b>, then record the '
        + 'ruling that retires the legacy <b>applemusic</b> key. ' + liveClause,
      foot: 'bookkeeping only · historic captures stay on the record · <b>not done</b> until the owner confirms',
      why: 'Retiring is bookkeeping, not deletion. Every capture already stored under the applemusic key stays on '
        + 'the record and stays readable; what changes is that the key stops being counted as a surface awaiting '
        + 'capture, and stops reporting error for a gap nobody intends to close. '
        + 'Nothing has been retired. This block states a recommendation and the owner has not confirmed it, so the '
        + 'connection is still counted, still at error'
        + (finiteNum(conn.gapDays) === null ? '' : ', and still ' + finiteNum(conn.gapDays) + 'd behind') + '. '
        + (src
          ? 'The date shown for it comes from ' + src + '.'
          : 'No capture date is recorded for it at all — that is not-captured, not zero.'),
    };
  }

  // ── BRANCHES 2 + 3 · collector-node connections ──────────────────────────
  // Read from the stored runs, never hand-assigned.
  if (conn.lane === 'node') {
    const runs = runsOf(conn);
    const fails = runs.filter((r) => r && r.status === 'failed');
    const cls = classifyFailures(fails);
    const who = conn.username ? '@' + String(conn.username) : platformName(conn.basePlatform);
    const plat = platformName(conn.basePlatform);
    const horizon = conn.runHorizon || null;

    // ── BRANCH 2 · a lapsed session, and the rows say so ───────────────────
    if (cls.auth) {
      const ext = extremes(fails);
      const firstDay = ext.oldest ? runDay(ext.oldest) : null;
      const lastDay = ext.newest ? runDay(ext.newest) : null;
      const span = (firstDay && lastDay)
        ? ', from ' + firstDay + ' through ' + lastDay
        : ' (no run row carries a readable timestamp, so no date range is claimed)';
      return {
        verb: 'reauthenticate',
        state: 'blocked here · only the owner’s Mac can do it',
        owner: NODE_OWNER_HTML,
        ownerShort: NODE_OWNER_SHORT,
        action: 'On the owner’s Mac, open the artist’s accounts and history (Roster › Edit…), choose '
          + '<b>Sign in</b> on <b>' + escapeHtml(plat) + '</b> and sign in again as <b>' + escapeHtml(who)
          + '</b>, then let that Mac run its next sweep as normal. '
          + 'Nothing on this device can do it: no session, no credential field, no retry.',
        foot: fails.length + '/' + runs.length + ' runs <b>' + escapeHtml(joinTokens(cls.tokens))
          + '</b> · no session and no retry on this device',
        why: fails.length + ' of the ' + runs.length + ' stored runs carry ' + joinTokens(cls.tokens) + span + '. '
          + 'That classification is read from ' + cls.source + '. '
          + 'The run window is ' + runs.length + ' rows deep'
          + (horizon && horizon.exhausted
            ? ' and it is cut off at the read horizon, so the first occurrence sits outside what this device holds '
              + 'and is not claimed here. '
            : ', so nothing is claimed about runs older than the rows this device holds. ')
          + gapClause(conn) + ' Until someone signs in on the owner’s Mac, every further run fails the same way — this is '
          + 'the one connection on the page where waiting changes nothing. The sign-in has to happen at the '
          + 'machine that holds the session, not from here.',
      };
    }

    // ── BRANCH 3 · node lane, nothing classifies as a session failure ──────
    // Three honest readings, and the artifact draws only the first: no failing
    // rows at all; failing rows that carry no classification; failing rows
    // classified as something OTHER than a session failure. Printing "◇ no
    // failing run rows" over either of the last two would be a lie about the
    // rail directly above it (D-U61-3).
    let failFoot;
    let failClause;
    if (fails.length === 0) {
      failFoot = '◇ no failing run rows';
      failClause = 'No run row for this connection carries a failure, so nothing here is claimed to have broken. '
        + 'What is stated is the gap. ';
    } else if (!cls.typed) {
      failFoot = fails.length + ' failed run' + (fails.length > 1 ? 's' : '') + ' · ◇ no stored classification';
      failClause = fails.length + ' of the ' + runs.length + ' stored runs failed, and not one of them carries a '
        + 'stored error code or an error message. Nothing classifies them, so nothing is claimed about why they '
        + 'failed — in particular, a lapsed session is NOT claimed. What is stated is the gap. ';
    } else {
      failFoot = fails.length + '/' + runs.length + ' runs <b>' + escapeHtml(joinTokens(cls.tokens))
        + '</b> · not a session failure';
      failClause = fails.length + ' of the ' + runs.length + ' stored runs carry ' + joinTokens(cls.tokens)
        + ', read from ' + cls.source + '. None of them names an authentication, login or session failure, so '
        + 'signing in again is not what this closes. What is stated is the gap. ';
    }
    return {
      verb: 'recapture',
      state: 'owner’s Mac only · not actionable on this device',
      owner: NODE_OWNER_HTML,
      ownerShort: NODE_OWNER_SHORT,
      action: 'Keep the app open on the owner’s Mac so its next scheduled sweep reads <b>' + escapeHtml(plat)
        + '</b> for <b>' + name + '</b> again.',
      foot: failFoot + ' · ' + gapFoot(conn) + ' · social sweep lane',
      why: failClause + gapClause(conn) + ' This lane is a synced mirror on this device and carries no controls, '
        + 'so the action belongs to whoever is at the owner’s Mac.',
    };
  }

  // ── BRANCHES 4 + 5 + 6 · hand-run lanes (for-Artists and pitching) ───────
  // These are the errors a person on this device can actually close.
  const guide = guideFor(conn, ctx);
  const win = CAPTURE_WINDOWS[String(conn.basePlatform || '')] || null;
  const gap = finiteNum(conn.gapDays);
  let action;

  if (guide) {
    // ── BRANCH 4 · a written procedure exists, on this card ────────────────
    const left = (win && gap !== null) ? win.days - gap : null;
    const closes = win ? addDays(conn.lastCaptureDate, win.days) : null;
    action = 'Run the ' + guide.steps.length + '-step <b>' + escapeHtml(surf.name) + '</b> procedure on this card '
      + 'for <b>' + name + '</b>, start to finish.';
    if (win && left !== null && closes) {
      action += left > 0
        ? ' <b>' + left + '</b> of the ' + win.days + '-day audience window remain — it closes <b>'
          + escapeHtml(closes) + '</b> UTC, after which each further day of ' + escapeHtml(win.what)
          + ' drops out of the dashboard permanently.'
        : ' The ' + win.days + '-day window closed ' + escapeHtml(closes) + ' UTC, ' + fmtDayOffset(-Math.abs(left))
          + '; those days cannot be captured later, but everything inside the last ' + win.days
          + ' days is still there to take.';
    } else if (win) {
      action += ' ' + escapeHtml(surf.name) + ' publishes a rolling ' + win.days + '-day window, but this '
        + 'connection has no measurable gap, so how much of it remains is not stated.';
    }
  } else if (OPEN_STEP[String(conn.basePlatform || '')]) {
    // ── BRANCH 5 · a templated open-and-capture instruction for this host ──
    action = OPEN_STEP[String(conn.basePlatform)](conn);
  } else {
    // ── BRANCH 6 · neither. A24 — the procedure is NOT invented. ───────────
    action = 'Open <b>' + escapeHtml(surf.host) + '</b> in the app’s capture window, signed in as the account that '
      + 'holds <b>' + name + '</b>’s data, let the page finish rendering, and confirm the run.';
  }

  // `histClause` — the rule that makes the hand lanes honest. For a hand
  // capture, ZERO run rows is the EXPECTED state: a capture writes a freshness
  // row and never a run row. A port that reads "0 runs" as "broken" inverts the
  // meaning of the whole lane.
  const runs = runsOf(conn);
  const fails = runs.filter((r) => r && r.status === 'failed');
  const cls = classifyFailures(fails);
  const newestFail = extremes(fails).newest;
  const newestFailDay = newestFail ? runDay(newestFail) : null;

  let histClause;
  if (fails.length) {
    histClause = ' The ' + fails.length + ' failed run' + (fails.length > 1 ? 's' : '') + ' on this rail carry '
      + (cls.typed ? joinTokens(cls.tokens) + ' (read from ' + cls.source + ')' : 'no stored classification')
      + (newestFailDay ? ', newest ' + newestFailDay : '')
      + ' — from before this surface moved to hand capture. Those rows are history, not the thing this '
      + 'disposition closes.';
  } else {
    histClause = ' There are no run rows to fail here: a hand capture leaves a freshness row and never a run row, '
      + 'so ◇ no runs is the expected state, not a second failure.';
  }

  const histFoot = fails.length
    ? fails.length + ' failed run' + (fails.length > 1 ? 's' : '')
      + (cls.typed ? ' <b>' + escapeHtml(joinTokens(cls.tokens)) + '</b>' : ' <b>◇ no stored classification</b>')
      + ' · history'
    : '◇ no run rows · nothing failed';

  return {
    verb: 'recapture',
    state: guide ? 'procedure written · on this card' : 'no written procedure · open and capture',
    owner: handOwnerHtml(ctx),
    ownerShort: HAND_OWNER_SHORT,
    action,
    foot: histFoot + ' · ' + gapFoot(conn),
    why: 'Nothing on this connection is reported as broken; it is stale. ' + gapClause(conn) + histClause
      + (win
        ? ' ' + surf.name + ' publishes a rolling ' + win.days + '-day window, so this one has a deadline the '
          + 'others do not.'
        : ' The app records no retention window for ' + surf.name + ', so whether anything has already aged out '
          + 'of that dashboard is unknown and is not claimed either way.')
      + (guide
        ? ''
        : ' No capture procedure has been written for this surface yet — the card says so above rather than '
          + 'printing a plausible-sounding guess, because a wrong procedure produces a confident, wrong capture.'),
  };
}

// ── the rendered forms ──────────────────────────────────────────────────────

/**
 * plain() :907 — `action` and `owner` are composed HTML; a title attribute is
 * plain text, so tags come out and the four entities `escapeHtml` introduced go
 * back to their characters before the whole string is escaped exactly once.
 */
export function plainText(html) {
  return String(html == null ? '' : html)
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * dispBlock :912 — the card slot. `(conn, i, ctx) => htmlString`.
 *
 * Renders NOTHING for a connection that carries no disposition, which is every
 * connection not at error. An empty string is the honest output; a "healthy"
 * badge would be a claim the grade does not make.
 */
export function renderDispositionBlock(conn, i, ctx) {
  const d = dispositionOf(conn, ctx);
  if (!d) return '';
  const verb = DISPOSITION_VERBS[d.verb];
  return (
    '<div class="disp">'
    + '<div class="dhead">'
    + '<span class="dk">disposition</span>'
    + '<span class="dverb hz ' + escapeHtml(d.verb) + '" title="' + escapeHtml(verb.def) + '">'
    + escapeHtml(verb.key) + '</span>'
    + '<span class="dstate">' + escapeHtml(d.state) + '</span>'
    + '</div>'
    + '<div class="dline"><span class="dl">owner</span><span class="dt">' + d.owner + '</span></div>'
    + '<div class="dline"><span class="dl">next action</span><span class="dt">' + d.action + '</span></div>'
    + '<div class="dwhy hz" title="' + escapeHtml(d.why) + '">' + d.foot + '</div>'
    + '</div>'
  );
}

/**
 * dispRowLine :931 — the compact form for U-63's node list. A row there is not
 * a card and cannot carry the block, but an error row must still close: same
 * verb, same owner, same action — the action and the argument on hover, because
 * a one-line row cannot print two sentences without becoming a card.
 */
export function renderDispositionRowLine(conn, ctx) {
  const d = dispositionOf(conn, ctx);
  if (!d) return '';
  const verb = DISPOSITION_VERBS[d.verb];
  const tip = 'Disposition ' + verb.key + ' — ' + d.state + '. Owner: ' + plainText(d.owner)
    + '. Next action: ' + plainText(d.action) + ' ' + d.why;
  return (
    '<span class="ndisp hz" title="' + escapeHtml(tip) + '">'
    + DISPOSITION_GLYPHS[d.verb] + ' <b>' + escapeHtml(verb.key) + '</b> · '
    + escapeHtml(d.ownerShort) + ' · ' + escapeHtml(d.state) + '</span>'
  );
}

/**
 * The per-verb tally U-63's dispositions register prints.
 *
 * Every one of the four verbs is always a key, so a verb nobody carries prints
 * a COUNTED ZERO — "no connection in this ledger carries it right now — that is
 * a counted 0, not ◇ not-captured". `graded` and `ungraded` are carried beside
 * it so the register can say what the tally is a tally OF: a board where half
 * the rows cannot be graded has not been shown to be half healthy.
 */
export function dispositionCounts(connections, ctx) {
  const counts = { repair: 0, reauthenticate: 0, recapture: 0, retire: 0 };
  let withDisposition = 0;
  let graded = 0;
  let ungraded = 0;
  const list = Array.isArray(connections) ? connections : [];
  for (const c of list) {
    if (!c) continue;
    if (c.health == null) ungraded += 1; else graded += 1;
    const d = dispositionOf(c, ctx);
    if (!d) continue;
    counts[d.verb] += 1;
    withDisposition += 1;
  }
  return {
    counts,
    total: list.length,
    withDisposition,
    graded,
    ungraded,
    verbs: Object.keys(counts),
  };
}

// ── the hookup ──────────────────────────────────────────────────────────────
// One call, at import time, filling exactly the ONE slot this unit owns. The
// `rail`/`railFoot` keys are NOT passed, so U-62's registration is untouched in
// either direction (`setConnectionCardSlots` only writes keys the caller
// actually supplied). Until `screens/connections/index.js` (U-60's file)
// imports this module, the chassis renders an empty `.cdisp-slot` — the honest
// output, not a broken one.
setConnectionCardSlots({ disposition: renderDispositionBlock });

/** Re-registration door, for a test that swapped the slot table out. */
export function installDispositionSlot() {
  return setConnectionCardSlots({ disposition: renderDispositionBlock });
}
