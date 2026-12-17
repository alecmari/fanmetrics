'use strict';

const log = require('electron-log');

/**
 * Wraps a synchronous SQLite write fn. On any error: logs a warning and returns null.
 * The JSON write has already succeeded before this is called, so SQLite failure never
 * blocks or rolls back JSON behavior — JSON is the source of truth.
 */
function mirror(fn, { op, context = {} } = {}) {
  try {
    return fn();
  } catch (err) {
    log.warn(`[v2-mirror] ${op} failed: ${err.message}`, context);
    return null;
  }
}

module.exports = { mirror };
