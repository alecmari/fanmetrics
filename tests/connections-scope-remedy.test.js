'use strict';

// Breakdown 0.3 steps 6-7 — surfacing `tt_scope_required` to the user and giving
// them the one action that fixes it.
//
// The distinction under test: a REVOKED token and a NEVER-GRANTED scope both
// arrive as a 401/403, but they are different problems. Before this, a scope
// denial fell through to the generic `tt_api_error` and the row said nothing
// actionable. The typed code now maps to "Re-authorize to grant new
// permissions" and a delegated re-authorize button.
//
// Structure under test is the CLAUDE.md layering: the words and the decision
// live in renderer/social/adapters/**, the view only renders a view model and
// dispatches delegated data-action events.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..');
const ADAPTER = path.join(REPO_ROOT, 'renderer', 'social', 'adapters', 'connection-error-adapter.js');
const VIEW = path.join(REPO_ROOT, 'renderer', 'social', 'screens', 'connections', 'view.js');
const HANDLERS = path.join(REPO_ROOT, 'renderer', 'social', 'screens', 'connections', 'handlers.js');
const CSS = path.join(REPO_ROOT, 'renderer', 'social', 'styles', '20-connections.css');

// ─────────────────────────────────────────────────────────────────────────────
// Adapter behaviour
// ─────────────────────────────────────────────────────────────────────────────

let adapter;
test.before(async () => {
  adapter = await import(`file://${ADAPTER}`);
});

test('tt_scope_required maps to the specified copy and a re-authorize action', () => {
  const vm = adapter.deriveConnectionErrorVM('tt_scope_required', 'tiktok');
  assert.ok(vm, 'a scope denial must produce a view model');
  assert.strictEqual(vm.detail, 'Re-authorize to grant new permissions.',
    'the copy is specified by breakdown 0.3 step 6');
  assert.strictEqual(vm.action, 'connections-tiktok-oauth-start',
    'TikTok re-authorizes through its OWN OAuth flow — connections:connect returns a sentinel and does nothing');
  assert.ok(vm.actionLabel, 'an action must be labelled');
  assert.strictEqual(vm.tone, 'warn', 'it needs attention, but it is not a hard failure');
});

test('a scope problem and a revoked token are DIFFERENT states', () => {
  const scope = adapter.deriveConnectionErrorVM('tt_scope_required', 'tiktok');
  const revoked = adapter.deriveConnectionErrorVM('tt_auth_required', 'tiktok');
  assert.ok(scope && revoked);
  assert.notStrictEqual(scope.label, revoked.label, 'they must not read identically');
  assert.notStrictEqual(scope.detail, revoked.detail);
  // Collapsing them is the regression this whole unit exists to prevent.
  assert.match(scope.detail, /permission/i, 'a scope problem is about permissions');
  assert.match(revoked.detail, /revoked|expired/i, 'a revoked token is about the credential');
});

test('an unknown or absent code produces NO invented copy', () => {
  for (const input of [null, undefined, '', '   ', 'tt_api_error', 'something_new', 'ENOTFOUND']) {
    assert.strictEqual(
      adapter.deriveConnectionErrorVM(input, 'tiktok'), null,
      `must not invent an explanation for ${JSON.stringify(input)}`,
    );
  }
  // A wrong explanation is worse than none — the row falls back to its ordinary
  // connected/expired state.
});

test('a known code embedded in free text is still recognised', () => {
  // lastError has historically carried provider text as well as a bare code.
  const vm = adapter.deriveConnectionErrorVM('Request failed: tt_scope_required (log_id 42)', 'tiktok');
  assert.ok(vm);
  assert.strictEqual(vm.code, 'tt_scope_required');
});

test('a longer code is not shadowed by a shorter one it contains', () => {
  // Ordering guard: matching must prefer the most specific code.
  const vm = adapter.deriveConnectionErrorVM('tt_token_temporarily_unavailable', 'tiktok');
  assert.strictEqual(vm.code, 'tt_token_temporarily_unavailable');
  assert.strictEqual(vm.action, '', 'a transient failure must NOT tell the user to press a button');
});

test('connectionNeedsUserAction is true only when there is something to press', () => {
  assert.strictEqual(adapter.connectionNeedsUserAction('tt_scope_required', 'tiktok'), true);
  assert.strictEqual(adapter.connectionNeedsUserAction('tt_auth_required', 'tiktok'), true);
  assert.strictEqual(adapter.connectionNeedsUserAction('tt_token_temporarily_unavailable', 'tiktok'), false);
  assert.strictEqual(adapter.connectionNeedsUserAction('tt_not_configured', 'tiktok'), false);
  assert.strictEqual(adapter.connectionNeedsUserAction(null, 'tiktok'), false);
});

// ─────────────────────────────────────────────────────────────────────────────
// The signal that actually fires (review finding, terra 2026-07-30 P1)
//
// The first version of this unit keyed only off `lastError`. That field is
// never populated for TikTok — `_tiktokStatusForOpenId` builds its DTO from
// {connected, expiresAt, scopes} — so the remedy could not appear in normal
// operation and the whole unit was dead code. The DTO DOES carry the granted
// scopes, which is a better signal anyway: it is knowable the moment the row
// renders, rather than only after a collection has failed.
// ─────────────────────────────────────────────────────────────────────────────

test('a connection missing a required scope shows the remedy WITHOUT any lastError', () => {
  // The real case: authorized before user.info.stats was requested.
  const vm = adapter.deriveConnectionRemedyVM({
    platform: 'tiktok',
    connected: true,
    scopes: ['user.info.basic', 'video.list'],
    lastError: null,
  });
  assert.ok(vm, 'a missing scope must surface with no error present');
  assert.strictEqual(vm.code, 'scope_missing');
  assert.strictEqual(vm.detail, 'Re-authorize to grant new permissions.');
  assert.strictEqual(vm.action, 'connections-tiktok-oauth-start');
});

test('a fully-scoped connection shows nothing', () => {
  const vm = adapter.deriveConnectionRemedyVM({
    platform: 'tiktok',
    connected: true,
    scopes: ['user.info.basic', 'user.info.stats', 'video.list'],
    lastError: null,
  });
  assert.strictEqual(vm, null, 'a healthy row must render exactly as before');
});

test('a linked account (tiktok_2) is treated as the same connector', () => {
  const vm = adapter.deriveConnectionRemedyVM({
    platform: 'tiktok_2', connected: true, scopes: ['user.info.basic'], lastError: null,
  });
  assert.ok(vm, 'a suffixed platform key must resolve to its base connector');
  assert.strictEqual(vm.action, 'connections-tiktok-oauth-start');
});

test('an unknown scope list does NOT cry wolf', () => {
  // Empty/absent scopes mean "we do not know", not "nothing granted". Claiming
  // a permission problem there would flag every connector that reports none.
  for (const scopes of [[], null, undefined]) {
    assert.deepEqual(adapter.missingScopesFor('tiktok', scopes), []);
    assert.strictEqual(
      adapter.deriveConnectionRemedyVM({ platform: 'tiktok', connected: true, scopes, lastError: null }),
      null,
    );
  }
  // And a platform with no declared requirements is never flagged.
  assert.deepEqual(adapter.missingScopesFor('spotify', ['anything']), []);
});

test('a disconnected row never shows a remedy', () => {
  const vm = adapter.deriveConnectionRemedyVM({
    platform: 'tiktok', connected: false, scopes: ['user.info.basic'], lastError: 'tt_scope_required',
  });
  assert.strictEqual(vm, null, '"Not connected" already says it — do not stack a second message');
});

test('a platform with no known re-authorization entry point gets NO button', () => {
  // Shipping a button that dispatches an action nothing handles looks like a
  // fix, reports nothing, and changes nothing. An explanation without a button
  // is honest; a dead button is not.
  const vm = adapter.deriveConnectionErrorVM('tt_scope_required', 'some_other_platform');
  assert.ok(vm, 'the explanation still renders');
  assert.strictEqual(vm.action, '', 'but no action is offered');
  assert.strictEqual(vm.actionLabel, '');
});

test('no view model ever ships the internal action placeholder', () => {
  const inputs = [
    ['tt_scope_required', 'tiktok'], ['tt_auth_required', 'tiktok'],
    ['tt_scope_required', 'unknown'], ['tt_auth_required', ''],
  ];
  for (const [code, platform] of inputs) {
    const vm = adapter.deriveConnectionErrorVM(code, platform);
    assert.ok(vm);
    assert.ok(!String(vm.action).startsWith('__'), `placeholder leaked for ${code}/${platform}`);
  }
});

test('the renderer scope list matches the one the backend requests', () => {
  // The renderer cannot import from electron/**, so REQUIRED_SCOPES is a
  // deliberate copy of TT_REQUIRED_SCOPES. Assert they stay in step instead of
  // trusting a comment — a scope added on one side only would mean the UI and
  // the OAuth request disagree about what "fully authorized" means.
  const oauthSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'electron', 'tiktok', 'oauth.js'), 'utf8',
  );
  const declared = /const TT_REQUIRED_SCOPES = Object\.freeze\(\[([^\]]*)\]\)/.exec(oauthSrc);
  assert.ok(declared, 'TT_REQUIRED_SCOPES must exist in electron/tiktok/oauth.js');
  const backend = declared[1].match(/'([^']+)'/g).map((s) => s.replace(/'/g, '')).sort();
  // Every backend-required scope must be one the renderer also checks for.
  const missingOnAll = adapter.missingScopesFor('tiktok', ['nothing-matches']);
  assert.deepEqual(missingOnAll.slice().sort(), backend,
    'renderer REQUIRED_SCOPES and backend TT_REQUIRED_SCOPES have diverged');
});

// ─────────────────────────────────────────────────────────────────────────────
// Layering and wiring — the CLAUDE.md rules this unit had to obey
// ─────────────────────────────────────────────────────────────────────────────

test('the words live in the adapter, never hardcoded in the view', () => {
  const view = fs.readFileSync(VIEW, 'utf8');
  assert.ok(
    !view.includes('Re-authorize to grant new permissions'),
    'copy must come from the adapter — a view that hardcodes it has taken over shaping',
  );
  assert.ok(
    view.includes("from '../../adapters/connection-error-adapter.js'"),
    'the view must consume the adapter',
  );
});

// Extract exactly ONE top-level function body. An earlier version of this file
// sliced from `function _remedyLine` to `function _renderRow` — ~900 lines apart
// — so the "no inline handler" assertion was scanning most of the view and
// passing for the wrong reason. Bound it to the function's own closing brace.
function _fnBody(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start > -1, `function ${name} must exist`);
  const end = src.indexOf('\n}\n', start);
  assert.ok(end > start, `function ${name} must be a top-level declaration`);
  const body = src.slice(start, end + 2);
  assert.ok(body.length < 3000, `extraction ran away: got ${body.length} chars for ${name}`);
  return body;
}

test('the remedy action is a delegated data-action, never an inline handler', () => {
  const remedy = _fnBody(fs.readFileSync(VIEW, 'utf8'), '_remedyLine');
  assert.ok(remedy.includes('data-action='), 'the button must dispatch a delegated action');
  assert.ok(!/\bon(click|input|change|submit|load|error|mouse[a-z]+|key[a-z]+)\s*=/i.test(remedy),
    'no inline on* handler may appear');
});

test('every value the remedy row injects into HTML is escaped', () => {
  const remedy = _fnBody(fs.readFileSync(VIEW, 'utf8'), '_remedyLine');
  // Only look at the template literals — the parts that actually become HTML.
  const templates = remedy.match(/`[^`]*`/g) || [];
  assert.ok(templates.length > 0, 'the remedy row must build HTML from template literals');
  const unescaped = [];
  for (const tpl of templates) {
    for (const interp of tpl.match(/\$\{[^}]*\}/g) || []) {
      // `${detail}` and `${button}` are pre-built HTML fragments from this same
      // function, each of which is itself checked below.
      if (/^\$\{\s*(detail|button)\s*\}$/.test(interp)) continue;
      if (!interp.includes('escapeHtml')) unescaped.push(interp);
    }
  }
  assert.deepEqual(unescaped, [], `unescaped interpolation(s) reaching HTML: ${unescaped.join(', ')}`);

  // And prove the escaping is real, not just present: every attacker-reachable
  // field is a value the adapter chose from a frozen table, EXCEPT the platform
  // and accountId, which come from the DTO.
  for (const field of ['vm.platform', 'vm.accountId']) {
    assert.ok(
      remedy.includes(`escapeHtml(${field})`),
      `${field} comes from data and must be escaped`,
    );
  }
});

test('the view boundary carries a REDESIGN-SEAM marker', () => {
  const view = fs.readFileSync(VIEW, 'utf8');
  assert.ok(/REDESIGN-SEAM: connection-remedy/.test(view),
    'the Design Continuity rule requires a seam marker at a provisional surface');
  const css = fs.readFileSync(CSS, 'utf8');
  assert.ok(/REDESIGN-SEAM: connection-remedy/.test(css), 'and at its styling boundary');
});

test('the styling introduces no hardcoded colors', () => {
  const css = fs.readFileSync(CSS, 'utf8');
  const start = css.indexOf('.conn-row-remedy {');
  const block = css.slice(start, css.indexOf('/* ── Action column'));
  assert.ok(start > -1, 'the remedy block must exist');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), 'zero hardcoded hex — tokens only');
  assert.ok(!/\brgb\(|\bhsl\(/.test(block), 'no literal color functions either');
});
