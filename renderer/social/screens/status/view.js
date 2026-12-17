// screens/status/view.js — "Is everything working?" (1.6 B5).
//
// Mocked in .sa-work/mocks/selfservice/status.html (writer + reader frames).
// Pure HTML-string render: no DOM, no window.api, no state mutation. Takes the
// view model adapters/status-adapter.js builds; every interpolated value passes
// through escapeHtml(); every control is a delegated `data-action` (no inline
// on*). Styles: styles/20-status.css (`.sta-*`, tokens only, 12px floor).
//
// A row (2026-10-01, "status looks sloppy") = ONE state tile (the area icon on
// its state tint, with the state in words as its accessible name) + the name
// (ⓘ) + ONE short status line + an optional compact graphic + EXACTLY ONE fix
// button in a fixed, right-aligned action column. No dot, no row wash: the tile
// and the line carry attention. Captures' detail opens BELOW its row (grouped
// by what each account needs, healthy ones folded into "+N working"). An
// unreadable figure is "—" with its reason behind an ⓘ: missing is never 0.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip, platformLogo, artistAvatar } from '../../components/figure-kit.js';
import { figDrawn, syncCardNeedsYou } from '../../adapters/status-adapter.js';
import { isSafetyKey } from '../../adapters/sync-safety-adapter.js';
import { renderToolsCard, renderStorageSheet, renderDiagSheet } from './tools-view.js';
import { settingsLinkAttrs } from '../../core/settings-anchor.js';

const e = escapeHtml;

// A CSS width/offset (0–100), two decimals. A layout coordinate, not a printed figure.
const cssW = (n) => `${Math.round(Math.max(0, Math.min(100, Number(n) || 0)) * 100) / 100}%`;

function dot(state, label) {
  return `<span class="sta-dot sta-dot--${e(state)}" role="img" aria-label="${e(label)}"></span>`;
}

// ── figures ─────────────────────────────────────────────────────────────────

const GROUP_TONE = Object.freeze({ stopped: 'bad', signin: 'warn', due: 'warn', off: 'off', ok: 'ok' });
const BAR_ORDER = Object.freeze(['stopped', 'signin', 'due', 'off', 'ok']);

// Captures' figure: ONE segmented bar (stopped | sign-in | overdue | off |
// working) at a fixed width that never wraps, plus Show/Hide. The whole
// control is the disclosure for the detail below the row. The counts are in
// the row line and the button's name; the bar is their proportion.
function figAccounts(fig, rowKey, open) {
  const c = fig.counts || {};
  const segs = BAR_ORDER.filter((g) => Number(c[g]) > 0)
    .map((g) => `<i class="sta-seg sta-seg--${GROUP_TONE[g]}" style="flex-grow:${e(String(Number(c[g])))}"></i>`).join('');
  const words = [c.stopped ? `${c.stopped} stopped` : '', c.signin ? `${c.signin} sign-in expired` : '', c.due ? `${c.due} overdue` : '', c.off ? `${c.off} off` : '', c.ok ? `${c.ok} working` : '']
    .filter(Boolean).join(', ');
  const id = `sta-detail-${e(rowKey)}`;
  return `<button type="button" class="sta-strip" data-action="status-detail" data-key="${e(rowKey)}" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${id}"`
    + ` aria-label="${e(`${fig.total} accounts: ${words}. ${open ? 'Hide' : 'Show'} accounts`)}">`
    + `<span class="sta-segs" aria-hidden="true">${segs}</span>`
    + `<span class="sta-disc" aria-hidden="true">${open ? 'Hide' : 'Show'}${icon(open ? 'chevron-up' : 'chevron-down', { size: 14 })}</span>`
    + `</button>`;
}

// One account chip: logo, then its name (or the @handle when the artist holds
// two accounts on that platform), then the artist when more than one is shown.
function acctChip(it, multiArtist, groupLabel) {
  const who = [it.artist, it.persona && it.persona !== it.artist ? it.persona : ''].filter(Boolean).join(' · ');
  const name = it.handle ? `${it.label === it.handle ? it.platform : it.label} ${it.handle}` : it.label;
  const title = [who, name, groupLabel, it.manual ? 'captured by hand' : ''].filter(Boolean).join(' — ');
  return `<li class="sta-acct" title="${e(title)}" aria-label="${e(title)}">`
    + `<span class="sta-acct-logo" aria-hidden="true">${platformLogo(it.platformKey, 18)}</span>`
    + `<span class="sta-acct-l${it.showHandle ? ' is-handle' : ''}" aria-hidden="true">${e(it.label)}</span>`
    + (multiArtist && it.artist ? `<span class="sta-acct-av" aria-hidden="true">${artistAvatar(it.artist, 18)}</span>` : '')
    + `</li>`;
}

// The chip track fits the longest label, so a handle is never broken or cut
// and every chip in the detail keeps one width (196px floor = the CSS default).
function chipTrack(fig) {
  let longest = 0;
  for (const g of Array.isArray(fig.groups) ? fig.groups : []) for (const it of g.items) longest = Math.max(longest, String(it.label || '').length);
  const px = Math.ceil(longest * 8.2 + 48 + (fig.multiArtist ? 26 : 0));
  return px > 196 ? ` style="grid-template-columns:repeat(auto-fill, minmax(min(100%, ${px}px), 1fr))"` : '';
}

function capturesDetail(fig, rowKey) {
  const cause = fig.cause
    ? `<div class="sta-cause" role="note"><span class="sta-cause-ic" aria-hidden="true">${icon('clock', { size: 16 })}</span>`
      + `<span class="sta-cause-t">${e(fig.cause.text)}</span>${fig.cause.tip ? infoTip(fig.cause.tip, { label: 'Which accounts the schedule runs' }) : ''}`
      + `<button type="button" class="btn sta-btn--quiet"${navAttrs(fig.cause.fix)}>${e(fig.cause.fix.label)}</button></div>`
    : '';
  const track = chipTrack(fig);
  const groups = (Array.isArray(fig.groups) ? fig.groups : []).map((g) => `<section class="sta-grp sta-grp--${e(GROUP_TONE[g.key] || 'off')}" aria-label="${e(`${g.label}, ${g.items.length}`)}">`
    + `<h3 class="sta-grp-h"><i class="sta-seg sta-seg--${e(GROUP_TONE[g.key] || 'off')}" aria-hidden="true"></i><span class="sta-grp-l">${e(g.label)}</span><span class="sta-n">${e(String(g.items.length))}</span>${infoTip(g.tip, { label: g.label })}</h3>`
    + `<ul class="sta-accts"${track}>${g.items.map((it) => acctChip(it, fig.multiArtist, g.label)).join('')}</ul></section>`).join('');
  const fine = fig.okCount > 0
    ? `<p class="sta-fine"><span aria-hidden="true">${icon('check', { size: 14 })}</span>+${e(String(fig.okCount))} working</p>`
    : '';
  return `<div class="sta-detail" id="sta-detail-${e(rowKey)}" data-detail="${e(rowKey)}">${cause}${groups}${fine}</div>`;
}

function figDay(fig) {
  const dots = (fig.runs || []).map((r) => `<span class="t${r.ok ? '' : ' t--bad'}" style="left:${cssW(r.pos)}"></span>`).join('');
  const next = fig.nextPos === null || fig.nextPos === undefined ? '' : `<span class="t t--next" style="left:${cssW(fig.nextPos)}"></span>`;
  const now = fig.nowPos === null || fig.nowPos === undefined ? '' : `<span class="now" style="left:${cssW(fig.nowPos)}"></span>`;
  return `<div class="sta-day" role="img" aria-label="Today, 24 hours">${dots}${next}${now}</div>`
    + `<div class="sta-axis" aria-hidden="true"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>`;
}

function figLink(fig) {
  return `<div class="sta-link"><b>${e(fig.from)}</b>`
    + `<svg class="line" viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true"><path d="M2 8H94" stroke="var(--good)" stroke-width="2" stroke-dasharray="3 5" stroke-linecap="round"/><path d="M90 3l6 5-6 5" fill="none" stroke="var(--good)" stroke-width="2" stroke-linecap="round"/></svg>`
    + `<b>${e(fig.to)}</b></div>`;
}

function figDisk(fig) {
  const w = (n) => (Number.isFinite(n) ? cssW(n) : '0%');
  return `<div class="sta-disk" aria-hidden="true"><span class="sa" style="width:${w(fig.appPct)}"></span><span class="other" style="width:${w(fig.otherPct)}"></span></div>`
    + `<div class="sta-leg"><span><i class="sa"></i>Fanmetrics ${e(fig.appLabel)}</span><span><i class="other"></i>Other apps</span></div>`;
}

function figVersion(fig) {
  return `<div class="sta-ver"><span class="v">${e(fig.current)}</span>`
    + (fig.latest ? `<span aria-hidden="true">${icon('chevron-right', { size: 14 })}</span><span class="sta-chip sta-chip--warn">${e(`${fig.latest} ${fig.latestLabel}`)}</span>` : '')
    + `</div>`;
}

function figure(fig, rowKey = '', open = false) {
  if (!fig || typeof fig !== 'object') return '<span class="sta-dash">—</span>';
  switch (fig.kind) {
    case 'accounts': return figAccounts(fig, rowKey, open);
    case 'day': return figDay(fig);
    case 'link': return figLink(fig);
    case 'disk': return figDisk(fig);
    case 'version': return figVersion(fig);
    case 'result':
      return `<span class="sta-result sta-result--${fig.ok ? 'ok' : 'bad'}"><span aria-hidden="true">${icon(fig.ok ? 'check' : 'close', { size: 14 })}</span>${e(fig.text)}</span>`;
    case 'dash':
      return `<span class="sta-dash" aria-label="Unknown">—</span>${infoTip(fig.reason, { label: 'Why this is unknown' })}`;
    case 'text': return `<span class="sta-text">${e(fig.text)}</span>`;
    default: return '<span class="sta-dash">—</span>';
  }
}

// ── fix button ──────────────────────────────────────────────────────────────

function fixButton(row) {
  const f = row.fix || {};
  const tone = f.tone === 'primary' ? ' primary' : (f.tone === 'bad' ? ' primary sta-btn--bad' : '');
  const label = e(f.label || '');
  if (f.run) {
    return `<button type="button" class="btn${tone}" data-action="status-run" data-key="${e(row.key)}" data-run="${e(f.run)}"`
      + `${f.busy ? ' disabled aria-busy="true"' : ''}>${label}</button>`;
  }
  return `<button type="button" class="btn${tone}"${navAttrs(f)}>${label}</button>`;
}

// A navigation fix. Settings links go through the one reusable deep-link
// shape (core/settings-anchor.js: section plus an optional block anchor);
// every other route keeps the plain open-artist-at attributes.
function navAttrs(f) {
  const route = f.route || 'today';
  if (route === 'settings') return settingsLinkAttrs({ section: f.section || null, anchor: f.anchor || null });
  return ` data-action="open-artist-at" data-route="${e(route)}"${f.section ? ` data-section="${e(f.section)}"` : ''}`;
}

function secondaryButton(row) {
  const s = row.secondary;
  if (!s || !s.action) return '';
  return `<button type="button" class="btn sta-btn--quiet" data-action="${e(s.action)}" data-key="${e(row.key)}" aria-haspopup="dialog">${e(s.label || '')}</button>`;
}

function lineSegs(t) {
  const s = String(t || '');
  return s.split(' · ').map((x) => `<span class="sta-line__s">${e(x)}</span>`).join(' · ');
}

function row(r, openKeys) {
  // The viewer's choice (true / false) wins; untouched, the detail opens by
  // itself when an account has stopped or needs a sign-in.
  const chosen = openKeys && typeof openKeys[r.key] === 'boolean' ? openKeys[r.key] : null;
  const open = !!(r.fig && r.fig.kind === 'accounts') && (chosen === null ? r.fig.defaultOpen === true : chosen);
  return `<div class="sta-row sta-row--${e(r.state)}${open ? ' is-open' : ''}" role="listitem" data-row="${e(r.key)}">`
    + `<span class="sta-ic sta-ic--${e(r.state)}" role="img" aria-label="${e(r.dotLabel)}">${icon(r.iconName, { size: 20 })}</span>`
    + `<div class="sta-who"><div class="sta-name"><span>${e(r.name)}</span>${infoTip(r.tip, { label: r.name })}</div>`
    + `<div class="sta-line" title="${e(r.line || '')}">${lineSegs(r.line)}</div></div>`
    + `<div class="sta-fig">${figDrawn(r.fig) ? figure(r.fig, r.key, open) : ''}</div>`
    + `<div class="sta-fix">${secondaryButton(r)}${fixButton(r)}</div>`
    + (open ? capturesDetail(r.fig, r.key) : '')
    + `</div>`;
}

// ── Team sync notices (fix16 w-ui) ──────────────────────────────────────────
// Figure first, one line, the details behind ⓘ, at most one action. A choice
// that replaces data asks once more in place (Cancel · confirm).

const DOT_WORDS = Object.freeze({ bad: 'Not working', warn: 'Needs a look', info: 'Good to know' });

function noticeAction(n) {
  // 1.8.3 safety cards: up to two buttons (the second may be the primary one).
  if (Array.isArray(n.actions) && n.actions.length) {
    return n.actions.slice(0, 2).map((a) => `<button type="button" class="btn${a.primary ? ' primary' : ''}" data-action="${e(a.action)}"`
      + `${a.partition ? ` data-partition="${e(a.partition)}"` : ''}${n.busy ? ' disabled aria-busy="true"' : ''}>`
      + `${e(n.busy && a.action === 'status-safety-xcheck' ? 'Comparing…' : a.label)}</button>`).join('');
  }
  const a = n.action;
  if (!a) return '';
  if (a.run) {
    return `<button type="button" class="btn" data-action="status-run" data-key="sync" data-run="${e(a.run)}">${e(a.label)}</button>`;
  }
  return `<button type="button" class="btn" data-action="${e(a.action)}"`
    + `${a.partition ? ` data-partition="${e(a.partition)}"` : ''}${n.busy ? ' disabled aria-busy="true"' : ''}>${e(a.label)}</button>`;
}

function noticeConfirm(n) {
  const c = n.confirm;
  return `<div class="sta-nconfirm" role="alert"><p>${e(c.text)}</p><div class="sta-confirm-act">`
    + `<button type="button" class="btn" data-action="status-sync-cancel"${n.busy ? ' disabled' : ''}>Cancel</button>`
    + `<button type="button" class="btn primary" data-action="${e(c.action)}"${c.partition ? ` data-partition="${e(c.partition)}"` : ''}`
    + `${n.busy ? ' disabled aria-busy="true"' : ''}>${e(n.busy ? 'Working…' : c.label)}</button>`
    + `</div></div>`;
}

function notice(n) {
  // FU-BOOT: 'info' is a thing to know (no action, neutral dot).
  const tone = n.tone === 'bad' ? 'bad' : (n.tone === 'info' ? 'info' : 'warn');
  const two = Array.isArray(n.actions) && n.actions.length > 1;
  return `<section class="sta-card sta-notice sta-notice--${tone}" role="listitem" aria-label="${e(n.figure)}" data-notice="${e(n.key)}"${isSafetyKey(n.key) ? ' data-safety="1"' : ''}>`
    + dot(tone === 'info' ? 'off' : tone, DOT_WORDS[tone])
    + `<div class="sta-nbody"><div class="sta-nfig">${e(n.figure)}</div>`
    + `<p class="sta-nline"><span>${e(n.line)}</span>${n.tip ? infoTip(n.tip, { label: n.figure }) : ''}</p>`
    + (n.confirm ? noticeConfirm(n) : '')
    + `</div>`
    + (n.confirm ? '' : `<div class="sta-fix${two ? ' sta-sf-two' : ''}">${noticeAction(n)}</div>`)
    + `</section>`;
}

/** The Team sync tone the Status screen shows (syncTone, via buildStatusVM); null when unread. */
export function statusHeadlineTone(vm) {
  return vm && vm.verdict && typeof vm.verdict.syncTone === 'string' ? vm.verdict.syncTone : null;
}

/** The team-sync cards Status draws with a warn/bad dot (safety, hold, problem, replaced): the ones the topbar dot counts. */
export function statusCards(vm) {
  return (vm && Array.isArray(vm.notices) ? vm.notices : []).filter(syncCardNeedsYou);
}

function notices(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return `<div class="sta-notices" role="list" aria-label="Needs a choice">${list.map(notice).join('')}</div>`;
}

// ── header ──────────────────────────────────────────────────────────────────

// The summary in words, the same counts the title is made from:
// "2 need you · 1 to check · 3 working · 4 off".
function summary(v) {
  const parts = Array.isArray(v.summary) ? v.summary : [];
  if (!parts.length) return '';
  return `<p class="sta-sum" aria-label="Summary">${parts.map((p) => `<span class="sta-sum-i sta-sum--${e(p.tone)}">`
    + `<b class="sta-n">${e(String(p.n))}</b> ${e(p.words)}</span>`).join('<span class="sta-sep" aria-hidden="true">·</span>')}</p>`;
}

function head(v) {
  return `<div class="sta-head">`
    + `<div class="sta-verdict sta-verdict--${e(v.tone)}" aria-hidden="true">${icon('shield', { size: 36 })}</div>`
    + `<div class="sta-headtext">`
    + `<h1 class="sta-h1">${e(v.title)}</h1>`
    + (v.sub ? `<div class="sta-sub">${e(v.sub)}</div>` : '')
    + summary(v) + `</div>`
    + `<button type="button" class="btn" data-action="status-recheck">${icon('refresh', { size: 15 })}<span>Check again</span></button>`
    + `</div>`;
}

// ── right rail ──────────────────────────────────────────────────────────────

function keepDot(k, label) {
  if (!k) return `<dd><span class="sta-dash" aria-label="${e(label)}: unknown">—</span></dd>`;
  const state = k.supported === false ? 'off' : (k.enabled ? 'ok' : 'off');
  const word = k.supported === false ? 'not available in a development build' : (k.enabled ? 'on' : 'off');
  return `<dd>${dot(state, `${label}: ${word}`)}</dd>`;
}

function sideThisMac(s) {
  return `<section class="sta-card sta-sc" aria-label="This Mac">`
    + `<div class="sta-mac"><span class="sta-mac-ic" aria-hidden="true">${icon('monitor', { size: 28 })}</span>`
    + `<div><h2 class="sta-h3">This Mac</h2><div class="sta-quiet">${e(s.roleLine)}</div></div></div>`
    + `<dl class="sta-kv">`
    + (s.orgName ? `<dt>Organization</dt><dd>${e(s.orgName)}</dd>` : '')
    + `<dt>Opens at login</dt>${keepDot(s.loginItem, 'Opens at login')}`
    + `<dt>Stays awake</dt>${keepDot(s.keepAwake, 'Stays awake')}`
    + `</dl></section>`;
}

function sideNotify(s) {
  const n = s.notify || {};
  const banner = n.preview
    ? `<div class="sta-banner"><span class="app" aria-hidden="true">${icon('zap', { size: 20 })}</span>`
      + `<div><b>Fanmetrics</b><p>${e(n.preview)}</p></div></div>`
    : '';
  return `<section class="sta-card sta-sc" aria-label="Mac notifications">`
    + `<h2 class="sta-h3"><span aria-hidden="true">${icon('bell', { size: 16 })}</span><span>Mac notifications</span>`
    + `${infoTip('A red row raises one Mac notification. The same problem is announced again at most once a day, until it is fixed.', { label: 'Mac notifications' })}</h2>`
    + banner
    + `<div class="sta-rule"><span id="sta-notify-l">When a row turns red</span>`
    + `<button type="button" class="toggle${n.enabled ? ' on' : ''}" role="switch" aria-checked="${n.enabled ? 'true' : 'false'}" aria-labelledby="sta-notify-l" data-action="status-toggle-notify"><span class="knob"></span></button></div>`
    + (n.enabled && n.nextReminder ? `<div class="sta-quiet"><span aria-hidden="true">${icon('clock', { size: 14 })}</span>Next reminder ${e(n.nextReminder)}</div>` : '')
    + `</section>`;
}

// ── Backups sheet (Restore) ─────────────────────────────────────────────────

function sheetBody(v) {
  if (v.done) {
    return `<div class="sta-sheet-msg" role="status"><span aria-hidden="true">${icon('refresh', { size: 18 })}</span>`
      + `<p>Restoring. Fanmetrics will restart in a moment.</p></div>`;
  }
  if (v.confirm) {
    return `<div class="sta-confirm" role="alert"><p>${e(v.confirm.text)}</p>`
      + `<div class="sta-confirm-act">`
      + `<button type="button" class="btn" data-action="status-backups-cancel"${v.restoring ? ' disabled' : ''}>Cancel</button>`
      + `<button type="button" class="btn primary sta-btn--bad" data-action="status-backups-restore" data-name="${e(v.confirm.name)}"`
      + `${v.restoring ? ' disabled aria-busy="true"' : ''}>${v.restoring ? 'Restoring…' : 'Restore this copy'}</button>`
      + `</div></div>`;
  }
  if (v.loading) return `<p class="sta-quiet" role="status">Reading the backups…</p>`;
  if (v.error) return `<p class="sta-sheet-err" role="alert">${e(v.error)}</p>`;
  if (!v.rows.length) return `<p class="sta-quiet">No backups on this Mac yet.</p>`;
  return `<ul class="sta-blist" aria-label="Backups on this Mac">${v.rows.map((r) => `<li class="sta-bitem">`
    + `<div class="sta-bmain"><div class="sta-bdate">${e(r.date)}</div>`
    + `<div class="sta-bmeta"><span class="sta-chip">${e(r.kind)}</span><span>${e(r.size)}</span>`
    + (r.through ? `<span>${e(r.through)}</span>` : '') + `</div>`
    + (r.note && !r.damaged ? `<div class="sta-bmeta"><span>${e(r.note)}</span></div>` : '')
    + (r.damaged ? `<div class="sta-bnewer">Damaged copy — it can't be restored</div>`
      : r.newer ? `<div class="sta-bnewer">Made by a newer version of Fanmetrics</div>` : '')
    + `</div>`
    + `<button type="button" class="btn" data-action="status-backups-pick" data-name="${e(r.name)}"${r.newer || r.damaged ? ' disabled' : ''}>Restore…</button>`
    + `</li>`).join('')}</ul>`
    + (v.checking ? `<p class="sta-quiet" role="status">Checking each copy is whole…</p>` : '');
}

/** The Backups sheet (a modal over the Status page); '' when closed. */
export function renderBackupSheet(v) {
  if (!v || !v.open) return '';
  return `<div class="sta-scrim" data-action="status-backups-close" aria-hidden="true"></div>`
    + `<div class="sta-sheet" role="dialog" aria-modal="true" aria-labelledby="sta-sheet-h" data-scroll-preserve="sta-sheet">`
    + `<div class="sta-sheet-head"><h2 class="sta-h3" id="sta-sheet-h"><span aria-hidden="true">${icon('shield', { size: 18 })}</span><span>Backups</span></h2>`
    + `<button type="button" class="btn" data-action="status-backups-close"${v.restoring || v.done ? ' disabled' : ''}>Done</button></div>`
    + `<div class="sta-rule"><span id="sta-nightly-l">Back up every night, keep 14</span>`
    + `<button type="button" class="toggle${v.nightlyEnabled ? ' on' : ''}" role="switch" aria-checked="${v.nightlyEnabled ? 'true' : 'false'}" aria-labelledby="sta-nightly-l" data-action="status-toggle-nightly"${v.restoring || v.done ? ' disabled' : ''}><span class="knob"></span></button></div>`
    + sheetBody(v)
    + `</div>`;
}

// ── screen ──────────────────────────────────────────────────────────────────

/**
 * renderStatus(vm, { loading, error }) → the routed body.
 *   vm       — adapters/status-adapter.js buildStatusVM() ({ ok:false } when unread)
 *   loading  — first read in flight
 *   error    — a one-line reason when the read failed (with Retry)
 *   sheet    — adapters/status-adapter.js backupSheetVM() (the Backups sheet) or null
 *   tools    — the housekeeping card (tools-adapter.js): { storage: storageRowVM(),
 *              storageSheet: storageSheetVM()|null, diagSheet: diagSheetVM()|null } or null
 *   open     — { [rowKey]: true } for the rows whose detail is open (Captures)
 */
export function renderStatus(vm, { loading = false, error = '', sheet = null, tools = null, open = null } = {}) {
  if (!vm || vm.ok !== true) {
    const body = loading
      ? `<p class="sta-empty" role="status">Checking this Mac…</p>`
      : `<div class="sta-empty" role="alert"><p>${e(error || 'Could not read the status of this Mac.')}</p>`
        + `<button type="button" class="btn" data-action="status-recheck">Try again</button></div>`;
    return `<div class="sta-page"><div class="sta-wrap"><div class="sta-head"><div class="sta-headtext"><h1 class="sta-h1">Status</h1></div></div>${body}</div></div>`;
  }
  return `<div class="sta-page" data-role="${e(vm.role)}"><div class="sta-wrap"><div class="sta">`
    + `<div class="sta-main">${head(vm.verdict)}${notices(vm.notices)}`
    + `<div class="sta-card sta-list sta-areas" role="list" aria-label="Areas">${vm.rows.map((r) => row(r, open)).join('')}</div>`
    + `${tools ? renderToolsCard(tools.storage) : ''}</div>`
    + `<aside class="sta-side">${sideThisMac(vm.side)}${sideNotify(vm.side)}</aside>`
    + `</div></div>${renderBackupSheet(sheet)}`
    + `${tools ? renderStorageSheet(tools.storageSheet) + renderDiagSheet(tools.diagSheet) : ''}</div>`;
}
