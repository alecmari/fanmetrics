// screens/explore/compare/starters.js — U17 (optimize-16, 2026-09-24):
// COMPARE'S "START FROM A SUGGESTION" STATE.
//
// Compare used to open on an empty box ("Pick up to 5 posts to compare") that
// the reader had to fill by hand. It now opens on a few ready-made comparisons
// drawn from answers this artist's data already gives — and this is also where
// the retired cross-platform family lives on (the audit's merge verdict): its
// same-video matchups are offered here as a one-click posts comparison.
//
// PURE: family payloads in (the ones handlers.js `ensureCompareStarters` read
// onto `state.explore.families`), starter cards out. Every id is the subject id
// Compare already keys by (release id from the discography read, post id from
// the post record); nothing is invented, and a source that has not been read
// contributes no card rather than a placeholder.

import { growthVM } from '../families/growth.js';
import { outliersVM } from '../families/outliers.js';
import { crossplatVM } from '../families/crossplat.js';
import { MAX_SUBJECTS } from './derive.js';

function _short(s, n = 40) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : (t || 'Untitled');
}

// 2026-09-30 optimize-16: the suggestion titles name the selected artist
// ("Elias Thorne’s top 3 growers …") instead of a generic "Your …". With no
// artist name to hand they fall back to the old "Your".
function _whose(artistName) {
  const n = String(artistName == null ? '' : artistName).replace(/\s+/g, ' ').trim();
  return n ? n + '’s' : 'Your';
}

/**
 * compareStarters(vm, opts) → `[{ id, mode, ids, title, detail }]`, at most
 * four. `opts.artistName` is the selected artist's display name. `ids` always
 * has 2..MAX_SUBJECTS entries — a one-subject "comparison" is not offered.
 */
export function compareStarters(vm, opts) {
  const fams = (vm && vm.families) || {};
  const whose = _whose(opts && opts.artistName);
  const out = [];

  const growth = fams.growth;
  if (growth && !growth.unread) {
    const g = growthVM(growth, { growth: { win: '90', rank: 'gained' } });
    const top = g.rows.filter((r) => r.id).slice(0, 3);
    if (top.length >= 2) {
      out.push({
        id: 'growers-90', mode: 'releases', ids: top.map((r) => String(r.id)),
        title: `${whose} top ${top.length} growers over their latest 90 days`,
        detail: top.map((r) => _short(r.title, 28)).join(' · '),
      });
    }
    const all = growth.byWindow && Array.isArray(growth.byWindow['90']) ? growth.byWindow['90'] : [];
    const newest = all.filter((r) => r && r.id && r.date)
      .slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, 3);
    if (newest.length >= 2) {
      out.push({
        id: 'newest', mode: 'releases', ids: newest.map((r) => String(r.id)),
        title: `${whose} ${newest.length} newest releases`,
        detail: newest.map((r) => _short(r.title, 28)).join(' · '),
      });
    }
  }

  const cross = fams.crossplat;
  if (cross && !cross.unread && Array.isArray(cross.groups)) {
    // The VM ranks matchups by combined views; its arms carry no ids, so the
    // chosen group is resolved back to the raw payload by its key.
    const x = crossplatVM(cross, { crossplat: { metric: 'views' } });
    const byKey = new Map(cross.groups.map((g) => [g.key, g]));
    for (const g of x.groups) {
      const raw = byKey.get(g.key);
      const ids = raw ? raw.arms.filter((a) => a && a.id).map((a) => String(a.id)).slice(0, MAX_SUBJECTS) : [];
      if (ids.length < 2) continue;
      out.push({
        id: 'same-video', mode: 'posts', ids,
        title: `The same video on ${ids.length} platforms`,
        detail: '“' + _short(g.caption || raw.caption, 48) + '”',
      });
      break;
    }
  }

  const outl = fams.outliers;
  if (outl && !outl.unread) {
    const o = outliersVM(outl, { outliers: { thr: '3', dir: 'above' } });
    const top = o.dots.filter((d) => d.id).slice(0, 3);
    if (top.length >= 2) {
      out.push({
        id: 'best-posts', mode: 'posts', ids: top.map((d) => String(d.id)),
        title: `${whose} ${top.length} posts that most beat their account’s usual`,
        detail: top.map((d) => _short(d.caption, 24)).join(' · '),
      });
    }
  }
  return out.slice(0, 4);
}
