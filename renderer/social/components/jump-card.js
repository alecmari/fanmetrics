// components/jump-card.js — THE JUMP CARD, shared by Today, Audience, Roster
// and Ask (DESIGN-1.6 §4.5; optimize-16 wave 1b, unit 1.8, 2026-09-25).
//
//   header   glyph, account, noun, interval, and the delta in --good/--bad
//   body     the jump sentence ("Unusual jump: +8,851 in the week to Sep 21
//            (a usual week is about +18)") and the 90-day share
//   posts    the posts published between the two readings: 48px cover,
//            caption, type, date, figure with "as of"
//   timing   the K23 note's first sentence; the base rate under an ⓘ
//            disclosure. Timing only: never a causal verb (usual.js lints it)
//   door     ONE visible door, "Open these posts in Content"
//   •••      "The count looks right" / "Looks like a counting glitch": local
//            notes, labelled with where they live. Neither choice changes the
//            wording of the claim anywhere.
//
// Input is `jumpModel()` from adapters/_shared/passport.js — every sentence
// comes from usual.js (jumpWords, timingNote); nothing is worded here.
// Pure string rendering, escaped, delegated data-action only.
import { escapeHtml } from '../lib.js';
import { fmtDay, fmtCount } from '../lib/passport-format.js';
import { platformName } from '../adapters/_shared/passport.js';
import { sourceGlyph, deltaChip, asOfStamp, whereThisLives } from './passport.js';

const e = escapeHtml;

const FLAG_SVG = '<svg class="pp-jump__flag" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">'
  + '<path d="M2.5 11V1.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'
  + '<path d="M3 1.8h6.6L8.2 4.3l1.4 2.5H3z" fill="currentColor"/></svg>';

const INFO_SVG = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true" focusable="false">'
  + '<circle cx="6" cy="6" r="5"/><path d="M6 5.3v3.2" stroke-linecap="round"/><circle cx="6" cy="3.6" r=".7" fill="currentColor" stroke="none"/></svg>';

function _firstSentence(text) {
  const s = String(text || '');
  const m = /^(.+?[.!?])(\s|$)/.exec(s);
  return m ? m[1] : s;
}

// Post-type words as they open a line, written out (§4.8: no display string
// is case-mapped). An unknown type prints exactly as stored.
const TYPE_LABELS = Object.freeze({
  reel: 'Reel', photo: 'Photo', video: 'Video', carousel: 'Carousel', post: 'Post', story: 'Story',
  short: 'Short', live: 'Live', clip: 'Clip', track: 'Track', status: 'Status', link: 'Link', text: 'Text',
});
function _typeLabel(w) {
  if (w == null || w === '') return null;
  const k = String(w).toLowerCase();
  return Object.prototype.hasOwnProperty.call(TYPE_LABELS, k) ? TYPE_LABELS[k] : String(w);
}

function _post(p, o) {
  // No stored cover → no image slot (an empty grey square reads as a
  // failed load); the row is text-only.
  const cover = p.cover
    ? '<img class="pp-jump__cover" src="' + e(p.cover) + '" alt="" width="48" height="48" loading="lazy" decoding="async">'
    : '';
  const meta = [_typeLabel(p.typeWord), p.date ? fmtDay(p.date, o) : null]
    .filter(Boolean).join(' · ');
  const f = p.figure;
  const fig = f && f.n != null
    ? '<span class="pp-jump__fig"><span class="n">' + e(fmtCount(f.n)) + '</span> ' + e(f.noun || '')
      + (f.asOf ? ' <span class="pp-jump__figasof">as of ' + e(fmtDay(f.asOf, o)) + '</span>' : '') + '</span>'
    : '';
  return '<li class="pp-jump__post' + (cover ? '' : ' pp-jump__post--text') + '">' + cover + '<span class="pp-jump__pbody">'
    + (p.caption ? '<span class="pp-jump__cap">' + e(p.caption) + '</span>' : '')
    + '<span class="pp-jump__meta">' + e(meta) + '</span>' + fig + '</span></li>';
}

/**
 * renderJumpCard(model, { now, notes, id }) → the card HTML, or '' when the
 * model is null (no jump — the caller shows nothing, never an empty card).
 *   notes  true → the ••• menu with the two local notes (only when wired)
 */
export function renderJumpCard(model, { now = null, notes = false, id = null } = {}) {
  if (!model || !model.passport) return '';
  const p = model.passport;
  const o = now ? { now } : {};
  const plat = platformName(p.whose && p.whose.platform);
  const who = (p.whose && (p.whose.handle || p.whose.persona)) || plat || '';
  const noun = p.metric && p.metric.noun ? p.metric.noun : '';
  const iv = model.interval;
  const interval = iv && iv.from && iv.to ? fmtDay(iv.from, o) + ' → ' + fmtDay(iv.to, o) : '';
  const posts = Array.isArray(model.posts) ? model.posts : [];
  const acct = p.whose || {};

  const menu = notes
    ? '<details class="pp-jump__more"><summary class="pp-btn pp-btn--icon" aria-label="Notes about this jump">'
      + '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><circle cx="3" cy="7" r="1.2" fill="currentColor"/><circle cx="7" cy="7" r="1.2" fill="currentColor"/><circle cx="11" cy="7" r="1.2" fill="currentColor"/></svg>'
      + '</summary><div class="pp-menu" role="menu">'
      + '<button type="button" role="menuitem" class="pp-menu__item" data-action="jump:note" data-note="looks-right">'
      + '<span class="pp-menu__t">The count looks right</span></button>'
      + '<button type="button" role="menuitem" class="pp-menu__item" data-action="jump:note" data-note="counting-glitch">'
      + '<span class="pp-menu__t">Looks like a counting glitch</span></button>'
      + '<span class="pp-menu__foot">' + whereThisLives('local') + '</span>'
      + '</div></details>'
    : '';

  return '<article class="pp-jump" data-pp-block' + (id ? ' id="' + e(id) + '"' : '') + '>'
    + '<header class="pp-jump__hd">' + sourceGlyph(acct.platform, { size: 'tile' })
    + '<span class="pp-jump__who">' + e(who) + '</span>'
    + (noun ? '<span class="pp-jump__noun">' + e(noun) + '</span>' : '')
    + (interval ? '<span class="pp-jump__int n">' + e(interval) + '</span>' : '')
    + '<span class="pp-jump__delta">' + deltaChip(p, { basis: false, flag: false, now }) + '</span>'
    + menu + '</header>'
    + '<p class="pp-jump__lede">' + FLAG_SVG + '<span>' + e(model.headline) + '</span></p>'
    + (model.shareText ? '<p class="pp-jump__share">' + e(model.shareText) + '</p>' : '')
    + (posts.length ? '<ul class="pp-jump__posts">' + posts.map((x) => _post(x, o)).join('') + '</ul>' : '')
    + (model.timing
      ? '<div class="pp-jump__timing"><p>' + e(_firstSentence(model.timing.lead)) + '</p>'
        + (model.timing.baseRateText
          ? '<details class="pp-jump__rate"><summary>' + INFO_SVG + '<span>Base rate: earlier weeks with posts</span></summary>'
            + '<p>' + e(model.timing.baseRateText) + '</p></details>'
          : '')
        + '</div>'
      : '')
    + '<footer class="pp-jump__ft">'
    + (posts.length
      ? '<button type="button" class="pp-btn" data-action="jump:open-posts"'
        + ' data-account="' + e(acct.accountKey || '') + '" data-platform="' + e(acct.platformKey || acct.platform || '') + '"'
        + ' data-from="' + e(iv && iv.from ? iv.from : '') + '" data-to="' + e(iv && iv.to ? iv.to : '') + '">'
        + 'Open these posts in Content</button>'
      : '')
    + asOfStamp(p, { now })
    + '</footer></article>';
}
