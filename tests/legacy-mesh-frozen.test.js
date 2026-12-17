'use strict';

// S2-P1 — the retired zero-knowledge mesh relay SQL is FROZEN LEGACY.
//
// Breakdown v1.3 §2.1 steps 1-4 relocate the three legacy artifacts from
// `supabase/migrations/` to `supabase/legacy-mesh-migrations/` byte-for-byte.
// This test is the standing proof that the relocation stayed byte-preserving,
// that the old CLI-recognized directory no longer carries mesh SQL, and that
// no production code reaches into the frozen directory.
//
// The sha256 digests below were measured on the files at their ORIGINAL path
// (supabase/migrations/) at BASE_SHA f37263eb and re-measured unchanged at the
// relocated path. They are intentionally hardcoded: if any byte of a frozen
// file ever changes, this test must go red. Do not "fix" a failure here by
// updating a digest — the files are immutable (see LEGACY-FROZEN.md, U5.1).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const LEGACY_DIR = path.join(REPO_ROOT, 'supabase', 'legacy-mesh-migrations');
const OLD_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

const FROZEN = [
  {
    file: '0001_mesh_coordination.sql',
    sha256: 'a0feb6d1b003682856cb51ffcf9fac9222087a5ce1f5f7cb126dd32303fa72eb',
    bytes: 15368,
  },
  {
    file: '0002_mesh_security_hardening.sql',
    sha256: '1e708308bc7a1abd521e62dad5db41a5f4101d13f084ad9a02a61881f0feeb24',
    bytes: 14221,
  },
  {
    file: 'LEGACY-FROZEN.md',
    sha256: '4c85d9e159235d141e30517b3192ce2e8c3240bcbef0f8f9005607985875c390',
    bytes: 643,
  },
];

function sha256(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

test('the three frozen mesh artifacts live at supabase/legacy-mesh-migrations/ with byte-identical digests', () => {
  assert.ok(fs.existsSync(LEGACY_DIR), 'supabase/legacy-mesh-migrations/ must exist');
  for (const entry of FROZEN) {
    const abs = path.join(LEGACY_DIR, entry.file);
    assert.ok(fs.existsSync(abs), `${entry.file} must exist at the relocated path`);
    assert.equal(
      fs.statSync(abs).size,
      entry.bytes,
      `${entry.file} byte size must be unchanged by the relocation`
    );
    assert.equal(
      sha256(abs),
      entry.sha256,
      `${entry.file} sha256 must be unchanged by the relocation`
    );
  }
});

test('the relocated directory carries nothing beyond the three frozen artifacts', () => {
  const actual = fs.readdirSync(LEGACY_DIR).sort();
  assert.deepEqual(actual, FROZEN.map((e) => e.file).sort());
});

test('supabase/migrations/ no longer carries mesh SQL', () => {
  // The directory is expected to be gone entirely after the relocation, but an
  // empty (or repurposed) directory is equally acceptable — what must hold is
  // that no *_mesh_*.sql remains where the Supabase CLI would pick it up.
  if (!fs.existsSync(OLD_DIR)) return;
  const stray = fs
    .readdirSync(OLD_DIR)
    .filter((name) => /_mesh_.*\.sql$/i.test(name));
  assert.deepEqual(stray, [], 'no *_mesh_*.sql may remain in supabase/migrations/');
});

test('no production code imports or references the frozen legacy directory', () => {
  // LIMITATION (stated deliberately): this is a direct-specifier scan. It reads
  // production source files and looks for the literal directory name or a
  // literal frozen filename. It cannot detect a path assembled at runtime from
  // fragments (e.g. 'legacy-' + 'mesh-migrations'), nor a reference reached via
  // a variable defined elsewhere. It is a tripwire against the ordinary
  // regression (someone wires the frozen SQL back in), not a proof of absence.
  const PRODUCTION_ROOTS = ['electron', 'src', 'renderer', 'build', 'scripts'];
  const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.json']);
  const NEEDLES = ['legacy-mesh-migrations', ...FROZEN.map((e) => e.file)];

  const hits = [];
  for (const root of PRODUCTION_ROOTS) {
    const abs = path.join(REPO_ROOT, root);
    if (!fs.existsSync(abs)) continue;
    const stack = [abs];
    while (stack.length) {
      const dir = stack.pop();
      for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, dirent.name);
        if (dirent.isDirectory()) {
          if (dirent.name === 'node_modules') continue;
          stack.push(full);
          continue;
        }
        if (!dirent.isFile()) continue;
        if (!CODE_EXT.has(path.extname(dirent.name))) continue;
        const text = fs.readFileSync(full, 'utf8');
        for (const needle of NEEDLES) {
          if (text.includes(needle)) {
            hits.push(`${path.relative(REPO_ROOT, full)} -> ${needle}`);
          }
        }
      }
    }
  }

  assert.deepEqual(hits, [], `frozen legacy artifacts must not be referenced by production code:\n${hits.join('\n')}`);
});
