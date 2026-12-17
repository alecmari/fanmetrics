'use strict';

// ---------------------------------------------------------------------------
// U20 (1.6) — menu-bar headline + Mac notifications: the PURE text layer.
//
// Everything here is a function of its arguments: no Electron, no DB, no clock
// except where a caller passes one in. That is what lets the title, tooltip,
// menu lines and notification bodies be pinned by plain node:test.
//
// HONESTY RULES (the same ones every screen keeps):
//   * absent is not zero — a null weekly delta yields NO title (icon only),
//     never "0"; a measured zero prints as a zero.
//   * streams are printed PER SERVICE in the service's own window, and
//     audience movement PER ACCOUNT with its persona — never summed across
//     services, platforms or accounts (w2b2 u211, 2026-09-25).
//   * a finding sentence states only what the detector measured; a term it
//     did not emit drops its clause (ported from the renderer bell's
//     `findingSentence`, renderer/social/adapters/findings-adapter.js).
// ---------------------------------------------------------------------------

const { isRoundedService } = require('../v2/read-models/presentation/platform-registry');
// The registry's own spacing: "≈" + thin space (one spelling across surfaces).
const APPROX = '\u2248\u2009';

const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Mirror of the display names in renderer/social/platform-palette.js (the
// renderer cannot be required from main). Unknown keys pass through verbatim.
const PLATFORM_NAMES = Object.freeze({
  instagram: 'Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  youtubemusic: 'YouTube Music',
  spotify: 'Spotify',
  twitter: 'X',
  x: 'X',
  soundcloud: 'SoundCloud',
  bluesky: 'Bluesky',
  facebook: 'Facebook',
  applemusic: 'Apple Music',
  apple: 'Apple Music',
  twitch: 'Twitch',
  pandora: 'Pandora',
  amazon: 'Amazon Music',
  submithub: 'SubmitHub',
  groover: 'Groover',
  dailyplaylists: 'Daily Playlists',
});

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const str = (v) => (typeof v === 'string' && v.length ? v : null);

/** 5567 → "5.6k", 999 → "999", 12345 → "12k", 1234567 → "1.2M". Unsigned, rounded. */
function compactNumber(n) {
  if (!isNum(n)) return null;
  const a = Math.abs(n);
  if (a < 999.5) return String(Math.round(a));
  const units = [[1e3, 'k'], [1e6, 'M'], [1e9, 'B']];
  for (let i = 0; i < units.length; i += 1) {
    const [u, suffix] = units[i];
    const v = a / u;
    const r = v < 9.95 ? Math.round(v * 10) / 10 : Math.round(v);
    // 999,700 rounds to "1000k" — carry into the next unit instead.
    if (r >= 1000 && i < units.length - 1) continue;
    return String(r) + suffix;
  }
  return null;
}

/** 5567 → "+5,567"; -12 → "−12"; 0 → "0"; null → null. */
function signedFull(n) {
  if (!isNum(n)) return null;
  const body = Math.abs(Math.round(n)).toLocaleString('en-US');
  if (n > 0) return '+' + body;
  if (n < 0) return '−' + body;
  return '0';
}

/**
 * "2026-09-21" / "2026-09-21T…" → "Sep 21" (year appended when it is not
 * `currentYear`). Anything else → null; never a guessed date.
 */
function shortDate(iso, currentYear) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(String(iso == null ? '' : iso));
  if (!m) return null;
  const mon = MONS[Number(m[2]) - 1];
  if (!mon) return null;
  const out = mon + ' ' + String(Number(m[3]));
  return (currentYear != null && String(currentYear) === m[1]) ? out : out + ' ' + m[1];
}

// Streams lanes key YouTube Music track plays under 'youtube' (the
// discography alias youtubemusic → youtube); a streams line names the
// service it actually counts.
const STREAM_SERVICE_NAMES = Object.freeze({ youtube: 'YouTube Music', applemusic: 'Apple Music' });

function platformName(key) {
  const k = str(key);
  if (!k) return null;
  const base = k.replace(/_\d+$/, '');
  return PLATFORM_NAMES[base] || base;
}

function serviceName(key) {
  const k = str(key);
  return k && STREAM_SERVICE_NAMES[k] ? STREAM_SERVICE_NAMES[k] : platformName(k);
}

// ── streams (per service, its own window) ──────────────────────────────────
// optimize-16 w2b2 u211 (2026-09-25): the old title/tooltip/menu line printed
// the CATALOG weekly delta — every service summed, in the artist's window
// ("▲ 5.6k", "+5,567 streams this week"). K17 / §5.9: each service is printed
// on its own, in its own window, dated both ends. The entries come from
// figures.serviceWeeks (presentation/weekly-streams.js, unit 0.1).

const yearOf = (iso) => { const m = /^(\d{4})-/.exec(String(iso || '')); return m ? m[1] : null; };

// Rule W (DESIGN-1.6 §4.3), fix round 2026-09-25 optimize-16 w2b2 u211: a
// base-to-new span over 8 days prints "over N days" AND a per-week figure; over
// 10 days it is also marked "(gap)". The per-week figure is our arithmetic
// (change × 7 ÷ days), so it carries "≈" unless it divides exactly; under one
// a week it keeps one decimal rather than rounding a real move to 0.

/** "over 10 days" | "over 12 days (gap)" | null (a span of 8 days or less). */
function overWords(days) {
  if (!Number.isInteger(days) || days <= 8) return null;
  return 'over ' + days + ' days' + (days > 10 ? ' (gap)' : '');
}

/** perWeek(1809, 10) → "≈ +1,266/week"; perWeek(1, 10) → "≈ +0.7/week"; perWeek(0, 10) → "0/week"; perWeek(20, 14) → "+10/week". */
function perWeek(delta, days) {
  if (!isNum(delta) || !Number.isInteger(days) || days <= 0) return null;
  const v = (delta * 7) / days;
  if (v === 0) return '0/week';
  const a = Math.abs(v);
  const r = a < 1 ? Math.round(a * 10) / 10 : Math.round(a);
  if (r === 0) return null;
  const exact = r === a;
  const body = a < 1 ? String(r) : r.toLocaleString('en-US');
  return (exact ? '' : '≈ ') + (v > 0 ? '+' : '−') + body + '/week';
}

/** "7 days to Sep 20" | "Sep 12 → Sep 20, 8 days" | "Sep 14 → Sep 24, over 10 days" | "…, over 12 days (gap)". */
function windowWords(fromDate, toDate, days) {
  const y = yearOf(toDate);
  const a = shortDate(fromDate, y);
  const b = shortDate(toDate, y);
  if (!a || !b) return null;
  if (days === 7) return '7 days to ' + b;
  const over = overWords(days);
  if (over) return a + ' → ' + b + ', ' + over;
  const n = isNum(days) ? days : null;
  return a + ' → ' + b + (n !== null ? ', ' + n + ' day' + (n === 1 ? '' : 's') : '');
}

/**
 * The menu-bar title: the lead service (largest lifetime) and its change in
 * its own window, compact — "Spotify ▲ 5k". No service figure → '' (icon
 * only: absent is not zero); a measured 0 prints "Spotify 0".
 */
function headlineTitle(s) {
  if (!s || !isNum(s.abs)) return '';
  const name = serviceName(s.platform) || 'Streams';
  if (s.abs === 0) return name + ' 0';
  return name + ' ' + (s.abs > 0 ? '▲ ' : '▼ ') + compactNumber(s.abs);
}

/**
 * "Spotify streams · 7 days to Sep 20: +1,238 (vs +635, Sep 6 → Sep 13)" (totals
 * only between equal spans) | "Spotify streams · Sep 12 → Sep 20, 8 days:
 * +4,963 (≈ +4,343/week vs ≈ +3,164/week, Sep 6 → Sep 12, 6 days)" (unequal
 * 6–8-day spans: rates per week) | "YouTube Music streams · Sep 14 → Sep 24,
 * over 10 days: +1,809 (≈ +1,266/week)".
 */
function streamLine(s) {
  if (!s || !isNum(s.abs)) return null;
  const name = serviceName(s.platform) || s.platform;
  const win = windowWords(s.fromDate, s.toDate, s.days);
  if (!name || !win) return null;
  let line = name + ' streams · ' + win + ': ' + (s.abs === 0 ? 'no change' : signedFull(s.abs));
  // Rule W: a span over 8 days also shows per week; it never carries a "vs"
  // (figures.serviceWeeks compares only equal ~7-day spans).
  const pw = overWords(s.days) ? perWeek(s.abs, s.days) : null;
  if (pw) line += ' (' + pw + ')';
  // Rule 5: a partly read group says so ("3 of 4 tracks").
  const tr = s.tracks;
  if (tr && Number.isInteger(tr.total) && tr.total > 0) {
    const n = Number.isInteger(tr.measured) ? tr.measured : (Number.isInteger(tr.read) ? tr.read : tr.total);
    if (n < tr.total) line += ' \u00b7 ' + n + ' of ' + tr.total + ' tracks';
  }
  const p = s.prev;
  if (p && isNum(p.abs)) {
    const y = yearOf(p.toDate);
    const a = shortDate(p.fromDate, y);
    const b = shortDate(p.toDate, y);
    if (a && b && p.basis === 'perWeek') {
      // Unequal 6–8-day spans: both as a rate per week, the earlier span named.
      const cur = perWeek(s.abs, s.days);
      const was = perWeek(p.abs, p.days);
      if (cur && was) line += ' (' + cur + ' vs ' + was + ', ' + a + ' → ' + b + ', ' + p.days + ' days)';
    } else if (a && b) {
      line += ' (vs ' + (p.abs === 0 ? 'no change' : signedFull(p.abs)) + ', ' + a + ' → ' + b + ')';
    }
  }
  return line;
}

/**
 * combinedStreamLine(services) → the owner's 2026-10-12 headline for the menu:
 * the registry gainLine of `services.combined` ("+1,020 streams across 2 of 3
 * services, over 7–9 days"), prefixed "≈ " when any included service is a
 * display-rounded reading (YouTube Music, or an entry flagged approx/rounded).
 * null when there is no combined gain. Never "this week".
 */
function combinedStreamLine(services) {
  const c = services && services.combined;
  if (!c || !str(c.gainLine)) return null;
  const line = String(c.gainLine);
  // Idempotent: the registry's combinedLine already leads with "≈" when a
  // rounded service (YouTube Music) is included — never print it twice.
  if (/^\u2248/.test(line)) return line;
  const parts = Array.isArray(c.services) ? c.services.filter((x) => x && x.included !== false) : [];
  const approx = parts.some((x) => isRoundedService(x.platform) || x.approx || x.rounded);
  return (approx ? APPROX : '') + line;
}

/**
 * streamLines(services) → the menu's stream lines for one artist: the combined
 * line FIRST, then the per-service breakdown lines (streamLine each).
 */
function streamLines(services) {
  const out = [];
  const head = combinedStreamLine(services);
  if (head) out.push(head);
  for (const sv of (Array.isArray(services) ? services : [])) {
    const line = streamLine(sv);
    if (line) out.push(line);
  }
  // No weekly figure at all (e.g. the only service rounds its counts, D14):
  // the combined lifetime still shows, with the registry's ≈ lead when it
  // holds a rounded figure.
  const cmb = services && services.combined;
  if (!out.length && cmb && str(cmb.lifetimeLine)) out.push('In total: ' + cmb.lifetimeLine);
  // Spotify's own 7-day figure: a labelled cross-check, never part of the sum.
  const own = services && services.combined && services.combined.spotifyOwn7d;
  if (own && isNum(own.value)) {
    const d = shortDate(own.day, yearOf(own.day));
    out.push((own.label || 'Spotify\u2019s own 7-day figure') + ': ' + Math.round(own.value).toLocaleString('en-US')
      + (d ? ' (through ' + d + ')' : '') + ' \u2014 a cross-check, not in the total');
  }
  return out;
}

/**
 * Tooltip: "Elias Thorne · Spotify streams · Sep 12 → Sep 20, 8 days: +4,963".
 * With no service figure: "Elias Thorne · no streams figure yet". No artist →
 * the app's name.
 */
function headlineTooltip(h) {
  if (!h || !str(h.artistName)) return 'Fanmetrics';
  const lead = Array.isArray(h.services) && h.services.length ? h.services[0] : null;
  const line = combinedStreamLine(h.services) || streamLine(lead);
  return h.artistName + ' · ' + (line || 'no streams figure yet');
}

// ── audience (per account, persona named) ──────────────────────────────────
// optimize-16 w2b2 u211 (2026-09-25): one row PER ACCOUNT (figures.
// audienceRows), led by the persona that owns it (decision 22: "Elias Thorne
// III · Instagram"), with the platform's real measure. The w0-3 "Followers
// since Sep 14: Instagram +8,851 · TikTok −318" grouped line (and the legacy
// multi-line followerLine) is retired: it could not say whose account moved.
//   cumulative: "Elias Thorne III · Instagram followers: +8,851 (Sep 14 → Sep 21)"
//   rolling (K17, never "gained"):
//     "Elias Thorne III · Spotify monthly listeners: 2,558 on Sep 20, vs 2,196 on Sep 12"
//   over 8 days (Rule W): "Delia Marsh · Instagram followers: +1 (Sep 14 →
//     Sep 24, over 10 days, ≈ +0.7/week)"
// A change between rounded readings carries "≈" (w1f).

function _approx(n, approx) {
  const body = isNum(n) ? Math.round(n).toLocaleString('en-US') : null;
  return body !== null && approx ? '≈ ' + body : body;
}

function audienceLine(r) {
  if (!r || !isNum(r.delta)) return null;
  const who = str(r.who);
  const plat = platformName(r.platform);
  if (!plat) return null;
  const head = (who ? who + ' · ' : '') + plat + ' ' + r.noun + ': ';
  const y = yearOf(r.to && r.to.date);
  const a = shortDate(r.from && r.from.date, y);
  const b = shortDate(r.to && r.to.date, y);
  if (!a || !b) return null;
  const days = (() => {
    const x = Date.parse(`${r.from.date}T00:00:00Z`);
    const z = Date.parse(`${r.to.date}T00:00:00Z`);
    return Number.isFinite(x) && Number.isFinite(z) ? Math.round((z - x) / 86400000) : null;
  })();
  // Rule W: over 8 days → "over N days" plus the change per week (≈ when a
  // rounded reading or the division makes it inexact).
  const over = overWords(days);
  const pwRaw = over ? perWeek(r.delta, days) : null;
  const pw = pwRaw && r.approx && pwRaw.indexOf('≈') !== 0 && pwRaw !== '0/week' ? '≈ ' + pwRaw : pwRaw;
  if (r.rolling) {
    const now = _approx(r.to.value, r.approx);
    const then = _approx(r.from.value, r.approx);
    if (now === null || then === null) return null;
    return head + now + ' on ' + b + ', vs ' + then + ' on ' + a + (over ? ' (' + over + (pw ? ', ' + pw : '') + ')' : '');
  }
  const body = r.delta === 0 ? 'no change' : signedFull(r.delta);
  const change = r.approx && r.delta !== 0 && body !== null ? '≈ ' + body : body;
  const span = over ? ', ' + over + (pw ? ', ' + pw : '') : '';
  return head + change + ' (' + a + ' → ' + b + span + ')';
}

/** Menu lines for audience rows; at most `limit`, the rest counted. */
function audienceLines(rows, limit = 4) {
  const lines = [];
  for (const r of (Array.isArray(rows) ? rows : [])) {
    const l = audienceLine(r);
    if (l) lines.push(l);
  }
  const shown = lines.slice(0, limit);
  const more = lines.length - shown.length;
  return { lines: shown, more: more > 0 ? more : 0 };
}

// ── captures (G-MB, writer Macs only) ──────────────────────────────────────

/**
 * "This week's captures: 5 to do · Apple Music Trends, Apple Music song pages,
 * Pandora track pages, SubmitHub My Songs, Daily Playlists Dashboard" — one
 * name per capture (figures.captureSummary `names`), so the count and the
 * names agree. Service names only for an older summary without `names`.
 */
function capturesLine(sum) {
  if (!sum) return null;
  if (sum.count === 0) return 'This week’s captures: ' + (sum.emptyLine || 'Nothing to capture this week.');
  const names = Array.isArray(sum.names) ? sum.names : (Array.isArray(sum.services) ? sum.services : []);
  return 'This week’s captures: ' + sum.count + ' to do' + (names.length ? ' · ' + names.join(', ') : '');
}

// ── finding sentence (port of the renderer bell's) ─────────────────────────

const MICROS = 1000000n;

function unitsFromMicros(s) {
  if (typeof s !== 'string' || !/^\d+$/.test(s)) return null;
  let n;
  try { n = BigInt(s) / MICROS; } catch (_) { return null; }
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(n);
}

// 2026-09-25 optimize-16 w0-5 fix round: only keys named `…Micros` carry
// micros. Count keys (observedGapDays, medianCadenceDays, sustainedWeeksCount,
// runLengthCount) carry WHOLE units — the clone stores observedGapDays "97" —
// and dividing them by a million turned every count into 0 and dropped the
// clause (the adapter's evCount fix, mirrored in this fallback).
function evidenceUnits(f, key) {
  const list = (f && Array.isArray(f.evidence)) ? f.evidence : [];
  for (const e of list) {
    if (!e || e.k !== key) continue;
    if (/Micros$/.test(key)) return unitsFromMicros(e.vMicros);
    if (typeof e.vMicros !== 'string' || !/^\d+$/.test(e.vMicros)) return null;
    const n = Number(e.vMicros);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function entityLabel(entity) {
  const e = str(entity);
  if (!e) return null;
  if (e.indexOf('account:') === 0) {
    const p = platformName(e.slice('account:'.length));
    return p ? p + ' account' : e;
  }
  return e;
}

function metricLabel(metric) {
  const m = str(metric);
  if (!m) return null;
  if (m === 'monthly_listeners') return 'monthly listeners';
  if (m.indexOf('streams:') === 0) return 'streams';
  return m;
}

const _n = (n) => (isNum(n) ? n.toLocaleString('en-US') : null);

function findingSentence(f, currentYear) {
  if (!f) return '';
  // 2026-09-25 optimize-16 w0-5: the read model's presentation sentence is
  // the ONE sentence the in-app bell prints too
  // (electron/v2/read-models/presentation/findings.js). The composition below
  // is only a fallback for a VM without the block; unit 2.11 deletes it.
  if (f.presentation && typeof f.presentation.sentence === 'string' && f.presentation.sentence) {
    return f.presentation.sentence;
  }
  const who = entityLabel(f.entity) || 'an unnamed entity';
  const what = metricLabel(f.metric) || 'a metric';
  const where = platformName(f.platform);
  const on = where ? ' on ' + where : '';
  const w = f.window;
  let win = null;
  if (w && str(w.start) && str(w.end)) {
    const a = shortDate(w.start, currentYear) || w.start;
    const b = shortDate(w.end, currentYear) || w.end;
    win = w.start === w.end ? 'on ' + a : a + ' → ' + b;
  }
  const over = win ? ' (' + win + ')' : '';

  switch (f.detectorId) {
    case 'milestone-ladder': {
      const rung = _n(unitsFromMicros(f.qualifier)) || _n(evidenceUnits(f, 'thresholdMicros'));
      const now = _n(evidenceUnits(f, 'currentValueMicros'));
      return '“' + who + '” crossed ' + (rung || 'a ladder rung') + ' ' + what + on
        + (now ? ', reading ' + now : '') + over;
    }
    case 'cusum-quiet-gainer': {
      const weeks = evidenceUnits(f, 'sustainedWeeksCount');
      const wk = _n(evidenceUnits(f, 'weeklyDeltaMicros'));
      const base = _n(evidenceUnits(f, 'baselineMedianMicros'));
      return '“' + who + '” ran above its own ' + what + ' baseline'
        + (weeks ? ' for ' + weeks + ' consecutive week' + (weeks === 1 ? '' : 's') : '')
        + ((wk && base) ? ' — ' + wk + '/week against a ' + base + ' baseline' : '')
        + on + over;
    }
    case 'relative-staleness': {
      const gap = evidenceUnits(f, 'observedGapDays');
      const cadence = evidenceUnits(f, 'medianCadenceDays');
      return who + on + ' has no new ' + what + ' capture'
        + (gap ? ' for ' + gap + ' day' + (gap === 1 ? '' : 's') : '')
        + (cadence ? ', against a ' + cadence + '-day median cadence' : '')
        + over;
    }
    case 'mad-rate-outlier': {
      const dir = f.direction === 'down' ? 'below' : 'above';
      const runLength = evidenceUnits(f, 'runLengthCount');
      return '“' + who + '” moved ' + dir + ' its ' + what + ' baseline rate' + on
        + (runLength && runLength > 1 ? ' on ' + runLength + ' consecutive captures' : '')
        + over;
    }
    default:
      return (f.detectorId || 'a detector') + ' reported ' + what + ' for “' + who + '”' + on + over;
  }
}

/**
 * Same filter the renderer bell applies (findings-adapter.js `_hollowRise`): a
 * stored sustained rise whose measured week is not above its baseline is not a
 * rise, and the bell does not show it — so neither does a notification.
 */
function isHollowRise(f) {
  if (!f || f.detectorId !== 'cusum-quiet-gainer') return false;
  const now = evidenceUnits(f, 'weeklyDeltaMicros');
  const base = evidenceUnits(f, 'baselineMedianMicros');
  return now !== null && base !== null && !(now > base);
}

/** The rows the bell shows: presented notify tier, not suppressed, not hollow. */
// 2026-09-25 optimize-16: the same 30-day aging rule as the renderer's
// findings-adapter NOTIFY_MAX_AGE_DAYS. The clock is the roster's own newest
// measured window end (a date from the data, never the wall clock); a row with
// no window is never aged. Without this a year-old crossing could still post
// a Mac notification.
const NOTIFY_MAX_AGE_DAYS = 30;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function windowEndDay(f) {
  const end = f && f.window && f.window.end ? String(f.window.end).slice(0, 10) : null;
  return end && ISO_DAY.test(end) ? end : null;
}

function bellRows(vm) {
  if (!vm || vm.read !== true || !Array.isArray(vm.findings)) return [];
  // 2026-09-25 optimize-16 w0-5 (gap2-01, gap2-v2): the notify lane now
  // applies the 30-day rule, suppression, dedupe by subject, YouTube Music
  // precision and materiality BEFORE it seats anything, and the read model
  // publishes the result as `presentation.bell`. That flag is the bell's own
  // filter too, so a notification and the bell can no longer disagree (the
  // two aging clocks below disagreed). The copy below is a fallback for a VM
  // without the block only.
  if (vm.findings.some((f) => f && f.presentation && typeof f.presentation === 'object')) {
    return vm.findings.filter((f) => f && str(f.identityFp) && f.presentation && f.presentation.bell === true);
  }
  let clock = null;
  for (const f of vm.findings) {
    const end = windowEndDay(f);
    if (end && (clock === null || end > clock)) clock = end;
  }
  const clockMs = clock ? Date.parse(`${clock}T00:00:00Z`) : null;
  return vm.findings.filter((f) => {
    if (!(f
      && str(f.identityFp)
      && f.presentedTier === 'notify'
      && f.status !== 'suppressed'
      && !isHollowRise(f))) return false;
    const end = windowEndDay(f);
    if (clockMs === null || end === null) return true;
    return (clockMs - Date.parse(`${end}T00:00:00Z`)) / 86400000 <= NOTIFY_MAX_AGE_DAYS;
  });
}

/** Notification body: top sentence + " — and N more" when more than one. */
function notificationBody(sentences) {
  const list = (Array.isArray(sentences) ? sentences : []).filter(str);
  if (!list.length) return null;
  const more = list.length - 1;
  return list[0] + (more > 0 ? ` — and ${more} more` : '');
}

module.exports = {
  compactNumber,
  headlineTitle,
  headlineTooltip,
  signedFull,
  shortDate,
  platformName,
  serviceName,
  windowWords,
  overWords,
  perWeek,
  streamLine,
  streamLines,
  combinedStreamLine,
  audienceLine,
  audienceLines,
  capturesLine,
  findingSentence,
  isHollowRise,
  bellRows,
  notificationBody,
};
