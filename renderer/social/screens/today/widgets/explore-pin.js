// screens/today/widgets/explore-pin.js — U-25 · Social / pins batch.
//
// PORTED FROM TODAY-REFINED.html:4028-4071 (`WIDGETS['explore-pin']`), with the
// renderer at :6001-6021 (`explorePinHTML`), its B12 budget block at :6010-6013
// and the `.xp` CSS at :888-892.
//
// B13 EXCEPTION: this is a FINDING-STATEMENT template — THE TITLE IS THE ANSWER
// SENTENCE the saved question returns. The tray name is the noun ("Explore pin").
//
// ONE SIZE, so M4 hides this template's size chip.
//
// ── THE CONTRACT SENTENCE THIS WIDGET IS BUILT ON ──────────────────────────
//
//   "The answer is RE-RUN, never stored."
//
// The same chips over the same captures return the same answer, so an answer
// that changes means THE CAPTURES CHANGED and nothing else. That is the only
// reason a pinned answer is safe to print at all, and it is why the ⓘ carries the
// chip set and the provenance rather than a stored figure.
//
// ── §4 D-02 IS CLOSED (migration 047) ───────────────────────────────────────
//
// This template used to be typed-absent for two independent reasons: there was
// no saved-investigation model anywhere in the tree, AND the board had no data
// seam a widget could read through. Both are gone.
//
//   · the model — `saved_investigations` (migration 047) behind the
//     `investigations:*` channels, reached through
//     adapters/investigations-adapter.js;
//   · the seam — FR-7's `load(cfg, api) → data` (board.js §2b).
//
// WHAT THE CARD PRINTS IS A RE-RUN, NOT A SNAPSHOT. `load()` below re-reads the
// saved question's family payload UNDER THE SCOPE THE QUESTION WAS SAVED WITH
// (screens/explore/rerun.js) and derives the headline through the SAME pure
// function Explore's own surfaces use (screens/explore/answer.js). Nothing
// stored is printed as a figure. That is what makes the ⓘ's promise — "the same
// chips over the same captures return the same answer, so an answer that changed
// means the captures changed" — a mechanism rather than a claim.
//
// WHY A MODULE CACHE. `title()`, `kicker()`, `stamp()`, `note()` and the cfg
// knob's `options()` are SYNCHRONOUS by the board's contract and are handed only
// `cfg` — they never see `load()`'s resolved data. So `load()` writes what it
// read into the module cache below and those five read it back. The cache is
// keyed by workspace and cleared whenever the workspace changes, because a card
// that kept the previous artist's saved questions for one paint would be exactly
// the cross-workspace leak the workspace ruling exists to close.
//
// RECORDED DEVIATION (L1) — D-U25-5, still live. The artifact's `investigation`
// knob assumes a non-empty `SAVED` list and has no disabled branch. A workspace
// with nothing saved still needs a control that says so, so the disabled
// option-with-a-reason is kept — its copy now states the real reason (nothing
// has been saved yet, and where to save one) instead of "this build cannot".
//
// No DOM, no wall clock, no inline `on*`. `load()` is the one async member, and
// it reaches an ADAPTER — never `window.api` directly.

import { registerWidget } from '../board.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { absentHere, absentNote, noData } from '../../../components/absence.js';
import { escapeHtml } from '../../../lib.js';
import { exact, signed } from '../../../adapters/_shared/format.js';
import { datasetDate } from '../../../adapters/_shared/dataset-clock.js';
import { loadSavedInvestigationsVM } from '../../../adapters/investigations-adapter.js';
import { loadFindingsVM, peekFindingsVM } from '../../../adapters/findings-adapter.js';
import { rerunInvestigation } from '../../explore/rerun.js';
import { chipSentence, questionSentence } from '../../explore/answer.js';

// ── U7 (2026-08-27) · THE GRADED TIER, AND WHAT IT IS *NOT* A GRADE OF ──────
//
// D-01 closed: the detector pass now publishes a graded roster (notify / badge /
// log, migrations 045/046/051) and the board can state it. This card states it
// too — as ONE SENTENCE IN THE ⓘ, and scoped exactly as far as the data reaches.
//
// IT IS A BOARD-LEVEL FACT, NOT A GRADE OF THIS PIN. A pinned answer is a
// RE-RUN of a saved question; a finding is a detector's claim addressed by
// `{detectorId, entity, platform, metric, window, direction, qualifier}`. The
// saved-question record carries no engine entity and the re-run answer carries
// no address (screens/explore/answer.js's shape is
// kind/val/signed/unit/asOf/series/prov/sentence/why — grep: no entity field),
// so THERE IS NO HONEST JOIN between this pin and any finding. Manufacturing one
// — matching on a title, or on a family name — would relabel a re-run as a
// finding, which is the L2 shape-invention failure this whole batch exists to
// refuse.
//
// So the sentence says what is true: how the pass graded THIS WORKSPACE, and
// that this card's figure is not among those findings. The read is shared with
// the five findings cards (the adapter single-flights it), so stating it costs
// no extra IPC.
function gradedTierSentence() {
  const vm = peekFindingsVM(activeWorkspaceId());
  if (!vm || vm.read !== true) {
    return 'The detector pass’s finding tiers could not be read for this workspace, so no grade is '
      + 'stated beside this answer.';
  }
  if (vm.generation === null) {
    return 'The detector pass over these captures published no finding for this workspace, so there '
      + 'is no graded tier to state beside this answer.';
  }
  const c = vm.counts;
  return 'For context, the detector pass over these captures graded ' + c.notify + ' finding'
    + (c.notify === 1 ? '' : 's') + ' notify and ' + c.badge + ' badge in this workspace '
    + '(generation ' + vm.generation + '). THIS ANSWER IS NOT ONE OF THEM: a pin is a re-run of a '
    + 'saved question and a finding is a detector’s own claim, and nothing joins the two.';
}

/* `ws()` already RESOLVES to a workspace — the artist's name, or the words "this
   workspace" when none is active. FIX-U25-E: three sites appended "’s workspace"
   to it, which reads "this workspace’s workspace" in the fallback state, and the
   fallback state is exactly the one a fresh machine shows. The noun belongs to
   `ws()` and to nothing else. */
function ws() { return activeWorkspaceName() || 'this workspace'; }

// ── THE MODULE CACHE (see the header for why this is not state on the item) ──
//
// `read` is the three-state read's own flag and is NOT the same as an empty
// list: `read:false` means the store could not be read, `read:true` with an
// empty list means it was read and this workspace has saved nothing. The two
// print different sentences, and merging them would put "nothing has been
// saved" over a failed read.
let CACHE = { workspaceId: null, read: false, list: [], answers: new Map() };

function _resetCacheFor(workspaceId) {
  CACHE = { workspaceId, read: false, list: [], answers: new Map() };
}

/**
 * savedInvestigations() → `[saved]` | null.
 *
 * The contract this seam was parked against, now fulfilled:
 *   id       stable id — what the cfg persists
 *   t        the short title the knob's chip prints
 *   q        the saved QUESTION, as it read when it was asked
 *   d        the chip set the question was asked with, as a sentence
 *   caveat   the question's own stated caveat — here, THE SCOPE it was saved
 *            under, which is the half a saved view that forgets its persona and
 *            its muted platforms silently drops
 *
 * `null` still means "no reading" — the store could not be read, or the board's
 * workspace has moved on from the one this cache holds. An empty ARRAY means the
 * read landed and there is nothing saved.
 */
function savedInvestigations() {
  // A workspace switch between the load and this paint invalidates the cache
  // rather than answering for the wrong artist.
  if (CACHE.workspaceId && activeWorkspaceId() && CACHE.workspaceId !== activeWorkspaceId()) return null;
  if (!CACHE.read) return null;
  return CACHE.list.map((s) => ({
    id: s.id,
    t: s.name,
    q: s.question || questionSentence(s.family, s.params),
    d: chipSentence(s.family, s.params) || 'no chip carries a value',
    caveat: scopeCaveat(s),
  }));
}

/** The scope sentence carried into the ⓘ. Never omitted, never inferred. */
function scopeCaveat(s) {
  const bits = [];
  if (s.personaMissing) {
    bits.push(`It was saved scoped to the persona “${s.personaName}”, which no longer exists, so `
      + 'it is answered for the whole artist instead — that is a different question from the one '
      + 'that was saved.');
  } else if (s.personaName) {
    bits.push(`Scoped to the persona “${s.personaName}”.`);
  } else if (s.personaId) {
    bits.push('Scoped to one persona.');
  } else {
    bits.push('Scoped to the whole artist, across all personas.');
  }
  if (s.hiddenPlatforms && s.hiddenPlatforms.length) {
    // Muting is CHART DISPLAY state, not answer scope: no family derivation
    // reads it (on the canvas or here), so claiming "the re-run mutes the same
    // ones" would assert an effect that does not exist. The set is recorded so
    // reopening restores the canvas exactly as it was saved — say that.
    bits.push(`${s.hiddenPlatforms.length} platform`
      + `${s.hiddenPlatforms.length === 1 ? ' was' : 's were'} muted on the chart when it was `
      + 'saved; reopening restores that view. Muting changes what the chart shows, not this answer.');
  }
  return bits.join(' ');
}

/**
 * savedAnswer(s) → the RE-RUN answer, or null.
 *
 * A RE-RUN against the current captures, never a stored figure — the derivation
 * is screens/explore/answer.js, the same one Explore's own surfaces use. The
 * shape is unchanged from the parked contract (kind / val / signed / unit /
 * asOf / series / prov) plus `sentence`, which is the answer sentence this
 * card's title is (the B13 exception), and `why`, the reason an unanswerable
 * question could not be answered.
 */
function savedAnswer(s) {
  if (!s || !s.id) return null;
  if (CACHE.workspaceId && activeWorkspaceId() && CACHE.workspaceId !== activeWorkspaceId()) return null;
  return CACHE.answers.get(s.id) || null;
}

/** The saved question this instance points at. */
function savedBy(id) {
  const all = savedInvestigations();
  if (!all) return null;
  return all.filter((s) => s.id === id)[0] || null;
}

registerWidget('explore-pin', {
  multi: true,
  tray: 'Explore pin',

  /* B13 EXCEPTION — the title IS the answer sentence, WHEN THERE IS AN ANSWER.
     ── B112 (POLISH ITER-1, L04) ────────────────────────────────────────────
     Measured before: with nothing saved, the title rendered
     "No Explore question is saved in Elias Thorne’s workspace" — 2 lines, a 41px
     head against 22px on every other card — and `render()` below then stated
     the SAME fact again in the body ("No saved Explore questions for Elias Thorne
     in this dataset."). One fact, twice, in two registers, and the card was no
     longer identifiable as the Explore-pin widget in edit mode or in the
     board's own vocabulary. DESIGN-STANDARD §4 (the title register is the
     widget's identity, not its state; three label levels max) and §7 (empty
     states are compact, and rows share one grammar per surface).

     RECORDED ELEVATION over TODAY-REFINED.html:4032, which authors the absence
     sentence as the title. The B13 exception is kept exactly where it earns its
     keep — a card that HAS an answer titles itself with that answer — and the
     no-answer branches fall back to the widget's noun, which is the same string
     the tray, the size chip and the remove button already call it. The absence
     is stated ONCE, in the body, in the identical sentence pattern the other
     twelve absent cards use. Head height is uniform at 22px again. */
  title(cfg) {
    const all = savedInvestigations();
    if (!all || !all.length) return 'Explore pin';
    const a = savedAnswer(savedBy(cfg && cfg.investigation));
    return a ? a.sentence : 'Explore pin';
  },

  kicker(cfg) {
    const s = savedBy(cfg && cfg.investigation);
    return s ? s.q : 'saved investigation';
  },

  /* ── S9 live-QA milestone-1 · defect 6 · TWO DATES, TWO NAMES ─────────────
     This returned the ANSWER's own `asOf` when it had one and the dataset's
     read date otherwise, and the head stamps whatever it is given as
     "AS OF <date>". Every sibling card on the board stamps the read date, so
     one board carried two different meanings under one word — and worse, which
     meaning a given card carried depended on data the reader cannot see.

     The board's shared stamp is the DATASET DATE — the newest capture in the
     set the board was read from (M2 defect 11 renamed it in the note below;
     the earlier wording called it a read time, which it never was). That
     grammar is not this card's
     to fork, so the stamp takes `datasetDate()` unconditionally, like every
     other card. The answer's own capture as-of is not dropped: it moves into
     `note()` — the stamp's own ⓘ — where it is NAMED as the capture the answer
     rests on, beside the read date it is being read against. Each date is
     labelled for what it is; neither word means two things. */
  stamp() {
    return datasetDate();
  },

  note(cfg) {
    const all = savedInvestigations();
    if (!all) {
      return absentNote('saved Explore questions',
        'A pin shows the answer a saved question returns against the current captures. The saved-'
        + 'question store could not be read for this workspace, so nothing is listed — that is an '
        + 'unread store, not an empty one.',
        { stampIso: datasetDate() });
    }
    if (!all.length) {
      return absentNote('saved Explore questions',
        'A pin shows the answer a saved question returns against the current captures. Nothing '
        + 'has been saved in ' + ws() + ' yet — save one from any answer in Ask.',
        { stampIso: datasetDate() });
    }
    const s = savedBy(cfg && cfg.investigation);
    const a = savedAnswer(s);
    if (!s || !a) return 'No investigation is selected.';
    /* THE TWO DATES, EACH NAMED (defect 6). The stamp above this note is the
       board's read date; the answer rests on captures with their own as-of, and
       the two are routinely different. Stating both, labelled, is the whole
       point of moving the capture date off the stamp. It is omitted rather than
       guessed at when the re-run carried none. */
    /* S9 live-QA M2 defect 11 — THE STAMP IS NOT A READ TIME.
       `datasetDate()` is the dataset clock: the newest capture in the set this
       board was read from (adapters/_shared/dataset-clock.js — "the date this
       capture set was generated for"). Calling it "the read date … when the
       board was read" named it as a wall-clock moment it never was, which is
       the same class of false-freshness claim the clock exists to prevent. The
       copy now says what the date IS. */
    const dates = a.asOf
      ? 'The stamp on this card is the dataset date, ' + datasetDate() + ' — the newest capture in '
        + 'the set this board was read from, not the time it was read. The answer itself rests on '
        + 'captures as of ' + a.asOf + '. '
      : 'The stamp on this card is the dataset date, ' + datasetDate() + ' — the newest capture in '
        + 'the set this board was read from, not the time it was read. The re-run carried no '
        + 'capture date of its own, so none is stated here. ';
    return dates
      + 'Saved question: “' + s.q + '” · chips ' + s.d + '. '
      + 'The answer is RE-RUN, never stored: the same chips over the same captures return the same '
      + 'answer, so an answer that changes means the captures changed and nothing else. '
      + ((a.series && a.series.length >= 2)
        ? 'The window holds ' + a.series.length + ' captures, ' + a.series[0][0] + ' → '
          + a.series[a.series.length - 1][0] + '; they are listed as a series here rather than drawn '
          + 'on the face, where the answer sentence and the figure are the whole content. '
        : '')
      + a.prov + ' ' + s.caveat
      // U7 — the pass's graded tiers, as a board-level fact. See the block above
      // for why it is NOT a grade of this pin.
      + ' ' + gradedTierSentence();
  },

  cat: 'Actions',
  desc: 'One saved Explore question, pinned with the answer it returns against the current captures.',

  /* B12 PRUNE: 1x1 removed, and this is the clearest removal in the matrix. The
     saved-answer TITLE alone measures 178.6px at 281px wide — it exceeds the
     whole 168px card before a single pixel of body exists (usable body:
     −31.6px). The only 1-column fix would be truncating the answer sentence,
     which would falsify the finding the widget exists to state.
     One surviving size, so M4 hides this template's size chip.
     RESTORE CRITERION (M2): 1x1 returns only with a redesigned value-first form
     — short question noun as the title, the full answer sentence in the popover —
     which is a different widget contract needing its own pass. */
  sizes: ['2x1'],

  cfgDefault() {
    const all = savedInvestigations();
    return { investigation: (all && all.length) ? all[0].id : null };
  },
  cfgSchema: [
    {
      key: 'investigation',
      label: 'Saved question',
      kind: 'choice',
      options() {
        const all = savedInvestigations();
        /* D-U25-5. The row is SHOWN, disabled, carrying its own reason: an empty
           control that says why is a fact and a missing control is a guess. */
        if (!all || !all.length) {
          return [{
            v: '__none',
            lbl: 'No saved questions',
            disabled: true,
            reason: (all
              ? ws() + ' holds no saved question yet. Save one from any answer in Ask '
                + '(“SAVE THIS INVESTIGATION”) and it appears here.'
              : 'The saved-question store could not be read for ' + ws() + ', so none can be '
                + 'listed. That is an unread store, not an empty one.')
              + ' The chip is shown rather than the row vanishing, because an empty control that '
              + 'says why is a fact and a missing control is a guess.',
          }];
        }
        return all.map((s) => ({ v: s.id, lbl: s.t }));
      },
    },
  ],

  /* FR-7 · THE DATA SEAM. Two reads, in this order and for this reason:
       1 · the saved LIST, so the five synchronous members above have something
           to read back out of the cache on this paint;
       2 · the RE-RUN of the one question this instance is pinned to.
     The re-run goes through screens/explore/rerun.js, which reads the family
     payload under THE RECORD'S OWN persona scope — never the scope the app
     happens to be showing. That is the whole reproduce-fidelity guarantee: a
     pinned card answers the question that was saved.

     The answers map is NOT cleared per load: two pinned cards are two instances
     with two ids, they load independently, and clearing would let the second
     load blank the first card's title. Only a workspace change resets it. */
  async load(cfg, api) {
    const workspaceId = (api && (api.accountId || api.workspaceId)) || null;
    if (CACHE.workspaceId !== workspaceId) _resetCacheFor(workspaceId);
    // U7 — seed the shared findings VM so `note()`'s graded-tier sentence has a
    // reading even when no findings card is placed on this board. Deduped by the
    // adapter's single-flight, and its failure is a typed absence, never a
    // throw, so it cannot sink this card's own read.
    await loadFindingsVM(workspaceId).catch(() => null);
    const vm = await loadSavedInvestigationsVM(workspaceId);
    CACHE.read = vm.read;
    CACHE.list = vm.investigations;
    const id = cfg && cfg.investigation;
    const rec = id ? vm.investigations.filter((s) => s.id === id)[0] : null;
    if (!rec) return { read: vm.read, count: vm.investigations.length, id: null, answer: null };
    const answer = await rerunInvestigation(workspaceId, rec);
    CACHE.answers.set(rec.id, answer);
    return { read: vm.read, count: vm.investigations.length, id: rec.id, answer };
  },

  /* B12 BUDGET — one size, and its budget is the answer VALUE and its unit line.
     The spark and the chips line both leave the face: the answer sentence is
     already the title, and with the spark this card measured 287px in a 168px
     box. The series, the chips and the re-run contract are all in the ⓘ. */
  render(cfg, item, data) {
    // `data` is FR-7's resolved envelope value; the dock's inert gallery preview
    // calls this with two arguments (board.js's `entry === undefined` branch), so
    // every read of it is guarded and the preview falls back to the cache.
    const read = data ? data.read : CACHE.read;
    if (!read) {
      /* NOT `absentHere`. At this card's one-row size the absent block prints
         its STATEMENT only and moves the explanation to the stamp's ⓘ
         (absence.js's B-budget rule), so an unread store and an empty one would
         land on the identical face sentence — "No saved Explore questions for X
         in this dataset." — and the reader could not tell a failed read from an
         empty workspace. The statement itself therefore has to differ. */
      return noData('Saved questions could not be read.',
        'That is an unread store, not an empty one: no list is shown rather than an empty list '
        + 'that would read as "none have been saved".',
        { size: item && item.size });
    }
    const count = data ? data.count : (savedInvestigations() || []).length;
    if (!count) {
      return absentHere('saved Explore questions',
        'A pin shows the answer a saved question returns against the current captures. None have '
        + 'been saved in ' + ws() + ' yet — save one from any answer in Ask.',
        { workspace: ws(), size: item && item.size, stampIso: datasetDate() });
    }
    const a = (data && data.answer) || savedAnswer(savedBy(cfg && cfg.investigation));
    if (!a) {
      return noData('No investigation is selected.',
        'Pick a saved question in Edit widget. The card does not choose one for you.',
        { size: item && item.size });
    }
    if (a.kind !== 'value') {
      /* The question re-ran and could not be answered. The REASON is printed —
         a bare "not answerable" would leave the reader unable to tell a missing
         capture from a question with no matching rows. */
      return '<div class="xp"><div class="xpn">'
        + escapeHtml(a.why || 'Not answerable from the current captures.') + '</div></div>';
    }
    const figure = a.signed ? signed(a.val) : exact(a.val);
    /* H-2: an answer that re-ran and produced no finite figure prints the
       absence, never a zero dressed as a result. */
    if (figure === null) {
      return noData('This question re-ran and returned no figure.',
        'The captures in its window do not carry a value for it. Nothing is filled in, because a '
        + 'zero here would be an answer the captures did not give.',
        { size: item && item.size });
    }
    /* ── S9 live-QA milestone-1 · defect 6 · THE UNIT LINE WAS CUT TWICE ─────
       RIGHT: `.xpu` (22-today-w5.css:465) is 9.5px mono at 0.1em tracking with
       no wrap or overflow rule, so a long unit ("MONTHLY LISTENERS · 28D", and
       longer) simply ran off the card. BOTTOM: `.wcard .wbody` is
       `flex:1; overflow:hidden` (20-today.css:1093) and THIS template's title is
       the answer SENTENCE (the B13 exception) — three wrapped title lines leave
       the body under 48px, and 24px of figure + 6px + a 13px unit line does not
       fit in it.

       The answer is never touched: it is the claim, and B12 already recorded
       that truncating it would falsify the finding. The UNIT is a label, so it
       ellipsises and carries its full text in `title`. The figure and the unit
       each give back a few px of leading, which is the "tighter unit line" this
       card's own budget block asks for and buys back the bottom row.

       S9 U6 LIFT: what rode as inline `style` here is now `.xp-tight` and
       `.xpu` in `22-today-w5.css`. */
    return '<div class="xp xp-tight">'
      + '<div class="xpv xpc">' + escapeHtml(figure) + '</div>'
      + '<div class="xpu" title="' + escapeHtml(a.unit) + '">'
      + escapeHtml(a.unit) + '</div></div>';
  },
});
