'use strict';

// history:preview (README-drop §3): what an import of this file into this account
// would do, day by day. 1.7 night run 2026-10-01.
//
// ONE SOURCE OF NUMBERS. The preview does not estimate: it opens the batch and inserts
// the rows exactly as history:commit would (applyPlan), reads back what landed, and
// rolls the whole transaction back (the undoPreview PREVIEW pattern). The hero, chips
// and Import button therefore count the rows a commit inserts, never a guess.
//
// Per mapped day the file row is ONE of (checked in this order):
//   captured-kept  the app already has a captured reading for that day: it wins (a blank
//                  file cell on a captured day is this too, never "blank in file")
//   after-capture  on or after the account's first live capture: never imported (a
//                  capture gap stays a gap; the file cannot fill the captured era)
//   future         today or later (America/Chicago) on an account with no capture yet:
//                  today's capture has not happened, so the file never pre-empts it
//   kept-earlier   a day an earlier, partly undone import kept (Undo kept it)
//   backfilled     an old backfill row (payload source backfill / workbook-backfill, no
//                  batch): already history, and there is no import to Undo
//   already-imported  another live import already holds that day
//   blank          every mapped number cell is empty or a placeholder ('-', 'n/a'): the
//                  day stays missing, never 0. Only these days make blankRanges.
//   added          lands as a new daily_snapshots row
//   rounded        lands, but some value was a K/M figure or not a whole number (≈)
// plus rows that cannot be read at all (bad date, duplicate day, invalid numbers),
// which are counted, never imported. Nothing lands on or after
// importableBefore = min(first capture day, today); summary.importableThrough is the day
// before it, so the sheet can say "Imports up to Sep 30".
//
// IMPORTED VALUES RANK BELOW EVERY CAPTURE. followers_source is left NULL on imported
// rows (rank 0 in the 039 same-day guard, snapshots.js), so a capture that ever lands
// on an imported day replaces the number. The ≈ mark lives in payload_json.rounded
// per metric instead (BG-5); writing 'rounded' (rank 1) would let an imported K figure
// beat an unlabelled capture, and 'exact' (rank 4) would beat every capture.
//
// THE DECIMAL MARK is proven like the date format: read from the mapped number columns
// only, and when they could read either way (12.345 in a tab file) preview refuses with
// 'decimal-needed' until options.decimal is chosen.
//
//   previewHistory({ path?|buffer?, name?, accountId, platformKey, mapping, options? }, ctx?)
//     -> { ok, existing, batch?, counts: {added, overlapKept, blank, rounded, afterCapture, future,
//          alreadyImported, keptEarlier, backfilled, duplicates, badDates, invalid, notes, notesSkipped},
//          planHash, from, to,
//          blankRanges, skipped: {state|duplicates|notes: [{from, to}]}, firstCaptureDay, importableThrough,
//          metrics, rowsSample: [{day, fileValue, landsAs, state, values}],
//          series: {metric: [{date, value, source: 'import'|'captured', exact?: 'rounded'}]},
//          summary }

const crypto = require('crypto');
const { resolveDb, tx, fail, addDays, nowOf } = require('../../write-models/_local-tx');
const M = require('../../write-models/import-mappings');
const { getBasePlatform } = require('../../db/helpers/platform');
const P = require('./parse');
const { loadFile } = require('./inspect');
const { correctedCol, snapshotsFrom } = require('../../read-models/_effective-snapshots');

const KIND = 'history';
const METRICS = Object.freeze(['followers', 'following', 'total_posts', 'monthly_listeners', 'listeners']);
// THE source label of everything this importer writes: payload_json.source on the
// daily_snapshots rows AND on the Journal notes (one value, F11). It is the label the
// read models already know (account-history-read-model IMPORT_SOURCES 'imported').
const IMPORT_SOURCE = 'imported';
// payload_json.source values that mean "came from a file, not a capture"
// (account-history-read-model IMPORT_SOURCES).
const IMPORT_SOURCES = Object.freeze(['backfill', 'workbook-backfill', IMPORT_SOURCE]);
const SAMPLE_N = 12;

// Which column is the day, which are metrics, which is the note, from a mapping keyed by
// header name (as typed or normalized). Every target at most once; exactly one date.
function _columns(headers, mapping) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) fail('Mapping is required.');
  const keyed = {};
  for (const [k, v] of Object.entries(mapping)) {
    if (v !== null && !M.MAPPING_TARGETS.includes(v)) fail('Each column maps to a metric name, or null to ignore it.');
    keyed[M.normalizeHeader(k)] = v;
  }
  const cols = M.resolveColumns(headers, keyed);
  const by = {};
  for (const c of cols) {
    if (!c.target) continue;
    if (by[c.target] != null) fail('Two columns map to the same metric.');
    by[c.target] = c.index;
  }
  if (by.date == null) fail('Choose the column that holds the date.', 'no-date');
  const metrics = METRICS.filter((m) => by[m] != null);
  if (!metrics.length) fail('Map at least one number column.', 'no-metric');
  if (by.streams != null) fail('Streams are imported from the Streams sheet, not here.');
  return { date: by.date, note: by.note ?? null, metrics: metrics.map((m) => ({ metric: m, index: by[m] })) };
}

function _account(db, accountId, platformKey) {
  if (typeof accountId !== 'string' || !accountId) fail('Choose the artist.');
  if (typeof platformKey !== 'string' || !/^[a-z][a-z0-9]*(_\d+)?$/.test(platformKey)) fail('Choose the account.');
  if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) fail('Artist not found.');
  const known = db.prepare('SELECT 1 FROM account_platforms WHERE account_id = ? AND platform_key = ?').get(accountId, platformKey)
    || db.prepare('SELECT 1 FROM daily_snapshots WHERE account_id = ? AND platform_key = ? LIMIT 1').get(accountId, platformKey);
  if (!known) fail('That artist has no such account.', 'no-account');
}

const IMPORT_SQL = IMPORT_SOURCES.map((s) => `'${s}'`).join(', ');
const _isImportSql = `(json_valid(payload_json) AND COALESCE(json_extract(payload_json, '$.source'), '') IN (${IMPORT_SQL}))`;

/**
 * For read models (F2/F3 adoption): SQL over a daily_snapshots alias.
 *   importedSql(a)  -> 1 when the row came from a file (rank it BELOW every capture)
 *   approxSql(a, correctedCol?) -> 'followers,total_posts' style list of metrics the file
 *                      only knew rounded (a K/M figure or a fraction): mark them ≈, never
 *                      exact. Over snapshotsFrom pass correctedCol(db, a) (or use
 *                      approxSeamSql): a corrected cell holds the owner's typed, exact
 *                      value, so it is never ≈ (N2; the seam drops 'rounded' the same way).
 *   approxSeamSql(db, a) -> approxSql(a, correctedCol(db, a)), paired with snapshotsFrom(db, a)
 */
const _ident = (x) => { if (!/^[A-Za-z_][\w]*(\.[A-Za-z_]\w*)?$/.test(String(x)) || /^null$/i.test(String(x))) throw new Error('Not a column name.'); return x; };
const _approx = (a, correctedCol) => (_ident(a), correctedCol && correctedCol !== 'NULL' && _ident(correctedCol), `(CASE WHEN json_valid(${a}.payload_json) AND json_type(${a}.payload_json, '$.rounded') = 'object'
      THEN (SELECT group_concat(key) FROM json_each(${a}.payload_json, '$.rounded') WHERE value${correctedCol && correctedCol !== 'NULL'
    ? ` AND instr(',' || COALESCE(${correctedCol}, '') || ',', ',' || key || ',') = 0` : ''}) END)`);
const IMPORT_PROVENANCE = Object.freeze({
  source: IMPORT_SOURCE,
  importedSql: (a = 'daily_snapshots') => `(json_valid(${_ident(a)}.payload_json) AND COALESCE(json_extract(${a}.payload_json, '$.source'), '') IN (${IMPORT_SQL}))`,
  approxSql: (a = 'daily_snapshots', correctedCol = null) => _approx(a, correctedCol),
  approxSeamSql: (db, a = 'daily_snapshots') => _approx(a, correctedCol(db, a)),
  // Can this DB tell an import apart at all? (A hand-built test schema may lack
  // daily_snapshots.payload_json; every migrated DB has it.)
  available: (db) => {
    try { return !!db.prepare("SELECT 1 FROM pragma_table_info('daily_snapshots') WHERE name = 'payload_json'").get(); } catch (_) { return false; }
  },
});

// The account-history convention (account-history-read-model _ctDay): a day is the
// America/Chicago calendar day; a bare date or a midnight-UTC stamp is already a day.
const _ctFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });
function ctDay(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  if (/T00:00(:00(\.0+)?)?Z$/.test(s)) return s.slice(0, 10);
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? _ctFmt.format(new Date(ms)) : null;
}

/**
 * The first day the account has a live (not imported) reading, or null. The SAME
 * definition as account-history-read-model _snapshotStats firstLiveDay (the CT day of
 * the earliest live scraped_at), so the import sheet and the history panel agree on
 * when capture started; MIN(snapshot_date) only for a legacy row with no scraped_at.
 */
function firstCaptureDay(db, accountId, platformKey) {
  const r = db.prepare(`SELECT MIN(scraped_at) AS at, MIN(snapshot_date) AS d FROM daily_snapshots
                         WHERE account_id = ? AND platform_key = ? AND NOT ${_isImportSql}`).get(accountId, platformKey);
  if (!r) return null;
  return ctDay(r.at) || r.d || null;
}

/**
 * Pure-ish: read the table into classified day rows. Reads daily_snapshots, writes
 * nothing. `rows` are the daily_snapshots rows applyPlan inserts; `notes` the Journal notes.
 */
function buildPlan(db, table, { accountId, platformKey, mapping, options = {} }, ctx = {}) {
  _account(db, accountId, platformKey);
  const cols = _columns(table.headers, mapping);
  P.checkMultiline(table, cols); // a newline inside the date or a count: a stray quote (N1)
  let decimal = options.decimal || null;
  if (decimal && decimal !== '.' && decimal !== ',') fail('The decimal mark is "." or ",".');
  if (!decimal) {
    const cells = [];
    for (const r of table.rows) for (const { index } of cols.metrics) cells.push(r[index]);
    const dd = P.detectDecimal(cells, { separator: table.separator, format: table.format });
    if (!dd.proven) fail('Choose how the numbers are written: the file does not say whether 1,234 is one thousand or one point two.', 'decimal-needed');
    decimal = dd.mark;
  }
  let fmt = options.dateFormat || null;
  if (fmt && !M.DATE_FORMATS.includes(fmt)) fail('Unknown date format.');
  if (!fmt) {
    // The owner mapped this column as the date, so bare Excel serial days are read too
    // (proven only when its header says date; otherwise the sheet asks).
    const df = P.detectDateFormat(table.rows.map((r) => r[cols.date]), { header: table.headers[cols.date], allowSerial: true });
    if (!df) fail('The date column could not be read as dates.', 'bad-dates');
    if (!df.proven) fail('Choose how the dates are written: the file does not say whether 03/04 is March 4 or April 3.', 'date-format-needed');
    fmt = df.fmt;
  }
  P.checkMultiline(table, cols, fmt); // a "note" whose extra lines are dated rows (N1)
  const firstLive = firstCaptureDay(db, accountId, platformKey);
  const today = ctDay(nowOf(ctx));
  const before = firstLive && firstLive < today ? firstLive : today; // exclusive upper bound
  const have = new Map();
  // A captured day's kept value is shown in the preview: read through the corrections seam.
  for (const r of db.prepare(`SELECT snapshot_date, followers, following, total_posts, monthly_listeners, listeners,
                                     ${_isImportSql} AS imported,
                                     CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.batchId') END AS batch_id
                                FROM ${snapshotsFrom(db)} WHERE account_id = ? AND platform_key = ?`).all(accountId, platformKey)) {
    have.set(r.snapshot_date, r);
  }
  // Batches Undo only partly removed: their surviving days are "kept from the earlier import".
  const partly = new Set(db.prepare('SELECT id FROM import_batches WHERE partial_undo_at IS NOT NULL AND undone_at IS NULL').all().map((b) => b.id));
  // The Journal's dated notes for this artist, so re-dropping an updated copy of the same
  // sheet adds only the new notes, never a second copy of each old one (any source).
  const haveNotes = new Set();
  if (cols.note != null) {
    for (const n of db.prepare(`SELECT scope_ref, body FROM journal_notes
                                 WHERE account_id = ? AND scope_type = 'date' AND deleted_at IS NULL`).all(accountId)) {
      haveNotes.add(`${n.scope_ref}\u0000${String(n.body).trim()}`);
    }
  }
  const counts = { added: 0, overlapKept: 0, blank: 0, rounded: 0, afterCapture: 0, future: 0, alreadyImported: 0, keptEarlier: 0, backfilled: 0, duplicates: 0, badDates: 0, invalid: 0, notes: 0, notesSkipped: 0 };
  const days = [];
  const seen = new Set();
  const dupDays = [];
  const notes = [];
  const noteSkipDays = [];
  for (const r of table.rows) {
    const noteText = cols.note != null ? String(r[cols.note] || '').trim().slice(0, 4000) : '';
    const day = P.parseDay(r[cols.date], fmt);
    if (!day) { counts.badDates += 1; if (noteText) counts.notesSkipped += 1; continue; }
    if (seen.has(day)) { counts.duplicates += 1; dupDays.push(day); if (noteText) { counts.notesSkipped += 1; noteSkipDays.push(day); } continue; }
    seen.add(day);
    // A dated note is the owner's own words: kept on a captured day too, never dated ahead,
    // never twice. Every note that does not land is counted (notesSkipped, skipped.notes).
    if (noteText) {
      if (day < today && !haveNotes.has(`${day}\u0000${noteText}`)) notes.push({ day, body: noteText });
      else { counts.notesSkipped += 1; noteSkipDays.push(day); }
    }
    const values = {};
    let any = false;
    let bad = false;
    let rounded = false;
    for (const { metric, index } of cols.metrics) {
      const raw = r[index] ?? '';
      const c = P.parseCount(raw, decimal);
      if (c === null) { bad = true; values[metric] = { file: raw, landsAs: null, rounded: false, invalid: true }; continue; }
      if (c.value !== null) any = true;
      if (c.rounded) rounded = true;
      values[metric] = { file: raw, landsAs: c.value, rounded: c.rounded };
    }
    let state;
    const prior = have.get(day);
    if (prior && !prior.imported) state = 'captured-kept';
    else if (firstLive && day >= firstLive) state = 'after-capture';
    else if (day >= today) state = 'future';
    else if (prior && prior.batch_id == null) state = 'backfilled'; // an old backfill: no batch, no Undo
    else if (prior) state = partly.has(prior.batch_id) ? 'kept-earlier' : 'already-imported';
    else if (!any) state = bad ? 'invalid' : 'blank';
    else state = rounded ? 'rounded' : 'added';
    if (bad && state !== 'invalid') counts.invalid += 1;
    if (state === 'captured-kept') for (const { metric } of cols.metrics) values[metric].kept = prior[metric] ?? null;
    days.push({ day, state, values });
  }
  days.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  dupDays.sort();
  noteSkipDays.sort();
  return { cols, fmt, decimal, firstLive, today, before, days, dupDays, notes, noteSkipDays, counts, metrics: cols.metrics.map((m) => m.metric) };
}

/**
 * A fingerprint of exactly what a commit of this plan would do: every day's state and
 * landing values, every note, the file. Preview returns it; commit refuses with
 * 'plan-changed' when its own plan differs (a capture landed in between), so the counts
 * the owner approved are the ones the commit performs.
 */
function planHash(plan, fileSha) {
  const days = plan.days.map((d) => [d.day, d.state, plan.metrics.map((m) => (d.values[m] ? d.values[m].landsAs : null))]);
  return crypto.createHash('sha256')
    .update(JSON.stringify([fileSha || null, plan.fmt, plan.decimal, plan.metrics, days, plan.notes.map((n) => [n.day, n.body])]))
    .digest('hex');
}

function _snapshotRow(accountId, platformKey, batchId, d, metrics) {
  const row = {
    account_id: accountId, platform_key: platformKey, base_platform: getBasePlatform(platformKey),
    snapshot_date: d.day, scraped_at: `${d.day}T12:00:00.000Z`,
  };
  const rounded = {};
  for (const m of metrics) {
    const v = d.values[m];
    row[m] = v && !v.invalid ? v.landsAs : null;
    if (v && v.rounded && v.landsAs != null) rounded[m] = true;
  }
  // followers_source stays NULL: an imported number ranks below every capture (header).
  const payload = { source: IMPORT_SOURCE, batchId };
  if (Object.keys(rounded).length) payload.rounded = rounded;
  row.payload_json = JSON.stringify(payload);
  return row;
}

// Consecutive days as ranges (Nov 1 - Nov 12): the "blank in file" band, and where the
// skipped days are. Capped so a file of scattered bad rows cannot bloat summary_json.
const RANGES_CAP = 200;
function _ranges(days) {
  const out = [];
  for (const d of days) {
    const last = out[out.length - 1];
    if (last && (last.to === d || addDays(last.to, 1) === d)) last.to = d;
    else if (out.length < RANGES_CAP) out.push({ from: d, to: d });
    else break;
  }
  return out;
}

// Non-landing states -> where their days are (summary.skipped).
const SKIPPED = Object.freeze({ 'after-capture': 'afterCapture', future: 'future', 'already-imported': 'alreadyImported', 'kept-earlier': 'keptEarlier', backfilled: 'backfilled', invalid: 'invalid' });

/**
 * Insert the plan's rows for a batch and record them (chunked at MAX_ROWS_PER_CALL),
 * then the Journal notes, one insertAndRecord each. Returns what actually landed.
 * Runs inside the caller's transaction.
 */
function applyPlan(db, plan, { batchId, accountId, platformKey, now }, ctx) {
  const landing = plan.days.filter((d) => d.state === 'added' || d.state === 'rounded');
  const rows = landing.map((d) => _snapshotRow(accountId, platformKey, batchId, d, plan.metrics));
  const landed = new Set();
  for (let i = 0; i < rows.length; i += M.MAX_ROWS_PER_CALL) {
    const chunk = rows.slice(i, i + M.MAX_ROWS_PER_CALL);
    M.insertRowsAndRecord({ batchId, table: 'daily_snapshots', rows: chunk }, ctx);
  }
  for (const r of db.prepare(`SELECT row_json FROM import_batch_rows WHERE batch_id = ? AND table_name = 'daily_snapshots'`).all(batchId)) {
    landed.add(Object.fromEntries(JSON.parse(r.row_json)).snapshot_date);
  }
  let notes = 0;
  for (const n of plan.notes) {
    const res = M.insertAndRecord({ batchId, table: 'journal_notes', row: {
      id: crypto.randomUUID(), account_id: accountId, scope_type: 'date', scope_ref: n.day, body: n.body,
      pinned: 0, created_at: now, updated_at: now,
      payload_json: JSON.stringify({ source: IMPORT_SOURCE, importId: batchId, origin: 'import' }),
    } }, ctx);
    if (res.inserted) notes += 1;
  }
  return { landed, notes };
}

/** Counts, ranges, sample and series from the plan and what actually landed. */
function summarize(db, plan, { accountId, platformKey }, landed, notes) {
  const c = { ...plan.counts, notes };
  for (const d of plan.days) {
    if (d.state === 'added' || d.state === 'rounded') {
      // A row the insert skipped (a capture raced in) did not land: it is not "added".
      if (!landed || landed.has(d.day)) { c.added += 1; if (d.state === 'rounded') c.rounded += 1; } else c.overlapKept += 1;
    } else if (d.state === 'captured-kept') c.overlapKept += 1;
    else if (d.state === 'blank') c.blank += 1;
    else if (SKIPPED[d.state]) c[SKIPPED[d.state]] += 1;
  }
  const skipped = {};
  for (const [state, key] of Object.entries(SKIPPED)) {
    const r = _ranges(plan.days.filter((d) => d.state === state).map((d) => d.day));
    if (r.length) skipped[key] = r;
  }
  if (plan.dupDays.length) skipped.duplicates = _ranges(plan.dupDays);
  if (plan.noteSkipDays.length) skipped.notes = _ranges(plan.noteSkipDays);
  const importableThrough = addDays(plan.before, -1);
  const added = plan.days.filter((d) => (d.state === 'added' || d.state === 'rounded') && (!landed || landed.has(d.day)));
  const blankRanges = _ranges(plan.days.filter((d) => d.state === 'blank').map((d) => d.day));
  const lead = plan.metrics[0];
  const pick = [];
  const states = new Set();
  for (const d of plan.days) if (!states.has(d.state)) { states.add(d.state); pick.push(d); }
  for (const d of plan.days) { if (pick.length >= SAMPLE_N) break; if (!pick.includes(d)) pick.push(d); }
  pick.sort((a, b) => (a.day < b.day ? -1 : 1));
  const rowsSample = pick.slice(0, Math.max(SAMPLE_N, states.size)).map((d) => ({
    day: d.day, state: d.state, fileValue: d.values[lead].file,
    landsAs: d.state === 'captured-kept' ? d.values[lead].kept : (d.state === 'added' || d.state === 'rounded') ? d.values[lead].landsAs : null,
    values: d.values,
  }));
  const series = {};
  // The captured line prints the numbers the rest of the app shows: corrections applied.
  const captured = db.prepare(`SELECT snapshot_date, ${plan.metrics.join(', ')} FROM ${snapshotsFrom(db)}
                                WHERE account_id = ? AND platform_key = ? AND NOT ${_isImportSql}
                                ORDER BY snapshot_date`).all(accountId, platformKey);
  for (const m of plan.metrics) {
    const pts = added.filter((d) => d.values[m] && d.values[m].landsAs != null)
      .map((d) => ({ date: d.day, value: d.values[m].landsAs, source: 'import', ...(d.values[m].rounded ? { exact: 'rounded' } : {}) }));
    for (const r of captured) if (r[m] != null) pts.push({ date: r.snapshot_date, value: r[m], source: 'captured' });
    pts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    series[m] = pts;
  }
  const summary = {
    platformKey, from: added.length ? added[0].day : null, to: added.length ? added[added.length - 1].day : null,
    added: c.added, overlapKept: c.overlapKept, blank: c.blank, blankRanges, rounded: c.rounded,
    afterCapture: c.afterCapture, future: c.future, keptEarlier: c.keptEarlier, backfilled: c.backfilled, skipped, notes, notesSkipped: c.notesSkipped, metrics: plan.metrics,
    dateFormat: plan.fmt, decimal: plan.decimal, firstCaptureDay: plan.firstLive, importableThrough,
  };
  return { counts: c, from: summary.from, to: summary.to, blankRanges, skipped, firstCaptureDay: plan.firstLive, importableThrough, metrics: plan.metrics, rowsSample, series, summary };
}

const PREVIEW = Symbol('history-preview');

function previewHistory(args = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const file = loadFile(args);
  const options = args.options || {};
  const table = P.readTable(file.buf, { name: file.name, sheet: options.sheet ?? null, separator: options.separator ?? null });
  const plan = buildPlan(db, table, { accountId: args.accountId, platformKey: args.platformKey, mapping: args.mapping, options }, ctx);
  let out = null;
  try {
    tx(db, () => {
      const b = M.createBatch({ kind: KIND, accountId: args.accountId, platformKey: args.platformKey, fileSha: file.fileSha, sourceName: file.name }, ctx);
      if (b.existing) {
        out = { existing: true, batch: b.batch || M.getBatch({ batchId: b.id }, ctx), ...summarize(db, plan, args, null, 0) };
      } else {
        const got = applyPlan(db, plan, { batchId: b.id, accountId: args.accountId, platformKey: args.platformKey, now: nowOf(ctx) }, ctx);
        out = { existing: false, ...summarize(db, plan, args, got.landed, got.notes) };
      }
      throw PREVIEW;
    });
  } catch (e) { if (e !== PREVIEW) throw e; }
  return { ok: true, fileSha: file.fileSha, sourceName: file.name, dateFormat: plan.fmt, decimal: plan.decimal, planHash: planHash(plan, file.fileSha), ...out };
}

module.exports = { previewHistory, buildPlan, applyPlan, summarize, planHash, firstCaptureDay, ctDay, KIND, METRICS, IMPORT_SOURCE, IMPORT_SOURCES, IMPORT_PROVENANCE };
