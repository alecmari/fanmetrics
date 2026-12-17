// screens/today/widgets/metric-chart.js — U-24 · Accounts / charts batch.
//
// PORTED FROM TODAY-REFINED.html:3538-3658 (`WIDGETS['metric-chart']`), the
// renderers at :4710-4870 (`chartGeom`, `chartHTML`) and the B12 geometry block
// at :4710-4718. The account model, the window vocabulary, `linePath` and the
// silence rules come from `./account-card.js` — one definition of "silent", one
// of "a window with one capture", shared by the three templates that draw a
// follower capture series.
//
// ── THE FLAGSHIP TEMPLATE, AND THE THREE RULES THAT MAKE IT HONEST ─────────
//
//   · A METRIC WITH NO PER-ACCOUNT CAPTURE SERIES IS A DISABLED CHIP CARRYING
//     ITS REASON, never a line drawn from a substitute. In this dataset that is
//     every metric except followers, and the chips say so in those words.
//   · Accounts are drawn INDEXED (100 at each one's first capture in the
//     window — optimize-16, 2026-09-24; it replaced the log axis, which
//     flattened growth), and the axis label says so. An account whose first
//     capture is ZERO has no base and is named, never given an invented one.
//   · A STRETCH WITH NO CAPTURE IS A BREAK IN THE LINE. An account that has gone
//     silent ends in a HOLLOW POINT and is labelled silent in the legend, rather
//     than appearing to run to the right edge.
//
// ── RECORDED DEVIATIONS (L1) ───────────────────────────────────────────────
//
// D-U24-4 · `cfgDefault().accounts` is `null` rather than a list of ids.
//   The artifact names five of Elias's accounts and falls back to "its OWN first
//   five accounts" for any other workspace; here every id is a read, and
//   `cfgDefault()` is synchronous by contract. `null` MEANS that same fallback —
//   "the workspace's own first accounts, up to the cap" — resolved against the
//   real roster at draw time, and it becomes an explicit list the moment the
//   owner touches the knob. It is the artifact's own rule, not a new one, and
//   the face and the ⓘ both name the accounts it resolved to.
// D-U24-3 · platform colour is the app's `--pf-*` PAINT token. See account-card.
//
// No DOM write from `render()`, no `await` in `render()`, no `window.api` in
// this file, no wall clock, no inline `on*`.

import { registerWidget } from '../board.js';
import { noData } from '../../../components/absence.js';
import { platformPaintVar, platformBrandGlyph } from '../../../components/platform.js';
import { escapeHtml, getPlatformMeta } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { compact, dsp, dspRaw, exact, nw } from '../../../adapters/_shared/format.js';
// A210 / B105 — the shared readout layer. `hitTarget` emits the transparent
// point targets components/chart-tooltip.js snaps to (nearest x, then the
// vertically nearest series at that x: ONE reading, never an all-series dump),
// and the same targets are what its ← / → keyboard path steps through. This is
// the identical wiring Explore's own follower chart uses (screens/explore/
// audience.js audChart) — the reference implementation that already passes.
import { hitTarget, niceStep, _hitIndices } from '../../../components/chart-core.js';
// release-18 insights: the finding-first headline over the chart.
import { findingHeadline } from '../../../adapters/_shared/finding-headline.js';
import { chartTable } from '../../../components/chart-table.js';
import {
  datasetDate, dnum, isoOf, windowStart,
} from '../../../adapters/_shared/dataset-clock.js';
import {
  WINDOWS, winLabel, accName, accHandle, clipAccount, gapLimit, isSilent, lastCap,
  silentDays, linePath, loadAccountModel, modelOf, rememberModel, accountsNow,
  accountOptions, noAccountsBlock, noAccountsNote, windowKnobLabel,
} from './account-card.js';

// B12: the 7th series has no legend row inside the 2x2 budget, so the cap is SIX.
const MAX_SERIES = 6;

/** The selection, resolved. `null` cfg means the workspace's own first accounts. */
function selectionOf(model, cfg) {
  const all = (model && model.accounts) || [];
  const ids = cfg && Array.isArray(cfg.accounts) ? cfg.accounts : null;
  if (!ids) return all.slice(0, MAX_SERIES);
  const out = [];
  for (const id of ids) for (const a of all) if (a.id === id) out.push(a);
  return out;
}
function selOf(cfg, item) {
  const model = modelOf(item);
  return model ? selectionOf(model, cfg) : [];
}

/* B12 BUDGET — metric-chart geometry.
     2x2 : a 138px plot, the scale/axis line, and up to six legend rows
     row : a 44px STRIP plot, with the scale and the whole legend on ONE line —
           which only fits because the row size is 1180px wide.
   TRANSCRIPTION NOTE (contract question CQ-U24-1): the artifact's own B12 block
   at :4711 and `B12-BUDGET-MATRIX.md:114` both write "150" for the 2x2 plot,
   but the artifact's `chartGeom` at :4714-4717 returns `{ w:520, h:138 }`. The
   two disagree inside the contract itself; the port follows the CODE, so the
   figure above is 138 and the 2x2 column totals 138+24+43 = 205 ≤ 267 rather
   than the matrix's 217. Nothing here was chosen — this is the artifact's
   number, and the stale one is named rather than silently corrected. */
function chartGeom(size) {
  return size === 'row' ? { w: 1120, h: 44 } : { w: 520, h: 138 };
}

/* release-18 insights (fix round 1) · THE HEADLINE IS PAID FOR BY THE PLOT.
   The finding headline sits above the plot inside the same fixed-height card
   (`.wbody{overflow:hidden}`), so it may not push the scale line, the legend or
   the table disclosure down: the plot gives back exactly the height the
   headline takes. One 16px heading line plus its 4px gap is ~24.5px, i.e. 24
   viewBox units at the 2x2 card's ~541px plot width; a second line adds ~20.5px
   (44 units for two). The headline WRAPS (it never truncates its figure), so
   its line count is estimated from its length against a deliberately short
   line (HEADLINE_LINE_CHARS: measured live at 1440px, Hanken 16px averages
   ~7.3px a character and the 2x2 body is ~539px, ~74 characters; 64 leaves
   room for digit-heavy figures): a headline that might wrap is paid for as two
   lines, never clipped. At most two lines are drawn (CSS clamps at two). */
export const HEADLINE_LINE_CHARS = 64;
export function headlineCut(text) {
  if (!text) return 0;
  return String(text).length > HEADLINE_LINE_CHARS ? 44 : 24;
}

/* ── B106 · THE GRIDLINE VALUES ──────────────────────────────────────────────
   Returns ~4 tick values, ALL of them inside the observed [lo, hi] band, so the
   axis can never label a number no capture ever reached (the rule the previous
   min/mid/max ticks existed to protect). Log axes tick on decades, which is the
   only interval a log scale reads intuitively at; linear axes tick on a
   nice-number step. When a range is too narrow to hold any interior interval —
   two captures a few followers apart — the honest fallback is the observed
   extremes, exactly as before. */
export function axisTicks({ lo, hi, useLog, bars }) {
  if (!(hi > lo)) return [hi];
  if (bars) return [0, hi / 2, hi];
  if (useLog) {
    const out = [];
    for (let e = Math.ceil(Math.log10(lo)); 10 ** e <= hi; e += 1) out.push(10 ** e);
    // Thin to ~4 rules when a very wide selection would otherwise draw eight.
    if (out.length > 5) {
      const stride = Math.ceil(out.length / 4);
      const kept = out.filter((_v, i) => i % stride === 0);
      return kept.length >= 2 ? kept : out;
    }
    return out.length >= 2 ? out : [lo, Math.sqrt(lo * hi), hi];
  }
  // Counts are integers: a sub-unit step only draws fractional rules that
  // round to the same printed label. The step is the shared rule's; the ticks
  // stay inside [lo, hi] (not niceAxis's yMax), which is this axis's honesty rule.
  const step = Math.max(1, niceStep((hi - lo) / 3));
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(v);
  return out.length >= 2 ? out : [lo, (lo + hi) / 2, hi];
}

/* ── release-18 insights · THE FINDING-FIRST HEADLINE (2026-10-26) ─────────
   The chart's one-line finding, with the real figure and the comparison period
   named: "Followers are up 4.2% over the last 30 days: 48,213 across 5
   accounts". The card's own title ("Trends") stays in the head as the small
   label above it. The change is the SUM of the captured figures (never the
   index) over the accounts that were already being captured when the window
   opened — an account whose first capture here is weeks into the window would
   otherwise count its whole audience as growth — and it is withheld (the plain
   title only) when no account qualifies, when the window is "all captures"
   (each account starts on its own day, so there is no one period to name), or
   when the clock cannot place the window. */
export function chartHeadline(lines, cfg) {
  const win = cfg && cfg.window;
  const none = { headline: 'Trends', kicker: null, direction: null, pct: null };
  if (!win || win === 'all' || !Array.isArray(lines)) return none;
  const bound = windowStart(win);
  if (!bound.ok) return none;
  const spanDays = Number(win);
  const lateMs = Math.max(7, Math.round(spanDays * 0.15)) * 86400000;
  const qual = lines.filter((l) => {
    const raw = l && (l.raw || l.s);
    if (!Array.isArray(raw) || raw.length < 2) return false;
    return dnum(raw[0][0]) <= bound.ms + lateMs;
  });
  if (!qual.length) return none;
  let now = 0;
  let then = 0;
  for (const l of qual) {
    const raw = l.raw || l.s;
    now += Number(raw[raw.length - 1][1]) || 0;
    then += Number(raw[0][1]) || 0;
  }
  const one = qual.length === 1 ? qual[0].a : null;
  return findingHeadline({
    title: 'Trends',
    subject: one ? getPlatformMeta(one.plat).name + ' followers' : 'Followers',
    plural: true,
    current: now,
    previous: then,
    period: 'over the last ' + winLabel(win),
    // "across N accounts" only when some drawn account was left out of the sum
    // (it started late); when every line counts, the legend already says which.
    value: (exact(now) || String(now)) + (one || qual.length === lines.length ? '' : ' across ' + qual.length + ' accounts'),
    // From a tiny base the helper says "Followers grew from A to B …" instead.
    note: one || qual.length === lines.length ? '' : ' across ' + qual.length + ' accounts',
  });
}

registerWidget('metric-chart', {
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

  /* B13. The scope sentence the title used to be ("Followers across 5 accounts")
     demotes onto the kicker, which already carried the window. */
  title: 'Trends',
  tray: 'Trends',

  kicker(cfg, item) {
    const sel = selOf(cfg, item);
    const total = accountsNow().length;
    const one = sel.length === 1 ? sel[0] : null;
    const who = one ? accName(one) : sel.length + ' of ' + total + ' accounts';
    return 'followers · ' + who + ' · ' + winLabel(cfg && cfg.window) + ' · capture series';
  },

  stamp(cfg, item) {
    const ds = selOf(cfg, item).map((a) => lastCap(a)[0]).sort();
    return ds.length ? ds[ds.length - 1] : '';
  },
  stampText(cfg, item) {
    return selOf(cfg, item).length ? '' : 'capture not read yet';
  },

  note(cfg, item) {
    const model = modelOf(item);
    if (!model) {
      return 'This chart’s own read of the follower captures has not landed yet, so there is nothing '
        + 'to describe. No line on the face is a line: the card is waiting, not empty.';
    }
    if (!model.accounts.length) return noAccountsNote(model);
    const accs = selectionOf(model, cfg);
    const silent = accs.filter(isSilent);
    const auto = !(cfg && Array.isArray(cfg.accounts));
    return 'Follower captures for ' + accs.length + ' selected account' + (accs.length === 1 ? '' : 's')
      + (auto
        ? ' — no account has been chosen on this card, so it draws this workspace’s own first '
          + accs.length + ', which is the fallback the template ships with and not a selection made '
          + 'for you — '
        : ' ')
      + 'clipped to the last ' + winLabel(cfg && cfg.window) + ' measured from the dataset date, not '
      + 'from a clock. '
      + 'Every point is a capture; the line between two points is a connector and asserts nothing '
      + 'about what happened between them. Where two captures are further apart than 1.8× that '
      + 'account’s own median cadence the line BREAKS rather than bridging the silence. '
      + 'Lines are INDEXED: each account is 100 at its first capture inside the window, so accounts '
      + 'of very different sizes show their own growth on one linear axis; the legend, the readout '
      + 'and the table keep the captured figures. An account whose first capture here is 0 has no '
      + 'base to index against and is named instead of drawn. Bars (one account) are absolute. '
      + (silent.length
        ? silent.length + ' selected account' + (silent.length === 1 ? ' has' : 's have')
          + ' gone silent past its own threshold and ends in a hollow point. '
        : '')
      + 'followers is the only per-account metric with a capture series in this dataset; the other '
      + 'metric chips are disabled with that reason rather than drawn from a substitute. '
      + (model.excluded.length
        ? model.excluded.length + ' connection' + (model.excluded.length === 1 ? '' : 's')
          + ' in this workspace carry no follower capture and are not on the chart at all: '
          + model.excluded.map((e) => e.label + ' — ' + e.reason).join('; ') + '.'
        : '');
  },

  cat: 'Accounts',
  desc: 'Follower capture series for any set of your accounts, on one axis, with capture gaps left visible.',

  /* B12 PRUNE: 2x1 removed. A plot, a scale line and an n-item legend have no
     honest form in 81px of a 581px-wide box — it measured 346px, more than twice
     its own card. `row` keeps the one-row size, and earns it by being 1180px
     wide: there the legend fits on ONE line beside the scale.
     RESTORE CRITERION (M2): 2x1 returns if a legend-less micro form is designed. */
  sizes: ['2x2', 'row'],
  /* WAVE-B-3 · the declared size window. A chart needs both axes to say
     anything, so `2x2` is the FLOOR as well as the default; `row` is the
     ceiling. A 1x1 chart is a sparkline wearing a chart's label. */
  defaultSize: '2x2',
  minSize: '2x2',
  maxSize: 'row',

  cfgDefault() {
    /* D-U24-4 · `accounts: null` IS the artifact's own workspace fallback. */
    return { metric: 'followers', window: '365', style: 'line', accounts: null };
  },

  cfgSchema: [
    {
      key: 'metric',
      label: 'Metric',
      kind: 'choice',
      options() {
        const noSeries = 'no per-account capture series yet — needs the collector';
        return [
          { v: 'followers', lbl: 'Followers' },
          { v: 'streams', lbl: 'Streams', disabled: true, reason: noSeries },
          { v: 'views', lbl: 'Views', disabled: true, reason: noSeries },
          { v: 'likes', lbl: 'Likes', disabled: true, reason: noSeries },
          { v: 'engagement', lbl: 'Engagement', disabled: true, reason: noSeries },
        ];
      },
    },
    {
      /* The label carries the count because the chip row scrolls at 186px and a
         scrolled row does not advertise its own length. "5 of 17" does. */
      key: 'accounts',
      label(cfg) {
        const n = (cfg && Array.isArray(cfg.accounts))
          ? cfg.accounts.length
          : Math.min(accountsNow().length, MAX_SERIES);
        return 'Accounts · ' + n + ' of ' + accountsNow().length;
      },
      kind: 'multi',
      min: 1,
      max: MAX_SERIES,
      options(item) {
        const all = accountOptions();
        if (!all.length) {
          return [{
            v: null, lbl: 'No account read yet', disabled: true,
            reason: 'this chart reads the workspace’s follower captures itself, and no account in it '
              + 'carries one — there is nothing to draw',
          }];
        }
        const total = accountsNow().length;
        const cfg = item && item.cfg;
        const sel = (cfg && Array.isArray(cfg.accounts))
          ? cfg.accounts
          : accountsNow().slice(0, MAX_SERIES).map((a) => a.id);
        const full = sel.length >= MAX_SERIES;
        const why = 'this chart draws at most six series, because a seventh legend row does not fit '
          + 'the card’s own budget — deselect one first';
        /* B12 overflow policy: the chips past the cap are GREYED WITH THEIR
           REASON rather than silently ignored. Same for "All N" whenever the
           workspace holds more accounts than the cap. */
        const allOpt = total > MAX_SERIES
          ? {
            v: '*', lbl: 'All ' + total, all: true, disabled: true,
            reason: 'this workspace holds ' + total + ' accounts and this chart draws at most six '
              + 'series — there is no honest “all” to select',
          }
          : { v: '*', lbl: 'All ' + total, all: true };
        return [allOpt].concat(all.map((o) => {
          const on = sel.indexOf(o.v) >= 0;
          const out = { v: o.v, lbl: o.lbl };
          if (full && !on) { out.disabled = true; out.reason = why; }
          return out;
        }));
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
      options(item) {
        const cfg = item && item.cfg;
        const one = (cfg && Array.isArray(cfg.accounts))
          ? cfg.accounts.length === 1
          : accountsNow().length === 1;
        return [
          { v: 'line', lbl: 'Lines' },
          /* Not a size rule but a DATA-SHAPE rule, so this one is a disabled chip
             with a reason rather than a hidden option: bars measure one series
             against a zero baseline, and stacking two accounts' bars on one axis
             would invite a comparison the capture does not make. */
          {
            v: 'bars', lbl: 'Bars', disabled: !one,
            reason: 'bars measure one series against a zero baseline — select exactly one account to '
              + 'use them',
          },
        ];
      },
    },
  ],

  async load(cfg, api) {
    return rememberModel(api && api.iid, await loadAccountModel(api));
  },

  render(cfg, item, data) {
    const size = (item && item.size) || '2x2';
    const model = data || modelOf(item);
    if (!model) return noData('This chart has not read its captures yet.', '', { size });
    if (!model.accounts.length) return noAccountsBlock(model, size);

    let g = chartGeom(size);
    const accs = selectionOf(model, cfg);
    if (!accs.length) {
      return noData('No account is selected.',
        'Pick at least one account in Edit widget. The chart does not choose one for you.', { size });
    }

    const lines = accs.map((a) => ({ a, s: clipAccount(a, cfg && cfg.window) }));
    const shown = lines.filter((l) => l.s.length);
    const off = lines.filter((l) => !l.s.length);

    if (!shown.length) {
      // ── A103 · TWO DIFFERENT REASONS FOR AN EMPTY CLIP, NEVER MERGED ──────
      // `clipAccount` returns `[]` both when a window genuinely excluded every
      // point AND when `windowStart` REFUSED to compute a bound at all
      // (`{ ok:false, reason:'no-dataset-date' }` — the clock unseeded). The
      // sentence below explains the first case, and printing it for the second
      // produced a card that contradicted itself inside one paragraph: "No
      // capture falls inside the last 12 months … the most recent on Aug 18
      // 2026, which sits outside this window", with the ⚙ showing the window
      // anchored on that very date. The window was never the cause.
      //
      // A102's fix seeds the clock in the route's load, so this branch should
      // no longer be reachable on a store that holds captures — but the clip
      // can still legitimately refuse (a store with no capture at all), and
      // when it does the card names THAT rather than blaming a filter.
      const bound = windowStart(cfg && cfg.window);
      if (!bound.ok && bound.reason === 'no-dataset-date') {
        return noData('This chart has no dataset date to measure a window from.',
          'A window is counted back from the day this capture set was generated for, and no capture '
          + 'date has been read yet. This is not a filtered window and it is not a zero: the series '
          + 'this card holds cannot be placed on a dated axis until a capture date exists.',
          { size });
      }
      const latest = accs.map((a) => lastCap(a)[0]).sort();
      return noData('No capture falls inside the last ' + winLabel(cfg && cfg.window) + '.',
        'This is a filtered window, not missing data and not a zero: ' + accs.length
        + (accs.length === 1 ? ' selected account has captures' : ' selected accounts have captures')
        + ', the most recent on ' + latest[latest.length - 1]
        + ', which sits outside this window. Widen the window to see them.', { size });
    }

    const bars = (cfg && cfg.style) === 'bars' && shown.length === 1;

    /* ── optimize-16 · INDEXED, NOT LOG (2026-09-24) ────────────────────────
       The log axis this chart used across accounts spanning orders of
       magnitude flattened every line into a near-horizontal stripe — a 12%
       month on a 15k page and a 12% month on a 1k page looked like nothing at
       all. The lines view is now INDEXED: each account is 100 at its first
       capture inside the window, so every line shows its own growth on one
       shared, linear, readable axis. The raw captured figure is never lost —
       it is the legend value, the readout value and the table ("view as
       table"). An account whose first capture in the window is 0 cannot be
       indexed (there is no base to divide by); it is named, not drawn, and
       never given a fabricated base. Bars (one account only) stay absolute. */
    const unindexed = [];
    if (!bars) {
      const keep = [];
      for (const l of shown) {
        const base = l.s.length ? l.s[0][1] : null;
        if (!(base > 0)) { unindexed.push(l); continue; }
        l.raw = l.s;
        l.s = l.s.map((pt) => [pt[0], (pt[1] / base) * 100]);
        keep.push(l);
      }
      shown.length = 0;
      keep.forEach((l) => shown.push(l));
      if (!shown.length) {
        return noData('None of the selected accounts can be indexed in this window.',
          'Each line is drawn as 100 at its first capture inside the window, and every selected account’s '
          + 'first capture here is zero — there is no base to index against, and none is invented.', { size });
      }
    }

    const vals = [];
    shown.forEach((l) => l.s.forEach((pt) => vals.push(pt[1])));
    const lo = Math.min.apply(null, vals);
    const hi = Math.max.apply(null, vals);

    /* SCALE RULE — every branch is stated on the axis label under the chart. */
    const nonPositive = lo <= 0;
    const orders = 0;
    const useLog = false;
    const indexed = !bars;

    const strip = size === 'row';
    /* B106 (DESIGN-STANDARD §3, nothing critical clipped): the axis gutter used
       to be a flat 46 regardless of what it had to hold — "347.4k" at the 9px
       axis step needs more than "14" does, and the widest label was running into
       the plot. The gutter is now measured from the widest label this render
       will actually print (0.62em average advance at 9px, plus the 6-unit gap
       the tick text already sat at), with 46 kept as the floor so nothing gets
       narrower than it was. */
    const AX_FS = 9;
    const AX_ADV = 0.62;
    /* B106 (DESIGN-STANDARD §8, "~4 gridlines, intuitive intervals"). The three
       old ticks sat on the series MIN, MAX and the point between them — three
       arbitrary numbers, no rules across the plot, and nothing a reader can use
       to place a line by eye. `axisTicks` keeps the honesty rule that made them
       arbitrary in the first place (a gridline may never be labelled a value
       larger than the largest real capture, nor smaller than the smallest) and
       spends it on INTUITIVE intervals instead: the log decades inside the
       observed range when the axis is logarithmic, a nice-number step inside it
       when it is linear. Both stay strictly within [lo, hi], so no rule ever
       asserts a reading that was not captured; the min and max are re-added
       when a range is too narrow to hold four of anything. */
    const tickVals = axisTicks({ lo, hi, useLog, bars });
    const ixLabel = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
    const gutter = Math.max(46, Math.round(
      Math.max.apply(null, tickVals.map((v) => String(indexed ? ixLabel(v) : (compact(Math.round(v)) || '')).length))
      * AX_FS * AX_ADV,
    ) + 8);
    const padL = strip ? 46 : gutter;
    const padR = 12;
    const padT = strip ? 5 : 10;
    const padB = strip ? 10 : 20;
    // The finding headline (2x2 only; the strip has no room for one) and the
    // plot height it costs — see headlineCut above.
    const finding = strip ? null : chartHeadline(shown, cfg);
    if (finding && finding.kicker) g = { w: g.w, h: g.h - headlineCut(finding.headline) };
    const plotW = g.w - padL - padR;
    const plotH = g.h - padT - padB;
    const lg = (v) => Math.log10(Math.max(v, 1));
    let a0;
    let a1;
    if (useLog) {
      a0 = lg(lo); a1 = lg(hi);
      const pd = ((a1 - a0) || 1) * 0.06; a0 -= pd; a1 += pd;
    } else {
      a0 = bars ? 0 : lo; a1 = hi;
      const pd = ((a1 - a0) || Math.max(1, hi)) * 0.08;
      if (!bars) a0 -= pd;
      a1 += pd;
    }
    const aspan = (a1 - a0) || 1;
    const y = (v) => (padT + plotH) - (((useLog ? lg(v) : v) - a0) / aspan) * plotH;

    /* The axis ends at the DATASET DATE, never at a clock. Where the clock is
       unseeded the newest capture in the selection is the right edge — an honest
       edge either way, and never a fabricated "today". */
    const capEnd = shown
      .map((l) => l.s[l.s.length - 1][0]).sort();
    const endIso = datasetDate() || capEnd[capEnd.length - 1];
    const t1 = dnum(endIso);
    const bound = windowStart(cfg && cfg.window);
    let t0 = bound.ok ? bound.ms : null;
    if (t0 == null) t0 = Math.min.apply(null, shown.map((l) => dnum(l.s[0][0])));
    if (t0 >= t1) t0 = t1 - 30 * 86400000;
    const x = (t) => padL + ((t - t0) / (t1 - t0)) * plotW;

    // A narrow range (5,341 → 5,349) ticks at 5,342 / 5,344 / … which the
    // compact register prints as `5.3k` four times over. When compact labels
    // collide, the axis falls back to exact figures so every rule reads true.
    const compactLabels = tickVals.map((v) => (indexed ? ixLabel(v) : (compact(Math.round(v)) || '')));
    const tickLabels = (indexed || new Set(compactLabels).size === compactLabels.length)
      ? compactLabels
      : tickVals.map((v) => exact(Math.round(v)) || '');
    const grid = tickVals.map((v, ti) => {
      const gy = y(v);
      return '<line class="gl" x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (g.w - padR)
        + '" y2="' + gy.toFixed(1) + '"/>'
        + '<text class="ax" x="' + (padL - 6) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end">'
        + escapeHtml(tickLabels[ti]) + '</text>';
    }).join('');
    /* SVG <text> never wraps, so these two are already immune to B4's mid-token
       break; they carry the DISPLAY form anyway, because the face's date register
       is one register. The ISO pair is in the ⓘ. */
    const xlab = strip ? ''
      : ('<text class="ax" x="' + padL + '" y="' + (g.h - 5) + '">'
        + escapeHtml(dspRaw(isoOf(t0))) + '</text>'
        + '<text class="ax" x="' + (g.w - padR) + '" y="' + (g.h - 5) + '" text-anchor="end">'
        + escapeHtml(dspRaw(endIso)) + '</text>');

    const series = shown.map((l) => {
      const col = platformPaintVar(l.a.plat, 'currentColor');
      if (bars) {
        const bw = Math.max(3, Math.min(16, plotW / (l.s.length * 1.7)));
        return l.s.map((p) => {
          const px = x(dnum(p[0])) - bw / 2;
          const py = y(p[1]);
          return '<rect class="cb" x="' + px.toFixed(1) + '" y="' + py.toFixed(1) + '" width="'
            + bw.toFixed(1) + '" height="' + Math.max(0, (padT + plotH) - py).toFixed(1)
            + '" fill="' + col + '" opacity="0.82"/>';
        }).join('');
      }
      const lp = linePath(l.s, gapLimit(l.a), x, y);
      const dots = lp.pts.map((p) => '<circle class="cp" cx="' + p[0].toFixed(1) + '" cy="'
        + p[1].toFixed(1) + '" r="1.9" fill="' + col + '"/>').join('');
      const e = lp.pts[lp.pts.length - 1];
      const stop = isSilent(l.a)
        ? '<circle class="cend" cx="' + e[0].toFixed(1) + '" cy="' + e[1].toFixed(1)
          + '" r="3" stroke="' + col + '"/>'
        : '';
      return '<path class="cl" d="' + lp.d + '" stroke="' + col + '"'
        + (l.a.alt ? ' stroke-dasharray="5 3"' : '') + '/>' + dots + stop;
    }).join('');

    /* A210 / B105 — one hover+focus target per (evenly sampled, capped) capture.
       The series NAME mirrors the legend row's own label so the readout and the
       legend can never disagree about which line is being read; the value is the
       exact captured figure and the label is that capture's own date, so the
       readout states an observation rather than an interpolation. */
    const hits = shown.map((l) => {
      const col = platformPaintVar(l.a.plat, 'currentColor');
      const nm = getPlatformMeta(l.a.plat).name
        + (l.a.persona ? ' · ' + l.a.persona : ' · ' + accHandle(l.a));
      const idxs = _hitIndices(l.s.length);
      // Indexed: the readout still states the CAPTURED figure first, then the
      // index it was drawn at — an observation, never only a derived number.
      return l.s.map((p, i) => (idxs.has(i)
        ? hitTarget(x(dnum(p[0])), y(p[1]),
          indexed ? exact(l.raw[i][1]) + ' · index ' + p[1].toFixed(1) : exact(p[1]),
          dspRaw(p[0]), nm, col)
        : '')).join('');
    }).join('');
    /* The shared base line: every indexed account starts here. */
    const baseLine = (indexed && y(100) >= padT && y(100) <= padT + plotH)
      ? '<line class="gl gbase" x1="' + padL + '" y1="' + y(100).toFixed(1) + '" x2="' + (g.w - padR)
        + '" y2="' + y(100).toFixed(1) + '" stroke-dasharray="3 3"/>'
      : '';

    const scaleTxt = bars
      ? 'linear scale from zero — bars measure magnitude, so their baseline is zero'
      : indexed
        ? 'indexed — each account is 100 at its first capture in this window'
      : useLog
        ? 'log scale — this selection spans ' + orders.toFixed(1) + ' orders of magnitude'
        : 'linear scale' + (nonPositive
          ? ' — a captured zero cannot sit on a log axis, so the axis stays linear' : '');

    /* `linechart` is the class the shared readout engine resolves on, and the
       data-pad-* quartet is the geometry contract it reads (chart-tooltip.js
       `_plotBand`/`_nearestHit`, chart-hover.js `_updateCrosshair`) — stamped
       here rather than left to that module's historic fallbacks, which are
       lineChart's defaults and wrong for this widget's own paddings.
       `tabindex="0"` is the focus stop A210 asks for: ← / → step the readout
       across the captures with no pointer at all. `data-chart-fit` keeps the
       axis type on its declared ladder step at every card width. */
    const svg = '<svg class="chart linechart" viewBox="0 0 ' + g.w + ' ' + g.h + '" role="img"'
      + ' data-pad-l="' + padL + '" data-pad-r="' + padR + '" data-pad-t="' + padT
      + '" data-pad-b="' + padB + '" data-chart-fit="1" tabindex="0"'
      + ' aria-keyshortcuts="ArrowLeft ArrowRight Home End" aria-label="'
      + escapeHtml('Follower captures for ' + shown.length + ' account' + (shown.length === 1 ? '' : 's')
        + ', ' + isoOf(t0) + ' to ' + endIso + ', ' + scaleTxt
        + '. Points are captures; stretches with no capture are drawn as breaks.') + '">'
      + grid + baseLine + series + xlab + hits + '</svg>';

    const legRow = (l) => {
      const col = platformPaintVar(l.a.plat, 'currentColor');
      const v = lastCap(l.a);
      // Indexed: the change since the window's first capture, as the line shows it.
      const ixEnd = (indexed && l.s.length) ? l.s[l.s.length - 1][1] : null;
      const ixTxt = ixEnd == null ? '' : ' <em class="cix">' + escapeHtml(
        fmtPct(ixEnd - 100, { signed: true })) + '</em>';
      return '<span class="cleg">'
        + '<span class="swl" style="border-top-color:' + col
        + (l.a.alt ? ';border-top-style:dashed' : '') + '"></span>'
        /* The brand mark, artifact :4843 (`plogo(l.a.plat, 11)`). The swatch
           alone carries the platform in COLOUR only, and two of this app's
           platform paints are close enough that a colour-blind reader gets no
           platform from the row at all — the glyph is the row's second,
           non-chromatic channel, exactly as `follower-mix`'s legend has it. */
        + platformBrandGlyph(l.a.plat, 11)
        /* Platform AND persona, both spelled out. Several accounts share a
           persona and several share a platform, so either half alone would put
           two different lines under the same label. */
        + escapeHtml(getPlatformMeta(l.a.plat).name + (l.a.persona ? ' · ' + l.a.persona : ' · '
          + accHandle(l.a))) + ' <b>' + exact(v[1]) + '</b>' + ixTxt
        + (isSilent(l.a) ? ' <em>' + nw('silent ' + silentDays(l.a) + 'd') + '</em>' : '')
        + '</span>';
    };

    /* THE STRIP FORM. At `row` the scale sentence and the whole legend share one
       20px line — the only reason the size survives its 81px budget at all. Any
       series past the three that fit is COUNTED on the line rather than dropped. */
    if (strip) {
      const inline = shown.slice(0, 3);
      const spare = shown.length - inline.length + off.length;
      return svg
        + '<div class="cstrip">'
        + '<span class="cscale">' + nw('followers · ' + scaleTxt.split(' — ')[0]) + '</span>'
        + inline.map(legRow).join('')
        + (spare > 0
          ? '<span class="cleg" style="border-style:dashed">' + nw('+' + spare + ' more series')
            + '</span>'
          : '')
        + '</div>';
    }

    const legend = '<div class="clegend">' + shown.map(legRow).join('')
      + (unindexed.length
        ? '<span class="cleg" style="border-style:dashed">' + escapeHtml(unindexed.length + ' selected '
          + (unindexed.length === 1 ? 'account starts' : 'accounts start') + ' at 0 here and cannot be indexed')
          + '</span>'
        : '')
      + (off.length
        ? '<span class="cleg" style="border-style:dashed">' + off.length + ' selected '
          + (off.length === 1 ? 'account has' : 'accounts have') + ' no capture in this window</span>'
        : '')
      + '</div>';

    /* U3.3 (F-08) table inputs — see the chartTable() call at the end of this
       return for why the union of capture dates is the only honest row key. */
    const tableDays = Array.from(new Set(shown.concat(unindexed).flatMap((l) => l.s.map((p) => String(p[0]))))).sort();
    const tableRows = shown.concat(unindexed).map((l) => {
      // The table is the EXACT-VALUES route: captured figures, never the index.
      const by = new Map((l.raw || l.s).map((p) => [String(p[0]), p[1]]));
      return {
        name: getPlatformMeta(l.a.plat).name
          + (l.a.persona ? ' · ' + l.a.persona : ' · ' + accHandle(l.a)),
        points: tableDays.map((d) => (by.has(d) ? by.get(d) : null)),
      };
    });

    const headline = finding && finding.kicker
      ? '<p class="ins-headline" title="' + escapeHtml(finding.headline) + '">' + escapeHtml(finding.headline) + '</p>'
      : '';

    return headline + svg
      /* One line at 2x2: the long scale sentence is the note's, and three wrapped
         lines of it were the 11px that cut the legend off its own card. */
      + '<div class="cscale">' + nw('followers · ' + scaleTxt.split(' — ')[0]) + ' · '
      + escapeHtml(shown.length + ' of ' + accs.length) + ' drawn · ' + dsp(isoOf(t0)) + ' → '
      + dsp(endIso) + '</div>'
      + legend
      /* U3.3 (F-08) — the exact-values route, full form only. The STRIP form
         above returns early: its whole budget is 81px and a disclosure would
         blow it.

         This widget's series do NOT share an x index — each account carries its
         OWN capture dates (`l.s` is `[[iso, value], …]` and x is time-based, not
         index-based), so tabulating them side by side at index i would put two
         different days in one row. The union of every capture date, ascending,
         is the only row key that is true for all of them; an account with no
         capture on a given day prints the coverage vocabulary's "Not captured"
         rather than a fabricated value — which is also what the drawn line does
         (it breaks). */
      + chartTable({
        series: tableRows,
        pointLabels: tableDays.map((d) => dspRaw(d)),
        valueFmt: (v) => exact(v),
        rowHead: 'Capture date',
        caption: 'Follower captures, by account',
      });
  },
});
