'use strict';

// importsOutsideKit(relPath) — the purity rule for one kit module (1.9 Plan B,
// ruling R1). relPath is relative to renderer/social/, for example
// 'components/kit/tray.js'.
//
// A kit module may import only from renderer/social/components/kit/ and from
// renderer/social/lib/passport-format.js: the capture window loads the kit too
// (Plan C), so nothing in it may reach app state, IPC or the event bus.
// Returns a list that is empty for a pure module:
//   · every import specifier, as written, that resolves outside those two
//     places: static `import … from`, bare `import '…'`, `export … from` and
//     dynamic `import('…')`. A bare specifier ('node:fs', 'lodash') is outside.
//   · 'import(<dynamic>)' for a dynamic import whose argument is not a literal
//   · 'window.<name>' for each use of a window-level value (window.api, app
//     state hung on window, and so on)
//   · 'core/events.js' when the source names the event bus by any other route
//     than an import already listed above
// Comments are stripped first, so a header that explains the rule does not
// trip it. importsOutsideKitText(source, relPath) applies the same rule to a
// string, for tests.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const KIT_DIR = path.join(SOCIAL, 'components', 'kit') + path.sep;
const ALLOWED_FILES = [path.join(SOCIAL, 'lib', 'passport-format.js')];

// Block comments, then line comments that start a line or follow whitespace or
// a statement end (so a '//' inside a URL string is left alone).
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');

const STATIC_FROM = /\b(?:import|export)\s+(?:type\s+)?[\w*{}\s,$]*?\bfrom\s*(['"])([^'"]+)\1/g;
const BARE_IMPORT = /\bimport\s*(['"])([^'"]+)\1/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*([^)]*?)\s*\)/g;
const WINDOW_USE = /\bwindow\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[)/g;

function isInside(specifier, fromAbs) {
  if (!specifier.startsWith('.') && !specifier.startsWith('/')) return false;
  const target = path.resolve(path.dirname(fromAbs), specifier);
  return target.startsWith(KIT_DIR) || ALLOWED_FILES.includes(target);
}

function importsOutsideKitText(source, relPath) {
  const fromAbs = path.join(SOCIAL, relPath);
  const code = stripComments(String(source));
  const out = [];
  const add = (entry) => { if (!out.includes(entry)) out.push(entry); };

  for (const re of [STATIC_FROM, BARE_IMPORT]) {
    re.lastIndex = 0;
    for (let m = re.exec(code); m; m = re.exec(code)) {
      if (!isInside(m[2], fromAbs)) add(m[2]);
    }
  }
  DYNAMIC_IMPORT.lastIndex = 0;
  for (let m = DYNAMIC_IMPORT.exec(code); m; m = DYNAMIC_IMPORT.exec(code)) {
    const lit = /^(['"`])([^'"`$]+)\1$/.exec(m[1]);
    if (!lit) add('import(<dynamic>)');
    else if (!isInside(lit[2], fromAbs)) add(lit[2]);
  }
  WINDOW_USE.lastIndex = 0;
  for (let m = WINDOW_USE.exec(code); m; m = WINDOW_USE.exec(code)) {
    add(`window.${m[1] || '[…]'}`);
  }
  if (/core\/events(?:\.js)?\b/.test(code) && !out.some((e) => /core\/events/.test(e))) add('core/events.js');
  return out;
}

function importsOutsideKit(relPath) {
  const abs = path.join(SOCIAL, relPath);
  if (!fs.existsSync(abs)) throw new Error(`importsOutsideKit: ${relPath} not found in renderer/social/`);
  return importsOutsideKitText(fs.readFileSync(abs, 'utf8'), relPath);
}

module.exports = { importsOutsideKit, importsOutsideKitText };
