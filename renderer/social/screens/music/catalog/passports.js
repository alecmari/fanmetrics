// screens/music/catalog/passports.js — the §4.1 passports for the Catalog
// report's numbers (optimize-16 w2a1, unit u24-catalog, 2026-09-25).
//
// Every number the report prints goes through a passport so its accessible
// name (and the About card) says what it is, whose, the period, as of when,
// how exact and compared with what. The values come from report-model.js;
// nothing here computes a figure.
//
// numbers-17 U3 (owner ruling 2026-10-12): the HEADLINE passports are
// gainPassport (the combined streams gained: each service over its own window,
// summed) and lifetimePassport (the combined all-services total). weekPassport
// and catalogWeekPassport below are Spotify's own 7-day figure, kept ONLY for
// the labelled cross-check.
//
// Spotify's "last 7 days" figure is a WINDOW (§4.1 period.kind 'window',
// "through" the capture day). The vocabulary has no windowed streams kind, so
// the passport is built as streams and its period and basis are set from the
// stored window (Spotify stores the 7-day window by name). Spotify for
// Artists counts are exact counters; the precision is recorded as such, the
// same way weekly-brief-read-model.js `_ownWeek` does for this figure.
import { buildPassport, periodFor } from '../../../adapters/_shared/passport.js';
import { factsText } from './report-model.js';

function _exact(partial) {
  return {
    mark: partial ? 'partial' : null, inferred: false, step: 0,
    sample: partial ? { n: partial.n, of: partial.of, ceiling: null } : null,
    precisionRecorded: true, display: null,
  };
}

function _withWindow(p, day, partial) {
  p.period = periodFor('listeners_7d', { windowLabel: 'last_7_days', to: day });
  p.asOf = { ...p.asOf, basis: 'through' };
  p.exact = { ..._exact(partial), display: p.exact ? p.exact.display : null };
  return p;
}

/** Spotify's own 7-day figure for one catalog row (a song or an album). */
export function weekPassport(row, { artist = null } = {}) {
  if (!row || !row.week) return null;
  const p = buildPassport({
    kind: 'streams', platform: 'spotify', value: row.week.n, dataDate: row.week.day,
    artist, scope: 'artist', handle: row.title || null,
  });
  _withWindow(p, row.week.day, row.week.partial);
  if (row.prior) {
    p.compare = {
      from: { n: row.prior.n, date: row.prior.day }, to: { n: row.week.n, date: row.week.day },
      sameSource: true, reason: null, delta: row.week.n - row.prior.n,
      pct: row.prior.n >= 100 ? ((row.week.n - row.prior.n) / row.prior.n) * 100 : null,
      days: row.prior.days, seriesKind: 'rolling', smallBase: row.prior.n < 100,
    };
  }
  return p;
}

/** Spotify's all-time counter for one catalog row. */
export function allTimePassport(row, { artist = null } = {}) {
  if (!row || !row.allTime) return null;
  const p = buildPassport({
    kind: 'streams', platform: 'spotify', value: row.allTime.n, dataDate: row.allTime.day,
    artist, scope: 'artist', handle: row.title || null,
  });
  p.exact = { ..._exact(null), display: p.exact ? p.exact.display : null };
  return p;
}

/** The whole catalog's Spotify 7-day figure (songs reporting that day). */
export function catalogWeekPassport(catalog, { artist = null } = {}) {
  if (!catalog || !catalog.week || catalog.week.n == null) return null;
  const partial = catalog.week.partial ? { n: catalog.week.songs, of: catalog.week.of } : null;
  const p = buildPassport({
    kind: 'streams', platform: 'spotify', value: catalog.week.n, dataDate: catalog.week.day,
    artist, scope: 'artist', handle: 'whole catalog',
  });
  _withWindow(p, catalog.week.day, partial);
  if (catalog.prior) {
    p.compare = {
      from: { n: catalog.prior.n, date: catalog.prior.day }, to: { n: catalog.week.n, date: catalog.week.day },
      sameSource: true, reason: null, delta: catalog.week.n - catalog.prior.n,
      pct: catalog.prior.n >= 100 ? ((catalog.week.n - catalog.prior.n) / catalog.prior.n) * 100 : null,
      days: catalog.prior.days, seriesKind: 'rolling',
    };
  }
  return p;
}

// ── the headline passports (numbers-17 U3) ──────────────────────────────────

/**
 * The combined streams gained for a release / album / the catalog. `facts` is
 * report-model streamsFacts (or factsFor one service, or catalogStreams). The
 * period is the span the gain covers ("Over 7–9 days"), never "last 7 days"
 * unless every service's span is the 7-day window.
 */
export function gainPassport(facts, { artist = null, handle = null } = {}) {
  if (!facts || facts.gain == null) return null;
  const t = factsText(facts);
  const scope = facts.scope && facts.scope !== 'all' ? facts.scope : null;
  const p = buildPassport({
    kind: 'streams', platform: scope, value: facts.gain, dataDate: facts.toDate || (facts.lifeThrough && facts.lifeThrough.to) || null,
    artist, scope: 'artist', handle,
  });
  // The span travels in the noun, not in a 'window' period: the shared sentence
  // says "last N days" for a window and would hide a 7–9 day range behind its
  // longest span. A combined figure is OUR sum of each service's own gain, so
  // it says so; one service's gain is that service's reading difference.
  const spanWords = t.span && t.span !== 'this week' ? t.span : (t.span ? 'this week' : '');
  const combined = !scope;
  const noun = ['streams gained', spanWords, combined ? '(our sum of each service)' : ''].filter(Boolean).join(' ');
  p.metric = { ...p.metric, noun, label: 'Streams gained' };
  p.period = {
    kind: 'point', label: t.span ? t.span.charAt(0).toUpperCase() + t.span.slice(1) : null,
    from: facts.fromDate || null, to: facts.toDate || null, days: null, recorded: true, stored: null,
  };
  p.asOf = { ...p.asOf, basis: 'through' };
  p.exact = { ..._exact(facts.gainTracks ? { n: facts.gainTracks.min, of: facts.gainTracks.of } : null), display: p.exact ? p.exact.display : null };
  p.compare = null;
  return p;
}

/** The combined all-services total (or one service's) for a release / album / the catalog. */
export function lifetimePassport(facts, { artist = null, handle = null } = {}) {
  if (!facts || facts.lifetime == null) return null;
  const scope = facts.scope && facts.scope !== 'all' ? facts.scope : null;
  const p = buildPassport({
    kind: 'streams', platform: scope, value: facts.lifetime, dataDate: facts.lifeThrough ? facts.lifeThrough.to : null,
    artist, scope: 'artist', handle,
  });
  p.metric = { ...p.metric, noun: 'streams in total', label: 'Streams in total' };
  p.exact = { ..._exact(facts.lifeTracks), display: p.exact ? p.exact.display : null };
  return p;
}
