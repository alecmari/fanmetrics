'use strict';

// optimize-16 · FIX-LOOP A (2026-09-24) — journal notes on release charts.
//
// Charts PEEK the journal-marker cache at render time; Music's loader PRIMED it
// fire-and-forget, so notes only appeared after some unrelated later repaint.
// primeReleaseJournalMarkers repaints ONCE when the prime lands with markers
// the chart has not drawn — and never after the reader has moved on.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

async function mods() {
  const src = await import(url('components/chart-marker-sources.js'));
  const h = await import(url('screens/music/handlers.js'));
  return { src, h };
}

function stateFor(over = {}) {
  let renders = 0;
  const state = {
    route: 'music', activeArtistId: 'acc-1', currentReleaseId: 'rel-1', releaseDetailPage: { id: 'rel-1' },
    _render() { renders += 1; },
    ...over,
  };
  return { state, renders: () => renders };
}

test('a prime that lands with notes repaints exactly once', async () => {
  const { src, h } = await mods();
  src.setJournalMarkerSource(async () => [{ date: '2026-08-20', text: 'Playlist add' }]);
  const { state, renders } = stateFor();
  assert.equal(await h.primeReleaseJournalMarkers(state, 'acc-1', 'rel-1'), true);
  assert.equal(renders(), 1);
  // A second prime with the same notes: the chart already drew them from the cache.
  assert.equal(await h.primeReleaseJournalMarkers(state, 'acc-1', 'rel-1'), false);
  assert.equal(renders(), 1, 'no repaint when nothing new arrived');
  src.setJournalMarkerSource(null);
});

test('no notes → no repaint', async () => {
  const { src, h } = await mods();
  src.setJournalMarkerSource(async () => []);
  const { state, renders } = stateFor();
  assert.equal(await h.primeReleaseJournalMarkers(state, 'acc-1', 'rel-1'), false);
  assert.equal(renders(), 0);
  src.setJournalMarkerSource(null);
});

test('navigated away, switched artist or release while the prime was in flight → no repaint', async () => {
  const { src, h } = await mods();
  for (const move of [
    (s) => { s.route = 'today'; },
    (s) => { s.activeArtistId = 'acc-2'; },
    (s) => { s.currentReleaseId = 'rel-9'; },
    (s) => { s.releaseDetailPage = null; },
  ]) {
    let release;
    src.setJournalMarkerSource(() => new Promise((r) => { release = r; }));
    const { state, renders } = stateFor();
    const p = h.primeReleaseJournalMarkers(state, 'acc-1', 'rel-1');
    move(state);
    release([{ date: '2026-08-20', text: 'note' }]);
    assert.equal(await p, false);
    assert.equal(renders(), 0);
  }
  src.setJournalMarkerSource(null);
});

test('a failed journal read never throws and never repaints', async () => {
  const { src, h } = await mods();
  src.setJournalMarkerSource(async () => { throw new Error('down'); });
  const { state, renders } = stateFor();
  assert.equal(await h.primeReleaseJournalMarkers(state, 'acc-1', 'rel-1'), false);
  assert.equal(renders(), 0);
  src.setJournalMarkerSource(null);
});
