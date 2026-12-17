// screens/welcome/view.js — the first-run Welcome, seven frames (1.7 M4).
//
// Mocked in .sa-work/mocks/selfservice/welcome.html: choose · signin · org ·
// sync · restore · keep · done. Pure HTML-string render: no DOM, no
// window.api, no state mutation. Every interpolated value passes through
// escapeHtml(); every control is a delegated `data-action` (no inline on*).
// Styles: styles/20-welcome.css (`.wel-*`, tokens only, 12px floor).
//
// The choice cards are NATIVE radios inside <label>s (visually hidden input),
// so arrow keys, Space and focus come from the platform — no nested buttons
// (the mock's ⓘ-inside-a-button bug), no bespoke key handling.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip, avatarStack } from '../../components/figure-kit.js';
import { railLabels, railIndexFor, orgInitials, roleLabel } from '../../adapters/welcome-adapter.js';
import { ARRIVES, STAYS_LOCAL, DEFAULT_SENDER_LABEL } from '../../adapters/welcome-sync-progress.js';
import { DEV_BUILD_NOTE } from '../../adapters/app-presence-adapter.js';
import {
  TEAM_CAPTURE_LABEL, TEAM_CAPTURE_HELP,
} from '../settings/sections/team-capture-switch.js';

// ── small parts ─────────────────────────────────────────────────────────────

function _rail(flow) {
  const names = railLabels(flow.path);
  const now = railIndexFor(flow.step);
  const parts = names.map((name, i) => {
    const st = i < now ? 'done' : (i === now ? 'now' : 'todo');
    const mark = i < now ? icon('check', { size: 12 }) : escapeHtml(String(i + 1));
    const bar = i ? `<span class="wel-bar${i <= now ? ' wel-bar--done' : ''}" aria-hidden="true"></span>` : '';
    return `${bar}<li class="wel-step wel-step--${st}"${i === now ? ' aria-current="step"' : ''}>`
      + `<i aria-hidden="true">${mark}</i><span>${escapeHtml(name)}</span></li>`;
  });
  return `<ol class="wel-rail" aria-label="Setup steps">${parts.join('')}</ol>`;
}

function _notice(flow) {
  const n = flow && flow.notice;
  if (!n || !n.text) return '';
  const tone = n.kind === 'error' ? 'error' : (n.kind === 'success' ? 'success' : 'info');
  const code = n.code ? `<span class="wel-notice-code"> · ${escapeHtml(n.code)}</span>` : '';
  return `<div class="wel-notice wel-notice--${tone}" role="status">${escapeHtml(n.text)}${code}</div>`;
}

function _skip(label = 'Skip setup') {
  return `<button type="button" class="btn ghost sm wel-skip" data-action="welcome-skip">${escapeHtml(label)}</button>`;
}

function _back() {
  return `<button type="button" class="btn ghost wel-back" data-action="welcome-back">${icon('chevron-left', { size: 14 })}<span>Back</span></button>`;
}

function _head(title, sub = '', mark = false) {
  return `<header class="wel-head">${mark ? `<div class="wel-mark" aria-hidden="true">${icon('zap', { size: 30 })}</div>` : ''}`
    + `<h1 class="wel-h1" id="wel-anchor">${escapeHtml(title)}</h1>${sub ? `<p class="wel-sub">${escapeHtml(sub)}</p>` : ''}</header>`;
}

function _frame(flow, inner) {
  return `<div class="page wel-page" data-welcome="${escapeHtml(flow.step)}">`
    + `<section class="wel-wrap" aria-labelledby="wel-anchor">${_rail(flow)}${inner}</section></div>`;
}

// ── illustrations (inline SVG, token colours only) ──────────────────────────

const ART_FRESH = `<svg viewBox="0 0 220 140" aria-hidden="true">
  <rect x="50" y="18" width="120" height="104" rx="14" fill="var(--sf-raised)" stroke="var(--rule-strong)" stroke-width="1.5" stroke-dasharray="5 5"/>
  <circle cx="110" cy="70" r="22" fill="var(--accent)"/><path d="M110 60v20M100 70h20" stroke="var(--accent-ink)" stroke-width="3" stroke-linecap="round"/>
  <circle cx="32" cy="40" r="5" fill="var(--rule-strong)"/><circle cx="190" cy="104" r="7" fill="var(--rule-strong)"/></svg>`;
const ART_TEAM = `<svg viewBox="0 0 220 140" aria-hidden="true">
  <g transform="translate(4,34)"><rect x="8" y="4" width="64" height="40" rx="4" fill="var(--sf-raised)" stroke="var(--rule-strong)" stroke-width="1.5"/><rect x="13" y="9" width="54" height="30" rx="2" fill="var(--accent-tint)"/><path d="M19 32l8-8 6 5 10-11 10 6" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/><path d="M0 46h80l-5 5H5z" fill="var(--rule-strong)"/></g>
  <g transform="translate(132,48)"><rect x="0" y="6" width="84" height="32" rx="8" fill="var(--sf-raised)" stroke="var(--rule-strong)" stroke-width="1.5"/><rect x="0" y="32" width="84" height="6" rx="3" fill="var(--rule-strong)"/><circle cx="72" cy="19" r="2.4" fill="var(--good)"/></g>
  <g fill="var(--accent)"><circle cx="96" cy="70" r="3.5"/><circle cx="110" cy="70" r="3.5" opacity=".7"/><circle cx="124" cy="70" r="3.5" opacity=".4"/></g></svg>`;
const ART_RESTORE = `<svg viewBox="0 0 220 140" aria-hidden="true">
  <rect x="70" y="20" width="80" height="100" rx="10" fill="var(--sf-raised)" stroke="var(--rule-strong)" stroke-width="1.5"/>
  <path d="M100 20v14h20V20" fill="var(--rule-strong)"/><rect x="100" y="40" width="20" height="6" rx="2" fill="var(--rule-strong)"/><rect x="100" y="52" width="20" height="6" rx="2" fill="var(--rule-strong)"/>
  <rect x="96" y="64" width="28" height="22" rx="5" fill="var(--rule-strong)"/>
  <circle cx="160" cy="98" r="24" fill="var(--accent)"/>
  <path d="M150 98a10 10 0 1 0 3-7.1" fill="none" stroke="var(--accent-ink)" stroke-width="3" stroke-linecap="round"/><path d="M151 84v8h8" fill="none" stroke="var(--accent-ink)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const MINI = (lit) => `<svg class="wel-mini" viewBox="0 0 120 70" aria-hidden="true">
  <rect x="6" y="14" width="108" height="40" rx="10" fill="var(--sf-raised)" stroke="var(--rule-strong)" stroke-width="1.5"/>
  <rect x="6" y="46" width="108" height="8" rx="4" fill="var(--rule-strong)"/>
  <circle cx="98" cy="30" r="2.6" fill="${lit ? 'var(--good)' : 'var(--text-3)'}"/>
  <rect x="30" y="58" width="60" height="4" rx="2" fill="var(--rule-strong)"/></svg>`;
const BOOK = `<svg class="wel-mini" viewBox="0 0 120 70" aria-hidden="true">
  <rect x="20" y="6" width="80" height="50" rx="5" fill="var(--sf-raised)" stroke="var(--rule-strong)" stroke-width="1.5"/>
  <rect x="26" y="12" width="68" height="38" rx="2" fill="var(--accent-tint)"/>
  <path d="M34 42 l10-10 8 6 12-14 12 8" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M8 58 h104 l-6 6 H14z" fill="var(--rule-strong)"/></svg>`;

// ── 1 · choose ──────────────────────────────────────────────────────────────

function _choice(flow, { id, art, title, chips, tip, recommended }) {
  const sel = flow.path === id;
  const chipHtml = chips.map((c) => `<span class="wel-chip">${escapeHtml(c)}</span>`).join('');
  const rec = recommended ? `<span class="wel-chip wel-chip--good">Recommended</span>` : '';
  return `<label class="wel-card wel-choice${sel ? ' wel-choice--sel' : ''}">`
    + `<input class="wel-radio" type="radio" name="wel-path" value="${escapeHtml(id)}" data-action="welcome-choose" data-path="${escapeHtml(id)}"${sel ? ' checked' : ''}>`
    + `<span class="wel-art">${art}</span>`
    + `<span class="wel-cbody"><span class="wel-ctitle"><span>${escapeHtml(title)}</span>${infoTip(tip, { label: title })}</span>`
    + `<span class="wel-cline">${rec}${chipHtml}</span></span></label>`;
}

export function renderChoose(flow) {
  const go = flow.path === 'fresh' ? 'Start fresh' : 'Continue';
  return _frame(flow, `
    ${_head('Welcome to Fanmetrics', 'How should this Mac start?', true)}
    <div class="wel-choices" role="radiogroup" aria-label="How should this Mac start?">
      ${_choice(flow, { id: 'fresh', art: ART_FRESH, title: 'Start fresh', chips: ['Empty', 'Add artists yourself'],
        tip: 'Begin with an empty workspace. You add artists and sign in to their accounts on this Mac.' })}
      ${_choice(flow, { id: 'team', art: ART_TEAM, title: 'Join your team', chips: ['Shared with your team'], recommended: true,
        tip: 'Sign in with your team account. This Mac shows the same numbers as your team, and managers can run streaming captures that everyone receives.' })}
      ${_choice(flow, { id: 'restore', art: ART_RESTORE, title: 'Restore a backup', chips: ['.zip file', 'Moving Macs'],
        tip: 'Open a workspace file made with Settings › Data & backups › Export workspace, or a backup. Everything in it comes back on this Mac.' })}
    </div>
    ${_notice(flow)}
    <div class="wel-actions wel-actions--wide">
      ${_skip()}
      <button type="button" class="btn primary wel-lg" data-action="welcome-next">${escapeHtml(go)}</button>
    </div>`);
}

// ── 2 · sign in ─────────────────────────────────────────────────────────────

export const WELCOME_EMAIL_ID = 'wel-email';
export const WELCOME_PASSWORD_ID = 'wel-password';
export const WELCOME_INVITE_ID = 'wel-invite-token';

export function renderSignin(flow) {
  const busy = flow.busy === 'signin' || flow.busy === 'invite';
  const invite = flow.inviteOpen
    ? `<div class="wel-field"><label for="${WELCOME_INVITE_ID}">Invitation code</label>`
      + `<input class="wel-input" id="${WELCOME_INVITE_ID}" type="text" autocomplete="off" spellcheck="false">`
      + `<div class="wel-actions"><button type="button" class="btn" data-action="welcome-invite-redeem"${busy ? ' disabled' : ''}>${flow.busy === 'invite' ? 'Joining…' : 'Use this code'}</button></div></div>`
    : '';
  const signedIn = flow.signedIn
    ? `<div class="wel-signed">${icon('check', { size: 16 })}<span>Signed in${flow.email ? ` · ${escapeHtml(flow.email)}` : ''}</span></div>`
    : `<div class="wel-field"><label for="${WELCOME_EMAIL_ID}">Email</label>`
      + `<input class="wel-input" id="${WELCOME_EMAIL_ID}" type="email" autocomplete="username" spellcheck="false" value="${escapeHtml(flow.email || '')}"></div>`
      + `<div class="wel-field"><label for="${WELCOME_PASSWORD_ID}">Password</label>`
      + `<input class="wel-input" id="${WELCOME_PASSWORD_ID}" type="password" autocomplete="current-password"></div>`;
  const primary = flow.signedIn
    ? `<button type="button" class="btn primary wel-lg" data-action="welcome-orgs"${busy ? ' disabled' : ''}>Continue</button>`
    : `<button type="button" class="btn primary wel-lg" data-action="welcome-signin-submit"${busy ? ' disabled' : ''}>${flow.busy === 'signin' ? 'Signing in…' : 'Sign in'}</button>`;
  return _frame(flow, `
    ${_head('Join your team', 'Sign in with the account your team invited.')}
    <div class="wel-card wel-panel">
      <div class="wel-art wel-art--inline">${ART_TEAM}</div>
      ${_notice(flow)}
      ${signedIn}
      ${invite}
      <div class="wel-actions">
        ${_back()}
        ${flow.inviteOpen ? '' : `<button type="button" class="btn ghost" data-action="welcome-invite-toggle">Have an invitation code?</button>`}
        ${primary}
      </div>
    </div>
    <div class="wel-foot">${_skip()}</div>`);
}

// ── 3 · choose the organization ─────────────────────────────────────────────

export function renderOrg(flow) {
  const rows = Array.isArray(flow.memberships) ? flow.memberships : [];
  const busy = flow.busy === 'establish';
  const list = rows.length
    ? rows.map((m) => {
      const role = roleLabel(m.role);
      return `<div class="wel-org">`
        + `<span class="wel-orgav" aria-hidden="true">${escapeHtml(orgInitials(m.orgName))}</span>`
        + `<div class="wel-orgtext"><div class="wel-orgname">${escapeHtml(m.orgName || 'Unnamed organization')}</div>`
        + `<div class="wel-orgmeta">${role ? `<span class="wel-chip">${escapeHtml(role)}</span>` : ''}`
        + `${infoTip('This Mac shows your team’s numbers. Social sweeps run on the owner’s Mac. Managers can run streaming captures here, one service at a time.', { label: 'What joining does' })}</div></div>`
        + `<button type="button" class="btn primary" data-action="welcome-use-org" data-org-id="${escapeHtml(m.orgId)}"${busy ? ' disabled' : ''}>${busy ? 'Connecting…' : 'Use this organization'}</button>`
        + `</div>`;
    }).join('')
    : `<p class="wel-empty">This account is not in an organization yet. Use an invitation code to join one.</p>`;
  return _frame(flow, `
    ${_head('Choose your organization')}
    <div class="wel-card wel-panel">
      <div class="wel-signed">${icon('check', { size: 16 })}<span>Signed in${flow.email ? ` · ${escapeHtml(flow.email)}` : ''}</span></div>
      ${_notice(flow)}
      <div class="wel-orgs">${list}</div>
      <div class="wel-actions">
        ${_back()}
        <button type="button" class="btn ghost" data-action="welcome-invite-toggle">Have an invitation code?</button>
      </div>
    </div>
    <div class="wel-foot">${_skip()}</div>`);
}

// ── 4 · receiving your team's data (honest waiting state) ───────────────────

function _kindRow(k) {
  const has = Number.isFinite(k.received);
  const total = Number.isFinite(k.expected) ? k.expected : null;
  const pct = has && total ? Math.max(0, Math.min(100, Math.round((k.received / total) * 100))) : null;
  const val = has
    ? `${k.received.toLocaleString('en-US')}${total ? ` of ${k.approx ? '≈' : ''}${total.toLocaleString('en-US')}` : ''}`
    : 'Waiting';
  return `<li class="wel-kind">`
    + `<span class="wel-kind-ic" aria-hidden="true">${icon(k.icon || 'list', { size: 18 })}</span>`
    + `<span class="wel-kind-lbl">${escapeHtml(k.label)}</span>`
    + `<span class="wel-meter${pct === 100 ? ' wel-meter--done' : ''}" aria-hidden="true"><span style="width:${pct == null ? 0 : pct}%"></span></span>`
    + `<span class="wel-kind-val">${escapeHtml(val)}</span></li>`;
}

const ARTIST_STATE_WORDS = Object.freeze({ applied: 'Arrived', refused: 'Not applied', waiting: 'Waiting' });

function _artistRow(a) {
  const st = a && ARTIST_STATE_WORDS[a.state] ? a.state : 'waiting';
  return `<li class="wel-kind" data-state="${escapeHtml(st)}">`
    + `<span class="wel-kind-ic" aria-hidden="true">${icon(st === 'applied' ? 'check' : 'user', { size: 18 })}</span>`
    + `<span class="wel-kind-lbl">${escapeHtml(String((a && a.name) || 'Artist'))}</span>`
    + `<span class="wel-meter${st === 'applied' ? ' wel-meter--done' : ''}" aria-hidden="true"><span style="width:${st === 'applied' ? 100 : 0}%"></span></span>`
    + `<span class="wel-kind-val">${escapeHtml(ARTIST_STATE_WORDS[st])}</span></li>`;
}

export function renderSync(flow) {
  const p = flow.sync || { state: 'waiting', senderLabel: DEFAULT_SENDER_LABEL, kinds: ARRIVES };
  const sender = p.senderLabel || DEFAULT_SENDER_LABEL;
  const waiting = p.state !== 'receiving' && p.state !== 'done';
  const status = waiting
    ? `Waiting for the first data from ${sender}`
    : (p.state === 'done' ? 'Everything has arrived' : `Receiving from ${sender}`);
  const kinds = (Array.isArray(p.kinds) && p.kinds.length ? p.kinds : ARRIVES).map(_kindRow).join('');
  // PLAN-SYNC U9: per-artist arrival (waiting → applied), figure-first.
  const artistRows = Array.isArray(p.artists) && p.artists.length
    ? `<ul class="wel-kinds wel-artists">${p.artists.map(_artistRow).join('')}</ul>` : '';
  const stays = STAYS_LOCAL.map((s) => `<li class="wel-stay"><span aria-hidden="true">${icon(s.icon, { size: 16 })}</span><span>${escapeHtml(s.label)}</span></li>`).join('');
  return _frame(flow, `
    ${_head('Your team’s data')}
    <div class="wel-card wel-panel">
      <div class="wel-sync">
        <div class="wel-mac">${BOOK}<span class="wel-macname">${escapeHtml(sender)}</span></div>
        <div class="wel-flow" aria-hidden="true"><span></span><span></span><span></span></div>
        <div class="wel-mac">${MINI(true)}<span class="wel-macname">This Mac</span></div>
      </div>
      <p class="wel-status" role="status"><span class="wel-dot${waiting ? ' wel-dot--wait' : ''}" aria-hidden="true"></span>${escapeHtml(status)}</p>
      ${artistRows}
      <h2 class="wel-h2">What will arrive</h2>
      <ul class="wel-kinds">${kinds}</ul>
      <h2 class="wel-h2">Stays on each Mac ${infoTip('Your journal, goals and tasks are never sent between Macs. Each Mac keeps its own.', { label: 'Stays on each Mac' })}</h2>
      <ul class="wel-stays">${stays}</ul>
      <div class="wel-actions">
        <span class="wel-quiet">${icon('info', { size: 14 })} You can keep going. It fills in by itself.</span>
        ${p.state === 'done' ? '' : `<button type="button" class="btn ghost" data-action="welcome-sync-check"${flow.busy === 'sync-check' ? ' disabled' : ''}>${flow.busy === 'sync-check' ? 'Checking…' : 'Check now'}</button>`}
        <button type="button" class="btn primary wel-lg" data-action="welcome-sync-continue">Continue</button>
      </div>
    </div>`);
}

// ── 5 · restore ─────────────────────────────────────────────────────────────

export function renderRestore(flow) {
  const busy = flow.busy === 'restore';
  return _frame(flow, `
    ${_head('Restore from a file')}
    <div class="wel-card wel-panel">
      <div class="wel-art wel-art--inline">${ART_RESTORE}</div>
      ${_notice(flow)}
      <div class="wel-drop">
        ${icon('upload', { size: 26 })}
        <strong>Choose a workspace .zip</strong>
        <span class="wel-quiet">A file made with Settings › Data & backups › Export workspace, or a backup.</span>
        <button type="button" class="btn primary" data-action="welcome-restore-pick"${busy ? ' disabled' : ''}>${busy ? 'Opening…' : 'Choose file…'}</button>
      </div>
      <p class="wel-quiet">${icon('shield', { size: 14 })} You are asked to confirm before anything changes, and the app restarts when the restore finishes. ${infoTip('Nothing is replaced on this Mac until you confirm. If this Mac already has a workspace, you can save a safety copy first.', { label: 'Before anything changes' })}</p>
      <div class="wel-actions">${_back()}</div>
    </div>
    <div class="wel-foot">${_skip()}</div>`);
}

// ── 6 · keep this Mac running ───────────────────────────────────────────────

function _opt({ iconName, title, sub, on, key, tip, disabled, note }) {
  // The house `.toggle` switch, named by its row title (a bare switch is an axe
  // critical). Written here rather than via components/controls.js toggle() so
  // the optional disabled state (dev-build login item) is first-class.
  const control = `<button type="button" class="toggle${on ? ' on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}"`
    + ` aria-label="${escapeHtml(title)}" data-action="welcome-toggle" data-key="${escapeHtml(key)}"`
    + `${disabled ? ' disabled aria-disabled="true"' : ''}><span class="knob"></span></button>`;
  return `<div class="wel-opt">`
    + `<span class="wel-opt-ic" aria-hidden="true">${icon(iconName, { size: 20 })}</span>`
    + `<div><div class="wel-opt-t"><span>${escapeHtml(title)}</span>${infoTip(tip, { label: title })}</div>`
    + `<div class="wel-opt-s">${escapeHtml(note || sub)}</div></div>${control}</div>`;
}

export function renderKeep(flow) {
  const k = flow.keep || {};
  const loginOk = k.loginSupported !== false;
  const busy = flow.busy === 'keep';
  return _frame(flow, `
    ${_head('Keep this Mac running', 'Then the numbers are fresh every morning.')}
    <div class="wel-card wel-panel">
      <div class="wel-keep">
        <div class="wel-keep-art">${MINI(true)}</div>
        <div class="wel-opts">
          ${_opt({ iconName: 'play', title: 'Open at login', sub: 'After a restart or power cut', key: 'loginItem',
            on: loginOk && k.loginItem === true, disabled: !loginOk, note: loginOk ? '' : DEV_BUILD_NOTE,
            tip: 'Fanmetrics opens by itself when this Mac starts, so nothing waits for someone to open it.' })}
          ${_opt({ iconName: 'moon', title: 'Keep this Mac awake while Fanmetrics is open', sub: 'The screen can still sleep', key: 'keepAwake',
            on: k.keepAwake === true,
            tip: 'This Mac will not go to sleep while Fanmetrics is open. The display still turns off to save power.' })}
          ${k.teamCaptureOffered === true
            ? _opt({ iconName: 'headphones', title: TEAM_CAPTURE_LABEL, sub: _teamCaptureSub(k), key: 'teamCapture',
              on: k.teamCapture === true,
              tip: `${TEAM_CAPTURE_HELP} You can change it later in Settings, Team.` }) : ''}
        </div>
      </div>
      ${_notice(flow)}
      <div class="wel-actions">
        ${_back()}
        <button type="button" class="btn ghost" data-action="welcome-keep-skip"${busy ? ' disabled' : ''}>Not now</button>
        <button type="button" class="btn primary wel-lg" data-action="welcome-keep-continue"${busy ? ' disabled' : ''}>Continue</button>
      </div>
    </div>`);
}

// ── 7 · done ────────────────────────────────────────────────────────────────

function _tile(big, label, lead = '') {
  return `<div class="wel-card wel-tile"><span class="wel-big">${big}</span><span class="wel-tlbl">${lead}${escapeHtml(label)}</span></div>`;
}

// The keep page's one-line sub for the team switch.
function _teamCaptureSub(k) {
  return k && k.teamCaptureSyncOn === false ? 'Needs sync between Macs on' : 'Starts after a restart';
}

/** True when the last page's change waits only on a restart (Restart now makes sense). */
export function teamCaptureRestartApplies(flow) {
  const k = (flow && flow.keep) || {};
  if (k.teamCaptureChange === 'off') return true;
  return k.teamCaptureChange === 'on' && k.teamCaptureSyncOn !== false;
}

// The team switch on the last page: what changed, or that it stays on.
export function teamCaptureDoneLine(flow) {
  const k = (flow && flow.keep) || {};
  const reopen = flow && flow.canRelaunch === true ? '' : ' Quit it and open it again to apply this now.';
  let words = null;
  if (k.teamCaptureChange === 'on' && k.teamCaptureSyncOn === false) {
    // Saved, but main ignores it until sync between Macs is on (fix round 2):
    // a restart alone would change nothing, so none is offered.
    words = 'Streaming captures on this Mac are saved on.'
      + ' They start once sync between Macs is on in Settings, Team, and Fanmetrics restarts.';
  } else if (k.teamCaptureChange === 'on') {
    words = 'Streaming captures start after Fanmetrics restarts.' + reopen;
  } else if (k.teamCaptureChange === 'off') {
    words = 'Streaming captures here stop going through the team after Fanmetrics restarts. '
      + 'This Mac keeps receiving the team’s numbers.' + reopen;
  } else if (k.teamCaptureOffered === true && k.teamCapturePrior === true) {
    words = 'Streaming captures stay on for this Mac. You can change it in Settings, Team.';
  }
  return words ? `<p class="wel-quiet">${icon('headphones', { size: 14 })} ${escapeHtml(words)}</p>` : '';
}

export function renderDone(flow, workspace) {
  const artists = (workspace && Array.isArray(workspace.artists)) ? workspace.artists : [];
  const names = artists.map((a) => (a && a.name) || '').filter(Boolean).slice(0, 4);
  const k = flow.keep || {};
  const joined = flow.path === 'team' && !!flow.orgId;
  const tiles = [
    joined
      ? _tile(escapeHtml(orgInitials(flow.orgName)), flow.orgName || 'Organization')
      : _tile(String(artists.length), artists.length === 1 ? 'Artist' : 'Artists', avatarStack(names, 18)),
    joined
      ? _tile('Waiting', `For ${(flow.sync && flow.sync.senderLabel) || DEFAULT_SENDER_LABEL}`)
      : _tile('None yet', 'Data received'),
    _tile(k.loginSupported === false ? 'Dev build' : (k.loginItem === true ? 'On' : 'Off'), 'Open at login'),
    _tile(k.keepAwake === true ? 'On' : 'Off', 'Stays awake'),
  ].join('');
  return _frame(flow, `
    <div class="wel-done"><div class="wel-check" aria-hidden="true">${icon('check', { size: 44 })}</div>${_head('You’re set')}</div>
    <div class="wel-card wel-panel">
      <div class="wel-tiles">${tiles}</div>
      ${teamCaptureDoneLine(flow)}
      ${_notice(flow)}
      <div class="wel-actions wel-actions--center">
        ${teamCaptureRestartApplies(flow) && flow.canRelaunch === true ? `<button type="button" class="btn ghost wel-lg" data-action="welcome-restart"${flow.busy === 'restart' ? ' disabled' : ''}>${icon('refresh', { size: 16 })}<span>Restart now</span></button>` : ''}
        <button type="button" class="btn primary wel-lg" data-action="welcome-finish">${icon('dashboard', { size: 16 })}<span>Open Today</span></button>
        <button type="button" class="btn ghost wel-lg" data-action="help-open">${icon('question-bubble', { size: 16 })}<span>Help (⌘?)</span></button>
      </div>
    </div>`);
}

// ── dispatcher ──────────────────────────────────────────────────────────────

export function renderWelcome(flow, workspace) {
  if (!flow || typeof flow !== 'object') return '';
  switch (flow.step) {
    case 'signin': return renderSignin(flow);
    case 'org': return renderOrg(flow);
    case 'sync': return renderSync(flow);
    case 'restore': return renderRestore(flow);
    case 'keep': return renderKeep(flow);
    case 'done': return renderDone(flow, workspace);
    default: return renderChoose(flow);
  }
}
