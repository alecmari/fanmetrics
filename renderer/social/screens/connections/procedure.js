// screens/connections/procedure.js — U-63 · THE CAPTURE-PROCEDURE STEPPER.
//
// CONTRACT: CONNECTIONS-REFINED.html (run-start SHA, read-only in the owner's
// checkout). Anchors ported here: `SPOTIFY_STEPS` :707 · `HOWTO` :728 · the
// stepper half of `actions()` :1124-1163 (`.steps` / `.shead` / `.step` /
// `.snav` / `.prog`).
//
// ── A24 · DO NOT INVENT A RUNBOOK ───────────────────────────────────────────
// ONLY Spotify has a written procedure. Seven real steps, each with the "why"
// detail that makes it a procedure rather than a list — the 28-day rolling
// window, the panel that captures as ABSENT while it is still spinning, the
// per-song Location tab that has no bulk export. Every other surface renders
// `procedure pending` (U-60's chassis draws that state; this module simply
// publishes no guide for it), because a plausible-sounding invented procedure
// produces a confident, WRONG capture. The elevated sketch's flat five-item
// `<ol>` with no step state is not the contract.
//
// ── THE ONE PLACE A HARDCODED STRING IS CORRECT ─────────────────────────────
// The procedure text is AUTHORED CONTENT, not data (map §1 U-63, "Data source"
// — "Procedure text is a static, authored constant for Spotify only"). It is
// therefore not a violation of L2: nothing below is a measurement, a count, a
// date or a state. The only value interpolated into it is the artist name the
// register was built with, and that comes from the board's own connection row.
//
// PURE STRING RENDERING. No DOM, no await, no window.api, no wall clock, no
// inline on* handler. The two controls this module emits carry the delegated
// `step` / `stepnav` actions U-60's `boardActions` already clamp and dispatch.

import { escapeHtml } from '../../lib.js';
import { finiteNum } from '../../lib/typed-null.js';
import { setConnectionCardSlots } from './card.js';

/** The base platform the one written procedure belongs to. */
export const PROCEDURE_PLATFORM = 'spotify';

/**
 * The named-artist clause of step 2, and what stands in its place when the
 * connection is not attributed to a named account.
 *
 * A30/B3 — a raw platform key never reaches the UI as a label, so the fallback
 * is a SENTENCE about the absence, never the key.
 */
const UNNAMED_PROFILE =
  'This connection is not attributed to a named account in the data this board read, so the profile to select '
  + 'is not named here. Several profiles share similar names; the wrong profile produces a clean-looking capture '
  + 'of the wrong artist, which is worse than no capture.';

/**
 * SPOTIFY_STEPS(artistName) :707 — the seven steps, verbatim.
 *
 * `artistName` may be `null`: the title then carries no name and step 2 states
 * the absence rather than printing an empty `<b></b>` or a platform key.
 */
export function SPOTIFY_STEPS(artistName) {
  const name = (typeof artistName === 'string' && artistName.trim() !== '') ? artistName.trim() : null;
  return {
    platform: PROCEDURE_PLATFORM,
    artistName: name,
    title: 'Capture Spotify for Artists' + (name ? ' — ' + name : ''),
    src: 'human-driven capture · read-only · nothing is submitted or changed',
    steps: [
      {
        l: 'Open artists.spotify.com in the capture window and sign in',
        d: 'Use the app’s own capture window, not your normal browser — the session it holds is the one the app '
          + 'can read. Sign in with the team account that has access to this artist profile.',
      },
      {
        l: 'Switch to the right artist profile',
        d: name
          ? 'Use the profile switcher at the top-left and select <b>' + escapeHtml(name) + '</b>. Several profiles '
            + 'share similar names; the wrong profile produces a clean-looking capture of the wrong artist, which '
            + 'is worse than no capture.'
          : 'Use the profile switcher at the top-left. ' + escapeHtml(UNNAMED_PROFILE),
      },
      // 2026-09-24 optimize-16 U13b — steps 3-7 rewritten to match the capture
      // panel's walkthrough (capture-panel/walkthrough.js) and the U13a
      // coverage matrix. The old text named "Source of streams" (no page serves
      // it — the checklist marks it not capturable), put Age/Gender on the
      // Audience overview (they load on Audience › Demographics), never sent
      // the owner to Audience › Location or Music › Songs (both REQUIRED), and
      // spent two steps on per-song Location tabs whose data the app does not
      // store. Still seven steps; still authored copy, not data.
      {
        l: 'Audience → Overview; the 28-day view loads by itself',
        d: 'Spotify only exposes a rolling 28-day window on the audience panels. Anything older than 28 days is '
          + 'not offered anywhere in the artist UI, so it cannot be captured later — it is gone, permanently.',
      },
      {
        l: 'Audience → Demographics, then Audience → Location',
        d: 'Age and gender load together on Demographics. Countries and cities load together on Location — switch '
          + 'on “Show countries with less than 1%” and scroll the Top cities list. A panel that is still spinning '
          + 'captures as absent, and absent is recorded as <b>not captured</b> — not as zero.',
      },
      {
        l: 'Music → Songs; scroll to the bottom, then switch to All time',
        d: 'Let the whole catalog load so every song’s streams are read, then switch the time filter to “All time” '
          + 'and let it reload. Both views are kept; neither overwrites the other.',
      },
      {
        l: 'Optional extras: 7-day and 12-month ranges, Segments, a song’s Playlists tab',
        d: 'On Audience → Overview, switch the range to Last 7 days, then Last 12 months. Audience → Segments '
          + 'holds the listener mix. <span class="warnline">There is no bulk export in the artist UI</span> — '
          + 'per-song playlists are per-song work; songs you skip are recorded as not captured for that date.',
      },
      {
        l: 'Press Finish & import in the capture panel',
        d: 'The panel ticks each step as its data arrives and says what is still missing. Closing the window '
          + 'without Finish & import saves nothing. The capture records only what was rendered on screen — nothing '
          + 'is fetched in the background and no additional pages are visited on your behalf.',
      },
    ],
  };
}

/** The one written procedure's own step count, named once. */
export const SPOTIFY_STEP_COUNT = SPOTIFY_STEPS(null).steps.length;

/**
 * buildProcedureRegister(connections) → `{ [uid]: guide }` — the port of
 * `HOWTO` :728.
 *
 * The artifact hand-keys two uids. The port DERIVES the register from the
 * board's own rows, so a third Spotify connection gets the procedure without an
 * edit here and a Spotify connection that disappears from the ledger stops
 * carrying one. Exactly one platform is registered — grep this file for a
 * second step array and there is none (acceptance (e)).
 *
 * The name the guide is titled with is the connection's PERSONA name where the
 * ledger carries one, else its account name, else `null` — never the platform
 * key (A30/B3).
 */
export function buildProcedureRegister(connections) {
  const out = {};
  const list = Array.isArray(connections) ? connections : [];
  for (const c of list) {
    if (!c || !c.uid) continue;
    if (String(c.basePlatform || '') !== PROCEDURE_PLATFORM) continue;
    const name = (typeof c.personaName === 'string' && c.personaName.trim() !== '')
      ? c.personaName
      : ((typeof c.accountName === 'string' && c.accountName.trim() !== '') ? c.accountName : null);
    out[String(c.uid)] = SPOTIFY_STEPS(name);
  }
  return out;
}

/**
 * procedureFor(register, uid) — the guide for a uid, or `null`.
 *
 * `null` is the honest reading for every surface but Spotify, and U-60's card
 * chassis renders `procedure pending` from it. This helper exists so the shape
 * test (`Array.isArray(steps) && steps.length`) is written once.
 */
export function procedureFor(register, uid) {
  if (!register || !uid) return null;
  const g = register[String(uid)];
  return (g && Array.isArray(g.steps) && g.steps.length) ? g : null;
}

/** The step index, clamped into the guide that exists. */
export function clampStep(guide, i) {
  const n = (guide && Array.isArray(guide.steps)) ? guide.steps.length : 0;
  if (n === 0) return 0;
  const v = finiteNum(i);
  return Math.max(0, Math.min(n - 1, v === null ? 0 : Math.trunc(v)));
}

/**
 * renderProcedureSteps(guide, step, uid) → the INNER html of U-60's `.steps`
 * container (`card.js` :404 emits `<div class="steps" data-conn-steps=…>`).
 *
 * Ported one-for-one from `actions()` :1147-1161: the head (title + source),
 * one button per step carrying `done` / `on` state and a `✓` for the steps
 * behind the cursor, then back / next / "step N of M".
 *
 * Both nav buttons are `disabled` at their end of the run, which is what the
 * artifact does and what U-60's `refocus()` equivalent expects.
 */
export function renderProcedureSteps(guide, step, uid) {
  if (!guide || !Array.isArray(guide.steps) || !guide.steps.length) return '';
  const id = escapeHtml(String(uid || ''));
  const n = guide.steps.length;
  const i = clampStep(guide, step);

  const items = guide.steps.map((s, k) => {
    const cls = k === i ? 'on' : (k < i ? 'done' : '');
    return (
      '<button type="button" class="step ' + cls + '"'
      + ' data-action="step" data-uid="' + id + '" data-i="' + k + '"'
      + (k === i ? ' aria-current="step"' : '') + '>'
      + '<span class="sn" aria-hidden="true">' + (k < i ? '✓' : (k + 1)) + '</span>'
      + '<span class="sl">' + escapeHtml(String(s.l || '')) + '</span>'
      // `d` is AUTHORED content with its own emphasis markup (see the header
      // note). It is not user data and not read-model data; the one external
      // value inside it — the artist name — was escaped when the guide was
      // built.
      + '<span class="sd">' + String(s.d || '') + '</span>'
      + '</button>'
    );
  }).join('');

  return (
    '<div class="shead">'
    + '<span class="stitle">' + escapeHtml(String(guide.title || '')) + '</span>'
    + '<span class="ssrc">' + escapeHtml(String(guide.src || '')) + '</span>'
    + '</div>'
    + items
    + '<div class="snav">'
    + '<button type="button" class="nb' + (i === 0 ? ' off' : '') + '"'
    + ' data-action="stepnav" data-uid="' + id + '" data-d="-1"'
    + (i === 0 ? ' disabled' : '') + '>← back</button>'
    + '<button type="button" class="nb' + (i === n - 1 ? ' off' : '') + '"'
    + ' data-action="stepnav" data-uid="' + id + '" data-d="1"'
    + (i === n - 1 ? ' disabled' : '') + '>next →</button>'
    + '<span class="prog">step ' + (i + 1) + ' of ' + n + '</span>'
    + '</div>'
  );
}

/**
 * renderProcedureStepsFor(conn, ctx) — the card-slot form.
 *
 * Reads the register the screen published on ctx (`ctx.connProcedures`, the
 * seam `handlers.js` :564 and `dispositions.js` :335 already read) and the open
 * card's step. An absent guide renders NOTHING — the chassis has already drawn
 * `procedure pending`, and a second voice saying it again is noise.
 */
export function renderProcedureStepsFor(conn, ctx) {
  if (!conn || !conn.uid) return '';
  const uid = String(conn.uid);
  const open = !!(ctx && ctx.connHow && String(ctx.connHow) === uid);
  if (!open) return '';
  const guide = procedureFor((ctx && ctx.connProcedures) || null, uid);
  if (!guide) return '';
  return renderProcedureSteps(guide, ctx && ctx.connStep, uid);
}

// ── the hookup (W1c stack FIX · finding 2) ──────────────────────────────────
// U-63 built `renderProcedureStepsFor` and handed the call site over as TEXT;
// nobody picked it up, so `card.js`'s `.steps` container rendered EMPTY and the
// two stepper actions (`step` / `stepnav`) reached no DOM node — the whole of
// the parked density shortfall `SD-U60-3` logged. This is the same import-time
// registration `rail.js` and `dispositions.js` already use: one call, filling
// exactly the one slot this unit owns, leaving the other three untouched
// (`setConnectionCardSlots` only writes keys the caller actually supplies).
//
// The slot signature is `(conn, i, ctx)`; the index is not part of a procedure,
// so it is dropped here rather than threaded into a renderer that has no use
// for it.
setConnectionCardSlots({
  steps: (conn, _i, ctx) => renderProcedureStepsFor(conn, ctx),
});

/** Re-registration door, for a test that swapped the slot table out. */
export function installProcedureStepsSlot() {
  return setConnectionCardSlots({
    steps: (conn, _i, ctx) => renderProcedureStepsFor(conn, ctx),
  });
}
