'use strict';

// Shared plumbing for the 1.7 local-content write models (066-070: events,
// files, calendar sync, task recurrence, import mappings). 1.7 data foundation
// 2026-10-01.
//
//   * resolveDb(ctx)  — ctx.db (tests, engines that hold their own handle) or
//                       the app singleton; throws when SQLite is unavailable so
//                       a write never silently does nothing.
//   * tx(db, fn)      — ONE transaction per operation. Uses a SAVEPOINT when a
//                       transaction is already open (an engine composing two
//                       operations), so nesting never throws "cannot start a
//                       transaction within a transaction" and an inner failure
//                       still rolls back only its own part.
//   * nowOf(ctx)      — ctx.now (ISO or Date) or the wall clock, as ISO.
//   * newId()         — uuid v4.
//   * fail(msg, code) — an Error whose message is safe to show.

const crypto = require('crypto');

function resolveDb(ctx = {}) {
  if (ctx && ctx.db) return ctx.db;
  const { getDbSafe } = require('../db/helpers/db-safe');
  const db = getDbSafe();
  if (!db) fail('The database is not available.', 'no-db');
  return db;
}

let _sp = 0;
function tx(db, fn) {
  if (db.isTransaction) {
    _sp += 1;
    const name = `sa17_sp_${_sp}`;
    db.exec(`SAVEPOINT ${name}`);
    try {
      const out = fn(db);
      db.exec(`RELEASE ${name}`);
      return out;
    } catch (err) {
      try { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); } catch (_) { /* outer rollback wins */ }
      throw err;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn(db);
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* SQLite already aborted */ }
    throw err;
  }
}

function nowOf(ctx = {}) {
  const n = ctx && ctx.now;
  if (n instanceof Date) return n.toISOString();
  if (typeof n === 'string' && !Number.isNaN(Date.parse(n))) return new Date(n).toISOString();
  return new Date().toISOString();
}

function newId() { return crypto.randomUUID(); }

function fail(msg, code) {
  const e = new Error(msg);
  if (code) e.code = code;
  throw e;
}

// Optional trimmed text with a hard cap; '' -> null. Rejects control chars.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;
function optText(v, max, label) {
  if (v == null) return null;
  if (typeof v !== 'string') fail(`${label} must be text.`);
  const s = v.replace(/\r\n?/g, '\n').normalize('NFC').trim();
  if (!s) return null;
  if (s.length > max) fail(`${label} is too long.`);
  if (CONTROL_RE.test(s)) fail(`${label} contains invalid characters.`);
  return s;
}
function reqText(v, max, label) {
  const s = optText(v, max, label);
  if (!s) fail(`${label} is required.`);
  return s;
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function isRealDay(s) {
  const m = DAY_RE.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
function addDays(day, n) {
  const m = DAY_RE.exec(day);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  return d.toISOString().slice(0, 10);
}

module.exports = { resolveDb, tx, nowOf, newId, fail, optText, reqText, isRealDay, addDays, DAY_RE };
