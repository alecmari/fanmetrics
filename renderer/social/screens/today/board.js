// screens/today/board.js — THE TEMPLATE CONTRACT + THE INSTANCE ALGEBRA + the
// board's own card markup (U-20, mechanics M1/M5/M6/M7/M12).
//
// PORTED FROM TODAY-REFINED.html PART 3c (:6158-6242, the instance/cfg layer),
// PART 6 (:6668-6890, the card markup) and `budget()` (:4592).
//
// THE SEAM THIS FILE EXISTS TO HOLD, stated once so the five concurrent
// template batches (U-21…U-25) never have to re-derive it:
//
//     template   an entry in WIDGETS, addressed by its key (`tpl`)
//     instance   { iid, tpl, size, cfg } — what a board holds
//     iid        tpl + '#' + a monotonic counter, e.g. 'account-card#3'.
//                It is the identity for EVERYTHING: data-wid, node lookup,
//                index, drag, keyboard move, tray add, restore-alarm, save.
//
// The template contract, verbatim from the port map, PLUS the FR-7 data seam:
//   { title, tray, kicker, note, stamp, stampText, cat, desc, sizes[], multi,
//     alarm, cfgSchema[], cfgDefault, load(cfg, api), render(cfg, item, data),
//     mark, hidden, keepCfg }
//
// `title` / `kicker` / `note` / `stamp` / `mark` may each be a plain string OR a
// function of (cfg, item) — a card whose account is a knob cannot carry a fixed
// title.
//
// NO DOM, no `await`, no `window.api`, no wall clock, no inline `on*`. Every
// interactive element carries a delegated `data-action`. Every interpolated
// value that could originate outside this file (template titles, instance ids,
// migration warnings) passes through `escapeHtml`.
//
// `load()` is the ONE async member of the contract and it is NEVER called from
// this file — `handlers.js` runs it, off the render path, and hands the result
// back in as `renderBody`'s third argument. This module stays synchronous and
// pure, exactly as it was before the seam existed.

import { escapeHtml } from '../../lib.js';
import { headCluster, sourceChip } from '../../components/stamp.js';
import * as kit from '../../components/kit/index.js';
import { pack } from './pack.js';
import { icon } from '../../icons.js';
import { stampText, toIsoDate } from '../../adapters/_shared/dataset-clock.js';
import { updatedAgo, STALE_LABEL } from '../../adapters/_shared/freshness-foot.js';
import { subtitleOf, fillHintOf, sizeName, kindOf, kindIcon } from './widget-copy.js';

// ── 1 · THE REGISTRY ────────────────────────────────────────────────────────
//
// `widgets/index.js` is the barrel; each `widgets/<id>.js` calls registerWidget
// once at import. A static ESM import of a missing file breaks boot, which is
// why all 26 files exist from this unit onward — U-21…U-25 replace their own
// bodies and nothing else.

const WIDGETS = Object.create(null);

export function registerWidget(id, def) {
  if (!id || typeof id !== 'string' || !def || typeof def !== 'object') return undefined;
  const entry = { ...def, id };
  if (!Array.isArray(entry.sizes) || !entry.sizes.length) entry.sizes = ['2x1'];
  applySizeWindow(entry);
  WIDGETS[id] = entry;
  return entry;
}

export function getWidget(tpl) { return WIDGETS[tpl] || null; }
export function allWidgets() { return WIDGETS; }
export function widgetKeys() { return Object.keys(WIDGETS); }

// The migration placeholder is not a widget you can choose, so it is not part
// of the catalogue the counts and the tray describe.
export function visibleTpls() {
  return Object.keys(WIDGETS).filter((id) => !WIDGETS[id].hidden && !WIDGETS[id].galleryHidden);
}

/**
 * hideTemplatesExcept(keepIds) — 2026-09-27 optimize-16 widgets-7. Sets a
 * SEPARATE `galleryHidden` flag — deliberately NOT the `hidden` flag the
 * migration placeholder and `migrateLegacyBoard`'s "unknown template" guard
 * already used — on every registered template not in `keepIds`. Reusing
 * `hidden` was tried first and is why this function's own header still says
 * so in an earlier revision: `migrateLegacyBoard`'s guard
 * (`!def || (def.hidden && !KIND_MAP[tpl])`) reads `hidden` to mean "this
 * template does not really exist any more, wrap any placement of it in
 * `unsupported-widget`" — which is true of the migration placeholder but NOT
 * true of, say, `digest` or `account-card`: those are fully working
 * templates that a placed instance must keep rendering, just not offered for
 * a NEW placement. `galleryHidden` carries only that second, narrower
 * meaning: `visibleTpls()`/`canAdd()` honour it, `migrateLegacyBoard` does
 * not, so an existing placement of any non-7-kind template still renders
 * itself rather than falling back to the "not a template in this build"
 * placeholder.
 *
 * Runs once, at the widgets barrel's import (widgets/index.js), AFTER every
 * `registerWidget()` call has run, so it never races an import order.
 */
export function hideTemplatesExcept(keepIds) {
  const keep = new Set(keepIds || []);
  for (const id of Object.keys(WIDGETS)) {
    if (!keep.has(id)) WIDGETS[id].galleryHidden = true;
  }
}

// ── 2c · THE DECLARED SIZE WINDOW (WAVE-B-3, owner request 2026-08-20) ──────
//
// The owner's words: *"should have default size for some widgets that need to be
// bigger. not all need to be condensable into 1x1, and not all need to expand to
// 2x2."* Both halves are about a template's own DENSITY, and neither was
// expressible before: `sizes[]` was a flat legal set whose FIRST ENTRY silently
// doubled as the default, so a template whose stock-board placement was `2x2`
// but whose list happened to start at `2x1` was added from the tray at the wrong
// size, and a floor or a ceiling could only be expressed by leaving a size out
// of the list — where it reads as an oversight rather than as a refusal.
//
// THREE OPTIONAL DECLARATIONS, all in the same size grammar as `sizes`:
//
//     defaultSize   the size a NEW instance opens at (tray add, stock board,
//                   dock preview). Falls back to sizes[0] — every one of the 27
//                   templates that declares nothing keeps its exact behaviour.
//     minSize       the FLOOR. A size below it is not offered and not reachable
//                   by the size cycle: the template is declaring it cannot be
//                   drawn honestly that small, which is a different statement
//                   from having forgotten to list it.
//     maxSize       the CEILING, for the mirror case — a compact stat widget
//                   that would only grow whitespace at 2x2.
//
// THE LADDER. Sizes are ordered for clamping ONLY, by footprint and then by
// width: 1x1 < 1x2 < 2x1 < 2x2 < row. `1x2` and `2x1` are both two cells and are
// different SHAPES, so the ladder is a total order this file imposes for the one
// job of answering "which legal size is nearest to the one that was asked for" —
// it is never a claim that a portrait card is smaller than a landscape one.
//
// WHAT IT CHANGES AT RUNTIME: `registerWidget` resolves the window ONCE, at
// import, into the effective `sizes` array. Everything downstream — the size
// cycle, the tray, the config sheet's header, the migration clamp — already
// reads `def.sizes`, so there is exactly ONE place a declaration is honoured and
// no second gate anyone can forget to add. A window that would empty the list is
// IGNORED with the list left intact: a template that can render nothing is a
// worse outcome than a declaration that did not take, and a silent empty `sizes`
// would make `makeItem` return an item with `size: undefined`.
export const SIZE_LADDER = Object.freeze(['1x1', '1x2', '2x1', '2x2', 'row']);

/** The clamping rank of a size, or -1 for a size outside the grammar. */
export function sizeRank(size) { return SIZE_LADDER.indexOf(size); }

/**
 * applySizeWindow(entry) — resolve `minSize`/`maxSize`/`defaultSize` into the
 * effective `sizes` array and `defaultSize`. Mutates the registry entry, which
 * is a private copy `registerWidget` just made.
 */
function applySizeWindow(entry) {
  const lo = sizeRank(entry.minSize);
  const hi = sizeRank(entry.maxSize);
  const kept = entry.sizes.filter((s) => {
    const r = sizeRank(s);
    if (r < 0) return true; // outside the grammar: not this function's to judge
    if (lo >= 0 && r < lo) return false;
    if (hi >= 0 && r > hi) return false;
    return true;
  });
  if (kept.length) entry.sizes = kept;
  entry.defaultSize = entry.sizes.indexOf(entry.defaultSize) >= 0
    ? entry.defaultSize
    : entry.sizes[0];
  return entry;
}

/** The size a NEW instance of this template opens at. */
export function defaultSizeOf(def) {
  if (!def) return null;
  return (def.sizes && def.sizes.indexOf(def.defaultSize) >= 0) ? def.defaultSize : (def.sizes || [])[0];
}

/**
 * clampSize(def, size) → the nearest LEGAL size to `size`.
 *
 * CLAMP, NOT DISCARD (the owner's own word). The two migration sites used to
 * answer `def.sizes[0]` for any stored size the template no longer offers, which
 * turns a board saved at `2x2` into whatever the list happens to start with —
 * for a template whose window says "never smaller than 2x1" that could mean
 * REPLACING a large card with the smallest one it allows. Walking the ladder
 * instead moves a too-small size UP to the floor and a too-large one DOWN to the
 * ceiling, and keeps everything else exactly where the owner put it.
 *
 * A size outside the grammar entirely (a corrupt record, a size from a build
 * that had one this one does not) has no rung to walk from, so it falls back to
 * the declared default — which is the honest answer, and the one the migration
 * warning already says out loud.
 */
export function clampSize(def, size) {
  const sizes = (def && def.sizes) || [];
  if (sizes.indexOf(size) >= 0) return size;
  const want = sizeRank(size);
  if (want < 0) return defaultSizeOf(def);
  let best = null;
  let bestGap = Infinity;
  for (let i = 0; i < sizes.length; i += 1) {
    const r = sizeRank(sizes[i]);
    if (r < 0) continue;
    const gap = Math.abs(r - want);
    // Ties go to the LARGER size: a card that no longer fits its stored size is
    // better one rung too big than one rung too small — too big keeps the
    // content, too small drops rows out of the budget.
    if (gap < bestGap || (gap === bestGap && best !== null && sizeRank(sizes[i]) > sizeRank(best))) {
      best = sizes[i];
      bestGap = gap;
    }
  }
  return best === null ? defaultSizeOf(def) : best;
}

// ── 2 · THE RENDER BUDGET (B12) ─────────────────────────────────────────────
//
// TODAY-REFINED.html:4592-4595 verbatim. Six lines here; the CONTRACT is
// implemented 26× inside the renderers, which is why this is a shared helper
// and B12 is per-template work.
//
//   budget(item, { row: 6, '2x1': 3 }, 'row')
//
// Overflow ALWAYS renders through U-12's `moreLink()` / `morePop()` →
// "+N more <what>". A TRUNCATED LIST IS NEVER SILENTLY TRUNCATED.
export function budget(item, table, fallback) {
  const s = (item && item.size) || fallback;
  if (!table || typeof table !== 'object') return undefined;
  return Object.prototype.hasOwnProperty.call(table, s) ? table[s] : table[fallback];
}

// RENDER_SIZE — the one place a template can ask "what size am I drawing at?"
// without being handed the item. Set and cleared by `renderBody` in a
// try/finally, so a throwing renderer cannot leave a stale size behind for the
// next card.
let RENDER_SIZE = null;
export function renderSize() { return RENDER_SIZE; }

// ── 2b · THE WIDGET DATA SEAM (FABLE RULING FR-7) ───────────────────────────
//
// A template that needs a read model declares ONE optional async member:
//
//     load(cfg, api) → data          // may reject; may resolve null
//     render(cfg, item, data)        // `data` is exactly what load() resolved
//
// and NOTHING ELSE about it changes. A template with no `load` is called with
// TWO arguments exactly as before the seam existed — that is a hard contract,
// not an implementation detail: 26 templates were written against the two-arg
// call and U-21's landed batch must keep rendering byte-identically.
//
// WHO CALLS WHAT, and why it is split this way:
//   · `handlers.js` runs `load()` — it is the only module here that already
//     owns async work, the item list and the active workspace. `board.js` is
//     the pure template/markup layer and stays free of `await` (see the header).
//   · `index.js`'s route `load()` KICKS THE BATCH OFF and returns, through
//     `handlers.js`'s `beginWidgetData()`. Every placed instance already
//     carries a typed `loading` envelope by the time that returns, so the first
//     paint draws the real board geometry with each card in its own slot, and
//     each read then patches ITS OWN card as it lands (handlers.js's
//     PROGRESSIVE SETTLEMENT block; the `settling` class in §2c). It used to
//     AWAIT the whole batch, which put the slowest widget on the board in front
//     of the app's entire first paint.
//   · One widget's rejection can never sink the board: the batch is run through
//     `Promise.allSettled` and a rejection becomes a TYPED entry, not a throw.
//
// `api` — the load context. NOT `window.api`: a widget template is a view file
// and the renderer law puts every async/shaping boundary in `adapters/**`, so a
// template's `load()` calls an EXISTING adapter and uses this object only for
// SCOPE. It carries:
//
//     { accountId, workspaceId, workspaceName, datasetDate, iid, size, item }
//
// `accountId` and `workspaceId` are the same value by construction (the board's
// workspace id IS the artist/account id — see workspace.js's W4 note); both
// names are carried because adapters spell it `accountId` and this screen
// spells it `workspaceId`, and a template should not have to know that.
//
// THE ENTRY ENVELOPE, keyed by instance id (`iid`), owned by `handlers.js`:
//
//     { phase: 'loading' | 'ready' | 'error', value, error, token }
//
// keyed by INSTANCE and not by template because `load()` is handed `cfg`: two
// `pinned-release` cards pinned to two different releases are two different
// reads, and collapsing them onto the template key would paint one card with
// the other's record.

/** Does this template declare the FR-7 data seam at all? */
export function hasWidgetLoad(def) {
  return !!(def && typeof def.load === 'function');
}

/**
 * widgetLoadPlan(items) → [{ iid, tpl, def, cfg, size, item }] for the placed
 * instances whose template declares `load()`. Pure and synchronous: it decides
 * WHAT must be read, never reads anything. `handlers.js` turns the plan into a
 * `Promise.allSettled` batch.
 */
export function widgetLoadPlan(items) {
  const out = [];
  const list = Array.isArray(items) ? items : [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || !item.iid) continue;
    const def = WIDGETS[item.tpl];
    if (!hasWidgetLoad(def)) continue;
    out.push({ iid: item.iid, tpl: item.tpl, def, cfg: item.cfg || {}, size: item.size, item });
  }
  return out;
}

/**
 * trayLoadPlan() → [{ tpl, def, cfg }] for every VISIBLE template that
 * declares `load()` — the dock's own read plan, one entry per TEMPLATE
 * (never per placed instance: the tray gallery previews the template's
 * default cfg, not a board card). `dock.js`'s live-gallery rule says a tray
 * preview is "your real widget experience", which for a data-bearing
 * template means the REAL reading, not the two-arg no-data fallback — this
 * is what `handlers.js`'s `loadTrayData()` turns into a `Promise.allSettled`
 * batch, mirroring `widgetLoadPlan`'s board-side contract.
 */
export function trayLoadPlan() {
  const out = [];
  const tpls = visibleTpls();
  for (let i = 0; i < tpls.length; i += 1) {
    const tpl = tpls[i];
    const def = WIDGETS[tpl];
    if (!hasWidgetLoad(def)) continue;
    out.push({ tpl, def, cfg: defaultCfg(tpl) });
  }
  return out;
}

// ── 2c · THE AVAILABILITY-GATED BOARD POLICY (owner design review, 2026-08-26)
//
// Every placed card answers one of four questions about ITSELF:
//
//   live       it has something to draw and drew it.
//   empty      it was ANSWERED and there is honestly nothing — the same
//              "read, and empty" fact `findings-adapter.js`'s own header
//              names (`read:true, generation:null`). The card still renders
//              in its normal grid slot, drawing its own honest absence —
//              this classification changes nothing about HOW it renders,
//              only how the board POLICY (below) accounts for it.
//   settling   the read is STILL IN FLIGHT. The card keeps its own grid slot
//              and draws the house typed loading state (`renderBody`'s
//              `loadingState`, a static first-load geometry — no animation
//              loop). See "THE SETTLING SPLIT" below for why this is its own
//              class and not pooled with `unserved`.
//   unserved   no reading exists, and none is coming: the FR-7 read FAILED,
//              the envelope carries no phase at all, OR — the
//              `{ read: false, ... }` convention every findings/rerun
//              template on this board returns (findings-adapter.js's own
//              THREE STATES) — the read answered "I could not read this at
//              all". `renderBoardHTML`'s view-mode branch (below) is what
//              acts on this: unserved cards do not draw N individual
//              blank boxes, they collapse into ONE parked strip.
//              `parkedStripHTML` looks the pooled items back up in
//              `opts.data` and prints a genuinely failed read as its own
//              chip state, with `entry.error`'s reason attached (item 2.6
//              fix).
//
// ── THE SETTLING SPLIT (perf/first-paint unit, 2026-08-31) ─────────────────
//
// This policy originally pooled 'loading' INTO 'unserved', on the stated
// reasoning that both are equally "not servable". That was correct for the
// world it was written in and is no longer correct for this one, for a
// mechanical reason rather than a change of taste:
//
//   THEN. `screens/today/index.js`'s route `load()` AWAITED the entire widget
//   batch before the route's first render (`await loadWidgetData()`). So by
//   construction no card was ever PAINTED at phase 'loading' on the board —
//   the pooled 'loading' branch described a state the owner could not see, and
//   pooling it cost nothing.
//
//   NOW. Today paints immediately and each widget settles into its own card,
//   so the first paint of every board is a board full of in-flight reads. Under
//   the old pooling that first paint was fourteen cards collapsed into ONE
//   parked strip, which then had to be un-parked and re-packed fourteen times
//   as the reads landed — a full board relayout per resolution, and the exact
//   opposite of what the parked strip exists to prevent.
//
// So the two facts are now separated at the point where they genuinely differ:
// "no reading exists YET, and one is on its way" is a card holding its place;
// "no reading exists and none is coming" is a card leaving the grid. The
// SETTLED classification of every envelope is byte-for-byte what it was — an
// error still parks, `read:false` still parks, a phase-less envelope still
// parks — so a fully settled board renders identically to the pre-change one.
// Only the transient, previously-unpaintable in-flight face has changed, and
// it now uses the same shared typed loading state `renderBody` already drew.
//
// This is a POLICY LAYER OVER the existing FR-7 seam, not a new contract a
// template must implement. No template file changes: the seam already
// carries everything this needs — `hasWidgetLoad`/the envelope's `phase` for
// "has this read landed at all", and the `{ read, ...}` shape every
// findings/rerun template already returns for "did IT find a reading". A
// template with no `load()` at all (most of the board — it owns its own
// render and already states its own absence in place, same as every other
// size/absence rule on this board) is always 'live': this policy only ever
// PARKS a card the FR-7 seam itself has not answered, never one a template
// chose to draw quietly.
export function classifyAvailability(def, item, entry) {
  if (!def) return 'unserved';
  if (!hasWidgetLoad(def)) return 'live';
  // `entry === undefined` is the SAME "caller is not data-aware" branch
  // `renderBody` documents above — the dock's inert preview, or a render
  // that predates the FR-7 seam entirely. It is never parked: a preview
  // draws the template's own no-data face already, in place.
  if (entry === undefined) return 'live';
  const phase = entry && entry.phase;
  // IN FLIGHT — holds its slot, draws the shared loading face. Only the
  // literal 'loading' phase takes this branch: a phase-less envelope is not a
  // read in flight, it is a malformed record, and it keeps its old home in
  // 'unserved' where a card with nothing to say belongs.
  if (phase === 'loading') return 'settling';
  // A tile that holds its place (`quiet: false`, the desk's no-reflow rule)
  // keeps its slot when its read fails and draws the kit's broken banner
  // there, in view mode as well as in edit mode.
  if (phase === 'error' && def.quiet === false) return 'failed';
  if (phase !== 'ready') return 'unserved'; // 'error', or no phase at all
  return _classifyServedValue(entry.value);
}

/**
 * SERVABLE_AVAILABILITY — the classes that keep a card in the grid.
 *
 * Named once, here, so the view-mode partition in `renderBoardHTML` and the
 * per-card settle patch in `handlers.js` can never disagree about which cards
 * the packer was given. The complement is exactly `'unserved'`.
 */
export function isServable(avail) {
  return avail !== 'unserved';
}

/**
 * _classifyServedValue(value) — the `{ read, ...payload }` convention.
 *
 * Only engages when the resolved value itself carries a boolean `read` field
 * (the findings-adapter/rerun convention every template built on it returns).
 * Anything else that reached a 'ready' phase is 'live' — the SAFE default:
 * misreading an unrecognised shape as 'live' still renders it in place,
 * exactly as it always has; misreading it as 'unserved' would be the one
 * mistake this policy may never make (real content hidden in the parked
 * strip), so an unrecognised shape never takes that branch.
 */
function _classifyServedValue(value) {
  if (!value || typeof value !== 'object' || typeof value.read !== 'boolean') return 'live';
  if (value.read === false) return 'unserved';
  return _servedPayloadIsEmpty(value) ? 'empty' : 'live';
}

/**
 * The read succeeded — is there anything IN it? Walks the payload's own
 * non-`read` keys (`rows`, `families`, `crossings`, `matchup`, `count`, …):
 * an array counts by its length, an object with a `rows` array counts by
 * THAT array's length, any other truthy scalar/object counts as content. A
 * payload with no recognisable key at all (only `read`) is empty.
 */
function _servedPayloadIsEmpty(value) {
  const keys = Object.keys(value).filter((k) => k !== 'read');
  if (!keys.length) return true;
  for (let i = 0; i < keys.length; i += 1) {
    const v = value[keys[i]];
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) { if (v.length) return false; continue; }
    if (typeof v === 'object') {
      if (Array.isArray(v.rows)) { if (v.rows.length) return false; continue; }
      return false; // a non-null object payload with no `.rows` array IS content
    }
    if (typeof v === 'number') { if (v > 0) return false; continue; }
    if (typeof v === 'boolean') { if (v) return false; continue; }
    if (typeof v === 'string') { if (v) return false; continue; }
  }
  return true;
}

/** availabilityOf(item, opts) — classify one placed item against `opts.data`. */
export function availabilityOf(item, opts = {}) {
  const def = WIDGETS[item.tpl];
  const entry = (opts.data && Object.prototype.hasOwnProperty.call(opts.data, item.iid))
    ? opts.data[item.iid]
    : undefined;
  return classifyAvailability(def, item, entry);
}

// ── 3 · INSTANCES ───────────────────────────────────────────────────────────

// Persisted, so an iid is never reused after a remove — a recycled iid would
// let a stale DOM query or a mid-flight animation address the wrong instance.
// The counter is SHARED ACROSS WORKSPACES, so an iid is unique on this device
// rather than merely unique inside one board.
let seqCounter = 0;
export function seq() { return seqCounter; }
export function setSeq(n) {
  const v = Number(n);
  if (Number.isFinite(v) && v > seqCounter) seqCounter = Math.floor(v);
}
export function nextIid(tpl) { seqCounter += 1; return tpl + '#' + seqCounter; }
export function resetSeqForTest() { seqCounter = 0; }

function isFn(v) { return typeof v === 'function'; }

export function defStr(v, cfg, item) {
  if (isFn(v)) {
    try { return v(cfg, item); } catch (_) { return ''; }
  }
  return v == null ? '' : v;
}

// `cfgDefault` may be a FUNCTION. It has to be: a template whose default names
// an account or a release cannot carry one literal across two workspaces, and a
// default that named another artist's record would be exactly the
// cross-workspace leak the workspace ruling exists to close.
export function defaultCfg(tpl) {
  const def = WIDGETS[tpl];
  if (!def || !def.cfgDefault) return {};
  const d = isFn(def.cfgDefault) ? def.cfgDefault() : def.cfgDefault;
  try { return JSON.parse(JSON.stringify(d)); } catch (_) { return {}; }
}

// Options are computed PER INSTANCE, because two things gate them: the
// instance's SIZE (A3 — an option that is not legal at this size is not offered
// at all) and the instance's own cfg (a data-shape rule, expressed as a
// DISABLED chip carrying its reason — never a hidden one).
export function knobOptions(def, knob, item) {
  let raw = [];
  if (knob && isFn(knob.options)) {
    try { raw = knob.options(item) || []; } catch (_) { raw = []; }
  }
  const size = item ? item.size : (def && def.sizes ? def.sizes[0] : null);
  return raw.filter((o) => !o.allowed || o.allowed(size));
}

/**
 * normalizeCfg(item) — validate an instance's cfg against its schema, IN SCHEMA
 * ORDER, so a later knob sees the already-normalised value of an earlier one.
 * Anything invalid falls back to the template default and then to the first
 * legal option: a stored cfg can never put an instance into a state it cannot
 * render.
 */
export function normalizeCfg(item) {
  const def = WIDGETS[item.tpl];
  // A migration placeholder's cfg is its RECORD of what used to be there, not a
  // set of knobs. Normalising it would erase the one thing it exists to keep.
  if (def && def.keepCfg) return item;
  if (!def || !def.cfgSchema) { item.cfg = {}; return item; }

  const base = defaultCfg(item.tpl);
  const given = (item.cfg && typeof item.cfg === 'object') ? item.cfg : {};
  const probe = { iid: item.iid, tpl: item.tpl, size: item.size, cfg: {} };
  Object.keys(base).forEach((k) => { probe.cfg[k] = base[k]; });

  def.cfgSchema.forEach((knob) => {
    const opts = knobOptions(def, knob, probe);
    const legal = opts.filter((o) => !o.disabled && !o.all).map((o) => o.v);
    if (knob.kind === 'multi') {
      let sel = Array.isArray(given[knob.key]) ? given[knob.key].filter((v) => legal.indexOf(v) >= 0) : [];
      if (!sel.length) sel = (base[knob.key] || []).filter((v) => legal.indexOf(v) >= 0);
      if (!sel.length && legal.length) sel = [legal[0]];
      if (knob.max && sel.length > knob.max) sel = sel.slice(0, knob.max);
      probe.cfg[knob.key] = sel;
    } else if (legal.indexOf(given[knob.key]) >= 0) {
      probe.cfg[knob.key] = given[knob.key];
    } else if (legal.indexOf(base[knob.key]) >= 0) {
      probe.cfg[knob.key] = base[knob.key];
    } else {
      probe.cfg[knob.key] = legal.length ? legal[0] : null;
    }
  });

  item.cfg = probe.cfg;
  return item;
}

export function makeItem(tpl, size, cfg) {
  const def = WIDGETS[tpl];
  if (!def) return null;
  return normalizeCfg({
    iid: nextIid(tpl),
    tpl,
    // WAVE-B-3: an unnamed size opens at the template's DECLARED default (which
    // is sizes[0] wherever nothing is declared), and a named one that is not
    // legal is clamped to the nearest rung rather than replaced by the first.
    size: size == null ? defaultSizeOf(def) : clampSize(def, size),
    cfg: cfg || defaultCfg(tpl),
  });
}

// A throwaway instance used by the tray preview and by tray search text. It is
// never added to a board and its iid is never allocated from the persisted
// counter — nothing in the dock may answer a board query.
export function probeItem(tpl, size) {
  const def = WIDGETS[tpl];
  if (!def) return null;
  return normalizeCfg({
    iid: tpl + '#preview',
    tpl,
    size: (size && def.sizes.indexOf(size) >= 0) ? size : defaultSizeOf(def),
    cfg: defaultCfg(tpl),
  });
}

export function titleOfItem(item) {
  const def = item && WIDGETS[item.tpl];
  return def ? defStr(def.title, item.cfg, item) : '';
}
export function tplTitle(tpl) { const p = probeItem(tpl); return p ? titleOfItem(p) : ''; }
export function tplKicker(tpl) {
  const p = probeItem(tpl);
  return p ? defStr(WIDGETS[tpl].kicker, p.cfg, p) : '';
}

// Label of a cfg value, for announcements. Looks in the UNFILTERED option list
// so it can still name an option that has just become illegal at this size.
export function cfgOptLabel(item, key, value) {
  const def = WIDGETS[item.tpl];
  const knob = ((def && def.cfgSchema) || []).filter((k) => k.key === key)[0];
  if (!knob || !isFn(knob.options)) return String(value);
  let raw = [];
  try { raw = knob.options(item) || []; } catch (_) { raw = []; }
  for (let i = 0; i < raw.length; i += 1) if (String(raw[i].v) === String(value)) return raw[i].lbl;
  return String(value);
}

// ── 4 · THE STOCK DEFAULT BOARD (M3) ────────────────────────────────────────
//
// Originally TODAY-REFINED.html:6341-6357 verbatim. F-10 (audit) reordered the
// top of this list: the artifact gave its largest areas to the quiet
// Digest/Alerts states while collector errors — the workspace's OWN
// collection-integrity signal and the clearest next action — sat in a smaller
// peer card, third in reading order. `collector-health` now leads: an owner
// opening Today sees what is broken and what to do about it before what
// happened passively and what the detector pass promoted. `digest` and
// `notify-findings` keep their pre-existing sizes ('row' / '2x2') and simply
// move down one slot each; `collector-health`'s size is unchanged at '2x2'
// (its widget declares `maxSize: '2x2'` — it cannot legally take 'row').
// The rules this list is still built to:
//   1. COLLECTION INTEGRITY LEADS. `collector-health` is read first; `digest`
//      and `notify-findings` (the quiet passive/promoted states) follow.
//   2. HOLE-FREE, AS A CLOSED RECTANGLE, AT 4, 2 AND 1 COLUMNS. 40 cells over
//      4 columns is exactly 10 full rows; at 2 and 1 columns every item is
//      full-width, so no hole can open. Reordering does not change total
//      cell count, so this invariant is unaffected by F-10.
//   3. READING ORDER IS AN ARGUMENT: what's broken and needs you → what
//      happened → what moved on its own → what the catalog did → the
//      movement row → the two big pictures → who reported and what ranked →
//      the two pinned things.
// 2026-09-27 optimize-16 today — THE WIDGETS BAND (part A of the Today-brief
// mock). Today's masthead/coverage/what-changed/needs-you/roster sections
// (brief-view.js) now state collection integrity, unusual moves, alerts and
// device agreement in prose — each a fact the read model already computes —
// so the equivalent CARDS are cut from the default layout: `collector-health`
// (Coverage's chips + What's missing already say what's stale), `digest` and
// `notify-findings` (What changed states the unusual moves directly),
// `movement` (What changed's per-family picks), `team-integrity` (a tenant
// fact, not a per-artist board card). Their template FILES are unchanged and
// still registered (WIDGETS) — an owner who removed them from a saved board
// layout keeps that removal; this only changes what a FRESH board starts
// with. W3 deletes the files themselves.
// 2026-09-27 optimize-16 widgets: the default band is the three designed
// kinds at M (mock NOTES.md "Widgets"). Stored boards reach it through
// migration.js v3 (migrateBoardLayout), which maps the old catalogue/posts
// templates onto these and leaves everything else exactly as it was.
// 1.9 Plan D, Today Task 12 (controller ruling 5, design review C1 and M1):
// a FRESH board is the desk only, in mockup order, at the sizes the desk's
// 168 px rows can hold. `release`, `streams` and `posts` leave the fresh
// layout and stay in the dock, one press away. A STORED board keeps every
// widget it has: migration.js layout v6 (insertDeskTiles) puts the desk in
// front of it and removes nothing.
// Live look 2 (2026-11-17): the capture tile is 1x1 (its one count, the next
// source and its one door fit; at 1x2 it was mostly blank) and Unusual moves
// is 2x1, where its bars can be read (at 1x1 they were 16 px). Same order,
// 16 cells: first-fit puts Since in the cell under the capture tile, so the
// board is whole at 1, 2 and 4 columns, and at 6 columns only the last row's
// two right cells are open (as before). A STORED board is not touched:
// migration.js keeps the v6 desk as it was (DESK_LAYOUT_V6).
export const DESK_LAYOUT = Object.freeze([
  { tpl: 'desk-streams', size: '2x2' },
  { tpl: 'desk-capture', size: '1x1' },
  { tpl: 'desk-needs', size: '1x2' },
  { tpl: 'desk-coverage', size: '2x1' },
  { tpl: 'desk-changed', size: '2x1' },
  { tpl: 'desk-next', size: '2x1' },
  { tpl: 'desk-unusual', size: '2x1' },
  { tpl: 'desk-since', size: '1x1' },
].map((x) => Object.freeze(x)));
/** The eight desk template ids, in mockup order. */
export const DESK_TPLS = Object.freeze(DESK_LAYOUT.map((x) => x.tpl));
export const DEFAULT_LAYOUT = DESK_LAYOUT;

// Fresh instances every time, with fresh iids. Reset must not resurrect the
// iids of the board it replaced (Apple bar #9 — "Reset to default" restores
// byte-identically, and identity is not part of what is restored).
export function defaultBoard() {
  return DEFAULT_LAYOUT.map((x) => makeItem(x.tpl, x.size, x.cfg)).filter(Boolean);
}

// ── 5 · BOARD-LEVEL QUERIES ─────────────────────────────────────────────────

export function indexOfIid(items, iid) {
  return (items || []).findIndex((i) => i.iid === iid);
}
export function itemOf(items, iid) {
  const i = indexOfIid(items, iid);
  return i < 0 ? null : items[i];
}
export function hasTpl(items, tpl) { return (items || []).some((i) => i.tpl === tpl); }
export function canAdd(items, tpl) {
  const d = WIDGETS[tpl];
  return !!d && !d.hidden && !d.galleryHidden && (d.multi || !hasTpl(items, tpl));
}
// Deep enough for undo: cfg holds arrays, and a shallow copy would let the undo
// snapshot and the live board share the same accounts array.
export function cloneItems(items) {
  return (items || []).map((x) => ({
    iid: x.iid, tpl: x.tpl, size: x.size, cfg: JSON.parse(JSON.stringify(x.cfg || {})),
  }));
}

// ── 6 · THE CARD MARKUP ─────────────────────────────────────────────────────

// The 2x3 grip. 24×24 hit area (Atlassian PDND's minimum when the handle is the
// primary draggable part), 10×14 of ink inside it. Drawn, not typed: it used to
// be the braille cell U+283F, which is at the mercy of whatever font in the
// fallback chain happens to carry the Braille Patterns block — six <circle>s
// always render.
export const GRIP = '<svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true" focusable="false">'
  + '<g fill="currentColor">'
  + '<circle cx="2.6" cy="3" r="1.35"/><circle cx="7.4" cy="3" r="1.35"/>'
  + '<circle cx="2.6" cy="7" r="1.35"/><circle cx="7.4" cy="7" r="1.35"/>'
  + '<circle cx="2.6" cy="11" r="1.35"/><circle cx="7.4" cy="11" r="1.35"/></g></svg>';

// Owner request 2026-08-14: clicking a widget takes you to the source of its
// data. One map, resolved per instance. In VIEW mode only — in edit mode a card
// is an object being arranged, not a door.
//
// RECORDED DEVIATION (L1) — D-U20-1. The artifact's SOURCES map holds
// `EXPLORE-REFINED.html`-style hrefs because a mockup navigates between static
// pages, and its click-away branch assigns `location.href = card.dataset.src`
// (TODAY-REFINED.html:8329-8330). This renderer navigates by delegated
// `data-action` through the app's one navigation seam, so a source is a
// `{ route, lbl }` pair: the card carries `data-src="<route>"` PLUS
// `data-action="board-src"`, and `handlers.js`'s `board-src` verb calls
// `navigateTo`. The verb enforces the artifact's three preconditions verbatim
// (not editing, nothing was open, not on a real link). Same affordance, same
// label, same destinations. Identical in kind to U-10's `.pact` and U-12's
// `moreLink` deviations.
//
// The action is emitted ONLY in VIEW mode, which is the same gate `wheadHTML`
// applies to the "explore →" chip and `20-today.css` applies to the pointer
// cursor — three statements of one rule, never three different answers.
const SRC_EXPLORE = Object.freeze({ route: 'explore', lbl: 'explore' });
const SRC_MUSIC = Object.freeze({ route: 'music', lbl: 'music' });
const SRC_CONTENT = Object.freeze({ route: 'content', lbl: 'content' });
const SRC_CONN = Object.freeze({ route: 'connections', lbl: 'connections' });
// 2026-09-27 optimize-16 widgets-7 — the Tasks kind's door. Live look 2: the
// Journal is a shell zone, not a route (screens/journal/index.js), so this
// door names a ZONE; `board-src` opens the Journal dock filtered to tasks.
const SRC_JOURNAL = Object.freeze({ zone: 'journal', lbl: 'journal' });

const SOURCES = Object.freeze({
  milestones: SRC_MUSIC,
  'quiet-gainers': SRC_MUSIC,
  'streaming-snapshot': SRC_MUSIC,
  'pinned-release': SRC_MUSIC,
  'goal-tracker': SRC_MUSIC,
  'latest-posts': SRC_CONTENT,
  'pinned-post': SRC_CONTENT,
  'saved-investigations': SRC_EXPLORE,
  'explore-pin': SRC_EXPLORE,
  'metric-chart': SRC_EXPLORE,
  'account-card': SRC_EXPLORE,
  // 2026-09-27 optimize-16 widgets-7 — the four kinds this batch added/rebuilt.
  metric: SRC_EXPLORE,
  goal: SRC_MUSIC,
  tasks: SRC_JOURNAL,
  'saved-answer': SRC_EXPLORE,
});

export function sourceOf(tpl, cfg) {
  if (tpl === 'top-movers') {
    const kind = cfg && (cfg.kind || cfg.scope);
    return kind === 'accounts' ? SRC_EXPLORE : SRC_MUSIC;
  }
  // `countdown`: a date has no source page. `null` is the honest answer, and
  // the card simply is not a door.
  return SOURCES[tpl] || null;
}

/**
 * renderBody(def, item, entry) — the ONE place a template's `render()` is called
 * for the board, and therefore the one place RENDER_SIZE is set and cleared.
 *
 * A template that throws does not take the board down with it: the card renders
 * its own typed error rather than a blank, because a state the renderer cannot
 * draw is a renderer failure and a silent blank would hide it (U-09's
 * `renderTypedState` doctrine, applied at the card boundary).
 *
 * ── FR-7 · THE THIRD ARGUMENT, AND THE THREE CALLERS ───────────────────────
 *
 * `entry` is the instance's data envelope (see §2b). The branch table is the
 * whole contract, and the FIRST ROW is the compatibility guarantee:
 *
 *   def declares no load()   → def.render(cfg, item)          ← TWO args, always
 *   entry === undefined      → def.render(cfg, item)          ← caller is not
 *                                                               data-aware
 *   entry.phase 'loading'    → shared U-09 loading state
 *   entry.phase 'error'      → shared U-09 section-error state
 *   entry.phase 'ready'      → def.render(cfg, item, entry.value)
 *
 * `entry === undefined` is the DOCK's branch: `dock.js`'s `previewHTML` calls
 * `renderBody(def, probe)` for the tray's inert gallery thumbnail, and a
 * thumbnail is not a reading — it draws the template's own no-data face, which
 * is exactly what it drew before this seam and what every other template's
 * preview draws today. The board never lands here by accident: `handlers.js`
 * seeds a `loading` entry for every placed instance that declares `load()`
 * BEFORE it renders, so a placed card always carries a phase.
 *
 * The `loading` and `error` faces are drawn HERE, at the card boundary, rather
 * than delegated to each template. Two reasons, both L2: a template's own
 * absent state says "nothing was captured", which is a false claim while a read
 * is still in flight; and leaving 26 templates to each hand-write an error
 * branch guarantees at least one silent blank. The shared envelope also keeps
 * the geometry identical to every other absence on the board.
 */
export function renderBody(def, item, entry) {
  RENDER_SIZE = item.size;
  try {
    if (hasWidgetLoad(def) && entry !== undefined) {
      const phase = entry && entry.phase;
      if (phase === 'error') {
        // The reason is carried, never swallowed — but it is a REASON, not a
        // retry: this board's verb vocabulary is frozen at 19 and none of them
        // re-reads one widget, so offering a button that does nothing would be
        // worse than naming the failure plainly.
        return widgetErrorHTML(entry.error ? String(entry.error) : '');
      }
      if (phase !== 'ready') {
        // release-18 insights: a card that has shown a reading keeps showing
        // it while it re-reads (handlers.js LAST_READY), under a quiet stale
        // marker. The loading face is only for a card that never loaded.
        if (entry && entry.last !== undefined) return staleBodyHTML(def.render(item.cfg, item, entry.last));
        return widgetLoadingHTML();
      }
      const loaded = def.render(item.cfg, item, entry.value);
      return typeof loaded === 'string' ? loaded : '';
    }
    const out = def.render(item.cfg, item);
    return typeof out === 'string' ? out : '';
  } catch (err) {
    // `wfail` keeps a renderer failure out of the Quiet row (§6b): a card that
    // could not be drawn is a defect to see, not an empty state to fold away.
    return '<div class="nodata wfail"><div class="nt">This widget could not be drawn.</div>'
      + '<div class="nm">' + escapeHtml(String((err && err.message) || err)) + '</div></div>';
  } finally {
    RENDER_SIZE = null;
  }
}

/**
 * widgetErrorHTML(why) — a failed read, drawn by the kit's broken banner. The
 * reason is carried in words; the wrapper keeps `data-absence` for the hooks
 * that read a card's state off its markup.
 */
export function widgetErrorHTML(why) {
  const reason = String(why || '').trim();
  return '<div class="wfail-face" data-absence="section-error">'
    + kit.banner({ tone: 'broken', live: true, text: 'Couldn\u2019t read this card.' + (reason ? ' ' + reason : '') })
    + '</div>';
}

/**
 * widgetLoadingHTML() — a card that has never loaded: the kit's static tile
 * skeleton, which shows only after a short hold. The wrapper owns the live
 * region that says "Loading" (the skeleton itself is aria-hidden).
 */
export function widgetLoadingHTML() {
  return '<div class="wload" data-absence="loading" role="status">'
    + '<span class="kit-vh">Loading</span>' + kit.skeleton({ kind: 'tile' }) + '</div>';
}

/**
 * deskEmptyHTML(line, action) — the one empty face of a desk tile: one line
 * and at most one action, drawn by the kit. `action` is { label, action,
 * dataAttrs, kind } or null.
 */
export function deskEmptyHTML(line, action) {
  return kit.emptyState({ line, action: action || null });
}

/**
 * frameHTML(opts) — the one widget frame, a kit tray holding one raised card.
 * `label` is the tray's label, `actions` the head-right, `body` the card's
 * content. The card sits on the inverse plane when `inverse` is true.
 */
function frameHTML({ id, label, actions, body, inverse, attrs }) {
  return kit.tray({
    id,
    label,
    actions,
    cls: 'wtray',
    attrs,
    body: kit.card({ body, inverse: inverse === true, cls: 'wcardface' }),
  });
}

/** wheadClusterHTML(def, live, item, opts) — the head's right side: source chip, mark and ⓘ (`wsrc · mark · stamp`). */
export function wheadClusterHTML(def, live, item, opts = {}) {
  const cfg = item ? item.cfg : {};
  const ttl = defStr(def.title, cfg, item);
  const note = defStr(def.note, cfg, item);
  const fresh = freshTextOf(def, item);
  const info = (live && note && item)
    ? '<button class="winfo" type="button" data-action="pop"' + kit.popPressAttrs({ pop: 'w:' + item.iid })
      + ' aria-label="' + escapeHtml('About ' + ttl + (fresh ? '. ' + fresh : '')) + '"'
      + ' title="' + escapeHtml('How this is measured' + (fresh ? ' · ' + fresh : '')) + '">'
      + '<span aria-hidden="true">ⓘ</span></button>'
    : '';
  const src = (live && item && !opts.editing) ? sourceOf(item.tpl, cfg) : null;
  const mark = ((item && def.mark && live) ? defStr(def.mark, cfg, item) : '')
    + (live && opts.stale ? staleMarkHTML() : '');
  return headCluster({ src: src ? sourceChip(src.lbl) : '', mark, stamp: info });
}

/**
 * wheadHTML(def, live, item, opts) — one head builder for the board AND the
 * tray, so a preview can never grow a different header from the widget it
 * previews. `live` is false in the tray: the stamp renders as inert text there,
 * because nothing inside the dock may answer a board query or open a board
 * popover.
 *
 * A3, app-wide: THE KICKER LEAVES THE FACE. Every face is title + data + as-of.
 * The kicker string it used to print is carried verbatim into the stamp's ⓘ by
 * `pop-keys.js`'s `w:` builder — moved, never deleted.
 *
 * `def.mark` is the ONE bound exception, and it is not a kicker: it is a compact
 * on-face honesty marker (movement's "windows vary ⓘ") — a statement the widget
 * is not allowed to be read without. B6: one right-side cluster, in one order,
 * `wsrc · mark · stamp`, built by U-12's `headCluster`.
 */
export function wheadHTML(def, live, item, opts = {}) {
  const cfg = item ? item.cfg : {};
  const ttl = defStr(def.title, cfg, item);
  const tpl = item ? item.tpl : def.id;
  // 2026-09-27 optimize-16 widgets: the three designed kinds draw their own
  // window line in the body (wk-anatomy.js bodyHTML's `.wk-win`), so the head
  // stays title-only — a second subtitle line here would just repeat it.
  const sub = (tpl === 'streams' || tpl === 'release' || tpl === 'posts') ? '' : subtitleOf(tpl, cfg);
  const kind = kindOf(tpl);

  // optimize-16 · U14 (2026-09-24) — THE "AS OF" KICKER LEAVES THE HEAD.
  // Freshness is stated ONCE for the whole board (view.js's kicker, "data
  // through <date> UTC"); each card keeps its own capture date as a quiet
  // footnote that shows on hover/focus (`freshnessFootHTML`, below) and on the
  // ⓘ's name and popover — moved, never deleted. The ⓘ stays a live button only
  // where the widget HAS a method note and is on the board, exactly as the old
  // stamp did; in the tray nothing may open a board popover.
  const clusterHtml = wheadClusterHTML(def, live, item, opts);

  return '<div class="whead"><div class="wtitles">'
    + '<div class="wtrow"><span class="wglyph" aria-hidden="true">'
      + icon(kindIcon(kind), { size: 13 }) + '</span>'
      + '<div class="wtitle" title="' + escapeHtml(ttl) + '">' + escapeHtml(ttl) + '</div></div>'
    + (sub ? '<div class="wsub" title="' + escapeHtml(sub) + '">' + escapeHtml(sub) + '</div>' : '')
    + '</div>'
    + clusterHtml
    + '</div>';
}

/** headActionsOf(def, item, entry) — the template's `headActions(cfg, item, data)` hook, or ''. */
function headActionsOf(def, item, entry) {
  if (!def || typeof def.headActions !== 'function') return '';
  try {
    const data = entry && entry.phase === 'ready' ? entry.value : (entry && entry.last !== undefined ? entry.last : undefined);
    const out = def.headActions(item.cfg, item, data);
    return typeof out === 'string' ? out : '';
  } catch (_) {
    return '';
  }
}

/**
 * freshTextOf(def, item) → the card's own freshness sentence ("As of
 * 2026-09-24", or the template's own statement such as "Local · not a
 * capture"), sentence-cased. Same inputs the old head stamp read.
 */
export function freshTextOf(def, item) {
  if (!def) return '';
  const cfg = item ? item.cfg : {};
  const override = defStr(def.stampText, cfg, item) || '';
  const iso = defStr(def.stamp, cfg, item) || null;
  const raw = override || stampText(iso) || '';
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '';
}

/**
 * freshnessFootHTML(def, item, opts) — the per-card footnote.
 *
 * release-18 insights (2026-10-26): a card whose stamp is a capture date now
 * says how long ago that was — "Updated 2 days ago", "Updated 5 min ago" — in
 * the format kernel's one age ladder, with the exact "As of …" sentence kept on
 * its title. A template's own statement ("Local · not a capture") prints as
 * before. `opts.now` is the test seam; the kernel's clock is the default.
 */
export function freshnessFootHTML(def, item, opts = {}) {
  const fresh = freshTextOf(def, item);
  if (!fresh) return '';
  const cfg = item ? item.cfg : {};
  const override = def ? (defStr(def.stampText, cfg, item) || '') : '';
  const iso = !override && def ? (defStr(def.stamp, cfg, item) || null) : null;
  const ago = iso && toIsoDate(iso) ? updatedAgo(iso, { now: opts.now == null ? null : opts.now }) : '';
  if (ago) {
    return '<div class="wfresh"><span class="ins-updated" title="' + escapeHtml(fresh) + '">'
      + escapeHtml(ago) + '</span></div>';
  }
  return '<div class="wfresh">' + escapeHtml(fresh) + '</div>';
}

/**
 * staleBodyHTML(body) — a re-reading card's last body, kept on screen (never a
 * skeleton, never a colour change of the numbers). aria-busy says the region
 * is updating. Fix round 2: the visible marker moved to the card's HEAD
 * (staleMarkHTML, beside the source chip) — drawn over the body it covered the
 * right end of a headline or a KPI figure — and it is no longer a per-card
 * live region: a 14-card board re-reading after a sync announced "Refreshing"
 * fourteen times.
 */
export function staleBodyHTML(body) {
  return '<div class="ins-stale" data-fresh-state="stale" aria-busy="true">'
    + (typeof body === 'string' ? body : '') + '</div>';
}

/** staleMarkHTML() — the quiet "Refreshing" mark a re-reading card's head wears. */
export function staleMarkHTML() {
  return '<span class="ins-stale-mark" title="' + escapeHtml(STALE_LABEL) + '">'
    + '<span class="ins-stale-dot" aria-hidden="true"></span>Refreshing</span>';
}

/** isStaleEntry(def, entry) — the card is re-reading with its last reading on screen. */
export function isStaleEntry(def, entry) {
  return !!(def && hasWidgetLoad(def) && entry && entry.phase !== 'ready' && entry.phase !== 'error'
    && entry.last !== undefined);
}

/**
 * widgetHTML(item, p, opts) — one placed card.
 *
 * `data-wid` carries the INSTANCE id. The attribute name is unchanged from the
 * artifact on purpose: the drag engine, the keyboard move and every node lookup
 * address widgets through it. `data-tpl` rides along for CSS/debugging and is
 * NEVER used as an identity.
 *
 * FR-7: `opts.data` is the iid-keyed envelope map. Looked up by `data-wid`'s own
 * value for the same reason everything else on this board is — the instance is
 * the identity, and two instances of one template hold two different reads.
 * Absent map ⇒ `undefined` entry ⇒ the pre-seam two-arg render (see renderBody).
 */
export function widgetHTML(item, p, opts = {}, preBody) {
  const def = WIDGETS[item.tpl];
  if (!def) return '';
  const entry = (opts.data && Object.prototype.hasOwnProperty.call(opts.data, item.iid))
    ? opts.data[item.iid]
    : undefined;
  const editing = !!opts.editing;
  const ttl = titleOfItem(item);
  const src = sourceOf(item.tpl, item.cfg);
  // The availability-gated board policy's own attribute (§2c). Computed here,
  // once, off the same `entry` this card already resolved, so a card's stated
  // status can never drift from the classification `renderBoardHTML` used to
  // decide whether this card was even offered a grid slot.
  const avail = classifyAvailability(def, item, entry);

  const style = 'grid-column:' + (p.c + 1) + ' / span ' + p.w
    + ';grid-row:' + (p.r + 1) + ' / span ' + p.h;

  // The frame's head-right: the template's own `headActions` hook in view mode
  // (edit mode keeps the board's resize and remove controls, drawn below), then
  // the source chip, mark and the ⓘ. The title is the tray's label.
  const sub = (item.tpl === 'streams' || item.tpl === 'release' || item.tpl === 'posts') ? '' : subtitleOf(item.tpl, item.cfg);
  const headRight = (editing ? '' : headActionsOf(def, item, entry))
    + wheadClusterHTML(def, true, item, { editing, stale: isStaleEntry(def, entry) });

  return '<section class="wcard" data-wid="' + escapeHtml(item.iid) + '"'
      + ' data-tpl="' + escapeHtml(item.tpl) + '"'
      + ' data-size="' + escapeHtml(item.size) + '"'
      + ' data-avail="' + escapeHtml(avail) + '"'
      + ' data-kind="' + escapeHtml(kindOf(item.tpl)) + '"'
      + (src ? ' data-src="' + escapeHtml(src.route || src.zone) + '"' : '')
      // D-U20-1: the card is a door ONLY in view mode. In edit mode it is an
      // object being arranged, so it carries no verb at all — the affordance,
      // the cursor and the chip disappear together.
      + ((src && !editing) ? ' data-action="board-src"' : '')
      + ' style="' + style + '"'
      // optimize-16 · item 13: the card is the box a chart readout must stay
      // inside (the Trends tooltip was spilling onto the Posts card beside it).
      // components/chart-tooltip.js clamps to the nearest [data-tip-bounds].
      + ' data-tip-bounds'
      // optimize-16 · U14 (motion D): the entrance marker. Emitted only by the
      // FULL page render (view.js passes `enter`), never by the in-place
      // rerender or the settle patch, so a card fades in on a fresh navigation
      // and nowhere else (20-today.css gates it on [data-nav="fresh"]).
      + (opts.enter ? ' data-enter' : '')
      // No name on the slot: the tray inside names the region once.
      + '>'
    // The grip: six dots, drawn. It exists only under `.editing` (see the edit
    // chrome block in 20-today.css), it is the no-hold drag target (drag.js
    // arms on pointerdown and starts past 10px of travel), and being a real
    // <button> it is in the tab order for the Enter/arrows carry (keymove.js).
    + '<button class="wgrab" type="button" data-action="grab"'
      + ' data-wid="' + escapeHtml(item.iid) + '"'
      + ' aria-label="Move ' + escapeHtml(ttl) + '. Press Enter to pick up, arrow keys to place, '
      + 'Enter to drop, Escape to cancel."'
      + ' title="Drag to move">' + GRIP + '</button>'
    // 2026-09-27 optimize-16 edit-mode: the remove control is a macOS-style
    // badge — a small circle riding the card's top-left corner, the same
    // affordance a Sonoma widget's own remove (−) badge draws — rather than a
    // cluster button living inside the head. It is its OWN element, before
    // `.wtools`, so it can be positioned independently of the size/config
    // cluster (mock: edit-mode.html `.rm`). `data-action="remove"` is
    // unchanged — this is a position/shape change, not a behaviour change.
    + '<button class="wbadge-rm" type="button" data-action="remove"'
      + ' data-wid="' + escapeHtml(item.iid) + '" title="Remove"'
      + ' aria-label="Remove ' + escapeHtml(ttl) + ' from the board">−</button>'
    + '<div class="wtools">'
      // A1: the ⚙ appears only for a template that declares knobs. A widget with
      // nothing to configure does not grow a control that opens an empty sheet.
      + (def.cfgSchema
        ? '<button class="wtool cfgbtn" type="button" data-action="config"'
          + ' data-wid="' + escapeHtml(item.iid) + '" title="Edit widget"'
          + ' aria-haspopup="dialog" aria-expanded="' + (opts.cfgFor === item.iid ? 'true' : 'false') + '"'
          + ' aria-label="Configure ' + escapeHtml(ttl) + '">⚙</button>'
        : '')
      // M4, adopted as law: a template with exactly ONE truthful size hides its
      // size chip. A control whose only action is to cycle to itself is noise.
      // 2026-09-27 optimize-16 edit-mode: the chip no longer CYCLES on click —
      // it opens a size MENU (Small/Medium/Large as the template allows, Edit
      // Widget…, Remove Widget), through the existing ⓘ popover engine keyed
      // `sizemenu:<iid>` (pop-keys.js). `data-action="size"` stays so the size
      // chip is still the same delegated verb (handlers.js's `size` verb calls
      // `togglePopover`); `data-pop` is the popover's own content key.
      + (def.sizes.length > 1
        ? '<button class="wtool size" type="button" data-action="size"'
          + ' data-wid="' + escapeHtml(item.iid) + '" title="Change size"'
          // R68: press-only, like every other Today trigger; it stays a menu.
          + ' data-pop="' + escapeHtml('sizemenu:' + item.iid) + '" data-pop-press'
          + ' aria-haspopup="menu" aria-expanded="false"'
          + ' aria-label="Change size of ' + escapeHtml(ttl) + ', currently ' + escapeHtml(sizeName(item.size, true)) + '">'
          + escapeHtml(sizeName(item.size)) + '</button>'
        : '')
    + '</div>'
    + frameHTML({
      id: 'w-' + item.iid,
      label: ttl,
      actions: headRight,
      inverse: def.inverse === true,
      // Live look 2026-11-17: the describing sentence left the tile body (it
      // was cut at 1280 and repeated the title). It stays as the tile's
      // accessible description; the add-widget dock still shows it.
      attrs: sub ? { 'aria-describedby': 'w-' + item.iid + '-desc' } : undefined,
      body: (sub ? '<p class="kit-vh" id="w-' + escapeHtml(item.iid) + '-desc">' + escapeHtml(sub) + '</p>' : '')
        + '<div class="wbody">' + (typeof preBody === 'string' ? preBody : renderBody(def, item, entry)) + '</div>'
        + freshnessFootHTML(def, item),
    })
    + '</section>';
}

// ── 6b · THE QUIET ROW (optimize-16, 2026-09-24) ────────────────────────────
//
// A board of equal-weight cards spent half its area on cards whose whole body
// was an empty state — "No release is selected", "No saved Explore questions",
// "This has never been set up", "No pace findings". Each one is TRUE and each
// one is worth one line, not a 168px card. In VIEW MODE only, a card whose
// rendered body is nothing but a one-statement absence folds into ONE compact
// "Quiet" row that lists it by name with its own statement. EDIT MODE is
// untouched (every card keeps its slot, so Customize still moves, resizes and
// removes each one), and the owner's stored order and sizes are never changed:
// the moment a quiet card has something to draw it is back in the grid at its
// own place in the owner's order.
//
// WHAT COUNTS AS QUIET is read off the body the template itself rendered —
// never re-derived — so no template has to opt in and none can be misjudged by
// a second definition of "empty":
//   · the shared no-data block (`noData`) and nothing else, or
//   · the shared absence envelope in one of the four NOTHING-TO-SHOW states
//     (unconfigured · uncaptured · zero · no-results) whose body is only that
//     statement.
// A body that carries ANY control (`data-action`) is never quiet — an empty
// state with a door keeps its card so the door stays where it was. Loading,
// errors, stale, partial and every other typed state are never quiet. A
// template may opt out with `quiet: false`, and may lend its quiet line ONE
// door with `quietAction(cfg, item)` (goal-tracker's "New goal").
// 1.9 Plan B, Task 18: noData() now draws the kit's empty state inside its
// `.nodata` root (`<div class="kit-empty"><p class="kit-empty__line">…`); the
// hand-written `.nt` / `.nm` blocks elsewhere on this board keep the old
// shape. Both shapes are read, so neither stops folding into the quiet row.
const QUIET_NODATA = /^<div class="nodata(?: ndc)?">(?:<div class="nt">([\s\S]*?)<\/div>(?:<div class="nm">[\s\S]*?<\/div>)?|<div class="kit-empty"><p class="kit-empty__line">([\s\S]*?)<\/p>(?:<p class="kit-empty__note">[\s\S]*?<\/p>)?<\/div>)<\/div>$/;
const QUIET_ABSENCE = /^<div class="absence absence--(?:unconfigured|uncaptured|zero|no-results) [^>]*><div class="absence-body"><div class="nodata(?: ndc)?">(?:<div class="nt">([\s\S]*?)<\/div>|<div class="kit-empty"><p class="kit-empty__line">([\s\S]*?)<\/p>)/;

/**
 * quietStatementOf(html) → the statement markup of a quiet body, or null.
 * The markup is returned as the template's own escaped statement (the kit's
 * escaped line for noData(), `pr()` output for a hand-written `.nt`),
 * so the quiet row prints exactly the sentence the card would have printed.
 */
export function quietStatementOf(html) {
  if (typeof html !== 'string') return null;
  const s = html.trim();
  if (!s || s.indexOf('data-action=') !== -1) return null;
  let m = QUIET_NODATA.exec(s);
  if (m) return m[1] !== undefined ? m[1] : m[2];
  m = QUIET_ABSENCE.exec(s);
  return m ? (m[1] !== undefined ? m[1] : m[2]) : null;
}

/**
 * viewPartition(items, opts) → { grid: [{ item, body }], quiet: [{ item, stmt }], parked: [item] }
 *
 * The ONE view-mode classifier. `renderBoardHTML`, the settle patch and the
 * layout signature in handlers.js all read it, so the three can never disagree
 * about which cards the packer was given. Order within each group is the
 * owner's own order. A card still settling is never judged quiet — "not read
 * yet" is not "nothing to show".
 */
export function viewPartition(items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const grid = [];
  const quiet = [];
  const parked = [];
  for (let i = 0; i < list.length; i += 1) {
    const it = list[i];
    const avail = availabilityOf(it, opts);
    if (avail === 'unserved') { parked.push(it); continue; }
    const def = WIDGETS[it.tpl];
    if (!def || avail === 'settling') { grid.push({ item: it, body: null }); continue; }
    const entry = (opts.data && Object.prototype.hasOwnProperty.call(opts.data, it.iid))
      ? opts.data[it.iid]
      : undefined;
    const body = renderBody(def, it, entry);
    const stmt = def.quiet === false ? null : quietStatementOf(body);
    if (stmt) quiet.push({ item: it, stmt });
    else grid.push({ item: it, body });
  }
  return { grid, quiet, parked };
}

/** viewLayoutKey(items, opts) — what the view-mode packer was given, as a string. */
export function viewLayoutKey(items, opts = {}) {
  const part = viewPartition(items, opts);
  return part.grid.map((g) => g.item.iid).join(',')
    + '|q:' + part.quiet.map((q) => q.item.iid).join(',')
    + '|p:' + part.parked.map((it) => it.iid).join(',');
}

/** How many quiet lines one 168px grid row holds at a column count. */
// optimize-16 · U14: each quiet line now carries a second line saying what
// would fill the card, so one 168px row holds half as many lines as before.
// 2026-09-24 optimize-16 Scroll K: measured live at 1440 — a quiet item is
// ~50px tall and `.quiet-list`'s `auto-fill minmax(260px, 1fr)` lays out 3
// per line on the 4-column board (1084px), 2 on the 2-column board and 1 on
// the 1-column board, and one 168px band's body holds ONE such line. The old
// 8/4/2 estimate under-spanned the band, and `.wquiet .wbody{overflow:auto}`
// hid the shortfall as a nested 16px scroller inside the page. The band now
// spans enough rows for its lines and the body no longer scrolls.
function quietPerRow(cols) {
  if (cols >= 4) return 3;
  if (cols >= 2) return 2;
  return 1;
}

/** quietRowHTML(quiet, rowIndex, cols) — the one compact band. */
export function quietRowHTML(quiet, rowIndex, cols, enter) {
  const n = quiet.length;
  if (!n) return '';
  const c = Math.max(1, Number(cols) || 1);
  const span = Math.max(1, Math.ceil(n / quietPerRow(c)));
  const style = 'grid-column:1 / span ' + c + ';grid-row:' + (rowIndex + 1) + ' / span ' + span;
  const lines = quiet.map((q) => {
    const def = WIDGETS[q.item.tpl];
    const ttl = def ? titleOfItem(q.item) : q.item.tpl;
    const act = (def && typeof def.quietAction === 'function') ? def.quietAction(q.item.cfg, q.item) : '';
    return '<li class="quiet-item" data-wid="' + escapeHtml(q.item.iid) + '" data-tpl="'
      + escapeHtml(q.item.tpl) + '">'
      + '<span class="quiet-name">' + escapeHtml(ttl) + '</span>'
      + '<span class="quiet-state">' + q.stmt + '</span>'
      // optimize-16 · U14: say what would make the card fill (widget-copy.js).
      // A card that lends a door (`quietAction`) already names its next step.
      + ((!act && fillHintOf(q.item.tpl))
        ? '<span class="quiet-hint">' + escapeHtml(fillHintOf(q.item.tpl)) + '</span>' : '')
      + (typeof act === 'string' ? act : '')
      + '</li>';
  }).join('');
  return '<section class="wcard wquiet" data-avail="quiet" style="' + style + '"'
    + (enter ? ' data-enter' : '')
    + '>'
    + frameHTML({
      id: 'w-quiet',
      label: 'Nothing to show yet',
      body: '<div class="wsub">These widgets are on your board but have no data. Each one says what would fill it.</div>'
        + '<div class="wbody"><ul class="quiet-list">' + lines + '</ul></div>',
    })
    + '</section>';
}

/** How many grid rows the quiet band occupies (0 when there is none). */
export function quietRowSpan(n, cols) {
  if (!n) return 0;
  return Math.max(1, Math.ceil(n / quietPerRow(Math.max(1, Number(cols) || 1))));
}

/**
 * parkedStripHTML(parked, rowIndex, cols, data) — the ONE band an unserved
 * batch collapses into (§2c, rule 2). It is not a card any FR-7 template
 * drew: it is the board's OWN typed statement that these N instances have
 * not been answered yet, named individually so nothing is silently missing
 * from the grid, and grouped so N unanswered reads never draw as N separate
 * loading/blank boxes.
 *
 * ITEM 2.6 FIX (Codex cold-audit, LOW): `classifyAvailability` deliberately
 * pools 'loading' and 'error' into ONE bucket ('unserved') for the purpose of
 * deciding WHICH cards collapse into this strip — that grouping is correct,
 * a failed read is no more servable than one still in flight. But once
 * pooled, this strip used to print ONE generic sentence ("still in flight or
 * did not come back") for every chip, which silently swallowed the SQLITE_BUSY
 * (or any other) reason a genuinely failed read carried on `entry.error` —
 * a real failure rendered indistinguishably from an ordinary in-flight read.
 * `data` (the same `opts.data` FR-7 envelope map every other card reads) lets
 * this strip look up each parked item's own `entry.phase`/`entry.error` and
 * mark a failed chip distinctly, with its own short reason attached —
 * escaped, since `entry.error` is a caught error's message, not a value this
 * board controls the shape of.
 */
function parkedStripHTML(parked, rowIndex, cols, data) {
  const n = parked.length;
  let failedCount = 0;
  const chips = parked.map((it) => {
    const def = WIDGETS[it.tpl];
    const ttl = def ? titleOfItem(it) : it.tpl;
    const entry = (data && Object.prototype.hasOwnProperty.call(data, it.iid)) ? data[it.iid] : undefined;
    const failed = !!(entry && entry.phase === 'error');
    if (failed) failedCount += 1;
    const reason = (failed && entry.error) ? String(entry.error) : '';
    const cls = 'parked-chip' + (failed ? ' parked-chip--failed' : '');
    const reasonHTML = reason
      ? '<span class="parked-chip-reason">' + escapeHtml(reason) + '</span>'
      : '';
    return '<span class="' + cls + '" data-wid="' + escapeHtml(it.iid) + '" data-tpl="' + escapeHtml(it.tpl)
      + '" data-state="' + (failed ? 'failed' : 'loading') + '">'
      + '<span class="parked-chip-name">' + escapeHtml(ttl) + '</span>' + reasonHTML
      + '</span>';
  }).join('');
  const loadingCount = n - failedCount;
  const style = 'grid-column:1 / span ' + Math.max(1, Number(cols) || 1)
    + ';grid-row:' + (rowIndex + 1) + ' / span 1';
  // The summary sentence states BOTH counts by name whenever both are
  // present, rather than one blended phrase — "still in flight" is never
  // true of a widget that already failed, and "failed" is never true of one
  // still loading.
  let summary;
  if (failedCount && loadingCount) {
    summary = failedCount + ' failed to read and ' + loadingCount + ' ' + (loadingCount === 1 ? 'is' : 'are')
      + ' still in flight. Nothing is drawn as content until a read lands.';
  } else if (failedCount) {
    summary = failedCount + ' widget' + (failedCount === 1 ? '' : 's') + ' failed to read — see the reason on '
      + 'each chip above. Nothing is drawn as content for a failed read.';
  } else {
    summary = n + ' widget' + (n === 1 ? '' : 's') + ' on this board ' + (n === 1 ? 'has' : 'have')
      + ' not answered yet — the read is still in flight. Nothing is drawn as content until it does.';
  }
  return '<section class="wcard wparked" data-avail="unserved" style="' + style + '">'
    + frameHTML({
      id: 'w-parked',
      label: failedCount
        ? (failedCount === n ? 'Couldn’t read these widgets' : 'Parked, ' + failedCount + ' couldn’t be read')
        : 'Parked, waiting on a reading',
      body: '<div class="wbody"><div class="parked-list">' + chips + '</div>'
        + '<div class="nm">' + escapeHtml(summary) + '</div></div>',
    })
    + '</section>';
}

/**
 * fillLastRow(packed, cols) — VIEW MODE ONLY. A lone widget at the end of the
 * grid used to leave the rest of its row as bare background. Widen the
 * rightmost bottom-row card across the free cells to its right (only when no
 * other card occupies them). Geometry only; the item and its size are untouched.
 */
export function fillLastRow(packed, cols) {
  const placed = packed && packed.placed;
  if (!Array.isArray(placed) || !placed.length) return packed;
  const bottom = Math.max(...placed.map((p) => p.r + p.h));
  const cand = placed.filter((p) => p.r + p.h === bottom).sort((a, b) => (b.c + b.w) - (a.c + a.w))[0];
  if (!cand) return packed;
  // Live look 2026-11-17: a desk tile draws the rows its own size holds, so it
  // keeps its own width (Since at 1920 stretched to three columns).
  if (typeof cand.tpl === 'string' && cand.tpl.indexOf('desk-') === 0) return packed;
  const edge = cand.c + cand.w;
  if (edge >= cols) return packed;
  const blocked = placed.some((q) => q !== cand && q.c + q.w > edge && q.r < cand.r + cand.h && q.r + q.h > cand.r);
  if (!blocked) cand.w = cols - cand.c;
  return packed;
}

/**
 * renderBoardHTML(items, packed, opts) — the grid's children.
 *
 * Empty slots render ONLY in edit mode, one per hole from `pack()`. They are
 * geometry, not content: they are what makes a hole a real drop target.
 *
 * An empty board is not a blank: it states that the board is empty and names
 * the one control that fills it (S-3 — what is missing, why, and THE ONE
 * action). Never a fabricated card, never a silent void.
 *
 * `opts` is forwarded WHOLESALE to `widgetHTML`, which is how FR-7's
 * `opts.data` reaches the cards without a second plumbing path. Both callers —
 * `view.js`'s full-page render and `handlers.js`'s in-place `rerenderBoard()` —
 * read that map from the SAME runtime object, so an in-place edit can never
 * re-render every card empty (the failure the parked batches named).
 *
 * ── §2c · THE AVAILABILITY-GATED BOARD POLICY, VIEW MODE ONLY ──────────────
 *
 * EDIT MODE is untouched, on purpose, and takes the ORIGINAL branch below:
 * `packed` is `pack(items, cols)` computed over the FULL item list, and
 * `drag.js`/`keymove.js`/the config sheet all address a card by that same
 * (items-index === packed.placed-index) pairing. An owner arranging the
 * board must see and be able to move, resize or remove every instance on it
 * — including one that has not answered yet — so nothing here may change
 * what edit mode draws or how it is packed.
 *
 * VIEW MODE partitions `items` into servable (live/empty) and parked
 * (unserved) WITHOUT REORDERING EITHER GROUP — a plain filter over the
 * owner's own stock order (rule 3: "owner boards never auto-reorder"; rule
 * 4: "the merge flip is free by design" — a card reclassified live on its
 * NEXT render is simply back in the `servable` filter, landing exactly where
 * the owner's own order puts it among the OTHER currently-servable cards,
 * never at the front or back of the queue). The servable set is packed on
 * its own — fewer cards than the stored item count, so it earns fewer rows —
 * and, when anything was parked, ONE strip is appended after it (rule 2).
 */
export function renderBoardHTML(items, packed, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    // The empty board is the kit's empty state: one line, one action. Page-level
    // prose on the content plane, never on the backdrop.
    return '<div class="board-empty absence-plate">' + deskEmptyHTML(
      'This board has no widgets on it. Nothing is hidden and nothing failed to draw: every card was removed.',
      { label: 'Customize', action: 'edit' },
    ) + '</div>';
  }

  if (opts.editing) {
    let html = packed.placed.map((p, i) => widgetHTML(list[i], p, opts)).join('');
    html += packed.holes.map((h) => '<div class="slot" style="grid-column:' + (h.c + 1)
      + ' / span 1;grid-row:' + (h.r + 1) + ' / span 1"><span>Empty slot</span></div>').join('');
    return html;
  }

  const cols = Math.max(1, Number(opts.cols) || 4);
  // optimize-16: the partition now has THREE outcomes — the grid, the quiet
  // row (§6b) and the parked strip — and each grid body is rendered once, by
  // the partition, and handed to `widgetHTML` rather than rendered twice.
  const part = viewPartition(list, opts);
  const servable = part.grid.map((g) => g.item);
  const servedPacked = pack(servable, cols);
  fillLastRow(servedPacked, cols);
  let html = servedPacked.placed.map((p, i) => widgetHTML(servable[i], p, opts,
    part.grid[i].body === null ? undefined : part.grid[i].body)).join('');
  let row = servedPacked.rows;
  if (part.quiet.length) {
    html += quietRowHTML(part.quiet, row, cols, !!opts.enter);
    row += quietRowSpan(part.quiet.length, cols);
  }
  if (part.parked.length) html += parkedStripHTML(part.parked, row, cols, opts.data);
  return html;
}

/**
 * boardCountText(items) — the dock's live board-stats line.
 *
 * Templates and instances are DIFFERENT COUNTS and are named as different
 * counts. "9 of 15" would be a lie the moment two account cards are placed.
 */
export function boardCountText(items) {
  const list = Array.isArray(items) ? items : [];
  const total = visibleTpls().length;
  const avail = visibleTpls().filter((t) => canAdd(list, t)).length;
  return list.length + ' widget' + (list.length === 1 ? '' : 's') + ' on the board · '
    + total + ' template' + (total === 1 ? '' : 's') + ', ' + avail + ' addable';
}
