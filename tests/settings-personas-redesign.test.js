'use strict';

// 2026-10-01 · Settings › Artists › Personas redesign.
//
// Pins what the redesign promises: one card per artist (active first), one
// row per persona with labelled counts, logos with a handle only where a
// platform repeats, the "in no persona" callout with its one-click fix, the
// whole-artist (streaming) line, per-artist Manage, merge and the bulk assign
// through the EXISTING personas IPC, and no write control on a reader Mac.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

const calls = { assign: [], del: [], create: [] };

function el(tag) {
  const n = {
    tagName: String(tag || 'div').toUpperCase(), id: '', className: '', textContent: '', _attrs: {}, _kids: [], parentNode: null,
    classList: { add(...c) { n.className = `${n.className} ${c.join(' ')}`.trim(); }, remove() {} },
    setAttribute(k, v) { n._attrs[k] = v; }, getAttribute(k) { return n._attrs[k] ?? null; },
    appendChild(c) { c.parentNode = n; n._kids.push(c); return c; },
    removeChild(c) { n._kids = n._kids.filter((k) => k !== c); }, remove() { if (n.parentNode) n.parentNode.removeChild(n); },
    // confirmModal auto-accepts: the backdrop's click listener gets a synthetic accept.
    addEventListener(evt, fn) {
      if (evt === 'click' && n.className.includes('sa-confirm-backdrop')) {
        Promise.resolve().then(() => {
          const t = el('button'); t._attrs['data-action'] = 'confirm-modal-accept';
          t.closest = (s) => (s === '[data-action]' ? t : null);
          fn({ target: t });
        });
      }
    },
    removeEventListener() {}, focus() {}, closest() { return null; },
  };
  return n;
}

function install() {
  const root = el('div'); root.id = 'sa-confirm-root';
  const body = el('div'); body.appendChild(root);
  globalThis.window = {
    api: {
      v2: {
        personas: {
          list: async () => ({ personas: [], unassigned: [] }),
          create: async (id, p) => { calls.create.push({ id, p }); return { ok: true }; },
          update: async () => ({ ok: true }),
          delete: async (id, pid) => { calls.del.push({ id, pid }); return { ok: true }; },
          assignPlatform: async (id, p) => { calls.assign.push({ id, p }); return { ok: true }; },
        },
      },
      accounts: { deletePlatform: async () => ({ ok: true }) },
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  globalThis.document = {
    documentElement: { dataset: {}, style: { setProperty() {} } },
    querySelector: () => null,
    getElementById: (id) => (id === 'sa-confirm-root' ? root : null),
    createElement: (t) => el(t),
    body,
    activeElement: null,
    addEventListener() {}, removeEventListener() {},
  };
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
  globalThis.localStorage = { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
  globalThis.window.localStorage = globalThis.localStorage;
}

const acct = (platformKey, username, followersDisplay) => ({
  platformKey, basePlatform: platformKey.replace(/_\d+$/, ''), username,
  label: platformKey.replace(/_\d+$/, ''), followersDisplay,
});

const MAX = {
  personas: [
    { id: 'p-mel', name: 'Elias Thorne III', isPrimary: true, platformCount: 3, followersDisplay: '40,000', reachMembers: ['Instagram', 'TikTok'], poolsListeners: false,
      platforms: [acct('instagram', 'eliasthorne', '30,000'), acct('instagram_3', 'eliasthornelive', '1,000'), acct('tiktok', 'eliasthorne', '9,000')] },
    { id: 'p-piano', name: 'MrSynthman', isPrimary: false, platformCount: 1, followersDisplay: '5,000', reachMembers: ['Instagram'], poolsListeners: false,
      platforms: [acct('instagram_2', 'mrsynthman', '5,000')] },
  ],
  unassigned: [acct('twitch', 'eliasthornemusic', '2,960'), acct('spotify', '4Zt2LZLmPWCXMYYzR5ZbQC', '2,558')],
};
const DELIA = { personas: [{ id: 'p-k', name: 'Delia Marsh', isPrimary: true, platformCount: 1, followersDisplay: '12', platforms: [acct('facebook', 'delia', '12')] }], unassigned: [] };

const STATE = {
  personas: MAX,
  personasByArtist: { a1: MAX, a2: DELIA },
  personaArtists: [{ id: 'a2', name: 'Delia Marsh' }, { id: 'a1', name: 'Elias Thorne' }],
};

let P;
test.before(async () => { install(); P = await import(url('screens/settings/personas.js')); });

test('one card per artist, the active artist first, with labelled counts', () => {
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1' });
  const cards = [...html.matchAll(/<article class="pe-card[^"]*" data-artist-id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(cards, ['a1', 'a2']);
  assert.match(html, /<b class="num">2<\/b> personas/);
  assert.match(html, /<b class="num">6<\/b> accounts/, '4 grouped + 2 in no persona');
  assert.match(html, /<span class="pe-main">Main<\/span>/);
});

test('logos carry a handle only where the persona repeats a platform; every logo names its account', () => {
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1' });
  assert.match(html, /class="pe-logo-h"[^>]*>@eliasthornelive</, 'second Instagram in one persona shows its handle');
  assert.match(html, /title="TikTok @eliasthorne · 9,000"/);
  assert.match(html, /title="Instagram @mrsynthman · 5,000"/);
  // TikTok is alone in its persona → no visible handle chip for it.
  assert.doesNotMatch(html, /pe-logo has-h" title="TikTok/);
});

test('social accounts in no persona are called out with a one-click fix; streaming is whole-artist', () => {
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1' });
  assert.match(html, /1 account in no persona/);
  assert.match(html, /data-action="persona-assign-unassigned" data-artist-id="a1" data-persona-id="p-mel" data-name="Elias Thorne III" data-keys="twitch"/);
  assert.match(html, /Add to Elias Thorne III/);
  assert.match(html, /class="pe-whole"[^]*Spotify[^]*never one persona/);
  assert.doesNotMatch(html, /@4Zt2LZLmPWCXMYYzR5ZbQC/, 'an opaque id is never a handle');
});

test('an absent unassigned answer draws no callout (missing is never "all grouped")', () => {
  const vm = { personas: MAX.personas, unassigned: null };
  const html = P.renderSettingsPersonas({ personas: vm }, { activeArtistId: 'a1' });
  assert.doesNotMatch(html, /in no persona/);
});

test('Manage is per artist: only that card opens its accounts, merge and remove', () => {
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1', personaAccountMenu: 'a2' });
  const at = html.indexOf('<article class="pe-card is-manage" data-artist-id="a2"');
  assert.ok(at > 0, 'the Delia card is in manage mode');
  const maxCard = html.slice(0, at);
  const deliaCard = html.slice(at);
  assert.doesNotMatch(maxCard, /persona-rename-open|persona-assign-platform/);
  assert.match(deliaCard, /data-action="persona-rename-open"/);
  const all = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1', personaAccountMenu: '*' });
  assert.match(all, /data-action="persona-merge"/);
  assert.match(all, /data-action="persona-delete"[^>]*data-persona-id="p-piano"/);
  assert.doesNotMatch(all, /data-action="persona-delete"[^>]*data-persona-id="p-mel"/, 'the main persona is never removed');
});

test('a reader Mac sees the groups but no write control at all', async () => {
  const C = await import(url('state/collect-role.js'));
  for (const a of ['persona-merge', 'persona-assign-unassigned']) assert.ok(C.OWNER_DATA_WRITE_ACTIONS.includes(a), a);
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1', collectRole: 'reader', personaAccountMenu: '*' });
  assert.match(html, /MrSynthman/);
  const acts = [...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);
  const bad = acts.filter((a) => C.OWNER_DATA_WRITE_ACTIONS.includes(a) || C.WRITER_ONLY_ACTIONS.includes(a));
  assert.deepEqual(bad, []);
});

test('the one-click fix assigns every listed account through personas.assignPlatform', async () => {
  calls.assign.length = 0;
  const ctx = { activeArtistId: 'a1' };
  await P.personasActions['persona-assign-unassigned']({ dataset: { artistId: 'a1', personaId: 'p-mel', keys: 'twitch,facebook_2', name: 'Elias Thorne III' } }, ctx, 'click');
  assert.deepEqual(calls.assign.map((c) => [c.id, c.p.platformKey, c.p.personaId]), [['a1', 'twitch', 'p-mel'], ['a1', 'facebook_2', 'p-mel']]);
});

test('merge moves every account to the target, then removes the source — on the card’s own artist', async () => {
  calls.assign.length = 0; calls.del.length = 0;
  const ctx = { activeArtistId: 'a1', selectedPersonaId: 'p-x' };
  await P.personasActions['persona-merge']({ dataset: { artistId: 'a2', personaId: 'p-x', name: 'Felix', keys: 'instagram_2,tiktok_2' }, value: 'p-k' }, ctx, 'change');
  assert.deepEqual(calls.assign.map((c) => [c.id, c.p.platformKey, c.p.personaId]), [['a2', 'instagram_2', 'p-k'], ['a2', 'tiktok_2', 'p-k']]);
  assert.deepEqual(calls.del, [{ id: 'a2', pid: 'p-x' }]);
  assert.equal(ctx.selectedPersonaId, null);
});

test('merge into itself or with no target does nothing', async () => {
  calls.assign.length = 0; calls.del.length = 0;
  await P.personasActions['persona-merge']({ dataset: { artistId: 'a1', personaId: 'p-x', keys: 'a' }, value: 'p-x' }, { activeArtistId: 'a1' }, 'change');
  await P.personasActions['persona-merge']({ dataset: { artistId: 'a1', personaId: 'p-x', keys: 'a' }, value: '' }, { activeArtistId: 'a1' }, 'change');
  assert.equal(calls.assign.length + calls.del.length, 0);
});

test('create on another artist’s card writes to that artist', async () => {
  calls.create.length = 0;
  const ctx = { activeArtistId: 'a1' };
  P.personasActions['persona-create-open']({ dataset: { artistId: 'a2' } }, ctx);
  assert.equal(ctx.personaCreating, 'a2');
  globalThis.document.querySelector = () => ({ value: 'Frost and Feathers' });
  await P.personasActions['persona-create-save']({ dataset: { artistId: 'a2' } }, ctx, 'click');
  globalThis.document.querySelector = () => null;
  assert.deepEqual(calls.create, [{ id: 'a2', p: { name: 'Frost and Feathers', isPrimary: false } }]);
});

// ── revision 1 (critic P1–P10) ───────────────────────────────────────────────

const STREAMY = {
  personas: [
    { id: 'p-mel', name: 'Elias Thorne III', isPrimary: true, platformCount: 3, followersDisplay: '12,558', reachMembers: ['Instagram', 'Spotify'], poolsListeners: true,
      platforms: [acct('instagram', 'eliasthorne', '10,000'), acct('spotify', '4Zt2LZLmPWCXMYYzR5ZbQC', '2,558'), acct('youtubemusic', 'UCabc', '—')] },
    { id: 'p-piano', name: 'MrSynthman', isPrimary: false, platformCount: 1, followersDisplay: '5,000', platforms: [acct('tiktok', 'mrsynthman', '5,000')] },
  ],
  unassigned: [],
};

test('P1: streaming stored inside a persona is drawn whole-artist, never in the persona', () => {
  const html = P.renderSettingsPersonas({ personas: STREAMY }, { activeArtistId: 'a1', artistName: 'Elias Thorne' });
  const row = html.slice(html.indexOf('data-persona="p-mel"'), html.indexOf('data-persona="p-piano"'));
  assert.doesNotMatch(row, /Spotify|YouTube Music/, 'no streaming logo in the persona row');
  assert.match(row, /<b class="num">1<\/b> account</, 'the persona counts its social accounts');
  assert.doesNotMatch(row, /12,558|pooled reach/, 'a pooled streaming figure is not the persona figure');
  assert.match(html, /class="pe-whole"[^]*Spotify[^]*never one persona/);
  const managing = P.renderSettingsPersonas({ personas: STREAMY }, { activeArtistId: 'a1', personaAccountMenu: '*' });
  const whole = managing.slice(managing.indexOf('pe-accts--whole'));
  assert.match(whole, /Whole artist/);
  assert.doesNotMatch(whole, /persona-assign-platform/, 'no Move to… for a streaming account');
  assert.match(whole, /persona-account-remove/, 'removing the account is still offered');
});

test('P1: the adapter splits the persona figure to its social accounts', async () => {
  globalThis.window.api.v2.personas.list = async () => ({
    personas: [{ id: 'p', name: 'Elias', isPrimary: true, platformCount: 2, followers: 12558, platforms: [
      { platformKey: 'instagram', basePlatform: 'instagram', username: 'max', followers: 10000 },
      { platformKey: 'spotify', basePlatform: 'spotify', username: 'id', followers: 2558 },
    ] }],
    unassigned: [],
  });
  const A = await import(url('adapters/personas-adapter.js'));
  const vm = await A.loadPersonasVM('a1');
  const p = vm.personas[0];
  assert.equal(p.followers, 12558, 'the stored roll-up is unchanged');
  assert.equal(p.socialFollowers, 10000);
  assert.equal(p.socialFollowersDisplay, '10,000');
  assert.deepEqual(p.wholePlatforms.map((x) => x.platformKey), ['spotify']);
  assert.equal(p.socialPoolsListeners, false);
  globalThis.window.api.v2.personas.list = async () => ({ personas: [], unassigned: [] });
});

test('P4: managing, an account in no persona gets an Add to… picker for any persona', () => {
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1', personaAccountMenu: 'a1' });
  const warn = html.slice(html.indexOf('pe-row--warn'), html.indexOf('data-persona="p-mel"'));
  assert.match(warn, /data-action="persona-assign-platform"/);
  assert.match(warn, /Add to…/);
  assert.match(warn, /MrSynthman/);
});

test('P5: persona monograms are two letters; the main persona takes a quiet glyph (r1 P-L5)', () => {
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1' });
  assert.match(html, /pe-tile pe-tile--on" aria-hidden="true">MS</);
  assert.doesNotMatch(html, /pe-tile pe-tile--on" aria-hidden="true">MC</, 'no second MC under the artist avatar');
  assert.match(html, /data-persona="p-mel"><span class="pe-tile pe-tile--main"/);
});

test('P6: Enter saves and Esc cancels the inline name field', () => {
  const clicked = [];
  const btn = (k) => ({ click: () => clicked.push(k) });
  const box = { querySelector: (s) => (s === '[data-pe-enter]' ? btn('save') : btn('cancel')) };
  const input = { matches: (s) => s === 'input', closest: (s) => (s === '[data-pe-keys]' ? box : null) };
  let stopped = 0;
  const ev = (key) => ({ key, target: input, preventDefault() {}, stopPropagation() { stopped += 1; } });
  assert.equal(P.onPersonaFieldKeydown(ev('Enter')), true);
  assert.equal(P.onPersonaFieldKeydown(ev('Escape')), true);
  assert.equal(P.onPersonaFieldKeydown(ev('a')), false);
  assert.deepEqual(clicked, ['save', 'cancel']);
  assert.equal(stopped, 2, 'Esc stops at the field');
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1', personaCreating: true });
  assert.match(html, /data-pe-keys[^]*data-field="persona-new-name"[^]*data-pe-enter[^]*data-pe-esc/);
});

test('P7: a partial merge failure says how far it got', async () => {
  const orig = globalThis.window.api.v2.personas.assignPlatform;
  let n = 0;
  globalThis.window.api.v2.personas.assignPlatform = async () => { n += 1; return n === 2 ? { error: 'boom' } : { ok: true }; };
  calls.del.length = 0;
  await P.personasActions['persona-merge']({ dataset: { artistId: 'a1', personaId: 'p-x', name: 'Felix', keys: 'a,b,c' }, value: 'p-k', options: [{ textContent: 'Merge into…' }, { textContent: 'Elias' }], selectedIndex: 1 }, { activeArtistId: 'a9' }, 'change');
  globalThis.window.api.v2.personas.assignPlatform = orig;
  assert.equal(calls.del.length, 0, 'the source persona is kept');
  const src = require('fs').readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/settings/personas.js'), 'utf8');
  assert.match(src, /of \$\{keys\.length\} account\$\{keys\.length === 1 \? '' : 's'\} moved/);
  assert.doesNotMatch(src, /account\(s\) move to/, 'the merge copy pluralises properly');
});

test('P9 / P10: one accounts door; an absent no-persona answer prints no account total', () => {
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1', personaAccountMenu: 'a1' });
  const card = html.slice(html.indexOf('data-artist-id="a1"'), html.indexOf('data-artist-id="a2"'));
  assert.equal((card.match(/data-action="open-edit-artist"/g) || []).length, 1);
  const none = P.renderSettingsPersonas({ personas: { personas: [], unassigned: null } }, { activeArtistId: 'a1', artistName: 'X' });
  assert.doesNotMatch(none, /<b class="num">0<\/b> accounts/);
});

test('r1 P-L1: one YouTube account is "subscribers", never "pooled reach"', () => {
  const vm = { personas: [{ id: 'p-f', name: 'Frost and Feathers', isPrimary: false, platformCount: 1,
    socialPlatforms: [acct('youtube', 'felix', '6,720')], wholePlatforms: [], platforms: [acct('youtube', 'felix', '6,720')],
    socialFollowersDisplay: '6,720', socialReachMembers: ['YouTube'], socialPoolsListeners: true }], unassigned: [] };
  const html = P.renderSettingsPersonas({ personas: vm }, { activeArtistId: 'a1', artistName: 'Elias' });
  assert.match(html, /6,720<\/b> subscribers/);
  assert.doesNotMatch(html, /pooled reach/);
});

test('r1 P-L3: managing with one persona, account rows say "Only persona" instead of an empty gap', () => {
  const html = P.renderSettingsPersonas({ personas: DELIA }, { activeArtistId: 'a2', artistName: 'Delia Marsh', personaAccountMenu: 'a2' });
  assert.match(html, /class="pe-acct-move"><span class="pe-acct-whole">Only persona<\/span>/);
});

test('r1 P-L4: the no-persona callout offers both fixes in plain words', () => {
  const html = P.renderSettingsPersonas(STATE, { activeArtistId: 'a1' });
  const warn = html.slice(html.indexOf('pe-row--warn'), html.indexOf('data-persona="p-mel"'));
  assert.match(warn, /Counted in the artist total only\./);
  assert.doesNotMatch(warn, /Only All personas/);
  assert.match(warn, /data-action="persona-assign-unassigned"[^>]*>Add to Elias Thorne III/);
  assert.match(warn, /data-action="persona-create-open" data-artist-id="a1" data-keys="twitch"[^]*New persona from these/);
});

test('r1 P-L4: "New persona from these" creates the persona, then moves the carried accounts into it', async () => {
  const origCreate = globalThis.window.api.v2.personas.create;
  globalThis.window.api.v2.personas.create = async (id, p) => { calls.create.push({ id, p }); return { ok: true, persona: { id: 'p-new' } }; };
  globalThis.document.querySelector = (sel) => (sel === '[data-field="persona-new-name"]' ? { value: 'Frost and Feathers' } : null);
  const ctx = { activeArtistId: 'a9' };
  P.personasActions['persona-create-open']({ dataset: { artistId: 'a1', keys: 'twitch,tiktok_2' } }, ctx);
  assert.match(P.renderSettingsPersonas(STATE, ctx), /<b class="num">2<\/b> accounts in no persona move into it/);
  calls.assign.length = 0;
  await P.personasActions['persona-create-save']({ dataset: { artistId: 'a1' } }, ctx, 'click');
  globalThis.window.api.v2.personas.create = origCreate;
  globalThis.document.querySelector = () => null;
  assert.deepEqual(calls.assign.map((c) => [c.id, c.p.platformKey, c.p.personaId]), [['a1', 'twitch', 'p-new'], ['a1', 'tiktok_2', 'p-new']]);
  assert.equal(ctx.personaCreating, false);
  assert.doesNotMatch(P.renderSettingsPersonas(STATE, { activeArtistId: 'a1', personaCreating: true }), /in no persona move/, 'the carry clears after save');
});

test('r1 P-L2: after cancel, focus returns to the control that opened the field', async () => {
  const focused = [];
  globalThis.document.querySelector = (sel) => (/persona-create-open/.test(sel) ? { focus: () => focused.push(sel) } : null);
  const ctx = { activeArtistId: 'a1', personaCreating: true };
  P.personasActions['persona-create-cancel']({ dataset: {} }, ctx);
  await new Promise((r) => setTimeout(r, 5));
  globalThis.document.querySelector = () => null;
  assert.equal(focused.length, 1);
  assert.match(focused[0], /data-artist-id="a1"/);
});
