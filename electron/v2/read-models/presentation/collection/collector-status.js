'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — snapshot dates, source and sampled counts for collector health (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

// presentation/collection/collector-status.js — ONE freshness truth per artist
// and per collector (DESIGN-1.6 §1.7 "Source grade", §5.8; DATA-BLUEPRINT §6.1,
// §6.2; unit 0.13, optimize-16 w1a, 2026-09-25).
//
// WHAT IT ANSWERS, per connection ("collector"): when was this last collected,
// which record answered that, how did the newest run go, is anything the
// screens need missing, and one grade in one vocabulary. EVERY surface reads
// this grade (DATA-BLUEPRINT §6.1): the Sources plate, the map's Now column,
// the count capsule and the capture queue. The age part of it is ONE rule,
// `overdue` (isOverdue below): older than one expected interval.
//
//   Current     collected WITHIN its interval (freshness 'fresh', never
//               overdue), newest run full (or at the account's own ceiling),
//               no REQUIRED kind stale.
//   Incomplete  collected, but overdue (older than one interval, not yet three:
//               "Incomplete · overdue: last collected Sep 21 (12 days ago; you
//               aim for weekly)"), or a required kind is stale, or the newest
//               run read below the account's own established ceiling (the
//               highest short read it reaches: establishedCeiling), or it
//               reached the profile and read no posts.
//   Missing     nothing collected within three intervals, the newest run failed,
//               or nothing was ever collected.
//   Stopped     an automatic collector nobody has run for 30+ days while the
//               artist's other collectors kept running (collection has ended;
//               neutral, never red).
// (2026-09-25 optimize-16 w1ai-a: an 'aging' collector — one to three
// intervals old — used to grade "Current" while the queue listed it as
// overdue. It is now Incomplete · overdue, and the queue reads the same
// `overdue` field, so the two can never disagree.)
//
// "Current" is never produced beside a stale REQUIRED kind (§1.7). Apple age &
// gender are REQUIRED once older than 14 days (owner gate G-APPLE, adopted);
// pass { appleDemographicsRequired: false } to fall back to "recommended", which
// yields "Current · missing: age & gender since Aug 4".
//
// RUN DETAIL (DATA-BLUEPRINT §6.7). gradeRun also carries the run's type,
// its commentsFailed count, its duration with "close to the 5-minute limit"
// when within 15% of the scrape limit, and, for a browser run whose read
// recorded them, the step strip (scrape_meta.steps: open the browser, load the
// profile, collect the posts, …).
//
// HEALTH EVENTS AS STANDING FACTS (DATA-BLUEPRINT §6.8, healthFacts below). A
// stream of events that every run raises and the next successful run clears
// (YouTube Music's "identity captured without provenance") is ONE standing
// fact on its connection's card, not a stream of alarms: "Channel identity
// unverified since Aug 22: …". Drift canaries become day marks with a plain
// line ("output looked broken: 0 posts against 269 reported"). The attention
// count leaves out events that cleared automatically and the self-clearing
// stream a standing fact already states.
//
// ONE FRESHNESS RULE. "Last collected" is presentation/freshness.js
// `newestWrite` over, in this order (a tie keeps the first):
//   heartbeat   connection_freshness, folded across peers, named by device;
//   run         the newest successful scrape_runs row (fixes YouTube Music,
//               SoundCloud and Twitch, whose heartbeat stopped at Aug 18 while
//               their runs kept succeeding through Sep 21 / Sep 24);
//   snapshot    the newest daily_snapshots capture instant;
//   capture     the newest stream_imports hand capture (source_origin passive);
//   import      the newest CSV / workbook import (stream_imports, no origin);
//   api_point   the newest release_metric_points reading.
// Ages are graded with freshness.js `regradeAgainstCadence` (aging after one
// expected interval, stale after three), and stale kinds with `staleKinds`.
// Nothing here forks those rules.
//
// MISFILED PITCHING (§1.7 "Groover is not attributed to Delia (flag it)").
// A pitching service whose every pitch filed under an artist names ANOTHER
// artist's release is not that artist's collector: it is left out of the
// artist's connections, grades and counts, and the artist carries a
// `pitch_misfiled` flag instead (misfiledPitchFlags). On the clone, all 3
// Groover pitches under Delia Marsh are for "Middle of Nowhere", Elias Thorne's.
//
// Days are Central (America/Chicago), copy-level only (G-D13): an instant is
// filed on its Central calendar day, a bare YYYY-MM-DD is used as stored.
//
// Honesty laws: an absent date is null, never epoch or 0; `now` is either the
// caller's (the IPC layer passes the wall clock) or the dataset clock (the
// newest collection instant in the DB), and `nowBasis` says which; no cause is
// guessed (a run with no recorded cause says so); counts are never summed
// across platforms.
//
// Read-only. Every statement is a SELECT; nothing here writes, schedules or
// requests. No IPC (unit 1.9 wires `collection:status`).

const { newestWrite, freshAgeDays, freshIsoDate, kindFreshness, staleKinds, regradeAgainstCadence } =
  require('../freshness.js');
const { IMPORT_PROVENANCE } = require('../../../import/history/preview');

// ── capture contract (read-only) ────────────────────────────────────────────
// The hand-capture services are exactly the platforms the existing capture
// contract registers. Required read-only; never edited.
let CONTRACT = null;
try { CONTRACT = require('../../../../capture/contract.js'); } catch (_) { CONTRACT = null; }
const HAND_SERVICES = Object.freeze(CONTRACT && Array.isArray(CONTRACT.PLATFORM_KEYS)
  ? CONTRACT.PLATFORM_KEYS.slice()
  : ['spotify', 'apple', 'amazon', 'pandora', 'groover', 'submithub', 'dailyplaylists']);
function isPitchingService(key) {
  const p = CONTRACT && CONTRACT.PLATFORMS ? CONTRACT.PLATFORMS[key] : null;
  if (p && p.kind) return p.kind === 'pitching';
  return key === 'groover' || key === 'submithub' || key === 'dailyplaylists';
}

// ── constants ───────────────────────────────────────────────────────────────

const DAY_MS = 86400000;
const CT = 'America/Chicago';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const THIN = '\u2009';
const EN_DASH = '\u2013';

/**
 * Expected interval (days) for a hand capture when the service's own capture
 * history is too short to say (fewer than three capture days): weekly, the
 * rhythm the For-Artists dashboards and pitching check-ins are run at. The
 * connection says which basis it used (`expectedBasis`).
 */
const HAND_EXPECTED_DAYS = 7;
/** A hand capture's own cadence is read from this many of its newest capture days. */
const HAND_CADENCE_SAMPLE = 6;
/** Stale after this many missed intervals (freshness-board-read-model's STALE_AFTER_INTERVALS). */
const STALE_AFTER_INTERVALS = 3;
/** An automatic collector with no attempt for this long, while others ran, has stopped. */
const STOPPED_AFTER_DAYS = 30;
/** G-APPLE: Apple age & gender become required once older than this. */
const APPLE_DEMOGRAPHICS_REQUIRED_AFTER_DAYS = 14;
/**
 * 1.9 C Task 10: slow capture parts (checklist-spec `everyDays`) are required
 * once their last good capture is this many days old, and the kinds they bring
 * become a required kind then (Spotify countries and cities, the Pandora map).
 */
const SLOW_PART_EVERY_DAYS = require('../../../../internal-tier/observer/part-feeds').EVERY_DAYS;
// The kinds each slow part brings, per service (roles from SERVICE_KINDS).
const SLOW_KINDS = Object.freeze({
  spotify: Object.freeze(['country', 'city']),
  pandora: Object.freeze(['country']),
});
/** The window over which an account's own sample ceiling is established. */
const CEILING_WINDOW_DAYS = 56;
/** Short reads on at least this many distinct days establish a ceiling. */
const CEILING_MIN_DAYS = 3;
/** How far back run / warning facts are read. */
const FACTS_WINDOW_DAYS = 200;
/**
 * The per-platform scrape limit (a read-only mirror of SCRAPE_TIMEOUT_MS in
 * src/scrapers/custom-scraper-helpers.js, 5 minutes; this unit never loads
 * collection code). A read within NEAR_LIMIT_FRACTION of it is "close to the
 * 5-minute limit" (DATA-BLUEPRINT §6.7, gap1:run_duration).
 */
const SCRAPE_LIMIT_MS = 5 * 60 * 1000;
const NEAR_LIMIT_FRACTION = 0.15;
/** A timed-out read is recorded a few ms past the limit; still "at" it. */
const LIMIT_SLOP_MS = 5000;
/** An auto-cleared acknowledgement lands this close to a later success's finish. */
const AUTO_CLEAR_TOLERANCE_MS = 60 * 1000;

// The browser reader's steps (raw_scrape_results scrape_meta.steps), in plain
// words for the run detail's step strip (DATA-BLUEPRINT §6.7,
// gap1:scrape_step_timeline). An unlisted step keeps its own name, spaced.
const STEP_LABEL = Object.freeze({
  launch_context: 'Open the browser',
  verify_session: 'Check the sign-in',
  load_profile: 'Load the profile',
  extract_profile_stats: 'Read the profile figures',
  collect_posts: 'Collect the posts',
  resolve_post_urls: 'Find each post\'s link',
  enrich_posts: 'Read each post',
  overlay_video_views: 'Read video views',
  finalize_posts: 'Save',
});

const SERVICE_LABEL = Object.freeze({
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  youtubemusic: 'YouTube Music',
  soundcloud: 'SoundCloud',
  twitch: 'Twitch',
  spotify: 'Spotify',
  apple: 'Apple Music',
  amazon: 'Amazon Music',
  pandora: 'Pandora',
  groover: 'Groover',
  submithub: 'SubmitHub',
  dailyplaylists: 'Daily Playlists',
});

// How each automatic collector reads its data, when a run does not say so
// itself (DATA-BLUEPRINT §2 B). A run's own stamp (scraper_family, a
// `*_api` followers_source_detail) wins over this map.
const AUTO_METHOD_DEFAULT = Object.freeze({
  instagram: 'browser',
  facebook: 'browser',
  tiktok: 'browser',
  youtube: 'api',
  twitch: 'api',
  youtubemusic: 'public',
  soundcloud: 'public',
  spotify: 'api',
});

// What an automatic collector's sample is made of. Spotify track counts are
// never called posts (§5.8).
const SAMPLE_NOUN = Object.freeze({
  instagram: 'posts',
  facebook: 'posts',
  tiktok: 'videos',
  youtube: 'videos',
  youtubemusic: 'songs',
  soundcloud: 'tracks',
  twitch: 'clips',
  spotify: 'tracks',
});

/** Platforms whose collector reads a post feed (the "no new posts" mark applies). */
const POST_FEED_BASES = Object.freeze(new Set(['instagram', 'facebook', 'tiktok', 'youtube']));

// Plain causes for recorded error codes. A code not listed here, E_UNKNOWN, or
// a missing code says "no cause recorded"; the raw message stays available for
// the About card but is never paraphrased into a cause.
const CAUSE_PLAIN = Object.freeze({
  INSTAGRAM_AUTH_REQUIRED: { plain: 'sign-in needed', fix: 'sign_in' },
  FACEBOOK_AUTH_REQUIRED: { plain: 'sign-in needed', fix: 'sign_in' },
  E_SESSION_MISSING: { plain: 'sign-in needed', fix: 'sign_in' },
  E_SCRAPE_TIMEOUT: { plain: 'the page did not load in time', fix: 'retry' },
  E_FACEBOOK_NAV_TIMEOUT: { plain: 'the page did not load in time', fix: 'retry' },
  E_CONNECTOR_NETWORK: { plain: 'no internet connection', fix: 'retry' },
  E_BROWSER_LAUNCH_FAILED: { plain: 'the collector browser did not start', fix: 'retry' },
  SPOTIFY_NOT_CONFIGURED: { plain: 'Spotify app keys are missing', fix: 'settings' },
  TWITCH_NOT_CONFIGURED: { plain: 'the Twitch app key is missing', fix: 'settings' },
  E_PRIVATE_OR_NOT_FOUND: { plain: 'the account looked private or missing', fix: 'check' },
  FACEBOOK_NO_DATA: { plain: 'the page loaded but returned nothing', fix: 'retry' },
  TIKTOK_API_ERROR: { plain: "TikTok's API returned an error", fix: 'retry' },
  CANCELLED: { plain: 'interrupted', fix: null },
});
const NO_CAUSE = 'no cause recorded';

// Kind words for grade lines and queue sub-rows.
const KIND_WORDS = Object.freeze({
  age: 'age',
  gender: 'gender',
  country: 'countries',
  city: 'cities',
  'song-geo': 'song geography',
  'track-sources': 'per-song sources',
  audienceChange: 'listener movement',
  segments: 'listener segments',
});

// ── dates (Central calendar, copy-level) ────────────────────────────────────

const _ctFmt = new Intl.DateTimeFormat('en-CA', { timeZone: CT, year: 'numeric', month: '2-digit', day: '2-digit' });
const _ctHm = new Intl.DateTimeFormat('en-GB', { timeZone: CT, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * ctDay(value) → 'YYYY-MM-DD' | null. A bare day is kept as stored; an
 * instant is filed on its Central calendar day, except an exact UTC midnight
 * (how several stores encode a bare day), which is read as that day.
 */
function ctDay(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return freshIsoDate(s);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  if (/T00:00(:00(\.0+)?)?Z$/.test(s)) return freshIsoDate(s.slice(0, 10));
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  return _ctFmt.format(new Date(ms));
}

/** Central clock time "HH:MM" for an instant, or null. */
function ctClock(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return _ctHm.format(new Date(ms));
}

function _dayMs(day) { return Date.parse(day + 'T00:00:00Z'); }

function addDays(day, n) {
  const d = freshIsoDate(day);
  if (d === null || !Number.isFinite(n)) return null;
  return new Date(_dayMs(d) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from a to b (b − a), or null. */
function dayDiff(a, b) { return freshAgeDays(a, b); }

/** Monday that starts the week holding `day`. */
function weekStart(day) {
  const d = freshIsoDate(day);
  if (d === null) return null;
  const dow = new Date(_dayMs(d)).getUTCDay(); // 0 Sun … 6 Sat
  return addDays(d, -((dow + 6) % 7));
}

/** "Aug 4", or "Aug 4, 2025" when the year differs from the reference day's. */
function fmtDay(day, refDay = null) {
  const d = freshIsoDate(day);
  if (d === null) return null;
  const y = d.slice(0, 4);
  const m = MONTHS[Number(d.slice(5, 7)) - 1];
  const dd = String(Number(d.slice(8, 10)));
  const ref = freshIsoDate(refDay);
  return (ref && ref.slice(0, 4) !== y) ? `${m} ${dd}, ${y}` : `${m} ${dd}`;
}

/** "Mon Oct 19". */
function fmtWeekdayDay(day, refDay = null) {
  const d = freshIsoDate(day);
  if (d === null) return null;
  return `${WEEKDAYS[new Date(_dayMs(d)).getUTCDay()]} ${fmtDay(d, refDay)}`;
}

/** A covered period: "Sep 10–14", "Jul 20 – Aug 13" (thin-spaced en dash across months). */
function fmtWindow(from, to, refDay = null) {
  const a = freshIsoDate(from);
  const b = freshIsoDate(to);
  if (a === null || b === null) return null;
  if (a === b) return fmtDay(a, refDay);
  if (a.slice(0, 7) === b.slice(0, 7)) return `${fmtDay(a, refDay)}${EN_DASH}${Number(b.slice(8, 10))}`;
  return `${fmtDay(a, refDay)}${THIN}${EN_DASH}${THIN}${fmtDay(b, refDay)}`;
}

/** "Sep 21, 22, 23, 24" / "Aug 25, Aug 31, Sep 8": the month repeats unless the days run on. */
function fmtDayList(days, refDay = null) {
  const list = (Array.isArray(days) ? days : []).map(freshIsoDate).filter(Boolean);
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const prev = i > 0 ? list[i - 1] : null;
    if (prev && prev.slice(0, 7) === list[i].slice(0, 7) && dayDiff(prev, list[i]) === 1) {
      out.push(String(Number(list[i].slice(8, 10))));
    } else {
      out.push(fmtDay(list[i], refDay));
    }
  }
  return out.join(', ');
}

/** "every day" / "about weekly" / "about every 10 days". */
function cadenceWords(days) {
  if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) return null;
  if (days <= 1) return 'daily';
  if (days >= 6 && days <= 8) return 'weekly';
  return `every ${Math.round(days)} days`;
}

function ageWords(ageDays) {
  if (typeof ageDays !== 'number' || !Number.isFinite(ageDays)) return null;
  if (ageDays <= 0) return 'today';
  if (ageDays === 1) return 'yesterday';
  return `${ageDays} days ago`;
}

/** "age & gender" for kinds that share a date; "countries and cities" otherwise joined with "and". */
function kindList(kinds) {
  const words = (Array.isArray(kinds) ? kinds : []).map((k) => KIND_WORDS[k] || k);
  if (words.length <= 1) return words.join('');
  if (words.length === 2) return `${words[0]} & ${words[1]}`;
  return `${words.slice(0, -1).join(', ')} & ${words[words.length - 1]}`;
}

// ── small helpers ───────────────────────────────────────────────────────────

function _num(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function _json(s, fallback) {
  if (typeof s !== 'string' || !s) return fallback;
  try { const v = JSON.parse(s); return v === null || v === undefined ? fallback : v; } catch (_) { return fallback; }
}

function baseOf(platformKey) {
  const k = String(platformKey || '').toLowerCase().replace(/_\d+$/, '');
  if (k === 'applemusic') return 'apple';
  return k;
}

function serviceLabel(key) {
  return SERVICE_LABEL[baseOf(key)] || SERVICE_LABEL[key] || String(key || '');
}

function _all(db, sql, ...params) {
  try { return db.prepare(sql).all(...params); } catch (_) { return []; }
}
function _get(db, sql, ...params) {
  try { return db.prepare(sql).get(...params) || null; } catch (_) { return null; }
}

function _dbOrDefault(db) {
  if (db) return db;
  try { return require('../../../db/helpers/db-safe').tryDb(); } catch (_) { return null; }
}

/** Plain cause for a run: { code, plain, fix, message }. Never guessed. */
function causeOf(run) {
  if (!run) return null;
  const code = typeof run.error_code === 'string' && run.error_code ? run.error_code : null;
  const known = code ? CAUSE_PLAIN[code] : null;
  return {
    code,
    plain: known ? known.plain : NO_CAUSE,
    fix: known ? known.fix : null,
    recorded: !!known,
    message: typeof run.error_message === 'string' && run.error_message ? run.error_message : null,
  };
}

// ── facts (one read of every table this unit uses) ──────────────────────────

/**
 * resolveNow(db, now) → { now: 'YYYY-MM-DD', basis: 'caller'|'dataset', at }
 * The caller's `now` wins; otherwise the dataset clock: the newest collection
 * instant recorded anywhere (a run finish or a hand capture). null when the DB
 * holds neither.
 */
function resolveNow(db, now) {
  const given = ctDay(typeof now === 'string' ? now : (now instanceof Date ? now.toISOString() : null));
  if (given) return { now: given, basis: 'caller', at: typeof now === 'string' ? now : now.toISOString() };
  const r = _get(db, `SELECT MAX(at) AS at FROM (
      SELECT MAX(finished_at) AS at FROM scrape_runs
      UNION ALL SELECT MAX(created_at) FROM stream_imports)`);
  let at = r && typeof r.at === 'string' ? r.at : null;
  // A reader Mac collects nothing: its run clock is the writer's, carried in
  // each artist edition (edition_collection_facts, 065). Separate, guarded
  // query so a database without the table answers exactly as before.
  const e = _get(db, 'SELECT MAX(last_run_at) AS at FROM edition_collection_facts');
  if (e && typeof e.at === 'string' && (!at || e.at > at)) at = e.at;
  return { now: ctDay(at), basis: at ? 'dataset' : null, at };
}

/** Live artists (archived shells hold no data and are never listed). */
function liveArtists(db, accountId = null) {
  const rows = _all(db, 'SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY name');
  return rows.filter((r) => !accountId || r.id === accountId).map((r) => ({ accountId: r.id, name: r.name }));
}

// ── facts memo (perf U1) ─────────────────────────────────────────────────────
// The five collection read models, the weekly brief, Status and the menu bar
// all read the same facts; one click used to re-read them 3-6 times (each read
// re-parses every stored capture's raw_json). They are now kept per connection
// (a restored or swapped database is a new connection, so it never sees another
// file's facts) and per (artist, Central day). There is NO TTL: the fingerprint
// below changes on ANY write — this connection's own writes (total_changes(),
// which counts every INSERT/UPDATE/DELETE, triggers included), another
// connection's or process's commits (data_version), schema changes
// (schema_version) — plus the newest rowid of the collection tables as a
// belt-and-braces check. A changed fingerprint drops every entry at once, so a
// read never returns facts older than the database it is reading. Callers
// treat facts as read-only (tests/perf-u1-collection-facts.test.js deep-freezes
// them to prove it).
const _factsMemo = new WeakMap(); // db → { fp, entries: Map(key → facts) }
const FACTS_MEMO_MAX = 32;
const _memoFlags = { memo: process.env.SA_FACTS_MEMO !== '0', freeze: false };
const FINGERPRINT_SQL = `SELECT
    (SELECT data_version FROM pragma_data_version) AS dv,
    total_changes() AS tc,
    (SELECT schema_version FROM pragma_schema_version) AS sv,
    (SELECT MAX(rowid) FROM raw_scrape_results) AS r1,
    (SELECT MAX(rowid) FROM scrape_runs) AS r2,
    (SELECT MAX(rowid) FROM health_events) AS r3,
    (SELECT MAX(rowid) FROM stream_imports) AS r4`;

// Inside an open transaction nothing is cached or served from the memo: a
// ROLLBACK can undo an UPDATE without moving any fingerprint value.
function _factsFingerprint(db) {
  if (db.isTransaction === true) return null;
  const r = _get(db, FINGERPRINT_SQL);
  return r ? `${r.dv}|${r.tc}|${r.sv}|${r.r1}|${r.r2}|${r.r3}|${r.r4}` : null;
}

/**
 * factsFingerprint(db) → string | null. Changes on any write to this database
 * (see above); null when it cannot be read or the memo is off (then nothing
 * may be cached). Exported so callers that cache a whole collector status
 * (status-service) invalidate exactly when the facts memo does.
 */
function factsFingerprint(db) {
  if (!_memoFlags.memo || !db || (typeof db !== 'object' && typeof db !== 'function')) return null;
  return _factsFingerprint(db);
}

function _deepFreeze(v) {
  if (!v || typeof v !== 'object' || Object.isFrozen(v)) return v;
  Object.freeze(v);
  if (v instanceof Map) { for (const x of v.values()) _deepFreeze(x); return v; }
  for (const k of Object.keys(v)) _deepFreeze(v[k]);
  return v;
}

/**
 * readCollectionFacts(db, accountId, { now }) → every row this unit reads for
 * one artist. Shared by the five collection read models so one screen load
 * reads each table once; memoized per connection until any write (above).
 */
function readCollectionFacts(db, accountId, { now } = {}) {
  if (!_memoFlags.memo || !db || (typeof db !== 'object' && typeof db !== 'function')) return _readCollectionFacts(db, accountId, { now });
  const fp = _factsFingerprint(db);
  if (fp === null) return _readCollectionFacts(db, accountId, { now });
  let slot = _factsMemo.get(db);
  if (!slot || slot.fp !== fp) { slot = { fp, entries: new Map() }; _factsMemo.set(db, slot); }
  const key = `${accountId}\u0000${now == null ? '' : now}`;
  const hit = slot.entries.get(key);
  if (hit) return hit;
  const facts = _readCollectionFacts(db, accountId, { now });
  if (_memoFlags.freeze) _deepFreeze(facts);
  if (slot.entries.size >= FACTS_MEMO_MAX) slot.entries.delete(slot.entries.keys().next().value);
  slot.entries.set(key, facts);
  return facts;
}

/** Test seam: { memo, freeze } switches; returns the previous flags. */
function _setFactsOptions(next = {}) {
  const prev = { ..._memoFlags };
  for (const k of Object.keys(_memoFlags)) if (typeof next[k] === 'boolean') _memoFlags[k] = next[k];
  return prev;
}

function _readCollectionFacts(db, accountId, { now } = {}) {
  const since = addDays(now, -FACTS_WINDOW_DAYS) || '1970-01-01';
  // PLAN-SYNC-1.7 capture-status parity: on a reader Mac (no runs of its own for
  // this artist) the LOCAL_ONLY collection facts come from the writer's edition,
  // so the collection status reads exactly as it does on the writer.
  const ed = _editionCollectionFacts(db, accountId);
  const localSelf = ed ? null : _get(db, "SELECT peer_id, device_label FROM sync_local_identity WHERE id = 'self'");
  const peers = ed ? ed.peers : _all(db, 'SELECT peer_id, device_label FROM sync_peers');
  const facts = {
    accountId,
    now,
    since,
    localPeerId: ed ? ed.localPeerId : (localSelf ? localSelf.peer_id : null),
    peers: new Map(peers.map((p) => [p.peer_id, p.device_label || null])),
    platforms: _all(db, `SELECT ap.platform_key, ap.base_platform, ap.enabled, ap.label, ap.username,
        ap.persona_id, p.name AS persona_name, p.is_primary AS persona_primary
      FROM account_platforms ap LEFT JOIN personas p ON p.id = ap.persona_id
      WHERE ap.account_id = ? ORDER BY ap.platform_key`, accountId),
    heartbeats: _all(db, `SELECT platform_key, peer_id, base_platform, last_captured_synced_at, source_origin,
        capture_outcome, row_count, last_run_id
      FROM connection_freshness WHERE account_id = ?`, accountId),
    runs: _all(db, `SELECT id, platform_key, run_type, status, started_at, finished_at, duration_ms,
        error_code, error_message, acknowledged_at, meta_json
      FROM scrape_runs WHERE account_id = ? AND run_type != 'comments' ORDER BY started_at`, accountId),
    warnings: _all(db, `SELECT r.run_id, json_extract(w.value, '$.code') AS code,
        json_extract(w.value, '$.requested_posts') AS requested,
        json_extract(w.value, '$.collected_posts') AS collected,
        json_extract(w.value, '$.total_posts_reported') AS reported
      FROM raw_scrape_results r, json_each(r.raw_json, '$.warnings') w
      WHERE r.account_id = ? AND r.captured_at >= ?`, accountId, since),
    // One read of raw_scrape_results per artist: how each run collected, and
    // (§6.7) the browser reader's own step timings and read window.
    methods: _all(db, `SELECT run_id, platform_key, captured_at,
        json_extract(raw_json, '$.scrape_meta.scraper_family') AS family,
        json_extract(raw_json, '$.followers_source_detail') AS source_detail,
        json_extract(raw_json, '$.scrape_meta.steps') AS steps,
        json_extract(raw_json, '$.scrape_meta.started_at') AS scrape_started,
        json_extract(raw_json, '$.scrape_meta.completed_at') AS scrape_completed
      FROM raw_scrape_results WHERE account_id = ? AND captured_at >= ?`, accountId, since),
    // FU-IMPORT F2 (rev 1): rows the history import wrote are a file, not a
    // collection — they never date a collector's last run, start its collection
    // era (coverage-map firstSnap) or count as a source switch.
    snapshots: _all(db, `SELECT platform_key, snapshot_date, scraped_at, followers_source, recent_posts_sampled
      FROM daily_snapshots WHERE account_id = ?${IMPORT_PROVENANCE.available(db)
    ? ` AND NOT ${IMPORT_PROVENANCE.importedSql('daily_snapshots')}` : ''} ORDER BY snapshot_date`, accountId),
    releasePoints: _all(db, `SELECT platform_key, MAX(captured_at) AS at FROM release_metric_points
      WHERE account_id = ? GROUP BY platform_key`, accountId),
    imports: _all(db, `SELECT id, service, created_at, source_origin, row_count,
        json_extract(payload_json, '$.incompleteSteps') AS steps
      FROM stream_imports WHERE account_id = ? ORDER BY created_at`, accountId),
    kindRows: [].concat(
      _all(db, `SELECT DISTINCT platform_key, dimension AS kind, captured_at AS date
        FROM audience_demographics WHERE account_id = ?`, accountId),
      _all(db, `SELECT DISTINCT platform_key, scope AS kind, captured_at AS date
        FROM audience_geo WHERE account_id = ?`, accountId),
      _all(db, `SELECT DISTINCT platform_key, 'song-geo' AS kind, captured_at AS date
        FROM release_geo WHERE account_id = ?`, accountId),
      _all(db, `SELECT DISTINCT platform_key, 'track-sources' AS kind, captured_at AS date
        FROM release_sources WHERE account_id = ?`, accountId),
    ),
    posts: _all(db, `SELECT platform_key, published_at FROM posts
      WHERE account_id = ? AND deleted_at IS NULL AND published_at >= ?`, accountId, since),
    healthEvents: _all(db, `SELECT id, occurred_at, source, error_code, platform_key, message, detail_json,
        acknowledged_at FROM health_events WHERE account_id = ? ORDER BY occurred_at`, accountId),
  };
  if (ed) {
    facts.runs = ed.runs;
    facts.warnings = ed.warnings.filter((w) => String(w.captured_at) >= since).map((w) => _nullProto(w, ['captured_at']));
    facts.methods = ed.methods.filter((m) => String(m.captured_at) >= since);
    facts.healthEvents = ed.healthEvents;
  }
  return facts;
}

// ── edition collection facts (PLAN-SYNC-1.7, 065) ────────────────────────────
// The writer's LOCAL_ONLY collection rows (scrape_runs, raw_scrape_results
// warnings/method columns, health_events, its device identity) travel inside
// each artist edition as ONE projected JSON document. scrape_runs itself stays
// LOCAL_ONLY. Only the columns readCollectionFacts reads are carried, and the
// JSON blobs are cut down to the keys this unit reads.
const EDITION_FACTS_FORMAT = 1;
const RUN_META_KEYS = ['items', 'commentsFailed'];
const HEALTH_DETAIL_KEYS = ['runId', 'current', 'baseline', 'kind', 'field', 'captured_id'];

function _nullProto(row, omit = []) {
  const o = Object.create(null);
  for (const [k, v] of Object.entries(row || {})) if (!omit.includes(k)) o[k] = v;
  return o;
}

function _projectJson(s, keys) {
  const v = _json(s, null);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return s == null ? null : '{}';
  const out = {};
  for (const k of keys) if (Object.hasOwn(v, k)) out[k] = v[k];
  return JSON.stringify(out);
}

// A raw scrape error or health message leaves this Mac only in this bounded,
// scrubbed form (fix16 edition-write-r1-2): no ANSI colour codes, no Playwright
// call log (first line only), no home or temp paths, no browser profile dir.
const EDITION_MESSAGE_MAX = 200;
// Key names whose value is a credential. Long stems match anywhere in the key
// ('access_token', 'x-api-key'); short stems only as a whole key segment, so
// 'Author', 'Outside', 'design' and 'Upload signal' stay readable (fix16
// mop-up C4). A bare 'session' is a status word ('Login session: expired');
// only session ids and keys are secrets.
const SECRET_KEY_LONG = /token|secret|passw|passwd|pwd|api[_-]?key|apikey|csrf|xsrf|credential|private[_-]?key|access[_-]?key|signature|session[_-]?(?:id|key)|cookie/i;
const SECRET_KEY_SHORT = /(?:^|[_.-])(?:sid|sig|auth|pw|pass|jwt|bearer)(?:$|[_.-])/i;
function _isSecretKey(k) { return SECRET_KEY_LONG.test(k) || SECRET_KEY_SHORT.test(k); }
// A value written after a key without '=' or ':' ('x-api-key SECRET4',
// 'password is SECRET9') is redacted only when it looks like a credential
// (6+ characters with a digit), so 'Spotify needs a token refresh' survives.
function _looksSecret(v) { return v.length >= 6 && /\d/.test(v); }
// Credential shapes that need no key in front of them.
const KNOWN_TOKEN_SHAPES = [
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, // GitHub
  /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]+/g, // JWT
  /\bsk-[A-Za-z0-9_-]{12,}/g, // API secret keys
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\b(?:EAA|IGQ)[A-Za-z0-9_-]{20,}/g, // Meta Graph access tokens
];
function _editionMessage(s) {
  if (typeof s !== 'string' || !s) return s == null ? null : s;
  let t = s.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1B/g, '');
  t = (t.split(/\r?\n/).find((line) => line.trim()) || '').trim();
  t = t.replace(/--user-data-dir=(?:"[^"]*"|'[^']*'|\S+)/g, '--user-data-dir=<dir>')
    .replace(/(?:\/private)?\/var\/folders\/[^\s"')]*/g, '<tmp>')
    .replace(/\/Users\/[^/\s"')]+/gi, '~')
    // fix16 mop-up (edition-write-r1-2): other home/volume/temp roots and
    // anything credential-shaped. A URL keeps its origin and path but never
    // its query or fragment; a bearer value, an auth-ish key/value pair (plain,
    // JSON-quoted or URL-encoded) and a cookie header value become <redacted>.
    .replace(/\/home\/[^/\s"')]+/g, '~')
    .replace(/(?:^|(?<=[\s"'(=:]))\/root(?=\/|\b)/g, '~')
    .replace(/(?:\/private)?\/tmp\/[^\s"')]*/g, '<tmp>')
    .replace(/\/Volumes\/[^\s"')]*/g, '<volume>')
    .replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"')]+/gi, '~')
    .replace(/\\\\[^\\\s"']+\\[^\s"')]*/g, '<share>')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>?#]*)[?#][^\s"'<>]*/gi, '$1')
    .replace(/\b(Bearer|Basic)\s*:?\s+[^\s"',;]+/gi, '$1 <redacted>')
    .replace(/\b(cookie|set-cookie|authorization)\s*[:=]\s*[^\n]*/gi, '$1: <redacted>');
  for (const re of KNOWN_TOKEN_SHAPES) t = t.replace(re, '<redacted>');
  // key=value, key: value, "key":"value", key%3Dvalue
  t = t.replace(/([\w.-]+)(["']?\s*(?:[=:]|%3[DdAa])\s*)("[^"]*"|'[^']*'|(?:(?!%26)[^\s&;,"'])+)/g,
    (m, k, sep, v) => (_isSecretKey(k) && v !== '<redacted>' ? `${k}${sep}<redacted>` : m));
  // key 'value', key is value, key value — only when the value looks like a credential
  t = t.replace(/([\w.-]+)(\s+(?:(?:is|was)\s+)?)("[^"]*"|'[^']*'|[^\s&;,"']+)/g,
    (m, k, sep, v) => {
      if (!_isSecretKey(k) || v === '<redacted>') return m;
      const quoted = /^["']/.test(v);
      return quoted || _looksSecret(v) ? `${k}${sep}<redacted>` : m;
    });
  return t.length > EDITION_MESSAGE_MAX ? `${t.slice(0, EDITION_MESSAGE_MAX - 1)}…` : t;
}

/**
 * collectionFactsForEdition(db, accountId) → the plain-JSON collection facts
 * document the edition builder stores for one artist, or null when this Mac
 * has never collected for it. Not windowed (deterministic across builds); the
 * reader applies the same window readCollectionFacts does.
 */
function collectionFactsForEdition(db, accountId) {
  const runs = _all(db, `SELECT id, platform_key, run_type, status, started_at, finished_at, duration_ms,
      error_code, error_message, acknowledged_at, meta_json
    FROM scrape_runs WHERE account_id = ? AND run_type != 'comments' ORDER BY started_at`, accountId);
  const healthEvents = _all(db, `SELECT id, occurred_at, source, error_code, platform_key, message, detail_json,
      acknowledged_at FROM health_events WHERE account_id = ? ORDER BY occurred_at`, accountId);
  if (!runs.length && !healthEvents.length) return null;
  const localSelf = _get(db, "SELECT peer_id, device_label FROM sync_local_identity WHERE id = 'self'");
  const plain = (r) => ({ ...r });
  let lastRunAt = null;
  for (const r of runs) if (typeof r.finished_at === 'string' && (!lastRunAt || r.finished_at > lastRunAt)) lastRunAt = r.finished_at;
  return {
    format: EDITION_FACTS_FORMAT,
    localPeerId: localSelf ? localSelf.peer_id : null,
    peers: _all(db, 'SELECT peer_id, device_label FROM sync_peers ORDER BY peer_id').map(plain),
    runs: runs.map((r) => ({ ...r, error_message: _editionMessage(r.error_message), meta_json: _projectJson(r.meta_json, RUN_META_KEYS) })),
    warnings: _all(db, `SELECT r.run_id, r.captured_at, json_extract(w.value, '$.code') AS code,
        json_extract(w.value, '$.requested_posts') AS requested,
        json_extract(w.value, '$.collected_posts') AS collected,
        json_extract(w.value, '$.total_posts_reported') AS reported
      FROM raw_scrape_results r, json_each(r.raw_json, '$.warnings') w
      WHERE r.account_id = ? ORDER BY r.captured_at, r.run_id, w.key`, accountId).map(plain),
    methods: _all(db, `SELECT run_id, platform_key, captured_at,
        json_extract(raw_json, '$.scrape_meta.scraper_family') AS family,
        json_extract(raw_json, '$.followers_source_detail') AS source_detail,
        json_extract(raw_json, '$.scrape_meta.steps') AS steps,
        json_extract(raw_json, '$.scrape_meta.started_at') AS scrape_started,
        json_extract(raw_json, '$.scrape_meta.completed_at') AS scrape_completed
      FROM raw_scrape_results WHERE account_id = ? ORDER BY captured_at, run_id`, accountId).map(plain),
    healthEvents: healthEvents.map((e) => ({ ...e, message: _editionMessage(e.message), detail_json: _projectJson(e.detail_json, HEALTH_DETAIL_KEYS) })),
    lastRunAt,
  };
}

// The applied edition facts for one artist, only when THIS Mac has no runs of
// its own for it (a writer never reads a reader copy). null otherwise.
function _editionCollectionFacts(db, accountId) {
  const row = _get(db, 'SELECT facts_json FROM edition_collection_facts WHERE account_id = ?', accountId);
  if (!row || typeof row.facts_json !== 'string') return null;
  if (_get(db, 'SELECT 1 AS x FROM scrape_runs WHERE account_id = ? LIMIT 1', accountId)) return null;
  const doc = _json(row.facts_json, null);
  if (!doc || doc.format !== EDITION_FACTS_FORMAT) return null;
  const rows = (list) => (Array.isArray(list) ? list.map((r) => _nullProto(r)) : []);
  return {
    localPeerId: typeof doc.localPeerId === 'string' ? doc.localPeerId : null,
    peers: rows(doc.peers),
    runs: rows(doc.runs),
    warnings: rows(doc.warnings),
    methods: rows(doc.methods),
    healthEvents: rows(doc.healthEvents),
  };
}

// ── run grading ─────────────────────────────────────────────────────────────

function _warningsByRun(warnings) {
  const m = new Map();
  for (const w of Array.isArray(warnings) ? warnings : []) {
    if (!w || !w.run_id) continue;
    if (!m.has(w.run_id)) m.set(w.run_id, []);
    m.get(w.run_id).push(w);
  }
  return m;
}

/**
 * runMetaByRun(methodRows) → Map(run_id → { family, steps, scrapeStartedAt,
 * scrapeCompletedAt }) from readCollectionFacts' `methods` rows.
 */
function runMetaByRun(methodRows) {
  const m = new Map();
  for (const r of Array.isArray(methodRows) ? methodRows : []) {
    if (!r || !r.run_id) continue;
    m.set(r.run_id, {
      family: typeof r.family === 'string' ? r.family : null,
      steps: _json(r.steps, null),
      scrapeStartedAt: typeof r.scrape_started === 'string' ? r.scrape_started : null,
      scrapeCompletedAt: typeof r.scrape_completed === 'string' ? r.scrape_completed : null,
    });
  }
  return m;
}

/** "under a second" · "7 s" · "4 min 32 s" · "17 min". */
function durationWords(ms) {
  const n = _num(ms);
  if (n === null || n < 0) return null;
  if (n < 1000) return 'under a second';
  const s = Math.round(n / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${min} min ${rest} s` : `${min} min`;
}

/**
 * runDuration(run, meta) → { ms, runMs, readMs, basis, nearLimit, limitMs, words, line } | null
 *
 * The browser reader's own read window (scrape_meta started → completed) is
 * the time the 5-minute scrape limit applies to, so it is judged when it was
 * recorded (basis 'read'); otherwise the run's own duration_ms (basis 'run',
 * which can include time the run spent waiting its turn, so a long run is
 * stated, never called over the limit). "close to the 5-minute limit" when
 * within 15% of it (DATA-BLUEPRINT §6.7). null when neither is recorded.
 */
function runDuration(run, meta = null) {
  if (!run) return null;
  let runMs = _num(run.duration_ms);
  if (runMs === null && run.started_at && run.finished_at) {
    const d = Date.parse(run.finished_at) - Date.parse(run.started_at);
    runMs = Number.isFinite(d) && d >= 0 ? d : null;
  }
  let readMs = null;
  if (meta && meta.scrapeStartedAt && meta.scrapeCompletedAt) {
    const d = Date.parse(meta.scrapeCompletedAt) - Date.parse(meta.scrapeStartedAt);
    readMs = Number.isFinite(d) && d >= 0 ? d : null;
  }
  const ms = readMs !== null ? readMs : runMs;
  if (ms === null) return null;
  const basis = readMs !== null ? 'read' : 'run';
  const nearLimit = ms >= SCRAPE_LIMIT_MS * (1 - NEAR_LIMIT_FRACTION) && ms <= SCRAPE_LIMIT_MS + LIMIT_SLOP_MS;
  const words = durationWords(ms);
  return {
    ms,
    runMs,
    readMs,
    basis,
    nearLimit,
    limitMs: SCRAPE_LIMIT_MS,
    words,
    line: `${basis === 'read' ? 'The read took' : 'The run took'} ${words}${nearLimit ? ' · close to the 5-minute limit' : ''}`,
  };
}

/**
 * stepStrip(meta) → { steps: [{ name, label, status, ms, words }], failedStep, line } | null
 * The browser reader's recorded steps, in order (DATA-BLUEPRINT §6.7). null
 * when the run recorded none (API and public-page runs, and failed reads,
 * record no steps; nothing is invented for them).
 */
function stepStrip(meta) {
  const list = meta && Array.isArray(meta.steps) ? meta.steps : null;
  if (!list || !list.length) return null;
  const steps = list.filter((s) => s && typeof s.name === 'string' && s.name).map((s) => {
    const label = STEP_LABEL[s.name] || (s.name.charAt(0).toUpperCase() + s.name.slice(1).replace(/_/g, ' '));
    const ms = _num(s.duration_ms);
    return { name: s.name, label, status: typeof s.status === 'string' ? s.status : null, ms, words: durationWords(ms) };
  });
  if (!steps.length) return null;
  const failed = steps.find((s) => s.status && s.status !== 'success') || null;
  return {
    steps,
    failedStep: failed ? failed.name : null,
    line: steps.map((s) => (s.ms !== null && s.ms >= 1000 ? `${s.label} (${s.words})` : s.label)).join(' · '),
  };
}

/**
 * gradeRun(run, warnings, meta) → { id, at, day, runType, status, outcome,
 *   sample, cause, commentsFailed, duration, stepStrip, family }
 *
 * outcome ∈ full | partial | no_posts_read | cancelled | failed | running.
 * `sample` is { n, of, reported } when the collector said how many items it
 * read (a PARTIAL warning, a NO_POSTS warning, or meta.items), else null.
 * `meta` is this run's runMetaByRun entry (optional): it adds the read's own
 * duration and the browser step strip.
 */
function gradeRun(run, warnings = [], runMeta = null) {
  if (!run) return null;
  const meta = _json(run.meta_json, {});
  const items = _num(meta.items);
  const base = {
    id: run.id,
    platformKey: run.platform_key || null,
    at: run.finished_at || run.started_at || null,
    startedAt: run.started_at || null,
    day: ctDay(run.started_at),
    runType: run.run_type || null,
    status: run.status || null,
    durationMs: _num(run.duration_ms),
    duration: runDuration(run, runMeta),
    stepStrip: stepStrip(runMeta),
    family: runMeta && runMeta.family ? runMeta.family : null,
    commentsFailed: _num(meta.commentsFailed),
    outcome: null,
    sample: null,
    cause: null,
  };
  if (run.status === 'cancelled') return { ...base, outcome: 'cancelled', cause: causeOf({ ...run, error_code: run.error_code || 'CANCELLED' }) };
  if (run.status === 'failed') return { ...base, outcome: 'failed', cause: causeOf(run) };
  if (run.status !== 'success') return { ...base, outcome: run.status === 'running' ? 'running' : null };
  const ws = Array.isArray(warnings) ? warnings : [];
  const none = ws.find((w) => /NO_POSTS_DISCOVERED$/.test(String(w.code || '')));
  if (none) {
    return { ...base, outcome: 'no_posts_read', sample: { n: 0, of: null, reported: _num(none.reported) } };
  }
  const partial = ws.find((w) => /PARTIAL_POST_COLLECTION$/.test(String(w.code || '')));
  if (partial && _num(partial.collected) !== null && _num(partial.requested) !== null) {
    return { ...base, outcome: 'partial', sample: { n: _num(partial.collected), of: _num(partial.requested), reported: null } };
  }
  return { ...base, outcome: 'full', sample: items !== null ? { n: items, of: null, reported: null } : null };
}

/**
 * establishedCeiling(graded, { from, to }) → { n, max, of, usual, steady, full, runs, days } | null
 *
 * The account's OWN ceiling (DESIGN-1.6 §5.8: "reads up to 18 of 20", "reads
 * 19 of 20 (normal for the browser reader)"): the HIGHEST read the collector
 * reached on this account on the runs where it reported falling short of the
 * size it asked for (a PARTIAL warning with a requested size), between `from`
 * and `to`. A short read below it is partial for this account; a read at it
 * is this account's normal. So Delia Marsh's Facebook reads up to 18 of 20
 * (Sep 8–24), and TikTok's browser reader read 19 of 20 on every short run.
 *
 * Only short reads set it: a full run is never judged against a ceiling, and
 * a zero read is its own state. But when full reads OUTNUMBER short reads in
 * the window, the account's normal is a full read, and the ceiling is the
 * size asked for (`full: true`): Elias Thorne's Facebook reads all 20 almost
 * every time, so its rare 4- and 5-post reads stay partial (they never set a
 * ceiling of 5). Reads of an unusual size (a one-off 100- or 200-post deep
 * read) are left out: the ceiling is for the size the collector usually asks
 * for (`of`). It needs short reads on at least CEILING_MIN_DAYS distinct days
 * to be "established"; fewer, and there is no ceiling (null), so any short
 * read is partial.
 * (2026-09-25 optimize-16 w1a fix round: was the most common read, which
 * called a 17-of-20 week normal; the spec's example is the highest.)
 */
function establishedCeiling(graded, { from = null, to = null } = {}) {
  const inWindow = [];
  for (const g of Array.isArray(graded) ? graded : []) {
    if (!g || !g.sample || g.outcome !== 'partial') continue;
    if (g.sample.of === null || g.sample.of === undefined || g.sample.n === null || g.sample.n <= 0) continue;
    if (from && g.day && g.day < from) continue;
    if (to && g.day && g.day > to) continue;
    inWindow.push(g);
  }
  if (!inWindow.length) return null;
  // the size the collector usually asks for
  const sizes = new Map();
  for (const g of inWindow) sizes.set(g.sample.of, (sizes.get(g.sample.of) || 0) + 1);
  let of = null;
  let best = -1;
  for (const [k, c] of sizes) if (c > best || (c === best && k < of)) { of = k; best = c; }
  const reads = inWindow.filter((g) => g.sample.of === of);
  let fulls = 0;
  for (const g of Array.isArray(graded) ? graded : []) {
    if (!g || g.outcome !== 'full' || !g.sample || g.sample.n === null || g.sample.n < of) continue;
    if (from && g.day && g.day < from) continue;
    if (to && g.day && g.day > to) continue;
    fulls += 1;
  }
  if (fulls > reads.length) {
    return { n: of, max: of, of, usual: of, steady: true, full: true, runs: reads.length + fulls, days: null };
  }
  const days = new Set(reads.map((g) => g.day).filter(Boolean));
  if (days.size < CEILING_MIN_DAYS) return null;
  const counts = new Map();
  let max = null;
  for (const g of reads) {
    const n = g.sample.n;
    counts.set(n, (counts.get(n) || 0) + 1);
    if (max === null || n > max) max = n;
  }
  let usual = null;
  let top = -1;
  for (const [n, c] of counts) if (c > top || (c === top && n > usual)) { usual = n; top = c; }
  return { n: max, max, of, usual, steady: counts.size === 1, full: false, runs: reads.length, days: days.size };
}

const METHOD_READER = Object.freeze({ browser: 'the browser reader', api: 'the official API', public: 'the public page reader' });

/**
 * "reads up to 18 of 20" / "reads 19 of 20" (every short read reached the
 * same count). With `method`, the reader is named: "reads 19 of 20 (normal
 * for the browser reader)"; with `before`, the era is closed: "…, before
 * Sep 1)". null when there is no established ceiling.
 */
function ceilingLine(ceiling, { method = null, before = null, refDay = null } = {}) {
  if (!ceiling || !ceiling.of || ceiling.n === null || ceiling.n >= ceiling.of) return null;
  const core = ceiling.steady ? `reads ${ceiling.n} of ${ceiling.of}` : `reads up to ${ceiling.n} of ${ceiling.of}`;
  const reader = method ? METHOD_READER[method] || null : null;
  if (!reader) return core;
  return `${core} (normal for ${reader}${before ? `, before ${fmtDay(before, refDay)}` : ''})`;
}

// ── method (browser / api / public) per run ────────────────────────────────

function methodOfRaw(row) {
  if (!row) return null;
  if (typeof row.family === 'string' && row.family) return /browser/.test(row.family) ? 'browser' : row.family;
  if (typeof row.source_detail === 'string' && /_api$|api/.test(row.source_detail)) return 'api';
  return null;
}

/**
 * methodSeams(methodRows) → [{ day, from, to }]: the first run on a new
 * collection method after runs on another. A run that does not say how it
 * collected is skipped (unknown is never a seam).
 */
function methodSeams(methodRows) {
  const rows = (Array.isArray(methodRows) ? methodRows : []).slice()
    .sort((a, b) => String(a.captured_at).localeCompare(String(b.captured_at)));
  const out = [];
  let prev = null;
  for (const r of rows) {
    const m = methodOfRaw(r);
    if (!m) continue;
    if (prev && prev !== m) out.push({ day: ctDay(r.captured_at), from: prev, to: m });
    prev = m;
  }
  return out;
}

/**
 * ceilingEras(graded, seams, now) → [{ from, to, method, windowFrom, ceiling }]
 * One entry per collection-method era (split at each seam), oldest first; the
 * last is the current era (to = null). Each era's ceiling is established from
 * its own last CEILING_WINDOW_DAYS.
 */
function ceilingEras(graded, seams, now) {
  const list = Array.isArray(seams) ? seams : [];
  const out = [];
  for (let e = 0; e <= list.length; e += 1) {
    const from = e === 0 ? null : list[e - 1].day;
    const to = e < list.length ? addDays(list[e].day, -1) : null;
    const end = to || now;
    const windowFrom = [from, addDays(end, -CEILING_WINDOW_DAYS)].filter(Boolean).sort().pop() || null;
    const method = e < list.length ? list[e].from : (list.length ? list[list.length - 1].to : null);
    out.push({ from, to, method, windowFrom, ceiling: establishedCeiling(graded, { from: windowFrom, to: end }) });
  }
  return out;
}

/**
 * isBelowCeiling(read, ceiling): a short read (partial, with a requested size)
 * is below the account's own ceiling when one is established for that size;
 * with none, any short read is below what was asked.
 */
function isBelowCeiling(read, ceiling) {
  if (!read || read.outcome !== 'partial' || !read.sample || read.sample.n === null) return false;
  if (ceiling && ceiling.of === read.sample.of && ceiling.n !== null) return read.sample.n < ceiling.n;
  return read.sample.of !== null && read.sample.n < read.sample.of;
}

// ── connections ─────────────────────────────────────────────────────────────

function _deviceLabel(facts, peerId) {
  if (!peerId) return null;
  if (peerId === 'local-self' || (facts.localPeerId && peerId === facts.localPeerId)) return 'this Mac';
  return facts.peers.get(peerId) || 'another Mac';
}

// A heartbeat belongs to the lane its origin names: 'scrape' / 'api' rows are
// the automatic collector's, 'passive' / 'imported' rows the hand capture's.
// Spotify has both under one platform_key, so the origin is what tells them
// apart (the For-Artists heartbeat must never freshen the top-tracks run).
const AUTO_ORIGINS = new Set(['scrape', 'api']);
function _foldHeartbeats(facts, platformKeys, lane) {
  const keys = new Set(platformKeys);
  let best = null;
  for (const h of facts.heartbeats) {
    if (!keys.has(h.platform_key)) continue;
    const auto = AUTO_ORIGINS.has(String(h.source_origin));
    if ((lane === 'auto') !== auto) continue;
    if (!best || String(h.last_captured_synced_at) > String(best.last_captured_synced_at)) best = h;
  }
  if (!best) return null;
  return {
    at: best.last_captured_synced_at,
    day: ctDay(best.last_captured_synced_at),
    device: _deviceLabel(facts, best.peer_id),
    origin: best.source_origin || null,
    outcome: best.capture_outcome || null,
    rowCount: _num(best.row_count),
  };
}

/**
 * artistCadence(runs, { now, scheduledIncluded }) → { expectedDays, basis, sweepDays }
 *
 * How often this artist's automatic collectors are expected to run, from what
 * actually happened: daily when scheduled runs for this artist landed in the
 * last 7 days; otherwise the median gap between the artist's recent sweep days
 * (days where at least half of their connections ran). null when there is too
 * little history to say.
 */
function artistCadence(runs, { now, connectionCount = null } = {}) {
  const list = Array.isArray(runs) ? runs : [];
  const recentScheduled = list.filter((r) => r.run_type === 'scheduled' && r.status !== 'cancelled'
    && ctDay(r.started_at) && now && dayDiff(ctDay(r.started_at), now) <= 7);
  const byDay = new Map();
  for (const r of list) {
    if (r.run_type === 'scheduled') continue;
    const d = ctDay(r.started_at);
    if (!d || !r.platform_key) continue;
    if (!byDay.has(d)) byDay.set(d, new Set());
    byDay.get(d).add(r.platform_key);
  }
  const need = connectionCount ? Math.max(2, Math.ceil(connectionCount / 2)) : 2;
  const sweepDays = Array.from(byDay.entries()).filter(([, s]) => s.size >= need).map(([d]) => d).sort();
  if (recentScheduled.length) return { expectedDays: 1, basis: 'scheduled', sweepDays };
  // The newest six sweeps within 90 days: recent behaviour, not a season ago.
  const recent = sweepDays.filter((d) => now && dayDiff(d, now) <= 90).slice(-6);
  const gaps = [];
  for (let i = 1; i < recent.length; i += 1) gaps.push(dayDiff(recent[i - 1], recent[i]));
  if (gaps.length < 2) return { expectedDays: null, basis: 'unknown', sweepDays };
  const sorted = gaps.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { expectedDays: Math.max(1, Math.round(median)), basis: 'by_hand', sweepDays };
}

/**
 * handCadence(captureDays) → { expectedDays, basis: 'own_history'|'default', sampleDays }
 *
 * A hand capture's OWN cadence: the median gap between its newest
 * HAND_CADENCE_SAMPLE distinct capture days (Central), however old (a service
 * the team stopped capturing keeps the rhythm it had). A median of 6–8 days
 * reads as weekly and is stated as 7 so the words and the due date agree.
 * Fewer than three capture days: the weekly default, labelled as such.
 * (2026-09-25 optimize-16 w1a fix round: was a fixed 7 for every service.)
 */
function handCadence(captureDays) {
  const days = Array.from(new Set((Array.isArray(captureDays) ? captureDays : []).filter(Boolean))).sort()
    .slice(-HAND_CADENCE_SAMPLE);
  const gaps = [];
  for (let i = 1; i < days.length; i += 1) gaps.push(dayDiff(days[i - 1], days[i]));
  if (gaps.length < 2) return { expectedDays: HAND_EXPECTED_DAYS, basis: 'default', sampleDays: days };
  const sorted = gaps.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  let median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  median = Math.max(1, Math.round(median));
  if (median >= 6 && median <= 8) median = 7;
  return { expectedDays: median, basis: 'own_history', sampleDays: days };
}

/**
 * isOverdue(connection) → true when the connection is older than one expected
 * interval (freshness 'aging' or 'stale'). THE one overdue rule: the grade
 * (Incomplete · overdue below three intervals, Missing beyond) and the capture
 * queue (capture_overdue, pitching check-ins) both read it, so "Current" and
 * "overdue" can never be said of the same connection. A connection built here
 * carries it as `overdue`; a hand-built one is judged from its freshness.
 */
function isOverdue(conn) {
  if (!conn) return false;
  if (typeof conn.overdue === 'boolean') return conn.overdue;
  return conn.freshness === 'aging' || conn.freshness === 'stale';
}

/** "last collected Sep 21 (12 days ago; you aim for weekly)". */
function _lastCollectedWords(day, ageDays, expectedDays, now) {
  const aim = cadenceWords(expectedDays);
  return `last collected ${fmtDay(day, now)} (${ageWords(ageDays)}; ${aim ? `you aim for ${aim}` : 'no usual interval yet'})`;
}

/** fresh | aging | stale, from freshness.js regradeAgainstCadence. null when unmeasurable. */
function freshnessGrade(ageDays, expectedDays) {
  if (typeof expectedDays !== 'number' || !Number.isFinite(expectedDays)) return null;
  const g = regradeAgainstCadence({
    gapDays: ageDays,
    cadence: { days: expectedDays * STALE_AFTER_INTERVALS, dueSoonDays: expectedDays },
  });
  if (g === 'ok') return 'fresh';
  if (g === 'warn') return 'aging';
  if (g === 'error') return 'stale';
  return null;
}

/**
 * Skip history for one capture role: how many of the most recent distinct
 * capture days (Central) listed it as skipped, and the capture days.
 */
function skipRun(captures, role) {
  // A day counts as skipped only when every capture that day skipped the role.
  const days = new Set();
  const clean = new Set();
  for (const c of captures) {
    const d = ctDay(c.created_at);
    if (!d) continue;
    days.add(d);
    const steps = Array.isArray(c.stepsList) ? c.stepsList : [];
    if (!steps.includes(role)) clean.add(d);
  }
  const sorted = Array.from(days).sort();
  let n = 0;
  for (let i = sorted.length - 1; i >= 0 && !clean.has(sorted[i]); i -= 1) n += 1;
  const lastClean = sorted.slice().reverse().find((d) => clean.has(d)) || null;
  return { consecutive: n, since: n ? sorted[sorted.length - n] : null, lastCleanDay: lastClean };
}

// Which kinds a hand-capture service delivers, keyed by the table's own
// platform spelling, plus the capture role that brings each one.
const SERVICE_KINDS = Object.freeze({
  spotify: { platforms: ['spotify'], kinds: { age: 'age', gender: 'gender', country: 'locations', city: 'top-cities' } },
  apple: { platforms: ['apple', 'applemusic'], kinds: { age: 'age', gender: 'gender', country: null, city: null, 'song-geo': 'song-geo' } },
  amazon: { platforms: ['amazon'], kinds: { country: null, segments: null } },
  pandora: { platforms: ['pandora'], kinds: { country: 'zip3', 'track-sources': 'track-sources' } },
});

function _requiredKinds(service, opts) {
  if (service === 'apple' && opts.appleDemographicsRequired !== false) {
    return { kinds: ['age', 'gender'], afterDays: APPLE_DEMOGRAPHICS_REQUIRED_AFTER_DAYS, gate: 'G-APPLE' };
  }
  // 1.9 C Task 10: a slow part is due on the day it is EVERY_DAYS old
  // (part-feeds.js isAskedFor: age >= everyDays), so its kinds are stale from
  // that day; staleAfterDays is the strict-greater bound staleKinds takes.
  if (SLOW_KINDS[service]) {
    return { kinds: SLOW_KINDS[service].slice(), afterDays: SLOW_PART_EVERY_DAYS, gate: 'slow-part', staleAfterDays: SLOW_PART_EVERY_DAYS - 1 };
  }
  return { kinds: [], afterDays: null, gate: null };
}

function _recommendedKinds(service, opts) {
  const out = [];
  if (service === 'apple') {
    out.push('song-geo');
    if (opts.appleDemographicsRequired === false) out.push('age', 'gender');
  }
  if (service === 'pandora') out.push('track-sources');
  return out;
}

/** Group stale kinds that share a date: [{ kinds:['age','gender'], date, ageDays }]. */
function _groupByDate(list) {
  const m = new Map();
  for (const k of list) {
    const key = k.date || '';
    if (!m.has(key)) m.set(key, { kinds: [], date: k.date, ageDays: k.ageDays });
    m.get(key).kinds.push(k.kind);
  }
  return Array.from(m.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function _missingPhrase(groups, now) {
  return groups.map((g) => `${kindList(g.kinds)} since ${fmtDay(g.date, now)}`).join('; ');
}

/**
 * 1.9 C Task 10 (R88): the age, in whole days as of `asOf`, of the newest
 * stored reading of each kind a service's slow parts bring, counting only
 * readings dated on or before asOf's day (the window's measure: the reading's
 * Central day against asOf's, freshness kindFreshness). Readings are dated
 * by day (audience_geo.captured_at), so a reading of the run's own day counts
 * and one of a later day does not. A kind with no such reading (none, none
 * with a usable date, or only newer ones) is null.
 *
 * @returns {Object<string, number|null>} kind -> ageDays|null; {} for a
 *   service with no slow part
 */
function slowKindAgesAsOf({ db = null, accountId, service, asOf } = {}) {
  const kinds = SLOW_KINDS[service];
  const spec = SERVICE_KINDS[service];
  if (!kinds || !spec) return {};
  const out = {};
  for (const k of kinds) out[k] = null;
  const today = ctDay(typeof asOf === 'string' ? asOf : null);
  if (!accountId || !today) return out;
  const d = _dbOrDefault(db);
  if (!d) return out;
  const rows = _all(d, `SELECT DISTINCT platform_key, scope AS kind, captured_at AS date
    FROM audience_geo WHERE account_id = ?`, accountId)
    .filter((r) => spec.platforms.includes(String(r.platform_key)) && kinds.includes(r.kind))
    .map((r) => ({ kind: r.kind, date: typeof r.date === 'string' ? ctDay(r.date) : null }))
    .filter((r) => r.date && r.date <= today);
  const fresh = kindFreshness(rows, { now: today });
  for (const k of kinds) {
    const a = fresh[k] && typeof fresh[k].ageDays === 'number' && Number.isFinite(fresh[k].ageDays) ? fresh[k].ageDays : null;
    out[k] = a !== null && a >= 0 ? a : null;
  }
  return out;
}

/**
 * R92: the slow parts that were not due at a capture of `day` — judged as of
 * that day, the same measure R88 uses (kind readings dated on or before it,
 * whole Central days, part-feeds isAskedFor). Such a part was not asked for,
 * so it is never listed as skipped. Due, unknown age or not slow: not here.
 */
function _notDueAt(facts, service, day) {
  const kinds = SLOW_KINDS[service];
  const spec = SERVICE_KINDS[service];
  if (!kinds || !spec || !day) return [];
  const rows = facts.kindRows
    .filter((r) => spec.platforms.includes(String(r.platform_key)) && kinds.includes(r.kind))
    .map((r) => ({ kind: r.kind, date: typeof r.date === 'string' ? ctDay(r.date) : null }))
    .filter((r) => r.date && r.date <= day);
  const fresh = kindFreshness(rows, { now: day });
  const { slowParts, isAskedFor } = require('../../../../internal-tier/observer/part-feeds');
  const out = [];
  for (const item of slowParts(service)) {
    const own = Object.keys(spec.kinds).filter((k) => spec.kinds[k] === item.role);
    let age = own.length ? 0 : null;
    for (const k of own) {
      const a = fresh[k] && typeof fresh[k].ageDays === 'number' && Number.isFinite(fresh[k].ageDays) ? fresh[k].ageDays : null;
      if (a === null || a < 0) { age = null; break; }
      age = Math.max(age, a);
    }
    if (!isAskedFor(item, { lastGoodDaysAgo: age })) out.push(item.role);
  }
  return out;
}

/** Build one hand-capture connection. */
function _teamConnection(facts, service, opts) {
  const now = facts.now;
  const captures = facts.imports
    .filter((r) => r.service === service && r.source_origin === 'passive')
    .map((r) => ({ ...r, stepsList: _json(r.steps, []) }));
  const imports = facts.imports.filter((r) => r.service === service && r.source_origin !== 'passive');
  const hb = _foldHeartbeats(facts, [service], 'team');
  const lastCapture = captures.length ? captures[captures.length - 1] : null;
  const lastImport = imports.length ? imports[imports.length - 1] : null;
  const sources = [
    { source: 'heartbeat', date: hb ? hb.day : null, at: hb ? hb.at : null },
    { source: 'capture', date: lastCapture ? ctDay(lastCapture.created_at) : null, at: lastCapture ? lastCapture.created_at : null },
    { source: 'import', date: lastImport ? ctDay(lastImport.created_at) : null, at: lastImport ? lastImport.created_at : null },
  ];
  const winner = newestWrite(sources);
  const winnerRow = winner ? sources.find((s) => s.source === winner.source) : null;
  const ageDays = winner ? freshAgeDays(winner.date, now) : null;
  const captureDays = Array.from(new Set(captures.map((c) => ctDay(c.created_at)).filter(Boolean))).sort();
  const cadence = handCadence(captureDays);
  const expectedDays = cadence.expectedDays;

  // kinds
  const spec = SERVICE_KINDS[service] || null;
  const rows = spec
    ? facts.kindRows.filter((r) => spec.platforms.includes(String(r.platform_key)) && r.kind in spec.kinds)
      .map((r) => ({ kind: r.kind, date: ctDay(r.date) }))
    : [];
  const kinds = kindFreshness(rows, { now });
  const req = _requiredKinds(service, opts);
  const rec = _recommendedKinds(service, opts);
  const pick = (names) => {
    const o = {};
    for (const k of names) if (kinds[k]) o[k] = kinds[k];
    return o;
  };
  const staleRequired = req.kinds.length
    ? staleKinds(pick(req.kinds), { cadenceDays: req.staleAfterDays != null ? req.staleAfterDays : req.afterDays }) : [];
  const staleRecommended = rec.length ? staleKinds(pick(rec), { cadenceDays: expectedDays }) : [];
  const kindSkip = {};
  for (const k of [...req.kinds, ...rec]) {
    const role = spec && spec.kinds[k];
    if (role) kindSkip[k] = skipRun(captures, role);
  }
  const annotate = (list) => list.map((k) => ({ ...k, skippedOnLast: kindSkip[k.kind] ? kindSkip[k.kind].consecutive : null }));

  // data through: the newest data date any kind of this service carries
  let dataThrough = null;
  for (const k of Object.keys(kinds)) if (!dataThrough || kinds[k].date > dataThrough) dataThrough = kinds[k].date;
  const snap = spec ? facts.snapshots.filter((s) => spec.platforms.includes(s.platform_key)) : [];
  for (const s of snap) if (s.snapshot_date && (!dataThrough || s.snapshot_date > dataThrough)) dataThrough = s.snapshot_date;

  const fresh = winner ? freshnessGrade(ageDays, expectedDays) : null;
  const overdue = fresh === 'aging' || fresh === 'stale';
  let grade;
  let reason;
  if (!winner) { grade = 'missing'; reason = 'never'; } else if (fresh === 'stale') { grade = 'missing'; reason = 'overdue'; } else if (overdue) { grade = 'incomplete'; reason = 'overdue'; } else if (staleRequired.length) { grade = 'incomplete'; reason = 'required_kind'; } else { grade = 'current'; reason = null; }

  const reqGroups = _groupByDate(annotate(staleRequired));
  const recGroups = _groupByDate(annotate(staleRecommended));
  let gradeLine;
  if (grade === 'missing' && reason === 'never') gradeLine = 'Missing · never collected';
  else if (grade === 'missing') gradeLine = `Missing · ${_lastCollectedWords(winner.date, ageDays, expectedDays, now)}`;
  else if (reason === 'overdue') {
    // Overdue and a stale required kind: the line names both.
    gradeLine = `Incomplete · overdue: ${_lastCollectedWords(winner.date, ageDays, expectedDays, now)}`
      + (reqGroups.length ? `; missing: ${_missingPhrase(reqGroups, now)}` : '');
  } else if (grade === 'incomplete') gradeLine = `Incomplete · missing: ${_missingPhrase(reqGroups, now)}`;
  else gradeLine = 'Current';
  // G-APPLE declined: recommended demographics may sit beside "Current".
  if (grade === 'current' && opts.appleDemographicsRequired === false && service === 'apple') {
    const demo = recGroups.filter((g) => g.kinds.some((k) => k === 'age' || k === 'gender'));
    if (demo.length) gradeLine = `Current · missing: ${_missingPhrase(demo, now)}`;
  }

  return {
    key: `team:${service}`,
    accountId: facts.accountId,
    platformKey: service,
    base: service,
    label: (CONTRACT && CONTRACT.PLATFORMS && CONTRACT.PLATFORMS[service] && CONTRACT.PLATFORMS[service].label) || serviceLabel(service),
    service: serviceLabel(service),
    lane: 'team',
    method: isPitchingService(service) ? 'pitching' : 'for_artists',
    pitching: isPitchingService(service),
    scheduled: false,
    lastCollected: winner ? { day: winner.date, at: winnerRow ? winnerRow.at : null, source: winner.source, device: winner.source === 'heartbeat' && hb ? hb.device : null } : null,
    sourcesConsidered: sources.filter((s) => s.date).map((s) => ({ source: s.source, day: s.date, at: s.at })),
    dataThrough,
    // R92: a slow part that was not due at that capture is not "skipped".
    lastCapture: lastCapture ? (() => {
      const day = ctDay(lastCapture.created_at);
      const notDue = _notDueAt(facts, service, day);
      return { at: lastCapture.created_at, day, skipped: lastCapture.stepsList.filter((r) => !notDue.includes(r)) };
    })() : null,
    captureDays,
    latestRun: null,
    sample: null,
    expectedDays,
    expectedBasis: cadence.basis,
    expectedWords: cadenceWords(expectedDays),
    ageDays,
    freshness: fresh,
    overdue,
    kinds,
    required: { kinds: req.kinds, afterDays: req.afterDays, gate: req.gate, stale: reqGroups },
    recommended: { kinds: rec, stale: recGroups },
    kindSkip,
    grade,
    gradeReason: reason,
    gradeLine,
  };
}

/** Build one automatic connection (an account_platforms row). */
function _autoConnection(facts, ap, ctx) {
  const now = facts.now;
  const pk = ap.platform_key;
  const base = baseOf(ap.base_platform || pk);
  const runs = facts.runs.filter((r) => r.platform_key === pk);
  const wmap = ctx.warningsByRun;
  const mmap = ctx.metaByRun || new Map();
  const graded = runs.map((r) => gradeRun(r, wmap.get(r.id) || [], mmap.get(r.id) || null));
  const latest = graded.length ? graded[graded.length - 1] : null;
  const successes = graded.filter((g) => g.status === 'success');
  const lastSuccess = successes.length ? successes[successes.length - 1] : null;
  const hb = _foldHeartbeats(facts, [pk], 'auto');
  const snaps = facts.snapshots.filter((s) => s.platform_key === pk);
  // Spotify's daily_snapshots rows are written by the For-Artists capture as
  // well as the old top-tracks run, so they never date the automatic one.
  const lastSnap = base === 'spotify' ? null : (snaps.length ? snaps[snaps.length - 1] : null);
  const rpKey = pk === 'youtubemusic' || pk === 'soundcloud' ? pk : null;
  const rp = rpKey ? facts.releasePoints.find((p) => p.platform_key === rpKey) : null;
  const sources = [
    { source: 'heartbeat', date: hb ? hb.day : null, at: hb ? hb.at : null },
    { source: 'run', date: lastSuccess ? ctDay(lastSuccess.at) : null, at: lastSuccess ? lastSuccess.at : null },
    { source: 'snapshot', date: lastSnap ? ctDay(lastSnap.scraped_at) : null, at: lastSnap ? lastSnap.scraped_at : null },
    { source: 'api_point', date: rp ? ctDay(rp.at) : null, at: rp ? rp.at : null },
  ];
  const winner = newestWrite(sources);
  const winnerRow = winner ? sources.find((s) => s.source === winner.source) : null;
  const ageDays = winner ? freshAgeDays(winner.date, now) : null;

  // method: the newest run that stamped one, else the platform's known method
  const methodRows = facts.methods.filter((m) => m.platform_key === pk).sort((a, b) => String(a.captured_at).localeCompare(String(b.captured_at)));
  let method = null;
  for (let i = methodRows.length - 1; i >= 0 && !method; i -= 1) method = methodOfRaw(methodRows[i]);
  if (!method && base === 'tiktok' && methodRows.length) method = 'api';
  if (!method) method = AUTO_METHOD_DEFAULT[base] || null;

  // The ceiling is judged within one collection method (TikTok's browser
  // reader and its official API are different instruments): each era's
  // ceiling comes from its own last CEILING_WINDOW_DAYS. The current era's
  // judges the newest run; an earlier era's is kept so the map can state it
  // on the row ("reads 19 of 20 (normal for the browser reader, before Sep 1)").
  const seams = methodSeams(methodRows);
  const eras = ceilingEras(graded, seams, now);
  const current = eras[eras.length - 1];
  const ceilFrom = current.windowFrom;
  const ceiling = current.ceiling;
  const expectedDays = ctx.cadence.expectedDays;
  const lastAttemptDay = latest ? latest.day : null;
  const stopped = !!(lastAttemptDay && now && dayDiff(lastAttemptDay, now) > STOPPED_AFTER_DAYS
    && ctx.artistLastRunDay && dayDiff(ctx.artistLastRunDay, now) <= STOPPED_AFTER_DAYS);

  let fresh = winner ? freshnessGrade(ageDays, expectedDays) : null;
  if (stopped) fresh = 'stopped';

  const sampleNoun = SAMPLE_NOUN[base] || 'items';
  let sample = null;
  if (latest && latest.sample) {
    const of = latest.sample.of !== null ? latest.sample.of : (ceiling ? ceiling.of : null);
    sample = {
      n: latest.sample.n,
      of,
      noun: sampleNoun,
      day: latest.day,
      ceiling: ceiling ? ceiling.n : null,
      // Only a run the collector itself reported as short is judged against
      // the ceiling; a full run read everything it was asked for. With no
      // established ceiling (or one for another size), short is partial.
      belowCeiling: isBelowCeiling(latest, ceiling),
    };
  }
  // the lowest partial read in the last 14 days (an exception worth naming)
  let lowest = null;
  for (const g of graded) {
    if (!g.sample || g.outcome !== 'partial' || !g.day || dayDiff(g.day, now) > 14) continue;
    if (!lowest || g.sample.n < lowest.n) lowest = { n: g.sample.n, of: g.sample.of, day: g.day };
  }

  let grade;
  let reason = null;
  const failingNow = latest && latest.outcome === 'failed';
  // The one overdue rule (isOverdue): older than one interval. A stopped
  // collector is past overdue; it is graded Stopped, never Incomplete.
  const overdue = !stopped && (fresh === 'aging' || fresh === 'stale');
  if (stopped) { grade = 'stopped'; reason = 'no_attempts'; } else if (!winner) { grade = 'missing'; reason = 'never'; } else if (failingNow) { grade = 'missing'; reason = 'failing'; } else if (fresh === 'stale') { grade = 'missing'; reason = 'overdue'; } else if (overdue) { grade = 'incomplete'; reason = 'overdue'; } else if (latest && latest.outcome === 'no_posts_read') { grade = 'incomplete'; reason = 'no_posts_read'; } else if (sample && sample.belowCeiling) { grade = 'incomplete'; reason = 'below_ceiling'; } else { grade = 'current'; }

  let gradeLine;
  if (grade === 'stopped') {
    const c = latest && latest.outcome === 'failed' && latest.cause ? `; last run failed: ${latest.cause.plain}` : '';
    gradeLine = `Stopped ${fmtDay(lastAttemptDay, now)}${c ? ` (${c.slice(2)})` : ''}`;
  } else if (grade === 'missing' && reason === 'never') gradeLine = 'Missing · never collected';
  else if (grade === 'missing' && reason === 'failing') gradeLine = `Missing · the newest run failed ${fmtDay(latest.day, now)}: ${latest.cause ? latest.cause.plain : NO_CAUSE}`;
  else if (grade === 'missing') gradeLine = `Missing · ${_lastCollectedWords(winner.date, ageDays, expectedDays, now)}`;
  else if (reason === 'overdue') gradeLine = `Incomplete · overdue: ${_lastCollectedWords(winner.date, ageDays, expectedDays, now)}`;
  else if (reason === 'no_posts_read') gradeLine = `Incomplete · opened the page, found no ${sampleNoun} (${fmtDay(latest.day, now)})`;
  else if (reason === 'below_ceiling') {
    gradeLine = `Incomplete · ${sample.n} of the ${sample.of} newest ${sampleNoun} read (${fmtDay(sample.day, now)})`;
    if (sample.ceiling !== null && ceiling && ceiling.of === sample.of && !ceiling.full) gradeLine += `; this account reads up to ${sample.ceiling}`;
  }
  else gradeLine = 'Current';

  // Sources-plate exception line: only when the sample is short of what was asked.
  let sampleLine = null;
  if (sample && sample.of !== null && sample.n !== null && sample.n < sample.of) {
    sampleLine = `${sample.n} of the ${sample.of} newest ${sampleNoun} read (${fmtDay(sample.day, now)})`;
    if (lowest && lowest.day !== sample.day && lowest.n < sample.n) sampleLine += `; ${lowest.n} of ${lowest.of} on ${fmtDay(lowest.day, now)}`;
  }
  const cLine = ceilingLine(ceiling, { method: seams.length ? current.method : null, refDay: now });

  return {
    key: `auto:${pk}`,
    accountId: facts.accountId,
    platformKey: pk,
    base,
    label: serviceLabel(pk) + (base === 'spotify' ? ' top tracks' : ''),
    service: serviceLabel(pk),
    handle: ap.username || ap.label || null,
    persona: ap.persona_name ? { id: ap.persona_id, name: ap.persona_name, primary: !!ap.persona_primary } : null,
    enabled: ap.enabled !== 0,
    lane: 'auto',
    method,
    pitching: false,
    scheduled: ctx.scheduled,
    postFeed: POST_FEED_BASES.has(base),
    lastCollected: winner ? { day: winner.date, at: winnerRow ? winnerRow.at : null, source: winner.source, device: winner.source === 'heartbeat' && hb ? hb.device : (winner.source === 'run' ? 'this Mac' : null) } : null,
    heartbeat: hb,
    sourcesConsidered: sources.filter((s) => s.date).map((s) => ({ source: s.source, day: s.date, at: s.at })),
    latestRun: latest,
    lastSuccess: lastSuccess ? { id: lastSuccess.id, at: lastSuccess.at, day: lastSuccess.day, outcome: lastSuccess.outcome } : null,
    sample,
    sampleLine,
    ceiling: ceiling ? { ...ceiling, noun: sampleNoun, line: cLine, since: ceilFrom } : null,
    ceilingEras: eras.map((e) => ({
      from: e.from,
      to: e.to,
      method: e.method,
      ceiling: e.ceiling,
      line: ceilingLine(e.ceiling, { method: seams.length ? e.method : null, before: e.to ? addDays(e.to, 1) : null, refDay: now }),
    })),
    seams,
    expectedDays,
    expectedWords: cadenceWords(expectedDays),
    ageDays,
    freshness: fresh,
    overdue,
    // §6.8: standing facts about this connection (healthFacts), set by
    // buildArtistCollectors; [] when there are none.
    standingFacts: [],
    kinds: {},
    required: { kinds: [], afterDays: null, gate: null, stale: [] },
    recommended: { kinds: [], stale: [] },
    grade,
    gradeReason: reason,
    gradeLine,
  };
}

function _importConnection(facts) {
  const imports = facts.imports.filter((r) => r.source_origin !== 'passive');
  if (!imports.length) return null;
  const last = imports[imports.length - 1];
  const day = ctDay(last.created_at);
  const services = Array.from(new Set(imports.map((r) => r.service))).sort();
  return {
    key: 'import:files',
    accountId: facts.accountId,
    platformKey: null,
    base: null,
    label: 'Imports',
    service: 'Imports',
    lane: 'import',
    method: 'spreadsheet',
    pitching: false,
    scheduled: false,
    services,
    importCount: imports.length,
    lastCollected: { day, at: last.created_at, source: 'import', device: null },
    sourcesConsidered: [{ source: 'import', day, at: last.created_at }],
    latestRun: null,
    sample: null,
    expectedDays: null,
    ageDays: freshAgeDays(day, facts.now),
    freshness: null,
    overdue: false,
    grade: 'current',
    gradeReason: null,
    // An import is a one-off: it is dated, never graded as overdue.
    gradeLine: `Imported · last file ${fmtDay(day, facts.now)}`,
  };
}

// ── health events as standing facts (DATA-BLUEPRINT §6.8) ──────────────────

const IDENTITY_CODE = 'E_IDENTITY_CAPTURE_WITHOUT_PROVENANCE';

function _ms(iso) { const t = Date.parse(String(iso || '')); return Number.isFinite(t) ? t : null; }

/**
 * healthAckKind(event, runs) → 'auto' | 'dismissed' | 'open'.
 * The run ledger's rule, applied to health_events: a success on the SAME
 * account and exact platform_key calms that connection's open events when it
 * finishes (write-models/scrape-runs.js → acknowledgeHealthEventsForAccountPlatform),
 * so an acknowledgement within a minute of a later success's finish cleared
 * automatically; any other acknowledgement was dismissed by the owner.
 */
function healthAckKind(event, runs) {
  if (!event || !event.acknowledged_at) return 'open';
  const ack = _ms(event.acknowledged_at);
  if (ack === null) return 'dismissed';
  const occurred = _ms(event.occurred_at);
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || r.status !== 'success' || !event.platform_key || r.platform_key !== event.platform_key) continue;
    const fin = _ms(r.finished_at);
    if (fin === null || (occurred !== null && fin < occurred)) continue;
    if (Math.abs(fin - ack) <= AUTO_CLEAR_TOLERANCE_MS) return 'auto';
  }
  return 'dismissed';
}

/**
 * canaryFact(event, warningsByRun) → { day, at, platformKey, kind, field, runId, reported, line, message }
 * A drift canary as a day mark with a plain line: "output looked broken: 0
 * posts against 269 reported" (the run's own NO_POSTS warning gives the
 * reported count; without it, nothing is invented).
 */
function canaryFact(event, warningsByRun = null) {
  if (!event) return null;
  const dj = _json(event.detail_json, {});
  const runId = typeof dj.runId === 'string' && dj.runId ? dj.runId : null;
  const ws = runId && warningsByRun && warningsByRun.get(runId) ? warningsByRun.get(runId) : [];
  const nop = ws.find((w) => /NO_POSTS_DISCOVERED$/.test(String(w.code || '')));
  const reported = nop ? _num(nop.reported) : null;
  const current = _num(dj.current);
  const baseline = _num(dj.baseline);
  let line;
  if (dj.kind === 'no_posts') {
    line = reported !== null
      ? `output looked broken: 0 posts against ${reported.toLocaleString('en-US')} reported`
      : 'output looked broken: no posts read';
  } else if (current !== null && baseline !== null) {
    line = `output looked broken: ${String(dj.field || 'a figure').replace(/_/g, ' ')} read ${current.toLocaleString('en-US')} against ${baseline.toLocaleString('en-US')} before`;
  } else {
    line = 'output looked broken';
  }
  return {
    day: ctDay(event.occurred_at),
    at: event.occurred_at || null,
    platformKey: event.platform_key || null,
    kind: typeof dj.kind === 'string' ? dj.kind : null,
    field: typeof dj.field === 'string' ? dj.field : null,
    runId,
    reported,
    line,
    message: event.message || null,
  };
}

function _identityLine(stream, now) {
  const first = stream[0];
  const newest = stream[stream.length - 1];
  const dj = _json(newest.detail_json, {});
  const id = typeof dj.captured_id === 'string' && dj.captured_id ? dj.captured_id : null;
  const idWords = id ? `${id.slice(0, 6)}…` : null;
  const since = fmtDay(ctDay(first.occurred_at), now);
  if (baseOf(newest.platform_key) === 'youtubemusic') {
    return `Channel identity unverified since ${since}: the collector reads ${idWords ? `channel ${idWords}` : 'a channel id'} each run but does not say how, so it is not stored as this connection's id. Numbers are matched by the channel URL.`;
  }
  return `Identity unverified since ${since}: the collector reads ${idWords ? `id ${idWords}` : 'an id'} each run but does not say how, so it is not stored as this connection's id.`;
}

/**
 * healthFacts(facts, { now }) → { standing[], canaries[], events: { auto,
 *   dismissed, open }, attention: { count, items[], line } }
 *
 * STANDING FACTS. Events are grouped into streams (source, code, exact
 * platform_key). A stream is a standing fact when every run raises it and the
 * next success clears it: at least one earlier event, none of the earlier
 * ones still open, at least one of them cleared automatically, and the
 * newest raised by (or after) the connection's newest successful run — so it
 * still holds today. It is said ONCE, on its connection's card. YouTube Music's
 * identity stream: "Channel identity unverified since Aug 22: …".
 *
 * ATTENTION. The count is the open events that are not part of a standing
 * fact. Events that cleared automatically never count (gap1-03); neither do
 * events the owner dismissed. Drift canaries are day marks (canaries), and an
 * open one still counts.
 */
function healthFacts(facts, { now = null } = {}) {
  const events = (Array.isArray(facts && facts.healthEvents) ? facts.healthEvents : []).slice()
    .sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));
  const runs = Array.isArray(facts && facts.runs) ? facts.runs : [];
  const wmap = _warningsByRun(facts && facts.warnings);
  const kindOf = new Map();
  const counts = { auto: 0, dismissed: 0, open: 0 };
  for (const e of events) {
    const k = healthAckKind(e, runs);
    kindOf.set(e.id, k);
    counts[k] += 1;
  }

  const streams = new Map();
  for (const e of events) {
    if (e.source === 'drift-canary' || e.source === 'capture-drift') continue;
    const key = `${e.source}|${e.error_code}|${e.platform_key || ''}`;
    if (!streams.has(key)) streams.set(key, []);
    streams.get(key).push(e);
  }
  const standing = [];
  const folded = new Set();
  for (const stream of streams.values()) {
    const newest = stream[stream.length - 1];
    const earlier = stream.slice(0, -1);
    if (!earlier.length || !newest.platform_key) continue;
    if (earlier.some((e) => kindOf.get(e.id) === 'open') || !earlier.some((e) => kindOf.get(e.id) === 'auto')) continue;
    const lastSuccessStart = runs
      .filter((r) => r && r.status === 'success' && r.platform_key === newest.platform_key)
      .map((r) => _ms(r.started_at)).filter((t) => t !== null).sort((a, b) => a - b).pop();
    const newestAt = _ms(newest.occurred_at);
    if (lastSuccessStart !== undefined && (newestAt === null || newestAt < lastSuccessStart)) continue;
    for (const e of stream) folded.add(e.id);
    const identity = newest.error_code === IDENTITY_CODE || newest.source === 'identity-writeback';
    const since = ctDay(stream[0].occurred_at);
    standing.push({
      code: identity ? 'identity_unverified' : 'repeating_event',
      errorCode: newest.error_code || null,
      source: newest.source || null,
      platformKey: newest.platform_key,
      connectionKey: `auto:${newest.platform_key}`,
      since,
      lastSeen: ctDay(newest.occurred_at),
      events: stream.length,
      capturedId: identity ? (_json(newest.detail_json, {}).captured_id || null) : null,
      line: identity
        ? _identityLine(stream, now)
        : `${newest.message || newest.error_code} · raised by every run since ${fmtDay(since, now)} and cleared by the next`,
    });
  }

  const canaries = events.filter((e) => e.source === 'drift-canary').map((e) => ({
    ...canaryFact(e, wmap),
    cleared: kindOf.get(e.id),
  }));
  // Capture site changes (source 'capture-drift', electron/capture/drift-sentinel.js):
  // plain-language findings per platform per run, newest first.
  const siteChanges = events.filter((e) => e.source === 'capture-drift').map((e) => {
    const dj = _json(e.detail_json, {});
    const fs = Array.isArray(dj.findings) ? dj.findings : [];
    return {
      id: e.id,
      day: ctDay(e.occurred_at),
      at: e.occurred_at || null,
      platformKey: e.platform_key || null,
      kind: typeof dj.kind === 'string' ? dj.kind : (fs[0] && fs[0].kind) || null,
      message: e.message || (fs[0] && fs[0].message) || null,
      findings: fs.map((f) => ({
        kind: f && f.kind ? String(f.kind) : null,
        role: f && f.role ? String(f.role) : null,
        message: f && f.message ? String(f.message) : null,
      })),
      runId: typeof dj.runId === 'string' && dj.runId ? dj.runId : null,
      state: kindOf.get(e.id),
    };
  }).reverse();
  const items = events
    .filter((e) => kindOf.get(e.id) === 'open' && !folded.has(e.id))
    .map((e) => ({ id: e.id, day: ctDay(e.occurred_at), platformKey: e.platform_key || null, source: e.source, errorCode: e.error_code, message: e.message || null }));
  const n = items.length;
  const head = n ? `${n} ${n === 1 ? 'needs' : 'need'} attention` : 'Nothing needs attention';
  return {
    standing,
    canaries,
    siteChanges,
    events: counts,
    attention: {
      count: n,
      items,
      line: `${head} · ${counts.auto} cleared automatically when a later run succeeded · ${counts.dismissed} dismissed by you`,
    },
  };
}

// ── pitch ownership (Groover filed under the wrong artist) ─────────────────

const PITCHING_SERVICES = Object.freeze(['groover', 'submithub', 'dailyplaylists']);

/**
 * pitchOwnership(db, artists, service) → [{ accountId, n, tracks, ownMatch, otherOwners }]
 * For each artist's pitches on `service`, the artists whose release titles
 * match the pitched tracks. A pitch set that matches only ANOTHER artist's
 * releases is misfiled.
 */
function pitchOwnership(db, artists, service) {
  const titles = new Map(); // lower(title) → Set(accountId)
  for (const r of _all(db, 'SELECT account_id, title FROM releases WHERE title IS NOT NULL')) {
    const k = String(r.title).trim().toLowerCase();
    if (!k) continue;
    if (!titles.has(k)) titles.set(k, new Set());
    titles.get(k).add(r.account_id);
  }
  const out = [];
  for (const a of artists) {
    const pitches = _all(db, `SELECT track_title FROM pitch_submissions
      WHERE account_id = ? AND platform_key = ?`, a.accountId, service);
    if (!pitches.length) continue;
    const owners = new Set();
    let ownMatch = false;
    const tracks = new Set();
    for (const p of pitches) {
      const k = String(p.track_title || '').trim().toLowerCase();
      if (!k) continue;
      tracks.add(p.track_title);
      const o = titles.get(k);
      if (!o) continue;
      if (o.has(a.accountId)) ownMatch = true;
      for (const id of o) if (id !== a.accountId) owners.add(id);
    }
    out.push({ accountId: a.accountId, n: pitches.length, tracks: Array.from(tracks), ownMatch, otherOwners: Array.from(owners) });
  }
  return out;
}

/**
 * misfiledPitchFlags(db, { now, accountId }) → [{ code:'pitch_misfiled', service, accountId, ownerAccountIds, day, tracks, pitches, line, … }]
 * Every artist's pitches are checked against every live artist's releases;
 * with `accountId`, only flags that concern that artist (filed under them,
 * or their song filed elsewhere) are returned.
 */
function misfiledPitchFlags(db, { now = null, accountId = null } = {}) {
  const all = liveArtists(db, null);
  const nameOf = new Map(all.map((a) => [a.accountId, a.name]));
  const flags = [];
  for (const service of PITCHING_SERVICES) {
    for (const own of pitchOwnership(db, all, service)) {
      if (own.ownMatch || !own.otherOwners.length) continue;
      if (accountId && own.accountId !== accountId && !own.otherOwners.includes(accountId)) continue;
      const captures = _all(db, `SELECT created_at FROM stream_imports WHERE account_id = ? AND service = ?
        ORDER BY created_at`, own.accountId, service).map((r) => ctDay(r.created_at)).filter(Boolean);
      const day = captures.length ? captures[captures.length - 1] : null;
      const owner = own.otherOwners.length === 1 ? nameOf.get(own.otherOwners[0]) : null;
      const filedUnder = nameOf.get(own.accountId);
      flags.push({
        code: 'pitch_misfiled',
        service,
        accountId: own.accountId,
        ownerAccountIds: own.otherOwners,
        day,
        tracks: own.tracks,
        pitches: own.n,
        writerOnly: true,
        reversible: true,
        line: `The ${day ? `${fmtDay(day, now)} ` : ''}${serviceLabel(service)} capture was of ${owner ? `${owner}'s` : "another artist's"} song (${own.tracks.join(', ')}) but was filed under ${filedUnder} · Reassign…`,
      });
    }
  }
  return flags;
}

/**
 * buildArtistCollectors(facts, opts) → { cadence, connections[] }
 * Pure over the facts object readCollectionFacts returns.
 */
function buildArtistCollectors(facts, opts = {}) {
  const autoRows = facts.platforms.filter((p) => p.enabled !== 0);
  const cadence = artistCadence(facts.runs, { now: facts.now, connectionCount: autoRows.length });
  const scheduledIncluded = typeof opts.scheduledIncluded === 'boolean' ? opts.scheduledIncluded : null;
  const runDays = facts.runs.map((r) => ctDay(r.started_at)).filter(Boolean).sort();
  const ctx = {
    warningsByRun: _warningsByRun(facts.warnings),
    metaByRun: runMetaByRun(facts.methods),
    cadence,
    scheduled: cadence.basis === 'scheduled' ? true : (scheduledIncluded === null ? null : scheduledIncluded),
    artistLastRunDay: runDays.length ? runDays[runDays.length - 1] : null,
  };
  const connections = [];
  // A pitching service whose pitches are another artist's songs is not this
  // artist's collector: no grade, no count, no map row; the flag stands in.
  const flags = (Array.isArray(opts.flags) ? opts.flags : [])
    .filter((f) => f && f.code === 'pitch_misfiled' && f.accountId === facts.accountId);
  const setAside = new Set(flags.map((f) => f.service));
  // hand captures the artist has any history with (no invented "never captured" chores)
  for (const service of HAND_SERVICES) {
    if (setAside.has(service)) continue;
    const has = facts.imports.some((r) => r.service === service)
      || facts.heartbeats.some((h) => h.platform_key === service && h.source_origin !== 'scrape');
    if (has) connections.push(_teamConnection(facts, service, opts));
  }
  for (const ap of autoRows) connections.push(_autoConnection(facts, ap, ctx));
  const imp = _importConnection(facts);
  if (imp) connections.push(imp);
  // §6.8: a standing fact is said once, on its own connection's card.
  const health = healthFacts(facts, { now: facts.now });
  for (const f of health.standing) {
    const c = connections.find((x) => x.lane === 'auto' && x.platformKey === f.platformKey);
    if (c) c.standingFacts.push(f);
  }
  return { cadence, connections, flags, health };
}

/**
 * loadCollectorStatus({ db, accountId, now, appleDemographicsRequired, settings, flags })
 * → { now, nowBasis, artists: [{ accountId, name, cadence, connections[], counts, flags[], health }] }
 * `health` is healthFacts (§6.8): standing facts, canaries, the attention count.
 *
 * `flags` defaults to misfiledPitchFlags(db); a misfiled pitching service is
 * left out of that artist's connections and counts and listed in its flags.
 *
 * counts are per grade and per artist only (never summed across artists).
 */
function loadCollectorStatus(opts = {}) {
  const db = _dbOrDefault(opts.db);
  if (!db) return { now: null, nowBasis: null, artists: [] };
  const clock = resolveNow(db, opts.now);
  const settings = opts.settings && typeof opts.settings === 'object' ? opts.settings : null;
  const flags = Array.isArray(opts.flags) ? opts.flags : misfiledPitchFlags(db, { now: clock.now });
  const artists = liveArtists(db, opts.accountId || null).map((a) => {
    const facts = readCollectionFacts(db, a.accountId, { now: clock.now });
    const perArtist = settings && settings.autoScrapePerArtist && typeof settings.autoScrapePerArtist === 'object'
      ? settings.autoScrapePerArtist : null;
    const scheduledIncluded = perArtist && Object.prototype.hasOwnProperty.call(perArtist, a.accountId)
      ? !!perArtist[a.accountId] : (settings ? true : null);
    const built = buildArtistCollectors(facts, { ...opts, scheduledIncluded, flags });
    const counts = { current: 0, incomplete: 0, missing: 0, stopped: 0 };
    for (const c of built.connections) if (counts[c.grade] !== undefined) counts[c.grade] += 1;
    return {
      ...a,
      cadence: { ...built.cadence, words: cadenceWords(built.cadence.expectedDays) },
      connections: built.connections,
      counts,
      flags: built.flags,
      health: built.health,
    };
  });
  return { now: clock.now, nowBasis: clock.basis, artists };
}

module.exports = {
  loadCollectorStatus,
  slowKindAgesAsOf,
  buildArtistCollectors,
  readCollectionFacts,
  factsFingerprint,
  _setFactsOptions,
  collectionFactsForEdition,
  _editionMessage,
  resolveNow,
  liveArtists,
  gradeRun,
  runMetaByRun,
  runDuration,
  durationWords,
  stepStrip,
  isOverdue,
  healthFacts,
  healthAckKind,
  canaryFact,
  establishedCeiling,
  ceilingLine,
  ceilingEras,
  isBelowCeiling,
  methodSeams,
  artistCadence,
  handCadence,
  freshnessGrade,
  skipRun,
  causeOf,
  methodOfRaw,
  baseOf,
  serviceLabel,
  isPitchingService,
  pitchOwnership,
  misfiledPitchFlags,
  // dates and words, shared by the other collection read models
  ctDay,
  ctClock,
  addDays,
  dayDiff,
  weekStart,
  fmtDay,
  fmtWeekdayDay,
  fmtWindow,
  fmtDayList,
  cadenceWords,
  ageWords,
  kindList,
  _json,
  _num,
  _all,
  _get,
  _dbOrDefault,
  CONSTANTS: Object.freeze({
    HAND_SERVICES,
    HAND_EXPECTED_DAYS,
    HAND_CADENCE_SAMPLE,
    CEILING_MIN_DAYS,
    STALE_AFTER_INTERVALS,
    STOPPED_AFTER_DAYS,
    APPLE_DEMOGRAPHICS_REQUIRED_AFTER_DAYS,
    SLOW_PART_EVERY_DAYS,
    SLOW_KINDS,
    CEILING_WINDOW_DAYS,
    SERVICE_LABEL,
    SAMPLE_NOUN,
    KIND_WORDS,
    CAUSE_PLAIN,
    NO_CAUSE,
    POST_FEED_BASES,
    SERVICE_KINDS,
    PITCHING_SERVICES,
    SCRAPE_LIMIT_MS,
    NEAR_LIMIT_FRACTION,
    AUTO_CLEAR_TOLERANCE_MS,
    STEP_LABEL,
    IDENTITY_CODE,
  }),
};
