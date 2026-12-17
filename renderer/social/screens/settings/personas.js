// screens/settings/personas.js — Settings › Artists › Personas (D10).
//
// Personas are a SOCIAL-ONLY layer over the compound platform accounts; the
// persona filter ("All personas" = artist total = personaId null) threads into
// Dashboard/Trends/Calendar/Posts only. Streaming is artist-level, always.
//
// 2026-10-01 REDESIGN ("the personas section could use a facelift and a
// structural redesign to make it clearer"). Built on the Status anatomy the
// owner approved (b6ef63bd):
//   · ONE CARD PER ARTIST (the active artist first), so the page no longer
//     depends silently on whichever artist the sidebar has selected. Card head:
//     avatar, name, labelled counts ("2 personas · 12 accounts"), aligned
//     actions (writer only: Add persona, Manage / Done).
//   · ONE CALM ROW PER PERSONA: state tile, name, one plain line, the platform
//     logos (a handle only when the persona holds 2+ accounts on that
//     platform; every logo names its account and figure in its tooltip), and a
//     fixed action column that only Manage fills.
//   · "Not in a persona" is called out with a one-click fix (add them to the
//     main persona, or create the first persona). An unassigned STREAMING
//     account is not a gap: it is shown as whole-artist instead.
//   · Manage opens each persona's accounts as compact one-line rows (logo,
//     name, figure, Move to…, remove) and adds Rename · Merge into… · Remove to
//     each persona row. One "Edit accounts" door per artist.
//   · What a persona changes lives behind ⓘ, not in a footnote.
//
// REAL CRUD via window.api.v2.personas.* (unchanged channels):
//   - CREATE  persona  → personas.create
//   - EDIT    (rename) → personas.update
//   - X/REMOVE         → personas.delete            (data-safe, D10)
//   - MOVE    account  → personas.assignPlatform
//   - MERGE   A into B → personas.assignPlatform × N, then personas.delete(A)
//   - ADD UNASSIGNED   → personas.assignPlatform × N
//   - REMOVE ACCOUNT   → accounts.deletePlatform    (destructive, strong confirm)
//
// REMOVE IS DATA-SAFE (D10): account_platforms.persona_id is ON DELETE SET
// NULL, so deleting a persona only UN-GROUPS its accounts (they revert to All
// personas). Followers/snapshots/posts/streams are keyed to the account, never
// the persona, so nothing is destroyed. The confirm copy says exactly that.
//
// NO Enabled toggle here — enable/disable lives in the artist sheet (Q32).
// PLAN-SYNC U9: personas are owner data — a reader Mac gets no write control.
import { canWriteOwnerData } from '../../state/collect-role.js';
import { icon } from '../../icons.js';
import { escapeHtml, cleanHandle, cleanUrl, cleanDisplayName, getPlatformMeta } from '../../lib.js';
import { select } from '../../components/controls.js';
import { section, guidedEmpty } from '../../components/section-grammar.js';
import { infoTip, platformLogo, artistAvatar } from '../../components/figure-kit.js';
import { loadPersonasVM, loadPersonaOptions, isArtistLevelPlatform } from '../../adapters/personas-adapter.js';
import { confirmModal, showToast } from '../../core/toast.js';
import { layerAbove } from '../../core/focus-layers.js';

const e = escapeHtml;

// "New persona from these" (r1 P-L4): the no-persona accounts the open create
// row will carry into the new persona. Module-local (a transient UI buffer, like
// an unsent field value), so no shared state/ctx keys are needed; it is only
// read while a create row is open and every create-open overwrites it.
let carryKeys = [];

// Re-render via the shared scroll-preserving reload hook the boot installs on
// state (REWIRE rule 2 — never a second render path). Falls back defensively.
function rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

// What a persona changes, in one place (the panel ⓘ).
const ABOUT = 'A persona groups the social accounts an artist posts under one name — '
  + 'for example a second stage name with its own Instagram and TikTok. Choosing a persona '
  + 'scopes Dashboard, Trends, Calendar and Posts to its accounts; All personas is the '
  + 'artist total. Streaming always counts for the whole artist, never one persona. '
  + 'Removing or merging a persona never deletes followers, posts or streams.';

// NOT EVERY IDENTIFIER IS A HANDLE (QA fix, PX-empty-17).
//
// `account.username` is whatever the scraper stored: a real @handle for the
// social platforms, a profile URL for some, and an opaque artist id for
// Spotify/Apple. lib.js owns the correct trio (`cleanHandle` rejects URLs,
// paths, numeric page ids and opaque artist ids; `cleanUrl` renders a URL-ish
// value as a readable domain/path; `cleanDisplayName` passes a human name
// through). Returns plain text, so a URL or display name is shown as itself,
// with no "@".
function accountIdentity(account) {
  const raw = account && account.username;
  if (!raw) return '';
  const handle = cleanHandle(raw);          // already carries its own "@"
  if (handle) return handle;
  const url = cleanUrl(raw);
  if (url) return url;
  const platformName = getPlatformMeta(account.basePlatform || account.platformKey).name;
  return cleanDisplayName(raw, platformName);
}

function platformName(account) {
  return getPlatformMeta(account.basePlatform || account.platformKey).name || account.label || account.platformKey;
}

// The account's name for a tooltip / accessible name: "Instagram @eliasthorne ·
// 36,802". An absent figure says so ("no reading yet"), never 0.
function accountTitle(account) {
  const id = accountIdentity(account);
  const name = [platformName(account), id && id !== platformName(account) ? id : ''].filter(Boolean).join(' ');
  const fig = account.followersDisplay != null && account.followersDisplay !== '—'
    ? account.followersDisplay
    : 'no reading yet';
  return `${name} · ${fig}`;
}

// Base platforms holding 2+ accounts in this list → those logos carry a handle.
function dupBases(accounts) {
  const n = new Map();
  for (const a of accounts) {
    const b = String(a.basePlatform || a.platformKey || '').replace(/_\d+$/, '');
    n.set(b, (n.get(b) || 0) + 1);
  }
  return new Set([...n].filter(([, c]) => c > 1).map(([b]) => b));
}

// The logo strip: figure-first. Handle shown only where it disambiguates.
function logoStrip(accounts, label) {
  if (!accounts.length) return '';
  const dups = dupBases(accounts);
  return `<ul class="pe-logos" aria-label="${e(label)}">${accounts.map((a) => {
    const base = String(a.basePlatform || a.platformKey || '').replace(/_\d+$/, '');
    const id = accountIdentity(a);
    const showId = dups.has(base) && id;
    const t = accountTitle(a);
    return `<li class="pe-logo${showId ? ' has-h' : ''}" title="${e(t)}" aria-label="${e(t)}">`
      + `<span class="pe-logo-m" aria-hidden="true">${platformLogo(a.basePlatform || a.platformKey, 18)}</span>`
      + (showId ? `<span class="pe-logo-h" aria-hidden="true">${e(id)}</span>` : '')
      + '</li>';
  }).join('')}</ul>`;
}

// PX-agency-29 / PX-edge-20 / PX-mid-8 — the persona roll-up used to print
// `${persona.followersDisplay} followers` unconditionally. On any persona holding
// a streaming account that word is wrong: the sum pools Spotify's MONTHLY
// LISTENERS in with follower counts, so it is neither quantity.
//
// The label is picked from what the figure IS:
//   · contributors are all follower-reporting platforms → "followers";
//   · the pool mixes in a monthly-listeners platform → "pooled reach", plus the
//     same composition disclosure the Export report carries — now behind ⓘ
//     (2026-10-01 redesign) rather than a wrapping line of body text.
// Settling ONE word app-wide is owner question Q-QA-6; this does not pre-empt it.
// Critic r1 P-L1: one contributing account pools nothing, so it keeps its own
// platform's word ("subscribers" for a lone YouTube channel), never "pooled".
const SUBSCRIBER_BASES = new Set(['youtube', 'youtubemusic']);
function _poolTotalHtml(persona, social = []) {
  const members = Array.isArray(persona.reachMembers) ? persona.reachMembers : [];
  const mixed = persona.poolsListeners === true && members.length > 1;
  const lone = social.length === 1
    ? String(social[0].basePlatform || social[0].platformKey || '').replace(/_\d+$/, '')
    : '';
  const label = mixed ? 'pooled reach' : (SUBSCRIBER_BASES.has(lone) ? 'subscribers' : 'followers');
  const note = mixed && members.length
    ? infoTip(persona.listenersInPool === false
      ? `Followers and subscribers pooled: ${members.join(', ')}`
      : `Followers and monthly listeners pooled: ${members.join(', ')}`, { label: 'What this figure adds up' })
    : '';
  return `<span class="pe-fig"><span><b class="num">${e(persona.followersDisplay)}</b> ${label}</span>${note}</span>`;
}

// Critic P1 (2026-10-01): streaming counts for the WHOLE artist, never one
// persona — even when an older assignment stored it inside one. A persona is
// drawn from its SOCIAL accounts only; its streaming accounts join the
// artist's whole-artist line. The adapter supplies the split (socialPlatforms /
// wholePlatforms / the social figure); a VM without it is split here.
function splitPersona(persona) {
  const all = Array.isArray(persona.platforms) ? persona.platforms : [];
  const social = Array.isArray(persona.socialPlatforms)
    ? persona.socialPlatforms
    : all.filter((a) => !isArtistLevelPlatform(a.basePlatform || a.platformKey));
  const whole = Array.isArray(persona.wholePlatforms)
    ? persona.wholePlatforms
    : all.filter((a) => isArtistLevelPlatform(a.basePlatform || a.platformKey));
  let figure;
  if (persona.socialFollowersDisplay !== undefined) {
    figure = {
      followersDisplay: persona.socialFollowersDisplay,
      reachMembers: persona.socialReachMembers || [],
      poolsListeners: persona.socialPoolsListeners === true,
      // After the split no monthly-listener service is left in the pool; the
      // only mix left is followers + YouTube subscribers.
      listenersInPool: false,
    };
  } else {
    figure = whole.length
      ? { followersDisplay: null }
      : { followersDisplay: persona.followersDisplay, reachMembers: persona.reachMembers, poolsListeners: persona.poolsListeners };
  }
  return { social, whole, figure };
}

function personaLine(persona) {
  const { social, figure } = splitPersona(persona);
  const n = social.length;
  if (!n) return '<span class="pe-none">No social accounts yet</span>';
  const count = `<span><b class="num">${e(String(n))}</b> account${n === 1 ? '' : 's'}</span>`;
  const total = figure.followersDisplay != null && figure.followersDisplay !== '—'
    ? `<span class="pe-sep" aria-hidden="true">·</span>${_poolTotalHtml(figure, social)}`
    : '';
  return count + total;
}

// Two-letter monogram (critic P5), so "Elias Thorne III" (MC) and "MrSynthman"
// (MP) read apart: the first letters of the first two words, a one-word
// camelCase name split at its capitals, else its first two letters.
function initials(name) {
  const s = String(name || '').trim();
  if (!s) return '?';
  let words = s.split(/\s+/).filter(Boolean);
  if (words.length === 1) {
    const camel = words[0].split(/(?=[A-Z])/).filter(Boolean);
    if (camel.length > 1) words = camel;
  }
  const chars = (w) => Array.from(w);
  const out = words.length > 1
    ? chars(words[0])[0] + chars(words[1])[0]
    : chars(words[0]).slice(0, 2).join('');
  return out.toUpperCase(); // upper-ok: persona monogram
}

// One account row while managing: logo, name, figure, a persona picker,
// remove. Same height for every row. `mode` picks the picker:
//   'move'  — an account in a persona: Move to… the other personas;
//   'add'   — an account in no persona: Add to… any persona (critic P4);
//   'whole' — a streaming account: no picker, it counts for the whole artist.
function accountRow(account, persona, personas, artistId, mode = 'move') {
  const identity = accountIdentity(account);
  // One shape for every row: platform name, then the identity (a second
  // account's composed label "Facebook · @elias.thorne.50999" is split the same
  // way, so the two accounts read alike). G6: no identity that repeats the name.
  const pname = platformName(account);
  const sub = identity && identity !== pname ? `<span class="pe-acct-id">${e(identity)}</span>` : '';
  const targets = mode === 'whole' ? [] : personas.filter((p) => !persona || p.id !== persona.id);
  const move = targets.length
    ? select(
      'persona-assign-platform',
      [{ value: '', label: mode === 'add' ? 'Add to…' : 'Move to…' }, ...targets.map((p) => ({ value: p.id, label: p.name }))],
      null,
      {
        ariaLabel: mode === 'add' ? `Add ${account.label} to a persona` : `Move ${account.label} to another persona`,
        size: 'sm',
        dataAttrs: { 'platform-key': account.platformKey, 'artist-id': artistId },
      },
    )
    : (mode === 'whole'
      ? '<span class="pe-acct-whole">Whole artist</span>'
      // Critic r1 P-L3: no other persona to move to — say so, so the column
      // is never an empty gap before the remove button.
      : '<span class="pe-acct-whole">Only persona</span>');
  const fig = account.followersDisplay != null ? account.followersDisplay : '—';
  return `<div class="pe-acct" role="listitem">`
    + `<span class="pe-acct-m" aria-hidden="true">${platformLogo(account.basePlatform || account.platformKey, 18)}</span>`
    + `<span class="pe-acct-n"><span class="pe-acct-l">${e(pname)}</span>${sub}</span>`
    + `<span class="pe-acct-f num"${fig === '—' ? ' title="No reading yet"' : ''}>${e(fig)}</span>`
    + `<span class="pe-acct-move">${move}</span>`
    + `<button type="button" class="icon-btn pe-acct-x" data-action="persona-account-remove" data-platform-key="${e(account.platformKey)}" data-artist-id="${e(artistId)}" data-label="${e(account.label || account.platformKey)}" title="Delete this account and its data" aria-label="Delete ${e(account.label || account.platformKey)} and its data">${icon('trash', { size: 14 })}</button>`
    + `</div>`;
}

function personaRow(persona, personas, artistId, opts) {
  const { manage, editing, canWrite } = opts;
  const isEditing = canWrite && editing && editing.id === persona.id;
  const { social } = splitPersona(persona);
  // The remove/merge copy counts every account the persona un-groups (the
  // stored assignment), streaming included — that is what the write does.
  const n = Number(persona.platformCount) || 0;
  const name = isEditing
    ? `<span class="pe-edit" data-pe-keys>
         <input class="sa-input" data-field="persona-rename" value="${e(editing.name)}" aria-label="Persona name" />
         <button class="btn primary sm" data-action="persona-rename-save" data-pe-enter data-persona-id="${e(persona.id)}" data-artist-id="${e(artistId)}">Save</button>
         <button class="btn sm" data-action="persona-rename-cancel" data-pe-esc>Cancel</button>
       </span>`
    : `<div class="pe-name"><span class="pe-name-t">${e(persona.name)}</span>${persona.isPrimary ? '<span class="pe-main">Main</span>' : ''}</div>`;

  // Exact data-safe confirm copy (D10). The literal "account(s)" matches the
  // mandated wording regardless of count.
  const removeDetail = `This won't delete any data — it un-groups ${n} account(s); they revert to All personas.`;
  const others = personas.filter((p) => p.id !== persona.id);
  const keys = (persona.platforms || []).map((a) => a.platformKey).join(',');
  // Merge = move every account into another persona, then remove this one. The
  // main persona receives; it is never merged away (All personas anchors on it).
  const merge = !persona.isPrimary && others.length
    ? select(
      'persona-merge',
      [{ value: '', label: 'Merge into…' }, ...others.map((p) => ({ value: p.id, label: p.name }))],
      null,
      {
        ariaLabel: `Merge ${persona.name} into another persona`,
        size: 'sm',
        dataAttrs: { 'persona-id': persona.id, 'artist-id': artistId, name: persona.name, keys },
      },
    )
    : '';
  const actions = manage && canWrite && !isEditing
    ? `<button class="btn ghost sm" data-action="persona-rename-open" data-persona-id="${e(persona.id)}" data-name="${e(persona.name)}" title="Rename this persona">${icon('pencil', { size: 13 })} Rename</button>`
      + (merge ? `<span class="pe-merge">${merge}</span>` : '<span class="pe-merge" aria-hidden="true"></span>')
      + (persona.isPrimary
        ? '<span class="pe-x-gap" aria-hidden="true"></span>'
        : `<button class="icon-btn" data-action="persona-delete" data-persona-id="${e(persona.id)}" data-artist-id="${e(artistId)}" data-name="${e(persona.name)}" data-count="${n}" data-confirm="${e(removeDetail)}" title="Remove persona (keeps every account and its data)" aria-label="Remove persona ${e(persona.name)}">${icon('close', { size: 14 })}</button>`)
    : '';
  const accounts = manage && canWrite
    ? `<div class="pe-accts" role="list" aria-label="${e(`${persona.name} accounts`)}">${
      social.length
        ? social.map((a) => accountRow(a, persona, personas, artistId, 'move')).join('')
        : '<p class="pe-empty">No social accounts yet. Move one here from another persona.</p>'
    }</div>`
    : '';
  const tone = social.length ? 'on' : 'off';
  // Critic r1 P-L5: the main persona usually shares the artist's monogram, so
  // it takes a quiet person glyph instead of repeating the avatar above it.
  const tile = persona.isPrimary
    ? `<span class="pe-tile pe-tile--main" aria-hidden="true">${icon('user', { size: 18 })}</span>`
    : `<span class="pe-tile pe-tile--${tone}" aria-hidden="true">${e(initials(persona.name))}</span>`;
  return `<div class="pe-row${manage && canWrite ? ' is-manage' : ''}" role="listitem" data-persona="${e(persona.id)}">`
    + tile
    + `<div class="pe-who">${name}<div class="pe-line">${personaLine(persona)}</div></div>`
    + `<div class="pe-figs">${logoStrip(social, `${persona.name} accounts`)}</div>`
    + `<div class="pe-act">${actions}</div>`
    + accounts
    + `</div>`;
}

// The callout for social accounts in no persona: what it means in one line and
// one click to fix it. Absent answer (`unassigned` null) → nothing drawn.
// Managing, each account also gets an "Add to…" picker for any persona
// (critic P4), so a side-project account goes straight where it belongs.
function unassignedRow(list, personas, artist, canWrite, manage) {
  const n = list.length;
  const main = personas.find((p) => p.isPrimary) || personas[0] || null;
  const keys = list.map((a) => a.platformKey).join(',');
  // Critic r1 P-L4: two equal choices — they may be the main name's accounts,
  // or a second stage name's. "New persona from these" opens the same inline
  // name field as Add persona and carries these accounts into it.
  const fresh = `<button class="btn" data-action="persona-create-open" data-artist-id="${e(artist.id)}" data-keys="${e(keys)}">${icon('plus', { size: 13 })} ${main ? 'New persona from these…' : 'Create a persona…'}</button>`;
  const fix = !canWrite ? ''
    : main
      ? `<button class="btn" data-action="persona-assign-unassigned" data-artist-id="${e(artist.id)}" data-persona-id="${e(main.id)}" data-name="${e(main.name)}" data-keys="${e(keys)}" title="Or pick a persona per account with Manage">Add to ${e(main.name)}</button>${fresh}`
      : fresh;
  const accounts = manage && canWrite && personas.length
    ? `<div class="pe-accts" role="list" aria-label="Accounts in no persona">${list.map((a) => accountRow(a, null, personas, artist.id, 'add')).join('')}</div>`
    : '';
  return `<div class="pe-row pe-row--warn${accounts ? ' is-manage' : ''}" role="listitem">`
    + `<span class="pe-tile pe-tile--warn" aria-hidden="true">${icon('alert-triangle', { size: 18 })}</span>`
    + `<div class="pe-who"><div class="pe-name"><span class="pe-name-t">${n} account${n === 1 ? '' : 's'} in no persona</span></div>`
    + `<div class="pe-line">Counted in the artist total only.</div></div>`
    + `<div class="pe-figs">${logoStrip(list, 'Accounts in no persona')}</div>`
    + `<div class="pe-act">${fix}</div>`
    + accounts
    + `</div>`;
}

// Streaming services — in no persona, or stored inside one by an older
// assignment — count for the whole artist (critic P1). Managing, they list as
// account rows with remove only: there is no persona to move them to.
function wholeArtistLine(list, artist, opts = {}) {
  if (!list.length) return '';
  const manage = opts.manage && opts.canWrite;
  const accounts = manage
    ? `<div class="pe-accts pe-accts--whole" role="list" aria-label="Whole-artist services">${list.map((a) => accountRow(a, null, [], artist.id, 'whole')).join('')}</div>`
    : '';
  return `<div class="pe-whole${manage ? ' is-manage' : ''}"><div class="pe-whole-r">${logoStrip(list, 'Whole-artist services')}`
    + `<span>Counts for ${e(artist.name || 'the whole artist')}, never one persona</span>`
    + `${infoTip('Streaming services report the artist as a whole, so they sit outside personas and always count toward All personas.', { label: 'Whole-artist services' })}</div>`
    + accounts
    + `</div>`;
}

function createRow(artistId, carry = 0) {
  return `<div class="pe-row pe-row--new" role="listitem">`
    + `<span class="pe-tile pe-tile--off" aria-hidden="true">${icon('plus', { size: 16 })}</span>`
    + `<div class="pe-who"><span class="pe-edit" data-pe-keys>
         <input class="sa-input" data-field="persona-new-name" placeholder="Persona name, e.g. a stage name" aria-label="New persona name" />
         <button class="btn primary sm" data-action="persona-create-save" data-pe-enter data-artist-id="${e(artistId)}">Add</button>
         <button class="btn sm" data-action="persona-create-cancel" data-pe-esc>Cancel</button>
       </span><div class="pe-line">${carry
    ? `The <b class="num">${carry}</b> account${carry === 1 ? '' : 's'} in no persona move${carry === 1 ? 's' : ''} into it.`
    : 'Then move its accounts here with Manage.'}</div></div>`
    + `</div>`;
}

function artistCard(artist, vm, ctx, opts) {
  const personas = Array.isArray(vm && vm.personas) ? vm.personas : [];
  const known = Array.isArray(vm && vm.unassigned);
  const loose = known ? vm.unassigned : [];
  const looseSocial = loose.filter((a) => !isArtistLevelPlatform(a.basePlatform || a.platformKey));
  const looseWhole = loose.filter((a) => isArtistLevelPlatform(a.basePlatform || a.platformKey));
  const whole = [...personas.flatMap((p) => splitPersona(p).whole), ...looseWhole];
  const { canWrite, menuKey } = opts;
  const manage = canWrite && (menuKey === '*' || (menuKey != null && menuKey === artist.id));
  const creating = canWrite && (ctx.personaCreating === artist.id
    || (ctx.personaCreating === true && artist.id === ctx.activeArtistId));
  // Critic P10: with no answer about accounts in no persona the total is
  // unknown, so it is left out rather than printed short (missing is never 0).
  const accountsN = known
    ? personas.reduce((s, p) => s + (Number(p.platformCount) || 0), 0) + loose.length
    : null;
  const counts = `<p class="pe-counts"><span><b class="num">${personas.length}</b> persona${personas.length === 1 ? '' : 's'}</span>`
    + (accountsN == null ? ''
      : `<span class="pe-sep" aria-hidden="true">·</span><span><b class="num">${accountsN}</b> account${accountsN === 1 ? '' : 's'}</span>`)
    + `</p>`;

  const head = `<header class="pe-card-h">`
    + `<span class="pe-av" aria-hidden="true">${artistAvatar(artist.name || '?', 32)}</span>`
    + `<div class="pe-card-t"><h3 class="pe-artist">${e(artist.name || 'This artist')}</h3>${counts}</div>`
    + (canWrite
      ? `<div class="pe-card-act">`
        + `<button class="btn" data-action="persona-create-open" data-artist-id="${e(artist.id)}">${icon('plus', { size: 13 })} Add persona…</button>`
        + `<button class="btn${manage ? ' active' : ''}" data-action="persona-manage-toggle" data-artist-id="${e(artist.id)}" aria-pressed="${manage ? 'true' : 'false'}" title="${manage ? 'Finish managing' : 'Rename, merge or remove personas and move their accounts'}">${manage ? `${icon('check', { size: 13 })} Done` : `${icon('settings', { size: 13 })} Manage`}</button>`
        + `</div>`
      : '')
    + `</header>`;

  const rows = [
    creating ? createRow(artist.id, carryKeys.length) : '',
    looseSocial.length ? unassignedRow(looseSocial, personas, artist, canWrite, manage) : '',
    ...personas.map((p) => personaRow(p, personas, artist.id, { manage, editing: ctx.personaEditing, canWrite })),
  ].join('');

  const body = personas.length || rows
    ? `<div class="pe-list${manage || creating || (canWrite && looseSocial.length) ? '' : ' no-act'}" role="list" aria-label="${e(`${artist.name || 'Artist'} personas`)}">${rows}</div>`
    : opts.solo
      ? guidedEmpty({ iconName: 'users', title: 'No personas yet', body: "Create a persona to group this artist's social accounts." })
      : '<p class="pe-empty">No personas yet. Every account counts for the artist as a whole.</p>';

  // Accounts are artist-level: the artist sheet adds and edits them for THIS
  // artist; a new account lands in no persona and is then placed with Manage.
  // One door (critic P9: "Add account" opened the same sheet).
  const foot = manage
    ? `<div class="pe-card-f">`
      + `<button class="btn ghost sm" data-action="open-edit-artist" data-artist-id="${e(artist.id)}">${icon('pencil', { size: 13 })} Add or edit accounts…</button>`
      + `</div>`
    : '';

  return `<article class="pe-card${manage ? ' is-manage' : ''}" data-artist-id="${e(artist.id)}">${head}${body}${wholeArtistLine(whole, artist, { manage, canWrite })}${foot}</article>`;
}

/**
 * renderSettingsPersonas(state, ctx)
 *   state.personas          — the ACTIVE artist's VM (legacy contract, still the
 *                             only input the handlers and older callers use)
 *   state.personasByArtist  — optional { [artistId]: VM } for every artist
 *   state.personaArtists    — optional [{ id, name }] (card order: active first)
 */
export function renderSettingsPersonas(state, ctx = {}) {
  const st = state || {};
  const byArtist = st.personasByArtist && typeof st.personasByArtist === 'object' ? st.personasByArtist : null;
  const listed = Array.isArray(st.personaArtists) ? st.personaArtists.filter((a) => a && a.id) : [];

  let cards = [];
  if (byArtist && listed.length) {
    const active = listed.filter((a) => a.id === ctx.activeArtistId);
    const rest = listed.filter((a) => a.id !== ctx.activeArtistId);
    cards = [...active, ...rest].filter((a) => byArtist[a.id]).map((a) => ({ artist: a, vm: byArtist[a.id] }));
  }
  if (!cards.length && ctx.activeArtistId) {
    cards = [{
      artist: { id: ctx.activeArtistId, name: ctx.artistName || '' },
      vm: st.personas || { personas: [] },
    }];
  }

  if (!cards.length) {
    return section({
      id: 'set-personas',
      title: 'Personas',
      body: guidedEmpty({ iconName: 'users', title: 'No artist selected', body: 'Pick an artist to manage its personas.' }),
    });
  }

  const canWrite = canWriteOwnerData(ctx);
  // Manage mode (G1): '*' = every card; an artist id = that card only. A reader
  // never enters it (PLAN-SYNC U9).
  const menuKey = canWrite ? (ctx.personaAccountMenu || null) : null;
  const solo = cards.length === 1;
  const cardsHtml = cards.map((c) => artistCard(c.artist, c.vm, ctx, { canWrite, menuKey, solo })).join('');

  return section({
    id: 'set-personas',
    title: 'Personas',
    body: `<p class="pe-intro">All personas is the artist total. Streaming always counts for the whole artist.${infoTip(ABOUT, { label: 'What a persona changes' })}</p>`
      + `<div class="pe-cards">${cardsHtml}</div>`,
  });
}

// ── handlers ────────────────────────────────────────────────────────────────

function artistOf(target, ctx) {
  return (target && target.dataset && target.dataset.artistId) || ctx.activeArtistId || null;
}

// Critic P6: the inline name field takes focus when it opens, Enter saves and
// Esc cancels. Both keys click the row's own Save / Cancel button
// ([data-pe-enter] / [data-pe-esc]), so they run through the same delegated
// dispatch, reader gate and handlers as a pointer click. Capture phase, and
// Esc stops there, so it closes the field and nothing underneath.
function focusField(field) {
  if (typeof document === 'undefined' || !document.querySelector) return;
  const go = () => {
    const el = document.querySelector(`[data-field="${field}"]`);
    if (el && document.activeElement !== el && typeof el.focus === 'function') {
      el.focus();
      if (typeof el.select === 'function' && field === 'persona-rename') el.select();
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go));
  else setTimeout(go, 0);
}

function openThenFocus(ctx, field) {
  Promise.resolve(rerender(ctx)).then(() => focusField(field), () => {});
}

// Critic r1 P-L2: a rerender drops focus to <body>. After Cancel, Save or any
// write, focus returns to the control that started it (Add persona, Rename) or,
// when that is gone, the card's Manage button — first match wins.
function cssq(v) {
  const s = String(v == null ? '' : v);
  return typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function' ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
}
function returnFocus(selectors) {
  if (typeof document === 'undefined' || !document.querySelector) return;
  const go = () => {
    for (const sel of selectors) {
      if (!sel) continue;
      let el = null;
      try { el = document.querySelector(sel); } catch (_) { el = null; }
      if (el && typeof el.focus === 'function') { el.focus(); return; }
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go));
  else setTimeout(go, 0);
}
function rerenderThenFocus(ctx, selectors) {
  return Promise.resolve(rerender(ctx)).then(() => returnFocus(selectors), () => {});
}
const manageBtn = (artistId) => (artistId ? `[data-action="persona-manage-toggle"][data-artist-id="${cssq(artistId)}"]` : null);
const addBtn = (artistId) => (artistId ? `[data-action="persona-create-open"][data-artist-id="${cssq(artistId)}"]` : null);
const renameBtn = (personaId) => (personaId ? `[data-action="persona-rename-open"][data-persona-id="${cssq(personaId)}"]` : null);

export function onPersonaFieldKeydown(ev) {
  if (!ev || (ev.key !== 'Enter' && ev.key !== 'Escape') || ev.isComposing) return false;
  const t = ev.target;
  if (!t || typeof t.closest !== 'function' || !t.matches || !t.matches('input')) return false;
  const box = t.closest('[data-pe-keys]');
  if (!box) return false;
  // A layer on the focus stack above this field owns Escape (ruling R71).
  if (ev.key === 'Escape' && layerAbove(t)) return false;
  const btn = box.querySelector(ev.key === 'Enter' ? '[data-pe-enter]' : '[data-pe-esc]');
  if (!btn || typeof btn.click !== 'function') return false;
  ev.preventDefault();
  ev.stopPropagation();
  btn.click();
  return true;
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function'
  && !globalThis.__pePersonaKeys) {
  globalThis.__pePersonaKeys = true;
  document.addEventListener('keydown', onPersonaFieldKeydown, true);
}

// Put a picker back on its placeholder at once (critic P8), so a cancelled
// merge never looks done while the page reloads.
function resetPicker(target) {
  if (!target) return;
  try {
    target.value = '';
    const wrap = typeof target.closest === 'function' ? target.closest('.sa-dd-wrap') : null;
    const lbl = wrap && wrap.querySelector ? wrap.querySelector('.sa-dd-label') : null;
    const first = target.options && target.options[0];
    if (lbl && first) lbl.textContent = first.textContent;
  } catch (_) { /* best effort; the rerender redraws it anyway */ }
}

// After a write: the active artist's VM and selector options are refreshed
// exactly as before; the page reload (rerender) refreshes every card.
async function refreshActive(ctx, artistId) {
  if (artistId !== ctx.activeArtistId) return;
  ctx.personas = await loadPersonasVM(ctx.activeArtistId);
  ctx.personaOptions = await loadPersonaOptions(ctx.activeArtistId).catch(() => ctx.personaOptions);
}

export const personasActions = {
  // ── Create ────────────────────────────────────────────────────────────────
  'persona-create-open': (target, ctx) => {
    const id = target && target.dataset && target.dataset.artistId;
    ctx.personaCreating = id && id !== ctx.activeArtistId ? id : true;
    // "New persona from these" carries the no-persona accounts into the new one.
    carryKeys = String((target && target.dataset && target.dataset.keys) || '').split(',').filter(Boolean);
    openThenFocus(ctx, 'persona-new-name');
  },
  'persona-create-cancel': (target, ctx) => {
    const artistId = typeof ctx.personaCreating === 'string' ? ctx.personaCreating : ctx.activeArtistId;
    ctx.personaCreating = false;
    carryKeys = [];
    rerenderThenFocus(ctx, [addBtn(artistId)]);
  },
  'persona-create-save': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const input = document.querySelector('[data-field="persona-new-name"]');
    const name = String(input?.value || '').trim();
    const artistId = artistOf(target, ctx);
    if (!name) { showToast('error', 'Enter a persona name.'); openThenFocus(ctx, 'persona-new-name'); return; }
    if (!artistId) { showToast('error', 'Select an artist first.'); rerender(ctx); return; }
    const keys = carryKeys.slice();
    let created = false;
    let moved = 0;
    try {
      const res = await window.api.v2.personas.create(artistId, { name, isPrimary: false });
      if (res && res.error) throw new Error(res.error);
      created = true;
      ctx.personaCreating = false;
      carryKeys = [];
      const newId = res && res.persona && res.persona.id;
      if (keys.length && newId) {
        for (const platformKey of keys) {
          const r = await window.api.v2.personas.assignPlatform(artistId, { platformKey, personaId: newId });
          if (r && r.error) throw new Error(r.error);
          moved += 1;
        }
      }
      await refreshActive(ctx, artistId);
      showToast('success', keys.length && moved
        ? `Added persona “${name}” with ${moved} account${moved === 1 ? '' : 's'}.`
        : `Added persona “${name}”.`);
    } catch (error) {
      if (created) await refreshActive(ctx, artistId).catch(() => {});
      showToast('error', created
        ? `Added “${name}”, but only ${moved} of ${keys.length} accounts moved into it: ${error.message || error}`
        : `Could not create persona: ${error.message || error}`);
    }
    rerenderThenFocus(ctx, [addBtn(artistId), manageBtn(artistId)]);
  },

  // ── Edit (rename) ──────────────────────────────────────────────────────────
  'persona-rename-open': (target, ctx) => {
    ctx.personaEditing = { id: target.dataset.personaId, name: target.dataset.name || '' };
    openThenFocus(ctx, 'persona-rename');
  },
  'persona-rename-cancel': (target, ctx) => {
    const id = ctx.personaEditing && ctx.personaEditing.id;
    ctx.personaEditing = null;
    rerenderThenFocus(ctx, [renameBtn(id)]);
  },
  'persona-rename-save': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target.dataset.personaId;
    const artistId = artistOf(target, ctx);
    const input = document.querySelector('[data-field="persona-rename"]');
    const name = String(input?.value || '').trim();
    if (!id || !name) { showToast('error', 'Enter a persona name.'); rerender(ctx); return; }
    try {
      const res = await window.api.v2.personas.update(artistId, id, { name });
      if (res && res.error) throw new Error(res.error);
      ctx.personaEditing = null;
      await refreshActive(ctx, artistId);
      showToast('success', 'Persona renamed.');
    } catch (error) {
      showToast('error', `Could not rename: ${error.message || error}`);
    }
    rerenderThenFocus(ctx, [renameBtn(id), manageBtn(artistId)]);
  },

  // ── X / Remove (data-safe) ──────────────────────────────────────────────────
  // The confirm copy comes from data-confirm on the button (built in the view
  // from the persona's account count) so the message is exact + data-safe (D10).
  'persona-delete': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target.dataset.personaId;
    const artistId = artistOf(target, ctx);
    if (!id) return;
    const confirmCopy = target.dataset.confirm
      || "This won't delete any data — it un-groups the account(s); they revert to All personas.";
    if (!(await confirmModal({ message: confirmCopy, confirmLabel: 'Remove persona' }))) return;
    try {
      const res = await window.api.v2.personas.delete(artistId, id);
      if (res && res.error) throw new Error(res.error);
      if (ctx.selectedPersonaId === id) ctx.selectedPersonaId = null;
      await refreshActive(ctx, artistId);
      showToast('success', 'Persona removed — its accounts reverted to All personas.');
    } catch (error) {
      showToast('error', `Could not remove: ${error.message || error}`);
    }
    rerenderThenFocus(ctx, [manageBtn(artistId)]);
  },

  // ── Merge (move every account into another persona, then remove) ──────────
  'persona-merge': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const fromId = target.dataset.personaId;
    const toId = target.value || null;
    const artistId = artistOf(target, ctx);
    if (!fromId || !toId || fromId === toId || !artistId) return;
    const fromName = target.dataset.name || 'this persona';
    const option = target.options && target.selectedIndex >= 0 ? target.options[target.selectedIndex] : null;
    const toName = (option && option.textContent) || 'the other persona';
    const keys = String(target.dataset.keys || '').split(',').filter(Boolean);
    const moves = keys.length
      ? `${keys.length === 1 ? 'Its account moves' : `All ${keys.length} of its accounts move`} to “${toName}” and `
      : '';
    const copy = `Merge “${fromName}” into “${toName}”?\n\n`
      + `${moves}“${fromName}” is removed. `
      + "This won't delete any data.";
    if (!(await confirmModal({ message: copy, confirmLabel: 'Merge personas' }))) { resetPicker(target); rerender(ctx); return; }
    let moved = 0;
    try {
      for (const platformKey of keys) {
        const res = await window.api.v2.personas.assignPlatform(artistId, { platformKey, personaId: toId });
        if (res && res.error) throw new Error(res.error);
        moved += 1;
      }
      const res = await window.api.v2.personas.delete(artistId, fromId);
      if (res && res.error) throw new Error(res.error);
      if (ctx.selectedPersonaId === fromId) ctx.selectedPersonaId = null;
      await refreshActive(ctx, artistId);
      showToast('success', `Merged “${fromName}” into “${toName}”.`);
    } catch (error) {
      // Critic P7: say where it stopped — some accounts may already have moved
      // and the source persona is still there.
      const where = moved < keys.length
        ? `${moved} of ${keys.length} account${keys.length === 1 ? '' : 's'} moved; “${fromName}” is kept`
        : `every account moved, but “${fromName}” could not be removed`;
      await refreshActive(ctx, artistId).catch(() => {});
      showToast('error', `Could not finish the merge (${where}): ${error.message || error}`);
    }
    rerenderThenFocus(ctx, [renameBtn(toId), manageBtn(artistId)]);
  },

  // ── One-click fix: put every unassigned social account in a persona ───────
  'persona-assign-unassigned': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const personaId = target.dataset.personaId;
    const artistId = artistOf(target, ctx);
    const keys = String(target.dataset.keys || '').split(',').filter(Boolean);
    if (!personaId || !artistId || !keys.length) return;
    let moved = 0;
    try {
      for (const platformKey of keys) {
        const res = await window.api.v2.personas.assignPlatform(artistId, { platformKey, personaId });
        if (res && res.error) throw new Error(res.error);
        moved += 1;
      }
      await refreshActive(ctx, artistId);
      showToast('success', `Added ${moved} account${moved === 1 ? '' : 's'} to “${target.dataset.name || 'the persona'}”.`);
    } catch (error) {
      showToast('error', `Could not add every account (${moved} of ${keys.length} added): ${error.message || error}`);
    }
    rerenderThenFocus(ctx, [manageBtn(artistId)]);
  },

  // ── Manage (G1) — per artist card; '*' (legacy) = every card ───────────────
  'persona-manage-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const key = (target && target.dataset && target.dataset.artistId) || '*';
    const on = ctx.personaAccountMenu === key || ctx.personaAccountMenu === '*';
    ctx.personaAccountMenu = on ? null : key;
    rerenderThenFocus(ctx, [manageBtn(target && target.dataset && target.dataset.artistId)]);
  },

  // ── Remove account (DESTRUCTIVE hard delete — account + all its data, D11) ──
  // Guarded by an explicit, honest confirm. Artist-level release/stream data is
  // kept (it isn't tied to a single platform account).
  'persona-account-remove': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const platformKey = target.dataset.platformKey;
    const label = target.dataset.label || platformKey;
    const artistId = artistOf(target, ctx);
    if (!platformKey || !artistId) return;
    const confirmCopy = `Delete “${label}” and ALL of its data?\n\n`
      + 'This permanently removes the account from this artist and deletes its '
      + 'posts, comments, follower history and snapshots. Release/streaming data '
      + '(artist-level) is kept. This cannot be undone.';
    if (!(await confirmModal({ message: confirmCopy, confirmLabel: 'Delete account', tone: 'danger' }))) return;
    try {
      const res = await window.api.accounts.deletePlatform(artistId, platformKey);
      if (res && res.error) throw new Error(res.error);
      ctx.personaAccountMenu = null;
      await refreshActive(ctx, artistId);
      showToast('success', `Removed “${label}” and its data.`);
    } catch (error) {
      showToast('error', `Could not remove account: ${error.message || error}`);
    }
    rerender(ctx);
  },

  // ── Move (reassign account → another persona) ────────────────────────────────
  'persona-assign-platform': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const platformKey = target.dataset.platformKey;
    const personaId = target.value || null;
    const artistId = artistOf(target, ctx);
    if (!platformKey || !personaId || !artistId) return;
    try {
      const res = await window.api.v2.personas.assignPlatform(artistId, { platformKey, personaId });
      if (res && res.error) throw new Error(res.error);
      await refreshActive(ctx, artistId);
      showToast('success', 'Account moved to the selected persona.');
    } catch (error) {
      showToast('error', `Could not move account: ${error.message || error}`);
    }
    rerenderThenFocus(ctx, [manageBtn(artistId)]);
  },
};
