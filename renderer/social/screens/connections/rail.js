// screens/connections/rail.js — U-62 · the Connections binding for the run rail.
//
// Three files make this element, and the split is deliberate:
//
//   adapters/connections-runs-adapter.js  the honesty  (window, order, horizon,
//                                                       the two lanes, the foot's
//                                                       facts and its clause)
//   components/run-rail.js                the markup   (a SHARED primitive that
//                                                       knows nothing about
//                                                       Connections)
//   screens/connections/rail.js           THIS FILE    (the binding: a board
//                                                       connection → the
//                                                       primitive's input, and
//                                                       the card-slot hookup)
//
// U-60's card (`card.js`) draws blocks 6 and 7 as EMPTY containers — a
// `.crail-slot` and a `.crailfoot-slot` carrying the connection's uid — and
// exposes `setConnectionCardSlots()` as the door a sibling unit fills them
// through. Registering from THIS file, at import time, is that unit's own
// documented hookup (SD-U60V-2): the slot table is filled the moment this
// module is imported, and an unfilled slot draws nothing rather than a
// placeholder axis.
//
// THE MODULE IS NOT SELF-REACHING. `screens/connections/index.js` is U-60's
// file and `screens/index.js` is U-90's, so nothing imports this yet; the
// one-line hookup is handed over as TEXT in this unit's report, exactly as the
// run topology requires. Until that line lands, the card renders the two
// containers empty — which is the honest output, not a broken one.

import {
  buildRunRailVM,
  buildRailFootVM,
  RUN_RAIL_WIN_DAYS,
  finiteNum,
} from '../../adapters/connections-runs-adapter.js';
import { renderRunRail, renderRunRailFoot } from '../../components/run-rail.js';
import { setConnectionCardSlots } from './card.js';

/**
 * The board's snapshot date and window, read off whichever object the caller
 * has. `ctx.connectionsBoard` is what `index.js` threads onto ctx; the raw VM
 * is accepted too so a test (or a future non-route caller) can pass it directly.
 */
function _board(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  if (ctx.connectionsBoard && typeof ctx.connectionsBoard === 'object') return ctx.connectionsBoard;
  // A bare board VM passed as ctx — it is identifiable by the two keys the
  // chassis always sets, and reading it costs nothing.
  if (Object.prototype.hasOwnProperty.call(ctx, 'connections')
    && Object.prototype.hasOwnProperty.call(ctx, 'winDays')) return ctx;
  return null;
}

/**
 * railInputFromConnection(conn, i, ctx) — the ONE place Connections vocabulary
 * is translated into the primitive's vocabulary.
 *
 * The two lanes are read from two DIFFERENT fields here, and that separation is
 * the whole point of the element:
 *   - the dots come from `conn.runs`      (scrape run rows)
 *   - the tick comes from `conn.lastCaptureDate` (the freshness/snapshot lane —
 *     a human capture leaves a freshness row and NO run row at all)
 * They are never reconciled, defaulted to each other, or filled in from one
 * another when one is missing.
 */
export function railInputFromConnection(conn, i, ctx) {
  const board = _board(ctx);
  return {
    runs: (conn && Array.isArray(conn.runs)) ? conn.runs : [],
    winEnd: board ? (board.winEnd || board.generatedForDate || null) : null,
    winDays: (board && finiteNum(board.winDays)) || RUN_RAIL_WIN_DAYS,
    captureDate: (conn && conn.lastCaptureDate) || null,
    gapDays: conn ? finiteNum(conn.gapDays) : null,
    horizon: (conn && conn.runHorizon) || null,
    index: finiteNum(i) !== null ? finiteNum(i) : (conn ? (finiteNum(conn.ord) || 0) : 0),
  };
}

/** The `rail` card slot: `(conn, i, ctx) => htmlString`. */
export function renderConnectionRail(conn, i, ctx) {
  if (!conn) return '';
  const vm = buildRunRailVM(railInputFromConnection(conn, i, ctx));
  // The badge knocks the axis out behind itself, so it needs the card's own
  // ground. The collector-node card paints its own surface (U-63's `.node`
  // palette); every other card sits on `--surface`.
  const ground = conn.lane === 'node' ? 'var(--sf-raised-2)' : 'var(--sf-raised)';
  return renderRunRail(vm, { ground });
}

/** The `railFoot` card slot: `(conn, i, ctx) => htmlString`. */
export function renderConnectionRailFoot(conn, i, ctx) {
  if (!conn) return '';
  const board = _board(ctx);
  const vm = buildRailFootVM({
    runs: Array.isArray(conn.runs) ? conn.runs : [],
    winEnd: board ? (board.winEnd || board.generatedForDate || null) : null,
    gapDays: finiteNum(conn.gapDays),
    lane: conn.lane || null,
    horizon: conn.runHorizon || null,
  });
  return renderRunRailFoot(vm);
}

// ── the hookup ──────────────────────────────────────────────────────────────
// One call, at import time, filling exactly the two slots this unit owns. The
// `disposition` key is NOT passed, so U-61's registration is untouched by this
// module in either direction (`setConnectionCardSlots` only writes keys the
// caller actually supplied).
setConnectionCardSlots({
  rail: renderConnectionRail,
  railFoot: renderConnectionRailFoot,
});

/** Re-registration door, for a test that swapped the slot table out. */
export function installRunRailSlots() {
  return setConnectionCardSlots({
    rail: renderConnectionRail,
    railFoot: renderConnectionRailFoot,
  });
}
