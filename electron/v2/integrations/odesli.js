'use strict';

// Odesli / song.link smart-link enrichment (INTEGRATIONS-SPEC §c). Keyless,
// 10 req/min — our use is on-demand per release, well under the limit. We keep
// pageUrl (the smart link) + a flattened linksByPlatform ({ platform: url }).
//
// The fetch impl is injectable (default global fetch) so the parser + flow are
// testable without a network call.

const ODESLI_ENDPOINT = 'https://api.song.link/v1-alpha.1/links';

/**
 * parseOdesliResponse(json) → { pageUrl, linksByPlatform }. Tolerant: a missing
 * pageUrl → null; missing/garbage linksByPlatform → {}; platform entries without a
 * string url are skipped (missing-platform tolerance).
 */
function parseOdesliResponse(json) {
  const out = { pageUrl: null, linksByPlatform: {} };
  if (!json || typeof json !== 'object') return out;
  if (typeof json.pageUrl === 'string') out.pageUrl = json.pageUrl;
  const lbp = json.linksByPlatform;
  if (lbp && typeof lbp === 'object') {
    for (const [platform, entry] of Object.entries(lbp)) {
      if (entry && typeof entry === 'object' && typeof entry.url === 'string') {
        out.linksByPlatform[platform] = entry.url;
      }
    }
  }
  return out;
}

/**
 * fetchOdesliLinks(url, opts?) → { ok, pageUrl, linksByPlatform } | { error }.
 * Never throws on a network/HTTP/JSON failure — returns { error } so the handler
 * can surface it without crashing.
 *
 * @param {string} url        - a streaming URL (Spotify/Apple/etc.) or ISRC URI
 * @param {object} [opts]
 * @param {string} [opts.userCountry='US']
 * @param {function} [opts.fetchImpl] - injectable fetch (default global fetch)
 */
async function fetchOdesliLinks(url, { userCountry = 'US', fetchImpl } = {}) {
  if (!url || typeof url !== 'string') return { error: 'No source URL for Odesli lookup' };
  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== 'function') return { error: 'fetch unavailable' };

  const endpoint = `${ODESLI_ENDPOINT}?url=${encodeURIComponent(url)}&userCountry=${encodeURIComponent(userCountry)}`;
  let res;
  try {
    res = await f(endpoint);
  } catch (err) {
    return { error: `Odesli request failed: ${err && err.message}` };
  }
  if (!res || !res.ok) return { error: `Odesli HTTP ${res ? res.status : 'error'}` };
  let json;
  try { json = await res.json(); } catch (_) { return { error: 'Odesli returned invalid JSON' }; }
  return { ok: true, ...parseOdesliResponse(json) };
}

module.exports = { parseOdesliResponse, fetchOdesliLinks, ODESLI_ENDPOINT };
