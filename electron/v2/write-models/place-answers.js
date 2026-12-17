'use strict';

// write-models/place-answers.js — the person's answer to "is this a place?"
// for a name found in comments, kept on this Mac (1.9 Plan F, task 3).
//
// place_name_answers is LOCAL_ONLY (electron/v2/sync/edition-tables.js): no
// edition carries it. It has no schema file: the first write makes it with
// CREATE TABLE IF NOT EXISTS, the way service-edition-apply.js makes
// edition_service_refs. No foreign key: removing an artist deletes its rows
// through ACCOUNT_PURGE_PLAN (accounts.js, marked made-on-first-write).
// Reads never write: with no table they return an empty Map.
//
//   answerPlaceName({ accountId, name, answer, placeKey }, { db, now })
//     answer 'place' (placeKey required: a key the artist's place catalog holds),
//     'not-place' (placeKey ignored), or null (takes the answer back).
//     → { ok: true, folded, answer }
//   readPlaceAnswers(db, accountId) → Map<folded, { answer, placeKey }>

const { resolveDb, tx, nowOf, fail } = require('./_local-tx');
const { foldPlace } = require('../read-models/presentation/places');

const TABLE = 'place_name_answers';
const ANSWERS = Object.freeze(['place', 'not-place']);
const PLACE_KEY_RE = /^(city|country):/;

const CREATE_SQL = `CREATE TABLE IF NOT EXISTS ${TABLE} (
  account_id  TEXT NOT NULL,
  folded_name TEXT NOT NULL,
  answer      TEXT NOT NULL CHECK (answer IN ('place','not-place')),
  place_key   TEXT,
  answered_at TEXT NOT NULL,
  PRIMARY KEY (account_id, folded_name)
)`;

function _tableExists(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLE);
}

function answerPlaceName({ accountId, name, answer, placeKey } = {}, ctx = {}) {
  if (typeof accountId !== 'string' || !accountId.trim()) fail('Choose an artist.', 'invalid');
  if (typeof name !== 'string') fail('The name is missing.', 'invalid');
  const folded = foldPlace(name);
  if (!folded || folded.length > 200) fail('The name is missing.', 'invalid');
  if (answer !== null && !ANSWERS.includes(answer)) fail('The answer must be place or not a place.', 'invalid');
  let key = null;
  if (answer === 'place') {
    if (typeof placeKey !== 'string' || !PLACE_KEY_RE.test(placeKey) || placeKey.length > 300) {
      fail('Choose which place this is.', 'invalid');
    }
    key = placeKey;
  }
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const acc = accountId.trim();
  // A place answer names a place this artist's catalog holds (a stored
  // reading, a show city, or an earlier answer), checked before the write: an
  // invented key would otherwise become a place page of its own. Required
  // here, not at the top: fan-places reads this file's readPlaceAnswers.
  if (key != null && !require('../read-models/fan-places-read-model').placeCatalog(db, acc).byKey.has(key)) {
    fail('Choose a place from the list.', 'invalid');
  }
  return tx(db, () => {
    if (answer === null) {
      // Taking an answer back writes nothing new: no table means no answer.
      if (_tableExists(db)) {
        db.prepare(`DELETE FROM ${TABLE} WHERE account_id = ? AND folded_name = ?`).run(acc, folded);
      }
      return { ok: true, folded, answer: null };
    }
    db.exec(CREATE_SQL);
    db.prepare(`INSERT INTO ${TABLE} (account_id, folded_name, answer, place_key, answered_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (account_id, folded_name) DO UPDATE SET
                  answer = excluded.answer, place_key = excluded.place_key, answered_at = excluded.answered_at`)
      .run(acc, folded, answer, key, now);
    return { ok: true, folded, answer };
  });
}

function readPlaceAnswers(db, accountId) {
  const out = new Map();
  if (!db || !_tableExists(db)) return out;
  const rows = db.prepare(`SELECT folded_name, answer, place_key FROM ${TABLE} WHERE account_id = ?`).all(String(accountId));
  for (const r of rows) out.set(r.folded_name, { answer: r.answer, placeKey: r.place_key == null ? null : r.place_key });
  return out;
}

module.exports = { answerPlaceName, readPlaceAnswers, PLACE_ANSWERS_TABLE: TABLE };
