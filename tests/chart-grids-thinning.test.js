'use strict';

// live-qa S2 finding 2: smallMultiplesGrid passed the FULL-width overlay
// x-label set into ~284px mini panels — labels collided illegibly. Fixed via
// chart-core's thinAxisLabels() (width-aware decimation, first+last kept).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

test('thinAxisLabels: keeps first+last, samples interior evenly, respects max', async () => {
  const { thinAxisLabels } = await import(rendererUrl('components/chart-core.js'));
  const labels = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];
  const fracs = labels.map((_, i) => i / (labels.length - 1));
  const out = thinAxisLabels(labels, fracs, 4);
  assert.equal(out.labels.length, 4);
  assert.equal(out.labels[0], 'a', 'first label survives');
  assert.equal(out.labels[out.labels.length - 1], 'l', 'last label survives');
  for (let i = 1; i < out.fracs.length; i++) {
    assert.ok(out.fracs[i] > out.fracs[i - 1], 'fracs stay strictly increasing');
  }
  // Under-limit input passes through untouched.
  const small = thinAxisLabels(['x', 'y'], [0, 1], 5);
  assert.deepEqual(small.labels, ['x', 'y']);
  // Degenerate maxCount clamps to 2 (first + last).
  const clamped = thinAxisLabels(labels, fracs, 0);
  assert.deepEqual(clamped.labels, ['a', 'l']);
});

test('smallMultiplesGrid: mini panels render a thinned label set (no full-width collision)', async () => {
  const { smallMultiplesGrid } = await import(rendererUrl('components/chart-grids.js'));
  const labels = ['Jan 1', 'Jan 8', 'Jan 15', 'Jan 22', 'Jan 29', 'Feb 5', 'Feb 12', 'Feb 19', 'Feb 26', 'Mar 5', 'Mar 12', 'Mar 19'];
  const fracs = labels.map((_, i) => i / (labels.length - 1));
  const points = labels.map((_, i) => 10 + i);
  const html = smallMultiplesGrid({
    panels: [{
      seriesId: 's1', name: 'Followers', color: 'var(--chart-1)', points,
      xFracs: fracs, yMin: 0, yMax: 30, yTicks: [0, 15, 30], yFmt: (v) => String(v),
    }],
    xLabels: labels,
    xLabelFracs: fracs,
    panelW: 340,
    panelH: 150,
  });
  const rendered = labels.filter((l) => html.includes(l));
  // plot width 284px at ~70px/label → at most 4-5 labels; 12 would collide.
  assert.ok(rendered.length <= 5, `expected ≤5 of 12 labels, got ${rendered.length}`);
  assert.ok(html.includes('Jan 1'), 'first label survives thinning');
  assert.ok(html.includes('Mar 19'), 'last label survives thinning');
});
