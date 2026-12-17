'use strict';

// Google Calendar sync engine (MAIN process). PLAN-1.7 §4.3. 1.7 phase 2,
// 2026-10-01. Fetches through google-client.js and stores through the
// calendar-sync write model (electron/v2/write-models/calendar-sync.js),
// which owns every row: calendar_raw_events keyed by (calendar, event,
// instance) plus etag / updated, the events projection, the duplicate
// candidates (asked about, never auto-merged unless the source_ref matches)
// and the travel / personal layers that never reach reports.
//
// READS ONLY WHEN CALLED. No timers, no polling: the calendar view or Today
// asks, the engine reads once. Two calls for the same calendar while one is
// running share that one read.
//
// ONE CALENDAR (syncSource)
//   plan 'skip'        unticked: nothing is read (its events stay, hidden).
//   plan 'reauth'      Google refused the sign-in earlier: nothing is read
//                      until markSignedIn.
//   plan 'incremental' events.list with the stored syncToken, every page;
//                      the new token is stored only with the last page, so
//                      a failure part-way replays from the old token
//                      (unchanged rows are skipped by etag).
//   plan 'full'        beginFullSync -> one applyProviderEvents per page ->
//                      finishFullSync with nextSyncToken. The window is 90
//                      days back to 365 days ahead; only rows starting in
//                      it can be swept (an older gig stays). A failure
//                      part-way leaves the run open and sweeps nothing.
//   410 Gone           the token is dropped (resetSyncToken) and the
//                      calendar is read in full again, once. An incremental
//                      read that runs past MAX_PAGES does the same, so the
//                      next call never replays the same runaway pages. The raw key
//                      makes the re-read land on the same rows: no
//                      duplicates.
//   needs sign-in      recordSyncError({ needsReauth: true }): Status shows
//                      "Google Calendar needs you to sign in again". The
//                      token, raw rows and events are untouched.
//   any other failure  recordSyncError; the next call tries again.
//
// ARTIST: artist-rules.makeArtistFor (title rules, the calendar's artist, a
// name in the title on an all-artists calendar), handed to the write model
// as artistFor. artistForDeps(deps) gives the SAME function to callers that
// re-map a calendar (setSourceArtist / setSourceKind / reapplyArtists), so a
// re-map and a sync never disagree.
//
// DUPLICATES: syncSource returns the "Same gig?" candidates its writes
// raised (new events, and updates that moved an event onto another gig's
// day). Nothing is merged. A caller with no dialog open may drop them: the
// read model's pendingDuplicates recomputes every open question.
//
// API (deps = { client, db?, now?, titleRules? })
//   discoverCalendars({ accountEmail? }, deps) -> { ok, accountEmail, sources, created } | { ok: false, error }
//     accountEmail defaults to the primary calendar's id (Google's primary
//     calendar id IS the account email; the read-only scope gives no profile)
//   syncSource(sourceId, deps) -> { ok, mode, pages, inserted, updated, cancelled, unchanged, skipped,
//                                   candidates, errors, resynced } | { ok: false, mode, error, needsReauth }
//   syncAccount({ accountEmail }, deps) -> { ok, results: [{ sourceId, ...syncSource }] }
//   markSignedIn({ accountEmail }, deps) -> { ok, sources }
//   artistForDeps(deps) -> (item, sourceRow) -> accountId | null
//   NEEDS_REAUTH_MESSAGE

const cal = require('../v2/write-models/calendar-sync');
const { resolveDb } = require('../v2/write-models/_local-tx');
const { makeArtistFor } = require('./artist-rules');
const { MAX_PAGES } = require('./google-client');

const NEEDS_REAUTH_MESSAGE = 'Google Calendar needs you to sign in again.';
const MESSAGES = Object.freeze({
  gcal_rate_limited: 'Google Calendar is busy. The next read will try again.',
  gcal_unavailable: 'Google Calendar could not be reached. The next read will try again.',
  gcal_token_temporarily_unavailable: 'Google sign-in could not be checked. The next read will try again.',
  gcal_too_many_pages: 'This calendar returned more pages than expected.',
});

const _inflight = new Map();

function _ctx(deps) {
  return { db: resolveDb(deps), now: deps.now };
}

function _isReauth(code) {
  return code === 'gcal_reauth_required';
}

function _message(code) {
  if (_isReauth(code)) return NEEDS_REAUTH_MESSAGE;
  return MESSAGES[code] || `Google Calendar read failed (${String(code || 'unknown').slice(0, 60)}).`;
}

function _artistFor(db, deps) {
  return makeArtistFor({ accounts: db.prepare('SELECT id, name FROM accounts').all(), titleRules: deps.titleRules });
}

/** The engine's artist decision for this DB and title rules, for re-map callers. */
function artistForDeps(deps = {}) {
  return _artistFor(resolveDb(deps), deps);
}

function _sum(total, page) {
  for (const k of ['inserted', 'updated', 'cancelled', 'unchanged', 'skipped']) total[k] += page[k] || 0;
  if (Array.isArray(page.errors)) total.errors.push(...page.errors);
  if (Array.isArray(page.candidates)) total.candidates.push(...page.candidates);
}

function _fail(ctx, sourceId, mode, code) {
  const needsReauth = _isReauth(code);
  cal.recordSyncError({ sourceId, error: _message(code), needsReauth }, ctx);
  return { ok: false, mode, error: code, needsReauth, message: _message(code) };
}

/**
 * The calendars the signed-in account can see. A new one is registered
 * unticked and 'personal' (the write model's safe default); a known one only
 * gets its name and zone refreshed. A calendar gone from the list is left as
 * it is (never deleted).
 */
async function discoverCalendars({ accountEmail } = {}, deps = {}) {
  const ctx = _ctx(deps);
  const res = await deps.client.listCalendars();
  if (res.error) return { ok: false, error: res.error, needsReauth: _isReauth(res.error), message: _message(res.error) };
  if (!accountEmail) {
    const primary = res.items.find((c) => c.primary);
    if (!primary || !/^[^@\s]+@[^@\s]+$/.test(primary.id)) return { ok: false, error: 'gcal_no_account_email', needsReauth: false, message: 'Google did not say which account this is.' };
    accountEmail = primary.id;
  }
  const sources = [];
  let created = 0;
  for (const c of res.items) {
    const r = cal.registerSource({ accountEmail, calendarId: c.id, displayName: c.summary, timeZone: c.timeZone }, ctx);
    if (r.created) created += 1;
    else {
      if (c.summary && c.summary !== r.source.display_name) cal.setSourceDisplayName({ sourceId: r.source.id, displayName: c.summary }, ctx);
      if (c.timeZone && c.timeZone !== r.source.time_zone) cal.setSourceTimeZone({ sourceId: r.source.id, timeZone: c.timeZone }, ctx);
    }
    sources.push(ctx.db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(r.source.id));
  }
  return { ok: true, accountEmail: String(accountEmail).toLowerCase(), sources, created };
}

async function _incremental(src, syncToken, deps, ctx, total, artistFor) {
  let pageToken = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await deps.client.listEvents(pageToken ? { calendarId: src.calendar_id, syncToken, pageToken } : { calendarId: src.calendar_id, syncToken });
    if (res.error) return res;
    total.pages += 1;
    const last = !res.nextPageToken;
    // The token moves only with the last page.
    _sum(total, cal.applyProviderEvents({ sourceId: src.id, items: res.items, nextSyncToken: last ? res.nextSyncToken : null, artistFor }, ctx));
    if (last) return { ok: true };
    pageToken = res.nextPageToken;
  }
  return { error: 'gcal_too_many_pages' };
}

async function _full(src, deps, ctx, total, artistFor) {
  const { timeMin, timeMax } = deps.client.fullReadWindow();
  const { runId } = cal.beginFullSync({ sourceId: src.id }, ctx);
  let pageToken = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await deps.client.listEvents({ calendarId: src.calendar_id, timeMin, timeMax, pageToken });
    if (res.error) return res; // the run stays open and sweeps nothing
    total.pages += 1;
    if (res.timeZone && res.timeZone !== src.time_zone) {
      cal.setSourceTimeZone({ sourceId: src.id, timeZone: res.timeZone }, ctx);
      src = { ...src, time_zone: res.timeZone };
    }
    _sum(total, cal.applyProviderEvents({ sourceId: src.id, items: res.items, runId, artistFor }, ctx));
    if (!res.nextPageToken) {
      // Only rows inside the window were asked about; older gigs are kept.
      total.cancelled += cal.finishFullSync({ sourceId: src.id, runId, nextSyncToken: res.nextSyncToken, window: { timeMin, timeMax } }, ctx).cancelled;
      return { ok: true };
    }
    pageToken = res.nextPageToken;
  }
  return { error: 'gcal_too_many_pages' };
}

async function _syncSource(sourceId, deps) {
  const ctx = _ctx(deps);
  const plan = cal.getSyncPlan({ sourceId }, ctx);
  if (plan.mode === 'skip') return { ok: true, mode: 'skip' };
  if (plan.mode === 'reauth') return { ok: false, mode: 'reauth', error: 'gcal_reauth_required', needsReauth: true, message: NEEDS_REAUTH_MESSAGE };
  const src = ctx.db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(sourceId);
  const artistFor = _artistFor(ctx.db, deps);
  const total = { ok: true, mode: plan.mode, pages: 0, inserted: 0, updated: 0, cancelled: 0, unchanged: 0, skipped: 0, candidates: [], errors: [], resynced: false };
  let res = plan.mode === 'incremental'
    ? await _incremental(src, plan.syncToken, deps, ctx, total, artistFor)
    : await _full(src, deps, ctx, total, artistFor);
  if (res.error === 'gcal_sync_token_expired' || (plan.mode === 'incremental' && res.error === 'gcal_too_many_pages')) {
    // 410 Gone: the token (or a full read's page token) expired. A runaway
    // incremental read would replay the same pages on every call. Either way:
    // read it all again, once.
    cal.resetSyncToken({ sourceId }, ctx);
    total.resynced = true;
    total.mode = 'full';
    res = await _full(src, deps, ctx, total, artistFor);
  }
  if (res.error) return _fail(ctx, sourceId, total.mode, res.error);
  return total;
}

/** Read one calendar now. Concurrent calls for the same calendar share one read. */
function syncSource(sourceId, deps = {}) {
  const key = String(sourceId);
  const running = _inflight.get(key);
  if (running) return running;
  const p = _syncSource(sourceId, deps).catch((err) => ({
    ok: false, mode: 'error', error: 'gcal_engine_failed', needsReauth: false,
    message: String((err && err.message) || err).slice(0, 200),
  }));
  _inflight.set(key, p);
  p.finally(() => { if (_inflight.get(key) === p) _inflight.delete(key); });
  return p;
}

function _accountSources(db, accountEmail) {
  return db.prepare("SELECT * FROM calendar_sources WHERE provider = 'google' AND account_email = ? ORDER BY display_name, calendar_id")
    .all(String(accountEmail || '').toLowerCase());
}

/**
 * Read every ticked calendar of one Google account, one after another. A
 * refused sign-in stops the round and marks the account's other calendars
 * too (one sign-in serves them all).
 */
async function syncAccount({ accountEmail } = {}, deps = {}) {
  const ctx = _ctx(deps);
  const results = [];
  const list = _accountSources(ctx.db, accountEmail).filter((s) => s.enabled === 1);
  for (let i = 0; i < list.length; i += 1) {
    const r = await syncSource(list[i].id, deps);
    results.push({ sourceId: list[i].id, ...r });
    if (r.needsReauth) {
      for (const rest of list.slice(i + 1)) {
        cal.recordSyncError({ sourceId: rest.id, error: NEEDS_REAUTH_MESSAGE, needsReauth: true }, ctx);
        results.push({ sourceId: rest.id, ok: false, mode: 'reauth', error: 'gcal_reauth_required', needsReauth: true, message: NEEDS_REAUTH_MESSAGE });
      }
      break;
    }
  }
  return { ok: results.every((r) => r.ok), results };
}

/** He signed in again: every calendar of the account may be read again. */
function markSignedIn({ accountEmail } = {}, deps = {}) {
  const ctx = _ctx(deps);
  const list = _accountSources(ctx.db, accountEmail);
  for (const s of list) cal.clearNeedsReauth({ sourceId: s.id }, ctx);
  return { ok: true, sources: list.length };
}

module.exports = { discoverCalendars, syncSource, syncAccount, markSignedIn, artistForDeps, NEEDS_REAUTH_MESSAGE };
