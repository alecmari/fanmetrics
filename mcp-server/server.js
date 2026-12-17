#!/usr/bin/env node
'use strict';

// Fanmetrics — READ-ONLY MCP server (stdio transport).
//
// Implements the Model Context Protocol over newline-delimited JSON-RPC 2.0 on
// stdin/stdout, exposing ONLY read tools (the SQLite handle is opened read-only;
// no write tools are registered). Zero external dependencies — uses Node's
// built-in node:sqlite. Logs go to stderr ONLY; stdout carries protocol frames.
//
// Run:  SA_DB_PATH=/path/to/fanmetrics.sqlite node mcp-server/server.js
// (defaults to the Electron userData DB when SA_DB_PATH is unset.)

const { openDb, resolveDbPath, tools } = require('./tools');

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'fanmetrics', version: '0.1.0' };

// ── Tool registry: name → { description, inputSchema, run } ──────────────────
const ACCOUNT = { type: 'string', description: 'Artist/account id (from list_artists).' };
const ASOF = { type: 'string', description: 'Optional YYYY-MM-DD cutoff; defaults to today. Returns the latest data on/before this date.' };

const REGISTRY = {
  list_artists: {
    description: 'List all artists/accounts (id, name, archived flag). Start here to get an accountId.',
    inputSchema: { type: 'object', properties: {} },
    run: (a) => tools.listArtists(DB, a),
  },
  list_personas: {
    description: 'List personas for an account (e.g. "Elias Thorne III" vs "Mr. Synth Man"). Personas split the platform accounts.',
    inputSchema: { type: 'object', properties: { accountId: ACCOUNT }, required: ['accountId'] },
    run: (a) => tools.listPersonas(DB, a),
  },
  list_platforms: {
    description: 'List the platform accounts wired to an artist (platform_key, base_platform, username, persona).',
    inputSchema: { type: 'object', properties: { accountId: ACCOUNT }, required: ['accountId'] },
    run: (a) => tools.listPlatforms(DB, a),
  },
  get_followers: {
    description: 'Latest follower count per platform for an artist (uses the displayed/overridden value), with persona + source.',
    inputSchema: { type: 'object', properties: { accountId: ACCOUNT, asOf: ASOF }, required: ['accountId'] },
    run: (a) => tools.getFollowers(DB, a),
  },
  get_listeners: {
    description: 'Latest listener metrics per platform (Spotify monthly listeners, etc.) for an artist.',
    inputSchema: { type: 'object', properties: { accountId: ACCOUNT, asOf: ASOF }, required: ['accountId'] },
    run: (a) => tools.getListeners(DB, a),
  },
  list_releases: {
    description: 'List an artist\'s releases (id, title, type, release date).',
    inputSchema: { type: 'object', properties: { accountId: ACCOUNT }, required: ['accountId'] },
    run: (a) => tools.listReleases(DB, a),
  },
  get_release_metrics: {
    description: 'Cumulative per-platform metrics for one release as of a date: streams, playlist adds, saves, Shazams, purchases, + total streams.',
    inputSchema: { type: 'object', properties: { accountId: ACCOUNT, releaseId: { type: 'string' }, asOf: ASOF }, required: ['accountId', 'releaseId'] },
    run: (a) => tools.getReleaseMetrics(DB, a),
  },
  list_posts: {
    description: 'List an artist\'s social posts in a date window with their latest views/likes/comments/shares. Use since/until (YYYY-MM-DD) for a week.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: ACCOUNT,
        since: { type: 'string', description: 'YYYY-MM-DD lower bound on published_at.' },
        until: { type: 'string', description: 'YYYY-MM-DD upper bound on published_at.' },
        platform: { type: 'string', description: 'Optional base platform filter (tiktok/instagram/facebook/youtube).' },
        limit: { type: 'number', description: 'Max posts (default 100, max 500).' },
      },
      required: ['accountId'],
    },
    run: (a) => tools.listPosts(DB, a),
  },
  get_post: {
    description: 'A single post with its full metric history (every capture).',
    inputSchema: { type: 'object', properties: { postId: { type: 'number' } }, required: ['postId'] },
    run: (a) => tools.getPost(DB, a),
  },
  describe_schema: {
    description: 'Describe the SQLite schema — all tables + columns, or one table\'s columns. Useful for ad-hoc queries.',
    inputSchema: { type: 'object', properties: { table: { type: 'string', description: 'Optional table name; omit for the full schema.' } } },
    run: (a) => tools.describeSchema(DB, a),
  },
  run_select: {
    description: 'Run a read-only SELECT / WITH / PRAGMA / EXPLAIN query and return rows (single statement; capped). For open-ended analysis.',
    inputSchema: {
      type: 'object',
      properties: { sql: { type: 'string' }, limit: { type: 'number', description: 'Max rows (default 200, max 1000).' } },
      required: ['sql'],
    },
    run: (a) => tools.runSelect(DB, a),
  },
  weekly_sweep: {
    description: 'COMPOSITE: everything needed to fill a new weekly report row for an artist — followers per platform (with week delta + persona split), listener metrics, per-release cumulative streams (Spotify + Apple incl. Shazams/purchases) with week deltas, the catalog total, posts published this week, and a coverage report of what the app supplies vs what stays manual.',
    inputSchema: { type: 'object', properties: { accountId: ACCOUNT, weekOf: { type: 'string', description: 'YYYY-MM-DD of the report row; defaults to today. Delta is vs 7 days prior.' } }, required: ['accountId'] },
    run: (a) => tools.weeklySweep(DB, a),
  },
};

// ── DB handle (opened once, read-only) ───────────────────────────────────────
let DB = null;
function ensureDb() {
  if (DB) return;
  const dbPath = resolveDbPath();
  DB = openDb(dbPath);
  process.stderr.write(`[fanmetrics-mcp] read-only DB: ${dbPath}\n`);
}

// ── JSON-RPC framing (newline-delimited) ──────────────────────────────────────
function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function replyError(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;

  if (method === 'initialize') {
    return reply(id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
  }
  if (method === 'notifications/initialized' || method === 'initialized') {
    return; // notification — no response
  }
  if (method === 'ping') {
    return reply(id, {});
  }
  if (method === 'tools/list') {
    const list = Object.entries(REGISTRY).map(([name, def]) => ({
      name, description: def.description, inputSchema: def.inputSchema,
    }));
    return reply(id, { tools: list });
  }
  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    const def = REGISTRY[name];
    if (!def) return reply(id, { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true });
    try {
      ensureDb();
      const result = def.run(args);
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
    } catch (err) {
      return reply(id, { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true });
    }
  }
  // Unknown method
  if (isRequest) replyError(id, -32601, `Method not found: ${method}`);
}

// ── stdin reader ──────────────────────────────────────────────────────────────
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (_) { continue; }
    try { handle(msg); } catch (err) {
      if (msg && msg.id != null) replyError(msg.id, -32603, `Internal error: ${err.message}`);
    }
  }
});
process.stdin.on('end', () => process.exit(0));
process.stderr.write('[fanmetrics-mcp] ready (stdio)\n');
