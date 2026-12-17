// screens/today/widgets/desk-changed.js — 1.9 Plan D, Today Task 8: What
// changed (template `desk-changed`).
//
// THREE TABS, ONE ROW SHAPE. The head-right holds the kit's segmented control
// (Releases, Posts, Audience); the tab is a view switch, remembered on the
// tile (`cfg.tab`, a view knob: the board undo does not compare it, so a tab
// switch never breaks an older undo and is never undone itself). Every tab
// draws the same row: thumb (cover, or platform tile), name, sparkline,
// figure with its change chip. Two rows at 2x1, five at 2x2 (CHANGED_ROW_CAPS),
// then one "and N more" door. There is
// no lead card and no weekly bars on this tile (the hero is the one tile that
// draws weekly bars, with `annotate: false`).
//
//   Releases  the catalog's releases (Today's memo over the discography read,
//             widgets/streaming-snapshot.js loadCatalog), each release's own
//             combined gain over its own dates (the read model's
//             `combinedGain.gain`, the hero's basis), largest first. A release
//             with no measured gain is left out, never drawn as 0.
//   Posts     the captured posts lane (latest-posts.js capturedPosts), newest
//             first, each with its own headline figure. A post carries no
//             weekly change here, so no chip is drawn (absent is not zero).
//             The owner's caption is a quote.
//   Audience  every account's follower (or subscriber) change over the last
//             week, from the follower read Today already makes
//             (adapters/trends-adapter.js loadTrendsVM, one data.history call;
//             the shared audience-change primitive, same-source pairs only),
//             compared row by row, ordered by the size of the change, usual
//             or not; never added. A move Unusual moves draws (its bars:
//             the brief's ranked cards for this artist, desk-unusual.js) is
//             left out, so a move never shows in both tiles. A rounded
//             service (YouTube Music) shows "≈" on its figure and no chip.
//
// Every number carries numAttrs with its artist and a ref and label that name
// its window. Not read is a gap with words, never "none".

import { registerWidget, widgetHTML } from '../board.js';
import * as kit from '../../../components/kit/index.js';
import { numAttrs } from '../../../components/number-menu.js';
import { weeklyChange } from '../../../components/chart-kernel.js';
import { escapeHtml, resolveArtworkUrl } from '../../../lib.js';
import { fmtCount, fmtDay, fmtRounded, fmtSigned } from '../../../lib/passport-format.js';
import { APPROX_LEAD, isRoundedServiceKey } from '../../../adapters/_shared/platform-registry.js';
import { sourceCardFrom } from '../../../adapters/_shared/source-card.js';
import { platformAudienceChange } from '../../../adapters/_shared/audience-change.js';
import { loadTrendsVM } from '../../../adapters/trends-adapter.js';
import { loadCatalog } from './streaming-snapshot.js';
import { capturedPosts } from './latest-posts.js';
import { sparkSVG } from '../what-changed.js';
import { deskContext, setDeskSourceCard } from '../desk-context.js';
import { unusualModel } from './desk-unusual.js';
import { activeWorkspaceId, activeWorkspaceName, workspaces } from '../workspace.js';
import { deskPlatformTile, platformWords } from '../platform-mark.js';

export const CHANGED_ID = 'desk-changed';
export const CHANGED_TABS = Object.freeze([
  Object.freeze({ value: 'releases', label: 'Releases' }),
  Object.freeze({ value: 'posts', label: 'Posts' }),
  Object.freeze({ value: 'audience', label: 'Audience' }),
]);
const TAB_KEYS = CHANGED_TABS.map((t) => t.value);
const FOLLOWER_READ_DAYS = 30; // the follower read Today already makes (what-changed.js)
const WEEK_DAYS = 7;
const ARROW = ' → ';
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d);
const span = (from, to) => (isDay(from) && isDay(to) ? fmtDay(from.slice(0, 10)) + ARROW + fmtDay(to.slice(0, 10)) : '');

/** tabOf(cfg) -> the tab to show ('releases' when none or unknown). */
export function tabOf(cfg) {
  const t = cfg && typeof cfg.tab === 'string' ? cfg.tab : '';
  return TAB_KEYS.includes(t) ? t : 'releases';
}

// ── the moved weekly model (from brief-view.js; re-exported there until
// Task 13). Its usual-week words feed the row words; it draws no bars here.

/**
 * cardWeeklyModel(c) — a weekly-change model, ONLY when the card's own
 * evidence is a same-source reading series (no `marks.switch` inside the
 * evidence window) with more than one point; never a fabricated bar.
 */
export function cardWeeklyModel(c) {
  const ev = c && c.evidence;
  if (!ev || !Array.isArray(ev.points) || ev.points.length < 2) return null;
  if (ev.marks && ev.marks.switch) return null;
  const metricKind = (c.kind === 'streams' || c.kind === 'release') ? 'cumulative' : 'level';
  const cmp = ev.marks && ev.marks.compare;
  try {
    const m = weeklyChange(ev.points, {
      metricKind,
      platform: c.platform,
      // A release/streams card counts streams; the kernel's default noun is
      // "followers", which mislabelled the chart ("Spotify followers (total)").
      ...(metricKind === 'cumulative' ? { noun: 'streams' } : {}),
      window: ev.window || null,
      endDate: cmp ? cmp.to : null,
      baseDate: cmp ? cmp.from : null,
    });
    return (m && m.ok && m.bars.length) ? m : null;
  } catch (_) { return null; }
}

// ── models ───────────────────────────────────────────────────────────────────

// A lifetime key names a rounded service (YouTube Music) under any spelling:
// `youtubemusic`, `youtubeMusic`, `youtube_music`, a `_2` account suffix.
function lifetimeIsRounded(platforms) {
  return (Array.isArray(platforms) ? platforms : []).some((k) => isRoundedServiceKey(k));
}

function lifetimeOf(r) {
  if (isNum(r.totalNum)) return Number(r.totalNum);
  if (r.combinedLifetime && isNum(r.combinedLifetime.value)) return Number(r.combinedLifetime.value);
  return typeof r.total === 'number' && Number.isFinite(r.total) ? r.total : null;
}

/**
 * releaseRowsModel(releases) -> rows | null (null: not read). The row's figure
 * is the release's counted gain (review I1); its lifetime (the combined
 * lifetime, which adds every lane, a rounded one included) is only words in
 * the sub line, with "≈" when a rounded service is in it. No percent is ever
 * built from a lifetime and a gain over different services.
 */
export function releaseRowsModel(releases) {
  if (!Array.isArray(releases)) return null;
  const rows = [];
  for (const r of releases) {
    if (!r) continue;
    const cg = r.combinedGain && typeof r.combinedGain === 'object' ? r.combinedGain : null;
    if (!cg || !isNum(cg.gain) || Number(cg.gain) === 0) continue;
    rows.push({
      key: 'release:' + String(r.id == null ? r.title : r.id),
      kind: 'release',
      name: String(r.title || 'Untitled release'),
      artworkUrl: r.artworkUrl || null,
      // Live look: the discography adapter's `total` is a formatted string; its
      // number is `totalNum` (then the read model's lifetime value).
      level: lifetimeOf(r),
      change: Number(cg.gain),
      rounded: false,
      lifetimeRounded: lifetimeIsRounded(r.combinedLifetime && r.combinedLifetime.platforms),
      noun: 'streams',
      from: isDay(cg.fromDate) ? cg.fromDate.slice(0, 10) : null,
      to: isDay(cg.toDate) ? cg.toDate.slice(0, 10) : null,
      spark: Array.isArray(r.spark) ? r.spark.map(Number).filter((x) => Number.isFinite(x)) : [],
    });
  }
  rows.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  return rows;
}

/** postRowsModel(posts) -> rows | null (null: the lane has not been read). */
export function postRowsModel(posts) {
  if (!Array.isArray(posts)) return null;
  return posts.filter(Boolean).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).map((p) => ({
    key: 'post:' + String(p.i),
    kind: 'post',
    platformKey: String(p.bp || p.pk || ''),
    name: String(p.handle || p.bp || 'A post'),
    caption: typeof p.caption === 'string' ? p.caption.trim() : '',
    level: isNum(p.value) ? Number(p.value) : null,
    change: null,
    rounded: false,
    noun: p.metric ? String(p.metric) : '',
    from: null,
    to: isDay(p.date) ? String(p.date).slice(0, 10) : null,
    spark: [],
  }));
}

/**
 * audienceRowsModel(trendsVM, { unusual }) -> rows | null. One row per account
 * with a same-source change over the last week, largest change first; a
 * rounded service keeps its row with "≈" and no change, last. Accounts are
 * compared, never added.
 */
export function audienceRowsModel(trends, { unusual = [] } = {}) {
  if (!trends || !Array.isArray(trends.platforms)) return null;
  const skip = new Set((Array.isArray(unusual) ? unusual : []).filter(Boolean).map((u) => String(u.platformKey) + ':' + String(u.measure)));
  const rows = [];
  for (const p of trends.platforms) {
    if (!p || !p.platformKey) continue;
    let ch;
    try { ch = platformAudienceChange(p, { measure: 'followers', windowDays: WEEK_DAYS }); } catch (_) { ch = null; }
    if (!ch) continue;
    const measure = ch.measure === 'subscribers' ? 'subscribers' : 'followers';
    const key = String(p.platformKey) + ':' + measure;
    if (skip.has(key) || (measure === 'subscribers' && skip.has(String(p.platformKey) + ':followers'))) continue;
    const rounded = isRoundedServiceKey(p.basePlatform || p.platformKey) || isRoundedServiceKey(p.platformKey);
    const pts = Array.isArray(ch.points) ? ch.points : [];
    const last = pts.length ? pts[pts.length - 1] : null;
    const level = ch.to && isNum(ch.to.value) ? Number(ch.to.value) : (last && isNum(last.value) ? Number(last.value) : null);
    const change = !rounded && ch.ok && isNum(ch.change) ? Number(ch.change) : null;
    if (change === null && !rounded) continue; // no like-for-like pair: not a row
    if (rounded && level === null) continue;
    rows.push({
      key,
      kind: 'audience',
      platformKey: String(p.platformKey),
      base: String(p.basePlatform || p.platformKey),
      name: String(p.label || p.platformKey),
      level,
      change,
      rounded,
      approx: !!(ch.ok && ch.rounded),
      noun: measure,
      from: ch.from && isDay(ch.from.date) ? String(ch.from.date).slice(0, 10) : null,
      to: ch.to && isDay(ch.to.date) ? String(ch.to.date).slice(0, 10) : (last && isDay(last.date) ? String(last.date).slice(0, 10) : null),
      spark: pts.map((x) => Number(x && x.value)).filter((x) => Number.isFinite(x)),
    });
  }
  rows.sort((a, b) => {
    if (a.change === null && b.change === null) return 0;
    if (a.change === null) return 1;
    if (b.change === null) return -1;
    return Math.abs(b.change) - Math.abs(a.change);
  });
  return rows;
}

/**
 * unusualFromBrief(brief, artistId) -> [{ platformKey, measure }]: the audience
 * moves the Unusual moves tile draws for this artist (desk-unusual.js
 * unusualModel, the one list both tiles read), so a move is never in both
 * tiles and never in neither. The read model's cards carry their series as
 * `id` ("audience:<platformKey>").
 */
export function unusualFromBrief(brief, artistId) {
  if (!brief || typeof brief !== 'object') return [];
  const vm = unusualModel(brief, { artistId: artistId == null ? null : String(artistId) });
  return vm.moves.filter((m) => /^audience:/.test(m.id)).map((m) => ({
    platformKey: m.id.slice('audience:'.length),
    measure: m.kind === 'subscribers' ? 'subscribers' : 'followers',
  }));
}

// ── drawing ──────────────────────────────────────────────────────────────────

// Live look 2 (2026-11-17): the row is compact (dk-chg in 22-today-desk.css):
// name, sparkline and figure on one line, the sub line under them, no stat
// box. A row is about 40px, so two rows and the "and N more" door fit in the
// 2x1 card (about 126px) and five in the 2x2 card (about 312px).
export const CHANGED_ROW_CAPS = Object.freeze({ '2x1': 2, '2x2': 5 });
const capFor = (size) => CHANGED_ROW_CAPS[size] || CHANGED_ROW_CAPS['2x1'];
// The door under the rows opens the page that lists every row of the tab.
const DOORS = Object.freeze({
  releases: { route: 'music', section: 'catalog' },
  posts: { route: 'content' },
  audience: { route: 'explore' },
});

// Live look: a cover is never loaded from a remote address. Only the app's
// own `sa-cover://` resource or an inline image is drawn; a remote artwork
// URL shows the release's monogram tile (no fetch is started here).
const COVER_RESOURCE = /^sa-cover:\/\/[A-Za-z0-9_-]+$/;
function localCover(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  if (COVER_RESOURCE.test(raw)) return raw;
  return resolveArtworkUrl(raw, {});
}

function thumbHTML(r) {
  if (r.kind === 'release') return kit.coverTile({ title: r.name, artworkUrl: localCover(r.artworkUrl) });
  return deskPlatformTile(r.base || r.platformKey || 'platform', { size: 24 });
}

// The lifetime words under a release: "≈ 612,000 lifetime" when a rounded
// service is in it, "612,000 lifetime" when not, nothing when not read.
function lifetimeWords(r) {
  if (r.kind !== 'release' || !isNum(r.level)) return '';
  return (r.lifetimeRounded ? APPROX_LEAD : '') + fmtCount(r.level) + ' lifetime';
}

const cardIdFor = (artistId, r) => CHANGED_ID + '-' + (artistId || 'artist') + '-' + r.key;

// One source card per row (review I2), as the hero registers its own: the
// row's last reading day, rounded for a rounded service, the window it covers.
function registerRowCard(r, artistId) {
  const id = cardIdFor(artistId, r);
  const rounded = r.rounded || !!r.approx;
  const sentence = r.kind === 'release' && r.lifetimeRounded
    ? 'The gain counts exact services only. The lifetime includes a rounded service.'
    : '';
  const card = sourceCardFrom(
    { dataThrough: r.to || null, precision: rounded ? 'rounded' : 'exact', basis: r.change !== null ? 'window' : null },
    { id, sentence, platform: r.kind === 'release' ? null : (r.base || r.platformKey || null) },
  );
  setDeskSourceCard(id, card);
  return card ? id : null;
}

function rowHTML(r, { artistId, artistName }) {
  const window = span(r.from, r.to) || (r.to ? 'to ' + fmtDay(r.to) : 'its latest reading');
  const what = r.kind === 'release' ? 'streams gained' : (r.kind === 'post' ? (r.noun || 'figure') : r.noun + (r.change === null ? '' : ' change'));
  const value = r.change !== null ? r.change : r.level;
  const src = isNum(value) ? registerRowCard(r, artistId) : null;
  const attrs = isNum(value) ? numAttrs({
    ref: 'today-changed:' + (artistId || 'artist') + ':' + r.key + ':' + (r.from || '') + '..' + (r.to || ''),
    value,
    label: r.name + ', ' + what + ', ' + (artistName || 'this artist') + ', ' + window,
    asOf: r.to || null,
    src,
    accountId: artistId || null,
  }) : '';
  const source = src ? { id: src } : null;
  let fig;
  if (r.kind === 'release') {
    // The gain is the figure; no kit percent from a lifetime (review I1).
    fig = kit.stat({ label: r.noun || '', value: r.change, format: (v) => fmtSigned(v), source, size: 'md' });
  } else {
    const delta = r.change !== null ? { value: r.change, rounded: !!r.approx } : null;
    const format = r.rounded ? (v) => fmtRounded(v) : undefined;
    fig = kit.stat({ label: r.noun || '', value: r.level, delta, format, source, size: 'md' });
  }
  const sub = r.kind === 'post'
    ? [r.caption ? '“' + r.caption + '”' : '', r.to ? fmtDay(r.to) : ''].filter(Boolean).join(' · ')
    // Live look: an Audience row names its service in words, not only by mark.
    : [r.kind === 'audience' ? platformWords(r.base || r.platformKey) : '', window, lifetimeWords(r)].filter(Boolean).join(' · ');
  return '<li class="dk-chg" data-row tabindex="-1" data-key="' + escapeHtml(r.key) + '">'
    + '<span class="dk-chg__thumb">' + thumbHTML(r) + '</span>'
    + '<span class="dk-chg__name"><span class="dk-chg__title">' + escapeHtml(r.name) + '</span>'
    + (sub ? '<span class="dk-chg__sub">' + escapeHtml(sub) + '</span>' : '') + '</span>'
    + '<span class="dk-chg__spark">' + sparkSVG(r.spark) + '</span>'
    + '<span class="dk-chg__num"' + attrs + '>' + fig + '</span>'
    + '</li>';
}

const EMPTY = Object.freeze({
  releases: 'No release has a measured gain yet.',
  posts: 'No posts read for this artist yet.',
  audience: 'No account has two readings from the same source yet.',
});
const UNREAD = Object.freeze({
  releases: 'Releases could not be read yet.',
  posts: 'Posts are not read yet.',
  audience: 'Followers could not be read yet.',
});

function rowsFor(tab, data) {
  if (tab === 'releases') return releaseRowsModel(data.releases);
  if (tab === 'posts') return postRowsModel(data.posts);
  return audienceRowsModel(data.trends, { unusual: data.unusual });
}

/** deskChangedBody(data, { cfg, size }) -> the tile's body. */
export function deskChangedBody(data, { cfg = {}, size = '2x1' } = {}) {
  const d = data && typeof data === 'object' ? data : {};
  const tab = tabOf(cfg);
  const rows = rowsFor(tab, d);
  const scopeNote = d.allArtists && d.artistName
    ? '<p class="dk-chg__for">' + escapeHtml('For ' + d.artistName + '.') + '</p>'
    : '';
  if (rows === null) {
    return '<div class="dk-chgs dk-chgs--gap" data-tab="' + tab + '">' + scopeNote
      + kit.stat({ label: CHANGED_TABS.find((t) => t.value === tab).label, value: null })
      + '<p class="dk-chgs__line">' + escapeHtml(UNREAD[tab]) + '</p></div>';
  }
  if (!rows.length) {
    return '<div class="dk-chgs dk-chgs--none" data-tab="' + tab + '">' + scopeNote + kit.emptyState({ line: EMPTY[tab] }) + '</div>';
  }
  const shown = rows.slice(0, capFor(size));
  const who = { artistId: d.accountId || null, artistName: d.artistName || '' };
  return '<div class="dk-chgs" data-tab="' + tab + '">' + scopeNote
    + '<ul class="dk-chgs__list" data-list-keys aria-label="' + escapeHtml('What changed: ' + CHANGED_TABS.find((t) => t.value === tab).label) + '">'
    + shown.map((r) => rowHTML(r, who)).join('')
    + '</ul>'
    + (rows.length > shown.length
      ? '<p class="dk-chgs__more">' + kit.button({ label: 'and ' + (rows.length - shown.length) + ' more', kind: 'plain', size: 'sm', action: 'route', dataAttrs: DOORS[tab] }) + '</p>'
      : '')
    + '</div>';
}

/** deskChangedHead(data, item) -> the K2 segmented control for the tray head. */
export function deskChangedHead(data, item = {}) {
  const iid = item && item.iid ? String(item.iid) : CHANGED_ID + '#1';
  return kit.segmented({
    action: 'desk-changed-tab',
    options: CHANGED_TABS.map((t) => ({ value: t.value, label: t.label, dataAttrs: { wid: iid } })),
    current: tabOf(item && item.cfg),
    ariaLabel: 'What changed',
    size: 'sm',
  });
}

registerWidget(CHANGED_ID, {
  title: 'What changed',
  sub: 'Releases, posts and followers that moved this week, one row each.',
  cat: 'Catalog',
  sizes: ['2x1', '2x2'],
  defaultSize: '2x1',
  multi: false,
  quiet: false,
  cfgDefault: { tab: 'releases' },
  cfgSchema: [{
    key: 'tab',
    label: 'Shows',
    kind: 'choice',
    // A view knob: switching it is not a change to the board (handlers.js
    // boardFace leaves view knobs out), so it is never undone and never makes
    // an older undo refuse.
    view: true,
    options() { return CHANGED_TABS.map((t) => ({ v: t.value, lbl: t.label })); },
  }],
  headActions(cfg, item, data) { return deskChangedHead(data, { ...(item || {}), cfg }); },
  async load(cfg, api) {
    const ctx = deskContext();
    const accountId = api && api.accountId ? String(api.accountId) : activeWorkspaceId();
    const ws = workspaces().filter((w) => String(w.id) === String(accountId))[0];
    const safe = (p) => Promise.resolve().then(p).then((v) => v, () => null);
    const [catalog, trends] = await Promise.all([
      safe(() => loadCatalog(accountId)),
      safe(() => loadTrendsVM(accountId, { rangeDays: FOLLOWER_READ_DAYS })),
    ]);
    return {
      mode: 'one',
      accountId,
      artistName: ws ? ws.name : activeWorkspaceName(),
      allArtists: ctx.activeArtistId === null && workspaces().length > 1,
      releases: catalog && Array.isArray(catalog.releases) ? catalog.releases : null,
      trends: trends && Array.isArray(trends.platforms) ? trends : null,
    };
  },
  render(cfg, item, data) {
    const ctx = deskContext();
    const d = data && typeof data === 'object' ? data : {};
    let posts = null;
    try { posts = capturedPosts(); } catch (_) { posts = null; }
    return deskChangedBody({ ...d, posts, unusual: unusualFromBrief(ctx.brief, d.accountId) }, { cfg, size: (item && item.size) || '2x1' });
  },
});

/**
 * deskChangedRender(data, { cfg }, { size }) -> the framed tile as the board
 * draws it in view mode (a test and kit-page seam).
 */
export function deskChangedRender(data, { cfg = {} } = {}, { size = '2x1' } = {}) {
  const item = { iid: CHANGED_ID + '#1', tpl: CHANGED_ID, size, cfg: { tab: tabOf(cfg) } };
  const entry = { phase: 'ready', value: data, error: null };
  return widgetHTML(item, { c: 0, r: 0, w: 2, h: size === '2x2' ? 2 : 1 }, { data: { [item.iid]: entry } },
    deskChangedBody(data, { cfg: item.cfg, size }));
}
