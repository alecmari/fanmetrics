'use strict';

// Area (b): the MISSING third leg of the IPC mirror triangle.
//
// Two sibling tests already pin two of the three edges:
//   - tests/preload-channels-mirror.test.js        contract  <-> preload  (channel strings)
//   - tests/ipc-contract-handler-coverage.test.js  contract  <-> handlers (ipcMain.handle)
//
// What neither covers: every method the RENDERER actually reaches for on
// window.api.* must (1) be a real method the preload exposed under
// contextBridge.exposeInMainWorld('api', {...}) AND (2) ultimately route to a
// declared ipc-contract channel. If the renderer calls window.api.foo.bar()
// and the preload never defined foo.bar, the call is `undefined` at runtime
// and blows up only when that code path executes in production — never at CI.
//
// This test closes that gap statically (no Electron, no jsdom):
//   1. Parse electron/preload.js and build the set of exposed api method
//      paths under exposeInMainWorld('api', {...}) — including nested
//      namespaces (e.g. creative.model.status, v2.dashboard.load).
//   2. Grep renderer/social/**/*.js for window.api.<path>( call sites, plus
//      the indirected platform-namespace pattern (a local `api` bound to
//      window.api.instagram|facebook|tiktok via a platformApi() helper).
//   3. Assert every distinct renderer api call path is backed by a preload
//      method whose path resolves to a contract-declared channel.
//
// Hand-curated, robust extraction with obvious failure messages — matches the
// extraction/assertion style of the two sibling tests above.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { CHANNELS } = require('../electron/ipc-contract');

const REPO_ROOT = path.resolve(__dirname, '..');
const PRELOAD_PATH = path.join(REPO_ROOT, 'electron', 'preload.js');
const RENDERER_ROOT = path.join(REPO_ROOT, 'renderer', 'social');

// ---------------------------------------------------------------------------
// fs walk (same shape as ipc-contract-handler-coverage.test.js::_walkJs)
// ---------------------------------------------------------------------------
function _walkJs(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) _walkJs(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Build the preload-exposed api path set.
//
// We slice out the object literal passed to
// contextBridge.exposeInMainWorld('api', { ... }) and walk it with a
// brace-depth tracker, recording the dotted path of every `key:` declaration.
// A path is treated as a callable LEAF when its value is not itself an object
// literal (i.e. the char after the colon is not `{`). Object-literal values
// are namespaces we descend into. This yields leaves like:
//   store.getCorruptWarnings, scrape.refresh, creative.model.status, v2.dashboard.load
// ---------------------------------------------------------------------------
function _extractPreloadApiPaths(src) {
  const marker = "contextBridge.exposeInMainWorld('api',";
  const start = src.indexOf(marker);
  assert.notStrictEqual(start, -1, 'could not find exposeInMainWorld(\'api\', ...) in preload.js');

  // Find the opening brace of the api object literal after the marker.
  let i = src.indexOf('{', start);
  assert.notStrictEqual(i, -1, 'could not find api object literal opening brace');

  const leaves = new Set();
  const stack = []; // current namespace path
  // depthAtNamespace[d] === true means the object opened at brace depth d is a
  // namespace we pushed a name for and must pop when it closes.
  const pushedAtDepth = [];

  let depth = 0;
  const n = src.length;
  // We start positioned ON the opening brace of the api object (depth becomes 1).
  while (i < n) {
    const ch = src[i];

    // Skip line comments.
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    // Skip block comments.
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    // Skip strings (single, double, template) so braces/keys inside them
    // (e.g. invoke('post:refresh', ...)) never confuse the walker.
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }

    if (ch === '{') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}') {
      // If we pushed a namespace name for the object closing at this depth, pop it.
      if (pushedAtDepth[depth]) {
        stack.pop();
        pushedAtDepth[depth] = false;
      }
      depth--;
      i++;
      if (depth === 0) break; // closed the api object literal
      continue;
    }

    // Candidate key: an identifier directly followed (after ws) by a colon.
    // Only treat as a key when it sits at the immediate property position,
    // i.e. the previous non-ws/non-comment significant char was `{` or `,`.
    if (/[A-Za-z_$]/.test(ch)) {
      // Read identifier.
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const ident = src.slice(i, j);
      // Skip whitespace after identifier.
      let k = j;
      while (k < n && /\s/.test(src[k])) k++;
      if (src[k] === ':') {
        // It's a property key. Determine if value is an object literal.
        let v = k + 1;
        while (v < n && /\s/.test(src[v])) v++;
        // Skip a comment between colon and value.
        while (src[v] === '/' && (src[v + 1] === '/' || src[v + 1] === '*')) {
          if (src[v + 1] === '/') {
            const nl = src.indexOf('\n', v);
            v = nl === -1 ? n : nl + 1;
          } else {
            const end = src.indexOf('*/', v + 2);
            v = end === -1 ? n : end + 2;
          }
          while (v < n && /\s/.test(src[v])) v++;
        }
        const fullPath = [...stack, ident].join('.');
        if (src[v] === '{') {
          // Namespace object — descend. Mark that its closing brace (at
          // depth+1, the depth it will open at) should pop this name.
          stack.push(ident);
          pushedAtDepth[depth + 1] = true;
          // Advance to just before the brace so the `{` handler increments depth.
          i = v;
          continue;
        }
        // Callable leaf (arrow fn / expression value).
        leaves.add(fullPath);
        i = k + 1;
        continue;
      }
      // Not a key (e.g. an identifier inside an arrow body) — advance past it.
      i = j;
      continue;
    }

    i++;
  }

  return leaves;
}

// ---------------------------------------------------------------------------
// 2. Collect renderer window.api.* call paths.
//
// Direct form:    window.api.<a>.<b>...(
// Indirected form: a local `api` bound to a platform namespace, e.g.
//                  const api = platformApiFor(base);  // -> window.api.instagram|facebook|tiktok
//                  api.login(...) / api.checkSession(...) / api.logout(...)
// We detect files that establish such a binding (helper returns
// window.api.instagram/facebook/tiktok) and resolve their bare `api.<m>(` calls
// against ALL THREE platform namespaces (the helper picks one at runtime, but
// every branch must back the method for the call to be safe).
// ---------------------------------------------------------------------------
const PLATFORM_NAMESPACES = ['instagram', 'facebook', 'tiktok'];

function _collectRendererCalls() {
  // Map<callPath, sourceLocation> so a failure can name where the orphan lives.
  const calls = new Map();
  const record = (p, loc) => { if (!calls.has(p)) calls.set(p, loc); };

  // window.api.<dotted.path>(   — captures the dotted path after window.api.
  const directRe = /\bwindow\.api\.([A-Za-z_$][A-Za-z0-9_$.]*?)\s*\(/g;

  // A local `const api = <helper>(...)` where the helper body returns
  // window.api.instagram/facebook/tiktok. We detect the binding by the
  // presence of platform-namespace returns in the same file AND a
  // `const api = ...(` assignment, then resolve bare `api.<method>(` calls.
  const platformBindRe = /\bconst\s+api\s*=\s*[A-Za-z_$][A-Za-z0-9_$]*\s*\(/;
  const bareApiCallRe = /(?<![.\w$])api\.([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;

  for (const file of _walkJs(RENDERER_ROOT)) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);

    let m;
    while ((m = directRe.exec(src)) !== null) {
      // Strip a trailing dot if the regex over-captured (defensive).
      const p = m[1].replace(/\.$/, '');
      record(p, rel);
    }

    // Indirected platform pattern: only when the file both binds a local `api`
    // and elsewhere returns a platform namespace from window.api.
    const bindsLocalApi = platformBindRe.test(src);
    const returnsPlatformNs = PLATFORM_NAMESPACES.some((ns) =>
      src.includes(`window.api.${ns}`),
    );
    if (bindsLocalApi && returnsPlatformNs) {
      let b;
      while ((b = bareApiCallRe.exec(src)) !== null) {
        const method = b[1];
        for (const ns of PLATFORM_NAMESPACES) {
          record(`${ns}.${method}`, `${rel} (platform-indirected)`);
        }
      }
    }
  }

  return calls;
}

// ---------------------------------------------------------------------------
// 3. Resolve a preload leaf path to its contract channel string (best-effort).
//
// We map the preload's invoke target back to the contract by reading the
// invoke('<channel>') or invoke(C.NS.KEY) argument that follows the leaf's
// definition. For the contract<->channel leg we rely on the sibling tests; here
// we only need to assert the channel set the renderer transitively reaches is
// declared. We build the declared-channel set from CHANNELS for that check.
// ---------------------------------------------------------------------------
function _declaredChannels() {
  const out = new Set();
  for (const [, group] of Object.entries(CHANNELS)) {
    for (const [, v] of Object.entries(group)) out.add(v);
  }
  return out;
}

// =====================================================================
// Tests
// =====================================================================

test('preload api object parses into a non-trivial set of method paths', () => {
  const src = fs.readFileSync(PRELOAD_PATH, 'utf8');
  const paths = _extractPreloadApiPaths(src);
  // Sanity floor: the surface has dozens of methods; a parse regression that
  // silently yields an empty/tiny set would make the main assertion vacuous.
  assert.ok(paths.size > 40, `expected >40 preload api paths, got ${paths.size}`);

  // Spot-check representative leaves at every nesting depth.
  for (const expected of [
    // The legacy top-level flat shim was removed 2026-08-31 (all 68 entries were
    // caller-less); these two now spot-check their namespaced equivalents.
    'store.getCorruptWarnings',
    'shell.openExternal',
    'scrape.refresh',          // 1-level namespace (scrape.run removed — no renderer caller)
    'accounts.list',
    'v2.dashboard.load',       // 2-level namespace (v2.calendar.load removed, P6-Z — no renderer caller)
    'creative.model.status',   // 2-level namespace
    'insights.getAnomalies',   // ai.* removed 2026-08-31 (LLM); this survived it
    'instagram.login',
    'workspaceTransfer.export',
  ]) {
    assert.ok(paths.has(expected), `preload parse missed expected leaf: ${expected}`);
  }

  // The parser must NOT mistake a channel-string fragment for a method path.
  assert.ok(!paths.has('post'), 'parser leaked a string-literal fragment as a path');
});

test('renderer call-site scan finds the known window.api.* surface', () => {
  const calls = _collectRendererCalls();
  assert.ok(calls.size > 20, `expected >20 distinct renderer api calls, got ${calls.size}`);

  // Spot-check a direct call and a platform-indirected call are both captured.
  assert.ok(calls.has('v2.workspace.load'), 'missed direct window.api.v2.workspace.load call');
  assert.ok(calls.has('instagram.login'), 'missed platform-indirected api.login -> instagram.login');
  assert.ok(calls.has('facebook.login'), 'missed platform-indirected api.login -> facebook.login');
  assert.ok(calls.has('tiktok.checkSession'), 'missed platform-indirected api.checkSession -> tiktok.checkSession');
});

test('every renderer window.api.* call maps to a preload-exposed method', () => {
  const preloadPaths = _extractPreloadApiPaths(fs.readFileSync(PRELOAD_PATH, 'utf8'));
  const calls = _collectRendererCalls();

  const orphans = [];
  for (const [p, loc] of calls) {
    if (!preloadPaths.has(p)) orphans.push(`${p}   (called from ${loc})`);
  }
  orphans.sort();

  assert.deepStrictEqual(
    orphans,
    [],
    `\n\n❌ Renderer window.api.* calls with NO preload backing:\n` +
    `   ${orphans.join('\n   ')}\n\n` +
    `   These resolve to undefined at runtime and throw only when the code path\n` +
    `   executes in production. Either add the method to the matching namespace\n` +
    `   in electron/preload.js (and the channel to electron/ipc-contract.js), or\n` +
    `   fix the renderer call site.\n`,
  );
});

test('every preload-exposed invoke method routes to a contract-declared channel', () => {
  // Closing the loop to the contract: for every preload leaf that wraps an
  // ipcRenderer.invoke(...), the channel it invokes must be declared in the
  // contract. We scan the preload source for invoke('<channel>') and
  // invoke(C.NS.KEY) usages and assert each resolves to a declared channel.
  const src = fs.readFileSync(PRELOAD_PATH, 'utf8');
  const declared = _declaredChannels();

  // Resolve the local C table's NS.KEY -> string by reading the literal C
  // definition in preload (it is a hand-duplicated mirror of the contract).
  const cTable = {};
  const cBlockRe = /([A-Z][A-Z0-9_]*):\s*Object\.freeze\(\{([\s\S]*?)\}\)/g;
  let block;
  while ((block = cBlockRe.exec(src)) !== null) {
    const ns = block[1];
    const body = block[2];
    cTable[ns] = {};
    const kvRe = /([A-Z][A-Z0-9_]*):\s*'([^']+)'/g;
    let kv;
    while ((kv = kvRe.exec(body)) !== null) cTable[ns][kv[1]] = kv[2];
  }

  const invoked = new Set();
  // String-literal channels: invoke('namespace:action', ...)
  const litRe = /ipcRenderer\.invoke\(\s*'([a-z][a-z0-9:_-]+)'/gi;
  let m;
  while ((m = litRe.exec(src)) !== null) invoked.add(m[1]);
  // Table channels: invoke(C.NS.KEY, ...)
  const tblRe = /ipcRenderer\.invoke\(\s*C\.([A-Z][A-Z0-9_]*)\.([A-Z][A-Z0-9_]*)/g;
  while ((m = tblRe.exec(src)) !== null) {
    const v = cTable[m[1]] && cTable[m[1]][m[2]];
    if (v) invoked.add(v);
    else assert.fail(`preload invokes C.${m[1]}.${m[2]} but C table has no such entry`);
  }

  assert.ok(invoked.size > 30, `expected >30 invoked channels in preload, got ${invoked.size}`);

  const undeclared = [...invoked].filter((c) => !declared.has(c)).sort();
  assert.deepStrictEqual(
    undeclared,
    [],
    `\n\n❌ Preload invokes channels not declared in electron/ipc-contract.js:\n` +
    `   ${undeclared.join(', ')}\n\n` +
    `   The contract is the single source of truth — add the channel there.\n`,
  );
});
