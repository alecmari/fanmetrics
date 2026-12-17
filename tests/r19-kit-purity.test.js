'use strict';

// tests/r19-kit-purity.test.js — the kit-purity helper itself (1.9 Plan B,
// Task 6, ruling R1). Every kit test calls importsOutsideKit(); this file
// proves it can say yes and no.

const test = require('node:test');
const assert = require('node:assert/strict');
const { importsOutsideKit, importsOutsideKitText } = require('./helpers/kit-purity');

const AT = 'components/kit/sample.js';

test('a pure kit file returns an empty list', () => {
  assert.deepEqual(importsOutsideKit('components/kit/liveliness.js'), []);
});

test('a file that does not exist throws', () => {
  assert.throws(() => importsOutsideKit('components/kit/no-such-file.js'), /not found/);
});

test('imports inside the kit and from passport-format are allowed', () => {
  const src = [
    "import { escapeHtml } from './_html.js';",
    "export * from './tray.js';",
    "import { fmtDay } from '../../lib/passport-format.js';",
    "const m = import('./menu.js');",
  ].join('\n');
  assert.deepEqual(importsOutsideKitText(src, AT), []);
});

test('an outside import is returned as written, whatever its form', () => {
  const src = [
    "import { escapeHtml } from '../../lib.js';",
    "import '../../core/toast.js';",
    "export { x } from '../page-anatomy.js';",
    "import * as fs from 'node:fs';",
    "const late = import('../../state/index.js');",
  ].join('\n');
  assert.deepEqual(importsOutsideKitText(src, AT), [
    '../../lib.js', '../page-anatomy.js', 'node:fs', '../../core/toast.js', '../../state/index.js',
  ]);
});

test('a dynamic import with a computed path is flagged', () => {
  assert.deepEqual(importsOutsideKitText('const m = import(name);', AT), ['import(<dynamic>)']);
});

test('window-level state and the event bus are flagged', () => {
  assert.deepEqual(importsOutsideKitText('const a = window.api.getThing();', AT), ['window.api']);
  assert.deepEqual(importsOutsideKitText('const s = window.__saState;', AT), ['window.__saState']);
  assert.deepEqual(importsOutsideKitText("import { registerActions } from '../../core/events.js';", AT), ['../../core/events.js']);
  assert.deepEqual(importsOutsideKitText("const bus = 'core/events.js';", AT), ['core/events.js']);
});

test('comments do not count', () => {
  const src = [
    "// import { x } from '../../lib.js'; window.api is not used here",
    "/* see core/events.js */",
    'export const A = 1;',
  ].join('\n');
  assert.deepEqual(importsOutsideKitText(src, AT), []);
});
