'use strict';

// 1.7 U9 · drop adapter (.sa-work/UI-17-BUILD-PLAN.md §2 U9).
// Pins: the header "N to add" and the button "Add N" come from the same rows;
// a row with no artist starts unticked and is not counted; drag prediction only
// when every type is known (MI11); every engine refusal code has words; the
// one import door (D18); reader CSV wording (owner override).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const A = () => import(url('adapters/drop-adapter.js'));

const g = (o = {}) => ({
  type: { value: o.type || 'photo', source: o.typeSrc || 'name' },
  account: { value: o.acct === undefined ? 'a1' : o.acct, source: o.acctSrc || 'name' },
  release: { value: o.rel || null, source: 'none' },
  event: { value: o.ev || null, source: 'none' },
  confidence: 0.8,
});
const st = (id, o = {}) => ({ ok: true, queueId: id, path: `/Users/x/${o.name || id}.png`, sniff: { kind: 'png', mime: 'image/png', family: 'image' }, guess: g(o), existing: o.existing || [], willRestore: o.willRestore || null, facts: { width: 3000, height: 3000 }, ...(o.extra || {}) });

test('counts: to-add header figure equals the button count; a no-artist row is unticked and not counted', async () => {
  const { buildRows, counts } = await A();
  const rows = buildRows({
    expand: { files: [], refused: [{ path: '/x/a.zip', code: 'archive', reason: 'r' }], skipped: 1 },
    staged: {
      staged: [st('q1'), st('q2', { acct: null }), st('q3', { existing: [{ id: 'f9', releaseTitle: 'Blue Fields' }] }), st('q4', { willRestore: { itemId: 'f2' } })],
      refused: [{ path: '/x/c.pdf', code: 'contract-suspected', reason: 'r' }, { path: '/x/.DS_Store', code: 'junk', skipped: true }],
    },
    spreadsheets: ['/x/delia.csv'],
    canImport: true,
  });
  const c = counts(rows);
  assert.equal(c.toAdd, 2, 'q1 + q4 (restores); q2 has no artist, q3 is already here');
  assert.equal(rows.find((r) => r.id === 'q2').ticked, false);
  assert.equal(rows.find((r) => r.id === 'q2').status, 'no-artist');
  assert.equal(rows.find((r) => r.id === 'q3').statusLabel, 'Already on Blue Fields');
  assert.equal(rows.find((r) => r.id === 'q4').status, 'restores');
  assert.equal(c.imports, 1);
  assert.equal(c.already, 1);
  assert.equal(c.notAdded, 2);
  assert.equal(c.junk, 2, 'expand skipped + one junk refusal');
  assert.equal(c.dropped, 7);
  // Ticking the no-artist row counts it in both places at once.
  const ticked = rows.map((r) => (r.id === 'q2' ? { ...r, ticked: true } : r));
  assert.equal(counts(ticked).toAdd, 3);
});

test('email attachments are sub-rows, counted apart from the dropped files', async () => {
  const { buildRows, counts } = await A();
  const eml = st('e1', { type: 'email', extra: { email: { from: 'Mark <Allen>', subject: 's' }, children: [{ ...st('c1', { type: 'doc' }), name: 'stage_plot.pdf' }, { name: 'nda.pdf', ok: false, code: 'contract-suspected', reason: 'r' }] } });
  const rows = buildRows({ staged: { staged: [eml], refused: [] } });
  const c = counts(rows);
  assert.equal(c.dropped, 1);
  assert.equal(c.attachments, 2);
  const child = rows.find((r) => r.name === 'nda.pdf');
  assert.equal(child.fix, null, 'an attachment has no path: no Add anyway');
  assert.match(rows[0].sub, /Email · Mark <Allen> · 2 attachments/);
});

test('every refusal code has a plain line; contract is soft (D10) with Add anyway; changed has Retry', async () => {
  const { refusalCopy } = await A();
  for (const code of ['archive', 'not-downloaded', 'audio-video', 'too-big', 'password', 'encrypted', 'changed', 'contract-suspected', 'contract', 'folder', 'symlink', 'empty', 'unreadable', 'not-found', 'app', 'damaged', 'unsupported', 'no-path']) {
    const c = refusalCopy(code, 'why');
    assert.ok(c.line && c.line !== 'Couldn’t be added', code);
  }
  const k = refusalCopy('contract-suspected');
  assert.equal(k.line, 'Looks like a contract');
  assert.equal(k.fix.action, 'drop-add-anyway');
  assert.doesNotMatch(k.tip, /stay out/i);
  assert.equal(refusalCopy('changed').fix.action, 'drop-retry');
});

test('drag prediction: only when every type is known (MI11)', async () => {
  const { dragVM } = await A();
  const v = dragVM(['image/png', 'application/zip', 'audio/wav']);
  assert.equal(v.mode, 'files');
  assert.equal(v.prediction, 'An archive and an audio file won’t be added');
  assert.deepEqual(v.chips.filter((c) => c.on).map((c) => c.label), ['Images']);
  assert.equal(dragVM(['image/png', '', 'application/zip']).prediction, '', 'one unknown type: say nothing');
  assert.equal(dragVM(['text/csv']).mode, 'csv');
  assert.equal(dragVM(['text/csv'], { canImport: false }).title, 'History is imported on the sending Mac');
  assert.match(dragVM(['image/png'], { reader: true }).sub, /files stay on this Mac/);
  assert.equal(dragVM(['image/png'], { targetLabel: 'Blue Fields' }).title, 'Add to Blue Fields');
});

test('reader: a spreadsheet in a drop is a refused row, never an import', async () => {
  const { buildRows } = await A();
  const rows = buildRows({ spreadsheets: ['/x/h.csv'], canImport: false });
  assert.equal(rows[0].kind, 'no');
  assert.equal(rows[0].line, 'History is imported on the sending Mac');
});

test('choices: belongs-to round trip and the add choice', async () => {
  const { decodeBelongs, belongsValue, choiceFor, belongsOptions } = await A();
  assert.deepEqual(decodeBelongs('r:a1:rel9'), { accountId: 'a1', releaseId: 'rel9', eventId: null, ownerScope: 'artist' });
  assert.deepEqual(decodeBelongs('org'), { accountId: null, releaseId: null, eventId: null, ownerScope: 'org' });
  assert.equal(belongsValue({ accountId: 'a1', eventId: 'e1' }), 'e:a1:e1');
  assert.deepEqual(choiceFor({ type: 'flyer', accountId: null, ownerScope: 'org' }), { type: 'flyer', accountId: null, releaseId: null, eventId: null, ownerScope: 'org' });
  const opts = belongsOptions({ accountId: null }, { artists: [{ id: 'a1', name: 'Elias' }], orgName: 'Green Door' });
  assert.equal(opts[0].label, 'Choose an artist');
  assert.ok(opts.some((o) => o.value === 'org' && o.label === 'Shared · Green Door'));
});

test('D18 one import door: reader, known platform export, else history', async () => {
  const { importDoor } = await A();
  assert.equal(importDoor({ canImport: false }).door, 'reader');
  assert.equal(importDoor({ inspect: { ok: true }, csvPreview: { formatId: 'audience-timeline' } }).door, 'platform');
  assert.equal(importDoor({ inspect: { ok: true }, csvPreview: { error: 'unknown' } }).door, 'history');
  assert.equal(importDoor({ inspect: { ok: false, error: 'bad' } }).door, 'error');
});

test('no-space banner never claims a partial add', async () => {
  const { noSpaceVM } = await A();
  const v = noSpaceVM({ needBytes: 64e6, freeBytes: 12e6 });
  assert.equal(v.head, 'Not enough space on this Mac');
  assert.match(v.line, /These need 64\.0 MB and this Mac has 12\.0 MB to spare\. Nothing was half-added\./);
});
