import test from 'node:test';
import assert from 'node:assert/strict';
import { pageHead, panel, panelFoot, pageWrap } from '../renderer/social/components/page-anatomy.js';

test('pageHead escapes values and attaches the tip to the last chip', () => {
  const h = pageHead({ title: '<b>R</b>', kicker: 'k<', chips: [{ label: 'A', value: '1' }, { label: 'B&', value: '<2>', tone: 'warn' }], tip: 'why "x"' });
  assert.ok(!h.includes('<b>R'));
  assert.ok(h.includes('&lt;b&gt;R'));
  assert.ok(h.includes('&lt;2&gt;'));
  assert.match(h, /<span class="pa-meta__end"><span class="pa-chip pa-chip--warn">[\s\S]*<\/span><button[^>]*fk-tip[\s\S]*<\/button><\/span>/);
  assert.equal((h.match(/pa-meta__end/g) || []).length, 1);
});

test('no empty tip and no empty meta row', () => {
  const h = pageHead({ title: 'T', chips: [{ label: 'A', value: 'x' }], tip: '  ' });
  assert.ok(!h.includes('fk-tip'));
  assert.ok(!h.includes('pa-meta__end'));
  assert.ok(!pageHead({ title: 'T' }).includes('pa-meta'));
});

test('actions are trusted html; chips with no text are dropped', () => {
  const h = pageHead({ title: 'T', actions: '<button>Go</button>', chips: [{ label: '', value: '' }] });
  assert.ok(h.includes('<div class="pa-head__actions"><button>Go</button></div>'));
  assert.ok(!h.includes('pa-chip'));
});

test('panel: labelled, escaped, foot optional', () => {
  const p = panel({ id: 'p1', title: 'A<b>', chips: [{ label: 'x', value: 'y' }], tip: 't', body: '<i>ok</i>', foot: panelFoot('note <1>', { tip: 'more' }) });
  assert.ok(p.includes('aria-labelledby="p1-t"') && p.includes('id="p1-t"'));
  assert.ok(p.includes('A&lt;b&gt;') && p.includes('note &lt;1&gt;'));
  assert.ok(p.includes('<i>ok</i>') && p.includes('class="pa-foot"'));
  assert.ok(!panel({ title: 'T', body: '' }).includes('pa-foot'));
  assert.equal(panelFoot(''), '');
});

test('pageWrap wraps', () => {
  assert.equal(pageWrap('x'), '<div class="pa-wrap">x</div>');
});

import fs from 'node:fs';
test('bundle: .pa-head__actions and no .pa-* selector defined outside 07', () => {
  const dir = new URL('../renderer/social/styles/', import.meta.url);
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.css') || f.startsWith('07-page-anatomy')) continue;
    // design-17: a page may SCOPE an anatomy class under its own root (`.catr > .pa-head`,
    // `.rp-panel .pa-foot`); what is forbidden is a standalone definition, i.e. a selector
    // that STARTS with the .pa-* class. Comments are ignored.
    const raw = fs.readFileSync(new URL(f, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const css = [...raw.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].map((m) => m[1].split(',').map((x) => x.trim()).filter((x) => /^\.pa-/.test(x)).join('\n')).join('\n');
    for (const cls of ['pa-head', 'pa-head__text', 'pa-head__actions', 'pa-kicker', 'pa-title', 'pa-meta', 'pa-meta__end', 'pa-chip', 'pa-panel', 'pa-panel__head', 'pa-panel__title', 'pa-panel__meta', 'pa-panel__control', 'pa-panel__body', 'pa-foot', 'pa-grid', 'pa-wrap']) {
      assert.ok(!new RegExp('^\\.' + cls + '(?![\\w-])', 'm').test(css), `${f} redefines .${cls}`);
    }
  }
  const mine = fs.readFileSync(new URL('07-page-anatomy.css', dir), 'utf8');
  assert.ok(/repeat\(2, minmax\(0, 1fr\)\)/.test(mine));
  assert.ok(/\.pa-grid \+ \.pa-panel/.test(mine));
});
