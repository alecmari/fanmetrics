'use strict';

// Activity-surface broadcast — the single copy.
//
// Both desktop collection runners (electron/scraper-runner.js,
// electron/comments-runner.js) ping every open window whenever a run starts,
// finishes, or is cancelled. Until S2-P8-P2 each runner carried its own
// byte-for-byte copy of this function (scraper-runner.js:64-77,
// comments-runner.js:43-56). Two copies of a broadcast is two chances for the
// surfaces to disagree: a fix to the destroyed-window handling, a change to the
// payload shape, or a channel rename applied to one copy and not the other
// would have silently made one runner's runs invisible in a second window.
//
// WHY IT LIVES HERE. Both callers are trailer code, but this module is not: it
// is window/IPC fan-out with no collection knowledge, and it must be importable
// by both runners without either importing the other (scraper-runner already
// lazily requires comments-runner for the comments chase — a helper in either
// runner would close that into a cycle). electron/shared/** is outside every
// tree named in tests/collector-import-boundary.test.js (TRAILER_TREES), so a
// permanent-core module may reach it, and neither boundary assertion is touched:
// this file requires nothing from src/scrapers/** or any trailer tree.
//
// DELIBERATELY PAYLOAD-FREE. The renderer re-reads v2:activity:load when it
// hears this — the full payload is not shipped because scrape_runs is the source
// of truth and a stale cached row on either side would be worse than a cheap
// re-fetch.

const { BrowserWindow } = require('electron');
const { CHANNELS } = require('../ipc-contract');

/**
 * Ping every open window that the activity surface should re-read.
 *
 * Never throws: a broadcast failure must not abort the run that triggered it.
 *
 * @param {string} reason  why the surface changed ('start' | 'finish' | 'cancel-all' | …)
 * @param {string|null} runId  the run this concerns, when there is exactly one
 */
function broadcastActivityUpdate(reason, runId) {
  try {
    const wins = BrowserWindow.getAllWindows();
    const payload = { reason, runId: runId || null, at: new Date().toISOString() };
    for (const w of wins) {
      if (w.isDestroyed()) continue;
      // Per-send try: a window destroyed between isDestroyed() and send()
      // throws, and the throw would otherwise break the loop and silently
      // skip notifying the other windows.
      try { w.webContents.send(CHANNELS.ACTIVITY.UPDATE, payload); }
      catch (_) { /* window torn down mid-broadcast */ }
    }
  } catch (_) { /* preload/test contexts without BrowserWindow are a no-op */ }
}

module.exports = { broadcastActivityUpdate };
