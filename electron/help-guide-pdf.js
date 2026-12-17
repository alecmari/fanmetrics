'use strict';

// electron/help-guide-pdf.js — validation for the Help sheet's "Save guide as
// PDF" (1.6 B5, channel help:save-guide-pdf). Pure: no Electron, no fs.
//
// The renderer sends the print-layout HTML of its own bundled articles. It is
// rendered by the same offscreen printToPDF path Reports uses, in a window with
// no Node access, but the payload is still checked here: a string, non-empty,
// capped, and never carrying a script or an inline handler. The file name is
// fixed by main, never taken from the renderer.
// fix16 ipc-guard (ipc-surface-r1-5): the regex below is a tidiness check, not
// the security boundary (an <iframe srcdoc> with entity-encoded script gets
// past it). The boundary is the PDF page itself: ipc-handlers _generatePdf
// prints with JavaScript off, sandboxed, under a no-network CSP, with
// navigation and window.open denied.

const MAX_GUIDE_HTML_BYTES = 2 * 1024 * 1024; // the whole guide is well under 200 KB
const GUIDE_FILE_BASENAME = 'Fanmetrics Guide';

function validateGuidePdfPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid guide payload');
  }
  const { html } = payload;
  if (typeof html !== 'string' || !html.trim()) {
    throw new Error('guide html must be a non-empty string');
  }
  if (Buffer.byteLength(html, 'utf8') > MAX_GUIDE_HTML_BYTES) {
    throw new Error(`guide html exceeds ${MAX_GUIDE_HTML_BYTES / 1024 / 1024} MB cap`);
  }
  if (/<script[\s>]/i.test(html) || /\son[a-z]+\s*=/i.test(html)) {
    throw new Error('guide html must not contain scripts or inline handlers');
  }
  return { html };
}

module.exports = { validateGuidePdfPayload, MAX_GUIDE_HTML_BYTES, GUIDE_FILE_BASENAME };
