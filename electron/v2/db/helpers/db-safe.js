'use strict';

const { getDb } = require('../index');

// Returns the DB singleton or null if not yet initialized (SQLite bootstrap
// failed at startup). All mirror callers early-return on null so a SQLite
// startup failure never breaks the JSON write path.
function getDbSafe() {
  try {
    return getDb();
  } catch (_) {
    return null;
  }
}

// tryDb: alias for getDbSafe used by read-models that previously defined a local copy.
const tryDb = getDbSafe;

module.exports = { getDbSafe, tryDb };
