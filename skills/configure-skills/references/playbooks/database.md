# Database pack

## Set up

Connects the agent to one or more Postgres databases. Three read-only MCP tools (`database_list`, `database_schema`, `database_query`) plus one write tool, `database_fork` (clones a database via `CREATE DATABASE ... TEMPLATE` so you can make risky schema changes off a scratch copy — local servers only, remote hosts refused), are bundled with the plugin; this walk grants their permissions and sets up an **arbitrary number** of connections. Each connection is an `AGENT_DB_<NAME>` line whose value is a Postgres connection string. The connection string carries credentials, so it is **sensitive** — it lives in `.state/secrets/.env` (loaded into the environment at boot, where the db tools discover it); the walk only ensures that store exists, and the user adds the `AGENT_DB_<NAME>=<connection string>` line in their editor, never in chat.

> **Never prompt for connection-string values in chat.** A Postgres URL embeds a password (`postgres://user:pass@host/db`). The walk collects connection *names* only and surfaces *which* `AGENT_DB_<NAME>` keys to fill in `<HOME>/.state/secrets/.env`. The session-capture redactor masks DB URLs (and exact-matches `.state/secrets/.env` values) as defense-in-depth, but the safe move is to keep the value off the wire entirely.

**(1) Grant the db tool permissions.** Add all four to `permissions.allow` via §E. The first three are read-only; `database_fork` is the one write tool — it only acts on a local server (remote hosts refused) and clones rather than mutating existing data, so granting it with the pack is fine:
- `mcp__plugin_agentlayer_agent__database_list`
- `mcp__plugin_agentlayer_agent__database_query`
- `mcp__plugin_agentlayer_agent__database_schema`
- `mcp__plugin_agentlayer_agent__database_fork`

**(2) Collect connection names.** `AskUserQuestion` (or free-text):

> **Which databases do you want to connect?**
> Give each a short connection name (lowercase, e.g. `app`, `analytics`, `local`). You can list several comma-separated, and add more later by re-running this walk. The name is just a label — you'll paste the actual connection string into your editor afterward.

For each name the user gives:
- Normalize it the way the tool resolves connections: upper-case and replace every non-alphanumeric character with `_`, then prefix `AGENT_DB_`. So `analytics` → `AGENT_DB_ANALYTICS`, `read-replica` → `AGENT_DB_READ_REPLICA`. (This matches `dbEnvKeyFor` in the plugin's `src/shared/env.ts`; the tool lowercases the suffix back to the connection name.)
- Following §D.1, tell the user to add an `AGENT_DB_<NAME>=<connection string>` line to `.state/secrets/.env` in their editor. Claude doesn't read/write the gated file, so re-running to add a connection just surfaces the line(s) to add — it never clobbers existing ones.

If the user adds zero connections, still grant the tool permissions and note that `database_list` will report none until they add an `AGENT_DB_<NAME>` env var.

**(3) Summary:**

```
✅ Database pack activated.

Tool permissions granted:  database_list, database_query, database_schema  (read-only) + database_fork  (local clone)
Connection lines to add:   AGENT_DB_<NAME1>, AGENT_DB_<NAME2>  (add to .state/secrets/.env)

Each line is a Postgres connection string, e.g.:
  AGENT_DB_APP=postgres://user:pass@localhost:5432/app_dev

Add these lines in <HOME>/.state/secrets/.env — never paste them into chat.
Relaunch Claude Code, then run database_list to confirm the agent sees them.
Add more connections any time by re-running this walk.
```

## Remove

- Revoke the db tool grants from `permissions.allow` (§E remove helper): `database_list`, `database_query`, `database_schema`, `database_fork`. Always-on core stays.
- `AskUserQuestion`: "Also remove your `AGENT_DB_*` connection lines from `.state/secrets/.env`?" (Yes / No). Claude can't read the gated file, so it can't list them — if yes, tell the user to delete any `AGENT_DB_*` lines they no longer want from `.state/secrets/.env` in their editor, the way §D.1's Remove says (a line reading `@secret:…` goes with `keys delete` instead), and warn that removing one discards a connection string. If no, leave them (harmless once the perms are revoked).
