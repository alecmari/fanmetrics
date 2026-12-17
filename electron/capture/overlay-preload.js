'use strict';

// Preload for the capture window's idle/cap COUNTDOWN OVERLAY (PLAN-TEAM-SYNC
// U7, §3.4). The overlay is a third main-process-owned WebContentsView laid
// over the platform page. It is a separate document: it never runs inside the
// platform page, reads nothing from it and changes nothing that is collected.
//
// It talks ONLY over the capture-overlay:* channels (three fire-and-forget
// commands in, one state push out). No window.api surface, no data.
// Sandboxed: contextIsolation on, no Node access.

const { contextBridge, ipcRenderer } = require('electron');

// Mirror of electron/capture/capture-host.js OVERLAY (sandboxed preloads cannot
// require sibling files; keep in lockstep).
const OVERLAY = Object.freeze({
  READY:  'capture-overlay:ready',
  SUBMIT: 'capture-overlay:submit',
  KEEP:   'capture-overlay:keep',
  STATE:  'capture-overlay:state',
});

contextBridge.exposeInMainWorld('captureOverlay', {
  ready:     () => ipcRenderer.send(OVERLAY.READY),
  submit:    () => ipcRenderer.send(OVERLAY.SUBMIT),
  keepGoing: () => ipcRenderer.send(OVERLAY.KEEP),
  onState: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const wrapper = (_e, data) => {
      try { cb(data); } catch (err) { console.error('[capture-overlay] state subscriber threw:', err); }
    };
    ipcRenderer.on(OVERLAY.STATE, wrapper);
    return () => ipcRenderer.removeListener(OVERLAY.STATE, wrapper);
  },
});
