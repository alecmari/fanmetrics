'use strict';
// 2026-09-27: a Connections rule `.cx-r { width: 7px }` (a run dot) silently
// collapsed the toolbar's trailing group `.cx.cx-r`, pushing Search, Journal
// and the bell off the right edge. Screen stylesheets must never define the
// shell chrome's own class names.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'renderer', 'social', 'styles');
const SHELL = new Set(['02-shell-topbar.css', '03-sidebar.css', '00-base.css', '96-glass.css', '25-shell-motion.css', '11-appearance.css']);
const RESERVED = /(^|[\s,{}])\.(cx|cx-l|cx-r|tb)(?![\w-])/;

test('screen stylesheets never redefine the shell chrome classes (.cx, .cx-l, .cx-r, .tb; the retired centre .cx-c is free)', () => {
  const bad = [];
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.css') || SHELL.has(f)) continue;
    const css = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const block of css.split('}')) {
      const sel = block.split('{')[0];
      if (RESERVED.test(sel)) bad.push(`${f}: ${sel.trim().slice(0, 80)}`);
    }
  }
  assert.deepEqual(bad, []);
});
