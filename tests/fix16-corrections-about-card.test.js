'use strict';

// fix16 corrections — renderer side of the About card:
//   r1-2 / r2-3  a playlist's follower count on the Playlists ladder is NOT
//                correctable (it would overwrite the artist's Spotify followers)
//   r1-6         an undone / replaced entry names who undid it and when
//   r2-4         a corrected number is never attributed to the platform
//   r1-5         a reading captured after the correction is said, next to "was"

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const A = '11111111-1111-4111-8111-111111111111';

test('r1-2/r2-3: the Playlists ladder number is not correctable and its About card has no Correct…', async () => {
  const { buildPlaylistsVM } = await imp('renderer/social/adapters/playlists-adapter.js');
  const { renderMusicPlaylists } = await imp('renderer/social/screens/music/playlists/view.js');
  const { renderAboutCard } = await imp('renderer/social/components/about-card.js');
  const { correctableCell } = await imp('renderer/social/components/correct-number.js');
  const url = 'https://open.spotify.com/playlist/abc123';
  const vm = buildPlaylistsVM({
    submissions: [{ playlist: 'Chill Indie Mix', curator: 'Some Curator', trackKey: 'song-a', track: 'Song A', statusKey: 'accepted', playlistUrl: url, playlistSaves: 40000, platformKey: 'dailyplaylists', datePitched: '2026-09-01' }],
    releases: [], truth: {},
  }, { artistId: A, playlists: [{ playlistUrl: url, latest: 48213, latestAt: '2026-09-28T14:02:11.000Z', capturedAt: '2026-09-28T14:02:11.000Z', at: '2026-09-28T14:02:11.000Z' }] }, {});
  const html = renderMusicPlaylists(vm, {});
  const m = /data-pp="([^"]+)"/.exec(html.slice(html.indexOf('mpl2-lad"')));
  assert.ok(m, 'the ladder row carries a passport');
  const p = JSON.parse(unesc(m[1]));
  assert.equal(p.whose.scope, 'playlist');
  assert.equal(correctableCell(p, { artistId: A, artistName: 'Elias' }), null, 'a playlist size is never a correctable artist cell');
  const card = renderAboutCard(p, { writer: true, tools: null });
  assert.doesNotMatch(card, /pp-correct-open/);
  assert.match(text(card), /This playlist only \(Chill Indie Mix\)/);
});

test('r1-6: undone and replaced entries name the right person and day', async () => {
  const { renderCorrectionEntries } = await imp('renderer/social/components/correct-number.js');
  const undone = text(renderCorrectionEntries([{ id: 7, active: false, correctedValue: 1200, originalValue: 900, actor: 'Alice', createdAt: '2026-09-20T10:00:00Z', revertedAt: '2026-09-29T10:00:00Z', revertedBy: 'Boss' }], { canWrite: true }));
  assert.match(undone, /Corrected by Alice · Sep 20 · undone by Boss · Sep 29/);
  assert.doesNotMatch(undone, /Undone by Alice/);
  const replaced = text(renderCorrectionEntries([
    { id: 9, active: true, correctedValue: 1300, originalValue: 900, actor: 'Boss', createdAt: '2026-09-29T10:00:00Z' },
    { id: 8, active: false, correctedValue: 1200, originalValue: 900, actor: 'Alice', createdAt: '2026-09-20T10:00:00Z', revertedAt: '2026-09-29T10:00:00Z', revertedBy: 'Boss' },
  ], { canWrite: true }));
  assert.match(replaced, /Corrected by Alice · Sep 20 · replaced · Sep 29/);
});

test('r2-4/r1-5: a corrected passport is not attributed to the platform; a newer capture is said', async () => {
  const { buildPassport } = await imp('renderer/social/adapters/_shared/passport.js');
  const { renderAboutCard } = await imp('renderer/social/components/about-card.js');
  const cn = await imp('renderer/social/components/correct-number.js');
  const p = buildPassport({ kind: 'followers', platform: 'instagram', platformKey: 'instagram', value: 5300, handle: 't', dataDate: '2026-10-01', capturedAt: '2026-10-01T20:00:00Z', scope: 'account', corrected: true, source: 'exact' });
  const rows = [{ id: 1, platformKey: 'instagram', metric: 'followers', subjectDate: '2026-10-01', originalValue: 5200, correctedValue: 5300, actor: 'owner', createdAt: '2026-10-01T15:00:00Z', active: true, newerReading: { value: 5321, capturedAt: '2026-10-01T20:00:00Z' } }];
  const cell = cn.correctableCell(p, { artistId: A, artistName: 'T' });
  assert.ok(cell);
  const tools = { cell, entries: cn.correctionsForCell(rows, cell), active: true, canWrite: true, editing: false, error: null, artistName: 'T' };
  const t = text(renderAboutCard(p, { writer: true, tools }));
  assert.doesNotMatch(t, /Instagram showed 5,300/, 'the lede never says the platform showed a typed number');
  assert.doesNotMatch(t, /as Instagram showed it/, 'the exactness row never credits the platform');
  assert.match(t, /entered by owner/);
  assert.match(t, /Exact, as the team entered it/);
  assert.match(t, /A newer reading \( ?5,321 ?\) was captured after this correction/);
  // A corrected passport with no ledger rows at hand (a reader) is still not credited to the platform.
  const t2 = text(renderAboutCard(p, { writer: false, tools: null }));
  assert.doesNotMatch(t2, /Instagram showed 5,300|as Instagram showed it/);
});
