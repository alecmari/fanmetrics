// screens/explore/audience/common.js — the pieces every Audience section shares
// (optimize-16 w2a1, unit u26, 2026-09-25; DESIGN-1.6 §5.5, §4.7–§4.8).
//
// A section is BARE (§5.5): a 20/600 heading on a hairline with the 48px gap
// above it, an optional one-line shared head (at most three fields, §1.1), and
// its body. Cards are for objects only (a jump card, a tile), never for a
// section. Numbers come from the passport components; dates and numbers are
// formatted only by lib/passport-format.js. Every interpolation is escaped.
import { escapeHtml } from '../../../lib.js';
import { platformName } from '../../../adapters/_shared/passport.js';
import { AUD_SECTIONS as SECTIONS } from '../audience-tabs.js';
import { updatedLineHTML } from '../../../components/updated-line.js';

export const e = escapeHtml;

/** The seven sections, in the page's order (the index follows this order). */
export { AUD_SECTIONS, AUD_SECTION_IDS } from '../audience-tabs.js';

/**
 * The section frame. `state` is 'ok' | 'loading' | 'error' | 'empty';
 * `lazy` renders the placeholder at `minHeight` (a static skeleton at the
 * section's final geometry, no shimmer) that audience.js fills when the
 * section nears the viewport.
 */
export function sectionFrame({ id, title, shared = [], right = '', body = '', lazy = false, minHeight = null, note = '', headline = '', updated = null, now = null }) {
  // 2026-09-27 round 4 (section system): the shared fields are quiet meta
  // chips beside the 20px title, and the section carries its ⌥ number.
  const fields = (Array.isArray(shared) ? shared : []).filter((x) => x != null && x !== '').slice(0, 3);
  const line = fields.length
    ? `<p class="aud-sec__shared">${fields.map((f) => `<span class="aud-chip">${e(f)}</span>`).join('')}</p>`
    : '';
  const inner = lazy
    ? `<div class="aud-lazy" data-aud-lazy="${e(id)}" style="min-height:${Math.max(120, Math.round(Number(minHeight) || 320))}px" aria-busy="true">${skeleton(minHeight)}</div>`
    : body;
  // release-18 insights: with a finding-first `headline`, the bare title stays
  // the section's h2 (its anchor and accessible name) but is drawn as the small
  // kicker above the finding sentence (styles/26-r18-insights.css).
  const finding = headline ? `<p class="ins-headline aud-sec__finding">${e(headline)}</p>` : '';
  return `<section class="aud-sec${headline ? ' aud-sec--finding' : ''}" id="aud-${e(id)}" data-aud-section="${e(id)}" aria-labelledby="aud-${e(id)}-h">`
    + `<header class="aud-sec__head"><div class="aud-sec__titles">${sectionNum(id)}<h2 class="aud-sec__t" id="aud-${e(id)}-h" tabindex="-1">${e(title)}</h2>${finding}${line}</div>`
    + (right ? `<div class="aud-sec__right">${right}</div>` : '')
    + '</header>'
    + (note ? `<p class="aud-sec__note">${e(note)}</p>` : '')
    + `<div class="aud-sec__body">${inner}</div>`
    // release-18 insights: "Updated 2 days ago" — the newest capture the
    // section's numbers come from (never drawn on a lazy placeholder).
    + (updated && !lazy ? updatedLineHTML(updated, { now, cls: 'aud-sec__updated' }) : '')
    + '</section>';
}

/** The section's number badge (its ⌥ key), or '' for an unknown id. */
export function sectionNum(id) {
  const s = SECTIONS.find((x) => x.id === id);
  return s ? `<span class="aud-sec__num n" aria-hidden="true">${e(s.key)}</span>` : '';
}

/** A static skeleton (no animation): a few ruled bars at the section's height. */
export function skeleton(minHeight) {
  const rows = Math.max(3, Math.min(8, Math.round((Number(minHeight) || 320) / 64)));
  let out = '<div class="aud-skel" aria-hidden="true">';
  for (let i = 0; i < rows; i += 1) out += `<span class="aud-skel__row" style="--w:${[92, 78, 86, 64, 88, 72, 80, 60][i % 8]}%"></span>`;
  return out + '</div>';
}

/**
 * A per-section typed error with Retry (§5.5 States). `what` names the read
 * that failed; nothing is drawn in its place, so no empty chart can read as
 * "nothing happened".
 */
export function sectionError(what, detail = '') {
  return '<div class="aud-err" role="status">'
    + `<p class="aud-err__t">${e(`Couldn’t read ${what}.`)}</p>`
    + (detail ? `<p class="aud-err__d">${e(detail)}</p>` : '')
    + '<button type="button" class="pp-btn aud-err__retry" data-action="aud:retry">Retry</button>'
    + '</div>';
}

/** One quiet line for a section with nothing to show (a fact, not an error). */
export function quietLine(text) {
  return `<p class="aud-quiet">${e(text)}</p>`;
}

/** The platform's plain name ("Instagram", "YouTube Music"). */
export function pName(platformKey) {
  return platformName(platformKey) || String(platformKey || '');
}

/** "@eliasthornemusic" or the service name when the account has no handle. */
export function accountName(row) {
  return (row && (row.handle || row.platformName)) || pName(row && row.platformKey);
}

/** Join names in prose: "A", "A and B", "A, B and C". */
export function joinAnd(items) {
  const xs = (Array.isArray(items) ? items : []).filter(Boolean);
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

/** "1 account" / "4 accounts". */
export function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Today, as an ISO instant, for ages ("4 days ago"). One clock for a render. */
export function nowIso(ctx) {
  if (ctx && typeof ctx.audNow === 'string') return ctx.audNow;
  return new Date().toISOString();
}

/**
 * A `<details>`-based pop-up menu (the Scope and Window menus, the Where
 * service pop-up). No script: the native disclosure opens it, every item is a
 * real button carrying its delegated data-action, and a repaint closes it.
 */
export function popupMenu({ label, value, items, action, id, cls = '' }) {
  const opts = (Array.isArray(items) ? items : []).map((it) => {
    const on = it.value === value;
    return `<button type="button" class="aud-menu__item${on ? ' is-on' : ''}" role="menuitemradio" aria-checked="${on ? 'true' : 'false'}"`
      + ` data-action="${e(it.action || action)}" data-v="${e(it.value)}">`
      + `<span class="aud-menu__check" aria-hidden="true">${on ? CHECK_SVG : ''}</span>`
      + `<span class="aud-menu__t">${e(it.label)}</span>`
      + (it.sub ? `<span class="aud-menu__s">${e(it.sub)}</span>` : '')
      + '</button>';
  }).join('');
  const cur = (items || []).find((it) => it.value === value);
  return `<details class="aud-menu ${e(cls)}"${id ? ` data-aud-menu="${e(id)}"` : ''}>`
    + `<summary class="aud-menu__btn" aria-haspopup="menu"><span class="aud-menu__l">${e(label)}</span>`
    + `<span class="aud-menu__v">${e(cur ? (cur.short || cur.label) : '')}</span>${CHEVRON_SVG}</summary>`
    + `<div class="aud-menu__list" role="menu" aria-label="${e(label)}">${opts}</div></details>`;
}

export const CHEVRON_SVG = '<svg class="aud-chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2.2 3.8 5 6.6l2.8-2.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHECK_SVG = '<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M2.5 6.4 5 8.8l4.6-5.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const INFO_SVG = '<svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true" focusable="false"><circle cx="6" cy="6" r="5"/><path d="M6 5.3v3.2" stroke-linecap="round"/><circle cx="6" cy="3.6" r=".7" fill="currentColor" stroke="none"/></svg>';
export const WARN_SVG = '<svg class="aud-warn__g" width="13" height="13" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><circle cx="6" cy="6" r="3.2" fill="currentColor"/></svg>';

/**
 * An ⓘ disclosure: a small button-summary that opens a short plain sentence
 * inline. Used for the "why" behind a figure that the row itself cannot hold.
 */
export function infoDisclosure(label, body, cls = '') {
  return `<details class="aud-info ${e(cls)}"><summary class="aud-info__b" aria-label="${e(label)}">${INFO_SVG}</summary>`
    + `<div class="aud-info__p">${body}</div></details>`;
}
