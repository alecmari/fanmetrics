// screens/settings/pages/calendars.js — Settings › Calendars (1.7 U7,
// .sa-work/UI-17-BUILD-PLAN.md §2 U7, mock frame calendar-settings-*).
//
// "Which calendars does this Mac read, and whose events do they hold?"
//   · Google Calendar — account + read status, Read now, Sign out; Sign in
//     again on a lapsed sign-in (NEEDS_REAUTH_MESSAGE). With no OAuth client
//     (owner gate G1) ONE line and no button: this page never calls Google.
//   · Calendars — tick (read / don't read), kind, whose (an artist, or From
//     the title) per calendar → calendar:source-set (re-files at once).
//   · Title rules — phrase → artist → calendar:title-rules-set ("N events moved").
//   · Listing pages — per-artist Songkick / Bandsintown / AllEvents pages and
//     billed-as names that use an artist's pages → calendar:listing-pages-set
//     (https on the site's own domain only; a refusal shows its message).
//
// Calendars are per Mac (LOCAL_ONLY), so readers get the same page.
// Wide screens add content: the listing pages move beside the calendars once
// the page is wide enough (container query in 22-settings-calendars.css).
//
// Every value is escaped: calendar names and phrases come from Google or the
// owner, URLs from settings. Actions are route-scoped to 'settings' and
// registered here (the workspace section's precedent), all `cs-*`.

import { registerSettingsSection } from '../view.js';
import { head, SCOPE_MAC, UNREAD_TEXT } from '../row.js';
import { registerRouteActions } from '../../../core/events.js';
import { escapeHtml } from '../../../lib.js';
import { icon } from '../../../icons.js';
import { infoTip } from '../../../components/figure-kit.js';
import { artistHue } from '../../../components/kit/tile.js';
import { selectWidget } from '../../../components/dropdown.js';
import { showToast } from '../../../core/toast.js';
import { layerAbove } from '../../../core/focus-layers.js';
import {
  loadCalendarSettings, buildCalendarSettingsVM, KIND_OPTIONS, LISTING_SITES, FROM_TITLE, FROM_TITLE_LABEL,
  NEEDS_REAUTH_MESSAGE, NOT_CONFIGURED_TEXT, displayUrl, normaliseUrl, withListingUrl, withBilledAs,
  savedRemapToast, readResultText,
} from '../../../adapters/calendar-settings-adapter.js';

const e = (v) => escapeHtml(v == null ? '' : String(v));

function artistsOf(vm, ctx) {
  const ws = (ctx && ctx.workspace) || (vm && vm.workspace) || null;
  return ws && Array.isArray(ws.artists) ? ws.artists : [];
}

// One-letter disc, as in the mock. The hue is the kit's one artist hue
// (components/kit/tile.js artistHue, ruling R79; 1.9 Task 15 — it used to be
// read out of ui.js avatar()'s markup by regex), so an artist keeps the same
// colour as everywhere else; the glyph is one letter so it fits a 20 px circle
// at the 12 px floor.
export function disc(name) {
  const n = String(name || '').trim();
  if (!n) return '';
  const hue = artistHue(n);
  const letter = Array.from(n)[0].toUpperCase();
  return `<span class="avatar-chip cs-av" style="--av-h:${hue}" title="${e(n)}" aria-hidden="true">${e(letter)}</span>`;
}

function who(name) {
  if (!name) return '';
  return `${disc(name)}<span class="cs-who-name">${e(name)}</span>`;
}

function btn(action, label, { tone = '', data = {}, aria = '' } = {}) {
  const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${e(v)}"`).join('');
  return `<button type="button" class="sn-btn${tone ? ` sn-${tone}` : ''} cs-btn" data-action="${e(action)}"${attrs}`
    + `${aria ? ` aria-label="${e(aria)}"` : ''}>${e(label)}</button>`;
}

function unread(what) {
  return `<div class="cs-unread"><span>${e(UNREAD_TEXT)}</span><span aria-hidden="true"> · </span>`
    + btn('sn-retry-read', 'Retry', { tone: 'ghost', aria: `Retry reading ${what}` }) + '</div>';
}

function group(id, title, kick, tip, body) {
  return `<section class="sn-panel cs-group" data-panel="${e(id)}" aria-labelledby="cs-h-${e(id)}">`
    + `<div class="sn-phead"><div class="cs-ptrow"><h2 class="sn-pt" id="cs-h-${e(id)}">${e(title)}</h2>`
    + (kick ? `<span class="cs-kick">${e(kick)}</span>` : '')
    + infoTip(tip, { label: title })
    + '</div></div>'
    + body
    + '</section>';
}

// ── Google Calendar account ─────────────────────────────────────────────────

function accountCard(vm) {
  const a = vm.account;
  const glyph = `<span class="cs-acc-ic" aria-hidden="true">${icon('calendar', { size: 18 })}</span>`;
  let line = '';
  let actions = '';
  let warn = '';
  if (a.state === 'unread') {
    return `<div class="sn-plate cs-acc">${glyph}<div class="cs-acc-txt"><div class="cs-acc-t">Google Calendar</div>${unread('the Google Calendar status')}</div></div>`;
  }
  if (a.state === 'not-configured') {
    line = `<span>${e(NOT_CONFIGURED_TEXT)}</span>`;
  } else if (a.state === 'not-connected') {
    line = '<span>Not signed in</span>';
    actions = btn('cs-connect', 'Connect Google Calendar');
  } else {
    // One account: the mock's calm "Signed in" (the address on hover). Two
    // or more: name them, so each Sign out is unambiguous.
    const parts = [];
    if (a.accounts.length > 1) parts.push(`<span class="cs-acc-mail">${e(a.accounts.join(', '))}</span>`);
    else if (a.accounts.length === 1) parts.push(`<span class="cs-acc-mail" title="${e(a.accounts[0])}">Signed in</span>`);
    parts.push('<span>read only</span>');
    parts.push(a.readAgo
      ? `<span class="cs-acc-read">${icon('refresh', { size: 12 })}<span>read ${e(a.readAgo)}</span></span>`
      : '<span>not read yet</span>');
    line = parts.join('<span class="cs-dot" aria-hidden="true">·</span>');
    if (a.state === 'reauth') {
      warn = `<p class="cs-warn" role="status">${icon('alert-triangle', { size: 14 })}<span>${e(NEEDS_REAUTH_MESSAGE)}</span></p>`;
      if (a.configured) actions += btn('cs-connect', 'Sign in again');
    } else {
      actions += btn('cs-read-now', 'Read now', { tone: 'ghost' });
    }
    for (const mail of a.accounts) {
      actions += btn('cs-disconnect', a.accounts.length > 1 ? `Sign out ${mail}` : 'Sign out', {
        tone: 'ghost cs-quiet', data: { email: mail }, aria: a.accounts.length > 1 ? `Sign out ${mail}` : 'Sign out of Google Calendar',
      });
    }
  }
  return `<div class="sn-plate cs-acc${a.state === 'reauth' ? ' cs-acc--warn' : ''}">${glyph}`
    + `<div class="cs-acc-txt"><div class="cs-acc-t">Google Calendar</div><div class="cs-acc-sub">${line}</div>${warn}</div>`
    + (actions ? `<div class="cs-acc-act">${actions}</div>` : '')
    + '</div>';
}

// ── Calendars ───────────────────────────────────────────────────────────────

// First name on a closed trigger (the mock's "Delia"), unless another
// artist shares it — then the full name, so the trigger never misleads.
export function shortName(vm, name) {
  const n = String(name || '').trim();
  const first = n.split(/\s+/)[0] || n;
  const clash = (vm.artists || []).some((a) => a.name !== n && String(a.name).split(/\s+/)[0] === first);
  return clash ? n : first;
}

function whoseOptions(vm) {
  return [{ value: FROM_TITLE, label: FROM_TITLE_LABEL }, ...vm.artists.map((a) => ({ value: a.id, label: a.name }))];
}

function calendarsGroup(vm) {
  const c = vm.calendars;
  const tip = 'Ticked calendars are read, at most every 15 minutes. Whose says which artist an event belongs to; '
    + 'From the title uses the title rules below. A change re-files that calendar’s events at once.';
  if (!c) return group('cs-cals', 'Calendars to read', '', tip, `<div class="sn-plate cs-pad">${unread('your calendars')}</div>`);
  if (!c.rows.length) {
    const why = vm.account.state === 'not-configured'
      ? 'None yet.'
      : 'None yet. They appear here after you sign in.';
    return group('cs-cals', 'Calendars to read', '', tip, `<div class="sn-plate cs-pad"><p class="cs-none">${e(why)}</p></div>`);
  }
  const head = '<thead><tr><th class="cs-c-tick"><span class="cs-sr">Read</span></th><th class="cs-c-name">Calendar</th><th class="cs-c-kind">Kind</th><th>Whose</th>'
    + (c.hasCounts ? '<th class="cs-c-n">Events</th>' : '') + '</tr></thead>';
  const rows = c.rows.map((r) => {
    const tick = `<input type="checkbox" class="cs-tick" data-action="cs-cal-tick" data-id="${e(r.id)}"${r.enabled ? ' checked' : ''}`
      + ` aria-label="${e(`Read ${r.name}`)}">`;
    // The failure line sits under the name (never beside it, where a long
    // name would clip it away and a stopped calendar would look healthy).
    const err = r.enabled && r.lastError && !r.needsReauth
      ? `<span class="cs-cal-err" title="${e(r.lastError)}">${icon('alert-triangle', { size: 12 })}<span>Last read failed</span></span>`
      : '';
    const name = `<span class="cs-cal-cell"><span class="cs-cal-name" title="${e(r.name)}">${e(r.name)}</span>${err}</span>`;
    if (!r.enabled) {
      return `<tr class="cs-off"><td class="cs-c-tick">${tick}</td><td>${name}</td><td colspan="2" class="cs-dim">Don’t read</td>`
        + (c.hasCounts ? '<td class="cs-c-n"><span class="cs-dim">—</span></td>' : '') + '</tr>';
    }
    const kind = selectWidget('cs-cal-kind', KIND_OPTIONS, r.kind || 'shows', {
      ariaLabel: `Kind of ${r.name}`, dataAttrs: { id: r.id }, size: 'sm',
    });
    const whose = selectWidget('cs-cal-whose', whoseOptions(vm), r.accountId || FROM_TITLE, {
      ariaLabel: `Whose events are in ${r.name}`, dataAttrs: { id: r.id }, size: 'sm',
      // First name only on the closed trigger, as in the mock; the menu keeps full names.
      triggerLabel: r.artistName ? shortName(vm, r.artistName) + (r.billedAs ? ` · billed as ${r.billedAs}` : '') : null,
    });
    // The trigger leads with what it means: ✦ for From the title, the
    // artist's disc otherwise (an overlay; the shared dropdown takes text only).
    const glyph = r.accountId && r.artistName ? disc(r.artistName)
      : (r.accountId ? '' : `<span class="cs-sel-ic">${icon('sparkles', { size: 14 })}</span>`);
    const n = c.hasCounts ? `<td class="cs-c-n">${r.eventCount == null ? '<span class="cs-dim">—</span>' : e(r.eventCount)}</td>` : '';
    return `<tr><td class="cs-c-tick">${tick}</td><td>${name}</td><td class="cs-c-sel">${kind}</td><td class="cs-c-sel cs-c-whose${glyph ? ' cs-has-glyph' : ''}">${glyph ? `<span class="cs-sel-glyph" aria-hidden="true">${glyph}</span>` : ''}${whose}</td>${n}</tr>`;
  }).join('');
  return group('cs-cals', 'Calendars to read', `${c.ticked} of ${c.total} read`, tip,
    `<div class="sn-plate cs-tablewrap"><table class="cs-table cs-cals">${head}<tbody>${rows}</tbody></table></div>`);
}

// ── Title rules ─────────────────────────────────────────────────────────────

function artistPicker(action, vm, current, aria) {
  const opts = vm.artists.map((a) => ({ value: a.id, label: a.name }));
  if (!opts.length) return '';
  return selectWidget(action, opts, current || opts[0].value, { ariaLabel: aria, size: 'sm' });
}

// A rule whose account is not one of the workspace's artists: a menu that
// says so and lets the owner point it at an artist (never only remove).
function unresolvedPicker(vm, r, i) {
  if (!vm.artists.length) return '<span class="cs-dim">Not one of your artists</span>';
  const opts = [{ value: r.accountId, label: 'Not one of your artists' }, ...vm.artists.map((a) => ({ value: a.id, label: a.name }))];
  return selectWidget('cs-rule-who', opts, r.accountId, {
    ariaLabel: `Artist for ${r.phrase}`, dataAttrs: { index: i }, size: 'sm',
  });
}

function rulesGroup(vm, draft) {
  const tip = 'When an event’s title contains a phrase, the event belongs to that artist. '
    + 'Rules apply to calendars whose Whose is From the title. Changing a rule re-files events at once.';
  if (!vm.rules) return group('cs-rules', 'Title rules', '', tip, `<div class="sn-plate cs-pad">${unread('the title rules')}</div>`);
  const rows = vm.rules.map((r, i) => `<li class="cs-rule">`
    + `<span class="cs-phrase">“${e(r.phrase)}”</span>`
    + `<span class="cs-arrow" aria-hidden="true">${icon('arrow-right', { size: 14 })}</span>`
    + `<span class="cs-who">${r.artistName ? who(r.artistName) : unresolvedPicker(vm, r, i)}`
    + (r.billedAs ? `<span class="cs-billed">· billed as ${e(r.billedAs)}</span>` : '') + '</span>'
    + `<button type="button" class="cs-x" data-action="cs-rule-remove" data-index="${i}" aria-label="${e(`Remove the rule ${r.phrase}`)}">${icon('x', { size: 14 })}</button>`
    + '</li>').join('');
  let add;
  if (draft && draft.open) {
    add = '<li class="cs-rule cs-draft">'
      + `<input type="text" class="sn-txtf cs-in" data-action="cs-rule-phrase" value="${e(draft.phrase || '')}" placeholder="A phrase in the title" aria-label="Phrase" maxlength="120">`
      + `<span class="cs-arrow" aria-hidden="true">${icon('arrow-right', { size: 14 })}</span>`
      + `<span class="cs-who">${artistPicker('cs-rule-artist', vm, draft.accountId, 'Artist for this phrase')}</span>`
      + `<span class="cs-draft-act">${btn('cs-rule-add', 'Add')}${btn('cs-rule-cancel', 'Cancel', { tone: 'ghost' })}</span>`
      + '</li>';
  } else {
    add = vm.artists.length
      ? `<li class="cs-addrow"><button type="button" class="cs-add" data-action="cs-rule-open">${icon('plus', { size: 14 })}<span>Add rule</span></button></li>`
      : '';
  }
  const body = rows || add
    ? `<ul class="cs-rules" role="list">${rows}${add}</ul>`
    : '<p class="cs-none">No rules.</p>';
  return group('cs-rules', 'Title rules', '', tip, `<div class="sn-plate">${body}</div>`);
}

// ── Listing pages ───────────────────────────────────────────────────────────

function listingGroup(vm, draft, bad) {
  const tip = 'Where each artist’s shows are listed. Events link to these pages; this app does not read them. '
    + 'A billed-as name uses its artist’s pages.';
  if (!vm.listing) return group('cs-listing', 'Listing pages', '', tip, `<div class="sn-plate cs-pad">${unread('the listing pages')}</div>`);
  // The remove column exists only when a billed-as row can use it, so the
  // URL columns keep that width otherwise.
  const hasBilled = vm.listing.rows.some((r) => r.kind === 'billed');
  const head = '<thead><tr><th>Billed as</th>' + LISTING_SITES.map((s) => `<th>${e(s.label)}</th>`).join('')
    + (hasBilled ? '<th class="cs-c-x"><span class="cs-sr">Remove</span></th>' : '') + '</tr></thead>';
  const rows = vm.listing.rows.map((r) => {
    if (r.kind === 'artist') {
      const cells = LISTING_SITES.map((s) => {
        const stored = r.urls[s.key] ? displayUrl(r.urls[s.key]) : '';
        // A refused value stays as typed, marked, with its reason under it;
        // Escape puts the stored page back (data-stored).
        const isBad = !!(bad && bad.acc === r.accountId && bad.site === s.key);
        const val = isBad ? bad.text : stored;
        const errId = `cs-lperr-${r.accountId}-${s.key}`;
        return `<td${isBad ? ' class="cs-c-bad"' : ''}><input type="text" class="cs-url${val ? '' : ' cs-url--unset'}${isBad ? ' cs-url--bad' : ''}" data-action="cs-lp-url" data-acc="${e(r.accountId)}" data-site="${e(s.key)}"`
          + ` data-stored="${e(stored)}" value="${e(val)}" placeholder="Not set" spellcheck="false" title="${e(val || `${s.label} page not set`)}"`
          + ` aria-label="${e(`${s.label} page for ${r.name}`)}"`
          + (isBad ? ` aria-invalid="true" aria-describedby="${e(errId)}"` : '') + '>'
          + (isBad ? `<span class="cs-url-err" id="${e(errId)}" role="status">${e(bad.msg)}</span>` : '')
          + '</td>';
      }).join('');
      return `<tr><th scope="row" class="cs-lp-who"><span class="cs-lp-whoin">${who(r.name)}</span></th>${cells}${hasBilled ? '<td></td>' : ''}</tr>`;
    }
    const opts = vm.artists.map((a) => ({ value: a.id, label: `Use ${a.name}’s pages` }));
    // Closed trigger: first name, as in the mock ("Use Elias’s pages"); the menu keeps full names.
    const trig = r.artistName ? `Use ${shortName(vm, r.artistName)}’s pages` : null;
    if (r.artistName == null) opts.unshift({ value: r.accountId, label: 'Not one of your artists' });
    const pick = selectWidget('cs-billed-artist', opts, r.accountId, {
      ariaLabel: `Whose pages ${r.label} uses`, dataAttrs: { label: r.label }, size: 'sm', triggerLabel: trig,
    });
    const glyphName = r.artistName || r.label;
    return `<tr class="cs-lp-billed"><th scope="row" class="cs-lp-who"><span class="cs-lp-whoin">${disc(glyphName)}<span class="cs-who-name" title="${e(r.label)}">${e(r.label)}</span></span></th>`
      + `<td colspan="${LISTING_SITES.length}" class="cs-c-sel">${pick}</td>`
      + `<td class="cs-c-x"><button type="button" class="cs-x" data-action="cs-billed-remove" data-label="${e(r.label)}" aria-label="${e(`Remove ${r.label}`)}">${icon('x', { size: 14 })}</button></td></tr>`;
  }).join('');
  let add = '';
  if (draft && draft.open) {
    add = '<div class="cs-draft cs-draft--lp">'
      + `<input type="text" class="sn-txtf cs-in" data-action="cs-billed-label" value="${e(draft.label || '')}" placeholder="Billed-as name" aria-label="Billed-as name" maxlength="120">`
      + `<span class="cs-who">${artistPicker('cs-billed-draft-artist', vm, draft.accountId, 'Whose pages it uses')}</span>`
      + `<span class="cs-draft-act">${btn('cs-billed-add', 'Add')}${btn('cs-billed-cancel', 'Cancel', { tone: 'ghost' })}</span>`
      + '</div>';
  } else if (vm.artists.length) {
    add = `<div class="cs-addrow"><button type="button" class="cs-add" data-action="cs-billed-open">${icon('plus', { size: 14 })}<span>Add billed-as name</span></button></div>`;
  }
  const table = vm.listing.rows.length
    ? `<table class="cs-table cs-lp">${head}<tbody>${rows}</tbody></table>`
    : '<p class="cs-none cs-pad">No artists yet.</p>';
  return group('cs-listing', 'Listing pages', '', tip, `<div class="sn-plate cs-tablewrap">${table}${add}</div>`);
}

// ── the page ────────────────────────────────────────────────────────────────

export function renderCalendarsPage(vm, ctx) {
  const c = ctx || {};
  const st = (vm && vm.calendars) || null;
  const model = buildCalendarSettingsVM(st && st.raw ? st.raw : {}, { artists: artistsOf(vm, c), now: Date.now() });
  const drafts = (st && st.drafts) || {};
  const loaded = !!(st && st.raw);
  const pageHead = head({
    title: 'Calendars',
    sub: 'Which calendars does this Mac read, and whose events do they hold?',
    // Calendars are per Mac (events and calendar sources are LOCAL_ONLY).
    scope: SCOPE_MAC,
  });
  if (!loaded) return pageHead + '<div class="cs-page cs-loading" aria-busy="true"></div>';
  return pageHead
    + '<div class="cs-page"><div class="cs-grid">'
    + '<div class="cs-main">'
    + accountCard(model)
    + calendarsGroup(model)
    + rulesGroup(model, drafts.rule)
    + '</div>'
    + `<div class="cs-side">${listingGroup(model, drafts.billed, drafts.lpBad)}</div>`
    + '</div></div>';
}

export async function loadCalendarsPage(state) {
  if (!state) return;
  const raw = await loadCalendarSettings();
  const prev = (state.settingsChassis && state.settingsChassis.calendars) || {};
  state.settingsChassis = {
    ...(state.settingsChassis || {}),
    calendars: { raw, drafts: prev.drafts || {} },
  };
}

// ── actions (route-scoped to 'settings') ────────────────────────────────────

function api() {
  try { return window.api && window.api.v2 && window.api.v2.calendar ? window.api.v2.calendar : null; } catch (_) { return null; }
}
function slice(ctx) {
  const ch = ctx.settingsChassis || (ctx.settingsChassis = {});
  if (!ch.calendars) ch.calendars = { raw: null, drafts: {} };
  if (!ch.calendars.drafts) ch.calendars.drafts = {};
  return ch.calendars;
}
function paint(ctx) { if (typeof ctx._render === 'function') ctx._render(); }
// After a draft row opens, put the caret in its text field.
function focusSoon(action) {
  if (typeof document === 'undefined') return;
  const go = () => {
    const el = document.querySelector(`.cs-draft [data-action="${action}"]`);
    if (el && typeof el.focus === 'function') el.focus();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go); else setTimeout(go, 0);
}
async function reload(ctx) { await loadCalendarsPage(ctx); paint(ctx); }
function fail(r, fallback) {
  showToast('error', r && r.error ? String(r.error) : fallback);
}
function currentVM(ctx) {
  const s = slice(ctx);
  return buildCalendarSettingsVM(s.raw || {}, { artists: artistsOf(ctx.settingsChassis, ctx) });
}
const click = (fn) => async (t, ctx, type, ev) => { if (type && type !== 'click') return; await fn(t, ctx, ev); };
const change = (fn) => async (t, ctx, type, ev) => { if (type !== 'change') return; await fn(t, ctx, ev); };

async function saveRules(ctx, rules) {
  const a = api();
  if (!a) return false;
  const r = await a.titleRulesSet({ rules: rules.map((x) => ({ phrase: x.phrase, accountId: x.accountId })) }).catch(() => null);
  if (!r || r.ok === false) { fail(r, 'Couldn’t save the title rules.'); await reload(ctx); return false; }
  const t = savedRemapToast(r);
  showToast(t.tone, t.text);
  return true;
}

async function saveListing(ctx, next) {
  const a = api();
  if (!a) return false;
  const r = await a.listingPagesSet(next).catch(() => null);
  if (!r || r.ok === false) { fail(r, 'Couldn’t save the listing pages.'); await reload(ctx); return false; }
  return true;
}

async function setSource(ctx, payload) {
  const a = api();
  if (!a) return;
  const r = await a.sourceSet(payload).catch(() => null);
  if (!r || r.ok === false) { fail(r, 'Couldn’t change that calendar.'); await reload(ctx); return; }
  if (payload.kind !== undefined || payload.accountId !== undefined) {
    const t = savedRemapToast(r);
    showToast(t.tone, t.text);
  }
  await reload(ctx);
}

export const calendarsActions = {
  'cs-connect': click(async (_t, ctx) => {
    const a = api();
    // G1: the button is never drawn without a client; re-check the last read anyway.
    if (!a || currentVM(ctx).account.configured !== true) return;
    const r = await a.connect().catch(() => null);
    if (!r || r.ok === false) fail(r, 'Google sign-in did not finish.');
    else showToast('success', r.accountEmail ? `Signed in as ${r.accountEmail}` : 'Signed in');
    await reload(ctx);
  }),
  'cs-read-now': click(async (_t, ctx) => {
    const a = api();
    if (!a) return;
    const r = await a.read({ force: true }).catch(() => null);
    const out = readResultText(r);
    showToast(out.tone, out.text);
    await reload(ctx);
  }),
  'cs-disconnect': click(async (t, ctx) => {
    const a = api();
    const accountEmail = t.dataset.email;
    if (!a || !accountEmail) return;
    const r = await a.disconnect({ accountEmail }).catch(() => null);
    if (!r || r.ok === false) fail(r, 'Couldn’t sign out.');
    else showToast('info', 'Signed out. Its calendars stay here, not read.');
    await reload(ctx);
  }),
  'cs-cal-tick': async (t, ctx, type) => {
    if (type !== 'change' && type !== 'click') return;
    if (type === 'click') return; // the checkbox's change event carries the value
    await setSource(ctx, { sourceId: t.dataset.id, enabled: !!t.checked });
  },
  'cs-cal-kind': change(async (t, ctx) => {
    if (!t.value) return;
    await setSource(ctx, { sourceId: t.dataset.id, kind: t.value });
  }),
  'cs-cal-whose': change(async (t, ctx) => {
    await setSource(ctx, { sourceId: t.dataset.id, accountId: t.value ? t.value : null });
  }),
  'cs-rule-open': click(async (_t, ctx) => {
    const vm = currentVM(ctx);
    slice(ctx).drafts.rule = { open: true, phrase: '', accountId: vm.artists[0] ? vm.artists[0].id : null };
    paint(ctx);
    focusSoon('cs-rule-phrase');
  }),
  'cs-rule-cancel': click(async (_t, ctx) => { slice(ctx).drafts.rule = null; paint(ctx); }),
  'cs-rule-phrase': async (t, ctx) => {
    const d = slice(ctx).drafts.rule;
    if (d) d.phrase = String(t.value || '');
  },
  'cs-rule-artist': change(async (t, ctx) => {
    const d = slice(ctx).drafts.rule;
    if (d) d.accountId = t.value || null;
  }),
  'cs-rule-add': click(async (_t, ctx) => {
    const s = slice(ctx);
    const d = s.drafts.rule;
    const vm = currentVM(ctx);
    if (!d || !vm.rules) return;
    const phrase = String(d.phrase || '').trim();
    if (!phrase) { showToast('warn', 'Type a phrase first.'); return; }
    if (!d.accountId) { showToast('warn', 'Pick the artist first.'); return; }
    if (vm.rules.some((r) => r.phrase.toLowerCase() === phrase.toLowerCase())) {
      showToast('warn', `There is already a rule for “${phrase}”.`);
      return;
    }
    if (await saveRules(ctx, [...vm.rules, { phrase, accountId: d.accountId }])) {
      s.drafts.rule = null;
      await reload(ctx);
    }
  }),
  'cs-rule-remove': click(async (t, ctx) => {
    const vm = currentVM(ctx);
    const i = Number(t.dataset.index);
    if (!vm.rules || !Number.isInteger(i) || i < 0 || i >= vm.rules.length) return;
    if (await saveRules(ctx, vm.rules.filter((_, k) => k !== i))) await reload(ctx);
  }),
  'cs-lp-url': change(async (t, ctx) => {
    const vm = currentVM(ctx);
    const s = slice(ctx);
    if (!vm.listing) return;
    const site = t.dataset.site;
    const acc = t.dataset.acc;
    if (!LISTING_SITES.some((x) => x.key === site) || !acc) return;
    const typed = String(t.value || '').trim();
    const url = normaliseUrl(typed);
    const before = vm.listing.raw.pages[acc] && vm.listing.raw.pages[acc][site];
    const wasBad = !!(s.drafts.lpBad && s.drafts.lpBad.acc === acc && s.drafts.lpBad.site === site);
    // A saved (or unchanged) field shows what is stored, written back here: a
    // re-render that produces identical HTML would otherwise leave stale text.
    const show = (stored) => {
      try {
        t.value = stored ? displayUrl(stored) : '';
        if (typeof t.removeAttribute === 'function') t.removeAttribute('aria-invalid');
      } catch (_) { /* detached */ }
    };
    // Unchanged when it rebuilds the stored URL, or when it is the stored URL's
    // display form (Escape writes that back; displayUrl drops https, www and a
    // trailing slash, so normaliseUrl(displayUrl(x)) need not equal x).
    if ((before || '') === url || (before && typed === displayUrl(before))) {
      if (wasBad) { s.drafts.lpBad = null; paint(ctx); }
      show(before);
      return;
    }
    const a = api();
    if (!a) return;
    const r = await a.listingPagesSet(withListingUrl(vm.listing.raw, acc, site, url)).catch(() => null);
    if (!r || r.ok === false) {
      // Refused: keep what was typed, marked invalid, with the reason under
      // the field (no toast, so refusals never stack). Escape restores.
      const msg = r && r.error ? String(r.error) : 'Couldn’t save the listing page.';
      s.drafts.lpBad = { acc, site, text: typed, msg };
      paint(ctx);
      try { t.value = typed; if (typeof t.setAttribute === 'function') t.setAttribute('aria-invalid', 'true'); } catch (_) { /* detached */ }
      return;
    }
    s.drafts.lpBad = null;
    showToast('success', url ? 'Listing page saved' : 'Listing page cleared');
    await reload(ctx);
    show(url);
  }),
  'cs-rule-who': change(async (t, ctx) => {
    const vm = currentVM(ctx);
    const i = Number(t.dataset.index);
    if (!vm.rules || !Number.isInteger(i) || i < 0 || i >= vm.rules.length) return;
    const to = String(t.value || '');
    if (!to || to === vm.rules[i].accountId || !vm.artists.some((x) => x.id === to)) return;
    const next = vm.rules.map((r, k) => (k === i ? { phrase: r.phrase, accountId: to } : r));
    if (await saveRules(ctx, next)) await reload(ctx);
  }),
  'cs-billed-artist': change(async (t, ctx) => {
    const vm = currentVM(ctx);
    const label = t.dataset.label;
    if (!vm.listing || !label || !t.value) return;
    if (await saveListing(ctx, withBilledAs(vm.listing.raw, label, t.value))) await reload(ctx);
  }),
  'cs-billed-remove': click(async (t, ctx) => {
    const vm = currentVM(ctx);
    const label = t.dataset.label;
    if (!vm.listing || !label) return;
    if (await saveListing(ctx, withBilledAs(vm.listing.raw, label, null))) await reload(ctx);
  }),
  'cs-billed-open': click(async (_t, ctx) => {
    const vm = currentVM(ctx);
    slice(ctx).drafts.billed = { open: true, label: '', accountId: vm.artists[0] ? vm.artists[0].id : null };
    paint(ctx);
    focusSoon('cs-billed-label');
  }),
  'cs-billed-cancel': click(async (_t, ctx) => { slice(ctx).drafts.billed = null; paint(ctx); }),
  'cs-billed-label': async (t, ctx) => {
    const d = slice(ctx).drafts.billed;
    if (d) d.label = String(t.value || '');
  },
  'cs-billed-draft-artist': change(async (t, ctx) => {
    const d = slice(ctx).drafts.billed;
    if (d) d.accountId = t.value || null;
  }),
  'cs-billed-add': click(async (_t, ctx) => {
    const s = slice(ctx);
    const d = s.drafts.billed;
    const vm = currentVM(ctx);
    if (!d || !vm.listing) return;
    const label = String(d.label || '').trim();
    if (!label) { showToast('warn', 'Type the billed-as name first.'); return; }
    if (!d.accountId) { showToast('warn', 'Pick the artist first.'); return; }
    if (Object.keys(vm.listing.raw.billedAs).some((k) => k.toLowerCase() === label.toLowerCase())) {
      showToast('warn', `“${label}” is already here.`);
      return;
    }
    if (await saveListing(ctx, withBilledAs(vm.listing.raw, label, d.accountId))) {
      s.drafts.billed = null;
      await reload(ctx);
    }
  }),
};

registerRouteActions('settings', calendarsActions);

// Draft rows: Enter adds, Escape cancels. They press the row's own buttons, so
// the delegated data-action path (and its ctx) does the work.
export function draftKey(ev) {
  if (!ev || (ev.key !== 'Escape' && ev.key !== 'Enter')) return false;
  const t = ev.target;
  // A layer on the focus stack above this field owns Escape (ruling R71).
  if (ev.key === 'Escape' && layerAbove(t)) return false;
  if (ev.key === 'Escape' && t && t.matches && t.matches('input.cs-url[aria-invalid="true"]')) {
    t.value = t.getAttribute('data-stored') || '';
    ev.preventDefault();
    ev.stopPropagation();
    t.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  const row = t && typeof t.closest === 'function' ? t.closest('.cs-draft') : null;
  if (!row) return false;
  if (ev.key === 'Enter' && !(t.matches && t.matches('input.cs-in'))) return false;
  const which = ev.key === 'Escape' ? 'cancel' : 'add';
  const b = row.querySelector(`[data-action="cs-rule-${which}"], [data-action="cs-billed-${which}"]`);
  if (!b) return false;
  ev.preventDefault();
  ev.stopPropagation();
  b.click();
  return true;
}
if (typeof document !== 'undefined' && !globalThis.__SA_CS_DRAFT_KEYS__) {
  globalThis.__SA_CS_DRAFT_KEYS__ = true;
  document.addEventListener('keydown', draftKey, true);
}

registerSettingsSection('calendars', {
  render: renderCalendarsPage,
  load: loadCalendarsPage,
});
