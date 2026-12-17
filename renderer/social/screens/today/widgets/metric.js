// screens/today/widgets/metric.js — 2026-09-27 optimize-16 widgets-7.
//
// METRIC — the 4th of the 7 owner-approved kinds. Absorbs metric-chart /
// trends for the Today board: ONE account's ONE metric, read from the same
// follower-capture model account-card.js already owns (no second read, no new
// IPC). Hero is this week's change against the usual week — chart-kernel's
// documented weeklyChange / renderWeeklySpark pair, the same kernel streams.js
// already uses for Spotify's own weekly figure — with a Total face toggle that
// swaps the hero for the account's own latest captured total.
//   S  hero (change or total) + usual words
//   M  + 12 weekly-change bars
//   L  + the account's own last 5 captures, dated
//
// Only `followers` carries a per-account capture series in this dataset (the
// same fact metric-chart.js states); the metric knob's other options are
// disabled chips carrying that reason rather than drawn from a substitute.

import { registerWidget } from '../board.js';
import { activeWorkspaceName } from '../workspace.js';
import { getPlatformMeta } from '../../../lib.js';
import { exact } from '../../../adapters/_shared/format.js';
import { fmtDay } from '../../../lib/passport-format.js';
import { correctedMark } from '../../../components/correct-number.js';
import {
  accName, accHandle, accountOptions, accountsNow, accountById,
  loadAccountModel, rememberModel, modelOf, noAccountsBlock, noAccountsNote,
} from './account-card.js';
import {
  KIND_SIZES, bodyHTML, emptyHTML, weeklyModel, usualWords, sparkHTML,
} from './wk-anatomy.js';

function who() { return activeWorkspaceName() || 'This artist'; }

/** pickAccount(model, cfg) → the configured account, or the artist's first. */
export function pickAccount(model, cfg) {
  const all = (model && model.accounts) || [];
  if (!all.length) return null;
  const want = cfg && cfg.account != null ? String(cfg.account) : null;
  if (want) {
    const hit = all.find((a) => a.id === want);
    if (hit) return hit;
  }
  return all[0];
}

/** isHeroCorrected(a, face) → the hero rests on a person-corrected capture: the latest one (Total), or any in the last fortnight of captures (Change). */
export function isHeroCorrected(a, face) {
  const dates = (a && Array.isArray(a.correctedDates)) ? a.correctedDates : [];
  if (!dates.length || !a.series || !a.series.length) return false;
  const latest = a.series[a.series.length - 1][0];
  if (face === 'total') return dates.includes(latest);
  const cut = new Date(Date.parse(latest) - 14 * 86400000).toISOString().slice(0, 10);
  return dates.some((d) => d >= cut && d <= latest);
}

/** toPoints(series) → `[{date,value}]` from the account model's `[iso,value]` pairs. */
function toPoints(series) {
  return (Array.isArray(series) ? series : [])
    .filter((p) => Array.isArray(p) && p[0] != null && Number.isFinite(Number(p[1])))
    .map((p) => ({ date: p[0], value: Number(p[1]) }));
}

registerWidget('metric', {
  title: 'Metric',
  tray: 'Metric',
  cat: 'Accounts',
  desc: 'One account, one metric — this week’s change against the usual week, or the account’s own total.',
  kicker(cfg, item) {
    const a = pickAccount(modelOf(item), cfg);
    const name = a ? getPlatformMeta(a.plat).name + ' · ' + accName(a) : 'no account read yet';
    return 'followers · ' + name;
  },
  note(cfg, item) {
    const model = modelOf(item);
    if (!model) {
      return 'This card’s own read of the follower captures has not landed yet, so there is nothing to '
        + 'describe. No figure on the face is a figure: the card is waiting, not empty.';
    }
    if (!model.accounts.length) return noAccountsNote(model);
    const a = pickAccount(model, cfg);
    if (!a) return 'No account is selected. Pick one in Edit widget.';
    const m = weeklyModel(toPoints(a.series));
    const usual = usualWords(m, a.plat);
    return 'followers is the only per-account metric with a capture series in this dataset; the other '
      + 'metric chips are disabled with that reason rather than drawn from a substitute. '
      + 'The hero is this account’s change over the last 7 days against ' + (usual || 'a usual week not yet measurable')
      + ', or — with the Total face toggle — the account’s own latest captured total, never a sum across '
      + 'accounts or platforms. The 12 bars are the same weekly-change kernel Streams uses.';
  },
  sizes: KIND_SIZES.slice(),
  defaultSize: '2x1',

  /* D-U24-12 · `keepCfg`, as on account-card, goal, countdown, goal-tracker
     and metric-chart (1.9 Plan D Today T11, I-PRE-1). The account knob's
     roster is a read, empty while the stored board is checked at load, so
     without this the chosen account is erased on every launch. `render()`
     resolves a missing or unknown account with `pickAccount` and reads the
     face as `'total'` or else `'change'`, so a kept cfg cannot break it. */
  keepCfg: true,

  cfgDefault() { return { account: null, metric: 'followers', face: 'change' }; },
  cfgSchema: [
    {
      key: 'account',
      label: 'Account',
      kind: 'choice',
      options() {
        const all = accountOptions();
        if (!all.length) {
          return [{
            v: null, lbl: 'No account read yet', disabled: true,
            reason: 'this card reads the workspace’s follower captures itself, and no account carries one yet',
          }];
        }
        return all.map((o) => ({ v: o.v, lbl: o.lbl }));
      },
    },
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
        ];
      },
    },
    {
      key: 'face',
      label: 'Face',
      kind: 'choice',
      options() {
        return [
          { v: 'change', lbl: 'This week’s change' },
          { v: 'total', lbl: 'Account total' },
        ];
      },
    },
  ],

  async load(cfg, api) {
    return rememberModel(api && api.iid, await loadAccountModel(api));
  },

  render(cfg, item, data) {
    const size = (item && item.size) || '2x1';
    const model = data || modelOf(item);
    if (!model) return emptyHTML(size, who(), 'This card has not read its captures yet.');
    if (!model.accounts.length) return noAccountsBlock(model, size);

    const a = pickAccount(model, cfg);
    if (!a) {
      return emptyHTML(size, who(), 'No account is selected. Pick one in Edit widget.');
    }
    const win = who() + ' · ' + getPlatformMeta(a.plat).name + ' · ' + accName(a);
    const m = weeklyModel(toPoints(a.series));
    const face = (cfg && cfg.face) === 'total' ? 'total' : 'change';
    const latest = a.series && a.series.length ? a.series[a.series.length - 1] : null;

    let hero;
    let unit = 'followers';
    let sup;
    if (face === 'total') {
      if (!latest) return emptyHTML(size, win, 'No capture is held for this account yet.');
      hero = exact(latest[1]);
      sup = 'as of ' + fmtDay(latest[0]);
    } else if (m && m.current != null) {
      const change = m.current.value != null ? m.current.value : null;
      hero = change == null ? 'No figure' : (change >= 0 ? '+' : '') + exact(change);
      unit = 'this week';
      const usual = usualWords(m, a.plat);
      sup = usual ? usual.charAt(0).toUpperCase() + usual.slice(1) : 'No usual week yet';
    } else {
      return emptyHTML(size, win, a.series && a.series.length
        ? 'Not enough captures yet to measure a week’s change for this account.'
        : 'No capture is held for this account yet.');
    }

    const spark = size === '1x1' ? '' : sparkHTML(m);
    let list = null;
    if (size === '2x2') {
      const rows = (Array.isArray(a.series) ? a.series.slice(-5).reverse() : []);
      list = rows.length
        ? rows.map((p) => ({ label: fmtDay(p[0]), value: exact(p[1]) }))
        : [{ label: 'No capture held yet', value: '' }];
    }
    return bodyHTML({ size, win, hero, heroMark: isHeroCorrected(a, face) ? correctedMark({ compact: true }) : '', heroUnit: unit, sup, spark, list });
  },
});
