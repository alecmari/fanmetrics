'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// CaptureRun — one in-app collection run for one platform (release 3.6).
//
// Pure Node (no Electron imports) so tests run offline. Owned by
// capture-host.js, which feeds it:
//   • network response events from cdp-observer  → handleResponse(evt)
//   • passive DOM-poll results (pitching only)   → handleDom(result)
// and reads:
//   • getStatus()  — the status DTO pushed to the companion panel + renderer
//   • buildPayload() — the sync-import-ready payload (source_origin='passive')
//
// Checklist state is delegated to the existing pure CaptureSession +
// checklist-spec from electron/internal-tier/observer (WU-A2): roles satisfied
// by shaper observations check items off; % = done items / total items.
// ─────────────────────────────────────────────────────────────────────────────

const { CaptureSession, ROLE_SATISFIED, ROLE_PARTIAL, ROLE_BLOCKED } = require('../internal-tier/observer/capture-session');
const { getSpec } = require('../internal-tier/observer/checklist-spec');
const { needsOf, unmetNeeds, countSave } = require('../internal-tier/observer/part-needs');
const { getShaper } = require('./shapers');
const { PLATFORMS, SOURCE_ORIGIN_PASSIVE } = require('./contract');
// Called through the module object (runQuality.buildRunQuality) so a test can
// make it throw and prove a failed quality record never blocks an import.
const runQuality = require('./run-quality');
const partFeeds = require('../internal-tier/observer/part-feeds');
const log = require('electron-log');

/**
 * How many parts a Save holds, and the words for it. The count is part-needs
 * countSave (the one count, shared with the observer's saveCount and the
 * stored record's tally): parts 'got' or 'some' out of the parts the site
 * offers, leaving out parts this run did not ask for (notAsked).
 *
 * @param {{ state: string, notAsked?: boolean }[]} parts  getStatus().parts
 * @returns {{ parts: number, total: number, label: string }}
 */
function saveSummary(parts) {
  const { parts: saved, total } = countSave(parts);
  let label;
  if (total === 1 && saved === 1) label = 'Save 1 part';
  else if (total > 0 && saved === total) label = `Save all ${total} parts`;
  else label = `Save ${saved} of ${total} part${total === 1 ? '' : 's'}`;
  return { parts: saved, total, label };
}

// 1.9 C7: after midnight an open run takes no new parts (it only ever collects
// less). The status carries the flag and this line; the panel draws nothing
// yet (ruling R6).
const DAY_CLOSED_MESSAGE = 'This run started yesterday. Save it or discard it; start a new one for today.';

// 1.9 C7 / R57: shaper-state keys a held run leaves out because the open run
// keeps them for nothing the app reads (rebuilt empty on load from
// createState). spotify `aevInfoData`: the raw /info answer body, kept "for
// now; shape TBD" and read by nothing (not the payload, not the status).
const HELD_STATE_OMIT = Object.freeze({ spotify: Object.freeze(['aevInfoData']) });
// 1.9 C7 (R63): state keys a shaper adds while it runs (not made by
// createState). A held file's state may hold these and createState's keys only.
const HELD_STATE_EXTRA = Object.freeze({ spotify: Object.freeze(['genderByAgeWindow']) });
// 1.9 C7 (R74): list entries whose `url` nothing reads (spotify.js pushes
// { url, parsed } at :603 and :717; buildPayload reads only `parsed`, at
// :1031 and :1049-1056). The held file keeps each entry without its url.
const HELD_STATE_DROP_URL = Object.freeze({ spotify: Object.freeze(['streamSourceCandidates', 'nextDataCandidates']) });
/** R76: the latest of the given instants (ISO strings or ms; unreadable ones ignored), as ISO. */
function _laterIso(...vals) {
  let best = -Infinity;
  for (const v of vals) {
    const ms = typeof v === 'number' ? v : (typeof v === 'string' ? Date.parse(v) : NaN);
    if (Number.isFinite(ms) && ms > best) best = ms;
  }
  return new Date(Number.isFinite(best) ? best : Date.now()).toISOString();
}

function _withoutUrl(list) {
  if (!Array.isArray(list)) return list;
  return list.map((e) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return e;
    const { url: _url, ...rest } = e;
    return rest;
  });
}

/** 'YYYY-MM-DD' in the Mac's time zone. */
function _localDay(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Run `fn` with the wall clock read as `ms` (1.9 C7, a save from a held run).
 * Several shapers stamp a payload with the clock (Amazon and Pandora date it
 * "yesterday", Apple falls back to "today"), so a held run saved on a later
 * day would otherwise be dated by the save, not the capture. Synchronous: the
 * swap lasts for the one shaper.buildPayload call and is undone in finally.
 */
function _atWallClock(ms, fn) {
  if (!Number.isFinite(ms)) return fn();
  const RealDate = global.Date;
  class AsOf extends RealDate {
    constructor(...args) { if (args.length === 0) super(ms); else super(...args); }
    static now() { return ms; }
  }
  global.Date = AsOf;
  try { return fn(); } finally { global.Date = RealDate; }
}

class CaptureRun {
  /**
   * @param {string} platformKey
   * @param {{ accountId: string, runId: string, clock?: () => number }} opts
   *   clock: the wall clock in ms (1.9 C7; default Date.now). It stamps
   *   startedAt / updatedAt and closes the run's day at local midnight.
   */
  constructor(platformKey, { accountId, runId, clock } = {}) {
    const key = String(platformKey || '').toLowerCase();
    const shaper = getShaper(key);
    if (!shaper) throw new Error(`No capture shaper for platform "${platformKey}"`);
    const spec = getSpec(key);
    if (!spec) throw new Error(`No checklist spec for platform "${platformKey}"`);

    this.platform = key;
    this.kind = shaper.kind;
    this.accountId = accountId || null;
    this.runId = runId || null;
    this._clock = typeof clock === 'function' ? clock : () => Date.now();
    this.startedAt = new Date(this._clock()).toISOString();

    this._shaper = shaper;
    this._spec = spec;
    this._session = new CaptureSession(key, accountId);
    this._state = shaper.createState();
    this._capturedCount = 0;      // matched network responses
    this._domReadCount = 0;       // DOM polls that yielded data
    this._shaperErrors = 0;       // CAP-4: shaper exceptions (logged, surfaced in status)
    this._listeners = new Set();
    this._lifecycle = 'running';  // 'running' | 'imported' | 'closed'
    this._importResult = null;
    // Degradation signals reported by shapers / the observer (spec §3 CAP-9/10).
    // Role-derived reasons (partial-roles, denominator-unknown) are recomputed
    // from checklist state on every read; these are the ones only the producer
    // can know.
    this._degradedReasons = new Set();
    this._degradedDetail = {};
    this._wsFrames = 0;         // frames handed to the shaper
    this._wsFrameErrors = 0;    // frames the shaper threw on
    // CAP-DTO: "as of HH:MM" needs a LAST-CHANGE stamp, not a fresh clock read
    // at render time. Every state change funnels through _emit(), so stamping
    // there gives the panel an honest "this is when the numbers last moved".
    // No new observation: it is a clock read on an event that already happened.
    this._updatedAt = this.startedAt;
    // CAP-DTO: the satisfy DESCRIPTOR already declared by the checklist spec,
    // indexed by role so getStatus() can pass it through. Read-only mirror of
    // spec data the run already loaded — nothing is observed or computed anew.
    this._satisfyByRole = new Map();
    // 1.9 C Task 10: role -> days until a slow part that is not due is asked
    // for again. Empty until setSlowPartHistory(); a held run never has it.
    this._dueInDays = new Map();
    for (const item of (spec.items || [])) {
      const sat = (item && item.satisfy && typeof item.satisfy === 'object') ? item.satisfy : null;
      const kind = (sat && sat.kind) || 'presence';
      let parts = null;
      if (kind === 'windows' && Array.isArray(sat.windows)) parts = sat.windows.map(String);
      else if (kind === 'all-of' && Array.isArray(sat.parts)) parts = sat.parts.map(String);
      this._satisfyByRole.set(item.role, {
        kind,
        parts,
        denominatorFrom: (sat && sat.denominatorFrom) || null,
      });
    }
  }

  /**
   * 1.9 C7: true once the run has taken anything (an answer, a page read, a
   * frame, a checked part). A run with nothing in it is never held.
   */
  hasCaptured() {
    if (this._capturedCount > 0 || this._domReadCount > 0 || this._wsFrames > 0) return true;
    const snap = this._session.snapshot();
    return snap.fragments.size > 0 || snap.coverage.size > 0;
  }

  /** 'YYYY-MM-DD' in the Mac's time zone when the run started (1.9 C7). */
  get localDay() { return _localDay(Date.parse(this.startedAt)); }

  /**
   * 1.9 C7: true once the Mac's local day has moved on from the day the run
   * started. From then on the run takes no new parts; it can still be saved
   * or discarded. R81: a clock that steps back (a "today" before the run's
   * start day) never closes the run's day.
   */
  isDayClosed() {
    const today = _localDay(this._clock());
    const started = this.localDay;
    // 'YYYY-MM-DD' strings order as the days do.
    return !!(today && started && today > started);
  }

  /**
   * Record a degradation reason the run cannot derive itself (shaper-reported
   * unknown windows, observer frame caps, unclassified WS collections).
   * @param {string} reason  one of the §3 reason tokens
   * @param {object} [detail]
   */
  noteDegraded(reason, detail) {
    if (!reason) return;
    this._degradedReasons.add(String(reason));
    if (detail && typeof detail === 'object') {
      const key = String(reason);
      this._degradedDetail[key] = { ...(this._degradedDetail[key] || {}), ...detail };
    }
    this._emit();
  }

  /**
   * 1.9 C Task 10: tell the run how old each slow part's last good capture is
   * (capture-history-context.js slowParts). A slow part that is not due
   * (part-feeds.js isAskedFor) is optional on this run: Save does not wait
   * for it and the stored record does not count it as a gap. A part with no
   * known age is asked for, as before.
   *
   * @param {Object<string, number|null>|null} ages  role -> lastGoodDaysAgo
   */
  setSlowPartHistory(ages) {
    const known = ages && typeof ages === 'object' ? ages : {};
    const notDue = [];
    this._dueInDays = new Map();
    for (const item of partFeeds.slowParts(this.platform)) {
      const lastGoodDaysAgo = Object.prototype.hasOwnProperty.call(known, item.role) ? known[item.role] : null;
      if (partFeeds.isAskedFor(item, { lastGoodDaysAgo })) continue;
      notDue.push(item.role);
      this._dueInDays.set(item.role, partFeeds.dueInDays(item, { lastGoodDaysAgo }));
    }
    this._session.setNotDue(notDue);
    this._emit();
  }

  // ── Event intake ────────────────────────────────────────────────────────────

  /**
   * Feed one decoded network response. evt = { url, method?, json, postData? }.
   * @returns {boolean} true when the event matched this platform's shapers.
   */
  handleResponse(evt) {
    if (this._lifecycle !== 'running' || this.isDayClosed()) return false;
    let res = null;
    try {
      res = this._shaper.shape(evt, this._state);
    } catch (err) {
      // CAP-4: a shaper throw was silently swallowed, so parse failures left no
      // trace — the panel showed "0 captured" with no clue why. Log + count.
      this._shaperErrors++;
      log.warn(`[capture] ${this.platform} shaper.shape threw (#${this._shaperErrors}):`, err && err.message);
      return false;
    }
    if (!res) return false;
    this._capturedCount++;
    this._applyResult(res);
    return true;
  }

  /**
   * Feed one PASSIVE inbound WebSocket frame (spec §5). The observer has already
   * enforced the size and per-socket caps; this is the shaper hand-off, wrapped
   * in the same try/catch + shaperErrors counter as handleResponse.
   *
   * Raw frame text NEVER leaves this method: it goes to the shaper and nowhere
   * else — not to the log, not to disk, not into the status DTO.
   *
   * @param {string} frameText
   * @returns {boolean} true when the frame advanced state.
   */
  handleWsFrame(frameText) {
    if (this._lifecycle !== 'running' || this.isDayClosed()) return false;
    if (typeof this._shaper.wsFrame !== 'function') return false;
    if (typeof frameText !== 'string' || frameText.length === 0) return false;
    this._wsFrames++;
    let res = null;
    try {
      res = this._shaper.wsFrame(frameText, this._state);
    } catch (err) {
      this._shaperErrors++;
      this._wsFrameErrors++;
      // err.message only — a frame body must never reach the log.
      log.warn(`[capture] ${this.platform} shaper.wsFrame threw (#${this._shaperErrors}):`, err && err.message);
      return false;
    }
    if (!res) return false;
    this._applyResult(res);
    return true;
  }

  /**
   * Feed one passive DOM-poll result (pitching platforms).
   * @returns {boolean} true when the result advanced the state.
   */
  handleDom(result) {
    if (this._lifecycle !== 'running' || this.isDayClosed()) return false;
    if (typeof this._shaper.shapeDom !== 'function') return false;
    let res = null;
    try {
      res = this._shaper.shapeDom(result, this._state);
    } catch (err) {
      this._shaperErrors++;
      log.warn(`[capture] ${this.platform} shaper.shapeDom threw (#${this._shaperErrors}):`, err && err.message);
      return false;
    }
    if (!res) return false;
    if (Array.isArray(res.roles) && res.roles.length > 0) this._domReadCount++;
    this._applyResult(res);
    return true;
  }

  /**
   * Apply one shaper result: roles, per-role coverage, and any degradation the
   * shaper reported.
   *
   * Shaper result contract (additive — a shaper that returns only `{ roles }`
   * behaves exactly as before):
   *   { roles: string[],
   *     coverage?: { <role>: { observed?, expected?, source?, parts?[] } },
   *     degraded?: string[],
   *     responseFeedCount?: number }   // legacy Groover row count → coverage
   * @private
   */
  _applyResult(res) {
    if (!res) return false;
    // Legacy Groover field, now expressed generically (CAP-41): a row count is
    // just `observed` on the responseFeed role.
    if (typeof res.responseFeedCount === 'number') {
      this._session.observeCoverage('responseFeed', { observed: res.responseFeedCount, source: 'dom' });
    }
    if (res.coverage && typeof res.coverage === 'object') {
      for (const [role, cov] of Object.entries(res.coverage)) {
        this._session.observeCoverage(role, cov);
      }
    }
    if (Array.isArray(res.degraded)) {
      for (const reason of res.degraded) if (reason) this._degradedReasons.add(String(reason));
    }
    return this._applyRoles(res.roles);
  }

  _applyRoles(roles) {
    let changed = false;
    for (const role of roles || []) {
      const had = this._session.getFragments().has(role);
      this._session.observe(role, true);
      if (!had) changed = true;
    }
    this._emit();
    return changed;
  }

  /**
   * Count WS collections the SubmitHub shaper saw but could NOT classify by
   * field shape. Unclassified frames satisfy no role and must stay visible
   * (§2.3) — they are a degradation signal, not something to paper over.
   * @private
   */
  _wsUnclassifiedCount() {
    const st = this._state;
    if (!st) return 0;
    const u = st.wsUnclassified;
    // A PRESENT-BUT-EMPTY container is not evidence of "nothing unclassified" —
    // it only means this shaper's dedicated counter saw nothing. The shaper may
    // still have recorded the frames as `_domIssues` entries instead. Taking the
    // empty container as authoritative short-circuited that fallback and silently
    // masked the degradation signal, so a zero here FALLS THROUGH rather than
    // returning. Only a non-zero direct count wins outright.
    let direct = 0;
    if (typeof u === 'number' && Number.isFinite(u)) direct = u;
    else if (u && typeof u.size === 'number') direct = u.size;
    else if (Array.isArray(u)) direct = u.length;
    if (direct > 0) return direct;
    if (Array.isArray(st._domIssues)) {
      return st._domIssues.filter((i) => i && typeof i.type === 'string' && i.type.includes('ws_unclassified')).length;
    }
    return 0;
  }

  /**
   * The `degraded` dimension (CAP-9/10). A degraded run still imports — it just
   * says so, instead of being indistinguishable from a clean one.
   * @private
   */
  _degraded(items) {
    const reasons = new Set(this._degradedReasons);
    const detail = { ...this._degradedDetail };

    const partial = (items || []).filter((i) => i.state === ROLE_PARTIAL);
    if (partial.length > 0) {
      reasons.add('partial-roles');
      detail.partialRoles = partial.map((i) => i.role);
    }
    const unknownDenom = (items || []).filter((i) => i.unknownDenominator);
    if (unknownDenom.length > 0) {
      reasons.add('denominator-unknown');
      detail.unknownDenominatorRoles = unknownDenom.map((i) => i.role);
    }
    if (this._shaperErrors > 0) {
      reasons.add('shaper-errors');
      detail.shaperErrors = this._shaperErrors;
    }
    const unclassified = this._wsUnclassifiedCount();
    if (unclassified > 0) {
      reasons.add('unclassified-frames');
      detail.unclassifiedFrames = unclassified;
    }
    return { is: reasons.size > 0, reasons: [...reasons], detail };
  }

  /**
   * The satisfy descriptor for one role, as a fresh plain object (so a panel
   * consumer can never mutate the spec through the DTO). Defaults to
   * `{ kind: 'presence', parts: null }` for a role the spec declares without a
   * descriptor — the same default `_evaluateRole` applies.
   * @private
   */
  _satisfyForRole(role) {
    const sat = this._satisfyByRole.get(role);
    if (!sat) return { kind: 'presence', parts: null, denominatorFrom: null };
    return {
      kind: sat.kind,
      parts: sat.parts ? sat.parts.slice() : null,
      denominatorFrom: sat.denominatorFrom,
    };
  }

  // ── Status ─────────────────────────────────────────────────────────────────

  /**
   * The status DTO pushed to BOTH the companion panel and the main renderer.
   */
  getStatus() {
    const checklist = this._session.getState();
    // BLOCKED roles (§4: the census proved no endpoint exists) are excluded from
    // the legacy percent as well as from `complete` — a role no gesture can ever
    // satisfy must not hold the progress bar below 100% for the whole run.
    const counted = checklist.items.filter((i) => i.state !== ROLE_BLOCKED);
    // stepsTotal counts the steps the user can actually DO, so stepsDone /
    // stepsTotal and `percent` stay the same fraction. Blocked roles are
    // surfaced separately as `blockedSteps`.
    const total = counted.length;
    const done = counted.filter((i) => i.satisfied).length;
    const percent = total > 0 ? Math.round((done / total) * 100) : 0;

    // Next instruction: the first unsatisfied REQUIRED item's hint, then the
    // first unsatisfied optional one; null when everything is checked off.
    // BLOCKED is excluded here for the same reason it is excluded from `percent`
    // and from `nextAny` below: the census proved no endpoint exists, so no
    // gesture the user makes can ever satisfy it. Telling them to "do this next"
    // would be an instruction to perform an impossible action, and it would pin
    // the panel to that item forever.
    const nextRequired = checklist.items.find(
      (i) => i.required && !i.satisfied && i.state !== ROLE_BLOCKED,
    );
    const nextAny = nextRequired
      || checklist.items.find((i) => !i.satisfied && i.state !== ROLE_BLOCKED);

    const status = {
      runId: this.runId,
      accountId: this.accountId,
      platform: this.platform,
      platformLabel: (PLATFORMS[this.platform] && PLATFORMS[this.platform].label) || this.platform,
      kind: this.kind,
      state: this._lifecycle,
      startedAt: this.startedAt,
      // CAP-DTO / A351: the session clock the panel renders as "as of HH:MM".
      // Set on every state change (see _emit); falls back to startedAt for a
      // run that has not moved yet. Never a render-time clock read.
      updatedAt: this._updatedAt,
      percent,
      stepsDone: done,
      stepsTotal: total,
      // CAP-DTO / A332: BOTH denominators, explicitly. `stepsTotal` (legacy)
      // counts only the steps the user can DO, but the panel LISTS every item
      // including blocked ones — so "3 of 6" against a 8-row list read as a
      // miscount. The UI now picks the denominator that matches what it draws
      // instead of inferring one.
      nonBlockedTotal: total,
      listedTotal: checklist.items.length,
      blockedTotal: checklist.items.length - total,
      // canImport is a PERMISSION ("there is enough here to write something"),
      // reported separately from `complete` below. The panel must never present
      // canImport:true as completion (CAP-40).
      canImport: checklist.canImport,
      // 1.9 C2: Save follows the 1.8.3 rule; canSave is canImport by name.
      canSave: checklist.canSave,
      // CAP-40: everything asked for actually arrived, computed over required,
      // non-blocked roles with `partial` counting as its coverage fraction.
      complete: checklist.complete,
      completeness: {
        percent: checklist.requiredPercent,
        requiredTotal: checklist.requiredTotal,
        requiredSatisfied: checklist.requiredSatisfied,
        requiredPartial: checklist.requiredPartial,
      },
      // CAP-9/10: a degraded run imports — it just says so.
      degraded: this._degraded(checklist.items),
      partialSteps: checklist.items.filter((i) => i.state === ROLE_PARTIAL).map((i) => i.role),
      blockedSteps: checklist.items.filter((i) => i.state === ROLE_BLOCKED).map((i) => i.role),
      // CAP-46: the SAME unsatisfied/non-blocked role list buildPayload() (below)
      // attaches to the stream_imports ledger as `incompleteSteps` — it used to
      // exist ONLY there, so a live status consumer (or a snapshot taken mid-run,
      // before any import happens) had no way to see it; the post-import summary
      // could only ever say "Done — N rows imported" with no record of what was
      // still open. Computed identically to buildPayload()'s own `incomplete`
      // list so the two never disagree.
      incompleteSteps: checklist.items
        .filter((i) => !i.satisfied && i.state !== ROLE_BLOCKED)
        .map((i) => i.role),
      steps: checklist.items.map((i) => {
        const step = {
          role: i.role,
          label: i.label,
          // C12: the spec's plain label. `label` gains a count suffix below;
          // the stored run quality names a part by this one.
          baseLabel: i.label,
          required: i.required,
          // LEGACY boolean-ish field, unchanged for existing consumers.
          done: i.satisfied,
          hint: i.hint,
          // CAP-40/41: three-state + the generic denominator. Every role
          // exposes { observed, expected, source }; `expected: null` is an
          // honest unknown denominator, not an implied zero.
          state: i.state,
          observed: i.observed,
          expected: i.expected,
          source: i.source,
          blocked: i.blocked,
          unknownDenominator: i.unknownDenominator,
          // CAP-DTO: the observer ALREADY computes this fraction (0..1) for
          // every role; it was dropped at the DTO edge, forcing the panel to
          // re-derive a progress ratio from observed/expected and to guess for
          // the roles where those are null. Pass-through only.
          coverageFraction: i.coverageFraction,
          // CAP-DTO: the checklist spec's satisfy descriptor, so a row can say
          // WHY it is partial (2 of 3 windows named l28/l90/…) rather than
          // showing a bare fraction. Spec data the run already holds.
          satisfy: this._satisfyForRole(i.role),
        };
        // CAP-41: the "N of M" label, generalised off Groover's card count.
        // "zero read ≠ failed to read" is preserved by observed:0 + expected:M.
        if (i.expected != null && i.observed != null) {
          step.label = `${i.label} — ${i.observed} of ${i.expected}`;
        } else if (i.observed != null && i.satisfied) {
          const n = i.observed;
          step.label = i.unknownDenominator
            ? `${i.label} — ${n} read (total unknown)`
            : `${i.label} — ${n} row${n !== 1 ? 's' : ''} read`;
        } else if (i.unknownDenominator) {
          step.label = `${i.label} — total unknown`;
        }
        return step;
      }),
      instruction: nextAny ? nextAny.hint : 'All steps captured — Finish & Import when ready.',
      counts: {
        responses: this._capturedCount,
        domReads: this._domReadCount,
        // CAP-4: surface shaper parse errors so the panel can warn "N parse
        // errors" instead of looking like nothing was captured.
        shaperErrors: this._shaperErrors,
        // §5: passive WS lane counters. Counts only — never frame content.
        wsFrames: this._wsFrames,
        wsFrameErrors: this._wsFrameErrors,
        // CAP-DTO: the unclassified-frame count already feeds degraded.detail;
        // exposing it in counts lets the panel show the quality trio
        // (parse errors / frames / unclassified) without parsing a reason list.
        wsUnclassified: this._wsUnclassifiedCount(),
        // G4: bandName captured? (null when not applicable).
        bandNameKnown: (this._state && this._state.bandName != null) ? !!this._state.bandName : null,
      },
      importResult: this._importResult,
    };
    // 1.9 C2: each part in the stored record's shape, plus the parts it needs
    // (part-needs.js). A part whose need is not in is 'waiting', captured or
    // not. notAsked is always false here; a later task sets it.
    const waiting = unmetNeeds(this.platform, checklist.items);
    // 1.9 C Task 10: what each part feeds, what skipping it means, and (for a
    // slow part that is not due) how many days until it is asked for again.
    status.parts = runQuality.partsFromSteps(status.steps, { needsUnmet: waiting }).map((p) => {
      const f = partFeeds.feedsOf(this.platform, p.role);
      return {
        ...p,
        needs: needsOf(this.platform, p.role),
        notAsked: false,
        feeds: f ? f.feeds.slice() : [],
        skipMeans: f ? f.skipMeans : null,
        dueInDays: this._dueInDays.has(p.role) ? this._dueInDays.get(p.role) : null,
      };
    });
    status.save = saveSummary(status.parts);
    // 1.9 C7: after midnight the run takes no new parts (ruling R6: the flag
    // and its line ride on the status; the panel draws nothing yet).
    status.dayClosed = this.isDayClosed();
    status.dayClosedMessage = status.dayClosed ? DAY_CLOSED_MESSAGE : null;
    return status;
  }

  onStatus(fn) {
    if (typeof fn !== 'function') return () => {};
    this._listeners.add(fn);
    return () => { this._listeners.delete(fn); };
  }

  _emit() {
    // Stamp BEFORE building the DTO so the pushed status carries its own
    // change time (the panel's "as of HH:MM").
    // R76: a run's updatedAt never goes backwards (a clock stepped back) and
    // never sits before its startedAt.
    this._updatedAt = _laterIso(this._updatedAt, this.startedAt, this._clock());
    const status = this.getStatus();
    for (const fn of this._listeners) {
      try { fn(status); } catch (_) { /* listener faults never break capture */ }
    }
  }

  // ── Payload / lifecycle ─────────────────────────────────────────────────────

  /**
   * Build the sync-import payload from everything captured so far.
   * Always tagged source_origin='passive'. Returns null when the shaper
   * cannot produce a payload yet.
   */
  buildPayload({ asOf } = {}) {
    let payload = null;
    try {
      // 1.9 C7: a save from a held run builds the payload as of the time the
      // run was captured (asOf, ms), so a shaper that dates it by the clock
      // dates it by the capture, not the save. Every other caller passes no
      // asOf and reads the live clock, exactly as before.
      payload = _atWallClock(asOf, () => this._shaper.buildPayload(this._state));
    } catch (err) {
      this._shaperErrors++;
      log.warn(`[capture] ${this.platform} shaper.buildPayload threw (#${this._shaperErrors}):`, err && err.message);
      return null;
    }
    if (!payload || typeof payload !== 'object') return null;
    payload.source_origin = SOURCE_ORIGIN_PASSIVE;
    // Carry the unsatisfied checklist items as provenance (sync-import stores
    // incompleteSteps in the stream_imports ledger payload when present).
    const checklist = this._session.getState();
    // A BLOCKED role (§4: no endpoint exists) is not a step the user failed to
    // reach, so it never lands in the incomplete-steps provenance — otherwise
    // every capture would ship a permanent "you missed this" that no gesture
    // can ever clear.
    const incomplete = checklist.items
      .filter((i) => !i.satisfied && i.state !== ROLE_BLOCKED)
      .map((i) => i.role);
    if (incomplete.length > 0) payload.incompleteSteps = incomplete;
    // §3/§7 dual-emit: `incompleteSteps` keeps its exact legacy meaning and
    // shape; the honest partial/degraded record rides alongside in sibling keys
    // the current ingest ignores.
    const partial = checklist.items.filter((i) => i.state === ROLE_PARTIAL).map((i) => i.role);
    if (partial.length > 0) payload.partialSteps = partial;
    const degraded = this._degraded(checklist.items);
    if (degraded.is) payload.degraded = degraded;
    if (payload.capturedAtSource === 'fallback') payload.capturedAtSource = 'fallback';
    // C12: which parts this run got and which it missed, stored with the
    // import (payload_json.quality on the stream_imports row). The import's
    // hash ignores this key, so the same captured data keeps the hash it had
    // on 1.8.3. The clock is the run's own start and Date.now() at save; no
    // other clock read. A record that fails to build is stored as null and
    // never stops the import. 1.9 C2: a part is stored as 'waiting' only when
    // it was captured and its need (part-needs.js) was not in, so its rows did
    // not land whatever the database held; every other part is stored as
    // before (part-needs.js says what that leaves out).
    try {
      const waiting = unmetNeeds(this.platform, checklist.items);
      const needUnmet = new Set(checklist.items
        .filter((i) => waiting.has(i.role) && (i.state === ROLE_SATISFIED || i.state === ROLE_PARTIAL))
        .map((i) => i.role));
      payload.quality = runQuality.buildRunQuality(this.getStatus(), {
        startedAt: this.startedAt,
        now: Date.now(),
        needsUnmet: needUnmet,
      });
    } catch (err) {
      log.warn(`[capture] ${this.platform} run quality could not be built:`, err && err.message);
      payload.quality = null;
    }
    return payload;
  }

  markImported(result) {
    // Only advance lifecycle to 'imported' on a genuine success so a blocked
    // import (ok:false) still shows the Import button, letting the user fix
    // the issue and try again without closing the window.
    if (!result || result.ok !== false) this._lifecycle = 'imported';
    this._importResult = result || null;
    this._emit();
  }

  // Review F1: a team import the team server never got was undone on this
  // computer, so the run is back to 'running' (Import stays live for a retry).
  markImportUndone(result) {
    if (this._lifecycle === 'imported') this._lifecycle = 'running';
    this._importResult = result || null;
    this._emit();
  }

  close() {
    if (this._lifecycle === 'running') this._lifecycle = 'closed';
    this._emit();
    this._listeners.clear();
  }

  // ── 1.9 C7: the held run ────────────────────────────────────────────────────

  /**
   * What the open run holds in memory, as a plain value for held-run.js:
   * `run` (identity, clock stamps, the shaper state, the counters and the
   * degradation record) and `session` (CaptureSession.snapshot()). A copy of
   * the top-level shaper state; nested values are shared until encoded.
   *
   * Left out on purpose (R57), and rebuilt empty by fromHeld:
   *   - importResult: the last import attempt's answer (a held run has none
   *     that stands: a saved run's file is removed);
   *   - listeners, lifecycle: the window's, not the run's;
   *   - HELD_STATE_OMIT keys: shaper state the app never reads;
   *   - the `url` of HELD_STATE_DROP_URL list entries (nothing reads it).
   * The run keeps no answer, header, cookie or token outside the shaper
   * state, so there is nothing else to leave out.
   */
  toHeld() {
    const state = { ...(this._state || {}) };
    for (const k of HELD_STATE_OMIT[this.platform] || []) delete state[k];
    for (const k of HELD_STATE_DROP_URL[this.platform] || []) {
      if (Object.prototype.hasOwnProperty.call(state, k)) state[k] = _withoutUrl(state[k]);
    }
    return {
      run: {
        platform: this.platform,
        accountId: this.accountId,
        runId: this.runId,
        startedAt: this.startedAt,
        updatedAt: this._updatedAt,
        state,
        counts: {
          responses: this._capturedCount,
          domReads: this._domReadCount,
          shaperErrors: this._shaperErrors,
          wsFrames: this._wsFrames,
          wsFrameErrors: this._wsFrameErrors,
        },
        degradedReasons: [...this._degradedReasons],
        degradedDetail: { ...this._degradedDetail },
      },
      session: this._session.snapshot(),
    };
  }

  /**
   * Rebuild a run from toHeld() (or a whole held file, which carries the same
   * `run` and `session`). The run, the session and the caller must agree on
   * the platform and account; anything else throws (the host treats a throw
   * as a damaged file).
   * @param {{ run: object, session: object }} obj
   * @param {{ clock?: () => number }} [opts]
   * @returns {CaptureRun}
   */
  static fromHeld(obj, { clock } = {}) {
    const r = obj && obj.run;
    if (!r || typeof r !== 'object' || !obj.session) throw new Error('fromHeld: not a held run');
    const nat = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);
    if (typeof r.startedAt !== 'string' || !Number.isFinite(Date.parse(r.startedAt))) throw new Error('fromHeld: bad startedAt');
    if (!r.state || typeof r.state !== 'object' || Array.isArray(r.state)) throw new Error('fromHeld: bad state');
    const run = new CaptureRun(r.platform, { accountId: r.accountId, runId: r.runId, clock });
    if (obj.session.accountId != null && obj.session.accountId !== run.accountId) throw new Error('fromHeld: session of another account');
    run._session.restore(obj.session);
    run.startedAt = r.startedAt;
    // R76: the held times are the floor of a resumed run's updatedAt.
    run._updatedAt = _laterIso(typeof r.updatedAt === 'string' ? r.updatedAt : null, r.startedAt);
    // Fresh state first: a key the file leaves out (HELD_STATE_OMIT) comes
    // back as the shaper creates it.
    run._state = { ...run._shaper.createState(), ...r.state };
    const c = r.counts || {};
    run._capturedCount = nat(c.responses);
    run._domReadCount = nat(c.domReads);
    run._shaperErrors = nat(c.shaperErrors);
    run._wsFrames = nat(c.wsFrames);
    run._wsFrameErrors = nat(c.wsFrameErrors);
    run._degradedReasons = new Set(Array.isArray(r.degradedReasons) ? r.degradedReasons.map(String) : []);
    run._degradedDetail = r.degradedDetail && typeof r.degradedDetail === 'object' && !Array.isArray(r.degradedDetail)
      ? { ...r.degradedDetail } : {};
    return run;
  }
}

module.exports = { CaptureRun, saveSummary, DAY_CLOSED_MESSAGE, HELD_STATE_OMIT, HELD_STATE_EXTRA };
