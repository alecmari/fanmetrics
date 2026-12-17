'use strict';

// release-18 (shell unit, fix round 1) — THE LAUNCH GROUND MIRROR.
//
// The app's real appearance lives in the renderer's localStorage `sa_theme`
// ({ mode: 'light'|'dark'|'system', darkTone: 'dusk'|'midnight', … }), which
// renderer/css-loader.js reads synchronously to paint the pre-paint ground.
// Main cannot read localStorage before it creates the window, and
// settings.uiTheme is never written by the renderer (it is always the
// migration default), so main keeps its OWN small mirror of the two fields
// that decide the ground: <userData>/window-ground.json.
//
// The mirror is refreshed by probing the page (read-only executeJavaScript,
// the same probe idiom electron/app-menu.js and electron/menubar use) when the
// window loads, gains or loses focus, closes, and once at quit. No IPC
// channel, no settings revision bump, no renderer change.
//
// A missing mirror means "never seen an appearance", which is exactly what
// css-loader.js treats as Daylight, so the launch ground is light.

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'window-ground.json';

/** Reads the renderer's stored appearance (sa_theme) — mode + darkTone only. */
const GROUND_PROBE_JS = "(function(){try{var r=localStorage.getItem('sa_theme');if(!r)return {mode:null};var t=JSON.parse(r);return {mode:t&&typeof t.mode==='string'?t.mode:null,darkTone:t&&typeof t.darkTone==='string'?t.darkTone:null}}catch(e){return null}})()";

/**
 * Normalise a probed or stored appearance to { mode, darkTone } with the same
 * fallbacks css-loader.js applies (a missing or junk mode is 'light').
 * Returns null for a value that is not an object at all.
 */
function sanitizeGround(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
  const mode = t.mode === 'dark' || t.mode === 'system' ? t.mode : 'light';
  const darkTone = t.darkTone === 'midnight' ? 'midnight' : 'dusk';
  return { mode, darkTone };
}

function groundPath(userDataDir) {
  return path.join(String(userDataDir || ''), FILE_NAME);
}

/** Synchronous read for createWindow(); null when absent or unreadable. */
function loadGround(userDataDir, fsImpl = fs) {
  try {
    const raw = fsImpl.readFileSync(groundPath(userDataDir), 'utf8');
    return sanitizeGround(JSON.parse(raw));
  } catch (_) { return null; }
}

/** Write the mirror when it changed. Returns true when it wrote. */
function saveGround(userDataDir, t, { fsImpl = fs, write = null } = {}) {
  const next = sanitizeGround(t);
  if (!next || !userDataDir) return false;
  const prev = loadGround(userDataDir, fsImpl);
  if (prev && prev.mode === next.mode && prev.darkTone === next.darkTone) return false;
  const data = JSON.stringify(next);
  try {
    if (typeof write === 'function') write(groundPath(userDataDir), data);
    else require('./atomic-write').atomicWriteSync(groundPath(userDataDir), data);
    return true;
  } catch (_) { return false; }
}

/**
 * Probe the page and persist the mirror. Bounded; never throws.
 * Resolves to the sanitized appearance it saw, or null.
 */
async function captureGround(win, userDataDir, { timeoutMs = 400, timers = globalThis, save = saveGround } = {}) {
  try {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return null;
    const wc = win.webContents;
    if (!wc || typeof wc.executeJavaScript !== 'function') return null;
    if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return null;
    const seen = await Promise.race([
      Promise.resolve(wc.executeJavaScript(GROUND_PROBE_JS, false)).catch(() => null),
      new Promise((r) => timers.setTimeout(() => r(null), timeoutMs)),
    ]);
    const t = sanitizeGround(seen);
    if (t) save(userDataDir, t);
    return t;
  } catch (_) { return null; }
}

/** Keep the mirror fresh for one window. */
function trackGround(win, userDataDir, opts = {}) {
  if (!win) return;
  const run = () => { void captureGround(win, userDataDir, opts); };
  try {
    const wc = win.webContents;
    if (wc && typeof wc.on === 'function') wc.on('did-finish-load', run);
    if (typeof win.on === 'function') {
      win.on('focus', run);
      win.on('blur', run);
      win.on('close', run);
    }
  } catch (_) { /* best effort */ }
}

module.exports = {
  FILE_NAME,
  GROUND_PROBE_JS,
  sanitizeGround,
  groundPath,
  loadGround,
  saveGround,
  captureGround,
  trackGround,
};
