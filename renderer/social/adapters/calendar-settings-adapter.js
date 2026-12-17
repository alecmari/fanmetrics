// adapters/calendar-settings-adapter.js — Settings › Calendars (1.7 U7).
//
// The page's three reads (calendar:status, calendar:title-rules,
// calendar:listing-pages) and its writes, plus the PURE shaping the page
// draws from. Compatibility logic lives here (renderer rule), so the page
// module only lays out what this file decides.
//
// Honesty rules this file owns:
//   · A read that failed is `null` (drawn as "Couldn't read" + Retry), never
//     an empty list that would read as "you have no calendars".
//   · No Google OAuth client (owner gate G1): the account state is
//     'not-configured' and the page draws one line and NO button. Nothing here
//     ever calls connect in that state.
//   · Per-calendar event counts are drawn only when the status read carries a
//     number for that calendar; a missing count is never 0.

import { fmtRelative, JUST_NOW } from '../lib/passport-format.js';

/** Mirrors electron/calendar/sync-engine.js NEEDS_REAUTH_MESSAGE (a test pins equality). */
export const NEEDS_REAUTH_MESSAGE = 'Google Calendar needs you to sign in again.';
export const NOT_CONFIGURED_TEXT = 'Google Calendar sign-in is not set up in this build';

/** calendar-sync KINDS, in the order the menu offers them. */
export const KIND_OPTIONS = Object.freeze([
  Object.freeze({ value: 'shows', label: 'Shows' }),
  Object.freeze({ value: 'press', label: 'Press, radio, TV' }),
  Object.freeze({ value: 'travel', label: 'Travel' }),
  Object.freeze({ value: 'personal', label: 'Personal' }),
]);

/** validate-calendar-17 LISTING_SITES, with their display names. */
export const LISTING_SITES = Object.freeze([
  Object.freeze({ key: 'songkick', label: 'Songkick', domain: 'songkick.com' }),
  Object.freeze({ key: 'bandsintown', label: 'Bandsintown', domain: 'bandsintown.com' }),
  Object.freeze({ key: 'allevents', label: 'AllEvents', domain: 'allevents.in' }),
]);

export const FROM_TITLE = '';
export const FROM_TITLE_LABEL = 'From the title';

function bridge() {
  try {
    const v2 = typeof window !== 'undefined' && window.api && window.api.v2;
    return v2 && v2.calendar ? v2.calendar : null;
  } catch (_) { return null; }
}

async function _call(fn) {
  try {
    const r = await fn();
    return r == null ? null : r;
  } catch (_) {
    return null;
  }
}

/**
 * loadCalendarSettings() → { status, rules, listing } where each is the raw IPC
 * answer or null when that read failed (an `ok:false` answer counts as failed).
 */
export async function loadCalendarSettings(api = bridge()) {
  if (!api) return { status: null, rules: null, listing: null };
  const [status, rules, listing] = await Promise.all([
    _call(() => api.status()),
    _call(() => api.titleRules()),
    _call(() => api.listingPages()),
  ]);
  const okOr = (r) => (r && r.ok === false ? null : r);
  return { status: okOr(status), rules: okOr(rules), listing: okOr(listing) };
}

// ── pure shaping ────────────────────────────────────────────────────────────

/** "just now" · "12 minutes ago" · "3 hours ago" · "2 days ago" (release-18:
 *  the shared Intl ladder, fmtRelative); null for no/unparseable time. */
export function readAgo(iso, nowMs) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  return fmtRelative(new Date(Math.min(t, now)).toISOString(), { now, maxDays: Infinity }) || JUST_NOW;
}

function artistsFrom(list) {
  const out = [];
  const seen = new Set();
  for (const a of Array.isArray(list) ? list : []) {
    if (!a || a.id == null) continue;
    const id = String(a.id);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: a.name ? String(a.name) : id });
  }
  return out;
}

/**
 * A rule's "billed as" note: the phrase, when it is not part of the artist's
 * own name ("MrSynthman" → Elias Thorne is billed as MrSynthman; "Delia" →
 * Delia Marsh is not).
 */
export function billedAsFor(phrase, artistName) {
  const p = String(phrase || '').trim();
  if (!p) return null;
  const n = String(artistName || '').toLowerCase();
  if (n && n.includes(p.toLowerCase())) return null;
  return p;
}

/**
 * An alias phrase's billing name: "F&F" (an initialism) or "Feathers" (a
 * part) of a longer billing name the same artist carries → that name. null
 * when the phrase abbreviates none of them.
 */
export function aliasOf(phrase, names) {
  const p = String(phrase || '').trim();
  if (p.length < 2) return null;
  const pl = p.toLowerCase();
  const letters = pl.replace(/[^\p{L}\p{N}]/gu, '');
  const words = (n) => n.toLowerCase().split(/[^\p{L}\p{N}&]+/u).filter(Boolean);
  const isJoin = (w) => w === 'and' || w === '&';
  const initials = (n) => words(n).filter((w) => !isJoin(w)).map((w) => Array.from(w)[0]).join('');
  // A part counts only as whole words: the phrase's words are a contiguous run
  // of the name's words, and not only joiners ("and", "&") on their own.
  const pw = words(pl);
  const partOf = (n) => {
    if (!pw.length || pw.every(isJoin)) return false;
    const nw = words(n);
    for (let i = 0; i + pw.length <= nw.length; i += 1) {
      if (pw.every((w, j) => nw[i + j] === w)) return true;
    }
    return false;
  };
  const hit = (Array.isArray(names) ? names : [])
    .map((n) => String(n || '').trim())
    .filter((n) => n && n.length > p.length && n.toLowerCase() !== pl)
    .filter((n) => partOf(n) || (letters.length >= 2 && initials(n) === letters))
    .sort((x, y) => y.length - x.length)[0];
  return hit || null;
}

/** Strip the scheme and www. for display ("songkick.com/artists/…"). */
export function displayUrl(url) {
  const s = String(url || '').trim();
  return s.replace(/^https:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');
}

/**
 * What the owner typed → the URL the channel validates: https added when there
 * is no scheme. Any scheme the owner typed (http:// included) is passed through
 * unchanged, so the channel refuses a non-https page with its own message.
 */
export function normaliseUrl(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  return `https://${s}`;
}

function accountState(status) {
  if (!status) return { state: 'unread' };
  const accounts = Array.isArray(status.accounts)
    ? status.accounts.filter((x) => typeof x === 'string' && x)
    : [];
  const configured = status.configured === true;
  const base = { accounts, configured, lastReadAt: status.lastReadAt || null };
  if (status.needsReauth) return { ...base, state: 'reauth' };
  if (accounts.length > 0) return { ...base, state: 'connected' };
  if (!configured) return { ...base, state: 'not-configured' };
  return { ...base, state: 'not-connected' };
}

/**
 * buildCalendarSettingsVM({ status, rules, listing }, { artists, now })
 *   → { account, calendars|null, rules|null, listing|null, artists }
 */
export function buildCalendarSettingsVM(raw = {}, { artists = [], now = Date.now() } = {}) {
  const ar = artistsFrom(artists);
  const nameOf = (id) => {
    const a = ar.find((x) => x.id === String(id));
    return a ? a.name : null;
  };
  const status = raw && raw.status && typeof raw.status === 'object' ? raw.status : null;

  const account = accountState(status);
  account.readAgo = readAgo(account.lastReadAt, now);

  // Billed-as names an artist's events may carry: the listing's billed-as map
  // plus every title rule whose phrase is not the artist's own name. A
  // calendar whose name holds one of them, and whose owner is that artist,
  // says so ("Elias Thorne · billed as Frost and Feathers").
  const billedNames = [];
  const billedMap = raw && raw.listing && raw.listing.billedAs && typeof raw.listing.billedAs === 'object' ? raw.listing.billedAs : {};
  for (const [label, acc] of Object.entries(billedMap)) {
    if (label && acc != null) billedNames.push({ label: String(label), accountId: String(acc) });
  }
  if (raw && raw.rules && Array.isArray(raw.rules.rules)) {
    for (const r of raw.rules.rules) {
      if (!r || typeof r.phrase !== 'string' || r.accountId == null) continue;
      if (billedAsFor(r.phrase, nameOf(r.accountId)) && !billedNames.some((b) => b.label.toLowerCase() === r.phrase.trim().toLowerCase())) {
        billedNames.push({ label: r.phrase.trim(), accountId: String(r.accountId) });
      }
    }
  }
  const billedAsCalendar = (calName, accountId) => {
    if (!accountId) return null;
    const n = String(calName || '').toLowerCase();
    // Longest match first, so "Frost and Feathers" wins over "Frost".
    const hit = billedNames
      .filter((b) => b.accountId === accountId && b.label && n.includes(b.label.toLowerCase()))
      .sort((a, b) => b.label.length - a.label.length)[0];
    return hit ? hit.label : null;
  };

  let calendars = null;
  if (status) {
    const sources = Array.isArray(status.sources) ? status.sources : [];
    const rows = sources.filter((s) => s && s.id != null).map((s) => {
      const kind = KIND_OPTIONS.some((k) => k.value === s.kind) ? s.kind : null;
      const accountId = s.accountId == null ? null : String(s.accountId);
      return {
        id: String(s.id),
        name: s.displayName ? String(s.displayName) : 'Untitled calendar',
        enabled: s.enabled === true,
        kind,
        accountId,
        artistName: accountId ? nameOf(accountId) : null,
        billedAs: accountId && nameOf(accountId) ? billedAsCalendar(s.displayName, accountId) : null,
        eventCount: Number.isFinite(s.eventCount) ? s.eventCount : null,
        needsReauth: s.needsReauth === true,
        lastError: s.lastError ? String(s.lastError) : null,
      };
    });
    calendars = {
      rows,
      ticked: rows.filter((r) => r.enabled).length,
      total: rows.length,
      hasCounts: rows.some((r) => r.eventCount != null),
    };
  }

  let rules = null;
  if (raw && raw.rules && Array.isArray(raw.rules.rules)) {
    rules = raw.rules.rules
      .filter((r) => r && typeof r.phrase === 'string' && r.accountId != null)
      .map((r) => {
        const artistName = nameOf(r.accountId);
        const accountId = String(r.accountId);
        // No note for a rule that points at no current artist: the row already
        // says "Not one of your artists" and a billing claim would contradict it.
        // An alias ("F&F") names the billing it abbreviates ("Frost and Feathers").
        const own = artistName ? billedAsFor(r.phrase, artistName) : null;
        const alias = own
          ? aliasOf(own, billedNames.filter((b) => b.accountId === accountId).map((b) => b.label))
          : null;
        return { phrase: r.phrase, accountId, artistName, billedAs: alias || own };
      });
  }

  let listing = null;
  if (raw && raw.listing && typeof raw.listing === 'object') {
    const pages = raw.listing.pages && typeof raw.listing.pages === 'object' ? raw.listing.pages : {};
    const billed = raw.listing.billedAs && typeof raw.listing.billedAs === 'object' ? raw.listing.billedAs : {};
    // Each artist, then the billed-as names that use that artist's pages
    // (the mock's order); billed-as names for someone not in the workspace last.
    const billedRows = Object.entries(billed)
      .map(([label, acc]) => ({ kind: 'billed', label, accountId: String(acc), artistName: nameOf(acc) }));
    const rows = [];
    for (const a of ar) {
      const p = pages[a.id] && typeof pages[a.id] === 'object' ? pages[a.id] : {};
      const urls = {};
      for (const site of LISTING_SITES) urls[site.key] = typeof p[site.key] === 'string' ? p[site.key] : null;
      rows.push({ kind: 'artist', accountId: a.id, name: a.name, urls });
      for (const b of billedRows) if (b.accountId === a.id) rows.push(b);
    }
    for (const b of billedRows) if (b.artistName == null) rows.push(b);
    listing = { rows, raw: { pages: { ...pages }, billedAs: { ...billed } } };
  }

  return { account, calendars, rules, listing, artists: ar };
}

/** The listing map with one URL set (or cleared). Pure. */
export function withListingUrl(raw, accountId, site, url) {
  const pages = { ...((raw && raw.pages) || {}) };
  const row = { ...(pages[accountId] || {}) };
  if (url) row[site] = url; else delete row[site];
  if (Object.keys(row).length) pages[accountId] = row; else delete pages[accountId];
  return { pages, billedAs: { ...((raw && raw.billedAs) || {}) } };
}

/** The listing map with one billed-as name pointed at an artist (or removed when accountId is null). Pure. */
export function withBilledAs(raw, label, accountId) {
  const billedAs = { ...((raw && raw.billedAs) || {}) };
  if (accountId) billedAs[label] = accountId; else delete billedAs[label];
  return { pages: { ...((raw && raw.pages) || {}) }, billedAs };
}

/** "3 events moved" / "No events moved" — how many events a rule or owner change
 *  re-filed. A missing count is never 0: it answers null (the caller says why). */
export function movedText(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
  if (n === 0) return 'No events moved';
  return n === 1 ? '1 event moved' : `${n} events moved`;
}

/** The toast after a rule or owner save. When re-filing failed or the count is
 *  missing, the change is saved but the events have not moved yet — say that,
 *  never "No events moved". */
export const PENDING_REMAP_TEXT = 'Saved. Events re-file on the next read.';
export function savedRemapToast(r) {
  const text = r && r.pendingRemap ? null : movedText(r ? r.remapped : undefined);
  return text ? { tone: 'success', text } : { tone: 'info', text: PENDING_REMAP_TEXT };
}

/** The Read now result as one short line. */
export function readResultText(r) {
  if (!r) return { tone: 'error', text: 'Couldn’t read Google Calendar.' };
  if (r.ok === false) return { tone: 'error', text: r.error ? String(r.error) : 'Couldn’t read Google Calendar.' };
  if (r.skipped === 'not-configured') return { tone: 'info', text: `${NOT_CONFIGURED_TEXT}.` };
  if (r.skipped === 'not-connected') return { tone: 'info', text: 'Sign in to Google Calendar first.' };
  const results = Array.isArray(r.results) ? r.results : [];
  if (results.some((x) => x && x.needsReauth)) return { tone: 'warn', text: NEEDS_REAUTH_MESSAGE };
  const problems = results.reduce((s, x) => s + (x && Number.isFinite(x.errors) ? x.errors : 0), 0);
  if (problems > 0) return { tone: 'warn', text: problems === 1 ? 'Read, with 1 problem' : `Read, with ${problems} problems` };
  return { tone: 'success', text: 'Calendars read' };
}
