// 2026-09-25 optimize-16 w0b — unit 0.6: the FORMAT GATE, in WARN mode.
//
// DESIGN-1.6 §4.2: every date and number the app prints goes through the
// format kernel (renderer/social/lib/passport-format.js). Wave 2 moves each
// screen onto it; until then this gate REPORTS the places that still format a
// date or a number by hand, and never fails on them. Wave 3 (unit 3.2) flips
// it to fail mode by setting FAIL_MODE = true once the offender list is empty.
//
// It also lints rendered fixture HTML with the kernel's own §4.2 lint
// (`formatLint`), again as a report.
//
// What does fail here: the gate's own machinery (the scan must find files,
// the kernel must be excluded, the patterns must still match what they claim).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FAIL_MODE = false;

const ROOT = path.join(__dirname, '..', 'renderer', 'social');
const KERNEL_REL = 'lib/passport-format.js';

// Hand formatting the kernel replaces. Each pattern names the kernel function
// to use instead, so the report is actionable.
const PATTERNS = [
  { key: 'date:toLocaleDateString', re: /\.toLocale(?:Date|Time)String\(/g, use: 'fmtDay / fmtMoment' },
  { key: 'date:Intl.DateTimeFormat', re: /Intl\.DateTimeFormat\b/g, use: 'fmtDay / fmtMoment' },
  { key: 'date:toLocaleString-with-date-options', re: /\.toLocaleString\([^)]*\b(?:month|hour|weekday|timeZone)\b/g, use: 'fmtMoment' },
  { key: 'date:month-name-array', re: /\[\s*['"]Jan['"]\s*,\s*['"]Feb['"]/g, use: 'fmtDay / fmtAxis' },
  { key: 'date:iso-slice-shown', re: /toISOString\(\)\.slice\(0,\s*10\)\s*\)?\s*\}?\s*<\//g, use: 'fmtDay' },
  // Fix round 2026-09-25: hand-rolled relative ages. §4.2 has ONE age ladder
  // (fmtAge, always paired with its date); a bare "3d ago" / "2h ago" / "1w ago"
  // is a second scale, and a hand-built "N days ago" is a third.
  { key: 'date:bare-age', re: /\$\{[^}]+\}\s?[dhmw] ago|['"`]\s?[dhmw] ago/g, use: 'fmtAge' },
  { key: 'date:hand-age-words', re: /\$\{[^}]+\}\s?(?:min|mins|hr|hrs|hours?|days?|weeks?|months?)\s+ago|['"`]\s?(?:min|mins|hr|hrs|hours?|days?|weeks?|months?) ago/g, use: 'fmtAge / fmtAgeWords' },
  { key: 'number:toLocaleString', re: /\.toLocaleString\(\s*(?:EN_US|['"]en-US['"])?\s*\)/g, use: 'fmtCount' },
  { key: 'number:Intl.NumberFormat', re: /Intl\.NumberFormat\b/g, use: 'fmtCount / fmtPct' },
  { key: 'number:hand-percent', re: /\.toFixed\(\s*\d\s*\)\s*\}?\s*\+?\s*['"`]?%/g, use: 'fmtPct' },
  // Fix round 2026-09-25: a percent interpolated by hand prints a hyphen minus
  // ("-5.6%") beside lib.js counts that now print U+2212 ("−767"): each site
  // is a mixed-glyph cell until wave 2 moves it onto fmtPct.
  { key: 'number:hand-percent-interp', re: /\$\{[^}]*(?:pct|Pct|percent|Percent)[^}]*\}%/g, use: 'fmtPct' },
  { key: 'number:hand-compact', re: /\)\s*\+\s*['"][kKM]['"]/g, use: 'fmtCompact' },
];

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

function scan() {
  const files = walk(ROOT).map((f) => path.relative(ROOT, f).split(path.sep).join('/'));
  const offenders = [];
  for (const rel of files) {
    if (rel === KERNEL_REL) continue;
    const src = stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    for (const p of PATTERNS) {
      p.re.lastIndex = 0;
      let m;
      while ((m = p.re.exec(src)) !== null) {
        const line = src.slice(0, m.index).split('\n').length;
        offenders.push({ file: rel, line, key: p.key, use: p.use });
      }
    }
  }
  return { files, offenders };
}

test('format gate (WARN): hand-rolled date and number formatting outside the kernel', (t) => {
  const { files, offenders } = scan();
  assert.ok(files.length > 100, 'the scan sees the renderer tree');
  assert.ok(files.includes(KERNEL_REL), 'the kernel exists and is the one exclusion');
  // The age scan must see the dialects it was written for (while they exist,
  // WARN mode reports them; once wave 2 removes them this list may shrink).
  const ageSites = offenders.filter((o) => o.key === 'date:bare-age' || o.key === 'date:hand-age-words');
  t.diagnostic(`format gate: ${ageSites.length} hand-rolled relative ages outside fmtAge`);
  for (const o of ageSites) t.diagnostic(`  age: ${o.file}:${o.line} ${o.key}`);
  const byKey = {};
  const byFile = {};
  for (const o of offenders) {
    byKey[o.key] = (byKey[o.key] || 0) + 1;
    byFile[o.file] = (byFile[o.file] || 0) + 1;
  }
  const top = Object.entries(byFile).sort((a, b) => b[1] - a[1]).slice(0, 25);
  const lines = [
    `format gate: ${offenders.length} hand-formatting sites in ${Object.keys(byFile).length} files (WARN mode, not failing)`,
    ...Object.entries(byKey).sort((a, b) => b[1] - a[1]).map(([k, n]) => `  ${k}: ${n}`),
    '  top files:',
    ...top.map(([f, n]) => `    ${f}: ${n}`),
  ];
  for (const l of lines) t.diagnostic(l);
  if (process.env.FORMAT_GATE_VERBOSE) {
    for (const o of offenders) t.diagnostic(`${o.file}:${o.line} ${o.key} → use ${o.use}`);
  }
  if (FAIL_MODE) assert.deepEqual(offenders, [], 'every date and number goes through the format kernel');
});

test('format gate machinery: the patterns match what they claim and skip comments', () => {
  const hit = (key, s) => {
    const p = PATTERNS.find((x) => x.key === key);
    p.re.lastIndex = 0;
    return p.re.test(stripComments(s));
  };
  assert.ok(hit('date:toLocaleDateString', "d.toLocaleDateString('en-US', { month: 'short' })"));
  assert.ok(hit('date:Intl.DateTimeFormat', 'new Intl.DateTimeFormat("en-US")'));
  assert.ok(hit('date:toLocaleString-with-date-options', "d.toLocaleString(EN_US, { month: 'short', hour: 'numeric' })"));
  assert.ok(hit('date:month-name-array', "const M = ['Jan', 'Feb', 'Mar'];"));
  assert.ok(hit('number:toLocaleString', 'n.toLocaleString()'));
  assert.ok(hit('number:toLocaleString', 'n.toLocaleString(EN_US)'));
  assert.ok(hit('number:hand-percent', "(p * 100).toFixed(1) + '%'"));
  assert.ok(hit('number:hand-compact', "(v / 1000).toFixed(1) + 'k'"));
  // The age dialects the fix round found (streaming-freshness.js, pitch-roi.js,
  // connections-runs-adapter.js, status-table.js):
  for (const src of ['return `${minutes}m ago`;', 'return `${hours}h ago`;', 'return `${days}d ago`;',
    'return `${Math.floor(days / 7)}w ago`;', "' (' + newestAge + 'd ago)'", "+ 'd ago; those days'"]) {
    assert.ok(hit('date:bare-age', src), `bare age: ${src}`);
  }
  assert.ok(hit('date:hand-age-words', "return g + ' days ago';"));
  assert.ok(hit('number:hand-percent-interp', "`${d.pctChange > 0 ? '+' : ''}${d.pctChange}%`"));
  assert.ok(!hit('number:hand-percent-interp', 'style="width:${w}%"'), 'a CSS width is not a percent figure');
  assert.ok(hit('date:hand-age-words', 'title="Pitched ${card.ageDays} days ago"'));
  assert.ok(!hit('date:bare-age', "const label = 'ago';"), 'the word alone is not an age');
  assert.ok(!hit('date:bare-age', '// `${days}d ago`'), 'commented ages are skipped');
  assert.ok(!hit('number:toLocaleString', '// n.toLocaleString()'), 'line comments are skipped');
  assert.ok(!hit('date:toLocaleDateString', '/* d.toLocaleDateString() */'), 'block comments are skipped');
  assert.ok(!hit('number:toLocaleString', "d.toLocaleString(EN_US, { month: 'short' })"), 'a date call is not a number call');
});

test('rendered-copy lint (WARN): the §4.2 lint over fixture HTML from shared renderers', async (t) => {
  const K = await import(pathToFileURL(path.join(ROOT, KERNEL_REL)).href);
  const text = (html) => String(html).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
  const samples = [];
  // 1.9 Plan A: the post-drawer fixture went with layout/post-drawer.js (unreachable, removed).
  const lib = await import(pathToFileURL(path.join(ROOT, 'lib.js')).href);
  samples.push(['lib formatters', [
    lib.formatDateLabel('2026-09-21'), lib.shortDateLabel('2026-09-21'), lib.shortDateLabel('2026-01-09', true),
    lib.formatRelativeTime(new Date(Date.now() - 3 * 86_400_000).toISOString()), lib.relativeLabel(Date.now() - 90 * 60_000),
    lib.weekLabelFrom('2026-04-30'), lib.formatExportTime('2026-09-21T21:01:00Z'),
    lib.formatFullNumber(-269), lib.formatCompactNumber(36802), lib.formatCompactNumber(-1500), lib.formatPostNumber(25_900),
  ].join(' | ')]);
  let total = 0;
  for (const [name, html] of samples) {
    const found = K.formatLint(text(html));
    total += found.length;
    for (const f of found) t.diagnostic(`${name}: ${f.rule} → "${f.match}"`);
  }
  t.diagnostic(`rendered-copy lint: ${total} finding(s) across ${samples.length} fixtures (WARN mode)`);
  // The kernel-backed formatters themselves are held to the lint (fail mode):
  assert.deepEqual(K.formatLint(samples[0][1]), [], 'lib.js formatter output passes the §4.2 lint');
  if (FAIL_MODE) assert.equal(total, 0);
});
