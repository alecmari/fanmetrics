'use strict';

// MECHANICAL derivation of every relay-touching call site in
// electron/team/controller.js, straight from the code's own AST.
//
// Why this exists (round-2 review F3). Round 1 enumerated the relay-touching
// throw sites BY HAND and published a table of twelve. The hand count missed
// four — `ownerCreateInvite`, both `ownerListPendingJoins` calls, and
// `ownerApproveJoin` — which sat outside every classification path, so a relay
// refusal escaped as a plain Error and the IPC envelope reported a null code
// (`team_internal_error`, "Something went wrong talking to the team relay").
// A hand-maintained inventory is exactly the artifact that goes stale the first
// time someone adds a call site, and it fails silently when it does.
//
// So the inventory is derived, not written: this module parses the controller
// and ACCOUNTS FOR every appearance of a Supabase/relay client in it. Each
// appearance must be consumed by a pattern this derivation recognizes; a call
// through a client is emitted as a site and classified ROUTED / SANCTIONED /
// SWALLOWED / UNROUTED by its lexical position, and anything else is reported as
// ALIAS_ESCAPE. tests/team-relay-routing-tripwire.test.js fails on either an
// UNROUTED site or an ALIAS_ESCAPE.
//
// acorn is already in the tree (an eslint dependency); the parse is read-only
// and touches no runtime path.
//
// ── WHAT THIS GUARANTEE IS, HONESTLY (S2-P4-F1) ─────────────────────────────
//
// BEST-EFFORT WITH ENUMERATED LIMITS. This is a static derivation over one
// parse of the files it is handed, and three review rounds each found a new
// instance in the same two seams, so the claim is scoped rather than absolute:
//
//   IN SCOPE   every appearance of a relay client in an INVENTORIED file is
//              accounted for, and every assignment whose left-hand root is
//              `module`/`exports` is either resolved or reported — with ONE
//              exclusion, stated positively rather than by spelling: a
//              `module`-rooted chain is out of scope only when its first
//              segment off the root is STATICALLY KNOWN and is not 'exports'
//              (`module.id`, `module.paths[0]`, `module.filename`), which is
//              provably not the export surface. A first segment that is
//              'exports' OR not statically known (`module[k].mint = …`) stays
//              in scope and reaches a finding. Both defaults are ESCAPE, so a
//              form nobody anticipated is loud, not silent.
//   NOT COVERED (known, enumerated):
//     • files outside the inventory — nothing is ever inherited from a module
//       this derivation has not read (it reports rather than assumes);
//     • export surfaces built by API rather than assignment
//       (`Object.defineProperty(exports, …)`, `Object.assign(module.exports, …)`
//       as a statement) — these are not AssignmentExpressions and are not seen;
//     • anything decided at RUNTIME: `require` of a computed specifier, a
//       surface mutated after load, `eval`, a native binding;
//     • ESM (`import`/`export`) — this repo's main process is CommonJS.
//
// A form in the NOT COVERED list is a gap in the DERIVATION, not a sanctioned
// exemption: adding one to the controller or to cloud-session.js would make this
// guard quieter than it looks, and the honest fix is to extend the derivation
// rather than to read its silence as a pass.

const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CONTROLLER_PATH = path.resolve(REPO_ROOT, 'electron', 'team', 'controller.js');
const CLOUD_SESSION_PATH = path.resolve(REPO_ROOT, 'electron', 'cloud', 'cloud-session.js');

// Modules whose exports ARE relay operations: every function they export takes a
// signed-in supabase/relay client and performs a network op with it.
//
// FU-SY-4 DELETED all four of these modules along with the legacy device-mesh
// engine, so the real controller requires none of them and `derived.relayHelpers`
// is empty. The list is deliberately KEPT rather than emptied: it is the tripwire
// for their return. If any of these paths is required by the controller again,
// every export is recognized as a relay op and must be routed or sanctioned, and
// tests/team-relay-routing-tripwire.test.js fails on the now-empty inventory.
const RELAY_HELPER_MODULES = Object.freeze(['./join', './org-bootstrap', './revoke', './snapshot-sync']);

// Local identifiers that hold a Supabase client or a relay client. Any call made
// through one of these is a relay op — `.auth.*`, `.from(...)`, `.rpc(...)`,
// `.functions.*`, `.storage.*`, and the relay client's own verbs alike.
//
// This is the SEED set, not the whole set: `_resolveClientNames` grows it over
// the aliasing forms the derivation can FOLLOW. Every other appearance of a
// client is condemned rather than followed — see the ACCOUNTING note below.
// `legacyTransport` joins the seed set for FU-SY-4: the retired snapshot engine
// is gone and its two entry points now arrive through an injected seam that no
// production build can supply, so `legacyTransport.pushSnapshot(...)` /
// `.pullAndMerge(...)` are the shape a relay op takes in `_syncNowInner`. Naming
// the receiver keeps those two sites INSIDE the accounting instead of escaping it.
const LEGACY_TRANSPORT_RECEIVER = 'legacyTransport';
const RELAY_RECEIVERS = Object.freeze(new Set(['supabase', 'sb', 'relay', LEGACY_TRANSPORT_RECEIVER]));

// Calls that MINT a client. `createClient` is supabase-js's own factory and
// `createRelayClient` was this repo's own (electron/mesh/relay-supabase.js,
// deleted by FU-SY-4); the seed stays so a reintroduction is followed. Local
// functions that return one of these — `_getSupabase`, `_resolveRelay` — are
// DERIVED into this set rather than hard-coded, so a renamed or newly added
// factory is picked up on its own.
const CLIENT_FACTORY_SEEDS = Object.freeze(new Set(['createClient', 'createRelayClient']));

// ── SEED PROVENANCE (S2-P4) ─────────────────────────────────────────────────
//
// The seed set above matches on NAME ALONE, without regard to the module the
// name was required from. That is a hole, and it is the hole an extraction is
// most tempted to walk through: naming a local module's export `createClient`
// would make this derivation attribute supabase-js provenance to it and go
// quiet, which is exactly a static guard being dressed into mis-attribution.
//
// So a seed name that is REQUIRED IN THE FILE only keeps its factory standing
// when the module it came from is the real one — matched by RESOLVED MODULE
// PATH, not by specifier text — or when that module is itself inventoried, in
// which case the export has to prove its provenance structurally (see
// `_exportSurface`). A seed name required from anywhere else is DEMOTED: it
// mints nothing, and every call of it is reported as an escape rather than
// silently dropped.
//
// A seed name that is NOT require-bound in the file (defined locally, a
// parameter, a global) keeps today's behaviour exactly — there is no origin to
// check, and refusing it would lose sites.
//
// RENAMING (S2-P4 round-1 review F1). An import has TWO names — the EXPORT KEY
// the module offers and the LOCAL ALIAS the file calls it by — and the check
// used to consider only the local one. So `const { createClient: mint } =
// require('./outside')` was decided against `mint`: not a seed name, therefore
// nothing to demote; and `mint` was not a factory either, so `mint()` minted
// nothing and `client.from('orgs')` DISAPPEARED — zero sites, zero escapes, for
// an uninventoried factory of unknown provenance. A rename is one keystroke.
//
// Both names are considered now, and each answer is recorded against the LOCAL
// name because that is the name the code calls:
//   * the EXPORT KEY decides APPROVAL — `{ createClient: mint }` from supabase-js
//     is the real factory under another name and keeps its standing (as `mint`),
//     while `{ mint: createClient }` from supabase-js is not the real factory at
//     all and is demoted despite the flattering local name;
//   * either name being a seed is enough to DEMAND corroboration, so an
//     uncorroborated origin is reported rather than dropped.
const APPROVED_FACTORY_ORIGINS = Object.freeze({
  createClient: Object.freeze(['@supabase/supabase-js']),
  createRelayClient: Object.freeze([path.resolve(REPO_ROOT, 'electron', 'mesh', 'relay-supabase')]),
});

// The functions a relay call may legitimately sit in WITHOUT being classified,
// each because it cannot produce a user-facing error at all. Every entry is a
// standing claim that the test re-checks: the function must contain a try/catch
// (or be a pure client factory), so a throw can never escape it.
const SANCTIONED_UNROUTED = Object.freeze({
  _getSupabase: 'client factory — constructs the client, performs no network op',
  _resolveRelay: 'client factory — try/catch → null; the caller raises the typed error',
  _restoreSession: 'best-effort session rehydration — documented never-throws; an expired session is re-auth, not an error',
  signOut: 'best-effort local sign-out — a relay signOut failure must not block clearing the local session',
  _probeRelay: 'reachability probe — contractually never throws; reports { online: false, configError }',
  _relayMembershipState: 'tri-state ground-truth probe — any failure is reported as the honest "unknown"',
});

// Relay calls whose failure is DELIBERATELY swallowed — the error never reaches
// a user, so it cannot misdescribe one. Keyed by the exact callee expression, so
// adding a second swallowed relay call still trips the tripwire.
const SANCTIONED_SWALLOWED = Object.freeze({
  'relay.heartbeat': 'best-effort keepalive — a missed beat must never fail an otherwise successful sync',
});

// The same two standing claims, for the cloud-session authority. Kept SEPARATE
// from the controller's rather than merged into one name-keyed map: a sanction
// is a claim about ONE function in ONE file, and a shared map would let a name
// sanctioned in the controller silently sanction a same-named function in
// another file.
const CLOUD_SESSION_SANCTIONED_UNROUTED = Object.freeze({
  _attachRotationListener: 'subscription wiring — registers the auth-state observer; try/catch → the caller still gets its client',
  restore: 'best-effort session rehydration — documented never-throws; an expired session is re-auth, not an error',
});

const CLOUD_SESSION_SANCTIONED_SWALLOWED = Object.freeze({});

// ── SANCTIONED ABSORPTIONS THROUGH AN INJECTED PROVIDER (U1 / R7 round-2) ───
//
// A provider bound through the right operand of `||`/`??` is registered as an
// INJECTED provider (see `_unwrapProviderInit`): it may still MINT — that
// direction can only deny shadows, never grant one — but it may NOT ABSORB a
// client handed into its methods, because on the injected branch the instance
// is a value this file cannot see and its method bodies are not the ones this
// derivation read. Absorption is what makes a client appearance vanish into
// TRACKED, so granting it on unread code is the fail-OPEN direction.
//
// One absorption is nonetheless GROUNDED, and it is sanctioned here by exact
// identification — inventoried FILE, BINDING NAME, METHOD — never by class:
//
//   electron/team/controller.js  `cloudSession.restore(sb)`
//     The injected instance is the ONE shared cloud session constructed by
//     electron/ipc-handlers.js from electron/cloud/cloud-session.js, and THAT
//     module is itself inventoried — its `restore` is derived, its own relay
//     calls are accounted, and its sanction claims are re-checked every run. So
//     the absorbing method body is read by this derivation on both branches,
//     which is the only thing that makes absorption honest here.
//
// ANY NEW ABSORPTION SITE MUST BE SANCTIONED INDIVIDUALLY. Adding an entry to
// this table is a standing claim of the same kind as SANCTIONED_UNROUTED: that
// the absorbing surface is inventoried and read. An absorption that is not
// listed here is reported as an ALIAS_ESCAPE, which is the outcome for every
// provider injection nobody has adjudicated yet.
//
// ── WHAT AN ENTRY IS BOUND TO (U1 re-gate, final iteration) ─────────────────
//
// This table used to be keyed FILE → BINDING NAME → METHOD, and a name is not
// an identity. Two one-line evasions walked straight through it, both silent:
//
//   (v1) an INNER-SCOPE binding named `cloudSession`, declared inside a nested
//        function and absorbing via `.restore()` there;
//   (v2) a SIBLING function with its own ordinary `cloudSession` binding — the
//        original `shadowSink` counter-example with the name changed.
//
// Neither is the adjudicated binding, and both were sanctioned by it. So an
// entry now names the binding STRUCTURALLY, and all three parts must match:
//
//   binding    — the declared name.
//   scopePath  — the chain of enclosing function names from the module root to
//                the scope the binding is declared in. An inner scope, a
//                sibling function and module top level are three DIFFERENT
//                bindings; only the one whose path matches exactly is covered.
//   init       — the recognized `deps.cloudSession || <cloud-session factory>`
//                initializer, with the member-access object and property names,
//                the factory callee name, and the factory's RESOLVED module all
//                read off the AST. Right name, right scope, any other
//                initializer → not this binding, not sanctioned.
//
// Same-scope REPLACEMENT is not a third route: `const` cannot be redeclared in
// its own scope (a SyntaxError — the parse fails before any verdict exists),
// and editing the real declaration in place changes the init shape, which
// withdraws the sanction. scopePath + init therefore close the class.
//
// RESIDUAL THREAT MODEL, stated plainly: the one remaining way to make an
// unadjudicated absorption quiet is to edit THIS HELPER — widen this table or
// loosen the matcher in `_makeLink`. No tripwire can guard the tripwire. That
// edit is caught by review of this file, not by code, and it is the reason
// every field below is spelled out rather than inferred.
const SANCTIONED_INJECTED_ABSORPTIONS = Object.freeze({
  'electron/team/controller.js': Object.freeze([
    Object.freeze({
      binding: 'cloudSession',
      scopePath: Object.freeze(['createTeamController']),
      init: Object.freeze({
        operator: '||',
        depsObject: 'deps',
        depsProperty: 'cloudSession',
        factoryCallee: 'createCloudSession',
        factoryModuleLabel: 'electron/cloud/cloud-session.js',
      }),
      methods: Object.freeze({
        restore: 'the injected instance is the ONE shared cloud session built by '
          + 'electron/ipc-handlers.js from electron/cloud/cloud-session.js, which is itself '
          + 'inventoried — so `restore`\'s body is derived on both branches of the injection',
      }),
    }),
  ]),
});

// ── THE INVENTORY (S2-P4) ───────────────────────────────────────────────────
//
// The derivation used to read ONE file, and a client that crossed a module
// boundary took its call sites out of the guard's sight entirely — the
// derivation lost provenance and the calls made through the moved client were
// not "unrouted", they were invisible. A guard that stops guarding when code is
// refactored is a guard that punishes the refactor and protects nothing.
//
// So the unit of derivation is an INVENTORY of files, and a client may move
// between them: `_link` traces provenance across a require whose RESOLVED PATH
// is another inventoried file, and the call sites of both files are accounted
// into one merged inventory. A file listed here that does not exist yet is
// skipped, so the inventory can be extended before the file it will guard is
// written (and the derivation then yields exactly the single-file inventory).
const INVENTORY = Object.freeze([
  Object.freeze({
    label: 'electron/team/controller.js',
    path: CONTROLLER_PATH,
    sanctionedUnrouted: SANCTIONED_UNROUTED,
    sanctionedSwallowed: SANCTIONED_SWALLOWED,
  }),
  Object.freeze({
    label: 'electron/cloud/cloud-session.js',
    path: CLOUD_SESSION_PATH,
    sanctionedUnrouted: CLOUD_SESSION_SANCTIONED_UNROUTED,
    sanctionedSwallowed: CLOUD_SESSION_SANCTIONED_SWALLOWED,
  }),
]);

// A catch block ROUTES when it funnels the error through the shared
// classification point rather than hard-coding a code.
const ROUTING_CALLEES = Object.freeze(new Set(['_relayOpError', '_classifyRelayFailure']));
// The wrapper form: `await _relayCall(() => ownerCreateInvite(...), OPTS)`.
const ROUTING_WRAPPER = '_relayCall';

// Climbing bound for the accounting walk. An expression cannot nest deeper than
// this in any code a human wrote, and it stops a malformed parent map from
// looping. Exceeding it is itself an escape, not a pass.
const MAX_CLIMB = 128;

// The cross-file linker's null object: a file derived on its own knows of no
// other inventoried module, so nothing crosses a boundary and nothing is
// demoted. Single-file derivation therefore behaves exactly as it did before
// the inventory existed.
const NO_LINK = Object.freeze({
  mintsClient: () => false,
  acceptsClient: () => false,
  demotedCall: () => false,
  reexportSurface: () => null,
  forwardedSurface: () => null,
  isInventoried: () => false,
  demotedSeeds: Object.freeze(new Set()),
  importedFactoryLocals: Object.freeze(new Set()),
  namespaceLocals: Object.freeze(new Set()),
});

function _walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child.type === 'string') _walk(child, visit, node);
    } else if (value && typeof value.type === 'string') {
      _walk(value, visit, node);
    }
  }
}

function _rootObject(node) {
  let cur = node;
  while (cur && cur.type === 'MemberExpression') cur = cur.object;
  return cur;
}

function _exprText(source, node) {
  return source.slice(node.start, node.end).replace(/\s+/g, ' ').slice(0, 72);
}

function _subtreeCalls(node) {
  const names = new Set();
  _walk(node, (n) => {
    if (n.type === 'CallExpression' && n.callee && n.callee.type === 'Identifier') names.add(n.callee.name);
  });
  return names;
}

function _containsThrow(node) {
  let found = false;
  _walk(node, (n) => { if (n.type === 'ThrowStatement') found = true; });
  return found;
}

function _functionName(fnNode, parent) {
  if (fnNode.id && fnNode.id.name) return fnNode.id.name;
  if (parent && parent.type === 'VariableDeclarator' && parent.id && parent.id.name) return parent.id.name;
  if (parent && parent.type === 'Property' && parent.key && parent.key.name) return parent.key.name;
  if (parent && parent.type === 'AssignmentExpression' && parent.left && parent.left.type === 'Identifier') {
    return parent.left.name;
  }
  return '<anonymous>';
}

function _isFunctionNode(node) {
  return node.type === 'FunctionDeclaration'
    || node.type === 'FunctionExpression'
    || node.type === 'ArrowFunctionExpression';
}

// The nearest NAMED function enclosing `node`, or '<module>'.
function _enclosingFunctionName(node, parents) {
  for (let cur = parents.get(node); cur; cur = parents.get(cur)) {
    if (!_isFunctionNode(cur)) continue;
    const name = _functionName(cur, parents.get(cur));
    if (name !== '<anonymous>') return name;
  }
  return '<module>';
}

// ── ALIAS RESOLUTION (round-3 review F3) ────────────────────────────────────
//
// The original defect: the derivation matched a call's receiver by NAME against
// three seeds, so any rebinding of the client hid the call completely. `const
// client = supabase; client.from('orgs')` produced ZERO sites — not an unrouted
// one, none at all — and the tripwire reported "every relay-touching call site
// is routed" about a file it had not fully read.
//
// This phase grows the seed names to a fixed point over the aliasing forms the
// derivation can FOLLOW, so an aliased client is still attributed to its calls:
//   1. assignment       `const c = supabase`  /  `c = supabase`  /  `let c; c = sb`
//   2. destructuring    `const { from } = supabase`  → `from(...)` is a client call
//   3. parameter rebind `helper(supabase)` where `helper(c)` is defined in-file
//   4. factory return   a local function that returns a client IS a client factory
//
// Growing the set is a deliberate OVER-approximation — a name that ever holds a
// client is treated as holding one everywhere, which can only ever add sites to
// inspect. What it is NOT is the list of forms that are allowed: see ACCOUNTING.

// Is this expression a Supabase/relay client? `shadowed` is the scope-aware
// veto described under NAME SHADOWING below (a no-op on the first resolution
// pass, which is what computes the factory set the shadow analysis needs).
function _isClientExpr(node, receivers, factories, shadowed = () => false, link = NO_LINK) {
  if (!node || typeof node.type !== 'string') return false;
  const recur = (n) => _isClientExpr(n, receivers, factories, shadowed, link);
  switch (node.type) {
    case 'Identifier':
      return receivers.has(node.name) && !shadowed(node);
    // `deps.supabase`, `deps.relay`, `this.sb` — a client read off a container.
    case 'MemberExpression':
      return !node.computed && node.property && node.property.type === 'Identifier'
        && RELAY_RECEIVERS.has(node.property.name);
    case 'CallExpression':
      if (node.callee && node.callee.type === 'Identifier' && factories.has(node.callee.name)) return true;
      // A call that crosses into another INVENTORIED file and comes back with a
      // client. Recognized by resolved module path plus a structural proof in
      // the target file — never by the export's name (see `_link`).
      return link.mintsClient(node);
    case 'AwaitExpression':
    case 'TSNonNullExpression':
      return recur(node.argument || node.expression);
    case 'LogicalExpression':
      return recur(node.left) || recur(node.right);
    case 'ConditionalExpression':
      return recur(node.consequent) || recur(node.alternate);
    case 'AssignmentExpression':
      return recur(node.right);
    case 'SequenceExpression':
      return recur(node.expressions[node.expressions.length - 1]);
    default:
      return false;
  }
}

// Every function DEFINED in this file that is reachable by a DIRECT CALL on a
// bare identifier — `helper(supabase)` — so that call can rebind `helper`'s
// parameter, and so a `return <client>` inside it can be absorbed as a factory
// return.
//
// DIRECT CALL is the whole point (round-2 review F2). A function reached only
// through a PROPERTY PATH — an object method, a class method and above all a
// GETTER — used to be registered here under its property key, which made
//
//     function ctx() { const c = _mint(); return { get relayClient() { return c; } }; }
//     async function evader() { return ctx().relayClient.from('orgs').select('id'); }
//
// derive ZERO sites and ZERO escapes: `relayClient` was admitted as a "named
// client factory", so `return c` inside the getter was absorbed as TRACKED,
// while the actual relay call went through `.relayClient`, a member read this
// derivation does not follow. A clean bill of health for a file with an
// unrouted relay call — the exact failure this unit exists to remove.
//
// A client reachable through any property or getter path is therefore NOT
// followable and must ESCAPE. Nothing bound by a Property key (of any `kind`),
// a MethodDefinition or a PropertyDefinition is recorded.
function _localFunctions(ast, walkAll) {
  const byName = new Map();
  walkAll((node, parent) => {
    if (node.type === 'FunctionDeclaration' && node.id) byName.set(node.id.name, node);
    if ((node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') && parent) {
      if (parent.type === 'VariableDeclarator' && parent.id && parent.id.type === 'Identifier') {
        byName.set(parent.id.name, node);
      } else if (parent.type === 'AssignmentExpression' && parent.left && parent.left.type === 'Identifier') {
        byName.set(parent.left.name, node);
      }
    }
  });
  return byName;
}

// The name this exact function node is DIRECTLY CALLABLE by, or null. Matched by
// node IDENTITY, never by name: a getter that happens to share its key with a
// real in-file factory must not inherit that factory's standing.
function _directCallableName(fnNode, localFns) {
  if (!fnNode) return null;
  for (const [name, candidate] of localFns) if (candidate === fnNode) return name;
  return null;
}

// The innermost function node enclosing `node` (a real parent-chain walk, not a
// span heuristic).
function _enclosingFunctionNode(node, parents) {
  for (let cur = parents.get(node); cur; cur = parents.get(cur)) {
    if (_isFunctionNode(cur)) return cur;
  }
  return null;
}

// The name of the innermost enclosing function, IF that function is directly
// callable — otherwise null. Returning null (rather than climbing to the nearest
// directly-callable ancestor) is deliberate: a `return <client>` inside a getter
// belongs to the getter, and attributing it to the function that encloses the
// object literal would promote THAT function to a client factory on the strength
// of a return it never makes.
function _directCallableOwner(node, parents, localFns) {
  return _directCallableName(_enclosingFunctionNode(node, parents), localFns);
}

function _unwrap(node) {
  let cur = node;
  while (cur && (cur.type === 'AwaitExpression' || cur.type === 'ChainExpression' || cur.type === 'ParenthesizedExpression')) {
    cur = cur.argument || cur.expression;
  }
  return cur;
}

// Grow the seed receiver set to a fixed point. Returns:
//   receivers        — every identifier that can hold a client
//   factories        — every callee that mints one
//   methodNames      — Map<boundName, 'source.property'> for destructured client
//                      methods (`const { from } = supabase` → from → 'supabase.from')
//   contextFactories — Map<fnName, Set<propName>> for a local function that
//                      returns a client inside an object literal (see (5))
function _resolveClientNames(ast, walkAll, parents, shadowed = () => false, link = NO_LINK) {
  const receivers = new Set(RELAY_RECEIVERS);
  // A seed name required from a module that is neither the real factory's nor
  // inventoried mints nothing here — see SEED PROVENANCE. The other direction of
  // the same rule: a LOCAL ALIAS of a corroborated factory export mints under
  // its alias, so renaming the import neither smuggles provenance in nor throws
  // it away.
  const factories = new Set([
    ...[...CLIENT_FACTORY_SEEDS].filter((n) => !link.demotedSeeds.has(n)),
    ...link.importedFactoryLocals,
  ]);
  // The factories this file's own code PROVES — a function observed returning a
  // client — as distinct from the seed NAMES. Only a derived factory may carry
  // provenance across a module boundary: an export is a client factory because
  // of what it does, never because of what it is called (see `_exportSurface`).
  const derivedFactories = new Set();
  const methodNames = new Map();
  const contextFactories = new Map();
  const localFns = _localFunctions(ast, walkAll);

  // Bounded: each pass can only ever add names, and the name supply is finite.
  for (let pass = 0; pass < 12; pass += 1) {
    const before = receivers.size + factories.size + methodNames.size + contextFactories.size;

    walkAll((node, parent) => {
      const isClient = (n) => _isClientExpr(n, receivers, factories, shadowed, link);

      // (1) + (2) — declaration forms.
      if (node.type === 'VariableDeclarator' && node.init && isClient(node.init)) {
        if (node.id.type === 'Identifier') receivers.add(node.id.name);
        else if (node.id.type === 'ObjectPattern') _recordDestructure(node.id, node.init, methodNames, receivers);
      }
      // (1) + (2) — assignment forms.
      if (node.type === 'AssignmentExpression' && node.operator === '=' && isClient(node.right)) {
        if (node.left.type === 'Identifier') receivers.add(node.left.name);
        else if (node.left.type === 'ObjectPattern') _recordDestructure(node.left, node.right, methodNames, receivers);
      }
      // (4) — a local function that returns a client is itself a client factory.
      // Attribute to the INNERMOST enclosing function: `return deps.supabase`
      // makes `_getSupabase` a factory, not the whole module closure it happens
      // to sit inside.
      if (node.type === 'ReturnStatement' && node.argument && isClient(node.argument)) {
        const owner = _directCallableOwner(node, parents, localFns);
        if (owner) { factories.add(owner); derivedFactories.add(owner); }
      }
      // (5) — CONTEXT FACTORY. `_requireOwnerRelay` returns
      // `{ session, auth, supabase, ownerKeys, epoch }`: the client is handed on
      // inside a NAMED property of an object literal, and every caller
      // destructures that property straight back out
      // (`const { session, supabase, ownerKeys } = _requireOwnerRelay()`).
      //
      // That is followable, so it is followed rather than condemned — but only
      // under a condition phase B re-checks per function: EVERY call of the
      // function must be destructured into names the resolver tracks. If the
      // context object is ever passed on whole, the client's later use stops
      // being attributable and the return is an escape again.
      if (node.type === 'ReturnStatement' && node.argument && node.argument.type === 'ObjectExpression') {
        const carried = (node.argument.properties || []).filter((p) => (
          p.type === 'Property' && !p.computed && p.key.type === 'Identifier' && isClient(p.value)
        ));
        if (carried.length) {
          const owner = _directCallableOwner(node, parents, localFns);
          if (owner) {
            const props = contextFactories.get(owner) || new Set();
            for (const p of carried) props.add(p.key.name);
            contextFactories.set(owner, props);
          }
        }
      }
      // (5b) — the matching read: `const { supabase } = _requireOwnerRelay()`
      // binds the carried property to a name the resolver now tracks.
      if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern' && node.init) {
        const call = _unwrap(node.init);
        if (call && call.type === 'CallExpression' && call.callee.type === 'Identifier'
            && contextFactories.has(call.callee.name)) {
          const props = contextFactories.get(call.callee.name);
          for (const prop of node.id.properties) {
            if (prop.type !== 'Property' || prop.computed || prop.key.type !== 'Identifier') continue;
            if (!props.has(prop.key.name) || prop.value.type !== 'Identifier') continue;
            receivers.add(prop.value.name);
          }
        }
      }
      // (3) — parameter rebinding through an in-file call.
      if (node.type === 'CallExpression' && node.callee && node.callee.type === 'Identifier') {
        const fn = localFns.get(node.callee.name);
        if (fn && Array.isArray(fn.params)) {
          node.arguments.forEach((arg, i) => {
            const param = fn.params[i];
            if (!param || !isClient(arg)) return;
            if (param.type === 'Identifier') receivers.add(param.name);
            else if (param.type === 'ObjectPattern') _recordDestructure(param, arg, methodNames, receivers);
          });
        }
      }
      void parent;
    });

    if (receivers.size + factories.size + methodNames.size + contextFactories.size === before) break;
  }

  return { receivers, factories, derivedFactories, methodNames, contextFactories, localFns };
}

// ── NAME SHADOWING ──────────────────────────────────────────────────────────
//
// The receiver set is a NAME set, grown file-wide, so a name that holds a client
// somewhere is treated as holding one everywhere. That over-approximation is
// deliberate and safe in the direction that matters (it can only add sites to
// inspect), but it produces a false alarm when a relay name is reused for
// something that is plainly not a client: `loadHealth` does
// `const relay = await _probeRelay()`, and `_probeRelay` returns a STATUS
// SNAPSHOT — `{ online, lastReachableSyncedAt, configured, configError }`, no
// client anywhere in it. Condemning those reads would make the tripwire red on
// correct code, which teaches people to switch it off.
//
// So a declaration is allowed to shadow the name for the function it sits in —
// but only when the initializer is DEFINITELY not a client, and "definitely" is
// deliberately narrow:
//   * a call to an IN-FILE function that the derivation did NOT classify as a
//     client factory (its body is right there; it never returns a client), or
//   * an object/array/literal/template.
// Anything the derivation cannot see through — an external call, a member call,
// a parameter, a bare declaration with no initializer — does NOT shadow, so a
// client arriving from somewhere unreadable stays accounted. Fail closed.
function _definitelyNotClient(init, localFns, factories) {
  const core = _unwrap(init);
  if (!core) return false;
  if (core.type === 'CallExpression' && core.callee && core.callee.type === 'Identifier') {
    if (factories.has(core.callee.name)) return false;
    return localFns.has(core.callee.name);
  }
  return ['ObjectExpression', 'ArrayExpression', 'Literal', 'TemplateLiteral'].includes(core.type);
}

// Could ANY binding of `name` inside `scope` hold a client? (round-2 review F1)
//
// The shadow exemption is function-wide — it silences EVERY appearance of the
// name in the function — so the condition that grants it has to be function-wide
// too. The previous check asked only whether some `const name = <client>` or
// `name = <client>` appeared, which ignored the binding form that most obviously
// carries a client into a function: a PARAMETER.
//
//     async function talk(client) {              // ← a real client, from a caller
//       if (flag) {
//         const client = _snapshot();            // ← a block-local, plainly not one
//         return client.online;
//       }
//       return client.from('orgs').select('id'); // ← REAL relay call, hidden
//     }
//
// The block-local snapshot won the whole function, and the sibling branch's
// unrouted relay call derived as zero sites and zero escapes.
//
// So the exemption now requires that NO binding of the name anywhere in the
// enclosing function — parameters, every block scope, every nested function —
// could hold a client. Any binding whose value this derivation cannot PROVE is a
// non-client (a parameter, a destructure, a bare `let`, any for-in/of write
// target, a catch param, a function or class of that name, an initializer it
// cannot see through)
// denies the exemption, and every appearance of the name stays accounted: a call
// through it is a site, and any other use is an ALIAS_ESCAPE.
//
// This is the conservative WHOLE-FUNCTION rule rather than per-scope resolution.
// It can only ever refuse to shadow — the direction where the error is a human
// reading a false alarm, not a relay call nobody sees. It still admits the case
// the exemption exists for (`loadHealth`'s `const relay = await _probeRelay()`,
// the only binding of `relay` in that function) and still refuses the cache case
// (`let _cachedSupabase = null` + `_cachedSupabase = createClient(...)` inside
// nested `_getSupabase`), which is why the walk spans nested functions.
function _scopeMayBindClient(scope, name, factories, localFns) {
  let may = false;
  const provenNotClient = (init) => !!init && _definitelyNotClient(init, localFns, factories);
  // A binding occurrence whose value cannot be proven a non-client.
  const denyIfBinds = (pattern) => {
    if (may || !pattern) return;
    const ids = new Set();
    _collectPatternBindings(pattern, ids);
    for (const id of ids) if (id.name === name) { may = true; return; }
  };
  _walk(scope, (node) => {
    if (may) return;
    if (_isFunctionNode(node)) {
      // Parameters come from callers. Nothing in this file can prove what they hold.
      for (const p of node.params || []) denyIfBinds(p);
      if (node.id && node.id.name === name) may = true;
    }
    if (node.type === 'VariableDeclarator') {
      if (node.id.type === 'Identifier') {
        if (node.id.name === name && !provenNotClient(node.init)) may = true;
      } else denyIfBinds(node.id);           // destructured: unprovable
    }
    if (node.type === 'AssignmentExpression') {
      if (node.left.type === 'Identifier') {
        if (node.left.name === name && !provenNotClient(node.right)) may = true;
      } else denyIfBinds(node.left);
    }
    // A declaration-headed loop is covered by VariableDeclarator above. A bare
    // write target (`for (name of xs)` / `for (name in obj)`) is not an
    // AssignmentExpression, but it can replace the receiver on every iteration.
    // The iterable/object cannot prove what the assigned value will be, so the
    // conservative whole-function shadow exemption must be denied.
    if ((node.type === 'ForOfStatement' || node.type === 'ForInStatement')
        && node.left.type !== 'VariableDeclaration') denyIfBinds(node.left);
    if (node.type === 'CatchClause') denyIfBinds(node.param);
    if (node.type === 'ClassDeclaration' && node.id && node.id.name === name) may = true;
    if (node.type === 'ImportDefaultSpecifier' || node.type === 'ImportSpecifier'
        || node.type === 'ImportNamespaceSpecifier') denyIfBinds(node.local);
  });
  return may;
}

// Map<name, Set<functionNode>> — the function scopes in which `name` is bound to
// a definitely-non-client value and to nothing else.
function _resolveShadows(ast, parents, receivers, factories, localFns) {
  const shadows = new Map();
  _walk(ast, (node) => {
    if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier' || !node.init) return;
    if (!receivers.has(node.id.name)) return;
    if (!_definitelyNotClient(node.init, localFns, factories)) return;
    for (let cur = parents.get(node); cur; cur = parents.get(cur)) {
      if (!_isFunctionNode(cur)) continue;
      if (_scopeMayBindClient(cur, node.id.name, factories, localFns)) return;
      if (!shadows.has(node.id.name)) shadows.set(node.id.name, new Set());
      shadows.get(node.id.name).add(cur);
      return;
    }
  });
  return shadows;
}

function _isShadowed(idNode, shadows, parents) {
  const scopes = shadows.get(idNode.name);
  if (!scopes) return false;
  for (let cur = parents.get(idNode); cur; cur = parents.get(cur)) {
    if (_isFunctionNode(cur) && scopes.has(cur)) return true;
  }
  return false;
}

// `const { from, rpc: q, auth } = supabase` — each bound name is a client MEMBER.
// A function-valued one (`from`, `rpc`) is called directly, so record it as a
// method alias keyed to its source; a namespace-valued one (`auth`) is called
// through a member chain, so record it as a receiver.
function _recordDestructure(pattern, source, methodNames, receivers) {
  const sourceName = source && source.type === 'Identifier' ? source.name : 'client';
  for (const prop of pattern.properties || []) {
    if (prop.type !== 'Property' || !prop.key || prop.key.type !== 'Identifier') continue;
    const bound = prop.value;
    if (!bound || bound.type !== 'Identifier') continue;
    methodNames.set(bound.name, `${sourceName}.${prop.key.name}`);
    receivers.add(bound.name);
  }
}

// Collect the names the controller imports from the relay helper modules.
function _relayHelperNames(ast) {
  const names = new Set();
  _walk(ast, (n) => {
    if (n.type !== 'VariableDeclarator' || !n.init) return;
    const init = n.init;
    if (init.type !== 'CallExpression' || !init.callee || init.callee.name !== 'require') return;
    const arg = init.arguments[0];
    if (!arg || arg.type !== 'Literal' || !RELAY_HELPER_MODULES.includes(arg.value)) return;
    if (n.id.type === 'ObjectPattern') {
      for (const prop of n.id.properties) {
        if (prop.value && prop.value.type === 'Identifier') names.add(prop.value.name);
      }
    }
  });
  return names;
}

// ── BINDING POSITIONS ───────────────────────────────────────────────────────
//
// An identifier that DECLARES a name is not a use of the value, so it must not
// be accounted as one. Collected precisely rather than by "skip the whole
// subtree", because a default value inside a pattern (`function f(c = supabase)`)
// is a real reference sitting inside a binding construct.
function _collectPatternBindings(pattern, out) {
  if (!pattern || typeof pattern.type !== 'string') return;
  switch (pattern.type) {
    case 'Identifier': out.add(pattern); return;
    case 'ObjectPattern':
      for (const prop of pattern.properties || []) {
        if (prop.type === 'RestElement') _collectPatternBindings(prop.argument, out);
        else _collectPatternBindings(prop.value, out);
      }
      return;
    case 'ArrayPattern':
      for (const el of pattern.elements || []) _collectPatternBindings(el, out);
      return;
    case 'AssignmentPattern': _collectPatternBindings(pattern.left, out); return;   // NOT .right
    case 'RestElement': _collectPatternBindings(pattern.argument, out); return;
    default:
  }
}

function _bindingIdentifiers(ast) {
  const out = new Set();
  _walk(ast, (node) => {
    if (_isFunctionNode(node)) {
      for (const p of node.params || []) _collectPatternBindings(p, out);
      if (node.id) out.add(node.id);
    }
    if (node.type === 'VariableDeclarator') _collectPatternBindings(node.id, out);
    if (node.type === 'CatchClause' && node.param) _collectPatternBindings(node.param, out);
    if (node.type === 'ClassDeclaration' && node.id) out.add(node.id);
    // A write target is a binding occurrence, not a read of a client.
    if (node.type === 'AssignmentExpression') {
      if (node.left.type === 'Identifier') out.add(node.left);
      else if (node.left.type === 'ObjectPattern' || node.left.type === 'ArrayPattern') {
        _collectPatternBindings(node.left, out);
      }
    }
    if (node.type === 'UpdateExpression' && node.argument.type === 'Identifier') out.add(node.argument);
    // `x.status` / `{ status: … }` — the identifier names a member, not a value.
    if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
      out.add(node.property);
    }
    if (node.type === 'Property' && !node.computed && node.key !== node.value) out.add(node.key);
    if (node.type === 'LabeledStatement' && node.label) out.add(node.label);
    if (node.type === 'BreakStatement' && node.label) out.add(node.label);
    if (node.type === 'ContinueStatement' && node.label) out.add(node.label);
  });
  return out;
}

// ── ACCOUNTING (round-1 review of C-1-F1, finding F1) ───────────────────────
//
// The previous shape of this file ENUMERATED the alias forms it could follow and
// silently dropped everything else. That is fail-OPEN wearing a fail-closed
// label: `const from = supabase["from"]`, `const [client] = [supabase]`,
// `createClient(u, k).from('orgs')`, `const bag = { client: supabase }` and
// `externalThing(supabase)` each produced ZERO sites — the derivation reported a
// clean bill of health for a file containing an unrouted relay call, which is
// exactly the failure the tripwire was built to make impossible. Four listed
// forms cannot cover a language; the list is only ever the evasions someone
// happened to think of.
//
// So the question is inverted. Instead of "does this call look like one I match",
// the derivation asks, of EVERY appearance of a client:
//
//     what consumes this value, and do I recognize that consumption?
//
// The recognized consumptions are exactly these, and each is recognized because
// it leaves the client's later use attributable:
//
//   SITE       the client (or a non-computed member chain rooted at it) is CALLED,
//              or it is handed to a relay helper — this IS the relay op, and it
//              gets classified ROUTED / SANCTIONED / SWALLOWED / UNROUTED.
//   TRACKED    it is bound to a name the resolver already tracks, returned from a
//              function already registered as a client factory, handed to a
//              factory that mints a client, or handed to an in-file function
//              whose matching parameter the resolver already tracks. In every
//              case the value stays inside the accounting.
//   GUARD      it is inspected and not called — `!sb`, `typeof sb.auth.x ===
//              'function'`, `if (deps.supabase)`. An inspection cannot perform a
//              relay op.
//   DISCARDED  the value is evaluated for effect and thrown away.
//
// EVERYTHING ELSE IS AN ESCAPE, by default and without enumeration: a computed
// member, a destructuring of any shape the resolver did not record, an array
// element, an object-literal property whose object is not itself accounted, an
// argument to a callee whose use of the client cannot be attributed, a template
// interpolation, a spread, a store into a member expression, a return from a
// function that is not a factory. Unrecognized-by-default is the only honest
// form of fail-closed: a form nobody anticipated is condemned, not ignored.
//
// The cost is that a genuinely new but harmless idiom fails the tripwire until it
// is recognized here WITH a justification. That is the intended direction of the
// error: a false alarm is read by a human, a missed relay call is read by nobody.

function _boundNames(pattern) {
  const out = new Set();
  _collectPatternBindings(pattern, out);
  return [...out].map((id) => id.name);
}

// A destructuring is TRACKED only when every name it binds is one the resolver
// already follows — a partially tracked pattern is an untracked pattern.
function _patternIsTracked(pattern, receivers) {
  if (!pattern) return false;
  if (pattern.type === 'Identifier') return receivers.has(pattern.name);
  if (pattern.type === 'AssignmentPattern') return _patternIsTracked(pattern.left, receivers);
  if (pattern.type === 'ObjectPattern') {
    const names = _boundNames(pattern);
    return names.length > 0 && names.every((name) => receivers.has(name));
  }
  return false;   // ArrayPattern, RestElement and anything else: not followed
}

const _paramIsTracked = _patternIsTracked;

// How is this client-valued node consumed? Returns one of
//   { kind: 'SITE', call }        { kind: 'TRACKED' }
//   { kind: 'GUARD' }             { kind: 'DISCARDED' }
//   { kind: 'ESCAPE', at, reason }
function _accountFor(startNode, ctx) {
  const { parents, receivers, factories, relayHelpers, localFns, link } = ctx;
  let cur = startNode;
  let parent = parents.get(cur);

  for (let hops = 0; hops < MAX_CLIMB; hops += 1) {
    if (!parent) return { kind: 'ESCAPE', at: cur, reason: 'the value has no consumer this derivation can see' };

    switch (parent.type) {
      case 'MemberExpression': {
        if (parent.object !== cur) {
          return { kind: 'ESCAPE', at: parent, reason: 'a client used as a computed property key' };
        }
        if (parent.computed) {
          return { kind: 'ESCAPE', at: parent, reason: 'computed member access — which member is used is not statically known' };
        }
        break;   // climb: the member chain is still the client
      }
      case 'CallExpression':
      case 'NewExpression': {
        if (parent.callee === cur) return { kind: 'SITE', call: parent };
        const idx = parent.arguments.indexOf(cur);
        const callee = parent.callee;
        // FU-SY-6 merge resolution: BOTH rules survive, and they are disjoint.
        // Tree A's legacy-transport-seam rule below serves the surviving
        // `legacyTransport.*` injection; the lane's cross-module link rule after
        // it serves electron/cloud/cloud-session.js, which merges in here.
        //
        // Handed as an ARGUMENT to a call on the injected legacy-transport seam —
        // `legacyTransport.pushSnapshot(db, { relay, dek, ... })`. That call is
        // already emitted as a site in its own right and classified by its
        // lexical position, and it is the relay op that consumes this client, so
        // accounting the argument at that same site is not an exemption: nothing
        // escapes classification and the consuming call is still inspected.
        //
        // NARROW ON PURPOSE. The obvious general form of this rule — "any member
        // call on any tracked receiver consumes its client arguments" — would
        // absorb `supabase.from(x).insert({ relay })` and every other shape where
        // one client is handed to another, which is exactly the alias-evasion
        // class round-3 F3 exists to catch. So the rule is keyed to the ONE
        // receiver name that names the seam, and a second such receiver has to be
        // added here deliberately.
        if (idx >= 0 && callee && callee !== cur && callee.type === 'MemberExpression') {
          const calleeRoot = _rootObject(callee);
          if (calleeRoot && calleeRoot.type === 'Identifier'
            && calleeRoot.name === LEGACY_TRANSPORT_RECEIVER) {
            return { kind: 'SITE', call: parent };
          }
        }
        // Handed ACROSS a module boundary into another INVENTORIED file, into a
        // parameter that file's own resolver tracks. The client's use over there
        // is derived and classified by this same run, so the value has not left
        // the accounting — it has moved inside it. Recognized by resolved module
        // path and by the target parameter's own standing, never by name.
        if (idx >= 0 && link.acceptsClient(parent, idx)) return { kind: 'TRACKED' };
        if (idx >= 0 && callee && callee.type === 'Identifier') {
          // Handed to a relay helper: that call IS the relay op.
          if (relayHelpers.has(callee.name)) return { kind: 'SITE', call: parent };
          // Handed to a client FACTORY (`createRelayClient({ supabase: sb })`).
          // A call that mints a client performs no relay op of its own, and the
          // client it returns is accounted separately at that call expression.
          if (factories.has(callee.name)) return { kind: 'TRACKED' };
          // Handed to an in-file function whose matching parameter the resolver
          // already tracks — the callee's body is accounted through that name.
          const fn = localFns.get(callee.name);
          if (fn && _paramIsTracked((fn.params || [])[idx], receivers)) return { kind: 'TRACKED' };
        }
        return {
          kind: 'ESCAPE',
          at: parent,
          reason: 'passed to a callee whose use of the client cannot be attributed',
        };
      }
      case 'AwaitExpression':
      case 'ChainExpression':
      case 'TSNonNullExpression':
      case 'ParenthesizedExpression':
      case 'ObjectExpression':
        break;   // climb: the value flows on unchanged (or into its literal)
      case 'LogicalExpression':
        break;   // `deps.relay || _cachedRelay` — the value flows on
      case 'ConditionalExpression':
        if (parent.test === cur) return { kind: 'GUARD' };
        break;   // a branch value flows on
      case 'SequenceExpression':
        if (parent.expressions[parent.expressions.length - 1] === cur) break;
        return { kind: 'DISCARDED' };
      case 'Property': {
        if (parent.value !== cur) {
          return { kind: 'ESCAPE', at: parent, reason: 'a client used as an object key' };
        }
        break;   // climb to the ObjectExpression, whose own consumption decides
      }
      case 'UnaryExpression':
      case 'BinaryExpression':
        // `!sb`, `typeof sb.auth.setSession === 'function'`, `sb === null`.
        return { kind: 'GUARD' };
      case 'IfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'ForStatement':
      case 'SwitchStatement':
      case 'SwitchCase':
        return { kind: 'GUARD' };
      case 'ExpressionStatement':
        return { kind: 'DISCARDED' };
      case 'VariableDeclarator': {
        if (parent.init !== cur) return { kind: 'ESCAPE', at: parent, reason: 'unexpected declarator position' };
        if (_patternIsTracked(parent.id, receivers)) return { kind: 'TRACKED' };
        return { kind: 'ESCAPE', at: parent, reason: 'bound into a shape the derivation does not track' };
      }
      case 'AssignmentExpression': {
        if (parent.right !== cur) return { kind: 'ESCAPE', at: parent, reason: 'unexpected assignment position' };
        if (parent.operator === '=' && _patternIsTracked(parent.left, receivers)) return { kind: 'TRACKED' };
        return { kind: 'ESCAPE', at: parent, reason: 'stored where later reads cannot be attributed to a client' };
      }
      case 'ReturnStatement': {
        // The owner is resolved by node IDENTITY against the DIRECTLY-CALLABLE
        // functions only (round-2 review F2). A return out of a getter, a setter,
        // an object method or an anonymous callback has no such owner, so it
        // escapes: the client leaves through a property path, and a call made
        // through that path (`ctx().relayClient.from(...)`) is invisible here.
        const owner = _directCallableOwner(parent, parents, localFns);
        if (owner && factories.has(owner)) return { kind: 'TRACKED' };
        // A CONTEXT FACTORY hands the client on inside a named property, and
        // every one of its calls destructures that property back out into a
        // tracked name — checked per function, not assumed.
        if (cur.type === 'ObjectExpression' && owner && ctx.contextFactoriesFollowed.has(owner)) {
          return { kind: 'TRACKED' };
        }
        const label = owner || `${_enclosingFunctionName(parent, parents)} (reachable only through a property path)`;
        return { kind: 'ESCAPE', at: parent, reason: `returned from ${label}, which is not a tracked client factory` };
      }
      case 'ArrowFunctionExpression': {
        if (parent.body !== cur) return { kind: 'ESCAPE', at: parent, reason: 'unexpected arrow position' };
        const owner = _directCallableName(parent, localFns);
        if (owner && factories.has(owner)) return { kind: 'TRACKED' };
        return { kind: 'ESCAPE', at: parent, reason: 'returned from an arrow that is not a tracked client factory' };
      }
      default:
        return { kind: 'ESCAPE', at: parent, reason: `consumed by ${parent.type}, a form this derivation cannot follow` };
    }

    cur = parent;
    parent = parents.get(cur);
  }
  return { kind: 'ESCAPE', at: cur, reason: 'expression nests deeper than the accounting will climb' };
}

// Which context factories may be FOLLOWED: every call of the function is
// destructured straight into names the resolver tracks. A single call that keeps
// the context object whole disqualifies the function, and its return goes back
// to being an escape.
function _followableContextFactories(ast, ctx) {
  const { contextFactories, parents, receivers } = ctx;
  const ok = new Set(contextFactories.keys());
  const called = new Set();
  _walk(ast, (node) => {
    if (node.type !== 'CallExpression' || !node.callee || node.callee.type !== 'Identifier') return;
    const name = node.callee.name;
    if (!ok.has(name)) return;
    called.add(name);
    // Climb past `await` to the consumer.
    let cur = node;
    let parent = parents.get(cur);
    while (parent && (parent.type === 'AwaitExpression' || parent.type === 'ChainExpression')) {
      cur = parent; parent = parents.get(cur);
    }
    const carried = contextFactories.get(name);
    const pattern = parent && parent.type === 'VariableDeclarator' && parent.init === cur ? parent.id
      : (parent && parent.type === 'AssignmentExpression' && parent.right === cur ? parent.left : null);
    if (!pattern || pattern.type !== 'ObjectPattern') { ok.delete(name); return; }
    for (const prop of pattern.properties || []) {
      if (prop.type !== 'Property' || prop.computed || prop.key.type !== 'Identifier') continue;
      if (!carried.has(prop.key.name)) continue;
      if (prop.value.type !== 'Identifier' || !receivers.has(prop.value.name)) { ok.delete(name); return; }
    }
  });
  // A context factory NOBODY calls in this file is not "followed" — it is
  // unobserved. The client leaves through the export and nothing here can
  // attribute its use, so the return is an escape, exactly as it would be for
  // any other unfollowable shape. (Vacuous truth is how a fail-closed check
  // turns back into a fail-open one.)
  for (const name of [...ok]) if (!called.has(name)) ok.delete(name);
  return ok;
}

// The nodes that PRODUCE a client value. Every one of them is accounted.
function _clientSources(ast, ctx) {
  const { receivers, factories, bindings, shadows, parents } = ctx;
  const sources = [];
  _walk(ast, (node) => {
    if (node.type === 'Identifier') {
      if (bindings.has(node)) return;              // a declaration, not a use
      if (!receivers.has(node.name)) return;
      if (_isShadowed(node, shadows, parents)) return;   // the name, not a client
      sources.push(node);
      return;
    }
    if (node.type === 'CallExpression' && node.callee
        && node.callee.type === 'Identifier' && factories.has(node.callee.name)) {
      sources.push(node);                          // `createClient(u, k)`, `_getSupabase()`
      return;
    }
    // `cloudSession.getClient()` — a client minted in another inventoried file
    // and handed back across the boundary. Accounted here exactly like a local
    // factory call, which is what keeps the consumer's own sites visible after
    // the client's construction moves out of the file.
    if (node.type === 'CallExpression' && ctx.link.mintsClient(node)) {
      sources.push(node);
      return;
    }
    // `deps.supabase` — a client read off a container. Only when the object is
    // not itself a client, so `supabase.relay` is not counted twice.
    if (node.type === 'MemberExpression' && !node.computed
        && node.property.type === 'Identifier' && RELAY_RECEIVERS.has(node.property.name)
        && !(node.object.type === 'Identifier' && receivers.has(node.object.name))) {
      sources.push(node);
    }
  });
  return sources;
}

function _calleeKey(callee, methodNames) {
  if (callee.type === 'MemberExpression') {
    const root = _rootObject(callee);
    let rootName = '<expr>';
    if (root && root.type === 'Identifier') rootName = root.name;
    else if (root && root.type === 'CallExpression' && root.callee && root.callee.type === 'Identifier') {
      rootName = `${root.callee.name}()`;
    }
    const prop = callee.property && callee.property.name ? callee.property.name : '*';
    return `${rootName}.${prop}`;
  }
  if (callee.type === 'Identifier') {
    return methodNames.has(callee.name) ? methodNames.get(callee.name) : callee.name;
  }
  return '<expr>';
}

// ── CROSS-FILE PROVENANCE (S2-P4) ───────────────────────────────────────────
//
// Everything above reads ONE file. A client that is CONSTRUCTED in one
// inventoried file and used in another has to keep its provenance across that
// boundary, or the consumer's calls stop being seen at all — the fail-open
// outcome, and the reason a plain extraction of the cloud-session authority was
// rejected rather than attempted.
//
// The corroboration is deliberately NOT the export's name. It is:
//
//   1. the require's RESOLVED MODULE PATH is another file in the INVENTORY, and
//   2. the export is proven, structurally, in that file's OWN derivation —
//      a client-factory export is a function this derivation already condemned
//      or absorbed as a factory over there (it returns a client), and a
//      client-accepting export is one whose matching parameter that file's own
//      resolver tracks.
//
// So a module cannot acquire provenance by naming an export `createClient`: an
// uninventoried module of that name is DEMOTED (see SEED PROVENANCE) and its
// calls are reported, and an inventoried module gets provenance from what its
// code does, not from what its export is called.

function _specTarget(fromFile, spec) {
  if (typeof spec !== 'string' || !spec) return null;
  if (spec.startsWith('.') || path.isAbsolute(spec)) {
    return path.resolve(path.dirname(fromFile), spec).replace(/\.js$/, '');
  }
  return spec;   // a bare specifier: the package name IS the identity
}

function _pathKey(p) { return String(p).replace(/\.js$/, ''); }

function _requireTarget(fromFile, node) {
  const n = _unwrap(node);
  if (!n || n.type !== 'CallExpression' || !n.callee || n.callee.type !== 'Identifier') return null;
  if (n.callee.name !== 'require') return null;
  const arg = n.arguments[0];
  if (!arg || arg.type !== 'Literal') return null;
  return _specTarget(fromFile, arg.value);
}

// ── THE EXPORT POSITION (S2-P4 round-2 review F2) ───────────────────────────
//
// The export position is where provenance either survives a module boundary or
// dies, so it is accounted the same way call sites are: EVERY form is answered,
// and a form the derivation cannot prove is a VISIBLE escape rather than a
// silent skip. The previous shape read `module.exports = { a, b: c }` and
// `exports.a = c` and returned early on everything else, which meant
// `module.exports = require('./provider')` — a plain forwarding re-export —
// published an EMPTY surface: the provider had proven `mint` structurally, the
// proxy dropped that proof, and the consumer's relay call vanished with
// sites:[] / ESCAPE:0. Fail-open, again, at the one place a refactor is most
// likely to touch.
//
// THE MATRIX. Every re-export/forwarding form, and what it yields:
//
//   FORM                                            DISPOSITION
//   module.exports = { mint }                       ADOPT   the binding is resolved (below)
//   module.exports = { alias: mint }                ADOPT   the binding is resolved under its export key
//   module.exports = { 'mint': mint }               ADOPT   a string key is still a static key
//   two-hop chain (provider → proxy → proxy2)       ADOPT   each hop resolves against the last
//   module.exports = require('./provider')          ADOPT   iff the target is INVENTORIED — its
//                                                           surface IS this module's surface
//   module.exports = require('./elsewhere')         ESCAPE  an un-read module's surface is unknown
//   module.exports = { ...require('./provider') }   ESCAPE  which keys a spread contributes, and
//                                                           in what precedence, is not static
//   module.exports = flag ? a : b                   ESCAPE  the surface is chosen at load time
//   module.exports = Object.assign({}, require(…))  ESCAPE  same: a computed surface
//   module.exports = { [k]: mint }                  ESCAPE  a computed export KEY
//   module.exports = { get mint() { … } }           ESCAPE  a getter decides at call time
//   module.exports = { mint: p.mint }               ESCAPE  a member read the surface cannot prove
//   module.exports = someLocalName                  ESCAPE  a single default export has no key to
//                                                           publish under
//   module.exports = { make }, make defined here    ADOPT/inert — a LOCAL function, not a forward
//   module.exports = { f: function () { … } }       inert   a value DEFINED here; a client leaving
//                                                           through its body is reported by the
//                                                           ordinary accounting pass
//
// AND THE TARGET POSITION (S2-P4-F1, round-3 residual R3-2). The rows above are
// export VALUES; the left-hand side has its own forms, and it used to be
// filtered by early returns rather than answered:
//
//   module['exports'] = require('./provider')       ADOPT   a string-literal key names the same
//                                                           target `module.exports` does
//   exports['mint'] = mint                          ADOPT   likewise, under the static key
//   exports[k] = mint                               ESCAPE  a computed export TARGET
//   module.exports[k] = mint                        ESCAPE  same
//   module.exports.inner.mint = mint                ESCAPE  a nested export path; what it
//                                                           contributes is not statically known
//   module.exports.mint ||= p.mint                  ESCAPE  a compound assignment decides at load
//   module[k].mint = p.mint                         ESCAPE  a module-rooted chain whose first
//                                                           segment is NOT statically known: `k`
//                                                           may be 'exports', so it is treated as
//                                                           the export surface (round-4 review, r2)
//   module.id = …, module.paths[0] = …              —       not the export surface at all: the
//                                                           first segment off `module` is
//                                                           statically known and is not 'exports'
//
// The last rule is the only "publishes nothing quietly" case, and it is safe for
// a reason the others are not: an inline definition cannot carry provenance that
// another module already proved, and whatever its body does with a client is
// walked by `_clientSources` / `_accountFor` like any other code in the file.
//
// One more escape closes the gap between the two halves: an exported binding the
// surface could not prove, whose in-file value REACHES INTO ANOTHER MODULE
// (`const mint = require('./p')()`, `const mint = flag ? p.mint : q.mint`), is a
// forwarding form wearing a local name and escapes too. See `_exportSurface`.

// A property VALUE that DEFINES something here rather than forwarding something
// from elsewhere.
const INERT_EXPORT_VALUES = Object.freeze(new Set([
  'FunctionExpression', 'ArrowFunctionExpression', 'ClassExpression',
  'Literal', 'TemplateLiteral',
]));

function _exportKeyName(key, computed) {
  if (computed || !key) return null;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return null;
}

// `{ bindings: Map<exportKey, localName>, forward: {target, node}|null,
//    escapes: Map<node, reason> }`
function _exportShape(ast, filePath) {
  const bindings = new Map();
  const escapes = new Map();
  let forward = null;
  const escape = (node, reason) => { if (!escapes.has(node)) escapes.set(node, reason); };

  const readObject = (obj) => {
    for (const p of obj.properties || []) {
      if (p.type !== 'Property') {
        escape(p, p.type === 'SpreadElement'
          ? 'a SPREAD re-export — which keys it contributes, and which of them carry proven '
            + 'client-factory provenance, is not statically known'
          : `an export entry of type ${p.type}, a form this derivation cannot follow`);
        continue;
      }
      const key = _exportKeyName(p.key, p.computed);
      if (!key) {
        escape(p, 'a COMPUTED export key — the name this module publishes is not statically known');
        continue;
      }
      if (p.kind !== 'init') {
        escape(p, `the '${key}' export is a ${p.kind}ter, so what it hands out is decided at call time`);
        continue;
      }
      if (p.value.type === 'Identifier') { bindings.set(key, p.value.name); continue; }
      if (INERT_EXPORT_VALUES.has(p.value.type)) continue;   // defined here, not forwarded
      escape(p, `the '${key}' export is a ${p.value.type}, a forwarding form this derivation cannot prove`);
    }
  };

  // ── THE EXPORT TARGET (S2-P4-F1, round-3 residual R3-2) ───────────────────
  //
  // The matrix above enumerates export VALUES. The TARGET — the left-hand side —
  // used to be filtered by three early returns (`left.computed`, a non-Identifier
  // property, a left-hand root that was not exactly `module.exports`/`exports`),
  // and an early return is a SILENT SKIP: `module['exports'] = require('./p')`
  // published an EMPTY surface and its consumer's relay call disappeared with
  // sites:[] and ESCAPE:0 — the whole-module fail-open the round-2 review closed,
  // reached through a different spelling.
  //
  // So the default is INVERTED here rather than the enumeration extended. Once an
  // assignment is known to write the export surface (its left-hand root is
  // `module` or `exports`), every path below either RESOLVES the target or
  // ESCAPES it. A string-literal key is as statically known as an identifier, so
  // `module['exports']` and `exports['mint']` resolve; anything else — a computed
  // key, a nested export path, a compound assignment — is a visible finding.

  // The member NAME this expression selects, when it is statically known. A
  // string literal names the same member an identifier does, computed or not.
  const memberName = (member) => {
    const key = member.property;
    if (!key) return null;
    if (!member.computed && key.type === 'Identifier') return key.name;
    return (key.type === 'Literal' && typeof key.value === 'string') ? key.value : null;
  };
  const isModuleExports = (n) => !!n && n.type === 'MemberExpression'
    && n.object && n.object.type === 'Identifier' && n.object.name === 'module'
    && memberName(n) === 'exports';
  // The identifier a member chain is rooted at, together with the FIRST member
  // segment taken off that root — `module.exports.inner.mint` roots at `module`
  // and its first segment is `module.exports`. Null when the chain is not rooted
  // at an identifier at all.
  const chainRoot = (node) => {
    let cur = node;
    let first = null;
    while (cur && cur.type === 'MemberExpression') { first = cur; cur = cur.object; }
    return (cur && cur.type === 'Identifier') ? { root: cur, first } : null;
  };
  // Does this assignment target write the module's export surface?
  //
  // Decided ONCE, off the chain's ROOT and its FIRST segment, rather than per
  // spelling — a per-spelling enumeration is what let `module[k].mint = p.mint`
  // (round-4 review, r2) fall through every arm and return false, and a `false`
  // here is a SILENT SKIP before the escape-by-default region below.
  //
  //   rooted at `exports`                     → export surface, always
  //   rooted at `module`, first segment KNOWN and not 'exports'
  //     (`module.id`, `module.paths[0]`, `module.filename`)
  //                                           → provably NOT the export surface
  //   rooted at `module`, anything else — first segment 'exports', or a
  //     computed/non-literal segment whose value may be 'exports'
  //                                           → treated as the export surface,
  //                                             so it reaches a visible finding
  //   any other root                          → not this derivation's business
  const writesExportSurface = (member) => {
    const chain = chainRoot(member);
    if (!chain) return false;
    if (chain.root.name === 'exports') return true;
    if (chain.root.name !== 'module') return false;
    const first = memberName(chain.first);
    return first === null || first === 'exports';
  };

  _walk(ast, (node) => {
    if (node.type !== 'AssignmentExpression') return;
    const left = node.left;
    if (!left || left.type !== 'MemberExpression') return;
    if (!writesExportSurface(left)) return;

    // FROM HERE THE DEFAULT IS "ESCAPE". Every branch below ends in a binding, a
    // forward, an inert value, or a finding — never in silence.
    if (node.operator !== '=') {
      escape(node, 'a COMPOUND assignment to an export target, so what this module publishes '
        + 'through it is decided at load time');
      return;
    }
    const target = memberName(left);
    if (target === null) {
      escape(node, 'a COMPUTED export target — which name this module publishes through it is '
        + 'not statically known');
      return;
    }
    const obj = left.object;
    const right = _unwrap(node.right);
    if (!right) {
      escape(node, `the '${target}' export target is assigned a form this derivation cannot read`);
      return;
    }

    if (obj.type === 'Identifier' && obj.name === 'module' && target === 'exports') {
      if (right.type === 'ObjectExpression') { readObject(right); return; }
      // WHOLE-MODULE FORWARDING. The target's surface IS this module's surface —
      // but only when the target is a module the inventory has actually read,
      // which `_exportSurface` decides. Anything else is condemned there.
      const forwardTarget = _requireTarget(filePath, right);
      if (forwardTarget) { forward = { target: forwardTarget, node }; return; }
      escape(node, `module.exports is assigned a ${right.type}, so this module's export surface `
        + 'is not statically known');
      return;
    }

    const isExportsRoot = (obj.type === 'Identifier' && obj.name === 'exports')
      || isModuleExports(obj);
    if (!isExportsRoot) {
      // Export-rooted, but not at a root this derivation publishes from —
      // `module.exports.inner.mint = …`, `exports.a.b = …`. What such a write
      // contributes to the surface, and in what order, is not statically known.
      escape(node, `an export target this derivation does not recognize — the '${target}' write `
        + 'reaches through an export path whose surface contribution is not statically known');
      return;
    }
    if (right.type === 'Identifier') { bindings.set(target, right.name); return; }
    if (INERT_EXPORT_VALUES.has(right.type)) return;
    escape(node, `the '${target}' export is assigned a ${right.type}, a forwarding form this `
      + 'derivation cannot prove');
  });

  return { bindings, forward, escapes };
}

// Every in-file initializer of each name, so an exported binding the surface
// could not prove can still be asked where its value CAME FROM.
function _localInits(ast) {
  const out = new Map();
  const add = (name, node) => {
    if (!out.has(name)) out.set(name, []);
    out.get(name).push(node);
  };
  _walk(ast, (node) => {
    if (node.type === 'VariableDeclarator' && node.init) {
      const ids = new Set();
      _collectPatternBindings(node.id, ids);
      for (const id of ids) add(id.name, node.init);
    }
    if (node.type === 'AssignmentExpression' && node.operator === '='
        && node.left.type === 'Identifier') {
      add(node.left.name, node.right);
    }
  });
  return out;
}

// Does this expression reach into ANOTHER MODULE — a `require` call, or a read
// off a local name bound to one? It is the difference between an export the
// derivation could not prove because it is an ordinary local value (nothing was
// proven about it anywhere, so publishing nothing loses nothing) and one it
// could not prove because it is a forwarding form wearing a local name.
function _reachesAnotherModule(node, namespaceLocals) {
  let reaches = false;
  _walk(node, (n) => {
    if (reaches) return;
    if (n.type === 'CallExpression' && n.callee && n.callee.type === 'Identifier'
        && n.callee.name === 'require') reaches = true;
    else if (n.type === 'Identifier' && namespaceLocals.has(n.name)) reaches = true;
  });
  return reaches;
}

function _trackedParamIndexes(fn, receivers) {
  const idxs = [];
  (fn && fn.params ? fn.params : []).forEach((p, i) => { if (_paramIsTracked(p, receivers)) idxs.push(i); });
  return idxs;
}

// An INSTANCE FACTORY: an exported function whose `return { ... }` hands back
// named methods that are themselves local functions of the module. Its surface
// is the same structural question asked one level down — which of those methods
// return a client, and which accept one. `_localFunctions` is what resolves the
// property values, so a method reachable only through a getter or a property
// path is not recorded here either.
function _instanceSurface(fn, { localFns, derivedFactories, receivers }) {
  const clientMethods = [];
  const methodParams = {};
  let sawMethods = false;
  _walk(fn, (n) => {
    if (n.type !== 'ReturnStatement' || !n.argument || n.argument.type !== 'ObjectExpression') return;
    for (const p of n.argument.properties || []) {
      if (p.type !== 'Property' || p.computed) continue;
      if (p.key.type !== 'Identifier' || p.value.type !== 'Identifier') continue;
      const target = localFns.get(p.value.name);
      if (!target) continue;
      sawMethods = true;
      if (derivedFactories.has(p.value.name) && !clientMethods.includes(p.key.name)) clientMethods.push(p.key.name);
      const idxs = _trackedParamIndexes(target, receivers);
      if (idxs.length) methodParams[p.key.name] = idxs;
    }
  });
  if (!sawMethods) return null;
  return { clientMethods: clientMethods.sort(), methodParams };
}

// What this file offers other inventoried files, in serializable form (so the
// link fixpoint can compare rounds).
//
// RE-EXPORTS (S2-P4 round-1 review F2). The surface used to be computed from
// LOCAL functions only: `derivedFactories.has(local)` and `localFns.get(local)`.
// A module that imports a proven factory and passes it straight back out —
// `const { mint } = require('./provider'); module.exports = { mint }` — binds no
// local function, so it published an EMPTY surface, and provenance that the
// provider had already proven died at the proxy. The consumer's `mint()` then
// minted nothing and its relay call vanished with ESCAPE:0: a re-export, which
// is the most ordinary refactor there is, turned the guard off.
//
// So an exported binding that came IN through a require is answered by the
// surface of the module it came from — client-factory standing, tracked
// parameter positions and instance shape alike — and only when that module is
// inventoried, so nothing is ever inherited from a file this derivation has not
// read. A re-export it cannot corroborate publishes nothing, which leaves the
// consumer's use of it unattributable and therefore reported (fail closed).
//
// Round 2 (review F2) finished the job at the other end: "publishes nothing"
// was silent, and silence is what let whole-module forwarding turn the guard
// off. Every unprovable export form is now REPORTED — see `_exportShape` for
// the matrix — and this function returns those escapes alongside the surface.
function _exportSurface(analysis) {
  const {
    exportShape, localFns, derivedFactories, receivers, link, localInits,
  } = analysis;
  const escapes = new Map([...exportShape.escapes]);
  const escape = (node, reason) => { if (!escapes.has(node)) escapes.set(node, reason); };
  const empty = { clientFactoryExports: [], paramExports: {}, instanceExports: {} };

  // WHOLE-MODULE FORWARDING: `module.exports = require('./provider')`. When the
  // target is inventoried its surface IS this module's surface, adopted whole —
  // client-factory standing, tracked parameter positions and instance shapes
  // alike. When it is not, nothing is known about what this module publishes,
  // and that is a finding rather than an empty surface.
  if (exportShape.forward) {
    const { target, node } = exportShape.forward;
    if (!link.isInventoried(target)) {
      escape(node, 'a whole-module re-export of a module the inventory has not read — its export '
        + 'surface, and any client-factory provenance in it, cannot be corroborated');
      return { surface: empty, escapes };
    }
    const forwarded = link.forwardedSurface(target);
    if (!forwarded) return { surface: empty, escapes };   // not derived yet; the fixpoint reruns
    return {
      surface: {
        clientFactoryExports: [...forwarded.clientFactoryExports],
        paramExports: { ...forwarded.paramExports },
        instanceExports: { ...forwarded.instanceExports },
      },
      escapes,
    };
  }

  const clientFactoryExports = [];
  const paramExports = {};
  const instanceExports = {};
  for (const [key, local] of exportShape.bindings) {
    const reexport = link.reexportSurface(local);
    const isFactory = derivedFactories.has(local) || link.importedFactoryLocals.has(local);
    if (isFactory) clientFactoryExports.push(key);
    const fn = localFns.get(local);
    if (!fn) {
      if (reexport) {
        if (reexport.paramIdxs.length) paramExports[key] = reexport.paramIdxs;
        if (reexport.instance) instanceExports[key] = reexport.instance;
      } else if (!isFactory) {
        // Nothing here proves this export, and nothing across a boundary does
        // either. If its value nonetheless came FROM another module by a route
        // the linker could not resolve, it is a forwarding form wearing a local
        // name — the same silent drop as the object-form re-export, one step
        // further back. Report it.
        const inits = localInits.get(local) || [];
        const tainted = inits.find((init) => _reachesAnotherModule(init, link.namespaceLocals));
        if (tainted) {
          escape(tainted, `the '${key}' export is bound from another module by a route this `
            + 'derivation cannot resolve, so any provenance it carries cannot be corroborated');
        }
      }
      continue;
    }
    const idxs = _trackedParamIndexes(fn, receivers);
    if (idxs.length) paramExports[key] = idxs;
    const inst = _instanceSurface(fn, analysis);
    if (inst) instanceExports[key] = inst;
  }
  return {
    surface: { clientFactoryExports: clientFactoryExports.sort(), paramExports, instanceExports },
    escapes,
  };
}

// Build the linker for ONE file against the export surfaces derived so far.
// `fileLabel` is the INVENTORY label, not the on-disk path: the sanction table
// for injected absorptions is keyed by it so a claim keeps naming the same file
// when the mutant harness derives over relocated copies.
function _makeLink(
  { filePath, ast, parents = null },
  inventoryKeys,
  surfaces,
  fileLabel = null,
  labelKeys = new Map(),
) {
  const surfaceFor = (target) => surfaces.get(_pathKey(target)) || null;
  // The parent map of THIS ast. `_parseFile` already built one; a caller that
  // hands over a bare parse gets an equivalent one built here, because the scope
  // path of a binding cannot be derived without it.
  const parentOf = parents || (() => {
    const m = new Map();
    _walk(ast, (n, p) => m.set(n, p));
    return m;
  })();
  const nsBindings = new Map();      // local name → target module
  const namedBindings = new Map();   // local name → { target, key }
  const providers = new Map();       // local name → registered binding[]

  const bindRequire = (idNode, target) => {
    if (!idNode) return;
    if (idNode.type === 'Identifier') { nsBindings.set(idNode.name, target); return; }
    if (idNode.type !== 'ObjectPattern') return;
    for (const prop of idNode.properties || []) {
      if (prop.type !== 'Property' || prop.computed) continue;
      if (prop.key.type !== 'Identifier' || prop.value.type !== 'Identifier') continue;
      namedBindings.set(prop.value.name, { target, key: prop.key.name });
    }
  };

  _walk(ast, (node) => {
    if (node.type !== 'VariableDeclarator' || !node.init) return;
    const init = _unwrap(node.init);
    const direct = _requireTarget(filePath, init);
    if (direct) { bindRequire(node.id, direct); return; }
    // `const createClient = require('x').createClient` — a member read, no call.
    // And the two-step spelling of the same thing, `const p = require('x');
    // const createClient = p.createClient`, which is otherwise a route by which
    // an imported binding reaches the export position with no record of where it
    // came from (S2-P4 round-2 review F2). Source order binds `p` first.
    if (init.type === 'MemberExpression' && !init.computed && init.property.type === 'Identifier'
        && node.id.type === 'Identifier') {
      const t = _requireTarget(filePath, init.object);
      if (t) namedBindings.set(node.id.name, { target: t, key: init.property.name });
      else if (init.object.type === 'Identifier' && nsBindings.has(init.object.name)) {
        namedBindings.set(node.id.name, {
          target: nsBindings.get(init.object.name), key: init.property.name,
        });
      }
    }
  });

  // Which inventoried export does this callee name? Resolved through the
  // require binding, so the module path is always part of the answer.
  const exportRefOf = (callee) => {
    if (!callee) return null;
    if (callee.type === 'Identifier') return namedBindings.get(callee.name) || null;
    if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') {
      const objRaw = _unwrap(callee.object);
      const t = _requireTarget(filePath, objRaw);
      if (t) return { target: t, key: callee.property.name };
      if (objRaw.type === 'Identifier' && nsBindings.has(objRaw.name)) {
        return { target: nsBindings.get(objRaw.name), key: callee.property.name };
      }
    }
    return null;
  };

  // `const cloudSession = require('../cloud/cloud-session').createCloudSession({...})`
  // — the instance is bound to a name, and its client-returning methods are
  // known from the target file's structure.
  //
  // ── THE INJECTED-OR-MINTED FORM (U1 / R7) ──────────────────────────────────
  //
  // The controller's cloud session became INJECTABLE, so the main process can
  // hand it the ONE shared instance:
  //
  //     const cloudSession = deps.cloudSession
  //       || require('../cloud/cloud-session').createCloudSession({...});
  //
  // A `||` (or `??`) whose RIGHT operand is a recognized instance factory is
  // still that binding: on the default branch the name holds that instance's
  // surface, and on the injected branch it holds a value this file cannot see —
  // which is exactly the case that must not go unaccounted.
  //
  // ── WHY THE BINDING IS REGISTERED AS *INJECTED* (round-2 review) ───────────
  //
  // Registering it as a plain provider was NOT fail-closed, and the claim that
  // it "can only ADD sites, never remove one" was false. Provider registration
  // feeds BOTH directions of the link, and they point opposite ways:
  //
  //   mintsClient   — a provider method that returns a client makes its call a
  //                   client SOURCE. Adding a source can only ADD appearances to
  //                   account for, so recognizing the injected branch here is
  //                   strictly fail-closed. It stays.
  //   acceptsClient — a provider method that takes a client ABSORBS the client
  //                   handed to it: the appearance is accounted TRACKED and
  //                   disappears from the findings. That is a grant, and on the
  //                   injected branch it would be granted over a method body
  //                   this derivation never read. Fail-OPEN.
  //
  // The counter-example is one line of ordinary code: any future
  // `const x = deps.x || <recognized factory>()` followed by `x.method(sb)` had
  // its client consumption silently trusted, turning a previously-loud
  // ALIAS_ESCAPE quiet — the exact class of regression this file exists to make
  // impossible.
  //
  // So an injected provider MINTS but never ABSORBS, and the one grounded
  // absorption is sanctioned by name in SANCTIONED_INJECTED_ABSORPTIONS.
  //
  // DELIBERATELY NARROW: only the right operand, only of `||`/`??`, only at this
  // binding site. `_unwrap` itself is untouched, because widening it would also
  // widen `_definitelyNotClient`'s shadow exemption — a change in the fail-OPEN
  // direction, which is the one this file may never make.
  const _unwrapProviderInit = (raw) => {
    let cur = _unwrap(raw);
    let injected = false;
    for (let i = 0; cur && cur.type === 'LogicalExpression' && i < MAX_CLIMB; i += 1) {
      if (cur.operator !== '||' && cur.operator !== '??') return { node: cur, injected };
      cur = _unwrap(cur.right);
      injected = true;
    }
    return { node: cur, injected };
  };

  // ── THE BINDING'S SCOPE PATH ───────────────────────────────────────────────
  //
  // The chain of enclosing function names, module root first. This is what makes
  // a registered provider a BINDING rather than a name: two `cloudSession`
  // declarations in different functions have different paths, and the sanction
  // matches one of them. Anonymous functions contribute '<anonymous>', which no
  // sanction path names — so a binding buried in an anonymous scope can never
  // match one, which is the fail-closed direction.
  const _scopePathOf = (node) => {
    const chain = [];
    for (let cur = parentOf.get(node); cur; cur = parentOf.get(cur)) {
      if (_isFunctionNode(cur)) chain.push(_functionName(cur, parentOf.get(cur)));
    }
    return chain.reverse();
  };
  const _samePath = (a, b) => a.length === b.length && a.every((s, i) => s === b[i]);
  const _prefixOf = (a, b) => a.length <= b.length && a.every((s, i) => s === b[i]);

  // ── THE BINDING'S INIT SHAPE ───────────────────────────────────────────────
  //
  // Null unless the initializer is EXACTLY the recognized injected form
  // `<obj>.<prop> || <factory call>`; every field is read off the AST, and the
  // factory's module is the RESOLVED require target, not a spelling. A binding
  // with the sanctioned name in the sanctioned scope but a different
  // initializer — a plain call, a different deps property, a different factory —
  // produces a shape that no sanction entry matches.
  const _initShapeOf = (rawInit) => {
    const top = _unwrap(rawInit);
    if (!top || top.type !== 'LogicalExpression') return null;
    if (top.operator !== '||' && top.operator !== '??') return null;
    const left = _unwrap(top.left);
    if (!left || left.type !== 'MemberExpression' || left.computed) return null;
    if (left.object.type !== 'Identifier' || left.property.type !== 'Identifier') return null;
    const right = _unwrap(top.right);
    if (!right || right.type !== 'CallExpression') return null;
    const callee = right.callee;
    let calleeName = null;
    if (callee.type === 'Identifier') calleeName = callee.name;
    else if (callee.type === 'MemberExpression' && !callee.computed
      && callee.property.type === 'Identifier') calleeName = callee.property.name;
    if (!calleeName) return null;
    const ref = exportRefOf(callee);
    return {
      operator: top.operator,
      depsObject: left.object.name,
      depsProperty: left.property.name,
      factoryCallee: calleeName,
      factoryExportKey: ref ? ref.key : null,
      factoryModuleKey: ref ? _pathKey(ref.target) : null,
    };
  };

  _walk(ast, (node) => {
    if (node.type !== 'VariableDeclarator' || !node.init || node.id.type !== 'Identifier') return;
    const { node: init, injected } = _unwrapProviderInit(node.init);
    if (!init || init.type !== 'CallExpression') return;
    const ref = exportRefOf(init.callee);
    if (!ref) return;
    const surface = surfaceFor(ref.target);
    const inst = surface && surface.instanceExports[ref.key];
    if (!inst) return;
    const list = providers.get(node.id.name) || [];
    list.push({
      inst,
      injected,
      scopePath: _scopePathOf(node),
      initShape: _initShapeOf(node.init),
    });
    providers.set(node.id.name, list);
  });

  // Which registered bindings of this name reach THIS call site? A binding is
  // visible where its declaring scope path is a prefix of the call's path, and
  // the name resolves to the innermost visible one. A tie — two bindings of one
  // name at the same depth along this path, which the name chain cannot tell
  // apart — is reported as ambiguous, and ambiguity denies absorption.
  const providerOf = (callNode) => {
    const callee = callNode && callNode.callee;
    if (!callee || callee.type !== 'MemberExpression' || callee.computed) return null;
    if (callee.object.type !== 'Identifier' || callee.property.type !== 'Identifier') return null;
    const list = providers.get(callee.object.name);
    if (!list || !list.length) return null;
    const here = _scopePathOf(callNode);
    const visible = list.filter((e) => _prefixOf(e.scopePath, here));
    if (!visible.length) return null;
    const depth = Math.max(...visible.map((e) => e.scopePath.length));
    const governing = visible.filter((e) => e.scopePath.length === depth);
    return {
      visible,
      governing,
      ambiguous: governing.length > 1,
      name: callee.object.name,
      key: callee.property.name,
    };
  };

  // Does this registered binding's initializer match the one an entry claims?
  // The factory has to answer twice — the callee name as written, and the export
  // key of the module the require actually RESOLVES to — and the module has to
  // be the inventoried file the entry names, so a same-named factory in some
  // other module cannot inherit the claim.
  const _initMatches = (shape, want) => {
    if (!shape) return false;
    const wantKey = labelKeys.get(want.factoryModuleLabel) || null;
    return shape.operator === want.operator
      && shape.depsObject === want.depsObject
      && shape.depsProperty === want.depsProperty
      && shape.factoryCallee === want.factoryCallee
      && shape.factoryExportKey === want.factoryCallee
      && !!wantKey && shape.factoryModuleKey === wantKey;
  };

  // Is THIS absorption — this file, this exact binding (name + declaring scope
  // path + initializer shape), this method — one of the individually adjudicated
  // ones? Nothing here is class-level and nothing is name-level: a binding of the
  // sanctioned name in another scope, or with another initializer, or absorbing
  // through another method, is not sanctioned and its client stays loud.
  const absorptionSanctioned = (binding, name, key) => {
    const claims = SANCTIONED_INJECTED_ABSORPTIONS[fileLabel];
    if (!Array.isArray(claims)) return false;
    return claims.some((claim) => claim.binding === name
      && _samePath(claim.scopePath, binding.scopePath)
      && _initMatches(binding.initShape, claim.init)
      && Object.prototype.hasOwnProperty.call(claim.methods, key));
  };

  // Is this imported export a client factory this inventory can corroborate?
  // Two routes, and NEITHER is the local alias: the module is inventoried and
  // its own derivation proves the export, or the module is the real factory's
  // and the EXPORT KEY is the real factory's name.
  const corroborated = (ref) => {
    const surface = surfaceFor(ref.target);
    if (inventoryKeys.has(_pathKey(ref.target)) && surface && surface.clientFactoryExports.includes(ref.key)) {
      return true;
    }
    return (APPROVED_FACTORY_ORIGINS[ref.key] || []).some((o) => _pathKey(o) === _pathKey(ref.target));
  };

  // A required binding that carries a factory NAME on either side of the rename
  // — the export key or the local alias — has to answer for its origin.
  // Corroborated → it mints under its LOCAL name. Otherwise → demoted, and
  // every call of it is reported rather than silently dropped.
  const demotedSeeds = new Set();
  const importedFactoryLocals = new Set();
  for (const [local, ref] of namedBindings) {
    if (corroborated(ref)) { importedFactoryLocals.add(local); continue; }
    if (CLIENT_FACTORY_SEEDS.has(local) || CLIENT_FACTORY_SEEDS.has(ref.key)) demotedSeeds.add(local);
  }

  return {
    demotedSeeds,
    importedFactoryLocals,
    // Local names bound to a whole required module (`const p = require('./x')`).
    // A value read off one of these reaches into another module even when no
    // `require` token is left in the expression.
    namespaceLocals: new Set(nsBindings.keys()),
    isInventoried(target) { return !!target && inventoryKeys.has(_pathKey(target)); },
    // The surface of a module this file forwards WHOLE
    // (`module.exports = require('./provider')`). Null until that module's own
    // surface has been derived, which the inventory fixpoint reruns for.
    forwardedSurface(target) {
      if (!target || !inventoryKeys.has(_pathKey(target))) return null;
      return surfaceFor(target);
    },
    // The same question asked of a CALL rather than a binding, so the member
    // forms are covered too: `require('./outside').createClient()` and
    // `outside.createClient()` name a factory seed just as plainly as a
    // destructured import does, and neither may go quiet.
    demotedCall(callNode) {
      if (!callNode || callNode.type !== 'CallExpression') return false;
      const ref = exportRefOf(callNode.callee);
      if (!ref) return false;
      const localName = callNode.callee.type === 'Identifier' ? callNode.callee.name : null;
      if (!CLIENT_FACTORY_SEEDS.has(ref.key) && !(localName && CLIENT_FACTORY_SEEDS.has(localName))) return false;
      return !corroborated(ref);
    },
    // What an INVENTORIED module publishes for a binding this file imported and
    // is about to re-export. Null for anything else, so provenance is never
    // inherited from a file the derivation has not read.
    reexportSurface(localName) {
      const ref = namedBindings.get(localName);
      if (!ref || !inventoryKeys.has(_pathKey(ref.target))) return null;
      const surface = surfaceFor(ref.target);
      if (!surface) return null;
      return {
        isClientFactory: surface.clientFactoryExports.includes(ref.key),
        paramIdxs: surface.paramExports[ref.key] || [],
        instance: surface.instanceExports[ref.key] || null,
      };
    },
    mintsClient(callNode) {
      if (!callNode || callNode.type !== 'CallExpression') return false;
      const ref = exportRefOf(callNode.callee);
      if (ref) {
        const surface = surfaceFor(ref.target);
        if (surface && surface.clientFactoryExports.includes(ref.key)) return true;
      }
      // The MINT direction takes every VISIBLE binding of the name, not just the
      // innermost: recognizing a mint can only add client appearances to account
      // for, so the widest reading is the fail-closed one here.
      const p = providerOf(callNode);
      return !!p && p.visible.some((b) => b.inst.clientMethods.includes(p.key));
    },
    acceptsClient(callNode, idx) {
      if (!callNode || callNode.type !== 'CallExpression') return false;
      const ref = exportRefOf(callNode.callee);
      if (ref) {
        const surface = surfaceFor(ref.target);
        const idxs = surface && surface.paramExports[ref.key];
        if (idxs && idxs.includes(idx)) return true;
      }
      // The ABSORB direction is a grant, so it takes the NARROWEST reading: the
      // one binding the name resolves to here, and nothing at all when the name
      // is ambiguous at this depth.
      const p = providerOf(callNode);
      if (!p || p.ambiguous) return false;
      const binding = p.governing[0];
      // An INJECTED provider absorbs nothing unless this exact absorption has
      // been adjudicated — this binding, in this scope, with this initializer.
      // Otherwise the client stays unaccounted and is reported — loud is the
      // correct default for a surface this file's parse cannot see on the
      // injected branch.
      if (binding.injected && !absorptionSanctioned(binding, p.name, p.key)) return false;
      const idxs = binding.inst.methodParams[p.key];
      return !!idxs && idxs.includes(idx);
    },
  };
}

function _parseFile(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const ast = acorn.parse(source, { ecmaVersion: 2023, locations: true });
  const parents = new Map();
  _walk(ast, (node, parent) => { parents.set(node, parent); });
  return { filePath, source, ast, parents };
}

function _analyzeFile(parsed, {
  label = null,
  link = NO_LINK,
  sanctionedUnrouted = SANCTIONED_UNROUTED,
  sanctionedSwallowed = SANCTIONED_SWALLOWED,
} = {}) {
  const { filePath, source, ast, parents } = parsed;
  const fileLabel = label || path.basename(filePath);
  const relayHelpers = _relayHelperNames(ast);

  // Grow the seed receiver names over every aliasing form the derivation can
  // follow BEFORE any appearance is judged (F3).
  const walkAll = (visit) => _walk(ast, visit);
  //
  // Two stages, because the shadow analysis needs the derived factory set and
  // the resolution needs the shadows: resolve once to learn the factories,
  // compute the shadows from that, then resolve AGAIN with the shadows applied
  // so a reused name never registers a false alias or a false context factory.
  const first = _resolveClientNames(ast, walkAll, parents, undefined, link);
  const shadows = _resolveShadows(ast, parents, first.receivers, first.factories, first.localFns);
  const shadowed = (idNode) => _isShadowed(idNode, shadows, parents);
  const {
    receivers, factories, derivedFactories, methodNames, contextFactories, localFns,
  } = _resolveClientNames(ast, walkAll, parents, shadowed, link);
  const bindings = _bindingIdentifiers(ast);
  const aliases = [...receivers].filter((n) => !RELAY_RECEIVERS.has(n)).sort();

  const ctx = {
    parents, receivers, factories, methodNames, relayHelpers, localFns, bindings,
    contextFactories, shadows, link,
  };
  ctx.contextFactoriesFollowed = _followableContextFactories(ast, ctx);

  // The EXPORT POSITION is derived before the call sites, because it neither
  // depends on them nor may be reported any less loudly than they are: an
  // unprovable export form is an escape in the same list.
  const exportShape = _exportShape(ast, filePath);
  const localInits = _localInits(ast);
  const surfaceInput = {
    exportShape, localFns, derivedFactories, receivers, link, localInits,
  };
  const { surface: exportSurface, escapes: exportEscapes } = _exportSurface(surfaceInput);

  // Account for EVERY appearance of a client. Recognized consumptions produce a
  // site or are absorbed; everything else is an ALIAS_ESCAPE.
  const sources = _clientSources(ast, ctx);
  const tally = { SITE: 0, TRACKED: 0, GUARD: 0, DISCARDED: 0, ESCAPE: 0 };
  const siteNodes = new Map();      // CallExpression → true, deduped
  const escapeNodes = new Map();    // reported node → reason, deduped

  for (const node of sources) {
    const outcome = _accountFor(node, ctx);
    tally[outcome.kind] += 1;
    if (outcome.kind === 'SITE') siteNodes.set(outcome.call, true);
    else if (outcome.kind === 'ESCAPE' && !escapeNodes.has(outcome.at)) {
      escapeNodes.set(outcome.at, outcome.reason);
    }
  }

  // A DEMOTED seed is a call this file makes to a client-factory NAME whose
  // module cannot corroborate it. Its result is not treated as a client — so it
  // must not simply disappear: it is an appearance in its own right, and it
  // escapes.
  let demotedAppearances = 0;
  _walk(ast, (node) => {
    if (node.type !== 'CallExpression' || !node.callee) return;
    const byLocalName = node.callee.type === 'Identifier' && link.demotedSeeds.has(node.callee.name);
    // ONE test per call node, so a call that is demoted by both routes is
    // counted once and the buckets keep summing to the appearance count.
    if (!byLocalName && !link.demotedCall(node)) return;
    demotedAppearances += 1;
    tally.ESCAPE += 1;
    if (!escapeNodes.has(node)) {
      escapeNodes.set(node, 'a client-factory name required from a module the inventory cannot corroborate');
    }
  });

  // An export form the derivation could not prove is an appearance in its own
  // right too — provenance is what leaves through the export position, and a
  // form that drops it silently is the exact fail-open this unit removes.
  let exportAppearances = 0;
  for (const [node, reason] of exportEscapes) {
    exportAppearances += 1;
    tally.ESCAPE += 1;
    if (!escapeNodes.has(node)) escapeNodes.set(node, reason);
  }

  const sites = [];
  for (const node of siteNodes.keys()) {
    const callee = node.callee;
    const kind = (callee.type === 'Identifier' && relayHelpers.has(callee.name)) ? 'helper' : 'client';

    // `supabase.from('orgs').select(...)` — key the swallow allow-list on the
    // ROOT of the callee chain (`relay.heartbeat`), not the full expression. A
    // destructured method reports the key it was destructured FROM, so the
    // allow-list cannot be sidestepped by unpacking the client first.
    const calleeKey = _calleeKey(callee, methodNames);

    // Walk up: find the routing construct and the enclosing named function.
    let routed = false;
    let swallowed = false;
    let enclosing = '<module>';
    let child = node;
    for (let cur = parents.get(node); cur; child = cur, cur = parents.get(cur)) {
      if (cur.type === 'CallExpression' && cur.callee
          && cur.callee.type === 'Identifier' && cur.callee.name === ROUTING_WRAPPER) {
        routed = true;
      }
      if (cur.type === 'TryStatement' && cur.block === child && cur.handler) {
        const called = _subtreeCalls(cur.handler);
        if ([...called].some((name) => ROUTING_CALLEES.has(name))) routed = true;
        // A handler that neither classifies nor rethrows swallows the failure:
        // it never reaches a user, so it cannot misdescribe one.
        else if (!_containsThrow(cur.handler)) swallowed = true;
      }
      if (enclosing === '<module>' && _isFunctionNode(cur)) {
        const name = _functionName(cur, parents.get(cur));
        // An arrow passed straight to _relayCall is not the "enclosing function"
        // in any meaningful sense — keep looking for the real one.
        if (name !== '<anonymous>') enclosing = name;
      }
    }

    // Precedence: classified beats sanctioned-by-wrapper beats sanctioned-by-
    // swallow. Anything left over is a site whose failure can reach a user
    // wearing whatever code it happened to carry — the F3 defect.
    let verdict;
    if (routed) verdict = 'ROUTED';
    else if (Object.prototype.hasOwnProperty.call(sanctionedUnrouted, enclosing)) verdict = 'SANCTIONED';
    else if (swallowed && Object.prototype.hasOwnProperty.call(sanctionedSwallowed, calleeKey)) verdict = 'SWALLOWED';
    else verdict = 'UNROUTED';

    sites.push({
      file: fileLabel,
      line: node.loc.start.line,
      kind,
      calleeKey,
      expr: _exprText(source, node),
      enclosing,
      verdict,
    });
  }

  // An appearance this derivation cannot account for is REPORTED, never dropped.
  for (const [node, reason] of escapeNodes) {
    sites.push({
      file: fileLabel,
      line: node.loc.start.line,
      kind: 'alias',
      calleeKey: '<alias-escape>',
      expr: _exprText(source, node),
      enclosing: _enclosingFunctionName(node, parents),
      verdict: 'ALIAS_ESCAPE',
      reason,
    });
  }

  sites.sort((a, b) => a.line - b.line || a.verdict.localeCompare(b.verdict));
  const analysis = {
    source,
    relayHelpers: [...relayHelpers].sort(),
    sites,
    filePath,
    file: fileLabel,
    // Exposed so the tripwire can prove the alias resolution actually ran.
    aliases,
    clientFactories: [...factories].sort(),
    destructuredMethods: Object.fromEntries([...methodNames].sort((a, b) => a[0].localeCompare(b[0]))),
    // Exposed so the tripwire can prove the ACCOUNTING actually ran: every
    // client appearance in the file lands in exactly one of these buckets.
    accounting: {
      ...tally,
      appearances: sources.length + demotedAppearances + exportAppearances,
    },
    contextFactories: Object.fromEntries(
      [...ctx.contextFactoriesFollowed].sort().map((n) => [n, [...contextFactories.get(n)].sort()])
    ),
    shadowedNames: [...shadows.keys()].sort(),
    // Internals the cross-file surface is computed from.
    exportShape,
    exportsMap: exportShape.bindings,
    localInits,
    localFns,
    factories,
    derivedFactories,
    receivers,
    link,
    exportSurface,
  };
  return analysis;
}

// Single-file derivation. Unchanged in behaviour: no other file is in scope, so
// nothing crosses a boundary, and the controller's sanction claims apply.
function deriveRelayCallSites({ filePath = CONTROLLER_PATH } = {}) {
  return _analyzeFile(_parseFile(filePath), { label: path.basename(filePath) });
}

// ── THE MERGED INVENTORY ────────────────────────────────────────────────────
//
// Every inventoried file that EXISTS is parsed, linked against the others'
// export surfaces, and accounted; the results are merged into one inventory so
// a client that moves between two inventoried files loses no call site and
// gains no escape. The link is computed to a fixpoint (bounded) because one
// file's surface can depend on another's — a file whose own provenance arrives
// across a boundary.
function deriveRelayInventory({ inventory = INVENTORY } = {}) {
  const entries = inventory.filter((e) => fs.existsSync(e.path));
  const parsed = entries.map((e) => ({ entry: e, parsed: _parseFile(e.path) }));
  const inventoryKeys = new Set(entries.map((e) => _pathKey(e.path)));
  // Inventory LABEL → resolved path key. A sanction claim names the module its
  // factory must come from by label, so the claim keeps naming the same module
  // when the mutant harness derives over relocated copies.
  const labelKeys = new Map(entries.map((e) => [e.label, _pathKey(e.path)]));

  let surfaces = new Map();
  let analyses = [];
  // Provenance can travel one file per round (A proves it, B re-exports it, C
  // consumes it), so the bound scales with the inventory rather than sitting at
  // a constant that a third inventoried file would silently outgrow.
  const rounds = Math.max(4, entries.length + 2);
  for (let round = 0; round < rounds; round += 1) {
    analyses = parsed.map(({ entry, parsed: p }) => _analyzeFile(p, {
      label: entry.label,
      link: _makeLink(p, inventoryKeys, surfaces, entry.label, labelKeys),
      sanctionedUnrouted: entry.sanctionedUnrouted,
      sanctionedSwallowed: entry.sanctionedSwallowed,
    }));
    const next = new Map(analyses.map((a) => [_pathKey(a.filePath), a.exportSurface]));
    const stable = JSON.stringify([...surfaces].sort()) === JSON.stringify([...next].sort());
    surfaces = next;
    if (stable) break;
  }

  const order = new Map(entries.map((e, i) => [e.label, i]));
  const sites = analyses.flatMap((a) => a.sites)
    .sort((a, b) => (order.get(a.file) - order.get(b.file))
      || a.line - b.line
      || a.verdict.localeCompare(b.verdict));

  const accounting = analyses.reduce((acc, a) => {
    for (const key of Object.keys(acc)) acc[key] += a.accounting[key];
    return acc;
  }, { SITE: 0, TRACKED: 0, GUARD: 0, DISCARDED: 0, ESCAPE: 0, appearances: 0 });

  const union = (key) => [...new Set(analyses.flatMap((a) => a[key]))].sort();

  return {
    sites,
    accounting,
    files: analyses.map((a) => a.file),
    filePaths: analyses.map((a) => a.filePath),
    byFile: Object.fromEntries(analyses.map((a) => [a.file, a])),
    relayHelpers: union('relayHelpers'),
    aliases: union('aliases'),
    clientFactories: union('clientFactories'),
    shadowedNames: union('shadowedNames'),
    destructuredMethods: Object.assign({}, ...analyses.map((a) => a.destructuredMethods)),
    contextFactories: Object.assign({}, ...analyses.map((a) => a.contextFactories)),
  };
}

module.exports = {
  deriveRelayCallSites, deriveRelayInventory,
  SANCTIONED_UNROUTED, SANCTIONED_SWALLOWED,
  CLOUD_SESSION_SANCTIONED_UNROUTED, CLOUD_SESSION_SANCTIONED_SWALLOWED,
  SANCTIONED_INJECTED_ABSORPTIONS,
  RELAY_HELPER_MODULES, RELAY_RECEIVERS, CLIENT_FACTORY_SEEDS,
  APPROVED_FACTORY_ORIGINS, INVENTORY,
  ROUTING_CALLEES, ROUTING_WRAPPER, CONTROLLER_PATH, CLOUD_SESSION_PATH,
  LEGACY_TRANSPORT_RECEIVER,
};
