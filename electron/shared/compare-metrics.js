'use strict';
// electron/shared/compare-metrics.js — single source of truth for Compare metric list.
// CJS module (backend-compatible). The renderer mirrors this in
// renderer/social/adapters/compare-metrics.js; a sync test asserts the two key
// arrays are identical (follow the pattern of renderer/utils/analysis-constants.js).

const COMPARE_METRICS = [
  { key: 'total_engagement', label: 'Total engagement', format: 'count', needsViews: false },
  { key: 'engagement_rate',  label: 'Engagement rate',  format: 'rate',  needsViews: true  },
  { key: 'views',            label: 'Views',            format: 'count', needsViews: true  },
  { key: 'likes',            label: 'Likes',            format: 'count', needsViews: false },
  { key: 'comments',         label: 'Comments',         format: 'count', needsViews: false },
];

const COMPARE_METRIC_KEYS = Object.freeze(COMPARE_METRICS.map((m) => m.key));

module.exports = { COMPARE_METRICS, COMPARE_METRIC_KEYS };
