'use strict';

// fix16 roles-welcome-r2-4 (re-break, FU-APPLY rev 3): an artist this Mac keeps
// refusing (E_EDITION_COLLISION with its own rows, E_EDITION_APPLY, ...) is
// never hidden on the freshness strip behind another artist's fresh capture,
// nor shown as "waiting for the first data". A clash that only waits for
// another artist's next update heals by itself and stays quiet.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const NOW = Date.parse('2026-10-01T12:00:00Z');
const iso = (days) => new Date(NOW - days * 864e5).toISOString();

let A; let S;
test.before(async () => {
  A = await import(R('adapters/edition-sync-adapter.js'));
  S = await import(R('components/freshness-strip.js'));
});

const clash = (collision) => ({ code: 'E_EDITION_COLLISION', message: 'clash', seq: 4, at: iso(0), collision });
function status(parts) {
  return A.normalizeEditionStatus({ role: 'reader', heartbeat: { state: 'ok' }, receiver: { lastCheckAt: iso(0), partitions: parts }, writerLabel: 'Alec' });
}
const applied = { appliedSeq: 3, appliedAt: iso(0.5), asOf: { spotify: iso(0.5) }, lastError: null };

test('r2-4: one artist refused every poll while another is fresh: the strip warns', () => {
  const st = status({ 'artist:a': applied, 'artist:b': { lastCheckAt: iso(0), localPartition: 'artist:loc-b', lastError: clash({ partition: 'artist:b', rows: 3, localRows: 3, waitingFor: [] }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'not_updating');
  assert.equal(f.tone, 'warn');
  assert.match(f.lead, /isn’t updating/);
  assert.match(f.tail, /details in Status/);
  const named = A.deriveFreshness(st, { now: NOW, artistNames: { 'loc-b': 'Delia' } });
  assert.equal(named.lead, 'Delia’s data isn’t updating');
  assert.match(S.renderFreshnessStrip(named), /data-state="not_updating"/);
  // Scoped to the open artist: the fresh one stays quiet, the refused one warns.
  assert.equal(A.deriveFreshness(st, { now: NOW, artistId: 'a' }).state, 'ok');
  assert.equal(A.deriveFreshness(st, { now: NOW, artistId: 'loc-b' }).state, 'not_updating');
  assert.equal(A.statusSyncFrom(st, { now: NOW }).state, 'warn');
});

test('r2-4: nothing applied yet, only refusals: not "waiting for the first data"', () => {
  const st = status({ 'artist:b': { lastCheckAt: iso(0), lastError: { code: 'E_EDITION_APPLY', message: 'x', at: iso(0) } } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'not_updating');
  assert.doesNotMatch(f.lead, /Waiting/);
});

test('r2-4: a clash that only waits for another artist\'s update stays quiet', () => {
  const st = status({ 'artist:a': applied, 'artist:b': { lastCheckAt: iso(0), lastError: clash({ partition: 'artist:b', rows: 1, localRows: 0, waitingFor: ['artist:a'] }) } });
  assert.equal(A.deriveFreshness(st, { now: NOW }).state, 'ok');
});
