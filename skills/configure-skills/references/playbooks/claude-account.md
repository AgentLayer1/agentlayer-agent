# Claude account: bill this agent to its own subscription

Claude Code signs in with the `/login` account by default, one per computer, so every agent bills it. A token from
`claude setup-token` belongs to the account that approved it in the browser. Saved in an agent's
`.state/secrets/.env.claude.json` and started with `agent` instead of `claude`, that agent bills its own account.
Claude Code only; Codex signs in its own way.

`agent` is a shell function the operator adds once per computer (`<plugin root>/templates/shell/agent.sh`, or
`agent.ps1` on Windows). It runs the home's launcher, `.state/secrets/launch.js`, which the plugin rewrites at every
session start. That launcher picks what Claude Code starts with: the token file, the token read from the system's
secret store when the file holds `"@secret:system"`, or nothing in a folder without one (plain `claude`). The
launcher sits in the one folder the agent can neither read nor write, because the operator's shell runs it outside
the sandbox.

## Rules

- **Never take the token in chat.** It goes from the clipboard to the file in the operator's terminal. If one is
  pasted anyway, don't repeat it; say it's now in the transcript and should be replaced with a new one, then carry on.
- **The operator runs each command in their own terminal**, a new Terminal window, not this chat. Your shell can't
  reach `.state/secrets/` or their shell profile. Hand over every line ready to paste, with this home's absolute path
  and the plugin root filled in.
- **Each account needs a paid plan** (Pro, Max, Team or Enterprise), and one token is one account: two agents on two
  accounts means two tokens, made while the browser is signed in to each in turn.

## Set up

1. Say what it does and what it needs, in two lines, then walk the steps one at a time, waiting for each.
2. **Close the agent:** the operator ends this session at the last step, and every other session of this agent now.
3. **The right account in the browser:** on claude.ai, the account named at the bottom left is the one the token
   bills. Sign out and in again if it isn't this agent's.
4. **Create the token:** in a new terminal, `claude setup-token`; approve in the browser. The line starting `sk-ant-`
   is the token. It lasts a year and is shown once, so leave it on screen.
5. **Save it.** The line below asks for the token without showing it, then writes the file; a blank answer writes
   nothing. Hand it over, and the operator copies the token from the terminal when it asks. Into the file, the default:
   - macOS and Linux: `cd "<home>" && mkdir -p .state/secrets && printf 'Paste the token, then Enter: ' && read -rs t && echo && [ -n "$t" ] && (umask 077 && printf '{"env":{"CLAUDE_CODE_OAUTH_TOKEN":"%s","AGENT_SUBSCRIPTION":"1"}}\n' "$t" > .state/secrets/.env.claude.json && chmod 600 .state/secrets/.env.claude.json); unset t; cd ~`
   - Windows (PowerShell 7): `Set-Location "<home>" -ErrorAction Stop; $t = (Read-Host -MaskInput 'Paste the token, then Enter').Trim(); if ($t) { New-Item -ItemType Directory -Force .state/secrets | Out-Null; @{ env = @{ CLAUDE_CODE_OAUTH_TOKEN = $t; AGENT_SUBSCRIPTION = '1' } } | ConvertTo-Json | Set-Content .state/secrets/.env.claude.json }; Remove-Variable t; Set-Location ~`

   Only when the operator asks to keep it out of the file, the system's secret store instead, typed hidden the same
   way: `bun "<plugin root>/src/cli.ts" keys set CLAUDE_CODE_OAUTH_TOKEN --home="<home>"`. It writes the file with
   `"@secret:system"` in the token's place, and refuses while the shell profile has an older `agent()` (next step).
   Say first that while the agent runs, the token is part of the command that started it, which other programs the
   operator runs can see, the same as they can read the file. The [secret store](secret-store.md) playbook covers the
   store itself.
6. **The `agent` command:** call `packs_status`. On macOS and Linux, hand it over when the Claude account row lists
   `the agent command in your shell profile` as missing; on Windows the row can't tell, so always hand it over:
   - macOS with zsh (the default): `cat "<plugin root>/templates/shell/agent.sh" >> ~/.zshrc`.
     macOS with bash: the same into `~/.bash_profile`. Linux with bash: into `~/.bashrc`.
   - Windows: `if (!(Test-Path $PROFILE.CurrentUserAllHosts)) { New-Item -ItemType File -Force $PROFILE.CurrentUserAllHosts | Out-Null }; code $PROFILE.CurrentUserAllHosts`,
     then paste `<plugin root>/templates/shell/agent.ps1` at the end. A token kept in the secret store reaches
     `claude` as a JSON argument, which needs PowerShell 7.3 or later and Claude Code from its native installer
     (`claude.exe`); an older PowerShell or an npm install's `claude.cmd` can strip its quotes. A token in the file
     works with either.

   An older function (its body names `.env.claude.json` but not `launch.js`) can't start a stored token: the operator
   deletes it, from `agent() {` (Windows: `function agent {`) to its closing brace, in the file the row's status
   names. The function is the same for every agent; once a computer has the current one, skip this step.
7. **Start it:** a new terminal window, then `cd "<home>" && agent`. In the new session, `/status` names
   `CLAUDE_CODE_OAUTH_TOKEN` and the banner names the plan, not "API Usage Billing".

Typing `claude` instead still bills the `/login` account, and the agent's first message warns about it. Each token
lasts a year: when it runs out, repeat steps 3 to 5 with the line for where the token lives now (`packs_status`: the
Secret store row has `CLAUDE_CODE_OAUTH_TOKEN in the secret store` done when it's stored). The file's line replaces the file; `keys set` replaces the stored one. Using the file's line on a
stored token would leave the old one in the store.

## Remove

Hand over `bun "<plugin root>/src/cli.ts" keys delete CLAUDE_CODE_OAUTH_TOKEN --home="<home>"`. It removes the file,
and the stored token too when the file pointed at one. From the next start, `agent` here runs plain `claude` on the
`/login` account. The `agent()` function stays, since other agents may use it; the footprint lists it for removal.
