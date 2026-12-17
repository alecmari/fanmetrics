import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const testsDir = dirname(fileURLToPath(import.meta.url));
const root = join(testsDir, '..');
const indexHtml = readFileSync(join(root, 'renderer/index.html'), 'utf8');
const loaderSource = readFileSync(join(root, 'renderer/css-loader.js'), 'utf8');

function makeDocument({ staticStylesheet = true } = {}) {
  const links = [];
  const rootElement = { dataset: {}, style: {} };

  function makeLink() {
    const attrs = {};
    return {
      get id() { return attrs.id || ''; },
      set id(value) { attrs.id = value; },
      get rel() { return attrs.rel || ''; },
      set rel(value) { attrs.rel = value; },
      get href() { return attrs.href || ''; },
      set href(value) { attrs.href = value; },
      setAttribute(name, value) { attrs[name] = String(value); },
      getAttribute(name) { return attrs[name] ?? null; },
    };
  }

  const head = {
    appendChild(node) { links.push(node); return node; },
    querySelectorAll(selector) {
      assert.equal(selector, 'link[rel="stylesheet"]');
      return links.filter((link) => link.rel === 'stylesheet');
    },
  };
  const document = {
    head,
    documentElement: rootElement,
    createElement(tag) {
      assert.equal(tag, 'link');
      return makeLink();
    },
    getElementById(id) {
      return links.find((link) => link.id === id) || null;
    },
  };

  if (staticStylesheet) {
    const link = makeLink();
    link.id = 'social-stylesheet';
    link.rel = 'stylesheet';
    link.href = 'social/styles.css';
    head.appendChild(link);
  }
  return { document, links };
}

function executeLoader(document) {
  vm.runInNewContext(loaderSource, {
    document,
    navigator: { platform: 'MacIntel' },
    localStorage: { getItem() { return null; } },
    window: { matchMedia() { return { matches: false }; } },
  }, { filename: 'renderer/css-loader.js' });
}

test('the built stylesheet exists and is statically discovered before css-loader and app', () => {
  assert.ok(statSync(join(root, 'renderer/social/styles.css')).size > 0, 'built CSS must be present');

  const stylesheet = indexHtml.indexOf('<link id="social-stylesheet" rel="stylesheet" href="social/styles.css">');
  const loader = indexHtml.indexOf('<script src="css-loader.js"></script>');
  const app = indexHtml.indexOf('<script src="app.js" type="module"></script>');
  assert.notEqual(stylesheet, -1, 'index.html must contain the canonical static stylesheet link');
  assert.ok(stylesheet < loader, 'the stylesheet must precede css-loader');
  assert.ok(stylesheet < app, 'the stylesheet must precede the app module');
  assert.ok(loader < app, 'css-loader must retain its prepaint work before app startup');
});

test('css-loader reuses the canonical static link without duplicate injection', () => {
  const { document, links } = makeDocument();
  const staticLink = links[0];
  executeLoader(document);
  executeLoader(document);
  assert.equal(links.length, 1, 'running the loader repeatedly must not append duplicate links');
  assert.equal(links[0], staticLink, 'the static link must be the loaded stylesheet');
  assert.equal(links[0].href, 'social/styles.css');
});

test('css-loader retains a fail-soft fallback when the static link is absent', () => {
  const { document, links } = makeDocument({ staticStylesheet: false });
  executeLoader(document);
  executeLoader(document);
  assert.equal(links.length, 1, 'fallback injection must still be idempotent');
  assert.equal(links[0].id, 'social-stylesheet');
  assert.equal(links[0].rel, 'stylesheet');
  assert.equal(links[0].href, 'social/styles.css');
});

test('css-loader fails closed when an identified stylesheet points elsewhere', () => {
  const { document, links } = makeDocument();
  links[0].href = 'https://unexpected.invalid/social/styles.css';
  executeLoader(document);
  assert.equal(links.length, 2, 'an unrelated stylesheet must not satisfy the canonical-link contract');
  assert.equal(links[1].href, 'social/styles.css');
});
