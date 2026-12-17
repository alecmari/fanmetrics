// screens/today/widgets/saved-investigations.js — "Questions" (U-22).
//
// PORTED FROM TODAY-REFINED.html:3362-3387 (`WIDGETS['saved-investigations']`),
// its B12 budget table (:3371-3373) and its absent copy (:3375).
//
// §4 D-02 IS CLOSED. This card used to be typed-absent because a saved question
// had no persistence anywhere in the tree — no store, no IPC, no local key. Both
// halves now exist: `saved_investigations` (migration 047) behind the
// `investigations:*` channels, read through adapters/investigations-adapter.js
// on FR-7's `load(cfg, api)` seam.
//
// WHAT THIS CARD IS, AND WHAT IT IS NOT. It is the LIST of questions this
// workspace has kept — their names and the scope each was asked under. It prints
// NO answers: an answer is a re-run (screens/explore/answer.js) and re-running
// every saved question to fill a 168px card would be several reads for content
// that does not fit. The board's own `explore-pin` template is the card that
// answers ONE question, and the two stay separate exactly as this file's
// original note insisted — a pinned answer and a kept question are different
// objects and must not print under each other's title.
//
// THE SCOPE LINE IS NOT DECORATION. A saved question carries the persona and the
// muted platforms it was asked under, and two rows with the same name under two
// scopes are two different questions. The old app's saved views dropped that,
// so a reopened view silently answered something else. It is on the face at
// 2x1 and in the ⓘ at 1x1.
//
// The kicker keeps the artifact's own two branches: the family count when there
// is something to count, and `explore · nothing saved here` when there is not.
//
// No DOM, no wall clock, no inline `on*`. `load()` reaches an ADAPTER, never
// `window.api` directly.

import { registerWidget, renderSize } from '../board.js';
import { absentHere, absentNote, noData } from '../../../components/absence.js';
import { escapeHtml } from '../../../lib.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { loadSavedInvestigationsVM } from '../../../adapters/investigations-adapter.js';
import { chipSentence } from '../../explore/answer.js';

/* The unread-store sentence. Kept as its own constant because it is the ONE
   state that must never be confused with "nothing has been saved": an unread
   store and an empty one are different facts, and this card states each in its
   own words. */
const UNREAD = 'The saved-question store could not be read for this workspace, so nothing can be '
  + 'listed. That is an unread store, not an empty one — no list is shown rather than an empty '
  + 'list that would read as "none have been saved".';

function ws() { return activeWorkspaceName(); }

/* THE MODULE CACHE — the same shape account-card.js's `rememberModel`/`modelOf`
   pair uses, and for the same reason: `kicker()` and `note()` are SYNCHRONOUS by
   the board's contract and are handed only (cfg, item), never `load()`'s
   resolved value (board.js §2b). `load()` writes here and they read back.
   Keyed by workspace, so a card can never print the previous artist's kept
   questions for one paint. */
let CACHE = null;

function _data() {
  if (!CACHE) return null;
  if (CACHE.wsId !== (activeWorkspaceId() || null)) return null;
  return CACHE.value;
}

/** The scope a question was asked under, as a short face-level phrase. */
function scopeOf(s) {
  const bits = [];
  if (s.personaMissing) bits.push('scope removed');
  else if (s.personaName) bits.push(s.personaName);
  else if (s.personaId) bits.push('one persona');
  else bits.push('all personas');
  if (s.hiddenPlatforms && s.hiddenPlatforms.length) {
    bits.push(`${s.hiddenPlatforms.length} muted`);
  }
  return bits.join(' · ');
}

/* B12 BUDGET — transcribed and kept:
     1x1 : 1 question TITLE only (the chip/scope line → ⓘ) + `+N`
     2x1 : 2 questions, title · scope line + `+N` */
const ROWS = { '1x1': 1, '2x1': 2 };

registerWidget('saved-investigations', {
  title: 'Questions',
  tray: 'Questions',
  // The artifact's kicker is
  //   FAMILIES ? 'explore · ' + FAMILIES + ' question families' : 'explore · nothing saved here'
  kicker() {
    const n = _families();
    return n ? `explore · ${n} question ${n === 1 ? 'family' : 'families'}` : 'explore · nothing saved here';
  },
  // The content is the reader's own kept questions, not a capture, so no dataset
  // stamp is claimed for it.
  stamp: '',
  stampText: 'saved by you · not a capture',
  note() {
    const d = _data();
    if (!d) {
      return 'Each saved question re-runs deterministically: the same chips over the same '
        + 'captures return the same answer, so a changed answer means the data changed. '
        + absentNote('saved Explore questions', 'The list has not been read yet.');
    }
    if (!d.read) {
      return absentNote('saved Explore questions', UNREAD);
    }
    if (!d.list.length) {
      return absentNote('saved Explore questions',
        'A saved question is one you kept in Explore, and none have been kept in '
        + (ws() ? ws() + '’s workspace' : 'this workspace') + ' yet. Save one from the evidence '
        + 'rail in Explore.');
    }
    return 'Each saved question re-runs deterministically: the same chips over the same captures '
      + 'return the same answer, so a changed answer means the data changed. THIS CARD LISTS THE '
      + 'QUESTIONS, NEVER THEIR ANSWERS — an answer is a re-run, and the Explore-pin card is the '
      + 'one that runs it. Every row carries the scope it was asked under, because the same chips '
      + 'under a different persona are a different question. '
      + d.list.map((s) => `“${s.name}” · ${s.chips || 'no chip carries a value'} · ${scopeOf(s)}`).join(' · ');
  },
  cat: 'Actions',
  desc: 'Your saved Explore questions, re-runnable against the current captures.',
  sizes: ['2x1', '1x1'],

  /* FR-7 · the data seam. One read: the LIST. No re-runs — see the header. */
  async load(cfg, api) {
    const accountId = (api && (api.accountId || api.workspaceId)) || null;
    const vm = await loadSavedInvestigationsVM(accountId);
    const value = {
      read: vm.read,
      list: vm.investigations.map((s) => ({
        id: s.id,
        name: s.name,
        family: s.family,
        chips: chipSentence(s.family, s.params),
        personaId: s.personaId,
        personaName: s.personaName,
        personaMissing: s.personaMissing,
        hiddenPlatforms: s.hiddenPlatforms,
      })),
    };
    CACHE = { wsId: activeWorkspaceId() || null, value };
    return value;
  },

  render(cfg, item, data) {
    const size = (item && item.size) || renderSize() || '2x1';
    if (!data) {
      // The dock's inert gallery preview (board.js's `entry === undefined`
      // branch) lands here. A thumbnail states the template's own no-data face
      // rather than answering a board query.
      return noData('Saved questions are listed here.',
        'A preview does not read the store.', { size });
    }
    if (!data.read) {
      /* NOT `absentHere` — see explore-pin.js's twin note. At these one-row
         sizes the absent block prints its statement only, so an unread store
         and an empty one would print the identical face sentence. The
         statement has to carry the difference. */
      return noData('Saved questions could not be read.',
        'That is an unread store, not an empty one: no list is shown rather than an empty list '
        + 'that would read as "none have been saved".',
        { size });
    }
    if (!data.list.length) {
      return absentHere('saved Explore questions',
        // Byte-identical to TODAY-REFINED.html:3375-3376, terminal period included.
        'A saved question is one you kept in Explore. None have been saved in '
        + (ws() ? ws() + '’s workspace' : 'this workspace') + '. '
        // …and only then where one comes from.
        + 'Save one from any answer in Ask and it appears here.',
        { workspace: ws() || 'this workspace', size });
    }
    const cap = ROWS[size] || 1;
    const shown = data.list.slice(0, cap);
    const more = data.list.length - shown.length;
    const rows = shown.map((s) => '<div class="qrow">'
      + `<span class="qn">${escapeHtml(s.name)}</span>`
      // §7 / B12: the scope line is a 2x1 affordance; at 1x1 it rides the ⓘ,
      // which the `note` above always carries in full.
      + (cap > 1 ? `<span class="qs">${escapeHtml(scopeOf(s))}</span>` : '')
      + '</div>').join('');
    return '<div class="qw">' + rows
      + (more > 0 ? `<div class="qmore">+${escapeHtml(String(more))} more</div>` : '')
      + '</div>';
  },
});

function _families() {
  const d = _data();
  if (!d || !d.read) return 0;
  return new Set(d.list.map((s) => s.family)).size;
}
