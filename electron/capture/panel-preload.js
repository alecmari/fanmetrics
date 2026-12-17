'use strict';

// Preload for the Capture Window companion panel (release 3.6).
//
// The panel is a main-process-owned WebContentsView loading
// renderer/social/capture-panel/panel.html. It talks ONLY over the
// capture-panel:* message channels (fire-and-forget commands in, status
// pushes out) — none of the app's window.api surface is exposed here, and
// no credential value ever crosses into this renderer (the save command
// references the main-process pending snapshot, not a payload).
//
// Sandboxed: contextIsolation on, no Node access.

const { contextBridge, ipcRenderer } = require('electron');

// Mirror of electron/capture/capture-host.js PANEL (sandboxed preloads cannot
// require sibling files — keep in lockstep).
const PANEL = Object.freeze({
  READY:         'capture-panel:ready',
  IMPORT:        'capture-panel:import',
  AUTOFILL:      'capture-panel:autofill',
  AUTOFILL_SHARED: 'capture-panel:autofill-shared',
  CREDS_SAVE:    'capture-panel:creds-save',
  CREDS_ARM:     'capture-panel:creds-arm',
  CREDS_DISMISS: 'capture-panel:creds-dismiss',
  CREDS_FORGET:  'capture-panel:creds-forget',
  CLOSE:         'capture-panel:close',
  RESUME:        'capture-panel:resume',
  STATUS:        'capture-panel:status',
  THEME:         'capture-panel:theme',
  SCREENSHOT:    'capture-panel:screenshot', // TEMP diagnostic (CAPTURE_DIAG only)
});

contextBridge.exposeInMainWorld('capturePanel', {
  ready:        () => ipcRenderer.send(PANEL.READY),
  importNow:    () => ipcRenderer.send(PANEL.IMPORT),
  // closePanel: the panel's "Close window" button after a successful import.
  // Uses the same CLOSE channel — sends the close command to main.
  closePanel:   () => ipcRenderer.send(PANEL.CLOSE),
  autofill:     () => ipcRenderer.send(PANEL.AUTOFILL),
  // Fill-only from the shared slot (artist-scope session, own slot empty).
  autofillShared: () => ipcRenderer.send(PANEL.AUTOFILL_SHARED),
  // "Save sign-in for autofill" / "Save again" — no credential in the message.
  credsArm:     () => ipcRenderer.send(PANEL.CREDS_ARM),
  credsSave:    () => ipcRenderer.send(PANEL.CREDS_SAVE),
  credsDismiss: () => ipcRenderer.send(PANEL.CREDS_DISMISS),
  credsForget:  () => ipcRenderer.send(PANEL.CREDS_FORGET),
  close:        () => ipcRenderer.send(PANEL.CLOSE),
  resume:       () => ipcRenderer.send(PANEL.RESUME),
  // TEMP diagnostic: save the current platform page as a PNG (host-side capturePage).
  screenshot:   () => ipcRenderer.send(PANEL.SCREENSHOT),
  onStatus: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const wrapper = (_e, data) => {
      try { cb(data); } catch (err) { console.error('[capture-panel] status subscriber threw:', err); }
    };
    ipcRenderer.on(PANEL.STATUS, wrapper);
    return () => ipcRenderer.removeListener(PANEL.STATUS, wrapper);
  },
  onTheme: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const wrapper = (_e, data) => {
      try { cb(data); } catch (err) { console.error('[capture-panel] theme subscriber threw:', err); }
    };
    ipcRenderer.on(PANEL.THEME, wrapper);
    return () => ipcRenderer.removeListener(PANEL.THEME, wrapper);
  },
});
