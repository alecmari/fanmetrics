'use strict';

// Shared base-platform fold.
//
// Extracted VERBATIM (in behavior) from sync-read-model.js's local
// `_baseService` so both that read-model and freshness-board-read-model.js
// share a single source of truth and a third drifting copy can't appear.
//
// Folds a release_metric_points / connection platform_key down to its BASE
// service: youtubemusic→youtube, applemusic→apple, and a compound `_<n>`
// account suffix (instagram_2 → instagram) is stripped. Everything else passes
// through lowercased.
//
// The renderer keeps its own copy in discography/adapter.js; this is the main
// (Node) authority and must stay in lockstep with it.
function getBaseService(platformKey) {
  const k = String(platformKey || '').toLowerCase().replace(/_\d+$/, '');
  if (k === 'applemusic') return 'apple';
  if (k === 'youtubemusic') return 'youtube';
  return k;
}

// Back-compat alias for the original private name, so call sites that referenced
// `_baseService` can require it under the familiar identifier.
const _baseService = getBaseService;

module.exports = { getBaseService, _baseService };
