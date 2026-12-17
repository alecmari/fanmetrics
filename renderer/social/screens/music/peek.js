// screens/music/peek.js — Peek for a release (1.9 Plan D Releases, Task 7;
// the shared Peek contract, components/peek.js, decision 31).
//
//   registerReleasePeek()          called once from screens/music/index.js;
//                                  a second call does nothing.
//   releasePeekFill({ id, ctx })   -> { title, html, foot } | null
//
// Space on a release row (the rail, the grid, the List and Streams tables)
// opens a quick look at that release from the loaded catalog: its cover, the
// combined streams gained and total (each with the number menu), the
// tracks-reported ring (40) or "Track count not recorded", and a small
// per-service table (Service, Gained, Total so far). A rounded service shows
// no weekly change and its total with "≈" (D14); a gap is a gap, never 0.
// The figures here are combined or one service's from the catalog facts,
// which carry no source facts, so Peek draws no source trigger and passes no
// source cards (Decision 4; the release page holds each service's card).
// null when the release is not in the loaded catalog (Peek then opens nothing).
//
// "Open release" closes Peek and opens the release page through the screen's
// own 'open-release' action.
//
// Pure HTML strings; every value escaped.

import { escapeHtml, resolveArtworkUrl } from '../../lib.js';
import { fmtCount, fmtSigned } from '../../lib/passport-format.js';
import * as kit from '../../components/kit/index.js';
import { registerPeek, peekKinds, closePeek } from '../../components/peek.js';
import { registerActions, getRegisteredAction } from '../../core/events.js';
import { streamsFacts, factsFor, factsText, noGainShort } from './catalog/report-model.js';
import { releaseGainAttrs, releaseTotalAttrs } from './catalog/release-num.js';
import { windowWords } from './source-cards.js';

const e = escapeHtml;

function _find(ctx, id) {
  const d = ctx && ctx.discography;
  const list = d && Array.isArray(d.releases) ? d.releases : [];
  const key = String(id == null ? '' : id);
  if (!key) return null;
  for (const r of list) {
    if (r && String(r.id) === key) return r;
    for (const m of (r && Array.isArray(r.members) ? r.members : [])) if (m && String(m.id) === key) return m;
  }
  return null;
}

function _ring(cov, f) {
  // R5 I3: a release with nothing read (n 0 and no lifetime) has no count to show.
  if (cov && Number(cov.n) === 0 && (!f || f.lifetime == null)) return '<p class="mrp-note">Track count not recorded</p>';
  if (!cov || cov.n == null || cov.of == null || !Number.isFinite(Number(cov.of)) || !Number.isFinite(Number(cov.n)) || Number(cov.of) <= 0) {
    return '<p class="mrp-note">Track count not recorded</p>';
  }
  const n = Number(cov.n); const of = Number(cov.of);
  const label = `${fmtCount(n)} of ${fmtCount(of)} ${of === 1 ? 'track' : 'tracks'} reported`;
  return `<div class="mrp-ring">${kit.progressRing({ value: n, total: of, size: 40, label })}<span class="mrp-ring-t">${e(label)}</span></div>`;
}

function _serviceTable(id, f, ctx, title) {
  const platforms = f && Array.isArray(f.platforms) ? f.platforms : [];
  if (!platforms.length) return '';
  const rows = platforms.map((p) => {
    const one = factsFor(f, p.platform);
    const t = factsText(one);
    const gained = p.included && p.gain != null
      ? { html: `<span class="n"${releaseGainAttrs(id, one, ctx, title)}>${e(t.gain)}</span>` }
      : { html: `${kit.gapMark()}<span class="mrp-why">${e(p.rounded ? 'no weekly change' : noGainShort(p.reason))}</span>` };
    const total = p.lifetime != null ? { html: `<span class="n"${releaseTotalAttrs(id, one, ctx, title)}>${e(t.lifetime)}</span>` } : null;
    return { id: String(p.platform), cells: { service: p.label || p.platform, gained, total } };
  });
  return kit.table({
    id: 'peek-release-services', caption: { text: 'Streams by service', hidden: true },
    columns: [
      { key: 'service', label: 'Service' },
      { key: 'gained', label: 'Gained', align: 'end' },
      { key: 'total', label: 'Total so far', align: 'end' },
    ],
    rows, empty: { line: 'No streaming reading yet.' },
  });
}

/** releasePeekFill({ id, ctx }) -> the Peek content for one release, or null. */
export function releasePeekFill({ id, ctx } = {}) {
  const r = _find(ctx, id);
  if (!r) return null;
  const rid = String(r.id);
  const title = r.title && String(r.title).trim() ? String(r.title) : 'Untitled release';
  const f = r.streams !== undefined ? r.streams : streamsFacts(r);
  const t = f ? factsText(f) : null;
  const raw = typeof r.artworkUrl === 'string' ? r.artworkUrl : '';
  const url = raw ? resolveArtworkUrl(raw, (ctx && ctx.mediaCache) || {}) : '';
  const cover = `<div class="mrp-cover">${kit.coverTile({ title, artworkUrl: url || '' }, { size: 'lg' })}</div>`;
  const w = f && f.gain != null && f.fromDate && f.toDate ? { from: f.fromDate, to: f.toDate } : null;
  const gainStat = `<div class="mrp-num"${f && f.gain != null ? releaseGainAttrs(rid, f, ctx, r.title) : ''}>`
    + kit.stat({ label: w ? `Streams gained, ${windowWords(w)}` : 'Streams gained', value: f && f.gain != null ? f.gain : null, format: () => (t && t.gain) || fmtSigned(f.gain) })
    + (f && f.gain == null && t ? `<p class="mrp-why">${e(t.noGainShort)}</p>` : '')
    + '</div>';
  const lifeStat = `<div class="mrp-num"${f && f.lifetime != null ? releaseTotalAttrs(rid, f, ctx, r.title) : ''}>`
    + kit.stat({ label: t && t.lifetime != null && t.lifeThrough ? `Streams in total, ${t.lifeThrough}` : 'Streams in total', value: f && f.lifetime != null ? f.lifetime : null, format: () => (t && t.lifetime) || fmtCount(f.lifetime) })
    + '</div>';
  const html = `<div class="mrp">${cover}<div class="mrp-stats">${gainStat}${lifeStat}</div>${_ring(r.tracksCoverage, f)}${_serviceTable(rid, f, ctx, r.title)}</div>`;
  const foot = kit.button({ label: 'Open release', action: 'release-peek-open', dataAttrs: { 'release-id': rid } });
  return { title, html, foot };
}

let _actionsOn = false;

/** registerReleasePeek() -> registers the 'release' filler once (registerPeek throws on a second). */
export function registerReleasePeek() {
  if (!peekKinds().includes('release')) registerPeek('release', releasePeekFill);
  if (_actionsOn) return;
  _actionsOn = true;
  registerActions({
    // Close Peek, then open the release as every other doorway does.
    'release-peek-open': (target, ctx, eventType, event) => {
      if (eventType && eventType !== 'click') return;
      closePeek({ restoreFocus: false });
      const open = getRegisteredAction('open-release', (ctx && ctx.route) || 'music');
      if (typeof open === 'function') open(target, ctx, eventType, event);
    },
  });
}
