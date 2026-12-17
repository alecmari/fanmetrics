// adapters/today-brief-adapter.js — Today's BRIEF (part A, optimize-16
// 2026-09-27 today). Composes the page-level VM for the new brief sections
// (Masthead, Coverage, What changed, Needs you, the roster table) that sit
// above the existing widget board. The board itself keeps reading through its
// own FR-7 seam (handlers.js) — this adapter never touches it.
//
// DATA SOURCES, EVERY ONE THROUGH AN EXISTING CHANNEL:
//   window.api.briefing.weekly(accountId, opts)  the whole per-artist brief
//     (electron/v2/read-models/weekly-brief-read-model.js, already wired —
//     see electron/ipc-contract.js BRIEFING.WEEKLY). This file adds the FIRST
//     renderer caller; it computes nothing the read model does not already
//     hand back (masthead/coverage/missing/cards/alsoUnusual/needsYou are all
//     read verbatim).
//   screens/roster/adapter.js loadRosterBlock/buildRosterVM  the SAME roster
//     read the Roster screen uses (`workspace.load({ roster: true })`), so
//     `renderRosterTable(vm, ctx)` (screens/roster/view.js) can be reused
//     byte-identically for the "Both artists" table.
//
// TODAY COVERS BOTH ARTISTS (CLAUDE.md / DESIGN-1.6 — Today is not scoped to
// the active artist). This adapter reads a weekly brief PER ARTIST in the
// roster and composes them:
//   masthead   the freshest anchored week (the artist read most recently) —
//              stated plainly, never averaged or invented.
//   coverage   missing[] lines from every artist's brief, deduped by kind+key,
//              capped at 4 (BRIEF_RULES.MISSING_CAP already caps per-artist;
//              this cap is the PAGE's own, across artists).
//   whatChanged  every artist's cards[], re-ranked together by `distance`
//              (the read model's own "how many times the move clears its
//              unusual bar" scale — the one cross-kind ranking the read model
//              itself licenses, §1.3 Q6), capped the same way (top 4, next 4
//              as "Also unusual", the rest counted).
//   needsYou   each artist's needsYou, concatenated per field (captureNext,
//              pitchesWaiting, goalsOffPace, openTasks) with the OWNING
//              artist's name attached to each row so a combined list still
//              says whose it is.
//
// A brief that fails to read (`ok !== true`) contributes nothing to the
// combined lists and is recorded in `errors[]` — the page says what it could
// not read rather than silently thinning the count (Honest Instrument).
//
// Escaping is the view's job; this file returns raw strings/numbers.

import { readWeeklyBriefShared } from './today-widget-brief.js';
import { loadRosterBlock, loadRosterHealth, loadRosterSpans, buildRosterVM } from '../screens/roster/adapter.js';
import { daysApart } from '../lib/passport-format.js';
import { capturesLeft } from '../layout/bell-model.js';
import { createMemo, bridgeKey } from '../core/vm-cache.js';
import { loadEditionStatus, statusSyncFrom } from './edition-sync-adapter.js';
import { loadSyncSafety, syncDotFrom } from './sync-safety-adapter.js';

function _api() {
  return (globalThis.window && globalThis.window.api) || null;
}

async function _loadArtistBrief(accountId, opts) {
  const api = _api();
  if (!api || !api.briefing || typeof api.briefing.weekly !== 'function') {
    return { ok: false, reason: 'unavailable', accountId };
  }
  try {
    const r = await readWeeklyBriefShared(api, accountId, opts || null);
    if (!r || r.error) return { ok: false, reason: (r && r.error) || 'read_failed', accountId };
    return r;
  } catch (_) {
    return { ok: false, reason: 'read_failed', accountId };
  }
}

// 2026-09-27 optimize-16 figure-first (p14): a missing line's short NAME for
// the row (2–5 words, sentence case). Taken from the read model's OWN sentence
// — the subject it already states ("Apple Music age & gender were skipped …"
// → "Apple Music age & gender skipped"); nothing is inferred beyond it. The
// full sentence (with its dates) stays behind the row's ⓘ. A sentence this
// does not recognise falls back to a generic-but-honest name per kind.
const MISSING_FALLBACK = Object.freeze({
  source_switch: 'Count changed source',
  skipped_step: 'Capture step skipped',
  not_captured: 'No reading this week',
});
export function missingLabel(line) {
  const text = String((line && line.text) || '').trim();
  const kind = line && line.kind;
  let m;
  if (kind === 'skipped_step') {
    if ((m = text.match(/^(.+?) (?:were|was) skipped\b/))) return m[1] + ' skipped';
    if ((m = text.match(/^(.+?) (?:are|is) still from\b/))) return m[1] + ' out of date';
  } else if (kind === 'not_captured') {
    if ((m = text.match(/^No (.+?) reading\b/))) return 'No ' + m[1] + ' this week';
  } else if (kind === 'source_switch') {
    const who = text.replace(/^↻\s*/, '').match(/^(.+?)(?:\s\(|\s@|:|\snow\b)/);
    if (who && /now reports followers/.test(text)) return who[1] + ' now counts followers';
    if (who) return who[1] + ' count changed source';
  }
  return MISSING_FALLBACK[kind] || 'Needs a look';
}

/** loadRosterVM() → the same VM screens/roster/view.js's renderRosterTable reads. */
export async function loadRosterVM() {
  const res = await loadRosterBlock();
  if (!res.ok) {
    return buildRosterVM({ status: 'error', error: res.error, block: null, health: null, spans: {} });
  }
  const ids = (res.block.artists || []).map((a) => a.id);
  const [health, spans] = await Promise.all([loadRosterHealth(), loadRosterSpans(ids)]);
  return buildRosterVM({ status: 'ready', block: res.block, health, spans, error: null });
}

// ── The hero's catalog card (1.9 Plan D, Today Task 4) ──────────────────────
// The discography VM (discography-adapter.js mapSummaryCard) keeps only the
// formatted card: it drops `key`, the numeric value and `combinedGain`, which
// the Streams gained tile states (its span, "5 of 6 services counted", the
// services left out). This reads the same existing channel
// (`v2.discography.load`, summary only) and hands back the read model's own
// `key: 'catalog'` card untouched. Memoised per artist; a failed read is not
// cached. Nothing here writes or starts a capture.
// Task 7: the card's `countedGainSpark` (the spark over counted services only,
// on the same sparkDates) and `countedGainSparkLeftOut` (the rounded services
// it leaves out) pass through as they are; the hero draws its bars from them.
const _catalogMemo = createMemo({ accept: (c) => c !== undefined });

/** loadCatalogCard(accountId) -> Promise<the read model's catalog card | null>. Rejects on a failed read. */
export function loadCatalogCard(accountId) {
  if (!accountId) return Promise.resolve(null);
  const api = _api();
  if (!api || !api.v2 || !api.v2.discography || typeof api.v2.discography.load !== 'function') return Promise.resolve(null);
  return _catalogMemo.get(`${bridgeKey(api)}:${String(accountId)}`, () => Promise.resolve()
    .then(() => api.v2.discography.load(accountId, { summaryOnly: true }))
    .then((raw) => {
      if (raw && raw.error) throw new Error(String(raw.error));
      const list = raw && Array.isArray(raw.summary) ? raw.summary : [];
      return list.filter((c) => c && c.key === 'catalog')[0] || null;
    }));
}

/** forgetCatalogCards() — drops the memo (a test). */
export function forgetCatalogCards() { _catalogMemo.clear(); }

// ── Needs you, data-quality rows (1.9 Plan D, Today Task 6a) ────────────────
// Both read only what is already on this Mac, through channels the renderer
// already has. Nothing here syncs, publishes, captures or writes.
//
// Held team sync: the shell dot's own function (syncDotFrom, app.js
// _syncDotNow) over the same inputs (the edition status, the sync flags and
// the CACHED cross-check, never forced), so the row and the dot never
// disagree. A row only when the dot's tone is 'held' and it counts cards.
//
// Posts hidden from totals: each artist's dashboard read
// (`v2.dashboard.load`), whose platform cards carry `removedPostCount`.
// Per artist, never added across artists; an artist whose read fails, or
// whose cards carry no such field, has no entry (unknown is never 0).

async function _loadSyncHeld() {
  try {
    const api = _api();
    if (!api || !api.sync) return null;
    const [edition, safety] = await Promise.all([loadEditionStatus(api), loadSyncSafety()]);
    const dot = syncDotFrom({
      sync: statusSyncFrom(edition, { now: Date.now() }),
      edition,
      flags: safety ? safety.flags : null,
      crosscheck: safety ? safety.crosscheck : null,
    });
    return dot && dot.tone === 'held' && Number(dot.count) > 0 ? { count: Number(dot.count) } : null;
  } catch (_) {
    return null;
  }
}

const _dashMemo = createMemo({ accept: (d) => d != null });

function _loadDashboard(api, accountId) {
  return _dashMemo.get(`${bridgeKey(api)}:${String(accountId)}`, () => api.v2.dashboard.load(accountId));
}

async function _loadHiddenPosts(artists) {
  const api = _api();
  if (!api || !api.v2 || !api.v2.dashboard || typeof api.v2.dashboard.load !== 'function') return [];
  const settled = await Promise.allSettled(artists.map((a) => _loadDashboard(api, a.id)));
  const out = [];
  settled.forEach((r, i) => {
    if (r.status !== 'fulfilled' || !r.value || r.value.error) return;
    const cards = Array.isArray(r.value.platformCards) ? r.value.platformCards : [];
    const known = cards.filter((c) => c && Number.isFinite(Number(c.removedPostCount)) && c.removedPostCount !== null && c.removedPostCount !== '');
    if (!known.length) return;
    const n = known.reduce((sum, c) => sum + Number(c.removedPostCount), 0);
    if (n > 0) out.push({ artistId: artists[i].id, artistName: artists[i].name, n });
  });
  return out;
}

/** forgetTodayQualityReads() — drops the dashboard memo (a test). */
export function forgetTodayQualityReads() { _dashMemo.clear(); }

/** Today's line when no artist's brief could be read (a count it could not read is never "none"). */
export const UNREAD_NOTE = 'Captures to do could not be read.';

/**
 * briefCaptureQueue(okBriefs) -> { items } in the capture queue's shape: every
 * artist's needsYou.captureAll entry with `artists: [{ accountId, name }]`, so
 * bell-model.js capturesLeft counts Today with the shell's rule. A brief with
 * no captureAll (older read model) gives captureTotal unkeyed entries.
 */
//
// The read model's captureAll entries are { key, tier, service, reason,
// status } only (review I2): the label is the service's name, and the action
// is the one the writer's captureNextAll entry for the same key carries, else
// a plain route to Connections (Continue capture only navigates).
export function briefCaptureQueue(okBriefs) {
  const items = [];
  for (const b of Array.isArray(okBriefs) ? okBriefs : []) {
    const ny = (b && b.brief && b.brief.needsYou) || {};
    const who = [{ accountId: b.artistId, name: b.artistName }];
    if (Array.isArray(ny.captureAll)) {
      const nextByKey = new Map();
      for (const n of Array.isArray(ny.captureNextAll) ? ny.captureNextAll : []) {
        if (n && n.key != null && !nextByKey.has(n.key)) nextByKey.set(n.key, n);
      }
      for (const it of ny.captureAll) {
        if (!it) continue;
        const twin = nextByKey.get(it.key);
        const action = it.action || (twin && twin.action) || { route: 'connections' };
        items.push({ ...it, label: it.label || it.service || null, action, artists: who });
      }
    } else {
      const n = Math.max(0, Math.floor(Number(ny.captureTotal) || 0));
      for (let i = 0; i < n; i += 1) items.push({ key: null, tier: null, artists: who });
    }
  }
  return { items };
}

/**
 * coverageSkippedFrom(captureQueue) -> [{ artistId, platform, words }]: every
 * queue entry marked `skipped` (a source skipped on purpose), once per artist
 * and platform, with the queue's own words for it (1.9 Plan D Task 7: the
 * Coverage tile draws these as a choice, never as a lateness). The briefs'
 * captureAll does not carry `skipped` yet (ruling R126), so this is empty
 * until it does; nothing is inferred here.
 */
export function coverageSkippedFrom(captureQueue) {
  const items = captureQueue && Array.isArray(captureQueue.items) ? captureQueue.items : [];
  const out = [];
  const seen = new Set();
  for (const it of items) {
    if (!it || typeof it !== 'object' || !it.skipped) continue;
    const cap = it.action && it.action.params && it.action.params.capture;
    const platform = cap && cap.platform ? String(cap.platform)
      : (typeof it.key === 'string' && it.key.includes(':') ? it.key.split(':')[0] : null);
    if (!platform) continue;
    const sk = it.skipped;
    const words = String((sk && typeof sk === 'object' && sk.reason) || (typeof sk === 'string' ? sk : '') || it.reason || '').trim();
    for (const a of Array.isArray(it.artists) ? it.artists : []) {
      if (!a || a.accountId == null) continue;
      const k = String(a.accountId) + '|' + platform;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ artistId: String(a.accountId), platform, words });
    }
  }
  return out;
}

/**
 * loadTodayBriefVM({ lastSeen, role }) → the composed page VM. Never throws;
 * a failed roster or brief read yields honest empty sections, never a thrown
 * route load.
 */
export async function loadTodayBriefVM(opts = {}) {
  const rosterVM = await loadRosterVM();
  const artists = rosterVM.state === 'ready' ? rosterVM.artists : [];
  if (!artists.length) {
    return {
      ok: rosterVM.state !== 'error',
      state: rosterVM.state,
      roster: rosterVM,
      // Task 21 fix round 3: a roster it could not read is not "no captures yet".
      masthead: rosterVM.state === 'error' ? { firstRun: UNREAD_NOTE } : null,
      coverage: { summary: { text: 'No sources yet.' }, chips: [] },
      coverageByArtist: [],
      coverageSkipped: [],
      missing: [],
      whatChanged: { top: null, more: [], also: [], moreCount: 0 },
      needsYou: { captureNext: [], captureQueue: rosterVM.state === 'error' ? null : { items: [] }, pitchesWaiting: [], goalsOffPace: [], openTasks: [], emptyFooter: 'No artists in this workspace yet.' },
      briefs: [],
      errors: [],
    };
  }

  const [results, syncHeld, hiddenPosts] = await Promise.all([
    Promise.all(artists.map((a) => _loadArtistBrief(a.id, { lastSeen: opts.lastSeen || null, role: opts.role || null }))),
    _loadSyncHeld(),
    _loadHiddenPosts(artists).catch(() => []),
  ]);
  const briefs = results.map((brief, i) => ({ artistId: artists[i].id, artistName: artists[i].name, brief }));
  const ok = briefs.filter((b) => b.brief && b.brief.ok);
  const errors = briefs.filter((b) => !b.brief || !b.brief.ok)
    .map((b) => ({ artistId: b.artistId, artistName: b.artistName, reason: b.brief ? b.brief.reason : 'read_failed' }));

  // ── masthead: the week window ─────────────────────────────────────────────
  // 2026-09-27 optimize-16 today — item 2: this used to pick whichever
  // artist's brief had the LATEST anchored week (`endDate` newest), i.e. it
  // named the week after "the latest capture day" — exactly what the mock's
  // rule forbids. Each artist's masthead is anchored to ITS OWN newest
  // reading (weekly-brief-read-model.js Rule W), so two artists read at
  // different times legitimately have different week-ending dates; Today
  // names the EARLIEST (most conservative — both artists' data actually
  // covers it) and, when they differ, says so rather than silently picking
  // one artist's fresher capture as if it spoke for both.
  let masthead = null;
  let mastheadArtist = null;
  for (const b of ok) {
    const m = b.brief.masthead;
    if (!m || !m.endDate) continue;
    if (!masthead || String(m.endDate) < String(masthead.endDate)) { masthead = m; mastheadArtist = b.artistName; }
  }
  if (!masthead && ok.length) { masthead = ok[0].brief.masthead; mastheadArtist = ok[0].artistName; }
  const weekEndDates = new Set(ok.map((b) => b.brief.masthead && b.brief.masthead.endDate).filter(Boolean));
  const weeksDiffer = weekEndDates.size > 1;
  const otherWeeks = weeksDiffer
    ? ok.filter((b) => b.artistName !== mastheadArtist && b.brief.masthead && b.brief.masthead.endDate)
      .map((b) => b.artistName + '’s week ends ' + (b.brief.masthead.endLabel || b.brief.masthead.endDate).replace(/^Week ending /, ''))
    : [];

  // ── coverage: missing[] lines from every artist, deduped, capped at 4 ────
  const seenMissing = new Set();
  const missing = [];
  for (const b of ok) {
    for (const line of (b.brief.missing || [])) {
      const key = b.artistId + ':' + line.key;
      if (seenMissing.has(key)) continue;
      seenMissing.add(key);
      // item 3 (figure-first): an ageChip needs a day count, not the date
      // string the read model gives a missing line — `daysApart` against the
      // brief's own clock (`out.now`, weekly-brief-read-model.js), never a
      // renderer-side clock read.
      const ageDays = line.date && b.brief.now ? daysApart(line.date, b.brief.now) : null;
      missing.push({ ...line, artistId: b.artistId, artistName: b.artistName, ageDays, label: missingLabel(line) });
    }
  }
  missing.sort((a, c) => String(a.key).localeCompare(String(c.key)));
  // 2026-09-27 optimize-16 today — item 3: chips are exceptions only (grade
  // !== 'current', unchanged below), but combining both artists' exception
  // lists with no cap produced a wall of chips. `whatChanged` was ~6 fine on
  // one artist's board; Today shows two. The mock caps the band at ~6 total,
  // grouped per artist (flatMap over `ok` already walks artist-by-artist, so
  // a slice keeps each artist's own chips contiguous) — the rest stay behind
  // the existing "Show all sources ›" door rather than being dropped.
  const allExceptionChips = ok.flatMap((b) => (b.brief.coverage.chips || []).filter((c) => c.grade !== 'current')
    .map((c) => ({ ...c, artistId: b.artistId, artistName: b.artistName })));
  const COVERAGE_CHIP_CAP = 6;
  const coverage = {
    summary: ok.length
      ? { text: ok.map((b) => b.artistName + ': ' + (b.brief.coverage.summary.text || '')).join(' · ') }
      : { text: 'Coverage could not be read.' },
    chips: allExceptionChips.slice(0, COVERAGE_CHIP_CAP),
    chipsOverflow: Math.max(0, allExceptionChips.length - COVERAGE_CHIP_CAP),
  };
  // 2026-09-27 optimize-16 figure-first: per-artist coverage row (artistAvatar
  // + grouped sourceDots). `all` (weekly-brief-read-model.js _coverage) is
  // every chip including 'current' — the exceptions-only `chips` above stay
  // as the page-level cap; this is the SAME data, just not pre-filtered, so
  // the per-artist row can draw a full "how healthy is this artist" picture.
  const coverageByArtist = ok.map((b) => ({
    artistId: b.artistId,
    artistName: b.artistName,
    chips: (b.brief.coverage.all || []),
    summary: (b.brief.coverage.summary && b.brief.coverage.summary.text) || null,
  }));

  // ── what changed: every artist's cards, re-ranked by `distance` ──────────
  const allCards = ok.flatMap((b) => (b.brief.cards || []).map((c) => ({ ...c, artistId: b.artistId, artistName: b.artistName })));
  allCards.sort((a, c) => (Number(c.distance) || 0) - (Number(a.distance) || 0));
  const alsoRows = ok.flatMap((b) => (b.brief.alsoUnusual || []).map((c) => ({ ...c, artistId: b.artistId, artistName: b.artistName })));
  const moreUnusualCount = ok.reduce((n, b) => n + (Number(b.brief.moreUnusual) || 0), 0);
  const whatChanged = {
    top: allCards.length ? allCards[0] : null,
    more: allCards.slice(1, 4),
    also: alsoRows.slice(0, 4),
    moreCount: moreUnusualCount,
  };

  // ── needs you: concatenated, each row keeping its owning artist's name ───
  const withArtist = (rows, b) => (rows || []).map((r) => ({ ...r, artistId: b.artistId, artistName: b.artistName }));
  // 2026-10-01 RT-FIX rev1 (RTC-1): one gesture shared by both artists (Apple
  // age & gender, Daily Playlists …) sits in each artist's captureNext, so the
  // plain concatenation listed it twice while the total below counts it once
  // — "3 rows + 2 more" over a header of 5 that really meant 2 + 3. Rows
  // collapse by queue key (capture-queue.js _pushSub keys by gesture); the
  // first artist's row is kept and `artists` lists every artist it covers.
  const captureNext = [];
  const captureByKey = new Map();
  for (const r of ok.flatMap((b) => withArtist(b.brief.needsYou && b.brief.needsYou.captureNext, b))) {
    const who = { artistId: r.artistId, artistName: r.artistName };
    const seen = r.key != null ? captureByKey.get(String(r.key)) : null;
    if (seen) {
      if (!seen.artists.some((a) => a.artistId === who.artistId)) seen.artists.push(who);
      continue;
    }
    const row = { ...r, artists: [who] };
    if (r.key != null) captureByKey.set(String(r.key), row);
    captureNext.push(row);
  }
  // RT-FIX rev2 (RTC2-5): a row merges above only when the gesture sits in
  // BOTH artists' captureNext — one artist's copy can be held back (raised in
  // What's missing, or cut by the per-artist cap) while the one capture still
  // covers them both. Every brief's full captureAll says which artists a key
  // covers, so `artists` is that union, in brief order.
  for (const b of ok) {
    const all = b.brief.needsYou && b.brief.needsYou.captureAll;
    if (!Array.isArray(all)) continue;
    for (const it of all) {
      const row = it && it.key != null ? captureByKey.get(String(it.key)) : null;
      if (row && !row.artists.some((a) => a.artistId === b.artistId)) row.artists.push({ artistId: b.artistId, artistName: b.artistName });
    }
  }
  // 2026-09-27 optimize-16 today: pitchesWaiting is NOT a rows array — the
  // read model hands back one OBJECT per artist ({ total, bands, basis,
  // passport }, weekly-brief-read-model.js _needsYou), because "pitches
  // waiting" is a per-artist count, not a per-pitch list. Treating it as rows
  // via withArtist threw (`(rows || []).map is not a function`) and the
  // exception silently killed the whole brief compose — nothing above this
  // line ever rendered. One row per artist that actually has pending
  // pitches, so the view's existing row-list rendering needs no change.
  const pitchesWaiting = ok
    .filter((b) => b.brief.needsYou && Number(b.brief.needsYou.pitchesWaiting && b.brief.needsYou.pitchesWaiting.total) > 0)
    .map((b) => {
      const pw = b.brief.needsYou.pitchesWaiting;
      return {
        key: 'pitches',
        label: pw.total + (pw.total === 1 ? ' pitch waiting' : ' pitches waiting'),
        total: pw.total,
        bands: pw.bands,
        basis: pw.basis,
        artistId: b.artistId,
        artistName: b.artistName,
      };
    });
  const goalsOffPace = ok.flatMap((b) => withArtist(b.brief.needsYou && b.brief.needsYou.goalsOffPace, b));
  const openTasks = ok.flatMap((b) => withArtist(b.brief.needsYou && b.brief.needsYou.openTasks, b));
  // 2026-10-01 RT-FIX today-1 (docs/RETRACE-1.6.md): each artist's
  // captureTotal counts THAT artist's queue, so a shared gesture (Apple age &
  // gender, Groover, Daily Playlists … one capture covering both artists) was
  // counted once per artist — 6 + 4 = 10 over a workspace queue of 6.
  // 1.9 Plan B, Task 21 (F7, D6): the count is the shell's one rule,
  // layout/bell-model.js capturesLeft, over the whole workspace (ruling R96).
  // Every artist's captureAll is that artist's slice of the capture queue, so
  // the briefs are adapted into one queue-shaped list (each entry names its
  // artist) and counted there: a gesture in two artists' lists counts once.
  // A brief without captureAll (older read model) adds its own total as that
  // many unkeyed entries, each counted once (RTC-4 fallback).
  // Open (ruling R126): weekly-brief-read-model.js (electron/**, outside this
  // plan) builds captureAll without `skipped`, so a source skipped on purpose
  // is still counted here while the sidebar and Connections leave it out. It
  // closes when that read model carries `skipped` (Plan C Task 11);
  // tests/r19-b-work-count.test.js holds the case as a todo.
  // No brief read at all: the count is unreadable (null), never 0 — the lead
  // leaves the clause out and the masthead draws no captures tile.
  // 1.9 Plan D Task 5: the merged queue itself rides on the VM, so the
  // capture tile counts it for the artist the shell has chosen (workArtistId),
  // the same rule the sidebar and the freshness pill use. null: unreadable.
  const captureQueue = ok.length ? briefCaptureQueue(ok) : null;
  const captureTotal = captureQueue ? capturesLeft(captureQueue, { artistId: null }).total : null;
  const results_ = ok.flatMap((b) => {
    const r = b.brief.needsYou && b.brief.needsYou.results;
    return r && r.unseenCount ? [{ ...r, artistId: b.artistId, artistName: b.artistName }] : [];
  });
  const needsYou = {
    captureNext,
    captureTotal,
    captureQueue,
    pitchesWaiting,
    goalsOffPace,
    openTasks,
    results: results_,
    syncHeld,
    hiddenPosts,
    emptyFooter: !captureNext.length && !pitchesWaiting.length && !goalsOffPace.length && !openTasks.length && !results_.length
      ? 'No goals or open tasks' : null,
  };

  // 2026-09-27 optimize-16 today — item 1: the masthead's lead line used to
  // be copied verbatim from ONE artist's brief (`nUnusual = cards.length` for
  // that artist alone, weekly-brief-read-model.js `_masthead`), while the
  // page under it shows every artist's unusual moves combined (up to 4 cards
  // + "Also unusual" + "+N more"). "1 unusual move" over 4 cards was that
  // mismatch. Recompute the count from the SAME totals the page renders:
  // `whatChanged.total` per artist (weekly-brief-read-model.js line ~921) is
  // the full, uncapped candidate count — every one of them ends up as a card,
  // an also-row, or a counted "+N more", so summing it across artists is
  // exactly "what is shown".
  const _plural = (n, s, p) => n + ' ' + (n === 1 ? s : p);
  const totalUnusual = ok.reduce((n, b) => n + (Number(b.brief.whatChanged && b.brief.whatChanged.total) || 0), 0);
  const totalMissing = missing.length;
  const leadParts = [
    totalUnusual ? _plural(totalUnusual, 'unusual move', 'unusual moves') : 'No unusual moves',
    totalMissing ? _plural(totalMissing, 'thing missing', 'things missing') : null,
    captureTotal ? _plural(captureTotal, 'capture to do', 'captures to do') : null,
  ].filter(Boolean).join(' · ');
  const readerLead = [
    totalUnusual ? _plural(totalUnusual, 'unusual move', 'unusual moves') : 'No unusual moves',
    totalMissing ? _plural(totalMissing, 'thing missing', 'things missing') : null,
    captureTotal ? 'waiting on ' + _plural(captureTotal, 'team capture', 'team captures') : null,
  ].filter(Boolean).join(' · ');
  const combinedMasthead = masthead ? {
    ...masthead,
    // As the read model does (_masthead): a reader's sentence is the reader one.
    leadText: opts.role === 'reader' ? readerLead : leadParts,
    // RTC-5: readerText was spread from ONE artist's lead; rebuilt from the
    // same combined totals so the lead object never says two things.
    lead: masthead.lead ? { ...masthead.lead, unusual: totalUnusual, missing: totalMissing, captures: captureTotal, text: leadParts, readerText: readerLead } : masthead.lead,
    // item 2: when artists' weeks don't share an end date, say so instead of
    // silently presenting one artist's week as if both were read through it.
    weeksDiffer,
    otherWeeksNote: otherWeeks.length ? otherWeeks.join(' · ') : null,
  } : masthead;

  return {
    ok: ok.length > 0,
    state: 'ready',
    roster: rosterVM,
    // No brief read at all (Task 21 fix round 2): the masthead says the
    // captures could not be read, never the "No captures yet" of a read week.
    // Round 3: some briefs unread and the readable ones give no week line —
    // the fallback would say "No captures yet", which nothing here showed.
    masthead: !ok.length || (errors.length && !(combinedMasthead && combinedMasthead.line)) ? { firstRun: UNREAD_NOTE } : combinedMasthead,
    mastheadArtist: ok.length > 1 ? null : mastheadArtist,
    coverage,
    coverageByArtist,
    coverageSkipped: coverageSkippedFrom(captureQueue),
    missing: missing.slice(0, 4),
    whatChanged,
    needsYou,
    briefs,
    errors,
  };
}
