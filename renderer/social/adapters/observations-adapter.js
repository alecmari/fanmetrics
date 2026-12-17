// adapters/observations-adapter.js — OBS-RM: the read side of the
// Settings › Sync "Received evidence" panel.
//
// ── WHAT THIS SURFACES, AND WHY IT HAD TO EXIST ───────────────────────────
// `PUBLISHABLE_TABLES` is exactly `['observations']`, the pull transport
// applies crossed rows into that table, and until OBS-RM landed NOTHING read
// it: a coworker's Mac accepted evidence from the org's evidence writer and
// showed none of it. This adapter shapes `v2:observations:load` into the facts
// the panel states — how many evidence cells this Mac holds, split by
// projection phase, on which origin lane, when the newest one arrived, and
// whether any arrival was REFUSED.
//
// ── ADAPTER LAW (CLAUDE.md · renderer rules) ──────────────────────────────
// The ONLY async boundary and the ONLY place `window.api.v2.observations` is
// touched. It imports no view and no screen, and every shaping decision happens
// HERE so the section file stays a pure string function.
//
// ── NO WALL CLOCK, NO DEFAULTS ────────────────────────────────────────────
// No `Date.now()`, no zero-argument `new Date()`, no `|| 0` and no `|| false`.
// A count the payload did not carry is `null`, not zero — a caller that
// receives `null` renders a typed absence, and a caller that receives `0`
// received a real zero. The read model is explicit that "the store could not be
// read" and "the store is readable and holds nothing" are different answers, so
// this file carries BOTH through as `available` and `cells === 0` rather than
// collapsing them into one falsy.
//
// ── THE READING IS NOT RE-DERIVED HERE ────────────────────────────────────
// Which row is a cell's current evidence is decided ONCE, in the read model, by
// `MAX(capture_seq)` — never by the `superseded_by IS NULL` live-cell predicate,
// which is a write-path fact and hands back an older capture whenever the
// equal-quality fail-safe has fired. This file re-decides nothing: it counts and
// labels what that read returned.

/** The one door to the bridge. `null` when the renderer has no preload. */
function _api() {
  return (typeof window !== 'undefined' && window.api) ? window.api : null;
}

function _obj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function _arr(v) {
  return Array.isArray(v) ? v : [];
}

function _str(v) {
  return (typeof v === 'string' && v.trim() !== '') ? v.trim() : null;
}

function _int(v) {
  return Number.isInteger(v) ? v : null;
}

/**
 * The three projection phases, with the words the panel prints for them.
 *
 * The KEYS mirror the read model's `PHASE_KEYS` exactly. The LABELS are this
 * surface's, and they name what a person collected rather than which internal
 * lane produced it: "profile counts", not "Phase 1".
 */
export const PHASES = Object.freeze([
  Object.freeze({
    key: 'snapshots',
    label: 'Profile counts',
    note: 'Followers, following, posts and monthly listeners, one cell per capture day.',
  }),
  Object.freeze({
    key: 'postMetrics',
    label: 'Post metrics',
    note: 'Likes, comments, views, shares and saves, per post per capture day.',
  }),
  Object.freeze({
    key: 'comments',
    label: 'Comments',
    note: 'One cell per comment observed. The row asserts the comment existed, not a count.',
  }),
]);

/**
 * The two origin lanes, and the sentence each one is entitled to.
 *
 * `observations` HAS NO ORIGIN-DEVICE COLUMN — the read model says so and this
 * adapter repeats it rather than papering over it. `local` means this
 * WORKSPACE'S OWN ledgers claim authorship (an outbox operation, or the
 * `local_only` stamp a CSV/manual capture carries). `received` means they do
 * not, and the pull transport is the only other way a row reaches the table.
 */
export const LANES = Object.freeze({
  received: Object.freeze({
    key: 'received',
    label: 'Received from another Mac',
    note: 'Nothing in this workspace claims to have collected these — they arrived through sync.',
  }),
  local: Object.freeze({
    key: 'local',
    label: 'Collected on this workspace',
    note: 'This workspace’s own ledgers claim these: it either published them or stamped them local-only.',
  }),
});

/**
 * THE IMPORTED-SNAPSHOT HONESTY LINE (handoff D3).
 *
 * Exported as one constant so the Workspace screen's import row and this panel
 * print the SAME sentence. Two hand-typed copies is exactly how the two
 * surfaces come to make slightly different promises about the same file.
 */
export const IMPORTED_SNAPSHOT_NOTE =
  'An imported snapshot is a point-in-time copy that drifts until sync.';

/**
 * Why the lane can be wrong after a workspace import, said out loud.
 *
 * A workspace export bundles the sqlite file — `sync_outbox` included — so on a
 * Mac that imported one, the authorship ledger is the EXPORTER'S. The lane
 * therefore names the authoring WORKSPACE, not necessarily this machine. Better
 * stated than quietly true.
 */
export const LANE_CAVEAT =
  'A lane names the workspace that claims the evidence, not the Mac in front of you: '
  + 'an imported workspace brings the original’s ledgers with it.';

function _phase(raw) {
  const src = _obj(raw);
  return {
    cells: _int(src.cells),
    rows: _int(src.rows),
    latestCapturedAt: _str(src.latestCapturedAt),
    latestReceivedAt: _str(src.latestReceivedAt),
  };
}

/**
 * loadReceivedEvidenceVM(accountId) → the panel's facts.
 *
 * {
 *   available:   boolean            — the bridge answered at all
 *   read:        boolean|null       — the STORE was read (null when no bridge)
 *   reason:      string|null        — why it was not, verbatim from the read model
 *   cells:       number|null        — evidence cells held, device-wide
 *   rows:        number|null        — observation rows behind them (append-only)
 *   supersededRows: number|null
 *   subjects:    number|null
 *   phases:      { snapshots, postMetrics, comments } → { cells, rows, latestCapturedAt, latestReceivedAt }
 *   lanes:       [{ key, label, note, cells, latestCapturedAt, latestReceivedAt }]
 *   devices:     [{ deviceId, basis, cells, latestReceivedAt }]
 *   latestArrival: { receivedAt, capturedAt, lane } | null
 *   quarantine:  { rows, latestAt, reasons:[{code,count}] } | null
 *   errors:      string[]
 * }
 *
 * `accountId` is OPTIONAL and defaults to the WHOLE DEVICE — "did anything
 * cross" is a device question, and the Settings surface asking it is not scoped
 * to an artist.
 */
export async function loadReceivedEvidenceVM(accountId) {
  const api = _api();
  const errors = [];

  if (!api || !api.v2 || !api.v2.observations
    || typeof api.v2.observations.load !== 'function') {
    return {
      available: false,
      read: null,
      reason: null,
      cells: null,
      rows: null,
      supersededRows: null,
      subjects: null,
      phases: null,
      lanes: [],
      devices: [],
      latestArrival: null,
      quarantine: null,
      errors: ['observations-bridge'],
    };
  }

  let raw = null;
  try {
    raw = await api.v2.observations.load(accountId || null, null);
  } catch (_e) {
    errors.push('observations');
  }

  const src = _obj(raw);
  // The handler's own boundary refusal shape. It is NOT a read model answer, so
  // it is carried as an error rather than as `read: false` — "we sent something
  // the channel refused" and "the store could not be read" are different faults.
  if (_str(src.error)) {
    return {
      available: true,
      read: false,
      reason: _str(src.error),
      cells: null,
      rows: null,
      supersededRows: null,
      subjects: null,
      phases: null,
      lanes: [],
      devices: [],
      latestArrival: null,
      quarantine: null,
      errors: errors.concat(['observations-refused']),
    };
  }

  const available = raw != null;
  const read = available ? src.read === true : null;
  const totals = _obj(src.totals);
  const rawPhases = _obj(src.phases);

  const phases = available && read
    ? {
      snapshots: _phase(rawPhases.snapshots),
      postMetrics: _phase(rawPhases.postMetrics),
      comments: _phase(rawPhases.comments),
    }
    : null;

  // The lanes the READ returned, in the order it returned them (`received`
  // first — it is the answer this surface exists for), each joined to its
  // sentence. A lane with no rows is simply absent: printing "0 received" and
  // "0 local" side by side says less than one honest empty state does.
  const lanes = _arr(src.lanes).map((laneRaw) => {
    const lane = _obj(laneRaw);
    const key = _str(lane.lane);
    const spec = (key && LANES[key]) ? LANES[key] : null;
    return {
      key: key || 'unknown',
      label: spec ? spec.label : 'Origin not recorded',
      note: spec ? spec.note : 'This row carries no lane the app recognizes.',
      cells: _int(lane.cells),
      phases: _obj(lane.phases),
      latestCapturedAt: _str(lane.latestCapturedAt),
      latestReceivedAt: _str(lane.latestReceivedAt),
    };
  });

  const devices = _arr(src.devices).map((deviceRaw) => {
    const device = _obj(deviceRaw);
    return {
      deviceId: _str(device.deviceId),
      basis: _str(device.basis),
      cells: _int(device.cells),
      latestReceivedAt: _str(device.latestReceivedAt),
    };
  });

  const arrivalRaw = _obj(src.latestArrival);
  const latestArrival = _str(arrivalRaw.receivedAt)
    ? {
      receivedAt: _str(arrivalRaw.receivedAt),
      capturedAt: _str(arrivalRaw.capturedAt),
      lane: _str(arrivalRaw.lane),
    }
    : null;

  const quarantineRaw = src.quarantine;
  const quarantine = (quarantineRaw && typeof quarantineRaw === 'object')
    ? {
      rows: _int(_obj(quarantineRaw).rows),
      latestAt: _str(_obj(quarantineRaw).latestAt),
      reasons: _arr(_obj(quarantineRaw).reasons).map((r) => ({
        code: _str(_obj(r).code) || 'unknown',
        count: _int(_obj(r).count),
      })),
    }
    : null;

  return {
    available,
    read,
    reason: _str(src.reason),
    cells: _int(totals.cells),
    rows: _int(totals.rows),
    supersededRows: _int(totals.supersededRows),
    subjects: _int(totals.subjects),
    phases,
    lanes,
    devices,
    latestArrival,
    quarantine,
    errors,
  };
}
