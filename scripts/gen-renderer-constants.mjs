// scripts/gen-renderer-constants.mjs — HARD-019.
//
// WHY THIS EXISTS
// ---------------
// `renderer/social/constants.js` used to be a HAND-MAINTAINED mirror of the
// main-process metric-capability sets, with a header that asked the next author
// to "keep this set in sync ... by hand". It drifted, as hand-maintained mirrors
// do: the renderer still listed `facebook` in PLATFORMS_NO_VIEWS months after
// the read models removed it, so the Compare screen disabled the Facebook chip
// and printed "Facebook has no view data" over 554 rows of real Facebook views.
//
// The mirror is now GENERATED. `electron/v2/read-models/_metric-capability.js`
// (CJS, main process) is the only place a platform name is ever written down;
// this script projects the data half of it into the ESM file the renderer
// imports. `tests/renderer-constants-mirror.test.js` regenerates in memory and
// byte-compares, so a divergence is a red test with a one-command fix rather
// than a silent lie on screen.
//
// Only DATA crosses. The predicates (isViewBearing/measuredViews/...) stay in
// the main process on purpose: per-row capability is decided by the read models
// before a value is ever shipped to the renderer, and duplicating the logic here
// would recreate the very divergence this file exists to end.
//
//   Regenerate:  node scripts/gen-renderer-constants.mjs
//   Verify:      node --test tests/renderer-constants-mirror.test.js

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SOURCE_REL = 'electron/v2/read-models/_metric-capability.js';
const TARGET_REL = 'renderer/social/constants.js';

// The sets projected into the renderer, in emit order. Anything not listed here
// is main-process-only by design.
const EXPORTED_SETS = ['PLATFORMS_NO_VIEWS', 'PLATFORMS_NO_SHARES', 'PLATFORMS_NO_SAVES'];

function emitSet(name, set) {
  const members = [...set].map((m) => `'${String(m).replace(/'/g, "\\'")}'`).join(', ');
  return `export const ${name} = new Set([${members}]);`;
}

export function renderRendererConstants() {
  const cap = require(path.join(ROOT, SOURCE_REL));
  const lines = [
    '// renderer/social/constants.js',
    '//',
    '// GENERATED FILE — DO NOT EDIT BY HAND.',
    `// Source of truth: ${SOURCE_REL}`,
    '// Regenerate:      node scripts/gen-renderer-constants.mjs',
    '// Guarded by:      tests/renderer-constants-mirror.test.js (byte-compare)',
    '//',
    '// HARD-019: this file was hand-maintained and drifted from the main process',
    '// (it still listed facebook as a no-views platform long after the read models',
    '// removed it, which disabled the Facebook chip on Compare and printed a false',
    '// "Facebook has no view data" note over real Facebook view counts). Editing it',
    '// here now only guarantees the next regeneration silently reverts you — change',
    `// ${SOURCE_REL} instead.`,
    '//',
    '// These sets answer PLATFORM-level questions only (may this platform ever have',
    '// a value for this metric?). Per-POST capability — post type, and whether a',
    '// stored 0 is a measurement or a failed read — is decided in the main process',
    '// by _metric-capability.js and arrives here already nulled.',
    '',
  ];
  for (const name of EXPORTED_SETS) {
    const value = cap[name];
    if (!(value instanceof Set)) {
      throw new Error(`${SOURCE_REL} does not export a Set named ${name}`);
    }
    lines.push(emitSet(name, value));
  }
  return `${lines.join('\n')}\n`;
}

export const TARGET_PATH = path.join(ROOT, TARGET_REL);

// Direct invocation writes the file; importers (the test) just render.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = renderRendererConstants();
  fs.writeFileSync(TARGET_PATH, out, 'utf8');
  process.stdout.write(`wrote ${TARGET_REL}\n`);
}
