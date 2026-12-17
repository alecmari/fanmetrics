// screens/roster/view.js — Roster: the weekly check across artists
// (DESIGN-1.6 §5.10; optimize-16 wave 2b-1, unit 2.10, 2026-09-25).
//
// One real table, one row per artist, one shared pair of days per metric
// family (the lede names them). Columns: §5.10's five data tracks, Artist ·
// Followers · Spotify monthly listeners · Spotify streams · Top post this
// week. The week's posts per platform are a line in the Top post cell and
// the writer's oldest capture a line in the Artist cell (§5.10 cell 1), so
// the tracks fit 1280–1728 with the sidebar open and the heads stay pinned
// (2026-09-27 W2 integration). Width adds content, never bigger boxes: at
// ≥ 2200 the Followers cell shows up to 10 accounts and taller sparklines
// (container queries on `.rst-tbl`, the table's own box).
//
// A size flag's door opens the shared jump card (components/jump-card.js,
// §4.5) in a row under the artist: the posts published between the two
// readings, and one door, "Open these posts in Content".
//
// renderRosterTable(vm, ctx) is the table alone (no page head or footer), so
// another screen (Today) can draw the same roster table.
//
// Every number is a passport cell (components/passport.js); every date and
// number is formatted by lib/passport-format.js in adapter.js; charts are the
// chart kernel's sparklines (components/chart-kernel.js renderSpark). Nothing
// here adds figures across accounts, platforms or artists.
//
// Every cell opens its home (the cell is a delegated `open-artist-at` target;
// a door button inside it keeps that reachable by keyboard). Numbers open the
// About card (passport:open). Writer-only controls (Add artist…, Edit…, the
// Oldest capture track) are removed for readers, never disabled.
//
// The retired roster (placard grid, fixture coverage dots and momentum
// traces, the reach level, the compare rail) is deleted with this file's
// rewrite: it only ever drew on test data (AUDIT-PLAN "Roster").
import { escapeHtml, bidi } from '../../lib.js';
import { icon } from '../../icons.js';
import { avatar } from '../../components/ui.js';
import { infoTip } from '../../components/figure-kit.js';
import { sourceGlyph, passportNumber, deltaChip } from '../../components/passport.js';
import { absent, routeAbsence } from '../../components/absence.js';
import { renderSpark, weeklyChange, renderWeeklySpark } from '../../components/chart-kernel.js';
import { weeklyMode, weeklyFaces, weeklyToggle } from '../../components/weekly-bars.js';
import { writerOnly, roleOf } from '../../state/collect-role.js';
import { coverSlot } from '../../cover-slots.js';
import { renderJumpCard } from '../../components/jump-card.js';
import { columnHeads, findJumpRow, rosterJumpModel } from './adapter.js';

const e = escapeHtml;

// Marks are SVG (never font glyphs): the switch ↻ and the size flag ⚑.
const SWITCH_SVG = '<svg class="rst-mk" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.9 4.6A4.1 4.1 0 0 0 2.4 3.4"/><path d="M2.3 1.4v2.2h2.2"/><path d="M2.1 7.4a4.1 4.1 0 0 0 7.5 1.2"/><path d="M9.7 10.6V8.4H7.5"/></svg>';
const FLAG_SVG = '<svg class="rst-mk" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 1.2v9.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M3.2 1.8h6.2l-1.5 2.3 1.5 2.3H3.2z" fill="currentColor"/></svg>';
const CHEV = icon('chevron-right', { size: 12 });

function _door(o) {
  const attrs = [`data-action="open-artist-at"`, `data-artist-id="${e(o.artistId)}"`, `data-route="${e(o.route)}"`];
  if (o.seg) attrs.push(`data-seg="${e(o.seg)}"`);
  if (o.section) attrs.push(`data-section="${e(o.section)}"`);
  if (o.postId != null) attrs.push(`data-post-id="${e(String(o.postId))}"`);
  return attrs.join(' ');
}

const HOMES = Object.freeze({
  today: { route: 'today', label: 'Today' },
  audience: { route: 'explore', seg: 'audience', label: 'Audience' },
  music: { route: 'music', section: 'catalog', label: 'Music' },
  content: { route: 'content', label: 'Content' },
});

function _home(key, artistId, extra = {}) {
  return _door({ artistId, ...HOMES[key], ...extra });
}

function _doorBtn(key, artistId, label, extra = {}) {
  return `<button type="button" class="rst-door" ${_home(key, artistId, extra)}>${e(label)}${CHEV}</button>`;
}

function _cellError() {
  return '<p class="rst-cellerr"><span aria-hidden="true">—</span> couldn’t read this'
    + ' <button type="button" class="rst-link" data-action="roster-retry">Retry</button></p>';
}

// ── head ────────────────────────────────────────────────────────────────────

// Returns escaped HTML. FU-BOOT rev2 (critic N5): a single artist's name is
// isolated so a right-to-left name can't reorder the rest of the label.
function _presentLabel(n, first) {
  if (n === 2) return 'Present both artists';
  if (n > 2) return `Present all ${e(String(n))} artists`;
  return n === 1 && first ? `Present ${bidi(first)}` : 'Present';
}

function _head(vm, ctx, { loading = false } = {}) {
  let lede;
  if (Array.isArray(vm.lede) && vm.lede.length) {
    lede = `<p class="rst-lede">${vm.lede.map((p) => (p.strong ? `<b class="n">${e(p.t)}</b>` : e(p.t))).join('')}</p>`;
  } else if (loading) {
    // The lede's two lines, held while the comparison days load.
    lede = '<p class="rst-lede">Is each artist growing? <span class="rst-sk rst-sk--inline" style="width:22ch"></span><br>'
      + '<span class="rst-sk rst-sk--inline" style="width:34ch"></span></p>';
  } else {
    lede = '<p class="rst-lede">Is each artist growing?</p>';
  }
  const add = writerOnly(ctx, '<button type="button" class="btn rst-btn" data-action="open-add-artist">Add artist…</button>');
  let present = '';
  if (vm.count) {
    present = `<button type="button" class="btn primary rst-btn" data-action="roster-present">${_presentLabel(vm.count, vm.artists[0] && vm.artists[0].name)}</button>`;
  } else if (loading && vm.expected) {
    // Same button, same place, not yet pressable: the page does not shift.
    present = `<button type="button" class="btn primary rst-btn" disabled aria-disabled="true">${_presentLabel(vm.expected, null)}</button>`;
  }
  return `<header class="rst-head"><div class="rst-head__t"><h1 class="rst-title">Roster</h1>${lede}</div>`
    + `<div class="rst-head__a">${add}${present}</div></header>`;
}

// ── table scaffolding ───────────────────────────────────────────────────────

const COL_CLASS = Object.freeze({
  artist: 'art', followers: 'fol', listeners: 'num', streams: 'num', post: 'post',
});

function _cols(heads) {
  return '<colgroup>' + heads.map((h) => `<col class="rst-col rst-col--${e(COL_CLASS[h.key] || 'num')}">`).join('') + '</colgroup>';
}

/** The heads this viewer sees (a `writer` head is removed for readers). */
function _visibleHeads(heads, ctx) {
  const writer = roleOf(ctx) !== 'reader';
  return (Array.isArray(heads) ? heads : []).filter((h) => writer || !h.writer);
}

function _thead(heads) {
  return '<thead><tr>' + heads.map((h) => `<th scope="col" class="rst-th rst-th--${e(h.key)}">`
    + `<span class="rst-th__t">${e(h.title)}</span>`
    + (h.basis ? `<span class="rst-th__b">${infoTip(h.basis, { label: h.title })}</span>` : '')
    + (h.key === 'followers' ? weeklyToggle('followers', weeklyMode('followers'), { label: 'Followers lines show' }) : '')
    + '</th>').join('') + '</tr></thead>';
}

function _table(heads, body, caption) {
  return `<div class="rst-tbl"><div class="rst-plate"><table class="rst-table"><caption class="pp-vh">${e(caption)}</caption>${_cols(heads)}${_thead(heads)}<tbody>${body}</tbody></table></div></div>`;
}

// ── cells ───────────────────────────────────────────────────────────────────

// §5.10 cell 1, writers: "Oldest capture: SubmitHub · 101 days", one line
// that wraps only between the source and its age (the age and its separator
// are one unit, so a "·" is never left alone). A door to Connections.
function _oldestLine(h) {
  if (!h || h.state === 'unavailable') return '<p class="rst-old rst-old--q"><span aria-hidden="true">—</span> collection status not read</p>';
  if (h.state !== 'ok') return '';
  const more = h.moreText && /overdue/.test(h.moreText) ? `, ${h.moreText}` : '';
  return `<p class="rst-old"><button type="button" class="rst-old__b" data-action="route" data-route="connections"`
    + ` aria-label="${e(`Oldest capture: ${h.label}, ${h.ageDays} ${h.ageText}${h.overdue ? ', overdue' : ''}${more}. Open Connections`)}">`
    + `Oldest capture: <span class="rst-old__l">${e(h.label)}</span> `
    + `<span class="rst-nw${h.overdue ? ' rst-old__late' : ''}">· <span class="n">${e(String(h.ageDays))}</span> ${e(h.ageText)}</span></button></p>`;
}

function _artistCell(a, ctx) {
  const writer = writerOnly(ctx, `<button type="button" class="btn sm rst-edit" data-action="open-edit-artist" data-artist-id="${e(a.id)}" aria-label="Edit ${e(a.name)}: accounts and history">Edit…</button>`
    + _oldestLine(a.health));
  const reader = ctx && ctx.collectRole === 'reader' && a.asOfText ? `<p class="rst-art__asof">${e(a.asOfText)}</p>` : '';
  const newer = a.newerText ? `<p class="rst-art__newer">${e(a.newerText)}</p>` : '';
  return `<th scope="row" class="rst-c rst-c--art" ${_home('today', a.id)}>`
    + `<div class="rst-art">${avatar(a.name, 28)}`
    + `<button type="button" class="rst-art__name" ${_home('today', a.id)}>${bidi(a.name)}</button></div>`
    + (a.countSentence ? `<p class="rst-art__count">${e(a.countSentence)}</p>` : '')
    + `<p class="rst-art__names">${e(a.namesLine)}</p>`
    + `<div class="rst-art__x">${writer}${reader}${newer}</div></th>`;
}

// 2026-09-27 optimize-16 w2c: the Followers cell draws each account's weekly
// change by default (bars on a zero line, the usual week a faint band, this
// week highlighted); the running total (the kernel's line spark) is one click
// away in the column head, remembered for the 'followers' family. This
// week's bar is the row's own comparison (same shared base day), so the bar
// and the change printed beside it are one number (renderWeeklySpark refuses
// otherwise, and the line is shown instead).
const SPARK_W = 96;
const SPARK_H = 28;

function _spark(r, mode) {
  const s = r.spark;
  const p = r.passport;
  let line = '';
  let bars = '';
  if (s && s.series && s.window && p && p.value && p.value.n != null) {
    try { line = renderSpark(s.series, { window: s.window, value: p.value.n, width: SPARK_W, height: SPARK_H, sample: 'weekly' }); } catch (_) { line = ''; }
  }
  if (s && s.series && s.window) {
    const c = p && p.compare ? p.compare : null;
    const same = c && c.sameSource !== false && c.from && c.to && c.from.date && c.to.date && typeof c.delta === 'number';
    try {
      const m = weeklyChange(s.series, {
        window: s.window,
        baseDate: same ? c.from.date : null,
        endDate: same ? c.to.date : null,
        usual: c && c.usual && c.usual.median != null ? c.usual : null,
      });
      bars = renderWeeklySpark(m, { width: SPARK_W, height: SPARK_H, ...(same ? { change: c.delta } : {}) });
    } catch (_) { bars = ''; }
  }
  return `<span class="rst-fr__sp">${weeklyFaces('followers', mode, { bars, total: line })}</span>`;
}

function _jumpId(a, r) {
  return `rst-jump-${String(a.id).replace(/[^A-Za-z0-9_-]/g, '')}-${String(r.key).replace(/[^A-Za-z0-9_-]/g, '')}`;
}

function _followerRow(r, a, open, mode) {
  const who = `<span class="rst-fr__top"><button type="button" class="rst-fr__h" ${_home('audience', a.id)}>${e(r.handle)}</button>`
    + (r.persona ? `<span class="rst-fr__per">${e(r.persona)}</span>` : '') + '</span>';
  let change = '';
  let sub = '';
  if (r.state === 'switch') {
    // No delta across a source switch: the switch is said in words under the
    // handle, with the first reading of the new measure.
    sub = `<span class="rst-sw">${SWITCH_SVG}<span>${e(r.switchText || 'measure changed')}</span></span>`
      + (r.switchSub ? `<span class="rst-fr__sub">${e(r.switchSub)}</span>` : '');
  } else if (r.state === 'not_read') {
    change = `<span class="rst-fr__none">${e(r.notRead || 'no reading in this window')}</span>`;
  } else if (r.state === 'absent') {
    change = absent('not_captured_yet', null, { size: 'inline' });
  } else {
    change = deltaChip(r.passport, { density: 'inline', basis: false, flag: !r.flag, over: true });
    const to = passportNumber(r.passport, { size: 'micro' });
    sub = r.rangeFrom
      ? `<span class="rst-fr__sub n">${e(r.rangeFrom)} <span class="rst-nw">→ ${to}</span></span>`
      : (r.passport && r.passport.value && r.passport.value.n != null ? `<span class="rst-fr__sub n">${to}</span>` : '');
  }
  const flag = r.flag
    ? `<p class="rst-flag">${FLAG_SVG}<span>${e(r.flag)}</span>`
      + (r.flagDoor
        ? ` <span class="rst-flag__sep" aria-hidden="true">·</span> <button type="button" class="rst-link" data-action="roster-jump"`
          + ` data-artist-id="${e(a.id)}" data-key="${e(r.key)}" aria-expanded="${open === r.key ? 'true' : 'false'}" aria-controls="${e(_jumpId(a, r))}">`
          + `${_keepLast(r.flagDoor)}</button>`
        : '')
      + '</p>'
    : '';
  return `<li class="rst-fr" data-tier="${e(r.tier)}" data-state="${e(r.state)}">`
    + `<span class="rst-fr__g">${sourceGlyph(r.platform, { size: 'row' })}</span>`
    + `<span class="rst-fr__who">${who}${sub}</span>`
    + `<span class="rst-fr__d">${change}</span>`
    + _spark(r, mode)
    + flag
    + '</li>';
}

function _followersCell(a, open, mode = weeklyMode('followers')) {
  const f = a.followers;
  let body;
  if (f.state === 'error' || a.errors.followers) body = _cellError();
  else if (!f.rows.length) {
    body = `<p class="rst-quiet">${e(f.reason === 'no_accounts' ? 'No social accounts connected' : 'Not enough readings in this window')}</p>`;
  } else {
    const more = (n, tier) => (n > 0
      ? `<button type="button" class="rst-more" data-tier="${tier}" ${_home('audience', a.id)}>${e(`${n} more ${n === 1 ? 'account' : 'accounts'}`)}${CHEV}</button>`
      : '');
    body = `<ul class="rst-fl" aria-label="${e(`Followers, ${a.name}`)}">${f.rows.map((r) => _followerRow(r, a, open, mode)).join('')}</ul>`
      + more(f.moreNarrow, 'narrow') + more(f.moreWide, 'wide');
  }
  return `<td class="rst-c rst-c--fol" ${_home('audience', a.id)}>${body}</td>`;
}

function _spotifyCell(cell, a, which) {
  const home = which === 'listeners' ? 'audience' : 'music';
  const label = which === 'listeners' ? 'Audience' : 'Music';
  let body;
  if (cell.state === 'error' || a.errors.spotify) body = _cellError();
  else if (cell.state === 'absent' || !cell.passport) {
    body = absent(cell.reason === 'not_collected' ? 'not_collected' : 'not_captured_yet', null, { size: 'hero' });
  } else if (cell.state === 'too_new') {
    body = `<div class="rst-big">${passportNumber(cell.passport, { size: 'row' })}</div>`
      + `<p class="rst-sub">${e(cell.asOfText || '')}</p><p class="rst-sub">Not enough readings in this window</p>`;
  } else {
    body = `<div class="rst-big">${passportNumber(cell.passport, { size: 'row' })}</div>`
      + (cell.state === 'not_read'
        ? `<p class="rst-sub">${e(cell.notRead || '')}</p>`
        : `<div class="rst-dl">${deltaChip(cell.passport, { density: 'inline' })}</div>`)
      + (cell.asOfText ? `<p class="rst-sub">${e(cell.asOfText)}</p>` : '')
      + (cell.swingText ? `<p class="rst-sub">${e(cell.swingText)}</p>` : '');
  }
  return `<td class="rst-c rst-c--num" ${_home(home, a.id)}>${body}${_doorBtn(home, a.id, label)}</td>`;
}

// The top post (§5.10 cell 5). With the real artwork (media:cover resolved)
// the cover sits in its own grid column beside the type line, caption and
// figure (never a float the text wraps around); in a narrow cell the cover
// sits above the text. Without artwork the fallback is a text card, the one
// Content's grid draws: the caption itself on a quiet plate at the cell's
// width, so the caption is printed once. A post with no caption still gets
// its card ("No caption"), so the slot never vanishes. The whole block is one
// cover slot: when a pending cover lands, the block is redrawn with the
// artwork (cover-slots.js).
//
// The figure never breaks mid-phrase: "1,094 views", "(4 days old)" and
// "· as of Sep 21" are each one unit. Captions carry no added quote marks,
// so a clamped caption never leaves one unclosed.
function _figure(t) {
  let age = '';
  if (t.ageText) {
    const m = /^(.*?)\s*(\([^)]*\))$/.exec(t.ageText);
    age = m ? ` <span>${e(m[1])}</span> <span class="rst-nw">${e(m[2])}</span>` : ` <span>${e(t.ageText)}</span>`;
  }
  return `<p class="rst-post__fig"><span class="rst-nw">${passportNumber(t.passport, { size: 'micro' })} ${e(t.noun)}</span>`
    + age
    + (t.asOfText ? ` <span class="rst-nw rst-post__asof">· ${e(t.asOfText)}</span>` : '') + '</p>';
}

function _postBlock(t, mediaCache) {
  const cached = t.cover ? (mediaCache || {})[t.cover] : null;
  const art = cached && cached !== 'pending' && cached !== 'error' ? cached : null;
  const type = `<p class="rst-post__t">${sourceGlyph(t.platform, { size: 'row' })}<span>${e(t.typeWord)}`
    + (t.pubText ? ` <span class="rst-nw">· ${e(t.pubText)}</span>` : '') + '</span></p>';
  if (art) {
    // .rst-post is the size container; the grid is its child (a container
    // query never styles the container itself).
    return `<div class="rst-post rst-post--art"><div class="rst-post__g"><span class="rst-post__art"><img src="${e(art)}" alt="" loading="lazy" decoding="async"></span>`
      + `<div class="rst-post__tx">${type}`
      + (t.caption ? `<p class="rst-post__cap">${e(t.caption)}</p>` : '') + _figure(t) + '</div></div></div>';
  }
  return `<div class="rst-post rst-post--text">${type}`
    + `<p class="rst-post__card${t.caption ? '' : ' is-empty'}"><span class="rst-post__cq">${e(t.caption || 'No caption')}</span></p>${_figure(t)}</div>`;
}

// §5.10 cell 6, folded under the top post: the week's posts counted per
// platform (never summed), each a glyph and its count; the platform's name is
// said to assistive tech and on hover.
function _weekLine(a) {
  const pw = a.postsThisWeek;
  if (!pw || pw.state === 'error' || !pw.items || !pw.items.length) return '';
  const label = `Posts ${pw.windowText || 'this week'}`;
  return `<p class="rst-pw" aria-label="${e(`${label}, per platform`)}"><span class="rst-pw__l">${e(label)}</span> `
    + pw.items.map((x) => `<span class="rst-pw__i" title="${e(`${x.name}: ${x.count}`)}">`
      + `${sourceGlyph(x.platform, { size: 'micro', label: false })}<span class="pp-vh">${e(x.name)}</span>`
      + `<span class="rst-pw__c n">${e(String(x.count))}</span></span>`).join('<span class="rst-pw__s" aria-hidden="true"> </span>')
    + '</p>';
}

function _postCell(a, ctx) {
  const t = a.topPost;
  let post;
  if (t.state === 'error' || a.errors.posts) post = _cellError();
  else if (t.state === 'ok') {
    const media = ctx && ctx.mediaCache;
    post = (t.cover ? coverSlot(t.cover, () => _postBlock(t, media), media) : _postBlock(t, media))
      + (t.words ? `<p class="rst-post__vs${t.muted ? ' is-muted' : ''}">${e(t.words)}</p>` : '')
      + (t.reasonText ? `<p class="rst-post__vs is-muted">${e(t.reasonText)}</p>` : '')
      + (t.metricLabel ? `<p class="rst-post__vs is-muted">${e(t.metricLabel)}</p>` : '')
      + (t.timing ? `<p class="rst-timing">${e(t.timing)}</p>` : '')
      + `<p class="rst-post__open"><button type="button" class="rst-link" ${_home('content', a.id, { postId: t.postId })}>Open this post${CHEV}</button></p>`
      + _weekLine(a);
  } else if (t.state === 'no_figures') {
    post = '<p class="rst-quiet">Posts this week have no figures captured yet</p>' + _weekLine(a);
  } else if (t.state === 'no_window') {
    post = '<p class="rst-quiet">Not enough readings in this window</p>';
  } else {
    post = '<p class="rst-quiet">No posts this week</p>';
  }
  return `<td class="rst-c rst-c--post" ${_home('content', a.id)}>${post}</td>`;
}

// A link's last word and its chevron wrap together (never a lone chevron).
function _keepLast(text) {
  const t = String(text || '');
  const i = t.lastIndexOf(' ');
  return i < 0 ? `<span class="rst-nw">${e(t)}${CHEV}</span>`
    : `${e(t.slice(0, i + 1))}<span class="rst-nw">${e(t.slice(i + 1))}${CHEV}</span>`;
}

// The jump card's row under the artist (§4.5): full width, the card set
// under the Followers track. While the posts are read the card shows its
// sentence and says it is reading; a failed read says so and keeps the card.
function _jumpRow(a, ctx, n, now) {
  const j = ctx && ctx.rosterJump;
  if (!j || String(j.artistId) !== String(a.id)) return '';
  const found = findJumpRow({ artists: [a] }, a.id, j.key);
  if (!found) return '';
  const m = rosterJumpModel(found.row, j, { mediaCache: ctx.mediaCache });
  if (!m) return '';
  let note = '';
  if (j.status === 'loading' && m.expected) note = `<p class="rst-jnote">Reading the ${e(m.expected === 1 ? 'post' : `${m.expected} posts`)}…</p>`;
  else if (j.status === 'error') note = '<p class="rst-jnote"><span aria-hidden="true">—</span> Couldn’t read these posts. <button type="button" class="rst-link" data-action="roster-jump-retry">Retry</button></p>';
  else if (j.status === 'ready' && m.expected > m.posts.length) {
    const miss = m.expected - m.posts.length;
    note = `<p class="rst-jnote">${e(`${miss} of the ${m.expected} posts ${miss === 1 ? 'is' : 'are'} not in this Mac’s post list.`)}</p>`;
  }
  return `<tr class="rst-jrow" data-artist-id="${e(a.id)}"><td class="rst-jcell" colspan="${n}">`
    + `<div class="rst-jwrap" id="${e(_jumpId(a, found.row))}" role="region" aria-label="${e(`Unusual jump, ${found.row.handle}`)}">`
    + renderJumpCard(m, { now }) + note
    + '<button type="button" class="rst-link rst-jclose" data-action="roster-jump" data-artist-id="' + e(a.id) + '" data-key="' + e(found.row.key) + '" aria-expanded="true">Close</button>'
    + '</div></td></tr>';
}

function _row(a, ctx, n, now) {
  const j = ctx && ctx.rosterJump;
  const open = j && String(j.artistId) === String(a.id) ? j.key : null;
  return `<tr class="rst-row${open ? ' is-jump-open' : ''}" data-artist-id="${e(a.id)}">${_artistCell(a, ctx)}${_followersCell(a, open)}`
    + `${_spotifyCell(a.listeners, a, 'listeners')}${_spotifyCell(a.streams, a, 'streams')}${_postCell(a, ctx)}</tr>`
    + _jumpRow(a, ctx, n, now);
}

// ── footer ──────────────────────────────────────────────────────────────────

function _footer(vm) {
  const notes = (vm.notes || []).concat(vm.hiddenNotes || []);
  if (!notes.length) return '';
  return `<footer class="rst-foot"><ul>${notes.map((n) => `<li>${e(n)}</li>`).join('')}</ul></footer>`;
}

// ── states ──────────────────────────────────────────────────────────────────

// The skeleton is the loaded page's geometry (§3 states): the same heads and
// basis lines, the same cells with their rows at their loaded heights (six
// follower lines, the post's thumbnail, the ticks), so nothing moves when
// the data lands.
function _skBars(ws, cls = '') {
  return ws.map((w) => `<span class="rst-sk${cls}" style="width:${w}%"></span>`).join('');
}

function _skeletonRow(ctx, heads) {
  const fr = (w) => '<li class="rst-fr rst-fr--sk"><span class="rst-sk rst-sk--g"></span>'
    + `<span class="rst-fr__who"><span class="rst-sk rst-sk--t" style="width:${w}%"></span><span class="rst-sk rst-sk--s" style="width:${Math.round(w * 0.7)}%"></span></span>`
    + '<span class="rst-sk rst-sk--d"></span><span class="rst-sk rst-sk--sp"></span></li>';
  const num = '<td class="rst-c rst-c--num"><span class="rst-sk rst-sk--big"></span>'
    + `${_skBars([70], ' rst-sk--t')}${_skBars([80, 55], ' rst-sk--s')}</td>`;
  const cells = {
    artist: '<th scope="row" class="rst-c rst-c--art"><div class="rst-art"><span class="rst-sk rst-sk--av"></span>'
      + '<span class="rst-sk rst-sk--name"></span></div>'
      + `<div class="rst-art__sk">${_skBars([88, 50], ' rst-sk--s')}</div>`
      + writerOnly(ctx, '<span class="rst-sk rst-sk--btn"></span><span class="rst-sk rst-sk--s rst-sk--old"></span>') + '</th>',
    followers: `<td class="rst-c rst-c--fol"><ul class="rst-fl">${[62, 70, 54, 66, 58, 64].map(fr).join('')}</ul></td>`,
    listeners: num,
    streams: num,
    post: `<td class="rst-c rst-c--post"><div class="rst-post">${_skBars([55], ' rst-sk--s')}<span class="rst-post__card rst-sk--card"></span>`
      + `${_skBars([80], ' rst-sk--t')}</div>${_skBars([90, 60], ' rst-sk--s')}${_skBars([45], ' rst-sk--s')}${_skBars([70], ' rst-sk--s')}</td>`,
  };
  return '<tr class="rst-row rst-row--sk" aria-hidden="true">' + heads.map((h) => cells[h.key] || '').join('') + '</tr>';
}

// The two route-plane absences sit on the shared absence plate (the
// foreground-ownership ledger: a settled route sentence has a home above the
// ambient).
function _emptyState(ctx) {
  return routeAbsence('<div class="rst-empty"><p>No artists in this workspace yet.</p>'
    + writerOnly(ctx, '<button type="button" class="btn primary sm" data-action="open-add-artist">Add your first artist…</button>')
    + '</div>');
}

function _errorState() {
  return routeAbsence('<div class="rst-error" role="alert"><p><span aria-hidden="true">—</span> Couldn’t read the roster.</p>'
    + '<button type="button" class="btn sm" data-action="roster-retry">Retry</button></div>');
}

function _page(inner, state, ctx) {
  const role = roleOf(ctx);
  return `<div class="page roster-page rst rst--${e(role)}" data-scroll-edge="hard" data-rst-state="${e(state)}"${state === 'loading' ? ' aria-busy="true"' : ''}>${inner}</div>`;
}

/**
 * renderRoster(vm, ctx) → HTML. vm: adapter.buildRosterVM output. ctx:
 * collectRole (writerOnly), mediaCache (top-post covers).
 */
export function renderRoster(vm, ctx = {}) {
  const model = vm && typeof vm === 'object' ? vm : { state: 'loading', artists: [], count: 0 };
  if (model.state === 'loading') {
    const heads = _visibleHeads(model.heads || columnHeads(null), ctx);
    const n = Math.max(1, Math.min(model.expected || 2, 6));
    return _page(_head({ count: 0, lede: null, artists: [], expected: model.expected || 0 }, ctx, { loading: true })
      + _table(heads, Array.from({ length: n }, () => _skeletonRow(ctx, heads)).join(''), 'Loading the roster'), 'loading', ctx);
  }
  if (model.state === 'error') {
    return _page(_head({ count: 0, lede: null, artists: [] }, ctx) + _errorState(), 'error', ctx);
  }
  if (model.state === 'empty') {
    return _page(_head({ count: 0, lede: null, artists: [] }, ctx) + _emptyState(ctx), 'empty', ctx);
  }
  return _page(_head(model, ctx) + renderRosterTable(model, ctx) + _footer(model), 'ready', ctx);
}

/**
 * renderRosterTable(vm, ctx) → the roster table alone (ready state): the
 * heads, one row per artist, an open jump card. For another screen (Today)
 * to draw the same table; the page head, lede and footer stay Roster's.
 */
export function renderRosterTable(vm, ctx = {}) {
  const model = vm && typeof vm === 'object' && Array.isArray(vm.artists) ? vm : { artists: [], heads: columnHeads(null) };
  const heads = _visibleHeads(model.heads, ctx);
  // (no spread of ctx: it may be the screen-ctx contract's enforcing Proxy)
  const body = model.artists.map((a) => _row(a, ctx, heads.length, model.now || null)).join('');
  return _table(heads, body, 'Each artist this week: followers by account, Spotify monthly listeners and streams, and the top post with the week’s posts per platform');
}
