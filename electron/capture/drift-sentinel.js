'use strict';

// electron/capture/drift-sentinel.js
//
// Site-change detector for the in-app capture window (docs/PLAN-SITE-CHANGE-DETECTOR.md).
//
// PASSIVE BY CONSTRUCTION. The sentinel is handed data the capture host has
// ALREADY observed and classified (a matched response's url + parsed JSON, an
// unmatched url, the run's shaper diagnostics). It never issues a request,
// never loads a page, never schedules anything, and requires no network
// module. Everything it stores is structural: platform · role · endpoint
// TEMPLATE (ids → :id) · sorted query-param NAMES · top-level JSON KEYS.
// Query values and body values are never read into the baseline.
//
// What it flags (per run, at close):
//   params-changed      a known role was requested with param names it has
//                       never used before (a rename / new toggle scheme)
//   keys-missing        top-level keys the parser relies on have gone missing
//   role-unsatisfied    a role that always appeared alongside a role seen this
//                       run never appeared (its page loaded, its data did not)
//   unplaceable-reading shaper `degraded` reasons (unknown-window,
//                       _parseIssues, _unknownWindows) promoted to findings
//                       naming the role and the offending param names
//   moved-endpoint      an unmatched URL that shares a matched family's path
//                       prefix and was never seen before
//
// The FIRST sighting of a platform or a role only establishes the baseline and
// is never a finding.

const fs = require('fs');
const path = require('path');
const { atomicWriteSync } = require('../atomic-write');

const BASELINE_FILE = 'capture-fingerprints.json';
const BASELINE_VERSION = 1;
const MAX_SIGS = 12;
const MAX_TEMPLATES = 16;
const MAX_UNMATCHED_TEMPLATES = 300;
const MAX_RUN_UNMATCHED = 300;
const MAX_FINDINGS_PER_KIND = 4;
const ERROR_CODE = 'E_CAPTURE_FORMAT_DRIFT';
const HEALTH_SOURCE = 'capture-drift';

const PLATFORM_LABELS = Object.freeze({
  spotify: 'Spotify',
  apple: 'Apple Music',
  amazon: 'Amazon Music',
  pandora: 'Pandora',
  groover: 'Groover',
  submithub: 'SubmitHub',
  dailyplaylists: 'Daily Playlists',
});

// Plain-language nouns for roles (matcher ids). Unlisted roles fall back to
// the role id with separators turned into spaces.
const ROLE_WORDS = Object.freeze({
  stats: 'audience stats',
  'song-stats': 'per-song stats',
  'song-geo': 'per-song geography',
  'song-info': 'per-song details',
  songs: 'the songs list',
  locations: 'audience locations',
  'top-cities': 'top cities',
  gender: 'audience gender',
  'gender-by-age': 'audience age',
  'stream-sources': 'sources of streams',
  'audience-headlines': 'audience headlines',
});

// Top-level keys each parser is known to depend on. Anything else is learned
// from the baseline (keys present in every earlier sighting of the role).
const RELIED_KEYS = Object.freeze({
  spotify: Object.freeze({
    stats: Object.freeze(['streams', 'listeners']),
  }),
});

// ── pure helpers ─────────────────────────────────────────────────────────────

const ID_SEGMENT = /^(?:[0-9]{5,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{16,})$/i;

function _isIdSegment(seg) {
  if (!seg) return false;
  if (!ID_SEGMENT.test(seg)) return false;
  // A long pure-letter word (a route name) is not an id; ids carry a digit or
  // mixed case (base62) — "audience-engagement-view" has hyphens + no digit.
  return /[0-9]/.test(seg) || (/[a-z]/.test(seg) && /[A-Z]/.test(seg) && !seg.includes('-'));
}

function _parse(url) {
  try { return new URL(String(url)); } catch (_) { return null; }
}

/** host + path with id-looking segments replaced by `:id`. Query/hash dropped. */
function endpointTemplate(url) {
  const u = _parse(url);
  if (!u) return null;
  const segs = u.pathname.split('/').filter(Boolean)
    .map((s) => (_isIdSegment(s) ? ':id' : s.replace(/\.json$/i, '.json')));
  return `${u.host}/${segs.join('/')}`;
}

/** Sorted, de-duplicated query-param NAMES. Values are never read. */
function paramNames(url) {
  const u = _parse(url);
  if (!u) return [];
  return [...new Set([...u.searchParams.keys()])].sort();
}

/** Top-level keys of a JSON object (sorted). Arrays / primitives → []. */
function topLevelKeys(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return [];
  return Object.keys(json).sort();
}

/** Path prefix of a template up to and including the first `:id`; else host + 2 segments. */
function familyPrefix(template) {
  const parts = String(template || '').split('/');
  const idIdx = parts.indexOf(':id');
  const cut = idIdx >= 2 ? idIdx + 1 : Math.min(parts.length, 3);
  if (cut < 3) return null; // host + at least two path segments, else too coarse
  return parts.slice(0, cut).join('/');
}

function platformLabel(platform) {
  return PLATFORM_LABELS[platform] || (platform ? platform[0].toUpperCase() + platform.slice(1) : 'This site');
}

function roleWords(role) {
  if (!role) return 'some data';
  return ROLE_WORDS[role] || String(role).replace(/[-_:]+/g, ' ');
}

function _list(a) { return a.length ? a.join(', ') : 'none'; }

function _sigNames(sig) { return sig === '' ? [] : sig.split(','); }

// ── baseline persistence ─────────────────────────────────────────────────────

function emptyBaseline() { return { version: BASELINE_VERSION, platforms: {} }; }

function loadBaseline(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, BASELINE_FILE), 'utf8'));
    if (raw && raw.version === BASELINE_VERSION && raw.platforms && typeof raw.platforms === 'object') return raw;
  } catch (_) { /* absent or corrupt → start fresh; the baseline is advisory */ }
  return emptyBaseline();
}

function saveBaseline(dir, baseline) {
  try {
    atomicWriteSync(path.join(dir, BASELINE_FILE), JSON.stringify(baseline));
    return true;
  } catch (_) { return false; }
}

// ── the sentinel ─────────────────────────────────────────────────────────────

/**
 * @param {{ platform: string, baseline?: object }} opts
 *   baseline: the WHOLE baseline document (loadBaseline); it is not mutated.
 */
function createSentinel({ platform, baseline } = {}) {
  const key = String(platform || '').toLowerCase();
  const base = baseline && baseline.platforms ? baseline : emptyBaseline();
  const bp = base.platforms[key] || null; // null → first-ever run of this platform
  const L = platformLabel(key);

  const roles = new Map();      // role → { sigs:Set, templates:Set, keys:Set, count }
  const unmatched = new Set();  // templates

  function observeMatched({ url, role, json } = {}) {
    if (!role || typeof role !== 'string') return;
    const tpl = endpointTemplate(url);
    if (!tpl) return;
    let o = roles.get(role);
    if (!o) { o = { sigs: new Set(), templates: new Set(), keys: new Set(), count: 0 }; roles.set(role, o); }
    o.count += 1;
    o.sigs.add(paramNames(url).join(','));
    o.templates.add(tpl);
    for (const k of topLevelKeys(json)) o.keys.add(k);
  }

  function observeUnmatched(url) {
    if (unmatched.size >= MAX_RUN_UNMATCHED) return;
    const s = String(url || '');
    if (/^(data:|blob:)/i.test(s) || /\.(js|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|mp3|mp4|m3u8|map)(\?|$)/i.test(s)) return;
    const tpl = endpointTemplate(s);
    if (tpl) unmatched.add(tpl);
  }

  function _nearestKnownSig(sig, knownSigs) {
    const names = new Set(_sigNames(sig));
    let best = null;
    let bestScore = Infinity;
    for (const k of knownSigs) {
      const kn = new Set(_sigNames(k));
      let d = 0;
      for (const n of names) if (!kn.has(n)) d++;
      for (const n of kn) if (!names.has(n)) d++;
      if (d < bestScore) { bestScore = d; best = kn; }
    }
    return best || new Set();
  }

  /**
   * @param {{ unknownWindows?: string[], parseIssues?: object[], degradedReasons?: string[] }} [diag]
   * @returns {{ findings: object[], baseline: object }}  baseline = updated copy
   */
  function finish(diag = {}) {
    const findings = [];
    const byRole = new Map(); // role → unplaceable finding (absorbs params-changed)

    if (bp) {
      // (a) param names changed on a known role
      const paramDiffs = new Map();
      for (const [role, o] of roles) {
        const known = bp.roles && bp.roles[role];
        if (!known) continue; // first sighting of the role → silent
        const added = new Set();
        const removed = new Set();
        let anyNew = false;
        for (const sig of o.sigs) {
          if (known.sigs.includes(sig)) continue;
          anyNew = true;
          const nearest = _nearestKnownSig(sig, known.sigs);
          const names = new Set(_sigNames(sig));
          for (const n of names) if (!nearest.has(n)) added.add(n);
          for (const n of nearest) if (!names.has(n)) removed.add(n);
        }
        if (anyNew && (added.size || removed.size)) {
          paramDiffs.set(role, { added: [...added].sort(), removed: [...removed].sort() });
        }
      }

      // (2) unplaceable readings — shaper degraded reasons promoted
      const unknownWindows = Array.isArray(diag.unknownWindows) ? diag.unknownWindows : [];
      const reasons = Array.isArray(diag.degradedReasons) ? diag.degradedReasons : [];
      const unplaceRoles = new Set(unknownWindows);
      for (const role of unplaceRoles) {
        const o = roles.get(role);
        const known = bp.roles && bp.roles[role];
        const knownNames = new Set();
        if (known) for (const s of known.sigs) for (const n of _sigNames(s)) knownNames.add(n);
        const seen = new Set();
        if (o) for (const s of o.sigs) for (const n of _sigNames(s)) seen.add(n);
        let offending = [...seen].filter((n) => !knownNames.has(n));
        if (!offending.length) offending = [...seen];
        const diff = paramDiffs.get(role);
        const f = {
          platform: key, role, kind: 'unplaceable-reading',
          params: offending.sort(),
          added: diff ? diff.added : [], removed: diff ? diff.removed : [],
          message: `${L} changed how ${roleWords(role)} are requested${offending.length ? ` (now sends ${offending.join(', ')})` : ''} — some of those readings could not be placed and weren't saved.`,
        };
        byRole.set(role, f);
        findings.push(f);
      }
      if (reasons.includes('unknown-window') && !unplaceRoles.size) {
        findings.push({
          platform: key, role: null, kind: 'unplaceable-reading', params: [], added: [], removed: [],
          message: `${L} sent a time window we could not place — those readings weren't saved.`,
        });
      }
      const issueTypes = new Map();
      for (const i of Array.isArray(diag.parseIssues) ? diag.parseIssues : []) {
        if (!i || typeof i.type !== 'string') continue;
        const k = i.role ? `${i.role}|${i.type}` : i.type;
        if (!issueTypes.has(k)) issueTypes.set(k, { role: i.role || null, type: i.type, n: 0 });
        issueTypes.get(k).n += Number(i.count) > 0 ? Number(i.count) : 1;
      }
      let issueCount = 0;
      for (const it of issueTypes.values()) {
        if (issueCount++ >= MAX_FINDINGS_PER_KIND) break;
        findings.push({
          platform: key, role: it.role, kind: 'unplaceable-reading', params: [], added: [], removed: [],
          issue: it.type,
          message: `${L} sent ${it.role ? roleWords(it.role) : 'some data'} in a shape we could not read (${it.type.replace(/_/g, ' ')}) — those numbers weren't saved.`,
        });
      }

      // (a) emit params-changed where not already absorbed
      for (const [role, diff] of paramDiffs) {
        if (byRole.has(role)) continue;
        findings.push({
          platform: key, role, kind: 'params-changed', params: diff.added, added: diff.added, removed: diff.removed,
          message: `${L} changed how ${roleWords(role)} are requested (new: ${_list(diff.added)}; no longer: ${_list(diff.removed)}). Check those numbers were saved.`,
        });
      }

      // (b) parser-relied top-level keys missing
      for (const [role, o] of roles) {
        const known = bp.roles && bp.roles[role];
        if (!known) continue;
        const relied = new Set((RELIED_KEYS[key] && RELIED_KEYS[key][role]) || []);
        if (known.runsSeen >= 2) {
          for (const [k, n] of Object.entries(known.keys || {})) if (n === known.runsSeen) relied.add(k);
        }
        if (!relied.size || (!o.keys.size && !Object.keys(known.keys || {}).length)) continue;
        const missing = [...relied].filter((k) => !o.keys.has(k)).sort();
        if (!missing.length) continue;
        findings.push({
          platform: key, role, kind: 'keys-missing', params: [], added: [], removed: [], keys: missing,
          message: `${L} ${roleWords(role)} now arrive without ${missing.join(', ')} — those figures may be missing.`,
        });
      }

      // (c) role never satisfied although its page evidently loaded
      let unsat = 0;
      for (const role of Object.keys(bp.roles || {})) {
        if (roles.has(role) || unsat >= MAX_FINDINGS_PER_KIND) continue;
        const companion = [...roles.keys()].find((other) => {
          const ok = bp.roles[other];
          return ok && ok.runsSeen >= 2 && ok.coWith && ok.coWith[role] === ok.runsSeen;
        });
        if (!companion) continue;
        unsat++;
        findings.push({
          platform: key, role, kind: 'role-unsatisfied', params: [], added: [], removed: [], companion,
          message: `${L} ${roleWords(role)} did not arrive although its page loaded (${roleWords(companion)} did) — that section may have changed.`,
        });
      }

      // (3) sibling endpoints — an unseen unmatched URL in a matched family
      const matchedTemplates = new Set();
      const families = new Map(); // prefix → role
      for (const [role, o] of roles) for (const t of o.templates) { matchedTemplates.add(t); const p = familyPrefix(t); if (p && !families.has(p)) families.set(p, role); }
      for (const [role, r] of Object.entries(bp.roles || {})) for (const t of r.templates || []) { matchedTemplates.add(t); const p = familyPrefix(t); if (p && !families.has(p)) families.set(p, role); }
      const knownUnmatched = new Set(bp.unmatched || []);
      let moved = 0;
      for (const tpl of unmatched) {
        if (moved >= MAX_FINDINGS_PER_KIND) break;
        if (matchedTemplates.has(tpl) || knownUnmatched.has(tpl)) continue;
        const fam = [...families.keys()].find((p) => tpl === p || tpl.startsWith(`${p}/`));
        if (!fam) continue;
        moved++;
        const role = families.get(fam);
        findings.push({
          platform: key, role, kind: 'moved-endpoint', params: [], added: [], removed: [], template: tpl,
          message: `${L} may have moved an endpoint for ${roleWords(role)} — an unrecognised address appeared next to it. Check those numbers.`,
        });
      }
    }

    return { findings, baseline: _merge(base, key, roles, unmatched) };
  }

  return { observeMatched, observeUnmatched, finish, _roles: roles };
}

function _merge(base, key, roles, unmatched) {
  const next = JSON.parse(JSON.stringify(base));
  if (!roles.size && !unmatched.size) return next;
  const bp = next.platforms[key] || { runs: 0, roles: {}, unmatched: [] };
  bp.runs += 1;
  for (const [role, o] of roles) {
    const r = bp.roles[role] || { runsSeen: 0, sigs: [], templates: [], keys: {}, coWith: {} };
    r.runsSeen += 1;
    for (const s of o.sigs) if (!r.sigs.includes(s) && r.sigs.length < MAX_SIGS) r.sigs.push(s);
    for (const t of o.templates) if (!r.templates.includes(t) && r.templates.length < MAX_TEMPLATES) r.templates.push(t);
    for (const k of o.keys) r.keys[k] = (r.keys[k] || 0) + 1;
    for (const other of roles.keys()) if (other !== role) r.coWith[other] = (r.coWith[other] || 0) + 1;
    bp.roles[role] = r;
  }
  const un = new Set(bp.unmatched || []);
  for (const t of unmatched) if (un.size < MAX_UNMATCHED_TEMPLATES) un.add(t);
  bp.unmatched = [...un];
  next.platforms[key] = bp;
  return next;
}

// ── health-event recording ───────────────────────────────────────────────────

/**
 * One health event per platform per run (the existing 6 h dedup applies on
 * source + code + platform + account). The event message is the first finding's
 * plain-language sentence; every finding rides in detail.findings.
 * @returns {object|null} the recordHealthEvent result, or null when no findings
 */
function recordFindings(findings, { accountId = null, platform, runId = null, recordHealthEvent } = {}) {
  if (!Array.isArray(findings) || !findings.length || typeof recordHealthEvent !== 'function') return null;
  const first = findings[0];
  const more = findings.length - 1;
  try {
    return recordHealthEvent({
      source: HEALTH_SOURCE,
      errorCode: ERROR_CODE,
      accountId,
      platformKey: platform || first.platform || null,
      message: more > 0 ? `${first.message} (+${more} more change${more === 1 ? '' : 's'})` : first.message,
      detail: { kind: first.kind, runId, platform: platform || first.platform || null, findings: findings.slice(0, 10) },
    });
  } catch (_) { return { ok: false }; }
}

/**
 * The capture host's whole interface: construct at window open, feed it what the
 * host already sees, call close() once when the run closes. Never throws.
 */
function createRunWatcher({ dir, platform, accountId = null, runId = null, recordHealthEvent } = {}) {
  let sentinel = null;
  try { sentinel = createSentinel({ platform, baseline: dir ? loadBaseline(dir) : emptyBaseline() }); } catch (_) { sentinel = null; }
  let closed = false;
  return {
    matched(evt, role) { try { if (sentinel && !closed) sentinel.observeMatched({ url: evt && evt.url, role, json: evt && evt.json }); } catch (_) {} },
    unmatched(url) { try { if (sentinel && !closed) sentinel.observeUnmatched(url); } catch (_) {} },
    /** @param {{unknownWindows?:string[], parseIssues?:object[], degradedReasons?:string[]}} diag */
    close(diag) {
      if (closed || !sentinel) return { findings: [] };
      closed = true;
      try {
        const { findings, baseline } = sentinel.finish(diag || {});
        if (dir) saveBaseline(dir, baseline);
        recordFindings(findings, { accountId, platform, runId, recordHealthEvent });
        return { findings };
      } catch (_) { return { findings: [] }; }
    },
  };
}

module.exports = {
  createSentinel, createRunWatcher, recordFindings,
  loadBaseline, saveBaseline, emptyBaseline,
  endpointTemplate, paramNames, topLevelKeys, familyPrefix,
  BASELINE_FILE, ERROR_CODE, HEALTH_SOURCE,
};
