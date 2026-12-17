'use strict';

// electron/shared/platform-roster.js
//
// Single backend source of truth for platform universe definitions.
//
// Three named sets, each as a frozen array of canonical platform keys:
//
//   STREAMING_CAPTURE_PLATFORMS
//     The 7 in-app capture window platforms (streaming + pitching).
//     Used by: sync scard denominator, sync adapter CAPTURE_PLATFORMS,
//     health connections probe count.
//
//   PITCHING_PLATFORMS
//     The 3 pitching service keys within the capture set.
//
//   CONNECTABLE_API_PLATFORMS
//     Platforms that have OAuth / credential connections in the
//     Connections screen (electron/connections/ipc-handlers.js
//     listAllStatuses). Used by: diagnostics runConnectionProbes total
//     and the Connections screen's own count.
//
// These sets describe TODAY'S truth. When a new platform is added,
// update it here — every consumer derives counts from these constants
// rather than hardcoding their own magic numbers.
//
// NOTE: renderer/social/screens/sync/adapter.js maintains its own
// CAPTURE_PLATFORMS array (renderer cannot require electron modules).
// Tests pin the two against each other (tests/platform-roster.test.js).

// ── Streaming + pitching capture platforms ────────────────────────────────────
// Ordered as they appear on the Sync screen (streaming first, pitching last).

const STREAMING_CAPTURE_PLATFORMS = Object.freeze([
  'spotify',        // Spotify for Artists
  'apple',          // Apple Music for Artists
  'amazon',         // Amazon Music for Artists
  'pandora',        // Pandora AMP
  'groover',        // Groover (pitching)
  'submithub',      // SubmitHub (pitching)
  'dailyplaylists', // Daily Playlists (pitching)
]);

const PITCHING_PLATFORMS = Object.freeze([
  'groover',
  'submithub',
  'dailyplaylists',
]);

// ── Official API / credential-connected platforms ─────────────────────────────
// Mirrors the platforms returned by listAllStatuses() in
// electron/connections/ipc-handlers.js:
//   instagram, tiktok, youtube, soundcloud, spotify, bluesky
// (Twitch uses settings.json credentials, not the secret store — included
// here as a connectable-API platform for display/count purposes.)

const CONNECTABLE_API_PLATFORMS = Object.freeze([
  'instagram',
  'tiktok',
  'youtube',
  'soundcloud',
  'spotify',
  'bluesky',
  'twitch',
]);

module.exports = {
  STREAMING_CAPTURE_PLATFORMS,
  PITCHING_PLATFORMS,
  CONNECTABLE_API_PLATFORMS,
};
