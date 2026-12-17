// screens/explore/pop-keys.js — U-50: Explore's ⓘ content-key registry.
//
// U-10's contract (manifest §5, `registerPopKeys`): "a screen's
// `screens/<screen>/pop-keys.js` calls it once at import time". Duplicate
// registration THROWS, so every key here is claimed exactly once and no other
// screen can silently take one over.
//
// THE `xp:` ⓘ IDIOM (S9 U7, fossil sweep, docs/v5-redesign/
// S9-EXPLORE-REDESIGN.md §3 item 6 / §5 U12). Before this pass the screen
// carried FOUR unrelated ⓘ-key naming schemes across its files: this module's
// bare `explore:*` exact keys, and five ad hoc per-file PREFIX registrations
// (`xev:` in evidence.js, `xaud:` in audience.js, `xfam-a:`/`xfam-b:`/
// `xfam-g:`/`xfam-lift:`/`xfam-mile:`/`xfam-pitch:`/`xfam-surges:`/
// `xfam-traj:` split across the family files). Every one is now `xp:<owner>:`
// — this file's own four keys are `xp:chassis:*`, and each sibling file's
// header names its own `xp:` member. The registry still requires each family
// to own a DISTINCT prefix string (registerPopKeys throws on a collision), so
// this is a shared NAMING SCHEME, not a single literal string — the closest
// "one idiom" the registry's collision rule allows. (Deliberately NOT done in
// this pass: the separate five-namespace CSS CLASS rename — xe-/xa-/xf-/xt-/
// xg- -> xp- — which §3 item 6 also names; see U7's own report.)
//
// COPY DISCIPLINE. The awaiting-collector sentence is the artifact's own
// (§4 D-07) and is quoted verbatim; the other three bodies are port-authored
// to the B-8 voice (condition → consequence → at most one next action), the
// same honest accounting U-09's SD-U09-2 records for the fourteen typed
// states. Nothing here states a measured value — a ⓘ carrying a number would
// be a second, undated register for the same datum.
import { registerPopKeys, popKicker, popBody, popMeta } from '../../components/popover-content.js';
import { INV, variantCount, askableQuestions } from './families.js';

// 1.6 B6: names no platform it cannot vouch for — every per-song geography
// window in the store so far was written from Apple Music for Artists, and each
// answer names its own window's source (families/geo.js geoSourceName).
const AWAITING_COLLECTOR =
  'Per-song geography is hand-captured from the artist dashboards; each answer names the platform its window came from. '
  + 'A rolling 28-day window is overwritten in place, so two captures of it are never differenced.';

registerPopKeys({
  'xp:chassis:variants': () => (
    popKicker('askable questions')
    + popBody('Every family multiplies its selectable options together, and the five totals are added. '
      + 'The number is computed from the live registry on each render.')
    + popMeta('It is not a target and not a roadmap: an option no collector feeds is excluded, '
      + 'so the count falls when a dimension goes dark and rises when one ships. '
      + 'Right now it reads ' + askableQuestions() + '.')
  ),

  'xp:chassis:grammar': () => (
    popKicker('the question bar')
    + popBody('The sentence is the query. Each blue word is a dimension you can change, '
      + 'and every combination runs the same deterministic analysis.')
    + popMeta('Changing a word never changes which captures are read — only how they are ranked or windowed.')
  ),

  'xp:chassis:scope': () => (
    popKicker('scope')
    + popBody('The row states what this analysis covers: the workspace, the window, and the platforms it reads.')
    + popMeta('A platform mark appears only when that platform is connected in this workspace AND this family '
      + 'reads it. A window with nothing captured is stated as absent rather than printed as a range.')
  ),

  'xp:chassis:awaiting-collector': () => {
    const pending = INV.filter((i) => i.pending);
    const names = pending.map((i) => i.k);
    return (
      popKicker('awaiting collector')
      + popBody(AWAITING_COLLECTOR)
      + popMeta('Pending in this build: ' + (names.length ? names.join(' · ') : 'none') + '. '
        + 'The family is listed rather than hidden so the gap is visible; it can ask '
        + variantCount(pending[0] || null) + ' questions until a collector ships.')
    );
  },
});
