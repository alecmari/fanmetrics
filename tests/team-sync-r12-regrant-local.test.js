'use strict';

// Review 12 (team sync, MEDIUM + LOW):
//   F1  A reader restricted from an artist (r11 hides it) and later granted it
//       again must get back every piece of her OWN local work on that artist:
//       a journal note on one of its posts stays on that post, a thumbnail she
//       made stays on its post, and a pitch she dismissed stays dismissed. An
//       artist-role reader has no 'org' reader_state row; before the fix the
//       parked re-link records were discarded (no host), so the note fell back
//       to the artist, the thumbnail stayed on post -1 (a foreign_key_check
//       violation) and the dismissal reset for good.
//   F2  A parked dismissal settles when its row arrives in a SERVICE edition
//       (pitches), not only on the artist's next base edition.
//   Every purge and re-grant leaves PRAGMA foreign_key_check clean.

const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./helpers/team-sync-owner-world');
const { signEdition } = require('../electron/v2/sync/edition-signature');

const { assert, ONE, TWO, KIT } = H;
const LILLY = '66666666-6666-4666-8666-666666666666';
const NOW = '2026-10-19T12:00:00.000Z';

function local(db) {
  const kpost = db.prepare("SELECT id FROM posts WHERE external_post_id = 'kel1'").get();
  return {
    kitPostId: kpost ? kpost.id : null,
    notes: db.prepare('SELECT id, account_id, scope_type, scope_ref FROM journal_notes ORDER BY id').all().map((r) => ({ ...r })),
    thumbs: db.prepare('SELECT post_id, sha256 FROM post_visual_assets ORDER BY sha256').all().map((r) => ({ ...r })),
    pse: db.prepare('SELECT account_id, seen, acknowledged_at FROM pitch_status_events ORDER BY account_id').all().map((r) => ({ ...r })),
    fk: db.prepare('PRAGMA foreign_key_check').all().map((r) => ({ ...r })),
  };
}

// While an artist is hidden, the only foreign-key orphans allowed are this
// Mac's own kept rows of THAT artist (reader-local rows stay, by design, until
// it comes back): on its account id, or parked on a negative post id. Nothing
// else, and nothing at all once it is back.
function onlyKeptOrphans(db, fk, accountId) {
  const bad = fk.filter((v) => {
    const row = db.prepare(`SELECT * FROM ${v.table} WHERE rowid = ?`).get(v.rowid) || {};
    if (v.parent === 'accounts') return row.account_id !== accountId;
    if (v.parent === 'posts') return !(Number(row.post_id) < 0);
    return true;
  });
  assert.deepEqual(bad, [], `foreign_key_check after the purge: only the hidden artist's kept rows: ${JSON.stringify(fk)}`);
}

// Linked to "Delia's post", whatever local id it holds on this Mac.
const linked = (s) => ({
  notes: s.notes.map((n) => ({ ...n, scope_ref: s.kitPostId != null && n.scope_ref === String(s.kitPostId) ? 'KITPOST' : n.scope_ref })),
  thumbs: s.thumbs.map((t) => ({ ...t, post_id: s.kitPostId != null && t.post_id === s.kitPostId ? 'KITPOST' : t.post_id })),
  pse: s.pse,
});

async function publishOrg(w, owner) {
  const r = H.build.buildEdition({ sourceDbPath: owner.file, partition: 'org', outDir: path.join(H.BASE, `org-out-${Date.now()}`), format: 2, now: NOW, force: true, minSeq: 1 });
  const bytes = fs.readFileSync(r.filePath);
  const objectPath = `${w.org}/org/${r.seq}.sae`;
  await owner.relay.storage.upload('editions', objectPath, bytes, { upsert: false });
  await owner.relay.rpc('edition_commit', { p_org_id: w.org, p_install_id: '27f58af6-a944-4e15-9894-2ab29c68ee43', p_partition_key: 'org', p_seq: r.seq, p_object_path: objectPath,
    p_sha256: r.sha256, p_size_bytes: r.sizeBytes, p_signature: signEdition(bytes, w.keys.owner.signPrivPkcs8),
    p_manifest_meta: { format: r.manifest.format, writer_head: r.manifest.writer_head, built_at: r.manifest.built_at, as_of: r.manifest.as_of || {} } });
  H.build.recordBuiltEdition(owner.db, r);
}

async function grant(w, role, artists) {
  for (const a of artists) await w.server.sql(`INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ('${w.org}', '${LILLY}', '${w.aid[a]}', 'grant')`);
  void role;
}

/**
 * role 'manager' (org edition applied) or 'artist' (no org row).
 * only: the artists an artist-role reader is granted (default all three).
 */
async function run(role, { only = [ONE, TWO, KIT], withOrg = role === 'manager' } = {}) {
  H.bundleRun._resetLive();
  const w = await H.world();
  try {
    if (role === 'artist') {
      await w.server.sql(`UPDATE public.org_members SET role = 'artist' WHERE user_id = '${LILLY}'`);
      await grant(w, role, only);
    }
    const owner = H.ownerMac(w, { lockWiring: true });
    owner.db.prepare("INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at) VALUES (?, 'instagram', 'instagram', 'kel1', ?, ?)").run(KIT, 'instagram\u0000kel1', NOW);
    if (withOrg) await publishOrg(w, owner);
    for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
    await H.capture(w, owner, KIT, 'pitches', (db) => db.prepare("INSERT INTO pitch_status_events (id, account_id, platform_key, track_title, playlist_name, curator_name, old_status, new_status, occurred_at, seen, payload_json) VALUES ('pse1', ?, 'groover', 'T', 'L', 'C', 'pending', 'accepted', ?, 0, '{}')").run(KIT, NOW));
    const lilly = H.teammate(w, 'lilly');
    const cycle = async (n) => { for (let i = 0; i < n; i += 1) { await owner.svc.checkNow(); await lilly.base.checkNow(); await lilly.svc.checkNow(); } };
    await cycle(3);
    const kp = lilly.db.prepare("SELECT id FROM posts WHERE external_post_id = 'kel1'").get();
    assert.ok(kp, 'lilly received Delia\'s post');
    // Lilly's own local work on Delia.
    lilly.db.prepare("INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, created_at, updated_at) VALUES ('n-art', ?, 'artist', NULL, 'my artist note', ?, ?)").run(KIT, NOW, NOW);
    lilly.db.prepare("INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, created_at, updated_at) VALUES ('n-post', ?, 'post', ?, 'my post note', ?, ?)").run(KIT, String(kp.id), NOW, NOW);
    lilly.db.prepare("INSERT INTO post_visual_assets (post_id, asset_type, mime_type, width, height, byte_size, sha256, bytes, source, generated_at, created_at, updated_at) VALUES (?, 'thumb', 'image/png', 1, 1, 4, 'kelthumb', ?, 'test', ?, ?, ?)").run(kp.id, new Uint8Array([9, 9, 9, 9]), NOW, NOW, NOW);
    lilly.db.prepare('UPDATE pitch_status_events SET seen = 1, acknowledged_at = ? WHERE account_id = ?').run(NOW, KIT);
    const before = local(lilly.db);
    assert.deepEqual(before.fk, [], 'clean before');

    if (role === 'artist') await w.server.sql(`DELETE FROM public.artist_access WHERE subject_user_id = '${LILLY}' AND artist_id = '${w.aid[KIT]}' AND mode = 'grant'`);
    else await w.server.restrict(LILLY, w.aid[KIT]);
    for (let i = 0; i < 2; i += 1) { await lilly.base.checkNow(); await lilly.svc.checkNow(); }
    const hidden = local(lilly.db);
    assert.equal(lilly.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id = ?').get(KIT).n, 0, 'Delia left Lilly\'s Mac');
    onlyKeptOrphans(lilly.db, hidden.fk, KIT);
    assert.deepEqual(hidden.notes.map((n) => n.id), ['n-art', 'n-post'], 'her notes stay while hidden');
    assert.equal(hidden.thumbs.length, 1, 'her thumbnail stays while hidden');

    await w.server.sql(`DELETE FROM public.artist_access WHERE subject_user_id = '${LILLY}' AND mode = 'restrict'`);
    if (role === 'artist') await grant(w, role, [KIT]);
    await cycle(3);
    const after = local(lilly.db);
    assert.deepEqual(after.fk, [], `foreign_key_check clean after the re-grant: ${JSON.stringify(after.fk)}`);
    assert.deepEqual(linked(after), linked(before), 'every piece of her own work is back on Delia\'s post');
    // Nothing waits any more.
    const waiting = lilly.db.prepare('SELECT partition, as_of_json FROM edition_reader_state').all().filter((r) => /"__parked"/.test(r.as_of_json));
    assert.deepEqual(waiting.map((r) => r.partition), [], 'no parked record left behind');
    return { w, owner, lilly };
  } finally { await w.server.close(); }
}

test('r12 F1/F2: a manager restricted then re-granted keeps her own work on the artist', async () => {
  await run('manager');
});

test('r12 F1/F2: an artist-role reader (no org row) revoked then re-granted keeps her own work', async () => {
  await run('artist');
});

test('r12 F1: an artist-role reader whose ONLY received artist is revoked parks durably (no host row)', async () => {
  // Lilly sees Delia only; Elias is granted in the same check Delia is revoked,
  // so when Delia leaves no other partition is on this Mac yet to hold the
  // parked records. They must still be kept, not discarded.
  H.bundleRun._resetLive();
  const w = await H.world();
  try {
    await w.server.sql(`UPDATE public.org_members SET role = 'artist' WHERE user_id = '${LILLY}'`);
    await grant(w, 'artist', [KIT]);
    const owner = H.ownerMac(w, { lockWiring: true });
    owner.db.prepare("INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at) VALUES (?, 'instagram', 'instagram', 'kel1', ?, ?)").run(KIT, 'instagram\u0000kel1', NOW);
    for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
    const lilly = H.teammate(w, 'lilly');
    for (let i = 0; i < 2; i += 1) { await lilly.base.checkNow(); await lilly.svc.checkNow(); }
    const kp = lilly.db.prepare("SELECT id FROM posts WHERE external_post_id = 'kel1'").get();
    assert.ok(kp, 'lilly received Delia\'s post');
    assert.equal(lilly.db.prepare("SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition NOT LIKE 'artist:" + KIT + "%'").get().n, 0, 'Delia is the only partition here');
    lilly.db.prepare("INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, created_at, updated_at) VALUES ('n-post', ?, 'post', ?, 'my post note', ?, ?)").run(KIT, String(kp.id), NOW, NOW);
    lilly.db.prepare("INSERT INTO post_visual_assets (post_id, asset_type, mime_type, width, height, byte_size, sha256, bytes, source, generated_at, created_at, updated_at) VALUES (?, 'thumb', 'image/png', 1, 1, 4, 'kelthumb', ?, 'test', ?, ?, ?)").run(kp.id, new Uint8Array([9, 9, 9, 9]), NOW, NOW, NOW);
    // The server now lists only Elias for her (Delia revoked, Elias granted, Elias
    // not received yet): the hide runs before Elias's head is applied.
    const gone = lilly.base.hideArtists([{ partition_key: `artist:${w.aid[ONE]}`, artist_id: w.aid[ONE], seq: 1 }]);
    assert.equal(gone.length, 1, `Delia was hidden: ${JSON.stringify(gone)}`);
    const hidden = local(lilly.db);
    assert.equal(hidden.kitPostId, null, 'Delia left');
    onlyKeptOrphans(lilly.db, hidden.fk, KIT);
    const parked = lilly.db.prepare('SELECT partition, as_of_json FROM edition_reader_state').all().filter((r) => /"__parked"/.test(r.as_of_json));
    assert.equal(parked.length, 1, 'the records are kept in the database');
    assert.equal(JSON.parse(parked[0].as_of_json).__parked.length, 2, 'both re-link records kept');
    // Delia comes back: her note and thumbnail follow the post again.
    await w.server.sql(`DELETE FROM public.artist_access WHERE subject_user_id = '${LILLY}'`);
    await grant(w, 'artist', [KIT, ONE]);
    for (let i = 0; i < 3; i += 1) { await lilly.base.checkNow(); await lilly.svc.checkNow(); }
    const after = local(lilly.db);
    assert.ok(after.kitPostId, 'Delia is back');
    assert.deepEqual(after.fk, [], `foreign_key_check clean after the re-grant: ${JSON.stringify(after.fk)}`);
    assert.deepEqual(after.notes.map((n) => [n.id, n.scope_type, n.scope_ref]), [['n-post', 'post', String(after.kitPostId)]]);
    assert.deepEqual(after.thumbs, [{ post_id: after.kitPostId, sha256: 'kelthumb' }]);
    const left = lilly.db.prepare('SELECT partition, as_of_json FROM edition_reader_state').all().filter((r) => /"__parked"/.test(r.as_of_json));
    assert.deepEqual(left, [], 'nothing waits any more');
  } finally { await w.server.close(); }
});

// Residual pinned: the restriction arrives while a capture of that artist is in
// flight (lease held, catch-up done, rows written, not yet shared). The hide
// purges the artist; the publish is refused; the capture's undo must NOT write
// the snapshot's rows back for an artist that has left this Mac, and the user
// is told plainly that nothing was saved.
test('r12 residual: a restriction during an in-flight capture is refused honestly and its undo writes nothing back', async () => {
  H.bundleRun._resetLive();
  const slr = require('../electron/team/service-lease-run');
  const w = await H.world();
  try {
    const owner = H.ownerMac(w, { lockWiring: true });
    for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
    await H.capture(w, owner, KIT, 'pitches', (db) => H.addPitch(db, KIT, 'Curator K', 'Kel Song'));
    const lilly = H.teammate(w, 'lilly');
    for (let i = 0; i < 3; i += 1) { await owner.svc.checkNow(); await lilly.base.checkNow(); await lilly.svc.checkNow(); }
    const kitPitches = () => lilly.db.prepare('SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id = ?').get(KIT).n;
    const kitAccounts = () => lilly.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id = ?').get(KIT).n;
    assert.equal(kitAccounts(), 1, 'Delia received');
    const pitchesBefore = kitPitches();
    assert.ok(pitchesBefore > 0, 'Delia has pitches here');

    for (const order of ['write-then-restrict', 'restrict-then-write']) {
      if (order === 'restrict-then-write') {
        // Delia back first (the restriction lifted), so the second capture starts from a received copy.
        await w.server.sql(`DELETE FROM public.artist_access WHERE subject_user_id = '${LILLY}' AND mode = 'restrict'`);
        for (let i = 0; i < 3; i += 1) { await owner.svc.checkNow(); await lilly.base.checkNow(); await lilly.svc.checkNow(); }
        assert.equal(kitAccounts(), 1, `${order}: Delia back`);
      }
      const part = H.reg.servicePartition(KIT, 'pitches');
      const a = await lilly.mgr.acquire({ service: 'pitches', accountId: KIT, artistId: w.aid[KIT] });
      assert.equal(a.ok, true, `${order}: lease`);
      try {
        const cu = await lilly.svc.catchUp({ service: 'pitches', accountId: KIT, artistId: w.aid[KIT], lease: lilly.mgr.current() });
        assert.equal(cu.ok, true, JSON.stringify(cu));
        const snapshot = slr.snapshotForLease({ service: 'pitches', accountId: KIT }, { getDb: () => lilly.db });
        const restrictAndHide = async () => {
          await w.server.restrict(LILLY, w.aid[KIT]);
          await lilly.base.checkNow();
          assert.equal(kitAccounts(), 0, `${order}: Delia left this Mac mid-capture`);
        };
        let wrote = true;
        if (order === 'write-then-restrict') {
          H.addPitch(lilly.db, KIT, 'Lilly import', 'T');
          await restrictAndHide();
        } else {
          await restrictAndHide();
          try { H.addPitch(lilly.db, KIT, 'Lilly import', 'T'); } catch (_) { wrote = false; }
        }
        const tc = { teamConfig: () => ({ servicePublisher: {
          publishNow: () => lilly.publisher.publishServiceCapture({ service: 'pitches', accountId: KIT, lease: lilly.mgr })
            .then((r) => (r && r.ok === false ? { ...r, error: r.message || r.code } : r)).catch((e) => ({ ok: false, code: e.code, error: e.message })),
          landed: () => lilly.publisher.checkLanded({ service: 'pitches', accountId: KIT }),
        } }) };
        const out = await slr.publishOrRollBack({ partition: part, ctx: {}, accountId: KIT, snapshot, lease: lilly.mgr }, { teamCapture: tc, publishRetryMs: 0, sleep: async () => {} });
        assert.equal(out.shared, false, `${order}: refused: ${JSON.stringify(out)}`);
        assert.equal(out.rolledBack, true, `${order}: undone: ${JSON.stringify(out)}`);
        assert.match(out.error, /nothing was saved/i, `${order}: plain words: ${out.error}`);
        assert.doesNotMatch(out.error, /Couldn.t reach the team server/, `${order}: never "Couldn't reach": ${out.error}`);
        assert.match(out.error, /no longer|access|can.t see|cannot see/i, `${order}: says the artist is no longer available: ${out.error}`);
        void wrote;
      } finally {
        await lilly.mgr.release('released');
      }
      assert.equal(kitAccounts(), 0, `${order}: Delia stays off this Mac`);
      assert.equal(kitPitches(), 0, `${order}: the undo wrote no Delia rows back`);
      assert.equal(lilly.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(KIT).n, 0, `${order}: no Delia releases back`);
      assert.deepEqual(lilly.db.prepare('PRAGMA foreign_key_check').all(), [], `${order}: references intact`);
    }
  } finally { await w.server.close(); }
});

test('r13: an undo after the artist left keeps the rows the hide kept on purpose', async () => {
  const assert = require('node:assert/strict');
  const rb = require('../electron/team/partition-rollback');
  const { platformDataScope } = require('../electron/v2/write-models/accounts');
  const { ONE, TWO, KIT } = H;
  const LILLY = '66666666-6666-4666-8666-666666666666';
  H.bundleRun._resetLive();
  const w = await H.world();
  try {
    const owner = H.ownerMac(w, { lockWiring: true });
    for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
    const lilly = H.teammate(w, 'lilly');
    for (let i = 0; i < 3; i += 1) { await owner.svc.checkNow(); await lilly.base.checkNow(); await lilly.svc.checkNow(); }
    const db = lilly.db;
    db.prepare("INSERT INTO comments (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id, text, captured_at, likes) VALUES (?, 'instagram', 'instagram', NULL, 'c-mine', 'p1', 'my evidence', '2026-10-19T00:00:00Z', 0)").run(KIT);
    const cnt = () => db.prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?').get(KIT).n;
    const snap = rb.snapshotServicePartition(db, { accountId: KIT, service: 'spotify', extraScopes: platformDataScope({ accountId: KIT, platformKey: 'instagram' }) });
    await w.server.restrict(LILLY, w.aid[KIT]);
    await lilly.base.checkNow();
    assert.equal(cnt(), 1, 'the hide keeps her local comment');
    const c = rb.restoreServicePartition(db, snap);
    assert.equal(c.artistLeft, true);
    assert.equal(c.removed, 0);
    assert.equal(cnt(), 1, 'the undo must not delete a row that existed before the write');
  } finally { await w.server.close(); }
});
