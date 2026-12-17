// screens/today/widgets/quiet-gainers.js — U-21 · Findings batch.
//
// PORTED FROM TODAY-REFINED.html:3077-3126 (`WIDGETS['quiet-gainers']`), with
// the B12 PRUNE block at :3082-3084, the B12 BUDGET + A4/B5 block at
// :3086-3098 and the track CSS at :576-585 / :1139-1149.
//
// ── D-01 IS CLOSED (U7, 2026-08-27) ────────────────────────────────────────
//
// A riser is a release running above ITS OWN baseline for four consecutive
// weeks, past a MAD threshold — "pace, not an event", and explicitly "sustained
// 4 weeks · no single spike". That is a detector-pass product, and the detector
// that produces it now exists and publishes:
// `electron/v2/engine/detectors/cusum-quiet-gainer.js`, whose candidates carry
// `sustainedWeeksCount`, `weeklyDeltaMicros` and `baselineMedianMicros` — the
// exact three terms this card's contract asked for.
//
// THE SURGE MODEL IS STILL NOT WIRED, AND THE REASON IS UNCHANGED.
// `window.api.v2.surge.load` returns single-capture spikes, which is the exact
// thing a riser is defined AGAINST; rendering surges under this title would
// relabel one finding class as another (the L2 shape-invention failure).
// `briefing.load`'s `movers` are a windowed delta with no baseline to compare
// to. This card reads the cusum family and nothing else.
//
// No DOM, no `window.api`, no wall clock, no inline `on*`. `load()` is the one
// async member (board.js §2b's FR-7 seam) and it reaches an ADAPTER.

import { registerWidget, budget } from '../board.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { absentHere, absentNote, neverConfiguredState, noData } from '../../../components/absence.js';
import { morePop } from '../../../components/chips.js';
import { registerPopKeys, popKicker, popBody, popMeta, popList } from '../../../components/popover-content.js';
import { escapeHtml } from '../../../lib.js';
import { datasetDate } from '../../../adapters/_shared/dataset-clock.js';
import {
  loadFindingsVM, peekFindingsVM, riserRows, passRanOf, findingsState, onRecordRows, offFaceBreakdown, FINDINGS_STATES,
} from '../../../adapters/findings-adapter.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

/**
 * passRan(data) → true | false | null — migration 053's durable fact.
 *
 * The empty branch below used to turn on `rows.length` alone and print "The
 * detector pass over <artist>'s captures ran and no series sustained that for
 * four weeks" for an account no pass had ever been run over. "No series
 * sustained a four-week rise" is a MEASUREMENT, and a card may only report one
 * that was taken. `digest.js` is the reference reading of the stored fact;
 * `read:false` stays its own state and takes the branch above this one.
 */
function passRan(data) {
  if (data && typeof data.passRan === 'boolean') return data.passRan;
  return passRanOf(peekFindingsVM(activeWorkspaceId()));
}

/**
 * The method note's fixed rule statement — a claim about the RULE, true whether
 * or not this workspace has rows. Ported verbatim, and prefixed to every branch
 * of `note()` rather than replaced by any of them.
 */
const RULE = '4 consecutive weeks above baseline + MAD threshold. The rise accumulated week over week '
  + 'rather than arriving in one capture — pace, not an event.';

/** The no-riser clause, chosen by whether a pass is actually on record. */
function emptyPaceSentence(ran) {
  if (ran === true) {
    return 'The detector pass over ' + ws() + '’s captures ran and no series sustained that for four '
      + 'weeks this pass.';
  }
  if (ran === false) {
    return 'No detector pass is on record for ' + ws() + ', so no series has been measured against its '
      + 'own baseline. That is a pass that has not run — not a pass that ran and found no sustained rise.';
  }
  return 'The roster for ' + ws() + ' holds no sustained rise, and whether a detector pass has ever run '
    + 'over it is not recorded on this device. Neither “nothing sustained” nor “nothing has run” can be '
    + 'claimed.';
}

/**
 * risers(data) → `[{ t, now, base, mult }]` | null.
 *
 * The contract this seam was parked against, now fulfilled:
 *   t     the entity's display name (a release title, or a named account)
 *   now   the current per-week figure (integer, from `weeklyDeltaMicros`)
 *   base  that entity's OWN baseline per-week figure (`baselineMedianMicros`)
 *   mult  the pace phrase, a FLOORED BigInt ratio of those same two measured
 *         terms — never an estimate, and stated as an absence where the
 *         baseline is zero rather than printed as ∞ or 0×
 *
 * The two bars are scaled against the LARGEST `now` on screen, so two risers
 * compare honestly against each other and never against a fabricated ceiling.
 * The adapter therefore emits a row ONLY when both figures were measured — a
 * null `now` would make `Math.max` return NaN and poison every bar on the card.
 *
 * `null` means NO READING; `[]` means the pass ran and no series sustained.
 */
function risers(data) {
  if (data && Array.isArray(data.rows)) return data.rows;
  return riserRows(peekFindingsVM(activeWorkspaceId()));
}

// ── WHICH EMPTY, AND THE "ON RECORD" DOOR (repair round r5, 2026-09-25) ────
//
// Since w0-5 this card lists only rises that are recent (30 days of captures)
// and material (at least 10% of the artist's weekly streams on the platform).
// An empty card is then not "no series sustained a rise": on the clone Elias has
// 63 sustained rises on record and none listed. The adapter's `findingsState`
// says which empty it is, and every rise the pass published stays one click
// away in the "On record" popover (the old "+N more" door counted them all).

function riserState(data) {
  if (data && data.state && typeof data.state.kind === 'string') return data.state;
  return findingsState(peekFindingsVM(activeWorkspaceId()), 'risers');
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

function recordButton(n) {
  if (!(n > 0)) return '';
  return '<button class="wmore" type="button" data-action="pop" data-pop="risers:record" aria-expanded="false"'
    + ' aria-label="' + escapeHtml('Show all ' + plural(n, 'sustained rise', 'sustained rises') + ' on record') + '">'
    + escapeHtml('On record: ' + plural(n, 'sustained rise', 'sustained rises'))
    + '<i class="wmore__arw" aria-hidden="true">ⓘ</i></button>';
}

const NONE_RECENT = 'No recent rise large enough to show.';
// Fix round (2026-09-25): the reasons are COUNTED per row (the adapter's `off`
// breakdown), so the sentence never names a reason that does not apply.
function noneRecentWhy(state) {
  const why = offFaceBreakdown(state);
  return plural(state.onRecord, 'sustained rise is', 'sustained rises are') + ' on record'
    + (why ? ': ' + why : '') + '. Today lists a rise from the last 30 days of captures that adds at least 10% '
    + 'of the artist’s weekly streams on its platform.';
}

function risersRecordPop() {
  const rows = onRecordRows(peekFindingsVM(activeWorkspaceId()), 'risers') || [];
  if (!rows.length) return '';
  return popKicker('sustained rises on record')
    + popBody('Every sustained rise the last pass published for ' + ws() + ', newest first.')
    + popList(rows.map((r) => ({ glyph: '·', strong: r.stampLabel, text: r.ttl + (r.why ? ' · ' + r.why : '') })))
    + popMeta('Today lists a rise only when it is from the last 30 days of captures and adds at least 10% of the '
      + 'artist’s weekly streams on its platform.');
}

registerPopKeys({ 'risers:record': risersRecordPop });

registerWidget('quiet-gainers', {
  // 2026-09-27 optimize-16 widgets: merged into `streams`. Hidden from the
  // add gallery/dock; the code stays and migration.js pass 3 maps existing
  // placements onto `streams`.
  hidden: true,
  title: 'Risers',
  tray: 'Risers',
  kicker: 'pace vs own baseline · 4 weeks sustained',
  stamp: () => datasetDate(),

  /**
   * THE RULE STATEMENT IS UNCHANGED AND IS NEVER DROPPED. It now also carries
   * the ABSENT-STATE explanation when no riser is listed, because B12 pruned
   * this card to `2x1` and `1x1` — BOTH one-row sizes — and at a one-row size
   * `noData` prints the statement line alone and reads the explanation from the
   * stamp's ⓘ. This note did not carry it, so the three-state distinction the
   * render branch draws had no size at which a reader could actually see it.
   */
  note() {
    const rows = risers(null);
    if (!rows) {
      return absentNote('pace findings',
        RULE + ' The finding roster for ' + ws() + ' could not be read on this board, so no pace is '
        + 'drawn — that is an unread roster, not a workspace with no riser.',
        { stampIso: datasetDate() });
    }
    const state = riserState(null);
    if (!rows.length) {
      if (state && state.kind === FINDINGS_STATES.NONE_RECENT && state.onRecord) {
        return RULE + ' ' + NONE_RECENT + ' ' + noneRecentWhy(state);
      }
      return absentNote('pace findings', RULE + ' ' + emptyPaceSentence(passRan(null)),
        { stampIso: datasetDate() });
    }
    return RULE + (state && state.onRecord
      ? ' Listed: ' + plural(rows.length, 'recent material rise', 'recent material rises') + ' of '
        + plural(state.onRecord, 'sustained rise', 'sustained rises') + ' on record.'
      : '');
  },

  cat: 'Catalog',
  desc: 'Releases running well above their own baseline, week over week.',

  /* B12 PRUNE: 2x2 removed — two risers rendered identically at 2x1 and 2x2
     (63% ink). RESTORE CRITERION (M2): risers ≥ 3. */
  sizes: ['2x1', '1x1'],

  /* B12 BUDGET — quiet-gainers.
       1x1 : title · the value track, no pace line + `+N`
       2x1 : title · pace line · the value track + `+N`

     A4/B5 · THE OVERLAP FIX, AND ITS GENERAL FORM. The two track labels used to
     be ONE absolutely-positioned caption pinned to the right edge of the track,
     which meant its pixels and the bar's pixels were competing for the same
     strip — measurably so at every size in the C1 pass. A label may not be
     positioned over a drawing, so the track is a two-column GRID: a fixed 58px
     left gutter that holds the label, and the bar's own column beside it.
     Overlap is not avoided here, it is made structurally impossible. */
  /* FR-7 · THE DATA SEAM. One shared read (the adapter single-flights it). */
  async load(cfg, api) {
    const accountId = (api && (api.accountId || api.workspaceId)) || null;
    const vm = await loadFindingsVM(accountId);
    // `passRan` rides along so `render` never infers "the pass ran" from "no
    // series is listed" — see the accessor above.
    return { read: vm.read, rows: riserRows(vm), passRan: passRanOf(vm), state: findingsState(vm, 'risers') };
  },

  render(cfg, item, data) {
    const rows = risers(data);
    if (!rows) {
      return neverConfiguredState({
        size: item && item.size,
        stampIso: datasetDate(),
        statement: 'The finding roster could not be read.',
        explanation: 'A riser is a release running above its own baseline for four consecutive weeks. '
          + 'The roster for ' + ws() + ' did not answer on this board, so no pace is drawn and nothing '
          + 'is claimed about whether anything is rising.',
      });
    }
    const state = riserState(data);
    if (!rows.length) {
      // r5: rises on record, none recent or material — say so, keep the door.
      if (state && state.kind === FINDINGS_STATES.NONE_RECENT && state.onRecord) {
        return noData(NONE_RECENT, noneRecentWhy(state), { size: item && item.size })
          + recordButton(state.onRecord);
      }
      return absentHere('pace findings',
        'A riser is a release running above its own baseline for four consecutive weeks past a MAD '
        + 'threshold. ' + emptyPaceSentence(passRan(data)),
        { workspace: ws(), size: item && item.size, stampIso: datasetDate() });
    }
    const size = (item && item.size) || '2x1';
    const cap = budget(item, { '2x1': 1, '1x1': 1 }, '2x1');
    // Scale against the WHOLE set, not just the budgeted slice: a bar that
    // rescales when the card is resized would be a different claim at each size.
    const max = Math.max.apply(null, rows.map((r) => r.now));
    const list = rows.slice(0, cap);
    // r5: the remainder door opens every rise on record (listed or not).
    const onRecord = state && Number.isInteger(state.onRecord) ? Math.max(state.onRecord, rows.length) : rows.length;
    const rest = onRecord - list.length;
    const pct = (v) => (max > 0 ? (v / max * 100) : 0).toFixed(1);
    return list.map((r, i) => '<div class="p pc1"><div class="pt">' + escapeHtml(r.t) + '</div>'
      + (size === '1x1' ? ''
        : '<div class="pm">' + escapeHtml(String(r.now)) + '/wk vs ' + escapeHtml(String(r.base))
          + ' baseline · ' + escapeHtml(r.mult)
          + ' <button class="whyq" type="button" data-action="pop" data-pop="' + escapeHtml('why:g:' + i) + '" '
          + 'aria-expanded="false" aria-label="Rule and detail for ' + escapeHtml(r.t) + '">ⓘ</button></div>')
      // RECORDED DEVIATION (L1) — D-U21-1. The artifact staggers the two bars
      // with per-item `animation-delay:(i*70)ms` inline styles (:3120-3123).
      // The v5 design gate's check 11 forbids exactly that — a per-item mount
      // stagger is motion that carries no information — so the delays are
      // dropped and both bars draw on one shared curve. The drawing, the
      // scaling and the gutter are unchanged; only the entrance choreography
      // the gate rules against is gone.
      + '<div class="ptrk">'
      + '<span class="pl">current</span>'
      + '<span class="pb now" style="width:' + escapeHtml(pct(r.now)) + '%"></span>'
      + '<span class="pl">baseline</span>'
      + '<span class="pb base" style="width:' + escapeHtml(pct(r.base)) + '%"></span>'
      + '</div></div>').join('') + morePop(rest, 'risers:record', 'on record');
  },
});
