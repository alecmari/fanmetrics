# Fanmetrics — read-only MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that exposes
the Fanmetrics SQLite database to Claude as **read-only** tools. It opens
the database with `node:sqlite` in `readOnly` mode — it can never write, and no
write tools are registered. Zero dependencies (uses Node's built-in
`node:sqlite`; requires Node ≥ 22).

Two intended uses:

1. **Weekly analytics sweep** — `weekly_sweep` assembles everything needed to
   fill a new row of the social-media report (followers per platform with
   week-over-week deltas + persona split, listener metrics, per-release
   cumulative streams with deltas, the catalog total, posts published this week)
   and reports **coverage** (what the app supplies vs. what still has to be
   entered by hand).
2. **Future coding sessions** — granular reads (`describe_schema`, `run_select`,
   `list_*`, `get_*`) so an agent can inspect real data and the live schema.

## Tools

| Tool | What it returns |
|------|-----------------|
| `list_artists` | All artists/accounts (id, name). Start here. |
| `list_personas` | Personas for an account (e.g. "Elias Thorne III" vs "Mr. Synth Man"). |
| `list_platforms` | Platform accounts wired to an artist (+ persona). |
| `get_followers` | Latest follower count per platform (displayed/overridden value + source). |
| `get_listeners` | Latest listener metrics per platform (Spotify monthly listeners, …). |
| `list_releases` | An artist's releases. |
| `get_release_metrics` | Cumulative per-platform metrics for one release (streams, playlist adds, saves, Shazams, purchases) + total. |
| `list_posts` | Social posts in a date window with latest views/likes/comments/shares. |
| `get_post` | One post + full metric history. |
| `describe_schema` | All tables + columns, or one table's columns. |
| `run_select` | Read-only `SELECT`/`WITH`/`PRAGMA`/`EXPLAIN` (single statement, capped). |
| `weekly_sweep` | **Composite** — a complete weekly report row + coverage report. |

`asOf` / `weekOf` accept `YYYY-MM-DD` and default to today; values are the latest
data on or before that date. Stream metrics are cumulative running totals, so
`weekDelta = this week − prior week (7 days earlier)`.

## Run it

```bash
# Defaults to the live Electron userData DB:
#   ~/Library/Application Support/fanmetrics/fanmetrics.sqlite
node mcp-server/server.js

# Or point at a specific DB (e.g. an export/backup):
SA_DB_PATH=/path/to/fanmetrics.sqlite node mcp-server/server.js
```

It speaks JSON-RPC 2.0 over stdio (newline-delimited). Logs go to **stderr**;
stdout carries only protocol frames.

## Configure in Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "fanmetrics": {
      "command": "node",
      "args": ["/path/to/fanmetrics/mcp-server/server.js"]
    }
  }
}
```

Restart Claude Desktop. Then ask, e.g.:

> "Use fanmetrics: run a weekly_sweep for Elias Thorne and draft the new
> report row for tomorrow."

## Configure in Claude Code

```bash
claude mcp add fanmetrics -- node "/path/to/fanmetrics/mcp-server/server.js"
```

## Safety

- The SQLite handle is opened `{ readOnly: true }` — writes throw at the driver.
- No write/scrape/delete tools are registered.
- `run_select` additionally rejects anything that isn't a single read statement.
- Safe to run while the Electron app is open (SQLite handles concurrent readers).

## Tests

`node --test tests/mcp-tools.test.js` — seeds a temp DB, reopens it read-only,
and exercises every tool incl. the `weekly_sweep` deltas and the `run_select`
guard.
