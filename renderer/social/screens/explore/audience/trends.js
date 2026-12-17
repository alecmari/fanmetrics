// screens/explore/audience/trends.js — release-18 insights (2026-10-26).
//
// "Trends": one calm arrow and one sentence per core metric — the last 90 days'
// average against the last 365 days' (Apple Fitness's model). Drawn under the
// Followers over time panels from the page model's `longTrends`
// (adapters/_shared/long-trends.js shapeLongTrends). Rules:
//
//   · hidden entirely until a metric has 180 days of history (no rows → '');
//   · the arrow carries the direction by SHAPE; no red, no green — every row
//     is the same quiet ink;
//   · a down arrow carries exactly one neutral suggestion, on its own line;
//   · the windows are FIXED (release-18 qf-numbers): a trend is long-window by
//     definition, so the block keeps "Last 90 days vs last year" at any page
//     scope (7 days, 30 days, …) and says so in its ⓘ — it never pretends to
//     follow the page's range.
//
// Pure: model in, HTML out; every string escaped.

import { escapeHtml } from '../../../lib.js';
import { infoTip } from '../../../components/figure-kit.js';

const e = escapeHtml;

const ABOUT = 'Each row compares the average of the last 90 days with the average of the last 365 days, '
  + 'ending on the newest reading. Followers are compared as average gain per day, monthly listeners as '
  + 'their average reading, posts as posts per week. A metric appears once it has 180 days of history. '
  + 'Trends are long-window by definition, so they stay the last 90 days against the last year whatever range the page shows.';

const WORD = Object.freeze({ up: 'Up', down: 'Down', flat: 'Steady' });

/** renderLongTrends(model) → the Trends block, or '' when nothing is ready. */
export function renderLongTrends(model) {
  if (!model || model.ready !== true || !Array.isArray(model.rows) || !model.rows.length) return '';
  const rows = model.rows.map((r) => `<li class="ins-trend" data-trend="${e(r.direction)}">`
    + `<span class="ins-trend__arrow" aria-hidden="true">${e(r.arrow)}</span>`
    + `<span class="ins-trend__txt"><span class="sr-only">${e(WORD[r.direction] || '')}. </span>${e(r.sentence)}`
    + (r.suggestion ? `<span class="ins-trend__tip">${e(r.suggestion)}</span>` : '')
    + '</span></li>').join('');
  const more = model.more > 0
    ? `<p class="ins-trends__more">${e(`${model.more} more ${model.more === 1 ? 'metric has' : 'metrics have'} a trend; the largest accounts are shown.`)}</p>`
    : '';
  return '<div class="ins-trends" data-kind="long-trends">'
    + `<p class="ins-trends__k">Trends · Last 90 days vs last year${infoTip(ABOUT, { label: 'About trends' })}</p>`
    + `<ul class="ins-trends__list">${rows}</ul>${more}</div>`;
}
