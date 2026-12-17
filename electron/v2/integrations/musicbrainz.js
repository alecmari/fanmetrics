'use strict';

// MusicBrainz ISRC enrichment (INTEGRATIONS-SPEC §d). Keyless, but with TWO hard
// requirements MB enforces with IP blocks:
//   1. a meaningful User-Agent on EVERY request, and
//   2. ≤ 1 request/second.
// We set the UA and serialize all lookups through a single promise-chained queue
// that spaces consecutive requests by at least MB_MIN_GAP_MS (1100ms = 10% margin).
//
// The fetch impl + gap are injectable so the parser, the UA header, and the queue
// serialization are testable without hammering the live API.

const MB_ENDPOINT = 'https://musicbrainz.org/ws/2/isrc';
const MB_USER_AGENT = 'Fanmetrics/1.8.4 ( https://github.com/alecmari/fanmetrics )';
const MB_MIN_GAP_MS = 1100;

// Serial rate-limit queue. Each task waits until at least minGapMs after the
// previous task STARTED, then runs. The chain swallows rejections so one failed
// lookup never stalls the queue.
let _chain = Promise.resolve();
let _lastStartMs = 0;
function _enqueue(task, minGapMs) {
  const run = _chain.then(async () => {
    const wait = Math.max(0, _lastStartMs + minGapMs - Date.now());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    _lastStartMs = Date.now();
    return task();
  });
  _chain = run.then(() => {}, () => {});
  return run;
}

/**
 * parseMusicBrainzIsrc(json) → { mbid, label, country, title, date }. Tolerant of
 * missing recordings / releases / label-info (any absent field → null).
 */
function parseMusicBrainzIsrc(json) {
  const out = { mbid: null, label: null, country: null, title: null, date: null };
  if (!json || !Array.isArray(json.recordings) || json.recordings.length === 0) return out;
  const rec = json.recordings[0];
  if (typeof rec.id === 'string') out.mbid = rec.id;
  if (typeof rec.title === 'string') out.title = rec.title;
  const releases = Array.isArray(rec.releases) ? rec.releases : [];
  if (releases.length) {
    const rel = releases[0];
    if (typeof rel.country === 'string') out.country = rel.country;
    if (typeof rel.date === 'string') out.date = rel.date;
    const labelInfo = Array.isArray(rel['label-info']) ? rel['label-info'] : [];
    if (labelInfo.length && labelInfo[0].label && typeof labelInfo[0].label.name === 'string') {
      out.label = labelInfo[0].label.name;
    }
  }
  return out;
}

/**
 * lookupIsrc(isrc, opts?) → { ok, mbid, label, country, title, date } | { error }.
 * Serialized through the rate-limit queue and never throws on network/HTTP/JSON
 * failure (returns { error }).
 *
 * @param {string} isrc
 * @param {object} [opts]
 * @param {function} [opts.fetchImpl]  - injectable fetch (default global fetch)
 * @param {string}   [opts.userAgent]  - default the mandatory Fanmetrics UA
 * @param {number}   [opts.minGapMs]   - default 1100ms (≤1 req/s with margin)
 */
function lookupIsrc(isrc, { fetchImpl, userAgent = MB_USER_AGENT, minGapMs = MB_MIN_GAP_MS } = {}) {
  if (!isrc || typeof isrc !== 'string') return Promise.resolve({ error: 'No ISRC' });
  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== 'function') return Promise.resolve({ error: 'fetch unavailable' });

  const url = `${MB_ENDPOINT}/${encodeURIComponent(isrc)}?inc=releases+artist-credits+labels&fmt=json`;
  return _enqueue(async () => {
    let res;
    try {
      res = await f(url, { headers: { 'User-Agent': userAgent } });
    } catch (err) {
      return { error: `MusicBrainz request failed: ${err && err.message}` };
    }
    if (!res || !res.ok) return { error: `MusicBrainz HTTP ${res ? res.status : 'error'}` };
    let json;
    try { json = await res.json(); } catch (_) { return { error: 'MusicBrainz returned invalid JSON' }; }
    return { ok: true, ...parseMusicBrainzIsrc(json) };
  }, minGapMs);
}

module.exports = { parseMusicBrainzIsrc, lookupIsrc, MB_ENDPOINT, MB_USER_AGENT, MB_MIN_GAP_MS };
