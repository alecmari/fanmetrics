// renderer/social/core/nav-index.js — W-INT-5 (docs/v5-redesign/
// INTERACTION-SPEC.md §2 VERB 5 NAVIGATE, §7 W-INT-5). The command palette's
// in-memory search index.
//
// WHY A MODULE (mirrors core/drill-stack.js / core/compare-set.js's rationale
// verbatim): the index is a pure data transform a test must be able to
// exercise without booting Electron or a DOM. No fetch, ever — G6 (full-
// catalog fuzzy search across UN-loaded entities) is explicitly deferred to
// Phase 5 (spec §6/§7); this module only indexes what is ALREADY in memory:
//   - every registered route (layout/shell.js's NAV_ITEMS, minus section
//     dividers) — "Go to Music"
//   - the four other verbs BY NAME, so the palette teaches itself (spec §4.4:
//     "the palette teaches its own shortcuts") — "Inspect", "Drill", "Compare
//     last two releases" reads as a hint, not a literal executable action in
//     v1 (the palette can't know WHICH datum to inspect without one already
//     focused/hovered — see command-palette.js's own handling), so verb
//     entries execute the closest DISCOVERABLE thing: opening the `?`
//     cheat-sheet for INSPECT/DRILL/SCOPE (which need a live datum), and the
//     real Shift+C tray-open for COMPARE (which doesn't).
//   - already-loaded entities from state: Music releases (state.discography
//     .releases) and Content posts (state.contentUniverse.posts).
//
// H-2 fix (cold-audit finding) — buildPostEntries(), added alongside
// buildReleaseEntries(). SAME "no fetch" posture: it reads
// state.contentUniverse, the Content chassis's own already-loaded VM
// (populated once the reader has visited Content this session — honestly
// empty otherwise, exactly like a not-yet-visited Music leaving
// buildReleaseEntries() at 0). It does not widen G6 (full-catalog search
// across UN-loaded entities stays deferred to Phase 5); it closes the gap the
// audit actually reproduced — a post already open on screen, behind the
// palette, that ⌘K reported no match for — which is a post that WAS already
// in memory the whole time.
//
// S9 · U1 (excision): the fourth entry kind — Explore SAVED VIEWS, read from
// the `sa_explore_views` localStorage key — is DELETED, along with
// `loadSavedViewsForIndex()` and `buildSavedViewEntries()`. Saved views are
// ruled superseded by SQLite investigations (migration 047) in
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3, and their WRITER
// (Explore's `explore-save-confirm`) is gone with the series builder. An
// entry that can only ever open a builder that no longer renders is a lying
// control, so the door closes with the room — it is not left pointing at it.
//
// Pure data-in, data-out — no DOM, no `window.api.*`, and now no localStorage
// either. Callers (command-palette.js) own fuzzy-matching the built list
// against the live query string.

import { NAV_ITEMS, sidebarDestinations } from '../layout/shell.js';
import { JOURNAL_ENABLED } from '../screens/journal/flag.js';
// U1.1 (audit F-17): the generation filter's source of truth. Imported, never
// re-declared — a second literal list here is exactly the drift this unit
// exists to prevent. router/index.js does not import this module, so there is
// no cycle.
import { RETIRED_ROUTES } from '../router/index.js';
import { SETTINGS_SECTION_IDS, SETTINGS_SECTION_LABELS, SETTINGS_ALIASES } from '../screens/settings/rail.js';
// 2026-09-27 optimize-16 cmdk: the ⌘K query parser/scorer (cmdkSearch below).
import {
  parseQuery, scoreAnswer, matchTitle, tokenMatches, ANSWER_THRESHOLD, THING_THRESHOLD, norm,
} from './query-parse.js';

// The four OTHER verbs, taught by name (spec §4.4 + the keyboard map table,
// §2 V5). Kept as a small literal here (not re-derived from app.js's keydown
// block, which isn't an importable data source) — mirrors compare-ref.js's
// own "duplicated by design, hand-kept-in-sync" posture for small,
// rarely-changing classifier lists.
export const VERB_ENTRIES = [
  {
    kind: 'verb', id: 'verb-inspect', label: 'Inspect', keys: 'i',
    hint: 'Pin the Lens on the datum you’re hovering or focused on.',
  },
  {
    kind: 'verb', id: 'verb-drill', label: 'Drill', keys: '→ / ]',
    hint: 'Descend into the focused aggregate’s constituents.',
  },
  {
    kind: 'verb', id: 'verb-compare', label: 'Compare', keys: 'c / Shift+C',
    hint: 'Pin the focused entity, or open the Compare Tray.',
  },
  {
    kind: 'verb', id: 'verb-scope', label: 'Scope', keys: '[ / ] / g',
    hint: 'Page the local time window, or jump to a date.',
  },
];

// ── Command entries (unit 9) ────────────────────────────────────────────────
// Shell affordances that are NOT routes and NOT verbs: they open or enter a
// shell-level surface. They live in the palette because the palette teaches
// its own surfaces (spec §4.4, Q26) — and, for the Journal, because U9-R2
// deliberately mints NO new global keyboard shortcut this run (⌘J is free,
// but minting a shortcut is a palette/cheat-sheet contract change → Q-U9-1),
// so ⌘K is the ONLY keyboard route to the panel.
//
// Kept as a small literal for the same reason VERB_ENTRIES is: it is a short,
// rarely-changing list, and deriving it from a registry the palette does not
// otherwise consult would buy nothing. Execution branches live in
// components/command-palette.js's _executeEntry, beside the verb branches.
export const COMMAND_ENTRIES = [
  {
    kind: 'command', id: 'cmd-journal-open', label: 'Open journal',
    // COLD-USABILITY SEND-BACK ITEM 5 (owner audit, 2026-08-27, M-6): the
    // panel itself already states its own honesty plainly the moment it
    // opens ("The Journal has no store yet…", journal/adapter.js) — it is
    // not broken, it opens, focuses and closes correctly, and every one of
    // its a11y/overlay-modality tests stays green. What was missing was
    // discoverability BEFORE the click: a search result offering only "Shell
    // · docked panel" gives no signal that the destination is, in this
    // build, permanently empty — so a search sends a reader through a real
    // door into a room with nothing in it and no warning on the handle. The
    // sublabel now says so up front; the door itself is unchanged.
    // 2026-09-25 optimize-16 w1d: the Journal has its store (migration 058),
    // so the "no store yet" warning is no longer true.
    sublabel: 'Journal · notes and tasks on this Mac', iconName: 'file',
  },
  // ── REPORT (live-QA send-back: export was unreachable; retargeted by
  // S9-EXPLORE-REDESIGN.md §2.5b — the legacy Export workbench is retired and
  // this door now opens Explore › Report) ───────────────────────────────────
  // A COMMAND entry, not a route entry, even though it navigates: route
  // entries are DERIVED from NAV_ITEMS (buildRouteEntries below), and Explore
  // Report deliberately holds no SEPARATE nav seat of its own — it is a
  // segment inside the existing Explore tab, not a sixth island. The Journal
  // sits in this list for the mirror-image reason (a shell zone that is not a
  // route at all), so the shape is already established.
  //
  // Unlike the Journal's, this entry carries a `route` (and a `seg` naming
  // the Explore SEGMENT to land on) and the executor's command branch
  // navigates on it through the SAME navigateTo() a route entry uses
  // (components/command-palette.js) — the palette stays "a keyboard
  // front-door to the existing grammar, not a parallel path".
  //
  // It is honest for the same reason F-41 removed "Present report": typing its
  // name opens the thing it names. The Report segment is registered
  // (screens/explore/report/**) and its compose/download path is live.
  {
    kind: 'command', id: 'cmd-export-open', label: 'Open report',
    sublabel: 'Compose · export', iconName: 'download', route: 'explore', seg: 'report',
  },
  // U16 (2026-09-24 optimize-16): Compare has no sidebar row of its own (the
  // orchestrator's IA ruling folds it into Ask), so its keyboard door is this
  // entry — the same route + seg mechanism "Open report" uses.
  {
    kind: 'command', id: 'cmd-compare-open', label: 'Compare…',
    sublabel: 'Ask · compare', iconName: 'compare', route: 'explore', seg: 'compare',
  },
  // 2026-09-27 optimize-16 nav (owner-approved): Ask retires from the
  // SIDEBAR (buildSidebarRouteEntries below mirrors SIDEBAR_TREE row for
  // row, so it no longer carries an "Ask" row) but stays reachable through
  // ⌘K — the exact Journal/Compare precedent above: a real destination with
  // no sidebar seat gets a command entry instead of a route entry.
  {
    kind: 'command', id: 'cmd-ask-open', label: 'Ask',
    sublabel: 'Explore · ask about your own numbers', iconName: 'message-square', route: 'explore', seg: 'investigations',
  },
  // 2026-09-27 optimize-16 nav: Roster retires from the sidebar (decision:
  // "the 2 step navigation… feel free to reorganize") but the route itself
  // is UNCHANGED and stays reachable — Today's "All artists (Roster)" link
  // (layout/shell.js's renderWorkspaceCapsule) and this ⌘K door, the same
  // shape Ask's door above takes.
  {
    kind: 'command', id: 'cmd-roster-open', label: 'Roster',
    sublabel: 'All artists', iconName: 'users', route: 'roster',
  },
  // 2026-09-27 optimize-16 sidebar (owner-approved second pass): Pitching
  // folds back into Releases and loses its own sidebar row, the same
  // no-seat-but-reachable shape Roster's door above takes. The route
  // (music, section 'pitching') and its handlers are unchanged — Releases'
  // "Pitching log ›" link and each release page's Placements card link
  // dispatch the exact same visit this command does.
  {
    kind: 'command', id: 'cmd-pitching-open', label: 'Pitching',
    sublabel: 'Music · pitching log', iconName: 'send', route: 'music', section: 'pitching',
  },
  // 2026-09-25 optimize-16 w2b2 (u28): PRESENT IS BACK, and honest this time.
  // Meeting Mode presented a report nobody could compose; Present composes
  // the Weekly document itself (screens/present/**, the 'present' route), so
  // typing its name does the thing it names. It lands through the same
  // navigateTo() as every other command entry that carries a route.
  {
    kind: 'command', id: 'cmd-present', label: 'Present this week',
    sublabel: 'Weekly sweep · full screen', iconName: 'play', route: 'present',
  },
  // (History, kept.) AUDIT F-41 · "Present report" is NOT indexed. The command entered Meeting
  // Mode, a full-viewport presentation layer over a REPORT — and this build
  // has no report source to present: the surface that produced one retired
  // with the Export rail. A ⌘K entry is a promise that typing its name does
  // the thing it names, so an entry whose layer opens onto nothing is the
  // dead affordance the palette must never carry. Meeting Mode itself was
  // later retired into Present (the 'cmd-present' entry above), and its
  // screens/meeting/** layer was deleted.
];

// Route entries — every NAV_ITEMS entry that is a real route (section
// dividers carry no `route` key and are skipped).
//
// U1.1 (audit F-17) SUPERSEDES the former "managerOnly items are included
// unconditionally / the palette is a power-user surface" rule. That reasoning
// held only while every indexed route was one the current user could actually
// USE. It stopped holding the moment the nav array carried entries gated on
// ROLE (`adminOnly`) and on GENERATION (retired routes): a member typing
// "admin" got "Go to Admin" offered to them, and — before this unit deleted
// the entries — "Go to Data" would still have been offered to everyone after
// the chassis was retired. Both are the same defect: the palette advertising a
// destination the click cannot honour.
//
// So the filter is now FOUR rules, applied in this order:
//   1. skip dividers (no `route` key)
//   2. skip RETIRED_ROUTES (GENERATION) — belt-and-braces behind the NAV_ITEMS
//      deletions, so re-adding an entry by hand cannot silently re-open a
//      palette doorway onto a retired screen
//   3. skip `adminOnly` unless workspaceRole === 'admin' (ROLE)
//   4. skip `managerOnly` unless profileModeId === 'manager' (MODE)
//
// The widening is ADDITIVE: both new options live in a destructured second
// parameter with defaults matching the app's own pre-boot fallbacks
// ('admin' / 'artist' — the same defaults layout/shell.js's renderShell and
// screens/admin/index.js already use), so `buildRouteEntries()` and
// `buildRouteEntries(items)` keep their exact prior behavior for every
// non-retired, non-adminOnly entry. Nav-hiding is UX honesty, never a security
// boundary — the Admin screen's own dual guard and the backend's
// _requireAdminOrForbidden remain the real one.
export function buildRouteEntries(navItems = NAV_ITEMS, { workspaceRole = 'admin', profileModeId = 'artist', collectRole = 'writer' } = {}) {
  // U16 (2026-09-24 optimize-16): with the REAL route registry, the "Go to"
  // list mirrors the SIDEBAR row for row, in draw order (layout/shell.js
  // SIDEBAR_TREE + footer) — so Music's modes, Audience, Ask and Reports are
  // one keystroke-search away exactly as they are one click away. A caller
  // passing its own navItems (tests, doubles) keeps the plain mapping below.
  if (navItems === NAV_ITEMS) return buildSidebarRouteEntries({ profileModeId, collectRole });
  return (Array.isArray(navItems) ? navItems : [])
    .filter((item) => item && item.route)
    .filter((item) => !RETIRED_ROUTES.has(item.route))
    .filter((item) => !(item.adminOnly && workspaceRole !== 'admin'))
    .filter((item) => !(item.managerOnly && profileModeId !== 'manager'))
    // optimize-16 item 68: the five primary tabs lead the empty-query list, in
    // tab-bar order; mode-gated and menu routes (Roster, Settings…) follow.
    // NAV_ITEMS lists Roster first, so it headed the palette for managers.
    .map((item, i) => ({ item, i, rank: item.placement === 'primary' ? 0 : 1 }))
    .sort((a, b) => (a.rank - b.rank) || (a.i - b.i))
    .map(({ item }) => item)
    .map((item) => ({
      kind: 'route',
      id: `route-${item.route}`,
      label: `Go to ${item.label}`,
      route: item.route,
      iconName: item.iconName || null,
    }));
}

// U16: the sidebar-mirrored "Go to" rows. Every row names a registered route
// (the same RETIRED_ROUTES / managerOnly gates as above apply), plus the
// section/seg seed the palette executor writes (components/command-palette.js).
// A child row reads "Go to Pitching › Playlists" so a search for either word
// finds it; every music-route row carries "Music" in its sublabel (2026-09-27
// optimize-16 nav: the Music parent relabelled to "Releases" and Pitching
// promoted to its own row, so "music" is no longer a substring of either
// label — the old word still has to find them, same posture Explore's
// sublabel already gives Ask/Reports/Audience for "explore").
export function buildSidebarRouteEntries({ profileModeId = 'artist', collectRole = 'writer' } = {}) {
  // No sidebar row is adminOnly, so the ROLE rule has nothing to filter here.
  return sidebarDestinations({ profileModeId, collectRole })
    .filter((d) => d && d.route && !RETIRED_ROUTES.has(d.route))
    .map((d) => ({
      kind: 'route',
      // `route-<route>` for a route's own row (the ids every existing caller
      // keys on); a sub-destination is namespaced UNDER its route, so a row
      // named after a retired route id ("audience") can never look like an
      // entry for that retired route.
      id: d.id === d.route || d.id.startsWith(`${d.route}-`) ? `route-${d.id}` : `route-${d.route}-${d.id}`,
      label: `Go to ${d.parentLabel ? `${d.parentLabel} › ` : ''}${d.label}`,
      route: d.route,
      iconName: d.iconName || null,
      ...(d.route === 'explore' ? { sublabel: 'Explore' } : {}),
      ...(d.route === 'music' ? { sublabel: 'Music' } : {}),
      // A parent row is a plain route visit (the screen's own default); only
      // CHILD rows and Explore's promoted seats carry a seed.
      ...(d.seg ? { seg: d.seg } : {}),
      ...(d.parentLabel && d.section ? { section: d.section } : {}),
    }));
}

// Music release entities — from state.discography.releases (already loaded
// whenever the user has visited Music this session; empty when they haven't —
// honest, not a fetch). Sub-releases (EP members) are included so a track
// grouped under an EP is just as reachable as the EP itself.
export function buildReleaseEntries(discography) {
  const releases = (discography && Array.isArray(discography.releases)) ? discography.releases : [];
  const out = [];
  for (const r of releases) {
    if (!r || !r.id) continue;
    out.push({
      kind: 'release', id: `release-${r.id}`, label: r.title || 'Untitled release',
      releaseId: r.id, sublabel: 'Music · release',
    });
    if (Array.isArray(r.members)) {
      for (const m of r.members) {
        if (!m || !m.id) continue;
        out.push({
          kind: 'release', id: `release-${m.id}`, label: m.title || 'Untitled track',
          releaseId: m.id, sublabel: `Music · track on ${r.title || 'release'}`,
        });
      }
    }
  }
  return out;
}

// Content post entities — from state.contentUniverse.posts (Content's own
// already-loaded VM; adapters/content-adapter.js's `_toPost`). `id` is the
// UNIVERSE index the chassis's own `pick` action addresses (u31-content-
// posts-view's own rule: never the database id) — carried as `postId` so the
// executor can seed `ctx.contentSel` with exactly what posts.js already
// reads. Capped: a workspace with a thousand-plus posts should not hand the
// fuzzy filter a thousand-plus label strings to score on every keystroke, and
// the newest posts (the ones a reader is most likely typing about) are first
// in `vm.posts` (content-adapter.js orders newest-first), so a cap keeps the
// EARLIEST-indexed, most-likely-relevant slice rather than an arbitrary one.
const POST_INDEX_CAP = 300;
export function buildPostEntries(contentUniverse) {
  const posts = (contentUniverse && Array.isArray(contentUniverse.posts)) ? contentUniverse.posts : [];
  const out = [];
  for (const p of posts) {
    if (!p || p.id == null) continue;
    const caption = String(p.caption || '').trim();
    const snippet = caption
      ? (caption.length > 60 ? `${caption.slice(0, 60)}…` : caption)
      : 'No caption';
    const platform = p.platformLabel || p.bp || p.pk || '';
    out.push({
      kind: 'post', id: `post-${p.id}`, label: snippet, postId: p.id,
      sublabel: `Content · ${[platform, p.d].filter(Boolean).join(' · ')}`,
    });
    if (out.length >= POST_INDEX_CAP) break;
  }
  return out;
}

// ── w1d (2026-09-25 optimize-16) — DESIGN-1.6 §5.1 "Palette" ─────────────────
// The palette's shell entries. Every one runs an EXISTING mechanism:
//   · Settings pages — a route entry with the page id; the retired ids that
//     resolve to it (screens/settings/alias.js) ride in the sublabel, so
//     typing "appearance" or "account" finds the page that now holds it;
//   · Switch to {artist} / Edit {artist}… — the switcher's own
//     `select-artist` / `open-edit-artist` actions (`kind: 'artist'`, the
//     palette's Artists scope; run like an action entry);
//   · New note / New task — the Journal's openJournalFor (`kind: 'journal'`);
//   · Show activity — the activity panel's own toggle;
//   · New goal / Pin this — STUBS: listed only once an action of that name is
//     registered (unit 1.5 wires them), so the palette never offers a dead row.
export function buildSettingsEntries() {
  const aliasesOf = (id) => Object.keys(SETTINGS_ALIASES).filter((k) => SETTINGS_ALIASES[k] === id);
  return SETTINGS_SECTION_IDS.map((id) => ({
    kind: 'route',
    id: `settings-${id}`,
    label: `Settings › ${SETTINGS_SECTION_LABELS[id]}`,
    route: 'settings',
    section: id,
    iconName: 'settings',
    sublabel: 'Settings',
    // The retired ids that resolve here ('appearance', 'account', 'danger'…)
    // find the page without being printed under it.
    keywords: aliasesOf(id).map((k) => k.replace(/-/g, ' ')),
  }));
}

export const STUB_ACTION_ENTRIES = Object.freeze([
  Object.freeze({ kind: 'action', id: 'cmd-goal-new', label: 'New goal…', action: 'goal-new', iconName: 'plus', sublabel: 'Goals' }),
  Object.freeze({ kind: 'action', id: 'cmd-pin-this', label: 'Pin this', action: 'pin-this', iconName: 'pin', sublabel: 'Today' }),
]);

export function buildShellEntries({ artists = [], activeArtistId = null, collectRole = 'writer', hasAction = null } = {}) {
  const out = [];
  const list = Array.isArray(artists) ? artists : [];
  for (const a of list) {
    if (!a || a.id == null || a.id === activeArtistId) continue;
    out.push({
      kind: 'artist', id: `switch-${a.id}`, label: `Switch to ${a.name || 'Untitled artist'}`,
      action: 'select-artist', data: { artistId: String(a.id) }, iconName: 'users', sublabel: 'Artist',
    });
  }
  if (collectRole !== 'reader') {
    for (const a of list) {
      if (!a || a.id == null) continue;
      out.push({
        kind: 'artist', id: `edit-${a.id}`, label: `Edit ${a.name || 'Untitled artist'}…`,
        action: 'open-edit-artist', data: { artistId: String(a.id) }, iconName: 'users', sublabel: 'Artist · accounts and history',
      });
    }
  }
  if (JOURNAL_ENABLED && activeArtistId) {
    out.push({ kind: 'journal', id: 'cmd-note-new', label: 'New note', journalKind: 'note', iconName: 'file', sublabel: 'Journal · on this Mac' });
    out.push({ kind: 'journal', id: 'cmd-task-new', label: 'New task', journalKind: 'task', iconName: 'file', sublabel: 'Journal · on this Mac' });
  }
  out.push({ kind: 'action', id: 'cmd-activity', label: 'Show activity', action: 'toggle-activity', iconName: 'zap', sublabel: 'Collection runs' });
  // 1.6 B5: the built-in guide (⌘?). Keywords let "help", "guide" and "how do I" find it.
  out.push({
    kind: 'action', id: 'cmd-help-open', label: 'Help', action: 'help-open', iconName: 'question-bubble',
    sublabel: 'The guide · ⌘?', keywords: ['help', 'guide', 'how do i', 'manual', 'instructions', 'support'],
  });
  // 1.6 B4: the Customizer sheet (text, numbers, contrast, motion, chart lines, presets).
  out.push({
    kind: 'action', id: 'cmd-customize', label: 'Customize', action: 'customizer-open', iconName: 'palette',
    sublabel: 'Text size, contrast, liveliness · presets',
    keywords: ['customize', 'customise', 'appearance', 'text size', 'bigger text', 'easier to read', 'contrast', 'tv', 'presenting', 'colour blind', 'color blind', 'motion', 'reduce motion', 'animation', 'liveliness', 'accessibility'],
  });
  for (const stub of STUB_ACTION_ENTRIES) {
    if (typeof hasAction === 'function' && hasAction(stub.action)) out.push({ ...stub });
  }
  return out;
}

/**
 * buildNavIndex(sources) — compose the full palette entry list.
 *
 * @param {object} sources
 *   navItems     — layout/shell.js's NAV_ITEMS (or a test double)
 *   discography  — state.discography (Music's loaded VM, or null)
 *   contentUniverse — state.contentUniverse (Content's loaded VM, or null) —
 *                  H-2 fix
 *   workspaceRole  — U1.1 (F-17): 'admin' | 'member' | … Threaded straight
 *                  through to buildRouteEntries' ROLE filter. Defaults to
 *                  'admin' so every pre-U1.1 call site is byte-identical.
 *   profileModeId  — U1.1 (F-17): 'artist' | 'manager' | 'campaign'. Threaded
 *                  through to buildRouteEntries' MODE filter. Defaults to
 *                  'artist', the app's own default profile mode.
 * @returns {Array<object>} every indexable entry, routes first, then verbs,
 *   then entities — command-palette.js's fuzzy filter re-sorts by match
 *   quality, so this base order only matters for the empty-query state.
 */
export function buildNavIndex({
  navItems = NAV_ITEMS, discography = null, contentUniverse = null,
  workspaceRole = 'admin', profileModeId = 'artist',
  collectRole = 'writer', artists = [], activeArtistId = null, hasAction = null,
} = {}) {
  return [
    ...buildRouteEntries(navItems, { workspaceRole, profileModeId, collectRole }),
    ...buildShellEntries({ artists, activeArtistId, collectRole, hasAction }),
    ...buildSettingsEntries(),
    ...COMMAND_ENTRIES.filter((e) => JOURNAL_ENABLED || e.id !== 'cmd-journal-open'),
    ...VERB_ENTRIES,
    ...buildReleaseEntries(discography),
    ...buildPostEntries(contentUniverse),
  ];
}

// ── Fuzzy match (subsequence + substring boost) ─────────────────────────────
// Deliberately simple, not a full fuzzy library (no new dependency; matches
// the house "vanilla JS/ESM only" rule). Two tiers, both case-insensitive:
//   1. Substring match on `label` (or `sublabel`) — highest priority, ranked
//      by how EARLY the match starts (an exact prefix match wins).
//   2. Subsequence match on `label` (every query char appears in order,
//      possibly with gaps) — lower priority, so "msc" can still find "Music"
//      but a real substring match always outranks it.
// Returns null (no match) rather than a score of 0, so callers can `.filter`
// cleanly. Empty query matches everything at rank 0 (the palette's initial,
// unfiltered list).
function _matchScore(query, entry) {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const label = String(entry.label || '').toLowerCase();
  const sub = String(entry.sublabel || '').toLowerCase();
  const idx = label.indexOf(q);
  if (idx === 0) return 1; // prefix match — best
  if (idx > 0) return 2 + idx * 0.01; // substring, later start ranks slightly worse
  const subIdx = sub.indexOf(q);
  if (subIdx >= 0) return 5 + subIdx * 0.01;
  // w1d: search-only words (a Settings page's retired ids) — found, never drawn.
  const kw = Array.isArray(entry.keywords) ? entry.keywords.join(' ').toLowerCase() : '';
  const kwIdx = kw ? kw.indexOf(q) : -1;
  if (kwIdx >= 0) return 6 + kwIdx * 0.01;
  // Subsequence fallback.
  let qi = 0;
  for (let i = 0; i < label.length && qi < q.length; i++) {
    if (label[i] === q[qi]) qi += 1;
  }
  if (qi === q.length) return 10;
  return null;
}

/**
 * filterNavIndex(entries, query, { limit }) — case-insensitive fuzzy filter +
 * rank. Empty/whitespace query returns the first `limit` entries unranked
 * (the palette's default "browse" state, so routes surface first).
 */
export function filterNavIndex(entries, query, { limit = 40 } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const q = String(query || '');
  if (!q.trim()) return list.slice(0, limit);
  const scored = [];
  for (const entry of list) {
    const score = _matchScore(q, entry);
    if (score != null) scored.push({ entry, score });
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, limit).map((s) => s.entry);
}

// ════════════════════════════════════════════════════════════════════════════
// 2026-09-27 optimize-16 cmdk — THE ⌘K SEARCH MODEL (owner-approved redesign).
// ⌘K is no longer a navigation tool (the five-row sidebar is). Its jobs:
//   1 · ASK      — questions scored by core/query-parse.js against the Ask catalog;
//   2 · FIND     — a release, a post, a pin (things already in memory);
//   3 · ACTIONS  — New note / New task / Present this week / Capture next,
//                  listed ONLY when a verb is typed. A setting only when its
//                  name is typed. No "Go to" rows, no verb rows, no headings for
//                  Settings/Artist/Journal/Goals.
// Pure: every source is passed in; nothing is fetched.
// ════════════════════════════════════════════════════════════════════════════

export const CMDK_MAX_ROWS = 8;

// PLAN-TEAM-SYNC U8: a streaming capturer's capture verb opens the streaming
// lane on Connections (never Today's social capture queue).
export const STREAMING_CAPTURE_ACTION = Object.freeze({
  id: 'cmd-capture-streaming', label: 'Capture streaming numbers',
  sublabel: 'Connections · Spotify, Apple Music, Amazon Music, Pandora', route: 'connections',
});

const CMDK_ACTIONS = Object.freeze({
  note: { kind: 'journal', id: 'cmd-note-new', label: 'New note', journalKind: 'note', iconName: 'file', sublabel: 'Journal · on this Mac' },
  task: { kind: 'journal', id: 'cmd-task-new', label: 'New task', journalKind: 'task', iconName: 'file', sublabel: 'Journal · on this Mac' },
  present: { kind: 'command', id: 'cmd-present', label: 'Present this week', sublabel: 'Weekly sweep · full screen', iconName: 'play', route: 'present' },
  capture: { kind: 'command', id: 'cmd-capture-next', label: 'Capture next', sublabel: 'Today · what needs a capture', iconName: 'download', route: 'today' },
});

function _thirdPerson(q, artist) {
  const name = String(artist || '').trim();
  if (!name) return String(q || '');
  let n = 0;
  return String(q || '').replace(/\b[Mm]y\b/g, () => (n++ === 0 ? `${name}’s` : 'their'));
}

/**
 * cmdkSearch(query, sources) → {
 *   parsed, top: entry|null, groups: [{ id, label, items }], flat: [entry],
 *   none: null | { suggestions: [entry, entry] } }
 *
 * sources: {
 *   catalog:  [{ family, params, q }]   Ask questions (browseGroups, flattened)
 *   releases: [{ id, title, sublabel? }] releases/tracks already in memory
 *   posts:    buildPostEntries(...) rows
 *   pins:     [{ id, label, ... }]      Today pins for this artist
 *   artists:  workspace roster (for entity parsing only — switching is ⌘⇧A)
 *   artist:   active artist name (questions are asked about them)
 *   journal:  true when New note / New task are available
 *   canCapture: true for a writer
 *   captureScope: 'full' | 'streaming' | 'none' (PLAN-TEAM-SYNC U8): a
 *             streaming capturer's capture verb opens the streaming lane
 *   now:      ISO/ms anchor for "since June"
 * }
 * Every row: a candidate that cleared its RELEVANCE THRESHOLD. Nothing weak.
 */
export function cmdkSearch(query, {
  catalog = [], releases = [], posts = [], pins = [], artists = [], artist = null,
  journal = true, canCapture = true, now = null, notes = [], curators = [], captureScope = 'full',
} = {}) {
  const parsed = parseQuery(query, { artists, releases, now });
  const out = { parsed, top: null, groups: [], flat: [], none: null };
  if (!parsed.text) return out;
  const intentful = parsed.intents.length + parsed.metrics.length + parsed.topics.length > 0;

  // ── Answers ──
  const answers = [];
  for (const it of catalog) {
    const { score } = scoreAnswer(parsed, it);
    if (!(score >= ANSWER_THRESHOLD)) continue;
    let focus = null;
    let label = _thirdPerson(it.q, artist);
    let s = score;
    if (parsed.release && (it.family === 'growth' || it.family === 'timing')) {
      focus = { kind: 'release', title: parsed.release.title, id: parsed.release.id };
      if (it.family === 'timing') label = `Why did ${parsed.release.title} rise?`;
      s += 2;
    }
    answers.push({
      kind: 'question', id: `q:${it.family}|${JSON.stringify(it.params || {})}${focus ? `|${focus.title}` : ''}`,
      family: it.family, params: it.params || {}, focus, text: parsed.raw, label, score: s,
    });
  }
  answers.sort((a, b) => b.score - a.score);
  // One question per family+metric is enough; siblings below the leader by 3+ are noise.
  const lead = answers.length ? answers[0].score : 0;
  const keptAnswers = answers.filter((a) => a.score >= lead - 3).slice(0, 3);

  // ── Things ──
  const things = [];
  const thingScore = (hit) => {
    if (!hit) return 0;
    let s = hit.score * 10;
    if (intentful && hit.mode !== 'exact') s = Math.min(s, 6);
    return s;
  };
  for (const r of releases) {
    if (!r || !r.id || !r.title) continue;
    const s = thingScore(matchTitle(parsed.text, [r]));
    if (s >= THING_THRESHOLD) {
      things.push({
        kind: 'release', id: `release-${r.id}`, label: r.title, releaseId: r.id,
        sublabel: r.sublabel || 'Release', score: s,
      });
    }
  }
  // Posts: only on the query's own content words (not lexicon words), every one found.
  if (parsed.content.length) {
    for (const p of posts) {
      const capToks = norm(p.caption || p.label || '').split(' ');
      const all = parsed.content.every((q) => capToks.some((w) => tokenMatches(q, w)));
      if (all) things.push({ ...p, score: Math.min(8, 5.5 + 0.5 * parsed.content.length) });
    }
  }
  for (const pin of pins) {
    const s = thingScore(matchTitle(parsed.text, [{ title: pin.label }]));
    if (s >= THING_THRESHOLD) things.push({ ...pin, score: s });
  }
  // 2026-09-27 optimize-16 cmdk: Journal notes/tasks — every content word of
  // the query found in the entry's text (like posts); the lexicon words
  // ("task", "note") alone never list the whole Journal.
  if (parsed.content.length) {
    for (const n of notes) {
      if (!n || !n.id || typeof n.body !== 'string') continue;
      const toks = norm(n.body).split(' ');
      if (!parsed.content.every((q) => toks.some((w) => tokenMatches(q, w)))) continue;
      const first = n.body.replace(/\s+/g, ' ').trim();
      const isTask = n.kind === 'task';
      things.push({
        kind: 'note', id: `note-${n.id}`, noteId: n.id, noteKind: isTask ? 'task' : 'note',
        label: first.length > 64 ? first.slice(0, 63) + '…' : first,
        sublabel: isTask ? (n.doneAt ? 'Task · done' : (n.due ? `Task · due ${n.due}` : 'Task')) : 'Note',
        score: Math.min(8, 5.5 + 0.5 * parsed.content.length) - (n.doneAt ? 0.5 : 0),
      });
    }
  }
  // Curators: their name typed (a title match), never a topic word alone.
  const seenCur = new Set();
  for (const c of curators) {
    const name = c && typeof c.name === 'string' ? c.name.trim() : '';
    if (!name || seenCur.has(name.toLowerCase())) continue;
    const s = thingScore(matchTitle(parsed.text.replace(/\bcurators?\b/g, '').trim() || parsed.text, [{ title: name }]));
    if (s >= THING_THRESHOLD) {
      seenCur.add(name.toLowerCase());
      const acc = Number.isFinite(Number(c.accepted)) ? Number(c.accepted) : null;
      const pit = Number.isFinite(Number(c.pitches)) ? Number(c.pitches) : null;
      things.push({
        kind: 'curator', id: `curator-${name.toLowerCase()}`, label: name, curatorName: name,
        sublabel: acc !== null && pit ? `Curator · ${acc} of ${pit} accepted` : 'Curator',
        score: s,
      });
    }
  }
  things.sort((a, b) => b.score - a.score);

  // ── Actions (a verb must be typed) and settings (the name must be typed) ──
  const actions = [];
  for (const v of parsed.verbs) {
    if ((v === 'note' || v === 'task') && !journal) continue;
    if (v === 'capture' && (!canCapture || captureScope === 'none')) continue;
    if (v === 'capture' && captureScope === 'streaming') {
      actions.push({ ...CMDK_ACTIONS.capture, ...STREAMING_CAPTURE_ACTION, score: 8.5 });
      continue;
    }
    if (CMDK_ACTIONS[v]) actions.push({ ...CMDK_ACTIONS[v], score: 8.5 });
  }
  for (const e of buildSettingsEntries()) {
    const name = e.label.replace(/^Settings › /, '');
    const names = [name, ...(e.keywords || [])].map((title) => ({ title }));
    const hit = matchTitle(parsed.text.replace(/\bsettings?\b/g, '').trim() || parsed.text, names);
    const saidSettings = /\bsettings?\b|\bpreferences?\b/.test(parsed.text);
    if (hit && (hit.mode === 'exact' || (saidSettings && hit.score >= 0.6))) {
      actions.push({ ...e, score: hit.mode === 'exact' ? 8 : 7 });
    }
  }
  actions.sort((a, b) => b.score - a.score);

  // ── Top hit + groups (≤ 8 rows) ──
  const pool = [...keptAnswers, ...things, ...actions];
  if (!pool.length) {
    out.none = { suggestions: nearestSuggestions(parsed, catalog, { artist }) };
    out.flat = out.none.suggestions;
    return out;
  }
  const preferAnswer = parsed.question || parsed.intents.includes('why');
  pool.sort((a, b) => (b.score - a.score)
    || ((preferAnswer && a.kind === 'question') ? -1 : (preferAnswer && b.kind === 'question') ? 1 : 0));
  out.top = pool[0];
  let budget = CMDK_MAX_ROWS - 1;
  const take = (list) => {
    const rows = list.filter((e) => e !== out.top).slice(0, Math.max(0, budget));
    budget -= rows.length;
    return rows;
  };
  const g = [
    { id: 'answers', label: 'Answers', items: take(keptAnswers) },
    { id: 'things', label: 'Things', items: take(things.slice(0, 4)) },
    { id: 'actions', label: 'Actions', items: take(actions.slice(0, 3)) },
  ].filter((x) => x.items.length);
  out.groups = g;
  out.flat = [out.top, ...g.flatMap((x) => x.items)];
  return out;
}

/** The nearest two questions for a query that cleared nothing (the "try…" line). */
export function nearestSuggestions(parsed, catalog, { artist = null } = {}) {
  const words = new Set([...parsed.tokens]);
  const scored = catalog.map((it, i) => {
    const toks = norm(it.q).split(' ');
    const s = toks.filter((w) => w.length >= 3 && [...words].some((q) => q.length >= 3 && tokenMatches(q, w))).length;
    return { it, s, i };
  }).sort((a, b) => (b.s - a.s) || (a.i - b.i));
  return scored.slice(0, 2).map(({ it }) => ({
    kind: 'question', id: `try:${it.family}|${JSON.stringify(it.params || {})}`, family: it.family,
    params: it.params || {}, focus: null, text: it.q, label: _thirdPerson(it.q, artist), suggestion: true,
  }));
}

/**
 * cmdkSuggested(cards, catalog, { artist, accountId }) → ≤3 question entries,
 * derived from this week's UNUSUAL MOVES in the weekly brief (Today's
 * whatChanged cards), filled from the catalog's own first questions.
 * A rise in streams → "What might explain a rise in … streams?"; a listeners
 * rise → the listeners timing question; anything else → the growth ranking.
 */
export function cmdkSuggested(cards, catalog, { artist = null, accountId = null, limit = 3 } = {}) {
  const out = [];
  const seen = new Set();
  const push = (it, why) => {
    if (!it) return;
    const key = `${it.family}|${JSON.stringify(it.params || {})}`;
    if (seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push({
      kind: 'question', id: `sug:${key}`, family: it.family, params: it.params || {}, focus: null,
      text: it.q, label: _thirdPerson(it.q, artist), sublabel: why || '', suggested: true,
    });
  };
  const find = (family, pred = () => true) => catalog.find((it) => it.family === family && pred(it.params || {}));
  const mine = (Array.isArray(cards) ? cards : []).filter((c) => c && (!accountId || !c.accountId || String(c.accountId) === String(accountId)));
  for (const c of mine) {
    const up = c.tone !== 'down' && !(c.change && Number(c.change.value) < 0);
    const why = c.headline ? String(c.headline) : '';
    if (c.family === 'streams' && up) push(find('timing', (p) => p.metric === 'streams'), why);
    else if (c.family === 'gauge' && up) push(find('timing', (p) => p.metric === 'listeners'), why);
    else if (c.family === 'streams') push(find('growth'), why);
    else if (c.family === 'audience') push(find('outliers', (p) => p.dir === 'above'), why);
  }
  for (const it of catalog) push(it, '');
  return out;
}
