// Renderer-side account CRUD + session/auth wrappers.
//
// IMPORTANT:
// - Workspace/roster summaries come from `window.api.v2.workspace.load()`.
// - RAW, editable account objects must come from `window.api.accounts.list()`.
//   The V2 workspace VM is a summary only and does not carry per-platform
//   usernames/URLs or compound-platform entries.
// - `makeDraftFromAccount` copies every existing platform (base, compound,
//   and legacy keys) into the drawer draft so the draft is the authoritative
//   source of truth during edit. Per-key sub-fields outside the drawer's
//   known schema (e.g. backend-only metadata) are still preserved on save.
// - `accounts:add` returns the full `{ accounts, revision }` snapshot, NOT
//   `{ account }`. To find the newly created row we diff before/after IDs.
// - Per-artist auto-scrape rides on `settings:patch` with the existing
//   `autoScrapePerArtist` key (already validated by electron/shared/validate).

import { fmtCount as _fmtCount, fmtDay as _fmtDay } from '../lib/passport-format.js';
import { fmtSpan as _fmtSpan } from './release-window-adapter.js';

export const BASE_PLATFORMS = [
  'instagram',
  'tiktok',
  'youtube',
  'youtubemusic',
  'facebook',
  'twitter',
  'spotify',
  'soundcloud',
  'bluesky',
  'twitch',
];

const SESSION_PLATFORM_BASES = new Set(['instagram', 'facebook', 'tiktok']);

export function basePlatform(key) {
  return String(key || '').replace(/_\d+$/, '');
}

// Return the next compound key for `base` given the set of existing keys on
// the account. `instagram` on its own is index 1 (bare); `instagram_2` is
// next, then `instagram_3`, etc. Always skips numbers already taken.
export function nextCompoundKey(base, existingKeys) {
  const taken = new Set();
  for (const key of existingKeys || []) {
    if (basePlatform(key) !== base) continue;
    if (key === base) { taken.add(1); continue; }
    const match = /_(\d+)$/.exec(key);
    if (match) taken.add(Number(match[1]));
  }
  if (!taken.has(1)) return base;
  for (let i = 2; i < 100; i += 1) {
    if (!taken.has(i)) return `${base}_${i}`;
  }
  return `${base}_99`;
}

export async function listAccountsRaw() {
  const resp = await window.api.accounts.list();
  if (!resp || !Array.isArray(resp.accounts)) return { accounts: [], revision: 0 };
  return resp;
}

export async function getAccountById(id) {
  if (!id) return null;
  const { accounts } = await listAccountsRaw();
  return accounts.find((a) => a && a.id === id) || null;
}

// Diff before/after to derive the new account id. accounts:add returns the
// whole snapshot with no explicit pointer to the created row.
export async function createAccount(payload) {
  const before = await listAccountsRaw();
  const beforeIds = new Set(before.accounts.map((a) => a.id));
  const result = await window.api.accounts.add(payload);
  if (result && result.error) throw new Error(result.error);
  const after = (result && Array.isArray(result.accounts))
    ? result.accounts
    : (await listAccountsRaw()).accounts;
  const created = after.find((a) => a && !beforeIds.has(a.id));
  if (!created) {
    throw new Error('Account was created but could not be located. Please reload.');
  }
  return { account: created, accounts: after };
}

export async function updateAccount(payload) {
  const result = await window.api.accounts.update(payload);
  if (result && result.error) throw new Error(result.error);
  return result;
}

export async function removeAccount(id) {
  const result = await window.api.accounts.remove(id);
  if (result && result.error) throw new Error(result.error);
  return result;
}

/**
 * Merge draft form state onto an existing raw account. `makeDraftFromAccount`
 * copies EVERY existing platform (base, compound, or legacy) into the draft,
 * so the draft is the authoritative source of which keys survive. Deleting a
 * compound entry in the drawer drops it here.
 *
 * For each surviving key we still preserve unknown sub-fields from the prior
 * config (e.g. `pageId`, backend-only metadata) and overlay the form's
 * enabled/username/url on top, so we never silently strip schema extras.
 *
 * @param {{ name: string, platforms: Record<string, {enabled: boolean, username: string, url: string}> }} draft
 * @param {object|null} existing raw account returned by accounts.list
 */
export function buildAccountPayload(draft, existing = null) {
  const name = String(draft?.name || '').trim();
  const draftPlatforms = (draft && draft.platforms) || {};
  const existingPlatforms = (existing && existing.platforms) || {};
  const out = existing ? { ...existing } : {};

  const nextPlatforms = {};

  for (const [key, formCfg] of Object.entries(draftPlatforms)) {
    const prev = existingPlatforms[key] || {};
    const enabled = !!formCfg.enabled;
    const merged = { ...prev, enabled };

    const usernameStr = String(formCfg.username ?? '').trim();
    const urlStr = String(formCfg.url ?? '').trim();

    if (usernameStr) merged.username = usernameStr;
    else delete merged.username;

    if (urlStr) merged.url = urlStr;
    else delete merged.url;

    // Skip entries the user never touched: disabled, empty handle, empty URL,
    // and no preserved extras. Without this, every base platform would be
    // written to the store on every add, bloating the payload.
    const extras = Object.keys(merged).filter(
      (k) => k !== 'enabled' && k !== 'username' && k !== 'url',
    );
    const hasContent = merged.enabled || merged.username || merged.url || extras.length > 0;
    if (!hasContent) continue;

    nextPlatforms[key] = merged;
  }

  out.name = name;
  out.platforms = nextPlatforms;
  // Let the backend bump revision; never carry a stale one forward from the
  // raw account we read earlier (optimistic-concurrency uses revision as-is).
  delete out.revision;
  return out;
}

// ---- Session / auth controls (IG + FB only) ---------------------------------

export function supportsSessionControls(platformKey) {
  return SESSION_PLATFORM_BASES.has(basePlatform(platformKey));
}

export function getSessionHandle(accountOrCfg, platformKey) {
  if (!accountOrCfg) return '';
  const cfg = accountOrCfg.platforms
    ? (accountOrCfg.platforms || {})[platformKey]
    : accountOrCfg;
  if (!cfg) return '';
  return String(cfg.username || cfg.pageId || '').trim();
}

function platformApi(base) {
  if (base === 'instagram') return window.api.instagram;
  if (base === 'facebook') return window.api.facebook;
  if (base === 'tiktok') return window.api.tiktok;
  return null;
}

// Sessions are platform-scoped — one saved login per platform covers every
// artist — so the `handle` arg is accepted for signature compat but ignored.
// Main uses the shared per-platform storage path regardless.
export async function checkSession(platformKey, _handle) {
  const base = basePlatform(platformKey);
  const api = platformApi(base);
  if (!api) return { supported: false };
  const r = await api.checkSession(null);
  return { supported: true, checked: true, valid: !!(r && r.valid), raw: r };
}

export async function loginSession(platformKey, _handle) {
  const base = basePlatform(platformKey);
  const api = platformApi(base);
  if (!api) throw new Error('No session login is exposed for this platform yet.');
  return api.login(null);
}

// IG-3: `opts` (e.g. `{ confirmShared: true }`) must reach the main-process
// clearSession() call, and its typed refusal (`{ success:false, shared:true,
// message }`) must reach the caller unmodified — this is the honesty seam a
// caller uses to decide whether to re-invoke with confirmShared. Swallowing
// the result here (returning a bare `{ ok: true }`-style shape) would hide
// the shared-session refusal from every caller.
export async function logoutSession(platformKey, _handle, opts) {
  const base = basePlatform(platformKey);
  const api = platformApi(base);
  if (!api) return { ok: true };
  return api.logout(null, opts);
}

// ---- Per-artist auto-scrape settings ---------------------------------------
//
// The backend already accepts an `autoScrapePerArtist` map on settings:patch
// (electron/shared/validate.js allows keys of UUID form and boolean values).
// We expose it to the renderer through the existing settings.load/patch pair
// — no new IPC channel needed. The scheduler reads the same map from
// settings.json so toggles immediately influence scheduled runs.

export async function loadSettingsBundle() {
  try {
    const s = await window.api.settings.load();
    return s && typeof s === 'object' ? s : {};
  } catch (_error) {
    return {};
  }
}

export function readAutoScrapeFor(settings, accountId) {
  if (!settings || !accountId) return true;
  const map = settings.autoScrapePerArtist;
  if (!map || typeof map !== 'object') return true;
  if (Object.prototype.hasOwnProperty.call(map, accountId)) return !!map[accountId];
  return true;
}

export async function setAutoScrapeFor(accountId, enabled) {
  // Intentionally read-merge-write without expectedRevision: this toggle is a
  // direct user action that should not fail because an unrelated scheduler
  // write bumped the settings revision. If a concurrent writer touched
  // another artist in the same map, last-writer-wins on that specific key.
  const current = await loadSettingsBundle();
  const prior = (current && current.autoScrapePerArtist && typeof current.autoScrapePerArtist === 'object')
    ? current.autoScrapePerArtist
    : {};
  const nextMap = { ...prior, [accountId]: !!enabled };
  const result = await window.api.settings.patch({ autoScrapePerArtist: nextMap });
  if (result && result.success === false) {
    throw new Error(result.error || 'Couldn’t update the automatic sweep setting');
  }
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// Accounts & history sheet (DESIGN-1.6 §5.10; unit 1.5, optimize-16 w1e
// 2026-09-25). Shaping + IPC wrappers only; the sheet renders what these
// return. Nothing here invents a figure: every count is the read model's,
// and an unreadable one stays null ("—" with a reason), never 0.
// ═══════════════════════════════════════════════════════════════════════════
//
// The wrappers below guard with a local `bridge` and call through the full
// window.api path (audit fix 2026-09-25). This file also binds a local
// platform-namespace helper, and tests/renderer-window-api-mirror reads every
// bare call on a local named "api" in this file as a platform-namespace call.
// The full path keeps each call checked against the preload.


/** loadAccountHistory(accountId) → { status: 'ready'|'error', data }. */
export async function loadAccountHistory(accountId) {
  try {
    const bridge = window.api && window.api.accounts;
    if (!accountId || !bridge || typeof bridge.historySummary !== 'function') return { status: 'error', data: null };
    const res = await window.api.accounts.historySummary(accountId);
    if (!res || res.error || !res.ok) return { status: 'error', data: null };
    return { status: 'ready', data: res };
  } catch (_) {
    return { status: 'error', data: null };
  }
}

/**
 * historyHeaderLine(summary) → "Accounts & history · history from Jan 1, 2024
 * (imported) · on this Mac since Apr 19, 2026". Each clause only when the
 * read model has it; no readings → "no readings on this Mac yet".
 */
export function historyHeaderLine(summary, { now = null } = {}) {
  const h = summary && summary.history;
  if (!h || !h.firstDay) return 'Accounts & history · no readings on this Mac yet';
  const parts = ['Accounts & history'];
  parts.push(`history from ${_fmtDay(h.firstDay, now ? { now } : {})}${h.firstImported ? ' (imported)' : ''}`);
  if (h.firstLiveDay && h.firstLiveDay !== h.firstDay) {
    parts.push(`on this Mac since ${_fmtDay(h.firstLiveDay, { year: 'always' })}`);
  } else if (h.firstLiveDay) {
    parts.push('captured on this Mac from the start');
  } else {
    parts.push('nothing captured on this Mac yet, all imported');
  }
  return parts.join(' · ');
}

/**
 * accountDisplayHandle(handle) → the handle as a person reads it. A YouTube
 * Music channel URL becomes "channel UC0Uon…44J"; anything else is kept.
 */
export function accountDisplayHandle(handle) {
  const h = String(handle == null ? '' : handle).trim();
  if (!h) return '';
  const m = /(?:^|\/)channel\/(UC[A-Za-z0-9_-]{6,})/.exec(h);
  if (m) {
    const id = m[1];
    return `channel ${id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-3)}` : id}`;
  }
  if (/^https?:\/\//i.test(h)) {
    try {
      const u = new URL(h);
      const path = u.pathname.replace(/\/+$/, '');
      return path ? path.split('/').pop() : u.host;
    } catch (_) { return h; }
  }
  return h;
}

/**
 * groupAccountsByPersona(accounts, personas) → [{ personaId, title, accounts }]
 * Inset section heads "Elias Thorne III · 8 accounts · primary"; the primary
 * name first, then the others, then accounts under no name.
 */
export function groupAccountsByPersona(accounts, personas) {
  const list = Array.isArray(accounts) ? accounts : [];
  const ps = Array.isArray(personas) ? personas : [];
  const groups = [];
  const order = ps.slice().sort((a, b) => (b.isPrimary === true) - (a.isPrimary === true));
  for (const p of order) {
    const mine = list.filter((a) => a.personaId === p.id);
    if (!mine.length) continue;
    groups.push({
      personaId: p.id,
      title: `${p.name} · ${_fmtCount(mine.length)} account${mine.length === 1 ? '' : 's'}${p.isPrimary ? ' · primary' : ''}`,
      accounts: mine,
    });
  }
  const loose = list.filter((a) => !a.personaId || !ps.some((p) => p.id === a.personaId));
  if (loose.length) {
    groups.push({
      personaId: null,
      title: `Not under a name · ${_fmtCount(loose.length)} account${loose.length === 1 ? '' : 's'}`,
      accounts: loose,
    });
  }
  return groups;
}

/**
 * scheduleSentence({ included, master }) → the effective state of "Include in
 * scheduled collection" against the master Automatic collection switch.
 * master: true | false | null (couldn't read).
 */
export function scheduleSentence({ included, master }) {
  if (master === null || master === undefined) {
    return included
      ? 'Included. Couldn’t read whether automatic collection is on.'
      : 'Not included. Couldn’t read whether automatic collection is on.';
  }
  if (included && master) return 'Included. Automatic collection is on, so this artist is collected on schedule.';
  if (included && !master) return 'Included, but automatic collection is off for every artist, so nothing runs on a schedule.';
  if (!included && master) return 'Not included. Automatic collection still runs for the other artists.';
  return 'Not included, and automatic collection is off.';
}

/** readMasterAutoCollect(settings) → true | false | null. */
export function readMasterAutoCollect(settings) {
  if (!settings || typeof settings !== 'object') return null;
  if (typeof settings.autoScrapeEnabled === 'boolean') return settings.autoScrapeEnabled;
  return null;
}

// The dry run's per-table keys (electron/v2/write-models/accounts.js
// ACCOUNT_PURGE_PLAN) in the owner's words. A key the plan adds later is
// still listed under its own name, never dropped.
const REMOVAL_WORDS = Object.freeze({
  snapshots: ['daily reading', 'daily readings'],
  posts: ['post record (including any marked removed)', 'post records (including any marked removed)'],
  metricPoints: ['post-view reading', 'post-view readings'],
  comments: ['comment', 'comments'],
  releases: ['release', 'releases'],
  releaseMetricPoints: ['release reading', 'release readings'],
  releaseTracks: ['release track', 'release tracks'],
  releaseGeo: ['release audience-geography row', 'release audience-geography rows'],
  releaseInsights: ['release insight', 'release insights'],
  releaseSources: ['release source row', 'release source rows'],
  releaseWindowStats: ['release-window statistic', 'release-window statistics'],
  deletedReleases: ['removed-release record', 'removed-release records'],
  audienceGeo: ['audience-geography row', 'audience-geography rows'],
  audienceDemographics: ['demographic row', 'demographic rows'],
  audienceSources: ['audience-source row', 'audience-source rows'],
  streamImports: ['import', 'imports'],
  pitchSubmissions: ['pitch', 'pitches'],
  amazonAlbumPitches: ['Amazon album pitch', 'Amazon album pitches'],
  pitchStatusEvents: ['pitch status event', 'pitch status events'],
  pitchArtistStats: ['pitch statistic (artist)', 'pitch statistics (artist)'],
  pitchBandStats: ['pitch statistic (band)', 'pitch statistics (band)'],
  pitchSongStats: ['pitch statistic (song)', 'pitch statistics (song)'],
  goals: ['goal', 'goals'],
  notes: ['Journal note or task', 'Journal notes and tasks'],
  savedQuestions: ['saved question', 'saved questions'],
  reportCompositions: ['saved report', 'saved reports'],
  milestones: ['milestone', 'milestones'],
  platformMilestones: ['platform milestone', 'platform milestones'],
  platformPlacements: ['playlist placement', 'playlist placements'],
  playlistFollowerSnapshots: ['playlist-follower reading', 'playlist-follower readings'],
  shazamCounts: ['Shazam reading', 'Shazam readings'],
  catalogAlbumStats: ['catalog album statistic', 'catalog album statistics'],
  postGroupOverrides: ['post-grouping choice', 'post-grouping choices'],
  postReleaseLinks: ['post-to-release link', 'post-to-release links'],
  postVisualAssets: ['post image record', 'post image records'],
  creativePostAnalyses: ['post analysis', 'post analyses'],
  creativeAnalysisJobs: ['post analysis job', 'post analysis jobs'],
  rawScrapeResults: ['raw capture record', 'raw capture records'],
  scrapeRuns: ['collection run record', 'collection run records'],
  platforms: ['account', 'accounts'],
  placeNameAnswers: ['Place name you confirmed', 'Place names you confirmed'],
  personas: ['persona', 'personas'],
  releaseWindows: ['release window', 'release windows'],
  hiddenSpans: ['span hidden on charts', 'spans hidden on charts'],
  pins: ['pin on this Mac', 'pins on this Mac'],
});
const REMOVAL_MAIN = Object.freeze(['snapshots', 'posts', 'comments', 'releases', 'pitchSubmissions', 'goals', 'notes', 'releaseWindows']);

function _removalLabel(key, n) {
  const w = REMOVAL_WORDS[key];
  if (!w) return key;
  return n === 1 ? w[0] : w[1];
}

/**
 * removalCountRows(preview, extras) → { main: [{ key, count, label }], all: [...] }
 * `preview` = the accounts:removal-preview answer; `extras` = counts the
 * sheet reads itself ({ releaseWindows, hiddenSpans, pins }) — used only when
 * the dry run does not already count that table. A null count reads
 * "couldn't count", never 0. `main` is the short "including…" list (non-zero
 * counts only); `all` is every kind of record, zeros included.
 */
export function removalCountRows(preview, extras = null) {
  const tables = preview && preview.tables && typeof preview.tables === 'object' ? { ...preview.tables } : {};
  // An older dry run (or a caller) with only the summary: read the same counts from it.
  const sum = preview && preview.summary && typeof preview.summary === 'object' ? preview.summary : null;
  if (sum && !Object.keys(tables).length) {
    const map = { snapshots: 'dailyReadings', posts: 'posts', comments: 'comments', releases: 'releases', goals: 'goals', savedQuestions: 'savedQuestions', platforms: 'platforms' };
    for (const [k, sk] of Object.entries(map)) if (sk in sum) tables[k] = sum[sk];
    if ('pitchRows' in sum) tables.pitchSubmissions = sum.pitchRows;
  }
  const ex = extras && typeof extras === 'object' ? extras : {};
  for (const k of ['releaseWindows', 'hiddenSpans', 'pins']) {
    if (!(k in tables) && k in ex) tables[k] = ex[k];
  }
  if (preview && preview.summary && typeof preview.summary.notes === 'number') tables.notes = preview.summary.notes;
  const row = (key) => {
    const n = tables[key];
    const known = typeof n === 'number' && Number.isFinite(n);
    return { key, n: known ? n : null, count: known ? _fmtCount(n) : '—', label: known ? _removalLabel(key, n) : `${_removalLabel(key, 2)} (couldn’t count)` };
  };
  const all = Object.keys(tables).map(row).sort((a, b) => {
    const ia = REMOVAL_MAIN.indexOf(a.key); const ib = REMOVAL_MAIN.indexOf(b.key);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return (b.n || 0) - (a.n || 0);
  });
  // The short list reads as a sentence ("1,282 post records"); the full list
  // is a table, so its nouns stay plural and carry the qualifiers.
  const main = REMOVAL_MAIN.map(row).filter((r) => r.n !== null && r.n > 0)
    .map((r) => (r.key === 'posts' ? { ...r, label: r.n === 1 ? 'post record' : 'post records' } : r));
  const allRows = all.map((r) => (r.n === null ? r : { ...r, label: _removalLabel(r.key, 2) }));
  return { main, all: allRows };
}

/** moveAccountToPersona(accountId, platformKey, personaId|null) → { ok } | { ok:false, error }. */
export async function moveAccountToPersona(accountId, platformKey, personaId) {
  try {
    const bridge = window.api && window.api.v2 && window.api.v2.personas;
    if (!bridge || typeof bridge.assignPlatform !== 'function') return { ok: false, error: 'Moving accounts is not available here.' };
    const res = await window.api.v2.personas.assignPlatform(accountId, { platformKey, personaId: personaId || null });
    if (!res || res.error) return { ok: false, error: (res && res.error) || 'Couldn’t move that account.' };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Couldn’t move that account.' };
  }
}

/** hideSpanOnCharts(accountId, { platformKey, fromDay, toDay }) → { ok, id } | { ok:false, error }. */
export async function hideSpanOnCharts(accountId, span) {
  try {
    const bridge = window.api && window.api.v2 && window.api.v2.hiddenSpans;
    if (!bridge || typeof bridge.hide !== 'function') return { ok: false, error: 'Hiding on charts is not available here.' };
    const res = await window.api.v2.hiddenSpans.hide(accountId, { platformKey: span.platformKey, fromDay: span.fromDay, toDay: span.toDay });
    if (!res || res.error || !res.ok) return { ok: false, error: (res && res.error) || 'Couldn’t hide that span.' };
    _hiddenCache.delete(accountId);
    return { ok: true, id: res.id };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Couldn’t hide that span.' };
  }
}

/** showSpanOnCharts(accountId, id) → { ok } | { ok:false, error }. */
export async function showSpanOnCharts(accountId, id) {
  try {
    const bridge = window.api && window.api.v2 && window.api.v2.hiddenSpans;
    if (!bridge || typeof bridge.show !== 'function') return { ok: false, error: 'Not available here.' };
    const res = await window.api.v2.hiddenSpans.show(accountId, id);
    if (!res || res.error || !res.ok) return { ok: false, error: (res && res.error) || 'Couldn’t show that span again.' };
    _hiddenCache.delete(accountId);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Couldn’t show that span again.' };
  }
}

// ── G-FB: the chart helper ──────────────────────────────────────────────────
// Charts read the owner's hidden spans and leave those days undrawn. The
// readings stay everywhere else (tables, exports, the Sheets mirror); a chart
// that drops a span must say so in its footer with `hiddenSpanNote`.

const _hiddenCache = new Map(); // accountId → { at, spans }
const HIDDEN_CACHE_MS = 60 * 1000;

/** loadHiddenSpans(accountId) → [{ id, platformKey, fromDay, toDay, detail }] ([] when unreadable). */
export async function loadHiddenSpans(accountId, { fresh = false } = {}) {
  if (!accountId) return [];
  const hit = _hiddenCache.get(accountId);
  if (!fresh && hit && Date.now() - hit.at < HIDDEN_CACHE_MS) return hit.spans;
  try {
    const bridge = window.api && window.api.v2 && window.api.v2.hiddenSpans;
    if (!bridge || typeof bridge.list !== 'function') return [];
    const res = await window.api.v2.hiddenSpans.list(accountId);
    const spans = res && res.ok && Array.isArray(res.spans) ? res.spans : [];
    _hiddenCache.set(accountId, { at: Date.now(), spans });
    return spans;
  } catch (_) {
    return [];
  }
}

function _dayOf(point) {
  const v = point && (point.date || point.day || point.snapshotDate || point.snapshot_date || point.t);
  if (typeof v !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v);
  return m ? m[1] : null;
}

/**
 * dropHiddenSpans(points, spans, platformKey) → { points, dropped }.
 * Display-level only: returns a NEW array without the points whose day falls
 * inside a live hidden span for that exact account; the input is untouched.
 * `dropped` is how many points were left out (0 when none apply).
 */
export function dropHiddenSpans(points, spans, platformKey) {
  const list = Array.isArray(points) ? points : [];
  const mine = (Array.isArray(spans) ? spans : []).filter((s) => s && s.platformKey === platformKey);
  if (!mine.length) return { points: list, dropped: 0 };
  const out = list.filter((p) => {
    const d = _dayOf(p);
    return !(d && mine.some((s) => d >= s.fromDay && d <= s.toDay));
  });
  return { points: out, dropped: list.length - out.length };
}

/** hiddenSpanNote(spans, platformKey) → "Apr 11, 2025 – Apr 20, 2026 hidden on charts (looks copied)" | ''. */
export function hiddenSpanNote(spans, platformKey, fmtWindowFn = null) {
  const mine = (Array.isArray(spans) ? spans : []).filter((s) => s && s.platformKey === platformKey);
  if (!mine.length) return '';
  // Default: 'Apr 11, 2025 – Apr 20, 2026' (both years when the span crosses one).
  const fmt = typeof fmtWindowFn === 'function' ? fmtWindowFn : (a, b) => _fmtSpan(a, b);
  return mine.map((s) => `${fmt(s.fromDay, s.toDay)} hidden on charts${s.reason === 'copied_history' ? ' (looks copied)' : ''}`).join('; ');
}
