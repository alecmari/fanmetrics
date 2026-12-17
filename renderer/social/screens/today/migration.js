// screens/today/migration.js — W7, deterministic, in two parts (U-20, M14).
//
// PORTED FROM TODAY-REFINED.html:6389-6567 (`migWarn` / `pruneCfgToWorkspace` /
// `migrateLegacyBoard` / `boardStateFor`).
//
// THE ONE RULE BEHIND ALL OF IT: **nothing is ever silently deleted, silently
// substituted, or silently widened.** Every branch below either keeps what the
// owner had or emits a human-readable warning saying exactly what moved and
// why. The warnings are persisted in the boards record and carried on the
// placeholder cards' own ⓘ, so the owner can audit the migration after the
// fact rather than discovering it.
//
// PART 1 · pruneCfgToWorkspace — three rules, and the third is the one that is
//   easy to get wrong:
//     · anything the active workspace cannot serve is REMOVED from a selection;
//     · if that empties a selection which must hold at least one, the knob
//       RESETS to the resolved template's default;
//     · a pruned-but-nonempty selection is KEPT EXACTLY AS IT IS. Migration
//       never expands what the owner chose. If what survives is thinner than a
//       size can fill, the widget renders its partial state — a TRUE statement
//       about a thin selection, where a silently widened selection would be a
//       FALSE statement about what the owner asked for.
//
// PART 2 · migrateLegacyBoard — the one-time `today.layout.v2` → boards-record
//   move. The pre-workspace board BECOMES THE FIRST WORKSPACE'S BOARD,
//   VERBATIM. Branches: unknown templateId → KEPT as `unsupported-widget`;
//   duplicate of a singleton → second dropped with a warning; illegal stored
//   size → CLAMPED to the nearest legal size with a warning (WAVE-B-3: it was
//          `sizes[0]`, which for a template with a declared size window could
//          replace a large stored card with the smallest one it allows).
//
// No DOM, no `await`, no `window.api`, no wall clock.

import {
  getWidget, defaultCfg, knobOptions, defStr, normalizeCfg, nextIid, setSeq, seq, clampSize,
} from './board.js';

// Layout v6 inserts the desk as the desk was when v6 shipped. The fresh
// board's desk (board.js DESK_LAYOUT) moved on in live look 2 (2026-11-17);
// a stored board migrated later still gets the v6 desk, so no stored board
// is touched by a change to the fresh layout.
export const DESK_LAYOUT_V6 = Object.freeze([
  { tpl: 'desk-streams', size: '2x2' },
  { tpl: 'desk-capture', size: '1x2' },
  { tpl: 'desk-needs', size: '1x2' },
  { tpl: 'desk-coverage', size: '2x1' },
  { tpl: 'desk-changed', size: '2x1' },
  { tpl: 'desk-next', size: '2x1' },
  { tpl: 'desk-unusual', size: '1x1' },
  { tpl: 'desk-since', size: '1x1' },
].map((x) => Object.freeze(x)));
const DESK_LAYOUT = DESK_LAYOUT_V6;
const DESK_TPLS = Object.freeze(DESK_LAYOUT_V6.map((x) => x.tpl));
import { CHROMES, DEFAULT_CHROME, BOARD_LAYOUT_VERSION } from './persistence.js';

// ── the warning ledger ──────────────────────────────────────────────────────

let MIG_WARNINGS = [];

export function migWarn(msg) {
  if (!msg) return;
  MIG_WARNINGS.push(String(msg));
}
export function migWarnings() { return MIG_WARNINGS.slice(); }
export function setMigWarnings(list) { MIG_WARNINGS = Array.isArray(list) ? list.slice() : []; }
export function clearMigWarnings() { MIG_WARNINGS = []; }

// ── PART 1 · prune one instance's cfg to the active workspace ──────────────

/**
 * pruneCfgToWorkspace(tpl, size, given, iid, wsName) → the pruned cfg.
 *
 * `wsName` is an ARGUMENT rather than module state: the artifact reads
 * `WS().name`, and a pure function never reaches for state a screen owns.
 */
export function pruneCfgToWorkspace(tpl, size, given, iid, wsName) {
  const def = getWidget(tpl);
  if (!def || !def.cfgSchema) return {};
  const who = wsName || 'this workspace';
  const base = defaultCfg(tpl);
  const probe = { iid, tpl, size, cfg: {} };
  Object.keys(base).forEach((k) => { probe.cfg[k] = base[k]; });
  const g = (given && typeof given === 'object') ? given : {};

  def.cfgSchema.forEach((knob) => {
    const opts = knobOptions(def, knob, probe);
    const legal = opts.filter((o) => !o.disabled && !o.all).map((o) => o.v);
    const label = defStr(knob.label, probe.cfg, probe);

    if (knob.kind === 'multi') {
      const had = Array.isArray(g[knob.key]) ? g[knob.key] : [];
      const kept = had.filter((v) => legal.indexOf(v) >= 0);
      if (had.length && kept.length < had.length) {
        migWarn(tpl + ' · ' + label + ': ' + (had.length - kept.length) + ' of ' + had.length
          + ' saved selections name records that do not belong to ' + who
          + ' and were pruned out of this workspace.');
      }
      if (kept.length) {
        probe.cfg[knob.key] = (knob.max && kept.length > knob.max) ? kept.slice(0, knob.max) : kept;
      } else {
        const fromBase = (base[knob.key] || []).filter((v) => legal.indexOf(v) >= 0);
        probe.cfg[knob.key] = fromBase.length ? fromBase : (legal.length ? [legal[0]] : []);
        if (had.length) {
          migWarn(tpl + ' · ' + label + ': pruning emptied a selection that must hold at least one, '
            + 'so it was reset to this template’s default for ' + who + '.');
        }
      }
      return;
    }

    if (legal.indexOf(g[knob.key]) >= 0) {
      probe.cfg[knob.key] = g[knob.key];
      return;
    }
    probe.cfg[knob.key] = legal.indexOf(base[knob.key]) >= 0
      ? base[knob.key]
      : (legal.length ? legal[0] : null);
    if (g[knob.key] !== undefined && g[knob.key] !== null) {
      migWarn(tpl + ' · ' + label + ': the saved value “' + String(g[knob.key])
        + '” is not available in ' + who + '’s workspace, so it was reset to this template’s default.');
    }
  });

  return probe.cfg;
}

// The one sentence for one fact, shared by both resolution paths: a size that
// left `sizes[]` is a size the template cannot fill honestly.
function sizeWarning(tpl, stored, opened) {
  return tpl + ': the stored size “' + stored + '” is not a size this template can fill honestly in '
    + 'this build, so the instance opens at the nearest size it can, ' + opened + '.';
}

const UNSUPPORTED = 'unsupported-widget';

function placeholderFor(iid, tpl, storedSize) {
  return {
    iid,
    tpl: UNSUPPORTED,
    size: typeof storedSize === 'string' ? storedSize : '2x1',
    cfg: {
      was: tpl,
      wasSize: typeof storedSize === 'string' ? storedSize : null,
      warn: 'Carried over from a board saved before this build, where “' + tpl + '” was a template.',
    },
  };
}

const UNKNOWN_TPL_WARNING = (tpl) => '“' + tpl + '” is not a template in this build. The instance was '
  + 'KEPT as an unsupported-widget placeholder holding its position and its stored size; it was neither '
  + 'deleted nor replaced with a different widget.';

// ── PART 2 · the one-time legacy migration ─────────────────────────────────

/**
 * migrateLegacyBoard(legacy, wsName) → { items, chrome } | null
 *
 * `legacy` is `{ present, parsed }` from persistence.readLegacyBoard(). This
 * function NEVER touches storage: reading and never-deleting is the persistence
 * module's contract, and keeping the two apart is what makes the migration
 * testable without a browser.
 */
export function migrateLegacyBoard(legacy, wsName) {
  if (!legacy || !legacy.present) return null; // nothing saved → stock default, no warning
  const p = legacy.parsed;
  if (p === null) {
    migWarn('The saved board record could not be parsed, so nothing could be carried over from it. It has '
      + 'been left in storage untouched rather than overwritten.');
    return null;
  }
  if (!p || typeof p !== 'object' || !Array.isArray(p.items) || (p.v !== 2 && p.v !== 3)) {
    migWarn('The saved board record is not a shape this build recognises, so nothing was carried over from '
      + 'it. It has been left in storage untouched.');
    return null;
  }

  if (typeof p.seq === 'number' && Number.isFinite(p.seq) && p.seq > 0) setSeq(Math.floor(p.seq));
  if (p.v === 3) {
    p.items.forEach((it) => {
      if (!it || typeof it.iid !== 'string') return;
      setSeq(Number(String(it.iid).split('#')[1]));
    });
  }

  const seenIid = Object.create(null);
  const seenTpl = Object.create(null);
  const out = [];

  for (const it of p.items) {
    if (!it || typeof it !== 'object') {
      migWarn('One entry in the saved board was not an object at all and could not name anything to keep.');
      continue;
    }
    const tpl = (p.v === 2) ? it.id : it.tpl;
    if (typeof tpl !== 'string') {
      migWarn('One entry in the saved board named no template, so there was nothing to resolve or to keep.');
      continue;
    }
    let iid = (p.v === 2) ? (tpl + '#1') : it.iid;
    if (typeof iid !== 'string' || !iid || seenIid[iid]) iid = nextIid(tpl);
    seenIid[iid] = 1;
    setSeq(Number(String(iid).split('#')[1]));

    // 2026-09-30 optimize-16 cleanup: a widget the owner cut is dropped with a
    // stated reason instead of being parked as an unresolvable placeholder.
    if (ALL_CUT_TPLS.indexOf(tpl) >= 0) {
      migWarn('“' + tpl + '” was removed from Today in this version, so that card was not carried over.');
      continue;
    }

    const def = getWidget(tpl);

    // (b) TEMPLATE ID UNKNOWN — retained as an "unsupported widget"
    // placeholder, never deleted and never swapped for a different template.
    // 2026-09-27 optimize-16 widgets: a KIND_MAP id (streaming-snapshot,
    // top-movers, quiet-gainers, countdown, pinned-release, latest-posts,
    // pinned-post) is `hidden` from the gallery but still fully resolves here
    // — it is caught and merged by pass 3 (mapToKinds) a moment later, in
    // migrateBoardLayout. Only a template `hidden` for some OTHER reason (or
    // truly absent from the registry) becomes an unsupported placeholder.
    if (!def || (def.hidden && !Object.prototype.hasOwnProperty.call(KIND_MAP, tpl))) {
      migWarn(UNKNOWN_TPL_WARNING(tpl));
      out.push(placeholderFor(iid, tpl, it.size));
      continue;
    }
    if (!def.multi && seenTpl[tpl]) {
      migWarn('The saved board held two instances of “' + tpl + '”, which is a single-instance template in '
        + 'this build. The second was dropped; the first keeps its position.');
      continue;
    }
    seenTpl[tpl] = 1;

    const size = clampSize(def, it.size);
    if (it.size && def.sizes.indexOf(it.size) < 0) migWarn(sizeWarning(tpl, it.size, size));

    // (a) TEMPLATE RESOLVES — prune the cfg to this workspace's own records.
    const given = (p.v === 2) ? defaultCfg(tpl) : it.cfg;
    out.push({ iid, tpl, size, cfg: pruneCfgToWorkspace(tpl, size, given, iid, wsName) });
  }

  return { items: out, chrome: CHROMES.indexOf(p.chrome) >= 0 ? p.chrome : DEFAULT_CHROME };
}

// ── PART 3 · resolve one workspace's stored instances into live items ──────

/**
 * boardStateFor(record, wsId, opts) → { items, chrome }
 *
 * Same validation the legacy loader runs, minus the migration branches — a
 * record written by this build already went through them. W7(b) holds on THIS
 * path for a template id that is unknown: it is KEPT as an `unsupported-widget`
 * placeholder, never silently dropped.
 *
 * ── CONTRACT QUESTION · CQ-U20-MIG (S2 — ported as drawn, logged, NOT fixed) ─
 * It does NOT hold on the SECOND load. `unsupported-widget` is itself a
 * `hidden: true` template, so the `!def || def.hidden` branch below catches the
 * placeholder it wrote on the previous load and re-placeholders it: the
 * original `cfg.was` (the vanished template's id — the only record of WHAT was
 * carried over) is overwritten with the literal string `'unsupported-widget'`,
 * `cfg.wasSize` is overwritten with the placeholder's own size, and a FALSE
 * warning — "“unsupported-widget” is not a template in this build" — is
 * appended to `record.mig` and persisted. The ⓘ then reads
 * "Unsupported widget: unsupported-widget". Proven by round-tripping a stored
 * `{ tpl: 'a-template-that-vanished' }` through `boardStateFor` twice.
 *
 * THE ARTIFACT CARRIES THE IDENTICAL DEFECT at TODAY-REFINED.html:6531 (same
 * `if (!def || def.hidden)` guard, same `WIDGETS['unsupported-widget'].hidden`),
 * so under L1 this port is FAITHFUL and the behaviour is deliberately left
 * alone. What was wrong here was the CLAIM, not the code: this comment
 * previously asserted the invariant held unconditionally on this path. It does
 * not, and the honest scope of the guarantee is stated above.
 *
 * The fix — recognising `tpl === 'unsupported-widget'` and passing its stored
 * cfg through untouched (the artifact declares `keepCfg:true` on that very
 * template, and this guard fires before it can ever apply) — is a BEHAVIOUR
 * change to the contract and therefore an OWNER ruling, not a port decision.
 * Logged for that ruling as **CQ-U20-MIG** in
 * `docs/v5-redesign/PORT-CAMPAIGN/SCOPE-DEBT.md`; this comment and that entry
 * are one question in two places and must not drift.
 *
 * `opts.firstWsId` is the workspace the legacy top-level `chrome` belongs to
 * (it predates workspaces, so it belongs to the FIRST workspace ONLY — anyone
 * else without their own entry gets the default, never a neighbour's last pick).
 * `opts.fallbackItems` is the stock default board, passed in so this module
 * never has to know how one is built.
 */
export function boardStateFor(record, wsId, opts = {}) {
  const rec = record || {};
  const stored = rec.boards ? rec.boards[wsId] : null;

  const chromeFor = (rec.chromeBy && CHROMES.indexOf(rec.chromeBy[wsId]) >= 0)
    ? rec.chromeBy[wsId]
    : (wsId === opts.firstWsId ? (rec.chrome || DEFAULT_CHROME) : DEFAULT_CHROME);

  if (!Array.isArray(stored)) {
    return { items: (opts.fallbackItems || []).slice(), chrome: chromeFor };
  }

  const seenIid = Object.create(null);
  const seenTpl = Object.create(null);
  const items = [];

  for (const it of stored) {
    if (!it || typeof it !== 'object') continue;
    let tpl = it.tpl;
    if (typeof tpl !== 'string') continue;
    // 1.9 Plan D, Today T11 (I-T12-1): an older build that does not know the
    // desk tiles stores each one as a placeholder, and a second launch there
    // overwrites `cfg.was` with the placeholder's own id. The iid prefix
    // survives both, so a placeholder whose iid prefix or `was` names a desk
    // tile this build has becomes that desk tile again, at its stored size
    // and default settings. Only desk tiles heal this way; every other
    // placeholder stays as it is (CQ-U20-MIG is not decided here).
    let cfgIn = it.cfg;
    if (tpl === UNSUPPORTED) {
      const desk = deskTplOfPlaceholder(it);
      if (desk) { tpl = desk; cfgIn = {}; }
    }
    const def = getWidget(tpl);

    // 2026-09-27 optimize-16 widgets: see the matching note in
    // migrateLegacyBoard above — a KIND_MAP id still resolves here so
    // migrateBoardLayout's pass 3 can merge it before this path ever sees it.
    if (!def || (def.hidden && !Object.prototype.hasOwnProperty.call(KIND_MAP, tpl))) {
      let pid = it.iid;
      if (typeof pid !== 'string' || !pid || seenIid[pid]) pid = nextIid(UNSUPPORTED);
      seenIid[pid] = 1;
      migWarn(UNKNOWN_TPL_WARNING(tpl));
      items.push(placeholderFor(pid, tpl, it.size));
      continue;
    }
    if (!def.multi && seenTpl[tpl]) continue;

    let iid = it.iid;
    if (typeof iid !== 'string' || !iid || seenIid[iid]) iid = nextIid(tpl);
    seenIid[iid] = 1;
    seenTpl[tpl] = 1;
    setSeq(Number(String(iid).split('#')[1]));

    // CONSEQUENCE 2 of the B12 pruning, recorded rather than absorbed: a board
    // saved before the pruning can hold a size the template no longer offers.
    // The W7 fallback resizes it ONCE, on load, and SAYS SO. The warning is
    // deduplicated, so switching workspaces back and forth does not accumulate
    // copies of it.
    const size = clampSize(def, it.size);
    if (it.size && def.sizes.indexOf(it.size) < 0) {
      const w = sizeWarning(tpl, it.size, size);
      if (MIG_WARNINGS.indexOf(w) < 0) migWarn(w);
    }

    items.push(normalizeCfg({ iid, tpl, size, cfg: cfgIn }));
  }

  return { items, chrome: chromeFor };
}

// The desk tile a stored placeholder stands for, or null. The iid prefix is
// read first (it survives an older build's second launch), then `cfg.was`.
function deskTplOfPlaceholder(it) {
  const names = [String(it.iid).split('#')[0], it.cfg && typeof it.cfg === 'object' ? it.cfg.was : null];
  for (const n of names) {
    if (typeof n === 'string' && DESK_TPLS.indexOf(n) >= 0 && getWidget(n)) return n;
  }
  return null;
}

/** Serialise live items back to the stored shape. */
export function toStored(items) {
  return (items || []).map((i) => ({ iid: i.iid, tpl: i.tpl, size: i.size, cfg: i.cfg }));
}

/* ═══════════════════════════════════════════════════════════════════════════
   PART 3 · THE VERSIONED LAYOUT MIGRATION (B6, F-10)

   2026-09-30 optimize-16 cleanup: the F-10 REORDER described below is RETIRED
   (its only mover, `collector-health`, is a cut widget and is stripped by the
   same migration), and its exact-stock matcher with it. What remains of this
   part is the version-gated strip / kind-map / rename passes; the history is
   kept here because the reasoning about never rearranging an owner's board
   still governs those passes.

   F-10 reordered the stock board: `collector-health` — the workspace's own
   collection-integrity signal, and the clearest next action on the screen —
   was third in reading order behind the two quiet passive states, and moved to
   the front. `board.js`'s DEFAULT_LAYOUT records that ruling.

   IT ONLY EVER REACHED NEW BOARDS. An owner who already had a board — which is
   every owner who had ever opened Today — kept the old arrangement forever,
   because a stored board is replayed verbatim and DEFAULT_LAYOUT is only
   consulted when there is nothing stored. The ruling was made and then applied
   to almost nobody.

   THE MIGRATION IS DELIBERATELY TIMID, and the timidity is the whole design.
   A board is a thing the owner arranges. Reordering one because the stock
   arrangement changed is only defensible when the owner has not arranged it —
   when what is stored is, item for item and size for size, exactly the board
   we handed them. So:

     · a board that matches LEGACY_STOCK_LAYOUT EXACTLY is reordered once;
     · a board that differs in ANY respect — an item added, an item removed, an
       item resized, an item moved — is not touched, at all, ever;
     · a board already at the current layout version is not examined.

   There is no heuristic and no partial match. "Close enough to stock" is not a
   thing this function believes in: the cost of being wrong is rearranging work
   somebody did, and the cost of being conservative is that a customised board
   keeps an ordering the owner chose. That trade is not close.

   The reorder itself MOVES ITEMS, it does not rebuild them: each item keeps its
   own iid, size and cfg, and only its position in the array changes. Nothing is
   created, nothing is dropped, and `toStored` round-trips the result unchanged.
   ═══════════════════════════════════════════════════════════════════════════ */

/* 2026-09-27 optimize-16 today: the stock board as it stood BEFORE F-10.
 *
 * This USED to be derived from the current DEFAULT_LAYOUT by swapping
 * `collector-health` back to third place, on the theory that the two lists
 * could never drift apart. optimize-16 broke that theory: DEFAULT_LAYOUT was
 * cut from 14 stock widgets down to 9 (board.js), so deriving from it no
 * longer produces the historical 14-item board at all — a stored legacy
 * board would stop matching and the migration would go silent for every
 * owner who still has one.
 *
 * So this is now the LITERAL historical pre-F10 board, transcribed from the
 * last commit before the cut (27a61dea, `board.js` DEFAULT_LAYOUT) with the
 * F-10 swap undone by hand: `collector-health` was third, not first. Nothing
 * else about F-10 touched ordering or sizes.
 */
const LEGACY_STOCK_LAYOUT = Object.freeze([
  { tpl: 'digest', size: 'row' },
  { tpl: 'notify-findings', size: '2x2' },
  { tpl: 'collector-health', size: '2x2' },
  { tpl: 'quiet-gainers', size: '2x1' },
  { tpl: 'milestones', size: '2x1' },
  { tpl: 'streaming-snapshot', size: '2x1' },
  { tpl: 'badge-findings', size: '2x1' },
  { tpl: 'movement', size: 'row' },
  { tpl: 'metric-chart', size: '2x2' },
  { tpl: 'latest-posts', size: '2x2' },
  { tpl: 'team-integrity', size: '2x1' },
  { tpl: 'top-movers', size: '2x1' },
  { tpl: 'pinned-release', size: '2x1' },
  { tpl: 'explore-pin', size: '2x1' },
].map((x) => Object.freeze(x)));

/** Exposed for the migration's own tests; not read by the app. */
export function legacyStockLayout() {
  return LEGACY_STOCK_LAYOUT.map((x) => ({ tpl: x.tpl, size: x.size }));
}

/* 2026-09-27 optimize-16 today: the five stock widgets the owner cut from
 * Today (board.js DEFAULT_LAYOUT went from 14 to 9) — their content now lives
 * in the brief sections above the board, so a board that still carries them is
 * showing content twice. UNLIKE the F-10 reorder, this strip is NOT limited to
 * an exact stock match: it removes these five ids from EVERY stored board,
 * customised or not, and leaves every other item exactly where it was. There
 * is nothing to preserve about a widget the owner can no longer add back from
 * the tray under this name's old meaning — it is gone, not rearranged.
 */
const CUT_WIDGET_TPLS = Object.freeze([
  'collector-health', 'digest', 'notify-findings', 'movement', 'team-integrity',
]);

/* 2026-09-30 optimize-16 cleanup: the second owner-approved cut — six more
 * Today widgets (Signals, Runbooks, Follower mix, Head-to-head, Matchup,
 * Geography). All eleven templates were DELETED from the registry. A stored
 * board can still name one of them, and with no template to render it the
 * honest handling is the same as the first cut: strip it from every stored
 * board (layout version 4 -> 5) and say so once, rather than leaving an
 * "unsupported widget" placeholder the owner can never resolve. Every other
 * item keeps its iid, size, cfg and relative position. */
const CUT_WIDGET_TPLS_V5 = Object.freeze([
  'badge-findings', 'capture-actions', 'follower-mix', 'head-to-head',
  'cross-platform-matchup', 'geography',
]);

/** Every template id a stored board may still name that no longer exists. */
const ALL_CUT_TPLS = Object.freeze(CUT_WIDGET_TPLS.concat(CUT_WIDGET_TPLS_V5));

/**
 * stripCutWidgets(items, tpls) -> { items, removed }
 *
 * Order-preserving filter: every surviving item keeps its own iid, size and
 * cfg, and its position relative to the other survivors. Nothing is inserted,
 * nothing is resized — only the cut templates are gone.
 */
function stripCutWidgets(items, tpls) {
  if (!Array.isArray(items)) return { items, removed: [] };
  const list = tpls || CUT_WIDGET_TPLS;
  const removed = [];
  const kept = items.filter((it) => {
    if (it && list.indexOf(it.tpl) >= 0) { removed.push(it.tpl); return false; }
    return true;
  });
  return { items: kept, removed };
}

/* 2026-09-27 optimize-16 widgets: v3 — the old catalogue / posts templates
 * map onto the three designed kinds. Unlike the F-10 reorder this applies to
 * EVERY stored board, customised or not, but it only ever touches the mapped
 * ids: every other item keeps its iid, size, cfg and relative order. The
 * first mapped item of a kind takes that kind's place; later ones of the same
 * kind merge into it (the kinds are one-per-board, and a pinned choice
 * carried by a merged item is kept on the survivor). */
export const KIND_MAP = Object.freeze({
  'streaming-snapshot': 'streams', 'top-movers': 'streams', 'quiet-gainers': 'streams',
  countdown: 'release', 'pinned-release': 'release',
  'latest-posts': 'posts', 'pinned-post': 'posts',
});
const KIND_SIZES_V3 = ['1x1', '2x1', '2x2'];

function kindCfgFrom(it) {
  const c = (it && it.cfg && typeof it.cfg === 'object') ? it.cfg : {};
  if (it.tpl === 'pinned-release' && c.release != null && c.release !== '__none') return { release: c.release };
  if (it.tpl === 'pinned-post' && Array.isArray(c.posts) && c.posts.length) return { posts: c.posts.slice() };
  return {};
}

/**
 * mapToKinds(items) → { items, mapped: [tpl] }. Pure: never mutates `items`.
 */
export function mapToKinds(items) {
  if (!Array.isArray(items)) return { items, mapped: [] };
  const out = [];
  const at = Object.create(null);
  const mapped = [];
  const present = Object.create(null);
  for (const it of items) if (it && typeof it.tpl === 'string' && !KIND_MAP[it.tpl]) present[it.tpl] = 1;
  for (const it of items) {
    const kind = it && KIND_MAP[it.tpl];
    if (!kind) { out.push(it); continue; }
    mapped.push(it.tpl);
    const cfg = kindCfgFrom(it);
    if (at[kind] != null) {
      const keep = out[at[kind]];
      for (const k of Object.keys(cfg)) if (keep.cfg[k] == null) keep.cfg[k] = cfg[k];
      continue;
    }
    if (present[kind]) continue; // the board already holds this kind: merge into it
    const size = KIND_SIZES_V3.indexOf(it.size) >= 0 ? it.size : '2x1';
    at[kind] = out.length;
    out.push({ iid: nextIid(kind), tpl: kind, size, cfg });
  }
  return { items: out, mapped };
}

/* 2026-09-27 optimize-16 widgets-7 — v4: the last four old templates the
 * gallery hid land on the 7-kind system's own ids. Unlike KIND_MAP/mapToKinds
 * these four are ALL `multi: true` (several distinct instances of each are
 * legal on one board), so a v3-style merge-into-one would silently collapse
 * two different owner-configured cards into one — the never-silently-drop
 * rule this file exists to keep. RENAME_MAP is a straight tpl rename instead:
 * EVERY instance survives, one for one, with its size (clamped to the new
 * kind's legal sizes) and its cfg carried across FIELD BY FIELD where the two
 * schemas agree.
 *
 *   metric-chart        → metric        (no field agrees — metric-chart's
 *                          `accounts`/`window`/`style` have no metric.js
 *                          knob; the survivor opens on metric.js's own
 *                          default, an owner choice re-made, not lost data)
 *   goal-tracker         → goal          (`goal` carries straight across)
 *   explore-pin          → saved-answer  (see below)
 *   saved-investigations → saved-answer  (a LIST card; the survivor opens
 *                          unconfigured — the first Ask pin, if any)
 *
 * explore-pin/saved-investigations READ A DIFFERENT STORE than saved-answer:
 * `cfg.investigation` names a row in `saved_investigations` (migration 047);
 * saved-answer's `cfg.pin` names a row in `ask.pins.v1` (screens/explore/
 * ask-pins.js) — a newer, unrelated, on-this-Mac-only store with no shared
 * ids. Carrying `investigation` over as `pin` would not preserve the owner's
 * choice, it would point the survivor at a RANDOM Ask pin that happens to
 * share an id shape — a worse failure than opening unconfigured. So neither
 * old cfg is carried: the survivor opens with no pin chosen (the same "pick
 * one" empty state a fresh saved-answer card shows), and the warning below
 * names exactly this, so it is a stated fact the owner can act on, not a
 * silent drop. */
export const RENAME_MAP = Object.freeze({
  'metric-chart': 'metric',
  'goal-tracker': 'goal',
  'explore-pin': 'saved-answer',
  'saved-investigations': 'saved-answer',
});
const RENAME_CARRY_CFG = Object.freeze({
  'goal-tracker': ['goal'],
});
const RENAME_SIZES = Object.freeze({
  metric: ['1x1', '2x1', '2x2'],
  goal: ['1x1', '2x1', '2x2'],
  'saved-answer': ['1x1', '2x1', '2x2'],
});

/**
 * renameToV4Kinds(items) → { items, renamed: [{ from, to }] }. Pure.
 */
export function renameToV4Kinds(items) {
  if (!Array.isArray(items)) return { items, renamed: [] };
  const renamed = [];
  const out = items.map((it) => {
    const to = it && RENAME_MAP[it.tpl];
    if (!to) return it;
    renamed.push({ from: it.tpl, to });
    const carryKeys = RENAME_CARRY_CFG[it.tpl] || [];
    const cfg = {};
    const src = (it.cfg && typeof it.cfg === 'object') ? it.cfg : {};
    for (const k of carryKeys) if (src[k] != null) cfg[k] = src[k];
    const legal = RENAME_SIZES[to] || KIND_SIZES_V3;
    const size = legal.indexOf(it.size) >= 0 ? it.size : '2x1';
    return { iid: nextIid(to), tpl: to, size, cfg };
  });
  return { items: out, renamed };
}

/* 1.9 Plan D, Today Task 12 — v6: the desk on every board.
 *
 * Each stored board gets every desk tile it does not already hold, inserted
 * at the FRONT in mockup order, at the tile's default size and default cfg,
 * with a fresh iid. Nothing else moves: every stored entry keeps its iid,
 * size, cfg and relative order, and that includes entries this build cannot
 * use (an unknown template, a duplicate iid, a null) — they are left exactly
 * as stored for boardStateFor to handle at load, never dropped here. A desk
 * tile already on the board (any size, anywhere) is not added again. A value
 * that is not an array is not a board this code can read: it is left as it
 * is. The pass is gated by `lv`, so a tile hidden after it stays hidden. */
export { DESK_TPLS };
export const DESK_SENTENCE = 'Today now opens on eight desk tiles above your own widgets. '
  + 'Nothing you had was removed. Hide any tile from Edit widgets.';

/**
 * insertDeskTiles(items, seqRef) → { items, added: [tpl] }. Pure on `items`
 * (a new array; the stored entries are the same objects). `seqRef.seq` is
 * the iid counter: each new tile takes the next number and the counter is
 * left on the last one handed out.
 */
export function insertDeskTiles(items, seqRef) {
  if (!Array.isArray(items)) return { items, added: [] };
  const ref = seqRef && typeof seqRef === 'object' ? seqRef : { seq: 0 };
  if (!Number.isFinite(Number(ref.seq))) ref.seq = 0;
  const present = new Set();
  for (const it of items) if (it && typeof it === 'object' && typeof it.tpl === 'string') present.add(it.tpl);
  const front = [];
  for (const d of DESK_LAYOUT) {
    if (present.has(d.tpl)) continue;
    ref.seq = Math.floor(Number(ref.seq)) + 1;
    const cfg = getWidget(d.tpl) ? defaultCfg(d.tpl) : {};
    front.push({ iid: d.tpl + '#' + ref.seq, tpl: d.tpl, size: d.size, cfg: cfg && typeof cfg === 'object' ? cfg : {} });
  }
  if (!front.length) return { items, added: [] };
  return { items: front.concat(items), added: front.map((x) => x.tpl) };
}

// The highest iid number anywhere in the record, so a new iid never repeats a
// stored one even when the stored counter is behind (iids are unique on this
// device, board.js seq).
function highestIid(boards) {
  let max = 0;
  for (const k of Object.keys(boards)) {
    const list = boards[k];
    if (!Array.isArray(list)) continue;
    for (const it of list) {
      if (!it || typeof it !== 'object' || typeof it.iid !== 'string') continue;
      const n = Number(it.iid.split('#')[1]);
      if (Number.isFinite(n) && n > max) max = Math.floor(n);
    }
  }
  return max;
}

/**
 * migrateBoardLayout(record) → { changed, migrated: [wsId], skipped: [wsId] }
 *
 * MUTATES `record` in place (it is the caller's live record) and stamps
 * `record.lv`. Idempotent: a second call on the same record does nothing,
 * because the stamp is what gates it, not the board's contents.
 */
export function migrateBoardLayout(record, _wsName) {
  const out = { changed: false, migrated: [], skipped: [] };
  if (!record || typeof record !== 'object') return out;

  const at = (typeof record.lv === 'number' && Number.isFinite(record.lv)) ? record.lv : 0;
  if (at >= BOARD_LAYOUT_VERSION) return out;

  const boards = (record.boards && typeof record.boards === 'object') ? record.boards : {};
  // v6's iid counter: past the record's own, the session's and every stored iid.
  const seqRef = { seq: Math.max(Number(record.seq) || 0, seq(), highestIid(boards)) };
  // The desk sentence is said once per run, however many boards got tiles.
  let deskAdded = false;
  for (const wsId of Object.keys(boards)) {
    const items = boards[wsId];
    if (!Array.isArray(items)) continue;
    let touched = false;

    // ── pass 1 · (retired 2026-09-30) the F-10 reorder ─────────────────────
    // It only ever moved `collector-health` to the front of an exact pre-F-10
    // stock board, and that widget is cut (pass 2 strips it) — so the reorder
    // could change nothing the owner would see, and it needed the cut
    // templates' own default cfg to recognise a stock board, which no longer
    // exist. Removed rather than left as dead code.
    let working = items;

    // ── pass 2 · drop the cut widgets, from ANY board, customised or not ───
    const { items: stripped, removed } = at < 2 ? stripCutWidgets(working) : { items: working, removed: [] };
    if (removed.length) {
      working = stripped;
      touched = true;
      migWarn(
        `Your Today board had ${removed.length === 1 ? 'a widget' : `${removed.length} widgets`} `
        + 'that moved into the new weekly brief above the board, so it was removed from here — '
        + 'nothing else on your board changed.',
      );
    }

    // ── pass 2b · v5: the six widgets deleted in the second cut ───────────
    // 2026-09-30 optimize-16 cleanup.
    if (at < 5) {
      const { items: stripped2, removed: removed2 } = stripCutWidgets(working, CUT_WIDGET_TPLS_V5);
      if (removed2.length) {
        working = stripped2;
        touched = true;
        migWarn(
          `${removed2.length === 1 ? 'A widget' : `${removed2.length} widgets`} on your Today board `
          + 'no longer exist in this version, so '
          + `${removed2.length === 1 ? 'it was' : 'they were'} removed — nothing else on your board changed.`,
        );
      }
    }

    // ── pass 3 · v3: old catalogue/posts templates → the three kinds ──────
    // 2026-09-27 optimize-16 widgets.
    if (at < 3) {
      const { items: kinds, mapped } = mapToKinds(working);
      if (mapped.length) {
        working = kinds;
        touched = true;
        migWarn(
          'Streams, Release and Posts now each live in one widget, so your '
          + (mapped.length === 1 ? 'widget moved' : `${mapped.length} widgets moved`)
          + ' into them. Everything else on your board stayed where it was.',
        );
      }
    }

    // ── pass 4 · v4: the last four old templates → the 7-kind system ──────
    // 2026-09-27 optimize-16 widgets-7.
    if (at < 4) {
      const { items: renamedItems, renamed } = renameToV4Kinds(working);
      if (renamed.length) {
        working = renamedItems;
        touched = true;
        const goalN = renamed.filter((r) => r.from === 'goal-tracker').length;
        const metricN = renamed.filter((r) => r.from === 'metric-chart').length;
        const savedN = renamed.filter((r) => r.from === 'explore-pin' || r.from === 'saved-investigations').length;
        const bits = [];
        if (goalN) bits.push(`${goalN} goal ${goalN === 1 ? 'widget' : 'widgets'} → Goal`);
        if (metricN) bits.push(`${metricN} trends ${metricN === 1 ? 'widget' : 'widgets'} → Metric (reopened on its own default — the two do not share a config)`);
        if (savedN) bits.push(`${savedN} saved-question ${savedN === 1 ? 'widget' : 'widgets'} → Saved answer (reopened unconfigured — Ask pins are a different, newer store with no shared ids)`);
        migWarn(
          `The widget gallery now offers 7 kinds. ${bits.join('; ')}. `
          + 'Everything else on your board stayed where it was.',
        );
      }
    }

    // ── pass 5 · v6: the desk tiles in front of every board ───────────────
    // 1.9 Plan D, Today Task 12. Last, so the earlier passes see the board
    // as it was stored and the desk lands in front of what they left.
    if (at < 6) {
      const { items: withDesk, added } = insertDeskTiles(working, seqRef);
      if (added.length) {
        working = withDesk;
        touched = true;
        deskAdded = true;
      }
    }

    if (touched) {
      boards[wsId] = working;
      out.migrated.push(wsId);
      out.changed = true;
    } else {
      out.skipped.push(wsId);
    }
  }

  if (deskAdded) migWarn(DESK_SENTENCE);

  // The counter covers every iid handed out above (and never moves back).
  if (seqRef.seq > (Number(record.seq) || 0)) record.seq = seqRef.seq;
  setSeq(seqRef.seq);
  record.lv = BOARD_LAYOUT_VERSION;
  out.changed = true;
  return out;
}
