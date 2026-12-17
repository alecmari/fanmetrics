'use strict';

// grepRepo(regex, dirs, exts) — walks each repo-relative dir and returns every
// matching line as a repo-relative `file:line` string. Skips node_modules and
// the generated renderer/social/styles.css (build:css output, not a source).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SKIP = new Set(['node_modules', path.join('renderer', 'social', 'styles.css')]);

function grepRepo(regex, dirs, exts) {
  const hits = [];
  const walk = (rel) => {
    if (SKIP.has(rel) || SKIP.has(path.basename(rel))) return;
    const abs = path.join(ROOT, rel);
    if (fs.statSync(abs).isDirectory()) {
      for (const name of fs.readdirSync(abs).sort()) walk(path.join(rel, name));
    } else if (exts.includes(path.extname(rel))) {
      fs.readFileSync(abs, 'utf8').split('\n').forEach((line, i) => {
        regex.lastIndex = 0; // a g/y regex would otherwise carry state between lines
        if (regex.test(line)) hits.push(`${rel.split(path.sep).join('/')}:${i + 1}`);
      });
    }
  };
  for (const dir of dirs) walk(dir);
  return hits;
}

module.exports = { grepRepo };
