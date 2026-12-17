'use strict';

// tests/connections-fluid-width-css.test.js — regression guard for the OSB
// fix round's width conformance (SCOPE-DEBT.md "OSB wave verdicts + director
// rulings": "Connections shares the 1360px .page cap Explore just shed
// (fluid per CONNECTIONS-REFINED :84-87) — folded into the OSB fix round").
//
// `view.js` wraps the Connections board in the shared `.page` class
// (00-base.css: `max-width:1360px; margin:0 auto`), the same app-wide cap
// every single-column screen uses. CONNECTIONS-REFINED.html's own `#page`
// (:84-87) carries no such cap — it is a FLUID
// `flex:1 1 auto; display:grid; grid-template-columns:minmax(0,1fr) 340px`
// that fills the true content edge. This mirrors OSB-4's Explore fix
// (`.page.expl-chassis { max-width: none; }`, 20-explore.css) scoped to
// `.cnxb` (the Connections board root, screens/connections/view.js) only —
// no other screen's `.page` cap is touched.
//
// Pinned directly on the CSS declaration (source partial AND the generated
// bundle, so a rebuild-forgot-to-run regression is caught too), the same
// pattern tests/osb3-chrome-gap-css.test.js uses.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '20-connections.css');
const BUNDLE = path.join(ROOT, 'renderer', 'social', 'styles.css');
const BASE = path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css');

const read = (f) => fs.readFileSync(f, 'utf8');

// CSS comments stripped the same way osb3-chrome-gap-css.test.js does it
// (open `/*` to the first `*/`), so this fix's own explanatory comment
// (which quotes the OLD 1360px cap in prose) can never satisfy — or trip —
// an assertion about the LIVE declaration.
function stripComments(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

// The declaration block body for the FIRST top-level (non-nested) rule whose
// selector matches exactly, after whitespace normalisation.
function ruleBody(css, selector) {
  const want = selector.replace(/\s+/g, ' ').trim();
  const re = new RegExp(
    want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\ /g, '\\s+') + '\\s*\\{',
  );
  const m = re.exec(css);
  if (!m) return null;
  const start = m.index + m[0].length;
  const end = css.indexOf('}', start);
  if (end === -1) return null;
  return css.slice(start, end);
}

function maxWidthValue(body) {
  const m = /max-width\s*:\s*([^;]+);/.exec(body);
  return m ? m[1].trim() : null;
}

const partial = stripComments(read(PARTIAL));
const bundle = stripComments(read(BUNDLE));
const base = stripComments(read(BASE));

test('OSB fix round: the shared .page rule keeps its 1360px cap unmodified (this fix is scoped to Connections only — Content/Music/Data/Admin still measure the real, shared cap)', () => {
  const body = ruleBody(base, '.page');
  assert.ok(body != null, '.page rule must still exist in 00-base.css');
  assert.strictEqual(maxWidthValue(body), '1360px',
    `the shared .page rule must be untouched (max-width:1360px) — got "${(body || '').trim()}"`);
});

test('OSB fix round: .page.cnxb overrides the shared cap to fluid, in the source partial (CONNECTIONS-REFINED.html:84-87 draws #page with no max-width)', () => {
  const body = ruleBody(partial, '.page.cnxb');
  assert.ok(body != null, '.page.cnxb override must exist in 20-connections.css');
  assert.strictEqual(maxWidthValue(body), 'none',
    `.page.cnxb must declare max-width:none — got "${(body || '').trim()}"`);
});

test('OSB fix round: the compiled bundle (renderer/social/styles.css) agrees with the source partial — no stale-bundle regression', () => {
  const body = ruleBody(bundle, '.page.cnxb');
  assert.ok(body != null, '.page.cnxb override must exist in the compiled bundle');
  assert.strictEqual(maxWidthValue(body), 'none',
    `compiled .page.cnxb must declare max-width:none — got "${(body || '').trim()}"; run npm run build:css`);
});

test('OSB fix round regression net: Explore keeps its own OSB-4 precedent (.page.expl-chassis, max-width:none) — guards against the same fluid-width fix regressing there while Connections is touched', () => {
  const explorePartial = stripComments(
    read(path.join(ROOT, 'renderer', 'social', 'styles', '20-explore.css')),
  );
  const body = ruleBody(explorePartial, '.page.expl-chassis');
  assert.ok(body != null, '.page.expl-chassis override must still exist');
  assert.strictEqual(maxWidthValue(body), 'none',
    `expected max-width:none, got "${(body || '').trim()}"`);
});
