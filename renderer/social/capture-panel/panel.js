// Capture Window companion panel — SIGNAL substrate (PORT unit CAP-SUBSTRATE).
//
// Standalone vanilla-JS document rendered inside a WebContentsView next to the
// platform page. Talks to the main process ONLY through the window.capturePanel
// bridge (electron/capture/panel-preload.js): status pushes in, fire-and-forget
// commands out. No window.api, no Node, no platform-page access.
//
// Ported from the approved mockups
//   .claude/worktrees/capture-rewrite/mockups/capture/capture-panel.html
//   .claude/worktrees/capture-rewrite/mockups/capture/capture.css
// This unit owns the SUBSTRATE: header + live breadcrumb + guidance switch
// (A350), the completeness arc and the two-claims tiles (A351/A334), the
// five-state role-row system with tags, provenance badges, counts, meters and
// part chips (A353/A330/A344), the blocked shelf (A333), the :empty sentinel
// line (A336), the quality-counter chip row (A345), the designed boot state
// (A341), the pinned foot (A342) and the restyled pause gate (A346).
//
// PORT unit CAP-GUIDANCE adds the guidance layer on top of that substrate: the
// DEGRADED banner and its reason lines (A331/A352), the Tier-3 per-row
// disclosure card with keyboard-reachable rows (A354/A337), page grouping
// "On this page / Still needed / Not asked for" keyed by the sanitized page
// token (A355), and the next-cue / completion ceremony / footer state machine
// (A356). Page grouping reads the committed seed map in guide-map.js and
// DEGRADES to the flat, typed, ungrouped checklist whenever the map does not
// recognise the page — a role is never attributed to a page by guesswork.
//
// optimize-16 U13b (2026-09-24) REDESIGN — the owner found the rail "jumbled,
// hard to read, hard to know what to do next". The rail is now a WALKTHROUGH:
// numbered steps from walkthrough.js, the current one open and highlighted,
// each ticked only from the live role states the status push already carries;
// a "Still missing" card naming each missing required data kind and the step
// that captures it; optional extras collapsed; the arc, the two claims, the
// role rows and the counters moved under a collapsed "Run details". The page
// grouping (A355) now only powers the header breadcrumb and "You're on this
// page now". The bridge contract (window.capturePanel) is unchanged.
//
// House rules apply: HTML-string rendering, delegated data-action events,
// every dynamic string escaped.
//
// RENDER ENGINE (CSP, probe-proven A358): style-src 'self' with no
// style-src-attr blocks inline style attributes inside innerHTML, and no
// <style> element may be injected. So every computed geometry — meter widths,
// the `--i` row-stagger index, the arc's stroke-dashoffset — is applied AFTER
// insertion through CSSOM / setAttribute, which is CSP-exempt and lets the
// transitions actually animate. The skeleton (full innerHTML) re-renders only
// when the STRUCTURE changes; a status push that only moves numbers lands as a
// targeted patch, preserving scroll position and transition continuity.
'use strict';

// Bidi embedding/override/isolate controls are dropped, as in lib.js's
// escapeHtml (fix16 mop-up C7): an artist or account name with U+202E would
// otherwise reorder the status text printed beside it.
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Glyphs ───────────────────────────────────────────────────────────────────
// The satisfied mark, ported verbatim from the mockup
// (capture-panel.html:79 / capture-states.html:31). The sandboxed file:// page
// cannot import the app's ESM icon module, so the glyph is inlined here. SVG
// presentation attributes are not style attributes; the strict CSP allows
// them. The tick's draw-on is CSS (stroke-dasharray), not markup — and the
// dash length is 22 rather than the mockup's 16 because the path is ~20 units
// long, so 16 leaves the long arm permanently clipped at rest.
const TICK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="tick" d="M5 12.5l4.6 4.6L19 7.4"/></svg>';

// Stroked icons for the pause gate (A346 — no typographic glyphs, no emoji).
const ALERT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v5"/><path d="M12 17.5v.01"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9 7v10"/><path d="M15 7v10"/></svg>';
// Disclosure chevron, ported from the mockup (capture-panel.html:80).
const CHEV_SVG = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
// The ceremony seal's tick is the same path as the row tick but drawn at 24
// units of dash, matching the mockup's #gcere rule.
const SEAL_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="tick" d="M5 12.5l4.6 4.6L19 7.4"/></svg>';

// ── Tier-3 role notes (A354) ─────────────────────────────────────────────────
// The panel's OWN copy, carried verbatim from the design contract
// (capture-panel.html:1695-1704). Explicitly NOT census data and NOT
// checklist-spec: these sentences explain why a row reads the way it does, and
// they live in one place so the row renderer stays dumb. A role with no note
// simply has no "Why it reads this way" line — nothing is invented for it.
const ROLE_NOTES = {
  'spotify:song-geo': 'All three parts scope to ONE recording id. The country-timeline part is the 12-month backfill — one request carries the whole year, so it is the cheapest of the three and the one most often missed.',
  'spotify:stats:12mo': 'One switch of the range picker backfills twelve months in a single response.',
  'apple:details:songs': 'The denominator is Apple’s own data.total — an honest N of M, not a guess.',
  'groover:responseFeed': 'The denominator is the DRF envelope count, never the scraped footer text. This is the 3-of-73 class, retired.',
  'dailyplaylists:detailRows': 'No limit / offset / cursor / total was ever observed on this query. The row count is read; the true total is not known, and the panel says so rather than implying the list is complete.',
  'pandora:time-series': 'Five real windows exist in Pandora’s grammar: 28d, 90d, 365d, quarter, YTD. There is no lifetime window and no 7-day window — a missing chip here is a window you have not clicked, never a window that does not exist.',
  'amazon:streams': 'Two window shapes must both land: a bag with startTime+endTime ("windowed") and a bag with endTime only ("lifetime"). One without the other is partial, never complete.',
  'submithub:activityBlocks': 'Satisfied by a passively-observed DDP frame, by the DOM fallback, or by both. The badge says which lane actually did it.',
};

function roleNote(platform, role) {
  const key = `${platform == null ? '' : platform}:${role == null ? '' : role}`;
  return Object.prototype.hasOwnProperty.call(ROLE_NOTES, key) ? ROLE_NOTES[key] : null;
}

// ── Walkthrough definitions (optimize-16 U13b) ──────────────────────────────
// walkthrough.js publishes window.CAPTURE_WALKTHROUGH: per platform, the
// ordered plain-language steps and the checklist roles each one feeds. The
// guidance switch that used to live here (A350) is retired: the walkthrough
// shows directions for the CURRENT step only, so there is nothing left for an
// "at a glance" mode to hide. Every claim (tick, count, partial, blocked) is
// still rendered from the live role states, never from this file.
function walkthroughDefs() {
  try {
    if (typeof window !== 'undefined' && window.CAPTURE_WALKTHROUGH) return window.CAPTURE_WALKTHROUGH;
  } catch (_) { /* fall through */ }
  return null;
}

// ── Guide map (A355) ─────────────────────────────────────────────────────────
// guide-map.js publishes window.CAPTURE_GUIDE_MAP: which pages a platform has
// and which checklist roles each page can feed. It is a SEED transcribed from
// the design contract's own map; the census that generated it is not in this
// checkout. Therefore every consumer below degrades to the ungrouped checklist
// rather than attributing a role to a page the map does not prove.
function guideMap() {
  try {
    if (typeof window !== 'undefined' && window.CAPTURE_GUIDE_MAP) return window.CAPTURE_GUIDE_MAP;
  } catch (_) { /* fall through */ }
  return null;
}

function dropWww(host) { return String(host || '').toLowerCase().replace(/^www\./, ''); }

// A templated pattern → { host, segs, hasQuery }. `{id}` segments are opaque
// wildcards (one path segment each), never matched by value.
function patternShape(urlPattern) {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)(\?[\s\S]*)?$/.exec(String(urlPattern || ''));
  if (!m) return null;
  return { host: dropWww(m[1]), segs: m[2].split('/').filter(Boolean), hasQuery: !!m[3] };
}

// The sanitized pageToken (scheme://host/path — query and hash already stripped
// in the host, A338) → the same shape. Non-http(s) tokens resolve to nothing.
function tokenShape(pageToken) {
  if (!pageToken) return null;
  try {
    const u = new URL(String(pageToken));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return { host: dropWww(u.host), segs: u.pathname.split('/').filter(Boolean) };
  } catch (_) { return null; }
}

function pageMatches(shape, t) {
  if (!shape || !t) return false;
  if (shape.host !== t.host) return false;
  if (shape.segs.length !== t.segs.length) return false;
  for (let i = 0; i < shape.segs.length; i += 1) {
    const seg = shape.segs[i];
    if (seg.charAt(0) === '{') { if (!t.segs[i]) return false; continue; }
    if (seg.toLowerCase() !== String(t.segs[i]).toLowerCase()) return false;
  }
  return true;
}

// Resolve the current page, or null. Null is a first-class answer: it drives
// the ungrouped honest state, never a nearest-neighbour guess.
function resolvePage(map, platform, pageToken) {
  const cfg = (map && platform && Object.prototype.hasOwnProperty.call(map, platform)) ? map[platform] : null;
  if (!cfg || !Array.isArray(cfg.pages)) return null;
  const t = tokenShape(pageToken);
  if (!t) return null;
  const hits = cfg.pages.filter((p) => pageMatches(patternShape(p.urlPattern), t));
  if (!hits.length) return null;
  // The token carries no query string, so two patterns differing only by their
  // query collapse onto the same path. Prefer the query-free page; that is a
  // deterministic tie-break over identical paths, not an attribution guess.
  const bare = hits.filter((p) => { const s = patternShape(p.urlPattern); return s && !s.hasQuery; });
  return bare.length ? bare[0] : hits[0];
}

// The whole grouped view-model, or the typed ungrouped fallback.
function groupView(status, map) {
  const steps = Array.isArray(status.steps) ? status.steps : [];
  const blockedShelf = steps.filter((s) => stateClass(s) === 'blocked');
  const listed = steps.filter((s) => stateClass(s) !== 'blocked');
  const platform = status.platform;
  const cfg = (map && platform && Object.prototype.hasOwnProperty.call(map, platform)) ? map[platform] : null;
  const here = resolvePage(map, platform, status.pageToken);

  if (!cfg || !here) {
    return {
      grouped: false,
      // Typed reason — the panel says WHICH honest state it is in.
      reason: !cfg ? 'no-map' : (status.pageToken ? 'unknown-page' : 'no-page'),
      here: null, hereSteps: [], groups: [], listed,
      shelf: blockedShelf, unattributed: [],
    };
  }

  const byRole = new Map(steps.map((s) => [s.role, s]));
  const attributed = new Set();
  for (const p of cfg.pages) for (const r of (p.roles || [])) attributed.add(r);

  const hereSteps = (here.roles || [])
    .map((r) => byRole.get(r))
    .filter((s) => s && stateClass(s) !== 'blocked');

  const groups = cfg.pages
    .filter((p) => p.id !== here.id)
    .map((p) => {
      const outstanding = (p.roles || [])
        .map((r) => byRole.get(r))
        .filter((s) => s && stateClass(s) !== 'satisfied' && stateClass(s) !== 'blocked');
      return { page: p, outstanding, req: outstanding.filter((s) => s.required).length };
    })
    .filter((g) => g.outstanding.length);

  // A role the map cannot attribute to ANY page is shelved, not silently
  // dropped and not hung under an arbitrary page. Satisfied roles need no home.
  const unattributed = steps.filter((s) => stateClass(s) !== 'blocked'
    && stateClass(s) !== 'satisfied' && !attributed.has(s.role));

  return {
    grouped: true, reason: null, here, hereSteps, groups, listed,
    shelf: blockedShelf.concat(unattributed), unattributed,
  };
}

// ── Render memo ──────────────────────────────────────────────────────────────
// Tier-3 disclosure, opened walkthrough steps and the two collapsible sections
// are panel-local view state. They are NOT pushed to the main process.
let openDetail = null;
let openSteps = Object.create(null);   // step id → true (the current step is always open)
let extrasOpen = false;                // "Optional extras" section
let detailsOpen = false;               // "Run details" section
let ceremonyShown = false;   // one-shot: bring the ceremony into view when it first appears
let lastStructureKey = null;
let prevArcOffset = null;          // last arc dashoffset, so a re-render animates FROM it
let prevStates = new Map();        // role → state, for the one-shot "fresh" tick pop
let freshRoles = new Set();
let prevCrumb = null;              // last breadcrumb string, for the swap animation
let lastStatus = null;
let lastCurrentStep;               // undefined until the first render, then a step id or null

// ── Step view-model ──────────────────────────────────────────────────────────

const STATE_LABEL = {
  missing: 'Needed',
  partial: 'Partial',
  satisfied: 'Captured',
  blocked: 'Blocked',
  capturing: 'Capturing',
};

const SOURCE_CLASSES = ['api', 'dom', 'ws', 'both', 'declared'];
// 1.6 W3: sentence case, acronyms stay as typed (no text-transform, no toUpperCase).
const SOURCE_WORDS = { api: 'API', dom: 'DOM', ws: 'WS', both: 'Both', declared: 'Declared' };

// The main process appends a coverage suffix to `label` (capture-session.js
// getStatus). The mockup renders the count as its OWN element with a muted
// "of", so the suffix is stripped here by RECOMPUTING the exact string the DTO
// would have appended and removing it only if it is really there. No guessing,
// no regex over free text.
function labelSuffix(s) {
  if (s.expected != null && s.observed != null) return ` — ${s.observed} of ${s.expected}`;
  if (s.observed != null && s.done) {
    return s.unknownDenominator
      ? ` — ${s.observed} read (total unknown)`
      : ` — ${s.observed} row${s.observed !== 1 ? 's' : ''} read`;
  }
  if (s.unknownDenominator) return ' — total unknown';
  return '';
}

function cleanLabel(s) {
  const label = String(s.label == null ? '' : s.label);
  const suffix = labelSuffix(s);
  return (suffix && label.endsWith(suffix)) ? label.slice(0, -suffix.length) : label;
}

// "N of M" (A330 — the count is a first-class element, never a suffix hidden
// on a row that otherwise reads CAPTURED). Returns null when the role declares
// no count at all; never fabricates a denominator.
function countParts(s) {
  if (s.expected != null && s.observed != null) return { n: String(s.observed), of: `of ${s.expected}` };
  if (s.unknownDenominator && s.observed != null) return { n: String(s.observed), of: 'read · total unknown' };
  if (s.observed != null && s.done) return { n: String(s.observed), of: `row${s.observed !== 1 ? 's' : ''} read` };
  if (s.unknownDenominator) return { n: '', of: 'total unknown' };
  return null;
}

function stateClass(s) {
  if (s.blocked) return 'blocked';
  const state = String(s.state || '');
  if (state === 'partial' || state === 'satisfied' || state === 'missing' || state === 'capturing') return state;
  // No `state` at all (a DTO older than CAP-40): fall back to the legacy
  // boolean rather than inventing a state. 'empty' is NOT satisfied.
  if (s.done === true) return 'satisfied';
  return 'missing';
}

// Does this role show a coverage meter? Only when it actually declares one.
function hasMeter(s) {
  if (s.blocked) return false;
  if (s.unknownDenominator) return true;
  return s.expected != null && s.observed != null;
}

function coveragePct(s) {
  const f = Number(s.coverageFraction);
  if (!Number.isFinite(f)) return 0;
  return Math.max(0, Math.min(100, Math.round(f * 100)));
}

function badge(cls) {
  if (cls === 'capturing') return '<span class="gb"><i></i></span>';
  if (cls === 'satisfied') return `<span class="gb">${TICK_SVG}</span>`;
  return '<span class="gb"></span>';
}

// A354/A337 — Tier 3. The row is a real focusable button with
// aria-expanded, and its detail card is the ONE place where the panel's own
// explanatory copy lives: where to go, why the row reads this way, the raw
// coverage triple, and the role/satisfy identity. It lives under Run details.
function renderDetail(s, cls, note, part) {
  const tone = s.blocked ? ' grey' : (cls === 'partial' ? ' amber' : '');
  let h = `<div class="gdet" role="region" aria-label="${escapeHtml(cleanLabel(s))} detail"><div class="dcard${tone}">`;
  h += `<div class="drow"><div class="dk">Where to go</div><div class="dv q">${escapeHtml(s.hint || '—')}</div></div>`;
  if (note) h += `<div class="drow"><div class="dk">Why it reads this way</div><div class="dv">${escapeHtml(note)}</div></div>`;
  // 1.9 C Task 10: what the part feeds, what skipping it means, and when a
  // slow part is next needed (status.parts[].feeds / skipMeans / dueInDays).
  if (part && Array.isArray(part.feeds)) {
    const feeds = part.feeds.length ? part.feeds.join(', ') : 'Nothing on screen shows it yet';
    h += `<div class="drow"><div class="dk">What it feeds</div><div class="dv">${escapeHtml(feeds)}</div></div>`;
    if (part.skipMeans) h += `<div class="drow"><div class="dk">If you skip it</div><div class="dv">${escapeHtml(part.skipMeans)}</div></div>`;
    if (typeof part.dueInDays === 'number') {
      const n = part.dueInDays;
      h += `<div class="drow"><div class="dk">Not due yet</div><div class="dv">Needed again in ${escapeHtml(n)} day${n === 1 ? '' : 's'}</div></div>`;
    }
  }
  h += '<div class="drow"><div class="dk">Coverage</div><div class="dv q">'
    + `observed ${escapeHtml(s.observed == null ? 'null' : s.observed)}`
    + ` · expected ${escapeHtml(s.expected == null ? 'null (unknown denominator)' : s.expected)}`
    + ` · source ${escapeHtml(s.source || 'null')}</div></div>`;
  if (s.blocked) {
    h += '<div class="drow"><div class="dk">Why it is blocked, not missing</div><div class="dv q">'
      + 'The census proved no endpoint exists for this role. It is excluded from completeness entirely — '
      + 'it never holds the arc below 100% and the panel never asks for a gesture that yields nothing.</div></div>';
  } else if (cls === 'partial') {
    h += '<div class="drow"><div class="dk">Why it is amber, not green</div><div class="dv q">'
      + 'Observed is not the same as complete. This role declares coverage it has not reached, so counting it as captured would be a lie.'
      + '</div></div>';
  }
  const kind = (s.satisfy && s.satisfy.kind) ? s.satisfy.kind : 'presence';
  h += `<div class="drow"><div class="role">role · ${escapeHtml(s.role)} · satisfy: ${escapeHtml(kind)} · checklist-spec</div></div>`;
  return `${h}</div></div>`;
}

function renderRow(s, i, opts) {
  const cls = stateClass(s);
  const fresh = freshRoles.has(s.role) ? ' fresh' : '';
  const isEmptySentinel = s.done === 'empty';

  // Label + INLINE tags + provenance badge (A344: the tag flows with the text;
  // the right-hand column is reserved for the single-word state readout).
  let body = `<div class="glab">${escapeHtml(cleanLabel(s))}`;
  body += s.blocked
    ? '<span class="tag blk">Blocked</span>'
    : (s.required ? '<span class="tag req">Required</span>' : '<span class="tag opt">Optional</span>');
  if (s.source) {
    const src = String(s.source).toLowerCase();
    const srcCls = SOURCE_CLASSES.indexOf(src) >= 0 ? ` ${src}` : '';
    body += `<span class="src${srcCls}">${escapeHtml(SOURCE_WORDS[src] || String(s.source))}</span>`;
  }
  body += '</div>';

  if (!s.blocked) {
    const c = countParts(s);
    if (c) {
      body += `<div class="gcount">${escapeHtml(c.n)}${c.n ? ' ' : ''}<span class="of">${escapeHtml(c.of)}</span></div>`;
    }
    if (hasMeter(s)) {
      const pct = coveragePct(s);
      body += s.unknownDenominator
        ? '<div class="meter unknown"></div>'
        : `<div class="meter${pct >= 100 ? ' full' : ''}" data-cov="${pct}"><i></i></div>`;
    }
  }

  // Part chips — the named window / all-of vocabulary the role declares
  // (satisfy.parts). PARK: the DTO reports HOW MANY parts landed, not WHICH,
  // so no chip is marked `.got` here — marking the first N would assert that
  // specific windows arrived, which is exactly the synthesis this redesign
  // exists to retire. The caveat line below says so out loud.
  const parts = s.satisfy && Array.isArray(s.satisfy.parts) ? s.satisfy.parts : null;
  if (parts && parts.length && !s.blocked) {
    body += `<div class="parts">${parts.map((p) => `<span class="part">${escapeHtml(p)}</span>`).join('')}</div>`;
    if (cls === 'partial') {
      body += '<div class="gnote">Which of these landed is not reported by the run — the count above is the coverage.</div>';
    }
  }

  // A336: the :empty sentinel is NOT "captured". Say what it means, on the row,
  // in both modes.
  if (isEmptySentinel) {
    body += '<div class="gdir">observed · this account genuinely has nothing here (:empty sentinel), so nothing was invented to fill it.</div>';
  }

  if (s.blocked) {
    // A blocked reason is honesty, not instruction — it survives both modes.
    body += `<div class="gwhy">${escapeHtml(s.blocked)}</div>`;
  } else if (cls === 'partial' && !isEmptySentinel) {
    body += '<div class="gwhy">Observed is not the same as complete — this role has not reached the coverage it declares.</div>';
  } else if (cls === 'capturing') {
    body += '<div class="gdir">reading the response…</div>';
  }

  // Directions only. Satisfied rows never carry them.
  if (!s.blocked && cls !== 'satisfied' && s.hint) {
    body += `<div class="gdir">${escapeHtml(s.hint)}</div>`;
  }

  const o = opts || {};
  const open = !!o.open;
  const note = o.note || null;
  const part = o.part || null;
  return `<div class="grow s-${cls}${fresh}" data-action="detail" data-role="${escapeHtml(s.role)}" data-i="${i}"`
    + ` role="button" tabindex="0" aria-expanded="${open ? 'true' : 'false'}">`
    + badge(cls)
    + `<div class="gbody">${body}</div>`
    + `<div class="gstate">${escapeHtml(STATE_LABEL[cls] || cls)}</div>`
    + '</div>'
    + (open ? renderDetail(s, cls, note, part) : '');
}

// Bound row renderer: closes over the platform (for ROLE_NOTES) and the open
// disclosure, so every call site renders rows identically.
function rowRenderer(status) {
  return (s, i) => renderRow(s, i, {
    open: openDetail === s.role,
    note: roleNote(status.platform, s.role),
    part: (Array.isArray(status.parts) ? status.parts : []).find((p) => p && p.role === s.role) || null,
  });
}

// ── Header / breadcrumb (A350, A338) ─────────────────────────────────────────
// The crumb is built from `pageToken` — the scheme://host/path string the host
// already holds and already logs, with query and hash stripped before it ever
// reaches this process. Nothing here is observed: it is UI context forwarded.
// PARK: matching the token to a guide-map page id ("Music ▸ Releases") belongs
// to the page-grouping unit; until then the path itself is the honest crumb.
function crumbOf(status) {
  const token = status && status.pageToken;
  if (!token) return { host: null, crumb: null };
  try {
    const u = new URL(token);
    const segs = u.pathname.split('/').filter(Boolean);
    return { host: u.host, crumb: segs.length ? segs.join(' ▸ ') : 'home' };
  } catch (_) {
    return { host: null, crumb: null };
  }
}

function renderHead(status, page) {
  const raw = crumbOf(status);
  const host = raw.host;
  // A355: once the guide map recognises the page, the crumb is the map's own
  // human breadcrumb ("Music ▸ Releases") instead of the raw path segments.
  // Unrecognised page → the path, which is honest and never a guessed name.
  const crumb = (page && page.crumb) ? String(page.crumb) : raw.crumb;
  // Recorded deviation (logged by the unit): the mockup's rail header reads
  // "Capture panel" because the mockup had a separate app topbar carrying
  // #platname. The shipped panel IS the whole window, so the platform identity
  // takes the display slot and the host takes the mono kicker.
  const title = status.platformLabel || status.platform || 'Capture panel';
  const kicker = host || status.platform || '';
  const swap = (crumb && prevCrumb !== null && crumb !== prevCrumb) ? ' crumbswap' : '';
  prevCrumb = crumb;

  // Escape FIRST, then style the separator: ▸ can never come out of escapeHtml,
  // so this cannot re-open an injection the escape just closed.
  const crumbMarked = crumb ? escapeHtml(crumb).replace(/▸/g, '<span class="cseg">▸</span>') : '';
  const crumbHtml = crumb
    ? `<div class="gcrumb${swap}"><span class="cdot"></span><span class="cpre">You’re on</span><b>${crumbMarked}</b></div>`
    : '<div class="gcrumb absent"><span class="cdot"></span><b>page not reported</b></div>';

  return '<div id="ghead">'
    + `<div class="gh1"><span class="gtitle">${escapeHtml(title)}</span>`
    + `<span class="kicker">${escapeHtml(kicker)}</span></div>`
    + crumbHtml
    + '</div>';
}

// ── Completeness arc + the two claims (A351, A334) ───────────────────────────
const ARC_C = 194.78; // 2πr, r=31

function hhmm(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function renderProgress(status) {
  const cm = (status.completeness && typeof status.completeness === 'object') ? status.completeness : {};
  const reported = Number.isFinite(Number(cm.percent)) && cm.requiredTotal != null;
  const pct = reported ? Math.max(0, Math.min(100, Math.round(Number(cm.percent)))) : null;
  const complete = !!status.complete;
  const blockedTotal = status.blockedTotal != null
    ? status.blockedTotal
    : (Array.isArray(status.blockedSteps) ? status.blockedSteps.length : 0);
  const at = hhmm(status.updatedAt || status.startedAt);

  const arcCls = !reported ? ' absent' : (complete ? '' : ' part');
  const startOff = prevArcOffset == null ? ARC_C : prevArcOffset;

  let right;
  if (!reported) {
    // Typed absence — never a fabricated 0%.
    right = '<div><div class="pl">Completeness</div>'
      + '<div class="pv">not reported</div>'
      + `<div class="ps">this run did not report a required-role denominator<br>legacy percent field: ${escapeHtml(String(status.percent == null ? '—' : status.percent + '%'))} — not what this arc reads</div></div>`;
  } else {
    right = '<div><div class="pl">Completeness</div>'
      + `<div class="pv">${escapeHtml(`${cm.requiredSatisfied == null ? '—' : cm.requiredSatisfied} of ${cm.requiredTotal}`)} required roles</div>`
      + `<div class="ps">${escapeHtml(`${cm.requiredPartial || 0} partial · ${blockedTotal} blocked · as of ${at || '—'}`)}`
      + `<br>legacy percent field: ${escapeHtml(String(status.percent == null ? '—' : status.percent + '%'))} — not what this arc reads</div></div>`;
  }

  return `<div id="gprog"${complete && reported ? ' class="complete"' : ''}>`
    + '<div class="arcwrap"><svg viewBox="0 0 76 76" width="76" height="76" aria-hidden="true">'
    + '<circle class="arc-bg" cx="38" cy="38" r="31" fill="none" stroke-width="6"/>'
    + `<circle class="arc-fg${arcCls}" id="arcfg" cx="38" cy="38" r="31" fill="none" stroke-width="6" stroke-dasharray="${ARC_C}" stroke-dashoffset="${startOff}" transform="rotate(-90 38 38)"/></svg>`
    + `<div class="ctr"><div class="cn mono" data-ref="arcpct">${escapeHtml(pct == null ? '—' : pct + '%')}</div><div class="cd">Required</div></div></div>`
    + right
    + '</div>';
}

function renderClaims(status) {
  return '<div class="claims">'
    + `<div class="claim ${status.canImport ? 'yes' : 'no'}"><div class="ck2">canImport</div>`
    + `<div class="cv">${status.canImport ? 'Yes' : 'Not yet'}</div>`
    + '<div class="cw">Permission: there is enough here to write something.</div></div>'
    + `<div class="claim ${status.complete ? 'yes' : 'no'}"><div class="ck2">complete</div>`
    + `<div class="cv">${status.complete ? 'Yes' : 'No'}</div>`
    + '<div class="cw">Claim: everything asked for actually arrived.</div></div>'
    + '</div>';
}

// ── DEGRADED banner (A331 / A352) ────────────────────────────────────────────
// A degraded run still imports — it just says so, in the panel, in the payload
// and in the ledger. The reason tokens are the producer's own vocabulary
// (capture-session.js _degraded + the shapers' `degraded` arrays + the host's
// noteDegraded calls); REASON_COPY is the panel's plain-English gloss, ported
// from the mockup. A token with no gloss prints as itself — never dropped,
// never re-labelled with a guess.
const REASON_COPY = {
  'partial-roles': 'roles observed but short of the coverage they declare',
  'denominator-unknown': 'rows read against a total nothing declared',
  'shaper-errors': 'responses the parser threw on — counted, not swallowed',
  'unclassified-frames': 'DDP collections the field-shape test could not identify',
  'unknown-window': 'values whose window could not be resolved — recorded as unknown, never defaulted',
  'frame-cap': 'the per-socket frame cap was reached and decoding stopped',
  'frame-oversize': 'a frame exceeded the decode size limit and was skipped',
  'socket-cap': 'the socket cap was reached and further sockets were not decoded',
};

// The detail keys the producer actually emits (capture-session.js:249-271):
// partialRoles[], unknownDenominatorRoles[], shaperErrors (number),
// unclassifiedFrames (COUNT — the collection names and field keys the mockup
// listed are not in the DTO; see the unit's park note).
function degradedLine(reason, detail) {
  let line = Object.prototype.hasOwnProperty.call(REASON_COPY, reason) ? REASON_COPY[reason] : reason;
  const d = (detail && typeof detail === 'object') ? detail : {};
  if (reason === 'partial-roles' && Array.isArray(d.partialRoles) && d.partialRoles.length) {
    line += ` — ${d.partialRoles.join(', ')}`;
  } else if (reason === 'denominator-unknown' && Array.isArray(d.unknownDenominatorRoles) && d.unknownDenominatorRoles.length) {
    line += ` — ${d.unknownDenominatorRoles.join(', ')}`;
  } else if (reason === 'shaper-errors' && d.shaperErrors != null) {
    line += ` — ${d.shaperErrors} this run`;
  } else if (reason === 'unclassified-frames' && d.unclassifiedFrames != null) {
    line += ` — ${d.unclassifiedFrames} frame${Number(d.unclassifiedFrames) === 1 ? '' : 's'}`;
  }
  return line;
}

function renderDegraded(status) {
  const d = status.degraded;
  if (!d || !d.is) return '';
  const reasons = Array.isArray(d.reasons) ? d.reasons : [];
  const detail = (d.detail && typeof d.detail === 'object') ? d.detail : {};
  let h = '<div id="gdeg" role="status">'
    + `<div class="d1"><span class="dmark">${ALERT_SVG}</span>Degraded run</div>`
    + '<div class="d2">This run will import. It is not clean, and it says so — in the panel, in the payload, and in the ledger.</div>';
  if (reasons.length) {
    h += `<div class="reasons">${reasons.map((r) => `<span class="rz">${escapeHtml(r)}</span>`).join('')}</div>`;
    for (const r of reasons) {
      h += `<div class="dline"><b>${escapeHtml(r)}</b> · ${escapeHtml(degradedLine(r, detail[r] || detail))}</div>`;
    }
  } else {
    // degraded.is true with an empty reason list is a producer bug, not a
    // clean run. Say that rather than showing a headline with nothing under it.
    h += '<div class="dline">The run reported itself degraded without naming a reason.</div>';
  }
  return `${h}</div>`;
}

// ── Pause gate (A346) ────────────────────────────────────────────────────────
function renderPause(status) {
  if (!status.paused) return '';
  const platformName = escapeHtml(status.platformLabel || status.platform || '');
  if (status.pauseReason === 'mismatch') {
    return '<div class="galert mismatch" role="alert">'
      + `<div class="a1"><span class="amark">${ALERT_SVG}</span>Wrong artist</div>`
      + `<div class="a2">The dashboard is showing <b>${escapeHtml(status.mismatchArtist || 'another artist')}</b>.</div>`
      + `<div class="a3">Switch to ${escapeHtml(status.targetArtist || 'the target artist')} in ${platformName}'s artist switcher, then resume. No data has been accumulated.</div>`
      + '<button class="abtn" data-action="resume">Resume</button></div>';
  }
  return '<div class="galert" role="alert">'
    + `<div class="a1"><span class="amark">${PAUSE_SVG}</span>Paused</div>`
    + `<div class="a2">Select <b>${escapeHtml(status.targetArtist || 'the target artist')}</b> in ${platformName}'s artist switcher, then resume.</div>`
    + '<div class="a3">No network or page data is accumulated while paused.</div>'
    + '<button class="abtn" data-action="resume">Resume</button></div>';
}

// ── Credential assist ────────────────────────────────────────────────────────
function renderCreds(creds) {
  if (creds.offerPending) {
    return '<div class="gcreds">'
      + '<div class="c1">Saved login</div>'
      + '<div class="c2">Remember email &amp; password for this Mac?</div>'
      + '<div class="c3">Stored encrypted in the macOS keychain (never synced, never logged). Next time, one click autofills the login form — you still press the sign-in button yourself.</div>'
      + '<div class="crow"><button class="cbtn primary" data-action="creds-save">Remember</button>'
      + '<button class="cbtn" data-action="creds-dismiss">Not now</button></div></div>';
  }
  if (creds.saved) {
    return '<div class="gcreds">'
      + '<div class="c1">Saved login</div>'
      + `<div class="c2">${escapeHtml(creds.username || '')}</div>`
      + `<div class="c3">${creds.autofillReady
        ? 'Autofill enters your saved email &amp; password — you press the sign-in button.'
        : 'Autofill is available whenever the platform shows its login form.'}</div>`
      + `<div class="crow"><button class="cbtn" data-action="autofill"${creds.autofillReady ? '' : ' disabled'}>Autofill</button>`
      + '<button class="cbtn" data-action="creds-forget">Forget</button></div></div>';
  }
  const err = credsSaveErrorLine(creds.saveError);
  if (creds.unreadable === 'store') {
    // The whole encrypted store can't be read here. Saving would overwrite
    // every other saved secret, so no save is offered — just the truth.
    return '<div class="gcreds" data-creds="unreadable-store">'
      + '<div class="c1">Saved login</div>'
      + '<div class="c2">Saved sign-ins on this Mac can\'t be read (the app\'s keychain entry changed).</div>'
      + '<div class="c3">Autofill is off until they\'re reset.</div></div>';
  }
  if (creds.unreadable) {
    // Something IS saved for this slot but this Mac can't read it (keychain
    // key changed, or the entry is damaged). Say so; "Save again" replaces
    // this slot's entry only.
    return '<div class="gcreds" data-creds="unreadable">'
      + '<div class="c1">Saved login</div>'
      + '<div class="c2">Saved sign-in can\'t be read</div>'
      + `<div class="c3">${err || (creds.armed
        ? 'Sign in on the page as usual — the panel will offer to remember it.'
        : 'This Mac can\'t unlock the saved email &amp; password. Save again to replace it.')}</div>`
      + '<div class="crow"><button class="cbtn" data-action="creds-arm">Save again</button></div></div>';
  }
  if (creds.sharedUsername) {
    // Artist-scope session, this artist's slot is empty, the shared slot has a
    // login: offer to FILL it. Nothing is copied into this artist's slot.
    return '<div class="gcreds" data-creds="shared">'
      + '<div class="c1">Saved login · shared</div>'
      + `<div class="c2">${escapeHtml(creds.sharedUsername)}</div>`
      + `<div class="c3">${creds.sharedAutofillReady
        ? 'Fills the shared saved sign-in — you press the sign-in button. It isn\'t saved for this artist.'
        : 'Available whenever the platform shows its login form. It isn\'t saved for this artist.'}</div>`
      + `<div class="crow"><button class="cbtn" data-action="autofill-shared"${creds.sharedAutofillReady ? '' : ' disabled'}>Use saved sign-in</button></div></div>`;
  }
  if (creds.available === true) {
    // Nothing saved: keep the feature visible with a quiet offer.
    return '<div class="gcreds quiet" data-creds="none">'
      + `<div class="c3">${err || (creds.armed
        ? 'Sign in on the page as usual — the panel will offer to remember it for this Mac.'
        : 'Autofill can enter your email &amp; password on this Mac. You still press sign in.')}</div>`
      + (creds.armed ? '' : '<div class="crow"><button class="cbtn" data-action="creds-arm">Save sign-in for autofill</button></div>')
      + '</div>';
  }
  if (creds.available === false) {
    return '<div class="gcreds quiet" data-creds="unavailable">'
      + '<div class="c3">Autofill needs the macOS keychain, which isn\'t available right now.</div></div>';
  }
  return '';
}

function credsSaveErrorLine(code) {
  if (!code) return '';
  if (code === 'E_SECRETS_CORRUPT') {
    return 'Couldn\'t save: this Mac can\'t read its saved sign-ins, and saving would overwrite the others. Nothing was changed.';
  }
  if (code === 'E_SECRETS_UNAVAILABLE' || code === 'E_SECRETS_WEAK_BACKEND') {
    return 'Couldn\'t save: the macOS keychain isn\'t available. Nothing was stored.';
  }
  return 'Couldn\'t save the sign-in. Nothing was stored.';
}

// ── The walkthrough model (optimize-16 U13b) ─────────────────────────────────
// PURE: (status, defs, here) → the step list the rail draws. Every state below
// is derived from the live role states on status.steps — the same states the
// capture session computes completeness from — so the walkthrough can never
// tick a step the run has not seen.
//
//   step.state   'done'    — every REQUIRED role of the step is captured (a step
//                            with no required role: every role is captured)
//                'partial' — something from the step has landed, not all of it
//                'todo'    — nothing from the step has landed yet
//   model.current — the first required step that is not done; once every
//                   required step is done, the first optional one that is not;
//                   null when there is nothing left to do.
//   model.finish  'saved'   — this run has been imported
//                 'ready'   — every required role is captured (not yet saved)
//                 'missing' — at least one required role is not captured
//                 'empty'   — the run reports no checklist at all
function kindStarted(s) {
  const c = stateClass(s);
  return c === 'satisfied' || c === 'partial' || c === 'capturing';
}

function buildWalkthrough(status, defs, here) {
  const st = status || {};
  const all = Array.isArray(st.steps) ? st.steps : [];
  const live = all.filter((s) => s && stateClass(s) !== 'blocked');
  const blocked = all.filter((s) => s && stateClass(s) === 'blocked');
  const byRole = new Map(live.map((s) => [s.role, s]));
  const platform = st.platform;
  const platformDefs = (defs && platform && Object.prototype.hasOwnProperty.call(defs, platform)
    && Array.isArray(defs[platform])) ? defs[platform] : null;
  const hereRoles = new Set((here && Array.isArray(here.roles)) ? here.roles : []);

  const raw = [];
  const used = new Set();
  if (platformDefs) {
    for (const def of platformDefs) {
      if (!def || !Array.isArray(def.roles)) continue;
      // A role the run does not report is dropped — never shown as captured
      // and never as missing. A role already placed in an earlier step stays
      // there (first placement wins, so nothing is counted twice).
      const kinds = def.roles
        .filter((r) => byRole.has(r) && !used.has(r))
        .map((r) => byRole.get(r));
      if (!kinds.length) continue;
      for (const k of kinds) used.add(k.role);
      raw.push({
        id: String(def.id || kinds[0].role),
        title: String(def.title || ''),
        detail: def.detail ? String(def.detail) : null,
        note: def.note ? String(def.note) : null,
        caution: def.caution ? String(def.caution) : null,
        kinds,
        other: false,
        recommended: !!def.recommended,
        // 2026-09-25 optimize-16 w2a1: what the step unlocks, or that no
        // screen reads it (walkthrough.js). Display only.
        unlocks: Array.isArray(def.unlocks) ? def.unlocks : null,
        skip: def.skip === true,
      });
    }
    // Roles the run reports that the walkthrough does not place are never
    // hidden: they get one honest catch-all step, with each role's own hint.
    const rest = live.filter((s) => !used.has(s.role));
    if (rest.length) {
      raw.push({
        id: 'other',
        title: 'Other data kinds',
        detail: 'The walkthrough has no step for these yet. Each line says where it comes from.',
        note: null,
        caution: null,
        kinds: rest,
        other: true,
        recommended: false,
      });
    }
  } else {
    // No walkthrough for this platform: one step per role, titled by the role
    // and directed by its own hint. Plainer, but nothing is missing.
    for (const s of live) {
      raw.push({
        id: `role-${s.role}`,
        title: cleanLabel(s),
        detail: s.hint ? String(s.hint) : null,
        note: null,
        caution: null,
        kinds: [s],
        other: false,
        recommended: false,
      });
    }
  }

  // G-APPLE (DESIGN-1.6 §1.9, §5.8; optimize-16 w2a1, 2026-09-25): roles the
  // capture session reports as NEEDED because the saved copy is older than 14
  // days (`status.requiredByAge`, feature-detected; absent until the session
  // sends it). A DISPLAY tier like recommended: the step joins the main
  // numbered sequence labelled "Needed", and never gates Finish & import —
  // leaving it records a skip, nothing more.
  const neededRoles = new Set(Array.isArray(st.requiredByAge) ? st.requiredByAge.map(String) : []);
  const steps = raw.map((r) => {
    const req = r.kinds.filter((k) => k.required);
    const gate = req.length ? req : r.kinds;
    const done = gate.every((k) => stateClass(k) === 'satisfied');
    const started = r.kinds.some(kindStarted);
    const required = req.length > 0;
    const needed = !required && r.kinds.some((k) => neededRoles.has(k.role));
    return {
      id: r.id,
      title: r.title,
      detail: r.detail,
      note: r.note,
      caution: r.caution,
      kinds: r.kinds,
      other: r.other,
      required,
      // recommended is a DISPLAY tier only (Walk S, optimize-16 2026-09-24):
      // it never gates Finish & import. A step whose gate already makes it
      // required stays required — recommended never downgrades a required
      // step, it only promotes an optional one into the main sequence.
      recommended: !required && (!!r.recommended || needed),
      needed,
      unlocks: r.unlocks || null,
      skip: !!r.skip,
      state: done ? 'done' : (started ? 'partial' : 'todo'),
      got: r.kinds.filter((k) => stateClass(k) === 'satisfied').length,
      total: r.kinds.length,
      onPage: r.kinds.some((k) => hereRoles.has(k.role)),
      n: null,
    };
  });

  // Required steps first, then recommended, both in walkthrough order and
  // numbered as one continuous main sequence; everything else is an optional
  // extra, collapsed by default.
  // ONE PROGRESS MODEL (w2a1i, 2026-09-25): the numbering is walkthrough.js's
  // CAPTURE_NUMBER_STEPS, the same function Connections numbers with
  // (screens/connections/cx-walkthrough.js). The inline branch runs only when
  // walkthrough.js did not load, and applies the identical rule.
  const numberSteps = (typeof window !== 'undefined' && window && typeof window.CAPTURE_NUMBER_STEPS === 'function')
    ? window.CAPTURE_NUMBER_STEPS : null;
  let requiredSteps;
  let recommendedSteps;
  let extraSteps;
  if (numberSteps) {
    const numbered = numberSteps(steps);
    requiredSteps = numbered.required;
    recommendedSteps = numbered.recommended;
    extraSteps = numbered.extras;
  } else {
    requiredSteps = steps.filter((s) => s.required);
    recommendedSteps = steps.filter((s) => !s.required && s.recommended);
    extraSteps = steps.filter((s) => !s.required && !s.recommended);
    requiredSteps.concat(recommendedSteps).forEach((s, i, all) => { s.n = i + 1; s.total = all.length; });
  }

  const current = requiredSteps.find((s) => s.state !== 'done')
    || recommendedSteps.find((s) => s.state !== 'done')
    || extraSteps.find((s) => s.state !== 'done')
    || null;

  const reqKinds = live.filter((s) => s.required);
  const reqCaptured = reqKinds.filter((s) => stateClass(s) === 'satisfied').length;
  const captured = live.filter((s) => stateClass(s) === 'satisfied').length;
  const recKinds = recommendedSteps.reduce((acc, s) => acc.concat(s.kinds), []);
  const recCaptured = recKinds.filter((k) => stateClass(k) === 'satisfied').length;

  const stepOf = new Map();
  for (const s of steps) for (const k of s.kinds) stepOf.set(k.role, s);
  const missing = reqKinds
    .filter((k) => stateClass(k) !== 'satisfied')
    .map((k) => {
      const s = stepOf.get(k.role);
      return {
        role: k.role,
        label: cleanLabel(k),
        state: stateClass(k),
        stepN: s ? s.n : null,
        stepTitle: s ? s.title : null,
      };
    });

  const saved = st.state === 'imported' && !!st.importResult && st.importResult.ok !== false;
  let finish;
  if (saved) finish = 'saved';
  else if (!live.length) finish = 'empty';
  else if (reqKinds.length ? reqCaptured === reqKinds.length : captured === live.length) finish = 'ready';
  else finish = 'missing';

  return {
    grouped: !!platformDefs,
    steps,
    requiredSteps,
    recommendedSteps,
    extraSteps,
    current,
    blocked,
    progress: {
      captured,
      total: live.length,
      requiredCaptured: reqCaptured,
      requiredTotal: reqKinds.length,
      recommendedCaptured: recCaptured,
      recommendedTotal: recKinds.length,
      stepsDone: requiredSteps.filter((s) => s.state === 'done').length,
      stepsTotal: requiredSteps.length,
    },
    missing,
    extrasOpenCount: extraSteps.filter((s) => s.state !== 'done').length,
    finish,
  };
}

// The plain status word on one data-kind line. Honest in every state: a count
// only when the run declares one, "nothing there" only for the :empty sentinel.
// fix-loop B (2026-09-24 optimize-16): a cautioned role that now reports how
// many distinct values were read (U22's Apple Gender/Age coverage) — the count
// replaces "check every value", since the panel can finally see the picks.
function valueCount(s) {
  const o = Number(s && s.observed);
  const e = Number(s && s.expected);
  if (s == null || s.observed == null || s.expected == null || !Number.isFinite(o) || !Number.isFinite(e) || e <= 0) return null;
  return { observed: o, expected: e, full: o >= e };
}

function kindWord(s, caution) {
  const cls = stateClass(s);
  if (cls === 'blocked') return 'Not capturable';
  if (s.done === 'empty') return 'Nothing there for this account';
  // A cautioned step's role reports ONE signal for many picks: "read" is what
  // the run knows, "captured" would claim the whole split.
  if (cls === 'satisfied' && caution) {
    const vc = valueCount(s);
    if (vc) return vc.full ? `All ${vc.expected} values read` : `${vc.observed} of ${vc.expected} values read`;
    return 'Read — check every value';
  }
  if (cls === 'satisfied') return 'Captured';
  if (cls === 'capturing') return 'Reading…';
  if (cls === 'partial') {
    const c = countParts(s);
    return c ? `${c.n ? `${c.n} ` : ''}${c.of}` : 'Partly captured';
  }
  return s.required ? 'Not yet' : 'Not yet · optional';
}

function kindMark(cls) {
  if (cls === 'satisfied') return `<span class="wkm">${TICK_SVG}</span>`;
  if (cls === 'capturing') return '<span class="wkm"><i></i></span>';
  return '<span class="wkm"></span>';
}

function renderKind(s, withHint, caution) {
  const cls = stateClass(s);
  let h = `<li class="wk s-${cls}${caution ? ' caution' : ''}" data-role="${escapeHtml(s.role)}">`
    + kindMark(cls)
    + `<span class="wkl">${escapeHtml(cleanLabel(s))}</span>`
    + `<span class="wks">${escapeHtml(kindWord(s, caution))}</span>`;
  if (withHint && cls !== 'satisfied' && s.hint) h += `<span class="wkh">${escapeHtml(s.hint)}</span>`;
  return `${h}</li>`;
}

// ONE PROGRESS MODEL (DESIGN-1.6 §5.8; optimize-16 w2a1, 2026-09-25): the
// required and recommended/needed steps are one numbered sequence, "Step N of
// M" everywhere (the kicker, the section count), with the tier said after it.
// `total` is the length of that main sequence.
function tierWord(step) {
  if (step.needed) return 'needed, older than 14 days';
  if (step.recommended) return 'recommended';
  return null;
}

function renderStep(step, isCurrent, total) {
  const id = escapeHtml(step.id);
  const open = isCurrent || !!openSteps[step.id];
  const tier = tierWord(step);
  const main = step.n != null && (step.required || step.recommended);
  let kicker;
  if (isCurrent) {
    if (main) kicker = `Next · step ${step.n} of ${total}${tier ? ` · ${tier}` : ''}`;
    else kicker = 'Next · optional extra';
  } else if (main) {
    kicker = `Step ${step.n} of ${total}${tier ? ` · ${tier}` : ''}${step.state === 'done' ? ' · done' : ''}`;
  } else {
    kicker = step.state === 'done' ? 'Extra · done' : 'Extra';
  }
  // The caution stands only while the run cannot say how many values were
  // read. Once every cautioned role reports its count, the counts speak.
  const counted = step.caution && step.kinds.length > 0 && step.kinds.every((k) => valueCount(k));
  const allRead = counted && step.kinds.every((k) => valueCount(k).full);
  if (!isCurrent && step.state === 'done' && step.caution && !allRead) {
    const prefix = main ? `Step ${step.n} of ${total}${tier ? ` · ${tier}` : ''}` : 'Extra';
    kicker = `${prefix} · ${counted ? 'some values not read yet' : 'read — check every value was picked'}`;
  }

  const mark = step.state === 'done'
    ? `<span class="wsn">${TICK_SVG}</span>`
    : `<span class="wsn">${escapeHtml(step.n == null ? '+' : String(step.n))}</span>`;
  const head = mark
    + `<span class="wst"><span class="wsk">${escapeHtml(kicker)}</span>`
    + `<span class="wstt">${escapeHtml(step.title)}</span></span>`
    // A done step shows its tick and no fraction (one progress model).
    + (step.state === 'done' ? '' : `<span class="wsc mono">${escapeHtml(`${step.got}/${step.total}`)}</span>`);

  // The current step is always open, so its header is not a toggle: the one
  // "what to do next" can never be collapsed away by a stray click.
  const header = isCurrent
    ? `<div class="wsh">${head}</div>`
    : `<button type="button" class="wsh" data-action="step" data-step="${id}" aria-expanded="${open ? 'true' : 'false'}" aria-controls="ws-body-${id}">${head}${CHEV_SVG}</button>`;

  let body = '';
  if (step.onPage && step.state !== 'done') body += '<div class="wsp">You’re on this page now.</div>';
  if (step.detail) body += `<p class="wsd">${escapeHtml(step.detail)}</p>`;
  // What the step unlocks, or that no screen reads it (walkthrough.js).
  if (step.skip) {
    body += '<p class="wsu skip">Not shown in this version, skip</p>';
  } else if (Array.isArray(step.unlocks) && step.unlocks.length) {
    body += `<p class="wsu">Unlocks: ${step.unlocks.map((u) => `<b>${escapeHtml(u.screen)} › ${escapeHtml(u.section)}</b>`).join(', ')}</p>`;
  }
  if (step.note) body += `<p class="wsnote">${escapeHtml(step.note)}</p>`;
  if (step.caution && !counted) body += `<p class="wscaution">${escapeHtml(step.caution)}</p>`;
  body += `<ul class="wkinds">${step.kinds.map((k) => renderKind(k, step.other, !!step.caution)).join('')}</ul>`;

  return `<li class="ws st-${step.state}${isCurrent ? ' now' : ''}${open ? ' open' : ''}${step.caution ? ' caution' : ''}${step.recommended ? ' tier-recommended' : ''}${step.needed ? ' tier-needed' : ''}" data-step="${id}">`
    + header
    + `<div class="wsb" id="ws-body-${id}"${open ? '' : ' hidden'}>${body}</div>`
    + '</li>';
}

// The finish-state card: what the whole run still needs, or that it is done.
function renderFinish(model, status) {
  if (model.finish === 'empty') {
    return '<div id="gfinish" class="f-empty"><div class="f1">Nothing to collect here</div>'
      + '<div class="f2">This platform reports no checklist for this run.</div></div>';
  }
  if (model.finish === 'missing') {
    const m = model.missing;
    const first = m[0];
    let h = '<div id="gfinish" class="f-missing"><div class="f1">Still missing</div><ul class="fmiss">';
    for (const x of m.slice(0, 4)) {
      h += `<li><span class="fml">${escapeHtml(x.label)}</span>`
        + (x.stepTitle
          ? `<span class="fmw">${escapeHtml(x.stepN == null ? x.stepTitle : `Step ${x.stepN}: ${x.stepTitle}`)}</span>`
          : '')
        + '</li>';
    }
    h += '</ul>';
    if (m.length > 4) h += `<div class="f2">and ${escapeHtml(String(m.length - 4))} more on the list above.</div>`;
    if (status.canImport && first) {
      h += '<div class="f2">You can save what you have now; the rest stays on the list for next time.</div>';
    }
    return `${h}</div>`;
  }
  return '';
}

// ── Completion ceremony (A356) ───────────────────────────────────────────────
// The ceremony card. It carries completion AND — when the run has been written
// — the import outcome, so the panel has one place that says "this is finished"
// instead of a claim in the rail and an unrelated strip by the button.
function importSentence(result) {
  if (!result || result.ok === false) return null;
  if (result.alreadyImported) {
    return 'Already imported — this exact capture landed earlier today. Nothing was duplicated.';
  }
  const n = (result.imported || 0) + (result.updated || 0);
  return `Imported ${n} row${n === 1 ? '' : 's'}${result.skipped ? ` (${result.skipped} unchanged)` : ''}.`;
}

function ceremonyState(status) {
  const imported = status.state === 'imported' && status.importResult && status.importResult.ok !== false;
  return { complete: !!status.complete, imported: !!imported };
}

// 2026-09-24 optimize-16 U13b: plain titles, and the ONE next action in the
// card itself. Closing the capture window does not import (capture-host
// _teardown never calls importCurrentRun), so the ready state says so.
function renderCeremony(status) {
  const st = ceremonyState(status);
  if (!st.complete && !st.imported) return '';
  const cm = (status.completeness && typeof status.completeness === 'object') ? status.completeness : {};
  const deg = !!(status.degraded && status.degraded.is);
  let title;
  if (st.complete && st.imported) title = deg ? 'All done and saved — with caveats' : 'All done and saved';
  else if (st.complete) title = deg ? 'Everything required is captured — with caveats' : 'Everything required is captured';
  else title = deg ? 'Saved — degraded run' : 'Saved what was captured';

  const lines = [];
  if (st.complete && cm.requiredTotal != null) {
    lines.push(`${cm.requiredTotal} of ${cm.requiredTotal} required data kinds captured.`);
  }
  const sentence = st.imported ? importSentence(status.importResult) : null;
  if (sentence) lines.push(sentence);
  if (!st.imported) {
    lines.push('Press Finish & import below to save it. Closing the window without it saves nothing.');
  } else if (!st.complete) {
    lines.push('Some required data is still missing — it stays on the list for the next capture.');
  } else {
    lines.push('You can close this window.');
  }
  if (deg) lines.push('This run saves as DEGRADED — the note above travels with it.');

  return `<div id="gcere"><span class="seal">${SEAL_SVG}</span><div>`
    + `<div class="c1">${escapeHtml(title)}</div>`
    + `<div class="c2">${lines.map((l) => escapeHtml(l)).join('<br>')}</div></div></div>`;
}

// ── Foot (A342 pinned) ───────────────────────────────────────────────────────
function importLabel(status) {
  if (status.importing) return 'Importing…';
  if (status.state === 'imported') return 'Import again';
  if (!status.canImport) return 'Nothing to import yet';
  // A356: a degraded run is still importable — the button says which kind of
  // run the user is about to write, instead of pretending it is a clean one.
  return (status.degraded && status.degraded.is) ? 'Import — degraded run' : 'Finish & import';
}

// A345: the quality counters. They now live in "Run details" — they are
// diagnostics, not a step — but keep their warn tinting and zero-omission.
function renderCounts(status) {
  const counts = status.counts || {};
  const steps = Array.isArray(status.steps) ? status.steps : [];
  const satisfied = steps.filter((s) => stateClass(s) === 'satisfied').length;
  const listed = status.listedTotal != null ? status.listedTotal : steps.length;
  const chips = [`<span class="cchip">roles ${escapeHtml(`${satisfied}/${listed}`)}</span>`];
  if (counts.responses != null) chips.push(`<span class="cchip">responses ${escapeHtml(String(counts.responses))}</span>`);
  if (status.kind === 'pitching' && counts.domReads != null) chips.push(`<span class="cchip">page reads ${escapeHtml(String(counts.domReads))}</span>`);
  if (counts.wsFrames) chips.push(`<span class="cchip">ws frames ${escapeHtml(String(counts.wsFrames))}</span>`);
  if (counts.wsUnclassified) chips.push(`<span class="cchip warn">unclassified ${escapeHtml(String(counts.wsUnclassified))}</span>`);
  if (counts.shaperErrors) chips.push(`<span class="cchip warn">parse errors ${escapeHtml(String(counts.shaperErrors))}</span>`);
  if (counts.wsFrameErrors) chips.push(`<span class="cchip warn">frame errors ${escapeHtml(String(counts.wsFrameErrors))}</span>`);
  return `<div class="counts">${chips.join('')}</div>`;
}

// The pinned progress summary: N of M data kinds, and the required share as a
// bar. Both numbers are counts of live role states — no percent is invented.
function renderTally(model) {
  if (!model || !model.progress.total) return '';
  const p = model.progress;
  const pct = p.requiredTotal ? Math.round((p.requiredCaptured / p.requiredTotal) * 100) : null;
  return '<div class="ftally">'
    + `<div class="ft1"><span class="mono">${escapeHtml(`${p.captured} of ${p.total}`)}</span> data kinds captured`
    + (p.requiredTotal ? ` · <span class="mono">${escapeHtml(`${p.requiredCaptured} of ${p.requiredTotal}`)}</span> required` : '')
    // Walk S (optimize-16, 2026-09-24): recommended never gates canImport/
    // complete, so it is reported plainly alongside required, never merged
    // into it.
    + (p.recommendedTotal ? ` · <span class="mono">${escapeHtml(`${p.recommendedCaptured} of ${p.recommendedTotal}`)}</span> recommended` : '')
    + '</div>'
    + (pct == null ? '' : `<div class="wbar${pct >= 100 ? ' full' : ''}" data-cov="${pct}"><i></i></div>`)
    + '</div>';
}

function renderFoot(status, opts) {
  const imported = status.state === 'imported';
  const importResult = status.importResult;
  // A356: when the ceremony card above already carries the import outcome, the
  // foot does not repeat it. An ERROR is never delegated — it stays next to the
  // button that produced it.
  const ceremonyHasResult = !!(opts && opts.ceremonyHasResult);
  const model = (opts && opts.model) || null;

  let resultHtml = '';
  if (importResult && importResult.ok === false && importResult.error) {
    resultHtml = `<div class="gresult error" role="alert">${escapeHtml(importResult.error)}</div>`;
  } else if (ceremonyHasResult) {
    resultHtml = '';
  } else if (imported && importResult) {
    if (importResult.alreadyImported) {
      resultHtml = '<div class="gresult">Already imported — this exact capture landed earlier today. Nothing was duplicated.</div>';
    } else {
      const n = (importResult.imported || 0) + (importResult.updated || 0);
      resultHtml = `<div class="gresult done">Done — ${escapeHtml(String(n))} rows imported${importResult.skipped ? ` (${escapeHtml(String(importResult.skipped))} unchanged)` : ''}.</div>`;
    }
  }

  // The import button stays gated on canImport (a PERMISSION). canImport never
  // dresses the panel up as COMPLETE (A334/A335): completion is carried by the
  // step ticks, the tally and the ceremony, all read from role states.
  const importDisabled = (status.importing || (!status.canImport && status.state !== 'imported')) ? ' disabled' : '';
  const importTitleAttr = (!status.importing && !status.canImport && status.state !== 'imported')
    ? ' title="Nothing captured yet — browse the platform\'s stats pages first"'
    : '';

  const degClass = (status.degraded && status.degraded.is && status.canImport && !imported) ? ' degraded' : '';
  const buttons = (imported && importResult && !importResult.alreadyImported)
    ? '<button class="fbtn" data-action="close-panel">Close window</button>'
      + `<button class="fbtn quiet" data-action="import"${importTitleAttr}>Import again</button>`
    : `<button class="fbtn${degClass}" data-action="import"${importDisabled}${importTitleAttr}>${escapeHtml(importLabel(status))}</button>`;

  const earlyNote = (status.canImport && !status.complete && !imported)
    ? '<div class="fnote">You can import early — anything captured so far lands; the rest stays on the list.</div>'
    : '';

  return '<div id="gfoot">'
    + renderTally(model)
    + resultHtml
    + buttons
    + earlyNote
    + '<div class="fnote">This window only reads what the page already shows you. It never clicks or submits anything.</div>'
    + '</div>';
}

// ── The rail ─────────────────────────────────────────────────────────────────
// optimize-16 U13b — one clear "what to do next":
//   header (pinned)  platform · "You're on …" (guide-map breadcrumb when the map
//                    proves the page, else the raw path, else "not reported")
//   alerts           pause gate · saved login · degraded banner
//   ceremony         only when complete or saved — the finish state
//   Steps            the required walkthrough, THEN the recommended steps (Walk S,
//                    optimize-16 2026-09-24) — one continuous numbered sequence; the
//                    current step is open, big and highlighted; done steps are
//                    ticked from role states; a recommended step never blocks
//                    Finish & import
//   Still missing    the required data kinds not yet captured, each with the step
//                    that captures it
//   Optional extras  collapsed; steps that are neither required nor recommended,
//                    ticked the same way
//   Not capturable   the blocked shelf (A333), excluded from every count
//   Run details      collapsed; completeness arc, the two claims, every role row
//                    with its Tier-3 disclosure, and the quality counters
//   foot (pinned)    tally + bar (now "N of M required · N of M recommended"),
//                    import result, import / close buttons
// `opts.finish` (the Still-missing card) sits between the required+recommended
// steps and the optional extras, so what the run still needs is read before
// any extra.
function renderSteps(model, opts) {
  const mainSteps = model.requiredSteps.concat(model.recommendedSteps);
  const reqTotal = mainSteps.length; // one progress model: N of M over the main sequence
  let h = '';
  if (mainSteps.length) {
    const mainDone = mainSteps.filter((s) => s.state === 'done').length;
    h += '<section id="gsteps" aria-label="Steps">'
      + `<div class="gsect"><span class="s1">Steps</span><span class="s2">${escapeHtml(`${mainDone} of ${mainSteps.length} done`)}</span></div>`
      + ((opts && opts.lastSkipped) || '')
      + `<ol class="wsteps">${mainSteps.map((s) => renderStep(s, s === model.current, reqTotal)).join('')}</ol>`
      + '</section>';
  }
  h += (opts && opts.finish) || '';
  if (model.extraSteps.length) {
    // The extras section is forced open while a genuine extra (neither
    // required nor recommended — recommended steps live in the main "Steps"
    // list above and are never collapsed) is the current step, so "what to
    // do next" is never inside a closed section.
    const currentIsExtra = !!(model.current && !model.current.required && !model.current.recommended);
    const open = extrasOpen || currentIsExtra;
    const left = model.extrasOpenCount;
    h += `<section id="gextras" class="${open ? 'open' : ''}" aria-label="Optional extras">`
      + (currentIsExtra
        ? '<div class="gsect"><span class="s1">Optional extras</span>'
        : `<button type="button" class="gsect gtoggle" data-action="extras" aria-expanded="${open ? 'true' : 'false'}" aria-controls="gextras-body"><span class="s1">Optional extras</span>`)
      + `<span class="s2">${escapeHtml(left ? `${left} still open` : 'all captured')}</span>`
      + (currentIsExtra ? '</div>' : `${CHEV_SVG}</button>`)
      + `<div id="gextras-body"${open ? '' : ' hidden'}>`
      + '<div class="gnote2">These add depth. Nothing here is needed to finish.</div>'
      + `<ol class="wsteps">${model.extraSteps.map((s) => renderStep(s, s === model.current, reqTotal)).join('')}</ol>`
      + '</div></section>';
  }
  return h;
}

function renderDetails(status, view, blockedRows) {
  const row = rowRenderer(status);
  const listed = view.listed;
  let body = renderProgress(status) + renderClaims(status);
  body += '<div class="gsub">Every data kind, as the run reports it</div>';
  body += listed.length
    ? listed.map(row).join('')
    : '<div class="gnone">This platform has no checklist roles to collect.</div>';
  body += blockedRows || '';
  body += renderCounts(status);
  return `<section id="gdetails" class="${detailsOpen ? 'open' : ''}" aria-label="Run details">`
    + `<button type="button" class="gsect gtoggle" data-action="details" aria-expanded="${detailsOpen ? 'true' : 'false'}" aria-controls="gdetails-body">`
    + '<span class="s1">Run details</span><span class="s2">completeness, every role, counters</span>'
    + `${CHEV_SVG}</button>`
    + `<div id="gdetails-body"${detailsOpen ? '' : ' hidden'}>${body}</div>`
    + '</section>';
}

// "Last time you skipped: Gender, Age (Sep 21)" (DESIGN-1.6 §5.8). Read from
// `status.lastSkipped` = { roles: [...], day: 'YYYY-MM-DD' } when the capture
// session sends it (feature-detected); the words come from walkthrough.js
// CAPTURE_ROLE_WORDS, never a role id.
const MONTHS3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function shortDay(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ''));
  return m ? `${MONTHS3[Number(m[2]) - 1]} ${Number(m[3])}` : '';
}
function roleWordsFor(platform) {
  const w = (typeof window !== 'undefined' && window.CAPTURE_ROLE_WORDS) || null;
  return (w && platform && w[platform]) || {};
}
function renderLastSkipped(status) {
  const ls = status && status.lastSkipped;
  if (!ls || !Array.isArray(ls.roles) || !ls.roles.length) return '';
  const words = roleWordsFor(status.platform);
  const list = [];
  for (const r of ls.roles) {
    const w = words[r];
    if (!w) continue;
    const cap = w.charAt(0).toUpperCase() + w.slice(1);
    if (!list.includes(cap)) list.push(cap);
  }
  if (!list.length) return '';
  const day = shortDay(ls.day);
  return `<p class="glast" title="${escapeHtml(list.join(', '))}">Last time you skipped: ${escapeHtml(list.join(', '))}${day ? ` (${escapeHtml(day)})` : ''}</p>`;
}

// The "Next capture" card after import (DESIGN-1.6 §5.8). Read from
// `status.nextCapture` = { gesture, artist, reason } when the session sends it
// (feature-detected; the queue read model is its source). Absent: no card.
function renderNextCapture(status) {
  const n = status && status.nextCapture;
  const imported = status && status.state === 'imported' && status.importResult && status.importResult.ok !== false;
  if (!imported || !n || !n.gesture) return '';
  return '<div id="gnext"><div class="n1">Next capture</div>'
    + `<div class="n2">${escapeHtml(n.gesture)}</div>`
    + ((n.artist || n.reason) ? `<div class="n3">${escapeHtml([n.artist, n.reason].filter(Boolean).join(' · '))}</div>` : '')
    + '</div>';
}

function renderSkeleton(status) {
  const creds = status.creds || {};
  const view = groupView(status, guideMap());
  const model = buildWalkthrough(status, walkthroughDefs(), view.here);
  const row = rowRenderer(status);

  let scroll = '';
  scroll += renderPause(status);
  scroll += renderCreds(creds);
  scroll += renderDegraded(status);

  const ceremony = renderCeremony(status);
  scroll += ceremony;
  scroll += renderNextCapture(status);
  scroll += renderSteps(model, { finish: ceremony ? '' : renderFinish(model, status), lastSkipped: renderLastSkipped(status) });

  // A333: blocked roles are not unchecked optional rows. They get their own
  // short shelf, excluded from every count on purpose; their BLOCKED rows with
  // the census reason sit under Run details.
  if (model.blocked.length) {
    scroll += '<div id="gblock"><div class="gsect"><span class="s1">Not capturable</span>'
      + '<span class="s2">excluded from completeness</span></div>'
      + '<div class="bnote">No page serves these, so there is nothing to do for them. They never count against the run.</div>'
      + `<ul class="wkinds">${model.blocked.map((k) => renderKind(k, false)).join('')}</ul>`
      + '</div>';
  }

  scroll += renderDetails(status, view, model.blocked.map(row).join(''));

  // Diagnostic affordance (A343): quiet, below the checklist, no emoji, never
  // the panel's most prominent control.
  if (status.diag) {
    scroll += '<div class="gdiag">'
      + `<button class="cbtn" data-action="screenshot">Save this view (${escapeHtml(String(status.diagShots || 0))} saved)</button>`
      + `<div class="dnote">Discovery mode — saves the page exactly as shown, tagged with its URL, under discovery-captures/${escapeHtml(status.platform || '')}/.</div>`
      + '</div>';
  }

  const cst = ceremonyState(status);
  return renderHead(status, view.here)
    + `<div id="gscroll">${scroll}</div>`
    + renderFoot(status, { ceremonyHasResult: !!ceremony && cst.imported, model });
}

// A341: the typed-absent / boot rail. Structurally identical to panel.html's
// static first paint so the two cannot drift.
function renderBoot() {
  return '<div id="ghead">'
    + '<div class="gh1"><span class="gtitle">Capture panel</span><span class="kicker">connecting</span></div>'
    + '<div class="gcrumb absent"><span class="cdot"></span><b>waiting for the page</b></div>'
    + '</div>'
    + '<div id="gscroll">'
    + '<div class="gwait">Waiting for the capture session. Your steps appear here as soon as it reports in.</div>'
    + '<div class="gskel">'
    + '<div class="skrow"><span class="skring"></span><span class="skcol"><span class="sk tall"></span><span class="sk"></span></span></div>'
    + '<div class="skrow"><span class="skring"></span><span class="skcol"><span class="sk tall"></span><span class="sk"></span></span></div>'
    + '<div class="skrow"><span class="skring"></span><span class="skcol"><span class="sk tall"></span><span class="sk"></span></span></div>'
    + '</div></div>'
    + '<div id="gfoot">'
    + '<button class="fbtn" disabled>Nothing to import yet</button>'
    + '<div class="fnote">This window only reads what the page already shows you. It never clicks or submits anything.</div>'
    + '</div>';
}

// ── Structural key ───────────────────────────────────────────────────────────
// Numbers are NOT in the key: observed/expected/coverage move through patch(),
// so a run that is merely accumulating rows keeps its scroll position and its
// meter transitions. Anything that changes the SHAPE rebuilds — including every
// role STATE, which is what moves a step from todo to done.
function structureKey(status) {
  if (!status) return 'null';
  const steps = Array.isArray(status.steps) ? status.steps : [];
  const creds = status.creds || {};
  return JSON.stringify([
    status.state,
    status.kind,
    status.platform,
    status.platformLabel,
    status.pageToken || '',
    // Panel-local view state: a disclosure or a section opening IS a structure
    // change, so it rebuilds rather than trying to patch new nodes in.
    openDetail || '',
    Object.keys(openSteps).filter((k) => openSteps[k]).sort().join(','),
    extrasOpen,
    detailsOpen,
    // The degraded banner's shape (its reason list), not its counters.
    (status.degraded && status.degraded.is && Array.isArray(status.degraded.reasons))
      ? status.degraded.reasons.join(',') : '',
    steps.map((s) => [
      s.role,
      stateClass(s),
      s.required ? 1 : 0,
      s.blocked || '',
      s.source || '',
      s.done === 'empty' ? 1 : 0,
      hasMeter(s) ? 1 : 0,
      !!s.unknownDenominator,
      (s.satisfy && Array.isArray(s.satisfy.parts)) ? s.satisfy.parts.join(',') : '',
      s.hint || '',
    ].join('|')),
    creds.offerPending ? 'offer' : (creds.saved ? 'saved' : 'none'),
    !!creds.autofillReady,
    creds.username || '',
    creds.unreadable || '',
    creds.sharedUsername || '',
    !!creds.sharedAutofillReady,
    !!creds.armed,
    creds.saveError || '',
    creds.available === true ? 1 : (creds.available === false ? 0 : -1),
    !!status.importing,
    !!status.canImport,
    !!status.complete,
    !!status.importResult,
    !!status.diag,
    status.diagShots || 0,
    !!status.paused,
    status.pauseReason || '',
    status.targetArtist || '',
    status.mismatchArtist || '',
    Array.isArray(status.steps) && status.completeness ? 'cm' : 'no-cm',
  ]);
}

// ── CSSOM pass (CSP: no inline style attributes) ─────────────────────────────
function applyGeometry(root, status) {
  // Row stagger index.
  const rows = root.querySelectorAll('.grow[data-i]');
  for (const row of rows) row.style.setProperty('--i', row.getAttribute('data-i'));

  // Meter widths.
  const meters = root.querySelectorAll('.meter[data-cov], .wbar[data-cov]');
  for (const meter of meters) {
    const fill = meter.querySelector('i');
    if (fill) fill.style.width = `${meter.getAttribute('data-cov')}%`;
  }

  // A356: an import the user cannot see is an import the panel failed to
  // report, so the FIRST time the ceremony appears it is brought into view
  // (it sits above the steps now, but the user may have scrolled). No smooth
  // scroll: this is a correction, not an animation.
  const cere = root.querySelector('#gcere');
  if (cere && !ceremonyShown) {
    window.requestAnimationFrame(() => {
      try { cere.scrollIntoView({ block: 'nearest' }); } catch (_) { /* non-fatal */ }
    });
  }
  ceremonyShown = !!cere;

  // Arc: a freshly inserted node cannot transition from its own initial value,
  // so the target offset is applied on the NEXT frame (mockup capture-panel
  // .html:2329-2331).
  const arc = root.querySelector('#arcfg');
  if (arc && status) {
    const cm = (status.completeness && typeof status.completeness === 'object') ? status.completeness : {};
    const reported = Number.isFinite(Number(cm.percent)) && cm.requiredTotal != null;
    const pct = reported ? Math.max(0, Math.min(100, Number(cm.percent))) / 100 : 0;
    const off = ARC_C * (1 - pct);
    window.requestAnimationFrame(() => { arc.setAttribute('stroke-dashoffset', String(off)); });
    prevArcOffset = off;
  }
}

// ── Targeted patch ───────────────────────────────────────────────────────────
function patch(root, status) {
  const cm = (status.completeness && typeof status.completeness === 'object') ? status.completeness : {};
  const reported = Number.isFinite(Number(cm.percent)) && cm.requiredTotal != null;

  const arcPct = root.querySelector('[data-ref="arcpct"]');
  if (arcPct) arcPct.textContent = reported ? `${Math.round(Number(cm.percent))}%` : '—';

  const steps = Array.isArray(status.steps) ? status.steps : [];
  for (const s of steps) {
    const esc = window.CSS && window.CSS.escape ? window.CSS.escape(s.role) : s.role;
    // The walkthrough's data-kind line moves its count ("3 of 73") in place.
    for (const line of root.querySelectorAll(`.wk[data-role="${esc}"] .wks`)) {
      const li = line.parentNode;
      line.textContent = kindWord(s, !!(li && li.classList && li.classList.contains('caution')));
    }
    // A role row in Run details — every instance is patched.
    const sel = `.grow[data-role="${esc}"]`;
    for (const row of root.querySelectorAll(sel)) {
      const c = countParts(s);
      const countEl = row.querySelector('.gcount');
      if (countEl && c) {
        countEl.textContent = '';
        if (c.n) countEl.appendChild(document.createTextNode(`${c.n} `));
        const of = document.createElement('span');
        of.className = 'of';
        of.textContent = c.of;
        countEl.appendChild(of);
      }
      const meter = row.querySelector('.meter[data-cov]');
      if (meter) {
        const pct = coveragePct(s);
        meter.setAttribute('data-cov', String(pct));
        meter.classList.toggle('full', pct >= 100);
        const fill = meter.querySelector('i');
        if (fill) fill.style.width = `${pct}%`;
      }
    }
  }

  const importBtn = root.querySelector('button[data-action="import"]');
  if (importBtn) {
    importBtn.textContent = importLabel(status);
    importBtn.disabled = !!status.importing || (!status.canImport && status.state !== 'imported');
    if (!status.importing && !status.canImport && status.state !== 'imported') {
      importBtn.title = "Nothing captured yet — browse the platform's stats pages first";
    } else {
      importBtn.removeAttribute('title');
    }
  }

  const countsRow = root.querySelector('#gdetails .counts');
  if (countsRow) countsRow.outerHTML = renderCounts(status);
}

// ── Render ───────────────────────────────────────────────────────────────────
function render(status) {
  const root = document.getElementById('root');
  if (!root) return;
  lastStatus = status || null;

  if (!status) {
    lastStructureKey = null;
    prevArcOffset = null;
    prevStates = new Map();
    ceremonyShown = false;
    root.innerHTML = renderBoot();
    return;
  }

  // One-shot "fresh" pop for roles that JUST became satisfied. Derived from the
  // previous push, never from a timer — the tick is driven by data arriving.
  const steps = Array.isArray(status.steps) ? status.steps : [];
  freshRoles = new Set();
  const nextStates = new Map();
  for (const s of steps) {
    const cls = stateClass(s);
    nextStates.set(s.role, cls);
    const before = prevStates.get(s.role);
    if (cls === 'satisfied' && before != null && before !== 'satisfied') freshRoles.add(s.role);
  }
  prevStates = nextStates;

  const key = structureKey(status);
  if (key !== lastStructureKey) {
    const scroller = root.querySelector('#gscroll');
    const scrollTop = scroller ? scroller.scrollTop : 0;
    root.innerHTML = renderSkeleton(status);
    const next = root.querySelector('#gscroll');
    if (next) next.scrollTop = scrollTop;
    lastStructureKey = key;
    applyGeometry(root, status);
    // When the run moves the owner on to a NEW current step (the last one was
    // just ticked by a live role state), bring it into view. Only on a change,
    // so reading ahead in the list is never yanked back.
    const now = root.querySelector('.ws.now');
    const nowId = now ? now.getAttribute('data-step') : null;
    if (now && nowId !== lastCurrentStep && lastCurrentStep !== undefined) {
      window.requestAnimationFrame(() => {
        try { now.scrollIntoView({ block: 'nearest' }); } catch (_) { /* non-fatal */ }
      });
    }
    lastCurrentStep = nowId;
  }
  patch(root, status);
}

// ── Delegated actions — house pattern ────────────────────────────────────────
function cssEscape(value) {
  const v = String(value == null ? '' : value);
  try {
    if (typeof window !== 'undefined' && window.CSS && window.CSS.escape) return window.CSS.escape(v);
  } catch (_) { /* fall through */ }
  return v;
}

// A re-render replaces the node the user was standing on, so focus is put back
// on its replacement. Without this, opening a disclosure with the keyboard
// dumps focus on <body> and the checklist becomes unnavigable.
function refocus(selector) {
  try {
    const el = document.querySelector(selector);
    if (el && typeof el.focus === 'function') el.focus();
  } catch (_) { /* non-fatal */ }
}

// A337: the Run-details rows are ARIA buttons on <div>s, so Enter/Space are
// OURS to implement — the browser only gives them free on real <button>s (the
// step, extras and details toggles are real buttons).
function onKeyDown(e) {
  if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
  const el = e.target instanceof Element ? e.target.closest('[data-action]') : null;
  if (!el) return;
  const action = el.getAttribute('data-action');
  if (action !== 'detail') return; // real <button>s keep the browser's behaviour
  e.preventDefault();
  onClick({ target: el });
}

function onClick(e) {
  const target = e.target instanceof Element ? e.target.closest('[data-action]') : null;
  if (!target) return;
  const action = target.getAttribute('data-action');

  // A354/A337 — Tier-3 disclosure. Panel-local, never a bridge command, and
  // focus is restored to the row so keyboard use does not lose its place.
  if (action === 'detail') {
    const role = target.getAttribute('data-role');
    openDetail = (openDetail === role) ? null : role;
    lastStructureKey = null;
    render(lastStatus);
    refocus(`.grow[data-role="${cssEscape(role)}"]`);
    return;
  }

  // Walkthrough step disclosure. Panel-local; focus returns to the toggle.
  if (action === 'step') {
    const id = target.getAttribute('data-step');
    if (id) openSteps[id] = !openSteps[id];
    lastStructureKey = null;
    render(lastStatus);
    refocus(`.wsh[data-step="${cssEscape(id)}"]`);
    return;
  }

  // The two collapsible sections.
  if (action === 'extras' || action === 'details') {
    if (action === 'extras') extrasOpen = !extrasOpen;
    else detailsOpen = !detailsOpen;
    lastStructureKey = null;
    render(lastStatus);
    refocus(`[data-action="${action}"]`);
    return;
  }

  if (!window.capturePanel) return;
  if (action === 'import') window.capturePanel.importNow();
  else if (action === 'screenshot') window.capturePanel.screenshot();
  else if (action === 'close-panel') window.capturePanel.closePanel();
  else if (action === 'autofill') window.capturePanel.autofill();
  else if (action === 'autofill-shared') window.capturePanel.autofillShared();
  else if (action === 'creds-arm') window.capturePanel.credsArm();
  else if (action === 'creds-save') window.capturePanel.credsSave();
  else if (action === 'creds-dismiss') window.capturePanel.credsDismiss();
  else if (action === 'creds-forget') window.capturePanel.credsForget();
  else if (action === 'resume') window.capturePanel.resume();
}

// ── Theme (audit A347) ───────────────────────────────────────────────────────
// The panel owns the Signal palette (panel.css). The app's theme push uses a
// DIFFERENT token vocabulary whose values are the app's own ladder; applying it
// wholesale is what made this window read as a different product. So the push
// is consumed for exactly one decision — light or dark — read off the pushed
// background/text lightness. Widening the push allowlist to the Signal token
// names is an owner/contract decision outside this unit's lane.
function lightnessOf(value) {
  const v = String(value || '').trim();
  let m = /oklch\(\s*([\d.]+)%/i.exec(v);
  if (m) return Number(m[1]) / 100;
  m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  if (m) {
    const hex = m[1].length === 3 ? m[1].replace(/(.)/g, '$1$1') : m[1];
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(v);
  if (m) {
    return (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255;
  }
  return null;
}

function applyThemeMode(vars) {
  const bg = vars && (vars['--bg'] || vars['--surface']);
  const l = lightnessOf(bg);
  if (l == null) return; // unparseable → leave the OS preference in charge
  document.documentElement.setAttribute('data-theme', l < 0.5 ? 'dark' : 'light');
}

// ── Bootstrap ────────────────────────────────────────────────────────────────
// Guarded on `document` so the source can also be evaluated in a bare vm
// context by the unit suite. In the panel document `document` always exists,
// so this is the real entry point.
if (typeof document !== 'undefined') {
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeyDown);

  if (typeof window !== 'undefined' && window.capturePanel) {
    if (typeof window.capturePanel.onTheme === 'function') {
      window.capturePanel.onTheme((vars) => {
        try { applyThemeMode(vars); } catch (_) { /* keep the OS preference */ }
      });
    }
    window.capturePanel.onStatus((status) => { render(status); });
    window.capturePanel.ready();
  } else {
    render(null);
  }
}

// TEST SEAM: none. This file must contain no CommonJS export marker — the
// renderer no-Node-access guard (tests/renderer-social-xss.test.js) forbids it
// in every renderer/social file, and the capture panel is no exception. The
// unit suite evaluates this source in a node:vm context with an epilogue that
// captures the pure view-model + markup builders, so nothing test-only ships.
