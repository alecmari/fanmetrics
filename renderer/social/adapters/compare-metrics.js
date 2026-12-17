// adapters/compare-metrics.js — renderer-side ESM mirror of electron/shared/compare-metrics.js.
// Keep in sync with the backend module. A test (tests/compare-customization.test.js)
// asserts the two files' COMPARE_METRIC_KEYS arrays are identical — if you add a
// metric here, add it there too (and vice versa). Follow the pattern of
// renderer/utils/analysis-constants.js which exists for the same reason.

export const COMPARE_METRICS = [
  { key: 'total_engagement', label: 'Total engagement', format: 'count', needsViews: false },
  { key: 'engagement_rate',  label: 'Engagement rate',  format: 'rate',  needsViews: true  },
  { key: 'views',            label: 'Views',            format: 'count', needsViews: true  },
  { key: 'likes',            label: 'Likes',            format: 'count', needsViews: false },
  { key: 'comments',         label: 'Comments',         format: 'count', needsViews: false },
];

export const COMPARE_METRIC_KEYS = COMPARE_METRICS.map((m) => m.key);
