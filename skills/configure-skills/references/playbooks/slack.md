# Slack pack

## Set up

Gives the agent read-only Slack through the `slack_*` MCP tools, in every workspace the operator signs in to: the `slack` skill's pulses, the attention queue's `Replies I owe` and `External threads waiting`, and sync's `🔔 Slack` block. Each operator authorizes their own Slack account with a **user token via PKCE OAuth**, once per workspace: the agent sees only the channels that account can see. No bot, no DM scope, no write scope. Reads run in the unsandboxed MCP server, which can read the deny-gated sign-ins; only each `auth` runs in a terminal.

If `slack_whoami` lists a workspace with `ok: true`, the pack is set up: offer **Add another workspace** (below) or **Remove** instead of walking it again. A row for `slack-tokens.json` is a sign-in from before 1.4.0: run `/agentlayer:upgrade`, which moves it, rather than signing in again.

**(0) Find the Slack app's Client ID.** Read `AGENT_SLACK_CLIENT_ID` from `$SETTINGS_FILE` `env` (only that key). If it's set and not empty, a teammate or an earlier run already created the app: skip to (1). Otherwise ask with `AskUserQuestion`: **"Does your Slack workspace already have an app for the agent?"**, with the options *Yes, I have its Client ID* / *No, walk me through creating one* / *Skip Slack for now*.

For *No*, hand over these steps verbatim. They're done once per app, by anyone allowed to create apps in that workspace:

> 1. Open <https://api.slack.com/apps> → **Create New App** → **From scratch**. Name it after your agent and pick your workspace.
> 2. **OAuth & Permissions** → **User Token Scopes** (not Bot Token Scopes): add `channels:history`, `channels:read`, `groups:history`, `groups:read`, `users:read` and `search:read`. Nothing else: The agent refuses a token with any write or DM scope.
> 3. **OAuth & Permissions** → **Redirect URLs**: add `http://localhost`.
> 4. **OAuth & Permissions** → **Advanced token security via PKCE**: turn it **on**. Slack says this can't be undone, and it's what lets the agent sign in without a client secret.
> 5. **Basic Information** → copy the **Client ID** (it's public, not a secret) and paste it here.
> 6. If your workspace requires admin approval, **Install to Workspace** and have an admin approve it once. Teammates don't need to repeat any of this.

With a Client ID in hand (pasted, or from *Yes*), plant it in `$SETTINGS_FILE` `env` as `AGENT_SLACK_CLIENT_ID` with §D.2 **Set value**: it's the default app every new sign-in uses. *Skip* ends the walk with nothing granted.

**(1) Grant** via §E: the seven read tools `mcp__plugin_agentlayer_agent__slack_whoami`, `..._slack_channels`, `..._slack_history`, `..._slack_batch_history`, `..._slack_thread`, `..._slack_search` and `..._slack_waiting`; `WebFetch(domain:slack.com)` (follows a pasted permalink, which without Slack cookies only ever reaches public pages); and `Skill(agentlayer:slack)`, so the skill runs on "slack pulse" without a confirm prompt.

**(2) Sign in, from a terminal outside the agent.** The OAuth callback binds a localhost port, which the sandbox blocks, so the operator runs it. Resolve the CLI path first:

```bash
AGENT_CLI="<plugin root>/src/cli.ts"
test -f "$AGENT_CLI" || echo "AGENT_CLI_MISSING: $AGENT_CLI"
```

Then hand over, with both paths filled in:

> **Slack sign-in, in your own terminal (about 30 seconds)**
>
> 1. Open a new terminal window, not this session.
> 2. Paste: `( cd <HOME_DIR> && bun <AGENT_CLI> slack auth )`
> 3. Your browser opens Slack's authorize page. Pick the workspace (top right) if you're in several, click **Allow**, then close the tab once it says you're signed in.
> 4. The terminal prints `{"ok": true, "workspace": …}`. Come back and say **done** (or paste the error).

Wait for the answer. On an error, explain it (common: `AGENT_SLACK_CLIENT_ID` not loaded yet, which a relaunch fixes; PKCE left off; the app awaiting admin approval; the app not installable in that workspace, which is **Add another workspace** below) and stop the walk. The sign-in lands in `<HOME>/.state/secrets/slack/<team id>.json` (mode `0600`), one file per workspace.

**(3) Verify** with `slack_whoami` (a relaunch may be needed first for the new grants and env key to load). It returns `connected: true` and lists the workspace with `ok: true`, the Slack identity and the granted scopes; `connected: false` means the sign-in didn't land, so ask for the terminal's output.

**(4) Bootstrap the channel map** for each workspace that has none, with the `slack` skill's first-run bootstrap: `slack_channels` with that `workspace`, the three-tier classification, sections `Team`, `External`, `Reference (opt-in)`, `Uncategorized`, written to `<HOME>/knowledge/concepts/slack-channels-<workspace>.md` with `slack_team: <team id>` in its frontmatter. A map that already names the workspace is the operator's: leave it and say so. Sections that come out empty stay in the file.

**(5) Summary:**

```
✅ Slack pack activated.

Client ID:          AGENT_SLACK_CLIENT_ID in settings.local.json (public, not a secret)
Tool permissions:   slack_whoami, slack_channels, slack_history, slack_batch_history, slack_thread, slack_search, slack_waiting · WebFetch(domain:slack.com) · Skill(agentlayer:slack)
Signed in:          <workspace as @user | deferred | failed: <error>> (one line per workspace)
Sign-ins:           <HOME>/.state/secrets/slack/<team id>.json (0600, one per workspace)
Channel maps:       <HOME>/knowledge/concepts/slack-channels-<workspace>.md (<bootstrapped, N channels | already there, left alone>)

Try: "slack pulse", or paste a channel link. The attention queue and sync now show the replies you owe, external threads waiting an hour or more, and channels you join that a map doesn't list yet, in every workspace.
Refresh tokens expire after 30 days unused; sign in again with `bun <AGENT_CLI> slack auth --team=<team id>`.
To add another workspace later: /agentlayer:configure-skills → Slack → Add another workspace.
```

## Add another workspace

Every workspace is its own sign-in; the others keep working. The question is only which Slack app signs in there.

1. **Try the default app first.** It works in the new workspace when the app is distributed: at <https://api.slack.com/apps> → the app → **Manage Distribution** → **Activate Public Distribution** (it stays unlisted; this only lets other workspaces install it). If the checklist refuses (Slack asks for HTTPS redirect URLs for distributed apps, and whether it accepts `http://localhost` on a PKCE app isn't confirmed), go to step 2. Otherwise hand over step (2) above unchanged and pick the new workspace on Slack's page.
2. **Else, an app in that workspace.** Hand over the six creation steps from (0) for the new workspace, then the sign-in with its Client ID: `( cd <HOME_DIR> && bun <AGENT_CLI> slack auth --client-id=<its Client ID> )`. That workspace's sign-in remembers its app, so its refreshes and later sign-ins (`--team=<team id>`) use it; `AGENT_SLACK_CLIENT_ID` stays the default.
3. A workspace that requires admin approval needs it either way: someone who runs that workspace approves the app once. A partner's or alumni workspace is theirs to approve.
4. Then (3) Verify and (4) Bootstrap for the new workspace, and its line in the summary.

## Remove

- **One workspace:** `AskUserQuestion` which, from `slack_whoami`'s list. The sign-ins are deny-gated, so hand the operator `rm -f <HOME_DIR>/.state/secrets/slack/<team id>.json` to run themselves. Its channel map stays: it's the operator's. To revoke on Slack's side too: that workspace's **Authorized apps** settings → the app → **Revoke**.
- **The whole pack:** revoke the seven `slack_*` tool grants (`slack_whoami`, `slack_channels`, `slack_history`, `slack_batch_history`, `slack_thread`, `slack_search`, `slack_waiting`), `WebFetch(domain:slack.com)` and `Skill(agentlayer:slack)` from `permissions.allow` (§E remove helper). Then `AskUserQuestion`: "Delete your local Slack sign-ins in `<HOME>/.state/secrets/slack/`?" (Yes/No); on yes hand over `rm -rf <HOME_DIR>/.state/secrets/slack` to run themselves. Sign-ins are per account, so teammates are unaffected.
- `AGENT_SLACK_CLIENT_ID` and the `slack-channels*.md` maps stay: the first is public and shared by the workspace, the second the operator's.
