// Centralized path helpers + small filesystem utilities for store modules.
// Each per-domain store module imports from here instead of calling
// app.getPath('userData') directly so tests and alternate boot paths
// only need to stub one surface.

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const userDataPath = app.getPath('userData');
const settingsPath = path.join(userDataPath, 'settings.json');
const accountsPath = path.join(userDataPath, 'accounts.json');
const tombstonesPath = path.join(userDataPath, 'tombstones.json');
const dataDir = path.join(userDataPath, 'analytics-data');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/**
 * Return `YYYY-MM-DD` for a Date in LOCAL time. Using toISOString would
 * snap to UTC which disagrees with renderer calendar bucketing. All
 * date-key generation inside the store modules MUST go through this helper.
 *
 * FIX-154: the implementation now lives in `./local-date`, which carries no
 * `require('electron')`, so the Electron-agnostic import gate can compare its
 * watermark baseline against filenames on the SAME calendar rather than a
 * re-derived one. This stays the store-side name for it.
 */
const { localDateKey: _localDateKey } = require('./local-date');

module.exports = {
  userDataPath,
  settingsPath,
  accountsPath,
  tombstonesPath,
  dataDir,
  ensureDir,
  _localDateKey,
};
