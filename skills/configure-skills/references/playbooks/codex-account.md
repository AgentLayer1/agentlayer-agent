# Codex account: run this agent on its own ChatGPT account

Codex has one sign-in per computer, so every agent uses it. An agent can have its own: a Codex folder inside its home,
`.codex/account/`, with its own sign-in and sessions. The operator starts it with `agent --codex`. Their own Codex
settings, profiles, hooks, rules, agents, skills and plugins stay in effect there, linked rather than copied, and the
home's own `.codex/config.toml` still wins over them.

It is typed in the home's top folder. Anywhere else, or in a home without an account of its own, it starts plain
`codex` on the main account.
Whatever follows it goes to Codex (`agent --codex login`, `agent --codex resume <id>`).

## Rules

- **The operator runs each command in their own terminal**, not this chat: signing in opens a browser, and your shell
  can't write their shell profile or the account folder. Hand over every line ready to paste, with this home's
  absolute path and the plugin root filled in.
- **Never open the account folder's `auth.json`.** Codex keeps the sign-in in the system's keychain and falls back to
  that file where there is none; the home's settings block it.
- **Any ChatGPT plan works.** The same account may be used for several agents; two accounts need two sign-ins.
- **macOS and Linux only** for now. On Windows, say so and stop.
- **Never a home that syncs** (iCloud, Dropbox): Codex keeps open databases in the folder. The script refuses one.

## Set up

1. Say what it does in two lines, then walk the steps one at a time, waiting for each.
2. **Make the folder and set up `agent`:** hand over one line:
   `bun "<plugin root>/skills/configure-skills/scripts/codex-account.ts" --home="<home>"`. It brings the home's settings
   and Codex wiring up to date, as an upgrade does, and prints what changed and the lines that put the files back. Then
   it makes and links the folder, checks that Codex loads the operator's settings from it, and puts the current `agent`
   function in the profile their shell reads, with a copy of the profile in this home's
   `.state/updates/agent-command-<time>/`. When Codex can't load the settings, it names the file: a path that isn't
   complete in the operator's own Codex settings, for them to spell out.
3. **Sign in:** in a new terminal, `cd "<home>" && agent --codex login`. The browser signs in whichever ChatGPT account
   it is on, so switch there first if it isn't this agent's.
4. **Start it:** `agent --codex`. Codex may ask once more to trust hooks of the operator's own, seen from the new folder.
   `/status` names the account.
5. **In cmux**, a Codex button that runs `codex` still uses the main account. Run
   `bun "<plugin root>/src/cli.ts" workstations cmux settings --file=cmux --host=codex` and show what it prints. When it
   says the codex button is set differently, the operator changes `actions.codex.command` in `~/.config/cmux/cmux.json`
   to `agent --codex`; it starts plain `codex` for every other agent.

Typing `codex` instead still uses the main account, and the agent's first message warns about it. Sessions from before
the switch stay with the main account: they resume with `codex resume <id>`. A home moved to another folder or
computer signs in again, after the script has run there once more.

## Remove

Hand over one line, so nothing moves unless the sign-out worked:
`( cd "<home>" && CODEX_HOME="$PWD/.codex/account" codex -c cli_auth_credentials_store=auto logout && mv .codex/account ".state/updates/codex-account-$(date +%Y%m%d%H%M%S)" )`.
From the next start, `agent --codex` here runs plain `codex` on the main account. The moved folder still holds the
agent's Codex sessions, which leave the session list with it; the operator deletes it once they aren't wanted. The
`agent()` function stays, since other agents may use it.
