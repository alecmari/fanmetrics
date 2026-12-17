// renderer/social/constants.js
//
// GENERATED FILE — DO NOT EDIT BY HAND.
// Source of truth: electron/v2/read-models/_metric-capability.js
// Regenerate:      node scripts/gen-renderer-constants.mjs
// Guarded by:      tests/renderer-constants-mirror.test.js (byte-compare)
//
// HARD-019: this file was hand-maintained and drifted from the main process
// (it still listed facebook as a no-views platform long after the read models
// removed it, which disabled the Facebook chip on Compare and printed a false
// "Facebook has no view data" note over real Facebook view counts). Editing it
// here now only guarantees the next regeneration silently reverts you — change
// electron/v2/read-models/_metric-capability.js instead.
//
// These sets answer PLATFORM-level questions only (may this platform ever have
// a value for this metric?). Per-POST capability — post type, and whether a
// stored 0 is a measurement or a failed read — is decided in the main process
// by _metric-capability.js and arrives here already nulled.

export const PLATFORMS_NO_VIEWS = new Set(['bluesky']);
export const PLATFORMS_NO_SHARES = new Set(['instagram', 'youtube', 'youtubemusic', 'twitch', 'spotify', 'soundcloud']);
export const PLATFORMS_NO_SAVES = new Set(['facebook', 'instagram', 'youtube', 'youtubemusic', 'twitch', 'spotify', 'soundcloud']);
