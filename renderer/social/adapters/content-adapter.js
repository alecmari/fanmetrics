// adapters/content-adapter.js — the ONE POST UNIVERSE behind Content's three
// views (Posts / Table / Calendar), and the model of the 1.6 Content
// workspace (DESIGN-1.6 §5.3; optimize-16 wave 2a-1, unit 2.2, 2026-09-25).
//
// Channels (read-only unless marked):
//     window.api.v2.postHistory.load(accountId, { limit, offset, sort, withHistory, platform })
//       -> { accountId, total, posts[], aggregates, window:{ anchorDate, … } }
//     window.api.v2.personas.list(accountId)  -> { personas[] }
//     window.api.accounts.list()              -> { accounts[], revision }
//     window.api.posts.performance(accountId, { groups })   (unit 1.9, the ONE "vs usual" rule)
//     window.api.v2.postGroups.suggest(accountId)           (unit 0.7, read-only)
//     window.api.v2.postGroups.create / split / undo        (unit 0.7, WRITES post_group_overrides;
//                                                             feature-detected, stage 2)
//     window.api.v2.postDetail.load(accountId, postId, { commentSort })
//     window.api.briefing.weekly(accountId)                 (jump cards for "Around the same time")
//
// What this module decides, one place each:
//   · the WINDOW: 7 / 28 (default) / 90 days / All, ending on the artist's
//     newest capture (post-history `window.anchorDate`), never the wall clock;
//   · the PUBLISH PRECISION of every upload: exact, day only, or estimated
//     (a Facebook time worked back from a relative label; the label itself is
//     not stored, so it is never quoted);
//   · GROUPING, stage 1 (§5.3): a manual override (post_group_overrides) wins;
//     otherwise uploads on DIFFERENT accounts whose normalised captions share
//     their first 18 characters and that were published within 2 days of each
//     other (3 when either date is only known to the day) are one post. A post
//     is never totalled across its uploads;
//   · REAL PAGING on the read model's offset (`loadMorePosts`), no reload.
//
// Honesty rules kept here: absent is never 0 (a missing figure stays null);
// a profile post count of 0 or 20 on Facebook or Twitch is never a
// denominator; nothing reads the machine clock.
//
// ADAPTER RULES (CLAUDE.md): this file is the async boundary for Content. It
// imports lib.js, lib/** and adapters/_shared/** only — never a view.

import {
  escapeHtml, basePlatform as baseOf, getPlatformMeta,
  cleanHandle, cleanUrl, cleanDisplayName,
} from '../lib.js';
import { observeCaptureDate } from './_shared/dataset-clock.js';
import { dayKey, fmtDay, fmtCount } from '../lib/passport-format.js';
import { buildPassport } from './_shared/passport.js';
import { canWriteOwnerData } from '../state/collect-role.js';

// One page of the read model. The read model clamps `limit` at 500.
export const CONTENT_DISPLAY_CAP = 400;
export const CONTENT_PAGE_SIZE = CONTENT_DISPLAY_CAP;
const READ_MODEL_MAX_LIMIT = 500;

// ---------------------------------------------------------------------------
// POST TYPES
// ---------------------------------------------------------------------------
// Two levels. The CATEGORY (reel / video / post / track) is the renderer twin
// of electron/v2/db/helpers/post-type-category.js and is what "vs usual"
// compares within. The TYPE (Reel, Short, Video, Photo, …) is what the
// toolbar's Type menu offers: the stored post type, written the way the
// platform names it. Instagram stores reels as 'video'; a /reel/ permalink
// makes it a Reel (HARD-017, the same rule as presentation/post-performance).
const TYPE_TOKENS = Object.freeze({
  reel: Object.freeze(['reel', 'clip', 'clips', 'short', 'shorts']),
  video: Object.freeze(['video', 'long']),
  post: Object.freeze(['post', 'image', 'photo', 'carousel', 'album', 'text', 'repost']),
  track: Object.freeze(['song', 'track']),
});
const AUDIO_BASES = new Set(['soundcloud', 'spotify', 'youtubemusic', 'audiomack']);

export const CONTENT_TYPE_CATS = Object.freeze([
  Object.freeze({ id: 'reel', lab: 'Reels & shorts', desc: 'Short-form video: Instagram and Facebook reels, TikToks, YouTube Shorts, Twitch clips.' }),
  Object.freeze({ id: 'video', lab: 'Videos', desc: 'Every other video: YouTube, Instagram, Facebook and Twitch videos alike.' }),
  Object.freeze({ id: 'post', lab: 'Posts', desc: 'Photos, text posts, carousels and reposts.' }),
  Object.freeze({ id: 'track', lab: 'Tracks', desc: 'Audio tracks, such as SoundCloud uploads.' }),
  Object.freeze({ id: 'other', lab: 'Other', desc: 'A post type this screen does not map to a category yet.' }),
]);

export function contentTypeCategory(bp, type, url = null) {
  const t = type == null ? '' : String(type).trim().toLowerCase();
  const base = String(bp || '').toLowerCase();
  if (base === 'instagram' && t === 'video' && /\/reels?\//.test(String(url || ''))) return 'reel';
  for (const cat of ['reel', 'video', 'post', 'track']) {
    if (TYPE_TOKENS[cat].includes(t)) return cat;
  }
  if (t) return 'other';
  if (base === 'tiktok') return 'reel';
  if (base === 'youtube') return 'video';
  if (AUDIO_BASES.has(base)) return 'track';
  return 'post';
}

// The Type menu's vocabulary: stored type token → the word the platform uses.
const TYPE_LABELS = Object.freeze({
  reel: 'Reel', short: 'Short', shorts: 'Short', clip: 'Clip', clips: 'Clip',
  video: 'Video', long: 'Video', image: 'Photo', photo: 'Photo', carousel: 'Carousel',
  album: 'Carousel', text: 'Text post', post: 'Post', repost: 'Repost', song: 'Track', track: 'Track',
});
// Menu order (the most-used first); anything else follows alphabetically.
export const CONTENT_TYPE_ORDER = Object.freeze(['Reel', 'Short', 'Video', 'Photo', 'Carousel', 'Text post', 'Post', 'Repost', 'Clip', 'Track']);

/** typeLabelOf(bp, type, url) → "Reel" · "Short" · "Video" · "Photo" …; never an invented type. */
export function typeLabelOf(bp, type, url = null) {
  const t = type == null ? '' : String(type).trim().toLowerCase();
  const base = String(bp || '').toLowerCase();
  if (base === 'instagram' && t === 'video' && /\/reels?\//.test(String(url || ''))) return 'Reel';
  if (!t) {
    if (base === 'tiktok') return 'Video';
    if (base === 'youtube') return 'Video';
    if (AUDIO_BASES.has(base)) return 'Track';
    return 'Post';
  }
  if (base === 'tiktok' && (t === 'short' || t === 'video')) return 'Video';
  if (Object.prototype.hasOwnProperty.call(TYPE_LABELS, t)) return TYPE_LABELS[t];
  return t.charAt(0).toUpperCase() + t.slice(1); // upper-ok: sentence case of a stored token
}

// ---------------------------------------------------------------------------
// SHARED COVERS — a cover URL reused across a wide date span is a profile
// picture, not a post picture; it is dropped rather than shown on every card.
// ---------------------------------------------------------------------------
const SHARED_COVER_SPAN_DAYS = 7;
function _dropSharedCovers(posts) {
  const byCover = new Map();
  for (const p of posts) {
    if (!p.cover) continue;
    let e = byCover.get(p.cover);
    if (!e) { e = { lo: null, hi: null, n: 0 }; byCover.set(p.cover, e); }
    e.n += 1;
    if (p.d) {
      if (!e.lo || p.d < e.lo) e.lo = p.d;
      if (!e.hi || p.d > e.hi) e.hi = p.d;
    }
  }
  for (const p of posts) {
    const e = p.cover ? byCover.get(p.cover) : null;
    if (!e || e.n < 2 || !e.lo || !e.hi) continue;
    if (_dayDiff(e.lo, e.hi) > SHARED_COVER_SPAN_DAYS) {
      p.cover = null;
      p.coverShared = e.n;
    }
  }
}

// ---------------------------------------------------------------------------
// DAYS (Central calendar, the format kernel's basis)
// ---------------------------------------------------------------------------
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function _dayMs(day) {
  if (!DAY_RE.test(String(day || ''))) return null;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) ? t : null;
}
function _dayDiff(a, b) {
  const x = _dayMs(a);
  const y = _dayMs(b);
  return x == null || y == null ? null : Math.round((y - x) / 86400000);
}
function _addDays(day, n) {
  const t = _dayMs(day);
  return t == null ? null : new Date(t + n * 86400000).toISOString().slice(0, 10);
}

/**
 * publishInfo(publishedAt) → { day, precision } | null — the renderer twin of
 * presentation/post-performance publishInfo.
 *   'exact'      a real timestamp
 *   'day'        a bare date, UTC midnight or Central midnight
 *   'estimated'  a timestamp with a millisecond fraction: the scraper worked it
 *                back from a relative label ("5d"). Only Facebook writes these.
 */
export function publishInfo(publishedAt) {
  if (publishedAt == null) return null;
  const s = String(publishedAt).trim();
  if (!s) return null;
  if (DAY_RE.test(s)) return _dayMs(s) == null ? null : { day: s, precision: 'day' };
  const ms = Date.parse(s.replace(' ', 'T'));
  if (!Number.isFinite(ms)) return null;
  if (/T00:00(:00(\.0+)?)?(Z|[+-]00:?00)$/.test(s)) return { day: s.slice(0, 10), precision: 'day' };
  const day = dayKey(s);
  if (!day) return null;
  if (ms % 1000 !== 0) return { day, precision: 'estimated' };
  // Central midnight: the stores' other encoding of a day-only date.
  const t = new Date(ms);
  const ct = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(t).reduce((o, p) => { o[p.type] = p.value; return o; }, {});
  if (Number(ct.hour) % 24 === 0 && Number(ct.minute) === 0 && Number(ct.second) === 0) return { day, precision: 'day' };
  return { day, precision: 'exact' };
}

/**
 * publishText(p, opts) → the published date as printed: "Sep 15", "~Sep 14
 * (day only)", "~Sep 16 · estimated". The relative label behind an estimate
 * is not stored, so it is never quoted.
 */
export function publishText(p, opts = {}) {
  if (!p || !p.d) return null;
  const day = fmtDay(p.d, opts);
  if (p.prec === 'estimated') return `~${day} · estimated`;
  if (p.prec === 'day') return `~${day} (day only)`;
  return day;
}

/** Short form for a card or a cell: "Sep 15" · "~Sep 14". */
export function publishShort(p, opts = {}) {
  if (!p || !p.d) return null;
  const day = fmtDay(p.d, opts);
  return p.prec === 'exact' ? day : `~${day}`;
}

// ---------------------------------------------------------------------------
// WINDOWS — 7 / 28 / 90 days / All, ending on the newest capture.
// ---------------------------------------------------------------------------
export const CONTENT_WINDOW_IDS = Object.freeze(['7d', '28d', '90d', 'life']);
export const CONTENT_DEFAULT_WINDOW = '28d';
const WINDOW_DAYS = Object.freeze({ '7d': 7, '28d': 28, '90d': 90 });
const WINDOW_LABEL = Object.freeze({ '7d': '7 days', '28d': '28 days', '90d': '90 days', life: 'All' });

/** contentDateLabel(iso) → "Sep 21" (the year only when it is not this year). */
export function contentDateLabel(iso) {
  const d = DAY_RE.test(String(iso || '')) ? iso : dayKey(iso);
  return d ? fmtDay(d) : null;
}
export const contentDateLabelShort = contentDateLabel;

/**
 * contentWindows(anchor) → [{ id, lab, days, from, to, disabled, reason, desc }].
 * `from` is anchor − (days − 1): the window holds `days` calendar days ending
 * on the anchor. With no anchor every dated window is disabled with its reason.
 */
export function contentWindows(anchor) {
  const a = DAY_RE.test(String(anchor || '')) ? anchor : null;
  const noAnchor = 'No capture date is on record for this artist, so a window has nothing to end on.';
  const dated = ['7d', '28d', '90d'].map((id) => {
    const days = WINDOW_DAYS[id];
    const from = a ? _addDays(a, -(days - 1)) : null;
    return {
      id,
      lab: WINDOW_LABEL[id],
      days,
      from,
      to: a,
      disabled: !a,
      reason: a ? null : noAnchor,
      desc: a ? `the ${days} days ending ${fmtDay(a)}` : `the last ${days} days`,
    };
  });
  return [...dated, {
    id: 'life', lab: WINDOW_LABEL.life, days: null, from: null, to: a, disabled: false, reason: null,
    desc: 'every post saved in the app',
  }];
}

// ---------------------------------------------------------------------------
// UPLOADS (one row of post-history = one upload on one account)
// ---------------------------------------------------------------------------
const FIGURE_KEYS = Object.freeze(['views', 'likes', 'comments', 'shares', 'saves']);
function _num(v) {
  return (typeof v === 'number' && Number.isFinite(v)) ? v : null;
}

function _history(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const h of raw) {
    if (!h || typeof h.day !== 'string' || !DAY_RE.test(h.day)) continue;
    out.push({
      day: h.day,
      capturedAt: (h.capturedAt != null) ? String(h.capturedAt) : null,
      views: _num(h.views),
      likes: _num(h.likes),
      comments: _num(h.comments),
    });
  }
  return out;
}

function _typicalRange(r) {
  if (!r || typeof r !== 'object') return null;
  const p25 = _num(r.p25);
  const p50 = _num(r.p50);
  const p75 = _num(r.p75);
  const n = _num(r.n);
  if (p25 == null || p50 == null || p75 == null || n == null || !(p75 > 0) || p25 > p75) return null;
  const pos = r.position === 'below' || r.position === 'within' || r.position === 'above' ? r.position : null;
  return { p25, p50, p75, n, weeks: _num(r.weeks) || 12, position: pos, young: r.young === true };
}

function _toPost(row, index) {
  const pk = String((row && row.platform) || '');
  const bp = String((row && row.basePlatform) || baseOf(pk) || '');
  const pub = publishInfo(row && row.publishedAt);
  const url = (row && row.url) ? String(row.url) : null;
  const type = (row && row.postType) ? String(row.postType) : null;
  const p = {
    id: index,
    postId: (row && row.id != null) ? row.id : null,
    d: pub ? pub.day : null,
    prec: pub ? pub.precision : null,
    publishedAt: (row && row.publishedAt) ? String(row.publishedAt) : null,
    pk,
    bp,
    handle: (row && row.handle) ? String(row.handle) : null,
    platformLabel: (row && row.platformLabel) ? String(row.platformLabel) : null,
    caption: (row && row.caption) ? String(row.caption) : '',
    type,
    typeLabel: typeLabelOf(bp, type, url),
    url,
    cover: (row && row.coverUrl) ? String(row.coverUrl) : null,
    views: _num(row && row.views),
    likes: _num(row && row.likes),
    comments: _num(row && row.comments),
    shares: _num(row && row.shares),
    saves: _num(row && row.saves),
    capturedAt: (row && row.capturedAt) ? String(row.capturedAt) : null,
    history: _history(row && row.history),
    groupId: (row && typeof row.groupId === 'string' && row.groupId.trim()) ? row.groupId : null,
    // The server's stage-1 automatic group (post-history `autoGroupKey`, the
    // §5.3 rule computed over the artist's whole post set). Feature-detected:
    // undefined when the read model does not emit it yet (see buildPostGroups).
    autoGroupKey: (row && Object.prototype.hasOwnProperty.call(row, 'autoGroupKey'))
      ? ((typeof row.autoGroupKey === 'string' && row.autoGroupKey.trim()) ? row.autoGroupKey : null)
      : undefined,
    captionMissing: !!(row && row.captionMissing === true),
    coverShared: 0,
    // release-18 insights: the read model's additive typical range (the
    // account's own 25th–75th percentile of views over 12 weeks, same platform
    // and category) — validated, never invented; null when absent.
    typicalRange: _typicalRange(row && row.typicalRange),
    // 1.9 Plan D Content (C3 fix wave): the read model's facts behind this
    // row's figures (Task 6), for the card's source card; null when none.
    sourceFacts: (row && row.sourceFacts) ?? null,
  };
  p.capDay = p.capturedAt ? dayKey(p.capturedAt) : null;
  p.cat = contentTypeCategory(bp, type, url);
  p.hasMetrics = FIGURE_KEYS.some((k) => p[k] != null);
  return p;
}

function _handleDisplay(raw, pk) {
  const meta = getPlatformMeta(baseOf(pk));
  const platName = (meta && (meta.name || meta.label)) || '';
  return cleanHandle(raw) || cleanUrl(raw) || cleanDisplayName(raw, platName) || '';
}

function _rosterFrom(accountsResp, accountId, posts) {
  const handles = Object.create(null);
  const keys = [];
  const seen = new Set();
  const push = (pk) => {
    if (!pk || seen.has(pk)) return;
    seen.add(pk);
    keys.push(pk);
  };
  const list = (accountsResp && Array.isArray(accountsResp.accounts)) ? accountsResp.accounts : [];
  const mine = list.find((a) => a && a.id === accountId) || null;
  const platforms = (mine && mine.platforms && typeof mine.platforms === 'object') ? mine.platforms : {};
  for (const pk of Object.keys(platforms)) {
    const cfg = platforms[pk] || {};
    if (cfg.enabled === false) continue;
    push(pk);
    if (cfg.username) {
      const disp = _handleDisplay(cfg.username, pk);
      if (disp) handles[pk] = disp;
    }
  }
  for (const p of posts) {
    push(p.pk);
    if (!handles[p.pk] && p.handle) {
      const disp = _handleDisplay(p.handle, p.pk);
      if (disp) handles[p.pk] = disp;
    }
  }
  keys.sort();
  return { accounts: keys, handles };
}

function _personasFrom(resp) {
  const rows = (resp && Array.isArray(resp.personas)) ? resp.personas : [];
  const personaOf = Object.create(null);
  const personas = rows.map((r) => {
    const platformKeys = (Array.isArray(r.platforms) ? r.platforms : [])
      .map((pf) => (pf && pf.platformKey ? String(pf.platformKey) : null))
      .filter(Boolean);
    for (const pk of platformKeys) personaOf[pk] = r.id;
    return {
      id: r.id,
      name: (r && r.name) ? String(r.name) : '',
      isPrimary: !!(r && r.isPrimary),
      platformKeys,
    };
  });
  return { personas, personaOf };
}

async function _fetchPage(accountId, offset, want) {
  const rows = [];
  let head = null;
  let off = offset;
  let left = want;
  while (left > 0) {
    const n = Math.min(READ_MODEL_MAX_LIMIT, left);
    const page = await window.api.v2.postHistory.load(accountId, {
      limit: n, offset: off, sort: 'recent', withHistory: true,
    });
    if (!page || !Array.isArray(page.posts)) {
      if (!head) return null;
      break;
    }
    if (!head) head = page;
    rows.push(...page.posts);
    off += page.posts.length;
    left -= page.posts.length;
    const t = Number(page.total);
    if (page.posts.length < n) break;
    if (Number.isFinite(t) && off >= t) break;
  }
  return head ? { head, rows } : null;
}

// Every derived field of the universe from its uploads. Pure.
function _derive(base, posts) {
  const dates = posts.map((p) => p.d).filter(Boolean).sort();
  const withPosts = new Set(posts.map((p) => p.pk).filter(Boolean));
  const acctKeys = base.rosterKeys.filter((pk) => withPosts.has(pk));
  for (const p of posts) if (!acctKeys.includes(p.pk) && p.pk) acctKeys.push(p.pk);
  const plats = [];
  const platSeen = new Set();
  for (const p of posts) {
    if (p.bp && !platSeen.has(p.bp)) { platSeen.add(p.bp); plats.push(p.bp); }
  }
  plats.sort();
  const cats = CONTENT_TYPE_CATS.map((c) => c.id).filter((id) => posts.some((p) => p.cat === id));
  const typeSet = new Set(posts.map((p) => p.typeLabel).filter(Boolean));
  const types = [...CONTENT_TYPE_ORDER.filter((t) => typeSet.has(t)),
    ...[...typeSet].filter((t) => !CONTENT_TYPE_ORDER.includes(t)).sort()];
  const win = dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
  const anchor = base.anchor || (win ? win.to : null);
  const total = base.total;
  const shown = posts.length;
  const hidden = total == null ? null : Math.max(0, total - shown);
  return {
    posts,
    total,
    shown,
    hidden,
    complete: hidden === 0,
    oldestLoaded: win ? win.from : null,
    nextPage: hidden == null ? null : Math.min(CONTENT_PAGE_SIZE, hidden),
    accounts: acctKeys,
    plats,
    cats,
    types,
    sharedCoverPosts: posts.filter((p) => p.coverShared).length,
    win,
    anchor,
    anchorSource: base.anchor ? 'capture' : (win ? 'publish' : null),
    windows: contentWindows(anchor),
    undated: posts.length - dates.length,
    withMetrics: posts.filter((p) => p.hasMetrics).length,
    withCover: posts.filter((p) => p.cover).length,
    figuresNoCover: posts.filter((p) => p.hasMetrics && !p.cover).length,
    postDays: new Set(dates).size,
  };
}

/**
 * loadContentVM(accountId, { limit }) → the universe: the newest `limit`
 * uploads (one page by default) plus everything the toolbar needs. Older
 * uploads arrive through loadMorePosts on the read model's offset.
 */
export async function loadContentVM(accountId, opts = {}) {
  const cap = Math.max(1, Math.floor(Number(opts.limit) || Number(opts.cap) || CONTENT_PAGE_SIZE));
  const empty = {
    ok: false,
    accountId: accountId || null,
    posts: [],
    total: null,
    shown: 0,
    hidden: null,
    complete: false,
    oldestLoaded: null,
    cap,
    pageSize: CONTENT_PAGE_SIZE,
    nextPage: null,
    accounts: [],
    handles: {},
    plats: [],
    cats: [],
    types: [],
    sharedCoverPosts: 0,
    personas: [],
    personaOf: {},
    personasAvailable: false,
    win: null,
    anchor: null,
    anchorSource: null,
    windows: contentWindows(null),
    undated: 0,
    withMetrics: 0,
    withCover: 0,
    figuresNoCover: 0,
    postDays: 0,
    coverage: null,
    coverageReason: COVERAGE_ABSENT_REASON,
    aggregates: null,
    error: null,
  };
  if (!accountId || !window.api || !window.api.v2 || !window.api.v2.postHistory) return empty;

  let got = null;
  try {
    got = await _fetchPage(accountId, 0, cap);
  } catch (err) {
    return { ...empty, error: (err && err.message) ? String(err.message) : 'The post history could not be read.' };
  }
  if (!got) return empty;
  const resp = got.head;
  const posts = got.rows.map(_toPost);
  _dropSharedCovers(posts);

  let personasResp = null;
  try {
    if (window.api.v2.personas && typeof window.api.v2.personas.list === 'function') {
      personasResp = await window.api.v2.personas.list(accountId);
    }
  } catch { personasResp = null; }
  let accountsResp = null;
  try {
    if (window.api.accounts && typeof window.api.accounts.list === 'function') {
      accountsResp = await window.api.accounts.list();
    }
  } catch { accountsResp = null; }

  const { personas, personaOf } = _personasFrom(personasResp);
  const { accounts, handles } = _rosterFrom(accountsResp, accountId, posts);
  const anchor = resp.window && DAY_RE.test(String(resp.window.anchorDate || '')) ? resp.window.anchorDate : null;
  // The dataset clock reads this artist's own newest date: the capture anchor
  // when the read model states it, else the newest publish date loaded.
  const newestPub = posts.map((p) => p.d).filter(Boolean).sort().pop() || null;
  if (anchor || newestPub) observeCaptureDate(anchor || newestPub);
  const total = Number.isFinite(Number(resp.total)) ? Number(resp.total) : null;
  const base = { rosterKeys: accounts, anchor, total };

  return {
    ok: true,
    accountId,
    cap,
    pageSize: CONTENT_PAGE_SIZE,
    _base: base,
    handles,
    personas,
    personaOf,
    personasAvailable: personas.length > 0,
    ..._derive(base, posts),
    coverage: null,
    coverageReason: COVERAGE_ABSENT_REASON,
    aggregates: (resp && resp.aggregates) || null,
    error: null,
  };
}

/**
 * loadMorePosts(vm, { count }) → the next page appended (REAL paging on the
 * read model's offset: the rows already loaded are never fetched again).
 * Returns the same vm unchanged when nothing is left or the read fails
 * (with `pageError` set on failure).
 */
export async function loadMorePosts(vm, opts = {}) {
  if (!vm || !vm.ok || !vm.accountId || vm.complete) return vm;
  if (!window.api || !window.api.v2 || !window.api.v2.postHistory) return vm;
  const want = Math.max(1, Math.floor(Number(opts.count) || CONTENT_PAGE_SIZE));
  let got = null;
  try {
    got = await _fetchPage(vm.accountId, vm.posts.length, want);
  } catch (err) {
    return { ...vm, pageError: (err && err.message) ? String(err.message) : 'Older posts could not be read.' };
  }
  if (!got) return { ...vm, pageError: 'Older posts could not be read.' };
  const seen = new Set(vm.posts.map((p) => p.postId));
  const start = vm.posts.length;
  const fresh = got.rows.map((r, i) => _toPost(r, start + i)).filter((p) => !seen.has(p.postId));
  const posts = vm.posts.concat(fresh);
  _dropSharedCovers(posts);
  for (const p of fresh) {
    if (!vm.handles[p.pk] && p.handle) {
      const disp = _handleDisplay(p.handle, p.pk);
      if (disp) vm.handles[p.pk] = disp;
    }
  }
  const total = Number.isFinite(Number(got.head.total)) ? Number(got.head.total) : vm.total;
  const base = { ...(vm._base || { rosterKeys: vm.accounts, anchor: vm.anchor }), total };
  return { ...vm, _base: base, cap: posts.length, pageError: null, ..._derive(base, posts) };
}

/** True when window `w` reaches older than the loaded uploads and more exist. */
export function windowNeedsMore(vm, w) {
  if (!vm || !vm.ok || vm.complete) return false;
  if (!w) return false;
  if (w.id === 'life' || !w.from) return false;
  return !vm.oldestLoaded || vm.oldestLoaded >= w.from;
}

export const COVERAGE_ABSENT_REASON =
  'Capture-session coverage has not been assembled for this view: the capture-run feed, the only record of which days '
  + 'a session actually ran, has not been read here, so the day a session ran cannot be quoted. Absence of a session '
  + 'mark is not a zero.';

export function contentHandle(vm, pk) {
  const h = vm && vm.handles ? vm.handles[pk] : null;
  return h ? String(h) : '';
}

export function contentHandleHTML(vm, pk) {
  return escapeHtml(contentHandle(vm, pk));
}

// ---------------------------------------------------------------------------
// GROUPING, stage 1 (DESIGN-1.6 §5.3)
// ---------------------------------------------------------------------------
export const AUTO_GROUP_RULE = Object.freeze({
  prefixChars: 18,
  minChars: 8,
  withinDays: 2,
  impreciseExtraDays: 1,
});

/**
 * groupCaptionKey(caption) → the normalised caption prefix two uploads must
 * share to be one post, or null (too short, or no caption). Normalising:
 * NFKD with accents folded, zero-width and emoji dropped, @mentions, links and
 * hashtags dropped, punctuation to spaces, lower case, spaces collapsed.
 */
export function groupCaptionKey(caption) {
  if (caption == null) return null;
  let s = String(caption).normalize('NFKD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/https?:\/\/\S+/gi, ' ').replace(/[@#][\p{L}\p{N}_.]+/gu, ' ');
  s = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < AUTO_GROUP_RULE.minChars) return null;
  return s.slice(0, AUTO_GROUP_RULE.prefixChars).trim();
}

function _pubSortKey(p) {
  return `${p.d || '9999-99-99'}|${p.publishedAt || ''}|${String(p.postId).padStart(12, '0')}`;
}

/**
 * buildPostGroups(uploads) → [{ key, basis, groupId, uploads }] in newest-first
 * order. basis: 'manual' (an override row), 'auto' (the §5.3 rule) or
 * 'single'. `solo:<id>` overrides force a single post. Pure.
 */
export function buildPostGroups(uploads) {
  const list = Array.isArray(uploads) ? uploads.slice().sort((a, b) => (_pubSortKey(a) < _pubSortKey(b) ? -1 : 1)) : [];
  const groups = [];
  const manual = new Map();
  const rest = [];
  for (const p of list) {
    const gid = p.groupId ? String(p.groupId) : null;
    if (gid && !gid.startsWith('solo:')) {
      if (!manual.has(gid)) manual.set(gid, []);
      manual.get(gid).push(p);
    } else if (gid) {
      groups.push({ key: `p:${p.postId}`, basis: 'single', groupId: gid, forced: true, uploads: [p] });
    } else {
      rest.push(p);
    }
  }
  for (const [gid, ups] of manual) {
    groups.push({ key: `g:${gid}`, basis: ups.length > 1 ? 'manual' : 'single', groupId: gid, uploads: ups });
  }
  // SERVER-SIDE STAGE 1 (§5.3). When the read model stamps `autoGroupKey` on
  // its rows, the server's grouping is the grouping: uploads sharing a key are
  // one post, a null key stands alone, and the renderer rule below never runs
  // (so the grid cannot drift from post-groups:suggest). Until the read model
  // emits it (unit report, needs_from_others), the renderer twin of the same
  // rule groups — TODO(read model): delete the twin once every row carries it.
  if (rest.length && rest.every((p) => p.autoGroupKey !== undefined)) {
    const byServer = new Map();
    for (const p of rest) {
      if (!p.autoGroupKey) {
        groups.push({ key: `p:${p.postId}`, basis: 'single', groupId: null, uploads: [p] });
        continue;
      }
      if (!byServer.has(p.autoGroupKey)) byServer.set(p.autoGroupKey, []);
      byServer.get(p.autoGroupKey).push(p);
    }
    for (const ups of byServer.values()) {
      groups.push(ups.length > 1
        ? { key: `a:${ups.map((q) => q.postId).sort((x, y) => x - y).join('-')}`, basis: 'auto', groupId: null, server: true, uploads: ups }
        : { key: `p:${ups[0].postId}`, basis: 'single', groupId: null, uploads: ups });
    }
    return groups.map(_decorateGroup).sort((a, b) => (a.sortKey < b.sortKey ? 1 : (a.sortKey > b.sortKey ? -1 : 0)));
  }
  const byKey = new Map();
  for (const p of rest) {
    const k = p.captionMissing ? null : groupCaptionKey(p.caption);
    if (!k || !p.d) {
      groups.push({ key: `p:${p.postId}`, basis: 'single', groupId: null, uploads: [p] });
      continue;
    }
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(p);
  }
  for (const ups of byKey.values()) {
    const clusters = [];
    for (const p of ups) {
      const fit = clusters.find((c) => {
        if (c.some((q) => q.pk === p.pk)) return false;
        const first = c[0];
        const gap = Math.abs(_dayDiff(first.d, p.d));
        const extra = (first.prec !== 'exact' || p.prec !== 'exact') ? AUTO_GROUP_RULE.impreciseExtraDays : 0;
        return gap <= AUTO_GROUP_RULE.withinDays + extra;
      });
      if (fit) fit.push(p);
      else clusters.push([p]);
    }
    for (const c of clusters) {
      groups.push(c.length > 1
        ? { key: `a:${c.map((q) => q.postId).sort((x, y) => x - y).join('-')}`, basis: 'auto', groupId: null, uploads: c }
        : { key: `p:${c[0].postId}`, basis: 'single', groupId: null, uploads: c });
    }
  }
  return groups.map(_decorateGroup).sort((a, b) => (a.sortKey < b.sortKey ? 1 : (a.sortKey > b.sortKey ? -1 : 0)));
}

// The upload whose figures head the card: the largest single-platform figure
// (views when any upload has views, else likes), ties to the earliest
// published (post-performance _pickLead). Figures are compared, never added.
export function leadUpload(uploads) {
  const byPub = uploads.slice().sort((a, b) => (_pubSortKey(a) < _pubSortKey(b) ? -1 : 1));
  const pool = byPub.some((p) => p.views != null) ? byPub.filter((p) => p.views != null) : byPub.filter((p) => p.likes != null);
  if (!pool.length) return byPub[0] || null;
  const k = pool[0].views != null ? 'views' : 'likes';
  return pool.reduce((top, p) => (p[k] > top[k] ? p : top), pool[0]);
}

// ---------------------------------------------------------------------------
// GROUP COVER CANDIDATES. A group's picture must not die with one platform's
// signed link: an expired Instagram URL used to hide the whole group's art
// even when a sibling upload (YouTube i.ytimg.com never expires) had a good
// one. The group carries an ORDERED list of distinct cover URLs: the lead's
// own cover first (unchanged choice when it works), then the rest with
// non-expiring hosts before signed links, freshest signed expiry first.
// ---------------------------------------------------------------------------
const _NON_EXPIRING_HOSTS = /(^|\.)(ytimg\.com|ggpht\.com|mzstatic\.com|scdn\.co|i\.scdn\.co)$/i;

/** Expiry (epoch seconds) read from a signed URL's query, or null. */
export function coverExpiry(url) {
  const m = /[?&](oe|x-expires|expires|exp|expiry)=([0-9a-f]+)(?:&|$)/i.exec(String(url || ''));
  if (!m) return null;
  const hex = m[1].toLowerCase() === 'oe';
  const n = parseInt(m[2], hex ? 16 : 10);
  return Number.isFinite(n) ? n : null;
}

function _coverRank(url) {
  let host = '';
  try { host = new URL(url).hostname; } catch (_) { host = ''; }
  if (_NON_EXPIRING_HOSTS.test(host)) return [0, 0];
  const exp = coverExpiry(url);
  if (exp == null) return [1, 0]; // no expiry marker: treated as stable
  return [2, -exp]; // freshest signed link first
}

export function coverCandidates(uploads, leadCover) {
  const seen = new Set();
  const out = [];
  const add = (u) => { if (u && typeof u === 'string' && !seen.has(u)) { seen.add(u); out.push(u); } };
  add(leadCover);
  const rest = [];
  for (const p of uploads || []) if (p && p.cover && !seen.has(p.cover)) { seen.add(p.cover); rest.push(p.cover); }
  rest.sort((a, b) => {
    const ra = _coverRank(a); const rb = _coverRank(b);
    return ra[0] - rb[0] || ra[1] - rb[1];
  });
  return out.concat(rest);
}

/**
 * pickGroupCover(g, mediaCache) → { url, src, pending }
 * src is the first candidate that has RESOLVED; else pending says a candidate
 * is still in flight (or not yet asked for); else both empty (tile).
 */
export function pickGroupCover(g, mediaCache) {
  const cands = (g && (g.covers || (g.cover ? [g.cover] : []))) || [];
  const cache = mediaCache || {};
  let pending = false;
  for (const u of cands) {
    const v = cache[u];
    if (v && v !== 'pending' && v !== 'error') return { url: u, src: v, pending: false };
    if (v !== 'error') pending = true;
  }
  return { url: null, src: null, pending };
}

function _decorateGroup(g) {
  const ups = g.uploads.slice().sort((a, b) => (_pubSortKey(a) < _pubSortKey(b) ? -1 : 1));
  const lead = leadUpload(ups);
  const first = ups[0];
  const last = ups[ups.length - 1];
  const cover = (lead && lead.cover) || (ups.find((p) => p.cover) || {}).cover || null;
  const bps = [];
  for (const p of ups) if (p.bp && !bps.includes(p.bp)) bps.push(p.bp);
  const types = [];
  for (const p of ups) if (p.typeLabel && !types.includes(p.typeLabel)) types.push(p.typeLabel);
  const capDays = ups.map((p) => p.capDay).filter(Boolean).sort();
  return {
    ...g,
    uploads: ups,
    lead,
    first,
    anchorId: first.id,
    cover,
    covers: coverCandidates(ups, cover),
    caption: (lead && lead.caption) || first.caption || '',
    bps,
    types,
    from: first.d,
    to: last.d,
    newestCapture: capDays.length ? capDays[capDays.length - 1] : null,
    sortKey: `${last.d || '0000'}|${last.publishedAt || ''}|${String(last.postId).padStart(12, '0')}`,
    firstKey: `${first.d || '0000'}|${first.publishedAt || ''}`,
  };
}

/** Group keys → ids lists for posts:performance ({ groups }). */
export function perfRequestFor(groups) {
  return groups.map((g) => g.uploads.map((p) => p.postId).filter((id) => Number.isInteger(id) && id > 0))
    .filter((ids) => ids.length);
}

const PERF_MAX_GROUPS = 100;
const PERF_MAX_IDS = 450;
const PERF_MAX_GROUP_SIZE = 50;

/**
 * loadGroupPerformance(accountId, groups) → Map(groupKey → { lead, best,
 * badge, bestBadge, bestText, needsAttention, byPost: Map(postId → result) })
 * through the ONE "vs usual" rule (posts:performance). Chunked to the
 * channel's limits. Missing channel or a failed chunk leaves those groups
 * out: the card then shows no chip (hidden, never a guess).
 */
export async function loadGroupPerformance(accountId, groups) {
  const out = new Map();
  const api = typeof window !== 'undefined' && window.api && window.api.posts && typeof window.api.posts.performance === 'function'
    ? window.api.posts : null;
  if (!api || !accountId || !Array.isArray(groups) || !groups.length) return out;
  const todo = groups.filter((g) => g && g.uploads && g.uploads.length && g.uploads.length <= PERF_MAX_GROUP_SIZE);
  let i = 0;
  while (i < todo.length) {
    const chunk = [];
    let ids = 0;
    while (i < todo.length && chunk.length < PERF_MAX_GROUPS) {
      const n = todo[i].uploads.length;
      if (chunk.length && ids + n > PERF_MAX_IDS) break;
      chunk.push(todo[i]);
      ids += n;
      i += 1;
    }
    let res = null;
    try {
      res = await api.performance(accountId, { groups: perfRequestFor(chunk) });
    } catch (_) { res = null; }
    if (!res || !Array.isArray(res.groups)) continue;
    chunk.forEach((g, j) => {
      const s = res.groups[j];
      if (!s) return;
      const byPost = new Map();
      for (const r of Array.isArray(s.uploads) ? s.uploads : []) if (r && r.postId != null) byPost.set(Number(r.postId), r);
      out.set(g.key, { ...s, byPost });
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// SORT (the toolbar's Sort menu)
// ---------------------------------------------------------------------------
export const CONTENT_SORTS = Object.freeze([
  Object.freeze({ id: 'newest', lab: 'Newest' }),
  Object.freeze({ id: 'best', lab: 'Best vs usual' }),
  Object.freeze({ id: 'attention', lab: 'Needs attention' }),
]);

function _rankOf(r) {
  if (!r || r.ratio == null || !Number.isFinite(r.ratio)) return 2;
  return r.basis === 'same_age' ? 0 : 1;
}

/**
 * sortGroups(groups, sortId, perf) → a new array.
 *   newest     newest upload first
 *   best       highest SAME-AGE ratio first (a post's best upload), then
 *              ages-differ ratios (the lead's), then posts with no baseline
 *   attention  posts whose best measured upload is under half of usual,
 *              lowest first; then everything else newest first
 */
export function sortGroups(groups, sortId, perf) {
  const list = Array.isArray(groups) ? groups.slice() : [];
  const P = perf instanceof Map ? perf : new Map();
  if (sortId === 'best') {
    const score = (g) => {
      const s = P.get(g.key);
      if (!s) return { k: 2, r: 0 };
      if (s.best && s.best.ratio != null) return { k: 0, r: s.best.ratio };
      if (s.lead && s.lead.ratio != null) return { k: _rankOf(s.lead), r: s.lead.ratio };
      return { k: 2, r: 0 };
    };
    return list.sort((a, b) => {
      const x = score(a); const y = score(b);
      if (x.k !== y.k) return x.k - y.k;
      if (x.r !== y.r) return y.r - x.r;
      return a.sortKey < b.sortKey ? 1 : -1;
    });
  }
  if (sortId === 'attention') {
    const low = (g) => {
      const s = P.get(g.key);
      if (!s || s.needsAttention !== true) return null;
      const ups = [...s.byPost.values()].filter((r) => r && r.ratio != null).sort((a, b) => _rankOf(a) - _rankOf(b) || b.ratio - a.ratio);
      return ups.length ? ups[0].ratio : null;
    };
    return list.sort((a, b) => {
      const x = low(a); const y = low(b);
      if (x != null && y != null) return x - y;
      if (x != null) return -1;
      if (y != null) return 1;
      return a.sortKey < b.sortKey ? 1 : -1;
    });
  }
  return list.sort((a, b) => (a.sortKey < b.sortKey ? 1 : (a.sortKey > b.sortKey ? -1 : 0)));
}

// ---------------------------------------------------------------------------
// COVERAGE — "Posts saved in the app"
// ---------------------------------------------------------------------------
// Facebook's profile count is the page size it read (20) and Twitch reports 0:
// neither is a lifetime count, so neither is ever a denominator.
const NO_LIFETIME_COUNT = new Set(['facebook', 'twitch']);

/**
 * coverageRows(vm, { saved, reported }) → one row per account:
 *   { pk, bp, handle, saved, reported, reportedDay, denominator, note }
 * `saved` is the app's own count of that account's uploads (exact platform
 * key, removed posts excluded); `reported` the profile's own post count when
 * the dashboard read model supplies it (`profilePostCount`, feature-detected).
 * The bar's denominator is the profile count only when it is a lifetime count
 * (never Facebook's page-size 20 or Twitch's 0) and not below what is saved.
 * Pure.
 */
export function coverageRows(vm, { saved = {}, reported = {} } = {}) {
  const keys = (vm && Array.isArray(vm.accounts)) ? vm.accounts : [];
  return keys.map((pk) => {
    const bp = baseOf(pk);
    const s = Number.isFinite(saved[pk]) ? saved[pk] : null;
    const rep = reported[pk] && Number.isFinite(reported[pk].n) ? reported[pk] : null;
    const noLifetime = NO_LIFETIME_COUNT.has(bp);
    const denominator = !noLifetime && rep && rep.n > 0 ? rep.n : null;
    let note = null;
    if (noLifetime) note = `${_platName(bp)} doesn't report a lifetime count`;
    // w2a1i (2026-09-25): never "not read yet" — absence here means only that
    // this screen has no count on file for the account, not that none was read.
    else if (!rep) note = 'no profile count on file here';
    else if (rep.n === 0) note = 'profile count read as 0';
    else if (s != null && s > rep.n) note = `${fmtCount(s)} saved · profile shows ${fmtCount(rep.n)}`;
    return {
      pk, bp, handle: contentHandle(vm, pk) || null, saved: s,
      reported: rep ? rep.n : null, reportedDay: rep ? rep.day || null : null,
      denominator: denominator != null && s != null && s <= denominator ? denominator : null,
      note,
    };
  });
}

/**
 * savedSpan(keys, cov) → { n, of, from } — the app's own saved posts over the
 * accounts in `keys` (a count of saved records, which may be summed) and the
 * oldest saved post's day among them (w2a1i, 2026-09-25: the "All" window
 * names this day, never the oldest LOADED page). `of` = how many of the keys
 * had a count. n and from are null when nothing is on file. Pure.
 */
export function savedSpan(keys, cov) {
  const saved = cov && cov.saved ? cov.saved : {};
  const oldest = cov && cov.oldest ? cov.oldest : {};
  let n = null;
  let of = 0;
  let from = null;
  for (const pk of Array.isArray(keys) ? keys : []) {
    if (Number.isFinite(saved[pk])) { n = (n || 0) + saved[pk]; of += 1; }
    const d = oldest[pk];
    if (typeof d === 'string' && DAY_RE.test(d) && (!from || d < from)) from = d;
  }
  return { n, of, from };
}

/**
 * removedLine(vm, cov) → { total, days: [day], parts: [{ pk, n }] } | null —
 * the saved posts marked removed (never counted as saved), per account, when
 * the read model reports them (`removedPostCount`, feature-detected). Pure.
 */
export function removedLine(vm, cov) {
  const removed = cov && cov.removed ? cov.removed : null;
  if (!removed) return null;
  const keys = (vm && Array.isArray(vm.accounts)) ? vm.accounts : [];
  const parts = keys.filter((pk) => removed[pk] && removed[pk].n > 0).map((pk) => ({ pk, n: removed[pk].n, day: removed[pk].day || null }));
  if (!parts.length) return null;
  const days = [...new Set(parts.map((x) => x.day).filter(Boolean))].sort();
  return { total: parts.reduce((t, x) => t + x.n, 0), days, parts };
}

function _platName(bp) {
  const meta = getPlatformMeta(bp);
  return (meta && (meta.name || meta.label)) || bp;
}

/**
 * savedFromTotals(keys, totals) → { pk: n } from post-history totals asked per
 * platform key. The read model matches a key against platform_key OR
 * base_platform, so the primary key's total also holds its second accounts'
 * posts: those are taken back out (facebook 382 − facebook_2 175 = 207). Pure.
 */
export function savedFromTotals(keys, totals) {
  const out = {};
  for (const pk of keys) {
    const t = totals[pk];
    if (!Number.isFinite(t)) continue;
    const bp = baseOf(pk);
    if (pk !== bp) { out[pk] = t; continue; }
    const others = keys.filter((k) => k !== pk && baseOf(k) === bp);
    if (others.some((k) => !Number.isFinite(totals[k]))) continue; // cannot separate: unknown
    out[pk] = t - others.reduce((n, k) => n + totals[k], 0);
  }
  return out;
}

/**
 * loadCoverage(vm) → { ok, saved: { pk: n }, reported: { pk: { n, day } },
 * removed: { pk: { n, day } } | null, basis }.
 * Saved counts come from the dashboard read model's per-account `postCount`
 * (exact platform key, removed posts excluded: one read). When that read
 * fails, from post-history totals with the base-platform overlap taken out.
 * The profile count and the removed count only when the read model carries
 * them (TODO(read model): `profilePostCount`, `profilePostCountDay`,
 * `removedPostCount`, `removedPostDay`; unit report, needs_from_others).
 */
export async function loadCoverage(vm) {
  const out = { ok: false, saved: {}, reported: {}, removed: null, oldest: {}, basis: null };
  if (!vm || !vm.ok || !vm.accountId || !window.api || !window.api.v2) return out;
  const keys = Array.isArray(vm.accounts) ? vm.accounts : [];
  let cards = null;
  try {
    const d = window.api.v2.dashboard && typeof window.api.v2.dashboard.load === 'function'
      ? await window.api.v2.dashboard.load(vm.accountId) : null;
    if (d && Array.isArray(d.platformCards)) cards = d.platformCards;
  } catch (_) { cards = null; }
  if (cards) {
    const byKey = new Map(cards.filter((c) => c && c.platform).map((c) => [c.platform, c]));
    let anyRemoved = false;
    const removed = {};
    for (const pk of keys) {
      const c = byKey.get(pk);
      if (!c) continue;
      if (Number.isFinite(c.postCount)) out.saved[pk] = c.postCount;
      // w2a1i: the oldest saved post's day (the true start of "All").
      if (typeof c.oldestPostDay === 'string' && DAY_RE.test(c.oldestPostDay)) out.oldest[pk] = c.oldestPostDay;
      if (Number.isFinite(c.profilePostCount)) out.reported[pk] = { n: c.profilePostCount, day: c.profilePostCountDay || null };
      if (Object.prototype.hasOwnProperty.call(c, 'removedPostCount')) {
        anyRemoved = true;
        if (Number.isFinite(c.removedPostCount) && c.removedPostCount > 0) removed[pk] = { n: c.removedPostCount, day: c.removedPostDay || null };
      }
    }
    if (anyRemoved) out.removed = removed;
    out.basis = 'dashboard';
  } else if (window.api.v2.postHistory && typeof window.api.v2.postHistory.load === 'function') {
    const totals = {};
    await Promise.all(keys.map(async (pk) => {
      try {
        const r = await window.api.v2.postHistory.load(vm.accountId, { platform: pk, limit: 1 });
        const t = r ? Number(r.total) : NaN;
        if (Number.isFinite(t)) totals[pk] = t;
      } catch (_) { /* that account's count stays unknown */ }
    }));
    out.saved = savedFromTotals(keys, totals);
    out.basis = 'post-history';
  }
  out.ok = Object.keys(out.saved).length > 0;
  return out;
}

// ---------------------------------------------------------------------------
// SUGGESTIONS (read-only) and stage-2 writes (feature-detected)
// ---------------------------------------------------------------------------

/** loadSuggestions(accountId) → { ok, groups[] } from post-groups:suggest (read-only). */
export async function loadSuggestions(accountId) {
  const api = window.api && window.api.v2 && window.api.v2.postGroups;
  if (!accountId || !api || typeof api.suggest !== 'function') return { ok: false, groups: [], reason: 'unavailable' };
  try {
    const r = await api.suggest(accountId);
    if (!r || r.error || !Array.isArray(r.groups)) return { ok: false, groups: [], reason: 'error' };
    return { ok: true, groups: r.groups, rulesVersion: Number.isInteger(r.rulesVersion) ? r.rulesVersion : null };
  } catch (_) {
    return { ok: false, groups: [], reason: 'error' };
  }
}

/**
 * openSuggestions(suggestions, groups, uploadIds) → the suggestions still worth
 * showing: at least two members are loaded uploads in view, and they are not
 * already one post. Pure.
 */
export function openSuggestions(suggestions, groups, uploadIds) {
  const inView = uploadIds instanceof Set ? uploadIds : new Set(uploadIds || []);
  const groupOf = new Map();
  for (const g of Array.isArray(groups) ? groups : []) for (const p of g.uploads) groupOf.set(p.postId, g.key);
  const out = [];
  for (const s of Array.isArray(suggestions) ? suggestions : []) {
    const ids = (s && Array.isArray(s.postIds) ? s.postIds : []).map(Number).filter((id) => inView.has(id));
    if (ids.length < 2) continue;
    const keys = new Set(ids.map((id) => groupOf.get(id)));
    if (keys.size < 2) continue;
    out.push(s);
  }
  return out;
}

/**
 * True when the stage-2 write channels exist (0.7, audited 9bcc2833) AND this
 * Mac may write owner data. post_group_overrides travels in the edition, so a
 * reader's grouping would be replaced by the next update (fix16 ipc-guard,
 * roles-welcome-r1-2): pass ctx and the Merge / Split / Group-with controls are
 * removed for a reader. Main refuses POST_GROUPS writes on a reader as well.
 */
export function canRegroup(ctx) {
  const api = typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.postGroups;
  if (!(api && typeof api.create === 'function' && typeof api.split === 'function' && typeof api.undo === 'function')) return false;
  return canWriteOwnerData(ctx);
}

/** mergeUploads(accountId, postIds) → { ok, error } — writes post_group_overrides. */
export async function mergeUploads(accountId, postIds, { reason = null, rulesVersion = null, source = 'suggestion-accepted' } = {}) {
  if (!canRegroup()) return { ok: false, error: 'Grouping is not available in this version.' };
  try {
    const payload = { postIds, source: source === 'manual' ? 'manual' : 'suggestion-accepted' };
    if (reason) payload.reason = String(reason).slice(0, 480);
    if (Number.isInteger(rulesVersion)) payload.rulesVersion = rulesVersion;
    const r = await window.api.v2.postGroups.create(accountId, payload);
    if (!r || r.error) return { ok: false, error: (r && r.error) || 'nothing changed' };
    return { ok: true, result: r };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'nothing changed' };
  }
}

/** splitUpload(accountId, postId) → { ok, error } — forces one upload to stand alone. */
export async function splitUpload(accountId, postId) {
  if (!canRegroup()) return { ok: false, error: 'Grouping is not available in this version.' };
  try {
    const r = await window.api.v2.postGroups.split(accountId, { postId });
    if (!r || r.error) return { ok: false, error: (r && r.error) || 'nothing changed' };
    return { ok: true, result: r };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'nothing changed' };
  }
}

/** undoGrouping(accountId, postIds) → { ok, error } — the overrides are kept, marked undone. */
export async function undoGrouping(accountId, postIds) {
  if (!canRegroup()) return { ok: false, error: 'Grouping is not available in this version.' };
  try {
    const r = await window.api.v2.postGroups.undo(accountId, { postIds });
    if (!r || r.error) return { ok: false, error: (r && r.error) || 'nothing changed' };
    return { ok: true, result: r };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'nothing changed' };
  }
}

// ---------------------------------------------------------------------------
// THE POST PAGE
// ---------------------------------------------------------------------------

/**
 * loadPostPage(accountId, group) → { ok, key, details: Map(postId → detail),
 * failed: [postId] }. One postDetail read per upload (top comments, the latest
 * shares/saves as the capability rule measures them, the full daily series).
 */
export async function loadPostPage(accountId, group) {
  const out = { ok: false, key: group ? group.key : null, details: new Map(), failed: [] };
  const api = window.api && window.api.v2 && window.api.v2.postDetail;
  if (!accountId || !group || !api || typeof api.load !== 'function') return out;
  await Promise.all(group.uploads.map(async (p) => {
    try {
      const r = await api.load(accountId, p.postId, { commentSort: 'top' });
      if (!r || !r.post) { out.failed.push(p.postId); return; }
      out.details.set(p.postId, r);
    } catch (_) {
      out.failed.push(p.postId);
    }
  }));
  out.ok = out.details.size > 0;
  return out;
}

/**
 * loadJumpCards(accountId) → the weekly brief's jump cards (read-only), for
 * "Around the same time". [] when the channel is missing or fails.
 */
export async function loadJumpCards(accountId) {
  const api = window.api && window.api.briefing;
  if (!accountId || !api || typeof api.weekly !== 'function') return { ok: false, cards: [], releases: [] };
  try {
    const b = await api.weekly(accountId);
    if (!b || b.ok === false) return { ok: false, cards: [], releases: [] };
    const all = [...(Array.isArray(b.cards) ? b.cards : []), ...(Array.isArray(b.alsoUnusual) ? b.alsoUnusual : [])];
    // Release cards carry the week's release pace ("Paper Lanterns had 1,238
    // Spotify plays in the 7 days to Sep 20 …"): the post page shows one only
    // for a release this post is linked to, or that it names (§5.3).
    const releases = all.filter((c) => c && c.kind === 'release' && c.headline && c.evidence && c.evidence.ref && c.evidence.ref.releaseId);
    return { ok: true, cards: all.filter((c) => c && c.jump === true && c.timing && c.passport), releases };
  } catch (_) {
    return { ok: false, cards: [], releases: [] };
  }
}

/** jumpCardsFor(cards, group) → the jump cards whose interval holds one of this post's uploads. Pure. */
export function jumpCardsFor(cards, group) {
  if (!group) return [];
  const ids = new Set(group.uploads.map((p) => Number(p.postId)));
  return (Array.isArray(cards) ? cards : []).filter((c) => {
    const posts = c && c.timing && Array.isArray(c.timing.posts) ? c.timing.posts : [];
    return posts.some((x) => ids.has(Number(x && x.id)));
  });
}

/**
 * jumpModelFromCard(card) → the components/jump-card.js model for a brief jump
 * card, without its posts list (the reader is already on the post).
 */
export function jumpModelFromCard(card) {
  if (!card || !card.passport) return null;
  const t = card.timing || {};
  return {
    passport: card.passport,
    interval: t.interval || null,
    // jumpWords is the usual.js jump sentence { headline, shareText }; the
    // card headline is the plain change sentence when there is none.
    headline: (card.jumpWords && typeof card.jumpWords === 'object' ? card.jumpWords.headline : card.jumpWords) || card.headline || '',
    shareText: card.jumpWords && typeof card.jumpWords === 'object' ? (card.jumpWords.shareText || null) : null,
    posts: [],
    timing: t.lead ? { lead: t.lead, baseRateText: t.baseRateText || (t.parts && t.parts.baseRateText) || null } : null,
  };
}

// ---------------------------------------------------------------------------
// PASSPORTS for upload figures (views, likes, saves). Comments and shares have
// no metric kind in the passport vocabulary yet (unit report, needs), so they
// print through the format kernel as plain numerals, never as passport cells.
// ---------------------------------------------------------------------------
const PASSPORT_FIELDS = Object.freeze({ views: 'views', likes: 'likes', saves: 'saves' });

/**
 * uploadPassport(p, field, { artist, persona, value, capturedAt }) → a §4.1
 * passport for one upload's figure, or null for a field with no metric kind.
 * The value is the upload's own; nothing is summed. A stored 0 the platform
 * uses for "not reported" (Facebook photo views) becomes absent with its reason.
 */
export function uploadPassport(p, field, opts = {}) {
  const kind = PASSPORT_FIELDS[field];
  if (!p || !kind) return null;
  const value = Object.prototype.hasOwnProperty.call(opts, 'value') ? opts.value : p[field];
  const capturedAt = opts.capturedAt || p.capturedAt || null;
  const absent = value == null ? { absentReason: p.hasMetrics ? 'platform_silent' : 'not_captured_yet' } : {};
  return buildPassport({
    kind,
    platform: p.pk,
    platformKey: p.pk,
    handle: p.handle ? `@${String(p.handle).replace(/^@/, '')}` : null,
    persona: opts.persona || null,
    artist: opts.artist || null,
    scope: 'account',
    value,
    dataDate: capturedAt ? dayKey(capturedAt) : null,
    capturedAt,
    postType: p.type,
    lane: 'auto',
    method: 'browser',
    ...absent,
  });
}

// ---------------------------------------------------------------------------
// WHY A FIGURE IS ABSENT (the fixed reason list, lib/passport-format
// ABSENT_REASONS). The renderer twin of electron/v2/read-models/
// _metric-capability.js: those platforms never report the metric, so the cell
// says "not on Instagram", never 0.
// ---------------------------------------------------------------------------
const NO_SHARES = new Set(['instagram', 'youtube', 'youtubemusic', 'twitch', 'spotify', 'soundcloud']);
const NO_SAVES = new Set(['facebook', 'instagram', 'youtube', 'youtubemusic', 'twitch', 'spotify', 'soundcloud']);
const NO_VIEWS = new Set(['bluesky', 'twitter']);
const VIEWLESS_TYPES = Object.freeze({ instagram: ['Photo', 'Carousel'], facebook: ['Photo', 'Text post', 'Post'] });

/** absentFor(p, field) → { reason, vars } for a null figure, or null when the value is present. */
export function absentFor(p, field) {
  if (!p) return { reason: null, vars: null };
  if (p[field] != null) return null;
  const plat = _platName(p.bp);
  if (field === 'shares' && NO_SHARES.has(p.bp)) return { reason: 'not_a_metric', vars: { platform: plat } };
  if (field === 'saves' && NO_SAVES.has(p.bp)) return { reason: 'not_a_metric', vars: { platform: plat } };
  if (field === 'views' && NO_VIEWS.has(p.bp)) return { reason: 'not_a_metric', vars: { platform: plat } };
  if (field === 'views' && (VIEWLESS_TYPES[p.bp] || []).includes(p.typeLabel)) {
    return { reason: 'not_for_post_type', vars: { platform: plat, type: String(p.typeLabel).toLowerCase() } };
  }
  if (!p.hasMetrics) return { reason: 'not_captured_yet', vars: null };
  return { reason: 'platform_silent', vars: null };
}

// ---------------------------------------------------------------------------
// A FIGURE THE NEWEST CAPTURE DID NOT RE-READ (§5.3 "14 · Sep 14, not re-read")
// ---------------------------------------------------------------------------
const HISTORY_FIELDS = Object.freeze(['views', 'likes', 'comments']);

/**
 * carriedFigure(p, field) → { n, day, capturedAt } | null. When the upload's
 * newest capture holds no value for `field` but an earlier capture did, the
 * last value read and its day (the cell prints it muted and dated). Only the
 * fields the history carries (views, likes, comments). Pure.
 */
export function carriedFigure(p, field) {
  if (!p || p[field] != null || !HISTORY_FIELDS.includes(field)) return null;
  const hist = Array.isArray(p.history) ? p.history : [];
  for (let i = hist.length - 1; i >= 0; i -= 1) {
    const h = hist[i];
    if (h && h[field] != null) {
      if (p.capDay && h.day >= p.capDay) return null; // the newest capture itself: not carried
      return { n: h[field], day: h.day, capturedAt: h.capturedAt || null };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// RELEASES around a post (§5.3 "Around the same time": release pace only when
// a link to the release exists or is suggested; the suggestion is triggered
// when the caption or the artist's own comment names the release).
// ---------------------------------------------------------------------------
let _relCache = { accountId: null, list: null };

/** loadReleaseTitles(accountId) → [{ id, title }] (discography read model, read-only). */
export async function loadReleaseTitles(accountId) {
  if (!accountId) return [];
  if (_relCache.accountId === accountId && Array.isArray(_relCache.list)) return _relCache.list;
  const api = window.api && window.api.v2 && window.api.v2.discography;
  if (!api || typeof api.load !== 'function') return [];
  try {
    const r = await api.load(accountId);
    const list = (r && Array.isArray(r.releases) ? r.releases : [])
      .filter((x) => x && x.id && typeof x.title === 'string' && x.title.trim())
      .map((x) => ({ id: String(x.id), title: x.title.trim() }));
    _relCache = { accountId, list };
    return list;
  } catch (_) { return []; }
}

/** loadPostLinks(accountId, postIds) → { ok, pills: { postId: { releaseId, releaseTitle, matchType } } }. */
export async function loadPostLinks(accountId, postIds) {
  const api = window.api && window.api.v2 && window.api.v2.attribution;
  if (!accountId || !api || typeof api.promoPills !== 'function') return { ok: false, pills: {} };
  try {
    const r = await api.promoPills(accountId, postIds);
    if (!r || r.error || !r.pills || typeof r.pills !== 'object') return { ok: false, pills: {} };
    return { ok: true, pills: r.pills };
  } catch (_) { return { ok: false, pills: {} }; }
}

/** True when the post→release link write exists (attribution:link / undo). */
export function canLinkRelease(ctx) {
  const api = typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.attribution;
  if (!(api && typeof api.link === 'function' && typeof api.undo === 'function')) return false;
  // post_release_links travels in the edition: a reader's link would vanish at
  // the next update, so the Link control is removed for a reader (fix16 ipc-guard).
  return canWriteOwnerData(ctx);
}

/** linkUploadsToRelease(accountId, postIds, releaseId) → { ok, ids: [linkId], error }. */
export async function linkUploadsToRelease(accountId, postIds, releaseId) {
  if (!canLinkRelease()) return { ok: false, ids: [], error: 'Linking is not available in this version.' };
  const ids = [];
  for (const postId of postIds) {
    try {
      const r = await window.api.v2.attribution.link(accountId, { postId, releaseId });
      if (!r || r.error || r.ok === false) return { ok: false, ids, error: (r && r.error) || 'nothing changed' };
      if (r.id != null) ids.push(r.id);
    } catch (err) {
      return { ok: false, ids, error: (err && err.message) || 'nothing changed' };
    }
  }
  return { ok: true, ids };
}

/**
 * liveLinksFor(accountId, releaseId, postIds) → { ok, links: [{ id, postId,
 * matchType, marker, linkedAt }] }: the LIVE links from these uploads to that
 * release (the existing linked-posts read, read only). `ok: false` when the
 * read is missing or fails: nothing can then say which links exist.
 */
export async function liveLinksFor(accountId, releaseId, postIds) {
  const read = typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.attribution
    ? window.api.v2.attribution.linkedPosts : null;
  if (!accountId || releaseId == null || typeof read !== 'function') return { ok: false, links: [] };
  const want = new Set((postIds || []).map((n) => Number(n)));
  try {
    const r = await read(accountId, releaseId);
    if (!r || r.error || !Array.isArray(r.links)) return { ok: false, links: [] };
    const links = r.links
      .filter((l) => l && l.id != null && want.has(Number(l.postId)))
      .map((l) => ({ id: l.id, postId: Number(l.postId), matchType: l.matchType ?? null, marker: l.marker ?? null, linkedAt: l.linkedAt ?? null }));
    return { ok: true, links };
  } catch (_) { return { ok: false, links: [] }; }
}

/** unlinkRelease(accountId, linkIds) → { ok } — sets the links aside (undo). */
export async function unlinkRelease(accountId, linkIds) {
  if (!canLinkRelease()) return { ok: false };
  try {
    for (const id of linkIds) {
      const r = await window.api.v2.attribution.undo(accountId, id);
      if (!r || r.error) return { ok: false };
    }
    return { ok: true };
  } catch (_) { return { ok: false }; }
}

function _foldText(s) {
  return String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[“”«»„]/g, '"').replace(/[‘’]/g, "'").toLowerCase();
}
function _reEsc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * namesRelease(text, title) → true when `text` names the release: the title
 * as whole words, and — for a one-word title, which ordinary words collide
 * with ("Home", "Blue") — only inside quotes. Titles under 4 letters never
 * match. Pure.
 */
export function namesRelease(text, title) {
  const t = _foldText(title).trim();
  const x = _foldText(text);
  if (!t || !x || t.replace(/[^\p{L}\p{N}]/gu, '').length < 4) return false;
  const words = t.split(/\s+/).filter(Boolean);
  const core = words.map(_reEsc).join('\\s+');
  if (words.length === 1) return new RegExp(`["']\\s*${core}\\s*[,.!?]?\\s*["']`, 'u').test(x);
  return new RegExp(`(^|[^\\p{L}\\p{N}])${core}($|[^\\p{L}\\p{N}])`, 'u').test(x);
}

/**
 * releaseMentions(group, { releases, details }) → [{ releaseId, title, where }]
 * The releases this post's caption or the artist's own comments name.
 * `where`: 'caption' | { platform } (the upload whose artist comment names it).
 * `details` is the post page's Map(postId → postDetail). Pure.
 */
export function releaseMentions(group, { releases = [], details = null } = {}) {
  if (!group || !Array.isArray(releases) || !releases.length) return [];
  const out = [];
  const seen = new Set();
  const own = (author, p) => {
    const a = String(author || '').replace(/^@/, '').trim().toLowerCase();
    return !!a && group.uploads.some((q) => q.handle && String(q.handle).replace(/^@/, '').trim().toLowerCase() === a && (!p || q.bp === p.bp));
  };
  for (const r of releases) {
    if (seen.has(r.id)) continue;
    let where = null;
    for (const p of group.uploads) {
      if (namesRelease(p.caption, r.title)) { where = { kind: 'caption', pk: p.pk }; break; }
    }
    if (!where && details instanceof Map) {
      for (const p of group.uploads) {
        const d = details.get(Number(p.postId));
        const cs = d && Array.isArray(d.comments) ? d.comments : [];
        if (cs.some((c) => own(c.author, p) && namesRelease(c.text, r.title))) { where = { kind: 'comment', pk: p.pk }; break; }
      }
    }
    if (where) { seen.add(r.id); out.push({ releaseId: r.id, title: r.title, where }); }
  }
  return out;
}

/**
 * releasePaceFor(card, group) → the brief's release card when this post was
 * published inside that card's reading interval (base → new reading), else
 * null. Timing only: nothing here says the post caused the plays. Pure.
 */
export function releasePaceFor(card, group) {
  const rd = card && card.readings;
  if (!rd || !rd.base || !rd.new || !group) return null;
  const from = String(rd.base.date || '').slice(0, 10);
  const to = String(rd.new.date || '').slice(0, 10);
  if (!from || !to) return null;
  const inside = group.uploads.some((p) => p.d && p.d >= from && p.d <= to);
  return inside ? card : null;
}

// "Not related" is the owner's answer on this Mac: kept per artist, post and
// release in localStorage (a per-Mac convenience; a missing store just shows
// the suggestion again).
const REL_DISMISS_KEY = 'content.releaseSuggest.notRelated.v1';
function _dismissRead() {
  try {
    const raw = globalThis.localStorage && globalThis.localStorage.getItem(REL_DISMISS_KEY);
    const a = raw ? JSON.parse(raw) : [];
    return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : [];
  } catch (_) { return []; }
}
/** releaseDismissed(accountId, anchor, releaseId) → true when the owner said "Not related". */
export function releaseDismissed(accountId, anchor, releaseId) {
  return _dismissRead().includes(`${accountId}|${anchor}|${releaseId}`);
}
/** dismissRelease(accountId, anchor, releaseId) → true when stored. */
export function dismissRelease(accountId, anchor, releaseId) {
  try {
    const k = `${accountId}|${anchor}|${releaseId}`;
    const list = _dismissRead().filter((x) => x !== k);
    list.push(k);
    globalThis.localStorage.setItem(REL_DISMISS_KEY, JSON.stringify(list.slice(-500)));
    return true;
  } catch (_) { return false; }
}

// ---------------------------------------------------------------------------
// DOT STRIP (B6 #34) — each upload as a dot against its OWN account's usual
// ---------------------------------------------------------------------------
// One row per account connection (platform key): uploads are never pooled
// across platforms or accounts. A dot's x is the upload's "vs usual" ratio from
// the ONE rule (posts:performance), on a log scale where 1× is that account's
// usual and the band is half to double of it. Same-age ratios are solid;
// "ages differ" ratios are hollow (muted, ≈). Uploads with no baseline are
// counted per row, never drawn as 0.
export const STRIP_LO = 1 / 8;
export const STRIP_HI = 16;
export const STRIP_BAND = Object.freeze({ lo: 0.5, hi: 2 });

/** stripX(ratio) → 0…1 on the strip's log axis (clamped; `clamped` when outside). */
export function stripX(ratio) {
  const r = Math.min(STRIP_HI, Math.max(STRIP_LO, ratio));
  const x = (Math.log(r) - Math.log(STRIP_LO)) / (Math.log(STRIP_HI) - Math.log(STRIP_LO));
  return { x, clamped: ratio < STRIP_LO || ratio > STRIP_HI };
}

/**
 * dotStripRows(groups, perf, order?) → [{ pk, bp, handle, dots: [{ postId,
 *   openId, ratio, basis, x, clamped }], noBaseline, n }]
 * `perf` is the Map(groupKey → { byPost }) from loadGroupPerformance. Rows
 * follow `order` (account keys) when given, else first appearance. Pure.
 */
export function dotStripRows(groups, perf, order) {
  const P = perf instanceof Map ? perf : new Map();
  const rows = new Map();
  for (const g of Array.isArray(groups) ? groups : []) {
    const s = P.get(g.key);
    for (const p of Array.isArray(g.uploads) ? g.uploads : []) {
      if (!p || !p.pk) continue;
      let row = rows.get(p.pk);
      if (!row) {
        row = { pk: p.pk, bp: baseOf(p.pk), handle: p.handle || null, dots: [], noBaseline: 0, n: 0 };
        rows.set(p.pk, row);
      }
      row.n += 1;
      const r = s && s.byPost instanceof Map ? s.byPost.get(Number(p.postId)) : null;
      if (!r || r.ratio == null || !Number.isFinite(r.ratio) || r.ratio <= 0) { row.noBaseline += 1; continue; }
      const { x, clamped } = stripX(r.ratio);
      row.dots.push({ postId: p.postId, openId: g.first ? g.first.postId : p.postId, ratio: r.ratio, basis: r.basis === 'same_age' ? 'same_age' : 'ages_differ', x, clamped });
    }
  }
  const out = [...rows.values()];
  if (Array.isArray(order) && order.length) {
    const at = (pk) => { const i = order.indexOf(pk); return i < 0 ? order.length : i; };
    out.sort((a, b) => at(a.pk) - at(b.pk));
  }
  for (const row of out) row.dots.sort((a, b) => a.x - b.x);
  return out;
}
