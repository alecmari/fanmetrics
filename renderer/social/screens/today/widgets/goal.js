// screens/today/widgets/goal.js — 2026-09-27 optimize-16 widgets-7.
//
// GOAL — the 7th of the 7 owner-approved kinds, rebuilt on wk-anatomy. Reads
// the SAME goals read/adapter goal-tracker.js already owns
// (adapters/goals-adapter.js loadGoalsVM) — no new IPC, no second read model.
// This is a lighter face than goal-tracker.js's own pace arithmetic (actual
// vs. required pace, ahead/behind): that card stays registered and reachable
// for any board that already placed it, but the gallery now offers ONLY this
// kind (migration.js maps old goal-tracker placements onto it). The face here
// is the two numbers a small card can hold honestly — current and target —
// plus how far along that is, in words. It is a TARGET THE OWNER SET, never a
// finding: no severity pip, no alarm tint.
//   S  current of target
//   M  + percent-of-target in words
//   L  + up to 5 other goals, each with its own current/target
//
// The card doors to Music (board.js SOURCES 'goal': same as goal-tracker),
// and the "New goal" affordance is goal-tracker's own door
// (`data-action="goal-create-open"`, components/goal-editor.js) — one editor,
// not a second one built for this kind.

import { registerWidget } from '../board.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { getPlatformMeta } from '../../../lib.js';
import { exact } from '../../../adapters/_shared/format.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { loadGoalsVM, matchedFigure } from '../../../adapters/goals-adapter.js';
import { KIND_SIZES, bodyHTML, emptyHTML } from './wk-anatomy.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

const NEW_GOAL_BTN = '<button type="button" class="gnew" data-action="goal-create-open">New goal…</button>';

function paceable(g) { return !!g && g.type === 'metric_target' && Number(g.target) > 0; }
function goalLabel(g) {
  const metric = String(g.metricKey || 'value').replace(/_/g, ' ');
  const plat = g.platform ? getPlatformMeta(g.platform).name + ' ' : '';
  return (g.title || 'Untitled goal') + ' · ' + plat + metric;
}

let CACHE = { wsId: null, goals: [] };
function dataFor() { return CACHE.wsId === (activeWorkspaceId() || null) ? CACHE.goals : null; }
function pickGoal(cfg) {
  const goals = dataFor() || [];
  const want = cfg && cfg.goal != null ? String(cfg.goal) : null;
  if (want) return goals.find((g) => String(g.id) === want) || null;
  return goals.find(paceable) || null;
}

registerWidget('goal', {
  multi: true,
  title: 'Goal',
  tray: 'Goal',
  cat: 'Actions',
  quietAction() { return NEW_GOAL_BTN; },
  keepCfg: true,
  desc: 'A target you set for a captured metric — current, target, and how far along that is.',
  kicker(cfg) {
    const g = pickGoal(cfg);
    return g ? goalLabel(g) + ' · your goal · not a finding' : 'your goal · not a finding';
  },
  note(cfg) {
    const goals = dataFor();
    if (!goals) return 'This card’s own read of the goals has not landed yet.';
    const g = pickGoal(cfg);
    if (!g) {
      return 'A goal here is a target you set for a captured metric. ' + goals.length
        + ' goal' + (goals.length === 1 ? ' is' : 's are') + ' recorded for ' + ws()
        + (goals.length ? ', and none targets a captured metric.' : '.')
        + ' This is a target you set, not a finding the detector produced.';
    }
    const unit = String(g.metricKey || 'value').replace(/_/g, ' ');
    const plat = g.platform ? getPlatformMeta(g.platform).name : null;
    return 'THIS IS A TARGET YOU SET, not a finding — no rule fired to put it here. Current is '
      + matchedFigure(g, exact) + ' ' + unit + (plat ? ' on ' + plat : '') + ' of a target of ' + exact(g.target) + '. '
      + (g.matchedImported === true
        ? 'That figure was imported from a file, not captured' + (g.matchedApprox === true ? ', and the file rounded it (≈)' : '') + '. '
        : '')
      + 'For the pace this goal is being kept at — actual vs. required, measured from its own captures — '
      + 'see the goal in Music.';
  },
  sizes: KIND_SIZES.slice(),
  defaultSize: '2x1',

  cfgDefault() { return { goal: null }; },
  cfgSchema: [
    {
      key: 'goal',
      label: 'Goal',
      kind: 'choice',
      options() {
        const goals = dataFor() || [];
        if (!goals.length) {
          return [{
            v: null, lbl: 'No goal recorded', disabled: true,
            reason: 'create one with “New goal” on the card',
          }];
        }
        return goals.map((g) => (paceable(g)
          ? { v: String(g.id), lbl: goalLabel(g) }
          : { v: String(g.id), lbl: g.title || 'Untitled goal', disabled: true, reason: 'this goal does not target a captured metric' }));
      },
    },
  ],

  async load(cfg, api) {
    const wsId = (api && api.accountId) || null;
    const vm = await loadGoalsVM(wsId);
    CACHE = { wsId: activeWorkspaceId() || wsId || null, goals: (vm && vm.goals) || [] };
    return CACHE.goals;
  },

  render(cfg, item, data) {
    const size = (item && item.size) || '2x1';
    const goals = data || dataFor();
    if (!goals) return emptyHTML(size, ws(), 'This card has not read its goals yet.');
    const g = pickGoal(cfg);
    if (!g || g.matched == null) {
      return emptyHTML(size, ws(), 'Set a goal…');
    }
    const unit = String(g.metricKey || 'value').replace(/_/g, ' ');
    const win = ws() + ' · ' + (g.platform ? getPlatformMeta(g.platform).name + ' ' : '') + unit;
    const target = Number(g.target);
    const current = Number(g.matched);
    const pct = Number.isFinite(target) && target > 0
      ? Math.max(0, Math.min(current >= target ? 100 : 99.9, (current / target) * 100)) : null;
    const hero = matchedFigure(g, exact); // ≈ when the figure is a rounded K/M import
    const sup = 'of ' + exact(target) + ' target' + (pct != null ? ' · ' + fmtPct(pct) : '');
    if (size === '1x1') return bodyHTML({ size, win, hero, sup });
    let list = null;
    if (size === '2x2') {
      const others = goals.filter((x) => paceable(x) && String(x.id) !== String(g.id)).slice(0, 5);
      list = others.length
        ? others.map((x) => ({ label: goalLabel(x), value: matchedFigure(x, exact) + ' of ' + exact(x.target) }))
        : [{ label: 'No other goals recorded', value: '' }];
    }
    return bodyHTML({ size, win, hero, sup, list });
  },
});
