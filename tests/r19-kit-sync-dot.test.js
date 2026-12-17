'use strict';

// tests/r19-kit-sync-dot.test.js — K18, the sync dot (1.9 Plan B, Task 16).
// components/kit/sync-dot.js draws the team sync tone (syncTone in
// adapters/sync-safety-adapter.js) as a shape that tells the tone without
// colour; layout/shell.js draws its syncDot prop with it, inside #acctbtn and
// in the account menu's Status row.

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
let SH;
let SA;
test.before(async () => {
  mod = await import(url('components', 'kit', 'sync-dot.js'));
  SH = await import(url('layout', 'shell.js'));
  SA = await import(url('adapters', 'sync-safety-adapter.js'));
});

test('sync-dot: every declared state has a specimen', () => {
  assert.deepEqual(mod.SPECIMENS.map((s) => s.state).sort(), [...mod.STATES].sort());
});
test('sync-dot: its partial uses only tokens', () => assert.deepEqual(rawValuesIn('13-kit-sync-dot.css'), []));
test('sync-dot: the module is pure', () => assert.deepEqual(importsOutsideKit('components/kit/sync-dot.js'), []));

test('sync-dot: the tones are the ones syncTone returns', () => {
  assert.deepEqual([...mod.SYNC_TONES], ['ok', 'sending', 'held', 'offline', 'bad']);
  assert.deepEqual([...mod.STATES], ['ok', 'sending', 'held', 'offline', 'bad', 'with-count']);
});

test('the five tones produce five different shape classes', () => {
  const shapes = mod.SYNC_TONES.map((tone) => {
    const m = mod.syncDot({ tone, label: 'x' }).match(/kit-sync__mark kit-sync-shape--([\w-]+)/);
    assert.ok(m, `${tone} has a shape class`);
    return m[1];
  });
  assert.equal(new Set(shapes).size, 5, shapes.join(', '));
});

test('a label makes it a named image; no label hides it (the badge inside a named button)', () => {
  const named = mod.syncDot({ tone: 'held', label: 'Team sync: needs a look' });
  assert.match(named, /^<span class="kit-sync kit-sync--held" role="img" aria-label="Team sync: needs a look">/);
  const quiet = mod.syncDot({ tone: 'ok' });
  assert.match(quiet, /^<span class="kit-sync kit-sync--ok" aria-hidden="true">/);
  assert.doesNotMatch(quiet, /role=|aria-label/);
});

test('a count above zero prints beside the dot, capped at 99+, and is in the spoken name', () => {
  assert.doesNotMatch(mod.syncDot({ tone: 'held', count: 0, label: 'x' }), /kit-sync__n/);
  const three = mod.syncDot({ tone: 'held', count: 3, label: 'Team sync: needs a look' });
  assert.match(three, /<span class="kit-sync__n" aria-hidden="true">3<\/span>/);
  assert.match(three, /aria-label="Team sync: needs a look, 3"/);
  assert.match(mod.syncDot({ tone: 'bad', count: 140, label: 'x' }), /kit-sync__n" aria-hidden="true">99\+</);
  assert.doesNotMatch(mod.syncDot({ tone: 'bad', count: 'many', label: 'x' }), /kit-sync__n/);
});

test('an unknown tone throws in the kit; the label is escaped', () => {
  assert.throws(() => mod.syncDot({ tone: 'warn' }), /tone/);
  assert.ok(mod.syncDot({ tone: 'ok', label: '<img src=x>' }).includes('&lt;img'));
});

test('only the bad tone uses red; the dot is calm (no keyframes, no loop); the count is tabular at the 12 px floor', () => {
  const sheet = css('13-kit-sync-dot.css');
  const lines = sheet.split('}').filter((b) => /var\(--bad\b/.test(b));
  assert.ok(lines.length >= 1);
  for (const b of lines) assert.match(b, /kit-sync--bad/, `only the bad tone reads --bad: ${b.trim()}`);
  assert.doesNotMatch(sheet, /@keyframes|animation\s*:|infinite/);
  assert.match(sheet, /\.kit-sync__n\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
  assert.match(sheet, /\.kit-sync__n\s*\{[^}]*font-size:\s*var\(--fs-meta\)/);
});

// ── the shell draws its prop with the kit ───────────────────────────────────
const SHELL_ARGS = {
  workspace: { artists: [{ id: 'a622d8bb', name: 'Elias Thorne', postCount: 1 }], user: { name: 'Alec Marinov', role: 'Admin' } },
  route: 'today', activeArtistId: 'a622d8bb', bodyHtml: '<p>b</p>', themeMode: 'dark', theme: { mode: 'dark' },
  notice: null, activity: null, org: { id: 'o', name: 'Fanmetrics' },
};
const acctBtn = (html) => html.slice(html.indexOf('id="acctbtn"'), html.indexOf('</button>', html.indexOf('id="acctbtn"')));

// R113: a tone is drawn only when it agrees with the state; otherwise the
// state's own tone. The table is the ruling's, row by row.
const AGREE = { ok: ['ok', 'sending'], warn: ['held', 'offline'], bad: ['bad'], paused: ['held'] };
const FALLBACK = { ok: 'ok', warn: 'held', bad: 'bad', paused: 'held' };

test('shell: per state, the tones that agree are drawn and the rest fall back to the state\'s tone (inside #acctbtn, hidden)', () => {
  for (const [state, accepted] of Object.entries(AGREE)) {
    for (const tone of mod.SYNC_TONES) {
      const html = SH.renderShell({ ...SHELL_ARGS, syncDot: { state, tone, label: 'x', detail: '', count: 0 } });
      const want = accepted.includes(tone) ? tone : FALLBACK[state];
      assert.ok(acctBtn(html).includes(`<span class="kit-sync kit-sync--${want}" aria-hidden="true">`), `${state} + ${tone} -> ${want}`);
    }
  }
});

test('shell: a tone with no state is the off guard (no dot), as in 1.8.3', () => {
  for (const tone of mod.SYNC_TONES) {
    assert.ok(!SH.renderShell({ ...SHELL_ARGS, syncDot: { tone, label: 'x', detail: '' } }).includes('kit-sync'), tone);
  }
});

test('shell: the two inputs whose raw tone contradicts the label, through the real syncDotFrom', () => {
  const SENT = new Date().toISOString();
  // ok + an offline reason: "Team sync: working", raw tone offline -> the ok dot.
  for (const reason of ['signed_out', 'not_member']) {
    const d = SA.syncDotFrom({ sync: { state: 'ok', direction: 'receive', reason, lastReceivedAt: SENT } });
    assert.equal(d.state, 'ok'); assert.equal(d.label, 'Team sync: working'); assert.equal(d.tone, 'offline');
    const html = SH.renderShell({ ...SHELL_ARGS, syncDot: d });
    assert.ok(acctBtn(html).includes('kit-sync--ok'), reason);
    assert.ok(!acctBtn(html).includes('kit-sync--offline'), reason);
  }
  // bad + relay_offline: "Team sync: not working", raw tone offline -> the red dot.
  const bad = SA.syncDotFrom({ sync: { state: 'bad', direction: 'send', reason: 'relay_offline', lastSentAt: SENT } });
  assert.equal(bad.state, 'bad'); assert.equal(bad.label, 'Team sync: not working'); assert.equal(bad.tone, 'offline');
  const html = SH.renderShell({ ...SHELL_ARGS, accountMenuOpen: true, syncDot: bad });
  assert.ok(acctBtn(html).includes('kit-sync--bad'));
  const row = html.slice(html.indexOf('class="acct-safety"'), html.indexOf('Open Status'));
  assert.ok(row.includes('kit-sync--bad') && !row.includes('kit-sync--offline'));
});

test('shell: for every sync input the adapter can be given, the dot drawn never disagrees with its label', () => {
  const SENT = new Date().toISOString();
  const states = ['ok', 'warn', 'bad', 'unknown', 'not_set_up'];
  const reasons = [null, 'relay_offline', 'signed_out', 'not_member', 'publish_error', 'waiting_first', 'never_published'];
  const drift = { ok: true, partitions: [{ partition: 'artist:a1', agree: false, verdict: 'count_drift' }] };
  const flagsSet = [null, { ok: true, paused: { code: 'E_SYNC_APP_TOO_OLD' } }, { ok: true, team: { thisMacBehind: true } }];
  let n = 0;
  for (const st of states) for (const reason of reasons) for (const direction of ['send', 'receive'])
    for (const pendingCount of [0, 3]) for (const crosscheck of [null, drift]) for (const flags of flagsSet) {
      const d = SA.syncDotFrom({ sync: { state: st, reason, direction, pendingCount, lastSentAt: SENT, lastReceivedAt: SENT }, crosscheck, flags });
      const html = acctBtn(SH.renderShell({ ...SHELL_ARGS, syncDot: d }));
      const m = html.match(/kit-sync--(\w+)/);
      if (d.state === 'off') { assert.equal(m, null); continue; }
      n += 1;
      const drawn = m && m[1];
      const where = `${st}/${reason}/${direction}/${pendingCount}/${!!crosscheck}/${flags && Object.keys(flags).join('+')}: ${d.state} "${d.label}" drew ${drawn}`;
      assert.ok(AGREE[d.state].includes(drawn), where);
      if (d.state === 'ok') assert.ok(!['offline', 'held', 'bad'].includes(drawn), where);
      if (d.state === 'bad') assert.equal(drawn, 'bad', where);
    }
  assert.ok(n > 100, `checked ${n} drawn dots`);
});

test('shell: an old caller that passes only `state` still draws (ok, warn, bad, paused), and off draws nothing', () => {
  const want = { ok: 'ok', warn: 'held', bad: 'bad', paused: 'held' };
  for (const [state, tone] of Object.entries(want)) {
    const html = SH.renderShell({ ...SHELL_ARGS, syncDot: { state, label: 'x', detail: '' } });
    assert.ok(acctBtn(html).includes(`kit-sync--${tone}`), `${state} -> ${tone}`);
  }
  assert.ok(!SH.renderShell({ ...SHELL_ARGS, syncDot: { state: 'off', tone: 'offline', label: 'x', detail: '' } }).includes('kit-sync'));
  assert.ok(!SH.renderShell({ ...SHELL_ARGS, syncDot: { state: 'nonsense', label: 'x' } }).includes('kit-sync'));
  // A bad tone value from a caller never throws on a live screen: the state decides.
  assert.ok(acctBtn(SH.renderShell({ ...SHELL_ARGS, syncDot: { state: 'bad', tone: 'weird', label: 'x' } })).includes('kit-sync--bad'));
});

test('shell: the account menu row draws the kit dot with the count', () => {
  const html = SH.renderShell({ ...SHELL_ARGS, accountMenuOpen: true, syncDot: { state: 'bad', tone: 'bad', label: 'Team sync: not working', detail: '2 cards on Status explain what to do', count: 2 } });
  const row = html.slice(html.indexOf('class="acct-safety"'), html.indexOf('Open Status'));
  assert.match(row, /<span class="kit-sync kit-sync--bad" aria-hidden="true"><span class="kit-sync__mark kit-sync-shape--[\w-]+"><\/span><span class="kit-sync__n" aria-hidden="true">2<\/span><\/span>/);
});

test('shell: what the live dot draws for each of the five tones agrees with syncTone', () => {
  const SENT = new Date().toISOString();
  const cases = {
    ok: { sync: { state: 'ok', direction: 'receive', lastReceivedAt: SENT } },
    sending: { sync: { state: 'ok', direction: 'send', lastSentAt: SENT, pendingCount: 3 } },
    held: { sync: { state: 'ok', direction: 'receive', lastReceivedAt: SENT }, crosscheck: { ok: true, partitions: [{ partition: 'artist:a1', agree: false, verdict: 'count_drift' }] } },
    offline: { sync: { state: 'warn', direction: 'receive', reason: 'relay_offline' } },
    bad: { sync: { state: 'bad', direction: 'send', reason: 'publish_error', lastSentAt: SENT } },
  };
  for (const [tone, input] of Object.entries(cases)) {
    const dot = SA.syncDotFrom(input);
    assert.equal(dot.tone, tone);
    const html = SH.renderShell({ ...SHELL_ARGS, syncDot: dot });
    assert.ok(acctBtn(html).includes(`kit-sync--${tone}`), tone);
  }
});

test('shell: the old .tb-sync-dot rules are gone, and nothing draws the class', () => {
  assert.doesNotMatch(css('21-status-safety.css'), /tb-sync-dot/);
  assert.doesNotMatch(fs.readFileSync(path.join(SOCIAL, 'layout', 'shell.js'), 'utf8'), /tb-sync-dot/);
});
