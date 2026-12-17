'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateSettingsPatch,
  validateTeamCoordOpts,
  validateTeamMemberRevoke,
  validateTeamPairBegin,
  validateTeamPairComplete,
  validateTeamSasConfirm,
  validateTeamSyncOpts,
} = require('../electron/shared/validate');

const UUID_A = 'aaaaaaaa-0000-0000-0000-000000000001';

test('team validators normalize pair begin email and default join-org mode', () => {
  assert.deepEqual(
    validateTeamPairBegin({ email: '  Zoe@GreenDoor.Example  ' }),
    { email: 'zoe@greendoor.example', mode: 'join-org' },
  );
  assert.deepEqual(
    validateTeamPairBegin({ mode: 'create-org' }),
    { mode: 'create-org' },
  );
  assert.deepEqual(
    validateTeamPairBegin({ mode: 'join-org', inviteCode: '  ABC-123  ' }),
    { mode: 'join-org', inviteCode: 'ABC-123' },
  );
});

test('team validators reject malformed email and prototype-pollution keys', () => {
  assert.throws(() => validateTeamPairBegin({ email: 'not-email' }), /exactly one @/);
  assert.throws(() => validateTeamPairBegin({ inviteCode: '' }), /inviteCode/);
  const payload = { email: 'a@b.com' };
  Object.defineProperty(payload, '__proto__', { value: {}, enumerable: true });
  assert.throws(() => validateTeamPairBegin(payload), /Forbidden team key/);
});

test('team pair complete validates challenge id and caps clean device label', () => {
  const out = validateTeamPairComplete({ challengeId: UUID_A, deviceLabel: '  Alec Mac  ' });
  assert.deepEqual(out, { challengeId: UUID_A, deviceLabel: 'Alec Mac' });
  assert.throws(() => validateTeamPairComplete({ challengeId: 'bad', deviceLabel: 'Mac' }), /valid UUID/);
  assert.throws(() => validateTeamPairComplete({ challengeId: UUID_A, deviceLabel: '' }), /required/);
});

test('team sas, revoke, sync, and coord validators return narrow DTOs', () => {
  assert.deepEqual(validateTeamSasConfirm({ challengeId: UUID_A, match: 1 }), { challengeId: UUID_A, match: true });
  assert.deepEqual(validateTeamMemberRevoke({ deviceId: UUID_A }), { deviceId: UUID_A });
  assert.deepEqual(validateTeamSyncOpts({ full: 1, ignored: 'x' }), { full: true });
  assert.deepEqual(validateTeamSyncOpts(null), null);
  assert.deepEqual(validateTeamCoordOpts({ accountId: UUID_A, ignored: true }), { accountId: UUID_A });
  assert.deepEqual(validateTeamCoordOpts(null), null);
});

test('team settings patch accepts only non-secret Team settings metadata', () => {
  assert.deepEqual(validateSettingsPatch({
    teamSyncEnabled: true,
    teamAutoSyncEnabled: false,
    teamLastSyncAt: 1790000000000,
  }), {
    teamSyncEnabled: true,
    teamAutoSyncEnabled: false,
    teamLastSyncAt: 1790000000000,
  });
  assert.throws(() => validateSettingsPatch({ teamDeviceId: UUID_A }), /Unknown settings key/);
  assert.throws(() => validateSettingsPatch({ teamDeviceLabel: 'Alec Mac' }), /Unknown settings key/);
});
