# Codex account: run this agent on its own ChatGPT account

Codex has one sign-in per computer, so every agent uses it. An agent can have its own: a Codex folder with its own
sign-in and sessions, in `~/.local/state/agentlayer/`, outside the home so a synced one never copies it. The operator
starts it with `agent --codex`. Their own Codex settings, profiles, hooks, rules, agents, skills and plugins stay in
effect there, linked rather than copied, and the home's own `.codex/config.toml` still wins over them.

It is typed in the home's top folder. Anywhere else, or in a home without an account of its own, it says so and starts
plain `codex` on the main account. Whatever follows it goes to Codex (`agent --codex login`, `agent --codex resume <id>`).

On the agent's account Codex runs without its shared background server: `agent` passes `--no-daemon`, and Codex refuses
the flag typed a second time. So Codex stops when its terminal closes, unless the terminal keeps sessions running.

## Rules

- **The operator runs each command in their own terminal**, not this chat: signing in opens a browser, and your shell
  can write neither their shell profile nor the account folder. Hand over every line ready to paste, with this home's
  absolute path and the plugin root filled in.
- **Never open the account folder's `auth.json`,** through any tool or command. Codex keeps the sign-in in the system's
  keychain and falls back to that file where there is none. The home's settings block the file. On native Windows Claude
  Code has no sandbox, so there they stop its file tools and not a shell command: say so before the first step there.
- **Any ChatGPT plan works.** The same account may be used for several agents; two accounts need two sign-ins.
- **On Windows,** the lines need PowerShell 7 (`pwsh`). Say too that the walk has been checked in PowerShell but never yet on a Windows computer, so each
  step's result counts.

## Set up

1. Say what it does in two lines, then walk the steps one at a time, waiting for each.
2. **Make the folder and set up `agent`:** hand over one line:
   `bun "<plugin root>/skills/configure-skills/scripts/codex-account.ts" --home="<home>"`. It brings the home's settings
   and Codex wiring up to date, as an upgrade does, and prints what changed and the lines that put the files back. Then
   it makes and links the account folder, checks that Codex loads the operator's settings from it, and puts the current
   `agent` function in the profile their shell reads, with a copy of the profile in this home's
   `.state/updates/agent-command-<time>/`. The account comes into use last, so a run that stops leaves the agent on the
   account it had.
   When it stops, it says why and what to do: relay that.

   It ends by printing step 3's line, so say when you hand it over that they can sign in right after and come back once.
   Their next "done" then covers both: ask whether the sign-in worked only when they say they stopped before it, and
   never hand over step 3 a second time.

   **On Windows** it says to paste the function by hand: hand over
   `if (!(Test-Path $PROFILE.CurrentUserAllHosts)) { New-Item -ItemType File -Force $PROFILE.CurrentUserAllHosts | Out-Null }; code $PROFILE.CurrentUserAllHosts`,
   then the operator pastes `<plugin root>/templates/shell/agent.ps1` at the end, deleting an older `function agent {`
   first. When it says Windows didn't let the settings be linked, they turn on Developer Mode
   (`start ms-settings:developers`) and run the line again.
3. **Sign in:** in a new terminal, `cd "<home>" && agent --codex login`. The browser signs in whichever ChatGPT account
   it is on, so switch there first if it isn't this agent's.
4. **Start it:** `agent --codex`. Codex may ask once more to trust hooks of the operator's own, seen from the new folder.
   Before any work, `/status` names the account: check that it's this agent's.
5. **A terminal button or shortcut** that runs `codex` still uses the main account: change it to `agent --codex`, which
   starts plain `codex` for an agent without an account of its own.

Typing `codex` instead still uses the main account. The agent's first message warns about it once its hooks are trusted
(`/hooks`); until then nothing does, and `/status` is how to tell. Sessions from before the switch stay with the main
account: they resume with `codex resume <id>`.

The account belongs to the home's place on this computer. A home that moves, or that syncs to a second computer, has
none there until steps 2 and 3 run again, and `agent --codex` uses the main account until then.

## Remove

Hand over `bun "<plugin root>/skills/configure-skills/scripts/codex-account.ts" --home="<home>" --remove`. It signs the
agent out, and from the next start `agent --codex` here runs plain `codex` on the main account. The agent's own Codex
sessions leave the session list but stay in the folder it names: setting the account up again brings them back, and the
operator can delete the folder instead. The `agent()` function stays, since other agents may use it.
