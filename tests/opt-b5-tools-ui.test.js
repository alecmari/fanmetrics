'use strict';

// 1.6 B5 "Tools" renderer: correct-a-number in the About card (writer only,
// escaped, one account/day/column), the reader gate, and the pitch Undo wiring.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ACCT = '11111111-1111-4111-8111-111111111111';

function passport(over = {}) {
  return {
    metric: { kind: 'followers', noun: 'followers', label: 'Followers' },
    whose: { platform: 'instagram', platformKey: 'instagram_2', scope: 'account', handle: '@x', artist: null },
    value: { n: 1200, display: '1,200' },
    period: { kind: 'point' },
    asOf: { dataDate: '2026-09-21', grade: 'fresh' },
    exact: { mark: null },
    compare: null, collector: {}, absent: null, context: null, corrections: [], refresh: null, links: null,
    ...over,
  };
}

test('correctableCell: one account, one day, one stored column', async () => {
  const m = await import('../renderer/social/components/correct-number.js');
  const cell = m.correctableCell(passport(), { artistId: ACCT, artistName: 'A' });
  assert.deepEqual(cell, { accountId: ACCT, platformKey: 'instagram_2', metric: 'followers', subjectDate: '2026-09-21', value: 1200 });
  assert.equal(m.correctableCell(passport(), { artistId: null }), null, 'no artist → none');
  assert.equal(m.correctableCell(passport({ whose: { platformKey: 'instagram', scope: 'artist' } }), { artistId: ACCT }), null, 'never a cross-platform total');
  assert.equal(m.correctableCell(passport({ metric: { kind: 'views' } }), { artistId: ACCT }), null, 'not a stored snapshot column');
  assert.equal(m.correctableCell(passport({ period: { kind: 'window' } }), { artistId: ACCT }), null);
  assert.equal(m.correctableCell(passport({ asOf: {} }), { artistId: ACCT }), null, 'needs a day');
  assert.equal(m.correctableCell(passport({ whose: { platformKey: 'instagram', scope: 'account', artist: 'Other' } }), { artistId: ACCT, artistName: 'A' }), null, 'another artist');
  assert.equal(m.correctableCell(passport({ metric: { kind: 'monthly_listeners' } }), { artistId: ACCT }).metric, 'monthly_listeners');
});

test('About card: writer sees Correct…, the mark and Undo; reader sees none', async () => {
  const { renderAboutCard } = await import('../renderer/social/components/about-card.js');
  const m = await import('../renderer/social/components/correct-number.js');
  const p = passport();
  const cell = m.correctableCell(p, { artistId: ACCT });
  const rows = [{ id: 7, platformKey: 'instagram_2', metric: 'followers', subjectDate: '2026-09-21', originalValue: 1200, correctedValue: 1250, actor: '<b>Boss</b>', reason: 'typo', createdAt: '2026-09-30T10:00:00Z', active: true }];
  const tools = (canWrite, editing = false) => ({
    cell, entries: m.correctionsForCell(rows, cell), active: !!m.activeCorrection(rows, cell), canWrite, editing, artistName: 'A',
  });
  const w = renderAboutCard(p, { tools: tools(true) });
  assert.match(w, /data-action="pp-correct-open"/);
  assert.match(w, /class="pp-corr"/, 'corrected mark');
  assert.match(w, /data-action="pp-correct-undo" data-correction-id="7"/);
  assert.match(w, /was <span class="n">1,200<\/span>/, 'original shown');
  assert.ok(!w.includes('<b>Boss</b>') && w.includes('&lt;b&gt;Boss&lt;/b&gt;'), 'actor escaped');
  const form = renderAboutCard(p, { tools: tools(true, true) });
  assert.match(form, /data-action="pp-correct-save"/);
  assert.ok(!/\son[a-z]+="/i.test(form), 'no inline handlers');
  const r = renderAboutCard(p, { tools: tools(false) });
  assert.ok(!r.includes('pp-correct-open') && !r.includes('pp-correct-undo'), 'reader: no controls');
  assert.match(r, /Corrected by/, 'reader still sees who corrected it');
  assert.equal(renderAboutCard(p, {}).includes('passport:correct'), false, 'no tools → card unchanged');
});

test('reader Mac: every B5 action is an owner-data write', async () => {
  const cr = await import('../renderer/social/state/collect-role.js');
  for (const a of ['pp-correct-open', 'pp-correct-save', 'pp-correct-undo', 'pitch-row-delete']) {
    assert.ok(cr.OWNER_DATA_WRITE_ACTIONS.includes(a), a);
    assert.equal(cr.isRefusedForReader('reader', { dataset: { action: a } }), true, `reader refuses ${a}`);
  }
  assert.equal(cr.canWriteOwnerData({ collectRole: 'reader' }), false);
  assert.equal(cr.canWriteOwnerData({ collectRole: 'writer', editionRole: 'reader' }), false);
});

test('pitch delete offers Undo via restorePitchRows; app wires the About card tools', () => {
  const h = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/music/pitching/handlers.js'), 'utf8');
  assert.match(h, /action: \{ label: 'Undo'/);
  assert.match(h, /restorePitchRows\(\{ undoToken \}\)/);
  assert.ok(!h.includes('cannot be undone from the app'));
  const app = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  assert.match(app, /canWrite: \(\) => canWriteOwnerData\(state\)/);
});
