'use strict';

// opt-w1ai-b-settings — optimize-16 wave 1a integrator B (2026-09-25), the
// verifier issues on unit 1.2 (Settings IA), DESIGN-1.6 §2.4 and §5.9:
//   · "Sidebar & toolbar: Tinted | Clear" really changes the sidebar plate and
//     the capsule tint (glass.js stamps html[data-chrome-tint]; 96-glass.css
//     maps it), with the ≥ .75 → Clear migration;
//   · a failed settings read ({}), never a default: the schedule switch, run
//     hour, prefer-exact, drop alert and retention draw "Couldn't read this
//     setting · Retry", and their writes refuse to flip an unread position;
//   · the export sentence names only what the bundle holds;
//   · no stale "Engine & insights" copy; Team's embedded sections sit under
//     the panel heading, with no mono captions or raw ids;
//   · the Twitch row names the artist's channel; the System theme copy is true.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = path.join(ROOT, 'renderer', 'social');
const url = (rel) => 'file://' + path.join(R, rel);
const read = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

{
  const m = {};
  globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null),
    setItem: (k, v) => { m[k] = String(v); },
    removeItem: (k) => { delete m[k]; },
  };
}

let view; let row; let collector; let data; let glass; let appearance;
test.before(async () => {
  await import(url('screens/settings/index.js'));
  view = await import(url('screens/settings/view.js'));
  row = await import(url('screens/settings/row.js'));
  collector = await import(url('screens/settings/sections/collector.js'));
  data = await import(url('screens/settings/sections/data.js'));
  glass = await import(url('components/glass.js'));
  appearance = await import(url('screens/settings/sections/appearance.js'));
});

const UNREAD = /Couldn’t(?:&nbsp;| )read(?:&nbsp;| )this(?:&nbsp;| )setting/;

// ── Tinted | Clear ───────────────────────────────────────────────────────────

test('Tinted | Clear: one threshold, and the stored-level migration (≥ .75 is Clear)', () => {
  assert.equal(glass.CHROME_CLEAR_FLOOR, 0.75);
  assert.equal(appearance.TRANSPARENCY_CLEAR_FLOOR, glass.CHROME_CLEAR_FLOOR, 'the control and the material share it');
  for (const [v, want] of [[0.70, 'tinted'], [0.749, 'tinted'], [0.75, 'clear'], [0.85, 'clear'], [1, 'clear'],
    [0, 'tinted'], [0.35, 'tinted'], [NaN, 'tinted'], [undefined, 'tinted'], ['0.9', 'clear']]) {
    assert.equal(glass.chromeTintOf(v), want, `${v} → ${want}`);
  }
  assert.equal(appearance.transparencyChoiceOf(appearance.TRANSPARENCY_TINTED), 'tinted');
  assert.equal(appearance.transparencyChoiceOf(appearance.TRANSPARENCY_CLEAR), 'clear');
  assert.match(read('components/glass.js'), /root\.dataset\.chromeTint = chromeTintOf\(level\);/, 'applyGlass stamps it');
});

test('Tinted | Clear: the §2.4 plate alphas per theme and the capsule tint (+.08 scrolled)', () => {
  const css = strip(read('styles/96-glass.css'));
  const decl = (sel) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?:^|\\n)${esc} \\{([^}]*)\\}`).exec(css);
    assert.ok(m, `rule ${sel}`);
    return m[1];
  };
  assert.match(decl('html'), /--sb-plate-sf: var\(--sf-raised\); --sb-plate-a: \.74; --cap-tint: \.38;/, 'Daylight Tinted 74 %, capsule .38');
  assert.match(decl('html[data-chrome-tint="clear"]'), /--sb-plate-a: \.52; --cap-tint: \.30;/, 'Daylight Clear 52 %, capsule .30');
  assert.match(decl('html[data-mode="dark"]'), /--sb-plate-sf: var\(--sf-base\); --sb-plate-a: \.80;/, 'Dusk Tinted 80 % of sf-base');
  assert.match(decl('html[data-mode="dark"][data-chrome-tint="clear"]'), /--sb-plate-a: \.58;/);
  assert.match(decl('html[data-mode="dark"][data-tone="midnight"]'), /--sb-plate-a: \.84;/);
  assert.match(decl('html[data-mode="dark"][data-tone="midnight"][data-chrome-tint="clear"]'), /--sb-plate-a: \.62;/);
  assert.match(decl('html:not([data-glass="off"]) #sidebar .sb-plate > .lg__plate'),
    /background: color-mix\(in oklab, var\(--sb-plate-sf\) calc\(var\(--sb-plate-a\) \* 100%\), transparent\);/);
  assert.match(css, /\.cpill \{[^}]*--g-tint: var\(--cap-tint, \.38\);/, 'the capsule reads the choice');
  assert.match(css, /html\[data-scrolled="1"\] \.cpill \{ --g-tint: calc\(var\(--cap-tint, \.38\) \+ \.08\); \}/);
});

test('Tinted | Clear: the help sentence names the choice in force', async () => {
  const html = appearance.renderGeneralAppearancePanel();
  assert.match(text(html), /Tinted keeps the sidebar and toolbar mostly solid/);
  assert.match(text(html), /System follows this Mac’s Light or Dark appearance: Daylight in Light, Dusk in Dark\./);
  assert.doesNotMatch(text(html), /Daylight by day|Dusk by night/);
});

// ── Failed read: never a default ─────────────────────────────────────────────

test('readSettings: {} and null are "not read"; a real bundle passes through', () => {
  assert.equal(row.readSettings({}), null);
  assert.equal(row.readSettings(null), null);
  assert.equal(row.readSettings([]), null);
  const s = { autoScrapeEnabled: true };
  assert.equal(row.readSettings(s), s);
});

test('Schedule: a failed read draws the switch and the run hour as unread, never "Off"', () => {
  const html = collector.renderSchedulePanel({}, [{ id: 'a1', name: 'Elias' }], true);
  assert.match(html, /data-row="cn-auto"/);
  assert.match(html, /data-row="cn-hour"/);
  assert.equal((html.match(UNREAD) || []).length >= 1, true);
  assert.doesNotMatch(html, /data-action="sn-cap-auto"/, 'no switch in a position the page cannot vouch for');
  assert.doesNotMatch(text(html), /Off\. Nothing is collected/);
  assert.match(html, /data-action="sn-retry-read"/);
  // A real read still draws the live switch.
  const ok = collector.renderSchedulePanel({ autoScrapeEnabled: true, autoScrapeHour: 11, scrapingFrequency: 'daily' }, [], true);
  assert.match(ok, /data-action="sn-cap-auto"/);
  assert.match(text(ok), /On\. Runs every day at/);
});

test('prefer-exact and the drop alert: unread rows on a failed read, never the store default', () => {
  for (const [fn, id] of [[collector.preferExactRow, 'cn-prefer-exact'], [collector.dropAlertRow, 'cn-alert-drop']]) {
    for (const s of [{}, null, undefined]) {
      const html = fn(s);
      assert.match(html, new RegExp(`data-row="${id}"`));
      assert.match(html, UNREAD);
      assert.doesNotMatch(html, /role="switch"/);
    }
  }
  assert.match(collector.preferExactRow({ scrapingPreferExact: false }), /aria-checked="false"/, 'the stored false is drawn as off');
});

test('Advanced and Connections & keys pages: a failed read keeps the rows, unread', () => {
  const base = {
    settingsDisc: { 'adv-accuracy': true }, workspace: { artists: [{ id: 'a1', name: 'Elias' }], role: 'admin' },
    activeArtistId: 'a1', automatedScrapingEnabled: true, sheets: { config: { spreadsheetId: '' } },
  };
  const adv = view.renderSettingsChassis({ settings: {}, role: 'admin' }, { settingsSectionId: 'advanced', ...base, settings: {} });
  assert.match(adv, /data-row="cn-prefer-exact"/);
  assert.match(adv.slice(adv.indexOf('data-row="cn-prefer-exact"'), adv.indexOf('data-row="cn-prefer-exact"') + 900), UNREAD);
  const ck = view.renderSettingsChassis({ settings: {}, role: 'admin', collector: { sessions: [], brokenCount: 0 } },
    { settingsSectionId: 'connections-keys', ...base, settings: {} });
  assert.ok(ck.includes('data-panel="cn-schedule"'), 'a writer Mac draws the Schedule panel');
  const sched = ck.slice(ck.indexOf('data-panel="cn-schedule"'));
  assert.match(sched, UNREAD);
  assert.doesNotMatch(sched.slice(0, 2000), /data-action="sn-cap-auto"/);
});

test('the writes refuse to flip a position that was never read', async () => {
  const patches = [];
  globalThis.window = { api: { settings: { patch: async (p) => { patches.push(p); return { success: true }; }, load: async () => ({}) } } };
  try {
    const acts = collector.collectorSectionActions;
    const ctx = { settings: {}, automatedScrapingEnabled: true };
    await acts['sn-cap-auto'](null, ctx, 'click');
    await acts['sn-cap-exact'](null, ctx, 'click');
    await acts['sn-cap-drop'](null, ctx, 'click');
    await acts['sn-cap-artist']({ dataset: { key: 'a1' } }, ctx, 'click');
    assert.deepEqual(patches, [], 'nothing was written from an unread bundle');
  } finally {
    delete globalThis.window;
  }
});

test('retention: a failed read is the unread row, not "Never changed — Forever"', () => {
  const html = data.retentionPanel({ settings: {} }, {});
  assert.match(html, UNREAD);
  assert.doesNotMatch(text(html), /Never changed/);
});

// ── Copy that must be true ───────────────────────────────────────────────────

test('the export sentence names only what the workspace bundle holds', () => {
  const s = data.EXPORT_CONTENTS;
  // 2026-09-25 optimize-16 (unit 1.5 store audit M2): board.json now carries
  // this Mac's Today layout and pins in the export (decision 18), so the
  // sentence says the Today layout TRAVELS; only other window-kept layout
  // (list widths) stays. Replaces the old "no board.json" / "Today board …
  // stays on this Mac" pins, which the shipped board.json made untrue.
  assert.doesNotMatch(s, /board\.json|copied-Facebook/i, 'no file names or internal stores in owner copy');
  assert.match(s, /Journal note and task/);
  assert.match(s, /without passwords, keys or sign-ins/);
  assert.match(s, /Today layout and pins/, 'the Today layout and pins travel in the export (board.json)');
  assert.doesNotMatch(s, /Today (board|layout)[^.]*stays on this Mac/, 'the Today layout is no longer said to stay behind');
  assert.match(s, /list widths, stays on this Mac/, 'other window-kept layout is excluded (Local Storage is not bundled)');
  const wt = fs.readFileSync(path.join(ROOT, 'electron/workspace-transfer.js'), 'utf8');
  assert.match(wt, /'Local Storage',/, 'the exclusion the sentence relies on');
  assert.match(wt, /const BOARD_FILENAME = 'board\.json';/, 'the board file the sentence relies on');
});

test('no user-facing copy points at the retired "Engine & insights" page', () => {
  const src = read('screens/settings/sections/sync.js').replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(src, /Engine (&|&amp;|and) insights/);
  assert.match(src, /see Engine decisions, below\./);
});


test('Connections & keys: the Twitch row names the artist\'s channel', async () => {
  const cv = await import(url('screens/connections/view.js'));
  const vm = { apiVMs: [{ platform: 'twitch', displayName: 'Twitch', authModel: 'twitch', connected: false }] };
  const html = cv.renderConnectionsView(vm, { settings: { hasTwitchClientSecret: false }, accountHandles: { twitch: 'eliasthornemusic' } });
  assert.match(text(html), /Twitch · @eliasthornemusic/);
  const none = cv.renderConnectionsView(vm, { settings: { hasTwitchClientSecret: false }, accountHandles: {} });
  assert.doesNotMatch(text(none), /Twitch ·/);
  const xss = cv.renderConnectionsView(vm, { settings: {}, accountHandles: { twitch: 'a<b>' } });
  assert.doesNotMatch(xss, /a<b>/);
});

test('Connections & keys inside Settings: an unread bundle never draws the keys as "Not set up"', async () => {
  const sec = await import(url('screens/settings/sections/api-connections.js'));
  const vm = { connections: { apiVMs: [{ platform: 'twitch', displayName: 'Twitch', authModel: 'twitch', connected: false }], captureVMs: [] } };
  const failed = sec.renderApiConnectionsSection(vm, { settings: {}, settingsEmbed: true, accountHandles: {} });
  assert.match(failed, /data-row="ck-keys-unread"/);
  assert.match(failed, UNREAD);
  assert.doesNotMatch(text(failed), /Not set up/);
  const read = sec.renderApiConnectionsSection(vm, { settings: { hasTwitchClientSecret: false, x: 1 }, settingsEmbed: true, accountHandles: {} });
  assert.doesNotMatch(read, /ck-keys-unread/);
  assert.match(text(read), /Twitch Not set up/);
  // The standalone Connections route is unchanged.
  assert.doesNotMatch(sec.renderApiConnectionsSection(vm, { settings: {} }), /ck-keys-unread/);
});
