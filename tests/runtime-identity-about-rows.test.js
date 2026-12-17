'use strict';

// U1.2 / F-01 — the Settings → Diagnostics "About" build rows.
//
// The point of the rows is that the app SAYS which build is running. So the
// pins are: the values come from the build-identity DTO threaded on ctx, the
// absent case renders the typed-absent stamp rather than a plausible-looking
// constant, and nothing on the surface is interpolated unescaped.

const { test } = require('node:test');
const assert = require('node:assert/strict');

let renderDiagnosticsSection;
let NOT_A_CAPTURE;

async function _load() {
  if (!renderDiagnosticsSection) {
    const mod = await import('../renderer/social/screens/settings/sections/diagnostics.js');
    renderDiagnosticsSection = mod.renderDiagnosticsSection;
    NOT_A_CAPTURE = (await import('../renderer/social/components/stamp.js')).NOT_A_CAPTURE;
  }
}

// row()'s value slot runs through nw(), which escapes AND makes the value
// unbreakable — every space becomes &nbsp;. Compare against that rendering
// rather than the plain string.
function _nw(s) {
  return String(s).replace(/ /g, '&nbsp;');
}

function _ctx(over) {
  return Object.assign({
    appVersion: '1.5.0',
    buildIdentity: {
      version: '1.5.0',
      shortSha: 'b069318',
      generation: 'V5 Signal',
      packaged: false,
    },
    organization: null,
  }, over || {});
}

test('About rows print the running build version, revision and generation', async () => {
  await _load();
  const html = renderDiagnosticsSection(null, _ctx());
  assert.match(html, /1\.5\.0/);
  assert.match(html, /b069318/);
  assert.ok(html.includes(_nw('V5 Signal')));
  // A dev build says so beside its generation.
  assert.ok(html.includes(_nw('development build')));
});

test('a packaged build shows the generation with no development tag', async () => {
  await _load();
  const html = renderDiagnosticsSection(null, _ctx({
    buildIdentity: { version: '1.5.0', shortSha: null, generation: 'V5 Signal', packaged: true },
  }));
  assert.ok(html.includes(_nw('V5 Signal')));
  assert.ok(!html.includes(_nw('development build')));
});

test('an absent revision renders the typed-absent stamp, never a fabricated sha', async () => {
  await _load();
  const html = renderDiagnosticsSection(null, _ctx({
    buildIdentity: { version: '1.5.0', shortSha: null, generation: 'V5 Signal', packaged: true },
  }));
  assert.ok(html.includes(_nw(NOT_A_CAPTURE)));
  assert.ok(!/b069318/.test(html));
  assert.ok(!/\bnull\b/.test(html));
});

test('no build-identity at all leaves both new rows in their absent state', async () => {
  await _load();
  const html = renderDiagnosticsSection(null, _ctx({ buildIdentity: null }));
  assert.ok(html.includes('Source revision'));
  assert.ok(html.includes('Design generation'));
  assert.ok(html.includes(_nw(NOT_A_CAPTURE)));
});

test('the build rows carry no inline on* handler and escape their values', async () => {
  await _load();
  const html = renderDiagnosticsSection(null, _ctx({
    buildIdentity: {
      version: '1.5.0',
      shortSha: '<img src=x onerror=alert(1)>',
      generation: '"><script>alert(2)</script>',
      packaged: false,
    },
  }));
  assert.ok(!/<script/i.test(html));
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html));
  // The payload survives only in escaped form — never as live markup.
  assert.ok(!/<img/i.test(html));
  assert.match(html, /&lt;img/);
});
