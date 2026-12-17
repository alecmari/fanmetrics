// screens/music/release/discovery-section.js — optimize-16 U22.
//
// The release page's "Discovery" section: what the song pages in Apple Music
// for Artists and Spotify for Artists said about THIS release, from captures
// the owner already takes (owner decision 2026-09-24). Pure HTML-string render
// over `vm.discoveryPanel` (adapters/capture-extras-adapter.js buildDiscoveryVM)
// — no DOM, no window.api, no formatting of its own. Every string is escaped.
//
// Music's section grammar (components/section-grammar.js): flat section,
// Hanken title + hairline, no card shell, no Fraunces (Catalog/Music are
// zero-Fraunces). Layout, top to bottom:
//   1. a row of compact figures — lifetime streams (per platform, labelled with
//      the page it came from), Shazams (+ a small trend when two real readings
//      exist), album purchases. Never added across platforms.
//   2. the song-page window stats (streams + Spotify's own change %, then the
//      window's other metrics inline).
//   3. radio & playlists — kind · name · place · figure · window · first seen.
//   4. milestone cards — date · Apple's own line · place.
// Nothing captured → the section stays, with one honest line (the three-pane
// invariant: a section's geometry never depends on whether its data exists).
import { escapeHtml, bidi } from '../../../lib.js';
import { section } from '../../../components/section-grammar.js';
import { routeAbsence, noCaptureYetState } from '../../../components/absence.js';
import { sparkline } from '../../../components/chart-lines.js';

function fig({ value, label, sub, spark = '' }) {
  return `<div class="rdx-disc-fig">
      <div class="rdx-disc-fig-l">${escapeHtml(label)}</div>
      <div class="rdx-disc-fig-row"><span class="rdx-disc-fig-v num">${escapeHtml(value)}</span>${spark}</div>
      ${sub ? `<div class="rdx-disc-fig-s">${escapeHtml(sub)}</div>` : ''}
    </div>`;
}

function figures(d, { showSongTitle }) {
  const out = [];
  for (const l of d.lifetime) {
    const who = showSongTitle && l.songTitle ? ` · ${l.songTitle}` : '';
    out.push(fig({
      value: l.value,
      label: `Lifetime streams, ${l.platformName}${who}`,
      sub: [l.sourceLabel, l.asOfLabel ? `as of ${l.asOfLabel}` : null].filter(Boolean).join(' · '),
    }));
  }
  if (d.shazam) {
    const s = d.shazam;
    const spark = s.spark.length >= 2
      ? `<span class="rdx-disc-spark">${sparkline(s.spark, {
        w: 84, h: 22, sw: 1.5, labels: s.sparkLabels, name: 'Shazams over time', color: 'var(--chart-1)',
      })}</span>`
      : '';
    out.push(fig({
      value: s.value,
      label: 'Shazams',
      sub: [s.sourceLabel, s.asOfLabel ? `as of ${s.asOfLabel}` : null].filter(Boolean).join(' · '),
      spark,
    }));
  }
  for (const a of d.albums) {
    out.push(fig({
      value: a.value,
      label: `${a.metricLabel}, ${a.platformName}`,
      sub: [a.name, a.windowLabel, a.asOfLabel ? `as of ${a.asOfLabel}` : null].filter(Boolean).join(' · '),
    }));
  }
  return out.length ? `<div class="rdx-disc-figs">${out.join('')}</div>` : '';
}

function songRows(d, { showSongTitle }) {
  if (!d.songRows.length) return '';
  const rows = d.songRows.map((r) => {
    const change = r.changeLabel
      ? `<span class="rdx-disc-chg${r.changeTone ? ` rdx-disc-chg--${escapeHtml(r.changeTone)}` : ''}">${escapeHtml(r.changeLabel)}</span>`
      : '';
    const others = r.others.length
      ? `<span class="rdx-disc-more">${r.others.map((o) => `${escapeHtml(o.label)} <span class="num">${escapeHtml(o.value)}</span>`).join(' · ')}</span>`
      : '';
    const who = showSongTitle && r.songTitle ? `${r.songTitle} · ` : '';
    return `<div class="rdx-disc-row" role="listitem">
        <span class="rdx-disc-row-k">${escapeHtml(`${who}${r.platformName}${r.windowLabel ? `, ${r.windowLabel}` : ''}`)}</span>
        <span class="rdx-disc-row-v">${r.streams ? `<span class="num">${escapeHtml(r.streams)}</span> streams` : '—'} ${change}</span>
        ${others}
      </div>`;
  }).join('');
  return `<div class="rdx-disc-block">
      <h3 class="rdx-sub-title">From the song page</h3>
      <div class="rdx-disc-list" role="list">${rows}</div>
    </div>`;
}

function placements(d, { showSongTitle }) {
  if (!d.placements.length) return '';
  const rows = d.placements.map((p) => {
    const meta = [
      showSongTitle && p.songTitle ? p.songTitle : null,
      p.place,
      p.windowLabel,
      p.seenLabel,
    ].filter(Boolean).join(' · ');
    return `<div class="rdx-disc-pl" role="listitem">
        <span class="rdx-kind rdx-kind--${escapeHtml(p.kind)}">${escapeHtml(p.kindLabel)}</span>
        <span class="rdx-disc-pl-name">${bidi(p.name)}${meta ? `<span class="rdx-disc-meta">${escapeHtml(meta)}</span>` : ''}</span>
        <span class="rdx-disc-pl-v num">${p.figure ? escapeHtml(p.figure) : '—'}</span>
      </div>`;
  }).join('');
  return `<div class="rdx-disc-block">
      <h3 class="rdx-sub-title">Radio &amp; playlists</h3>
      <div class="rdx-disc-list" role="list" aria-label="Radio stations and playlists, most recently seen first">${rows}</div>
      <p class="rdx-disc-note">Not pitches. Apple reports these per window and gives no add date, so the date shown is when a capture first saw it.</p>
    </div>`;
}

function milestones(d, { showSongTitle }) {
  if (!d.milestones.length) return '';
  const rows = d.milestones.map((m) => {
    const meta = [showSongTitle && m.songTitle ? m.songTitle : null, m.platformName].filter(Boolean).join(' · ');
    return `<div class="rdx-disc-ms" role="listitem">
        <span class="rdx-disc-ms-d num">${escapeHtml(m.dateLabel)}</span>
        <span class="rdx-disc-ms-t">${escapeHtml(m.label)}${meta ? `<span class="rdx-disc-meta">${escapeHtml(meta)}</span>` : ''}</span>
      </div>`;
  }).join('');
  return `<div class="rdx-disc-block">
      <h3 class="rdx-sub-title">Milestones</h3>
      <div class="rdx-disc-list" role="list" aria-label="Milestones, newest first">${rows}</div>
    </div>`;
}

/**
 * renderReleaseDiscoverySection(vm) → the "Discovery" section HTML. Always a
 * section (value or typed-absent).
 */
export function renderReleaseDiscoverySection(vm) {
  const d = vm && vm.discoveryPanel;
  if (!d || !d.available) {
    return section({
      id: 'rel-discovery',
      title: 'Discovery',
      body: routeAbsence(noCaptureYetState({
        statement: 'Nothing from this song’s own pages captured yet.',
        explanation: 'Shazams, radio spins, milestones and song-page stats arrive when you open the song in Apple Music for Artists or Spotify for Artists during a capture.',
      })),
    });
  }
  // A group (album/EP) lists several songs — name the song on each line then.
  const titles = new Set([
    ...d.songRows.map((r) => r.songTitle),
    ...d.lifetime.map((r) => r.songTitle),
    ...d.placements.map((r) => r.songTitle),
    ...d.milestones.map((r) => r.songTitle),
  ].filter(Boolean));
  const opts = { showSongTitle: titles.size > 1 };
  const body = `<div class="rdx-disc">
      ${figures(d, opts)}
      ${songRows(d, opts)}
      ${placements(d, opts)}
      ${milestones(d, opts)}
    </div>`;
  return section({
    id: 'rel-discovery',
    title: 'Discovery',
    note: 'From song pages · never added across platforms',
    body,
  });
}

/**
 * lifetimeHeaderLine(vm) — the standalone page header's one-line lifetime
 * figure(s), each with the page it came from. '' when none was captured.
 */
export function lifetimeHeaderLine(vm) {
  const d = vm && vm.discoveryPanel;
  const list = d && Array.isArray(d.lifetime) ? d.lifetime : [];
  if (!list.length) return '';
  const parts = list.map((l) => `<span class="rdx-life"><span class="num">${escapeHtml(l.value)}</span> lifetime streams on ${escapeHtml(l.platformName)}<span class="rdx-life-src">${escapeHtml(l.sourceLabel)}${l.asOfLabel ? ` · as of ${escapeHtml(l.asOfLabel)}` : ''}</span></span>`);
  return `<div class="rdx-life-line">${parts.join('')}</div>`;
}

/**
 * memberStatLine(vm, memberId) — the inline song-page figure for one member
 * row of an album/EP tracklist ('' when that song has none).
 */
export function memberStatLine(vm, memberId) {
  const d = vm && vm.discoveryPanel;
  if (!d || !Array.isArray(d.songRows)) return '';
  const r = d.songRows.find((x) => x.releaseId === memberId && x.streams);
  if (!r) return '';
  return `<span class="rel-member-stat">${escapeHtml(`${r.platformName}: ${r.streams} streams${r.windowLabel ? `, ${r.windowLabel}` : ''}`)}${r.changeLabel ? ` <span class="rdx-disc-chg${r.changeTone ? ` rdx-disc-chg--${escapeHtml(r.changeTone)}` : ''}">${escapeHtml(r.changeLabel)}</span>` : ''}</span>`;
}
