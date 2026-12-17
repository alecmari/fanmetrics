'use strict';

// The one rule for "a cover a person set by hand" (a release payload's
// artworkUrl / artworkSource). The automatic cover chain (auto-cover.js
// applyCover) never overwrites such a cover, and the team-sync demotion hold
// (v2/sync/edition-build.js, hold v3) counts a change to it as a person's edit.
// Both read this function, so they cannot drift apart
// (tests/r19-a-hand-set-cover.test.js).
//
// Hand-set: artworkSource 'manual' (an upload since 1.8.3), or a data: URL
// whatever its source says. Only a person's upload stores a data: URL
// (ipc-handlers UPLOAD_ARTWORK -> releases.setReleaseArtwork); every automatic
// writer stores an https: or sa-cover: URL (applyCover refuses anything else).
// Uploads made before 1.8.3 kept the source they replaced ('capture', 'lookup')
// or none, so the source label of a data: cover is not trusted.
// No dependencies: the sync cross-check worker loads it outside Electron.
function isHandSetCover(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.artworkSource === 'manual') return true;
  return typeof payload.artworkUrl === 'string' && /^data:/i.test(payload.artworkUrl);
}

module.exports = { isHandSetCover };
