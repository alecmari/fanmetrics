// 2026-09-25 optimize-16 w1b — unit 1.8. DESIGN-1.6 §4.2 "Boss vocabulary"
// and §4.5 (banned causal verbs).
//
// The owner's boss must understand every screen alone. Renderer copy avoids:
// capture step, capture interval, alert floor, rows (for people), held (for
// saved), JSON store, tombstoned, IDLE, creative, placement, persona outside
// Settings and the Accounts sheet, "this Mac is admin", "Captured by you" /
// "Typed by you". Timing notes never use drove / caused / because / thanks to
// / boosted / led to. The "reads agree" sentence is banned (§1.1 About card).
//
// MODE. Waves 1–2: the app-wide census over quoted renderer strings WARNS
// (diagnostics only). The passport's own files are held to ZERO now, and the
// rendered passport HTML (real clone readings) is checked too.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = path.join(__dirname, '..', 'renderer', 'social');
const imp = (rel) => import(pathToFileURL(path.join(R, rel)).href);

const BANNED = [
  ['capture step', /\bcapture step\b/i],
  ['capture interval', /\bcapture interval\b/i],
  ['alert floor', /\balert floor\b/i],
  ['JSON store', /\bJSON store\b/i],
  ['tombstoned', /\btombstoned\b/i],
  ['IDLE', /\bIDLE\b/],
  ['creative', /\bcreatives?\b/i],
  ['placement', /\bplacements?\b/i],
  ['this Mac is admin', /this Mac is (?:the )?admin/i],
  ['Captured by you', /\b(?:Captured|Typed) by you\b/i],
  ['reads agree', /\breads? agree\b/i],
  ['causal verb', /\b(?:drove|caused|because|thanks to|boosted|led to)\b/i],
];
// "persona" is allowed only in Settings and the Accounts sheet.
const PERSONA = /\bpersonas?\b/i;
const PERSONA_OK = /screens\/settings\/|overlays\/artist-modal|accounts-history/;

const STRICT = [
  'components/passport.js', 'components/about-card.js', 'components/jump-card.js',
  'adapters/_shared/passport.js', 'components/absence.js',
];

/** The user-visible string literals of a JS file (quoted text that reads as words). */
function strings(src) {
  const out = [];
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
  const re = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
  let m;
  while ((m = re.exec(code))) {
    const s = m[1] ?? m[2] ?? m[3] ?? '';
    // copy, not code: has a space and a letter, and is not a selector/attribute/class list
    if (!/[a-z] [a-z]/i.test(s)) continue;
    if (/^[\w\s.:#\[\]=\-"'>*,()]+$/.test(s) && !/[A-Z][a-z]+ [a-z]/.test(s) && /[.#\[\]=]/.test(s)) continue;
    out.push(s.replace(/<[^>]+>/g, ' '));
  }
  return out;
}

function hits(rel, src) {
  const found = [];
  for (const s of strings(src)) {
    for (const [name, re] of BANNED) if (re.test(s)) found.push(name + ': ' + s.slice(0, 90));
    if (PERSONA.test(s) && !PERSONA_OK.test(rel)) found.push('persona: ' + s.slice(0, 90));
  }
  return found;
}

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('passport files (unit 1.8): zero banned vocabulary in their copy', () => {
  for (const rel of STRICT) {
    const src = fs.readFileSync(path.join(R, rel), 'utf8');
    // absence.js carries legacy copy owned by other surfaces: only its 1.6 section is strict
    const body = rel === 'components/absence.js' ? src.slice(src.indexOf('── 9 · absent(reason)')) : src;
    assert.deepEqual(hits(rel, body), [], rel);
  }
});

test('rendered passport HTML (real clone readings) uses the boss vocabulary', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const C = await imp('components/passport.js');
  const A = await imp('components/about-card.js');
  const ig = P.buildPassport({
    field: 'followers', platform: 'instagram', handle: '@eliasthornemusic', persona: 'Elias Thorne III', artist: 'Elias Thorne',
    value: 36802, source: 'exact', dataDate: '2026-09-21', capturedAt: '2026-09-21T21:01:03.881Z', now: '2026-09-25T17:00:00Z',
    expectedDays: 7, lane: 'team', method: 'browser',
    points: [
      { date: '2026-09-08', value: 27952, source: 'exact' },
      { date: '2026-09-14', value: 27951, source: 'exact' },
      { date: '2026-09-21', value: 36802, source: 'exact' },
    ],
  });
  const html = [C.passportTile(ig), A.renderAboutCard(ig, { now: '2026-09-25T17:00:00Z', writer: false, canReport: true })].join(' ')
    .replace(/<[^>]+>/g, ' ');
  for (const [name, re] of BANNED) assert.doesNotMatch(html, re, name);
  assert.match(html, /Captured by the team/);
  assert.match(html, /Your team refreshes this/);
});

test('app-wide census of renderer strings (WARN in waves 1–2)', (t) => {
  const files = walk(R);
  let total = 0;
  const per = new Map();
  for (const f of files) {
    const rel = path.relative(R, f);
    const h = hits(rel, fs.readFileSync(f, 'utf8'));
    total += h.length;
    if (h.length) per.set(rel, h.length);
  }
  t.diagnostic('copy-vocabulary census: ' + total + ' strings in ' + per.size + ' files');
  for (const [f, n] of [...per.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) t.diagnostic('  ' + n + '  ' + f);
  assert.ok(files.length > 50);
});
