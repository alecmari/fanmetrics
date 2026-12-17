'use strict';

// tests/r19-d-today-coverage.test.js — 1.9 Plan D, Today Task 7: Coverage.
// Rows are artists, columns are platforms, one K14 age meter per cell. A
// stopped or skipped source is a choice, never a lateness; a platform the
// artist does not use is blank, never "never". Counts are sources, per
// artist, never totalled across artists. One legend line, one missing line.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const cov = await import(url('screens/today/widgets/desk-coverage.js'));
  const board = await import(url('screens/today/board.js'));
  const ctx = await import(url('screens/today/desk-context.js'));
  return { ...cov, board, ctx };
}

const chip = (platform, grade, extra = {}) => ({ platform, name: platform[0].toUpperCase() + platform.slice(1), grade, lane: 'auto', accounts: 1, ...extra });

const VM_NO_STOPPED = {
  coverageByArtist: [
    { artistId: 'a', artistName: 'Juniper Vale', chips: [chip('instagram', 'current', { ageDays: 2 }), chip('spotify', 'incomplete', { ageDays: 10 }), chip('tiktok', 'missing', { ageDays: 30 })] },
    { artistId: 'b', artistName: 'Elias Thorne', chips: [chip('instagram', 'current', { ageDays: 1, accounts: 2 }), chip('youtube', 'missing')] },
  ],
  missing: [],
};
const VM_WITH_STOPPED = {
  coverageByArtist: [
    { artistId: 'a', artistName: 'Juniper Vale', chips: [chip('instagram', 'current', { ageDays: 2 }), chip('spotify', 'stopped', { ageDays: 40, reason: 'You stopped this source in Settings.' })] },
  ],
  missing: [],
};
const VM_TWO_NEVER = {
  coverageByArtist: [
    { artistId: 'a', artistName: 'Juniper Vale', chips: [chip('instagram', 'current', { ageDays: 2 }), chip('tiktok', 'missing'), chip('youtube', 'missing')] },
  ],
  missing: [],
};
// Live look 2 follow-up: two never captured and one stale source captured
// before, so "3 need a capture" and "2 sources never captured" are not the
// same sources and both are said.
const VM_NEVER_AND_STALE = {
  coverageByArtist: [
    { artistId: 'a', artistName: 'Juniper Vale', chips: [chip('instagram', 'current', { ageDays: 2 }), chip('spotify', 'incomplete', { ageDays: 10 }), chip('tiktok', 'missing'), chip('youtube', 'missing')] },
  ],
  missing: [],
};

test('the legend names every meter state drawn, and Stopped only when a stopped cell exists', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  // Live look fix wave: both artists drawn (2x2), so every state is keyed.
  const html = deskCoverageRender(coverageGrid(VM_NO_STOPPED), { size: '2x2' });
  assert.match(html, /Current[\s\S]*Due[\s\S]*Late[\s\S]*Never captured/);
  assert.doesNotMatch(html, /desk-cov-legend[\s\S]*Not connected/, 'a state no cell draws needs no key');
  assert.doesNotMatch(html, /desk-cov-legend[\s\S]*Stopped by choice/);
  assert.match(deskCoverageRender(coverageGrid(VM_WITH_STOPPED)), /desk-cov-legend[\s\S]*Stopped by choice/);
});

test('what is missing is one line with its link', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const html = deskCoverageRender(coverageGrid(VM_NEVER_AND_STALE));
  assert.match(html, /3 need a capture/);
  assert.match(html, /2 sources never captured · /);
  assert.equal((html.match(/Coverage map ›/g) || []).length, 1);
});

test('the foot does not count the same sources twice: when every source that needs a capture was never captured, only the door stays', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const g = coverageGrid(VM_TWO_NEVER);
  assert.equal(g.missingLine, null);
  const html = deskCoverageRender(g);
  assert.match(html, /2 need a capture/);
  assert.doesNotMatch(html, /never captured</);
  assert.doesNotMatch(html, /sources never captured/);
  const foot = /<p class="desk-cov-missing">([\s\S]*?)<\/p>/.exec(html)[1];
  assert.match(foot, /^<button[^>]*data-action="route"[\s\S]*Coverage map ›[\s\S]*<\/button>$/);
});

test('one meter per cell: rows are artists, columns are platforms', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const g = coverageGrid(VM_NO_STOPPED);
  assert.deepEqual(g.platforms, ['instagram', 'tiktok', 'youtube', 'spotify']);
  assert.deepEqual(g.rows.map((r) => r.artistName), ['Juniper Vale', 'Elias Thorne']);
  assert.equal(g.rows[0].cells.instagram.state, 'current');
  assert.equal(g.rows[0].cells.spotify.state, 'due');
  assert.equal(g.rows[0].cells.tiktok.state, 'late');
  assert.equal(g.rows[1].cells.youtube.state, 'never', 'missing with no age is never captured');
  const html = deskCoverageRender(g, { size: '2x2' });
  const cells = html.match(/class="desk-cov-cell"/g) || [];
  const meters = html.match(/class="desk-cov-cell"[^>]*>(?:<span class="kit-age |<span class="desk-cov-stop")/g) || [];
  assert.equal(meters.length, cells.length - 3, 'every used cell has one mark; the three unused cells have none');
  const table = html.slice(html.indexOf('<table'), html.indexOf('</table>'));
  assert.equal((table.match(/data-age="/g) || []).length, 5, 'one meter for each of the five used cells');
});

test('a platform the artist does not use is blank, never "never"', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const g = coverageGrid(VM_NO_STOPPED);
  assert.equal(g.rows[1].cells.spotify, null);
  assert.equal(g.rows[0].cells.youtube, null);
  const html = deskCoverageRender(g);
  assert.match(html, /<td class="desk-cov-cell" data-empty="unused"><span class="kit-vh">Not used<\/span><\/td>/);
});

test('a stopped cell says "by choice" with its words, and a queue-skipped one too', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const html = deskCoverageRender(coverageGrid(VM_WITH_STOPPED));
  assert.match(html, /Stopped by choice: You stopped this source in Settings\./);
  const table = html.slice(html.indexOf('<table'), html.indexOf('</table>'));
  assert.doesNotMatch(table, /data-age="late"/, 'a stopped source is never drawn as late');
  const g = coverageGrid({ ...VM_NO_STOPPED, coverageSkipped: [{ artistId: 'a', platform: 'tiktok', words: 'Skipped for this release cycle.' }] });
  assert.equal(g.rows[0].cells.tiktok.state, 'stopped');
  assert.equal(g.rows[0].cells.tiktok.words, 'Stopped by choice: Skipped for this release cycle.');
});

test('two artists keep two count lines, in sources, never a sum', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const html = deskCoverageRender(coverageGrid(VM_NO_STOPPED), { size: '2x2' });
  assert.match(html, /Juniper Vale[\s\S]*1 source current · 2 need a capture/);
  assert.match(html, /Elias Thorne[\s\S]*2 sources current · 1 needs a capture/);
  assert.doesNotMatch(html, /3 sources current/, 'never totalled across artists');
});

test('with one artist chosen only that artist’s row is drawn', async () => {
  const { coverageGrid } = await mods();
  const g = coverageGrid(VM_NO_STOPPED, { artistId: 'b' });
  assert.deepEqual(g.rows.map((r) => r.artistName), ['Elias Thorne']);
  assert.deepEqual(g.platforms, ['instagram', 'youtube']);
});

test('at 2x1 one artist row (live look fix wave); more are counted in the missing line’s place', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const four = { coverageByArtist: ['a', 'b', 'c', 'd'].map((id) => ({ artistId: id, artistName: 'Artist ' + id, chips: [chip('instagram', 'current', { ageDays: 1 })] })), missing: [] };
  const html = deskCoverageRender(coverageGrid(four), { size: '2x1' });
  assert.equal((html.match(/class="desk-cov-row"/g) || []).length, 1);
  assert.match(html, /and 3 more artists · /);
  assert.equal((html.match(/Coverage map ›/g) || []).length, 1);
  const big = deskCoverageRender(coverageGrid(four), { size: '2x2' });
  assert.equal((big.match(/class="desk-cov-row"/g) || []).length, 4);
});

test('a reader gets the same grid with no action', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const g = coverageGrid(VM_NEVER_AND_STALE);
  const writer = deskCoverageRender(g, { role: 'writer' });
  const reader = deskCoverageRender(g, { role: 'reader' });
  const grid = (h) => h.slice(h.indexOf('<table'), h.indexOf('</table>'));
  assert.equal(grid(reader), grid(writer));
  const body = reader.slice(reader.indexOf('class="wbody"'));
  assert.doesNotMatch(body, /data-action=/);
  assert.match(body, /2 sources never captured/);
});

test('the head says Open Connections for a writer, and the template is single and never quiet', async () => {
  const { board, ctx, COVERAGE_ID } = await mods();
  const t = board.getWidget(COVERAGE_ID);
  assert.ok(t, 'registered');
  assert.equal(t.title, 'Coverage');
  assert.deepEqual(t.sizes, ['2x1', '2x2']);
  assert.equal(t.defaultSize, '2x1');
  assert.equal(t.multi, false);
  assert.equal(t.quiet, false);
  ctx.setDeskContext({ collectRole: 'writer' });
  assert.match(t.headActions({}, {}, null), /data-action="route"[^>]*data-route="connections"[\s\S]*Open Connections ›/);
  ctx.setDeskContext({ collectRole: 'reader' });
  assert.equal(t.headActions({}, {}, null), '');
  ctx.resetDeskContextForTest();
});

test('imports are left out of the grid and the counts', async () => {
  const { coverageGrid } = await mods();
  const g = coverageGrid({ coverageByArtist: [{ artistId: 'a', artistName: 'A', chips: [chip('instagram', 'current', { ageDays: 1 }), { platform: null, name: 'Imported files', grade: 'current', lane: 'import', accounts: 1 }] }] });
  assert.deepEqual(g.platforms, ['instagram']);
  assert.deepEqual(g.rows[0].counts, { current: 1, needs: 0, stopped: 0 });
});

test('the adapter carries the queue’s skipped entries per artist and platform, with their words', async () => {
  const A = await import(url('adapters/today-brief-adapter.js'));
  const queue = { items: [
    { key: 'tiktok:account', skipped: { reason: 'Skipped for this release cycle.' }, action: { params: { capture: { platform: 'tiktok' } } }, artists: [{ accountId: 'a', name: 'Juniper Vale' }] },
    { key: 'spotify:account', skipped: true, reason: 'You chose to skip Spotify.', artists: [{ accountId: 'b', name: 'Elias Thorne' }] },
    { key: 'youtube:account', tier: 'overdue', artists: [{ accountId: 'a', name: 'Juniper Vale' }] },
  ] };
  assert.deepEqual(A.coverageSkippedFrom(queue), [
    { artistId: 'a', platform: 'tiktok', words: 'Skipped for this release cycle.' },
    { artistId: 'b', platform: 'spotify', words: 'You chose to skip Spotify.' },
  ]);
  assert.deepEqual(A.coverageSkippedFrom(null), []);
});

// ── T7 review fix wave: I3, M1, M3 ───────────────────────────────────────────

const FAILED_VM = {
  coverageByArtist: [
    { artistId: 'b', artistName: 'Elias Thorne', chips: [chip('instagram', 'current', { ageDays: 1 })] },
  ],
  errors: [{ artistId: 'a', artistName: 'Juniper <b>Vale</b>', reason: 'read_failed' }],
  missing: [],
};

test('one artist chosen whose read failed: Coverage says it could not be read, never "No sources yet."', async () => {
  const { board, ctx, COVERAGE_ID, coverageGrid, deskCoverageRender } = await mods();
  const html = deskCoverageRender(coverageGrid(FAILED_VM, { artistId: 'a' }));
  assert.match(html, /Coverage could not be read for Juniper &lt;b&gt;Vale&lt;\/b&gt;\./);
  assert.doesNotMatch(html, /No sources yet\./);
  assert.doesNotMatch(html, /<b>Vale/);
  // and through the template, from the brief on the desk context
  ctx.setDeskContext({ brief: FAILED_VM, activeArtistId: 'a', collectRole: 'writer' });
  try {
    const body = board.getWidget(COVERAGE_ID).render({}, { size: '2x1' });
    assert.match(body, /Coverage could not be read for Juniper &lt;b&gt;Vale&lt;\/b&gt;\./);
    assert.doesNotMatch(body, /No sources yet\./);
  } finally { ctx.resetDeskContextForTest(); }
});

test('All artists: the failed artist gets a row that says so, and the rows read stay', async () => {
  const { board, ctx, COVERAGE_ID, coverageGrid, deskCoverageRender } = await mods();
  const html = deskCoverageRender(coverageGrid(FAILED_VM));
  assert.match(html, /class="desk-cov-row"[\s\S]*Elias Thorne/);
  const failedRow = /<tr class="desk-cov-row desk-cov-row--failed"[\s\S]*?<\/tr>/.exec(html);
  assert.ok(failedRow, 'a row for the artist whose read failed');
  assert.match(failedRow[0], /Coverage could not be read for Juniper &lt;b&gt;Vale&lt;\/b&gt;\./);
  assert.doesNotMatch(failedRow[0], /data-age=/, 'no meter in a row that was not read');
  ctx.setDeskContext({ brief: FAILED_VM, activeArtistId: null, collectRole: 'writer' });
  try {
    const body = board.getWidget(COVERAGE_ID).render({}, { size: '2x1' });
    assert.match(body, /Elias Thorne/);
    assert.match(body, /Coverage could not be read for Juniper &lt;b&gt;Vale&lt;\/b&gt;\./);
  } finally { ctx.resetDeskContextForTest(); }
  // every read failed: a sentence per artist, never "No sources yet."
  const none = deskCoverageRender(coverageGrid({ coverageByArtist: [], errors: FAILED_VM.errors.concat([{ artistId: 'b', artistName: 'Elias Thorne' }]), missing: [] }));
  assert.match(none, /Coverage could not be read for Juniper &lt;b&gt;Vale&lt;\/b&gt;\./);
  assert.match(none, /Coverage could not be read for Elias Thorne\./);
  assert.doesNotMatch(none, /No sources yet\./);
});

test('a cell with several sources takes the state that most needs a capture', async () => {
  const { coverageGrid } = await mods();
  const g = coverageGrid({ coverageByArtist: [{ artistId: 'a', artistName: 'Juniper Vale', chips: [
    chip('spotify', 'current', { ageDays: 1 }), chip('spotify', 'missing'), chip('instagram', 'incomplete', { ageDays: 10 }), chip('instagram', 'current', { ageDays: 2 }),
  ] }] });
  assert.equal(g.rows[0].cells.spotify.state, 'never');
  assert.equal(g.rows[0].cells.instagram.state, 'due');
});

test('the missing line compares artists and never adds them', async () => {
  const { coverageGrid, deskCoverageRender } = await mods();
  const vm = { coverageByArtist: [
    { artistId: 'a', artistName: 'Juniper Vale', chips: [chip('tiktok', 'missing'), chip('spotify', 'incomplete', { ageDays: 10 })] },
    { artistId: 'b', artistName: 'Elias Thorne', chips: [chip('tiktok', 'missing'), chip('youtube', 'missing'), chip('spotify', 'incomplete', { ageDays: 10 })] },
  ], missing: [] };
  const g = coverageGrid(vm);
  assert.equal(g.missingLine.words, '1 source never captured for Juniper Vale, 2 for Elias Thorne');
  const line = /<p class="desk-cov-missing">[\s\S]*?<\/p>/.exec(deskCoverageRender(g))[0];
  assert.doesNotMatch(line, /\b3\b/, 'never the sum of the artists');
});

test('the missing count shows whenever the brief has missing lines, beside the never-captured words', async () => {
  const { deskCoverageRender, coverageGrid } = await mods();
  const line = (n) => ({ kind: 'gap', platform: 'instagram', label: 'Gap ' + n, text: 'x', artistId: 'a', artistName: 'Juniper Vale' });
  const only = { ...VM_NEVER_AND_STALE, missing: [line(1), line(2)] };
  const g = coverageGrid(only, { artistId: 'a' });
  assert.match(g.missingLine.words, /2 things missing/);
  assert.match(g.missingLine.words, /2 sources never captured/, 'the never-captured words stay');
  assert.match(deskCoverageRender(g), /2 things missing[\s\S]*Coverage map ›/);
  const one = coverageGrid({ ...VM_NEVER_AND_STALE, missing: [line(1)] }, { artistId: 'a' });
  assert.match(one.missingLine.words, /1 thing missing/);
  const none = coverageGrid({ coverageByArtist: [{ artistId: 'a', artistName: 'Juniper Vale', chips: [chip('instagram', 'current', { ageDays: 2 })] }], missing: [line(1)] }, { artistId: 'b' });
  assert.equal(none.missingLine, null, 'lines for an artist not shown are not counted');
});
