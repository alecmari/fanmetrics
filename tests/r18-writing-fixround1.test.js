'use strict';

// tests/r18-writing-fixround1.test.js — release-18 writing unit, fix round 1.
// Regression pins for the supervisor's findings on the copy pass:
//   1 the "Engagement rate" head fits its column (wide and narrow pane)
//   2 "collector node" / "scrape results" / "Social scraping" are retired from
//     words people read (code identifiers stay)
//   3 empty states carry one action
//   4 the two-Macs Help figure matches its text (captures travel both ways)
//   6 the Activity empty state says which Mac it is about
//   7 error toasts point at a place that can actually help

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (rel) => 'file://' + path.join(SOCIAL, rel);
const read = (rel) => fs.readFileSync(path.join(SOCIAL, rel), 'utf8');

// ── 1 ─────────────────────────────────────────────────────────────────────────
// Measured in Electron with the bundled fonts: "Engagement rate" (Hanken
// 500/12px) + space + mono ⓘ + 4px gap + ▼ = 122.1px.
const ENG_HEAD_PX = 122.1;

test('fix 1: the Engagement rate column is wide enough for its head, label + padding, in both pane widths', () => {
  const c = read('styles/22-content-table.css');
  // 1.9 Task 12: the kit table has no <col> classes; the widths sit on the
  // head cells, Engagement rate is the ninth column.
  const wide = c.match(/^\.ctnt-chassis #content-ptable th:nth-child\(9\) \{ width: (\d+)px; \}/m);
  assert.ok(wide, 'the wide rule exists');
  assert.ok(+wide[1] >= ENG_HEAD_PX + 20, `wide column ${wide[1]}px holds 122px + 2×10px padding`);
  const narrowBlock = c.slice(c.indexOf('@container ctnttable (max-width: 700px)'));
  const narrow = narrowBlock.match(/th:nth-child\(9\) \{ width: (\d+)px; \}/);
  assert.ok(narrow, 'the narrow-pane rule exists');
  assert.ok(+narrow[1] >= ENG_HEAD_PX + 12, `narrow column ${narrow[1]}px holds 122px + 2×6px padding`);
  // The built stylesheet carries the same widths (styles.css is generated).
  const built = fs.readFileSync(path.join(SOCIAL, 'styles.css'), 'utf8');
  assert.match(built, new RegExp(`th:nth-child\\(9\\) \\{ width: ${wide[1]}px; \\}`));
  assert.match(built, new RegExp(`th:nth-child\\(9\\) \\{ width: ${narrow[1]}px; \\}`));
});

// ── 2 ─────────────────────────────────────────────────────────────────────────
function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('fix 2: retired collection words do not appear in renderer copy (comments and identifiers excepted)', () => {
  const RETIRED = [/collector node/i, /collector machine/i, /scrape results/i, /social scraping/i, /scrape sweep/i, /designated collector/i];
  const hits = [];
  for (const file of walk(SOCIAL)) {
    const rel = path.relative(SOCIAL, file);
    // Owned by another team tonight; reported to the supervisor instead.
    if (rel.startsWith(path.join('screens', 'welcome'))) continue;
    const src = stripComments(fs.readFileSync(file, 'utf8'));
    for (const re of RETIRED) if (re.test(src)) hits.push(`${rel}: ${re}`);
  }
  assert.deepEqual(hits, []);
});

test('fix 2: the Connections lane and the data census row use the glossary words', async () => {
  const { CONNECTION_LANES, CAPTURE_FIRST_FRAMING } = await import(url('adapters/connections-adapter.js'));
  const node = CONNECTION_LANES.find((l) => l.id === 'node');
  assert.equal(node.label, 'Social sweeps');
  assert.match(CAPTURE_FIRST_FRAMING.body, /^Social sweeps run only on the owner’s Mac\./);
  const data = read('screens/settings/sections/data.js');
  assert.match(data, /label: 'Collected sweep and capture pages'/);
  assert.match(read('screens/settings/workspace.js'), /Notifies you when a sweep finishes/);
});

// ── 3 ─────────────────────────────────────────────────────────────────────────
test('fix 3: the never-configured Releases empty state offers one action', async () => {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const html = renderDiscographyView(null, {});
  // 1.9 Plan D Releases Task 5: the kit empty state, one line and one action.
  assert.match(html, /Releases appear after the first streaming capture\./);
  assert.equal((html.match(/<button/g) || []).length, 1, 'one button');
  assert.match(html, /data-action="route" data-route="connections"[^>]*>[\s\S]*Open Connections/);
  assert.ok(!renderDiscographyView(null, { collectRole: 'reader' }).includes('<button'), 'a reader gets no action');
});

// ── 4 ─────────────────────────────────────────────────────────────────────────
test('fix 4: the two-Macs figure shows captures on both Macs and travelling both ways', async () => {
  const { FIGURES } = await import(url('help/figures.js'));
  const svg = FIGURES['two-macs'].html;
  const recv = svg.slice(svg.indexOf('Receiving Mac'));
  assert.match(recv, /Captures streaming/, 'the receiving card says managers capture there too');
  assert.ok(!svg.includes('Has Connections'), 'the owner-only Connections line is gone');
  assert.match(svg, />numbers</);
  assert.match(svg, />captures</);
  // One one-way arrow (shaft + head) and one two-way arrow (shaft + two heads).
  assert.equal((svg.match(/class="hlp-f-arrow"/g) || []).length, 5);
  assert.match(FIGURES['two-macs'].caption, /captures travel both ways/i);
});

// ── 6 ─────────────────────────────────────────────────────────────────────────
test('fix 6: the Activity empty state is about THIS Mac', async () => {
  const { renderActivityPanel } = await import(url('layout/activity-panel.js'));
  const empty = { runs: [], inFlight: [], failedLast24h: 0, successLast24h: 0, generatedAt: null };
  const recv = renderActivityPanel(empty, {});
  assert.match(recv, /This Mac does not run sweeps, so none are listed here\./);
  assert.ok(!recv.includes('after the owner’s Mac runs'), 'no promise a receiving Mac cannot keep');
  const owner = renderActivityPanel(empty, { sweepsHere: true });
  assert.match(owner, /after this Mac runs its first sweep/);
  assert.match(read('app.js'), /renderActivityPanel\(state\.activity\.data, \{ scrapeSteps: state\.scrapeSteps, sweepsHere: automatedScrapingEnabledFrom\(state\) \}\)/);
});

// ── 7 ─────────────────────────────────────────────────────────────────────────
test('fix 7: error toasts send people where the answer is', () => {
  const app = read('app.js');
  assert.ok(!app.includes('Check Status for the account that failed'), 'Status does not list failed runs');
  assert.ok(!app.includes('if it keeps failing, open Status'), 'Status does not show handler errors');
  assert.match(app, /The sweep didn’t finish\. Open Activity to see which account failed, then try again\./);
});
