'use strict';

/**
 * tiktok-debug-capture.js
 *
 * Best-effort failure artifact writer for TikTok comment scraping.
 * Called when the Comments tab never renders even after a patient serial retry —
 * writes a screenshot, page HTML, and a DOM probe report so we can diagnose
 * exactly what TikTok served (login wall, captcha, degraded layout, etc.).
 *
 * MUST NEVER THROW — everything is wrapped in try/catch.
 * Returns the artifact directory path on success, or null on any failure.
 */

const fs = require('fs');
const path = require('path');

// Gracefully load the project logger; fall back to console if unavailable.
let logger;
try {
  logger = require('../src/utils/logger');
} catch (_) {
  logger = { info: console.info.bind(console), warn: console.warn.bind(console) };
}

/**
 * Probes the TikTok DOM for Comments-tab candidates and diagnostic markers.
 * Runs inside page.evaluate() — no Node.js APIs available.
 */
function _buildProbeScript() {
  return async function domProbe() {
    const probe = {};

    // Helper: check presence + count + visible text for a CSS selector.
    const probeSelector = (sel) => {
      const els = Array.from(document.querySelectorAll(sel));
      return {
        found: els.length > 0,
        count: els.length,
        texts: els.slice(0, 5).map(el => (el.textContent || '').trim().slice(0, 120)),
      };
    };

    // Primary Comments-tab candidates.
    probe['[data-e2e="comment-icon"]']   = probeSelector('[data-e2e="comment-icon"]');
    probe['[data-e2e="browse-comment"]'] = probeSelector('[data-e2e="browse-comment"]');
    probe['[data-e2e="comment-count"]']  = probeSelector('[data-e2e="comment-count"]');

    // All elements with "comment" in their data-e2e attribute.
    const commentEls = Array.from(document.querySelectorAll('[data-e2e*="comment"]'));
    probe['[data-e2e*="comment"] (all)'] = commentEls.slice(0, 20).map(el => ({
      'data-e2e': el.getAttribute('data-e2e'),
      text: (el.textContent || '').trim().slice(0, 100),
    }));

    // Login wall / captcha markers.
    probe.loginWall = {
      loginSelector: probeSelector('[data-e2e*="login"]').found,
      loginModal: probeSelector('[class*="LoginModal"], [class*="login-modal"]').found,
      captchaIframe: document.querySelector('iframe[src*="captcha"], iframe[id*="captcha"]') !== null,
    };

    // DOM fallback containers used in _domScrollFallback.
    probe.domFallbackContainers = {
      '[data-e2e="comment-list"]': probeSelector('[data-e2e="comment-list"]'),
      '[class*="CommentListContainer"]': probeSelector('[class*="CommentListContainer"]'),
    };

    return probe;
  };
}

/**
 * Writes failure artifacts for a TikTok video that failed to render comments.
 *
 * @param {import('playwright-core').Page|null} page  — Playwright page; may be null/stub in tests.
 * @param {{ username: string, videoId: string, reason: string, userDataPath: string }} opts
 * @returns {Promise<string|null>}  Path to the written artifact directory, or null.
 */
async function captureFailureArtifact(page, { username, videoId, reason, userDataPath }) {
  try {
    if (!page || typeof page.screenshot !== 'function') return null;
    if (!userDataPath) return null;

    // Build a filesystem-safe timestamp: replace colons and dots that confuse
    // Windows paths and shell globs.
    const safeTimestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeVideoId   = String(videoId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeUsername  = String(username || 'unknown').replace(/[^a-zA-Z0-9_@-]/g, '_');

    const artifactDir = path.join(
      userDataPath,
      'tiktok-debug',
      safeUsername,
      `${safeTimestamp}-${safeVideoId}`
    );

    // Create directory tree synchronously — we're in an error path so latency
    // is not a concern.
    fs.mkdirSync(artifactDir, { recursive: true });

    // 1. Full-page screenshot.
    try {
      await page.screenshot({ path: path.join(artifactDir, 'screenshot.png'), fullPage: true });
    } catch (screenshotErr) {
      logger.warn(`TikTok debug capture: screenshot failed for ${videoId} — ${screenshotErr.message}`);
    }

    // 2. Raw page HTML.
    let htmlContent = '';
    try {
      htmlContent = await page.content();
      fs.writeFileSync(path.join(artifactDir, 'content.html'), htmlContent, 'utf8');
    } catch (htmlErr) {
      logger.warn(`TikTok debug capture: HTML capture failed for ${videoId} — ${htmlErr.message}`);
    }

    // 3. DOM selector probe report.
    let selectorProbe = null;
    try {
      selectorProbe = await page.evaluate(_buildProbeScript());
    } catch (probeErr) {
      logger.warn(`TikTok debug capture: DOM probe failed for ${videoId} — ${probeErr.message}`);
    }

    const capturedAt = new Date().toISOString();
    let currentUrl = '';
    try { currentUrl = page.url(); } catch (_) {}

    const report = {
      username,
      videoId,
      reason,
      url: currentUrl,
      capturedAt,
      selectorProbe,
    };

    fs.writeFileSync(
      path.join(artifactDir, 'report.json'),
      JSON.stringify(report, null, 2),
      'utf8'
    );

    logger.info(`TikTok debug capture: artifacts written to ${artifactDir}`);
    return artifactDir;
  } catch (outerErr) {
    // Guaranteed not to propagate — debug capture must never break the caller.
    logger.warn(`TikTok debug capture: outer error for ${videoId} — ${outerErr.message}`);
    return null;
  }
}

/**
 * Age-based, non-destructive prune of TikTok debug failure artifacts
 * (tiktok-debug/<user>/<timestamp>-<videoId>/ directories). These are
 * regeneratable diagnostic captures, never user data — safe to reclaim once
 * stale. Boot-callable; MUST NEVER THROW, same contract as the rest of this
 * module. Skips silently when the tiktok-debug dir doesn't exist. DEEP-050.
 *
 * @param {{ maxAgeDays?: number }} opts
 * @returns {void}
 */
function pruneTiktokDebug({ maxAgeDays = 14 } = {}) {
  try {
    const { app } = require('electron');
    const userDataPath = app.getPath('userData');
    const rootDir = path.join(userDataPath, 'tiktok-debug');
    if (!fs.existsSync(rootDir)) return;

    const maxAgeMs = Math.max(0, Number(maxAgeDays) || 0) * 24 * 60 * 60 * 1000;
    const cutoff = Date.now() - maxAgeMs;

    let userDirs = [];
    try { userDirs = fs.readdirSync(rootDir, { withFileTypes: true }); } catch (_) { return; }

    for (const userEntry of userDirs) {
      if (!userEntry.isDirectory()) continue;
      const userDir = path.join(rootDir, userEntry.name);

      let captureDirs = [];
      try { captureDirs = fs.readdirSync(userDir, { withFileTypes: true }); } catch (_) { continue; }

      for (const captureEntry of captureDirs) {
        const full = path.join(userDir, captureEntry.name);
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs < cutoff) {
            fs.rmSync(full, { recursive: true, force: true });
          }
        } catch (_) { /* ignore unreadable/already-gone entries */ }
      }
    }
  } catch (outerErr) {
    // Guaranteed not to propagate — same contract as captureFailureArtifact.
    try { logger.warn(`TikTok debug prune: outer error — ${outerErr.message}`); } catch (_) {}
  }
}

module.exports = { captureFailureArtifact, pruneTiktokDebug };
