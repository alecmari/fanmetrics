// overlays/customizer.js — the Customizer: a SHEET in the main window (1.6 B4).
//
// Mocked in .sa-work/mocks/customizer/ (README.md is the spec). One scrim, one
// sheet: a LIVE PREVIEW on the left (real components on real tokens — the
// tokens land on <html>, so the whole app behind the scrim changes as well),
// and the controls on the right: three presets, then Text / Seeing / Moving &
// clicking. Every option is a PICTURE first (figure-first, owner 2026-09-27).
//
//   Esc  = Revert + close      Done = keep     Revert = undo this sheet session
//   Reset = the defaults (Text size back to 100% on THIS display)
//
// It is a sheet, not a window, so there is no IPC beyond the existing Text size
// path (components/appearance-panel.js setTextSize → TEXT_SIZE → the same
// controller the View menu drives). It lives on the window's display, so "This
// display" is always the one showing it.
//
// State: ctx.customizer = null (closed) or
//   { snap, dirty, zoom, openerSel }   snap = what Revert restores
//
// Host seam (app.js): rendered into the 'whatsnew' overlay host beside Help
// (the two are never open together — each opener closes the other); opened by
// `customizer-open` (⌘K "Customize", View › Customize…, Settings › Appearance
// › More); Escape is handled in app.js (closeCustomizer(ctx, { revert:true })).
import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { installDialogFocusTrap, focusFirstIn } from '../components/dialog-focus.js';
import { openerSelectorFor, restoreOpener } from '../core/overlay-modality.js';
import { loadProfile } from '../profile.js';
import { renderChart } from '../components/chart-kernel.js';
import { deltaChip, statPill, platformLogo } from '../components/figure-kit.js';
import { livelinessControl } from '../components/kit/liveliness.js';
import {
  CHART_LINE_SPEC,
  LEADINGS,
  NUM_SCALES,
  NUM_WEIGHTS,
  PRESETS,
  PRESET_IDS,
  TARGET_IDS,
  TEXT_SIZE_CHOICES,
  presetOf,
} from '../components/appearance-model.js';
import {
  applyOption,
  applyPreset,
  getAppearance,
  glassChoiceOf,
  readTextSize,
  resetCustomizer,
  restoreAppearance,
  setPalette,
  setTextSize,
  snapshotAppearance,
} from '../components/appearance-panel.js';

const e = escapeHtml;
const SHEET_SEL = '.cz-modal';

// Boot-eager, idempotent, inert while `.cz-modal` is not in the DOM.
installDialogFocusTrap(SHEET_SEL);

// ── the option pictures (static, no user text) ─────────────────────────────
const AA = (px) => `<span class="cz-aa" style="font-size:${px}px">Aa</span>`;
const NUM = (px, wt) => `<span class="cz-nfig" style="font-size:${px}px;font-weight:${wt}">48K</span>`;
const LEAD = (g) => `<svg viewBox="0 0 34 26" width="34" height="26" aria-hidden="true">${[0, 1, 2].map((i) => `<rect x="2" y="${4 + i * g}" width="${i === 2 ? 20 : 30}" height="3" rx="1.5" fill="currentColor"/>`).join('')}</svg>`;
const CONTR = (hi) => `<svg viewBox="0 0 34 26" width="34" height="26" aria-hidden="true"><circle cx="17" cy="13" r="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M17 3a10 10 0 0 1 0 20z" fill="currentColor" opacity="${hi ? 1 : 0.4}"/></svg>`;
const GL = (a, solid) => `<span class="cz-gl"><i></i><b style="opacity:${a}${solid ? ';backdrop-filter:none' : ''}"></b></span>`;
const TGT = (px) => `<span class="cz-tgt" style="width:${px}px;height:${px}px"></span>`;
const LW = (px) => `<svg viewBox="0 0 40 26" width="40" height="26" aria-hidden="true"><path d="M3 20 L14 12 L24 16 L37 5" fill="none" stroke="currentColor" stroke-width="${px}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const PRESET_ART = {
  standard: '<svg viewBox="0 0 96 56" aria-hidden="true"><rect x="4" y="6" width="88" height="44" rx="6" fill="var(--bg-2)"/><rect x="12" y="14" width="30" height="5" rx="2" fill="var(--text-3)"/><text x="12" y="38" font-size="14" font-weight="500" fill="var(--text)" font-family="var(--font-num)">48K</text><path d="M52 40 L62 32 L72 35 L84 22" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/></svg>',
  easier: '<svg viewBox="0 0 96 56" aria-hidden="true"><rect x="4" y="6" width="88" height="44" rx="6" fill="var(--sf-raised)" stroke="var(--text-2)" stroke-width="1.5"/><text x="12" y="38" font-size="20" font-weight="700" fill="var(--text)" font-family="var(--font-num)">48K</text><path d="M58 40 L68 31 L76 34 L86 20" fill="none" stroke="var(--accent)" stroke-width="3.5" stroke-linecap="round"/></svg>',
  tv: '<svg viewBox="0 0 96 56" aria-hidden="true"><rect x="6" y="4" width="84" height="42" rx="4" fill="var(--text)"/><rect x="10" y="8" width="76" height="34" rx="2" fill="var(--sf-raised)"/><text x="16" y="34" font-size="20" font-weight="800" fill="var(--text)" font-family="var(--font-num)">48K</text><path d="M60 36 L68 28 L75 31 L82 18" fill="none" stroke="var(--accent)" stroke-width="4" stroke-linecap="round"/><path d="M38 52h20" stroke="var(--text-2)" stroke-width="3" stroke-linecap="round"/></svg>',
};

/** One picture-first radio group. `opts`: [{ v, fig, label }]. */
function seg(key, opts, cur, label, action = 'cz-set') {
  const anyOn = opts.some((o) => String(o.v) === String(cur));
  return `<div class="cz-seg" role="radiogroup" aria-label="${e(label)}">${opts.map((o, i) => {
    const on = String(o.v) === String(cur);
    const stop = on || (!anyOn && i === 0);
    return `<button type="button" role="radio" class="cz-opt${on ? ' is-on' : ''}" aria-checked="${on ? 'true' : 'false'}" tabindex="${stop ? '0' : '-1'}"`
      + ` data-action="${e(action)}" data-key="${e(key)}" data-value="${e(String(o.v))}">`
      + `<span class="cz-fig">${o.fig}</span><span class="cz-ol">${e(o.label)}</span></button>`;
  }).join('')}</div>`;
}

const crow = (label, ctl, note = '') => `<div class="cz-crow"><div class="cz-cl">${e(label)}${note ? `<span class="cz-note">${e(note)}</span>` : ''}</div>${ctl}</div>`;
const group = (title, rows) => `<div class="cz-grp"><div class="cz-gt">${e(title)}</div><div class="cz-plate">${rows}</div></div>`;

// ── the live preview: REAL components on the live tokens ───────────────────
// Fixture series: two services whose lines the colour-blind switch must keep
// apart (Spotify green / YouTube red in the standard table).
// Weekly captures across 12 weeks (spacing <= 7 days) so the kernel draws
// continuous lines with no "No capture" hatching.
const FIX_NOW = '2026-09-29';
const FIX_DAYS = Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(2026, 8, 29) - (12 - i) * 7 * 86400000).toISOString().slice(0, 10));
function fixtureSeries(platform, values) {
  return {
    id: `cz-${platform}`,
    // No label: the kernel composes "<Platform> <noun> (total)" itself, so a
    // label of the platform name would double it in the legend and summary.
    label: '',
    noun: 'listeners',
    platform,
    metricKind: 'cumulative',
    points: FIX_DAYS.map((t, i) => ({ t, v: values[i], source: 'captured' })),
  };
}

function previewChart() {
  try {
    const html = renderChart(
      [
        fixtureSeries('spotify', [30400, 31100, 31800, 32500, 33100, 35000, 36900, 39000, 41200, 43000, 44800, 46500, 48213]),
        fixtureSeries('youtube', [21800, 22100, 22400, 23300, 24100, 24700, 25600, 26700, 27600, 28500, 29900, 30800, 31750]),
      ],
      { height: 170, width: 560, legend: true, table: false, footer: false, inspectable: false, now: FIX_NOW },
    );
    return html;
  } catch (_error) {
    return '<p class="cz-meta">Preview chart unavailable.</p>';
  }
}

function previewRow(title, platform, views, delta, tone) {
  return `<div class="cz-tr"><span class="cz-tp">${platformLogo(platform, 18)}</span><span class="cz-tt">${e(title)}</span>`
    + `<span class="cz-tn">${e(views)}</span><span class="cz-td">${deltaChip(delta, { tone })}</span>`
    + '<button type="button" class="btn sm" tabindex="-1" aria-hidden="true">Open</button></div>';
}

function preview() {
  return `<div class="cz-pv">
    <section class="cz-card cz-brief">
      <div><div class="cz-kick">This week</div>
        <div class="cz-hero"><span class="cz-num cz-num--hero">48,213</span><span class="cz-unit">followers</span></div>
        <div class="cz-brow">${deltaChip(1412, { tone: 'good' })}<span class="cz-bodytxt">Instagram grew fastest after Tuesday’s reel.</span></div>
      </div>
      <div class="cz-mini">${statPill({ value: '312K', label: 'streams' })}${statPill({ value: '9.4%', label: 'saves' })}</div>
    </section>
    <section class="cz-card cz-chartcard"><div class="cz-ch-h"><span class="cz-h">Growth</span><span class="cz-meta">12 weeks</span></div>${previewChart()}</section>
    <section class="cz-card cz-table">
      ${previewRow('Tour announcement reel', 'instagram', '184,020', 12, 'good')}
      ${previewRow('Studio session, part 2', 'tiktok', '96,410', 4, 'good')}
      ${previewRow('Live at the Barbican', 'youtube', '41,775', -2, 'bad')}
    </section>
  </div>`;
}

// ── the controls ───────────────────────────────────────────────────────────
function presetCard(id, on) {
  const p = PRESETS[id];
  const kbd = id === 'tv' ? '<span class="cz-k">⌥⌘R</span>' : '';
  return `<button type="button" role="radio" aria-checked="${on ? 'true' : 'false'}" tabindex="${on ? '0' : '-1'}" class="cz-pc${on ? ' is-on' : ''}" data-action="cz-preset" data-value="${e(id)}">`
    + `<span class="cz-pc-art">${PRESET_ART[id]}</span><span class="cz-pc-n">${e(p.label)}${kbd}</span></button>`;
}

function controls(cz, a, profile, preset) {
  const zoom = Number.isFinite(cz.zoom) ? cz.zoom : 1;
  const text = group('Text',
    crow('Text size', seg('text', TEXT_SIZE_CHOICES.map((v, i) => ({ v, fig: AA(12 + i * 3), label: `${Math.round(v * 100)}%` })), zoom, 'Text size', 'cz-text'), 'This display')
    + crow('Numbers', `<div class="cz-pair">${seg('numScale', NUM_SCALES.map((v, i) => ({ v, fig: NUM(13 + i * 4, 600), label: ['M', 'L', 'XL'][i] })), a.numScale, 'Number size')}${seg('numWeight', NUM_WEIGHTS.map((v, i) => ({ v, fig: NUM(15, v), label: ['Medium', 'Semibold', 'Bold'][i] })), a.numWeight, 'Number weight')}</div>`)
    + crow('Line spacing', seg('leading', LEADINGS.map((v, i) => ({ v, fig: LEAD([6, 8, 9.5][i]), label: ['Standard', 'Relaxed', 'Loose'][i] })), a.leading, 'Line spacing')));

  // 1.9 D Task 6: one control, Clear · Tinted · Solid, one mapping with Settings.
  const glassKey = glassChoiceOf(a);
  const seeing = group('Seeing',
    crow('Contrast', seg('contrast', [{ v: 'system', fig: CONTR(0), label: 'Standard' }, { v: 'more', fig: CONTR(1), label: 'More' }], a.contrast, 'Contrast'))
    + crow('Transparency', seg('glass', [
      { v: 'clear', fig: GL(0.52, false), label: 'Clear' },
      { v: 'tinted', fig: GL(0.74, false), label: 'Tinted' },
      { v: 'solid', fig: GL(1, true), label: 'Solid' },
    ], glassKey, 'Transparency'))
    + crow('Chart lines', seg('chartLine', [
      { v: 'standard', fig: LW(CHART_LINE_SPEC.standard.px), label: 'Standard' },
      { v: 'thick', fig: LW(CHART_LINE_SPEC.thick.px), label: 'Thick' },
      { v: 'thickest', fig: LW(CHART_LINE_SPEC.thickest.px), label: 'Thickest' },
    ], a.chartLine, 'Chart lines'))
    + crow('Colour-blind safe charts', colourBlindSwitch(profile.chartPalette === 'colorblind')));

  // Liveliness (the motion setting) is one slider (1.9 Task 9, R64: the row
  // says the name once; the slider's own label is .sr-only): every stored value, calm
  // and flowing included, shows as itself. Its one handler, set-liveliness,
  // is in screens/settings/liveliness.js.
  const moving = group('Moving & clicking',
    crow('Liveliness', livelinessControl(profile.motionId, { id: 'cz-liveliness', labelHidden: true }))
    + crow('Click targets', seg('targets', TARGET_IDS.map((v, i) => ({ v, fig: TGT([14, 18, 22][i]), label: ['Standard', 'Large', 'Largest'][i] })), a.targets, 'Click targets')));

  return `<div class="cz-ctl" data-scroll-preserve="cz-ctl">`
    + `<div class="cz-presets" role="radiogroup" aria-label="Presets">${PRESET_IDS.map((id) => presetCard(id, preset === id)).join('')}</div>`
    + (preset === 'custom' ? '<div class="cz-custom"><span class="cz-dot" aria-hidden="true"></span>Custom</div>' : '')
    + `<p class="cz-note cz-note--pre">“Presenting on a TV” turns on by itself whenever this window is on the display you chose it on, and each display keeps its own look.</p>`
    + text + seeing + moving + '</div>';
}

function colourBlindSwitch(on) {
  return `<div class="cz-cvd"><span class="cz-sw" aria-hidden="true"><i style="background:var(--pf-spotify)"></i><i style="background:var(--pf-youtube)"></i><i style="background:var(--pf-instagram)"></i><i style="background:var(--pf-facebook)"></i></span>`
    + `<button type="button" class="cz-switch${on ? ' is-on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="Colour-blind safe charts"`
    + ` data-action="cz-cvd" data-value="${on ? 'default' : 'colorblind'}"><span class="cz-switch-k"></span></button></div>`;
}

/** The Room view hint the TV preset pairs with. */
function roomBanner() {
  return `<div class="cz-room">${icon('monitor', { size: 18 })}<span>Room view hides the sidebar and fills the TV.</span>`
    + '<button type="button" class="btn primary" data-action="cz-room-view">Open Room view <span class="cz-k">⌥⌘R</span></button></div>';
}

/** The sheet. `cz` is ctx.customizer. */
export function renderCustomizerSheet(cz) {
  if (!cz) return '';
  const a = getAppearance();
  const profile = loadProfile();
  const preset = presetOf(a, profile);
  return `<div class="cz-overlay">
    <div class="cz-backdrop" data-action="cz-done" aria-hidden="true"></div>
    <div class="cz-modal" role="dialog" aria-modal="true" tabindex="-1" aria-labelledby="cz-title">
      <header class="cz-head"><h2 class="cz-title" id="cz-title">Customize</h2><span class="cz-head-sub">Changes apply to the whole app as you choose them.</span>
        <button type="button" class="cz-x" data-action="cz-close" title="Close and undo" aria-label="Close and undo">${icon('close', { size: 16 })}</button></header>
      <div class="cz-body" data-scroll-preserve="cz-body">
        <div class="cz-left" data-scroll-preserve="cz-left"><div class="cz-live"><span class="cz-dot cz-dot--ok" aria-hidden="true"></span>Live preview</div>${preset === 'tv' ? roomBanner() : ''}${preview()}</div>
        ${controls(cz, a, profile, preset)}
      </div>
      <footer class="cz-foot">
        <button type="button" class="btn" data-action="cz-reset">${icon('refresh', { size: 15 })}<span>Reset to defaults</span></button>
        <button type="button" class="btn ghost" data-action="cz-revert"${cz.dirty ? '' : ' disabled'}>${icon('back', { size: 15 })}<span>Revert</span></button>
        <span class="cz-sp"></span>
        <button type="button" class="btn primary" data-action="cz-done">Done</button>
      </footer>
    </div>
  </div>`;
}

// ── actions ────────────────────────────────────────────────────────────────

function _paint(ctx) { if (typeof ctx._render === 'function') ctx._render(); }

function _refocus(sel) {
  if (typeof document === 'undefined') return;
  const el = document.querySelector(sel);
  if (el && typeof el.focus === 'function') el.focus();
}

/** Open the sheet (⌘K, the View menu, Settings › Appearance). Exported for app.js. */
export function openCustomizer(ctx) {
  if (ctx.customizer) return;
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  ctx.whatsNew = null;
  ctx.help = null;
  ctx.palette = null;
  ctx.shortcutSheetOpen = false;
  ctx.accountMenuOpen = false;
  ctx.customizer = {
    snap: snapshotAppearance(null),
    dirty: false,
    zoom: 1,
    openerSel: openerSelectorFor(active),
  };
  _paint(ctx);
  focusFirstIn(SHEET_SEL, '.cz-pc.is-on');
  // Text size is main's: fill it in (and into the snapshot Revert restores).
  readTextSize().then((t) => {
    if (!ctx.customizer || !t) return;
    ctx.customizer.zoom = t.factor;
    ctx.customizer.snap.zoom = t.factor;
    _paint(ctx);
  }).catch(() => {});
}

/**
 * Close the sheet. `revert` restores what it opened with (Esc / ✕); otherwise
 * the changes are kept (Done). Focus goes back to the opener.
 */
export async function closeCustomizer(ctx, { revert = false } = {}) {
  const cz = ctx.customizer;
  if (!cz) return;
  const sel = cz.openerSel;
  if (revert && cz.dirty) await restoreAppearance(cz.snap);
  ctx.customizer = null;
  _paint(ctx);
  const doc = typeof document !== 'undefined' ? document : null;
  const go = () => { if (!restoreOpener(sel, doc)) restoreOpener('#searchcap', doc); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go); else go();
}

function _changed(ctx) {
  if (ctx.customizer) ctx.customizer.dirty = true;
  _paint(ctx);
}

export const actions = {
  'customizer-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    openCustomizer(ctx);
  },
  // cz-set / cz-cvd / cz-text / cz-preset also serve Settings › Appearance
  // (the Surfaces tiles, the Text size steps, the preset buttons), where no
  // sheet is open: the write is the same and is kept.
  'cz-set': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const d = (target && target.dataset) || {};
    if (applyOption(d.key, d.value) === null) return;
    _changed(ctx);
    _refocus(`.cz-opt[data-key="${cssEsc(d.key)}"][data-value="${cssEsc(d.value)}"]`);
  },
  'cz-cvd': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.value : '';
    if (v !== 'colorblind' && v !== 'default') return;
    setPalette(v);
    _changed(ctx);
    _refocus('.cz-switch');
  },
  'cz-text': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = Number(target && target.dataset ? target.dataset.value : NaN);
    if (TEXT_SIZE_CHOICES.indexOf(v) < 0) return;
    const applied = await setTextSize(v);
    if (ctx.customizer && applied !== null) ctx.customizer.zoom = applied;
    _changed(ctx);
    _refocus(`.cz-opt[data-key="text"][data-value="${cssEsc(String(v))}"]`);
  },
  'cz-preset': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.value : '';
    if (PRESET_IDS.indexOf(id) < 0) return;
    // From Settings › Appearance › More (no sheet open): apply and keep.
    await applyPreset(id);
    if (ctx.customizer) {
      const t = await readTextSize();
      if (ctx.customizer && t) ctx.customizer.zoom = t.factor;
      _changed(ctx);
      _refocus(`.cz-pc[data-value="${cssEsc(id)}"]`);
    } else {
      _paint(ctx);
    }
  },
  'cz-reset': async (target, ctx, eventType) => {
    if (!ctx.customizer || (eventType && eventType !== 'click')) return;
    await resetCustomizer();
    if (!ctx.customizer) return;
    ctx.customizer.zoom = 1;
    _changed(ctx);
  },
  'cz-revert': async (target, ctx, eventType) => {
    if (!ctx.customizer || !ctx.customizer.dirty || (eventType && eventType !== 'click')) return;
    const { snap } = ctx.customizer;
    await restoreAppearance(snap);
    if (!ctx.customizer) return;
    if (Number.isFinite(snap.zoom)) ctx.customizer.zoom = snap.zoom;
    ctx.customizer.dirty = false;
    _paint(ctx);
  },
  'cz-done': (target, ctx, eventType) => {
    if (!ctx.customizer || (eventType && eventType !== 'click')) return;
    closeCustomizer(ctx, { revert: false });
  },
  'cz-close': (target, ctx, eventType) => {
    if (!ctx.customizer || (eventType && eventType !== 'click')) return;
    closeCustomizer(ctx, { revert: true });
  },
  'cz-room-view': (target, ctx, eventType) => {
    if (!ctx.customizer || (eventType && eventType !== 'click')) return;
    closeCustomizer(ctx, { revert: false });
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new CustomEvent('sa:room-view'));
  },
};

// Selector-safe attribute value (the values are closed sets; this is belt and braces).
function cssEsc(s) { return String(s).replace(/["\\\]]/g, ''); }

// ── keyboard: arrows move within a radiogroup (one tab stop per group) ─────
let keysBound = false;
function onKeydown(ev) {
  const t = ev.target;
  if (!t || !t.closest || !ev.key) return;
  const group = t.closest('.cz-seg, .cz-presets');
  if (!group || !t.closest(SHEET_SEL)) return;
  const dir = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0);
  const edge = ev.key === 'Home' ? 0 : (ev.key === 'End' ? -1 : null);
  if (!dir && edge === null) return;
  const radios = Array.prototype.slice.call(group.querySelectorAll('[role="radio"]'));
  const i = radios.indexOf(t);
  if (i < 0) return;
  ev.preventDefault();
  const next = edge !== null ? (edge === 0 ? radios[0] : radios[radios.length - 1]) : radios[(i + dir + radios.length) % radios.length];
  if (next) { next.focus(); next.click(); }
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !keysBound) {
  keysBound = true;
  document.addEventListener('keydown', onKeydown);
}

