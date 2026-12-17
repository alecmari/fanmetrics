'use strict';

// FU-SY-4 — the mesh excision, made executable (owner ruling SD-48).
//
// Owner rulings UF-OD-3 / SD-56 retired the legacy device-mesh engine: it was the
// WRONG engine, 26 catalogued defects retired with it, and its transport spoke a
// relay protocol whose server objects never existed. Wave W1 made every call path
// fail closed; this unit deleted the code behind those gates.
//
// A ruling that lives only in a document is a ruling that comes back. These tests
// are the standing prohibition: the engine's files must not exist, and no file
// that ships in the product may require one — not electron/**, not src/**, at any
// depth, through any specifier form.
//
// Scope note: this checks MODULE SPECIFIERS, not prose. The word "mesh" is
// everywhere in this tree for good reasons — the surviving SQLite tables are
// named mesh_org / sync_peers (owner rulings SD-61/SD-53 forbid touching them),
// electron/v2/read-models/mesh-health-read-model.js reads them, and several
// comments explain exactly what was excised and why. Only `require('…mesh/…')`
// and `import … from '…mesh/…'` are prohibited.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// The engine, file by file, as it stood at the excision commit's parent.
const DELETED_MESH_FILES = [
  'merge.js', 'allowlist.js', 'oplog.js', 'delta.js', 'crypto.js',
  'relay-client.js', 'relay-fake.js', 'relay-supabase.js', 'sync-clock.js',
  'wordlist-2048.js',
];

// The team-side consumers that died with it. pairing.js is listed by owner ruling
// SD-52: the pairBegin/SAS/encrypted-DEK ceremony is never ported.
const DELETED_TEAM_FILES = [
  'snapshot-sync.js', 'revoke.js', 'join.js', 'org-bootstrap.js', 'pairing.js',
];

// Directories that ship in the product. tests/** is deliberately excluded: a test
// may name a deleted path in a comment, and tests/helpers/legacy-sync-transport.js
// exists precisely to stand in for the deleted transport.
const PRODUCT_ROOTS = ['electron', 'src'];

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'coverage']);
const CODE_EXT = new Set(['.js', '.cjs', '.mjs', '.ts', '.jsx', '.tsx']);

function walkFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (CODE_EXT.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

function productFiles() {
  const files = [];
  for (const root of PRODUCT_ROOTS) walkFiles(path.join(ROOT, root), files);
  return files;
}

// Every module specifier in a file: require('x'), require.resolve('x'),
// import … from 'x', import('x'), export … from 'x'. Matching the SPECIFIER —
// the quoted string in an import position — is what keeps a comment mentioning
// electron/mesh/merge.js from tripping this while a real edge cannot hide.
const SPECIFIER_PATTERNS = [
  /\brequire(?:\.resolve)?\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
  /\bfrom\s+['"`]([^'"`]+)['"`]/g,
  /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
  /\bimport\s+['"`]([^'"`]+)['"`]/g,
];

function specifiersIn(source) {
  const found = [];
  for (const pattern of SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) found.push(match[1]);
  }
  return found;
}

function lineOf(source, needle) {
  const index = source.indexOf(needle);
  if (index < 0) return 0;
  return source.slice(0, index).split(/\r?\n/).length;
}

test('FU-SY-4 / SD-48: the legacy mesh engine directory does not exist', () => {
  const meshDir = path.join(ROOT, 'electron', 'mesh');
  assert.equal(
    fs.existsSync(meshDir),
    false,
    'electron/mesh/ must not exist — the legacy device-mesh engine was excised by owner ruling UF-OD-3/SD-56',
  );

  // Named individually so a partial resurrection cannot hide behind a missing
  // directory check, and so the report says WHICH file came back.
  const resurrected = DELETED_MESH_FILES
    .filter((name) => fs.existsSync(path.join(meshDir, name)))
    .map((name) => `electron/mesh/${name}`);
  assert.deepEqual(resurrected, [], 'no file of the retired mesh engine may return');
});

test('FU-SY-4 / SD-48: the dead team-side mesh consumers do not exist', () => {
  const teamDir = path.join(ROOT, 'electron', 'team');
  const resurrected = DELETED_TEAM_FILES
    .filter((name) => fs.existsSync(path.join(teamDir, name)))
    .map((name) => `electron/team/${name}`);
  assert.deepEqual(
    resurrected,
    [],
    'snapshot-sync/revoke/join/org-bootstrap/pairing died with the engine; the pairing ceremony is never ported (SD-52)',
  );

  // The write-model shim that re-exported the merge engine goes too.
  assert.equal(
    fs.existsSync(path.join(ROOT, 'electron', 'v2', 'write-models', 'mesh-merge.js')),
    false,
    'electron/v2/write-models/mesh-merge.js re-exported the deleted merge engine',
  );
});

test('FU-SY-4 / SD-48: no product file imports a mesh/ module path', () => {
  const offenders = [];
  for (const file of productFiles()) {
    const source = fs.readFileSync(file, 'utf8');
    for (const spec of specifiersIn(source)) {
      // A specifier is only a mesh path if the `mesh` segment is a real path
      // segment — `../mesh/crypto`, `./mesh/merge`, `electron/mesh/oplog` — and
      // never a substring of another name (mesh-health-read-model survives).
      if (!/(^|\/)mesh\//.test(spec)) continue;
      offenders.push(`${path.relative(ROOT, file)}:${lineOf(source, spec)}  ${spec}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'a product file requires a retired mesh/ module — the engine is deleted and must not be reintroduced:\n'
    + offenders.join('\n'),
  );
});

test('FU-SY-4 / SD-48: no product file imports a deleted team-side mesh consumer', () => {
  const deletedTeamModules = new Set(DELETED_TEAM_FILES.map((name) => name.replace(/\.js$/, '')));
  const offenders = [];
  for (const file of productFiles()) {
    const source = fs.readFileSync(file, 'utf8');
    for (const spec of specifiersIn(source)) {
      const base = spec.split('/').pop().replace(/\.js$/, '');
      if (!deletedTeamModules.has(base)) continue;
      // Only a path that actually points into electron/team counts; a same-named
      // module elsewhere in the tree is not this one.
      const resolved = path.resolve(path.dirname(file), spec);
      if (!resolved.includes(path.join('electron', 'team'))) continue;
      offenders.push(`${path.relative(ROOT, file)}:${lineOf(source, spec)}  ${spec}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'a product file requires a deleted team-side mesh consumer:\n' + offenders.join('\n'),
  );
});

// ── CONTENT FINGERPRINT ─────────────────────────────────────────────────────
//
// The path checks above prove the engine is not at its OLD address. They say
// nothing about it being re-homed to a NEW one: a copy of merge.js dropped at
// electron/shared/merge.js has no `mesh/` in its path and passes every check
// above. That is not hypothetical — it is the cheapest way this excision gets
// quietly undone, and it is what these two rules exist to catch.
//
// So the engine is identified by what it IS, not by where it lives: the symbols
// only it ever defined. Every name below was an export of a deleted module and
// is verified to have ZERO definitions in the current product tree, so the rules
// carry no false positives today.
//
// Deliberately NOT listed: the relay VERBS (publishDelta, listPendingDeltas,
// downloadDelta, ackDelta) and generic names like `buildDelta`/`encodePayload`.
// A replacement v2 sync client will legitimately need words like those, and this
// gate exists to stop the RETIRED engine coming back, not to reserve vocabulary
// for a client that has not been written yet.

// electron/mesh/merge.js — the last-write-wins arbitration engine itself. Any
// ONE of these is decisive.
const MERGE_ENGINE_SYMBOLS = [
  'buildSnapshot', 'mergeRecords', 'incomingWins', 'makeHlc', 'scrubSecrets',
  'compareClockValues', 'MERGE_ORDER',
];

// The rest of the engine, by module. `applyDelta` is merge.js's other entry
// point and sits here so the PAIR rule below reads naturally.
const ENGINE_SYMBOLS = [
  'applyDelta',
  // electron/mesh/allowlist.js — the synced-table allowlist + natural keys.
  'serializeNaturalKey', 'normalizeNaturalKeyValue', 'SYNC_TABLE_BY_NAME',
  'NEVER_SYNC_TABLES', 'SQLITE_PROVENANCE_TABLES',
  // electron/mesh/oplog.js
  'appendOplog', 'readOplogSince', 'recordsForOplogEntries', 'installOplogTriggers',
  'ensureOplogTables', 'advanceOutgoingCursor', 'pruneCommittedOplog', 'getOutgoingCursor',
  // electron/mesh/delta.js
  'sealDelta', 'openDelta', 'applySealedDelta', 'publishLocalDelta', 'catchUpFromRelay',
  // electron/team/snapshot-sync.js
  'pushSnapshot', 'pullAndMerge',
  // the pairing-ceremony crypto and helpers (SD-52: never ported)
  'sealDek', 'openDek', 'computeSAS', 'signEnvelope', 'verifyEnvelopeOrThrow',
  'createReplayTracker', 'wordsFrom11BitIndices', 'encodeRecoveryKit', 'decodeRecoveryKit',
  // electron/team/{join,org-bootstrap,revoke,pairing}.js
  'ownerCreateInvite', 'ownerListPendingJoins', 'ownerApproveJoin', 'ownerSasFor',
  'joinerClaimInvite', 'joinerFetchDek', 'joinerRegisterPeer',
  'bootstrapOrg', 'rekeyAfterRevoke', 'sealDekForJoiner', 'openSealedDek',
];

// A DEFINITION, not a mention. `function x(`, `const x =`, `class x`, `x() {`
// and `x: function`/`x: async (` inside an object literal all count; a comment
// naming the symbol, or a string containing it, does not.
const _definitionPatterns = new Map();
function patternsFor(name) {
  if (!_definitionPatterns.has(name)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    _definitionPatterns.set(name, [
      new RegExp(`\\b(?:function|class)\\s+${escaped}\\b`),
      new RegExp(`\\b(?:const|let|var)\\s+${escaped}\\s*=`),
      new RegExp(`(?:^|[,{;])\\s*(?:async\\s+)?${escaped}\\s*\\([^)]*\\)\\s*\\{`, 'm'),
      new RegExp(`\\b${escaped}\\s*:\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>)`),
    ]);
  }
  return _definitionPatterns.get(name);
}

function definesSymbol(source, name) {
  // Cheap reject first: most files never mention the name at all.
  if (!source.includes(name)) return false;
  return patternsFor(name).some((pattern) => pattern.test(source));
}

test('FU-SY-4 / SD-48: no product file re-homes the merge engine under a non-mesh path', () => {
  // The decisive pair: buildSnapshot + applyDelta together ARE the retired merge
  // engine's public surface. A file defining both is that engine, wherever it
  // sits and whatever it is called.
  const rehomed = [];
  for (const file of productFiles()) {
    const source = fs.readFileSync(file, 'utf8');
    if (definesSymbol(source, 'buildSnapshot') && definesSymbol(source, 'applyDelta')) {
      rehomed.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(
    rehomed,
    [],
    'the retired merge engine has been re-homed under a non-mesh path — deleting electron/mesh/ '
    + 'is not the point, deleting the ENGINE is:\n' + rehomed.join('\n'),
  );
});

test('FU-SY-4 / SD-48: no product file defines a retired engine symbol', () => {
  const offenders = [];
  for (const file of productFiles()) {
    const source = fs.readFileSync(file, 'utf8');
    for (const name of [...MERGE_ENGINE_SYMBOLS, ...ENGINE_SYMBOLS]) {
      if (definesSymbol(source, name)) offenders.push(`${path.relative(ROOT, file)}  defines ${name}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'a product file defines a symbol that belonged to the retired device-mesh engine:\n' + offenders.join('\n'),
  );
});

test('FU-SY-4: the two survivors are re-homed under electron/shared, not re-created', () => {
  // sync-clock and the device/blob crypto survived by RELOCATION. Pinning where
  // they live keeps a future edit from quietly standing electron/mesh/ back up to
  // hold them, and pins that the pruning of the crypto module is not undone.
  const clockPath = path.join(ROOT, 'electron', 'shared', 'sync-clock.js');
  const cryptoPath = path.join(ROOT, 'electron', 'shared', 'device-crypto.js');
  assert.ok(fs.existsSync(clockPath), 'electron/shared/sync-clock.js must exist');
  assert.ok(fs.existsSync(cryptoPath), 'electron/shared/device-crypto.js must exist');

  const deviceCrypto = require('../electron/shared/device-crypto');
  // The export list IS the consumer list, asserted exactly rather than by
  // presence: a surviving export with no importer is how a pruned module quietly
  // regrows into the 40-symbol surface this unit just cut it down from.
  assert.deepEqual(
    Object.keys(deviceCrypto).sort(),
    [
      'MAX_BLOB_COUNTER',      // electron/store/device-key-store.js
      'b64',                   // electron/store/device-key-store.js
      'b64Dec',                // electron/store/device-key-store.js
      'b64u',                  // tests/shared-device-crypto.test.js (b64 round-trip)
      'b64uDec',               // tests/shared-device-crypto.test.js (b64 round-trip)
      'decryptBlob',           // tests/helpers/legacy-sync-transport.js
      'encryptBlob',           // tests/helpers/legacy-sync-transport.js, fu-sy-2 fixtures
      'generateDeviceKeys',    // electron/team/controller.js
      'keyEq',                 // electron/store/device-key-store.js
    ].sort(),
    'every device-crypto export must be named by a real consumer, and every consumer must have its export',
  );
  // What died with the mesh: the signed envelope, the sealed-DEK pairing
  // ceremony, the SAS wordlist, the replay tracker and the org recovery kit.
  for (const name of [
    'sealDek', 'openDek', 'signEnvelope', 'verifyEnvelope', 'verifyEnvelopeOrThrow',
    'computeSAS', 'wordsFrom11BitIndices', 'WORDLIST', 'createReplayTracker',
    'generateORS', 'orsKeyPair', 'encodeRecoveryKit', 'decodeRecoveryKit',
    'deriveDeviceKek', 'generateDeviceKekSalt', 'DEVICE_KEK_SCRYPT',
  ]) {
    assert.equal(
      name in deviceCrypto,
      false,
      `${name} served only the retired mesh ceremony and must not be re-exported`,
    );
  }
});

test('FU-SY-4: the controller can never construct a legacy sync transport', () => {
  // The structural half of the W1 gate. `_syncNowInner` now requires an injected
  // transport as well as an injected relay, and nothing in the product tree
  // implements pushSnapshot/pullAndMerge — so a real install cannot reach the
  // retired cycle even if every other precondition were satisfied.
  const source = fs.readFileSync(path.join(ROOT, 'electron', 'team', 'controller.js'), 'utf8');
  assert.match(
    source,
    /const LEGACY_PROTOCOL_CODE = 'E_SYNC_LEGACY_PROTOCOL';/,
    "W1's terminal code is the controller's committed contract and must not be renamed",
  );
  assert.match(
    source,
    /if \(!legacyTransportAvailable\) \{\s*throw teamError\(LEGACY_PROTOCOL_CODE, LEGACY_TRANSPORT_MESSAGE\);/,
    'the sync gate must still raise the terminal legacy protocol code',
  );
  assert.match(
    source,
    /legacyTransportAvailable[\s\S]{0,600}?deps\.legacySyncTransport|const legacyTransport = deps\.legacySyncTransport/,
    'the gate must require an injected transport, which no production path supplies',
  );

  const implementors = [];
  for (const file of productFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    if (/\b(?:async\s+)?function\s+(?:pushSnapshot|pullAndMerge)\s*\(/.test(text)
      || /\b(?:pushSnapshot|pullAndMerge)\s*(?::\s*(?:async\s*)?\(|\s*\(.*\)\s*\{)/.test(text)) {
      implementors.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(
    implementors,
    [],
    'no product file may implement the retired snapshot transport:\n' + implementors.join('\n'),
  );
});
