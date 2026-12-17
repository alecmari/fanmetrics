// screens/today/widgets/countdown.js — U-24 · Accounts / charts batch.
//
// PORTED FROM TODAY-REFINED.html:4074-4126 (`WIDGETS.countdown`), the renderers
// at :6023-6076 (`countdownCalc`, `countdownHTML`) with the B12 budget block at
// :6033-6039, and the EVENTS contract at :1785-1799.
//
// ── IT NEVER READS A WALL CLOCK, AND IT MUST NOT ───────────────────────────
//
//   *"That first date is the DATASET DATE — the day this capture set was
//    generated for — not the day you are reading this. This page never reads a
//    clock, so the number does not move on its own; it moves when a new capture
//    set arrives."*
//
// A countdown that quietly ticked overnight would be claiming a freshness the
// capture set does not have. Every day count here is `daysBetween(datasetDate(),
// target)`, and where the dataset clock is unseeded there is no count to state
// and the card says that instead of inventing one.
//
// ── WHERE THE DATES COME FROM ──────────────────────────────────────────────
//
// Three kinds of dated anchor, and every one of them is real:
//   · RELEASE DATES — `v2.discography.load` → `releases[].releaseDate`. A
//     release date in the future is a countdown; one in the past is offered
//     anyway and the face says the date has passed, which is the artifact's own
//     negative-days branch.
//   · GOAL DATES — `v2.goals.list` → each goal's own `windowEnd`/`windowAnchor`.
//   · CALENDAR QUARTER ENDS, computed from the dataset date. A quarter end is a
//     DEFINITION, not a datum — Sep 30 is Sep 30 in every dataset — and the
//     artifact marks these `approx:false` for exactly that reason.
//
// The artifact's `folk` anchor (a conference MONTH held in its own demo data) has
// no record in this product and is NOT reproduced: an anchor nothing stores would
// be an invented date wearing an "approximate" label. The `approx` mechanism it
// exists to serve is kept and is live for any anchor that carries only a month.
//
// ── RECORDED DEVIATIONS (L1) ───────────────────────────────────────────────
//
// D-U24-10 · the event roster is READ (releases + goals + quarter ends) rather
//   than the artifact's three-entry constant; `cfgDefault().event` is therefore
//   `null`, meaning "the nearest anchor ahead of the dataset date", resolved
//   against the real roster. The face and the ⓘ both name the anchor it landed
//   on, so the fallback is never mistaken for a choice.
// D-U24-11 · the companion figure. The artifact shows cumulative CATALOG STREAMS
//   at a weekly capture. This product's discography read model carries per-
//   release per-platform totals with their own `capturedAt`, so the companion is
//   the sum of those totals and its date is the NEWEST capture behind it — and it
//   is labelled as computed here, over N releases and every platform, exactly as
//   the artifact labels its own. Where no release carries a captured total, the
//   companion option is DISABLED with that reason rather than showing a zero.
//
// No DOM write from `render()`, no `await` in `render()`, no `window.api` in
// this file, no wall clock, no inline `on*`.

import { registerWidget } from '../board.js';
import { absentHere, absentNote, noData } from '../../../components/absence.js';
import { activeWorkspaceId, activeWorkspaceName } from '../workspace.js';
import { escapeHtml } from '../../../lib.js';
import { exact, dsp, nw } from '../../../adapters/_shared/format.js';
import { datasetDate, daysBetween, dnum } from '../../../adapters/_shared/dataset-clock.js';
import { loadDiscographyVM } from '../../../adapters/discography-adapter.js';
import { loadGoalsVM } from '../../../adapters/goals-adapter.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

// ── THE PER-INSTANCE CACHE (same contract as account-card's) ───────────────
const READ = Object.create(null);
let ROSTER = null;
function remember(iid, value) {
  if (iid) READ[iid] = { wsId: activeWorkspaceId() || null, value };
  ROSTER = { wsId: activeWorkspaceId() || null, value };
  return value;
}
function readOf(item) {
  const e = item && item.iid ? READ[item.iid] : null;
  return (e && e.wsId === (activeWorkspaceId() || null)) ? e.value : null;
}
function rosterNow() {
  return (ROSTER && ROSTER.wsId === (activeWorkspaceId() || null)) ? ROSTER.value : null;
}

/** Calendar quarter ends from the dataset date forward. A definition, not data. */
function quarterEnds(fromIso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fromIso || ''));
  if (!m) return [];
  const year = Number(m[1]);
  const ends = [];
  for (let y = year; y <= year + 1; y += 1) {
    ends.push([y + '-03-31', 'End of Q1 ' + y], [y + '-06-30', 'End of Q2 ' + y],
      [y + '-09-30', 'End of Q3 ' + y], [y + '-12-31', 'End of Q4 ' + y]);
  }
  return ends
    .filter((e) => dnum(e[0]) > dnum(fromIso))
    .map((e) => ({
      v: 'q:' + e[0], lbl: e[1], date: e[0], approx: false,
      note: 'calendar quarter end · an exact date',
    }));
}

function eventsOf(read) {
  return (read && read.events) || [];
}
function eventBy(read, v) {
  const list = eventsOf(read);
  if (v) {
    for (const e of list) if (e.v === v) return e;
    return null;
  }
  /* No anchor chosen: the nearest one ahead of the dataset date. */
  const ds = datasetDate();
  const ahead = ds ? list.filter((e) => dnum(e.date) >= dnum(ds)) : list;
  return (ahead.length ? ahead : list)[0] || null;
}

/** The size this instance is drawn at. One default, shared by every reader. */
function sizeOf(item) { return (item && item.size) || '1x1'; }

function countdownCalc(read, cfg, size) {
  const ev = eventBy(read, cfg && cfg.event);
  if (!ev) return null;
  const ds = datasetDate();
  /* From the DATASET DATE. Not from a clock. */
  const days = ds ? daysBetween(ds, ev.date) : null;
  /* THE COMPANION IS SIZE-GATED, HERE AND NOT ONLY IN `render()`. `keepCfg`
     opts this template out of `normalizeCfg()`, so a stored `style:'stat'`
     survives a resize down to 1x1 — and an ⓘ that described a companion figure
     the 1x1 face does not draw would be describing something the owner cannot
     see. The knob's own `allowed(sz)` is the rule; this is the same rule read
     by everything that speaks about the face. */
  const comp = (size === '2x1' && (cfg && cfg.style) === 'stat' && read && read.catalog)
    ? read.catalog
    : null;
  return { ev, days, comp, from: ds };
}

registerWidget('countdown', {
  // 2026-09-27 optimize-16 widgets: merged into `release`. Hidden from the
  // add gallery/dock; the code stays and migration.js pass 3 maps existing
  // placements onto `release`.
  hidden: true,
  multi: true,

  /* ── D-U24-12 · `keepCfg`, and why this template needs it ─────────────────
     `normalizeCfg()` validates a stored cfg against `cfgSchema[].options()` and
     replaces anything it cannot find in that list. Stored boards are normalised
     by `migration.js` AT LOAD — BEFORE any widget `load()` has run — so a knob
     whose roster is a READ has an EMPTY option list at exactly the moment the
     owner's stored choice is checked against it, and the choice is erased on
     every launch. `keepCfg` is the contract's own opt-out from normalisation
     (board.js:213) and is what keeps a chosen account, goal or anchor chosen.
     The cost is bounded and was checked case by case: this template's `render()`
     branches on SIZE, never on a stale style — and the one thing a stale style
     could still have reached, the companion figure the ⓘ describes, is now gated
     on size inside `countdownCalc()` itself, so face and ⓘ answer to the same
     rule. The real fix — normalisation that preserves an unknown value for a
     read-derived knob instead of dropping it — belongs to the board mechanic's
     own files and is reported, not patched from here. */
  keepCfg: true,

  /* B13, verbatim: the EVENT NAME MOVES INTO THE KICKER; the number stays on the
     face, where it always was. */
  title: 'Countdown',
  tray: 'Countdown',

  kicker(cfg, item) {
    const c = countdownCalc(readOf(item), cfg, sizeOf(item));
    if (!c) return 'no event';
    return c.ev.lbl + ' · counting to ' + c.ev.date + (c.ev.approx ? ' · approximate' : '');
  },

  /* The stamp is the DATASET DATE: this card's claim is about the capture set's
     own day, and it has no capture of its own to point at. */
  stamp() { return datasetDate() || ''; },

  note(cfg, item) {
    const read = readOf(item);
    if (!read) {
      return 'This card’s own read of the dated anchors has not landed yet, so there is nothing to '
        + 'count to. The card is waiting, not empty.';
    }
    if (!eventsOf(read).length) {
      return absentNote('dated anchor',
        'A countdown counts to a date this dataset holds — a release date or a goal’s own date. '
        + ws() + ' holds neither, so there is nothing to count to.',
        { stampIso: datasetDate() });
    }
    const c = countdownCalc(read, cfg, sizeOf(item));
    if (!c) return 'No event is selected, so there is nothing to count to.';
    const ds = c.from;
    const auto = !(cfg && cfg.event);
    return (ds
      ? c.days + ' days from ' + ds + ' to ' + c.ev.date + '. '
        + 'That first date is the DATASET DATE — the day this capture set was generated for — not '
        + 'the day you are reading this. This page never reads a clock, so the number does not move '
        + 'on its own; it moves when a new capture set arrives. '
      : 'The dataset date is not known in this build, so the days between it and ' + c.ev.date
        + ' cannot be counted. The card states that rather than counting from today’s clock, which '
        + 'would claim a freshness the capture set does not have. ')
      + (auto ? 'No anchor has been chosen on this card, so it counts to the nearest one ahead of '
        + 'the dataset date: ' + c.ev.lbl + '. ' : '')
      + (c.ev.approx ? 'THE TARGET DATE IS APPROXIMATE. ' + c.ev.note + ' ' : c.ev.note + '. ')
      + (c.comp
        ? 'The companion figure is ' + exact(c.comp.total) + ' cumulative catalog streams at the '
          + c.comp.at + ' capture — a SUM this app computes across ' + c.comp.releases
          + ' releases, never a platform-reported number, and the platforms behind it were '
          + 'captured on different days. '
          + (c.comp.partial
            ? 'It totals ' + c.comp.figuresIn + ' of ' + c.comp.figuresSeen + ' platform figures — '
              + (c.comp.figuresSeen - c.comp.figuresIn) + ' had no reported total yet and are '
              + 'left out of the sum rather than counted as zero. '
            : 'Every platform figure on record for those releases is in it. ')
          + 'It is shown beside the countdown, not projected forward to it. '
        : 'No companion figure is shown, so the card carries the count and nothing else. ');
  },

  cat: 'Actions',
  desc: 'Days from the dataset date to a date you care about, optionally beside one real catalog figure.',
  sizes: ['1x1', '2x1'],
  /* WAVE-B-3 · the declared size window. A countdown is ONE number and a date:
     it is honest at 1x1 (its default) and would only grow whitespace past
     `2x1`, so the ceiling refuses the pointless 2x2. */
  defaultSize: '1x1',
  minSize: '1x1',
  maxSize: '2x1',

  /* The companion knob is named `style` rather than `comp` on purpose: it is the
     SIZE-GATED knob on this template, and `cycleSize()` announces a size-forced
     fallback by watching `cfg.style`. Naming it anything else would let the
     companion figure vanish on a resize without a word. */
  cfgDefault: { event: null, style: 'plain' },

  cfgSchema: [
    {
      key: 'event',
      label: 'Counting to',
      kind: 'choice',
      options() {
        const read = rosterNow();
        const list = eventsOf(read);
        if (!list.length) {
          return [{
            v: null, lbl: 'No dated anchor', disabled: true,
            reason: 'a countdown counts to a date this dataset holds — a release date or a goal’s '
              + 'own date — and this workspace holds neither',
          }];
        }
        return list.map((e) => ({ v: e.v, lbl: e.lbl + (e.approx ? ' (approx)' : '') })).concat([{
          v: 'custom', lbl: 'Custom date…', disabled: true,
          reason: 'a custom date needs a date field, and this sheet is chips only — the presets are '
            + 'the dates this dataset can anchor to',
        }]);
      },
    },
    {
      key: 'style',
      label: 'Companion figure',
      kind: 'choice',
      options() {
        const read = rosterNow();
        const cat = read && read.catalog;
        return [
          { v: 'plain', lbl: 'Days only' },
          cat
            ? { v: 'stat', lbl: 'Days + catalog streams', allowed(sz) { return sz === '2x1'; } }
            : {
              v: 'stat', lbl: 'Days + catalog streams', disabled: true,
              reason: 'no release in this workspace carries a captured stream total, so there is no '
                + 'catalog figure to stand beside the count — and a zero would not be one',
            },
        ];
      },
    },
  ],

  async load(cfg, api) {
    const accountId = api && api.accountId;
    const [disco, goalsVM] = await Promise.all([
      loadDiscographyVM(accountId).catch(() => null),
      loadGoalsVM(accountId),
    ]);

    const events = [];
    const releases = (disco && Array.isArray(disco.releases)) ? disco.releases : [];
    for (const r of releases) {
      if (!r || !r.releaseDate) continue;
      const iso = String(r.releaseDate).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
      events.push({
        v: 'r:' + r.id, lbl: r.title || 'Untitled release', date: iso, approx: false,
        note: 'the release date this catalog records for it',
      });
    }
    for (const g of ((goalsVM && goalsVM.goals) || [])) {
      const iso = String(g.windowEnd || g.windowAnchor || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
      events.push({
        v: 'g:' + g.id, lbl: g.title || 'Untitled goal', date: iso, approx: false,
        note: 'the date this goal is set against',
      });
    }
    events.push(...quarterEnds(datasetDate()));
    /* AHEAD FIRST, each group by date. Two reasons: the knob reads as a list of
       things to count TO rather than a mixed archive, and the first entry is
       therefore the same anchor `eventBy(null)` resolves to — so the fallback
       and the roster can never disagree about which anchor "no choice" means. */
    const ds = datasetDate();
    const past = (e) => (ds ? (dnum(e.date) < dnum(ds) ? 1 : 0) : 0);
    events.sort((a, b) => (past(a) - past(b))
      || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    /* The companion: the catalog's own captured totals, summed and dated by the
       NEWEST capture behind them. Null — never zero — when nothing is captured.
       FR-14 (d) / SD-BSET-1: `s.total` can itself be null (a platform share
       this release has a row for but no reported total yet) — `Number(s.total
       || 0)` used to fold that null into the sum as a silent zero, so a
       release with e.g. 2 of 3 platform figures reported still printed a
       total that READS as "every platform", the exact claim the ⓘ text below
       makes in words. Nulls are now SKIPPED from the sum (not zeroed) and
       counted separately, so the figure states its own denominator instead of
       overclaiming completeness it does not have. */
    let catalog = null;
    let total = 0;
    let at = null;
    let counted = 0;
    let figuresIn = 0;
    let figuresSeen = 0;
    for (const r of releases) {
      const shares = Array.isArray(r.platformShares) ? r.platformShares : [];
      if (!shares.length) continue;
      counted += 1;
      for (const s of shares) {
        figuresSeen += 1;
        if (s.total != null) {
          total += Number(s.total);
          figuresIn += 1;
        }
        const d = s.capturedAt ? String(s.capturedAt).slice(0, 10) : null;
        if (d && (!at || d > at)) at = d;
      }
    }
    if (counted && at && figuresIn) {
      catalog = {
        total, at, releases: counted, figuresIn, figuresSeen,
        partial: figuresIn < figuresSeen,
      };
    }

    return remember(api && api.iid, { events, catalog });
  },

  /* B12 BUDGET — countdown.
       1x1 : the day number · its unit line. The event NAME and the approximate-
             anchor caveat both move to the ⓘ, which is the only way a 42px
             numeral and four stacked lines ever fit 61px.
       2x1 : a two-column form — the numeral beside the unit, the event name, the
             anchor caveat, and the optional companion figure. */
  render(cfg, item, data) {
    const size = sizeOf(item);
    const read = data || readOf(item);
    if (!read) return noData('This card has not read its anchors yet.', '', { size });

    if (!eventsOf(read).length) {
      return absentHere('dated anchor',
        'A countdown counts to a date this dataset holds — a release date or a goal’s own date. '
        + 'This workspace holds neither, so there is nothing to count to and no number to print.',
        { workspace: ws(), size, stampIso: datasetDate() });
    }

    const c = countdownCalc(read, cfg, size);
    if (!c) {
      return noData('No event is selected.', 'Pick one in Edit widget.', { size });
    }
    if (c.days == null) {
      return noData('The dataset date is not known, so there is no count.',
        'This card counts from the day the capture set was generated for, never from a clock — so '
        + 'with no dataset date there is no number to state. The anchor itself is ' + c.ev.date + '.',
        { size });
    }

    const numeral = c.days < 0 ? '—' : exact(c.days);
    const unit = c.days < 0
      ? escapeHtml('that date has passed')
      : 'days · from ' + dsp(c.from);

    if (size === '1x1') {
      return '<div class="cd cdc">'
        + '<div class="cdn">' + numeral + '</div>'
        + '<div class="cdu">' + unit + '</div>'
        + '</div>';
    }

    let h = '<div class="cd cd2">'
      + '<div class="cdn">' + numeral + '</div>'
      + '<div class="cdu">' + unit + '</div>'
      + '<div class="cde">' + escapeHtml(c.ev.lbl) + '</div>'
      + '<div class="cdapx">' + dsp(c.ev.date)
      + escapeHtml(c.ev.approx ? ' · approximate anchor' : ' · exact date') + '</div>';
    if (c.comp) {
      // FR-14 (d): the label states its own denominator the moment the sum is
      // partial — never a silent "catalog streams" claim over a total that
      // quietly dropped platforms with no reported figure yet.
      const partialNote = c.comp.partial
        ? ' · across ' + c.comp.figuresIn + ' of ' + c.comp.figuresSeen + ' platform figures'
        : '';
      h += '<div class="cdcomp">'
        + '<div class="gpk">catalog streams · computed here · to ' + dsp(c.comp.at)
        + escapeHtml(partialNote) + '</div>'
        + '<div class="gpv">' + nw(exact(c.comp.total)) + '</div></div>';
    }
    return h + '</div>';
  },
});
