'use strict';

// 1.6 B5 — Status › Diagnostics · Export…: the pure redaction, the leak gate,
// the seven sections, the zip on disk (real ditto on macOS), the temp folder
// cleaned up, and nothing secret or database-shaped inside.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const dx = require('../electron/diagnostics-export');

const NOW = new Date(2026, 9, 1, 9, 5, 7).getTime();

// Every secret shape the brief names, plus a few neighbours.
const SECRETS = {
  bearer: 'Authorization: Bearer abcdefghijklmnop123456',
  bearer2: 'fetch failed with bearer zyxwvutsrqponm987654',
  cookie: 'Cookie: sp_dc=AQB12345secretcookie; sessionid=999888777',
  setCookie: 'set-cookie: sessionid=abc123def456; Path=/',
  sbSecret: 'using key sb_secret_AbCdEf0123456789xyz for the relay',
  sbPub: 'sb_publishable_ZZZ999yyy888',
  ghp: 'token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
  pat: 'github_pat_11ABCDEFG0123456789_abcdefghijklmnop',
  oauth: 'redirect https://localhost/cb?code=4/0AbCdEfGhIjKlMn&state=xyz987abc',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  pw: 'login password=hunter2secret',
  jsonPw: '{"password": "hunter2secret", "client_secret":"cs_live_123456"}',
  urlCreds: 'postgres://admin:s3cretpw@db.example.com:5432/x',
  google: 'ya29.a0AfH6SMBxyzxyzxyzxyz',
  pem: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----',
};
const RAW_VALUES = ['abcdefghijklmnop123456', 'AQB12345secretcookie', 'AbCdEf0123456789xyz', 'ZZZ999yyy888', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
  '11ABCDEFG0123456789_abcdefghijklmnop', '4/0AbCdEfGhIjKlMn', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'hunter2secret', 'cs_live_123456',
  's3cretpw', 'a0AfH6SMBxyzxyzxyzxyz', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'zyxwvutsrqponm987654', 'abc123def456', '999888777', 'xyz987abc'];

test('redactText removes every named secret shape and keeps the line legible', () => {
  for (const [name, line] of Object.entries(SECRETS)) {
    const out = dx.redactText(line);
    for (const v of RAW_VALUES) assert.ok(!out.includes(v), `${name}: "${v}" survived in "${out}"`);
    assert.deepEqual(dx.findLeaks(out), [], `${name}: leak gate is quiet after redaction (${out})`);
  }
  assert.equal(dx.redactText('[info] scrape done in 4.2s, 12 posts'), '[info] scrape done in 4.2s, 12 posts', 'ordinary lines are unchanged');
  assert.equal(dx.redactText('[error] code: E_TIMEOUT state: running'), '[error] code: E_TIMEOUT state: running', 'error codes survive');
  assert.match(dx.redactText('opened /Users/alec/Library/x.json'), /\/Users\/~\/Library\/x\.json/);
  assert.match(dx.redactText('mail owner@example.com'), /\[email\]/);
  assert.equal(dx.redactText(42), '');
  // A key body whose BEGIN line fell outside the tail is still removed line by line.
  assert.equal(dx.redactText('MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7'), '[redacted]');
  assert.equal(dx.redactText('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\nnext'), '[redacted]\nnext');
});

test('findLeaks catches unredacted shapes and an SQLite header', () => {
  assert.ok(dx.findLeaks(SECRETS.bearer).length > 0);
  assert.ok(dx.findLeaks(SECRETS.ghp).length > 0);
  assert.ok(dx.findLeaks(SECRETS.sbSecret).length > 0);
  assert.ok(dx.findLeaks(SECRETS.oauth).length > 0);
  assert.ok(dx.findLeaks(SECRETS.jwt).length > 0);
  assert.ok(dx.findLeaks(SECRETS.pem).length > 0);
  assert.ok(dx.findLeaks('SQLite format 3\u0000rest').length > 0);
});

test('redactValue drops secret-named keys entirely and redacts strings deep inside', () => {
  const circ = { a: 1 }; circ.self = circ;
  const { value, removed } = dx.redactValue({
    theme: 'dusk',
    autoScrapeHour: 6,
    sheetsServiceAccountJsonPath: '/Users/alec/keys/sa.json',
    supabaseAnonKey: 'eyJ...',
    metaAccessToken: 'EAAB...',
    youtubeApiKey: 'AIza...',
    nested: { clientSecret: 'x', note: 'Bearer abcdefghijklmnop', list: [{ refresh_token: 'r' }, 'ok'] },
    circ,
  });
  assert.equal(value.theme, 'dusk');
  assert.equal(value.autoScrapeHour, 6);
  for (const k of ['sheetsServiceAccountJsonPath', 'supabaseAnonKey', 'metaAccessToken', 'youtubeApiKey']) assert.ok(!(k in value), k);
  assert.ok(!('clientSecret' in value.nested));
  assert.equal(value.nested.note, 'Bearer [redacted]');
  assert.deepEqual(value.nested.list, [{}, 'ok']);
  assert.ok(removed.includes('metaAccessToken') && removed.includes('refresh_token'));
  assert.ok(!JSON.stringify(value).includes('EAAB'));
  for (const k of ['autoScrapeEnabled', 'workspaceTimezone', 'nightlyBackups', 'theme', 'footprint']) assert.equal(dx.isSecretKey(k), false, k);
});

test('device slug and file name: sa-diag-<device>-<stamp>.zip', () => {
  assert.equal(dx.deviceSlug("Alec's MacBook Pro.local"), 'Alec-s-MacBook-Pro');
  assert.equal(dx.deviceSlug(''), 'mac');
  assert.equal(dx.fileNameOf('mini', NOW), 'sa-diag-mini-20261001-090507.zip');
});

test('tailLines returns the last N lines of a large file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-diag-tail-'));
  try {
    const f = path.join(dir, 'main.log');
    fs.writeFileSync(f, Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n') + '\n');
    const lines = dx.tailLines(f, 2000);
    assert.equal(lines.length, 2000);
    assert.equal(lines[0], 'line 3000');
    assert.equal(lines[1999], 'line 4999');
    assert.equal(dx.tailLines(path.join(dir, 'missing.log')), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-diag-fx-'));
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES (1,'001_init.sql','2026-01-01'),(2,'070_import_mappings.sql','2026-10-01');
    CREATE TABLE posts (id INTEGER PRIMARY KEY, caption TEXT);
    INSERT INTO posts (caption) VALUES ('SECRET CAPTION CONTENT'), ('another caption');
    CREATE TABLE "odd ""name""" (x);`);
  const logPath = path.join(dir, 'main.log');
  fs.writeFileSync(logPath, ['[info] boot', ...Object.values(SECRETS), '[warn] done'].join('\n') + '\n');
  const tmp = path.join(dir, 'tmp'); fs.mkdirSync(tmp);
  const deps = {
    now: () => NOW,
    hostname: () => 'mini.local',
    app: () => ({ name: 'Fanmetrics', version: '1.6.0', packaged: false }),
    os: () => ({ platform: 'darwin', arch: 'arm64', release: '27.0.0' }),
    db: () => db,
    dbPath: () => path.join(dir, 'fanmetrics.sqlite'),
    settings: () => ({ theme: 'dusk', metaAccessToken: 'EAABsecret', github: { token: 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345' }, note: SECRETS.cookie }),
    logPath: () => logPath,
    syncStatus: () => ({ role: 'writer', publisher: { head: 12, lastPublishedAt: '2026-10-01T08:00:00Z', authToken: 'x' }, receiver: { partitions: { a: { seq: 4 } } }, heartbeat: null, deviceLabels: { d1: 'secret label' } }),
    listBackups: () => [{ name: '20261001-030000-nightly.sqlite', kind: 'nightly', at: NOW, bytes: 1234 }],
    tmpdir: () => tmp,
    log: { warn() {}, info() {} },
  };
  return { dir, db, tmp, deps };
}

test('preview lists the nine sections with counts, and the bundle is clean', () => {
  const fx = fixture();
  try {
    const p = dx.createDiagnosticsExport(fx.deps).preview();
    assert.equal(p.ok, true);
    assert.equal(p.fileName, 'sa-diag-mini-20261001-090507.zip');
    assert.deepEqual(p.sections.map((s) => s.key), ['app', 'schema', 'tables', 'log', 'sync', 'sync-detail', 'sync-errors', 'backups', 'settings']);
    const by = Object.fromEntries(p.sections.map((s) => [s.key, s]));
    assert.equal(by.schema.count, 2);
    assert.match(by.schema.detail, /070_import_mappings/);
    assert.equal(by.tables.count, 3);
    assert.equal(by.log.count, Object.keys(SECRETS).length + 2 + 2 /* pem spans 3 lines */);
    assert.equal(by.backups.count, 1);
    assert.match(by.settings.detail, /2 secret values removed/);
    assert.equal(p.clean, true);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('collected files: counts only, no row content, no secrets, no device labels', () => {
  const fx = fixture();
  try {
    const c = dx.createDiagnosticsExport(fx.deps).collect();
    const all = Object.values(c.files).join('\n');
    assert.ok(!all.includes('SECRET CAPTION CONTENT'), 'no row content');
    assert.ok(!all.includes('secret label'), 'device labels are not part of sync heads');
    assert.ok(!all.includes('EAABsecret'));
    for (const v of RAW_VALUES) assert.ok(!all.includes(v), `"${v}" leaked`);
    const tables = JSON.parse(c.files['tables.json']);
    assert.deepEqual(tables.find((t) => t.table === 'posts'), { table: 'posts', rows: 2 });
    assert.ok(tables.some((t) => t.table === 'odd "name"'), 'odd identifiers are quoted, not skipped');
    const sync = JSON.parse(c.files['sync.json']);
    assert.equal(sync.role, 'writer');
    assert.equal(sync.publisher.head, 12);
    assert.ok(!('authToken' in sync.publisher));
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('every source failing still previews honestly (null counts, never a throw)', () => {
  const boom = () => { throw new Error('x'); };
  const p = dx.createDiagnosticsExport({ now: () => NOW, hostname: boom, app: boom, os: boom, db: boom, dbPath: boom, settings: boom, logPath: boom, syncStatus: boom, listBackups: boom, tmpdir: () => os.tmpdir(), log: { warn() {} } }).preview();
  assert.equal(p.ok, true);
  for (const k of ['schema', 'tables', 'log', 'sync', 'backups', 'settings']) assert.equal(p.sections.find((s) => s.key === k).count, null, k);
});

test('writeZip refuses a relative or non-zip path', async () => {
  const fx = fixture();
  try {
    const svc = dx.createDiagnosticsExport(fx.deps);
    assert.deepEqual(await svc.writeZip('x.zip'), { ok: false, code: 'invalid-path' });
    assert.deepEqual(await svc.writeZip(path.join(fx.dir, 'x.txt')), { ok: false, code: 'invalid-path' });
    assert.deepEqual(await svc.writeZip(null), { ok: false, code: 'invalid-path' });
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('writeZip blocks the export when a secret would survive (leak gate)', async () => {
  const fx = fixture();
  try {
    // A JWT inside a key name is not removable by key redaction; the gate must stop it.
    let zipped = false;
    const svc = dx.createDiagnosticsExport({ ...fx.deps, zip: async () => { zipped = true; }, listBackups: () => [{ name: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijkl', kind: 'nightly', at: NOW, bytes: 1 }] });
    // listBackups names are written verbatim; force a raw JWT through to prove the gate.
    const res = await svc.writeZip(path.join(fx.dir, 'out.zip'));
    assert.deepEqual(res, { ok: false, code: 'leak-blocked' });
    assert.equal(zipped, false);
    assert.equal(fs.existsSync(path.join(fx.dir, 'out.zip')), false);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('writeZip writes the zip with ditto, includes exactly the nine files + README, and removes the temp folder', { skip: process.platform !== 'darwin' }, async () => {
  const fx = fixture();
  try {
    const dest = path.join(fx.dir, 'sa-diag-mini.zip');
    const res = await dx.createDiagnosticsExport(fx.deps).writeZip(dest);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(res.bytes > 0);
    assert.deepEqual(fs.readdirSync(fx.tmp), [], 'temp folder cleaned up');
    const listing = execFileSync('/usr/bin/zipinfo', ['-1', dest], { encoding: 'utf8' }).trim().split('\n').map((s) => path.basename(s)).filter(Boolean).sort();
    assert.deepEqual(listing.filter((n) => n.includes('.')), ['README.txt', 'app.json', 'backups.json', 'log.txt', 'schema.json', 'settings.json', 'sync-detail.json', 'sync-errors.json', 'sync.json', 'tables.json']);
    const out = path.join(fx.dir, 'unz'); fs.mkdirSync(out);
    execFileSync('/usr/bin/ditto', ['-x', '-k', dest, out]);
    const texts = [];
    const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else texts.push(fs.readFileSync(p)); } };
    walk(out);
    for (const buf of texts) {
      assert.notEqual(buf.subarray(0, 15).toString('latin1'), 'SQLite format 3', 'no database file');
      const t = buf.toString('utf8');
      for (const v of RAW_VALUES) assert.ok(!t.includes(v), `"${v}" in zip`);
      assert.deepEqual(dx.findLeaks(t), []);
    }
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('a failing zip step still removes the temp folder', async () => {
  const fx = fixture();
  try {
    const res = await dx.createDiagnosticsExport({ ...fx.deps, zip: async () => { throw new Error('ditto failed'); } }).writeZip(path.join(fx.dir, 'x.zip'));
    assert.deepEqual(res, { ok: false, code: 'write-failed' });
    assert.deepEqual(fs.readdirSync(fx.tmp), []);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

// ── critic round 1 (2026-10-01): permanent repros ───────────────────────────

// Every line the critic's redact.cjs leaked (or nearly did), with the raw secret part.
const CORPUS = [
  ['POST /auth/v1/token {"refresh_token":"v1.MRjTqK8zq9w-abcdefghijk"}', 'v1.MRjTqK8zq9w'],
  ['session {"refreshToken":"v1.MRjTqK8zq9w-abcdefghijk","accessToken":"opaqueAccess1234567890"}', 'opaqueAccess'],
  ['{"clientSecret":"GOCSPX-abcdefghijklmnop123"}', 'GOCSPX'],
  ['headers {"Authorization":"Token abcdef0123456789abcdef"}', 'abcdef0123456789'],
  ['headers {"x-api-key":"abcdef0123456789abcdef"}', 'abcdef0123456789'],
  ['headers {"cookie":"sp_dc=AQBxyzSECRETcookieValue1234; sp_key=zzz"}', 'AQBxyz'],
  ["req headers: { Cookie: 'sessionid=4567SECRET89; csrftoken=abcSECRET' }", 'SECRET'],
  ['SA_SYNC_TOKEN=abcdef123456SECRET', 'abcdef123456'],
  ['export SUPABASE_KEY=abcdefSECRET12345', 'abcdefSECRET'],
  ['SUPABASE_SERVICE_ROLE_KEY=sb_secret_xyz123', 'xyz123'],
  ['x-goog-api-key: AIzaSyD-SECRETkey1234567890abcd', 'SECRETkey'],
  ['AIzaSyD-SECRETkey1234567890abcdefgh', 'SECRETkey'],
  ['oauth callback code: 4/0AY0e-g7SECRETCODE', 'SECRETCODE'],
  ['spotify sp_dc cookie value AQBxyzSECRETcookieValue1234', 'SECRETcookie'],
  ['IG: {"sessionid":"1234%3AabcSECRET%3A12"}', 'abcSECRET'],
  ['webhook https://hooks.slack.com/services/T000/B000/XXXXSECRET', 'XXXXSECRET'],
  ['Authorization:Bearer abc.def', 'abc.def'],
  ['authorization = "Basic dXNlcjpwYXNz"', 'dXNlcjpwYXNz'],
  ['{"headers":{"authorization":"Bearer zzzzzzzzzzzz"}}', 'zzzzzzzzzzzz'],
];

test('F2: the critic corpus — every secret is gone, and the gate flags every raw line', () => {
  for (const [line, secret] of CORPUS) {
    const out = dx.redactText(line);
    assert.ok(!out.includes(secret), `"${secret}" survived: ${out}`);
    assert.deepEqual(dx.findLeaks(out), [], `gate quiet after redaction: ${out}`);
    assert.ok(dx.findLeaks(line).length > 0, `gate blind to: ${line}`);
    assert.equal(dx.redactText(out), out, `idempotent: ${out}`);
  }
});

test('excellence: every secret name × casing × form is redacted, and the gate flags the raw form', () => {
  const words = [['refresh', 'token'], ['client', 'secret'], ['api', 'key'], ['access', 'token'], ['service', 'role', 'key'], ['session', 'id'], ['sync', 'token'], ['db', 'password'], ['webhook', 'url'], ['sp', 'dc']];
  const casings = {
    snake: (w) => w.join('_'),
    camel: (w) => w[0] + w.slice(1).map((x) => x[0].toUpperCase() + x.slice(1)).join(''),
    kebab: (w) => w.join('-'),
    env: (w) => `SA_${w.join('_').toUpperCase()}`,
  };
  const value = 'Zq9SECRETvalue77';
  const forms = {
    eq: (n) => `${n}=${value}`,
    json: (n) => `{"${n}":"${value}"}`,
    colon: (n) => `${n}: ${value}`,
    single: (n) => `{ ${n}: '${value}' }`,
    exported: (n) => `export ${n}=${value}`,
  };
  for (const w of words) {
    for (const [cn, c] of Object.entries(casings)) {
      for (const [fn, f] of Object.entries(forms)) {
        const raw = f(c(w));
        const out = dx.redactText(raw);
        assert.ok(!out.includes(value), `${cn}/${fn}: ${out}`);
        assert.ok(dx.findLeaks(raw).length > 0, `gate blind: ${raw}`);
        assert.deepEqual(dx.findLeaks(out), [], `gate quiet: ${out}`);
      }
      assert.equal(dx.isSecretKey(c(w)), true, `isSecretKey(${c(w)})`);
    }
  }
});

test('F8: paths, ordinary words and the rest of a line survive', () => {
  assert.equal(dx.redactText('/Users/jdoe/Desktop'), '/Users/~/Desktop');
  assert.equal(dx.redactText('saved to /Users/jdoe/Library/Application Support/fanmetrics/exports/report-2026-10-01.xlsx'),
    'saved to /Users/~/Library/Application Support/fanmetrics/exports/report-2026-10-01.xlsx');
  assert.equal(dx.redactText('fetch https://x.supabase.co/rest?apikey=sb_secret_LEAK1 failed'), 'fetch https://x.supabase.co/rest?apikey=[redacted] failed');
  assert.equal(dx.redactText('Authorization: Bearer abcdefghijklmnop rejected (401)'), 'Authorization: [redacted] rejected (401)');
  assert.equal(dx.redactText('author: Alec, token_type=bearer, expires_in=3600'), 'author: Alec, token_type=bearer, expires_in=3600');
  const { value } = dx.redactValue({ exportDir: '/Users/jdoe/Desktop', author: 'x', webhookUrl: 'https://hooks.slack.com/services/T/B/X', sp_dc: 'AQB', sessionid: 's', csrftoken: 'c' });
  assert.deepEqual(value, { exportDir: '/Users/~/Desktop', author: 'x' });
});

test('F8: sync heads drop device and person labels, whatever the fixture carries', () => {
  const fx = fixture();
  try {
    const c = dx.createDiagnosticsExport({ ...fx.deps, syncStatus: () => ({ role: 'writer', writerLabel: 'Alec MBP',
      publisher: { head: 3, deviceLabel: 'Studio' }, receiver: { writerDisplayName: 'Alec' }, heartbeat: { deviceId: 'dev-123', at: '2026-10-01' } }) }).collect();
    const sync = JSON.parse(c.files['sync.json']);
    const text = c.files['sync.json'];
    for (const v of ['Alec MBP', 'Studio', 'dev-123', '"Alec"']) assert.ok(!text.includes(v), v);
    assert.equal(sync.publisher.head, 3);
    assert.equal(sync.heartbeat.at, '2026-10-01');
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('F2 end to end: a camelCase token in the log and sp_dc in settings never reach the zip', { skip: process.platform !== 'darwin' }, async () => {
  const fx = fixture();
  try {
    fs.appendFileSync(fx.deps.logPath(), '{"refreshToken":"v1.LEAKME123456"}\nSA_SYNC_TOKEN=LEAKENV999\n');
    const svc = dx.createDiagnosticsExport({ ...fx.deps, settings: () => ({ theme: 'dusk', sp_dc: 'SPDCSECRET', exportDir: '/Users/jdoe/Desktop' }) });
    const p = svc.preview();
    assert.equal(p.clean, true);
    assert.ok(p.removedKeys.includes('sp_dc'));
    assert.ok(p.excerpt.length > 0 && p.excerpt.length <= 20);
    assert.ok(p.excerpt.some((l) => l.includes('refreshToken')), 'the excerpt shows the redacted line');
    const dest = path.join(fx.dir, 'out.zip');
    assert.equal((await svc.writeZip(dest)).ok, true);
    const listing = execFileSync('/usr/bin/zipinfo', ['-1', dest], { encoding: 'utf8' }).trim().split('\n');
    assert.ok(listing.every((n) => n.startsWith('sa-diag-mini-')), 'one parent folder, so unzip never spills into Downloads');
    const out = path.join(fx.dir, 'unz'); fs.mkdirSync(out);
    execFileSync('/usr/bin/ditto', ['-x', '-k', dest, out]);
    const folder = path.join(out, fs.readdirSync(out)[0]);
    const all = fs.readdirSync(folder).map((n) => fs.readFileSync(path.join(folder, n), 'utf8')).join('\n');
    for (const v of ['LEAKME', 'LEAKENV', 'SPDCSECRET', 'jdoe']) assert.ok(!all.includes(v), v);
    assert.match(all, /"exportDir": "\/Users\/~\/Desktop"/);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('the preview reports the gate rule names when something would be blocked', () => {
  const fx = fixture();
  try {
    const p = dx.createDiagnosticsExport({ ...fx.deps, listBackups: () => [{ name: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijkl', kind: 'nightly', at: NOW, bytes: 1 }] }).preview();
    assert.equal(p.clean, false);
    assert.deepEqual(p.leaks, ['jwt']);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('redaction stays linear: 2,000 long lines redact and gate in well under the main-process budget', () => {
  const lines = [];
  for (let i = 0; i < 2000; i++) lines.push(i % 3 ? 'x'.repeat(1990) : `[info] key=abc /Users/a/b ${'A1b2'.repeat(400)} ${'a.b-c'.repeat(200)}`);
  const t = Date.now();
  const out = dx.redactText(lines.join('\n'));
  dx.findLeaks(out);
  // Measured ~0.2 s; the old url/e-mail rules took ~12 s (quadratic on long runs).
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
});

// ── critic round 2 (2026-10-01): permanent repros ───────────────────────────

const CORPUS2 = [
  ['facebook EAAGm0PX4ZCpsBAOZCZCgy7ZB1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJ', 'EAAGm0PX4'],
  ['ig IGQWRPa3ZAabcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_-abc', 'IGQWRPa3'],
  ['refresh=1//0gAbCdEfGhIjKlMnOpQrStUvWxYz', 'AbCdEfGhIj'],
  ['google said 1//0gAbCdEfGhIjKlMnOpQrStUvWxYz ok', 'AbCdEfGhIj'],
  ['spotify BQDxyzabcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_-ab', 'BQDxyz'],
  ['callback ?oauth_token=tok123&oauth_verifier=def123456', 'def123456'],
  ['callback ?oauth_token_secret=sec987654', 'sec987654'],
  ['{"jwt":"opaqueJwt0987654321"}', 'opaqueJwt'],
  ['auth.refresh=opaqueRefresh1234', 'opaqueRefresh'],
  ['github_pat=opaquePat12345678', 'opaquePat'],
  ['PAT: opaquePat12345678', 'opaquePat'],
];

test('G3: the bare token shapes this app handles (Meta, Instagram, Google refresh, Spotify, OAuth 1) are redacted and gated', () => {
  for (const [line, secret] of CORPUS2) {
    const out = dx.redactText(line);
    assert.ok(!out.includes(secret), `"${secret}" survived: ${out}`);
    assert.deepEqual(dx.findLeaks(out), [], `gate quiet after redaction: ${out}`);
    assert.ok(dx.findLeaks(line).length > 0, `gate blind to: ${line}`);
  }
  for (const k of ['refresh', 'jwt', 'pat', 'githubPat', 'github_pat', 'auth.refresh', 'idJwt']) assert.equal(dx.isSecretKey(k), true, k);
  // Common words that merely END in refresh/pat keep their values.
  for (const k of ['autoRefresh', 'compat', 'lastRefreshAt']) assert.equal(dx.isSecretKey(k), false, k);
  assert.equal(dx.redactText('autoRefresh=true compat=1'), 'autoRefresh=true compat=1');
  const { value } = dx.redactValue({ refresh: '1//0gLEAKLEAKLEAKLEAKLEAKLEAK', jwt: 'x', autoRefresh: true });
  assert.deepEqual(value, { autoRefresh: true });
});

test('G4: sync.json drops installId, orgId and the writer install too', () => {
  const fx = fixture();
  try {
    const c = dx.createDiagnosticsExport({ ...fx.deps, syncStatus: () => ({ role: 'reader',
      receiver: { head: 7, writerInstallId: 'W-INSTALL-9', org_id: 'ORG-42' },
      heartbeat: { deviceId: 'dev-123', installId: 'INSTALL-UUID-1', install_id: 'INSTALL-UUID-2', at: '2026-10-01' } }) }).collect();
    const text = c.files['sync.json'];
    for (const v of ['INSTALL-UUID-1', 'INSTALL-UUID-2', 'W-INSTALL-9', 'ORG-42', 'dev-123']) assert.ok(!text.includes(v), v);
    const sync = JSON.parse(text);
    assert.equal(sync.receiver.head, 7);
    assert.equal(sync.heartbeat.at, '2026-10-01');
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('G5: quoted captured text in log lines is cut; the gate checks log.txt for it', () => {
  const lines = [
    ['caption: "SECRET CAPTION CONTENT"', 'SECRET CAPTION'],
    ['{"postId":"1","caption":"my private caption","views":3}', 'my private caption'],
    ["comment_text='a fan comment here'", 'a fan comment'],
    ['{"title":"Unreleased Song","description":"draft notes \\"quoted\\" inside"}', 'Unreleased Song'],
    ['bio: "artist bio words"', 'artist bio'],
  ];
  for (const [raw, secret] of lines) {
    const out = dx.redactLogText(raw);
    assert.ok(!out.includes(secret), `${secret} survived: ${out}`);
    assert.deepEqual(dx.findLeaks(out, { content: true }), [], out);
    assert.ok(dx.findLeaks(raw, { content: true }).includes('captured text'), raw);
    assert.equal(dx.redactLogText(out), out, 'idempotent');
  }
  // Facts that only NAME content survive: counts, booleans, numbers.
  for (const keep of ['comment_count=12', 'hasCaption: true', '{"comments":40}', 'title length 12']) assert.equal(dx.redactLogText(keep), keep);
  // Settings and sync keys such as `title` are not content: the gate does not apply there.
  assert.deepEqual(dx.findLeaks('{"title":"Green Door"}'), []);
  const fx = fixture();
  try {
    fs.appendFileSync(fx.deps.logPath(), 'caption: "SECRET CAPTION CONTENT"\n{"commentText":"fan words"}\n');
    const svc = dx.createDiagnosticsExport(fx.deps);
    const c = svc.collect();
    assert.ok(!c.files['log.txt'].includes('SECRET CAPTION'));
    assert.ok(!c.files['log.txt'].includes('fan words'));
    assert.match(c.files['log.txt'], /caption: "\[content\]"/);
    assert.equal(svc.preview().clean, true);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'diagnostics-export.js'), 'utf8');
  assert.match(src, /leaksOf\(file, text\)\.length\) return \{ ok: false, code: 'leak-blocked' \}/);
  assert.doesNotMatch(src, /No database or captured content is included/, 'the README claims only what the code does');
});

// A tiny seeded generator, so the property test is reproducible.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const B64 = `${ALNUM}+/`;
const URLSAFE = `${ALNUM}_-`;
function runOf(r, alphabet, min, max) {
  const n = min + Math.floor(r() * (max - min + 1));
  let out = '';
  for (let i = 0; i < n; i++) out += alphabet[Math.floor(r() * alphabet.length)];
  return out;
}

// One generator per named rule. A new rule without one fails the test below.
const GEN = {
  'private key': (r) => `-----BEGIN PRIVATE KEY-----\n${runOf(r, B64, 64, 64)}\n${runOf(r, B64, 40, 64)}\n-----END PRIVATE KEY-----`,
  'key material': (r) => `${runOf(r, ALNUM, 30, 40)}+${runOf(r, B64, 20, 30)}==`,
  'cookie header': (r) => `cookie: ${runOf(r, 'abcdefghij', 3, 8)}=${runOf(r, ALNUM, 6, 20)}; x=${runOf(r, ALNUM, 4, 9)}`,
  'authorization header': (r) => `Authorization: ${runOf(r, ALNUM, 6, 30)}`,
  'secret value': (r) => `${runOf(r, 'abcxyz', 0, 6)}_token=${runOf(r, ALNUM, 6, 30)}`,
  'bearer token': (r) => `sent Bearer ${runOf(r, URLSAFE, 8, 40)}`,
  'basic credentials': (r) => `with Basic ${runOf(r, B64, 8, 30)}`,
  'supabase key': (r) => `sb_${r() < 0.5 ? 'secret' : 'publishable'}_${runOf(r, URLSAFE, 4, 40)}`,
  'supabase token': (r) => `sbp_${runOf(r, ALNUM, 8, 40)}`,
  'github token': (r) => (r() < 0.5 ? `github_pat_${runOf(r, `${ALNUM}_`, 4, 60)}` : `ghp_${runOf(r, ALNUM, 8, 40)}`),
  'google token': (r) => `ya29.${runOf(r, `${URLSAFE}.`, 8, 60)}`,
  'google api key': (r) => `AIza${runOf(r, URLSAFE, 20, 40)}`,
  'oauth code': (r) => `got 4/0A${runOf(r, URLSAFE, 8, 60)}`,
  'spotify cookie': (r) => `AQ${runOf(r, URLSAFE, 20, 80)}`,
  'spotify token': (r) => `BQ${runOf(r, URLSAFE, 60, 120)}`,
  'google refresh token': (r) => `1//0${runOf(r, URLSAFE, 20, 80)}`,
  'meta token': (r) => `EAA${runOf(r, ALNUM, 60, 160)}`,
  'instagram token': (r) => `IG${runOf(r, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 2, 2)}${runOf(r, URLSAFE, 60, 140)}`,
  'slack token': (r) => `xoxb-${runOf(r, `${ALNUM}-`, 8, 40)}`,
  'webhook url': (r) => `https://hooks.slack.com/services/${runOf(r, ALNUM, 4, 12)}/${runOf(r, ALNUM, 4, 12)}`,
  'api key': (r) => `sk-${runOf(r, URLSAFE, 12, 60)}`,
  'aws key': (r) => `AKIA${runOf(r, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 16, 16)}`,
  jwt: (r) => `eyJ${runOf(r, URLSAFE, 5, 30)}.${runOf(r, URLSAFE, 5, 60)}.${runOf(r, URLSAFE, 5, 40)}`,
  'url credentials': (r) => `https://${runOf(r, 'abcdefgh', 3, 10)}:${runOf(r, ALNUM, 4, 20)}@example.com/x`,
  'secret url parameter': (r) => `/cb?${r() < 0.5 ? 'code' : 'access_token'}=${runOf(r, ALNUM, 4, 30)}&x=1`,
};

test('excellence: for every rule, random matching strings in random log lines are redacted and the gate is never weaker', () => {
  const names = [...new Set(dx.RULES.map((x) => x.name).filter(Boolean))];
  for (const n of names) assert.ok(GEN[n], `rule "${n}" has a generator`);
  const r = rng(20261001);
  const filler = () => `[${runOf(r, 'abcdefghij', 3, 8)}] ${runOf(r, 'abcdefghijklmnop ', 0, 40)}`;
  for (const n of names) {
    for (let i = 0; i < 50; i++) {
      // Line-shaped rules (PEM blocks, bare key lines) stand on their own lines.
      const raw = n === 'key material' || n === 'private key' ? `${filler()}\n${GEN[n](r)}\n${filler()}` : `${filler()} ${GEN[n](r)} ${filler()}`;
      assert.ok(dx.findLeaks(raw).length > 0, `gate blind (${n}): ${raw}`);
      const out = dx.redactLogText(raw);
      assert.deepEqual(dx.findLeaks(out, { content: true }), [], `gate after redaction (${n}): ${out}`);
    }
  }
});

test('excellence: over the repo source, redaction then the gate never false-alarms (Save never sticks)', () => {
  const root = path.join(__dirname, '..');
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|cjs|css)$/.test(e.name)) files.push(p);
    }
  };
  walk(path.join(root, 'electron'));
  walk(path.join(root, 'renderer', 'social'));
  let blocks = 0;
  for (const f of files) {
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    // Every fourth 50-line block keeps this under ~2 s on a shared machine.
    for (let i = 0; i < lines.length; i += 200) {
      const out = dx.redactLogText(lines.slice(i, i + 50).join('\n'));
      assert.deepEqual(dx.findLeaks(out, { content: true }), [], `${path.relative(root, f)}:${i + 1}`);
      blocks += 1;
    }
  }
  assert.ok(blocks > 500, `checked ${blocks} blocks`);
});

// ── release 18 lane D: sync-detail / sync-errors, Desktop write, upload subset ──

const JOURNAL = [
  { at: '2026-10-01T08:00:00.000Z', kind: 'publish', code: null, partition: 'artist:a1', seq: 4, detail: { rows: 10 }, message: 'ok' },
  { at: '2026-10-01T08:01:00.000Z', kind: 'shrink', code: 'E_EDITION_SHRINK_LOCAL', partition: 'artist:a1', seq: 5, detail: null, message: 'held' },
];

function r18Fixture(extra = {}) {
  const fx = fixture();
  const desktop = path.join(fx.dir, 'Desktop'); fs.mkdirSync(desktop);
  const revealed = [];
  fx.deps = {
    ...fx.deps,
    syncStatus: () => ({ role: 'writer', publisher: { state: 'idle', partitions: { 'artist:a1': { seq: 4, committedAt: '2026-10-01T08:00:00Z' } }, pending: [{ partition: 'artist:a1', seq: 5, uploaded: false }] }, receiver: { partitions: {} }, heartbeat: { state: 'ok', installId: 'inst-1', orgId: 'org-1' }, deviceLabels: { d1: 'secret label' } }),
    journalTail: (n) => JOURNAL.slice(-n),
    desktopDir: () => desktop,
    deviceLabel: () => 'Al’s Mac mini',
    reveal: (p) => revealed.push(p),
    zip: async (src, dest) => { fs.writeFileSync(dest, `zip of ${fs.readdirSync(src).sort().join(',')}`); },
    ...extra,
  };
  return { ...fx, desktop, revealed };
}

test('r18: sync-detail.json and sync-errors.json carry partitions and plain words, no identities', () => {
  const fx = r18Fixture();
  try {
    const c = dx.createDiagnosticsExport(fx.deps).collect();
    const detail = JSON.parse(c.files['sync-detail.json']);
    assert.equal(detail.role, 'writer');
    assert.deepEqual(detail.partitions.map((p) => [p.partition, p.kind]), [['artist:a1', 'base']]);
    assert.equal(detail.pending.publisher.entries[0].seq, 5);
    const errs = JSON.parse(c.files['sync-errors.json']);
    assert.equal(errs.length, 2);
    assert.equal(errs[1].code, 'E_EDITION_SHRINK_LOCAL');
    assert.match(errs[1].words, /held back/);
    const all = c.files['sync-detail.json'] + c.files['sync-errors.json'];
    for (const v of ['inst-1', 'org-1', 'secret label']) assert.ok(!all.includes(v), v);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('r18: writeToDesktop writes sa-diag-<label>-<YYYYMMDD-HHMM>.zip, reveals it, and never overwrites', async () => {
  const fx = r18Fixture();
  try {
    const svc = dx.createDiagnosticsExport(fx.deps);
    const a = await svc.writeToDesktop();
    assert.equal(a.ok, true, JSON.stringify(a));
    assert.equal(path.basename(a.path), 'sa-diag-Al-s-Mac-mini-20261001-0905.zip');
    assert.equal(path.dirname(a.path), fx.desktop);
    assert.match(fs.readFileSync(a.path, 'utf8'), /sync-detail\.json.*sync-errors\.json/);
    const b = await svc.writeToDesktop();
    assert.equal(path.basename(b.path), 'sa-diag-Al-s-Mac-mini-20261001-0905-2.zip');
    assert.deepEqual(fx.revealed, [a.path, b.path]);
    assert.deepEqual(await dx.createDiagnosticsExport({ ...fx.deps, desktopDir: () => 'relative' }).writeToDesktop(), { ok: false, code: 'no-desktop' });
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('r18: the upload subset is app/sync/sync-detail/sync-errors/tables only — never log or settings', () => {
  const fx = r18Fixture();
  try {
    const u = dx.createDiagnosticsExport(fx.deps).collectForUpload();
    assert.equal(u.ok, true, JSON.stringify(u));
    assert.deepEqual(Object.keys(u.body.files).sort(), ['app.json', 'sync-detail.json', 'sync-errors.json', 'sync.json', 'tables.json']);
    const text = JSON.stringify(u.body);
    assert.ok(u.bytes <= dx.UPLOAD_MAX_BYTES);
    assert.ok(!text.includes('[info] boot'), 'no log line');
    assert.ok(!text.includes('dusk'), 'no settings value');
    for (const v of RAW_VALUES) assert.ok(!text.includes(v), v);
    assert.deepEqual(dx.findLeaks(text), []);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('r18: the person\'s note rides in the upload body (trimmed, capped) and passes the leak gate', () => {
  const fx = r18Fixture();
  try {
    const svc = dx.createDiagnosticsExport(fx.deps);
    const u = svc.collectForUpload({ note: `  numbers dipped after the merge ${'x'.repeat(600)}` });
    assert.equal(u.ok, true);
    assert.ok(u.body.note.startsWith('numbers dipped after the merge'));
    assert.equal(u.body.note.length, 500);
    assert.equal(svc.collectForUpload().body.note, undefined, 'no note, no field');
    assert.deepEqual(svc.collectForUpload({ note: 'my key sb_secret_AbCdEf0123456789xyz' }), { ok: false, code: 'leak-blocked' });
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('r18: the upload body stays under 512 KB by dropping the oldest journal records', () => {
  const big = Array.from({ length: 20000 }, (_, i) => ({ at: '2026-10-01T08:00:00.000Z', kind: 'apply', code: 'E_EDITION_HASH', partition: `artist:a${i % 50}`, seq: i, detail: { rows: i, note: 'x'.repeat(60) } }));
  const fx = r18Fixture({ journalTail: (n) => big.slice(-n) });
  try {
    const u = dx.createDiagnosticsExport(fx.deps).collectForUpload();
    assert.equal(u.ok, true);
    assert.ok(Buffer.byteLength(JSON.stringify(u.body)) <= 512 * 1024);
    assert.ok(u.body.files['sync-errors.json'].length >= 1);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('r18: a planted sb_secret_ / JWT / sp_dc blocks both the Desktop export and the upload', async () => {
  for (const planted of ['sb_secret_AbCdEf0123456789xyz', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijkl', 'sp_dc=AQB12345secretcookie']) {
    const fx = r18Fixture();
    try {
      // Table names are written verbatim into tables.json (part of both bundles).
      fx.db.exec(`CREATE TABLE "${planted.replace(/"/g, '""')}" (x)`);
      const svc = dx.createDiagnosticsExport(fx.deps);
      assert.deepEqual(await svc.writeToDesktop(), { ok: false, code: 'leak-blocked' }, planted);
      assert.deepEqual(fs.readdirSync(fx.desktop), [], planted);
      assert.deepEqual(fx.revealed, []);
      assert.deepEqual(svc.collectForUpload(), { ok: false, code: 'leak-blocked' }, planted);
    } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
  }
});

test('r18: secrets planted in sync status or the journal are redacted out of sync-detail / sync-errors', () => {
  const fx = r18Fixture({
    syncStatus: () => ({ role: 'reader', receiver: { partitions: { k: { localPartition: 'org', appliedSeq: 2, lastError: { code: 'E_EDITION_HASH', message: 'Bearer abcdefghijklmnop123456' } } } }, heartbeat: { state: 'ok', token: 'sb_secret_AbCdEf0123456789xyz' } }),
    journalTail: () => [{ at: '2026-10-01T08:00:00.000Z', kind: 'apply', code: 'E_EDITION_APPLY', partition: 'org', seq: 2, detail: { why: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijkl', cookie: 'sp_dc=AQB12345secretcookie' } }],
  });
  try {
    const c = dx.createDiagnosticsExport(fx.deps).collect();
    for (const f of ['sync-detail.json', 'sync-errors.json']) {
      const t = c.files[f];
      assert.deepEqual(dx.findLeaks(t), [], f);
      for (const v of ['AbCdEf0123456789xyz', 'abcdefghijklmnop123456', 'AQB12345secretcookie', 'eyJzdWIiOiIxMjM0In0']) assert.ok(!t.includes(v), `${f}: ${v}`);
    }
    assert.equal(dx.createDiagnosticsExport(fx.deps).collectForUpload().ok, true);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});
