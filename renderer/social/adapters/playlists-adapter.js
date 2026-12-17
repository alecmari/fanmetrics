// adapters/playlists-adapter.js — Music › Playlists view-model
// (DESIGN-1.6 §5.4 "Playlists", "Where your songs live"; optimize-16 w2b1,
// unit u25, 2026-09-25; the U11 card grid it replaces is retired).
//
// ONE SONG AT A TIME. A song switcher whose members ARE the matrix columns
// (every song with at least one pitch, ordered by release date, album tracks
// labelled). For the chosen song, two lanes:
//   · "Chosen by the platforms" — Pandora's algorithmic and editorial stations
//     that played it, Spotify's playlists that streamed it (the song's
//     release-detail read), and Apple's editorial placements (U22). A lane
//     with nothing on file says so in one line; how to capture it is
//     writer-only.
//   · "Pitched" — the song's approved, declined and awaiting pitches, and
//     "Playlist size · followers": one labelled bar per approving playlist,
//     never summed.
// Then "Which playlists took which songs": playlists that approved at least
// three of the artist's songs as rows, the songs as columns, one shape per
// answer (approved ● · declined ○ · awaiting dashed ◌ · not pitched –).
//
// DATA ALREADY ON DISK, READ LOCALLY:
//   · the pitch records the Pitching screen already holds (state.playlisting);
//   · stored follower snapshots, window.api.v2.playlistFollowers.list (a
//     SELECT). `.refresh` fetches from the Spotify Web API and is NEVER called;
//   · the chosen song's release detail, window.api.v2.discography.releaseDetail
//     (a SELECT), and the pitch status changes a capture noticed,
//     window.api.v2.notifications.list (a SELECT) — "approved by Jun 15" is the
//     first capture that saw the approval.
//
// HONESTY: followers are the figure Daily Playlists last showed (undated) or a
// dated snapshot, and say which; nothing is ever added across playlists,
// songs or services; absent is never 0.
import { buildEditorialPlacementsVM, periodWords } from './capture-extras-adapter.js';
import { trackKey } from './title-key.js';
import { axisFor } from '../components/chart-core.js';
import { canonicalCuratorName, curatorIdentityKey, parsePitchDate, playlistIdentityKey } from './curator-identity.js';

// ── snapshot read cell (unchanged contract; the Music loader drives it) ──────
let _cell = null; // { artistId, status: 'ok'|'error'|'unavailable', playlists: [], settled }

export function peekPlaylistSnapshots(artistId) {
  return (_cell && artistId && _cell.artistId === artistId) ? _cell : null;
}

export function markPlaylistsSettled(artistId) {
  if (_cell && _cell.artistId === artistId) _cell = { ..._cell, settled: true };
}

/** Test seam only. */
export function _resetPlaylistSnapshotsCell() { _cell = null; _song = null; }

export async function loadPlaylistSnapshots(artistId) {
  if (!artistId) return null;
  const api = (typeof window !== 'undefined' && window.api && window.api.v2) ? window.api.v2.playlistFollowers : null;
  let next;
  if (!api || typeof api.list !== 'function') {
    next = { artistId, status: 'unavailable', playlists: [], settled: false };
  } else {
    try {
      const raw = await api.list(artistId);
      next = { artistId, status: 'ok', playlists: Array.isArray(raw && raw.playlists) ? raw.playlists : [], settled: false };
    } catch (_e) {
      next = { artistId, status: 'error', playlists: [], settled: false };
    }
  }
  _cell = next;
  return next;
}

// ── the chosen song + its detail (per artist) ────────────────────────────────
// { artistId, key, details: { [releaseId]: { status, insights, sources } }, events: { status, approvedBy: Map } }
let _song = null;

function _songCell(artistId) {
  if (!_song || _song.artistId !== artistId) _song = { artistId, key: null, details: {}, events: { status: 'unread', approvedBy: new Map() } };
  return _song;
}

/** The chosen song key for this artist (null = the default). */
export function selectedPlaylistsSong(artistId) {
  return _song && _song.artistId === artistId ? _song.key : null;
}

export function setPlaylistsSong(artistId, key) {
  if (!artistId) return;
  _songCell(artistId).key = key ? String(key) : null;
}

function _identity(platformKey, track, playlist, curator) {
  return [String(platformKey || ''), trackKey(track || ''), String(playlist || '').trim().toLowerCase(), curatorIdentityKey(curator)].join('|');
}

/**
 * loadPlaylistsSongDetail(artistId, playlistingVm, key?) — reads what the
 * chosen song needs and keeps it in the cell: its release detail (Pandora
 * stations, Spotify playlists) and, once per artist, the status changes a
 * capture noticed. Local reads only. Never throws.
 */
export async function loadPlaylistsSongDetail(artistId, playlistingVm, key = undefined) {
  if (!artistId) return null;
  const cell = _songCell(artistId);
  if (key !== undefined) cell.key = key;
  const api = (typeof window !== 'undefined' && window.api && window.api.v2) ? window.api.v2 : null;
  const songs = songsOf(playlistingVm);
  const song = pickSong(songs, cell.key);
  const jobs = [];
  const held = song && song.releaseId ? cell.details[song.releaseId] : null;
  if (song && song.releaseId && (!held || held.status === 'error')) {
    const rd = api && api.discography && typeof api.discography.releaseDetail === 'function' ? api.discography.releaseDetail : null;
    if (!rd) cell.details[song.releaseId] = { status: 'unavailable' };
    else {
      cell.details[song.releaseId] = { status: 'loading' };
      jobs.push(Promise.resolve().then(() => rd(artistId, song.releaseId)).then((raw) => {
        cell.details[song.releaseId] = raw && !raw.error
          ? { status: 'ok', insights: raw.insights || null, sources: raw.releaseSources || null }
          : { status: 'error' };
      }, () => { cell.details[song.releaseId] = { status: 'error' }; }));
    }
  }
  if (cell.events.status === 'unread') {
    const list = api && api.notifications && typeof api.notifications.list === 'function' ? api.notifications.list : null;
    if (!list) cell.events = { status: 'unavailable', approvedBy: new Map() };
    else {
      cell.events = { status: 'loading', approvedBy: new Map() };
      jobs.push(Promise.resolve().then(() => list(artistId, { limit: 200 })).then((res) => {
        const m = new Map();
        for (const ev of (res && Array.isArray(res.events) ? res.events : [])) {
          if (!ev || String(ev.newStatus || '').toLowerCase() !== 'accepted' || !ev.occurredAt) continue;
          const k = _identity(ev.platformKey, ev.trackTitle, ev.playlistName, ev.curatorName);
          const prev = m.get(k);
          if (!prev || String(ev.occurredAt) < prev) m.set(k, String(ev.occurredAt));
        }
        cell.events = { status: 'ok', approvedBy: m };
      }, () => { cell.events = { status: 'error', approvedBy: new Map() }; }));
    }
  }
  await Promise.all(jobs);
  return cell;
}

// ── shaping ─────────────────────────────────────────────────────────────────

function present(v) {
  return typeof v === 'string' && v.trim() !== '' && v.trim() !== '—';
}

// DESIGN-1.6 §5.4: an email-like handle ("Al@GreenDoorArtists") is a login, not
// a curator's public name, and is never printed. One rule for every curator
// this adapter hands the view (the matrix rows AND the ladder).
export function shownCurator(raw) {
  const c = canonicalCuratorName(raw);
  return c && !/\S@\S/.test(c) ? c : '';
}

/** Canonical grouping key for a playlist URL (kept for callers of the U11 API). */
export function normalizePlaylistUrl(url) {
  if (typeof url !== 'string') return '';
  const s = url.trim();
  if (!s) return '';
  return s.split('#')[0].split('?')[0].replace(/\/+$/, '').toLowerCase();
}

/** Kept for the Music handlers' existing sort action; the new screen has one order. */
export const PLAYLIST_SORTS = [
  { value: 'audience', label: 'Largest audience' },
  { value: 'recent', label: 'Most recent' },
];

// Live-look fix (2026-11-17): trackKey folds a version into its original
// ("Home (Cosmo Remix)" and "Home" share the key "home"), so the catalog keeps
// EVERY recording under a key and a pitch is matched to the one it was logged
// for (_recording), never to whichever came first.
function _catalog(releases) {
  const byKey = new Map();
  const add = (k, entry) => {
    const list = byKey.get(k) || [];
    if (!list.some((x) => x.title === entry.title && x.releaseId === entry.releaseId)) list.push(entry);
    byKey.set(k, list);
  };
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!r || !r.title) continue;
    const members = Array.isArray(r.members) ? r.members.filter((m) => m && m.title) : [];
    const isAlbum = members.length > 1;
    if (!isAlbum) {
      const k = trackKey(r.title);
      if (k) add(k, { title: r.title, releaseDate: r.releaseDate || null, album: null, releaseId: r.id || null });
    }
    for (const m of members) {
      const k = trackKey(m.title);
      if (k) {
        add(k, {
          title: m.title, releaseDate: r.releaseDate || null,
          album: isAlbum && trackKey(r.title) !== k ? r.title : null,
          releaseId: m.id || r.id || null,
        });
      }
    }
  }
  return byKey;
}

const _sameTitle = (a, b) => String(a || '').normalize('NFKC').trim().toLowerCase() === String(b || '').normalize('NFKC').trim().toLowerCase();

/**
 * _recording(candidates, logged) -> the catalog recording a pitch was logged
 * for: the one whose title is the logged title; the only one when there is
 * one; else null (the title cannot tell the recordings apart, so the pitch is
 * shown under its title as logged, never credited to another recording).
 */
function _recording(candidates, logged) {
  const list = Array.isArray(candidates) ? candidates : [];
  const exact = list.find((c) => _sameTitle(c.title, logged));
  if (exact) return exact;
  return list.length === 1 ? list[0] : null;
}

/**
 * songsOf(playlistingVm) → [{ key, title, album, releaseDate, releaseId, pitched, approved }]
 * Every song with at least one pitch, oldest release first (undated last).
 * These are BOTH the song switcher and the matrix columns.
 */
export function songsOf(vm) {
  const rows = vm && Array.isArray(vm.submissions) ? vm.submissions : [];
  const cat = _catalog(vm && vm.releases);
  const m = new Map();
  for (const r of rows) {
    const k = r.trackKey || (present(r.track) ? trackKey(r.track) : '');
    if (!k) continue;
    let s = m.get(k);
    if (!s) {
      const c = _recording(cat.get(k), r.track);
      s = { key: k, title: c ? c.title : String(r.track).trim(), album: c ? c.album : null, releaseDate: c ? c.releaseDate : null, releaseId: c ? c.releaseId : null, pitched: 0, approved: 0 };
      m.set(k, s);
    }
    s.pitched++;
    if (r.statusKey === 'accepted') s.approved++;
  }
  return Array.from(m.values()).sort((a, b) => {
    if (a.releaseDate && b.releaseDate && a.releaseDate !== b.releaseDate) return a.releaseDate < b.releaseDate ? -1 : 1;
    if (!!a.releaseDate !== !!b.releaseDate) return a.releaseDate ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

/** The chosen song, or the default: the newest release that has an approval. */
export function pickSong(songs, key) {
  if (!songs.length) return null;
  if (key) { const hit = songs.find((s) => s.key === key); if (hit) return hit; }
  const withApproval = songs.filter((s) => s.approved > 0);
  const pool = withApproval.length ? withApproval : songs;
  const dated = pool.filter((s) => s.releaseDate);
  return (dated.length ? dated[dated.length - 1] : pool[pool.length - 1]) || null;
}

// The one playlist key (curator-identity.js playlistIdentityKey).
function _playlistKey(r) {
  return playlistIdentityKey(r);
}

const RANK = { accepted: 3, rejected: 2, pending: 1 };

// The ladder strip follows the one axis rule: scaled 0..top where top is the
// rule's yMax, ticks are the rule's ticks that are whole numbers (these are
// counts, so a fractional tick is dropped, never rounded). An empty strip
// (max 0, null or not finite) is { top: 0, ticks: [0] }, which the view draws
// as a single "0" label on an empty strip.
export function ladderAxis(max) {
  const a = axisFor('amount', 0, max, 3);
  if (!(a.yMax > 0)) return { top: 0, ticks: [0] };
  return { top: a.yMax, ticks: a.yTicks.filter((t) => Number.isInteger(t)) };
}

/**
 * buildPlaylistsVM(playlistingVm, snapCell, { song, artistName }) → PlaylistsVM | null
 * (the third positional arg keeps the U11 signature; `sort` is accepted and ignored).
 */
export function buildPlaylistsVM(playlistingVm, snapCell, opts = {}) {
  if (!playlistingVm || !Array.isArray(playlistingVm.submissions)) return null;
  const artistId = snapCell && snapCell.artistId ? snapCell.artistId : null;
  const cell = artistId && _song && _song.artistId === artistId ? _song : null;
  const songs = songsOf(playlistingVm);
  const chosenKey = opts.song !== undefined ? opts.song : (cell ? cell.key : null);
  const song = pickSong(songs, chosenKey);
  const rows = playlistingVm.submissions;
  const truth = playlistingVm.truth || {};
  const dpAt = truth.dailyplaylists && truth.dailyplaylists.capturedAt ? truth.dailyplaylists.capturedAt : null;

  // Dated follower snapshots by playlist URL (a dated reading beats the pitch record's).
  const snaps = new Map();
  for (const p of (snapCell && Array.isArray(snapCell.playlists) ? snapCell.playlists : [])) {
    const k = normalizePlaylistUrl(p && p.playlistUrl);
    if (k && p.latest != null && Number.isFinite(Number(p.latest))) snaps.set(k, p);
  }

  // ── playlists across every song (the matrix) ──
  const lists = new Map();
  for (const r of rows) {
    const pk = _playlistKey(r);
    const sk = r.trackKey || '';
    if (!pk) continue;
    let g = lists.get(pk);
    if (!g) { g = { key: pk, names: new Map(), curators: new Map(), platformKey: r.platformKey, url: '', followers: null, followersFrom: null, followersId: null, bySong: new Map() }; lists.set(pk, g); }
    const nm = r.playlist.trim();
    g.names.set(nm, (g.names.get(nm) || 0) + 1);
    const cur = shownCurator(r.curator);
    if (cur) g.curators.set(cur, (g.curators.get(cur) || 0) + 1);
    if (!g.url && typeof r.playlistUrl === 'string' && r.playlistUrl.startsWith('https://')) g.url = r.playlistUrl;
    const f = r.playlistSaves != null && Number.isFinite(Number(r.playlistSaves)) ? Number(r.playlistSaves) : null;
    // The pitch record the figure came from travels with it (its ref names it).
    if (f != null && (g.followers == null || f > g.followers)) { g.followers = f; g.followersFrom = 'pitch'; g.followersId = r.id != null ? String(r.id) : null; }
    if (!sk) continue;
    const prev = g.bySong.get(sk);
    if (!prev || (RANK[r.statusKey] || 0) > (RANK[prev.status] || 0)) g.bySong.set(sk, { status: r.statusKey, row: r });
  }
  const top = (m) => { let b = ''; let n = -1; for (const [k, v] of m) if (v > n) { b = k; n = v; } return b; };
  const allLists = Array.from(lists.values()).map((g) => {
    const snap = g.url ? snaps.get(normalizePlaylistUrl(g.url)) : null;
    const approvals = Array.from(g.bySong.values()).filter((x) => x.status === 'accepted').length;
    return {
      key: g.key, playlist: top(g.names), curator: top(g.curators), platformKey: g.platformKey, url: g.url,
      followers: snap ? Number(snap.latest) : g.followers,
      followersFrom: snap ? 'snapshot' : g.followersFrom,
      followersAt: snap ? (snap.latestAt || null) : null,
      followersId: snap ? null : g.followersId,
      approvals, bySong: g.bySong,
    };
  });

  const matrixRows = allLists.filter((l) => l.approvals >= 3)
    .sort((a, b) => b.approvals - a.approvals || (b.followers ?? -1) - (a.followers ?? -1) || a.playlist.localeCompare(b.playlist))
    .map((l) => ({
      // RELEASES WB I-4: the reading date and the record travel with the figure.
      key: l.key, playlist: l.playlist, platformKey: l.platformKey, url: l.url, curator: l.curator, followers: l.followers, followersFrom: l.followersFrom,
      followersAt: l.followersAt, followersId: l.followersId, approvals: l.approvals,
      cells: songs.map((s) => {
        const hit = l.bySong.get(s.key);
        const st = !hit ? 'none' : hit.status === 'accepted' ? 'approved' : hit.status === 'rejected' ? 'declined' : 'awaiting';
        return { song: s.key, state: st };
      }),
    }));

  // ── the chosen song ──
  let pitched = null;
  let chosen = null;
  if (song) {
    const sRows = rows.filter((r) => r.trackKey === song.key);
    const counts = { approved: 0, declined: 0, awaiting: 0 };
    const awaitingBy = new Map();
    for (const r of sRows) {
      if (r.statusKey === 'accepted') counts.approved++;
      else if (r.statusKey === 'rejected') counts.declined++;
      else { counts.awaiting++; awaitingBy.set(r.platformName, (awaitingBy.get(r.platformName) || 0) + 1); }
    }
    const approvedBy = cell && cell.events ? cell.events.approvedBy : new Map();
    const ladder = [];
    const seen = new Set();
    for (const r of sRows) {
      if (r.statusKey !== 'accepted') continue;
      const pk = _playlistKey(r);
      if (pk && seen.has(pk)) continue;
      if (pk) seen.add(pk);
      const l = pk ? lists.get(pk) : null;
      const full = l ? allLists.find((x) => x.key === pk) : null;
      const by = approvedBy.get(_identity(r.platformKey, r.track, r.playlist === '—' ? '' : r.playlist, r.curator)) || null;
      ladder.push({
        name: present(r.playlist) ? r.playlist.trim() : 'Playlist not recorded',
        curator: l ? top(l.curators) : shownCurator(r.curator),
        platformName: r.platformName,
        followers: full ? full.followers : null,
        followersFrom: full ? full.followersFrom : null,
        followersAt: full ? full.followersAt : null,
        pitchedDay: parsePitchDate(r.datePitched),
        approvedBy: by,
      });
    }
    ladder.sort((a, b) => (b.followers ?? -1) - (a.followers ?? -1) || a.name.localeCompare(b.name));
    const known = ladder.filter((x) => x.followers != null);
    const max = known.length ? Math.max(...known.map((x) => x.followers)) : 0;
    pitched = {
      counts,
      awaitingBy: Array.from(awaitingBy.entries()).map(([name, n]) => ({ name, n })),
      ladder,
      ladderMax: max,
      ladderTop: ladderAxis(max).top,
      ticks: ladderAxis(max).ticks,
      noFollowers: ladder.length - known.length,
      eventsStatus: cell ? cell.events.status : 'unread',
      dpAt,
    };

    const det = cell && song.releaseId ? cell.details[song.releaseId] : null;
    const status = !song.releaseId ? 'no-release' : !det ? 'unread' : det.status;
    const rs = det && det.sources && det.sources.available ? det.sources : null;
    // §5.4: Pandora's stations read over the LAST 365 DAYS of the capture
    // ("last 365 days to Aug 23"). The release read gives every window of its
    // latest capture in `byPeriod` and the capture's date (unit report); until
    // it does, the one window it picked is used and named as what it is.
    const w365 = rs && rs.byPeriod && rs.byPeriod.l365 && Array.isArray(rs.byPeriod.l365.topSources) ? rs.byPeriod.l365 : null;
    const pWin = w365 ? { period: 'l365', topSources: w365.topSources } : (rs ? { period: rs.period, topSources: rs.topSources || [] } : null);
    const stations = pWin ? pWin.topSources.filter((s) => s && s.category && String(s.category).toUpperCase() !== 'ORGANIC') : [];
    const ins = det && det.insights && det.insights.available ? det.insights : null;
    const spPlaylists = ins && Array.isArray(ins.playlists) ? ins.playlists.filter((p) => p && p.name) : [];
    chosen = {
      status,
      pandora: rs ? {
        period: periodWords(pWin.period) || null,
        capturedAt: rs.capturedAt || null,
        total: stations.length,
        // Most spins first; equal spins in name order (the stated tie order).
        stations: stations.slice().sort((a, b) => ((Number(b.streams) || 0) - (Number(a.streams) || 0)) || String(a.name).localeCompare(String(b.name))).slice(0, 6).map((s) => ({
          name: String(s.name), type: s.sourceType ? String(s.sourceType) : null,
          category: String(s.category).toLowerCase(), spins: s.streams != null && Number.isFinite(Number(s.streams)) ? Number(s.streams) : null,
        })),
      } : null,
      spotify: ins ? {
        period: periodWords(ins.playlistPeriod) || null,
        capturedAt: ins.capturedAt || null,
        total: ins.playlistTotal != null && Number.isFinite(Number(ins.playlistTotal)) ? Number(ins.playlistTotal) : null,
        playlists: spPlaylists.map((p) => ({ name: String(p.name), curator: p.curator ? String(p.curator) : null, streams: p.streams != null && Number.isFinite(Number(p.streams)) ? Number(p.streams) : null })),
      } : null,
    };
  }

  const editorial = buildEditorialPlacementsVM(playlistingVm && playlistingVm.platformPlacements);
  let snapshotNote = null;
  const snapStatus = snapCell ? snapCell.status : 'unavailable';
  if (snapStatus === 'error') snapshotNote = 'Dated follower readings could not be read, so followers come from pitch records only.';

  return {
    artistFirst: String(opts.artistName || playlistingVm.artistName || '').trim().split(/\s+/)[0] || '',
    songs, song, pitched, chosen, editorial,
    matrix: { rows: matrixRows, cols: songs, threshold: 3, dpAt },
    snapshotNote,
    // U11 compatibility keys (the Music loader / tests read these shapes).
    sort: 'audience', sorts: PLAYLIST_SORTS,
  };
}
