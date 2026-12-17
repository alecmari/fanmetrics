'use strict';

// rawValuesIn(partialName) — the raw-value rule for one stylesheet partial
// under renderer/social/styles/ (1.9 Plan B, F1; widened by ruling R26).
// Returns every offending line as `{ line, text }`, comments stripped first
// (line numbers kept):
//   · a raw colour: #hex, rgb()/rgba(), hsl()/hsla(), and any colour function
//     whose FIRST channel is a number: oklch(, oklab(, lab(, lch(, hwb(.
//     Not raw: oklch(from var(--x) …), color-mix() of tokens, and a function
//     whose first channel is var() or calc() of tokens.
//   · a raw time (0s and 0ms included) inside a declaration that sets
//     transition*, animation* or a *-duration / *-delay property, even when
//     the declaration runs over several lines
//   · a custom property whose whole value is a time (`--x: 240ms;`)
//   · a loose cubic-bezier(
// A value inside var(--token, fallback) counts too. A partial that does not
// exist throws, so a kit test for a partial not yet written fails instead of
// passing on an empty list. rawValuesInText(css) applies the same rule to a
// string, for tests.
//
// countMismatches(found, listed) compares per-file counts with a baseline:
// a listed count must EQUAL the real one, so removing a literal forces the
// number down. Each message says which way it is off.
//
// Token files (00-base, 00-skins, 01-tokens, 01-properties, 06-platform-hues)
// are where raw values belong; callers decide whether to scan them.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const STYLES = path.join(ROOT, 'renderer', 'social', 'styles');
const TOKEN_FILES = ['00-base.css', '00-skins.css', '01-tokens.css', '01-properties.css', '06-platform-hues.css'];

// A colour function with a numeric first channel (a digit, a sign or a dot).
const NUMERIC_COLOUR_FN = String.raw`\b(?:oklch|oklab|lab|lch|hwb)\(\s*[-+]?\.?\d`;
const RAW_COLOUR = new RegExp(String.raw`#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|` + NUMERIC_COLOUR_FN, 'i');
const RAW_TIME = /(?<![\w-])\d*\.?\d+m?s\b/;
const RAW_CURVE = /cubic-bezier\(/i;
// A property that sets motion: transition, transition-*, animation,
// animation-*, or any *-duration / *-delay (custom properties included).
const MOTION_PROP = /(?:^|[\s;{])((?:-{2}[\w-]*-)?(?:transition|animation)(?:-[\w-]+)?|[\w-]+-(?:duration|delay))\s*:/i;
// A custom property whose whole value is one time.
const TIME_PROP = /(?:^|[\s;{])--[\w-]+\s*:\s*[-+]?\d*\.?\d+m?s\s*(?:!important\s*)?(?=[;}]|$)/i;

const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

function rawValuesInText(css) {
  const out = [];
  let inMotion = false; // inside a motion declaration that has not reached ; or } yet
  strip(css).split('\n').forEach((line, i) => {
    // The part of the line that belongs to a motion declaration.
    let motion = '';
    let rest = line;
    if (inMotion) {
      const end = rest.search(/[;}]/);
      if (end === -1) { motion += rest; rest = ''; } else { motion += rest.slice(0, end); rest = rest.slice(end + 1); inMotion = false; }
    }
    for (let m = rest.match(MOTION_PROP); m; m = rest.match(MOTION_PROP)) {
      rest = rest.slice(m.index + m[0].length);
      const end = rest.search(/[;}]/);
      if (end === -1) { motion += ' ' + rest; rest = ''; inMotion = true; } else { motion += ' ' + rest.slice(0, end); rest = rest.slice(end + 1); }
    }
    if (RAW_COLOUR.test(line) || RAW_CURVE.test(line) || RAW_TIME.test(motion) || TIME_PROP.test(line)) {
      out.push({ line: i + 1, text: line.trim() });
    }
  });
  return out;
}

function rawValuesIn(partialName) {
  const abs = path.join(STYLES, partialName);
  if (!fs.existsSync(abs)) throw new Error(`rawValuesIn: ${partialName} not found in renderer/social/styles/`);
  return rawValuesInText(fs.readFileSync(abs, 'utf8'));
}

// found: { file: n } for every file with n > 0; listed: { file: n }.
function countMismatches(found, listed) {
  const out = [];
  for (const f of [...new Set([...Object.keys(found), ...Object.keys(listed)])].sort()) {
    const n = found[f] ?? 0;
    const want = listed[f] ?? 0;
    if (n > want) out.push(`${f}: ${n} raw value(s), baseline ${want} — remove the new literal(s); a baseline never rises`);
    else if (n < want) out.push(`${f}: ${n} raw value(s), baseline ${want} — lower the baseline to ${n}`);
  }
  return out;
}

module.exports = {
  rawValuesIn, rawValuesInText, countMismatches,
  TOKEN_FILES, STYLES, RAW_COLOUR, RAW_TIME, RAW_CURVE, TIME_PROP, NUMERIC_COLOUR_FN,
};
