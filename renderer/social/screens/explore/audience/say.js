// screens/explore/audience/say.js — §5.5 item 7, "What they say"
// (optimize-16 w2a1, unit u26, 2026-09-25).
//
//   · Coverage: how many comments were read, per ACCOUNT (not per platform),
//     as one key–value line.
//   · QUESTIONS FROM FANS by the stated rule (comment-intel-read-model.js):
//     a "?" AND (second person OR a request word: chords, sheet, song, cover,
//     tickets, release, link, key) AND not one of the artist's own handles,
//     in the 14 days ending on the newest dated comment, ranked by likes then
//     recency. Plain rows with hairlines, text capped at 78ch, the whole row
//     opens the post. The rule itself is printed, so a reader can check it.
//   · REGULARS: 5 or more different posts in 90 days, with who is left out
//     and why (a platform that gives no comment dates cannot be placed in a
//     window; the artist's own accounts are not fans).
// Author names are shown here only; nothing on this screen exports them.
import { fmtDay, fmtCount } from '../../../lib/passport-format.js';
import { sourceGlyph } from '../../../components/passport.js';
import { escapeHtml } from '../../../lib.js';
import {
  sectionFrame, sectionError, quietLine, joinAnd, pName, plural, infoDisclosure,
} from './common.js';

const e = escapeHtml;
const pfoot = (html) => (html ? `<div class="aud-pfoot">${html}</div>` : '');

const SHOW_QUESTIONS = 5;

function accountLabel(aud, platformKey) {
  const r = aud && aud.readings;
  const a = r && !r.unread ? (r.accounts || []).find((x) => x.platformKey === platformKey) : null;
  const base = String(platformKey || '').replace(/_\d+$/, '');
  const at = ['instagram', 'tiktok', 'twitch', 'youtube'].indexOf(base) >= 0;
  const u = a && a.username && !/[/:?=\s]/.test(a.username) ? `${at ? '@' : ''}${a.username.replace(/^@+/, '')}` : null;
  return u ? `${pName(platformKey)} ${u}` : pName(platformKey);
}

/** The pills only; the label and window sit in the coverage panel's head. */
function coverageLine(aud, cm) {
  const per = (cm.depthByPlatform || []).map((p) => ({
    platformKey: p.platform,
    n: p.weeks.reduce((s, w) => s + (w.comments || 0), 0),
  })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  // Round 4 (2026-09-27): one chip per account, logo + name + count, each
  // counted on its own (never summed). An account whose comments carry no
  // dates keeps its chip with a "no dates" tag instead of disappearing.
  const q = cm.questions || {};
  const undated = (q.undatedPlatforms || []).filter((u) => u.comments && !u.dated
    && !per.some((x) => x.platformKey === u.platformKey));
  if (!per.length && !undated.length) return '';
  const chip = (k, n, tag) => `<span class="aud-kv__i">${sourceGlyph(k, { size: 'row', label: false })}<span class="aud-kv__k">${e(accountLabel(aud, k))}</span>`
    + ` <span class="aud-kv__v n">${e(fmtCount(n))}</span>${tag ? `<span class="aud-kv__tag">${e(tag)}</span>` : ''}</span>`;
  const items = per.map((x) => chip(x.platformKey, x.n, '')).join('')
    + undated.map((u) => chip(u.platformKey, u.comments, 'no dates')).join('');
  return `<p class="aud-kv">${items}</p>`;
}

/**
 * Who is left out for want of a comment date: a service whose comments in the
 * window are ALL undated (Facebook) is named as a service; one that dates most
 * of its comments and not a few is named with the count it could not place.
 */
function undatedParts(list) {
  const all = [];
  const some = [];
  for (const u of list || []) {
    if (!u.comments) continue;
    if (u.dated) some.push(u); else all.push(u);
  }
  const allNames = Array.from(new Set(all.map((u) => pName(u.platformKey))));
  const parts = [];
  const allText = allNames.length
    ? `${joinAnd(allNames)} comments are left out because ${allNames.length === 1 ? `${allNames[0]} gives` : 'those services give'} no comment dates.`
    : '';
  const byName = new Map();
  for (const u of some) byName.set(pName(u.platformKey), (byName.get(pName(u.platformKey)) || 0) + u.comments);
  for (const [name, n] of byName) parts.push(`${fmtCount(n)} ${name} comment${n === 1 ? '' : 's'} with no date ${n === 1 ? 'is' : 'are'} left out.`);
  return { all: allText, some: parts.join(' ') };
}
/** skipAll: the all-undated clause already printed once in the coverage foot. */
function undatedText(list, skipAll) {
  const u = undatedParts(list);
  return [skipAll ? '' : u.all, u.some].filter(Boolean).join(' ');
}

function questionRow(aud, q, o) {
  const when = q.postedAt ? fmtDay(q.postedAt, o) : null;
  const likes = q.likes == null ? 'likes not measured' : `${fmtCount(q.likes)} like${q.likes === 1 ? '' : 's'}`;
  // Round 4: the question first, then logo + account, likes and date in
  // their own columns; the author and the post stay in the row's meta.
  const who = [q.author || 'no name recorded', q.postCaption ? `on “${q.postCaption}”` : null].filter(Boolean).join(' · ');
  const inner = `<span class="aud-q__t">${e(`“${q.text}”`)}<span class="aud-q__m">${e(who)}</span></span>`
    + `<span class="aud-q__who">${sourceGlyph(q.platformKey, { size: 'row', label: false })}<span class="aud-q__a">${e(accountLabel(aud, q.platformKey))}</span></span>`
    + `<span class="aud-q__l n"${q.likes == null ? '' : ` aria-label="${e(likes)}"`}>${q.likes == null ? e(likes) : `<span aria-hidden="true">♥</span> ${e(fmtCount(q.likes))}`}</span>`
    + `<span class="aud-q__d n">${e(when || '')}</span>`;
  return q.postId
    ? `<li class="aud-q"><button type="button" class="aud-q__b" data-action="open-post-detail" data-post-id="${e(q.postId)}" aria-label="${e(`Open the post: ${q.author || 'a fan'} asked “${q.text}”`)}">${inner}</button></li>`
    : `<li class="aud-q"><div class="aud-q__b">${inner}</div></li>`;
}

function questionsBlock(aud, q, o, shared) {
  if (!q) return quietLine('Questions from fans are not available from this build’s comment reader.');
  const meta = q.from && q.to ? `${fmtDay(q.from, o)} – ${fmtDay(q.to, o)} · ${fmtCount(q.matched || 0)} of ${fmtCount(q.scanned || 0)} dated comments match` : '';
  const head = `<header class="aud-card__hd"><h3 class="aud-card__t">Questions from fans</h3>${meta ? `<span class="aud-card__s">${e(meta)}</span>` : ''}`
    + `${infoDisclosure('The rule for a question', '<p class="aud-rule">A question mark, and either “you” or a request (chords, sheet, song, cover, tickets, release, link, key); the artist’s own accounts left out. Most liked first, then newest.</p>')}</header>`;
  const left = undatedText(q.undatedPlatforms, shared);
  if (!q.rows.length) {
    return head + quietLine(`No comment in the ${q.days || 14} days to ${q.to ? fmtDay(q.to, o) : 'the newest comment'} matches the rule.`) + '@@DOOR@@'
      + pfoot(e(left));
  }
  const first = q.rows.slice(0, SHOW_QUESTIONS).map((x) => questionRow(aud, x, o)).join('');
  const more = q.rows.length > SHOW_QUESTIONS
    ? `<details class="aud-more"><summary>${e(`Show all ${q.rows.length}${q.matched > q.rows.length ? ` of ${q.matched}` : ''}`)}</summary><ul class="aud-qs">${q.rows.slice(SHOW_QUESTIONS).map((x) => questionRow(aud, x, o)).join('')}</ul></details>`
    : '';
  return head + `<ul class="aud-qs">${first}</ul>${more}` + '@@DOOR@@' + pfoot(e(left));
}

/** One dot per post commented on (capped at 12; the number beside it is exact). */
function postDots(n) {
  const k = Math.max(0, Math.min(12, Number(n) || 0));
  return `<span class="aud-dots" aria-hidden="true">${'<i></i>'.repeat(k)}</span>`;
}

function regularsBlock(aud, g, o, shared) {
  if (!g) return '';
  const head = `<header class="aud-card__hd"><h3 class="aud-card__t">Regulars</h3><span class="aud-card__s">${e(`${g.minPosts || 5}+ different posts · ${g.from && g.to ? `${fmtDay(g.from, o)} – ${fmtDay(g.to, o)}` : 'last 90 days'}`)}</span></header>`;
  const left = [undatedText(g.undatedPlatforms, shared), 'The artist’s own accounts are left out.', `${fmtCount(g.people || 0)} ${(g.people || 0) === 1 ? 'person' : 'people'} commented in that window.`].filter(Boolean).join(' ');
  if (!g.rows.length) return head + quietLine('Nobody commented on that many different posts in the window.') + pfoot(e(left));
  const rows = g.rows.map((r) => `<tr><th scope="row" class="aud-reg__n">${e(r.author)}</th>`
    + `<td class="aud-reg__p r n">${postDots(r.posts)}<span class="aud-reg__pn">${e(String(r.posts))}</span><span class="pp-vh">${e(plural(r.posts, 'post', 'posts'))}</span></td>`
    + `<td class="aud-reg__a" title="${e(joinAnd(Array.from(new Set(r.platforms.map((k) => accountLabel(aud, k))))))}">${e(joinAnd(Array.from(new Set(r.platforms.map((k) => accountLabel(aud, k))))))}</td>`
    + `<td class="aud-reg__d r n">${e(r.lastSeen ? `last ${fmtDay(r.lastSeen, o)}` : '')}</td></tr>`).join('');
  return head + `<table class="aud-reg"><caption class="pp-vh">Regular commenters</caption><thead><tr>`
    + '<th scope="col">Name</th><th scope="col" class="r">Posts</th><th scope="col">On</th><th scope="col" class="r">Last comment</th></tr></thead>'
    + `<tbody>${rows}</tbody></table>`
    + (g.more ? `<p class="aud-more-n">${e(`and ${g.more} more`)}</p>` : '')
    + pfoot(e(left));
}

/**
 * "See all comments ›" (§5.5 item 7). The dedicated Comments view is unrouted
 * (owner ruling 2026-08-20, screens/content/comments-view.js), so the door
 * opens the reachable place every comment lives: Content's post table, most
 * commented first, over 90 days — each post opens its own comments. The label
 * says exactly that. TODO(comments-view): point 'aud:see-comments' at the
 * Comments view if it is routed again.
 */
function seeAllDoor() {
  return '<p class="aud-door"><button type="button" class="pp-link aud-door__b" data-action="aud:see-comments"'
    + ` aria-label="${e('See all comments: opens Content’s post table, most commented first; each post opens its comments')}">`
    + `${e('See all comments, post by post')} <span aria-hidden="true">›</span></button></p>`;
}

export function renderSay(aud, { o = {} } = {}) {
  const cm = aud && aud.comments;
  if (!cm || cm.unread) {
    return sectionFrame({ id: 'say', title: 'What they say', body: sectionError('the comment record') });
  }
  const totals = cm.totals || { comments: 0 };
  if (!totals.comments) {
    return sectionFrame({ id: 'say', title: 'What they say', body: `<div class="aud-card aud-empty">${quietLine('No comments captured yet.')}</div>` });
  }
  // The Facebook-style caveat is printed once, in the coverage panel's foot,
  // when both cards would carry the identical sentence.
  const qAll = undatedParts(cm.questions && cm.questions.undatedPlatforms).all;
  const rAll = undatedParts(cm.regulars && cm.regulars.undatedPlatforms).all;
  const shared = !!qAll && qAll === rAll;
  const qText = qAll;
  const cov = coverageLine(aud, cm);
  const covCard = cov || shared
    ? '<div class="aud-card aud-cov"><header class="aud-card__hd aud-cov__hd"><h3 class="aud-card__t">Comments read</h3><span class="aud-card__s">last 12 months</span>'
      + `${cov}</header>${pfoot(shared ? e(qText) : '')}</div>`
    : '';
  const qHtml = questionsBlock(aud, cm.questions, o, shared);
  const qFull = qHtml.indexOf('@@DOOR@@') >= 0 ? qHtml.replace('@@DOOR@@', seeAllDoor()) : qHtml + seeAllDoor();
  return sectionFrame({
    id: 'say',
    title: 'What they say',
    shared: [cm.questions && cm.questions.to ? `newest dated comment ${fmtDay(cm.questions.to, o)}` : null],
    body: covCard
      + `<div class="aud-say"><div class="aud-card aud-say__q">${qFull}</div>`
      + `<div class="aud-card aud-say__r">${regularsBlock(aud, cm.regulars, o, shared)}</div></div>`,
  });
}
