// screens/today/widgets/account-card.js — U-24 · Accounts / charts batch.
//
// PORTED FROM TODAY-REFINED.html:3478-3536 (`WIDGETS['account-card']`), the
// renderers at :4614-4700 (`accountCardHTML`, `gapSpark`) and the B12 budget
// block at :4614-4621. The account model helpers this file exports are the port
// of :2597-2634 (`cadence`, `gapLimit`, `silentDays`, `isSilent`, `clipSeries`,
// `windowDelta`, `WINDOWS`, `winLabel`) and :2644-2656 (`linePath`).
//
// ── WHY THE SHARED MODEL LIVES HERE ────────────────────────────────────────
//
// Three templates in this batch draw the SAME thing — one account's follower
// CAPTURE SERIES: this card, `metric-chart` and `follower-mix`. The artifact
// gives them one `ACCOUNTS` table and one set of cadence/window helpers, and two
// copies of that arithmetic would be two definitions of "silent" and two
// definitions of "a window with one capture". So the model is built once, here,
// and the siblings import it — the same precedent `movement.js` set when it
// imported `latest-posts.js`'s post lane rather than opening a second one.
//
// ── WHAT AN ACCOUNT IS, AND WHAT IT IS NOT ─────────────────────────────────
//
// An ACCOUNT here is one COMPOUND PLATFORM KEY (`instagram`, `instagram_2`),
// which is what this product calls the thing the artifact calls an account:
// a persona's presence on one platform. Compound keys are never collapsed.
//
// ONLY FOLLOWERS HAVE A PER-ACCOUNT CAPTURE SERIES in this dataset. The roster
// is built from `followerSeries.points` — literal `daily_snapshots` rows with
// their real snapshot dates — so a platform whose captures record MONTHLY
// LISTENERS rather than followers (Spotify) contributes no account and is named
// in `excluded` with that reason, never folded in under a followers label. That
// is also why every other metric chip on `metric-chart` is disabled rather than
// drawn from a substitute.
//
// ── RECORDED DEVIATIONS (L1) ───────────────────────────────────────────────
//
// D-U24-1 · `cfgDefault().account` is `null`, not the workspace's first account.
//   The artifact can name `max-instagram` because its roster is a synchronous
//   constant; here the roster is a read, and `cfgDefault()` is synchronous by
//   contract. A card that landed pre-pointed at an account the owner did not
//   choose would also contradict the artifact's own reason for keeping this
//   template out of the default board ("an account card is a personal pick").
//   So a fresh instance renders the artifact's OWN no-selection state.
// D-U24-2 · the artifact's `a.alt` ("second persona on this platform", drawn
//   dashed) is DERIVED here rather than stored: within one base platform, the
//   accounts after the first — ordered by compound key, which is the order the
//   store assigned them — are `alt`. It is a disambiguation of two lines that
//   share a colour, not a datum, and it is stated as that in the note.
// D-U24-3 · platform colour comes from the app's `--pf-*` PAINT token
//   (`platformPaintVar`) rather than the artifact's private brand-hex table, so
//   a line and its legend swatch agree with every other chart in this product
//   and survive both themes. The artifact's rule that COLOUR NAMES THE PLATFORM
//   and the DASH NAMES THE PERSONA is preserved exactly.
//
// No DOM write from `render()`, no `await` in `render()`, no `window.api` in
// this file, no wall clock, no inline `on*`.

import { registerWidget } from '../board.js';
import { activeWorkspaceName, activeWorkspaceId } from '../workspace.js';
import { absentHere, absentNote, noData } from '../../../components/absence.js';
import { platformPaintVar } from '../../../components/platform.js';
import { escapeHtml, getPlatformMeta, cleanHandle } from '../../../lib.js';
import { exact, dsp, nw } from '../../../adapters/_shared/format.js';
import {
  datasetDate, dnum, daysBetween, clipSeries as clipByWindow,
} from '../../../adapters/_shared/dataset-clock.js';
import { loadTrendsVM } from '../../../adapters/trends-adapter.js';
import { loadDashboardVM } from '../../../adapters/dashboard-adapter.js';
import { loadPersonasVM } from '../../../adapters/personas-adapter.js';

export function ws() { return activeWorkspaceName() || 'this workspace'; }

// ── THE WINDOW VOCABULARY (artifact :2611-2615) ─────────────────────────────
export const WINDOWS = Object.freeze([
  { v: '30', lbl: '30 days' }, { v: '90', lbl: '90 days' },
  { v: '365', lbl: '12 months' }, { v: 'all', lbl: 'all captures' },
]);

/**
 * THE WINDOW KNOB'S LABEL — artifact :3522 and :3641, both `'Window · from
 * 2026-08-13'`.
 *
 * The anchor date is deliberately IN THE LABEL: "30 days" is not a period until
 * the reader knows which day it counts back from, and in this product that day
 * is the CAPTURE SET's date, not today's — a board opened a week after the last
 * capture would otherwise read its windows a week wrong. The artifact could
 * hardcode its one demo date; here it is the live `datasetDate()`.
 *
 * `null` dataset date (nothing read yet) falls back to the bare word rather
 * than naming a day nothing was captured on. `knob.label` is allowed to be a
 * function of `(cfg, item)` (`cfg-sheet.js:81`), which is what lets this be a
 * read at all — a module-load constant would freeze the unseeded value.
 */
export function windowKnobLabel() {
  const ds = datasetDate();
  return ds ? 'Window · from ' + ds : 'Window';
}
export function winLabel(v) {
  for (let i = 0; i < WINDOWS.length; i += 1) if (WINDOWS[i].v === v) return WINDOWS[i].lbl;
  return String(v == null ? '' : v);
}

// ── ONE ACCOUNT'S OWN CADENCE (artifact :2597-2609) ─────────────────────────
// Measured from its own capture history, never a global constant.
export function cadence(a) {
  const iv = [];
  const s = (a && a.series) || [];
  for (let i = 1; i < s.length; i += 1) iv.push(daysBetween(s[i - 1][0], s[i][0]));
  if (!iv.length) return 30;
  iv.sort((x, y) => x - y);
  return iv[Math.floor(iv.length / 2)] || 30;
}
// A BREAK, not a bridge: two captures further apart than 1.8x this account's own
// median cadence (floor 45 days) did not observe what happened between them.
export function gapLimit(a) { return Math.max(45, Math.round(cadence(a) * 1.8)); }
export function lastCap(a) { return a.series[a.series.length - 1]; }
export function silentDays(a) {
  const ds = datasetDate();
  return ds ? daysBetween(lastCap(a)[0], ds) : 0;
}
export function isSilent(a) { return !!datasetDate() && silentDays(a) > gapLimit(a); }

export function accHandle(a) { return (a && a.handle) || 'no handle captured'; }
export function accName(a) {
  return (a && a.persona ? a.persona + ' · ' : '') + getPlatformMeta(a.plat).name;
}

// Clipping is BY DATE against the dataset date, never by point count — a 90-day
// window that happens to contain one capture contains one capture.
export function clipAccount(a, win) {
  const r = clipByWindow(a.series, win);
  return r.ok ? r.points : [];
}

// Three typed outcomes, never collapsed into one number:
//   'delta' — two or more captures in the window, so a change is measurable
//   'thin'  — captures exist but fewer than two fall inside the window
//   'none'  — no capture falls inside the window at all (FILTERED, not zero)
export function windowDelta(a, win) {
  const s = clipAccount(a, win);
  if (!s.length) return { kind: 'none', last: lastCap(a) };
  if (s.length < 2) return { kind: 'thin', only: s[0], last: lastCap(a) };
  return {
    kind: 'delta', change: s[s.length - 1][1] - s[0][1],
    from: s[0], to: s[s.length - 1], pts: s.length,
  };
}

// The gap-aware path builder (artifact :2644-2656). A stretch longer than the
// series' own gap limit starts a NEW subpath — nothing is ever drawn across a
// silence.
export function linePath(series, gapLim, x, y) {
  let d = '';
  let prev = null;
  const pts = [];
  for (let i = 0; i < series.length; i += 1) {
    const p = series[i];
    const px = x(dnum(p[0]));
    const py = y(p[1]);
    const brk = prev === null || daysBetween(prev[0], p[0]) > gapLim;
    d += (brk ? 'M' : 'L') + px.toFixed(1) + ' ' + py.toFixed(1) + ' ';
    pts.push([px, py, p]);
    prev = p;
  }
  return { d: d.trim(), pts };
}

// ── THE READ ────────────────────────────────────────────────────────────────
//
// FR-7's seam: an OPTIONAL `load(cfg, api)` on the template, run by the board's
// own lane, calling EXISTING adapters. `api` is the load SCOPE, never the bridge.
//
// The window is deliberately the whole captured history rather than the cfg's
// own window: `cfg.window` is a CLIPPING of a series this card already holds, so
// reading a narrow window would make "all captures" unanswerable and would make
// `windowDelta`'s 'none' outcome ("captures exist, none in this window") a lie —
// it could not tell that case from "nothing was ever captured".
export const HISTORY_DAYS = 3650;

function seriesOf(p) {
  const fs = p && p.followerSeries;
  const pts = fs && Array.isArray(fs.points) ? fs.points : [];
  return pts
    .filter((pt) => pt && pt.date && pt.value != null && Number.isFinite(Number(pt.value)))
    .map((pt) => [String(pt.date), Number(pt.value)])
    .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
}

/**
 * loadAccountModel(api) → { accounts, excluded, artist }
 *
 * accounts: [{ id, platformKey, plat, handle, persona, artist, src, alt, series }]
 *   `series` is [[iso, followers], …], ascending, every entry a real capture.
 * excluded: [{ label, reason }] — read but not admitted, named rather than
 *   dropped, because a roster that silently omits half the connections would
 *   make every "N of M accounts" line on this batch's faces false.
 */
export async function loadAccountModel(api) {
  const accountId = (api && api.accountId) || null;
  if (!accountId) return { accounts: [], excluded: [], artist: (api && api.workspaceName) || null };

  const [trends, dash, personas] = await Promise.all([
    loadTrendsVM(accountId, { rangeDays: HISTORY_DAYS }),
    /* DEFENSIVE, deliberately (D-U24-13). `loadDashboardVM` fans out past the
       platform cards — anomalies, recent posts — and this card needs exactly one
       field off it: `followersSource`, the provenance the pill is built from. A
       failure in any of those other legs must not cost this card its whole
       reading, and the persona roster carries the SAME provenance field off the
       same latest snapshot, so the fallback below is a second route to one fact,
       not a second source of truth. */
    loadDashboardVM(accountId).catch(() => null),
    loadPersonasVM(accountId),
  ]);

  // platformKey → persona name, and platformKey → that persona's own record of
  // the follower provenance. Personas are a SOCIAL-ONLY grouping, which is
  // exactly the register this roster is in.
  const personaOf = Object.create(null);
  const srcOf = Object.create(null);
  const list = (personas && Array.isArray(personas.personas)) ? personas.personas : [];
  for (const p of list) {
    for (const pl of (p.platforms || [])) {
      if (!pl || !pl.platformKey) continue;
      personaOf[pl.platformKey] = p.name;
      if (pl.followersSource) srcOf[pl.platformKey] = pl.followersSource;
    }
  }
  // platformKey → follower provenance, from the dashboard's own cards.
  const cardOf = Object.create(null);
  const cards = (dash && Array.isArray(dash.platformCards)) ? dash.platformCards : [];
  for (const c of cards) if (c && c.platform) cardOf[c.platform] = c;

  const artist = (dash && dash.artist && dash.artist.name)
    || (trends && trends.artist && trends.artist.name)
    || (api && api.workspaceName) || null;

  const accounts = [];
  const excluded = [];
  const platforms = (trends && Array.isArray(trends.platforms)) ? trends.platforms : [];
  for (const p of platforms) {
    const series = seriesOf(p);
    const card = cardOf[p.platformKey] || null;
    const label = p.label || (card && card.label) || p.platformKey;
    if (!series.length) {
      excluded.push({
        label,
        reason: (p.listenerSeries && p.listenerSeries.points && p.listenerSeries.points.length)
          ? 'this platform reports monthly listeners rather than followers, and a listener count is '
            + 'not a follower count'
          : 'no follower capture has been recorded for it yet',
      });
      continue;
    }
    accounts.push({
      id: p.platformKey,
      platformKey: p.platformKey,
      plat: p.basePlatform || p.platformKey,
      handle: cleanHandle(p.username || (card && card.username) || '') || label,
      persona: personaOf[p.platformKey] || null,
      artist,
      src: (card && card.followersSource) || srcOf[p.platformKey] || null,
      alt: false,
      series,
      // D18: dates of captures whose number a person corrected (Metric's pencil mark).
      correctedDates: ((p.followerSeries && p.followerSeries.points) || [])
        .filter((pt) => pt && pt.corrected === true && pt.date).map((pt) => String(pt.date)),
    });
  }

  // D-U24-2 · the second and later accounts on one base platform are `alt`.
  accounts.sort((a, b) => (a.platformKey < b.platformKey ? -1 : a.platformKey > b.platformKey ? 1 : 0));
  const seen = Object.create(null);
  for (const a of accounts) {
    if (seen[a.plat]) a.alt = true;
    seen[a.plat] = true;
  }
  return { accounts, excluded, artist };
}

// ── THE PER-INSTANCE CACHE ──────────────────────────────────────────────────
//
// `wheadHTML`/`defStr` hand `title`/`kicker`/`note`/`stamp` only `(cfg, item)`,
// and `cfgSchema[].options()` is synchronous — so the head and the knob roster
// read the instance's own reading back out of here. Every entry is keyed by
// WORKSPACE as well as by instance id: `iid`s are per-board counters, so
// `account-card#1` exists in two workspaces and a workspace-blind cache would
// paint one artist's handle over another's card.
const MODEL = Object.create(null);
let ROSTER = null;

export function rememberModel(iid, model) {
  if (!iid) return model;
  MODEL[iid] = { wsId: activeWorkspaceId() || null, model };
  ROSTER = { wsId: activeWorkspaceId() || null, model };
  return model;
}
export function modelOf(item) {
  const iid = item && item.iid;
  const entry = iid ? MODEL[iid] : null;
  if (entry && entry.wsId === (activeWorkspaceId() || null)) return entry.model;
  return null;
}
/** The last roster read IN THIS WORKSPACE — the knob options' only source. */
export function rosterNow() {
  return (ROSTER && ROSTER.wsId === (activeWorkspaceId() || null)) ? ROSTER.model : null;
}
export function accountsNow() {
  const m = rosterNow();
  return (m && m.accounts) || [];
}
export function accountById(id) {
  const all = accountsNow();
  for (let i = 0; i < all.length; i += 1) if (all[i].id === id) return all[i];
  return null;
}
/** The account options every account knob in this batch shares. */
export function accountOptions() {
  return accountsNow().map((a) => ({ v: a.id, lbl: accName(a) }));
}

/** The one account this instance points at, resolved against its own reading. */
function accOf(cfg, item) {
  const model = modelOf(item);
  const all = (model && model.accounts) || [];
  const want = cfg && cfg.account;
  for (let i = 0; i < all.length; i += 1) if (all[i].id === want) return all[i];
  return null;
}

function precisionPhrase(src) {
  if (src === 'rounded') {
    return 'the platform itself publishes this figure rounded, so it is shown exactly as reported and '
      + 'never treated as an exact count';
  }
  if (src === 'og_likes') {
    return 'this platform exposes an OpenGraph like-count rather than a follower count, and that is '
      + 'what is captured';
  }
  if (src === 'exact') return 'the platform reported an exact integer';
  if (src === 'manual') return 'this figure was entered by hand and is stored as a manual reading';
  return 'the capture did not record the platform’s reporting precision';
}

// ── THE SPARKLINE (artifact :4682-4700) ────────────────────────────────────
// It refuses to lie about silence: the captures ARE the points, the path is CUT
// wherever the account's own cadence was broken, and there is no fill under the
// line because a filled area reads as a continuous quantity.
export function gapSpark(a, s, o) {
  const opts = o || {};
  const w = opts.w || 520;
  const h = opts.h || 44;
  const pad = 4;
  const t0 = dnum(s[0][0]);
  const t1 = Math.max(dnum(s[s.length - 1][0]), t0 + 86400000);
  const vals = s.map((p) => p[1]);
  const lo = Math.min.apply(null, vals);
  const hi = Math.max.apply(null, vals);
  const span = (hi - lo) || 1;
  const x = (t) => pad + ((t - t0) / (t1 - t0)) * (w - pad * 2);
  const y = (v) => (h - pad) - ((v - lo) / span) * (h - pad * 2);
  const lp = linePath(s, gapLimit(a), x, y);
  const col = platformPaintVar(a.plat, 'currentColor');
  const dots = lp.pts.map((p) => '<circle class="cp" cx="' + p[0].toFixed(1) + '" cy="'
    + p[1].toFixed(1) + '" r="2" fill="' + col + '"/>').join('');
  const e = lp.pts[lp.pts.length - 1];
  const stop = isSilent(a)
    ? '<circle class="cend" cx="' + e[0].toFixed(1) + '" cy="' + e[1].toFixed(1)
      + '" r="3.1" stroke="' + col + '"/>'
    : '';
  return '<svg class="chart" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="'
    + escapeHtml(s.length + ' follower captures for ' + accHandle(a) + ', ' + s[0][0] + ' to '
      + s[s.length - 1][0] + '. Points are captures; stretches with no capture are drawn as breaks '
      + 'in the line.') + '">'
    + '<path class="cl" d="' + lp.d + '" stroke="' + col + '"'
    + (a.alt ? ' stroke-dasharray="5 3"' : '') + '/>' + dots + stop + '</svg>';
}

/** The absent state every template in this batch shows when NOTHING was read. */
export function noAccountsBlock(model, size) {
  const ex = (model && model.excluded) || [];
  const why = ex.length
    ? 'Follower captures are what these cards draw, and none of the ' + ex.length + ' connection'
      + (ex.length === 1 ? '' : 's') + ' read for this workspace carries one: '
      + ex.map((e) => e.label + ' — ' + e.reason).join('; ') + '.'
    : 'No connection in this workspace has recorded a follower capture, so there is no series to '
      + 'draw and no number to state.';
  return absentHere('captured follower series', why,
    { workspace: ws(), size, stampIso: datasetDate() });
}
export function noAccountsNote(model) {
  const ex = (model && model.excluded) || [];
  return absentNote('captured follower series',
    ex.length
      ? 'The connections were read; none of them carries a follower capture. '
        + ex.map((e) => e.label + ' — ' + e.reason).join('; ') + '.'
      : 'No connection in this workspace has recorded a follower capture.',
    { stampIso: datasetDate() });
}

registerWidget('account-card', {
  multi: true,

  /* ── D-U24-12 · `keepCfg`, and why this template needs it ─────────────────
     `normalizeCfg()` validates a stored cfg against `cfgSchema[].options()` and
     replaces anything it cannot find in that list. Stored boards are normalised
     by `migration.js` AT LOAD — BEFORE any widget `load()` has run — so a knob
     whose roster is a READ has an EMPTY option list at exactly the moment the
     owner's stored choice is checked against it, and the choice is erased on
     every launch. `keepCfg` is the contract's own opt-out from normalisation
     (board.js:213) and is what keeps a chosen account, goal or anchor chosen.
     The cost is bounded and was checked case by case: this template's `render()`
     branches on SIZE, never on a stale style, so nothing size-illegal can reach
     a face through it. The real fix — normalisation that preserves an unknown
     value for a read-derived knob instead of dropping it — belongs to the board
     mechanic's own files and is reported, not patched from here. */
  keepCfg: true,

  /* B13: cfg-driven — THE TITLE IS THE ACCOUNT HANDLE. The persona/platform pair
     the title used to carry moves onto the kicker beside the artist. */
  tray: 'Account card',
  title(cfg, item) {
    const a = accOf(cfg, item);
    return a ? accHandle(a) : 'Account card';
  },

  /* Three distinct facts, none of them repeated: the title names the handle, the
     kicker names the persona, the platform and the ARTIST ACCOUNT the persona
     belongs to — which the title does not, because a persona is not its artist. */
  kicker(cfg, item) {
    const a = accOf(cfg, item);
    if (!a) return 'no account selected';
    return (a.persona || 'no persona assigned') + ' · ' + getPlatformMeta(a.plat).name
      + (a.artist ? ' · ' + a.artist : '') + ' · followers';
  },

  stamp(cfg, item) {
    const a = accOf(cfg, item);
    return a ? lastCap(a)[0] : '';
  },
  /* Until this instance's own read has landed there is no capture to stamp, and
     the fall-through (`local · not a capture`) would be a false provenance claim
     about a card that is about to carry real captures. */
  stampText(cfg, item) {
    return accOf(cfg, item) ? '' : 'capture not read yet';
  },

  note(cfg, item) {
    const model = modelOf(item);
    if (!model) {
      return 'This card’s own read of the follower captures has not landed yet, so there is nothing '
        + 'to describe. Nothing on the face is a number; the card is waiting, not empty.';
    }
    if (!model.accounts.length) return noAccountsNote(model);
    const a = accOf(cfg, item);
    if (!a) {
      return 'No account is selected, so there is nothing to describe. ' + accountsNow().length
        + ' account' + (accountsNow().length === 1 ? ' carries' : 's carry') + ' follower captures '
        + 'in ' + ws() + '; pick one in Edit widget. The card does not choose one for you.';
    }
    return 'Follower captures for ' + accHandle(a) + (a.artist ? ' (' + a.artist + ')' : '') + '. '
      + a.series.length + ' capture' + (a.series.length === 1 ? '' : 's') + ' from ' + a.series[0][0]
      + ' to ' + lastCap(a)[0] + ', at a median cadence of about ' + cadence(a) + ' days. '
      + 'Reporting precision: ' + precisionPhrase(a.src) + '. '
      + 'The window figure is the difference between the FIRST and LAST capture inside the window, '
      + 'never an estimate and never a rate; where the window holds fewer than two captures the card '
      + 'says so instead of computing one. '
      + (isSilent(a)
        ? 'This account has not been captured in ' + silentDays(a) + ' days, past its own '
          + gapLimit(a) + '-day silence threshold, and the series ends where the captures end. '
        : '')
      + (a.alt
        ? 'A second account on this platform draws DASHED wherever it is charted: the colour names '
          + 'the platform and the dash names the persona holding it. That is a disambiguation of two '
          + 'lines that share a colour, not a property of the account. '
        : '')
      + 'The series draws captures as points and stretches with no capture as breaks; nothing is '
      + 'interpolated.';
  },

  cat: 'Accounts',
  desc: 'One connected account — current followers, the change across a window, and its own capture series.',
  sizes: ['1x1', '2x1', '1x2'],
  /* WAVE-B-3 · the declared size window. The card's own description is
     "followers, the change across a window, and its own capture series"; the
     series needs width, so `2x1` is the default a new one opens at. 1x1 stays
     legal — it is the authored number-only arrangement, chosen, not defaulted
     into. */
  defaultSize: '2x1',

  /* D-U24-1 · no account is pre-picked. See this file's header. */
  cfgDefault() { return { account: null, window: '90', style: 'number' }; },

  cfgSchema: [
    {
      key: 'account',
      label: 'Account',
      kind: 'choice',
      options() {
        const opts = accountOptions();
        return opts.length ? opts : [{
          v: null, lbl: 'No account read yet', disabled: true,
          reason: 'this card reads the workspace’s follower captures itself, and no account in it '
            + 'carries one — there is nothing to choose between',
        }];
      },
    },
    {
      key: 'window',
      label: windowKnobLabel,
      kind: 'choice',
      options() { return WINDOWS.map((w) => ({ v: w.v, lbl: w.lbl })); },
    },
    {
      key: 'style',
      label: 'Presentation',
      kind: 'choice',
      /* allowed(size) is EXCLUSIVE in both directions, which is what makes the
         B12 required-elements list per size true rather than merely possible:
         1x1's budget has no room for a series, and 2x1/1x2 would be a number
         sitting in an empty box without one. */
      options() {
        return [
          { v: 'number', lbl: 'Number', allowed(sz) { return sz === '1x1'; } },
          { v: 'spark', lbl: 'Number + series', allowed(sz) { return sz === '2x1' || sz === '1x2'; } },
        ];
      },
    },
  ],

  async load(cfg, api) {
    return rememberModel(api && api.iid, await loadAccountModel(api));
  },

  /* B12 BUDGET — account-card.
       1x1 : value · delta chip                         (style forced `number`)
       2x1 : value and delta on ONE line · a 40px capture series
       1x2 : value · delta · series · THE LAST FOUR CAPTURES, listed
     The capture list is what makes 1x2 a different card rather than a taller
     1x1. Where the series holds fewer than four captures the list states that
     instead of padding.
     TRANSCRIPTION NOTE (contract question CQ-U24-2, the twin of CQ-U24-1 in
     metric-chart): the artifact's B12 block at :4616 and
     `B12-BUDGET-MATRIX.md:111` both write "38px spark", but the artifact's own
     `accountCardHTML` passes `{ w:540, h:40 }` and `{ w:240, h:40 }` at
     :4656/:4675. The contract disagrees with itself; the port follows the CODE,
     so the figure above is 40 and the 2x1 column totals 30+40 = 70 ≤ 81 rather
     than the matrix's 68. Still inside the budget — the discrepancy is named
     here rather than silently corrected. */
  render(cfg, item, data) {
    const size = (item && item.size) || '1x1';
    const model = data || modelOf(item);
    if (!model) return noData('This card has not read its captures yet.', '', { size });
    if (!model.accounts.length) return noAccountsBlock(model, size);

    const want = cfg && cfg.account;
    let a = null;
    for (const x of model.accounts) if (x.id === want) a = x;
    if (!a) {
      return want
        ? noData('That account is no longer in this workspace’s capture set.',
          'The card keeps its place rather than borrowing another account’s numbers. Pick one that '
          + 'is in Edit widget.', { size })
        : noData('No account is selected.',
          'Pick one in Edit widget. The card does not choose an account for you.', { size });
    }

    const d = windowDelta(a, cfg.window);
    const last = lastCap(a);

    /* Three typed outcomes, three different chips. A window with one capture
       does NOT print a zero delta — a zero delta means "measured, no change". */
    let chip;
    if (d.kind === 'delta') {
      const c = d.change;
      chip = '<span class="kd ' + (c > 0 ? 'up' : c < 0 ? 'dn' : 'flat') + '">'
        + nw((c > 0 ? '+' : '') + exact(c) + ' · ' + winLabel(cfg.window)) + '</span>';
    } else if (d.kind === 'thin') {
      chip = '<span class="kd none">' + nw('one capture in ' + winLabel(cfg.window))
        + ' · no change measurable</span>';
    } else {
      chip = '<span class="kd none">' + nw('no capture in ' + winLabel(cfg.window)) + '</span>';
    }

    /* The handle is the card's TITLE now (B13), so printing it again on the face
       would be the same fact twice inside 61px of body. */
    if (size === '1x1') {
      return '<div class="kpi kc"><div class="kv">' + exact(last[1]) + '</div>' + chip + '</div>';
    }

    const s = clipAccount(a, cfg.window);
    const thin = s.length < 2
      ? '<div class="kdn">' + escapeHtml('Fewer than two captures in this window — no series to draw.')
        + ' Last capture ' + dsp(last[0]) + '.</div>'
      : '';

    if (size === '2x1') {
      return '<div class="kpi kc kline"><div class="kv">' + exact(last[1]) + '</div>' + chip + '</div>'
        + (s.length < 2 ? thin : gapSpark(a, s, { w: 540, h: 40 }));
    }

    /* 1x2 — the tall card, and the only one that lists captures. */
    const rows = s.slice(-4).reverse();
    const list = rows.length >= 2
      ? '<div class="caplist"><div class="caphead">last ' + rows.length + ' captures in this window</div>'
        + rows.map((p, i) => {
          const prev = rows[i + 1];
          const ch = prev ? p[1] - prev[1] : null;
          return '<div class="caprow"><span class="cpd">' + dsp(p[0]) + '</span>'
            + '<span class="cpv">' + exact(p[1]) + '</span>'
            + '<span class="cpc">' + (ch === null ? '—' : nw((ch > 0 ? '+' : '') + exact(ch)))
            + '</span></div>';
        }).join('') + '</div>'
      : '<div class="caplist"><div class="kdn">'
        + escapeHtml('This window holds ' + s.length + ' capture' + (s.length === 1 ? '' : 's')
          + ', so there is no list of four to draw and none is padded out.') + '</div></div>';

    return '<div class="kpi kc"><div class="kv">' + exact(last[1]) + '</div>' + chip + '</div>'
      + (s.length < 2 ? thin : gapSpark(a, s, { w: 240, h: 40 })) + list;
  },
});
