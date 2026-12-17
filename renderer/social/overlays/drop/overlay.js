// overlays/drop/overlay.js — what the window shows while files are dragged
// over it (1.7 U9). Pointer-transparent, so the page's own drop targets keep
// receiving dragover. HTML strings; every value escaped.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip } from '../../components/figure-kit.js';

const px = (n) => `${Math.max(0, Math.round(Number(n) || 0))}px`;

/**
 * vm from dragVM(); pane = the content pane's rect ({left, top, right, bottom}
 * in viewport px) so the ring sits over the content only; hot = the hovered
 * Files card's rect when the drag is over a drop target.
 */
export function renderDragOverlay(vm, { pane = null, hot = null } = {}) {
  if (!vm) return '';
  if (vm.mode === 'target') {
    if (!hot) return '';
    const box = `left:${px(hot.left)};top:${px(hot.top)};width:${px(hot.width)};height:${px(hot.height)}`;
    return `<div class="dp-hot" style="${box}" aria-hidden="true"><span class="dp-hot-l">${icon('upload', { size: 18 })}<b>${escapeHtml(vm.title)}</b></span></div>`;
  }
  const ring = pane
    ? ` style="left:${px(pane.left)};top:${px(pane.top)};right:${px(pane.right)};bottom:${px(pane.bottom)}"`
    : '';
  const isReaderCsv = vm.mode === 'reader-csv';
  const chips = vm.chips && vm.chips.length
    ? `<div class="dp-over-k">${vm.chips.map((c) => `<span class="${c.on ? 'is-on' : ''}">${escapeHtml(c.label)}</span>`).join('')}</div>`
    : '';
  const pred = vm.prediction
    ? `<div class="dp-over-no">${icon('x', { size: 14 })}<span>${escapeHtml(vm.prediction)}</span>${infoTip(vm.predictionTip || '', { label: 'What is checked' })}</div>`
    : '';
  const sub = vm.sub ? `<div class="dp-over-s"><span>${escapeHtml(vm.sub)}</span>${infoTip(vm.tip || '', { label: 'Details' })}</div>` : '';
  const ic = isReaderCsv ? icon('eye', { size: 30 }) : icon('upload', { size: 30 });
  return `<div class="dp-over is-${escapeHtml(vm.mode)}" aria-hidden="true">`
    + `<div class="dp-over-in"${ring}><div class="dp-over-plate"><div class="dp-over-ic">${ic}</div>`
    + `<div class="dp-over-t">${escapeHtml(vm.title)}</div>${chips}${pred}${sub}</div></div></div>`;
}
