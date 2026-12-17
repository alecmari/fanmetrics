// Use electron-log when available (Electron main process) so output goes to
// the app's default log path (e.g. ~/Library/Logs/Fanmetrics/main.log on
// macOS). Fall back to console otherwise.
let _log;
try {
  _log = require('electron-log');
} catch (_) {
  _log = null;
}

function timestamp() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

module.exports = {
  info(msg) {
    if (_log) _log.info(msg);
    else console.log(`[${timestamp()}] INFO  ${msg}`);
  },
  warn(msg) {
    if (_log) _log.warn(msg);
    else console.log(`[${timestamp()}] WARN  ${msg}`);
  },
  error(msg) {
    if (_log) _log.error(msg);
    else console.log(`[${timestamp()}] ERROR ${msg}`);
  },
};
