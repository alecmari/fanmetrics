'use strict';

// Site-change detector backend (docs/PLAN-SITE-CHANGE-DETECTOR.md): fingerprint
// drift, unplaceable readings, moved endpoints -> health events. Pure and
// offline; the sentinel only ever receives data the capture host already saw.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const S = require('../electron/capture/drift-sentinel.js');
const spotify = require('../electron/capture/shapers/spotify.js');
const { healthFacts } = require('../electron/v2/read-models/presentation/collection/collector-status.js');

const AEV = 'https://generic.wg.spotify.com/audience-engagement-view/v1/artist/fwMxtu3wgFO9TLNHrKIQlc';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'drift-'));
const body = () => ({ streams: { current_period_agg: '1' }, listeners: { current_period_agg: '2' } });

// Feed one "run" through a watcher exactly as the host does: role from the
// shaper's own matcher, JSON as already decoded.
function run(dir, platform, responses, { unmatched = [], diag = {}, sink = [] } = {}) {
  const w = S.createRunWatcher({ dir, platform, accountId: 'acc1', runId: 'r', recordHealthEvent: (e) => { sink.push(e); return { ok: true }; } });
  for (const r of responses) w.matched({ url: r.url, json: r.json || body() }, r.role || spotify.matches(r.url));
  for (const u of unmatched) w.unmatched(u);
  return { res: w.close(diag), sink };
}

const OLD = [
  { url: `${AEV}/stats?from_date=2026-08-30&to_date=2026-09-26` },
  { url: `${AEV}/gender`, json: { genders: [], total: 1 } },
  { url: `${AEV}/gender-by-age`, json: { rows: [] } },
];

test('first sighting establishes the baseline silently and persists it', () => {
  const dir = tmp();
  const { res, sink } = run(dir, 'spotify', OLD, { unmatched: [`${AEV}/brand-new-thing`] });
  assert.deepEqual(res.findings, []);
  assert.equal(sink.length, 0);
  const file = path.join(dir, 'capture-fingerprints.json');
  const b = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(b.platforms.spotify.runs, 1);
  assert.deepEqual(b.platforms.spotify.roles.stats.sigs, ['from_date,to_date']);
  assert.deepEqual(b.platforms.spotify.roles.stats.templates, ['generic.wg.spotify.com/audience-engagement-view/v1/artist/:id/stats']);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('2026-08-30'), 'param values are never stored');
  // a repeat of the same shapes stays silent and loads the persisted baseline
  const again = run(dir, 'spotify', OLD, { unmatched: [`${AEV}/brand-new-thing`] });
  assert.deepEqual(again.res.findings, []);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).platforms.spotify.runs, 2);
});

test('a role first seen on a later run is a baseline, not a finding', () => {
  const dir = tmp();
  run(dir, 'spotify', [OLD[0]]);
  const { res } = run(dir, 'spotify', [OLD[0], { url: `${AEV}/locations`, json: { countries: [] } }]);
  assert.deepEqual(res.findings, []);
});

test('real Spotify 2026-09-28 shapes: named windows become a params-changed finding', () => {
  const dir = tmp();
  run(dir, 'spotify', OLD);
  const { res, sink } = run(dir, 'spotify', [
    { url: `${AEV}/stats?time_filter.type=LAST_7_DAYS` },
    { url: `${AEV}/stats?time_filter.type=LAST_12_MONTHS` },
    { url: `${AEV}/stats?from_date=2026-08-30&to_date=2026-09-26` },
    OLD[1], OLD[2],
  ]);
  const f = res.findings.find((x) => x.kind === 'params-changed');
  assert.ok(f, JSON.stringify(res.findings));
  assert.equal(f.role, 'stats');
  assert.equal(f.platform, 'spotify');
  assert.deepEqual(f.added, ['time_filter.type']);
  assert.match(f.message, /Spotify changed how audience stats are requested/);
  assert.equal(sink.length, 1);
  assert.equal(sink[0].source, 'capture-drift');
  assert.equal(sink[0].platformKey, 'spotify');
  assert.equal(sink[0].accountId, 'acc1');
  assert.equal(sink[0].detail.findings[0].role, 'stats');
  // the new shape is adopted, so the next identical run is quiet
  const next = run(dir, 'spotify', [{ url: `${AEV}/stats?time_filter.type=LAST_7_DAYS` }, OLD[1], OLD[2]]);
  assert.deepEqual(next.res.findings, []);
});

test('unplaceable reading: shaper unknown-window promoted with role and offending param names', () => {
  const dir = tmp();
  run(dir, 'spotify', OLD);
  const state = spotify.createState();
  const url = `${AEV}/stats?time_filter.type=SINCE_2015`;
  const shaped = spotify.shape({ url, json: body() }, state);
  assert.deepEqual(shaped.degraded, ['unknown-window']);
  const { res } = run(dir, 'spotify', [{ url }, OLD[1], OLD[2]], {
    diag: { unknownWindows: state._unknownWindows, parseIssues: state._parseIssues, degradedReasons: shaped.degraded },
  });
  const f = res.findings.find((x) => x.kind === 'unplaceable-reading');
  assert.ok(f);
  assert.equal(f.role, 'stats');
  assert.deepEqual(f.params, ['time_filter.type']);
  assert.match(f.message, /weren't saved/);
  assert.equal(res.findings.filter((x) => x.role === 'stats').length, 1, 'params-changed is absorbed, not doubled');
});

test('unplaceable reading: _parseIssues become findings', () => {
  const dir = tmp();
  run(dir, 'spotify', OLD);
  const { res } = run(dir, 'spotify', OLD, { diag: { parseIssues: [{ type: 'spotify_song_geo_unrecognised', part: 'x' }] } });
  assert.equal(res.findings.length, 1);
  assert.equal(res.findings[0].kind, 'unplaceable-reading');
  assert.match(res.findings[0].message, /spotify song geo unrecognised/);
});

test('missing key: parser-relied top-level key gone', () => {
  const dir = tmp();
  run(dir, 'spotify', OLD);
  const { res } = run(dir, 'spotify', [{ url: OLD[0].url, json: { listeners: { current_period_agg: '2' } } }, OLD[1], OLD[2]]);
  const f = res.findings.find((x) => x.kind === 'keys-missing');
  assert.ok(f);
  assert.deepEqual(f.keys, ['streams']);
  // learned keys (no hard-coded list): present in every earlier run of the role
  const dir2 = tmp();
  run(dir2, 'spotify', OLD);
  run(dir2, 'spotify', OLD);
  const r2 = run(dir2, 'spotify', [OLD[0], OLD[1], { url: OLD[2].url, json: { other: 1 } }]);
  assert.ok(r2.res.findings.some((x) => x.kind === 'keys-missing' && x.role === 'gender-by-age' && x.keys.includes('rows')));
});

test('sibling endpoint: unseen unmatched URL under a matched family is a possible moved endpoint', () => {
  const dir = tmp();
  run(dir, 'spotify', OLD);
  const { res } = run(dir, 'spotify', OLD, { unmatched: [
    `${AEV}/stats-v2?x=1`,
    'https://generic.wg.spotify.com/some-other-service/v1/things',
    'https://artists.spotify.com/static/app.js',
  ] });
  const moved = res.findings.filter((x) => x.kind === 'moved-endpoint');
  assert.equal(moved.length, 1);
  assert.match(moved[0].template, /audience-engagement-view\/v1\/artist\/:id\/stats-v2$/);
  assert.match(moved[0].message, /may have moved an endpoint/);
  // it is recorded as known afterwards, so it does not repeat
  const again = run(dir, 'spotify', OLD, { unmatched: [`${AEV}/stats-v2`] });
  assert.deepEqual(again.res.findings, []);
});

test('visited-but-unsatisfied: a role that always co-loaded with a seen role never arrived', () => {
  const dir = tmp();
  run(dir, 'spotify', OLD);
  run(dir, 'spotify', OLD);
  const { res } = run(dir, 'spotify', [OLD[0], OLD[1]]); // gender loaded, gender-by-age did not
  const f = res.findings.find((x) => x.kind === 'role-unsatisfied');
  assert.ok(f);
  assert.equal(f.role, 'gender-by-age');
  // an optional tab simply skipped is NOT flagged: stats appeared without gender before
  const d2 = tmp();
  run(d2, 'spotify', [OLD[0]]);
  run(d2, 'spotify', OLD);
  const skip = run(d2, 'spotify', [OLD[0]]);
  assert.deepEqual(skip.res.findings, []);
});

test('endpoint templates and param names: ids collapse, values are never read', () => {
  assert.equal(S.endpointTemplate(`${AEV}/stats?from_date=1`), 'generic.wg.spotify.com/audience-engagement-view/v1/artist/:id/stats');
  assert.deepEqual(S.paramNames(`${AEV}/stats?b=1&a=2&a=3`), ['a', 'b']);
  assert.deepEqual(S.topLevelKeys({ z: 1, a: 2 }), ['a', 'z']);
  assert.deepEqual(S.topLevelKeys([1]), []);
});

test('recording: one health event per run carrying every finding; no findings, no event', () => {
  const sink = [];
  assert.equal(S.recordFindings([], { recordHealthEvent: (e) => sink.push(e) }), null);
  S.recordFindings([
    { platform: 'spotify', kind: 'params-changed', role: 'stats', message: 'Spotify changed how 7-day stats are requested — those numbers weren\'t saved' },
    { platform: 'spotify', kind: 'keys-missing', role: 'gender', message: 'b' },
  ], { accountId: 'a', platform: 'spotify', runId: 'r1', recordHealthEvent: (e) => sink.push(e) });
  assert.equal(sink.length, 1);
  assert.equal(sink[0].source, 'capture-drift');
  assert.equal(sink[0].errorCode, 'E_CAPTURE_FORMAT_DRIFT');
  assert.match(sink[0].message, /\(\+1 more change\)$/);
  assert.equal(sink[0].detail.findings.length, 2);
});

test('collector-status healthFacts exposes capture-drift events as siteChanges', () => {
  const facts = {
    runs: [], warnings: [],
    healthEvents: [{
      id: 'he_1', occurred_at: '2026-09-29T12:00:00.000Z', source: 'capture-drift', error_code: 'E_CAPTURE_FORMAT_DRIFT',
      platform_key: 'spotify', message: 'Spotify changed how 7-day stats are requested',
      detail_json: JSON.stringify({ kind: 'params-changed', runId: 'r1', findings: [{ kind: 'params-changed', role: 'stats', message: 'm' }] }),
      acknowledged_at: null,
    }],
  };
  const h = healthFacts(facts, { now: Date.parse('2026-09-30T00:00:00Z') });
  assert.equal(h.siteChanges.length, 1);
  assert.equal(h.siteChanges[0].platformKey, 'spotify');
  assert.equal(h.siteChanges[0].state, 'open');
  assert.deepEqual(h.siteChanges[0].findings, [{ kind: 'params-changed', role: 'stats', message: 'm' }]);
  assert.equal(h.attention.count, 1);
  assert.equal(h.standing.length, 0);
  assert.deepEqual(healthFacts({ runs: [], warnings: [], healthEvents: [] }, {}).siteChanges, []);
});

test('no request is ever issued: no network modules, and network globals throw if touched', () => {
  const src = fs.readFileSync(require.resolve('../electron/capture/drift-sentinel.js'), 'utf8');
  assert.ok(!/require\(['"](?:https?|net|tls|dgram|dns|electron|child_process|node:https?|node:net)['"]\)/.test(src));
  assert.ok(!/\b(fetch|XMLHttpRequest|WebSocket|webContents|loadURL|debugger)\b/.test(src.replace(/\/\/.*$/gm, '')));
  const realFetch = global.fetch;
  const http = require('http');
  const https = require('https');
  const origReq = [http.request, https.request, http.get, https.get];
  const boom = () => { throw new Error('network touched'); };
  global.fetch = boom; http.request = boom; https.request = boom; http.get = boom; https.get = boom;
  try {
    const dir = tmp();
    run(dir, 'spotify', OLD);
    const { res } = run(dir, 'spotify', [{ url: `${AEV}/stats?time_filter.type=LAST_7_DAYS` }], { unmatched: [`${AEV}/zzz`] });
    assert.ok(Array.isArray(res.findings));
  } finally {
    global.fetch = realFetch;
    [http.request, https.request, http.get, https.get] = origReq;
  }
});

test('a corrupt baseline file is ignored, never thrown on', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'capture-fingerprints.json'), '{nope');
  const { res } = run(dir, 'spotify', OLD);
  assert.deepEqual(res.findings, []);
});
