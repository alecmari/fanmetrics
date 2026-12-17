// screens/explore/families/surges.js — S9 · U4, family: SURGES.
//
// THE QUESTION (S9-EXPLORE-REDESIGN.md §2.7): "What surged {scope}?" — the
// registry's `win` slot from the design doc's own shorthand is spelled `scope`
// here (see the header note below the loader): the live `v2:surge:load` read
// has NO window parameter, so a `win` chip would be a control that changes
// nothing — a dead affordance §4 D-07 forbids as sharply as a fabricated one.
//
// THE READ: `window.api.v2.surge.load` — the SAME deterministic, no-LLM,
// SQL-first anomaly engine Today's "Surging Now" door reads
// (electron/v2/read-models/surge-read-model.js). This family does not
// duplicate that engine's honesty gates (baseline-cliff floor, growth floor,
// staleness gate, spike-plateau gate) — it reads the SAME already-gated item
// list, so a mover that surfaces here is the identical mover Today would show,
// never a second, looser derivation of "surging".
//
// TWO KINDS, ONE LIST: `kind: 'post'` items are PERSONA-SCOPED (social);
// `kind: 'release'` items are ARTIST-LEVEL and never persona-scoped, matching
// the rest of the codebase's streaming/discography posture (the read model's
// own header states this explicitly). The `personaId` this family's loader
// forwards therefore only ever narrows the posts half — CLAUDE.md's rule holds
// because the read, not this file, does the actual scoping.
//
// THE `scope` CHIP is a PURE, client-side filter over the one fetched item
// list (`all` / `posts` / `releases`) — the same "loader fetches the whole
// space, the chip re-derives" contract every family in this roster uses, so a
// chip change never re-reads and never goes stale.

import { escapeHtml, formatFullNumber, formatCompactNumber, platformGlyph } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams } from '../families.js';
import { unanswerable, value, plural } from '../answer-shape.js';
import { renderAnswerRegister } from '../answer-register.js';
import { famWhy } from './growth.js';

// ── 0 · CONSTANTS ───────────────────────────────────────────────────────────

export const SURGE_SCOPES = Object.freeze(['all', 'posts', 'releases']);

// ── 1 · THE ⓘ BODIES ────────────────────────────────────────────────────────

const POP_PREFIX = 'xp:surges:'; // S9 U7 consolidated `xp:` ⓘ idiom
function popArg(v) { return encodeURIComponent(v == null ? '' : String(v)); }
export function surgesPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
}
function decodeKey(rest) {
  return String(rest || '').split(':').map((s) => { try { return decodeURIComponent(s); } catch (_) { return s; } });
}
registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const parts = decodeKey(rest);
    if (parts[0] === 'gates') {
      return popKicker('what "surging" already means before this screen sees it')
        + popBody('Every item here already passed the surge engine’s own honesty gates: at '
          + 'least two capture points, a real prior value above its floor, meaningful growth '
          + '(not size alone), a recent enough capture, and a metric that is still moving rather '
          + 'than a stale plateau.')
        + popMeta('This family reads that same gated list — it does not run a second, looser '
          + 'definition of "surging".');
    }
    if (parts[0] === 'scope') {
      return popKicker('what this filters')
        + popBody('This narrows the same read to posts only, releases only, or both — nothing '
          + 'is re-fetched, so switching it never changes which items exist, only which are shown.')
        + popMeta('Post items are scoped to the persona in view; release items are artist-level and '
          + 'never persona-scoped, matching the rest of this app’s streaming posture.');
    }
    return '';
  },
});

// ── 2 · THE LOADER ───────────────────────────────────────────────────────────

/**
 * loadSurgesFamilyVM(accountId, { personaId }) →
 *   { unread: boolean, items: SurgeItem[] } | null
 *
 * `null` = no artist selected. `items` is the read model's own already-gated
 * list (electron/v2/read-models/surge-read-model.js's `loadSurge`), unaltered
 * — this loader adds no filtering and no re-ranking of its own.
 */
export async function loadSurgesFamilyVM(accountId, { personaId } = {}) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const load = api && api.v2 && api.v2.surge && api.v2.surge.load;
  if (typeof load !== 'function') return { unread: true, items: [] };
  try {
    const raw = await load(accountId, { personaId: personaId || null });
    const items = raw && Array.isArray(raw.items) ? raw.items : null;
    if (!items) return { unread: true, items: [] };
    return { unread: false, items };
  } catch (_) {
    return { unread: true, items: [] };
  }
}

// ── 3 · THE DERIVATION (pure) ───────────────────────────────────────────────

/**
 * surgesVM(raw, params) →
 * ```
 * {
 *   unread, scope, scopeLabel,
 *   total: number,       // items in the read, before the scope filter
 *   items: SurgeItem[],  // scope-filtered, in the read's own rank order
 * }
 * ```
 */
export function surgesVM(raw, params) {
  const p = (params && params.surges) || defaultParams().surges;
  const scope = SURGE_SCOPES.indexOf(String(p.scope)) >= 0 ? String(p.scope) : SURGE_SCOPES[0];
  const scopeLabel = scope === 'posts' ? 'social posts' : scope === 'releases' ? 'releases' : 'anything';
  const base = { unread: !!(raw && raw.unread), scope, scopeLabel, total: 0, items: [] };
  if (!raw || raw.unread) return base;
  const items = Array.isArray(raw.items) ? raw.items : [];
  base.total = items.length;
  base.items = scope === 'all' ? items : items.filter((it) => (scope === 'posts' ? it.kind === 'post' : it.kind === 'release'));
  return base;
}

// ── 4 · THE ANSWER (pure) ───────────────────────────────────────────────────

/**
 * surgesAnswer(raw, params) → the answer shape.
 *
 * A genuinely empty result ("nothing is surging in this scope right now") is
 * answered as an UNANSWERABLE with a stated reason rather than a fabricated
 * "all clear" value — there is no honest number to headline when the honesty
 * gates left nothing standing, and the reason names the gates rather than
 * shrugging.
 */
export function surgesAnswer(raw, params) {
  const v = surgesVM(raw, params);
  if (v.unread) {
    return unanswerable('Surging movers could not be read.',
      'This is an unreadable read, not an empty one — nothing is named as surging rather than '
      + 'a list that might be missing movers in a way this screen cannot see.');
  }
  if (!v.items.length) {
    return unanswerable(`Nothing surged in ${v.scopeLabel === 'anything' ? 'this workspace' : v.scopeLabel} right now.`,
      v.total
        ? `${formatFullNumber(v.total)} ${plural(v.total, 'mover passed', 'movers passed')} the surge `
          + `engine’s honesty gates overall, but none of ${v.scope === 'all' ? 'them' : 'them are ' + v.scopeLabel}. `
          + 'Nothing below is drawn to imply a mover that is not there.'
        : 'No item cleared the surge engine’s own gates — a real prior value, meaningful '
          + 'growth, a recent capture, and a metric still moving rather than plateaued. A clean read '
          + 'is stated as a fact, never left blank.');
  }
  const top = v.items[0];
  const kindWord = top.kind === 'release' ? 'release' : 'post';
  // AB2-11: same guard `itemRow` already applies below — a non-finite
  // growthPct is not printed as `NaN%` or `up 0%`. The headline drops the
  // magnitude clause entirely rather than fabricating one; `val` is null-shaped
  // the same way so the register drops the figure line instead of formatting a
  // number that does not exist.
  const pctFinite = Number.isFinite(top.growthPct);
  const sentence = `“${top.title}” ${kindWord === 'release' ? '(a release)' : ''} surged the most`.replace(/\s+/g, ' ').trim()
    + (pctFinite ? `, up ${fmtPct(top.growthPct)}` : '');
  return value({
    sentence,
    val: pctFinite ? top.growthPct : null,
    signed: false,
    unit: `${top.metric} · ${formatFullNumber(top.prev)} → ${formatFullNumber(top.curr)}`,
    asOf: top.capturedAt || null,
    series: [],
    prov: `Ranked by the surge engine’s own cross-platform score (growth-dominant, magnitude a `
      + `tiebreaker) among ${formatFullNumber(v.items.length)} item${v.items.length === 1 ? '' : 's'} `
      + `that passed every honesty gate. ${kindWord === 'release'
        ? 'Releases are artist-level and never persona-scoped.'
        : 'Posts are scoped to the persona in view.'}`,
  });
}

// ── 5 · THE RENDER ──────────────────────────────────────────────────────────

function itemRow(it) {
  const glyph = platformGlyph(it.basePlatform || it.platform, 15);
  const pct = Number.isFinite(it.growthPct) ? fmtPct(it.growthPct, { signed: true }) : '—';
  const mult = it.vsMedianMultiple != null && Number.isFinite(it.vsMedianMultiple)
    ? `<span class="xf-surge-mult">×${it.vsMedianMultiple.toFixed(1)} vs typical</span>`
    : '';
  return '<div class="xf-surge-row">'
    + '<span class="xf-surge-glyph">' + glyph + '</span>'
    + '<span class="xf-surge-title">' + escapeHtml(it.title || 'Untitled') + '</span>'
    + '<span class="xf-surge-kind">' + escapeHtml(it.kind === 'release' ? 'release' : 'post') + '</span>'
    + '<span class="xf-surge-delta">' + escapeHtml(pct) + '</span>'
    + '<span class="xf-surge-vals">' + escapeHtml(formatCompactNumber(it.prev) ?? '—') + ' → '
    + escapeHtml(formatCompactNumber(it.curr) ?? '—') + ' ' + escapeHtml(it.metric || '') + '</span>'
    + mult
    + '</div>';
}

function listPanel(v) {
  if (!v.items.length) return '';
  return '<section class="xf-panel" aria-label="Surging items">'
    + '<header class="xf-phead"><span class="xf-kicker">ranked by the surge engine’s score'
    + famWhy(surgesPopKey('gates'), 'What "surging" already means here') + '</span></header>'
    + '<div class="xf-surge-list">' + v.items.map(itemRow).join('') + '</div>'
    + '</section>';
}

export function renderSurgesBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.surges : undefined;
  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'Surging movers have not been read for this screen yet.',
      'Nothing is drawn until the surge read lands.',
    ));
  }
  const v = surgesVM(raw, params);
  const ans = surgesAnswer(raw, params);
  if (ans.kind === 'unanswerable') return renderAnswerRegister(ans);
  return renderAnswerRegister(ans) + listPanel(v);
}

registerFamilyBody('surges', renderSurgesBody);
