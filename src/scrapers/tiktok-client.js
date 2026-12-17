// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

/**
 * tiktok-client.js
 *
 * Transport layer for TikTok API calls.
 *
 * All API requests run inside the browser context via page.evaluate() so they
 * inherit TikTok cookies, User-Agent, and browser fingerprint — the core
 * anti-detection strategy.
 *
 * The clean transport interface here is designed for a future signed-HTTP upgrade:
 * to add a faster out-of-browser transport, add a new backend and swap it in
 * without touching the extraction modules.
 */

const TIKTOK_API_DEFAULTS = {
  aid: '1988',
  app_name: 'tiktok_web',
  device_platform: 'web_pc',
  browser_platform: 'MacIntel',
  os: 'mac',
  screen_width: '1440',
  screen_height: '900',
  tz_name: 'America/New_York',
};

/**
 * Executes a fetch() call inside the browser page context.
 * Inherits cookies, User-Agent, and all browser state.
 * Returns parsed JSON or throws on network error / non-OK status.
 */
async function browserFetch(page, url, { method = 'GET', headers = {} } = {}) {
  const result = await page.evaluate(
    async ({ url, method, headers }) => {
      try {
        const r = await fetch(url, {
          method,
          headers,
          credentials: 'include',
        });
        if (!r.ok) return { _error: r.status, _statusText: r.statusText };
        // Read as text first so we can surface body content on parse failure
        const text = await r.text();
        if (!text) {
          return { _error: 'empty_body', _status: r.status, _message: 'Response body is empty' };
        }
        try {
          return JSON.parse(text);
        } catch (e) {
          return {
            _error: 'json_parse_failed',
            _message: e.message,
            _status: r.status,
            _contentType: r.headers.get('content-type') || '',
            _bodyPreview: text.substring(0, 200),
          };
        }
      } catch (e) {
        return { _error: 'fetch_failed', _message: e.message };
      }
    },
    { url, method, headers }
  );

  if (result && result._error) {
    const extra = result._bodyPreview
      ? ` [status=${result._status} ct="${result._contentType}" body="${result._bodyPreview}"]`
      : result._status ? ` [status=${result._status}]` : '';
    throw Object.assign(
      new Error(`TikTok API error: ${result._error} ${result._statusText || result._message || ''}${extra}`),
      { status: result._error }
    );
  }

  return result;
}

/**
 * Constructs a TikTok API URL with standard query parameters.
 */
function buildApiUrl(path, params = {}) {
  const merged = Object.assign({}, TIKTOK_API_DEFAULTS, params);
  // Remove undefined/null values
  Object.keys(merged).forEach(k => {
    if (merged[k] === undefined || merged[k] === null) delete merged[k];
  });
  const qs = new URLSearchParams(merged).toString();
  return `https://www.tiktok.com${path}?${qs}`;
}

/**
 * Rewrites query params on an already-built URL while preserving every other
 * param (including TikTok's signing/session params: msToken, X-Bogus,
 * _signature, device_id, aweme_id, item_id, etc.).
 *
 * Pass `null` or `undefined` to delete a key. Other values are coerced to
 * String and set via URLSearchParams.set (which replaces, not appends).
 */
function rewriteUrlParams(originalUrl, overrides = {}) {
  const u = new URL(originalUrl);
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined || v === null) {
      u.searchParams.delete(k);
    } else {
      u.searchParams.set(k, String(v));
    }
  }
  return u.toString();
}

/**
 * Extracts and parses the __UNIVERSAL_DATA_FOR_REHYDRATION__ script tag.
 * This is TikTok's primary embedded page data (most reliable source).
 * Returns parsed object or null.
 */
async function extractRehydrationData(page) {
  try {
    return await page.evaluate(() => {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (!el) return null;
      try { return JSON.parse(el.textContent); } catch (_) { return null; }
    });
  } catch (_) {
    return null;
  }
}

/**
 * Extracts and parses the SIGI_STATE script tag (fallback data source).
 * Returns parsed object or null.
 */
async function extractSigiState(page) {
  try {
    return await page.evaluate(() => {
      // SIGI_STATE can appear as a script with id="SIGI_STATE" or as a variable
      const el = document.getElementById('SIGI_STATE');
      if (el) {
        try { return JSON.parse(el.textContent); } catch (_) {}
      }
      // Also check for script tags containing SIGI_STATE assignment
      for (const s of document.querySelectorAll('script')) {
        const t = s.textContent;
        if (t && t.includes('SIGI_STATE') && t.includes('"UserModule"')) {
          const match = t.match(/window\["SIGI_STATE"\]\s*=\s*(\{.+\})\s*;/);
          if (match) {
            try { return JSON.parse(match[1]); } catch (_) {}
          }
        }
      }
      return null;
    });
  } catch (_) {
    return null;
  }
}

/**
 * Creates a passive response capture listener for TikTok API responses.
 * Attach to page.on('response', ...) before navigating.
 * Returns { onResponse, getResults }.
 */
function createResponseCapture(page) {
  const parsePromises = [];
  const capturedResponses = [];

  const onResponse = (response) => {
    try {
      const url = response.url();
      if (
        url.includes('tiktok.com/api/') ||
        (url.includes('tiktok.com') && response.headers()['content-type']?.includes('json'))
      ) {
        const p = response.json()
          .then(json => { if (json) capturedResponses.push({ url, json }); })
          .catch(() => {});
        parsePromises.push(p);
      }
    } catch (_) {}
  };

  const getResults = async () => {
    await Promise.allSettled(parsePromises);
    return capturedResponses;
  };

  return { onResponse, getResults };
}

function delay(ms, signal = null) {
  if (signal && signal.aborted) {
    return Promise.reject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' }));
  }

  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timeoutId);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' }));
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

module.exports = {
  browserFetch,
  buildApiUrl,
  rewriteUrlParams,
  extractRehydrationData,
  extractSigiState,
  createResponseCapture,
  delay,
};
