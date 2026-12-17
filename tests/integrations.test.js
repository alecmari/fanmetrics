'use strict';

// Keyless integrations (§2 Track D): ICS calendar build, Odesli smart-link parse +
// fetch, MusicBrainz ISRC parse + rate-limited fetch (UA + serial queue), and the
// payload_json merge write-path. No real network — fetch is injected.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'integrations-'));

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

const { buildReleaseCalendar } = require('../electron/v2/integrations/ical');
const { parseOdesliResponse, fetchOdesliLinks } = require('../electron/v2/integrations/odesli');
const { parseMusicBrainzIsrc, lookupIsrc, MB_USER_AGENT } = require('../electron/v2/integrations/musicbrainz');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { mergeReleasePayload } = require('../electron/v2/write-models/releases');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── ICS ──────────────────────────────────────────────────────────────────────
test('ICS: one VEVENT per DATED release; null-date releases skipped', () => {
  const ics = buildReleaseCalendar([
    { id: 'r1', title: 'Waterfall', releaseType: 'single', releaseDate: '2026-03-01', sources: ['spotify', 'applemusic'] },
    { id: 'r2', title: 'No Date', releaseType: 'single', releaseDate: null },
    { id: 'r3', title: 'Album X', releaseType: 'album', releaseDate: '2026-04-15' },
  ], { artistName: 'Elias Thorne III', now: '2026-06-22T12:34:56.000Z' });

  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'), 'starts with VCALENDAR');
  assert.ok(ics.trimEnd().endsWith('END:VCALENDAR'), 'ends with VCALENDAR');
  const events = ics.split('BEGIN:VEVENT').length - 1;
  assert.equal(events, 2, 'two dated releases → two VEVENTs (null-date skipped)');
  assert.ok(ics.includes('\r\n'), 'CRLF line endings');
});

test('ICS: all-day dates are TZ-safe; DTEND is the exclusive next day', () => {
  const ics = buildReleaseCalendar([{ id: 'r1', title: 'X', releaseType: 'single', releaseDate: '2026-03-01' }], { now: '2026-06-22T00:00:00.000Z' });
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20260301'), 'DTSTART = release date compacted, no off-by-one');
  assert.ok(ics.includes('DTEND;VALUE=DATE:20260302'), 'DTEND = next day (exclusive all-day end)');
  assert.ok(ics.includes('TRIGGER:-P7D'), '7-day-before VALARM');
  assert.ok(ics.includes('DTSTAMP:20260622T000000Z'), 'DTSTAMP from now, UTC compact');
});

test('ICS: RFC 5545 TEXT escaping (comma in the title)', () => {
  const ics = buildReleaseCalendar([{ id: 'r1', title: 'Hello, World', releaseType: 'single', releaseDate: '2026-03-01' }], {});
  assert.ok(ics.includes('Hello\\, World'), 'comma escaped in SUMMARY');
});

// ── Odesli ─────────────────────────────────────────────────────────────────
test('Odesli: parse keeps pageUrl + flattens linksByPlatform, tolerating bad entries', () => {
  const parsed = parseOdesliResponse({
    pageUrl: 'https://song.link/s/abc',
    linksByPlatform: {
      spotify: { url: 'https://open.spotify.com/track/x' },
      appleMusic: { url: 'https://music.apple.com/y' },
      broken: {},            // no url → skipped
      alsoBad: { url: 42 },  // non-string url → skipped
    },
  });
  assert.equal(parsed.pageUrl, 'https://song.link/s/abc');
  assert.deepEqual(parsed.linksByPlatform, {
    spotify: 'https://open.spotify.com/track/x',
    appleMusic: 'https://music.apple.com/y',
  });
});

test('Odesli: parse tolerates a missing body entirely', () => {
  assert.deepEqual(parseOdesliResponse(null), { pageUrl: null, linksByPlatform: {} });
  assert.deepEqual(parseOdesliResponse({}), { pageUrl: null, linksByPlatform: {} });
});

test('Odesli fetch: injected fetch → ok result; bad URL guarded; HTTP error surfaced', async () => {
  const fakeOk = async () => ({ ok: true, status: 200, json: async () => ({ pageUrl: 'p', linksByPlatform: { spotify: { url: 'u' } } }) });
  const okRes = await fetchOdesliLinks('https://open.spotify.com/track/x', { fetchImpl: fakeOk });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.pageUrl, 'p');

  assert.ok((await fetchOdesliLinks('', { fetchImpl: fakeOk })).error, 'empty url → error');

  const fake404 = async () => ({ ok: false, status: 404 });
  assert.ok((await fetchOdesliLinks('https://x', { fetchImpl: fake404 })).error, 'HTTP 404 → error, not throw');
});

// ── MusicBrainz ──────────────────────────────────────────────────────────────
test('MusicBrainz: parse the documented ISRC response shape', () => {
  const parsed = parseMusicBrainzIsrc({
    isrc: 'JPB600601201',
    recordings: [{
      id: 'mbid-rec-1', title: 'Track Title',
      releases: [{ id: 'rel-mbid', title: 'Album', date: '2006-01-01', country: 'JP', 'label-info': [{ label: { id: 'l', name: 'Label Name' } }] }],
    }],
  });
  assert.deepEqual(parsed, { mbid: 'mbid-rec-1', label: 'Label Name', country: 'JP', title: 'Track Title', date: '2006-01-01' });
});

test('MusicBrainz: parse tolerates missing releases / label-info / body', () => {
  assert.deepEqual(parseMusicBrainzIsrc({ recordings: [{ id: 'm', title: 't', releases: [] }] }),
    { mbid: 'm', label: null, country: null, title: 't', date: null });
  assert.deepEqual(parseMusicBrainzIsrc({}), { mbid: null, label: null, country: null, title: null, date: null });
});

test('MusicBrainz fetch: sets the mandatory User-Agent header', async () => {
  let seenOptions = null;
  const fake = async (url, options) => { seenOptions = options; return { ok: true, status: 200, json: async () => ({ recordings: [{ id: 'm', releases: [] }] }) }; };
  const res = await lookupIsrc('JPB600601201', { fetchImpl: fake, minGapMs: 1 });
  assert.equal(res.ok, true);
  assert.ok(seenOptions && seenOptions.headers, 'headers passed');
  assert.equal(seenOptions.headers['User-Agent'], MB_USER_AGENT, 'mandatory UA set');
});

test('MusicBrainz fetch: the serial queue spaces consecutive requests by >= minGapMs', async () => {
  const starts = [];
  const fake = async () => { starts.push(Date.now()); return { ok: true, status: 200, json: async () => ({ recordings: [] }) }; };
  const GAP = 60;
  await Promise.all([
    lookupIsrc('A', { fetchImpl: fake, minGapMs: GAP }),
    lookupIsrc('B', { fetchImpl: fake, minGapMs: GAP }),
    lookupIsrc('C', { fetchImpl: fake, minGapMs: GAP }),
  ]);
  assert.equal(starts.length, 3, 'all three ran');
  // Consecutive starts are spaced (allow scheduler slack below the nominal gap).
  assert.ok(starts[1] - starts[0] >= GAP - 15, `gap 1→2 ${starts[1] - starts[0]}ms`);
  assert.ok(starts[2] - starts[1] >= GAP - 15, `gap 2→3 ${starts[2] - starts[1]}ms`);
});

test('MusicBrainz fetch: no ISRC → honest error (no request)', async () => {
  let called = false;
  const fake = async () => { called = true; return { ok: true, json: async () => ({}) }; };
  const res = await lookupIsrc('', { fetchImpl: fake });
  assert.ok(res.error);
  assert.equal(called, false, 'no fetch attempted without an ISRC');
});

// ── payload_json merge (the write-path both enrich handlers use) ─────────────
test('mergeReleasePayload: merges top-level keys, preserving existing ones', () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'merge.sqlite'));
  const db = getDb();
  const A = 'aaaaaaaa-0000-0000-0000-00000000int1';
  const R = 'rrrrrrrr-0000-0000-0000-00000000int1';
  const NOW = '2026-06-01T00:00:00Z';
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)').run(A, 'Artist', null, NOW, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,'single','2026-03-01',?, ?, ?, ?)`).run(R, A, 'Song', `title:${R}`, '{"artworkUrl":"art"}', NOW, NOW);

  const r1 = mergeReleasePayload({ accountId: A, releaseId: R, patch: { odesli: { pageUrl: 'p', linksByPlatform: { spotify: 'u' } } } });
  assert.equal(r1.ok, true);
  let payload = JSON.parse(db.prepare('SELECT payload_json FROM releases WHERE id=?').get(R).payload_json);
  assert.equal(payload.artworkUrl, 'art', 'existing key preserved');
  assert.equal(payload.odesli.pageUrl, 'p', 'new key merged');

  // A second enrich (musicbrainz) coexists with odesli.
  mergeReleasePayload({ accountId: A, releaseId: R, patch: { musicbrainz: { mbid: 'm', country: 'US' } } });
  payload = JSON.parse(db.prepare('SELECT payload_json FROM releases WHERE id=?').get(R).payload_json);
  assert.equal(payload.odesli.pageUrl, 'p', 'odesli still there');
  assert.equal(payload.musicbrainz.mbid, 'm', 'musicbrainz merged');

  // Unknown release → null (account-scoped).
  assert.equal(mergeReleasePayload({ accountId: A, releaseId: 'nope', patch: { x: 1 } }), null);
});
