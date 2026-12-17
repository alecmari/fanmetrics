// screens/explore/report/summary.js — optimize-16 U12, THE ONE-PAGE SUMMARY.
//
// A single, shareable page for teammates: who, when, four headline figures,
// one chart, follower movement per connection, the three biggest moves, one
// line on pitching, and how fresh the captures are. It is a DIFFERENT
// RENDERING of the SAME composed document every other report view reads —
// electron/v2/report/compose.js's ReportDocument — never a second read. The
// preset (derive.js `SUMMARY_PRESET_ID`) picks the four sections this page
// distils; `buildSummaryModel` reads only their blocks; `renderSummaryPage`
// draws it; `buildSummaryExportHtml` wraps the SAME markup for the EXISTING
// `export.save` PDF path (actions.js). No IPC, no electron change.
//
// HONESTY RULES THIS FILE HOLDS (BRIEF-COMMON "Honesty laws"):
//   · absent ≠ zero. Every figure is `null` until a block actually carries it,
//     and a null prints as a dash with its reason — never as 0.
//   · follower figures are PER CONNECTION and are never added together.
//   · streams are CUMULATIVE first (owner ruling 2026-10-12): the streams tile
//     is the ONE combined figure the engine states (each service's gain over
//     its own dates, added) with the combined lifetime beside it, and a
//     "Streams by service" list always prints the breakdown (service, gain,
//     span, dates, lifetime, data-through). This file adds nothing itself: it
//     reads the engine's `streams-combined` block, and when a (older) document
//     has none it prints a dash with the reason rather than summing rows.
//   · a connection whose capture SOURCE changed inside the period (e.g. a
//     rounded public count replaced by an exact one) is marked, and is kept
//     out of "largest gain" and "top moves": the jump is a change of ruler,
//     not growth.
//   · pitching figures cover every pitch on record when the engine says the
//     period does not narrow them, and the line says so.
//   · the chart never bridges a stretch of more than two weeks with no capture.
//
// Pure: no DOM, no window.api, no wall clock. Numbers are formatted here, in
// one place, because the page's typography is its own (Hanken Grotesk,
// tabular figures) and not the multi-page document's mono figure rung.

import { escapeHtml, getPlatformMeta, platformAccountLabel, EN_US } from '../../../lib.js';
import { fmtCount as kCount, fmtSigned as kSigned, fmtPct as kPct, APPROX, THIN } from '../../../lib/passport-format.js';
// w1f fix round (2026-09-25): the one "looks rounded" rule for untagged
// readings (DESIGN-1.6 §10 exactness), shared with the passport.
import { untaggedRoundedStep, approxEvidence } from '../../../adapters/_shared/passport.js';

/** How many connections the follower list prints before saying "and N more". */
export const SUMMARY_FOLLOWER_CAP = 8;
/** How many moves the "Top moves" list prints. */
export const SUMMARY_MOVES = 3;
/** A stretch longer than this with no capture breaks the chart line. Streams
 *  are captured roughly weekly, so a week-plus-a-day is cadence, not a gap;
 *  two weeks without a look is. */
export const SUMMARY_GAP_DAYS = 14;
/** A move below this share of the largest move of its kind is not "top". */
export const SUMMARY_MATERIAL_SHARE = 0.05;
/** A connection with no capture for longer than this is named as behind. */
export const SUMMARY_STALE_DAYS = 7;

const DAY_MS = 86400000;

// ── formatting ───────────────────────────────────────────────────────────────

function isNum(v) {
  return v != null && v !== '' && Number.isFinite(Number(v));
}

function fmtInt(v) {
  return kCount(Math.round(Number(v)));
}

function fmtSigned(v) {
  return kSigned(Math.round(Number(v)));
}

function fmtPct(v, { approx = false } = {}) {
  // Kernel: one decimal, U+2212, a real sub-0.1% move prints "<0.1%" (never "0%").
  // An approximate change prints a whole percent (the kernel's rounded form);
  // its "≈" is said once, on the change beside it (passport-format.js
  // deltaParts does the same), never twice in one figure.
  return approx
    ? kPct(v, { signed: true, rounded: true }).replace(APPROX + THIN, '')
    : kPct(v, { signed: true });
}

/** A change between readings, "≈ +1,200" when either end is approximate. */
function fmtChange(v, approx) {
  return (approx ? APPROX + THIN : '') + fmtSigned(v);
}

function dayMs(iso) {
  if (!iso) return NaN;
  const s = String(iso);
  return new Date(s.length <= 10 ? s + 'T00:00:00Z' : s).getTime();
}

function fmtDay(iso, { year = false } = {}) {
  const t = dayMs(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString(EN_US, {
    month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC',
  });
}

function serviceName(key) {
  const k = String(key || '');
  if (!k) return 'One service';
  return getPlatformMeta(k).name || k;
}

function connectionName(p) {
  return platformAccountLabel({
    platformKey: p && p.platformKey,
    basePlatform: p && p.basePlatform,
    label: p && p.label,
    username: p && p.username,
  });
}

// ── reading the composed document ────────────────────────────────────────────

function sectionOf(doc, id) {
  const list = (doc && Array.isArray(doc.sections)) ? doc.sections : [];
  return list.find((s) => s && s.sectionId === id) || null;
}

function okSection(doc, id) {
  const s = sectionOf(doc, id);
  return s && s.status === 'ok' ? s : null;
}

function blockOf(section, kind, title) {
  const blocks = (section && Array.isArray(section.blocks)) ? section.blocks : [];
  return blocks.find((b) => b && b.kind === kind && (!title || b.title === title)) || null;
}

function limitsSay(section, what) {
  const limits = (section && section.honesty && Array.isArray(section.honesty.limits))
    ? section.honesty.limits : [];
  return limits.some((l) => l && l.what === what);
}

/**
 * The period's window start, counted back from the dataset clock — the same
 * anchor the engine's cover uses ("last 30 days · to <clock>"). `null` for
 * "all captures" or when no clock was recorded: then nothing is trimmed.
 */
function windowStartMs(cover) {
  const days = Number(cover && cover.windowDays);
  const end = dayMs(cover && cover.datasetClock);
  if (!Number.isInteger(days) || days <= 0 || !Number.isFinite(end)) return null;
  return end - days * DAY_MS;
}

// ── follower movement, per connection ────────────────────────────────────────

/**
 * followerEvidence(platform, windowPoints) → the exactness evidence for one
 * connection's follower readings (passport.js approxEvidence): the FULL
 * stored series' { offSteps } when the composition carries it — on the
 * series (`followerSeries.evidence`), on the platform (`evidence`), or as a
 * full-history point list (`followerSeries.history`) — else the window's own
 * points (the only evidence a composition without it holds).
 */
function followerEvidence(p, windowPoints) {
  const fs = p && p.followerSeries;
  const cands = [fs && fs.evidence, p && p.evidence];
  for (const e of cands) {
    if (e && Array.isArray(e.offSteps)) return approxEvidence(e);
  }
  if (fs && Array.isArray(fs.history) && fs.history.length) {
    // Merge: the window can hold readings the history list does not.
    return approxEvidence(fs.history.concat(windowPoints || []));
  }
  return approxEvidence(windowPoints || []);
}

function followerRows(doc) {
  const sec = okSection(doc, 'streaming.totals-trends');
  const blk = blockOf(sec, 'multi-line-chart', 'Followers by connection');
  const platforms = (blk && blk.data && Array.isArray(blk.data.platforms)) ? blk.data.platforms : [];
  return platforms.map((p) => {
    const series = (p && p.followerSeries && Array.isArray(p.followerSeries.points))
      ? p.followerSeries.points
      : (Array.isArray(p && p.points) ? p.points : []);
    const pts = series.filter((pt) => pt && isNum(pt.value));
    const first = pts[0] || null;
    const last = pts[pts.length - 1] || null;
    const current = last ? Number(last.value) : (isNum(p && p.currentValue) ? Number(p.currentValue) : null);
    const delta = (first && last && pts.length >= 2) ? Number(last.value) - Number(first.value) : null;
    const pct = (delta != null && Number(first.value) > 0) ? (delta / Number(first.value)) * 100 : null;
    const srcA = first && first.source ? String(first.source) : null;
    const srcB = last && last.source ? String(last.source) : null;
    // w1f fix round (2026-09-25): an UNTAGGED end reading that equals its own
    // K/M display rounding, in a series whose exact-tagged readings are off
    // that step, is approximate (passport.js untaggedRoundedStep). Elias
    // Thorne's TikTok read 88,300 (untagged) on Apr 19 2026 and 'exact'
    // 87,479 on Sep 21: the change prints "≈ −821", never an exact −821.
    // The stored values are untouched; only the words change.
    // w1f integration: the evidence is the FULL stored series, never only
    // the report window — a period that ends before the first exact reading
    // is still marked. followerEvidence() reads the composition's
    // full-history evidence when it carries one.
    const ev = followerEvidence(p, series);
    const approx = delta != null && (untaggedRoundedStep(first.value, first.source, ev) > 0
      || untaggedRoundedStep(last.value, last.source, ev) > 0);
    return {
      key: String((p && p.platformKey) || ''),
      name: connectionName(p),
      current,
      delta,
      pct,
      captures: pts.length,
      rounded: srcB === 'rounded',
      approx,
      sourceChanged: !!(srcA && srcB && srcA !== srcB),
    };
  }).filter((r) => r.key);
}

// ── streams ──────────────────────────────────────────────────────────────────

function catalogRows(doc) {
  const sec = okSection(doc, 'streaming.catalog-momentum');
  const table = blockOf(sec, 'table');
  const bars = blockOf(sec, 'ranked-bars');
  const rows = (table && Array.isArray(table.data)) ? table.data
    : ((bars && Array.isArray(bars.data)) ? bars.data : []);
  return { section: sec, rows: rows.filter(Boolean) };
}

/** A release's gain: the engine's combined field first, then its weekAbs. */
function gainOf(r) {
  if (!r) return null;
  const cg = r.combinedGain;
  const g = cg && typeof cg === 'object' ? cg.gain : cg;
  if (isNum(g)) return Number(g);
  return isNum(r.weekAbs) ? Number(r.weekAbs) : null;
}

function spanWords(min, max) {
  if (!isNum(min)) return '';
  const lo = Number(min);
  const hi = isNum(max) ? Number(max) : lo;
  const d = (n) => n + (n === 1 ? ' day' : ' days');
  return lo === hi ? d(lo) : lo + '\u2013' + d(hi);
}

/** The catalog's combined streams block (mode 'gain', scope 'catalog'), or null. */
function catalogStreamsBlock(doc) {
  const sec = okSection(doc, 'streaming.catalog-momentum');
  const blocks = (sec && Array.isArray(sec.blocks)) ? sec.blocks : [];
  return blocks.find((b) => b && b.kind === 'streams-combined' && b.data
    && (b.data.scope === 'catalog' || (b.data.mode === 'gain' && !b.data.releaseId))) || null;
}

/** The all-services lifetime block in the totals section, or null. */
function lifetimeStreamsBlock(doc) {
  const sec = okSection(doc, 'streaming.totals-trends');
  const blocks = (sec && Array.isArray(sec.blocks)) ? sec.blocks : [];
  return blocks.find((b) => b && b.kind === 'streams-combined' && b.data && b.data.mode === 'lifetime') || null;
}

/** One breakdown row, as the summary prints it. */
function serviceModel(s) {
  const included = !!(s && s.included);
  const gain = included && isNum(s.gain) ? Number(s.gain) : null;
  const tracks = s && s.tracks && Number.isInteger(s.tracks.total) && s.tracks.total > 0
    && Number.isInteger(s.tracks.measured) && s.tracks.measured < s.tracks.total
    ? s.tracks.measured + ' of ' + s.tracks.total + ' tracks' : '';
  const span = included ? spanWords(s.spanMinDays != null ? s.spanMinDays : s.spanDays, s.spanMaxDays != null ? s.spanMaxDays : s.spanDays) : '';
  const evenWeek = isNum(s && s.spanMinDays) && Number(s.spanMinDays) === 7 && Number(s.spanMaxDays) === 7;
  const rate = included && isNum(s.perWeek) && span && !evenWeek
    ? '\u2248 ' + fmtSigned(s.perWeek) + ' per 7 days' : '';
  return {
    label: String((s && (s.label || s.platform)) || 'A service'),
    platform: s && s.platform ? String(s.platform) : null,
    gain,
    // YouTube Music's counter is display-rounded: its gain prints with the approximation mark.
    rounded: /^youtubemusic/.test(String((s && s.platform) || '')),
    span,
    rate,
    tracks,
    dates: included && s.fromDate && s.toDate ? fmtDay(s.fromDate) + ' \u2192 ' + fmtDay(s.toDate) : '',
    lifetime: isNum(s && s.lifetime) ? Number(s.lifetime) : null,
    through: s && s.dataThrough ? fmtDay(s.dataThrough) : '',
    why: included ? '' : String((s && s.excludedWhy) || 'no comparable reading'),
  };
}

/**
 * The combined streams model from the engine's own block: { gain, gainLine,
 * lifetime, lifetimeLine, services[], spotifyCheck } or null when the document
 * carries none. Nothing is summed here.
 */
function streamsCombinedModel(doc) {
  const gb = catalogStreamsBlock(doc);
  const lb = lifetimeStreamsBlock(doc);
  const g = gb ? gb.data : null;
  const l = lb ? lb.data : null;
  if (!g && !l) return null;
  const services = (g && Array.isArray(g.services) && g.services.length ? g.services : (l && Array.isArray(l.services) ? l.services : []))
    .filter(Boolean).map(serviceModel);
  const lifetime = g && isNum(g.lifetime) ? Number(g.lifetime) : (l && isNum(l.lifetime) ? Number(l.lifetime) : null);
  const own = g && g.spotifyOwn7d && isNum(g.spotifyOwn7d.value) ? g.spotifyOwn7d : null;
  return {
    gain: g && isNum(g.gain) ? Number(g.gain) : null,
    // YouTube Music's counter is display-rounded: a gain that includes it is approximate.
    rounded: /^\u2248/.test(String((g && g.gainLine) || ''))
      || services.some((x) => x.gain != null && /^youtubemusic/.test(String(x.platform || ''))),
    gainLine: g && g.gainLine ? String(g.gainLine) : '',
    perWeek: g && isNum(g.perWeek) ? Number(g.perWeek) : null,
    everySpanIsWindow: !!(g && g.everySpanIsWindow),
    lifetime,
    lifetimeLine: (g && g.lifetimeLine) || (l && l.lifetimeLine) || '',
    services,
    spotifyCheck: own ? (own.label || 'Spotify\u2019s own 7-day figure') + ': ' + fmtInt(own.value)
      + (own.day ? ', through ' + fmtDay(own.day) : '') + ' (a cross-check, not part of the total)' : '',
  };
}

function streamsGained(doc) {
  const { section, rows } = catalogRows(doc);
  if (!section) return null;
  const c = streamsCombinedModel(doc);
  const moving = rows.filter((r) => gainOf(r) != null);
  return {
    value: c ? c.gain : null,
    combined: c,
    releases: moving.length,
    of: rows.length,
  };
}

function topRelease(doc) {
  const { section, rows } = catalogRows(doc);
  if (!section) return null;
  const ranked = rows.filter((r) => gainOf(r) != null).sort((a, b) => gainOf(b) - gainOf(a));
  const lead = ranked[0] || null;
  if (!lead) return { title: null, value: null, pct: null };
  return {
    title: String(lead.title || 'Untitled release'),
    value: gainOf(lead),
    pct: isNum(lead.weekDelta) ? Number(lead.weekDelta) : null,
  };
}

/**
 * The one chart: the lead streaming service's running total over the period
 * (the engine sorts `Streams by service` largest first). With no streams, the
 * largest connection's follower line. Fewer than two in-period captures → no
 * chart (a line needs two measured points).
 */
function chartModel(doc) {
  const sec = okSection(doc, 'streaming.totals-trends');
  const start = windowStartMs(doc && doc.cover);
  const clip = (points) => (Array.isArray(points) ? points : [])
    .filter((pt) => pt && isNum(pt.value) && Number.isFinite(dayMs(pt.date)))
    .filter((pt) => start == null || dayMs(pt.date) >= start)
    .map((pt) => ({ date: String(pt.date).slice(0, 10), value: Number(pt.value) }));

  const streams = blockOf(sec, 'multi-line-chart', 'Streams by service');
  const lead = streams && streams.data && Array.isArray(streams.data.platforms) ? streams.data.platforms[0] : null;
  if (lead) {
    const pts = clip(lead.points);
    if (pts.length >= 2) {
      const joined = (Array.isArray(lead.trackingStarted) ? lead.trackingStarted : [])
        .filter((t) => t && t.date && (start == null || dayMs(t.date) >= start));
      return {
        title: serviceName(lead.basePlatform || lead.platformKey) + ' streams',
        subtitle: 'Running total, all releases',
        points: pts,
        note: joined.length
          ? (joined.length === 1 ? 'One release' : joined.length + ' releases')
            + ' started tracking in this period; their earlier streams joined the total on that day.'
          : '',
      };
    }
  }
  const followers = blockOf(sec, 'multi-line-chart', 'Followers by connection');
  const conns = (followers && followers.data && Array.isArray(followers.data.platforms)) ? followers.data.platforms : [];
  const biggest = conns
    .filter((p) => p && isNum(p.currentValue))
    .sort((a, b) => Number(b.currentValue) - Number(a.currentValue))[0];
  if (biggest) {
    const pts = clip(biggest.points);
    if (pts.length >= 2) {
      return { title: connectionName(biggest) + ' followers', subtitle: 'Captured followers', points: pts, note: '' };
    }
  }
  return null;
}

// ── moves ────────────────────────────────────────────────────────────────────

function topMoves(doc, followers) {
  const { rows } = catalogRows(doc);
  const cands = [];
  for (const r of rows) {
    const gv = gainOf(r);
    if (gv == null || gv === 0) continue;
    cands.push({
      what: String(r.title || 'Untitled release'),
      value: gv,
      unit: 'streams',
      pct: isNum(r.weekDelta) ? Number(r.weekDelta) : null,
    });
  }
  for (const f of followers) {
    if (f.sourceChanged || f.delta == null || f.delta === 0) continue;
    cands.push({ what: f.name, value: f.delta, unit: 'followers', pct: f.pct, approx: !!f.approx });
  }
  // MATERIALITY: a move smaller than 5% of the largest move OF ITS OWN KIND
  // (streams vs followers) is noise on a small base — a 9-follower account
  // losing 7 is −78% and says nothing — so it cannot take a top-three seat.
  const biggest = {};
  for (const c of cands) biggest[c.unit] = Math.max(biggest[c.unit] || 0, Math.abs(c.value));
  const material = cands.filter((c) => Math.abs(c.value) >= (biggest[c.unit] || 0) * SUMMARY_MATERIAL_SHARE);
  // Ranked by the size of the change RELATIVE to where it started, so a
  // release and an account can share one list without comparing streams to
  // followers. A move with no computable percent ranks after every one that
  // has one, then by absolute size.
  material.sort((a, b) => {
    const ap = a.pct == null ? null : Math.abs(a.pct);
    const bp = b.pct == null ? null : Math.abs(b.pct);
    if (ap != null && bp != null && ap !== bp) return bp - ap;
    if (ap == null && bp != null) return 1;
    if (bp == null && ap != null) return -1;
    return Math.abs(b.value) - Math.abs(a.value);
  });
  return material.slice(0, SUMMARY_MOVES);
}

// ── pitching ─────────────────────────────────────────────────────────────────

/** The funnel's acceptance rate as printed: one decimal at most ("27.1%"). */
function fmtRate(rate) {
  return (Math.round(Number(rate) * 10) / 10) + '%';
}

function pitchingModel(doc) {
  const sec = okSection(doc, 'pitching.results-spend');
  if (!sec) return null;
  const funnel = blockOf(sec, 'funnel');
  const spend = blockOf(sec, 'spend');
  const f = (funnel && funnel.data) || {};
  const s = (spend && spend.data) || {};
  const per = Array.isArray(f.perPlatform) ? f.perPlatform : [];
  const submitted = isNum(f.submitted) ? Number(f.submitted) : null;
  const accepted = isNum(f.accepted) ? Number(f.accepted) : null;
  const pending = isNum(f.pending) ? Number(f.pending) : null;
  // ONE acceptance rate, READ from the pitching funnel (w1f integration,
  // 2026-09-25): funnel.acceptRatePct is accepted ÷ DECIDED pitches (accepted
  // + declined; pitch-roi-read-model.js _funnelFromRows), the figure
  // electron/v2/report/sections/pitching.js prints as "percent of decided
  // pitches accepted". This model never recomputes it. The "N of M" beside it
  // is the same funnel's own counts (accepted of accepted + rejected), so the
  // pair cannot disagree (before: "120 of 462 accepted" — 462 was every pitch
  // sent — under a 27.1% that was 120 of 442 decided; Elias Thorne's clone
  // counts are 120 accepted + 322 declined + 20 pending = 462).
  const decided = accepted != null && isNum(f.rejected) ? accepted + Number(f.rejected) : null;
  const rate = isNum(f.acceptRatePct) ? Number(f.acceptRatePct) : null;
  return {
    submitted,
    accepted,
    pending,
    decided,
    rate,
    platforms: per.map((p) => String((p && p.label) || (p && p.platformKey) || '')).filter(Boolean),
    credits: isNum(s.creditsSpent) ? Number(s.creditsSpent) : null,
    allTime: limitsSay(sec, 'report period'),
  };
}

// ── freshness ────────────────────────────────────────────────────────────────

function freshnessModel(doc) {
  const sec = okSection(doc, 'data.coverage');
  const grid = blockOf(sec, 'coverage-grid');
  const rows = [];
  for (const a of ((grid && Array.isArray(grid.data)) ? grid.data : [])) {
    for (const p of (Array.isArray(a && a.platforms) ? a.platforms : [])) rows.push(p);
  }
  if (!rows.length) return null;
  const dated = rows.filter((p) => p && Number.isFinite(dayMs(p.lastSnapshotDate)));
  const latest = dated.length
    ? dated.reduce((m, p) => (dayMs(p.lastSnapshotDate) > dayMs(m.lastSnapshotDate) ? p : m)).lastSnapshotDate
    : null;
  const behind = rows.filter((p) => p && (!Number.isFinite(dayMs(p.lastSnapshotDate))
    || (isNum(p.currentGapDays) && Number(p.currentGapDays) > SUMMARY_STALE_DAYS)));
  return {
    connections: rows.length,
    latest: latest ? String(latest).slice(0, 10) : null,
    behind: behind.map((p) => connectionName(p)),
  };
}

// ── the model ────────────────────────────────────────────────────────────────

/**
 * buildSummaryModel(doc, { orgName }) → SummaryModel | null
 *
 * SummaryModel = {
 *   artistName, orgName, periodLabel, personaLine,
 *   figures:   [{ id, label, value: string|null, sub, reason }]   // 4 tiles
 *   streams:   { gain, gainLine, lifetime, lifetimeLine, services:[{ label, gain, span,
 *                rate, tracks, dates, lifetime, through, why }], spotifyCheck } | null
 *   chart:     { title, subtitle, points:[{date,value}], note } | null
 *   followers: [{ key, name, current, delta, pct, captures, rounded, approx, sourceChanged }]
 *   followersMore: number   // connections past SUMMARY_FOLLOWER_CAP
 *   moves:     [{ what, value, unit, pct, approx? }]
 *   pitching:  { … } | null
 *   freshness: { connections, latest, behind[] } | null
 *   generatedAt
 * }
 *
 * `value` on a figure is the PRINTED string or null — null prints a dash and
 * the tile's `reason`, never a zero.
 */
export function buildSummaryModel(doc, { orgName = '' } = {}) {
  if (!doc || doc.ok !== true) return null;
  const cover = doc.cover || {};
  const followersAll = followerRows(doc);
  const followers = followersAll.slice().sort((a, b) => {
    if (a.current == null && b.current == null) return 0;
    if (a.current == null) return 1;
    if (b.current == null) return -1;
    return b.current - a.current;
  });

  const gained = streamsGained(doc);
  const lead = topRelease(doc);
  const pitch = pitchingModel(doc);
  const bestGain = followersAll
    .filter((f) => !f.sourceChanged && f.delta != null && f.delta > 0)
    .sort((a, b) => b.delta - a.delta)[0] || null;

  const sc = gained ? gained.combined : null;
  const figures = [
    {
      id: 'streams',
      label: 'Streams gained',
      value: sc && sc.gain != null ? (sc.rounded ? '\u2248\u2009' : '') + fmtSigned(sc.gain) : null,
      sub: sc && sc.gain != null ? streamsTileSub(sc) : '',
      reason: !gained ? 'The catalog has no stream captures.'
        : (sc && sc.gain == null ? 'No service has an earlier reading to compare yet.'
          : 'This report has no combined streams figure; compose it again.'),
    },
    {
      id: 'release',
      label: 'Top release',
      value: lead && lead.value != null ? fmtSigned(lead.value) : null,
      sub: lead && lead.title
        ? lead.title + (lead.pct != null ? ' · ' + fmtPct(lead.pct) : '') + ' · streams, all services'
        : '',
      reason: lead ? 'No release has a measurable change in this period.' : 'The catalog has no stream captures.',
    },
    {
      id: 'followers',
      label: 'Largest follower gain',
      value: bestGain ? fmtChange(bestGain.delta, bestGain.approx) : null,
      sub: bestGain
        ? bestGain.name + (bestGain.pct != null ? ' · ' + fmtPct(bestGain.pct, { approx: bestGain.approx }) : '')
          + (bestGain.approx ? ' · looks rounded' : '')
        : '',
      reason: followersAll.length
        ? 'No connection gained followers between its captures in this period.'
        : 'No follower captures cover this period.',
    },
    {
      id: 'pitching',
      label: 'Pitch acceptance',
      value: pitch && pitch.rate != null ? fmtRate(pitch.rate) : null,
      // The basis is named in pitching.js's own words: the N of M is the
      // funnel's accepted of its DECIDED pitches, never every pitch sent.
      sub: pitch && pitch.rate != null && pitch.decided != null && pitch.accepted != null
        ? fmtInt(pitch.accepted) + ' of ' + fmtInt(pitch.decided)
          + (pitch.decided === 1 ? ' decided pitch' : ' decided pitches') + ' accepted'
          + (pitch.allTime ? ' · every pitch on record' : '')
        : '',
      reason: pitchTileReason(pitch),
    },
  ];

  const personaLine = cover.personaMissing
    ? 'The persona this was scoped to no longer exists, so social figures cover the whole artist.'
    : (cover.personaName ? 'Social figures for ' + String(cover.personaName) + '; streams are the whole artist.' : '');

  return {
    artistName: String(cover.artistName || 'This artist'),
    orgName: String(orgName || ''),
    periodLabel: periodLine(cover),
    personaLine,
    figures,
    streams: gained ? gained.combined : null,
    chart: chartModel(doc),
    followers: followers.slice(0, SUMMARY_FOLLOWER_CAP),
    followersMore: Math.max(0, followers.length - SUMMARY_FOLLOWER_CAP),
    moves: topMoves(doc, followersAll),
    pitching: pitch,
    freshness: freshnessModel(doc),
    generatedAt: doc.generatedAt || null,
  };
}

/**
 * The streams tile's line under the combined gain: the engine's own coverage
 * and span ("across 4 of 5 services, over 7\u20139 days"), then the combined
 * lifetime. Never "this week" unless the engine says every span is the window.
 */
function streamsTileSub(sc) {
  const tail = String(sc.gainLine || '').replace(/^(?:\u2248\s*)?[+\u2212-]?[\d,]+ streams? /, '');
  const parts = [];
  if (tail) parts.push(tail);
  // The engine's own lifetime line names the services and the data-through day,
  // and every service that lags ("... through Oct 12 (YouTube through May 25)").
  if (sc.lifetimeLine) parts.push(String(sc.lifetimeLine));
  else if (sc.lifetime != null) parts.push(fmtInt(sc.lifetime) + ' streams, across the services read (no data-through day)');
  return parts.join(' \u00b7 ');
}

/**
 * The pitch tile's reason when it has no rate (w1f fix round, 2026-09-25).
 * "No pitches" is said only when none was sent: 5 sent with no reply yet is
 * a different fact, and the pitching line on the same page says it.
 */
function pitchTileReason(p) {
  if (!p) return 'Pitching was not part of this summary.';
  if (p.submitted == null || p.submitted === 0) return 'No pitches have been recorded for this artist.';
  if (!p.decided) {
    return fmtInt(p.submitted) + (p.submitted === 1 ? ' pitch sent; it is not decided' : ' pitches sent; none is decided')
      + ' yet, so there is no acceptance rate.';
  }
  return 'The pitch counts do not give an acceptance rate.';
}

/** "Last 30 days, to Sep 24, 2026" — the cover's own span, in prose. */
function periodLine(cover) {
  const days = Number(cover && cover.windowDays);
  const to = fmtDay(cover && cover.datasetClock, { year: true });
  if (Number.isInteger(days) && days > 0) {
    const span = days === 365 ? 'Last 12 months' : 'Last ' + days + ' days';
    return to ? span + ', to ' + to : span;
  }
  return to ? 'All captures, to ' + to : 'All captures';
}

// ── the chart ────────────────────────────────────────────────────────────────

const CW = 640;
const CH = 150;

function chartSvg(chart) {
  const pts = chart.points;
  const xs = pts.map((p) => dayMs(p.date));
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const vals = pts.map((p) => p.value);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  const xOf = (t) => (x1 === x0 ? CW / 2 : ((t - x0) / (x1 - x0)) * CW);
  // A little headroom so the line never sits on the frame.
  const yOf = (v) => 8 + (1 - (v - lo) / span) * (CH - 16);

  // Split into runs wherever two captures sit more than a week apart: the gap
  // is drawn as a gap, never as a straight line implying measurement.
  const runs = [];
  let cur = [];
  pts.forEach((p, i) => {
    if (i > 0 && (xs[i] - xs[i - 1]) > SUMMARY_GAP_DAYS * DAY_MS) {
      runs.push(cur);
      cur = [];
    }
    cur.push([xOf(xs[i]), yOf(p.value)]);
  });
  if (cur.length) runs.push(cur);

  const r1 = (n) => Math.round(n * 10) / 10;
  const shapes = runs.map((run) => {
    if (run.length === 1) {
      return '<circle class="rsum-dot" cx="' + r1(run[0][0]) + '" cy="' + r1(run[0][1]) + '" r="3" />';
    }
    const line = run.map((q, i) => (i ? 'L' : 'M') + r1(q[0]) + ' ' + r1(q[1])).join(' ');
    const area = line + ' L' + r1(run[run.length - 1][0]) + ' ' + CH + ' L' + r1(run[0][0]) + ' ' + CH + ' Z';
    return '<path class="rsum-area" d="' + area + '" />'
      + '<path class="rsum-line" d="' + line + '" />';
  }).join('');
  const dots = pts.length <= 40
    ? pts.map((p, i) => '<circle class="rsum-dot" cx="' + r1(xOf(xs[i])) + '" cy="' + r1(yOf(p.value)) + '" r="2" />').join('')
    : '';

  const first = pts[0];
  const last = pts[pts.length - 1];
  const label = chart.title + ', ' + fmtInt(first.value) + ' on ' + fmtDay(first.date)
    + ' to ' + fmtInt(last.value) + ' on ' + fmtDay(last.date) + ', ' + pts.length + ' captures';
  return '<svg class="rsum-svg" viewBox="0 0 ' + CW + ' ' + CH + '" preserveAspectRatio="none"'
    + ' role="img" aria-label="' + escapeHtml(label) + '">'
    + '<line class="rsum-base" x1="0" y1="' + CH + '" x2="' + CW + '" y2="' + CH + '" />'
    + shapes + dots + '</svg>'
    + '<div class="rsum-axis" aria-hidden="true">'
    + '<span>' + escapeHtml(fmtDay(first.date)) + ' · ' + escapeHtml(fmtInt(first.value)) + '</span>'
    + '<span>' + escapeHtml(fmtDay(last.date)) + ' · ' + escapeHtml(fmtInt(last.value)) + '</span>'
    + '</div>';
}

// ── the page ─────────────────────────────────────────────────────────────────

function figureTile(f) {
  const has = f.value != null;
  return '<div class="rsum-fig' + (has ? '' : ' is-absent') + '" data-fig="' + escapeHtml(f.id) + '">'
    + '<dt class="rsum-fig-k">' + escapeHtml(f.label) + '</dt>'
    + '<dd class="rsum-fig-v">' + (has ? escapeHtml(f.value) : '<span class="rsum-dash">—</span>') + '</dd>'
    + '<dd class="rsum-fig-s">' + escapeHtml(has ? f.sub : f.reason) + '</dd>'
    + '</div>';
}

function serviceRow(x) {
  const gainCell = x.gain == null
    ? '<span class="rsum-muted">' + escapeHtml(x.why || 'no gain measured') + '</span>'
    : '<span class="rsum-delta' + (x.gain > 0 ? ' is-up' : (x.gain < 0 ? ' is-down' : '')) + '">'
      + escapeHtml((x.rounded ? APPROX + THIN : '') + fmtSigned(x.gain)) + '</span>'
      + (x.span ? ' <span class="rsum-pct">' + escapeHtml(x.span) + '</span>' : '');
  const sub = [x.dates, x.rate, x.tracks, x.through ? 'through ' + x.through : ''].filter(Boolean).join(' \u00b7 ');
  return '<li class="rsum-row">'
    + '<span class="rsum-row-name">' + escapeHtml(x.label)
    + (sub ? '<span class="rsum-sub">' + escapeHtml(sub) + '</span>' : '') + '</span>'
    + '<span class="rsum-row-now">' + (x.lifetime == null ? '<span class="rsum-dash">\u2014</span>' : escapeHtml(fmtInt(x.lifetime))) + '</span>'
    + '<span class="rsum-row-chg">' + gainCell + '</span>'
    + '</li>';
}

function streamsSection(st) {
  if (!st || !st.services.length) return '';
  return '<section class="rsum-streams">'
    + '<h3 class="rsum-h">Streams by service <span class="rsum-h-sub">streams so far, then gained</span></h3>'
    + '<ul class="rsum-rows">' + st.services.map(serviceRow).join('') + '</ul>'
    + (st.spotifyCheck ? '<p class="rsum-note">' + escapeHtml(st.spotifyCheck) + '.</p>' : '')
    + '</section>';
}

function followerRow(f) {
  let change;
  if (f.delta == null) {
    change = '<span class="rsum-muted">' + (f.captures === 1 ? 'one capture' : 'no change measured') + '</span>';
  } else {
    const tone = f.delta > 0 ? ' is-up' : (f.delta < 0 ? ' is-down' : '');
    change = '<span class="rsum-delta' + tone + '">' + escapeHtml(fmtChange(f.delta, f.approx))
      + (f.pct != null ? ' <span class="rsum-pct">' + escapeHtml(fmtPct(f.pct, { approx: f.approx })) + '</span>' : '')
      + '</span>';
  }
  const marks = [];
  if (f.rounded) marks.push('rounded count');
  else if (f.approx) marks.push('looks rounded');
  if (f.sourceChanged) marks.push('source changed, not all growth');
  return '<li class="rsum-row">'
    + '<span class="rsum-row-name">' + escapeHtml(f.name)
    + (marks.length ? '<span class="rsum-mark">' + escapeHtml(marks.join(' · ')) + '</span>' : '')
    + '</span>'
    + '<span class="rsum-row-now">' + (f.current == null ? '<span class="rsum-dash">—</span>' : escapeHtml(fmtInt(f.current))) + '</span>'
    + '<span class="rsum-row-chg">' + change + '</span>'
    + '</li>';
}

function pitchingLine(p) {
  if (!p) return 'Pitching was not part of this summary.';
  if (p.submitted == null || p.submitted === 0) return 'No pitches have been recorded for this artist.';
  const bits = [];
  // w1f (2026-09-25): sent and accepted are two different counts; the rate is
  // printed only beside its own basis, in pitching.js's words ("N of M
  // decided pitches were accepted").
  bits.push(fmtInt(p.submitted) + (p.submitted === 1 ? ' pitch sent' : ' pitches sent'));
  if (p.platforms.length) bits.push('via ' + p.platforms.join(' and '));
  let line = bits.join(' ') + '.';
  const pct = p.rate != null ? ' (' + fmtRate(p.rate) + ')' : '';
  if (p.decided != null && p.decided > 0 && p.accepted != null) {
    line += p.accepted > 0
      ? ' ' + fmtInt(p.accepted) + ' of ' + fmtInt(p.decided)
        + (p.decided === 1 ? ' decided pitch was' : ' decided pitches were') + ' accepted' + pct + '.'
      : ' None of ' + fmtInt(p.decided) + (p.decided === 1 ? ' decided pitch was' : ' decided pitches were') + ' accepted' + pct + '.';
  } else if (p.accepted != null) {
    line += ' ' + fmtInt(p.accepted) + ' accepted.';
  }
  if (p.pending) line += ' ' + fmtInt(p.pending) + ' still waiting on a reply.';
  // Credits print only when some were spent: the engine reports 0 for
  // platforms with no credit system, and "0 credits spent" would read as a
  // measured nothing.
  if (p.credits != null && p.credits > 0) line += ' ' + fmtInt(p.credits) + ' credits spent.';
  if (p.allTime) line += ' Counts every pitch on record, not only this period.';
  return line;
}

function freshnessLine(fr) {
  if (!fr) return 'No capture ledger was read for this summary.';
  let line = (fr.latest ? 'Latest capture ' + fmtDay(fr.latest, { year: true }) : 'No dated capture')
    + ' · ' + fr.connections + (fr.connections === 1 ? ' connection' : ' connections');
  if (fr.behind.length) {
    const shown = fr.behind.slice(0, 3).join(', ');
    const more = fr.behind.length > 3 ? ' and ' + (fr.behind.length - 3) + ' more' : '';
    line += ' · not captured in over a week: ' + shown + more;
  } else {
    line += ', all captured within the last week';
  }
  return line;
}

/**
 * renderSummaryPage(model) → the one page, as the inner HTML of a sheet.
 * Every interpolated string passes through escapeHtml. No data-action — the
 * page is an artifact, not an interface.
 */
export function renderSummaryPage(model) {
  if (!model) return '';
  const chart = model.chart
    ? '<section class="rsum-chart">'
      + '<h3 class="rsum-h">' + escapeHtml(model.chart.title)
      + ' <span class="rsum-h-sub">' + escapeHtml(model.chart.subtitle) + '</span></h3>'
      + chartSvg(model.chart)
      + (model.chart.note ? '<p class="rsum-note">' + escapeHtml(model.chart.note) + '</p>' : '')
      + '</section>'
    : '<section class="rsum-chart is-absent"><p class="rsum-note">'
      + 'Not enough captures in this period to draw a line.</p></section>';

  const followers = model.followers.length
    ? '<ul class="rsum-rows">' + model.followers.map(followerRow).join('') + '</ul>'
      + (model.followersMore
        ? '<p class="rsum-note">' + escapeHtml(String(model.followersMore))
          + (model.followersMore === 1 ? ' smaller connection' : ' smaller connections')
          + ' not listed; the full report has every one.</p>' : '')
    : '<p class="rsum-note">No follower captures cover this period.</p>';

  const moves = model.moves.length
    ? '<ol class="rsum-moves">' + model.moves.map((m) => '<li class="rsum-move">'
      + '<span class="rsum-move-what">' + escapeHtml(m.what) + '</span>'
      + '<span class="rsum-move-v">' + escapeHtml(fmtChange(m.value, m.approx) + ' ' + m.unit)
      + (m.pct != null ? ' · ' + escapeHtml(fmtPct(m.pct, { approx: m.approx })) : '') + '</span>'
      + '</li>').join('') + '</ol>'
    : '<p class="rsum-note">Nothing measurably moved in this period.</p>';

  return '<div class="rsum">'
    + '<header class="rsum-head">'
    + (model.orgName ? '<p class="rsum-org">' + escapeHtml(model.orgName) + '</p>' : '')
    + '<h2 class="rsum-artist">' + escapeHtml(model.artistName) + '</h2>'
    + '<p class="rsum-period">' + escapeHtml(model.periodLabel) + '</p>'
    + (model.personaLine ? '<p class="rsum-persona">' + escapeHtml(model.personaLine) + '</p>' : '')
    + '</header>'
    + '<dl class="rsum-figs">' + model.figures.map(figureTile).join('') + '</dl>'
    + streamsSection(model.streams)
    + chart
    + '<div class="rsum-cols">'
    + '<section class="rsum-col"><h3 class="rsum-h">Followers by connection</h3>'
    + '<p class="rsum-note rsum-note--lead">Each account on its own; never added together.</p>'
    + followers + '</section>'
    + '<section class="rsum-col"><h3 class="rsum-h">Top moves</h3>'
    + moves
    + '<h3 class="rsum-h rsum-h--gap">Pitching</h3>'
    + '<p class="rsum-text">' + escapeHtml(pitchingLine(model.pitching)) + '</p>'
    + '</section>'
    + '</div>'
    + '<footer class="rsum-foot">'
    + '<p class="rsum-fresh">' + escapeHtml(freshnessLine(model.freshness)) + '</p>'
    + '<p class="rsum-made">Fanmetrics'
    + (model.generatedAt ? ' · composed ' + escapeHtml(fmtDay(model.generatedAt, { year: true })) : '')
    + '</p>'
    + '</footer>'
    + '</div>';
}

/**
 * renderSummaryDocument(model) → the in-app preview: ONE sheet on the same
 * paper plane (`.rpt-doc`) every report page sits on.
 */
export function renderSummaryDocument(model) {
  if (!model) return '';
  return '<div class="rpt-doc rsum-doc" data-pages="1">'
    + '<section class="rpt-page rpt-page--summary" data-page="0" data-page-kind="summary">'
    + renderSummaryPage(model)
    + '</section></div>';
}

// ── the export ───────────────────────────────────────────────────────────────

// The app's own Hanken Grotesk, located relative to this module, tried first;
// the exported file is opened outside the app, so the system sans stands in
// when that file is not reachable. Colours are the report's paper palette
// (22-explore-rpt.css `.rpt-doc` — ink on white, one accent).
function fontFace() {
  let url = '';
  try { url = new URL('../../../fonts/HankenGrotesk[wght].woff2', import.meta.url).href; } catch (_) { url = ''; }
  return "@font-face{font-family:'Hanken Grotesk';font-weight:400 700;src:local('Hanken Grotesk')"
    + (url ? ",url('" + url.replace(/'/g, '%27') + "') format('woff2')" : '') + '}';
}

export const SUMMARY_EXPORT_CSS = [
  '*{box-sizing:border-box}',
  "html,body{margin:0;background:#fff;color:#16181d;font-family:'Hanken Grotesk',-apple-system,'SF Pro Text','Helvetica Neue',Arial,sans-serif;",
  '-webkit-print-color-adjust:exact;print-color-adjust:exact}',
  '.rsum{width:100%;max-width:190mm;margin:0 auto;padding:2mm 4mm;font-size:9.5pt;line-height:1.45;font-variant-numeric:tabular-nums;break-inside:avoid}',
  '.rsum-org{margin:0 0 3mm;font-size:8pt;font-weight:600;letter-spacing:.04em;color:#2f6df6}',
  '.rsum-artist{margin:0;font-size:28pt;font-weight:700;letter-spacing:-.02em;line-height:1.05}',
  '.rsum-period{margin:2mm 0 0;font-size:11pt;color:#4b5563}',
  '.rsum-persona{margin:1mm 0 0;font-size:8.5pt;color:#6b7280}',
  '.rsum-figs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4mm;margin:8mm 0 0;padding:0}',
  '.rsum-fig{margin:0;padding:3.5mm 4mm;border-radius:3mm;background:#f4f6fa}',
  '.rsum-fig-k{font-size:8pt;font-weight:600;color:#4b5563;margin:0}',
  '.rsum-fig-v{margin:1.5mm 0 0;font-size:19pt;font-weight:700;letter-spacing:-.01em;line-height:1.1;color:#16181d}',
  '.rsum-fig-s{margin:1.2mm 0 0;font-size:7.5pt;line-height:1.35;color:#6b7280}',
  '.rsum-dash{color:#9aa0a8}',
  '.rsum-streams{margin:7mm 0 0}',
  '.rsum-sub{display:block;font-size:7pt;color:#6b7280}',
  '.rsum-chart{margin:7mm 0 0}',
  '.rsum-h{margin:0 0 2mm;font-size:10.5pt;font-weight:650;color:#16181d}',
  '.rsum-h-sub{font-weight:400;color:#6b7280;margin-left:1.5mm;font-size:8.5pt}',
  '.rsum-h--gap{margin-top:6mm}',
  '.rsum-svg{display:block;width:100%;height:40mm;overflow:visible}',
  '.rsum-base{stroke:#e3e5e9;stroke-width:1}',
  '.rsum-line{fill:none;stroke:#2f6df6;stroke-width:2;vector-effect:non-scaling-stroke;stroke-linejoin:round;stroke-linecap:round}',
  '.rsum-area{fill:#2f6df6;fill-opacity:.08;stroke:none}',
  '.rsum-dot{fill:#2f6df6;stroke:none}',
  '.rsum-axis{display:flex;justify-content:space-between;margin:1.5mm 0 0;font-size:7.5pt;color:#6b7280}',
  '.rsum-note{margin:1.5mm 0 0;font-size:7.5pt;color:#6b7280}',
  '.rsum-note--lead{margin:0 0 2mm}',
  '.rsum-cols{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:9mm;margin:7mm 0 0}',
  '.rsum-rows{list-style:none;margin:0;padding:0}',
  '.rsum-row{display:grid;grid-template-columns:minmax(0,1fr) auto 26mm;gap:3mm;align-items:baseline;padding:1.6mm 0;border-bottom:.25pt solid #e3e5e9;font-size:8.5pt}',
  '.rsum-row-name{min-width:0}',
  '.rsum-mark{display:block;font-size:7pt;color:#9a6700}',
  '.rsum-row-now{text-align:right;font-weight:600}',
  '.rsum-row-chg{text-align:right}',
  '.rsum-delta{font-weight:600;color:#4b5563}',
  '.rsum-delta.is-up{color:#15803d}.rsum-delta.is-down{color:#b42318}',
  '.rsum-pct{font-weight:400;color:#6b7280}',
  '.rsum-muted{color:#9aa0a8}',
  '.rsum-moves{margin:0;padding:0;list-style:none;counter-reset:m}',
  '.rsum-move{counter-increment:m;display:grid;grid-template-columns:5mm minmax(0,1fr);row-gap:.5mm;padding:1.6mm 0;border-bottom:.25pt solid #e3e5e9;font-size:8.5pt}',
  '.rsum-move::before{content:counter(m);grid-row:span 2;font-weight:700;color:#2f6df6}',
  '.rsum-move-what{font-weight:600}',
  '.rsum-move-v{color:#4b5563}',
  '.rsum-text{margin:0;font-size:8.5pt;color:#374151}',
  '.rsum-foot{display:flex;justify-content:space-between;gap:6mm;margin:8mm 0 0;padding:3mm 0 0;border-top:.5pt solid #c9ccd2;font-size:7.5pt;color:#6b7280}',
  '.rsum-fresh,.rsum-made{margin:0}',
  '.rsum-made{white-space:nowrap}',
].join('');

/**
 * buildSummaryExportHtml(model, title) → a self-contained HTML document for the
 * EXISTING `export.save` PDF path (format 'pdf', kind 'report'). The same
 * `renderSummaryPage` markup the preview draws — WYSIWYG by construction.
 */
export function buildSummaryExportHtml(model, title) {
  const safeTitle = escapeHtml(String(title || 'Summary'));
  return '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
    + '<title>' + safeTitle + '</title>'
    + '<style>' + fontFace() + SUMMARY_EXPORT_CSS + '</style>'
    + '</head><body class="rsum-export">' + renderSummaryPage(model) + '</body></html>';
}
