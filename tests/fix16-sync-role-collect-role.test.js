'use strict';

// fix16 sync-role: the renderer's collect role.
//   roles-welcome-r1-4  the Welcome's sign-in / invite / org / exit actions re-read the role.
//   roles-welcome-r1-5  the role comes from the membership in THIS Mac's org; an
//                       answered empty list is not 'writer'; a remembered answer
//                       for another account or org is ignored; sign-out forgets it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const ORG = 'org-team';
const TEST_ORG = 'org-test';

function withStorage(fn) {
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  try { return fn(store); } finally { globalThis.localStorage = prev; }
}

test('roles-welcome-r1-4: every Welcome identity action re-reads the role and is registered', async () => {
  const { refreshesRole } = await import(url('state/collect-role.js'));
  const welcome = fs.readFileSync(path.resolve(ROOT, 'renderer/social/screens/welcome/index.js'), 'utf8');
  for (const a of ['welcome-signin-submit', 'welcome-invite-redeem', 'welcome-use-org', 'welcome-finish', 'welcome-skip']) {
    assert.equal(refreshesRole(a), true, a);
    assert.ok(welcome.includes(`'${a}': async`) || welcome.includes(`'${a}': (`), `${a} is a live Welcome action`);
  }
});

test('roles-welcome-r1-5: only the membership in this Mac\'s org decides', async () => {
  const { deriveCollectRole } = await import(url('state/collect-role.js'));
  const ms = [{ orgId: ORG, role: 'viewer' }, { orgId: TEST_ORG, role: 'owner' }];
  assert.equal(deriveCollectRole({ signedIn: true, memberships: ms, orgId: ORG }).role, 'reader');
  assert.equal(deriveCollectRole({ signedIn: true, memberships: ms, orgId: TEST_ORG }).role, 'writer');
  // Removed from the team's org (only the test org left): not a writer there.
  assert.equal(deriveCollectRole({ signedIn: true, memberships: [{ orgId: TEST_ORG, role: 'owner' }], orgId: ORG }).role, 'reader');
});

test('roles-welcome-r1-5: an answered empty membership list is the local role or reader, never the default writer', async () => {
  const { deriveCollectRole } = await import(url('state/collect-role.js'));
  assert.deepEqual(deriveCollectRole({ signedIn: true, memberships: [] }), { role: 'reader', source: 'cloud', confirmed: true });
  assert.equal(deriveCollectRole({ signedIn: true, memberships: [], lastConfirmed: 'writer' }).role, 'reader');
  // FU-BOOT rev2 (critic N2): the local admin role only says org_members is
  // empty (every new reader Mac), so an answered empty list stays a reader.
  assert.equal(deriveCollectRole({ signedIn: true, memberships: [], workspaceRole: 'admin' }).role, 'reader');
  assert.equal(deriveCollectRole({ signedIn: true, memberships: [], workspaceRole: 'member' }).role, 'reader');
});

test('roles-welcome-r1-5: a remembered role for another account or org is ignored; sign-out forgets it', async () => {
  const { deriveCollectRole, saveConfirmedRole, loadLastConfirmedRole } = await import(url('state/collect-role.js'));
  withStorage(() => {
    // Alec (writer) confirmed on this Mac.
    saveConfirmedRole({ role: 'writer', confirmed: true }, { account: 'alec', orgId: ORG });
    assert.deepEqual(loadLastConfirmedRole(), { role: 'writer', account: 'alec', orgId: ORG });
    // The boss signs in; the memberships read fails: Alec's answer is not his.
    const boss = deriveCollectRole({ signedIn: true, memberships: null, lastConfirmed: loadLastConfirmedRole(), account: 'boss', orgId: ORG });
    assert.notEqual(boss.source, 'last-confirmed');
    assert.equal(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: 'member', lastConfirmed: loadLastConfirmedRole(), account: 'boss' }).role, 'reader');
    // The same account still gets its offline answer.
    assert.equal(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: 'member', lastConfirmed: loadLastConfirmedRole(), account: 'alec', orgId: ORG }).role, 'writer');
    // Signed out: the remembered answer is not used, and saving the result forgets it.
    const out = deriveCollectRole({ signedIn: false, memberships: null, lastConfirmed: loadLastConfirmedRole() });
    assert.equal(out.source, 'default');
    saveConfirmedRole(out);
    assert.equal(loadLastConfirmedRole(), null);
    // The pre-fix bare-string format still loads.
    globalThis.localStorage.setItem('sa_collect_role', 'reader');
    assert.equal(loadLastConfirmedRole(), 'reader');
  });
});
