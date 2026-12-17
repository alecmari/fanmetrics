// screens/today/widgets/goal-tracker.js — U-24 · Accounts / charts batch.
//
// PORTED FROM TODAY-REFINED.html:3944-4018 (`WIDGETS['goal-tracker']`) and the
// renderers at :5941-6000 (`goalCalc`, `goalHTML`) with the B12 budget block at
// :5965-5969.
//
// ── THE ONE WIDGET ON THIS BOARD THAT IS NOT A FINDING ─────────────────────
//
// It is a TARGET THE OWNER SET. The kicker says so in as many words — *"· your
// goal · not a finding"* — so it can never be mistaken for something the
// detector produced. It carries no severity pip, no alarm colour and no
// celebration: the numbers under it are real captures, and a target being met is
// the owner's news to have, not the app's to perform.
//
// ── WHAT IS MEASURED, AND WHAT IS COMPUTED HERE ────────────────────────────
//
// CURRENT is the goal's own latest captured value (`matched`, read straight off
// the metric's latest snapshot). ACTUAL PACE is measured over the goal's own
// captured history — the last stretch of `contributingItems`, which are literal
// snapshot rows with their real dates — divided by the DAYS BETWEEN THOSE TWO
// CAPTURES, expressed per week. It is a measured average, not a trend line and
// not a forecast. REQUIRED PACE is the remaining distance divided by the weeks
// between that capture and the goal's own date. Both are computed from CAPTURE
// dates; this page never reads a wall clock. The progress bar draws once to its
// real length and does not count up.
//
// FU-IMPORT import2: a history import is NOT a capture. CURRENT prints through
// goals-adapter matchedFigure (≈ when the file rounded it to K/M) and names a
// file reading as one; points flagged `imported` never enter the ACTUAL PACE.
//
// ── RECORDED DEVIATIONS (L1) ───────────────────────────────────────────────
//
// D-U24-7 · the artifact's THREE knobs (`metric` · `target` · `by`) become TWO
//   (`goal` · `metric`). In this product a target AND its date are properties of
//   a STORED GOAL RECORD, not two independently chosen chips — choosing 750,000
//   and "End of Q4" separately would compose a target that exists nowhere and
//   has no captured baseline to pace against. So the pair is chosen as one goal.
//
//   EXACTLY WHAT MOVED, stated so it can be CHECKED rather than trusted. The
//   earlier text here claimed "nothing is narrowed" and that every artifact
//   reason was preserved; a grep of this batch refutes that, so this is the
//   corrected accounting and the knob reduction is filed as CQ-U24-3:
//     · the `metric` knob's disabled reasons — followers-as-a-goal-metric, and
//       the posts reason — are preserved in substance on the `metric` knob.
//     · the artifact's `target` knob with its `Custom…` reason (:4003-4005) and
//       its `by` knob with its `Custom date…` reason (:4011-4013) have no knob
//       left to sit on. Both reasons said the same thing twice — this sheet is
//       chips only, and a number/a date needs a field it does not have — so
//       they are carried onto the ONE surviving affordance, the `goal` knob's
//       `New goal…` option, as a single reason naming BOTH halves. That is a
//       MERGE of two reasons into one, not a preservation of two.
//     · what is genuinely narrowed is composing an ARBITRARY target/date pair
//       from the sheet. That is deliberate, for the reason above: a composed
//       pair names a goal that exists in no store and has no captured baseline
//       to pace from. It is a narrowing, it is named, and it is not "for now".
// D-U24-8 · the artifact's `catalog` metric is a CROSS-PLATFORM SUM this app
//   computes and labels as computed. Here a metric goal names ONE platform and
//   ONE metric column, so the face's figure is a single platform's captured
//   value and needs no such disclaimer — it gains the opposite one instead: the
//   note names the platform, because a target against one platform's followers
//   is not a target against an audience.
// D-U24-9 · the bar draws CURRENT ÷ TARGET, which is what the value line above
//   it prints. The read model's own `pct` measures travel from the goal's
//   BASELINE to its target — a different quantity, and one whose bar would
//   contradict the pair printed on top of it. The note names both.
//
// No DOM write from `render()`, no `await` in `render()`, no `window.api` in
// this file, no wall clock, no inline `on*`.

import { registerWidget } from '../board.js';
import { absentHere, absentNote, noData } from '../../../components/absence.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { escapeHtml, getPlatformMeta, formatCompactNumber } from '../../../lib.js';
import { exact, dsp, dspRaw, nw } from '../../../adapters/_shared/format.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { datasetDate, daysBetween } from '../../../adapters/_shared/dataset-clock.js';
import { loadGoalsVM, matchedFigure } from '../../../adapters/goals-adapter.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

// ── THE PER-INSTANCE CACHE (same contract as account-card's) ───────────────
// Keyed by workspace as well as by instance id: `iid`s are per-board counters,
// so `goal-tracker#1` exists in two workspaces at once.
const READ = Object.create(null);
let ROSTER = null;
function remember(iid, value) {
  if (iid) READ[iid] = { wsId: activeWorkspaceId() || null, value };
  ROSTER = { wsId: activeWorkspaceId() || null, value };
  return value;
}
function readOf(item) {
  const e = item && item.iid ? READ[item.iid] : null;
  return (e && e.wsId === (activeWorkspaceId() || null)) ? e.value : null;
}
function rosterNow() {
  return (ROSTER && ROSTER.wsId === (activeWorkspaceId() || null)) ? ROSTER.value : null;
}

/**
 * goalRosterNow() — the active workspace's goals read (`{ goals, capturable }`)
 * or null. optimize-16: the new-goal sheet (screens/today/goal-form.js) reads
 * `capturable` from here so its platform options are the platforms this card's
 * own read says carry a capture — never a list invented beside it.
 */
export function goalRosterNow() { return rosterNow(); }

/** The one door this card lends the Quiet row and its own face (optimize-16). */
const NEW_GOAL_BTN = '<button type="button" class="gnew" data-action="goal-create-open">New goal…</button>';

/** A goal this card can pace: a metric target with a real number to move. */
function paceable(g) {
  return !!g && g.type === 'metric_target' && Number(g.target) > 0;
}
function goalLabel(g) {
  const metric = String(g.metricKey || 'value').replace(/_/g, ' ');
  const plat = g.platform ? getPlatformMeta(g.platform).name + ' ' : '';
  return (g.title || 'Untitled goal') + ' · ' + plat + metric;
}
function pickGoal(read, cfg) {
  const goals = (read && read.goals) || [];
  const want = cfg && cfg.goal != null ? String(cfg.goal) : null;
  if (want) {
    for (const g of goals) if (String(g.id) === want) return g;
    return null;
  }
  /* No goal chosen: the first PACEABLE goal this workspace holds. It is a
     fallback, not a choice made for the owner, and the note says which one. */
  for (const g of goals) if (paceable(g)) return g;
  return null;
}

/**
 * goalCalc(g) → the whole arithmetic, or null when the goal cannot be paced.
 *
 * `thin` is a typed outcome, not a zero: a goal with fewer than two captures
 * has a CURRENT but no measurable pace, and the face says that rather than
 * printing 0/wk.
 */
function goalCalc(g) {
  if (!paceable(g)) return null;
  const target = Number(g.target);
  const current = g.matched == null ? null : Number(g.matched);
  if (current == null || !Number.isFinite(current)) return null;
  const by = g.windowEnd || g.windowAnchor || null;
  /* FU-IMPORT import2: the pace is measured from the goal's own CAPTURES. A point
     the read model flags `imported` was read from a file (often rounded K/M), not
     captured, so it never enters the pace; the note counts what was left out. */
  const items = Array.isArray(g.contributingItems) ? g.contributingItems : [];
  const importedPoints = items.filter((p) => p && p.imported === true).length;
  const hist = items.length
    ? items
      .filter((p) => p && p.imported !== true && p.date && p.value != null && Number.isFinite(Number(p.value)))
      .map((p) => [String(p.date), Number(p.value)])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    : [];
  const currentAt = g.lastDataAt || (hist.length ? hist[hist.length - 1][0] : null);

  let pace = null;
  if (hist.length >= 2) {
    const last = hist[hist.length - 1];
    /* The last four weeks of the goal's own captures — the artifact's own pace
       span, expressed in days because these captures are not weekly. */
    let base = hist[0];
    for (const p of hist) {
      if (daysBetween(p[0], last[0]) <= 28) { base = p; break; }
    }
    /* MONTHLY CADENCE. Follower captures in this product can run a month or more
       apart, and then the 28-day window holds ONLY the latest capture — the span
       collapses to zero and the pace would be reported unmeasurable even though
       the goal holds a perfectly good pair of captures to measure across. When
       that happens the span widens to the capture immediately before the latest
       one, which is the shortest real interval this goal has. It is still a
       measured average over dates that exist; nothing is interpolated to a
       four-week grid. */
    if (base[0] === last[0]) base = hist[hist.length - 2];
    const days = daysBetween(base[0], last[0]);
    if (days > 0) {
      pace = {
        from: base[0], to: last[0], change: last[1] - base[1], days,
        actual: (last[1] - base[1]) / (days / 7),
      };
    }
  }

  const daysLeft = (by && currentAt) ? daysBetween(currentAt, by) : null;
  const weeksLeft = daysLeft == null ? null : daysLeft / 7;
  const remaining = target - current;
  const required = (weeksLeft == null || remaining <= 0 || weeksLeft <= 0)
    ? (remaining <= 0 ? 0 : null)
    : remaining / weeksLeft;

  return {
    g,
    by,
    target,
    current,
    currentAt,
    pace,
    required,
    weeksLeft,
    daysLeft,
    remaining,
    captures: hist.length,
    importedPoints,
    // ≈ / file-reading marks on CURRENT (read model flags; each true only when so).
    approx: g.matchedApprox === true,
    imported: g.matchedImported === true,
    // What CURRENT was read at: a capture, or a reading imported from a file.
    at: g.matchedImported === true ? 'file reading' : 'capture',
    // An unmet goal never prints 100.0%: 99,960 of 100,000 rounds up at one
    // decimal, so it is held just under the line until the target is reached.
    pct: Math.max(0, Math.min(current >= target ? 100 : 99.9, (current / target) * 100)),
    met: current >= target,
    ahead: (pace && required != null) ? pace.actual >= required : null,
  };
}

function statementOf(cfg, item) {
  const c = goalCalc(pickGoal(readOf(item), cfg));
  if (!c) return 'No goal is configured.';
  const unit = String(c.g.metricKey || 'value').replace(/_/g, ' ');
  if (c.met) return 'Target of ' + exact(c.target) + ' ' + unit + ' was already passed.';
  if (c.ahead == null) {
    return 'Target of ' + exact(c.target) + ' ' + unit
      + (c.by ? ' by ' + c.by : '') + ' — pace is not measurable from these captures.';
  }
  return (c.ahead ? 'On pace for ' : 'Behind pace for ') + exact(c.target) + ' ' + unit
    + (c.by ? ' by ' + c.by : '') + '.';
}

registerWidget('goal-tracker', {
  multi: true,

  /* optimize-16 · item 12. When this card folds into the Quiet row (no goal
     that can be paced, or none selected) its line still carries the way to
     make one — the same `goal-create-open` action the face offers. */
  quietAction() { return NEW_GOAL_BTN; },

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

  /* B13. The pace statement the title used to be is printed on the face as the
     verdict line and preserved verbatim at the top of the ⓘ. */
  title: 'Goal',
  tray: 'Goal',

  statement: statementOf,

  kicker(cfg, item) {
    const c = goalCalc(pickGoal(readOf(item), cfg));
    if (!c) return 'your goal · not a finding';
    return (formatCompactNumber(c.target) ?? '—')
      + (c.by ? ' by ' + c.by : '') + ' · your goal · not a finding';
  },

  stamp(cfg, item) {
    const c = goalCalc(pickGoal(readOf(item), cfg));
    return (c && c.currentAt) || '';
  },
  stampText(cfg, item) {
    return readOf(item) ? '' : 'capture not read yet';
  },

  note(cfg, item) {
    const read = readOf(item);
    if (!read) {
      return 'This card’s own read of the goals has not landed yet, so there is nothing to describe. '
        + 'Nothing on the face is a number; the card is waiting, not empty.';
    }
    const paceables = (read.goals || []).filter(paceable);
    if (!paceables.length) {
      return absentNote('goal with a measured target',
        'A goal here is paced against its own captured metric. ' + (read.goals || []).length
        + ' goal' + ((read.goals || []).length === 1 ? ' is' : 's are') + ' recorded for ' + ws()
        + ', and none of them targets a captured metric, so there is no pace to measure.',
        { stampIso: datasetDate() });
    }
    const c = goalCalc(pickGoal(read, cfg));
    if (!c) {
      return 'No goal is selected, so there is nothing to describe. ' + paceables.length
        + ' goal' + (paceables.length === 1 ? '' : 's') + ' in ' + ws() + ' can be paced; pick one '
        + 'in Edit widget. The card does not choose one for you.';
    }
    const auto = !(cfg && cfg.goal != null);
    const unit = String(c.g.metricKey || 'value').replace(/_/g, ' ');
    const plat = c.g.platform ? getPlatformMeta(c.g.platform).name : null;
    return statementOf(cfg, item) + ' '
      + 'This is a TARGET THE OWNER SET, not a finding the detector produced — no rule fired to put '
      + 'it here and nothing about it is an alarm. '
      + (auto ? 'No goal has been chosen on this card, so it shows the first one in ' + ws()
        + ' that can be paced: “' + (c.g.title || 'Untitled goal') + '”. ' : '')
      + 'Current is ' + matchedFigure(c.g, exact) + ' ' + unit
      + (plat ? ' on ' + plat : '') + (c.currentAt ? ' at the ' + c.currentAt + ' ' + c.at : '')
      + ' — one platform’s own '
      + (c.imported ? 'figure as imported from a file, not captured' : 'captured figure')
      + ', not a total across platforms and not a sum this app computed. '
      + (c.approx ? 'The file rounded it (K/M), so it reads ≈. ' : '')
      + (c.pace
        ? 'Actual pace is measured over ' + c.pace.days + ' days of this goal’s own captures, '
          + c.pace.from + ' → ' + c.pace.to + ', ' + (c.pace.change >= 0 ? '+' : '')
          + exact(c.pace.change) + ' — divided by those days and expressed per week. It is a measured '
          + 'average, not a trend line and not a forecast. '
        : 'Actual pace is NOT MEASURABLE: '
          + (c.captures < 2
            ? 'this goal holds ' + c.captures + ' capture'
              + (c.captures === 1 ? '' : 's') + ' inside its window, and a pace needs two. '
            : 'this goal’s ' + c.captures + ' captures inside its window all carry the same date, '
              + 'so there is no interval to divide the change by. ')
          + 'The card prints “—” rather than a zero, because not measured is not the same statement '
          + 'as did not move. ')
      + (c.importedPoints
        ? c.importedPoints + ' reading' + (c.importedPoints === 1 ? '' : 's')
          + ' imported from a file ' + (c.importedPoints === 1 ? 'is' : 'are')
          + ' left out of the pace: a file reading is not a capture. '
        : '')
      + (c.required != null && c.weeksLeft != null && c.weeksLeft > 0
        ? 'Required pace is the remaining ' + exact(Math.max(0, c.remaining)) + ' ' + unit
          + ' divided by the ' + c.weeksLeft.toFixed(1) + ' weeks between that ' + c.at + ' and ' + c.by
          + '. '
        : c.met
          ? 'Nothing remains to pace: the target is already passed. '
          : 'Required pace is NOT COMPUTABLE: this goal’s date is not after its latest capture, so '
            + 'there is no interval to divide the remainder by. ')
      + 'THE BAR IS CURRENT ÷ TARGET, which is the pair printed above it. The goals read model also '
      + 'carries a travel-from-baseline percentage; that is a different quantity and is not what is '
      + 'drawn here. '
      + 'Both paces are computed from CAPTURE dates; this page never reads a wall clock. The '
      + 'progress bar draws once to its real length and does not count up. '
      + (c.g.dataGapWarning ? String(c.g.dataGapWarning) + '. ' : '');
  },

  cat: 'Actions',
  desc: 'A target you set for a captured metric, with your real pace measured against the pace the date needs.',
  sizes: ['2x1', '1x1'],
  /* WAVE-B-3 · the declared size window. A goal is a bar and a pair of figures:
     it condenses honestly to 1x1 and has nothing to put in a 2x2, so the
     ceiling refuses it. */
  defaultSize: '2x1',
  minSize: '1x1',
  maxSize: '2x1',

  cfgDefault() { return { goal: null, metric: 'captured' }; },

  cfgSchema: [
    {
      key: 'goal',
      label: 'Goal',
      kind: 'choice',
      options() {
        const read = rosterNow();
        const goals = (read && read.goals) || [];
        if (!goals.length) {
          return [{
            v: null, lbl: 'No goal recorded', disabled: true,
            reason: 'a target and its date are a stored goal in this product, and this sheet is '
              + 'chips only — create one with “New goal” on the card (or its line in the Quiet row)',
          }];
        }
        return goals.map((g) => (paceable(g)
          ? { v: String(g.id), lbl: goalLabel(g) }
          : {
            v: String(g.id),
            lbl: g.title || 'Untitled goal',
            disabled: true,
            reason: 'this goal counts items rather than tracking a captured quantity, and a pace '
              + 'needs a measured series to be a pace — there is nothing here to divide by weeks',
          })).concat([{
          /* D-U24-7's merge point. The artifact disabled `Custom…` on `target`
             (:4003-4005) and `Custom date…` on `by` (:4011-4013) for one and
             the same reason — a custom target needs a NUMBER field and a custom
             date needs a DATE field, and this sheet is chips only. Those two
             knobs are gone here, so both halves of that reason are spelled out
             on the one option that replaces them, rather than dropped. */
          v: 'new', lbl: 'New goal…', disabled: true,
          reason: 'a custom target needs a number field and a custom date needs a date field, and '
            + 'this sheet is chips only — and in this product the two are not chosen separately '
            + 'anyway: a target and its date are one stored goal, created with “New goal” on the '
            + 'card itself',
        }]);
      },
    },
    {
      key: 'metric',
      label: 'Measure',
      kind: 'choice',
      options() {
        return [
          { v: 'captured', lbl: 'The goal’s own captured metric' },
          {
            v: 'followers', lbl: 'Total followers', disabled: true,
            reason: 'follower captures are per account and monthly, and summing seventeen accounts across '
              + 'platforms would add counts the platforms define differently — there is no honest '
              + 'single total to track a target against. As a SHARE denominator it is usable, which '
              + 'is exactly what the Follower mix widget does',
          },
          {
            v: 'posts', lbl: 'Posts published', disabled: true,
            reason: 'posts are captured as a list, not as a running count — a published-count series '
              + 'could be derived but isn’t wired here yet, so there is nothing to track a target '
              + 'against',
          },
        ];
      },
    },
  ],

  async load(cfg, api) {
    return remember(api && api.iid, await loadGoalsVM(api && api.accountId));
  },

  /* B12 BUDGET — goal-tracker.
       1x1 : value/target · track · ONE caption (both dates unbreakable)
       2x1 : value/target · track · the pace pair on one line · the verdict
     The method label leaves both faces: it is the first thing the ⓘ says, and at
     1x1 it was 16 of the 61 available pixels. */
  render(cfg, item, data) {
    const size = (item && item.size) || '2x1';
    const read = data || readOf(item);
    if (!read) return noData('This card has not read its goals yet.', '', { size });

    const paceables = (read.goals || []).filter(paceable);
    if (!paceables.length) {
      return absentHere('goal with a measured target',
        'A goal here is paced against its own captured metric. ' + (read.goals || []).length
        + ' goal' + ((read.goals || []).length === 1 ? ' is' : 's are') + ' recorded, and none of '
        + 'them targets a captured metric, so there is no pace to measure and no bar to draw.',
        { workspace: ws(), size, stampIso: datasetDate() });
    }

    const c = goalCalc(pickGoal(read, cfg));
    if (!c) {
      return noData('No goal is selected.',
        'Pick a goal in Edit widget. The card does not choose one for you.', { size });
    }

    const head = '<div class="goal gc">'
      + '<div class="gv">' + escapeHtml(matchedFigure(c.g, exact)) + '<span class="gvt"> of ' + exact(c.target)
      + '</span></div>'
      + '<div class="gtrk"><i style="width:' + c.pct.toFixed(1) + '%"></i></div>'
      /* ONE caption at 1x1, per the matrix: the target is already printed in the
         value line above, so the capture it was read at is what this adds. */
      + (size === '1x1'
        ? '<div class="gmark"><span>' + (c.currentAt ? dsp(c.currentAt) + ' ' + c.at + ' · ' : '')
          + escapeHtml(fmtPct(c.pct)) + '</span></div>'
        : '');
    if (size === '1x1') return head + '</div>';

    const verdict = c.met
      ? 'Target already passed' + (c.currentAt ? ' at the ' + dspRaw(c.currentAt) + ' ' + c.at + '.' : '.')
      : c.ahead == null
        ? 'No pace to compare: this goal’s captures do not support one.'
        : c.ahead
          ? 'Ahead by ' + exact(Math.round(c.pace.actual - c.required)) + '/wk against what the date needs.'
          : 'Behind by ' + exact(Math.round(c.required - c.pace.actual)) + '/wk against what the date needs.';

    return head
      + '<div class="gpace gpline">'
      + '<div class="gp"><div class="gpk">actual</div>'
      + '<div class="gpv">' + (c.pace ? nw(exact(Math.round(c.pace.actual)) + '/wk') : nw('—'))
      + '</div></div>'
      + '<div class="gp"><div class="gpk">required</div>'
      + '<div class="gpv">' + (c.required != null ? nw(exact(Math.round(c.required)) + '/wk') : nw('—'))
      + '</div></div>'
      + '</div>'
      /* Three states, three tones — and the third is NEUTRAL on purpose: an
         unmeasurable pace is not "behind", and colouring it as one would be the
         card asserting a verdict it just said it cannot reach. */
      + '<div class="gverdict gvc'
      + ((c.met || c.ahead === true) ? ' ahead' : (c.ahead === false ? ' behind' : '')) + '">'
      + escapeHtml(verdict) + NEW_GOAL_BTN + '</div>'
      + '</div>';
  },
});
