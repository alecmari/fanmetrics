// screens/explore/evidence.js — U-53a: THE EVIDENCE RAIL, one body per family.
//
// Contract: EXPLORE-REFINED.html `renderRight()` :1329-1373, plus `.savedrow` /
// `.savebtn` :235-240.
//
// FIVE BLOCKS PER FAMILY, in the artifact's own order (the density floor):
//   1 · Evidence · sources        — platform + capture date, AMBER when stale
//   2 · This calculation          — the fact table
//   3 · the prose `calc` formula
//   4 · Limits & exclusions       — the `.excl` list
//   5 · Saved investigations      — the list + SAVE THIS INVESTIGATION
//
// PURE STRING RENDER. Every block reads either the rail payload
// (`vm.evidence`, from adapters/explore-audience-adapter.js's
// `loadExploreEvidenceVM`) or the family's OWN already-derived display model —
// `growthVM` / `outliersVM` / `crossplatVM` / `timingVM` / `geoVM`, imported
// from the five family modules. That import is the whole point: the rail's
// "Releases: 12 ranked" and the canvas's twelve rows are THE SAME derivation
// evaluated once per render, so the rail can never claim a count the canvas
// does not show. It is also why the rail needs no read of its own beyond the
// sources block.
//
// THE ARTIFACT'S BAKED FACTS ARE NOT PORTED AS FACTS. `renderRight` carries
// demo values — `P('amazon','Jun 1',1)`, `'weekly manual snapshots'`,
// `'8 posts per account'`, `EXPLORE.geo.song` — that are claims about ITS
// dataset. Each is either re-derived from this workspace's own record or
// dropped, and every drop is recorded in the deviations list at the foot of
// this file. The artifact's METHOD sentences (the `calc` prose, the exclusion
// reasons that describe how the analysis works rather than what it found) are
// ported verbatim, because those are the contract.
//
// SAVED INVESTIGATIONS — §4 D-02 IS CLOSED. This block used to be typed-absent
// with a permanently inert button, because there was no store and no channel.
// Both now exist: migration 047's `saved_investigations` table behind the
// `investigations:*` channels, reached from here through
// adapters/investigations-adapter.js. The button saves, the list is real, and a
// row opens back into the question it was saved from.
//
// WHAT IS SAVED IS THE QUESTION, NEVER THE ANSWER, and the block prints its own
// scope line for each row (persona · muted platforms). That line is not
// decoration: the old app's saved views stored the visible chips and dropped the
// scope, so reopening one silently answered a different question under the same
// name. The artifact's own three `.savedrow` entries remain demo data (L2) and
// are not ported — the rows here are this workspace's own records.

import { escapeHtml, formatFullNumber, platformGlyph } from '../../lib.js';
import { noData } from '../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../components/popover-content.js';
import { registerEvidenceBody } from './view.js';
import { defaultParams, FAMILY_PLATFORMS, familyById } from './families.js';
import { growthVM } from './families/growth.js';
import { outliersVM, MIN_BASELINE_POSTS } from './families/outliers.js';
import { crossplatVM } from './families/crossplat.js';
import { timingVM } from './families/timing.js';
import { geoVM, geoSourceName } from './families/geo.js';

// The capture record names Apple Music 'applemusic'; the geo window may say 'apple'.
const geoBasePlatform = (k) => (k === 'apple' ? 'applemusic' : k);
import { liftVM, liftWhy, LIFT_RELEASE_CAP, LIFT_METRIC_KEY } from './families/lift.js';
import { surgesVM } from './families/surges.js';
import { trajectoriesVM } from './families/trajectories.js';
import { pitchingVM } from './families/pitching.js';

// ── 0 · SMALL SHARED PIECES ─────────────────────────────────────────────────

const POP_PREFIX = 'xp:evidence:'; // S9 U7 consolidated `xp:` ⓘ idiom

function popArg(v) {
  return encodeURIComponent(v == null ? '' : String(v));
}

/** `xp:evidence:<kind>[:<arg>…]` — this file's own ⓘ namespace. Sibling
 *  members of the same `xp:` idiom: `xp:fam-a:` (U-51's group), `xp:timing:`
 *  (U-52), `xp:geo:` (U-52), `xp:chassis:` (U-50, pop-keys.js). */
export function evPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
}

export function evWhy(key, aria) {
  return (
    '<button type="button" class="whyq" data-action="pop"'
    + ` data-pop="${escapeHtml(key)}"`
    + ` aria-label="${escapeHtml(aria)}" aria-expanded="false">ⓘ</button>`
  );
}

function decodeKey(rest) {
  return String(rest || '').split(':').map((s) => {
    try { return decodeURIComponent(s); } catch (_) { return s; }
  });
}

registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const parts = decodeKey(rest);
    const kind = parts[0];

    if (kind === 'stale') {
      return popKicker('older than the rest')
        + popBody(`The most recent capture for this connection is ${parts[1] || 'more'} days old — `
          + `past the ${parts[2] || ''}-day mark this rail paints amber at.`)
        + popMeta('A stale connection\'s totals freeze where they were last read. Any gain '
          + 'measured against them may be understated, and nothing below re-estimates it.');
    }
    if (kind === 'nocapture') {
      return popKicker('never captured')
        + popBody('This connection is enabled but has produced no data yet, so there is no '
          + 'capture date to show.')
        + popMeta('"Not captured" is not "zero". Nothing from this platform is included in '
          + 'the analysis, and no placeholder stands in for it.');
    }
    if (kind === 'origin') {
      return popKicker('capture origin')
        + popBody(`The stream-source breakdown for this platform was recorded by: ${parts[1] || 'unknown'}.`)
        + popMeta('Recorded per capture window by the store, not inferred here. A platform '
          + 'with no stream-source window carries no origin and none is guessed.');
    }
    if (kind === 'savehow') {
      return popKicker('what a saved question keeps')
        + popBody('Saving keeps the QUESTION, never the answer: this family, the chip values '
          + 'above it, the persona it is scoped to, and the platforms you have muted on the '
          + 'canvas. Opening it again re-runs those chips against the captures that exist at '
          + 'that moment.')
        + popMeta('That is why a saved answer is safe to print on the board: the same chips '
          + 'over the same captures return the same answer, so an answer that changed means '
          + 'the captures changed and nothing else. The scope is stored because the same chips '
          + 'under a different persona are a different question.');
    }
    if (kind === 'savedscope') {
      return popKicker('the scope this question was saved under')
        + popBody(parts[1] || 'This question is scoped to the whole artist.')
        + popMeta('Scope is stored with the question, not re-read from the screen. Opening it '
          + 'restores the scope it was asked under rather than answering under whatever scope '
          + 'happens to be selected now.');
    }
    if (kind === 'savedgone') {
      return popKicker('this question’s persona no longer exists')
        + popBody(`It was saved scoped to “${parts[1] || 'a persona'}”, and that persona has `
          + 'since been removed.')
        + popMeta('The record is kept and stated rather than quietly widened to the whole '
          + 'artist — a silent widening would answer a different question under the same name. '
          + 'Re-save it under a scope that exists, or remove it.');
    }
    if (kind === 'noartist') {
      return popKicker('no artist is selected')
        + popBody('A saved question is scoped to one artist, so there is nowhere to save this '
          + 'one until a workspace is active.')
        + popMeta('The button is shown rather than hidden: an empty control that says why is a '
          + 'fact and a missing control is a guess.');
    }
    if (kind === 'calc') {
      // OWNER RULING 2026-08-20 item 5 — the formula moved off the rail and
      // onto this ⓘ. The body is RAW markup, not `popBody`, because the calc
      // prose carries the `b()` emphasis the artifact drew it with and popBody
      // escapes. Every interpolation inside those five strings was audited when
      // this moved: each is a literal, a number, or already through escapeHtml
      // (`b()` escapes its own argument). A future calc string that interpolates
      // free text MUST route it through escapeHtml or `b()` — nothing here will.
      const html = CALC_HTML.get(parts[1] || '');
      if (!html) {
        return popKicker('this calculation')
          + popBody('The formula is drawn from the rail that is currently open. '
            + 'Nothing is stated here for an analysis that has not been read.');
      }
      return popKicker('this calculation') + `<div class="pb">${html}</div>`;
    }
    if (kind === 'srcnone') {
      return popKicker('no connection for this analysis')
        + popBody('This analysis reads from platforms none of which is an enabled connection '
          + 'on this workspace, so there is no capture record to list.')
        + popMeta('The rail lists what was actually read. An empty list here means the '
          + 'canvas has nothing behind it either — it is not a rendering gap.');
    }
    return '';
  },
});

function shortDate(iso) {
  if (!iso) return null;
  const t = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/**
 * A224 — `Span` reused `shortDate()` (month + day, no year), fine for the
 * sources block's capture stamps (always within the current run) but wrong
 * for a daily listener series that can and does cross a year boundary: a
 * 299-point series from Aug 18 2025 to Aug 17 2026 rendered as "Aug 18 – Aug
 * 17", read backwards. Verified live: the chart's own aria-label ("… from
 * Aug 18, 2025 to Aug 17, 2026") and this fact's raw dates agree — only the
 * DISPLAY was missing the year that would have disambiguated it.
 */
function fullSpanDate(iso) {
  if (!iso) return null;
  const t = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

/* S9 · U5 — `sect`/`fact`/`excl`/`disclosure` are EXPORTED now.
 *
 * The Compare segment's evidence rail (screens/explore/compare/view.js) is the
 * same rail in the same 340px column, carrying the same four kinds of row: a
 * section head, a fact pair, an amber exclusion, and a counted disclosure.
 * Re-declaring those four helpers there would have put a second definition of
 * the rail's vocabulary in the tree — the exact duplication this file's own
 * header warns about — so the primitives are shared and only the CONTENT
 * differs. What is NOT shared is `shell()`: it hard-codes the family sources
 * block, the per-family calc ⓘ and the saved-investigations block, none of
 * which Compare has (see that view's header for the saved-comparison ruling). */
export function sect(label) {
  return `<div class="xe-sect">${escapeHtml(label)}</div>`;
}

/* OWNER RULING 2026-08-20 item 5 — "the evidence panel takes too much space and
 * doesn't give information in a clear concise way."
 *
 * The densification is three moves and NO fact is dropped by any of them:
 *   1 · the source list tightens to one line per source (CSS only — the row was
 *       already one line; its leading was not);
 *   2 · `This calculation` keeps its definition-list fact rows, which are the
 *       scannable half, and the PROSE FORMULA — three or four lines of
 *       running text in a 340px column, the single biggest block on the rail —
 *       moves behind this head's ⓘ, using the rail's own existing popover
 *       idiom rather than a new affordance;
 *   3 · every section's own margins tighten (CSS).
 *
 * WHY A MAP AND NOT AN ARGUMENT IN THE KEY. `evPopKey` encodes its args INTO
 * the key string, and a four-line formula with markup in it is not a key. The
 * rail is rendered before any ⓘ can be clicked, so the render stores the built
 * formula under the family id and the popover builder reads it back. The map
 * holds at most five entries — one per family — and each render overwrites its
 * own, so it neither grows nor goes stale. */
const CALC_HTML = new Map();

/** `sect()` plus a trailing ⓘ. Used only by the `This calculation` head. */
function sectWhy(label, key, aria) {
  return `<div class="xe-sect xe-sect--why">${escapeHtml(label)}${evWhy(key, aria)}</div>`;
}

/* B261 (POLISH iter-1, DESIGN-STANDARD §7 "progressive disclosure over flat
 * sprawl", §4 "three label levels max").
 *
 * The rail ran FOUR peer `.xe-sect` heads in a 340px column on every family,
 * with measured internal overflow of 555px (outliers) / 421px (cross-platform)
 * / 319px (timing) — a flat wall, not a rail. `Evidence · sources` and `This
 * calculation` stay open (they are the answer's provenance and its method);
 * everything that qualifies rather than establishes rides behind a disclosure
 * carrying its TRUE count, so the reader is never told less than the fact.
 *
 * Native <details> deliberately: no handler, no state key, and it survives a
 * re-render the way a JS-driven collapse would not.
 *
 * FIX PASS — this default ships CLOSED. The first build left it `true`, which
 * left the rail exactly as the finding described it: four peer heads, flat, at
 * rest. The lane's own conflict note gates two things and only two — B262's
 * ROW-LIST disclosure defaults (47 countries / 50 cities / 56 matchups, where
 * collapsing changes what the owner reads at rest on an operational surface)
 * and B261's SAVE-BLOCK removal. The limits list is neither: B261's stated fix
 * is "collapse `Limits & exclusions` behind a count disclosure", the count is
 * carried truthfully in the head, and one click restores it. Nothing is
 * hidden — the number of exclusions is stated before the reader opens it, so
 * the rail never says less than the fact. */
const DISCLOSURE_DEFAULT_OPEN = false;

export function disclosure(label, count, bodyHtml, { defaultOpen = DISCLOSURE_DEFAULT_OPEN } = {}) {
  const n = Number.isFinite(count) ? String(count) : '';
  // The count pill reads as a bare numeral next to the label, so the summary
  // carries its own accessible name — otherwise the head announces
  // "Limits & exclusions1" instead of "1 exclusion".
  const aria = n
    ? `${label} — ${n} ${Number(n) === 1 ? 'exclusion' : 'exclusions'}`
    : label;
  return `<details class="xe-disc"${defaultOpen ? ' open' : ''}>`
    + `<summary class="xe-sect" aria-label="${escapeHtml(aria)}">${escapeHtml(label)}`
    + (n ? `<span class="xe-disc-n" aria-hidden="true">${escapeHtml(n)}</span>` : '')
    + '</summary>'
    + bodyHtml
    + '</details>';
}

/* B261 — the Saved-investigations block is OWNER-GATED (removing a visible
 * capability from every family is a product decision, not a craft fix). The
 * block's fate is this one flag: `true` keeps it on the rail — now LIVE against
 * migration 047 rather than inert — and `false` retires it in one edit the day
 * the owner rules. Nothing else in this file references `savedBlock()`. */
// 2026-09-24 optimize-16 (U17): OFF. The rail is now the answer page's ⓘ
// method disclosure, so "Save this question" moved into the answer header and
// the saved list moved onto the Ask landing (ask-view.js) — both reuse
// `savedRow` / the same `x-inv-*` verbs below. Flipping this back restores the
// old rail block unchanged.
const SHOW_SAVED_INVESTIGATIONS = false;

/** The `.fact` grid row (:1367). `v` is already-escaped markup OR a plain
 *  string; plain strings are escaped here. */
export function fact(k, v, { raw = false } = {}) {
  return `<div class="xe-fact"><span class="xe-k">${escapeHtml(k)}</span>`
    + `<span class="xe-v">${raw ? v : escapeHtml(v == null ? '—' : String(v))}</span></div>`;
}

/** The `.excl` row (:1370) — amber ring + the sentence. */
export function excl(text) {
  return `<div class="xe-excl"><span class="xe-ico" aria-hidden="true">!</span>`
    + `<span>${escapeHtml(text)}</span></div>`;
}

/* `calcBlock()` is GONE, not merely unused — owner ruling 2026-08-20 item 5
 * moved its content behind the `This calculation` head's ⓘ (see `sectWhy` and
 * the `calc` branch of the pop registry above). `.xe-calc` survives in
 * 22-explore-aud.css only as the popover body's inherited type; nothing emits
 * the class any more. */

/** Emphasis inside the `calc` prose — the artifact's `<b>` (:1364). */
function b(s) {
  return `<b>${escapeHtml(s)}</b>`;
}

// ── 1 · BLOCK 1 · EVIDENCE · SOURCES ────────────────────────────────────────

/**
 * The sources block for one family.
 *
 * The artifact lists a fixed platform set per family with baked dates. The port
 * keeps the SET (families.js's `FAMILY_PLATFORMS`, ported verbatim from the
 * artifact's own `src` maps) and replaces every date with this workspace's own
 * last-capture day. Compound accounts stay DISTINCT: `instagram` and
 * `instagram_2` are two rows, because they are two capture records.
 */
export function sourcesBlock(familyId, ev, only) {
  // `only`: the one platform the window on screen came from (geo), so the block
  // never lists a platform the data did not.
  const wanted = Array.isArray(only) && only.length ? only : (FAMILY_PLATFORMS[familyId] || []);
  if (!ev) {
    return sect('Evidence · sources') + noData(
      'The capture record has not been read for this screen yet.',
      'Nothing below is dated until it lands.',
    );
  }
  if (ev.unread) {
    return sect('Evidence · sources') + noData(
      'The capture record could not be read.',
      'This is an unreadable store, not an empty one — no dates are shown rather than dates '
      + 'that might be stale in a way we cannot see.',
    );
  }
  const rows = (ev.platforms || []).filter((p) => wanted.indexOf(p.basePlatform) >= 0);
  if (!rows.length) {
    return sect('Evidence · sources')
      + `<div class="xe-none">No connected platform feeds this analysis`
      + evWhy(evPopKey('srcnone'), 'Why this list is empty') + '</div>';
  }
  return sect('Evidence · sources') + rows.map((p) => {
    const when = shortDate(p.capturedAt);
    const stamp = when
      ? `<span class="xe-when${p.stale ? ' amb' : ''}">${escapeHtml(when)}</span>`
        + (p.stale
          ? evWhy(evPopKey('stale', String(p.gapDays == null ? '' : p.gapDays), '14'),
            'Why this capture date is flagged')
          : '')
      : `<span class="xe-when none">never</span>`
        + evWhy(evPopKey('nocapture'), 'Why there is no date');
    const origin = p.sourceOrigin
      ? evWhy(evPopKey('origin', p.sourceOrigin), 'How this platform was captured')
      : '';
    return `<div class="xe-srcrow">${platformGlyph(p.platformKey, 16)}`
      + `<span class="xe-pn">${escapeHtml(p.label || p.platformKey)}</span>`
      + `${origin}${stamp}</div>`;
  }).join('');
}

// ── 2 · BLOCK 5 · SAVED INVESTIGATIONS (§4 D-02) ────────────────────────────

/**
 * The scope sentence for one saved row. This is the half the old app's saved
 * views dropped — the persona and the muted platforms — so it is printed, not
 * implied. A row whose persona has been deleted says so rather than reading as
 * an artist-wide question.
 */
export function savedScopeText(s) {
  const bits = [];
  if (s.personaMissing) bits.push(`persona “${s.personaName}” removed`);
  else if (s.personaName) bits.push(s.personaName);
  else if (s.personaId) bits.push('one persona');
  else bits.push('all personas');
  if (s.hiddenPlatforms && s.hiddenPlatforms.length) {
    bits.push(`${s.hiddenPlatforms.length} platform`
      + `${s.hiddenPlatforms.length === 1 ? '' : 's'} muted`);
  }
  return bits.join(' · ');
}

export function savedRow(s) {
  const scope = savedScopeText(s);
  const why = s.personaMissing
    ? evWhy(evPopKey('savedgone', s.personaName || ''), 'Why this question’s scope is flagged')
    : evWhy(evPopKey('savedscope', scope), 'The scope this question was saved under');
  return '<div class="xe-savedrow' + (s.personaMissing ? ' amb' : '') + '">'
    + '<button type="button" class="xe-savedname" data-action="x-inv-open"'
    + ` data-id="${escapeHtml(s.id)}"`
    + ` title="${escapeHtml(s.question || s.name)}">${escapeHtml(s.name)}</button>`
    + `<span class="xe-savedscope">${escapeHtml(scope)}</span>${why}`
    + '<button type="button" class="xe-savedrm" data-action="x-inv-delete"'
    + ` data-id="${escapeHtml(s.id)}"`
    + ` aria-label="Remove the saved question ${escapeHtml(s.name)}">✕</button>`
    + '</div>';
}

/**
 * The SAVE control. Three states and only three, each of which states its own
 * case rather than vanishing:
 *   · no active artist  — present, disabled, reason on a ⓘ (a saved question is
 *                          artist-scoped, so there is nowhere to put it)
 *   · closed            — the button
 *   · open              — the name field + confirm/cancel
 */
function saveControls(st, ctx) {
  const hasArtist = !!(ctx && ctx.activeArtistId);
  if (!hasArtist) {
    return '<button type="button" class="xe-savebtn" disabled aria-disabled="true">'
      + 'Save this investigation</button>'
      + '<div class="xe-savenote">No artist selected'
      + evWhy(evPopKey('noartist'), 'Why this button is inert') + '</div>';
  }
  const open = !!(st && st.formOpen);
  const busy = !!(st && st.busy);
  if (!open) {
    return '<button type="button" class="xe-savebtn" data-action="x-inv-save-open">'
      + 'Save this investigation</button>'
      + '<div class="xe-savenote">Keeps the question, not the answer'
      + evWhy(evPopKey('savehow'), 'What a saved question keeps') + '</div>'
      + (st && st.error ? `<div class="xe-saveerr">${escapeHtml(st.error)}</div>` : '');
  }
  const draft = (st && typeof st.draft === 'string') ? st.draft : '';
  return '<div class="xe-saveform">'
    + '<input type="text" class="xe-saveinput" data-action="x-inv-save-name"'
    + ' maxlength="120" placeholder="Name this question"'
    + ' aria-label="Name for this saved question"'
    + ` value="${escapeHtml(draft)}">`
    + '<div class="xe-saverow">'
    + '<button type="button" class="xe-savebtn xe-savebtn--go" data-action="x-inv-save-confirm"'
    + (busy || !draft.trim() ? ' disabled aria-disabled="true"' : '')
    + `>${busy ? 'SAVING…' : 'SAVE'}</button>`
    + '<button type="button" class="xe-savebtn xe-savebtn--no" data-action="x-inv-save-cancel">'
    + 'CANCEL</button>'
    + '</div>'
    + (st && st.error ? `<div class="xe-saveerr">${escapeHtml(st.error)}</div>` : '')
    + '</div>';
}

/**
 * BLOCK 5 · saved investigations. Backed by migration 047 through
 * adapters/investigations-adapter.js; `ctx.exploreSavedInv` is the route load's
 * own three-state read (see handlers.js's ensureSavedInvState).
 *
 * THE THREE STATES ARE NEVER MERGED. "not read yet", "could not be read" and
 * "read, and none are saved" are three different facts and print three
 * different sentences — collapsing the middle one into the last would print
 * "none saved" over a failed read.
 */
function savedBlock(ctx) {
  const st = (ctx && ctx.exploreSavedInv) || null;
  const head = sect('Saved investigations');
  if (!st || st.loading) {
    return head + noData(
      'Saved questions have not been read for this screen yet.',
      'Nothing is listed until that read lands.',
    ) + saveControls(st, ctx);
  }
  if (!st.read) {
    return head + noData(
      'Saved questions could not be read.',
      'This is an unreadable store, not an empty one — no list is drawn rather than an empty '
      + 'list that would read as "none have been saved".',
    ) + saveControls(st, ctx);
  }
  const list = Array.isArray(st.list) ? st.list : [];
  const body = list.length
    ? list.map(savedRow).join('')
    : noData(
      'No investigation has been saved.',
      'The list is shown rather than hidden so its absence is a stated fact. Saving keeps the '
      + 'question — this family, its chips, and the scope it was asked under — never the answer.',
    );
  return head + body + saveControls(st, ctx);
}

// ── 3 · THE FIVE RAILS ──────────────────────────────────────────────────────

function shell(familyId, ev, facts, calcHtml, exclusions, ctx, only) {
  // Store before rendering the head: the ⓘ that reads this map is emitted on
  // the very next line, and the popover cannot open before the render lands.
  CALC_HTML.set(familyId, calcHtml);
  return sourcesBlock(familyId, ev, only)
    + sectWhy('This calculation', evPopKey('calc', familyId),
      'The formula behind this calculation')
    + facts
    // B261 — the count is the TRUE number of exclusions applied; a run with
    // none says so in its own body rather than counting to zero in the head.
    + disclosure(
      'Limits & exclusions',
      exclusions.length || null,
      exclusions.length ? exclusions.join('') : excl('No exclusion applied to this run.'),
    )
    + (SHOW_SAVED_INVESTIGATIONS ? savedBlock(ctx) : '');
}

/** Every family's rail carries the same "what did NOT get read" line when the
 *  workspace has stale connections feeding it — the artifact's own hardcoded
 *  "Amazon, YouTube, SoundCloud stale since May–Jun" sentence, re-derived. */
function staleExclusion(familyId, ev) {
  if (!ev || ev.unread) return null;
  const wanted = FAMILY_PLATFORMS[familyId] || [];
  const stale = (ev.platforms || [])
    .filter((p) => wanted.indexOf(p.basePlatform) >= 0 && p.stale)
    .map((p) => p.label || p.platformKey);
  if (!stale.length) return null;
  return excl(`${stale.join(', ')} last captured more than 14 days ago; their totals freeze `
    + 'there, so gains measured against them may be understated');
}

function railFor(familyId, vm, ctx, build) {
  const ev = (vm && vm.evidence) || null;
  const raw = vm && vm.families ? vm.families[familyId] : undefined;
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const fam = familyById(familyId);
  if (raw === undefined || raw === null) {
    // The canvas is in the same state; the rail says the same thing rather than
    // dating an analysis that has not run.
    return sourcesBlock(familyId, ev)
      + sect('This calculation')
      + noData(
        `The ${fam ? fam.k : familyId} analysis has not been read for this screen yet.`,
        'No fact table is drawn for a calculation that has not run.',
      )
      + (SHOW_SAVED_INVESTIGATIONS ? savedBlock(ctx) : '');
  }
  return build(raw, params, ev);
}

// ── growth ──────────────────────────────────────────────────────────────────

registerEvidenceBody('growth', (vm, ctx) => railFor('growth', vm, ctx, (raw, params, ev) => {
  const g = growthVM(raw, params);
  const facts = g.unread
    ? noData('The release catalog could not be read.',
      'No counts are stated for a catalog that did not answer.')
    : fact('Releases', `${formatFullNumber(g.rows.length)} ranked`)
      + fact('Window', `${g.winLabel} before each release’s last capture`)
      + fact('Ranked by', g.rank === 'pct' ? '% growth' : 'streams gained')
      + fact('Catalog', `${formatFullNumber(g.catalogSize)} releases read`);
  const exclusions = [];
  if (!g.unread && g.unmeasured > 0) {
    exclusions.push(excl(`${formatFullNumber(g.unmeasured)} release`
      + `${g.unmeasured === 1 ? '' : 's'} excluded — no capture at or before the window's `
      + 'start, so the gain cannot be measured'));
  }
  if (!g.unread && g.rankFellBack) {
    exclusions.push(excl('No release has a computable percentage in this window, so the '
      + 'ranking fell back to raw gain'));
  }
  const st = staleExclusion('growth', ev);
  if (st) exclusions.push(st);
  // 2026-09-27 optimize-16 w2c (honesty law): per service, never summed.
  const calc = `${b('Gain')} = one service’s streams at its last reading in the window − the same `
    + `service’s reading ≤${escapeHtml(g.winLabel)} before it. Each release is ranked by its leading `
    + `service; services are never added together. ${b('%')} = that gain ÷ that service’s prior `
    + `total. ${g.rank === 'pct'
      ? 'Ranking by %; a release with no measured prior total carries no percentage and is stated as such.'
      : 'Ranking by raw gain.'}`;
  return shell('growth', ev, facts, calc, exclusions, ctx);
}));

// ── outliers ────────────────────────────────────────────────────────────────

registerEvidenceBody('outliers', (vm, ctx) => railFor('outliers', vm, ctx, (raw, params, ev) => {
  const o = outliersVM(raw, params);
  const facts = o.unread
    ? noData('The post history could not be read.',
      'No counts are stated for a history that did not answer.')
    : fact('Posts', `${formatFullNumber(o.scanned)} with metrics`)
      + fact('Accounts', `${formatFullNumber(o.lanes.length)} met the minimum sample`)
      + fact('Threshold', `×${o.thr} ${o.dir} account median`)
      + fact('Min sample', `${MIN_BASELINE_POSTS} posts per account`);
  const exclusions = [];
  for (const x of (o.unread ? [] : (o.excluded || []))) {
    exclusions.push(excl(`${x.platformKey}: ${x.reason}`));
  }
  if (!o.unread && o.capped) {
    exclusions.push(excl('More posts exist than were read — every median here is a median of '
      + 'the most recent captured page, not of the account\'s whole history'));
  }
  // Method sentences, ported verbatim (:1345-1347).
  exclusions.push(excl(o.dir === 'below'
    ? 'Low outliers can also mean the platform stopped serving the post — check capture dates '
      + 'before concluding'
    : 'Thresholds are editable in the question — ×2 casts wider, ×5 keeps only the extremes'));
  const st = staleExclusion('outliers', ev);
  if (st) exclusions.push(st);
  const calc = `Each account’s ${b('median')} is computed from its own captured posts (views `
    + `where available, likes otherwise). A post qualifies at `
    + `${b(o.dir === 'above' ? `≥×${o.thr}` : `≤×1/${o.thr}`)} of its account median. Accounts `
    + 'are never compared to each other.';
  return shell('outliers', ev, facts, calc, exclusions, ctx);
}));

// ── crossplat ───────────────────────────────────────────────────────────────

registerEvidenceBody('crossplat', (vm, ctx) => railFor('crossplat', vm, ctx, (raw, params, ev) => {
  const c = crossplatVM(raw, params);
  const total = c.groups.length + (c.thin || 0);
  const facts = c.unread
    ? noData('The cross-platform grouping could not be read.',
      'No counts are stated for a grouping that did not answer.')
    : fact('Groups', `${formatFullNumber(c.groups.length)} of ${formatFullNumber(total)} matches`)
      + fact('Matching', 'same post across accounts, as the store grouped it')
      + fact('Metric', c.metric === 'engagement' ? 'engagement rate = (likes + comments) ÷ views' : c.metric)
      + fact('Values', 'latest capture');
  const exclusions = [];
  if (!c.unread && c.thin > 0) {
    exclusions.push(excl(`${formatFullNumber(c.thin)} matchup`
      + `${c.thin === 1 ? '' : 's'} dropped — fewer than two platforms report this metric, so `
      + 'there is nothing to compare'));
  }
  exclusions.push(excl(`Platforms count ${c.metric} differently — compare shape, not absolutes`));
  const st = staleExclusion('crossplat', ev);
  if (st) exclusions.push(st);
  const calc = `Within a group, platforms are ranked by ${b(c.metric)} at the latest capture; `
    + 'the top bar is the winner. A platform that reported nothing for this metric is listed '
    + 'as missing rather than drawn at zero.';
  return shell('crossplat', ev, facts, calc, exclusions, ctx);
}));

// ── timing ──────────────────────────────────────────────────────────────────
//
// REBUILT with the family (2026-08-27). The rail's job is unchanged: state what
// this reading actually rested on, and what it excluded. What changed is that
// there is no longer a listener LINE and a fixed lag window to describe — there
// are capture INTERVALS, a sensitivity setting, and an enumerated candidate pool.

registerEvidenceBody('timing', (vm, ctx) => railFor('timing', vm, ctx, (raw, params, ev) => {
  const t = timingVM(raw, params);
  const rise = t.topRise;
  const facts = t.unread
    ? noData('Potential drivers could not be read.',
      'No scope is stated for a read that did not answer.')
    : fact('Metric', t.metricNoun)
      + fact('Sensitivity', t.sensLabel)
      + fact('Capture intervals examined', t.intervalsExamined
        ? `${formatFullNumber(t.intervalsExamined)} intervals`
        : 'none')
      + fact('Rises found', t.unavailable ? t.unavailable : `${formatFullNumber(t.risesTotal)}`)
      + fact('Top rise window', rise
        ? `${fullSpanDate(rise.windowStart) || rise.windowStart} – ${fullSpanDate(rise.windowEnd) || rise.windowEnd}`
        : 'none')
      + fact('Events enumerated', rise
        ? `${formatFullNumber(rise.candidatesConsidered)} in the ${rise.lookbackDays} days before it`
        : 'none');
  const exclusions = [];
  if (!t.unread && rise) {
    if (rise.baseline && rise.baseline.unavailable) {
      exclusions.push(excl('This rise could not be scored against its own gap group — '
        + `${rise.baseline.unavailable.replace(/-/g, ' ')}`));
    }
    if ((rise.measurementContext || []).length) {
      exclusions.push(excl(`${formatFullNumber(rise.measurementContext.length)} import`
        + `${rise.measurementContext.length === 1 ? '' : 's'} listed as measurement context and `
        + 'never ranked — an import is when data arrived, not when something happened'));
    }
    if ((rise.borderline || []).length) {
      // COPY (live-qa send-back, owner audit 2026-08-27): "1 candidate fell
      // under this sensitivity's bar and ARE listed" — subject-verb
      // agreement broken on the singular count. Same ternary the count
      // suffix already uses, applied to the verb too.
      exclusions.push(excl(`${formatFullNumber(rise.borderline.length)} candidate`
        + `${rise.borderline.length === 1 ? '' : 's'} fell under this sensitivity's bar and `
        + `${rise.borderline.length === 1 ? 'is' : 'are'} listed separately rather than dropped`));
    }
  }
  exclusions.push(excl('No causal claim — a candidate PRECEDED or CO-OCCURRED with a rise. '
    + 'Listeners and streams also move with playlists, season, and platform behaviour that nothing '
    + 'here can see'));
  exclusions.push(excl('The rise happened somewhere inside its capture window, so every lag is '
    + 'a range and no midpoint is shown'));
  const st = staleExclusion('timing', ev);
  if (st) exclusions.push(st);
  const calc = `${b('Confidence')} = a fixed-weight reading of closeness to the rise window, how `
    + 'unusual the rise was against other capture intervals of similar length, how often events '
    + 'of this kind sit near a rise compared with chance, whether the event names a release, and '
    + 'whether other services moved too. Evidence that could not be computed scores zero and '
    + 'still costs its full share, so a thin candidate can never score like a well-evidenced one.';
  return shell('timing', ev, facts, calc, exclusions, ctx);
}));

// ── geo ─────────────────────────────────────────────────────────────────────

registerEvidenceBody('geo', (vm, ctx) => railFor('geo', vm, ctx, (raw, params, ev) => {
  const g = geoVM(raw, params);
  const facts = g.unread
    ? noData('Per-song geography could not be read.',
      'No window is stated for a read that did not answer.')
    : fact('Song', g.selected ? (g.selected.title || 'Untitled release') : 'none selected')
      + fact('Window', g.period || 'no captured window')
      // 1.6 B6: the label names the platform whose window is shown and the
      // unit it stores (Apple Music: plays; Spotify: streams) — never a fixed
      // "Spotify listeners" claim over an Apple Music capture.
      + fact('Source', g.platformKey ? geoSourceName(g.platformKey) : 'no captured window')
      + fact(`Captured ${g.unitWord || 'listeners'}`, g.total == null ? 'none captured' : formatFullNumber(g.total))
      + fact('Coverage', `${formatFullNumber(g.songs.length)} song`
        + `${g.songs.length === 1 ? '' : 's'} in the catalog`);
  const exclusions = [];
  exclusions.push(excl('Hand-captured — there is no passive collector for per-song location yet'));
  if (g.period && /28/.test(String(g.period))) {
    exclusions.push(excl('28-day windows are rolling and overwritten in place — never '
      + 'difference two captures'));
  }
  exclusions.push(excl('Geography is streaming-only; no social platform exposes it'));
  const st = staleExclusion('geo', ev);
  if (st) exclusions.push(st);
  const calc = `${b('Metro share')} = the captured ${g.unitWord || 'listeners'} of the cities that merge into the `
    + 'top city\'s cluster, ÷ the summed captured country total. Every share on the canvas '
    + 'divides by that same total, and nothing is drawn for a scope that captured no rows.';
  return shell('geo', ev, facts, calc, exclusions, ctx, g.platformKey ? [geoBasePlatform(g.platformKey)] : null);
}));

// ── lift (S9 · U3) ──────────────────────────────────────────────────────────
//
// E-3/E-4: the rail is the DEFENCE of the sentence above it. For an event study
// that means naming the method by its own name ("impact window", pre/post
// spans, the baseline basis) and COUNTING every release the run left out —
// including the ones the read model refused, which is the honest home for the
// thin-pre-window fact the release chip deliberately does not pretend to know.

registerEvidenceBody('lift', (vm, ctx) => railFor('lift', vm, ctx, (raw, params, ev) => {
  const v = liftVM(raw, params);
  const res = v.res;
  const title = v.release ? (v.release.title || 'Untitled release') : null;
  const facts = v.unread
    ? noData('The release catalog could not be read.',
      'No spans are stated for a catalog that did not answer.')
    : fact('Release', title || 'none selected')
      + fact('Release day', (v.release && v.release.date) || 'no date on record')
      + fact('Window', `${v.winLabel} before and after`)
      + fact('Metric', 'daily catalog streams, all platforms combined')
      + fact('Pre / post captured', res && !res.unread && !res.notComputable
        ? `${formatFullNumber(res.pre.length)} day`
          + `${res.pre.length === 1 ? '' : 's'} before \u00b7 ${formatFullNumber(res.post.length)} after`
        : 'not measured')
      + fact('Baseline', res && !res.unread && !res.notComputable
        ? (res.baselineMethod === 'carry-forward'
          ? 'the last captured value before release, held flat'
          : 'the mean of the captured days before release, held flat')
        : 'no baseline — see the answer above')
      + fact('Catalog', `${formatFullNumber(v.offered)} release`
        + `${v.offered === 1 ? '' : 's'} with a release date, of `
        + `${formatFullNumber(v.catalogSize)} read`);

  const exclusions = [];
  if (!v.unread && v.thin > 0) {
    exclusions.push(excl(`${formatFullNumber(v.thin)} release`
      + `${v.thin === 1 ? '' : 's'} not measurable across ${v.winLabel} — fewer than three `
      + 'captured days before them, so there is no pace to compare against and nothing is '
      + 'measured against a baseline of zero'));
  }
  if (!v.unread && v.capped > 0) {
    exclusions.push(excl(`${formatFullNumber(v.capped)} older release`
      + `${v.capped === 1 ? '' : 's'} outside the ${LIFT_RELEASE_CAP} most recent this question `
      + 'measures in one pass — a limit of the read, not a fact about those releases'));
  }
  if (!v.unread && v.noDate > 0) {
    exclusions.push(excl(`${formatFullNumber(v.noDate)} release`
      + `${v.noDate === 1 ? ' carries' : 's carry'} no release date, so no window can be `
      + 'anchored to them'));
  }
  if (res && res.notComputable && title) {
    exclusions.push(excl(liftWhy(res.notComputable.reason, title, v.winLabel)));
  }
  // The method's own limit, always stated — this is the sentence V-1 requires
  // to travel with every co-occurrence on this screen.
  exclusions.push(excl('An event study, not a cause — streams also move with playlists, season '
    + 'and catalog age inside the same window'));
  const st = staleExclusion('lift', ev);
  if (st) exclusions.push(st);

  const calc = `${b('Impact window')}: the captured daily ${LIFT_METRIC_KEY === 'streamsTotal' ? 'catalog streams' : LIFT_METRIC_KEY} `
    + `in the ${escapeHtml(v.winLabel)} before the release day set a ${b('baseline')} `
    + '(their daily mean for a flow metric, the last captured value for a level metric), which '
    + `is projected flat across the ${escapeHtml(v.winLabel)} after it. ${b('Lift')} = what was `
    + `captured after \u2212 what that projection predicted. ${b('Verdict')} = |lift| against the `
    + 'robust spread (median absolute deviation) of the pre-window\u2019s own days; at one '
    + 'deviation or more it is outside that spread. A pre-window with fewer than three captured '
    + 'days is refused outright rather than collapsed to a baseline of zero.';
  return shell('lift', ev, facts, calc, exclusions, ctx);
}));

// ── surges (S9 · U4) ─────────────────────────────────────────────────────────

registerEvidenceBody('surges', (vm, ctx) => railFor('surges', vm, ctx, (raw, params, ev) => {
  const v = surgesVM(raw, params);
  const facts = v.unread
    ? noData('Surging movers could not be read.', 'No counts are stated for a read that did not answer.')
    : fact('Scope', v.scopeLabel)
      + fact('Items in scope', formatFullNumber(v.items.length))
      + fact('Items overall', formatFullNumber(v.total))
      + fact('Ranked by', 'growth-dominant cross-platform score');
  const exclusions = [];
  exclusions.push(excl('Every item already passed the surge engine’s own honesty gates — a real '
    + 'prior value, meaningful growth, a recent capture, and a metric still moving rather than a '
    + 'stale plateau. This rail does not re-derive a looser list.'));
  const st = staleExclusion('surges', ev);
  if (st) exclusions.push(st);
  const calc = `${b('Score')} = min(growth%, 999) × 0.8 + log10(max(|Δ|, 1)) × 100 × 0.2 — growth `
    + 'is the primary signal, magnitude a tiebreaker among genuine growers.';
  return shell('surges', ev, facts, calc, exclusions, ctx);
}));

// ── trajectories (S9 · U4) ──────────────────────────────────────────────────

registerEvidenceBody('trajectories', (vm, ctx) => railFor('trajectories', vm, ctx, (raw, params, ev) => {
  const v = trajectoriesVM(raw, params);
  const facts = v.unread
    ? noData('Post trajectories could not be read.', 'No counts are stated for a read that did not answer.')
    : fact('Window', v.daysLabel)
      + fact('Eligible posts', formatFullNumber(v.totalEligiblePosts))
      + fact('Drawn', `${formatFullNumber(v.drawable.length)} post${v.drawable.length === 1 ? '' : 's'}`)
      + fact('Captures used', formatFullNumber(v.sampleCount));
  const exclusions = [];
  if (!v.unread && v.thin > 0) {
    exclusions.push(excl(`${formatFullNumber(v.thin)} post${v.thin === 1 ? '' : 's'} `
      + 'excluded — fewer than 2 captures inside this window, so no line is drawn'));
  }
  if (!v.unread && v.suppressedCohortCount > 0) {
    exclusions.push(excl(`${formatFullNumber(v.suppressedCohortCount)} publish-window cohort`
      + `${v.suppressedCohortCount === 1 ? '' : 's'} held back — fewer than 3 member posts`));
  }
  exclusions.push(excl('No averaged curve is drawn — posts are captured on independent schedules, '
    + 'and smoothing them onto one shared day-by-day line would invent values no capture shows'));
  const st = staleExclusion('trajectories', ev);
  if (st) exclusions.push(st);
  const calc = `${b('Engagement rate')} = (likes + comments) ÷ views × 100, the same formula `
    + `Content uses. Each post’s day offset is its own captured_at minus its own published_at. `
    + `${b('Median')} is taken over every in-window capture across every drawn post.`;
  return shell('trajectories', ev, facts, calc, exclusions, ctx);
}));

// 2026-09-24 optimize-16 (U17): the milestones rail is gone with the family
// (cut — see families.js RETIRED_FAMILY_REDIRECTS).

// ── pitching (S9 · U4) ──────────────────────────────────────────────────────

registerEvidenceBody('pitching', (vm, ctx) => railFor('pitching', vm, ctx, (raw, params, ev) => {
  const v = pitchingVM(raw, params);
  const facts = v.unread
    ? noData('Pitching results could not be read.', 'No counts are stated for a read that did not answer.')
    : fact('View', v.viewLabel)
      + fact('Submitted', formatFullNumber(v.submitted))
      + fact('Resolved', formatFullNumber(v.resolved))
      + fact('Accept rate', v.acceptRatePct == null ? 'no resolved pitches yet' : v.acceptRatePct + '%');
  const exclusions = [];
  exclusions.push(excl('A platform that never charges credits (a free service) reports no credits '
    + 'at all — recorded as absent, never coerced to a spend of 0.'));
  const st = staleExclusion('pitching', ev);
  if (st) exclusions.push(st);
  const calc = `${b('Accept rate')} = accepted ÷ (accepted + rejected); pending pitches are `
    + `excluded from the denominator since they have not resolved. ${b('Concentration')} ranks `
    + 'curators by accepted-pitch count and states the top few as a share of the total.';
  return shell('pitching', ev, facts, calc, exclusions, ctx);
}));

// ── DEVIATIONS (L1) ─────────────────────────────────────────────────────────
//
// D-U53-1 — the artifact's baked capture dates and its baked amber flags
//   (`P('amazon','Jun 1',1)` :1336) are replaced by this workspace's own
//   last-capture day from `v2.coverage.load`, with amber derived at the same
//   14-day boundary U-52's geo family already uses. A baked date is a claim
//   about which captures exist (L2).
// D-U53-2 — `'weekly manual snapshots'` (:1338) and `'caption + 3-day window'`
//   (:1350) are assertions about the collection regime and the grouping rule
//   that this build's read models do not expose. Replaced by facts the payload
//   actually carries (catalog size read; "as the store grouped it").
// D-U53-3 — the three `.savedrow` entries (:1370-1372) are demo rows and the
//   `.savebtn` is dead in the artifact too. The rows are NOT ported (a baked row
//   is a claim about which questions this workspace saved, L2); the button is
//   live against migration 047's store. Each rendered row is a real record and
//   carries the SCOPE it was saved under, which the artifact has no concept of.
// D-U53-4 — the artifact's `facts` use `fmt()` on demo constants; the port
//   states a typed absence wherever the corresponding derivation is unread,
//   rather than printing 0.
