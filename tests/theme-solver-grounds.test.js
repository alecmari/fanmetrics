'use strict';

// The theme solver mirrors the CSS ladder because it must run without parsing
// stylesheets at boot. This test is the required parity lock: a CSS ladder
// edit cannot leave contrast solves or themeVars' legacy compatibility map on
// an unpainted --bg/--surface value.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css'), 'utf8');
const THEME = path.join(ROOT, 'renderer', 'social', 'theme.js');

function cssGrounds(mode) {
  const selector = mode === 'light' ? 'html[data-mode="light"], :root {' : 'html[data-mode="dark"] {';
  const start = CSS.indexOf(selector);
  const block = CSS.slice(start, CSS.indexOf('\n}', start));
  const hue = Number(/--sub-h:\s*(\d+)/.exec(block)?.[1]);
  const parse = (name) => {
    const match = new RegExp(`--${name}:\\s*oklch\\(\\s*([\\d.]+)%\\s+([\\d.]+)\\s+var\\(--sub-h\\)\\)`).exec(block);
    assert.ok(match, `could not parse painted --${name} in ${mode} CSS ladder`);
    return [Number(match[1]), Number(match[2]), hue];
  };
  return {
    '--bg': parse('sf-base'), '--bg-2': parse('sf-sunken'), '--bg-3': parse('sf-sunken-2'),
  };
}

function themeAliases(mode) {
  const url = pathToFileURL(THEME).href;
  const script = `import { themeVars } from ${JSON.stringify(url)}; console.log(JSON.stringify(themeVars({ mode: ${JSON.stringify(mode)}, preset: 'indigo', cardStyle: 'outlined' })));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
}

function parseOklch(value) {
  const match = /oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/.exec(value);
  assert.ok(match, `not an opaque oklch value: ${value}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

test('themeVars legacy surface aliases mirror the painted --sf-* CSS ladder in both modes', () => {
  for (const mode of ['light', 'dark']) {
    const aliases = themeAliases(mode);
    for (const [name, ground] of Object.entries(cssGrounds(mode))) {
      assert.deepEqual(parseOklch(aliases[name]), ground, `${mode} ${name} must mirror its painted --sf-* bridge target`);
    }
  }
});

test('applyTheme keeps the established legacy bridge pointers byte-for-byte', () => {
  const source = fs.readFileSync(THEME, 'utf8');
  for (const [name, target] of Object.entries({
    '--bg': '--sf-base', '--bg-2': '--sf-sunken', '--bg-3': '--sf-sunken-2',
  })) {
    assert.match(source, new RegExp(`root\\.setProperty\\('${name}', 'var\\(${target}\\)'\\);`));
  }
});

// 1.9 F1 (Plan B, Task 3): --surface/-2, --border/-2 and the --radius-* quad
// are retired. Call sites read --sf-raised/-2, --rule/--rule-strong and --r-*
// directly, so themeVars no longer emits them and applyTheme no longer
// bridges them.
test('the retired aliases are neither themeVars keys nor bridged', () => {
  const retired = ['--surface', '--surface-2', '--border', '--border-2',
    '--radius-control', '--radius-region', '--radius-overlay', '--radius-round'];
  for (const mode of ['light', 'dark']) {
    const vars = themeAliases(mode);
    for (const name of retired) assert.equal(name in vars, false, `${mode} ${name}`);
  }
  assert.doesNotMatch(fs.readFileSync(THEME, 'utf8'), /setProperty\('--(surface|border)(-2)?'/);
});
