# Register an external remote MCP server

## Set up

For third-party **remote** MCP servers (an `https://…` endpoint authenticated by a bearer token) that aren't part of a first-party pack — e.g. a log platform's hosted MCP. The entry lands in `$MCP_FILE`, the token in `$SECRETS_ENV`, always via the hardened wrapper below. Never register a remote server bare or hand-roll a wrapper.

**Why the wrapper is hardened:** `mcp-remote` (the stdio↔remote bridge) treats a 401 as "start interactive OAuth" — it registers a client and opens an authorize URL in the operator's browser, and it has no flag to disable that. A wrapper that execs it with a silently-empty token turns a missing secrets file into a browser-tab storm: every session spawns the server, every restart opens a fresh tab. Four rules make that impossible:

1. **Fail fast on an empty credential.** Test the env var and `exit 1` with a loud stderr line *before* exec'ing the client. Worst case is a failed server in `/mcp`; interactive auth can never run.
2. **No `$PWD` fallback for the secrets path.** Sessions launch from subdirectories of the HOME. The fallback chain ends at the **absolute HOME path**, embedded at authoring time — `.mcp.json` is machine-local, so a literal path is correct.
3. **Pin the client version.** Unpinned `npx -y mcp-remote` re-resolves latest each spawn and drifts behavior between sessions.
4. **Bare `$VAR` only, never `${…}`.** The Claude Code host interpolates `${VAR}` in `.mcp.json` *before* the shell sees the command, so `${A:-B}` silently becomes empty text. All shell logic uses bare `$VAR` + `[ -z ]` chains.

(Why not Claude Code's native `"type": "http"` remote config? It avoids `mcp-remote` entirely, but its `headers` can only expand tokens from the host process env — the credential would have to move out of the deny-gated `.state/secrets/.env` into `settings.local.json`. The wrapper keeps secrets where they belong.)

**Walk:**

1. Collect: server name (kebab-case, e.g. `acme-telemetry`), remote URL, and secret key name (upper-snake, `MCP_<NAME>_TOKEN` convention).
2. Following §D.1, tell the user to add the `MCP_<NAME>_TOKEN=<value>` line in their editor — same never-in-chat rule as every other credential.
3. Merge this entry into `$MCP_FILE` (create `{"mcpServers": {}}` if the file is missing; never clobber existing servers), substituting `<server-name>`, `<TOKEN_KEY>`, `<REMOTE_URL>`, and the literal resolved `$HOME_DIR`:

```json
"<server-name>": {
  "command": "sh",
  "args": [
    "-c",
    "set -a; d=\"$AGENT_HOME\"; [ -z \"$d\" ] && d=\"<HOME_DIR>\"; f=\"$d/.state/secrets/.env\"; [ -f \"$f\" ] && . \"$f\"; set +a; [ -z \"$<TOKEN_KEY>\" ] && { echo \"<server-name>: <TOKEN_KEY> empty (secrets not loaded from $f) — refusing to start so mcp-remote can't open browser OAuth\" >&2; exit 1; }; exec npx -y mcp-remote@0.1.37 <REMOTE_URL> --header \"Authorization: Bearer $<TOKEN_KEY>\""
  ]
}
```

   **Native Windows** (no WSL2 — WSL2 homes use the POSIX form above as-is): same four rules, expressed in pwsh 7+ (`pwsh`, never `powershell.exe`, per the platform doctrine). Unverified on a real Windows box — it follows the house native-Windows pattern and fails loud if `pwsh` is absent:

```json
"<server-name>": {
  "command": "pwsh",
  "args": [
    "-NoProfile",
    "-Command",
    "$d = $env:AGENT_HOME; if (-not $d) { $d = '<HOME_DIR>' }; $f = Join-Path $d '.state/secrets/.env'; if (Test-Path $f) { Get-Content $f | ForEach-Object { if ($_ -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { Set-Item ('Env:' + $Matches[1]) $Matches[2] } } }; if (-not $env:<TOKEN_KEY>) { [Console]::Error.WriteLine('<server-name>: <TOKEN_KEY> empty (secrets not loaded from ' + $f + ') - refusing to start so mcp-remote cannot open browser OAuth'); exit 1 }; npx -y mcp-remote@0.1.37 <REMOTE_URL> --header ('Authorization: Bearer ' + $env:<TOKEN_KEY>)"
  ]
}
```

4. Parse-check the result (`bun -e 'JSON.parse(...)'` — silent parsers fake green).
5. Tool permissions, if the operator wants any pre-granted, use the plain `mcp__<server-name>__<tool>` form (§E) — HOME-registered servers don't get the plugin namespace prefix.
6. **On a home wired for Codex** (`.codex/hooks.json` exists), record the operator's yes. Claude Code asks about a new server itself; Codex never does, so the home passes on only an approved one. Ask once: "Let this agent use `<server-name>` (`<REMOTE_URL>`)?" On a yes, add the name to `enabledMcpjsonServers` in `$SETTINGS_FILE`, the key Claude Code keeps the same answer in, then call `codex_setup` and check that its report's `profile.servers` lists it. A no leaves it out of Codex.
7. Start a new session to pick the server up. If the token line isn't filled yet, the server shows as failed in `/mcp` with the stderr message above — expected, harmless, and exactly the failure mode the wrapper guarantees.
