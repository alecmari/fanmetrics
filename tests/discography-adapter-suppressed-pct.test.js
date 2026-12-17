'use strict';

// AM-EMPTY-1 adapter contract:
// mapDemographicsVM must preserve pct:null for platform-suppressed buckets.
// It must NOT coerce null to 0 (which would render suppressed buckets as '0%'
// bars, indistinguishable from genuine zeroes).
//
// Fix verified against: renderer/social/adapters/discography-adapter.js lines
// 242-258 (gender block, age block).
//
// References: tests/sources-read-model.test.js AM-EMPTY-1 tests (read-model
// layer preserves null); this test covers the ADAPTER layer mapping.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'discography-adapter.js')
  );
  return mod.loadReleaseDetailVM;
}

function installApiStub(demographics) {
  globalThis.window = {
    api: {
      v2: {
        discography: {
          releaseDetail: async () => ({
            id: 'r1',
            title: 'Test Release',
            demographics,
            geo: null,
            signals: [],
            availability: null,
            chart: { series: [], xLabels: [] },
            table: [],
            total: null,
            history: [],
            summary: [],
          }),
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Gender: suppressed bucket
// ---------------------------------------------------------------------------

test('AM-EMPTY-1 adapter: suppressed gender bucket (pct:null) → pct:null, pctLabel:"—"', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    gender: [
      { bucket: 'male',      pct: 62,   listeners: 6200 },
      { bucket: 'female',    pct: 35,   listeners: 3500 },
      { bucket: 'nonBinary', pct: null, listeners: null },  // platform-suppressed
    ],
    age: [],
    sources: ['apple'],
    capturedAt: '2026-06-10T00:00:00Z',
  });

  const vm = await loadReleaseDetailVM('acc-1', 'r1');
  assert.ok(vm && vm.demographics, 'demographics present');

  // After the genderLabel fix, 'nonBinary' bucket maps to display label "Non-binary".
  const nonBinary = vm.demographics.gender.find((g) =>
    g.label.toLowerCase().includes('non') || g.label === 'nonBinary' || g.label === 'Non-binary',
  );
  assert.ok(nonBinary, 'nonBinary bucket present in mapped gender');
  assert.strictEqual(nonBinary.pct, null,
    'suppressed gender pct must be null, NOT coerced to 0');
  assert.strictEqual(nonBinary.pctLabel, '—',
    'suppressed gender pctLabel must be "—", NOT "0%"');
});

test('AM-EMPTY-1 adapter: genuine zero gender bucket (pct:0) → pct:0, pctLabel:"0%"', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    gender: [
      { bucket: 'male',      pct: 100, listeners: 10000 },
      { bucket: 'nonBinary', pct: 0,   listeners: 0 },    // genuine zero, not suppressed
    ],
    age: [],
    sources: ['spotify'],
    capturedAt: '2026-06-10T00:00:00Z',
  });

  const vm = await loadReleaseDetailVM('acc-1', 'r1');
  const nonBinary = vm.demographics.gender.find((g) => g.label !== 'Male' && g.label !== 'male');
  assert.ok(nonBinary, 'nonBinary bucket present');
  assert.strictEqual(nonBinary.pct, 0,
    'genuine zero pct must stay 0');
  assert.strictEqual(nonBinary.pctLabel, '0%',
    'genuine zero pctLabel must be "0%"');
});

// ---------------------------------------------------------------------------
// Age: suppressed bucket
// ---------------------------------------------------------------------------

test('AM-EMPTY-1 adapter: suppressed age bucket (pct:null) → pctLabel:"—", fillPct:0, isMax:false', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    gender: [],
    age: [
      { bucket: '<18',   pct: null },   // platform-suppressed
      { bucket: '18-24', pct: 22.1 },
      { bucket: '25-34', pct: 38.4 },
      { bucket: '35-44', pct: 25.3 },
      { bucket: '45+',   pct: 14.2 },
    ],
    sources: ['apple'],
    capturedAt: '2026-06-10T00:00:00Z',
  });

  const vm = await loadReleaseDetailVM('acc-1', 'r1');
  assert.ok(vm && vm.demographics, 'demographics present');

  const suppressed = vm.demographics.age.find((a) => a.label === '<18');
  assert.ok(suppressed, '<18 age bucket present');
  assert.strictEqual(suppressed.pctLabel, '—',
    'suppressed age pctLabel must be "—", NOT "0%"');
  assert.strictEqual(suppressed.fillPct, 0,
    'suppressed age fillPct must be 0 (no bar rendered)');
  assert.strictEqual(suppressed.isMax, false,
    'suppressed age bucket must not be isMax');
});

test('AM-EMPTY-1 adapter: suppressed age bucket never wins isMax even if other buckets are also null', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    gender: [],
    age: [
      { bucket: '<18',   pct: null },
      { bucket: '18-24', pct: null },
      { bucket: '25-34', pct: 38.4 },  // only real bucket
    ],
    sources: ['apple'],
    capturedAt: '2026-06-10T00:00:00Z',
  });

  const vm = await loadReleaseDetailVM('acc-1', 'r1');
  const maxBucket = vm.demographics.age.find((a) => a.isMax);
  assert.ok(maxBucket, 'a max bucket is identified');
  assert.strictEqual(maxBucket.label, '25-34',
    'the real bucket (25-34) is isMax, not a suppressed null bucket');
});

test('AM-EMPTY-1 adapter: non-null age buckets map correctly alongside a suppressed bucket', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    gender: [],
    age: [
      { bucket: '<18',   pct: null },   // suppressed
      { bucket: '18-24', pct: 25 },
      { bucket: '25-34', pct: 50 },     // max
      { bucket: '35-44', pct: 25 },
    ],
    sources: ['apple'],
    capturedAt: '2026-06-10T00:00:00Z',
  });

  const vm = await loadReleaseDetailVM('acc-1', 'r1');
  const bucket2534 = vm.demographics.age.find((a) => a.label === '25-34');
  assert.ok(bucket2534, '25-34 bucket present');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.strictEqual(bucket2534.pctLabel, '50.0%', '25-34 pctLabel is "50.0%"');
  assert.strictEqual(bucket2534.fillPct, 100, '25-34 fillPct is 100 (50 on the 0-50 axis)');
  assert.strictEqual(bucket2534.isMax, true, '25-34 is max');

  const bucket1824 = vm.demographics.age.find((a) => a.label === '18-24');
  assert.strictEqual(bucket1824.fillPct, 50, '18-24 fillPct is 50 (25 on the 0-50 axis)');
});

// ---------------------------------------------------------------------------
// Age bars are HONEST widths on a coarse labeled axis — never stretched so the
// max bucket fills the track. A 26% max bucket renders 26/50 of the track and
// the VM surfaces ageScaleMax so the view captions "0-50% scale".
// ---------------------------------------------------------------------------

test('age bars: true-percentage widths on the snapped axis (26% max → 0-50 scale, fill 52)', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    gender: [],
    age: [
      { bucket: '18-24', pct: 26 },   // max bucket
      { bucket: '25-34', pct: 13 },
    ],
    sources: ['apple'],
    capturedAt: '2026-06-10T00:00:00Z',
  });

  const vm = await loadReleaseDetailVM('acc-1', 'r1');
  assert.strictEqual(vm.demographics.ageScaleMax, 50, 'axis snaps to the coarse 0-50 scale');

  const maxBucket = vm.demographics.age.find((a) => a.label === '18-24');
  assert.strictEqual(maxBucket.fillPct, 52, 'max bucket draws at 26/50 of the track — NOT stretched to 100');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.strictEqual(maxBucket.pctLabel, '26.0%', 'printed label is the true percentage');
  assert.strictEqual(maxBucket.isMax, true);

  const half = vm.demographics.age.find((a) => a.label === '25-34');
  assert.strictEqual(half.fillPct, 26, '13% bucket draws at 13/50 of the track');
});

test('age bars: small distributions snap to 0-25, dominant ones to 0-100', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    gender: [],
    age: [{ bucket: '18-24', pct: 12 }],
    sources: ['apple'],
    capturedAt: '2026-06-10T00:00:00Z',
  });
  let vm = await loadReleaseDetailVM('acc-1', 'r1');
  assert.strictEqual(vm.demographics.ageScaleMax, 25, '12% max → 0-25 axis');
  assert.strictEqual(vm.demographics.age[0].fillPct, 48, '12/25 of the track');

  installApiStub({
    gender: [],
    age: [{ bucket: '18-24', pct: 72 }],
    sources: ['apple'],
    capturedAt: '2026-06-10T00:00:00Z',
  });
  vm = await loadReleaseDetailVM('acc-1', 'r1');
  assert.strictEqual(vm.demographics.ageScaleMax, 100, '72% max → 0-100 axis');
  assert.strictEqual(vm.demographics.age[0].fillPct, 72, 'width equals the true percentage');
});
