'use strict';

// Personas write-model + backfill idempotency.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-personas-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const {
  upsertPersona,
  deletePersona,
  assignPlatformToPersona,
  backfillPersonas,
  assignUnassignedPlatformsToPrimary,
} = require('../electron/v2/write-models/personas');
const { loadPersonas } = require('../electron/v2/read-models/personas-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('upsertPersona: inserts then upserts by (account, name) without duplicating', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  const r1 = upsertPersona({ accountId: 'acc-1', name: 'Elias Thorne III', isPrimary: true });
  assert.ok(r1.id);
  const r2 = upsertPersona({ accountId: 'acc-1', name: 'Elias Thorne III', payload: { color: 'blue' } });
  assert.equal(r2.id, r1.id, 'same (account,name) resolves to same id');
  const rows = getDb().prepare('SELECT * FROM personas WHERE account_id = ?').all('acc-1');
  assert.equal(rows.length, 1, 'no duplicate persona');
  assert.ok(rows[0].payload_json.includes('blue'), 'payload updated on upsert');
});

test('assignPlatformToPersona: links a platform, then clears it', () => {
  freshDb();
  upsertAccount({ id: 'acc-2', name: 'Artist' });
  upsertPlatform({ accountId: 'acc-2', platformKey: 'tiktok', basePlatform: 'tiktok' });
  const p = upsertPersona({ accountId: 'acc-2', name: 'Mr. Synth Man', isPrimary: false });
  const a = assignPlatformToPersona({ accountId: 'acc-2', platformKey: 'tiktok', personaId: p.id });
  assert.equal(a.ok, true);
  let row = getDb().prepare('SELECT persona_id FROM account_platforms WHERE account_id=? AND platform_key=?').get('acc-2', 'tiktok');
  assert.equal(row.persona_id, p.id);
  assignPlatformToPersona({ accountId: 'acc-2', platformKey: 'tiktok', personaId: null });
  row = getDb().prepare('SELECT persona_id FROM account_platforms WHERE account_id=? AND platform_key=?').get('acc-2', 'tiktok');
  assert.equal(row.persona_id, null, 'persona cleared back to unassigned');
});

test('deletePersona: removes a NON-primary persona and SET NULLs its platforms', () => {
  freshDb();
  upsertAccount({ id: 'acc-3', name: 'Artist' });
  upsertPlatform({ accountId: 'acc-3', platformKey: 'instagram', basePlatform: 'instagram' });
  upsertPersona({ accountId: 'acc-3', name: 'Primary', isPrimary: true });
  const p = upsertPersona({ accountId: 'acc-3', name: 'Side', isPrimary: false });
  assignPlatformToPersona({ accountId: 'acc-3', platformKey: 'instagram', personaId: p.id });
  const res = deletePersona({ id: p.id, accountId: 'acc-3' });
  assert.equal(res.ok, true);
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM personas WHERE id=?').get(p.id).n, 0);
  const row = getDb().prepare('SELECT persona_id FROM account_platforms WHERE account_id=?').get('acc-3');
  assert.equal(row.persona_id, null, 'platform survives, persona_id nulled');
});

test('deletePersona: refuses to delete the PRIMARY persona (NAV-3)', () => {
  freshDb();
  upsertAccount({ id: 'acc-3b', name: 'Artist' });
  const p = upsertPersona({ accountId: 'acc-3b', name: 'Elias', isPrimary: true });
  const res = deletePersona({ id: p.id, accountId: 'acc-3b' });
  assert.equal(res.ok, false, 'primary delete is refused');
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM personas WHERE id=?').get(p.id).n, 1, 'primary persona survives');
});

test('deletePersona: a persona id under the WRONG account is not deleted (NAV-3 cross-tenant)', () => {
  freshDb();
  upsertAccount({ id: 'acc-own', name: 'Owner' });
  upsertAccount({ id: 'acc-other', name: 'Other' });
  upsertPersona({ accountId: 'acc-own', name: 'Primary', isPrimary: true });
  const victim = upsertPersona({ accountId: 'acc-own', name: 'Side', isPrimary: false });
  const res = deletePersona({ id: victim.id, accountId: 'acc-other' });
  assert.equal(res.ok, false, 'cross-tenant delete refused (not found under that account)');
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM personas WHERE id=?').get(victim.id).n, 1, 'victim persona survives');
});

test('backfillPersonas: creates one primary persona per account + assigns NULL platforms', () => {
  freshDb();
  upsertAccount({ id: 'acc-4', name: 'Elias Thorne III' });
  upsertPlatform({ accountId: 'acc-4', platformKey: 'tiktok', basePlatform: 'tiktok' });
  upsertPlatform({ accountId: 'acc-4', platformKey: 'spotify', basePlatform: 'spotify' });
  const res = backfillPersonas();
  assert.equal(res.createdPersonas, 1);
  assert.equal(res.assignedPlatforms, 2);
  const persona = getDb().prepare('SELECT * FROM personas WHERE account_id=? AND is_primary=1').get('acc-4');
  assert.equal(persona.name, 'Elias Thorne III', 'primary persona named after the account');
  const assigned = getDb().prepare('SELECT COUNT(*) n FROM account_platforms WHERE account_id=? AND persona_id=?')
    .get('acc-4', persona.id);
  assert.equal(assigned.n, 2, 'both platforms assigned to primary persona');
});

test('backfillPersonas: second run is a no-op (idempotent)', () => {
  freshDb();
  upsertAccount({ id: 'acc-5', name: 'Artist' });
  upsertPlatform({ accountId: 'acc-5', platformKey: 'tiktok', basePlatform: 'tiktok' });
  const first = backfillPersonas();
  assert.equal(first.createdPersonas, 1);
  assert.equal(first.assignedPlatforms, 1);
  const second = backfillPersonas();
  assert.equal(second.createdPersonas, 0, 'no new persona on re-run');
  assert.equal(second.assignedPlatforms, 0, 'no re-assignment on re-run');
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM personas WHERE account_id=?').get('acc-5').n, 1,
    'exactly one persona after two backfills');
});

test('backfillPersonas: skips already-archived accounts', () => {
  freshDb();
  const now = new Date().toISOString();
  getDb().prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run('acc-arch', 'Archived', now, now, now);
  const res = backfillPersonas();
  assert.equal(res.createdPersonas, 0, 'archived account gets no primary persona');
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM personas WHERE account_id=?').get('acc-arch').n, 0);
});

// ---------------------------------------------------------------------------
// assignUnassignedPlatformsToPrimary — run after an account save so freshly
// added platforms (mirrored in with persona_id = NULL) join the primary persona
// and become visible on the Personas screen, without disturbing platforms the
// user has deliberately assigned to another persona.
// ---------------------------------------------------------------------------

test('assignUnassignedPlatformsToPrimary: a newly-added (NULL) platform joins the existing primary', () => {
  freshDb();
  upsertAccount({ id: 'acc-6', name: 'Elias Thorne' });
  const primary = upsertPersona({ accountId: 'acc-6', name: 'Elias Thorne', isPrimary: true });
  // An existing assigned platform + a freshly-added unassigned one (e.g. Twitch).
  upsertPlatform({ accountId: 'acc-6', platformKey: 'instagram', basePlatform: 'instagram' });
  assignPlatformToPersona({ accountId: 'acc-6', platformKey: 'instagram', personaId: primary.id });
  upsertPlatform({ accountId: 'acc-6', platformKey: 'twitch', basePlatform: 'twitch' }); // persona_id = NULL

  const res = assignUnassignedPlatformsToPrimary({ accountId: 'acc-6', accountName: 'Elias Thorne' });
  assert.equal(res.assigned, 1, 'only the unassigned platform was assigned');
  const tw = getDb().prepare('SELECT persona_id FROM account_platforms WHERE account_id=? AND platform_key=?').get('acc-6', 'twitch');
  assert.equal(tw.persona_id, primary.id, 'Twitch now belongs to the primary persona (visible on Personas)');
});

test('assignUnassignedPlatformsToPrimary: does NOT touch a platform assigned to another persona', () => {
  freshDb();
  upsertAccount({ id: 'acc-7', name: 'Elias Thorne' });
  const primary = upsertPersona({ accountId: 'acc-7', name: 'Elias Thorne', isPrimary: true });
  const alt = upsertPersona({ accountId: 'acc-7', name: 'Mr. Synth Man', isPrimary: false });
  upsertPlatform({ accountId: 'acc-7', platformKey: 'tiktok', basePlatform: 'tiktok' });
  assignPlatformToPersona({ accountId: 'acc-7', platformKey: 'tiktok', personaId: alt.id });
  upsertPlatform({ accountId: 'acc-7', platformKey: 'youtubemusic', basePlatform: 'youtubemusic' }); // NULL

  assignUnassignedPlatformsToPrimary({ accountId: 'acc-7', accountName: 'Elias Thorne' });
  const tk = getDb().prepare('SELECT persona_id FROM account_platforms WHERE account_id=? AND platform_key=?').get('acc-7', 'tiktok');
  const ym = getDb().prepare('SELECT persona_id FROM account_platforms WHERE account_id=? AND platform_key=?').get('acc-7', 'youtubemusic');
  assert.equal(tk.persona_id, alt.id, 'a deliberately-moved account keeps its persona');
  assert.equal(ym.persona_id, primary.id, 'the unassigned YouTube Music account joins primary');
});

test('assignUnassignedPlatformsToPrimary: creates a primary when none exists yet', () => {
  freshDb();
  upsertAccount({ id: 'acc-8', name: 'New Artist' });
  upsertPlatform({ accountId: 'acc-8', platformKey: 'spotify', basePlatform: 'spotify' });
  const res = assignUnassignedPlatformsToPrimary({ accountId: 'acc-8', accountName: 'New Artist' });
  assert.equal(res.assigned, 1);
  const primary = getDb().prepare('SELECT * FROM personas WHERE account_id=? AND is_primary=1').get('acc-8');
  assert.ok(primary, 'a primary persona was created');
  assert.equal(primary.name, 'New Artist', 'named after the account');
  const sp = getDb().prepare('SELECT persona_id FROM account_platforms WHERE account_id=? AND platform_key=?').get('acc-8', 'spotify');
  assert.equal(sp.persona_id, primary.id);
});

test('assignUnassignedPlatformsToPrimary: no-op when nothing is unassigned', () => {
  freshDb();
  upsertAccount({ id: 'acc-9', name: 'Artist' });
  const primary = upsertPersona({ accountId: 'acc-9', name: 'Artist', isPrimary: true });
  upsertPlatform({ accountId: 'acc-9', platformKey: 'instagram', basePlatform: 'instagram' });
  assignPlatformToPersona({ accountId: 'acc-9', platformKey: 'instagram', personaId: primary.id });
  const res = assignUnassignedPlatformsToPrimary({ accountId: 'acc-9', accountName: 'Artist' });
  assert.equal(res.assigned, 0, 'nothing to assign');
});

test('upsertPersona: rename-by-id (same id, new name) succeeds and updates the row (#14)', () => {
  freshDb();
  upsertAccount({ id: 'acc-r1', name: 'Artist' });
  const r1 = upsertPersona({ id: 'p-rename-1', accountId: 'acc-r1', name: 'Alpha', isPrimary: true });
  assert.equal(r1.ok, true, 'initial create returned ok');
  assert.equal(r1.id, 'p-rename-1', 'id preserved on create');
  // Pre-fix this threw "UNIQUE constraint failed: personas.id" (rename was impossible).
  const r2 = upsertPersona({ id: 'p-rename-1', accountId: 'acc-r1', name: 'Beta', isPrimary: true });
  assert.equal(r2.ok, true, 'rename returned ok (no throw)');
  assert.equal(r2.id, 'p-rename-1', 'id unchanged after rename');
  const rows = getDb().prepare('SELECT * FROM personas WHERE id = ?').all('p-rename-1');
  assert.equal(rows.length, 1, 'exactly one row for this id after rename');
  assert.equal(rows[0].name, 'Beta', 'name updated to the renamed value');
});

test('upsertPersona: rename onto an existing name in the same account is rejected (#14)', () => {
  freshDb();
  upsertAccount({ id: 'acc-r2', name: 'Artist' });
  upsertPersona({ id: 'p-r2-a', accountId: 'acc-r2', name: 'Alpha', isPrimary: true });
  upsertPersona({ id: 'p-r2-b', accountId: 'acc-r2', name: 'Gamma', isPrimary: false });
  assert.throws(
    () => upsertPersona({ id: 'p-r2-b', accountId: 'acc-r2', name: 'Alpha', isPrimary: false }),
    /UNIQUE constraint failed/i,
    'renaming onto an existing name in the same account is rejected by UNIQUE(account_id,name)',
  );
});

// SETT-01 (HIGH, data bug): the renderer's rename action
// (renderer/social/screens/settings/personas.js) sends only { name } — no
// isPrimary key at all — via window.api.v2.personas.update(). The validated
// payload (electron/shared/validate.js validatePersonaPayload) then carries
// isPrimary as `undefined` (genuinely omitted, not `false`) into the IPC
// handler, which now passes that `undefined` straight through to
// upsertPersona() instead of coercing it to false. Renaming a PRIMARY persona
// with an isPrimary-omitted payload must NOT demote it to non-primary, and
// must not leave the account without a primary persona (which would let a
// backfill/read model spawn a second one on next load).
test('upsertPersona: rename of the PRIMARY persona with isPrimary omitted preserves is_primary=1 (SETT-01)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sett01', name: 'Artist' });

  // Create the primary persona exactly like personas:create would.
  const created = upsertPersona({ id: 'p-sett01', accountId: 'acc-sett01', name: 'Original Name', isPrimary: true });
  assert.equal(created.ok, true, 'initial create returned ok');
  assert.equal(created.isPrimary, true, 'create reports isPrimary true');

  // Rename it the same way the renderer + IPC handler now do: isPrimary key
  // is entirely absent from the call, mirroring validatePersonaPayload's
  // output for a { name }-only patch (data.isPrimary === undefined).
  const renamed = upsertPersona({ id: 'p-sett01', accountId: 'acc-sett01', name: 'Renamed Persona' });
  assert.equal(renamed.ok, true, 'rename returned ok');
  assert.equal(renamed.isPrimary, true, 'rename result reports is_primary preserved as true');

  const row = getDb().prepare('SELECT * FROM personas WHERE id = ?').get('p-sett01');
  assert.equal(row.name, 'Renamed Persona', 'name updated to the renamed value');
  assert.equal(row.is_primary, 1, 'is_primary stays 1 in the DB after an isPrimary-omitted rename');

  // No duplicate primary spawns on next load: exactly one persona, and it is
  // reported as primary by the read model (guards against a stale-primary-less
  // account silently growing a second is_primary=1 row via backfill/mirror).
  const vm = loadPersonas('acc-sett01');
  assert.equal(vm.personas.length, 1, 'still exactly one persona for the account');
  assert.equal(vm.personas[0].isPrimary, true, 'read model still reports it as primary');

  const backfillResult = backfillPersonas();
  assert.equal(backfillResult.createdPersonas, 0, 'backfill does not spawn a second primary persona');
  const rowsAfterBackfill = getDb().prepare(
    'SELECT COUNT(*) AS n FROM personas WHERE account_id = ? AND is_primary = 1'
  ).get('acc-sett01');
  assert.equal(rowsAfterBackfill.n, 1, 'exactly one is_primary=1 row for the account after backfill runs again');
});

// Companion case: the upsert-BY-NAME conflict path (no id passed) must apply
// the same tri-state rule — an isPrimary-omitted upsert onto an existing
// PRIMARY persona (matched by account_id+name) must not demote it either.
test('upsertPersona: upsert-by-name onto the PRIMARY persona with isPrimary omitted preserves is_primary=1 (SETT-01)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sett01b', name: 'Artist' });

  const created = upsertPersona({ accountId: 'acc-sett01b', name: 'Solo', isPrimary: true });
  assert.equal(created.isPrimary, true);

  // Same name, no id, isPrimary omitted — hits the ON CONFLICT(account_id, name) path.
  const updated = upsertPersona({ accountId: 'acc-sett01b', name: 'Solo', payload: { note: 'touched' } });
  assert.equal(updated.id, created.id, 'resolves to the same persona by (account_id, name)');
  assert.equal(updated.isPrimary, true, 'upsert-by-name result reports is_primary preserved as true');

  const row = getDb().prepare('SELECT is_primary FROM personas WHERE id = ?').get(created.id);
  assert.equal(row.is_primary, 1, 'is_primary stays 1 after an isPrimary-omitted upsert-by-name');
});

