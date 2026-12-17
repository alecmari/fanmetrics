// screens/today/widgets/milestones.js — U-21 · Findings batch.
//
// PORTED FROM TODAY-REFINED.html:2987-3040 (`WIDGETS.milestones`), with the B12
// PRUNE block at :3005-3007, the B12 BUDGET block at :3009-3011 and the row CSS
// at :503-509 / :1124-1128.
//
// ── D-01 IS CLOSED (U7, 2026-08-27) ────────────────────────────────────────
//
// A milestone here is a CROSSING: a round threshold that two consecutive
// captures straddle, dated to the crossing. That is a detector-pass product, and
// the detector now exists and publishes:
// `electron/v2/engine/detectors/milestone-ladder.js` walks a published rung
// ladder and emits one candidate per rung actually crossed, carrying
// `thresholdMicros`, `previousValueMicros` and `currentValueMicros` and a window
// whose END is the crossing capture.
//
// `window.api.v2.milestones.list` IS STILL NOT WIRED HERE, for the unchanged
// reason: it is W3's artist-scoped TIMELINE EVENTS (list/create/delete), which
// are user-authored and carry no crossing, no threshold and no pair of captures.
// Rendering those rows under this title would relabel one thing as another.
//
// CAP-FU-1 IS UNAFFECTED AND STILL BINDING. `milestoneRowHTML` may escape and
// place `row.ttl` and may not re-template it; the sentence is composed ONCE, in
// `adapters/findings-adapter.js`, from the finding's own address and evidence,
// and this file is not allowed a second opinion about it.
//
// No DOM, no `window.api`, no wall clock, no inline `on*`. `load()` is the one
// async member (board.js §2b's FR-7 seam) and it reaches an ADAPTER.

import { registerWidget, budget } from '../board.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { absentHere, absentNote, neverConfiguredState, noData } from '../../../components/absence.js';
import { morePop } from '../../../components/chips.js';
import { registerPopKeys, popKicker, popBody, popMeta, popList } from '../../../components/popover-content.js';
import { escapeHtml } from '../../../lib.js';
import { sourceLabel } from '../../../lib/source-labels.js';
import { datasetDate, asOf } from '../../../adapters/_shared/dataset-clock.js';
import {
  loadFindingsVM, peekFindingsVM, crossings as shapeCrossings, passRanOf,
  findingsState, onRecordRows, offFaceBreakdown, FINDINGS_STATES, ROUNDED_CROSSING_RULE,
} from '../../../adapters/findings-adapter.js';
import { loadPlatformMilestonesVM } from '../../../adapters/capture-extras-adapter.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

/**
 * passRan(data) → true | false | null — migration 053's durable fact.
 *
 * Both empty branches below used to turn on `rows.length` alone and print "The
 * detector pass over <artist>'s captures ran and no capture pair straddled a
 * rung" for an account no pass had ever been run over. Under CAP-FU-1's own
 * logic that is the same failure at the sentence level as re-templating a
 * crossing: the face asserts a comparison nobody made. `digest.js` is the
 * reference reading of the stored fact; `read:false` stays its own state and
 * takes the branch above these.
 */
function passRan(data) {
  if (data && typeof data.passRan === 'boolean') return data.passRan;
  return passRanOf(peekFindingsVM(activeWorkspaceId()));
}

/** The no-crossing clause, chosen by whether a pass is actually on record. */
function emptyCrossingSentence(ran) {
  if (ran === true) {
    return 'The detector pass over ' + ws() + '’s captures ran and no capture pair straddled a rung of '
      + 'the ladder this pass.';
  }
  if (ran === false) {
    return 'No detector pass is on record for ' + ws() + ', so no capture pair has been compared against '
      + 'the ladder. That is a pass that has not run — not a pass that ran and found no crossing.';
  }
  return 'The roster for ' + ws() + ' holds no crossing, and whether a detector pass has ever run over '
    + 'it is not recorded on this device. Neither “no rung was crossed” nor “nothing has run” can be '
    + 'claimed.';
}

/**
 * crossings(data) → `{ rows: [{ ttl, stampLabel }], rule, provenance }` | null.
 *
 * The contract this seam was parked against, now fulfilled:
 *   rows[].ttl         the crossing's own sentence (composed once, by the
 *                      adapter — see CAP-FU-1 above)
 *   rows[].stampLabel  the crossing DISPLAY stamp: `window.end`, the later of
 *                      the two captures, which is the first one at or above the
 *                      rung (B4 — the ISO pair stays in the popover)
 *   rule               the threshold rule text, printed in the method note
 *   provenance         the platforms the compared captures came from. It names
 *                      what the findings actually record and does NOT claim an
 *                      import or a run this card cannot see.
 *
 * `null` means NO READING. A read with no crossings returns `rows: []`.
 */
function crossings(data) {
  if (data && data.crossings !== undefined) return data.crossings;
  return shapeCrossings(peekFindingsVM(activeWorkspaceId()));
}

// ── WHICH EMPTY, AWAITING CONFIRMATION, AND "ON RECORD" (repair round r5) ──
//
// Since w0-5 `crossings()` lists only the last 30 days of captures, so an
// empty list is no longer "no capture pair straddled a rung": on the clone Elias
// has 134 crossings on record. The adapter's `findingsState` says which empty
// it is. A rounded YouTube Music crossing that no later reading has confirmed
// yet is not "just passed" but is not hidden either: it is placed after the
// listed rows, in its own words ("…awaiting confirmation from a later
// reading"). Every crossing on record stays one click away ("On record").

function crossingState(data) {
  if (data && data.state && typeof data.state.kind === 'string') return data.state;
  return findingsState(peekFindingsVM(activeWorkspaceId()), 'crossings');
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

function recordButton(n) {
  if (!(n > 0)) return '';
  return '<button class="wmore" type="button" data-action="pop" data-pop="milestones:record" aria-expanded="false"'
    + ' aria-label="' + escapeHtml('Show all ' + plural(n, 'milestone', 'milestones') + ' on record') + '">'
    + escapeHtml('On record: ' + plural(n, 'crossing', 'crossings'))
    + '<i class="wmore__arw" aria-hidden="true">ⓘ</i></button>';
}

const NONE_RECENT = 'No crossing in the last 30 days of captures.';
// Fix round (2026-09-25): "all older than that" was also printed when recent
// crossings were left out as suppressed or kept in the log. The sentence is now
// the per-reason count of what is on record (the adapter's `off` breakdown).
function noneRecentWhy(state) {
  const why = offFaceBreakdown(state);
  return plural(state.onRecord, 'crossing is', 'crossings are') + ' on record' + (why ? ': ' + why : '') + '.';
}

function milestonesRecordPop() {
  const id = activeWorkspaceId();
  const rows = onRecordRows(peekFindingsVM(id), 'crossings') || [];
  const plat = platformRows(_platformByAccount.get(id) || null);
  if (!rows.length && !plat.length) return '';
  return popKicker('milestones on record')
    + popBody('Every crossing the last pass published for ' + ws() + ', newest first'
      + (plat.length ? ', and the milestone cards kept from ' + APPLE_SOURCE : '') + '.')
    + popList(plat.map((r) => ({ glyph: '◆', strong: r.stampLabel, text: r.ttl + ' · ' + r.source }))
      // The reason is printed once: an awaiting crossing's own sentence already says it.
      .concat(rows.map((r) => ({
        glyph: '·', strong: r.stampLabel, text: r.ttl + (r.why && r.ttl.indexOf(r.why) === -1 ? ' · ' + r.why : ''),
      }))))
    // w0i: the rule is the adapter's ROUNDED_CROSSING_RULE, the exact words
    // of the check presentation/findings.js applies.
    + popMeta('Today lists crossings from the last 30 days of captures. A rounded YouTube Music reading counts once '
      + ROUNDED_CROSSING_RULE + '.');
}

registerPopKeys({ 'milestones:record': milestonesRecordPop });

// ── optimize-16 fix-loop B · PLATFORM MILESTONE CARDS ───────────────────────
// Apple Music for Artists shows its own milestone cards ("10 plays in Hong
// Kong"); the owner's captures now keep them (U22,
// `loadPlatformMilestonesVM`). They sit beside the ladder crossings in one
// date-ordered list, each labelled with its source. The card's wording is
// Apple's and is placed verbatim (CAP-FU-1 applies to it exactly as to a
// crossing). The last read per account is kept so `note()` — which is handed
// no data — can list what the face shows.
const APPLE_SOURCE = 'Apple Music for Artists';
const _platformByAccount = new Map();

function platformRead(data) {
  if (data && data.platform !== undefined) return data.platform;
  return _platformByAccount.get(activeWorkspaceId()) || null;
}

/** platformRows(read) → the platform cards in the crossing row shape (+ source). */
export function platformRows(read) {
  if (!read || !Array.isArray(read.rows)) return [];
  return read.rows
    .filter((m) => m && m.label)
    .map((m) => ({
      ttl: String(m.label),
      stampLabel: m.dateLabel ? String(m.dateLabel) : '',
      date: /^\d{4}-\d{2}-\d{2}/.test(String(m.date || '')) ? String(m.date).slice(0, 10) : null,
      // Apple's two sources read apart: 'apple' = 28-day streams, 'applemusic'
      // (and the legacy keyless row) = Apple Music for Artists monthly listeners.
      // (Existing tests pin the 'applemusic' card's source as the Apple Music
      // for Artists wording, which IS the monthly-listeners source.)
      source: m.platformKey === 'apple'
        ? sourceLabel('apple')
        : (!m.platformKey || m.platformKey === 'applemusic')
          ? APPLE_SOURCE
          : (m.platformName ? String(m.platformName) : APPLE_SOURCE),
    }));
}

/**
 * mergeMilestones(crossingRows, platformRows) → one list, newest first.
 * A row with no readable day keeps its place after every dated row — it is
 * never given a day to sort by.
 */
export function mergeMilestones(crossingRows, platRows) {
  const all = [].concat(Array.isArray(crossingRows) ? crossingRows : [], Array.isArray(platRows) ? platRows : []);
  return all
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const da = a.r && a.r.date; const db = b.r && b.r.date;
      if (da && db && da !== db) return da < db ? 1 : -1;
      if (da && !db) return -1;
      if (!da && db) return 1;
      return a.i - b.i;
    })
    .map((x) => x.r);
}

/** What the platform read says when it holds no card (honest, per state). */
function platformEmptyClause(read) {
  if (!read) return '';
  if (read.unread) return ' ' + APPLE_SOURCE + ' milestones could not be read on this board.';
  if (read.unwired) return '';
  return ' No ' + APPLE_SOURCE + ' milestone card has been captured.';
}

/**
 * milestoneRowHTML(row, size) → one crossing's row.
 *
 * ── CAP-FU-1 (POLISH ITER-1, L04) · VERBATIM OR NOT AT ALL ─────────────────
 *
 * A milestone string is the CAPTURE RECORD'S OWN SENTENCE. This renderer may
 * escape it and it may place it; it may not re-template it, re-case it, retitle
 * it, truncate it or derive a phrasing from it. The moment the face says
 * something the record does not, the card is asserting a milestone that was
 * never captured — the L2 shape-invention failure, and §10's honesty grammar
 * ("provenance stamps on data cards; typed absence") read at the string level.
 *
 * `escapeHtml` is the ONLY transform, and it is a transport encoding, not a
 * rewrite: the rendered text node is byte-identical to `row.ttl`.
 *
 * Extracted from `render()` (behaviour unchanged) so the guarantee is testable
 * without a detector-pass read model — `crossings()` is still parked at `null`
 * (D-01), so this branch has no live caller yet and a test is the only way the
 * rule can be held. tests/today-milestone-verbatim.test.js pins it.
 */
export function milestoneRowHTML(row, size) {
  const ttl = (row && row.ttl != null) ? String(row.ttl) : '';
  const stampBase = (row && row.stampLabel != null) ? String(row.stampLabel) : '';
  // fix-loop B: a platform card names where it came from, beside its date.
  const source = (row && row.source) ? String(row.source) : '';
  const stampLabel = source ? (stampBase ? stampBase + ' · ' + source : source) : stampBase;
  // 2026-09-24 optimize-16 Layout F: at 1x1 the sentence is line-clamped to
  // three lines (22-today-w1.css). The clamp is visual only — the text node
  // stays verbatim — and the whole sentence rides in the row's title.
  const tip = size === '1x1' && ttl ? ' title="' + escapeHtml(ttl) + '"' : '';
  return '<div class="m mc"' + tip + '><span class="dia">◆</span>'
    + '<div class="ttl">' + escapeHtml(ttl) + '</div>'
    + (size === '1x1' || !stampLabel ? '' : '<div class="stamp">' + escapeHtml(stampLabel) + '</div>')
    + '</div>';
}

registerWidget('milestones', {
  title: 'Milestones',
  tray: 'Milestones',
  // Kicker DELETED at the artifact, not displaced: "fixed slot · never competes
  // with notify" is a statement about the board's own seat arithmetic, not
  // scope the title lacks. A3 moves scope, it does not preserve trivia.
  kicker: '',
  stamp: () => datasetDate(),

  note() {
    const c = crossings(null);
    const plat = platformRows(platformRead(null));
    if (plat.length) {
      const all = mergeMilestones(c ? c.rows : [], plat);
      return (c
        ? c.rule + ' ' + c.provenance + '. '
        : 'The finding roster for ' + ws() + ' could not be read on this board, so no crossing is listed. ')
        + 'Milestone cards marked ' + APPLE_SOURCE + ' are that service’s own wording, kept from your captures. '
        + 'Listed, newest first: '
        + all.map((x) => x.ttl + ' (' + [x.stampLabel, x.source].filter(Boolean).join(' · ') + ')').join('; ')
        + '. ' + asOf() + '.';
    }
    if (!c) {
      return absentNote('milestone crossings',
        'A crossing is detected by comparing two consecutive captures against a round threshold. The '
        + 'finding roster for ' + ws() + ' could not be read on this board, so no crossing is listed — '
        + 'that is an unread roster, not a pass that found none.' + platformEmptyClause(platformRead(null)),
        { stampIso: datasetDate() });
    }
    const state = crossingState(null);
    if ((!c.rows || !c.rows.length) && state && state.kind === FINDINGS_STATES.NONE_RECENT && state.onRecord) {
      const held = Array.isArray(c.awaiting) ? c.awaiting : [];
      return c.rule + ' ' + NONE_RECENT + ' ' + noneRecentWhy(state)
        + (held.length ? ' Awaiting confirmation: ' + held.map((x) => x.ttl + ' (' + x.stampLabel + ')').join('; ') + '.' : '')
        + ' ' + asOf() + '.';
    }
    if (!c.rows || !c.rows.length) {
      return absentNote('milestone crossings',
        'A crossing is detected by comparing two consecutive captures against a round threshold. '
        + emptyCrossingSentence(passRan(null)) + platformEmptyClause(platformRead(null)),
        { stampIso: datasetDate() });
    }
    /* The rule text used to hang off an ⓘ inside the body. The body has one
       crossing and no room for a second disclosure trigger, so the rule lives
       here verbatim — the same "moved, never deleted" rule A3 applies to the
       kickers. Every crossing this size does not show is listed here too. */
    return c.rule + ' ' + c.provenance + '. '
      + 'This pass read ' + c.rows.length + ' crossing' + (c.rows.length === 1 ? '' : 's') + ': '
      + c.rows.map((x) => x.ttl + ' (' + x.stampLabel + ')').join('; ') + '. ' + asOf() + '.';
  },

  cat: 'Findings',
  desc: 'Round thresholds crossed between two captures, dated to the crossing, and the milestone cards Apple Music for Artists shows.',

  /* B12 PRUNE: 2x2 removed. Two crossings rendered byte-identically at 2x1 and
     2x2 (48% ink), so the bigger box added a box and no data.
     RESTORE CRITERION (M2): milestones ≥ 5. */
  sizes: ['2x1', '1x1'],

  /* B12 BUDGET — milestones.
       1x1 : ◆ · milestone title only + `+N`   (the crossed/detected stamp → ⓘ)
       2x1 : ◆ · title · crossed/detected stamp + `+N`
     One crossing at BOTH sizes: the full `.m` row is 80–89px at one column
     against 61px of usable body, and two rows are 101px against 81px at 2x1.
     The hero pick is the point — and only when a crossing exists. */
  /* FR-7 · THE DATA SEAM. One shared read (the adapter single-flights it). */
  async load(cfg, api) {
    const accountId = (api && (api.accountId || api.workspaceId)) || null;
    const [vm, platform] = await Promise.all([
      loadFindingsVM(accountId),
      loadPlatformMilestonesVM(accountId).catch(() => ({ available: false, unwired: false, unread: true, rows: [] })),
    ]);
    if (accountId) _platformByAccount.set(accountId, platform);
    // `passRan` rides along so `render` never infers "the pass ran" from "no
    // crossing is listed" — see the accessor above.
    return {
      read: vm.read, crossings: shapeCrossings(vm), passRan: passRanOf(vm), platform,
      state: findingsState(vm, 'crossings'),
    };
  },

  render(cfg, item, data) {
    const c = crossings(data);
    const platRead = platformRead(data);
    const plat = platformRows(platRead);
    if (!c && !plat.length) {
      return neverConfiguredState({
        size: item && item.size,
        stampIso: datasetDate(),
        statement: 'The finding roster could not be read.',
        explanation: 'A crossing is read out of two consecutive captures straddling a round threshold. '
          + 'The roster for ' + ws() + ' did not answer on this board, so no crossing is shown and none '
          + 'is claimed to be absent.',
      });
    }
    // r5: recent rounded crossings awaiting a later reading come after the
    // listed rows, in their own words — held back, never hidden.
    const held = c && Array.isArray(c.awaiting) ? c.awaiting : [];
    const all = mergeMilestones(c && Array.isArray(c.rows) ? c.rows : [], plat).concat(held);
    const state = crossingState(data);
    const onRecord = state && Number.isInteger(state.onRecord) ? state.onRecord : 0;
    if (!all.length && onRecord && state.kind === FINDINGS_STATES.NONE_RECENT) {
      return noData(NONE_RECENT, noneRecentWhy(state), { size: item && item.size }) + recordButton(onRecord);
    }
    if (!all.length) {
      // Both sources answered and both are empty → "no milestones" is true of
      // the whole card; an unread or unwired Apple source keeps the claim to
      // crossings only.
      const both = !!(platRead && !platRead.unread && !platRead.unwired);
      return absentHere(both ? 'milestones' : 'milestone crossings',
        'A crossing is read out of two consecutive captures straddling a round threshold. '
        + emptyCrossingSentence(passRan(data)) + platformEmptyClause(platRead),
        { workspace: ws(), size: item && item.size, stampIso: datasetDate() });
    }
    const size = (item && item.size) || '2x1';
    const cap = budget(item, { '2x1': 1, '1x1': 1 }, '2x1');
    const list = all.slice(0, cap);
    // r5: the remainder door opens everything on record — the platform cards
    // and every crossing the pass published, listed on the face or not.
    const rest = Math.max(all.length, plat.length + onRecord) - list.length;
    const m = list.map((x) => milestoneRowHTML(x, size)).join('');
    return m + morePop(rest, 'milestones:record', 'on record');
  },
});
