// 2026-09-25 optimize-16 w0b — unit 0.6: lib.js and adapters/_shared/format.js
// DELEGATE to the format kernel and keep every exported name.
//
// Existing callers get the kernel's rules without screen changes, so these
// tests pin (1) the export surface of both files, (2) parity between each
// legacy formatter and the kernel function it delegates to, (3) absent never
// becomes "0" through any of them, and (4) neither file formats a number or a
// date by itself any more (no toLocale*/Intl outside the kernel).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', 'renderer', 'social');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const ABSENT_INPUTS = [null, undefined, NaN, Infinity, -Infinity, '', '   ', 'abc', false, true, [], {}];

// The export names both files had before the kernel (HEAD of claude/optimize-16).
const LIB_EXPORTS = 'EN_US PLATFORM_META escapeHtml finiteNumber formatCompactNumber formatFullNumber formatPostNumber formatRelativeTime formatScrapeAge formatPostAge formatIndexAge formatDateLabel shortDateLabel relativeLabel weekLabelFrom formatExportTime formatElapsedClock formatDurationHuman getInitials resolveArtworkUrl getPlatformMeta basePlatform platformAccountLabel looksLikeOpaqueId cleanHandle accountSourceUrl cleanUrl accountDisplayLabel cleanDisplayName platformGlyph enabledPlatforms totalReachFromSnapshot deriveArtistHue scrapeStatus renderCreativeRowChip scrapePhaseLabel scrapeProgressPhrase humanizeRunError'.split(' ');
const FORMAT_EXPORTS = 'MONS exact compact signed signedCompact signedPct figure figureHTML dspRaw nw dsp DATE_TOKEN pr MOVEMENT_PARTS movementStatement rateStatement'.split(' ');

test('every exported name of lib.js and format.js is kept', async () => {
  const lib = await load('lib.js');
  const fmt = await load('adapters/_shared/format.js');
  for (const n of LIB_EXPORTS) assert.ok(n in lib, `lib.js lost export ${n}`);
  for (const n of FORMAT_EXPORTS) assert.ok(n in fmt, `format.js lost export ${n}`);
  // Signatures (arity) of the formatter functions are unchanged.
  assert.equal(lib.formatRelativeTime.length, 1); // (iso, emptyLabel = '—')
  assert.equal(lib.relativeLabel.length, 1);
  assert.equal(lib.shortDateLabel.length, 2); // (dateStr, monthly, opts = {})
  assert.equal(lib.formatDateLabel.length, 1); // (iso, opts = {})
  assert.equal(fmt.signedPct.length, 2);
});

test('absent never becomes "0" through any legacy number formatter', async () => {
  const lib = await load('lib.js');
  const fmt = await load('adapters/_shared/format.js');
  for (const v of ABSENT_INPUTS) {
    const label = String(v);
    assert.equal(lib.formatFullNumber(v), '—', `formatFullNumber(${label})`);
    assert.equal(lib.formatCompactNumber(v), null, `formatCompactNumber(${label})`);
    assert.equal(lib.formatPostNumber(v), null, `formatPostNumber(${label})`);
    assert.ok(Number.isNaN(lib.finiteNumber(v)), `finiteNumber(${label})`);
    assert.equal(fmt.exact(v), null, `exact(${label})`);
    assert.equal(fmt.compact(v), null, `compact(${label})`);
    assert.equal(fmt.signed(v), null, `signed(${label})`);
    assert.equal(fmt.signedCompact(v), null, `signedCompact(${label})`);
    assert.equal(fmt.figure(v).ok, false, `figure(${label})`);
    assert.equal(fmt.figureHTML(v), '', `figureHTML(${label})`);
  }
  // …and a real zero is "0" everywhere.
  assert.equal(lib.formatFullNumber(0), '0');
  assert.equal(lib.formatCompactNumber(0), '0');
  assert.equal(lib.formatPostNumber(0), '0');
  assert.equal(fmt.exact(0), '0');
  assert.equal(fmt.signed(0), '0');
});

test('number parity: the legacy formatters print exactly what the kernel prints', async () => {
  const K = await load('lib/passport-format.js');
  const lib = await load('lib.js');
  const fmt = await load('adapters/_shared/format.js');
  for (const v of [0, 7, -5, 999, 1000, 1453, 9999, 10_000, 36_802, 999_950, 1_240_000, -1500, 1_240_000_000, '2500', 12.5]) {
    // Fix round 2026-09-25: lib.js prints the kernel's U+2212 too (the
    // transitional hyphen, LEGACY_NUM, is gone): one minus glyph app-wide.
    assert.equal(lib.formatFullNumber(v), K.fmtCount(v), `formatFullNumber ${v}`);
    assert.equal(lib.formatCompactNumber(v), K.fmtCompact(v), `formatCompactNumber ${v}`);
    assert.equal(fmt.exact(v), K.fmtCount(v), `exact ${v}`);
    assert.equal(fmt.compact(v), lib.formatCompactNumber(v), `compact ${v}`);
    assert.equal(fmt.signed(v), K.fmtSigned(v), `signed ${v}`);
    assert.equal(fmt.signedCompact(v), K.fmtSigned(v, { compact: true }), `signedCompact ${v}`);
    assert.equal(lib.formatPostNumber(v), Math.abs(Number(v)) < 10_000 ? K.fmtCount(v) : K.fmtCompact(v), `formatPostNumber ${v}`);
  }
  // One minus glyph through BOTH delegating modules.
  assert.equal(lib.formatFullNumber(-269), '\u2212269');
  assert.equal(fmt.exact(-269), '\u2212269');
  assert.equal(lib.formatCompactNumber(-1500), '\u22121.5K');
  assert.equal(fmt.signedCompact(-1500), '\u22121.5K');
  assert.equal(lib.formatPostNumber(-25_900), '\u221225.9K');
  for (const s of [lib.formatFullNumber(-5), lib.formatCompactNumber(-5), lib.formatPostNumber(-5), fmt.compact(-5), fmt.signed(-5)]) {
    assert.ok(!s.includes('-'), `hyphen minus in ${s}`);
  }
  // A zero is unsigned, including -0.
  assert.equal(lib.formatFullNumber(-0), '0');
  assert.equal(lib.formatCompactNumber(-0), '0');
  assert.equal(fmt.signed(-0), '0');
  assert.equal(fmt.signedPct(312, 18100).text, '+1.7%', 'one decimal');
  assert.equal(fmt.signedPct(-269, 2465).text, '−10.9%');
  assert.equal(fmt.signedPct(1, 100000).text, '<0.1%');
  assert.equal(fmt.signedPct(5, 0).reason, 'zero', 'typed reasons unchanged');
  assert.equal(fmt.signedPct(5, null).reason, 'missing');
  // Rounded figures carry "≈" + thin space, not "~".
  const f = fmt.figure(13000, { source: 'rounded' });
  assert.equal(f.rounded, true);
  assert.equal(f.exact, '\u2248\u200913,000');
  assert.equal(f.compact, '\u2248\u200913K');
  assert.ok(!f.exact.includes('~'));
});

test('date parity: display dates and ages come from the kernel', async () => {
  const K = await load('lib/passport-format.js');
  const lib = await load('lib.js');
  const fmt = await load('adapters/_shared/format.js');
  const clock = await load('adapters/_shared/dataset-clock.js');
  // formatDateLabel / shortDateLabel = fmtDay on the kernel's Central day
  // (fix round 2026-09-25: the legacy UTC day basis, LEGACY_DAY, is gone).
  for (const d of ['2026-09-21', '2025-12-31', '2026-06-01T02:30:00Z', '1995-08-01T00:00:00Z']) {
    assert.equal(lib.formatDateLabel(d), K.fmtDay(d), `formatDateLabel ${d}`);
    assert.equal(lib.shortDateLabel(d), K.fmtDay(d), `shortDateLabel ${d}`);
    // 2026-09-25 optimize-16 w0bi: a standalone month label follows the
    // same-year rule (kernel fmtMonth); axis ticks use axisDateLabels.
    assert.equal(lib.shortDateLabel(d, true), K.fmtMonth(d), `monthly ${d}`);
  }
  // Axis ticks: the year only at a year boundary, never on every tick.
  assert.deepEqual(lib.axisDateLabels(['2025-12-14', '2025-12-28', '2026-01-04', '2026-01-11'], false),
    K.fmtAxisTicks(['2025-12-14', '2025-12-28', '2026-01-04', '2026-01-11'], { unit: 'day' }));
  // The explicit UTC opt-in, for a caller that appends its own UTC time.
  assert.equal(lib.formatDateLabel('2026-06-01T02:30:00Z', { tz: 'UTC' }), K.fmtDay('2026-06-01T02:30:00Z', { tz: 'UTC' }));
  assert.equal(lib.shortDateLabel('2026-06-01T02:30:00Z', false, { tz: 'UTC' }), K.fmtDay('2026-06-01T02:30:00Z', { tz: 'UTC' }));
  assert.match(lib.shortDateLabel('2026-06-01T02:30:00Z', false, { tz: 'UTC' }), /^Jun 1/);
  assert.match(lib.shortDateLabel('2026-06-01T02:30:00Z'), /^May 31/, '21:30 Central on May 31');
  assert.equal(lib.formatDateLabel(null), 'Never');
  assert.equal(lib.formatDateLabel('nope'), 'Never');
  assert.equal(lib.shortDateLabel('nope'), 'nope', 'unparseable input is echoed, as before');
  assert.equal(lib.shortDateLabel(''), '');
  // Ages: one ladder, paired with the date, empty-label contracts unchanged.
  const iso = new Date(Date.now() - 3 * 86_400_000).toISOString();
  assert.equal(lib.formatRelativeTime(iso), K.fmtAge(iso));
  assert.equal(lib.relativeLabel(iso), K.fmtAge(iso));
  assert.equal(lib.relativeLabel(Date.parse(iso)), K.fmtAge(Date.parse(iso)));
  assert.match(lib.formatRelativeTime(iso), / · 3 days ago$/);
  assert.equal(lib.formatRelativeTime(null), '—');
  assert.equal(lib.formatRelativeTime('', 'never'), 'never');
  assert.equal(lib.formatRelativeTime('garbage'), 'Unknown');
  assert.equal(lib.formatScrapeAge(null), 'never');
  assert.equal(lib.formatPostAge(null), 'no posts yet');
  assert.equal(lib.formatIndexAge(null), 'not yet indexed');
  assert.equal(lib.relativeLabel(null), '—');
  assert.equal(lib.relativeLabel(null, null), null, 'a null empty label is honoured');
  assert.equal(lib.relativeLabel(0, 'Never'), 'Never');
  assert.equal(lib.relativeLabel('garbage', 'Never'), 'Never');
  // Windows and moments.
  assert.equal(lib.weekLabelFrom('2026-05-14'), 'May 11–17, 2026', 'export label: the year always prints');
  assert.equal(lib.weekLabelFrom('2026-04-30'), 'Apr 27 – May 3, 2026');
  assert.equal(lib.weekLabelFrom('2025-12-31'), 'Dec 29, 2025 – Jan 4, 2026');
  assert.equal(lib.weekLabelFrom('nope'), 'This week');
  assert.equal(lib.formatExportTime('2026-09-21T21:01:00Z'), K.fmtMoment('2026-09-21T21:01:00Z'));
  assert.equal(lib.formatExportTime(''), '');
  assert.equal(lib.formatExportTime('garbage'), 'garbage');
  // format.js dspRaw: the kernel day on the date portion as written, with the dataset year.
  clock.resetDatasetClock();
  assert.equal(fmt.dspRaw('2026-08-04'), 'Aug 4, 2026', 'unseeded clock: the year always prints');
  clock.setDatasetDate('2026-09-21');
  try {
    assert.equal(fmt.dspRaw('2026-08-04'), 'Aug 4');
    assert.equal(fmt.dspRaw('2025-08-04'), 'Aug 4, 2025');
    assert.equal(fmt.dspRaw('2026-08-04T23:30:00Z'), 'Aug 4', 'the date portion as written; no zone is invented');
  } finally {
    clock.resetDatasetClock();
  }
  assert.equal(fmt.dspRaw('sometime'), 'sometime');
  assert.equal(fmt.dspRaw(null), '');
  // pr() still makes the comma form unbreakable.
  assert.match(fmt.pr('stopped 2025-08-04'), /<span class="nd">Aug&nbsp;4,&nbsp;2025<\/span>/);
});

test('movementStatement: the comparison form, one-decimal percent, and the small-base rule', async () => {
  const fmt = await load('adapters/_shared/format.js');
  const clock = await load('adapters/_shared/dataset-clock.js');
  clock.setDatasetDate('2026-03-20');
  try {
    const m = fmt.movementStatement({ value: 18412, unit: 'followers', change: 312, from: '2026-03-02', to: '2026-03-15', observed: 12, expected: 14 });
    assert.equal(m.ok, true);
    assert.equal(m.text, '18,412 followers · +312 (+1.7%) · Mar 2 → Mar 15 · 13 days · 12/14 expected captures');
    const small = fmt.movementStatement({ value: 186, change: 109, from: '2026-03-02', to: '2026-03-09' });
    assert.equal(small.text, '186 · +109 vs 77 · Mar 2 → Mar 9 · 7 days', 'under 100 the base is named, no percent');
    assert.equal(fmt.movementStatement({ value: 186, change: null, from: '2026-03-02', to: '2026-03-09' }).reason, 'change');
    assert.equal(fmt.movementStatement({ value: 186, change: 5, base: null, from: 'x', to: 'y' }).reason, 'interval');
    // Fix round 2026-09-25: a MEASURED-ZERO baseline still refuses with the
    // typed reason 'zero' (as before the kernel) — never "+14 vs 0" or "0 vs 0".
    assert.equal(fmt.movementStatement({ value: 14, change: 14, from: '2026-03-02', to: '2026-03-09' }).reason, 'zero');
    assert.equal(fmt.movementStatement({ value: 0, change: 0, from: '2026-03-02', to: '2026-03-09' }).reason, 'zero');
    assert.equal(fmt.movementStatement({ value: 14, change: 14, base: 0, from: '2026-03-02', to: '2026-03-09' }).ok, false);
    // A missing baseline is 'missing', not a small base.
    assert.equal(fmt.movementStatement({ value: 14, change: 3, base: 'n/a', from: '2026-03-02', to: '2026-03-09' }).reason, 'missing');
    // A base of 1–99 names the base; a flat change says 0 against it.
    assert.equal(fmt.movementStatement({ value: 14, change: 0, from: '2026-03-02', to: '2026-03-09' }).text,
      '14 · 0 vs 14 · Mar 2 → Mar 9 · 7 days');
    // A loss prints U+2212 in the statement.
    assert.equal(fmt.movementStatement({ value: 346019, change: -269, from: '2026-03-14', to: '2026-03-20' }).text,
      '346,019 · \u2212269 (\u22120.1%) · Mar 14 → Mar 20 · 6 days');
    assert.match(m.html, /Mar&nbsp;2<\/span> → <span class="nd">Mar&nbsp;15<\/span> · 13 days/);
  } finally {
    clock.resetDatasetClock();
  }
});

test('one day basis: every lib.js day label agrees with the age beside it', async () => {
  // Fix round 2026-09-25. The verifier's case: 2026-09-22T03:00:00Z is Sep 21,
  // 10:00 PM Central. Before the fix formatDateLabel/shortDateLabel said
  // "Sep 22" (UTC) while formatRelativeTime/relativeLabel/formatExportTime said
  // Sep 21. Now all five print the same day.
  const K = await load('lib/passport-format.js');
  const lib = await load('lib.js');
  const instants = ['2026-09-22T03:00:00Z', '2026-09-22T04:59:00Z', '2026-09-22T05:00:00Z',
    '2026-03-08T07:30:00Z', '2025-12-31T23:30:00-06:00', '2026-01-01T02:00:00Z', 1790000000000];
  for (const x of instants) {
    const day = K.fmtDay(x);
    assert.equal(lib.formatDateLabel(x), day, `formatDateLabel ${x}`);
    assert.equal(lib.shortDateLabel(x), day, `shortDateLabel ${x}`);
    assert.ok(lib.relativeLabel(x).startsWith(day), `relativeLabel ${x} starts with ${day}`);
    assert.ok(lib.formatRelativeTime(x).startsWith(day), `formatRelativeTime ${x}`);
    assert.ok(lib.formatExportTime(x).startsWith(day), `formatExportTime ${x}`);
  }
  assert.match(lib.formatDateLabel('2026-09-22T03:00:00Z'), /^Sep 21(, 2026)?$/);
  assert.match(lib.formatExportTime('2026-09-22T03:00:00Z'), /^Sep 21(, 2026)?, 10:00 PM$/);
  // Bare days and UTC-midnight day encodings are printed exactly as stored,
  // so day-bucket labels (chart axes, snapshot dates) do not move.
  for (const [x, want] of [['2026-09-22', /^Sep 22/], ['2026-09-22T00:00:00Z', /^Sep 22/], ['2026-09-22T00:00:00.000Z', /^Sep 22/]]) {
    assert.match(lib.formatDateLabel(x), want, x);
    assert.match(lib.shortDateLabel(x), want, x);
  }
});

test('lib.js and format.js no longer format numbers or dates themselves (the kernel does)', () => {
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const fmtSrc = strip(fs.readFileSync(path.join(ROOT, 'adapters', '_shared', 'format.js'), 'utf8'));
  const libSrc = strip(fs.readFileSync(path.join(ROOT, 'lib.js'), 'utf8'));
  const BANNED = /\.toLocale(?:Date|Time)?String\(|Intl\.(?:DateTimeFormat|NumberFormat)|\.toFixed\(/;
  assert.doesNotMatch(fmtSrc, BANNED, 'format.js formats through the kernel only');
  // lib.js: only the formatter region is in scope (humanizers and palette code
  // below it are not number/date formatters).
  const start = libSrc.indexOf('export function finiteNumber');
  const end = libSrc.indexOf('export function formatElapsedClock');
  assert.ok(start > 0 && end > start, 'formatter region located');
  assert.doesNotMatch(libSrc.slice(start, end), BANNED, 'lib.js formatters delegate to the kernel');
  assert.match(libSrc, /from '\.\/lib\/passport-format\.js'/);
  assert.match(fmtSrc, /from '\.\.\/\.\.\/lib\/passport-format\.js'/);
  // The kernel imports nothing (lib.js and format.js both import it).
  const kSrc = strip(fs.readFileSync(path.join(ROOT, 'lib', 'passport-format.js'), 'utf8'));
  assert.doesNotMatch(kSrc, /^\s*import\s/m, 'the kernel has no imports');
  assert.doesNotMatch(kSrc, /\b(?:window|document|process)\.|\brequire\(|\bfetch\(/, 'the kernel is pure');
});
