'use strict';

// tests/r19-kit-tile.test.js — K15, the platform tile, the artist avatar, the
// cover tile and the curator badge (1.9 Plan B, Task 15). The platform tile
// is a neutral plane for every platform (law C-6); the artist colour is one
// derived hue (ruling R79) with lightness and chroma from tokens; the older
// helpers (ui.js avatar/cover/orgAvatar, figure-kit artistAvatar/avatarStack,
// post-tile platformTile) draw with the kit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { rawValuesIn } = require('./helpers/raw-values');
const { importsOutsideKit } = require('./helpers/kit-purity');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const css = (name) => fs.readFileSync(path.join(SOCIAL, 'styles', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

let mod;
test.before(async () => { mod = await import(url('components', 'kit', 'tile.js')); });

// ── the three standard kit tests ────────────────────────────────────────────
test('tile: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('tile: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-tile.css'), []));
test('tile: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/tile.js'), []));

// ── the brief's own ─────────────────────────────────────────────────────────
const PLATFORMS = ['instagram', 'tiktok', 'youtube', 'facebook', 'spotify', 'apple_music', 'soundcloud', 'pandora'];

test('the tile background is a neutral token for every platform: no platform hue behind a logo', async () => {
  const { platformBrandGlyph } = await import(url('components', 'platform.js'));
  const rule = /\.kit-ptile\s*\{([^}]*)\}/.exec(css('13-kit-tile.css'))[1];
  assert.match(rule, /background:\s*var\(--sf-sunken-2\)/);
  // No rule in the partial keys a plane on a platform.
  assert.doesNotMatch(css('13-kit-tile.css'), /--pf-|data-platform|data-bp|identityHue/);
  for (const p of PLATFORMS) {
    const html = mod.platformTile({ id: p, label: p, mark: platformBrandGlyph(p, 16) }, { size: 20 });
    const root = /^<span [^>]*>/.exec(html)[0];
    assert.doesNotMatch(root, /style=/, `${p}: the tile root carries no colour of its own`);
    assert.match(root, /class="kit-ptile kit-ptile--20"/);
  }
});

test('coverTile with no art contains no gradient, in its markup or its rules', () => {
  for (const c of [{ title: 'Night Swim' }, { title: 'Low Tide', artistColor: 210 }, { title: 'X', artistColor: 33 }]) {
    const html = mod.coverTile(c, { size: 'lg' });
    assert.match(html, /kit-cover--none/);
    assert.doesNotMatch(html, /gradient\(/);
  }
  assert.doesNotMatch(css('13-kit-tile.css'), /gradient\(/);
});

test('the same artist name with the same colour gives the same markup on two calls', () => {
  for (const color of [undefined, 42, '#ffd84d']) {
    assert.equal(mod.artistAvatar({ name: 'Juniper Vale', color }, { size: 28 }), mod.artistAvatar({ name: 'Juniper Vale', color }, { size: 28 }));
    assert.equal(mod.coverTile({ title: 'Night Swim', artistColor: color }), mod.coverTile({ title: 'Night Swim', artistColor: color }));
  }
});

// ── the artist colour (ruling R79) ──────────────────────────────────────────
function oldHue(name) { // ui.js _hueForName at BASE 772a0e36, verbatim
  const seed = String(name || '');
  let acc = 0;
  for (let i = 0; i < seed.length; i += 1) acc = (acc * 31 + seed.charCodeAt(i)) >>> 0;
  return acc % 360;
}
const NAMES = ['Juniper Vale', 'Elias Thorne', 'Delia Marsh', 'Orla Gartland', '', 'Zoë 🌙 Ashwood', '𝔈𝔩𝔩𝔞', 'a', 'Green Door Artists'];

test('artistHue keeps today\'s hue for every name, byte for byte', () => {
  for (const n of NAMES) assert.equal(mod.artistHue(n), oldHue(n), n);
});

test('the colour is a hue number only (R111): one inline custom property; anything else is the derived hue', () => {
  const h = mod.artistAvatar({ name: 'Juniper Vale' }, { size: 24 });
  assert.match(h, new RegExp(`style="--kit-artist-h:${oldHue('Juniper Vale')}"`));
  // A number is used as given, wrapped into 0..359.
  assert.match(mod.artistAvatar({ name: 'A', color: 400 }, { size: 24 }), /style="--kit-artist-h:40"/);
  assert.match(mod.artistAvatar({ name: 'A', color: -30 }, { size: 24 }), /style="--kit-artist-h:330"/);
  assert.match(mod.artistAvatar({ name: 'A', color: 12.4 }, { size: 24 }), /style="--kit-artist-h:12"/);
  // A string colour, null, NaN or an injection attempt: the same markup as no colour.
  const plain = mod.artistAvatar({ name: 'A' }, { size: 24 });
  for (const color of ['#ffd84d', 'var(--accent)', 'red;background:url(x)', null, NaN, Infinity, '200']) {
    assert.equal(mod.artistAvatar({ name: 'A', color }, { size: 24 }), plain, String(color));
    assert.equal(mod.coverTile({ title: 'A', artistColor: color }), mod.coverTile({ title: 'A' }), String(color));
  }
  assert.match(plain, /--kit-artist-h:65/);
  assert.doesNotMatch(plain + mod.coverTile({ title: 'A', artistColor: '#ffd84d' }), /kit-av--css|kit-cover--css|--kit-artist:/);
  assert.doesNotMatch(css('13-kit-tile.css'), /kit-av--css|kit-cover--css/);
});

// ── the kit's own safe-URL rule (it may not import lib.js) ──────────────────
const URL_TABLE = [
  ['https', 'https://i.scdn.co/image/ab67616d0000b273abc'],
  ['http', 'http://example.test/a.png'],
  ['data:image', 'data:image/png;base64,iVBORw0KGgo='],
  ['data:image svg', 'data:image/svg+xml;base64,PHN2Zz4='],
  ['sa-cover', 'sa-cover://k1_a-b'],
  ['file:', 'file:///Users/x/a.png'],
  ['javascript:', 'javascript:alert(1)'],
  ['protocol-relative', '//evil.test/a.png'],
  ['empty', ''],
  ['quote', "https://x.test/a.png');background:red"],
  ['double quote', 'https://x.test/a.png" onerror="alert(1)'],
  ['space', 'https://x.test/a b.png'],
  ['not a string', 42],
];
test('the kit\'s safe-URL copy agrees with lib.js safeImageUrl, row by row', async () => {
  const { safeImageUrl } = await import(url('lib.js'));
  for (const [name, u] of URL_TABLE) assert.equal(mod.kitSafeImageUrl(u), safeImageUrl(u), name);
});
test('artistAvatar and coverTile draw no <img for an unsafe url, and the picture for a safe one', async () => {
  const { safeImageUrl } = await import(url('lib.js'));
  for (const [name, u] of URL_TABLE) {
    const av = mod.artistAvatar({ name: 'Juniper Vale', imageUrl: u }, { size: 24 });
    const cv = mod.coverTile({ title: 'Night Swim', artworkUrl: u }, { size: 'sm' });
    if (safeImageUrl(u)) {
      assert.match(av, /<img class="kit-av__img"/, name);
      assert.match(cv, /<img class="kit-cover__img"/, name);
    } else {
      assert.doesNotMatch(av, /<img/, name);
      assert.match(av, />J<\/span>$/, `${name}: the initial`);
      assert.doesNotMatch(cv, /<img/, name);
      assert.match(cv, /kit-cover--none/, `${name}: the tinted cover`);
    }
  }
});

test('ui.js _hueForName and the calendar adapter call the kit function', () => {
  const ui = fs.readFileSync(path.join(SOCIAL, 'components', 'ui.js'), 'utf8');
  assert.match(ui, /function _hueForName\(name\) \{\s*return artistHue\(name\);/);
  const ad = fs.readFileSync(path.join(SOCIAL, 'adapters', 'event-calendar-adapter.js'), 'utf8');
  assert.match(ad, /artistHue/);
  assert.doesNotMatch(ad, /acc \* 31/, 'no second copy of the rule');
});

// ── contrast: the initial reads at 4.5:1 or better at every hue, both themes ─
function oklchToLinearSrgb(L, C, H) {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
}
const toGamma = (c) => { const v = Math.abs(c); const o = v <= 0.0031308 ? 12.92 * v : 1.055 * (v ** (1 / 2.4)) - 0.055; return Math.max(0, Math.min(1, c < 0 ? -o : o)); };
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (L, C, H) => { const [r, g, b] = oklchToLinearSrgb(L, C, H).map(toGamma); return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b); };
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function tokens(mode) {
  const src = css('01-tokens.css');
  const blocks = [...src.matchAll(/(:root(?:\[data-mode="dark"\])?)\s*\{([^}]*--artist-l[^}]*)\}/g)];
  const pick = (body) => Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([\d.]+)%?;/g)].map((m) => [m[1], m[2]]));
  const light = pick(blocks.find((b) => b[1] === ':root')[2]);
  const dark = { ...light, ...pick(blocks.find((b) => b[1] !== ':root')[2]) };
  const t = mode === 'dark' ? dark : light;
  const pct = (k) => Number(t[k]) / 100;
  return { artistL: pct('artist-l'), artistC: Number(t['artist-c']), inkL: pct('artist-ink-l'), inkC: Number(t['artist-ink-c']),
    tintL: pct('cover-tint-l'), tintC: Number(t['cover-tint-c']), coverInkL: pct('cover-ink-l') };
}
const SWEEP = Array.from({ length: 24 }, (_, i) => i * 15);

for (const mode of ['light', 'dark']) {
  test(`${mode}: the initial on the disc and the letter on a bare cover read at 4.5:1 or better for hues 0 to 345`, () => {
    const t = tokens(mode);
    let worstDisc = Infinity;
    let worstCover = Infinity;
    for (const h of SWEEP) {
      const disc = ratio(lum(t.artistL, t.artistC, h), lum(t.inkL, t.inkC, h));
      const cover = ratio(lum(t.tintL, t.tintC, h), lum(t.coverInkL, t.artistC, h));
      worstDisc = Math.min(worstDisc, disc);
      worstCover = Math.min(worstCover, cover);
      assert.ok(disc >= 4.5, `${mode} disc hue ${h}: ${disc.toFixed(2)}:1`);
      assert.ok(cover >= 4.5, `${mode} cover hue ${h}: ${cover.toFixed(2)}:1`);
    }
    console.log(`# ${mode}: worst disc ${worstDisc.toFixed(2)}:1, worst bare cover ${worstCover.toFixed(2)}:1`);
  });
}

// ── the avatar ──────────────────────────────────────────────────────────────
test('avatar: a disc named by the artist, or hidden when decorative; one letter under 28, two from 28', () => {
  const named = mod.artistAvatar({ name: 'Juniper Vale' }, { size: 22 });
  assert.match(named, /role="img" aria-label="Juniper Vale"/);
  assert.match(named, />J<\/span>$/);
  assert.match(mod.artistAvatar({ name: 'Juniper Vale' }, { size: 28 }), />JV<\/span>$/);
  const deco = mod.artistAvatar({ name: 'Juniper Vale' }, { size: 16, decorative: true });
  assert.match(deco, /aria-hidden="true"/);
  assert.doesNotMatch(deco, /role=|aria-label/);
  for (const s of mod.AVATAR_SIZES) assert.match(css('13-kit-tile.css'), new RegExp(`\\.kit-av--${s}\\s*\\{`), `size ${s} has a rule`);
  assert.throws(() => mod.artistAvatar({ name: 'A' }, { size: 25 }), /size/);
});

test('avatar: a picture fills the disc, its url escaped; the name stays the label', () => {
  // Fix round 1: the kit now filters the url itself, so a url with a quote in
  // it is refused (no <img>); escaping is checked on a url the rule allows.
  const html = mod.artistAvatar({ name: 'A "B"', imageUrl: 'https://x.test/a.png?x=1&y=2' }, { size: 32 });
  assert.match(html, /kit-av--img/);
  assert.match(html, /<img class="kit-av__img" src="https:\/\/x\.test\/a\.png\?x=1&amp;y=2" alt="">/);
  assert.match(html, /aria-label="A &quot;B&quot;"/);
  assert.doesNotMatch(mod.artistAvatar({ name: 'A', imageUrl: 'https://x.test/a.png?x="><b>' }, { size: 32 }), /<img|<b>/);
});

test('avatar: the type floor is 12px; nothing in the partial is smaller', () => {
  const src = css('13-kit-tile.css');
  assert.doesNotMatch(src, /font-size:\s*(?:[0-9]|1[01])px/);
  assert.match(/\.kit-av\s*\{([^}]*)\}/.exec(src)[1], /font-size:\s*var\(--fs-meta\)/);
});

test('monogram follows lib.js getInitials for every name; one letter is its first', async () => {
  const { getInitials } = await import(url('lib.js'));
  for (const n of NAMES) {
    assert.equal(mod.monogram(n), getInitials(n), n);
    assert.equal(mod.monogram(n, { letters: 1 }), Array.from(getInitials(n))[0], n);
  }
});

// ── the platform tile ───────────────────────────────────────────────────────
test('platform tile: 20 or 24 only; one name, the mark hidden inside', async () => {
  const { platformBrandGlyph } = await import(url('components', 'platform.js'));
  const mark = platformBrandGlyph('instagram', 16);
  assert.match(mark, /role="img" aria-label="Instagram"/, 'the caller\'s mark carries its own name');
  const html = mod.platformTile({ id: 'instagram', label: 'Instagram', mark }, { size: 24 });
  assert.match(html, /^<span class="kit-ptile kit-ptile--24" role="img" aria-label="Instagram" data-platform="instagram"><span class="kit-ptile__mark" aria-hidden="true"><svg/);
  assert.equal((html.match(/aria-label=/g) || []).length, 2, 'the inner name sits under aria-hidden');
  assert.throws(() => mod.platformTile({ id: 'x', label: 'X', mark }, { size: 28 }), /size/);
  assert.throws(() => mod.platformTile({ mark }, { size: 20 }), /label/);
  assert.match(mod.platformTile({ id: 'x', label: 'X', mark }, { size: 20, quiet: true }), /kit-ptile--quiet/);
});

// ── the cover ───────────────────────────────────────────────────────────────
test('cover: 8px small (the card radius less the tray pad) and 14px large; a hairline inset ring', () => {
  const src = css('13-kit-tile.css');
  assert.match(src, /--kit-cover-r-sm:\s*calc\(var\(--r-card\) - var\(--tray-pad\)\)/);
  assert.match(/\.kit-cover--lg\s*\{([^}]*)\}/.exec(src)[1], /border-radius:\s*var\(--r-card\)/);
  assert.match(/\.kit-cover::after\s*\{([^}]*)\}/.exec(src)[1], /box-shadow:\s*inset 0 0 0 1px var\(--rule\)/);
  assert.doesNotMatch(/\.kit-cover\s*\{([^}]*)\}/.exec(src)[1], /border:/);
  assert.throws(() => mod.coverTile({ title: 'A' }, { size: 'md' }), /size/);
});

test('cover: no art draws the first letter of the title in the title\'s hue unless a colour is given', () => {
  assert.match(mod.coverTile({ title: 'Night Swim' }), new RegExp(`--kit-artist-h:${oldHue('Night Swim')}">N</span>$`));
  assert.match(mod.coverTile({ title: 'Night Swim', artistColor: 12 }), /--kit-artist-h:12">N<\/span>$/);
  assert.match(mod.coverTile({ title: 'Night Swim', artworkUrl: 'sa-cover://abc' }, { size: 'lg', box: 72 }),
    /^<span class="kit-cover kit-cover--lg kit-cover--art" aria-hidden="true" style="--kit-cover-box:72px"><img class="kit-cover__img" src="sa-cover:\/\/abc" alt=""><\/span>$/);
});

// ── the curator badge (D26) ─────────────────────────────────────────────────
test('curator badge: a monogram on the neutral square, never a disc', () => {
  const html = mod.curatorBadge({ name: 'Indie Mix Weekly' });
  assert.equal(html, '<span class="kit-curator" role="img" aria-label="Indie Mix Weekly">IM</span>');
  const rule = /\.kit-curator\s*\{([^}]*)\}/.exec(css('13-kit-tile.css'))[1];
  assert.match(rule, /border-radius:\s*var\(--r-cell\)/);
  assert.match(rule, /background:\s*var\(--sf-sunken-2\)/);
  assert.throws(() => mod.curatorBadge({}), /name/);
});

test('the kit barrel carries the entry at K15', async () => {
  const kit = await import(url('components', 'kit', 'index.js'));
  const e = kit.KIT.find((k) => k.id === 'tile');
  assert.equal(e.k, 15);
  assert.equal(e.title, 'Platform tile, avatar and cover');
  assert.equal(typeof kit.coverTile, 'function');
  assert.equal(typeof kit.curatorBadge, 'function');
});

// ── the wrappers keep their signatures and never throw ──────────────────────
test('ui.js avatar(name, size) draws the kit disc, hidden as before, at the nearest kit size', async () => {
  const { avatar } = await import(url('components', 'ui.js'));
  const html = avatar('Juniper Vale', 28);
  assert.equal(html, mod.artistAvatar({ name: 'Juniper Vale' }, { size: 28, decorative: true }));
  assert.match(avatar('Juniper Vale', 25), /kit-av--24/);
  assert.match(avatar('Juniper Vale', 100), /kit-av--32/);
  assert.match(avatar('Juniper Vale', 'x'), /kit-av--32/, 'a bad size falls back to the old default');
  assert.match(avatar('', 24), />S<\/span>$/, 'an empty name still reads as before (SA, one letter at 24)');
});

test('ui.js cover() filters the url with the safe-URL rule and draws the kit cover', async () => {
  const { cover } = await import(url('components', 'ui.js'));
  assert.match(cover({ title: 'Night Swim', artworkUrl: 'javascript:alert(1)' }, 72, 12), /kit-cover--none/);
  assert.match(cover({ title: 'Night Swim', artworkUrl: "https://x.test/a.png');background:red" }, 72, 12), /kit-cover--none/);
  assert.match(cover({ title: 'Night Swim', artworkUrl: 'sa-cover://k1' }, 72, 12), /kit-cover--lg kit-cover--art[^>]*--kit-cover-box:72px/);
  // Fix round 1: the sm/lg edge comes from the mockup (.art 34 px, 8 px corners): 60 px and up is lg.
  assert.match(cover({ title: 'Night Swim' }), /kit-cover--sm[^>]*--kit-cover-box:48px/);
  assert.match(cover({ title: 'Night Swim' }, 34), /kit-cover--sm/);
  assert.equal(typeof cover(), 'string');
});

test('ui.js orgAvatar keeps its shape and classes, with the kit monogram', async () => {
  const { orgAvatar } = await import(url('components', 'ui.js'));
  const html = orgAvatar('Green Door Artists', 22);
  assert.match(html, /class="ui-avatar org-chip"/);
  assert.match(html, />GD<\/span>/);
  assert.doesNotMatch(html, /kit-av|--kit-artist/);
  assert.match(orgAvatar('', 22), />OR<\/span>/, 'an empty name reads Organization');
});

test('figure-kit artistAvatar and avatarStack keep their wrappers and draw kit discs', async () => {
  const fk = await import(url('components', 'figure-kit.js'));
  const one = fk.artistAvatar('Juniper Vale', 18);
  assert.match(one, /^<span class="fk-av" title="Juniper Vale"><span class="kit-av kit-av--18" aria-hidden="true"/);
  assert.equal(fk.artistAvatar('', 18), '');
  const stack = fk.avatarStack(['Juniper Vale', 'Elias Thorne'], 22);
  assert.match(stack, /^<span class="fk-avs" title="Juniper Vale, Elias Thorne" role="img" aria-label="Juniper Vale and Elias Thorne">/);
  assert.equal((stack.match(/class="kit-av kit-av--22"/g) || []).length, 2);
  assert.match(css('05-figure-kit.css'), /\.fk-avs > \.kit-av \+ \.kit-av\s*\{/);
});

test('post-tile platformTile keeps its name and outer node and draws the kit tile on a neutral plane', async () => {
  const { platformTile } = await import(url('components', 'post-tile.js'));
  const html = platformTile('instagram_2', 'reel', { size: 32 });
  assert.match(html, /^<span class="pk-tile" data-bp="instagram"><span class="kit-ptile kit-ptile--24" role="img" aria-label="Instagram"/);
  assert.match(html, /<span class="pk-tile__w">Reel<\/span><\/span>$/);
  assert.match(platformTile('tiktok', null, { size: 20 }), /kit-ptile--20/);
  assert.equal(typeof platformTile(null, null), 'string');
  const posts = css('22-content-posts.css');
  assert.doesNotMatch(posts, /\.pk-tile[^{]*\{[^}]*gradient\(/, 'no hue gradient behind the mark');
  assert.doesNotMatch(posts, /\.pk-tile\[data-bp/, 'no per-platform plane');
});

test('settings calendars disc takes the kit hue (it no longer reads --av-h out of avatar markup)', async () => {
  const { disc } = await import(url('screens', 'settings', 'pages', 'calendars.js'));
  assert.match(disc('Delia Marsh'), new RegExp(`style="--av-h:${oldHue('Delia Marsh')}"`));
});

// ── fix round 1 ─────────────────────────────────────────────────────────────
test('ui.js cover(): the sm/lg edge is 60 px (59 small, 60 large)', async () => {
  const { cover, COVER_LG_FROM } = await import(url('components', 'ui.js'));
  assert.equal(COVER_LG_FROM, 60);
  assert.match(cover({ title: 'A' }, 59), /kit-cover--sm/);
  assert.match(cover({ title: 'A' }, 60), /kit-cover--lg/);
  assert.match(cover({ title: 'A' }, 72, 12), /kit-cover--lg/);
});

test('the files grid mark is exactly one letter, the kit disc, with no markup rewrite', async () => {
  const { artistMark } = await import(url('screens', 'files', 'grid.js'));
  const one = (html) => />([^<]*)<\/span><\/span>$/.exec(html)[1];
  for (const size of [14, 16, 18]) {
    assert.equal(one(artistMark('Juniper Vale', size)), 'J', `size ${size}`);
    assert.equal(one(artistMark('(The) Band', size)), 'B', 'leading punctuation is skipped');
    assert.match(artistMark('Juniper Vale', size), /^<span class="fl-av" title="Juniper Vale"><span class="kit-av kit-av--(16|18)" aria-hidden="true" style="--kit-artist-h:\d+">J<\/span><\/span>$/);
  }
  assert.equal(artistMark('', 16), '');
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'files', 'grid.js'), 'utf8');
  assert.doesNotMatch(src, /\.replace\(\/aria-hidden/, 'no regex rewrites the disc');
});

test('the initial specimen shows four artists whose hues sit at least 40 degrees apart', () => {
  const s = mod.SPECIMENS.find((x) => x.state === 'initial');
  const hues = [...new Set([...s.html.matchAll(/kit-av--28" role="img" aria-label="([^"]+)" style="--kit-artist-h:(\d+)"/g)].map((m) => Number(m[2])))];
  assert.equal(hues.length, 4);
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    const d = Math.abs(hues[i] - hues[j]);
    assert.ok(Math.min(d, 360 - d) >= 40, `${hues[i]} and ${hues[j]}`);
  }
  // The label says what is drawn: four at 28 (two letters), four at 22 (one), one at 16.
  assert.equal((s.html.match(/kit-av--28/g) || []).length, 4);
  assert.equal((s.html.match(/kit-av--22/g) || []).length, 4);
  assert.equal((s.html.match(/kit-av--16/g) || []).length, 1);
  assert.equal(s.label, 'Four artists at 28 px (two letters) and 22 px (one); one at 16 px');
});

// The quiet rules in 13-kit-tile.css select on the brand marks' own markup:
// [fill^="#"][fill$="fff" i] (the white details), image (Instagram's picture
// plate) and :has(image). The kit page shows the records the live post tile
// passes; if a brand mark changes what these rules meet, this fails.
test('the kit page draws the real marks, and the quiet rules meet what those marks contain', async () => {
  const { PAGE_PLATFORMS, specimensOf } = await import(url('screens', 'kit', 'index.js'));
  const { platformRecord } = await import(url('components', 'post-tile.js'));
  const kit = await import(url('components', 'kit', 'index.js'));
  const entry = kit.KIT.find((k) => k.id === 'tile');
  const specs = specimensOf(entry);
  const quiet = specs.find((x) => x.state === 'quiet').html;
  const colour = specs.find((x) => x.state === 'colour').html;
  const src = css('13-kit-tile.css');
  assert.match(src, /\.kit-ptile--quiet \.kit-ptile__mark \[fill\^="#"\]\[fill\$="fff" i\]/);
  assert.match(src, /\.kit-ptile--quiet \.kit-ptile__mark image \{/);
  assert.match(src, /\.kit-ptile--quiet \.kit-ptile__mark:has\(image\)/);
  const shown = PAGE_PLATFORMS.map(platformRecord).filter(Boolean);
  assert.ok(shown.length >= 5, 'the page shows real marks');
  for (const r of shown) {
    assert.ok(colour.includes(r.mark), `${r.id}: the colour tile carries the live mark`);
    assert.ok(quiet.includes(r.mark), `${r.id}: the quiet tile carries the live mark`);
    assert.ok(quiet.includes(`<span class="kit-ptile kit-ptile--20 kit-ptile--quiet" role="img" aria-label="${r.label}" data-platform="${r.id}">`), r.id);
  }
  const byId = Object.fromEntries(shown.map((r) => [r.id, r.mark]));
  // [fill^="#"][fill$="fff" i] meets Spotify's and Apple Music's white details (a <path fill="#fff">).
  for (const id of ['spotify', 'applemusic', 'youtube']) assert.match(byId[id], /<path [^>]*fill="#fff"/, id);
  // image / :has(image) meet Instagram's picture plate, and its white lines are #fff strokes and fills.
  assert.match(byId.instagram, /<image href="data:image\/svg\+xml,/);
  assert.match(byId.instagram, /stroke="#fff"/);
  // [fill]:not([fill="none"]) meets TikTok's coloured offsets and its currentColor body.
  assert.match(byId.tiktok, /fill="currentColor"/);
  // Law C-6 holds on the page: no tile root carries a colour of its own.
  for (const m of (colour + quiet).matchAll(/<span class="kit-ptile[^"]*"[^>]*>/g)) assert.doesNotMatch(m[0], /style=/);
  // With no input (node, tests) the module keeps its stand-in marks.
  assert.match(mod.SPECIMENS.find((x) => x.state === 'colour').html, /kit-sw/);
});
