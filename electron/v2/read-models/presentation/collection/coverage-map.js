'use strict';

// presentation/collection/coverage-map.js — the weekly coverage map
// (DESIGN-1.6 §1.7 "Coverage map form", "Map encoding", §5.8 Coverage map;
// unit 0.13, optimize-16 w1a, 2026-09-25).
//
// A grid of rows (each collector × the data kind a screen reads) by weeks
// (Monday–Sunday, Central days). Each cell answers "was this collected that
// week, and if not, what happened", in 11 states and 3 families:
//
//   Collected   measured      a full read, or a read at the account's own ceiling
//               no_new_posts  (an OVERLAY on measured / partial: the collector
//                             ran and the account published nothing that week;
//                             never a paler fill; only for post feeds)
//               imported      a CSV / workbook import, or a reading with no run
//                             record, covered the week
//   Incomplete  partial       the week's best read is BELOW the account's own
//                             established ceiling for that collection method
//                             (collector-status establishedCeiling: the HIGHEST
//                             short read it reaches, over the last 56 days of
//                             that method) — the ceiling stated on the row, so a
//                             cell never contradicts its row's note: Delia
//                             Marsh's Facebook "reads up to 18 of 20", so an 18
//                             is measured and a week whose best was 17 is
//                             partial; TikTok's browser reader "reads 19 of 20
//                             (normal for the browser reader, before Sep 1)",
//                             so 19 is measured
//               zero_read     reached the profile, read no posts ("0")
//               skipped       a capture ran but skipped this row's step
//               carried       a capture ran, did not skip the step, and no new
//                             figures arrived (the screen still shows older ones)
//   Missing     failed        every run that week failed
//               gap           nothing ran and nothing was captured
//               cancelled     every run that week was interrupted
//               never         before this collector's first record
//
// Overlays (never fills): no_new_posts; `seam` (the collection method changed:
// TikTok browser → official API on Sep 1); `switch` (the recorded follower
// source changed and never went back: Facebook og_likes → exact on Sep 21);
// `canary` (a drift canary fired, from health_events ONLY, e.g. TikTok Aug 6,
// marked "output looked broken: 0 posts against 269 reported";
// collector-status canaryFact, DATA-BLUEPRINT §6.8).
//
// Each row carries a Now column (Current / Incomplete / Missing / Stopped plus
// a date: collector-status's own grade, whose overdue rule the queue shares),
// the ceiling stated on the row ("reads up to 18 of 20"; "reads 19 of 20
// (normal for the browser reader, before Sep 1)"), and each cell the week's
// runs (with their duration and browser step strip, §6.7) and captures for
// the popover. A misfiled pitching service (Delia's Groover) has no row; the
// artist's `flags` carry it. With no clock (an empty or schema-less database)
// or no artist, `weeks` is [] — never a row of undated columns. Nothing is
// summed across platforms. Read-only; no IPC (unit 1.9 wires
// `collection:coverage`).

const cs = require('./collector-status.js');

const { ctDay, addDays, dayDiff, weekStart, fmtDay, _json, _dbOrDefault } = cs;

const DEFAULT_WEEKS = 12;
/** DESIGN §5.8: weeks = floor((w − 250 − 130) / 44), capped at 26. */
const MAX_WEEKS = 26;
const CEILING_DAYS = 56;

const STATE_FAMILY = Object.freeze({
  measured: 'collected',
  no_new_posts: 'collected',
  imported: 'collected',
  partial: 'incomplete',
  zero_read: 'incomplete',
  skipped: 'incomplete',
  carried: 'incomplete',
  failed: 'missing',
  gap: 'missing',
  cancelled: 'missing',
  never: 'missing',
});
const STATES = Object.freeze(Object.keys(STATE_FAMILY));
const FAMILY_ORDER = Object.freeze(['collected', 'incomplete', 'missing']);
const OVERLAYS = Object.freeze(['no_new_posts', 'seam', 'switch', 'canary']);

const STATE_WORDS = Object.freeze({
  measured: 'Collected',
  no_new_posts: 'Collected · no new posts',
  imported: 'Imported',
  partial: 'Part of the sample',
  zero_read: 'Opened the page, found no posts',
  skipped: 'Step skipped',
  carried: 'Older figures carried',
  failed: 'All runs failed',
  gap: 'No capture',
  cancelled: 'Interrupted',
  never: 'Not collected yet',
});

/** Weeks for the map: N Mondays ending with the week that holds `now`. */
function mapWeeks(now, n = DEFAULT_WEEKS) {
  const count = Math.max(1, Math.min(MAX_WEEKS, Math.floor(n) || DEFAULT_WEEKS));
  const last = weekStart(now);
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) out.push(addDays(last, -7 * i));
  return out;
}

/** Weeks that fit a map this many px wide (DESIGN §5.8), capped at 26. */
function weeksForWidth(px) {
  const w = Math.floor((Number(px) - 250 - 130) / 44);
  return Math.max(1, Math.min(MAX_WEEKS, Number.isFinite(w) ? w : DEFAULT_WEEKS));
}

// ── overlays ────────────────────────────────────────────────────────────────

const methodSeams = cs.methodSeams;

/**
 * Placeholder follower-source values that are NOT a source: migration 038
 * backfills 'unknown' (COALESCE) wherever a row had no tag, and the scrapers
 * write 'unknown' when they have no count. A change from or to one of these
 * is never a switch.
 */
const PLACEHOLDER_SOURCES = Object.freeze(new Set(['unknown']));

function _realSource(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t || PLACEHOLDER_SOURCES.has(t.toLowerCase())) return null;
  return t;
}

/**
 * Follower-source switches: the recorded source changed to one this account
 * had NEVER used before, and the old one never came back (Facebook og_likes →
 * exact on Sep 21). A reading with no source tag, or the 'unknown'
 * placeholder, is skipped (a missing tag is not evidence of a switch; so the
 * first real tag after years of 'unknown' is not a switch either), and a
 * source that comes and goes (Facebook's occasional "rounded" day) is not a
 * switch. (2026-09-25 optimize-16 w1a fix round: 'unknown' was read as a
 * source and invented unknown → exact switches on Instagram, TikTok,
 * SoundCloud and YouTube Music.)
 */
function sourceSwitches(snapshots) {
  const rows = (Array.isArray(snapshots) ? snapshots : []).filter((s) => s && _realSource(s.followers_source))
    .slice().sort((a, b) => String(a.snapshot_date).localeCompare(String(b.snapshot_date)));
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rows.length; i += 1) {
    const src = _realSource(rows[i].followers_source);
    if (i > 0) {
      const before = _realSource(rows[i - 1].followers_source);
      if (before !== src && !seen.has(src)) {
        const returns = rows.slice(i + 1).some((r) => _realSource(r.followers_source) === before);
        if (!returns) out.push({ day: rows[i].snapshot_date, from: before, to: src });
      }
    }
    seen.add(src);
  }
  return out;
}

// ── rows ────────────────────────────────────────────────────────────────────

const TEAM_ROWS = Object.freeze({
  spotify: [
    { kind: 'account', sub: 'Account figures', roles: null, kinds: null },
    { kind: 'who', sub: 'Who · age & gender', roles: null, kinds: ['age', 'gender'] },
  ],
  apple: [
    { kind: 'account', sub: 'Account figures', roles: null, kinds: null },
    { kind: 'who', sub: 'Who · age & gender', roles: ['gender', 'age'], kinds: ['age', 'gender'] },
    { kind: 'song-geo', sub: 'Song geography', roles: ['song-geo'], kinds: ['song-geo'] },
  ],
  amazon: [{ kind: 'account', sub: 'Account figures', roles: null, kinds: null }],
  pandora: [
    { kind: 'account', sub: 'Account & songs', roles: null, kinds: null },
    { kind: 'track-sources', sub: 'Per-song sources', roles: ['track-sources'], kinds: ['track-sources'] },
  ],
  dailyplaylists: [{ kind: 'pitching', sub: 'Pitch statuses', roles: null, kinds: null }],
  submithub: [{ kind: 'pitching', sub: 'Responses', roles: null, kinds: null }],
  groover: [{ kind: 'pitching', sub: 'Responses', roles: null, kinds: null }],
});

function _kindDates(facts, service, kinds) {
  const spec = cs.CONSTANTS.SERVICE_KINDS[service];
  if (!spec || !kinds) return [];
  return Array.from(new Set(facts.kindRows
    .filter((r) => spec.platforms.includes(String(r.platform_key)) && kinds.includes(r.kind))
    .map((r) => ctDay(r.date)).filter(Boolean))).sort();
}

function _teamRow(facts, conn, def, weeks, now) {
  const captures = facts.imports.filter((r) => r.service === conn.platformKey && r.source_origin === 'passive')
    .map((r) => ({ day: ctDay(r.created_at), steps: _json(r.steps, []) }))
    .filter((c) => c.day);
  const imports = facts.imports.filter((r) => r.service === conn.platformKey && r.source_origin !== 'passive')
    .map((r) => ctDay(r.created_at)).filter(Boolean);
  const firstDay = [captures.length ? captures[0].day : null, imports.length ? imports[0] : null].filter(Boolean).sort()[0] || null;
  // kind arrival: each data date belongs to the first capture on or after it
  const arrived = new Set();
  if (def.kinds) {
    const capDays = Array.from(new Set(captures.map((c) => c.day))).sort();
    for (const d of _kindDates(facts, conn.platformKey, def.kinds)) {
      const at = capDays.find((c) => c >= d);
      if (at) arrived.add(at);
    }
  }
  const kindDates = def.kinds ? _kindDates(facts, conn.platformKey, def.kinds) : [];
  const firstKind = kindDates.length ? kindDates[0] : null;
  const cells = weeks.map((w) => {
    const end = addDays(w, 6);
    const inWeek = captures.filter((c) => c.day >= w && c.day <= end);
    // A kind row starts with the kind's first arrival: before it, the kind
    // was never collected (not "skipped" or "carried").
    if (def.kinds && (!firstKind || end < firstKind)) {
      return { week: w, state: 'never', overlays: [], detail: { captures: inWeek.map((c) => ({ day: c.day, skipped: c.steps.slice() })), runs: [], imports: [] } };
    }
    const impWeek = imports.filter((d) => d >= w && d <= end);
    const detail = { captures: inWeek.map((c) => ({ day: c.day, skipped: c.steps.slice() })), runs: [], imports: impWeek };
    if (inWeek.length) {
      if (def.roles) {
        const clean = inWeek.filter((c) => !def.roles.some((r) => c.steps.includes(r)));
        if (!clean.length) {
          const skippedRoles = Array.from(new Set(inWeek.flatMap((c) => c.steps.filter((s) => def.roles.includes(s)))));
          return { week: w, state: 'skipped', skipped: skippedRoles, overlays: [], detail };
        }
        if (def.kinds && !clean.some((c) => arrived.has(c.day))) return { week: w, state: 'carried', overlays: [], detail };
        return { week: w, state: 'measured', overlays: [], detail };
      }
      if (def.kinds && !inWeek.some((c) => arrived.has(c.day))) return { week: w, state: 'carried', overlays: [], detail };
      return { week: w, state: 'measured', overlays: [], detail };
    }
    if (impWeek.length) return { week: w, state: 'imported', overlays: [], detail };
    if (!firstDay || end < firstDay) return { week: w, state: 'never', overlays: [], detail };
    return { week: w, state: 'gap', overlays: [], detail };
  });

  // Now column for the row
  let nowCol;
  if (def.kinds) {
    const dates = _kindDates(facts, conn.platformKey, def.kinds);
    const last = dates.length ? dates[dates.length - 1] : null;
    const required = conn.required && conn.required.kinds.some((k) => def.kinds.includes(k));
    const limit = required ? conn.required.afterDays : conn.expectedDays;
    const age = last ? dayDiff(last, now) : null;
    if (!last) nowCol = { grade: 'missing', day: null, line: 'Missing · never collected' };
    else if (age > limit) nowCol = { grade: 'incomplete', day: last, line: `Incomplete · since ${fmtDay(last, now)}` };
    else nowCol = { grade: 'current', day: last, line: `Current · ${fmtDay(last, now)}` };
  } else {
    // The account row is the capture itself: the connection's grade, less the
    // kinds (they have their own rows). Missing / Stopped stand; otherwise the
    // one overdue rule decides Incomplete vs Current, exactly as the grade and
    // the queue do.
    const g = conn.grade === 'missing' || conn.grade === 'stopped'
      ? conn.grade
      : (cs.isOverdue(conn) ? 'incomplete' : 'current');
    const day = conn.lastCollected ? conn.lastCollected.day : null;
    const word = g.charAt(0).toUpperCase() + g.slice(1);
    nowCol = { grade: g, day, line: day ? `${word} · ${fmtDay(day, now)}` : word };
  }

  return {
    key: `${conn.key}:${def.kind}`,
    connectionKey: conn.key,
    lane: 'team',
    service: conn.platformKey,
    label: conn.service,
    sub: def.sub,
    note: null,
    now: nowCol,
    cells,
  };
}

function _autoRow(facts, conn, weeks, now, wmap, mmap = new Map()) {
  const pk = conn.platformKey;
  const runs = facts.runs.filter((r) => r.platform_key === pk)
    .map((r) => cs.gradeRun(r, wmap.get(r.id) || [], mmap.get(r.id) || null));
  // Spotify's daily_snapshots rows come from the For-Artists capture, never the top-tracks run.
  const snaps = conn.base === 'spotify' ? [] : facts.snapshots.filter((s) => s.platform_key === pk);
  const methodRows = facts.methods.filter((m) => m.platform_key === pk);
  const seams = methodSeams(methodRows);
  const switches = conn.base === 'spotify' ? [] : sourceSwitches(snaps);
  const canaries = facts.healthEvents.filter((h) => h.source === 'drift-canary' && h.platform_key === pk);
  const postDays = new Set(facts.posts.filter((p) => p.platform_key === pk).map((p) => ctDay(p.published_at)).filter(Boolean));
  const firstRun = runs.length ? runs[0].day : null;
  const firstSnap = snaps.length ? ctDay(snaps[0].scraped_at) : null;
  const firstDay = [firstRun, firstSnap].filter(Boolean).sort()[0] || null;
  // Every week of a collection-method era is judged against THAT era's
  // ceiling — the one stated on the row ("reads up to 18 of 20"; "reads 19 of
  // 20 (normal for the browser reader, before Sep 1)") — so a cell never says
  // "measured" for a read below the ceiling its own row prints.
  // (2026-09-25 optimize-16 w1ai-a: each week used its own 56-day window,
  // which held the week's own read, so a week's best could never fall below
  // it: Delia's 17-of-20 August weeks read "measured" under "reads up to 18
  // of 20".) With no ceiling established for the era, any short read is
  // partial (isBelowCeiling).
  const ceilingEras = Array.isArray(conn.ceilingEras) && conn.ceilingEras.length ? conn.ceilingEras : [{ from: null, to: null, ceiling: conn.ceiling || null }];
  const eraCeiling = (read) => {
    const era = ceilingEras.find((e) => (!e.from || read.day >= e.from) && (!e.to || read.day <= e.to)) || ceilingEras[ceilingEras.length - 1];
    return era ? era.ceiling : null;
  };

  const cells = weeks.map((w) => {
    const end = addDays(w, 6);
    const inWeek = runs.filter((g) => g.day && g.day >= w && g.day <= end);
    const detail = {
      // §6.7 run detail: outcome, sample, plain cause, the duration (with
      // "close to the 5-minute limit") and, for a browser read, its steps.
      runs: inWeek.map((g) => ({
        id: g.id,
        day: g.day,
        runType: g.runType,
        outcome: g.outcome,
        sample: g.sample,
        cause: g.cause ? { code: g.cause.code, plain: g.cause.plain } : null,
        duration: g.duration,
        stepStrip: g.stepStrip,
        commentsFailed: g.commentsFailed,
      })),
      captures: [],
      imports: [],
    };
    const overlays = [];
    const marks = [];
    for (const s of seams) if (s.day >= w && s.day <= end) { overlays.push('seam'); marks.push({ type: 'seam', day: s.day, from: s.from, to: s.to }); }
    for (const s of switches) if (s.day >= w && s.day <= end) { overlays.push('switch'); marks.push({ type: 'switch', day: s.day, from: s.from, to: s.to }); }
    for (const h of canaries) {
      const d = ctDay(h.occurred_at);
      if (d >= w && d <= end) {
        overlays.push('canary');
        const f = cs.canaryFact(h, wmap);
        marks.push({ type: 'canary', day: d, kind: f.kind, line: f.line, reported: f.reported, message: h.message || null });
      }
    }
    const ok = inWeek.filter((g) => g.outcome === 'full' || g.outcome === 'partial' || g.outcome === 'no_posts_read');
    let state;
    let count = null;
    if (ok.length) {
      if (ok.some((g) => g.outcome === 'full')) state = 'measured';
      else if (ok.some((g) => g.outcome === 'partial')) {
        const best = ok.filter((g) => g.outcome === 'partial').sort((a, b) => b.sample.n - a.sample.n)[0];
        const c = eraCeiling(best);
        const ceiling = c && c.of === best.sample.of ? c.n : null;
        count = { n: best.sample.n, of: best.sample.of, ceiling };
        // Partial only BELOW the account's own established ceiling; with no
        // established ceiling for this size, a short read is partial.
        state = cs.isBelowCeiling(best, c) ? 'partial' : 'measured';
      } else {
        const z = ok[0];
        state = 'zero_read';
        count = { n: 0, of: null, reported: z.sample ? z.sample.reported : null };
      }
      if (conn.postFeed && (state === 'measured' || state === 'partial')) {
        let any = false;
        for (let d = w; d <= end; d = addDays(d, 1)) if (postDays.has(d)) { any = true; break; }
        if (!any) overlays.push('no_new_posts');
      }
    } else if (inWeek.some((g) => g.outcome === 'failed')) {
      state = 'failed';
      const last = inWeek.filter((g) => g.outcome === 'failed').slice(-1)[0];
      count = null;
      detail.cause = last.cause ? last.cause.plain : cs.CONSTANTS.NO_CAUSE;
    } else if (inWeek.length && inWeek.every((g) => g.outcome === 'cancelled')) {
      state = 'cancelled';
    } else if (snaps.some((s) => { const d = ctDay(s.scraped_at); return d >= w && d <= end; })) {
      // a reading exists with no run record (imports, or before the run ledger)
      state = 'imported';
    } else if (!firstDay || end < firstDay) {
      state = 'never';
    } else {
      state = 'gap';
    }
    return { week: w, state, count, overlays: Array.from(new Set(overlays)), marks, detail };
  });

  // The ceiling stated on the row: the current method's, and an earlier
  // method's when its weeks are in view ("reads 19 of 20 (normal for the
  // browser reader, before Sep 1)").
  const noteParts = [];
  const eras = Array.isArray(conn.ceilingEras) ? conn.ceilingEras : [];
  for (const e of eras) {
    if (!e.line) continue;
    if (e.to && e.to < weeks[0]) continue;
    noteParts.push(e.line);
  }
  if (!eras.length && conn.ceiling && conn.ceiling.line) noteParts.push(conn.ceiling.line);
  const g = conn.grade;
  const day = g === 'stopped' && conn.latestRun ? conn.latestRun.day : (conn.lastCollected ? conn.lastCollected.day : null);
  const word = g.charAt(0).toUpperCase() + g.slice(1);
  // A stored handle that is really a URL (YouTube Music's channel link) is not shown as a name.
  const handle = conn.handle && !/[/:]/.test(conn.handle) ? conn.handle : null;
  const subParts = [];
  if (handle) subParts.push(handle);
  if (conn.persona && !conn.persona.primary) subParts.push(conn.persona.name);
  if (!subParts.length && conn.method === 'public') subParts.push('public page');
  return {
    key: `${conn.key}:account`,
    connectionKey: conn.key,
    lane: 'auto',
    service: pk,
    label: conn.label,
    sub: subParts.join(' · ') || null,
    method: conn.method,
    note: noteParts.join(' · ') || null,
    now: { grade: g, day, line: day ? `${word} · ${fmtDay(day, now)}` : word },
    cells,
  };
}

/**
 * buildArtistCoverage(facts, connections, { weeks, now }) → { lanes[], legend }
 */
function buildArtistCoverage(facts, connections, { weeks, now }) {
  const wmap = new Map();
  for (const w of facts.warnings) {
    if (!wmap.has(w.run_id)) wmap.set(w.run_id, []);
    wmap.get(w.run_id).push(w);
  }
  const mmap = cs.runMetaByRun(facts.methods);
  const team = [];
  const auto = [];
  for (const c of connections) {
    if (c.lane === 'team') for (const def of TEAM_ROWS[c.platformKey] || []) team.push(_teamRow(facts, c, def, weeks, now));
    if (c.lane === 'auto') auto.push(_autoRow(facts, c, weeks, now, wmap, mmap));
  }
  const lanes = [
    { lane: 'team', title: 'By the team · For Artists and pitching', rows: team },
    { lane: 'auto', title: 'Automatic on this Mac', rows: auto },
  ].filter((l) => l.rows.length);
  // legend: the states and overlays actually in view, grouped by family
  const seen = new Set();
  const seenOverlays = new Set();
  for (const l of lanes) for (const r of l.rows) for (const cell of r.cells) {
    seen.add(cell.state);
    for (const o of cell.overlays) seenOverlays.add(o);
  }
  if (seenOverlays.has('no_new_posts')) seen.add('no_new_posts');
  const legend = FAMILY_ORDER.map((family) => ({
    family,
    states: STATES.filter((s) => STATE_FAMILY[s] === family && seen.has(s)).map((s) => ({ state: s, words: STATE_WORDS[s] })),
  })).filter((f) => f.states.length);
  const more = STATES.filter((s) => !seen.has(s));
  return { lanes, legend, moreStates: more, overlaysInView: OVERLAYS.filter((o) => seenOverlays.has(o) && o !== 'no_new_posts') };
}

/**
 * loadCoverageMap({ db, now, accountId, weeks, width })
 */
function loadCoverageMap(opts = {}) {
  const db = _dbOrDefault(opts.db);
  if (!db) return { now: null, nowBasis: null, weeks: [], artists: [] };
  const clock = cs.resolveNow(db, opts.now);
  const now = clock.now;
  const n = Number.isFinite(opts.width) ? weeksForWidth(opts.width) : (Number.isFinite(opts.weeks) ? opts.weeks : DEFAULT_WEEKS);
  const live = cs.liveArtists(db, opts.accountId || null);
  // No clock (an empty or schema-less database) or no artist: no columns.
  // mapWeeks(null) would be a row of undated weeks a renderer would draw.
  // (2026-09-25 optimize-16 w1ai-a: returned [null × 12].)
  const weeks = now && live.length ? mapWeeks(now, n) : [];
  // A misfiled pitching service (Delia's Groover, Elias's song) gets no row:
  // the artist's flag stands in for it (collector-status misfiledPitchFlags).
  const flags = Array.isArray(opts.flags) ? opts.flags : cs.misfiledPitchFlags(db, { now });
  const artists = live.map((a) => {
    const facts = cs.readCollectionFacts(db, a.accountId, { now });
    const built = cs.buildArtistCollectors(facts, { ...opts, flags });
    return { ...a, ...buildArtistCoverage(facts, built.connections, { weeks, now }), flags: built.flags };
  });
  return {
    now,
    nowBasis: clock.basis,
    weeks,
    caption: 'Each square is one week. Solid = collected. Click any square to see what happened.',
    dayBasis: 'Days are Central time',
    artists,
  };
}

module.exports = {
  loadCoverageMap,
  buildArtistCoverage,
  mapWeeks,
  weeksForWidth,
  methodSeams,
  sourceSwitches,
  PLACEHOLDER_SOURCES,
  STATE_FAMILY,
  STATES,
  OVERLAYS,
  STATE_WORDS,
  CONSTANTS: Object.freeze({ DEFAULT_WEEKS, MAX_WEEKS, CEILING_DAYS, FAMILY_ORDER, TEAM_ROWS }),
};
