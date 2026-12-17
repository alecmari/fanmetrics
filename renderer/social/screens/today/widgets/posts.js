// screens/today/widgets/posts.js — 2026-09-27 optimize-16 widgets.
//
// POSTS — absorbs latest-posts / pinned-post (migration v3). Reads the ONE
// posts lane latest-posts.js owns (capturedPosts — no second read). Newest
// first; posts pinned on a merged pinned-post (cfg.posts) lead. Each post's
// figure is its own platform's, with its noun; figures are never added across
// posts or platforms, and a post with no statable figure says so (absent ≠ 0).
//   S  one post: its figure + platform · date
//   M  3 posts: the first as hero, 3 thumbs
//   L  6 posts listed
import { registerWidget } from '../board.js';
import { activeWorkspaceName } from '../workspace.js';
import { getPlatformMeta } from '../../../lib.js';
import { exact } from '../../../adapters/_shared/format.js';
import { fmtDay } from '../../../lib/passport-format.js';
import { capturedPosts, postsLaneAbsent, postThumbHTML } from './latest-posts.js';
import { KIND_SIZES, bodyHTML, emptyHTML } from './wk-anatomy.js';

function who() { return activeWorkspaceName() || 'This artist'; }
const COUNT = { '1x1': 1, '2x1': 3, '2x2': 6 };

/** orderPosts(all, pinned) → pinned (in their order) first, then newest. */
export function orderPosts(all, pinned) {
  const list = Array.isArray(all) ? all.slice() : [];
  const pins = (Array.isArray(pinned) ? pinned : []).map(String);
  const lead = pins.map((id) => list.find((p) => String(p.i) === id)).filter(Boolean);
  const rest = list.filter((p) => pins.indexOf(String(p.i)) < 0);
  return lead.concat(rest);
}

function figure(p) {
  const v = exact(p.value);
  return v === null || !p.metric ? null : { v, metric: p.metric };
}

registerWidget('posts', {
  title: 'Posts',
  tray: 'Posts',
  cat: 'Social',
  multi: true,
  desc: 'Your newest (or pinned) posts, each with its own platform’s figure.',
  kicker: 'each post’s own figure · never added across platforms',
  note: 'Each figure is that post’s own, as last captured on its platform. Figures are never added '
    + 'across posts or platforms, and a post whose figure was not captured says so rather than 0.',
  sizes: KIND_SIZES.slice(),
  defaultSize: '2x1',
  render(cfg, item) {
    const size = (item && item.size) || '2x1';
    const all = capturedPosts();
    if (!all) return postsLaneAbsent(size, 'Posts reads this artist’s captured posts.');
    const pinned = (cfg && cfg.posts) || [];
    const posts = orderPosts(all, pinned).slice(0, COUNT[size] || 3);
    const pinnedFirst = pinned.length > 0;
    if (!posts.length) return emptyHTML(size, who(), 'No posts captured for this artist yet.');
    const first = posts[0];
    const f = figure(first);
    const where = getPlatformMeta(first.bp).name + (first.date ? ' · ' + fmtDay(first.date) : '');
    const win = who() + ' · ' + (pinnedFirst ? 'pinned, then newest' : 'newest');
    const hero = f ? f.v : 'No figure';
    const unit = f ? f.metric : '';
    if (size === '1x1') return bodyHTML({ size, win, hero, heroUnit: unit, sup: where });
    if (size === '2x1') {
      const media = '<span class="wk-thumbs">' + posts.map((p) => postThumbHTML(p, 'list')).join('') + '</span>';
      return bodyHTML({ size, win, hero, heroUnit: unit, sup: where, media });
    }
    const list = posts.map((p) => {
      const pf = figure(p);
      return {
        lead: postThumbHTML(p, 'list'),
        label: getPlatformMeta(p.bp).name + ' · ' + (p.handle || ''),
        sub: p.date ? fmtDay(p.date) : 'no publish date',
        value: pf ? pf.v + ' ' + pf.metric : 'not captured',
      };
    });
    return bodyHTML({ size, win, hero, heroUnit: unit, sup: where, list });
  },
});
