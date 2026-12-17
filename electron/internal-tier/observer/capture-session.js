'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// CAPTURE-SESSION — per-host-view fragment buffer + checklist state (WU-A2)
// TRACK-A §2.7/§3.3; DECISIONS.md D2/D4.
//
// One CaptureSession instance lives per (accountId, platformKey) host view,
// created by capture-host.js and owned by the main process.
//
// Responsibilities:
//   1. Accumulate observed response fragments keyed by role (idempotent: same
//      role observed twice OVERWRITES, never duplicates).
//   2. Compute checklist state: per-item ☑/☐ + hint text, derived from which
//      roles are present vs the platform's checklist spec.
//   3. Expose canImport (= canSave): true once all REQUIRED roles are present,
//      and saveCount, the parts a Save holds (part-needs.js).
//   4. Track session lifecycle: 'active' | 'expired' | 'complete'.
//   5. 1.9 C7: snapshot() / restore() for the held run (capture/held-run.js).
//
// Design constraints (§2.5b, MF-4):
//   • D2 (TikTok comments) and D4 (YouTube Music) do NOT use this class.
//   • No Electron imports; pure Node.js only (so tests run offline, no host).
//   • No network calls; no side effects; no write-model calls.
// ─────────────────────────────────────────────────────────────────────────────

const { getSpec } = require('./checklist-spec');
const { saveCount } = require('./part-needs');

// ── Three-state roles (spec §3, CAP-40/41) ───────────────────────────────────
//
// The boolean `satisfied` conflated "we saw this once" with "we got all of it".
// Under that predicate a run that read 3 of 73 Groover rows reported complete.
// Roles now carry a THREE-state value plus an honest coverage record:
//
//   missing    — never observed
//   partial    — observed, but not all of what the role declares it needs
//   satisfied  — observed AND usable AND the coverage requirement is met
//   blocked    — the checklist declares no endpoint exists; excluded from
//                completeness entirely (never counted, never nagged about)
//
// Coverage is `{ observed, expected, source }` per CAP-41. `expected: null` is
// an HONEST unknown — it renders as "unknown denominator", never as complete.
//
// The legacy `satisfied` field (true | 'empty' | false) and `canImport` keep
// their exact old semantics so every existing consumer is byte-compatible;
// the new state rides alongside as an additional field (spec §7 dual-emit).
// ─────────────────────────────────────────────────────────────────────────────

const ROLE_MISSING = 'missing';
const ROLE_PARTIAL = 'partial';
const ROLE_SATISFIED = 'satisfied';
const ROLE_BLOCKED = 'blocked';

/**
 * Merge two provenance labels. Distinct sources for one role become 'both'
 * (SubmitHub's ws+dom case, §2.3); identical sources collapse.
 */
function _mergeSource(prev, next) {
  if (!next) return prev || null;
  if (!prev) return next;
  if (prev === next) return prev;
  return 'both';
}

/**
 * @typedef {'active'|'expired'|'complete'} SessionState
 */

/**
 * @typedef {Object} ChecklistStateItem
 * @property {string}           role      - The fragment key
 * @property {string}           label     - User-facing label
 * @property {boolean}          required  - Whether this item is required for canImport
 * @property {true|'empty'|false} satisfied - true = captured; 'empty' = observed but
 *   empty for this account (e.g. Apple account lacks demographic data); false = not seen
 * @property {string|null} hint  - Hint text when not satisfied; null when satisfied
 */

/**
 * @typedef {Object} CaptureState
 * @property {ChecklistStateItem[]} items     - Per-item checklist state
 * @property {boolean}              canImport - True iff all required items satisfied
 * @property {boolean}              canSave   - Equals canImport (the 1.8.3 rule)
 * @property {{parts:number, total:number}} saveCount - Parts a Save holds / non-blocked parts
 * @property {SessionState}         session   - Current session lifecycle state
 */

class CaptureSession {
  /**
   * @param {string} platformKey   - e.g. 'spotify', 'amazon'
   * @param {string} [accountId]   - The account ID (for logging; not used in logic)
   */
  constructor(platformKey, accountId) {
    this.platformKey = String(platformKey || '').toLowerCase();
    this.accountId = accountId || null;
    /** @type {SessionState} */
    this._state = 'active';
    /** @type {Map<string, any>} - role → captured fragment data */
    this._fragments = new Map();
    /** @type {Map<string, {observed:number|null, expected:number|null, source:string|null, parts:Set<string>}>} */
    this._coverage = new Map();
    /** @type {PlatformSpec|null} */
    this._spec = getSpec(this.platformKey);
    /**
     * 1.9 C Task 10: slow parts (spec `everyDays`) that are not due on this
     * run, so they count as optional. Set once by CaptureRun from stored
     * history; not part of snapshot(), so a held run is judged on the full
     * rule.
     * @type {Set<string>}
     */
    this._notDue = new Set();
  }

  /**
   * 1.9 C Task 10: name the slow parts that are not due on this run. Only a
   * spec item with `everyDays` can be named; any other role is ignored, so a
   * plain required part can never be made optional here.
   * @param {Iterable<string>} roles
   */
  setNotDue(roles) {
    const next = new Set();
    if (this._spec && roles && typeof roles[Symbol.iterator] === 'function') {
      for (const role of roles) {
        const item = this._spec.items.find((i) => i.role === role);
        if (item && item.required && typeof item.everyDays === 'number') next.add(item.role);
      }
    }
    this._notDue = next;
    if (this._state === 'active' && this._allRequiredSatisfied()) this._state = 'complete';
  }

  /** Is this item required on this run (a slow part that is not due is not)? */
  _isRequired(item) {
    return !!item.required && !this._notDue.has(item.role);
  }

  /**
   * Record an observed fragment. Idempotent: observing the same role again
   * overwrites the prior data (user re-clicked a tab).
   * Silently ignored if the session is expired (capture stops accumulating).
   * @param {string} role    - The checklist role key (e.g. 'stats:28d')
   * @param {any}    data    - The parsed response body / extracted DOM value
   */
  observe(role, data) {
    if (this._state === 'expired') return;
    this._fragments.set(String(role), data);
    // Auto-transition to 'complete' when all required roles are satisfied.
    if (this._state === 'active' && this._allRequiredSatisfied()) {
      this._state = 'complete';
    }
  }

  /**
   * Record coverage for a role (CAP-41). Additive and idempotent-safe:
   *   • `observed` keeps the HIGH-WATER mark (rows accumulate across polls).
   *   • `expected` takes the latest declared denominator; pass `null` (or omit)
   *     to leave it unknown — unknown is a legal, honest state and must never
   *     be faked into a number.
   *   • `source` merges ('api' + 'dom' ⇒ 'both').
   *   • `parts` accumulates the sub-observations a windows/all-of role needs
   *     (e.g. ['l28'], ['country'] …).
   *
   * @param {string} role
   * @param {{observed?:number, expected?:number|null, source?:string, parts?:string[]|Set<string>}} coverage
   */
  observeCoverage(role, coverage) {
    if (this._state === 'expired') return;
    if (!coverage || typeof coverage !== 'object') return;
    const key = String(role);
    const rec = this._coverage.get(key)
      || { observed: null, expected: null, source: null, parts: new Set() };
    if (typeof coverage.observed === 'number' && Number.isFinite(coverage.observed)) {
      rec.observed = rec.observed == null ? coverage.observed : Math.max(rec.observed, coverage.observed);
    }
    if (typeof coverage.expected === 'number' && Number.isFinite(coverage.expected)) {
      rec.expected = coverage.expected;
    }
    if (coverage.source) rec.source = _mergeSource(rec.source, String(coverage.source));
    const parts = coverage.parts;
    if (parts && typeof parts[Symbol.iterator] === 'function' && typeof parts !== 'string') {
      for (const p of parts) rec.parts.add(String(p));
    }
    this._coverage.set(key, rec);
  }

  /**
   * Mark the session as expired (login redirect / 401 / logged-out DOM signal).
   * Stops accumulating new observations.
   */
  expire() {
    this._state = 'expired';
  }

  /**
   * Reset the session back to 'active', clearing all fragments.
   * Called after a successful reconnect.
   */
  reset() {
    this._fragments.clear();
    this._coverage.clear();
    this._state = 'active';
  }

  /**
   * Evaluate ONE checklist item into its three-state role result.
   *
   * `item.satisfy` (the §4 descriptor Wave D adds to checklist-spec) is honoured
   * when present and defaults to `{ kind: 'presence' }` when absent, so this
   * runs correctly against today's spec file and tomorrow's.
   *
   * @param {object} item
   * @returns {{state:string, observed:number|null, expected:number|null,
   *            source:string|null, blocked:string|null, coverageFraction:number,
   *            unknownDenominator:boolean}}
   * @private
   */
  _evaluateRole(item) {
    const role = item.role;
    const present = this._fragments.has(role);
    const empty = !present && this._fragments.has(`${role}:empty`);
    const cov = this._coverage.get(role) || null;
    const observed = cov && cov.observed != null ? cov.observed : null;
    const expected = cov && cov.expected != null ? cov.expected : null;
    const source = cov && cov.source ? cov.source : null;
    const blocked = item.blocked || null;
    const satisfy = (item.satisfy && typeof item.satisfy === 'object') ? item.satisfy : null;
    const kind = (satisfy && satisfy.kind) || 'presence';

    const out = {
      state: ROLE_MISSING,
      observed,
      expected,
      source,
      blocked,
      coverageFraction: 0,
      unknownDenominator: false,
    };

    // A blocked role has no observable endpoint. It never counts toward
    // completeness and is never reported as missing data the user could fix.
    if (blocked) {
      out.state = ROLE_BLOCKED;
      return out;
    }

    // ── Multi-part roles: windows (['l28','l90',…]) / all-of (['country',…]) ──
    if (kind === 'windows' || kind === 'all-of') {
      const required = (kind === 'windows' ? satisfy.windows : satisfy.parts) || [];
      if (required.length > 0) {
        const have = cov ? required.filter((p) => cov.parts.has(String(p))).length : 0;
        out.observed = have;
        out.expected = required.length;
        out.coverageFraction = have / required.length;
        if (have >= required.length) out.state = ROLE_SATISFIED;
        else if (have > 0 || present) out.state = ROLE_PARTIAL;
        else out.state = ROLE_MISSING;
        return out;
      }
      // A descriptor with no parts declared degrades to presence rather than
      // silently satisfying itself.
    }

    // ── Denominator roles: a count is REQUIRED to claim satisfaction ─────────
    if (kind === 'denominator') {
      if (!present && !empty && observed == null) return out; // missing
      if (expected == null) {
        // Observed, but we have no idea how much there was. Honest partial —
        // never "complete" on an unknown denominator.
        out.state = ROLE_PARTIAL;
        out.unknownDenominator = true;
        out.coverageFraction = 0;
        return out;
      }
      const got = observed == null ? 0 : observed;
      out.coverageFraction = expected > 0 ? Math.min(1, got / expected) : 1;
      out.state = got >= expected ? ROLE_SATISFIED : ROLE_PARTIAL;
      return out;
    }

    // ── Presence roles ──────────────────────────────────────────────────────
    if (!present && !empty) {
      // A coverage report with rows but no fragment still counts as observed.
      if (observed != null && observed > 0) {
        out.state = expected != null && observed < expected ? ROLE_PARTIAL : ROLE_SATISFIED;
        out.coverageFraction = out.state === ROLE_SATISFIED ? 1
          : (expected > 0 ? Math.min(1, observed / expected) : 0);
      }
      return out;
    }

    if (empty) {
      // The slot was observed and the platform genuinely has nothing there.
      // Honest for an optional role; for a REQUIRED role the data the run
      // depends on did not arrive, so it is partial, not complete.
      out.state = item.required ? ROLE_PARTIAL : ROLE_SATISFIED;
      out.coverageFraction = item.required ? 0 : 1;
      return out;
    }

    // Present. A declared denominator still governs: observed < expected is
    // partial even for a presence role (Groover's 3-of-73 class).
    if (expected != null && observed != null && observed < expected) {
      out.state = ROLE_PARTIAL;
      out.coverageFraction = expected > 0 ? Math.min(1, observed / expected) : 0;
      return out;
    }
    out.state = ROLE_SATISFIED;
    out.coverageFraction = 1;
    return out;
  }

  /**
   * Get the current checklist state: item-by-item ☑/☐, canImport, session.
   * This is what `capture:state` IPC returns to the renderer (§3.3).
   * @returns {CaptureState}
   */
  getState() {
    const spec = this._spec;
    if (!spec) {
      // Unknown platform — no spec to render; canImport is always false.
      return {
        items: [], canSave: false, saveCount: { parts: 0, total: 0 }, canImport: false, complete: false, session: this._state,
      };
    }
    const items = spec.items.map((item) => {
      let satisfied;
      if (this._fragments.has(item.role)) {
        satisfied = true;
      } else if (this._fragments.has(item.role + ':empty')) {
        // Empty sentinel: the slot was observed but the platform returned no data
        // (e.g. Apple account lacks demographic data). Treated as truthy for UX
        // (step is "handled") but does NOT satisfy a required item for canImport.
        satisfied = 'empty';
      } else {
        satisfied = false;
      }
      const required = this._isRequired(item);
      const ev = this._evaluateRole(required === !!item.required ? item : { ...item, required });
      return {
        role: item.role,
        label: item.label,
        required: item.required === undefined ? item.required : required,
        // LEGACY (byte-compatible): true | 'empty' | false.
        satisfied,
        hint: satisfied ? null : item.hint,
        // NEW (spec §3): three-state + honest coverage. `expected: null` means
        // "denominator unknown", never "nothing expected".
        state: ev.state,
        observed: ev.observed,
        expected: ev.expected,
        source: ev.source,
        blocked: ev.blocked,
        coverageFraction: ev.coverageFraction,
        unknownDenominator: ev.unknownDenominator,
      };
    });

    // Completeness is computed over REQUIRED, NON-BLOCKED roles only, and it is
    // a strictly different question from canImport (CAP-40). canImport is a
    // permission ("enough to write something"); complete is a claim
    // ("everything asked for arrived"). A partial required role fails complete
    // while canImport may still be true.
    const counted = items.filter((i) => i.required && i.state !== ROLE_BLOCKED);
    const complete = counted.length > 0 && counted.every((i) => i.state === ROLE_SATISFIED);
    const coverageSum = counted.reduce((acc, i) => (
      acc + (i.state === ROLE_SATISFIED ? 1 : Math.min(1, Math.max(0, i.coverageFraction || 0)))
    ), 0);
    const percent = counted.length > 0 ? Math.round((coverageSum / counted.length) * 100) : 0;
    const canImport = this._allRequiredSatisfied();

    return {
      items,
      canImport,
      // 1.9 C2: Save follows the 1.8.3 rule; canSave is canImport by name.
      canSave: canImport,
      saveCount: saveCount(this.platformKey, items),
      session: this._state,
      // NEW — honest completeness, separate from canImport.
      complete,
      requiredPercent: percent,
      requiredTotal: counted.length,
      requiredSatisfied: counted.filter((i) => i.state === ROLE_SATISFIED).length,
      requiredPartial: counted.filter((i) => i.state === ROLE_PARTIAL).length,
    };
  }

  /**
   * Get the accumulated fragment data map (role → data).
   * Used by the ingest path when assembling the final payload.
   * @returns {Map<string, any>}
   */
  getFragments() {
    return new Map(this._fragments);
  }

  /**
   * 1.9 C7: the session as a plain value for the held run (held-run.js). A
   * copy: holding never shares a Map or Set with the live session. CaptureRun
   * observes `true` for every role, so the fragments are presence flags.
   * @returns {{ platformKey: string, accountId: string|null, state: SessionState,
   *   fragments: Map<string, any>, coverage: Map<string, {observed, expected, source, parts: Set<string>}> }}
   */
  snapshot() {
    const coverage = new Map();
    for (const [role, rec] of this._coverage) {
      coverage.set(role, { observed: rec.observed, expected: rec.expected, source: rec.source, parts: new Set(rec.parts) });
    }
    return {
      platformKey: this.platformKey,
      accountId: this.accountId,
      state: this._state,
      fragments: new Map(this._fragments),
      coverage,
    };
  }

  /**
   * 1.9 C7: load a snapshot() back. Only a snapshot of this platform (and,
   * when both name one, this account) is accepted.
   * @param {ReturnType<CaptureSession['snapshot']>} obj
   * @throws on a snapshot of another platform or account, or a malformed one
   */
  restore(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('capture-session restore: no snapshot');
    if (obj.platformKey !== this.platformKey) throw new Error('capture-session restore: another platform');
    if (obj.accountId != null && this.accountId != null && obj.accountId !== this.accountId) {
      throw new Error('capture-session restore: another account');
    }
    if (!['active', 'expired', 'complete'].includes(obj.state)) throw new Error('capture-session restore: bad state');
    if (!(obj.fragments instanceof Map) || !(obj.coverage instanceof Map)) throw new Error('capture-session restore: bad maps');
    const fragments = new Map();
    for (const [role, data] of obj.fragments) fragments.set(String(role), data);
    const coverage = new Map();
    for (const [role, rec] of obj.coverage) {
      if (!rec || typeof rec !== 'object') throw new Error('capture-session restore: bad coverage');
      const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
      const parts = rec.parts instanceof Set ? rec.parts : new Set(Array.isArray(rec.parts) ? rec.parts : []);
      coverage.set(String(role), {
        observed: num(rec.observed),
        expected: num(rec.expected),
        source: rec.source == null ? null : String(rec.source),
        parts: new Set([...parts].map(String)),
      });
    }
    this._fragments = fragments;
    this._coverage = coverage;
    this._state = obj.state;
  }

  /**
   * True iff all required roles have been observed.
   * @returns {boolean}
   * @private
   */
  _allRequiredSatisfied() {
    if (!this._spec) return false;
    for (const item of this._spec.items) {
      if (this._isRequired(item) && !this._fragments.has(item.role)) return false;
    }
    return true;
  }
}

module.exports = {
  CaptureSession,
  ROLE_MISSING,
  ROLE_PARTIAL,
  ROLE_SATISFIED,
  ROLE_BLOCKED,
};
