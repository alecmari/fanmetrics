// screens/music/playlists/view.js — Music › Playlists, "Where your songs live"
// (DESIGN-1.6 §5.4; optimize-16 w2b1, unit u25, 2026-09-25).
//
// Pure HTML strings from adapters/playlists-adapter.js buildPlaylistsVM():
//   head        "Playlists" + "Where your songs live" + the song switcher
//               (segmented; a pop-up above 6 songs). Its members ARE the
//               matrix columns, album tracks labelled.
//   lanes       "Chosen by the platforms" (first) and "Pitched", for the song
//   ladder      "Playlist size · followers": one labelled bar per approving
//               playlist, never summed
//   matrix      "Which playlists took which songs": real table, one shape per
//               answer, the chosen song's column tinted
// Values that are platform metrics (Pandora spins, Spotify streams,
// followers) are passport numbers; counts of our pitch records print with
// their noun. No glass on content.
import { escapeHtml } from '../../../lib.js';
import { fmtCount, fmtDay } from '../../../lib/passport-format.js';
import { select } from '../../../components/controls.js';
import { passportNumber } from '../../../components/passport.js';
import { buildPassport } from '../../../adapters/_shared/passport.js';
import { sectionErrorState } from '../../../components/absence.js';
import { writerOnly, canWriteOwnerData } from '../../../state/collect-role.js';
import * as kit from '../../../components/kit/index.js';
import { numAttrs } from '../../../components/number-menu.js';
import { followersFigure } from '../pitching/followups-model.js';
import { playlistPlatformName } from '../pitching/compute.js';
import { pageTitle } from '../../../components/page-anatomy.js';
import { icon } from '../../../icons.js';

const e = escapeHtml;

// ── marks: the one icon set (1.9 Plan D Task 12), currentColor, aria-hidden;
// ≥ 3:1 via their tokens. "Not pitched" has no mark: its words say it.
const MARK = {
  approved: icon('check', { size: 14, className: 'mpl2-m mpl2-m--approved' }),
  declined: icon('x', { size: 14, className: 'mpl2-m mpl2-m--declined' }),
  awaiting: icon('clock', { size: 14, className: 'mpl2-m mpl2-m--awaiting' }),
  none: '',
};
const MARK_WORDS = { approved: 'approved', declined: 'declined', awaiting: 'awaiting', none: 'not pitched' };

function _songLabel(s) {
  return s.album ? `${s.title} · ${s.album}` : s.title;
}

// WB fix wave (K2): two songs with one title are told apart by their album,
// in sight and in the accessible name; a title of its own stays as it is.
function _segLabel(s, songs) {
  const twins = songs.filter((x) => x.title.trim().toLowerCase() === s.title.trim().toLowerCase()).length > 1;
  return twins ? _songLabel(s) : s.title;
}

// Two to five songs: the kit's segmented control (the song title is the label;
// the kit's limit is five). Six or more: the pop-up, album names in its labels.
function _switcher(vm) {
  const key = vm.song ? vm.song.key : '';
  if (vm.songs.length > 5) {
    return `<div class="mpl2-switch">${select('playlists-song', vm.songs.map((s) => ({ value: s.key, label: _songLabel(s) })), key, { ariaLabel: 'Song' })}</div>`;
  }
  // One song has nothing to switch to (the kit control needs two): its title stands as text.
  if (vm.songs.length < 2) return `<p class="mpl2-sub mpl2-switch">${e(vm.songs[0].title)}</p>`;
  return `<div class="mpl2-switch">${kit.segmented({
    action: 'playlists-song', ariaLabel: 'Song', current: key,
    options: vm.songs.map((s) => ({ value: s.key, label: _segLabel(s, vm.songs) })),
  })}</div>`;
}

// A curator name with the same K15 badge as Pitching; the badge is hidden
// from assistive tech, so the name beside it is read once.
function _curator(name) {
  return `<span class="ptc-cur">${kit.curatorBadge({ name, decorative: true })}<span class="ptc-cur__n">${e(name)}</span></span>`;
}

// ── Chosen by the platforms ─────────────────────────────────────────────────

function _pp(kind, platform, value, handle, dataDate) {
  return passportNumber(buildPassport({ kind, platform, value, handle, dataDate, scope: 'account' }), { size: 'row' });
}

function _chosen(vm, ctx) {
  const song = vm.song;
  const c = vm.chosen;
  const head = `<header class="mpl2-card__head"><h2 class="mpl2-card__t">Chosen by the platforms</h2><p class="mpl2-card__s">${e(song.title)}</p></header>`;
  if (!c || c.status === 'unread') {
    return `<section class="mpl2-card mpl2-chosen">${head}<p class="mpl2-quiet">This song’s stations and playlists have not been read yet.</p>`
      + `<button type="button" class="btn sm" data-action="playlists-song" data-song="${e(song.key)}">Read them now</button></section>`;
  }
  if (c.status === 'loading') {
    return `<section class="mpl2-card mpl2-chosen" aria-busy="true">${head}<p class="mpl2-quiet">Reading this song’s stations and playlists…</p>`
      + '<div class="mpl2-skel" aria-hidden="true"></div></section>';
  }
  if (c.status === 'no-release') {
    return `<section class="mpl2-card mpl2-chosen">${head}<p class="mpl2-quiet">${e(`“${song.title}” is not matched to a release in the catalog, so its stations and playlists cannot be read.`)}</p></section>`;
  }
  if (c.status === 'error' || c.status === 'unavailable') {
    return `<section class="mpl2-card mpl2-chosen">${head}${sectionErrorState({
      statement: 'This song’s stations and playlists could not be read.',
      explanation: 'The release read for this song was refused. Nothing is missing from the record.',
      action: { label: 'Retry', dataAction: 'playlists-song' },
    }).replace('data-action="playlists-song"', `data-action="playlists-song" data-song="${e(song.key)}" data-retry="1"`)}</section>`;
  }
  // Pandora stations (algorithmic and editorial: the ones Pandora chose).
  let pandora;
  if (c.pandora && c.pandora.stations.length) {
    // "last 365 days to Aug 23 · top 6 of 8" (§5.4); equal spins in name order.
    const when = [c.pandora.period, c.pandora.capturedAt ? `to ${fmtDay(c.pandora.capturedAt)}` : null].filter(Boolean).join(' ');
    const topN = c.pandora.total > c.pandora.stations.length ? ` · top ${c.pandora.stations.length} of ${c.pandora.total}` : '';
    pandora = `<h3 class="mpl2-h3">Pandora stations <span class="mpl2-h3__s">${e(`${when || 'window not recorded'}${topN}`)}</span></h3>`
      + '<table class="mpl2-tbl"><caption class="mpl2-vh">Pandora stations that played this song</caption><thead><tr><th scope="col">Station</th><th scope="col" class="r">Spins</th></tr></thead><tbody>'
      + c.pandora.stations.map((s) => `<tr><th scope="row"><span class="mpl2-st__n">${e(s.name)}</span><span class="mpl2-st__k">${e(['Pandora ' + (s.type || 'station'), s.category].join(' · '))}</span></th>`
        + `<td class="r">${s.spins != null ? _pp('spins', 'pandora', s.spins, s.name, c.pandora.capturedAt) : '<span class="mpl2-absent">not reported</span>'}</td></tr>`).join('')
      + '</tbody></table>'
      + (c.pandora.total > c.pandora.stations.length ? '<p class="mpl2-note">Most spins first; equal spins in name order.</p>' : '')
      + (c.pandora.capturedAt ? '' : '<p class="mpl2-note">Capture date not on file for this breakdown.</p>');
  } else {
    pandora = '<h3 class="mpl2-h3">Pandora stations</h3><p class="mpl2-quiet">No Pandora station chose this song in the captured breakdown.</p>';
  }
  // Spotify playlists (from the song's Spotify for Artists page).
  let spotify;
  if (c.spotify && c.spotify.playlists.length) {
    const when = [c.spotify.period, c.spotify.capturedAt ? `to ${fmtDay(c.spotify.capturedAt)}` : null].filter(Boolean).join(' ');
    spotify = `<h3 class="mpl2-h3">Spotify playlists <span class="mpl2-h3__s">${e(`streams · ${when || 'window not recorded'}`)}</span></h3>`
      + '<table class="mpl2-tbl"><caption class="mpl2-vh">Spotify playlists that streamed this song</caption><thead><tr><th scope="col">Playlist</th><th scope="col" class="r">Streams</th></tr></thead><tbody>'
      + c.spotify.playlists.map((p) => `<tr><th scope="row"><span class="mpl2-st__n">${e(p.name)}</span>${p.curator ? `<span class="mpl2-st__k">${e(p.curator)}</span>` : ''}</th>`
        + `<td class="r">${p.streams != null ? _pp('streams', 'spotify', p.streams, p.name, c.spotify.capturedAt) : '<span class="mpl2-absent">not reported</span>'}</td></tr>`).join('')
      + '</tbody></table>';
  } else {
    spotify = '<h3 class="mpl2-h3">Spotify playlists <span class="mpl2-h3__s">not captured for this song</span></h3>'
      // Writer-only twice over: removed for a reader ctx, and hidden by the
      // role layer (html[data-collect-role]) when a caller passes no ctx.
      + writerOnly(ctx, '<p class="mpl2-how" data-writer-only>Open this song’s Playlists tab in Spotify for Artists during the next capture, and its playlists are read then.</p>')
      + (ctx && ctx.collectRole === 'reader'
        ? '<p class="mpl2-quiet">Your team captures these.</p>'
        : '<p class="mpl2-quiet mpl2-reader-only">Your team captures these.</p>');
  }
  // Apple editorial placements for this song (U22), when any.
  const ed = vm.editorial && vm.editorial.available
    ? vm.editorial.groups.flatMap((g) => g.rows).filter((p) => !p.songTitle || p.songTitle.toLowerCase() === song.title.toLowerCase())
    : [];
  const apple = ed.length
    ? '<h3 class="mpl2-h3">Apple Music</h3><ul class="mpl2-list">' + ed.map((p) => `<li><span class="mpl2-st__n">${e(p.name)}</span><span class="mpl2-st__k">${e([p.place, p.windowLabel, p.seenLabel].filter(Boolean).join(' · '))}</span></li>`).join('') + '</ul>'
    : '';
  return `<section class="mpl2-card mpl2-chosen">${head}${pandora}${spotify}${apple}</section>`;
}

// Apple editorial placements when no song has been pitched (U22 group, by kind).
function _editorialOnly(vm) {
  const ed = vm && vm.editorial && vm.editorial.available ? vm.editorial : null;
  if (!ed || !Array.isArray(ed.groups) || !ed.groups.length) return '';
  const groups = ed.groups.map((g) => `<h3 class="mpl2-h3">${e(g.label)}</h3><ul class="mpl2-list">`
    + g.rows.map((p) => `<li><span class="mpl2-st__n">${e(p.name)}</span><span class="mpl2-st__k">${e([p.songTitle || 'All songs', p.place, p.windowLabel, p.seenLabel].filter(Boolean).join(' · '))}</span></li>`).join('')
    + '</ul>').join('');
  return `<section class="mpl2-card mpl2-chosen"><header class="mpl2-card__head"><h2 class="mpl2-card__t">Chosen by the platforms</h2><p class="mpl2-card__s">Apple Music · editorial and algorithmic</p></header>${groups}</section>`;
}

// ── Pitched + the ladder ────────────────────────────────────────────────────

function _pitched(vm) {
  const p = vm.pitched;
  const song = vm.song;
  const chips = [
    `<span class="mpl2-chip mpl2-chip--ok">${MARK.approved}<span class="n">${e(fmtCount(p.counts.approved))}</span> approved</span>`,
    `<span class="mpl2-chip">${MARK.declined}<span class="n">${e(fmtCount(p.counts.declined))}</span> declined</span>`,
    p.counts.awaiting ? `<span class="mpl2-chip mpl2-chip--wait">${MARK.awaiting}<span class="n">${e(fmtCount(p.counts.awaiting))}</span> awaiting${p.awaitingBy.length === 1 ? ' on ' + e(p.awaitingBy[0].name) : ''}</span>` : '',
  ].join('');
  let ladder = '';
  if (p.ladder.length) {
    const max = p.ladderTop || 1;
    const rows = p.ladder.map((l) => {
      const w = l.followers != null ? Math.max(0.6, (l.followers / max) * 100) : 0;
      const val = l.followers != null
        ? passportNumber(buildPassport({ kind: 'followers', platform: 'spotify', value: l.followers, handle: l.name, dataDate: l.followersAt, scope: 'playlist' }), { size: 'row' })
        : '<span class="mpl2-absent">not shown</span>';
      const meta = [
        l.curator ? _curator(l.curator) : null,
        e(l.pitchedDay ? `pitched ${fmtDay(l.pitchedDay)}` : 'pitch date unknown'),
        e(l.approvedBy ? `approved by ${fmtDay(l.approvedBy)}` : 'approved'),
      ].filter(Boolean).join(' · ');
      return `<li class="mpl2-lad__r"><div class="mpl2-lad__l"><span class="mpl2-lad__n">${e(l.name)}</span><span class="mpl2-lad__m">${meta}</span></div>`
        + `<div class="mpl2-lad__bar" aria-hidden="true"><span style="inline-size:${w.toFixed(2)}%"></span></div>`
        + `<div class="mpl2-lad__v">${val}</div></li>`;
    }).join('');
    const ticks = p.ticks.map((t) => `<span style="inset-inline-start:${((t / (p.ladderTop || 1)) * 100).toFixed(2)}%">${e(fmtCount(t))}</span>`).join('');
    const src = p.ladder.some((l) => l.followersFrom === 'snapshot') ? 'followers from dated readings where stored, otherwise as Daily Playlists last showed them' : 'followers as Daily Playlists last showed them';
    ladder = `<h3 class="mpl2-h3">Playlist size · followers <span class="mpl2-h3__s">${e(src)}</span></h3>`
      + `<ol class="mpl2-lad" aria-label="${e(`Followers of the ${p.ladder.length} playlists that approved ${song.title}`)}">${rows}</ol>`
      + `<div class="mpl2-lad__axis" aria-hidden="true"><span></span><div class="mpl2-lad__ticks">${ticks}</div><span></span></div>`
      + '<p class="mpl2-note">One bar per playlist, on one linear scale. Followers are never added up: one listener can follow several playlists. '
      + (p.ladder.some((l) => l.followersFrom !== 'snapshot') ? 'Figures from pitch records are not dated. ' : '')
      + (p.eventsStatus === 'ok' ? '“Approved by” is the first capture that saw the approval.' : '') + '</p>';
  } else {
    ladder = `<p class="mpl2-quiet">${e(`No playlist has approved “${song.title}” yet.`)}</p>`;
  }
  return `<section class="mpl2-card mpl2-pitched"><header class="mpl2-card__head"><h2 class="mpl2-card__t">Pitched</h2><p class="mpl2-card__s">${e(song.title)}</p></header>`
    + `<div class="mpl2-chips">${chips}</div>`
    + (p.dpAt ? `<p class="mpl2-note mpl2-note--tight">${e(`Daily Playlists statuses as of ${fmtDay(p.dpAt)}`)}</p>` : '')
    + ladder + '</section>';
}

// ── the matrix ──────────────────────────────────────────────────────────────

// A matrix row's followers figure: its own number host on the playlist's one
// key (the matrix groups by it, and Pitching's rows use it). A dated reading
// keeps its date (WB I-4); a pitch record's figure says it is not dated. A
// missing count is a gap, no menu.
function _followers(r, ctx) {
  if (r.followers == null) return `${kit.gapMark({ label: 'Followers not recorded' })} followers`;
  const v = fmtCount(r.followers);
  const fig = followersFigure({
    key: r.key, from: r.followersFrom, id: r.followersId, at: r.followersAt,
    playlist: r.playlist, platformName: playlistPlatformName(r.platformKey),
  });
  const host = numAttrs({
    ref: fig.ref, value: v, label: fig.label, asOf: fig.asOf,
    accountId: ctx && ctx.activeArtistId ? ctx.activeArtistId : null,
  });
  return `<span class="n"${host}>${e(v)}</span> followers`;
}

function _matrix(vm, ctx) {
  const m = vm.matrix;
  const cur = vm.song ? vm.song.key : '';
  const who = vm.artistFirst ? `${vm.artistFirst}’s` : 'the artist’s';
  const head = `<header class="mpl2-card__head"><h2 class="mpl2-card__t">Which playlists took which songs</h2>`
    + `<p class="mpl2-card__s">${e(`playlists that approved 3 or more of ${who} songs${m.dpAt ? ' · Daily Playlists as of ' + fmtDay(m.dpAt) : ''}`)}</p></header>`;
  if (!m.rows.length) {
    return `<section class="mpl2-card mpl2-matrix">${head}<p class="mpl2-quiet">No playlist has approved three of these songs yet.</p></section>`;
  }
  const cols = m.cols.map((s) => `<th scope="col" class="mpl2-mx__c${s.key === cur ? ' is-cur' : ''}"${s.key === cur ? ' aria-current="true"' : ''}>`
    + `<button type="button" class="mpl2-mx__cb" data-action="playlists-song" data-song="${e(s.key)}">${e(s.title)}${s.album ? `<span class="mpl2-mx__al">${e(s.album)}</span>` : ''}</button></th>`).join('');
  const rows = m.rows.map((r) => `<tr><th scope="row" class="mpl2-mx__rh"><span class="mpl2-st__n">${e(r.playlist)}</span>`
    + `<span class="mpl2-st__k">${[r.curator ? _curator(r.curator) : null, _followers(r, ctx), e(`${r.approvals} approved`)].filter(Boolean).join(' · ')}</span></th>`
    + r.cells.map((c) => `<td class="mpl2-mx__v${c.song === cur ? ' is-cur' : ''}">${MARK[c.state]}<span class="mpl2-vh">${e(MARK_WORDS[c.state])}</span></td>`).join('')
    + '</tr>').join('');
  const legend = ['approved', 'declined', 'awaiting', 'none']
    .map((k) => `<span class="mpl2-key">${MARK[k]}${e(MARK_WORDS[k])}</span>`).join('');
  return `<section class="mpl2-card mpl2-matrix">${head}`
    + `<div class="mpl2-mx__scroll"><table class="mpl2-mx"><caption class="mpl2-vh">${e(`Answers from each playlist, song by song, oldest release first`)}</caption>`
    + `<thead><tr><th scope="col" class="mpl2-mx__rh">Playlist</th>${cols}</tr></thead><tbody>${rows}</tbody></table></div>`
    + `<div class="mpl2-legend" aria-label="Key">${legend}</div></section>`;
}

/**
 * renderMusicPlaylists(vm, { pitchesFailed, ctx }) → the Playlists screen.
 */
export function renderMusicPlaylists(vm, { pitchesFailed = false, ctx = {} } = {}) {
  // Live-look fix (controller ruling 2026-11-17): the way back to Pitching,
  // the page whose head carries the door here.
  const back = `<button type="button" class="btn sm ghost mpl2-back" data-action="music-subnav-select" data-value="pitching">${icon('chevron-left', { size: 12 })} Pitching</button>`;
  const title = `<header class="mpl2-head"><div class="mpl2-head__main">${pageTitle({ text: 'Playlists' })}<p class="mpl2-sub">Where your songs live</p></div>${back}`;
  if (pitchesFailed || !vm) {
    return `<div class="page mpl2" data-rail="collapsed">${title}</header>${kit.banner({
      tone: 'broken', text: 'Pitch records could not be read.',
      action: { label: 'Retry', action: 'music-section-set', dataAttrs: { value: 'playlists' } },
    })}</div>`;
  }
  if (!Array.isArray(vm.songs) || !vm.songs.length) {
    // With no pitched song the Apple editorial placements (U22) still show:
    // the platforms chose them, no pitch did. A reader Mac is offered no write.
    const action = canWriteOwnerData(ctx) ? { label: 'Log a pitch…', action: 'playlisting-log-pitch' } : null;
    return `<div class="page mpl2" data-rail="collapsed">${title}</header>${kit.emptyState({ line: 'No song pitched yet.', action })}`
      + _editorialOnly(vm) + '</div>';
  }
  return `<div class="page mpl2" data-rail="collapsed">${title}${_switcher(vm)}</header>`
    + (vm.snapshotNote ? `<p class="mpl2-note">${e(vm.snapshotNote)}</p>` : '')
    + `<div class="mpl2-lanes">${_chosen(vm, ctx)}${_pitched(vm)}</div>`
    + _matrix(vm, ctx)
    + '</div>';
}
