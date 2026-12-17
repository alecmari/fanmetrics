// overlays/accounts-history.js — the Accounts & history sheet (DESIGN-1.6
// §5.10, decisions 20–21, owner gate G-FB; unit 1.5, optimize-16 w1e
// 2026-09-25). It replaces the artist modal: overlays/artist-modal.js is now a
// re-export of this module so app.js's import keeps working unchanged.
//
// WHAT IT IS. One sheet per artist that answers "which accounts belong to
// this artist, what history does each hold on this Mac, and how do I change
// or remove it safely". It renders the EXISTING `state.artistDrawer` object
// (owned by overlays/artist-window-actions.js) plus four new fields:
//
//   drawer.tab        'accounts' | 'personas' | 'signins'
//   drawer.history    { status: 'loading'|'ready'|'error', data } — the
//                     read-only accounts:history-summary answer
//   drawer.schedule   { master: bool|null } — the master "Automatic
//                     collection" switch, for the effective-state sentence
//   drawer.menuKey / editKey / adding / personaEdit / removeTyped /
//   showAllCounts / removeExtras — sheet-local UI state
//
// FRAME (§5.10). Grows from its control on the sheet spring (CSS
// `[data-enter]`, re-entrant through `--ah-elapsed` so a re-render mid-growth
// continues instead of restarting). Width min(1040px, 100vw − 2×gutter),
// max-height = window − 2×gutter. The header, the tab bar and the footer are
// pinned; the body is the ONE scroller, with a hard edge under the column
// heads. Glass is the frame only (§2.1 "sheet frames"); the table sits on an
// opaque plate.
//
// HONESTY. Every count comes from the history read model or the removal dry
// run; an unreadable count is "—" with a reason, never 0. Hiding a copied
// span is display-only and says so. Removal lists every dependent count,
// offers the export first, says it cannot be undone, and needs the name typed.
//
// DOM hooks other code depends on (kept):
//   #artist-drawer-name                                   (focus on Add)
//   [data-platform-row="<key>"] input[data-field="platform-username"]
//   .am-modal (focus trap below), .am-modal.lg > .am-modal__content

import {
  escapeHtml,
  getPlatformMeta,
  formatRelativeTime,
} from '../lib.js';
import { fmtCount, fmtDay, ABSENT } from '../lib/passport-format.js';
import { renderToolsStrip, moveMenuItems } from './artist-tools.js';
import { fmtSpan } from '../adapters/release-window-adapter.js';
import { sourceGlyph, collectorMark } from '../components/passport.js';
import { whereThisLives } from '../components/where-this-lives.js';
import { registerActions } from '../core/events.js';
import { showToast } from '../core/toast.js';
import { watchLayer } from '../core/focus-layers.js';
import {
  BASE_PLATFORMS,
  basePlatform,
  supportsSessionControls,
  removalCountRows,
  historyHeaderLine,
  accountDisplayHandle,
  groupAccountsByPersona,
  scheduleSentence,
} from '../adapters/accounts-adapter.js';
import { exportWorkspaceWithBoard, pinsForArtist } from '../adapters/pins-adapter.js';

// ── focus trap (scoped to the live sheet) ───────────────────────────────────
// The sheet is a watched layer on the one focus stack (core/focus-layers.js;
// 1.9 Task 10): while it is on the page, Tab wraps inside it, and inside the
// removal alert while that is open. Escape stays with the app's ladder.
let _trapBound = false;
function bindFocusTrap() {
  if (_trapBound) return;
  if (typeof document === 'undefined' || !document.addEventListener) return;
  _trapBound = true;
  watchLayer({
    selector: '.am-modal',
    root: () => document.querySelector('.am-modal .ah-alert') || document.querySelector('.am-modal'),
  });
}
bindFocusTrap();

const HANDLE_HINTS = {
  instagram: 'Instagram handle (no @)',
  tiktok: 'TikTok handle (no @)',
  youtube: 'Channel ID or @handle',
  youtubemusic: 'music.youtube.com channel URL, @handle, or UC… ID',
  facebook: 'Facebook page ID or username',
  twitter: 'X handle (no @)',
  spotify: 'Spotify artist URL (open.spotify.com/artist/…) or ID',
  soundcloud: 'SoundCloud username',
  bluesky: 'Bluesky handle',
  twitch: 'Twitch channel login (no @)',
};

// The sheet's growth lasts one sheet spring; a re-render inside it continues
// the same growth (negative animation-delay) instead of restarting it.
const ENTER_MS = 640;

// ---------------------------------------------------------------------------
// Draft factories (relocated from the retired drawer; shape unchanged).
// ---------------------------------------------------------------------------

export function makeDraftFromAccount(account) {
  const platforms = {};
  for (const key of BASE_PLATFORMS) platforms[key] = { enabled: false, username: '', url: '' };
  if (account && account.platforms) {
    for (const [key, cfg] of Object.entries(account.platforms)) {
      platforms[key] = {
        enabled: !!(cfg && cfg.enabled),
        username: (cfg && (cfg.username || cfg.pageId)) || '',
        url: (cfg && cfg.url) || '',
      };
    }
  }
  return { name: (account && account.name) || '', platforms };
}

export function makeEmptyDraft() {
  return makeDraftFromAccount(null);
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function platformName(key) {
  const meta = getPlatformMeta(basePlatform(key));
  return (meta && meta.name) || basePlatform(key);
}

function handleHint(key) {
  return HANDLE_HINTS[basePlatform(key)] || 'Handle or identifier';
}

function artistName(drawer) {
  return (drawer.existing && drawer.existing.name) || (drawer.draft && drawer.draft.name) || 'this artist';
}

function firstWord(name) {
  const w = String(name || '').trim().split(/\s+/)[0];
  return w || 'this artist';
}

function monogram(name) {
  const t = String(name || '').trim();
  return t ? t[0].toLocaleUpperCase() : ''; // upper-ok: a monogram
}

/** Is the draft different from the account it was made from? */
export function draftIsDirty(drawer) {
  if (!drawer || !drawer.draft) return false;
  if (drawer.mode !== 'edit') return true;
  const base = makeDraftFromAccount(drawer.existing);
  if (String(drawer.draft.name || '').trim() !== String(base.name || '').trim()) return true;
  const keys = new Set([...Object.keys(base.platforms), ...Object.keys(drawer.draft.platforms || {})]);
  for (const k of keys) {
    const a = base.platforms[k] || { enabled: false, username: '', url: '' };
    const b = (drawer.draft.platforms || {})[k] || { enabled: false, username: '', url: '' };
    if (!!a.enabled !== !!b.enabled) return true;
    if (String(a.username || '').trim() !== String(b.username || '').trim()) return true;
    if (String(a.url || '').trim() !== String(b.url || '').trim()) return true;
  }
  return false;
}

function ellipsisBtn(key, open) {
  return `<button type="button" class="ah-more" data-action="ah-menu" data-platform="${escapeHtml(key)}"
    aria-haspopup="menu" aria-expanded="${open ? 'true' : 'false'}" aria-label="More for ${escapeHtml(platformName(key))}">
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><circle cx="3" cy="7" r="1.25" fill="currentColor"/><circle cx="7" cy="7" r="1.25" fill="currentColor"/><circle cx="11" cy="7" r="1.25" fill="currentColor"/></svg>
  </button>`;
}

// ---------------------------------------------------------------------------
// Header, tabs, schedule
// ---------------------------------------------------------------------------

function renderHead(drawer) {
  const editing = drawer.mode === 'edit';
  const name = (drawer.draft && drawer.draft.name) || '';
  const history = drawer.history || null;
  let line;
  if (!editing) {
    line = 'New artist · add the accounts they post on';
  } else if (!history || history.status === 'loading') {
    line = 'Accounts & history · reading what this Mac holds…';
  } else if (history.status === 'error') {
    line = 'Accounts & history · couldn’t read the history';
  } else {
    line = historyHeaderLine(history.data);
  }
  const retry = editing && history && history.status === 'error'
    ? ' <button type="button" class="ah-link" data-action="ah-history-retry">Retry</button>' : '';
  return `
    <header class="ah-head">
      <span class="ah-avatar" aria-hidden="true">${escapeHtml(monogram(name || (drawer.existing && drawer.existing.name) || '') || '+')}</span>
      <div class="ah-head__text">
        <label class="sr-only" for="artist-drawer-name">Artist name</label>
        <input id="artist-drawer-name" class="ah-name" type="text" value="${escapeHtml(name)}"
               placeholder="Artist name" autocomplete="off" spellcheck="false"
               data-action="artist-drawer-field" data-field="name"
               title="${editing ? 'Rename this artist' : 'Artist name'}" />
        <p class="ah-sub" id="ah-sub">${escapeHtml(line)}${retry}</p>
      </div>
    </header>`;
}

function renderTabs(drawer) {
  if (drawer.mode !== 'edit') return '';
  const tab = drawer.tab || 'accounts';
  const t = (id, label) => `<button type="button" role="tab" id="ah-tab-${id}" class="ah-seg__b${tab === id ? ' is-on' : ''}"
      aria-selected="${tab === id ? 'true' : 'false'}" aria-controls="ah-panel" tabindex="${tab === id ? '0' : '-1'}"
      data-action="ah-tab" data-tab="${id}">${escapeHtml(label)}</button>`;
  return `
    <div class="ah-bar">
      <div class="ah-seg" role="tablist" aria-label="Sheet sections">
        ${t('accounts', 'Accounts')}${t('personas', 'Personas')}${t('signins', 'Capture sign-ins')}
      </div>
      ${renderScheduleSwitch(drawer)}
    </div>`;
}

function renderScheduleSwitch(drawer) {
  const on = drawer.autoScrapeEnabled !== false;
  const busy = !!drawer.autoScrapeBusy;
  const sentence = scheduleSentence({ included: on, master: drawer.schedule ? drawer.schedule.master : null });
  return `
    <div class="ah-sched">
      <label class="ah-switch">
        <span class="ah-switch__l">Include in scheduled collection</span>
        <input type="checkbox" role="switch" ${on ? 'checked' : ''} ${busy ? 'disabled' : ''}
               aria-describedby="ah-sched-line" data-action="artist-drawer-toggle-auto-scrape" />
        <span class="ah-switch__t" aria-hidden="true"><span class="ah-switch__k"></span></span>
      </label>
      <p class="ah-sched__line" id="ah-sched-line">${escapeHtml(sentence)}</p>
      ${drawer.autoScrapeError ? `<p class="ah-err" role="alert">${escapeHtml(drawer.autoScrapeError)}</p>` : ''}
    </div>`;
}

// ---------------------------------------------------------------------------
// Accounts tab (edit mode)
// ---------------------------------------------------------------------------

function historyCell(h) {
  if (!h || !h.firstDay) return `<span class="ah-dim">No readings yet</span>`;
  const span = fmtSpan(h.firstDay, h.lastDay);
  let sub = '';
  if (h.importedThrough) {
    const words = Array.isArray(h.importWords) && h.importWords.length ? h.importWords.join(' and ') : 'an import';
    sub = `<span class="ah-prov">${collectorMark('import', { words: false })}<span>imported to ${escapeHtml(fmtDay(h.importedThrough))} · ${escapeHtml(words)}</span></span>`;
  }
  return `<span class="ah-span n">${escapeHtml(span)}</span>${sub}`;
}

// What a whole-artist series counts, in words ("Streams", "Monthly
// listeners"), so two series of one service (Elias: 'apple' streams captured,
// 'applemusic' monthly listeners imported) never read as the same row.
const METRIC_WORDS = Object.freeze({
  streams: 'streams', monthly_listeners: 'monthly listeners', listeners: 'listeners',
  followers: 'followers', super_listeners: 'super listeners', streams_per_listener: 'streams per listener',
  saves: 'saves', playlist_adds: 'playlist adds', shazams: 'Shazams', monthly_active_listeners: 'monthly active listeners',
});

export function wholeArtistSub(w) {
  const keys = Array.isArray(w && w.metrics) ? w.metrics : [];
  const words = keys.map((k) => METRIC_WORDS[k] || String(k).replace(/_/g, ' '));
  // The group head already says "whole artist" and the history and
  // Collected-by columns say imported; the sub-line names what the series
  // counts, short enough never to truncate ("Monthly listeners +4 more").
  if (!words.length) return w && w.importedReadings === w.readings ? 'imported history only' : 'whole artist';
  const first = words[0].charAt(0).toUpperCase() + words[0].slice(1);
  return words.length > 1 ? `${first} +${words.length - 1} more` : first;
}

/** The full measure list, for the sub-line's title. */
export function wholeArtistMeasures(w) {
  const keys = Array.isArray(w && w.metrics) ? w.metrics : [];
  const words = keys.map((k) => METRIC_WORDS[k] || String(k).replace(/_/g, ' '));
  return words.length ? `Counts ${words.join(', ')}` : '';
}

function postsCell(a) {
  if (a.posts == null) return `<span class="ah-dim" title="Couldn’t count">${ABSENT}</span>`;
  if (a.posts === 0) return `<span class="ah-dim" title="None recorded on this Mac">${ABSENT}</span>`;
  return `<span class="n">${escapeHtml(fmtCount(a.posts))}</span>${a.postsNoun === 'tracks' ? ' <span class="ah-unit">tracks</span>' : ''}`;
}

function rowMenu(drawer, a, personas) {
  const key = a.platformKey;
  const d = (drawer.draft.platforms || {})[key];
  const stopping = d && !d.enabled && a.enabled;
  const others = personas.filter((p) => p.id !== a.personaId);
  const moves = others.map((p) => `<button type="button" role="menuitem" class="ah-menu__i" data-action="ah-move-persona"
      data-platform="${escapeHtml(key)}" data-persona-id="${escapeHtml(p.id)}">Move to ${escapeHtml(p.name)}</button>`).join('');
  const readings = a.readings ? `${fmtCount(a.readings)} reading${a.readings === 1 ? '' : 's'}` : null;
  const posts = a.posts ? `${fmtCount(a.posts)} ${a.postsNoun === 'tracks' ? 'track' : 'post'}${a.posts === 1 ? '' : 's'}` : null;
  const counts = [readings, posts].filter(Boolean).join(', ');
  return `<div class="ah-menu" role="menu" aria-label="${escapeHtml(platformName(key))} actions">
      <button type="button" role="menuitem" class="ah-menu__i" data-action="ah-edit-handle" data-platform="${escapeHtml(key)}">Edit handle…</button>
      ${moves ? `<div class="ah-menu__sep" role="separator"></div>${moves}` : ''}
      ${moveMenuItems(drawer, key)}
      <div class="ah-menu__sep" role="separator"></div>
      ${stopping
    ? `<button type="button" role="menuitem" class="ah-menu__i" data-action="ah-keep-tracking" data-platform="${escapeHtml(key)}">Keep tracking</button>`
    : `<button type="button" role="menuitem" class="ah-menu__i" data-action="ah-stop-tracking" data-platform="${escapeHtml(key)}">Stop tracking (keep history)</button>`}
      <button type="button" role="menuitem" class="ah-menu__i is-bad" data-action="ah-delete-history" data-platform="${escapeHtml(key)}">Delete this account’s history${counts ? ` (${escapeHtml(counts)})` : ''}…</button>
    </div>`;
}

// Store audit M1 (2026-09-25): a live hide the copied-history detector no
// longer points at (its span drifted after a backfill, a change on the sibling
// account or a re-created platform row). Each one gets its own row with
// "Show again", so no hide is ever left on the charts with no way to undo it.
function _liveHiddenSpans(drawer) {
  const data = drawer && drawer.history && drawer.history.data;
  return data && Array.isArray(data.hiddenSpans) ? data.hiddenSpans.filter((s) => s && s.id && s.platformKey) : [];
}

function staleSpanRow(drawer, s, lead = 'Hidden earlier') {
  const busy = drawer.spanBusy === s.platformKey;
  return `
        <div class="ah-flag ah-flag--info" role="note" data-stale-span="${escapeHtml(s.id)}">
          <svg class="ah-flag__g" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M7 6.3v3.6M7 4.2v.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
          <p class="ah-flag__t"><strong>${escapeHtml(lead)}</strong> · ${escapeHtml(fmtSpan(s.fromDay, s.toDay))} on charts. It no longer matches the span that looks copied; every reading stays on this Mac.</p>
          <div class="ah-flag__c"><button type="button" class="ah-link" data-action="ah-show-span" data-platform="${escapeHtml(s.platformKey)}" data-span-id="${escapeHtml(s.id)}" ${busy ? 'disabled' : ''}>Show again</button></div>
        </div>`;
}

function flagRows(drawer, a) {
  const out = [];
  const current = new Set();
  for (const f of a.flags || []) if (f && f.code === 'copied_history' && f.hiddenSpanId) current.add(f.hiddenSpanId);
  for (const f of a.flags || []) {
    if (f.code === 'copied_history' && f.span) {
      const spanWords = fmtSpan(f.span.fromDay, f.span.toDay);
      const busy = drawer.spanBusy === a.platformKey;
      const sibling = `${platformName(f.matchesPlatformKey)}${f.matchesHandle ? ` · ${accountDisplayHandle(f.matchesHandle)}` : ''}`;
      const control = f.hiddenSpanId
        ? `<span class="ah-flag__state">Hidden on charts</span>
           <button type="button" class="ah-link" data-action="ah-show-span" data-platform="${escapeHtml(a.platformKey)}" data-span-id="${escapeHtml(f.hiddenSpanId)}" ${busy ? 'disabled' : ''}>Show again</button>
           ${whereThisLives('hidden-span', { short: true })}`
        : `<button type="button" class="ah-btn" data-action="ah-hide-span" data-platform="${escapeHtml(a.platformKey)}"
             data-from="${escapeHtml(f.span.fromDay)}" data-to="${escapeHtml(f.span.toDay)}" ${busy ? 'disabled' : ''}>${busy ? 'Hiding…' : `Hide ${escapeHtml(spanWords)} on charts`}</button>`;
      out.push(`
        <div class="ah-flag ah-flag--warn" role="note">
          <svg class="ah-flag__g" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="M7 1.6 13 12.2H1z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M7 5.6v3M7 10.3v.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
          <p class="ah-flag__t"><strong>Looks copied.</strong> Before ${escapeHtml(fmtDay(f.addedOn))} this history matches ${escapeHtml(sibling)} exactly on ${escapeHtml(fmtCount(f.sameDates))} of ${escapeHtml(fmtCount(f.sharedDates))} dates. ${f.hiddenSpanId ? 'Charts leave those days out;' : 'Hiding them only changes charts;'} every reading stays on this Mac.</p>
          <div class="ah-flag__c">${control}</div>
        </div>`);
    } else if (f.code === 'identity_unverified') {
      out.push(`
        <div class="ah-flag ah-flag--info" role="note">
          <svg class="ah-flag__g" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M7 6.3v3.6M7 4.2v.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
          <p class="ah-flag__t">${escapeHtml(f.line || 'Channel identity unverified.')}</p>
        </div>`);
    }
  }
  for (const s of _liveHiddenSpans(drawer)) {
    if (s.platformKey === a.platformKey && !current.has(s.id)) out.push(staleSpanRow(drawer, s));
  }
  return out.join('');
}

// Live hides on an account the sheet no longer lists (its platform row is
// gone): still undoable here.
function orphanSpanRows(drawer, known) {
  const rows = _liveHiddenSpans(drawer).filter((s) => !known.has(s.platformKey));
  if (!rows.length) return '';
  return `
    <div class="ah-group" role="rowgroup">
      <div class="ah-ghead" role="row"><span role="cell">Hidden on charts · accounts no longer listed</span></div>
      ${rows.map((s) => `<div role="row"><div role="cell">${staleSpanRow(drawer, s, `${platformName(s.platformKey)} · hidden earlier`)}</div></div>`).join('')}
    </div>`;
}

function handleEditor(drawer, key) {
  const cfg = (drawer.draft.platforms || {})[key] || { username: '', url: '' };
  return `
    <div class="ah-edit" data-platform-row="${escapeHtml(key)}">
      <label class="ah-field"><span class="ah-field__l">${escapeHtml(handleHint(key))}</span>
        <input class="ah-input" type="text" value="${escapeHtml(cfg.username || '')}" placeholder="${escapeHtml(handleHint(key))}"
               data-action="artist-drawer-field" data-field="platform-username" data-platform="${escapeHtml(key)}" /></label>
      <label class="ah-field"><span class="ah-field__l">Profile link (optional)</span>
        <input class="ah-input" type="url" value="${escapeHtml(cfg.url || '')}" placeholder="https://…"
               data-action="artist-drawer-field" data-field="platform-url" data-platform="${escapeHtml(key)}" /></label>
      <button type="button" class="ah-btn" data-action="ah-edit-done">Done</button>
    </div>`;
}

function accountRow(drawer, a, personas) {
  const key = a.platformKey;
  const d = (drawer.draft.platforms || {})[key];
  const stopping = !!(d && !d.enabled && a.enabled);
  const stopped = !a.enabled;
  const menuOpen = drawer.menuKey === key;
  const state = stopping
    ? '<span class="ah-tag">Stops when you save · history kept</span>'
    : stopped ? '<span class="ah-tag">Not tracking · history kept</span>' : '';
  const handle = d && d.username && d.username !== a.handle ? d.username : a.handle;
  return `
    <div class="ah-row${stopping || stopped ? ' is-quiet' : ''}" role="row" data-account-row="${escapeHtml(key)}">
      <div class="ah-c ah-c--acct" role="cell">
        ${sourceGlyph(key, { size: 'row', label: false })}
        <span class="ah-acct">
          <span class="ah-acct__h">${escapeHtml(accountDisplayHandle(handle) || platformName(key))}</span>
          <span class="ah-acct__p">${escapeHtml(platformName(key))}${state ? ` ${state}` : ''}</span>
        </span>
      </div>
      <div class="ah-c ah-c--hist" role="cell">${historyCell(a.history)}</div>
      <div class="ah-c ah-c--num" role="cell"><span class="n">${a.readings ? escapeHtml(fmtCount(a.readings)) : `<span class="ah-dim">${ABSENT}</span>`}</span></div>
      <div class="ah-c ah-c--num" role="cell">${postsCell(a)}</div>
      <div class="ah-c ah-c--by" role="cell">${a.collectedBy && a.collectedBy.words ? escapeHtml(a.collectedBy.words) : `<span class="ah-dim" title="Not recorded">${ABSENT}</span>`}</div>
      <div class="ah-c ah-c--more" role="cell">${ellipsisBtn(key, menuOpen)}${menuOpen ? rowMenu(drawer, a, personas) : ''}</div>
    </div>
    ${drawer.editKey === key ? handleEditor(drawer, key) : ''}
    ${flagRows(drawer, a)}`;
}

function draftOnlyRows(drawer, known) {
  const out = [];
  for (const [key, cfg] of Object.entries(drawer.draft.platforms || {})) {
    if (known.has(key) || !cfg || !cfg.enabled) continue;
    out.push(`
      <div class="ah-row is-new" role="row" data-account-row="${escapeHtml(key)}">
        <div class="ah-c ah-c--acct" role="cell">
          ${sourceGlyph(key, { size: 'row', label: false })}
          <span class="ah-acct"><span class="ah-acct__h">${escapeHtml(accountDisplayHandle(cfg.username) || platformName(key))}</span>
          <span class="ah-acct__p">${escapeHtml(platformName(key))} <span class="ah-tag">New · added when you save</span></span></span>
        </div>
        <div class="ah-c ah-c--hist" role="cell"><span class="ah-dim">No readings yet</span></div>
        <div class="ah-c ah-c--num" role="cell"><span class="ah-dim">${ABSENT}</span></div>
        <div class="ah-c ah-c--num" role="cell"><span class="ah-dim">${ABSENT}</span></div>
        <div class="ah-c ah-c--by" role="cell"><span class="ah-dim">${ABSENT}</span></div>
        <div class="ah-c ah-c--more" role="cell"><button type="button" class="ah-more" data-action="artist-drawer-remove-platform" data-platform="${escapeHtml(key)}" aria-label="Don’t add ${escapeHtml(platformName(key))}"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button></div>
      </div>
      ${drawer.editKey === key ? handleEditor(drawer, key) : ''}`);
  }
  return out.join('');
}

function addAccountForm(drawer) {
  const a = drawer.adding;
  if (!a) {
    return `<button type="button" class="ah-add" data-action="ah-add-open">
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 2v8M2 6h8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
      Add account…</button>`;
  }
  const opts = BASE_PLATFORMS.map((b) => `<option value="${escapeHtml(b)}"${a.base === b ? ' selected' : ''}>${escapeHtml(platformName(b))}</option>`).join('');
  return `
    <div class="ah-addform" role="group" aria-label="Add an account">
      <label class="ah-field"><span class="ah-field__l">Platform</span>
        <select class="ah-input" data-action="ah-add-field" data-field="base">${opts}</select></label>
      <label class="ah-field ah-field--grow"><span class="ah-field__l">${escapeHtml(handleHint(a.base))}</span>
        <input id="ah-add-handle" class="ah-input" type="text" value="${escapeHtml(a.username || '')}" data-action="ah-add-field" data-field="username" /></label>
      <div class="ah-addform__b">
        <button type="button" class="ah-btn ah-btn--ghost" data-action="ah-add-cancel">Cancel</button>
        <button type="button" class="ah-btn" data-action="artist-drawer-add-compound" data-base="${escapeHtml(a.base)}">Add</button>
      </div>
    </div>`;
}

function renderAccountsTab(drawer) {
  const h = drawer.history;
  if (!h || h.status === 'loading') {
    return `<div class="ah-plate ah-plate--state" aria-busy="true"><p class="ah-state">Reading what this Mac holds for ${escapeHtml(artistName(drawer))}…</p></div>`;
  }
  if (h.status === 'error' || !h.data) {
    return `<div class="ah-plate ah-plate--state"><p class="ah-state">Couldn’t read this artist’s history. Nothing has changed. <button type="button" class="ah-link" data-action="ah-history-retry">Retry</button></p></div>`;
  }
  const data = h.data;
  const personas = Array.isArray(data.personas) ? data.personas : [];
  const groups = groupAccountsByPersona(data.accounts || [], personas);
  const known = new Set((data.accounts || []).map((a) => a.platformKey));
  const head = `
    <div class="ah-thead" role="row">
      <span role="columnheader">Account</span>
      <span role="columnheader">History on this Mac</span>
      <span role="columnheader" class="is-num">Readings</span>
      <span role="columnheader" class="is-num">Posts</span>
      <span role="columnheader">Collected by</span>
      <span role="columnheader" class="sr-only">Actions</span>
    </div>`;
  const body = groups.map((g, i) => `
    <div class="ah-group" role="rowgroup">
      <div class="ah-ghead" role="row"><span role="cell">${escapeHtml(g.title)}</span></div>
      ${g.accounts.map((a) => accountRow(drawer, a, personas)).join('')}
      ${i === 0 ? draftOnlyRows(drawer, known) : ''}
    </div>`).join('');
  const whole = (data.wholeArtist || []).length ? `
    <div class="ah-group" role="rowgroup">
      <div class="ah-ghead" role="row"><span role="cell">Whole-artist services · count for ${escapeHtml(artistName(drawer))}, not one account</span></div>
      ${data.wholeArtist.map((w) => `
        <div class="ah-row" role="row">
          <div class="ah-c ah-c--acct" role="cell">${sourceGlyph(w.platformKey, { size: 'row', label: false })}
            <span class="ah-acct"><span class="ah-acct__h">${escapeHtml(platformName(w.platformKey))}</span>
            <span class="ah-acct__p"${wholeArtistMeasures(w) ? ` title="${escapeHtml(wholeArtistMeasures(w))}"` : ''}>${escapeHtml(wholeArtistSub(w))}</span></span></div>
          <div class="ah-c ah-c--hist" role="cell">${historyCell(w.history)}</div>
          <div class="ah-c ah-c--num" role="cell"><span class="n">${escapeHtml(fmtCount(w.readings))}</span></div>
          <div class="ah-c ah-c--num" role="cell"><span class="ah-dim" title="Not a posting service">${ABSENT}</span></div>
          <div class="ah-c ah-c--by" role="cell">${w.collectedBy && w.collectedBy.words ? escapeHtml(w.collectedBy.words) : `<span class="ah-dim" title="Not recorded">${ABSENT}</span>`}</div>
          <div class="ah-c ah-c--more" role="cell"></div>
        </div>`).join('')}
    </div>` : '';
  const empty = !(data.accounts || []).length && !draftOnlyRows(drawer, known)
    ? `<p class="ah-state">No accounts yet. Add the first account this artist posts on.</p>` : '';
  return `
    <div class="ah-plate">
      <div class="ah-table" role="table" aria-label="${escapeHtml(artistName(drawer))} accounts and history">
        ${head}
        ${empty}
        ${body}
        ${groups.length ? '' : `<div class="ah-group" role="rowgroup">${draftOnlyRows(drawer, known)}</div>`}
        ${whole}
        ${orphanSpanRows(drawer, known)}
      </div>
      <div class="ah-plate__foot">${addAccountForm(drawer)}</div>
      ${renderToolsStrip(drawer, artistName(drawer))}
    </div>`;
}

// ---------------------------------------------------------------------------
// Add mode: the draft editor
// ---------------------------------------------------------------------------

function renderAddEditor(drawer) {
  const rows = Object.entries(drawer.draft.platforms || {})
    .filter(([, cfg]) => cfg && cfg.enabled)
    .map(([key, cfg]) => `
      <div class="ah-newrow" data-platform-row="${escapeHtml(key)}">
        <span class="ah-newrow__p">${sourceGlyph(key, { size: 'row', label: false })}${escapeHtml(platformName(key))}</span>
        <label class="ah-field ah-field--grow"><span class="ah-field__l">${escapeHtml(handleHint(key))}</span>
          <input class="ah-input" type="text" value="${escapeHtml(cfg.username || '')}" placeholder="${escapeHtml(handleHint(key))}"
                 data-action="artist-drawer-field" data-field="platform-username" data-platform="${escapeHtml(key)}" /></label>
        <label class="ah-field ah-field--grow"><span class="ah-field__l">Profile link (optional)</span>
          <input class="ah-input" type="url" value="${escapeHtml(cfg.url || '')}" placeholder="https://…"
                 data-action="artist-drawer-field" data-field="platform-url" data-platform="${escapeHtml(key)}" /></label>
        <button type="button" class="ah-more" data-action="artist-drawer-remove-platform" data-platform="${escapeHtml(key)}" aria-label="Remove ${escapeHtml(platformName(key))}"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button>
      </div>`).join('');
  return `
    <div class="ah-plate">
      <p class="ah-lede">Add each account ${escapeHtml(firstWord(artistName(drawer)) === 'this' ? 'the artist' : firstWord(drawer.draft.name))} posts on. Instagram and Facebook need a sign-in on this Mac; TikTok public profiles do not.</p>
      ${rows || '<p class="ah-state">No accounts yet.</p>'}
      <div class="ah-plate__foot">${addAccountForm(drawer)}</div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Personas tab
// ---------------------------------------------------------------------------

function renderPersonasTab(drawer) {
  const h = drawer.history;
  if (!h || h.status !== 'ready' || !h.data) return renderAccountsTab(drawer);
  const personas = h.data.personas || [];
  const accounts = h.data.accounts || [];
  const pe = drawer.personaEdit || null;
  const list = personas.map((p) => {
    const mine = accounts.filter((a) => a.personaId === p.id);
    const editing = pe && pe.id === p.id;
    return `
      <div class="ah-persona">
        <div class="ah-persona__h">
          ${editing
    ? `<input class="ah-input" id="ah-persona-input" type="text" value="${escapeHtml(pe.value || '')}" data-action="ah-persona-field" aria-label="Name" />
             <button type="button" class="ah-btn" data-action="ah-persona-save">Save</button>
             <button type="button" class="ah-btn ah-btn--ghost" data-action="ah-persona-cancel">Cancel</button>`
    : `<span class="ah-persona__n">${escapeHtml(p.name)}</span>${p.isPrimary ? '<span class="ah-tag">primary</span>' : ''}
             <button type="button" class="ah-link" data-action="ah-persona-rename" data-persona-id="${escapeHtml(p.id)}">Rename</button>`}
        </div>
        ${mine.length
    ? `<ul class="ah-persona__list" aria-label="${escapeHtml(`${fmtCount(mine.length)} account${mine.length === 1 ? '' : 's'} under ${p.name}`)}">${mine.map((a) => `<li>${sourceGlyph(a.platformKey, { size: 'micro', label: true })}<span>${escapeHtml(accountDisplayHandle(a.handle) || platformName(a.platformKey))}</span></li>`).join('')}</ul>`
    : '<p class="ah-persona__a">No accounts under this name.</p>'}
      </div>`;
  }).join('');
  const creating = pe && pe.id === null;
  return `
    <div class="ah-plate">
      <p class="ah-lede">A persona is a name an artist posts under. Streaming always counts for the whole artist; only social accounts sit under a name. Move an account from its ⋯ menu on the Accounts tab.</p>
      ${list || '<p class="ah-state">No names yet.</p>'}
      <div class="ah-plate__foot">
        ${creating
    ? `<div class="ah-persona__h"><input class="ah-input" id="ah-persona-input" type="text" value="${escapeHtml(pe.value || '')}" placeholder="Name" data-action="ah-persona-field" aria-label="New name" />
             <button type="button" class="ah-btn" data-action="ah-persona-save">Add</button>
             <button type="button" class="ah-btn ah-btn--ghost" data-action="ah-persona-cancel">Cancel</button></div>`
    : '<button type="button" class="ah-add" data-action="ah-persona-new"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 2v8M2 6h8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>New name…</button>'}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Capture sign-ins tab
// ---------------------------------------------------------------------------

function signinPill(status, key) {
  const isTikTok = basePlatform(key) === 'tiktok';
  if (status && status.busy) return `<span class="am-pill busy">${escapeHtml(status.busy)}…</span>`;
  if (status && status.shared) return '<span class="am-pill">Shared sign-in · not signed out</span>';
  if (status && status.error) return `<span class="am-pill bad">${escapeHtml(status.error)}</span>`;
  if (status && status.checked) {
    const age = status.checkedAt ? formatRelativeTime(status.checkedAt) : null;
    const label = status.valid ? 'Signed in' : (isTikTok ? 'Not signed in (public profile)' : 'Not signed in');
    const cls = status.valid ? 'good' : (isTikTok ? '' : 'bad');
    return `<span class="am-pill ${cls}">${escapeHtml(label)}</span>${age ? ` <span class="ah-dim">checked ${escapeHtml(age)}</span>` : ''}`;
  }
  return '<span class="am-pill">Not checked</span>';
}

function renderSigninsTab(drawer) {
  const bases = new Set();
  for (const [key, cfg] of Object.entries(drawer.draft.platforms || {})) {
    if (cfg && cfg.enabled && supportsSessionControls(key)) bases.add(basePlatform(key));
  }
  const rows = Array.from(bases).map((base) => {
    const status = drawer.sessionState && drawer.sessionState[base];
    const isTikTok = base === 'tiktok';
    return `
      <div class="ah-signin">
        <span class="ah-signin__p">${sourceGlyph(base, { size: 'row', label: false })}${escapeHtml(platformName(base))}</span>
        <span class="ah-signin__s">${signinPill(status, base)}</span>
        <span class="ah-signin__b">
          <button type="button" class="ah-btn ah-btn--ghost" data-action="artist-session-check" data-platform="${escapeHtml(base)}">Check</button>
          <button type="button" class="ah-btn ah-btn--ghost" data-action="artist-session-login" data-platform="${escapeHtml(base)}">${isTikTok ? 'Sign in (optional)' : 'Sign in'}</button>
          <button type="button" class="ah-btn ah-btn--ghost" data-action="artist-session-logout" data-platform="${escapeHtml(base)}"
                  title="One sign-in is shared by every artist on this Mac, so this signs out all of them, not just this one.">Sign out (all artists)</button>
        </span>
        ${status && status.shared && status.message ? `<p class="ah-signin__note">${escapeHtml(status.message)}</p>` : ''}
      </div>`;
  }).join('');
  return `
    <div class="ah-plate">
      <p class="ah-lede">Sign-ins are shared by every artist on this Mac: one Instagram sign-in covers them all, so signing out signs out every artist. TikTok public profiles need no sign-in.</p>
      ${rows || '<p class="ah-state">None of this artist’s accounts needs a sign-in.</p>'}
    </div>`;
}

// ---------------------------------------------------------------------------
// Honest removal (w0-11 dry run, extended in w1e)
// ---------------------------------------------------------------------------

function plural(n, one, many) {
  return `${fmtCount(n)} ${n === 1 ? one : many}`;
}

// Pure: preview payload → the confirmation's sentences. A null count means
// "couldn't count" and is left out of the list — never shown as 0.
export function describeRemoval(preview) {
  const permanent = 'This can’t be undone. Insight history (past alerts) is kept; everything listed is deleted.';
  if (!preview || preview.status === 'loading') {
    return { status: 'loading', counts: 'Counting what this Mac holds for this artist…', extra: '', span: '', permanent };
  }
  const data = preview.data;
  const summary = data && data.counted ? data.summary : null;
  if (preview.status !== 'ready' || !summary) {
    return {
      status: 'error',
      counts: 'Couldn’t count this artist’s history. If the deletion can’t finish, nothing is removed.',
      extra: '',
      span: '',
      permanent,
    };
  }
  const has = (v) => typeof v === 'number' && Number.isFinite(v);
  const main = [
    has(summary.posts) ? plural(summary.posts, 'post', 'posts') : null,
    has(summary.dailyReadings) ? plural(summary.dailyReadings, 'daily reading', 'daily readings') : null,
    has(summary.releases) ? plural(summary.releases, 'release', 'releases') : null,
    has(summary.notes) ? plural(summary.notes, 'note', 'notes') : null,
    has(summary.goals) ? plural(summary.goals, 'goal', 'goals') : null,
  ].filter(Boolean);
  const also = [
    has(summary.comments) && summary.comments > 0 ? plural(summary.comments, 'comment', 'comments') : null,
    has(summary.pitchRows) && summary.pitchRows > 0 ? plural(summary.pitchRows, 'pitch record', 'pitch records') : null,
    has(summary.savedQuestions) && summary.savedQuestions > 0 ? plural(summary.savedQuestions, 'saved question', 'saved questions') : null,
  ].filter(Boolean);
  const counts = main.length
    ? `This permanently deletes ${main.join(', ')} on this Mac.`
    : 'This permanently deletes everything this Mac holds for this artist.';
  const extra = `Also deleted: ${also.length ? `${also.join(', ')}, ` : ''}audience and release captures, personas${data.dataFolder ? ', and the artist’s data folder' : ''}.`;
  const span = data.span && data.span.firstCapture
    ? `Their daily readings run from ${fmtDay(data.span.firstCapture)} to ${fmtDay(data.span.lastCapture)}.`
    : '';
  return { status: 'ready', counts, extra, span, permanent };
}

function renderRemoveAlert(drawer) {
  const name = artistName(drawer);
  const preview = drawer.removalPreview && drawer.removalPreview.accountId === drawer.accountId ? drawer.removalPreview : null;
  const copy = describeRemoval(preview);
  const rows = removalCountRows(preview && preview.status === 'ready' ? preview.data : null, drawer.removeExtras || null);
  const showAll = !!drawer.showAllCounts;
  const typed = String(drawer.removeTyped || '');
  const match = typed.trim().toLowerCase() === String(name).trim().toLowerCase() && typed.trim() !== '';
  const busy = !!drawer.busy;
  const exportBusy = !!drawer.exportBusy;
  let list;
  if (copy.status === 'loading') {
    list = `<p class="ah-alert__p" aria-live="polite">${escapeHtml(copy.counts)}</p>`;
  } else if (copy.status === 'error') {
    list = `<p class="ah-alert__p" role="alert">${escapeHtml(copy.counts)}</p>`;
  } else {
    const main = rows.main.map((r) => `<li><span class="n">${escapeHtml(r.count)}</span> ${escapeHtml(r.label)}</li>`).join('');
    const all = showAll
      ? `<ul class="ah-alert__all" id="ah-all-counts">${rows.all.map((r) => `<li><span>${escapeHtml(r.label)}</span><span class="n">${escapeHtml(r.count)}</span></li>`).join('')}</ul>`
      : '';
    list = `
      <p class="ah-alert__p">This deletes everything this Mac holds for ${escapeHtml(name)}, including:</p>
      <ul class="ah-alert__main">${main}</ul>
      <button type="button" class="ah-link" data-action="ah-show-all-counts" aria-expanded="${showAll ? 'true' : 'false'}" aria-controls="ah-all-counts">${showAll ? 'Show less' : `Show everything (${escapeHtml(fmtCount(rows.all.length))} kinds of record)`}</button>
      ${all}
      ${copy.span ? `<p class="ah-alert__p ah-dim">${escapeHtml(copy.span)}</p>` : ''}`;
  }
  return `
    <div class="ah-alert-scrim" aria-hidden="true"></div>
    <div class="ah-alert" role="alertdialog" aria-modal="true" aria-labelledby="ah-alert-t" aria-describedby="ah-alert-d">
      <h3 class="ah-alert__t" id="ah-alert-t">Remove ${escapeHtml(name)} from this Mac?</h3>
      <div class="ah-alert__d" id="ah-alert-d">
        ${list}
        <p class="ah-alert__p"><strong>This can’t be undone.</strong> Insight history (past alerts) is kept.</p>
      </div>
      <div class="ah-alert__export">
        <button type="button" class="ah-btn ah-btn--ghost" data-action="artist-drawer-export-first" ${exportBusy || busy ? 'disabled' : ''}>${exportBusy ? 'Exporting…' : `Export ${escapeHtml(firstWord(name))} first…`}</button>
        <span class="ah-dim">${drawer.exportedPath ? `Backup saved to ${escapeHtml(drawer.exportedPath)}.` : 'Saves the whole workspace (every artist) as a .zip.'}</span>
      </div>
      <label class="ah-field ah-alert__type"><span class="ah-field__l">Type ${escapeHtml(name)} to confirm</span>
        <input id="ah-remove-typed" class="ah-input" type="text" value="${escapeHtml(typed)}" autocomplete="off" spellcheck="false"
               data-action="ah-remove-typed" aria-label="Type ${escapeHtml(name)} to confirm" /></label>
      ${drawer.error ? `<p class="ah-err" role="alert">${escapeHtml(drawer.error)}</p>` : ''}
      <div class="ah-alert__b">
        <button type="button" class="ah-btn ah-btn--ghost" data-action="artist-drawer-remove-cancel">Cancel</button>
        <button type="button" class="ah-btn ah-btn--danger" data-action="artist-drawer-remove-confirm" ${match && !busy && !exportBusy && copy.status !== 'loading' ? '' : 'disabled'}>${busy ? 'Removing…' : `Remove ${escapeHtml(name)}`}</button>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Footer
// ---------------------------------------------------------------------------

function renderFoot(drawer) {
  const editing = drawer.mode === 'edit';
  const dirty = draftIsDirty(drawer);
  const busy = !!drawer.busy && !drawer.confirmRemove;
  const remove = editing
    ? `<button type="button" class="ah-remove" data-action="artist-drawer-remove">Remove ${escapeHtml(artistName(drawer))}…</button>`
    : '';
  // macOS sheet grammar: Cancel discards, Done keeps. Done saves whatever the
  // draft holds (typing never re-renders, so its label cannot be trusted to
  // know); it reads "Save changes" when the sheet already knows it is dirty.
  const primary = editing
    ? `<button type="button" class="ah-btn ah-btn--ghost" data-action="artist-drawer-close">Cancel</button>
       <button type="button" class="ah-btn ah-btn--primary" data-action="ah-done" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : (dirty ? 'Save changes' : 'Done')}</button>`
    : `<button type="button" class="ah-btn ah-btn--ghost" data-action="artist-drawer-close">Cancel</button>
       <button type="button" class="ah-btn ah-btn--primary" data-action="artist-drawer-submit" ${busy ? 'disabled' : ''}>${busy ? 'Adding…' : 'Add artist'}</button>`;
  return `
    <footer class="ah-foot">
      <div class="ah-foot__l">${remove}</div>
      ${drawer.error && !drawer.confirmRemove ? `<p class="ah-err" role="alert">${escapeHtml(drawer.error)}</p>` : ''}
      <div class="ah-foot__r">${primary}</div>
    </footer>`;
}

// ---------------------------------------------------------------------------
// Main render
// ---------------------------------------------------------------------------

function enterAttrs(drawer, now) {
  const at = Number(drawer.openedAt);
  if (!Number.isFinite(at)) return '';
  const t = (typeof now === 'number' ? now : Date.now()) - at;
  if (t >= ENTER_MS || t < 0) return '';
  const o = drawer.origin && Number.isFinite(drawer.origin.x) && Number.isFinite(drawer.origin.y)
    ? `--ah-ox:${Math.round(drawer.origin.x)}px;--ah-oy:${Math.round(drawer.origin.y)}px;` : '';
  return ` data-enter="1" style="--ah-elapsed:-${Math.round(t)}ms;${o}"`;
}

export function renderAccountsHistorySheet(drawer, { now = null } = {}) {
  if (!drawer) return '';
  const editing = drawer.mode === 'edit';
  const tab = editing ? (drawer.tab || 'accounts') : 'accounts';
  let panel;
  if (!editing) panel = renderAddEditor(drawer);
  else if (tab === 'personas') panel = renderPersonasTab(drawer);
  else if (tab === 'signins') panel = renderSigninsTab(drawer);
  else panel = renderAccountsTab(drawer);
  const title = editing ? `${artistName(drawer)} · accounts and history` : 'Add artist';
  const enter = enterAttrs(drawer, now);
  // The backdrop is a SEPARATE element carrying the close action; the sheet
  // itself carries no data-action, so a click inside never closes it.
  return `
    <div class="am-overlay ah-overlay"${enter}>
      <div class="am-backdrop" data-action="artist-drawer-close" aria-hidden="true"></div>
      <div class="am-modal lg lg--overlay" data-glass role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" aria-describedby="ah-sub" data-mode="${editing ? 'edit' : 'add'}">
        <div class="lg__content am-modal__content">
          ${renderHead(drawer)}
          ${renderTabs(drawer)}
          <div class="ah-body" id="ah-panel" role="${editing ? 'tabpanel' : 'group'}"${editing ? ` aria-labelledby="ah-tab-${tab}"` : ''} data-scroll-preserve="artist-modal-body">
            ${panel}
          </div>
          ${renderFoot(drawer)}
          ${drawer.confirmRemove && editing ? renderRemoveAlert(drawer) : ''}
        </div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Sheet-local actions (ctx = the app state; ctx._render repaints). The
// spine-dependent verbs (save, remove, move, hide, sessions) live in
// overlays/artist-window-actions.js.
// ---------------------------------------------------------------------------

function _rerender(ctx) {
  if (ctx && typeof ctx._render === 'function') ctx._render();
}

async function _fetchRemovalPreview(accountId) {
  try {
    if (typeof window === 'undefined' || !window.api || !window.api.accounts
      || typeof window.api.accounts.removalPreview !== 'function') {
      return { status: 'error', accountId };
    }
    const res = await window.api.accounts.removalPreview(accountId);
    if (!res || res.error || !res.ok) return { status: 'error', accountId };
    return { status: res.counted ? 'ready' : 'error', accountId, data: res };
  } catch (_) {
    return { status: 'error', accountId };
  }
}

async function _fetchRemovalExtras(accountId, drawer) {
  const extras = { releaseWindows: null, hiddenSpans: null };
  try {
    const rw = window.api && window.api.v2 && window.api.v2.releaseWindows;
    if (rw && typeof rw.list === 'function') {
      const r = await rw.list(accountId);
      if (r && r.ok && r.available) extras.releaseWindows = Array.isArray(r.windows) ? r.windows.length : null;
    }
  } catch (_) { /* stays null: "couldn't count" */ }
  const h = drawer && drawer.history && drawer.history.status === 'ready' ? drawer.history.data : null;
  if (h && Array.isArray(h.hiddenSpans)) extras.hiddenSpans = h.hiddenSpans.length;
  try { extras.pins = pinsForArtist(accountId).length; } catch (_) { extras.pins = null; }
  return extras;
}

function _focusSoon(selector) {
  if (typeof requestAnimationFrame !== 'function' || typeof document === 'undefined') return;
  requestAnimationFrame(() => {
    const el = document.querySelector(selector);
    if (el && typeof el.focus === 'function') el.focus();
  });
}

export const accountsHistoryActions = {
  // Open the removal alert and load the dry-run counts behind it.
  'artist-drawer-remove': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer || drawer.mode !== 'edit' || !drawer.accountId) return;
    const accountId = drawer.accountId;
    drawer.confirmRemove = true;
    drawer.error = null;
    drawer.removeTyped = '';
    drawer.showAllCounts = false;
    drawer.menuKey = null;
    drawer.removalPreview = { status: 'loading', accountId };
    _rerender(ctx);
    _focusSoon('#ah-remove-typed');
    const [next, extras] = await Promise.all([
      _fetchRemovalPreview(accountId),
      _fetchRemovalExtras(accountId, drawer).catch(() => null),
    ]);
    // The sheet may have closed or switched artist while counting.
    if (ctx.artistDrawer !== drawer || drawer.accountId !== accountId) return;
    drawer.removalPreview = next;
    drawer.removeExtras = extras;
    _rerender(ctx);
  },

  // "Export {name} first…" — the whole-workspace export, with the board.
  'artist-drawer-export-first': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer || drawer.exportBusy) return;
    drawer.exportBusy = true;
    _rerender(ctx);
    try {
      const result = await exportWorkspaceWithBoard();
      if (result && result.ok) {
        drawer.exportedPath = result.path || null;
        // Audit fix 2026-09-25 (L3): the database exported; say so when the
        // Today layout and pins were left out.
        if (result.boardSkipped) showToast('warn', `Backup saved to ${result.path}. The Today layout and pins were left out: ${result.boardSkipped}`);
        else showToast('success', `Backup saved to ${result.path}`);
      } else if (!(result && result.canceled)) {
        showToast('error', `Backup failed: ${(result && result.error) || 'unknown error'}. Nothing was deleted.`);
      }
    } catch (_) {
      showToast('error', 'Couldn’t save a backup right now. Nothing was deleted.');
    } finally {
      if (ctx.artistDrawer === drawer) drawer.exportBusy = false;
    }
    _rerender(ctx);
  },

  'ah-tab': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    const tab = target && target.dataset ? target.dataset.tab : null;
    if (!drawer || !['accounts', 'personas', 'signins'].includes(tab)) return;
    drawer.tab = tab;
    drawer.menuKey = null;
    _rerender(ctx);
  },

  'ah-menu': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    const key = target && target.dataset ? target.dataset.platform : null;
    if (!drawer || !key) return;
    drawer.menuKey = drawer.menuKey === key ? null : key;
    _rerender(ctx);
    if (drawer.menuKey) _focusSoon(`[data-account-row="${key}"] .ah-menu__i`);
  },

  'ah-edit-handle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    const key = target && target.dataset ? target.dataset.platform : null;
    if (!drawer || !key) return;
    if (!drawer.draft.platforms[key]) drawer.draft.platforms[key] = { enabled: true, username: '', url: '' };
    drawer.editKey = key;
    drawer.menuKey = null;
    _rerender(ctx);
    _focusSoon(`[data-platform-row="${key}"] input[data-field="platform-username"]`);
  },

  'ah-edit-done': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer) return;
    drawer.editKey = null;
    _rerender(ctx);
  },

  'ah-stop-tracking': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    const key = target && target.dataset ? target.dataset.platform : null;
    if (!drawer || !key || !drawer.draft.platforms[key]) return;
    drawer.draft.platforms[key].enabled = false;
    drawer.menuKey = null;
    _rerender(ctx);
  },

  'ah-keep-tracking': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    const key = target && target.dataset ? target.dataset.platform : null;
    if (!drawer || !key || !drawer.draft.platforms[key]) return;
    drawer.draft.platforms[key].enabled = true;
    drawer.menuKey = null;
    _rerender(ctx);
  },

  'ah-add-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer) return;
    drawer.adding = { base: 'instagram', username: '' };
    _rerender(ctx);
    _focusSoon('#ah-add-handle');
  },

  'ah-add-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer) return;
    drawer.adding = null;
    _rerender(ctx);
  },

  'ah-add-field': (target, ctx, eventType) => {
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer || !drawer.adding || !target || !target.dataset) return;
    if (target.dataset.field === 'base') {
      if (eventType !== 'change') return;
      if (BASE_PLATFORMS.includes(target.value)) drawer.adding.base = target.value;
      _rerender(ctx);
      return;
    }
    // Typing never re-renders (the field would lose focus).
    drawer.adding.username = target.value || '';
  },

  'ah-remove-typed': (target, ctx) => {
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer || !target) return;
    drawer.removeTyped = target.value || '';
    // Enable Remove in place (no re-render while typing).
    const name = String(artistName(drawer)).trim().toLowerCase();
    const ok = drawer.removeTyped.trim().toLowerCase() === name && drawer.removeTyped.trim() !== '';
    const btn = typeof target.closest === 'function' && target.closest('.ah-alert')
      ? target.closest('.ah-alert').querySelector('[data-action="artist-drawer-remove-confirm"]') : null;
    const loading = drawer.removalPreview && drawer.removalPreview.status === 'loading';
    if (btn) btn.disabled = !(ok && !drawer.busy && !drawer.exportBusy && !loading);
  },

  'ah-show-all-counts': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer) return;
    drawer.showAllCounts = !drawer.showAllCounts;
    _rerender(ctx);
  },

  'ah-persona-new': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer) return;
    drawer.personaEdit = { id: null, value: '' };
    _rerender(ctx);
    _focusSoon('#ah-persona-input');
  },

  'ah-persona-rename': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    const id = target && target.dataset ? target.dataset.personaId : null;
    const h = drawer && drawer.history && drawer.history.data;
    const p = h && Array.isArray(h.personas) ? h.personas.find((x) => x.id === id) : null;
    if (!drawer || !p) return;
    drawer.personaEdit = { id, value: p.name };
    _rerender(ctx);
    _focusSoon('#ah-persona-input');
  },

  'ah-persona-field': (target, ctx) => {
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer || !drawer.personaEdit || !target) return;
    drawer.personaEdit.value = target.value || '';
  },

  'ah-persona-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const drawer = ctx && ctx.artistDrawer;
    if (!drawer) return;
    drawer.personaEdit = null;
    _rerender(ctx);
  },
};

registerActions(accountsHistoryActions);

// The name the w0-11 tests and older callers import.
export const artistModalActions = accountsHistoryActions;
export const renderArtistModal = renderAccountsHistorySheet;
