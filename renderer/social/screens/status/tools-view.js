// screens/status/tools-view.js — the Status housekeeping card and its two
// sheets (1.6 B5, 2026-10-01): Storage (figure-first breakdown, cleanup to the
// Trash with an exact preview) and Diagnostics (what is inside, then save).
//
// Pure HTML strings over the VMs in tools-adapter.js. Every value is escaped;
// every control is a delegated `data-action`. Rows carry `data-tool` (never
// `data-row`, which names the health rows above). Styles: styles/20-status.css.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip } from '../../components/figure-kit.js';

const e = escapeHtml;
const cssW = (n) => `${Math.round(Math.max(0, Math.min(100, Number(n) || 0)) * 100) / 100}%`;

function bar(segs, { big = false } = {}) {
  return `<div class="sta-sbar${big ? ' sta-sbar--big' : ''}" aria-hidden="true">${(segs || [])
    .filter((s) => s.pct > 0)
    .map((s) => `<span class="sta-tone-${e(String(s.tone))}" style="width:${cssW(s.pct)}"></span>`).join('')}</div>`;
}

// The same anatomy as the health rows: a neutral tile, the name (ⓘ), one
// line, a compact graphic, and one button in the shared action column.
function toolRow({ key, iconName, name, tip, line, fig, button }) {
  return `<div class="sta-row sta-row--tool" role="listitem" data-tool="${e(key)}">`
    + `<span class="sta-ic" aria-hidden="true">${icon(iconName, { size: 20 })}</span>`
    + `<div class="sta-who"><div class="sta-name"><span>${e(name)}</span>${infoTip(tip, { label: name })}</div>`
    + `<div class="sta-line" title="${e(line || '')}">${e(line || '')}</div></div>`
    + `<div class="sta-fig">${fig || ''}</div>`
    + `<div class="sta-fix">${button}</div>`
    + `</div>`;
}

/** The housekeeping card under the health rows. `storage` = storageRowVM(). */
export function renderToolsCard(storage) {
  const s = storage || { known: false, total: '—', segs: [], reason: '' };
  const fig = s.known
    ? `<div class="sta-sfig"><span class="sta-big">${e(s.total)}</span>${bar(s.segs)}</div>`
    : `<span class="sta-dash" aria-label="Unknown">—</span>${infoTip(s.reason, { label: 'Why this is unknown' })}`;
  return `<section class="sta-card sta-list sta-tools" role="list" aria-label="Housekeeping">`
    + toolRow({
      key: 'storage',
      iconName: 'trash',
      name: 'Storage',
      tip: 'What Fanmetrics keeps on this Mac, by kind. Clean up moves only files the app can do without to the Trash, so you can put them back.',
      fig,
      // Unknown: the reason's first sentence is the line; all of it is behind ⓘ.
      line: s.known ? (s.when || s.freeable || '') : (String(s.reason || '').split('. ')[0].replace(/\.$/, '') || 'Not measured yet'),
      button: `<button type="button" class="btn" data-action="status-storage-open" aria-haspopup="dialog">${s.known ? 'Clean up…' : 'Measure…'}</button>`,
    })
    + toolRow({
      key: 'diagnostics',
      iconName: 'report',
      name: 'Diagnostics',
      tip: 'A small file for support: versions, counts and recent log lines, with every secret removed. It never contains the database, captured posts or any password.',
      line: 'Versions, counts, recent log',
      fig: '',
      button: `<button type="button" class="btn" data-action="status-diag-open" aria-haspopup="dialog">Export…</button>`,
    })
    + `</section>`;
}

// ── Storage sheet ───────────────────────────────────────────────────────────

function catRow(c) {
  const head = `<div class="sta-cat-head">`
    + `<span class="sta-swatch sta-tone-${e(String(c.tone))}" aria-hidden="true"></span>`
    + `<span class="sta-cat-name">${e(c.label)}</span>${infoTip(c.tip, { label: c.label })}`
    + `<span class="sta-cat-size">${e(c.size)}</span>`
    + `</div>`;
  // A kept kind is just its head row: the group above it says "Stays" once.
  if (!c.cleanable) return `<li class="sta-cat sta-cat--kept">${head}</li>`;
  const id = `sta-cat-${e(c.key)}`;
  const list = c.open
    ? `<ul class="sta-goes" id="${id}-list" data-scroll-preserve="${id}-goes" aria-label="${e(`${c.label}: what goes`)}">${c.cleanable.items.map((it) => `<li><span class="n">${e(it.name)}</span><span class="s">${e(it.size)}</span></li>`).join('')}`
      + (c.cleanable.more ? `<li class="sta-quiet">${e(c.cleanable.more)}</li>` : '') + `</ul>`
    : '';
  return `<li class="sta-cat${c.selected ? ' is-on' : ''}">${head}`
    + `<div class="sta-cat-line">`
    + `<button type="button" class="toggle${c.selected ? ' on' : ''}" role="switch" aria-checked="${c.selected ? 'true' : 'false'}" aria-labelledby="${id}-l" data-action="status-storage-pick" data-key="${e(c.key)}"><span class="knob"></span></button>`
    + `<span id="${id}-l" class="sta-cat-goes">${e(c.cleanable.line)}</span>`
    + `<button type="button" class="btn sta-btn--quiet" data-action="status-storage-peek" data-key="${e(c.key)}" aria-expanded="${c.open ? 'true' : 'false'}"${c.open ? ` aria-controls="${id}-list"` : ''}>${c.open ? 'Hide list' : 'Show list'}</button>`
    + `</div>${list}</li>`;
}

// Cleanable kinds first, then ONE "Stays" statement over every kept kind.
function staysGroups(cats) {
  const list = Array.isArray(cats) ? cats : [];
  const clean = list.filter((c) => c.cleanable);
  const kept = list.filter((c) => !c.cleanable);
  return `<ul class="sta-cats" aria-label="By kind">${clean.map(catRow).join('')}</ul>`
    + (kept.length
      ? `<section class="sta-stays" aria-label="Stays on this Mac"><h3 class="sta-stays-h"><span aria-hidden="true">${icon('shield', { size: 14 })}</span>Stays</h3>`
        + `<ul class="sta-cats sta-cats--kept">${kept.map(catRow).join('')}</ul></section>`
      : '');
}

function storageBody(v) {
  if (!v.known) {
    if (v.loading) return `<p class="sta-quiet" role="status">Measuring this Mac’s app data…</p>`;
    return `<p class="sta-sheet-err" role="alert">${e(v.error || 'The app data could not be measured just now.')}</p>`
      + `<div><button type="button" class="btn" data-action="status-storage-rescan">Try again</button></div>`;
  }
  const foot = v.confirm
    ? `<div class="sta-confirm" role="alert"><p>${e(v.confirmLine)}</p>`
      + `<div class="sta-confirm-act"><button type="button" class="btn" data-action="status-storage-cancel"${v.running ? ' disabled' : ''}>Cancel</button>`
      + `<button type="button" class="btn primary" data-action="status-storage-run"${v.running ? ' disabled aria-busy="true"' : ''}>${v.running ? 'Moving…' : 'Move to Trash'}</button></div></div>`
    : `<div class="sta-sfoot"><span class="sta-frees">${e(v.frees)}</span>`
      + `<button type="button" class="btn primary" data-action="status-storage-confirm"${v.canRun ? '' : ' disabled'}>${e(v.action)}</button></div>`;
  return `<div class="sta-sfig sta-sfig--sheet"><span class="sta-big">${e(v.total)}</span>${bar(v.segs, { big: true })}</div>`
    + (v.result ? `<p class="sta-sheet-msg${v.resultTone === 'success' ? '' : ' is-warn'}" role="status"><span aria-hidden="true">${icon(v.resultTone === 'success' ? 'check' : 'alert-triangle', { size: 16 })}</span><span>${e(v.result)}</span></p>` : '')
    + (v.error ? `<p class="sta-sheet-err" role="alert">${e(v.error)}</p>` : '')
    + staysGroups(v.cats)
    + foot;
}

/** The Storage sheet; '' when closed. */
export function renderStorageSheet(v) {
  if (!v) return '';
  return `<div class="sta-scrim" data-action="status-tools-close" aria-hidden="true"></div>`
    + `<div class="sta-sheet" role="dialog" aria-modal="true" aria-labelledby="sta-storage-h" data-scroll-preserve="sta-storage">`
    + `<div class="sta-sheet-head"><h2 class="sta-h3" id="sta-storage-h"><span aria-hidden="true">${icon('trash', { size: 18 })}</span><span>Storage on this Mac</span></h2>`
    + `<button type="button" class="btn" data-action="status-tools-close"${v.running ? ' disabled' : ''}>Done</button></div>`
    + storageBody(v)
    + `</div>`;
}

// ── Diagnostics sheet ───────────────────────────────────────────────────────

function diagBody(v) {
  if (v.loading) return `<p class="sta-quiet" role="status">Gathering…</p>`;
  if (!v.sections) return `<p class="sta-sheet-err" role="alert">${e(v.error)}</p>`;
  return `<div class="sta-dfile"><span class="sta-ic" aria-hidden="true">${icon('file', { size: 20 })}</span>`
    + `<div><div class="sta-dname">${e(v.fileName)}</div><div class="sta-quiet">≈ ${e(v.size)} before compression</div></div></div>`
    + `<ul class="sta-dlist" aria-label="Inside the file">${v.sections.map((s) => `<li class="sta-ditem${s.ok ? '' : ' is-missing'}">`
      + `<span aria-hidden="true">${icon(s.iconName, { size: 16 })}</span>`
      + `<span class="l">${e(s.label)}</span><span class="d">${e(s.detail)}</span><span class="c">${e(s.count)}</span></li>`).join('')}</ul>`
    + `<p class="sta-dnever"><span aria-hidden="true">${icon('shield', { size: 14 })}</span>`
    + `<span>Never inside: your database, captured data files, passwords, tokens, keys or cookies. Quoted captions and comments in log lines are cut.</span></p>`
    + diagPeek(v)
    + (v.blocked ? `<p class="sta-sheet-err" role="alert">${e(v.blocked)}</p>` : '')
    + (v.saved ? `<p class="sta-sheet-msg" role="status"><span aria-hidden="true">${icon('check', { size: 16 })}</span><span>${e(v.saved)}</span></p>` : '')
    + (v.error ? `<p class="sta-sheet-err" role="alert">${e(v.error)}</p>` : '')
    + `<div class="sta-sfoot"><span></span><button type="button" class="btn primary" data-action="status-diag-save"${v.saving || !v.clean ? ' disabled' : ''}${v.saving ? ' aria-busy="true"' : ''}>${v.saving ? 'Saving…' : 'Save…'}</button></div>`;
}

// The redaction, visible before saving: the newest log lines exactly as they
// will be written, and the names of the settings that were removed.
function diagPeek(v) {
  const removed = v.removedKeys && v.removedKeys.length
    ? `<p class="sta-quiet sta-dremoved">${e(`Settings removed: ${v.removedKeys.join(', ')}`)}</p>` : '';
  if (!v.excerpt || !v.excerpt.length) return removed;
  return `<div class="sta-dpeek">`
    + `<button type="button" class="btn sta-btn--quiet" data-action="status-diag-excerpt" aria-expanded="${v.excerptOpen ? 'true' : 'false'}"${v.excerptOpen ? ' aria-controls="sta-dexcerpt"' : ''}>${v.excerptOpen ? 'Hide log excerpt' : 'Show log excerpt'}</button>`
    + (v.excerptOpen ? `<pre class="sta-dexcerpt" id="sta-dexcerpt" data-scroll-preserve="sta-dexcerpt" aria-label="Newest log lines, as saved">${v.excerpt.map((l) => e(l)).join('\n')}</pre>` : '')
    + `</div>${removed}`;
}

/** The Diagnostics preview sheet; '' when closed. */
export function renderDiagSheet(v) {
  if (!v) return '';
  return `<div class="sta-scrim" data-action="status-tools-close" aria-hidden="true"></div>`
    + `<div class="sta-sheet" role="dialog" aria-modal="true" aria-labelledby="sta-diag-h" data-scroll-preserve="sta-diag">`
    + `<div class="sta-sheet-head"><h2 class="sta-h3" id="sta-diag-h"><span aria-hidden="true">${icon('report', { size: 18 })}</span><span>Export diagnostics</span></h2>`
    + `<button type="button" class="btn" data-action="status-tools-close"${v.saving ? ' disabled' : ''}>Done</button></div>`
    + diagBody(v)
    + `</div>`;
}
