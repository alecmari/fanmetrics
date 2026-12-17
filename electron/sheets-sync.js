// electron/sheets-sync.js
//
// The Google Sheets mirror: builds every row the team's spreadsheet receives
// from the V2 SQLite database, then hands the rows to sheets-writer (a thin
// Sheets-API wrapper).
//
// 1.6 rebuild (optimize-16 w2pre, unit 2.12, decision 17, 2026-09-25).
// The old mirror read the legacy JSON store and published, on its first sync:
// June's Spotify followers under today's date, 0 for every missing platform,
// both Instagram accounts added into one cell, "Total" columns adding
// followers to monthly listeners to plays, and a Posts tab where a missing
// view count read 0 (AUDIT gap2-05 / 06 / 07 / 08). The mirror is now:
//
//   · "Audience by week": one DATED row per artist × week × account × measure.
//     Value, the reading's date ("As of"), its recorded source, whether it is
//     exact or approximate (≈), and the 7-day change measured by THE audience
//     primitive (presentation/audience-change.js, unit 0.3): same source
//     family only, baseline at or before 7 days earlier, rounded ends marked.
//     A week with no reading is a row with a BLANK value and a "Why blank"
//     reason — never a 0, never carried forward from another week.
//   · "Streams by week": one DATED row per artist × week × streaming service.
//     "Streams gained" is THE weekly definition (presentation/weekly-streams.js,
//     unit 0.1: like-for-like lanes, a first reading or an Apple restatement is
//     a named marker, never a gain), in the app's window (ending on the
//     artist's newest capture), so the newest row equals the app's weekly
//     figure per service.
//   · "<Artist> · Posts": one table per social account. Views, shares and
//     saves pass through the app's capability rules (_metric-capability.js),
//     so the sheet is blank wherever the app prints "—". Every artist gets it.
//   · "Read me": what every column means and the rules above, in words.
//
// There is NO cross-platform total anywhere: not per row, not per artist, not
// per week. Every figure names its platform, its measure, its window and its
// as-of date. A missing reading is a blank cell with a reason.
//
// First-sync safety: previewSheetsSync(db) builds the exact rows a sync would
// write and returns them with counts and invariant checks — pure, no network,
// no writer — so Settings › "Sync now" can show them before any write.
//
// No new requests and no schedule change: runSheetsSync is called from the
// same two places as before (Settings "Sync now" and the existing post-scrape
// auto-sync), and it only READS the local database.

'use strict';

// Lazy: the writer pulls the (heavy) Google Sheets client. Tests swap it.
function _writer() { return require('./sheets-writer'); }
// Lazy + guarded so this module stays unit-testable in pure Node (tests pass
// `opts.db`, an in-memory or read-only DatabaseSync).
function _v2db() {
  try { return require('./v2/db/connection').getDb(); } catch (_) { return null; }
}

const weeklyStreams = require('./v2/read-models/presentation/weekly-streams');
const audience = require('./v2/read-models/presentation/audience-change');
const { reachReading, isStreamingBase } = require('./v2/read-models/reach');
// D18: a corrected reading exports as corrected (followers_source 'manual').
const { snapshotsFrom } = require('./v2/read-models/_effective-snapshots');
// FU-IMPORT F2/F3 (rev 1): history-import rows are their own source ('imported'),
// so a captured reading is never measured against a file's figure, and a K/M
// figure the file only knew rounded is ≈ (approxSeamSql on the snapshotsFrom alias).
const { IMPORT_PROVENANCE } = require('./v2/import/history/preview');
const {
  _normalizeStreams, _aliasMetricPlatformKeys,
} = require('./v2/read-models/discography-read-model');
const { normalizeReleaseTitle } = require('./v2/db/helpers/release-title');
const { measuredViews, measuredShares, measuredSaves } = require('./v2/read-models/_metric-capability');
const { toDateKey } = require('./v2/db/helpers/timestamps');

const DAY_MS = 86400000;
const WEEK_DAYS = 7;
// 2026-09-27 optimize-16 u211 outbound-parity fix: the audienceChange()
// 'at-or-before' baseline needs Rule W's BASE_MIN_DAYS (6+ days back, matching
// the weekly brief's usual.js weeklyComparison — see
// electron/v2/read-models/dashboard-read-model.js's change7d and
// tests/opt-w0bi-audience-family.test.js "Rule W ≡ at-or-before 6 days"), not
// a strict 7. WEEK_DAYS stays 7 for the streams bucket math above, which is
// unrelated bucketing, not a same-source baseline search.
const AUDIENCE_BASE_MIN_DAYS = 6;

// ─── Names ───────────────────────────────────────────────────────────────────

const PLATFORM_LABEL = Object.freeze({
  tiktok: 'TikTok',
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
  youtubemusic: 'YouTube Music',
  twitch: 'Twitch',
  twitter: 'X',
  bluesky: 'Bluesky',
  spotify: 'Spotify',
  applemusic: 'Apple Music',
  apple: 'Apple Music',
  amazon: 'Amazon Music',
  pandora: 'Pandora',
  soundcloud: 'SoundCloud',
});

function _base(pk) { return String(pk || '').toLowerCase().replace(/_\d+$/, ''); }

// "Instagram", "Instagram (2)" for a second account on one platform.
function platformLabel(pk) {
  const key = String(pk || '');
  const base = _base(key);
  const name = PLATFORM_LABEL[base] || (base ? base.charAt(0).toUpperCase() + base.slice(1) : '');
  const alt = /_(\d+)$/.exec(key);
  return alt ? `${name} (${alt[1]})` : name;
}

// Words for a recorded followers_source tag. The raw tag follows in brackets
// so a reader can match it to the app's About card.
const SOURCE_WORDS = Object.freeze({
  exact: 'exact count',
  graph: 'official API',
  manual: 'typed in by hand',
  og_likes: 'page likes, not followers',
  rounded: 'rounded count shown by the platform',
  unknown: 'older import, unlabelled',
  imported: 'imported from a file',
});

function sourceWords(src) {
  if (src == null || typeof src !== 'string' || !src.trim()) return 'not labelled';
  const t = src.trim();
  const w = SOURCE_WORDS[t.toLowerCase()];
  return w ? `${w} (${t})` : t;
}

// ─── Dates ───────────────────────────────────────────────────────────────────

function _day(v) {
  const s = String(v == null ? '' : v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}
function _dayNum(day) {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / DAY_MS) : null;
}
function _numToDay(n) { return new Date(n * DAY_MS).toISOString().slice(0, 10); }
function _addDays(day, n) { return _numToDay(_dayNum(day) + n); }

const _MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// 'YYYY-MM-DD' → 'Sep 21, 2026' ('Sep 21' with { year: false }).
function fmtDay(day, { year = true } = {}) {
  const d = _day(day);
  if (!d) return '';
  const [y, m, dd] = d.split('-').map(Number);
  return year ? `${_MONTHS[m - 1]} ${dd}, ${y}` : `${_MONTHS[m - 1]} ${dd}`;
}
// The 7-day window (start, end] as words: 'Sep 15 – Sep 21, 2026'.
function weekWords(windowStart, windowEnd) {
  const first = _addDays(windowStart, 1);
  const sameYear = first.slice(0, 4) === windowEnd.slice(0, 4);
  return `${fmtDay(first, { year: !sameYear })} – ${fmtDay(windowEnd)}`;
}

// "Today" for the future-date guard: the LATER of the UTC and the local date,
// so neither a capture stamped in UTC (captured_at) nor a local snapshot_date
// taken this evening is mistaken for a future reading. Injectable for tests.
function _todayKey(opts) {
  const t = opts && opts.today ? _day(opts.today) : null;
  if (t) return t;
  const now = new Date();
  const utc = now.toISOString().slice(0, 10);
  const local = toDateKey(now) || utc;
  return local > utc ? local : utc;
}

function _num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function _fmtInt(n) { return Math.round(Math.abs(n)).toLocaleString('en-US'); }

// ─── Accounts ────────────────────────────────────────────────────────────────

function _accounts(db, accountId) {
  const rows = db.prepare(
    'SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE ASC'
  ).all();
  return accountId ? rows.filter((a) => a.id === accountId) : rows;
}

// platform_key → { username, label, persona, enabled }, plus the persona order.
function _platformMeta(db, accountId) {
  const meta = new Map();
  let personas = [];
  try {
    personas = db.prepare(
      'SELECT name FROM personas WHERE account_id = ? ORDER BY is_primary DESC, name ASC'
    ).all(accountId).map((p) => p.name);
  } catch (_) { personas = []; }
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT ap.platform_key, ap.enabled, ap.label, ap.username, p.name AS persona
        FROM account_platforms ap
        LEFT JOIN personas p ON p.id = ap.persona_id
       WHERE ap.account_id = ?
    `).all(accountId);
  } catch (_) { rows = []; }
  for (const r of rows) {
    meta.set(r.platform_key, {
      username: r.username || '', label: r.label || '', persona: r.persona || '', enabled: !!r.enabled,
    });
  }
  return { meta, personas };
}

// The account column: the handle when there is one, else the label.
function _accountWords(m) {
  if (!m) return 'No linked account (imported data)';
  const u = String(m.username || '').trim();
  if (u) return /[/.]/.test(u) || /\s/.test(u) ? u : `@${u}`;
  return String(m.label || '').trim();
}

// ─── Audience by week ────────────────────────────────────────────────────────

const AUDIENCE_HEADER = Object.freeze([
  'Week', 'Week ends', 'Artist', 'Persona', 'Account', 'Platform', 'Measure',
  'Value', 'Exact?', 'As of', 'Source',
  'Change over 7 days', 'Change measured from', 'About the change', 'Why blank',
  'Artist ID', 'Platform key',
]);
const AUDIENCE_COL = Object.freeze(Object.fromEntries(AUDIENCE_HEADER.map((h, i) => [h, i])));

// One account's stored readings as named-measure series. The measure rule is
// the app's (reach.js reachReading, the dashboard's), with two Sheets rules:
//   · a listener gauge (monthly listeners / listeners) of 0 or less is a
//     missing reading everywhere (HARD-029; AUDIT gap2-07: "a reading of 0
//     counts as missing");
//   · a streaming service's own FOLLOWERS count (Spotify 2,122) is its own
//     series beside its monthly listeners, never mixed with them, and a 0 or
//     less is missing (the collectors write 0 when the page shows none).
//   · a social platform publishes followers / subscribers only: the workbook
//     "SoundCloud monthly" column imported into monthly_listeners names an
//     unverified measure, so it is not published under a guessed noun.
// followers_source rides on follower / subscriber readings only (as on the
// dashboard); a listener gauge carries no source key. An imported reading (the
// history import) is source 'imported' in every measure, as on the dashboard,
// and carries approx: true when the file gave that metric as a K/M figure.
function _audienceSeries(db, accountId, endDay) {
  const prov = IMPORT_PROVENANCE.available(db)
    ? `${IMPORT_PROVENANCE.approxSeamSql(db, 'daily_snapshots')} AS approx_metrics,
           ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imported`
    : 'NULL AS approx_metrics, 0 AS imported';
  const rows = db.prepare(`
    SELECT platform_key, base_platform, snapshot_date,
           followers, monthly_listeners, listeners, followers_source,
           ${prov}
      FROM ${snapshotsFrom(db, 'daily_snapshots')}
     WHERE account_id = ? AND snapshot_date <= ?
     ORDER BY platform_key, snapshot_date ASC
  `).all(accountId, endDay);
  const series = new Map(); // `${pk}|${measure}` -> { platformKey, measure, points }
  const push = (pk, measure, point) => {
    const k = `${pk}|${measure}`;
    if (!series.has(k)) series.set(k, { platformKey: pk, measure, points: [] });
    series.get(k).points.push(point);
  };
  const approxList = (r) => (r.imported && typeof r.approx_metrics === 'string' ? r.approx_metrics.split(',') : []);
  const tag = (r, col, point) => {
    if (!r.imported) return point;
    return { ...point, source: 'imported', ...(approxList(r).includes(col) ? { approx: true } : {}) };
  };
  for (const r of rows) {
    const pk = r.platform_key;
    const base = r.base_platform || _base(pk);
    const date = _day(r.snapshot_date);
    if (!date) continue;
    if (isStreamingBase(base)) {
      const rr = reachReading(base, null, r.monthly_listeners, r.listeners);
      if (rr && rr.value > 0) push(pk, rr.measure, tag(r, rr.measure, { date, value: rr.value }));
      const f = _num(r.followers);
      if (f != null && f > 0) push(pk, 'followers', tag(r, 'followers', { date, value: f, source: r.followers_source == null ? null : r.followers_source }));
      continue;
    }
    const f = _num(r.followers);
    if (f == null) continue;
    push(pk, _base(base) === 'youtube' || _base(base) === 'youtubemusic' ? 'subscribers' : 'followers',
      tag(r, 'followers', { date, value: f, source: r.followers_source == null ? null : r.followers_source }));
  }
  return Array.from(series.values());
}

function _newestSnapshotDay(db, accountId, today) {
  const row = db.prepare(
    'SELECT MAX(snapshot_date) AS d FROM daily_snapshots WHERE account_id = ? AND snapshot_date <= ?'
  ).get(accountId, today);
  return row && row.d ? _day(row.d) : null;
}

function _exactWords(source, approx, imported) {
  if (imported) return '≈ approximate (the file gave a rounded figure)';
  if (approx) return '≈ approximate (looks rounded by the platform)';
  const t = typeof source === 'string' ? source.trim().toLowerCase() : '';
  if (t === 'rounded') return '≈ approximate (platform shows a rounded count)';
  if (t === 'exact' || t === 'graph') return 'exact';
  if (t === 'og_likes') return 'exact, but a different measure (page likes)';
  return 'as read';
}

// The "About the change" words for one audienceChange record (after
// markChangeExactness). Never a causal claim; states the comparison.
function _changeWords(ch) {
  if (!ch) return '';
  if (ch.ok) {
    const bits = [`${ch.noun}, ${fmtDay(ch.from.date)} → ${fmtDay(ch.to.date)}, same source`];
    if (ch.rounded) bits.push('≈ approximate: an end reading looks rounded');
    if (ch.step) bits.push(`most of it moved between ${fmtDay(ch.step.fromDate, { year: false })} and ${fmtDay(ch.step.toDate)}`);
    if (ch.sourceChanged) bits.push('readings from another source were left out');
    return bits.join('; ');
  }
  switch (ch.reason) {
    case 'source-changed': return 'Not measured: the source changed, so the readings are not comparable';
    case 'one-reading':
    case 'no-baseline': return 'Not measured: no same-source reading 7 or more days earlier';
    default: return 'Not measured: no reading';
  }
}

/**
 * buildAudienceRows(db, account, opts?) → rows (arrays in AUDIENCE_HEADER order)
 *
 * Weeks are 7-day windows ending on the artist's newest stored reading
 * (never the wall clock), newest first: week 0 = (E − 7, E]. A series appears
 * from the week of its first reading. In each week:
 *   · with a reading: the week's LATEST reading, its date, source and
 *     exactness, and audienceChange over 7 days (baseline at or before 7 days
 *     before that reading) — the dashboard's rule, so week 0 equals the card;
 *   · without: a blank value and why ("Not read this week; last read Aug 3").
 * A tracked account with no usable reading at all gets one blank row saying so.
 */
function buildAudienceRows(db, account, opts = {}) {
  const today = _todayKey(opts);
  const E = _newestSnapshotDay(db, account.id, today);
  if (!E) return [];
  const eN = _dayNum(E);
  const { meta } = _platformMeta(db, account.id);
  const series = _audienceSeries(db, account.id, E);
  const out = [];
  const seenPk = new Set();
  const rowFor = (b, pk, measure) => {
    const windowEnd = _numToDay(eN - b * WEEK_DAYS);
    const windowStart = _numToDay(eN - (b + 1) * WEEK_DAYS);
    const m = meta.get(pk);
    const row = new Array(AUDIENCE_HEADER.length).fill('');
    row[AUDIENCE_COL.Week] = weekWords(windowStart, windowEnd);
    row[AUDIENCE_COL['Week ends']] = windowEnd;
    row[AUDIENCE_COL.Artist] = account.name;
    row[AUDIENCE_COL.Persona] = m ? m.persona : '';
    row[AUDIENCE_COL.Account] = _accountWords(m);
    row[AUDIENCE_COL.Platform] = platformLabel(pk);
    row[AUDIENCE_COL.Measure] = measure ? audience.MEASURES[measure].noun : '';
    row[AUDIENCE_COL['Artist ID']] = account.id;
    row[AUDIENCE_COL['Platform key']] = pk;
    return row;
  };
  for (const s of series) {
    seenPk.add(s.platformKey);
    const pts = s.points;
    if (!pts.length) continue;
    const bucketOf = (d) => Math.floor((eN - _dayNum(d)) / WEEK_DAYS);
    const latestByBucket = new Map();
    for (const p of pts) latestByBucket.set(bucketOf(p.date), p); // ASC → last wins
    const firstBucket = bucketOf(pts[0].date);
    const evidence = audience.approxEvidence(pts);
    for (let b = firstBucket; b >= 0; b--) {
      const row = rowFor(b, s.platformKey, s.measure);
      const p = latestByBucket.get(b);
      if (!p) {
        const windowEndN = eN - b * WEEK_DAYS;
        let last = null;
        let next = null;
        for (const q of pts) {
          const qn = _dayNum(q.date);
          if (qn <= windowEndN - WEEK_DAYS) last = q.date;
          else if (qn > windowEndN && !next) next = q.date;
        }
        row[AUDIENCE_COL['Why blank']] = next
          ? `Not read this week (last read ${fmtDay(last)}; next ${fmtDay(next)})`
          : `Not read since ${fmtDay(last)}`;
        out.push(row);
        continue;
      }
      const approx = audience.approxReadingStep(p.value, p.source, evidence) > 0;
      row[AUDIENCE_COL.Value] = Math.round(p.value);
      row[AUDIENCE_COL['Exact?']] = p.approx ? _exactWords(p.source, true, true) : _exactWords(p.source, approx);
      row[AUDIENCE_COL['As of']] = p.date;
      row[AUDIENCE_COL.Source] = s.measure === 'followers' || s.measure === 'subscribers' || p.source === 'imported'
        ? sourceWords(p.source) : 'not labelled (listener gauge)';
      const ch = audience.markChangeExactness(audience.audienceChange(pts, {
        measure: s.measure, windowDays: AUDIENCE_BASE_MIN_DAYS, baseline: 'at-or-before',
        endDate: p.date, platformKey: s.platformKey,
      }), pts, evidence);
      // markChangeExactness infers rounding for untagged captures only; an end
      // that is a rounded import (approx) makes the change ≈ too (as the dashboard).
      if (ch.ok && !ch.rounded) {
        const approxAt = (end) => !!end && end.source === 'imported'
          && pts.some((q) => q.approx && q.date === end.date && q.value === end.value);
        if (approxAt(ch.from) || approxAt(ch.to)) ch.rounded = true;
      }
      if (ch.ok) {
        row[AUDIENCE_COL['Change over 7 days']] = Math.round(ch.change);
        row[AUDIENCE_COL['Change measured from']] = ch.from.date;
      }
      row[AUDIENCE_COL['About the change']] = _changeWords(ch);
      out.push(row);
    }
  }
  // A tracked account with no usable reading: one honest blank row (week 0).
  for (const [pk, m] of meta.entries()) {
    if (seenPk.has(pk) || !m.enabled) continue;
    const row = rowFor(0, pk, null);
    row[AUDIENCE_COL['Why blank']] = 'No audience reading stored for this account';
    out.push(row);
  }
  // Newest week first; within a week, persona order, then platform, then measure.
  const { personas } = _platformMeta(db, account.id);
  const pIdx = (name) => { const i = personas.indexOf(name); return i < 0 ? 99 : i; };
  const C = AUDIENCE_COL;
  out.sort((a, b) => (a[C['Week ends']] < b[C['Week ends']] ? 1 : a[C['Week ends']] > b[C['Week ends']] ? -1 : 0)
    || pIdx(a[C.Persona]) - pIdx(b[C.Persona])
    || String(a[C.Platform]).localeCompare(String(b[C.Platform]))
    || String(a[C.Measure]).localeCompare(String(b[C.Measure])));
  return out;
}

// ─── Streams by week ─────────────────────────────────────────────────────────

const STREAMS_HEADER = Object.freeze([
  'Week', 'Week ends', 'Artist', 'Service',
  'Streams gained', 'Measured from', 'Measured to', 'Weeks covered',
  'Lifetime streams on this service', 'Lifetime as of', 'Note', 'Why blank',
  'Artist ID', 'Service key',
]);
const STREAMS_COL = Object.freeze(Object.fromEntries(STREAMS_HEADER.map((h, i) => [h, i])));

const PHANTOM_SUFFIX_RE = /\s+-\s+(Single|EP)$/i;

// The artist's stream lanes, built as the Music catalog builds them
// (discography-read-model loadDiscography): youtubemusic aliased to youtube,
// artist-wide Apple drop verdicts, each release normalized on its own
// (running-max clamp; Apple split by basis), one lane per release × service.
// Two catalog hygiene rules are mirrored so no release is counted twice:
// an Apple "X - Single" / "X - EP" phantom folds into its namesake (a service
// the namesake already reads keeps only the namesake's readings), and a
// 'pandora-track:' husk with a populated namesake is left out.
// `futureIgnored` counts readings dated after `today` (a wrong-clock import):
// they are left out and named, never allowed to move the week grid.
function _streamLanes(db, accountId, today) {
  const releases = db.prepare(
    'SELECT id, title, canonical_key, payload_json FROM releases WHERE account_id = ?'
  ).all(accountId);
  const all = _aliasMetricPlatformKeys(db.prepare(`
    SELECT rmp.release_id, rmp.platform_key, rmp.captured_at, rmp.streams,
           rmp.source, rmp.payload_json
      FROM release_metric_points rmp
      JOIN releases r ON r.id = rmp.release_id
     WHERE r.account_id = ?
     ORDER BY rmp.release_id, rmp.captured_at ASC
  `).all(accountId));
  let futureIgnored = 0;
  const rows = [];
  for (const p of all) {
    const d = _day(p.captured_at);
    if (d && d > today) { if (_num(p.streams) != null) futureIgnored += 1; continue; }
    rows.push(p);
  }
  const byRelease = new Map();
  for (const r of releases) byRelease.set(r.id, []);
  for (const p of rows) if (byRelease.has(p.release_id)) byRelease.get(p.release_id).push(p);
  const hasData = (id) => (byRelease.get(id) || []).some((p) => _num(p.streams) != null);
  const isGroupish = (r) => {
    let pj = {};
    try { pj = JSON.parse(r.payload_json || '{}') || {}; } catch (_) { pj = {}; }
    return pj.grouping === 'manual' || (typeof r.canonical_key === 'string' && r.canonical_key.startsWith('group:'));
  };
  // Phantom folds.
  const namesakes = new Map();
  for (const r of releases) {
    if (isGroupish(r) || PHANTOM_SUFFIX_RE.test(String(r.title || ''))) continue;
    const norm = normalizeReleaseTitle(r.title);
    if (!norm) continue;
    if (!namesakes.has(norm)) namesakes.set(norm, []);
    namesakes.get(norm).push(r);
  }
  for (const r of releases) {
    const t = String(r.title || '');
    if (!PHANTOM_SUFFIX_RE.test(t) || isGroupish(r)) continue;
    const cands = namesakes.get(normalizeReleaseTitle(t.replace(PHANTOM_SUFFIX_RE, '')));
    if (!cands || !cands.length) continue;
    const base = cands.find((c) => hasData(c.id)) || cands[0];
    const basePts = byRelease.get(base.id) || [];
    const withReading = new Set(basePts.filter((p) => _num(p.streams) != null).map((p) => p.platform_key));
    const present = new Set(basePts.map((p) => p.platform_key));
    const extra = (byRelease.get(r.id) || []).filter((p) => !withReading.has(p.platform_key)
      && !(present.has(p.platform_key) && _num(p.streams) == null))
      .map((p) => ({ ...p, release_id: base.id }));
    if (extra.length) {
      byRelease.set(base.id, basePts.concat(extra).sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0)));
    }
    byRelease.delete(r.id);
  }
  // Pandora-track husks with a populated non-husk namesake.
  const populatedNonHusk = new Set();
  for (const r of releases) {
    if (!byRelease.has(r.id) || !hasData(r.id)) continue;
    if (!(typeof r.canonical_key === 'string' && r.canonical_key.startsWith('pandora-track:'))) {
      populatedNonHusk.add(normalizeReleaseTitle(r.title));
    }
  }
  for (const r of releases) {
    if (typeof r.canonical_key === 'string' && r.canonical_key.startsWith('pandora-track:')
      && populatedNonHusk.has(normalizeReleaseTitle(r.title))) byRelease.delete(r.id);
  }
  const kept = [];
  for (const pts of byRelease.values()) kept.push(...pts);
  const appleVerdicts = weeklyStreams.appleDropVerdicts(kept);
  const lanes = [];
  for (const [id, pts] of byRelease.entries()) {
    if (!pts.length) continue;
    lanes.push(...weeklyStreams.lanesFromPoints(_normalizeStreams(pts, { appleVerdicts }), id));
  }
  return { lanes, futureIgnored };
}

// Lifetime on one service at a day: the sum of that service's release lanes'
// last reading at or before the day (one unit, one service, never across
// services). null when no lane had been read.
function _lifetimeAt(lanes, platform, dayN) {
  let sum = null;
  let asOf = null;
  for (const lane of lanes) {
    if (lane.platform !== platform) continue;
    let last = null;
    for (const r of lane.readings) { if (_dayNum(r.day) <= dayN) last = r; else break; }
    if (!last) continue;
    sum = (sum == null ? 0 : sum) + last.value;
    if (!asOf || last.day > asOf) asOf = last.day;
  }
  return { sum, asOf };
}

/**
 * buildStreamsRows(db, account, opts?) → { rows, futureIgnored, endDay }
 *
 * One row per week × service, newest week first, from the week the service
 * was first read. The week grid and every figure come from
 * weeklyStreams.weeklyGainHistory over the artist's lanes, ending on the
 * artist's newest capture — the window the Music catalog and Today use.
 * "Streams gained" is that service's like-for-like gain in the week; blank
 * (with the reason) when the service was not read, only joined, changed
 * basis, or rounds its counts (D14: never a 0). No row sums services.
 */
function buildStreamsRows(db, account, opts = {}) {
  const today = _todayKey(opts);
  const { lanes, futureIgnored } = _streamLanes(db, account.id, today);
  const endDay = weeklyStreams.newestDay(lanes);
  if (!endDay) return { rows: [], futureIgnored, endDay: null };
  const buckets = weeklyStreams.weeklyGainHistory(lanes, { windowDays: WEEK_DAYS, endDay });
  const eN = _dayNum(endDay);
  const firstBucketByPlatform = new Map();
  for (const lane of lanes) {
    for (const r of lane.readings) {
      const b = Math.floor((eN - _dayNum(r.day)) / WEEK_DAYS);
      if (b < 0) continue;
      if (!firstBucketByPlatform.has(lane.platform) || b > firstBucketByPlatform.get(lane.platform)) {
        firstBucketByPlatform.set(lane.platform, b);
      }
    }
  }
  const platforms = Array.from(firstBucketByPlatform.keys()).sort((a, b) => platformLabel(a).localeCompare(platformLabel(b)));
  const maxBucket = Math.max(...firstBucketByPlatform.values());
  const rows = [];
  for (let b = 0; b <= maxBucket; b++) {
    const g = buckets.get(b) || null;
    const windowEnd = _numToDay(eN - b * WEEK_DAYS);
    const windowStart = _numToDay(eN - (b + 1) * WEEK_DAYS);
    for (const pk of platforms) {
      if (firstBucketByPlatform.get(pk) < b) continue; // not yet in the capture set
      const row = new Array(STREAMS_HEADER.length).fill('');
      row[STREAMS_COL.Week] = weekWords(windowStart, windowEnd);
      row[STREAMS_COL['Week ends']] = windowEnd;
      row[STREAMS_COL.Artist] = account.name;
      row[STREAMS_COL.Service] = platformLabel(pk);
      row[STREAMS_COL['Artist ID']] = account.id;
      row[STREAMS_COL['Service key']] = pk;
      const life = _lifetimeAt(lanes, pk, _dayNum(windowEnd));
      if (life.sum != null) {
        row[STREAMS_COL['Lifetime streams on this service']] = Math.round(life.sum);
        row[STREAMS_COL['Lifetime as of']] = life.asOf;
      }
      // D14: a service that rounds its counts has no weekly change. Its history
      // entry carries no gain (weekly-streams), so "Streams gained" stays blank
      // (never 0) with the reason; its lifetime stays.
      const found = g ? g.perPlatform.find((x) => x.platform === pk) : null;
      const rounded = !!(found && found.gain == null && found.noGainReason === 'rounded-counts');
      const per = found && !rounded ? found : null;
      const joined = g ? g.joined.filter((x) => x.platform === pk) : [];
      const basis = g ? g.basisChanged.filter((x) => x.platform === pk) : [];
      const pending = g ? g.unconfirmed.filter((x) => x.platform === pk) : [];
      const missing = g ? g.notCaptured.find((x) => x.platform === pk) : null;
      const notes = [];
      const readHere = lanes.filter((l) => l.platform === pk && l.readings.some((r) => {
        const n = _dayNum(r.day);
        return n > eN - (b + 1) * WEEK_DAYS && n <= eN - b * WEEK_DAYS;
      })).length;
      const leftOut = joined.length + basis.length + pending.length;
      if (per && leftOut > 0 && readHere > leftOut) {
        notes.push(`Counts ${readHere - leftOut} of the ${readHere} releases read this week`);
      }
      if (per) {
        row[STREAMS_COL['Streams gained']] = Math.round(per.gain);
        row[STREAMS_COL['Measured from']] = per.fromDate;
        row[STREAMS_COL['Measured to']] = per.toDate;
        row[STREAMS_COL['Weeks covered']] = Math.max(1, per.weeks || 1);
        if (per.weeks > 1) notes.push(`Covers ${per.weeks} weeks (since ${fmtDay(per.fromDate)}): the week before was not read`);
      }
      if (joined.length) {
        notes.push(`${joined.length} release${joined.length === 1 ? '' : 's'} first read this week (from ${fmtDay(joined[0].date, { year: false })}); a first reading is a starting point, not a gain`);
      }
      if (basis.length) {
        const prev = basis.reduce((s, x) => s + (x.previous || 0), 0);
        const now = basis.reduce((s, x) => s + (x.value || 0), 0);
        notes.push(`${platformLabel(pk)} restated its lifetime count on ${fmtDay(basis[0].date, { year: false })} for ${basis.length} release${basis.length === 1 ? '' : 's'} (${_fmtInt(prev)} → ${_fmtInt(now)}); not counted as a gain or a loss`);
      }
      if (pending.length) {
        notes.push(`A lower reading on ${fmtDay(pending[0].date, { year: false })} for ${pending.length} release${pending.length === 1 ? '' : 's'} waits for the next capture to confirm; not counted`);
      }
      if (!per) {
        if (rounded) {
          row[STREAMS_COL['Why blank']] = `${platformLabel(pk)} rounds its counts, so a weekly change is not measurable; its lifetime is a rounded figure`;
        } else if (missing) {
          row[STREAMS_COL['Why blank']] = missing.nextCapture
            ? `Not read this week; these days' streams count in the week the service is next read (${fmtDay(missing.nextCapture)})`
            : `Not read since ${fmtDay(missing.lastCapture)}`;
        } else if (joined.length || basis.length || pending.length) {
          row[STREAMS_COL['Why blank']] = 'No like-for-like reading on both sides of the week (see Note)';
        } else {
          row[STREAMS_COL['Why blank']] = 'No reading on both sides of the week';
        }
      }
      row[STREAMS_COL.Note] = notes.join('; ');
      rows.push(row);
    }
  }
  return { rows, futureIgnored, endDay };
}

// ─── Posts (per-account tables, the "· Posts" view) ──────────────────────────
// One table per platform ACCOUNT (an account_platforms row = a persona ×
// platform), e.g. "MrSynthman · TikTok". SOCIAL bases only (a streaming "post"
// is a release). Views, shares and saves go through the app's capability
// rules, so the sheet is blank exactly where the app shows "—" (AUDIT
// gap2-06: 76 Instagram image posts and 226 untyped Facebook posts of Elias's
// stored a views 0 that the app hides). Likes and comments keep a real 0 and
// leave a missing value blank. Every artist gets this view (gap2-08).
const _SOCIAL_POST_BASES = new Set(['tiktok', 'instagram', 'facebook', 'youtube', 'twitch']);
const _POST_PLATFORM_ORDER = ['tiktok', 'instagram', 'facebook', 'youtube', 'twitch'];

function _postNum(v) { const n = _num(v); return n == null ? null : n; }

function _personaMapForAccount(accountId, opts = {}) {
  if (opts.personaMap) return opts.personaMap;
  const db = opts.db || _v2db();
  if (!db) return { personas: [], byPlatform: {} };
  const { meta, personas } = _platformMeta(db, accountId);
  const byPlatform = {};
  for (const [pk, m] of meta.entries()) if (m.persona) byPlatform[pk] = m.persona;
  return { personas, byPlatform };
}

function buildPostTablesForArtist(accountId, opts = {}) {
  let rows = opts.postRows;
  if (!rows) {
    const db = opts.db || _v2db();
    if (!db) return [];
    rows = db.prepare(`
      SELECT platform_key, base_platform, post_type, caption, title, url,
             published_at, indexed_at, payload_json
        FROM posts
       WHERE account_id = ? AND deleted_at IS NULL
         AND published_at IS NOT NULL AND published_at != ''
       ORDER BY published_at DESC
    `).all(accountId);
  }
  if (!rows.length) return [];
  const { personas, byPlatform } = _personaMapForAccount(accountId, opts);

  const tables = new Map();
  for (const r of rows) {
    const base = String(r.base_platform || '').toLowerCase();
    if (!_SOCIAL_POST_BASES.has(base)) continue;
    const pk = r.platform_key;
    let t = tables.get(pk);
    if (!t) { t = { platformKey: pk, basePlatform: base, persona: byPlatform[pk] || '', posts: [] }; tables.set(pk, t); }
    let pj = {};
    try { pj = JSON.parse(r.payload_json || '{}') || {}; } catch (_) { pj = {}; }
    const url = String(r.url || pj.url || '');
    const cap = {
      base_platform: base,
      post_type: r.post_type || pj.type || '',
      url,
      views: _postNum(pj.views != null ? pj.views : pj.view_count),
      shares: _postNum(pj.shares != null ? pj.shares : pj.share_count),
      saves: _postNum(pj.saves),
    };
    t.posts.push({
      posted_at: String(r.published_at || '').slice(0, 10),
      // "Updated" = when this post's metrics were really re-read
      // (lastEnrichedAt only; indexed_at bumps on every upsert).
      updated_at: String(pj.lastEnrichedAt || '').slice(0, 10),
      type: String(r.post_type || pj.type || ''),
      views: measuredViews(cap),
      likes: _postNum(pj.likes != null ? pj.likes : pj.like_count),
      comments: _postNum(pj.comments != null ? pj.comments : pj.comment_count),
      shares: measuredShares(cap),
      saves: measuredSaves(cap),
      caption: String(r.caption || pj.caption || r.title || '').replace(/\s+/g, ' ').trim().slice(0, 300),
      url,
    });
  }
  const out = Array.from(tables.values());
  for (const t of out) {
    t.posts.sort((a, b) => String(b.posted_at).localeCompare(String(a.posted_at)));
    t.label = `${t.persona ? `${t.persona} · ` : ''}${platformLabel(t.platformKey)}`;
  }
  const platIdx = (t) => { const i = _POST_PLATFORM_ORDER.indexOf(t.basePlatform); return i < 0 ? 99 : i; };
  const personaIdx = (name) => { const i = personas.indexOf(name); return i < 0 ? 99 : i; };
  const compound = (t) => (/_\d+$/.test(t.platformKey) ? 1 : 0);
  out.sort((a, b) => platIdx(a) - platIdx(b) || personaIdx(a.persona) - personaIdx(b.persona)
    || compound(a) - compound(b) || a.platformKey.localeCompare(b.platformKey));
  return out;
}

// ─── Read me ─────────────────────────────────────────────────────────────────

function _readmeRows(generatedAt, artists) {
  return [
    ['About this spreadsheet'],
    [`Written by Fanmetrics on ${generatedAt} from the app's own database. The Audience, Streams and Posts tabs are rebuilt on each sync, so edits made there are replaced. The Run Log only grows, and tabs marked retired are never rewritten.`],
    [`Artists: ${artists.join(', ') || 'none'}.`],
    ['This app writes only the tabs described below and the Run Log. The Followers, Listeners, Streams and Posts tabs and the "<Artist> · Streams" tabs came from an older version of the app: they added figures across platforms into Total columns and wrote 0 for a missing reading. They are no longer updated, and each sync renames them to end in "(retired, not updated)". Nothing in them is deleted.'],
    [''],
    ['Audience by week'],
    ['One row per artist, week, account and measure (followers, subscribers, monthly listeners or listeners). "Value" is the latest reading inside that week and "As of" is its date.'],
    ['"Change over 7 days" compares that reading with the same account\'s reading at least 7 days earlier from the same source ("Change measured from" is its date). A change across a source switch is not measured.'],
    ['"Exact?" says when a reading looks rounded by the platform (≈); a change from a rounded reading is approximate too.'],
    [''],
    ['Streams by week'],
    ['One row per artist, week and streaming service. "Streams gained" counts only songs read on both sides of the week on the same basis. A song or service read for the first time, or a lifetime count the service restated, is named in "Note" and never counted as a gain or a loss.'],
    ['Weeks end on the artist\'s newest capture, the same weeks the app uses.'],
    [''],
    ['<Artist> · Posts'],
    ['One table per social account. A blank cell is a figure the platform does not report for that post type, or one that was not read. It is never a 0.'],
    [''],
    ['Rules'],
    ['No figure is ever added across platforms or services: followers, listeners and plays measure different people in different ways.'],
    ['A blank cell means no reading. "Why blank" says why. A blank is never a zero.'],
    ['Changes describe what moved, not why it moved.'],
  ];
}

// ─── The mirror (all tabs) + the dry-run preview ────────────────────────────

const TAB_NAMES = Object.freeze({
  audience: 'Audience by week',
  streams: 'Streams by week',
  readme: 'Read me',
});

/**
 * buildSheetsMirror(db, opts?) → {
 *   generatedAt, endDays: { [artistId]: { audience, streams } },
 *   tabs: [{ key, name, header, rows, numericCols, signedCols, hideCols }],
 *   postViews: [{ artistId, artistName, tables }],
 *   warnings: string[] }
 *
 * Pure given `db` (no network, no writer). Every artist (archived excluded)
 * is always in the shared tabs, since each sync rewrites them whole; `opts.accountId`
 * narrows only the per-artist posts views.
 */
function buildSheetsMirror(db, opts = {}) {
  if (!db) throw new Error('sheets-sync: the database is not available');
  const today = _todayKey(opts);
  const generatedAt = opts.generatedAt || new Date().toISOString();
  const accounts = _accounts(db);
  const audienceRows = [];
  const streamRows = [];
  const warnings = [];
  const endDays = {};
  for (const account of accounts) {
    const a = buildAudienceRows(db, account, { today });
    const s = buildStreamsRows(db, account, { today });
    audienceRows.push(...a);
    streamRows.push(...s.rows);
    endDays[account.id] = { audience: _newestSnapshotDay(db, account.id, today), streams: s.endDay };
    if (s.futureIgnored) {
      warnings.push(`${account.name}: ${s.futureIgnored} stream reading${s.futureIgnored === 1 ? '' : 's'} dated after ${fmtDay(today)} left out (wrong-clock import)`);
    }
  }
  const aC = AUDIENCE_COL;
  const sC = STREAMS_COL;
  const tabs = [
    {
      key: 'audience', name: TAB_NAMES.audience, header: AUDIENCE_HEADER.slice(), rows: audienceRows,
      numericCols: [aC.Value, aC['Change over 7 days']], signedCols: [aC['Change over 7 days']],
      hideCols: [aC['Artist ID'], aC['Platform key']],
    },
    {
      key: 'streams', name: TAB_NAMES.streams, header: STREAMS_HEADER.slice(), rows: streamRows,
      numericCols: [sC['Streams gained'], sC['Lifetime streams on this service']], signedCols: [sC['Streams gained']],
      hideCols: [sC['Artist ID'], sC['Service key']],
    },
    {
      key: 'readme', name: TAB_NAMES.readme, header: null,
      rows: _readmeRows(generatedAt, accounts.map((a) => a.name)), numericCols: [], signedCols: [], hideCols: [],
    },
  ];
  const postAccounts = opts.accountId ? accounts.filter((a) => a.id === opts.accountId) : accounts;
  const postViews = postAccounts.map((a) => ({
    artistId: a.id, artistName: a.name, tables: buildPostTablesForArtist(a.id, { db }),
  }));
  return { generatedAt, endDays, tabs, postViews, warnings };
}

// Invariant checks over a built mirror (used by the preview and the sync).
// Returns [] when the mirror is safe to publish.
function mirrorProblems(mirror) {
  const problems = [];
  for (const t of mirror.tabs) {
    if (t.header && t.header.some((h) => /\btotals?\b/i.test(String(h)))) problems.push(`${t.name}: a Total column`);
    if (!t.header) continue;
    const vCol = t.key === 'audience' ? AUDIENCE_COL.Value : STREAMS_COL['Streams gained'];
    const whyCol = t.key === 'audience' ? AUDIENCE_COL['Why blank'] : STREAMS_COL['Why blank'];
    t.rows.forEach((r, i) => {
      if (r.length !== t.header.length) problems.push(`${t.name} row ${i + 2}: ${r.length} cells for ${t.header.length} columns`);
      if (r[vCol] === '' && !r[whyCol]) problems.push(`${t.name} row ${i + 2}: blank without a reason`);
      if (t.key === 'audience' && r[vCol] !== '' && !r[AUDIENCE_COL['As of']]) problems.push(`${t.name} row ${i + 2}: a value without its date`);
    });
  }
  return problems;
}

/**
 * previewSheetsSync(db, opts?) → the first-sync dry run.
 *
 * Builds exactly what runSheetsSync would write and returns it WITHOUT any
 * network call: per tab its name, header, row count, blank-row count and the
 * first `sampleRows` rows (default 12; `sampleRows: Infinity` for all), plus
 * the per-artist posts tables, invariant problems and warnings. `ok` is false
 * when a problem would block the sync. Settings › "Sync now" shows this
 * before the first write.
 */
function previewSheetsSync(db, opts = {}) {
  const mirror = buildSheetsMirror(db, opts);
  const n = opts.sampleRows == null ? 12 : opts.sampleRows;
  const problems = mirrorProblems(mirror);
  return {
    ok: problems.length === 0,
    generatedAt: mirror.generatedAt,
    tabs: mirror.tabs.map((t) => {
      const vCol = t.key === 'audience' ? AUDIENCE_COL.Value : t.key === 'streams' ? STREAMS_COL['Streams gained'] : -1;
      return {
        name: t.name,
        header: t.header,
        rowCount: t.rows.length,
        blankRows: vCol < 0 ? 0 : t.rows.filter((r) => r[vCol] === '').length,
        sample: t.rows.slice(0, n),
      };
    }),
    postViews: mirror.postViews.map((v) => ({
      name: `${v.artistName} · Posts`,
      tables: v.tables.length,
      posts: v.tables.reduce((s, t) => s + t.posts.length, 0),
    })),
    endDays: mirror.endDays,
    problems,
    warnings: mirror.warnings,
  };
}

// ─── Sync ────────────────────────────────────────────────────────────────────

// Two concurrent syncs for the same spreadsheet (Sync now + a post-scrape
// auto-sync) are serialized per spreadsheetId in this process; different
// spreadsheets stay independent.
const _spreadsheetSyncLocks = new Map();

function _runSerialized(spreadsheetId, work) {
  const previous = _spreadsheetSyncLocks.get(spreadsheetId) || Promise.resolve();
  const next = previous
    .catch(() => { /* predecessor's failure is its own; we only need it done */ })
    .then(() => work());
  _spreadsheetSyncLocks.set(spreadsheetId, next);
  const clear = () => {
    if (_spreadsheetSyncLocks.get(spreadsheetId) === next) {
      _spreadsheetSyncLocks.delete(spreadsheetId);
    }
  };
  next.then(clear, clear);
  return next;
}

// Fold the shared-tab outcome into one artist's result entry. The entry is ok
// only when BOTH the shared tabs and that artist's posts view were written.
function _artistEntry(view, shared, posts) {
  const errors = [];
  if (!shared.ok) errors.push(`Shared tabs: ${shared.error}`);
  if (!posts.ok) errors.push(`Posts tab not written (${posts.error})`);
  const { ok: _pOk, error: _pErr, ...postFields } = posts;
  return {
    accountId: view.artistId,
    artist: view.artistName,
    ok: errors.length === 0,
    ...(errors.length ? { error: errors.join('; ') } : {}),
    ...postFields,
    shared,
  };
}

/**
 * Rewrite the mirror (all shared tabs + the posts view of `accountId`, or of
 * every artist when it is null). Returns a result array with ONE entry per
 * artist whose posts view this sync wrote (so callers counting `ok` entries
 * count artists):
 *   { accountId, artist, ok, error?, postTables?, posts?, runLog?,
 *     shared: { ok, tabs: [{ name, rows }], retiredLabelled?, error? } }
 * The shared-tab outcome rides on every entry: a failed shared write makes
 * each entry ok:false with the reason, so sheets-sync-state records it. When
 * there is no artist at all, a failed shared write is still returned as one
 * '(shared tabs)' entry so it is never swallowed. Refuses to write when the
 * built mirror fails its invariants (nothing is written).
 * (2026-09-25 optimize-16 w2pre fix round: was one entry per shared tab plus
 * one per artist, which Settings counted as extra artists.)
 */
async function runSheetsSync({ accountId, serviceAccountJsonPath, spreadsheetId, db: dbIn, today } = {}) {
  if (!serviceAccountJsonPath || !spreadsheetId) {
    throw new Error('sheets-sync: serviceAccountJsonPath and spreadsheetId are required');
  }
  return _runSerialized(spreadsheetId, async () => {
    const db = dbIn !== undefined ? dbIn : _v2db();
    if (!db) throw new Error('sheets-sync: the database is not available; nothing was written');
    const mirror = buildSheetsMirror(db, { accountId: accountId || null, today });
    const problems = mirrorProblems(mirror);
    if (problems.length) {
      throw new Error(`sheets-sync: refused to write (${problems.length} problem${problems.length === 1 ? '' : 's'}; first: ${problems[0]})`);
    }
    const w = _writer();
    let shared;
    try {
      const r = await w.syncMirror({ serviceAccountJsonPath, spreadsheetId, tabs: mirror.tabs });
      const tabs = ((r && r.tabs) || mirror.tabs.map((x) => ({ name: x.name, rows: x.rows.length })))
        .map((t) => ({ name: t.name, rows: t.rows }));
      shared = { ok: true, tabs };
      if (r && Array.isArray(r.retiredLabelled)) shared.retiredLabelled = r.retiredLabelled.slice();
      // Old tabs that still carry Totals and written 0s must be labelled as
      // retired; if that failed, the spreadsheet the team sees is not honest.
      if (r && r.retiredError) { shared.ok = false; shared.error = `old tabs could not be labelled as retired (${r.retiredError})`; }
    } catch (err) {
      shared = { ok: false, tabs: [], error: `not written (${err.message})` };
    }
    const results = [];
    for (const v of mirror.postViews) {
      let posts;
      try {
        const r = await w.syncArtistSnapshot({
          serviceAccountJsonPath,
          spreadsheetId,
          snapshot: { artistId: v.artistId, artistName: v.artistName, postTables: v.tables },
        });
        const { ok: _ok, artistName: _n, ...rest } = r || {};
        posts = { ok: true, ...rest };
      } catch (err) {
        posts = { ok: false, error: err.message };
      }
      results.push(_artistEntry(v, shared, posts));
    }
    if (!results.length && !shared.ok) {
      results.push({ accountId: null, artist: '(shared tabs)', ok: false, error: shared.error, shared });
    }
    return results;
  });
}

module.exports = {
  runSheetsSync,
  previewSheetsSync,
  buildSheetsMirror,
  buildAudienceRows,
  buildStreamsRows,
  buildPostTablesForArtist,
  mirrorProblems,
  AUDIENCE_HEADER,
  STREAMS_HEADER,
  TAB_NAMES,
  // The artist's release × service stream lanes (the menu bar measures each
  // service over these; 2026-09-27 optimize-16 W2 integration, u211).
  streamLanes: _streamLanes,
  // Exported for unit tests only.
  __test: { _spreadsheetSyncLocks, platformLabel, sourceWords, weekWords, fmtDay, _streamLanes, _audienceSeries },
};
