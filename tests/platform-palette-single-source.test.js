'use strict';

// tests/platform-palette-single-source.test.js — unit 10, U10-08.
//
// THE POINT OF THIS FILE: `renderer/social/platform-palette.js` claims to be the
// single source of truth for platform color. A claim in a header comment decays
// the first time someone edits one side and not the other — which is exactly how
// the repo ended up with SIX diverging platform-color mechanisms in the first
// place. These tests are the mechanism that keeps the claim true:
//
//   A. The palette's PLATFORM_PAINT is a byte-exact MIRROR of
//      styles/06-platform-hues.css (both directions — no missing token, no
//      invented token, every hue/chroma/lightness/ink/dash/shape equal).
//   B. No OTHER renderer file re-authors a platform color table: lib.js carries
//      no hue integers, components/platform.js carries no brand-hex map, and
//      nothing declares a private `--pf-*` token allow-list any more.
//   C. The derived surfaces behave: PLATFORM_META keeps its exact public shape,
//      the token lookup is alias-aware and injection-safe, and the chart
//      collision resolver actually consumes the canonical hue + dash.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const R = (...p) => path.join(ROOT, ...p);
const readRenderer = (rel) => fs.readFileSync(R('renderer', 'social', rel), 'utf8');

const loadPalette = () => import('file://' + R('renderer', 'social', 'platform-palette.js'));
const loadLib = () => import('file://' + R('renderer', 'social', 'lib.js'));
const loadCharts = () => import('file://' + R('renderer', 'social', 'components', 'charts.js'));

const PF_CSS = 'styles/06-platform-hues.css';

// Parse `--pf-*` declarations out of the canonical partial, per theme block.
// Returns { light: {token: value}, dark: {token: value} } with comments stripped.
function parsePfTokens() {
  const css = readRenderer(PF_CSS).replace(/\/\*[\s\S]*?\*\//g, '');
  const out = { light: {}, dark: {} };
  for (const [, sel, body] of css.matchAll(/(:root(?:\[data-mode="dark"\])?)\s*\{([^}]*)\}/g)) {
    const bucket = sel.includes('dark') ? out.dark : out.light;
    for (const m of body.matchAll(/(--pf-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      bucket[m[1].trim()] = m[2].trim().replace(/\s+/g, ' ');
    }
  }
  return out;
}

// oklch(<L> <C> <H>) → { l, c, h } as numbers. Percent L is normalised to 0..1
// so `oklch(0.50 …)` and `oklch(50% …)` compare equal.
function parseOklch(value) {
  const m = String(value).match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/i);
  if (!m) return null;
  const l = Number(m[1]) / (m[2] === '%' ? 100 : 1);
  return { l, c: Number(m[3]), h: Number(m[4]) };
}

// ── A. the mirror ───────────────────────────────────────────────────────────

test('A1 — every --pf-<token> in 06-platform-hues.css has a PLATFORM_PAINT entry, and vice versa', async () => {
  const { PLATFORM_PAINT } = await loadPalette();
  const css = parsePfTokens();
  const cssTokens = new Set(
    Object.keys(css.light)
      .filter((t) => !/-(ink|dash|shape)$/.test(t))
      .map((t) => t.replace(/^--pf-/, '')),
  );
  assert.deepEqual(
    [...cssTokens].sort(),
    Object.keys(PLATFORM_PAINT).sort(),
    'the JS mirror and the stylesheet must name the SAME platforms',
  );
});

test('A2 — PLATFORM_PAINT reproduces every stylesheet value exactly (light + dark)', async () => {
  const { PLATFORM_PAINT, PAINT_INK_LIGHT, PAINT_INK_DARK } = await loadPalette();
  const css = parsePfTokens();
  const mismatches = [];
  for (const [token, paint] of Object.entries(PLATFORM_PAINT)) {
    const light = parseOklch(css.light[`--pf-${token}`]);
    const dark = parseOklch(css.dark[`--pf-${token}`]);
    assert.ok(light, `--pf-${token} missing/unparseable in :root`);
    assert.ok(dark, `--pf-${token} missing/unparseable in :root[data-mode="dark"]`);
    if (light.h !== paint.hue) mismatches.push(`${token}: light hue css=${light.h} js=${paint.hue}`);
    if (dark.h !== paint.hue) mismatches.push(`${token}: dark hue css=${dark.h} js=${paint.hue}`);
    if (light.c !== paint.chroma) mismatches.push(`${token}: light chroma css=${light.c} js=${paint.chroma}`);
    if (dark.c !== paint.chroma) mismatches.push(`${token}: dark chroma css=${dark.c} js=${paint.chroma}`);
    if (light.l !== paint.lLight) mismatches.push(`${token}: light L css=${light.l} js=${paint.lLight}`);
    if (dark.l !== paint.lDark) mismatches.push(`${token}: dark L css=${dark.l} js=${paint.lDark}`);
    if (css.light[`--pf-${token}-dash`] !== paint.dash) {
      mismatches.push(`${token}: dash css=${css.light[`--pf-${token}-dash`]} js=${paint.dash}`);
    }
    if (css.light[`--pf-${token}-shape`] !== paint.shape) {
      mismatches.push(`${token}: shape css=${css.light[`--pf-${token}-shape`]} js=${paint.shape}`);
    }
    if (css.light[`--pf-${token}-ink`] !== PAINT_INK_LIGHT) {
      mismatches.push(`${token}: light ink css=${css.light[`--pf-${token}-ink`]} js=${PAINT_INK_LIGHT}`);
    }
    if (css.dark[`--pf-${token}-ink`] !== PAINT_INK_DARK) {
      mismatches.push(`${token}: dark ink css=${css.dark[`--pf-${token}-ink`]} js=${PAINT_INK_DARK}`);
    }
  }
  assert.deepEqual(mismatches, [], `platform-palette.js has DRIFTED from ${PF_CSS}:\n${mismatches.join('\n')}`);
});

test('A3 — every platform identity points at a token that exists (or honestly at none)', async () => {
  const { PLATFORM_IDENTITY, PLATFORM_PAINT, PF_TOKEN_GAP } = await loadPalette();
  const gap = [];
  for (const [key, id] of Object.entries(PLATFORM_IDENTITY)) {
    if (id.pf === null) { gap.push(key); continue; }
    assert.ok(
      Object.prototype.hasOwnProperty.call(PLATFORM_PAINT, id.pf),
      `${key} claims token --pf-${id.pf}, which ${PF_CSS} does not define`,
    );
  }
  // Pitch services are identity-only by design; PF_TOKEN_GAP records the
  // CAPTURE platforms that still lack a token, so the gap is a stated fact.
  for (const key of PF_TOKEN_GAP) {
    assert.ok(gap.includes(key), `PF_TOKEN_GAP names ${key} but it has a token`);
  }
});

// ── B. nobody re-authors the table ──────────────────────────────────────────

test('B1 — lib.js authors no platform hue integers (PLATFORM_META is derived)', () => {
  const lib = readRenderer('lib.js').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const authored = lib.match(/\bhue:\s*\d+/g) || [];
  assert.deepEqual(authored, [], 'lib.js must not re-author hue integers — platform-palette.js owns them');
  assert.match(lib, /from '\.\/platform-palette\.js'/, 'lib.js must derive PLATFORM_META from the palette');
});

test('B2 — components/platform.js authors no brand-hex table', () => {
  const src = readRenderer('components/platform.js');
  assert.ok(!/const\s+BRAND_HEX\s*=/.test(src), 'BRAND_HEX must not be re-authored in components/platform.js');
  // Brand INK inside the SVG marks (#fff and the punched brand-color counters)
  // is allowed; a platform→hex MAP is not.
  const stripped = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const hexMapLines = (stripped.match(/^\s*[a-z][a-z0-9]*:\s*'#[0-9a-fA-F]{3,8}'/gm) || []);
  assert.deepEqual(hexMapLines, [], 'a platform→brand-hex map reappeared in components/platform.js');
});

test('B3 — no renderer file re-declares a private --pf-* token allow-list', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.name.endsWith('.js')) continue;
      const rel = path.relative(ROOT, full);
      if (rel.endsWith(path.join('social', 'platform-palette.js'))) continue;
      const src = fs.readFileSync(full, 'utf8').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      if (/PF_TOKEN_KEYS\s*=\s*new Set/.test(src)) offenders.push(`${rel} — private PF_TOKEN_KEYS Set`);
      if (/PF_TOKEN_ALIAS\s*=/.test(src)) offenders.push(`${rel} — private PF_TOKEN_ALIAS map`);
      // A literal map of platform → `var(--pf-…)`, the shape compare-view used.
      if (/^\s*[a-z]+:\s*'var\(--pf-/m.test(src)) offenders.push(`${rel} — private platform → --pf-* map`);
    }
  };
  walk(R('renderer', 'social'));
  assert.deepEqual(offenders, [], `platform token tables must resolve through platform-palette.js:\n${offenders.join('\n')}`);
});


// ── C. the derived surfaces behave ──────────────────────────────────────────

test('C1 — PLATFORM_META keeps its exact public shape, keys and order', async () => {
  const { PLATFORM_META } = await loadLib();
  const { PLATFORM_IDENTITY } = await loadPalette();
  assert.deepEqual(
    Object.keys(PLATFORM_META),
    Object.keys(PLATFORM_IDENTITY),
    'PLATFORM_META key set + ORDER must track the palette (callers iterate it)',
  );
  for (const [key, meta] of Object.entries(PLATFORM_META)) {
    assert.deepEqual(
      Object.keys(meta).sort(),
      ['hue', 'name', 'short'],
      `${key}: PLATFORM_META entries stay {name, short, hue}`,
    );
    assert.equal(meta.hue, PLATFORM_IDENTITY[key].identityHue, `${key}: hue comes from the palette`);
    assert.equal(typeof meta.hue, 'number', `${key}: hue is a number`);
  }
});

test('C2 — getPlatformMeta falls back to the palette FALLBACK_HUE for unknown platforms', async () => {
  const { getPlatformMeta } = await loadLib();
  const { FALLBACK_HUE } = await loadPalette();
  assert.equal(getPlatformMeta('not-a-real-platform').hue, FALLBACK_HUE);
});

test('C3 — pfTokenKey is alias-aware, suffix-tolerant and case-insensitive', async () => {
  const { pfTokenKey } = await loadPalette();
  assert.equal(pfTokenKey('applemusic'), 'apple', 'applemusic folds to the apple token');
  assert.equal(pfTokenKey('apple'), 'apple');
  assert.equal(pfTokenKey('twitter'), 'x', 'X resolves to --pf-x (the three private copies did not)');
  assert.equal(pfTokenKey('x'), 'x');
  assert.equal(pfTokenKey('instagram_2'), 'instagram', 'compound account keys resolve to the base token');
  assert.equal(pfTokenKey('SPOTIFY'), 'spotify');
  // 2026-09-24 optimize-16 (Small L item 2): youtubemusic and twitch each got
  // a real --pf-* token (they were the source of a chart-color collision on
  // the Explore > Audience Growth chart) — no longer an honest gap.
  assert.equal(pfTokenKey('youtubemusic'), 'youtubemusic');
  assert.equal(pfTokenKey('twitch'), 'twitch');
  assert.equal(pfTokenKey(''), null);
  assert.equal(pfTokenKey(undefined), null);
});

test('C4 — pfColorVar can only ever emit an allow-listed token (no injection surface)', async () => {
  const { pfColorVar } = await loadPalette();
  assert.equal(pfColorVar('spotify'), 'var(--pf-spotify)');
  assert.equal(pfColorVar('spotify', 'var(--chart-1)'), 'var(--pf-spotify, var(--chart-1))');
  const hostile = 'red); background:url(evil';
  assert.equal(pfColorVar(hostile, 'var(--chart-2)'), 'var(--chart-2)', 'unknown key returns the caller fallback verbatim');
  assert.equal(pfColorVar(hostile), '', 'unknown key with no fallback returns empty, never a token');
});

test('C5 — pfDash returns null for a solid-by-design platform, so a collision is never left unresolved', async () => {
  const { pfDash, PLATFORM_PAINT } = await loadPalette();
  assert.equal(PLATFORM_PAINT.instagram.dash, 'none', 'precondition: Instagram is solid in the stylesheet');
  assert.equal(pfDash('instagram'), null);
  assert.equal(pfDash('pandora'), '12 3');
  // 2026-09-24 optimize-16 (Small L item 2): youtubemusic now has its own
  // token + canonical dash — see the C3 update above for why.
  assert.equal(pfDash('youtubemusic'), '9 2 3 2');
});

test('C6 — every canonical dash pattern is unique across the whole table', async () => {
  const { PLATFORM_PAINT } = await loadPalette();
  const dashes = Object.values(PLATFORM_PAINT).map((p) => p.dash).filter((d) => d !== 'none');
  assert.equal(new Set(dashes).size, dashes.length, 'dash patterns must stay unique across ALL platforms');
});

test('C7 — disambiguateSeries resolves var(--pf-*) hues instead of skipping them', async () => {
  const { disambiguateSeries } = await loadCharts();
  // Facebook (258) and Pandora (245) sit 13 degrees apart in the canonical
  // table — inside the resolver's own 14-degree tolerance. Before U10-08 a
  // var()-colored series was unparseable and silently exempt from collision
  // detection, so these two rendered as two near-identical lines.
  const out = disambiguateSeries([
    { points: [1, 2, 3], color: 'var(--pf-facebook)', platform: 'facebook', name: 'Facebook' },
    { points: [2, 3, 4], color: 'var(--pf-pandora)', platform: 'pandora', name: 'Pandora' },
  ]);
  assert.equal(out[1]._dash, true, 'the 2nd of two near-hue --pf-* series is disambiguated');
  assert.equal(out[1]._dashPattern, '12 3', 'and it uses Pandora\'s OWN canonical dash');
});

test('C8 — non-platform var() colors still never cluster', async () => {
  const { disambiguateSeries } = await loadCharts();
  const series = [
    { points: [1, 2, 3], color: 'var(--accent)', name: 'A' },
    { points: [4, 5, 6], color: 'var(--good)', name: 'B' },
    { points: [7, 8, 9], color: 'var(--pf-nonexistent)', name: 'C' },
  ];
  assert.strictEqual(disambiguateSeries(series), series, 'unparseable colors are returned untouched (same ref)');
});

test('C9 — a colliding platform series strokes with its canonical dash, not the generic one', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [
      { points: [1, 2, 3], color: 'var(--pf-facebook)', platform: 'facebook', name: 'Facebook' },
      { points: [2, 3, 4], color: 'var(--pf-pandora)', platform: 'pandora', name: 'Pandora' },
    ],
    yMax: 4,
    yTicks: [0, 4],
  });
  assert.ok(out.includes('stroke-dasharray="12 3"'), 'Pandora strokes with --pf-pandora-dash');
  assert.ok(!out.includes('stroke-dasharray="6 3"'), 'the generic dash is not used when a canonical one exists');
});

test('C10 — a colliding series with NO canonical dash keeps the generic "6 3"', async () => {
  const { lineChart } = await loadCharts();
  // 2026-09-24 optimize-16 (Small L item 2): YouTube Music got its own --pf
  // token (see the C3/C5/C12 updates above), so it no longer exercises the
  // "tokenless platform" path this test is about. Bluesky is now the
  // remaining honestly-tokenless platform (PF_TOKEN_GAP) — reusing its own
  // literal brand hex (#0085FF, coincidentally == a hardcoded same-hue probe
  // color) to keep pinning the "no canonical dash → generic 6 3" behavior.
  const out = lineChart({
    series: [
      { points: [1, 2, 3], color: '#0085FF', platform: 'facebook', name: 'Facebook probe' },
      { points: [2, 3, 4], color: '#0085FF', platform: 'bluesky', name: 'Bluesky' },
    ],
    yMax: 4,
    yTicks: [0, 4],
  });
  assert.ok(out.includes('stroke-dasharray="6 3"'), 'the generic dash still covers tokenless platforms');
});

test('C11 — platformColor still returns the platform BRAND identity, unchanged', async () => {
  const platform = await import('file://' + R('renderer', 'social', 'components', 'platform.js'));
  const { platformBrandHex } = await loadPalette();
  // The identity channel is deliberately NOT the --pf-* paint channel; this
  // pins that separation so a future edit cannot quietly repaint every brand
  // glyph in the app by "simplifying" one into the other.
  for (const key of ['spotify', 'instagram', 'youtube', 'facebook', 'apple', 'tiktok']) {
    assert.equal(platform.platformColor(key), platformBrandHex(key), `${key}: brand glyph paints from brand hex`);
    assert.match(platform.platformColor(key), /^#[0-9A-Fa-f]{6}$/, `${key}: brand hex stays a literal hex`);
  }
  assert.equal(platform.platformColor('instagram_2'), platform.platformColor('instagram'), 'compound keys share the base brand color');
});

test('C12 — the PAINT accessors on components/platform.js resolve the canonical tokens', async () => {
  const platform = await import('file://' + R('renderer', 'social', 'components', 'platform.js'));
  assert.equal(platform.platformPaintVar('applemusic'), 'var(--pf-apple)');
  // 2026-09-24 optimize-16 (Small L item 2): youtubemusic now has its own
  // token, so a fallback is no longer needed — see the C3 update above.
  assert.equal(platform.platformPaintVar('youtubemusic', 'var(--chart-3)'), 'var(--pf-youtubemusic, var(--chart-3))');
  assert.equal(platform.platformPaintDash('amazon'), '3 3 8 3');
  assert.equal(platform.platformPaintShape('amazon'), 'triangle');
});
