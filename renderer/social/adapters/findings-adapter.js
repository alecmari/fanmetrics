// adapters/findings-adapter.js — the async boundary and the shaping layer for
// the explore-engine finding roster (window.api.v2.findings.load, migrations
// 045/046/051).
//
// U7 (2026-08-27). This file CLOSES D-01 — "the three-tier finding taxonomy has
// no read model" — for the six Today templates that were parked on it. Their
// parked seams asked for exactly the shapes below, and each one is filled from
// the persisted roster rather than graded out of `signals`.
//
// ── WHAT A FINDING IS, AND WHAT THIS FILE MAY SAY ABOUT ONE ─────────────────
//
// A finding is an ADDRESS plus EVIDENCE:
//   address   { detectorId, entity, platform, metric, direction, qualifier,
//               window:{start,end} } — the seven fields `identityFp` is hashed
//               over. It is stored verbatim (051) and never re-derived.
//   evidence  [{ k, vMicros }] — the detector's own measured terms, as DECIMAL
//               MICROS STRINGS.
//
// THERE IS NO SENTENCE IN THE RECORD. The engine emits no prose (grep
// `electron/v2/engine/**`: zero copy strings), so the sentence a card prints is
// composed HERE, from the address and the evidence, and nowhere else. Two rules
// govern that composition and they are the whole honesty budget of this file:
//
//   1. NON-CAUSAL. A sentence may state WHAT was measured over WHICH window. It
//      may never state why, never attribute a cause, never predict, and never
//      characterise the value as good or bad. "Streams on Spotify crossed 5,000
//      between 2026-08-01 and 2026-08-02" is a reading. "Spotify is picking the
//      release up" is a story, and no detector produced it.
//   2. NOTHING IS INVENTED. Every number in a sentence comes from an evidence
//      term or from the address. A term the detector did not emit is OMITTED —
//      the clause disappears, it is not filled with a zero. `Number(null)` is
//      `0` in JavaScript, which is exactly how a missing measurement becomes a
//      confident zero, so every conversion below goes through `unitsFromMicros()`, which
//      returns `null` for anything it cannot read.
//
// ── MICROS ARE STRINGS, AND THE CONVERSION IS BigInt ────────────────────────
//
// `rankScoreMicros` and every `vMicros` routinely exceed 2^53. They are decimal
// strings end to end through the engine, the write model and the read model, and
// `Number()` on one is a silent lie. `unitsFromMicros()` converts with BigInt division
// (micros → whole units) and only then crosses into Number, where the DISPLAY
// value is small enough to be exact. `rankScoreMicros` and `orderKey` are never
// converted at all: they are opaque sort tokens and this file never re-ranks.
//
// ── THE ORDER IS THE ENGINE'S ──────────────────────────────────────────────
//
// Rows arrive in published roster order (`order_key COLLATE BINARY`). Every
// shaper below walks that order and none of them sorts. Re-ranking here would be
// a second implementation of the scoring function and therefore an R16
// divergence source.
//
// ── THE 051 SENTINEL ───────────────────────────────────────────────────────
//
// `unattributed:pre-051` rows are refused by the read model itself and can never
// reach this file. Nothing here looks for them, and nothing here is allowed to
// ask for them.
//
// Adapter rule: no DOM, no HTML, no view imports. Escaping is the view's job —
// every string returned here is RAW (entities and titles are DB strings).
//
// ── optimize-16 w0-5 (2026-09-25): THE PRESENTATION BLOCK ──────────────────
//
// Every row the read model sends now carries `presentation` — the notify
// lane's own plan (electron/v2/read-models/presentation/findings.js), which
// applies, BEFORE seats are handed out: suppressed rows out, the 30-day rule,
// capture gaps per LANE (not per song), YouTube Music's rounding (a rounded
// crossing counts once a later reading confirms it — repair round r5),
// materiality (a rise's share of the artist's weekly streams on that
// platform), and one seat per subject. `presentation.bell` is what the bell,
// the Alerts card and the Mac notifications show; `presentation.sentence` is
// the one sentence all three print. This file therefore no longer ages notify
// rows itself — it reads the flag. A row WITHOUT the block (an older main
// process, a hand fixture) falls back to a local derivation of the same rules
// that need no capture data (suppressed, 30 days on the dataset clock).
//
// Two sanctioned re-orders now exist, both owner-adopted (decision 9):
// risers rank by materiality share, and the digest counts distinct subjects.
// Neither re-scores the engine; both read the block.

import { createMemo, bridgeKey } from '../core/vm-cache.js';
import { getPlatformMeta, basePlatform } from '../lib.js';
import { fmtCount, fmtDay } from '../lib/passport-format.js';
// `dspRaw`, NOT `dsp`. `dsp()` returns escaped MARKUP (`nw()`-wrapped), and an
// adapter may not emit HTML — escaping is the view's job, and a pre-escaped
// string handed to a view that escapes again renders `&amp;amp;`. Every date
// this file returns is a plain display string.
import { dspRaw } from './_shared/format.js';
import { datasetDate, daysBetween, addDays } from './_shared/dataset-clock.js';

// ── THE MODULE CACHE ───────────────────────────────────────────────────────
//
// The board's synchronous template members (`title()`, `kicker()`, `note()`,
// `cfgSchema[].options()`) are handed only `cfg` and never see `load()`'s
// resolved data (board.js §2b). explore-pin.js solved this with a module cache
// keyed by workspace and this file uses the identical pattern, for the identical
// reason and with the identical invalidation rule: a card that kept the previous
// artist's findings for one paint would be the cross-workspace leak the
// workspace ruling exists to close.
//
// It is ALSO the single-flight for the six templates that all want the same
// roster: without it one board paint would fire six identical IPC reads. The
// in-flight promise is shared; the RESOLVED value is replaced on every load, so
// a second board entry after a scrape reads fresh rather than serving a stale
// roster from the first.
let CACHE = { accountId: null, vm: null };
// perf U2 — the per-account memo. INFLIGHT below only ever held ONE account,
// so the bell's all-artists refresh on every navigation re-read findings for
// each of them from scratch. This answers a repeat ask from the last READ VM
// while the data epoch has not moved (core/vm-cache.js: any capture, sync,
// import or non-navigation gesture moves it) and it is younger than the TTL.
// Only a real read (vm.read === true) is kept; a failure is never cached.
const _findingsMemo = createMemo({ accept: (vm) => !!(vm && vm.read === true) });
let INFLIGHT = { accountId: null, promise: null };

/** The three-state empty. `read:false` is NOT an empty roster — see the header. */
function emptyVM(accountId, reason) {
  return {
    accountId: accountId || null,
    read: false,
    reason: reason || 'unread',
    generation: null,
    findingsRoot: null,
    // 053. An UNREAD roster knows nothing about whether a pass ran, so this is
    // null — the absence of a claim, not the claim that none ran.
    passRan: null,
    publishedAt: null,
    publishedCount: null,
    findings: [],
    counts: { notify: 0, badge: 0, log: 0, undecided: 0 },
  };
}

/**
 * loadFindingsVM(accountId) → the account's current roster. Never throws.
 *
 * THREE STATES, never merged:
 *   read:false                       the channel is absent, rejected, or the
 *                                    store could not be read. NOT "no
 *                                    findings". `passRan` is null here.
 *   read:true, passRan:true, []      a detector pass RAN and published nothing.
 *                                    A real answer, and reported as one — this
 *                                    is what migration 053 made durable.
 *   read:true, passRan:false         no publication is on record for this
 *                                    account (never evaluated, or evaluated
 *                                    before 053, which does not backfill an
 *                                    instant it does not know).
 *   read:true, generation:N + rows   a live roster.
 */
export async function loadFindingsVM(accountId) {
  const id = accountId ? String(accountId) : null;
  if (!id) {
    CACHE = { accountId: null, vm: emptyVM(null, 'no-account') };
    return CACHE.vm;
  }
  const api = globalThis.window && globalThis.window.api;
  const chan = api && api.v2 && api.v2.findings;
  return _findingsMemo.get(`${bridgeKey(chan)}:${id}`, () => _readFindingsVM(id)).then((vm) => {
    // A memo hit still becomes the peekable reading for that account.
    if (vm && vm.read === true && vm.accountId === id) CACHE = { accountId: id, vm };
    return vm;
  });
}

function _readFindingsVM(id) {
  // Share one in-flight read across the six templates that want it.
  if (INFLIGHT.promise && INFLIGHT.accountId === id) return INFLIGHT.promise;

  const run = (async () => {
    const api = globalThis.window && globalThis.window.api;
    const chan = api && api.v2 && api.v2.findings;
    if (!chan || typeof chan.load !== 'function') return emptyVM(id, 'no-channel');
    let raw = null;
    try {
      raw = await chan.load(id);
    } catch (err) {
      return emptyVM(id, 'read-failed: ' + ((err && err.message) || 'the channel did not answer'));
    }
    return normalizeFindingsVM(id, raw);
  })().then((vm) => {
    // A workspace switch mid-flight must not publish the old artist's roster
    // into the new artist's cache.
    if (INFLIGHT.accountId === id) {
      CACHE = { accountId: id, vm };
      INFLIGHT = { accountId: null, promise: null };
    }
    return vm;
  });

  INFLIGHT = { accountId: id, promise: run };
  return run;
}

/**
 * peekFindingsVM(accountId) → the cached VM, or null.
 *
 * `null` means NO READING — never "an empty roster". A caller that treats it as
 * emptiness prints "no findings" before the first load has landed.
 */
export function peekFindingsVM(accountId) {
  const id = accountId ? String(accountId) : null;
  if (!CACHE.vm) return null;
  if (id && CACHE.accountId && CACHE.accountId !== id) return null;
  return CACHE.vm;
}

/** Test/board seam: drop the cache (a workspace switch, or a fresh test). */
export function resetFindingsCache() {
  _findingsMemo.clear();
  CACHE = { accountId: null, vm: null };
  INFLIGHT = { accountId: null, promise: null };
}

/** Defensive shaping of the read model's payload. Never trusts a field's type. */
export function normalizeFindingsVM(accountId, raw) {
  const r = (raw && typeof raw === 'object') ? raw : null;
  if (!r || r.read !== true) {
    return emptyVM(accountId, (r && r.reason) ? String(r.reason) : 'unread');
  }
  const rows = Array.isArray(r.findings) ? r.findings : [];
  const c = (r.counts && typeof r.counts === 'object') ? r.counts : {};
  return {
    accountId: r.accountId ? String(r.accountId) : (accountId || null),
    read: true,
    reason: null,
    // A live roster always carries a generation; `null` is the honest "nothing
    // live", and it is NOT coerced to 0 (generation 0 is a real generation).
    generation: Number.isInteger(r.generation) ? r.generation : null,
    findingsRoot: typeof r.findingsRoot === 'string' && r.findingsRoot ? r.findingsRoot : null,
    // 053 — THE DURABLE "A PASS RAN" FACT.
    // `read:true` with an empty roster used to be indistinguishable from an
    // account nobody had ever evaluated, and the two Today surfaces that render
    // this VM said opposite things about it: the grading pill printed "no
    // findings pass has run" while the digest printed "the pass ran and
    // published no finding". Both now read THIS field. Three values, never
    // collapsed: true (a publication is on record), false (none is), null (the
    // roster was not read, so nothing may be claimed either way). A producer
    // that does not send it — a pre-053 main process, an old fixture — yields
    // null here rather than a fabricated false.
    passRan: typeof r.passRan === 'boolean' ? r.passRan : null,
    publishedAt: typeof r.publishedAt === 'string' && r.publishedAt ? r.publishedAt : null,
    publishedCount: Number.isInteger(r.publishedCount) ? r.publishedCount : null,
    findings: rows.map(_normalizeRow).filter((f) => f !== null),
    counts: {
      notify: Number.isInteger(c.notify) ? c.notify : 0,
      badge: Number.isInteger(c.badge) ? c.badge : 0,
      log: Number.isInteger(c.log) ? c.log : 0,
      undecided: Number.isInteger(c.undecided) ? c.undecided : 0,
    },
    // The artist's newest capture day, as the read model measured it (the
    // clock its 30-day rule used). null = not sent / unknown — never invented.
    clock: typeof r.clock === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.clock) ? r.clock : null,
  };
}

function _str(v) { return (typeof v === 'string' && v.length) ? v : null; }

function _normalizeRow(row) {
  const f = (row && typeof row === 'object') ? row : null;
  if (!f || !_str(f.identityFp)) return null;
  const w = (f.window && typeof f.window === 'object') ? f.window : null;
  return {
    identityFp: String(f.identityFp),
    tier: _str(f.tier),
    status: _str(f.status),
    presentedTier: _str(f.presentedTier),
    demotionReason: _str(f.demotionReason),
    detectorId: _str(f.detectorId),
    entity: _str(f.entity),
    platform: _str(f.platform),
    metric: _str(f.metric),
    direction: _str(f.direction),
    qualifier: typeof f.qualifier === 'string' ? f.qualifier : null,
    window: (w && _str(w.start) && _str(w.end)) ? { start: String(w.start), end: String(w.end) } : null,
    evidence: Array.isArray(f.evidence)
      ? f.evidence.filter((e) => e && _str(e.k) && _str(e.vMicros)).map((e) => ({ k: String(e.k), vMicros: String(e.vMicros) }))
      : [],
    // Opaque, never parsed. Carried so a diagnostic can quote it.
    rankScoreMicros: _str(f.rankScoreMicros),
    orderKey: _str(f.orderKey),
    findingsRoot: _str(f.findingsRoot),
    firstSeenGeneration: Number.isInteger(f.firstSeenGeneration) ? f.firstSeenGeneration : null,
    presentation: _normalizePresentation(f.presentation),
  };
}

/** The read model's presentation block, type-checked field by field; null when absent. */
function _normalizePresentation(p) {
  if (!p || typeof p !== 'object') return null;
  const lane = (p.lane && typeof p.lane === 'object') ? p.lane : null;
  return {
    tier: _str(p.tier),
    bell: p.bell === true,
    reason: _str(p.reason),
    subject: _str(p.subject),
    sentence: _str(p.sentence),
    headline: _str(p.headline),
    ageDays: Number.isInteger(p.ageDays) ? p.ageDays : null,
    recent: typeof p.recent === 'boolean' ? p.recent : null,
    sharePpm: typeof p.sharePpm === 'string' && /^\d+$/.test(p.sharePpm) ? p.sharePpm : null,
    shareText: _str(p.shareText),
    material: typeof p.material === 'boolean' ? p.material : null,
    rounded: p.rounded && Number.isInteger(p.rounded.stepUnits) ? { stepUnits: p.rounded.stepUnits } : null,
    // A ladder crossing on a rounded series (repair round r5): 'awaiting' a
    // later reading, or 'confirmed' by one (`day`). null for everything else.
    confirmation: p.confirmation && (p.confirmation.state === 'awaiting' || p.confirmation.state === 'confirmed')
      ? {
        state: p.confirmation.state,
        stepUnits: Number.isInteger(p.confirmation.stepUnits) ? p.confirmation.stepUnits : null,
        day: _str(p.confirmation.day),
      }
      : null,
    lane: lane ? {
      platform: _str(lane.platform),
      lastDay: _str(lane.lastDay),
      lastSource: _str(lane.lastSource),
      covered: lane.covered === true,
      newestDay: _str(lane.newestDay),
      newestSource: _str(lane.newestSource),
      // The newest capture's basis: null = cumulative, else its rolling window.
      newestPeriod: _str(lane.newestPeriod),
      newestBasis: _str(lane.newestBasis),
    } : null,
  };
}

// ── EVIDENCE READING ───────────────────────────────────────────────────────

/** The raw decimal micros string for one evidence key, or null. Never a zero. */
export function evidenceMicros(finding, key) {
  const list = (finding && Array.isArray(finding.evidence)) ? finding.evidence : [];
  for (const e of list) if (e.k === key) return e.vMicros;
  return null;
}

const MICROS = 1000000n;

/**
 * unitsFromMicros(microsString) → the value in WHOLE UNITS as a Number, or null.
 *
 * BigInt division, then one crossing into Number. `null` in gives `null` out —
 * this is the guard the header names: `Number(null)` is `0`, and a missing
 * measurement rendered as 0 is the fabricated-zero failure the absence engine
 * exists to prevent.
 */
export function unitsFromMicros(microsString) {
  if (typeof microsString !== 'string' || !/^\d+$/.test(microsString)) return null;
  let n;
  try { n = BigInt(microsString) / MICROS; } catch (_) { return null; }
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) return null; // unrepresentable, not 0
  return Number(n);
}

/**
 * One evidence term, in whole units. `null` when the detector did not emit it.
 *
 * optimize-16 w0-5: the engine's `microsString()` only stringifies, so keys
 * named `…Micros` carry micros and every other key (observedGapDays,
 * thresholdDays, sustainedWeeksCount, runLengthCount, cadenceDays) carries
 * WHOLE units. The clone stores `observedGapDays: "97"` for a 97-day gap;
 * dividing that by a million read it as 0 days and dropped the clause.
 */
export function evidenceUnits(finding, key) {
  const raw = evidenceMicros(finding, key);
  if (/Micros$/.test(String(key))) return unitsFromMicros(raw);
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

// ── DISPLAY VOCABULARY ─────────────────────────────────────────────────────
//
// The engine's entity/metric vocabulary is small and exact
// (electron/v2/findings/adapter.js):
//   entity  a RELEASE TITLE, or `account:<platform>`
//   metric  `streams:<platform>`, or `monthly_listeners`
// B3: a raw platform key never stands alone on a face, so both are translated
// here. Anything outside the vocabulary is passed through VERBATIM rather than
// guessed at — an unrecognised address is still a true one.

/** The human platform name for a platform key. */
export function platformLabel(platformKey) {
  const key = _str(platformKey);
  if (!key) return null;
  const base = basePlatform(key);
  const meta = getPlatformMeta(base);
  return (meta && meta.name) ? meta.name : base;
}

/** The human name for an engine entity. A release title passes through as-is. */
export function entityLabel(entity) {
  const e = _str(entity);
  if (!e) return null;
  if (e.indexOf('account:') === 0) {
    const label = platformLabel(e.slice('account:'.length));
    return label ? label + ' account' : e;
  }
  return e;
}

/** The human name for an engine metric. */
export function metricLabel(metric) {
  const m = _str(metric);
  if (!m) return null;
  if (m === 'monthly_listeners') return 'monthly listeners';
  if (m.indexOf('streams:') === 0) return 'streams';
  return m;
}

/**
 * The FAMILY each detector belongs to — its two-word face label, its noun and
 * its severity colour. Keyed by the engine's own `detectorId` strings
 * (electron/v2/engine/detectors/**), so an unknown detector falls through to a
 * neutral family rather than being silently dropped off the digest.
 *
 * `sev` here is a COLOUR, and the rule it encodes is stated so it can be argued
 * with: a stopped capture and a decline are the two conditions a reader must act
 * on, so those are 'error'; a rise and a threshold crossing are 'watch'. Nothing
 * about the colour is a claim the detector did not make — it restates the
 * detector's own `direction`, which is why `direction` and not magnitude decides
 * it for the two-sided detector.
 */
const FAMILIES = Object.freeze({
  'milestone-ladder': { label: 'ladder crossings', noun: 'threshold crossing', sev: 'watch' },
  'cusum-quiet-gainer': { label: 'sustained rises', noun: 'sustained rise', sev: 'watch' },
  'mad-rate-outlier': { label: 'rate outliers', noun: 'rate outlier', sev: null },
  'relative-staleness': { label: 'capture gaps', noun: 'capture gap', sev: 'error' },
});

const UNKNOWN_FAMILY = Object.freeze({ label: 'other findings', noun: 'finding', sev: null });

export function familyOf(detectorId) {
  return FAMILIES[detectorId] || UNKNOWN_FAMILY;
}

/**
 * severityOf(finding) → 'error' | 'watch'.
 *
 * Derived from the ADDRESS, never from magnitude:
 *   direction 'down'  a decline
 *   direction 'n/a'   the absence of movement (relative-staleness)
 * are both 'error'; 'up' is 'watch'. A detector whose family fixes a severity
 * (a capture gap is always an error) wins over the direction reading.
 */
export function severityOf(finding) {
  const fam = familyOf(finding && finding.detectorId);
  if (fam.sev === 'error') return 'error';
  const dir = finding && finding.direction;
  if (dir === 'down' || dir === 'n/a') return 'error';
  return 'watch';
}

// ── SENTENCE COMPOSITION ───────────────────────────────────────────────────

function _num(n) {
  return (typeof n === 'number' && Number.isFinite(n)) ? fmtCount(n) : null;
}

function _windowPhrase(f) {
  const w = f && f.window;
  if (!w) return null;
  if (w.start === w.end) return 'on ' + dspRaw(w.start);
  return dspRaw(w.start) + ' → ' + dspRaw(w.end);
}

/**
 * findingSentence(f) → the finding's own sentence.
 *
 * NON-CAUSAL AND MEASURED-ONLY (header rule 1). Each branch states the metric,
 * the entity, the detector's measured term and the window — nothing else. A term
 * the detector did not emit drops its clause; it is never filled in.
 */
export function findingSentence(f) {
  if (!f) return '';
  // The read model's sentence — the SAME one the Mac notification prints.
  if (f.presentation && f.presentation.sentence) return f.presentation.sentence;
  const who = entityLabel(f.entity) || 'an unnamed entity';
  const what = metricLabel(f.metric) || 'a metric';
  const where = platformLabel(f.platform);
  const on = where ? ' on ' + where : '';
  const win = _windowPhrase(f);
  const over = win ? ' (' + win + ')' : '';

  switch (f.detectorId) {
    case 'milestone-ladder': {
      const rung = _num(unitsFromMicros(f.qualifier)) || _num(evidenceUnits(f, 'thresholdMicros'));
      const now = _num(evidenceUnits(f, 'currentValueMicros'));
      return '“' + who + '” crossed ' + (rung || 'a ladder rung') + ' ' + what + on
        + (now ? ', reading ' + now : '') + over;
    }
    case 'cusum-quiet-gainer': {
      const weeks = evidenceUnits(f, 'sustainedWeeksCount');
      const wk = _num(evidenceUnits(f, 'weeklyDeltaMicros'));
      const base = _num(evidenceUnits(f, 'baselineMedianMicros'));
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
      // An unrecognised detector still has a true address. State it, name the
      // detector, and claim nothing about what it measured.
      return (f.detectorId || 'a detector') + ' reported ' + what + ' for “' + who + '”' + on + over;
  }
}

/**
 * evidenceLine(f) → the one-line evidence string a badge row carries at 2x2.
 *
 * Every emitted term, in the detector's own order, as `key value`. Micros
 * convert to units; a term that does not convert is printed as its RAW decimal
 * micros with the unit named, because an unconvertible measurement is still a
 * measurement and dropping it silently would be the worse lie.
 */
export function evidenceLine(f) {
  const list = (f && Array.isArray(f.evidence)) ? f.evidence : [];
  if (!list.length) return null;
  return list.map((e) => {
    const u = unitsFromMicros(e.vMicros);
    // THE LABEL MUST AGREE WITH THE UNIT IT LABELS. The engine's key names carry
    // their storage unit (`baselineMedianMicros`), so printing that key beside a
    // value already divided down to whole units would label 40 as 40 micros —
    // off by a factor of a million, in the one string whose whole job is to be
    // auditable. The suffix is therefore dropped exactly when the conversion
    // happened, and KEPT, with the unit spelled out, when it did not.
    if (u === null) return e.k + ' ' + e.vMicros + ' micros';
    return e.k.replace(/Micros$/, '') + ' ' + _num(u);
  }).join(' · ');
}

// ── THE PER-WIDGET SHAPERS ─────────────────────────────────────────────────
//
// One function per parked contract, each named for the widget seam it fills.
// They all take the VM and all return `null` for NO READING — never `[]`, which
// would mean "read, and empty". The widgets keep both branches.

function _rows(vm) {
  if (!vm || vm.read !== true) return null;
  return Array.isArray(vm.findings) ? vm.findings.filter((f) => !_hollowRise(f)) : vm.findings;
}

/**
 * A stored sustained-rise whose measured week is NOT above its own baseline is
 * not a rise. Findings persisted before the detector's sustain fix
 * (cusum-quiet-gainer, 2026-09-24) carry exactly that — 0/wk against a 0
 * baseline, raised because one earlier step saturated the CUSUM. They are
 * dropped here, once, so the digest count, the risers card and the bell all
 * agree, rather than being headlined until the next findings pass replaces them.
 */
function _hollowRise(f) {
  if (!f || f.detectorId !== 'cusum-quiet-gainer') return false;
  const now = evidenceUnits(f, 'weeklyDeltaMicros');
  const base = evidenceUnits(f, 'baselineMedianMicros');
  return now !== null && base !== null && !(now > base);
}

/**
 * NOTIFY_MAX_AGE_DAYS — the 30-day rule. Since optimize-16 w0-5 the rule is
 * applied INSIDE the notify lane, before seats are handed out
 * (electron/v2/read-models/presentation/findings.js MAX_AGE_DAYS), and read
 * here as `presentation.bell` / `presentation.recent`. The constant stays for
 * the cards' copy ("over 30 days old") and for the fallback below.
 */
export const NOTIFY_MAX_AGE_DAYS = 30;

/**
 * The clock the fallback ages against: the read model's own `clock` (the
 * artist's newest capture day), then Today's seeded dataset date, then the
 * roster's latest measured window end. Always a date from the data.
 */
function _rosterClock(vm) {
  if (vm && typeof vm.clock === 'string' && vm.clock) return vm.clock;
  const seeded = datasetDate();
  if (seeded) return seeded;
  let latest = null;
  for (const f of (vm && Array.isArray(vm.findings)) ? vm.findings : []) {
    const end = f && f.window ? String(f.window.end).slice(0, 10) : null;
    if (end && /^\d{4}-\d{2}-\d{2}$/.test(end) && (latest === null || end > latest)) latest = end;
  }
  return latest;
}

function _ageOf(f, clock) {
  if (!clock || !f || !f.window) return null;
  return daysBetween(String(f.window.end).slice(0, 10), clock);
}

/**
 * _pres(f, clock) → the row's presentation block, or — for a row that arrived
 * without one — the same rules derived locally from what the row itself
 * carries (no capture data here, so no lane coverage, precision or share).
 */
function _pres(f, clock) {
  if (f && f.presentation) return f.presentation;
  const age = _ageOf(f, clock);
  const gap = f && f.detectorId === 'relative-staleness';
  const recent = gap ? true : (age === null ? null : age <= NOTIFY_MAX_AGE_DAYS);
  const suppressed = f && f.status === 'suppressed';
  const tier = suppressed ? 'log' : (f ? f.presentedTier : null);
  return {
    tier,
    bell: tier === 'notify' && recent !== false,
    reason: suppressed ? 'suppressed' : (recent === false ? 'aged' : null),
    subject: gap && f.platform
      ? 'lane:' + f.platform + ':' + (f.metric === 'monthly_listeners' ? 'listeners' : 'streams')
      : (f ? f.entity : null),
    sentence: null,
    headline: null,
    ageDays: age,
    recent,
    sharePpm: null,
    shareText: null,
    material: null,
    rounded: null,
    confirmation: null,
    lane: null,
  };
}

/** A row a reader may be SHOWN as news: not suppressed, not presented at log tier. */
function _shown(p) {
  return p.reason !== 'suppressed' && p.tier !== 'log';
}

/** "today" | "1 day ago" | "24 days ago" | null. */
export function ageLabel(days) {
  if (!Number.isInteger(days) || days < 0) return null;
  if (days === 0) return 'on the newest capture day';
  return days + ' day' + (days === 1 ? '' : 's') + ' ago';
}

/**
 * notifyTierRows(vm) → `[{ ttl, sev, gap, act, entity, stamp, windowEnd }]` | null.
 *
 * The rows the NOTIFY LANE seated (`presentation.bell`): at most 3 per pass,
 * one per subject, and only after the lane has removed stale, suppressed,
 * rounding-step, immaterial and covered-lane rows. This is exactly the set
 * the Mac notifications post (electron/menubar/format.js reads the same flag),
 * with the same sentence.
 *
 * `gap` is drawn only where a SILENCE was actually measured — the
 * relative-staleness detector's `observedGapDays`. `entity` and `stamp` are
 * address fields; an address with no entity or no window yields `null`.
 */
export function notifyTierRows(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  return rows
    .filter((f) => _pres(f, clock).bell)
    .map((f) => ({
      ttl: findingSentence(f),
      sev: severityOf(f),
      gap: _gapOf(f),
      act: _actionOf(f),
      entity: entityLabel(f.entity),
      // The bell's sub-line date (§4.2 fmtDay: "Aug 31", the year only when
      // it is not this year). 2026-09-25 optimize-16 w1d integration: was
      // dspRaw, which always printed the year ("Aug 31, 2026").
      stamp: f.window ? fmtDay(f.window.end, { absent: null }) : null,
      windowEnd: f.window ? String(f.window.end) : null,
      // 2026-09-27 optimize-16 figure-kit: the row's GLANCE facts — the same
      // measured numbers the sentence above prints, handed over raw so the
      // bell can draw them as a chip (never re-derived, never summed).
      glance: _glanceOf(f),
    }));
}

// 2026-09-27 optimize-16 figure-kit — { platform, title, figure } | null.
// `title` is the entity's own name (a song, an account); `figure` is one of
// { kind:'milestone', value } · { kind:'rate', value, usual } ·
// { kind:'gap', days } · { kind:'dir', dir } — each read from the finding's
// own evidence. Absent evidence → no figure (the sentence still says it all).
function _glanceOf(f) {
  if (!f) return null;
  const title = entityLabel(f.entity);
  let figure = null;
  if (f.detectorId === 'milestone-ladder') {
    const rung = unitsFromMicros(f.qualifier);
    const v = typeof rung === 'number' ? rung : evidenceUnits(f, 'thresholdMicros');
    if (typeof v === 'number') figure = { kind: 'milestone', value: v };
  } else if (f.detectorId === 'cusum-quiet-gainer') {
    const wk = evidenceUnits(f, 'weeklyDeltaMicros');
    const base = evidenceUnits(f, 'baselineMedianMicros');
    if (typeof wk === 'number') figure = { kind: 'rate', value: wk, usual: typeof base === 'number' ? base : null };
  } else if (f.detectorId === 'relative-staleness') {
    const gap = evidenceUnits(f, 'observedGapDays');
    if (typeof gap === 'number') figure = { kind: 'gap', days: gap };
  } else if (f.detectorId === 'mad-rate-outlier') {
    figure = { kind: 'dir', dir: f.direction === 'down' ? 'down' : 'up' };
  }
  return { platform: _str(f.platform), title, figure };
}

/**
 * olderNotifyCount(vm) → how many notify-tier findings the 30-day rule kept
 * off the bell | null (no reading). Counted, never listed; they stay in
 * Explore.
 */
export function olderNotifyCount(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  return rows.filter((f) => f.tier === 'notify' && f.status !== 'suppressed'
    && _pres(f, clock).reason === 'aged').length;
}

function _gapOf(f) {
  if (f.detectorId !== 'relative-staleness') return null;
  const days = evidenceUnits(f, 'observedGapDays');
  const w = f.window;
  if (days === null || !w) return null;
  return { days, fromLabel: dspRaw(w.start), toLabel: dspRaw(w.end) };
}

/**
 * The ONE next action. It is a ROUTE, never a remedy: this file has no idea what
 * the reader should do about a finding and does not pretend to. The route is the
 * screen that holds the finding's own subject.
 */
function _actionOf(f) {
  if (f.detectorId === 'relative-staleness') {
    return { label: 'Open Connections', tone: 'red', route: 'connections' };
  }
  if (f.metric && f.metric.indexOf('streams:') === 0) {
    return { label: 'Open Music', tone: '', route: 'music' };
  }
  return { label: 'Open Explore', tone: 'blue', route: 'explore' };
}

/**
 * badgeTierRows(vm) → `[{ ttl, ev, windowEnd }]` | null. The presented badge
 * tier — under the lane's presentation plan, which also holds the notify-tier
 * findings the lane kept off the bell (aged, rounding, immaterial). The Signals
 * card ages rows by `windowEnd` itself.
 */
export function badgeTierRows(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  return rows
    .filter((f) => {
      const p = _pres(f, clock);
      return p.tier === 'badge' && _shown(p);
    })
    .map((f) => ({
      ttl: findingSentence(f),
      ev: evidenceLine(f),
      windowEnd: (f.window && f.window.end) ? String(f.window.end) : null,
    }));
}

/**
 * LOW_SIGNAL_FAMILIES — the detector families the digest DE-EMPHASISES
 * (optimize-16, 2026-09-24). Drawn quieter and placed after the families a
 * reader acts on.
 */
export const LOW_SIGNAL_FAMILIES = Object.freeze(['mad-rate-outlier', 'relative-staleness']);

/** How many findings a digest family lists when expanded; the rest are "and N more". */
export const DIGEST_TOP_N = 3;

function _windowEndOf(f) {
  return (f && f.window && f.window.end) ? String(f.window.end) : '';
}

// ── "SINCE YOU LAST LOOKED" (decision 1, optimize-16 w0-5) ──────────────────
//
// A per-artist stamp kept in THIS Mac's renderer storage — local, not synced,
// not collection. It records the DATASET day (the artist's newest capture, a
// date from the data, never the wall clock) and the findings generation the
// owner last SAW this artist's Today at.
//
// THE STAMP MOVES ONLY ON A LOOK (repair round r5, 2026-09-25). Reading the
// baseline never writes it. Before, the first digest read of every new VM
// wrote the stamp — and Today builds a new VM on every automatic reload
// (app.js reloads Today at each scrape boundary and after refreshes, including
// while the menu-bar window is hidden), so during a sweep each reload re-based
// on the previous one and "since you last looked" counted findings nobody saw.
// Now:
//   · `sinceLastLook(vm)` READS the stored stamp and holds that baseline for
//     the artist while the data is unchanged (same clock and generation), so a
//     re-render of the same look agrees with itself. New data re-reads the
//     stored stamp — which only a real look has moved.
//   · `markLastLook(accountId, vm)` is the ONE writer: the explicit "seen"
//     event. `createLookWatcher()` fires it after the brief has been visible
//     for about 2 seconds while the window is focused — never on VM creation
//     or an automatic reload.
//   · `endLook(accountId)` releases the held baseline when the owner leaves
//     Today (or switches artist), so the next visit counts from the stamp the
//     last look wrote.
// With no stamp yet the window is the last 7 days of captures.

const LAST_LOOK_KEY = 'sa.findings.lastLook.v1';
const DEFAULT_SINCE_DAYS = 7; // stated in the Digest's subtitle (widget-copy.js) and desc — change all three together
/** How long the brief must be visible, with the window focused, to count as seen. */
export const LOOK_SEEN_MS = 2000;
/** accountId → { key, out }: the baseline held for this look (keyed by the data). */
const _baselines = new Map();

function _storage() {
  try {
    const ls = globalThis.localStorage;
    return ls && typeof ls.getItem === 'function' ? ls : null;
  } catch (_) { return null; }
}

function _readStamps() {
  const ls = _storage();
  if (!ls) return {};
  try {
    const raw = ls.getItem(LAST_LOOK_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) { return {}; }
}

function _writeStamp(accountId, stamp) {
  const ls = _storage();
  if (!ls || !accountId) return false;
  try {
    const all = _readStamps();
    all[accountId] = stamp;
    ls.setItem(LAST_LOOK_KEY, JSON.stringify(all));
    return true;
  } catch (_) { return false; /* storage unavailable: the default window stands */ }
}

function _validStamp(s) {
  if (!s || typeof s !== 'object') return null;
  const day = typeof s.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.day) ? s.day : null;
  const generation = Number.isInteger(s.generation) ? s.generation : null;
  return day || generation !== null ? { day, generation } : null;
}

/** The data a VM describes: its clock and generation. Two reads of the same data share it. */
function _dataKey(vm) {
  return String(_rosterClock(vm) || '') + '|' + (Number.isInteger(vm.generation) ? vm.generation : '');
}

/**
 * lookKeyOf(vm) → the key of the data a VM describes (its clock and findings
 * generation), or null for an unread VM. The Today "seen" wiring compares it
 * so a re-paint of the same data is the same look, and new data a new one.
 */
export function lookKeyOf(vm) {
  return vm && vm.read === true ? _dataKey(vm) : null;
}

/**
 * sinceLastLook(vm) → `{ kind: 'last-look'|'default', day, generation, label }` | null.
 *
 * The digest's window for this artist, from the stamp the last LOOK wrote.
 * Pure read: it never moves the stamp (see the header). `null` when the roster
 * was not read.
 */
export function sinceLastLook(vm) {
  if (!vm || vm.read !== true) return null;
  const id = vm.accountId ? String(vm.accountId) : null;
  const key = _dataKey(vm);
  const held = id ? _baselines.get(id) : null;
  if (held && held.key === key) return held.out;
  const clock = _rosterClock(vm);
  const prev = id ? _validStamp(_readStamps()[id]) : null;
  let out;
  if (prev) {
    out = {
      kind: 'last-look',
      day: prev.day,
      generation: prev.generation,
      label: prev.day ? 'since you last looked (data through ' + dspRaw(prev.day) + ')' : 'since you last looked',
    };
  } else {
    const from = clock ? addDays(clock, -DEFAULT_SINCE_DAYS) : null;
    out = {
      kind: 'default',
      day: from,
      generation: null,
      label: 'in the last ' + DEFAULT_SINCE_DAYS + ' days of captures',
    };
  }
  if (id) _baselines.set(id, { key, out });
  return out;
}

/**
 * markLastLook(accountId, vm?) → true when the stamp was written.
 *
 * THE "SEEN" EVENT, and the only writer of the stamp. Records the data the
 * owner saw — `vm` (or, when omitted, the cached read for that artist): its
 * clock and generation. The baseline held for the current look is kept, so the
 * brief the owner is reading does not change under them; the next visit
 * (after `endLook`) or the next new data counts from this stamp.
 */
export function markLastLook(accountId, vm) {
  const id = accountId ? String(accountId) : null;
  if (!id) return false;
  const v = vm || peekFindingsVM(id);
  if (!v || v.read !== true) return false;
  if (v.accountId && String(v.accountId) !== id) return false;
  const day = _rosterClock(v);
  const generation = Number.isInteger(v.generation) ? v.generation : null;
  if (!day && generation === null) return false;
  return _writeStamp(id, { day: day || null, generation });
}

/**
 * endLook(accountId) → true when a held baseline was released. Call when the
 * owner leaves Today or switches artist: the next read counts from the stamp
 * the last `markLastLook` wrote.
 */
export function endLook(accountId) {
  const id = accountId ? String(accountId) : null;
  return id ? _baselines.delete(id) : false;
}

/** Test seam: forget the held baselines (storage is left alone). */
export function resetLastLookSession() {
  _baselines.clear();
}

/**
 * createLookWatcher(env) → `{ shown, wake, sleep, left, pending }`.
 *
 * The timing rule for the "seen" event, DOM-free (the Today screen injects the
 * page facts). `shown(accountId, vm?)` after the brief paints; `wake()` on
 * window focus / visibility; `sleep()` on blur / hide; `left(accountId)` on
 * leaving Today or switching artist. The stamp is written only when the brief
 * has stayed visible, with the window focused, for `env.delayMs` (default
 * LOOK_SEEN_MS) — checked again when the timer fires. Nothing here reads the
 * wall clock; the timer is the caller's.
 *
 * @param {object} env
 * @param {() => boolean} env.isVisible   document is visible
 * @param {() => boolean} env.isFocused   the window has focus
 * @param {(fn: Function, ms: number) => any} env.setTimer
 * @param {(t: any) => void} env.clearTimer
 * @param {number} [env.delayMs]
 */
export function createLookWatcher(env) {
  const e = env && typeof env === 'object' ? env : {};
  const visible = () => { try { return Boolean(e.isVisible && e.isVisible()); } catch (_) { return false; } };
  const focused = () => { try { return Boolean(e.isFocused && e.isFocused()); } catch (_) { return false; } };
  const delay = Number.isFinite(e.delayMs) && e.delayMs >= 0 ? e.delayMs : LOOK_SEEN_MS;
  let look = null; // { accountId, vm, seen }
  let timer = null;
  const cancel = () => {
    if (timer !== null && typeof e.clearTimer === 'function') e.clearTimer(timer);
    timer = null;
  };
  // A pending timer is KEPT: a re-paint of the same look (Today re-renders on
  // every state tick, e.g. scrape progress) must not restart the 2 seconds.
  // Losing visibility or focus cancels it (`sleep`); a new look replaces it.
  const arm = () => {
    if (timer !== null) return;
    if (!look || look.seen || !visible() || !focused() || typeof e.setTimer !== 'function') return;
    const current = look;
    timer = e.setTimer(() => {
      timer = null;
      if (look !== current || current.seen || !visible() || !focused()) return;
      current.seen = markLastLook(current.accountId, current.vm || null);
    }, delay);
  };
  return {
    shown(accountId, vm) {
      const id = accountId ? String(accountId) : null;
      if (!id) return;
      cancel();
      look = { accountId: id, vm: vm || null, seen: false };
      arm();
    },
    wake() { arm(); },
    sleep() { cancel(); },
    left(accountId) {
      const id = accountId ? String(accountId) : (look ? look.accountId : null);
      cancel();
      look = null;
      if (id) endLook(id);
    },
    /** Diagnostic: true while a look is waiting for its seen event. */
    pending() { return Boolean(look && !look.seen && timer !== null); },
  };
}

/**
 * _newsDay(f) → the day a row became news: its measured window's end, or —
 * for a rounded ladder crossing that a later reading CONFIRMED — the
 * confirming reading's day, when that is later. Before the confirming reading
 * the crossing was held back ('awaiting'), so it could not have been seen as
 * news at a look taken in between (2026-09-25 optimize-16 w0i, r5 verifier:
 * Elias's Amber Signal crossing, window end Aug 31, confirmed by the Sep 21
 * reading, read "Nothing new since you last looked" against a Sep 14 look).
 */
function _newsDay(f) {
  const end = f && f.window && f.window.end ? String(f.window.end).slice(0, 10) : null;
  const c = f && f.presentation && f.presentation.confirmation;
  const confirmed = c && c.state === 'confirmed' && typeof c.day === 'string' && c.day ? c.day.slice(0, 10) : null;
  return confirmed && (!end || confirmed > end) ? confirmed : end;
}

function _isNewSince(f, since) {
  if (!since) return true;
  const end = _newsDay(f);
  if (since.day && end && end > since.day) return true;
  if (since.generation !== null && Number.isInteger(f.firstSeenGeneration)
    && f.firstSeenGeneration > since.generation) return true;
  return !since.day && since.generation === null;
}

/**
 * passFamilies(vm) → `[{ n, t, label, sev, id, low, top, more, since }]` | null.
 *
 * A COUNT PER FAMILY of what is NEW for the reader — decision 1 (optimize-16
 * w0-5). Before, it counted the whole roster (Elias: 63 / 134 / 52 / 50 = all
 * 299 rows back to Dec 2024, suppressed rows included) under a subtitle that
 * promised "since your last visit". Now a row counts only when:
 *   · it is shown as news (not suppressed, not presented at log tier — which
 *     also drops capture gaps that another source already covers);
 *   · it is recent (the lane's 30-day rule; an open capture gap is current)
 *     and, for a rise, material (below the share floor it stays in Ask);
 *   · its window closed after the last-look stamp, or it first appeared in a
 *     later findings pass (`sinceLastLook`);
 * and each family counts DISTINCT SUBJECTS — one per song or account, and one
 * per capture LANE for gaps — so a song's platforms fold into one.
 * Families keep the order they first appear in the published roster.
 */
/**
 * _recentNews(p) → true when a row may be counted as news on Today at all:
 * shown (not suppressed, not log tier — which also drops capture gaps another
 * source covers), recent (the lane's 30-day rule; an open gap is current),
 * material when it is a rise (below the share floor it stays on record), and
 * not held back by rounding. A reading within one rounding step of a rung
 * (YouTube Music 992 → 1,000) is held until a later reading confirms it
 * (`presentation.confirmation`); a rise smaller than one step is not a rise.
 */
function _recentNews(p) {
  if (!_shown(p) || p.recent === false) return false;
  if (p.material === false) return false;
  if (p.rounded || p.reason === 'rounding-step') return false;
  return true;
}

export function passFamilies(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  const since = sinceLastLook(vm);
  const order = [];
  const byId = new Map();
  for (const f of rows) {
    const p = _pres(f, clock);
    if (!_recentNews(p)) continue;
    if (!_isNewSince(f, since)) continue;
    const id = f.detectorId || '(unaddressed)';
    if (!byId.has(id)) {
      const fam = familyOf(f.detectorId);
      byId.set(id, { label: fam.label, noun: fam.noun, sev: fam.sev, rows: [], subjects: new Set() });
      order.push(id);
    }
    const e = byId.get(id);
    const subject = p.subject || f.identityFp;
    if (e.subjects.has(subject)) continue;
    e.subjects.add(subject);
    e.rows.push(f);
  }
  const when = since ? since.label : '';
  return order.map((id) => {
    const e = byId.get(id);
    const n = e.rows.length;
    // The expanded list: the family's most RECENT findings by the close of
    // their own measured window, at most DIGEST_TOP_N, the rest as a count.
    const newest = e.rows.slice().sort((a, b) => {
      const x = _windowEndOf(a);
      const y = _windowEndOf(b);
      return x < y ? 1 : x > y ? -1 : 0;
    });
    const top = newest.slice(0, DIGEST_TOP_N).map((f) => findingSentence(f));
    return {
      n,
      t: n + ' ' + e.noun + (n === 1 ? '' : 's') + (when ? ' ' + when : ''),
      label: e.label,
      sev: e.sev,
      id,
      low: LOW_SIGNAL_FAMILIES.indexOf(id) !== -1,
      top,
      more: Math.max(0, n - top.length),
      since: since ? since.label : null,
    };
  });
}

/**
 * riserRows(vm, { all }) → `[{ t, now, base, mult, window, platform, tier,
 * share, shareText, material }]` | null.
 *
 * The cusum-quiet-gainer family. By DEFAULT (Today, Ask's suggestions) it is
 * what is actually growing: recent (the 30-day rule), not a YouTube Music
 * rounding step, and material — the rise adds at least the floor share of the
 * artist's weekly streams on that platform (`presentation.material`; an
 * unmeasurable share is absent and does not exclude). Ranked by that share,
 * one row per song. `{ all: true }` returns every rise in published order, so
 * the small ones stay findable (Ask › Browse).
 *
 * A row is emitted ONLY when both figures the two bars are drawn from were
 * measured — a missing measurement is absent, not zero.
 */
export function riserRows(vm, opts) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const all = Boolean(opts && opts.all);
  const clock = _rosterClock(vm);
  const out = [];
  for (let i = 0; i < rows.length; i += 1) {
    const f = rows[i];
    if (f.detectorId !== 'cusum-quiet-gainer') continue;
    const now = evidenceUnits(f, 'weeklyDeltaMicros');
    const base = evidenceUnits(f, 'baselineMedianMicros');
    if (now === null || base === null) continue;
    const p = _pres(f, clock);
    if (!all) {
      if (!_shown(p) || p.recent === false) continue;
      if (p.rounded || p.reason === 'rounding-step') continue;
      if (p.material === false) continue;
    }
    out.push({
      t: entityLabel(f.entity) || 'an unnamed entity',
      now,
      base,
      mult: _pacePhrase(f),
      window: f.window ? { start: String(f.window.start), end: String(f.window.end) } : null,
      platform: platformLabel(f.platform),
      tier: f.tier || null,
      share: p.sharePpm,
      shareText: p.shareText,
      material: p.material,
      _i: i,
      _subject: p.subject || f.entity || f.identityFp,
    });
  }
  let list = out;
  if (!all) {
    list = out.slice().sort((a, b) => {
      const x = a.share === null ? null : BigInt(a.share);
      const y = b.share === null ? null : BigInt(b.share);
      if (x !== null && y !== null && x !== y) return x > y ? -1 : 1;
      if (x !== null && y === null) return -1;
      if (x === null && y !== null) return 1;
      return a._i - b._i;
    });
    const seen = new Set();
    list = list.filter((r) => (seen.has(r._subject) ? false : (seen.add(r._subject), true)));
  }
  return list.map((r) => {
    const { _i, _subject, ...rest } = r;
    return rest;
  });
}

/**
 * The pace phrase, from the two measured micros terms and BigInt arithmetic.
 *
 * A ratio of two measurements is a reading, not an invention — but only when the
 * baseline is non-zero. A zero baseline has no multiple, so the phrase states the
 * baseline instead of dividing by it, and never prints "∞×" or a fabricated 0×.
 */
function _pacePhrase(f) {
  const nowM = evidenceMicros(f, 'weeklyDeltaMicros');
  const baseM = evidenceMicros(f, 'baselineMedianMicros');
  if (!nowM || !baseM) return 'no baseline multiple was measured';
  let now;
  let base;
  try { now = BigInt(nowM); base = BigInt(baseM); } catch (_) { return 'no baseline multiple was measured'; }
  if (base === 0n) return 'its baseline week is zero, so no multiple exists';
  // One decimal place, floored — a floored multiple never overstates the pace.
  const tenths = (now * 10n) / base;
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return '~' + whole.toString() + (frac === 0n ? '' : '.' + frac.toString()) + '× its baseline pace';
}

/**
 * crossings(vm) → `{ rows: [{ ttl, stampLabel, date, ageDays, ageLabel }], rule, provenance }` | null.
 *
 * The milestone-ladder family, limited to what was JUST passed: the same
 * 30-day rule as Alerts and Signals, measured on the artist's newest capture
 * (optimize-16 w0-5 — Milestones led with Aug 20/Aug 31 items on Sep 21/24
 * boards). `ttl` is the headline WITHOUT the window, because the card prints
 * the crossing date as its own stamp (the date appears once). A reading
 * within one rounding step of its rung (`presentation.rounded`, e.g. YouTube
 * Music 992 → 1,000) is left out: rounding cannot establish the rung was
 * passed (fix round, 2026-09-25). It stays in Signals as "reached about".
 */
export function crossings(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  const ladder = rows.filter((f) => f.detectorId === 'milestone-ladder');
  // "Just passed" is only said of a rung the readings establish: a rounded
  // crossing waits for a later reading (see _recentNews).
  const list = ladder.filter((f) => {
    const p = _pres(f, clock);
    return _shown(p) && p.recent !== false && !p.rounded && p.reason !== 'rounding-step';
  });
  // The one unconfirmed rounding step per rung is held back, not hidden: it is
  // returned apart, labelled, so the card can say "awaiting confirmation".
  const awaiting = ladder.filter((f) => {
    const p = _pres(f, clock);
    return _shown(p) && p.recent !== false && p.confirmation && p.confirmation.state === 'awaiting';
  });
  const platforms = [];
  for (const f of list) {
    const p = platformLabel(f.platform);
    if (p && platforms.indexOf(p) === -1) platforms.push(p);
  }
  return {
    rows: list.map((f) => {
      const p = _pres(f, clock);
      const age = p.ageDays !== null && p.ageDays !== undefined ? p.ageDays : _ageOf(f, clock);
      return {
        ttl: p.headline || findingSentence(f),
        stampLabel: f.window ? dspRaw(f.window.end) : '',
        date: f.window && f.window.end ? String(f.window.end).slice(0, 10) : null,
        ageDays: Number.isInteger(age) ? age : null,
        ageLabel: ageLabel(age),
      };
    }),
    awaiting: awaiting.map((f) => {
      const p = _pres(f, clock);
      return {
        ttl: p.headline || findingSentence(f),
        stampLabel: f.window ? dspRaw(f.window.end) : '',
        date: f.window && f.window.end ? String(f.window.end).slice(0, 10) : null,
      };
    }),
    // Every crossing the pass published (the "On record" list), never filtered.
    onRecord: ladder.length,
    rule: 'A crossing is recorded when two consecutive captures straddle a rung of the published '
      + 'threshold ladder; the finding is dated to the later capture, which is the first one at or '
      + 'above the rung. Only crossings from the last ' + NOTIFY_MAX_AGE_DAYS + ' days of captures are listed. '
      + 'YouTube Music rounds its counts (nearest 100 from 1,000, nearest 1,000 from 10,000), so a reading '
      + 'within one rounding step of a rung is listed once ' + ROUNDED_CROSSING_RULE + '; '
      + 'until then it is awaiting confirmation.',
    provenance: platforms.length
      ? 'The compared captures came from ' + platforms.join(', ')
      : 'No platform is recorded on these crossings',
  };
}

/**
 * captureLaneRows(vm) → `[{ key, platform, metric, songs, openSongs, lastDay,
 * covered, newestDay, sentence }]` | null.
 *
 * Capture gaps as LANE facts (optimize-16 w0-5, today-capture-gaps-false).
 * The staleness detector works per song × platform, so one stopped CSV-import
 * lane printed as "52 capture gaps". Here the rows fold per (platform, metric)
 * lane, and a lane whose songs all have newer captures from another source is
 * marked `covered` — "Spotify stream totals from CSV imports and manual
 * entries stopped after Jun 16 2026 (N songs); rolling 28-day captures continue
 * through Sep 20 2026" — rather than a gap in the data. The continuing basis
 * is named because it differs: the detector reads running totals only.
 * Suppressed rows are left out.
 */
export function captureLaneRows(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  const order = [];
  const lanes = new Map();
  for (const f of rows) {
    if (f.detectorId !== 'relative-staleness' || !f.platform) continue;
    const p = _pres(f, clock);
    if (p.reason === 'suppressed') continue;
    const kind = f.metric === 'monthly_listeners' ? 'monthly listeners' : 'streams';
    const key = p.subject || ('lane:' + f.platform);
    if (!lanes.has(key)) {
      lanes.set(key, {
        key, platform: platformLabel(f.platform), metric: kind,
        entities: new Set(), open: [], lastDay: null, openLast: null, newestDay: null, sources: [], bases: [],
      });
      order.push(key);
    }
    const L = lanes.get(key);
    if (f.entity) L.entities.add(f.entity);
    const lane = p.lane;
    if (lane && lane.covered && lane.newestBasis && L.bases.indexOf(lane.newestBasis) === -1) L.bases.push(lane.newestBasis);
    const last = (lane && lane.lastDay) || (f.window ? String(f.window.start).slice(0, 10) : null);
    if (last && (L.lastDay === null || last > L.lastDay)) L.lastDay = last;
    const src = lane && lane.lastSource ? lane.lastSource : null;
    if (src && L.sources.indexOf(src) === -1) L.sources.push(src);
    if (lane && lane.covered) {
      if (lane.newestDay && (L.newestDay === null || lane.newestDay > L.newestDay)) L.newestDay = lane.newestDay;
    } else {
      if (f.entity && L.open.indexOf(f.entity) === -1) L.open.push(f.entity);
      if (last && (L.openLast === null || last > L.openLast)) L.openLast = last;
    }
  }
  // The source the stopped lane last wrote from, in plain words. Unknown
  // sources are named as such, never guessed.
  const SOURCE_WORDS = { imported: 'CSV imports', manual: 'manual entries', passive: 'passive captures', api: 'API captures' };
  const laneName = (L) => {
    const words = L.sources.map((x) => SOURCE_WORDS[x] || x);
    return words.length ? words.join(' and ') : 'an earlier capture source';
  };
  // The BASIS of the captures that continue. The staleness detector reads
  // cumulative readings only, so a lane is "covered" by captures on another
  // basis — a rolling 28- or 365-day window. Saying just "newer captures
  // continue" contradicted itself when the same source wrote both (fix round,
  // 2026-09-25: Elias's Pandora passive cumulative rows stopped Jun 22; passive
  // l365 rows run to Sep 20).
  const continuing = (L) => (L.bases.length ? L.bases.join(' and ') + ' captures' : 'captures on another basis');
  const names = (list) => (list.length <= 3
    ? list.map((e) => '“' + (entityLabel(e) || e) + '”').join(', ')
    : list.length + ' songs');
  return order.map((key) => {
    const L = lanes.get(key);
    const n = L.entities.size;
    const coveredN = n - L.open.length;
    const covered = L.open.length === 0;
    // The detector's own basis, in plain words: a running total for streams.
    const totals = L.metric === 'monthly listeners' ? 'monthly-listener readings' : 'stream totals';
    const count = n > 1 ? ' (' + n + ' songs)' : '';
    let sentence;
    if (covered) {
      sentence = L.platform + ' ' + totals + ' from ' + laneName(L) + ' stopped' + (L.lastDay ? ' after ' + dspRaw(L.lastDay) : '')
        + count + '; ' + continuing(L) + ' continue' + (L.newestDay ? ' through ' + dspRaw(L.newestDay) : '');
    } else if (coveredN > 0) {
      sentence = L.platform + ' ' + totals + ' from ' + laneName(L) + ' stopped' + (L.lastDay ? ' after ' + dspRaw(L.lastDay) : '')
        + count + '; ' + continuing(L) + ' continue for ' + coveredN + ', none since '
        + (L.openLast ? dspRaw(L.openLast) : 'the import') + ' for ' + names(L.open);
    } else {
      sentence = L.platform + ': no new ' + L.metric + ' capture' + (L.lastDay ? ' since ' + dspRaw(L.lastDay) : '') + count;
    }
    return {
      key,
      platform: L.platform,
      metric: L.metric,
      songs: n,
      openSongs: L.open.length,
      lastDay: L.lastDay,
      covered,
      newestDay: L.newestDay,
      sentence,
    };
  });
}

// ── EMPTY STATES AND "ON RECORD" (repair round r5, 2026-09-25) ────────────
//
// passFamilies / riserRows / crossings used to return everything the pass
// published; since w0-5 they return only what is new, recent and material. An
// empty FILTERED list is therefore not "the pass found nothing" — on the clone
// Elias has 299 findings on record while all three lists are empty — and the
// Today cards were printing exactly that. Two shapers keep the difference:
//
//   findingsState(vm, which) names WHICH empty it is:
//     'listed'          the filtered list has rows
//     'none-published'  nothing of this kind is on record (then passRan says
//                       whether a pass ran at all)
//     'none-new'        recent, material findings exist, none newer than the
//                       last look (digest only — the other two have no stamp)
//     'none-recent'     findings are on record, none recent or material
//   onRecordRows(vm, which) is the FULL published list for that card — the
//     "On record" door — so nothing that was reachable becomes unreachable.
//     Each row says why it is not on Today's face, in plain words.

/** The empty kinds `findingsState()` returns. */
export const FINDINGS_STATES = Object.freeze({
  LISTED: 'listed',
  NONE_PUBLISHED: 'none-published',
  NONE_NEW: 'none-new',
  NONE_RECENT: 'none-recent',
});

const _WHICH = Object.freeze({
  digest: () => true,
  risers: (f) => f.detectorId === 'cusum-quiet-gainer',
  crossings: (f) => f.detectorId === 'milestone-ladder',
});

function _whichRows(vm, which) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const keep = _WHICH[which] || _WHICH.digest;
  return rows.filter((f) => keep(f));
}

/**
 * findingsState(vm, which) → `{ kind, which, shown, onRecord, recent,
 * recentFindings, openGaps, awaiting, off, since }` | null (no reading).
 *
 *   which     'digest' | 'risers' | 'crossings'
 *   shown     how many the card's filtered list holds (digest: distinct subjects)
 *   onRecord  how many the pass published of that kind (the full list's length)
 *   recent    how many are recent and material (before the last-look filter),
 *             counted in the CARD'S OWN UNIT — for the digest, once per song,
 *             account or capture lane, exactly as the digest counts; for the
 *             other two, one per listed row
 *   recentFindings  digest only: the part of `recent` whose measured window
 *             closed within the last 30 days of captures
 *   openGaps  digest only: the part of `recent` that is capture gaps still
 *             OPEN (one per capture lane). An open gap is current, but it is
 *             not "from the last 30 days" — its window may have closed in June
 *             (fix round, 2026-09-25: Elias's 16 open gap rows ended Jun 16/23
 *             and were printed as "18 findings from the last 30 days").
 *   awaiting  crossings only: recent rounded crossings awaiting confirmation
 *   off       `{ code: n }` — the on-record rows NOT on Today's face, by the
 *             reason `offFaceBreakdown` words (older, awaiting, rounding,
 *             small, suppressed, covered, log). Empty-state copy is built from
 *             these counts, so it never claims "all older" when some were
 *             left out for another reason.
 *   since     digest only: the last-look label the count is measured from
 */
export function findingsState(vm, which) {
  const w = _WHICH[which] ? which : 'digest';
  const rows = _whichRows(vm, w);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  let shown = 0;
  let since = null;
  let awaiting = 0;
  if (w === 'digest') {
    const fams = passFamilies(vm) || [];
    shown = fams.reduce((a, f) => a + f.n, 0);
    const s = sinceLastLook(vm);
    since = s ? s.label : null;
  } else if (w === 'risers') {
    shown = (riserRows(vm) || []).length;
  } else {
    const c = crossings(vm);
    shown = c ? c.rows.length : 0;
    awaiting = c ? c.awaiting.length : 0;
  }
  const off = {};
  const findingSubjects = new Set();
  const gapLanes = new Set();
  let recentRows = 0;
  for (const f of rows) {
    const p = _pres(f, clock);
    if (_recentNews(p)) {
      recentRows += 1;
      // The digest's unit: one per detector family and subject (passFamilies).
      const key = (f.detectorId || '(unaddressed)') + '|' + (p.subject || f.identityFp);
      if (f.detectorId === 'relative-staleness') gapLanes.add(key);
      else findingSubjects.add(key);
      continue;
    }
    const code = _offFaceCode(p);
    if (code) off[code] = (off[code] || 0) + 1;
  }
  const recent = w === 'digest' ? findingSubjects.size + gapLanes.size : recentRows;
  let kind;
  if (shown > 0) kind = FINDINGS_STATES.LISTED;
  else if (!rows.length) kind = FINDINGS_STATES.NONE_PUBLISHED;
  else if (w === 'digest' && recent > 0) kind = FINDINGS_STATES.NONE_NEW;
  else kind = FINDINGS_STATES.NONE_RECENT;
  return {
    kind,
    which: w,
    shown,
    onRecord: rows.length,
    recent,
    recentFindings: w === 'digest' ? findingSubjects.size : null,
    openGaps: w === 'digest' ? gapLanes.size : null,
    awaiting,
    off,
    since,
  };
}

/**
 * ROUNDED_CROSSING_RULE — the confirmation rule for a rounded ladder crossing,
 * worded EXACTLY as electron/v2/read-models/presentation/findings.js
 * `confirmation()` applies it: some later reading is at least one rounding
 * step (the step that applies to THAT reading) above the rung, and no later
 * reading falls back under the rung. A later reading equal to the rung does
 * not confirm it — a rounded "1,000" may be 950. Every place that states the
 * rule prints this string (2026-09-25 optimize-16 w0i, r5 verifier: the copy
 * said an equal later reading was enough, which the code does not do).
 */
export const ROUNDED_CROSSING_RULE = 'a later reading is at least one rounding step above the rung '
  + '(a reading at the rung itself may have been rounded up to it) and no later reading falls back under it';

/** The materiality floor, in words (presentation/findings.js MATERIALITY_FLOOR_PPM = 10%). */
const MATERIAL_FLOOR_TEXT = '10%';

// Why a published row is not on Today's face: a code, and its plain words.
const _OFF_WORDS = Object.freeze({
  older: 'older than ' + NOTIFY_MAX_AGE_DAYS + ' days of captures',
  awaiting: 'awaiting confirmation from a later reading',
  rounding: 'smaller than one rounding step',
  small: 'too small to matter',
  suppressed: 'suppressed',
  covered: 'covered by another source that still captures',
  log: 'kept in the log',
});
const _OFF_ORDER = Object.freeze(['older', 'awaiting', 'rounding', 'small', 'covered', 'suppressed', 'log']);

function _offFaceCode(p) {
  if (p.reason === 'suppressed') return 'suppressed';
  if (p.reason === 'covered-by-another-lane') return 'covered';
  if (p.recent === false) return 'older';
  if (p.confirmation && p.confirmation.state === 'awaiting') return 'awaiting';
  if (p.rounded || p.reason === 'rounding-step') return 'rounding';
  if (p.material === false) return 'small';
  if (p.tier === 'log') return 'log';
  return null;
}

/**
 * offFaceBreakdown(state) → "132 older than 30 days of captures and 2 kept in
 * the log" | '' — the on-record rows a card does not list, counted per reason
 * from `findingsState(...).off`. Every count is a count of published rows.
 */
export function offFaceBreakdown(state) {
  const off = state && state.off && typeof state.off === 'object' ? state.off : {};
  const parts = _OFF_ORDER.filter((k) => Number.isInteger(off[k]) && off[k] > 0)
    .map((k) => off[k] + ' ' + _OFF_WORDS[k]);
  if (parts.length <= 1) return parts.join('');
  return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

/** Why a published row is not on Today's face, in plain words; null when it may be. */
function _offFaceWhy(f, p) {
  const code = _offFaceCode(p);
  if (!code) return null;
  if (code === 'covered') return 'another source still captures this';
  // The row's own sentence already states its share ("an extra 2% of the
  // artist's weekly … streams"); the reason names the bar it falls under.
  if (code === 'small' && p.shareText) return 'under the ' + MATERIAL_FLOOR_TEXT + ' of weekly streams Today lists';
  return _OFF_WORDS[code];
}

/**
 * onRecordRows(vm, which) → `[{ ttl, date, stampLabel, family, familyId, why }]` | null.
 *
 * Every finding of that kind the pass published (hollow pre-fix rises aside,
 * as everywhere in this file), newest window first. `ttl` is the headline
 * without its window (the date rides in `stampLabel`); `why` is null for a row
 * that Today may list, else the plain reason it is not on the face.
 */
export function onRecordRows(vm, which) {
  const rows = _whichRows(vm, which);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  return rows
    .map((f, i) => ({ f, i, p: _pres(f, clock) }))
    .sort((a, b) => {
      const x = _windowEndOf(a.f);
      const y = _windowEndOf(b.f);
      if (x !== y) return x < y ? 1 : -1;
      return a.i - b.i;
    })
    .map(({ f, p }) => ({
      ttl: p.headline || findingSentence(f),
      date: f.window && f.window.end ? String(f.window.end).slice(0, 10) : null,
      stampLabel: f.window ? dspRaw(f.window.end) : '',
      family: familyOf(f.detectorId).noun,
      familyId: f.detectorId || '(unaddressed)',
      why: _offFaceWhy(f, p),
    }));
}

/**
 * onRecordFamilies(vm) → `[{ id, label, n }]` | null — the digest's "On
 * record" door: every published finding, counted per family in the pass's
 * own order (what the digest counted before w0-5).
 */
export function onRecordFamilies(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const order = [];
  const byId = new Map();
  for (const f of rows) {
    const id = f.detectorId || '(unaddressed)';
    if (!byId.has(id)) { byId.set(id, { id, label: familyOf(f.detectorId).label, n: 0 }); order.push(id); }
    byId.get(id).n += 1;
  }
  return order.map((id) => byId.get(id));
}

/**
 * worthKnowingRows(vm) → `[{ subject, ttl, date, tier, detectorId, platforms }]` | null.
 *
 * The one deduplicated feed (today-findings-redundancy): shown findings from
 * the last 30 days of captures, one line per SUBJECT (a song's platforms fold
 * into its first line, and `platforms` names them all), notify before badge,
 * newest window first within a tier. Capture gaps are left to
 * `captureLaneRows`, which states them per lane.
 */
export function worthKnowingRows(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  const bySubject = new Map();
  const list = [];
  for (const f of rows) {
    if (f.detectorId === 'relative-staleness') continue;
    const p = _pres(f, clock);
    if (!_shown(p) || p.recent !== true || p.material === false) continue;
    const subject = p.subject || f.entity || f.identityFp;
    const plat = platformLabel(f.platform);
    if (bySubject.has(subject)) {
      const it = bySubject.get(subject);
      if (plat && it.platforms.indexOf(plat) === -1) it.platforms.push(plat);
      continue;
    }
    const it = {
      subject,
      label: entityLabel(f.entity),
      ttl: findingSentence(f),
      date: f.window ? String(f.window.end).slice(0, 10) : null,
      tier: p.bell ? 'notify' : (p.tier || null),
      detectorId: f.detectorId,
      platforms: plat ? [plat] : [],
    };
    bySubject.set(subject, it);
    list.push(it);
  }
  const rank = (t) => (t === 'notify' ? 0 : t === 'badge' ? 1 : 2);
  return list.sort((a, b) => {
    if (rank(a.tier) !== rank(b.tier)) return rank(a.tier) - rank(b.tier);
    const x = a.date || '';
    const y = b.date || '';
    return x < y ? 1 : x > y ? -1 : 0;
  });
}

/**
 * matchupSet(vm) → `{ title, kicker, note, of, rows:[{k,lbl,w}] }` | null.
 *
 * THE DENOMINATOR IS A MATCHED-SET COMPOSITION, and that is the whole reason
 * this shaper is more than a filter. `of` is not a platform total and not a
 * capture total — it is the SUM OF THE MATCHED SIDES, built here by joining the
 * roster's own rows: one entity that carries a current finding on TWO OR MORE
 * platforms, each side contributing the value ITS finding measured. Each bar is
 * therefore that side's share of the matched set, and printing `w/of` on the row
 * makes the share auditable rather than merely drawn.
 *
 * A side with no measured value is EXCLUDED from both the bars and the
 * denominator — including it at zero would shrink every other side's share on
 * the strength of a measurement nobody took. Fewer than two surviving sides is
 * not a matchup and returns `null`; the widget then prints its own typed state.
 *
 * The FIRST qualifying entity in published roster order wins. Picking "the
 * biggest" would be a re-rank, which this file does not do.
 */
export function matchupSet(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;

  const order = [];
  const byEntity = new Map();
  const clock = _rosterClock(vm);
  for (const f of rows) {
    if (!f.entity || !f.platform) continue;
    // optimize-16 w0-5: a suppressed row, or a capture gap another source
    // already covers (its lastValue is a months-old import reading), is not
    // a side of a matchup.
    if (!_shown(_pres(f, clock))) continue;
    const w = _matchupValue(f);
    if (w === null) continue;
    if (!byEntity.has(f.entity)) { byEntity.set(f.entity, new Map()); order.push(f.entity); }
    const sides = byEntity.get(f.entity);
    // One side per platform: the first finding in published order speaks for it,
    // so two findings on one platform never double-count into the denominator.
    if (!sides.has(f.platform)) sides.set(f.platform, { k: f.platform, lbl: platformLabel(f.platform) || f.platform, w });
  }

  for (const entity of order) {
    const sides = Array.from(byEntity.get(entity).values());
    if (sides.length < 2) continue;
    const of = sides.reduce((a, s) => a + s.w, 0);
    if (!(of > 0)) continue; // a zero matched set draws no bars and states no share
    const top = sides.slice().sort((a, b) => b.w - a.w)[0];
    const level = sides.filter((s) => s.w === top.w).length > 1;
    const who = entityLabel(entity) || entity;
    const what = metricLabel(_metricFor(rows, entity)) || 'measured value';
    return {
      title: level
        ? '“' + who + '” is level across ' + sides.length + ' matched platforms'
        : '“' + who + '” holds more of its matched total on ' + top.lbl,
      kicker: sides.length + ' platforms matched · ' + what,
      note: 'THE DENOMINATOR IS THE MATCHED SET, not a platform total and not a capture total: '
        + fmtCount(of) + ' is the sum of the ' + sides.length + ' sides that carry a '
        + 'measured value for “' + who + '” in this pass (' + sides.map((s) => s.lbl).join(', ') + '). '
        + 'A side with no measured value is left out of both the bars and the denominator rather than '
        + 'entered as a zero, so every share printed here is a fraction of what was actually measured.',
      of,
      // Published roster order, never re-ranked.
      rows: sides,
    };
  }
  return null;
}

function _metricFor(rows, entity) {
  for (const f of rows) if (f.entity === entity && f.metric) return f.metric;
  return null;
}

/**
 * The figure a matched side contributes. The two detectors that measure a LEVEL
 * (rather than a rate or a gap) are the only ones that can: a rate and a
 * count-of-days are not commensurable with a stream count and summing them would
 * make the denominator meaningless.
 */
function _matchupValue(f) {
  if (f.detectorId === 'milestone-ladder') return evidenceUnits(f, 'currentValueMicros');
  if (f.detectorId === 'relative-staleness') return evidenceUnits(f, 'lastValueMicros');
  return null;
}

/**
 * errorFindings(vm) → `[{ label, entity, gapDays }]` | null — the alarm rail's
 * contract (screens/today/alarm-rail.js `F.error`).
 *
 * The rail's guard exists to catch an ERROR-SEVERITY finding that no placed
 * widget is showing, so this is the presented notify tier filtered to
 * `severityOf() === 'error'`. `gapDays` is present only where a silence was
 * measured; `null` there means "not a gap finding", never "zero days".
 */
export function errorFindings(vm) {
  const rows = _rows(vm);
  if (rows === null) return null;
  const clock = _rosterClock(vm);
  return rows
    .filter((f) => _pres(f, clock).bell && severityOf(f) === 'error')
    .map((f) => ({
      label: entityLabel(f.entity),
      entity: f.entity,
      gapDays: evidenceUnits(f, 'observedGapDays'),
    }));
}

/**
 * passRanOf(vm) → true | false | null — migration 053's durable fact, read.
 *
 * THE ONE PLACE THE THREE-VALUED READ IS SPELLED. Five Today widgets need it
 * (digest, notify-findings, badge-findings, quiet-gainers, milestones) and four
 * of them used to infer it from `!rows.length` instead — which is precisely the
 * inference 053 exists to abolish, because an empty roster is what BOTH "a pass
 * ran and seated nothing" and "no pass has ever run" look like.
 *
 *   true   a publication is on record for this account
 *   false  none is (never evaluated, or evaluated before 053, which does not
 *          backfill an instant it does not know)
 *   null   the roster was NOT READ, or the producer predates 053 — nothing may
 *          be claimed either way. Never coerced to false.
 *
 * `read:false` is its own state and never reaches this: an unread VM carries
 * `passRan: null`, which is the absence of a claim rather than a claim of
 * absence.
 */
export function passRanOf(vm) {
  return (vm && typeof vm.passRan === 'boolean') ? vm.passRan : null;
}

/**
 * findingsRootShort(vm) → the first 8 characters of THIS DEVICE's findings root,
 * or null.
 *
 * It is a LOCAL value and nothing more. Two devices agreeing is a comparison,
 * and this app publishes no peer root to compare against (R29(b)'s
 * `roster_record` sync is a later unit), so a caller may print this as "what
 * this device computed" and may NOT print it as a match or a mismatch.
 */
export function findingsRootShort(vm) {
  if (!vm || vm.read !== true || !vm.findingsRoot) return null;
  return String(vm.findingsRoot).slice(0, 8);
}
