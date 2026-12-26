# Claude account: bill this agent to its own subscription

Claude Code signs in with the `/login` account by default, one per computer, so every agent bills it. A token from
`claude setup-token` belongs to the account that approved it in the browser. Saved in an agent's
`.state/secrets/.env.claude.json` and started with `agent` instead of `claude`, that agent bills its own account.
Claude Code only; for Codex it's the [Codex account](codex-account.md) playbook.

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
5. **Save it and set up `agent`:** hand over one line, run in a terminal:
   `bun "<plugin root>/skills/configure-skills/scripts/claude-account.ts" --home="<home>"`. It asks for the token
   without showing it (the operator copies it from the `setup-token` output and pastes it); a blank answer keeps a token
   already saved, and with none saved it stops there. A token already in the secret store stays there. It saves the
   token in `.state/secrets/.env.claude.json`, readable only by the operator. On macOS and Linux
   it then puts the current `agent` function in the profile the shell reads (`~/.zshrc` for zsh, `~/.bash_profile` for
   bash on macOS, `~/.bashrc` on Linux): the profile is copied into this home's `.state/secrets/agent-command-<time>/`
   first, which you can't read, every `agent` function that runs `claude` comes out (any shape, with the comment just above it), and any
   other `agent` function stays.

   On Windows the script saves the token and says to paste the function by hand: hand over
   `if (!(Test-Path $PROFILE.CurrentUserAllHosts)) { New-Item -ItemType File -Force $PROFILE.CurrentUserAllHosts | Out-Null }; code $PROFILE.CurrentUserAllHosts`,
   then the operator pastes `<plugin root>/templates/shell/agent.ps1` at the end, deleting an older `function agent {`
   first. A token kept in the secret store reaches `claude` as a JSON argument, which needs PowerShell 7.3 or later
   and Claude Code from its native installer (`claude.exe`); an older PowerShell or an npm install's `claude.cmd` can
   strip its quotes. A token in the file works with either.
6. **Only when the operator asks to keep the token out of the file:** say first that while the agent runs, the token
   is part of the command that started it, which other programs the operator runs can see, the same as they can read
   the file. Then hand over `bun "<plugin root>/src/cli.ts" keys move CLAUDE_CODE_OAUTH_TOKEN --home="<home>"`. The
   [secret store](secret-store.md) playbook covers the store itself. After the move, start a fresh session with
   `agent`: a session from before it fails with "401 Invalid bearer token" when resumed, since Claude Code resumes it
   with the settings file it last had, which now holds `"@secret:system"` in the token's place.
7. **Start it:** a new terminal window, then `cd "<home>" && agent`. In the new session, `/status` names
   `CLAUDE_CODE_OAUTH_TOKEN` and the banner names the plan, not "API Usage Billing".

Typing `claude` instead still bills the `/login` account, and the agent's first message warns about it. Each token
lasts a year: when it runs out, repeat steps 3 to 5. For a token kept in the store, step 5's script leaves it alone;
hand over `bun "<plugin root>/src/cli.ts" keys set CLAUDE_CODE_OAUTH_TOKEN --home="<home>"` instead, which asks for the
new one the same way.

## Remove

Hand over `bun "<plugin root>/src/cli.ts" keys delete CLAUDE_CODE_OAUTH_TOKEN --home="<home>"`. It removes the file,
and the stored token too when the file pointed at one. From the next start, `agent` here runs plain `claude` on the
`/login` account. The `agent()` function stays, since other agents may use it; the footprint lists it for removal.
