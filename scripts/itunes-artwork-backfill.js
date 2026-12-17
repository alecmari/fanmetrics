'use strict';

// iTunes artwork + album-grouping backfill for one artist's discography.
//
// For each of the account's per-song releases, finds the matching iTunes album
// track (exact artist match against the iTunes Search API — no auth required),
// stores the album cover as payload_json.artworkUrl (https CDN URL; the
// renderer already warms these through the media:cover proxy), and creates
// manual album groups (release-groups write model) for albums with 2+ matched
// local tracks. Existing artwork and existing group membership are never
// clobbered.
//
// Usage:
//   node scripts/itunes-artwork-backfill.js --artist "Delia Marsh" [--apply]
//     [--db "<path to fanmetrics.sqlite>"]
//
// Without --apply it is a dry run: prints the full match/group plan and
// touches nothing. Run with the app CLOSED when applying (single writer).

const path = require('path');
const os = require('os');
const { assertSafeDatabasePath } = require('./lib/safe-db-open.cjs');
const { bootstrap } = require('../electron/v2/db/index');
const { getDb } = require('../electron/v2/db/connection');
const { normalizeReleaseTitle } = require('../electron/v2/db/helpers/release-title');
const { setReleaseArtwork } = require('../electron/v2/write-models/releases');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

const ITUNES = 'https://itunes.apple.com';
const PAUSE_MS = 350; // stay well under iTunes' ~20 req/min unauthenticated limit

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function itunes(pathAndQuery) {
  await sleep(PAUSE_MS);
  const res = await fetch(`${ITUNES}${pathAndQuery}`);
  if (!res.ok) throw new Error(`iTunes ${pathAndQuery} -> HTTP ${res.status}`);
  return res.json();
}

// 100x100 thumb -> 600x600 (Apple's CDN serves any square size by path token).
function hiRes(artworkUrl100) {
  return String(artworkUrl100 || '').replace(/100x100bb/, '600x600bb') || null;
}

function parsePayload(json) {
  if (!json) return {};
  try { return JSON.parse(json) || {}; } catch (_) { return {}; }
}

async function main() {
  const artistArg = arg('artist');
  if (!artistArg || artistArg === true) {
    console.error('Required: --artist "<account name>"');
    process.exit(1);
  }
  const apply = arg('apply', false) !== false && process.argv.includes('--apply');
  const dbPath = arg('db',
    path.join(os.homedir(), 'Library/Application Support/fanmetrics/fanmetrics.sqlite'));

  assertSafeDatabasePath(dbPath);
  bootstrap(dbPath);
  const db = getDb();

  const account = db.prepare(
    "SELECT id, name FROM accounts WHERE name LIKE ? ORDER BY name LIMIT 1"
  ).get(`%${artistArg}%`);
  if (!account) { console.error(`No account matching "${artistArg}"`); process.exit(1); }
  console.log(`Account: ${account.name} (${account.id})  db=${dbPath}`);
  console.log(apply ? 'MODE: APPLY' : 'MODE: dry run (pass --apply to write)');

  // ---- local releases (skip group parents) -------------------------------
  const releases = db.prepare(
    'SELECT id, title, release_date, payload_json FROM releases WHERE account_id = ?'
  ).all(account.id).filter((r) => parsePayload(r.payload_json).grouping !== 'manual');

  // normalized title -> [release rows] (duplicate titles all get the same art)
  const byNorm = new Map();
  for (const r of releases) {
    const key = normalizeReleaseTitle(r.title);
    if (!key) continue;
    if (!byNorm.has(key)) byNorm.set(key, []);
    byNorm.get(key).push(r);
  }

  // releases already inside some group (never re-group them)
  const groupedIds = new Set(db.prepare(`
    SELECT json_extract(rt.payload_json, '$.member_release_id') AS mid
      FROM release_tracks rt JOIN releases r ON r.id = rt.release_id
     WHERE r.account_id = ?
  `).all(account.id).map((row) => row.mid).filter(Boolean));

  // ---- iTunes: artist -> albums -> tracks --------------------------------
  const artistName = account.name;
  const search = await itunes(`/search?term=${encodeURIComponent(artistName)}&entity=musicArtist&limit=10`);
  const artist = (search.results || []).find(
    (a) => String(a.artistName).toLowerCase() === artistName.toLowerCase());
  if (!artist) { console.error(`iTunes: no exact artist match for "${artistName}"`); process.exit(1); }
  console.log(`iTunes artist: ${artist.artistName} (#${artist.artistId})`);

  const albumsRes = await itunes(`/lookup?id=${artist.artistId}&entity=album&limit=200`);
  // EXACT artistName guard — collections from lookup are already artist-scoped,
  // but compilations/features can carry other primary artists (the "Dalia Marsh"
  // confusion is real). Keep only collections credited to this exact artist.
  const albums = (albumsRes.results || []).filter((c) =>
    c.wrapperType === 'collection' &&
    String(c.artistName).toLowerCase() === artistName.toLowerCase());
  console.log(`iTunes collections: ${albums.length}`);

  // normalized track title -> [{ album, trackName }]
  const trackIndex = new Map();
  for (const album of albums) {
    let tracksRes;
    try {
      tracksRes = await itunes(`/lookup?id=${album.collectionId}&entity=song&limit=200`);
    } catch (err) {
      console.warn(`  ! skip "${album.collectionName}": ${err.message}`);
      continue;
    }
    const tracks = (tracksRes.results || []).filter((t) => t.wrapperType === 'track');
    for (const t of tracks) {
      const key = normalizeReleaseTitle(t.trackName);
      if (!key) continue;
      if (!trackIndex.has(key)) trackIndex.set(key, []);
      trackIndex.get(key).push({ album, trackName: t.trackName });
    }
    console.log(`  album: ${album.collectionName} (${(album.releaseDate || '').slice(0, 10)}) tracks=${tracks.length}`);
  }

  // ---- assign each local release to one album ----------------------------
  // Preference order when a title appears on several collections:
  //   1) album whose releaseDate (YYYY-MM-DD) equals the local release_date
  //   2) a real Album over a "- Single" collection
  //   3) earliest release date (original album over later compilations)
  function chooseAlbum(release, candidates) {
    const localDate = String(release.release_date || '').slice(0, 10);
    const scored = candidates.map((c) => {
      const date = String(c.album.releaseDate || '').slice(0, 10);
      return {
        c,
        dateMatch: localDate && date === localDate ? 0 : 1,
        isSingle: /- (Single|EP)$/.test(c.album.collectionName) ? 1 : 0,
        date,
      };
    });
    scored.sort((a, b) => a.dateMatch - b.dateMatch || a.isSingle - b.isSingle
      || a.date.localeCompare(b.date));
    return scored[0].c.album;
  }

  const assignment = new Map();   // releaseId -> album
  const unmatched = [];
  for (const [key, rows] of byNorm) {
    const candidates = trackIndex.get(key);
    if (!candidates || candidates.length === 0) { unmatched.push(...rows); continue; }
    for (const r of rows) assignment.set(r.id, chooseAlbum(r, candidates));
  }

  // Fallback for titles missing from the artist's own collections (e.g. a track
  // released on a Various-Artists compilation): per-song search, exact TRACK
  // artist match. Artwork only — compilations are never grouped as her albums.
  const songFallback = new Map(); // releaseId -> artworkUrl
  const stillUnmatched = [];
  for (const r of unmatched) {
    const key = normalizeReleaseTitle(r.title);
    let hit = null;
    try {
      const res = await itunes(`/search?term=${encodeURIComponent(`${artistName} ${r.title}`)}&entity=song&limit=10`);
      hit = (res.results || []).find((t) =>
        t.wrapperType === 'track' &&
        String(t.artistName).toLowerCase() === artistName.toLowerCase() &&
        normalizeReleaseTitle(t.trackName) === key);
    } catch (_) { /* leave unmatched */ }
    if (hit && hit.artworkUrl100) {
      songFallback.set(r.id, hiRes(hit.artworkUrl100));
      console.log(`  fallback: "${r.title}" <- ${hit.collectionName} (song search)`);
    } else {
      stillUnmatched.push(r);
    }
  }
  unmatched.length = 0;
  unmatched.push(...stillUnmatched);

  // ---- artwork plan -------------------------------------------------------
  let artSet = 0, artKept = 0;
  for (const r of releases) {
    const album = assignment.get(r.id);
    const url = album ? hiRes(album.artworkUrl100) : songFallback.get(r.id);
    if (!url) continue;
    if (parsePayload(r.payload_json).artworkUrl) { artKept++; continue; }
    artSet++;
    if (apply) {
      const res = setReleaseArtwork({ accountId: account.id, releaseId: r.id, artworkUrl: url });
      if (!res || !res.ok) console.warn(`  ! artwork failed for "${r.title}"`);
    } else {
      console.log(`  art: "${r.title}" <- ${album ? album.collectionName : 'song-search fallback'}`);
    }
  }

  // ---- group plan (real albums only, 2+ matched local tracks) ------------
  const byAlbum = new Map(); // collectionId -> { album, memberIds: [] }
  for (const [releaseId, album] of assignment) {
    if (/- (Single|EP)$/.test(album.collectionName)) continue;
    if (groupedIds.has(releaseId)) continue;
    if (!byAlbum.has(album.collectionId)) byAlbum.set(album.collectionId, { album, memberIds: [] });
    byAlbum.get(album.collectionId).memberIds.push(releaseId);
  }

  let groupsMade = 0;
  for (const { album, memberIds } of byAlbum.values()) {
    if (memberIds.length < 2) continue;
    const title = album.collectionName;
    const releaseDate = String(album.releaseDate || '').slice(0, 10) || null;
    console.log(`  group: "${title}" (${releaseDate}) members=${memberIds.length}`);
    if (!apply) continue;
    const res = createReleaseGroup({
      accountId: account.id, title, releaseType: 'album', releaseDate,
      memberReleaseIds: memberIds,
    });
    if (!res || !res.ok) {
      console.warn(`  ! group "${title}" failed: ${res ? res.code : 'null'}`);
      continue;
    }
    groupsMade++;
    const url = hiRes(album.artworkUrl100);
    if (url) setReleaseArtwork({ accountId: account.id, releaseId: res.id, artworkUrl: url });
  }

  console.log('--- summary ---');
  console.log(`releases: ${releases.length}  matched: ${assignment.size}  unmatched: ${unmatched.length}`);
  console.log(`artwork ${apply ? 'written' : 'planned'}: ${artSet}  (kept existing: ${artKept})`);
  console.log(`albums ${apply ? 'created' : 'planned'}: ${apply ? groupsMade : [...byAlbum.values()].filter((g) => g.memberIds.length >= 2).length}`);
  if (unmatched.length) {
    console.log('unmatched titles:');
    for (const r of unmatched) console.log(`  - ${r.title}`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
