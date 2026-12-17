'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'machine-evidence.mjs');

function makeTempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `machine-evidence-${label}-`));
}

function runScript(args, extraEnv) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...(extraEnv || {}) }
  });
}

function outputsFor(dir, machine) {
  const files = fs.readdirSync(dir).sort();
  const json = files.find((name) => name.startsWith(`${machine}-`) && name.endsWith('.json'));
  const md = files.find((name) => name.startsWith(`${machine}-`) && name.endsWith('.md'));
  return {
    files,
    jsonPath: json ? path.join(dir, json) : null,
    mdPath: md ? path.join(dir, md) : null
  };
}

test('writes json and md with all required machine fields', () => {
  const dir = makeTempDir('ok');
  const result = runScript(['--machine', 'A-owner', '--out', dir]);
  assert.strictEqual(result.status, 0, result.stderr);

  const { jsonPath, mdPath } = outputsFor(dir, 'A-owner');
  assert.ok(jsonPath, 'json output written');
  assert.ok(mdPath, 'markdown output written');

  const record = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.strictEqual(record.machine, 'A-owner');
  assert.ok(record.captured_at_utc, 'captured_at_utc present');
  assert.ok(record.os.platform, 'os.platform present');
  assert.ok(record.os.release, 'os.release present');
  assert.ok(record.os.arch, 'os.arch present');
  assert.strictEqual(record.runtime.node_version, process.version);
  assert.ok(record.runtime.npm_version, 'npm version captured');
  assert.match(String(record.git.sha), /^[0-9a-f]{40}$/);
  assert.ok(record.git.branch, 'git branch captured');
  assert.ok(record.outcome, 'outcome present');
  assert.match(record.prep_notice, /PREP ONLY/);

  const md = fs.readFileSync(mdPath, 'utf8');
  for (const needle of [
    'A-owner',
    record.captured_at_utc,
    record.os.platform,
    record.os.release,
    record.os.arch,
    process.version,
    String(record.git.sha),
    'PREP ONLY'
  ]) {
    assert.ok(md.includes(needle), `markdown includes ${needle}`);
  }

  // Never serializes the environment.
  assert.ok(!/process\.env|PATH=/.test(fs.readFileSync(jsonPath, 'utf8')));
});

test('quotes lint and test log summaries when supplied', () => {
  const dir = makeTempDir('logs');
  const lintLog = path.join(dir, 'lint.log');
  const testLog = path.join(dir, 'test.log');
  fs.writeFileSync(lintLog, 'src/a.js\n  1:1  warning  something\n\n2 problems (0 errors, 2 warnings)\n');
  fs.writeFileSync(testLog, '# tests 10\n# pass 10\n# fail 0\n');

  const result = runScript([
    '--machine',
    'B-al',
    '--out',
    dir,
    '--lint-log',
    lintLog,
    '--test-log',
    testLog
  ]);
  assert.strictEqual(result.status, 0, result.stderr);

  const { jsonPath, mdPath } = outputsFor(dir, 'B-al');
  const record = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.ok(record.lint_log.summary_lines.some((line) => line.includes('2 problems')));
  assert.ok(record.test_log.summary_lines.some((line) => line.includes('# pass 10')));
  assert.ok(record.lint_log.raw_tail.length > 0);
  assert.ok(record.test_log.raw_tail.length > 0);

  const md = fs.readFileSync(mdPath, 'utf8');
  assert.ok(md.includes('2 problems'));
  assert.ok(md.includes('# pass 10'));
});

test('accepts the allowlisted tiktok fields', () => {
  const dir = makeTempDir('tiktok-ok');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: '@example_handle',
      granted_scopes: ['user.info.basic', 'video.list'],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: ['obs-1', 'obs-2']
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.strictEqual(result.status, 0, result.stderr);

  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  const record = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.strictEqual(record.tiktok.identity, '@example_handle');
  assert.deepStrictEqual(record.tiktok.granted_scopes, ['user.info.basic', 'video.list']);
  assert.strictEqual(record.tiktok.result_state, 'observed');
  assert.deepStrictEqual(record.tiktok.observation_ids, ['obs-1', 'obs-2']);
  assert.ok(fs.readFileSync(mdPath, 'utf8').includes('@example_handle'));
});

test('rejects unknown tiktok keys with a non-zero exit', () => {
  const dir = makeTempDir('tiktok-unknown');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: '@example_handle',
      granted_scopes: ['user.info.basic'],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: ['obs-1'],
      access_token: 'plain-short-value'
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'unknown key must fail');
  assert.match(result.stderr, /access_token/);
  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
  assert.strictEqual(mdPath, null, 'no markdown written on rejection');
});

// Director ruling C-3-F1 round 2: a root-key allowlist is not a boundary on its
// own. An object nested under an allowed field can carry forbidden keys and
// serialize them into both outputs, so every field's value shape is enforced.
test('rejects a forbidden key nested under an allowed tiktok field', () => {
  const dir = makeTempDir('tiktok-nested-object');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: { access_token: 'plain-short-value' },
      granted_scopes: [],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: []
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'nested object under an allowed field must fail');
  assert.match(result.stderr, /identity/);
  assert.match(result.stderr, /must be a string or null/);
  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
  assert.strictEqual(mdPath, null, 'no markdown written on rejection');
});

test('rejects a forbidden key nested inside a tiktok list field', () => {
  const dir = makeTempDir('tiktok-nested-list');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: '@example_handle',
      granted_scopes: ['user.info.basic', { refresh_token: 'plain-short-value' }],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: []
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'nested object inside a list field must fail');
  assert.match(result.stderr, /granted_scopes\[1\]/);
  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
  assert.strictEqual(mdPath, null, 'no markdown written on rejection');
});

test('rejects a scalar supplied where a tiktok list field is required', () => {
  const dir = makeTempDir('tiktok-scalar-list');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: '@example_handle',
      granted_scopes: 'user.info.basic',
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: []
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'scalar in a list field must fail');
  assert.match(result.stderr, /granted_scopes/);
  assert.match(result.stderr, /must be an array of strings or null/);
});

test('accepts null for an omitted tiktok field', () => {
  const dir = makeTempDir('tiktok-null');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: null,
      granted_scopes: null,
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'blocked-awaiting-candidate-sha'
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.strictEqual(result.status, 0, result.stderr);
  const { jsonPath } = outputsFor(dir, 'C-zoe');
  const record = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.strictEqual(record.tiktok.identity, null);
  assert.strictEqual(record.tiktok.granted_scopes, null);
  assert.strictEqual(record.tiktok.observation_ids, null);
  assert.strictEqual(record.tiktok.result_state, 'blocked-awaiting-candidate-sha');
});

test('rejects a JWT-shaped value with a non-zero exit', () => {
  const dir = makeTempDir('tiktok-jwt');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: 'eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM',
      granted_scopes: ['user.info.basic'],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: ['obs-1']
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'JWT-shaped value must fail');
  assert.match(result.stderr, /JWT/i);
  // The per-value scan must be what fires, so the operator is told which field
  // is at fault rather than only "rendered json".
  assert.match(result.stderr, /Refusing to write tiktok\.identity:/);
  const { jsonPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
});

test('rejects sb_secret_ tokens with a non-zero exit', () => {
  const dir = makeTempDir('tiktok-sb');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: 'sb_secret_abcdef',
      granted_scopes: [],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: []
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'sb_secret_ token must fail');
  assert.match(result.stderr, /Refusing to write tiktok\.identity:/);
  const { jsonPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
});

// Director ruling C-3-F1 says ANY sb_-prefixed token hard-errors, not only the
// secret/publishable classes. A short, non-48-char token of an unknown class is
// the case that a secret/publishable-only allowlist would silently serialize.
test('rejects an sb_-prefixed token outside the secret/publishable classes', () => {
  const dir = makeTempDir('tiktok-sb-other');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: 'sb_other_abcdefghij',
      granted_scopes: [],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: []
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'sb_-prefixed token must fail');
  assert.match(result.stderr, /Refusing to write tiktok\.identity:/);
  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
  assert.strictEqual(mdPath, null, 'no markdown written on rejection');
});

test('rejects a long opaque token that merely contains a slash', () => {
  const dir = makeTempDir('tiktok-slash');
  const tiktok = path.join(dir, 'tiktok.json');
  const opaque = `n0npath-${'A'.repeat(48)}/${'B'.repeat(48)}`;
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: opaque,
      granted_scopes: [],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: []
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'slash-bearing opaque token must fail');
  assert.match(result.stderr, />= 48/);
  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
  assert.strictEqual(mdPath, null, 'no markdown written on rejection');
});

test('rejects a base64-style token whose slash splits it into opaque blobs', () => {
  const dir = makeTempDir('tiktok-b64');
  const tiktok = path.join(dir, 'tiktok.json');
  // Both segments are under 48 chars, but neither looks like a path component.
  const opaque = `${'Ab3Xy9Qz'.repeat(4)}/${'Kd7Pm2Rt'.repeat(4)}`;
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: opaque,
      granted_scopes: [],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: []
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'opaque base64-style token must fail');
  const { jsonPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
});

function rejectsIdentity(label, identity, message) {
  test(`rejects ${label}`, () => {
    const dir = makeTempDir(label.replace(/[^a-z0-9]+/gi, '-'));
    const tiktok = path.join(dir, 'tiktok.json');
    fs.writeFileSync(
      tiktok,
      JSON.stringify({
        identity,
        granted_scopes: [],
        captured_at: '2026-08-01T00:00:00.000Z',
        result_state: 'observed',
        observation_ids: []
      })
    );

    const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
    assert.notStrictEqual(result.status, 0, message);
    const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
    assert.strictEqual(jsonPath, null, 'no json written on rejection');
    assert.strictEqual(mdPath, null, 'no markdown written on rejection');
  });
}

// Round 2 finding: one "." per segment made each 40-char blob look path-shaped,
// so the whole 83-char value was serialized. Blob detection now inspects the
// alphanumeric runs inside a segment, not the segment as a whole.
rejectsIdentity(
  'a dotted-segment blob that mimics a relative path',
  `./${'a'.repeat(38)}.x/${'b'.repeat(38)}.y`,
  'dotted-segment blob must fail'
);

rejectsIdentity(
  'a dashed blob whose runs stay under the single-case threshold',
  `./${'c'.repeat(28)}-${'d'.repeat(14)}/${'e'.repeat(28)}-${'f'.repeat(14)}.z`,
  'multi-dense-segment blob must fail'
);

rejectsIdentity(
  'a mixed-case run below the 32-char single-case threshold',
  `./notes/subdir/another/${'aB'.repeat(13)}.txt`,
  'mixed-case 26-char run must fail'
);

// Round 3 finding (C-3-F1): the "genuinely path-shaped" exemption still let a
// 48+ char attacker-controlled identity value through. Director ruling: for
// --tiktok-json values there is NO exemption of any kind.
rejectsIdentity(
  'the reviewer path-shaped 48+ char repro',
  './abcdefghijklmnopqrstuvw/abcdefghijklmnopqrstuvw.txt',
  'path-shaped 48+ char tiktok value must fail'
);

rejectsIdentity(
  'a plainly legitimate but 48+ char absolute path in a tiktok value',
  '/Users/example/Desktop/fanmetrics/docs/alpha/notes.md',
  'no path exemption applies to tiktok values'
);

test('rejects a JWT split across adjacent tiktok array elements', () => {
  const dir = makeTempDir('final-scan-jwt');
  const tiktok = path.join(dir, 'tiktok.json');
  // Neither element is a JWT on its own; the serialized output concatenates
  // them into one once JSON/Markdown punctuation is condensed away.
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: '@example_handle',
      granted_scopes: [],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: ['eyJhbGciOi.eyJzdWIiOi.', 'SflKxwRJSM']
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'split JWT must fail the final pre-write scan');
  assert.match(result.stderr, /serialized output contains a full JWT shape/);
  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
  assert.strictEqual(mdPath, null, 'no markdown written on rejection');
});

test('rejects a Supabase token split across adjacent tiktok array elements', () => {
  const dir = makeTempDir('final-scan-sb');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: '@example_handle',
      granted_scopes: [],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      // Split so that NO single element is itself sb_-prefixed — only the
      // condensed serialized document reveals the token, which is exactly what
      // the final pre-write scan exists to catch.
      observation_ids: ['sb', '_secret_abcdefghij']
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'split Supabase token must fail the final pre-write scan');
  assert.match(result.stderr, /serialized output contains a Supabase/);
  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
  assert.strictEqual(mdPath, null, 'no markdown written on rejection');
});

test('rejects an unknown-class Supabase token split across adjacent elements', () => {
  const dir = makeTempDir('final-scan-sb-other');
  const tiktok = path.join(dir, 'tiktok.json');
  fs.writeFileSync(
    tiktok,
    JSON.stringify({
      identity: '@example_handle',
      granted_scopes: [],
      captured_at: '2026-08-01T00:00:00.000Z',
      result_state: 'observed',
      observation_ids: ['sb', '_other_abcdefghij']
    })
  );

  const result = runScript(['--machine', 'C-zoe', '--out', dir, '--tiktok-json', tiktok]);
  assert.notStrictEqual(result.status, 0, 'split sb_ token must fail the final pre-write scan');
  assert.match(result.stderr, /serialized output contains a Supabase/);
  const { jsonPath, mdPath } = outputsFor(dir, 'C-zoe');
  assert.strictEqual(jsonPath, null, 'no json written on rejection');
  assert.strictEqual(mdPath, null, 'no markdown written on rejection');
});

test('documents both C-3-F1 rules in --help', () => {
  const result = runScript(['--help']);
  assert.strictEqual(result.status, 0, result.stderr);
  assert.match(result.stdout, /NO exemption of any kind/);
  assert.match(result.stdout, /Final pre-write scan/);
});

test('still accepts a macOS /var/folders temp path in log tails', () => {
  const dir = makeTempDir('tmp-path');
  const lintLog = path.join(dir, 'lint.log');
  const tmpPath =
    '/var/folders/13/7z5bygld33sb9jx1z12g25y80000gn/T/machine-evidence-run/lint-output.log';
  fs.writeFileSync(lintLog, `${tmpPath}\n  1:1  warning  something\n\n2 problems (0 errors, 2 warnings)\n`);

  const result = runScript(['--machine', 'B-al', '--out', dir, '--lint-log', lintLog]);
  assert.strictEqual(result.status, 0, result.stderr);
  const { jsonPath } = outputsFor(dir, 'B-al');
  assert.ok(fs.readFileSync(jsonPath, 'utf8').includes(tmpPath), 'temp path retained');
});

test('still accepts genuinely long filesystem paths in log tails', () => {
  const dir = makeTempDir('long-path');
  const lintLog = path.join(dir, 'lint.log');
  const longPath =
    '/Users/example/Desktop/fanmetrics/docs/alpha/verification/evidence-2026-08-01/machine-evidence-notes.md';
  fs.writeFileSync(lintLog, `${longPath}\n  1:1  warning  something\n\n2 problems (0 errors, 2 warnings)\n`);

  const result = runScript(['--machine', 'B-al', '--out', dir, '--lint-log', lintLog]);
  assert.strictEqual(result.status, 0, result.stderr);
  const { jsonPath } = outputsFor(dir, 'B-al');
  assert.ok(fs.readFileSync(jsonPath, 'utf8').includes(longPath), 'long path retained');
});

test('never leaks a secret present in the spawned environment', () => {
  const dir = makeTempDir('env');
  const result = runScript(['--machine', 'A-owner', '--out', dir], {
    SA_FAKE_SECRET: 'eyJaaa.bbb.ccc',
    SA_FAKE_SECRET_2: 'sb_secret_do_not_leak'
  });
  assert.strictEqual(result.status, 0, result.stderr);

  const { jsonPath, mdPath } = outputsFor(dir, 'A-owner');
  for (const target of [jsonPath, mdPath]) {
    const contents = fs.readFileSync(target, 'utf8');
    assert.ok(!contents.includes('eyJ'), `${target} contains no eyJ substring`);
    assert.ok(!contents.includes('sb_'), `${target} contains no sb_ substring`);
    assert.ok(!contents.includes('SA_FAKE_SECRET'), `${target} contains no env var name`);
  }
});

test('refuses to overwrite without --force and allows it with --force', () => {
  const dir = makeTempDir('force');
  const first = runScript(['--machine', 'A-owner', '--out', dir]);
  assert.strictEqual(first.status, 0, first.stderr);
  const { jsonPath } = outputsFor(dir, 'A-owner');
  const before = fs.readFileSync(jsonPath, 'utf8');

  const second = runScript(['--machine', 'A-owner', '--out', dir]);
  assert.notStrictEqual(second.status, 0, 'overwrite must be refused');
  assert.match(second.stderr, /--force/);
  assert.strictEqual(fs.readFileSync(jsonPath, 'utf8'), before, 'file untouched');

  const third = runScript(['--machine', 'A-owner', '--out', dir, '--force']);
  assert.strictEqual(third.status, 0, third.stderr);
  const after = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.strictEqual(after.machine, 'A-owner');
});
