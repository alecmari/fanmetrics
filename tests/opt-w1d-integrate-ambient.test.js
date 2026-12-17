'use strict';

// optimize-16 · wave 1d · integration (u1d) — G-AMB END TO END (2026-09-25).
// DESIGN-1.6 §2.3 source precedence, wired at ROUTE level in app.js:
//   (1) the release page → that release's cover wells (cover:wells, keyed by
//       RELEASE id, envelope unwrapped by coverWellsBridge);
//   (2) artist screens → the artist's STABLE identity pair (latest released
//       and measurable release, chosen once and stored);
//   (3) org screens → org wells.
// Hue hygiene is checked on a REAL cover: the wells below are the live
// cover:wells answer for Elias Thorne's "September (feat. Ava Lindqvist)"
// (release 5ce9af19…), read from the running app on the cloned profile on
// 2026-09-25 (SP/builds/u1d-integrate/live-wells.json) — data, not typed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

const SEPTEMBER = {
  ok: true, releaseId: '5ce9af19-eb95-4ba3-80e0-887391e9671d', key: 'a5303132b8de57521285130d13c00c456bb12b8b', reason: null,
  wells: [{ h: 26.3, c: 0.104, share: 0.31 }, { h: 83.1, c: 0.103, share: 0.16 }],
  candidates: [
    { h: 26.3, c: 0.104, share: 0.31 }, { h: 83.1, c: 0.103, share: 0.16 }, { h: 35.7, c: 0.101, share: 0.29 },
    { h: 54.7, c: 0.08, share: 0.1 }, { h: 67.2, c: 0.074, share: 0.06 }, { h: 9.7, c: 0.062, share: 0.02 },
    { h: 333.9, c: 0.092, share: 0.02 }, { h: 92.1, c: 0.086, share: 0.02 },
  ],
};

test('route → subject: release page = cover, artist screens = identity pair, org screens = org', async () => {
  const { ambientSubjectFor } = await import(url('components/ambient.js'));
  assert.deepEqual(ambientSubjectFor({ route: 'music', musicSection: 'release', currentReleaseId: 'r1', activeArtistId: 'a1' }),
    { kind: 'release', key: 'release:r1', releaseId: 'r1' });
  assert.deepEqual(ambientSubjectFor({ route: 'music', musicSection: 'catalog', currentReleaseId: 'r1', activeArtistId: 'a1' }),
    { kind: 'artist', key: 'artist:a1', artistId: 'a1' });
  for (const r of ['today', 'content', 'explore']) assert.equal(ambientSubjectFor({ route: r, activeArtistId: 'a1' }).kind, 'artist');
  for (const r of ['settings', 'connections', 'roster', 'onboarding']) assert.equal(ambientSubjectFor({ route: r, activeArtistId: 'a1' }).kind, 'org');
  assert.equal(ambientSubjectFor({ route: 'today', activeArtistId: null }).kind, 'org');
});

test('hue hygiene on a REAL cover (Dusk): the olive well is replaced, the well near --bad is capped, the non-olive leads', async () => {
  const a = await import(url('components/ambient.js'));
  globalThis.window = { api: { cover: { wells: async () => SEPTEMBER } } };
  try {
    const list = await a.coverWellsBridge()(SEPTEMBER.releaseId);
    assert.deepEqual(list, SEPTEMBER.candidates, 'two wells → the full candidate list for the resolver');
    const dark = a.resolveAmbientWells(list, { dark: true, signalHues: { good: 163, warn: 74, bad: 25 } });
    assert.equal(dark.h1, 333.9, 'h1 is the higher-chroma, non-olive well');
    assert.equal(dark.h2, 26.3);
    assert.equal(dark.c2, 0.06, 'within ±20° of --bad: capped at .06');
    assert.ok(!a.isOliveHue(dark.h1) && !a.isOliveHue(dark.h2), 'no olive well survives in Dusk');
    assert.ok(a.hueDistance(dark.h1, dark.h2) >= 45, 'the replacement is at least 45° from the other well');
    assert.deepEqual(dark.notes, ['olive well 2 replaced', 'well 1 near a signal hue']);
    // Daylight has no olive rule; the signal caps still apply.
    const light = a.resolveAmbientWells(list, { dark: false, signalHues: { good: 163, warn: 74, bad: 25 } });
    assert.ok(light.c1 <= 0.06 && light.c2 <= 0.06);
  } finally { delete globalThis.window; }
});

test('identity pair: candidates are released, artworked, un-twinned; capture span is conservative; stored once', async () => {
  const a = await import(url('components/ambient.js'));
  const rel = (id, title, d, art = 'x') => ({ id, title, releaseDate: d + 'T00:00:00Z', artworkUrl: art });
  const list = a.identityCandidates([
    rel('blue', 'Blue Fields', '2026-11-13'),
    rel('sept', 'September (feat. Ava Lindqvist)', '2026-05-08'),
    rel('sept1', 'September (feat. Ava Lindqvist) - Single', '2026-05-08'),
    rel('iwyb', 'Come Around Again', '2026-02-27'),
    rel('noart', 'No Art', '2026-03-01', null),
    rel('eob', 'Middle of Nowhere', '2026-01-16'),
    rel('ctm', 'Paper Lanterns', '2025-12-05'),
    rel('gl', 'Amber Signal', '2025-09-19'),
  ], '2026-09-25');
  assert.deepEqual(list.map((r) => r.id), ['sept', 'iwyb', 'eob', 'ctm'], 'upcoming, twins and art-less rows are skipped; capped at 4');
  assert.deepEqual(a.captureSpan([{ week: '2026-09-21', measured: true }, { week: '2026-05-10', measured: true }, { week: '2026-05-03', measured: false }]),
    { earliestCaptureDate: '2026-05-10', latestCaptureDate: '2026-09-21' });
  assert.deepEqual(a.captureSpan(null), { earliestCaptureDate: null, latestCaptureDate: null });
  // The resolver picks September for Elias (§2.3's own example) from these spans.
  const { resolveLatestMeasurableRelease } = await import(url('adapters/_shared/release-resolver.js'));
  const pick = resolveLatestMeasurableRelease([
    { id: 'sept', releaseDate: '2026-05-08T00:00:00Z', earliestCaptureDate: '2026-05-10', latestCaptureDate: '2026-09-21' },
    { id: 'iwyb', releaseDate: '2026-02-27T00:00:00Z', earliestCaptureDate: '2026-03-08', latestCaptureDate: '2026-09-21' },
  ], { asOf: '2026-09-25' });
  assert.equal(pick.id, 'sept');
  // Delia Marsh: every release predates its captures → none measurable → org wells.
  assert.equal(resolveLatestMeasurableRelease([{ id: 'k', releaseDate: '2022-11-04', earliestCaptureDate: '2026-05-31', latestCaptureDate: '2026-09-24' }], { asOf: '2026-09-25' }), null);
  // Storage: a per-Mac record; null release is kept (no re-read).
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  try {
    assert.equal(a.loadIdentityPair('max'), undefined, 'never chosen');
    a.saveIdentityPair('max', { releaseId: 'sept', wells: SEPTEMBER.candidates, at: '2026-09-25' });
    a.saveIdentityPair('kit', { releaseId: null, wells: null, at: '2026-09-25' });
    assert.equal(a.loadIdentityPair('max').releaseId, 'sept');
    assert.equal(a.loadIdentityPair('max').wells.length, 8);
    assert.deepEqual(a.loadIdentityPair('kit'), { releaseId: null, wells: null, at: '2026-09-25' });
  } finally { delete globalThis.localStorage; }
});

test('app.js wires the subject at ROUTE level after every paint; stale answers are dropped', () => {
  const app = read('app.js');
  assert.match(app, /_syncAmbientForRoute\(\);\s*_booted = true;/);
  const fn = app.slice(app.indexOf('function _syncAmbientForRoute()'));
  assert.match(fn, /ambientSubjectFor\(\{\s*route: state\.route,\s*musicSection: state\.musicSection,\s*currentReleaseId: state\.currentReleaseId,\s*activeArtistId: state\.activeArtistId,/);
  assert.match(fn, /if \(!_ambientWanted \|\| _ambientWanted\.key !== want\.key\) return; \/\/ the route moved on/);
  const id = app.slice(app.indexOf('async function _identityWells('), app.indexOf('function _syncAmbientForRoute()'));
  assert.match(id, /resolveLatestMeasurableRelease\(rows, \{ asOf \}\)/);
  assert.match(id, /saveIdentityPair\(artistId, \{ releaseId: null, wells: null, at: asOf \}\)/);
  const amb = read('components/ambient.js');
  assert.doesNotMatch(amb.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), /media\.coverWells|coverWells\(/, 'the retired media.coverWells probe is gone');
});
