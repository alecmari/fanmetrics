// components/popover-content.js — THE ⓘ POPOVER'S KEYED CONTENT REGISTRY.
//
// Unit U-10 (overnight renderer port, W0-B). Contract: TODAY-REFINED.html:7014-7391
// (`popContent(key)` at :7025, with its three body builders `P()` / `M()` / `K()`),
// converged with CONTENT-CALENDAR.html:2258 (`POPS`, 13 keys), CONNECTIONS'
// `.hz`+`title=` idiom, SETTINGS' `row({helpTip})` / `panel({footTip})` / `GLYPH`
// titles, and EXPLORE's `.tip[data-tip]` + `.ihint`.
//
// WHY THIS FILE IS A REGISTRY AND NOT A SWITCH STATEMENT.
// The artifact's `popContent` is one ~285-line function because a mockup is one
// page. In the port, six screens contribute keys. If each screen kept its own
// popover the absence vocabulary would fork six ways (register A6, the same
// argument that produced the shared typed-absence engine). So:
//
//   · THIS FILE holds the registry mechanics and the three body builders, and is
//     written ONCE, here (02-PORT-MAP.md §1, U-10).
//   · EACH SCREEN UNIT owns `renderer/social/screens/<screen>/pop-keys.js` and
//     calls `registerPopKeys()` at import time — the house `registerScreen()`
//     side-effect pattern. No screen unit edits this file.
//
// L2 — NO SYNTHESIS. This module invents no copy and holds no default body. A key
// that is not registered resolves to `''`, and `''` means the popover does not
// open at all. It never opens onto an apology, a placeholder or a guess.
//
// Renderer law: vanilla ESM, pure string rendering, no DOM, no `await`, no
// `window.api`, no inline `on*`. The action slot emits `data-action` for the
// delegated dispatcher, exactly like `components/absence.js`.
import { escapeHtml } from '../lib.js';

// ── 1 · THE THREE BODY BUILDERS, PORTED VERBATIM ─────────────────────────────
//
// TODAY-REFINED.html:7026-7028:
//
//   const P = (s) => '<div class="pb">' + esc(s) + '</div>';
//   const M = (s) => '<div class="pm">' + esc(s) + '</div>';
//   const K = (s) => '<div class="pk">' + esc(s) + '</div>';
//
// Three registers, and the split is the point: K is the kicker (what kind of
// thing this is), P is the statement (what is true), M is the method (how it was
// measured, and what it is NOT). Every one of them escapes — a popover body is
// where captions, handles, release titles and error strings end up, so escaping
// is not optional here and is not the caller's job.

/** K — the kicker. Mono, uppercase, tracked. One per popover, first. */
export function popKicker(s) {
  return `<div class="pk">${escapeHtml(s == null ? '' : String(s))}</div>`;
}

/** P — the statement. Body register. The sentence the number is about. */
export function popBody(s) {
  return `<div class="pb">${escapeHtml(s == null ? '' : String(s))}</div>`;
}

/** M — the method note. Mono, quiet. How it was measured and what it is not. */
export function popMeta(s) {
  return `<div class="pm">${escapeHtml(s == null ? '' : String(s))}</div>`;
}

// ── 2 · THE TWO CONVERGED BUILDERS ───────────────────────────────────────────
//
// CONTENT-CALENDAR.html:2258-2300 writes its bodies with a `.ph` head and a
// two-column `.pl` glyph list (`#popover .pl{grid-template-columns:22px 1fr}`,
// `#popover .pl .g`). Those are the same object as K and a run of M, drawn with
// a glyph gutter, so they converge here rather than being re-invented in the
// Content unit. Both are scoped under `#pop` in CSS — `.ph`, `.pl` and `.g` all
// already exist in this tree at top level and mean other things.

/** `.ph` — CONTENT-CALENDAR's head. Same register as K, its own class per the artifact. */
export function popHead(s) {
  return `<span class="ph">${escapeHtml(s == null ? '' : String(s))}</span>`;
}

/**
 * `.pl` — the glyph list. Rows are `{ glyph, text }`; `text` may carry `strong`
 * for the leading emphasised clause the artifact bolds ("**True zero.** A plain
 * cell is…"). Nothing else is interpreted — no HTML passes through.
 */
export function popList(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return '';
  const cells = list.map((row) => {
    const r = row || {};
    const glyph = `<span class="g">${escapeHtml(r.glyph == null ? '' : String(r.glyph))}</span>`;
    const strong = r.strong ? `<b>${escapeHtml(String(r.strong))}</b> ` : '';
    const text = escapeHtml(r.text == null ? '' : String(r.text));
    return `${glyph}<span>${strong}${text}</span>`;
  }).join('');
  return `<div class="pl">${cells}</div>`;
}

// ── 3 · THE ACTION SLOT ──────────────────────────────────────────────────────
//
// TODAY-REFINED.html:7050 emits `<a class="pact" href="CAPTURE-REFINED.html">`.
// A mockup navigates by href between static pages; this renderer navigates by
// delegated `data-action` (renderer law, and the reason there is not one inline
// handler in the tree). RECORDED DEVIATION (L1) — the affordance, its copy and
// its position are ported exactly; only the transport is the house one.
//
// At most one action, and it is always last: S-3, "what is missing, why, and THE
// ONE action that fixes it".

/**
 * popAction({ label, action, data }) → the `.pact` pill.
 * `data` keys are emitted as `data-<key>`; keys are restricted to [a-z0-9-] so a
 * caller can never inject an attribute name.
 */
export function popAction({ label, action, data = null } = {}) {
  if (!label || !action) return '';
  let attrs = '';
  if (data && typeof data === 'object') {
    for (const [key, value] of Object.entries(data)) {
      if (!/^[a-z0-9-]+$/.test(key)) continue;
      if (value == null) continue;
      attrs += ` data-${key}="${escapeHtml(String(value))}"`;
    }
  }
  return '<button class="pact" type="button"'
    + ` data-action="${escapeHtml(String(action))}"${attrs}>`
    + `${escapeHtml(String(label))}</button>`;
}

// ── 4 · THE REGISTRY ─────────────────────────────────────────────────────────
//
// Two shapes, because the artifact's keys come in two shapes:
//
//   EXACT   `integrity` · `advisory` · `mvwin` · `why:geo` · `why:milestones` ·
//           `digest:more` · CONTENT-CALENDAR's 13
//   PREFIX  `digest:<i>` · `why:n:<i>` · `why:b:<i>` · `why:g:<i>` · `w:<iid>` ·
//           `post:<i>` · `mover:<scope>:<win>:<id>` · `cweek:<win>:<size>:<id>` ·
//           `mvsum:<kind>` · `fmix:<id>` · `cfgwhy:<iid>:<knob>:<value>`
//
// A prefix key is declared with a trailing ':' and its handler receives the rest
// of the key verbatim — `cfgwhy:` gets `'<iid>:<knob>:<value>'` and splits it
// itself, exactly as the artifact does at :7098. RESOLUTION ORDER IS EXACT FIRST,
// THEN LONGEST PREFIX, which is what makes `digest:more` beat `digest:` without
// either registration knowing about the other — the artifact achieves the same
// thing by ordering its `if`s, which does not survive being split across files.

/** @type {Map<string, Function>} */
const EXACT = new Map();
/** @type {Map<string, Function>} */
const PREFIX = new Map();

/**
 * registerPopKeys(entries) — a screen's pop-keys module calls this once, at
 * import time.
 *
 * Duplicate registration THROWS. It is a name collision in a shared registry —
 * the manifest's rule 2, made mechanical. Last-wins would let one screen silently
 * take over another screen's ⓘ, which is exactly the failure this registry exists
 * to prevent. Pass `{ replace: true }` only from a test teardown.
 *
 * Returns an unregister function, so a test can register without leaking.
 */
export function registerPopKeys(entries, { replace = false } = {}) {
  if (!entries || typeof entries !== 'object') return () => {};
  const taken = [];
  for (const [key, builder] of Object.entries(entries)) {
    if (typeof builder !== 'function') {
      throw new TypeError(`registerPopKeys: "${key}" is not a function`);
    }
    const table = key.endsWith(':') ? PREFIX : EXACT;
    if (!replace && table.has(key)) {
      throw new Error(`registerPopKeys: popover key "${key}" is already registered`);
    }
    table.set(key, builder);
    taken.push(key);
  }
  return () => {
    for (const key of taken) {
      (key.endsWith(':') ? PREFIX : EXACT).delete(key);
    }
  };
}

/** True when this exact key or a prefix that covers it is registered. */
export function hasPopKey(key) {
  return resolveBuilder(key) != null;
}

/** { exact, prefix, total } — for the count gate, never for behaviour. */
export function popKeyCount() {
  return { exact: EXACT.size, prefix: PREFIX.size, total: EXACT.size + PREFIX.size };
}

/** Every registered key, sorted. Test/diagnostic surface. */
export function popKeys() {
  return [...EXACT.keys(), ...PREFIX.keys()].sort();
}

/** Test teardown only. */
export function clearPopKeys() {
  EXACT.clear();
  PREFIX.clear();
}

function resolveBuilder(key) {
  if (typeof key !== 'string' || !key) return null;
  const exact = EXACT.get(key);
  if (exact) return { build: exact, rest: key };
  let best = null;
  for (const [prefix, build] of PREFIX) {
    if (!key.startsWith(prefix)) continue;
    if (best && prefix.length <= best.prefix.length) continue;
    best = { prefix, build };
  }
  return best ? { build: best.build, rest: key.slice(best.prefix.length) } : null;
}

/**
 * popContent(key, ctx) → the popover's inner HTML, or `''`.
 *
 * `''` is a real answer and the caller must honour it: the artifact's `openPop`
 * returns early on an empty body rather than opening an empty box
 * (TODAY-REFINED.html:7323). An unregistered key, a key whose entity has gone,
 * and a key whose note is empty are all the same outcome — NOTHING OPENS. There
 * is no "no detail available" body, because that sentence is a fabrication about
 * a surface that simply has nothing to say.
 *
 * `ctx` is whatever the screen set via `setPopoverContext()`; this module never
 * reads it, it only hands it on.
 */
export function popContent(key, ctx = null) {
  const hit = resolveBuilder(key);
  if (!hit) return '';
  let html;
  try {
    html = hit.build(hit.rest, ctx, key);
  } catch (_) {
    // A builder that throws is a defect in that screen, not a reason to open an
    // empty popover on top of the user's work.
    return '';
  }
  return typeof html === 'string' ? html : '';
}
