// adapters/capture-extras-adapter.js — optimize-16 U22 (owner decision 2026-09-24).
//
// View-models for data the owner's manual passive captures already receive and
// the app now keeps (electron/v2/read-models/capture-extras-read-model.js,
// migration 057): Apple milestone cards, radio / playlist placements, Shazam
// counts, album figures; Spotify per-song windowed stats and lifetime totals.
//
// Pure shaping + formatting. Every string a view prints is built here, once;
// views only escape and place it. Honesty rules carried through:
//   - absent stays absent: a null figure is "—"/omitted, never "0";
//   - nothing is ever added across platforms or across placements;
//   - a window is always named (the capture's own window token, in words);
//   - radio / playlist rows carry NO add date — "first seen" is when a capture
//     first showed it, and the label says exactly that.
import { formatFullNumber, getPlatformMeta } from '../lib.js';
import { fmtPct } from '../lib/passport-format.js';

const EN_US = 'en-US';

function isNum(v) { return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)); }
function fullOrNull(v) { return isNum(v) ? formatFullNumber(Number(v)) : null; }

/** 'YYYY-MM-DD' (or ISO) → "Aug 14, 2026"; unparseable → null. */
export function dateLabel(iso) {
  const s = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(EN_US, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** A capture's window token in plain words ('ltd' → 'all time', 'last_28_days' → 'last 28 days'). */
export function periodWords(token) {
  const p = String(token || '').trim().toLowerCase();
  if (!p) return null;
  if (p === 'ltd' || p === 'lifetime' || p === 'all-time') return 'all time';
  if (p === 'ytd') return 'year to date';
  if (p === 'chart_total') return 'Shazam chart total';
  let m = /^l(\d+)$/.exec(p);
  if (m) return `last ${m[1]} days`;
  m = /^last_(\d+)_days$/.exec(p);
  if (m) return `last ${m[1]} days`;
  m = /^last_(\d+)_months$/.exec(p);
  if (m) return `last ${m[1]} months`;
  return p;
}

function platformName(key) {
  if (!key) return null;
  return getPlatformMeta(String(key)).name || String(key);
}

const KIND_LABELS = Object.freeze({
  radio: 'Radio',
  playlist: 'Playlist',
  editorial: 'Editorial',
  algorithmic: 'Algorithmic',
});

const METRIC_LABELS = Object.freeze({
  streams: 'Streams',
  listeners: 'Listeners',
  saves: 'Saves',
  playlist_adds: 'Playlist adds',
  streams_per_listener: 'Streams per listener',
});

function placementVM(p) {
  const value = fullOrNull(p.value);
  const unit = p.metric === 'spins' ? (Number(p.value) === 1 ? 'spin' : 'spins')
    : (p.metric === 'plays' ? (Number(p.value) === 1 ? 'play' : 'plays') : (p.metric || ''));
  const win = periodWords(p.period);
  const first = dateLabel(p.firstSeen);
  const last = dateLabel(p.lastSeen);
  return {
    key: String(p.key || ''),
    kind: KIND_LABELS[p.kind] ? p.kind : 'playlist',
    kindLabel: KIND_LABELS[p.kind] || 'Playlist',
    name: String(p.name || ''),
    songTitle: p.songTitle || null,
    place: p.place || null,
    platformKey: p.platformKey || null,
    platformName: platformName(p.platformKey),
    figure: value ? `${value} ${unit}`.trim() : null,
    windowLabel: win,
    // No add date exists in these responses — say what the date IS.
    seenLabel: first
      ? (last && last !== first ? `First seen ${first} · last seen ${last}` : `Seen ${first}`)
      : null,
    firstSeen: p.firstSeen || null,
  };
}

function milestoneVM(m) {
  return {
    id: String(m.id || ''),
    date: m.date || null,
    dateLabel: dateLabel(m.date) || (m.dateText ? String(m.dateText) : 'Date not shown'),
    label: String(m.label || ''),
    text: m.text || null,
    place: m.place || null,
    songTitle: m.songTitle || null,
    platformKey: m.platformKey || null,
    platformName: platformName(m.platformKey),
  };
}

function statVM(s) {
  const changeTone = isNum(s.changePct) ? (Number(s.changePct) > 0 ? 'pos' : (Number(s.changePct) < 0 ? 'neg' : null)) : null;
  const value = s.metric === 'streams_per_listener'
    ? (isNum(s.value) ? Number(s.value).toLocaleString(EN_US, { maximumFractionDigits: 2 }) : null)
    : fullOrNull(s.value);
  return {
    releaseId: s.releaseId || null,
    songTitle: s.songTitle || null,
    platformKey: s.platformKey,
    platformName: platformName(s.platformKey),
    metric: s.metric,
    metricLabel: METRIC_LABELS[s.metric] || String(s.metric || ''),
    period: s.period,
    windowLabel: periodWords(s.period),
    value,
    // Spotify's own change % for the window, as reported — never re-derived.
    changeLabel: isNum(s.changePct)
      ? `${fmtPct(Number(s.changePct), { signed: true })} vs previous`
      : null,
    changeTone,
    asOfLabel: dateLabel(s.toDate || s.capturedAt),
  };
}

// The window each song's stat row leads with: the shortest window with a
// streams reading (the freshest picture), then 28 days, then anything.
const WINDOW_ORDER = ['last_7_days', 'last_28_days', 'last_12_months'];
function windowRank(p) {
  const i = WINDOW_ORDER.indexOf(p);
  return i < 0 ? WINDOW_ORDER.length : i;
}

/**
 * buildDiscoveryVM(raw) — the release page's "Discovery" section VM from the
 * read model's DiscoveryVM (`loadReleaseDetail(...).discovery`). null/absent in
 * → `{ available:false, … }` (the view prints one honest line).
 */
export function buildDiscoveryVM(raw) {
  const empty = {
    available: false, shazam: null, placements: [], milestones: [], songStats: [],
    songRows: [], lifetime: [], albums: [],
  };
  if (!raw || typeof raw !== 'object') return empty;

  let shazam = null;
  if (raw.shazam && raw.shazam.latest && isNum(raw.shazam.latest.value)) {
    const l = raw.shazam.latest;
    const series = Array.isArray(raw.shazam.series) ? raw.shazam.series.filter((p) => p && isNum(p.value)) : [];
    shazam = {
      value: formatFullNumber(Number(l.value)),
      asOfLabel: dateLabel(l.date),
      sourceLabel: l.sourceKind === 'capture'
        ? `Apple Music capture${periodWords(l.period) ? `, ${periodWords(l.period)}` : ''}`
        : 'Apple Music CSV import',
      // A trend needs two real readings; one reading is a figure, not a line.
      spark: series.length >= 2 ? series.map((p) => Number(p.value)) : [],
      sparkLabels: series.length >= 2 ? series.map((p) => dateLabel(p.date) || p.date) : [],
    };
  }

  const placements = (Array.isArray(raw.placements) ? raw.placements : []).map(placementVM)
    .filter((p) => p.name);
  const milestones = (Array.isArray(raw.milestones) ? raw.milestones : []).map(milestoneVM)
    .filter((m) => m.label);
  const songStats = (Array.isArray(raw.songStats) ? raw.songStats : []).map(statVM);

  // One compact row per song × platform: the lead window's streams + change,
  // then that window's other metrics inline.
  const bySong = new Map();
  for (const s of songStats) {
    const k = `${s.releaseId}|${s.platformKey}`;
    if (!bySong.has(k)) bySong.set(k, []);
    bySong.get(k).push(s);
  }
  const songRows = [];
  for (const [, list] of bySong) {
    const withStreams = list.filter((s) => s.metric === 'streams' && s.value != null)
      .sort((a, b) => windowRank(a.period) - windowRank(b.period));
    const lead = withStreams.find((s) => s.period === 'last_28_days') || withStreams[0] || null;
    const period = lead ? lead.period : list[0].period;
    const others = list.filter((s) => s.period === period && s.metric !== 'streams' && s.value != null)
      .map((s) => ({ label: s.metricLabel, value: s.value }));
    songRows.push({
      releaseId: list[0].releaseId,
      songTitle: list[0].songTitle,
      platformKey: list[0].platformKey,
      platformName: list[0].platformName,
      windowLabel: periodWords(period),
      streams: lead ? lead.value : null,
      changeLabel: lead ? lead.changeLabel : null,
      changeTone: lead ? lead.changeTone : null,
      others,
      asOfLabel: lead ? lead.asOfLabel : null,
    });
  }

  const lifetime = (Array.isArray(raw.lifetime) ? raw.lifetime : [])
    .filter((l) => l && isNum(l.value))
    .map((l) => ({
      releaseId: l.releaseId || null,
      songTitle: l.songTitle || null,
      platformKey: l.platformKey,
      platformName: platformName(l.platformKey),
      value: formatFullNumber(Number(l.value)),
      asOfLabel: dateLabel(l.capturedAt),
      sourceLabel: `${platformName(l.platformKey)} song page`,
    }));

  const albums = (Array.isArray(raw.albums) ? raw.albums : [])
    .filter((a) => a && isNum(a.value))
    .map((a) => ({
      name: String(a.name || ''),
      platformName: platformName(a.platformKey),
      metricLabel: a.metric === 'album_sales' ? 'Album purchases' : String(a.metric || ''),
      value: formatFullNumber(Number(a.value)),
      windowLabel: periodWords(a.period),
      asOfLabel: dateLabel(a.capturedAt),
    }));

  const available = !!(shazam || placements.length || milestones.length || songRows.length
    || lifetime.length || albums.length);
  return { available, shazam, placements, milestones, songStats, songRows, lifetime, albums };
}

/**
 * buildEditorialPlacementsVM(raw) — Music › Playlists "Editorial & algorithmic"
 * group from `loadPlaylisting(...).platformPlacements`. Groups by kind; rows
 * newest first (the read model's order). null/absent → `{ available:false }`.
 */
export function buildEditorialPlacementsVM(raw) {
  const list = raw && Array.isArray(raw.placements) ? raw.placements.map(placementVM).filter((p) => p.name) : [];
  const order = ['editorial', 'algorithmic', 'playlist', 'radio'];
  const groups = [];
  for (const kind of order) {
    const rows = list.filter((p) => p.kind === kind);
    if (!rows.length) continue;
    groups.push({
      kind,
      label: kind === 'radio' ? 'Radio stations' : (kind === 'playlist' ? 'Playlists' : `${KIND_LABELS[kind]} playlists`),
      rows,
    });
  }
  return { available: list.length > 0, groups, count: list.length };
}

/**
 * releaseEventMarkerRows(rawDetail) — pure: dated events on one release for a
 * chart's marker layer. [{ date:'YYYY-MM-DD', kind, label }], oldest first.
 *   - 'milestone'    — an Apple milestone card with a parseable date.
 *   - 'playlist-add' — a Spotify playlist placement that carries a date
 *                      (release insights). The label says "first seen on",
 *                      never "added" (fix-loop B, 2026-09-24): the date is the
 *                      first capture that showed the row, not a verified add.
 * Radio spins and Apple playlist rows have NO add date and are never markers.
 */
export function releaseEventMarkerRows(rawDetail) {
  const out = [];
  const d = rawDetail && rawDetail.discovery;
  for (const m of (d && Array.isArray(d.milestones) ? d.milestones : [])) {
    if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(String(m.date || ''))) continue;
    out.push({ date: m.date, kind: 'milestone', label: String(m.label || 'Milestone') });
  }
  const ins = rawDetail && rawDetail.insights;
  for (const p of (ins && Array.isArray(ins.playlists) ? ins.playlists : [])) {
    const date = p && (p.dateAdded || (p.payload && p.payload.dateAdded));
    if (!p || !p.name || !/^\d{4}-\d{2}-\d{2}/.test(String(date || ''))) continue;
    out.push({ date: String(date).slice(0, 10), kind: 'playlist-add', label: `First seen on ${p.name}` });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

/**
 * releaseEventMarkers(accountId, releaseId, { rawDetail }) → Promise<[{date, kind, label}]>
 * U15 hook: pass the raw release detail you already hold to avoid a second read;
 * otherwise it reads `window.api.v2.discography.releaseDetail` once. Any failure
 * → [] (a chart with no markers, never an invented one).
 */
export async function releaseEventMarkers(accountId, releaseId, { rawDetail } = {}) {
  if (rawDetail) return releaseEventMarkerRows(rawDetail);
  if (!accountId || !releaseId) return [];
  const api = (typeof window !== 'undefined' && window.api && window.api.v2) ? window.api.v2.discography : null;
  if (!api || typeof api.releaseDetail !== 'function') return [];
  try { return releaseEventMarkerRows(await api.releaseDetail(accountId, releaseId)); } catch (_) { return []; }
}

/**
 * loadPlatformMilestonesVM(accountId) → Promise<{ available, unwired, rows }>
 * U14 hook for Today: Apple milestone cards, newest first, from
 * `window.api.v2.milestones.list(accountId).platformMilestones` (the handler
 * adds that key — see the U22 report). Until it does, `unwired: true` and no
 * rows — the widget can say so rather than claim there are none.
 */
export async function loadPlatformMilestonesVM(accountId) {
  const api = (typeof window !== 'undefined' && window.api && window.api.v2) ? window.api.v2.milestones : null;
  if (!accountId || !api || typeof api.list !== 'function') return { available: false, unwired: true, rows: [] };
  let res;
  try { res = await api.list(accountId); } catch (_) { return { available: false, unwired: false, unread: true, rows: [] }; }
  const pm = res && res.platformMilestones;
  if (!pm || !Array.isArray(pm.milestones)) return { available: false, unwired: true, rows: [] };
  const rows = pm.milestones.map(milestoneVM).filter((m) => m.label);
  return { available: rows.length > 0, unwired: false, rows };
}
