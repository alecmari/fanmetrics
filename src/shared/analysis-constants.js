// Shared analysis thresholds. Imported by both the electron/ai stats layer
// and the renderer heatmap component so the minimum-sample rules stay in sync.

const MIN_POSTS_PER_SLOT = 3;
const MIN_TOTAL_POSTS_FOR_HEATMAP = 14;
const MIN_TAG_USE_COUNT = 2;

module.exports = {
  MIN_POSTS_PER_SLOT,
  MIN_TOTAL_POSTS_FOR_HEATMAP,
  MIN_TAG_USE_COUNT,
};
