'use strict';

// v17-settings-calendars — 1.7 U7: Settings › Calendars (.sa-work/UI-17-BUILD-PLAN.md §2 U7).
// The account card's four states (G1 not-configured draws one line and NO
// button), the tick list, title rules and listing pages, escaping, and the
// writes each control sends.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = path.join(ROOT, 'renderer', 'social');
const url = (rel) => 'file://' + path.join(R, rel);

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const ARTISTS = [{ id: 'max', name: 'Elias Thorne' }, { id: 'kit', name: 'Delia Marsh' }];
const NOW = Date.parse('2026-10-01T12:00:00Z');

function status(over = {}) {
  return {
    available: true,
    configured: true,
    accounts: ['owner@example.com'],
    needsReauth: false,
    lastReadAt: '2026-10-01T09:00:00Z',
    sources: [
      { id: 's1', displayName: 'Shows', kind: 'shows', accountId: null, enabled: true },
      { id: 's2', displayName: 'Delia · personal', kind: 'personal', accountId: 'kit', enabled: true },
      { id: 's3', displayName: 'Holidays in United States', kind: 'shows', accountId: null, enabled: false },
    ],
    ...over,
  };
}
const RULES = { rules: [{ phrase: 'Delia', accountId: 'kit' }, { phrase: 'MrSynthman', accountId: 'max' }] };
const LISTING = { pages: { max: { songkick: 'https://www.songkick.com/artists/elias-thorne' } }, billedAs: { 'Frost and Feathers': 'max' } };

let page; let adapter; let events;
test.before(async () => {
  await import(url('screens/settings/index.js'));
  page = await import(url('screens/settings/pages/calendars.js'));
  adapter = await import(url('adapters/calendar-settings-adapter.js'));
  events = await import(url('core/events.js'));
});

function render(raw) {
  return page.renderCalendarsPage({ calendars: { raw, drafts: {} } }, { workspace: { artists: ARTISTS } });
}

test('NEEDS_REAUTH_MESSAGE mirrors the sync engine', () => {
  const eng = require(path.join(ROOT, 'electron/calendar/sync-engine.js'));
  assert.equal(adapter.NEEDS_REAUTH_MESSAGE, eng.NEEDS_REAUTH_MESSAGE);
});

test('G1: no OAuth client → one line, no connect button, no Google action at all', () => {
  const html = render({ status: status({ configured: false, accounts: [], sources: [], lastReadAt: null }), rules: RULES, listing: LISTING });
  assert.match(html, /Google Calendar sign-in is not set up in this build/);
  assert.doesNotMatch(html, /data-action="cs-connect"|data-action="cs-read-now"|data-action="cs-disconnect"/);
});

test('account states: not connected, connected, reauth', () => {
  const nc = render({ status: status({ accounts: [], sources: [] }), rules: RULES, listing: LISTING });
  assert.match(nc, /data-action="cs-connect"/);
  const ok = render({ status: status(), rules: RULES, listing: LISTING });
  assert.match(ok, /read only/);
  assert.match(ok, /data-action="cs-read-now"/);
  assert.match(ok, /data-action="cs-disconnect"[^>]*data-email="owner@example.com"/);
  const re = render({ status: status({ needsReauth: true }), rules: RULES, listing: LISTING });
  assert.match(re, /Google Calendar needs you to sign in again\./);
  assert.match(re, /Sign in again/);
});

test('read ago and the failed read are honest', () => {
  assert.equal(adapter.readAgo('2026-10-01T09:00:00Z', NOW), '3 hours ago');
  assert.equal(adapter.readAgo(null, NOW), null);
  const html = render({ status: null, rules: null, listing: null });
  assert.match(html, /Couldn’t read this setting/);
  assert.match(html, /data-action="sn-retry-read"/);
  assert.doesNotMatch(html, /0 of 0 read/);
});

test('tick list: ticked rows get kind + whose, unticked say Don’t read; no invented counts', () => {
  const html = render({ status: status(), rules: RULES, listing: LISTING });
  assert.match(html, /2 of 3 read/);
  assert.match(html, /data-action="cs-cal-kind"[^>]*data-id="s1"/);
  assert.match(html, /data-action="cs-cal-whose"[^>]*data-id="s2"/);
  assert.match(html, /Don’t read/);
  assert.match(html, /From the title/);
  assert.doesNotMatch(html, />Events</, 'no Events column without counts');
  const withCounts = render({ status: status({ sources: [{ id: 's1', displayName: 'Shows', kind: 'shows', enabled: true, eventCount: 14 }] }), rules: RULES, listing: LISTING });
  assert.match(withCounts, />Events</);
  assert.match(withCounts, />14</);
});

test('title rules show the artist and a billed-as note only when the phrase is not the name', () => {
  const vm = adapter.buildCalendarSettingsVM({ rules: RULES }, { artists: ARTISTS });
  assert.equal(vm.rules[0].billedAs, null);
  assert.equal(vm.rules[1].billedAs, 'MrSynthman');
  const html = render({ status: status(), rules: RULES, listing: LISTING });
  assert.match(html, /billed as MrSynthman/);
  assert.match(html, /data-action="cs-rule-remove"/);
  assert.match(html, /data-action="cs-rule-open"/);
});

test('listing pages: per-artist URL cells, billed-as uses an artist’s pages', () => {
  const html = render({ status: status(), rules: RULES, listing: LISTING });
  assert.match(html, /value="songkick\.com\/artists\/elias-thorne"/);
  assert.match(html, /placeholder="Not set"/);
  assert.match(html, /Use Elias Thorne’s pages/);
  assert.equal(adapter.normaliseUrl('songkick.com/a/x'), 'https://songkick.com/a/x');
  assert.equal(adapter.normaliseUrl('http://songkick.com/a/x'), 'http://songkick.com/a/x', 'kept, so the channel refuses it');
  const next = adapter.withListingUrl(LISTING, 'kit', 'allevents', 'https://allevents.in/delia-marsh');
  assert.equal(next.pages.kit.allevents, 'https://allevents.in/delia-marsh');
  assert.equal(next.pages.max.songkick, LISTING.pages.max.songkick);
  assert.deepEqual(adapter.withBilledAs(LISTING, 'Frost and Feathers', null).billedAs, {});
});

test('every value is escaped', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const html = render({
    status: status({ accounts: [`a${evil}@x.com`], sources: [{ id: 'z"1', displayName: evil, kind: 'shows', enabled: true }] }),
    rules: { rules: [{ phrase: evil, accountId: 'max' }] },
    listing: { pages: {}, billedAs: { [evil]: 'max' } },
  });
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /data-id="z"1"/);
});

test('every cs-* action is route-registered on settings', () => {
  const html = render({ status: status({ needsReauth: false }), rules: RULES, listing: LISTING })
    + render({ status: status({ accounts: [], sources: [] }), rules: RULES, listing: LISTING });
  const acts = new Set([...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]));
  for (const a of acts) assert.ok(events.getRegisteredAction(a, 'settings'), `${a} is registered`);
  for (const a of Object.keys(page.calendarsActions)) assert.ok(events.getRegisteredAction(a, 'settings'), a);
});

function fakeApi(log, answers = {}) {
  const rec = (name) => async (p) => { log.push([name, p]); return answers[name] || { ok: true, remapped: 2 }; };
  return {
    status: async () => status(), titleRules: async () => RULES, listingPages: async () => LISTING,
    read: rec('read'), connect: rec('connect'), disconnect: rec('disconnect'), sourceSet: rec('sourceSet'),
    titleRulesSet: rec('titleRulesSet'), listingPagesSet: rec('listingPagesSet'),
  };
}

test('writes: owner change re-files, rule add, URL refusal shows its message', async () => {
  const log = [];
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = ({ kind, text }) => toasts.push([kind, text]);
  globalThis.window = { api: { v2: { calendar: fakeApi(log, {
    listingPagesSet: { ok: false, code: 'E_INVALID', error: 'That is not a Songkick page.' },
  }) } } };
  const ctx = { workspace: { artists: ARTISTS }, settingsChassis: {}, _render: () => {} };
  await page.loadCalendarsPage(ctx);
  const A = page.calendarsActions;
  await A['cs-cal-whose']({ dataset: { id: 's1' }, value: 'max' }, ctx, 'change');
  assert.deepEqual(log.at(-1), ['sourceSet', { sourceId: 's1', accountId: 'max' }]);
  await A['cs-cal-whose']({ dataset: { id: 's1' }, value: '' }, ctx, 'change');
  assert.deepEqual(log.at(-1), ['sourceSet', { sourceId: 's1', accountId: null }]);
  await A['cs-cal-tick']({ dataset: { id: 's3' }, checked: true }, ctx, 'change');
  assert.deepEqual(log.at(-1), ['sourceSet', { sourceId: 's3', enabled: true }]);

  await A['cs-rule-open']({ dataset: {} }, ctx, 'click');
  await A['cs-rule-phrase']({ value: 'F&F' }, ctx, 'input');
  await A['cs-rule-add']({ dataset: {} }, ctx, 'click');
  assert.equal(log.at(-1)[0], 'titleRulesSet');
  assert.deepEqual(log.at(-1)[1].rules.at(-1), { phrase: 'F&F', accountId: 'max' });

  await A['cs-lp-url']({ dataset: { acc: 'kit', site: 'songkick' }, value: 'http://evil.example/x' }, ctx, 'change');
  assert.equal(log.at(-1)[0], 'listingPagesSet');
  // The refusal's own message is drawn under the field (inline, not a toast).
  assert.equal(ctx.settingsChassis.calendars.drafts.lpBad.msg, 'That is not a Songkick page.');
  const shown = page.renderCalendarsPage(ctx.settingsChassis, ctx);
  assert.match(shown, /class="cs-url-err"[^>]*>That is not a Songkick page\.</);
  assert.ok(!toasts.some(([, t]) => /Listing page saved/.test(t)), 'a refusal never reads as saved');
  delete globalThis.window;
  delete globalThis.__SA_TOAST_SPY__;
});

test('G1: cs-connect never calls connect when the client is not configured', async () => {
  const log = [];
  const api = fakeApi(log);
  api.status = async () => status({ configured: false, accounts: [] });
  globalThis.window = { api: { v2: { calendar: api } } };
  const ctx = { workspace: { artists: ARTISTS }, settingsChassis: {}, _render: () => {} };
  await page.loadCalendarsPage(ctx);
  await page.calendarsActions['cs-connect']({ dataset: {} }, ctx, 'click');
  assert.equal(log.filter(([n]) => n === 'connect').length, 0);
  delete globalThis.window;
});

test('CSS: own partial, opaque, tokens, no sideways scroll', () => {
  const css = fs.readFileSync(path.join(R, 'styles/22-settings-calendars.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
  assert.doesNotMatch(css, /backdrop-filter/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'no literal colours');
  assert.doesNotMatch(css, /overflow-x:\s*(auto|scroll)/);
  assert.doesNotMatch(css, /font-size:\s*(\d|1[01])(\.\d+)?px/, '12 px floor');
});

// ── revision 1: the critic's repros (U7-C1…C10) ───────────────────────────

test('U7-C1 (rev 2): a refused URL stays as typed, marked invalid with its reason; Escape restores the stored page', async () => {
  const log = [];
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = ({ kind, text }) => toasts.push([kind, text]);
  globalThis.window = { api: { v2: { calendar: fakeApi(log, {
    listingPagesSet: { ok: false, code: 'E_INVALID', error: 'That is not a Songkick page.' },
  }) } } };
  const ctx = { workspace: { artists: ARTISTS }, settingsChassis: {}, _render: () => {} };
  await page.loadCalendarsPage(ctx);
  const A = page.calendarsActions;
  const attrs = {};
  const field = (value) => ({ dataset: { acc: 'max', site: 'songkick' }, value, setAttribute(k, v) { attrs[k] = v; }, removeAttribute(k) { delete attrs[k]; } });
  const f1 = field('http://evil.example/z');
  await A['cs-lp-url'](f1, ctx, 'change');
  assert.equal(f1.value, 'http://evil.example/z', 'kept as typed so it can be fixed');
  assert.equal(attrs['aria-invalid'], 'true', 'and marked invalid, never looking saved');
  let html = page.renderCalendarsPage(ctx.settingsChassis, ctx);
  assert.match(html, /cs-url--bad[^>]*data-stored="songkick\.com\/artists\/elias-thorne"[^>]*value="http:\/\/evil\.example\/z"[^>]*aria-invalid="true"/);
  assert.match(html, /That is not a Songkick page\./);
  assert.equal(toasts.filter(([k]) => k === 'error').length, 0, 'no stacked toasts');
  // Escape → the stored value comes back as an unchanged change: the mark clears, nothing is written.
  const writes = log.length;
  const f2 = field('https://www.songkick.com/artists/elias-thorne');
  await A['cs-lp-url'](f2, ctx, 'change');
  assert.equal(log.length, writes, 'restoring the stored page writes nothing');
  assert.equal(ctx.settingsChassis.calendars.drafts.lpBad, null);
  html = page.renderCalendarsPage(ctx.settingsChassis, ctx);
  assert.doesNotMatch(html, /cs-url--bad|cs-url-err/);
  delete globalThis.window;
  delete globalThis.__SA_TOAST_SPY__;
});

test('U7-C1: a saved URL is written back in its display form', async () => {
  const log = [];
  globalThis.__SA_TOAST_SPY__ = () => {};
  globalThis.window = { api: { v2: { calendar: fakeApi(log) } } };
  const ctx = { workspace: { artists: ARTISTS }, settingsChassis: {}, _render: () => {} };
  await page.loadCalendarsPage(ctx);
  const f = { dataset: { acc: 'kit', site: 'allevents' }, value: ' allevents.in/delia-marsh ', removeAttribute() {} };
  await page.calendarsActions['cs-lp-url'](f, ctx, 'change');
  assert.deepEqual(log.at(-1)[1].pages.kit, { allevents: 'https://allevents.in/delia-marsh' });
  assert.equal(f.value, 'allevents.in/delia-marsh');
  delete globalThis.window;
  delete globalThis.__SA_TOAST_SPY__;
});

test('U7-C2: a failed read is drawn on its own line under the name, never clipped beside it', () => {
  const html = render({ status: status({ sources: [
    { id: 's9', displayName: 'Frost and Feathers with a very long calendar name', kind: 'shows', accountId: 'max', enabled: true, lastError: 'HTTP 500 <b>boom</b>' },
  ] }), rules: RULES, listing: LISTING });
  assert.match(html, /<span class="cs-cal-cell"><span class="cs-cal-name"[^>]*>[^<]*<\/span><span class="cs-cal-err" title="HTTP 500 &lt;b&gt;boom&lt;\/b&gt;">/);
  const css = fs.readFileSync(path.join(R, 'styles/22-settings-calendars.css'), 'utf8');
  assert.match(css, /\.cs-cal-cell\s*{[^}]*flex-direction:\s*column/);
  assert.doesNotMatch(css, /\.cs-cal-err\s*{[^}]*margin-left/, 'not beside the name');
});

test('U7-C3: Whose leads with ✦ or the artist disc and names a billed-as calendar; menus fill the column', () => {
  const raw = { status: status({ sources: [
    { id: 'a', displayName: 'Shows', kind: 'shows', accountId: null, enabled: true },
    { id: 'b', displayName: 'Frost and Feathers', kind: 'shows', accountId: 'max', enabled: true },
    { id: 'c', displayName: 'Delia · personal', kind: 'personal', accountId: 'kit', enabled: true },
  ] }), rules: RULES, listing: LISTING };
  const vm = adapter.buildCalendarSettingsVM(raw, { artists: ARTISTS });
  assert.equal(vm.calendars.rows[1].billedAs, 'Frost and Feathers');
  assert.equal(vm.calendars.rows[2].billedAs, null);
  const html = render(raw);
  assert.match(html, /<td class="cs-c-sel cs-c-whose cs-has-glyph"><span class="cs-sel-glyph" aria-hidden="true"><span class="cs-sel-ic"><svg/);
  assert.match(html, /Elias · billed as Frost and Feathers/);
  assert.match(html, /cs-sel-glyph" aria-hidden="true"><span class="avatar-chip cs-av"[^>]*>D</);
  const css = fs.readFileSync(path.join(R, 'styles/22-settings-calendars.css'), 'utf8');
  assert.match(css, /\.cs-table \.cs-c-sel \.sa-dd-btn\s*{[^}]*width:\s*100%/);
});

test('U7-C6: billed-as rows sit under their artist; unknown artists last', () => {
  const vm = adapter.buildCalendarSettingsVM({ listing: {
    pages: {}, billedAs: { Ghost: 'nobody', 'Frost and Feathers': 'max', 'KH Trio': 'kit' },
  } }, { artists: ARTISTS });
  assert.deepEqual(vm.listing.rows.map((r) => r.name || r.label), ['Elias Thorne', 'Frost and Feathers', 'Delia Marsh', 'KH Trio', 'Ghost']);
});

test('U7-C7: artist discs carry one letter, escaped', () => {
  assert.match(page.disc('Elias Thorne'), />E<\/span>$/);
  assert.match(page.disc('<b>x'), />&lt;<\/span>$/);
  assert.equal(page.disc(''), '');
});

test('U7-C8: in a draft row Enter adds and Escape cancels', () => {
  const clicked = [];
  const row = { querySelector: (sel) => ({ click: () => clicked.push(sel) }) };
  const input = { closest: (s) => (s === '.cs-draft' ? row : null), matches: (s) => s === 'input.cs-in' };
  const ev = (key) => ({ key, target: input, preventDefault() {}, stopPropagation() {} });
  assert.equal(page.draftKey(ev('Escape')), true);
  assert.match(clicked.at(-1), /cs-rule-cancel/);
  assert.equal(page.draftKey(ev('Enter')), true);
  assert.match(clicked.at(-1), /cs-rule-add/);
  assert.equal(page.draftKey(ev('a')), false);
  const outside = { key: 'Escape', target: { closest: () => null } };
  assert.equal(page.draftKey(outside), false, 'Escape elsewhere is left alone');
});

test('U7-C10: type sizes are tokens', () => {
  const css = fs.readFileSync(path.join(R, 'styles/22-settings-calendars.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
  assert.doesNotMatch(css, /font-size:\s*\d/);
});

// ── revision 2 ───────────────────────────────────────────────────────────────

test('rev 2: one account reads "Signed in" (address on hover); two name each Sign out', () => {
  const one = render({ status: status(), rules: RULES, listing: LISTING });
  assert.match(one, /class="cs-acc-mail" title="owner@example\.com">Signed in</);
  assert.match(one, />Sign out</);
  const two = render({ status: status({ accounts: ['a@x.com', 'b@x.com'] }), rules: RULES, listing: LISTING });
  assert.match(two, />Sign out a@x\.com</);
  assert.match(two, />Sign out b@x\.com</);
});

test('rev 2: a rule pointing at no artist offers a menu to re-point it', () => {
  const html = render({ status: status(), rules: { rules: [{ phrase: 'Gone', accountId: 'zz' }] }, listing: LISTING });
  assert.match(html, /data-action="cs-rule-who"/);
  assert.match(html, /Not one of your artists/);
});

test('rev 2: closed Whose trigger uses the first name unless it clashes', () => {
  assert.equal(page.shortName({ artists: ARTISTS }, 'Delia Marsh'), 'Delia');
  assert.equal(page.shortName({ artists: [...ARTISTS, { id: 'k2', name: 'Delia Smith' }] }, 'Delia Marsh'), 'Delia Marsh');
});

// ── revision 1 (critic 2): the critic's repros ─────────────────────────────

test('critic2 U7-C1: the sign-in-lapsed banner uses only tokens every theme defines', () => {
  const css = fs.readFileSync(path.join(R, 'styles/22-settings-calendars.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
  // --warn-tint / --warn-border / --warn-icon exist only in the light :root.
  assert.doesNotMatch(css, /var\(--warn-(tint|border|icon)\)/, 'no light-only warn token anywhere in this partial');
  const warn = /\.cs-warn\s*\{([^}]*)\}/.exec(css)[1];
  assert.match(warn, /background:\s*var\(--warn-sf\)/);
  assert.match(warn, /color:\s*var\(--warn-ink\)/);
  // Both tokens are redefined for dark, so the pair can't fall back to light.
  const base = fs.readFileSync(path.join(R, 'styles/00-base.css'), 'utf8');
  const dark = base.slice(base.indexOf('html[data-mode="dark"] {'));
  assert.match(dark, /--warn-sf:/);
  assert.match(dark, /--warn-ink:/);
  const html = render({ status: status({ needsReauth: true }), rules: RULES, listing: LISTING });
  assert.match(html, /class="cs-warn"[^>]*>[\s\S]*Google Calendar needs you to sign in again\./);
});

test('critic2 U7-C2: Escape on a refused www URL restores it without a write or a "saved" toast', async () => {
  const log = [];
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = ({ kind, text }) => toasts.push([kind, text]);
  const stored = 'https://www.songkick.com/artists/1-max/';
  const api = fakeApi(log, { listingPagesSet: { ok: false, error: 'That is not a Songkick page.' } });
  api.listingPages = async () => ({ pages: { max: { songkick: stored } }, billedAs: {} });
  globalThis.window = { api: { v2: { calendar: api } } };
  const ctx = { workspace: { artists: ARTISTS }, settingsChassis: {}, _render: () => {} };
  await page.loadCalendarsPage(ctx);
  const A = page.calendarsActions;
  const field = (value) => ({ dataset: { acc: 'max', site: 'songkick' }, value, setAttribute() {}, removeAttribute() {} });
  await A['cs-lp-url'](field('http://evil.example/x'), ctx, 'change');
  assert.ok(ctx.settingsChassis.calendars.drafts.lpBad);
  const writes = log.length;
  // Escape writes data-stored (the display form) back and dispatches change.
  const html = page.renderCalendarsPage(ctx.settingsChassis, ctx);
  const shown = /data-stored="([^"]*)"[^>]*value="http:\/\/evil/.exec(html)[1];
  assert.equal(shown, 'songkick.com/artists/1-max');
  const f = field(shown);
  await A['cs-lp-url'](f, ctx, 'change');
  assert.equal(log.length, writes, 'the stored URL is not rewritten');
  assert.ok(!toasts.some(([, t]) => /saved/i.test(t)), 'never reads as saved');
  assert.equal(ctx.settingsChassis.calendars.drafts.lpBad, null, 'the mark clears');
  assert.equal(f.value, 'songkick.com/artists/1-max');
  delete globalThis.window;
  delete globalThis.__SA_TOAST_SPY__;
});

test('critic2 U7-C3: a rule pointing at no current artist carries no billed-as note', () => {
  const raw = { rules: { rules: [{ phrase: 'Frost and Feathers', accountId: 'archived-max' }] }, listing: LISTING };
  const vm = adapter.buildCalendarSettingsVM(raw, { artists: ARTISTS });
  assert.equal(vm.rules[0].artistName, null);
  assert.equal(vm.rules[0].billedAs, null);
  const html = render({ status: status(), ...raw });
  assert.match(html, /Not one of your artists/);
  assert.doesNotMatch(html, /billed as Frost and Feathers/);
});

test('critic2 U7-C4: the closed billed-as trigger uses the first name; the menu keeps full names', () => {
  const html = render({ status: status(), rules: RULES, listing: LISTING });
  assert.match(html, /class="sa-dd-label"[^>]*>Use Elias’s pages</);
  assert.match(html, /Use Elias Thorne’s pages/);
});

test('critic2 U7-C5: an alias rule names the billing it abbreviates; others keep their phrase', () => {
  assert.equal(adapter.aliasOf('F&F', ['Frost and Feathers']), 'Frost and Feathers');
  assert.equal(adapter.aliasOf('Feathers', ['Frost and Feathers']), 'Frost and Feathers');
  assert.equal(adapter.aliasOf('MrSynthman', ['Frost and Feathers']), null);
  assert.equal(adapter.aliasOf('Frost and Feathers', ['Frost and Feathers']), null);
  const rules = { rules: [
    { phrase: 'MrSynthman', accountId: 'max' },
    { phrase: 'Frost and Feathers', accountId: 'max' },
    { phrase: 'F&F', accountId: 'max' },
  ] };
  const vm = adapter.buildCalendarSettingsVM({ rules, listing: { pages: {}, billedAs: {} } }, { artists: ARTISTS });
  assert.deepEqual(vm.rules.map((r) => r.billedAs), ['MrSynthman', 'Frost and Feathers', 'Frost and Feathers']);
  const html = render({ status: status(), rules, listing: LISTING });
  assert.doesNotMatch(html, /billed as F&amp;F/);
});

test('critic2 U7-C6/C7: the name keeps its width; the remove column only when billed rows exist', () => {
  const css = fs.readFileSync(path.join(R, 'styles/22-settings-calendars.css'), 'utf8');
  assert.match(css, /\.cs-who-name\s*\{[^}]*flex:\s*0 0 auto/);
  assert.match(css, /\.cs-billed\s*\{[^}]*flex:\s*1 1 0[^}]*min-width:\s*0/);
  const none = render({ status: status(), rules: RULES, listing: { pages: {}, billedAs: {} } });
  assert.doesNotMatch(none, /<span class="cs-sr">Remove<\/span>/);
  const some = render({ status: status(), rules: RULES, listing: LISTING });
  assert.match(some, /<span class="cs-sr">Remove<\/span>/);
});

test('critic2 live: the 36 px remove width targets the remove column, never AllEvents', () => {
  const css = fs.readFileSync(path.join(R, 'styles/22-settings-calendars.css'), 'utf8');
  assert.doesNotMatch(css, /\.cs-lp thead th:last-child/);
  const none = render({ status: status(), rules: RULES, listing: { pages: {}, billedAs: {} } });
  assert.match(none, /<th>AllEvents<\/th><\/tr><\/thead>/);
});

test('critic3 U7-R2-1: movedText never turns a missing count into 0', () => {
  assert.equal(adapter.movedText(undefined), null);
  assert.equal(adapter.movedText(null), null);
  assert.equal(adapter.movedText(NaN), null);
  assert.equal(adapter.movedText(0), 'No events moved');
  assert.equal(adapter.movedText(1), '1 event moved');
  assert.equal(adapter.movedText(3), '3 events moved');
  assert.deepEqual(adapter.savedRemapToast({ ok: true, remapped: null, pendingRemap: true }),
    { tone: 'info', text: adapter.PENDING_REMAP_TEXT });
  assert.deepEqual(adapter.savedRemapToast({ ok: true }), { tone: 'info', text: adapter.PENDING_REMAP_TEXT });
  assert.deepEqual(adapter.savedRemapToast({ ok: true, remapped: 0 }), { tone: 'success', text: 'No events moved' });
});

test('critic3 U7-R2-1: a rule save or owner change whose re-filing failed never says "No events moved"', async () => {
  for (const answer of [{ ok: true, remapped: null, pendingRemap: true }, { ok: true }]) {
    const log = [];
    const toasts = [];
    globalThis.__SA_TOAST_SPY__ = ({ kind, text }) => toasts.push([kind, text]);
    globalThis.window = { api: { v2: { calendar: fakeApi(log, { titleRulesSet: answer, sourceSet: answer }) } } };
    const ctx = { workspace: { artists: ARTISTS }, settingsChassis: {}, _render: () => {} };
    await page.loadCalendarsPage(ctx);
    const A = page.calendarsActions;
    await A['cs-rule-open']({ dataset: {} }, ctx, 'click');
    await A['cs-rule-phrase']({ value: 'F&F' }, ctx, 'input');
    await A['cs-rule-add']({ dataset: {} }, ctx, 'click');
    assert.equal(log.at(-1)[0], 'titleRulesSet');
    await A['cs-cal-whose']({ dataset: { id: 's1' }, value: 'max' }, ctx, 'change');
    assert.equal(log.at(-1)[0], 'sourceSet');
    assert.ok(!toasts.some(([, t]) => /No events moved/.test(t)), JSON.stringify(toasts));
    assert.equal(toasts.filter(([k, t]) => k === 'info' && t === adapter.PENDING_REMAP_TEXT).length, 2, JSON.stringify(toasts));
    delete globalThis.window;
    delete globalThis.__SA_TOAST_SPY__;
  }
});

test('critic3 U7-R2-3: aliasOf counts a part only as whole words, never a joiner alone', () => {
  const names = ['Frost and Feathers'];
  assert.equal(adapter.aliasOf('and', names), null);
  assert.equal(adapter.aliasOf('&', names), null);
  assert.equal(adapter.aliasOf('Fi', names), null);
  assert.equal(adapter.aliasOf('Feat', names), null);
  assert.equal(adapter.aliasOf('Feathers', names), 'Frost and Feathers');
  assert.equal(adapter.aliasOf('Frost and', names), 'Frost and Feathers');
  assert.equal(adapter.aliasOf('F&F', names), 'Frost and Feathers');
  assert.equal(adapter.aliasOf('FF', names), 'Frost and Feathers');
});

test('critic3 U7-R2-2: the billed-as column grows on wide panes', () => {
  const css = fs.readFileSync(path.join(R, 'styles/22-settings-calendars.css'), 'utf8');
  assert.match(css, /\.cs-lp \.cs-lp-who \{ width: clamp\(150px, 18%, 220px\)/);
});

test('critic3 U7-R2-4: an unticked calendar draws — under Events when counts exist', () => {
  const withCounts = render({ status: status({ sources: [
    { id: 's1', displayName: 'Shows', kind: 'shows', enabled: true, eventCount: 14 },
    { id: 's3', displayName: 'Holidays', kind: 'shows', enabled: false },
  ] }), rules: RULES, listing: LISTING });
  assert.match(withCounts, /<td colspan="2" class="cs-dim">Don’t read<\/td><td class="cs-c-n"><span class="cs-dim">—<\/span><\/td><\/tr>/);
  const noCounts = render({ status: status(), rules: RULES, listing: LISTING });
  assert.match(noCounts, /<td colspan="2" class="cs-dim">Don’t read<\/td><\/tr>/);
});
