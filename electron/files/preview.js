'use strict';

// Quick Look for library files (PLAN-1.7 §4.2 "Space bar opens macOS Quick
// Look", decision D-17-2: Electron's BrowserWindow.previewFile, no Swift
// helper). 1.7 Files engine 2026-10-01.
//
// createPreview({ filesRoot, previewFile? })
//   .quickLook({ storedPath, displayName? }) -> Promise<{ ok, code?, reason? }>
//   .quickLook({ exportPath, displayName? })  the engine's exportCopy() path (a named copy with
//        its real extension, so macOS picks the right preview); must resolve inside outRoot
//
// previewFile(absPath, displayName) is injectable so tests never load
// Electron; the default asks the focused window (macOS only). The path must
// resolve INSIDE filesRoot after following links, so a forged storedPath
// can't preview anything else on the Mac.

const fs = require('fs');
const path = require('path');

function _defaultPreviewFile(absPath, displayName) {
  // eslint-disable-next-line global-require
  const { BrowserWindow } = require('electron');
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (!win || typeof win.previewFile !== 'function') return false;
  win.previewFile(absPath, displayName);
  return true;
}

function createPreview({ filesRoot, outRoot = null, previewFile = _defaultPreviewFile } = {}) {
  if (!filesRoot) throw new Error('createPreview needs filesRoot.');
  async function quickLook({ storedPath, exportPath, displayName } = {}) {
    const byExport = exportPath != null;
    const rel = byExport ? exportPath : storedPath;
    if (byExport && (!outRoot || !path.isAbsolute(String(exportPath)))) return { ok: false, code: 'bad-path', reason: 'That file can’t be shown.' };
    if (typeof rel !== 'string' || !rel || rel.includes('\0')) return { ok: false, code: 'bad-path', reason: 'That file can’t be shown.' };
    let root;
    let abs;
    try {
      root = await fs.promises.realpath(byExport ? outRoot : filesRoot);
      abs = await fs.promises.realpath(byExport ? rel : path.resolve(filesRoot, rel));
    } catch (_) {
      return { ok: false, code: 'missing', reason: 'That file is missing from the library.' };
    }
    if (!abs.startsWith(root + path.sep)) return { ok: false, code: 'bad-path', reason: 'That file can’t be shown.' };
    const st = await fs.promises.stat(abs);
    if (!st.isFile()) return { ok: false, code: 'bad-path', reason: 'That file can’t be shown.' };
    const shown = await previewFile(abs, typeof displayName === 'string' && displayName ? displayName : path.basename(abs));
    return shown === false ? { ok: false, code: 'no-window', reason: 'Quick Look needs an open window.' } : { ok: true };
  }
  return { quickLook };
}

module.exports = { createPreview };
