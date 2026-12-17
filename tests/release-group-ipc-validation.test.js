'use strict';

// validateReleaseGroupPayload — the v2:releaseGroup:create boundary validator.
// Good payloads sanitize (type lowercased, member ids deduped, date checked);
// malformed ones throw so a bad renderer call fails fast.

const test = require('node:test');
const assert = require('node:assert/strict');

const { validateReleaseGroupPayload } = require('../electron/shared/validate');

test('sanitizes a good payload: trims title, lowercases type, dedupes members', () => {
  const out = validateReleaseGroupPayload({
    title: '  Album X  ',
    releaseType: 'EP',
    releaseDate: '2026-03-01',
    memberReleaseIds: ['r1', 'r2', 'r1'],
  });
  assert.deepEqual(out, {
    title: 'Album X',
    releaseType: 'ep',
    releaseDate: '2026-03-01',
    memberReleaseIds: ['r1', 'r2'],
  });
});

test('releaseDate is optional: absent/null/empty → null', () => {
  for (const d of [undefined, null, '']) {
    const out = validateReleaseGroupPayload({
      title: 'T', releaseType: 'album', releaseDate: d, memberReleaseIds: ['a', 'b'],
    });
    assert.equal(out.releaseDate, null);
  }
});

test('throws: non-object payloads', () => {
  for (const bad of [null, undefined, 'x', 42, ['a']]) {
    assert.throws(() => validateReleaseGroupPayload(bad), /Invalid release group payload/);
  }
});

test('throws: missing/blank/oversized/control-char title', () => {
  assert.throws(() => validateReleaseGroupPayload({ releaseType: 'album', memberReleaseIds: ['a', 'b'] }), /title is required/i);
  assert.throws(() => validateReleaseGroupPayload({ title: '   ', releaseType: 'album', memberReleaseIds: ['a', 'b'] }), /title is required/i);
  assert.throws(() => validateReleaseGroupPayload({ title: 'x'.repeat(201), releaseType: 'album', memberReleaseIds: ['a', 'b'] }), /exceeds/);
  assert.throws(() => validateReleaseGroupPayload({ title: 'a\u0000b', releaseType: 'album', memberReleaseIds: ['a', 'b'] }), /control characters/);
});

test('throws: bad releaseType (only album|ep, case-insensitive)', () => {
  for (const t of [undefined, '', 'single', 'compilation', 42]) {
    assert.throws(
      () => validateReleaseGroupPayload({ title: 'T', releaseType: t, memberReleaseIds: ['a', 'b'] }),
      /releaseType must be 'album' or 'ep'/,
    );
  }
  // Case variants are accepted and normalized.
  assert.equal(validateReleaseGroupPayload({ title: 'T', releaseType: 'Album', memberReleaseIds: ['a', 'b'] }).releaseType, 'album');
});

test('throws: malformed releaseDate', () => {
  for (const d of ['03-01-2026', '2026/03/01', '2026-13-01', 'soon', 20260301]) {
    assert.throws(
      () => validateReleaseGroupPayload({ title: 'T', releaseType: 'ep', releaseDate: d, memberReleaseIds: ['a', 'b'] }),
      /releaseDate must be YYYY-MM-DD/,
    );
  }
});

test('throws: memberReleaseIds shape — non-array, too few (incl. after dedupe), bad ids, oversized list', () => {
  const base = { title: 'T', releaseType: 'album' };
  assert.throws(() => validateReleaseGroupPayload({ ...base }), /must be an array/);
  assert.throws(() => validateReleaseGroupPayload({ ...base, memberReleaseIds: 'r1' }), /must be an array/);
  assert.throws(() => validateReleaseGroupPayload({ ...base, memberReleaseIds: [] }), /at least 2/);
  assert.throws(() => validateReleaseGroupPayload({ ...base, memberReleaseIds: ['only'] }), /at least 2/);
  assert.throws(() => validateReleaseGroupPayload({ ...base, memberReleaseIds: ['dup', 'dup'] }), /at least 2/, 'dupes collapse before the floor check');
  assert.throws(() => validateReleaseGroupPayload({ ...base, memberReleaseIds: ['ok', 42] }), /Invalid release id/);
  assert.throws(() => validateReleaseGroupPayload({ ...base, memberReleaseIds: ['ok', 'a/b'] }), /Invalid release id/, 'path separators rejected');
  assert.throws(() => validateReleaseGroupPayload({ ...base, memberReleaseIds: ['ok', 'a\u0000b'] }), /Invalid release id/, 'control chars rejected');
  const huge = Array.from({ length: 501 }, (_, i) => `id-${i}`);
  assert.throws(() => validateReleaseGroupPayload({ ...base, memberReleaseIds: huge }), /Too many member releases/);
});
