// layout/bell-panel.js — the bell's popover, drawn with the figure kit.
// 2026-09-27 optimize-16 figure-kit.
//
// Owner (2026-09-27): "a lot of sections are too wordy. we need to show things
// easier and more graphically. speed of getting info matters just as much."
// So every row is now ONE glanceable line (components/figure-kit.js
// compactRow): platform logo (+ @handle when the row is about an account) ·
// a 2–5 word name · one figure chip · whose it is (avatars) · when. The full
// sentence the read model composed is unchanged and one ⓘ away (and it is the
// row's accessible name), so nothing honest was dropped — only moved.
//
//   Needs you      logo · "Age & gender" · ageChip "41 d" · avatars · Start
//   Getting old    same shape, no controls (readers; the ⓘ is not a control)
//   Worth knowing  logo(@handle) · "Amber Signal" · "1K ✓" / "2.5×" / "↑ 8,851"
//                  · avatar · "6 d ago" — row click opens the finding's home
//   Footer         "4 too small to alert on · Why?" — the example is in its ⓘ
//
// Pure HTML-string renderer (layout/shell.js calls it). The model is
// layout/bell-model.js's; the count, marks and routes are unchanged.

import { escapeHtml } from '../lib.js';
import { quietNote } from '../components/section-grammar.js';
import { bellParts } from './bell-model.js';
import { fmtDay } from '../lib/passport-format.js';
import {
  compactRow, infoTip, ageChip, deltaChip, multiplierBar, milestoneBadge,
  platformLogo, sourceDot, accountLabel, artistAvatar, avatarStack, relDay,
} from '../components/figure-kit.js';

function _fmtSeenDay(iso) {
  if (!iso) return null;
  const out = fmtDay(iso, { absent: null });
  return typeof out === 'string' && out ? out : null;
}

function _targetData(r) {
  const t = r.target || {};
  return {
    'artist-id': r.artistId != null ? String(r.artistId) : null,
    route: t.route || null,
    section: t.section || null,
    seg: t.seg || null,
    'release-id': t.releaseId || null,
    'post-id': t.postId || null,
  };
}

// The capture chore's full sentence: what, for whom, and the reason (with its dates).
function _needsTip(r) {
  return [r.text, r.sub].filter(Boolean).join('. ').replace(/\.\./g, '.');
}

function _needsRow(r, { readOnly }) {
  const g = r.glance;
  if (!g) return _plainRow(r, { readOnly });
  const fig = Number.isInteger(g.daysLeft) ? ageChip(g.daysLeft, { left: true }) : ageChip(g.ageDays);
  const state = Number.isInteger(g.daysLeft) ? 'stale' : (Number.isInteger(g.ageDays) && g.ageDays >= 21 ? 'stale' : 'aging');
  return compactRow({
    lead: g.platform ? sourceDot(g.platform, state) : '',
    title: g.title,
    figure: fig,
    avatars: avatarStack(g.artists, 18),
    tip: _needsTip(r),
    action: readOnly || !r.target || !r.target.route ? null : {
      label: 'Start',
      title: 'Open Connections to capture',
      action: 'open-artist-at',
      data: _targetData(r),
    },
  });
}

function _worthFigure(f) {
  if (!f) return '';
  if (f.kind === 'milestone') return milestoneBadge(f.value);
  if (f.kind === 'mult') return multiplierBar(f.ratio, { usual: f.usual });
  if (f.kind === 'delta') return deltaChip(f.value, { rounded: f.rounded, tone: f.tone });
  if (f.kind === 'rate') return deltaChip(f.value, { unit: 'a wk', tone: 'neutral' });
  if (f.kind === 'gap') return ageChip(f.days);
  return '';
}

function _worthRow(r, today) {
  const g = r.glance;
  if (!g) return _plainRow(r, { readOnly: false });
  // Owner rule (2026-09-27): a row about an ACCOUNT names its handle next to
  // the logo, never the platform alone.
  const lead = g.handle ? accountLabel(g.platform, g.handle) : platformLogo(g.platform, 16);
  const title = g.kind === 'audience' ? 'Audience' : (g.title || '');
  return compactRow({
    lead,
    title,
    figure: _worthFigure(g.figure),
    avatars: r.artistName ? artistAvatar(r.artistName, 18) : '',
    meta: relDay(g.day, today),
    tip: r.text,
    unseen: !!r.unseen,
    open: r.target && r.target.route ? { action: 'open-artist-at', data: _targetData(r) } : null,
  });
}

// A row with no glance facts (an older one-artist caller): the sentence as
// the title, clipped by CSS, full in the ⓘ.
function _plainRow(r, { readOnly }) {
  return compactRow({
    title: r.text || '',
    avatars: r.artistName ? artistAvatar(r.artistName, 18) : '',
    tip: [r.text, r.sub].filter(Boolean).join(' · '),
    unseen: r.kind === 'worth' && !!r.unseen,
    open: !readOnly && r.target && r.target.route ? { action: 'open-artist-at', data: _targetData(r) } : null,
  });
}

// The popover (420px) — a SIBLING of the toolbar group's capsule, never a
// child of a `.lg` (a popover inside the material loses its lens, C-10b).
export function renderNotificationMenu({ model, open }) {
  if (!open) return '';
  const freshCount = bellParts(model).fresh;
  const seenDay = _fmtSeenDay(model && model.seenAt);
  const scope = model && model.artistCount > 1 ? 'both artists' : (model && model.artistCount === 1 ? 'this artist' : null);
  const headBits = ['Alerts', scope, seenDay ? `since you looked ${seenDay}` : null].filter(Boolean).join(' · ');
  const today = model && model.today ? model.today : null;
  const groupsHtml = (model.groups || []).map((g) => {
    const collapsed = g.id === 'needs' && g.collapsed;
    let body;
    if (collapsed) {
      body = compactRow({
        title: 'Captures to do',
        figure: `<span class="fk-chip fk-count">${escapeHtml(String(g.rows.length))}</span>`,
        avatars: avatarStack(Array.from(new Set(g.rows.flatMap((r) => (r.glance && r.glance.artists) || []))), 18),
        tip: g.collapsed,
        action: { label: 'Open', action: 'route', data: { route: 'connections' }, title: 'Open Connections' },
      });
    } else if (g.id === 'worth') {
      body = g.rows.map((r) => _worthRow(r, today)).join('');
    } else {
      body = g.rows.map((r) => _needsRow(r, { readOnly: !!g.readOnly })).join('');
    }
    const n = g.rows.length;
    return `<section class="bell-group bell-group--${escapeHtml(g.id)}" aria-label="${escapeHtml(g.title)}">`
      + `<h3 class="bell-gtitle">${escapeHtml(g.title)}</h3>`
      + (n > 1 ? `<span class="bell-gcount" aria-hidden="true">${n}</span>` : '')
      + `<div role="list" class="bell-list">${body}</div></section>`;
  }).join('');
  const quietHtml = (model.quiet || []).length
    ? `<div class="bell-quiet">${model.quiet.map((q) => `<p class="bell-quietline">${artistAvatar(String(q.text).split(':')[0], 16)}<span>${escapeHtml(q.text)}</span></p>`).join('')}</div>`
    : '';
  const emptyHtml = !(model.groups || []).length && !(model.quiet || []).length
    ? quietNote('Nothing to report.')
    : '';
  // Footer (DESIGN-1.6 §5.1): ONE quiet line with the count. The real example
  // (bell-model tooSmallExample — never a typed sample) moves into its ⓘ.
  const eg = model.tooSmallExample && typeof model.tooSmallExample.text === 'string' ? model.tooSmallExample : null;
  const egText = eg ? `e.g. ${eg.artistName ? `${eg.artistName}: ` : ''}${eg.text}` : '';
  const footHtml = Number.isInteger(model.tooSmall) && model.tooSmall > 0
    ? `<div class="menufoot bell-foot">`
      + `<div class="bell-foot-line"><span>${escapeHtml(`${model.tooSmall} too small to alert on`)}</span>`
      + `<span class="bell-foot-sep" aria-hidden="true">·</span>`
      + `<button class="linkbtn" type="button" data-action="route" data-route="settings" data-section="alerts">Why?</button>`
      + (eg ? infoTip(egText, { label: 'Example' }) : '')
      + `</div></div>`
    : '';
  return `
    <div id="notifmenu" class="pop lg lg--overlay" data-glass role="dialog" aria-label="Alerts">
      <div class="lg__content">
        <div class="bell-head">
          <span class="bell-htitle">${escapeHtml(headBits)}</span>
          ${freshCount > 0 ? '<button class="linkbtn" type="button" data-action="bell-mark-seen">Mark all seen</button>' : ''}
        </div>
        <div class="bell-body" data-scroll-preserve="bell">${groupsHtml}${quietHtml}${emptyHtml}</div>
        ${footHtml}
      </div>
    </div>
  `;
}
