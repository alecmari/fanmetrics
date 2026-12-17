'use strict';

// PLAN-TEAM-SYNC §5.3b item 4: a receiver applies the heads of one owner-tool
// bundle (a change_id closure) TOGETHER, in ONE local SQLite transaction, or
// none of them. Local only: the caller (service-receiver) downloads, checks
// the sha256 and signature of every object and decides which heads belong.
//
// node:sqlite cannot ATTACH or DETACH inside a transaction, and the per-edition
// appliers read their edition from the schema `ed`. So, BEFORE BEGIN:
//   - a scratch database is attached as `bstage` (ATTACH ''), and every edition
//     of the bundle is copied into it (attached alone as `bsrc`, its tables
//     copied as "e<i>__<table>" with their rowids, then detached);
//   - a second scratch database is attached as `ed`.
// Then, with foreign keys off, ONE transaction:
//   1. the service refs of every artist a base edition replaces are snapshot
//      (snapshotServiceRefs) before any row moves;
//   2. base editions, in the order given, each in its own SAVEPOINT (its tables
//      restaged into `ed` from `bstage`); a base refused E_EDITION_COLLISION is
//      retried after the others (a merge whose target sorts before its source
//      clashes until the source has let go of the moved rows), until a round
//      makes no progress;
//   3. the service editions (each in its own SAVEPOINT);
//   4. the stored release refs of every touched artist re-ensured
//      (reEnsureStoredRefs with the snapshot) - releases only a service edition
//      brought come back, service rows follow a re-keyed release;
//   4b. service rows that belonged to a touched artist BEFORE the bundle and
//      whose release is now gone from this Mac are dropped (review 5 F2): every
//      partition this Mac may see was in the closure, so a release that left
//      without arriving anywhere moved to an artist hidden from this member
//      (artist_access restrict). Its rows leave with it: the member simply stops
//      seeing them; nothing is held and no reference breaks;
//   5. ONE foreign_key_check over every table the bundle may have touched;
//   6. COMMIT. Any refusal anywhere: ROLLBACK, nothing changed.
// No await between BEGIN and COMMIT: nothing else can write in between.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const reg = require('./edition-tables');
const build = require('./edition-build');
const ea = require('./edition-apply');
const sa = require('./service-edition-apply');
const shrinkPolicy = require('./shrink-policy');

const { readOnlyUri, sqlString, tableExists, qualifyRule } = build._internal;

function refusal(code, message, extra) {
  return { ok: false, code, message, ...(extra || {}) };
}

function qid(name) { return `"${String(name).replace(/"/g, '""')}"`; }

// `CREATE TABLE <name> (...)` -> `CREATE TABLE <schema>.<newName> (...)`.
const CREATE_RE = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)/i;
function retarget(sql, schema, newName) {
  if (!CREATE_RE.test(sql)) throw Object.assign(new Error(`unexpected table definition: ${String(sql).slice(0, 60)}`), { code: 'E_EDITION_FORMAT' });
  return sql.replace(CREATE_RE, `CREATE TABLE ${schema}.${qid(newName)}`);
}
const withoutRowid = (sql) => /\bWITHOUT\s+ROWID\s*$/i.test(String(sql).trim().replace(/;$/, ''));

function cols(db, schema, table) {
  return db.prepare(`PRAGMA ${schema}.table_info(${qid(table)})`).all().map((c) => c.name);
}

// Copy one edition file into bstage (outside any transaction). -> [{ name, sql }]
function stageFile(db, file, i) {
  db.exec(`ATTACH DATABASE ${sqlString(readOnlyUri(file))} AS bsrc`);
  try {
    const tables = db.prepare("SELECT name, sql FROM bsrc.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map((r) => ({ name: r.name, sql: r.sql }));
    for (const t of tables) {
      const staged = `e${i}__${t.name}`;
      db.exec(retarget(t.sql, 'bstage', staged));
      const list = cols(db, 'bsrc', t.name).map(qid).join(', ');
      if (withoutRowid(t.sql)) db.exec(`INSERT INTO bstage.${qid(staged)} (${list}) SELECT ${list} FROM bsrc.${qid(t.name)}`);
      else db.exec(`INSERT INTO bstage.${qid(staged)} (rowid, ${list}) SELECT rowid, ${list} FROM bsrc.${qid(t.name)} ORDER BY rowid`);
    }
    return tables;
  } finally {
    db.exec('DETACH DATABASE bsrc');
  }
}

// Inside the transaction: make `ed` hold exactly edition i.
function restage(db, i, tables) {
  for (const r of db.prepare("SELECT name FROM ed.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    db.exec(`DROP TABLE ed.${qid(r.name)}`);
  }
  for (const t of tables) {
    db.exec(retarget(t.sql, 'ed', t.name));
    const staged = `e${i}__${t.name}`;
    const list = cols(db, 'ed', t.name).map(qid).join(', ');
    if (withoutRowid(t.sql)) db.exec(`INSERT INTO ed.${qid(t.name)} (${list}) SELECT ${list} FROM bstage.${qid(staged)}`);
    else db.exec(`INSERT INTO ed.${qid(t.name)} (rowid, ${list}) SELECT rowid, ${list} FROM bstage.${qid(staged)} ORDER BY rowid`);
  }
}

// Release-keyed service rows of `accounts` (before any row moves):
// Map table -> Map rowid -> release_id.
function releaseRowsOf(db, accounts) {
  const out = new Map();
  for (const svc of reg.SERVICES) {
    for (const t of reg.serviceTablesFor(svc)) {
      if (out.has(t) || !tableExists(db, 'main', t) || !cols(db, 'main', t).includes('release_id')) continue;
      const rule = qualifyRule(reg.partitionRule(t).svcSql, 'main');
      const m = new Map();
      const sel = db.prepare(`SELECT rowid AS rid, release_id FROM main.${qid(t)} WHERE release_id IS NOT NULL AND rowid IN (SELECT row_id FROM (${rule}) WHERE account_id = ? AND svc IS NOT NULL)`);
      for (const acc of accounts) for (const r of sel.all(acc)) m.set(String(r.rid), r.release_id);
      out.set(t, m);
    }
  }
  return out;
}

// 4b: rows listed in `before` whose release is gone now -> deleted. -> count.
function dropRowsOfHiddenReleases(db, before) {
  let n = 0;
  for (const [t, m] of before) {
    if (!m.size) continue;
    const del = db.prepare(`DELETE FROM main.${qid(t)} WHERE rowid = ?`);
    for (const r of db.prepare(`SELECT rowid AS rid, release_id FROM main.${qid(t)} WHERE release_id IS NOT NULL AND release_id NOT IN (SELECT id FROM main.releases)`).all()) {
      if (m.get(String(r.rid)) === r.release_id) n += Number(del.run(r.rid).changes);
    }
  }
  return n;
}

function peekManifest(db) {
  try {
    const row = db.prepare(`SELECT json FROM ed.${build.MANIFEST_TABLE}`).get();
    const m = JSON.parse(row && row.json);
    return m && typeof m === 'object' ? m : null;
  } catch (_) { return null; }
}
function peekPartition(db) {
  const m = peekManifest(db);
  return m && typeof m.partition === 'string' ? m.partition : null;
}

// Release 18 safety net (U4, apply side): an owner tool moves rows BETWEEN
// artists, so a bundle is checked for conservation, not per partition: every
// table's rows summed over all of the bundle's partitions (base and service),
// in main, before the bundle and just before COMMIT. Warn mode only (the
// sender's bundle-publish already enforces); a trip is returned for the
// journal and never blocks the apply. Counting never fails the bundle.
// parts: Map partition -> format. -> { [table]: rows } | null (unreadable)
function bundleCounts(db, parts) {
  try {
    const fp = require('./sync-fingerprint');
    const svc = require('./service-edition-build');
    const out = {};
    const add = (t, n) => { out[t] = (out[t] || 0) + (Number(n) || 0); };
    for (const [p, fmt] of parts) {
      const sp = reg.parseServicePartition(p);
      if (sp) {
        for (const t of reg.serviceTablesFor(sp.service)) {
          if (!tableExists(db, 'main', t)) continue;
          add(t, db.prepare(`SELECT COUNT(*) AS n FROM main.${qid(t)} ${svc._internal.partitionWhere(t, 'main')}`).get(sp.accountId, sp.service).n);
        }
      } else if (build.partitionAccountId(p) && build.isBasePartition(p)) {
        for (const [t, n] of Object.entries(fp.partitionCounts(db, 'main', p, fmt))) add(t, n);
      }
    }
    return out;
  } catch (_) { return null; }
}
function conservationCheck(before, after, policy) {
  if (!before || !after) return null;
  try {
    const v = shrinkPolicy.evaluateShrink({ before, after, policy: { ...(policy && typeof policy === 'object' ? policy : {}), mode: 'warn' } });
    if (!v || v.verdict !== 'shrink') return null;
    return { verdict: v.verdict, mode: 'warn', lost: v.lost, pct: v.pct, trips: v.trips, tables: v.tables.filter((t) => t.lost > 0).map((t) => ({ table: t.table, before: t.before, after: t.after })) };
  } catch (_) { return null; }
}

/**
 * items: [{ key, kind: 'base' | 'service', bytes: Buffer (the gzipped object),
 *           expectedSha256?, opts: the applier's options (bundle: true is added) }]
 * opts:  { now }
 * Resolves { ok: true, results: { [key]: applierResult }, refs } or
 * { ok: false, code, message, key, ... } with the database unchanged.
 */
async function applyBundle(db, items, opts = {}) {
  const list = Array.isArray(items) ? items.slice() : [];
  if (!list.length) return { ok: true, results: {}, refs: null };
  for (const it of list) {
    if (!it || (it.kind !== 'base' && it.kind !== 'service') || !Buffer.isBuffer(it.bytes)) return refusal('E_EDITION_ARGS', 'a bundle item needs kind and bytes', { key: it && it.key });
    if (it.expectedSha256) {
      const sha = crypto.createHash('sha256').update(it.bytes).digest('hex');
      if (sha !== it.expectedSha256) return refusal('E_EDITION_HASH', 'edition file hash does not match', { key: it.key });
    }
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-bundle-'));
  let stageOn = false;
  let edOn = false;
  let fkWasOn = false;
  let inTx = false;
  try {
    // ---- staging (no transaction open; foreign keys off: the copied table
    // definitions name parents that live only in main) ------------------------------
    fkWasOn = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys) === 1;
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec("ATTACH DATABASE '' AS bstage");
    stageOn = true;
    const staged = [];
    for (let i = 0; i < list.length; i += 1) {
      let raw;
      try { raw = zlib.gunzipSync(list[i].bytes); } catch (e) { return refusal('E_EDITION_FORMAT', `edition is not gzip: ${e.message}`, { key: list[i].key }); }
      const file = path.join(tmpDir, `e${i}.sqlite`);
      fs.writeFileSync(file, raw);
      try { staged.push(stageFile(db, file, i)); } catch (e) {
        return refusal(e && e.code ? e.code : 'E_EDITION_FORMAT', `unreadable edition: ${e && e.message}`, { key: list[i].key });
      }
    }
    db.exec("ATTACH DATABASE '' AS ed");
    edOn = true;

    // ---- one transaction ----------------------------------------------------------
    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (e) {
      if (/database is (locked|busy)/i.test(String(e && e.message))) return refusal('E_EDITION_BUSY', 'the database is busy; the bundle is offered again on the next check');
      throw e;
    }
    inTx = true;
    const results = {};
    const fail = (it, r) => {
      try { db.exec('ROLLBACK'); } catch (_) { /* none open */ }
      inTx = false;
      return refusal(r.code || 'E_EDITION_APPLY', r.message || 'bundle refused', { key: it.key, partition: r.partition, collision: r.collision, violations: r.violations, ...(r.verify ? { verify: r.verify } : {}), ...(r.shrink ? { shrink: r.shrink } : {}) });
    };
    const idx = new Map(list.map((it, i) => [it, i]));

    // 1. refs snapshot of every artist the bundle touches, before any row moves.
    const snapshots = new Map();
    const bases = list.filter((it) => it.kind === 'base');
    const partOf = new Map();
    const formatOf = new Map(); // partition -> manifest format (conservation counts)
    for (const it of list) {
      restage(db, idx.get(it), staged[idx.get(it)]);
      const man = peekManifest(db);
      const p = man && typeof man.partition === 'string' ? man.partition : null;
      partOf.set(it, p);
      if (p) formatOf.set(p, man.format === 1 || man.format === 2 ? man.format : undefined);
      const sp = p ? reg.parseServicePartition(p) : null;
      const acc = sp ? sp.accountId : (p ? build.partitionAccountId(p) : null);
      if (acc && !snapshots.has(acc)) snapshots.set(acc, sa.snapshotServiceRefs(db, acc));
    }
    const touchedAccounts = new Set(snapshots.keys());
    const rowsBefore = releaseRowsOf(db, [...touchedAccounts]);
    const countsBefore = bundleCounts(db, formatOf);

    // 2. bases, collision order retried. The base partitions of this bundle not
    // applied yet are each applier's peers (edition-apply claimMovedRows): a row
    // a peer's exact copy still holds moves whatever order they come in.
    const pendingPeers = new Set(bases.map((it) => partOf.get(it)).filter(Boolean));
    let queue = bases.slice();
    while (queue.length) {
      const next = [];
      let progressed = false;
      let lastClash = null;
      for (const it of queue) {
        restage(db, idx.get(it), staged[idx.get(it)]);
        const own = partOf.get(it);
        const bundlePeers = new Set([...pendingPeers].filter((p) => p !== own));
        const r = ea.applyAttached(db, { ...(it.opts || {}), bundle: true, bundlePeers, now: opts.now || (it.opts && it.opts.now) });
        if (r && r.ok) { results[it.key] = r; progressed = true; pendingPeers.delete(own); continue; }
        if (r && r.code === 'E_EDITION_COLLISION') { next.push(it); lastClash = r; continue; }
        return fail(it, r || {});
      }
      if (next.length && !progressed) return fail(next[0], lastClash || {});
      queue = next;
    }

    // 3. services.
    const services = new Set();
    for (const it of list.filter((x) => x.kind === 'service')) {
      restage(db, idx.get(it), staged[idx.get(it)]);
      const r = sa.applyServiceAttached(db, { ...(it.opts || {}), bundle: true, now: opts.now || (it.opts && it.opts.now) });
      if (!r || !r.ok) return fail(it, r || {});
      results[it.key] = r;
      const sp = reg.parseServicePartition(r.partition);
      if (sp) { touchedAccounts.add(sp.accountId); services.add(sp.service); }
    }

    // 4. stored refs re-ensured after the services.
    const refs = {};
    try {
      for (const acc of [...touchedAccounts].sort()) refs[acc] = sa.reEnsureStoredRefs(db, acc, snapshots.get(acc) || null);
    } catch (e) {
      return fail({ key: null }, { code: e && e.code ? e.code : 'E_EDITION_APPLY', message: e && e.message });
    }

    // 4b. rows whose release moved to an artist this Mac cannot see leave with it.
    let hiddenDropped = 0;
    try { hiddenDropped = dropRowsOfHiddenReleases(db, rowsBefore); } catch (e) {
      return fail({ key: null }, { code: e && e.code ? e.code : 'E_EDITION_APPLY', message: e && e.message });
    }

    // 5. one reference check.
    const tables = new Set(['releases', ...reg.TRAVEL_ARTIST]);
    for (const s of reg.SERVICES) for (const t of reg.serviceTablesFor(s)) tables.add(t);
    const present = [...tables].filter((t) => tableExists(db, 'main', t)).sort();
    const violations = ea._internal.fkViolations(db, present);
    if (violations.length) {
      return fail({ key: null }, { code: 'E_EDITION_FK', message: `the bundle would leave ${violations.length} broken reference(s)`, violations: violations.slice(0, 20) });
    }

    // 5b. conservation across the bundle (warn only; see bundleCounts).
    const conservation = conservationCheck(countsBefore, bundleCounts(db, formatOf), opts.shrinkPolicy);

    // 6.
    try {
      db.exec('COMMIT');
      inTx = false;
    } catch (e) {
      return fail({ key: null }, { code: /locked|busy/i.test(String(e && e.message)) ? 'E_EDITION_BUSY' : 'E_EDITION_APPLY', message: e && e.message });
    }
    // U3 warn-mode verify findings of every member, for the receiver's journal.
    const verifyWarnings = [];
    for (const it of list) {
      const r = results[it.key];
      for (const w of (r && r.verify && Array.isArray(r.verify.warnings) ? r.verify.warnings : [])) {
        verifyWarnings.push({ key: it.key, partition: r.partition || partOf.get(it) || null, check: w.check || null, table: w.table || null, mode: w.mode || 'warn', message: w.message || null });
      }
    }
    return { ok: true, results, refs, hiddenDropped, verifyWarnings, ...(conservation ? { conservation } : {}) };
  } catch (e) {
    if (inTx) { try { db.exec('ROLLBACK'); } catch (_) { /* none open */ } inTx = false; }
    if (e && /database is (locked|busy)/i.test(String(e.message))) return refusal('E_EDITION_BUSY', 'the database is busy; the bundle is offered again on the next check');
    return refusal(e && typeof e.code === 'string' && /^E_/.test(e.code) ? e.code : 'E_EDITION_APPLY', `bundle rolled back: ${e && e.message}`);
  } finally {
    if (inTx) { try { db.exec('ROLLBACK'); } catch (_) { /* none open */ } }
    if (fkWasOn) { try { db.exec('PRAGMA foreign_keys = ON'); } catch (_) { /* ignore */ } }
    if (edOn) { try { db.exec('DETACH DATABASE ed'); } catch (_) { /* ignore */ } }
    if (stageOn) { try { db.exec('DETACH DATABASE bstage'); } catch (_) { /* ignore */ } }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { applyBundle, _internal: { retarget, stageFile, restage, bundleCounts, conservationCheck } };
