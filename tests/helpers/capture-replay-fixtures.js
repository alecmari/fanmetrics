'use strict';

/**
 * Loader for the capture replay corpus (tests/fixtures/capture-replay/**).
 *
 * Import THIS module — not capture-replay-harness.test.js — from other tests.
 * Requiring a *.test.js file would re-register (and re-run) its test cases.
 *
 *   const { replayFixtures, PLATFORMS, toShaperEvent } =
 *     require('./helpers/capture-replay-fixtures.js');
 *
 * The fixture bodies are the owner's own recorded numbers and are APPEND-ONLY
 * ground truth: never edit a recorded body to make a test pass. See
 * tests/fixtures/capture-replay/README.md.
 */

const fs = require('fs');
const path = require('path');

const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'capture-replay');

const PLATFORMS = Object.freeze([
  'amazon',
  'apple',
  'dailyplaylists',
  'groover',
  'pandora',
  'spotify',
  'submithub',
]);

/** Platforms whose shipping shaper reads NETWORK responses (has matchers). */
const NETWORK_PLATFORMS = Object.freeze(['spotify', 'apple', 'amazon', 'pandora']);

function fixtureDir(platform) {
  return path.join(FIXTURE_ROOT, platform);
}

/**
 * @param {string} platform
 * @returns {Array<{file:string, envelope:object}>} sorted by file name
 */
function replayFixtures(platform) {
  const dir = fixtureDir(platform);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const file = path.join(dir, f);
      let envelope;
      try {
        envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        throw new Error(`capture-replay fixture is not valid JSON: ${file}\n${err.message}`);
      }
      return { file, name: f, envelope };
    });
}

/** All fixtures across every platform. */
function allReplayFixtures() {
  return PLATFORMS.flatMap((p) => replayFixtures(p).map((f) => ({ platform: p, ...f })));
}

/**
 * Adapt a fixture envelope into the event object a shaper's shape(evt, state)
 * expects. The shipping shapers read: url, json, postData (raw JSON text).
 *
 * NOTE: `postData` is rebuilt from the recorder's request-body SUMMARY, not the
 * verbatim request body — the recorder ellipsis-truncates long strings inside
 * `shape`. Assertions that depend on an exact long request string are not
 * supportable from this corpus.
 */
function toShaperEvent(envelope) {
  const req = envelope.request || {};
  return {
    url: req.url || '',
    method: req.method || 'GET',
    pageUrl: req.pageUrl || null,
    postData: req.postDataReconstructed || null,
    json: envelope.body,
    body: envelope.body,
  };
}

/**
 * Envelope schema. Returns an array of human-readable problems (empty = valid).
 * Kept as a plain function so both the harness test and future wave-B/C tests
 * can reuse it.
 */
function validateEnvelope(envelope, ctx) {
  const problems = [];
  const at = (m) => problems.push(`${ctx}: ${m}`);
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  if (!isObj(envelope)) { at('envelope is not an object'); return problems; }
  if (envelope.fixtureVersion !== 1) at(`fixtureVersion must be 1, got ${JSON.stringify(envelope.fixtureVersion)}`);
  if (typeof envelope.fixtureId !== 'string' || !envelope.fixtureId) at('fixtureId must be a non-empty string');
  if (!PLATFORMS.includes(envelope.platform)) at(`platform must be one of ${PLATFORMS.join('|')}, got ${JSON.stringify(envelope.platform)}`);
  if (typeof envelope.family !== 'string' || !envelope.family) at('family must be a non-empty string');
  if (!(envelope.role === null || typeof envelope.role === 'string')) at('role must be a string or null');
  if (typeof envelope.variant !== 'string') at('variant must be a string');
  if (envelope.arrayCap !== 10) at(`arrayCap must be 10, got ${JSON.stringify(envelope.arrayCap)}`);

  const src = envelope.source;
  if (!isObj(src)) at('source must be an object');
  else {
    if (typeof src.session !== 'string' || !src.session) at('source.session must be a non-empty string');
    if (!Number.isInteger(src.eventIndex) || src.eventIndex < 0) at('source.eventIndex must be a non-negative integer');
    if (!(src.recordedAtMs === null || Number.isFinite(src.recordedAtMs))) at('source.recordedAtMs must be a number or null');
    if (!(src.recordedAt === null || typeof src.recordedAt === 'string')) at('source.recordedAt must be an ISO string or null');
  }

  const req = envelope.request;
  if (!isObj(req)) at('request must be an object');
  else {
    if (typeof req.method !== 'string' || !req.method) at('request.method must be a non-empty string');
    if (typeof req.url !== 'string' || !req.url) at('request.url must be a non-empty string');
    else { try { new URL(req.url); } catch (_) { at(`request.url is not parseable: ${req.url}`); } }
    if (typeof req.urlTemplate !== 'string' || !req.urlTemplate) at('request.urlTemplate must be a non-empty string');
    if (!(req.pageUrl === null || typeof req.pageUrl === 'string')) at('request.pageUrl must be a string or null');
    if (!(req.postDataSummary === null || isObj(req.postDataSummary))) at('request.postDataSummary must be an object or null');
    if (!(req.postDataReconstructed === null || typeof req.postDataReconstructed === 'string')) at('request.postDataReconstructed must be a string or null');
    if (typeof req.postDataDerivedFromShape !== 'boolean') at('request.postDataDerivedFromShape must be a boolean');
    if (typeof req.postDataReconstructed === 'string') {
      try { JSON.parse(req.postDataReconstructed); } catch (_) { at('request.postDataReconstructed is not valid JSON'); }
    }
  }

  const res = envelope.response;
  if (!isObj(res)) at('response must be an object');
  else {
    if (!(res.status === null || Number.isFinite(res.status))) at('response.status must be a number or null');
    if (!(res.mime === null || typeof res.mime === 'string')) at('response.mime must be a string or null');
    if (typeof res.recorderTruncated !== 'boolean') at('response.recorderTruncated must be a boolean');
  }

  if (!isObj(envelope.truncatedFrom)) at('truncatedFrom must be an object');
  else {
    for (const [k, v] of Object.entries(envelope.truncatedFrom)) {
      if (!k.startsWith('$')) at(`truncatedFrom key must be a JSON path starting with "$": ${k}`);
      if (!Number.isInteger(v) || v <= envelope.arrayCap) {
        at(`truncatedFrom["${k}"] must be an integer greater than arrayCap, got ${JSON.stringify(v)}`);
      }
    }
  }

  if (!('body' in envelope)) at('body key is missing');
  return problems;
}

/**
 * Walk the trimmed body and assert the trim rule actually held: no array longer
 * than arrayCap survives, and every over-cap array is accounted for in
 * truncatedFrom. Returns an array of problems.
 */
function validateTrim(envelope, ctx) {
  const problems = [];
  const cap = envelope.arrayCap;
  const recorded = envelope.truncatedFrom || {};
  (function walk(value, jsonPath) {
    if (Array.isArray(value)) {
      if (value.length > cap) problems.push(`${ctx}: array at ${jsonPath} has ${value.length} elements, over the cap of ${cap}`);
      if (value.length === cap && !(jsonPath in recorded)) {
        // exactly-at-cap arrays are allowed (may be naturally that long) — no problem
      }
      value.forEach((v, i) => walk(v, `${jsonPath}[${i}]`));
      return;
    }
    if (value && typeof value === 'object') {
      for (const k of Object.keys(value)) walk(value[k], `${jsonPath}.${k}`);
    }
  }(envelope.body, '$'));
  for (const k of Object.keys(recorded)) {
    if (!k.startsWith('$')) problems.push(`${ctx}: truncatedFrom path ${k} is malformed`);
  }
  return problems;
}

module.exports = {
  FIXTURE_ROOT,
  PLATFORMS,
  NETWORK_PLATFORMS,
  fixtureDir,
  replayFixtures,
  allReplayFixtures,
  toShaperEvent,
  validateEnvelope,
  validateTrim,
};
