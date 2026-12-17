#!/usr/bin/env node
// amazon-lifetime-drop-report.mjs — READ-ONLY. NEVER WRITES.
//
// Lists every release_metric_points row, on ANY platform, whose lifetime
// (cumulative `streams`) reading is LOWER than an earlier reading for the same
// release + platform. A lifetime total cannot fall, so each such row is a bad
// reading (NUMBERS-17: Amazon stored a 7-day / album-slice figure under
// streamsBasis "lifetime" — e.g. Elias Thorne "September" 45 → 2).
//
// It prints a PROPOSED repair (null out the bad reading) as a dry run only.
// The SQL is printed, never executed; the database is opened read-only.
//
// Usage:
//   node scripts/amazon-lifetime-drop-report.mjs [--db <path>] [--platform amazon]
//        [--limit 15] [--json] [--sql] [--sqlite3-cli]
//
//   --sqlite3-cli  read through `sqlite3 -readonly -json` instead of node:sqlite
//                  (use when the app is running and the safe opener refuses).
//   --sql          print the full dry-run repair SQL (otherwise a sample).

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] != null ? args[i + 1] : fallback;
};

const DB_PATH = opt('--db', join(homedir(),
  'Library/Application Support/fanmetrics/fanmetrics.sqlite'));
const PLATFORM = opt('--platform', null);
const LIMIT = Math.max(1, Number(opt('--limit', 15)) || 15);

const SQL = `
  SELECT p.id, p.release_id, p.platform_key, p.captured_at, p.streams, p.source,
         json_extract(p.payload_json, '$.streamsBasis') AS basis,
         json_extract(p.payload_json, '$.last7dStreams') AS last7d,
         r.title, r.account_id, a.name AS account_name
    FROM release_metric_points p
    JOIN releases r ON r.id = p.release_id
    LEFT JOIN accounts a ON a.id = r.account_id
   WHERE p.streams IS NOT NULL
   ORDER BY p.platform_key, p.release_id, p.captured_at, p.id`;

async function readRows() {
  if (!existsSync(DB_PATH)) throw new Error(`Database not found: ${DB_PATH}`);
  if (flag('--sqlite3-cli')) {
    const out = execFileSync('sqlite3', ['-readonly', '-json', DB_PATH, SQL], {
      encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    });
    return out.trim() ? JSON.parse(out) : [];
  }
  const { openSafeDatabase } = await import('./lib/safe-db-open.mjs');
  const db = openSafeDatabase(DB_PATH); // read-only handle
  try { return db.prepare(SQL).all(); } finally { db.close(); }
}

function findDrops(rows) {
  const drops = [];
  const series = new Map();
  for (const r of rows) {
    if (PLATFORM && r.platform_key !== PLATFORM) continue;
    const key = `${r.release_id}|${r.platform_key}`;
    if (!series.has(key)) series.set(key, []);
    series.get(key).push(r);
  }
  for (const list of series.values()) {
    let peak = null; // highest earlier reading
    const local = [];
    for (const r of list) {
      const v = Number(r.streams);
      if (peak && v < Number(peak.streams)) {
        local.push({
          id: r.id,
          platform: r.platform_key,
          account: r.account_name || r.account_id,
          title: r.title,
          capturedAt: r.captured_at,
          streams: v,
          basis: r.basis,
          last7d: r.last7d,
          source: r.source,
          earlierPeak: Number(peak.streams),
          earlierPeakAt: peak.captured_at,
          earlierPeakId: peak.id,
          drop: Number(peak.streams) - v,
          equalsLast7d: r.last7d != null && Number(r.last7d) === v,
        });
      }
      if (!peak || v >= Number(peak.streams)) peak = r;
    }
    // Which side is wrong? When a peak is NEVER re-reached and at least two
    // later readings sit below it, the peak itself is the likely outlier — the
    // repair then targets the peak row, not the readings after it.
    const belowByPeak = new Map();
    for (const d of local) belowByPeak.set(d.earlierPeakId, (belowByPeak.get(d.earlierPeakId) || 0) + 1);
    const reReached = (peakId, peakValue) => {
      const at = list.findIndex((r) => r.id === peakId);
      return list.slice(at + 1).some((r) => Number(r.streams) >= peakValue);
    };
    for (const d of local) {
      d.repairTarget = (belowByPeak.get(d.earlierPeakId) >= 2 && !reReached(d.earlierPeakId, d.earlierPeak))
        ? 'earlier_peak' : 'this_reading';
      drops.push(d);
    }
  }
  return drops;
}

function summarize(drops) {
  const byPlatform = {};
  for (const d of drops) {
    const s = byPlatform[d.platform] || (byPlatform[d.platform] = {
      drops: 0, releases: new Set(), equalsLast7d: 0, lifetimeBasis: 0, worstDrop: 0, peakSuspect: 0,
    });
    if (d.repairTarget === 'earlier_peak') s.peakSuspect += 1;
    s.drops += 1;
    s.releases.add(`${d.account}|${d.title}`);
    if (d.equalsLast7d) s.equalsLast7d += 1;
    if (d.basis === 'lifetime') s.lifetimeBasis += 1;
    s.worstDrop = Math.max(s.worstDrop, d.drop);
  }
  return Object.fromEntries(Object.entries(byPlatform).map(([k, s]) => [k, {
    drops: s.drops, releases: s.releases.size, equalsLast7d: s.equalsLast7d,
    lifetimeBasis: s.lifetimeBasis, worstDrop: s.worstDrop, peakSuspect: s.peakSuspect,
  }]));
}

function repairSql(drops) {
  // DRY RUN ONLY — printed, never executed. One statement per target row.
  const seen = new Set();
  const out = [];
  for (const d of drops) {
    const peak = d.repairTarget === 'earlier_peak';
    const id = peak ? d.earlierPeakId : d.id;
    const val = peak ? d.earlierPeak : d.streams;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(`UPDATE release_metric_points SET streams = NULL WHERE id = ${Number(id)} AND streams = ${Number(val)}; `
      + `-- ${d.platform} ${String(d.title).replace(/\s+/g, ' ')}: `
      + (peak
        ? `peak ${d.earlierPeak} (${d.earlierPeakAt}) never re-reached; later readings sit below it`
        : `${d.capturedAt} ${d.streams} < earlier ${d.earlierPeak} (${d.earlierPeakAt})`));
  }
  return out;
}

const rows = await readRows();
const drops = findDrops(rows);
const summary = summarize(drops);
const worst = drops.slice().sort((a, b) => b.drop - a.drop || b.earlierPeak - a.earlierPeak).slice(0, LIMIT);

if (flag('--json')) {
  process.stdout.write(JSON.stringify({ db: DB_PATH, rowsScanned: rows.length, summary, drops,
    proposedRepairDryRun: repairSql(drops) }, null, 2) + '\n');
} else {
  console.log(`Lifetime drop report (READ-ONLY) — ${DB_PATH}`);
  console.log(`Rows with a cumulative streams reading scanned: ${rows.length}`);
  console.log(`Readings lower than an earlier reading (same release + platform): ${drops.length}\n`);
  console.log('platform        drops  releases  =last7d  basis=lifetime  worst drop  peak-suspect');
  for (const [p, s] of Object.entries(summary).sort((a, b) => b[1].drops - a[1].drops)) {
    console.log(`${p.padEnd(15)} ${String(s.drops).padStart(5)}  ${String(s.releases).padStart(8)}  `
      + `${String(s.equalsLast7d).padStart(7)}  ${String(s.lifetimeBasis).padStart(14)}  ${String(s.worstDrop).padStart(10)}  `
      + `${String(s.peakSuspect).padStart(12)}`);
  }
  console.log(`\nWorst ${worst.length} by size of drop:`);
  for (const d of worst) {
    console.log(`  [${d.platform}] ${d.account} — "${d.title}" ${d.capturedAt}: ${d.streams} `
      + `(earlier ${d.earlierPeak} on ${d.earlierPeakAt}; −${d.drop})`
      + `${d.basis ? ` basis=${d.basis}` : ''}${d.equalsLast7d ? ' =last7d' : ''} row#${d.id}`
      + `${d.repairTarget === 'earlier_peak' ? ' [peak suspect]' : ''}`);
  }
  const focus = drops.filter((d) => d.platform === 'amazon');
  if (focus.length && !PLATFORM) {
    console.log(`\nAmazon (all ${focus.length}):`);
    for (const d of focus) {
      console.log(`  ${d.account} — "${d.title}" ${d.capturedAt}: ${d.streams} (earlier ${d.earlierPeak} on `
        + `${d.earlierPeakAt}) last7d=${d.last7d ?? '—'}${d.equalsLast7d ? ' =last7d' : ''} target=${d.repairTarget}`);
    }
  }
  const sql = repairSql(drops);
  console.log(`\nProposed repair — DRY RUN, NOT APPLIED (${sql.length} statements):`);
  for (const line of (flag('--sql') ? sql : sql.slice(0, 5))) console.log(`  ${line}`);
  if (!flag('--sql') && sql.length > 5) console.log(`  … ${sql.length - 5} more (pass --sql to print all)`);
  console.log('\nRepair target: the lower reading, unless the earlier peak is never re-reached and two or'
    + ' more later readings sit below it ("peak suspect") — then the peak row is the proposed target.');
}
