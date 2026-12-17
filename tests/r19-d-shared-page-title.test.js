'use strict';

// tests/r19-d-shared-page-title.test.js — 1.9 Plan D, Group 0, Task 2: one
// page title. pageTitle() in components/page-anatomy.js draws the one <h1>
// (the one place the display face is set for a title); pageHead draws its
// title through it. Under renderer/social/screens/** an <h1 appears only
// through pageTitle/pageHead, beyond a shrinking allow-list; the display face
// (var(--font-display)) appears outside the title only in a shrinking list of
// partials. A screen group that moves its title deletes its row from ALLOW.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');

// <h1 counts measured on claude/1.9-d-screens at 9be6159d (after the Plan B merge).
const ALLOW = {
  'screens/connections/cx-view.js': 1,
  'screens/connections/team-capture-view.js': 1,
  'screens/event-calendar/index.js': 1,
  'screens/event-calendar/view.js': 1,
  'screens/explore/audience.js': 2,
  'screens/explore/questions/library-view.js': 1,
  'screens/files/view.js': 1,
  'screens/kit/index.js': 1,
  'screens/onboarding/login.js': 1,
  'screens/onboarding/view.js': 1,
  'screens/present/index.js': 1,
  'screens/present/view.js': 3,
  'screens/roster/view.js': 1,
  'screens/settings/row.js': 1,
  'screens/status/view.js': 2,
  'screens/welcome/view.js': 1,
};
// speakerSheetHtml writes its own printed HTML document, not a screen.
const PRINTED = { 'screens/present/view.js': 1 };
// var(--font-display) uses (CSS comments stripped) outside 00-*, 01-* and
// 07-page-anatomy.css, measured at the same commit. A use written with a
// fallback, var(--font-display, …), counts too.
const FONT_ALLOW = {
  '20-explore.css': 2,
  '20-kit-page.css': 1,
  '20-status.css': 1,
  '20-welcome.css': 1,
  '22-explore-aud.css': 1,
  '22-explore-rpt.css': 1,
  '30-present.css': 1,
};

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

/** file (relative to renderer/social) -> matches of /<h1[\s>]/g, files with none left out. */
function h1Counts(rel) {
  const out = {};
  for (const f of walk(path.join(SOCIAL, rel))) {
    const n = (fs.readFileSync(f, 'utf8').match(/<h1[\s>]/g) || []).length;
    if (n) out[path.relative(SOCIAL, f).split(path.sep).join('/')] = n;
  }
  return out;
}

/** partial -> var(--font-display) uses, comments stripped; skips 00-*, 01-*, 07-page-anatomy.css. */
function fontDisplayCounts(rel) {
  const out = {};
  for (const b of fs.readdirSync(path.join(SOCIAL, rel)).sort()) {
    if (!b.endsWith('.css') || /^0[01]-/.test(b) || b === '07-page-anatomy.css') continue;
    const css = fs.readFileSync(path.join(SOCIAL, rel, b), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const n = (css.match(/var\(\s*--font-display\s*[,)]/g) || []).length;
    if (n) out[b] = n;
  }
  return out;
}

let PA;
test.before(async () => {
  PA = await import(pathToFileURL(path.join(SOCIAL, 'components', 'page-anatomy.js')).href);
});

test('pageTitle draws the one title, escaped, with its options', () => {
  assert.equal(PA.pageTitle({ text: 'Releases & <b>' }), '<h1 class="pa-title">Releases &amp; &lt;b&gt;</h1>');
  assert.equal(PA.pageTitle({ text: 'Audience', id: 'aud-detail-title', focusable: true }),
    '<h1 class="pa-title" id="aud-detail-title" tabindex="-1">Audience</h1>');
  assert.equal(PA.pageTitle({ text: 'A', id: 'x"y' }), '<h1 class="pa-title" id="x&quot;y">A</h1>');
  assert.match(PA.pageTitle({ text: 'Molten', vt: { kind: 'release', id: 'r1', part: 'title', role: 'detail' } }), /^<h1 class="pa-title" data-vt-detail="[^"]+">Molten<\/h1>$/);
  assert.throws(() => PA.pageTitle({ text: '' }), /pageTitle: text is required/);
  assert.throws(() => PA.pageTitle({ text: '   ' }), /text is required/);
  assert.throws(() => PA.pageTitle(), /text is required/);
});
test('pageHead draws its title through pageTitle (markup unchanged)', () => {
  assert.match(PA.pageHead({ title: 'Releases' }), /<h1 class="pa-title">Releases<\/h1>/);
  assert.equal(PA.pageHead({ title: 'Releases', id: 'rel-head' }),
    '<header class="pa-head" id="rel-head"><div class="pa-head__text"><h1 class="pa-title">Releases</h1></div></header>');
  assert.match(PA.pageHead({}), /<h1 class="pa-title"><\/h1>/, 'an empty title still draws as before, never throws');
});
test('no screen draws its own <h1> beyond the shrinking allow-list', () => {
  const counts = h1Counts('screens');
  for (const [file, n] of Object.entries(counts)) {
    const allowed = (ALLOW[file] || 0) + (PRINTED[file] || 0);
    assert.ok(n <= allowed, `${file} draws ${n} <h1>; allowed ${allowed}. Use pageTitle() from components/page-anatomy.js`);
  }
});
test('the allow-list only shrinks: a row whose <h1> is gone must be removed', () => {
  const counts = h1Counts('screens');
  for (const [file, n] of Object.entries(ALLOW)) assert.equal((counts[file] || 0) - (PRINTED[file] || 0), n, `${file}: lower its row to what it holds`);
});
test('Fraunces is the title face only, beyond the shrinking partial list', () => {
  assert.deepEqual(fontDisplayCounts('styles'), FONT_ALLOW);
});
