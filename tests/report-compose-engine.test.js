'use strict';

// The report DOCUMENT COMPOSITION ENGINE (electron/v2/report/compose.js) and its
// section serializers.
//
// WHAT THIS FILE IS PINNING — the laws of §2.5b, at the data level:
//
//  1 · CANONICAL ORDER, NEVER PICK ORDER. Any pick sequence produces the same
//      document order. This is what makes "modular but not ragged" true: the
//      arc belongs to the system, not to whatever order the analyst clicked.
//  2 · THE COLOPHON IS ALWAYS APPENDED, is always last, and no parameter,
//      catalog flag or duplicate pick can remove or double it. E-8's floor.
//  3 · A BRIDGE IS EMITTED ONLY FROM A GENUINELY SHARED ENTITY ID. No shared id
//      → no bridge → silence, never filler. A connective the document cannot
//      back is a claim it did not earn.
//  4 · AN UNAVAILABLE SECTION IS A TYPED ANSWER, not a placeholder and not a
//      silent omission — and it still carries its scope and its honesty.
//  5 · EVERY SERIALIZER SHIPS THE FULL E-8 PAYLOAD, in every state.
//  6 · THE COMPOSED-NEVER-RAGGED REFUSAL: a composition with nothing printable
//      returns a typed refusal with a reason, never a cover-and-colophon wrapped
//      around nothing.
//  7 · CATALOG ↔ REGISTRY are exactly equal — no offered-but-unprintable
//      section, no unreachable serializer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'report-compose-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { composeReport, reportCatalog } = require('../electron/v2/report/compose');
const { SECTIONS, COLOPHON_ID, ARC_ORDER, arcIndex } = require('../electron/v2/report/catalog');
const { SERIALIZERS } = require('../electron/v2/report/sections');
const { HONESTY_KEYS } = require('../electron/v2/report/honesty');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter += 1;
  bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function uid() { return crypto.randomUUID(); }
function now() { return new Date().toISOString(); }

function seedAccount(db, id = uid()) {
  const ts = now();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run(id, 'Test Artist', ts, ts);
  return id;
}

function seedMilestone(db, accountId, label = 'First 10k streams', date = '2026-07-01') {
  db.prepare('INSERT INTO milestones (id, account_id, milestone_date, label, created_at) VALUES (?,?,?,?,?)')
    .run(uid(), accountId, date, label, now());
}

// A release with two capture points, so the catalog-momentum read has real
// movement to report and the release-detail read has a series to draw.
function seedRelease(db, accountId, title = 'The Daydreamer') {
  const ts = now();
  const id = uid();
  db.prepare(`INSERT INTO releases
    (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, accountId, title, 'single', '2026-06-01', `key-${title}`, '{}', ts, ts);
  const insert = db.prepare(`INSERT INTO release_metric_points
    (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?,?,?,?,?,'{}')`);
  insert.run(id, 'spotify', '2026-08-10T00:00:00.000Z', 1000, 'imported');
  insert.run(id, 'spotify', '2026-08-24T00:00:00.000Z', 4200, 'imported');
  return id;
}

const WINDOW = { start: '2026-06-01', end: '2026-08-24', label: 'June – August 2026' };

function pick(sectionId, params) { return { sectionId, params: params || {} }; }

// ── 7 · catalog ↔ registry ──────────────────────────────────────────────────

test('every catalog section has a serializer, and every serializer has a catalog entry', () => {
  const catalogIds = SECTIONS.map((s) => s.id).sort();
  const registryIds = Object.keys(SERIALIZERS).sort();
  assert.deepStrictEqual(registryIds, catalogIds);
  // 21 pickable sections (12 + UNIT R1's 5: audience.geo-movement,
  // audience.conversation-depth, audience.source-mix-shift,
  // audience.super-listeners, pitching.lifecycle + UNIT R2's 4:
  // content.trajectories, content.share-led, streaming.release-source-mix,
  // comparisons.recipe) across the same 9 groups, plus the one mandatory
  // colophon.
  // 2026-09-25 optimize-16 w2b2 (u28): + period.coming-up (the Present deck's Coming up).
  assert.strictEqual(SECTIONS.filter((s) => !s.mandatory).length, 22);
  assert.strictEqual(new Set(SECTIONS.map((s) => s.group)).size, 9);
  assert.strictEqual(SECTIONS.filter((s) => s.mandatory).length, 1);
  // Every catalog arc is a position the order actually knows.
  for (const s of SECTIONS) assert.ok(ARC_ORDER.includes(s.arc), `unknown arc ${s.arc}`);
});

test('the catalog channel returns data only — every section, no reads', () => {
  const cat = reportCatalog();
  assert.strictEqual(cat.sections.length, SECTIONS.length);
  assert.ok(cat.sections.every((s) => s.id && s.group && s.label && s.unit));
});

// ── 1 · canonical order ─────────────────────────────────────────────────────

test('CANONICAL ORDER: any pick order produces the same document order', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedRelease(db, accountId);
  seedMilestone(db, accountId);

  const ids = [
    'data.coverage',
    'streaming.milestones',
    'period.what-changed',
    'streaming.catalog-momentum',
    'content.top-posts',
  ];

  const forward = composeReport({ accountId, sections: ids.map((i) => pick(i)), window: WINDOW });
  const reversed = composeReport({ accountId, sections: ids.slice().reverse().map((i) => pick(i)), window: WINDOW });
  const shuffled = composeReport({
    accountId,
    sections: [ids[2], ids[4], ids[0], ids[3], ids[1]].map((i) => pick(i)),
    window: WINDOW,
  });

  assert.ok(forward.ok && reversed.ok && shuffled.ok);
  const order = (doc) => doc.sections.map((s) => s.sectionId);
  assert.deepStrictEqual(order(reversed), order(forward));
  assert.deepStrictEqual(order(shuffled), order(forward));

  // And the order really is the ARC, not the input.
  const arcs = forward.sections.map((s) => arcIndex(s.arc));
  for (let i = 1; i < arcs.length; i += 1) {
    assert.ok(arcs[i] >= arcs[i - 1], `section ${i} breaks the canonical arc`);
  }
  assert.strictEqual(order(forward)[0], 'period.what-changed', 'the period story opens the document');
});

test('a section checked twice appears once — a duplicate is a UI slip, not a second copy', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);
  const doc = composeReport({
    accountId,
    sections: [pick('streaming.milestones'), pick('streaming.milestones')],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const count = doc.sections.filter((s) => s.sectionId === 'streaming.milestones').length;
  assert.strictEqual(count, 1);
});

// ── 2 · the colophon ────────────────────────────────────────────────────────

test('COLOPHON ALWAYS: it is appended even when nobody picked it, and it is last', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);

  const doc = composeReport({ accountId, sections: [pick('streaming.milestones')], window: WINDOW });
  assert.ok(doc.ok);
  const last = doc.sections[doc.sections.length - 1];
  assert.strictEqual(last.sectionId, COLOPHON_ID);
  assert.strictEqual(last.mandatory, true);
  // One object, two doors — the two can never disagree.
  assert.strictEqual(doc.colophon, last);
});

test('COLOPHON ALWAYS: picking it explicitly does not produce two of them', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);
  const doc = composeReport({
    accountId,
    sections: [pick(COLOPHON_ID), pick('streaming.milestones'), pick(COLOPHON_ID)],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  assert.strictEqual(doc.sections.filter((s) => s.sectionId === COLOPHON_ID).length, 1);
});

test('the colophon gathers every section\'s honesty and restates no figure', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedRelease(db, accountId);
  const doc = composeReport({
    accountId,
    sections: [pick('streaming.catalog-momentum'), pick('comparisons.composed')],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const methods = doc.colophon.blocks.find((b) => b.kind === 'colophon-methods');
  assert.ok(methods, 'the colophon prints methods and limits');
  // The unavailable Compare section is accounted for on the evidence page, not
  // quietly dropped from it.
  assert.ok(methods.data.unavailable.some((u) => u.section === 'A composed comparison'));
  // It carries orientation-total labels forward from the sections above it (H-10).
  assert.ok(doc.colophon.honesty.orientationTotals.length >= 1);
  // And it never carries a headline figure of its own.
  assert.strictEqual(doc.colophon.headline.figure, null);
});

// ── 3 · bridges ─────────────────────────────────────────────────────────────

test('BRIDGE: adjacent sections that share a real release id get exactly one connective', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const releaseId = seedRelease(db, accountId);

  const doc = composeReport({
    accountId,
    sections: [
      pick('streaming.catalog-momentum'),
      pick('streaming.release-detail', { releaseIds: [releaseId] }),
    ],
    window: WINDOW,
  });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);

  const detail = doc.sections.find((s) => s.sectionId === 'streaming.release-detail');
  assert.ok(detail && detail.status === 'ok');
  assert.ok(detail.bridgeBefore, 'a shared release id must bridge');
  assert.strictEqual(detail.bridgeBefore.kind, 'release');
  assert.deepStrictEqual(detail.bridgeBefore.sharedIds, [releaseId]);
});

test('BRIDGE: no shared entity id means no bridge — silence over filler', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);
  seedRelease(db, accountId);

  const doc = composeReport({
    accountId,
    sections: [pick('streaming.catalog-momentum'), pick('streaming.milestones')],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const milestones = doc.sections.find((s) => s.sectionId === 'streaming.milestones');
  // Milestones contribute no entity ids at all, so nothing can be asserted.
  assert.strictEqual(milestones.bridgeBefore, null);
  // The first section of a document can never have a bridge before it.
  assert.strictEqual(doc.sections[0].bridgeBefore, null);
});

// ── 4 · the unavailable section ─────────────────────────────────────────────

test('UNAVAILABLE: Compare serializes a typed reason, never a placeholder', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);

  const doc = composeReport({
    accountId,
    sections: [pick('streaming.milestones'), pick('comparisons.composed')],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const compare = doc.sections.find((s) => s.sectionId === 'comparisons.composed');
  assert.ok(compare, 'an unavailable section must still appear in the document');
  assert.strictEqual(compare.status, 'unavailable');
  assert.ok(compare.reason.why.length > 0, 'it must say why');
  assert.deepStrictEqual(compare.blocks, [], 'no placeholder content');
  assert.strictEqual(compare.headline, null);
  // It still carries scope and honesty — the reader must see WHAT was
  // unavailable and under which scope.
  assert.ok(compare.honesty.scope.includes('Test Artist'));
  for (const key of HONESTY_KEYS) assert.ok(key in compare.honesty, `unavailable section missing honesty.${key}`);
});

test('an unrecognised section id prints its reason rather than vanishing', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);
  const doc = composeReport({
    accountId,
    sections: [pick('streaming.milestones'), pick('future.section-nobody-shipped')],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const unknown = doc.sections.find((s) => s.sectionId === 'future.section-nobody-shipped');
  assert.ok(unknown, 'a section saved by a later build must not silently disappear');
  assert.strictEqual(unknown.status, 'unavailable');
});

// ── 5 · the E-8 payload ─────────────────────────────────────────────────────

test('E-8: EVERY section carries the full honesty payload, in every state', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedRelease(db, accountId);
  seedMilestone(db, accountId);

  const doc = composeReport({
    accountId,
    // Every pickable section at once — some will be ok, some empty, one unavailable.
    sections: SECTIONS.filter((s) => !s.mandatory).map((s) => pick(s.id)),
    window: WINDOW,
  });
  assert.ok(doc.ok, `expected a document: ${JSON.stringify(doc.refusal || {})}`);
  // 2026-09-25 optimize-16 w2b2 (u28): + period.coming-up.
  assert.strictEqual(doc.sections.length, 23, '22 pickable sections plus the colophon');

  for (const s of doc.sections) {
    assert.ok(s.honesty, `${s.sectionId} has no honesty payload`);
    for (const key of HONESTY_KEYS) {
      assert.ok(key in s.honesty, `${s.sectionId} is missing honesty.${key}`);
    }
    assert.ok(Array.isArray(s.honesty.sources), `${s.sectionId} sources must be an array`);
    assert.ok(typeof s.honesty.scope === 'string' && s.honesty.scope.length > 0,
      `${s.sectionId} must print a scope line`);
    assert.ok(['ok', 'empty', 'unavailable'].includes(s.status), `${s.sectionId} has an unknown status`);
    if (s.status !== 'ok') assert.ok(s.reason && s.reason.why, `${s.sectionId} must say why`);
  }
});

test('E-8: streaming sections print an ARTIST scope line even under a persona filter', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const personaId = uid();
  db.prepare('INSERT INTO personas (id, account_id, name, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(personaId, accountId, 'Night Shift', now(), now());
  seedRelease(db, accountId);

  const doc = composeReport({
    accountId, personaId,
    sections: [pick('streaming.catalog-momentum')],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  const momentum = doc.sections.find((s) => s.sectionId === 'streaming.catalog-momentum');
  // Streaming is artist-level. Printing "Night Shift" over an artist-level figure
  // would claim a filter that was never applied.
  assert.ok(!momentum.honesty.scope.includes('Night Shift'),
    `streaming scope line must not claim a persona: ${momentum.honesty.scope}`);
  assert.ok(momentum.honesty.scope.includes('artist total'));
});

test('E-8: an H-10 cross-platform figure is declared as a labelled orientation total', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedRelease(db, accountId);
  const doc = composeReport({ accountId, sections: [pick('streaming.catalog-momentum')], window: WINDOW });
  assert.ok(doc.ok);
  const momentum = doc.sections.find((s) => s.sectionId === 'streaming.catalog-momentum');
  assert.ok(momentum.honesty.orientationTotals.length >= 1);
  assert.ok(momentum.honesty.orientationTotals[0].why.length > 0, 'an orientation total must carry its why');
});

test('a chart, its caption and its provenance are ONE atomic block', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedRelease(db, accountId);
  const doc = composeReport({ accountId, sections: [pick('streaming.catalog-momentum')], window: WINDOW });
  const momentum = doc.sections.find((s) => s.sectionId === 'streaming.catalog-momentum');
  for (const b of momentum.blocks) {
    assert.ok('kind' in b && 'caption' in b && 'provenance' in b && 'data' in b,
      'a block must carry its own caption and provenance so the paginator cannot split them');
  }
});

// ── the at-a-glance page ────────────────────────────────────────────────────

test('at-a-glance appears at 4+ printable sections and is omitted below that', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);

  const small = composeReport({ accountId, sections: [pick('streaming.milestones')], window: WINDOW });
  assert.ok(small.ok);
  assert.strictEqual(small.atAGlance, null, 'a small report opens straight into its first section');

  seedRelease(db, accountId);
  const big = composeReport({
    accountId,
    sections: SECTIONS.filter((s) => !s.mandatory).map((s) => pick(s.id)),
    window: WINDOW,
  });
  assert.ok(big.ok);
  if (big.stats.printable >= 4) {
    assert.ok(big.atAGlance && big.atAGlance.entries.length === big.stats.printable);
  }
});

// ── 6 · the composed-never-ragged refusal ───────────────────────────────────

test('REFUSAL: a composition with nothing printable refuses with a reason', () => {
  const db = freshDb();
  // An artist with NO captures of any kind: every picked section is empty or
  // unavailable, so there is no document to make.
  const accountId = seedAccount(db);

  const doc = composeReport({
    accountId,
    sections: [pick('streaming.catalog-momentum'), pick('comparisons.composed'), pick('pitching.results-spend')],
    window: WINDOW,
  });

  assert.strictEqual(doc.ok, false, 'an empty artist must not get a cover wrapped around nothing');
  assert.strictEqual(doc.refusal.reason, 'nothing-to-compose');
  assert.ok(doc.refusal.why.length > 0);
  // It names what it tried, with each section's own reason, so the composer can
  // disable the right rows rather than guessing.
  assert.strictEqual(doc.refusal.sections.length, 3);
  assert.ok(doc.refusal.sections.every((s) => s.why.length > 0));
  // A refusal is not a half-document.
  assert.ok(!('cover' in doc));
  assert.ok(!('sections' in doc));
});

test('REFUSAL: an empty pick list refuses too — the colophon alone is not a document', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  const doc = composeReport({ accountId, sections: [], window: WINDOW });
  assert.strictEqual(doc.ok, false);
  assert.strictEqual(doc.refusal.reason, 'nothing-to-compose');
});

// ── the cover ───────────────────────────────────────────────────────────────

test('the cover is dated by the DATASET clock, not the wall clock', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedRelease(db, accountId);
  seedMilestone(db, accountId);
  const doc = composeReport({ accountId, sections: [pick('streaming.milestones'), pick('streaming.catalog-momentum')], window: WINDOW });
  assert.ok(doc.ok);
  assert.strictEqual(doc.cover.artistName, 'Test Artist');
  assert.strictEqual(doc.cover.periodLabel, 'June – August 2026');
  assert.strictEqual(doc.cover.windowEnd, '2026-08-24');
  // The dataset clock is the latest as-of any section actually earned.
  assert.strictEqual(doc.cover.datasetClock, doc.colophon.honesty.asOf);
});

test('a persona deleted out from under a saved composition shows on the cover', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);
  const doc = composeReport({
    accountId, personaId: uid(), // an id that resolves to nothing for this artist
    sections: [pick('streaming.milestones')],
    window: WINDOW,
  });
  assert.ok(doc.ok);
  assert.strictEqual(doc.cover.personaMissing, true,
    'a scope that no longer exists must be visible, never silently widened');
});

// ═══════════════════════════════════════════════════════════════════════════
// 8 · THE REPORT PERIOD (S9 follow-up — owner defect: "the report has no
//     time frame").
//
// The composer's window column existed all the way to `window_json` and
// nothing ever put a SPAN in it, so every cover printed "all captures" while
// each section quietly applied whatever default its own read model carried.
// Three things are pinned here, and they are the whole fix:
//
//   1 · A CHOSEN PERIOD REACHES THE READS. A window-capable section returns
//       DIFFERENT data under a narrow period than under all captures. This is
//       the assertion that would have caught the original defect: it fails on
//       any build where the span is accepted and then dropped.
//   2 · A SECTION THAT CANNOT BE WINDOWED SAYS SO, in its honesty payload,
//       rather than silently ignoring the period — the difference between a
//       section that WAS narrowed and one that could not be is otherwise
//       invisible on the page.
//   3 · THE COVER STATES THE PERIOD IN OWNER LANGUAGE, anchored on the
//       DATASET clock, never on the wall clock and never as an unexplained
//       "all captures".
// ═══════════════════════════════════════════════════════════════════════════

const { periodLabel, windowDays, windowLimit } = require('../electron/v2/report/honesty');

function isoDaysAgo(n) {
  return new Date(Date.now() - n * 86400000).toISOString();
}

let _postId = 0;
function seedPost(db, accountId, publishedAt, caption = 'a post') {
  _postId += 1;
  const key = `k-${_postId}-${crypto.randomUUID()}`;
  db.prepare(`INSERT INTO posts
    (id, account_id, platform_key, base_platform, external_post_id, canonical_key,
     post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,'{}')`)
    .run(_postId, accountId, 'instagram', 'instagram', key, key,
      'image', caption, publishedAt, now());
  return _postId;
}

function sectionOf(doc, sectionId) {
  return doc.sections.find((s) => s.sectionId === sectionId) || null;
}

function limitWhys(section) {
  return (section.honesty.limits || []).map((l) => `${l.what}: ${l.why}`);
}

test('PERIOD: a window-capable section reads LESS under a narrow period than under all captures', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  // One post inside any 30-day window, one far outside it. Both are inside
  // "all captures", which is the whole point of the comparison.
  seedPost(db, accountId, isoDaysAgo(3), 'recent');
  seedPost(db, accountId, isoDaysAgo(200), 'ancient');

  const all = composeReport({ accountId, sections: [pick('content.top-posts')], window: {} });
  const narrow = composeReport({ accountId, sections: [pick('content.top-posts')], window: { days: 30 } });
  assert.ok(all.ok && narrow.ok);

  const allPosts = sectionOf(all, 'content.top-posts').blocks
    .find((b) => b.kind === 'post-table').data;
  const narrowPosts = sectionOf(narrow, 'content.top-posts').blocks
    .find((b) => b.kind === 'post-table').data;

  assert.strictEqual(allPosts.length, 2, 'all captures reaches both posts');
  assert.strictEqual(narrowPosts.length, 1,
    'a 30-day period must actually constrain the read — a span accepted and then '
    + 'dropped is exactly the defect this control was added to fix');
  assert.strictEqual(narrowPosts[0].caption, 'recent');
});

test('PERIOD: a window-capable section states the span it applied', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedPost(db, accountId, isoDaysAgo(3));
  const doc = composeReport({ accountId, sections: [pick('content.top-posts')], window: { days: 90 } });
  const s = sectionOf(doc, 'content.top-posts');
  assert.ok(s.honesty.methods.some((m) => /period of 90 days/.test(m)),
    'the section says which period it was measured over');
});

test('PERIOD: a section that CANNOT be windowed declares it rather than ignoring it', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);
  const doc = composeReport({ accountId, sections: [pick('streaming.milestones')], window: { days: 90 } });
  const s = sectionOf(doc, 'streaming.milestones');
  assert.strictEqual(s.status, 'ok');
  const declared = limitWhys(s).find((l) => l.startsWith('report period:'));
  assert.ok(declared, 'a section the period cannot narrow must say so in its honesty payload');
  assert.match(declared, /does not narrow/,
    'the declaration is owner language about the period, not a field name');
});

test('PERIOD: under "all captures" nothing is declared — there is nothing being ignored', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);
  const doc = composeReport({ accountId, sections: [pick('streaming.milestones')], window: {} });
  const s = sectionOf(doc, 'streaming.milestones');
  assert.ok(!limitWhys(s).some((l) => l.startsWith('report period:')),
    'an empty caveat under a period nobody set would be noise, not honesty');
});

test('PERIOD: the COVER states the chosen span in owner language, anchored on the dataset clock', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedRelease(db, accountId);
  seedMilestone(db, accountId);

  const all = composeReport({ accountId, sections: [pick('streaming.milestones')], window: {} });
  assert.strictEqual(all.cover.periodLabel, 'all captures',
    '"all captures" is still the honest label when no period was chosen');
  assert.strictEqual(all.cover.windowDays, 0);

  const narrow = composeReport({
    accountId, sections: [pick('streaming.catalog-momentum')], window: { days: 90 },
  });
  assert.strictEqual(narrow.cover.windowDays, 90);
  assert.match(narrow.cover.periodLabel, /^last 90 days/,
    'the cover names the span the reader chose, never a mystery default');
  if (narrow.cover.datasetClock) {
    assert.strictEqual(
      narrow.cover.periodLabel,
      `last 90 days · to ${String(narrow.cover.datasetClock).slice(0, 10)}`,
      'the anchor is the clock the document EARNED — a cover dated today over '
      + 'captures that end last month is the report lying on page one',
    );
  }
});

test('PERIOD: 365 reads as "last 12 months", matching the rest of the product', () => {
  assert.strictEqual(periodLabel({ days: 365 }), 'last 12 months');
  assert.strictEqual(periodLabel({ days: 30 }), 'last 30 days');
  assert.strictEqual(periodLabel({}), 'all captures');
  assert.strictEqual(periodLabel({ days: 0 }), 'all captures');
  assert.strictEqual(periodLabel({ label: 'June – August 2026', days: 90 }), 'June – August 2026',
    'an explicit label still wins — a caller with a better sentence keeps it');
  assert.strictEqual(periodLabel({ start: '2026-06-01', end: '2026-08-24' }), '2026-06-01 to 2026-08-24');
});

test('PERIOD: the scope line every section prints carries the same period as the cover', () => {
  const db = freshDb();
  const accountId = seedAccount(db);
  seedMilestone(db, accountId);
  const doc = composeReport({ accountId, sections: [pick('streaming.milestones')], window: { days: 180 } });
  for (const s of doc.sections) {
    assert.match(s.honesty.scope, /last 180 days/,
      'one period sentence, shared by the cover and every scope line — two '
      + 'descriptions of one window is how they drift');
  }
});

test('PERIOD: windowDays/windowLimit are honest about an unreadable or absent span', () => {
  assert.strictEqual(windowDays({}), 0);
  assert.strictEqual(windowDays({ window: null }), 0);
  assert.strictEqual(windowDays({ window: { days: 'ninety' } }), 0,
    'an unreadable span reads as all captures, never as a guessed number of days');
  assert.strictEqual(windowDays({ window: { days: 90 } }), 90);
  assert.strictEqual(windowLimit({ window: {} }, 'because'), null);
  assert.deepStrictEqual(windowLimit({ window: { days: 30 } }, 'because'),
    { what: 'report period', counted: null, of: null, why: 'because' });
});
