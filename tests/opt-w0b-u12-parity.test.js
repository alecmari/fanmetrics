'use strict';

// optimize-16 wave 0b, unit 0.12 (2026-09-25) — ONE usual, two runtimes.
//
// The rules live in the main process (electron/v2/read-models/presentation/
// usual.js, usual-words.js, timing-context.js). The renderer twin
// (renderer/social/adapters/_shared/usual.js) carries a byte-identical copy of
// each file's mirror block. This file fails when one side changes alone:
//   1. every mirror block is textually identical in the twin;
//   2. both runtimes return the same records and sentences for every clone
//      fixture;
//   3. the twin is renderer-safe (ESM, no require / process / DOM / clock);
//   4. the words agree with the format kernel (lib/passport-format.js) on
//      signs, grouping and multiples.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PRES = path.join(ROOT, 'electron/v2/read-models/presentation');
const TWIN_PATH = path.join(ROOT, 'renderer/social/adapters/_shared/usual.js');
const U = require(path.join(PRES, 'usual.js'));
const W = require(path.join(PRES, 'usual-words.js'));
const T = require(path.join(PRES, 'timing-context.js'));
const { SERIES, MAX_IG_POSTS } = require('./opt-w0b-u12-fixtures.test.js');

const BEGIN = '// (begin mirror — keep identical)';
const END = '// (end mirror)';

function block(text) {
  const a = text.indexOf(BEGIN);
  const b = text.indexOf(END, a);
  assert.ok(a >= 0 && b > a, 'mirror markers present');
  return text.slice(a, b + END.length);
}

test('u12 parity · each mirror block is byte-identical in the renderer twin', () => {
  const twin = fs.readFileSync(TWIN_PATH, 'utf8');
  for (const file of ['usual.js', 'usual-words.js', 'timing-context.js']) {
    const main = block(fs.readFileSync(path.join(PRES, file), 'utf8'));
    assert.ok(twin.includes(main), `${file}: the twin's copy differs — copy the block again`);
    assert.ok(!/\brequire\(|module\.exports/.test(main), `${file}: the mirror block must be runtime-neutral`);
  }
  assert.equal(twin.split(BEGIN).length - 1, 3, 'exactly three mirrored blocks');
});

test('u12 parity · the twin is renderer-safe', () => {
  const twin = fs.readFileSync(TWIN_PATH, 'utf8');
  const code = twin.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  // Globals only: `br.window.weeks` is a property, not the DOM window.
  for (const banned of [/(^|[^.\w])require\(/, /(^|[^.\w])process\./, /(^|[^.\w])document\./, /(^|[^.\w])window\./,
    /\bDate\.now\(/, /new Date\(\)/, /(^|[^.\w])fetch\(/, /innerHTML/]) {
    assert.ok(!banned.test(code), `twin must not use ${banned}`);
  }
  assert.ok(/^export \{/m.test(twin));
});

test('u12 parity · both runtimes give the same records and sentences for every clone series', async () => {
  const R = await import(TWIN_PATH);
  for (const name of Object.keys(SERIES)) {
    const { points, opts, words } = SERIES[name];
    const um = U.usualFor(points, opts);
    const ur = R.usualFor(points, opts);
    assert.deepEqual(ur, um, `${name}: usualFor`);
    assert.deepEqual(R.jumpCheck(points, opts), U.jumpCheck(points, opts), `${name}: jumpCheck`);
    assert.deepEqual(R.comparePassport(points, opts), U.comparePassport(points, opts), `${name}: comparePassport`);
    const jm = U.judge(um.comparison, um);
    assert.deepEqual(R.judge(ur.comparison, ur), jm, `${name}: judge`);
    assert.equal(R.usualSentence(ur, words), W.usualSentence(um, words), `${name}: usualSentence`);
    assert.equal(R.changeText(ur.comparison, words), W.changeText(um.comparison, words), `${name}: changeText`);
    assert.equal(R.ladderPhrase(ur.comparison, ur, jm, words), W.ladderPhrase(um.comparison, um, jm, words), `${name}: ladderPhrase`);
    assert.deepEqual(R.jumpWords(R.jumpCheck(points, opts), words), T.jumpWords(U.jumpCheck(points, opts), words), `${name}: jumpWords`);
  }
  const ig = SERIES.maxInstagram;
  assert.deepEqual(
    R.timingNote(ig.points, MAX_IG_POSTS, R.usualFor(ig.points, ig.opts), ig.opts),
    T.timingNote(ig.points, MAX_IG_POSTS, U.usualFor(ig.points, ig.opts), ig.opts),
  );
});

test('u12 parity · the words agree with the format kernel on signs, grouping and multiples', async () => {
  const F = await import(path.join(ROOT, 'renderer/social/lib/passport-format.js'));
  for (const n of [8851, -269, 0, 1266, -133, 488933, 18]) assert.equal(W.wSigned(n), F.fmtSigned(n), `signed ${n}`);
  for (const n of [27951, 488933, 6260]) assert.equal(W.wCount(n), F.fmtCount(n), `count ${n}`);
  for (const r of [3.7, 3, 12.4, 221]) assert.equal(W.wRatio(r), F.fmtRatio(r), `ratio ${r}`);
});
