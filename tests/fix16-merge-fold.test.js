'use strict';

// 1.6 fix wave, revision 2: the critic's round-2 repros on fix16/merge.
//   N1  folding a twin post / release left journal notes and release windows
//       naming the dropped copy by text (scope_ref / release_ref)
//   N2  the same comment captured on both twin posts was refused as "different
//       readings for the same day" naming a slot key
// plus: twin posts whose payload differs (a re-capture refreshed it) fold,
// a property test over random twin sets (no dangling reference, Undo exact),
// and the keepTarget integration gate (message and button share one label).

const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./_fix16-merge-harness.cjs');

const { A, B, tools } = h;
const NOW = '2026-09-01T00:00:00.000Z';

function dump() {
  const o = {};
  for (const { name } of h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'data_change_log' ORDER BY name").all()) {
    const rows = h.db.prepare(`SELECT * FROM "${name}"`).all().map((r) => {
      if (name === 'accounts' || name === 'account_platforms') { delete r.revision; delete r.updated_at; delete r.config_json; }
      return JSON.stringify(r);
    }).sort();
    if (rows.length) o[name] = rows;
  }
  return o;
}
const rel = (id, acct, ck, title = 'Song') => h.db.prepare('INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, acct, title, ck, NOW, NOW);
let _note = 0;
const note = (acct, type, ref) => h.db.prepare('INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
  .run(`n-${++_note}`, acct, type, ref, `note ${_note}`, NOW, NOW);
let _win = 0;
const win = (acct, ref, start = '2026-09-01', end = '2026-09-30') => h.db.prepare(`INSERT INTO release_windows (id, account_id, release_ref, release_title, start_day, end_day, source, created_at, updated_at)
  VALUES (?, ?, ?, 'Song', ?, ?, 'owner', ?, ?)`).run(`w-${++_win}`, acct, ref, start, end, NOW, NOW);
const link = (acct, postId, relId) => h.db.prepare("INSERT INTO post_release_links (account_id, post_id, release_id, match_type, linked_at) VALUES (?, ?, ?, 'exact', ?)").run(acct, postId, relId, NOW);
const point = (postId, acct, at, likes) => h.db.prepare('INSERT INTO post_metric_points (post_id, captured_at, likes, account_id) VALUES (?, ?, ?, ?)').run(postId, at, likes, acct);
const comment = (acct, key, postId, ext, at, text = 'nice', likes = 0) => h.db.prepare(`INSERT INTO comments (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id, text, captured_at, likes)
  VALUES (?, ?, 'instagram', ?, ?, 'p1', ?, ?, ?)`).run(acct, key, postId, ext, text, at, likes);

// Every foreign key and every REF_COLS text reference resolves.
function dangling() {
  const out = [];
  for (const r of h.db.prepare('PRAGMA foreign_key_check').all()) out.push(`fk ${r.table}->${r.parent}`);
  for (const n of h.rows('SELECT id, scope_type, scope_ref FROM journal_notes')) {
    if (n.scope_type === 'post' && !h.db.prepare('SELECT 1 FROM posts WHERE CAST(id AS TEXT) = ?').get(n.scope_ref)) out.push(`note ${n.id} -> post ${n.scope_ref}`);
    if (n.scope_type === 'release' && !h.db.prepare('SELECT 1 FROM releases WHERE id = ?').get(n.scope_ref)) out.push(`note ${n.id} -> release ${n.scope_ref}`);
  }
  for (const w of h.rows('SELECT id, release_ref FROM release_windows')) {
    if (!h.db.prepare('SELECT 1 FROM releases WHERE id = ?').get(w.release_ref)) out.push(`window ${w.id} -> release ${w.release_ref}`);
  }
  return out;
}

test('N1: a folded twin post / release takes its notes and release window to the kept copy; Undo is exact', async () => {
  h.fresh({ [A]: { instagram_2: 'same' }, [B]: { instagram: 'same' } });
  const pa = h.post(A, 'instagram_2', 'p1');
  const pb = h.post(B, 'instagram', 'p1');
  rel('ra', A, 'isrc1'); rel('rb', B, 'isrc1');
  note(A, 'post', String(pa)); note(A, 'release', 'ra'); note(A, 'artist', null);
  win(A, 'ra');
  const pre = dump();
  const m = await h.merge(A, B);
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.deepEqual(dangling(), []);
  assert.deepEqual(h.rows("SELECT scope_type, scope_ref FROM journal_notes WHERE scope_type <> 'artist' ORDER BY scope_type"),
    [{ scope_type: 'post', scope_ref: String(pb) }, { scope_type: 'release', scope_ref: 'rb' }]);
  assert.deepEqual(h.rows('SELECT account_id, release_ref FROM release_windows'), [{ account_id: B, release_ref: 'rb' }]);
  assert.equal(h.count('journal_notes', B), 3);
  const u = await tools.undoArtistTool({ undoToken: m.undoToken });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.deepEqual(dump(), pre);
});

test('N1: both artists with a different live window for the folded release refuse in plain words, even with "keep readings"', async () => {
  h.fresh({ [A]: { youtube: 'a' }, [B]: { tiktok: 'b' } });
  rel('ra', A, 'isrc1'); rel('rb', B, 'isrc1');
  win(A, 'ra', '2026-09-01', '2026-09-28'); win(B, 'rb', '2026-09-05', '2026-10-02');
  const pre = dump();
  for (const keepTarget of [false, true]) {
    const pv = tools.previewMergeArtists({ fromId: A, toId: B, keepTarget });
    assert.equal(pv.ok, false);
    assert.equal(pv.code, 'collision');
    assert.match(pv.error, /both artists have a release window for "Song"; clear one of them first/);
    assert.doesNotMatch(pv.error, /UNIQUE|readings for the same day/);
  }
  assert.deepEqual(dump(), pre);
});

test('N1: identical live windows for the folded release fold into one', async () => {
  h.fresh({ [A]: { youtube: 'a' }, [B]: { tiktok: 'b' } });
  rel('ra', A, 'isrc1'); rel('rb', B, 'isrc1');
  win(A, 'ra'); win(B, 'rb');
  const pre = dump();
  const m = await h.merge(A, B);
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.deepEqual(h.rows('SELECT account_id, release_ref FROM release_windows'), [{ account_id: B, release_ref: 'rb' }]);
  assert.deepEqual(dangling(), []);
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
});

test('N1: a move still carries the moved post\'s notes (REF_COLS shared with the merge fold)', async () => {
  h.fresh({ [A]: { instagram: 'a_ig', tiktok: 'a_tt' }, [B]: { youtube: 'b_yt' } });
  const p = h.post(A, 'instagram', 'x1');
  const stay = h.post(A, 'tiktok', 'x2');
  note(A, 'post', String(p)); note(A, 'post', String(stay));
  const pre = dump();
  const mv = await h.move(A, B, 'instagram');
  assert.equal(mv.ok, true, JSON.stringify(mv));
  assert.deepEqual(h.rows("SELECT account_id, scope_ref FROM journal_notes ORDER BY scope_ref"),
    [{ account_id: B, scope_ref: String(p) }, { account_id: A, scope_ref: String(stay) }]);
  assert.equal((await tools.undoArtistTool({ undoToken: mv.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
});

test('N2: the same comment captured on both twin posts at different times folds (the kept copy is the target\'s)', async () => {
  h.fresh({ [A]: { instagram_2: 'same' }, [B]: { instagram: 'same' } });
  const pa = h.post(A, 'instagram_2', 'p1');
  const pb = h.post(B, 'instagram', 'p1');
  comment(A, 'instagram_2', pa, 'c1', '2026-09-10T10:00:00Z', 'nice', 3);
  comment(B, 'instagram', pb, 'c1', '2026-09-12T10:00:00Z', 'nice', 5);
  const pre = dump();
  const m = await h.merge(A, B);
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.deepEqual(h.rows('SELECT account_id, post_id, captured_at, likes FROM comments'),
    [{ account_id: B, post_id: pb, captured_at: '2026-09-12T10:00:00Z', likes: 5 }]);
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
});

test('N2: comments that really differ get a comment line, not "readings for the same day"', () => {
  h.fresh({ [A]: { instagram_2: 'same' }, [B]: { instagram: 'same' } });
  const pa = h.post(A, 'instagram_2', 'p1');
  const pb = h.post(B, 'instagram', 'p1');
  comment(A, 'instagram_2', pa, 'c1', '2026-09-10T10:00:00Z', 'nice');
  comment(B, 'instagram', pb, 'c1', '2026-09-12T10:00:00Z', 'nice (edited)');
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.match(pv.error, /1 comment\(s\) were captured under both artists with different text, author or time/);
  assert.doesNotMatch(pv.error, /readings for the same day|instagram_2 on/);
});

test('twin posts whose payload differs (a re-capture refreshed it) fold; the target\'s payload is kept; Undo is exact', async () => {
  h.fresh({ [A]: { instagram_2: 'same' }, [B]: { instagram: 'same' } });
  const pa = h.post(A, 'instagram_2', 'p1');
  const pb = h.post(B, 'instagram', 'p1');
  h.db.prepare('UPDATE posts SET payload_json = ?, caption = ? WHERE id = ?').run('{"thumb":"x?sig=1"}', 'old caption', pa);
  h.db.prepare('UPDATE posts SET payload_json = ?, caption = ? WHERE id = ?').run('{"thumb":"x?sig=2"}', 'new caption', pb);
  const pre = dump();
  const m = await h.merge(A, B);
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.deepEqual(h.rows('SELECT id, account_id, payload_json, caption FROM posts'), [{ id: pb, account_id: B, payload_json: '{"thumb":"x?sig=2"}', caption: 'new caption' }]);
  assert.equal((await tools.undoArtistTool({ undoToken: m.undoToken })).ok, true);
  assert.deepEqual(dump(), pre);
});

test('twin posts with a different publish time still refuse in plain words', () => {
  h.fresh({ [A]: { instagram_2: 'same' }, [B]: { instagram: 'same' } });
  const pa = h.post(A, 'instagram_2', 'p1');
  h.post(B, 'instagram', 'p1');
  h.db.prepare("UPDATE posts SET published_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(pa);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.match(pv.error, /no telling which copy to keep/);
});

// Small deterministic PRNG so a failure is reproducible from the seed.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

test('property: random twin sets with links, readings, assets, notes and windows — nothing dangles after the merge, Undo is exact', async () => {
  for (let seed = 1; seed <= 24; seed++) {
    const r = rng(seed);
    const pick = () => r() < 0.5;
    h.fresh({ [A]: { instagram_2: 'same', tiktok: 'a_tt' }, [B]: { instagram: 'same', youtube: 'b_yt' } });
    const posts = [];
    const nPosts = 1 + Math.floor(r() * 3);
    for (let i = 0; i < nPosts; i++) {
      const ext = `p${i}`;
      const pa = h.post(A, 'instagram_2', ext);
      const twin = pick();
      const pb = twin ? h.post(B, 'instagram', ext) : null;
      posts.push({ pa, pb });
      if (pick()) point(pa, A, '2026-09-10T10:00:00Z', 5);
      if (pb && pick()) point(pb, B, '2026-09-10T10:00:00Z', 5); // same reading when both
      if (pick()) h.db.prepare("INSERT INTO post_visual_assets (post_id, asset_type, mime_type, byte_size, bytes, source) VALUES (?, 'thumb', 'image/jpeg', 1, x'00', 'test')").run(pa);
      if (pick()) note(A, 'post', String(pa));
      if (pb && pick()) comment(A, 'instagram_2', pa, `c${i}`, '2026-09-10T10:00:00Z');
      if (pb && pick()) comment(B, 'instagram', pb, `c${i}`, '2026-09-11T10:00:00Z');
    }
    const nRel = 1 + Math.floor(r() * 2);
    for (let i = 0; i < nRel; i++) {
      rel(`ra${i}`, A, `isrc${i}`);
      const twin = pick();
      if (twin) rel(`rb${i}`, B, `isrc${i}`);
      if (pick()) note(A, 'release', `ra${i}`);
      const aWin = pick();
      if (aWin) win(A, `ra${i}`);
      if (twin && pick() && !aWin) win(B, `rb${i}`);
      const p = posts[Math.floor(r() * posts.length)];
      if (pick()) link(A, p.pa, `ra${i}`);
      if (twin && p.pb && pick()) link(B, p.pb, `rb${i}`);
    }
    assert.deepEqual(dangling(), [], `seed ${seed}: seed data is consistent`);
    const pre = dump();
    const m = await h.merge(A, B);
    assert.equal(m.ok, true, `seed ${seed}: ${JSON.stringify(m)}`);
    assert.deepEqual(dangling(), [], `seed ${seed}: nothing dangles after the merge`);
    assert.equal(h.count('posts', A) + h.count('releases', A) + h.count('journal_notes', A) + h.count('release_windows', A), 0, `seed ${seed}`);
    const u = await tools.undoArtistTool({ undoToken: m.undoToken });
    assert.equal(u.ok, true, `seed ${seed}: ${JSON.stringify(u)}`);
    assert.deepEqual(dump(), pre, `seed ${seed}: Undo is exact`);
  }
});

test('integration gate: the "keep readings" sentence and the button come from one label', () => {
  h.fresh({ [A]: { instagram: 'a_ig' }, [B]: { instagram_2: 'a_ig' } });
  h.snap(A, 'instagram', '2026-09-10', 100);
  h.snap(B, 'instagram_2', '2026-09-10', 200);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.equal(pv.canKeepTarget, true, JSON.stringify(pv));
  assert.equal(typeof pv.keepTargetLabel, 'string');
  // The message names the button by its exact label, so the sentence cannot
  // ship pointing at a button that renders different words (or none).
  assert.ok(pv.error.includes(`"${pv.keepTargetLabel}"`), pv.error);
});

test('integration gate: the refusal sentence, the merge sheet and the flow name the same two choices', async () => {
  h.fresh({ [A]: { instagram: 'a_ig' }, [B]: { instagram_2: 'a_ig' } });
  h.snap(A, 'instagram', '2026-09-10', 100);
  h.snap(B, 'instagram_2', '2026-09-10', 200);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.canKeepTarget, true, JSON.stringify(pv));
  assert.match(pv.keepTargetLabel, /^Keep .+’s readings for those days$/);
  assert.equal(pv.leaveBothLabel, tools.LEAVE_BOTH_LABEL);
  // Both choices are quoted word for word, and the old "Choose ... or leave
  // both" prose (which named no button) is gone.
  assert.ok(pv.error.includes(`Choose "${pv.keepTargetLabel}"`), pv.error);
  assert.ok(pv.error.includes(`or "${pv.leaveBothLabel}"`), pv.error);
  // The sheet renders exactly those labels (escaped once; these are plain text).
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const { escapeHtml } = await import('../renderer/social/lib.js');
  const v = T.mergeChoiceView({ fromName: 'A', toName: 'B', overlap: T.overlapSummary(pv.conflicts), keepLabel: pv.keepTargetLabel, leaveLabel: pv.leaveBothLabel, choice: 'from' });
  assert.equal(v.targetTitle, escapeHtml(pv.keepTargetLabel));
  assert.equal(v.fromTitle, escapeHtml(pv.leaveBothLabel));
  // The renderer hands both labels through to the sheet and the flow.
  const offer = T.keepTargetOffer(pv);
  assert.deepEqual(offer, { label: pv.keepTargetLabel, leave: pv.leaveBothLabel });
});

// FU-MERGE rev 1 (critic CR1-2): colliding corrections next to differing
// readings. The keep choice sets the source's correction aside too, so the
// sentence names it as part of that choice and never also says "revert one
// of them first"; the refusal hands the sheet the corrections it sets aside.
test('integration gate: a keep offer never pairs with "revert … first"; the correction it sets aside is named', async () => {
  h.fresh({ [A]: { instagram: 'a_ig' }, [B]: { instagram_2: 'a_ig' } });
  h.snap(A, 'instagram', '2026-09-10', 100);
  h.snap(B, 'instagram_2', '2026-09-10', 200);
  const ins = h.db.prepare(`INSERT INTO corrections (id, kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, actor, reason, created_at)
    VALUES (?, 'value', ?, ?, 'followers', '2026-09-11', 1, ?, 'owner', 'x', '2026-09-12T00:00:00Z')`);
  ins.run(null, A, 'instagram', 5);
  ins.run(null, B, 'instagram_2', 9);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.equal(pv.canKeepTarget, true, JSON.stringify(pv));
  assert.doesNotMatch(pv.error, /revert one of them first/, pv.error);
  assert.match(pv.error, /Both also have a correction for instagram followers on 2026-09-11\./, pv.error);
  assert.ok(pv.error.includes(`Choose "${pv.keepTargetLabel}"`), pv.error);
  assert.match(pv.error, /set .+’s readings and that correction aside \(Undo brings them back\)/, pv.error);
  assert.deepEqual(pv.keepTargetCorrections, [{ platformKey: 'instagram', metric: 'followers', day: '2026-09-11' }]);
  // What the sentence promises is what the keep choice does.
  const pk = tools.previewMergeArtists({ fromId: A, toId: B, keepTarget: true });
  assert.equal(pk.ok, true, JSON.stringify(pk));
  assert.ok((pk.dropped.corrections || 0) >= 1, JSON.stringify(pk.dropped));
  // The renderer carries the list to the sheet, which names it under the keep option.
  const T = await import('../renderer/social/overlays/artist-tools.js');
  global.window = { api: { v2: { tools: { previewMerge: async () => pv } } } };
  try {
    const out = await T.previewMerge(A, B);
    assert.deepEqual(out.keepTargetCorrections, pv.keepTargetCorrections);
    const v = T.mergeChoiceView({ fromName: 'A', toName: 'B', overlap: T.overlapSummary(pv.conflicts), corrections: out.keepTargetCorrections, choice: 'from' });
    assert.match(v.targetSub, /its correction for instagram followers on /);
  } finally { delete global.window; }
});

test('integration gate: a colliding correction with no keep offer still says "revert one of them first"', () => {
  h.fresh({ [A]: { instagram: 'a_ig' }, [B]: { instagram_2: 'a_ig' } });
  const ins = h.db.prepare(`INSERT INTO corrections (id, kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, actor, reason, created_at)
    VALUES (?, 'value', ?, ?, 'followers', '2026-09-11', 1, ?, 'owner', 'x', '2026-09-12T00:00:00Z')`);
  ins.run(null, A, 'instagram', 5);
  ins.run(null, B, 'instagram_2', 9);
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.notEqual(pv.canKeepTarget, true);
  assert.match(pv.error, /revert one of them first/, pv.error);
});

// FU-MERGE rev 2 (critic CR2-2): the sheet's lines come from the backend's
// own folding counts, fed here by the REAL keepTarget preview. The shared
// account row (an "account join") and corrections are never called readings.
const corrRow = (acct, key, metric, day, v) => h.db.prepare(`INSERT INTO corrections (id, kind, account_id, platform_key, metric, subject_date, original_value, corrected_value, actor, reason, created_at)
  VALUES (NULL, 'value', ?, ?, ?, ?, 1, ?, 'owner', 'x', '2026-09-12T00:00:00Z')`).run(acct, key, metric, day, v);
async function keepView(fromName = 'Dup Artist', toName = 'Real Artist') {
  const pv = tools.previewMergeArtists({ fromId: A, toId: B });
  assert.equal(pv.ok, false);
  assert.equal(pv.canKeepTarget, true, JSON.stringify(pv));
  const pk = tools.previewMergeArtists({ fromId: A, toId: B, keepTarget: true });
  assert.equal(pk.ok, true, JSON.stringify(pk));
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const v = T.mergeChoiceView({ fromName, toName, overlap: T.overlapSummary(pv.conflicts), keepLabel: pv.keepTargetLabel, leaveLabel: pv.leaveBothLabel,
    corrections: pv.keepTargetCorrections, choice: 'target', preview: pk });
  return { pv, pk, v };
}

test('CR2-2 U2: one differing day + an identical correction pair: no "identical reading" is claimed', async () => {
  h.fresh({ [A]: { instagram: 'a_ig' }, [B]: { instagram_2: 'a_ig' } });
  h.snap(A, 'instagram', '2026-09-10', 100); h.snap(B, 'instagram_2', '2026-09-10', 200);
  corrRow(A, 'instagram', 'followers', '2026-09-11', 7); corrRow(B, 'instagram_2', 'followers', '2026-09-11', 7);
  const { pk, v } = await keepView();
  assert.ok((pk.dropped.account_platforms || 0) >= 1, 'the shared account row drops too: ' + JSON.stringify(pk.dropped));
  assert.equal(pk.summary.readingsSetAside, 1);
  assert.equal(pk.summary.correctionsSetAside, 0);
  assert.equal(pk.summary.identicalReadings, 0);
  assert.equal(pk.summary.identicalCorrections, 1);
  assert.match(v.result, /1 reading of Dup Artist’s is set aside; Real Artist’s stay\./);
  assert.match(v.result, /1 identical correction is kept once\./);
  assert.doesNotMatch(v.result, /identical reading/);
  assert.doesNotMatch(v.result, /correction of Dup Artist’s is set aside/);
});

test('CR2-2 U1: two differing days, one identical day, two colliding corrections: every line matches the folding', async () => {
  h.fresh({ [A]: { instagram: 'a_ig' }, [B]: { instagram_2: 'a_ig' } });
  h.snap(A, 'instagram', '2026-09-10', 100); h.snap(B, 'instagram_2', '2026-09-10', 200);
  h.snap(A, 'instagram', '2026-09-13', 101); h.snap(B, 'instagram_2', '2026-09-13', 201);
  h.snap(A, 'instagram', '2026-09-14', 300); h.snap(B, 'instagram_2', '2026-09-14', 300);
  corrRow(A, 'instagram', 'followers', '2026-09-11', 5); corrRow(B, 'instagram_2', 'followers', '2026-09-11', 9);
  corrRow(A, 'instagram', 'following', '2026-09-12', 5); corrRow(B, 'instagram_2', 'following', '2026-09-12', 9);
  const { pv, pk, v } = await keepView();
  assert.equal(pv.keepTargetCorrections.length, 2);
  // Every dropped row is accounted for once: set aside, identical, or an account join.
  const s = pk.summary;
  assert.equal(s.readingsSetAside, 2);
  assert.equal(s.correctionsSetAside, 2);
  assert.equal(s.identicalReadings, 1);
  assert.equal(s.readingsSetAside + s.correctionsSetAside + s.identicalReadings + s.identicalCorrections + (pk.dropped.account_platforms || 0), s.duplicatesDropped);
  assert.match(v.result, /2 readings of Dup Artist’s are set aside; Real Artist’s stay\./);
  assert.match(v.result, /2 corrections of Dup Artist’s are set aside; Real Artist’s stay\./);
  assert.match(v.result, /1 identical reading is kept once\./);
  // CR2-4: one clause with its verb, the list joined in plain English.
  assert.match(v.targetSub, /^Dup Artist’s readings for those days and its corrections for instagram followers on Sep 11 and instagram following on Sep 12 are set aside\. Undo brings them back\.$/);
});
