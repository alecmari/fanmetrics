// screens/today/widgets/release.js — 2026-09-27 optimize-16 widgets.
//
// RELEASE — absorbs countdown / pinned-release (migration v3). Reads the
// catalogue lane streaming-snapshot.js already owns (loadCatalog — no second
// read) and, at L, the weekly brief's release rows (Spotify's own 7-day
// figure per release in its first 8 weeks). Per-service figures are listed
// one service per line and are never summed.
//   S  countdown ("47 days") or "Day 12" since release
//   M  + cover + one line (title · date)
//   L  + this week's figure per service
// A pinned release (cfg.release, carried over from pinned-release) wins over
// the automatic pick.

import { registerWidget } from '../board.js';
import { activeWorkspaceName } from '../workspace.js';
import { fmtDay } from '../../../lib/passport-format.js';
import { daysBetween } from '../../../adapters/_shared/dataset-clock.js';
import { todayDay } from '../../music/catalog/adapter.js';
import { gridCoverHTML } from '../../music/catalog/view.js';
import { loadWidgetBrief, releaseRows } from '../../../adapters/today-widget-brief.js';
import { loadCatalog } from './streaming-snapshot.js';
import { KIND_SIZES, bodyHTML, emptyHTML } from './wk-anatomy.js';

function who() { return activeWorkspaceName() || 'This artist'; }

/** pickRelease(releases, today, pinnedId) → { rel, days, ahead } or null. */
export function pickRelease(releases, today, pinnedId) {
  const list = (Array.isArray(releases) ? releases : [])
    .filter((r) => r && r.releaseDate && /^\d{4}-\d{2}-\d{2}/.test(String(r.releaseDate)));
  const at = (r) => String(r.releaseDate).slice(0, 10);
  let rel = pinnedId != null ? list.find((r) => String(r.id) === String(pinnedId)) : null;
  if (!rel) {
    const ahead = list.filter((r) => at(r) > today).sort((a, b) => (at(a) < at(b) ? -1 : 1));
    const past = list.filter((r) => at(r) <= today).sort((a, b) => (at(a) > at(b) ? -1 : 1));
    rel = ahead[0] || past[0] || null;
  }
  if (!rel) return null;
  const d = daysBetween(today, at(rel));
  if (d == null || !Number.isFinite(d)) return null;
  return { rel, days: Math.abs(d), ahead: d > 0, date: at(rel) };
}

registerWidget('release', {
  title: 'Release',
  tray: 'Release',
  cat: 'Catalog',
  desc: 'The next release counting down, or days since the latest, with its cover and this week’s figures.',
  kicker: 'countdown from today, Central',
  note: 'The countdown is measured from today (Central day), same as the Releases page — never from '
    + 'the dataset’s own date. This week’s figures are each service’s own, listed one per line and '
    + 'never added together.',
  sizes: KIND_SIZES.slice(),
  defaultSize: '2x1',
  load(cfg, api) {
    const id = api && api.accountId;
    return Promise.all([
      loadCatalog(id).catch(() => null),
      loadWidgetBrief(id),
    ]).then(([catalog, brief]) => ({ catalog, brief }));
  },
  render(cfg, item, data) {
    const size = (item && item.size) || '2x1';
    const today = todayDay() || null;
    const releases = data && data.catalog && Array.isArray(data.catalog.releases) ? data.catalog.releases : [];
    const pick = today ? pickRelease(releases, today, cfg && cfg.release && cfg.release !== '__none' ? cfg.release : null) : null;
    if (!pick) {
      return emptyHTML(size, who(), releases.length
        ? 'No release date is recorded in this catalogue yet.'
        : 'No releases are held for this artist yet.');
    }
    const title = pick.rel.title || 'Untitled release';
    const dateLine = (pick.ahead ? 'Out ' : 'Out since ') + fmtDay(pick.date);
    const hero = pick.ahead ? String(pick.days) : (pick.days === 0 ? 'Out today' : 'Day ' + pick.days);
    const unit = pick.ahead ? (pick.days === 1 ? 'day' : 'days') : '';
    if (size === '1x1') {
      return bodyHTML({ size, win: title + ' · ' + (pick.ahead ? 'next release' : 'latest release'), hero, heroUnit: unit, sup: dateLine });
    }
    const media = '<span class="wk-cover">' + gridCoverHTML(pick.rel, {}) + '</span>';
    const win = who() + ' · ' + (pick.ahead ? 'next release' : 'latest release');
    let list = null;
    if (size === '2x2') {
      const row = releaseRows(data && data.brief).find((r) => String(r.releaseId) === String(pick.rel.id));
      list = [{
        label: 'Spotify', sub: row && row.asOfText ? 'own figure, 7 days to ' + row.asOfText : 'own figure, last 7 days',
        value: row && row.latestText ? row.latestText : (pick.ahead ? 'not out yet' : 'not captured'),
      }];
    }
    return bodyHTML({ size, win, hero, heroUnit: unit, sup: title + ' · ' + dateLine, media, list });
  },
});
