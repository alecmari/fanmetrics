'use strict';

// Pragmas applied once per connection.
// foreign_keys MUST be ON per-connection — SQLite does not persist it.
// WAL + NORMAL sync is the recommended balance for a local-first desktop app.
function applyPragmas(db) {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA temp_store = MEMORY');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA mmap_size = 134217728');
  db.exec('PRAGMA journal_size_limit = 67108864');
  db.exec('PRAGMA cache_size = -16000');
}

module.exports = { applyPragmas };
