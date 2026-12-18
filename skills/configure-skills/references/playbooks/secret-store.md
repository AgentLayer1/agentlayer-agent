# Secret store: keys out of plain text

The Secret store row shows while `<HOME>/.state/secrets/.env` holds a key that can move. A line there holds the key's
value, or a reference to a secret store. Today that's the system's own (`system`: macOS Keychain, Windows Credential
Manager, Linux Secret Service):

```
AGENT_DB_PROD=@secret:system
```

A tool reads the value the first time it needs it; the file says only which store holds it. In Keychain Access an item
reads `AgentLayer: Acme` (Name and Where) with the account `AGENT_DB_PROD (/Users/ada/Agents/Acme)`: the key and the
home's full path. The home comes from where the file is, never from the line, so a line in one home's file can't reach
another home's items, or another app's.

Only the secrets the agent reads can move: database connections (`AGENT_DB_*`), GitHub tokens, the search and SEO API
keys, and helpdesk tokens and passwords. Site URLs and usernames stay in the file, and so do remote MCP tokens
(`MCP_*_TOKEN`), which the server's launch line reads from the file itself.

The agent's own Claude token (`CLAUDE_CODE_OAUTH_TOKEN`, from the [Claude account](claude-account.md) playbook) can
move too. It lives in `.env.claude.json` rather than `.env`, and the same commands find it there. Storing it needs
the `agent()` that runs the home's launcher: `keys` refuses while the shell profile still ends on an older one, and
says which file. Then the operator runs that playbook's step 5 line, which replaces it, and runs this line again.

Also reached from Step 1 when the operator asks to add a key without plain text, to remove one, or to put a stored key
back in the file. Pack walks never offer it: keys go in the file unless the operator comes here.

## Rules

- **Ask for a key's name, never its value, and never take a value in chat.** If one is pasted anyway, don't repeat it;
  say it's now in the transcript and should be rotated, then carry on.
- **The operator runs each command in their own terminal**, a new Terminal window, not this chat. Your shell can't
  reach the file, and on macOS Claude Code's sandbox hides the keychain from it too.
  Hand over every line ready to paste: the plugin root and this home's absolute path filled in, no `<placeholder>`
  left.
- **macOS** gets the line as below; **Linux** the same with `wl-paste |` (Wayland) or `xclip -selection clipboard -o |`
  (X11) in place of `pbpaste |`; **Windows** the same line in PowerShell 7 with Windows paths, and `Get-Clipboard |`.
- End every path with: a change reaches the agent's tools in the **next session**, the same as editing the file.

| Do | Command |
|---|---|
| Move plain keys into the store | `bun "<plugin root>/src/cli.ts" keys move <KEY>... --home="<home>"` |
| Put stored keys back in the file | `bun "<plugin root>/src/cli.ts" keys move <KEY>... --to=file --home="<home>"` |
| Add or replace a key, typed hidden | `bun "<plugin root>/src/cli.ts" keys set <KEY> --home="<home>"` |
| Add or replace a key from the clipboard | `pbpaste \| bun "<plugin root>/src/cli.ts" keys set <KEY> --home="<home>"` |
| Where each key lives, and whether it reads | `bun "<plugin root>/src/cli.ts" keys list --home="<home>"` |
| Remove a key | `bun "<plugin root>/src/cli.ts" keys delete <KEY> --home="<home>"` |

`set` and `move` read each value back before they change its line, and name any key they left alone and why. In Git
Bash on Windows there is no terminal to type into, so use the clipboard line there.

## Set up

1. The keys still in plain text are the row's `missing`, each as `<KEY> in the secret store`.
2. `AskUserQuestion` (single-select), naming them and what the move means: out of the file and backups, encrypted by
   the system, readable by `bun` outside the agent's sandbox (which is what the plugin runs on) and by no other app.
   The move creates each item from `bun`, so reads rarely show a dialog; one nobody answers fails a tool's read after
   30 seconds and asks again next time. When `CLAUDE_CODE_OAUTH_TOKEN` is among them, also say: `agent` reads it each
   start, waiting on any dialog, and while the agent runs the token is part of the command that started it, which
   other programs the operator runs can see.
   **All of them (Recommended)**, **Choose which**, or Cancel. On **Choose which**, list them by number and ask which.
3. Hand over one `keys move` line naming the chosen keys. A key it couldn't store keeps its plain line and is named in
   the output; the rest still move.
4. After the restart, the row reads `✅ set up` once every key is in the store.

## Add a key

Work out its name: a database is `AGENT_DB_<NAME>`, a pack's key is the name its playbook gives. A name outside the
secrets above is refused by `set`; it goes in the file (§D.1). Hand over the typed-hidden line, or the clipboard one
when they'd rather paste.

The same line replaces a stored key's value, to rotate a password or renew a token: the line keeps pointing at the
store, the new value is read back before it counts, and a failed write puts the old value back.

## Platform notes

- **macOS:** a password dialog, when one appears (say after the item was changed in Keychain Access), names `bun`;
  **Always Allow** trusts it for that item for good, **Allow** asks again next time. Touch ID isn't offered for these
  items, and access is per program, not per script: any `bun` the operator runs can read them.
- **Linux** needs a running Secret Service (GNOME Keyring or KWallet); a headless server has none, so keep plain values
  there.
- **Windows:** values stay in Credential Manager on this PC for this user, with no prompt. Native Windows has no shell
  sandbox, so the store keeps values out of the file but not out of the agent's reach, the same as the file today.

## Moving the home

Stored items are filed under this home's full path, so a moved or renamed home folder no longer finds them, and each
tool that needs one says the key has no value. Before moving the folder, hand over `keys move <KEY>... --to=file`
for the stored keys, then `keys move` again from the new place. A key `--to=file` refuses (a value with a single quote
or a line break) stays in the store: re-enter it after the move with `keys set`. After a move without that, the items
are still in the store under the old path: run `keys set` for each key from the new place, check with `keys list`,
and only then delete the old items in Keychain Access (or Credential Manager), searching for the old folder's name.

## Fingerprints

Each stored key leaves its value's length and SHA-256 hash in `.state/secrets/fingerprints/`, which is how a session
capture redacts a value it never reads. A random token can't be recovered from it; a short or dictionary password can,
by anyone holding a copy of the home. Keep weak passwords in the file or, better, change them.

## When a key won't read

A tool that needs a stored key fails with the reason, and never falls back to another key. A cancelled password dialog
asks again on the next use. Hand over `keys list`: it reads each stored key, says which don't, and names the reason.
