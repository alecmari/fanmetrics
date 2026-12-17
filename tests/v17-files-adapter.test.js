'use strict';

// 1.7 U8 · Files library adapter (.sa-work/UI-17-BUILD-PLAN.md §2 U8).
// Pins the honesty rules: sizes are exact labels (no ≈) and only the storage
// estimate gets ≈; 0 bytes never shows, missing is "—"; days left from purgeAt;
// counts the read could not produce are null, never 0; search counts only what
// it lists; needs-attention grouped by reason with its own fix, a suggestion
// marked but never picked; the release card's header equals what it holds.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

const NOW = Date.parse('2026-10-01T12:00:00Z');
const item = (o = {}) => ({
  id: 'f1', displayName: 'cover.png', type: 'cover', accountId: 'a1', accountName: 'Elias Thorne', ownerScope: 'artist',
  family: 'image', mime: 'image/png', sizeBytes: 4_800_000, createdAt: '2026-09-29T10:00:00Z', tags: [], needsAttention: [], ...o,
});

test('fmtBytes: exact labels, 0 never shown, missing is —; only the estimate gets ≈', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  assert.equal(A.fmtBytes(4_800_000), '4.8 MB');
  assert.equal(A.fmtBytes(212_000), '212 KB');
  assert.equal(A.fmtBytes(0), '');
  assert.equal(A.fmtBytes(null), '—');
  assert.equal(A.fmtBytes(undefined), '—');
  assert.equal(A.fmtEstimate(1_200_000_000), '≈1.2 GB');
  assert.equal(A.fmtEstimate(null), null);
  assert.doesNotMatch(A.fmtBytes(4_800_000), /≈/);
});

test('days left come from purgeAt and today (never stored), clamped 0..30', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  assert.equal(A.daysLeftOf('2026-10-03T12:00:00Z', NOW), 2);
  assert.equal(A.daysLeftOf('2026-10-12T00:00:00Z', NOW), 11);
  assert.equal(A.daysLeftOf('2026-09-01T00:00:00Z', NOW), 0);
  assert.equal(A.daysLeftOf('2027-09-01T00:00:00Z', NOW), 30);
  assert.equal(A.daysLeftOf(null, NOW), null);
  const vm = A.deletedVM({ ok: true, total: 2, sizeBytesSum: 3_000_000, items: [
    item({ id: 'b', deletedAt: '2026-09-30T00:00:00Z', purgeAt: '2026-10-30T00:00:00Z' }),
    item({ id: 'a', deletedAt: '2026-09-03T00:00:00Z', purgeAt: '2026-10-03T00:00:00Z' }),
  ] }, { nowMs: NOW });
  assert.deepEqual(vm.rows.map((r) => r.id), ['a', 'b'], 'soonest gone first');
  assert.equal(vm.rows[0].soon, true);
  assert.equal(vm.rows[1].soon, false);
  assert.equal(vm.size, '3.0 MB');
  assert.equal(A.deletedVM({ ok: false }).count, null, 'a failed read is not 0');
});

test('scope follows the switcher (artist + org files) or widens to the whole library', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  assert.deepEqual(A.scopeArgs('artist', 'a1'), { accountId: 'a1', includeOrg: true });
  assert.deepEqual(A.scopeArgs('all', 'a1'), {});
  assert.deepEqual(A.scopeArgs('artist', null), {});
  assert.equal(A.kicker({ total: 113, scope: 'artist', artistName: 'Elias Thorne' }), '113 files · Elias Thorne and shared');
  assert.equal(A.kicker({ total: 214, scope: 'all', artistName: 'Elias Thorne' }), '214 files · All artists');
  assert.equal(A.kicker({ total: 0, scope: 'all' }), 'Nothing here yet');
  assert.equal(A.kicker({ total: null, scope: 'all' }), 'All artists', 'unknown total is not a number');
});

test('rail: counts are null when the read failed or the library is empty', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const failed = A.railVM({ ok: false });
  assert.ok(failed.views.every((v) => v.count === null));
  const empty = A.railVM({ ok: true, total: 0, recentlyDeleted: 0, needsAttention: 0, byFamily: {} });
  assert.ok(empty.views.every((v) => v.count === null), 'an empty library is not "0"');
  const full = A.railVM({ ok: true, total: 5, recentlyDeleted: 2, needsAttention: 3, byFamily: {} }, { storage: { ok: true, items: 5, blobBytes: 1_000_000_000, thumbBytes: 200_000_000 } });
  assert.equal(full.views.find((v) => v.id === 'all').count, 5);
  assert.equal(full.views.find((v) => v.id === 'attention').warn, true);
  assert.deepEqual(full.store, { files: 5, estimate: '≈1.2 GB' });
});

test('needs attention: grouped by reason, each with its fix; suggestion marked, never picked', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const artists = [{ id: 'a1', name: 'Elias Thorne' }, { id: 'a2', name: 'Delia Marsh' }];
  const vm = A.attentionVM([
    item({ id: 'n1', displayName: 'IMG_4471.jpg', accountId: null, needsAttention: ['no-artist'], addedBy: 'Zoe' }),
    item({ id: 'n2', displayName: 'setlist.pdf', mime: 'application/pdf', family: 'document', accountId: null, needsAttention: ['no-artist'],
      suggestion: { accountId: 'a2', accountName: 'Delia Marsh', source: 'text' } }),
    item({ id: 't1', displayName: 'flyer_final_v3.png', type: null, needsAttention: ['no-type'] }),
    item({ id: 'm1', displayName: 'gone.pdf', needsAttention: ['missing-copy'] }),
  ], { artists, orgName: 'Green Door Artists', total: 4 });
  assert.deepEqual(vm.groups.map((g) => [g.reason, g.fix, g.count]), [['no-artist', 'owner', 2], ['no-type', 'type', 1], ['missing-copy', 'explain', 1]]);
  const [noSugg, sugg] = vm.groups[0].items;
  assert.deepEqual(noSugg.picks.map((p) => p.label), ['Elias', 'Delia', 'All']);
  assert.ok(noSugg.picks.every((p) => !p.suggested));
  assert.equal(sugg.picks.find((p) => p.value === 'a2').suggested, true);
  assert.equal(sugg.suggLine, 'its text names Delia Marsh');
  assert.equal(vm.groups[0].items[1].picks.filter((p) => p.suggested).length, 1);
  const t = vm.groups[1].items[0];
  assert.deepEqual(t.picks.map((p) => p.value), ['cover', 'photo', 'flyer', 'logo']);
  assert.equal(t.picks.find((p) => p.suggested).value, 'flyer');
  assert.ok(t.more.some((o) => o.value === 'bio'), 'Bio is a type (B1)');
  assert.match(vm.groups[2].items[0].why, /missing/);
});

test('search counts only what it lists; deleted is its own line; highlights come from ranges', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  const vm = A.searchVM({ ok: true, total: 9, name: [item({ id: 's1', displayName: 'Liberty Hall rider.pdf', mime: 'application/pdf', family: 'document' })],
    text: [item({ id: 's2', displayName: 'mail.eml', mime: 'message/rfc822', snippet: 'send the <b>rider</b> by Friday', ranges: [[12, 17]] })],
    tags: [{ id: 'g', name: 'Riders', count: 3 }], deletedCount: 1 }, { q: 'rider' });
  assert.equal(vm.total, 2, 'name + text, not the read model total');
  assert.equal(vm.deletedCount, 1);
  assert.deepEqual(vm.name[0].parts.filter((p) => p.hit).map((p) => p.text), ['rider']);
  assert.deepEqual(vm.text[0].snippet.filter((p) => p.hit).map((p) => p.text), ['rider']);
  assert.deepEqual(A.splitRanges('abc', [[5, 9], [1, 2], [1, 3]]).map((p) => [p.text, p.hit]), [['a', false], ['b', true], ['c', true]]);
  assert.equal(A.searchVM({ ok: false }).total, null);
});

test('file VM: badge from the name, image size rule, owner of org files', async () => {
  const A = await import(url('adapters/files/library-adapter.js'));
  assert.deepEqual(A.badgeOf('rider.PDF', ''), { label: 'PDF', kind: 'pdf' });
  assert.deepEqual(A.badgeOf('IMG.heic', 'image/heic'), { label: 'HEIC', kind: 'heic' });
  const f = A.fileVM(item({ width: 500, height: 500 }));
  assert.equal(f.small, true);
  assert.equal(f.dims, '500 × 500');
  assert.equal(f.thumb, null, 'no thumbnail = the badge, never a broken image');
  const g = A.fileVM(item({ id: 'x' }), { thumbs: { x: 'javascript:alert(1)' } });
  assert.equal(g.thumb, null, 'only data:image URLs are drawn');
  const org = A.fileVM(item({ accountId: null, ownerScope: 'org' }), { orgName: 'Green Door Artists' });
  assert.deepEqual(org.owner, { kind: 'org', name: 'Green Door Artists' });
  assert.equal(A.fileVM(item({ size: 0, sizeBytes: 0 })).size, '');
});

test('Files card: header count equals what it holds; slots from the read model', async () => {
  const C = await import(url('adapters/files/card-adapter.js'));
  const card = { ok: true, count: 7, slots: [{ type: 'cover', count: 1 }, { type: 'press', count: 1 }, { type: 'one_sheet', count: 1 }, { type: 'bio', count: 0 }],
    items: [1, 2, 3, 4, 5].map((n) => item({ id: `i${n}` })).concat([item({ id: 'd1', mime: 'application/pdf', family: 'document', displayName: 'one.pdf' }), item({ id: 'd2', mime: 'application/pdf', family: 'document', displayName: 'two.pdf' })]) };
  const vm = C.cardVM(card, { owner: 'release', id: 'r1', label: 'Gilded Hour' });
  assert.equal(vm.count, 7);
  assert.equal(vm.summary, '5 images · 2 documents');
  assert.equal(vm.images.length + vm.docs.length, vm.count);
  assert.deepEqual(vm.slots.map((s) => [s.label, s.filled]), [['Cover', true], ['Press', true], ['One-sheet', true], ['Bio', false]]);
  assert.equal(C.cardVM({ ok: true, count: 0, items: [], slots: [] }, { owner: 'event', id: 'e1' }).state, 'empty');
  assert.equal(C.cardVM(null, {}).state, 'loading');
  assert.equal(C.cardVM({ ok: false }, {}).state, 'error');
});
