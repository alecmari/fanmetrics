// 2026-09-25 optimize-16 w1b — unit 1.8. DESIGN-1.6 §4.8 "Uppercase ban" and
// §1.1 "Uppercase and kickers".
//
// Zero `text-transform: uppercase` and zero display `toUpperCase()` in
// renderer/social/**, plus label letter-spacing above 0.02em. Allow-list:
// monograms, key normalisation, keycaps, "CT", and lines marked
// `// upper-ok:`. There is NO sentence-case exemption: a
// `charAt(0).toUpperCase()` on a display string needs an `// upper-ok:` marker
// or, better, the string written out (fix round 2026-09-25 optimize-16 w1b —
// the spec's allow-list grants no such exemption, so the wave-3 strict test
// would flag it).
//
// MODE. Waves 1–2 warned. 2026-09-30 1.6 W3 (B8): the CSS census FAILS at
// zero app-wide and toUpperCase() is a down-only ratchet (see below).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = path.join(__dirname, '..', 'renderer', 'social');
const STRICT = [
  'components/passport.js', 'components/about-card.js', 'components/jump-card.js',
  'adapters/_shared/passport.js', 'styles/05-passport.css',
];

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== 'node_modules' && ent.name !== 'fonts') walk(p, out); }
    else if (/\.(js|css)$/.test(ent.name) && ent.name !== 'styles.css') out.push(p);
  }
  return out;
}

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

/** findings(file) → [{ rule, line, text }] */
function findings(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = [];
  if (file.endsWith('.css')) {
    const lines = stripComments(src).split('\n');
    lines.forEach((l, i) => {
      if (/text-transform\s*:\s*uppercase/i.test(l)) out.push({ rule: 'css-uppercase', line: i + 1, text: l.trim() });
      const m = /letter-spacing\s*:\s*(-?[\d.]+)(em|px)/i.exec(l);
      if (m) {
        const v = Number(m[1]);
        // em is size-relative; a px value is judged against the 12px caption floor
        const em = m[2].toLowerCase() === 'em' ? v : v / 12;
        if (em > 0.02 + 1e-9) out.push({ rule: 'letter-spacing', line: i + 1, text: l.trim() });
      }
    });
  } else {
    src.split('\n').forEach((l, i) => {
      if (!/\.toUpperCase\(\)/.test(l)) return;
      if (/\/\/\s*upper-ok:/.test(l)) return;
      if (/\b(key|code|monogram|initials?|kbd|keycap)\b/i.test(l)) return;                                            // key normalisation, monograms
      out.push({ rule: 'toUpperCase', line: i + 1, text: l.trim().slice(0, 120) });
    });
  }
  return out;
}

test('passport files (unit 1.8): zero uppercase, zero tracked labels', () => {
  for (const rel of STRICT) {
    const f = findings(path.join(R, rel));
    assert.deepEqual(f, [], rel + ' must not uppercase or track labels');
  }
});

// 2026-09-30 1.6 W3 (B8 "Type and labels", owner-approved): unit 3.1 flip.
// CSS uppercase and tracked labels are now FAIL at zero across all of
// renderer/social/** (styles/**, capture-panel/**). There is no CSS
// allow-list: acronyms (API, ISRC, CSV) are typed as caps in the source
// string, never produced by text-transform. Display toUpperCase() is a
// RATCHET: what remains is sentence-case first letters, ISO/country codes and
// monograms; the ceiling may only move DOWN.
const CSS_ALLOW = []; // [{ file, reason }] — keep empty; add only with a reason
const TO_UPPER_CEILING = 70;

test('app-wide census: zero CSS uppercase, zero tracked labels, toUpperCase ratchet', (t) => {
  const files = walk(R);
  const by = { 'css-uppercase': 0, 'letter-spacing': 0, toUpperCase: 0 };
  const cssHits = [];
  for (const f of files) {
    const rel = path.relative(R, f);
    for (const h of findings(f)) {
      by[h.rule] += 1;
      if (h.rule !== 'toUpperCase' && !CSS_ALLOW.some((a) => a.file === rel)) cssHits.push(rel + ':' + h.line + '  ' + h.text);
    }
  }
  t.diagnostic('uppercase census: ' + JSON.stringify(by));
  assert.ok(files.length > 50, 'the census walked the renderer');
  assert.deepEqual(cssHits, [], 'no text-transform: uppercase and no label tracking above 0.02em');
  assert.ok(by.toUpperCase <= TO_UPPER_CEILING,
    'display toUpperCase() grew to ' + by.toUpperCase + ' (ceiling ' + TO_UPPER_CEILING + '); write the string in sentence case or mark `// upper-ok:`');
});

test('the census itself catches what it must (self-check)', () => {
  const tmp = path.join(require('node:os').tmpdir(), 'u18-upper-' + process.pid);
  fs.mkdirSync(tmp, { recursive: true });
  const css = path.join(tmp, 'a.css');
  fs.writeFileSync(css, '.k{text-transform:uppercase;letter-spacing:.09em}\n.ok{letter-spacing:-0.01em}\n/* text-transform: uppercase */\n');
  const js = path.join(tmp, 'a.js');
  fs.writeFileSync(js, "const a = name.toUpperCase();\nconst b = s.charAt(0).toUpperCase() + s.slice(1);\nconst c = x.toUpperCase(); // upper-ok: ISRC\nconst k = event.key.toUpperCase();\n");
  assert.deepEqual(findings(css).map((h) => h.rule), ['css-uppercase', 'letter-spacing']);
  assert.deepEqual(findings(js).map((h) => h.line), [1, 2]); // sentence case is NOT exempt
  fs.rmSync(tmp, { recursive: true, force: true });
});
