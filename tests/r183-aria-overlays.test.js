'use strict';

// tests/r183-aria-overlays.test.js — 1.8.3 smoke fix (axe aria-required-children).
// #pal-listbox must own at least one role=option while it is a listbox (else it
// is a labelled group), and #acctmenu (role=menu) may only own menu-legal
// children: menuitem / menuitemradio / menuitemcheckbox / group / separator /
// presentation. The theme switch is a group of menuitemradio, never a radiogroup.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

// Minimal balanced-tag walker: returns the inner HTML of the first element whose
// opening tag matches `openRe`, or null.
function innerOf(html, openRe) {
  const m = openRe.exec(html);
  if (!m) return null;
  const tagName = /^<(\w+)/.exec(m[0])[1];
  const re = new RegExp(`<(/?)${tagName}\\b[^>]*>`, 'g');
  re.lastIndex = m.index + m[0].length;
  let depth = 1;
  let t;
  while ((t = re.exec(html))) {
    depth += t[1] ? -1 : 1;
    if (depth === 0) return html.slice(m.index + m[0].length, t.index);
  }
  return null;
}
function directChildren(inner) {
  const kids = [];
  let depth = 0;
  let m;
  const voids = new Set(['input', 'br', 'img', 'hr']);
  const tagRe = /<(\/?)(\w+)\b([^>]*?)(\/?)>/g;
  while ((m = tagRe.exec(inner))) {
    const [, close, name, attrs, selfClose] = m;
    if (close) { depth -= 1; continue; }
    if (depth === 0) kids.push({ name, attrs });
    if (!selfClose && !voids.has(name)) depth += 1;
  }
  return kids;
}
const roleOf = (attrs) => ((/\brole="([^"]+)"/.exec(attrs) || [])[1] || null);

const ARTIST = { activeArtistId: 'a1', workspace: { artists: [{ id: 'a1', name: 'Elias Thorne' }] } };

async function paletteHtml(query, withArtist) {
  const { commandPaletteHtml } = await import(url('components/command-palette.js'));
  return commandPaletteHtml({ ...(withArtist ? ARTIST : {}), palette: { open: true, query, activeIndex: 0 } });
}

test('palette: listbox with results owns options and presentational headers only', async () => {
  const html = await paletteHtml('', true);
  const open = /<div class="pal-listbox" id="pal-listbox" role="listbox"/;
  assert.match(html, open, 'rows exist, so the container is a listbox');
  const inner = innerOf(html, /<div class="pal-listbox"[^>]*>/);
  const kids = directChildren(inner);
  const options = kids.filter((k) => roleOf(k.attrs) === 'option');
  assert.ok(options.length >= 1, 'at least one option');
  for (const k of kids) {
    const r = roleOf(k.attrs);
    const hidden = /aria-hidden="true"/.test(k.attrs);
    assert.ok(r === 'option' || r === 'presentation' || r === 'group' || hidden, `illegal listbox child <${k.name} ${k.attrs}>`);
  }
  assert.match(html, /aria-activedescendant="pal-opt-0"/);
  assert.match(html, /id="pal-opt-0"/, 'activedescendant points at an existing option');
});

test('palette: no-match with no artist (zero options) is a group, never an empty listbox', async () => {
  const html = await paletteHtml('zzzzqqq', false);
  assert.doesNotMatch(html, /role="option"/);
  assert.match(html, /<div class="pal-listbox" id="pal-listbox" role="group" aria-label="Results"/);
  assert.doesNotMatch(html, /role="listbox"/);
  assert.match(html, /aria-controls="pal-listbox"/, 'aria-controls still resolves to #pal-listbox');
  assert.match(html, /aria-activedescendant=""/, 'no dangling activedescendant');
});

test('palette: empty query with no artist (help note only) is a group', async () => {
  const html = await paletteHtml('', false);
  assert.doesNotMatch(html, /role="option"/);
  assert.doesNotMatch(html, /role="listbox"/);
  assert.match(html, /id="pal-listbox" role="group"/);
});

test('palette: no-match WITH an artist keeps option rows, so it stays a listbox', async () => {
  const html = await paletteHtml('zzzzqqq', true);
  assert.match(html, /role="option"/);
  assert.match(html, /id="pal-listbox" role="listbox"/);
});

async function menuHtml(extra) {
  const { renderShell } = await import(url('layout/shell.js'));
  const out = renderShell({
    workspace: { artists: [], name: 'Green Door Artists', user: { name: 'Alec', email: 'alec@example.com' } },
    route: 'today', activeArtistId: null, bodyHtml: '<div>body</div>', themeMode: 'light',
    theme: { mode: 'light', preset: 'indigo', cardStyle: 'outlined' }, notice: null,
    activity: { items: [], open: false }, accountMenuOpen: true, ...extra,
  });
  return innerOf(out, /<div id="acctmenu"[^>]*>/) && out;
}

const MENU_OK = new Set(['menuitem', 'menuitemradio', 'menuitemcheckbox', 'group', 'separator', 'presentation', 'none']);

function assertMenuValid(out) {
  const menuOpen = /<div id="acctmenu"[^>]*role="menu"[^>]*>/.exec(out);
  assert.ok(menuOpen, 'menu renders with role=menu');
  const menuInner = innerOf(out, /<div id="acctmenu"[^>]*>/);
  const content = innerOf(menuInner, /<div class="lg__content">/);
  // Every element that carries a role anywhere inside must be menu-legal.
  const roles = [...content.matchAll(/\brole="([^"]+)"/g)].map((m) => m[1]);
  for (const r of roles) assert.ok(MENU_OK.has(r), `role=${r} is not allowed inside role=menu`);
  assert.doesNotMatch(content, /role="radiogroup"|role="radio"|role="listbox"|role="option"|role="dialog"/);
  // Direct children are menu-legal or generic (role-less divs that axe flattens must hold nothing focusable-by-role).
  for (const k of directChildren(content)) {
    const r = roleOf(k.attrs);
    if (r) assert.ok(MENU_OK.has(r), `direct child role=${r}`);
  }
  // Theme: group of menuitemradio with aria-checked.
  const theme = innerOf(content, /<div class="seg4"[^>]*>/);
  assert.match(out, /<div class="seg4" role="group" aria-labelledby="acct-theme-label">/);
  const radios = [...theme.matchAll(/<button[^>]*role="menuitemradio"[^>]*>/g)];
  assert.equal(radios.length, 4);
  assert.equal(radios.filter((m) => /aria-checked="true"/.test(m[0])).length, 1, 'exactly one checked theme');
  assert.ok(radios.every((m) => /aria-checked="(true|false)"/.test(m[0])));
}

test('account menu: valid menu children with no identity and no sync dot', async () => {
  assertMenuValid(await menuHtml({}));
});

test('account menu: valid with a signed-out identity row and a sync dot (safety menuitem)', async () => {
  const out = await menuHtml({ identity: { signedIn: false, email: null }, syncDot: { state: 'warn', label: 'Sync paused', detail: 'x' } });
  assertMenuValid(out);
  assert.match(out, /class="acct-safety" type="button" role="menuitem" data-action="route" data-route="status"/);
  assert.match(out, /class="linkbtn" type="button" role="menuitem"/);
});

test('account menu: valid when signed in (Sign out row)', async () => {
  const out = await menuHtml({ identity: { signedIn: true, email: 'alec@example.com' } });
  assertMenuValid(out);
  assert.match(out, /data-action="identity-signout"/);
});

test('account menu: the trigger still advertises a menu', async () => {
  const out = await menuHtml({});
  assert.match(out, /id="acctbtn"[^>]*aria-haspopup="menu"/);
});
