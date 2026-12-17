'use strict';

// fix16 FU-APPLY (critic M1 / L1): merge-move-r2-5 end to end. The writer runs
// the REAL artist tools (merge, move into a free or an occupied slot, Undo); the
// reader applies the real editions in both orders. A move into an occupied slot
// rewrites platform_key (and posts.canonical_key), so the claim must not need
// those columns to match. Every scenario ends with reader == writer and no
// broken reference. No network, no Electron, temp DBs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const h = require('./_fix16-merge-harness.cjs');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');

const CLAIM = { applyRoster: false, applySettings: false, claimMovedRows: true };
const TABLES = ['account_platforms', 'posts', 'daily_snapshots', 'post_metric_points'];
let n = 0;

function edition(file, acct, now, minSeq) {
  n += 1;
  return build.buildEdition({ sourceDbPath: file, partition: `artist:${acct}`, outDir: path.join(h.TEST_BASE, `fu-out-${n}`), force: true, now, ...(minSeq ? { minSeq } : {}) });
}
const { serviceEditionsEnabled } = require('../electron/v2/sync/edition-build');

function view(db) {
  const out = {};
  for (const t of TABLES) {
    const where = t === 'post_metric_points' ? '1' : 'account_id IN (?, ?)';
    const args = t === 'post_metric_points' ? [] : [h.A, h.B];
    out[t] = db.prepare(`SELECT * FROM ${t} WHERE ${where} ORDER BY id`).all(...args)
      .map((r) => {
        const x = { ...r }; delete x.updated_at;
        // Format 2 (SA_SERVICE_EDITIONS=1): daily_snapshots is service-split and
        // its id does not travel (PLAN-TEAM-SYNC §1.5; nothing references it), so
        // the reader assigns its own. Every other column is still compared.
        if (t === 'daily_snapshots' && serviceEditionsEnabled()) delete x.id;
        return JSON.stringify(x);
      });
  }
  return out;
}

async function scenario(kind, order, undo) {
  h.fresh(kind === 'occupied' ? { [h.A]: { instagram: 'd' }, [h.B]: { instagram: 'real' } } : { [h.A]: { instagram: 'd' }, [h.B]: { youtube: 'y' } });
  const file = h.db.prepare('PRAGMA database_list').all()[0].file;
  h.snap(h.A, 'instagram', '2026-09-10', 5);
  const p = h.post(h.A, 'instagram', 'ext1');
  h.db.prepare("INSERT INTO post_metric_points (post_id, account_id, captured_at, views, payload_json) VALUES (?,?,?,?, '{}')").run(p, h.A, '2026-09-10T00:00:00Z', 3);
  h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const a1 = edition(file, h.A, '2026-09-30T01:00:00.000Z');
  const b1 = edition(file, h.B, '2026-09-30T01:00:00.000Z');
  const rf = path.join(h.TEST_BASE, `fu-reader-${n}.db`);
  closeDatabase();
  bootstrap(rf);
  closeDatabase();
  const r = new DatabaseSync(rf);
  r.exec('PRAGMA foreign_keys = ON');
  try {
    assert.equal((await applyEdition(r, a1.filePath, CLAIM)).status, 'applied');
    assert.equal((await applyEdition(r, b1.filePath, CLAIM)).status, 'applied');
    const appDb = bootstrap(file); // the artist tools run on the app database
    const res = kind === 'merge' ? await h.merge(h.A, h.B) : await h.move(h.A, h.B, 'instagram');
    assert.equal(res.ok, true, JSON.stringify(res));
    let s = 2;
    const applyInOrder = async (a, b) => {
      for (const e of order === 'BA' ? [b, a] : [a, b]) {
        const x = await applyEdition(r, e.filePath, CLAIM);
        assert.equal(x.ok, true, `${e.manifest.partition}: ${x.code} ${x.message}`);
      }
    };
    if (undo) {
      appDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      await applyInOrder(edition(file, h.A, '2026-09-30T02:00:00.000Z', s), edition(file, h.B, '2026-09-30T02:00:00.000Z', s));
      const u = await h.tools.undoArtistTool({ undoToken: res.undoToken });
      assert.equal(u.ok, true, JSON.stringify(u));
      s = 3;
    }
    appDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const at = `2026-09-30T0${s + 1}:00:00.000Z`;
    await applyInOrder(edition(file, h.A, at, s), edition(file, h.B, at, s));
    assert.deepEqual(view(r), view(appDb), 'the reader holds what the writer holds');
    assert.deepEqual(r.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    r.close();
  }
}

for (const [kind, order, undo] of [
  ['merge', 'BA', false], ['merge', 'AB', false], ['move', 'BA', false],
  ['occupied', 'BA', false], ['occupied', 'AB', false],
  ['occupied', 'AB', true], ['occupied', 'BA', true], ['merge', 'BA', true], ['move', 'AB', true],
]) {
  test(`merge-move-r2-5 e2e: ${kind}${undo ? ' + Undo' : ''}, reader gets ${order === 'BA' ? 'B before A' : 'A before B'}`, async () => {
    await scenario(kind, order, undo);
  });
}

// apply2 critic c2-M1: the org edition's signed merges list comes from the
// writer's real merge journal (artist-merge.js), and an Undo takes it back out.
// A reader folds rows onto a twin only for an artist listed there.
test('apply2 c2-M1 e2e: a real merge lists the merged artist in the org edition; Undo removes it', async () => {
  h.fresh({ [h.A]: { instagram: 'd' }, [h.B]: { youtube: 'y' } });
  const file = h.db.prepare('PRAGMA database_list').all()[0].file;
  h.post(h.A, 'instagram', 'ext1');
  const org = (now, minSeq) => {
    n += 1;
    h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return build.buildEdition({ sourceDbPath: file, partition: 'org', outDir: path.join(h.TEST_BASE, `fu-out-${n}`), force: true, now, ...(minSeq ? { minSeq } : {}) }).manifest;
  };
  assert.equal(Object.hasOwn(org('2026-09-30T01:00:00.000Z').sidecars, 'merges'), false);
  const res = await h.merge(h.A, h.B);
  assert.equal(res.ok, true, JSON.stringify(res));
  const merged = org('2026-09-30T02:00:00.000Z', 2);
  assert.deepEqual(merged.artists, [`artist:${h.B}`]);
  assert.deepEqual(merged.sidecars.merges, { [h.A]: h.B });
  assert.equal(build.partitionContentHash({ sourceDbPath: file, partition: 'org' }).content_hash, merged.content_hash);
  const u = await h.tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  const undone = org('2026-09-30T03:00:00.000Z', 3);
  assert.equal(Object.hasOwn(undone.sidecars, 'merges'), false, 'an undone merge is no merge');
  assert.deepEqual(undone.artists.sort(), [`artist:${h.A}`, `artist:${h.B}`].sort());
});
