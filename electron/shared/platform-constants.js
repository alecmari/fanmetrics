'use strict';

// electron/shared/platform-constants.js
//
// Single source of truth for the set of BASE platforms that are driven through
// a real browser session (one persistent storage.json per base). Membership
// gates several behaviours that must stay in lock-step:
//   - shared-session serialization + browser-launch concurrency (scraper-runner)
//   - browser-driven comment collection (comments-runner)
//   - session-handle path-safety validation (shared/validate)
//
// Previously this identical Set was copy-pasted in 4–5 places (DEEP-034); adding
// a new browser-driven platform meant editing every copy or it would silently
// not be session-serialized / comment-collected / refresh-gated. Import from
// here instead.
//
// Pure, dependency-free CommonJS so it can be required from the main process,
// the scrapers layer, and tests alike.

const BROWSER_SESSION_BASES = new Set(['instagram', 'facebook', 'tiktok']);

module.exports = { BROWSER_SESSION_BASES };
